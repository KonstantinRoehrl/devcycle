// The critical path through one run's timeline (#789), and a replay of the run's dependencies with some
// time shortened. perf-mine.mjs DEFINITIONS owns what the figures mean.
import { clip, table, unionWindows } from "./perf-mine.mjs";

const PERSON = "person";
const LATE = { layer: "harness", label: "late notice" };
const START_UP = { layer: "harness", label: "start-up" };
const HAND_BACK = { layer: "harness", label: "hand-back" };
const UNEXPLAINED = { layer: "unexplained", label: "unexplained" };

// The timeline's segments as nodes, with the lookups the path and the replay share.
function graphOf(timeline) {
  const lanes = new Map(timeline.lanes.map((lane) => {
    const nodes = lane.segments.map((segment, index) => ({ lane: lane.id, index, segment }));
    return [lane.id, lane.id === PERSON ? nodes.sort((a, b) => a.segment.start - b.segment.start) : nodes];
  }));
  const all = [...lanes.values()].flat().sort((a, b) => a.segment.end - b.segment.end);

  // The node of a lane running up to `t`, or starting the lane at `t`. The person's segments may overlap,
  // so the one ending at `t` wins there.
  const nodeAt = (laneId, t) => {
    const nodes = lanes.get(laneId) ?? [];
    if (laneId === PERSON) {
      const running = nodes.filter((n) => n.segment.start < t);
      return running.find((n) => n.segment.end === t) ?? running.find((n) => n.segment.end > t) ?? running.at(-1)
        ?? nodes.find((n) => n.segment.start === t);
    }
    let [low, high] = [0, nodes.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (nodes[middle].segment.start < t) low = middle + 1;
      else high = middle;
    }
    return low ? nodes[low - 1] : nodes[0]?.segment.start === t ? nodes[0] : undefined;
  };
  const latestEnded = (fits) => {
    for (let i = all.length - 1; i >= 0; i -= 1) if (fits(all[i])) return all[i];
    return undefined;
  };

  const linksInto = new Map();
  for (const link of timeline.links) {
    const key = `${link.to.lane} ${link.to.at}`;
    linksInto.set(key, [...(linksInto.get(key) ?? []), link]);
  }

  const previous = (node) => (node.lane === PERSON ? undefined : lanes.get(node.lane)[node.index - 1]);

  // What a lane's first segment, or a segment of the person, started from.
  const startOf = (node) => {
    const { start, meta } = node.segment;
    const link = (linksInto.get(`${node.lane} ${start}`) ?? [])
      .filter((l) => l.from.at <= start && nodeAt(l.from.lane, l.from.at)).sort((a, b) => a.from.at - b.from.at).at(-1);
    if (link) {
      return { source: nodeAt(link.from.lane, link.from.at), at: link.from.at, gap: START_UP, meta: meta.role ? { role: meta.role } : {}, found: link.found };
    }
    const earlier = latestEnded((n) => n.lane !== node.lane && n.segment.end <= start);
    return earlier && { source: earlier, at: earlier.segment.end, gap: UNEXPLAINED, meta: {}, found: "inferred" };
  };

  // What a wait, seen from the instant `until` inside it, ended on. Without a `source` the whole of it up
  // to `until` is the gap.
  const waitOf = (node, until) => {
    const { start, end, awaits } = node.segment;
    const moment = Math.min(until, end - awaits.delayMs);
    if (moment <= start) {
      // Nothing for the path to follow, but a replayed wait still cannot end before that work does.
      const source = nodeAt(awaits.lane, moment);
      return { at: start, gap: LATE, found: awaits.found, ...(source && source.segment.start < moment && { done: { source, at: moment } }) };
    }
    // Work that had not begun by then is not what was waited for: taking it would turn the path in a circle.
    const source = nodeAt(awaits.lane, moment);
    if (source && source.segment.start < moment) return { source, at: moment, gap: LATE, found: awaits.found };
    const earlier = latestEnded((n) => n !== node && n.segment.end < until);
    return earlier && earlier.segment.end > start
      ? { source: earlier, at: earlier.segment.end, gap: UNEXPLAINED, found: "inferred" }
      : { at: start, gap: UNEXPLAINED };
  };

  const kinds = new Map(timeline.lanes.map((lane) => [lane.id, lane.kind]));
  const inSession = (node) => ["main", "driven"].includes(kinds.get(node.lane));
  const atEnd = all.filter((n) => n.segment.end === timeline.end);
  return { previous, startOf, waitOf, nodeAt, latestEnded, endNode: atEnd.find(inSession) ?? atEnd[0] };
}

/**
 * The run followed backwards from its end, in one lane at any moment, returned oldest first.
 * @param {object} timeline a buildTimeline result
 * @returns {Array<{ start: number, end: number, lane: string, layer: string, label: string, found: string, meta: object }>}
 */
export function criticalPath(timeline) {
  const graph = graphOf(timeline);
  const path = [];
  const visited = new Set();
  let node = graph.endNode;
  let t = timeline.end;
  let found = "recorded";
  // A segment that says how it was found keeps that, whatever led the path into its lane.
  const back = (to, lane, { layer, label, found: own = found }, meta = {}) => {
    if (t > to) path.push({ start: to, end: t, lane, layer, label, found: own, meta });
    t = Math.min(t, to);
  };
  const jump = (source, how) => {
    node = graph.nodeAt(source.lane, t) ?? source;
    found = how;
  };
  while (node) {
    const { segment, lane } = node;
    const here = `${lane} ${node.index} ${t}`;
    if (visited.has(here)) {
      // Links that lead back to where the path has been: go on from what had ended before this instant.
      const earlier = graph.latestEnded((n) => n.segment.end < t);
      if (!earlier) break;
      back(earlier.segment.end, lane, UNEXPLAINED);
      node = earlier;
      found = "inferred";
      continue;
    }
    visited.add(here);
    back(segment.end, lane, HAND_BACK);
    if (segment.awaits) {
      const wait = graph.waitOf(node, t);
      if (wait.found) found = wait.found;
      back(wait.at, lane, wait.gap);
      if (wait.source) {
        jump(wait.source, wait.found);
        continue;
      }
    } else back(segment.start, lane, segment, segment.meta);
    const before = graph.previous(node);
    if (before) {
      node = before;
      continue;
    }
    const origin = graph.startOf(node);
    if (!origin) break;
    back(origin.at, lane, origin.gap, origin.meta);
    jump(origin.source, origin.found);
  }
  if (path.length || node) back(timeline.start, node?.lane ?? graph.endNode.lane, UNEXPLAINED);
  return path.reverse();
}

/** Each gate segment marked as a task's repeated run or not, and as part of the run's last gate or not. */
export function gateMarks(timeline) {
  const covers = (call, g) => call.start <= g.start && g.end <= call.end;
  const gateCalls = timeline.lanes.flatMap((lane) => (lane.calls ?? []).filter((c) => c.label === "gate").map((call) => ({ lane: lane.id, call })));
  // A run spread over several calls names its task as unfinished until the call that returns it.
  const taskOf = (call) => call.task ?? call.unfinishedTask;
  const gated = new Set();
  const repeats = gateCalls.filter(({ call }) => taskOf(call)).sort((a, b) => a.call.start - b.call.start)
    .filter(({ call }) => {
      const again = gated.has(taskOf(call));
      if (call.task) gated.add(call.task);
      return again;
    });
  const gates = timeline.lanes.flatMap((lane) => lane.segments.filter((g) => g.layer === "tools" && g.label === "gate").map((g) => ({ lane: lane.id, g })));
  const last = gates.reduce((a, b) => (!a || b.g.end > a.g.end ? b : a), null);
  const lastCall = last && gateCalls.find(({ lane, call }) => lane === last.lane && covers(call, last.g));
  return new Map(gates.map(({ lane, g }) => [g, {
    repeatGate: repeats.some((r) => r.lane === lane && covers(r.call, g)),
    lastGate: g === last.g || Boolean(lastCall && lane === lastCall.lane && covers(lastCall.call, g)),
  }]));
}

/**
 * The run's length when each segment, start-up and late notice keeps `keep(segment)` of its duration.
 * @param {object} timeline
 * @param {(segment: object) => number} keep
 * @returns {number} ms
 */
export const replay = (timeline, keep) => replayer(timeline)(keep);

/** `replay` for many shares of one run: the graph the replays share is built once. */
export function replayer(timeline) {
  const graph = graphOf(timeline);
  const marks = gateMarks(timeline);
  return (keep) => replayOn(graph, marks, timeline, keep);
}

function replayOn(graph, marks, timeline, keep) {
  if (!graph.endNode) return 0;
  const kept = (segment) => keep(marks.has(segment) ? { ...segment, ...marks.get(segment) } : segment);
  const gapKept = (start, end, gap, meta = {}) => (end - start) * keep({ start, end, ...gap, meta });
  const starts = new Map();
  const ends = new Map();

  // The replayed time of the recorded instant `at` of a node, and which of its ends that takes.
  const needs = ({ source, at }) => [
    ...(at < source.segment.end || at <= source.segment.start ? [[starts, source]] : []),
    ...(at > source.segment.start ? [[ends, source]] : []),
  ];
  const timeOf = ({ source, at }) => {
    const { start, end, awaits } = source.segment;
    const from = starts.get(source) ?? start;
    const to = ends.get(source) ?? end;
    if (at <= start) return from - (start - at);
    if (at >= end) return to + (at - end);
    return awaits ? Math.min(from + (at - start), to) : from + ((at - start) * (to - from)) / (end - start);
  };

  const dependencies = (map, node) => {
    if (map === ends) {
      const wait = node.segment.awaits && graph.waitOf(node, node.segment.end);
      const on = wait?.source ? wait : wait?.done;
      return [[starts, node], ...(on ? needs(on) : [])];
    }
    const before = graph.previous(node);
    if (before) return [[ends, before]];
    const origin = graph.startOf(node);
    return origin ? needs(origin) : [];
  };
  const startTime = (node) => {
    const before = graph.previous(node);
    if (before) return ends.get(before) ?? before.segment.end;
    const origin = graph.startOf(node);
    return origin ? timeOf(origin) + gapKept(origin.at, node.segment.start, origin.gap, origin.meta) : node.segment.start;
  };
  const endTime = (node) => {
    const { start, end, awaits } = node.segment;
    const from = starts.get(node) ?? start;
    if (!awaits) return from + (end - start) * kept(node.segment);
    const wait = graph.waitOf(node, end);
    if (wait.done) return Math.max(from, timeOf(wait.done) + gapKept(wait.done.at, end, wait.gap));
    const gap = gapKept(wait.at, end, wait.gap);
    return wait.source ? Math.max(from, timeOf(wait) + gap) : from + gap;
  };

  // A stack of its own: a run has more segments than the call stack has frames. A dependency already open
  // is a cycle in the records, and reads as recorded.
  const open = new Map([[starts, new Set()], [ends, new Set()]]);
  const stack = [[ends, graph.endNode]];
  while (stack.length) {
    const [map, node] = stack.at(-1);
    if (map.has(node)) {
      stack.pop();
      continue;
    }
    const waiting = dependencies(map, node).filter(([m, n]) => !m.has(n) && !open.get(m).has(n));
    if (waiting.length) {
      open.get(map).add(node);
      stack.push(...waiting);
    } else {
      map.set(node, map === starts ? startTime(node) : endTime(node));
      stack.pop();
    }
  }
  return ends.get(graph.endNode) - timeline.start;
}

const lever = (id, title, match, keepsChecks = true) => ({ id, title, keepsChecks, match });
const of = (layer, ...labels) => (g) => g.layer === layer && labels.includes(g.label);
const input = (target) => (g) => of("model", "tool input")(g) && g.meta.target === target;

export const LEVERS = [
  lever("thinking", "Model thinking", of("model", "thinking")),
  lever("first-byte", "Model time to first byte", of("model", "first byte")),
  lever("bookkeeping-input", "Writing tool calls for devcycle's state, scripts and dispatches", input("bookkeeping")),
  lever("code-input", "Writing tool calls that read or edit repo code", input("code")),
  lever("gates", "Gate runs", of("tools", "gate"), false),
  lever("repeated-gates", "Gate runs of a task after its first", (g) => of("tools", "gate")(g) && g.repeatGate === true, false),
  lever("tests-and-builds", "Tests and builds", of("tools", "tests and builds")),
  lever("devcycle-scripts", "devcycle's own scripts", of("tools", "devcycle script")),
  lever("review-agents", "Review agents", (g) => /review/.test(g.meta.role ?? ""), false),
  lever("late-notices", "Notices that arrive after the work they report", of("harness", "late notice", "notice delivery")),
  lever("start-up", "Agent, command and session start-up", of("harness", "start-up")),
  lever("hooks", "Hooks", (g) => g.layer === "hooks"),
  lever("user-questions", "Waiting for the person to answer", of(PERSON, "answer", "prompt")),
  lever("between-sessions", "Waiting between one session and the next", of(PERSON, "between sessions")),
  lever("driver-hand-over", "The driver handing over between sessions", of("harness", "driver hand-over")),
  lever("ci", "Waiting for CI", of("tools", "ci")),
];

const repoWork = (g) => (of("tools", "read", "edit", "other shell")(g) && g.meta.target === "code") || input("code")(g)
  || of("tools", "tests and builds")(g) || g.lastGate === true;
const NAMED = [lever("devcycle", "Everything except repo reads and edits, tests and builds, and the last gate", (g) => !repoWork(g), false)];

/** The changes named on the command line, `devcycle` among them. */
export function namedLevers(ids) {
  const known = [...LEVERS, ...NAMED];
  return ids.map((id) => {
    const found = known.find((l) => l.id === id);
    if (!found) throw new Error(`unknown lever ${id}; known: ${known.map((l) => l.id).join(", ")}`);
    return found;
  });
}

/** How much shorter the replayed run is when the levers together take `share` off what they match. */
export function savedBy(timeline, levers, share) {
  if (timeline.end === null) return 0;
  return timeline.end - timeline.start - replay(timeline, (segment) => (levers.some((l) => l.match(segment)) ? 1 - share : 1));
}

/** Each lever replayed alone at each share. */
export const whatIf = (timeline, levers, shares) => levers.map((l) => ({
  id: l.id, keepsChecks: l.keepsChecks, saved: shares.map((share) => savedBy(timeline, [l], share)),
}));

const lengthOf = (intervals) => intervals.reduce((n, [a, b]) => n + b - a, 0);
const insideMs = (interval, windows) => lengthOf(clip(interval, windows));

// How far a segment is from getting work done: what labels a minute that several lanes spent. A wait on
// another lane only points at it, so whatever that lane shows says more.
function rankOf({ layer, label, awaits }) {
  if (layer === "tools" && label === "poll") return 5;
  if (layer === "wait") return awaits ? 7 : 6;
  return { model: 0, tools: 1, hooks: 2, harness: 3, person: 4 }[layer] ?? 8;
}

/**
 * The cross-check on the path: each instant of the run labelled once, by the highest-ranked segment of
 * any lane, the one that ends last among equals. No link is read.
 */
export function byPriority(timeline) {
  const segments = timeline.lanes.flatMap((lane) => lane.segments).sort((a, b) => a.start - b.start);
  const bounds = [...new Set(segments.flatMap((g) => [g.start, g.end]))].sort((a, b) => a - b);
  const pieces = [];
  let active = [];
  let next = 0;
  for (let i = 0; i + 1 < bounds.length; i += 1) {
    const [start, end] = [bounds[i], bounds[i + 1]];
    while (next < segments.length && segments[next].start <= start) active.push(segments[next++]);
    active = active.filter((g) => g.end > start);
    const top = active.reduce((a, b) => (!a || rankOf(b) < rankOf(a) || (rankOf(b) === rankOf(a) && b.end > a.end) ? b : a), null);
    pieces.push({ start, end, ...(top ? { layer: top.layer, label: top.label } : UNEXPLAINED) });
  }
  return pieces;
}

const outsideRun = (windows, run) => windows.flatMap(([a, b]) => [[a, Math.min(b, run.start)], [Math.max(a, run.end), b]].filter(([x, y]) => y > x));

function priorityRows(priority, run, windows) {
  const rows = new Map();
  const add = (layer, label, ms) => {
    const key = `${layer} | ${label}`;
    const row = rows.get(key) ?? { layer, label, ms: 0 };
    rows.set(key, row);
    row.ms += ms;
  };
  for (const piece of priority) for (const [a, b] of clip([piece.start, piece.end], windows)) add(piece.layer, piece.label, b - a);
  for (const [a, b] of outsideRun(windows, run)) add("unexplained", "no transcript record", b - a);
  return [...rows.values()].sort((a, b) => b.ms - a.ms);
}

function stageTable(path, priority, run, { windows, waitSpans, wallMs }) {
  const rows = new Map();
  const sums = { personMs: 0, overlapMs: 0, unexplainedMs: 0, inferredMs: 0 };
  let total = 0;
  const add = (layer, label, ms) => {
    if (ms <= 0) return;
    const key = `${layer} | ${label}`;
    const row = rows.get(key) ?? { layer, label, ms: 0 };
    rows.set(key, row);
    row.ms += ms;
    total += ms;
    if (layer === "unexplained") sums.unexplainedMs += ms;
  };
  for (const piece of path) {
    for (const [a, b] of clip([piece.start, piece.end], windows)) {
      const waited = waitSpans ? insideMs([a, b], waitSpans) : 0;
      if (piece.lane === PERSON) {
        add(PERSON, piece.label, waitSpans ? waited : b - a);
        if (waitSpans) add(PERSON, "user wait booked to the next stage", b - a - waited);
        sums.personMs += waited;
      } else {
        add(piece.layer, piece.label, b - a);
        sums.overlapMs += waited;
      }
      if (piece.found === "inferred") sums.inferredMs += b - a;
    }
  }
  for (const gap of outsideRun(windows, run)) {
    add("unexplained", "no transcript record", gap[1] - gap[0]);
    sums.overlapMs += waitSpans ? insideMs(gap, waitSpans) : 0;
  }
  const waits = waitSpans ? {} : { personMs: null, overlapMs: null };
  return {
    rows: [...rows.values()].sort((a, b) => b.ms - a.ms),
    priorityRows: priorityRows(priority, run, windows),
    wallMs,
    ...sums,
    ...waits,
    agentActiveMs: waitSpans ? total - sums.personMs - sums.overlapMs : null,
  };
}

/**
 * The critical path cut to each stage's windows, and what lies inside a session but in no window.
 * @param {object} timeline
 * @param {object} mined the same run's mineRun result
 */
export function pathTable(timeline, mined) {
  const path = criticalPath(timeline);
  const run = { start: timeline.start ?? 0, end: timeline.end ?? 0 };
  const priority = byPriority(timeline);
  const stages = Object.fromEntries(Object.entries(mined.stages).map(([name, stage]) => [name, stageTable(path, priority, run, stage)]));
  const sessions = unionWindows(timeline.lanes.filter((l) => l.kind === "main" || l.kind === "driven")
    .map((l) => [l.segments[0].start, l.segments.at(-1).end]));
  const windows = unionWindows(Object.values(mined.stages).flatMap((s) => s.windows));
  const outsideMs = path.flatMap((p) => clip([p.start, p.end], sessions))
    .reduce((n, part) => n + part[1] - part[0] - insideMs(part, windows), 0);
  return { stages, outsideMs, lengthMs: run.end - run.start };
}

/** Where a stage's critical-path rows do not add up to what `mine` measured for it. */
export function pathErrors(table, mined) {
  const differs = (a, b) => a !== null && b !== null && Math.abs(a - b) > 1;
  return Object.entries(table.stages).flatMap(([name, stage]) => {
    const total = stage.rows.reduce((n, r) => n + r.ms, 0);
    const measured = mined.stages[name].agentActiveMs;
    return [
      ...(differs(total, stage.wallMs) ? [`stage ${name}: critical-path rows add to ${total} ms, its wall-clock is ${stage.wallMs} ms`] : []),
      ...(differs(stage.agentActiveMs, measured) ? [`stage ${name}: critical-path agent-active is ${stage.agentActiveMs} ms, mine reads ${measured} ms`] : []),
    ];
  });
}

export const minutes = (ms) => (ms === null || ms === undefined ? "unknown" : (ms / 60_000).toFixed(1));

// A stage's labels with their path time and, never in the same column, their priority-labelled time.
function labelRows(name, { rows, priorityRows: labelled }) {
  const keyed = new Map(rows.map((r) => [`${r.layer} | ${r.label}`, { ...r, labelledMs: 0 }]));
  for (const { layer, label, ms } of labelled) {
    const key = `${layer} | ${label}`;
    keyed.set(key, { ...(keyed.get(key) ?? { layer, label, ms: 0 }), labelledMs: ms });
  }
  return [...keyed.values()].map((r) => [name, r.layer, r.label, minutes(r.ms), minutes(r.labelledMs)]);
}

/** The critical path, what each change would save and the joint replay, as markdown. */
export function renderPath({ path, pathTable: { stages, outsideMs, lengthMs }, mined, shares, whatIf: savings, joint }) {
  const unexplained = lengthOf(path.filter((p) => p.layer === "unexplained").map((p) => [p.start, p.end]));
  const saved = shares.map((share) => `Critical-path minutes saved at ${share * 100}%`);
  return [
    "## Critical path per stage",
    "",
    "The path is in one thread at any moment, so its minutes add up to elapsed time. `node scripts/perf-baseline.mjs mine` prints the definitions.",
    "",
    `Critical-path length: ${minutes(lengthMs)} minutes, of which ${minutes(outsideMs)} inside a session and outside every stage.`,
    `Unexplained share of the critical path: ${lengthMs ? ((100 * unexplained) / lengthMs).toFixed(1) : "0.0"}%.`,
    "",
    table(["Stage", "Wall-clock minutes (mine)", "Agent-active minutes (mine)", "Critical-path agent-active minutes", "Critical-path user-wait minutes",
      "Critical-path minutes run during a user wait", "Critical-path unexplained minutes", "Critical-path inferred minutes"],
    Object.entries(stages).map(([name, s]) => [name, minutes(s.wallMs), minutes(mined.stages[name].agentActiveMs), minutes(s.agentActiveMs), minutes(s.personMs),
      minutes(s.overlapMs), minutes(s.unexplainedMs), minutes(s.inferredMs)])),
    "",
    table(["Stage", "Layer", "Label", "Critical-path minutes", "Minutes labelled by priority"],
      Object.entries(stages).flatMap(([name, s]) => labelRows(name, s))),
    "",
    "## What a change would save",
    "",
    "Each row is its own replay of the run with that time shortened. Rows do not add up. Machine load and a cap on parallel agents are not modelled.",
    "",
    table(["Change", "Keeps every check", "Time shortened", ...saved],
      [...savings].sort((a, b) => b.saved.at(-1) - a.saved.at(-1))
        .map((w) => [w.id, w.keepsChecks ? "yes" : "no", LEVERS.find((l) => l.id === w.id).title, ...w.saved.map(minutes)])),
    ...(joint ? ["", `## Joint replay of ${joint.levers.join(", ")}`, "", table(["Keeps every check", ...saved], [[joint.keepsChecks ? "yes" : "no", ...joint.saved.map(minutes)]])] : []),
  ].join("\n");
}
