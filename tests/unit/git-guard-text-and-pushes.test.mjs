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

// The question's own words, without the echo of the command.
const question = (command, options) => judge(command, options).reason.split(" command: ")[0];
const DESTROYING = [
  ["git push --force origin feat/x", /remote `origin`, branch `feat\/x`\), which overwrites the branch `feat\/x` there, so commits others pushed to it are lost/],
  ["git push -fu origin feat/x", /overwrites the branch `feat\/x`/],
  ["git push origin +feat/x", /overwrites the branch `feat\/x`/],
  ["git push --force-with-lease origin +feat/x", /overwrites the branch `feat\/x`/],
  ["git push --force-with-lease --force origin feat/x", /overwrites the branch `feat\/x`/],
  ["git push --force", /overwrites the branch `feat\/thing`/],
  ["git push --force origin HEAD", /overwrites the branch `feat\/thing`/],
  ["git push --repo=origin -f feat/x", /overwrites the branch `feat\/x`/],
  ["git push origin :feat/x", /deletes the branch `feat\/x` there, with every commit only it holds/],
  ["git push --delete origin feat/x", /deletes the branch `feat\/x`/],
  ["git push -d origin feat/x", /deletes the branch `feat\/x`/],
  ["git push --force-with-lease origin :feat/x", /deletes the branch `feat\/x`/],
  ["git push --prune origin feat/x", /deletes every branch there that has no local counterpart/],
  ["git push --force origin v1.0.0", /tag `v1\.0\.0`\), which moves the tag `v1\.0\.0` if it is there already, so what it pointed at is lost/],
  ["git push origin :refs/tags/v1", /deletes the tag `v1` there/],
  ["git push --force-with-lease origin v1.0.0", /moves the tag `v1\.0\.0`/],
  ["git push --force-with-lease origin tag v9", /moves the tag `v9`/],
  ["git push --tags --force origin", /moves every tag there that differs/],
];

test("a push that can destroy published work asks the user, and names what is lost (#867)", () => {
  const cwd = cycle();
  sh("git", ["tag", "v1.0.0"], { cwd });
  for (const [command, says] of DESTROYING) {
    assert.equal(judge(command, { cwd }).decision, "ask", command);
    assert.match(question(command, { cwd }), says, command);
    assert.doesNotMatch(question(command, { cwd }), /gitPolicy/, command);
  }
  assert.deepEqual(others("ask", ["sh -c 'git push --force origin feat/x'", "out=$(git push -f origin feat/x)", "git push origin feat/x && git push origin :feat/y"], { cwd }), []);
  assert.deepEqual(others("deny", DESTROYING.map(([command]) => command), { cwd, agent: AGENT }), []);
});

test("a push git itself stops from destroying anything asks nothing new (#867)", () => {
  const cwd = cycle();
  sh("git", ["tag", "v1.0.0"], { cwd });
  assert.deepEqual(others("allow", [
    "git push origin feat/x", "git push -u origin feat/x", "git push --force-with-lease origin feat/x", "git push --force-with-lease=feat/x:abc origin feat/x", "git push --force --no-force origin feat/x",
    "git push origin v1.0.0", "git push origin refs/tags/v1", "git push --tags origin", "git push --follow-tags origin feat/x", "git push --force-if-includes origin feat/x", "git push -o f origin feat/x", "git push -ofd origin feat/x",
    "git commit -m 'git push --force origin feat/x'", "echo 'git push --force origin feat/x'",
  ], { cwd }), []);
  assert.deepEqual(others("deny", ["git push --force origin main", "git push origin +dev", "git push origin :main", "git push --force-with-lease origin main"], { cwd }), []);
});

test("under local-commits-only the question keeps its reason and adds what is lost (#867)", () => {
  const cwd = cycle("local-commits-only");
  assert.match(question("git push --force origin feat/x", { cwd }), /gitPolicy is local-commits-only.*overwrites the branch `feat\/x`/);
  assert.doesNotMatch(question("git push origin feat/x", { cwd }), /which/);
});

test("an unattended session is refused what a user would be asked, and told to report it (#867)", () => {
  const env = { DEVCYCLE_DRIVE_TOKEN: "t" };
  const local = cycle("local-commits-only");
  for (const [command, options] of [["git push --force origin feat/x", { env }], ["git push origin :feat/x", { env }], ["git push origin feat/x", { env, cwd: local }], ["gh pr create --fill", { env, cwd: local }]]) {
    const { decision, rule, reason } = judge(command, options);
    assert.deepEqual([decision, rule], ["deny", "unattended-push"], command);
    assert.match(reason, /has nobody to ask.*Leave it undone and report it/, command);
  }
  assert.deepEqual(others("allow", ["git push origin feat/x", "git push --force-with-lease origin feat/x"], { env }), []);
});
