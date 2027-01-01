// SC4 (spec § 8): the task scripts keep the per-task ledger path references/per-task-cycle.md walked by
// hand before them. Each scenario drives the real scripts in a throwaway repo, the way its
// steps 3-7 call them, and compares the ledger lines they wrote with the lines the prose path wrote,
// modulo the timestamp and the idempotency key — the two things the prose path never had. One
// difference is intended, and pinned by its own scenario: the script path logs `review-round` when
// the reviewer is dispatched, where the prose logged it after the reviewer returned, so a round whose
// findings file went missing carries one `review-round` line per reviewer dispatch.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { gitToplevel } from "../../src/core/git-identity.mjs";
import { repoSlug } from "../../src/core/run-store.mjs";
import { rejectedOutcome } from "../../src/execute/task-ledger.mjs";
import { EFFORT_CAP } from "../../scripts/model-policy.mjs";
import { makeRepo, commitAll, writeInto, sh, HIGH_EFFORT } from "./helpers.mjs";
import { setup, positionOf } from "./wave-setup-harness.mjs";
import { callTaskScript } from "./task-script-harness.mjs";

const RUN = "5c4a5c4a5c4a5c4a";
const DECISION = "fast:claude-sonnet-5-6 (rung 1)";
// After one verified failure, from the base effort the fixture sets.
const RETRY = `fast:claude-sonnet-5-6 (rung 2, effort ${EFFORT_CAP})`;
const REVIEW = "model fast:claude-sonnet-5-6 (review, class step 0)";
const PLAN = [
  "# Plan",
  "",
  "### Task 1: one",
  "",
  "**Files:**",
  "- Modify: src/a.txt",
  "",
  "**Evidence:** red-green",
  "",
  "### Task 2: two",
  "",
  "**Files:**",
  "- Modify: src/b.txt",
  "",
  "**Evidence:** red-green",
  "",
  "### Task 3: three",
  "",
  "**Files:**",
  "- Modify: src/c.txt",
  "",
  "**Evidence:** red-green",
  "**Execution:** sweep",
  "",
  "## Dispatch Map",
  "",
  "- Wave 1: Task 1, Task 2, Task 3 (file-disjoint)",
  "",
].join("\n");

// A gate red only on the task's own commit: the seed line is gone once the task has edited the file.
const TASK_RED = "grep -q fine src/a.txt";

const script = (name) => fileURLToPath(new URL(`../../src/execute/${name}.mjs`, import.meta.url));

function fixture() {
  const dir = makeRepo();
  sh("git", ["config", "user.name", "devcycle-test"], { cwd: dir });
  sh("git", ["config", "user.email", "test@devcycle.invalid"], { cwd: dir });
  writeInto(dir, ".gitignore", ".devcycle/\n");
  writeInto(dir, "docs/plan.md", PLAN);
  for (const name of ["a", "b", "c"]) writeInto(dir, `src/${name}.txt`, "fine\n");
  commitAll(dir, "chore: seed");
  const cut = sh("git", ["rev-parse", "--short", "HEAD"], { cwd: dir }).trim();
  sh("git", ["checkout", "-q", "-b", "feat/replay"], { cwd: dir });
  writeInto(dir, ".devcycle/state.md",
    `# devcycle state\n- stage: execution\n- root: ${dir}\n- branch: feat/replay (cut from main at ${cut})\n- plan: docs/plan.md\n- run: ${RUN}\n`);
  writeInto(dir, ".devcycle/ledger.md", [
    "Plan: `docs/plan.md`",
    `Branch: \`feat/replay\` (cut from \`main\` at \`${cut}\`)`,
    "Profile: `standard` (evidence tail 2 lines)",
    "Commit-convention: types feat/fix/chore; no scope; imperative subject (derived from git log)",
    "",
    "",
  ].join("\n"));
  const runsDir = makeTempDir("replay-runs-");
  const home = makeTempDir("replay-home-");
  const env = {
    ...process.env, DEVCYCLE_RUNS_DIR: runsDir, CLAUDE_DOCTOR_PROJECTS: home, HOME: home,
    ...HIGH_EFFORT,
  };
  delete env.CLAUDE_CODE_SESSION_ID;
  return { dir, env, runsDir, cleanup: () => [dir, runsDir, home].forEach((d) => rmSync(d, { recursive: true, force: true })) };
}

function call(fx, name, args, input) {
  const r = callTaskScript(name, ["--run", RUN, ...args], { cwd: fx.dir, env: fx.env, input });
  assert.equal(r.status, 0, `${name} ${args.join(" ")} exited ${r.status}: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

// Step 3 — the routing decision is what model-routing.md's audit shape records on `dispatched`.
const dispatchImplementer = (fx, task, round) =>
  call(fx, "task-dispatch", ["--task", task, "--role", "implementer", "--orchestrator", "claude-opus-5-6",
    ...(round ? ["--round", String(round)] : [])], `brief for task ${task}\n`);
const dispatchReviewer = (fx, task, round) =>
  call(fx, "task-dispatch", ["--task", task, "--role", "reviewer", "--round", String(round), "--orchestrator", "claude-opus-5-6"], `review brief for task ${task}\n`);

// What a devcycle:implementer leaves behind: the edit, both evidence captures and the report.
function implement(fx, task, file) {
  writeInto(fx.dir, file, `done by task ${task}\n`);
  const cmd = "npm test";
  writeInto(fx.dir, `.devcycle/evidence/${task}-before.txt`, `# devcycle-cmd: ${cmd}\nℹ pass 0\nℹ fail 1\n# exit 1\n`);
  writeInto(fx.dir, `.devcycle/evidence/${task}-after.txt`, `# devcycle-cmd: ${cmd}\nℹ pass 1\nℹ fail 0\n# exit 0\n`);
  const report = `.devcycle/reports/${task}.md`;
  writeInto(fx.dir, report, [
    "## Task report",
    `- Files changed: ${file}`,
    `- Evidence: red-green | cmd: ${cmd}`,
    `- Before: .devcycle/evidence/${task}-before.txt (exit 1)`,
    `- After: .devcycle/evidence/${task}-after.txt (exit 0)`,
    "- Tail (after, last 2 lines):",
    "  ℹ pass 1",
    "  ℹ fail 0",
    "- Deviations: none",
    "- Claims: none",
    "- On-device items: none",
    "",
  ].join("\n"));
  return report;
}

const intake = (fx, task, report) =>
  call(fx, "task-intake", ["--task", task, "--report", report, "--status", "complete", "--agent-type", "devcycle:implementer",
    "--model", "claude-haiku-4-5", "--model-source", "explicit", "--agent-id", `a${task}0f1e2d3c4b5a697`]);

// Step 5 — the reviewer writes its own findings file; the verdict script reads it.
function review(fx, task, round, verdict) {
  const path = `.devcycle/findings/${task}-round-${round}.md`;
  if (verdict === "missing") rmSync(join(fx.dir, path), { force: true });
  else writeInto(fx.dir, path, verdict === "accept"
    ? "Verdict: accept\n"
    : "Verdict: needs-changes\nCulprit: fix-misses-the-convention\n\n1. [high] the edit keeps the seed value\n");
  return call(fx, "task-verdict", ["--task", task, "--round", String(round), "--findings", path, "--evidence-class", "red-green"]);
}

const commitTask = (fx, task, testCmd, extra = []) =>
  call(fx, "task-commit", ["--task", task, "--plan", "docs/plan.md", "--test-cmd", testCmd,
    "--subject", `feat: land task ${task}`, ...extra]);

// One accepted round: steps 3, 4 and 5, in the order references/per-task-cycle.md runs them.
function acceptedTask(fx, task, file) {
  const implementer = dispatchImplementer(fx, task);
  const report = implement(fx, task, file);
  assert.equal(intake(fx, task, report).action, "review");
  const reviewer = dispatchReviewer(fx, task, 1);
  assert.equal(review(fx, task, 1, "accept").action, "accepted");
  return [
    `task=${task} event=dispatched outcome=model ${DECISION} ref=${implementer.briefPath}`,
    `task=${task} event=report-received outcome=complete ref=${report}`,
    `task=${task} event=review-round outcome=${REVIEW} ref=${reviewer.briefPath}`,
    `task=${task} event=review-verdict outcome=accepted ref=.devcycle/findings/${task}-round-1.md`,
  ];
}

// Modulo the two things the prose path never wrote: the stamp and the trailing idempotency key.
const ledger = (fx, task) =>
  readFileSync(join(fx.dir, ".devcycle/ledger.md"), "utf8").split("\n")
    .filter((l) => l.startsWith("- [") && l.includes(` task=${task} `))
    .map((l) => l.replace(/^- \[[^\]]+\] /, "").replace(/ key=\S+$/, ""));

const events = (fx, task) =>
  readFileSync(join(fx.runsDir, repoSlug(gitToplevel(fx.dir)), `${RUN}.jsonl`), "utf8").split("\n").filter(Boolean)
    .map((l) => JSON.parse(l)).filter((r) => r.kind === "event" && r.task === task).map((r) => r.event);

test("SC4 replay: a happy task", () => {
  const fx = fixture();
  try {
    const expected = acceptedTask(fx, "1", "src/a.txt");
    const commit = commitTask(fx, "1", "true");
    assert.equal(commit.action, "committed");
    assert.deepEqual(ledger(fx, "1"), [...expected, `task=1 event=committed outcome=green gate passed ref=${commit.sha}`]);
    assert.deepEqual(events(fx, "1"), ["gate-pass-clean"]);
  } finally {
    fx.cleanup();
  }
});

test("SC4 replay: a rejected round goes back to the implementer, then the next round commits", () => {
  const fx = fixture();
  try {
    const first = dispatchImplementer(fx, "1");
    const report = implement(fx, "1", "src/a.txt");
    assert.equal(intake(fx, "1", report).action, "review");
    const round1 = dispatchReviewer(fx, "1", 1);
    assert.equal(review(fx, "1", 1, "needs-changes").action, "rejected");
    const fix = dispatchImplementer(fx, "1", 1);
    implement(fx, "1", "src/a.txt");
    assert.equal(intake(fx, "1", report).action, "review");
    const round2 = dispatchReviewer(fx, "1", 2);
    assert.equal(review(fx, "1", 2, "accept").action, "accepted");
    const commit = commitTask(fx, "1", "true");
    assert.equal(commit.action, "committed");
    assert.deepEqual(ledger(fx, "1"), [
      `task=1 event=dispatched outcome=model ${DECISION} ref=${first.briefPath}`,
      `task=1 event=report-received outcome=complete ref=${report}`,
      `task=1 event=review-round outcome=${REVIEW} ref=${round1.briefPath}`,
      `task=1 event=review-verdict outcome=${rejectedOutcome(1)} ref=.devcycle/findings/1-round-1.md`,
      `task=1 event=dispatched outcome=model ${RETRY} ref=${fix.briefPath}`,
      `task=1 event=report-received outcome=complete ref=${report}`,
      `task=1 event=review-round outcome=${REVIEW} ref=${round2.briefPath}`,
      "task=1 event=review-verdict outcome=accepted ref=.devcycle/findings/1-round-2.md",
      `task=1 event=committed outcome=green gate passed ref=${commit.sha}`,
    ]);
    assert.deepEqual(events(fx, "1"), ["review-reject", "gate-pass-clean"]);
  } finally {
    fx.cleanup();
  }
});

test("SC4 replay: a green-gate failure blocks the commit and goes back to the implementer", () => {
  const fx = fixture();
  try {
    const expected = acceptedTask(fx, "1", "src/a.txt");
    const head = sh("git", ["rev-parse", "HEAD"], { cwd: fx.dir }).trim();
    assert.equal(commitTask(fx, "1", TASK_RED).action, "gate-fail");
    assert.equal(sh("git", ["rev-parse", "HEAD"], { cwd: fx.dir }).trim(), head);
    assert.deepEqual(ledger(fx, "1"), [
      ...expected,
      "task=1 event=review-verdict outcome=rejected (green gate: exit 1) ref=.devcycle/evidence/1-gate.txt",
    ]);
    assert.deepEqual(events(fx, "1"), ["gate-fail"]);
  } finally {
    fx.cleanup();
  }
});

test("SC4 replay: after a green-gate failure the fix's review is the next round, so the accepted round's findings are never read again", () => {
  const fx = fixture();
  try {
    acceptedTask(fx, "1", "src/a.txt");
    assert.equal(commitTask(fx, "1", TASK_RED).action, "gate-fail");
    dispatchImplementer(fx, "1", 1);
    const report = implement(fx, "1", "src/a.txt");
    assert.equal(intake(fx, "1", report).action, "review");
    const reused = spawnSync(process.execPath, [script("task-dispatch"), "--run", RUN, "--task", "1", "--role", "reviewer", "--round", "1"],
      { cwd: fx.dir, env: fx.env, encoding: "utf8", input: "review brief\n" });
    assert.equal(reused.status, 2, "the gate closed round 1: a re-review there is refused");
    dispatchReviewer(fx, "1", 2);
    assert.equal(review(fx, "1", 2, "missing").action, "missing-findings", "round 2's reviewer died without writing");
    dispatchReviewer(fx, "1", 2);
    assert.equal(review(fx, "1", 2, "accept").action, "accepted");
    assert.equal(commitTask(fx, "1", "true").action, "committed");
    assert.deepEqual(ledger(fx, "1").slice(4).map((l) => l.replace(/ ref=\S+$/, "")), [
      "task=1 event=review-verdict outcome=rejected (green gate: exit 1)",
      `task=1 event=dispatched outcome=model ${RETRY}`,
      "task=1 event=report-received outcome=complete",
      `task=1 event=review-round outcome=${REVIEW}`,
      "task=1 event=review-verdict outcome=rejected (missing findings file)",
      `task=1 event=review-round outcome=${REVIEW}`,
      "task=1 event=review-verdict outcome=accepted",
      "task=1 event=committed outcome=green gate passed",
    ]);
  } finally {
    fx.cleanup();
  }
});

test("SC4 replay: after a green-gate failure neither the closed round's verdict nor a commit of the unreviewed fix goes through", () => {
  const fx = fixture();
  try {
    acceptedTask(fx, "1", "src/a.txt");
    assert.equal(commitTask(fx, "1", TASK_RED).action, "gate-fail");
    dispatchImplementer(fx, "1", 1);
    assert.equal(intake(fx, "1", implement(fx, "1", "src/a.txt")).action, "review");
    const head = sh("git", ["rev-parse", "HEAD"], { cwd: fx.dir }).trim();
    const refused = (name, args) => {
      const r = spawnSync(process.execPath, [script(name), "--run", RUN, "--task", "1", ...args], { cwd: fx.dir, env: fx.env, encoding: "utf8" });
      assert.equal(r.status, 2, `${name}: ${r.stdout}`);
    };
    refused("task-verdict", ["--round", "1", "--findings", ".devcycle/findings/1-round-1.md", "--evidence-class", "red-green"]);
    refused("task-commit", ["--plan", "docs/plan.md", "--test-cmd", "true", "--subject", "feat: land task 1"]);
    assert.equal(sh("git", ["rev-parse", "HEAD"], { cwd: fx.dir }).trim(), head, "the unreviewed fix is not committed");
    assert.equal(ledger(fx, "1").at(-1), `task=1 event=report-received outcome=complete ref=.devcycle/reports/1.md`);
  } finally {
    fx.cleanup();
  }
});

test("SC4 replay: a sibling's mid-flight edit cannot redden the proof, so the task commits at once", () => {
  const fx = fixture();
  try {
    const expected = acceptedTask(fx, "1", "src/a.txt");
    writeInto(fx.dir, "src/b.txt", "broken by task 2, mid-flight\n");
    const commit = commitTask(fx, "1", "grep -q fine src/b.txt && grep -q done src/a.txt");
    assert.equal(commit.action, "committed");
    assert.deepEqual(ledger(fx, "1"), [...expected, `task=1 event=committed outcome=green gate passed ref=${commit.sha}`]);
    assert.deepEqual(events(fx, "1"), ["gate-pass-clean"]);
  } finally {
    fx.cleanup();
  }
});

test("SC4 replay: a task an older plan marks `Execution: sweep` runs as an ordinary task", () => {
  const fx = fixture();
  try {
    const walk = setup({ repo: fx.dir, statePath: join(fx.dir, ".devcycle/state.md") }, { env: fx.env });
    assert.deepEqual(walk.tasks.filter((t) => t.task === "3").map(positionOf), [{ task: "3", position: "not-dispatched", next: "dispatch-implementer" }]);
    assert.ok(walk.dispatchable.some((t) => t.task === "3"), "wave-setup holds back the marked task");
    const expected = acceptedTask(fx, "3", "src/c.txt");
    const commit = commitTask(fx, "3", "grep -q done src/c.txt");
    assert.equal(commit.action, "committed");
    assert.deepEqual(ledger(fx, "3"), [...expected, `task=3 event=committed outcome=green gate passed ref=${commit.sha}`]);
    assert.deepEqual(events(fx, "3"), ["gate-pass-clean"]);
  } finally {
    fx.cleanup();
  }
});

test("SC4 replay: a missing findings file re-dispatches the reviewer — one review-round line per reviewer dispatch", () => {
  const fx = fixture();
  try {
    const implementer = dispatchImplementer(fx, "1");
    const report = implement(fx, "1", "src/a.txt");
    assert.equal(intake(fx, "1", report).action, "review");
    const lost = dispatchReviewer(fx, "1", 1);
    assert.equal(review(fx, "1", 1, "missing").action, "missing-findings");
    const again = dispatchReviewer(fx, "1", 1);
    assert.equal(review(fx, "1", 1, "accept").action, "accepted");
    const commit = commitTask(fx, "1", "true");
    assert.deepEqual(ledger(fx, "1"), [
      `task=1 event=dispatched outcome=model ${DECISION} ref=${implementer.briefPath}`,
      `task=1 event=report-received outcome=complete ref=${report}`,
      // The script path's extra line: the prose path logged review-round only once a findings file existed.
      `task=1 event=review-round outcome=${REVIEW} ref=${lost.briefPath}`,
      "task=1 event=review-verdict outcome=rejected (missing findings file) ref=.devcycle/findings/1-round-1.md",
      `task=1 event=review-round outcome=${REVIEW} ref=${again.briefPath}`,
      "task=1 event=review-verdict outcome=accepted ref=.devcycle/findings/1-round-1.md",
      `task=1 event=committed outcome=green gate passed ref=${commit.sha}`,
    ]);
  } finally {
    fx.cleanup();
  }
});

// Task ids restart every cycle, and the exhausted-unresolved status file is keyed by task id alone: an
// earlier cycle in this checkout whose task 1 ran its review loop out must not hold up this cycle's.
test("SC4 replay: an earlier cycle's exhausted review loop of the same task number does not hold up this cycle's commit", () => {
  const fx = fixture();
  try {
    const ledgerPath = join(fx.dir, ".devcycle/ledger.md");
    const preamble = readFileSync(ledgerPath, "utf8");
    dispatchImplementer(fx, "1");
    for (const round of [1, 2, 3]) {
      if (round > 1) dispatchImplementer(fx, "1", round - 1);
      assert.equal(intake(fx, "1", implement(fx, "1", "src/a.txt")).action, "review");
      dispatchReviewer(fx, "1", round);
      assert.equal(review(fx, "1", round, "needs-changes").action, round < 3 ? "rejected" : "needs-user");
    }
    // The next cycle's execution stage writes the ledger slot afresh; the findings stay behind, since
    // finishing only offers to delete them.
    writeInto(fx.dir, ".devcycle/ledger.md", preamble);
    acceptedTask(fx, "1", "src/a.txt");
    assert.equal(commitTask(fx, "1", "true").action, "committed");
  } finally {
    fx.cleanup();
  }
});

// Fold B (references/per-task-cycle.md step 4): intake --compose-review writes the
// lines and rows intake then task-dispatch --role reviewer write, once, and its re-run writes nothing.
test("SC4 replay: intake --compose-review writes what intake and the reviewer dispatch wrote", () => {
  const rows = (fx) => readFileSync(join(fx.runsDir, repoSlug(gitToplevel(fx.dir)), `${RUN}.jsonl`), "utf8").split("\n")
    .filter(Boolean).map((l) => JSON.parse(l)).map(({ startedAt, endedAt, ts, ...row }) => row);
  const unfolded = fixture();
  const folded = fixture();
  try {
    const expected = acceptedTask(unfolded, "1", "src/a.txt");
    dispatchImplementer(folded, "1");
    const report = implement(folded, "1", "src/a.txt");
    const composeReview = () => call(folded, "task-intake", ["--task", "1", "--report", report, "--status", "complete",
      "--agent-type", "devcycle:implementer", "--model", "claude-haiku-4-5", "--model-source", "explicit",
      "--agent-id", "a10f1e2d3c4b5a697", "--compose-review", "--orchestrator", "claude-opus-5-6"]);
    const first = composeReview();
    assert.equal(first.reviewBriefPath, ".devcycle/briefs/1-reviewer-round-1.md");
    const linesOnce = readFileSync(join(folded.dir, ".devcycle/ledger.md"), "utf8");
    const again = composeReview();
    assert.deepEqual(again.appended, []);
    assert.equal(readFileSync(join(folded.dir, ".devcycle/ledger.md"), "utf8"), linesOnce);
    assert.equal(review(folded, "1", 1, "accept").action, "accepted");
    assert.deepEqual(ledger(folded, "1"), expected);
    assert.deepEqual(rows(folded), rows(unfolded));
  } finally {
    unfolded.cleanup();
    folded.cleanup();
  }
});

// Fold 3 (the driven-run economy spec, § 5): an accepted verdict given task-commit.mjs's flags commits
// in the same call. The ledger and run record must read as the two calls left them, modulo the commit
// sha and the times; and the folded call run again after a crash adds nothing.
const foldedVerdict = (fx, task, testCmd) =>
  call(fx, "task-verdict", ["--task", task, "--round", "1", "--findings", `.devcycle/findings/${task}-round-1.md`,
    "--evidence-class", "red-green", "--plan", "docs/plan.md", "--test-cmd", testCmd, "--subject", `feat: land task ${task}`]);

// Up to step 5's verdict: the accepted round's lines, the findings file written, the verdict not yet read.
function reviewedTask(fx, task, file) {
  dispatchImplementer(fx, task);
  assert.equal(intake(fx, task, implement(fx, task, file)).action, "review");
  dispatchReviewer(fx, task, 1);
  writeInto(fx.dir, `.devcycle/findings/${task}-round-1.md`, "Verdict: accept\n");
}

const runRecordRows = (fx, sha) =>
  readFileSync(join(fx.runsDir, repoSlug(gitToplevel(fx.dir)), `${RUN}.jsonl`), "utf8").split("\n").filter(Boolean)
    .map((l) => JSON.parse(l)).map(({ ts, startedAt, endedAt, ...row }) => (sha && row.sha === sha ? { ...row, sha: "<sha>" } : row));

test("fold 3: the folded verdict-and-commit writes the ledger lines and run-record rows the two calls write", () => {
  for (const [testCmd, action] of [["true", "committed"], [TASK_RED, "gate-fail"]]) {
    const unfolded = fixture();
    const folded = fixture();
    try {
      reviewedTask(unfolded, "1", "src/a.txt");
      assert.equal(review(unfolded, "1", 1, "accept").action, "accepted");
      const apart = commitTask(unfolded, "1", testCmd);
      reviewedTask(folded, "1", "src/a.txt");
      const together = foldedVerdict(folded, "1", testCmd);
      assert.equal(apart.action, action);
      assert.equal(together.action, action);
      assert.deepEqual(together.verdict, { verdict: "accept", round: 1, retry: 0, findingsPath: ".devcycle/findings/1-round-1.md", blocking: 0, culprit: null });
      assert.deepEqual(together.appended, ["1/review-verdict/1/0", "rr:dispatch", "rr:verdict", ...apart.appended]);
      const bare = (out) => (l) => (out.sha ? l.replace(out.sha, "<sha>") : l);
      assert.deepEqual(ledger(folded, "1").map(bare(together)), ledger(unfolded, "1").map(bare(apart)));
      assert.deepEqual(runRecordRows(folded, together.sha), runRecordRows(unfolded, apart.sha));
    } finally {
      unfolded.cleanup();
      folded.cleanup();
    }
  }
});

test("fold 3: the folded call run again after a crash writes nothing new and reports the commit already made", () => {
  const fx = fixture();
  try {
    reviewedTask(fx, "1", "src/a.txt");
    const first = foldedVerdict(fx, "1", "true");
    assert.equal(first.action, "committed");
    const ledgerBefore = readFileSync(join(fx.dir, ".devcycle/ledger.md"), "utf8");
    const rowsBefore = runRecordRows(fx, first.sha);
    const again = foldedVerdict(fx, "1", "true");
    assert.deepEqual([again.action, again.sha, again.appended], ["already-committed", first.sha, []]);
    assert.deepEqual(again.verdict, first.verdict);
    assert.equal(readFileSync(join(fx.dir, ".devcycle/ledger.md"), "utf8"), ledgerBefore);
    assert.deepEqual(runRecordRows(fx, first.sha), rowsBefore);
  } finally {
    fx.cleanup();
  }
});

test("fold 3: an accept recorded without the commit, then the call re-run with the commit flags, commits once", () => {
  const fx = fixture();
  try {
    reviewedTask(fx, "1", "src/a.txt");
    assert.equal(review(fx, "1", 1, "accept").action, "accepted");
    const recorded = runRecordRows(fx);
    const together = foldedVerdict(fx, "1", "true");
    assert.deepEqual([together.action, together.verdict.retry], ["committed", 0]);
    assert.deepEqual(together.appended.filter((key) => key.startsWith("1/review-verdict") || key === "rr:verdict"), [],
      "the recorded accept is not written again");
    assert.equal(readFileSync(join(fx.dir, ".devcycle/ledger.md"), "utf8").match(/event=review-verdict/g).length, 1);
    assert.deepEqual(runRecordRows(fx, together.sha).slice(0, recorded.length), recorded);
    const again = foldedVerdict(fx, "1", "true");
    assert.deepEqual([again.action, again.sha, again.appended], ["already-committed", together.sha, []]);
    assert.equal(readFileSync(join(fx.dir, ".devcycle/ledger.md"), "utf8").match(/event=committed/g).length, 1);
  } finally {
    fx.cleanup();
  }
});

// A task whose only output git ignores (#711): the same scripts carry it from dispatch to done with no
// commit, and the task that depends on it becomes dispatchable.
const UNTRACKED_PLAN = [
  "# Plan", "",
  "### Task 1: verdict", "", "**Files:**", "- Create: `.devcycle/notes/verdict.md`", "",
  "**Dependencies:** none (completely independent)", "**Evidence:** convention (`npm test`)", "**Untracked output:** `.devcycle/notes/verdict.md`", "",
  "### Task 2: uses it", "", "**Files:**", "- Modify: src/b.txt", "",
  "**Dependencies:** Task 1 (consumes its verdict)", "**Evidence:** red-green", "",
  "## Dispatch Map", "", "- Wave 1: Task 1 (no dependencies)", "- Wave 2: Task 2 (needs Task 1 committed)", "",
].join("\n");

test("a task with a declared untracked output finishes without a commit and unblocks its dependent", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "docs/plan.md", UNTRACKED_PLAN);
    commitAll(fx.dir, "docs: plan");
    const sha = sh("git", ["rev-parse", "HEAD"], { cwd: fx.dir }).trim();
    const dispatchable = () => setup({ statePath: join(fx.dir, ".devcycle/state.md"), repo: fx.dir }).dispatchable.map((t) => t.task);
    assert.deepEqual(dispatchable(), ["1"]);
    dispatchImplementer(fx, "1");
    writeInto(fx.dir, ".devcycle/notes/verdict.md", "It holds.\n");
    for (const phase of ["before", "after"]) writeInto(fx.dir, `.devcycle/evidence/1-${phase}.txt`, "# devcycle-cmd: npm test\nℹ pass 1\nℹ fail 0\n# exit 0\n");
    writeInto(fx.dir, ".devcycle/reports/1.md", [
      "## Task report", "- Files changed: .devcycle/notes/verdict.md", "- Evidence: convention | cmd: npm test",
      "- Before: .devcycle/evidence/1-before.txt (exit 0)", "- After: .devcycle/evidence/1-after.txt (exit 0)",
      "- Tail (after, last 2 lines):", "  ℹ pass 1", "  ℹ fail 0", "- Deviations: none", "- Claims: none", "- On-device items: none", "",
    ].join("\n"));
    const received = intake(fx, "1", ".devcycle/reports/1.md");
    assert.equal(received.action, "review", JSON.stringify(received));
    assert.deepEqual(received.earlyProof, { started: false, reason: "the task has no changed files" });
    dispatchReviewer(fx, "1", 1);
    const findings = ".devcycle/findings/1-round-1.md";
    writeInto(fx.dir, findings, "Verdict: accept\n");
    const out = call(fx, "task-verdict", ["--task", "1", "--round", "1", "--findings", findings, "--evidence-class", "convention",
      "--plan", "docs/plan.md", "--test-cmd", "npm test", "--subject", "docs: record the verdict"]);
    assert.equal(out.action, "recorded", JSON.stringify(out));
    assert.equal(ledger(fx, "1").at(-1), "task=1 event=committed outcome=no commit (untracked output) ref=.devcycle/notes/verdict.md");
    assert.equal(sh("git", ["rev-parse", "HEAD"], { cwd: fx.dir }).trim(), sha, "nothing was committed");
    assert.deepEqual(events(fx, "1"), [], "no gate-pass-clean event: no gate ran");
    assert.deepEqual(dispatchable(), ["2"]);
  } finally {
    fx.cleanup();
  }
});
