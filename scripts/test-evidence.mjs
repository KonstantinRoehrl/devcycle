// Whether a captured test command ran any test, for every stack devcycle meets: the one owner of how an
// after capture is read (references/evidence.md § Whether a test ran). It knows the shapes a test count
// takes, not a list of runners. Output it cannot read is no failure: the task's reviewer judges it, and
// its accept counts only with a line quoted from the run, which this module looks up.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import platform from "../workflows/lib/platform.js";

// Runners colour their output even when piped to a file, so it is read escape-stripped.
const ANSI_ESCAPE_RE = /\x1b\[[0-?]*[ -\/]*[@-~]/g;
// The lines capture-evidence.mjs writes around the output.
const CAPTURE_LINE_RE = /^# (?:devcycle-[a-z-]+:|exit -?\d+\s*$)/;

// How many tests passed or failed.
const OUTCOME_COUNTS = [
  /(?:^|[\s#ℹ(])(?:pass|fail)[ \t]+(\d+)\b/gim,
  /\b(\d+)[ \t]+(?:pass|fail)(?:ed|ing)?\b/gi,
  /\b(?:passed|failed|succeeded):[ \t]*(\d+)\b/gi,
];
// How many tests the run held. A skipped test did not run, so the skips printed beside one are taken off.
const TOTAL_COUNTS = [
  /\bRan (\d+) tests?\b/gi,
  /\bTests(?: run)?[ \t]*[:=][ \t]*(\d+)[ \t]*,/gi,
  /\b(\d+) (?:tests?|examples?|specs?|scenarios?|runs?), (?:with )?\d+ (?:assertions?|failures?)\b/gi,
  /\bTest run with (\d+) tests?\b/gi,
  /\btests failed out of (\d+)\b/gi,
];
const SKIPPED_COUNTS = /\b(\d+) (?:skips?|skipped|pending)\b|\b(?:skipped|pending)[ \t]*[=:][ \t]*(\d+)/gi;
// unittest prints its skips two lines under its count.
const SKIPS_WITHIN_LINES = 3;
// go test prints a line per package and no count.
const PACKAGE_RESULT_RE = /^ok[ \t]+\S+[ \t]+(?:[\d.]+s|\(cached\))(?!.*\[no tests to run\])|^FAIL[ \t]+\S+[ \t]+[\d.]+s/m;
const NO_TEST_MESSAGES = [
  /\bno (?:matching )?(?:tests?|examples?|specs?|scenarios?)(?: files?| cases?)?(?: (?:were|was|is|are|have been))? (?:found|ran|run|to run|executed|available|match(?:es|ing)?|selected|collected|discovered)\b/i,
  /\[no test files\]|\bNOTESTS\b/,
  /\ball (?:tests|examples|specs) (?:have been|were) (?:excluded|filtered out|skipped)\b/i,
  // A summary line that counts skipped tests and nothing else.
  /^[=\s]*(?:Tests:?\s+)?\d+ (?:skipped|deselected|todo)\b(?:, \d+ (?:skipped|deselected|todo|total)\b)*(?: \(\d+\))?(?: in [\d.]+s)?[=\s]*$/im,
];

const KARMA_TOTAL_RE = /^\s*TOTAL:\s+(\d+)\s+(?:SUCCESS|FAILED)\b/gm;
const KARMA_EXECUTED_RE = /Executed (\d+) of (\d+)(?: \(skipped (\d+)\))?([^\n]*)/g;

// Karma prints SUCCESS or FAILED instead of counts: its TOTAL line, or — the dots reporter prints none — its
// last Executed line when that reports FAILED wherever the run stopped, or SUCCESS once complete. It prints
// one such line per spec, so a last one still short of its total is a run cut off. Null: not Karma output.
function karmaRan(plain) {
  const totals = [...plain.matchAll(KARMA_TOTAL_RE)];
  if (totals.length) return totals.some((m) => Number(m[1]) > 0);
  const last = [...plain.matchAll(KARMA_EXECUTED_RE)].at(-1);
  if (!last) return null;
  const [, ran, total, skipped = "0", rest] = last;
  if (/\bFAILED\b/.test(rest)) return true;
  return Number(ran) > 0 && Number(ran) + Number(skipped) === Number(total) && /\bSUCCESS\b/.test(rest);
}

const outcomeCounts = (plain) => OUTCOME_COUNTS.flatMap((re) => [...plain.matchAll(re)].map((m) => Number(m[1])));

function totalCounts(plain) {
  return TOTAL_COUNTS.flatMap((re) => [...plain.matchAll(re)].map((m) => {
    const beside = plain.slice(m.index).split("\n", SKIPS_WITHIN_LINES).join("\n");
    const skipped = [...beside.matchAll(SKIPPED_COUNTS)].map((s) => Number(s[1] ?? s[2]));
    return Number(m[1]) - Math.max(0, ...skipped);
  }));
}

// "ran": the output shows a test that ran. "none": it says that none did, or says nothing at all.
// "unrecognised": this reader cannot tell. A run over several packages may hold both signs, and one test
// that ran decides it.
export function testEvidence(capture) {
  const plain = capture.replace(ANSI_ESCAPE_RE, "").split(/\r?\n/).filter((line) => !CAPTURE_LINE_RE.test(line)).join("\n");
  if (!plain.trim()) return "none";
  const karma = karmaRan(plain);
  const counts = [...outcomeCounts(plain), ...totalCounts(plain)];
  if (karma || PACKAGE_RESULT_RE.test(plain) || counts.some((n) => n > 0)) return "ran";
  return karma === false || counts.length || NO_TEST_MESSAGES.some((re) => re.test(plain)) ? "none" : "unrecognised";
}

const TEST_CLASS_RE = /^-\s*Evidence:\s*`*(?:red-green|green-green)\b/m;

// The files a report's `- Before:` or `- After:` lines name, each value being "<path> (exit <n>)".
export const evidenceFiles = (report, key) =>
  [...report.matchAll(new RegExp(`^-\\s*${key}:\\s*(\\S+)`, "gm"))].map((m) => m[1].replaceAll("`", ""));

const readText = (path) => (existsSync(path) && statSync(path).isFile() ? readFileSync(path, "utf8") : null);

// The after capture of a red-green or green-green report when testEvidence cannot read it, else null.
export function unrecognisedAfter(root, report) {
  const [after] = TEST_CLASS_RE.test(report) ? evidenceFiles(report, "After") : [];
  const text = after ? readText(resolve(root, after)) : null;
  return text !== null && testEvidence(text) === "unrecognised" ? after : null;
}

const PROOF_FORM = "Tests ran: <file> — <one line of that file>";

// What a reviewer is told about an after capture devcycle cannot read.
export const proofRequest = (after) =>
  `devcycle cannot tell from \`${after}\` whether any test ran, so you decide it. Reject unless one did. ` +
  `An accept needs this line under its verdict: \`${PROOF_FORM}\`. Copy a line that shows a test ran, unchanged, from ` +
  "that capture, from a before or red capture of the same command, or from a result file the runner wrote and git " +
  "ignores (a test report). A line that only says the build succeeded proves nothing. An accept without it does not count.";

const PROOF_LINE_RE = /^\s*(?:#{1,6}\s+|[-+]\s+)?Tests ran:\s*(.+?)\s+(?:—|–|--?)\s+(.+?)\s*$/i;
// Markdown emphasis and code marks are the reviewer's styling, and spacing survives no copy.
const normalized = (line) => line.replace(ANSI_ESCAPE_RE, "").replace(/[*`]/g, "").replace(/\s+/g, " ").trim();
const captureCommand = (text) => text.split("\n", 1)[0].match(/^# devcycle-cmd: (.+?)\s*$/)?.[1];

function gitIgnores(root, rel) {
  return spawnSync("git", ["-C", root, "check-ignore", "-q", "--", rel]).status === 0;
}

// Why `file` is no place to quote a run from, or null.
function sourceProblem(root, report, after, file) {
  const path = resolve(root, file);
  const rel = platform.repoPath(root, path);
  const text = existsSync(path) && !rel.startsWith("..") ? readText(path) : null;
  if (text === null) return `${file} is no file in this checkout`;
  const at = (named) => resolve(root, named) === path;
  if (at(after)) return null;
  if (evidenceFiles(report, "Before").some(at))
    return captureCommand(text) === captureCommand(readText(resolve(root, after))) ? null : `${file} captured another command than ${after}`;
  return !rel.startsWith(".devcycle/") && gitIgnores(root, rel) ? null : `${file} is neither a capture this report names nor a result file git ignores`;
}

function quoteProblem(root, report, after, { file, quote }) {
  const problem = sourceProblem(root, report, after, file);
  if (problem) return problem;
  const wanted = normalized(quote).replace(/^["'](.*)["']$/, "$1");
  const lines = readText(resolve(root, file)).split(/\r?\n/).filter((line) => !CAPTURE_LINE_RE.test(line));
  if (!/[\p{L}\d]/u.test(wanted) || !lines.some((line) => normalized(line).includes(wanted))) return `${file} holds no line "${quote}"`;
  return testEvidence(quote) === "none" ? `"${quote}" says that no test ran` : null;
}

// Why an accept in `findings` does not show that a test ran, or null when it does or needs no proof: only
// an after capture testEvidence cannot read asks for one.
export function testProofProblem(root, report, findings) {
  const after = unrecognisedAfter(root, report);
  if (!after) return null;
  const quotes = findings.split("\n").map((line) => line.replace(/[*`]/g, "").match(PROOF_LINE_RE)).filter(Boolean)
    .map(([, file, quote]) => ({ file, quote }));
  if (!quotes.length) return `${after} shows no test summary devcycle knows, and the accept has no "${PROOF_FORM}" line`;
  const problems = quotes.map((proof) => quoteProblem(root, report, after, proof));
  return problems.includes(null) ? null : problems.join("; ");
}
