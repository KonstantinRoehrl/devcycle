// The git guard's reading of text and of pushes (#807, #865, #867): what gets past it no more, which text and which
// paths it no longer takes for commands, and the pushes it puts to the user. Judged in this process by `judgeCall`,
// with the environment each case sets and never the one of the session that runs the suite.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { judgeCall } from "../../hooks/block-destructive-git.mjs";
import { acquireDriveLock } from "../../scripts/drive-lock.mjs";
import { makeRepo, PLUGIN_DIR, sh, writeInto } from "./helpers.mjs";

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

const RESET = "`git reset --hard`";
const JS = "import { execSync } from 'node:child_process';";

test("a backtick the shell never runs is text where nothing on the line runs text (#865)", () => {
  assert.deepEqual(others("allow", [
    "git show HEAD:a.md | grep -n \"^| \\`ask\\`\"",
    "git status --short; node -e 'console.log(`x`)'",
    "git log | sed 's/`x`/y/'; node a.mjs",
    "rg -n '`git stash`' docs; git status",
    "awk '/`x`/' a.md; git status",
    heredoc("n.md", `never ${RESET}`, "rg never n.md"),
    heredoc("p.mjs", `${JS}\nexecSync('git init x'); console.log(\`done \${1}\`);`, "node p.mjs"),
    "python3 - <<'EOF'\nimport subprocess\nsubprocess.run(['git', 'init'])\nprint('`x`')\nEOF",
  ], { agent: AGENT }), []);
  assert.deepEqual(others("allow", [heredoc("n.md", "never `git stash`", "rg never n.md")]), []);
});

test("a backtick is no text where something may run it (#865)", () => {
  assert.deepEqual(others("deny", [
    heredoc("Makefile", `all:\n\techo ${RESET}`, "make"), heredoc("a.pl", `print ${RESET};`, "perl a.pl"), heredoc("a.rb", `puts ${RESET}`, "ruby a.rb"), heredoc("a.php", `<?php ${RESET};`, "php a.php"),
    ...["sh s", "./s", ". ./s", "timeout 5 bash s", "cat s | sh", "ls s | xargs sh", "rg --pre sh x s", "awk '{ system($0) }' s", "awk '{ print | \"sh\" }' s", "awk -f p.awk s", "sed e s", "GIT_PAGER=./s git log",
      "node -e 'require(\"child_process\").execSync(\"sh s\")'"].map((run) => heredoc("s", `echo ${RESET}`, run)),
    `${heredoc("s", `echo ${RESET}`)}${heredoc("r.mjs", `${JS}\nexecSync('sh s')`, "node r.mjs")}`,
    heredoc("p.mjs", `${JS}\nexecSync(${RESET});`, "node p.mjs"), heredoc("p.mjs", `${JS}\n// ${RESET}`, "sh p.mjs"),
    ...["trap '`cat s`' EXIT", "alias x='`cat s`'; x", "eval '`cat s`'", "su -c '`cat s`'", "node x.mjs '`cat s`'", "python3 x.py '`cat s`'", "npx x '`cat s`'", "perl -e 'print `cat s`'", "make '`cat s`'",
      "echo '`cat s`' | sh", "echo '`cat s`' > t; sh t", "echo '`cat s`' | node run.mjs", "sed 's/a/`cat s`/e' f", "echo '`x`' `git reset --hard`", "echo '`x`' \"`git reset --hard`\"", "trap '$(cat s)' EXIT"].map((line) => `${line}; git status`),
  ], { agent: AGENT }), []);
});

test("a new temporary directory is read as a path (#865)", () => {
  const unpack = (value) => `T=${value} && git archive HEAD | tar -x -C "$T"`;
  assert.deepEqual(others("allow", ["$(mktemp -d)", "\"$(mktemp -d)\"", "$(mktemp -d /private/tmp/x.XXXX)", "\"$(mktemp -d '/tmp/x.XXXXXX')\""].map(unpack), { agent: AGENT }), []);
  assert.deepEqual(others("deny", [
    ...["$(mktemp -d ./x.XXXX)", "$(mktemp -d \"$X\")", "$(mktemp -u)", "$(mktemp -d -p .)", "$(mktemp -d; git reset --hard)", "$(mktemp -d /tmp/$(git reset --hard).XXX)"].map(unpack),
    "T=$(mktemp -d); git archive HEAD | tar -x", "T=$(mktemp -d); git reset --hard", "$(mktemp -d)/git log; git status", "mktemp () { git reset --hard; }; T=$(mktemp -d)",
  ], { agent: AGENT }), []);
});

test("under a driver's lock a substitution that only reads is no reason to refuse a word (#865)", () => {
  const cwd = cycle();
  const file = (name) => join(cwd, ".devcycle", name);
  assert.equal(acquireDriveLock(cwd, { statePath: file("state.md"), logPath: file("drive.log") }).ok, true);
  assert.deepEqual(others("allow", [
    "[ -z \"$(git status --porcelain)\" ] && echo clean", "test -n \"$(git diff --stat)\" || echo 'nothing to reset'",
    "S=$(node stamp.mjs now); git log --oneline -3; echo \"$S clean\"", "echo \"at $(git rev-parse HEAD), clean\"",
  ], { cwd }), []);
  assert.deepEqual(others("deny", [
    "G=$(which git); $G reset --hard", "git $(echo checkout) main", "X=$(echo checkout); git $X main", "[ -z \"$(git checkout main)\" ] && echo x", "[ -z \"$(git status --porcelain)\" ] && git clean -fd",
    "X=$(cat s); $X; git log; echo clean", "X=$(cat s); eval \"$X\"; git log; echo clean", "echo \"git checkout $(git rev-parse HEAD)\" | sh", "echo \"git checkout $(git rev-parse HEAD)\" > s; sh s",
    "node x.mjs --cmd \"$(git rev-parse HEAD)\" --subject 'deny checkout'",
  ], { cwd }), []);
});

test("a refusal names the git to leave out before the substitution beside it (#865)", () => {
  const { rule, reason } = judge("d=$(date); git init /tmp/x", { agent: AGENT });
  assert.equal(rule, "read-only");
  assert.match(reason, /\(init\)/);
  assert.equal(judge("d=$(git config user.name); git log", { agent: AGENT }).rule, "substitution");
});

test("a refusal names a way to write the file that the agent has, and calls it no split (#865)", () => {
  const refused = heredoc("s", "git reset --hard", "sh s");
  const tools = readdirSync(join(PLUGIN_DIR, "agents")).map((file) => [`devcycle:${file.replace(/\.md$/, "")}`, /^tools: (.*)$/m.exec(readFileSync(join(PLUGIN_DIR, "agents", file), "utf8"))[1].split(", ")]);
  const withBash = tools.filter(([, has]) => has.includes("Bash"));
  assert.ok(withBash.some(([, has]) => !has.includes("Write")));
  for (const [agent, has] of withBash) {
    const { reason } = judge(refused, { agent });
    assert.match(reason, has.includes("Write") ? /with the Write tool, or/ : /with a Bash call that holds only the heredoc, or/, agent);
    assert.match(reason, /in its own call, which splits no command\./, agent);
  }
  assert.match(judge(`git log "`, { agent: AGENT }).reason, /run each command in its own call, which splits none\./);
});
