#!/usr/bin/env node
// The context-depth probe: one transcript's last usage record measured against the observed model's
// window, and the reset rule's answer for it. The depth gate calls this file directly so it no longer
// loads doctor's import closure; `doctor.mjs --depth` stays as an adapter over the same functions.
// It also owns the handoff mark lines, their format and parsing, and the per-stage turn count read from them.

// No docs page describes the session transcript, so this list owns the undocumented fields devcycle
// reads, checked by key presence in transcripts the installed Claude Code wrote.
// type — depth-probe.mjs, request-collapse.mjs, dispatch-health.mjs, doctor.mjs, dream.mjs, drive-execution.mjs, drive-watcher.mjs, run-conditions.mjs
// timestamp — depth-probe.mjs, dispatch-health.mjs, doctor.mjs, dream.mjs, drive-watcher.mjs
// cwd — depth-probe.mjs, dream.mjs
// sessionId — doctor.mjs
// agentId — doctor.mjs
// requestId — depth-probe.mjs, request-collapse.mjs, perf-timeline.mjs
// isSidechain — depth-probe.mjs, request-collapse.mjs, doctor.mjs, session-end.mjs, drive-watcher.mjs, run-conditions.mjs
// toolEndsTurn — dispatch-health.mjs
// effort — dispatch-health.mjs, drive-watcher.mjs, run-conditions.mjs, perf-timeline.mjs
// attributionSkill — doctor.mjs, dream.mjs
// attributionAgent — doctor.mjs
// message — depth-probe.mjs, request-collapse.mjs, dispatch-health.mjs, doctor.mjs, dream.mjs, drive-execution.mjs, drive-watcher.mjs, run-conditions.mjs
// message.id — depth-probe.mjs, request-collapse.mjs, drive-execution.mjs, drive-watcher.mjs, perf-timeline.mjs
// message.role — dream.mjs
// message.model — depth-probe.mjs, request-collapse.mjs, dispatch-health.mjs, doctor.mjs, drive-execution.mjs, drive-watcher.mjs, run-conditions.mjs, perf-timeline.mjs
// message.stop_reason — dispatch-health.mjs
// message.content — depth-probe.mjs, request-collapse.mjs, dispatch-health.mjs, doctor.mjs, dream.mjs, drive-execution.mjs, session-end.mjs, perf-timeline.mjs
// message.usage — depth-probe.mjs, request-collapse.mjs, dispatch-health.mjs, doctor.mjs, drive-execution.mjs, drive-watcher.mjs, perf-timeline.mjs
// usage.input_tokens — depth-bands.mjs, pricing.mjs
// usage.output_tokens — pricing.mjs, request-collapse.mjs, drive-execution.mjs, perf-timeline.mjs
// usage.cache_read_input_tokens — depth-bands.mjs, pricing.mjs
// usage.cache_creation_input_tokens — depth-bands.mjs, pricing.mjs, doctor.mjs
// usage.cache_creation — pricing.mjs, doctor.mjs, drive-watcher.mjs
// usage.cache_creation.ephemeral_1h_input_tokens — pricing.mjs, doctor.mjs, drive-watcher.mjs
// usage.cache_creation.ephemeral_5m_input_tokens — pricing.mjs, doctor.mjs, drive-watcher.mjs
// content[].type — depth-probe.mjs, dispatch-health.mjs, doctor.mjs, dream.mjs, session-end.mjs, perf-timeline.mjs
// content[].content — depth-probe.mjs, dream.mjs, session-end.mjs, perf-timeline.mjs
// content[].name — depth-probe.mjs, dispatch-health.mjs, doctor.mjs, dream.mjs, session-end.mjs, perf-timeline.mjs
// content[].id — depth-probe.mjs, dispatch-health.mjs, session-end.mjs, perf-timeline.mjs
// content[].tool_use_id — depth-probe.mjs, dispatch-health.mjs, session-end.mjs, perf-timeline.mjs
// content[].text — depth-probe.mjs, dispatch-health.mjs, dream.mjs, session-end.mjs, perf-timeline.mjs
// content[].input — depth-probe.mjs, dispatch-health.mjs, doctor.mjs, dream.mjs, session-end.mjs, perf-timeline.mjs
// input.file_path — depth-probe.mjs, doctor.mjs, session-end.mjs, perf-timeline.mjs
// input.command — depth-probe.mjs, dispatch-health.mjs, doctor.mjs, session-end.mjs, perf-timeline.mjs
// input.description — dispatch-health.mjs
// input.new_string — doctor.mjs
// input.content — doctor.mjs
// input.skill — doctor.mjs, dream.mjs, perf-timeline.mjs
// input.model — doctor.mjs
// subagents/*.meta.json agentType — dispatch-cost.mjs
// subagents/*.meta.json description — dispatch-cost.mjs, dispatch-sensor.mjs
// subagents/*.meta.json model — dispatch-sensor.mjs
// subagents/*.meta.json finished — dispatch-health.mjs
// Fields above verified against Claude Code 2.1.334 on 2026-12-02
// isApiErrorMessage — dispatch-health.mjs, perf-timeline.mjs
// isApiErrorMessage verified against Claude Code 2.1.334 on 2026-12-02
// apiError — perf-timeline.mjs
// apiError verified against Claude Code 2.1.358 on 2026-12-27
// subtype — depth-probe.mjs
// compactMetadata.trigger — depth-probe.mjs
// subtype, compactMetadata.trigger verified against Claude Code 2.1.310 on 2026-12-03
// version — run-conditions.mjs
// version verified against Claude Code 2.1.357 on 2026-12-23
// subagents/*.meta.json modelNotNamed — dispatch-sensor.mjs
// subagents/*.meta.json launchedOnNamedModel — dispatch-sensor.mjs
// modelNotNamed, launchedOnNamedModel verified against Claude Code 2.1.358 on 2026-12-24 (the `sidecar-model-flags` row of `references/platform-sources.md` § Facts)
// api-request.id — perf-timeline.mjs
// api-request.timestamp — perf-timeline.mjs
// requestRef — perf-timeline.mjs
// apiBlockIndex — perf-timeline.mjs
// thinkingDurationMs — perf-timeline.mjs
// toolInputStreamMs — perf-timeline.mjs
// attachment.durationMs — perf-timeline.mjs
// attachment.hookEvent — perf-timeline.mjs
// queue-operation.operation — perf-timeline.mjs
// queue-operation.content — perf-timeline.mjs
// isMeta — perf-mine.mjs
// origin.kind — perf-mine.mjs, perf-timeline.mjs
// toolUseResult.backgroundTaskId — perf-timeline.mjs
// toolUseResult.agentId — perf-mine.mjs, perf-timeline.mjs
// toolUseResult.status — perf-mine.mjs, perf-timeline.mjs
// cost-state.totalCostUSD — cycle-bench.mjs
// api-request, requestRef, apiBlockIndex, thinkingDurationMs, toolInputStreamMs, attachment, queue-operation, isMeta, origin.kind, toolUseResult, cost-state verified against Claude Code 2.1.358 on 2026-12-26
// origin.handback — perf-timeline.mjs
// origin.senderTaskId — perf-timeline.mjs
// toolUseResult.taskId — perf-timeline.mjs
// content[].is_error — perf-timeline.mjs
// input.subagent_type — perf-timeline.mjs
// input.run_in_background — perf-timeline.mjs
// attachment.type — perf-timeline.mjs
// attachment.prompt — perf-timeline.mjs
// origin.handback, origin.senderTaskId, toolUseResult.taskId, content[].is_error, input.subagent_type, input.run_in_background, attachment.type, attachment.prompt verified against Claude Code 2.1.358 on 2026-12-26
// input.message — dispatch-health.mjs
// input.message verified against Claude Code 2.1.358 on 2026-12-27
// usage.speed — pricing.mjs
// usage.speed verified against Claude Code 2.1.358 on 2026-12-30
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import platform from "../workflows/lib/platform.js";
import { claudeConfigHome, resolveEffort } from "./claude-settings.mjs";
import { parseFlags, requireValue } from "./cli-flags.mjs";
import { eachRecord } from "../src/core/jsonl.mjs";
import { isMain } from "./is-main.mjs";
import { ASSUMED_WINDOW, SYNTHETIC_MODEL, budgetBand, contextDepth, windowFor } from "./depth-bands.mjs";
import { field } from "../src/core/pure/md-field-core.mjs";
import { STATE_REL } from "../src/core/pure/devcycle-paths.mjs";
import { speedMultiplier } from "./pricing.mjs";
import { collapseRequests, isTurn } from "./request-collapse.mjs";
import { expectedTurns, readRepoRows, sessionFigures } from "./reset-figures.mjs";
import { fallbackFigures, resetAnswer } from "./reset-rule.mjs";
import { shellSegments } from "./shell-words.mjs";

export { ASSUMED_WINDOW, SYNTHETIC_MODEL, budgetBand, contextDepth, windowFor };

// Where Claude Code keeps its session transcripts: <config home>/projects.
export function claudeProjectsDir(env = process.env) {
  return join(claudeConfigHome(env), "projects");
}

// Recursively collects .jsonl transcript files under dir. Returns null when dir is simply
// not there (missing, or a path that is not a directory).
export function findTranscriptFiles(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    // An absent path is "nothing here", but a permissions or I/O failure is a real fault and
    // must not read as a directory holding no transcripts.
    if (err.code !== "ENOENT" && err.code !== "ENOTDIR") throw err;
    return null;
  }
  const files = [];
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) files.push(...(findTranscriptFiles(p) ?? []));
    else if (e.isFile() && e.name.endsWith(".jsonl")) files.push(p);
  }
  return files;
}

// The one last-usage rule the depth probe, the dispatch watchdog and the driver session's tail read share.
export const lastUsageOf = (r) => (r.message?.usage && r.message.model && r.message.model !== SYNTHETIC_MODEL ? r.message : null);

// The record types a transcript writes for its own turns. An attachment can be inherited from the parent
// session, with the parent's timestamp.
export const TIMELINE = new Set(["user", "assistant", "system"]);

export function transcriptStats(file) {
  let last = null;
  let toolUses = 0;
  let first = null;
  let end = null;
  eachRecord(file, (r) => {
    const t = TIMELINE.has(r.type) ? Date.parse(r.timestamp ?? "") : NaN;
    if (Number.isFinite(t)) {
      first ??= t;
      end = t;
    }
    for (const c of Array.isArray(r.message?.content) ? r.message.content : []) if (c?.type === "tool_use") toolUses += 1;
    last = lastUsageOf(r) ?? last;
  });
  if (!last) return null;
  return {
    depth: contextDepth(last.usage), model: last.model, toolUses,
    durationMs: first !== null && end !== null ? end - first : 0,
  };
}

// Bash calls that print a file into the transcript: `cat`, `head`, `tail`, and `sed` only with `-n`.
const PRINTERS = new Set(["cat", "head", "tail", "sed"]);

// The coordinator's own work files (context pack, plan header, drafts) live under this prefix. A print
// of one is still counted in `reads` (its tokens are in the context) but is not a source print.
const WORK_FILES_PREFIX = ".devcycle/";

// The files one shell segment prints, or [] when it is not a source print.
function printedFiles([command, ...args]) {
  if (!PRINTERS.has(command)) return [];
  const files = [];
  let quiet = false;
  let inPlace = false;
  let scriptPending = command === "sed";
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (command === "sed" && /^-[A-Za-z]+$/.test(arg)) {
      // A short-flag cluster such as -n, -En or -ne; -e and -f take the rest of the cluster, or the next word.
      for (let k = 1; k < arg.length; k += 1) {
        if (arg[k] === "n") quiet = true;
        else if (arg[k] === "i") inPlace = true;
        else if (arg[k] === "e" || arg[k] === "f") {
          if (k === arg.length - 1) i += 1;
          scriptPending = false;
          break;
        }
      }
    } else if (command === "sed" && (arg === "--in-place" || arg.startsWith("--in-place="))) inPlace = true;
    else if ((command === "head" || command === "tail") && (arg === "-n" || arg === "-c")) i += 1;
    else if (arg.startsWith("-")) continue;
    else if (scriptPending) scriptPending = false;
    else if (arg) files.push(arg);
  }
  return command === "sed" && (!quiet || inPlace) ? [] : files;
}

const resultText = (content, between = "") => (typeof content === "string" ? content
  : Array.isArray(content) ? content.filter((c) => c?.type === "text" && typeof c.text === "string").map((c) => c.text).join(between) : "");

// The lines a handoff mark prints (scripts/handoff-mark.mjs), owned here because a session's transcript is
// read back by them. A pending line's stage is the only record there of what a session went on to work:
// the state file has moved on by the next --ready.
export const pendingLine = (stamp, stage) => `handoff: pending ${stamp}${stage ? ` stage=${stage}` : ""}`;
export const readyLine = (stamp) => `handoff: ready ${stamp}`;
const MARK_LINE = /^handoff: (pending|ready) \S+(?: stage=(\S+))?$/gm;
// scripts/stage-boundary.mjs and scripts/fast-path.mjs close mark the handoff themselves, so their calls are too.
export const isMarkCall = (content) => content?.type === "tool_use" && content.name === "Bash" &&
  /handoff-mark\.mjs|stage-boundary\.mjs|fast-path\.mjs["']?\s+close\b/.test(content.input?.command ?? "");
// A pending line without a stage is no mark: resume-check.mjs prints the state row in that shape, and one
// call can run both scripts.
export const markLines = (content) => [...resultText(content, "\n").matchAll(MARK_LINE)]
  .map((m) => ({ state: m[1], stage: m[2] ?? null }))
  .filter((line) => line.state === "ready" || line.stage !== null);

// A stop ends the stage but prints no mark line, so its call is what closes it.
const STOP_CALL = /stop-cycle\.mjs["']?\s+finalize\b/;
// A driver start and a stop drop the open span from the turn count; every other ready mark, a checkpoint's
// included, keeps it.
const UNFINISHED_CALL = /--action[\s=]+["']?(?:started|stopped)\b/;

// Follows the marks through one session's main thread. `read` returns the span the record was written in,
// null outside every stage.
function stageTracker() {
  const calls = new Map();
  let marked = null;
  let span = null;
  let spans = 0;
  let counted = new Set();
  const close = (keep) => {
    if (!keep) counted.delete(span);
    span = null;
  };
  const mark = ({ state, stage }, command) => {
    if (state === "ready") {
      if (span !== null) close(!UNFINISHED_CALL.test(command));
    } else if (span === null || stage !== marked) {
      if (stage !== marked) counted = new Set();
      marked = stage;
      span = ++spans;
      counted.add(span);
    }
  };
  const read = (r) => {
    const writtenIn = span;
    for (const c of Array.isArray(r.message?.content) ? r.message.content : []) {
      if (isMarkCall(c)) calls.set(c.id, c.input.command);
      else if (c?.type === "tool_use" && c.name === "Bash" && STOP_CALL.test(c.input?.command ?? "")) {
        if (span !== null) close(false);
      } else if (c?.type === "tool_result" && calls.has(c.tool_use_id)) {
        for (const line of markLines(c.content)) mark(line, calls.get(c.tool_use_id));
      }
    }
    return writtenIn;
  };
  // A request belongs to the span its first record was written in, which collapsing keeps.
  const result = (turns) => {
    const open = span === null ? null : marked;
    return {
      marked, open,
      turns: open === null ? null : collapseRequests(turns).filter((q) => counted.has(q.span)).length,
    };
  };
  return { read, result };
}

// A path as the agent saw it: relative to its working directory when inside it, else absolute.
function readKey(path, cwd) {
  if (typeof cwd !== "string" || !cwd) return path;
  const absolute = resolve(cwd, path);
  const inside = platform.repoPath(cwd, absolute);
  return inside && !inside.startsWith("..") && !isAbsolute(inside) ? inside : absolute;
}

// What one transcript read: how many Bash calls printed a source file, and the estimated tokens
// (characters / 4) each path's Read or print results put into the context.
export function transcriptReads(file) {
  let sourcePrints = 0;
  const reads = new Map();
  const pending = new Map();
  eachRecord(file, (r) => {
    for (const c of Array.isArray(r.message?.content) ? r.message.content : []) {
      if (c?.type === "tool_use" && c.name === "Read" && typeof c.input?.file_path === "string")
        pending.set(c.id, [readKey(c.input.file_path, r.cwd)]);
      else if (c?.type === "tool_use" && c.name === "Bash" && typeof c.input?.command === "string") {
        const keys = shellSegments(c.input.command).flatMap(printedFiles).map((f) => readKey(f, r.cwd));
        if (!keys.length) continue;
        if (keys.some((k) => !k.startsWith(WORK_FILES_PREFIX))) sourcePrints += 1;
        pending.set(c.id, keys);
      } else if (c?.type === "tool_result" && pending.has(c.tool_use_id)) {
        const paths = pending.get(c.tool_use_id);
        pending.delete(c.tool_use_id);
        const share = Math.ceil(resultText(c.content).length / 4 / paths.length);
        for (const p of paths) reads.set(p, (reads.get(p) ?? 0) + share);
      }
    }
  });
  // A Map while counting, so a path named like an Object.prototype member cannot collide with it.
  return { sourcePrints, reads: Object.fromEntries(reads) };
}

// CLAUDE_DOCTOR_PROJECTS overrides the transcript root; it exists so the probe is testable
// without writing into the real ~/.claude. It defaults to claudeProjectsDir.
export function resolveTranscript(env, cwd, { agentId } = {}) {
  const id = env.CLAUDE_CODE_SESSION_ID;
  if (!id) throw new Error("CLAUDE_CODE_SESSION_ID is not set — cannot identify this session");
  const root = env.CLAUDE_DOCTOR_PROJECTS || claudeProjectsDir(env);
  const name = agentId ? `agent-${agentId}.jsonl` : `${id}.jsonl`;

  // 1. cwd slug, 2. a filename search for a session whose cwd moved after it started.
  const slugDir = join(root, platform.projectSlug(cwd));
  const direct = agentId ? join(slugDir, id, "subagents", name) : join(slugDir, name);
  const file = existsSync(direct) ? direct : (findTranscriptFiles(root) ?? []).find((f) => basename(f) === name);
  if (!file) throw new Error(`no transcript found for ${agentId ? `agent ${agentId} of ` : ""}session ${id} under ${root}`);
  return file;
}

const measured = (depth, model) => {
  const w = windowFor(model);
  // An unknown depth is never evidence of a shallow one: fail the probe rather than band it.
  if (!w) {
    throw new Error(`no context window known for ${model} (not priced, and older than its ` +
      `family's newest priced model; add it to scripts/pricing.mjs) — ${depth} tokens, band unknown`);
  }
  return { depth, model, ...w, fraction: depth / w.window, band: budgetBand(depth, w.window) };
};

export function resolveDepth(env, cwd, { agentId } = {}) {
  const file = resolveTranscript(env, cwd, { agentId });
  let last = null;
  // The "usage" substring is a cheap pre-filter: most transcript lines are not assistant turns with a
  // usage block, and a rejected line costs no parse. eachRecord streams the file in chunks, so no
  // whole-file string is held however long the session is. A torn trailing line (transcripts are
  // appended live) fails to parse and is skipped by the reader.
  eachRecord(file, (r) => { last = lastUsageOf(r) ?? last; }, { lineFilter: (line) => line.includes('"usage"') });
  if (!last) throw new Error(`no usage record in ${basename(file)} — nothing to measure`);
  return measured(contextDepth(last.usage), last.model);
}

// Every request's depth since the last restart, one per collapsed request, and whether Claude Code
// auto-compacted the session at any point: a `compact_boundary` system record whose trigger is `auto`.
// A compaction of either trigger is a restart, so what was carried before it counts no more. A stage's
// turns are counted across one. Parsed, never string-matched: prompts quote the marker. Turns are kept
// slim so a long session's records are not all held.
function measureTranscript(file) {
  const turns = [];
  const stages = stageTracker();
  let compacted = false;
  let restart = 0;
  eachRecord(file, (r) => {
    const span = r.isSidechain ? null : stages.read(r);
    if (r.type === "system" && r.subtype === "compact_boundary") {
      compacted ||= r.compactMetadata?.trigger === "auto";
      restart = turns.length;
    } else if (isTurn(r))
      turns.push({ type: r.type, requestId: r.requestId, isSidechain: r.isSidechain, span,
        message: { id: r.message.id, model: r.message.model, usage: r.message.usage } });
  }, { lineFilter: (line) => line.includes('"usage"') || line.includes('"compact_boundary"') || line.includes("handoff: ") });
  const depthsOf = (list) => collapseRequests(list).map((q) => contextDepth(q.message.usage));
  const latest = turns.at(-1)?.message;
  return {
    depths: depthsOf(turns.slice(restart)), compacted, model: latest?.model ?? null,
    priceMultiplier: latest ? speedMultiplier(latest.usage) : 1,
    firstDepth: depthsOf(turns.slice(0, 1))[0] ?? null, stage: stages.result(turns),
  };
}

export function transcriptDepths(file) {
  const { firstDepth, stage, priceMultiplier, ...measures } = measureTranscript(file);
  return measures;
}

// The stage the session last marked, whether it is still open, and the turns it has run in it.
export const transcriptStage = (file) => measureTranscript(file).stage;

// `boundary` says the caller is choosing whether to start `stage`, not asking from inside it.
function resetFor(file, { agentId, stage, boundary, cwd } = {}) {
  const { depths, compacted, model, priceMultiplier, firstDepth, stage: { marked } } = measureTranscript(file);
  if (!depths.length) throw new Error(`no usage record ${model ? "since the last compaction " : ""}in ${basename(file)} — nothing to measure`);
  const r = measured(depths.at(-1), model);
  const rows = agentId ? [] : readRepoRows(cwd);
  const f = agentId
    ? fallbackFigures({ role: "subagent", stage, model })
    : sessionFigures(rows, { stage, model });
  const changes = boundary && !agentId && marked !== null && stage !== marked && stage !== "done";
  // A subagent's restart depth is its own first request: that is where a fresh re-dispatch starts.
  const reset = resetAnswer({ depths, restartDepth: f.restartDepth ?? firstDepth, resetCost: f.resetCost,
    resetCostSource: f.resetCostSource, model, window: r.window, ...(changes ? expectedTurns(rows, stage) : {}) });
  return { ...r, depths, compacted, reset, priceMultiplier };
}

export function resolveReset(env, cwd, { agentId, stage, boundary } = {}) {
  return resetFor(resolveTranscript(env, cwd, { agentId }), { agentId, stage, boundary, cwd });
}

// The stage being measured, when no --stage names it: the cycle's recorded stage, else `other`.
function recordedStage(cwd) {
  const state = join(cwd, STATE_REL);
  return (existsSync(state) && field(readFileSync(state, "utf8"), "stage")) || "other";
}

const dollars = (n) => (typeof n === "number" ? `$${n.toFixed(2)}` : "unknown");

const COST_SOURCE_WORDS = Object.freeze({ measured: "measured", fallback: "default estimate" });

// The verdict of the rule that decided. The fallback rule's reason already names the band, so a band
// is printed nowhere else beside a verdict. The answer's dollars are at standard speed, which compares the
// same at any speed; the line states them at the speed the session runs at.
function resetClause(a, priceMultiplier = 1) {
  if (a.rule === "cost") {
    const words = (from) => COST_SOURCE_WORDS[from] ?? "source unknown";
    const turnsFrom = a.nextTurnsSource === a.resetCostSource ? "" : ` (${words(a.nextTurnsSource)})`;
    const atSpeed = (n) => dollars(typeof n === "number" ? n * priceMultiplier : n);
    const next = "expected" in a ? `, the next stage would add ${atSpeed(a.expected)}${turnsFrom}` : "";
    return ` — reset: ${a.action} (cost rule: carrying has cost ${atSpeed(a.carried)}${next}, a reset costs ${atSpeed(a.resetCost)}, ${words(a.resetCostSource)})`;
  }
  const estimated = a.rule === "fallback" ? ", estimated" : "";
  return ` — reset: ${a.action} (${a.rule} rule: ${a.reason}${estimated})`;
}

export function depthLine(r) {
  const pct = (r.fraction * 100).toFixed(1);
  const assumed = r.windowProvisionalAs
    ? `, window assumed from ${r.windowProvisionalAs}`
    : r.windowAssumed ? ", window assumed — model not in scripts/pricing.mjs" : "";
  return `depth: ${r.depth} tokens (${pct}% of ${r.window}, model ${r.model}${assumed})${r.reset ? resetClause(r.reset, r.priceMultiplier) : ` — band: ${r.band} (estimated)`}`;
}

function main(argv) {
  let r;
  let json = false;
  try {
    const { flags } = parseFlags(argv, { "--agent": "value", "--transcript": "value", "--stage": "value", "--json": "none" });
    json = "--json" in flags;
    const file = requireValue(flags, "--transcript");
    const agentId = requireValue(flags, "--agent", "an agent id");
    const stage = requireValue(flags, "--stage", "a stage name") ?? recordedStage(process.cwd());
    const boundary = "--stage" in flags;
    if (file) {
      // eachRecord reads a missing file as an empty one, which would misreport a typo'd path.
      if (!existsSync(file)) throw new Error(`transcript not found: ${file}`);
      r = resetFor(file, { agentId, stage, boundary, cwd: process.cwd() });
    } else {
      r = resolveReset(process.env, process.cwd(), { agentId, stage, boundary });
    }
  } catch (e) {
    console.error(`depth-probe: ${e.message}`);
    process.exit(1);
  }
  // The drive row records this effort beside the model (references/drive.md § The drive row).
  if (json) {
    const { effort, problem } = resolveEffort({ env: process.env, cwd: process.cwd(), model: r.model });
    r = { ...r, effort, effortProblem: problem ?? null };
  }
  // One entry per request: too long to print, and no CLI reader wants it.
  const { depths, ...out } = r;
  console.log(json ? JSON.stringify(out) : depthLine(out));
}

if (isMain(import.meta.url, process.argv[1])) main(process.argv.slice(2));
