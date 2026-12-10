#!/usr/bin/env node
// The context-depth probe: one transcript's last usage record measured against the observed model's
// window, and the reset rule's answer for it. The depth gate calls this file directly so it no longer
// loads doctor's import closure; `doctor.mjs --depth` stays as an adapter over the same functions.

// No docs page describes the session transcript, so this list owns the undocumented fields devcycle
// reads, checked by key presence in transcripts the installed Claude Code wrote.
// type — depth-probe.mjs, request-collapse.mjs, dispatch-health.mjs, doctor.mjs, dream.mjs, drive-execution.mjs, drive-watcher.mjs
// timestamp — depth-probe.mjs, dispatch-health.mjs, doctor.mjs, dream.mjs, drive-watcher.mjs
// cwd — depth-probe.mjs, dream.mjs
// sessionId — doctor.mjs
// agentId — doctor.mjs
// requestId — depth-probe.mjs, request-collapse.mjs
// isSidechain — depth-probe.mjs, request-collapse.mjs, doctor.mjs, session-end.mjs, drive-watcher.mjs
// toolEndsTurn — dispatch-health.mjs
// effort — dispatch-health.mjs, drive-watcher.mjs
// attributionSkill — doctor.mjs, dream.mjs
// attributionAgent — doctor.mjs
// message — depth-probe.mjs, request-collapse.mjs, dispatch-health.mjs, doctor.mjs, dream.mjs, drive-execution.mjs, drive-watcher.mjs
// message.id — depth-probe.mjs, request-collapse.mjs, drive-execution.mjs, drive-watcher.mjs
// message.role — dream.mjs
// message.model — depth-probe.mjs, request-collapse.mjs, dispatch-health.mjs, doctor.mjs, drive-execution.mjs, drive-watcher.mjs
// message.stop_reason — dispatch-health.mjs
// message.content — depth-probe.mjs, request-collapse.mjs, dispatch-health.mjs, doctor.mjs, dream.mjs, drive-execution.mjs, session-end.mjs
// message.usage — depth-probe.mjs, request-collapse.mjs, dispatch-health.mjs, doctor.mjs, drive-execution.mjs, drive-watcher.mjs
// usage.input_tokens — depth-bands.mjs, pricing.mjs
// usage.output_tokens — pricing.mjs, request-collapse.mjs, drive-execution.mjs
// usage.cache_read_input_tokens — depth-bands.mjs, pricing.mjs
// usage.cache_creation_input_tokens — depth-bands.mjs, pricing.mjs, doctor.mjs
// usage.cache_creation — pricing.mjs, doctor.mjs, drive-watcher.mjs
// usage.cache_creation.ephemeral_1h_input_tokens — pricing.mjs, doctor.mjs, drive-watcher.mjs
// usage.cache_creation.ephemeral_5m_input_tokens — pricing.mjs, doctor.mjs, drive-watcher.mjs
// content[].type — depth-probe.mjs, dispatch-health.mjs, doctor.mjs, dream.mjs, session-end.mjs
// content[].content — depth-probe.mjs, dream.mjs, session-end.mjs
// content[].name — depth-probe.mjs, dispatch-health.mjs, doctor.mjs, dream.mjs, session-end.mjs
// content[].id — depth-probe.mjs, dispatch-health.mjs, session-end.mjs
// content[].tool_use_id — depth-probe.mjs, dispatch-health.mjs, session-end.mjs
// content[].text — depth-probe.mjs, dispatch-health.mjs, dream.mjs, session-end.mjs
// content[].input — depth-probe.mjs, dispatch-health.mjs, doctor.mjs, dream.mjs, session-end.mjs
// input.file_path — depth-probe.mjs, doctor.mjs, session-end.mjs
// input.command — depth-probe.mjs, dispatch-health.mjs, doctor.mjs, session-end.mjs
// input.description — dispatch-health.mjs
// input.new_string — doctor.mjs
// input.content — doctor.mjs
// input.skill — doctor.mjs, dream.mjs
// input.model — doctor.mjs
// subagents/*.meta.json agentType — dispatch-cost.mjs
// subagents/*.meta.json description — dispatch-cost.mjs, dispatch-sensor.mjs
// subagents/*.meta.json model — dispatch-sensor.mjs
// subagents/*.meta.json finished — dispatch-health.mjs
// Fields above verified against Claude Code 2.1.334 on 2026-12-02
// isApiErrorMessage — dispatch-health.mjs
// isApiErrorMessage verified against Claude Code 2.1.334 on 2026-12-02
// subtype — depth-probe.mjs
// compactMetadata.trigger — depth-probe.mjs
// subtype, compactMetadata.trigger verified against Claude Code 2.1.310 on 2026-12-03
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import platform from "../workflows/lib/platform.js";
import { claudeConfigHome, resolveEffort } from "./claude-settings.mjs";
import { parseFlags, requireValue } from "./cli-flags.mjs";
import { eachRecord } from "./jsonl.mjs";
import { isMain } from "./is-main.mjs";
import { ASSUMED_WINDOW, SYNTHETIC_MODEL, budgetBand, contextDepth, windowFor } from "./depth-bands.mjs";
import { field } from "./md-field-core.mjs";
import { collapseRequests, isTurn } from "./request-collapse.mjs";
import { readRepoRows, sessionFigures } from "./reset-figures.mjs";
import { fallbackFigures, resetAnswer } from "./reset-rule.mjs";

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

export function transcriptStats(file) {
  let last = null;
  let toolUses = 0;
  let first = null;
  let end = null;
  eachRecord(file, (r) => {
    const t = Date.parse(r.timestamp ?? "");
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

// Characters a backslash escapes inside double quotes; before any other it is kept literally.
const DOUBLE_QUOTE_ESCAPES = new Set(['"', "\\", "$", "`"]);

// Splits a shell command into segments of arguments. Quotes, backslash escapes and heredoc bodies are
// honoured, redirections (and their targets) are dropped, and `;`, `|`, `||`, `&&`, `&` and newlines
// separate segments only outside quotes. A `#` that starts a word outside quotes comments out the rest of its
// line, so an apostrophe in a comment opens no quote. A command with an unterminated quote yields no segments.
function shellSegments(command) {
  const segments = [];
  const heredocs = [];
  let args = [];
  let word = null;
  let skipTarget = false;
  const endWord = () => {
    if (word !== null && skipTarget) skipTarget = false;
    else if (word !== null) args.push(word);
    word = null;
  };
  const endSegment = () => {
    endWord();
    if (args.length) segments.push(args);
    args = [];
  };
  // The index past the line break at i and the body lines of every pending heredoc, each up to its own tag.
  const skipHeredocBodies = (i) => {
    let pos = i + 1;
    for (const { tag, strip } of heredocs.splice(0)) {
      while (pos < command.length) {
        const end = command.indexOf("\n", pos);
        const line = command.slice(pos, end < 0 ? command.length : end);
        pos = end < 0 ? command.length : end + 1;
        if ((strip ? line.replace(/^\t+/, "") : line) === tag) break;
      }
    }
    return pos;
  };
  const readHeredocTag = (from) => {
    let i = from;
    let tag = "";
    for (let quote = null; i < command.length; i += 1) {
      const c = command[i];
      if (quote) {
        if (c === quote) quote = null;
        else tag += c;
      } else if (c === "'" || c === '"') quote = c;
      else if (/[\s;|&<>()]/.test(c)) break;
      else tag += c;
    }
    return { tag, end: i };
  };
  let i = 0;
  while (i < command.length) {
    const ch = command[i];
    if (ch === "#" && word === null) {
      const end = command.indexOf("\n", i);
      i = end < 0 ? command.length : end;
    } else if (ch === "'") {
      const end = command.indexOf("'", i + 1);
      if (end < 0) return [];
      word = (word ?? "") + command.slice(i + 1, end);
      i = end + 1;
    } else if (ch === '"') {
      let text = "";
      i += 1;
      while (i < command.length && command[i] !== '"') {
        if (command[i] === "\\" && DOUBLE_QUOTE_ESCAPES.has(command[i + 1])) i += 1;
        text += command[i];
        i += 1;
      }
      if (i >= command.length) return [];
      word = (word ?? "") + text;
      i += 1;
    } else if (ch === "\\") {
      if (command[i + 1] !== "\n") word = (word ?? "") + (command[i + 1] ?? "");
      i += 2;
    } else if (ch === "\n") {
      endSegment();
      i = skipHeredocBodies(i);
    } else if (ch === ";" || ch === "|" || (ch === "&" && command[i + 1] !== ">")) {
      endSegment();
      while (command[i] === ch) i += 1;
    } else if (ch === "<" || ch === ">" || ch === "&") {
      if (word !== null && /^\d+$/.test(word)) word = null; // the file-descriptor prefix of `2>`
      else endWord();
      if (command.startsWith("<<", i) && command[i + 2] !== "<") {
        const strip = command[i + 2] === "-";
        let from = i + (strip ? 3 : 2);
        while (command[from] === " " || command[from] === "\t") from += 1;
        const { tag, end } = readHeredocTag(from);
        heredocs.push({ tag, strip });
        i = end;
      } else {
        while (command[i] === "<" || command[i] === ">" || command[i] === "&") i += 1;
        skipTarget = true;
      }
    } else if (ch === " " || ch === "\t" || ch === "\r") {
      endWord();
      i += 1;
    } else {
      word = (word ?? "") + ch;
      i += 1;
    }
  }
  endSegment();
  return segments;
}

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

const resultText = (content) => (typeof content === "string" ? content
  : Array.isArray(content) ? content.reduce((text, c) => text + (c?.type === "text" && typeof c.text === "string" ? c.text : ""), "") : "");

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
// A compaction of either trigger is a restart, so what was carried before it counts no more. Parsed,
// never string-matched: prompts quote the marker. Turns are kept slim so a long session's records are
// not all held.
function measureTranscript(file) {
  const turns = [];
  let compacted = false;
  let restart = 0;
  eachRecord(file, (r) => {
    if (r.type === "system" && r.subtype === "compact_boundary") {
      compacted ||= r.compactMetadata?.trigger === "auto";
      restart = turns.length;
    } else if (isTurn(r))
      turns.push({ type: r.type, requestId: r.requestId, isSidechain: r.isSidechain,
        message: { id: r.message.id, model: r.message.model, usage: r.message.usage } });
  }, { lineFilter: (line) => line.includes('"usage"') || line.includes('"compact_boundary"') });
  const depthsOf = (list) => collapseRequests(list).map((q) => contextDepth(q.message.usage));
  return {
    depths: depthsOf(turns.slice(restart)), compacted, model: turns.at(-1)?.message.model ?? null,
    firstDepth: depthsOf(turns.slice(0, 1))[0] ?? null,
  };
}

export function transcriptDepths(file) {
  const { firstDepth, ...measures } = measureTranscript(file);
  return measures;
}

function resetFor(file, { agentId, stage, figures, cwd } = {}) {
  const { depths, compacted, model, firstDepth } = measureTranscript(file);
  if (!depths.length) throw new Error(`no usage record ${model ? "since the last compaction " : ""}in ${basename(file)} — nothing to measure`);
  const r = measured(depths.at(-1), model);
  const f = figures ?? (agentId
    ? fallbackFigures({ role: "subagent", stage, model })
    : sessionFigures(readRepoRows(cwd), { stage, model }));
  // A subagent's restart depth is its own first request: that is where a fresh re-dispatch starts.
  const reset = resetAnswer({ depths, restartDepth: f.restartDepth ?? firstDepth, resetCost: f.resetCost,
    resetCostSource: f.resetCostSource, model, window: r.window });
  return { ...r, depths, compacted, reset };
}

export function resolveReset(env, cwd, { agentId, stage, figures } = {}) {
  return resetFor(resolveTranscript(env, cwd, { agentId }), { agentId, stage, figures, cwd });
}

// The stage being measured, when no --stage names it: the cycle's recorded stage, else `other`.
function recordedStage(cwd) {
  const state = join(cwd, ".devcycle/state.md");
  return (existsSync(state) && field(readFileSync(state, "utf8"), "stage")) || "other";
}

const dollars = (n) => (typeof n === "number" ? `$${n.toFixed(2)}` : "unknown");

function resetClause(a) {
  const reason = a.rule === "fallback" ? `, ${a.reason}` : "";
  return ` — reset: ${a.action} (rule ${a.rule}, carried ${dollars(a.carried)} of ${dollars(a.resetCost)} ${a.resetCostSource ?? "unknown"}${reason})`;
}

export function depthLine(r) {
  const pct = (r.fraction * 100).toFixed(1);
  const assumed = r.windowProvisionalAs
    ? `, window assumed from ${r.windowProvisionalAs}`
    : r.windowAssumed ? ", window assumed — model not in scripts/pricing.mjs" : "";
  return `depth: ${r.depth} tokens (${pct}% of ${r.window}, model ${r.model}${assumed}) — band: ${r.band}${r.reset ? resetClause(r.reset) : ""}`;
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
    if (file) {
      // eachRecord reads a missing file as an empty one, which would misreport a typo'd path.
      if (!existsSync(file)) throw new Error(`transcript not found: ${file}`);
      r = resetFor(file, { agentId, stage, cwd: process.cwd() });
    } else {
      r = resolveReset(process.env, process.cwd(), { agentId, stage });
    }
  } catch (e) {
    console.error(`depth-probe: ${e.message}`);
    process.exit(1);
  }
  // The drive row records this effort beside the model (references/drive.md § Drive actions).
  if (json) {
    const { effort, problem } = resolveEffort({ env: process.env, cwd: process.cwd(), model: r.model });
    r = { ...r, effort, effortProblem: problem ?? null };
  }
  // One entry per request: too long to print, and no CLI reader wants it.
  const { depths, ...out } = r;
  console.log(json ? JSON.stringify(out) : depthLine(out));
}

if (isMain(import.meta.url, process.argv[1])) main(process.argv.slice(2));
