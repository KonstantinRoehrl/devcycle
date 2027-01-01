// scripts/accepted-findings.mjs — the findings of accepted tasks, handed to the branch review (#868).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { numberedFindings } from "../../src/execute/task-verdict.mjs";
import { cleanEnv, makeRepo, writeInto } from "./helpers.mjs";

const script = (name) => join(process.cwd(), "scripts", name);
const ROUND = ".devcycle/review/round-1";
const ADDED = `${ROUND}/_added.json`;
const line = (task, round, outcome, retry = 0) =>
  `- [2026-12-31T10:0${round}:00Z] task=${task} event=review-verdict outcome=${outcome} ref=.devcycle/findings/${task}-round-${round}.md key=${task}/review-verdict/${round}/${retry}\n`;
const planTask = (n, file) => [`### Task ${n}: T`, "**Files:**", `- Modify: ${file}`, "**Evidence:** red-green", ""].join("\n");

function cycle(lines, findings) {
  const dir = makeRepo();
  writeInto(dir, "docs/plan.md", ["# P", "", planTask(1, "src/a.mjs"), planTask(2, "src/b.mjs"), "## Dispatch Map", "", "- Wave 1: Task 1, Task 2", ""].join("\n"));
  writeInto(dir, ".devcycle/ledger.md", `Plan: \`docs/plan.md\`\n${lines.join("")}`);
  for (const [name, text] of Object.entries(findings)) writeInto(dir, `.devcycle/findings/${name}.md`, text);
  for (const file of ["src/a.mjs", "src/b.mjs", "src/other.mjs"]) writeInto(dir, file, "export {};\n");
  return dir;
}
function run(dir, name, args) {
  const r = spawnSync(process.execPath, [script(name), ...args], { cwd: dir, encoding: "utf8", env: cleanEnv() });
  return { status: r.status, out: r.stdout ? JSON.parse(r.stdout) : null, stderr: r.stderr };
}
const collect = (dir) => run(dir, "accepted-findings.mjs", ["--dir", ROUND]);
const added = (dir) => JSON.parse(readFileSync(join(dir, ADDED), "utf8"));

test("the findings of an accepted task go into the round's added file, each with a place, and the merge takes them", () => {
  const dir = cycle([line(1, 1, "rejected (blocking 1)"), line(1, 2, "accepted"), line(2, 1, "accepted")], {
    "1-round-1": "Verdict: needs-changes\nCulprit: novel:x\n\n1. [high] fixed since\n",
    "1-round-2": "Verdict: accept\n\n1. [medium] The retry hides the first error\n   in src/other.mjs:12, so a log shows only the last.\n2. [low] Resolved.\n",
    "2-round-1": "Verdict: accept\n\n1. [low] A name says less than it could\n",
  });
  const r = collect(dir);
  assert.deepEqual([r.status, r.out.findings], [0, 2], r.stderr);
  assert.deepEqual(added(dir), { lenses: [{ key: "task-review", findings: [
    { file: "src/other.mjs", line: 12, claim: "Task 1's review: The retry hides the first error in src/other.mjs:12, so a log shows only the last.", severity: "medium", measuredAgainst: "task 1's brief" },
    { file: "src/b.mjs", line: null, claim: "Task 2's review: A name says less than it could", severity: "low", measuredAgainst: "task 2's brief" },
  ] }] });
  const merged = run(dir, "lens-results.mjs", ["propose-merges", "--dir", ".devcycle/review/standalone", "--from", ADDED]);
  assert.deepEqual([merged.status, merged.out.findings], [0, 2], merged.stderr);
});

test("an accepted task also hands on the medium and low findings of its earlier rounds, each once", () => {
  const dir = cycle([line(1, 1, "rejected (blocking 1)"), line(1, 2, "accepted")], {
    "1-round-1": "Verdict: needs-changes\nCulprit: novel:x\n\n1. [high] settled by the fix\n2. [medium] left open by the fix\n3. [low] listed again\n",
    "1-round-2": "Verdict: accept\n\n1. [low] listed again\n2. [medium] Resolved.\n",
  });
  const r = collect(dir);
  assert.deepEqual([r.status, r.out.findings], [0, 2], r.stderr);
  assert.deepEqual(added(dir).lenses[0].findings.map((f) => [f.severity, f.claim]), [
    ["medium", "Task 1's review: left open by the fix"],
    ["low", "Task 1's review: listed again"],
  ]);
});

test("a task a red gate reopened keeps the findings of its first accept, and the gate's capture is no findings file", () => {
  const gate = "- [2026-12-31T10:01:30Z] task=1 event=review-verdict outcome=rejected (green gate: exit 1) ref=.devcycle/evidence/1-gate.txt key=1/review-verdict/1/1\n";
  const dir = cycle([line(1, 1, "accepted"), gate, line(1, 2, "accepted")], {
    "1-round-1": "Verdict: accept\n\n1. [medium] noted before the gate ran\n",
    "1-round-2": "Verdict: accept\n",
  });
  writeInto(dir, ".devcycle/evidence/1-gate.txt", "1. [low] a line a test printed\n# exit 1\n");
  const r = collect(dir);
  assert.deepEqual([r.status, r.out.findings], [0, 1], r.stderr);
  assert.equal(added(dir).lenses[0].findings[0].claim, "Task 1's review: noted before the gate ran");
});

test("a finding's place is a file of the checkout with a positive line, else the task's first file", () => {
  const texts = {
    "The test server binds 127.0.0.1:0": ["src/a.mjs", null],
    "The run started at 10.30:00": ["src/a.mjs", null],
    "The page at http://127.0.0.1:8080 stays open": ["src/a.mjs", null],
    "The header of src/other.mjs:0 is empty": ["src/a.mjs", null],
    "The old name is still in src/gone.mjs:3": ["src/a.mjs", null],
    "The server on 127.0.0.1:0 is opened at src/other.mjs:4": ["src/other.mjs", 4],
    "The retry is lost in src/other.mjs:12.": ["src/other.mjs", 12],
    "The guard in b.mjs:7 is inverted": ["src/b.mjs", 7],
  };
  const list = Object.keys(texts).map((text, i) => `${i + 1}. [low] ${text}\n`).join("");
  const dir = cycle([line(1, 1, "accepted")], { "1-round-1": `Verdict: accept\n\n${list}` });
  writeInto(dir, "docs/plan.md", ["# P", "", planTask(1, "src/a.mjs, src/b.mjs"), "## Dispatch Map", "", "- Wave 1: Task 1", ""].join("\n"));
  const r = collect(dir);
  assert.equal(r.status, 0, r.stderr);
  const places = added(dir).lenses[0].findings.map((f) => [f.claim.replace("Task 1's review: ", ""), [f.file, f.line]]);
  assert.deepEqual(Object.fromEntries(places), texts);
  const merged = run(dir, "lens-results.mjs", ["propose-merges", "--dir", ".devcycle/review/standalone", "--from", ADDED]);
  assert.equal(merged.status, 0, merged.stderr);
});

test("a task whose latest verdict is no accept hands nothing on, and no file is written for nothing", () => {
  const dir = cycle([line(1, 1, "accepted"), line(1, 1, "rejected (green gate: exit 1)", 1), line(2, 1, "accepted")], {
    "1-round-1": "Verdict: accept\n\n1. [medium] still open in the fix\n",
    "2-round-1": "Verdict: accept\n",
  });
  const r = collect(dir);
  assert.deepEqual([r.status, r.out.findings, r.out.from], [0, 0, null], r.stderr);
  assert.equal(existsSync(join(dir, ADDED)), false);
});

test("the coordinator's own added findings stay, and a rerun replaces only this source", () => {
  const dir = cycle([line(2, 1, "accepted")], { "2-round-1": "Verdict: accept\n\n1. [low] a nit\n" });
  const own = { key: "process", findings: [{ file: "x", line: null, claim: "c", severity: "high", measuredAgainst: "m" }] };
  writeInto(dir, ADDED, JSON.stringify({ lenses: [own] }));
  collect(dir);
  collect(dir);
  assert.deepEqual(added(dir).lenses.map((lens) => [lens.key, lens.findings.length]), [["process", 1], ["task-review", 1]]);
});

test("numberedFindings keeps a finding's following lines, stops at a heading and drops a quoted or resolved one", () => {
  const text = "Verdict: accept\n\n1. [low] first\n   goes on\n\n   and on\n## Notes\nnot part of it\n```\n2. [high] quoted\n```\n3. [medium] Resolved.\nold detail\n4. [medium] last\n";
  assert.deepEqual(numberedFindings(text), [{ severity: "low", text: "first goes on and on" }, { severity: "medium", text: "last" }]);
});
