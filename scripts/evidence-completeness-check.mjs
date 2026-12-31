#!/usr/bin/env node
// Flags an evidence report's `cmd:` value when it looks like a narrow subset of the whole
// verification gate rather than the gate itself — see references/evidence.md, "capturing
// fewer commands than the gate runs in either file is a declared deviation".
//
// Scope limit, stated rather than implied: this script does not know any repo's "whole
// gate" command — no such registry exists yet — so it cannot catch every partial-gate case.
// It only catches the narrow-selector pattern named below: a `cmd:` that names a single test
// file by path, or that carries a test-runner flag which filters down to named tests. A
// human still has to judge cases this can't see, such as the concurrent-wave
// whole-tree-capture case (a scoped diff standing in for a full run across a shared
// checkout).
import { readFileSync, existsSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { NOTE_PREFIX, proseLines } from "./authored-claims-check.mjs";
import { VALID_EVIDENCE_CLASSES, REQUIRED_CHECKS_PATH, readRequiredChecks, missingRequiredChecks } from "./brief-completeness-check.mjs";
import { beforeFacts, readCapture, reusedBeforeProblem } from "./capture-evidence.mjs";
import { parseFlags } from "./cli-flags.mjs";
import { isMain } from "./is-main.mjs";
import { TEST_FILE_SUFFIXES } from "./task-files.mjs";
import { taskGate, workTreeRoot } from "./task-ledger.mjs";
import { evidenceLines, evidencePath, resolveEvidence, testEvidence } from "./test-evidence.mjs";
import { LEDGER_REL } from "../src/core/pure/devcycle-paths.mjs";

// The evidence contract's version (references/evidence.md's `<!-- evidence-contract-version: N -->`
// marker is the doc-side twin of this constant).
export const CONTRACT_VERSION = 4;
// The version that introduced the `# devcycle-cmd:` capture header: a capture without one predates
// that version, so the header-missing error names it rather than the current one.
const HEADER_SINCE_VERSION = 1;

const USAGE =
  "usage: node scripts/evidence-completeness-check.mjs <report-file> [--task <id>] [--ledger <path>] [--required-checks <path>]";
// The report under check and its task's gate: main() sets them before any check below reads them.
let reportPath, text, classPhrase, cmd, taskArg, requiredChecksArg, ledgerPath, gate, cmdIsGate;

// The exit-code, gate-equality and failure-attribution checks print every finding they collect and exit
// once at the end, so one intake bounce names all of them; the other checks keep their first-failure exits.
let collected = 0;
const collect = (msg) => {
  collected++;
  console.error(`evidence-completeness-check: ${msg}`);
};
// What passes but needs a reader's judgment. It goes to stdout: the callers hand it to the reviewer.
const note = (msg) => console.log(`evidence-completeness-check: ${NOTE_PREFIX}${msg}`);

// A report authored in markdown often wraps the class and cmd tokens in backticks for
// styling; that's cosmetic, not a different command, so every extracted token strips it
// before comparison or file resolution.
const stripBackticks = (s) => s.replace(/^`+/, "").replace(/`+$/, "").trim();

// The report shape references/evidence.md pins: "- Evidence: <class> | cmd: <exact command>".
const EVIDENCE_LINE_RE = /^-\s*Evidence:\s*(.*?)\s*\|\s*cmd:\s*(.*)$/m;
// A `- Evidence:` line without the `| cmd:` suffix is a distinct defect from no line at
// all — distinguishing them tells the author whether to add a line or add the suffix.
const EVIDENCE_PRESENT_RE = /^-\s*Evidence:/m;

// #282/#337: the task's gate, read through the one resolver the capture helper uses. The ledger sits
// at the work-tree root, wherever in the checkout the check runs; outside a git checkout the cwd stands
// in. A run with no --task, or a cycle planned without a gate, has no gate to compare against.
function checkoutRoot() {
  try {
    return workTreeRoot();
  } catch {
    return process.cwd();
  }
}

// The narrow-selector heuristic is invocation-aware (references/evidence.md §File-backed
// evidence): the cmd is split on the shell operators that separate sub-commands, the
// test-runner invocation(s) are identified, and the heuristic is applied ONLY to those.
// A non-test sub-command (rg, grep, rm, cd, echo…) contributes no test tokens or selector
// flags, so its flags (e.g. ripgrep's `-t`) and paths (e.g. `rm -rf tests/tmp`) never read
// as test selectors.
function splitSubcommands(cmdStr) {
  return cmdStr
    .split(/\s*(?:&&|\|\||;|\|)\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// A sub-command is a test-runner invocation when it runs Node's test runner (`--test`) or
// its binary is a known test runner. Node without `--test` (e.g. `node scripts/validate.mjs`)
// is a plain script, not a test runner.
const TEST_RUNNER_BINS = new Set(["pytest", "py.test", "jest", "vitest", "mocha", "ava", "tap"]);

// A runner is often invoked behind a launcher or wrapper prefix — `python -m pytest`,
// `poetry run pytest`, `npx vitest`, `time pytest`, `FOO=1 pytest`. Strip that prefix from
// the front so the command token underneath (whose basename decides) is identified. A prefix
// that leaves a non-runner token with no `--test` is still not a test-runner invocation, so
// `rg -t md …` (ripgrep) is never turned into one.
const ENV_ASSIGN_RE = /^[A-Za-z_]\w*=/;
const PKG_RUNNERS = new Set(["yarn", "pnpm", "bun"]);
const PKG_RUN_SUBCMDS = new Set(["exec", "dlx", "run"]);
const PY_RUN_MANAGERS = new Set(["poetry", "pdm", "pipenv", "rye"]);
function stripLauncherPrefix(toks) {
  let i = 0;
  while (i < toks.length) {
    const t = toks[i];
    if (ENV_ASSIGN_RE.test(t)) { i++; continue; } // leading VAR=val assignments (repeatable)
    if (t === "env") {
      i++; // env + any following VAR=val assignments or `-u VAR`
      while (i < toks.length) {
        if (ENV_ASSIGN_RE.test(toks[i])) { i++; continue; }
        if (toks[i] === "-u" && i + 1 < toks.length) { i += 2; continue; }
        break;
      }
      continue;
    }
    if (t === "time") { i++; continue; }
    if (t === "npx" || t === "bunx") {
      i++; // skip the launcher and its own leading flags (e.g. `-y`)
      while (i < toks.length && toks[i].startsWith("-")) i++;
      continue;
    }
    if (PKG_RUNNERS.has(t)) {
      i++;
      if (i < toks.length && PKG_RUN_SUBCMDS.has(toks[i])) i++;
      continue;
    }
    if (PY_RUN_MANAGERS.has(t)) {
      if (i + 1 < toks.length && toks[i + 1] === "run") { i += 2; continue; }
      break;
    }
    if (t === "python" || t === "python3") {
      // `python -m pytest` — the module after `-m` is the command token.
      if (i + 1 < toks.length && toks[i + 1] === "-m") i += 2;
      break;
    }
    break;
  }
  return toks.slice(i);
}
function isTestRunnerInvocation(sub) {
  const toks = sub.split(/\s+/).filter(Boolean);
  if (toks.length === 0) return false;
  if (toks.includes("--test")) return true;
  const stripped = stripLauncherPrefix(toks);
  if (stripped.length === 0) return false;
  const bin = stripped[0].split("/").pop();
  return TEST_RUNNER_BINS.has(bin);
}

// A test-runner flag that filters down to named tests, and (below) the flags that consume
// their following token as a value — so a `--flag value` value is never read as a positional
// test path. `--test` is deliberately NOT a value flag: it is a boolean whose following
// token is the positional test path/glob/dir.
const SELECTOR_FLAGS = new Set(["-t", "--grep", "-g", "--filter", "-k", "--test-name-pattern"]);
const VALUE_FLAGS = new Set([
  ...SELECTOR_FLAGS,
  "--require",
  "-r",
  "--import",
  "--loader",
  "--experimental-loader",
  "--reporter",
  "--test-reporter",
  "--test-reporter-destination",
]);

// The positional (non-flag, non-flag-value) tokens of a single sub-command.
function positionalTokens(sub) {
  const toks = sub.split(/\s+/).filter(Boolean);
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (VALUE_FLAGS.has(t)) {
      i++; // skip the flag's value token
      continue;
    }
    if (t.startsWith("-")) continue; // other flags (booleans) are not positionals
    out.push(t);
  }
  return out;
}

// A whitespace-delimited positional naming a single test file — e.g. `tests/unit/foo.test.mjs` —
// selects one file's tests, not the gate's whole suite. A glob token such as
// `tests/unit/*.test.mjs` still ends in one of these suffixes but selects every file the
// glob matches, so tokens carrying a glob character are exempt.
const GLOB_CHARS = /[*?[\]]/;
function narrowTestFileToken(sub) {
  return positionalTokens(sub).find(
    (tok) => !GLOB_CHARS.test(tok) && TEST_FILE_SUFFIXES.some((suf) => tok.endsWith(suf))
  );
}

// A name-filter selector flag on a test-runner invocation makes it narrow regardless of a
// glob — a `--grep`/`-t` etc. filters to name-matched tests, so it is a partial-gate capture.
// A selector is recognized in every surface form: space-separated (`-k foo`), equals-form
// (`--grep=foo`), and the attached short form (`-kfoo`). Every token is examined — a bare
// selector flag as the final token, its value elided, is still a selector signal.
const SHORT_SELECTOR_FLAGS = new Set(["-t", "-g", "-k"]);
function narrowSelectorFlag(sub) {
  const tokens = sub.split(/\s+/).filter(Boolean);
  for (const tok of tokens) {
    if (SELECTOR_FLAGS.has(tok)) return tok; // space-separated or bare trailing form
    const eq = tok.indexOf("=");
    if (eq > 0 && SELECTOR_FLAGS.has(tok.slice(0, eq))) return tok.slice(0, eq); // equals-form
    if (tok.length > 2 && SHORT_SELECTOR_FLAGS.has(tok.slice(0, 2))) return tok.slice(0, 2); // attached short form
  }
  return undefined;
}

// A test-runner invocation that runs the whole suite — a glob-bearing test token or a bare
// test directory positional — is a broad run. A single-file token is narrow only when NO
// broad run exists across the test-runner invocation(s).
const TEST_DIR_RE = /(^|\/)tests?(\/[\w./-]*)?\/?$/;
// TEST_DIR_RE alone also matches a single test FILE under a tests/ path (its character
// class permits the dots and the file's own suffix) — that's a narrow selector, not a
// broad run, and is already the narrowTestFileToken/glob case's job to classify. A token
// is only "a bare test directory" for this guard's purpose when it doesn't itself end in
// one of the suffixes that mark a single test file.
const isTestDirToken = (t) => TEST_DIR_RE.test(t) && !TEST_FILE_SUFFIXES.some((s) => t.endsWith(s));
function hasBroadTestRun(sub) {
  return positionalTokens(sub).some(
    (t) =>
      (GLOB_CHARS.test(t) &&
        TEST_FILE_SUFFIXES.some(
          (s) => t.replace(GLOB_CHARS, "").endsWith(s) || t.endsWith(s.replace(/\*/g, ""))
        )) ||
      isTestDirToken(t)
  );
}

// Evaluate the narrow-selector heuristic against the test-runner invocation(s) only.
// A selector flag on any test-runner invocation is narrow (even alongside a glob); a lone
// single-file token is narrow only when no invocation runs the whole suite.
function narrowSelectorHit(cmdStr) {
  const invocations = splitSubcommands(cmdStr).filter(isTestRunnerInvocation);
  for (const inv of invocations) {
    const flag = narrowSelectorFlag(inv);
    if (flag) return { flag };
  }
  if (invocations.some(hasBroadTestRun)) return undefined;
  for (const inv of invocations) {
    const file = narrowTestFileToken(inv);
    if (file) return { file };
  }
  return undefined;
}

// A declared narrowing escape hatch (Global Constraints: "a `- Narrowing:` declaration
// with no `— <reason>` is a hard error, matching the existing blast-radius-override
// grammar") — a concurrent-wave whole-suite red belongs to a sibling, not this task, so
// the report may declare the narrower scope it actually ran instead of being blind-rejected.
const NARROWING_START = /^\s*-\s*Narrowing:/m;
const NARROWING_RE = /^\s*-\s*Narrowing:\s*(\S.*?)\s*—\s*(.*\S)\s*$/m;
function narrowingDeclaration(reportText) {
  if (!NARROWING_START.test(reportText)) return undefined;
  const m = reportText.match(NARROWING_RE);
  if (!m) {
    console.error(
      'evidence-completeness-check: malformed narrowing declaration (needs "<selector/scope> — <reason>")'
    );
    process.exit(1);
  }
  return { scope: m[1], reason: m[2] };
}

// --- #61: additive completeness checks on the report's captured evidence ---

// (b) EVERY present Before/Red/After line must carry an (exit <n>) status, not just the first.
function requireExitStatuses() {
  for (const [label, values] of [["Before", evidenceLines(text, "Before")], ["Red", redLines()], ["After", evidenceLines(text, "After")]]) {
    for (const value of values) {
      if (!/\(exit\s+-?\d+\b[^)]*\)/.test(value)) {
        console.error(`evidence-completeness-check: ${label} line is missing an (exit <n>) status`);
        process.exit(1);
      }
    }
  }
}

// A `- Red:` line names a capture when it opens with a path or carries a status; any other one is prose.
const redLines = () => evidenceLines(text, "Red").filter((value) => /\(exit\s+-?\d+/.test(value) || /\.txt$/.test(evidencePath(value)));
const typedExit = (value) => Number(value.match(/\(exit\s+(-?\d+)\b/)?.[1]);

// Opens every capture the report names. The exit code its file records is the evidence: the typed one only
// repeats it, so one that contradicts the file is refused, as is a file that is missing or unfinished.
// Returns the recorded exits of the Before and Red captures.
function recordedReds() {
  const reds = [];
  let unread = false;
  for (const [label, values] of [["Before", evidenceLines(text, "Before")], ["Red", redLines()], ["After", evidenceLines(text, "After")]])
    for (const value of values) {
      const path = evidencePath(value);
      const file = resolveEvidence(path, reportPath);
      if (!existsSync(file)) {
        unread = true;
        collect(`${label.toLowerCase()}-evidence file not found: ${path}`);
        continue;
      }
      const { status } = readCapture(readFileSync(file, "utf8"));
      if (status === null) collect(`${path} records no finished run (no closing "# exit <n>" line) — capture it again with capture-evidence.mjs`);
      else if (status !== typedExit(value)) collect(`the ${label} line says exit ${typedExit(value)}, but ${path} records exit ${status}`);
      if (label !== "After") reds.push(status);
    }
  if (unread) process.exit(1);
  return reds;
}

// A red or a later before may have run a command of its own, usually the failing subset. Whether that
// command belongs to the task is the reviewer's to judge.
function noteOtherCommands() {
  const known = [cmd, gate?.cmd, gate?.planGate];
  for (const [label, values] of [["Before", evidenceLines(text, "Before").slice(1)], ["Red", redLines()]])
    for (const value of values) {
      const file = resolveEvidence(evidencePath(value), reportPath);
      const header = existsSync(file) ? readCmdHeader(file) : null;
      if (!known.includes(header)) note(`the ${label} capture ${evidencePath(value)} ran another command than cmd: — cmd: ${cmd} | captured: ${header ?? "no # devcycle-cmd: header"} — judge whether it shows this task's failing test`);
    }
}

// The capture's first line is "# devcycle-cmd: <cmd>" (references/evidence.md §File-backed
// evidence). These helpers read and verify that header. #150: a convention capture gets the
// same header checks a test-class capture does, so a truncated capture cannot hide behind a
// full declared cmd:.
const readCmdHeader = (filePath) => {
  const first = readFileSync(filePath, "utf8").split("\n", 1)[0] ?? "";
  const m = first.match(/^#\s*devcycle-cmd:\s*(.+?)\s*$/);
  return m ? m[1] : null;
};
function captureHeader(line) {
  const p = evidencePath(line);
  const resolved = resolveEvidence(p, reportPath);
  return { path: p, resolved, header: readCmdHeader(resolved) };
}
// #382/#391: a pair whose headers differ passes only as a declared narrowing — the before is the
// task's gate, the after carries the scope the `- Narrowing:` line declares (references/evidence.md
// § File-backed evidence); requireHeaderMatchesCmd then holds the after to cmd:. Returns the halves
// of that relation the pair fails, none when it holds.
function narrowedPairFailures(beforeHeader, afterHeader) {
  const decl = narrowingDeclaration(text);
  return [
    ...(decl ? [] : ["no - Narrowing: line declared"]),
    ...(gate ? [] : ["no gate resolves for the task (run with --task <id>)"]),
    ...(gate && ![gate.cmd, gate.planGate].includes(beforeHeader) ? ["before is not the task's gate"] : []),
    ...(decl && !afterHeader.includes(decl.scope) ? ["after does not carry the declared scope"] : []),
  ];
}
function refuseUnequalHeaders(before, after, narrowable) {
  if (before.header === after.header) return;
  const failures = narrowable ? narrowedPairFailures(before.header, after.header) : ["a convention capture's before and after must be identical"];
  if (!failures.length) return;
  console.error(
    `evidence-completeness-check: before/after captured with non-identical commands — ` +
      `before: ${before.header} | after: ${after.header} — ${failures.join("; ")}`,
  );
  process.exit(1);
}
// #75: the before and after headers are identical, or form the declared narrowed pair (test classes
// only). Returns the after header, the one held to cmd:, plus the resolved after path for the
// no-test check.
function verifyCaptureHeaders(beforeLine, afterLine, { narrowable = false } = {}) {
  const before = captureHeader(beforeLine);
  const after = captureHeader(afterLine);
  if (before.header === null || after.header === null) {
    console.error(
      "evidence-completeness-check: evidence file missing '# devcycle-cmd: <cmd>' header line " +
        "(contract version " + HEADER_SINCE_VERSION + "; a capture authored against an older cached plugin " +
        "predates this requirement — reinstall the plugin or add the header per references/evidence.md §File-backed evidence)",
    );
    process.exit(1);
  }
  // A reused before is the whole gate's capture, so a test class pairs it with the after as it does an own
  // one. A convention one need not match: checkReusedBefore holds it to the gate implying the command.
  if (narrowable || !isGateCapture(beforeLine)) refuseUnequalHeaders(before, after, narrowable);
  return { header: after.header, afterPath: after.path, afterResolved: after.resolved };
}
// #75 (cont.): agreeing with each other is not enough — a header narrower than the report's
// declared cmd: is a partial-gate capture. references/evidence.md pins the capture's first
// line as "the exact command", the whole gate the report declares, so the header must equal cmd:.
function requireHeaderMatchesCmd(header) {
  if (header !== cmd) {
    console.error(
      `evidence-completeness-check: capture command differs from the declared cmd: — ` +
        `cmd: ${cmd} | captured: ${header}`,
    );
    process.exit(1);
  }
}

// --- required-checks manifest: a convention-class gate must run every host-required check,
// per the manifest's purpose — a narrow convention command masquerading as "the gate" is the
// same partial-gate defect the narrow-selector guard above catches for test commands.
// Absent manifest is a no-op (Global Constraints: "stays repo-agnostic"); plan-check holds the plan's
// pinned gates to the same manifest, through the same reader.
function enforceRequiredChecks(commandStr) {
  let required;
  try {
    required = readRequiredChecks(resolve(process.cwd(), requiredChecksArg ?? REQUIRED_CHECKS_PATH));
  } catch (e) {
    console.error(`evidence-completeness-check: ${e.message}`);
    process.exit(1);
  }
  const [missing] = missingRequiredChecks(commandStr, required ?? []);
  if (missing) {
    console.error(
      `evidence-completeness-check: cmd omits required gate check "${missing}" — the whole gate must run it (${REQUIRED_CHECKS_PATH})`
    );
    process.exit(1);
  }
}

const firstBeforeLine = () => evidenceLines(text, "Before")[0];
const firstAfterLine = () => evidenceLines(text, "After")[0];
const isGateCapture = (line) => evidencePath(line).endsWith("-gate.txt");

// A before naming a `-gate.txt` capture is a proof of the base reused as this task's before
// (references/evidence.md § File-backed evidence), judged by the conditions the capture helper reuses on.
function checkReusedBefore() {
  const line = firstBeforeLine();
  if (line === undefined || !isGateCapture(line)) return;
  const before = captureHeader(line);
  const problem = gate
    ? reusedBeforeProblem(checkoutRoot(), before.resolved, beforeFacts(ledgerPath, taskArg, gate, cmd))
    : `${before.path} is a gate capture, and no gate resolves for the task to judge its reuse (run with --task <id>)`;
  if (problem) {
    console.error(`evidence-completeness-check: ${problem}`);
    process.exit(1);
  }
}

// #282/#337: the declared cmd: is the task's resolved gate (resolved in main).
function checkGateEquality() {
  if (!gate || cmdIsGate || narrowingDeclaration(text)) return;
  const beforeLine = firstBeforeLine();
  const beforePath = beforeLine ? resolveEvidence(evidencePath(beforeLine), reportPath) : null;
  const header = beforePath && existsSync(beforePath) ? readCmdHeader(beforePath) : null;
  const gates = gate.planGate ? `${gate.cmd} or the plan's Verification gate ${gate.planGate}` : gate.cmd;
  collect(
    `cmd: is not the task's gate command — gate: ${gates} | cmd: ${cmd} | capture header: ${header ?? "none"} — ` +
      "capture through capture-evidence.mjs and copy the cmd: it prints, or declare a - Narrowing: line (references/evidence.md § File-backed evidence)",
  );
}

// #333: a red explained away needs its reproduction artifact (references/evidence.md § Reviewer
// verdicts). Words cannot settle whether a line does that, so it is noted for the reviewer, never
// refused (#868); a cited artifact that is missing or empty is missing work and is refused.
// Report-only: in a spec or a plan "pre-existing" is ordinary vocabulary. A sibling-caused red is the
// Narrowing line's, which foreign-change-check.mjs judges, so that line is skipped.
// A failure word and an attribution word on one prose line, or a flake word alone, is noted unless the
// attribution word is negated by a negator directly before it ("no pre-existing failures", "nothing
// flaky") or by a colon-form "none" that ends the line after it ("flakes: none", "flaky: none observed").
const bounded = (alternatives) => `(?<![\\w-])(?:${alternatives})(?![\\w-])`;
const FAILURE_RE = new RegExp(bounded("fail\\w*|errors?|erroring|crash\\w*|broken|red"), "i");
const ATTRIBUTION_RE = new RegExp(bounded("pre-?existing|flak\\w*|unrelated|environmental"), "gi");
const FLAKE_RE = /^flak/i;
const NEGATOR_BEFORE_RE = /(?<![\w-])(?:no|zero|nothing|none|not|without|never)\s+$/i;
const NONE_AFTER_RE = /^(?:\s+[\w-]+)?\s*:\s*none(?:\s+\w+)?[.;,)]*\s*$/i;
function attributesFailure(prose) {
  const hasFailure = FAILURE_RE.test(prose);
  return [...prose.matchAll(ATTRIBUTION_RE)].some(
    (m) =>
      (hasFailure || FLAKE_RE.test(m[0])) &&
      !NEGATOR_BEFORE_RE.test(prose.slice(0, m.index)) &&
      !NONE_AFTER_RE.test(prose.slice(m.index + m[0].length)),
  );
}
const FLAKY_CITATION_RE = /\.devcycle\/evidence\/[\w.-]+-flaky\.txt/g;
function checkFailureAttribution() {
  const beforeLine = firstBeforeLine();
  const taskId = taskArg ?? (beforeLine && basename(evidencePath(beforeLine)).match(/^(.+)-before\.txt$/)?.[1]);
  const artifact = `.devcycle/evidence/${taskId ?? "<task-id>"}-flaky.txt`;
  const citationOn = (line) => [...(line ?? "").matchAll(FLAKY_CITATION_RE)].map((m) => m[0]).find((c) => !taskId || c === artifact);
  const raw = text.split("\n");
  proseLines(text).forEach((prose, i) => {
    if (prose === null || NARROWING_START.test(raw[i])) return;
    if (!attributesFailure(prose)) return;
    // Inline code is blanked in prose, so the citation is searched on the raw lines.
    const cited = [i - 1, i, i + 1].map((j) => citationOn(raw[j])).find(Boolean);
    const where = `line ${i + 1}: "${raw[i].trim()}"`;
    if (!cited) {
      note(
        `a failure may be explained away as pre-existing, flaky, unrelated or environmental, and no reproduction is cited — ${where} — ` +
          `if it is, it needs ${artifact} with the failing run on clean HEAD and on the change (references/evidence.md § Reviewer verdicts)`,
      );
      return;
    }
    const path = resolveEvidence(cited, reportPath);
    if (!existsSync(path) || readFileSync(path, "utf8").trim() === "") collect(`${where} cites ${cited}, which is missing or empty`);
  });
}

// Convention reports: when before/after captures are present, verify them against their
// `# devcycle-cmd:` header exactly as test-class captures are — header identity, the
// required-checks manifest against the ACTUAL capture command (#150), then header-vs-cmd:
// equality. A convention report with no captures is not forced to invent them; the manifest
// then falls back to the declared cmd:.
function checkConventionReport() {
  const before = firstBeforeLine();
  const after = firstAfterLine();
  const haveCaptures = before !== undefined && after !== undefined;
  let header;
  if (haveCaptures) ({ header } = verifyCaptureHeaders(before, after));
  enforceRequiredChecks(haveCaptures ? header : cmd);
  if (haveCaptures) requireHeaderMatchesCmd(header);
}

// (a) test-class reports need a Before and an After line, the captures must share an
//     identical header, or form the declared narrowed pair, with the after header equal to cmd:,
//     and the After file must not show a run without tests. A red-green report's Red line is a
//     before of its own: with no Before line it stands alone, and no pair is compared.
function checkTestClassReport(reds) {
  const before = firstBeforeLine();
  const after = firstAfterLine();
  const redAlone = before === undefined && classPhrase.startsWith("red-green") && redLines().length > 0;
  if (before === undefined && !redAlone) {
    console.error(`evidence-completeness-check: ${classPhrase} report has no "- Before:" evidence line`);
    process.exit(1);
  }
  if (after === undefined) {
    console.error(`evidence-completeness-check: ${classPhrase} report has no "- After:" evidence line`);
    process.exit(1);
  }
  // Promise P4: a red-green task captures its failing test before the code, so at least one Before or
  // Red file (the whole-gate capture, or the subset red) must record a non-zero exit.
  if (classPhrase.startsWith("red-green") && !reds.some((status) => status)) {
    console.error(
      "evidence-completeness-check: red-green report's Before capture exited 0 — a red-green task captures its failing test before the code",
    );
    process.exit(1);
  }
  const { header, afterPath, afterResolved } = verifyCaptureHeaders(redAlone ? after : before, after, { narrowable: true });
  requireHeaderMatchesCmd(header);
  refuseRunWithoutTests(afterPath, readFileSync(afterResolved, "utf8"));
}

// Output the reader does not recognise passes with a notice: the task's reviewer has to show that a test
// ran (references/evidence.md § Whether a test ran).
function refuseRunWithoutTests(path, capture) {
  const evidence = testEvidence(capture);
  if (evidence === "none") {
    console.error(`evidence-completeness-check: after-evidence file ${path} shows that no test ran (a count of zero, a "no tests" message, a Karma run cut off or no output at all) — capture a command that runs at least one test and prints its result`);
    process.exit(1);
  }
  if (evidence === "unrecognised")
    console.log(`evidence-completeness-check: notice — ${path} holds no test summary devcycle knows; the reviewer has to quote proof that a test ran`);
}

function main(argv) {
  let flags, positionals, ledgerArg;
  try {
    ({ flags, positionals } = parseFlags(
      argv,
      { "--task": "value", "--ledger": "value", "--required-checks": "value" },
      { allowPositionals: true },
    ));
  } catch (err) {
    console.error(`evidence-completeness-check: ${err.message} — ${USAGE}`);
    process.exit(1);
  }
  [reportPath] = positionals;
  ({ "--required-checks": requiredChecksArg, "--task": taskArg, "--ledger": ledgerArg } = flags);

  if (!reportPath) {
    console.error(`evidence-completeness-check: ${USAGE}`);
    process.exit(1);
  }

  if (!existsSync(reportPath)) {
    console.error(`evidence-completeness-check: ${reportPath}: no such file`);
    process.exit(1);
  }

  text = readFileSync(reportPath, "utf8");

  const match = text.match(EVIDENCE_LINE_RE);
  if (!match) {
    if (EVIDENCE_PRESENT_RE.test(text)) {
      console.error(
        `evidence-completeness-check: \`- Evidence:\` line present but missing the \`| cmd:\` suffix in ${reportPath}`
      );
    } else {
      console.error(`evidence-completeness-check: no \`- Evidence:\` line found in ${reportPath}`);
    }
    process.exit(1);
  }

  classPhrase = stripBackticks(match[1]);
  cmd = stripBackticks(match[2]);
  if (cmd === "") {
    console.error(`evidence-completeness-check: cmd is empty in ${reportPath}`);
    process.exit(1);
  }
  // An unknown class would skip every class-gated check below, so the capture helper's `<class>`
  // placeholder copied verbatim must not pass as a class of its own.
  if (!VALID_EVIDENCE_CLASSES.includes(classPhrase.split(/[\s(]/)[0])) {
    console.error(
      `evidence-completeness-check: - Evidence: names no evidence class (${VALID_EVIDENCE_CLASSES.join(" | ")}), got "${classPhrase}" — ` +
        "write the task's class from its plan (references/evidence.md § The three evidence classes)",
    );
    process.exit(1);
  }

  ledgerPath = ledgerArg ? resolve(ledgerArg) : join(checkoutRoot(), LEDGER_REL);
  gate = taskArg ? taskGate(ledgerPath, taskArg) : null;
  if (taskArg && !gate)
    console.log(
      `evidence-completeness-check: notice — no gate command resolves for task ${taskArg} (no plan in the ledger, or no gate for this task in it); the gate comparison is skipped`,
    );
  // A convention task's report may declare the plan's whole Verification gate instead of its own
  // parenthetical (references/evidence.md § The three evidence classes).
  cmdIsGate = Boolean(gate) && [gate.cmd, gate.planGate].includes(cmd);

  // The task's own gate is the whole gate by definition, even when it names a single test file.
  const narrowHit = cmdIsGate ? undefined : narrowSelectorHit(cmd);
  if (narrowHit) {
    const decl = narrowingDeclaration(text);
    if (decl) {
      console.log(`evidence-completeness-check: narrowing declared — ${decl.reason}`);
    } else if (narrowHit.file && !gate) {
      // A branch-fix group and the fast path have no plan entry to resolve a gate from: their brief names the command.
      note(`cmd: runs one test file (${narrowHit.file}), and no gate resolves to compare it with — judge whether it is the test command the brief gives`);
    } else if (narrowHit.file) {
      console.error(
        `evidence-completeness-check: cmd looks like a narrow selector — it names a single test file (${narrowHit.file}) instead of the whole gate`
      );
      process.exit(1);
    } else {
      console.error(
        `evidence-completeness-check: cmd looks like a narrow selector — it carries a test-name filter flag (${narrowHit.flag}) instead of running the whole gate`
      );
      process.exit(1);
    }
  }

  requireExitStatuses();
  checkGateEquality();
  checkFailureAttribution();
  const reds = recordedReds();
  noteOtherCommands();
  checkReusedBefore();

  if (classPhrase.startsWith("convention")) checkConventionReport();
  if (/^(red-green|green-green)\b/.test(classPhrase)) checkTestClassReport(reds);

  if (collected) process.exit(1);
  console.log(`evidence-completeness-check: ok — cmd: ${cmd}`);
}

if (isMain(import.meta.url, process.argv[1])) main(process.argv.slice(2));
