// One small run, in seconds from T0: a session launches an agent, asks a question while it works, then waits for
// a background gate; a second, driven session follows after a gap no driver covers.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { hashSession } from "../../scripts/run-record.mjs";

export const T0 = Date.parse("2026-12-10T10:00:00Z");
export const s = (sec) => T0 + sec * 1000;
export const iso = (sec) => new Date(s(sec)).toISOString();
export const PLUGIN = "/opt/claude/plugins/cache/devcycle/devcycle/0.41.9";

export const prompt = (sec, text = "go") => ({ type: "user", timestamp: iso(sec), message: { role: "user", content: text } });
export const req = (sec, id) => ({ type: "api-request", timestamp: iso(sec), id });
const block = (sec, ref, idx, content, extra) => ({ type: "assistant", timestamp: iso(sec), requestRef: ref, apiBlockIndex: idx, message: { id: `m-${ref}`, role: "assistant", model: "claude-sonnet-5-6", content: [content] }, ...extra });
export const think = (sec, ref, idx, ms) => block(sec, ref, idx, { type: "thinking", thinking: "" }, ms === undefined ? {} : { thinkingDurationMs: ms });
export const said = (sec, ref, idx = 0) => block(sec, ref, idx, { type: "text", text: "secret words" });
export const use = (sec, ref, idx, id, name, input, ms) => block(sec, ref, idx, { type: "tool_use", id, name, input }, { toolInputStreamMs: ms });
export const res = (sec, id, toolUseResult) => ({ type: "user", timestamp: iso(sec), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] }, toolUseResult });
const note = (taskId) => `<task-notification>\n<task-id>${taskId}</task-id>\n</task-notification>`;
export const enqueued = (sec, taskId) => ({ type: "queue-operation", operation: "enqueue", timestamp: iso(sec), content: note(taskId) });
export const notified = (sec, taskId) => ({ type: "user", timestamp: iso(sec), origin: { kind: "task-notification" }, message: { role: "user", content: note(taskId) } });

export const AGENT = [
  prompt(7), req(8, "a1"), use(20, "a1", 0, "b1", "Bash", { command: "npm test" }, 1000), res(90, "b1"),
  req(91, "a2"), said(100, "a2"),
];
export const MAIN = [
  prompt(0),
  req(1, "r1"), use(5, "r1", 0, "launch", "Agent", { subagent_type: "devcycle:implementer" }, 3000), res(6, "launch", { status: "async_launched", agentId: "ag1" }),
  req(7, "r2"), use(10, "r2", 0, "ask", "AskUserQuestion", {}, 2000), res(60, "ask"),
  req(61, "r3"), said(64, "r3"),
  enqueued(100, "ag1"), notified(102, "ag1"),
  req(103, "r4"), use(106, "r4", 0, "bg", "Bash", { command: `node ${PLUGIN}/scripts/capture-evidence.mjs --task 1`, run_in_background: true }, 2000), res(107, "bg", { backgroundTaskId: "t1" }),
  req(108, "r5"), said(110, "r5"),
  enqueued(200, "t1"), notified(201, "t1"),
  req(202, "r6"), said(205, "r6"),
];
export const DRIVEN = [prompt(230), req(231, "d1"), said(240, "d1")];
export const ROWS = [
  { kind: "run", runId: "r1", pluginVersion: "0.41.9" },
  { kind: "stage", runId: "r1", stage: "execution", startedAt: iso(0), endedAt: iso(240) },
];
export const RUN = {
  rows: ROWS,
  sessions: [
    { sessionHash: "h1", driven: false, records: MAIN, subagents: [{ agentId: "ag1", records: AGENT }] },
    { sessionHash: "h2", driven: true, records: DRIVEN, subagents: [] },
  ],
};
export const only = (records) => ({ rows: ROWS, sessions: [{ sessionHash: "h1", driven: false, records, subagents: [] }] });

export const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";

/** Writes `sessions` ({ name: { records, agents } }) under a transcript project directory. */
export function writeTranscripts(project, sessions) {
  mkdirSync(project, { recursive: true });
  for (const [name, { records, agents = {} }] of Object.entries(sessions)) {
    writeFileSync(join(project, `${name}.jsonl`), jsonl(records));
    for (const [agentId, work] of Object.entries(agents)) {
      mkdirSync(join(project, name, "subagents"), { recursive: true });
      writeFileSync(join(project, name, "subagents", `agent-${agentId}.jsonl`), jsonl(work));
    }
  }
}

const stageRow = (stage, from, to) => ({ kind: "stage", stage, startedAt: iso(from), endedAt: iso(to) });
const sessionRow = (name, driven) => ({ kind: "session", sessionHash: hashSession(name), driven });
const runRow = (runId, startedAt) => ({ kind: "run", runId, pluginVersion: "0.41.9", claudeCodeVersion: "2.1.358", startedAt });
/** The rows of the finished run `r1`: two stages of 200 s and 40 s over the two sessions above. */
export const FINISHED = [
  runRow("r1", iso(0)), sessionRow("s-one", false), sessionRow("s-two", true),
  stageRow("execution", 0, 200), stageRow("finish", 200, 240),
  { kind: "workload", insertions: 100, deletions: 20, filesChanged: 3 },
  { kind: "plan-stats", tasks: 2 },
  { kind: "verdict", taskId: "1", round: 1, blockingCount: 1 },
  { kind: "event", event: "review-reject", culprit: "plan", ts: iso(30) },
  { kind: "event", event: "spec-review", result: "fail", ts: iso(20) },
];
export const SESSIONS = { "s-one": { records: MAIN, agents: { ag1: AGENT } }, "s-two": { records: DRIVEN } };

/** Run records and transcripts where `mine` looks for them: `r1` finished, `r2` not, `r3` started much later. */
export function runStore(prefix = "perf-store-") {
  const home = makeTempDir(prefix);
  const runs = join(home, "runs", "devcycle-cc59abf5");
  mkdirSync(runs, { recursive: true });
  writeFileSync(join(runs, "r1.jsonl"), jsonl(FINISHED));
  writeFileSync(join(runs, "r2.jsonl"), jsonl([runRow("r2", iso(0)), sessionRow("s-one", false), stageRow("execution", 0, 200)]));
  writeFileSync(join(runs, "r3.jsonl"), jsonl([runRow("r3", iso(90_000)), sessionRow("s-one", false), stageRow("finish", 90_000, 90_100)]));
  writeTranscripts(join(home, "config", "projects", "-repo"), SESSIONS);
  return { home, runsDir: join(home, "runs"), configDir: join(home, "config"), env: { ...process.env, CLAUDE_CONFIG_DIR: join(home, "config") } };
}
