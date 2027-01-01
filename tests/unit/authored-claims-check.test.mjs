// Coverage for scripts/authored-claims-check.mjs — the authored-claims lint (references/evidence.md
// § Authored claims). Fixtures live under an out-of-repo TMPDIR per tests/unit/helpers.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { authoredClaimsLeg, noteLines, proseLines, LINE_REF_RE, MARKER_RE, VERIFIED_MARKER_RE } from "../../scripts/authored-claims-check.mjs";
import "./helpers.mjs";

const SCRIPT = join(process.cwd(), "scripts/authored-claims-check.mjs");

function run(text) {
  const dir = realpathSync(makeTempDir("acc-"));
  const file = join(dir, "artifact.md");
  writeFileSync(file, text);
  const r = spawnSync("node", [SCRIPT, file], { encoding: "utf8" });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || ""), file };
}

// --- Step 1: true positives ---

test("a line reference with no marker is flagged and exits non-zero", () => {
  const { code, out, file } = run("See scripts/validate.mjs:311 for the budget path.\n");
  assert.equal(code, 1);
  assert.match(out, /unverified line-reference claim "scripts\/validate\.mjs:311"/);
  assert.match(out, new RegExp(`${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:1:`));
});

test("a count claim with no marker is noted, not refused (#868)", () => {
  const { code, out } = run("This pattern recurs in 38 sessions across the corpus.\n");
  assert.equal(code, 0, out);
  assert.match(out, /note — .*unverified count claim "38 sessions"/);
});

// --- Step 2: cleared by markers ---

test("a line reference cleared by a same-line (verified: ...) marker exits 0", () => {
  const { code, out } = run(
    "See scripts/validate.mjs:311 (verified: grep -n BUDGET_PATH scripts/validate.mjs).\n"
  );
  assert.equal(code, 0, out);
  assert.match(out, /ok/);
});

test("a count claim cleared by a same-line (assumption) marker exits 0", () => {
  const { code, out } = run("This recurs in 38 sessions (assumption).\n");
  assert.equal(code, 0, out);
  assert.match(out, /ok/);
});

test("a marker on the immediately following line clears the claim", () => {
  const { code, out } = run(
    "See scripts/validate.mjs:311 for the budget path.\n(verified: grep -n BUDGET_PATH scripts/validate.mjs)\n"
  );
  assert.equal(code, 0, out);
});

test("a marker on the immediately preceding line clears the claim", () => {
  const { code, out } = run(
    "(verified: grep -n BUDGET_PATH scripts/validate.mjs)\nSee scripts/validate.mjs:311 for the budget path.\n"
  );
  assert.equal(code, 0, out);
});

test("a marker two lines away does NOT clear the claim (not adjacent)", () => {
  const { code, out } = run(
    "See scripts/validate.mjs:311 for the budget path.\nsome unrelated line\n(verified: grep -n BUDGET_PATH scripts/validate.mjs)\n"
  );
  assert.equal(code, 1, out);
});

// --- Step 3: false-positive guards (QC4) ---

test("an HH:MM timestamp is NOT flagged", () => {
  const { code, out } = run("The run started at 21:06.\n");
  assert.equal(code, 0, out);
});

// --- Step 4: report-template structural field labels (not state claims) ---

test("the canonical Tail field label with a bare N is NOT flagged", () => {
  const { code, out } = run("- Tail (after, last 50 lines):\n");
  assert.equal(code, 0, out);
  assert.match(out, /ok/);
});

test("a genuine count claim in report body text is still noted", () => {
  const { code, out } = run("We touched 5 files during this refactor.\n");
  assert.equal(code, 0, out);
  assert.match(out, /note — .*unverified count claim "5 files"/);
});

test("a real claim written after the Tail label on the same line is still flagged", () => {
  const { code, out } = run("- Tail (after, last 50 lines): see src/foo.mjs:42 for detail\n");
  assert.equal(code, 1, out);
  assert.match(out, /unverified line-reference claim "src\/foo\.mjs:42"/);
});

test("noteLines picks the notes of either check out of its stdout, and nothing else", () => {
  const { out } = run("We touched 5 files.\n");
  assert.deepEqual(noteLines(out), out.split("\n").filter((line) => line.includes("5 files")));
  assert.deepEqual(noteLines("evidence-completeness-check: note — a\nevidence-completeness-check: ok — cmd: x\nb: notice — c\n"),
    ["evidence-completeness-check: note — a"]);
});

// --- CLI shape ---

test("a clean file exits 0 and prints ok", () => {
  const { code, out } = run("Nothing unverified here.\n");
  assert.equal(code, 0);
  assert.match(out, /authored-claims-check: ok/);
});

test("missing arg prints usage and exits 1", () => {
  const r = spawnSync("node", [SCRIPT], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match((r.stdout || "") + (r.stderr || ""), /usage: node scripts\/authored-claims-check\.mjs <file>/);
});

// --- #281: the lines under a report's Tail field are captured tool output, not prose ---

const tailReport = (after = []) => [
  "## Task report",
  "- Evidence: red-green | cmd: `node --test tests/unit/*.test.mjs`",
  "- Tail (after, last 3 lines):",
  "  ran 98 tests in 1.2s",
  "",
  "  2 files changed, 10 insertions(+)",
  "- Deviations: none",
  ...after,
  "",
].join("\n");

test("count claims in an indented Tail body, across a blank line, are not linted", () => {
  const { code, out } = run(tailReport());
  assert.equal(code, 0, out);
});

test("a count claim in prose after the Tail body is still noted", () => {
  const { code, out } = run(tailReport(["- Claims: rewrote 3 files beyond the brief"]));
  assert.equal(code, 0, out);
  assert.match(out, /note — .*:8: unverified count claim "3 files"/);
});

test("an indented Tail field's body ends at its next sibling field", () => {
  const { code, out } = run([
    "- Report:",
    "  - Tail (after, last 1 lines):",
    "    ran 98 tests",
    "  - Deviations: rewrote 4 files",
    "",
  ].join("\n"));
  assert.equal(code, 0, out);
  assert.match(out, /note — .*unverified count claim "4 files"/);
  assert.doesNotMatch(out, /98 tests/);
});

test("proseLines blanks guarded spans and nulls fences, fenced lines and the Tail body", () => {
  const text = ["a `x` b", "```", "code 3 files", "```", "- Tail (after, last 1 lines):", "  5 tests", "end"].join("\n");
  const tailHeader = "- Tail (after, last 1 lines".replace(/./g, " ") + "):";
  assert.deepEqual(proseLines(text), ["a " + " ".repeat(3) + " b", null, null, null, tailHeader, null, "end"]);
});

// A fence opened inside a Tail body belongs to the Tail until it closes, wherever its markers are
// indented — otherwise a stray marker leaves every later line read as code and silences the lint.
const fencedTailReport = (fenceLines) => [
  "- Tail (after, last 2 lines):",
  ...fenceLines,
  "- Deviations: touched 12 files",
  "",
].join("\n");

test("a Tail fence closed flush-left still leaves the prose after it linted", () => {
  const { code, out } = run(fencedTailReport(["  ```", "  ran 98 tests", "```"]));
  assert.equal(code, 0, out);
  assert.match(out, /note — .*:5: unverified count claim "12 files"/);
  assert.doesNotMatch(out, /98 tests/);
});

test("flush-left output inside an indented Tail fence is not linted, and the prose after it is", () => {
  const { code, out } = run(fencedTailReport(["  ```", "ran 98 tests", "  ```"]));
  assert.equal(code, 0, out);
  assert.match(out, /note — .*:5: unverified count claim "12 files"/);
  assert.doesNotMatch(out, /98 tests/);
});

// The next report field line ends the Tail whatever its fence state, so one unpaired fence marker
// in the Tail can't silence every field after it.
const unpairedFenceTailReport = (fenceLines) =>
  fencedTailReport(fenceLines) + "- Claims: 2 failures are pre-existing, see 4 tests\n";

test("a Tail fence that never closes still leaves the report fields after it linted", () => {
  const { code, out } = run(unpairedFenceTailReport(["  ```", "  ran 98 tests"]));
  assert.equal(code, 0, out);
  assert.match(out, /note — .*:4: unverified count claim "12 files"/);
  assert.match(out, /note — .*:5: unverified count claim "4 tests"/);
  assert.doesNotMatch(out, /98 tests/);
});

test("an unpaired fence marker inside Tail output still leaves the report fields after it linted", () => {
  const { code, out } = run(unpairedFenceTailReport(["  +++ b/README.md", "  ```bash", "  ran 98 tests"]));
  assert.equal(code, 0, out);
  assert.match(out, /note — .*:5: unverified count claim "12 files"/);
  assert.match(out, /note — .*:6: unverified count claim "4 tests"/);
  assert.doesNotMatch(out, /98 tests/);
});

test("the exported markers: verified and assumption clear a claim, unrun never does", () => {
  assert.ok(MARKER_RE.test("(verified: wc -l a.md)") && MARKER_RE.test("(Assumption)"));
  assert.ok(!MARKER_RE.test("(unrun: needs Task 2)"));
  assert.ok(VERIFIED_MARKER_RE.test("x (verified: node --test → 3 pass)"));
  assert.ok(!VERIFIED_MARKER_RE.test("(assumption)"));
});

test("LINE_REF_RE is the global line-reference pattern, read with matchAll", () => {
  const refs = [..."see scripts/x.mjs:12-20 and b.md:3".matchAll(LINE_REF_RE)].map((m) => [m[1], m[2]]);
  assert.deepEqual(refs, [["scripts/x.mjs", "12"], ["b.md", "3"]]);
});

test("a count claim marked only (unrun: …) is still noted", () => {
  const { code, out } = run("This touches 3 files (unrun: not a claim marker).\n");
  assert.equal(code, 0, out);
  assert.match(out, /note — .*unverified count claim "3 files"/);
});

// What the leg refuses and what it only notes on one line.
const claimsOn = (line) => {
  const { findings, notes } = authoredClaimsLeg(`${line}\n`, { planPath: "plan.md" });
  return [findings.length, notes.length];
};

test("a `Red if` line is a prediction: the counts and paths in it are no claims", () => {
  assert.deepEqual(claimsOn('- Red if "keeps 2 lines": it returns 3 files, see src/a.mjs:12'), [0, 0]);
  assert.deepEqual(claimsOn("- It returns 3 files"), [0, 1]);
  assert.deepEqual(claimsOn("- Red if: it returns 3 files\r"), [0, 0], "the lone-test form, in a CRLF plan");
});

test("a line that only opens like a `Red if` line is prose: its counts and paths are claims", () => {
  assert.deepEqual(claimsOn("- Red if nobody looks, scripts/a.mjs:999 already validates the token and 14 files use it"), [1, 1]);
  assert.deepEqual(claimsOn("- Red if-less prose: there are 7 files"), [0, 1]);
  assert.deepEqual(claimsOn('- Red if "keeps 2 lines"'), [0, 1]);
});
