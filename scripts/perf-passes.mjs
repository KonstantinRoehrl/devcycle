// The tables of the paid profiling runs (#789), which `perf-baseline.mjs report --passes <dir>` prints. Each
// run is read from its own pass directory, as `cycle-bench.mjs` wrote it: outcome.json, the run record, the
// copied transcripts, the trace spans and the diff. A directory with no outcome.json is still running.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { eachRecord } from "../src/core/jsonl.mjs";
import { hashSession } from "./run-record.mjs";
import { UNKNOWN, mineRun, readSession, table } from "./perf-mine.mjs";
import { buildTimeline, loadSessions, loadTranscript } from "./perf-timeline.mjs";
import { criticalPath, minutes, namedLevers, pathTable, replay, savedBy } from "./perf-path.mjs";
import { compareSpans } from "./perf-layers.mjs";
import { overheadOf } from "./perf-collect.mjs";
import { ACTIVE_STAGES } from "../src/core/pure/stages.mjs";

// A hook that runs longer than this is listed.
const LONG_HOOK_MS = 60_000;
// The kinds of wait a path can hold, by layer and label.
const WAIT_KINDS = [["answer", "person"], ["prompt", "person"], ["between sessions", "person"], ["API retries", "wait"], ["usage limit", "wait"], ["computer asleep", "wait"], ["unknown wait", "wait"], ["permission wait", "harness"]];

const sum = (values) => values.reduce((a, b) => a + b, 0);
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const entries = (dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)) : []);
const jsonlFiles = (dir) => entries(dir).filter((e) => e.isDirectory())
  .flatMap((e) => entries(join(dir, e.name)).filter((f) => f.isFile() && f.name.endsWith(".jsonl")).map((f) => join(dir, e.name, f.name)));
const records = (file) => {
  const rows = [];
  eachRecord(file, (row) => { rows.push(row); });
  return rows;
};

// Lines a patch adds or removes, and the files it touches.
function patchSize(file) {
  if (!existsSync(file)) return { lines: null, files: null };
  let [lines, files, inHunk] = [0, 0, false];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.startsWith("diff --git ")) [files, inHunk] = [files + 1, false];
    else if (line.startsWith("@@")) inHunk = true;
    else if (inHunk && (line[0] === "+" || line[0] === "-")) lines += 1;
  }
  return { lines, files };
}

// The run record of the pass and the copied transcripts of its sessions; a run without devcycle left only those.
function loadCopied(dir) {
  const files = jsonlFiles(join(dir, "corpus"));
  const rows = jsonlFiles(join(dir, "runs")).map(records).find((found) => found.some((r) => r.kind === "run"));
  if (!rows) return { run: loadSessions(files), mined: files.map((file) => ({ driven: false, ...readSession(file) })) };
  const byHash = new Map(files.map((file) => [hashSession(basename(file, ".jsonl")), file]));
  const driven = new Map(rows.filter((r) => r.kind === "session" && r.sessionHash).map((r) => [r.sessionHash, r.driven === true]));
  const sessions = (load) => [...driven].map(([sessionHash, wasDriven]) => ({
    sessionHash, driven: wasDriven,
    ...(byHash.has(sessionHash) ? readSession(byHash.get(sessionHash), load) : { records: null, subagents: [] }),
  }));
  return { run: { rows, sessions: sessions(loadTranscript) }, mined: sessions() };
}

function loadPass(dir, outcome) {
  const { run, mined: sessions } = loadCopied(dir);
  const spansFile = join(dir, "spans.jsonl");
  const spans = existsSync(spansFile) ? records(spansFile) : [];
  const timeline = buildTimeline(run, { spans });
  const mined = mineRun({ rows: run.rows, label: outcome.id, sessions });
  const stages = pathTable(timeline, mined).stages;
  return {
    id: outcome.id, outcome, timeline, spans, stages, path: criticalPath(timeline), patch: patchSize(join(dir, "diff.patch")),
    length: timeline.end - timeline.start, activeMs: sum(Object.values(stages).map((s) => s.agentActiveMs)),
    ticket: outcome.ticket.replace(/\.md$/, ""), ran: outcome.outcome === "done",
  };
}

/**
 * Every `profile-<id>/<id>` run under `dir`, oldest first, with the overhead check and the prediction beside it.
 * A run dropped at the spending cap left only its outcome, so it is named and nothing is read for it.
 */
export function loadPasses(dir) {
  const passes = [];
  const pending = [];
  const dropped = [];
  for (const entry of entries(dir).filter((e) => e.name.startsWith("profile-"))) {
    const id = entry.name.slice("profile-".length);
    const pass = join(dir, entry.name, id);
    const file = join(pass, "outcome.json");
    const outcome = existsSync(file) ? readJson(file) : null;
    if (!outcome) pending.push(id);
    else if (outcome.outcome === "dropped") dropped.push(id);
    else passes.push(loadPass(pass, outcome));
  }
  passes.sort((a, b) => a.outcome.startedAt.localeCompare(b.outcome.startedAt));
  const optional = (file) => (existsSync(file) ? readJson(file) : null);
  return { passes, pending, dropped, overhead: optional(join(dir, "overhead-1", "overhead.json")), predictions: optional(join(dir, "..", "predictions.json")) };
}

const usd = (value) => value.toFixed(2);
const dollars = (value) => (value === undefined || value === null ? UNKNOWN : usd(value));
const load = (values) => (values?.length ? values[0].toFixed(1) : UNKNOWN);
const known = (value) => (value === null || value === undefined ? UNKNOWN : String(value));
const range = (values, show) => {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return show(sorted[0]);
  const spread = `${show(sorted[0])} to ${show(sorted.at(-1))}`;
  return sorted.length < 3 ? spread : `${spread}, median ${show(sorted[sorted.length >> 1])}`;
};
const listed = (values) => [...new Set(values)].join(", ");

function runsTable({ passes, pending, dropped = [] }) {
  return [
    `Claude Code ${listed(passes.map((p) => p.outcome.claudeCodeVersion))}; devcycle ${listed(passes.map((p) => p.outcome.pluginVersion))}; the runner's model ${listed(passes.map((p) => p.outcome.model))}. Elapsed and agent-active are critical-path minutes; dollars are Claude Code's own estimate; load is the 1-minute load average at the start and the end.`,
    "",
    table(["Run", "Ticket", "Path asked", "Outcome", "Elapsed", "Agent-active", "Dollars", "Load", "Changed lines / files"],
      passes.map((p) => [p.id, p.ticket, p.outcome.path, p.outcome.outcome, minutes(p.length), minutes(p.activeMs), usd(p.outcome.usd),
        `${load(p.outcome.loadBefore)} / ${load(p.outcome.loadAfter)}`, `${known(p.patch.lines)} / ${known(p.patch.files)}`])),
    ...(pending.length ? ["", `Still running, so in no table: ${pending.join(", ")}.`] : []),
    ...(dropped.length ? ["", `Dropped at the spending cap, so in no table: ${dropped.join(", ")}.`] : []),
  ].join("\n");
}

function waitsTable({ passes }) {
  return table(["Run", ...WAIT_KINDS.map(([label]) => `${label}, path minutes`)], passes.map((p) =>
    [p.id, ...WAIT_KINDS.map(([label, layer]) => minutes(sum(p.path.filter((g) => g.layer === layer && g.label === label).map((g) => g.end - g.start))))]));
}

function spreadTable({ passes }) {
  const groups = new Map();
  for (const p of passes.filter((p) => p.ran)) {
    const key = `${p.outcome.path}, #${/\d+/.exec(p.ticket)?.[0] ?? p.ticket}`;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  return table(["Path and ticket", "Finished runs", "Elapsed, minutes", "Agent-active, minutes", "Dollars"], [...groups].map(([key, list]) =>
    [key, String(list.length), range(list.map((p) => p.length), minutes), range(list.map((p) => p.activeMs), minutes), range(list.map((p) => p.outcome.usd), usd)]));
}

function stageTable({ passes }) {
  const listed = passes.filter((p) => p.ran && p.outcome.path !== "plain");
  const stages = ACTIVE_STAGES.filter((stage) => listed.some((p) => p.stages[stage]));
  return table(["Run", ...stages.map((stage) => `${stage}, agent-active minutes`)],
    listed.map((p) => [p.id, ...stages.map((stage) => (p.stages[stage] ? minutes(p.stages[stage].agentActiveMs) : "-"))]));
}

function costTable({ passes, overhead }) {
  const runs = sum(passes.map((p) => p.outcome.usd));
  const check = overhead?.usd ?? 0;
  const pairs = (overhead?.measured ?? []).map((pair) => overheadOf([pair]).perCallMs).filter((ms) => ms !== null);
  return [
    `Paid: $${usd(runs + check)} = $${usd(runs)} on ${passes.length} runs and $${usd(check)} on the overhead check.`,
    ...(pairs.length ? [`Tracing on took a median ${overheadOf(overhead.measured).perCallMs.toFixed(1)} ms per tool call longer than off, over ${pairs.length} pairs that ran from ${Math.min(...pairs).toFixed(1)} to ${Math.max(...pairs).toFixed(1)} ms.`] : []),
    "",
    table(["Run", "Outcome", "Dollars", "Figure from", "Sum of the legs", "Driver", "Sessions", "with a cost record"], passes.map((p) =>
      [p.id, p.outcome.outcome, usd(p.outcome.usd), known(p.outcome.usdSource), dollars(p.outcome.legsUsd), dollars(p.outcome.driverUsd), known(p.outcome.sessions), known(p.outcome.sessionsWithCostState)])),
  ].join("\n");
}

function tracesTable({ passes }) {
  const seconds = (ms) => (ms === null ? UNKNOWN : String(Math.round(ms / 1000)));
  return [
    "A span joins its request by response id or request id, and a permission wait its tool call by id. Times are summed over threads, except the permission wait on the path.",
    "",
    table(["Run", "Requests in the transcripts", "Requests compared", "Median first byte, trace less transcript, ms", "Permission wait, summed s", "Permission wait on the path, s", "Hook time in the trace, s",
      "Hook time in the transcripts, s", "Sessions traced", "Driver traced", "Span write error"], passes.map((p) => {
      const compared = compareSpans(p.spans, p.timeline);
      const ofLayer = (pieces, match) => sum(pieces.filter(match).map((g) => g.end - g.start));
      const transcriptHooks = ofLayer(p.timeline.lanes.flatMap((l) => l.segments), (g) => g.layer === "hooks");
      return [p.id, String(sum(p.timeline.lanes.map((l) => l.replies.length))), String(compared.firstByte.n), known(compared.firstByte.medianDiffMs), seconds(compared.permissionMs),
        seconds(ofLayer(p.path, (g) => g.label === "permission wait")), seconds(compared.hookMs), seconds(transcriptHooks),
        known(p.outcome.legTraced), p.outcome.driverTraced === null ? "no driver" : known(p.outcome.driverTraced), p.outcome.spanWriteError ?? "none"];
    })),
  ].join("\n");
}

function modelsTable({ passes }) {
  const tallied = (values) => {
    const found = new Map();
    for (const value of values) found.set(value, (found.get(value) ?? 0) + 1);
    return [...found].sort((a, b) => b[1] - a[1]).map(([value, n]) => `${value} ${n}`).join(", ") || "-";
  };
  return table(["Run", "Tool calls", "Requests of its sessions, by model", "Requests of its subagents, by model", "Requests by effort"], passes.map((p) => {
    const of = (match) => p.timeline.lanes.filter(match).flatMap((l) => l.replies);
    const agent = (l) => l.kind === "agent";
    return [p.id, String(sum(p.timeline.lanes.map((l) => l.calls.length))), tallied(of((l) => !agent(l)).map((r) => r.model ?? UNKNOWN)), tallied(of(agent).map((r) => r.model ?? UNKNOWN)), tallied(of(() => true).map((r) => r.effort ?? UNKNOWN))];
  }));
}

// A finished run without devcycle on the same ticket.
const plainOf = (passes, pass) => passes.find((p) => p.ran && p.outcome.path === "plain" && p.ticket === pass.ticket);
const testHead = ["Run", "Elapsed", "Predicted saving", "Predicted without devcycle", "Measured without devcycle", "Measured saving", "Saving over-predicted by"];
function testRow(id, { length, predicted, without, measured }) {
  const actual = length - measured;
  const over = predicted - actual;
  return [id, minutes(length), minutes(predicted), minutes(without), minutes(measured), minutes(actual), `${minutes(over)} (${actual ? Math.round((100 * over) / actual) : UNKNOWN} % of measured)`];
}
const devcycle = () => namedLevers(["devcycle"]);
const predictedRuns = ({ passes }) => passes.filter((p) => p.ran && p.outcome.path !== "plain" && plainOf(passes, p));

function predictionTable(read) {
  const { passes, predictions } = read;
  const written = (predictions?.runs ?? []).flatMap((run) => {
    const pass = passes.find((p) => p.id === run.run);
    const plain = pass && plainOf(passes, pass);
    const ms = (min) => min * 60_000;
    return plain ? [testRow(run.run, { length: ms(run.elapsedMin), predicted: ms(run.savedMin.at(-1)), without: ms(run.predictedPlainMin), measured: plain.length })] : [];
  });
  return [
    `Written before the runs without devcycle (${predictions?.writtenAt ?? UNKNOWN}), with the \`devcycle\` change as it was then:`,
    "",
    table(testHead, written),
    "",
    "The same replay with the `devcycle` change as it is now, computed after the measured times were known, so not a test:",
    "",
    table(testHead, predictedRuns(read).map((p) => {
      const predicted = savedBy(p.timeline, devcycle(), 1);
      return testRow(p.id, { length: p.length, predicted, without: p.length - predicted, measured: plainOf(passes, p).length });
    })),
  ].join("\n");
}

// The prediction test's runs again, each without its longest wait or command.
function delaysTable(read) {
  const tested = predictedRuns(read).filter((p) => read.predictions?.runs.some((r) => r.run === p.id));
  const rows = tested.map((p) => {
    const top = p.path.reduce((a, b) => (b.end - b.start > a.end - a.start ? b : a));
    const delay = (g) => g.layer === top.layer && g.label === top.label && g.start === top.start && g.end >= top.end;
    const without = replay(p.timeline, (g) => (delay(g) ? 0 : 1));
    const [change] = devcycle();
    const left = replay(p.timeline, (g) => (delay(g) || change.match(g) ? 0 : 1));
    const measured = plainOf(read.passes, p).length;
    const actual = without - measured;
    return [p.id, `${top.layer}, ${top.label}`, minutes(top.end - top.start), minutes(without), minutes(without - left), minutes(actual),
      actual ? `${Math.round((100 * (measured - left)) / actual)} %` : UNKNOWN];
  });
  const hooks = read.passes.flatMap((p) => p.timeline.lanes.flatMap((l) => l.segments).filter((g) => g.layer === "hooks" && g.end - g.start > LONG_HOOK_MS)
    .map((g) => [p.id, g.label, minutes(g.end - g.start), minutes(sum(p.path.filter((x) => x.layer === "hooks" && x.label === g.label).map((x) => x.end - x.start)))]));
  return [
    "The runs the prediction was written for, each with its longest single path piece removed, computed afterwards with the `devcycle` change as it is now.",
    "",
    table(["Run", "Longest single path piece", "Its minutes", "Elapsed without it", "Predicted saving without it", "Measured saving without it", "Saving over-predicted by (negative: under)"], rows),
    "",
    "Hooks that ran for over a minute:",
    "",
    table(["Run", "Hook event", "Minutes", "Path minutes in that event"], hooks),
  ].join("\n");
}

export const PASS_TABLES = {
  runs: runsTable, "pass-waits": waitsTable, spread: spreadTable, "stage-spread": stageTable, cost: costTable, models: modelsTable, traces: tracesTable, prediction: predictionTable, delays: delaysTable,
};

/** The named tables of the profiling runs as markdown, each under a heading of its name. */
export function renderPasses(read, names = Object.keys(PASS_TABLES)) {
  const unknown = names.find((name) => !Object.hasOwn(PASS_TABLES, name));
  if (unknown) throw new Error(`unknown table ${unknown}; known: ${Object.keys(PASS_TABLES).join(", ")}`);
  return names.map((name) => `## ${name}\n\n${PASS_TABLES[name](read)}`).join("\n\n");
}
