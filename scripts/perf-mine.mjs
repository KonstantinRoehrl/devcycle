// Mines devcycle's own run records and the Claude Code transcripts they name into a per-stage timing
// baseline (#650): wall-clock, user wait, agent-active time, and agent-active time split into
// agent work, devcycle machine time and devcycle-driven model time. Offline and read-only: it spends
// nothing and never reads a transcript the run record does not name by session hash.
//
// DEFINITIONS below is the one owner of every timing definition. The report prints it, and the audit
// and the decision entry cite it instead of restating it.
//
// A figure whose source record is missing is `null` (the word "unknown" in markdown), never 0: a zero
// means the source was read and held none. A run with any session transcript missing therefore reads
// unknown for every figure that comes from transcripts.
import { readdirSync } from "node:fs";
import { cpus } from "node:os";
import { spawnSync } from "node:child_process";
import { basename, dirname, join } from "node:path";
import { eachRecord, allRecords } from "../src/core/jsonl.mjs";
import { agentsDir } from "../src/core/claude/transcripts.mjs";
import { runTranscripts } from "./run-transcripts.mjs";
import { TIMELINE, lastUsageOf } from "../src/measure/depth-probe.mjs";
import { contextDepth } from "../src/core/pure/depth-bands.mjs";
import platform from "../workflows/lib/platform.js";
import { median } from "../src/core/pure/median.mjs";
import { compareVersions } from "../src/core/pure/versions.mjs";
import { readJson } from "../src/core/json-file.mjs";

export const DEFINITIONS = `## Definitions

- **Run window per stage.** The union of the intervals of every \`stage\` row of that run and stage, each from \`startedAt\` to \`endedAt\`. A stage often has several overlapping rows, so rows are never summed. Wall-clock is the union's length.
- **Session placement.** A transcript record goes to the stage whose window contains its timestamp. A session is attended or unattended by its \`session\` row's \`driven\` flag, and its span (first record to last) is cut to each stage's windows.
- **User wait.** The gap before a user prompt (a \`user\` record with text, not a tool result and not meta) or before the answer to an \`AskUserQuestion\`, measured from the previous \`user\` or \`assistant\` record of the same transcript. A \`user\` record Claude Code writes when a background task or agent finishes (\`origin.kind\` of \`task-notification\`) is not a prompt, and neither is a tool result or a meta record. A session's first record has no wait. The gaps between the main sessions of a stage count as user wait too, except inside a \`drive\` row's window. Each wait is cut to the stage window it lands in, and the waits of a stage are merged as intervals, so a stage's user wait never exceeds its wall-clock. A wait over 20 minutes inside a stage is also listed as idle.
- **Agent-active.** Wall-clock minus user wait.
- **Attended and unattended.** A stage's session span is split by the \`driven\` flag; its user wait is split the same way, by the session the waiting gap lies in, and its agent-active time is that span minus that wait. The gaps between sessions belong to neither: their wait is its own figure (\`between sessions\`), and their hand-off and the stage time outside every session are not split. An unattended wait is the gap before a prompt the driver injected, not a person's wait. An attended session can stay open while the driver's sessions run, so the two classes overlap in time and do not add up to the stage.
- **Agent-active, split three ways.**
  1. **devcycle machine time**, each item its own column: (a) hooks, the slowest matching hook per event times its calls, filled in by the bench and unknown here; (b) boundary scripts, every \`Bash\` call running a script under the installed plugin root, from the \`tool_use\` record to its \`tool_result\`; (c) \`capture-evidence.mjs\` calls, kept out of (b); (d) dispatch latency, an \`Agent\` call to the subagent transcript's first record and its last record to the result; (e) session start-up, a session's first record to its first assistant record; (f) driver hand-off, a gap between two sessions that falls inside a \`drive\` row's window.
  2. **devcycle-driven model time.** The generation time of an assistant turn (its timestamp minus the previous record's) whose every tool call targets devcycle: a plugin script, a read or write under the plugin or \`.devcycle/\`, an \`AskUserQuestion\`, or a \`devcycle:\` skill. A turn with any other tool call, or none, is agent work. Review rounds are their own sub-row: each reviewer named by the run record's \`agent-depth\` rows counts once, in the stage of its first row, from the first to the last record of its own transcript. The duration a row recorded is not read.
  3. **Agent work.** The wall-clock left after the union of their time intervals: the time intervals of every machine item (b to f), devcycle-driven model turn and review round, plus the user waits, are merged inside the stage window, so work that ran in parallel counts once, and the remainder is agent work. Hooks have no intervals: when the bench figure is present it is subtracted as a sum. An item with no source at all (hooks without the bench, review rounds in a run with no \`agent-depth\` row) is left out and listed unknown, so the agent work then reads as an upper bound.
- **Columns sum, agent work does not.** Each machine, driven-model and review-rounds column adds its own items one by one, so parallel implementers or parallel reviewers make a column larger than the time they took; the hooks column, which the bench fills in, adds every call the same way. No column is critical-path time. Only agent work uses the union.
- **Reviewer context.** The peak is the largest context of any one request in a branch-review reviewer's transcript (input, cache-read and cache-write tokens), joined to its \`agent-depth\` row by agent id. The row's own token count is the last request's, which is low again after a compaction, so it is not the peak. The breach share is the rows whose depth reads \`breach\` over the rows whose depth is known. A row does not say whether its reviewer was a lens or the refutation reader, so both figures cover both. Standalone reviews have no run record and are not counted.
- **Timeline layers.** \`timeline\` cuts every lane into back-to-back segments, each in one layer: \`model\` (a request running), \`hooks\` (a hook whose record holds its duration), \`tools\` (a tool call running), \`harness\` (Claude Code or the driver between two steps), \`wait\` (waiting for the person, another lane or the API), \`person\` (the person's own lane) and \`unexplained\` (no record accounts for the gap). A request shows over a hook and a hook over a tool call; of overlapping calls, the one that ends last.
- **Timeline model labels.** A request runs from its \`api-request\` record to its last block. \`thinking\` and \`tool input\` are the blocks that carry their own duration, \`first byte\` is the time before the first of them and \`text\` is the rest. A request of text alone, or one missing a duration it should carry, is \`undivided\` as a whole. A \`tool input\` segment also says what the call writes: \`bookkeeping\` (devcycle's state, scripts and dispatches), \`code\` or \`other\`. A tool call's segment says the same of what it runs. A shell command is \`code\` when it reads or edits repo files: a \`cat\`, \`head\`, \`tail\`, \`sed\`, \`awk\`, \`grep\` or \`ls\` naming a file outside \`/tmp\`, \`rg\`, \`find\`, a recursive \`grep\`, \`git diff\`, \`show\`, \`grep\` or \`blame\`, a heredoc or print redirected into a file, or a script fed to \`python\`, \`node\` or \`ruby\` that names a relative file.
- **Timeline tool labels.** A shell call is labelled by what it runs: \`gate\` (\`capture-evidence\`, \`task-verdict\`, \`task-commit\`, \`base-proof\`, \`fix-round-gate\`), \`ci\`, \`tests and builds\`, \`poll\` (a devcycle script with \`--await\` or \`--wait\`, or a command that sleeps or follows a file), \`devcycle script\`, \`other shell\`. Other tools are \`read\`, \`edit\`, \`web\`, \`skill\`, \`mcp\`, \`agent launch\` and \`other tool\`. A call that asked to run in the background, and every \`Monitor\`, is \`background launch\` in the calling lane, and its work is a lane of its own. A call whose result record carries a \`toolDenialKind\` other than \`interrupted\` did not run (a hook or a permission rule denied it, auto mode denied it or gave no verdict, the person rejected it, or it was skipped): it is \`refused call\` whatever it asked for. An interrupted one may have run and keeps its label.
- **Test runs.** The \`tests\` table of \`report\` lists every command labelled \`tests and builds\` once, by who ran it (a session is the coordinator; a background command counts for the thread that started it) and by its widest test run: the whole suite or gate, named files or tests, or no tests. Its path hours are the label's path time and its rows add up to it. What counts as a test run, also behind a wrapper such as \`env\`, \`timeout\` or \`xargs\` or inside a group, is \`scripts/test-width.mjs\`'s, for the label and the width alike. A devcycle script called through a shell variable that the same command sets to the plugin's directory counts as that script everywhere, so such a gate call is a \`gate\`.
- **Timeline harness labels.** \`harness\` time runs from a prompt, result or notice to the next request (\`prompt to next request\`, \`result to next request\`, \`notice to next request\`). \`driver hand-over\` is a gap inside a \`drive\` row's window: between driven sessions, before the driver's next prompt in a driven session, or where an attended session or the driver's command waits and no driven session runs. \`drive\` rows at most 5 s apart count as one window. \`hand-back\` runs from a subagent's last block to its report being queued, \`notice delivery\` is a notice for work already done before the gap began, \`permission wait\` is the time a tool call was held before it ran, which only a trace export given with \`--spans\` records (joined by tool call id), and \`between hooks\` is the rest of a gap that hooks cut.
- **Timeline waits.** A \`wait\` names what it waited for, the API or a lane: the person (\`answer\`, \`prompt\`, \`between sessions\`), an \`agent\`, a \`background task\`, or what a \`poll\` watched. A blocking command that Claude Code moved to the background keeps its tool label and waits for the task's lane. A session that is not driven and sits idle inside a \`drive\` row's window waits for each \`driven session\` while it runs. So does the driver, or its watcher, run as a command by such a session, over that command's whole time; what no driven session covers there is \`driver hand-over\` inside a window and the command's own label outside one. A \`poll\` is never taken to watch that command. The \`wait delay\` is the part of a wait after the awaited work was done; the moment waited for is the wait's end less its delay, which can be before the awaited lane ends. A wait is \`inferred\` when no record names what it waited for. A background command which polls and ends more than two minutes after the work it is matched to is an \`unknown wait\` from then on, since no record names what it waited for. A gap that holds a request without a reply, or a failure Claude Code wrote in a reply's place, waits on the API from that request on: \`usage limit\`, \`computer asleep\` or, for every other, \`API retries\`. A request is named by the failure that follows it before the next one, and the wait lasts until a reply, a tool result or a prompt. A gap that ends at a person's prompt stays their \`prompt\` wait.
- **Critical path.** \`timeline\` follows the run backwards from the segment that ends it, in one lane at any moment. At a \`wait\` it takes the delay as \`late notice\` and goes on in the awaited lane; work already done when the wait began makes the whole wait \`late notice\`. At a lane's first segment it follows the \`link\` into the lane, and time between the link's two ends is \`start-up\`; time between a lane's last segment and a later moment waited for is \`hand-back\`. Per stage the path is cut to the stage's windows and its rows add to wall-clock. Path time in the person's lane inside the user wait is the path's user wait, and outside it the row \`user wait booked to the next stage\`; path time in any other lane inside the user wait is work that ran during a wait; wall-clock less both is agent-active, checked against \`mine\`'s. Window time before the run's first or after its last record is \`no transcript record\`. Path time inside a session and no stage window is counted apart.
- **Priority label.** The cross-check on the critical path's totals: every instant of the run is labelled once, without links, by the highest-ranked segment of any lane, in the order \`model\`, \`tools\`, \`hooks\`, \`harness\`, \`person\`, a \`poll\`, a \`wait\` on the API, a \`wait\` on another lane, \`unexplained\`, and among equals by the one that ends last; an \`unknown wait\` ranks with a \`wait\` on the API. Cut to a stage's windows, its minutes add to wall-clock as the path's do; they are printed in a column of their own.
- **Timeline links.** A \`link\` says which instant of one lane another depended on: \`launch\`, \`handback\`, \`poll\`, \`question\`, \`answer\` or \`session\`. It is \`recorded\` when a record names it and \`inferred\` when it is worked out from times. A \`session\` link into a session comes from the earlier session that ends last; into a driven session, from the driven session before it when the driver went straight on (only drive-window time between the two), else from the driver's own command when one is running. One also runs from each \`driven session\` to whatever waited for it. Path time is \`inferred\` when the link or wait that led the path into its lane is, and in an \`unknown wait\` whatever led there.
- **Unexplained path time.** \`unexplained\` is path time no record accounts for: a gap in a lane, a wait whose lane is not there or had not started, a lane nothing launched or links that lead back to where the path has been (the path then goes back to the latest activity that had ended), or window time with no transcript record. The reported share is that on the path over the path's length.
- **What-if.** A replay of the run's dependencies in which every segment of a class, \`late notice\` and \`start-up\` included, keeps 1 less the share of its duration. A wait ends at the later of its own start and the awaited moment's new time plus its delay, also when that work was done before the wait began, and a lane starts from its link's new time; the saving is the recorded length less the replayed one. Each change \`timeline\` lists is replayed alone, so its rows do not add up. Changes named together are one replay, never a sum. \`repeated-gates\` is every gate run of a task after its first. \`devcycle\` shortens everything except \`read\`, \`edit\` and \`other shell\` calls and \`tool input\` aimed at repo code, \`tests and builds\` and the run's last gate. A replay does not model machine load, a cap on parallel agents, or work that would be done differently once something else is faster.
- **Elapsed time.** Elapsed time is the critical path's length, from a run's first record to its last.
- **Over many runs.** \`timeline --since\` reads the runs of a version range that reached execution and have their session transcripts, and gives the median and nearest-rank p90 over them. A critical-path row is a layer and a label: a run's time for it is summed over its stages, a run without the row held none, and its share is its time in all runs over all runs' path length. \`no transcript record\` is not on the path, though its share is taken of the path's length. Path time inside a session and outside every stage is in no row. The unexplained share and the share outside every stage are likewise all runs' time over all runs' path length. A run's agent-active time is the critical path's, added over its stages. The share of path time reached over inferred links is all runs' inferred path time over all runs' path length.
- **Questions to the person.** A question is an answered \`AskUserQuestion\` dialog; a prompt typed after a pause is not one. Its wait is the time the dialog shows in the person's lane, and a \`drive\` row's window inside that time cuts it in two parts of one question. Other work is time within a wait in which another lane ran a request, a hook or a tool call other than a \`poll\`. Time a task was ready is the path time of an \`answer\` wait between the start of the execution stage and the first dispatch of a task with no dependencies that is first dispatched before that stage ends: one dispatched only later, such as a branch-review fix, did not exist yet. The run record says neither which other tasks a task needs nor which wave the plan holds it for, so a task with dependencies never counts as ready and one held for a later wave does: the figure can read low or high. It is unknown without a \`dispatch\` row. Two kinds of dialog are not counted: one whose whole wait is inside a \`drive\` row's window, which reads as \`driver hand-over\`, and one covered throughout by a parallel call that ends later, which shows in its place.
- **Gate runs.** A gate run is a shell call labelled \`gate\` that names a task; a \`refused call\` is not one, since it did not run. A \`task-next\` call is labelled \`gate\` only when the line it prints says it took a verdict step or waited on one, and names the task only when that line returns the step, so a run spread over several calls counts once. One that waited with \`--wait\` is a \`poll\` up to the end of the first review agent that ends inside it, and the \`gate\` from there. Its later gate runs are those of each task after that task's first, and a fix is a failed gate run of a task followed by one that did not fail. A gate run failed only when the call itself failed, not when the command it captured did. Fixes read unknown when a run has gate runs and none has a recorded outcome.
- **Pinned sample.** \`--as-of <time>\` reads nothing recorded after that instant: later run-record rows and transcript records are left out, and so is a run that started later. \`--finished\` keeps the runs that hold a \`finish\` stage row by then; \`report\` applies it to every figure but the target table's rows over every run that reached execution. The same command then gives the same figures for as long as the run records and transcripts stay on disk.
- **Target measure.** Elapsed time for the speed target is a run's stage wall-clock, added over its stages (\`mine\`'s figure). It leaves out what no stage window covers (before the first stage row, between stages and after the last), which the critical path's length counts. A replay against the target shortens only what lies inside a stage window and takes the saving from that sum. Its agent-active figure takes off what the same replay saves with the person's segments kept as recorded.
- **Rerun cause.** A rerun is a gate run of the same task, script and phase as an earlier one of the run. It is \`a capture lost without evidence\` when the earlier one was a foreground capture call that failed and printed no report line (a \`refused call\` is no gate run, so it is never the earlier one), \`a red result that was fixed\` when the earlier one was red (its call failed, or its report line gave a non-zero exit) and this one was not, outside the \`red\` phase, and \`unattributed\` otherwise. No rule names \`a sibling's files\`: a transcript does not say whose files made a run red.
- **Trace comparison.** \`timeline --spans\` joins a request span of a trace export to the transcript's request by response id or request id, and gives the trace's time to first byte less the length of that request's \`first byte\` segment; a request without one is not compared. Permission wait is that of spans joined to the run's tool calls by id, an \`AskUserQuestion\` dialog left out. It and hook time are the trace's own, summed over threads, not critical-path time. A hook span names no record of the run, so hook spans are picked by the run's time and a file should hold one run's.
- **Unknown is never zero, never negative.** A figure whose source record is missing reads \`unknown\` (\`null\` in JSON). A zero means the source was read and held none. Review rounds and agent work read unknown when a reviewer's row has no agent id or its transcript is missing; agent work also when the remainder would be negative. Aggregates count only the runs where a figure is known.
`;

// Where the plugin keeps the scripts it runs: scripts/, and src/<domain>/ for a domain that has moved (#593).
// src/core/ holds modules only, which prose names without running them.
export const SCRIPT_DIR = String.raw`(?:scripts|src/(?!core/)[a-z]+)`;
export const PLUGIN_SCRIPT_RE = new RegExp(String.raw`(?:plugins/cache/devcycle/devcycle/[^/\s"']+|\$\{?CLAUDE_PLUGIN_ROOT\}?)/${SCRIPT_DIR}/([a-z0-9-]+)\.mjs`);

// A plugin directory kept in a shell variable: `P=<plugin root>; node $P/scripts/x.mjs`.
const PLUGIN_VAR_RE = /(?:^|[\s;&(])([A-Za-z_]\w*)=(["']?)([^\s"';&]*plugins\/cache\/devcycle\/devcycle\/[^\s"';&]+)\2/g;

/** A command with each variable it sets to a path under the installed plugin written out, so its scripts are recognised. */
export function withPluginPaths(command) {
  const paths = [...command.matchAll(PLUGIN_VAR_RE)].map(([, name, , path]) => [name, path]);
  return paths.reduce((text, [name, path]) => text.replace(new RegExp(`\\$(?:\\{${name}\\}|${name}\\b)`, "g"), () => path), command);
}

const IDLE_MS = 20 * 60_000;
const MACHINE_FIELDS = ["hooksMs", "scriptsMs", "captureMs", "dispatchMs", "startupMs", "driverHandoffMs"];
const AGGREGATED = [
  "wallMs", "userWaitMs", "agentActiveMs", "attendedMs", "unattendedMs",
  "attendedWaitMs", "unattendedWaitMs", "betweenSessionsWaitMs", "attendedActiveMs", "unattendedActiveMs",
  ...MACHINE_FIELDS.map((f) => `machine.${f}`), "drivenModelMs", "reviewRoundsMs", "agentWorkMs",
];
const DEFAULT_SINCE = "0.40.0";
const REVIEWER = "devcycle:red-team-reviewer";
// When to reopen the decision that branch review does not split a diff (#651, docs/decisions/README.md, 2026-12-20).
export const REVIEW_REVISIT = Object.freeze({ peakP90: 400_000, breachShare: 0.02 });

const sum = (values) => values.reduce((a, b) => a + b, 0);
const time = (value) => {
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : t;
};
const pathValue = (obj, dotted) => dotted.split(".").reduce((o, k) => o?.[k], obj);

/**
 * Sorted intervals with every overlapping or touching pair merged.
 * @param {Array<[number, number]>} intervals
 * @returns {Array<[number, number]>}
 */
export function unionWindows(intervals) {
  const merged = [];
  for (const [start, end] of [...intervals].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

// What was recorded no later than `asOf` (epoch ms, or undefined for all of it). A run-record row or a
// transcript record that holds no time is kept.
export const rowsAsOf = (rows, asOf) => rows.filter((row) => !(Date.parse(row.ts ?? row.endedAt ?? row.startedAt) > asOf));
export const loadAsOf = (load, asOf) => (file) => load(file).filter((rec) => !(Date.parse(rec.timestamp) > asOf));

/** The parts of the interval [a, b] inside the merged `windows`. */
export const clip = ([a, b], windows) =>
  windows.map(([x, y]) => [Math.max(a, x), Math.min(b, y)]).filter(([lo, hi]) => hi > lo);

const without = ([a, b], windows) => {
  const pieces = [];
  let from = a;
  for (const [x, y] of windows) {
    if (y <= from || x >= b) continue;
    if (x > from) pieces.push([from, x]);
    from = Math.max(from, y);
  }
  if (from < b) pieces.push([from, b]);
  return pieces;
};

const length = ([a, b]) => b - a;

/**
 * One row per `hooks/hooks.json` hook, in file order, with how often it ran given the tool calls.
 * A PreToolUse or PostToolUse hook runs once per call of every tool its matcher matches, a Stop hook
 * once per stop and a SubagentStop hook once per subagent. An event the sources cannot count is `null`.
 * @param {object} hooksJson parsed hooks.json
 * @param {Record<string, number>} toolCalls tool_use blocks per tool name
 * @param {{ stops: number, subagents: number }} counts
 * @returns {Array<{ event: string, matcher: string, script: string, calls: number|null }>}
 */
export function hookCalls(hooksJson, toolCalls, counts) {
  const rows = [];
  for (const [event, groups] of Object.entries(hooksJson.hooks ?? {})) {
    for (const group of groups) {
      const matcher = group.matcher ?? "";
      const matches = matcher === "" || matcher === "*" ? () => true : ((re) => (name) => re.test(name))(new RegExp(`^(?:${matcher})$`));
      for (const hook of group.hooks ?? []) {
        const script = /([^/\\"'\s]+\.mjs)/.exec(hook.command ?? "")?.[1] ?? "unknown";
        let calls = null;
        if (event === "PreToolUse" || event === "PostToolUse")
          calls = sum(Object.entries(toolCalls).filter(([name]) => matches(name)).map(([, n]) => n));
        else if (event === "Stop") calls = counts.stops;
        else if (event === "SubagentStop") calls = counts.subagents;
        rows.push({ event, matcher, script, calls });
      }
    }
  }
  return rows;
}

const blocksOf = (rec) => (Array.isArray(rec.message?.content) ? rec.message.content : []);

/** Whether a `user` record is a person's or the driver's prompt, not a tool result, a meta record or a background notice. */
export const isUserPrompt = (rec) => !rec.isMeta && rec.origin?.kind !== "task-notification"
  && (typeof rec.message?.content === "string" || (blocksOf(rec).some((b) => b.type === "text") && !blocksOf(rec).some((b) => b.type === "tool_result")));

// Whether a tool call reads devcycle's instructions or writes its state, per DEFINITIONS (2).
function targetsDevcycle(use) {
  const input = use.input ?? {};
  switch (use.name) {
    case "Bash": return PLUGIN_SCRIPT_RE.test(withPluginPaths(input.command ?? ""));
    case "Read": case "Write": case "Edit": {
      const file = input.file_path ?? "";
      return file.includes("/plugins/cache/devcycle/") || file.includes("/.devcycle/");
    }
    case "AskUserQuestion": return true;
    case "Skill": return String(input.skill ?? "").startsWith("devcycle:");
    default: return false;
  }
}

// One transcript into placed events. `main` marks a session transcript (user waits and start-up are
// only defined there); a subagent transcript contributes tool calls, scripts and model turns.
function scan(records, { main, agents = new Map() }) {
  const events = [];
  const uses = new Map();
  let unknownShapes = 0;
  let first = null;
  let last = null;
  let prev = null;
  let sawAssistant = false;
  for (const rec of records) {
    if (!TIMELINE.has(rec.type)) continue;
    const ts = time(rec.timestamp);
    if (ts === null) {
      unknownShapes += 1;
      continue;
    }
    first ??= ts;
    last = ts;
    if (rec.type === "system") {
      if (rec.subtype === "stop_hook_summary") events.push({ kind: "stop", ts });
      continue;
    }
    if (rec.type === "assistant") {
      const toolUses = blocksOf(rec).filter((b) => b.type === "tool_use");
      for (const b of toolUses) {
        uses.set(b.id, { name: b.name, input: b.input, ts });
        events.push({ kind: "tool", ts, name: b.name });
      }
      if (main && !sawAssistant) events.push({ kind: "startup", ts: first, ms: ts - first, spans: [[first, ts]] });
      else if (prev !== null && toolUses.length && toolUses.every(targetsDevcycle)) events.push({ kind: "driven", ts, ms: ts - prev, spans: [[prev, ts]] });
      sawAssistant = true;
    } else {
      const results = blocksOf(rec).filter((b) => b.type === "tool_result");
      for (const result of results) {
        const use = uses.get(result.tool_use_id);
        if (use?.name === "Bash") {
          const found = [...withPluginPaths(use.input?.command ?? "").matchAll(new RegExp(PLUGIN_SCRIPT_RE.source, "g"))].map((m) => m[1]);
          if (found.length) events.push({ kind: found.includes("capture-evidence") ? "capture" : "script", name: found[0], ts: use.ts, ms: ts - use.ts, spans: [[use.ts, ts]] });
        } else if (use?.name === "Agent" && main) {
          const agent = agents.get(rec.toolUseResult?.agentId);
          if (agent?.first != null) {
            const launch = agent.first - use.ts;
            const completed = rec.toolUseResult?.status === "completed";
            const back = completed ? ts - agent.last : 0;
            events.push({ kind: "dispatch", ts: use.ts, ms: launch + back, spans: [[use.ts, agent.first], ...(completed ? [[agent.last, ts]] : [])] });
          }
        }
      }
      const prompt = isUserPrompt(rec);
      const answer = results.some((r) => uses.get(r.tool_use_id)?.name === "AskUserQuestion");
      if (main && (prompt || answer) && prev !== null) events.push({ kind: "wait", ts, ms: ts - prev, spans: [[prev, ts]] });
    }
    prev = ts;
  }
  return { events, unknownShapes, first, last };
}

const emptyStage = (windows) => ({
  windows, waitSpans: null, wallMs: sum(windows.map(length)), userWaitMs: null, idle: [], agentActiveMs: null, attendedMs: null, unattendedMs: null,
  attendedWaitMs: null, unattendedWaitMs: null, betweenSessionsWaitMs: null, attendedActiveMs: null, unattendedActiveMs: null, busyMs: null,
  machine: Object.fromEntries(MACHINE_FIELDS.map((f) => [f, null])),
  drivenModelMs: null, reviewRoundsMs: null, agentWorkMs: null, unknown: [], toolCalls: {}, stops: 0, subagents: 0,
});

// Recomputes what depends on the other figures: agent active, agent work and the unknown list. Agent
// work is the wall-clock outside `busyMs` (the union of the waits and every item with an interval) less
// the hooks sum; with no `busyMs`, or a negative remainder, it is unknown.
function derive(stage) {
  stage.agentActiveMs = stage.userWaitMs === null ? null : stage.wallMs - stage.userWaitMs;
  const remainder = stage.agentActiveMs === null || stage.busyMs === null ? null : stage.wallMs - stage.busyMs - (stage.machine.hooksMs ?? 0);
  stage.agentWorkMs = remainder === null || remainder < 0 ? null : remainder;
  stage.unknown = AGGREGATED.slice(1).filter((field) => pathValue(stage, field) === null);
}

const DEPTHS_BEST_FIRST = ["unknown", "ok", "warn", "breach"];

// One entry per branch-review reviewer, however often it stopped, at its worst depth; a row with no
// agent id counts as a reviewer of its own. `peak` is null when the transcript was not found.
function reviewersOf(depthRows, sessions) {
  const peaks = new Map();
  for (const sub of sessions.flatMap((s) => s.subagents ?? [])) {
    for (const { context } of sub.records) if (context > (peaks.get(sub.agentId) ?? 0)) peaks.set(sub.agentId, context);
  }
  const reviewers = new Map();
  for (const row of depthRows.filter((r) => r.stage === "branch-review" && r.agentType === REVIEWER)) {
    const key = row.agentId ?? row;
    const depth = row.depth ?? "unknown";
    const seen = reviewers.get(key);
    if (!seen || DEPTHS_BEST_FIRST.indexOf(depth) > DEPTHS_BEST_FIRST.indexOf(seen.depth)) {
      reviewers.set(key, { peak: peaks.get(row.agentId) ?? null, depth });
    }
  }
  return [...reviewers.values()];
}

// One entry per reviewer of any stage, in the stage of its first row; a row with no agent id stands alone.
function reviewRoundsOf(depthRows) {
  const reviews = new Map();
  for (const row of depthRows.filter((r) => String(r.agentType).includes("review"))) {
    const key = row.agentId ?? row;
    if (!reviews.has(key)) reviews.set(key, { stage: row.stage, agentId: row.agentId });
  }
  return [...reviews.values()];
}

let hooksJsonCache;
const pluginHooksJson = () => (hooksJsonCache ??= readJson(new URL("../hooks/hooks.json", import.meta.url)));

/**
 * One run's timing, per stage. `records: null` on a session means its transcript was not found.
 * `stops`, `subagents` and `toolCalls` of a stage whose transcripts are missing are 0 and {} only
 * because their types are pinned: that stage's `userWaitMs` is `null`, which is what says unknown.
 * @param {{ rows: object[], label: string, sessions: Array<{ sessionHash: string, driven: boolean, records: object[]|null, subagents: Array<{ agentId: string, records: object[] }> }> }} run
 */
export function mineRun({ rows, label, sessions }) {
  const runRow = rows.find((r) => r.kind === "run") ?? {};
  const windowsOf = new Map();
  for (const row of rows.filter((r) => r.kind === "stage")) {
    const [a, b] = [time(row.startedAt), time(row.endedAt)];
    if (a === null || b === null || b < a) continue;
    windowsOf.set(row.stage, [...(windowsOf.get(row.stage) ?? []), [a, b]]);
  }
  const windows = new Map([...windowsOf].map(([stage, w]) => [stage, unionWindows(w)]));
  const stageAt = (ts) => [...windows].find(([, w]) => w.some(([a, b]) => ts >= a && ts <= b))?.[0] ?? null;
  const driveWindows = unionWindows(rows.filter((r) => r.kind === "drive").flatMap((r) => {
    const [a, b] = [time(r.startedAt), time(r.endedAt)];
    return a === null || b === null || b < a ? [] : [[a, b]];
  }));
  const depthRows = rows.filter((r) => r.kind === "agent-depth");
  const known = sessions.length > 0 && sessions.every((s) => s.records);

  const stages = {};
  for (const [name, w] of windows) stages[name] = emptyStage(w);

  const run = { runId: runRow.runId ?? "", repo: label, pluginVersion: runRow.pluginVersion ?? "", toolCalls: {}, hookCalls: [], scripts: {}, captures: [], reviewers: reviewersOf(depthRows, sessions), unknownShapes: 0, stages };
  if (!known) {
    for (const stage of Object.values(stages)) derive(stage);
    return run;
  }

  const spans = [];
  const events = [];
  const transcripts = new Map();
  for (const session of sessions) {
    const agents = new Map();
    for (const sub of session.subagents ?? []) {
      const scanned = scan(sub.records, { main: false });
      run.unknownShapes += scanned.unknownShapes;
      agents.set(sub.agentId, scanned);
      transcripts.set(sub.agentId, scanned);
      events.push(...scanned.events);
      if (scanned.first !== null) events.push({ kind: "subagent", ts: scanned.first });
    }
    const main = scan(session.records, { main: true, agents });
    run.unknownShapes += main.unknownShapes;
    events.push(...main.events.map((ev) => (ev.kind === "wait" ? { ...ev, driven: session.driven } : ev)));
    if (main.first !== null) spans.push({ span: [main.first, main.last], driven: session.driven });
  }

  // Per stage, the intervals behind its figures, so waits and machine items can be merged rather than added.
  const acc = new Map(Object.keys(stages).map((name) => [name, { wait: { all: [], attended: [], unattended: [], between: [] }, items: [], span: { attended: [], unattended: [] } }]));
  for (const [name, stage] of Object.entries(stages)) {
    Object.assign(stage, { userWaitMs: 0, attendedMs: 0, unattendedMs: 0, drivenModelMs: 0 });
    for (const field of MACHINE_FIELDS) stage.machine[field] = field === "hooksMs" ? null : 0;
  }
  const reviews = reviewRoundsOf(depthRows);
  for (const [name, stage] of Object.entries(stages)) {
    const found = reviews.filter((r) => r.stage === name).map((r) => transcripts.get(r.agentId));
    if (found.some((t) => t === undefined || t.first === null)) {
      acc.get(name).reviewUnread = true;
      continue;
    }
    const intervals = found.map((t) => [t.first, t.last]);
    if (depthRows.length) stage.reviewRoundsMs = sum(intervals.map(length));
    acc.get(name).items.push(...intervals.flatMap((interval) => clip(interval, windows.get(name))));
  }
  const addWait = (name, from, to, kind) => {
    const stage = stages[name];
    const pieces = clip([from, to], windows.get(name));
    const ms = sum(pieces.map(length));
    if (ms === 0) return;
    if (ms > IDLE_MS) stage.idle.push({ ms });
    acc.get(name).wait.all.push(...pieces);
    acc.get(name).wait[kind].push(...pieces);
  };
  for (const ev of events) {
    if (ev.kind === "tool") run.toolCalls[ev.name] = (run.toolCalls[ev.name] ?? 0) + 1;
    if (ev.kind === "script") (run.scripts[ev.name] ??= []).push(ev.ms);
    if (ev.kind === "capture") run.captures.push(ev.ms);
    const name = stageAt(ev.ts);
    const stage = stages[name];
    if (!stage) continue;
    if (ev.kind === "tool") stage.toolCalls[ev.name] = (stage.toolCalls[ev.name] ?? 0) + 1;
    else if (ev.kind === "stop") stage.stops += 1;
    else if (ev.kind === "subagent") stage.subagents += 1;
    else if (ev.kind === "wait") addWait(name, ev.spans[0][0], ev.spans[0][1], ev.driven ? "unattended" : "attended");
    else if (ev.kind === "driven") stage.drivenModelMs += ev.ms;
    else if (ev.kind === "script") stage.machine.scriptsMs += ev.ms;
    else if (ev.kind === "capture") stage.machine.captureMs += ev.ms;
    else if (ev.kind === "dispatch") stage.machine.dispatchMs += ev.ms;
    else if (ev.kind === "startup") stage.machine.startupMs += ev.ms;
    if (ev.spans && ev.kind !== "wait") acc.get(name).items.push(...ev.spans.flatMap((span) => clip(span, windows.get(name))));
  }

  for (const { span, driven } of spans) {
    for (const name of Object.keys(stages)) acc.get(name).span[driven ? "unattended" : "attended"].push(...clip(span, windows.get(name)));
  }
  // The gaps between main sessions: where one session ended and the next began.
  let cursor = null;
  for (const { span: [start, end] } of [...spans].sort((a, b) => a.span[0] - b.span[0])) {
    if (cursor !== null && start > cursor) {
      for (const [name, stage] of Object.entries(stages)) {
        for (const piece of clip([cursor, start], windows.get(name))) {
          const handoff = clip(piece, driveWindows);
          stage.machine.driverHandoffMs += sum(handoff.map(length));
          acc.get(name).items.push(...handoff);
          for (const rest of without(piece, driveWindows)) addWait(name, rest[0], rest[1], "between");
        }
      }
    }
    cursor = Math.max(cursor ?? end, end);
  }

  const total = (intervals) => sum(unionWindows(intervals).map(length));
  for (const [name, stage] of Object.entries(stages)) {
    const { wait, items, span, reviewUnread } = acc.get(name);
    stage.waitSpans = unionWindows(wait.all);
    stage.userWaitMs = sum(stage.waitSpans.map(length));
    stage.attendedMs = total(span.attended);
    stage.unattendedMs = total(span.unattended);
    stage.attendedWaitMs = total(wait.attended);
    stage.unattendedWaitMs = total(wait.unattended);
    stage.betweenSessionsWaitMs = total(wait.between);
    stage.attendedActiveMs = stage.attendedMs - stage.attendedWaitMs;
    stage.unattendedActiveMs = stage.unattendedMs - stage.unattendedWaitMs;
    stage.busyMs = reviewUnread ? null : total([...wait.all, ...items]);
  }

  for (const stage of Object.values(stages)) derive(stage);
  const totals = { stops: sum(Object.values(stages).map((s) => s.stops)), subagents: sum(Object.values(stages).map((s) => s.subagents)) };
  run.hookCalls = hookCalls(pluginHooksJson(), run.toolCalls, totals);
  return run;
}

/** Nearest-rank p90 and the median, over the known values only. */
export function statOf(values) {
  if (!values.length) return { median: null, p90: null, n: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  return { median: median(sorted), p90: sorted[Math.ceil(0.9 * sorted.length) - 1], n: sorted.length };
}

function aggregateOf(runs) {
  const aggregate = {};
  for (const name of new Set(runs.flatMap((r) => Object.keys(r.stages)))) {
    const stages = runs.map((r) => r.stages[name]).filter(Boolean);
    aggregate[name] = Object.fromEntries(AGGREGATED.map((field) =>
      [field, statOf(stages.map((s) => pathValue(s, field)).filter((v) => v !== null && v !== undefined))]));
  }
  return aggregate;
}

/**
 * The branch-review reviewers of every run against the two thresholds that reopen #651.
 * @param {object[]} runs
 */
export function reviewerContext(runs) {
  const rows = runs.flatMap((r) => r.reviewers ?? []);
  const known = rows.filter((r) => r.depth !== "unknown");
  const breaches = known.filter((r) => r.depth === "breach").length;
  const peak = statOf(rows.map((r) => r.peak).filter((p) => p !== null));
  const breachShare = known.length ? breaches / known.length : null;
  return { rows: rows.length, peak, depthKnown: known.length, breaches, breachShare,
    revisit: (peak.p90 ?? 0) > REVIEW_REVISIT.peakP90 || (breachShare ?? 0) > REVIEW_REVISIT.breachShare };
}

/**
 * Fills each stage's hooks column from `hooksMsFor`, then recomputes agent work, the unknown lists and
 * the aggregate. A stage whose transcripts were missing stays unknown: its call counts are not data.
 * @param {object} result a MineResult
 * @param {(stage: object) => number|null} hooksMsFor
 */
export function withHooks(result, hooksMsFor) {
  const next = structuredClone(result);
  for (const run of next.runs) {
    for (const stage of Object.values(run.stages)) {
      if (stage.userWaitMs !== null) stage.machine.hooksMs = hooksMsFor(stage);
      derive(stage);
    }
  }
  next.aggregate = aggregateOf(next.runs);
  return next;
}

// The installed Claude Code version, or "unknown": a missing binary and the platform layer's refusal to
// start the real one under a test both read unknown, never the CI pin's version.
function claudeVersion() {
  try {
    const spec = platform.spawnSpec("claude", ["--version"]);
    const probe = spawnSync(spec.file, spec.args, { encoding: "utf8", timeout: 10_000, ...spec.options, windowsHide: true });
    return probe.status === 0 && probe.stdout.trim() ? probe.stdout.trim() : "unknown";
  } catch {
    return "unknown";
  }
}

let environmentCache;
function environment() {
  if (!environmentCache) {
    environmentCache = {
      machine: cpus()[0]?.model ?? "unknown",
      node: process.version,
      claude: claudeVersion(),
    };
  }
  return environmentCache;
}

const labelOf = (slug, labels, raw) => {
  if (raw) return slug;
  if (labels[slug]) return labels[slug];
  if (slug.startsWith("devcycle-")) return "devcycle";
  return `repo ${/-([0-9a-f]{8})$/.exec(slug)?.[1] ?? "unlabelled"}`;
};

// A transcript, reduced to the fields mining reads: a whole transcript of full records would not fit.
function slimRecord(rec) {
  const out = { type: rec.type, timestamp: rec.timestamp };
  if (rec.isMeta) out.isMeta = true;
  if (rec.origin?.kind) out.origin = { kind: rec.origin.kind };
  if (rec.subtype) out.subtype = rec.subtype;
  const billed = lastUsageOf(rec);
  if (billed) out.context = contextDepth(billed.usage);
  const content = rec.message?.content;
  if (typeof content === "string") out.message = { content: "text" };
  else if (Array.isArray(content)) {
    out.message = {
      content: content.map((b) => {
        if (b?.type === "tool_use") return { type: "tool_use", id: b.id, name: b.name, input: { command: b.input?.command, file_path: b.input?.file_path, skill: b.input?.skill } };
        if (b?.type === "tool_result") return { type: "tool_result", tool_use_id: b.tool_use_id };
        return { type: b?.type };
      }),
    };
  }
  if (rec.toolUseResult && typeof rec.toolUseResult === "object") out.toolUseResult = { agentId: rec.toolUseResult.agentId, status: rec.toolUseResult.status };
  return out;
}

function loadTranscript(file) {
  const records = [];
  eachRecord(file, (rec) => {
    if (TIMELINE.has(rec?.type)) records.push(slimRecord(rec));
  });
  return records;
}

function subagentFiles(mainFile) {
  const dir = agentsDir(dirname(mainFile), basename(mainFile, ".jsonl"));
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.sort().flatMap((name) => {
    const agentId = /^agent-(.+)\.jsonl$/.exec(name)?.[1];
    return agentId ? [{ agentId, file: join(dir, name) }] : [];
  });
}

/** One session transcript and those of its subagents, each read by `load`. */
export function readSession(mainFile, load = loadTranscript) {
  return { records: load(mainFile), subagents: subagentFiles(mainFile).map(({ agentId, file }) => ({ agentId, records: load(file) })) };
}

/**
 * The sessions a run record's rows name, with their transcripts read by `load`. A session whose
 * transcript is not found has `records: null`.
 */
export function runSessions(rows, env, load = loadTranscript) {
  const drivenBy = new Map(rows.filter((r) => r.kind === "session" && r.sessionHash).map((r) => [r.sessionHash, r.driven === true]));
  const files = new Map(runTranscripts({ sessionHashes: [...drivenBy.keys()], env }).map((t) => [t.sessionHash, t.file]));
  return [...drivenBy].map(([sessionHash, driven]) => ({
    sessionHash,
    driven,
    ...(files.has(sessionHash) ? readSession(files.get(sessionHash), load) : { records: null, subagents: [] }),
  }));
}

function runFiles(runsDir) {
  return readdirSync(runsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()
    .flatMap((slug) => readdirSync(join(runsDir, slug)).filter((f) => f.endsWith(".jsonl")).sort().map((f) => ({ slug, file: join(runsDir, slug, f) })));
}

/**
 * Every run record under `runsDir` from `since` to `until` that reached execution, mined into per-stage
 * timing. `runIds` selects exactly those runs instead, whatever their version or stages. `asOf` pins what
 * is read, per DEFINITIONS.
 * @param {{ runsDir: string, env?: object, since?: string, until?: string, asOf?: number, runIds?: string[], labels?: Record<string, string>, raw?: boolean }} opts
 */
export function mine({ runsDir, env = process.env, since = DEFAULT_SINCE, until, asOf, runIds, labels = {}, raw = false }) {
  const inRange = (version) => Boolean(version) && compareVersions(version, since) >= 0 && (!until || compareVersions(version, until) <= 0);
  const exclusionOf = (runRow, rows) => {
    if (Date.parse(runRow.startedAt) > asOf) return "later";
    if (!inRange(runRow.pluginVersion)) return "version";
    return rows.some((r) => r.kind === "stage" && r.stage === "execution") ? null : "no-execution";
  };
  const runs = [];
  const excluded = [];
  for (const { slug, file } of runFiles(runsDir)) {
    const rows = allRecords(file);
    const runRow = rows.find((r) => r.kind === "run") ?? {};
    const runId = runRow.runId ?? basename(file, ".jsonl");
    if (runIds && !runIds.includes(runId)) continue;
    const seen = rowsAsOf(rows, asOf);
    const reason = runIds ? null : exclusionOf(runRow, seen);
    if (reason) {
      excluded.push({ runId, reason });
      continue;
    }
    runs.push(mineRun({ rows: seen, label: labelOf(slug, labels, raw), sessions: runSessions(seen, env, loadAsOf(loadTranscript, asOf)) }));
  }
  return { definitions: DEFINITIONS, env: environment(), since, until, runs, excluded, aggregate: aggregateOf(runs), reviewerContext: reviewerContext(runs) };
}

export const UNKNOWN = "unknown";
const secs = (ms) => (ms === null || ms === undefined ? UNKNOWN : `${Math.round(ms / 1000)} s`);
const cell = (stat) => (stat.n ? `${secs(stat.median)} / ${secs(stat.p90)} (n=${stat.n})` : UNKNOWN);
/** A markdown table. */
export const table = (head, rows) => [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");

/**
 * The report as markdown. Every `null` prints as `unknown`.
 * @param {object} result a MineResult
 */
export function renderMine(result) {
  const { env, runs, excluded, aggregate } = result;
  const out = [
    "# devcycle timing baseline",
    "",
    `Environment: machine ${env.machine}; Node ${env.node}; Claude Code ${env.claude}. Source: run records and transcripts, mined by \`node scripts/perf-baseline.mjs mine\`.`,
    "",
    result.definitions,
    "## Sample",
    "",
    `Runs on ${result.since} ${result.until ? `to ${result.until}` : "or later"} that reached execution: ${runs.length}.`,
  ];
  const perRepo = {};
  for (const r of runs) perRepo[r.repo] = (perRepo[r.repo] ?? 0) + 1;
  if (runs.length) out.push(`By repo: ${Object.entries(perRepo).map(([repo, n]) => `${repo} ${n}`).join(", ")}.`);
  const byReason = { version: result.until ? "outside that version range" : "below the --since version", "no-execution": "never reached execution" };
  const excludedParts = Object.entries(byReason).flatMap(([reason, text]) => {
    const ids = excluded.filter((e) => e.reason === reason).map((e) => e.runId);
    return ids.length ? [`${ids.length} ${text}${reason === "no-execution" ? ` (${ids.join(", ")})` : ""}`] : [];
  });
  out.push(excludedParts.length ? `Excluded: ${excludedParts.join("; ")}.` : "Excluded: none.");
  const unreadable = runs.filter((r) => Object.values(r.stages).some((s) => s.userWaitMs === null)).length;
  out.push(`Runs with a missing transcript read unknown for every transcript figure: ${unreadable}. Transcript records that could not be placed: ${sum(runs.map((r) => r.unknownShapes))}.`);

  const columns = [["User wait", "userWaitMs"], ["Agent-active", "agentActiveMs"], ["Attended", "attendedMs"], ["Unattended", "unattendedMs"], ["Agent work", "agentWorkMs"],
    ["Driven model", "drivenModelMs"], ["Review rounds", "reviewRoundsMs"], ["Hooks", "machine.hooksMs"], ["Scripts", "machine.scriptsMs"], ["Capture", "machine.captureMs"],
    ["Dispatch", "machine.dispatchMs"], ["Start-up", "machine.startupMs"], ["Hand-off", "machine.driverHandoffMs"]];
  const split = [["Attended span", "attendedMs"], ["Attended wait", "attendedWaitMs"], ["Attended active", "attendedActiveMs"], ["Unattended span", "unattendedMs"],
    ["Unattended wait", "unattendedWaitMs"], ["Unattended active", "unattendedActiveMs"], ["Wait between sessions", "betweenSessionsWaitMs"]];
  out.push("", "## Per stage", "", "Each cell is median / p90 over the runs where it is known. Every column adds its items up, so parallel work makes a column larger than the time it took and no column is critical-path time; agent work is the union.", "",
    table(["Stage", "Wall-clock", ...columns.map(([title]) => title)], Object.entries(aggregate).map(([stage, fields]) =>
      [stage, cell(fields.wallMs), ...columns.map(([, field]) => cell(fields[field]))])),
    "", "## Per stage, attended and unattended", "", "Spans, user wait and agent-active time by the session's `driven` flag. Time between sessions and outside every session is in neither class.", "",
    table(["Stage", ...split.map(([title]) => title)], Object.entries(aggregate).map(([stage, fields]) =>
      [stage, ...split.map(([, field]) => cell(fields[field]))])));

  const { peak, rows, depthKnown, breaches, breachShare, revisit } = reviewerContext(runs);
  const tokens = (n) => (n === null ? UNKNOWN : `${Math.round(n).toLocaleString("en-US")} tokens`);
  out.push("", "## Branch-review reviewer context", "", "Lens reviewers and the refutation reader together: the rows do not tell them apart.", "",
    table(["Figure", "Measured", "Revisit #651 above"], [
      ["Peak context, p90", `${tokens(peak.p90)} (median ${tokens(peak.median)}, ${peak.n} of ${rows} reviewers with a transcript)`, tokens(REVIEW_REVISIT.peakP90)],
      ["Depth breaches", breachShare === null ? UNKNOWN : `${(100 * breachShare).toFixed(1)}% (${breaches} of ${depthKnown})`, `${100 * REVIEW_REVISIT.breachShare}%`],
    ]),
    "", peak.n || depthKnown ? `Revisit the no-splitting decision: ${revisit ? "yes" : "no"}.` : `Revisit the no-splitting decision: ${UNKNOWN}.`);

  const known = runs.filter((r) => r.hookCalls.length);
  out.push("", "## Hook calls per run", "");
  if (!known.length) out.push(UNKNOWN);
  else {
    out.push(table(["Event", "Matcher", "Script", "Median", "p90", "Runs"], known[0].hookCalls.map((hook, i) => {
      const stat = statOf(known.map((r) => r.hookCalls[i].calls).filter((v) => v !== null));
      return [hook.event, `\`${hook.matcher || "(none)"}\``, hook.script, stat.n ? String(stat.median) : UNKNOWN, stat.n ? String(stat.p90) : UNKNOWN, String(stat.n)];
    })));
  }

  const census = {};
  for (const r of runs) for (const [name, ms] of Object.entries(r.scripts)) (census[name] ??= []).push(...ms);
  out.push("", "## Boundary scripts", "");
  out.push(Object.keys(census).length
    ? table(["Script", "Calls", "Median", "p90"], Object.entries(census).sort(([a], [b]) => a.localeCompare(b)).map(([name, ms]) => {
      const stat = statOf(ms);
      return [name, String(stat.n), secs(stat.median), secs(stat.p90)];
    }))
    : "none recorded in the known runs");

  const captures = statOf(runs.flatMap((r) => r.captures));
  const share = runs.flatMap((r) => Object.values(r.stages)).filter((s) => s.machine.captureMs !== null && s.agentActiveMs);
  out.push("", "## Capture component", "",
    `Capture calls: ${runs.some((r) => r.hookCalls.length) ? captures.n : UNKNOWN}; median ${secs(captures.median)}, p90 ${secs(captures.p90)} per call.`,
    share.length ? `Capture time is ${(100 * sum(share.map((s) => s.machine.captureMs)) / sum(share.map((s) => s.agentActiveMs))).toFixed(1)}% of agent-active time over the known stages.` : `Share of agent-active time: ${UNKNOWN}.`,
    "");
  return out.join("\n");
}
