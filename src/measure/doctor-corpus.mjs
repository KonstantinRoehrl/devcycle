// Doctor's reader: the arguments that pick a corpus, its transcripts and run records, and one summary per session
// with what each summary carries — stage, cost, events, compliance flags. Learning, planning and the benchmark
// import this module, so it loads no issue code, and of the report code only what doctor-findings.mjs brings with
// the review rows of a record.
import { readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { parseFlags, requireValue } from "../../scripts/cli-flags.mjs";
import {
  priceAt, priceFor, promptTokensOf, speedMultiplier, cacheWriteCost, CACHE_WRITE_1H_MULTIPLIER, costUSD,
  provisionalCostUSD, usageFieldGaps,
} from "../core/pure/pricing.mjs";
import { allRecords, eachRecord } from "../core/jsonl.mjs";
import { collapseRequests, isTurn } from "./request-collapse.mjs";
import { contextDepth, SYNTHETIC_MODEL } from "../core/pure/depth-bands.mjs";
import { bareAgentId } from "./routing-advisories.mjs";
import { reviewRowsOf } from "./doctor-findings.mjs";
import { runsRoot, hashSession } from "../core/run-store.mjs";
import { RUN_ID } from "../core/pure/run-id.mjs";
import { costStateOf } from "../core/claude/cost-state.mjs";
import { claudeProjectsDir, owningSession } from "../core/claude/transcripts.mjs";
import { compareVersions } from "../core/pure/versions.mjs";
import { median } from "../core/pure/median.mjs";

// The compliance-candidate slugs emitComplianceCandidates can produce — the single source of
// truth for all three consumers, made structurally load-bearing so adding a new type here (and
// nowhere else) either derives automatically or fails loudly, instead of needing four parallel edits:
//   - the emitter routes every candidate's `type` through complianceType() below, so a literal that
//     drifts from this array throws at emit time rather than producing an unroutable candidate;
//   - the --issue-body router reads it directly (`COMPLIANCE_TYPES.includes`);
//   - COMPLIANCE_TITLES's key set is asserted equal to this array by a module-load invariant in doctor-issues.mjs,
//     so a new type can't be routable/emittable without also getting a title.
export const COMPLIANCE_TYPES = [
  "inherited-model", "missing-workload", "main-thread-browser", "general-purpose-search",
  "sensor-inactive", "mod-inactive",
];
const COMPLIANCE_TYPE_SET = new Set(COMPLIANCE_TYPES);

// The devcycle agents a model knob can govern, so an `inherited` dispatch of one is a gap the plugin
// could have closed. Left out on purpose: spec-reviewer (no knob names a model
// for it), forks (cannot take an override) and built-in types (may carry their own default model).
export const KNOB_GOVERNED_AGENTS = new Set([
  "devcycle:implementer",
  "devcycle:task-reviewer",
  "devcycle:on-device-driver",
  "devcycle:red-team-reviewer",
]);

// What the hooks module saw at the Task call, per governed subagent: a null `requestedModel` says no
// model override was passed. An exposure count, not proof of what the subagent ran on (a configured
// default subagent model resolves a no-override dispatch on purpose). Null when no governed trace row
// exists, so the caller falls back to the coordinator's own `modelSource` count.
export function observedInheritance(traces, dispatches = []) {
  const first = new Map();
  for (const t of traces) {
    if (t.fork || typeof t.agentType !== "string" || !KNOB_GOVERNED_AGENTS.has(t.agentType)) continue;
    if (!first.has(t.agentId)) first.set(t.agentId, t);
  }
  if (first.size === 0) return null;
  const byModel = {};
  let inherited = 0;
  for (const t of first.values()) {
    if (t.requestedModel !== null) continue;
    inherited++;
    const m = t.resolvedModel ?? "(none)";
    byModel[m] = (byModel[m] ?? 0) + 1;
  }
  let selfReportDisagrees = 0;
  for (const d of dispatches) {
    const t = d.agentId ? first.get(d.agentId) : undefined;
    if (t && (d.modelSource === "inherited") !== (t.requestedModel === null)) selfReportDisagrees++;
  }
  return { inherited, total: first.size, byModel, selfReportDisagrees };
}

// Guard every emitted compliance `type` through the shared constant: an unregistered slug throws
// here instead of flowing downstream as a candidate no router or title map knows about.
export function complianceType(slug) {
  if (!COMPLIANCE_TYPE_SET.has(slug))
    throw new Error(`unregistered compliance type "${slug}" — add it to COMPLIANCE_TYPES`);
  return slug;
}

const DEVCYCLE_PREFIX = /^devcycle:/;
const PLUGIN_VERSION_RE = /devcycle\/devcycle\/(\d+\.\d+\.\d+)\//;

export const ENTRY_TAGS = new Set(["devcycle:continue", "devcycle:cycle"]);
// Neither entry tag is a stage: the stage a resumed session works in is read off the first
// stage signal after the tag (a playbook read, or a state-file write naming the stage). Keys are
// playbook basenames; tests/unit/golden-path.test.mjs pins that each exists under playbooks/.
// writing-the-findings-document is deliberately absent: it is only ever read after reviewing-code
// or maintaining-the-repo, whose stages already attribute the session.
export const PLAYBOOK_STAGE = Object.freeze({
  "scoping-the-request": "scoping",
  "reviewing-code": "audit",
  "planning-waves": "planning",
  "executing-waves": "execution",
  "reviewing-the-branch": "branch-review",
  "verifying-on-device": "on-device",
  "taking-the-fast-path": "fast-path",
  "receiving-review": "receiving-review",
  "finishing-the-cycle": "finish",
  "profiling-sessions": "doctor",
  "learning-from-sessions": "learn",
  "maintaining-the-repo": "maintain",
  "onboarding-a-repo": "onboard",
});

const UNKNOWN_STAGE = { "devcycle:continue": "resumed (stage unknown)", "devcycle:cycle": "entry (stage unknown)" };
const READ_PLAYBOOK_RE = /\/playbooks\/([a-z-]+)\.md$/;
const BASH_PLAYBOOK_RE = /playbooks\/([a-z-]+)\.md/;
const STATE_FILE_RE = /\.devcycle\/state\.md/;
const STAGE_LINE_RE = /^- stage: (\w[\w-]*)/m;

// The stage a turn's tool calls reveal, or null. Auto mode routes reads and writes through Bash,
// so the Bash command text is a signal carrier alongside Read/Write/Edit.
export function stageSignal(turn) {
  const content = turn?.message?.content;
  if (!Array.isArray(content)) return null;
  for (const item of content) {
    if (!item || item.type !== "tool_use" || !item.input || typeof item.input !== "object") continue;
    const { name, input } = item;
    const path = typeof input.file_path === "string" ? input.file_path : "";
    const command = name === "Bash" && typeof input.command === "string" ? input.command : "";
    const playbook = name === "Read" ? path.match(READ_PLAYBOOK_RE) : command.match(BASH_PLAYBOOK_RE);
    if (playbook && PLAYBOOK_STAGE[playbook[1]]) return PLAYBOOK_STAGE[playbook[1]];
    // A stage name is only read off text the session wrote to the state file — never off prose
    // that merely mentions one, which is why a Grep or an echo carries no signal.
    const stateText = (name === "Write" || name === "Edit") && STATE_FILE_RE.test(path)
      ? String(input.content ?? input.new_string ?? "")
      : STATE_FILE_RE.test(command) ? command : "";
    const stage = stateText.match(STAGE_LINE_RE);
    if (stage) return stage[1];
  }
  return null;
}

export function extractPluginVersion(record) {
  const text = JSON.stringify(record ?? {});
  const m = text.match(PLUGIN_VERSION_RE);
  return m ? m[1] : null;
}

// Tool calls that dispatch a subagent; a call with no explicit model inherits the caller's.
const DISPATCH_TOOLS = new Set(["Task", "Agent"]);

// Each flag names its arity, so cli-flags.mjs knows which of them take the next token. The four
// valueless ones are why that matters here: while they were assumed value-taking, `--json
// /fixture` -- the natural slip for `--json --dir /fixture` -- ate the path and profiled the
// operator's real home corpus instead.
const KNOWN_FLAGS = {
  "--dir": "value", "--since": "value", "--until": "value",
  "--json": "none", "--all": "none", "--depth": "none", "--run-checks": "none",
  "--drift": "value", "--issue-body": "value", "--run": "value",
};

// Throws rather than exiting on a usage error: this module is imported by dream.mjs, so a
// process.exit inside the parser would take the importer down with it. main() catches and prints
// with doctor's own prefix.
//
// Only flags are read here, and cli-flags.mjs refuses a bare token by default, so `doctor.mjs
// /fixture` -- the natural slip for `--dir /fixture` -- is a usage error rather than a clean
// report about the operator's real home corpus.
export function parseArgs(argv) {
  const { flags } = parseFlags(argv, KNOWN_FLAGS);
  // Each flag says what it wants: --since/--until are dates and --issue-body is a draft slug,
  // so only --dir and --drift take the parser's default "a path argument" wording.
  const valued = (name, noun) => requireValue(flags, name, noun) ?? null;
  return {
    dir: requireValue(flags, "--dir") ?? claudeProjectsDir(),
    since: valued("--since", "a date"),
    until: valued("--until", "a date"),
    json: "--json" in flags,
    all: "--all" in flags,
    depth: "--depth" in flags,
    runChecks: "--run-checks" in flags,
    drift: valued("--drift"),
    issueBody: valued("--issue-body", "a culprit, compliance or unpriced-model slug"),
    run: valued("--run", "a run id or current"),
  };
}

export function isDevcycleSession(records) {
  for (const r of records) {
    if (DEVCYCLE_PREFIX.test(r.attributionSkill ?? "")) return true;
    const content = r.message?.content;
    if (!Array.isArray(content)) continue;
    // A `Skill` call naming one of devcycle's skills (`devcycle:write-issue`,
    // `devcycle:triage-issues`, since 2026-11-22) reaches this arm and marks the session
    // devcycle's; validate.mjs check 3 still forbids naming a playbook by a `devcycle:` id. It
    // also serves pre-v0.12 transcripts, which are the corpus on any machine that ran an earlier release.
    for (const item of content) {
      if (
        item &&
        item.type === "tool_use" &&
        item.name === "Skill" &&
        typeof item.input?.skill === "string" &&
        DEVCYCLE_PREFIX.test(item.input.skill)
      )
        return true;
    }
  }
  return false;
}

// How a request that names no model is tallied among the unpriced. It stays excluded from every
// figure, but is not a gap in the price table, so the unpriced-model draft leaves it out.
export const NO_MODEL_ID = "(none)";

// Cache-write pricing is the one genuinely unrecoverable number. A record carrying the 1h/5m split
// is priced exactly; one carrying only the flat counter is priced at the 5m rate and is understated
// by up to 60%. The band is bounded below by pricing every fallback-priced write at 5m and above by
// pricing them all at 1h.
export function costBand(records) {
  let exact = 0, exactTokens = 0, fallbackTokens = 0, fallbackDollarsAt5m = 0, fallbackDollarsAt1h = 0;
  for (const r of records) {
    const u = r.message?.usage ?? r.usage ?? {};
    const model = r.message?.model ?? r.model;
    const p = priceFor(model);
    // An unpriced model must not throw on `p.in` (costUSD guards the same way with `if (!p)`) and
    // must not enter the band's numerator OR its totalTokens denominator — leaving it in the
    // denominator while it prices at nothing would understate cost-per-token by exactly the
    // unpriced share, the same plausible-and-wrong shape the /1e6 fix above corrects. `costBand`
    // has no reference to the per-session `unpriced` tally (`:458`) to bump — the real partition
    // happens one level up, in Step 5.
    if (!p) continue;
    const inputPrice = priceAt(p, promptTokensOf(u)).in * speedMultiplier(u);
    const at5m = cacheWriteCost(u, inputPrice);
    if (at5m.split) {
      exact += at5m.perMillion;
      exactTokens += at5m.tokens;
    } else {
      fallbackTokens += at5m.tokens;
      fallbackDollarsAt5m += at5m.perMillion;
      fallbackDollarsAt1h += cacheWriteCost(u, inputPrice, CACHE_WRITE_1H_MULTIPLIER).perMillion;
    }
  }
  // Every cache-write token seen, split-priced or not — this is the denominator the report renders
  // as "% of cache-write tokens lack a TTL split", so it must be tokens, never a record count.
  const totalTokens = exactTokens + fallbackTokens;
  // p.in is dollars per MILLION tokens, same as costUSD — every dollar figure below must
  // divide by 1e6 or the report renders a figure six orders of magnitude too large.
  return {
    point: (exact + fallbackDollarsAt5m) / 1e6,
    low: (exact + fallbackDollarsAt5m) / 1e6,
    high: (exact + fallbackDollarsAt1h) / 1e6,
    fallbackShare: totalTokens === 0 ? 0 : fallbackTokens / totalTokens,
    collapsed: fallbackTokens === 0,
  };
}

const BANDS = [
  [50_000, "0-50k"],
  [100_000, "50-100k"],
  [150_000, "100-150k"],
  [200_000, "150-200k"],
  [300_000, "200-300k"],
];

export const BAND_LABELS = [...BANDS.map(([, label]) => label), "300k+"];

export function depthBand(depth) {
  for (const [ceiling, label] of BANDS) if (depth < ceiling) return label;
  return "300k+";
}

export const STANDALONE_TAGS = new Set([
  "devcycle:doctor", "devcycle:learn", "devcycle:maintain", "devcycle:review",
  "devcycle:verify", "devcycle:reconcile", "devcycle:onboard",
]);
// The release that introduced the run record (CHANGELOG.md 0.13.0); a session from before it
// legitimately has none.
export const RUN_RECORD_SINCE = "0.13.0";
// The first release that ships hooks/dispatch-sensor.mjs (assumption: the next minor); older runs cannot have agent-depth rows.
export const DEPTH_SENSOR_SINCE = "0.23.0";
// The first release that ships hooks/devcycle-mod.mjs (assumption: the next minor); older runs cannot have agent-trace rows.
export const MOD_SINCE = "0.24.0";
// The first release whose re-dispatches carry a cause (assumption: 0.34.1, re-checked at finish).
// Before it a killed attempt had no retry index and a missing report no dispatch row, so neither
// cause can be told; from it on re-dispatch counts rise for the same behaviour, which the report's
// split explains.
export const REDISPATCH_CAUSE_SINCE = "0.34.1";

// Doctor's dispatch figures leave reviewer rows out: counted, they would move each figure from the
// release that began writing them with no change in behaviour. A row with no role predates the field.
const nonReviewerDispatches = (record) => (record.dispatches ?? []).filter((d) => d.role !== "reviewer");

// Only task-intake.mjs writes implementer dispatch rows, so a previous attempt with a row reached intake:
// this attempt is a fix pass. One without was killed, interrupted or ended without output: a redo. The
// previous attempt may sit in an earlier session window of the same run, so the search ranges over the run.
export function redispatchCause(record, d) {
  const v = record.pluginVersion;
  if (!v || v === "unknown" || compareVersions(v, REDISPATCH_CAUSE_SINCE) < 0) return "unknown";
  const reached = (record.runDispatches ?? record.dispatches ?? []).some((p) => p.taskId === d.taskId && p.agentType === d.agentType && p.retryIndex === d.retryIndex - 1);
  return reached ? "fix-pass" : "redo";
}

export function redispatchCauses(record) {
  const counts = { "fix-pass": 0, redo: 0, unknown: 0 };
  for (const e of deriveEvents(record)) if (e.event === "re-dispatch") counts[e.cause]++;
  return counts;
}

// Why a forward-filled session has no run record: a standalone command mints none by design, a
// session from before 0.13.0 predates the record, and anything else expected one and is missing it.
export function splitReason({ firstTag = null, pluginVersion = null } = {}) {
  if (firstTag && STANDALONE_TAGS.has(firstTag)) return "standalone";
  if (!pluginVersion || pluginVersion === "unknown" || compareVersions(pluginVersion, RUN_RECORD_SINCE) < 0)
    return "predates-run-records";
  return "record-missing";
}

// These three measure rules that already exist in references/delegation.md but had no enforcement.
// A record-less session yields nothing at all rather than a misleading zero — absence of evidence.
export function emitComplianceCandidates(turns, record) {
  if (!record) return [];
  const out = [];

  // C1: playbooks/verifying-on-device.md dispatches agents/on-device-driver.md; driving a browser
  // is never the coordinator's. The most expensive session in the corpus cost $271.24 with
  // 103 computer and 38 javascript_tool calls on the main thread.
  // Bare names only: hooks/hooks.json puts a hook on every `mcp__claude-in-chrome__` call that
  // denies it from any origin but on-device-driver.
  const BROWSER_TOOLS = new Set([
    "computer", "javascript_tool",
  ]);
  const browser = turns.filter((t) => !t.isSidechain && BROWSER_TOOLS.has(t.toolName)).length;
  if (browser > 0)
    out.push({
      type: complianceType("main-thread-browser"),
      calls: browser,
      onDevicePath: record.stages?.find((s) => s.stage === "on-device")?.path ?? null,
      note: "no path permits the coordinator to drive a browser — dispatch on-device-driver",
      sessions_sampled: 1,
    });

  // C2: the rule exists at references/delegation.md:59; this makes the gap measurable.
  // Observed where the hooks module traced this window's governed subagents, self-reported (the
  // coordinator's own `dispatch.modelSource`) where it did not. The two are separate figures, never summed.
  const dispatches = nonReviewerDispatches(record);
  const observed = observedInheritance(record.agentTraces ?? [], dispatches);
  if (observed) {
    // Emitted for every observed window, inherited or not: the cohort's observedTotal is the denominator,
    // so a window with every subagent overridden must still count. complianceCandidatesOf drops a cohort
    // with nothing to report.
    out.push({ type: complianceType("inherited-model"), observedInherited: observed.inherited,
      observedTotal: observed.total, observedByModel: observed.byModel,
      selfReportDisagrees: observed.selfReportDisagrees, sessions_sampled: 1 });
  } else {
    const inheritedDispatches = dispatches.filter((d) => d.modelSource === "inherited");
    if (inheritedDispatches.length > 0) {
      const inheritedByModel = {};
      for (const d of inheritedDispatches) {
        const m = d.model ?? "(none)";
        inheritedByModel[m] = (inheritedByModel[m] ?? 0) + 1;
      }
      out.push({ type: complianceType("inherited-model"), inherited: inheritedDispatches.length,
        total: dispatches.length, inheritedByModel, sessions_sampled: 1 });
    }
  }

  // C3: Explore's startup floor is 13955 against a 32711 median, ~2.3x per dispatch.
  const gp = dispatches.filter((d) => d.agentType === "general-purpose").length;
  if (gp > 0) out.push({ type: complianceType("general-purpose-search"), count: gp, total: dispatches.length, sessions_sampled: 1 });

  // C4 (issue #139): reached execution and committed but recorded no workload — the collection the
  // commit-sensor hook (and finish's final refresh) should have written. Decided per run, not per
  // window (readRunRecords' commitRuns): the session that books a commit may not be the one the
  // sensor wrote the workload in (#668). GC3-safe by construction: no commits => silent; audit =>
  // silent (requestKind from the independent triage line, never the absent workload — the
  // non-circular signal); a workload anywhere in the run => silent; and a run predating the triage
  // capture (no triage line) => silent, excluding every historical orphan by construction.
  for (const run of record.commitRuns ?? [])
    if (!run.hasWorkload && run.requestKind && run.requestKind !== "audit")
      out.push({ type: complianceType("missing-workload"), runId: run.runId, commits: run.commits,
        requestKind: run.requestKind, sessions_sampled: 1 });

  // C5: planning produced a plan (planned tasks recorded) but no agent-depth row names the stage —
  // the dispatch-sensor hook was not loaded or missed, which must not read as "no dispatches".
  // Decided per run, not per window (readRunRecords' planningRuns): planning and execution always
  // run in different sessions, so no one window holds both the stage and the planned task count.
  for (const run of record.planningRuns ?? []) {
    const sensorShipped = run.pluginVersion && compareVersions(run.pluginVersion, DEPTH_SENSOR_SINCE) >= 0;
    if (sensorShipped && run.plannedTaskCount > 0 && run.planningDepthRows === 0)
      out.push({ type: complianceType("sensor-inactive"), stage: "planning", plannedTasks: run.plannedTaskCount, sessions_sampled: 1 });
  }

  // C6: the hooks module shipped and the dispatch-sensor saw subagents, but no agent-trace row was
  // written — the module did not run, which must not read as "nothing to observe".
  for (const run of record.traceRuns ?? []) {
    const modShipped = run.pluginVersion && compareVersions(run.pluginVersion, MOD_SINCE) >= 0;
    if (modShipped && run.depthRows > 0 && run.traceRows === 0)
      out.push({ type: complianceType("mod-inactive"), depthRows: run.depthRows, sessions_sampled: 1 });
  }

  return out;
}

// Who made the request: the dispatched agent type when attributed, otherwise which side of
// the main/subagent split it came from.
function agentTypeOf(r) {
  return r.attributionAgent ?? (r.isSidechain ? "subagent" : "main");
}

// Which transcript a record was appended to. Subagent transcripts carry their own agentId;
// everything else belongs to the session's own transcript.
function transcriptOf(r) {
  return r.agentId ?? r.sessionId ?? "main";
}

// Forward-fills attributionSkill within each transcript (main thread and each subagent's
// own transcript, kept separate via transcriptOf) from the last explicit tag through to
// that transcript's end or the next tag — a turn with no tag anywhere earlier in its own
// transcript stays unattributed. An entry tag is not a stage, so it fills a stage read off the
// turns themselves (stageSignal) instead of the tag's own name. A subagent's transcript carries no
// command tag of its own, so its turns before any tag take the stage of the main-thread turn that
// dispatched it (dispatchTurns), never whatever the main thread moved on to.
function attributeForwardFill(turns, { resumedStage = null, dispatchTurns = new Map() } = {}) {
  const byTranscript = new Map();
  turns.forEach((r, i) => {
    const key = transcriptOf(r);
    if (!byTranscript.has(key)) byTranscript.set(key, []);
    byTranscript.get(key).push(i);
  });
  const effective = new Array(turns.length).fill(undefined);
  // Main transcript first: a subagent's fill reads the stage already settled for its dispatch turn.
  const sidechainLast = [...byTranscript.values()].sort((a, b) => Boolean(turns[a[0]].agentId) - Boolean(turns[b[0]].agentId));
  for (const indices of sidechainLast) {
    let current, signalled = null;
    const dispatched = effective[dispatchTurns.get(bareAgentId(turns[indices[0]].agentId))];
    for (const i of indices) {
      // Claude Code stamps the running skill's tag on every turn of its invocation, so only a
      // different tag starts a new entry; a repeat of the current one keeps the signalled stage.
      if (turns[i].attributionSkill && turns[i].attributionSkill !== current) { current = turns[i].attributionSkill; signalled = null; }
      if (current && ENTRY_TAGS.has(current)) {
        // From the signal turn onward the stage is the signal's stage, until a different
        // tag or the next signal; turns before any signal are labelled unknown, never guessed.
        signalled = stageSignal(turns[i]) ?? signalled;
        // A /devcycle:continue session's own row names the stage it resumed, so its turns before any
        // signal are that stage rather than unknown.
        effective[i] = signalled ?? (current === "devcycle:continue" ? resumedStage : null) ?? UNKNOWN_STAGE[current];
      } else {
        effective[i] = current ?? dispatched;
      }
    }
  }
  return effective;
}

// Which main-thread turn made the call that started each subagent: the call's tool_use id joins it to
// the tool_result record naming the agent.
function dispatchTurnsOf(records, turns) {
  const turnOfCall = new Map();
  turns.forEach((r, i) => {
    if (r.isSidechain || !Array.isArray(r.message.content)) return;
    for (const c of r.message.content) if (c?.type === "tool_use") turnOfCall.set(c.id, i);
  });
  const dispatchTurns = new Map();
  for (const r of records) {
    const agentId = bareAgentId(r.toolUseResult?.agentId);
    if (r.isSidechain || !agentId || dispatchTurns.has(agentId) || !Array.isArray(r.message?.content)) continue;
    const call = r.message.content.find((c) => c?.type === "tool_result" && turnOfCall.has(c.tool_use_id));
    if (call) dispatchTurns.set(agentId, turnOfCall.get(call.tool_use_id));
  }
  return dispatchTurns;
}

// Bumped only when a run-record writer changes the shape this reader depends on — kept in step
// with data/run-record.schema.json's own `schemaVersion` const.
const CURRENT_SCHEMA_VERSION = 1;

// A cost row written before the price table knew its model is priced now from the tokens it recorded,
// the flat cache-write count at the 5-minute rate (references/impact-scoring.md § Repriced rows). Those
// tokens are the sum of the dispatch's requests, so a row whose long-prompt tier they leave open stays unpriced.
function reprice(row) {
  const price = priceFor(row.model);
  if (row.usd !== null || row.measurement !== `unpriced-model:${row.model}` || !price) return row;
  const usage = { input_tokens: row.inputTokens, cache_creation_input_tokens: row.cacheWriteTokens,
    cache_read_input_tokens: row.cacheReadTokens, output_tokens: row.outputTokens };
  if (price.longPrompt && row.turns !== 1 && promptTokensOf(usage) > price.longPrompt.over) return row;
  return { ...row, usd: costUSD(usage, row.model), repriced: true };
}

// Every run record file under `dir`, one per run and repository, or only those of `runId`.
function runRecordFiles(dir, runId) {
  let repos;
  try {
    repos = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    // A missing runs directory is the normal case for every session predating this cycle.
    // Any other error is a real fault and must not read as "no records".
    if (err.code !== "ENOENT" && err.code !== "ENOTDIR") throw err;
    return [];
  }
  const wanted = (name) => (runId ? name === `${runId}.jsonl` : name.endsWith(".jsonl"));
  return repos.filter((e) => e.isDirectory())
    .flatMap((repo) => readdirSync(join(dir, repo.name)).filter(wanted).map((name) => join(dir, repo.name, name)));
}

// A run's `run` row, which only the file of the repository folder that minted the run holds.
function runRowOf(files) {
  let row = null;
  for (const file of files)
    eachRecord(file, (o) => { if (o.kind === "run") row = o; }, { mustExist: true, lineFilter: (line) => line.includes('"run"') });
  return row;
}

// The run record is the machine-readable telemetry log; the ledger is the human-readable progress
// log. Neither reads the other — see references/ledger.md § The run record.
export function readRunRecords(dir = runsRoot(), { runId: asked } = {}) {
  const bySession = new Map();
  const files = runRecordFiles(dir, asked);
  const askedRow = asked ? runRowOf(files) : null;
  for (const file of files) {
    // Sequential per-file windowing: a run spanning several /devcycle:continue sessions
    // writes several `session` lines into one file, and each stage/dispatch/verdict line
    // belongs to whichever session line most recently preceded it — file order is the only
    // correlation the schema supports (session lines carry no timestamp; Task 37 dropped
    // firstSeen/lastSeen as dead fields). The run line's runId/pluginVersion/profile/knobs/
    // schemaMismatch are file-scoped, not window-scoped: they apply to every window in the
    // file and do not reset on a `session` line. When one run is asked for they are run-scoped:
    // every file starts from its id and `run` row.
    let runId = asked ?? null, pluginVersion = null, profile = null, knobs = null, schemaMismatch, triage = null, workload = null;
    const applyRunRow = (o) => {
      runId = o.runId; pluginVersion = o.pluginVersion; profile = o.profile; knobs = o.knobs;
      // Degrade, never error, never silently drop: a record from an unrecognized
      // schemaVersion is still read and returned, just flagged — summarizeSession decides
      // whether to trust it (falls back to forward-fill when schemaMismatch is set).
      if (o.schemaVersion !== CURRENT_SCHEMA_VERSION) schemaMismatch = true;
    };
    if (askedRow) applyRunRow(askedRow);
    let current = null;
    // The driver appends its `drive` row after the session it ran has ended, so the row is run-scoped
    // like `triage`, not window-scoped.
    const drives = [];
    // Also kept in file order across windows, which decides a session's last ending.
    const sessionEnds = [];
    // Sessions whose row says a person walks them, so each owes a session-end row.
    const walked = new Set();
    const windows = new Map(); // sessionHash -> { stages, dispatches, verdicts, events, workloads }, file order
    // A record's position in its file, counting damaged lines too: `lineFilter` sees every non-blank
    // line before it is parsed. A damaged line, the torn last one of a live file included, is skipped.
    let fileLine = -1;
    const countLine = () => { fileLine += 1; return true; };
    eachRecord(file, (o) => {
      if (o.kind === "run") applyRunRow(o);
      else if (o.kind === "session") {
        current = o.sessionHash;
        if (o.driven === false) walked.add(current);
        if (!windows.has(current))
          windows.set(current, { resumedStage: null, stages: [], dispatches: [], verdicts: [], events: [], workloads: [], lensCosts: [], commits: [], agentDepths: [], agentTraces: [], agentCosts: [], planStats: [], sessionEnds: [], guardDenials: [], findings: [] });
        // The stage a resume names rides on the session's first row that carries one.
        windows.get(current).resumedStage ??= o.stage || null;
      } else if (o.kind === "stage") { if (current) windows.get(current).stages.push(o); }
      else if (o.kind === "dispatch") { if (current) windows.get(current).dispatches.push({ ...o, fileLine }); }
      else if (o.kind === "verdict") { if (current) windows.get(current).verdicts.push(o); }
      else if (o.kind === "event") {
        if (current) windows.get(current).events.push(o);
      }
      else if (o.kind === "workload") { workload = o; if (current) windows.get(current).workloads.push(o); }
      else if (o.kind === "lens-cost") { if (current) windows.get(current).lensCosts.push(o); }
      else if (o.kind === "agent-depth") { if (current) windows.get(current).agentDepths.push(o); }
      else if (o.kind === "agent-trace") { if (current) windows.get(current).agentTraces.push(o); }
      else if (o.kind === "agent-cost") { if (current) windows.get(current).agentCosts.push(reprice(o)); }
      else if (o.kind === "plan-stats") { if (current) windows.get(current).planStats.push(o); }
      else if (o.kind === "commit") { if (current) windows.get(current).commits.push({ ...o, fileLine }); }
      else if (o.kind === "guard-denial") { if (current) windows.get(current).guardDenials.push(o); }
      else if (o.kind === "findings") { if (current) windows.get(current).findings.push(o); }
      else if (o.kind === "session-end") { if (current) { windows.get(current).sessionEnds.push(o); sessionEnds.push(o); } }
      else if (o.kind === "triage") { triage = { requestKind: o.requestKind, entryStage: o.entryStage }; }
      else if (o.kind === "drive") drives.push(o);
    }, { mustExist: true, lineFilter: countLine });
    // sensor-inactive is decided per run (see emitComplianceCandidates' C5); the run's summary
    // rides on its first planning window only, so the candidate fires at most once per run.
    const runWindows = [...windows.values()];
    const planningWindow = [...windows].find(([, w]) => w.stages.some((s) => s.stage === "planning"))?.[0];
    const planningRun = { runId, pluginVersion,
      plannedTaskCount: workload?.plannedTaskCount ?? 0,
      planningDepthRows: runWindows.flatMap((w) => w.agentDepths).filter((r) => r.stage === "planning").length };
    // mod-inactive and the COLLECTION GAP line are decided per run, like sensor-inactive, so the
    // comparison rides on the run's first window only. Distinct agentIds, not row counts: a
    // continued subagent writes another agent-trace row under the same id.
    const depthRows = runWindows.flatMap((w) => w.agentDepths);
    const traceRows = runWindows.flatMap((w) => w.agentTraces);
    const depthIds = new Set(depthRows.map((r) => r.agentId).filter(Boolean));
    const traceIds = new Set(traceRows.map((r) => r.agentId));
    const traceRun = { runId, pluginVersion, depthRows: depthRows.length, traceRows: traceRows.length,
      depthRowsWithoutId: depthRows.filter((r) => !r.agentId).length,
      onlyInDepth: [...depthIds].filter((id) => !traceIds.has(id)).length,
      onlyInTrace: [...traceIds].filter((id) => !depthIds.has(id)).length };
    const resetRun = { runId, walked: [...walked], latest: current,
      endings: [...new Map(sessionEnds.map((row) => [row.sessionHash, row])).values()] };
    // missing-workload is decided per run too; it rides on the first window that booked a commit.
    const commitWindow = [...windows].find(([, w]) => w.commits.length)?.[0];
    const commitRun = { runId, commits: runWindows.flatMap((w) => w.commits).length,
      requestKind: triage?.requestKind ?? null, hasWorkload: workload !== null };
    const firstWindow = [...windows.keys()][0];
    for (const [h, w] of windows) {
      // The run's workload is the last workload line in its file, whichever session wrote it (each
      // supersedes the one before); null when the run wrote none (GC3 — workload-unknown, not zero).
      const rec = { runId, pluginVersion, profile, knobs, schemaMismatch, triage, ...w,
        runDispatches: runWindows.flatMap((x) => x.dispatches),
        workload, commitRuns: h === commitWindow ? [commitRun] : [], planningRuns: h === planningWindow ? [planningRun] : [],
        traceRuns: h === firstWindow ? [traceRun] : [], resetRuns: h === firstWindow ? [resetRun] : [],
        drive: drives.length ? "auto" : "manual", driveRuns: h === firstWindow ? [{ runId, rows: drives }] : [] };
      const prior = bySession.get(h);
      bySession.set(h, prior
        ? { ...rec,
            stages: [...prior.stages, ...rec.stages],
            dispatches: [...prior.dispatches, ...rec.dispatches],
            runDispatches: [...prior.runDispatches, ...rec.runDispatches],
            verdicts: [...prior.verdicts, ...rec.verdicts],
            events: [...prior.events, ...rec.events],
            workloads: [...prior.workloads, ...rec.workloads],
            lensCosts: [...prior.lensCosts, ...rec.lensCosts],
            commits: [...prior.commits, ...rec.commits],
            agentDepths: [...prior.agentDepths, ...rec.agentDepths],
            agentTraces: [...prior.agentTraces, ...rec.agentTraces],
            agentCosts: [...prior.agentCosts, ...rec.agentCosts],
            planStats: [...prior.planStats, ...rec.planStats],
            sessionEnds: [...prior.sessionEnds, ...rec.sessionEnds],
            guardDenials: [...prior.guardDenials, ...rec.guardDenials],
            findings: [...prior.findings, ...rec.findings],
            planningRuns: [...prior.planningRuns, ...rec.planningRuns],
            traceRuns: [...prior.traceRuns, ...rec.traceRuns],
            commitRuns: [...prior.commitRuns, ...rec.commitRuns],
            resetRuns: [...prior.resetRuns, ...rec.resetRuns],
            driveRuns: [...prior.driveRuns, ...rec.driveRuns],
            drive: prior.drive === "auto" || rec.drive === "auto" ? "auto" : "manual",
            triage: rec.triage ?? prior.triage ?? null,
            resumedStage: rec.resumedStage ?? prior.resumedStage ?? null }
        : rec);
    }
  }
  return bySession;
}

// Cost lands on a stage because the record says so, not because a skill tag earlier in the
// transcript happened to still be the most recent one. Returns null when no record covers this
// session, so the caller falls back to attributeForwardFill for the 77 historical sessions.
export function attributeFromRecord(turns, record) {
  if (!record || !record.stages?.length) return null;
  const within = (t, a, b) => t >= Date.parse(a) && t < Date.parse(b);
  return turns.map((turn) => {
    const t = Date.parse(turn.timestamp);
    const stage = record.stages.find((s) => within(t, s.startedAt, s.endedAt));
    // Window-only by choice: this predicate never reads `d.agentId`, so it cannot tell two
    // concurrent dispatches apart. An agentId-carrying turn is left to the inferred label below
    // rather than attributed to an arbitrary overlapping dispatch; a NON-agentId turn (the common
    // case) resolves exactly only while a run's dispatch windows stay disjoint, and falls back to
    // first-match order where they overlap. `dispatch.agentId` — written by
    // `playbooks/executing-waves.md` step 4 — is the same identifier these turns carry, but in
    // its filename form (`agent-<hash>`, against the turn's bare `<hash>`), so an exact join needs
    // that prefix reconciled first: compared raw it silently never matches, the mismatch class
    // that already cost this file one dead agentId branch.
    const dispatch = record.dispatches.find((d) => within(t, d.startedAt, d.endedAt) && !turn.agentId);
    return {
      ...turn,
      stage: stage ? stage.stage : (record.resumedStage ?? "unattributed"),
      taskId: dispatch ? dispatch.taskId : null,
      attributionSource: dispatch || !turn.agentId ? "record" : "inferred",
    };
  });
}

// executing-waves.md step 6 legitimately appends a SECOND verdict line for the same
// taskId+round when the green gate rejects a round the reviewer already accepted — the
// run record stays append-only (both lines genuinely happened), so every read side collapses
// same-round verdicts to one outcome before counting anything. File order is chronological,
// so a later entry naturally overwrites an earlier one in the map, keeping the authoritative
// (latest) verdict for that round.
function collapseVerdicts(verdicts) {
  return [...new Map(
    (verdicts ?? []).map((v) => [`${v.taskId}:${v.round}`, v]),
  ).values()];
}

// Every token metric is paired with a quality signal, so a change that halves cost while doubling
// review rounds is visible as such. Absent for a record-less run — zero rounds would read as
// flawless work rather than as no data.
export function qualitySignals(record) {
  if (!record) return null;
  const dispatches = nonReviewerDispatches(record);
  const verdicts = collapseVerdicts(record.verdicts);
  const tasks = new Set([...dispatches, ...verdicts].map((d) => d.taskId)).size;
  const reviewRounds = verdicts.length;
  return {
    tasks,
    reviewRounds,
    retries: dispatches.filter((d) => (d.retryIndex ?? 0) > 0).length,
    blockingFindings: verdicts.reduce((n, v) => n + (v.blockingCount ?? 0), 0),
    conformanceFailures: verdicts.filter((v) => v.conformance === "fail").length,
    roundsPerTask: tasks === 0 ? 0 : reviewRounds / tasks,
  };
}

export function bump(map, key, amount) {
  map[key] = (map[key] ?? 0) + amount;
}

// Context growth between two consecutive requests is caused by whatever the previous request
// pulled in, so it is charged to that request's tool calls (split evenly across them).
function contentClasses(r) {
  const content = r?.message?.content;
  const names = [];
  if (Array.isArray(content))
    for (const item of content)
      if (item && item.type === "tool_use" && typeof item.name === "string") names.push(item.name);
  return names.length ? names : ["prompt"];
}

// No transcript carries an explicit session-end marker — verified against the whole corpus, where
// a finished session's tail is structurally identical to a live one's. Recency is therefore the
// only available signal, and it is an approximation, disclosed as one in the output.
export const IN_FLIGHT_MS = 30 * 60 * 1000;

export function isInFlight(newestRecordMs, nowMs = Date.now()) {
  return nowMs - newestRecordMs < IN_FLIGHT_MS;
}

// references/impact-scoring.md § The grouping key: the culprit-id when the event carries one,
// else (event, stage). One definition, read by impactScores and culpritsByKey alike.
export const impactKey = (e) => e.culprit ?? `${e.event}:${e.stage}`;

// The culprit slugs each impact key's events carried, so a table can name the vocabulary entry
// without impactScores having to key on it. A key whose events carry no slug is
// absent, never present with an empty list: absent is not "attributed to nothing".
function culpritsByKey(record) {
  const out = {};
  for (const e of journalEvents(record)) {
    if (!e.culprit) continue;
    const key = impactKey(e);
    (out[key] ??= new Set()).add(e.culprit);
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v].sort()]));
}

// What doctor-planning.mjs needs from one session's window, joined per run there; null without a record.
function planningRowsOf(record) {
  if (!record) return null;
  const planning = (record.stages ?? []).filter((s) => s.stage === "planning");
  const dispatches = nonReviewerDispatches(record);
  return {
    hasPlanning: planning.length > 0,
    planningMs: planning.reduce((n, s) => n + (Date.parse(s.endedAt) - Date.parse(s.startedAt)), 0),
    agentCosts: record.agentCosts ?? [],
    planStats: record.planStats ?? [],
    events: journalEvents(record),
    blocked: dispatches.filter((d) => d.outcome === "blocked").length,
    retried: dispatches.filter((d) => (d.retryIndex ?? 0) > 0).length,
    // The two sides of the task-size comparison; planningBreakdowns narrows them to one run.
    implementerDispatches: dispatches.filter((d) => d.role === "implementer"),
    commits: record.commits ?? [],
  };
}

// The entries whose `message.usage` block doctor cannot price as it expects: a count missing, a count
// it does not know, or a block on an entry that is not an assistant's. Claude Code's own synthetic
// entries stand for no request and are left out.
function usageGapsOf(records) {
  const gaps = { entries: 0, missing: {}, unknown: {}, entryTypes: {}, versions: [] };
  const versions = new Set();
  for (const r of records) {
    const usage = r.message?.usage;
    if (!usage || r.message.model === SYNTHETIC_MODEL) continue;
    const { missing, unknown } = usageFieldGaps(usage);
    const offType = r.type !== "assistant";
    if (!missing.length && !unknown.length && !offType) continue;
    gaps.entries += 1;
    for (const name of missing) bump(gaps.missing, name, 1);
    for (const name of unknown) bump(gaps.unknown, name, 1);
    if (offType) bump(gaps.entryTypes, r.type ?? "(none)", 1);
    if (r.version) versions.add(r.version);
  }
  gaps.versions = [...versions].sort(compareVersions);
  return gaps;
}

export function summarizeSession(sessionId, records, runRecords = new Map()) {
  const blocks = records.filter(isTurn);
  const tools = {};
  const models = {};
  const costByModel = {};
  const costByStage = {};
  const turnsByStage = {};
  const costByAgentType = {};
  const costByLens = {};
  const unpriced = {};
  const provisional = {};
  const priced = [];
  const bandCounts = Object.fromEntries(BAND_LABELS.map((l) => [l, 0]));
  const startupFloor = {};
  const carryWeighted = {};
  const dispatches = { total: 0, withoutModel: 0 };
  let totalCost = 0;

  // Measured over every record, not just turns: the newest thing written to the transcript is
  // what says whether the session is still going. A record with no readable timestamp simply
  // does not vote, and a session with none at all is treated as finished rather than dropped.
  let newestRecordMs = null;
  for (const r of records) {
    const t = Date.parse(r?.timestamp ?? "");
    if (Number.isFinite(t) && (newestRecordMs === null || t > newestRecordMs)) newestRecordMs = t;
  }

  // The run record is the preferred source: it joins cost to a stage window (and a dispatch's
  // taskId) directly, rather than inferring it from the last skill tag seen in the transcript.
  // Falls back to forward-fill for the 77 sessions written before this cycle had a record to join,
  // and for a record whose schemaVersion this reader does not recognize — treated the same as
  // "no record" rather than trusted or rejected outright (see readRunRecords' schemaMismatch tag).
  const record = runRecords.get(hashSession(sessionId));
  const attributionRecord = record?.schemaMismatch ? null : record;
  let pluginVersion = record?.pluginVersion ?? null;
  // Already recorded per run (run-record.schema.json's `run` kind) and already parsed by
  // readRunRecords; this is the first consumer. No transcript-side fallback exists for
  // profile — a session with no record simply has none.
  const profile = record?.profile ?? null;
  // No transcript-side fallback for knobs (unlike pluginVersion, above) — a session with no
  // knob data (pre branch-fix-2-3's --knob wiring, or a run that never resolved the knob)
  // reads as absent, never an error.
  const knobs = record?.knobs ?? null;
  const attributed = attributeFromRecord(blocks, attributionRecord) ??
    attributeForwardFill(blocks, { resumedStage: record?.resumedStage, dispatchTurns: dispatchTurnsOf(records, blocks) })
      .map((skill, i) => ({ ...blocks[i], stage: skill, attributionSource: "forward-filled" }));
  // Attribution runs over the records, so a stage signal in a later block is not read back onto an
  // earlier one; the request then lands in the stage its first record was attributed to.
  const turns = collapseRequests(attributed);
  const depths = turns.map((r) => contextDepth(r.message.usage));
  // Session-level rollup of the same source attributeFromRecord already decided per turn: this
  // session's whole attribution came from the run record only when one was found and it actually
  // covered the session with stages — the exact condition attributeFromRecord itself guards on
  // (`if (!record || !record.stages?.length) return null;`) — otherwise every turn fell back to
  // attributeForwardFill uniformly, so "forward-filled" is never a per-turn mix at this level.
  const attributionSource = attributionRecord && attributionRecord.stages?.length ? "record" : "forward-filled";
  // The main transcript's own first devcycle tag: what the session was entered as, which is what
  // decides both the entry-tag bucket and why a forward-filled session has no record.
  const firstTag = turns.find((r) => !r.isSidechain && !r.agentId && DEVCYCLE_PREFIX.test(r.attributionSkill ?? ""))?.attributionSkill ?? null;
  const attributionEntry = firstTag && ENTRY_TAGS.has(firstTag) ? firstTag : null;
  // Coordinator-reported per-lens cost, taken straight off the run record's lens-cost lines — not
  // joined to a transcript turn, so it does not depend on attribution trust (schemaMismatch et al.).
  for (const lc of record?.lensCosts ?? []) bump(costByLens, lc.lens, lc.cost ?? 0);
  // One entry per tool call (not per turn — a turn can carry several), the shape
  // emitComplianceCandidates' C1 check needs.
  const toolCallEvents = [];
  turns.forEach((r) => {
    const model = r.message.model;
    if (model) models[model] = (models[model] ?? 0) + 1;
    const stage = r.stage ?? "unattributed";
    (turnsByStage[stage] ??= { main: 0, subagent: 0 })[r.isSidechain ? "subagent" : "main"] += 1;
    const dollars = costUSD(r.message.usage, model);
    if (dollars === null) {
      const estimate = provisionalCostUSD(r.message.usage, model);
      if (estimate) {
        const entry = (provisional[model] ??= { requests: 0, dollars: 0, basedOn: estimate.basedOn });
        entry.requests += 1;
        entry.dollars += estimate.dollars;
      } else {
        bump(unpriced, model ?? NO_MODEL_ID, 1);
      }
    } else {
      totalCost += dollars;
      bump(costByModel, model, dollars);
      bump(costByStage, stage, dollars);
      bump(costByAgentType, agentTypeOf(r), dollars);
      priced.push(r);
    }
    bandCounts[depthBand(contextDepth(r.message.usage))] += 1;
    if (!pluginVersion) {
      const extracted = extractPluginVersion(r);
      if (extracted) pluginVersion = extracted;
    }
    const content = r.message.content;
    if (!Array.isArray(content)) return;
    for (const item of content) {
      if (!item || item.type !== "tool_use" || typeof item.name !== "string") continue;
      tools[item.name] = (tools[item.name] ?? 0) + 1;
      toolCallEvents.push({ isSidechain: r.isSidechain, toolName: item.name });
      if (DISPATCH_TOOLS.has(item.name)) {
        dispatches.total += 1;
        if (!item.input?.model) dispatches.withoutModel += 1;
      }
    }
  });

  // Per-transcript sequencing: a subagent's context is its own, so its startup floor and its
  // carry cost are measured against its own transcript rather than the session as a whole.
  const byTranscript = new Map();
  for (const r of turns) {
    const key = transcriptOf(r);
    if (!byTranscript.has(key)) byTranscript.set(key, []);
    byTranscript.get(key).push(r);
  }
  for (const seq of byTranscript.values()) {
    (startupFloor[agentTypeOf(seq[0])] ??= []).push(contextDepth(seq[0].message.usage));
    for (let i = 0; i < seq.length; i++) {
      const added = Math.max(
        0,
        contextDepth(seq[i].message.usage) - (i === 0 ? 0 : contextDepth(seq[i - 1].message.usage)),
      );
      const later = seq.length - 1 - i;
      if (!added || !later) continue;
      const classes = i === 0 ? ["startup"] : contentClasses(seq[i - 1]);
      for (const c of classes) bump(carryWeighted, c, (added * later) / classes.length);
    }
  }

  return {
    id: sessionId.slice(0, 8),
    turns: turns.length,
    mainTurns: turns.filter((r) => !r.isSidechain).length,
    subagentTurns: turns.filter((r) => r.isSidechain).length,
    medianDepth: median(depths),
    maxDepth: depths.length ? Math.max(...depths) : 0,
    tools,
    costUSD: totalCost,
    costByModel,
    costByStage,
    turnsByStage,
    costByAgentType,
    costByLens,
    agentDepths: record?.agentDepths ?? [],
    guardDenials: record?.guardDenials ?? [],
    planningRows: planningRowsOf(record),
    reviewRows: reviewRowsOf(record),
    traceGaps: (record?.traceRuns ?? []).filter((r) => r.depthRows > 0 && r.traceRows > 0 && r.onlyInDepth + r.onlyInTrace > 0),
    bandCounts,
    startupFloor,
    carryWeighted,
    dispatches,
    unpriced,
    provisional,
    cacheBand: costBand(priced),
    usageGaps: usageGapsOf(records),
    models,
    profile: profile ?? "unknown",
    pluginVersion: pluginVersion ?? "unknown",
    knobs,
    // The full session id is still in hand here and the record is already resolved; a summary
    // carries only `id: sessionId.slice(0, 8)`, so nothing downstream could redo this join.
    runId: record?.runId ?? null,
    // The run's drive cohort and, on its first window only, its drive rows; null without a record.
    drive: record?.drive ?? null,
    driveRuns: record?.driveRuns ?? [],
    resetRuns: record?.resetRuns ?? [],
    // The run's last workload line, joined by readRunRecords; null when the run wrote none (GC3).
    // wroteWorkload says whether this session wrote one of the run's workload lines itself.
    workload: record?.workload ?? null,
    wroteWorkload: (record?.workloads?.length ?? 0) > 0,
    // References/impact-scoring.md owns the formula; this is the only call site that scores a
    // session, and every table downstream reads the result rather than recomputing it.
    impact: record ? impactScores(record, costByStage) : null,
    redispatchCauses: record ? redispatchCauses(record) : null,
    culpritsByKey: culpritsByKey(record),
    attributionSource,
    firstTag,
    attributionEntry,
    attributionSplitReason: attributionSource === "forward-filled"
      ? splitReason({ firstTag, pluginVersion: pluginVersion ?? "unknown" })
      : null,
    complianceCandidates: emitComplianceCandidates(toolCallEvents, record),
    inFlight: newestRecordMs !== null && isInFlight(newestRecordMs),
    quality: qualitySignals(record),
  };
}

// Malformed JSON lines are skipped, not fatal — transcripts are appended live
// and the last line may be partial. Delegates to the streaming reader so a whole transcript is
// never held as one string: the tolerance and the ENOENT-is-empty contract live in eachRecord.
export const readRecords = (file) => allRecords(file);

export function inWindow(timestamp, since, until) {
  if (!since && !until) return true;
  if (!timestamp) return false;
  const t = new Date(timestamp).getTime();
  if (since && t < new Date(since).getTime()) return false;
  if (until && t > new Date(until).getTime()) return false;
  return true;
}

// A session's own transcript and its subagents' transcripts are one session's records, so the group
// key is the owning session. Paths only: nothing is read here, which is what lets the caller hold one
// session's records at a time instead of the whole corpus.
export function groupFilesBySession(files) {
  const groups = new Map();
  for (const file of files) {
    const key = owningSession(file);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(file);
  }
  return groups;
}

// The transcript files of one run, found through its records and not through the devcycle tag, with
// how many of its sessions were recorded, how many still have a transcript, and how many of those
// another run also names. A session is matched by the hash of its file's owning session id.
export function runCorpus(runId, files, dir = runsRoot()) {
  const own = RUN_ID.test(runId) ? runRecordFiles(dir, runId) : [];
  if (own.length === 0) throw new Error(`no run record holds run ${runId}`);
  const runRecords = readRunRecords(dir, { runId });
  const found = new Set();
  const kept = files.filter((file) => {
    const hash = hashSession(owningSession(file));
    if (!runRecords.has(hash)) return false;
    found.add(hash);
    return true;
  });
  if (kept.length === 0)
    throw new Error(`run ${runId} cannot be reported: none of its ${runRecords.size} session(s) has a transcript left`);
  const shared = new Set();
  for (const file of runRecordFiles(dir).filter((f) => !own.includes(f)))
    eachRecord(file, (row) => { if (row.kind === "session" && found.has(row.sessionHash)) shared.add(row.sessionHash); },
      { mustExist: true, lineFilter: (line) => line.includes('"session"') });
  return { files: kept, runRecords, recorded: runRecords.size, read: found.size, shared: shared.size };
}

const turnCount = (records) => records.reduce((n, r) => n + (isTurn(r) ? 1 : 0), 0);

// What a session's main transcript says it cost, and whether the session went on after saying so. Order
// means nothing across files, so each is read by itself; a session id held by two counts the higher total.
function claudeTotalOf(mainTranscripts) {
  let best = null;
  for (const records of mainTranscripts) {
    let last = null;
    for (const r of records) {
      const entry = costStateOf(r);
      if (entry) last = { ...entry, outdated: false };
      else if (last && isTurn(r)) last.outdated = true;
    }
    if (last && (!best || (last.totalUSD ?? -1) > (best.totalUSD ?? -1))) best = last;
  }
  return best;
}

/**
 * Claude Code's own total for a session beside doctor's figure. Only `compared` has a difference.
 * @typedef {object} SecondTotal
 * @property {"compared"|"none"|"unreadable"|"cut"|"outdated"} state
 * @property {number} doctorUSD the measured cost plus the estimate for provisionally priced models
 * @property {number} [claudeUSD] compared only
 * @property {number} [notExplainedUSD] compared only: claudeUSD minus doctorUSD
 * @property {boolean} [incomplete] compared only: Claude Code had no price for a model it ran
 * @property {string[]} [badFields] unreadable only: the fields that are missing or changed
 * @property {string[]} [versions] unreadable only: the Claude Code versions of the session's records
 */

/** @returns {SecondTotal} */
function compareTotals(claude, summary, records, windowed) {
  const doctorUSD = summary.costUSD + Object.values(summary.provisional).reduce((n, p) => n + p.dollars, 0);
  if (!claude) return { state: "none", doctorUSD };
  if (claude.badFields.length) {
    const versions = [...new Set(records.map((r) => r.version).filter(Boolean))].sort(compareVersions);
    return { state: "unreadable", doctorUSD, badFields: claude.badFields, versions };
  }
  if (turnCount(windowed) !== turnCount(records)) return { state: "cut", doctorUSD };
  if (claude.outdated) return { state: "outdated", doctorUSD };
  return { state: "compared", claudeUSD: claude.totalUSD, doctorUSD, notExplainedUSD: claude.totalUSD - doctorUSD, incomplete: claude.incomplete };
}

// One session's summary per requested window, from a single read of its files. `windows` is a list of
// { since, until }; the result is aligned with it, with null where the session contributes nothing.
// The records are unreachable once this returns, so peak memory tracks the largest session.
export function summarizeSessionGroup(key, files, windows, args, runRecords) {
  // Not records.push(...allRecords(file)): a spread passes every record as an argument, and a very
  // large transcript exceeds the call-stack argument limit.
  const transcripts = files.map((file) => ({ file, records: allRecords(file) }));
  const records = transcripts.flatMap((t) => t.records);
  // Membership is a session-level property, so it is decided over every record; the window then
  // narrows only what gets measured.
  if (!args.all && !isDevcycleSession(records)) return windows.map(() => null);
  const sessionId = records.find((r) => r.sessionId)?.sessionId ?? key;
  // Read before the window is applied: a cost-state entry has no timestamp, so every window drops it.
  const claude = claudeTotalOf(transcripts.filter(({ file }) => basename(file, ".jsonl") === owningSession(file)).map((t) => t.records));
  return windows.map(({ since, until }) => {
    const windowed = records.filter((r) => inWindow(r.timestamp, since, until));
    if (windowed.length === 0) return null;
    const summary = summarizeSession(sessionId, windowed, runRecords);
    return { ...summary, secondTotal: compareTotals(claude, summary, records, windowed) };
  });
}

// The current window and the preceding one differ only in their bounds: same membership rule, same
// skip of a session with nothing inside the window, same session-id resolution. They share
// summarizeSessionGroup because the report subtracts one window from the other and calls the
// difference a trend — two copies that drifted apart would be measuring two different corpora and
// reporting the gap between them as a change in cost. The preceding window has to be summarized
// separately: `inWindow` filters records before summarizeSession ever sees them, so its cost is not
// recoverable from `sessions` at any granularity. Only built when a window was requested — `null`
// rather than `[]`, because "no window to compare against" is not "the previous window was empty",
// and the tables render those two differently.
export function summarizeCorpus(files, args, runRecords) {
  const windows = [{ since: args.since, until: args.until }];
  if (args.since) {
    const untilMs = args.until ? new Date(args.until).getTime() : Date.now();
    const sinceMs = new Date(args.since).getTime();
    const span = untilMs - sinceMs;
    windows.push({ since: new Date(sinceMs - span).toISOString(), until: args.since });
  }
  const sessions = [];
  const previousSessions = args.since ? [] : null;
  for (const [key, groupFiles] of groupFilesBySession(files)) {
    const [current, previous] = summarizeSessionGroup(key, groupFiles, windows, args, runRecords);
    if (current) sessions.push(current);
    if (previous) previousSessions.push(previous);
  }
  return { sessions, previousSessions };
}

// references/impact-scoring.md owns this formula; this is its only implementation. Four of the
// eight signals the design names are not written to the journal at all — they are already
// reconstructible from verdict and dispatch lines, so writing them too would be a second source
// of the same truth.
export function deriveEvents(record) {
  const out = [];
  const stageOf = (ts) =>
    (record.stages ?? []).find((s) => ts >= Date.parse(s.startedAt) && ts < Date.parse(s.endedAt))?.stage
    ?? "unattributed";
  // A run written by a version that journals review-reject at the writer carries explicit events;
  // deriving them again from its verdict lines would count every rejection twice. An older run
  // carries none and keeps its derived ones (references/impact-scoring.md § Signals that are derived).
  const explicitReject = (record.events ?? []).some((e) => e.event === "review-reject");
  for (const v of collapseVerdicts(record.verdicts)) {
    if (v.blockingCount > 0 || v.conformance === "fail") {
      if (!explicitReject) out.push({ event: "review-reject", stage: "execution", task: v.taskId, ts: null });
    } else if (v.round === 1 && v.blockingCount === 0 && v.conformance === "pass") {
      out.push({ event: "first-round-accept", stage: "execution", task: v.taskId, ts: null });
    }
  }
  const byTask = new Map();
  for (const d of nonReviewerDispatches(record)) {
    if (d.retryIndex > 0)
      out.push({ event: "re-dispatch", stage: stageOf(Date.parse(d.startedAt)), task: d.taskId, ts: d.startedAt, cause: redispatchCause(record, d),
        ...(d.agentId ? { agentId: d.agentId } : {}) });
    if (!byTask.has(d.taskId)) byTask.set(d.taskId, []);
    byTask.get(d.taskId).push(d);
  }
  for (const [taskId, ds] of byTask) {
    // Where tiers are recorded, a model change alone may be the ladder's own fast-to-session climb.
    const escalated = ds.some((d) => d.tier)
      ? ds.some((d) => d.tier === "escalated")
      : new Set(ds.map((d) => d.model)).size > 1;
    if (escalated)
      out.push({ event: "escalation", stage: stageOf(Date.parse(ds[0].startedAt)), task: taskId, ts: ds[0].startedAt });
  }
  return out;
}

// Mean per-dispatch cost of the stage the event occurred in. Returns null — never 0 — when the
// stage has no dispatches in the window or no cost recorded: unmeasurable is not free.
export function attributedCost(stage, record, costByStage) {
  const occurrences = (record.stages ?? []).filter((s) => s.stage === stage);
  if (!occurrences.length) return null;
  const within = (t, a, b) => t >= Date.parse(a) && t < Date.parse(b);
  const n = nonReviewerDispatches(record).filter((d) =>
    occurrences.some((s) => within(Date.parse(d.startedAt), s.startedAt, s.endedAt))
  ).length;
  const cost = costByStage?.[stage];
  if (n === 0 || cost === undefined) return null;
  return cost / n;
}

// Every event one run produced, journaled and derived alike, in one place. impactScores and
// summarizeSession both need this set, and two copies of the concatenation would be two places
// for the derived-signal list to drift out of step with references/impact-scoring.md.
export function journalEvents(record) {
  if (!record) return [];
  return [...(record.events ?? []), ...deriveEvents(record)];
}

// Markers that a gate, review or check ran, or which review engine ran: none is friction, whatever
// its result. A stop request between driven sessions and a brainstorm's research verdict are markers
// too, and so is `advisor-cap`, which only older records carry.
const NEUTRAL_EVENTS = new Set(["gate-ran", "spec-review", "review-depth", "stop-request", "advisor-cap", "research-verdict", "fix-round-gate"]);

// The rows the re-dispatched agent wrote for this dispatch: one agent may answer for several, so a row
// belongs to the latest dispatch of that agent started before it.
function ownCostRows(e, record) {
  const agentId = bareAgentId(e.agentId);
  if (e.event !== "re-dispatch" || !agentId) return [];
  const start = Date.parse(e.ts);
  const next = Math.min(...(record.dispatches ?? []).filter((d) => bareAgentId(d.agentId) === agentId)
    .map((d) => Date.parse(d.startedAt)).filter((t) => t > start));
  return (record.agentCosts ?? []).filter((r) =>
    bareAgentId(r.agentId) === agentId && Date.parse(r.ts) >= start && Date.parse(r.ts) < next);
}

// What one event cost and how that was priced (references/impact-scoring.md § The formula); a null
// usd is unpriced.
function eventCost(e, record, costByStage) {
  const own = ownCostRows(e, record);
  if (!own.length) return { usd: attributedCost(e.stage, record, costByStage), estimated: true, repriced: false };
  const priced = own.every((r) => typeof r.usd === "number");
  return { usd: priced ? own.reduce((n, r) => n + r.usd, 0) : null, estimated: false, repriced: own.some((r) => r.repriced) };
}

export function impactScores(record, costByStage) {
  const byKey = new Map();
  for (const e of journalEvents(record)) {
    if (NEUTRAL_EVENTS.has(e.event)) continue;
    const key = impactKey(e);
    if (!byKey.has(key))
      byKey.set(key, { key, event: e.event, stage: e.stage, frequency: 0, pricedImpact: 0, priced: 0, estimated: 0, repriced: 0 });
    const agg = byKey.get(key);
    agg.frequency += 1;
    const cost = eventCost(e, record, costByStage);
    if (cost.usd === null) continue;
    agg.pricedImpact += cost.usd;
    agg.priced += 1;
    agg.estimated += cost.estimated ? 1 : 0;
    agg.repriced += cost.repriced ? 1 : 0;
  }
  return [...byKey.values()].map(({ pricedImpact, ...row }) => ({
    ...row,
    impact: row.priced < row.frequency ? null : pricedImpact,
    pricedImpact: row.priced ? pricedImpact : null,
  }));
}
