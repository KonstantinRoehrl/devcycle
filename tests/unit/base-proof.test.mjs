// scripts/base-proof.mjs: the plan's gate proven on the untouched base before the first implementer
// dispatch, one test per situation it tells apart, and what a changed plan or a driven session does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import * as baseProof from "../../scripts/base-proof.mjs";
import { commitAll, makeRepo, sh, writeInto } from "./helpers.mjs";

const SCRIPT = fileURLToPath(new URL("../../scripts/base-proof.mjs", import.meta.url));
const RUN = "0123456789abcdef";
const GREEN = "process.exit(0);\n";
const RED = "console.log('gate says no'); process.exit(3);\n";
const TWO_WAVES = [["Task 1"], ["Task 2"]];

// `files` maps a task to its **Files:** line, `waves` lists each wave's tasks.
function planText({ gate = "node gate.mjs", proof = null, files = { 1: "Modify: src/a.mjs", 2: "Modify: src/b.mjs" }, waves = TWO_WAVES } = {}) {
  return ["# Plan", "", ...(gate ? [`**Verification gate:** \`${gate}\``] : []), ...(proof ? [`**Proof paths:** ${proof}`] : []), "",
    ...Object.entries(files).flatMap(([n, line]) => [`### Task ${n}: T${n}`, "**Files:**", `- ${line}`, "**Evidence:** red-green", ""]),
    "## Dispatch Map", "", ...waves.map((tasks, i) => `- Wave ${i + 1}: ${tasks.join(", ")}`), ""].join("\n");
}

function cycle({ gateScript = GREEN, ...plan } = {}) {
  const repo = makeRepo();
  writeInto(repo, "gate.mjs", gateScript);
  writeInto(repo, ".gitignore", ".devcycle/\ndocs/\nlocal/\n");
  commitAll(repo, "gate");
  writeInto(repo, "docs/plan.md", planText(plan));
  writeInto(repo, ".devcycle/ledger.md", `Plan: \`docs/plan.md\`\nRun: \`${RUN}\`\n`);
  return repo;
}
const ledger = (repo) => join(repo, ".devcycle/ledger.md");
const outcomes = (repo) => readFileSync(ledger(repo), "utf8").split("\n").filter((l) => l.startsWith("- ["))
  .map((l) => l.replace(/^- \[[^\]]+\] /, "").replace(/ ref=.*$/, "").replace(/\b[0-9a-f]{8}\)$/, "KEY)"));
const dispatched = (outcome) => `- [2026-12-23T10:00:00Z] task=1 event=dispatched outcome=${outcome} ref=none key=1/dispatched/0/0\n`;

const ARGS = [SCRIPT, "--run", RUN, "--plan", "docs/plan.md"];
function scriptEnv(env = {}) {
  const base = { ...process.env, CLAUDE_DOCTOR_PROJECTS: makeTempDir("base-proof-projects-") };
  delete base.CLAUDE_CODE_SESSION_ID;
  delete base.DEVCYCLE_DRIVE_TOKEN;
  return { ...base, ...env };
}
function prove(repo, args = [], env = {}) {
  const r = spawnSync(process.execPath, [...ARGS, ...args], { cwd: repo, encoding: "utf8", env: scriptEnv(env) });
  assert.notEqual(r.stdout, "", r.stderr);
  return { status: r.status, out: JSON.parse(r.stdout) };
}

test("a green base proceeds, keeps a capture and is not proven again", () => {
  const repo = cycle();
  const first = prove(repo);
  assert.deepEqual([first.status, first.out.action, first.out.base, first.out.appended], [0, "proceed", "green", ["base/gate/0/0"]]);
  assert.deepEqual(outcomes(repo), ["task=base event=gate outcome=base green (KEY)"]);
  const capture = readFileSync(join(repo, ".devcycle/evidence/base-gate.txt"), "utf8");
  const head = sh("git", ["rev-parse", "HEAD"], { cwd: repo }).trim();
  assert.match(capture, new RegExp(`^# devcycle-cmd: node gate\\.mjs\\n[^]*# exit 0\\n# devcycle-proof: sha=${head} `));
  assert.deepEqual([prove(repo).out.action, outcomes(repo).length], ["proceed", 1]);
});

test("a red base runs twice, stops with the command, and is proven again on the next call", () => {
  const repo = cycle({ gateScript: RED });
  const { status, out } = prove(repo);
  assert.deepEqual([status, out.action, out.status, out.cmd, out.evidence], [0, "base-red", 3, "node gate.mjs", ".devcycle/evidence/base-gate.txt"]);
  assert.equal(out.detail, "base gate red (exit 3): node gate.mjs");
  assert.equal(readFileSync(join(repo, out.evidence), "utf8").match(/^gate says no$/gm).length, 2);
  prove(repo);
  assert.deepEqual(outcomes(repo), Array(2).fill("task=base event=gate outcome=base red (exit 3, KEY)"));
});

test("a red that the rerun turns green is the machine's", () => {
  const marker = join(makeTempDir("base-proof-flaky-"), "ran");
  const repo = cycle({ gateScript: `import { existsSync, writeFileSync } from "node:fs";\nif (!existsSync(${JSON.stringify(marker)})) { writeFileSync(${JSON.stringify(marker)}, ""); process.exit(1); }\n` });
  assert.equal(prove(repo).out.action, "proceed");
  assert.deepEqual(outcomes(repo), ["task=base event=gate outcome=base green (KEY)"]);
});

test("a proof that could not run stops as proof-unrunnable", () => {
  const repo = cycle();
  writeFileSync(join(repo, ".git/worktrees"), "a file where git keeps worktree registrations\n");
  const { status, out } = prove(repo);
  assert.deepEqual([status, out.action, out.detail], [0, "proof-unrunnable", "base gate unrunnable, reason in .devcycle/evidence/base-gate.txt: node gate.mjs"]);
  assert.match(out.reason, /^devcycle: the proof worktree could not be made: /);
  assert.ok(readFileSync(join(repo, out.evidence), "utf8").includes(out.reason), "the capture the detail names does not hold the reason");
  assert.deepEqual(outcomes(repo), ["task=base event=gate outcome=base unrunnable (KEY)"]);
});

test("a dispatched implementer ends the untouched base; a sweep's own dispatched line does not", () => {
  const running = cycle({ gateScript: RED });
  appendFileSync(ledger(running), dispatched("model sonnet"));
  assert.deepEqual([prove(running).out.action, outcomes(running).length], ["proceed", 1]);
  const swept = cycle({ gateScript: RED });
  appendFileSync(ledger(swept), dispatched("sweep 4 targets"));
  assert.equal(prove(swept).out.action, "base-red");
});

test("a plan with no verification gate proceeds and records nothing", () => {
  const repo = cycle({ gate: null });
  assert.equal(prove(repo).out.action, "proceed");
  assert.deepEqual(outcomes(repo), []);
});

test("a red on a path only wave 1's one task supplies is skipped; supplied later or beside another task it is asked", () => {
  const gate = "node tests/new.mjs";
  const creates = "Create: tests/new.mjs";
  const other = "Modify: src/b.mjs";
  const skipped = cycle({ gate, files: { 1: creates, 2: other } });
  assert.equal(prove(skipped).out.action, "proceed");
  assert.deepEqual(outcomes(skipped), ["task=base event=gate outcome=base skipped (tests/new.mjs, KEY)"]);
  assert.equal(prove(skipped).out.action, "proceed");
  assert.equal(outcomes(skipped).length, 1, "a skipped base is proven again");
  const later = prove(cycle({ gate, files: { 1: other, 2: creates } })).out;
  assert.deepEqual([later.action, later.detail], ["base-red", "base gate red (exit 1, tests/new.mjs comes only with task 2): node tests/new.mjs"]);
  assert.equal(prove(cycle({ gate, files: { 1: creates, 2: other }, waves: [["Task 1", "Task 2"]] })).out.action, "base-red");
});

test("a later task's path is asked about however the gate writes it; wave 1's own does not stop the skip", () => {
  const gate = "node check.mjs && ls tests";
  const later = prove(cycle({ gate, files: { 1: "Create: check.mjs", 2: "Create: tests/test_a.py" } })).out;
  assert.deepEqual([later.action, later.detail],
    ["base-red", "base gate red (exit 1, tests comes only with task 2): node check.mjs and ls tests"]);
  const own = cycle({ gate, files: { 1: "Create: check.mjs, tests/test_a.py", 2: "Modify: src/b.mjs" } });
  assert.equal(prove(own).out.action, "proceed");
  assert.deepEqual(outcomes(own), ["task=base event=gate outcome=base skipped (check.mjs, KEY)"]);
});

test("a red gate with a command word the plan also has as a path is asked about, not skipped", () => {
  for (const [gate, created] of [["node gate.mjs test", "test/a.test.js"], ["node gate.mjs run build", "build/out.js"], ["node gate.mjs run lint", "lint/rules.js"]]) {
    const repo = cycle({ gateScript: RED, gate, files: { 1: `Create: ${created}` }, waves: [["Task 1"]] });
    const { out } = prove(repo);
    assert.deepEqual([out.action, out.detail], ["base-red", `base gate red (exit 3): ${gate}`], gate);
  }
});

test("a red over a directory only a directory flag names is still skipped", () => {
  const repo = cycle({ gateScript: RED, gate: "node gate.mjs --dir web", files: { 1: "Create: web/a.mjs" }, waves: [["Task 1"]] });
  assert.equal(prove(repo).out.action, "proceed");
  assert.deepEqual(outcomes(repo), ["task=base event=gate outcome=base skipped (web, KEY)"]);
});

test("a red over a directory a flag names under a cd is skipped", () => {
  const repo = cycle({ gate: "cd web && node ../gate.mjs --dir client", gateScript: RED, files: { 1: "Create: web/client/a.mjs" }, waves: [["Task 1"]] });
  writeInto(repo, "web/keep.txt", "on the base\n");
  commitAll(repo, "web");
  assert.equal(prove(repo).out.action, "proceed");
  assert.deepEqual(outcomes(repo), ["task=base event=gate outcome=base skipped (web/client, KEY)"]);
});

test("--accept-red records the user's acceptance of a recorded red, and only that", () => {
  const repo = cycle({ gateScript: RED });
  const early = prove(repo, ["--accept-red"]);
  assert.deepEqual([early.status, outcomes(repo)], [2, []]);
  assert.match(early.out.error, /recorded red or unrunnable/);
  prove(repo);
  const driven = prove(repo, ["--accept-red"], { DEVCYCLE_DRIVE_TOKEN: "0f1e2d3c4b5a69788796a5b4c3d2e1f0" });
  assert.equal(driven.status, 2);
  assert.match(driven.out.error, /driven session/);
  const accepted = prove(repo, ["--accept-red"]);
  assert.deepEqual([accepted.out.action, accepted.out.appended], ["proceed", ["base/user-decision/0/0"]]);
  assert.equal(outcomes(repo).at(-1), "task=base event=user-decision outcome=base red accepted (KEY)");
  assert.deepEqual([prove(repo).out.action, outcomes(repo).length], ["proceed", 2]);
});

test("a changed gate or changed proof paths need a new proof", () => {
  const repo = cycle();
  prove(repo);
  writeInto(repo, "docs/plan.md", planText({ gate: "node gate.mjs --all" }));
  prove(repo);
  writeInto(repo, "docs/plan.md", planText({ gate: "node gate.mjs --all", proof: "copy local" }));
  prove(repo);
  assert.equal(outcomes(repo).length, 3);
});

test("the proof runs on the commit, without uncommitted edits, and with the plan's proof paths", () => {
  const dirty = cycle();
  writeFileSync(join(dirty, "gate.mjs"), RED);
  assert.equal(prove(dirty).out.action, "proceed");
  const needsLocal = "import { existsSync } from 'node:fs';\nprocess.exit(existsSync('local/build.txt') ? 0 : 1);\n";
  const bare = cycle({ gateScript: needsLocal });
  writeInto(bare, "local/build.txt", "built\n");
  assert.equal(prove(bare).out.action, "base-red");
  writeInto(bare, "docs/plan.md", planText({ proof: "copy local" }));
  assert.equal(prove(bare).out.action, "proceed");
  assert.match(readFileSync(join(bare, ".devcycle/evidence/base-gate.txt"), "utf8"), /^# devcycle-proof-paths: copy local$/m);
});

test("a red gate's detail names the command with no shell operator, quote or backtick", () => {
  const gate = `node gate.mjs && node -e "process.exit(0)" || node gate.mjs | node gate.mjs; node gate.mjs`;
  const { out } = prove(cycle({ gateScript: RED, gate }));
  assert.equal(out.cmd, gate);
  assert.equal(out.detail, "base gate red (exit 3): node gate.mjs and node -e process.exit(0) or node gate.mjs pipe node gate.mjs then node gate.mjs");
});

test("detail spells every shell operator, drops quotes, backticks and dollars, and keeps a redirection whole", () => {
  assert.equal(baseProof.plainLine?.(`a 'b' \`c\` "$d" & e 2>&1 >&2 &>f && g || h | i; j`),
    "a b c d and e 2>&1 >&2 &>f and g or h pipe i then j");
  const gate = "node gate.mjs '$x' 2>&1 & wait; node gate.mjs";
  const { out } = prove(cycle({ gateScript: RED, gate }));
  assert.deepEqual([out.cmd, out.detail], [gate, "base gate red (exit 3): node gate.mjs x 2>&1 and wait then node gate.mjs"]);
});

// A gate a foreground Bash call cannot outlast: the proof runs elsewhere and --await answers for it.
const SLOW_RED = "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 700);\nprocess.exit(3);\n";
const runFile = (repo) => join(repo, ".devcycle/evidence/base-gate.run.json");

test("--await waits for a proof running elsewhere and answers with its result", async () => {
  const repo = cycle({ gateScript: SLOW_RED });
  const proving = spawn(process.execPath, ARGS, { cwd: repo, env: scriptEnv(), stdio: "ignore" });
  const done = once(proving, "exit");
  const { status, out } = prove(repo, ["--await"]);
  await done;
  assert.deepEqual([status, out.action, out.status, out.detail], [0, "base-red", 3, "base gate red (exit 3): node gate.mjs"]);
  assert.deepEqual(outcomes(repo), ["task=base event=gate outcome=base red (exit 3, KEY)"], "--await proved the base a second time");
});

test("--await keeps waiting for a proof slower than its start grace", async () => {
  const started = join(makeTempDir("base-proof-signal-"), "started");
  const repo = cycle({ gateScript: `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(started)}, "");\n` +
    "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);\nprocess.exit(3);\n" });
  const proving = spawn(process.execPath, ARGS, { cwd: repo, env: scriptEnv(), stdio: "ignore" });
  const done = once(proving, "exit");
  // Once the gate runs the proof has announced itself, so only the grace is left to outlast.
  while (!existsSync(started) && proving.exitCode === null) await delay(50);
  const { out } = prove(repo, ["--await"], { DEVCYCLE_AWAIT_START_GRACE_MS: "100" });
  await done;
  assert.deepEqual([out.action, out.status], ["base-red", 3], out.error);
});

test("--await within its start grace trusts neither an earlier proof's result nor a dead proof's pid", () => {
  const repo = cycle({ gateScript: RED });
  // The wait ends long before the grace does, as it would while a new proof has yet to announce itself.
  const inGrace = { DEVCYCLE_AWAIT_START_GRACE_MS: "600000", DEVCYCLE_AWAIT_TIMEOUT_MS: "300" };
  prove(repo);
  const earlier = prove(repo, ["--await"], inGrace).out;
  assert.deepEqual([earlier.action, earlier.base], ["wait", "running"], "an earlier proof's result");
  writeFileSync(runFile(repo), JSON.stringify({ pid: spawnSync(process.execPath, ["-e", ""]).pid }));
  const killed = prove(repo, ["--await"], inGrace).out;
  assert.deepEqual([killed.action, killed.base], ["wait", "running"], killed.error);
});

test("--await answers wait while the proof still runs, and fails once its process is gone or none was started", () => {
  const repo = cycle();
  const quick = { DEVCYCLE_AWAIT_TIMEOUT_MS: "300", DEVCYCLE_AWAIT_START_GRACE_MS: "300" };
  const never = prove(repo, ["--await"], quick);
  assert.equal(never.status, 3);
  assert.match(never.out.error, /no base proof is running or finished/);
  writeInto(repo, ".devcycle/evidence/base-gate.run.json", JSON.stringify({ pid: process.pid }));
  const waiting = prove(repo, ["--await"], quick);
  assert.deepEqual([waiting.status, waiting.out.action], [0, "wait"]);
  const gone = spawnSync(process.execPath, ["-e", ""]).pid;
  writeFileSync(runFile(repo), JSON.stringify({ pid: gone }));
  const died = prove(repo, ["--await"], quick);
  assert.equal(died.status, 3);
  assert.match(died.out.error, /died/);
  assert.deepEqual(outcomes(repo), []);
});

test("--await returns proceed for a base already settled, and takes no --accept-red", () => {
  const repo = cycle();
  prove(repo);
  const settled = prove(repo, ["--await"], { DEVCYCLE_AWAIT_START_GRACE_MS: "300" });
  assert.deepEqual([settled.out.action, settled.out.base], ["proceed", "green"]);
  assert.equal(prove(repo, ["--await", "--accept-red"]).status, 2);
});

test("no ledger is an environment error; another plan's or run's ledger is a usage error; nothing is written", () => {
  const none = makeRepo();
  assert.equal(prove(none).status, 3);
  assert.equal(existsSync(ledger(none)), false);
  for (const [from, to] of [["docs/plan.md", "docs/other.md"], [RUN, "fedcba9876543210"]]) {
    const repo = cycle();
    writeFileSync(ledger(repo), readFileSync(ledger(repo), "utf8").replace(from, to));
    const r = prove(repo);
    assert.equal(r.status, 2);
    assert.match(r.out.error, /not this run's/);
    assert.deepEqual(outcomes(repo), []);
  }
});

test("a malformed Proof paths line is a usage error that writes nothing", () => {
  const repo = cycle({ proof: "mount local" });
  const r = prove(repo);
  assert.equal(r.status, 2);
  assert.match(r.out.error, /Proof paths/);
  assert.deepEqual(outcomes(repo), []);
});
