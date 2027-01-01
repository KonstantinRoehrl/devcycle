#!/usr/bin/env node
// Hands the findings of accepted tasks to the branch review. A `medium` or `low` finding does not send a
// task back (references/findings.md § Severity), so without this nobody reads it again. They go into
// the round's `_added.json` once its lenses have returned (playbooks/reviewing-code.md § 3): no reviewer
// starts from a task's report, and the refutation reader judges each against the finished branch.
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import platform from "../workflows/lib/platform.js";
import { atomicWrite } from "./atomic-write.mjs";
import { LINE_REF_RE } from "./authored-claims-check.mjs";
import { isMain } from "./is-main.mjs";
import { rejectedBlocking, runTaskScript, taskFiles, taskFlags, workTreeRoot } from "../src/execute/task-ledger.mjs";
import { numberedFindings } from "../src/execute/task-verdict.mjs";
import { ledgerEntries } from "../src/core/ledger.mjs";
import { readJsonObject } from "../src/core/json-file.mjs";
import { LEDGER_REL } from "../src/core/pure/devcycle-paths.mjs";
import { SEVERITIES } from "../src/core/pure/severities.mjs";

const SOURCE_KEY = "task-review";
const ADDED_FILE = "_added.json";
// references/findings.md § Severity: what does not block.
const CARRIED = SEVERITIES.slice(SEVERITIES.indexOf("medium"));

// Each task whose latest verdict is an accept, with the findings file of every reviewer verdict on it: the
// reviewer after a rejection is asked about what blocked, so it need not list the rest again. A green gate's
// line names its capture, no findings file; one that comes last reopens the task until its next accept.
function acceptedTasks(ledger) {
  const tasks = new Map();
  for (const { task, event, outcome, ref } of ledgerEntries(ledger)) {
    if (event !== "review-verdict") continue;
    const refs = tasks.get(task)?.refs ?? new Set();
    if (outcome === "accepted" || rejectedBlocking(outcome) !== null) refs.add(ref);
    tasks.set(task, { outcome, refs });
  }
  return [...tasks].filter(([, { outcome }]) => outcome === "accepted").map(([task, { refs }]) => ({ task, refs: [...refs] }));
}

// The non-blocking findings of those files, one listed again only once, as last listed. A later "resolved"
// note names no finding a script could match, so the branch review's refutation reader settles that.
function carriedOf(root, refs) {
  const byText = new Map();
  for (const ref of refs) {
    const path = resolve(root, ref);
    if (!existsSync(path)) continue;
    for (const finding of numberedFindings(readFileSync(path, "utf8")))
      if (CARRIED.includes(finding.severity)) byText.set(finding.text, finding);
  }
  return [...byText.values()];
}

const isFileIn = (root, path) => !path.startsWith("../") && existsSync(join(root, path)) && statSync(join(root, path)).isFile();

// The file of the checkout `ref` names, by its path or as the one task file of that name, else null.
function fileNamed(root, ref, own) {
  const path = platform.repoPath(root, resolve(root, ref));
  if (isFileIn(root, path)) return path;
  const named = own.filter((file) => file.endsWith(`/${ref}`) && isFileIn(root, file));
  return named.length === 1 ? named[0] : null;
}

// The first place a finding names that is a file at a line from 1 up, else the task's first file: a finding
// of the branch review needs one. LINE_REF_RE also reads `127.0.0.1:0`, a time and a URL's port, and no
// reference that ends a sentence, so that full stop goes first.
function placeOf(root, text, files) {
  const own = [...(files ?? [])];
  for (const [, ref, digits] of text.replace(/\.(?=\s|$)/g, "").matchAll(LINE_REF_RE)) {
    const line = Number(digits);
    const file = line > 0 ? fileNamed(root, ref, own) : null;
    if (file) return { file, line };
  }
  return { file: own[0] ?? "unknown", line: null };
}

export function acceptedFindings(root, ledger) {
  return acceptedTasks(ledger).flatMap(({ task, refs }) => carriedOf(root, refs).map(({ severity, text }) => ({
    ...placeOf(root, text, taskFiles(ledger, task)), claim: `Task ${task}'s review: ${text}`, severity, measuredAgainst: `task ${task}'s brief`,
  })));
}

export function addAcceptedFindings(argv, cwd = process.cwd()) {
  const flags = taskFlags(argv, { "--dir": "value", "--ledger": "value" }, ["--dir"]);
  const root = workTreeRoot(cwd);
  const findings = acceptedFindings(root, flags["--ledger"] ?? join(root, LEDGER_REL));
  const dir = resolve(cwd, flags["--dir"]);
  const file = join(dir, ADDED_FILE);
  // The coordinator's own findings share the file, so only this source is replaced.
  const others = (readJsonObject(file)?.lenses ?? []).filter((lens) => lens.key !== SOURCE_KEY);
  const lenses = [...others, ...(findings.length ? [{ key: SOURCE_KEY, findings }] : [])];
  if (lenses.length) {
    mkdirSync(dir, { recursive: true });
    atomicWrite(file, `${JSON.stringify({ lenses }, null, 2)}\n`);
  }
  return { findings: findings.length, from: lenses.length ? file : null };
}

if (isMain(import.meta.url, process.argv[1])) runTaskScript("accepted-findings", () => addAcceptedFindings(process.argv.slice(2)));
