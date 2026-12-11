import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { makeRepo, writeInto } from "./helpers.mjs";
import { runShell } from "../../scripts/evidence-capture.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../../scripts/capture-evidence.mjs", import.meta.url));
const CHECK = fileURLToPath(new URL("../../scripts/evidence-completeness-check.mjs", import.meta.url));
const GATE = `node -e "console.log('ℹ pass 1')"`;
const PLAN = ["# P", "", `**Verification gate:** \`${GATE}\``, "",
  "### Task 3: T", "**Files:**", "- Modify: a.mjs", "**Evidence:** green-green (behavior-preserving)", "**Quality constraints:** none", "",
  "## Dispatch Map", "", "- Wave 1: Task 3", ""].join("\n");

function checkout({ plan = PLAN } = {}) {
  const repo = makeRepo();
  mkdirSync(join(repo, ".devcycle"), { recursive: true });
  writeFileSync(join(repo, ".devcycle/ledger.md"), "Plan: `docs/plan.md`\n");
  if (plan) {
    mkdirSync(join(repo, "docs"), { recursive: true });
    writeFileSync(join(repo, "docs/plan.md"), plan);
  }
  return repo;
}
const capture = (repo, args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: repo, encoding: "utf8" });
const evidence = (repo, name) => readFileSync(join(repo, ".devcycle/evidence", name), "utf8");

test("with no --cmd it runs the task's resolved gate, and the header is that exact string", () => {
  const repo = checkout();
  const r = capture(repo, ["--task", "3", "--phase", "after"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(evidence(repo, "3-after.txt"), `# devcycle-cmd: ${GATE}\nℹ pass 1\n# exit 0\n`);
  assert.equal(r.stdout, `- Evidence: green-green | cmd: ${GATE}\n- After: .devcycle/evidence/3-after.txt (exit 0)\n`);
});

test("the Evidence line names the task's class from the plan, even under an explicit --cmd; only a task no plan resolves keeps the placeholder", () => {
  const repo = checkout();
  assert.match(capture(repo, ["--task", "3", "--phase", "before", "--cmd", "true"]).stdout, /^- Evidence: green-green \| cmd: true$/m);
  assert.match(capture(repo, ["--task", "fast", "--phase", "before", "--cmd", "true"]).stdout, /^- Evidence: <class> \| cmd: true$/m);
});

test("a --cmd carrying $VAR and quotes is recorded as typed, never as the shell expanded it", () => {
  const repo = checkout();
  const cmd = `GREETING=hi; echo "$GREETING" '$HOME' && exit 3`;
  const r = capture(repo, ["--task", "3", "--phase", "before", "--cmd", cmd]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(evidence(repo, "3-before.txt"), `# devcycle-cmd: ${cmd}\nhi $HOME\n# exit 3\n`);
  assert.match(r.stdout, /^- Before: \.devcycle\/evidence\/3-before\.txt \(exit 3\)$/m);
});

test("a red capture needs --cmd and prints only its own line", () => {
  const repo = checkout();
  const refused = capture(repo, ["--task", "3", "--phase", "red"]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /^capture-evidence: --phase red needs --cmd/);
  const r = capture(repo, ["--task", "3", "--phase", "red", "--cmd", "exit 1"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "- Red: .devcycle/evidence/3-red.txt (exit 1)\n");
});

test("with no resolvable gate it refuses unless --cmd names the command", () => {
  const repo = checkout({ plan: null });
  const refused = capture(repo, ["--task", "3", "--phase", "after"]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /no gate command resolves for task 3 .*— pass --cmd/);
  assert.equal(capture(repo, ["--task", "fast", "--phase", "after", "--cmd", "true"]).status, 0);
});

test("bad flags are refused: an unknown phase, a malformed task id, a multi-line --cmd", () => {
  const repo = checkout();
  assert.match(capture(repo, ["--task", "3", "--phase", "during"]).stderr, /--phase must be one of before, after, red/);
  assert.match(capture(repo, ["--task", "../3", "--phase", "after"]).stderr, /--task must be a plan task id/);
  assert.match(capture(repo, ["--task", "3", "--phase", "after", "--cmd", "true\nfalse"]).stderr, /--cmd must be one line/);
});

test("a report built from the helper's printed lines passes the evidence check against the task's gate", () => {
  const repo = checkout();
  const lines = ["before", "after"].flatMap((phase) => capture(repo, ["--task", "3", "--phase", phase]).stdout.trim().split("\n"));
  const [evidenceLine] = lines;
  const report = ["## Task report", evidenceLine,
    ...lines.filter((l) => /^- (Before|After):/.test(l)), "- Deviations: none", ""].join("\n");
  mkdirSync(join(repo, ".devcycle/reports"), { recursive: true });
  writeFileSync(join(repo, ".devcycle/reports/3.md"), report);
  const r = spawnSync(process.execPath, [CHECK, ".devcycle/reports/3.md", "--task", "3"], { cwd: repo, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});

const awaitCapture = (repo, env = {}) =>
  spawnSync(process.execPath, [SCRIPT, "--await", "--task", "3", "--phase", "after"], { cwd: repo, encoding: "utf8", env: { ...process.env, ...env } });
const marker = (repo) => join(repo, ".devcycle/evidence/3-after.running");

test("--await blocks until a background capture finishes, then prints the lines a foreground capture prints", async () => {
  const repo = checkout();
  const background = spawn(process.execPath, [SCRIPT, "--task", "3", "--phase", "after", "--cmd", "sleep 1; echo hi"], { cwd: repo });
  const backgroundDone = new Promise((done) => background.on("close", done));
  const waited = await new Promise((done) => {
    const child = spawn(process.execPath, [SCRIPT, "--await", "--task", "3", "--phase", "after"], { cwd: repo });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.on("close", (status) => done({ status, out }));
  });
  assert.equal(await backgroundDone, 0);
  assert.equal(waited.status, 0);
  assert.equal(waited.out, "- Evidence: green-green | cmd: sleep 1; echo hi\n- After: .devcycle/evidence/3-after.txt (exit 0)\n");
  assert.equal(existsSync(marker(repo)), false, "a finished capture leaves no marker");
});

test("--await gives up at its bound saying the capture still runs, and reports a dead capture as died", () => {
  const repo = checkout();
  writeInto(repo, ".devcycle/evidence/3-after.running", JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), cmd: "x" }));
  const slow = awaitCapture(repo, { DEVCYCLE_AWAIT_TIMEOUT_MS: "400" });
  assert.equal(slow.status, 1);
  assert.match(slow.stderr, /still running .*run --await again/);
  writeInto(repo, ".devcycle/evidence/3-after.running", JSON.stringify({ pid: spawnSync("true").pid, startedAt: new Date().toISOString(), cmd: "x" }));
  const dead = awaitCapture(repo);
  assert.equal(dead.status, 1);
  assert.match(dead.stderr, /died .*re-run the capture in the foreground/);
});

test("--await refuses a capture never run, an earlier dispatch's capture, and a --cmd", () => {
  const repo = checkout();
  const never = awaitCapture(repo, { DEVCYCLE_AWAIT_START_GRACE_MS: "300" });
  assert.equal(never.status, 1);
  assert.match(never.stderr, /no after capture is running or written for task 3/);
  assert.equal(capture(repo, ["--task", "3", "--phase", "after"]).status, 0);
  utimesSync(join(repo, ".devcycle/evidence/3-after.txt"), new Date("2026-01-01T00:00:00Z"), new Date("2026-01-01T00:00:00Z"));
  writeInto(repo, ".devcycle/dispatch/3-implementer-0-0.json", JSON.stringify({ startedAt: "2026-02-01T00:00:00Z", sessionId: "s" }) + "\n");
  const stale = awaitCapture(repo, { DEVCYCLE_AWAIT_START_GRACE_MS: "300" });
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /predates this dispatch/);
  assert.match(capture(repo, ["--await", "--task", "3", "--phase", "after", "--cmd", "true"]).stderr, /--await .*takes no --cmd/);
});

test("runShell runs through Git for Windows' sh even with no sh on PATH", { skip: process.platform !== "win32" && "Windows only: off Windows sh comes from PATH, as before" }, () => {
  const saved = process.env.PATH;
  process.env.PATH = saved.split(delimiter).filter((dir) => !existsSync(join(dir, "sh.exe"))).join(delimiter);
  try {
    assert.deepEqual(runShell(makeTempDir("capture-evidence-sh-"), "echo out; exit 7"), { cmd: "echo out; exit 7", status: 7, output: "out\n" });
  } finally {
    process.env.PATH = saved;
  }
});
