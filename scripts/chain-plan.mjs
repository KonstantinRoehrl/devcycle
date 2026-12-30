#!/usr/bin/env node
// Owns which plans qualify to walk their waves in the planning session: the limits, the verdict, the
// plan gate's package-tests leg, and the `drive:` row an accepted offer writes.
import { readFileSync } from "node:fs";
import { dirname, posix, resolve } from "node:path";
import { atomicWrite } from "./atomic-write.mjs";
import { parseFlags } from "./cli-flags.mjs";
import { withStateRow } from "./handoff-mark.mjs";
import { isMain } from "./is-main.mjs";
import { field } from "./md-field.mjs";
import { PACKAGE_MANIFESTS, packageRoots } from "./review-risk.mjs";
import { now } from "./stamp.mjs";
import { packageTests, parseDispatchMap, taskFileMap } from "./task-files.mjs";

const MIN_WAVES = 2;
const MIN_WAVES_PER_TASK = 0.6;
const MAX_TASKS = 9;

export function chainVerdict(planText) {
  const map = parseDispatchMap(planText);
  const waves = [...(map?.values() ?? [])].filter((tasksOfWave) => tasksOfWave.length);
  const tasks = new Set(waves.flat()).size;
  const ratio = tasks ? waves.length / tasks : 0;
  const counted = `${waves.length} wave(s) over ${tasks} task(s), a ratio of ${Number(ratio.toFixed(2))}`;
  const shortfall = map === null ? "the plan has no Dispatch Map"
    : waves.length < MIN_WAVES ? `${counted}: fewer than ${MIN_WAVES} waves`
    : ratio < MIN_WAVES_PER_TASK ? `${counted}: under ${MIN_WAVES_PER_TASK}`
    : tasks > MAX_TASKS ? `${counted}: more than ${MAX_TASKS} tasks`
    : null;
  return { offer: shortfall === null, waves: waves.length, tasks, ratio, reason: shortfall ?? counted };
}

const isManifest = (file) =>
  PACKAGE_MANIFESTS.some((m) => (m.startsWith("*.") ? file.endsWith(m.slice(1)) : posix.basename(file) === m));

// A manifest the plan creates is not on disk yet, so a listed one marks its directory as a package too.
function plannedPackageRoots(files, repoRoot) {
  const planned = new Set(files.filter(isManifest).map((file) => posix.dirname(file)));
  const roots = files.map((file) => {
    const [onDisk] = packageRoots([file], repoRoot);
    let dir = posix.dirname(file);
    while (dir !== onDisk && !planned.has(dir)) dir = posix.dirname(dir);
    return dir;
  });
  return [...new Set(roots)].sort();
}

// A chain proves each task with its own package's tests, so a plan that qualifies names the full test
// command of every package its files sit in.
export function chainPackagesLeg(planText, { repoRoot }) {
  if (!chainVerdict(planText).offer) return { findings: [], notes: [] };
  const commands = packageTests(planText);
  const files = [...taskFileMap(planText).values()].flatMap((set) => [...set]);
  // The package lookup walks up until ".", which an absolute path never reaches.
  const absolute = files.filter((file) => posix.isAbsolute(file));
  const unnamed = plannedPackageRoots(files.filter((file) => !posix.isAbsolute(file)), repoRoot).filter((dir) => !commands.has(dir));
  return {
    findings: [
      ...absolute.map((file) => `${file} is not a repo-relative path, so its package's test command cannot be checked`),
      ...unnamed.map((dir) => `the header's **Package tests:** line names no full test command for package \`${dir}\`, which holds files this plan lists — add \`${dir}\`: \`<full test command>\``),
    ],
    notes: [],
  };
}

// Judges the plan the state file names, and writes nothing unless it passes.
function accept(statePath) {
  const state = readFileSync(statePath, "utf8");
  const root = dirname(dirname(resolve(statePath)));
  const ref = (field(state, "plan") ?? "").split(/\s+/)[0];
  if (!ref || ref === "none") throw new Error("the state file names no plan");
  const planText = readFileSync(resolve(root, ref), "utf8");
  const verdict = chainVerdict(planText);
  if (!verdict.offer) throw new Error(verdict.reason);
  const [finding] = chainPackagesLeg(planText, { repoRoot: root }).findings;
  if (finding) throw new Error(finding);
  const row = `manual chosen=${now()} via=answer walk=session`;
  atomicWrite(statePath, withStateRow(state, "drive", row));
  return { ok: true, row };
}

const USAGE = "usage: chain-plan.mjs offer --plan <path> | accept --state <path>";

function cli(argv) {
  const { flags, positionals } = parseFlags(argv, { "--plan": "value", "--state": "value" },
    { allowPositionals: true, requireValues: "nonEmpty" });
  const command = positionals.join(" ");
  if (command === "offer" && flags["--plan"]) return chainVerdict(readFileSync(flags["--plan"], "utf8"));
  if (command === "accept" && flags["--state"]) return accept(flags["--state"]);
  throw new Error(USAGE);
}

if (isMain(import.meta.url, process.argv[1])) {
  try {
    console.log(JSON.stringify(cli(process.argv.slice(2))));
  } catch (e) {
    console.error(`chain-plan: ${e.message}`);
    process.exit(1);
  }
}
