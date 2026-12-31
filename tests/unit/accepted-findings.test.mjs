// scripts/accepted-findings.mjs — the findings of accepted tasks, handed to the branch review (#868).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { numberedFindings } from "../../scripts/task-verdict.mjs";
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
