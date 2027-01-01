#!/usr/bin/env node
// The single review engine's per-lens result files, so a stopped branch-review round re-dispatches
// only the lenses that never finished. src/core/result-store.mjs owns the files and their keys;
// this script decides which lenses still need a reviewer, so no coordinator judges a directory by
// reading it. playbooks/reviewing-code.md § 3 owns when each command runs.
//
//   save-lenses --dir <resultDir> --ref <base>..<branch> --from <json>  the round's lens set
//   lenses --dir <resultDir>                                         the saved lens set
//   missing --dir <resultDir>                                        lenses with no current result, plus the stored results
//   write-diff --dir <resultDir> --ref <base>..<branch>              the paged branch diff every lens reads
//   record --dir <resultDir> --lens <key> --from <json>              one reviewer's findings and strengths, refused without a full receipt
//   check-receipt --dir <resultDir> --ref <base>..<branch> --from <json>  the same receipt check, storing nothing
//   propose-merges --dir <dir> [--from <json>] [--carry <json> [--leave <refs>] [--include <refs>]]
//                                                                    every finding under a reference, with the groups that may be one defect
//   record-refutation --dir <dir> --from <json>                      the refutation reader's verdicts, merged by reference
//   fix-groups --dir <dir> [--leave <refs>] [--include <refs>]
//                                                                    the findings to fix, one group per file they share, and those left out
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { atomicWrite } from "./atomic-write.mjs";
import { isMain } from "./is-main.mjs";
import { resolveCommits } from "./resolve-commits.mjs";
import { receiptProblem, writeDiff } from "./review-diff.mjs";
import { UsageError, runTaskScript, taskFlags } from "../src/execute/task-ledger.mjs";
import { SEVERITIES, blocks } from "../src/core/pure/severities.mjs";
import { isPlainObject } from "../src/core/pure/plain-object.mjs";
import {
  RESULT_DIR_SHAPE, LENS_SET_FILE, FINDINGS_FILE, REFUTATION_FILE, contentKey, lensResultFile, createResultStore,
} from "../src/core/result-store.mjs";
import { readJson, readJsonObject } from "../src/core/json-file.mjs";

const COMMANDS = {
  "save-lenses": { flags: { "--dir": "value", "--ref": "value", "--from": "value" }, required: ["--dir", "--ref", "--from"] },
  lenses: { flags: { "--dir": "value" }, required: ["--dir"] },
  missing: { flags: { "--dir": "value" }, required: ["--dir"] },
  "write-diff": { flags: { "--dir": "value", "--ref": "value" }, required: ["--dir", "--ref"] },
  "check-receipt": { flags: { "--dir": "value", "--ref": "value", "--from": "value" }, required: ["--dir", "--ref", "--from"] },
  record: { flags: { "--dir": "value", "--lens": "value", "--from": "value" }, required: ["--dir", "--lens", "--from"] },
  "propose-merges": { flags: { "--dir": "value", "--from": "value", "--carry": "value", "--leave": "value", "--include": "value" }, required: ["--dir"] },
  "record-refutation": { flags: { "--dir": "value", "--from": "value" }, required: ["--dir", "--from"] },
  "fix-groups": { flags: { "--dir": "value", "--leave": "value", "--include": "value" }, required: ["--dir"] },
};

// The reference key of findings carried from an earlier round, which no lens may take.
const CARRIED_KEY = "previous";
const DISPOSITIONS = Object.freeze(["fix", "defer"]);
const FIXED_ONCE = "already fixed once";
const NEAR_LINES = 10;
const SHARED_WORDS = 3;

const nonEmpty = (x) => typeof x === "string" && x.trim() !== "";
const lineOk = (x) => x.line === undefined || x.line === null || (Number.isInteger(x.line) && x.line > 0);

function resultDir(dir) {
  if (!RESULT_DIR_SHAPE.test(resolve(dir).replaceAll("\\", "/"))) {
    throw new UsageError(`--dir must name a directory directly under .devcycle/review/, got "${dir}"`);
  }
  return dir;
}

// The round a branch review's directory is named for, which decides what that round fixes
// (playbooks/reviewing-the-branch.md § Findings loop). Any other caller's directory has none.
function judgedRound(dir) {
  const name = /(?:^|\/)round-(\d+)$/.exec(resolve(dir).replaceAll("\\", "/"));
  return name ? Number(name[1]) : null;
}

function readPayload(path) {
  let parsed;
  try {
    parsed = readJson(path);
  } catch (e) {
    throw new UsageError(`--from must name a readable JSON file: ${e.message}`);
  }
  if (!isPlainObject(parsed)) throw new UsageError("--from must hold a JSON object");
  return parsed;
}

// A ref beginning with "-" would reach git as an option, so it is refused before any git runs.
function splitRange(ref) {
  const parts = typeof ref === "string" ? ref.split("..") : [];
  if (parts.length !== 2 || !parts.every(nonEmpty) || parts.some((p) => p.startsWith("-"))) {
    throw new UsageError(`--ref must be <base>..<branch> with neither side starting with "-", got "${ref}"`);
  }
  return parts;
}

function rangeOf(ref) {
  const sides = splitRange(ref);
  const commits = resolveCommits(sides);
  // The base comes first, so it is the one named when neither side resolves.
  const unresolved = commits.indexOf(null);
  if (unresolved !== -1) throw new Error(`"${sides[unresolved]}" does not resolve to a commit`);
  const [base, branch] = commits;
  return { base, branch };
}

function requireReceipt(dir, range, payload) {
  const problem = receiptProblem(dir, range, payload.receipt);
  if (problem) throw new UsageError(problem);
}

function checkLenses(lenses, hasBody = (l) => nonEmpty(l.charter), body = "charter") {
  if (!Array.isArray(lenses) || lenses.length === 0) return "lenses must be a non-empty array";
  const keys = new Set();
  for (const l of lenses) {
    if (!l || !nonEmpty(l.key) || !hasBody(l)) return `each lens needs a non-empty key and ${body}`;
    if (l.key === CARRIED_KEY) return `lens key "${CARRIED_KEY}" is reserved for findings carried from an earlier round`;
    if (keys.has(l.key)) return `lens key "${l.key}" appears twice`;
    keys.add(l.key);
  }
  return null;
}

function loadLensSet(dir) {
  const path = join(dir, LENS_SET_FILE);
  const set = readJsonObject(path);
  if (!set) throw new Error(`no saved lens set at ${path}`);
  const problem = checkLenses(set.lenses);
  if (problem || typeof set.ref !== "string") throw new Error(`the lens set at ${path} is malformed: ${problem ?? "no ref"}`);
  return set;
}

// What a lens result is keyed by: the commits reviewed, the charter, and the spec's text, so a moved
// branch, a changed charter or an edited spec re-runs rather than replays.
function roundInputs(set) {
  const range = rangeOf(set.ref);
  const commits = [range.base, range.branch];
  const spec = set.specPath && existsSync(set.specPath) ? readFileSync(set.specPath, "utf8") : null;
  return { range, reviewedInput: contentKey(...commits), jobKey: (lens) => contentKey("single-lens", ...commits, lens.charter, spec) };
}

// What the refutation reader may conclude about a finding.
export const OUTCOMES = Object.freeze(["verified", "unverified", "refuted"]);

function checkFinding(f, at) {
  if (!f || typeof f !== "object") return `${at} is not an object`;
  for (const field of ["file", "claim", "measuredAgainst"]) if (!nonEmpty(f[field])) return `${at}.${field} must be a non-empty string`;
  if (!SEVERITIES.includes(f.severity)) return `${at}.severity must be one of ${SEVERITIES.join(", ")}`;
  if (!lineOk(f)) return `${at}.line must be a positive integer or null`;
  if (f.needsExecution !== undefined && typeof f.needsExecution !== "boolean") return `${at}.needsExecution must be a boolean`;
  return null;
}

function checkStrength(s, at) {
  if (!s || typeof s !== "object") return `${at} is not an object`;
  for (const field of ["file", "claim", "measuredAgainst"]) if (!nonEmpty(s[field])) return `${at}.${field} must be a non-empty string`;
  if (!lineOk(s)) return `${at}.line must be a positive integer or null`;
  return null;
}

// The shape a stored finding reads back in, as scripts/cycle-position.mjs and scripts/recovery-inventory.mjs read it.
const asFinding = (f, lens) => ({
  file: f.file,
  line: f.line ?? null,
  claim: f.claim,
  severity: f.severity,
  measuredAgainst: f.measuredAgainst,
  needsExecution: f.needsExecution === true,
  lens,
});
const asStrength = (s, lens) => ({ file: s.file, line: s.line ?? null, claim: s.claim, measuredAgainst: s.measuredAgainst, lens });

function storeFor(dir) {
  const notes = [];
  return { store: createResultStore(dir, { atomicWrite, log: (m) => notes.push(m) }), notes };
}

function saveLenses(dir, ref, payload) {
  splitRange(ref);
  const problem = checkLenses(payload.lenses);
  if (problem) throw new UsageError(problem);
  if (payload.specPath != null && !nonEmpty(payload.specPath)) throw new UsageError("specPath, when given, must be a non-empty string");
  const set = {
    ref,
    specPath: payload.specPath ?? null,
    lessons: typeof payload.lessons === "string" ? payload.lessons : "",
    lenses: payload.lenses.map(({ key, charter }) => ({ key, charter })),
  };
  const { store, notes } = storeFor(dir);
  return { saved: store.save(LENS_SET_FILE, set), lenses: set.lenses.map((l) => l.key), notes };
}

// What `missing` reports, plus the range the results are keyed by, so propose-merges asks git for it once.
function lensStatus(dir) {
  const set = loadLensSet(dir);
  const { range, jobKey } = roundInputs(set);
  const { store } = storeFor(dir);
  const results = [];
  const absent = [];
  for (const lens of set.lenses) {
    const saved = store.get(lensResultFile(lens.key), jobKey(lens));
    if (saved && Array.isArray(saved.findings)) results.push({ lens: lens.key, findings: saved.findings, strengths: saved.strengths ?? [] });
    else absent.push(lens.key);
  }
  return { range, missing: absent, results };
}

export function missing(dir) {
  const { range, ...status } = lensStatus(dir);
  return status;
}

function record(dir, key, payload) {
  const set = loadLensSet(dir);
  const lens = set.lenses.find((l) => l.key === key);
  if (!lens) throw new UsageError(`--lens "${key}" is not in the saved lens set (${set.lenses.map((l) => l.key).join(", ")})`);
  if (!Array.isArray(payload.findings)) throw new UsageError("findings must be an array");
  if (payload.strengths !== undefined && !Array.isArray(payload.strengths)) throw new UsageError("strengths, when given, must be an array");
  const strengths = payload.strengths ?? [];
  const problem =
    payload.findings.map((f, i) => checkFinding(f, `findings[${i}]`)).find(Boolean) ??
    strengths.map((x, i) => checkStrength(x, `strengths[${i}]`)).find(Boolean);
  if (problem) throw new UsageError(problem);
  const { range, jobKey } = roundInputs(set);
  requireReceipt(dir, range, payload);
  const { store, notes } = storeFor(dir);
  const stored = store.put(lensResultFile(key), jobKey(lens), {
    findings: payload.findings.map((f) => asFinding(f, key)),
    strengths: strengths.map((s) => asStrength(s, key)),
  });
  return { recorded: key, stored, findings: payload.findings.length, strengths: strengths.length, notes };
}

function givenLenses(payload) {
  const problem =
    checkLenses(payload.lenses, (l) => Array.isArray(l.findings), "findings array") ??
    payload.lenses.flatMap((l, i) => l.findings.map((f, n) => checkFinding(f, `lenses[${i}].findings[${n}]`))).find(Boolean);
  if (problem) throw new UsageError(problem);
  return payload.lenses.map(({ key, findings }) => ({ lens: key, findings: findings.map((f) => asFinding(f, key)) }));
}

function storedLenses(dir) {
  const { range, missing: absent, results } = lensStatus(dir);
  if (absent.length) throw new Error(`no current result for lens ${absent.join(", ")}: record it, then run propose-merges again`);
  return { range, results };
}

// The references `flag` names, each of which `source`, the file `findings` were read from, must hold.
function namedRefs(findings, flag, value, source) {
  const held = findings.flatMap((f) => f.refs ?? []);
  const named = new Set(value.split(",").map((ref) => ref.trim()).filter(Boolean));
  const unknown = [...named].find((ref) => !held.includes(ref));
  if (unknown) throw new UsageError(`${flag} names "${unknown}", which no finding in ${source} has; the references are ${held.join(", ")}`);
  return named;
}

const filesOf = (finding) => unique([finding.file, ...(finding.locations ?? []).map((l) => l.file)]);
const named = (finding, refs) => finding.refs?.some((ref) => refs.has(ref)) ?? false;
const isCarried = (finding) => finding.refs?.some((ref) => ref.startsWith(`${CARRIED_KEY}#`)) ?? false;

// Why a round leaves a low finding that is not fixed for the file it sits in.
function lowReason({ disposition, reason }, round) {
  const bar = round === null ? "below the bar" : `below the bar of round ${round}`;
  if (disposition === "defer") return `deferred: ${reason}`;
  if (disposition === "fix") return `recommended, but ${bar}`;
  return round === null ? bar : "deferred: no recommendation was recorded";
}

// For each finding, why the round leaves it out, or null for one it fixes. --include overrides every
// reason: only the caller knows why it must be fixed.
function skipReasons(findings, round, left, included) {
  const reasons = findings.map((f) => {
    if (named(f, included)) return null;
    if (f.outcome === "refuted") return "refuted";
    if (named(f, left)) return "left by the user";
    if (isCarried(f) && (f.severity === "low" || (round === null && !blocks(f.severity)))) return FIXED_ONCE;
    if (f.severity !== "low" || (round === 1 && f.disposition === "fix")) return null;
    return lowReason(f, round);
  });
  if (round !== 1 && round !== 2) return reasons;
  // A low finding all of whose files are opened anyway adds no file to the round's fixes.
  const opened = new Set(findings.flatMap((f, i) => (reasons[i] === null ? filesOf(f) : [])));
  const addsNoFile = (f) => filesOf(f).every((file) => opened.has(file));
  return reasons.map((why, i) => {
    const f = findings[i];
    const open = f.severity === "low" && f.outcome !== "refuted" && !named(f, left) && !isCarried(f);
    return why !== null && open && addsNoFile(f) ? null : why;
  });
}

// What the earlier round sent to a fix, under this round's references. Outside a branch review a medium
// finding gets one fix, and is re-checked for as long as the loop runs.
function carriedFindings(path, leave = "", include = "") {
  const earlier = readJsonObject(path);
  if (!Array.isArray(earlier?.findings)) throw new UsageError(`--carry must name an earlier round's readable ${REFUTATION_FILE}, got "${path}"`);
  const left = namedRefs(earlier.findings, "--leave", leave, "--carry");
  const included = namedRefs(earlier.findings, "--include", include, "--carry");
  const round = judgedRound(dirname(path));
  const reasons = skipReasons(earlier.findings, round, left, included);
  return earlier.findings
    .filter((f, i) => reasons[i] === null || (round === null && reasons[i] === FIXED_ONCE && f.severity !== "low"))
    .map(({ refs, outcome, verification, ran, disposition, reason, ...f }, i) => ({ ref: `${CARRIED_KEY}#${i + 1}`, ...f, previously: { outcome, verification } }));
}

const wordsOf = (claim) => new Set(claim.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);

function matchReasons(a, b) {
  const reasons = [];
  if (a.file === b.file) {
    if (a.line === null || b.line === null) reasons.push("same file, a line not given");
    else if (Math.abs(a.line - b.line) <= NEAR_LINES) reasons.push(`same file, lines at most ${NEAR_LINES} apart`);
  }
  const [shorter, longer] = [wordsOf(a.claim), wordsOf(b.claim)].sort((x, y) => x.size - y.size);
  const shared = [...shorter].filter((word) => longer.has(word)).length;
  if (shared >= SHARED_WORDS && shared * 2 >= shorter.size) reasons.push("claims share most of their words");
  return reasons;
}

// Pairs that share a member become one group, so a chain of matches is proposed together.
function proposedGroups(findings) {
  let groups = [];
  for (let j = 1; j < findings.length; j++) {
    for (let i = 0; i < j; i++) {
      const reasons = matchReasons(findings[i], findings[j]);
      if (!reasons.length) continue;
      const touching = groups.filter((g) => g.members.has(i) || g.members.has(j));
      groups = groups.filter((g) => !touching.includes(g));
      groups.push({
        members: new Set([i, j, ...touching.flatMap((g) => [...g.members])]),
        reasons: new Set([...touching.flatMap((g) => [...g.reasons]), ...reasons]),
      });
    }
  }
  return groups
    .map((g) => ({ members: [...g.members].sort((a, b) => a - b), why: [...g.reasons].join("; ") }))
    .sort((a, b) => a.members[0] - b.members[0])
    .map(({ members, why }) => ({ refs: members.map((i) => findings[i].ref), why }));
}

// Beside a saved lens set, --from only adds sources: a saved lens's findings are its stored result.
function refuseSavedKeys(dir, given) {
  const saved = new Set(loadLensSet(dir).lenses.map((l) => l.key));
  const taken = given.find((g) => saved.has(g.lens));
  if (taken) throw new UsageError(`--from source "${taken.lens}" is a saved lens, whose findings are its stored result`);
}

function proposeMerges(dir, { from, carry, leave, include }) {
  const hasSet = existsSync(join(dir, LENS_SET_FILE));
  if ((leave || include) && !carry) throw new UsageError("--leave and --include select findings of the --carry file, so they need --carry");
  // Read before any write: --carry may name this directory's own refutation file.
  const carried = carry ? carriedFindings(carry, leave, include) : [];
  const given = from ? givenLenses(readPayload(from)) : [];
  if (hasSet) refuseSavedKeys(dir, given);
  const reviewed = hasSet || (!from && !carry) ? storedLenses(dir) : { range: null, results: [] };
  const results = [...reviewed.results, ...given];
  const findings = [...results.flatMap((r) => r.findings.map((f, i) => ({ ref: `${r.lens}#${i + 1}`, ...f }))), ...carried];
  const document = { reviewed: reviewed.range, findings, groups: proposedGroups(findings) };

  const file = resolve(dir, FINDINGS_FILE);
  const { store, notes } = storeFor(dir);
  const current =
    hasSet &&
    JSON.stringify(readJsonObject(file)) === JSON.stringify(document) &&
    Array.isArray(readJsonObject(join(dir, REFUTATION_FILE))?.findings);
  let stored = true;
  if (!current) {
    rmSync(join(dir, REFUTATION_FILE), { force: true });
    stored = store.save(FINDINGS_FILE, document);
  }
  return { file, findings: findings.length, groups: document.groups, refutation: current ? "current" : "needed", stored, notes };
}

function readFindings(dir) {
  const path = join(dir, FINDINGS_FILE);
  const saved = readJsonObject(path);
  if (!Array.isArray(saved?.findings)) throw new Error(`no findings file at ${path}: run propose-merges first`);
  if (saved.reviewed && JSON.stringify(saved.reviewed) !== JSON.stringify(roundInputs(loadLensSet(dir)).range)) {
    throw new Error(`the reviewed commits have moved since ${path} was written: run propose-merges again`);
  }
  return saved;
}

// What the reader recommends for a low finding. Nothing above low is ever deferred, and only a branch
// review's round acts on the answer, so only there a low finding needs one.
function readDisposition({ disposition, reason, outcome }, severity, round, refuse) {
  if (severity !== "low") {
    if (disposition === "defer") refuse("disposition", `must not be "defer": the finding is ${severity}, and only a low one can be deferred`);
    return {};
  }
  const given = disposition !== undefined && disposition !== null;
  if (outcome === "refuted" || (!given && round === null)) return {};
  if (!DISPOSITIONS.includes(disposition)) refuse("disposition", `must be "fix" or "defer" for a low finding`);
  if (!nonEmpty(reason)) refuse("reason", `must say in one line why the finding is marked "${disposition}"`);
  return { disposition, reason: reason.trim().replace(/\s+/g, " ") };
}

// Every verdict is checked before any is stored.
function readVerdicts(verdicts, findings, round) {
  if (!Array.isArray(verdicts)) throw new UsageError("verdicts must be an array");
  const byRef = new Map(findings.map((f) => [f.ref, f]));
  const example = JSON.stringify([findings[0]?.ref ?? "<lens>#1"]);
  const taken = new Set();
  return verdicts.map((v, i) => {
    const refuse = (field, problem) => {
      throw new UsageError(`verdicts[${i}].${field} ${problem}`);
    };
    const refs = typeof v?.finding === "string" ? [v.finding] : v?.finding;
    if (!Array.isArray(refs) || !refs.length || !refs.every(nonEmpty)) refuse("finding", `must be a list of references such as ${example}`);
    for (const ref of refs) {
      if (!byRef.has(ref)) refuse("finding", `holds "${ref}", which matches no finding; the references are ${[...byRef.keys()].join(", ")}`);
      if (taken.has(ref)) refuse("finding", `names "${ref}" a second time; each reference belongs to one verdict`);
      taken.add(ref);
    }
    if (!OUTCOMES.includes(v.outcome)) refuse("outcome", `must be one of ${OUTCOMES.join(", ")}, such as "refuted" for ${example}`);
    if (!nonEmpty(v.verification)) refuse("verification", `must say what was read or run for ${example} and what it showed`);
    const ran = nonEmpty(v.ran) ? v.ran : null;
    const toRun = refs.find((ref) => byRef.get(ref).needsExecution);
    if (v.outcome === "verified" && toRun && !ran) refuse("ran", `must name the command that was run: "${toRun}" needs execution to be verified`);
    const members = refs.map((ref) => byRef.get(ref));
    return { members, outcome: v.outcome, verification: v.verification, ran, ...readDisposition(v, worstOf(members).severity, round, refuse) };
  });
}

const unique = (values) => [...new Map(values.map((value) => [JSON.stringify(value), value])).values()];

const worstOf = (members) => members.reduce((a, b) => (SEVERITIES.indexOf(b.severity) < SEVERITIES.indexOf(a.severity) ? b : a));

// A carried finding is already merged, so its lists are taken as they are.
function mergeFindings(members) {
  const worst = worstOf(members);
  return {
    refs: members.map((m) => m.ref),
    file: worst.file,
    line: worst.line,
    claim: worst.claim,
    severity: worst.severity,
    locations: unique(members.flatMap((m) => m.locations ?? [{ file: m.file, line: m.line }])),
    lenses: unique(members.flatMap((m) => m.lenses ?? [m.lens])),
    claims: unique(members.flatMap((m) => m.claims ?? [m.claim])),
    measuredAgainst: unique(members.flatMap((m) => m.measuredAgainst)),
    needsExecution: members.some((m) => m.needsExecution),
  };
}

function recordRefutation(dir, payload) {
  const { reviewed, findings } = readFindings(dir);
  const judged = readVerdicts(payload.verdicts, findings, judgedRound(dir));
  const named = new Set(judged.flatMap((v) => v.members.map((m) => m.ref)));
  const unjudged = findings.filter((f) => !named.has(f.ref));
  const merged = [
    ...judged.map(({ members, ...verdict }) => ({ ...mergeFindings(members), ...verdict })),
    ...unjudged.map((f) => ({
      ...mergeFindings([f]),
      outcome: "unverified",
      verification: "The refutation reader returned no verdict for this finding.",
      ran: null,
    })),
  ];
  const { store, notes } = storeFor(dir);
  const stored = store.save(REFUTATION_FILE, { reviewed, findings: merged });
  return {
    file: resolve(dir, REFUTATION_FILE),
    findings: merged.length,
    outcomes: Object.fromEntries(OUTCOMES.map((outcome) => [outcome, merged.filter((f) => f.outcome === outcome).length])),
    unjudged: unjudged.map((f) => f.ref),
    stored,
    notes,
  };
}

function groupFindings(findings, round, left, included) {
  const reasons = skipReasons(findings, round, left, included);
  const skipped = [];
  let groups = [];
  findings.forEach((finding, i) => {
    const why = reasons[i];
    if (why) return skipped.push({ finding: i + 1, why });
    const files = filesOf(finding);
    const touching = groups.filter((g) => files.some((file) => g.files.includes(file)));
    const joined = [...touching, { files, findings: [i + 1], blocking: blocks(finding.severity) }];
    groups = groups.filter((g) => !touching.includes(g));
    groups.push({
      files: unique(joined.flatMap((g) => g.files)),
      findings: joined.flatMap((g) => g.findings),
      blocking: joined.some((g) => g.blocking),
    });
  });
  const ordered = groups
    .map((g) => {
      const members = g.findings.sort((a, b) => a - b);
      return { n: members[0], files: g.files.sort(), findings: members, blocking: g.blocking };
    })
    .sort((a, b) => a.n - b.n);
  return { groups: ordered, skipped };
}

const total = (groups, field) => groups.reduce((sum, g) => sum + g[field].length, 0);

function fixGroups(dir, leave = "", include = "") {
  const path = join(dir, REFUTATION_FILE);
  const findings = readJsonObject(path)?.findings;
  if (!Array.isArray(findings)) throw new Error(`no finished refutation at ${path}: run record-refutation first`);
  const left = namedRefs(findings, "--leave", leave, REFUTATION_FILE);
  const included = namedRefs(findings, "--include", include, REFUTATION_FILE);
  const { groups, skipped } = groupFindings(findings, judgedRound(dir), left, included);
  const summary = `Fix agents: ${groups.length}, for ${total(groups, "findings")} findings in ${total(groups, "files")} files`;
  return { groups, skipped, summary };
}

function runCommand(command, argv) {
  const spec = COMMANDS[command];
  if (!spec) throw new UsageError(`the command is ${Object.keys(COMMANDS).join(", ")}, got "${command}"`);
  const flags = taskFlags(argv, spec.flags, spec.required);
  const dir = resultDir(flags["--dir"]);
  if (command === "save-lenses") return saveLenses(dir, flags["--ref"], readPayload(flags["--from"]));
  if (command === "lenses") return loadLensSet(dir);
  if (command === "missing") return missing(dir);
  if (command === "write-diff") return writeDiff(dir, rangeOf(flags["--ref"]));
  if (command === "check-receipt") {
    requireReceipt(dir, rangeOf(flags["--ref"]), readPayload(flags["--from"]));
    return { covered: true };
  }
  if (command === "record") return record(dir, flags["--lens"], readPayload(flags["--from"]));
  if (command === "propose-merges") {
    return proposeMerges(dir, { from: flags["--from"], carry: flags["--carry"], leave: flags["--leave"], include: flags["--include"] });
  }
  if (command === "fix-groups") return fixGroups(dir, flags["--leave"], flags["--include"]);
  return recordRefutation(dir, readPayload(flags["--from"]));
}

if (isMain(import.meta.url, process.argv[1])) {
  const [command, ...argv] = process.argv.slice(2);
  runTaskScript("lens-results", () => runCommand(command, argv));
}
