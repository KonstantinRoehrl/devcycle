import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TASK_LINE_BOUND, taskSizeLeg } from "../../src/plan/task-size-check.mjs";

const block = (num, estimate, files = ["src/a.mjs"]) => [
  `### Task ${num}: T${num}`, "", "**Files:**", ...files.map((f) => `- Modify: ${f}`), "", "**Evidence:** red-green",
  ...(estimate === null ? [] : [`**Estimated lines:** ${estimate}`]), "", "- [ ] step", "",
].join("\n");

test("an estimate up to the bound passes with no reason, and a reason there is ignored", () => {
  for (const estimate of ["1", String(TASK_LINE_BOUND), "20 — small"])
    assert.deepEqual(taskSizeLeg(block(1, estimate)), { findings: [], notes: [] }, estimate);
});

test("a wide edit under the bound is one task: twelve files need no reason", () => {
  const files = Array.from({ length: 12 }, (_, i) => `src/f${i}.mjs`);
  assert.deepEqual(taskSizeLeg(block(1, "240", files)), { findings: [], notes: [] });
});

test("above the bound a task fails without a reason, and with one it is a note", () => {
  const { findings, notes } = taskSizeLeg(block(1, "501") + block(2, "640 — one rename, no part works alone"));
  assert.equal(findings.length, 1);
  assert.match(findings[0], /^Task 1: 501 estimated lines is above the 500-line bound — split it/);
  assert.deepEqual(notes, ["Task 2: 640 estimated lines, above 500: one rename, no part works alone"]);
});

test("a task with no estimate fails, and a fenced example is not one", () => {
  assert.match(taskSizeLeg(block(3, null)).findings[0], /^Task 3: no \*\*Estimated lines:\*\* line/);
  const fenced = `${block(4, null)}\`\`\`text\n**Estimated lines:** 20\n\`\`\`\n`;
  assert.match(taskSizeLeg(fenced).findings[0], /^Task 4: no \*\*Estimated lines:\*\* line/);
});

test("a value that is not a positive integer with an optional reason is malformed", () => {
  for (const value of ["", "0", "-5", "about 300", "~300", "1.5", "640 —", "640 - a hyphen, not an em dash", "640 no dash"]) {
    const { findings } = taskSizeLeg(block(1, value));
    assert.equal(findings.length, 1, value);
    assert.match(findings[0], /^Task 1: malformed \*\*Estimated lines:\*\* value/, value);
  }
});

test("the planning playbook states the bound the gate enforces", () => {
  const playbook = readFileSync(new URL("../../playbooks/planning-waves.md", import.meta.url), "utf8");
  const stated = [...playbook.matchAll(/(\d+) changed lines/g)].map((m) => Number(m[1]));
  assert.deepEqual(stated, [TASK_LINE_BOUND]);
});
