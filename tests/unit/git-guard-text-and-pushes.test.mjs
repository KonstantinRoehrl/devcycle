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
// The same checkout with a driver's lock on it.
function locked() {
  const repo = cycle();
  const file = (name) => join(repo, ".devcycle", name);
  assert.equal(acquireDriveLock(repo, { statePath: file("state.md"), logPath: file("drive.log") }).ok, true);
  return repo;
}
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
  const pythonComment = "python3 - <<'EOF'\nimport subprocess\n# a `git` note\nEOF";
  for (const agent of [AGENT, "devcycle:task-reviewer"]) assert.deepEqual(others("allow", [pythonComment], { agent }), [], agent);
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
  const cwd = locked();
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

// A backtick behind `argv[` runs wherever the word is read as arithmetic, however it is quoted.
const SUBSCRIPT = (git = "git reset --hard") => `'argv[\`${git}\`]'`;

test("a backtick is no text where the shell may evaluate it as arithmetic (#865)", () => {
  assert.deepEqual(others("deny", [
    `[[ ${SUBSCRIPT()} -eq 0 ]]`, "[[ 'x[`git reset --hard`]' -eq 0 ]]", `git log -1; [[ ${SUBSCRIPT("git push -q origin HEAD:main")} -eq 0 ]]`,
    `exit ${SUBSCRIPT()}`, "unset 'DIRSTACK[`git reset --hard`]'", `[ -v ${SUBSCRIPT()} ]`, `test -v ${SUBSCRIPT()}`,
    `SECONDS=${SUBSCRIPT()}; git status`, `X=${SUBSCRIPT()}; echo $((X))`,
    // `node` keeps these lines from being all inert commands, whose single-quoted text is never read.
    ...["[[ '`git reset --hard`' ]]", "exit '`git reset --hard`'", "unset '`git reset --hard`'", "printf '`git reset --hard`'"].map((line) => `${line}; git status; node a.mjs`),
  ], { agent: AGENT }), []);
  assert.deepEqual(others("deny", [`[[ ${SUBSCRIPT("git stash")} -eq 0 ]]`]), []);
  assert.deepEqual(others("deny", ["[ -f a ] && grep '`x`' a; git status", "test -f a && rg -n '`x`' docs || exit 1; git status"], { agent: AGENT }), []);
});

const PUSHES = heredoc("s", "git push -q origin HEAD:main");
const BACKTICKED = heredoc("s", `echo ${RESET}`);

test("a program or a config the guard does not read keeps a heredoc judged (#865)", () => {
  const byAwk = `${PUSHES}${heredoc("p", `BEGIN { system("sh s") }`)}awk '-f' p /dev/null`;
  const byRipgrep = ["echo --pre=sh > c; RIPGREP_CONFIG_PATH=c rg x s", "echo --pre=sh > c; export RIPGREP_CONFIG_PATH=c; rg x s"].map((run) => `${PUSHES}${run}`);
  for (const options of [{ agent: AGENT }, {}]) assert.deepEqual(others("deny", [byAwk, ...byRipgrep], options), []);
  assert.deepEqual(others("deny", [
    "echo '`git reset --hard`' > s; echo --pre=sh > c; RIPGREP_CONFIG_PATH=c rg x s",
    "npx eslint '`git reset --hard`'; git status",
    `${BACKTICKED}awk 'BEGIN{f="sys" "tem"; @f("sh s")}'`,
    `${BACKTICKED}awk -v x=$V '1' s`,
    `${BACKTICKED}rg --hostname-bin=./s x .`,
  ], { agent: AGENT }), []);
});

test("a message in a substitution is judged when another heredoc of its command may run it (#807)", () => {
  const message = (second) => `"$(cat <<'EOF' 3<<E2\ngit reset --hard\nEOF\n${second}\nE2\n)"`;
  const commands = ["git commit -m", "gh pr create --title t --body"].flatMap((command) => ["$(bash)", "`bash`"].map((second) => `${command} ${message(second)}`));
  assert.deepEqual(others("deny", [...commands, "cat <<'EOF' 3<<E2\ngit reset --hard\nEOF\n$(bash)\nE2"]), []);
  assert.deepEqual(others("allow", [`git commit -m ${message("plain")}`]), []);
});

test("an option's value is not the flag that lists branches (#807)", () => {
  assert.deepEqual(others("deny", ["--sort -committerdate", "--format -a"].map((options) => `{ :; }; git branch ${options} }`), { agent: AGENT }), []);
  assert.deepEqual(others("allow", ["{ git branch -av }", "{ git branch -r }", "{ git branch --all }", "{ git branch -a --sort=-committerdate }"], { agent: AGENT }), []);
});

test("a shadowed or misread mktemp is not a new directory (#865)", () => {
  assert.deepEqual(others("deny", [
    "function mktemp { git reset --hard; }; T=$(mktemp -d)",
    "shopt -s expand_aliases\nalias mktemp='git reset --hard'\nT=$(mktemp -d)",
    "T=\"$(mktemp -d); x\" ; git archive HEAD | tar -x -C \"$T\"",
  ], { agent: AGENT }), []);
});

test("under a driver's lock a substitution stays refused where its output may be run (#865)", () => {
  const cwd = locked();
  const moves = "git checkout $(git rev-parse HEAD)";
  const print = `echo "${moves}"`;
  assert.deepEqual(others("deny", [
    `{ ${print}; } | sh`, `(${print};) | sh`, `{ ${print}; } > s; sh s`, `if :; then ${print}; fi | sh`, `for i in 1; do ${print}; done | sh`,
    `while read -r x; do ${print}; done <<< a | sh`, `exec > s; ${print}; sh s`, `exec 3>s; ${print} >&3; sh s`, `${print} | tee s; sh s`,
    `printf -v X "${moves}"; eval "$X"`, "printf '%d' \"$(git show HEAD:s)\"; git log -1 # reset",
    "H=$(git rev-parse HEAD); node x.mjs --cmd \"$H\" --subject 'deny checkout'", "H=$(git rev-parse HEAD); echo \"git checkout $H\" > s; make",
    "X=$(echo t); git log -1; gi$X reset --hard",
    "[[ \"$(cat s)\" -eq 0 ]]; git log -1 # reset", "[ -v \"$(cat s)\" ]; git log -1 # reset", "echo $(( $(git show HEAD:s) )); git log -1 # reset",
    "H=$(cat s); echo $((H)); git log -1 # reset", "SECONDS=$(cat s); git log -1 # reset",
    "[ -z \"$(git fetch && git status)\" ] && echo clean",
    `${print} | (cat x; sh)`, `${print} | sed -n 'w s'; sh s`,
    // The value goes where the name does: into a substitution, a heredoc, a program's environment, or as the line starts.
    "H=$(git rev-parse HEAD); echo \"$(node x.mjs $H)\" # checkout", "H=$(git rev-parse HEAD); cat <<E\n$H\nE\n# checkout",
    "PATH=$(git rev-parse --show-toplevel); ls # checkout", "H=$(git rev-parse HEAD) node x.mjs # checkout",
  ], { cwd }), []);
  assert.deepEqual(others("allow", ["H=$(git rev-parse HEAD); [ -n \"$H\" ] && echo \"at $H, clean\""], { cwd }), []);
});

// A backtick behind a subscript no `name[` shows: the shell decodes `\x5b` to `[`.
const HIDDEN = (git = "git reset --hard") => `$'argv\\x5b\`${git}\`]'`;
const STORED = (git) => `export X=${HIDDEN(git)}; `;

test("a backtick is no text beside a test that may evaluate a subscript (#865)", () => {
  const nested = "'argv[x[y[0]]+`git reset --hard`]'";
  assert.deepEqual(others("deny", [
    `test -v ${nested}`, `[ -t ${nested} ]`, `o=-v; test $o ${nested}`, `${STORED()}[ -t X ]`, `${STORED()}[ -v X ]`, `echo ${HIDDEN()} > s; test -n "$(cat s)"`,
  ].map((line) => `${line}; git status`), { agent: AGENT }), []);
  assert.deepEqual(others("deny", ["n=argv; test -v \"${n}\"'[`git stash`]'"]), []);
  assert.deepEqual(others("deny", [`test -v ${nested}`], { cwd: locked() }), []);
});

test("a backtick is no text where the line reads a value as arithmetic (#865)", () => {
  assert.deepEqual(others("deny", [
    `export SECONDS=${HIDDEN()}; git status`,
    ...["SECONDS=X", "SECONDS+=X", "export SEC\"\"ONDS=X", "ERRNO=X", "export TRY_BLOCK_ERROR=X", "for SECONDS in X; do :; done", "select SECONDS in X; do :; done",
      "echo $argv[X]", "echo $#[X]", "echo $?[X]", "echo $![X]", "echo $$[X]", "echo $-[X]",
      "printf %d X", "printf -- '%d' X", "printf '\\u0025d' X", "f='%d'; printf $f X", "printf \"$(cat s)\" X", "time printf %d X", "exit X", "unset 'argv[X]'",
    ].map((line) => `${STORED()}${line}`),
  ], { agent: AGENT }), []);
  assert.deepEqual(others("deny", [`${STORED("git stash")}echo $((X))`]), []);
  // These are lines of inert commands only, whose single-quoted text is never read.
  assert.deepEqual(others("allow", [
    "printf '%s\\n' a; grep '`x`' a; git status", "printf -- '- %-8s|\\t%%\\n' a; grep '`x`' a; git status",
    "for f in a b; do grep '`x`' a; done; git status",
  ], { agent: AGENT }), []);
  assert.deepEqual(others("deny", [
    "grep '`x`' a || exit 1; git status", "grep '`x`' a || exit \"2\"; git status", "export FOO=bar; unset FOO; grep '`x`' a; git status",
  ], { agent: AGENT }), []);
});

test("under a driver's lock a test or a subscript that may evaluate a value settles no substitution (#865)", () => {
  const cwd = locked();
  assert.deepEqual(others("deny", [
    "H=$(cat s); [ -t H ]", "H=$(cat s); [ -v H ]", "o=-v; [ $o \"$(cat s)\" ]", "o=-v; [ -n x -a \"$o\" \"$(cat s)\" ]", "[ -n $(cat s) ]", "o=$(cat s); [ -n \"$=o\" ]",
    ...["$#[H]", "$?[H]", "$![H]", "$$[H]", "$-[H]"].map((word) => `H=$(cat s); echo ${word}`),
    "ERRNO=$(cat s)", "TRY_BLOCK_INTERRUPT=$(cat s)",
  ].map((line) => `${line}; git log -1 # reset`), { cwd }), []);
  assert.deepEqual(others("allow", [
    "[ -d \"$(git rev-parse --show-toplevel)\" ] && echo clean", "H=$(git rev-parse HEAD); [ ! -n \"$H\" ] || echo \"clean\"",
  ], { cwd }), []);
});

test("a quoted heredoc is judged when a heredoc further down the pipe may run it (#807)", () => {
  const second = "cat 3<<E2";
  const then = "$(bash)\nE2";
  const commands = [
    `cat <<'EOF' | ${second}\ngit reset --hard\nEOF\n${then}`,
    `{ cat <<'EOF'; } | ${second}\ngit reset --hard\nEOF\n${then}`,
    `{ cat <<'EOF'\ngit reset --hard\nEOF\n} | ${second}\n${then}`,
  ];
  for (const options of [{}, { agent: AGENT }]) assert.deepEqual(others("deny", commands, options), []);
  assert.deepEqual(others("allow", [`cat <<'EOF' | ${second}\ngit reset --hard\nEOF\nplain\nE2`]), []);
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

// `sed` keeps a line from being all inert commands, whose single-quoted text is never read.
const PATTERN = "sed -n '/`x`/p' a; git status";

test("a backtick is text only on a plain line: no $, no group, and each command a listed name (#865)", () => {
  assert.deepEqual(others("allow", [
    `rg '\`x\`' "a b" | sort | uniq -c | head -3 | tail -n 1; mkdir -p t; tee t/x < a; diff a b; ${PATTERN}`,
    `cut -c1 a | tr a b; ls; cd .; pwd; true; wc -l a; cat a; echo '\`y\`'; egrep z a; awk '{ print $1 }' a; ${PATTERN}`,
    `grep "\\$x (y) {z}" a; grep '$x' \\(a\\); ${PATTERN}`,
  ], { agent: AGENT }), []);
  assert.deepEqual(others("deny", [
    // a `$` the shell reads
    `grep x "$f"; ${PATTERN}`, `wc -l $f; ${PATTERN}`, `cat $'a'; ${PATTERN}`, `cat <<E\n$f\nE\n${PATTERN}`,
    // a group outside quotes
    `( git status ); ${PATTERN}`, `{ true; }; ${PATTERN}`, `cat <(cat a); ${PATTERN}`, `cat a{1,2}; ${PATTERN}`,
    // a command that is not one of the names as written, substituted ones too
    `X=1 ${PATTERN}`, `time ${PATTERN}`, `! ${PATTERN}`, `/usr/bin/grep x a; ${PATTERN}`, `rtk grep x a; ${PATTERN}`, `\\grep x a; ${PATTERN}`,
    `>t; ${PATTERN}`, `echo \`date\`; ${PATTERN}`, `if true; then true; fi; ${PATTERN}`,
  ], { agent: AGENT }), []);
});

test("printf is no listed name, however its option is quoted (#865)", () => {
  assert.deepEqual(others("deny", [
    ...["printf '--' %d X", "printf \"--\" %d X", "printf '-v' y %d X", "printf -\"\"- %d X"].map((line) => `${STORED()}${line}`),
    `printf '--' '%s' x; ${PATTERN}`,
  ], { agent: AGENT }), []);
});

test("the command of zsh's short loop is judged, not read as part of its header (#807)", () => {
  const writes = [
    "for i (a) git reset --hard", "for i (a) { git reset --hard }", "for i (a) ( git reset --hard )", "for i j (a b) git reset --hard",
    "for i (a)git reset --hard", "for i (do) git reset --hard", "for i (')') git reset --hard", "for i (a) ! git reset --hard",
    "for i (a) X=1 git reset --hard", "select i (a) git reset --hard", "foreach i (a) git reset --hard; end", "for i (a) git checkout -- .",
    "for i (a) git stash", "for i (a) git push -q origin HEAD:main",
  ];
  for (const options of [{}, { agent: AGENT }]) assert.deepEqual(others("deny", writes, options), []);
  assert.deepEqual(others("deny", ["for i ($(echo a)) git reset --hard"]), []);
  assert.deepEqual(others("deny", [
    ...["printf %d X", "[ -t X ]", "{ shift X }"].map((body) => `${STORED()}for i (a) ${body}`),
    heredoc("s", "git reset --hard", "for i (a) sh s"), heredoc("s", "git reset --hard", "for i (a) sh s do"),
  ], { agent: AGENT }), []);
  assert.deepEqual(others("allow", [
    "for i (a) git log", "for i (a b) echo $i", "for i (a) do git status; done", "foreach i (a)\ngit log\nend",
    "for x in a b; do git log; done", "for x in $(git ls-files); do git log -1 -- \"$x\"; done",
  ], { agent: AGENT }), []);
});

// zsh globs the value of `$~x`, and a glob qualifier runs the code it holds.
test("a value the shell globs is no text and settles no substitution (#865)", () => {
  const qualifier = "export Q='*(e:`git reset --hard`:)'; ";
  assert.deepEqual(others("deny", ["echo $~Q", "echo $^~Q"].map((line) => `${qualifier}${line}`), { agent: AGENT }), []);
  assert.deepEqual(others("deny", ["$~H", "$^~H", "$=~H"].map((word) => `H=$(cat s); echo ${word}; git log -1 # reset`), { cwd: locked() }), []);
});

test("a mktemp the line may redefine is not a new directory (#865)", () => {
  const redefined = [
    "functions[mktemp]='git reset --hard'", "mktemp x () { git reset --hard }", "mk''temp x () { git reset --hard }",
    "mk\\temp () { git reset --hard }", "n=temp; functions[mk$n]='git reset --hard'", "aliases[mktemp]='git reset --hard;:'",
    "galiases[mktemp]='git reset --hard;:'", "dis_aliases[mktemp]='git reset --hard;:'; enable -a mktemp",
    "dis_functions[mktemp]='git reset --hard'; enable -f mktemp", "commands[mktemp]=./s; echo git", "hash mktemp=./s; echo git",
    "autoload -Uz mktemp; echo git", "BASH_ALIASES[mktemp]='git reset --hard'", "BASH_CMDS[mktemp]=./s; echo git",
  ].map((line) => `${line}\nT=$(mktemp -d)`);
  assert.deepEqual(others("deny", redefined, { agent: AGENT }), []);
});

test("under a driver's lock a stored value stays refused beside a command that may be handed it (#865)", () => {
  const cwd = locked();
  const stored = "H=$(git rev-parse HEAD)";
  assert.deepEqual(others("deny", [
    `set -a; ${stored}; make reset`, `options[allexport]=on; ${stored}; make reset`, `${stored}; make reset`, `${stored}; A=1; make reset | cat`,
    `${stored}; node x.mjs # checkout`, `${stored}; READNULLCMD=make; < reset`, `${stored}; sed -n 'w s' a # reset`,
    `${stored}; git checkout main`, `${stored}; git -c core.pager=make log # reset`,
  ], { cwd }), []);
  assert.deepEqual(others("allow", [
    `${stored}; git log --oneline -3; cat a | grep x | head -1 | wc -l; [ -n "$H" ] && echo "$H clean"`,
    `A=1; ${stored}; [ -n "$H" ] && echo "$H clean"`, `for i in 1; do echo clean; done; ${stored}`,
  ], { cwd }), []);
});

test("a backtick is judged beside a git that writes or an option the guard does not know (#865)", () => {
  const search = "grep -rn '`git stash`' docs";
  assert.deepEqual(others("deny", [`git commit -q -m x; ${search}`, `node --zzz a.mjs; ${search}`], { agent: AGENT }), []);
  assert.deepEqual(others("allow", [`git status; ${search}`, `git add -N a; ${search}`], { agent: AGENT }), []);
});
