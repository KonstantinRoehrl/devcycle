// What the merge question needs beside readiness: the method and subject on offer, what a merge can start,
// what the user may not know about this checkout, and the line that merges.
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { isProtectedBranch } from "../../scripts/branch-names.mjs";
import { releasingSubjects } from "../../scripts/bump-version.mjs";
import { gitIn } from "../core/git.mjs";
import { STATE_FILE } from "../core/pure/devcycle-paths.mjs";
import { recordedValue, stateWord } from "../core/pure/state-field.mjs";
import { Refusal } from "./command-line.mjs";
import { quoted } from "./declared-steps.mjs";
import { commitOf, cycleState } from "./merge-state.mjs";
import { ghJson, repoOf } from "./pull-request.mjs";

const WORKFLOWS = ".github/workflows";
const WORKFLOW_FILE = /^\.github\/workflows\/[^/]+\.ya?ml$/;
const NO_MERGE_EVENTS = new Set(["schedule", "workflow_dispatch", "workflow_call", "repository_dispatch", "merge_group"]);

// One line of the Conventional Commit form, with a text after the type.
export const validSubject = (subject) =>
  !/\p{Cc}/u.test(subject) && releasingSubjects([subject]).length === 1 && /: .*\S/.test(subject);

export const offeredSubject = (title, number) => (validSubject(title) ? `${title} (#${number})` : null);

// Between two long-lived branches a squash would leave them apart for good, so a merge commit comes first.
export function offeredMethod(checkout, { base, head, crossRepository }, methods) {
  const longLived = !crossRepository && isProtectedBranch(checkout, base) && isProtectedBranch(checkout, head);
  const order = longLived ? ["merge", "squash", "rebase"] : ["squash", "merge", "rebase"];
  return order.find((method) => methods.includes(method));
}

export function mergeLine({ repo, number, method, headOid, subject }) {
  const words = ["gh", "pr", "merge", String(number), "--repo", repo, `--${method}`, "--match-head-commit", headOid];
  return [...words, ...(subject ? ["--subject", subject] : [])].map(quoted).join(" ");
}

function git(checkout, args) {
  const result = gitIn(checkout, args, { maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Refusal(`git ${args[0]} failed: ${result.stderr.trim().split(/\r?\n/).pop()}`);
  return result.stdout;
}

const workflowsAt = (checkout, ref) =>
  git(checkout, ["ls-tree", "-r", "--name-only", "-z", ref, "--", WORKFLOWS]).split("\0").filter((path) => WORKFLOW_FILE.test(path));

// The lines of a top-level key, quoted or not, without comment lines.
function topBlock(lines, key) {
  const opening = new RegExp(`^(["']?)${key}\\1\\s*:`);
  const start = lines.findIndex((line) => opening.test(line));
  if (start === -1) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^[^\s#-]/.test(line));
  return [lines[start], ...(end === -1 ? rest : rest.slice(0, end))].filter((line) => line.trim() && !/^\s*#/.test(line));
}

const word = (text) => text.replace(/\s+#.*$/, "").trim().replace(/^(["'])(.*)\1$/, "$2");

// The events an `on` block names, or none where it cannot be read.
function eventsOf([opening, ...nested]) {
  if (opening === undefined) return [];
  const inline = word(opening.slice(opening.indexOf(":") + 1));
  if (inline.startsWith("[")) return inline.endsWith("]") ? inline.slice(1, -1).split(",").map(word).filter(Boolean) : [];
  if (inline) return [inline];
  const indentOf = (line) => line.length - line.trimStart().length;
  const indent = Math.min(...nested.map(indentOf));
  return nested.filter((line) => indentOf(line) === indent).map((line) => word(line.trim().replace(/^-\s*/, "").split(":")[0]));
}

function startedByNoMerge(block) {
  const events = eventsOf(block);
  const namesClosed = /\bclosed\b/.test(block.join("\n"));
  return events.length > 0 && events.every((event) => NO_MERGE_EVENTS.has(event) || (event.startsWith("pull_request") && !namesClosed));
}

function workflowAt(checkout, ref, path) {
  const lines = git(checkout, ["show", `${ref}:${path}`]).split(/\r?\n/);
  const on = topBlock(lines, "on");
  const [named] = topBlock(lines, "name");
  const name = (named && word(named.slice(named.indexOf(":") + 1))) || posix.basename(path);
  const show = ["git", "show", `${ref}:${path}`].map(quoted).join(" ");
  return { path, ref, name, on: on.join("\n"), show, runs: !startedByNoMerge(on) };
}

// The workflows a merge into the base can start: the base's files, with those the pull request changed taken
// from its head. Where both sides changed one, neither copy is the merged file, so both are listed.
export function startsOfMerge(checkout, { base, headOid }) {
  const baseRef = `origin/${base}`;
  const mergeBase = git(checkout, ["merge-base", baseRef, headOid]).trim();
  const changedBy = (ref) => new Set(git(checkout, ["diff", "--name-only", "--no-renames", "-z", mergeBase, ref, "--", WORKFLOWS]).split("\0"));
  const [byPull, byBase] = [changedBy(headOid), changedBy(baseRef)];
  const [inBase, inHead] = [new Set(workflowsAt(checkout, baseRef)), new Set(workflowsAt(checkout, headOid))];
  const refsOf = (path) => {
    if (!byPull.has(path)) return inBase.has(path) ? [baseRef] : [];
    if (!inHead.has(path)) return [];
    return byBase.has(path) && inBase.has(path) ? [headOid, baseRef] : [headOid];
  };
  return [...new Set([...inBase, ...inHead])].sort().flatMap((path) => {
    const copies = refsOf(path).map((ref) => workflowAt(checkout, ref, path));
    return copies.some((copy) => copy.runs) ? copies.map(({ runs, ...copy }) => copy) : [];
  });
}

export const oddSubjects = (checkout, { base, headOid }) =>
  git(checkout, ["log", "--no-merges", "--format=%s", `origin/${base}..${headOid}`]).split(/\r?\n/).filter((subject) => subject && !validSubject(subject));

// A fork's `main` or `dev` is another repo's branch, and no cycle commits to the one of that name here.
const forkOfProtected = (checkout, { head, crossRepository }) => crossRepository && isProtectedBranch(checkout, head);

// Commits of the local branch that the pull request lacks. A fork's feature branch is no exception: git cannot
// tell its rebased branch from another one of that name. Those of the base count only when there is nothing else,
// since cycleState keeps the cycle open over them too.
export function unpushed(checkout, pull) {
  const { base, head, headOid } = pull;
  if (forkOfProtected(checkout, pull)) return 0;
  const tip = commitOf(checkout, `refs/heads/${head}`);
  if (!tip) return 0;
  const count = (...without) => Number(git(checkout, ["rev-list", "--count", tip, `^${headOid}`, ...without]).trim());
  return count(`^origin/${base}`) || count();
}

// The open pull request the base is the head of, which this merge would add to.
export function stackedOn(checkout, { base }) {
  const args = ["pr", "list", "--state", "open", "--head", base, "--json", "number,isCrossRepository", "--repo", repoOf(checkout).full];
  const answer = ghJson(checkout, args);
  if (!answer.ok) throw new Refusal(answer.reason);
  return answer.data.find((pull) => !pull.isCrossRepository)?.number ?? null;
}

// The stage of this checkout's cycle when its branch has the head's name, a fork's head too, and it is not done.
export function unfinishedStage(checkout, pull) {
  const state = join(checkout, ".devcycle", STATE_FILE);
  if (!existsSync(state)) return null;
  const text = readFileSync(state, "utf8");
  if (recordedValue(text, "branch") !== pull.head) return null;
  // `unpushed` is 0 there, so the question may name only a cycle that the merge does close.
  if (forkOfProtected(checkout, pull) && cycleState(checkout, pull)?.status !== "todo") return null;
  const stage = stateWord(text, "stage");
  return stage === "done" ? null : stage;
}
