// A stand-in for the `claude` CLI that tests/unit/drive-execution.test.mjs,
// drive-execution-sessions.test.mjs, drive-past-execution.test.mjs and drive-resilience.test.mjs hand the driver through
// `--claude`; it never calls a model.
// Each invocation plays the next step of the JSON array named by STUB_CLAUDE_SCENARIO — editing the
// state file, the ledger and drive-stop.json the way a driven session would, and printing
// stream-json events — and first appends what it was given (its argv, whether DEVCYCLE_NESTED_RUN
// reached it, its pid, the DEVCYCLE_DRIVE_TOKEN it was handed, the CLAUDE_CODE_EFFORT_LEVEL override
// that sets its effort (`effort`) and any CLAUDE_EFFORT, which Claude Code only outputs and never
// reads (`outputEffort`), the drive lock's tokenHash at that moment, and its clock reading) to the
// JSONL file named by STUB_CLAUDE_CALLS.
//
// A step's keys, all optional: `plugins` (the init event's list; default devcycle only),
// `pluginErrors`, `ledger` (lines appended after a `- [<stamp>] ` prefix), `files` ({ path: text }
// written under the checkout, directories made as needed), `commit` (a subject, under which every
// tracked change in the throwaway repository is committed), `checklist` (rewrites the state's
// `- checklist:` row), `stage` (rewrites the state's `- stage:` row), `stop` ({ reason, detail } written as drive-stop.json), `rateLimitInSec`
// (a rejected rate_limit_event resetting that many seconds from now),
// `rateLimitNoReset` (a rejected rate_limit_event that names no reset time; either ends with an error
// result, as a session a usage limit stopped does, unless `isError` is false), `result`, `isError`,
// `resultFields` (spread over the result event, so they can override its `result` and `is_error`),
// `costUsd`, `denials`, `usage` (the assistant event's usage block), `model` (its `message.model`), `messageId` and `repeat` (that
// event's message id, and how many times it is streamed, as Claude Code streams one event per
// content block), `toolUseId` (the id of that event's `tool_use` block) and `toolResult` (a main-thread
// `user` event carrying that call's `tool_result` follows it), `pauseAfterWritesMs` (wait that long
// after the step's file writes, before its next event), `hangMs` (wait before the result event),
// `hangUntil` (a path: that wait ends once the file exists, `hangMs` then being its cap),
// `hangAfterResultMs` (stay alive and silent after it), `noResult` (exit without a result event, as a
// crashed session does), `noInit` (exit before even the init event, as a `claude` that fails at
// startup does; exit code 1 unless `exitCode` says otherwise), `exitCode`, `synthetic` (after the tool
// use, one `<synthetic>` assistant event with an all-zero usage block, as an API-error turn writes) and
// `events` (an array of raw stream-json events, emitted as given).
//
// A step plays in this order: the init event; its `tool_use` event(s) when it sets `toolUseId`, since
// in a real session the main-thread tool call is already pending while it writes the ledger; the file
// writes (`ledger`, `files`, `commit`, `checklist`, `stage`, `stop`) and `pauseAfterWritesMs`; the rate-limit events; the `assistant`
// event(s) when it sets no `toolUseId`; the `tool_result` event when `toolResult` is set; the `events`, in
// order; the result.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

// The driver's injected clock (DEVCYCLE_DRIVE_CLOCK_FILE), so a limit's reset and the call log are
// stamped on the same clock the driver waits on.
function clockNow() {
  try {
    const text = readFileSync(process.env.DEVCYCLE_DRIVE_CLOCK_FILE ?? "", "utf8").trim();
    if (/^\d+$/.test(text)) return Number(text);
  } catch {
    // No clock file: the real clock.
  }
  return Date.now();
}

// `claude plugin list --json`, which the driver runs once before its first session: answered from
// STUB_CLAUDE_PLUGIN_LIST outside the scenario, so it neither plays a step nor lands in the call log.
if (process.argv[2] === "plugin" && process.argv[3] === "list") {
  process.stdout.write(process.env.STUB_CLAUDE_PLUGIN_LIST ?? "[]");
  process.exit(0);
}

const steps = JSON.parse(readFileSync(process.env.STUB_CLAUDE_SCENARIO, "utf8"));
const callsPath = process.env.STUB_CLAUDE_CALLS;
const n = existsSync(callsPath) ? readFileSync(callsPath, "utf8").split("\n").filter(Boolean).length : 0;
const step = steps[Math.min(n, steps.length - 1)] ?? {};
const argv = process.argv.slice(2);
let lockTokenHash = null;
try {
  lockTokenHash = JSON.parse(readFileSync(join(".devcycle", "drive.lock"), "utf8")).tokenHash ?? null;
} catch {
  // No lock: a dry run, or a test that drives without one.
}
appendFileSync(callsPath, JSON.stringify({ argv, nested: "DEVCYCLE_NESTED_RUN" in process.env, pid: process.pid,
  token: process.env.DEVCYCLE_DRIVE_TOKEN ?? null, driverVersion: process.env.DEVCYCLE_DRIVER_PLUGIN_VERSION ?? null, effort: process.env.CLAUDE_CODE_EFFORT_LEVEL ?? null,
  outputEffort: process.env.CLAUDE_EFFORT ?? null, lockTokenHash, clock: clockNow() }) + "\n");
if (step.noInit) process.exit(step.exitCode ?? 1);

const prompt = argv[argv.indexOf("-p") + 1] ?? "";
const statePath = prompt.match(/--drive (\S+)/)?.[1];
const emit = (event) => process.stdout.write(JSON.stringify({ session_id: `stub-session-${n + 1}`, ...event }) + "\n");

emit({
  type: "system",
  subtype: "init",
  plugins: step.plugins ?? [{ name: "devcycle", version: "0.0.0-stub" }],
  ...(step.pluginErrors ? { plugin_errors: step.pluginErrors } : {}),
});
const emitToolUse = () => {
  const usage = step.usage ?? { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 60000 };
  for (let i = 0; i < (step.repeat ?? 1); i++)
    emit({
      type: "assistant",
      parent_tool_use_id: null,
      message: { ...(step.messageId ? { id: step.messageId } : {}), ...(step.model ? { model: step.model } : {}), content: [{ type: "tool_use", name: "Bash", ...(step.toolUseId ? { id: step.toolUseId } : {}) }], usage },
    });
};
if (step.toolUseId) emitToolUse();
for (const line of step.ledger ?? []) appendFileSync(join(".devcycle", "ledger.md"), `- [2026-10-08T00:00:00Z] ${line}\n`);
for (const [path, text] of Object.entries(step.files ?? {})) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
if (step.commit) execFileSync("git", ["commit", "-qam", step.commit], { stdio: "ignore" });
const setRow = (name, value) =>
  writeFileSync(statePath, readFileSync(statePath, "utf8").replace(new RegExp(`^- ${name}: .*$`, "m"), () => `- ${name}: ${value}`));
if (step.checklist) setRow("checklist", step.checklist);
if (step.stage) setRow("stage", step.stage);
if (step.stop)
  writeFileSync(
    join(".devcycle", "drive-stop.json"),
    JSON.stringify({ stage: "execution", stamp: "2026-10-08T00:00:00Z", sessionHash: "0".repeat(64), ...step.stop }),
  );
if (step.pauseAfterWritesMs) await new Promise((r) => setTimeout(r, step.pauseAfterWritesMs));
if (step.rateLimitInSec !== undefined)
  emit({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Math.floor(clockNow() / 1000) + step.rateLimitInSec } });
if (step.rateLimitNoReset) emit({ type: "rate_limit_event", rate_limit_info: { status: "rejected" } });
if (!step.toolUseId) emitToolUse();
if (step.synthetic)
  emit({
    type: "assistant",
    parent_tool_use_id: null,
    message: { model: "<synthetic>", content: [{ type: "text", text: "API Error" }], usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } },
  });
if (step.toolUseId && step.toolResult)
  emit({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: step.toolUseId }] } });
for (const event of step.events ?? []) emit(event);

const finish = () => {
  process.exitCode = step.exitCode ?? 0;
  if (step.noResult) return;
  const isError = step.isError ?? (step.rateLimitInSec !== undefined || Boolean(step.rateLimitNoReset));
  emit({
    type: "result",
    subtype: isError ? "error_during_execution" : "success",
    is_error: isError,
    result: step.result ?? "done",
    total_cost_usd: step.costUsd ?? 0.01,
    ...step.resultFields,
    permission_denials: Array.from({ length: step.denials ?? 0 }, () => ({ tool_name: "Bash" })),
  });
  if (step.hangAfterResultMs) setTimeout(() => {}, step.hangAfterResultMs);
};
if (step.hangUntil) {
  const end = Date.now() + step.hangMs;
  const poll = () => (existsSync(step.hangUntil) || Date.now() >= end ? finish() : setTimeout(poll, 25));
  poll();
} else if (step.hangMs) setTimeout(finish, step.hangMs);
else finish();
