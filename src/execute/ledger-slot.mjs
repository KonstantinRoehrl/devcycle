#!/usr/bin/env node
// Judges and resets the execution stage's ledger slot: a ledger, or per-task files with no ledger,
// left by another plan or another run belong to a previous cycle, and are archived before this run
// writes its own. One JSON object on stdout, per src/execute/task-ledger.mjs's runTaskScript.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import platform from "../../workflows/lib/platform.js";
import { isMain } from "../../scripts/is-main.mjs";
import { runTaskScript, taskFlags } from "./task-ledger.mjs";
import { recordedValue } from "../core/pure/state-field.mjs";
import { LEDGER_FILE } from "../core/pure/devcycle-paths.mjs";
import { ledgerSlotState, perTaskFiles } from "../core/ledger.mjs";

const LEDGER_BRANCH_RE = /^Branch:\s*`([^`]+)`/m;

const devcycleDir = (root) => join(root, ".devcycle");
const ledgerOf = (root) => join(devcycleDir(root), LEDGER_FILE);

const slugOf = (branch) => (branch ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "unknown";

function archiveDirs(root) {
  const dir = devcycleDir(root);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name.startsWith("archive-")).map((e) => join(dir, e.name));
}

function freeArchive(root, today, slug) {
  const base = join(devcycleDir(root), `archive-${today}-${slug}`);
  if (!existsSync(base)) return base;
  for (let n = 2; ; n++) if (!existsSync(`${base}-${n}`)) return `${base}-${n}`;
}

const hasArchivedCopy = (archives, src, rel) => {
  const bytes = readFileSync(src);
  return archives.some((dir) => {
    const copy = join(dir, rel);
    return existsSync(copy) && statSync(copy).isFile() && readFileSync(copy).equals(bytes);
  });
};

export function resetLedgerSlot({ root, today = new Date().toISOString().slice(0, 10) }) {
  const ledgerPath = ledgerOf(root);
  const branch = existsSync(ledgerPath) ? readFileSync(ledgerPath, "utf8").match(LEDGER_BRANCH_RE)?.[1] : null;
  const previous = archiveDirs(root);
  const archive = freeArchive(root, today, slugOf(branch));
  mkdirSync(archive, { recursive: true });
  const moved = [];
  const removed = [];
  for (const rel of [...(existsSync(ledgerPath) ? [LEDGER_FILE] : []), ...perTaskFiles(root)]) {
    const src = join(devcycleDir(root), rel);
    // Only a copy already archived may go: every other file is moved, so none is ever lost.
    if (hasArchivedCopy(previous, src, rel)) {
      rmSync(src);
      removed.push(platform.repoPath(root, src));
      continue;
    }
    const dest = join(archive, rel);
    mkdirSync(dirname(dest), { recursive: true });
    renameSync(src, dest);
    moved.push(platform.repoPath(root, src));
  }
  return { archive: platform.repoPath(root, archive), moved, removed };
}

const FLAGS = { "--state": "value", "--reset": "none" };

function cli(argv) {
  const flags = taskFlags(argv, FLAGS, ["--state"]);
  const statePath = resolve(flags["--state"]);
  let stateText;
  try {
    stateText = readFileSync(statePath, "utf8");
  } catch {
    throw new Error(`cannot read state file: ${statePath}`);
  }
  // The checkout the state file belongs to: the directory holding its .devcycle/.
  const root = dirname(dirname(statePath));
  const slot = ledgerSlotState({ root, plan: recordedValue(stateText, "plan"), run: recordedValue(stateText, "run") });
  if (flags["--reset"] !== true) return { slot };
  return slot === "stale" ? { slot, reset: true, ...resetLedgerSlot({ root }) } : { slot, reset: false };
}

if (isMain(import.meta.url, process.argv[1])) runTaskScript("ledger-slot", () => cli(process.argv.slice(2)));
