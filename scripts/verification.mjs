import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import platform from "../workflows/lib/platform.js";
import { runsObserved, isIso } from "./journal.mjs";
import { cmpSemver, SEMVER_RE } from "./semver.mjs";
import { readPolicy, severityPercentile, derivedSeverityThreshold } from "./reinforcement-policy.mjs";
import { lessonKind, isConsolidated } from "./lessons.mjs";

const PLUGIN_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RELEASE_CHANGELOG_PATH = join(PLUGIN_ROOT, "CHANGELOG.md");

// What a driver puts in DEVCYCLE_DRIVER_PLUGIN_VERSION when it cannot read its own plugin version: a
// driver from before the variable existed sets nothing, and a session that reads this stops needs-user.
export const UNREADABLE_PLUGIN_VERSION = "unreadable";

export function installedVersion() {
  try {
    return JSON.parse(readFileSync(join(PLUGIN_ROOT, ".claude-plugin", "plugin.json"), "utf8")).version ?? null;
  } catch { return null; }
}

// Release dates come from the plugin's own CHANGELOG.md headings. A heading with no date is
// omitted rather than defaulted: a window measured against a made-up release date is a number
// that reads as fact and is not one. The resolved-in verdict is the one consumer here, and doctor
// imports this same parser so the two cannot drift.
export function releaseDates(changelogText) {
  const dates = new Map();
  for (const m of String(changelogText).matchAll(/^## (\d+\.\d+\.\d+) — (\d{4}-\d{2}-\d{2})[ \t]*$/gm))
    dates.set(m[1], m[2]);
  return dates;
}
// The real default injected into verify's `releaseDates` opt, on the now/runCheck/vocab pattern:
// read+parse the shipped changelog, degrade to an empty Map on any failure rather than throw.
function loadReleaseDates() {
  try { return releaseDates(readFileSync(RELEASE_CHANGELOG_PATH, "utf8")); }
  catch { return new Map(); }
}

// Bounded like every other child this repo spawns (AGENT_TIMEOUT_MS in workflows/lib/agent-cli.js,
// VERIFY_TIMEOUT_MS in workflows/mechanical-sweep.js). Tighter than those 15-minute bounds because a
// doctor report runs every r3 check in sequence while a human waits on it.
export const VERIFY_TIMEOUT_MS = 120_000;
export const VERIFY_MAX_BUFFER = 8 * 1024 * 1024;

// The engine's default: execute nothing. A promotion record is committed markdown that arrives
// through a PR or a merge, so running its `- verify:` line is an explicit per-invocation act
// (`--run-checks`) and never a side effect of asking for a report.
export function skipRunCheck() {
  return { status: "skipped", detail: "not run: pass --run-checks" };
}

// The opt-in runner. Returns a status rather than two booleans: "no flag", "present but not
// runnable" and "the harness blew up" are three different things and must reach three different
// report lines.
export function defaultRunCheck(verifyVal, opts = {}) {
  const { root = process.cwd(), timeoutMs = VERIFY_TIMEOUT_MS, maxBuffer = VERIFY_MAX_BUFFER } = opts;
  const target = join(root, verifyVal);
  const isCommand = verifyVal.includes(" ") || !existsSafe(target);
  try {
    const argv = isCommand ? shellCommandArgv(verifyVal) : runnableCheck(verifyVal, target);
    // Present but not runnable-as-a-check (a data file, statted rather than executed): cannot
    // verify → unmeasurable, never a stat-only "held".
    if (!argv) return { status: "unrunnable", detail: "unrunnable: check did not execute" };
    const spec = platform.spawnSpec(argv[0], argv.slice(1));
    const r = spawnSync(spec.file, spec.args, { cwd: root, timeout: timeoutMs, maxBuffer, ...spec.options, windowsHide: true });
    // A timeout (ETIMEDOUT), an output overflow (ENOBUFS) or a spawn failure is a broken harness,
    // not a measurement: reporting it as unmeasurable files it as a missing run instead.
    if (r.error) return { status: "errored", detail: `errored: ${r.error.code ?? r.error.message}` };
    if (r.status === null) return { status: "errored", detail: `errored: killed by ${r.signal ?? "unknown signal"}` };
    return { status: r.status === 0 ? "ok" : "failed", detail: null };
  } catch (e) {
    return { status: "errored", detail: `errored: ${e.code ?? e.message}` };
  }
}
// The argv for running a verify: path as a check, or null when the path is not runnable-as-a-check
// (statted instead). Test files run under the node test runner; other scripts run directly.
function runnableCheck(verifyVal, target) {
  if (/\.test\.m?js$/.test(verifyVal)) return ["node", "--test", target];
  if (/\.m?js$/.test(verifyVal)) return ["node", target];
  if (/\.sh$/.test(verifyVal)) return shellCommandArgv(`sh '${platform.toPosixPath(target).replaceAll("'", "'\\''")}'`);
  return null;
}
// Windows has no /bin/sh: the layer finds Git for Windows' sh, or throws when there is none, which the
// caller reports as errored and never as a held check.
function shellCommandArgv(script) {
  const { file, args } = platform.shCommand(script);
  return [file, ...args];
}
function existsSafe(p) { try { readFileSync(p); return true; } catch { return false; } }

// The whole status→verdict mapping, in one place. `errored` is its own word: a check that blew up
// is neither a clean bill of health nor a measurement nobody took.
const VERDICT_BY_STATUS = {
  ok: "held", failed: "broken", errored: "errored", unrunnable: "unmeasurable", skipped: "unmeasurable",
};

// Both scoring paths measure "events after a boundary date" and both used a bare string compare.
// An event with no parseable ts — doctor.mjs:1455,1457 emits ts: null — must fall OUTSIDE every
// window: "null" sorts after every real date, so the unguarded form silently admitted all of them.
const eventsAfter = (events, boundary) =>
  events.filter((e) => isIso(e.ts) && String(e.ts).slice(0, 10) > boundary);

// The measurability gate both journal-scored paths share — the scoreboard below and resolvedIn.
// A run counts as evidence only when at least one of its events carries a culprit: a run that
// journaled nothing attributable could not have matched whatever is being scored, so "N runs,
// none attributed" is unmeasurable, never held (#254 — eight lessons were retired on exactly that
// vacuous signal). Returns the run count plus the reason the window cannot carry a verdict, or a
// null reason when it can.
function measureWindow(after) {
  const runs = runsObserved(after);
  const attributed = runsObserved(after.filter((e) => e.culprit));
  const reason = runs === 0 ? "0 runs"
    : attributed === 0 ? `${runs} run${runs === 1 ? "" : "s"}, 0 attributed`
    : null;
  return { runs, reason };
}

const UNOBSERVED_DETAIL = "id never journaled at any date, so the journal says nothing either way";

// Pure propose-gate decision. Culprit (journal-recurrence/recurred at r1|r2) escalates on ANY of
// severity, the recurrence floor, or the stuck-too-long safety net; a win (journal-reinforcement/held
// at r1|r2) reinforces only at/above the strictly-higher win bar. Missing cost is never read as $0.
export function classifyCandidate({ verify, verdict, rung, recurrences, runsObserved }, policy, { costPerOccurrence, severityCutoff }) {
  const atR1R2 = rung === "r1" || rung === "r2";
  if (verify === "journal-recurrence" && verdict === "recurred" && atR1R2) {
    if (severityCutoff != null && costPerOccurrence != null && costPerOccurrence * recurrences >= severityCutoff)
      return { list: "escalation", reason: `severity $${(costPerOccurrence * recurrences).toFixed(2)}` };
    if (recurrences >= policy.culpritRecurrenceBar)
      return { list: "escalation", reason: `recurred ${recurrences}×` };
    if (runsObserved >= policy.graduationRuns)
      return { list: "escalation", reason: `stuck ${runsObserved} runs at ${rung}` };
    return null;
  }
  if (verify === "journal-reinforcement" && verdict === "held" && atR1R2) {
    if (recurrences >= policy.winRecurrenceBar)
      return { list: "reinforcement", reason: `held ${recurrences}×` };
    return null;
  }
  return null;
}

// A win retires when it is consolidated (folded into a playbook's default flow / a scaffold) —
// structural enforcement, verdict-independent. A culprit retires only when a script check that ran
// green made it HELD at r3: a red check must not retire, and a journal-scored `held` rests on the
// absence of events, which measures nothing a retirement could stand on (#277). An ineligible
// lesson gets a stated reason. Sibling of classifyCandidate (QC5).
export function retirementEligibility({ kind, rung, consolidated, verdict, scriptChecked = false }) {
  if (kind === "win")
    return consolidated
      ? { eligible: true, reason: "consolidated win" }
      : { eligible: false, reason: "not consolidated" };
  if (verdict !== "held") return { eligible: false, reason: `verdict is ${verdict}, not held` };
  if (rung !== "r3") return { eligible: false, reason: `held but not graduated to r3 (at ${rung})` };
  return scriptChecked
    ? { eligible: true, reason: "graduated to r3, held" }
    : { eligible: false, reason: "held at r3 on the journal alone, no script check ran" };
}

export function verify(promotions, journalEvents, installed, opts = {}) {
  const { runCheck = skipRunCheck, vocab = loadVocab(), root = process.cwd(),
    timeoutMs = VERIFY_TIMEOUT_MS, maxBuffer = VERIFY_MAX_BUFFER,
    releaseDates: relDates = loadReleaseDates(),
    policy = readPolicy(), costByKey = {}, profile = "standard" } = opts;
  // One cutoff per call: the profile's severity percentile of the priced corpus, or null when the
  // corpus is below minPricedKeysForPercentile (read downstream as the recurrence bar, never $0).
  const severityCutoff = derivedSeverityThreshold(
    Object.values(costByKey), severityPercentile(policy, profile), policy.minPricedKeysForPercentile);
  const scored = promotions.filter((p) => !p.lifecycle && p.culpritId);
  const scoreboard = [], escalation = [], retirement = [], reinforcement = [];
  const byList = { escalation, reinforcement };
  for (const p of scored) {
    // A promotion's culprit-id/aliases may hold a bare slug, novel:<slug>, or <kind>:<slug>
    // (promotions.mjs CULPRIT_ID_RE), but run-record.mjs's validateCulprit only ever writes a
    // bare culprits.json slug or novel:<slug> into a journal event's culprit field. Normalize
    // every declared id the same way promotions.mjs:126 already does (strip the kind prefix)
    // and admit both the bare and novel: forms, so all three declared shapes match a real event.
    const ids = new Set();
    for (const raw of [p.culpritId, ...(p.aliases ?? [])]) {
      const slug = raw.split(":").pop();
      ids.add(slug);
      ids.add(`novel:${slug}`);
    }
    if (p.rung === "r3" && p.verify && p.verify !== "journal-recurrence" && p.verify !== "journal-reinforcement") {
      const { status, detail: reason } = runCheck(p.verify, { root, timeoutMs, maxBuffer });
      const verdict = VERDICT_BY_STATUS[status] ?? "unmeasurable";
      // Annotate why, so a skipped check, an unrunnable one and an errored one are distinguishable
      // in the report; a held/broken row carries the bare path. See #54 and audit F1/F48.
      const detail = reason ? `${p.verify} (${reason})` : p.verify;
      scoreboard.push({ culpritId: p.culpritId, rung: p.rung, verdict, runsObserved: 0, recurrences: 0, detail });
      const elig = retirementEligibility({ kind: lessonKind(p), rung: p.rung, consolidated: isConsolidated(p), verdict, scriptChecked: true });
      if (elig.eligible) retirement.push({ culpritId: p.culpritId, rung: p.rung, reason: elig.reason });
      continue;
    }
    const after = eventsAfter(journalEvents, p.landed);
    const { runs, reason: windowGap } = measureWindow(after);
    const recurrences = after.filter((e) => e.culprit && ids.has(e.culprit)).length;
    const reinforcement = p.verify === "journal-reinforcement";
    // Over every event, whatever its date or ts: one sighting proves this id can reach the journal,
    // which is what lets its later absence read as `held` rather than as silence.
    const everSeen = journalEvents.some((e) => e.culprit && ids.has(e.culprit));
    const verdict = windowGap !== null ? "unmeasurable"
      : reinforcement ? (recurrences > 0 ? "held" : "not-adopted")
      : recurrences > 0 ? "recurred"
      : everSeen ? "held" : "unobserved";
    const detail = verdict === "unobserved" ? UNOBSERVED_DETAIL : windowGap;
    scoreboard.push({ culpritId: p.culpritId, rung: p.rung, verdict, runsObserved: runs, recurrences, detail });
    // Per-promotion cost under the same bare/novel: normalization the ids Set already applies;
    // a key the corpus never priced stays null (never coerced to $0) and falls back to the bar.
    let costPerOccurrence = null;
    for (const id of ids) if (costByKey[id] != null) { costPerOccurrence = costByKey[id]; break; }
    const decision = classifyCandidate(
      { verify: p.verify, verdict, rung: p.rung, recurrences, runsObserved: runs },
      policy, { costPerOccurrence, severityCutoff });
    if (decision) byList[decision.list].push({ culpritId: p.culpritId, rung: p.rung, reason: decision.reason });
    const elig = retirementEligibility({ kind: lessonKind(p), rung: p.rung, consolidated: isConsolidated(p), verdict });
    if (elig.eligible) retirement.push({ culpritId: p.culpritId, rung: p.rung, reason: elig.reason });
  }
  const resolvedIn = vocab.filter((e) => e && e["resolved-in"]).map((e) => {
    // The journal stores a culprit as a bare culprits.json slug or as novel:<slug>
    // (scripts/run-record.mjs:20-34,87-88 is its only writer). A `<kind>:<slug>` id is a shape it
    // never holds, so comparing against one could never match. doctor.mjs:1894 keys the same
    // vocabulary by bare slug; this renders and matches the same way.
    const id = e.slug;
    const novelId = `novel:${e.slug}`;
    const rv = e["resolved-in"];
    const reached = installed && SEMVER_RE.test(installed) && cmpSemver(installed, rv) >= 0;
    const since = reached ? (relDates.get(rv) ?? null) : null;   // CHANGELOG date of the resolving version
    const after = since ? eventsAfter(journalEvents, since) : [];
    const { runs, reason } = measureWindow(after);
    const recurrences = after.filter((ev) => ev.culprit === id || ev.culprit === novelId).length;
    // Four ways this axis can fail to measure anything, told apart in `detail` because
    // `doctor --json` is now the only consumer of these rows: the installed version never reached
    // the fix, the fix's release has no CHANGELOG date to open a window from, the window holds no
    // runs, or its runs journaled nothing attributable. Only a real window yields held/recurred.
    const detail = !reached ? "not reached" : !since ? "no release date" : reason;
    const verdict = detail !== null ? "unmeasurable" : recurrences > 0 ? "recurred" : "held";
    return { culpritId: id, resolvedIn: rv, verdict, runsObserved: runs, detail };
  });
  return { scoreboard, candidates: { escalation, retirement, reinforcement }, resolvedIn };
}

function loadVocab() {
  try { return JSON.parse(readFileSync(join(PLUGIN_ROOT, "references", "culprits.json"), "utf8")); }
  catch { return []; }
}

// A sibling of verify() for maintenance findings. verify() is hard-wired to promotion culprit-ids and
// journal-event recurrence, both wrong for a repo-local, pass-detected finding — so this is a new
// export, not a branch. It takes the store's records and a pass-comparison (which finding-ids the
// current pass detected) and derives lifecycle from re-detection. Reuses VERDICT_BY_STATUS +
// defaultRunCheck/skipRunCheck for an optional mechanical re-check; re-detection stays the primary
// signal. installedVersion()/releaseDates() are not wired: a repo-local finding has no resolved-in-
// version axis, so they would be dead here.
export function verifyMaintenance(records, passComparison, opts = {}) {
  const { runCheck = skipRunCheck, root = process.cwd(),
    timeoutMs = VERIFY_TIMEOUT_MS, maxBuffer = VERIFY_MAX_BUFFER } = opts;
  const detected = passComparison?.detectedIds instanceof Set
    ? passComparison.detectedIds
    : new Set(passComparison?.detectedIds ?? []);
  const scoreboard = [];
  const sections = { persisting: [], resolved: [] };
  const gaps = [];
  const known = new Set();
  for (const r of records) {
    known.add(r.findingId);                         // dismissed records still count as "known"
    if (r.lifecycle === "dismissed") continue;      // a settled fate is not re-scored (verify()'s !p.lifecycle)
    // Any other lifecycle — a legacy "resolved" left on disk — is scored as active: a resolved
    // finding is deleted rather than marked, so there is no locked resolved state to regress from.
    const lifecycle = detected.has(r.findingId) ? "persisting" : "resolved";
    // Optional mechanical corroboration: only a finding carrying a verify:, only when the caller opts
    // in (runCheck !== skipRunCheck). Reuses VERDICT_BY_STATUS verbatim (held/broken/errored/unmeasurable).
    let verdict = null, detail = null;
    if (r.verify) {
      const { status, detail: reason } = runCheck(r.verify, { root, timeoutMs, maxBuffer });
      verdict = VERDICT_BY_STATUS[status] ?? "unmeasurable";
      detail = reason ? `${r.verify} (${reason})` : r.verify;
    }
    // Rename-drift is unavoidable from ids alone (the M4 known limit): an undetected-active record flips
    // to resolved AND is emitted to gaps unless a passing check corroborates the fix, so a moved-not-
    // fixed finding stays visible rather than reading as a clean resolve (verify-before-stating, §M6).
    if (lifecycle === "resolved" && verdict !== "held")
      gaps.push({ id: r.findingId, note: "no longer detected; resolution uncorroborated (possible rename/move)" });
    const row = {
      id: r.findingId, findingKind: r.findingKind, lifecycle,
      passes: lifecycle === "persisting" ? r.passes + 1 : r.passes,
      firstSeen: r.firstSeen, severity: r.severity, confidence: r.confidence, verdict, detail,
    };
    scoreboard.push(row);
    sections[lifecycle].push(row);
  }
  // A detected id with no stored record is new — the playbook holds its finding details and writes it
  // with passes=1. verifyMaintenance only classifies transitions of records that already exist.
  const newIds = [...detected].filter((id) => !known.has(id));
  return { scoreboard, sections, newIds, gaps };
}
