#!/usr/bin/env node
// devcycle's timing baseline (#650). Subcommands: `mine` reads run records and the transcripts they
// name into a per-stage table of wall-clock, user wait, agent-active time and the three-way overhead
// split (agent work, devcycle machine time, devcycle-driven model time). The definitions are printed
// with every report and are owned by perf-mine.mjs. `bench` times devcycle's own machinery (hooks,
// the hooks module, boundary scripts) as fresh processes and feeds `mine --bench`, which fills the
// per-stage hooks column. `timeline` lays one run, or plain session transcripts, out as lanes with what
// each waited for, follows the critical path through them, replays the run with each class of time
// shortened, can write the lanes as a trace file and compare them with a trace export; over a version range it
// gives the same figures across runs. `report` prints the tables of the critical-path audit, over a pinned
// sample of finished runs and over the profiling runs' pass directories, and the durations capture files hold. `overhead` reads a recorded
// tracing-overhead pass again for its time per tool call and per request. `profile` sums a script's sampled
// self time from its CPU profiles. Offline: it spends nothing.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isMain } from "./is-main.mjs";
import { eachRecord } from "../src/core/jsonl.mjs";
import { parseFlags, requireCount, requireValue } from "./cli-flags.mjs";
import { UNKNOWN, mine, mineRun, readSession, renderMine, runSessions, table, withHooks } from "./perf-mine.mjs";
import { overheadFromPass } from "./perf-collect.mjs";
import { bench, hooksMs, renderBench } from "./perf-bench.mjs";
import { buildTimeline, loadRun, loadSessions, renderTimeline } from "./perf-timeline.mjs";
import { TABLES, loadSample, readRuns, renderCaptures, renderReport } from "./perf-report.mjs";
import { PASS_TABLES, loadPasses, renderPasses } from "./perf-passes.mjs";
import { traceEvents } from "./perf-trace.mjs";
import { LEVERS, criticalPath, namedLevers, pathErrors, pathTable, renderPath, savedBy, whatIf } from "./perf-path.mjs";
import { aggregate, bySize, compareSpans, gateStats, personStats, renderRange, renderSpans, selfTimes, sizeOf, unexplainedShare } from "./perf-layers.mjs";

const USAGE = "usage: perf-baseline.mjs mine [--runs-dir <dir>] [--config-dir <dir>] [--since <version>] [--until <version>] [--labels <json-file>] [--bench <bench-json-file>] [--raw] [--json] | bench [--runs <n>] [--only <script>] [--json] | timeline (--run <id> | --sessions <file,…> | --since <version> [--until <version>] [--labels <json-file>]) [--runs-dir <dir>] [--config-dir <dir>] [--levers <id,…>] [--trace <file>] [--spans <jsonl-file>] [--json] | report (--since <version> [--until <version>] [--as-of <time>] [--labels <json-file>] [--runs-dir <dir>] [--config-dir <dir>] | --passes <dir> | --captures <json-file>) [--table <name,…>] | overhead --pass <dir> [--json] | profile --dir <dir> --script <name>";
const MINE_FLAGS = { "--runs-dir": "value", "--config-dir": "value", "--since": "value", "--until": "value", "--labels": "value", "--bench": "value", "--raw": "none", "--json": "none" };
const BENCH_FLAGS = { "--runs": "value", "--only": "value", "--json": "none" };
const TIMELINE_FLAGS = { "--run": "value", "--sessions": "value", "--since": "value", "--until": "value", "--as-of": "value", "--finished": "none", "--labels": "value", "--runs-dir": "value", "--config-dir": "value", "--trace": "value", "--spans": "value", "--levers": "value", "--json": "none" };
const REPORT_FLAGS = { "--since": "value", "--until": "value", "--as-of": "value", "--labels": "value", "--runs-dir": "value", "--config-dir": "value", "--passes": "value", "--captures": "value", "--table": "value" };
const PROFILE_FLAGS = { "--dir": "value", "--script": "value" };
const OVERHEAD_FLAGS = { "--pass": "value", "--json": "none" };
const SHARES = [0.25, 0.5, 1];

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const pluginHooksJson = () => readJson(new URL("../hooks/hooks.json", import.meta.url));

// The instant given with --as-of, in epoch ms.
function asOfOf(flags) {
  const given = requireValue(flags, "--as-of", "a date and time");
  if (given === undefined) return undefined;
  const at = Date.parse(given);
  if (Number.isNaN(at)) throw new Error(`--as-of takes a date and time, not ${given}`);
  return at;
}

const labelsOf = (flags) => {
  const file = requireValue(flags, "--labels");
  return file ? readJson(file) : undefined;
};

// Where the run records are, and the environment their transcripts are found in.
function sources(flags) {
  const runsDir = requireValue(flags, "--runs-dir") ?? process.env.DEVCYCLE_RUNS_DIR ?? join(homedir(), ".claude", "devcycle", "runs");
  const configDir = requireValue(flags, "--config-dir");
  return { runsDir, env: configDir ? { ...process.env, CLAUDE_CONFIG_DIR: configDir } : process.env };
}

function runMine(rest) {
  const { flags } = parseFlags(rest, MINE_FLAGS);
  const { runsDir, env } = sources(flags);
  const benchFile = requireValue(flags, "--bench");
  let result = mine({
    runsDir,
    env,
    since: requireValue(flags, "--since", "a version"),
    until: requireValue(flags, "--until", "a version"),
    labels: labelsOf(flags),
    raw: "--raw" in flags,
  });
  if (benchFile) {
    const measured = readJson(benchFile);
    const hooksJson = pluginHooksJson();
    result = withHooks(result, (stage) => hooksMs(stage.toolCalls, { stops: stage.stops, subagents: stage.subagents }, measured, hooksJson));
  }
  console.log("--json" in flags ? JSON.stringify(result, null, 2) : renderMine(result));
}

async function runBench(rest) {
  const { flags } = parseFlags(rest, BENCH_FLAGS);
  const result = await bench({ runs: requireCount(flags, "--runs"), only: requireValue(flags, "--only", "a hook script name") ?? null, hooksJson: pluginHooksJson() });
  console.log("--json" in flags ? JSON.stringify(result, null, 2) : renderBench(result));
}

function readSpans(file) {
  if (!existsSync(file)) throw new Error(`no spans file ${file}`);
  const spans = [];
  eachRecord(file, (span) => { spans.push(span); });
  return spans;
}

const jointOf = (timeline, levers) => ({ keepsChecks: levers.every((l) => l.keepsChecks), saved: SHARES.map((share) => savedBy(timeline, levers, share)) });

const pathMs = (timeline, match) => criticalPath(timeline).filter(match).reduce((n, p) => n + p.end - p.start, 0);

// One run of a range, reduced to its figures so that only one timeline is held at a time.
function entryOf(run, { rows }, timeline, { names, levers }) {
  const table = pathTable(timeline, run);
  const active = Object.values(table.stages).map((s) => s.agentActiveMs);
  return {
    runId: run.runId,
    label: run.repo,
    pluginVersion: run.pluginVersion,
    size: sizeOf(rows),
    table,
    agentActiveMs: active.includes(null) ? null : active.reduce((a, b) => a + b, 0),
    unexplainedMs: pathMs(timeline, (p) => p.layer === "unexplained"),
    inferredMs: pathMs(timeline, (p) => p.found === "inferred"),
    levers: [...whatIf(timeline, LEVERS, SHARES), ...(levers ? [{ id: `joint replay of ${names.join(", ")}`, ...jointOf(timeline, levers) }] : [])],
    person: personStats(timeline, rows),
    gates: gateStats(timeline),
    unknown: timeline.unknown,
  };
}

const rangeOf = (flags) => ({
  ...sources(flags), labels: labelsOf(flags), asOf: asOfOf(flags),
  since: requireValue(flags, "--since", "a version"), until: requireValue(flags, "--until", "a version"),
});

function runRange(flags, chosen) {
  const errors = [];
  // `mine` picks the runs, names their repos and gives the figures each path table is checked against.
  const { env, since, until, excluded, found: entries } = readRuns({ ...rangeOf(flags), finished: "--finished" in flags }, (run, rows, timeline) => {
    const entry = entryOf(run, { rows }, timeline, chosen);
    errors.push(...pathErrors(entry.table, run).map((error) => `run ${run.runId}: ${error}`));
    return entry;
  });
  const report = { env, since, until, entries, excluded, shares: SHARES };
  console.log("--json" in flags
    ? JSON.stringify({
      env: report.env, since: report.since, until: report.until, excluded, runs: entries, unexplainedShare: unexplainedShare(entries),
      aggregate: aggregate(entries), bySize: bySize(entries).map(({ group, aggregate: figures }) => ({ group, aggregate: figures })),
    }, null, 2)
    : renderRange(report));
  for (const error of errors) console.error(`perf-baseline: ${error}`);
  return errors.length ? 1 : 0;
}

function runTimeline(rest) {
  const { flags } = parseFlags(rest, TIMELINE_FLAGS);
  const runId = requireValue(flags, "--run", "a run id");
  const files = requireValue(flags, "--sessions", "transcript paths");
  const range = "--since" in flags || "--until" in flags;
  const traceFile = requireValue(flags, "--trace");
  const spansFile = requireValue(flags, "--spans");
  if ([runId, files, range].filter(Boolean).length !== 1) throw new Error("timeline takes one of --run <id>, --sessions <file,…> and --since <version>");
  if (range && (traceFile || spansFile)) throw new Error(`${traceFile ? "--trace" : "--spans"} takes one run: give --run or --sessions`);
  if (!range && "--labels" in flags) throw new Error("--labels names the repos of a version range: give --since");
  if (!range && ("--as-of" in flags || "--finished" in flags)) throw new Error("--as-of and --finished pin a version range: give --since");
  const names = requireValue(flags, "--levers", "lever ids")?.split(",");
  const levers = names && namedLevers(names);
  if (range) return runRange(flags, { names, levers });
  const { runsDir, env } = sources(flags);
  const spans = spansFile && readSpans(spansFile);
  const run = runId ? loadRun({ runId, runsDir, env }) : loadSessions(files.split(","));
  const timeline = buildTimeline(run, { spans: spans || [] });
  if (traceFile) writeFileSync(traceFile, JSON.stringify(traceEvents(timeline)));
  // Mined from `mine`'s own reading of the transcripts, so the cross-check is against its figures.
  const sessions = runId ? runSessions(run.rows, env) : files.split(",").map((file) => ({ driven: false, ...readSession(file) }));
  const mined = mineRun({ rows: run.rows, label: "run", sessions });
  const report = {
    path: criticalPath(timeline),
    pathTable: pathTable(timeline, mined),
    whatIf: whatIf(timeline, LEVERS, SHARES),
    joint: levers ? { levers: names, ...jointOf(timeline, levers) } : null,
  };
  const { path, ...figures } = report;
  const compared = spans ? compareSpans(spans, timeline) : null;
  console.log("--json" in flags
    ? JSON.stringify({ ...timeline, criticalPath: path, ...figures, ...(compared && { spans: compared }) }, null, 2)
    : [renderTimeline(timeline), renderPath({ ...report, mined, shares: SHARES }), ...(compared ? [renderSpans(compared)] : [])].join("\n\n"));
  const errors = pathErrors(report.pathTable, mined);
  for (const error of errors) console.error(`perf-baseline: ${error}`);
  return errors.length ? 1 : 0;
}

// The tables of the critical-path audit: of a pinned sample with --since, of the profiling runs with --passes, and
// of the capture files under the directories --captures names, up to --as-of.
function runReport(rest) {
  const { flags } = parseFlags(rest, REPORT_FLAGS);
  const passDir = requireValue(flags, "--passes", "a directory");
  const captures = requireValue(flags, "--captures", "a JSON file of evidence directories per repo");
  const ranged = "--since" in flags;
  if (!ranged && !passDir && !captures) throw new Error("report takes --since <version>, --passes <dir> or --captures <json-file>");
  const names = requireValue(flags, "--table", "table names")?.split(",");
  const unknown = names?.find((name) => !(ranged && Object.hasOwn(TABLES, name)) && !(passDir && Object.hasOwn(PASS_TABLES, name)));
  if (unknown) throw new Error(`no table ${unknown} in this reading; --since gives ${Object.keys(TABLES).join(", ")}; --passes gives ${Object.keys(PASS_TABLES).join(", ")}`);
  const of = (tables) => names?.filter((name) => Object.hasOwn(tables, name));
  const out = [];
  let errors = [];
  if (ranged && of(TABLES)?.length !== 0) {
    const sample = loadSample(rangeOf(flags));
    errors = sample.errors;
    out.push(renderReport(sample, of(TABLES)));
  }
  if (passDir && of(PASS_TABLES)?.length !== 0) out.push(renderPasses(loadPasses(passDir), of(PASS_TABLES)));
  if (captures) out.push(renderCaptures(readJson(captures), asOfOf(flags)));
  console.log(out.join("\n\n"));
  for (const error of errors) console.error(`perf-baseline: ${error}`);
  return errors.length ? 1 : 0;
}

// The sampled self time of the longest profile under --dir that ran the named script itself.
function runProfile(rest) {
  const { flags } = parseFlags(rest, PROFILE_FLAGS);
  const dir = requireValue(flags, "--dir", "a directory of .cpuprofile files");
  const script = requireValue(flags, "--script", "a script name");
  if (!dir || !script) throw new Error("profile takes --dir <dir> and --script <name>");
  const ran = (profile, name) => profile.nodes.some((n) => n.callFrame.url.endsWith(`/scripts/${name}`));
  const own = readdirSync(dir).filter((file) => file.endsWith(".cpuprofile")).map((file) => readJson(join(dir, file)))
    .filter((profile) => ran(profile, `${script}.mjs`) && !ran(profile, "perf-bench.mjs"))
    .sort((a, b) => b.endTime - b.startTime - (a.endTime - a.startTime))[0];
  if (!own) throw new Error(`no profile of ${script} under ${dir}`);
  const percent = (share) => `${Math.round(100 * share)} %`;
  console.log(`${script}: ${((own.endTime - own.startTime) / 1000).toFixed(0)} ms profiled.\n\n${table(["Function", "Self time, ms", "Share"],
    selfTimes(own).slice(0, 8).map((f) => [f.name.replaceAll("|", "\\|"), f.ms.toFixed(0), percent(f.share)]))}`);
}

// The overhead a recorded `cycle-bench.mjs overhead` pass measured, per tool call and per request.
function runOverhead(rest) {
  const { flags } = parseFlags(rest, OVERHEAD_FLAGS);
  const passDir = requireValue(flags, "--pass", "a pass directory");
  if (!passDir) throw new Error("overhead takes --pass <directory>");
  const figures = overheadFromPass(passDir);
  const ms = (value) => (value === null ? UNKNOWN : value.toFixed(1));
  console.log("--json" in flags
    ? JSON.stringify(figures, null, 2)
    : table(["Extra ms per tool call", "Extra ms per request", "Pairs measured"], [[ms(figures.perCallMs), ms(figures.perRequestMs), String(figures.pairs)]]));
}

const COMMANDS = { mine: runMine, bench: runBench, timeline: runTimeline, report: runReport, overhead: runOverhead, profile: runProfile };

export async function main(argv) {
  const [command, ...rest] = argv;
  if (!Object.hasOwn(COMMANDS, command)) {
    console.error(USAGE);
    return 2;
  }
  try {
    return (await COMMANDS[command](rest)) ?? 0;
  } catch (err) {
    console.error(`perf-baseline: ${err.message}\n${USAGE}`);
    return 2;
  }
}

if (isMain(import.meta.url, process.argv[1])) {
  process.exitCode = await main(process.argv.slice(2));
}
