#!/usr/bin/env node
// Owns the pull-request findings row: the comments one reconcile checked, counted per severity and
// what became of each, on the run that made the branch (references/ledger.md § The findings row).
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import resultStore from "../workflows/lib/result-store.js";
import { countFindings } from "./finding-rows.mjs";
import { gitToplevel } from "../src/core/git-identity.mjs";
import { isMain } from "./is-main.mjs";
import { eachRecord } from "../src/core/jsonl.mjs";
import { field } from "../src/core/pure/md-field-core.mjs";
import { resolveCommits } from "./resolve-commits.mjs";
import { ownershipOf } from "./resume-check.mjs";
import { runsDirForRepo } from "../src/core/run-store.mjs";
import { UsageError, appendRunRecordIfChanged, runTaskScript, taskFlags, workTreeRoot } from "./task-ledger.mjs";
import { RUN_ID } from "../src/core/pure/run-id.mjs";
import { stateWord } from "../src/core/pure/state-field.mjs";
import { STATE_REL } from "../src/core/pure/devcycle-paths.mjs";

const { REFUTATION_FILE, readJsonObject } = resultStore;

const FLAGS = { "--dir": "value", "--reconcile": "value", "--base": "value", "--branch": "value", "--fixed": "value", "--deferred": "value" };
const REQUIRED = ["--dir", "--reconcile", "--base", "--branch"];

// The judged comments of the check, none when it left no file, or null when the file cannot be read.
function judgedComments(path) {
  if (!existsSync(path)) return [];
  const findings = readJsonObject(path)?.findings;
  return Array.isArray(findings) && findings.every((f) => Array.isArray(f?.refs)) ? findings : null;
}

function namedRefs(findings, flag, value = "", path) {
  const held = findings.flatMap((f) => f.refs);
  const named = new Set(value.split(",").map((ref) => ref.trim()).filter(Boolean));
  const unknown = [...named].find((ref) => !held.includes(ref));
  if (unknown !== undefined) throw new UsageError(`${flag}: "${unknown}" is no reference in ${path}; the references are ${held.join(", ")}`);
  return named;
}

// The state file's run, while that file still belongs to this checkout and branch.
function stateRun(root, branch) {
  const statePath = join(root, STATE_REL);
  if (!existsSync(statePath)) return null;
  const state = readFileSync(statePath, "utf8");
  const ours = field(state, "root") && ownershipOf(statePath).ok && stateWord(state, "branch") === branch;
  const run = field(state, "run");
  return ours && RUN_ID.test(run ?? "") ? run : null;
}

function commitsBetween(root, base, branch) {
  const sides = [base, branch];
  const commits = resolveCommits(sides, { cwd: root });
  const unresolved = commits.indexOf(null);
  if (unresolved !== -1) throw new Error(`"${sides[unresolved]}" does not resolve to a commit`);
  const list = spawnSync("git", ["rev-list", `${commits[0]}..${commits[1]}`], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (list.status !== 0) throw new Error(`git rev-list failed: ${(list.stderr ?? "").trim() || list.error?.message}`);
  return new Set(list.stdout.split("\n").filter(Boolean));
}

// Every run of this repository whose record holds a commit row for one of `commits`.
function committingRuns(toplevel, commits) {
  const dir = runsDirForRepo(toplevel);
  const records = existsSync(dir) ? readdirSync(dir).filter((file) => file.endsWith(".jsonl")) : [];
  return records.filter((file) => {
    let holds = false;
    eachRecord(join(dir, file), (row) => {
      holds = row?.kind === "commit" && commits.has(row.sha);
      return !holds;
    });
    return holds;
  }).map((file) => file.slice(0, -".jsonl".length));
}

function record({ root, reconcile, base, branch, counts }) {
  const toplevel = gitToplevel(root);
  let run = stateRun(root, branch);
  if (!run) {
    const runs = committingRuns(toplevel, commitsBetween(root, base, branch));
    if (!runs.length) return { recorded: false, reason: `no run record holds a commit of ${branch}` };
    if (runs.length > 1) return { recorded: false, reason: `${runs.length} runs made commits on ${branch}` };
    [run] = runs;
  }
  const pass = createHash("sha256").update(reconcile).digest("hex").slice(0, 12);
  const { appended } = appendRunRecordIfChanged({
    toplevel, run, kind: "findings", fields: { caughtAt: "pull-request", round: 1, pass, counts }, matchKeys: ["caughtAt", "task", "round", "pass"],
  });
  return { recorded: true, run, counts, appended: appended ? ["rr:findings"] : [] };
}

function prFindings(argv) {
  const flags = taskFlags(argv, FLAGS, REQUIRED);
  const path = join(flags["--dir"], REFUTATION_FILE);
  const findings = judgedComments(path);
  if (!findings) return { recorded: false, reason: `${path} holds no readable findings` };
  const fixed = namedRefs(findings, "--fixed", flags["--fixed"], path);
  const deferred = namedRefs(findings, "--deferred", flags["--deferred"], path);
  if (!findings.length) return { recorded: false, reason: "the check judged no comment" };

  // A confirmed comment nobody named was left unfixed; the others keep the reader's verdict.
  const outcomeOf = ({ refs, outcome }) => {
    if (refs.some((ref) => fixed.has(ref))) return "fixed";
    return outcome === "verified" || refs.some((ref) => deferred.has(ref)) ? "deferred" : outcome;
  };
  const counts = countFindings(findings.map((f) => ({ severity: f.severity, outcome: outcomeOf(f) })));
  // A count that cannot be recorded never stops the stage.
  try {
    return record({ root: workTreeRoot(), reconcile: flags["--reconcile"], base: flags["--base"], branch: flags["--branch"], counts });
  } catch (err) {
    return { recorded: false, reason: err.message };
  }
}

if (isMain(import.meta.url, process.argv[1])) runTaskScript("pr-findings", () => prFindings(process.argv.slice(2)));
