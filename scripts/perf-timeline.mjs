// One run as a timeline (#789): a lane per session, subagent and background command, plus one for the
// person, each cut into back-to-back segments that say where the time went, and links saying what every
// wait was for. Offline and read-only over transcripts.
//
// No label, target or role carries transcript content: they are fixed words, or the subagent type.
import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { eachRecord, allRecords } from "../src/core/jsonl.mjs";
import { hashSession } from "../src/core/run-store.mjs";
import { contentText } from "../src/core/claude/transcripts.mjs";
import { lastUsageOf } from "../src/measure/depth-probe.mjs";
import { SYNTHETIC_MODEL, contextDepth } from "../src/core/pure/depth-bands.mjs";
import { PLUGIN_SCRIPT_RE, SCRIPT_DIR, isUserPrompt, loadAsOf, readSession, rowsAsOf, runSessions, unionWindows, withPluginPaths } from "./perf-mine.mjs";
import { shellHazards, shellSegments } from "./shell-words.mjs";
import { isTestRun, testWidth } from "./test-width.mjs";

const TRANSCRIPT_TYPES = new Set(["user", "assistant", "api-request", "attachment", "queue-operation"]);
const GATE_SCRIPTS = new Set(["capture-evidence", "task-verdict", "task-commit", "base-proof", "fix-round-gate"]);
const DRIVER_SCRIPT = "drive-execution";
// Drive rows are stamped to the second and the driver works between one row and the next, so rows this
// close are one unbroken drive.
const DRIVER_STEP_MS = 5000;
// A polling background command looks again within a minute or so: an end later than this after the work
// it is matched to means it was waiting for something else.
const BACKGROUND_POLL_DELAY_MAX_MS = 120_000;
const WAITING_FLAGS = new Set(["--await", "--wait"]);
const BEFORE_COMMAND = new Set(["do", "then", "else", "if", "elif", "while", "until", "!", "time", "nohup", "env"]);
const CI_RE = /^gh (run (watch|view|list)|pr checks)\b/;
const POLL_RE = /^(sleep\b|tail (.* )?-[a-zA-Z]*f\b)/;
// Builds and checks, which count with the test runs; what a test run is, test-width.mjs says.
const BUILD_RES = [
  /^(npm|pnpm|yarn|bun) (run )?(build|lint|typecheck|check)\b/,
  new RegExp(String.raw`^node ${SCRIPT_DIR}/(validate|ablate|[\w-]+-check)\.mjs\b`),
  /^(npx )?(tsc|eslint|playwright|make|mvn|gradle|gradlew|xcodebuild)\b/,
  /^(go|cargo|swift|dotnet|flutter) (build|vet|check|clippy)\b/,
];
const TOOL_LABELS = {
  Read: "read", Grep: "read", Glob: "read", Write: "edit", Edit: "edit", NotebookEdit: "edit",
  WebFetch: "web", WebSearch: "web", Agent: "agent launch", Task: "agent launch", Skill: "skill",
};
const DEVCYCLE_TOOLS = new Set(["Agent", "Task", "SendMessage", "SubagentHandback", "AskUserQuestion"]);
const BOOKKEEPING_PATH_RE = /(^|[\s"'=>/])\.devcycle\/|docs\/superpowers\/|plugins\/cache\/devcycle\//;
// What Claude Code names the failure in a reply it writes itself; any other failure is retried.
const FAILURE_LABELS = { usage_limit_reached: "usage limit", computer_slept: "computer asleep" };
const RETRIES = "API retries";
// Shell words that name a file or directory, and those that cannot be the repo's.
const PATH_WORD_RE = /\/|\.[A-Za-z]\w*$|^\.$/;
const OUTSIDE_REPO_RE = /^(~|\/dev\/|(\/private)?\/tmp\/|&)|\.claude\//;
const inRepo = (word) => PATH_WORD_RE.test(word) && !OUTSIDE_REPO_RE.test(word);
// A relative file a script fed to an interpreter names: its body is not among the command's words.
const QUOTED_FILE_RE = /["'](?![/~])[\w.-]+(\/[\w.-]+)+\.[A-Za-z]\w*["']/;

const commandOf = (words) => {
  let i = 0;
  while (i < words.length && (BEFORE_COMMAND.has(words[i]) || /^[A-Za-z_]\w*=/.test(words[i]))) i += 1;
  return words.slice(words[i] === "timeout" ? i + 2 : i);
};

// The devcycle scripts a command runs, each with the words of its own segment.
const pluginCalls = (segments) => segments.flatMap((words) => words.flatMap((word) => {
  const name = PLUGIN_SCRIPT_RE.exec(word)?.[1];
  return name ? [{ name, words }] : [];
}));

/** What a shell command spends its time on, as one fixed label. */
export function classifyCommand(command) {
  const typed = shellSegments(withPluginPaths(command));
  const segments = typed.map(commandOf);
  const scripts = pluginCalls(segments);
  if (scripts.some(({ words }) => words.some((w) => WAITING_FLAGS.has(w)))) return "poll";
  if (scripts.some(({ name }) => GATE_SCRIPTS.has(name))) return "gate";
  const lines = segments.map(([head = "", ...rest]) => [basename(head), ...rest].join(" "));
  if (lines.some((line) => CI_RE.test(line))) return "ci";
  // A test command quoted to a devcycle script is that script's argument, not a run.
  const testsOrBuilds = (line, i) => isTestRun(typed[i]) || BUILD_RES.some((re) => re.test(line));
  if (lines.some((line, i) => !PLUGIN_SCRIPT_RE.test(line) && testsOrBuilds(line, i))) return "tests and builds";
  if (lines.some((line) => POLL_RE.test(line))) return "poll";
  return scripts.length ? "devcycle script" : "other shell";
}

const flagOf = (words, flag) => {
  const at = words.indexOf(flag);
  return (at >= 0 ? words[at + 1] : words.find((w) => w.startsWith(`${flag}=`))?.slice(flag.length + 1)) ?? null;
};

function scriptOf(command) {
  const calls = pluginCalls(shellSegments(withPluginPaths(command)));
  const call =calls.find(({ name }) => GATE_SCRIPTS.has(name)) ?? calls[0];
  if (!call) return { script: null, task: null, phase: null };
  return { script: call.name, task: flagOf(call.words, "--task"), phase: flagOf(call.words, "--phase") };
}

// The record a devcycle script reads or writes for the model, for the scripts that name one.
const SCRIPT_RECORDS = {
  "capture-evidence": "evidence captures", "task-verdict": "verdict and gate proof", "task-commit": "verdict and gate proof", "base-proof": "verdict and gate proof", "fix-round-gate": "verdict and gate proof",
  "task-intake": "report intake", "task-dispatch": "briefs and dispatch files", "wave-setup": "wave setup file", "task-ledger": "ledger", "ledger-slot": "ledger",
  stamp: "state file", "handoff-mark": "handoff mark", "stage-boundary": "handoff mark","stage-log": "stage log", "plan-assemble": "plan work files", "plan-check": "plan work files", "spec-claims": "spec claims",
  "run-record": "run record", "lens-results": "findings files",
};
// task-next names no record of its own: the one it used is that of the step it says it took.
const STEP_RECORDS = { intake: SCRIPT_RECORDS["task-intake"], verdict: SCRIPT_RECORDS["task-verdict"] };
// The stores a call's path or command names, the first that matches.
const STORES = [
  [/\.devcycle\/reports\//, "report files"], [/\.devcycle\/findings\//, "findings files"], [/\.devcycle\/(briefs|dispatch)\//, "briefs and dispatch files"],
  [/\.devcycle\/state\.md/, "state file"], [/\.devcycle\/ledger\.md/, "ledger"], [/\.devcycle\/evidence\//, "evidence captures"],
  [/\.devcycle\/(spec-claims|spec-verified)/, "spec claims"], [/\.devcycle\/plan-work\//, "plan work files"], [/\.devcycle\/answers/, "answers"],
  [/\.devcycle\//, "other .devcycle files"], [/docs\/superpowers\//, "spec and plan documents"], [/plugins\/cache\/devcycle\//, "plugin files"],
];
const storeOf = (text) => STORES.find(([re]) => re.test(text))?.[1] ?? null;
const ABOUT_AGENTS = {
  Agent: "subagent dispatch prompts", Task: "subagent dispatch prompts", SendMessage: "messages between agents",
  SubagentHandback: "subagent hand-back reports", AskUserQuestion: "questions to the person",
};

// What a tool call's input is written about, and the record and devcycle script it names: fixed words only.
function writtenTo(name, input = {}, step = null) {
  const about = (what, record = null, script = null) => ({ about: what, record, script });
  if (ABOUT_AGENTS[name]) return about(ABOUT_AGENTS[name]);
  if (name === "Bash" || name === "Monitor") {
    const command = withPluginPaths(input.command ?? "");
    const script = PLUGIN_SCRIPT_RE.exec(command)?.[1];
    if (script) {
      const sub = script === "run-record" ? /run-record\.mjs["']?\s+([a-z][a-z-]+)/.exec(command)?.[1] : undefined;
      const record = script === "task-next" ? STEP_RECORDS[step] : SCRIPT_RECORDS[script];
      return about("devcycle script calls (their arguments)", record ?? null, sub ? `${script} ${sub}` : script);
    }
    const store = storeOf(command);
    return about(store ?? "other shell commands (code, git, search, builds)", store);
  }
  const store = storeOf(input.file_path ?? "");
  if (["Write", "Edit", "NotebookEdit"].includes(name)) return about(store ?? "repo files through Write and Edit", store);
  if (["Read", "Grep", "Glob"].includes(name)) return about("read and search calls", store);
  return about("other tools");
}

// The exit a capture's report line gave for the command it ran.
const captureExit = (content) => {
  const found = /^- (?:Before|After|Red): \S+ \(exit (\d+)\)/m.exec(contentText(content, ""));
  return found ? Number(found[1]) : null;
};

// The step a task-next call took, which its command line does not say: only the line it prints does.
// A verdict step still running as the call ends leaves its gate run to the call that returns it.
const nextStep = (content) => {
  let answer;
  try {
    answer = JSON.parse((contentText(content, "")).split("\n").findLast((line) => line.startsWith("{")));
  } catch {
    return null;
  }
  // Any answer can name a step left running; only a `wait` answer was spent on it.
  const running = answer?.action === "wait" && /^verdict of task ([\w.-]+)$/.exec(answer.running ?? "")?.[1];
  if (running) return { step: "verdict", task: null, unfinishedTask: running };
  if (answer?.step === "intake") return { step: "intake" };
  // `need-subject` is the one verdict answer with no step run behind it.
  if (answer?.step !== "verdict" || answer.action === "need-subject") return null;
  return { step: "verdict", task: /^[\w.-]+$/.exec(answer.task ?? "")?.[0] ?? null };
};

const toolLabel = (name, input) => {
  if (name === "Bash" || name === "Monitor") return classifyCommand(input?.command ?? "");
  return TOOL_LABELS[name] ?? (name.startsWith("mcp__") ? "mcp" : "other tool");
};

// Whether one command of a shell line reads or edits repo files. A reader named without a file reads a pipe.
function segmentTouchesRepo([head = "", ...rest]) {
  const operands = rest.filter((word) => word && !word.startsWith("-"));
  const lastFile = operands.length > 1 && inRepo(operands.at(-1));
  switch (basename(head)) {
    case "cat": case "head": case "tail": case "nl": case "wc": case "diff": case "ls": case "tee": return operands.some(inRepo);
    case "sed": case "awk": case "perl": return lastFile;
    case "grep": return rest.some((word) => /^-[a-zA-Z]*[rR]/.test(word)) ? !operands.some((word) => OUTSIDE_REPO_RE.test(word)) : lastFile;
    case "rg": case "find": return !operands.some((word) => OUTSIDE_REPO_RE.test(word));
    case "git": return ["diff", "show", "grep", "blame"].includes(rest[rest[0] === "-C" ? 2 : 0]);
    default: return false;
  }
}

function touchesRepo(command) {
  const segments = shellSegments(command).map(commandOf);
  if (segments.some(segmentTouchesRepo)) return true;
  if (command.includes("<<") && segments.some(([head]) => ["python", "python3", "node", "ruby"].includes(head)) && QUOTED_FILE_RE.test(command)) return true;
  // A file written from a heredoc or a print: the redirect's target is not among the segment's words.
  return segments.some(([head]) => ["cat", "echo", "printf"].includes(head))
    && shellHazards(command).some(({ kind, text }) => kind === ">" && inRepo(text.replace(/^[<>&|\s]+|["']/g, "")));
}

function targetOf(name, input = {}) {
  if (DEVCYCLE_TOOLS.has(name) || (name === "Skill" && String(input.skill ?? "").startsWith("devcycle:"))) return "bookkeeping";
  if (name === "Bash") {
    const command = withPluginPaths(input.command ?? "");
    if (PLUGIN_SCRIPT_RE.test(command) || BOOKKEEPING_PATH_RE.test(command)) return "bookkeeping";
    return touchesRepo(command) ? "code" : "other";
  }
  if (["Read", "Write", "Edit", "NotebookEdit", "Grep", "Glob"].includes(name)) return BOOKKEEPING_PATH_RE.test(input.file_path ?? "") ? "bookkeeping" : "code";
  return "other";
}

const tag = (text, name) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(text)?.[1] ?? null;
// A subagent's final report can reach its parent as a message from it, besides a task notification.
const handbackFrom = (origin) => (origin?.kind === "peer" && origin.handback ? origin.senderTaskId : null);
const taskIdOf = (name, result) => result?.backgroundTaskId ?? (name === "Monitor" ? result?.taskId : undefined);
// A subagent's transcript can hold no toolUseResult; the background task is then named only in the
// harness's own lines of the result.
const BACKGROUNDED_RE = /^(?:Command running in background with ID: |Command did not complete within its \d+s timeout and was moved to the background \(ID: |Monitor started \(task )([a-z0-9]+)/m;
const backgroundedIn = (content) => BACKGROUNDED_RE.exec(contentText(content, ""));
// What a background task's or agent's notice names.
const noteOf = (content) => {
  const text = contentText(content, "");
  const taskId = tag(text, "task-id");
  return taskId === null ? null : { taskId, status: tag(text, "status") };
};

const blocksOf = (rec) => (Array.isArray(rec.message?.content) ? rec.message.content : []);
const earliest = (values) => values.reduce((a, b) => Math.min(a, b), Infinity);
const latest = (values) => values.reduce((a, b) => Math.max(a, b), -Infinity);

// One transcript into its requests, tool calls, hooks and the events that end a gap.
function readTranscript(records, unknown) {
  const starts = new Map();
  const requests = new Map();
  const uses = new Map();
  const hooks = [];
  const anchors = [];
  const notices = [];
  const queued = [];
  const enqueues = [];
  const notes = [];
  const times = [];
  for (const rec of records) {
    if (!TRANSCRIPT_TYPES.has(rec.type)) continue;
    const ts = Date.parse(rec.timestamp ?? "");
    if (Number.isNaN(ts)) {
      unknown.add("timestamp");
      continue;
    }
    if (rec.type === "api-request") starts.set(rec.id, ts);
    else if (rec.type === "attachment") {
      const ms = rec.attachment?.durationMs;
      if (Number.isFinite(ms)) hooks.push({ start: ts - ms, end: ts, layer: "hooks", label: rec.attachment.hookEvent ?? "hook", meta: {} });
      const note = rec.attachment?.type === "queued_command" ? noteOf(rec.attachment.prompt) : null;
      if (note) queued.push({ ...note, ts });
    } else if (rec.type === "queue-operation") {
      const note = noteOf(rec.content);
      if (note && rec.operation === "enqueue") enqueues.push({ ...note, ts });
      else if (note && rec.operation === "remove") notices.push({ ...note, ts });
    } else if (rec.type === "assistant") {
      if (rec.message?.model === SYNTHETIC_MODEL) {
        if (rec.isApiErrorMessage) notes.push({ ts, label: FAILURE_LABELS[rec.apiError] ?? RETRIES });
        continue;
      }
      const key = rec.requestRef ?? `message ${rec.message?.id}`;
      const request = requests.get(key) ?? { ref: rec.requestRef, ids: [rec.message?.id, rec.requestId].filter(Boolean), blocks: [], meta: {} };
      requests.set(key, request);
      const billed = lastUsageOf(rec);
      Object.assign(request.meta, rec.message?.model && { model: rec.message.model }, rec.effort && { effort: rec.effort }, billed && { context: contextDepth(billed.usage) });
      const written = rec.message?.usage?.output_tokens;
      if (Number.isFinite(written)) request.outputTokens = Math.max(request.outputTokens ?? 0, written);
      for (const block of blocksOf(rec)) {
        const timing = block.type === "thinking" ? "thinkingDurationMs" : block.type === "tool_use" ? "toolInputStreamMs" : null;
        request.blocks.push({ ts, order: rec.apiBlockIndex ?? 0, block, timing, ms: timing ? rec[timing] : undefined });
        if (block.type === "tool_use") uses.set(block.id, { id: block.id, name: block.name, input: block.input, chars: block.chars ?? JSON.stringify(block.input ?? {}).length, inputMs: rec.toolInputStreamMs, start: ts });
      }
      times.push(ts);
    } else {
      const results = blocksOf(rec).filter((b) => b.type === "tool_result");
      if (results.length) {
        for (const result of results) {
          const use = uses.get(result.tool_use_id);
          if (!use) continue;
          const named = rec.toolUseResult === undefined && (use.name === "Bash" || use.name === "Monitor") ? backgroundedIn(result.content)?.[1] : null;
          // Claude Code names why a call did not go through. Only an interrupted one may have run.
          const refused = Boolean(rec.toolDenialKind) && rec.toolDenialKind !== "interrupted";
          Object.assign(use, { end: ts, refused, failed: result.is_error === true, exit: result.exit ?? captureExit(result.content), next: result.next ?? nextStep(result.content), result: named ? { backgroundTaskId: named } : rec.toolUseResult });
          anchors.push({ ts, kind: "result" });
          times.push(ts);
        }
      } else if (rec.origin?.kind === "task-notification" || handbackFrom(rec.origin)) {
        // Taken before the prompt rule: a hand-back is what a wait on the agent ends at.
        const sender = handbackFrom(rec.origin);
        const note = sender ? { taskId: sender } : noteOf(rec.message?.content);
        if (note) notices.push({ ...note, ts });
        anchors.push({ ts, kind: "notice", taskId: note?.taskId });
        times.push(ts);
      } else if (isUserPrompt(rec)) {
        anchors.push({ ts, kind: "prompt" });
        times.push(ts);
      }
    }
  }
  const failures = failuresOf(starts, [...requests.values()], notes);
  times.push(...failures.map((f) => f.ts));
  return { starts, requests: [...requests.values()], uses: [...uses.values()], hooks, anchors: anchors.sort((a, b) => a.ts - b.ts), notices, queued, enqueues, failures, times };
}

// Every request that got no reply and every failure Claude Code wrote in a reply's place, each named for
// what it waited on: a request by the failure that followed it before the next one was made.
function failuresOf(starts, requests, notes) {
  // With a reply that does not say which request it answers, none can be called unanswered.
  const answered = requests.every((r) => r.ref) ? new Set(requests.map((r) => r.ref)) : null;
  const attempts = answered ? [...starts].filter(([id]) => !answered.has(id)).map(([, ts]) => ts).sort((a, b) => a - b) : [];
  const named = attempts.map((ts, i) => ({ ts, label: notes.find((n) => n.ts >= ts && !(n.ts >= attempts[i + 1]))?.label ?? RETRIES }));
  return [...named, ...notes].sort((a, b) => a.ts - b.ts);
}

// One request's time cut by its blocks. A block that should carry a duration and does not, or a request
// of text alone, leaves the whole request undivided.
function modelPieces(start, { blocks, meta }, unknown) {
  const ordered = [...blocks].sort((a, b) => a.order - b.order || a.ts - b.ts);
  const end = latest(ordered.map((b) => b.ts));
  const piece = (from, to, label, extra) => ({ start: from, end: to, layer: "model", label, meta: { ...meta, ...extra } });
  const timed = ordered.filter((b) => b.timing);
  const missing = timed.filter((b) => !Number.isFinite(b.ms));
  for (const b of missing) unknown.add(b.timing);
  if (!timed.length || missing.length) return [piece(start, end, "undivided")];
  const pieces = [];
  let cursor = start;
  for (const [i, b] of timed.entries()) {
    const from = Math.min(b.ts, Math.max(cursor, b.ts - b.ms));
    if (from > cursor) pieces.push(piece(cursor, from, i === 0 ? "first byte" : "text"));
    const tool = b.block.type === "tool_use";
    pieces.push(piece(from, Math.max(from, b.ts), tool ? "tool input" : "thinking", tool ? { target: targetOf(b.block.name, b.block.input) } : {}));
    cursor = Math.max(cursor, b.ts);
  }
  if (end > cursor) pieces.push(piece(cursor, end, "text"));
  return pieces;
}

// A tool call as the segment source for its time; `mark` says what has yet to be resolved against the
// other lanes.
function callSource(call) {
  const source = { start: call.start, end: call.end, layer: "tools", label: call.label, meta: { target: targetOf(call.name, call.input) } };
  const agentId = call.result?.agentId;
  if (call.name === "AskUserQuestion") return { ...source, layer: "wait", label: "answer", meta: {}, mark: { kind: "person" } };
  if (call.label === "agent launch" && agentId && call.result.status !== "async_launched") return { ...source, mark: { kind: "agent", agentId } };
  if (call.movedTo) return { ...source, mark: { kind: "moved", taskId: call.movedTo } };
  if (call.label === "poll") return { ...source, mark: { kind: call.script === DRIVER_SCRIPT ? "driver" : "poll" } };
  if (call.waited) return { ...source, mark: { kind: "verdict" } };
  return source;
}

// The transcript's lane: at every moment the model request running, else the hook, else the tool call
// that ends last, else the gap, named by what ends it.
function layOut(records, { person, permissions, unknown }) {
  const walked = readTranscript(records, unknown);
  const { starts, requests, uses, hooks, anchors, failures, times } = walked;
  const pieces = [];
  const blind = new Set();
  const requestStarts = [];
  const requestEnds = [];
  // Per answered request, the ids a trace names it by and the time to its first byte, where that is set apart.
  const replies = [];
  for (const request of requests) {
    const start = starts.get(request.ref);
    if (start === undefined) {
      unknown.add(request.ref ? "api-request" : "requestRef");
      blind.add(earliest(request.blocks.map((b) => b.ts)));
      continue;
    }
    requestStarts.push(start);
    requestEnds.push(latest(request.blocks.map((b) => b.ts)));
    times.push(start);
    const cut = modelPieces(start, request, unknown);
    const firstByteMs = cut[0].label === "first byte" ? cut[0].end - cut[0].start : null;
    replies.push({ ids: request.ids, firstByteMs, model: request.meta.model ?? null, effort: request.meta.effort ?? null, outputTokens: request.outputTokens ?? null });
    pieces.push(...cut);
  }
  const calls = uses.filter((u) => u.end !== undefined).map((u) => {
    const taskId = taskIdOf(u.name, u.result);
    // A blocking command that Claude Code moved to the background gets a task id too, and its outcome
    // is not known to this call.
    const launched = taskId && (u.name === "Monitor" || u.input?.run_in_background === true);
    const script = !taskId && !u.refused && u.name === "Bash" ? scriptOf(u.input?.command ?? "") : { script: null, task: null, phase: null };
    const [from, to] = permissions.get(u.id) ?? [];
    const permit = [Math.max(from, u.start), Math.min(to, u.end)];
    const label = u.refused ? "refused call" : launched ? "background launch" : toolLabel(u.name, u.input);
    const took = script.script === "task-next" && u.next?.step === "verdict" ? u.next : null;
    return {
      ...u, label: took ? "gate" : label, width: testWidth(u.name === "Bash" ? u.input?.command ?? "" : ""), ...script, ...(took && { task: took.task, unfinishedTask: took.unfinishedTask, waited: label === "poll" }),
      ...(taskId && { exit: null }), ...(taskId && !launched && { movedTo: taskId, failed: null }),
      // The person's own dialog is their wait, not a permission one.
      ...(permit[1] > permit[0] && u.name !== "AskUserQuestion" && { permit }),
    };
  });
  // A call held up for permission runs only once that is given.
  const callSources = (call) => {
    if (!call.permit) return [callSource(call)];
    const [from, to] = call.permit;
    const { mark, ...held } = callSource({ ...call, end: from });
    return [held, { start: from, end: to, layer: "harness", label: "permission wait", meta: {} }, callSource({ ...call, start: to })];
  };

  const [first, last] = [earliest(times), latest(times)];
  const within = (items) => items.map((s) => ({ ...s, start: Math.max(s.start, first), end: Math.min(s.end, last) })).filter((s) => s.end > s.start);
  const layers = [within(pieces), within(hooks), within(calls.flatMap(callSources))];
  const stops = [...anchors.map((a) => a.ts), ...layers[0].map((s) => s.start), ...layers[2].map((s) => s.start)].sort((a, b) => a - b);
  const bounds = [...new Set([first, last, ...stops, ...failures.map((f) => f.ts), ...layers.flat().flatMap((s) => [s.start, s.end])])]
    .filter((t) => t >= first && t <= last).sort((a, b) => a - b);

  // A notice can arrive while the session is still shut out, so it leaves a failure standing.
  const triggers = anchors.filter((a) => a.kind !== "notice").map((a) => a.ts);
  // The failure a gap is waiting out at `from`: none that a later reply, result or prompt has left behind.
  const failureAt = (from) => {
    const since = latest([...requestEnds, ...triggers].filter((t) => t <= from));
    return failures.findLast((f) => f.ts <= from && f.ts >= since)?.label;
  };
  const gaps = new Map();
  const gapUpTo = (from, end) => {
    const ending = anchors.filter((a) => a.ts === end);
    // Up to a person's prompt the gap is theirs, one wait for the whole of it.
    const theirs = person && ending.some((a) => a.kind === "prompt");
    const failure = theirs ? undefined : failureAt(from);
    const key = `${end} ${failure ?? ""}`;
    if (gaps.has(key)) return gaps.get(key);
    const notice = ending.find((a) => a.kind === "notice");
    const requestStart = latest(requestStarts.filter((t) => t < end));
    const opened = anchors.findLast((a) => a.ts < end && a.ts > requestStart);
    const waiting = failure && { layer: "wait", label: failure, meta: {}, failed: true };
    let source = { layer: "unexplained", label: "unexplained", meta: {} };
    if (theirs) source = { layer: "wait", label: "prompt", meta: {}, mark: { kind: "person" } };
    else if (notice?.taskId) source = { ...(waiting || source), mark: { kind: "notice", taskId: notice.taskId } };
    else if (waiting) source = waiting;
    else if (opened && !blind.has(end)) source = { layer: "harness", label: `${opened.kind} to next request`, meta: {} };
    gaps.set(key, source);
    return source;
  };

  const spans = [];
  const queues = layers.map((items) => ({ items: items.sort((a, b) => a.start - b.start), next: 0, active: [] }));
  let stop = 0;
  for (let i = 0; i + 1 < bounds.length; i += 1) {
    const [from, to] = [bounds[i], bounds[i + 1]];
    for (const queue of queues) {
      while (queue.next < queue.items.length && queue.items[queue.next].start <= from) queue.active.push(queue.items[queue.next++]);
      queue.active = queue.active.filter((s) => s.end > from);
    }
    while (stop < stops.length && stops[stop] <= from) stop += 1;
    const covering = queues.find((q) => q.active.length)?.active.reduce((a, b) => (b.end > a.end ? b : a));
    const source = covering ?? gapUpTo(from, stops[stop] ?? last);
    if (spans.at(-1)?.source === source) spans.at(-1).end = to;
    else spans.push({ source, start: from, end: to });
  }

  // A wait cut in two by a hook belongs to its longest piece; a second wait would wait twice when replayed.
  // A call's other pieces stay that call, a gap's read as the harness around its hooks.
  const carrier = new Map();
  for (const span of spans) {
    const held = carrier.get(span.source);
    if (!held || span.end - span.start > held.end - held.start) carrier.set(span.source, span);
  }
  const segments = spans.map((span) => {
    const { layer, label, meta, mark } = span.source;
    if (mark && carrier.get(span.source) !== span) {
      const call = layer === "tools" || span.source.failed ? { layer, label, meta } : { layer: "harness", label: "between hooks", meta: {} };
      return { start: span.start, end: span.end, ...call };
    }
    const marked = mark ? { mark: { ...mark, start: span.source.start, end: span.source.end } } : {};
    return { start: span.start, end: span.end, layer, label, meta, ...marked };
  });
  // What each call's input was about, how long the model took to write it and how long the call then ran.
  const inputs = uses.map((u) => ({
    ...writtenTo(u.name, u.input, u.next?.step), chars: u.chars, ms: Number.isFinite(u.inputMs) ? u.inputMs : null, runMs: u.end === undefined ? null : u.end - u.start,
  }));
  return { ...walked, calls, replies, inputs, segments };
}

const endOf = (lane) => lane.segments.at(-1).end;
const link = (from, fromAt, to, toAt, kind, found = "recorded") => ({ from: { lane: from, at: fromAt }, to: { lane: to, at: toAt }, kind, found });

// A gap the person or the driver owns, split at the drive windows.
function splitByDrive([start, end], drive) {
  const pieces = [];
  let from = start;
  for (const [a, b] of drive) {
    if (b <= from || a >= end) continue;
    if (a > from) pieces.push({ start: from, end: a, driven: false });
    pieces.push({ start: Math.max(from, a), end: Math.min(end, b), driven: true });
    from = Math.min(end, b);
  }
  if (from < end) pieces.push({ start: from, end, driven: false });
  return pieces;
}

const handOver = ({ start, end }) => ({ start, end, layer: "harness", label: "driver hand-over", meta: {} });
const waitFor = (start, end, label, lane, delayMs, found = "recorded") => ({ start, end, layer: "wait", label, meta: {}, awaits: { lane, delayMs, found } });

/**
 * The run's lanes, the links between them, and the names of the source fields found missing.
 * @param {{ rows: object[], sessions: Array<{ sessionHash: string, driven: boolean, records: object[]|null, subagents: Array<{ agentId: string, records: object[] }> }> }} run
 * @param {{ spans?: object[] }} [trace] the run's trace export as perf-collect.mjs writes it, for the permission waits
 */
export function buildTimeline({ rows, sessions }, { spans = [] } = {}) {
  const unknown = new Set();
  const permissions = new Map(spans.filter((s) => s.name === "claude_code.tool.blocked_on_user" && s.start !== null && s.end !== null)
    .map((s) => [s.attrs.tool_use_id, [s.start, s.end]]));
  const drive = unionWindows(rows.filter((r) => r.kind === "drive")
    .map((r) => [Date.parse(r.startedAt), Date.parse(r.endedAt)]).filter(([a, b]) => b >= a)
    .map(([a, b]) => [a, b + DRIVER_STEP_MS])).map(([a, b]) => [a, b - DRIVER_STEP_MS]);
  if (sessions.some((s) => !s.records)) unknown.add("session transcript");

  const sessionLanes = sessions.filter((s) => s.records)
    .map((s) => ({ session: s, walked: layOut(s.records, { person: true, permissions, unknown }) }))
    .filter(({ walked }) => walked.segments.length)
    .sort((a, b) => a.walked.segments[0].start - b.walked.segments[0].start)
    .map(({ session, walked }, i) => ({ id: `session-${i + 1}`, kind: session.driven ? "driven" : "main", role: null, ...walked, session }));
  // A resumed agent keeps its id and writes a further transcript under the later session.
  const agentRecords = new Map();
  for (const { agentId, records } of sessionLanes.flatMap(({ session }) => session.subagents ?? [])) {
    agentRecords.set(agentId, (agentRecords.get(agentId) ?? []).concat(records));
  }
  const agentLanes = [...agentRecords]
    .map(([agentId, records]) => ({ id: `agent-${agentId}`, kind: "agent", role: null, ...layOut(records, { person: false, permissions, unknown }) }))
    .filter((lane) => lane.segments.length);

  const transcripts = [...sessionLanes, ...agentLanes];
  const enqueues = transcripts.flatMap((t) => t.enqueues).sort((a, b) => a.ts - b.ts);
  const enqueuedBy = (taskId, ts) => enqueues.findLast((e) => e.taskId === taskId && e.ts <= ts)?.ts;
  const lanes = new Map(transcripts.map((lane) => [lane.id, lane]));
  // What a notice at `ts` waited for: the lane's latest finished work or its enqueue, whichever is later,
  // since a resumed agent reports again and its report can come before its next enqueue.
  const finishedBy = (lane, taskId, ts) => {
    const done = latest([enqueuedBy(taskId, ts) ?? -Infinity, ...lane.segments.map((g) => g.end).filter((end) => end <= ts)]);
    return done === -Infinity ? endOf(lane) : done;
  };
  const links = [];
  const children = [];

  for (const parent of transcripts) {
    for (const call of parent.calls) {
      const { agentId, status } = call.result ?? {};
      const backgroundTaskId = taskIdOf(call.name, call.result);
      if (call.label === "agent launch" && agentId) {
        const child = lanes.get(`agent-${agentId}`);
        if (!child) {
          unknown.add("subagent transcript");
          continue;
        }
        child.role = call.input?.subagent_type ?? null;
        const ended = enqueuedBy(agentId, Infinity);
        if (ended > endOf(child)) child.segments.push({ start: endOf(child), end: ended, layer: "harness", label: "hand-back", meta: {} });
        children.push({ parent, child, call, taskId: agentId, returned: status === "async_launched" ? null : call.end });
      } else if (backgroundTaskId) {
        const own = [...enqueues, ...parent.notices].filter((e) => e.taskId === backgroundTaskId);
        const end = enqueuedBy(backgroundTaskId, Infinity) ?? own[0]?.ts;
        if (!(end > call.start)) {
          unknown.add("background task end");
          continue;
        }
        const label = toolLabel(call.name, call.input);
        const outcome = own.findLast((e) => e.status)?.status;
        const failed = outcome ? outcome !== "completed" : null;
        const script = scriptOf(call.input?.command ?? "");
        // The driver, or its watcher, run by a session that is not itself driven.
        const driver = parent.kind === "main" && script.script === DRIVER_SCRIPT;
        const mark = driver ? "driver" : label === "poll" && "poll";
        const from = call.permit && call.permit[1] < end ? call.permit[1] : call.start;
        const child = {
          id: `task-${backgroundTaskId}`, kind: "task", role: null, driver,
          segments: [
            ...(from > call.start ? [{ start: call.start, end: from, layer: "harness", label: "permission wait", meta: {} }] : []),
            { start: from, end, layer: "tools", label, meta: { target: targetOf(call.name, call.input) }, ...(mark && { mark: { kind: mark, start: from, end } }) },
          ],
          calls: [{ start: call.start, end, label, width: call.width, ...script, failed, exit: null, background: true }],
        };
        lanes.set(child.id, child);
        children.push({ parent, child, call, taskId: backgroundTaskId, returned: null });
      }
    }
  }

  for (const { parent, child, call, taskId, returned } of children) {
    links.push(link(parent.id, call.start, child.id, child.segments[0].start, "launch"));
    const deliveredIn = (list) => list.filter((n) => n.taskId === taskId).map((n) => n.ts);
    // A session mostly holds a notice beside the queued command, a subagent often only the latter.
    const noticed = deliveredIn(parent.notices);
    const delivered = returned !== null ? [returned] : noticed.length ? noticed : deliveredIn(parent.queued);
    const handBack = (at, found) => links.push(link(child.id, Math.min(finishedBy(child, taskId, at), at), parent.id, at, "handback", found));
    for (const at of delivered) handBack(at, "recorded");
    if (!delivered.length) {
      // With no record of the delivery, the queued result stands in. A parent that had ended by then got none.
      const at = enqueuedBy(taskId, Infinity) ?? endOf(child);
      if (at <= endOf(parent)) handBack(at, "inferred");
    }
  }

  const person = [];
  const ask = (lane, { start, end }, label, kinds, found) => {
    person.push({ start, end, layer: "person", label, meta: {} });
    links.push(link(lane, start, "person", start, kinds[0], found), link("person", end, lane, end, kinds[1], found));
  };
  const laneOfTask = (taskId) => lanes.get(`agent-${taskId}`) ?? lanes.get(`task-${taskId}`);
  const drivenLanes = sessionLanes.filter((lane) => lane.kind === "driven");
  // A stretch a session, or the driver's own command, spent on the driver: each driven session while it
  // runs, which no record names as waited for, and what `between` makes of the rest.
  const onDriver = (lane, [start, end], between) => {
    const pieces = [];
    let from = start;
    for (const session of drivenLanes) {
      const [a, b] = [Math.max(from, session.segments[0].start), Math.min(end, endOf(session))];
      if (b <= a) continue;
      if (a > from) pieces.push(...between(from, a));
      pieces.push(waitFor(a, b, "driven session", session.id, 0, "inferred"));
      links.push(link(session.id, b, lane.id, b, "session", "inferred"));
      from = b;
    }
    return from < end ? [...pieces, ...between(from, end)] : pieces;
  };
  const resolve = (lane, segment) => {
    const { mark, ...plain } = segment;
    if (!mark) return [plain];
    const { start, end } = plain;
    const delayFrom = (ts) => end - Math.min(ts, end);
    if (mark.kind === "person") {
      return splitByDrive([start, end], drive).flatMap((piece) => {
        if (!piece.driven) {
          ask(lane.id, piece, plain.label, ["question", "answer"], "recorded");
          return [waitFor(piece.start, piece.end, plain.label, "person", 0)];
        }
        // A driven session's own idle time is the driver's; an attended one's is spent on what the driver runs.
        return lane.kind === "main" ? onDriver(lane, [piece.start, piece.end], (a, b) => [handOver({ start: a, end: b })]) : [handOver(piece)];
      });
    }
    if (mark.kind === "driver" && (lane.kind === "main" || lane.kind === "task")) {
      // Outside the drive rows (a usage limit's reset, say) the command keeps its own label.
      return onDriver(lane, [start, end], (a, b) => splitByDrive([a, b], drive)
        .map((piece) => (piece.driven ? handOver(piece) : { ...plain, start: piece.start, end: piece.end })));
    }
    if (mark.kind === "notice") {
      const target = laneOfTask(mark.taskId);
      if (!target) return [plain];
      const ended = finishedBy(target, mark.taskId, end);
      // Done before the gap began: what is left is the delivery, or the failure the gap was waiting out.
      if (ended < start) return [plain.layer === "wait" ? plain : { ...plain, layer: "harness", label: "notice delivery" }];
      return [waitFor(start, end, target.kind === "agent" ? "agent" : "background task", target.id, delayFrom(ended))];
    }
    if (mark.kind === "agent") {
      const target = lanes.get(`agent-${mark.agentId}`);
      // Not the lane's end: a later session may have resumed the agent.
      return [target ? waitFor(start, end, "agent", target.id, delayFrom(finishedBy(target, mark.agentId, end))) : plain];
    }
    if (mark.kind === "moved") {
      const target = lanes.get(`task-${mark.taskId}`);
      return [target ? waitFor(start, end, plain.label, target.id, delayFrom(endOf(target))) : plain];
    }
    const ended = [...lanes.values()]
      // Strictly inside: two lanes ending together would otherwise wait for each other. So would a session
      // and the driver's command, which waits for that session.
      .filter((other) => other !== lane && other.kind !== "main" && !other.driver && endOf(other) > mark.start && endOf(other) < mark.end)
      .sort((a, b) => endOf(a) - endOf(b));
    if (mark.kind === "verdict") {
      // task-next starts the verdict at the first review it finds finished, and the gate runs from there.
      const review = ended.find((other) => /review/.test(other.role));
      const ready = review ? Math.min(endOf(review), end) : start;
      if (!(ready > start && ready < end)) return [plain];
      links.push(link(review.id, ready, lane.id, ready, "poll", "inferred"));
      return [waitFor(start, ready, "poll", review.id, 0, "inferred"), { ...plain, start: ready }];
    }
    const target = ended.at(-1);
    if (!target) return [plain];
    const done = Math.min(endOf(target), end);
    if (lane.kind === "task" && end - done > BACKGROUND_POLL_DELAY_MAX_MS) {
      const unknownFrom = (from) => ({ start: from, end, layer: "wait", label: "unknown wait", meta: {}, found: "inferred" });
      if (done <= start) return [unknownFrom(start)];
      links.push(link(target.id, done, lane.id, done, "poll", "inferred"));
      return [waitFor(start, done, "poll", target.id, 0, "inferred"), unknownFrom(done)];
    }
    links.push(link(target.id, done, lane.id, end, "poll", "inferred"));
    return [waitFor(start, end, "poll", target.id, delayFrom(done), "inferred")];
  };
  for (const lane of lanes.values()) lane.segments = lane.segments.flatMap((segment) => resolve(lane, segment));

  // Between sessions: the person's time, or the driver's inside a drive window. A session starts from the
  // earlier one that ends last; a driven one from the driven session the driver went straight on from,
  // else from the driver's own command when one is running.
  const drivers = [...lanes.values()].filter((lane) => lane.driver);
  let running = null;
  let lastDriven = null;
  for (const lane of sessionLanes) {
    const start = lane.segments[0].start;
    let before = running;
    if (lane.kind === "driven") {
      const straightOn = lastDriven && endOf(lastDriven) <= start && splitByDrive([endOf(lastDriven), start], drive).every((p) => p.driven);
      before = (straightOn ? lastDriven : drivers.find((d) => d.segments[0].start < start && start < endOf(d))) ?? running;
      if (!lastDriven || endOf(lane) > endOf(lastDriven)) lastDriven = lane;
    }
    if (before && start > endOf(before)) {
      const gap = [endOf(before), start];
      const pieces = splitByDrive(gap, drive);
      if (pieces.some((p) => p.driven)) {
        links.push(link(before.id, gap[0], lane.id, gap[0], "session", "inferred"));
        lane.segments.unshift(...pieces.map((piece) => {
          if (piece.driven) return handOver(piece);
          ask(lane.id, piece, "between sessions", ["session", "session"], "inferred");
          return waitFor(piece.start, piece.end, "between sessions", "person", 0, "inferred");
        }));
      } else {
        person.push({ start: gap[0], end: gap[1], layer: "person", label: "between sessions", meta: {} });
        links.push(link(before.id, gap[0], "person", gap[0], "session", "inferred"), link("person", gap[1], lane.id, gap[1], "session", "inferred"));
      }
    } else if (before) links.push(link(before.id, start, lane.id, start, "session", "inferred"));
    if (!running || endOf(lane) > endOf(running)) running = lane;
  }

  const all = [...(person.length ? [{ id: "person", kind: "person", role: null, segments: person.sort((a, b) => a.start - b.start), calls: [] }] : []), ...lanes.values()]
    .map(({ id, kind, role, segments, calls, replies, inputs }) => ({
      id, kind, role,
      segments: role ? segments.map((g) => ({ ...g, meta: { role, ...g.meta } })) : segments,
      calls: calls.map(({ id: toolUse, start, end, label, width, script, task, unfinishedTask, phase, failed, exit, background = false }) =>
        ({ id: toolUse, start, end, label, width: label === "tests and builds" ? width : null, script, task, ...(unfinishedTask && { unfinishedTask }), phase, failed, exit, background })),
      replies: replies ?? [],
      inputs: inputs ?? [],
    }));
  const segments = all.flatMap((lane) => lane.segments);
  return {
    runId: rows.find((r) => r.kind === "run")?.runId ?? null,
    start: segments.length ? earliest(segments.map((g) => g.start)) : null,
    end: segments.length ? latest(segments.map((g) => g.end)) : null,
    lanes: all, links, unknown: [...unknown].sort(),
  };
}

const noticeText = (note) => `<task-id>${note.taskId}</task-id>${note.status ? `<status>${note.status}</status>` : ""}`;

// A record reduced to what buildTimeline reads: a whole transcript of full records would not fit.
function slimRecord(rec) {
  const { type, timestamp } = rec;
  if (type === "api-request") return { type, timestamp, id: rec.id };
  if (type === "attachment") {
    const { durationMs, hookEvent, type: kind, prompt } = rec.attachment ?? {};
    const note = kind === "queued_command" ? noteOf(prompt) : null;
    if (note) return { type, timestamp, attachment: { type: kind, prompt: noticeText(note) } };
    return Number.isFinite(durationMs) ? { type, timestamp, attachment: { durationMs, hookEvent } } : null;
  }
  if (type === "queue-operation") {
    const note = noteOf(rec.content);
    return note ? { type, timestamp, operation: rec.operation, content: noticeText(note) } : null;
  }
  const { requestRef, requestId, apiBlockIndex, thinkingDurationMs, toolInputStreamMs, effort, isMeta, isApiErrorMessage, apiError, toolDenialKind } = rec;
  const out = { type, timestamp, requestRef, requestId, apiBlockIndex, thinkingDurationMs, toolInputStreamMs, effort, isMeta, isApiErrorMessage, apiError, toolDenialKind };
  if (rec.origin?.kind) {
    const { kind, handback, senderTaskId } = rec.origin;
    out.origin = { kind, handback, senderTaskId };
  }
  const content = rec.message?.content;
  const note = rec.origin?.kind === "task-notification" ? noteOf(content) : null;
  out.message = {
    id: rec.message?.id, model: rec.message?.model, usage: rec.message?.usage,
    content: !Array.isArray(content) ? (note ? noticeText(note) : typeof content === "string" ? "text" : undefined) : content.map((b) => {
      if (b?.type === "tool_use") {
        const { command, file_path, skill, subagent_type, run_in_background } = b.input ?? {};
        return { type: b.type, id: b.id, name: b.name, input: { command, file_path, skill, subagent_type, run_in_background }, chars: JSON.stringify(b.input ?? {}).length };
      }
      if (b?.type === "tool_result") return { type: b.type, tool_use_id: b.tool_use_id, is_error: b.is_error, content: backgroundedIn(b.content)?.[0], exit: captureExit(b.content), next: nextStep(b.content) };
      return { type: b?.type };
    }),
  };
  if (rec.toolUseResult && typeof rec.toolUseResult === "object") {
    const { agentId, status, backgroundTaskId, taskId } = rec.toolUseResult;
    out.toolUseResult = { agentId, status, backgroundTaskId, taskId };
  }
  return out;
}

/** One transcript reduced to what buildTimeline reads. */
export function loadTranscript(file) {
  const records = [];
  eachRecord(file, (rec) => {
    const slim = TRANSCRIPT_TYPES.has(rec?.type) ? slimRecord(rec) : null;
    if (slim) records.push(slim);
  });
  return records;
}

/**
 * A run record's rows and the transcripts of the sessions it names, as they read at `asOf` when that is
 * given. A session whose transcript is not found has `records: null`.
 * @param {{ runId: string, runsDir: string, env?: object, asOf?: number }} opts
 */
export function loadRun({ runId, runsDir, env = process.env, asOf }) {
  const record = (existsSync(runsDir) ? readdirSync(runsDir) : []).map((slug) => join(runsDir, slug, `${runId}.jsonl`)).find((file) => existsSync(file));
  if (!record) throw new Error(`no run ${runId} under ${runsDir}`);
  const rows = allRecords(record);
  const seen = rowsAsOf(rows, asOf);
  return { rows: seen, sessions: runSessions(seen, env, loadAsOf(loadTranscript, asOf)) };
}

/**
 * Session transcripts with no run record: one stage, `session`, over all of them.
 * @param {string[]} files
 */
export function loadSessions(files) {
  const sessions = files.map((file) => {
    if (!existsSync(file)) throw new Error(`no transcript ${file}`);
    return { sessionHash: hashSession(basename(file, ".jsonl")), driven: false, ...readSession(file, loadTranscript) };
  });
  const times = sessions.flatMap((s) => s.records.map((r) => Date.parse(r.timestamp ?? ""))).filter((t) => !Number.isNaN(t));
  const iso = (ms) => (times.length ? new Date(ms).toISOString() : null);
  const rows = [
    { kind: "run", runId: "sessions" },
    { kind: "stage", runId: "sessions", stage: "session", startedAt: iso(earliest(times)), endedAt: iso(latest(times)) },
  ];
  return { rows, sessions };
}

/** Minutes per lane kind and label, as markdown. */
export function renderTimeline(timeline) {
  const totals = new Map();
  for (const lane of timeline.lanes) {
    for (const g of lane.segments) {
      const key = [lane.kind, g.layer, g.label].join(" | ");
      totals.set(key, (totals.get(key) ?? 0) + g.end - g.start);
    }
  }
  return [
    `# devcycle timeline of run ${timeline.runId ?? "unknown"}`,
    "",
    "## Minutes summed over lanes, not critical-path time",
    "",
    "Lanes run side by side, and a wait covers the same time as the work it waits for.",
    "",
    "| Lane | Layer | Label | Minutes |",
    "| --- | --- | --- | --- |",
    ...[...totals].sort((a, b) => b[1] - a[1]).map(([key, ms]) => `| ${key} | ${(ms / 60_000).toFixed(1)} |`),
    "",
    `Missing from the source: ${timeline.unknown.join(", ") || "nothing"}.`,
  ].join("\n");
}
