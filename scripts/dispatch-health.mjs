#!/usr/bin/env node
// A dispatched subagent's health, read from files only, so the coordinator, the driver's watchdog and
// the drive band can tell a dispatch that is working from one that ended without its report or
// findings file. This module is the one writer of the `dispatch-ended` ledger event and the owner
// of its cap (references/resume.md § Resuming a wave's per-task position, **Retry caps**). Run as a CLI
// by the coordinator (`playbooks/executing-waves.md` § Per-task cycle), and as a library by the
// driver's watchdog, the drive band's progress builder, the dispatch guard (`briefedDispatch`) and the
// SubagentStop sensor, which also asks it
// whether to hold an implementer's early stop (`holdStop`, at most HOLD_CAP per dispatch record, counted in its `holds` / `heldAt`).
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { roleOfAgentType } from "./agent-role.mjs";
import { atomicWrite } from "./atomic-write.mjs";
import { claudeProjectsDir, contextDepth, lastUsageOf } from "./depth-probe.mjs";
import { briefPathFor, dispatchRecordPath, roundFindingsPath } from "./dispatch-paths.mjs";
import { isMain } from "./is-main.mjs";
import { eachRecord } from "../src/core/jsonl.mjs";
import { field } from "../src/core/pure/md-field-core.mjs";
import { ownScript } from "./own-script.mjs";
import { BASH_TIMEOUT_CEILING_MS } from "./platform-limits.mjs";
import { sleepSync } from "./sleep.mjs";
import { HelpRequest, UsageError, appendLedgerLine, parseLedgerLine, taskEntries, taskFlags, usageLine, workTreeRoot } from "./task-ledger.mjs";
import { provingTask } from "./verdict-step.mjs";
import { RUN_ID_SOURCE } from "../src/core/pure/run-id.mjs";

export const DISPATCH_ENDED = "dispatch-ended";
// One redispatch per role per task, counted across sessions: a second death of the same role on the
// same task is systematic, so it is the user's to decide.
export const DEATH_CAP = 1;
const ROLES = new Set(["implementer", "reviewer"]);

export const endedOutcome = (role) => `without output (${role})`;
export const endedRole = (outcome) => outcome.match(/^without output \((implementer|reviewer)\)$/)?.[1] ?? null;

// Counted by event and role, never by outcome prefix, so the missing-report and intake-bounce caps
// stay apart from this one.
export const deathsOf = (entries, role) =>
  entries.filter((e) => e.event === DISPATCH_ENDED && endedRole(e.outcome) === role).length;

export function deathRoute(entries, role) {
  if (!ROLES.has(role) || deathsOf(entries, role) > DEATH_CAP) return "needs-user";
  return `redispatch-${role}`;
}

// The line's ref is the dead dispatch's record, so a second writer — the driver's watchdog beside the
// session's own check — finds it and appends nothing. Two racing writers need not compute the same
// retry, so the check and the number are both taken under the ledger's lock.
export function recordDeath({ ledgerPath, task, role, round, recordPath }) {
  if (!ROLES.has(role)) throw new Error(`a dispatch-ended role is implementer or reviewer, got "${role}"`);
  appendLedgerLine(ledgerPath, { task, event: DISPATCH_ENDED, outcome: endedOutcome(role), ref: recordPath, round }, {
    recorded: (entries) => entries.some((e) => e.event === DISPATCH_ENDED && e.ref === recordPath),
  });
  return { next: deathRoute(taskEntries(ledgerPath, task), role) };
}


const LEDGER_REL = ".devcycle/ledger.md";
const STATE_REL = ".devcycle/state.md";
// A transcript silent this long, with no end and no tool call still inside its ceiling, is quiet: longer
// than the Bash tool's timeout ceiling (`bash-timeout-ceiling`, `references/platform-sources.md` § Facts), so a long gate run never reads quiet.
export const QUIET_MS = Number(process.env.DEVCYCLE_DISPATCH_QUIET_MS) || 15 * 60_000;
export const TOOL_CEILING_MS = Number(process.env.DEVCYCLE_DISPATCH_TOOL_CEILING_MS) || 11 * 60_000;
// A dispatch record this old with no transcript naming its brief: the Agent call never happened.
export const UNBOUND_MS = Number(process.env.DEVCYCLE_DISPATCH_UNBOUND_MS) || 2 * 60_000;
const IN_FLIGHT = { dispatched: "implementer", "review-round": "reviewer" };
const INTERRUPTED = /^\[Request interrupted by user/;
const FINAL_STOPS = new Set(["end_turn", "stop_sequence"]);
const BRIEF_IN_PROMPT = /\.devcycle\/briefs\/([A-Za-z0-9][A-Za-z0-9._-]*?)-(implementer|reviewer)(?:-round-(\d+))?\.md/;
const PROGRESS_IN_PROMPT = /\.devcycle\/progress\/([A-Za-z0-9][A-Za-z0-9._-]*)\.log/;
const MILESTONE = /^\S+ (\d+)\/(\d+) (.+)$/;

const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
};
const textOf = (content) =>
  typeof content === "string" ? content : Array.isArray(content) ? content.filter((b) => b?.type === "text").map((b) => b.text ?? "").join("\n") : "";
const isMessage = (r) => r?.type === "user" || r?.type === "assistant";

// <projects>/<slug> for a session, found by its id rather than derived from the checkout's path, whose
// escaping is Claude Code's to change.
export function sessionSlugDir(sessionId, env = process.env) {
  if (!/^[A-Za-z0-9-]+$/.test(sessionId ?? "")) return null;
  const projects = claudeProjectsDir(env);
  let slugs;
  try {
    slugs = readdirSync(projects);
  } catch {
    return null;
  }
  const slug = slugs.find((p) => existsSync(join(projects, p, `${sessionId}.jsonl`)) || existsSync(join(projects, p, sessionId)));
  return slug ? join(projects, slug) : null;
}

function sessionAgents(slugDir, sessionId) {
  const dir = join(slugDir, sessionId, "subagents");
  let files;
  try {
    files = readdirSync(dir);
  } catch {
    return [];
  }
  return files.filter((f) => /^agent-[0-9a-z]+\.jsonl$/.test(f)).map((f) => ({ agentId: f.slice(6, -6), file: join(dir, f) }));
}

// Binding needs only the dispatch prompt, so it stops at the first message record.
function firstMessage(file) {
  let first = null;
  try {
    eachRecord(file, (r) => {
      if (!isMessage(r)) return true;
      first = r;
      return false;
    });
  } catch {
    return null;
  }
  return first;
}

const metaOf = (file) => readJson(file.replace(/\.jsonl$/, ".meta.json"));
const metaFinished = (file) => metaOf(file)?.finished === true;
// null for an agent of another type, or one with no readable sidecar: its prompt alone says what it was sent.
const agentRole = (file) => roleOfAgentType(metaOf(file)?.agentType);

// How a recovery inventory names a tool call: a Bash command's first line, or an Agent dispatch's description.
function callSummary(name, input) {
  if (name === "Bash") return typeof input?.command === "string" ? input.command.split("\n")[0].trim() : "";
  if (name === "Agent" || name === "Task") return typeof input?.description === "string" ? input.description : "";
  return "";
}

// What the classifier and the recovery inventory need from a whole transcript. Its end, as Claude Code
// writes it (2.1.288–2.1.311): the tool_result of the closing SubagentHandback (`toolEndsTurn`), an
// interrupt marker (a denied tool call, or the session killed under it), or a final assistant message
// with no tool call — an API error message (a usage limit) among them. Hook attachments and a torn
// trailing line are skipped, so a call whose result line was torn reads pending. The last usage record is
// the model, effort and depth the dispatch actually runs on. `lastText` is what the agent itself said last;
// `envelope` is what it handed back: its closing SubagentHandback's message, else `lastText`.
// `endError` is the API error the transcript ends on, unlike `apiError`, which it may have recovered from.
export function readTranscript(file) {
  if (!existsSync(file)) return null;
  let first = null;
  let last = null;
  let lastTool = null;
  let apiError = null;
  let lastText = null;
  let usageRecord = null;
  const uses = [];
  const returned = new Set();
  eachRecord(file, (r) => {
    if (!isMessage(r)) return true;
    first ??= r;
    last = r;
    usageRecord = lastUsageOf(r) ? r : usageRecord;
    if (r.isApiErrorMessage === true) apiError = textOf(r.message?.content);
    else if (r.type === "assistant") lastText = textOf(r.message?.content).trim() || lastText;
    for (const b of Array.isArray(r.message?.content) ? r.message.content : []) {
      if (r.type === "assistant" && b?.type === "tool_use") {
        uses.push(b);
        if (typeof b.name === "string") lastTool = b.name;
      }
      if (r.type === "user" && b?.type === "tool_result") returned.add(b.tool_use_id);
    }
    return true;
  });
  const calls = uses.map((b) => {
    const name = typeof b.name === "string" ? b.name : "";
    return { id: String(b.id ?? ""), name, summary: callSummary(name, b.input), completed: returned.has(b.id) };
  });
  const pending = calls.findLast((c) => !c.completed);
  const handback = uses.findLast((b) => b.name === "SubagentHandback")?.input?.message;
  const envelope = typeof handback === "string" ? handback : lastText;
  const toolCalls = { toolUses: calls.length, lastTool, apiError, lastText, envelope, calls, pendingCall: pending ? { name: pending.name, summary: pending.summary } : null };
  const usage = usageRecord && {
    model: usageRecord.message.model, effort: typeof usageRecord.effort === "string" ? usageRecord.effort : null, tokens: contextDepth(usageRecord.message.usage),
  };
  const mtimeMs = statSync(file).mtimeMs;
  if (!first) return { firstStamp: null, prompt: "", ...toolCalls, endError: null, usage, terminal: false, pendingSince: null, mtimeMs, lastStamp: null };
  const blocks = Array.isArray(last.message?.content) ? last.message.content : [];
  const callsTool = blocks.some((b) => b?.type === "tool_use");
  const terminal = last.toolEndsTurn === true
    || (last.type === "user" && INTERRUPTED.test(textOf(last.message?.content).trim()))
    || (last.type === "assistant" && FINAL_STOPS.has(last.message?.stop_reason) && !callsTool);
  return {
    firstStamp: Date.parse(first.timestamp) || null, prompt: textOf(first.message?.content), ...toolCalls, usage, terminal,
    endError: last.isApiErrorMessage === true ? apiError : null,
    pendingSince: last.type === "assistant" && callsTool ? Date.parse(last.timestamp) || null : null, mtimeMs,
    lastStamp: Date.parse(last.timestamp) || null,
  };
}

export function transcriptState(t, { now, ended = false }) {
  if (ended || t.terminal) return "ended";
  if (t.pendingSince !== null && now - t.pendingSince < TOOL_CEILING_MS) return "running";
  return now - t.mtimeMs < QUIET_MS ? "running" : "quiet";
}

// This module's classification of one open dispatch record of a session that is not this one, for the
// resume path's uncontrolled-stop detection: an unbound record of an earlier session is an orphan of a
// cut-off, never live, so only a bound agent transcript that reads running counts. It never throws: an
// unreadable record or transcript is not running.
export function recordRunning(record, { env = process.env, now = Date.now() } = {}) {
  try {
    if (typeof record?.agentId !== "string" || !/^[0-9a-z]+$/.test(record.agentId) || record.endedAt) return false;
    const slugDir = sessionSlugDir(record.sessionId, env);
    if (!slugDir) return false;
    const file = join(slugDir, record.sessionId, "subagents", `agent-${record.agentId}.jsonl`);
    const t = readTranscript(file);
    return t !== null && transcriptState(t, { now, ended: metaFinished(file) }) === "running";
  } catch {
    return false;
  }
}

// Which task briefs a dispatch prompt names, and the first of them whose dispatch record still awaits an
// agent: this session's, not yet bound, ended or stopped. Of several retries the highest counts. An
// unreadable record or a missing directory counts as none.
export function briefedDispatch(root, prompt, { sessionId, role = null }) {
  const briefs = [...prompt.matchAll(new RegExp(BRIEF_IN_PROMPT, "g"))]
    .map(([path, task, briefRole, round = "0"]) => ({ path, task, role: briefRole, round: Number(round) }))
    .filter((b) => !role || b.role === role);
  const dir = join(root, ".devcycle/dispatch");
  const files = dispatchFiles(dir);
  for (const brief of briefs) {
    const prefix = `${brief.task}-${brief.role}-${brief.round}-`;
    const open = files
      .filter((f) => f.startsWith(prefix) && /^\d+\.json$/.test(f.slice(prefix.length)))
      .map((f) => ({ retry: Number.parseInt(f.slice(prefix.length), 10), record: readJson(join(dir, f)) }))
      .filter(({ record }) => record?.sessionId === sessionId && !record.agentId && !record.endedAt && !record.stopped)
      .sort((a, b) => b.retry - a.retry)[0];
    if (open) return { briefs, brief, record: open.record };
  }
  return { briefs, brief: null, record: null };
}

const owedPath = (task, role, round) => (role === "implementer" ? `.devcycle/reports/${task}.md` : roundFindingsPath(task, round));

// The owed file counts only when written since the dispatch started: a report from an earlier round is
// not this dispatch's.
function outputPresent(root, rec) {
  const path = join(root, owedPath(rec.task, rec.role, rec.round));
  return existsSync(path) && statSync(path).mtimeMs >= Date.parse(rec.record.startedAt);
}

// The in-flight task dispatches `keep` accepts: a task whose last ledger line is its dispatch, keyed, with
// a record. A record stamped `stopped` was ended by /devcycle:stop: neither in flight nor dead, so it spends
// no cap.
function openRecords(root, ledgerPath, keep) {
  const last = new Map();
  const text = existsSync(ledgerPath) ? readFileSync(ledgerPath, "utf8") : "";
  for (const entry of text.split("\n").map(parseLedgerLine).filter(Boolean)) last.set(entry.task, entry);
  return [...last.values()].flatMap((e) => {
    const role = IN_FLIGHT[e.event];
    if (!role || !e.key) return [];
    const [, , round, retry] = e.key.split("/").map(Number);
    const recordPath = dispatchRecordPath(e.task, role, round, retry);
    const record = readJson(join(root, recordPath));
    return record && keep(record) && !record.stopped ? [{ task: e.task, role, round, retry, recordPath, record }] : [];
  });
}

// This session's: an earlier session's are orphans of a cut-off, which the resume path redispatches
// uncapped (references/resume.md § Resuming a wave's per-task position).
const inFlightRecords = (root, ledgerPath, sessionId) => openRecords(root, ledgerPath, (record) => record.sessionId === sessionId);

// Every session's, for /devcycle:stop, which reports what a second terminal's cycle still has running.
export const cycleDispatches = (root, ledgerPath = join(root, LEDGER_REL)) => openRecords(root, ledgerPath, () => true);

// A transcript belongs to the record whose brief its dispatch prompt names, unless it is an agent of the
// other role, started at or after the record; the earliest such wins.
function matchRecord(rec, agents, claimed) {
  if (rec.record.agentId) return agents.find((a) => a.agentId === rec.record.agentId) ?? null;
  const brief = briefPathFor(rec.task, rec.role, rec.round);
  const startedMs = Date.parse(rec.record.startedAt);
  const hit = agents
    .filter((a) => !claimed.has(a.agentId) && (agentRole(a.file) ?? rec.role) === rec.role)
    .map((a) => ({ ...a, first: firstMessage(a.file) }))
    .filter((a) => a.first && Date.parse(a.first.timestamp) >= startedMs && textOf(a.first.message?.content).includes(brief))
    .sort((a, b) => Date.parse(a.first.timestamp) - Date.parse(b.first.timestamp))[0];
  return hit ?? null;
}

// The agent id is written back, so later calls read one file.
function bindRecord(root, rec, agents, claimed) {
  const hit = matchRecord(rec, agents, claimed);
  if (!hit || rec.record.agentId) return hit;
  rec.record = { ...rec.record, agentId: hit.agentId };
  atomicWrite(join(root, rec.recordPath), JSON.stringify(rec.record) + "\n");
  return hit;
}

// The task's implementer dispatches since the last one that wrote its report, newest first, so a next
// attempt can be told what they did. Read-only: a dead dispatch's record stays as it was left. They
// bind newest first, so that one which never launched is not given its successor's agent.
export function unfinishedAttempts({ root, ledgerPath = join(root, LEDGER_REL), task, env = process.env }) {
  const role = "implementer";
  const attempts = [];
  for (const e of taskEntries(ledgerPath, task).filter((e) => e.event === "dispatched" && e.key).reverse()) {
    const [, , round, retry] = e.key.split("/").map(Number);
    const record = readJson(join(root, dispatchRecordPath(task, role, round, retry)));
    const rec = { task, role, round, retry, record: { ...record, startedAt: record?.startedAt ?? e.stamp } };
    if (outputPresent(root, rec)) break;
    attempts.push(rec);
  }
  const claimed = new Set(attempts.map((a) => a.record.agentId).filter(Boolean));
  return attempts.map((rec) => {
    const { sessionId, agentId, startedAt } = rec.record;
    const slugDir = sessionSlugDir(sessionId, env);
    const agents = slugDir ? sessionAgents(slugDir, sessionId) : [];
    const agent = matchRecord(rec, agents, claimed);
    if (agent) claimed.add(agent.agentId);
    const neverLaunched = !agent && !agentId && agents.some((a) => firstMessage(a.file));
    return {
      round: rec.round, retry: rec.retry, startedAt,
      launched: agent ? true : neverLaunched ? false : null,
      transcript: agent ? readTranscript(agent.file) : null,
    };
  });
}

// The last well-formed `<stamp> <i>/<n> <what finished>` line of a progress log
// (references/delegation.md § Return envelopes, **Milestones**).
export function lastMilestone(text) {
  const line = text.split("\n").map((l) => l.match(MILESTONE)).filter(Boolean).at(-1);
  return line ? { i: Number(line[1]), n: Number(line[2]), text: line[3] } : null;
}

const progressIdOf = (file) => textOf(firstMessage(file)?.message?.content).match(PROGRESS_IN_PROMPT)?.[1] ?? null;

// Long non-task dispatches, found by the progress log their prompt names; in flight until the log's
// final milestone or the agent's end.
function progressDispatches(root, agents, claimed, now) {
  return agents.filter((a) => !claimed.has(a.agentId)).flatMap((a) => {
    const id = progressIdOf(a.file);
    if (!id) return [];
    const t = readTranscript(a.file);
    if (!t) return [];
    const logPath = join(root, ".devcycle/progress", `${id}.log`);
    const milestone = existsSync(logPath) ? lastMilestone(readFileSync(logPath, "utf8")) : null;
    const state = transcriptState(t, { now, ended: metaFinished(a.file) });
    if (state === "ended" || (milestone && milestone.i >= milestone.n)) return [];
    return [{ kind: "progress", id, agentId: a.agentId, state, elapsedMs: now - (t.firstStamp ?? now), toolUses: t.toolUses,
      sinceActivityMs: now - t.mtimeMs, lastTool: t.lastTool, milestone }];
  });
}

export function inFlight({ root, ledgerPath = join(root, LEDGER_REL), sessionId, env = process.env, now = Date.now() }) {
  const slugDir = sessionSlugDir(sessionId, env);
  const agents = slugDir ? sessionAgents(slugDir, sessionId) : [];
  const records = inFlightRecords(root, ledgerPath, sessionId);
  const claimed = new Set(records.map((r) => r.record.agentId).filter(Boolean));
  const tasks = records.map((rec) => {
    const agent = bindRecord(root, rec, agents, claimed);
    if (agent) claimed.add(agent.agentId);
    return { rec, agent };
  });
  const taskDispatches = tasks.map(({ rec, agent }) => {
    const base = {
      kind: "task", task: rec.task, role: rec.role, round: rec.round, retry: rec.retry, recordPath: rec.recordPath,
      agentId: agent?.agentId ?? null, elapsedMs: now - Date.parse(rec.record.startedAt), liveUnknown: 0,
      // An empty list from a located session cannot tell "the Agent call never happened" from "agents live elsewhere".
      transcriptsFound: agents.length > 0,
    };
    const t = agent ? readTranscript(agent.file) : null;
    if (!t) {
      // Agents started since this record that no in-flight record binds: any of them could be it. One
      // whose prompt names a progress log is a long non-task dispatch, so it is accounted for.
      const startedMs = Date.parse(rec.record.startedAt);
      const liveUnknown = agents.filter((a) => !claimed.has(a.agentId) && !progressIdOf(a.file)).filter((a) => {
        const u = readTranscript(a.file);
        return u && u.firstStamp !== null && u.firstStamp >= startedMs && transcriptState(u, { now, ended: metaFinished(a.file) }) !== "ended";
      }).length;
      return { ...base, state: "unbound", model: null, effort: null, tokens: null, toolUses: 0, sinceActivityMs: null, lastTool: null, envelope: null, liveUnknown, outputPresent: outputPresent(root, rec) };
    }
    const ended = Boolean(rec.record.endedAt) || metaFinished(agent.file);
    const state = !ended && heldInGrace(rec.record, t, now) ? "running" : transcriptState(t, { now, ended });
    return {
      ...base, model: t.usage?.model ?? null, effort: t.usage?.effort ?? null, tokens: t.usage?.tokens ?? null,
      toolUses: t.toolUses, sinceActivityMs: now - t.mtimeMs, lastTool: t.lastTool, envelope: t.envelope,
      state: state !== "ended" ? state : outputPresent(root, rec) ? "ended-with-output" : "ended-without-output",
    };
  });
  return [...taskDispatches, ...progressDispatches(root, agents, claimed, now)];
}

const OUTPUT_ACTION = (d) => (d.role === "implementer" ? "intake" : "verdict");
const WAIT_ACTIONS = {
  running: () => "wait",
  unbound: (d) => (d.outputPresent ? OUTPUT_ACTION(d) : "wait"),
  quiet: (d) => `stop-agent ${d.agentId}`,
  "ended-with-output": OUTPUT_ACTION,
};

// The coordinator's one call: each in-flight dispatch with what to do next. With `record`, a dispatch
// that is dead — ended without its output, unbound (its session's agent transcripts readable, none bound to it,
// its owed output absent) past UNBOUND_MS with no unaccounted live agent, or quiet and confirmed stopped
// (`stopped` names its task) — is recorded and routed. An unbound dispatch with its output present is
// routed on as ended-with-output, never recorded.
export function dispatchHealth({ root, ledgerPath = join(root, LEDGER_REL), sessionId, env = process.env, now = Date.now(), record = false, stopped = null }) {
  return inFlight({ root, ledgerPath, sessionId, env, now }).map((d) => {
    if (d.kind === "progress") return { ...d, action: "wait", recorded: false };
    const dead = d.state === "ended-without-output"
      || (d.state === "quiet" && stopped !== null && d.task === stopped)
      || (d.state === "unbound" && d.transcriptsFound && !d.outputPresent && d.elapsedMs >= UNBOUND_MS && d.liveUnknown === 0);
    if (!dead) return { ...d, action: WAIT_ACTIONS[d.state](d), recorded: false };
    if (!record) return { ...d, action: "record", recorded: false };
    const { next } = recordDeath({ ledgerPath, task: d.task, role: d.role, round: d.round, recordPath: d.recordPath });
    return { ...d, action: next, recorded: true };
  });
}

const mins = (ms) => `${Math.floor(Math.max(ms, 0) / 60_000)}m`;

export function formatDispatch(d) {
  const parts = [d.kind === "task" ? `task ${d.task} ${d.role} round ${d.round}` : `progress ${d.id}`, d.state];
  if (d.milestone) parts.push(`${d.milestone.i}/${d.milestone.n} ${d.milestone.text}`);
  parts.push(mins(d.elapsedMs), `${d.toolUses} tools`);
  if (d.sinceActivityMs !== null) parts.push(`idle ${mins(d.sinceActivityMs)}`);
  if (d.lastTool) parts.push(`last ${d.lastTool}`);
  return `${parts.join(" · ")} → ${d.action}${d.recorded ? " (recorded)" : ""}`;
}

const dispatchFiles = (dir) => {
  try {
    return readdirSync(dir).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
};

// The record an agent's transcript dispatched: found by the brief its prompt names and this session,
// the latest one started at or before the agent. A task agent's brief is the one of its own role: a
// reviewer's prompt may name the implementer's first.
function recordOfTranscript(root, sessionId, transcriptPath) {
  const first = firstMessage(transcriptPath);
  const own = agentRole(transcriptPath);
  const match = first && [...textOf(first.message?.content).matchAll(new RegExp(BRIEF_IN_PROMPT, "g"))]
    .find(([, , briefRole]) => !own || briefRole === own);
  if (!match) return null;
  const [, task, role, roundText = "0"] = match;
  const round = Number(roundText);
  const firstMs = Date.parse(first.timestamp);
  const dir = join(root, ".devcycle/dispatch");
  const hit = dispatchFiles(dir)
    .filter((f) => f.startsWith(`${task}-${role}-${round}-`))
    .map((f) => ({ f, record: readJson(join(dir, f)) }))
    .filter((x) => x.record?.sessionId === sessionId && Date.parse(x.record.startedAt) <= firstMs)
    .sort((a, b) => Date.parse(b.record.startedAt) - Date.parse(a.record.startedAt))[0];
  return hit ? { path: join(dir, hit.f), rec: { task, role, round, record: hit.record } } : null;
}

const stampEnd = (root, { path, rec }, agentId, now, extra = {}) => atomicWrite(path, JSON.stringify({
  ...rec.record, agentId: rec.record.agentId ?? agentId, endedAt: new Date(now).toISOString(), outputPresent: outputPresent(root, rec), ...extra,
}) + "\n");

// The SubagentStop sensor's merge (hooks/dispatch-sensor.mjs).
export function markEnded({ root, sessionId, transcriptPath, agentId = null, now = Date.now() }) {
  const hit = recordOfTranscript(root, sessionId, transcriptPath);
  if (!hit) return false;
  stampEnd(root, hit, agentId, now);
  return true;
}

const DISPATCH_FILE = /^(.+)-(implementer|reviewer)-(\d+)-\d+\.json$/;

// A record already bound to the agent, for one the coordinator's health check has read.
function recordOfAgent(root, sessionId, agentId) {
  const dir = join(root, ".devcycle/dispatch");
  for (const f of dispatchFiles(dir)) {
    const name = f.match(DISPATCH_FILE);
    const record = name && readJson(join(dir, f));
    if (record?.sessionId === sessionId && record.agentId === agentId)
      return { path: join(dir, f), rec: { task: name[1], role: name[2], round: Number(name[3]), record } };
  }
  return null;
}

// An end the stop caused. A subagent ended by TaskStop gets no SubagentStop, so /devcycle:stop's
// finalize calls this with only its id and the record binds through the session's transcripts; the
// sensor passes the transcript the hook input names.
export function markStopped({ root, sessionId, agentId, transcriptPath = null, env = process.env, now = Date.now() }) {
  const slugDir = transcriptPath ? null : sessionSlugDir(sessionId, env);
  const transcript = transcriptPath ?? (slugDir && join(slugDir, sessionId, "subagents", `agent-${agentId}.jsonl`));
  const hit = recordOfAgent(root, sessionId, agentId) ?? (transcript && recordOfTranscript(root, sessionId, transcript));
  if (!hit) return false;
  stampEnd(root, hit, agentId, now, { stopped: new Date(now).toISOString() });
  return true;
}

export const HOLD_CAP = 3;
export const HOLD_GRACE_MS = Number(process.env.DEVCYCLE_DISPATCH_HOLD_GRACE_MS) || 60_000;
const CAPTURE_PHASE = /capture-evidence\.mjs\b.*--phase[= ](before|after|red)\b/;
// A capture another task is running is not this task's to await.
const CAPTURE_TASK = /capture-evidence\.mjs\b.*--task[= ]["']?([^\s"']+)/;

// A hold the hook wrote after the transcript's last record covers the sub-second window before
// Claude Code appends its feedback; past the grace the transcript decides, so a hold the platform
// ignored never reads as running for ever.
function heldInGrace(record, t, now) {
  const heldMs = Date.parse(record?.heldAt);
  return Number.isFinite(heldMs) && t.lastStamp !== null && heldMs >= t.lastStamp && now - heldMs < HOLD_GRACE_MS;
}

export function holdReason({ task, holds, backgroundTasks = [] }) {
  const capture = backgroundTasks.find((b) => b?.status === "running" && typeof b.command === "string" && CAPTURE_PHASE.test(b.command)
    && b.command.match(CAPTURE_TASK)?.[1] === task);
  const head = `devcycle: task ${task}'s implementer stopped before writing ${owedPath(task, "implementer")} (hold ${holds} of ${HOLD_CAP}).`;
  if (!capture) return `${head} Finish the task and write the report, or write a report whose status says why you cannot.`;
  const phase = capture.command.match(CAPTURE_PHASE)[1];
  return `${head} Its ${phase} capture is still running: wait for it in the foreground with ` +
    `\`${ownScript("capture-evidence.mjs")} --await --task ${task} --phase ${phase}\`, ` +
    "rerun while it says still running, then finish the task and write the report.";
}

// The SubagentStop sensor's hold: an implementer stopping before its owed report is told to carry on,
// at most HOLD_CAP times per dispatch record. The count lives on the record, so the bound survives
// stop_hook_active staying true after the first block; setting agentId makes bindRecord's rewrite a no-op.
export function holdStop({ root, sessionId, transcriptPath, agentId = null, backgroundTasks = [], stopWindow = false, now = Date.now() }) {
  if (stopWindow) return { hold: false };
  const hit = recordOfTranscript(root, sessionId, transcriptPath);
  if (!hit || hit.rec.role !== "implementer" || outputPresent(root, hit.rec)) return { hold: false };
  const holds = (Number.isInteger(hit.rec.record.holds) ? hit.rec.record.holds : 0) + 1;
  if (holds > HOLD_CAP) return { hold: false };
  atomicWrite(hit.path, JSON.stringify({
    ...hit.rec.record, agentId: hit.rec.record.agentId ?? agentId, holds, heldAt: new Date(now).toISOString(),
  }) + "\n");
  return { hold: true, holds, reason: holdReason({ task: hit.rec.task, holds, backgroundTasks }) };
}

export function currentDispatchStartMs(root, task) {
  const dir = join(root, ".devcycle/dispatch");
  const starts = dispatchFiles(dir)
    .filter((f) => { const m = f.match(DISPATCH_FILE); return m && m[1] === task && m[2] === "implementer"; })
    .map((f) => Date.parse(readJson(join(dir, f))?.startedAt))
    .filter(Number.isFinite);
  return starts.length ? Math.max(...starts) : null;
}

// One --wait call stays 10 s under the Bash tool's ceiling, so a driven coordinator can wait
// inside its turn (playbooks/executing-waves.md § Per-task cycle) in bounded foreground calls.
export const WAIT_MAX_MS = BASH_TIMEOUT_CEILING_MS - 10_000;
export const WAIT_POLL_MS = Number(process.env.DEVCYCLE_DISPATCH_WAIT_POLL_MS) || 5_000;

// The `--wait` flag's milliseconds, or null when it is absent.
export function waitFlag(flags) {
  if (flags["--wait"] === undefined) return null;
  const waitMs = Number(flags["--wait"]);
  if (!(Number.isInteger(waitMs) && waitMs > 0 && waitMs <= WAIT_MAX_MS))
    throw new UsageError(`--wait takes milliseconds from 1 to ${WAIT_MAX_MS}, got "${flags["--wait"]}"`);
  return waitMs;
}

const needsActing = (dispatches) => !dispatches.length || dispatches.some((d) => d.action !== "wait");

// dispatchHealth, polled until `done` says so — by default once a dispatch needs acting on (an action
// other than `wait`) or none is in flight — or `waitMs` has passed, whichever comes first. `poll` is the
// pause between looks, or a function giving it after each look.
export function waitForDispatches({ waitMs, poll = WAIT_POLL_MS, clock = Date.now, sleep = sleepSync, done = needsActing, ...opts }) {
  const until = clock() + waitMs;
  for (;;) {
    const dispatches = dispatchHealth({ ...opts, now: clock() });
    if (done(dispatches) || clock() >= until) return dispatches;
    sleep(Math.min(typeof poll === "function" ? poll() : poll, until - clock()));
  }
}

// The run id the state file names, or null: task-next.mjs takes no call without one.
function stateRun(root) {
  try {
    return field(readFileSync(join(root, STATE_REL), "utf8"), "run")?.match(new RegExp(`^${RUN_ID_SOURCE}\\b`))?.[0] ?? null;
  } catch {
    return null;
  }
}

// The Stop sensor's hold for the live driver's own session (hooks/dispatch-sensor.mjs): a headless
// session that ends its turn exits about 600 s later and interrupts every running subagent
// (docs/platform-notes.md § (p)), so its turn may not end while a dispatch is still working — running,
// or not yet bound to its transcript inside UNBOUND_MS. A dispatch with anything to act on releases
// the turn: the coordinator acts on it, and a dead or quiet one is never held for ever. Nor may it end
// while the run's verdict step is still proving its commit: the step's verdict line has ended the
// reviewer's dispatch by then, and a turn that ends leaves nobody to read the result.
export function holdTurnEnd({ root, ledgerPath = join(root, LEDGER_REL), sessionId, env = process.env, now = Date.now() }) {
  const working = dispatchHealth({ root, ledgerPath, sessionId, env, now })
    .filter((d) => d.action === "wait" && (d.state === "running" || (d.state === "unbound" && d.elapsedMs < UNBOUND_MS)));
  const names = working.map((d) => (d.kind === "task" ? `task ${d.task} ${d.role}` : `progress ${d.id}`));
  const run = stateRun(root);
  const proving = provingTask(root, run);
  if (proving) names.push(`task ${proving} verdict`);
  if (!names.length) return { hold: false };
  const check = `\`${ownScript("dispatch-health.mjs")} --record --wait ${WAIT_MAX_MS}\``;
  const wait = run ? `\`${ownScript("task-next.mjs")} --run ${run} --wait ${WAIT_MAX_MS}\` (for a dispatch that is no plan task, ${check})` : check;
  return {
    hold: true,
    reason: `devcycle: this driven session still has ${names.join(", ")} in flight, and ending the turn now loses ${names.length === 1 ? "it" : "them"}. ` +
      `Wait inside the turn: run ${wait} under the Bash tool's \`timeout: ${BASH_TIMEOUT_CEILING_MS}\` and act on what it prints.`,
  };
}

const FLAGS = { "--record": "none", "--stopped": "value", "--json": "none", "--ledger": "value", "--wait": "value" };

function healthMain(argv) {
  try {
    const flags = taskFlags(argv, FLAGS, []);
    const sessionId = process.env.CLAUDE_CODE_SESSION_ID;
    if (!sessionId) throw new Error("CLAUDE_CODE_SESSION_ID is unset: cannot tell this session's dispatches from another's");
    const waitMs = waitFlag(flags);
    const root = workTreeRoot(process.cwd());
    const opts = { root, ledgerPath: flags["--ledger"] ?? join(root, LEDGER_REL), sessionId, record: Boolean(flags["--record"]), stopped: flags["--stopped"] ?? null };
    const dispatches = waitMs === null ? dispatchHealth(opts) : waitForDispatches({ ...opts, waitMs });
    if (flags["--json"]) console.log(JSON.stringify({ ok: true, sessionId, dispatches }));
    else console.log(dispatches.length ? dispatches.map(formatDispatch).join("\n") : "no dispatch in flight");
  } catch (err) {
    if (err instanceof HelpRequest) {
      console.log(usageLine("dispatch-health", err.usage));
      return;
    }
    console.error(`dispatch-health: ${err.message}`);
    process.exit(err instanceof UsageError ? 2 : 1);
  }
}

if (isMain(import.meta.url, process.argv[1])) healthMain(process.argv.slice(2));
