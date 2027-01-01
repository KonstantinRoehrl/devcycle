import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { cancelEarlyProof } from "../../src/execute/early-proof.mjs";
import { next, parseEnvelope } from "../../src/execute/task-next.mjs";
import { WAIT_POLL_MS } from "../../src/execute/dispatch-health.mjs";
import { processStartTime } from "../../scripts/file-lock.mjs";
import { cancelVerdictStep } from "../../src/execute/verdict-step.mjs";
import { commitAll, makeRepo, sh, writeInto } from "./helpers.mjs";
import platform from "../../workflows/lib/platform.js";

const RUN = "0123456789abcdef";
const SID = "sess-abcdef123456";
const AT = "2026-10-28T08:00:00Z";
const ENVELOPE = "status: complete\nreport: .devcycle/reports/5.md\nfiles: src/5.txt\non-device items: 2\ndeviations: 1\nlessons: 1 matched / 3 read";
const VERDICT = "verdict: accept\nculprit: none\nblocking findings: 0\nfindings: .devcycle/findings/5-round-1.md\nlessons: none";
const block = (n, testCmd) => `### Task ${n}: t${n}\n\n**Files:**\n- Modify: src/${n}.txt\n\n**Evidence:** red-green\n${testCmd ? `**Test command:** \`${testCmd}\`\n` : ""}\n`;
const plan = (gate, testCmd) => `# P\n\n${gate ? `**Verification gate:** \`${gate}\`\n\n` : ""}${block(5, testCmd)}${block(6, testCmd)}## Dispatch Map\n\n- Wave 1: Task 5, Task 6\n`;

function world(t, { gate = "true", testCmd = null } = {}) {
  const repo = makeRepo();
  sh("git", ["config", "user.name", "devcycle-test"], { cwd: repo });
  sh("git", ["config", "user.email", "test@devcycle.invalid"], { cwd: repo });
  writeInto(repo, ".gitignore", ".devcycle/\n");
  writeInto(repo, "docs/plan.md", plan(gate, testCmd));
  for (const n of [5, 6]) writeInto(repo, `src/${n}.txt`, "old\n");
  commitAll(repo, "chore: seed");
  const cut = sh("git", ["rev-parse", "--short", "HEAD"], { cwd: repo }).trim();
  sh("git", ["checkout", "-q", "-b", "feat/x"], { cwd: repo });
  writeInto(repo, ".devcycle/state.md", `# devcycle state\n- stage: execution\n- branch: feat/x (cut from dev at ${cut})\n- plan: docs/plan.md\n- run: ${RUN}\n`);
  const lines = [`Plan: \`docs/plan.md\``, `Run: \`${RUN}\``, `Branch: \`feat/x\` (cut from \`dev\` at \`${cut}\`)`, ""];
  // Appended, never rewritten: a verdict step still running writes its own lines to the same file.
  let saved = 0;
  const saveLedger = () => {
    appendFileSync(join(repo, ".devcycle/ledger.md"), lines.slice(saved).join("\n") + "\n");
    saved = lines.length;
  };
  const config = makeTempDir("task-next-config-");
  const agents = join(config, "projects", "-repo", SID, "subagents");
  mkdirSync(agents, { recursive: true });
  writeFileSync(`${join(config, "projects", "-repo", SID)}.jsonl`, "");
  const runsDir = makeTempDir("task-next-runs-");
  const log = (task, event, outcome, ref, key) => lines.push(`- [${AT}] task=${task} event=${event} outcome=${outcome} ref=${ref} key=${task}/${key}`);
  // One dispatch: its ledger line, its record and its agent's transcript, ended with `message` or still working.
  const dispatched = (task, role, message) => {
    const brief = `.devcycle/briefs/${task}-${role}${role === "reviewer" ? "-round-1" : ""}.md`;
    if (role === "implementer") log(task, "dispatched", "model x", brief, "dispatched/0/0");
    else {
      log(task, "dispatched", "model x", `.devcycle/briefs/${task}-implementer.md`, "dispatched/0/0");
      log(task, "report-received", "complete", `.devcycle/reports/${task}.md`, "report-received/0/0");
      log(task, "review-round", "model x", brief, "review-round/1/0");
    }
    saveLedger();
    writeInto(repo, brief, "# brief\n");
    writeInto(repo, `.devcycle/dispatch/${task}-${role}-${role === "reviewer" ? 1 : 0}-0.json`, JSON.stringify({ startedAt: AT, sessionId: SID, routing: { model: null, ceiling: "claude-sonnet-5-6" } }) + "\n");
    const say = (sec, type, content, more = {}) => ({ type, timestamp: `2026-10-28T08:00:0${sec}.000Z`, ...more, message: { role: type, content, ...more.message } });
    const usage = { model: "claude-sonnet-5-6", usage: { input_tokens: 10, output_tokens: 5 } };
    const records = [say(1, "user", `Your brief is at ${brief} — read it.`)];
    if (message === null) records.push(say(2, "assistant", [{ type: "tool_use", id: "t1", name: "Bash", input: {} }], { message: { ...usage, stop_reason: "tool_use" } }));
    else records.push(
      say(2, "assistant", [{ type: "tool_use", id: "t9", name: "SubagentHandback", input: { message } }], { message: { ...usage, stop_reason: "tool_use" } }),
      say(3, "user", [{ type: "tool_result", tool_use_id: "t9", content: "delivered" }], { toolEndsTurn: true }));
    writeFileSync(join(agents, `agent-a${task}.jsonl`), records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  };
  const captures = (task) => {
    writeInto(repo, `.devcycle/evidence/${task}-before.txt`, `# devcycle-cmd: ${gate}\nnot ok 1 - adds\n# exit 1\n`);
    writeInto(repo, `.devcycle/evidence/${task}-after.txt`, `# devcycle-cmd: ${gate}\n${["ℹ pass 3", "ℹ fail 0"].join("\n")}\n# exit 0\n`);
  };
  const report = (task) => writeInto(repo, `.devcycle/reports/${task}.md`, `## Task report\n- Files changed: src/${task}.txt\n- Evidence: red-green | cmd: ${gate}\n` +
    `- Before: .devcycle/evidence/${task}-before.txt (exit 1)\n- After: .devcycle/evidence/${task}-after.txt (exit 0)\n- Deviations: none\n`);
  const implementer = (task, message = ENVELOPE) => {
    dispatched(task, "implementer", message);
    writeInto(repo, `src/${task}.txt`, "new\n");
    captures(task);
    if (message !== null) report(task);
  };
  // A reviewer is only dispatched once intake has read the report.
  const reviewer = (task, text = "Verdict: accept\n") => {
    dispatched(task, "reviewer", VERDICT);
    writeInto(repo, `src/${task}.txt`, "new\n");
    captures(task);
    report(task);
    writeInto(repo, `.devcycle/findings/${task}-round-1.md`, text);
  };
  const env = { CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_SESSION_ID: SID, DEVCYCLE_RUNS_DIR: runsDir };
  const call = (name, args) => {
    const { DEVCYCLE_DRIVE_TOKEN, ...rest } = process.env;
    const r = spawnSync(process.execPath, [join(process.cwd(), "scripts", `${name}.mjs`), ...args], { cwd: repo, encoding: "utf8",
      env: { ...rest, ...env, DEVCYCLE_DISPATCH_WAIT_POLL_MS: "50" } });
    return name === "dispatch-health" ? r.stdout : { status: r.status, ...JSON.parse(r.stdout) };
  };
  t.after(() => {
    cancelVerdictStep(repo);
    cancelEarlyProof(repo);
  });
  return {
    repo, env, runsDir, implementer, reviewer, call, next: (...args) => call("task-next", ["--run", RUN, ...args]),
    ledger: () => readFileSync(join(repo, ".devcycle/ledger.md"), "utf8").replace(/\[[^\]]+\]/g, "[t]").replace(/\b[0-9a-f]{7,40}\b/g, "<sha>"),
    rows: () => readdirSync(runsDir).flatMap((d) => readFileSync(join(runsDir, d, `${RUN}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l))),
  };
}

test("an envelope is read through emphasis; one with no status line is no envelope", () => {
  assert.deepEqual(parseEnvelope(ENVELOPE), { status: "complete", onDeviceItems: "2", deviations: "1", lessons: "1 matched / 3 read" });
  assert.equal(parseEnvelope("**status:** blocked\n").status, "blocked");
  assert.equal(parseEnvelope("I finished the task."), null);
  assert.equal(parseEnvelope(null), null);
});

test("a finished implementer: one call runs its intake with the transcript's status, model and agent id", (t) => {
  const w = world(t);
  w.implementer("5");
  const r = w.next();
  assert.deepEqual([r.status, r.task, r.step, r.action], [0, "5", "intake", "review"], JSON.stringify(r));
  assert.deepEqual([r.envelope.onDeviceItems, r.envelope.deviations, r.reviewBriefPath], ["2", "1", ".devcycle/briefs/5-reviewer-round-1.md"]);
  const [row] = w.rows();
  assert.deepEqual([row.model, row.modelSource, row.agentId], ["claude-sonnet-5-6", "inherited", "a5"]);
});

test("an unreadable closing message asks for the status, writes nothing, and takes the answer", (t) => {
  const w = world(t);
  w.implementer("5", "All done, see the report.");
  const before = w.ledger();
  const r = w.next();
  assert.deepEqual([r.action, r.task], ["need-status", "5"]);
  assert.match(r.reason, /--status 5=complete\|blocked/);
  assert.equal(w.ledger(), before);
  assert.equal(w.next("--status", "5=complete").action, "review");
});

test("a finished reviewer: the subject is asked for once and kept, then one call commits", (t) => {
  const w = world(t);
  w.reviewer("5");
  const before = w.ledger();
  assert.match(w.next().reason, /--subject 5=<commit subject>/);
  assert.equal(w.ledger(), before);
  const r = w.next("--subject", "5=feat: land task 5");
  assert.deepEqual([r.step, r.action], ["verdict", "committed"], JSON.stringify(r));
  assert.equal(sh("git", ["log", "-1", "--format=%s"], { cwd: w.repo }).trim(), "feat: land task 5");
  assert.equal(w.next().action, "idle");
});

test("a rejecting verdict needs no subject", (t) => {
  const w = world(t);
  w.reviewer("5", "Verdict: needs-changes\nCulprit: novel:missing-case\n\n1. [high] not handled\n");
  assert.equal(w.next().action, "rejected");
});

// The step's stderr file goes with its answer, so the answer is the only place the hook's message survives.
test("a commit a hook refused inside the verdict step is answered with the hook's message", (t) => {
  const w = world(t);
  w.reviewer("5");
  writeFileSync(join(w.repo, ".git/hooks/pre-commit"), "#!/bin/sh\necho 'lint: src/5.txt is not formatted' >&2\nexit 1\n", { mode: 0o755 });
  const r = w.next("--subject", "5=feat: land task 5");
  assert.deepEqual([r.step, r.action, r.reason], ["verdict", "commit-failed", "lint: src/5.txt is not formatted"], JSON.stringify(r));
});

test("work in flight answers wait with its line, and a dead dispatch its redispatch", (t) => {
  const w = world(t);
  w.implementer("5", null);
  const r = w.next("--wait", "200");
  assert.ok(["wait", "stop-agent"].includes(r.action.split(" ")[0]) && r.inFlight[0].startsWith("task 5 implementer"), JSON.stringify(r));
  const dead = world(t);
  dead.implementer("5");
  rmSync(join(dead.repo, ".devcycle/reports/5.md"));
  assert.deepEqual([dead.next().action, /event=dispatch-ended/.test(dead.ledger())], ["redispatch-implementer", true]);
});

test("a gate longer than the call goes on without it: another task's intake is served meanwhile, and a later call has the commit", (t) => {
  const w = world(t, { gate: "sleep 3" });
  w.reviewer("5");
  const first = w.next("--wait", "300", "--subject", "5=feat: land task 5");
  assert.deepEqual([first.action, first.running], ["wait", "verdict of task 5"], JSON.stringify(first));
  w.implementer("6");
  const meanwhile = w.next("--wait", "300");
  assert.deepEqual([meanwhile.task, meanwhile.step, meanwhile.running], ["6", "intake", "verdict of task 5"], JSON.stringify(meanwhile));
  const last = w.next("--wait", "60000");
  assert.deepEqual([last.task, last.action, last.running], ["5", "committed", undefined], JSON.stringify(last));
  assert.equal(existsSync(join(w.repo, ".devcycle/verdict-step.json")), false);
});

const until = async (met) => {
  for (const end = Date.now() + 60_000; !met() && Date.now() < end;) await new Promise((r) => setTimeout(r, 50));
  assert.ok(met());
};

// The step sends no notification: an answer that does not name it is the last the caller may hear of it.
test("a question or a failure about another task still names the verdict step left running", async (t) => {
  const proving = join(makeTempDir("task-next-gate-"), "proving");
  const w = world(t, { gate: `: > "${proving}"; sleep 30` });
  w.reviewer("5");
  w.next("--wait", "300", "--subject", "5=feat: land task 5");
  w.implementer("6", "All done, see the report.");
  const asked = w.next();
  assert.deepEqual([asked.action, asked.task, asked.running], ["need-status", "6", "verdict of task 5"], JSON.stringify(asked));
  // The run record cannot be written where its directory is a file, so task 6's intake fails.
  // The step writes its run-record rows before its gate starts: broken earlier, this would end the step itself.
  await until(() => existsSync(proving));
  rmSync(w.runsDir, { recursive: true, force: true });
  writeFileSync(w.runsDir, "");
  const failed = w.next("--status", "6=complete");
  assert.deepEqual([failed.status, failed.action, failed.running], [3, "environment-error", "verdict of task 5"], JSON.stringify(failed));
});

// Its verdict line is written by then, so dispatch health no longer asks for the step: only the kept arguments do.
test("a step that dies mid-proof is reported once, and the next call starts it again", async (t) => {
  const proving = join(makeTempDir("task-next-gate-"), "proving");
  const w = world(t, { gate: `: > "${proving}"; sleep 1` });
  w.reviewer("5");
  assert.equal(w.next("--wait", "300", "--subject", "5=feat: land task 5").action, "wait");
  await until(() => existsSync(proving));
  const { pid, target } = JSON.parse(readFileSync(join(w.repo, ".devcycle/verdict-step.json"), "utf8"));
  platform.signalTree(target, "SIGKILL");
  await until(() => !platform.pidExists(pid));
  const died = w.next();
  assert.deepEqual([died.action, died.task], ["step-died", "5"], JSON.stringify(died));
  const again = w.next();
  assert.deepEqual([again.action, again.task], ["already-committed", "5"], JSON.stringify(again));
  assert.equal(w.next().action, "idle");
});

// #811: a dispatch and its review took four script calls between the Agent calls; now two, with the same books.
test("two calls leave the ledger the four separate calls leave", (t) => {
  const steps = (w, viaNext) => {
    let calls = 0;
    const run = (name, ...args) => (calls++, w.call(name, ["--run", RUN, ...args]));
    w.implementer("5");
    if (viaNext) run("task-next", "--subject", "5=feat: land task 5");
    else {
      calls++;
      assert.match(w.call("dispatch-health", ["--record"]), /→ intake/);
      run("task-intake", "--task", "5", "--report", ".devcycle/reports/5.md", "--status", "complete", "--agent-type", "devcycle:implementer",
        "--model", "claude-sonnet-5-6", "--model-source", "inherited", "--agent-id", "a5", "--compose-review");
    }
    writeInto(w.repo, ".devcycle/findings/5-round-1.md", "Verdict: accept\n");
    if (viaNext) run("task-next");
    else {
      calls++;
      w.call("dispatch-health", ["--record"]);
      run("task-verdict", "--task", "5", "--round", "1", "--findings", ".devcycle/findings/5-round-1.md", "--evidence-class", "red-green",
        "--plan", "docs/plan.md", "--test-cmd", "true", "--subject", "feat: land task 5");
    }
    return { calls, ledger: w.ledger(), kinds: w.rows().map((r) => [r.kind, r.outcome ?? r.conformance ?? null]) };
  };
  const [before, after] = [steps(world(t), false), steps(world(t), true)];
  assert.deepEqual([before.calls, after.calls], [4, 2]);
  assert.match(after.ledger, /event=committed/);
  assert.deepEqual([after.ledger, after.kinds], [before.ledger, before.kinds]);
});

// A look that records a dead dispatch is the only one that ever lists it.
test("a dead sibling recorded by the look that starts a verdict is reported by that answer", (t) => {
  const w = world(t);
  w.reviewer("5");
  w.implementer("6");
  rmSync(join(w.repo, ".devcycle/reports/6.md"));
  const first = w.next("--subject", "5=feat: land task 5");
  assert.deepEqual([first.action, first.running], ["wait", "verdict of task 5"], JSON.stringify(first));
  assert.match(first.inFlight.join("\n"), /^task 6 implementer .* → redispatch-implementer \(recorded\)$/);
  assert.equal(w.next().action, "committed");
});

test("an answer that reports a failure still carries the dispatch its look recorded dead", (t) => {
  const w = world(t);
  w.implementer("5");
  w.implementer("6");
  rmSync(join(w.repo, ".devcycle/reports/6.md"));
  // The run record cannot be written where its directory is a file, so task 5's intake fails.
  rmSync(w.runsDir, { recursive: true, force: true });
  writeFileSync(w.runsDir, "");
  const r = w.next();
  assert.deepEqual([r.status, r.ok, r.action], [3, false, "environment-error"], JSON.stringify(r));
  assert.match(r.error, /^task-next: task 5 intake: /);
  assert.match((r.inFlight ?? []).join("\n"), /^task 6 implementer .* → redispatch-implementer \(recorded\)$/);
});

test("a plan with no gate still records a rejection, and commits an accept under the task's own test command", (t) => {
  const gateless = { gate: null, testCmd: "test -f src/5.txt" };
  const rejected = world(t, gateless);
  rejected.reviewer("5", "Verdict: needs-changes\nCulprit: novel:missing-case\n\n1. [high] not handled\n");
  const r = rejected.next("--subject", "5=feat: land task 5");
  assert.deepEqual([r.status, r.action], [0, "rejected"], JSON.stringify(r));
  const accepted = world(t, gateless);
  accepted.reviewer("5");
  const c = accepted.next("--subject", "5=feat: land task 5");
  assert.deepEqual([c.status, c.action], [0, "committed"], JSON.stringify(c));
  assert.match(readFileSync(join(accepted.repo, ".devcycle/evidence/5-gate.txt"), "utf8"), /^# devcycle-cmd: test -f src\/5\.txt$/m);
});

test("an accept with no command to prove it by is reported with the call to make, and writes nothing", (t) => {
  const w = world(t, { gate: null });
  w.reviewer("5");
  const before = w.ledger();
  const r = w.next("--subject", "5=feat: land task 5");
  assert.deepEqual([r.status, r.ok, r.action], [2, false, "usage-error"], JSON.stringify(r));
  assert.match(r.error, /task-verdict\.mjs" --run 0123456789abcdef --task 5 --subject "<subject>" --test-cmd "<cmd>"/);
  assert.equal(w.ledger(), before);
});

test("a step another run left running hides none of this run's dispatches and holds only the verdict", async (t) => {
  const w = world(t);
  // Stands for the other run's step process; ended and reaped here, so no teardown has to signal it.
  const owner = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { stdio: "ignore" });
  const gone = once(owner, "exit");
  const record = join(w.repo, ".devcycle/verdict-step.json");
  writeInto(w.repo, ".devcycle/verdict-step.json", JSON.stringify({ task: "5", argv: ["--run", "fedcba9876543210", "--task", "5"], pid: owner.pid, startTime: processStartTime(owner.pid) }) + "\n");
  try {
    w.implementer("5");
    const r = w.next("--wait", "300");
    assert.deepEqual([r.task, r.step, r.action], ["5", "intake", "review"], JSON.stringify(r));
    w.reviewer("6");
    const held = w.next("--wait", "300", "--subject", "6=feat: land task 6");
    assert.deepEqual([held.action, held.task], ["wait", undefined], JSON.stringify(held));
    assert.match(held.running, /another run/);
  } finally {
    rmSync(record, { force: true });
    owner.kill("SIGKILL");
    await gone;
  }
});

test("a wait looks at dispatch health's own pace, and every second only while a verdict step runs", (t) => {
  const kept = { ...process.env };
  t.after(() => {
    process.env = kept;
  });
  const paced = (w, waitMs, ...args) => {
    Object.assign(process.env, w.env);
    const slept = [];
    let at = Date.now();
    const timing = { clock: () => at, sleep: (ms) => { slept.push(ms); at += ms; } };
    return { answer: next(["--run", RUN, "--wait", String(waitMs), ...args], w.repo, timing), slept };
  };
  const dispatched = world(t);
  dispatched.implementer("5", null);
  assert.deepEqual(paced(dispatched, 2 * WAIT_POLL_MS + 2000).slept, [WAIT_POLL_MS, WAIT_POLL_MS, 2000]);
  const proving = world(t, { gate: "sleep 5" });
  proving.reviewer("5");
  const { answer, slept } = paced(proving, 3000, "--subject", "5=feat: land task 5");
  assert.deepEqual([answer.running, slept], ["verdict of task 5", [1000, 1000, 1000]]);
});
