#!/usr/bin/env node
// Where devcycle's own tests and CI spend their time.
//
//   node scripts/test-times.mjs suite [--files <glob>] [--json]   runs the tests and times them per file
//   node scripts/test-times.mjs ci [--runs <n>] [--json]          per-job medians over recent CI runs (needs gh)

import { spawnSync } from "node:child_process";
import { availableParallelism } from "node:os";
import { relative } from "node:path";
import { run } from "node:test";
import platform from "../workflows/lib/platform.js";
import { parseShardName } from "./ci-changes.mjs";
import { parseFlags, requireCount, requireValue } from "./cli-flags.mjs";
import { median } from "./doctor.mjs";
import { isMain } from "./is-main.mjs";

const DEFAULT_FILES = "tests/unit/*.test.mjs";
const DEFAULT_RUNS = 20;
const SLOWEST_SHOWN = 20;
const WORKFLOW = "validate.yml";
const GH_TIMEOUT_MS = 60_000;
const GH_MAX_BUFFER = 16 * 1024 * 1024;
// A cancelled job was cut off, so its time is not how long the job takes.
const NOT_TIMED = new Set(["skipped", "cancelled"]);

/** Time of the top-level tests of each file, from `node:test` events; slowest file first. */
export function sumByFile(events) {
  const files = new Map();
  for (const { type, data } of events) {
    // A suite's duration is left out: it spans tests that may also run side by side.
    if ((type !== "test:pass" && type !== "test:fail") || data.nesting !== 0 || data.details.type === "suite") continue;
    const entry = files.get(data.file) ?? { file: data.file, ms: 0, tests: 0 };
    entry.ms += data.details.duration_ms;
    entry.tests += 1;
    files.set(data.file, entry);
  }
  return [...files.values()].sort((a, b) => b.ms - a.ms);
}

// GitHub writes year 1 for a time it never set.
const timeOf = (text) => {
  const ms = Date.parse(text ?? "");
  return ms > 0 ? ms : null;
};
const between = (from, to) => (from === null || to === null ? null : to - from);
const medianKnown = (values) => {
  const known = values.filter((v) => v !== null);
  return known.length ? median(known) : null;
};
// A Windows shard's name ends in the tree it ran on, which differs from run to run.
const jobName = (name) => {
  const shard = parseShardName(name);
  return shard ? `Windows unit tests (${shard.tier}, ${shard.index}/${shard.total})` : name;
};

/** Median wait (run created to job start) and run time per job name, longest run time first. */
export function ciTimes(runs) {
  const jobs = new Map();
  for (const { createdAt, jobs: ran } of runs) {
    for (const { name, startedAt, completedAt, conclusion } of ran) {
      if (NOT_TIMED.has(conclusion)) continue;
      const job = jobName(name);
      const times = jobs.get(job) ?? { wait: [], run: [] };
      times.wait.push(between(timeOf(createdAt), timeOf(startedAt)));
      times.run.push(between(timeOf(startedAt), timeOf(completedAt)));
      jobs.set(job, times);
    }
  }
  return [...jobs]
    .map(([job, times]) => ({ job, waitMs: medianKnown(times.wait), runMs: medianKnown(times.run), n: times.run.length }))
    .sort((a, b) => (b.runMs ?? -1) - (a.runMs ?? -1));
}

const seconds = (ms) => (ms === null ? "unknown" : (ms / 1000).toFixed(1));

async function timeSuite(glob) {
  const events = [];
  let failed = 0;
  const started = performance.now();
  // `concurrency: true` runs as many files side by side as `node --test` does.
  for await (const event of run({ globPatterns: [glob], concurrency: true })) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    events.push(event);
    if (event.type === "test:fail" && !event.data.todo) failed += 1;
  }
  const wallMs = performance.now() - started;
  const files = sumByFile(events).map((f) => ({ ...f, file: relative(process.cwd(), f.file) }));
  const cores = availableParallelism();
  const summedMs = files.length ? files.reduce((sum, f) => sum + f.ms, 0) : null;
  const busyShare = summedMs === null ? null : summedMs / (wallMs * cores);
  return { wallMs, summedMs, cores, busyShare, failed, files };
}

function suiteText({ wallMs, summedMs, cores, busyShare, failed, files }) {
  return [
    `Wall time: ${seconds(wallMs)} s on ${cores} cores`,
    `Summed test time: ${seconds(summedMs)} s`,
    `Busy share: ${busyShare === null ? "unknown" : `${Math.round(busyShare * 100)}%`} (summed test time / (wall time x cores))`,
    `Failed tests: ${failed}`,
    "",
    `The ${SLOWEST_SHOWN} slowest files. Only top-level tests are counted: not a file's start-up, and not tests inside a describe block.`,
    "",
    "| File | Summed test time (s) | Tests |",
    "| --- | --- | --- |",
    ...files.slice(0, SLOWEST_SHOWN).map((f) => `| ${f.file} | ${seconds(f.ms)} | ${f.tests} |`),
  ].join("\n");
}

class GhError extends Error {}

function gh(args) {
  const spec = platform.spawnSpec("gh", args);
  const r = spawnSync(spec.file, spec.args, { encoding: "utf8", timeout: GH_TIMEOUT_MS, maxBuffer: GH_MAX_BUFFER, ...spec.options, windowsHide: true });
  if (r.error?.code === "ENOENT") throw new GhError("gh, the GitHub CLI, is not installed or not on PATH");
  if (r.error || r.status !== 0) throw new GhError(`gh ${args.slice(0, 2).join(" ")} failed: ${r.error?.message ?? r.stderr.trim()}`);
  return JSON.parse(r.stdout);
}

function recentRuns(limit) {
  return gh(["run", "list", "--workflow", WORKFLOW, "--status", "completed", "--limit", String(limit), "--json", "databaseId"])
    .map(({ databaseId }) => gh(["run", "view", String(databaseId), "--json", "createdAt,jobs"]));
}

function ciText({ runs, jobs }) {
  return [
    `CI job times of ${WORKFLOW}, medians over the newest ${runs} finished runs. The wait includes waiting for earlier jobs of the same run.`,
    "",
    "| Job | run created to job start (s) | Run time (s) | Job runs |",
    "| --- | --- | --- | --- |",
    ...jobs.map((j) => `| ${j.job} | ${seconds(j.waitMs)} | ${seconds(j.runMs)} | ${j.n} |`),
  ].join("\n");
}

const SUBCOMMANDS = {
  async suite(argv) {
    const { flags } = parseFlags(argv, { "--files": "value", "--json": "none" });
    const result = await timeSuite(requireValue(flags, "--files", "a glob") ?? DEFAULT_FILES);
    console.log(flags["--json"] ? JSON.stringify(result, null, 2) : suiteText(result));
    return result.failed > 0 ? 1 : 0;
  },
  ci(argv) {
    const { flags } = parseFlags(argv, { "--runs": "value", "--json": "none" });
    const runs = recentRuns(requireCount(flags, "--runs") ?? DEFAULT_RUNS);
    const result = { runs: runs.length, jobs: ciTimes(runs) };
    console.log(flags["--json"] ? JSON.stringify(result, null, 2) : ciText(result));
    return 0;
  },
};

const USAGE = "usage: test-times.mjs suite [--files <glob>] [--json] | ci [--runs <n>] [--json]";

async function main(argv) {
  const [sub, ...rest] = argv;
  if (!Object.hasOwn(SUBCOMMANDS, sub ?? "")) {
    console.error(USAGE);
    return 1;
  }
  try {
    return await SUBCOMMANDS[sub](rest);
  } catch (err) {
    console.error(`test-times: ${err.message}`);
    return err instanceof GhError ? 3 : 1;
  }
}

if (isMain(import.meta.url, process.argv[1])) process.exitCode = await main(process.argv.slice(2));
