// The git guard's reading of text and of pushes (#807, #865, #867): what gets past it no more, which text and which
// paths it no longer takes for commands, and the pushes it puts to the user. Judged in this process by `judgeCall`,
// with the environment each case sets and never the one of the session that runs the suite.
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { judgeCall } from "../../hooks/block-destructive-git.mjs";
import { makeRepo, sh, writeInto } from "./helpers.mjs";

// A checkout on a topic branch in an open cycle.
function cycle(gitPolicy = "open-pr") {
  const repo = makeRepo();
  sh("git", ["switch", "-q", "-c", "feat/thing"], { cwd: repo });
  writeInto(repo, ".devcycle/state.md", `# devcycle state\n- stage: execution\n- knobs: gitPolicy=${gitPolicy}\n`);
  return repo;
}
const CYCLE = cycle();
const AGENT = "devcycle:implementer";
function judge(command, { agent, cwd = CYCLE, env = {} } = {}) {
  return judgeCall({ cwd, tool_input: { command }, ...(agent && { agent_type: agent, agent_id: "a1" }) }, env);
}
// Every command whose verdict is not `decision`, so one failure names them all.
const others = (decision, commands, options) => commands.filter((command) => judge(command, options).decision !== decision);
const heredoc = (file, body, then = "") => `cat > ${file} <<'EOF'\n${body}\nEOF\n${then}`;

test("a } behind an argument is a name to a git that writes the ref it names (#807)", () => {
  const writes = ["git branch }", "git branch -v }", "git tag }", "git symbolic-ref refs/x }"].map((git) => `{ :; }; ${git}`);
  assert.deepEqual(others("deny", writes, { agent: AGENT }), []);
  assert.deepEqual(others("allow", ["{ git log; }", "{ git log }", "{ git branch; }", "{ git branch -a }", "{ git tag -l; }", "(git branch)"], { agent: AGENT }), []);
});

test("a message is judged when another heredoc of its command may run it (#807)", () => {
  const withSecond = (command, second, body) => `${command} <<'EOF' 3<<${second}\ngit reset --hard\nEOF\n${body}\nE2`;
  const reads = ["git commit -F -", "gh pr create --title t --body-file -"];
  assert.deepEqual(others("deny", reads.flatMap((command) => [withSecond(command, "E2", "$(bash)"), withSecond(command, "E2", "`bash`")])), []);
  assert.deepEqual(others("deny", ["git commit -F - 3<<E2 <<'EOF'\n$(bash)\nE2\ngit reset --hard\nEOF"]), []);
  // Nothing is expanded in these, or it is expanded for another command.
  assert.deepEqual(others("allow", reads.flatMap((command) => [withSecond(command, "E2", "plain"), withSecond(command, "'E2'", "$(bash)")])), []);
  assert.deepEqual(others("allow", ["git commit -F - <<'EOF'; cat <<E2\ngit reset --hard\nEOF\n$(date)\nE2"]), []);
});

test("a message naming a stash passes beside a substitution in front of the command (#807)", () => {
  assert.equal(judge(`A=$(date) git commit -m "$(cat <<'EOF'\nfix: say what git stash does\nEOF\n)"`).decision, "allow");
});
