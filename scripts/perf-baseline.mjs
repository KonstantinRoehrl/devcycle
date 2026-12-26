#!/usr/bin/env node
// devcycle's timing baseline (#650). Subcommands: `mine` reads run records and the transcripts they
// name into a per-stage table of wall-clock, user wait, agent-active time and the three-way overhead
// split (agent work, devcycle machine time, devcycle-driven model time). The definitions are printed
// with every report and are owned by perf-mine.mjs. `bench` times devcycle's own machinery (hooks,
// the hooks module, boundary scripts) as fresh processes and feeds `mine --bench`, which fills the
// per-stage hooks column. `timeline` lays one run, or plain session transcripts, out as lanes with what
// each waited for, follows the critical path through them, replays the run with each class of time
// shortened, and can write the lanes as a trace file. Offline: it spends nothing.
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isMain } from "./is-main.mjs";
import { parseFlags, requireCount, requireValue } from "./cli-flags.mjs";
import { mine, mineRun, readSession, renderMine, runSessions, withHooks } from "./perf-mine.mjs";
import { bench, hooksMs, renderBench } from "./perf-bench.mjs";
import { buildTimeline, loadRun, loadSessions, renderTimeline } from "./perf-timeline.mjs";
import { traceEvents } from "./perf-trace.mjs";
import { LEVERS, criticalPath, namedLevers, pathErrors, pathTable, renderPath, savedBy, whatIf } from "./perf-path.mjs";

const USAGE = "usage: perf-baseline.mjs mine [--runs-dir <dir>] [--config-dir <dir>] [--since <version>] [--until <version>] [--labels <json-file>] [--bench <bench-json-file>] [--raw] [--json] | bench [--runs <n>] [--only <script>] [--json] | timeline (--run <id> | --sessions <file,…>) [--runs-dir <dir>] [--config-dir <dir>] [--levers <id,…>] [--trace <file>] [--json]";
const MINE_FLAGS = { "--runs-dir": "value", "--config-dir": "value", "--since": "value", "--until": "value", "--labels": "value", "--bench": "value", "--raw": "none", "--json": "none" };
const BENCH_FLAGS = { "--runs": "value", "--only": "value", "--json": "none" };
const TIMELINE_FLAGS = { "--run": "value", "--sessions": "value", "--runs-dir": "value", "--config-dir": "value", "--trace": "value", "--levers": "value", "--json": "none" };
const SHARES = [0.25, 0.5, 1];

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const pluginHooksJson = () => readJson(new URL("../hooks/hooks.json", import.meta.url));

// Where the run records are, and the environment their transcripts are found in.
function sources(flags) {
  const runsDir = requireValue(flags, "--runs-dir") ?? process.env.DEVCYCLE_RUNS_DIR ?? join(homedir(), ".claude", "devcycle", "runs");
  const configDir = requireValue(flags, "--config-dir");
  return { runsDir, env: configDir ? { ...process.env, CLAUDE_CONFIG_DIR: configDir } : process.env };
}

function runMine(rest) {
  const { flags } = parseFlags(rest, MINE_FLAGS);
  const { runsDir, env } = sources(flags);
  const labelsFile = requireValue(flags, "--labels");
  const benchFile = requireValue(flags, "--bench");
  let result = mine({
    runsDir,
    env,
    since: requireValue(flags, "--since", "a version"),
    until: requireValue(flags, "--until", "a version"),
    labels: labelsFile ? readJson(labelsFile) : undefined,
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

function runTimeline(rest) {
  const { flags } = parseFlags(rest, TIMELINE_FLAGS);
  const runId = requireValue(flags, "--run", "a run id");
  const files = requireValue(flags, "--sessions", "transcript paths");
  const traceFile = requireValue(flags, "--trace");
  if (Boolean(runId) === Boolean(files)) throw new Error("timeline takes one of --run <id> and --sessions <file,…>");
  const names = requireValue(flags, "--levers", "lever ids")?.split(",");
  const levers = names && namedLevers(names);
  const { runsDir, env } = sources(flags);
  const run = runId ? loadRun({ runId, runsDir, env }) : loadSessions(files.split(","));
  const timeline = buildTimeline(run);
  if (traceFile) writeFileSync(traceFile, JSON.stringify(traceEvents(timeline)));
  // Mined from `mine`'s own reading of the transcripts, so the cross-check is against its figures.
  const sessions = runId ? runSessions(run.rows, env) : files.split(",").map((file) => ({ driven: false, ...readSession(file) }));
  const mined = mineRun({ rows: run.rows, label: "run", sessions });
  const report = {
    path: criticalPath(timeline),
    pathTable: pathTable(timeline, mined),
    whatIf: whatIf(timeline, LEVERS, SHARES),
    joint: levers ? { levers: names, keepsChecks: levers.every((l) => l.keepsChecks), saved: SHARES.map((share) => savedBy(timeline, levers, share)) } : null,
  };
  const { path, ...figures } = report;
  console.log("--json" in flags
    ? JSON.stringify({ ...timeline, criticalPath: path, ...figures }, null, 2)
    : `${renderTimeline(timeline)}\n\n${renderPath({ ...report, mined, shares: SHARES })}`);
  const errors = pathErrors(report.pathTable, mined);
  for (const error of errors) console.error(`perf-baseline: ${error}`);
  return errors.length ? 1 : 0;
}

const COMMANDS = { mine: runMine, bench: runBench, timeline: runTimeline };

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
