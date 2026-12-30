// scripts/task-commit.mjs under a walk=session row (#675): the task's own tests stand in for the review and the gate.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { commitAll, makeRepo, sh, writeInto } from "./helpers.mjs";

const SCRIPT = resolve("scripts/task-commit.mjs");
const RUN = "0123456789abcdef";
const OWN = "node check.mjs";
const PLAN = [
  "# Plan", "", "**Verification gate:** `node gate.mjs`", "",
  "### Task 1: code", "", "**Files:**", "- Modify: src/a.txt", "", "**Evidence:** red-green", `**Test command:** \`${OWN}\``, "",
  "### Task 2: note", "", "**Files:**", "- Create: `notes/n.md`", "", "**Evidence:** convention (`node check.mjs`)", "**Untracked output:** `notes/n.md`", "",
  "## Dispatch Map", "", "- Wave 1: Task 1", "- Wave 2: Task 2", "",
].join("\n");
const capture = (exit) => `# devcycle-cmd: ${OWN}\nran\n# exit ${exit}\n`;

function fixture({ row = "manual chosen=2026-12-30T10:00:00Z via=answer walk=session", content = "good\n", before = 1, after = 0, red = null, plan = PLAN, prints = "# pass 1", during = "" } = {}) {
  const dir = makeRepo();
  sh("git", ["config", "user.name", "devcycle-test"], { cwd: dir });
  sh("git", ["config", "user.email", "test@devcycle.invalid"], { cwd: dir });
  writeInto(dir, ".gitignore", ".devcycle/\nnotes/\n");
  writeInto(dir, "docs/plan.md", plan);
  writeInto(dir, "check.mjs", `import { readFileSync } from "node:fs";\n${during}\nconsole.log(${JSON.stringify(prints)});\n` + 'process.exit(readFileSync("src/a.txt", "utf8") === "good\\n" ? 0 : 1);\n');
  writeInto(dir, "gate.mjs", "process.exit(1);\n");
  writeInto(dir, "src/a.txt", "seed\n");
  writeInto(dir, "src/other.txt", "seed\n");
  commitAll(dir, "chore: seed");
  const cut = sh("git", ["rev-parse", "--short", "HEAD"], { cwd: dir }).trim();
  sh("git", ["checkout", "-q", "-b", "feat/topic"], { cwd: dir });
  writeInto(dir, ".devcycle/state.md", `# devcycle state\n- stage: execution\n- branch: feat/topic (cut from main at ${cut})\n- run: ${RUN}\n- drive: ${row}\n`);
  writeInto(dir, ".devcycle/ledger.md", "Plan: `docs/plan.md`\n\n- [2999-01-01T00:00:00Z] task=base event=gate outcome=base green (k) ref=none\n");
  writeInto(dir, "src/a.txt", content);
  if (before !== null) writeInto(dir, ".devcycle/evidence/1-before.txt", capture(before));
  if (after !== null) writeInto(dir, ".devcycle/evidence/1-after.txt", capture(after));
  if (red !== null) writeInto(dir, ".devcycle/evidence/1-red.txt", capture(red));
  return dir;
}
function commitTask(dir, { task = "1", cmd = OWN, status = 0, extra = [], env: more = {} } = {}) {
  const env = { ...process.env, ...more, DEVCYCLE_RUNS_DIR: makeTempDir("in-session-runs-") };
  delete env.CLAUDE_CODE_SESSION_ID;
  const r = spawnSync(process.execPath, [SCRIPT, "--run", RUN, "--task", task, "--plan", "docs/plan.md", "--test-cmd", cmd, "--subject", "feat: a", ...extra], { cwd: dir, encoding: "utf8", env });
  assert.equal(r.status, status, `${r.stderr}${r.stdout}`);
  return status === 0 ? JSON.parse(r.stdout) : r;
}
const head = (dir) => sh("git", ["rev-parse", "HEAD"], { cwd: dir }).trim();
const ledger = (dir) => readFileSync(join(dir, ".devcycle/ledger.md"), "utf8");

test("own tests green: the planned files are committed with no accept and without the whole gate", () => {
  const dir = fixture();
  writeInto(dir, "src/other.txt", "not this task's\n");
  const out = commitTask(dir);
  assert.equal(out.action, "committed", JSON.stringify(out));
  assert.equal(sh("git", ["show", "--name-only", "--format=", "HEAD"], { cwd: dir }).trim(), "src/a.txt");
  assert.match(ledger(dir), new RegExp(`task=1 event=committed .* ref=${head(dir)}`));
});

test("own tests red: the commit is taken back, the try is recorded, and the third one asks the user", () => {
  const dir = fixture({ content: "bad\n" });
  const sha = head(dir);
  assert.deepEqual([1, 2, 3].map(() => commitTask(dir).action), ["own-tests-red", "own-tests-red", "needs-user"]);
  assert.equal(head(dir), sha);
  assert.equal(readFileSync(join(dir, "src/a.txt"), "utf8"), "bad\n");
  assert.equal(ledger(dir).match(/event=gate outcome=red \(own tests: exit 1\)/g).length, 3);
});

test("after the third red try nothing commits until the ledger holds the user's decision", () => {
  const dir = fixture({ content: "bad\n" });
  const sha = head(dir);
  [1, 2, 3].forEach(() => commitTask(dir));
  writeInto(dir, "src/a.txt", "good\n");
  const held = commitTask(dir);
  assert.equal(held.action, "needs-user", JSON.stringify(held));
  assert.equal(head(dir), sha);
  assert.equal(ledger(dir).match(/event=gate outcome=red/g).length, 3);
  appendFileSync(join(dir, ".devcycle/ledger.md"), "- [2999-01-01T00:00:00Z] task=1 event=user-decision outcome=try again ref=none\n");
  assert.equal(commitTask(dir).action, "committed");
});

test("a red after capture is a try: nothing is committed and the third one asks the user", () => {
  const dir = fixture({ content: "bad\n", after: 1 });
  const sha = head(dir);
  assert.deepEqual([1, 2, 3].map(() => commitTask(dir).action), ["own-tests-red", "own-tests-red", "needs-user"]);
  assert.equal(head(dir), sha);
  assert.equal(sh("git", ["diff", "--cached", "--name-only"], { cwd: dir }), "");
  assert.equal(ledger(dir).match(/event=gate outcome=red \(own tests: exit 1\) ref=\.devcycle\/evidence\/1-after\.txt /g).length, 3);
  assert.equal(commitTask(fixture({ before: null, after: 1 })).action, "own-tests-red", "a missing before does not hide a red after");
});

test("a tracked green-green or convention task commits with no captures, proven by its own command", () => {
  const redGreen = `**Evidence:** red-green\n**Test command:** \`${OWN}\``;
  for (const evidence of [`**Evidence:** green-green (behavior-preserving)\n**Test command:** \`${OWN}\``, `**Evidence:** convention (\`${OWN}\`)`]) {
    const dir = fixture({ before: null, after: null, plan: PLAN.replace(redGreen, evidence) });
    const out = commitTask(dir);
    assert.equal(out.action, "committed", `${evidence}: ${JSON.stringify(out)}`);
  }
});

test("a red-green task without a red before and a finished green after is not committed", () => {
  for (const captures of [{ before: null }, { before: 0 }, { after: null }]) {
    const dir = fixture(captures);
    const sha = head(dir);
    const out = commitTask(dir);
    assert.equal(out.action, "evidence-missing", JSON.stringify(captures));
    assert.match(out.reason, /1-(before|after)\.txt/);
    assert.equal(head(dir), sha);
  }
});

test("a red capture stands in for a green before", () => {
  const dir = fixture({ before: 0, red: 1 });
  assert.equal(commitTask(dir).action, "committed");
});

test("without walk=session a commit still needs its accept, and the own test command is refused", () => {
  const dir = fixture({ row: "manual chosen=2026-12-30T10:00:00Z via=answer" });
  commitTask(dir, { status: 2 });
  assert.match(commitTask(dir, { cmd: "node gate.mjs", status: 2 }).stdout, /no open accept/);
});

test("under walk=session the plan gate, a narrowing, a held gate and a task with no test command are refused", () => {
  const dir = fixture();
  const sha = head(dir);
  assert.match(commitTask(dir, { cmd: "node gate.mjs", status: 2 }).stdout, /not task 1's own test command/);
  assert.match(commitTask(dir, { status: 2, extra: ["--narrow-test-cmd", OWN] }).stdout, /walk=session/);
  assert.match(commitTask(dir, { status: 2, extra: ["--book-held"] }).stdout, /walk=session/);
  const unnamed = fixture({ plan: PLAN.replace(`**Test command:** \`${OWN}\``, "") });
  assert.match(commitTask(unnamed, { status: 2 }).stdout, /no test command/);
  assert.equal(head(dir), sha);
});

test("a git-ignored output is judged since the last recorded step, there being no dispatch", () => {
  const dir = fixture({ content: "seed\n" });
  writeInto(dir, "src/other.txt", "changed before the last recorded step\n");
  writeInto(dir, "notes/n.md", "done\n");
  writeInto(dir, ".devcycle/evidence/2-after.txt", capture(0));
  assert.equal(commitTask(dir, { task: "2" }).action, "recorded");
  const empty = fixture({ content: "seed\n" });
  writeInto(empty, "notes/n.md", "");
  writeInto(empty, ".devcycle/evidence/2-after.txt", capture(0));
  assert.equal(commitTask(empty, { task: "2" }).action, "output-check-failed");
});

const CONVENTION = `**Evidence:** convention (\`${OWN}\`)\n**Untracked output:**`;
function outputFixture({ evidence = `convention (\`${OWN}\`)`, after = null, row } = {}) {
  const note = `**Evidence:** ${evidence}\n**Test command:** \`${OWN}\`\n**Untracked output:**`;
  const dir = fixture({ content: "seed\n", row, plan: PLAN.replace(CONVENTION, note) });
  writeInto(dir, "notes/n.md", "done\n");
  if (after !== null) writeInto(dir, ".devcycle/evidence/2-after.txt", after);
  return dir;
}
const recorded = (dir) => /task=2 event=committed/.test(ledger(dir));

test("an untracked output is not recorded without a finished green after capture of its own command", () => {
  for (const after of [null, `# devcycle-cmd: ${OWN}\nran\n`, "# devcycle-cmd: true\nran\n# exit 0\n"]) {
    const dir = outputFixture({ after });
    const out = commitTask(dir, { task: "2" });
    assert.equal(out.action, "evidence-missing", `${after}: ${JSON.stringify(out)}`);
    assert.match(out.reason, /2-after\.txt/);
    assert.equal(recorded(dir), false);
  }
});

test("a red after capture on an untracked output is a try, whatever its class, and the third one asks the user", () => {
  for (const evidence of [`convention (\`${OWN}\`)`, "green-green (behavior-preserving)", "red-green"]) {
    const dir = outputFixture({ evidence, after: capture(1) });
    assert.deepEqual([1, 2, 3].map(() => commitTask(dir, { task: "2" }).action), ["own-tests-red", "own-tests-red", "needs-user"], evidence);
    assert.equal(ledger(dir).match(/task=2 event=gate outcome=red \(own tests: exit 1\) ref=\.devcycle\/evidence\/2-after\.txt /g).length, 3);
    writeInto(dir, ".devcycle/evidence/2-after.txt", capture(0));
    assert.equal(commitTask(dir, { task: "2" }).action, "needs-user");
    assert.equal(recorded(dir), false);
  }
});

test("a red-green untracked output also needs its red before", () => {
  const dir = outputFixture({ evidence: "red-green", after: capture(0) });
  assert.equal(commitTask(dir, { task: "2" }).action, "evidence-missing");
  writeInto(dir, ".devcycle/evidence/2-before.txt", capture(1));
  assert.equal(commitTask(dir, { task: "2" }).action, "recorded");
});

test("without walk=session an accepted untracked output is recorded with no capture read", () => {
  const dir = outputFixture({ row: "manual chosen=2026-12-30T10:00:00Z via=answer", after: capture(1) });
  appendFileSync(join(dir, ".devcycle/ledger.md"), "- [2999-01-01T00:00:00Z] task=2 event=review-verdict outcome=accepted ref=none\n");
  assert.equal(commitTask(dir, { task: "2" }).action, "recorded");
});

test("a test task whose command runs no test is not committed, and the third try asks the user", () => {
  const redGreen = `**Evidence:** red-green\n**Test command:** \`${OWN}\``;
  for (const evidenceClass of ["red-green", "green-green (behavior-preserving)"]) {
    const dir = fixture({ prints: "# pass 0", plan: PLAN.replace(redGreen, redGreen.replace("red-green", evidenceClass)) });
    const sha = head(dir);
    const tries = [1, 2, 3].map(() => commitTask(dir));
    assert.deepEqual(tries.map((t) => t.action), ["own-tests-red", "own-tests-red", "needs-user"], evidenceClass);
    assert.match(tries[0].reason, /no test ran/);
    assert.equal(head(dir), sha);
    assert.equal(ledger(dir).match(/task=1 event=gate outcome=red \(own tests: no test ran\)/g).length, 3);
  }
});

test("a convention task commits although its command runs no test", () => {
  const redGreen = `**Evidence:** red-green\n**Test command:** \`${OWN}\``;
  const dir = fixture({ prints: "# pass 0", before: null, after: null, plan: PLAN.replace(redGreen, `**Evidence:** convention (\`${OWN}\`)`) });
  assert.equal(commitTask(dir).action, "committed");
});

test("an untracked output of a test task is not recorded on an after capture that shows no test", () => {
  const idle = `# devcycle-cmd: ${OWN}\n# pass 0\n# exit 0\n`;
  const dir = outputFixture({ evidence: "green-green (behavior-preserving)", after: idle });
  const out = commitTask(dir, { task: "2" });
  assert.equal(out.action, "own-tests-red", JSON.stringify(out));
  assert.match(out.reason, /no test ran/);
  assert.equal(recorded(dir), false);
  assert.equal(commitTask(outputFixture({ after: idle }), { task: "2" }).action, "recorded", "a convention output needs no test");
});

test("a commit refused for running no test stays refused when it could not be taken back", () => {
  // The first proof switches the checkout to another branch, so the refused commit stays on the task's branch.
  const marker = join(makeTempDir("in-session-switch-"), "switched");
  const dir = fixture({ prints: "", during: `const { execFileSync } = await import("node:child_process");\nconst { existsSync, writeFileSync } = await import("node:fs");\n` +
    `if (!existsSync(${JSON.stringify(marker)}) && process.env.SWITCH_IN) { writeFileSync(${JSON.stringify(marker)}, ""); execFileSync("git", ["-C", process.env.SWITCH_IN, "switch", "-qc", "elsewhere"]); }` });
  const first = commitTask(dir, { env: { SWITCH_IN: dir } });
  assert.equal(first.action, "branch-mismatch", JSON.stringify(first));
  sh("git", ["switch", "-q", "feat/topic"], { cwd: dir });
  const again = commitTask(dir);
  assert.equal(again.action, "own-tests-red", JSON.stringify(again));
  assert.doesNotMatch(ledger(dir), /task=1 event=committed/);
});
