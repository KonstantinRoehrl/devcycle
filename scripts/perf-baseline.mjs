#!/usr/bin/env node
// devcycle's timing baseline (#650). Subcommands: `mine` reads run records and the transcripts they
// name into a per-stage table of wall-clock, user wait, agent-active time and the three-way overhead
// split (agent work, devcycle machine time, devcycle-driven model time). The definitions are printed
// with every report and are owned by perf-mine.mjs. `bench` times devcycle's own machinery (hooks,
// the hooks module, boundary scripts) as fresh processes and feeds `mine --bench`, which fills the
// per-stage hooks column. Offline: it spends nothing.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isMain } from "./is-main.mjs";
import { parseFlags, requireCount, requireValue } from "./cli-flags.mjs";
import { mine, renderMine, withHooks } from "./perf-mine.mjs";
import { bench, hooksMs, renderBench } from "./perf-bench.mjs";

const USAGE = "usage: perf-baseline.mjs mine [--runs-dir <dir>] [--config-dir <dir>] [--since <version>] [--until <version>] [--labels <json-file>] [--bench <bench-json-file>] [--raw] [--json] | bench [--runs <n>] [--only <script>] [--json]";
const MINE_FLAGS = { "--runs-dir": "value", "--config-dir": "value", "--since": "value", "--until": "value", "--labels": "value", "--bench": "value", "--raw": "none", "--json": "none" };
const BENCH_FLAGS = { "--runs": "value", "--only": "value", "--json": "none" };

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const pluginHooksJson = () => readJson(new URL("../hooks/hooks.json", import.meta.url));

function runMine(rest) {
  const { flags } = parseFlags(rest, MINE_FLAGS);
  const runsDir = requireValue(flags, "--runs-dir") ?? process.env.DEVCYCLE_RUNS_DIR ?? join(homedir(), ".claude", "devcycle", "runs");
  const configDir = requireValue(flags, "--config-dir");
  const labelsFile = requireValue(flags, "--labels");
  const benchFile = requireValue(flags, "--bench");
  let result = mine({
    runsDir,
    env: configDir ? { ...process.env, CLAUDE_CONFIG_DIR: configDir } : process.env,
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

export async function main(argv) {
  const [command, ...rest] = argv;
  if (command !== "mine" && command !== "bench") {
    console.error(USAGE);
    return 2;
  }
  try {
    await (command === "mine" ? runMine(rest) : runBench(rest));
  } catch (err) {
    console.error(`perf-baseline: ${err.message}\n${USAGE}`);
    return 2;
  }
  return 0;
}

if (isMain(import.meta.url, process.argv[1])) {
  process.exitCode = await main(process.argv.slice(2));
}
