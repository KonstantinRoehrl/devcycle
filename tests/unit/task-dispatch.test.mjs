import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { makeFakeBin, makeRepo, PLUGIN_DIR, sh, spacedPluginCopy, writeInto } from "./helpers.mjs";
import { CONTINUATION_HEADING, briefPathFor, continuationPathFor, readDispatchFacts } from "../../scripts/task-dispatch.mjs";
import { advisorToken, advisorUnavailable, escalationPlanHash, CAPPED_OUTCOME_RE } from "../../scripts/model-policy.mjs";
import { isNoVerdict, retryCount, taskEntries, unparseableFindings, MISSING_FINDINGS, RESET_CAP, RESET_OUTCOME } from "../../scripts/task-ledger.mjs";
import { FIGURES_FILE } from "../../scripts/reset-rule.mjs";
import { PLANNING_DEFAULT_MODELS } from "../../scripts/pricing.mjs";
import { deathsOf } from "../../scripts/dispatch-health.mjs";
import { gitToplevel, repoSlug } from "../../scripts/run-record.mjs";
import { acquireDriveLock, driveTokenHash, releaseDriveLock } from "../../scripts/drive-lock.mjs";
import { fileURLToPath } from "node:url";
import platform from "../../workflows/lib/platform.js";

const SCRIPT = fileURLToPath(new URL("../../scripts/task-dispatch.mjs", import.meta.url));
const RUN = "0123456789abcdef";
const PREAMBLE = "Plan: `docs/plan.md`\nBranch: `feat/x` (cut from `dev` at `abc1234`)\nProfile: `standard` (evidence tail 20 lines)\n";

function repoWithLedger() {
  const repo = makeRepo();
  mkdirSync(join(repo, ".devcycle"), { recursive: true });
  writeFileSync(join(repo, ".devcycle/ledger.md"), PREAMBLE);
  return repo;
}

// No session id reaches the script, so the depth probe never reads a real transcript, and the user
// lesson stores an implementer brief is filled from are empty.
function childEnv() {
  const env = {
    ...process.env, DEVCYCLE_RUNS_DIR: makeTempDir("task-dispatch-runs-"), CLAUDE_DOCTOR_PROJECTS: makeTempDir("task-dispatch-projects-"),
    DEVCYCLE_LEARNINGS_DIR: makeTempDir("task-dispatch-learnings-"),
  };
  delete env.CLAUDE_CODE_SESSION_ID;
  return env;
}

function dispatch(cwd, args, brief = "# Brief\nDo the task.\n", env = {}) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, input: brief, encoding: "utf8", env: { ...childEnv(), ...env } });
  assert.notEqual(r.stdout, "", `no JSON object on stdout — stderr: ${r.stderr}`);
  return { status: r.status, out: JSON.parse(r.stdout), stderr: r.stderr };
}
const ledgerLines = (repo) => readFileSync(join(repo, ".devcycle/ledger.md"), "utf8").split("\n").filter((l) => l.startsWith("- ["));
// A fresh implementer brief as dispatch writes it: what the test expected before, then the continuation line.
const continued = (text, briefRel) => `${text}\nContinuation file: ${continuationPathFor(briefRel)}\n`;

test("an implementer dispatch writes the brief, its start time and the dispatched line at retry 0", () => {
  const repo = repoWithLedger();
  const r = dispatch(repo, ["--run", RUN, "--task", "5", "--role", "implementer"], "# Brief for task 5\n");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.out, {
    ok: true, appended: ["5/dispatched/0/0"], action: "dispatch", task: "5", role: "implementer", round: 0, retry: 0,
    briefPath: ".devcycle/briefs/5-implementer.md", lessons: null, depthBand: "unknown", depthReset: { action: "unknown", rule: "unknown" },
    model: null, dispatchModel: null, effort: "inherit", rung: 1, modelOutcome: "model session (ceiling: unknown unranked)",
  });
  assert.equal(readFileSync(join(repo, ".devcycle/briefs/5-implementer.md"), "utf8"), continued("# Brief for task 5\n", ".devcycle/briefs/5-implementer.md"));
  const { startedAt } = JSON.parse(readFileSync(join(repo, ".devcycle/dispatch/5-implementer-0-0.json"), "utf8"));
  assert.match(startedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  const [line] = ledgerLines(repo);
  assert.equal(line, `- [${line.slice(3, 23)}] task=5 event=dispatched outcome=model session (ceiling: unknown unranked) ref=.devcycle/briefs/5-implementer.md key=5/dispatched/0/0`);
});

test("a second implementer dispatch of the same task is the next retry, and a fix pass names its round", () => {
  const repo = repoWithLedger();
  dispatch(repo, ["--run", RUN, "--task", "5", "--role", "implementer"]);
  const fix = dispatch(repo, ["--run", RUN, "--task", "5", "--role", "implementer", "--round", "1"]);
  assert.equal(fix.out.retry, 1);
  assert.equal(fix.out.briefPath, ".devcycle/briefs/5-implementer-round-1.md");
  assert.match(ledgerLines(repo)[1], / outcome=model session \(ceiling: unknown unranked\) ref=\.devcycle\/briefs\/5-implementer-round-1\.md key=5\/dispatched\/1\/1$/);
});

test("a reviewer dispatch appends review-round for its round; a re-dispatch of that round is its next retry", () => {
  const repo = repoWithLedger();
  const first = dispatch(repo, ["--run", RUN, "--task", "5", "--role", "reviewer", "--round", "1"]);
  const again = dispatch(repo, ["--run", RUN, "--task", "5", "--role", "reviewer", "--round", "1"]);
  assert.deepEqual([first.out.appended, again.out.appended], [["5/review-round/1/0"], ["5/review-round/1/1"]]);
  assert.match(ledgerLines(repo)[0], / task=5 event=review-round outcome=model session \(ceiling: unknown unranked\) ref=\.devcycle\/briefs\/5-reviewer-round-1\.md key=5\/review-round\/1\/0$/);
});

// A verdict closes its round — the reviewer's, or the green gate's after an accept — so a findings
// file at a closed round's path is spent, and the round cap counts every closed round.
test("a reviewer dispatch takes the task's open round, else the one after its last verdict; any other round is refused", () => {
  const repo = repoWithLedger();
  const verdictLine = (round, retry, outcome) =>
    `- [2026-10-08T10:00:00Z] task=5 event=review-verdict outcome=${outcome} ref=none key=5/review-verdict/${round}/${retry}\n`;
  const reviewer = (round) => dispatch(repo, ["--run", RUN, "--task", "5", "--role", "reviewer", "--round", String(round)]);
  const refused = (round, expected) => {
    const r = reviewer(round);
    assert.equal(r.status, 2, `round ${round}: ${JSON.stringify(r.out)}`);
    assert.match(r.out.error, new RegExp(`task 5's next review is round ${expected}, not ${round}`));
  };
  refused(2, 1);
  assert.equal(reviewer(1).status, 0);
  appendFileSync(join(repo, ".devcycle/ledger.md"), verdictLine(1, 0, "accepted"));
  appendFileSync(join(repo, ".devcycle/ledger.md"), verdictLine(1, 1, "rejected (green gate: exit 1)"));
  refused(1, 2);
  refused(3, 2);
  assert.equal(reviewer(2).status, 0);
  appendFileSync(join(repo, ".devcycle/ledger.md"), verdictLine(2, 2, "rejected (missing findings file)"));
  assert.equal(reviewer(2).status, 0, "a round whose findings file went missing stays open");
  assert.equal(ledgerLines(repo).filter((l) => l.includes("event=review-round")).length, 3);
});

test("a reviewer dispatch moves a findings file already at its round's path aside, so the verdict read back is its own", () => {
  const repo = repoWithLedger();
  mkdirSync(join(repo, ".devcycle/findings"), { recursive: true });
  writeFileSync(join(repo, ".devcycle/findings/5-round-1.md"), "Verdict: accept\n");
  const r = dispatch(repo, ["--run", RUN, "--task", "5", "--role", "reviewer", "--round", "1"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(existsSync(join(repo, ".devcycle/findings/5-round-1.md")), false);
  assert.equal(readFileSync(join(repo, ".devcycle/findings/5-round-1.stale-0.md"), "utf8"), "Verdict: accept\n");
});

test("a run that died before reaching the ledger is re-run at the same retry and leaves one line", () => {
  const repo = repoWithLedger();
  mkdirSync(join(repo, ".devcycle/briefs"), { recursive: true });
  writeFileSync(join(repo, ".devcycle/briefs/5-implementer.md"), "# half-written\n");
  const r = dispatch(repo, ["--run", RUN, "--task", "5", "--role", "implementer"], "# Brief\n");
  assert.equal(r.out.retry, 0);
  assert.equal(ledgerLines(repo).length, 1);
  assert.equal(readFileSync(join(repo, ".devcycle/briefs/5-implementer.md"), "utf8"), continued("# Brief\n", ".devcycle/briefs/5-implementer.md"));
});

test("usage errors exit 2 with one JSON object and write nothing", () => {
  const repo = repoWithLedger();
  for (const [args, brief, message] of [
    [["--run", RUN, "--task", "5", "--role", "reviewer"], "# b\n", /--round is required for a reviewer dispatch/],
    [["--run", RUN, "--task", "5", "--role", "reviewer", "--round", "0"], "# b\n", /--round requires a positive whole number/],
    [["--run", RUN, "--task", "5", "--role", "tester"], "# b\n", /--role must be implementer or reviewer/],
    [["--run", "nope", "--task", "5", "--role", "implementer"], "# b\n", /--run must be a 16-hex run id/],
    [["--task", "5", "--role", "implementer"], "# b\n", /--run is required/],
    [["--run", RUN, "--task", "5", "--role", "implementer", "--bogus"], "# b\n", /unrecognised flag --bogus/],
    [["--run", RUN, "--task", "5", "--role", "implementer"], "  \n", /brief text on stdin is empty/],
  ]) {
    const r = dispatch(repo, args, brief);
    assert.equal(r.status, 2, `${args.join(" ")}: ${JSON.stringify(r.out)}`);
    assert.equal(r.out.ok, false);
    assert.equal(r.out.action, "usage-error");
    assert.match(r.out.error, message);
  }
  assert.equal(ledgerLines(repo).length, 0);
});

test("environment errors exit 3: outside a git repo, and with no ledger yet", () => {
  const outside = dispatch(makeTempDir("task-dispatch-norepo-"), ["--run", RUN, "--task", "5", "--role", "implementer"]);
  assert.equal(outside.status, 3);
  assert.equal(outside.out.action, "environment-error");
  assert.match(outside.out.error, /not a git repository/);
  const noLedger = dispatch(makeRepo(), ["--run", RUN, "--task", "5", "--role", "implementer"]);
  assert.equal(noLedger.status, 3);
  assert.match(noLedger.out.error, /no ledger at .*preamble/);
});

test("several tasks dispatched in parallel on one ledger each leave their line", async () => {
  const repo = repoWithLedger();
  const env = childEnv();
  await Promise.all(["1", "2", "3", "4", "5", "6"].map((task) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, "--run", RUN, "--task", task, "--role", "implementer"], { cwd: repo, env });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`task ${task} exited ${code}`))));
    child.stdin.end(`# Brief for task ${task}\n`);
  })));
  assert.deepEqual(ledgerLines(repo).map((l) => l.match(/ key=(\S+)$/)[1]).sort(),
    ["1", "2", "3", "4", "5", "6"].map((t) => `${t}/dispatched/0/0`));
});

const GATED_PLAN = ["# P", "", "**Verification gate:** `npm run gate`", "",
  "### Task 5: T", "**Files:**", "- Modify: src/a.mjs", "**Evidence:** red-green", "**Quality constraints:** none", "",
  "## Dispatch Map", "", "- Wave 1: Task 5", ""].join("\n");

function gatedRepo() {
  const repo = repoWithLedger();
  mkdirSync(join(repo, "docs"), { recursive: true });
  writeFileSync(join(repo, "docs/plan.md"), GATED_PLAN);
  return repo;
}
const briefAt = (repo, rel) => readFileSync(join(repo, rel), "utf8");
// A gated implementer brief's tail with no --capture-cmd: the gate and the before/after rule's owner.
const gateLine = (cmd) =>
  `**Gate command:** \`${cmd}\` — capture both the before and the after with it; if a sibling's uncommitted red forces a narrower after, ` +
  `keep the before on this command and declare the narrowing with a \`- Narrowing:\` line (references/evidence.md § File-backed evidence owns the before/after rule).\n`;

test("an implementer brief ends with the task's resolved gate command", () => {
  const repo = gatedRepo();
  const r = dispatch(repo, ["--run", RUN, "--task", "5", "--role", "implementer"], "# Brief for task 5\n");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(briefAt(repo, ".devcycle/briefs/5-implementer.md"), continued(`# Brief for task 5\n\n**Lessons:** none\n\n${gateLine("npm run gate")}`, ".devcycle/briefs/5-implementer.md"));
});

test("a fix-pass brief carries the gate line too; a reviewer brief and an ungated task get none", () => {
  const repo = gatedRepo();
  dispatch(repo, ["--run", RUN, "--task", "5", "--role", "implementer", "--round", "1"], "# Fix pass");
  assert.equal(briefAt(repo, ".devcycle/briefs/5-implementer-round-1.md"), continued(`# Fix pass\n\n**Lessons:** none\n\n${gateLine("npm run gate")}`, ".devcycle/briefs/5-implementer-round-1.md"));
  dispatch(repo, ["--run", RUN, "--task", "5", "--role", "reviewer", "--round", "1"], "# Review brief\n");
  assert.equal(briefAt(repo, ".devcycle/briefs/5-reviewer-round-1.md"), "# Review brief\n");
  const plain = repoWithLedger();
  dispatch(plain, ["--run", RUN, "--task", "5", "--role", "implementer"], "# Brief for task 5\n");
  assert.equal(briefAt(plain, ".devcycle/briefs/5-implementer.md"), continued("# Brief for task 5\n", ".devcycle/briefs/5-implementer.md"));
});

const LESSON_HEADER = "**Lessons:** (pull a full record with a line's --lesson hint only if you are about to work in the area it names; a concern line carries none and is self-contained)";
const GUARD = '- Guard the thing [novel:guard-thing] → node "${CLAUDE_PLUGIN_ROOT}/scripts/dream.mjs" --lesson novel:guard-thing';

// A gated repo whose execution lesson names the task's file, src/a.mjs.
function lessonRepo() {
  const repo = gatedRepo();
  mkdirSync(join(repo, "docs/devcycle/promotions"), { recursive: true });
  writeFileSync(join(repo, "docs/devcycle/lessons.md"), "# Lessons\n\n## execution\n- Guard the thing [novel:guard-thing]\n");
  writeFileSync(join(repo, "docs/devcycle/promotions/2026-08-16-guard-thing.md"),
    "# Guard the thing\n- affected-files: src/*.mjs\n- culprit-id: novel:guard-thing\n");
  return repo;
}

test("an implementer brief's **Lessons:** line is filled in place with the lessons its task's files match", () => {
  const repo = lessonRepo();
  const r = dispatch(repo, ["--run", RUN, "--task", "5", "--role", "implementer"], "# Brief for task 5\n**Lessons:**\n\n- [ ] Step 1\n");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.out.lessons, 1);
  assert.equal(briefAt(repo, ".devcycle/briefs/5-implementer.md"),
    continued(`# Brief for task 5\n${LESSON_HEADER}\n${GUARD}\n\n- [ ] Step 1\n\n${gateLine("npm run gate")}`, ".devcycle/briefs/5-implementer.md"));
});

test("a filled **Lessons:** line with nothing matched reads none; with no plan to read the brief is left as composed", () => {
  const repo = gatedRepo();
  const r = dispatch(repo, ["--run", RUN, "--task", "5", "--role", "implementer"], "# Brief for task 5\n**Lessons:**\n- [ ] Step 1\n");
  assert.equal(r.out.lessons, 0);
  assert.equal(briefAt(repo, ".devcycle/briefs/5-implementer.md"), continued(`# Brief for task 5\n**Lessons:** none\n- [ ] Step 1\n\n${gateLine("npm run gate")}`, ".devcycle/briefs/5-implementer.md"));
  const plain = repoWithLedger();
  const unplanned = dispatch(plain, ["--run", RUN, "--task", "5", "--role", "implementer"], "# Brief for task 5\n**Lessons:**\n");
  assert.equal(unplanned.out.lessons, null);
  assert.equal(briefAt(plain, ".devcycle/briefs/5-implementer.md"), continued("# Brief for task 5\n**Lessons:**\n", ".devcycle/briefs/5-implementer.md"));
});

test("an ungated plan task's brief gets its lessons block last; a reviewer brief is never filled", () => {
  const repo = lessonRepo();
  writeFileSync(join(repo, "docs/plan.md"), GATED_PLAN.replace("**Verification gate:** `npm run gate`\n", ""));
  dispatch(repo, ["--run", RUN, "--task", "5", "--role", "implementer"], "# Brief for task 5\n");
  assert.equal(briefAt(repo, ".devcycle/briefs/5-implementer.md"), continued(`# Brief for task 5\n\n${LESSON_HEADER}\n${GUARD}\n`, ".devcycle/briefs/5-implementer.md"));
  const reviewer = dispatch(repo, ["--run", RUN, "--task", "5", "--role", "reviewer", "--round", "1"], "# Review brief\n**Lessons:**\n");
  assert.equal("lessons" in reviewer.out, false);
  assert.equal(briefAt(repo, ".devcycle/briefs/5-reviewer-round-1.md"), "# Review brief\n**Lessons:**\n");
});

test("the dispatch record names the dispatching session, and null where none is set", () => {
  const repo = repoWithLedger();
  const env = { ...childEnv(), CLAUDE_CODE_SESSION_ID: "sess-dispatch-1" };
  const r = spawnSync(process.execPath, [SCRIPT, "--run", RUN, "--task", "5", "--role", "implementer"], { cwd: repo, input: "brief\n", encoding: "utf8", env });
  assert.equal(r.status, 0, r.stderr);
  const record = JSON.parse(readFileSync(join(repo, ".devcycle/dispatch/5-implementer-0-0.json"), "utf8"));
  assert.equal(record.sessionId, "sess-dispatch-1");
  dispatch(repo, ["--run", RUN, "--task", "6", "--role", "implementer"], "brief\n");
  assert.equal(JSON.parse(readFileSync(join(repo, ".devcycle/dispatch/6-implementer-0-0.json"), "utf8")).sessionId, null);
});

test("--capture-cmd ends the brief with the capture command and a ready-made Narrowing line", () => {
  const repo = gatedRepo();
  const out = dispatch(repo, ["--run", RUN, "--task", "5", "--role", "implementer", "--capture-cmd", "node --test tests/unit/a.test.mjs"], "brief\n").out;
  const brief = readFileSync(join(repo, out.briefPath), "utf8");
  assert.match(brief, /\*\*Gate command:\*\* `[^`]+`\n\*\*Capture command:\*\* `node --test tests\/unit\/a\.test\.mjs` — pass it as `capture-evidence\.mjs --cmd` for both the before and the after capture \(references\/evidence\.md § File-backed evidence owns the before\/after rule\), and copy this line into your report:\n/);
  assert.match(brief, /\n- Narrowing: node --test tests\/unit\/a\.test\.mjs — concurrent wave: siblings' uncommitted edits share the checkout; the whole gate runs at commit in an isolated worktree\n\nContinuation file: \.devcycle\/briefs\/5-implementer-continuation\.md\n$/);
});

test("--capture-cmd is an implementer's only", () => {
  const repo = repoWithLedger();
  const r = spawnSync(process.execPath, [SCRIPT, "--run", RUN, "--task", "5", "--role", "reviewer", "--round", "1", "--capture-cmd", "x"],
    { cwd: repo, input: "brief\n", encoding: "utf8", env: childEnv() });
  assert.equal(r.status, 2);
  assert.match(JSON.parse(r.stdout).error, /implementer dispatch only/);
});

test("--capture-cmd rejects a blank or multi-line command", () => {
  const repo = repoWithLedger();
  for (const cmd of ["  ", "node --test a.test.mjs\nrm -rf x"]) {
    const r = spawnSync(process.execPath, [SCRIPT, "--run", RUN, "--task", "5", "--role", "implementer", "--capture-cmd", cmd],
      { cwd: repo, input: "brief\n", encoding: "utf8", env: childEnv() });
    assert.equal(r.status, 2, JSON.stringify(cmd));
    assert.match(JSON.parse(r.stdout).error, /takes one line/);
  }
});

test("a gated implementer brief states the before/after rule by citing evidence.md", () => {
  const repo = gatedRepo();
  const r = dispatch(repo, ["--run", RUN, "--task", "5", "--role", "implementer"], "# Brief for task 5\n");
  assert.equal(r.status, 0, r.stderr);
  const brief = briefAt(repo, ".devcycle/briefs/5-implementer.md");
  assert.match(brief, /\*\*Gate command:\*\* `npm run gate` — capture both the before and the after with it;/);
  assert.match(brief, /references\/evidence\.md § File-backed evidence owns the before\/after rule/);
});

test("a convention task's brief tail runs the gate unnarrowed; a red-green or green-green one keeps the narrowing route", () => {
  for (const [evidence, narrowable] of [
    ["convention (`npm run gate`)", false],
    ["green-green (behavior-preserving)", true],
    ["red-green", true],
  ]) {
    const repo = gatedRepo();
    writeFileSync(join(repo, "docs/plan.md"), GATED_PLAN.replace("**Evidence:** red-green", `**Evidence:** ${evidence}`));
    const r = dispatch(repo, ["--run", RUN, "--task", "5", "--role", "implementer"], "# Brief for task 5\n");
    assert.equal(r.status, 0, r.stderr);
    const tail = briefAt(repo, ".devcycle/briefs/5-implementer.md").split("**Gate command:**")[1];
    assert.match(tail, /^ `npm run gate` — /, evidence);
    assert.match(tail, /references\/evidence\.md § File-backed evidence owns the before\/after rule/, evidence);
    assert.equal(/Narrowing/.test(tail), narrowable, evidence);
    if (!narrowable) assert.match(tail, /byte for byte/, evidence);
  }
});

test("--help answers with stdin left open", async () => {
  const child = spawn(process.execPath, [SCRIPT, "--help"], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (chunk) => (out += chunk));
  const code = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error("task-dispatch --help waited on stdin")); }, 5000);
    child.on("exit", (status) => { clearTimeout(timer); resolve(status); });
  });
  assert.equal(code, 0);
  assert.equal(JSON.parse(out).action, "usage");
});

test("briefPathFor is the path dispatch writes", () => {
  assert.equal(briefPathFor("5", "implementer", 0), ".devcycle/briefs/5-implementer.md");
  assert.equal(briefPathFor("5", "reviewer", 2), ".devcycle/briefs/5-reviewer-round-2.md");
});

// #412: a cycle whose state file gives its waves to the driver dispatches only from a session that
// driver started. The lock's holder is this test process, alive for the whole test.
const TOKEN = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";
const AUTO_ROW = "- drive: auto model=claude-haiku-4-5 opted=2026-11-06T09:00:00Z via=knob";
const MANUAL_ROW = "- drive: manual chosen=2026-11-06T09:00:00Z via=answer";
const knobs = (mode) => `- knobs: profile=standard executionMode=${mode} driveWatch=end`;
function repoWithState(rows, stage = "execution") {
  const repo = repoWithLedger();
  const stageRow = stage === null ? [] : [`- stage: ${stage}`];
  writeFileSync(join(repo, ".devcycle/state.md"), ["# devcycle state", ...stageRow, `- run: ${RUN}`, ...rows].join("\n") + "\n");
  return repo;
}
function withDriveLock(repo, fn, statePath = join(repo, ".devcycle/state.md")) {
  const { lock } = acquireDriveLock(repo, { statePath, logPath: join(repo, ".devcycle/drive.log"), tokenHash: driveTokenHash(TOKEN) });
  try {
    return fn();
  } finally {
    releaseDriveLock(repo, lock);
  }
}
const implementer = ["--run", RUN, "--task", "5", "--role", "implementer"];

test("a dispatch of waves the driver owns is refused at execution, or with no real stage, writing nothing, unless this session holds the live driver's token", () => {
  for (const rows of [[AUTO_ROW, knobs("ask")], [knobs("unattended")]]) {
    const refusals = [
      ["no lock", repoWithState(rows), (repo, fn) => fn(), { DEVCYCLE_DRIVE_TOKEN: TOKEN }],
      ["a lock on another state file", repoWithState(rows), (repo, fn) => withDriveLock(repo, fn, join(repo, ".devcycle/other.md")), { DEVCYCLE_DRIVE_TOKEN: TOKEN }],
      ["a wrong token", repoWithState(rows), withDriveLock, { DEVCYCLE_DRIVE_TOKEN: "not-the-token" }],
      ["no token", repoWithState(rows), withDriveLock, { DEVCYCLE_DRIVE_TOKEN: "" }],
      ["no stage row", repoWithState(rows, null), (repo, fn) => fn(), {}],
      ["a stage outside the enum", repoWithState(rows, "reviewing"), (repo, fn) => fn(), {}],
    ];
    for (const [why, repo, locked, env] of refusals) {
      const r = locked(repo, () => dispatch(repo, implementer, undefined, env));
      assert.equal(r.status, 2, `${rows.join(" ")}, ${why}: ${r.stderr}`);
      assert.equal(r.out.action, "usage-error");
      assert.match(r.out.error, /waves run under the driver.*\/devcycle:continue.*Walk the waves manually/);
      assert.equal(ledgerLines(repo).length, 0, `${why}: a ledger line was written`);
      assert.equal(existsSync(join(repo, ".devcycle/briefs")), false, `${why}: a brief was written`);
      assert.equal(existsSync(join(repo, ".devcycle/dispatch")), false, `${why}: a dispatch record was written`);
    }
  }
});

test("a dispatch goes through on a manual row, the driver's own session, a walked knob, a stage after execution or no state file", () => {
  const passes = [
    ["a manual row under the unattended knob", repoWithState([MANUAL_ROW, knobs("unattended")]), (repo, fn) => fn(), {}],
    ["the live driver's token", repoWithState([AUTO_ROW, knobs("unattended")]), withDriveLock, { DEVCYCLE_DRIVE_TOKEN: TOKEN }],
    ["no row under manual", repoWithState([knobs("manual")]), (repo, fn) => fn(), {}],
    ["no row under ask", repoWithState([knobs("ask")]), (repo, fn) => fn(), {}],
    ["no knobs line", repoWithState([]), (repo, fn) => fn(), {}],
    ["an auto row at branch-review, no token", repoWithState([AUTO_ROW, knobs("unattended")], "branch-review"), (repo, fn) => fn(), {}],
    ["an auto row at on-device, no token", repoWithState([AUTO_ROW, knobs("unattended")], "on-device"), (repo, fn) => fn(), {}],
    ["no row under the unattended knob at finish", repoWithState([knobs("unattended")], "finish"), (repo, fn) => fn(), {}],
    ["no state file", repoWithLedger(), (repo, fn) => fn(), {}],
  ];
  for (const [why, repo, locked, env] of passes) {
    const r = locked(repo, () => dispatch(repo, implementer, undefined, env));
    assert.equal(r.status, 0, `${why}: ${r.stderr}`);
    assert.deepEqual(r.out.appended, ["5/dispatched/0/0"], why);
  }
});

test("--reattempt re-sends the saved implementer brief at the next retry, with no second lessons block or gate tail", () => {
  const repo = gatedRepo();
  dispatch(repo, ["--run", RUN, "--task", "5", "--role", "implementer"], "# Brief for task 5\n");
  const saved = briefAt(repo, ".devcycle/briefs/5-implementer.md");
  const r = dispatch(repo, ["--run", RUN, "--task", "5", "--role", "implementer", "--reattempt"], "");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([r.out.round, r.out.retry, r.out.briefPath, r.out.appended], [0, 1, ".devcycle/briefs/5-implementer.md", ["5/dispatched/0/1"]]);
  assert.equal(briefAt(repo, ".devcycle/briefs/5-implementer.md"), saved);
  assert.equal(existsSync(join(repo, ".devcycle/dispatch/5-implementer-0-1.json")), true);
  assert.match(ledgerLines(repo)[1], / task=5 event=dispatched outcome=model session \(ceiling: unknown unranked\) ref=\.devcycle\/briefs\/5-implementer\.md key=5\/dispatched\/0\/1$/);
});

test("--reattempt takes the latest implementer dispatch's round, so a fix pass is re-sent as itself", () => {
  const repo = repoWithLedger();
  dispatch(repo, ["--run", RUN, "--task", "5", "--role", "implementer"]);
  dispatch(repo, ["--run", RUN, "--task", "5", "--role", "implementer", "--round", "1"], "# Fix pass\n");
  const r = dispatch(repo, ["--run", RUN, "--task", "5", "--role", "implementer", "--reattempt"], "");
  assert.deepEqual([r.out.round, r.out.retry, r.out.briefPath], [1, 2, ".devcycle/briefs/5-implementer-round-1.md"]);
  assert.equal(briefAt(repo, ".devcycle/briefs/5-implementer-round-1.md"), continued("# Fix pass\n", ".devcycle/briefs/5-implementer-round-1.md"));
});

test("--reattempt re-sends a reviewer at its open round", () => {
  const repo = repoWithLedger();
  dispatch(repo, ["--run", RUN, "--task", "5", "--role", "reviewer", "--round", "1"], "# Review brief\n");
  const r = dispatch(repo, ["--run", RUN, "--task", "5", "--role", "reviewer", "--reattempt"], "");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([r.out.round, r.out.retry, r.out.appended], [1, 1, ["5/review-round/1/1"]]);
  assert.equal(briefAt(repo, ".devcycle/briefs/5-reviewer-round-1.md"), "# Review brief\n");
});

test("--reattempt re-sends a reviewer at the open round after an earlier round's verdict, not at round 1", () => {
  const repo = repoWithLedger();
  dispatch(repo, ["--run", RUN, "--task", "5", "--role", "reviewer", "--round", "1"], "# Round 1 brief\n");
  appendFileSync(join(repo, ".devcycle/ledger.md"), "- [2026-11-24T10:00:00Z] task=5 event=review-verdict outcome=rejected (1 blocking) ref=none key=5/review-verdict/1/0\n");
  dispatch(repo, ["--run", RUN, "--task", "5", "--role", "reviewer", "--round", "2"], "# Round 2 brief\n");
  const r = dispatch(repo, ["--run", RUN, "--task", "5", "--role", "reviewer", "--reattempt"], "");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([r.out.round, r.out.retry, r.out.appended, r.out.briefPath], [2, 2, ["5/review-round/2/2"], ".devcycle/briefs/5-reviewer-round-2.md"]);
  assert.equal(briefAt(repo, ".devcycle/briefs/5-reviewer-round-2.md"), "# Round 2 brief\n");
});

test("--reattempt with nothing to re-attempt, or with --round or --capture-cmd, is a usage error that writes nothing", () => {
  const repo = repoWithLedger();
  for (const [args, message] of [
    [["--role", "implementer", "--reattempt"], /task 5 has no implementer dispatch to re-attempt/],
    [["--role", "reviewer", "--reattempt"], /no saved brief at \.devcycle\/briefs\/5-reviewer-round-1\.md to re-attempt/],
    [["--role", "reviewer", "--reattempt", "--round", "1"], /--reattempt reads the round and the brief from the earlier dispatch: drop --round and --capture-cmd/],
    [["--role", "implementer", "--reattempt", "--capture-cmd", "node --test x"], /drop --round and --capture-cmd/],
  ]) {
    const r = dispatch(repo, ["--run", RUN, "--task", "5", ...args], "");
    assert.equal(r.status, 2, JSON.stringify(r.out));
    assert.match(r.out.error, message);
  }
  assert.deepEqual(ledgerLines(repo), []);
});

test("an extra attempt line moves neither the prefix retry caps, the no-verdict cap nor either role's death cap", () => {
  const repo = repoWithLedger();
  const ledger = join(repo, ".devcycle/ledger.md");
  dispatch(repo, ["--run", RUN, "--task", "5", "--role", "implementer"]);
  dispatch(repo, ["--run", RUN, "--task", "5", "--role", "reviewer", "--round", "1"]);
  appendFileSync(ledger, "- [2026-11-24T10:00:00Z] task=5 event=report-received outcome=rejected (missing report file) ref=.devcycle/reports/5.md key=5/report-received/0/0\n");
  appendFileSync(ledger, "- [2026-11-24T10:01:00Z] task=5 event=dispatch-ended outcome=without output (implementer) ref=.devcycle/dispatch/5-implementer-0-0.json key=5/dispatch-ended/0/0\n");
  appendFileSync(ledger, `- [2026-11-24T10:02:00Z] task=5 event=review-verdict outcome=${MISSING_FINDINGS} ref=none key=5/review-verdict/1/0\n`);
  appendFileSync(ledger, `- [2026-11-24T10:03:00Z] task=5 event=review-verdict outcome=${unparseableFindings("no verdict line")} ref=none key=5/review-verdict/1/1\n`);
  appendFileSync(ledger, "- [2026-11-24T10:04:00Z] task=5 event=dispatch-ended outcome=without output (reviewer) ref=.devcycle/dispatch/5-reviewer-1-0.json key=5/dispatch-ended/1/1\n");
  const caps = () => [
    retryCount(ledger, "5", "rejected (missing report file)"),
    retryCount(ledger, "5", "rejected (intake bounce)"),
    retryCount(ledger, "5", isNoVerdict),
    deathsOf(taskEntries(ledger, "5"), "implementer"),
    deathsOf(taskEntries(ledger, "5"), "reviewer"),
  ];
  const before = caps();
  for (const role of ["implementer", "reviewer"])
    assert.equal(dispatch(repo, ["--run", RUN, "--task", "5", "--role", role, "--reattempt"], "").status, 0, role);
  assert.deepEqual(caps(), before);
  assert.deepEqual(before, [1, 0, 2, 1, 1]);
});

const OPUS = "claude-opus-5-5";
const SONNET = "claude-sonnet-5-5";
const HAIKU = "claude-haiku-5-5";
// A plan whose task 5 lists `files` and declares `deps`, named by the ledger's preamble.
function routedRepo({ files = ["src/a.mjs"], deps = "none (completely independent)", state = null } = {}) {
  const repo = repoWithLedger();
  writeInto(repo, "docs/plan.md", ["# P", "", "**Verification gate:** `npm test`", "", "### Task 5: T", "**Files:**",
    ...files.map((path) => `- Modify: ${path}`), `**Dependencies:** ${deps}`, "**Evidence:** red-green", "",
    "## Dispatch Map", "", "- Wave 1: Task 5", ""].join("\n"));
  if (state) writeInto(repo, ".devcycle/state.md", state);
  return repo;
}
const outcomeOf = (line) => line.match(/ outcome=(.*) ref=/)[1];
const reviewer = ["--run", RUN, "--task", "5", "--role", "reviewer", "--round", "1"];

// A `claude` on PATH that reports the given version, so a test decides whether per-dispatch effort reaches a subagent.
const claudeAt = (version) => ({
  PATH: `${makeFakeBin("claude", `console.log(${JSON.stringify(`${version} (Claude Code)`)});\n`)}${delimiter}${process.env.PATH}`,
  CLAUDE_EFFORT: "high", CLAUDE_CODE_EFFORT_LEVEL: "",
});
const verdictLine = (repo, outcome, round, retry) => appendFileSync(join(repo, ".devcycle/ledger.md"),
  `- [2026-12-05T10:00:0${retry}Z] task=5 event=review-verdict outcome=${outcome} ref=.devcycle/findings/5-round-${round}.md key=5/review-verdict/${round}/${retry}\n`);
const routingOf = (repo, role, round, retry) => readDispatchFacts(repo, { task: "5", role, round, retry });

test("an implementer climbs one rung per verified failure, and records the facts it was routed on", () => {
  const repo = routedRepo({ files: ["src/a.mjs", "src/b.mjs"], deps: "Task 2 (consumes its X interface)" });
  const env = claudeAt("2.1.336");
  const first = dispatch(repo, [...implementer, "--orchestrator", OPUS], undefined, env);
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual([first.out.model, first.out.effort, first.out.rung, first.out.modelOutcome], [SONNET, "inherit", 1, `model fast:${SONNET} (rung 1)`]);
  assert.deepEqual(routingOf(repo, "implementer", 0, 0), {
    role: "implementer", rung: 1, tier: "fast", effort: "inherit", ceiling: OPUS, model: SONNET, dispatchModel: "sonnet",
    files: 2, newFiles: 0, deps: true, depCount: 1, steps: 0, stepsUnspecified: false, evidenceClass: "red-green",
  });
  verdictLine(repo, "rejected (missing findings file)", 1, 0);
  assert.equal(dispatch(repo, [...implementer, "--round", "1", "--orchestrator", OPUS], undefined, env).out.rung, 1, "a missing findings file does not climb");
  verdictLine(repo, "rejected (blocking 2)", 1, 1);
  const second = dispatch(repo, [...implementer, "--round", "1", "--orchestrator", OPUS], undefined, env);
  assert.deepEqual([second.out.effort, second.out.rung, second.out.modelOutcome], ["xhigh", 2, `model fast:${SONNET} (rung 2, effort xhigh)`]);
  verdictLine(repo, "rejected (green gate: exit 1)", 2, 3);
  const third = dispatch(repo, [...implementer, "--round", "2", "--orchestrator", OPUS], undefined, env);
  assert.deepEqual([third.out.model, third.out.effort, third.out.rung, third.out.modelOutcome], [null, "inherit", 3, "model session (rung 3)"]);
  assert.deepEqual([routingOf(repo, "implementer", 2, 3).tier, routingOf(repo, "implementer", 2, 3).model], ["session", null]);
  assert.equal("dispatchModel" in routingOf(repo, "implementer", 2, 3), false, "a dispatch with no override records no alias");
});

test("rung 2 is skipped when the session's Claude Code cannot take a per-dispatch effort", () => {
  for (const env of [claudeAt("2.1.287"), { ...claudeAt("2.1.336"), CLAUDE_CODE_EFFORT_LEVEL: "high" }]) {
    const repo = routedRepo();
    verdictLine(repo, "rejected (blocking 1)", 1, 0);
    const r = dispatch(repo, [...implementer, "--round", "1", "--orchestrator", OPUS], undefined, env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.out.modelOutcome, "model session (rung 3, rung 2 skipped: effort not reachable)");
  }
});

test("a reviewer follows the class its implementer's round ran on, and records the diff it measured", () => {
  const repo = routedRepo({ files: ["src/a.mjs", "src/b.mjs"] });
  writeInto(repo, "src/a.mjs", "a\nb\n");
  dispatch(repo, [...implementer, "--orchestrator", OPUS], undefined, claudeAt("2.1.336"));
  const r = dispatch(repo, [...reviewer, "--orchestrator", OPUS]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([r.out.model, r.out.rung, r.out.modelOutcome], [SONNET, null, `model fast:${SONNET} (review, class step 0)`]);
  assert.deepEqual(routingOf(repo, "reviewer", 1, 0), {
    role: "reviewer", tier: "fast", effort: "inherit", ceiling: OPUS, model: SONNET, dispatchModel: "sonnet",
    files: 2, newFiles: 0, deps: false, depCount: 0, steps: 0, stepsUnspecified: false, evidenceClass: "red-green",
    diffLines: 2, diffFiles: 1, diffMeasured: true,
  });
  const session = routedRepo();
  appendFileSync(join(session, ".devcycle/ledger.md"),
    "- [2026-12-05T10:00:00Z] task=5 event=dispatched outcome=model session (rung 3) ref=.devcycle/briefs/5-implementer-round-2.md key=5/dispatched/2/0\n");
  assert.equal(dispatch(session, [...reviewer, "--orchestrator", OPUS]).out.modelOutcome, "model session (review, class step 1)");
  const unmeasured = repoWithLedger();
  dispatch(unmeasured, [...reviewer, "--orchestrator", OPUS]);
  assert.equal(routingOf(unmeasured, "reviewer", 1, 0).diffMeasured, false);
  assert.equal("diffLines" in routingOf(unmeasured, "reviewer", 1, 0), false);
  assert.equal(readDispatchFacts(unmeasured, { task: "5", role: "implementer", round: 0, retry: 0 }), null);
  // With no HEAD commit there is nothing to diff against, which must not read as an empty diff.
  const unreadable = routedRepo();
  sh("git", ["update-ref", "-d", "HEAD"], { cwd: unreadable });
  assert.equal(dispatch(unreadable, [...reviewer, "--orchestrator", OPUS]).status, 0);
  assert.equal(routingOf(unreadable, "reviewer", 1, 0)?.diffMeasured, false);
});

// Empties every variable that would withhold the advisor, so an inherited opt-out decides no case.
function advisorClearEnv() {
  const env = { ...process.env };
  const cleared = {};
  for (let why; (why = advisorUnavailable(env)); ) {
    const name = why.match(/[A-Z_]{8,}/)[0];
    delete env[name];
    cleared[name] = "";
  }
  return cleared;
}

const answered = (alias, ceiling = OPUS) => ` ${advisorToken({ alias, ceiling })}`;
test("a driven dispatch records the advisor the driver passes, and none where it withholds the row's", () => {
  for (const [extra, env, advisor] of [
    [answered("opus"), {}, "opus"],
    ["", {}, "none"],
    [answered("none"), {}, "none"],
    [answered("opus"), { DISABLE_TELEMETRY: "1" }, "none"],
    [answered("opus"), { CLAUDE_CODE_DISABLE_ADVISOR_TOOL: "1" }, "none"],
    [answered("opus"), { CLAUDE_CODE_USE_BEDROCK: "1" }, "none"],
    [answered("opus"), { ANTHROPIC_BASE_URL: "https://gateway.example.com" }, "none"],
    [answered("opus", SONNET), {}, "none"],
    [" advisor=opus", {}, "none"],
    [answered("haiku"), {}, "none"],
  ]) {
    const repo = repoWithState([`- drive: auto model=${OPUS} effort=high opted=2026-12-05T09:00:00Z via=answer${extra}`]);
    writeInto(repo, "docs/plan.md", "### Task 5: T\n**Files:**\n- Modify: `src/a.mjs`\n**Dependencies:** none\n**Evidence:** red-green\n");
    const session = { ...advisorClearEnv(), ...env, DEVCYCLE_DRIVE_TOKEN: TOKEN };
    for (const [role, args, round] of [["implementer", implementer, 0], ["reviewer", reviewer, 1]]) {
      const r = withDriveLock(repo, () => dispatch(repo, [...args, "--orchestrator", SONNET], undefined, session));
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual([routingOf(repo, role, round, 0).ceiling, routingOf(repo, role, round, 0).advisor], [OPUS, advisor],
        `${role}${extra} ${JSON.stringify(env)}`);
    }
  }
});

test("a driven dispatch records no advisor once the run has used its cap, or used it uncountably", () => {
  for (const [rows, advisor] of [
    [[], "opus"],
    [[{ kind: "drive", advisorCalls: 1, advisorCostUsd: 0.1 }], "opus"],
    [[{ kind: "drive", advisorCalls: 1, advisorCostUsd: 0.1 }, { kind: "drive", advisorCalls: 1, advisorCostUsd: 0.1 }], "none"],
    [[{ kind: "drive", advisorCountUnknown: true }], "none"],
  ]) {
    const repo = repoWithState([`- drive: auto model=${OPUS} effort=high opted=2026-12-05T09:00:00Z via=answer ${advisorToken({ alias: "opus", ceiling: OPUS, cap: 2 })}`]);
    writeInto(repo, "docs/plan.md", "### Task 5: T\n**Files:**\n- Modify: `src/a.mjs`\n**Dependencies:** none\n**Evidence:** red-green\n");
    const runs = makeTempDir("task-dispatch-cap-runs-");
    const record = join(runs, repoSlug(gitToplevel(repo)), `${RUN}.jsonl`);
    mkdirSync(dirname(record), { recursive: true });
    writeFileSync(record, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
    const session = { ...advisorClearEnv(), DEVCYCLE_DRIVE_TOKEN: TOKEN, DEVCYCLE_RUNS_DIR: runs };
    const r = withDriveLock(repo, () => dispatch(repo, [...implementer, "--orchestrator", SONNET], undefined, session));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(routingOf(repo, "implementer", 0, 0).advisor, advisor, JSON.stringify(rows));
  }
});

test("a requested model is recorded as asked, and a pinned older id beside the alias dispatched for it", () => {
  const asked = routedRepo();
  dispatch(asked, [...implementer, "--orchestrator", OPUS, "--model", SONNET]);
  assert.equal(routingOf(asked, "implementer", 0, 0).requestedModel, SONNET);
  assert.equal("advisor" in routingOf(asked, "implementer", 0, 0), false, "an interactive dispatch records no advisor");
  const older = "claude-sonnet-4-5";
  const pinned = routedRepo();
  const r = dispatch(pinned, [...implementer, "--orchestrator", OPUS, "--model", older]);
  assert.equal(r.status, 0, r.stderr);
  const facts = routingOf(pinned, "implementer", 0, 0);
  assert.deepEqual([facts.requestedModel, facts.model, facts.dispatchModel], [older, older, "sonnet"]);
});

test("an implementer dispatch resolves its model from the plan's facts and records the policy's outcome", () => {
  const repo = routedRepo();
  const r = dispatch(repo, [...implementer, "--orchestrator", OPUS]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([r.out.model, r.out.dispatchModel, r.out.effort, r.out.modelOutcome],
    [SONNET, "sonnet", "inherit", `model fast:${SONNET} (rung 1)`]);
  assert.equal(outcomeOf(ledgerLines(repo)[0]), r.out.modelOutcome);
});

test("a reviewer dispatch records the policy's review outcome", () => {
  const repo = routedRepo({ files: ["src/a.mjs", "src/b.mjs"] });
  writeInto(repo, "src/a.mjs", "a\nb\n");
  const r = dispatch(repo, [...reviewer, "--orchestrator", OPUS]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([r.out.model, r.out.dispatchModel, r.out.modelOutcome], [SONNET, "sonnet", `model fast:${SONNET} (review, class step 0)`]);
  assert.equal(outcomeOf(ledgerLines(repo)[0]), r.out.modelOutcome);
});

// A dispatch from a session the live driver started, the only one that reads the row's model=.
const drivenDispatch = (repo, args) => withDriveLock(repo, () => dispatch(repo, args, undefined, { DEVCYCLE_DRIVE_TOKEN: TOKEN }));

test("a driven dispatch resolves under the drive row's model", () => {
  const state = ["# devcycle state", "- stage: branch-review", `- run: ${RUN}`,
    `- drive: auto model=${OPUS} opted=2026-11-26T09:00:00Z via=answer`].join("\n") + "\n";
  const repo = routedRepo({ files: ["1", "2", "3", "4", "5", "6"].map((n) => `src/${n}.mjs`), state });
  const r = drivenDispatch(repo, [...implementer, "--orchestrator", HAIKU]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([r.out.model, r.out.dispatchModel, r.out.modelOutcome], [SONNET, "sonnet", `model fast:${SONNET} (rung 1)`]);
  const leftover = dispatch(repo, [...implementer, "--orchestrator", HAIKU]);
  assert.equal(leftover.status, 0, leftover.stderr);
  assert.deepEqual([leftover.out.model, leftover.out.modelOutcome], [HAIKU, `model fast:${HAIKU} (rung 1)`],
    "with no live driver the row is a leftover, and --orchestrator sets the ceiling");
});

// A driven Sonnet session whose drive row ends in token(hash), the hash being the plan's own.
function approvedRepo({ files = ["src/a.mjs"], token }) {
  const repo = routedRepo({ files });
  const hash = escalationPlanHash(readFileSync(join(repo, "docs/plan.md"), "utf8"));
  writeInto(repo, ".devcycle/state.md", ["# devcycle state", "- stage: branch-review", `- run: ${RUN}`, "- plan: docs/plan.md",
    `- drive: auto model=${SONNET} opted=2026-11-29T09:00:00Z via=answer ${token(hash)}`].join("\n") + "\n");
  return repo;
}
const SIX = ["1", "2", "3", "4", "5", "6"].map((n) => `src/${n}.mjs`);
test("--model may name the approved family for an approved task, and is refused above it or above the session's model otherwise", () => {
  const approved = approvedRepo({ files: SIX, token: (h) => `escalate=opus:5@${h}~sonnet` });
  const pinned = drivenDispatch(approved, [...implementer, "--model", OPUS]);
  assert.equal(pinned.status, 0, pinned.stderr);
  assert.deepEqual([pinned.out.model, pinned.out.modelOutcome], [SONNET, `model ${SONNET} (pinned, clamped from ${OPUS}, rung 1)`]);
  const higher = drivenDispatch(approvedRepo({ files: SIX, token: (h) => `escalate=opus:5@${h}~sonnet` }), [...implementer, "--model", "claude-fable-5-2"]);
  assert.equal(higher.status, 3);
  assert.match(higher.out.error, /--model claude-fable-5-2 is above claude-opus-5-5, the model task 5 may escalate to/);
  const other = drivenDispatch(approvedRepo({ files: SIX, token: (h) => `escalate=opus:3@${h}~sonnet` }), [...implementer, "--model", OPUS]);
  assert.equal(other.status, 3);
  assert.match(other.out.error, /--model claude-opus-5-5 is above this cycle's ceiling claude-sonnet-5-5/);
});

test("an explicit --model above the ceiling exits 3 and writes nothing; at or below it, it is recorded as a pin", () => {
  const repo = routedRepo();
  const over = dispatch(repo, [...implementer, "--orchestrator", SONNET, "--model", OPUS]);
  assert.equal(over.status, 3, over.stderr);
  assert.match(over.out.error, /--model claude-opus-5-5 is above this cycle's ceiling claude-sonnet-5-5/);
  assert.equal(ledgerLines(repo).length, 0);
  assert.equal(existsSync(join(repo, ".devcycle/briefs")), false);
  assert.equal(existsSync(join(repo, ".devcycle/dispatch")), false);
  const under = dispatch(repo, [...implementer, "--orchestrator", OPUS, "--model", SONNET]);
  assert.equal(under.status, 0, under.stderr);
  assert.deepEqual([under.out.model, under.out.dispatchModel, under.out.modelOutcome], [SONNET, "sonnet", `model ${SONNET} (pinned, rung 1)`]);
  assert.equal(outcomeOf(ledgerLines(repo)[0]), `model ${SONNET} (pinned, rung 1)`);
});

test("an explicit --model equal to the ceiling is recorded as a pin, not refused", () => {
  const repo = routedRepo();
  const equal = dispatch(repo, [...implementer, "--orchestrator", SONNET, "--model", SONNET]);
  assert.equal(equal.status, 0, equal.stderr);
  assert.deepEqual([equal.out.model, equal.out.dispatchModel, equal.out.modelOutcome], [SONNET, "sonnet", `model ${SONNET} (pinned, rung 1)`]);
  assert.equal(outcomeOf(ledgerLines(repo)[0]), `model ${SONNET} (pinned, rung 1)`);
});

test("an explicit --model under a ceiling that has no tier is not refused, since nothing can rank above it", () => {
  const unranked = routedRepo();
  const named = dispatch(unranked, [...implementer, "--orchestrator", "gpt-9", "--model", OPUS]);
  assert.equal(named.status, 0, named.stderr);
  assert.equal(ledgerLines(unranked).length, 1);
  // No --orchestrator, no drive row and no session transcript: the ceiling is "unknown".
  const unknown = routedRepo();
  const bare = dispatch(unknown, [...implementer, "--model", OPUS]);
  assert.equal(bare.status, 0, bare.stderr);
  assert.equal(ledgerLines(unknown).length, 1);
});

test("a reviewer's row, and a re-attempt's, carry the steps fact the implementer dispatch recorded", () => {
  const repo = routedRepo();
  dispatch(repo, [...implementer, "--orchestrator", OPUS, "--steps-unspecified"]);
  dispatch(repo, [...reviewer, "--orchestrator", OPUS]);
  assert.equal(routingOf(repo, "reviewer", 1, 0).stepsUnspecified, true);
  dispatch(repo, [...implementer, "--reattempt", "--orchestrator", OPUS], "");
  assert.equal(routingOf(repo, "implementer", 0, 1).stepsUnspecified, true, "the re-sent brief is the same brief");
  verdictLine(repo, "rejected (blocking 1)", 1, 0);
  dispatch(repo, [...implementer, "--round", "1", "--orchestrator", OPUS], undefined, claudeAt("2.1.336"));
  dispatch(repo, ["--run", RUN, "--task", "5", "--role", "reviewer", "--round", "2", "--orchestrator", OPUS]);
  assert.equal(routingOf(repo, "reviewer", 2, 1).stepsUnspecified, false, "a fix pass sends its own brief");
});

// The implementer's and then the reviewer's dispatch in a driven run, under a plugin copy whose list
// rule catches every task: the shipped rule set lists none. Each of `failures` is a rejected round before them.
// A retry asks Claude Code for its version, and the copy holds no CI pin to fall back on, so the run brings its own.
function listedRound(token, { knobs: set, failures = 0 } = {}) {
  const plugin = spacedPluginCopy();
  const policyPath = join(plugin, "references/model-policy.json");
  const policy = JSON.parse(readFileSync(policyPath, "utf8"));
  policy.qualifiedRules = [{ id: "test-list", kind: "list", reason: "touches a file", evaluation: "test", when: [{ fact: "files", op: ">=", value: 1 }] }];
  writeFileSync(policyPath, JSON.stringify(policy));
  const repo = approvedRepo({ token });
  if (set) appendFileSync(join(repo, ".devcycle/state.md"), `- knobs: ${set}\n`);
  for (let n = 1; n <= failures; n++) {
    appendFileSync(join(repo, ".devcycle/ledger.md"), `- [2026-12-05T09:00:0${n}Z] task=5 event=review-round outcome=round ${n} ref=none key=5/review-round/${n}/0\n`);
    verdictLine(repo, "rejected (blocking 1)", n, 0);
  }
  const run = (args) => {
    const ran = withDriveLock(repo, () => spawnSync(process.execPath, [join(plugin, "scripts/task-dispatch.mjs"), ...args],
      { cwd: repo, input: "# b\n", encoding: "utf8", env: { ...childEnv(), ...claudeAt("2.1.336"), DEVCYCLE_DRIVE_TOKEN: TOKEN } }));
    assert.equal(ran.status, 0, ran.stdout + ran.stderr);
    return JSON.parse(ran.stdout);
  };
  const round = String(failures + 1);
  return [run(failures ? [...implementer, "--round", String(failures)] : implementer),
    run(["--run", RUN, "--task", "5", "--role", "reviewer", "--round", round])];
}

test("a driven reviewer of an approved task's escalated round runs the approved model", () => {
  assert.deepEqual(listedRound((h) => `escalate=opus:5@${h}~sonnet`).map((sent) => sent.model), [OPUS, OPUS]);
});

test("a listed task the user did not allow is noted capped on its implementer's row and its reviewer's", () => {
  for (const sent of listedRound((h) => `escalate=opus:3@${h}~sonnet`))
    assert.match(sent.modelOutcome, /, capped: opus not approved\)$/);
});

const POOL = `${SONNET},${OPUS},claude-fable-5-2`;

test("a driven reviewer of a pooled round an approval ran above the session runs on that round's model", () => {
  const sent = listedRound((h) => `escalate=fable:5@${h}~sonnet`, { knobs: `implementerModel=${POOL}`, failures: 2 });
  assert.deepEqual(sent.map((one) => one.model), [OPUS, OPUS]);
});

test("a capped reviewer row is noted exactly where allowing the task would have run that reviewer higher", () => {
  const noted = (opts) => listedRound((h) => `escalate=fable:3@${h}~sonnet`, opts).map((sent) => CAPPED_OUTCOME_RE.test(sent.modelOutcome));
  assert.deepEqual(noted({ knobs: `implementerModel=${POOL}`, failures: 2 }), [true, true], "allowed, both would run Opus");
  assert.deepEqual(noted({ knobs: `implementerModel=${POOL} taskReviewerModel=${SONNET},claude-fable-5-2`, failures: 2 }), [true, false],
    "allowed, the round would run Opus, under which that reviewer pool holds Sonnet");
  assert.deepEqual(noted({ knobs: `taskReviewerModel=${SONNET},${OPUS}` }), [true, true], "allowed, the round would run above the fast tier");
});

test("--model-decision is gone, and --steps-unspecified goes with an implementer dispatch only", () => {
  const repo = routedRepo();
  const old = dispatch(repo, [...implementer, "--model-decision", "fast (auto: files=1)"]);
  assert.equal(old.status, 2);
  assert.match(old.out.error, /unrecognised flag --model-decision/);
  const steps = dispatch(repo, [...reviewer, "--steps-unspecified"]);
  assert.equal(steps.status, 2);
  assert.match(steps.out.error, /--steps-unspecified goes with an implementer dispatch/);
  assert.equal(ledgerLines(repo).length, 0);
});

test("a saved brief names this plugin's own root wherever the root placeholder stood, and nowhere else changes", () => {
  const repo = gatedRepo();
  const brief = 'Run `node "{{devcycle-root}}/scripts/a.mjs"`; read `"{{devcycle-root}}/references/delegation.md"`.\nPinned: `"${CLAUDE_PLUGIN_ROOT}/scripts/a.mjs"`\n';
  const out = dispatch(repo, ["--run", RUN, "--task", "5", "--role", "implementer", "--capture-cmd", 'node "{{devcycle-root}}/scripts/b.mjs"'], brief).out;
  const saved = briefAt(repo, out.briefPath);
  assert.ok(saved.startsWith(`Run \`node "${PLUGIN_DIR}/scripts/a.mjs"\`; read \`"${PLUGIN_DIR}/references/delegation.md"\`.\nPinned: \`"\${CLAUDE_PLUGIN_ROOT}/scripts/a.mjs"\`\n`), saved);
  assert.ok(saved.includes(`**Capture command:** \`node "${PLUGIN_DIR}/scripts/b.mjs"\``), saved);
  assert.doesNotMatch(saved, /\{\{devcycle-root\}\}/);
  assert.equal(dispatch(repo, ["--run", RUN, "--task", "5", "--role", "implementer", "--reattempt"], "").status, 0);
  assert.equal(briefAt(repo, out.briefPath), saved);
  const review = dispatch(repo, ["--run", RUN, "--task", "5", "--role", "reviewer", "--round", "1"], 'Read "{{devcycle-root}}/references/evidence.md".\n').out;
  assert.equal(briefAt(repo, review.briefPath), `Read "${PLUGIN_DIR}/references/evidence.md".\n`);
});

test("under a plugin root containing a space, the quoted placeholder becomes a command a shell runs", () => {
  const plugin = spacedPluginCopy();
  const repo = repoWithLedger();
  const command = 'node "{{devcycle-root}}/scripts/read-section.mjs" references/delegation.md read-discipline\n';
  const r = spawnSync(process.execPath, [join(plugin, "scripts/task-dispatch.mjs"), "--run", RUN, "--task", "5", "--role", "implementer"],
    { cwd: repo, input: command, encoding: "utf8", env: childEnv() });
  assert.equal(r.status, 0, r.stderr);
  const saved = briefAt(repo, ".devcycle/briefs/5-implementer.md");
  assert.equal(saved, continued(command.replace("{{devcycle-root}}", plugin), ".devcycle/briefs/5-implementer.md"));
  const sh = platform.shCommand(saved.split("\n")[0]);
  const run = spawnSync(sh.file, sh.args, { cwd: repo, encoding: "utf8", windowsHide: true });
  assert.equal(run.status, 0, run.stderr);
});

test("continuationPathFor names the file beside the brief, for a fix pass too", () => {
  assert.equal(continuationPathFor(".devcycle/briefs/5-implementer.md"), ".devcycle/briefs/5-implementer-continuation.md");
  assert.equal(continuationPathFor(briefPathFor("5", "implementer", 2)), ".devcycle/briefs/5-implementer-round-2-continuation.md");
});

test("an implementer dispatch writes the reset figures the hooks module reads; a reviewer dispatch does not", () => {
  const reviewed = repoWithLedger();
  dispatch(reviewed, ["--run", RUN, "--task", "5", "--role", "reviewer", "--round", "1"], "# Review brief\n");
  assert.equal(existsSync(join(reviewed, FIGURES_FILE)), false);
  const repo = repoWithLedger();
  assert.equal(dispatch(repo, ["--run", RUN, "--task", "5", "--role", "implementer"]).status, 0);
  const { implementer } = JSON.parse(readFileSync(join(repo, FIGURES_FILE), "utf8"));
  assert.deepEqual([implementer.resetCostSource, implementer.model], ["fallback", PLANNING_DEFAULT_MODELS.implementer],
    "no run records yet, and no model named by the policy");
  assert.equal(typeof implementer.resetCost, "number");
});

test("--reattempt --continuation carries the continuation into the re-sent brief, sets the file aside, opens its outcome with reset, and refuses past the cap", () => {
  const repo = repoWithLedger();
  const brief = ".devcycle/briefs/5-implementer.md";
  const cont = continuationPathFor(brief);
  const reattempt = () => dispatch(repo, ["--run", RUN, "--task", "5", "--role", "implementer", "--reattempt", "--continuation", cont], "");
  dispatch(repo, ["--run", RUN, "--task", "5", "--role", "implementer"], "# Brief for task 5\n");
  writeFileSync(join(repo, cont), "## Done\n- step 1\n");
  const r = reattempt();
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([r.out.round, r.out.retry], [0, 1]);
  assert.equal(briefAt(repo, brief), `${continued("# Brief for task 5\n", brief)}\n${CONTINUATION_HEADING}\n\n## Done\n- step 1\n`);
  assert.equal(existsSync(join(repo, cont)), false, "set aside, so the next reset report is proven new");
  assert.equal(readFileSync(join(repo, ".devcycle/briefs/5-implementer-continuation.stale-1.md"), "utf8"), "## Done\n- step 1\n");
  assert.ok(ledgerLines(repo)[1].includes(` event=dispatched outcome=${RESET_OUTCOME} 1 of ${RESET_CAP}: model session (ceiling: unknown unranked) ref=${brief} key=5/dispatched/0/1`),
    ledgerLines(repo)[1]);
  writeFileSync(join(repo, cont), "## Done\n- step 2\n");
  assert.equal(reattempt().status, 0);
  assert.equal(briefAt(repo, brief), `${continued("# Brief for task 5\n", brief)}\n${CONTINUATION_HEADING}\n\n## Done\n- step 2\n`,
    "a second reset replaces the carried section rather than stacking it");
  writeFileSync(join(repo, cont), "## Done\n- step 3\n");
  const capped = reattempt();
  assert.equal(capped.status, 2);
  assert.ok(capped.out.error.includes(`task 5 has spent its ${RESET_CAP} reset re-dispatches in round 0`), capped.out.error);
  assert.equal(ledgerLines(repo).length, 1 + RESET_CAP);
});

test("a reset re-dispatch that fails before its ledger line runs again unchanged, for either role", () => {
  const cases = [
    { role: "implementer", round: 0, cont: ".devcycle/briefs/5-implementer-continuation.md", first: [], saved: ".devcycle/briefs/5-implementer.md" },
    { role: "reviewer", round: 1, cont: ".devcycle/findings/5-round-1.md", first: ["--round", "1"], saved: ".devcycle/briefs/5-reviewer-round-1.md" },
  ];
  for (const { role, round, cont, first, saved } of cases) {
    const repo = repoWithLedger();
    const args = ["--run", RUN, "--task", "5", "--role", role];
    dispatch(repo, [...args, ...first], "# Brief\n");
    writeInto(repo, cont, "Verdict: reset\n\n## Left\n- the tests\n");
    const record = join(repo, `.devcycle/dispatch/5-${role}-${round}-1.json`);
    mkdirSync(record, { recursive: true });
    const reattempt = () => dispatch(repo, [...args, "--reattempt", "--continuation", cont], "");
    assert.equal(reattempt().status, 3, `${role}: a dispatch record that cannot be written fails the call`);
    assert.equal(ledgerLines(repo).length, 1, role);
    assert.equal(existsSync(join(repo, cont)), true, `${role}: the continuation stays for the re-run`);
    rmSync(record, { recursive: true });
    const again = reattempt();
    assert.equal(again.status, 0, `${role}: ${JSON.stringify(again.out)}`);
    assert.equal(existsSync(join(repo, cont)), false, role);
    assert.equal(briefAt(repo, saved).split(CONTINUATION_HEADING).length, 2, `${role}: carried once`);
    assert.ok(ledgerLines(repo).at(-1).includes(` outcome=${RESET_OUTCOME} 1 of ${RESET_CAP}: `), role);
  }
});

test("an implementer dispatch moves a left-over continuation file aside, and a plain re-attempt carries the one the agent before it wrote, spending no reset", () => {
  const repo = repoWithLedger();
  const brief = ".devcycle/briefs/5-implementer.md";
  const cont = continuationPathFor(brief);
  const args = ["--run", RUN, "--task", "5", "--role", "implementer"];
  const aside = (retry) => readFileSync(join(repo, `.devcycle/briefs/5-implementer-continuation.stale-${retry}.md`), "utf8");
  writeInto(repo, cont, "## Done\n- an earlier cycle\n");
  dispatch(repo, args, "# Brief for task 5\n");
  assert.equal(existsSync(join(repo, cont)), false, "a fresh dispatch: nothing there can pass for this agent's reset");
  assert.equal(aside(0), "## Done\n- an earlier cycle\n");
  assert.equal(briefAt(repo, brief), continued("# Brief for task 5\n", brief));

  writeInto(repo, cont, "## Done\n- step 1\n");
  assert.equal(dispatch(repo, [...args, "--reattempt"], "").status, 0);
  const carried = `${continued("# Brief for task 5\n", brief)}\n${CONTINUATION_HEADING}\n\n## Done\n- step 1\n`;
  assert.equal(briefAt(repo, brief), carried, "the agent wrote it and its session died before intake");
  assert.deepEqual([existsSync(join(repo, cont)), aside(1)], [false, "## Done\n- step 1\n"]);
  assert.ok(ledgerLines(repo).at(-1).includes(" outcome=model session "), ledgerLines(repo).at(-1));

  writeInto(repo, cont, "## Done\n- older than that agent\n");
  const before = new Date("2020-01-01T00:00:00Z");
  utimesSync(join(repo, cont), before, before);
  assert.equal(dispatch(repo, [...args, "--reattempt"], "").status, 0);
  assert.equal(briefAt(repo, brief), carried, "a file older than the re-attempted dispatch is not that agent's");
  assert.deepEqual([existsSync(join(repo, cont)), aside(2)], [false, "## Done\n- older than that agent\n"]);
});

test("--continuation is a re-attempt's only, and names a file that exists", () => {
  const repo = repoWithLedger();
  const fresh = dispatch(repo, ["--run", RUN, "--task", "5", "--role", "implementer", "--continuation", "x.md"]);
  assert.equal(fresh.status, 2);
  assert.match(fresh.out.error, /--continuation goes with --reattempt/);
  dispatch(repo, ["--run", RUN, "--task", "5", "--role", "implementer"]);
  const missing = dispatch(repo, ["--run", RUN, "--task", "5", "--role", "implementer", "--reattempt", "--continuation", ".devcycle/briefs/5-implementer-continuation.md"], "");
  assert.equal(missing.status, 2);
  assert.match(missing.out.error, /no continuation file at \.devcycle\/briefs\/5-implementer-continuation\.md/);
});

test("a reviewer re-attempted after a reset re-reviews the same round, with its findings carried and set aside", () => {
  const repo = repoWithLedger();
  dispatch(repo, ["--run", RUN, "--task", "5", "--role", "reviewer", "--round", "1"], "# Review brief\n");
  writeInto(repo, ".devcycle/findings/5-round-1.md", "Verdict: reset\n\n## Left\n- the tests\n");
  appendFileSync(join(repo, ".devcycle/ledger.md"),
    `- [2026-12-03T10:00:00Z] task=5 event=review-verdict outcome=${RESET_OUTCOME} 1 of ${RESET_CAP} ref=.devcycle/findings/5-round-1.md key=5/review-verdict/1/0\n`);
  const r = dispatch(repo, ["--run", RUN, "--task", "5", "--role", "reviewer", "--reattempt", "--continuation", ".devcycle/findings/5-round-1.md"], "");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([r.out.round, r.out.retry, r.out.appended], [1, 1, ["5/review-round/1/1"]]);
  assert.equal(briefAt(repo, ".devcycle/briefs/5-reviewer-round-1.md"), `# Review brief\n\n${CONTINUATION_HEADING}\n\nVerdict: reset\n\n## Left\n- the tests\n`);
  assert.deepEqual([existsSync(join(repo, ".devcycle/findings/5-round-1.md")), existsSync(join(repo, ".devcycle/findings/5-round-1.stale-1.md"))], [false, true]);
  assert.match(ledgerLines(repo).at(-1), new RegExp(` event=review-round outcome=${RESET_OUTCOME} 1 of ${RESET_CAP}: `));
});
