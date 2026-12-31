// Whether a captured test command ran any test, for every stack devcycle meets: the one owner of how an
// after capture is read (references/evidence.md § Whether a test ran). It knows the shapes a test count
// takes, not a list of runners. Output it cannot read is no failure: the task's reviewer judges it, and
// its accept counts only with a line quoted from the run, which this module looks up. It also owns how a
// report names its captures and where they are found.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import platform from "../workflows/lib/platform.js";
import { gitIn } from "../src/core/git.mjs";

// Runners colour their output even when piped to a file, so it is read escape-stripped.
const ANSI_ESCAPE_RE = /\x1b\[[0-?]*[ -\/]*[@-~]/g;
// The lines capture-evidence.mjs writes around the output.
const CAPTURE_LINE_RE = /^# (?:devcycle-[a-z-]+:|exit -?\d+\s*$)/;

// How many tests passed, and how many failed: no failure says nothing about how many ran.
const PASS_COUNTS = [
  /(?:^|[\s#ℹ(])pass[ \t]+(\d+)\b/gim,
  /\b(\d+)[ \t]+pass(?:ed|ing)?\b/gi,
  /\b(?:passed|succeeded):[ \t]*(\d+)\b/gi,
];
const FAIL_COUNTS = [
  /(?:^|[\s#ℹ(])fail[ \t]+(\d+)\b/gim,
  /\b(\d+)[ \t]+fail(?:ed|ing)?\b/gi,
  /\bfailed:[ \t]*(\d+)\b/gi,
];
// How many tests the run held. A skipped test did not run, so the skips printed beside one are taken off.
const TOTAL_COUNTS = [
  /\bRan (\d+) tests?\b/gi,
  /\bTests(?: run)?[ \t]*[:=][ \t]*(\d+)[ \t]*,/gi,
  /\b(\d+) (?:tests?|examples?|specs?|scenarios?|runs?), (?:with )?(?:\d+ tests? skipped and )?\d+ (?:assertions?|failures?)\b/gi,
];
// ctest and Swift Testing count a skipped test into their total and name each one on a line of its own.
const NAMED_SKIPS = [
  { total: /\btests failed out of (\d+)\b/gi, skipped: /^[ \t]*\d+ - .+ \(Skipped\)[ \t]*$/gm },
  { total: /\bTest run with (\d+) tests?\b/gi, skipped: /^\S+[ \t]+Test (?:"[^"]*"|\S+) skipped[.:]/gm },
];
const SKIPPED_COUNTS = /\b(\d+) (?:tests? )?(skips?|skipped|pendings?|omissions?)\b|\b(skipped|pending)[ \t]*[=:][ \t]*(\d+)/gi;
// unittest prints its skips two lines under its count.
const SKIPS_WITHIN_LINES = 3;
// go test prints a line per package and no count.
const PACKAGE_RESULT_RE = /^ok[ \t]+\S+[ \t]+(?:[\d.]+s|\(cached\))(?!.*\[no tests to run\])|^FAIL[ \t]+\S+[ \t]+[\d.]+s/m;
// `swift test --parallel` gives no XCTest count, only a line per test, worded alike for a skipped one, above
// Swift Testing's own footer of 0 tests.
const XCTEST_PROGRESS_RE = /^\[\d+\/\d+\] Testing \S+\.\S+\/\S+[ \t]*$/m;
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

const matchedCounts = (plain, patterns) => patterns.flatMap((re) => [...plain.matchAll(re)].map((m) => Number(m[1])));
const sum = (numbers) => numbers.reduce((total, n) => total + n, 0);

// The skips one line counts: kinds add up (test-unit's pendings and omissions), a repeat of one does not.
function skipsOnLine(line) {
  const kinds = {};
  for (const m of line.matchAll(SKIPPED_COUNTS)) {
    const kind = (m[2] ?? m[3]).slice(0, 4).toLowerCase();
    kinds[kind] = Math.max(kinds[kind] ?? 0, Number(m[1] ?? m[4]));
  }
  return sum(Object.values(kinds));
}

function totalCounts(plain) {
  const beside = TOTAL_COUNTS.flatMap((re) => [...plain.matchAll(re)].map((m) => {
    const lines = plain.slice(m.index).split("\n", SKIPS_WITHIN_LINES);
    return Number(m[1]) - Math.max(0, ...lines.map(skipsOnLine));
  }));
  const named = NAMED_SKIPS.flatMap(({ total, skipped }) => {
    const totals = matchedCounts(plain, [total]);
    return totals.length ? [sum(totals) - [...plain.matchAll(skipped)].length] : [];
  });
  return [...beside, ...named];
}

// "ran": the output shows a test that ran. "none": it says that none did, or says nothing at all.
// "unrecognised": this reader cannot tell. A run over several packages may hold both signs, and one test
// that ran decides it.
export function testEvidence(capture) {
  const plain = capture.replace(ANSI_ESCAPE_RE, "").split(/\r?\n/).filter((line) => !CAPTURE_LINE_RE.test(line)).join("\n");
  if (!plain.trim()) return "none";
  const karma = karmaRan(plain);
  const counted = [...matchedCounts(plain, PASS_COUNTS), ...totalCounts(plain)];
  const ran = [...counted, ...matchedCounts(plain, FAIL_COUNTS)].some((n) => n > 0);
  if (karma || PACKAGE_RESULT_RE.test(plain) || ran) return "ran";
  if (XCTEST_PROGRESS_RE.test(plain)) return "unrecognised";
  return karma === false || counted.length || NO_TEST_MESSAGES.some((re) => re.test(plain)) ? "none" : "unrecognised";
}

const TEST_CLASS_RE = /^-\s*Evidence:\s*`*(?:red-green|green-green)\b/m;
// The same two classes, for a caller that reads the plan and not a report.
export const isTestClass = (evidenceClass) => evidenceClass === "red-green" || evidenceClass === "green-green";

// The values of a report's `- Before:`, `- After:` or `- Red:` lines, each "<path> (exit <n>)", and the paths
// they name. Every reader of those lines takes them from here. capture-evidence.mjs prints the path first and it
// ends in .txt, so a Red line, which an implementer may also write as prose, is one of them only when it opens so.
export const evidenceLines = (report, key) =>
  [...report.matchAll(new RegExp(`^-\\s*${key}:[ \\t]*(.*)$`, "gm"))].map((m) => m[1])
    .filter((value) => key !== "Red" || evidencePath(value).endsWith(".txt"));
// Markdown marks, closing punctuation and a status typed without a space are not part of the path.
export const evidencePath = (value) =>
  value.trim().split(/\s+|\(exit\b/)[0].replace(/[*`]/g, "").replace(/[.,;:]+$/, "");
export const evidenceFiles = (report, key) => evidenceLines(report, key).map(evidencePath).filter(Boolean);

// A relative path is read against `base`, then against the report's own directory. One found in neither
// comes back against `base`, for the caller's not-found message.
export function resolveEvidence(path, reportFile, base = process.cwd()) {
  if (isAbsolute(path) && existsSync(path)) return path;
  const found = [base, dirname(reportFile)].map((dir) => resolve(dir, path)).find((candidate) => existsSync(candidate));
  return found ?? resolve(base, path);
}

const readText = (path) => (path && existsSync(path) && statSync(path).isFile() ? readFileSync(path, "utf8") : null);
const resolveNamed = (root, reportFile, path) => resolveEvidence(path, resolve(root, reportFile), root);

// The after capture a red-green or green-green report names, with its text, null when nobody can read it.
function afterCapture(root, report, reportFile) {
  if (!TEST_CLASS_RE.test(report)) return null;
  const [named] = evidenceFiles(report, "After");
  return { named, text: named ? readText(resolveNamed(root, reportFile, named)) : null };
}

// The after capture a reviewer has to judge, else null: one testEvidence cannot read. One that cannot be
// opened is among them, since nothing then says a test ran.
export function unrecognisedAfter(root, report, reportFile) {
  const after = afterCapture(root, report, reportFile);
  if (!after || (after.text !== null && testEvidence(after.text) !== "unrecognised")) return null;
  return after.named ?? null;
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
  return gitIn(root, ["check-ignore", "-q", "--", rel]).status === 0;
}

// A path as the disk spells it, so that neither a link nor another case leads a quote out of the checkout or
// into .devcycle/; null when there is no such file. Only the native call returns the on-disk case.
function onDisk(path) {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

// The text of the file a quote names, or why it is no place to quote a run from. `after` is the report's
// after capture.
function quoteSource(root, report, reportFile, after, file) {
  const at = (named) => onDisk(resolveNamed(root, reportFile, named));
  const path = at(file);
  const rel = path && platform.repoPath(onDisk(root), path);
  const text = path && !rel.startsWith("..") && !isAbsolute(rel) ? readText(path) : null;
  if (text === null) return { problem: `${file} is no file in this checkout` };
  if (path === at(after.named)) return { text };
  if (["Before", "Red"].flatMap((key) => evidenceFiles(report, key)).some((named) => at(named) === path))
    return captureCommand(text) === captureCommand(after.text) ? { text } : { problem: `${file} captured another command than ${after.named}` };
  return !rel.startsWith(".devcycle/") && gitIgnores(root, rel)
    ? { text }
    : { problem: `${file} is neither a capture this report names nor a result file git ignores` };
}

function quoteProblem(root, report, reportFile, after, { file, quote }) {
  const { problem, text } = quoteSource(root, report, reportFile, after, file);
  if (problem) return problem;
  const wanted = normalized(quote).replace(/^["'](.*)["']$/, "$1");
  const lines = text.split(/\r?\n/).filter((line) => !CAPTURE_LINE_RE.test(line));
  if (!/[\p{L}\d]/u.test(wanted) || !lines.some((line) => normalized(line).includes(wanted))) return `${file} holds no line "${quote}"`;
  return testEvidence(quote) === "none" ? `"${quote}" says that no test ran` : null;
}

// Why an accept in `findings` does not show that a test ran, or null when it does or needs no proof: an
// after capture testEvidence cannot read asks for a quote, and one nobody can open is never proven.
export function testProofProblem(root, report, findings, reportFile) {
  const after = afterCapture(root, report, reportFile);
  if (!after) return null;
  if (after.text === null) {
    const what = after.named ? `${after.named} cannot be read` : 'the report names no "- After:" capture';
    return `${what}, so nothing shows that a test ran`;
  }
  if (testEvidence(after.text) !== "unrecognised") return null;
  const quotes = findings.split("\n").map((line) => line.replace(/[*`]/g, "").match(PROOF_LINE_RE)).filter(Boolean)
    .map(([, file, quote]) => ({ file, quote }));
  if (!quotes.length) return `${after.named} shows no test summary devcycle knows, and the accept has no "${PROOF_FORM}" line`;
  const problems = quotes.map((proof) => quoteProblem(root, report, reportFile, after, proof));
  return problems.includes(null) ? null : problems.join("; ");
}
