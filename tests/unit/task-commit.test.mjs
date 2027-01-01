// src/execute/task-commit.mjs — the coordinator's green gate and acceptance commit in one call. Every case
// builds a throwaway repo on a topic branch with a state file, a plan, a ledger and an isolated run
// record directory; nothing reads the real ~/.claude or this repo's .devcycle.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import platform from "../../workflows/lib/platform.js";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { processStartTime } from "../../scripts/file-lock.mjs";
import { gitToplevel } from "../../src/core/git-identity.mjs";
import { repoSlug } from "../../src/core/run-store.mjs";
import { taskEntries, verifiedFailures } from "../../src/execute/task-ledger.mjs";
import { provesGreen } from "../../src/execute/commit-proof.mjs";
import { decisionOutcome } from "../../src/execute/hold-answers.mjs";
import { EARLY_QUEUE_FILE, EARLY_RUN_FILE, cancelEarlyProof, startEarlyProof } from "../../src/execute/early-proof.mjs";
import { deadPid, makeRepo, commitAll, repoTemplate, writeInto, sh } from "./helpers.mjs";
import { callTaskScript } from "./task-script-harness.mjs";

const SCRIPT = fileURLToPath(new URL("../../src/execute/task-commit.mjs", import.meta.url));
const RUN = "0123456789abcdef";
const OTHER_RUN = "fedcba9876543210";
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
].join("\n");

const UNPARSEABLE = "rejected (unparseable findings file: no verdict line)";

// The committed part of every fixture, and the short sha its topic branch was cut at.
let cut;
const seededRepo = repoTemplate((dir) => {
  cpSync(makeRepo(), dir, { recursive: true });
  writeInto(dir, ".gitignore", ".devcycle/\n");
  writeInto(dir, "docs/plan.md", PLAN);
  writeInto(dir, "src/a.txt", "a0\n");
  writeInto(dir, "src/b.txt", "fine\n");
  commitAll(dir, "chore: seed");
  cut = sh("git", ["rev-parse", "--short", "HEAD"], { cwd: dir }).trim();
  sh("git", ["checkout", "-q", "-b", "feat/topic"], { cwd: dir });
});

function fixture({ acceptedRound = true } = {}) {
  const dir = seededRepo();
  writeInto(dir, ".devcycle/state.md",
    `# devcycle state\n- stage: execution\n- branch: feat/topic (cut from main at ${cut})\n- run: ${RUN}\n`);
  writeInto(dir, ".devcycle/ledger.md", [
    "Plan: `docs/plan.md`",
    `Branch: \`feat/topic\` (cut from \`main\` at \`${cut}\`)`,
    "Profile: `standard` (evidence tail 20 lines)",
    "",
    "- [2026-01-01T00:00:00Z] task=1 event=review-round outcome=round 1 ref=none key=1/review-round/1/0",
    "- [2026-01-01T00:01:00Z] task=1 event=review-verdict outcome=accepted ref=.devcycle/findings/1-round-1.md key=1/review-verdict/1/0",
    "",
  ].join("\n"));
  const runsDir = makeTempDir("task-commit-runs-");
  const home = makeTempDir("task-commit-home-");
  const slug = repoSlug(gitToplevel(dir));
  const fx = { dir, runsDir, home, record: join(runsDir, slug, `${RUN}.jsonl`) };
  if (acceptedRound)
    writeInto(runsDir, join(slug, `${RUN}.jsonl`),
      JSON.stringify({ kind: "verdict", runId: RUN, taskId: "1", round: 1, blockingCount: 0, evidenceClass: "red-green", conformance: "pass" }) + "\n");
  return fx;
}

const cleanup = (fx) => [fx.dir, fx.runsDir, fx.home].forEach((d) => rmSync(d, { recursive: true, force: true }));

function env(fx) {
  const e = { ...process.env, DEVCYCLE_RUNS_DIR: fx.runsDir, CLAUDE_DOCTOR_PROJECTS: fx.home, HOME: fx.home };
  delete e.CLAUDE_CODE_SESSION_ID;
  return e;
}

function commitTask(fx, { testCmd = "true", extra = [], cwd = fx.dir, launch = false } = {}) {
  const r = callTaskScript("task-commit", ["--run", RUN, "--task", "1", "--plan", "docs/plan.md",
    "--test-cmd", testCmd, "--subject", "feat: land task one", ...extra], { cwd, env: env(fx), launch });
  assert.notEqual(r.stdout, "", `no JSON object on stdout — stderr: ${r.stderr}`);
  return { status: r.status, stderr: r.stderr, out: JSON.parse(r.stdout) };
}

// A fix's re-review: the round's reviewer dispatch and its accept, keyed at the retries the scripts take.
const acceptRound = (fx, round, roundRetry, verdictRetry) => appendFileSync(join(fx.dir, ".devcycle/ledger.md"), [
  `- [2026-01-01T00:0${round + 2}:00Z] task=1 event=review-round outcome=round ${round} ref=none key=1/review-round/${round}/${roundRetry}`,
  `- [2026-01-01T00:0${round + 3}:00Z] task=1 event=review-verdict outcome=accepted ref=.devcycle/findings/1-round-${round}.md key=1/review-verdict/${round}/${verdictRetry}`,
  "",
].join("\n"));

// A gate step that commits on top of the proven commit, once: the rerun of a red gate must not stack a second one.
const commitOnTopOnce = (fx) =>
  `f='${join(fx.home, "on-top")}'; [ -e "$f" ] || { touch "$f"; git -C '${fx.dir}' commit --quiet --allow-empty -m 'chore: on top'; }`;

const git = (fx, ...args) => sh("git", args, { cwd: fx.dir }).trim();
const head = (fx) => git(fx, "rev-parse", "HEAD");
const ledgerLines = (fx) =>
  readFileSync(join(fx.dir, ".devcycle/ledger.md"), "utf8").split("\n").filter((l) => l.startsWith("- ["));
const rows = (fx) => (existsSync(fx.record) ? readFileSync(fx.record, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const events = (fx) => rows(fx).filter((r) => r.kind === "event").map((r) => r.event);

test("a green gate commits only the task's changed Files with the subject and the run-scoped trailer", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    writeInto(fx.dir, "src/b.txt", "sibling edit\n");
    const { status, out } = commitTask(fx);
    assert.equal(status, 0);
    assert.equal(out.ok, true);
    assert.equal(out.action, "committed");
    assert.equal(out.gate, "pass");
    assert.equal(out.depthBand, "unknown");
    assert.match(out.sha, /^[0-9a-f]{40}$/);
    assert.equal(out.sha, head(fx));
    assert.equal(git(fx, "log", "-1", "--format=%s"), "feat: land task one");
    assert.equal(git(fx, "log", "-1", "--format=%(trailers:key=Devcycle-Task,valueonly)"), `${RUN}/1`);
    assert.equal(git(fx, "diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"), "src/a.txt");
    assert.equal(git(fx, "diff", "--name-only"), "src/b.txt", "a sibling's edit stays uncommitted");
    const last = ledgerLines(fx).at(-1);
    assert.match(last, new RegExp(`^- \\[[^\\]]+\\] task=1 event=committed outcome=green gate passed ref=${out.sha} key=1/committed/0/0$`));
    assert.deepEqual(events(fx), ["gate-pass-clean"]);
    assert.ok(rows(fx).some((r) => r.kind === "commit" && r.taskId === "1" && r.sha === out.sha));
    assert.deepEqual(out.appended, ["1/committed/0/0", "rr:event", "rr:commit"]);
    assert.match(readFileSync(join(fx.dir, ".devcycle/evidence/1-gate.txt"), "utf8"), new RegExp(
      `\\n# exit 0\\n# devcycle-proof: sha=${out.sha} tree=${git(fx, "rev-parse", "HEAD^{tree}")} parent=${git(fx, "rev-parse", "HEAD~1")}\\n$`));
    assert.equal(git(fx, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).length, 1,
      "the proof worktree is removed");
  } finally {
    cleanup(fx);
  }
});

test("the convention's own trailers share git's trailer block with Devcycle-Task", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    const { out } = commitTask(fx, { extra: ["--trailers", "Co-Authored-By: Pair <pair@devcycle.invalid>",
      "--culprit", "gate-caught-regression", "--ledger", ".devcycle/ledger.md"], launch: true });
    assert.equal(out.action, "committed");
    assert.equal(git(fx, "log", "-1", "--format=%s"), "feat: land task one");
    assert.deepEqual(git(fx, "log", "-1", "--format=%(trailers:only,unfold)").split("\n"), [
      "Co-Authored-By: Pair <pair@devcycle.invalid>",
      `Devcycle-Task: ${RUN}/1`,
    ]);
  } finally {
    cleanup(fx);
  }
});

test("a Files path with glob characters is committed alone: a sibling it would match as a pattern stays unstaged", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "docs/plan.md", PLAN.replace("- Modify: src/a.txt", "- Modify: src/[ab].txt"));
    writeInto(fx.dir, "src/[ab].txt", "x0\n");
    commitAll(fx.dir, "chore: seed a bracketed path");
    writeInto(fx.dir, "src/[ab].txt", "x1\n");
    writeInto(fx.dir, "src/a.txt", "sibling edit\n");
    const { out } = commitTask(fx);
    assert.equal(out.action, "committed", JSON.stringify(out));
    assert.equal(git(fx, "diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"), "src/[ab].txt");
    assert.equal(git(fx, "diff", "--cached", "--name-only"), "", "nothing else is left staged");
    assert.equal(git(fx, "diff", "--name-only"), "src/a.txt");
  } finally {
    cleanup(fx);
  }
});

// After `git add -N`, git reports a work-tree rename as ` R <new>\0<old>\0`; a `git mv` stages it as
// `R  <new>\0<old>\0`. Either way the task's change is the new path and the old one's deletion.
test("a renamed Files path commits both sides: the new file and the old one's deletion", () => {
  for (const [how, rename] of [
    ["in the work tree", (fx) => {
      renameSync(join(fx.dir, "src/a.txt"), join(fx.dir, "src/renamed.txt"));
      git(fx, "add", "-N", "src/renamed.txt");
    }],
    ["in the index", (fx) => git(fx, "mv", "src/a.txt", "src/renamed.txt")],
  ]) {
    const fx = fixture();
    try {
      writeInto(fx.dir, "docs/plan.md", PLAN.replace("- Modify: src/a.txt", "- Modify: src/a.txt\n- Create: src/renamed.txt"));
      rename(fx);
      const { out } = commitTask(fx);
      assert.equal(out.action, "committed", `${how}: ${JSON.stringify(out)}`);
      assert.deepEqual(git(fx, "diff-tree", "--no-commit-id", "--name-status", "-r", "HEAD").split("\n").sort(),
        ["A\tsrc/renamed.txt", "D\tsrc/a.txt"], how);
      assert.equal(git(fx, "status", "--porcelain", "--", "src"), "", `${how}: the rename is left half-committed`);
    } finally {
      cleanup(fx);
    }
  }
});

// `git mv` then deleting the new path reports `RD <new>\0<old>\0`: the rename's source is gone from the
// index and its destination from the work tree, so the change the commit takes is the source's deletion.
test("a renamed Files path whose new name is then deleted commits the old one's deletion", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "docs/plan.md", PLAN.replace("- Modify: src/a.txt", "- Modify: src/a.txt\n- Create: src/renamed.txt"));
    git(fx, "mv", "src/a.txt", "src/renamed.txt");
    rmSync(join(fx.dir, "src/renamed.txt"));
    const { out } = commitTask(fx);
    assert.equal(out.action, "committed", JSON.stringify(out));
    assert.equal(git(fx, "diff-tree", "--no-commit-id", "--name-status", "-r", "HEAD"), "D\tsrc/a.txt");
    assert.equal(git(fx, "status", "--porcelain", "--", "src"), "", "nothing of the rename is left behind");
  } finally {
    cleanup(fx);
  }
});

test("a Files path deleted in the index is committed as a deletion", () => {
  const fx = fixture();
  try {
    git(fx, "rm", "-q", "src/a.txt");
    const { out } = commitTask(fx);
    assert.equal(out.action, "committed", JSON.stringify(out));
    assert.equal(git(fx, "diff-tree", "--no-commit-id", "--name-status", "-r", "HEAD"), "D\tsrc/a.txt");
  } finally {
    cleanup(fx);
  }
});

test("a crash between the commit and its proof: the re-run proves the trailer commit, then only appends", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    git(fx, "commit", "--quiet", "-m", "feat: land task one", "--trailer", `Devcycle-Task: ${RUN}/1`, "--", "src/a.txt");
    const sha = head(fx);
    const first = commitTask(fx);
    assert.equal(first.out.action, "already-committed");
    assert.equal(first.out.sha, sha);
    assert.equal(head(fx), sha, "no second commit");
    assert.match(readFileSync(join(fx.dir, ".devcycle/evidence/1-gate.txt"), "utf8"), new RegExp(`^# devcycle-proof: sha=${sha} `, "m"));
    assert.equal(ledgerLines(fx).filter((l) => l.includes("event=committed")).length, 1);
    assert.deepEqual(events(fx), ["gate-pass-clean"]);
    const again = commitTask(fx, { testCmd: "exit 1" });
    assert.equal(again.out.action, "already-committed", "a commit its capture proves green is not proven again");
    assert.deepEqual(again.out.appended, [], "a second re-run appends nothing");
    assert.equal(ledgerLines(fx).filter((l) => l.includes("event=committed")).length, 1);
  } finally {
    cleanup(fx);
  }
});

// git C-quotes such a path wherever a call leaves out -z.
test("a commit whose path git would quote is found and recorded again after its committed line is lost", () => {
  const fx = fixture();
  try {
    planWith(fx, "src/ä.txt");
    commitAll(fx.dir, "docs: plan the new file");
    createFile(fx, "src/ä.txt");
    const first = commitTask(fx);
    assert.equal(first.out.action, "committed", JSON.stringify(first.out));
    const ledger = join(fx.dir, ".devcycle/ledger.md");
    writeFileSync(ledger, readFileSync(ledger, "utf8").split("\n").filter((l) => !l.includes("event=committed")).join("\n"));
    const again = commitTask(fx);
    assert.equal(again.out.action, "already-committed", JSON.stringify(again.out));
    assert.equal(again.out.sha, first.out.sha);
    assert.equal(ledgerLines(fx).filter((l) => l.includes("event=committed")).length, 1);
  } finally {
    cleanup(fx);
  }
});

test("a crash before a red proof: the re-run undoes the trailer commit and rejects the round", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    const parent = head(fx);
    git(fx, "commit", "--quiet", "-m", "feat: land task one", "--trailer", `Devcycle-Task: ${RUN}/1`, "--", "src/a.txt");
    const { out } = commitTask(fx, { testCmd: "grep -q a0 src/a.txt" });
    assert.equal(out.action, "gate-fail", JSON.stringify(out));
    assert.equal(head(fx), parent);
    assert.equal(git(fx, "diff", "--name-only"), "src/a.txt", "the task's edit stays in the work tree");
    assert.match(ledgerLines(fx).at(-1), /outcome=rejected \(green gate: exit 1\)/);
    assert.ok(!ledgerLines(fx).some((l) => l.includes("event=committed")));
  } finally {
    cleanup(fx);
  }
});

test("a red re-proof of a commit with another on top is the user's decision, never undone", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    git(fx, "commit", "--quiet", "-m", "feat: land task one", "--trailer", `Devcycle-Task: ${RUN}/1`, "--", "src/a.txt");
    const sha = head(fx);
    git(fx, "commit", "--quiet", "--allow-empty", "-m", "chore: on top");
    const { out } = commitTask(fx, { testCmd: "grep -q a0 src/a.txt" });
    assert.deepEqual([out.action, out.sha], ["unproven-commit", sha]);
    assert.equal(git(fx, "rev-parse", "HEAD~1"), sha);
  } finally {
    cleanup(fx);
  }
});

// The flaky-gate recovery from `unproven-commit` only: the commit stays, so a later call whose gate turns
// green re-proves it and records it. A red capture whose output happens to print `# exit 0` is no proof
// meanwhile.
test("an unproven commit is re-proven by the next call, never taken as proven from a red capture that printed `# exit 0`", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    const red = commitTask(fx, { testCmd: `git -C '${fx.dir}' commit --quiet --allow-empty -m 'chore: on top'; echo '# exit 0'; exit 1` });
    assert.equal(red.out.action, "unproven-commit", JSON.stringify(red.out));
    const still = commitTask(fx, { testCmd: "exit 1" });
    assert.deepEqual([still.out.action, still.out.sha], ["unproven-commit", red.out.sha], "the red capture is not read as a proof");
    assert.ok(!ledgerLines(fx).some((l) => l.includes("event=committed")));
    const green = commitTask(fx);
    assert.deepEqual([green.out.action, green.out.gate, green.out.sha], ["already-committed", "pass", red.out.sha]);
    assert.equal(ledgerLines(fx).filter((l) => l.includes("event=committed")).length, 1);
  } finally {
    cleanup(fx);
  }
});

// A deterministic red never recovers by itself: the proof is of the buried sha, not of a fix on top,
// and the undo cannot win while another commit sits on it. Resetting it off the branch by hand does.
test("a deterministically red commit with a fix committed on top keeps returning unproven-commit until it is reset away", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "broken\n");
    const gate = `test "$(cat src/a.txt)" = fixed`;
    const red = commitTask(fx, { testCmd: `${commitOnTopOnce(fx)}; ${gate}` });
    assert.equal(red.out.action, "unproven-commit", JSON.stringify(red.out));
    writeInto(fx.dir, "src/a.txt", "fixed\n");
    git(fx, "commit", "--quiet", "-m", "fix: the task's red", "--", "src/a.txt");
    for (let call = 0; call < 2; call++)
      assert.deepEqual([commitTask(fx, { testCmd: gate }).out.action, git(fx, "rev-parse", "HEAD~2")], ["unproven-commit", red.out.sha]);
    assert.ok(!ledgerLines(fx).some((l) => l.includes("event=committed")));
    git(fx, "reset", "-q", `${red.out.sha}~1`);
    const after = commitTask(fx, { testCmd: gate });
    assert.deepEqual([after.out.action, after.out.gate], ["committed", "pass"], JSON.stringify(after.out));
  } finally {
    cleanup(fx);
  }
});

test("a red re-proof while the checkout is on another branch leaves that branch's index and the recorded branch alone", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    git(fx, "commit", "--quiet", "-m", "feat: land task one", "--trailer", `Devcycle-Task: ${RUN}/1`, "--", "src/a.txt");
    const sha = head(fx);
    git(fx, "checkout", "-q", "-b", "elsewhere");
    writeInto(fx.dir, "src/a.txt", "staged on elsewhere\n");
    git(fx, "add", "src/a.txt");
    const { out } = commitTask(fx, { testCmd: "exit 1" });
    assert.deepEqual([out.action, out.recorded, out.current, out.sha], ["branch-mismatch", "feat/topic", "elsewhere", sha], JSON.stringify(out));
    assert.equal(git(fx, "rev-parse", "feat/topic"), sha, "the recorded branch is not moved");
    assert.equal(git(fx, "diff", "--cached", "--name-only"), "src/a.txt", "the other branch's staged change stays staged");
    assert.ok(!ledgerLines(fx).some((l) => l.includes("green gate")));
  } finally {
    cleanup(fx);
  }
});

test("a second call while a live process holds the proof lock is busy and touches nothing", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    const before = head(fx);
    const lock = join(fx.dir, ".devcycle/task-commit.lock");
    const live = JSON.stringify({ pid: process.pid, startTime: processStartTime(process.pid), hostname: "h" });
    writeFileSync(lock, live);
    const { status, out } = commitTask(fx);
    assert.equal(status, 0);
    assert.deepEqual([out.action, out.appended], ["busy", []]);
    assert.equal(head(fx), before);
    assert.equal(readFileSync(lock, "utf8"), live, "a live holder's lock is never removed");
    rmSync(lock);
    assert.equal(commitTask(fx).out.action, "committed");
    assert.equal(existsSync(lock), false, "the call releases the lock it took");
  } finally {
    cleanup(fx);
  }
});

test("a proof lock whose holder has exited is taken over", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    writeFileSync(join(fx.dir, ".devcycle/task-commit.lock"), JSON.stringify({ pid: deadPid(), startTime: "Mon Jan  1 00:00:00 1990", hostname: "h" }));
    assert.equal(commitTask(fx).out.action, "committed");
  } finally {
    cleanup(fx);
  }
});

test("a previous cycle's same-numbered task does not match: its trailer names another run", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "earlier cycle\n");
    git(fx, "commit", "--quiet", "-m", "feat: an earlier cycle's task one", "--trailer", `Devcycle-Task: ${OTHER_RUN}/1`, "--", "src/a.txt");
    const earlier = head(fx);
    writeInto(fx.dir, "src/a.txt", "this cycle\n");
    const { out } = commitTask(fx);
    assert.equal(out.action, "committed");
    assert.notEqual(out.sha, earlier);
  } finally {
    cleanup(fx);
  }
});

test("a red gate on a clean tree is the task's own: gate-fail, no commit, culprit and conformance=fail rows", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    const before = head(fx);
    const { status, out } = commitTask(fx, { testCmd: "grep -q a0 src/a.txt" });
    assert.equal(status, 0, "a red gate is a normal result, not an error");
    assert.equal(out.action, "gate-fail");
    assert.equal(out.gate, "fail");
    assert.equal(head(fx), before);
    assert.match(ledgerLines(fx).at(-1),
      /^- \[[^\]]+\] task=1 event=review-verdict outcome=rejected \(green gate: exit 1\) ref=\.devcycle\/evidence\/1-gate\.txt key=1\/review-verdict\/1\/1$/);
    assert.match(readFileSync(join(fx.dir, ".devcycle/evidence/1-gate.txt"), "utf8"), /^# devcycle-cmd: grep -q a0 src\/a\.txt\n/);
    const gateFail = rows(fx).find((r) => r.kind === "event" && r.event === "gate-fail");
    assert.equal(gateFail.culprit, "gate-caught-regression");
    assert.equal(gateFail.attributedBy, "coordinator");
    assert.ok(rows(fx).some((r) => r.kind === "verdict" && r.round === 1 && r.conformance === "fail" && r.evidenceClass === "red-green"));
  } finally {
    cleanup(fx);
  }
});

// A gate that fails its first run and passes every later one: the marker lives outside the proof worktree.
const redOnce = (fx) => `f=${platform.toPosixPath(join(fx.home, "ran-once"))}; [ -e "$f" ] && exit 0; touch "$f"; exit 1`;
const gateLines = (fx) => ledgerLines(fx).filter((l) => l.includes(" event=gate "));

test("a gate red once and green on its rerun commits, with the retry on the ledger and both runs in the capture", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    const { status, out } = commitTask(fx, { testCmd: redOnce(fx) });
    assert.equal(status, 0);
    assert.deepEqual([out.action, out.gate, out.retried], ["committed", "pass", true], JSON.stringify(out));
    assert.equal(out.sha, head(fx));
    const lines = ledgerLines(fx);
    assert.match(lines.at(-2), /^- \[[^\]]+\] task=1 event=gate outcome=retried \(red, then green\) ref=\.devcycle\/evidence\/1-gate\.txt key=1\/gate\/1\/0$/);
    assert.match(lines.at(-1), / event=committed outcome=green gate passed /);
    assert.equal(lines.filter((l) => l.includes("outcome=rejected")).length, 0);
    const capture = readFileSync(join(fx.dir, ".devcycle/evidence/1-gate.txt"), "utf8");
    assert.deepEqual(capture.match(/^# exit \d+$/gm), ["# exit 1", "# exit 0"]);
    assert.match(capture, new RegExp(`\\n# exit 0\\n# devcycle-proof: sha=${out.sha} `));
  } finally {
    cleanup(fx);
  }
});

test("a gate red twice on the task commit and red on its parent is held: no verdict line, no round, the accept still commits", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    const before = head(fx);
    // The gate prints the commit it runs on, so each run's output says whose run it is.
    const { status, out } = commitTask(fx, { testCmd: "git rev-parse HEAD; exit 1" });
    assert.equal(status, 0);
    assert.deepEqual([out.action, out.gate, out.status, out.evidence], ["gate-environmental", "fail", 1, ".devcycle/evidence/1-gate.txt"], JSON.stringify(out));
    assert.equal(head(fx), before, "the commit is undone");
    assert.match(ledgerLines(fx).at(-1),
      /^- \[[^\]]+\] task=1 event=gate outcome=held \(environmental: red on base, exit 1\) ref=\.devcycle\/evidence\/1-gate\.txt key=1\/gate\/1\/0$/);
    assert.equal(ledgerLines(fx).filter((l) => l.includes("event=review-verdict")).length, 1, "only the reviewer's accept");
    assert.equal(verifiedFailures(taskEntries(join(fx.dir, ".devcycle/ledger.md"), "1")), 0);
    assert.ok(!events(fx).includes("gate-fail"));
    const capture = readFileSync(join(fx.dir, ".devcycle/evidence/1-gate.txt"), "utf8");
    const [, taskSha, parentSha] = capture.match(/^# devcycle-proof: sha=([0-9a-f]{40}) tree=\S+ parent=([0-9a-f]{40})$/m);
    assert.match(capture, new RegExp(`^# devcycle-proof-parent: parent=${parentSha} exit 1$`, "m"));
    const [taskRuns, parentRun] = capture.split(/^# devcycle-proof-parent-cmd: /m);
    assert.equal(taskRuns.split(`${taskSha}\n`).length - 1, 2, "both runs on the task commit print its sha");
    assert.ok(!taskRuns.split("\n").includes(parentSha), "the parent's output is no part of the task's runs");
    assert.match(parentRun, new RegExp(`^git rev-parse HEAD; exit 1\\n${parentSha}\\n$`), "the parent run's command and output close the capture");
    assert.deepEqual(capture.match(/^# exit \d+$/gm), ["# exit 1", "# exit 1"], "the parent run adds no exit line of its own");
    assert.equal(provesGreen(capture, taskSha), false, "a held capture proves nothing");
    const again = commitTask(fx);
    assert.equal(again.out.action, "committed", "the accept stands: no new review or decision is needed");
  } finally {
    cleanup(fx);
  }
});

test("a hold leaves an earlier task-<n>-review decision in force", () => {
  const fx = fixture();
  try {
    appendFileSync(join(fx.dir, ".devcycle/ledger.md"), [
      "- [2026-01-01T00:02:00Z] task=1 event=review-verdict outcome=rejected (green gate: exit 1) ref=.devcycle/evidence/1-gate.txt key=1/review-verdict/1/1",
      "- [2026-01-01T00:03:00Z] task=1 event=user-decision outcome=retry the commit (task-1-review) ref=none",
      "",
    ].join("\n"));
    writeInto(fx.dir, "src/a.txt", "a1\n");
    assert.equal(commitTask(fx, { testCmd: "exit 1" }).out.action, "gate-environmental");
    assert.equal(commitTask(fx).out.action, "committed", "no fresh decision is needed after a hold");
  } finally {
    cleanup(fx);
  }
});

test("a hold after round 3's accept does not exhaust the review loop, and a second hold writes its own line", () => {
  const fx = fixture();
  try {
    acceptRound(fx, 3, 1, 1);
    writeInto(fx.dir, "src/a.txt", "a1\n");
    assert.equal(commitTask(fx, { testCmd: "exit 1" }).out.action, "gate-environmental");
    assert.equal(commitTask(fx, { testCmd: "exit 1" }).out.action, "gate-environmental");
    assert.ok(!existsSync(join(fx.dir, ".devcycle/findings/task-1-review-status.md")));
    assert.deepEqual(gateLines(fx).map((l) => l.split(" key=")[1]), ["1/gate/3/0", "1/gate/3/1"]);
  } finally {
    cleanup(fx);
  }
});

test("a gate red twice on the task commit and green on its parent is still the task's own rejection", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    const { out } = commitTask(fx, { testCmd: "grep -q a0 src/a.txt" });
    assert.equal(out.action, "gate-fail");
    assert.match(ledgerLines(fx).at(-1), / event=review-verdict outcome=rejected \(green gate: exit 1\) ref=/);
    assert.deepEqual(gateLines(fx), []);
    assert.deepEqual(readFileSync(join(fx.dir, ".devcycle/evidence/1-gate.txt"), "utf8").match(/^# exit \d+$/gm), ["# exit 1", "# exit 1"]);
  } finally {
    cleanup(fx);
  }
});

test("a commit refused for want of an open accept names the decision token that would open it", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    commitTask(fx, { testCmd: "grep -q a0 src/a.txt" });
    const { status, out } = commitTask(fx);
    assert.equal(status, 2);
    assert.match(out.error, /no open accept/);
    assert.match(out.error, /user-decision line naming task-1-review/);
  } finally {
    cleanup(fx);
  }
});

test("a gate red only on the task's own commit is a verified failure, with no environmental mark", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    commitTask(fx, { testCmd: "grep -q a0 src/a.txt" });
    assert.match(ledgerLines(fx).at(-1), /outcome=rejected \(green gate: exit 1\) ref=/);
    assert.doesNotMatch(ledgerLines(fx).at(-1), /environmental/);
    assert.equal(verifiedFailures(taskEntries(join(fx.dir, ".devcycle/ledger.md"), "1")), 1,
      "the ledger's reader counts the line this script wrote");
  } finally {
    cleanup(fx);
  }
});

// Task 1 with one more entry in its Files; checks/ is a directory the parent commit does not have.
const planWith = (fx, path) => writeInto(fx.dir, "docs/plan.md", PLAN.replace("- Modify: src/a.txt", `- Modify: src/a.txt\n- Create: ${path}`));
const createFile = (fx, path) => {
  planWith(fx, path);
  writeInto(fx.dir, path, "bad\n");
  git(fx, "add", "-N", path);
};

// The parent is red for want of the file, which says nothing about the task commit's own red.
for (const [label, testCmd] of [
  ["a file", "grep -q good checks/new.txt"],
  ["a directory", "grep -rq good checks"],
  ["a wildcard only new files match", "cat checks/*.txt | grep -q good"],
  ["a file after a cd", "cd checks && grep -q good new.txt"],
  ["a flag value with a ./ prefix and a test selector", "true --config=./checks/new.txt::case; exit 1"],
]) {
  test(`a red gate naming ${label} the task creates is the task's own, though the parent is red too`, () => {
    const fx = fixture();
    try {
      writeInto(fx.dir, "src/a.txt", "a1\n");
      createFile(fx, "checks/new.txt");
      const { out } = commitTask(fx, { testCmd });
      assert.equal(out.action, "gate-fail", JSON.stringify(out));
      assert.match(ledgerLines(fx).at(-1), /outcome=rejected \(green gate: exit \d+\) ref=/);
      assert.equal(verifiedFailures(taskEntries(join(fx.dir, ".devcycle/ledger.md"), "1")), 1);
    } finally {
      cleanup(fx);
    }
  });
}

// Here the parent holds the directory the command names, so only reading the new file from it finds it.
for (const [label, path, testCmd] of [
  ["after a double-quoted cd", "src/new.txt", 'cd "src" && grep -q good new.txt'],
  ["after a single-quoted cd", "src/new.txt", "cd 'src' && grep -q good new.txt"],
  ["under --prefix", "src/new.txt", "true --prefix src new.txt; exit 1"],
  ["under a quoted --prefix=", "src/new.txt", 'true --prefix="src" new.txt; exit 1'],
  ["under -C, as a variable's value", "src/new.txt", "true -C src FILE=new.txt; exit 1"],
  ["under --cwd", "src/new.txt", "true --cwd src new.txt; exit 1"],
  ["under --dir", "src/new.txt", "true --dir src new.txt; exit 1"],
  ["through a Go package pattern", "src/newpkg/new.go", "true ./src/newpkg/...; exit 1"],
  ["through a Go package pattern after a cd", "src/newpkg/new.go", "cd src && true ./newpkg/...; exit 1"],
]) {
  test(`a red gate naming a created file ${label} is the task's own`, () => {
    const fx = fixture();
    try {
      writeInto(fx.dir, "src/a.txt", "a1\n");
      createFile(fx, path);
      const { out } = commitTask(fx, { testCmd });
      assert.equal(out.action, "gate-fail", JSON.stringify(out));
      assert.match(ledgerLines(fx).at(-1), /outcome=rejected \(green gate: exit \d+\) ref=/);
    } finally {
      cleanup(fx);
    }
  });
}

test("a red gate naming a task file that was never created is the task's own", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    planWith(fx, "checks/never.txt");
    commitTask(fx, { testCmd: "test -f checks/never.txt" });
    assert.match(ledgerLines(fx).at(-1), /outcome=rejected \(green gate: exit 1\) ref=/);
  } finally {
    cleanup(fx);
  }
});

// The directories above a never-written Files entry are as missing from the parent as the entry.
for (const [label, testCmd] of [
  ["its directory", "ls pkg/newpkg"],
  ["its directory as a Go package pattern", "ls ./pkg/newpkg/..."],
  ["a directory further above it", "ls pkg"],
]) {
  test(`a red gate naming only ${label}, for a task file never created, is the task's own`, () => {
    const fx = fixture();
    try {
      writeInto(fx.dir, "src/a.txt", "a1\n");
      planWith(fx, "pkg/newpkg/x_test.go");
      commitTask(fx, { testCmd });
      assert.match(ledgerLines(fx).at(-1), /outcome=rejected \(green gate: exit \d+\) ref=/);
    } finally {
      cleanup(fx);
    }
  });
}

test("a gate naming a directory the parent holds above a never-created task file stays environmental", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    planWith(fx, "src/never.txt");
    assert.equal(commitTask(fx, { testCmd: "ls src && exit 1" }).out.action, "gate-environmental");
    assert.match(ledgerLines(fx).at(-1), / event=gate outcome=held \(environmental: red on base, exit 1\) ref=/);
  } finally {
    cleanup(fx);
  }
});

for (const [label, testCmd] of [
  ["only files the parent holds", "grep -q nope src/a.txt"],
  ["a wildcard that also matches a file the parent holds", "grep -q nope src/*.txt"],
  ["a file the parent holds after a quoted cd", 'cd "src" && grep -q nope a.txt'],
  ["a Go package pattern over a directory the parent holds", "true -C src ./...; exit 1"],
]) {
  test(`a gate naming ${label} and red on the parent too stays environmental beside a created file`, () => {
    const fx = fixture();
    try {
      writeInto(fx.dir, "src/a.txt", "a1\n");
      createFile(fx, "src/new.txt");
      assert.equal(commitTask(fx, { testCmd }).out.action, "gate-environmental");
      assert.match(ledgerLines(fx).at(-1), / event=gate outcome=held \(environmental: red on base, exit 1\) ref=/);
    } finally {
      cleanup(fx);
    }
  });
}

// One review round is a reviewer dispatch plus the fix pass it triggers (references/loops.md); a red
// gate after a round's acceptance rejects that round, so after round 3 no round is left.
test("a red gate after round 3's acceptance exhausts the review loop: a user decision, never another fix", () => {
  const fx = fixture();
  try {
    appendFileSync(join(fx.dir, ".devcycle/ledger.md"), [
      "- [2026-01-01T00:02:00Z] task=1 event=review-round outcome=round 3 ref=none key=1/review-round/3/1",
      "- [2026-01-01T00:03:00Z] task=1 event=review-verdict outcome=accepted ref=.devcycle/findings/1-round-3.md key=1/review-verdict/3/1",
      "",
    ].join("\n"));
    writeInto(fx.dir, "src/a.txt", "a1\n");
    const { status, out } = commitTask(fx, { testCmd: "grep -q a0 src/a.txt" });
    assert.equal(status, 0);
    assert.deepEqual([out.action, out.gate, out.loopId], ["needs-user", "fail", "task-1-review"]);
    assert.match(ledgerLines(fx).at(-1), / outcome=rejected \(green gate: exit 1\) ref=\.devcycle\/evidence\/1-gate\.txt key=1\/review-verdict\/3\/2$/);
    assert.equal(readFileSync(join(fx.dir, ".devcycle/findings/task-1-review-status.md"), "utf8"),
      "status: exhausted-unresolved rounds: 3/3 residue: 1 carried-to: none\n");
  } finally {
    cleanup(fx);
  }
});

// #324: a gate that observes the whole repo used to go red on a sibling's uncommitted edit. The proof
// runs at the task's commit, where that edit does not exist.
test("a sibling's uncommitted edit cannot redden the proof: the task commits and the edit stays dirty", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "done\n");
    writeInto(fx.dir, "src/b.txt", "broken\n");
    const { out } = commitTask(fx, { testCmd: "grep -q fine src/b.txt && grep -q done src/a.txt" });
    assert.equal(out.action, "committed", JSON.stringify(out));
    assert.equal(out.sha, head(fx));
    assert.equal(git(fx, "diff", "--name-only"), "src/b.txt");
    assert.deepEqual(events(fx), ["gate-pass-clean"]);
  } finally {
    cleanup(fx);
  }
});

test("a red proof undoes its commit: the branch is back at the parent and the edit stays, unstaged; no pass row means no fail row", () => {
  const fx = fixture({ acceptedRound: false });
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    const before = head(fx);
    const { out } = commitTask(fx, { testCmd: "grep -q a0 src/a.txt" });
    assert.equal(out.action, "gate-fail");
    assert.equal(head(fx), before);
    assert.equal(git(fx, "diff", "--name-only"), "src/a.txt");
    assert.equal(git(fx, "diff", "--cached", "--name-only"), "");
    assert.match(ledgerLines(fx).at(-1), /outcome=rejected \(green gate: exit 1\)/);
    assert.deepEqual(events(fx), ["gate-fail"]);
    assert.ok(!rows(fx).some((r) => r.kind === "verdict"));
  } finally {
    cleanup(fx);
  }
});

test("a proof that could not run undoes the commit, spends no round and is the user's decision; a real red still spends one", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    const before = head(fx);
    const linesBefore = ledgerLines(fx);
    writeFileSync(join(fx.dir, ".git/worktrees"), "a file where git keeps worktree registrations\n");
    const { status, out } = commitTask(fx);
    assert.equal(status, 0);
    assert.deepEqual([out.action, out.gate], ["proof-unrunnable", "fail"], JSON.stringify(out));
    assert.match(out.reason, /the proof worktree could not be made/);
    assert.equal(head(fx), before, "the commit is undone");
    assert.equal(git(fx, "diff", "--name-only"), "src/a.txt");
    assert.equal(git(fx, "diff", "--cached", "--name-only"), "");
    assert.deepEqual(ledgerLines(fx), linesBefore, "no review-verdict line");
    assert.deepEqual(events(fx), []);
    rmSync(join(fx.dir, ".git/worktrees"));
    const red = commitTask(fx, { testCmd: "grep -q a0 src/a.txt" });
    assert.equal(red.out.action, "gate-fail");
    assert.match(ledgerLines(fx).at(-1), /outcome=rejected \(green gate: exit 1\) .* key=1\/review-verdict\/1\/1$/);
  } finally {
    cleanup(fx);
  }
});

// A commit the ledger already records is never undone by a re-proof: its `committed` line and run-record
// commit row would then name a sha the branch no longer has.
for (const [why, breakProof, testCmd, action] of [
  ["could not run", (fx) => writeFileSync(join(fx.dir, ".git/worktrees"), "a file where git keeps worktree registrations\n"), "true", "proof-unrunnable"],
  ["is red", () => {}, "grep -q a0 src/a.txt", "unproven-commit"],
])
  test(`a re-proof of an already-recorded commit that ${why} leaves the branch, index, ledger and run record alone`, () => {
    const fx = fixture();
    try {
      writeInto(fx.dir, "src/a.txt", "a1\n");
      const sha = commitTask(fx).out.sha;
      const [linesBefore, rowsBefore] = [ledgerLines(fx), rows(fx)];
      rmSync(join(fx.dir, ".devcycle/evidence/1-gate.txt"));
      rmSync(join(fx.dir, ".git/worktrees"), { recursive: true, force: true });
      breakProof(fx);
      const { status, out } = commitTask(fx, { testCmd });
      assert.equal(status, 0);
      assert.equal(head(fx), sha, "the recorded commit stays on the branch");
      assert.deepEqual([out.action, out.gate, out.sha], [action, "fail", sha], JSON.stringify(out));
      assert.equal(git(fx, "status", "--porcelain", "--", "src"), "");
      assert.deepEqual(ledgerLines(fx), linesBefore);
      assert.deepEqual(rows(fx), rowsBefore);
    } finally {
      cleanup(fx);
    }
  });

test("a file the undone commit added is intent-to-add again, as the implementer left it", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "docs/plan.md", PLAN.replace("- Modify: src/a.txt", "- Modify: src/a.txt\n- Create: src/new.txt"));
    writeInto(fx.dir, "src/new.txt", "new\n");
    git(fx, "add", "-N", "src/new.txt");
    const { out } = commitTask(fx, { testCmd: "grep -q a0 src/new.txt" });
    assert.equal(out.action, "gate-fail");
    assert.equal(git(fx, "ls-files", "src/new.txt"), "src/new.txt");
    assert.equal(git(fx, "diff", "--name-only", "--", "src"), "src/new.txt");
  } finally {
    cleanup(fx);
  }
});

test("a red proof the branch has moved past is the user's decision: the commit stays and nothing is recorded", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    const linesBefore = ledgerLines(fx);
    const { out } = commitTask(fx, { testCmd: `${commitOnTopOnce(fx)}; exit 1` });
    assert.equal(out.action, "unproven-commit", JSON.stringify(out));
    assert.equal(out.gate, "fail");
    assert.equal(git(fx, "rev-parse", "HEAD~1"), out.sha, "the unproven commit stays under the one made on top");
    assert.deepEqual(ledgerLines(fx), linesBefore);
    assert.deepEqual(events(fx), []);
  } finally {
    cleanup(fx);
  }
});

test("gate rows a crash cut off after their ledger line are written by the task's next call", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    assert.equal(commitTask(fx, { testCmd: "grep -q a0 src/a.txt" }).out.action, "gate-fail");
    writeFileSync(fx.record, rows(fx).filter((r) => r.conformance === "pass").map((r) => JSON.stringify(r) + "\n").join(""));
    acceptRound(fx, 2, 1, 2);
    const { out } = commitTask(fx);
    assert.equal(out.action, "committed");
    assert.deepEqual(events(fx).sort(), ["gate-fail", "gate-pass-clean"]);
    assert.ok(rows(fx).some((r) => r.kind === "verdict" && r.conformance === "fail"));
  } finally {
    cleanup(fx);
  }
});

// A ledger from before the per-commit proof can hold a deferral; it decides nothing and gets no row.
test("an old deferred ledger line neither blocks the commit nor gets a retired gate-deferred-foreign-change row", () => {
  const fx = fixture();
  try {
    appendFileSync(join(fx.dir, ".devcycle/ledger.md"),
      "- [2026-01-01T00:02:00Z] task=1 event=review-verdict outcome=deferred (concurrent sibling edits) ref=.devcycle/evidence/1-gate.txt key=1/review-verdict/1/1\n");
    writeInto(fx.dir, "src/a.txt", "a1\n");
    const { out } = commitTask(fx);
    assert.equal(out.action, "committed", JSON.stringify(out));
    assert.deepEqual(events(fx), ["gate-pass-clean"]);
  } finally {
    cleanup(fx);
  }
});

// A findings file with no verdict closes no round, so the accept before it still stands.
test("an unparseable findings file after an accept neither blocks the commit nor reads as a rejection", () => {
  const fx = fixture();
  try {
    appendFileSync(join(fx.dir, ".devcycle/ledger.md"),
      `- [2026-01-01T00:02:00Z] task=1 event=review-verdict outcome=${UNPARSEABLE} ref=.devcycle/findings/1-round-1.md key=1/review-verdict/1/1\n`);
    writeInto(fx.dir, "src/a.txt", "a1\n");
    const { out } = commitTask(fx);
    assert.equal(out.action, "committed", JSON.stringify(out));
  } finally {
    cleanup(fx);
  }
});

// A red gate closes the round its reviewer accepted: whatever fixes the red has had no review yet.
test("a commit is refused unless the task's latest verdict is an open accept: not after a red gate, not with no accept", () => {
  for (const [name, arrange] of [
    ["after a red gate", (fx) => assert.equal(commitTask(fx, { testCmd: "grep -q a0 src/a.txt" }).out.action, "gate-fail")],
    ["with no accept", (fx) => writeInto(fx.dir, ".devcycle/ledger.md",
      readFileSync(join(fx.dir, ".devcycle/ledger.md"), "utf8").replace(/^.*event=review-verdict.*\n/m, ""))],
  ]) {
    const fx = fixture();
    try {
      writeInto(fx.dir, "src/a.txt", "a1\n");
      arrange(fx);
      const before = head(fx);
      const linesBefore = ledgerLines(fx);
      const { status, out } = commitTask(fx);
      assert.equal(status, 2, `${name}: ${JSON.stringify(out)}`);
      assert.match(out.error, /no open accept/, name);
      assert.equal(head(fx), before, `${name}: no commit`);
      assert.deepEqual(ledgerLines(fx), linesBefore, `${name}: nothing appended`);
    } finally {
      cleanup(fx);
    }
  }
});

test("a review loop whose exhausted-unresolved status awaits the user is a user decision before any gate or commit", () => {
  const fx = fixture();
  try {
    appendFileSync(join(fx.dir, ".devcycle/ledger.md"), [
      "- [2026-01-01T00:02:00Z] task=1 event=review-round outcome=round 3 ref=none key=1/review-round/3/1",
      "- [2026-01-01T00:03:00Z] task=1 event=review-verdict outcome=rejected ref=.devcycle/findings/1-round-3.md key=1/review-verdict/3/1",
      "",
    ].join("\n"));
    writeInto(fx.dir, ".devcycle/findings/task-1-review-status.md", "status: exhausted-unresolved rounds: 3/3 residue: 1 carried-to: none\n");
    writeInto(fx.dir, "src/a.txt", "a1\n");
    const before = head(fx);
    // An absolute path: the proof runs in a scratch worktree, where a relative one would land unseen.
    const { status, out } = commitTask(fx, { testCmd: `touch '${join(fx.dir, "gate-ran")}'` });
    assert.equal(status, 0);
    assert.deepEqual([out.action, out.loopId], ["needs-user", "task-1-review"]);
    assert.equal(existsSync(join(fx.dir, "gate-ran")), false, "the gate is not run");
    assert.equal(head(fx), before);
  } finally {
    cleanup(fx);
  }
});

test("a task with nothing to commit returns before any proof runs", () => {
  const fx = fixture();
  try {
    const linesBefore = ledgerLines(fx);
    const { out } = commitTask(fx, { testCmd: `touch '${join(fx.dir, "gate-ran")}'` });
    assert.equal(out.action, "nothing-to-commit");
    assert.equal(existsSync(join(fx.dir, "gate-ran")), false, "the gate is not run");
    assert.deepEqual(ledgerLines(fx), linesBefore);
  } finally {
    cleanup(fx);
  }
});

// Task ids restart every cycle and the status file is keyed by task id alone: one a same-numbered task
// of an earlier cycle left behind stands for no rejection in this cycle's ledger.
test("an exhausted-unresolved status no rejection in this cycle's ledger wrote does not hold up the commit", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, ".devcycle/findings/task-1-review-status.md", "status: exhausted-unresolved rounds: 3/3 residue: 1 carried-to: none\n");
    writeInto(fx.dir, "src/a.txt", "a1\n");
    assert.equal(commitTask(fx).out.action, "committed");
  } finally {
    cleanup(fx);
  }
});

test("the user's decision on an exhausted review loop, after its rejected round 3, lets the task commit", () => {
  const fx = fixture();
  try {
    appendFileSync(join(fx.dir, ".devcycle/ledger.md"), [
      "- [2026-01-01T00:02:00Z] task=1 event=review-round outcome=round 3 ref=none key=1/review-round/3/1",
      "- [2026-01-01T00:03:00Z] task=1 event=review-verdict outcome=rejected ref=.devcycle/findings/1-round-3.md key=1/review-verdict/3/1",
      "- [2026-01-01T00:04:00Z] task=1 event=user-decision outcome=commit as it stands (task-1-review) ref=none",
      "",
    ].join("\n"));
    writeInto(fx.dir, ".devcycle/findings/task-1-review-status.md", "status: exhausted-unresolved rounds: 3/3 residue: 1 carried-to: none\n");
    writeInto(fx.dir, "src/a.txt", "a1\n");
    assert.equal(commitTask(fx).out.action, "committed");
  } finally {
    cleanup(fx);
  }
});

// The status goes before the gate-fail line: a crash between them must never leave a ledger that reads
// as a rejected round with a fix round still to go.
test("a round-3 red gate whose status cannot be written appends no gate-fail line", () => {
  const fx = fixture();
  try {
    acceptRound(fx, 3, 1, 1);
    mkdirSync(join(fx.dir, ".devcycle/findings/task-1-review-status.md/blocker"), { recursive: true });
    writeInto(fx.dir, "src/a.txt", "a1\n");
    const before = head(fx);
    const { status, out } = commitTask(fx, { testCmd: "grep -q a0 src/a.txt" });
    assert.equal(status, 3, JSON.stringify(out));
    assert.equal(head(fx), before, "the red commit is undone before the status is written");
    assert.ok(!ledgerLines(fx).some((l) => l.includes("green gate")), "no gate-fail line without its status");
  } finally {
    cleanup(fx);
  }
});

test("a branch switched under the run stops it before any gate or commit", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    git(fx, "checkout", "-q", "-b", "elsewhere");
    const before = head(fx);
    const linesBefore = ledgerLines(fx).length;
    const { out } = commitTask(fx);
    assert.equal(out.action, "branch-mismatch");
    assert.equal(out.recorded, "feat/topic");
    assert.equal(out.current, "elsewhere");
    assert.deepEqual(out.appended, []);
    assert.equal(head(fx), before);
    assert.equal(ledgerLines(fx).length, linesBefore);
  } finally {
    cleanup(fx);
  }
});

test("a commit a hook refused carries the end of the hook's message as its reason, and commits nothing", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    const parent = head(fx);
    const hook = join(fx.dir, ".git/hooks/pre-commit");
    const refusal = (body) => {
      writeFileSync(hook, `#!/bin/sh\n${body}\nexit 1\n`, { mode: 0o755 });
      const { out } = commitTask(fx);
      assert.equal(out.action, "commit-failed", JSON.stringify(out));
      return out.reason ?? "";
    };
    assert.equal(refusal("echo 'lint: src/a.txt is not formatted' >&2"), "lint: src/a.txt is not formatted");
    const long = refusal("i=0; while [ $i -lt 200 ]; do echo \"noise line $i\" >&2; i=$((i+1)); done; echo 'lint: the verdict' >&2");
    assert.ok(long.length <= 2000 && long.endsWith("lint: the verdict"), `${long.length}: ${long.slice(-80)}`);
    assert.equal(refusal(":"), "git commit ended with exit 1 and nothing on stderr");
    assert.equal(head(fx), parent);
  } finally {
    cleanup(fx);
  }
});

test("usage errors exit 2 and environment errors exit 3, both before anything is written", () => {
  const fx = fixture();
  const outside = makeTempDir("task-commit-outside-");
  try {
    for (const extra of [
      ["--subject", "feat: one\nsecond line"],
      ["--trailers", "not a trailer"],
      ["--trailers", "Devcycle-Task: forged/1"],
      ["--culprit", "not-a-real-culprit"],
      ["--bogus", "x"],
      ["--subset-cmd", "true"],
      ["--culprit"],
    ]) {
      const { status, out } = commitTask(fx, { extra });
      assert.equal(status, 2, extra.join(" "));
      assert.equal(out.ok, false);
      assert.equal(out.action, "usage-error");
    }
    const noTask = spawnSync(process.execPath, [SCRIPT, "--run", RUN, "--task", "9", "--plan", "docs/plan.md",
      "--test-cmd", "true", "--subject", "feat: x"], { cwd: fx.dir, encoding: "utf8", env: env(fx) });
    assert.equal(noTask.status, 2, noTask.stderr);
    const env3 = commitTask(fx, { cwd: outside, launch: true });
    assert.equal(env3.status, 3);
    assert.equal(env3.out.action, "environment-error");
    assert.deepEqual(ledgerLines(fx).length, 2);
  } finally {
    cleanup(fx);
    rmSync(outside, { recursive: true, force: true });
  }
});

// A driven session runs task-commit.mjs with DEVCYCLE_DRIVE_TOKEN set; the pre-flight leaves files
// outside the plan dirty (src/execute/drive-execution.mjs classifyTrackedChanges), so no task may take them.
test("in a driven session the commit still takes only the task's own Files: a dirty file outside the plan stays unstaged", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "outside.txt", "seed\n");
    git(fx, "add", "outside.txt");
    git(fx, "-c", "user.name=devcycle-test", "-c", "user.email=test@devcycle.invalid", "commit", "-qm", "chore: a file no task lists");
    writeInto(fx.dir, "outside.txt", "the user's own edit\n");
    writeInto(fx.dir, "src/a.txt", "a1\n");
    const r = spawnSync(process.execPath, [SCRIPT, "--run", RUN, "--task", "1", "--plan", "docs/plan.md",
      "--test-cmd", "true", "--subject", "feat: land task one"], { cwd: fx.dir, encoding: "utf8", env: { ...env(fx), DEVCYCLE_DRIVE_TOKEN: "a-driven-session" } });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).action, "committed", r.stdout);
    assert.equal(git(fx, "diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"), "src/a.txt");
    assert.equal(git(fx, "diff", "--cached", "--name-only"), "", "something was left staged");
    assert.equal(git(fx, "diff", "--name-only"), "outside.txt", "the file outside the plan did not stay dirty");
  } finally {
    cleanup(fx);
  }
});

test("a brace-list Files path commits every file it expands to, and a re-run finds that commit", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "docs/plan.md", PLAN.replace("- Modify: src/a.txt", "- Modify: `dir/{a,b}.mjs`"));
    writeInto(fx.dir, "dir/a.mjs", "a0\n");
    writeInto(fx.dir, "dir/b.mjs", "b0\n");
    commitAll(fx.dir, "chore: seed the brace-listed paths");
    writeInto(fx.dir, "dir/a.mjs", "a1\n");
    writeInto(fx.dir, "dir/b.mjs", "b1\n");
    const { out } = commitTask(fx);
    assert.equal(out.action, "committed", JSON.stringify(out));
    assert.equal(git(fx, "diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"), "dir/a.mjs\ndir/b.mjs");
    const again = commitTask(fx);
    assert.equal(again.out.action, "already-committed", JSON.stringify(again.out));
    assert.equal(again.out.sha, out.sha);
  } finally {
    cleanup(fx);
  }
});

const decide = (fx, outcome) =>
  appendFileSync(join(fx.dir, ".devcycle/ledger.md"), `- [2026-01-01T00:09:00Z] task=1 event=user-decision outcome=${outcome} ref=none\n`);
const PLAN_GATE = "grep -q a1 src/a.txt && exit 1";
const NARROW = "grep -q a1 src/a.txt";
const QUESTION = "task-1-review: the gate is red on the base too. How do we go on?";
const answer = (fx, cmd, stamp = "2026-01-01T00:08:00Z") =>
  appendFileSync(join(fx.dir, ".devcycle/answers.jsonl"), JSON.stringify({ stamp, toolUseId: "toolu_1", answers: { [QUESTION]: `Narrow the gate: ${cmd}` } }) + "\n");

test("a narrowed gate with no decision naming that exact command runs nothing and says which line it needs", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    answer(fx, NARROW);
    decide(fx, "task-1-review narrow gate: grep -q a1");
    const before = head(fx);
    const linesBefore = ledgerLines(fx);
    const { status, out } = commitTask(fx, { testCmd: PLAN_GATE, extra: ["--narrow-test-cmd", NARROW] });
    assert.equal(status, 2, JSON.stringify(out));
    assert.ok(out.error.includes(`task-1-review narrow gate: ${NARROW}`), out.error);
    assert.equal(head(fx), before);
    assert.deepEqual(ledgerLines(fx), linesBefore);
    assert.ok(!existsSync(join(fx.dir, ".devcycle/evidence/1-gate.txt")), "no gate ran");
  } finally {
    cleanup(fx);
  }
});

test("a narrowing decision older than the task's latest verdict no longer counts", () => {
  const fx = fixture();
  try {
    answer(fx, NARROW);
    decide(fx, `task-1-review narrow gate: ${NARROW}`);
    acceptRound(fx, 2, 1, 1);
    writeInto(fx.dir, "src/a.txt", "a1\n");
    assert.equal(commitTask(fx, { testCmd: PLAN_GATE, extra: ["--narrow-test-cmd", NARROW] }).status, 2);
  } finally {
    cleanup(fx);
  }
});

test("a matching decision line with no recorded answer is a usage error, so a hand-appended line unlocks nothing", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    decide(fx, `task-1-review narrow gate: ${NARROW}`);
    const before = head(fx);
    const { status, out } = commitTask(fx, { testCmd: PLAN_GATE, extra: ["--narrow-test-cmd", NARROW] });
    assert.equal(status, 2, JSON.stringify(out));
    assert.ok(out.error.includes(`answered "Narrow the gate: ${NARROW}"`), out.error);
    assert.ok(out.error.includes(".devcycle/answers.jsonl"), out.error);
    assert.equal(head(fx), before);
    assert.ok(!existsSync(join(fx.dir, ".devcycle/evidence/1-gate.txt")), "no gate ran");
  } finally {
    cleanup(fx);
  }
});

test("a recorded answer older than the task's latest verdict, or naming another command, unlocks nothing", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    answer(fx, NARROW, "2026-01-01T00:00:30Z");
    answer(fx, `${NARROW} src/b.txt`);
    decide(fx, `task-1-review narrow gate: ${NARROW}`);
    assert.equal(commitTask(fx, { testCmd: PLAN_GATE, extra: ["--narrow-test-cmd", NARROW] }).status, 2);
  } finally {
    cleanup(fx);
  }
});

test("a narrowed gate with a recorded answer and the hook's decision line runs in the proof worktree, and the ledger and capture show both gates", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    answer(fx, NARROW);
    decide(fx, decisionOutcome({ task: "1", label: "Narrow the gate", cmd: NARROW }));
    const { status, out } = commitTask(fx, { testCmd: PLAN_GATE, extra: ["--narrow-test-cmd", NARROW], launch: true });
    assert.equal(status, 0);
    assert.equal(out.action, "committed", JSON.stringify(out));
    const lines = ledgerLines(fx);
    assert.match(lines.at(-2), /^- \[[^\]]+\] task=1 event=gate outcome=narrowed \(plan gate: grep -q a1 src\/a\.txt && exit 1\) ref=\.devcycle\/evidence\/1-gate\.txt key=1\/gate\/1\/0$/);
    assert.match(lines.at(-1), / event=committed outcome=green gate passed ref=/);
    const capture = readFileSync(join(fx.dir, ".devcycle/evidence/1-gate.txt"), "utf8");
    assert.ok(capture.startsWith(`# devcycle-cmd: ${NARROW}\n`), capture);
    assert.match(capture, /^# devcycle-proof-narrowed: plan gate=grep -q a1 src\/a\.txt && exit 1$/m);
  } finally {
    cleanup(fx);
  }
});

test("a narrowed command that would break the ledger line, or is no narrowing of the plan gate, is refused before anything runs", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    assert.equal(commitTask(fx, { extra: ["--narrow-test-cmd", "true ref=x"] }).status, 2);
    assert.equal(commitTask(fx, { extra: ["--narrow-test-cmd", "true", "--book-held"] }).status, 2, "narrowing and booking together");
    for (const cmd of ["true", `${NARROW} | true`, `${NARROW} $(x)`]) {
      answer(fx, cmd);
      decide(fx, `task-1-review narrow gate: ${cmd}`);
      const { status, out } = commitTask(fx, { testCmd: PLAN_GATE, extra: ["--narrow-test-cmd", cmd] });
      assert.equal(status, 2, cmd);
      assert.match(out.error, /^task-commit: --narrow-test-cmd the narrowed (segment|command) /, out.error);
    }
    assert.ok(!existsSync(join(fx.dir, ".devcycle/evidence/1-gate.txt")), "no gate ran");
  } finally {
    cleanup(fx);
  }
});

test("a gate exiting 127 on the task commit and on its parent is held, never a rejection, and the accept stands", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    const { status, out } = commitTask(fx, { testCmd: "devcycle-no-such-command-127" });
    assert.equal(status, 0);
    assert.deepEqual([out.action, out.status], ["gate-environmental", 127], JSON.stringify(out));
    assert.match(ledgerLines(fx).at(-1), / event=gate outcome=held \(environmental: red on base, exit 127\) ref=/);
    assert.ok(!ledgerLines(fx).some((l) => l.includes("rejected (green gate:")), "no rejection line");
  } finally {
    cleanup(fx);
  }
});

test("--book-held turns a hold into today's rejection: the round is spent, the ladder climbs, an unreviewed fix cannot commit", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    assert.equal(commitTask(fx, { testCmd: "exit 1" }).out.action, "gate-environmental");
    decide(fx, "the red is the task's own (task-1-review)");
    const { status, out } = commitTask(fx, { testCmd: "exit 1", extra: ["--book-held"], launch: true });
    assert.equal(status, 0);
    assert.equal(out.action, "gate-fail", JSON.stringify(out));
    assert.match(ledgerLines(fx).at(-1),
      /^- \[[^\]]+\] task=1 event=review-verdict outcome=rejected \(green gate: exit 1\) ref=\.devcycle\/evidence\/1-gate\.txt key=1\/review-verdict\/1\/1$/);
    assert.ok(events(fx).includes("gate-fail"));
    assert.equal(verifiedFailures(taskEntries(join(fx.dir, ".devcycle/ledger.md"), "1")), 1);
    assert.equal(commitTask(fx).status, 2, "the fix needs the next round's review");
    assert.equal(commitTask(fx, { testCmd: "exit 1", extra: ["--book-held"] }).status, 2, "a booked hold cannot be booked twice");
  } finally {
    cleanup(fx);
  }
});

test("--book-held after the task committed past its hold is a usage error and appends nothing", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    assert.equal(commitTask(fx, { testCmd: "exit 1" }).out.action, "gate-environmental");
    decide(fx, "the environment is fixed (task-1-review)");
    assert.equal(commitTask(fx).out.action, "committed", "a green first run writes no gate line");
    const ledger = ledgerLines(fx);
    const recorded = rows(fx);
    const { status } = commitTask(fx, { testCmd: "exit 1", extra: ["--book-held"] });
    assert.equal(status, 2);
    assert.deepEqual(ledgerLines(fx), ledger, "no rejection is written after the committed line");
    assert.deepEqual(rows(fx), recorded, "no gate-fail or conformance row is written");
  } finally {
    cleanup(fx);
  }
});

test("--book-held after round 3's accept exhausts the loop, and with no hold it is a usage error", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    assert.equal(commitTask(fx, { extra: ["--book-held"] }).status, 2, "nothing held");
    acceptRound(fx, 3, 1, 1);
    commitTask(fx, { testCmd: "exit 1" });
    const { out } = commitTask(fx, { testCmd: "exit 1", extra: ["--book-held"] });
    assert.deepEqual([out.action, out.loopId], ["needs-user", "task-1-review"]);
    assert.ok(existsSync(join(fx.dir, ".devcycle/findings/task-1-review-status.md")));
  } finally {
    cleanup(fx);
  }
});

const PROOF_PLAN = PLAN.replace("# Plan\n", "# Plan\n\n**Proof paths:** link dist\n");

test("a plan's proof paths reach every proof and the capture names them", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, ".gitignore", ".devcycle/\ndist/\n");
    writeInto(fx.dir, "docs/plan.md", PROOF_PLAN);
    commitAll(fx.dir, "chore: ignore dist, plan proof paths");
    writeInto(fx.dir, "dist/x.js", "built\n");
    writeInto(fx.dir, "src/a.txt", "a1\n");
    const { status, out } = commitTask(fx, { testCmd: "cat dist/x.js" });
    assert.equal(status, 0);
    assert.equal(out.action, "committed", JSON.stringify(out));
    const capture = readFileSync(join(fx.dir, ".devcycle/evidence/1-gate.txt"), "utf8");
    assert.match(capture, /^# devcycle-proof-paths: link dist$/m);
    assert.match(capture, /^# devcycle-proof-limit: dist is linked from the shared checkout: it can hold output built from uncommitted sources$/m);
  } finally {
    cleanup(fx);
  }
});

test("the parent run of a red gate gets the plan's proof paths too, so a red they cure is no hold", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, ".gitignore", ".devcycle/\ndist/\n");
    writeInto(fx.dir, "docs/plan.md", PROOF_PLAN);
    commitAll(fx.dir, "chore: ignore dist, plan proof paths");
    writeInto(fx.dir, "dist/x.js", "built\n");
    writeInto(fx.dir, "src/a.txt", "a1\n");
    const { out } = commitTask(fx, { testCmd: "test -e dist/x.js && grep -q a0 src/a.txt" });
    assert.equal(out.action, "gate-fail", JSON.stringify(out));
    assert.match(ledgerLines(fx).at(-1), /outcome=rejected \(green gate: exit 1\) ref=/);
  } finally {
    cleanup(fx);
  }
});

test("--test-cmd must be the plan's gate for the task, so a gate cannot be swapped for a trivial one without --narrow-test-cmd", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "docs/plan.md", PLAN.replace("# Plan\n", "# Plan\n\n**Verification gate:** `grep -q a1 src/a.txt`\n"));
    commitAll(fx.dir, "chore: a plan with a verification gate");
    writeInto(fx.dir, "src/a.txt", "a1\n");
    const before = head(fx);
    const { status, out } = commitTask(fx, { testCmd: "true" });
    assert.equal(status, 2, JSON.stringify(out));
    assert.match(out.error, /--test-cmd "true" is not task 1's gate "grep -q a1 src\/a\.txt" \(plan-gate\)/);
    assert.equal(head(fx), before, "nothing is committed");
    const same = commitTask(fx, { testCmd: "grep -q a1 src/a.txt" });
    assert.equal(same.out.action, "committed", JSON.stringify(same.out));
  } finally {
    cleanup(fx);
  }
});

test("a malformed proof-paths line is a usage error before anything is committed", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "docs/plan.md", PLAN.replace("# Plan\n", "# Plan\n\n**Proof paths:** move dist\n"));
    commitAll(fx.dir, "chore: a malformed proof-paths line");
    writeInto(fx.dir, "src/a.txt", "a1\n");
    const before = head(fx);
    const { status, out } = commitTask(fx);
    assert.equal(status, 2, JSON.stringify(out));
    assert.match(out.error, /\*\*Proof paths:\*\* entry "move dist" is not/);
    assert.equal(head(fx), before);
  } finally {
    cleanup(fx);
  }
});

const early = (fx, gate) => startEarlyProof({
  root: fx.dir, ledger: join(fx.dir, ".devcycle/ledger.md"), run: RUN, task: "1", files: new Set(["src/a.txt"]), gate, proofPaths: [],
});
const counted = (fx, rest) => `echo run >> '${join(fx.home, "runs")}'; ${rest}`;
const runCount = (fx) => readFileSync(join(fx.home, "runs"), "utf8").trim().split("\n").length;
const gateText = (fx) => readFileSync(join(fx.dir, ".devcycle/evidence/1-gate.txt"), "utf8");

test("an early proof of the committed content is the commit's proof: the gate runs once", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    const gate = counted(fx, "cat src/a.txt");
    const started = early(fx, gate);
    assert.equal(started.started, true, JSON.stringify(started));
    const { out } = commitTask(fx, { testCmd: gate });
    assert.deepEqual([out.action, out.gate, out.proof], ["committed", "pass", "early"], JSON.stringify(out));
    assert.equal(runCount(fx), 1);
    assert.equal(provesGreen(gateText(fx), out.sha), true, "a resume reads it as the real commit's proof");
    assert.match(gateText(fx), new RegExp(`\\n# devcycle-proof-early: sha=${started.sha}\\n`));
    assert.equal(rows(fx).find((r) => r.kind === "commit").proof, "early");
  } finally {
    cancelEarlyProof(fx.dir);
    cleanup(fx);
  }
});

test("the commit row holds the lines the commit changed, renames unpaired, and a commit found again records the same", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "docs/plan.md", PLAN.replace("- Modify: src/a.txt", "- Modify: src/a.txt, src/moved.txt, src/bin.dat"));
    renameSync(join(fx.dir, "src/a.txt"), join(fx.dir, "src/moved.txt"));
    writeFileSync(join(fx.dir, "src/moved.txt"), "a0\nadded\n");
    writeFileSync(join(fx.dir, "src/bin.dat"), Buffer.from([0, 1, 2, 10, 0]));
    const { out } = commitTask(fx);
    assert.equal(out.action, "committed", JSON.stringify(out));
    const row = () => rows(fx).find((r) => r.kind === "commit");
    assert.equal(row().lines, 3, "one line deleted, two added, the binary file counted as none");
    writeFileSync(fx.record, rows(fx).filter((r) => r.kind !== "commit").map((r) => `${JSON.stringify(r)}\n`).join(""));
    assert.equal(commitTask(fx).out.action, "already-committed");
    assert.equal(row().lines, 3);
  } finally {
    cleanup(fx);
  }
});

test("a file changed after the early proof started is proven again, on what was committed", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    assert.equal(early(fx, "cat src/a.txt").started, true);
    writeInto(fx.dir, "src/a.txt", "a2\n");
    const { out } = commitTask(fx, { testCmd: "cat src/a.txt" });
    assert.deepEqual([out.action, out.proof], ["committed", "fresh"], JSON.stringify(out));
    assert.match(gateText(fx), /^# devcycle-cmd: cat src\/a\.txt\na2\n/);
    assert.doesNotMatch(gateText(fx), /devcycle-proof-early/);
    assert.equal(rows(fx).find((r) => r.kind === "commit").proof, "fresh");
  } finally {
    cancelEarlyProof(fx.dir);
    cleanup(fx);
  }
});

test("an early red is the first of the two runs a red gets, and the round is rejected as before", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    const gate = counted(fx, "! grep -q a1 src/a.txt");
    const parent = head(fx);
    assert.equal(early(fx, gate).started, true);
    const { out } = commitTask(fx, { testCmd: gate });
    assert.equal(out.action, "gate-fail", JSON.stringify(out));
    assert.equal(runCount(fx), 3, "the early run, one rerun and the parent's");
    assert.equal(head(fx), parent, "the commit is taken back");
  } finally {
    cancelEarlyProof(fx.dir);
    cleanup(fx);
  }
});

test("a narrowed gate never takes an early proof, even when it equals the plan's gate", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    answer(fx, "true");
    decide(fx, "task-1-review narrow gate: true");
    assert.equal(early(fx, "true").started, true);
    const { out } = commitTask(fx, { testCmd: "true", extra: ["--narrow-test-cmd", "true"] });
    assert.deepEqual([out.action, out.proof], ["committed", "fresh"], JSON.stringify(out));
    assert.match(gateText(fx), /# devcycle-proof-narrowed: plan gate=true/);
  } finally {
    cancelEarlyProof(fx.dir);
    cleanup(fx);
  }
});

// Task 1's early proof runs and task 2, whose file is changed too, waits behind it.
function twoWaiting(fx, gate) {
  writeInto(fx.dir, "src/a.txt", "a1\n");
  writeInto(fx.dir, "src/b.txt", "b1\n");
  assert.equal(early(fx, gate).started, true);
  const second = startEarlyProof({
    root: fx.dir, ledger: join(fx.dir, ".devcycle/ledger.md"), run: RUN, task: "2", files: new Set(["src/b.txt"]), gate, proofPaths: [],
  });
  assert.equal(second.queued, true, JSON.stringify(second));
}
const readEarly = (fx, rel) => (existsSync(join(fx.dir, rel)) ? JSON.parse(readFileSync(join(fx.dir, rel), "utf8")) : null);
const waitingTasks = (fx) => (readEarly(fx, EARLY_QUEUE_FILE)?.entries ?? []).map((e) => e.task);

test("a landed commit leaves the list and starts the next waiting task on the new HEAD", () => {
  const fx = fixture();
  try {
    twoWaiting(fx, "true");
    const { out } = commitTask(fx);
    assert.deepEqual([out.action, out.proof], ["committed", "early"], JSON.stringify(out));
    const run = readEarly(fx, EARLY_RUN_FILE);
    assert.deepEqual([run?.task, run?.parent, waitingTasks(fx)], ["2", out.sha, ["2"]]);
  } finally {
    cancelEarlyProof(fx.dir);
    cleanup(fx);
  }
});

test("a round a red gate rejects leaves the list, and the next waiting task starts", () => {
  const fx = fixture();
  try {
    const gate = "! grep -q a1 src/a.txt";
    twoWaiting(fx, gate);
    const parent = head(fx);
    const { out } = commitTask(fx, { testCmd: gate });
    assert.equal(out.action, "gate-fail", JSON.stringify(out));
    const run = readEarly(fx, EARLY_RUN_FILE);
    assert.deepEqual([run?.task, run?.parent, waitingTasks(fx)], ["2", parent, ["2"]]);
  } finally {
    cancelEarlyProof(fx.dir);
    cleanup(fx);
  }
});

test("a red gate that exhausts the review loop takes the task off the list, and the next waiting task starts", () => {
  const fx = fixture();
  try {
    acceptRound(fx, 3, 1, 1);
    const gate = "! grep -q a1 src/a.txt";
    twoWaiting(fx, gate);
    const parent = head(fx);
    const { out } = commitTask(fx, { testCmd: gate });
    assert.deepEqual([out.action, out.gate], ["needs-user", "fail"], JSON.stringify(out));
    const run = readEarly(fx, EARLY_RUN_FILE);
    assert.deepEqual([run?.task, run?.parent, waitingTasks(fx)], ["2", parent, ["2"]]);
  } finally {
    cancelEarlyProof(fx.dir);
    cleanup(fx);
  }
});

test("a red the base shares starts nothing and keeps the task on the list", () => {
  const fx = fixture();
  try {
    twoWaiting(fx, "exit 1");
    const { out } = commitTask(fx, { testCmd: "exit 1" });
    assert.equal(out.action, "gate-environmental", JSON.stringify(out));
    assert.deepEqual([readEarly(fx, EARLY_RUN_FILE), waitingTasks(fx)], [null, ["1", "2"]]);
  } finally {
    cancelEarlyProof(fx.dir);
    cleanup(fx);
  }
});

test("a narrowed gate ends the run in progress and keeps the other waiting tasks on the list", () => {
  const fx = fixture();
  try {
    // Asked from inside the gate: the cancel after a landed commit ends task 1's run anyway.
    const noRunOnRecord = `test ! -e '${platform.toPosixPath(join(fx.dir, EARLY_RUN_FILE))}'`;
    answer(fx, noRunOnRecord);
    decide(fx, `task-1-review narrow gate: ${noRunOnRecord}`);
    twoWaiting(fx, "true");
    const { out } = commitTask(fx, { testCmd: `${noRunOnRecord} && true`, extra: ["--narrow-test-cmd", noRunOnRecord] });
    assert.deepEqual([out.action, out.proof], ["committed", "fresh"], JSON.stringify(out));
    const run = readEarly(fx, EARLY_RUN_FILE);
    assert.deepEqual([run?.task, run?.parent, waitingTasks(fx)], ["2", out.sha, ["2"]]);
  } finally {
    cancelEarlyProof(fx.dir);
    cleanup(fx);
  }
});

// The commit script's process can neither rewrite nor remove the waiting list, as on a full disk.
function commitWithoutListWrites(fx) {
  const saved = process.env.NODE_OPTIONS;
  writeInto(fx.home, "no-room.mjs", `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const { renameSync, rmSync } = fs;
const refuse = (path) => {
  if (String(path).endsWith("early-gate.queue.json")) throw new Error("no room to write the list");
};
fs.renameSync = (from, to) => { refuse(to); return renameSync(from, to); };
fs.rmSync = (path, options) => { refuse(path); return rmSync(path, options); };
syncBuiltinESMExports();
`);
  process.env.NODE_OPTIONS = [saved, `--import=${pathToFileURL(join(fx.home, "no-room.mjs")).href}`].filter(Boolean).join(" ");
  try {
    return commitTask(fx, { launch: true });
  } finally {
    saved === undefined ? delete process.env.NODE_OPTIONS : (process.env.NODE_OPTIONS = saved);
  }
}

test("a commit that has landed is reported as committed when its task cannot be taken off the list", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    assert.equal(early(fx, "true").started, true);
    const { status, stderr, out } = commitWithoutListWrites(fx);
    assert.deepEqual([status, out.action], [0, "committed"], JSON.stringify(out));
    assert.match(stderr, /no room to write the list/);
  } finally {
    cancelEarlyProof(fx.dir);
    cleanup(fx);
  }
});

test("a commit is proven and recorded when another task's run is on record and the list cannot be written", () => {
  const fx = fixture();
  try {
    writeInto(fx.dir, "src/a.txt", "a1\n");
    writeInto(fx.dir, "src/b.txt", "b1\n");
    const other = startEarlyProof({
      root: fx.dir, ledger: join(fx.dir, ".devcycle/ledger.md"), run: RUN, task: "2", files: new Set(["src/b.txt"]), gate: "true", proofPaths: [],
    });
    assert.equal(other.started, true, JSON.stringify(other));
    assert.equal(early(fx, "true").queued, true);
    const { status, stderr, out } = commitWithoutListWrites(fx);
    assert.deepEqual([status, out.action, out.proof], [0, "committed", "fresh"], JSON.stringify(out) + stderr);
    assert.match(ledgerLines(fx).join("\n"), /task=1 event=committed/);
    assert.equal(provesGreen(gateText(fx), out.sha), true);
    const run = readEarly(fx, EARLY_RUN_FILE);
    assert.deepEqual([run?.task, run?.parent], ["2", out.sha], "the other task's run is ended and started again");
  } finally {
    cancelEarlyProof(fx.dir);
    cleanup(fx);
  }
});

test("a commit row says why its proof was not an early one, and says nothing when it was", () => {
  const flaky = (fx) => `f='${join(fx.home, "once")}'; [ -e "$f" ] || { touch "$f"; exit 1; }`;
  const cases = {
    "not-queued": () => ({}),
    rerun: (fx) => { early(fx, flaky(fx)); return { testCmd: flaky(fx) }; },
    "content-changed": (fx) => { early(fx, "true"); writeInto(fx.dir, "src/a.txt", "a2\n"); return {}; },
    narrowed: (fx) => { early(fx, "true"); answer(fx, "true"); decide(fx, "task-1-review narrow gate: true"); return { extra: ["--narrow-test-cmd", "true"] }; },
    early: (fx) => { early(fx, "true"); return {}; },
  };
  for (const [name, prepare] of Object.entries(cases)) {
    const fx = fixture();
    try {
      writeInto(fx.dir, "src/a.txt", "a1\n");
      const { out } = commitTask(fx, prepare(fx));
      assert.equal(out.action, "committed", JSON.stringify(out));
      const { proof, freshReason } = rows(fx).find((r) => r.kind === "commit");
      assert.deepEqual([proof, freshReason], name === "early" ? ["early", undefined] : ["fresh", name]);
    } finally {
      cancelEarlyProof(fx.dir);
      cleanup(fx);
    }
  }
});
