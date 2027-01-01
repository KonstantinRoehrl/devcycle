#!/usr/bin/env node
// The coordinator's one call after each Agent call: waits, where asked to, for the next thing this
// session's dispatches owe and takes that step — a finished implementer's intake, run here, or a finished
// reviewer's verdict, run as its own process (src/execute/verdict-step.mjs). Anything else dispatch-health
// finds is handed back as it is. Contract: references/ledger.md § Task scripts.
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { atomicWrite } from "../../scripts/atomic-write.mjs";
import { resolveDepth } from "../../scripts/depth-probe.mjs";
import { WAIT_MAX_MS, WAIT_POLL_MS, formatDispatch, waitFlag, waitForDispatches } from "./dispatch-health.mjs";
import { roundFindingsPath } from "./dispatch-paths.mjs";
import { isMain } from "../../scripts/is-main.mjs";
import { ownScript } from "../../scripts/own-script.mjs";
import { readDispatchFacts } from "./task-dispatch.mjs";
import { taskBlocks, taskTestCommand } from "./task-files.mjs";
import { intake } from "./task-intake.mjs";
import { UsageError, checkIds, checkTaskId, ledgerPlanText, runTaskScript, taskFiles, taskFlags, taskGate, workTreeRoot } from "./task-ledger.mjs";
import { parseVerdict } from "./task-verdict.mjs";
import { readVerdictStep, startVerdict } from "./verdict-step.mjs";
import { LEDGER_REL } from "../core/pure/devcycle-paths.mjs";
import { readJsonOrNull } from "../core/json-file.mjs";

const FLAGS = {
  "--run": "value", "--wait": "value", "--subject": "repeat", "--trailers": "value", "--status": "repeat", "--ledger": "value",
};
const STATUSES = ["complete", "blocked"];
const SUBJECTS_DIR = ".devcycle/subjects";
// The arguments of a verdict step that died, kept for the next call: once its verdict line is written the
// reviewer is no longer in flight, so dispatch health would never ask for the step again.
const RESTART_FILE = ".devcycle/verdict-restart.json";
const DONE_ACTIONS = new Set(["committed", "already-committed", "recorded"]);
// A step ends far sooner than a dispatch does, so it is looked at more often.
const STEP_POLL_MS = Math.min(WAIT_POLL_MS, 1000);

// The counts and status of an implementer's return envelope (references/delegation.md § Return
// envelopes), read through markdown emphasis; null without a readable status line.
export function parseEnvelope(text) {
  const plain = (text ?? "").replace(/[*`]/g, "");
  const field = (label) => plain.match(new RegExp(`^\\s*(?:[-+]\\s+)?${label}:[ \\t]*(.*?)\\s*$`, "im"))?.[1] || null;
  const status = field("status")?.toLowerCase();
  if (!STATUSES.includes(status)) return null;
  return { status, onDeviceItems: field("on-device items"), deviations: field("deviations"), lessons: field("lessons") };
}

// The repeated `<task>=<value>` flags as a map by task.
function byTask(flags, name, what) {
  return new Map((flags[name] ?? []).map((given) => {
    const [, task, value] = /^([^=]+)=(.+)$/.exec(given ?? "") ?? [];
    if (!value?.trim()) throw new UsageError(`${name} takes <task>=${what}, got "${given ?? ""}"`);
    checkTaskId(task);
    return [task, value];
  }));
}

const subjectFile = (root, task) => join(root, SUBJECTS_DIR, `${task}.txt`);

// The run id leads the file, so an earlier cycle's subject for the same task number is never used.
function keepSubject(root, { run, task, subject, trailers }) {
  mkdirSync(join(root, SUBJECTS_DIR), { recursive: true });
  atomicWrite(subjectFile(root, task), [run, subject, ...(trailers ? [trailers] : [])].join("\n") + "\n");
}

function keptSubject(root, { run, task }) {
  const file = subjectFile(root, task);
  if (!existsSync(file)) return null;
  const [owner, subject, ...trailers] = readFileSync(file, "utf8").replace(/\n$/, "").split("\n");
  return owner === run ? { subject, trailers: trailers.join("\n") } : null;
}

// A record an earlier cycle left in this checkout is not this run's to act on.
const ofRun = (call, argv) => argv?.[1] === call.run;

const readRestart = (root) => readJsonOrNull(join(root, RESTART_FILE));

// Runs `fn`, naming the step in whatever it throws: the steps before it stand.
function named(step, fn) {
  try {
    return fn();
  } catch (err) {
    err.message = `${step}: ${err.message}`;
    throw err;
  }
}

function runIntake(call, d, status) {
  const { root, run, ledgerFlag, cwd } = call;
  const result = named(`task ${d.task} intake`, () => {
    const routed = readDispatchFacts(root, { task: d.task, role: "implementer", round: d.round, retry: d.retry })?.model;
    // The dispatch named no model, so it ran on what its transcript shows, else on this session's own.
    const model = routed ? null : (d.model ?? resolveDepth(process.env, cwd, {}).model);
    return intake(["--run", run, "--task", d.task, "--status", status, "--compose-review", ...(model ? ["--model", model] : []),
      ...(d.agentId ? ["--agent-id", d.agentId] : []), ...(ledgerFlag ? ["--ledger", ledgerFlag] : [])], cwd);
  });
  return { ...result, step: "intake", envelope: parseEnvelope(d.envelope) };
}

const acceptingVerdict = (root, d) => {
  const file = join(root, roundFindingsPath(d.task, d.round));
  return existsSync(file) && parseVerdict(readFileSync(file, "utf8")).verdict === "accept";
};

// The task's own test command, as the wave setup resolves its `testCmd`.
function ownTestCommand(ledger, task) {
  const block = taskBlocks(ledgerPlanText(ledger) ?? "").find((b) => String(b.num) === task)?.text;
  return block ? taskTestCommand(block, [...(taskFiles(ledger, task) ?? [])]) : null;
}

function verdictArgv(call, d) {
  const { root, run, ledgerFlag, cwd } = call;
  const argv = ["--run", run, "--task", d.task, ...(ledgerFlag ? [`--ledger=${resolve(cwd, ledgerFlag)}`] : [])];
  // Only an accept commits, and task-verdict asks for the commit's test command before it reads the
  // findings, so any other verdict is recorded with no commit flag.
  if (!acceptingVerdict(root, d)) return argv;
  const { subject, trailers } = keptSubject(root, { run, task: d.task });
  argv.push(`--subject=${subject}`, ...(trailers ? [`--trailers=${trailers}`] : []));
  const ledger = ledgerFlag ? resolve(cwd, ledgerFlag) : join(root, LEDGER_REL);
  // With a gate, task-verdict finds it itself.
  if (taskGate(ledger, d.task)) return argv;
  const testCmd = ownTestCommand(ledger, d.task);
  if (testCmd) return [...argv, `--test-cmd=${testCmd}`];
  throw new UsageError(`task ${d.task} is accepted, but neither the plan's **Verification gate:** nor the task names a command to prove it by: `
    + `run ${ownScript("src/execute/task-verdict.mjs")} --run ${run} --task ${d.task} --subject "<subject>" --test-cmd "<cmd>"`);
}

const verdictOf = (task) => `verdict of task ${task}`;
// The step sends no notification, so an answer that leaves this run's running has to name it.
const stillRunning = (call) => call.proving && { running: verdictOf(call.proving) };

function startStep(call, task, argv) {
  const started = startVerdict(call.root, { task, argv });
  if (!started.started) throw new Error(`task ${task} verdict: ${started.reason}`);
  call.proving = task;
  return { state: "running", task, argv };
}

function finishedStep(call, step) {
  if (step.state === "died") {
    atomicWrite(join(call.root, RESTART_FILE), JSON.stringify({ task: step.task, argv: step.argv }));
    return {
      task: step.task, step: "verdict", action: "step-died", stderr: step.stderr,
      reason: `task ${step.task}'s verdict step ended without a result; the next call starts it again`,
    };
  }
  if (DONE_ACTIONS.has(step.result.action)) rmSync(subjectFile(call.root, step.task), { force: true });
  if (!step.result.ok) process.exitCode = step.result.action === "usage-error" ? 2 : 3;
  return { task: step.task, ...step.result, step: "verdict" };
}

// One look: the answer to give now, or `running` to name what is waited for. Every answer lists the
// other dispatches.
function settle(call, dispatches) {
  let step = readVerdictStep(call.root);
  // Another run's step takes the checkout's one step slot while it runs, and is nothing else to this run.
  const taken = step?.state === "running" && !ofRun(call, step.argv) ? step : null;
  if (step && !ofRun(call, step.argv)) step = null;
  const others = (task) => dispatches.filter((d) => d.task === undefined || d.task !== task).map(formatDispatch);
  const answer = (result) => ({ answer: { ...result, ...stillRunning(call), inFlight: others(result.task) } });
  call.proving = step?.state === "running" ? step.task : null;
  if (step && step.state !== "running") return answer(finishedStep(call, step));

  const restart = step || taken ? null : readRestart(call.root);
  if (restart && ofRun(call, restart.argv)) {
    step = startStep(call, restart.task, restart.argv);
    rmSync(join(call.root, RESTART_FILE), { force: true });
  }
  // The step's own reviewer reads as in flight until its verdict line is written.
  dispatches = dispatches.filter((d) => !step || d.task !== step.task);

  const intakes = dispatches.filter((d) => d.action === "intake")
    .map((d) => ({ d, status: call.statuses.get(d.task) ?? parseEnvelope(d.envelope)?.status }));
  const ready = intakes.find((i) => i.status);
  if (ready) return answer(runIntake(call, ready.d, ready.status));

  const verdicts = dispatches.filter((d) => d.action === "verdict")
    .map((d) => ({ d, held: !keptSubject(call.root, { run: call.run, task: d.task }) && acceptingVerdict(call.root, d) }));
  const due = !step && verdicts.find((v) => !v.held);
  if (due) return { running: taken ?? startStep(call, due.d.task, verdictArgv(call, due.d)) };

  const unread = intakes[0]?.d;
  if (unread) return answer({
    task: unread.task, step: "intake", action: "need-status",
    reason: `task ${unread.task}'s closing message carries no readable status line: pass --status ${unread.task}=complete|blocked`,
  });
  const unnamed = verdicts.find((v) => v.held)?.d;
  if (unnamed) return answer({
    task: unnamed.task, step: "verdict", action: "need-subject",
    reason: `task ${unnamed.task} is accepted and has no commit subject: pass --subject ${unnamed.task}=<commit subject>`,
  });
  const other = dispatches.find((d) => !["wait", "intake", "verdict"].includes(d.action));
  if (other) return answer({ task: other.task, action: other.action, line: formatDispatch(other) });
  if (!step && !dispatches.length) return answer({ action: "idle" });
  return { running: step };
}

// The answer of a call whose wait ran out, or that leaves at once to report a recorded death.
function waiting(call, step, dispatches) {
  const own = step && ofRun(call, step.argv) ? step : null;
  return {
    action: "wait",
    ...(own && { task: own.task, running: verdictOf(own.task) }),
    ...(step && !own && { running: `another run's verdict step (task ${step.task})` }),
    inFlight: dispatches.filter((d) => !own || d.task !== own.task).map(formatDispatch),
  };
}

// `timing` replaces the wait loop's `clock` and `sleep`.
export function next(argv, cwd = process.cwd(), timing = {}) {
  const flags = taskFlags(argv, FLAGS, ["--run"]);
  const run = flags["--run"];
  checkIds({ run, task: "none" });
  const waitMs = waitFlag(flags);
  const statuses = byTask(flags, "--status", STATUSES.join("|"));
  const odd = [...statuses].find(([, status]) => !STATUSES.includes(status));
  if (odd) throw new UsageError(`--status takes <task>=${STATUSES.join("|")}, got "${odd.join("=")}"`);
  const subjects = byTask(flags, "--subject", "<commit subject>");
  const sessionId = process.env.CLAUDE_CODE_SESSION_ID;
  if (!sessionId) throw new Error("CLAUDE_CODE_SESSION_ID is unset: cannot tell this session's dispatches from another's");

  const root = workTreeRoot(cwd);
  for (const [task, subject] of subjects) keepSubject(root, { run, task, subject, trailers: flags["--trailers"] });
  const call = { root, run, cwd, ledgerFlag: flags["--ledger"], statuses };
  let looked = null;
  // The lines of the dispatches a look recorded as dead: no later look lists them again, so they go out
  // with whatever this call answers, a failure included.
  const recorded = [];
  let dispatches;
  try {
    dispatches = waitForDispatches({
      ...timing, root, sessionId, record: true, ledgerPath: flags["--ledger"] ? resolve(cwd, flags["--ledger"]) : undefined,
      // Without --wait the call stays only for a verdict step, started here or found running.
      waitMs: waitMs ?? WAIT_MAX_MS, poll: () => (looked.running ? STEP_POLL_MS : WAIT_POLL_MS),
      done: (seen) => {
        recorded.push(...seen.filter((d) => d.recorded).map(formatDispatch));
        looked = settle(call, seen);
        // A recorded death is for the coordinator to act on now, not once a step has ended.
        return Boolean(looked.answer) || recorded.length > 0 || (waitMs === null && !looked.running);
      },
    });
  } catch (err) {
    if (!recorded.length && !call.proving) throw err;
    const usage = err instanceof UsageError;
    process.exitCode = usage ? 2 : 3;
    return { ok: false, action: usage ? "usage-error" : "environment-error", error: `task-next: ${err.message}`, ...stillRunning(call), inFlight: recorded };
  }
  const answer = looked.answer ?? waiting(call, looked.running, dispatches);
  const unlisted = recorded.filter((line) => line !== answer.line && !answer.inFlight.includes(line));
  return { ...answer, inFlight: [...answer.inFlight, ...unlisted] };
}

if (isMain(import.meta.url, process.argv[1])) runTaskScript("task-next", () => next(process.argv.slice(2)));
