// The tables of docs/audits/2026-12-26-critical-path-profile.md over a pinned sample of finished runs (#789),
// which `perf-baseline.mjs report` prints. perf-mine.mjs DEFINITIONS owns what the figures mean.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { UNKNOWN, clip, mine, statOf, table, unionWindows } from "./perf-mine.mjs";
import { buildTimeline, loadRun } from "./perf-timeline.mjs";
import { LEVERS, byPriority, criticalPath, gateMarks, minutes, pathErrors, pathTable, replayer } from "./perf-path.mjs";
import { LEFT_OUT, SIZE_GROUPS, gateStats, personStats, rerunCauses, sizeOf } from "./perf-layers.mjs";

const SHARES = [0.25, 0.5, 1];
// How many reruns the gates table picks, evenly spaced in time, for reading by hand.
const PICKS = 20;
// A lane kind as the thread that waits.
const WAITERS = { main: "session", driven: "driven session", agent: "subagent", task: "driver command" };
// What a call is about when it is the repo's work and not devcycle's bookkeeping.
const REPO_WORK = new Set(["repo files through Write and Edit", "other shell commands (code, git, search, builds)", "read and search calls", "other tools"]);
const DEPTH_BANDS = [[100_000, "context under 100k tokens"], [200_000, "context 100k to 200k"], [400_000, "context 200k to 400k"], [Infinity, "context 400k or more"]];
const MODEL_LABELS = ["thinking", "tool input", "first byte", "text", "undivided"];

const sum = (values) => values.reduce((a, b) => a + b, 0);
const lengthOf = (intervals) => sum(intervals.map(([a, b]) => b - a));
const inside = (piece, windows) => lengthOf(clip([piece.start, piece.end], windows));
const known = (values) => values.filter((v) => v !== null && v !== undefined);
const percent = (part, whole) => (whole ? `${((100 * part) / whole).toFixed(1)} %` : UNKNOWN);
const hours = (ms) => (ms / 3_600_000).toFixed(1);
const count = (n) => (n === null || n === undefined ? UNKNOWN : String(Math.round(n * 10) / 10));
const statCell = (values, show) => {
  const { median, p90, n } = statOf(known(values));
  return n ? `${show(median)} / ${show(p90)}` : UNKNOWN;
};
const spread = (values) => statCell(values, minutes);
const medianMinutes = (values) => minutes(statOf(known(values)).median);
const bySizeAll = (runs) => [["all", runs], ...SIZE_GROUPS.slice(0, 3).map(([group, holds]) => [group, runs.filter((run) => holds(run.size.lines))])];

// Sums per key, each key holding named fields.
function tally() {
  const rows = new Map();
  const add = (key, fields) => {
    const row = rows.get(key) ?? {};
    for (const [field, n] of Object.entries(fields)) row[field] = (row[field] ?? 0) + n;
    rows.set(key, row);
    return row;
  };
  return { rows, add };
}
const sortedBy = (rows, field) => [...rows].sort((a, b) => (b[1][field] ?? 0) - (a[1][field] ?? 0));

/**
 * Each run of a version range that can be read, handed to `each` with its record's rows and its timeline.
 * The others are listed with why they were left out. `reached` is every run that reached execution, as
 * `mine` reads it, `finished` or not.
 */
export function readRuns({ runsDir, env, asOf, finished = false, ...options }, each) {
  const mined = mine({ runsDir, env, asOf, ...options });
  const excluded = [...mined.excluded];
  const found = [];
  for (const run of mined.runs) {
    if (finished && !run.stages.finish) {
      excluded.push({ runId: run.runId, reason: "unfinished" });
      continue;
    }
    const unread = Object.values(run.stages).some((s) => s.userWaitMs === null);
    const loaded = unread ? null : loadRun({ runId: run.runId, runsDir, env, asOf });
    const timeline = loaded && buildTimeline(loaded);
    if (!timeline || timeline.end === null) excluded.push({ runId: run.runId, reason: "missing-transcript" });
    else found.push(each(run, loaded.rows, timeline));
  }
  return { env: mined.env, since: mined.since, until: mined.until, excluded, found, reached: mined.runs };
}

function runOf(mined, rows, timeline) {
  const stages = Object.values(mined.stages);
  const figures = pathTable(timeline, mined);
  return {
    runId: mined.runId, label: mined.repo, pluginVersion: mined.pluginVersion, rows, timeline, mined, size: sizeOf(rows), table: figures,
    path: criticalPath(timeline), windows: unionWindows(stages.flatMap((s) => s.windows)),
    stageMs: sum(stages.map((s) => s.wallMs)), activeMs: sum(stages.map((s) => s.agentActiveMs)), length: figures.lengthMs,
  };
}

/**
 * The finished runs of a version range as they read at `asOf`, and where a run's path does not add up.
 * @param {{ runsDir: string, env?: object, since?: string, until?: string, asOf?: number, labels?: object }} options
 */
export function loadSample(options) {
  const { found, ...read } = readRuns({ ...options, finished: true }, runOf);
  const errors = found.flatMap((run) => pathErrors(run.table, run.mined).map((error) => `run ${run.runId}: ${error}`));
  return { ...read, asOf: options.asOf, runs: found, errors };
}

// The replay's share of each segment the levers match: of its whole length, or of the part inside `windows`.
function keeping(levers, share, { windows, holdPerson }) {
  return (g) => {
    if ((holdPerson && g.layer === "person") || !levers.some((l) => l.match(g))) return 1;
    if (!windows) return 1 - share;
    const length = g.end - g.start;
    return length > 0 ? 1 - (share * inside(g, windows)) / length : 1;
  };
}

// The minutes one replay takes off a run, kept so that the tables do not replay it again.
function saved(run, levers, share, mode = {}) {
  run.replay ??= replayer(run.timeline);
  run.savings ??= new Map();
  const key = `${levers.map((l) => l.id).join()} ${share} ${Boolean(mode.windows)} ${Boolean(mode.holdPerson)}`;
  if (!run.savings.has(key)) run.savings.set(key, run.timeline.end - run.timeline.start - run.replay(keeping(levers, share, mode)));
  return run.savings.get(key);
}

/** What a run's stage wall-clock loses when the levers take `share` off what they match inside its stages. */
export const stageSaved = (run, levers, share) => saved(run, levers, share, { windows: run.windows });
const activeSaved = (run, levers, share) => saved(run, levers, share, { windows: run.windows, holdPerson: true });

const medianSaving = (runs, lever) => statOf(runs.map((run) => saved(run, [lever], 1))).median;
const ranked = (runs, levers) => [...levers].sort((a, b) => medianSaving(runs, b) - medianSaving(runs, a));

function pathShares(runs) {
  const length = sum(runs.map((r) => r.length));
  return {
    length,
    unexplained: sum(runs.flatMap((r) => r.path.filter((p) => p.layer === "unexplained").map((p) => p.end - p.start))),
    inferred: sum(runs.flatMap((r) => r.path.filter((p) => p.found === "inferred").map((p) => p.end - p.start))),
    noStage: sum(runs.map((r) => r.length - sum(r.path.map((p) => inside(p, r.windows))))),
    noStageInSession: sum(runs.map((r) => r.table.outsideMs)),
  };
}
const personOnPath = (run, label) => sum(run.path.filter((p) => p.lane === "person" && (!label || p.label === label)).map((p) => p.end - p.start));

function sampleTable({ env, runs, excluded, since, asOf }) {
  const tallied = (values) => {
    const found = tally();
    for (const value of values) found.add(value, { n: 1 });
    return [...found.rows].sort((a, b) => String(a[0]).localeCompare(String(b[0]), "en", { numeric: true }));
  };
  const listed = (values) => tallied(values).map(([value, { n }]) => `${value}: ${n}`).join(", ");
  const rowOf = (run) => run.rows.find((r) => r.kind === "run") ?? {};
  const starts = runs.map((run) => rowOf(run).startedAt).filter(Boolean).sort();
  const of = (field) => statOf(known(runs.map((run) => run.size[field]))).median;
  return [
    `Runs on ${since} or later, read as of ${asOf === undefined ? "now" : new Date(asOf).toISOString()}.`,
    "",
    table(["Figure", "Value"], [
      ["Runs in the sample", String(runs.length)],
      ["Machine, Node and Claude Code of this reading", `${env.machine}; ${env.node}; ${env.claude}`],
      ["devcycle versions of the runs", listed(runs.map((r) => r.pluginVersion))],
      ["Claude Code versions the run records hold", listed(runs.map((r) => rowOf(r).claudeCodeVersion ?? "none recorded"))],
      ["First and last run start", starts.length ? `${starts[0]} to ${starts.at(-1)}` : UNKNOWN],
      ["Runs by changed lines", SIZE_GROUPS.map(([group, holds]) => `${group} ${runs.filter((r) => holds(r.size.lines)).length}`).join(", ")],
      ["Median changed lines, files, planned tasks", ["lines", "files", "tasks"].map((field) => count(of(field))).join(", ")],
    ]),
    "",
    table(["Repo", "Runs"], tallied(runs.map((r) => r.label)).map(([repo, { n }]) => [repo, String(n)])),
    "",
    table(["Left out", "Runs"], Object.entries(LEFT_OUT).flatMap(([reason, words]) => {
      const n = excluded.filter((e) => e.reason === reason).length;
      return n ? [[words, String(n)]] : [];
    })),
    "",
    table(["Missing from the source", "Runs"], tallied(runs.flatMap((r) => r.timeline.unknown)).map(([field, { n }]) => [field, String(n)])),
  ].join("\n");
}

function targetTable({ runs, reached }) {
  const measures = [
    ["Stage wall-clock summed per run, finished runs", (r) => r.stageMs],
    ["Agent-active, the same runs", (r) => r.activeMs],
    ["Critical-path length, first record to last (second view)", (r) => r.length],
  ];
  const medianOf = (list, value) => statOf(known(list.map(value))).median;
  const row = (name, list, value) => {
    const median = medianOf(list, value);
    return [name, minutes(median), minutes(median === null ? null : median / 2)];
  };
  const summed = (field) => (run) => {
    const values = Object.values(run.stages).map((s) => s[field]);
    return values.includes(null) ? null : sum(values);
  };
  return [
    `${runs.length} finished runs; ${reached.length} runs reached execution.`,
    "",
    table(["Measure", "Median minutes", "Half of it"], [
      ...measures.map(([name, value]) => row(name, runs, value)),
      row("Stage wall-clock, every run that reached execution, finished or not (the target)", reached, summed("wallMs")),
      row("Agent-active, every run that reached execution", reached, summed("agentActiveMs")),
    ]),
    "",
    table(["Changed lines", "Runs", "Median stage wall-clock", "Median agent-active", "Median path length"],
      bySizeAll(runs).map(([group, list]) => [group, String(list.length), ...measures.map(([, value]) => minutes(medianOf(list, value)))])),
  ].join("\n");
}

function cycleTable({ runs }) {
  return [
    "Minutes are median / p90 over runs; shares are of all the runs' path time.",
    "",
    table(["Changed lines", "Runs", "Path length", "Stage wall-clock", "Agent-active", "Unexplained share", "Inferred share", "Path time in no stage", "of it inside a session",
      "Path time in the person's lane", "Work run during a user wait"],
    bySizeAll(runs).filter(([, list]) => list.length).map(([group, list]) => {
      const shares = pathShares(list);
      return [group, String(list.length), spread(list.map((r) => r.length)), spread(list.map((r) => r.stageMs)), spread(list.map((r) => r.activeMs)),
        percent(shares.unexplained, shares.length), percent(shares.inferred, shares.length), percent(shares.noStage, shares.length), percent(shares.noStageInSession, shares.length),
        spread(list.map((r) => personOnPath(r))), spread(list.map((r) => sum(Object.values(r.table.stages).map((s) => s.overlapMs ?? 0))))];
    })),
  ].join("\n");
}

function stagesTable({ runs }) {
  const rows = bySizeAll(runs).flatMap(([group, list]) => [...new Set(list.flatMap((r) => Object.keys(r.table.stages)))].map((name) => {
    const stages = list.map((r) => r.table.stages[name]).filter(Boolean);
    const wall = sum(stages.map((s) => s.wallMs));
    return [group, name, String(stages.length), spread(stages.map((s) => s.wallMs)), spread(stages.map((s) => s.agentActiveMs)),
      percent(sum(stages.map((s) => s.unexplainedMs)), wall), percent(sum(stages.map((s) => s.inferredMs)), wall)];
  }));
  return table(["Changed lines", "Stage", "Runs", "Stage wall-clock", "Agent-active", "Unexplained share", "Inferred share"], rows);
}

// The kind of boundary that led the path into each stretch it reads as inferred, walked back as the path was.
function inferredCauses({ timeline, path }, found) {
  const lanes = new Map(timeline.lanes.map((l) => [l.id, l]));
  let cause = "the end of the run";
  for (let i = path.length - 1; i >= 0; i -= 1) {
    const [piece, later] = [path[i], path[i + 1]];
    if (later && later.lane !== piece.lane) {
      const wait = lanes.get(later.lane)?.segments.find((g) => g.layer === "wait" && g.start <= piece.end && piece.end <= g.end && g.awaits?.lane === piece.lane);
      const link = timeline.links.find((l) => l.to.lane === later.lane && l.from.lane === piece.lane && l.found === "inferred");
      cause = wait ? `a wait: ${wait.label}` : link ? `a link: ${link.kind}` : "another boundary";
    }
    if (piece.found === "inferred") found.add(cause, { ms: piece.end - piece.start });
  }
}

function inferredTable({ runs }) {
  const causes = tally();
  for (const run of runs) inferredCauses(run, causes);
  const total = sum([...causes.rows.values()].map((r) => r.ms));
  const sessions = runs.map((r) => r.timeline.lanes.filter((l) => l.kind === "main" || l.kind === "driven").length);
  return [
    `Sessions per run: median ${count(statOf(sessions).median)}. Runs with a driven session: ${runs.filter((r) => r.timeline.lanes.some((l) => l.kind === "driven")).length} of ${runs.length}. Inferred path time: ${hours(total)} hours.`,
    "",
    table(["What led the path into the stretch", "Hours", "Share of inferred path time"],
      sortedBy(causes.rows, "ms").map(([cause, { ms }]) => [cause, hours(ms), percent(ms, total)])),
  ].join("\n");
}

// A run's time per `layer | label`, of the given pieces.
function byLabel(pieces, ms = (p) => p.end - p.start) {
  const held = new Map();
  for (const piece of pieces) {
    const key = `${piece.layer} | ${piece.label}`;
    held.set(key, (held.get(key) ?? 0) + ms(piece));
  }
  return held;
}

function pathRows({ runs }) {
  const held = runs.map((run) => ({
    run, all: byLabel(run.path), outside: byLabel(run.path, (p) => p.end - p.start - inside(p, run.windows)), labelled: byLabel(byPriority(run.timeline)),
  }));
  const length = sum(runs.map((r) => r.length));
  const total = (field, key) => sum(held.map((h) => h[field].get(key) ?? 0));
  const groups = bySizeAll(runs).slice(1);
  const rows = [...new Set(held.flatMap((h) => [...h.all.keys(), ...h.labelled.keys()]))]
    .map((key) => ({ key, path: total("all", key), labelled: total("labelled", key), outside: total("outside", key) }))
    .filter((row) => Math.max(row.path, row.labelled) >= length / 1000)
    .sort((a, b) => b.path - a.path);
  return table(["Layer", "Label", "Median minutes", "p90 minutes", "Share of all path time", "Share labelled by priority", "of it outside every stage",
    ...groups.map(([group]) => `Median minutes, ${group} lines`)],
  rows.map(({ key, path, labelled, outside }) => {
    const { median, p90 } = statOf(held.map((h) => h.all.get(key) ?? 0));
    return [key, minutes(median), minutes(p90), percent(path, length), percent(labelled, length), percent(outside, length),
      ...groups.map(([, list]) => medianMinutes(held.filter((h) => list.includes(h.run)).map((h) => h.all.get(key) ?? 0)))];
  }));
}

function pickedTable({ runs }) {
  const longest = [...runs].sort((a, b) => b.length - a.length);
  const middle = Math.max(0, Math.floor((longest.length - 5) / 2));
  const top = (run) => [...byLabel(run.path.filter((p) => p.lane !== "person"))].sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([key, ms]) => `${key.split(" | ")[1]} ${minutes(ms)}`).join(", ");
  const rows = [["longest", longest.slice(0, 5)], ["median", longest.slice(middle, middle + 5)]].flatMap(([set, list]) => list.map((run) => {
    const shares = pathShares([run]);
    return [set, `\`${run.runId.slice(0, 8)}\``, run.label, count(run.size.lines), count(run.size.tasks), minutes(run.length), minutes(run.activeMs),
      percent(shares.unexplained, shares.length), percent(shares.inferred, shares.length), top(run)];
  }));
  return table(["Set", "Run", "Repo", "Changed lines", "Planned tasks", "Path length", "Agent-active", "Unexplained", "Inferred", "Top three path rows (minutes)"], rows);
}

const roleOf = (lane) => (lane.kind === "agent" ? (lane.role ?? "unknown agent") : lane.kind === "driven" ? "driven coordinator" : "coordinator");
const bandOf = (context) => (context === undefined ? "context unknown" : DEPTH_BANDS.find(([limit]) => context < limit)[1]);

// Model time of every lane and of the path, keyed by role, by model, by effort, by context depth and by label.
function modelTime(runs) {
  const found = { role: tally(), model: tally(), effort: tally(), context: tally(), label: tally(), total: tally() };
  const add = (lane, g, field) => {
    const ms = g.end - g.start;
    found.role.add(roleOf(lane), { [field]: ms, ...(field === "summed" && g.label === "thinking" && { thinking: ms }) });
    found.model.add(g.meta.model ?? "model unknown", { [field]: ms });
    found.effort.add(`effort ${g.meta.effort ?? "unknown"}`, { [field]: ms });
    found.context.add(bandOf(g.meta.context), { [field]: ms });
    found.label.add(g.label, { [field]: ms });
    found.total.add("all", { [field]: ms });
  };
  for (const { timeline, path } of runs) {
    const lanes = new Map(timeline.lanes.map((l) => [l.id, l]));
    for (const lane of timeline.lanes) for (const g of lane.segments.filter((g) => g.layer === "model")) add(lane, g, "summed");
    for (const piece of path.filter((p) => p.layer === "model")) add(lanes.get(piece.lane), piece, "path");
  }
  return found;
}

function modelTable({ runs }) {
  const { role, model, effort, context, label, total } = modelTime(runs);
  const { summed = 0, path = 0 } = total.rows.get("all") ?? {};
  const cells = (name, row) => [name, hours(row.summed ?? 0), percent(row.summed ?? 0, summed), hours(row.path ?? 0), percent(row.path ?? 0, path)];
  const head = ["Summed hours", "Share of summed", "Path hours", "Share of path model time"];
  return [
    `${hours(summed)} summed hours of model requests, ${hours(path)} hours of them on the path. Of the summed time: ${MODEL_LABELS.map((name) => `${name} ${percent(label.rows.get(name)?.summed ?? 0, summed)}`).join(", ")}.`,
    "",
    table(["Role", ...head, "Thinking share of its summed time"],
      sortedBy(role.rows, "summed").map(([name, row]) => [...cells(name, row), percent(row.thinking ?? 0, row.summed)])),
    "",
    table(["Model, effort or context depth", ...head],
      [sortedBy(model.rows, "summed"), sortedBy(effort.rows, "summed"), [...context.rows].sort()].flat().map(([name, row]) => cells(name, row))),
  ].join("\n");
}

function requestsTable({ runs }) {
  const who = tally();
  const perRun = [];
  const perTask = [];
  for (const run of runs) {
    let requests = 0;
    for (const lane of run.timeline.lanes) {
      for (const reply of lane.replies) {
        requests += 1;
        who.add(`${lane.kind === "agent" ? "subagents" : "coordinator sessions"}\u0000${reply.model ?? "model unknown"}`,
          { n: 1, ...(reply.outputTokens !== null && { counted: 1, tokens: reply.outputTokens }) });
      }
    }
    perRun.push(requests);
    if (run.size.tasks) perTask.push(requests / run.size.tasks);
  }
  const all = sum(perRun);
  const modelMs = tally();
  for (const { timeline } of runs) for (const g of timeline.lanes.flatMap((l) => l.segments)) if (g.layer === "model") modelMs.add(g.label, { ms: g.end - g.start });
  const each = (ms) => (all ? (ms / 1000 / all).toFixed(2) : UNKNOWN);
  return [
    `Requests answered, with a recorded start: ${all}. Per run, median / p90: ${statCell(perRun, (n) => String(Math.round(n)))}. Per planned task: ${statCell(perTask, (n) => String(Math.round(n)))}.`,
    `A request takes ${each(sum([...modelMs.rows.values()].map((r) => r.ms)))} summed seconds on average: ${MODEL_LABELS.map((name) => `${name} ${each(modelMs.rows.get(name)?.ms ?? 0)} s`).join(", ")}.`,
    "",
    table(["Who", "Model", "Requests", "Per run (mean)", "Output tokens per request (mean)"],
      sortedBy(who.rows, "n").map(([key, row]) => [...key.split("\u0000"), String(row.n), String(Math.round(row.n / runs.length)), row.counted ? String(Math.round(row.tokens / row.counted)) : UNKNOWN])),
  ].join("\n");
}

const inputsOf = (run) => run.timeline.lanes.flatMap((lane) => lane.inputs);

function ceremonyTable({ runs }) {
  const about = tally();
  for (const input of runs.flatMap(inputsOf)) about.add(input.about, { calls: 1, chars: input.chars, ms: input.ms ?? 0, untimed: input.ms === null ? 1 : 0 });
  const all = [...about.rows.values()];
  const total = (field) => sum(all.map((r) => r[field]));
  const [chars, ms] = [total("chars"), total("ms")];
  const cells = (name, row) => [name, String(row.calls), percent(row.chars, chars), hours(row.ms), percent(row.ms, ms)];
  const rows = sortedBy(about.rows, "ms");
  const small = rows.filter(([, r]) => r.ms < ms / 100);
  const rest = tally();
  for (const [, row] of small) rest.add("rest", row);
  const repo = sum(rows.filter(([name]) => REPO_WORK.has(name)).map(([, r]) => r.ms));
  return [
    `${total("calls")} tool calls, ${hours(ms)} summed hours of the model writing their inputs; ${total("untimed")} calls record no time. ` +
      `Repo files, other shell commands, read and search calls and other tools hold ${hours(repo)} hours; devcycle's bookkeeping holds the other ${hours(ms - repo)} (${percent(ms - repo, ms)}).`,
    "",
    table(["What the call is about", "Calls", "Share of tool-input characters", "Summed hours", "Share of tool-input time"], [
      ...rows.filter(([, r]) => r.ms >= ms / 100).map(([name, row]) => cells(name, row)),
      ...[...rest.rows].map(([, row]) => cells(`the rest: ${small.map(([name]) => name).join("; ")}`, row)),
    ]),
  ].join("\n");
}

function harnessTable({ runs }) {
  const found = tally();
  const nameOf = (p) => (p.layer === "hooks" ? `hook ${p.label}` : p.label);
  const overhead = (p) => p.layer === "harness" || p.layer === "hooks";
  for (const { timeline, path } of runs) {
    for (const g of timeline.lanes.flatMap((l) => l.segments).filter(overhead)) found.add(nameOf(g), { n: 1, summed: g.end - g.start });
    for (const piece of path.filter(overhead)) found.add(nameOf(piece), { path: piece.end - piece.start });
  }
  return table(["What", "Occurrences", "Summed minutes", "Path minutes", "Path minutes per run (mean)"],
    sortedBy(found.rows, "path").map(([name, row]) => [name, row.n ? String(row.n) : "-", row.n ? minutes(row.summed) : "-", minutes(row.path ?? 0), minutes((row.path ?? 0) / runs.length)]));
}

function waitsTable({ runs }) {
  const found = tally();
  const during = new Map();
  for (const { timeline, path } of runs) {
    const windows = new Map();
    for (const lane of timeline.lanes) {
      for (const g of lane.segments.filter((g) => g.layer === "wait")) {
        const key = `${WAITERS[lane.kind] ?? lane.kind}\u0000${g.label}`;
        windows.set(key, [...(windows.get(key) ?? []), [g.start, g.end]]);
        found.add(key, { n: 1, summed: g.end - g.start, delay: g.awaits?.delayMs ?? 0, path: 0 });
      }
    }
    for (const [key, list] of windows) {
      const union = unionWindows(list);
      const doing = during.get(key) ?? tally();
      during.set(key, doing);
      for (const piece of path) {
        const ms = inside(piece, union);
        if (!ms) continue;
        found.add(key, { path: ms });
        doing.add(piece.layer === "person" ? `person: ${piece.label}` : `${piece.layer}: ${piece.label}`, { ms });
      }
    }
  }
  const meanwhile = (key, total) => sortedBy(during.get(key).rows, "ms").slice(0, 7).map(([what, { ms }]) => `${what} ${Math.round((100 * ms) / total)} %`).join("; ");
  const late = [...found.rows].filter(([key]) => key.endsWith("\u0000poll")).map(([key, row]) => `${key.split("\u0000")[0]} ${Math.round(row.delay / 60_000)} minutes`);
  return [
    "Waits of different threads cover the same time, so rows must not be added.",
    "",
    table(["Who waited", "For", "Waits", "Summed hours", "Path hours", "Path minutes per run (mean)", "What the path was doing meanwhile"],
      sortedBy(found.rows, "path").map(([key, row]) => [...key.split("\u0000"), String(row.n), hours(row.summed), hours(row.path), minutes(row.path / runs.length), meanwhile(key, row.path)])),
    "",
    `Polls ended after the work they watched, summed over the runs: ${late.join(", ") || "none"}.`,
  ].join("\n");
}

function gateRows({ runs }) {
  const calls = runs.map((run) => run.timeline.lanes.flatMap((l) => l.calls).filter((c) => c.label === "gate" && c.task !== null));
  const gates = runs.map((run) => gateStats(run.timeline));
  const perTask = gates.flatMap((g) => Object.values(g.perTask));
  const reruns = runs.flatMap((run) => rerunCauses(run.timeline).map((r) => ({ ...r, runId: run.runId }))).sort((a, b) => a.start - b.start);
  const whole = (n) => String(Math.round(n * 10) / 10);
  const per = (values) => statCell(values, whole);
  const tallied = (keys) => {
    const found = tally();
    for (const key of keys) found.add(key, { n: 1 });
    return sortedBy(found.rows, "n");
  };
  const picks = reruns.length <= PICKS ? reruns : Array.from({ length: PICKS }, (_, i) => reruns[Math.floor((i * reruns.length) / PICKS)]);
  const repos = [...new Set(runs.map((r) => r.label))];
  const durations = tally();
  const samples = new Map();
  runs.forEach((run, i) => {
    for (const call of calls[i]) {
      const key = [run.label, call.script, call.phase ?? "-"].join("\u0000");
      samples.set(key, [...(samples.get(key) ?? []), (call.end - call.start) / 1000]);
      durations.add(key, { n: 1 });
    }
  });
  return [
    table(["Figure", "Value"], [
      ["Gate calls that name a task", String(sum(perTask))],
      ["Task-and-run pairs", String(perTask.length)],
      ["Gate calls per task, median / p90", per(perTask)],
      ["Calls after a task's first, all runs", String(sum(gates.map((g) => g.reruns)))],
      ["Calls after a task's first, per run, median / p90", per(gates.map((g) => g.reruns))],
      ["Failed gate calls later passed, all runs (runs holding one)", `${sum(gates.map((g) => g.fixed ?? 0))} (${gates.filter((g) => g.fixed > 0).length})`],
      ["Failed gate calls later passed, per run, median / p90", per(gates.map((g) => g.fixed))],
      ["Reruns of the same task, script and phase", String(reruns.length)],
    ]),
    "",
    table(["Script and phase", "Reruns"], tallied(reruns.map((r) => `${r.script} ${r.phase ?? "-"}`)).map(([key, { n }]) => [key, String(n)])),
    "",
    table(["Rerun cause, by rule", "Reruns"], tallied(reruns.map((r) => r.cause)).map(([cause, { n }]) => [cause, String(n)])),
    "",
    `The ${picks.length} reruns picked at even spacing in time, for reading by hand:`,
    "",
    table(["Run", "Task", "Script", "Phase", "Started (UTC)", "Cause by rule"],
      picks.map((r) => [`\`${r.runId.slice(0, 8)}\``, r.task, r.script, r.phase ?? "-", new Date(r.start).toISOString().slice(0, 19), r.cause])),
    "",
    table(["Repo", "Runs", "Path hours", "Gate calls on the path", "Tests and builds outside a gate call", "Median gate minutes per run", "Median tests-and-builds minutes per run"],
      repos.map((repo) => {
        const list = runs.filter((r) => r.label === repo);
        const length = sum(list.map((r) => r.length));
        const of = (label) => list.map((r) => byLabel(r.path).get(`tools | ${label}`) ?? 0);
        return [repo, String(list.length), hours(length), ...["gate", "tests and builds"].map((label) => `${hours(sum(of(label)))} h (${percent(sum(of(label)), length)})`),
          medianMinutes(of("gate")), medianMinutes(of("tests and builds"))];
      })),
    "",
    "How long the gate calls ran. A capture and a commit proof run the target repo's own command inside the call.",
    "",
    table(["Repo", "Script", "Phase", "Calls", "Median s", "p90 s"], sortedBy(durations.rows, "n").map(([key, { n }]) => {
      const { median, p90 } = statOf(samples.get(key));
      return [...key.split("\u0000"), String(n), String(Math.round(median)), String(Math.round(p90))];
    })),
  ].join("\n");
}

const TEST_WIDTHS = { whole: "whole suite or gate", named: "named files or tests", none: "no tests (checks, builds)" };
const testerOf = (lane) => (lane.kind !== "agent" ? "coordinator" : /reviewer/.test(lane.role ?? "") ? "reviewers" : /implementer/.test(lane.role ?? "") ? "implementers" : "other agents");

// Each test or build command of a run outside a gate call, once, with who ran it. One moved to the background
// after its timeout is in the lane of the call and in the task's own; the task's holds its whole time.
function testRuns({ timeline, path }) {
  const lanes = new Map(timeline.lanes.map((lane) => [lane.id, lane]));
  const launched = new Map(timeline.links.filter((l) => l.kind === "launch").map((l) => [l.to.lane, l.from]));
  const isTest = (c) => c.label === "tests and builds";
  const moved = new Set([...launched].filter(([id]) => lanes.get(id)?.calls.some((c) => c.background && isTest(c))).map(([, from]) => `${from.lane} ${from.at}`));
  const onPath = new Map();
  for (const p of path) if (p.layer === "tools" && isTest(p)) onPath.set(p.lane, [...(onPath.get(p.lane) ?? []), p]);
  return timeline.lanes.flatMap((lane) => {
    const runBy = lane.kind === "task" ? lanes.get(launched.get(lane.id)?.lane) ?? lane : lane;
    const calls = lane.calls.filter(isTest);
    // Calls of one lane can overlap; the one that ends last shows in it, so it takes the path time.
    const pathMs = new Map();
    for (const p of onPath.get(lane.id) ?? []) {
      const shown = calls.filter((c) => c.start <= p.start && c.end >= p.end).reduce((a, b) => (a && a.end >= b.end ? a : b), null);
      if (shown) pathMs.set(shown, (pathMs.get(shown) ?? 0) + p.end - p.start);
    }
    return calls.map((c) => ({ by: testerOf(runBy), width: c.width, ms: c.end - c.start, pathMs: pathMs.get(c) ?? 0, moved: !c.background && moved.has(`${lane.id} ${c.start}`) }));
  }).filter((c) => !(c.moved && c.pathMs === 0));
}

function testsTable({ runs }) {
  const found = tally();
  const minutesOf = new Map();
  for (const run of runs) {
    const seen = new Set();
    for (const call of testRuns(run)) {
      const key = `${call.by}\u0000${TEST_WIDTHS[call.width]}`;
      found.add(key, { n: 1, path: call.pathMs, runs: seen.has(key) ? 0 : 1 });
      seen.add(key);
      minutesOf.set(key, [...(minutesOf.get(key) ?? []), call.ms]);
    }
  }
  const total = sum([...found.rows.values()].map((row) => row.path));
  return [
    "Tests, checks and builds outside a gate call. A command counts once, by the widest test run in it.",
    "",
    table(["Who", "How wide", "Commands", "Runs with one", "Path hours", "Share", "Minutes per command (median / p90)"],
      sortedBy(found.rows, "path").map(([key, row]) => [...key.split("\u0000"), String(row.n), String(row.runs), hours(row.path), percent(row.path, total), spread(minutesOf.get(key))])),
  ].join("\n");
}

function personTable({ runs }) {
  const stats = runs.map((run) => personStats(run.timeline, run.rows));
  const per = (values, show) => {
    const { median, p90 } = statOf(known(values));
    return [show(median), show(p90)];
  };
  const length = sum(runs.map((r) => r.length));
  return [
    table(["Figure", "Median", "p90"], [
      ["Questions per run", ...per(stats.map((s) => s.questions), count)],
      ["Minutes waited per question", ...per(stats.flatMap((s) => s.waitsMs), minutes)],
      ["Minutes of other work during the waits, per run", ...per(stats.map((s) => s.overlapMs), minutes)],
      ["Minutes of a question on the path while a task was ready, per run", ...per(stats.map((s) => s.readyMs), minutes)],
      ...[["Path minutes waiting for an answer, per run", "answer"], ["Path minutes waiting for a typed prompt, per run", "prompt"], ["Path minutes between sessions, per run", "between sessions"]]
        .map(([name, label]) => [name, ...per(runs.map((r) => personOnPath(r, label)), minutes)]),
    ]),
    "",
    `The person's rows are ${percent(sum(runs.map((r) => personOnPath(r))), length)} of all path time.`,
  ].join("\n");
}

function recordsTable({ runs }) {
  const kinds = [...new Set(runs.flatMap((r) => r.rows.map((row) => row.kind)))];
  const perRun = runs.map((run) => {
    const found = tally();
    for (const input of inputsOf(run)) {
      for (const name of [input.record, input.script && `script ${input.script}`].filter(Boolean)) found.add(name, { calls: 1, ms: input.ms ?? 0, runMs: input.runMs ?? 0 });
    }
    return found.rows;
  });
  const names = [...new Set(perRun.flatMap((rows) => [...rows.keys()]))].sort();
  const seconds = (ms) => String(Math.round(ms / 1000));
  return [
    "A run without a record counts 0 in its median.",
    "",
    table(["Run-record kind", "Rows per cycle (median)", "Runs holding it"], kinds.map((kind) => {
      const counts = runs.map((r) => r.rows.filter((row) => row.kind === kind).length);
      return [kind, count(statOf(counts).median), String(counts.filter(Boolean).length)];
    })),
    "",
    table(["Record or script a call names", "Runs holding it", "Calls (median)", "Model seconds writing the calls, median / p90", "Seconds the calls ran, median / p90"], names.map((name) => {
      const of = (field) => perRun.map((rows) => rows.get(name)?.[field] ?? 0);
      return [name, String(perRun.filter((rows) => rows.has(name)).length), count(statOf(of("calls")).median), statCell(of("ms"), seconds), statCell(of("runMs"), seconds)];
    })),
  ].join("\n");
}

// The path time a lever's class matches, and the part of it reached over an inferred link.
function matched(runs, lever) {
  let [all, inferred] = [0, 0];
  for (const { timeline, path } of runs) {
    const marks = gateMarks(timeline);
    const repeats = timeline.lanes.flatMap((lane) => lane.segments.filter((g) => marks.get(g)?.repeatGate).map((g) => ({ lane: lane.id, g })));
    for (const piece of path) {
      const repeatGate = repeats.some(({ lane, g }) => lane === piece.lane && g.start <= piece.start && piece.end <= g.end);
      if (!lever.match({ ...piece, repeatGate })) continue;
      all += piece.end - piece.start;
      if (piece.found === "inferred") inferred += piece.end - piece.start;
    }
  }
  return { all, inferred };
}

function leversTable({ runs }) {
  const of = (keepsChecks) => ranked(runs, LEVERS.filter((l) => l.keepsChecks === keepsChecks)).map((lever) => {
    const { all, inferred } = matched(runs, lever);
    return [`\`${lever.id}\``, ...SHARES.map((share) => spread(runs.map((run) => saved(run, [lever], share)))),
      medianMinutes(runs.map((run) => activeSaved(run, [lever], 1))), percent(inferred, all), hours(all), lever.title];
  });
  const head = ["Lever", "25 %", "50 %", "100 %", "Agent-active minutes saved at 100 % (median)", "Inferred share", "Matched path hours", "What is shortened"];
  return [
    "Critical-path minutes saved per run, median / p90, each lever replayed alone.",
    "",
    "Keep every check:",
    "",
    table(head, of(true)),
    "",
    "Drop a check:",
    "",
    table(head, of(false)),
  ].join("\n");
}

function caughtTable({ runs }) {
  const found = tally();
  const seen = new Map();
  const note = (what, runId) => {
    found.add(what, { n: 1 });
    seen.set(what, (seen.get(what) ?? new Set()).add(runId));
  };
  for (const run of runs) {
    for (const row of run.rows) {
      if (row.kind === "verdict") {
        note("task review verdict rounds", run.runId);
        if (row.blockingCount > 0) note("task review verdict rounds with a blocking finding", run.runId);
      }
      if (row.kind !== "event") continue;
      if (row.event === "review-reject") {
        note("task review rejections", run.runId);
        note(`task review rejections, culprit ${row.culprit}`, run.runId);
      }
      if (row.event === "gate-fail") note("commits rejected by the whole gate", run.runId);
      if (row.event === "spec-review") note(`spec reviews, result ${row.result}`, run.runId);
    }
  }
  const fixed = runs.map((run) => gateStats(run.timeline).fixed ?? 0);
  return table(["What the checks caught, from the run records and gate calls", "Count", "Runs"], [
    ...[...found.rows].sort(([a], [b]) => a.localeCompare(b)).map(([what, { n }]) => [what, String(n), String(seen.get(what).size)]),
    ["failed gate calls that later passed", String(sum(fixed)), String(fixed.filter((n) => n > 0).length)],
  ]);
}

function halvingSets(runs) {
  const keep = LEVERS.filter((l) => l.keepsChecks);
  const drop = (id) => LEVERS.find((l) => l.id === id);
  const without = (id) => keep.filter((l) => l.id !== id);
  const all = `all ${keep.length}`;
  const three = ranked(runs, keep).slice(0, 3);
  return [
    [`the three largest that keep every check (${three.map((l) => `\`${l.id}\``).join(", ")})`, three, SHARES],
    [`${all} that keep every check`, keep, SHARES],
    [`${all} without \`between-sessions\``, without("between-sessions"), [1]],
    ...["gates", "repeated-gates", "review-agents"].map((id) => [`${all} without \`between-sessions\`, and \`${id}\``, [...without("between-sessions"), drop(id)], [1]]),
    [`${all} and \`gates\``, [...keep, drop("gates")], [1]],
    [`${all} and \`repeated-gates\``, [...keep, drop("repeated-gates")], [1]],
    [`${all} and \`review-agents\``, [...keep, drop("review-agents")], [1]],
    [`${all}, \`gates\` and \`review-agents\``, [...keep, drop("gates"), drop("review-agents")], SHARES],
  ];
}

function halvingTable({ runs }) {
  const sets = halvingSets(runs);
  const rows = sets.flatMap(([name, levers, shares]) => shares.map((share) => {
    const off = runs.map((run) => stageSaved(run, levers, share));
    return [name, `${share * 100} %`, spread(off), spread(runs.map((run, i) => run.stageMs - off[i])),
      String(runs.filter((run, i) => off[i] >= run.stageMs / 2).length), spread(runs.map((run) => Math.max(0, run.activeMs - activeSaved(run, levers, share))))];
  }));
  const second = sets.map(([name, levers]) => {
    const off = runs.map((run) => saved(run, levers, 1));
    return [name, spread(off), spread(runs.map((run, i) => run.length - off[i])), String(runs.filter((run, i) => off[i] >= run.length / 2).length)];
  });
  const median = (value) => statOf(runs.map(value)).median;
  const keep = ranked(runs, LEVERS.filter((l) => l.keepsChecks));
  const oneLeftOut = keep.map((left) => {
    const rest = keep.filter((l) => l !== left);
    return [`\`${left.id}\``, spread(runs.map((run) => run.stageMs - stageSaved(run, rest, 1)))];
  });
  return [
    `Half of this sample's median stage wall-clock: ${minutes(median((r) => r.stageMs) / 2)} minutes. Each row is one joint replay, never a sum of rows.`,
    "",
    table(["Replayed together", "Share", "Stage minutes saved (median / p90)", "Stage minutes left (median / p90)", "Runs at least halved", "Agent-active minutes left (median / p90)"], rows),
    "",
    `Second view, on the critical path's length (first record to last; half of its median: ${minutes(median((r) => r.length) / 2)} minutes):`,
    "",
    table(["Replayed together, at 100 %", "Path minutes saved", "Path minutes left", "Runs at least halved"], second),
    "",
    "Every lever that keeps every check but one, replayed together:",
    "",
    table([`Left out of the ${keep.length} that keep every check`, "Stage minutes left at 100 % (median / p90)"], oneLeftOut),
  ].join("\n");
}

// Whether the path goes from one driven session into another across the piece at `index`.
function betweenDriven({ timeline, path }, index) {
  const kinds = new Map(timeline.lanes.map((l) => [l.id, l.kind]));
  const session = (pieces) => pieces.find((p) => p.layer !== "person");
  return [session(path.slice(0, index).reverse()), session(path.slice(index + 1))].every((p) => kinds.get(p?.lane) === "driven");
}

function betweenTable({ runs }) {
  const found = tally();
  const holding = new Map();
  let driven = 0;
  for (const run of runs) {
    for (const [index, piece] of run.path.entries()) {
      if (piece.layer !== "person" || piece.label !== "between sessions") continue;
      if (betweenDriven(run, index)) driven += piece.end - piece.start;
      let left = piece.end - piece.start;
      const note = (where, ms) => {
        if (ms <= 0) return;
        found.add(where, { ms });
        holding.set(where, (holding.get(where) ?? new Set()).add(run.runId));
      };
      for (const [stage, { windows }] of Object.entries(run.mined.stages)) {
        const ms = inside(piece, windows);
        left -= ms;
        note(stage, ms);
      }
      note("outside every stage", left);
    }
  }
  const total = sum([...found.rows.values()].map((r) => r.ms));
  return [
    table(["Path time between sessions, by the stage it falls in", "Runs", "Hours", "Share of it"],
      sortedBy(found.rows, "ms").map(([where, { ms }]) => [where, String(holding.get(where).size), hours(ms), percent(ms, total)])),
    "",
    `Between two sessions the execution driver started: ${hours(driven)} of ${hours(total)} hours.`,
  ].join("\n");
}

function unmatchedTable({ runs }) {
  const keep = LEVERS.filter((l) => l.keepsChecks);
  const length = sum(runs.map((r) => r.length));
  const unmatched = (levers) => byLabel(runs.flatMap((r) => r.path.filter((p) => !levers.some((l) => l.match(p)))));
  const [rows, none] = [unmatched(keep), unmatched(LEVERS)];
  return [
    `No lever that keeps every check matches ${percent(sum([...rows.values()]), length)} of all path time; no lever at all matches ${percent(sum([...none.values()]), length)}.`,
    "",
    table(["Path time no lever that keeps every check matches", "Share of all path time"],
      [...rows].filter(([, ms]) => ms >= length / 1000).sort((a, b) => b[1] - a[1]).map(([key, ms]) => [key.replace(" | ", ", "), percent(ms, length)])),
  ].join("\n");
}

export const TABLES = {
  sample: sampleTable, target: targetTable, cycle: cycleTable, stages: stagesTable, inferred: inferredTable, path: pathRows, picked: pickedTable,
  model: modelTable, requests: requestsTable, ceremony: ceremonyTable, harness: harnessTable, waits: waitsTable, gates: gateRows, tests: testsTable, person: personTable,
  records: recordsTable, levers: leversTable, caught: caughtTable, halving: halvingTable, between: betweenTable, unmatched: unmatchedTable,
};

// A capture file's kind by its name; the first that fits.
const CAPTURE_KINDS = [
  ["before", /-before(-round-\d+)?\.txt$/], ["after", /-after(-round-\d+)?\.txt$/], ["red", /-red(-round-\d+)?\.txt$/],
  ["whole gate at commit", /(?<!early)(?<!base)-gate\.txt$/], ["early whole gate", /-early-gate\.txt$/], ["base whole gate", /^base-gate\.txt$/],
];

// The finished runs a capture file holds. A commit proof that ran its gate again holds two.
const runsIn = (text) => (text.startsWith("# devcycle-cmd: ")
  ? [...text.matchAll(/^# devcycle-duration-ms: (\d+)\n# exit (\d+)$/gm)].map(([, ms, exit]) => ({ ms: Number(ms), exit }))
  : []);

// A commit that used an early proof writes that early run into its own gate file, marked with a footer
// line when the run decided. The unmarked one is a red early run, told by its matching the early file.
function commitRuns(dir, name, text) {
  if (/^# devcycle-proof-early: sha=[0-9a-f]+$/m.test(text)) return [];
  const early = join(dir, name.replace(/-gate\.txt$/, "-early-gate.txt"));
  const copied = existsSync(early) ? runsIn(readFileSync(early, "utf8")) : [];
  return runsIn(text).filter((run) => !copied.some((c) => c.ms === run.ms && c.exit === run.exit));
}

// The seconds the captured command ran, for each finished run in the directory's captures written by `asOf`.
function capturesIn(dir, asOf) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).sort().flatMap((name) => {
    const file = join(dir, name);
    const kind = CAPTURE_KINDS.find(([, re]) => re.test(name))?.[0];
    if (!kind || statSync(file).mtimeMs > asOf) return [];
    const text = readFileSync(file, "utf8");
    const runs = kind === "whole gate at commit" ? commitRuns(dir, name, text) : runsIn(text);
    return runs.map(({ ms }) => ({ kind, seconds: ms / 1000 }));
  });
}

/**
 * How long the captured commands ran, by repo and kind of capture: the target repo's own tests and build, without
 * devcycle's wrapper. Only the files still on disk are read, so it is not the sample's figure.
 * @param {Record<string, string[]>} dirsByRepo evidence directories per anonymous repo name
 */
export function renderCaptures(dirsByRepo, asOf = Infinity) {
  const rows = Object.entries(dirsByRepo).flatMap(([repo, dirs]) => {
    const found = dirs.flatMap((dir) => capturesIn(dir, asOf));
    return CAPTURE_KINDS.map(([kind]) => ({ kind, seconds: found.filter((c) => c.kind === kind).map((c) => c.seconds) }))
      .filter(({ seconds }) => seconds.length)
      .map(({ kind, seconds }) => {
        const { median, p90 } = statOf(seconds);
        return [repo, kind, String(seconds.length), median.toFixed(1), p90.toFixed(1)];
      });
  });
  return [
    "## captures",
    "",
    "Seconds the captured command ran, from the capture files on disk: the target repo's own tests and build, without devcycle's wrapper.",
    "A row counts runs, not files: a file of a proof that ran again holds two, and an early run a commit's gate file repeats counts once, as the early one.",
    "",
    table(["Repo", "Capture", "Runs", "Median s", "p90 s"], rows),
  ].join("\n");
}

/** The named tables of a sample as markdown, each under a heading of its name. */
export function renderReport(sample, names = Object.keys(TABLES)) {
  const unknown = names.find((name) => !Object.hasOwn(TABLES, name));
  if (unknown) throw new Error(`unknown table ${unknown}; known: ${Object.keys(TABLES).join(", ")}`);
  return names.map((name) => `## ${name}\n\n${TABLES[name](sample)}`).join("\n\n");
}
