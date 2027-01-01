// The git guard's reading of text and of pushes (#807, #865, #867): what gets past it no more, which text and which
// paths it no longer takes for commands, and the pushes it puts to the user. Judged in this process by `judgeCall`,
// with the environment each case sets and never the one of the session that runs the suite.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { judgeCall } from "../../hooks/block-destructive-git.mjs";
import { acquireDriveLock } from "../../src/execute/drive-lock.mjs";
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
    ...["trap", "su -c", "node x.mjs", "make"].map((run) => `${run} '\`git reset --hard\`'; git status`),
    "echo '`x`' `git reset --hard`; git status", "echo '`x`' \"`git reset --hard`\"; git status",
  ], { agent: AGENT }), []);
});

test("an archive is unpacked into a folder a substitution prints (#865)", () => {
  const unpack = (value) => `T=${value} && git archive HEAD | tar -x -C "$T"`;
  assert.deepEqual(others("allow", ["$(mktemp -d)", "\"$(mktemp -d '/tmp/x.XXXXXX')\"", "$(mktemp -d ./x.XXXX)", "$(mktemp -d \"$X\")", "$(mktemp -d -p .)"].map(unpack), { agent: AGENT }), []);
  assert.deepEqual(others("allow", ["T=$(mktemp -d); (cd $T; ls); echo commands; git log -1", "f=(a b); T=$(mktemp -d /tmp/x.XXX); cp \"${f[@]}\" $T; git log -1"], { agent: AGENT }), []);
  assert.deepEqual(others("deny", [
    ...["$(mktemp -d; git reset --hard)", "$(mktemp -d /tmp/$(git reset --hard).XXX)"].map(unpack),
    "T=$(mktemp -d); git archive HEAD | tar -x", "T=$(mktemp -d); git reset --hard", "$(mktemp -d)/git log; git status", "mktemp () { git reset --hard; }; T=$(mktemp -d)",
  ], { agent: AGENT }), []);
});

test("under a driver's lock a substitution that only reads is no reason to refuse a word (#865)", () => {
  const cwd = locked();
  assert.deepEqual(others("allow", [
    "[ -z \"$(git status --porcelain)\" ] && echo clean", "test -n \"$(git diff --stat)\" || echo 'nothing to reset'",
    "S=$(node stamp.mjs now); git log --oneline -3; echo \"$S clean\"", "echo \"at $(git rev-parse HEAD), clean\"",
    "node x.mjs --cmd \"$(git rev-parse HEAD)\" --subject 'deny checkout'", "H=$(git rev-parse HEAD); node x.mjs --cmd \"$H\" --subject 'deny checkout'", "H=$(git rev-parse HEAD) node x.mjs # checkout",
    "H=$(git rev-parse HEAD); [ \"$H\" = \"$(cat s)\" ] && echo clean", "printf '%s' \"$(date -u)\" >> l.md; git status # checkout",
  ], { cwd }), []);
  assert.deepEqual(others("deny", [
    "G=$(which git); $G reset --hard", "git $(echo checkout) main", "X=$(echo checkout); git $X main", "[ -z \"$(git checkout main)\" ] && echo x", "[ -z \"$(git status --porcelain)\" ] && git clean -fd",
    "$(cat s); git log; echo clean", "eval \"$(cat s)\"; git log; echo clean", "echo \"git checkout $(git rev-parse HEAD)\" | sh", "echo \"git checkout $(git rev-parse HEAD)\" > s; sh s",
    "printf '%s' \"$(date -u)\" >> l.md && git rebase origin/dev",
  ], { cwd }), []);
});

test("a refusal names the git to leave out before the substitution beside it (#865)", () => {
  const { rule, reason } = judge("d=$(date); git init /tmp/x", { agent: AGENT });
  assert.equal(rule, "read-only");
  assert.match(reason, /\(init\)/);
  assert.equal(judge("eval \"$(git config user.name)\"; git log", { agent: AGENT }).rule, "substitution");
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

test("under a driver's lock a git that moves the checkout stays refused in what the line prints (#865)", () => {
  const cwd = locked();
  const moves = "git checkout $(git rev-parse HEAD)";
  const print = `echo "${moves}"`;
  assert.deepEqual(others("deny", [
    `{ ${print}; } | sh`, `(${print};) | sh`, `{ ${print}; } > s; sh s`, `if :; then ${print}; fi | sh`, `for i in 1; do ${print}; done | sh`,
    `while read -r x; do ${print}; done <<< a | sh`, `exec > s; ${print}; sh s`, `exec 3>s; ${print} >&3; sh s`, `${print} | tee s; sh s`,
    `printf -v X "${moves}"; eval "$X"`, "H=$(git rev-parse HEAD); echo \"git checkout $H\" > s; make",
    "[ -z \"$(git fetch && git status)\" ] && echo clean",
    `${print} | (cat x; sh)`, `${print} | sed -n 'w s'; sh s`,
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
const PATTERN = "sed -n '/`git stash`/p' a; git status";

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
test("a backtick is no text in a value the shell globs (#865)", () => {
  const qualifier = "export Q='*(e:`git reset --hard`:)'; ";
  assert.deepEqual(others("deny", ["echo $~Q", "echo $^~Q"].map((line) => `${qualifier}${line}`), { agent: AGENT }), []);
});

test("a command the line redefines as a git is judged where a substitution calls it (#865)", () => {
  const redefined = [
    "function mktemp { git reset --hard; }", "shopt -s expand_aliases\nalias mktemp='git reset --hard'", "functions[mktemp]='git reset --hard'", "mktemp x () { git reset --hard }", "mk''temp x () { git reset --hard }",
    "mk\\temp () { git reset --hard }", "n=temp; functions[mk$n]='git reset --hard'", "aliases[mktemp]='git reset --hard;:'",
    "galiases[mktemp]='git reset --hard;:'", "dis_aliases[mktemp]='git reset --hard;:'; enable -a mktemp",
    "dis_functions[mktemp]='git reset --hard'; enable -f mktemp", "commands[mktemp]=./s; echo git", "hash mktemp=./s; echo git",
    "autoload -Uz mktemp; echo git", "BASH_ALIASES[mktemp]='git reset --hard'", "BASH_CMDS[mktemp]=./s; echo git",
  ].map((line) => `${line}\nT=$(mktemp -d)`);
  assert.deepEqual(others("deny", redefined, { agent: AGENT }), []);
});

test("under a driver's lock a stored value does not make a git that moves the checkout pass (#865)", () => {
  const cwd = locked();
  const stored = "H=$(git rev-parse HEAD)";
  assert.deepEqual(others("deny", [`${stored}; git checkout main`, `${stored}; git -c core.pager=make log # reset`, `${stored}; git reset --hard $H`], { cwd }), []);
  assert.deepEqual(others("allow", [`${stored}; make reset`, `${stored}; git log --oneline -3; echo "$H clean"`, `for i in 1; do echo clean; done; ${stored}`], { cwd }), []);
});

test("a backtick in text that names no git but a reading one passes on any line (#865)", () => {
  assert.deepEqual(others("allow", [
    "F=a.md; grep -n '`ask`' $F; git status", "[ -f a ] && grep '`x`' a || exit 1; git status", "time sed -n '/`x`/p' \"$f\"; ( git status )", "printf '--' '%s' x; grep '`x`' a; git status",
    heredoc("n.md", "ran `git status`, then `make`", "pnpm test"), heredoc("n.md", "a `code` span", "git diff --stat | paste -sd, -"), heredoc("a.pl", "print `git log -1`;", "perl a.pl"),
    // What a file holds is as unseen as in `sh s`.
    "eval '`cat s`'; git status", "echo '`cat s`' > t; sh t; git status",
  ], { agent: AGENT }), []);
});

test("a git that was not read to its end is none that only reads (#865)", () => {
  const scripts = (body) => heredoc("s", body, "sh s");
  assert.deepEqual(others("deny", [
    "git grep `echo -Orm` x", "git -C . grep `echo -Orm` x", "git diff `echo --output`=f", "echo '`'; git grep `echo -Orm` x", "git diff $(cat f)", "git log <(echo x)", "git log --grep=a\"b;c\" $(echo --output=f)", "git grep $'a\\'b;' $(echo -Orm)", "git grep \"a\\\";\" $(echo -Orm)",
    "git grep -e \"a)\" $(echo -Orm) -e x", "git grep -e 'a|b' $(echo -Orm) -e x", "git log --format='%h)' \"$(echo --output)=f\"", "\"git\" \"grep\" $(echo -Orm) x",
    ...["git grep `echo -Orm` x", "x=`git log --grep=\"a;b\" --output=f`", "x=$(git log --grep=\"a)b\" --output=f)", "x=`git log --grep=a\"b;c\" --output=f`", "echo `git log [ab] --output=f`", "echo `\"git\" \"branch\" -D x`"].map(scripts),
  ], { agent: AGENT }), []);
});

test("a substitution that may name what runs keeps the line judged (#865)", () => {
  assert.deepEqual(others("deny", [
    "$(cat s) x; git status", "$(mktemp -d)/git log; git status", "eval \"$(cat s)\"; git status", "timeout 5 sh -c \"$(cat s)\"; git status", "node -e \"$(cat s)\"; git status",
    "rtk $(echo git branch) x", "export $(echo GIT_EXTERNAL_DIFF)=./x; git diff", "declare -x \"$(echo PAGER)=./x\"; git log", "readonly $(echo PAGER)=./x; git log",
    // Read with the substitution cut out, these are a `git log`.
    "sh <<E\n$(echo git branch) log\nE", heredoc("s", "$(echo git branch) log", "sh s"), heredoc("s", "if `echo git branch` log; then :; fi", "sh s"),
    heredoc("s", "eval $(echo git branch) log", "sh s"), heredoc("s", "ls \"$(echo x | xargs git branch)\"", "sh s"), heredoc("s", "$(\necho git branch\n) log", "sh s"), heredoc("Makefile", "all:\n\t$$(echo git branch) log", "make"),
    "echo \"$(git log '-S)' --output=x)\"", "echo $(git fetch) `x`", "echo \"$(echo x | xargs git branch)\"", "echo $(timeout 5 git branch $X)",
    // The shell an unquoted body reaches runs what it escapes.
    "sh <<E\n\\$(echo git branch) x\nE",
    // Quoted, it is still what the command in front prints.
    "sh <<E\n\\$(echo 'git branch') x\nE", heredoc("Makefile", "all:\n\t$$(echo 'git branch') x", "make"), "sh <<'E'\n$(cat <<< 'git branch') x\nE",
    // One level down the same command holds it.
    ...["x=$(eval \"$(cat s)\")", "x=$(sh -c \"$(cat s)\")", "x=$($(cat s))"].map((line) => `git log; ${line}`),
  ], { agent: AGENT }), []);
  assert.deepEqual(others("allow", [
    "for f in $(git ls-files); do wc -l \"$f\"; done", "export D=$(date); git status", "timeout 5 node x.mjs $(cat files); git status",
    "x=\"$(cd \"$(dirname f)\" && pwd)\"; git log", "x=$(( $(wc -l < f) - 1 )); git log",
  ], { agent: AGENT }), []);
});

test("a git with something still open behind its words is none that only reads (#865)", () => {
  const script = (body) => `sh <<'E'\n${body}\nE`;
  assert.deepEqual(others("deny", [
    "sh <<E\ngit grep $(true; echo -Orm) x\nE", heredoc("s", "git grep $(true && echo -Orm) x", "sh s"), script("git grep $(\necho -Orm\n) x"),
    "git log; sh <<E\ngit grep $(true | echo -Orm) x\nE", script("git log $(echo x | sed s/x/--output=f/)"), script("git show HEAD $(echo x | sed s/x/--output=f/)"),
    heredoc("Makefile", "all:\n\tgit grep $(shell echo x | sed s/x/-Orm/) x", "make"),
    heredoc("s", "git grep -e @(a|b) -Orm -e x\necho $(date)", "bash -O extglob s"), heredoc("s", "git grep -e x(a|b) -Orm -e x\necho $(date)", "zsh s"),
    // A default or a replacement writes the option out.
    script("git grep ${X:--Orm} x\necho $(date)"), script("v=x; git grep ${v//x/-Orm} x\necho $(date)"),
  ], { agent: AGENT }), []);
});

test("a substitution handed on by standard input to what may run it keeps the line judged (#865)", () => {
  assert.deepEqual(others("deny", [
    "sh <<< \"$(cat s)\"", "bash -s <<< \"$(cat s)\"", "sh <<E\n$(cat s)\nE", "cat <<E | sh\n$(cat s)\nE", "ssh h <<E\n$(cat s)\nE", "<<< \"$(cat s)\" xargs env",
    "sh < <(cat s)", "{ sh; } <<< \"$(cat s)\"", "node <<E\n$(cat s)\nE", "cat > t <<E\n$(cat s)\nE\nsh t", "x=$(sh <<< \"$(cat s)\")", "<<< \"$(cat s)\" | sh",
  ].map((line) => `git log; ${line}`), { agent: AGENT }), []);
  // Data: no command of the line runs what it is given, or it is what a reading git printed.
  assert.deepEqual(others("allow", ["cat > notes.md <<E\n$(date)\nE", "grep x <<< \"$(cat s)\"", "while read -r f; do wc -l \"$f\"; done < <(git ls-files)"].map((line) => `git log; ${line}`), { agent: AGENT }), []);
  // What an unquoted body escapes is a script only where something may run it.
  assert.equal(judge("sed -n 1p f; cat > n.md <<E\n\\`date\\` as in git log\nE", { agent: AGENT }).decision, "allow");
});

// A quoted heredoc a shell runs: its substitutions are live there, and no reading of the line reports them.
const run = (body, shell = "sh") => `${shell} <<'E'\n${body}\nE`;

test("a git whose command goes on behind the words read is none that only reads (#865)", () => {
  assert.deepEqual(others("deny", [
    // A `]` that closes nothing is an ordinary character to the shell.
    run("git grep -e ] -e x $(echo -Orm)"), run("git grep -e x] -e x $(echo -Orm)"), run("git grep -e ] -e x `echo -Orm`"),
    "cat <<'E' | sh\ngit grep -e ] -e x $(echo -Orm)\nE", run("git grep -e ] -e x $(cat g.txt)"),
    // The quote or backtick in front of the git closes there.
    run("''git grep -e '' -e x $(echo -Orm)"), run("''git grep -e ';' -e x $(echo -Orm)"), run("`true `git grep `\necho -Orm` -e x", "bash"),
    // A quote behind another starts no command, and a string an earlier line opened is split at its line breaks.
    run(": \"$(\"\"git grep -e \";\" -e x $(echo -Orm))\""), run("x='\n''git grep -e x\n'; $x $(echo -Orm)", "bash"),
    run("set -- '\ngit grep -e x\n'; $1 $(echo -Orm)"),
    // A substitution may print what a heredoc holds, to be kept and run with more words.
    run("x=$(cat <<X\ngit grep -e x\nX\n); $x $(echo -Orm)"),
    // A list closes only behind literals that commas part, which no shell runs as a git.
    run("\"git\" \"grep\" \"-e\" \"x\" \"-e\" ] $(echo -Orm)"),
    // In an array or a `${…}` a line break or a separator ends no command.
    run("c=(git grep -e x\n$(echo -Orm)); \"${c[@]}\"", "bash"), "${X=git grep -e x -e ;} $(echo -Orm)",
    // A git kept in a variable, the positional parameters or an alias is run with the words behind its name.
    "set -- git grep -e x; \"$@\" $(echo -Orm)", run("set -- 'git grep -e x'; $1 $(echo -Orm)"), run("x='git grep -e x'; $x $(echo -Orm)", "bash"), run("alias g='git grep -e x'\ng $(echo -Orm)", "bash"),
  ], { agent: AGENT }), []);
  assert.deepEqual(others("allow", [
    run("git log @{u}..HEAD 2>&1\necho $(date)"), run("x=`git log -1`\necho $(date)"), "(cd sub && git log -1); echo $(date)",
    "files=($(git ls-files)); echo $(date)",
  ], { agent: AGENT }), []);
});

test("a substitution that is the command behind a case pattern or a function's name keeps the line judged (#865)", () => {
  assert.deepEqual(others("deny", [
    "case x in x) $(echo git branch) made;; esac", "case x in y) :;; (x)$(echo git branch) made;; esac",
    "f() { $(echo git branch) made; }; f", "f() { $(echo git diff) --output=f.txt; }; f", "function f { $(echo git branch) made; }; f", "f () ( $(echo git branch) made ); f", "function f g {$(echo git branch) made; }; f", "{ : } always { $(echo git branch) made }", "{fd}>log $(echo git branch) made",
    "case x in x) eval \"$(echo git branch) made\";; esac", "sh -c 'case x in x) $(echo git branch) made;; esac'",
    "for i in 1; do case x in x) $(echo git branch) made;; esac; done", "git log; case x in x) $(cat s);; esac",
  ], { agent: AGENT }), []);
  // Written out, such a git passes as it did: no substitution picks it. A quoted `)` heads nothing.
  assert.deepEqual(others("allow", [
    "case x in x) git branch made;; esac", "f() { git branch made; }; f", "echo \"(x) $(date)\"; git log -1", "case $(date) in *) git log -1;; esac",
  ], { agent: AGENT }), []);
});

test("a backtick is judged beside a git that writes or an option the guard does not know (#865)", () => {
  const search = "grep -rn '`git stash`' docs";
  assert.deepEqual(others("deny", [`git commit -q -m x; ${search}`, `node --zzz a.mjs; ${search}`], { agent: AGENT }), []);
  assert.deepEqual(others("allow", [`git status; ${search}`, `git add -N a; ${search}`], { agent: AGENT }), []);
});

// `echo g` names no git, so only where the word stands tells the guard what may run.
const DISGUISED = "$(echo g)it reset --hard";
const NAMED = "$(echo git branch) made";

test("a substitution handed to a command not known to run none of its words keeps the line judged (#865)", () => {
  const handedTo = [
    "trap \"X\" EXIT", "trap -- \"X\" EXIT", "alias g=\"X\"", "X=1 emulate sh -c \"X\"", "xcrun X", "builtin command X", "builtin eval \"X\"", "lockf l X", "ssh-agent X",
    "sandbox-exec -p '(version 1)(allow default)' X", "gtimeout 5 X", "npx X", "uv run X", "pnpm exec X", "bundle exec X", "parallel X ::: a", "compgen -C \"X\" x", "mapfile -c 1 -C \"X\" a <<< HEAD",
    "find . X",
  ];
  assert.deepEqual(others("deny", handedTo.map((line) => `git log; ${line.replace("X", NAMED)}`), { agent: AGENT }), []);
  assert.deepEqual(others("deny", ["git log; unset \"$(echo 'a[$(echo git)]')\""], { agent: AGENT }), []);
  // These read their words or compare them, so what a substitution prints picks nothing.
  assert.deepEqual(others("allow", [
    "echo X", "grep -c x \"X\"", "[ -n \"X\" ]", "test -n \"X\"", "[[ -n \"X\" ]]", "case \"X\" in *) git log;; esac", "function f { echo X; }", "f () { echo X; }",
    "case x in x) echo X;; esac",
  ].map((line) => `git log; ${line.replace("X", "$(echo git log)")}`), { agent: AGENT }), []);
});

test("a command word the shell puts together keeps a substitution behind it judged (#865)", () => {
  const words = ["$1$z", "\"$1\"\"\"", "${1}${9}", "${1:-${2}}", "env $1$9", "$=1", "$argv[1]"];
  const lines = words.map((word) => `set -- git log; ${word} $(echo reset) --hard`);
  for (const options of [{ agent: AGENT }, { cwd: locked() }]) assert.deepEqual(others("deny", lines, options), []);
  assert.deepEqual(others("deny", ["set -- git diff; $1$9 $2 $(echo --output=a.txt)"], { agent: AGENT }), []);
  for (const options of [{}, { agent: AGENT }]) assert.deepEqual(others("deny", ["set -- git stash list; $argv[1,2] $(echo push)"], options), []);
});

test("a `$((` that both shells read as a subshell is no arithmetic (#865)", () => {
  assert.deepEqual(others("deny", [
    `x=$((${DISGUISED}) )`, `x=$(( ${DISGUISED}) )`, `x=$((:; ${DISGUISED}) )`, `x=$((:) || (${DISGUISED}))`, "x=$(($(echo git diff) --output=f.txt) )",
  ].map((line) => `git log -1; ${line}`), { agent: AGENT }), []);
  assert.deepEqual(others("allow", ["x=$(( ($(wc -l < f) + 1) * 2 ))", "x=$(( ($(wc -l < f)) ))"].map((line) => `git log; ${line}`), { agent: AGENT }), []);
});

test("a substitution behind the `]]` of zsh's short form is the command (#865)", () => {
  assert.deepEqual(others("deny", [
    `if [[ -n 1 ]] ${DISGUISED}`, `while [[ -n 1 ]] ${DISGUISED}`, `if [[ -n 1 ]] ${NAMED}`,
  ].map((line) => `git log -1; ${line}`), { agent: AGENT }), []);
});

test("a substitution that is a command in a heredoc run as a script keeps the line judged (#865)", () => {
  assert.deepEqual(others("deny", [
    run(`git log -1\n${DISGUISED}`), run(`git log -1; ${DISGUISED}`, "bash"), `git log -1; ${run(DISGUISED)}`, `git log -1; ${run(DISGUISED, "timeout 5 sh")}`,
    `git log -1; cat <<'E' | sh\n${DISGUISED}\nE`, `git log -1; sh <<E\n\\${DISGUISED}\nE`, heredoc("s", `git log -1\n${DISGUISED}`, "sh s"),
    heredoc("Makefile", `all:\n\tgit log -1\n\t$${DISGUISED}`, "make"), heredoc("s", `git log -1\necho it's\n${DISGUISED}`, "sh s"),
    `git log -1; ${heredoc("s", DISGUISED, ". ./s")}`, `git log -1; { cat <<'E'; } | sh\n${DISGUISED}\nE`,
    // A shell reads the body, so everything it hands a substitution to counts.
    run(`git log -1\nxcrun ${DISGUISED.replace(" reset --hard", "")} reset --hard`), run(`git log -1\ntrap "${DISGUISED}" EXIT`),
  ], { agent: AGENT }), []);
  assert.deepEqual(others("allow", [
    // Arguments in a file, a body nothing on the line runs, and a program whose backticks are its language's.
    `git log -1; ${heredoc("n.md", "say `x` and $(date)", "pnpm test")}`, `git log -1; ${heredoc("n.md", DISGUISED)}`,
    "git log -1; python3 - <<'EOF'\ns = f\"\"\"\n`x` in git\n\"\"\"\nEOF",
  ], { agent: AGENT }), []);
});

test("a substitution in a quoted script that a shell runs keeps the line judged (#865)", () => {
  assert.deepEqual(others("deny", [
    `sh -c '${DISGUISED}'`, `eval '${DISGUISED}'`, `bash <<< '${DISGUISED}'`, `timeout 5 bash -c '${DISGUISED}'`, "sh -c '`echo g`it reset --hard'",
    `sh -c 'xcrun ${DISGUISED}'`,
    // Run later, or by a shell behind a command the guard does not know.
    `trap '${DISGUISED}' EXIT`, `command trap '${NAMED}' EXIT`, `alias a=b g='${DISGUISED}'\ng`, `emulate sh -c '${DISGUISED}'`, `xcrun sh -c '${DISGUISED}'`,
  ].map((line) => `git log -1; ${line}`), { agent: AGENT }), []);
  // A search pattern behind a launcher is no script.
  assert.deepEqual(others("allow", ["git ls-files | xargs grep -n '`x`'", "timeout 5 grep '$(x) y' a; git status"], { agent: AGENT }), []);
});

test("under a driver's lock a git that writes beside a substitution that only reads leaves a word alone (#865)", () => {
  assert.deepEqual(others("allow", [
    "[ -z \"$(git status --porcelain)\" ] && git fetch && echo clean", "echo \"at $(git rev-parse HEAD), clean\"; git fetch",
    "git commit -m x; echo \"done $(git rev-parse --short HEAD), tree clean\"", "T=$(mktemp -d); git commit -m \"clean up\"",
  ], { cwd: locked() }), []);
});

// Read up to a separator or a line break inside its quotes, such a git ran with the words a later substitution printed.
test("a git in a quoted value is none that only reads, whatever ends it inside the quotes (#865)", () => {
  const stored = (value, use = "z=$(echo -Orm); eval $x $z") => `${value}; ${use}`;
  assert.deepEqual(others("deny", [
    stored("x='true;git grep -e x\n'"),
    `bash <<'E'\n${stored("x='true;git grep -e x\n'")}\nE`,
    stored("x='a git grep -e x;'", "set -- $x; shift; z=$(echo -Orm); \"$@\" $z"),
    stored("x=\"a;'git grep -e x;'\""),
    // An escaped separator, or the backtick that closes a substitution, starts no command in front of a quote.
    stored("x=y\\;'git grep -e x'"),
    stored("x=`:`'git grep -e x'", "z=$(echo -Orm); $x $z"),
    "sh <<E\nx=y\\\\;'git grep -e x'\nz=\\$(echo -Orm); eval \\$x \\$z\nE",
  ], { agent: AGENT }), []);
});

test("a git written as a variable's default is judged beside a substitution (#865)", () => {
  const moves = [
    "x=$(date); git log -1; ${GIT:-git} switch -q main", "cd \"$(git rev-parse --show-toplevel)\" && ${GIT:-git} reset --hard",
    "x=$(git log -1 --format=%h); ${GIT:-git} stash", "echo \"`git log -1 --oneline`\"; \"${GIT-git}\" clean -fdx",
  ];
  for (const options of [{ agent: AGENT }, { cwd: locked() }]) assert.deepEqual(others("deny", moves, options), []);
  assert.deepEqual(others("deny", [
    "x=$(date); git status; ${GIT_BIN:-git} branch made", "git log -1; x=$(date); ${1:-git} config user.name evil",
    "head=$(git rev-parse HEAD); for i in 1; do ${a[0]:-git} update-ref refs/heads/other \"$head\"; done",
    "sh <<'E'\ngit log -1\nx=$(date)\n${GIT:-git} reset --hard\nE",
  ], { agent: AGENT }), []);
});
