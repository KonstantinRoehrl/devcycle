// Where devcycle's read-only agents may write with Write or Edit; hooks/answer-recorder.mjs denies the
// rest, in a cycle and outside one. A Bash redirect is not covered.
import { realpathSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

// Only the `devcycle:` spelling is limited, since a bare `task-reviewer` may be a user's own agent.
// `pattern` matches the path below `.devcycle/`; null means the agent writes no file at all.
const LIMITS = new Map([
  ["devcycle:task-reviewer", { pattern: /^findings\/[A-Za-z0-9][\w.-]*-round-\d+\.md$/, form: ".devcycle/findings/<id>-round-<n>.md" }],
  ["devcycle:plan-drafter", { pattern: /^plan-work\/[^/]+\/tasks\/task-\d+\.md$/, form: ".devcycle/plan-work/<run id>/tasks/task-<n>.md" }],
  ["devcycle:red-team-reviewer", null],
  ["devcycle:spec-reviewer", null],
]);

const forwardSlashes = (path) => path.split(sep).join("/");

function realOrPlain(dir) {
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}

// The checkout is not looked up: the path counts when it sits under the `.devcycle` of any folder at or
// above `cwd`, taken as given and with its links resolved.
function isOwnFile(pattern, cwd, path) {
  for (const start of [cwd, realOrPlain(cwd)])
    for (let dir = start, child = null; dir !== child; child = dir, dir = dirname(dir))
      if (pattern.test(forwardSlashes(relative(join(dir, ".devcycle"), path)))) return true;
  return false;
}

export function writeLimitReason({ agentType, cwd, path }) {
  const limit = LIMITS.get(agentType);
  if (limit === undefined) return null;
  if (limit === null)
    return `devcycle: ${agentType} writes no files, so the write to ${forwardSlashes(path)} was refused. Return your result in your report instead.`;
  if (isOwnFile(limit.pattern, cwd, path)) return null;
  return `devcycle: ${agentType} may write only ${limit.form} in this checkout, not ${forwardSlashes(path)}. ` +
    "Write your result to that file and put anything else in your reply.";
}
