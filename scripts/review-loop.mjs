// The task review loop's shared pieces: its round cap, its loop id, and the exhausted-unresolved
// status file references/loops.md § Where the status lives places. task-verdict.mjs writes the status
// for a rejected round 3 and task-commit.mjs for a red gate after round 3's accept; task-commit.mjs
// and wave-setup.mjs read it through pendingReviewLoop.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite } from "./atomic-write.mjs";
import { shellHazards, shellSegments } from "./shell-words.mjs";
import { isNoVerdict } from "../src/execute/task-ledger.mjs";

export const ROUND_CAP = 3;

export const reviewLoopId = (task) => `task-${task}-review`;

// references/loops.md § Where the status lives: the task's review loop ran out of rounds with
// `residue` blocking items unresolved. Returns the loop id the user's decision names.
export function exhaustReviewLoop(root, task, round, residue) {
  const loopId = reviewLoopId(task);
  mkdirSync(join(root, ".devcycle/findings"), { recursive: true });
  atomicWrite(join(root, `.devcycle/findings/${loopId}-status.md`),
    `status: exhausted-unresolved rounds: ${round}/${ROUND_CAP} residue: ${residue} carried-to: none\n`);
  return loopId;
}

// A rejection — the reviewer's or the green gate's, never a findings file with no verdict — at or past the
// round cap: the line each exhaustion of the loop writes right after its status file.
const exhausts = (e) => e.event === "review-verdict" && e.outcome.startsWith("rejected") &&
  !isNoVerdict(e.outcome) && Number(e.key?.split("/")[2]) >= ROUND_CAP;

// references/resume.md § Exhausted-unresolved: the loop id while the task's review loop waits on the
// user, else null. `entries` are the task's ledger lines of this cycle, in file order. The status file
// is keyed by a task id every cycle reuses and carries no time, so it counts only for an exhaustion
// this ledger holds, and only while no decision on the loop follows the latest one.
export function pendingReviewLoop(root, task, entries) {
  const loopId = reviewLoopId(task);
  let status;
  try {
    status = readFileSync(join(root, `.devcycle/findings/${loopId}-status.md`), "utf8");
  } catch {
    return null;
  }
  if (!/^status:\s*exhausted-unresolved\b/m.test(status)) return null;
  const decided = entries.findLastIndex((e) => e.event === "user-decision" && e.outcome.includes(loopId));
  return entries.findLastIndex(exhausts) > decided ? loopId : null;
}

// The user decision that lets a task's held gate run narrowed to exactly `cmd`.
export const narrowDecision = (task, cmd) => `${reviewLoopId(task)} narrow gate: ${cmd}`;

// Why `cmd` cannot be a narrowed gate command, or null: it must be non-blank and cannot hold a line
// break or ` ref=`, either of which would split the ledger line that records it. Given the plan gate's
// `planCmd`, it must also narrow it: every shell segment keeps or extends a segment of the plan gate (a
// dropped plan segment is the narrowing), and it adds no substitution or redirect the plan gate lacks (one the plan gate has, word for word, may stay).
// This is no sandbox; the user's recorded answer stays the authority.
export function narrowCommandProblem(cmd, planCmd) {
  if (!cmd.trim()) return "the narrowed command is empty";
  if (/[\r\n]/.test(cmd)) return "the narrowed command spans more than one line";
  if (cmd.includes(" ref=")) return "the narrowed command contains \" ref=\", which would split its ledger line";
  if (planCmd === undefined) return null;
  const plan = shellSegments(planCmd);
  const segs = shellSegments(cmd);
  if (segs.length === 0) return "the narrowed command cannot be split into shell segments";
  const stray = segs.find((s) => !plan.some((p) => s.length >= p.length && p.every((w, i) => s[i] === w)));
  if (stray) return `the narrowed segment "${stray.join(" ")}" neither keeps nor extends a segment of the plan gate`;
  const planHazards = shellHazards(planCmd).map((h) => h.text);
  const added = shellHazards(cmd).find((h) => {
    const at = planHazards.indexOf(h.text);
    if (at >= 0) planHazards.splice(at, 1);
    return at < 0;
  });
  return added ? `the narrowed command adds a ${added.kind} (${added.text}) the plan gate does not have` : null;
}

// Whether the user's narrowing decision for `cmd` is the latest word: it comes after the last verdict.
// `entries` are the task's ledger lines in file order; a findings file with no verdict closes nothing.
export function narrowingDecided(entries, task, cmd) {
  const decision = narrowDecision(task, cmd);
  const verdict = entries.findLastIndex((e) => e.event === "review-verdict" && !isNoVerdict(e.outcome));
  const decided = entries.findLastIndex((e) => e.event === "user-decision" && e.outcome.endsWith(decision));
  return decided > verdict;
}
