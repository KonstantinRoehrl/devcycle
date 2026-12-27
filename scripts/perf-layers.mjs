// The timeline figures of many runs together (#789), the person's and the gates' part of one run, and how far a trace
// export differs from the transcripts. perf-mine.mjs DEFINITIONS owns what the figures mean.
import { DEFINITIONS, UNKNOWN, clip, statOf, table, unionWindows } from "./perf-mine.mjs";
import { LEVERS, criticalPath, minutes } from "./perf-path.mjs";

// How far before the run's first record a span without an id of its own may start and still be the run's.
const SPAN_SLACK_MS = 2000;
// Layers in which a thread is getting something done. A poll only sleeps.
const WORKING = new Set(["model", "tools", "hooks"]);
export const SIZE_GROUPS = [
  ["under 300", (lines) => lines !== null && lines < 300],
  ["300 to 1,000", (lines) => lines !== null && lines >= 300 && lines <= 1000],
  ["above 1,000", (lines) => lines !== null && lines > 1000],
  ["unknown", (lines) => lines === null],
];

const sum = (values) => values.reduce((a, b) => a + b, 0);
const medianOf = (values) => statOf(values).median;
const knownOf = (values) => values.filter((v) => v !== null && v !== undefined);

/** A run's changed lines and files and its planned tasks, from the run record's rows. */
export function sizeOf(rows) {
  const workload = rows.findLast((r) => r.kind === "workload");
  const { insertions, deletions } = workload ?? {};
  return {
    lines: Number.isFinite(insertions) && Number.isFinite(deletions) ? insertions + deletions : null,
    files: workload?.filesChanged ?? null,
    tasks: rows.findLast((r) => r.kind === "plan-stats")?.tasks ?? null,
  };
}

// The path time a question held while a task that depends on no other was ready and not yet dispatched.
// Null when the run record does not say which tasks those are.
function readyWhileAsked(timeline, rows) {
  const execution = rows.filter((r) => r.kind === "stage" && r.stage === "execution");
  const executionFrom = Math.min(...execution.map((r) => Date.parse(r.startedAt)));
  const executionTo = Math.max(...execution.map((r) => Date.parse(r.endedAt)));
  const tasks = new Map();
  for (const row of rows.filter((r) => r.kind === "dispatch" && r.role === "implementer" && typeof r.deps === "boolean")) {
    const at = Date.parse(row.startedAt);
    if (!(at >= tasks.get(row.taskId)?.at)) tasks.set(row.taskId, { at, deps: row.deps });
  }
  if (!tasks.size || !Number.isFinite(executionFrom)) return null;
  // A task first dispatched after execution, a branch-review fix, did not exist while execution ran.
  const ready = unionWindows([...tasks.values()].filter((t) => !t.deps && t.at > executionFrom && t.at <= executionTo).map((t) => [executionFrom, t.at]));
  return sum(criticalPath(timeline).filter((p) => p.lane === "person" && p.label === "answer")
    .flatMap((p) => clip([p.start, p.end], ready)).map(([a, b]) => b - a));
}

/**
 * The questions asked, each one's wait, the time within those waits in which another thread was working, and how
 * long a wait held the path while a task was ready.
 */
export function personStats(timeline, rows = []) {
  const asked = timeline.lanes.filter((l) => l.id === "person").flatMap((l) => l.segments).filter((g) => g.label === "answer");
  const lanes = new Map(timeline.lanes.map((l) => [l.id, l]));
  // A drive window inside a wait cuts it in two, and both parts lie within the one call that asked.
  const waits = new Map();
  for (const part of asked) {
    const from = timeline.links.find((l) => l.kind === "question" && l.to.at === part.start)?.from.lane;
    const call = lanes.get(from)?.calls.find((c) => c.label === "other tool" && c.start <= part.start && c.end >= part.end) ?? part;
    waits.set(call, (waits.get(call) ?? 0) + part.end - part.start);
  }
  const working = unionWindows(timeline.lanes.filter((l) => l.id !== "person").flatMap((l) => l.segments)
    .filter((g) => WORKING.has(g.layer) && g.label !== "poll").map((g) => [g.start, g.end]));
  return {
    questions: waits.size,
    waitsMs: [...waits.values()],
    overlapMs: sum(unionWindows(asked.map((g) => [g.start, g.end])).flatMap((wait) => clip(wait, working)).map(([a, b]) => b - a)),
    readyMs: readyWhileAsked(timeline, rows),
  };
}

const gateRuns = (timeline) => timeline.lanes.flatMap((l) => l.calls).filter((c) => c.label === "gate" && c.task !== null).sort((a, b) => a.start - b.start);

const red = (call) => call.failed === true || call.exit > 0;

function causeOf(earlier, call) {
  if (earlier.script === "capture-evidence" && !earlier.background && earlier.failed === true && earlier.exit === null) return "a capture lost without evidence";
  if (call.phase !== "red" && red(earlier) && !red(call)) return "a red result that was fixed";
  return "unattributed";
}

/** The run's reruns, oldest first, each with the one cause the rules of DEFINITIONS give it. */
export function rerunCauses(timeline) {
  const latest = new Map();
  return gateRuns(timeline).flatMap((call) => {
    const key = `${call.task} ${call.script} ${call.phase}`;
    const earlier = latest.get(key);
    latest.set(key, call);
    const { task, script, phase, start } = call;
    return earlier ? [{ task, script, phase, start, cause: causeOf(earlier, call) }] : [];
  });
}

/** A CPU profile's sampled self time per function, largest first. */
export function selfTimes({ nodes, samples, timeDeltas }) {
  const names = new Map(nodes.map(({ id, callFrame: { functionName, url } }) =>
    [id, `${functionName || "(anonymous)"} ${url.split("/").at(-1)}`.trim()]));
  const held = new Map();
  samples.forEach((id, i) => held.set(names.get(id), (held.get(names.get(id)) ?? 0) + (timeDeltas[i] ?? 0)));
  const total = sum([...held.values()]);
  return [...held].sort((a, b) => b[1] - a[1]).map(([name, us]) => ({ name, ms: us / 1000, share: total ? us / total : 0 }));
}

/**
 * The gate runs that name a task, per task, those after a task's first, and the red ones followed by a green one.
 * `fixed` is null when there are gate runs and none has a known outcome.
 */
export function gateStats(timeline) {
  const runs = gateRuns(timeline);
  const perTask = {};
  const failedLast = new Map();
  let fixed = 0;
  for (const { task, failed } of runs) {
    perTask[task] = (perTask[task] ?? 0) + 1;
    if (failed === null) continue;
    if (!failed && failedLast.get(task)) fixed += 1;
    failedLast.set(task, failed);
  }
  return { perTask, reruns: runs.length - Object.keys(perTask).length, fixed: runs.length && !failedLast.size ? null : fixed };
}

/**
 * A trace export's spans beside the run's timeline: the trace's time to first byte less the transcript's for each
 * request found in both by id, the permission wait of the run's tool calls, and the hook time, which the transcripts
 * do not hold in full. A hook span names nothing of the run's, so it is picked by the run's time.
 * @param {Array<{ name: string, start: number, end: number, attrs: object }>} spans as perf-collect.mjs writes them
 */
export function compareSpans(spans, timeline) {
  const timed = spans.filter((s) => s.start !== null && s.end !== null);
  const total = (found) => (found.length ? sum(found.map((s) => s.end - s.start)) : null);
  const replies = new Map(timeline.lanes.flatMap((l) => l.replies).flatMap((reply) => reply.ids.map((id) => [id, reply])));
  const calls = new Set(timeline.lanes.flatMap((l) => l.calls).map((c) => c.id));
  const diffs = spans.filter((s) => s.name === "claude_code.llm_request" && Number.isFinite(s.attrs.ttft_ms)).flatMap((s) => {
    const reply = replies.get(s.attrs["gen_ai.response.id"]) ?? replies.get(s.attrs.request_id);
    return Number.isFinite(reply?.firstByteMs) ? [s.attrs.ttft_ms - reply.firstByteMs] : [];
  });
  return {
    firstByte: { n: diffs.length, medianDiffMs: medianOf(diffs) },
    permissionMs: total(timed.filter((s) => s.name === "claude_code.tool.blocked_on_user" && s.attrs.tool_name !== "AskUserQuestion" && calls.has(s.attrs.tool_use_id))),
    hookMs: total(timed.filter((s) => s.name === "claude_code.hook" && s.start >= timeline.start - SPAN_SLACK_MS && s.start <= timeline.end)),
  };
}

/**
 * Each path row and each lever over several runs. A row's time is summed over a run's stages, and a run without the
 * row held none of it. `share` is the row's time in all runs over all runs' path length.
 * @param {Array<{ table: object, levers: object[] }>} entries a pathTable and a whatIf result per run
 */
export function aggregate(entries) {
  const names = new Map();
  const heldBy = (entry, field) => {
    const held = new Map();
    for (const { layer, label, ms } of Object.values(entry.table.stages).flatMap((stage) => stage[field] ?? [])) {
      const key = `${layer} | ${label}`;
      names.set(key, { layer, label });
      held.set(key, (held.get(key) ?? 0) + ms);
    }
    return held;
  };
  const perRun = entries.map((entry) => heldBy(entry, "rows"));
  const labelled = entries.map((entry) => heldBy(entry, "priorityRows"));
  const length = sum(entries.map((e) => e.table.lengthMs));
  const shareOf = (values) => (length ? sum(values) / length : null);
  const rows = [...names].map(([key, name]) => {
    const values = perRun.map((held) => held.get(key) ?? 0);
    const { median, p90 } = statOf(values);
    return { ...name, medianMs: median, p90Ms: p90, share: shareOf(values), priorityShare: shareOf(labelled.map((held) => held.get(key) ?? 0)) };
  }).sort((a, b) => b.share - a.share || b.priorityShare - a.priorityShare);

  const byId = new Map();
  for (const lever of entries.flatMap((e) => e.levers)) byId.set(lever.id, [...(byId.get(lever.id) ?? []), lever]);
  const levers = [...byId].map(([id, known]) => {
    const atShare = known[0].saved.map((_, i) => statOf(knownOf(known.map((l) => l.saved[i]))));
    return { id, keepsChecks: known[0].keepsChecks, medianSavedMs: atShare.map((s) => s.median), p90SavedMs: atShare.map((s) => s.p90) };
  });
  return { rows, levers, runs: entries.length };
}

/** The entries split by changed lines, each group aggregated. */
export const bySize = (entries) => SIZE_GROUPS.map(([group, holds]) => {
  const runs = entries.filter((e) => holds(e.size.lines));
  return { group, entries: runs, aggregate: aggregate(runs) };
});

/** The unexplained share of all the entries' path time together. */
export function unexplainedShare(entries) {
  const length = sum(entries.map((e) => e.table.lengthMs));
  return length ? sum(entries.map((e) => e.unexplainedMs)) / length : null;
}

const text = (value) => (value === null || value === undefined ? UNKNOWN : String(value));
const seconds = (ms) => (ms === null ? UNKNOWN : (ms / 1000).toFixed(1));
const percent = (share) => (share === null ? UNKNOWN : `${(100 * share).toFixed(1)}%`);

export const LEFT_OUT = {
  version: "outside the version range",
  later: "that started after --as-of",
  "no-execution": "that never reached execution",
  unfinished: "that never reached a finish stage",
  "missing-transcript": "with a missing transcript",
};

/** The report over a version range, as markdown. */
export function renderRange({ env, since, until, entries, excluded, shares }) {
  const all = aggregate(entries);
  const groups = bySize(entries);
  const left = Object.entries(LEFT_OUT).flatMap(([reason, words]) => {
    const n = excluded.filter((e) => e.reason === reason).length;
    return n ? [`${n} ${words}`] : [];
  });
  const missing = new Map();
  for (const field of entries.flatMap((e) => e.unknown)) missing.set(field, (missing.get(field) ?? 0) + 1);
  const length = sum(entries.map((e) => e.table.lengthMs));
  const outside = length ? sum(entries.map((e) => e.table.outsideMs)) / length : null;
  const spread = (values) => {
    const { median, p90 } = statOf(knownOf(values));
    return [median, p90];
  };
  const count = (values) => spread(values).map(text);
  const time = (values) => spread(values).map(minutes);
  const atShares = (what) => shares.map((share) => `${what} minutes saved at ${share * 100}%`);
  const groupMedian = (group, layer, label) => (group.aggregate.runs
    ? minutes(group.aggregate.rows.find((r) => r.layer === layer && r.label === label)?.medianMs ?? 0) : UNKNOWN);
  return [
    "# devcycle timing over many runs",
    "",
    `Environment: machine ${env.machine}; Node ${env.node}; Claude Code ${env.claude}. Source: run records and transcripts, read by \`node scripts/perf-baseline.mjs timeline --since ${since}${until ? ` --until ${until}` : ""}\`.`,
    "",
    DEFINITIONS,
    "## Sample",
    "",
    `Runs on ${since} ${until ? `to ${until}` : "or later"}: ${entries.length} read${left.length ? `; ${excluded.length} left out: ${left.join(", ")}` : "; none left out"}.`,
    `Missing from the source: ${[...missing].map(([field, n]) => `${field} in ${n} ${n === 1 ? "run" : "runs"}`).join(", ") || "nothing"}.`,
    `Unexplained share of all critical-path time: ${percent(unexplainedShare(entries))}.`,
    `Inside a session and outside every stage: ${percent(outside)} of all critical-path time.`,
    `Reached over inferred links: ${percent(length ? sum(entries.map((e) => e.inferredMs ?? 0)) / length : null)} of all critical-path time.`,
    "",
    "## Per run",
    "",
    table(["Run", "Repo", "Version", "Changed lines", "Files", "Planned tasks", "Elapsed minutes", "Agent-active minutes in stages", "Unexplained share of the path", "Questions asked", "Gate runs after a task's first", "Failed gate runs later passed"],
      entries.map((e) => [e.runId, e.label, e.pluginVersion, text(e.size.lines), text(e.size.files), text(e.size.tasks), minutes(e.table.lengthMs), minutes(e.agentActiveMs),
        percent(e.table.lengthMs ? e.unexplainedMs / e.table.lengthMs : null), String(e.person.questions), String(e.gates.reruns), text(e.gates.fixed)])),
    "",
    "## By size",
    "",
    table(["Changed lines", "Runs", "Median elapsed minutes", "Median agent-active minutes in stages", "Median files", "Median planned tasks", "Unexplained share of the path"],
      groups.map(({ group, entries: runs }) => [group, String(runs.length), minutes(medianOf(runs.map((e) => e.table.lengthMs))), minutes(medianOf(knownOf(runs.map((e) => e.agentActiveMs)))),
        text(medianOf(knownOf(runs.map((e) => e.size.files)))), text(medianOf(knownOf(runs.map((e) => e.size.tasks)))), percent(unexplainedShare(runs))])),
    "",
    "## Critical path by layer and label",
    "",
    table(["Layer", "Label", "Median minutes", "p90 minutes", "Share of all path time", "Share of all path time, labelled by priority",
      ...groups.slice(0, 3).map((g) => `Median minutes, ${g.group} lines`)],
    all.rows.map((r) => [r.layer, r.label, minutes(r.medianMs), minutes(r.p90Ms), percent(r.share), percent(r.priorityShare),
      ...groups.slice(0, 3).map((g) => groupMedian(g, r.layer, r.label))])),
    "",
    "## What a change would save",
    "",
    table(["Change", "Keeps every check", "Time shortened", ...atShares("Median"), ...atShares("p90")],
      [...all.levers].sort((a, b) => b.medianSavedMs.at(-1) - a.medianSavedMs.at(-1))
        .map((l) => [l.id, l.keepsChecks ? "yes" : "no", LEVERS.find((known) => known.id === l.id)?.title ?? "the named changes together",
          ...l.medianSavedMs.map(minutes), ...l.p90SavedMs.map(minutes)])),
    "",
    "## Questions to the person",
    "",
    table(["Figure", "Median", "p90"], [
      ["Questions per run", ...count(entries.map((e) => e.person.questions))],
      ["Minutes waited per question", ...time(entries.flatMap((e) => e.person.waitsMs))],
      ["Minutes of other work during the waits, per run", ...time(entries.map((e) => e.person.overlapMs))],
      ["Minutes of a question on the path while a task was ready, per run", ...time(entries.map((e) => e.person.readyMs))],
    ]),
    "",
    "## Gate runs",
    "",
    table(["Figure", "Median", "p90"], [
      ["Gate runs per task", ...count(entries.flatMap((e) => Object.values(e.gates.perTask)))],
      ["Gate runs after a task's first, per run", ...count(entries.map((e) => e.gates.reruns))],
      ["Failed gate runs later passed, per run", ...count(entries.map((e) => e.gates.fixed))],
    ]),
  ].join("\n");
}

/** A compareSpans result as markdown. */
export function renderSpans({ firstByte, permissionMs, hookMs }) {
  return [
    "## Traces against transcripts",
    "",
    table(["Requests compared", "Median first byte, trace less transcript, ms", "Permission wait, summed seconds", "Hook time, summed seconds"],
      [[String(firstByte.n), text(firstByte.medianDiffMs), seconds(permissionMs), seconds(hookMs)]]),
  ].join("\n");
}
