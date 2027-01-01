#!/usr/bin/env node
// Assembles a plan from its per-task work files (playbooks/planning-waves.md § Plan mechanics): the
// coordinator's plan-header.md, each tasks/task-<n>.md and dispatch-map.md. A task file is the
// canonical copy while planning; the plan it assembles keeps the shape executing-waves reads.
// assemblePlan() is pure and names every id defect at once; the CLI reads the work directory, writes
// the plan atomically, and with --state logs stage-log key `plan-assembled` and writes the state's `plan:` row.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { isMain } from "../../scripts/is-main.mjs";
import { parseFlags } from "../../scripts/cli-flags.mjs";
import { atomicWrite } from "../../scripts/atomic-write.mjs";
import { withStateRow } from "../../scripts/handoff-mark.mjs";
import { field } from "../core/pure/md-field-core.mjs";
import { logStep, readStage } from "../../scripts/stage-log.mjs";
import { UsageError } from "../../scripts/task-ledger.mjs";
import { parseDispatchMap, taskBlocks } from "../../scripts/task-files.mjs";

const USAGE = "usage: plan-assemble.mjs <work-dir> --out <plan-path> [--state <path>]";
const TASK_FILE_RE = /^task-(\d+)\.md$/;

const fileNumber = (name) => Number(name.match(TASK_FILE_RE)[1]);
const byFileNumber = (a, b) => fileNumber(a.name) - fileNumber(b.name);

// The one plan-hash owner: plan-assemble logs it and plan-resume compares the plan on disk against it.
// The older local sha256 helpers (maintenance-findings, drive-lock) stay as they are; folding
// them in is out of this change's scope.
export const sha256Hex = (text) => createHash("sha256").update(text).digest("hex");

export function assemblePlan({ header, tasks, dispatchMap }) {
  const errors = [];
  const held = new Map(); // task number -> task file names holding that heading
  for (const { name, text } of [...tasks].sort(byFileNumber)) {
    const blocks = taskBlocks(text);
    if (blocks.length === 0) {
      errors.push(`${name} holds no "### Task N:" heading`);
      continue;
    }
    if (blocks.length > 1) {
      errors.push(`${name} holds ${blocks.length} task headings, expected one`);
      continue;
    }
    const [{ num }] = blocks;
    if (num !== fileNumber(name)) errors.push(`${name} holds Task ${num}, expected Task ${fileNumber(name)}`);
    held.set(num, [...(held.get(num) ?? []), name]);
  }
  for (const [num, names] of [...held].sort((a, b) => a[0] - b[0]))
    if (names.length > 1) errors.push(`Task ${num} is in both ${names[0]} and ${names[1]}`);

  const waves = parseDispatchMap(dispatchMap);
  if (waves === null) errors.push('dispatch-map.md has no "## Dispatch Map" heading');
  else {
    const mapped = new Set([...waves.values()].flat());
    for (const num of [...mapped].sort((a, b) => a - b))
      if (!held.has(num)) errors.push(`Task ${num} is in the Dispatch Map but has no task file`);
    for (const num of [...held.keys()].sort((a, b) => a - b))
      if (!mapped.has(num)) errors.push(`Task ${num} has a task file but no Dispatch Map wave`);
  }
  if (errors.length) return { plan: null, errors };

  const texts = [...tasks]
    .map(({ text }) => ({ num: taskBlocks(text)[0].num, text: text.trimEnd() }))
    .sort((a, b) => a.num - b.num)
    .map(({ text }) => text);
  return { plan: `${[header.trimEnd(), ...texts, dispatchMap.trimEnd()].join("\n\n")}\n`, errors };
}

function fail(message, code = 1) {
  console.error(`plan-assemble: ${message}`);
  process.exit(code);
}

function usage(message) {
  if (message) console.error(`plan-assemble: ${message}`);
  console.error(USAGE);
  process.exit(2);
}

function readWorkFile(path) {
  if (!existsSync(path)) fail(`missing ${path}`);
  return readFileSync(path, "utf8");
}

export function readTasks(workDir) {
  const dir = join(workDir, "tasks");
  if (!existsSync(dir)) fail(`missing ${dir}`);
  return readdirSync(dir)
    .filter((name) => TASK_FILE_RE.test(name))
    .map((name) => ({ name, text: readFileSync(join(dir, name), "utf8") }))
    .sort(byFileNumber);
}

// Checks the state file before the plan is written, so a run that cannot be logged writes nothing,
// and returns the step that logs the assembly against the state file's run.
function assemblyLogger(statePath) {
  if (!existsSync(statePath)) fail(`no state file at ${statePath}`);
  const stateText = readFileSync(statePath, "utf8");
  const devcycleDir = dirname(resolve(statePath));
  const run = field(stateText, "run");
  try {
    readStage(devcycleDir, { run, stage: "planning" });
  } catch (e) {
    if (e instanceof UsageError) fail(`${statePath} names no run, so the assembly cannot be logged`);
    throw e;
  }
  return (planPath, plan) => {
    const ref = relative(dirname(devcycleDir), resolve(planPath)).split(sep).join("/");
    logStep(devcycleDir, { run, stage: "planning", key: "plan-assembled", ref, data: { sha256: sha256Hex(plan) } });
    atomicWrite(statePath, withStateRow(stateText, "plan", ref));
  };
}

function main(argv) {
  let parsed;
  try {
    parsed = parseFlags(argv, { "--out": "value", "--state": "value" }, { allowPositionals: true, requireValues: "nonEmpty" });
  } catch (e) {
    usage(e.message);
  }
  const { flags, positionals } = parsed;
  if (positionals.length !== 1 || !flags["--out"]) usage();
  const workDir = positionals[0];
  const logAssembly = flags["--state"] === undefined ? null : assemblyLogger(flags["--state"]);
  const header = readWorkFile(join(workDir, "plan-header.md"));
  const dispatchMap = readWorkFile(join(workDir, "dispatch-map.md"));
  const tasks = readTasks(workDir);
  const { plan, errors } = assemblePlan({ header, tasks, dispatchMap });
  if (errors.length) {
    for (const error of errors) console.error(`plan-assemble: ${error}`);
    process.exit(1);
  }
  atomicWrite(flags["--out"], plan);
  logAssembly?.(flags["--out"], plan);
  console.log(`plan-assemble: wrote ${flags["--out"]} — ${tasks.length} task(s), ${parseDispatchMap(dispatchMap).size} wave(s)`);
}

if (isMain(import.meta.url, process.argv[1])) main(process.argv.slice(2));
