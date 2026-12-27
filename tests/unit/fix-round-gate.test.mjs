// scripts/fix-round-gate.mjs: one proof of a review-fix round's last commit, by what it is asked to prove.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { withFileLock } from "../../scripts/file-lock.mjs";
import { commitAll, makeRepo, sh, writeInto } from "./helpers.mjs";

const SCRIPT = fileURLToPath(new URL("../../scripts/fix-round-gate.mjs", import.meta.url));
const PLAN = "# Plan\n\n**Verification gate:** `node gate.mjs`\n";
const ROUND_1 = ".devcycle/evidence/branch-fix-round-1-gate.txt";

// A gate that logs each run outside the repo and exits with the code `exits` holds for that run.
function branch(exits) {
  const repo = makeRepo();
  const log = join(makeTempDir("fix-round-gate-"), "runs");
  writeInto(repo, "gate.mjs", `import { appendFileSync, existsSync, readFileSync } from "node:fs";
appendFileSync(${JSON.stringify(log)}, "x");
process.exit(${JSON.stringify(exits)}[readFileSync(${JSON.stringify(log)}, "utf8").length - 1] ?? 0);\n`);
  writeInto(repo, ".gitignore", ".devcycle/\n");
  writeInto(repo, "plan.md", PLAN);
  commitAll(repo, "gate");
  return { repo, runs: () => (existsSync(log) ? readFileSync(log, "utf8").length : 0), head: () => sh("git", ["rev-parse", "HEAD"], { cwd: repo }).trim() };
}
function gate(repo, args = ["--round", "1", "--plan", "plan.md"]) {
  const env = { ...process.env, CLAUDE_DOCTOR_PROJECTS: makeTempDir("fix-round-gate-projects-") };
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: repo, encoding: "utf8", env });
  assert.notEqual(r.stdout, "", r.stderr);
  return { exit: r.status, out: JSON.parse(r.stdout) };
}

test("a green round is proven at HEAD once, and a second call returns its capture without a run", () => {
  const { repo, runs, head } = branch([0]);
  const first = gate(repo);
  assert.deepEqual([first.exit, first.out.action, first.out.sha, first.out.evidence, first.out.reused], [0, "green", head(), ROUND_1, false]);
  assert.match(readFileSync(join(repo, ROUND_1), "utf8"), new RegExp(`^# devcycle-cmd: node gate\\.mjs\\n[^]*# exit 0\\n# devcycle-proof: sha=${head()} `));
  const again = gate(repo, ["--round", "2", "--plan", "plan.md"]);
  assert.deepEqual([again.out.action, again.out.evidence, again.out.reused, runs()], ["green", ROUND_1, true, 1]);
});

test("a new commit or another gate command is proven again", () => {
  const { repo, runs } = branch([0, 0, 0]);
  gate(repo);
  assert.equal(gate(repo, ["--round", "1", "--cmd", "node gate.mjs --all"]).out.reused, false);
  writeInto(repo, "fix.txt", "fixed\n");
  commitAll(repo, "fix: a finding");
  assert.equal(gate(repo).out.reused, false);
  assert.equal(runs(), 3);
});

test("a red is run twice and reported with its exit status, and never reused", () => {
  const { repo, runs } = branch([3, 3, 3, 3]);
  const { exit, out } = gate(repo);
  assert.deepEqual([exit, out.action, out.status, out.evidence, runs()], [0, "red", 3, ROUND_1, 2]);
  assert.equal(gate(repo).out.action, "red");
  assert.equal(runs(), 4);
});

test("a red the rerun turns green is the machine's", () => {
  const { repo, runs } = branch([1, 0]);
  assert.deepEqual([gate(repo).out.action, runs()], ["green", 2]);
});

test("a fix that is not committed stops the call before any run", () => {
  const { repo, runs } = branch([0]);
  writeInto(repo, "plan.md", `${PLAN}\nchanged\n`);
  const { exit, out } = gate(repo);
  assert.deepEqual([exit, out.action, runs()], [2, "usage-error", 0]);
  assert.match(out.error, /plan\.md — commit the round's fixes first/);
  assert.match(out.error, /--not-in-round <path>.*never commit it to get past this.*ask the user/);
});

test("an edit named as not the round's stays uncommitted and out of the proof", () => {
  const { repo, runs, head } = branch([0]);
  const before = head();
  writeInto(repo, "gate.mjs", "process.exit(9);\n");
  writeInto(repo, "plan.md", `${PLAN}\nchanged\n`);
  const { exit, out } = gate(repo, ["--round", "1", "--plan", "plan.md", "--not-in-round", "gate.mjs", "--not-in-round", "plan.md"]);
  assert.deepEqual([exit, out.action, out.sha, runs()], [0, "green", before, 1]);
  assert.equal(sh("git", ["diff", "--name-only", "HEAD"], { cwd: repo }), "gate.mjs\nplan.md\n");
});

test("naming one edit does not excuse another, and the option needs a path", () => {
  const { repo, runs } = branch([0]);
  writeInto(repo, "gate.mjs", "process.exit(9);\n");
  writeInto(repo, "plan.md", `${PLAN}\nchanged\n`);
  const partial = gate(repo, ["--round", "1", "--plan", "plan.md", "--not-in-round", "gate.mjs"]);
  assert.deepEqual([partial.exit, partial.out.action], [2, "usage-error"]);
  assert.match(partial.out.error, /not in it: plan\.md —/);
  const bare = gate(repo, ["--round", "1", "--plan", "plan.md", "--not-in-round"]);
  assert.deepEqual([bare.exit, bare.out.action, runs()], [2, "usage-error", 0]);
  assert.match(bare.out.error, /--not-in-round requires a path/);
});

test("a second call while one runs answers busy", () => {
  const { repo, runs } = branch([0]);
  writeInto(repo, ".devcycle/keep", "");
  withFileLock(join(repo, ".devcycle/fix-round-gate"), () => assert.equal(gate(repo).out.action, "busy"));
  assert.equal(runs(), 0);
});

test("the gate comes from the plan or the command, one of the two", () => {
  const { repo } = branch([0]);
  writeInto(repo, ".devcycle/bare.md", "# Plan\n");
  for (const [args, error] of [
    [["--round", "1"], /give one of --plan/],
    [["--round", "1", "--plan", "plan.md", "--cmd", "true"], /give one of --plan/],
    [["--round", "0", "--plan", "plan.md"], /--round/],
    [["--round", "1", "--plan", "gone.md"], /no plan at gone\.md/],
    [["--round", "1", "--plan", ".devcycle/bare.md"], /no \*\*Verification gate:\*\* line/],
  ]) {
    const { exit, out } = gate(repo, args);
    assert.equal(exit, 2, args.join(" "));
    assert.match(out.error, error);
  }
});
