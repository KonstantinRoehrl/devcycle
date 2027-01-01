#!/usr/bin/env node
// Runs the command a repo names in .claude/devcycle-instructions.json and keeps what it prints, so the repo's own
// instructions for the touched packages reach the cycle. No shell: a path or an argument is never interpreted.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import platform from "../workflows/lib/platform.js";
import { atomicWrite } from "./atomic-write.mjs";
import { normalizeScanPath } from "../src/plan/blast-radius-check.mjs";
import { parseFlags, requireValue } from "./cli-flags.mjs";
import { isMain } from "./is-main.mjs";
import { packageRoots } from "./review-risk.mjs";
import { workTreeRoot } from "../src/execute/task-ledger.mjs";
import { isPlainObject } from "../src/core/pure/plain-object.mjs";
import { readJson } from "../src/core/json-file.mjs";

const CONFIG = ".claude/devcycle-instructions.json";
const OUT = ".devcycle/instructions.md";
const PACKAGE = "{package}";
const PRINT_LIMIT = 24000;
const TIMEOUT_MS = 60000;

const badConfig = (why) => { throw new Error(`${CONFIG}: ${why}`); };

// Null when the repo declares nothing.
function loadConfig(root) {
  const file = path.join(root, CONFIG);
  if (!existsSync(file)) return null;
  let data;
  try {
    data = readJson(file);
  } catch (error) {
    badConfig(`does not parse (${error.message})`);
  }
  if (!isPlainObject(data)) badConfig("must be a JSON object");
  const { command, ...unknown } = data;
  if (!Array.isArray(command) || !command.length || !command.every((c) => typeof c === "string"))
    badConfig(`"command" must be a non-empty array of strings`);
  if (command.some((c) => c !== PACKAGE && c.includes(PACKAGE))) badConfig(`${PACKAGE} must be a whole element of "command"`);
  return { command, unknown: Object.keys(unknown) };
}

function repoFile(root, given) {
  const relative = normalizeScanPath(given, root);
  if (relative === null) throw new Error(`${given} is outside the repo`);
  return relative;
}

// The package rule reads a path as a file, so a directory is passed as a file inside it: it resolves to its own package.
function scopedFile(root, given) {
  const relative = repoFile(root, given);
  const full = path.join(root, relative);
  return existsSync(full) && statSync(full).isDirectory() ? path.posix.join(relative, "_") : relative;
}

// A command with a directory part is resolved against the toplevel here: on Windows spawnSpec looks a
// relative one up from this process's own directory.
export function spawnFor([name, ...args], root, options) {
  const program = path.basename(name) === name ? name : path.resolve(root, name);
  return platform.spawnSpec(program, args, options);
}

function runCommand(command, root) {
  const timeout = Number(process.env.DEVCYCLE_INSTRUCTIONS_TIMEOUT_MS) || TIMEOUT_MS;
  const spec = spawnFor(command, root);
  const result = spawnSync(spec.file, spec.args, {
    ...spec.options, cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    timeout, killSignal: "SIGKILL", maxBuffer: 16 * 1024 * 1024,
  });
  const failed = (why) => { throw new Error(`${CONFIG}: the command ${why}`); };
  if (result.error?.code === "ETIMEDOUT") failed(`timed out after ${timeout} ms`);
  if (result.error) failed(`could not run (${result.error.message})`);
  const stderr = result.stderr.slice(-PRINT_LIMIT).trim();
  if (result.signal) failed(`was killed by ${result.signal}\n${stderr}`);
  if (result.status !== 0) failed(`failed with exit ${result.status}\n${stderr}`);
  return result.stdout;
}

function run(argv, cwd) {
  const root = workTreeRoot(cwd);
  const out = path.join(root, OUT);
  rmSync(out, { force: true });
  const { flags } = parseFlags(argv, { "--paths": "value" });
  const given = requireValue(flags, "--paths", "a comma-separated list of files or directories");
  if (given === undefined) throw new Error("usage: repo-instructions.mjs --paths <path,path>");
  const config = loadConfig(root);
  if (!config) return console.log(`no ${CONFIG} — this repo declares no instructions command`);
  const files = given.split(",").map((f) => f.trim()).filter(Boolean).map((f) => scopedFile(root, f));
  const packages = packageRoots(files, root);
  const command = config.command.flatMap((c) => (c === PACKAGE ? packages : [c]));
  console.log(`ran: ${JSON.stringify(command)}`);
  for (const key of config.unknown) console.log(`${CONFIG}: ignored unknown key "${key}"`);
  const output = runCommand(command, root);
  mkdirSync(path.dirname(out), { recursive: true });
  atomicWrite(out, output);
  process.stdout.write(output.slice(0, PRINT_LIMIT));
  if (output.length > PRINT_LIMIT) console.log(`\n[cut at ${PRINT_LIMIT} characters; the whole output is in ${OUT}]`);
}

if (isMain(import.meta.url, process.argv[1])) {
  try {
    run(process.argv.slice(2), process.cwd());
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
