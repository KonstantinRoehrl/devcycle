#!/usr/bin/env node
// PostToolUse(Bash) hook — the workload commit-sensor (issue #139). After a coordinator commit it
// (re)writes the run's `workload` record itself, so collection never depends on an agent remembering
// the finish-stage step. It records no count of its own: it reads run id, requestKind, plan counts and
// the branch annotation from .devcycle/state.md, finds the base and shells out to run-record.mjs, whose
// `workload` subcommand derives diffStats from git. Any error, malformed input, subagent origin, or
// absent/partial cycle => exit 0 with no stdout (PostToolUse cannot block; that is the canonical
// no-op). Counts/enums only.
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { findStateFile } from "./lib/find-state-file.mjs";
import { INTEGRATION_BRANCHES, USUAL_DEFAULT_BRANCHES, defaultBranches } from "../scripts/branch-names.mjs";
import { parseCut } from "../scripts/branch-landed.mjs";
import { field } from "../src/core/pure/md-field-core.mjs";
import { COMMIT_STAGES } from "../src/core/pure/stages.mjs";
import { gitIn } from "../src/core/git.mjs";
import { isPlainObject } from "../src/core/pure/plain-object.mjs";

const RUN_RECORD = fileURLToPath(new URL("../scripts/run-record.mjs", import.meta.url));
// How long a call waits for another to finish recording. It stays under the hook's 10 s timeout in
// hooks/hooks.json, so a waiting call ends by itself instead of being killed.
const CURSOR_LOCK_WAIT_MS = 5000;

// Returns the parsed stdin object, or `null` as a distinct sentinel for "unreadable" — a JSON
// parse failure or a parse result that isn't a plain object (array, string, number, null). `null`
// is never confused with a genuine empty `{}` input: a parse failure must not silently discard
// `agent_type`/`agent_id` and let the call fall through the subagent-origin guard below (round-1
// finding — malformed stdin from a subagent bypassed QC2 because `{}` reads as "no agent_type").
function readInput() {
  try {
    const parsed = JSON.parse(readFileSync(0, "utf8") || "{}");
    return isPlainObject(parsed) ? parsed : null;
  } catch { return null; }
}

function parseState(text) {
  const cut = parseCut(field(text, "branch") ?? "");
  const counts = field(text, "plan-counts") ?? "";
  const planned = counts.match(/planned=(\d+)/);
  const waves = counts.match(/waves=(\d+)/);
  return {
    stage: field(text, "stage"), kind: field(text, "kind"), run: field(text, "run"),
    recorded: cut?.sha ?? null, parent: cut?.base ?? null,
    planned: planned ? planned[1] : "0", waves: waves ? waves[1] : "0",
  };
}

// Lines that differ between `point` and HEAD; a binary file's "-" counts none.
function changedLines(git, point) {
  const numstat = git("diff", "--numstat", point, "HEAD");
  if (numstat === null) return Infinity;
  return numstat.split("\n").reduce((sum, line) => {
    const [added, deleted] = line.split("\t");
    return sum + (Number(added) || 0) + (Number(deleted) || 0);
  }, 0);
}

// Where the run's own diff starts. references/branch.md § Committing owns the rule; this is its
// runtime form, which prose cannot hand a hook. Null means nothing is recorded.
function measuredBase(git, repoRoot, head, { recorded, parent }) {
  // main/master trail the resolved default rather than replacing it: origin/HEAD can name a branch
  // this clone cannot resolve.
  const shared = [...new Set([...INTEGRATION_BRANCHES, ...defaultBranches(repoRoot), ...USUAL_DEFAULT_BRANCHES])];
  const branch = git("rev-parse", "--abbrev-ref", "HEAD");
  if (!branch || shared.includes(branch)) return null;

  // Both copies of a branch count: a rebase onto origin/dev usually leaves the local dev behind.
  const refs = [...(parent ? [parent.replace(/^origin\//, "")] : []), ...shared]
    .filter((name) => name !== branch)
    .flatMap((name) => [`refs/heads/${name}`, `refs/remotes/origin/${name}`]);
  // for-each-ref also matches by path prefix, so only the exact names are kept.
  const existing = new Set((git("for-each-ref", "--format=%(refname)", ...refs) ?? "").split("\n"));
  const isAncestor = (a, b) => git("merge-base", "--is-ancestor", a, b) !== null;
  const recordedFull = recorded && git("rev-parse", "--verify", "--quiet", `${recorded}^{commit}`);
  const points = new Set([
    ...(recordedFull && isAncestor(recordedFull, "HEAD") ? [recordedFull] : []),
    ...refs.filter((ref) => existing.has(ref)).map((ref) => git("merge-base", ref, "HEAD")).filter(Boolean),
  ]);
  // Every point is an ancestor of HEAD, so "nearer to HEAD" is exactly "descends from the other".
  let nearest = [];
  for (const point of points) {
    if (nearest.some((other) => isAncestor(point, other))) continue;
    nearest = [...nearest.filter((other) => !isAncestor(other, point)), point];
  }
  // More than one left means unrelated lines of history, which ancestry cannot rank.
  if (nearest.length > 1) {
    const sizes = new Map(nearest.map((point) => [point, changedLines(git, point)]));
    nearest.sort((a, b) => sizes.get(a) - sizes.get(b));
  }
  const base = nearest[0] ?? recordedFull;
  return base && base !== head ? base : null;
}

async function main() {
  const input = readInput();
  // Unreadable stdin (malformed JSON, or a parsed shape that isn't a plain object) must stop here,
  // before any state read or git spawn — falling through with a stand-in `{}` would silently
  // discard agent_type/agent_id and defeat the subagent-origin guard just below (QC1/QC2, round 1).
  if (!input) return;
  // Commits are the coordinator's, on the main thread; a subagent Bash call never moves the cycle's
  // HEAD. Skipping subagent-origin calls keeps the sensor near-free for the bulk of Bash calls; an
  // agent_type or agent_id is read as that origin. A main thread started with `--agent` carries
  // agent_type too (docs/platform-notes.md § (f)), so its commits are skipped (docs/known-issues.md).
  if (input.agent_type || input.agent_id) return;
  const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd();
  const stateFile = findStateFile(cwd);
  if (!stateFile) return;
  const repoRoot = dirname(dirname(stateFile));
  const st = parseState(readFileSync(stateFile, "utf8"));
  // COMMIT_STAGES is every post-planning, commit-bearing stage. A HEAD-advancing coordinator commit
  // can land in any of them — branch-review (carry-over fixes), on-device (a verification fix), or
  // finish — not only during execution. Pre-implementation stages (scoping/audit/diagnosis/
  // brainstorm/planning) stay excluded so no workload is recorded before there is implementation
  // work. Safe to fire in more stages: the diff is always base...HEAD, doctor's workload join is
  // last-wins, and the cursor (lastHead+lastStage) still suppresses a repeat search or write at the
  // same HEAD within a stage.
  if (!st.run || !st.kind || st.kind === "audit" || !COMMIT_STAGES.includes(st.stage)) return;
  let failed = false;
  // A git call's trimmed stdout, or null. Exit 1 is git answering "no" (not an ancestor, no common
  // commit, no such object); any other non-zero status is a call that failed.
  const git = (...args) => {
    const r = gitIn(repoRoot, args);
    if (r.status !== 0 && r.status !== 1) failed = true;
    return r.status === 0 ? r.stdout.trim() : null;
  };
  const sha = git("rev-parse", "HEAD");
  // Both exits come before the base is looked for, which takes many git calls: this hook runs on
  // every Bash call, and most of them move no HEAD. The recorded sha is abbreviated, and HEAD
  // still at it means nothing has landed.
  if (!sha || (st.recorded && sha.startsWith(st.recorded))) return;
  const cursorPath = join(repoRoot, ".devcycle", "workload-cursor.json");
  // From here on modules are imported where they are needed, not at the top: this hook runs on every
  // Bash call, and most of them end above.
  const { readJsonOrNull } = await import("../src/core/json-file.mjs");
  const alreadyRecorded = () => {
    const cursor = readJsonOrNull(cursorPath);
    return cursor?.lastHead === sha && cursor.lastStage === st.stage;
  };
  if (alreadyRecorded()) return;
  const remember = () => {
    try {
      writeFileSync(cursorPath, JSON.stringify({ lastHead: sha, lastStage: st.stage }));
    } catch { /* cursor is best-effort */ }
  };
  const { withFileLock } = await import("../scripts/file-lock.mjs");
  // The hook is async, so two commands finishing together both get this far. Reading the cursor again
  // under its lock lets only one of them record the commit. A wait that times out records and
  // remembers nothing, so the next Bash call tries again.
  withFileLock(cursorPath, () => {
    if (alreadyRecorded()) return;
    const base = measuredBase(git, repoRoot, sha, st);
    if (!base) {
      // "Nothing to record" is an answer and is kept; after a failed call it is not one.
      if (!failed) remember();
      return;
    }

    const w = spawnSync(process.execPath, [RUN_RECORD, "workload",
      "--run", st.run, "--base", base, "--requestKind", st.kind,
      "--planned-task-count", st.planned, "--wave-count", st.waves],
      { cwd: repoRoot, encoding: "utf8" });
    if (w.status === 0) remember();
  }, { timeoutMs: CURSOR_LOCK_WAIT_MS });
}

try { await main(); } catch { /* PostToolUse cannot block; any failure is a silent no-op */ }
process.exit(0);
