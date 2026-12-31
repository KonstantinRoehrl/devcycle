#!/usr/bin/env node
// Hands the findings of accepted tasks to the branch review. A `medium` or `low` finding does not send a
// task back (references/findings.md § Severity), so without this nobody reads it again. They go into
// the round's `_added.json` once its lenses have returned (playbooks/reviewing-code.md § 3): no reviewer
// starts from a task's report, and the refutation reader judges each against the finished branch.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { atomicWrite } from "./atomic-write.mjs";
import { LINE_REF_RE } from "./authored-claims-check.mjs";
import { isMain } from "./is-main.mjs";
import { runTaskScript, taskFiles, taskFlags, workTreeRoot } from "./task-ledger.mjs";
import { numberedFindings } from "./task-verdict.mjs";
import { ledgerEntries } from "../src/core/ledger.mjs";
import { readJsonObject } from "../src/core/json-file.mjs";
import { LEDGER_REL } from "../src/core/pure/devcycle-paths.mjs";

const SOURCE_KEY = "task-review";
const ADDED_FILE = "_added.json";

// The findings file of each task whose latest verdict is an accept. A later green-gate rejection reopens
// the task, and its next accept names a file of its own.
function acceptedFiles(ledger) {
  const latest = new Map();
  for (const { task, event, outcome, ref } of ledgerEntries(ledger)) if (event === "review-verdict") latest.set(task, { outcome, ref });
  return [...latest].filter(([, { outcome }]) => outcome === "accepted").map(([task, { ref }]) => ({ task, ref }));
}

// The place a finding names first, else the task's first file: a finding of the branch review needs one.
function placeOf(text, files) {
  const [ref] = text.matchAll(LINE_REF_RE);
  return ref ? { file: ref[1], line: Number(ref[2]) } : { file: [...(files ?? [])][0] ?? "unknown", line: null };
}

export function acceptedFindings(root, ledger) {
  return acceptedFiles(ledger).flatMap(({ task, ref }) => {
    const path = resolve(root, ref);
    if (!existsSync(path)) return [];
    return numberedFindings(readFileSync(path, "utf8")).map(({ severity, text }) => ({
      ...placeOf(text, taskFiles(ledger, task)), claim: `Task ${task}'s review: ${text}`, severity, measuredAgainst: `task ${task}'s brief`,
    }));
  });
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
