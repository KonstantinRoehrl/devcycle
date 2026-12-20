#!/usr/bin/env node
// devcycle's timing baseline (#650). Subcommand: `mine` reads run records and the transcripts they
// name into a per-stage table of wall-clock, user wait, agent-active time and the three-way overhead
// split (agent work, devcycle machine time, devcycle-driven model time). The definitions are printed
// with every report and are owned by perf-mine.mjs. Offline: it spends nothing.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isMain } from "./is-main.mjs";
import { parseFlags, requireValue } from "./cli-flags.mjs";
import { mine, renderMine } from "./perf-mine.mjs";

const USAGE = "usage: perf-baseline.mjs mine [--runs-dir <dir>] [--config-dir <dir>] [--since <version>] [--labels <json-file>] [--raw] [--json]";
const MINE_FLAGS = { "--runs-dir": "value", "--config-dir": "value", "--since": "value", "--labels": "value", "--raw": "none", "--json": "none" };

export function main(argv) {
  const [command, ...rest] = argv;
  if (command !== "mine") {
    console.error(USAGE);
    return 2;
  }
  let result;
  try {
    const { flags } = parseFlags(rest, MINE_FLAGS);
    const runsDir = requireValue(flags, "--runs-dir") ?? process.env.DEVCYCLE_RUNS_DIR ?? join(homedir(), ".claude", "devcycle", "runs");
    const configDir = requireValue(flags, "--config-dir");
    const labelsFile = requireValue(flags, "--labels");
    result = mine({
      runsDir,
      env: configDir ? { ...process.env, CLAUDE_CONFIG_DIR: configDir } : process.env,
      since: requireValue(flags, "--since", "a version"),
      labels: labelsFile ? JSON.parse(readFileSync(labelsFile, "utf8")) : undefined,
      raw: "--raw" in flags,
    });
    console.log("--json" in flags ? JSON.stringify(result, null, 2) : renderMine(result));
  } catch (err) {
    console.error(`perf-baseline: ${err.message}\n${USAGE}`);
    return 2;
  }
  return 0;
}

if (isMain(import.meta.url, process.argv[1])) process.exit(main(process.argv.slice(2)));
