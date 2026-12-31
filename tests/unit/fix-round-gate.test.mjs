// scripts/fix-round-gate.mjs: one proof of a review-fix round's last commit, by what it is asked to prove.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { withFileLock } from "../../scripts/file-lock.mjs";
import { gitToplevel } from "../../src/core/git-identity.mjs";
import { recordPath } from "../../scripts/run-record.mjs";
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
function gate(repo, args = ["--round", "1", "--plan", "plan.md"], ref = "docs/spec.md") {
  const env = { ...process.env, CLAUDE_DOCTOR_PROJECTS: makeTempDir("fix-round-gate-projects-") };
  const r = spawnSync(process.execPath, [SCRIPT, ...args, ...(ref ? ["--ref", ref] : [])], { cwd: repo, encoding: "utf8", env });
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

const ledgerOf = (repo) => join(repo, ".devcycle/ledger.md");
const redLines = (repo) => readFileSync(ledgerOf(repo), "utf8").split("\n").filter((l) => l.includes(" event=gate "));
const ROUND = (n) => ["--round", String(n), "--plan", "plan.md"];

test("every red gate of a round counts, a repair that commits nothing included, and the third stops", () => {
  const { repo, head } = branch(Array(40).fill(3));
  const answer = (round = 1) => (({ action, reds, stop }) => [action, reds, stop])(gate(repo, ROUND(round)).out);
  const grant = (round) =>
    appendFileSync(ledgerOf(repo), `- [2026-12-29T00:00:00Z] task=branch event=user-decision outcome=gate repair of round ${round} granted ref=docs/spec.md\n`);
  const fix = (name) => {
    writeInto(repo, name, "fixed\n");
    commitAll(repo, `fix: ${name}`);
  };
  assert.deepEqual(answer(), ["red", 1, false]);
  assert.match(redLines(repo)[0], new RegExp(` task=branch event=gate outcome=round 1 red at ${head()} ref=docs/spec\\.md `));
  assert.deepEqual(answer(), ["red", 2, false], "a repair that committed nothing does not move toward the stop");
  assert.deepEqual(answer(), ["red", 3, true]);
  assert.deepEqual(answer(), ["red", 4, true], "a later call without a grant drops the stop");
  assert.equal(new Set(redLines(repo).map((l) => l.split(" key=")[1])).size, 4, "two reds share a record");
  grant(1);
  fix("a.txt");
  assert.deepEqual(answer(), ["red", 5, true]);
  grant(2);
  assert.deepEqual(answer(2), ["red", 1, false], "another round shares the count");
  assert.deepEqual(answer(2), ["red", 2, false]);
  assert.deepEqual(answer(2), ["red", 3, false], "a grant does not raise the limit");
  assert.deepEqual(answer(2), ["red", 4, true], "one grant allows more than one repair");
});

test("the count belongs to one task and one ref, and a green round writes no line", () => {
  const { repo } = branch([3, 3, 3, 3, 3, 3]);
  assert.equal(gate(repo).out.reds, 1);
  writeInto(repo, "a.txt", "fixed\n");
  commitAll(repo, "fix: a");
  assert.equal(gate(repo, ROUND(1), "docs/next-spec.md").out.reds, 1, "an earlier cycle's reds count");
  assert.equal(gate(repo, [...ROUND(1), "--task", "reconcile"], "0123456789abcdef").out.reds, 1);
  assert.equal(redLines(repo).length, 3);
  writeInto(repo, "b.txt", "fixed\n");
  commitAll(repo, "fix: b");
  const { out } = gate(repo);
  assert.deepEqual([out.action, "reds" in out, redLines(repo).length], ["green", false, 3]);
});

test("the count needs its ref, and knows two tasks", () => {
  const { repo, runs } = branch([0]);
  assert.match(gate(repo, ROUND(1), null).out.error, /--ref/);
  assert.match(gate(repo, [...ROUND(1), "--task", "7"]).out.error, /--task must be one of branch, reconcile/);
  assert.equal(runs(), 0);
});

const RUN = "0123456789abcdef";
process.env.DEVCYCLE_RUNS_DIR = makeTempDir("fix-round-gate-runs-");
const atStage = (repo, stage) => writeInto(repo, ".devcycle/state.md", `# devcycle state\n- stage: ${stage}\n- run: ${RUN}\n`);
const gateRuns = (repo) => {
  const path = recordPath(gitToplevel(repo), RUN);
  return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").map((l) => JSON.parse(l)).map((r) => [r.event, r.stage, r.task, r.result]) : [];
};

test("each gate that ran for a branch review is one run-record event, and a reused proof is none (#691)", () => {
  const { repo } = branch([1, 1, 0]);
  atStage(repo, "branch-review");
  assert.equal(gate(repo).out.action, "red");
  assert.equal(gate(repo, ["--round", "2", "--plan", "plan.md"]).out.action, "green");
  assert.equal(gate(repo, ["--round", "3", "--plan", "plan.md"]).out.reused, true);
  assert.deepEqual(gateRuns(repo), [
    ["fix-round-gate", "branch-review", "branch-fix-round-1", "fail"],
    ["fix-round-gate", "branch-review", "branch-fix-round-2", "pass"],
  ]);
});

test("a reconcile's gate, another stage and a record that cannot be written leave the answer alone and record nothing (#691)", () => {
  const { repo } = branch([0, 0, 0]);
  atStage(repo, "done");
  assert.equal(gate(repo, ["--round", "1", "--task", "reconcile", "--plan", "plan.md"]).out.action, "green");
  assert.equal(gate(repo, ["--round", "1", "--cmd", "node gate.mjs --b"]).out.action, "green");
  assert.deepEqual(gateRuns(repo), []);
  atStage(repo, "branch-review");
  // Round 2: on round 1 its row could merge with the last call's, written in the same second, and not show.
  assert.equal(gate(repo, ["--round", "2", "--task", "reconcile", "--cmd", "node gate.mjs --r"]).out.action, "green");
  const runs = process.env.DEVCYCLE_RUNS_DIR;
  writeInto(repo, ".devcycle/no-dir", "a file where the runs directory would be");
  process.env.DEVCYCLE_RUNS_DIR = join(repo, ".devcycle/no-dir");
  try {
    assert.equal(gate(repo, ["--round", "1", "--cmd", "node gate.mjs --c"]).out.action, "green");
  } finally {
    process.env.DEVCYCLE_RUNS_DIR = runs;
  }
  assert.equal(gate(repo, ["--round", "1", "--cmd", "node gate.mjs --d"]).out.action, "green");
  assert.deepEqual(gateRuns(repo), [["fix-round-gate", "branch-review", "branch-fix-round-1", "pass"]], "only the last call was a recorded branch-review gate");
});
