import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { commitAll, makeRepo, sh, writeInto } from "./helpers.mjs";
import { gateImplies } from "../../scripts/capture-evidence.mjs";
import { captureToFile, runShell } from "../../scripts/evidence-capture.mjs";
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
  assert.match(evidence(repo, "3-after.txt"), new RegExp(`^# devcycle-cmd: ${GATE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\nℹ pass 1\n# devcycle-duration-ms: \\d+\n# exit 0\n$`));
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
  assert.match(evidence(repo, "3-before.txt"), /^# devcycle-cmd: GREETING=hi; echo "\$GREETING" '\$HOME' && exit 3\nhi \$HOME\n# devcycle-duration-ms: \d+\n# exit 3\n$/);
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

const awaitCapture = (repo, env = {}, phase = "after") =>
  spawnSync(process.execPath, [SCRIPT, "--await", "--task", "3", "--phase", phase], { cwd: repo, encoding: "utf8", env: { ...process.env, ...env } });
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
    const run = runShell(makeTempDir("capture-evidence-sh-"), "echo out; exit 7");
    assert.deepEqual({ ...run, durationMs: 0 }, { cmd: "echo out; exit 7", status: 7, output: "out\n", durationMs: 0 });
  } finally {
    process.env.PATH = saved;
  }
});

const tail = (path, bytes) => {
  const fd = openSync(path, "r");
  try {
    const size = statSync(path).size;
    const buf = Buffer.alloc(Math.min(bytes, size));
    readSync(fd, buf, 0, buf.length, size - buf.length);
    return buf.toString("utf8");
  } finally {
    closeSync(fd);
  }
};

test("captureToFile streams more output than the old 256 MiB buffer and still ends on the run's exit line", () => {
  const root = makeTempDir("capture-stream-");
  try {
    const cmd = `node -e "const b=Buffer.alloc(1<<20,120);for(let i=0;i<257;i++)process.stdout.write(b);process.exitCode=3"`;
    const run = captureToFile(root, "big.txt", root, cmd);
    assert.equal(run.status, 3);
    assert.equal(run.error, undefined);
    assert.ok(Number.isInteger(run.durationMs) && run.durationMs >= 0);
    const path = join(root, "big.txt");
    assert.ok(statSync(path).size > 257 * (1 << 20), "every streamed byte is in the capture");
    assert.match(tail(path, 200), /x\n# devcycle-duration-ms: \d+\n# exit 3\n$/);
    assert.equal(existsSync(`${path}.partial`), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("captureToFile keeps a killed run's output and ends it with an error footer", { skip: process.platform === "win32" && "POSIX only: a signal kill is not a Windows exit" }, () => {
  const root = makeTempDir("capture-signal-");
  const run = captureToFile(root, "killed.txt", root, "echo before; kill -TERM $$");
  assert.equal(run.status, 1);
  assert.equal(run.error, "killed by SIGTERM");
  assert.match(readFileSync(join(root, "killed.txt"), "utf8"),
    /^# devcycle-cmd: echo before; kill -TERM \$\$\nbefore\n# devcycle-duration-ms: \d+\n# exit 1\n# devcycle-capture-error: killed by SIGTERM\n$/);
});

test("captureToFile writes an error footer, never no file, when the command cannot spawn", () => {
  const root = makeTempDir("capture-nospawn-");
  const run = captureToFile(root, "nospawn.txt", join(root, "no-such-dir"), "true");
  assert.equal(run.status, null);
  assert.match(run.error, /^cannot run "true": /);
  const text = readFileSync(join(root, "nospawn.txt"), "utf8");
  assert.match(text, /^# devcycle-cmd: true\n# devcycle-capture-error: cannot run "true": .+\n$/);
  assert.doesNotMatch(text, /^# exit/m);
  assert.equal(existsSync(join(root, "nospawn.txt.partial")), false);
});

test("runShell streams instead of buffering, reports its wall time, and still throws when it cannot spawn", () => {
  const root = makeTempDir("runshell-");
  const run = runShell(root, "echo out; echo err >&2; exit 4");
  assert.equal(run.cmd, "echo out; echo err >&2; exit 4");
  assert.equal(run.status, 4);
  assert.equal(run.output, "out\nerr\n");
  assert.ok(Number.isInteger(run.durationMs) && run.durationMs >= 0);
  assert.throws(() => runShell(join(root, "no-such-dir"), "true"), /^Error: cannot run "true": /);
});

test("a foreground capture that fails exits 1 naming the failure, and leaves its file", { skip: process.platform === "win32" && "POSIX only: a signal kill is not a Windows exit" }, () => {
  const repo = checkout();
  const r = capture(repo, ["--task", "3", "--phase", "before", "--cmd", "echo partial; kill -TERM $$"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^capture-evidence: the before capture failed: killed by SIGTERM — its output is in \.devcycle\/evidence\/3-before\.txt$/m);
  assert.match(evidence(repo, "3-before.txt"), /^partial\n/m);
  assert.equal(existsSync(join(repo, ".devcycle/evidence/3-before.running")), false);
});

test("--await reports a capture's error footer, and a dead capture names its partial file", () => {
  const repo = checkout();
  writeInto(repo, ".devcycle/evidence/3-after.txt", "# devcycle-cmd: x\nsome output\n# devcycle-duration-ms: 5\n# exit 1\n# devcycle-capture-error: killed by SIGKILL\n");
  const failed = awaitCapture(repo);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /the after capture for task 3 failed: killed by SIGKILL — its output is in \.devcycle\/evidence\/3-after\.txt/);
  const repo2 = checkout();
  writeInto(repo2, ".devcycle/evidence/3-after.txt.partial", "# devcycle-cmd: x\nhalf\n");
  writeInto(repo2, ".devcycle/evidence/3-after.running", JSON.stringify({ pid: spawnSync("true").pid, startedAt: new Date().toISOString(), cmd: "x" }));
  const dead = awaitCapture(repo2);
  assert.equal(dead.status, 1);
  assert.match(dead.stderr, /died .*its output so far is in \.devcycle\/evidence\/3-after\.txt\.partial/);
});

const run = (repo, phase, cmd) => capture(repo, ["--task", "3", "--phase", phase, "--cmd", cmd]);
const KILLED = "echo half; kill -TERM $$";
const partialBefore = (repo) => join(repo, ".devcycle/evidence/3-before.txt.partial");
const dispatched = (repo, stamp = "2000-01-01T00:00:00Z") => appendFileSync(join(repo, ".devcycle/ledger.md"),
  `- [${stamp}] task=3 event=dispatched outcome=model x ref=.devcycle/briefs/3-implementer.md key=3/dispatched/0/0\n`);

test("a killed rerun of a before keeps the finished one, and it and --await report the failure", { skip: process.platform === "win32" && "POSIX only: a signal kill is not a Windows exit" }, () => {
  const repo = checkout();
  dispatched(repo);
  assert.equal(run(repo, "before", "echo baseline").status, 0);
  const finished = evidence(repo, "3-before.txt");
  const killed = run(repo, "before", KILLED);
  assert.equal(killed.status, 1);
  assert.equal(evidence(repo, "3-before.txt"), finished);
  assert.match(evidence(repo, "3-before.txt.partial"), /\nhalf\n[\s\S]*\n# devcycle-capture-error: killed by SIGTERM\n$/);
  assert.match(killed.stderr, /before capture failed: killed by SIGTERM — its output is in \.devcycle\/evidence\/3-before\.txt\.partial; the finished \.devcycle\/evidence\/3-before\.txt is left as it was$/m);
  const waited = awaitCapture(repo, { DEVCYCLE_AWAIT_START_GRACE_MS: "300" }, "before");
  assert.equal(waited.status, 1, waited.stdout);
  assert.match(waited.stderr, /before capture for task 3 failed: killed by SIGTERM — its output is in \.devcycle\/evidence\/3-before\.txt\.partial$/m);
  assert.equal(run(repo, "before", "echo again").status, 0);
  assert.equal(existsSync(partialBefore(repo)), false, "a finished rerun leaves no partial");
  assert.equal(awaitCapture(repo, {}, "before").stdout, "- Evidence: green-green | cmd: echo again\n- Before: .devcycle/evidence/3-before.txt (exit 0)\n");
});

test("--await that watched a before rerun die does not answer with the finished one", { skip: process.platform === "win32" && "POSIX only: a signal kill is not a Windows exit" }, async () => {
  const repo = checkout();
  dispatched(repo);
  assert.equal(run(repo, "before", "echo baseline").status, 0);
  const background = spawn(process.execPath, [SCRIPT, "--task", "3", "--phase", "before", "--cmd", `sleep 1; ${KILLED}`], { cwd: repo });
  const backgroundDone = new Promise((done) => background.on("close", done));
  while (!existsSync(join(repo, ".devcycle/evidence/3-before.running"))) await new Promise((tick) => setTimeout(tick, 20));
  const waited = awaitCapture(repo, { DEVCYCLE_AWAIT_START_GRACE_MS: "300" }, "before");
  assert.equal(await backgroundDone, 1);
  assert.equal(waited.status, 1, waited.stdout);
  assert.match(waited.stderr, /before capture for task 3 failed: killed by SIGTERM/);
});

test("only a finished before is kept: a failed one and an after are replaced by a killed rerun", { skip: process.platform === "win32" && "POSIX only: a signal kill is not a Windows exit" }, () => {
  const repo = checkout();
  dispatched(repo);
  run(repo, "before", "echo first; kill -TERM $$");
  run(repo, "before", KILLED);
  assert.match(evidence(repo, "3-before.txt"), /^half$/m);
  assert.equal(existsSync(partialBefore(repo)), false);
  run(repo, "after", "echo baseline");
  run(repo, "after", KILLED);
  assert.match(evidence(repo, "3-after.txt"), /^half$/m);
  assert.equal(existsSync(join(repo, ".devcycle/evidence/3-after.txt.partial")), false);
});

test("a before this task's dispatches could not have written is replaced by a killed rerun", { skip: process.platform === "win32" && "POSIX only: a signal kill is not a Windows exit" }, () => {
  const earlier = (repo) => {
    assert.equal(run(repo, "before", "echo abandoned").status, 0);
    utimesSync(join(repo, ".devcycle/evidence/3-before.txt"), new Date("2001-01-01T00:00:00Z"), new Date("2001-01-01T00:00:00Z"));
  };
  const older = checkout();
  earlier(older);
  dispatched(older, "2002-01-01T00:00:00Z");
  const undispatched = checkout();
  earlier(undispatched);
  for (const repo of [older, undispatched]) {
    const killed = run(repo, "before", KILLED);
    assert.match(evidence(repo, "3-before.txt"), /^half$/m);
    assert.equal(existsSync(partialBefore(repo)), false);
    assert.match(killed.stderr, /its output is in \.devcycle\/evidence\/3-before\.txt$/m);
  }
});

test("the first dispatch is the floor: a before finished before a later dispatch is still kept", { skip: process.platform === "win32" && "POSIX only: a signal kill is not a Windows exit" }, () => {
  const repo = checkout();
  dispatched(repo);
  assert.equal(run(repo, "before", "echo baseline").status, 0);
  dispatched(repo, "2099-01-01T00:00:00Z");
  run(repo, "before", KILLED);
  assert.match(evidence(repo, "3-before.txt"), /^baseline$/m);
});

test("captureToFile with keepOnError leaves the file when the command cannot spawn", () => {
  const root = makeTempDir("capture-keep-");
  writeInto(root, "kept.txt", "earlier\n");
  const result = captureToFile(root, "kept.txt", join(root, "no-such-dir"), "true", { keepOnError: true });
  assert.equal(result.status, null);
  assert.equal(readFileSync(join(root, "kept.txt"), "utf8"), "earlier\n");
  assert.match(readFileSync(join(root, "kept.txt.partial"), "utf8"), /^# devcycle-capture-error: cannot run "true": /m);
});

test("gateImplies: only exact && segments of a gate with no shell state imply a command", () => {
  const gate = "node scripts/a.mjs && npm test && npm run lint";
  for (const cmd of [gate, "npm test", "node scripts/a.mjs && npm run lint"]) assert.equal(gateImplies(gate, cmd), true, cmd);
  for (const cmd of ["npm test -- --extra", "npm run", "npm test; npm run lint", "npm test || npm run lint", "npm test | tail", "npm test > out", "npm test $(x)"])
    assert.equal(gateImplies(gate, cmd), false, cmd);
  for (const other of ["npm test; npm run lint", "npm run lint || npm test", "npm test | tail", "cd web && npm test", "export A=1 && npm test", "A=1 && npm test", "source env && npm test", ". env && npm test", "npm test & npm run lint"])
    assert.equal(gateImplies(other, "npm test"), false, other);
});

const PROVEN_GATE = `${GATE} && true`;
function provenCheckout({ evidence = "green-green (behavior-preserving)", narrowed = false, cmd = PROVEN_GATE, exit = 0, name = "base-gate.txt" } = {}) {
  const repo = checkout({ plan: PLAN.replace(`\`${GATE}\``, `\`${PROVEN_GATE}\``).replace("green-green (behavior-preserving)", evidence) });
  writeInto(repo, ".gitignore", ".devcycle/\n");
  writeInto(repo, "a.mjs", "export {};\n");
  writeInto(repo, "b.mjs", "export {};\n");
  commitAll(repo, "chore: seed");
  const prove = (file, header = cmd, status = exit) => {
    const sha = sh("git", ["rev-parse", "HEAD"], { cwd: repo }).trim();
    writeInto(repo, `.devcycle/evidence/${file}`, `# devcycle-cmd: ${header}\nℹ pass 1\n# exit ${status}\n# devcycle-proof: sha=${sha} tree=x parent=y\n` +
      (narrowed ? "# devcycle-proof-narrowed: plan gate=x\n" : ""));
  };
  prove(name);
  return { repo, prove };
}
const before = (repo, ...extra) => capture(repo, ["--task", "3", "--phase", "before", ...extra]);
const ownCapture = (repo) => existsSync(join(repo, ".devcycle/evidence/3-before.txt"));

test("a green-green before points at the base's whole-gate proof and runs nothing, --await included", () => {
  const { repo } = provenCheckout();
  const lines = "- Evidence: green-green | cmd: exit 7\n- Before: .devcycle/evidence/base-gate.txt (exit 0)\n";
  const r = before(repo, "--cmd", "exit 7");
  assert.deepEqual([r.status, r.stdout], [0, lines], r.stderr);
  assert.equal(ownCapture(repo), false);
  const waited = before(repo, "--await");
  assert.deepEqual([waited.status, waited.stdout], [0, lines], waited.stderr);
});

test("--await takes an earlier dispatch's reused command for nothing, and answers with the gate's", () => {
  const { repo } = provenCheckout();
  assert.equal(before(repo, "--cmd", "exit 7").status, 0);
  writeInto(repo, ".devcycle/dispatch/3-implementer-0-0.json", JSON.stringify({ startedAt: "2099-01-01T00:00:00Z", sessionId: "s" }) + "\n");
  const waited = before(repo, "--await");
  assert.equal(waited.stdout.split("\n")[0], `- Evidence: green-green | cmd: ${PROVEN_GATE}`, waited.stderr);
});

test("a convention before is reused only when the gate implies its command", () => {
  const implied = provenCheckout({ evidence: "convention (`true`)" }).repo;
  assert.match(before(implied).stdout, /^- Before: \.devcycle\/evidence\/base-gate\.txt \(exit 0\)$/m);
  const other = provenCheckout({ evidence: "convention (`echo other`)" }).repo;
  assert.match(before(other).stdout, /^- Before: \.devcycle\/evidence\/3-before\.txt \(exit 0\)$/m);
});

test("a red-green before, a red, narrowed or foreign proof, and a later commit to the task's files all capture afresh", () => {
  const cases = {
    "red-green": provenCheckout({ evidence: "red-green" }).repo,
    "a red base": provenCheckout({ exit: 1 }).repo,
    "a narrowed proof": provenCheckout({ narrowed: true, name: "2-gate.txt" }).repo,
    "a proof of another command": provenCheckout({ cmd: "true", name: "2-gate.txt" }).repo,
  };
  const touched = provenCheckout();
  writeInto(touched.repo, "a.mjs", "export const a = 1;\n");
  commitAll(touched.repo, "feat: a sibling touched the task's file");
  cases["a later commit to the task's file"] = touched.repo;
  for (const [name, repo] of Object.entries(cases)) {
    assert.match(before(repo, "--cmd", "true").stdout, /^- Before: \.devcycle\/evidence\/3-before\.txt \(exit 0\)$/m, name);
    assert.equal(ownCapture(repo), true, name);
  }
});

test("the nearest proof decides: a whole-gate one is used, a narrower one is not walked past", () => {
  const { repo, prove } = provenCheckout();
  writeInto(repo, "b.mjs", "export const b = 1;\n");
  commitAll(repo, "feat: a sibling");
  assert.match(before(repo, "--cmd", "true").stdout, /base-gate\.txt/, "an unproven commit that leaves the task's files alone");
  prove("2-gate.txt");
  assert.match(before(repo, "--cmd", "true").stdout, /2-gate\.txt/);
  prove("2-gate.txt", "true");
  assert.match(before(repo, "--cmd", "true").stdout, /3-before\.txt/);
});
