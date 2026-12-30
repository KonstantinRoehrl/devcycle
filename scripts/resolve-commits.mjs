// Resolves several revisions to commit ids, with one git process for all of them unless git stops it.
import { spawnSync } from "node:child_process";

const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
// git reads one name per input line, so a name holding a break would be read as two and shift every
// later answer.
const LINE_BREAK = /[\r\n]/;

// git's answer line for each revision, or null when the process fails.
function batchCheck(revs, cwd) {
  const input = revs.map((rev) => `${rev}^{commit}\n`).join("");
  const git = spawnSync("git", ["cat-file", "--batch-check=%(objectname)"], { cwd, encoding: "utf8", input, windowsHide: true });
  return git.status === 0 ? git.stdout.split("\n") : null;
}

function answersFor(revs, cwd) {
  if (!revs.length) return [];
  const together = batchCheck(revs, cwd);
  if (together) return together;
  // On some names (`main@{999}`, `@{upstream}` with no upstream) git stops the whole process instead of
  // calling them missing, so each is then asked on its own and such a name costs only its own answer.
  return revs.length > 1 ? revs.map((rev) => batchCheck([rev], cwd)?.[0]) : [];
}

// One entry per revision, in order: its commit id, or null when it names no commit or git fails.
export function resolveCommits(revs, { cwd } = {}) {
  const answers = answersFor(revs.filter((rev) => !LINE_BREAK.test(rev)), cwd);
  let next = 0;
  return revs.map((rev) => {
    const answer = LINE_BREAK.test(rev) ? "" : answers[next++];
    return OBJECT_ID.test(answer) ? answer : null;
  });
}
