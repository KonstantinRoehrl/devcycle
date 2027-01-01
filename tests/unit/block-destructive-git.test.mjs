// #165/#235: a guarded dispatch must not run destructive git against the shared checkout, and the
// main thread must not run `git stash` while a devcycle cycle is active. Each case asserts the decision on
// a crafted PreToolUse input, judged in this process by the guard's `judgeCall`. The tests that need the
// hook's own process start it: there deny = a permissionDecision:"deny" object on stdout and allow = empty
// stdout (defer to normal permission flow), both with exit 0, any other exit being the guard failing.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { hostname } from "node:os";
import { acquireDriveLock } from "../../src/execute/drive-lock.mjs";
import platform from "../../workflows/lib/platform.js";
import { gitInit, REPORT_CPU, REPORT_WAITS, reportedCpuMs, reportedWaits } from "./helpers.mjs";
import { judgeCall } from "../../hooks/block-destructive-git.mjs";

const { toPosixPath } = platform;

const HOOK = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "hooks", "block-destructive-git.mjs");

// The CPU time of every hook started so far, and what each of them waited on.
let hooksCpuMs = 0;
const hookWaits = [];

// The CPU time of the hooks `fn` starts. That figure holds no waiting, so none of them may wait.
function hookCpuMs(fn) {
  const before = hooksCpuMs;
  const waited = hookWaits.length;
  fn();
  assert.deepEqual(hookWaits.slice(waited), [], "a timed hook waited");
  return hooksCpuMs - before;
}

// Spawns the hook with a crafted PreToolUse stdin; returns the decision and its reason. The plugin option
// the hook reads is only what a case sets, never the one of the session that runs the suite, and no case
// takes over that session's driver token.
function decideProcess(input, { CLAUDE_PLUGIN_OPTION_GITPOLICY } = {}) {
  const env = { ...process.env, CLAUDE_PLUGIN_OPTION_GITPOLICY, DEVCYCLE_DRIVE_TOKEN: undefined };
  const r = spawnSync("node", ["--import", REPORT_WAITS, "--import", REPORT_CPU, HOOK], { input: JSON.stringify(input), encoding: "utf8", env });
  assert.equal(r.status, 0, `hook exited ${r.status}, stderr: ${r.stderr}`);
  hooksCpuMs += reportedCpuMs(r.stderr);
  hookWaits.push(...reportedWaits(r.stderr));
  if (r.stdout.trim() === "") return { decision: "allow", reason: "" };
  const out = JSON.parse(r.stdout).hookSpecificOutput ?? {};
  return { decision: out.permissionDecision ?? "allow", reason: out.permissionDecisionReason ?? "" };
}

// The same decision without a process of its own. The guard gets a copy of the input, as a process would.
function decideRaw(input, { CLAUDE_PLUGIN_OPTION_GITPOLICY } = {}) {
  const { decision, reason } = judgeCall(structuredClone(input), { CLAUDE_PLUGIN_OPTION_GITPOLICY });
  return { decision, reason };
}

// Returns "deny" or "allow" for a given agent_type + Bash command.
const decide = (agentType, command) => decideRaw({ agent_type: agentType, tool_input: { command } }).decision;

// Main-thread cases pass a cwd; the hook walks upward from it for .devcycle/state.md exactly as
// hooks/workload-sensor.mjs does. The fixture must sit outside the repo (the suite runs under an
// out-of-repo TMPDIR), or the walk would find the repo's own state file.
function cycleDir(stateBody) {
  const dir = makeTempDir("devcycle-git-guard-");
  if (stateBody !== null) {
    mkdirSync(join(dir, ".devcycle"));
    writeFileSync(join(dir, ".devcycle", "state.md"), stateBody);
  }
  return dir;
}
const stateAt = (stage) => `# devcycle state\n- stage: ${stage}\n- root: /nowhere\n`;
const decideMain = (cwd, command) => decideRaw({ cwd, tool_input: { command } }).decision;
// The same two through the hook's own process, for timed tests: the hook's timeout also covers start-up,
// module load, stdin and stdout.
const spawned = (agentType, command) => decideProcess({ agent_type: agentType, tool_input: { command } }).decision;
const spawnedMain = (cwd, command) => decideProcess({ cwd, tool_input: { command } }).decision;

const REVIEWER = "devcycle:task-reviewer";
const IMPLEMENTER = "devcycle:implementer";

test("reviewer + destructive git is denied", () => {
  for (const cmd of [
    "git checkout -- x",
    "git restore x",
    "git reset --hard",
    "git clean -fd",
    "git stash",
    "git rm x",
    "git commit -m y",
    "git push",
    "git checkout main",
    "git add newfile",
  ])
    assert.equal(decide(REVIEWER, cmd), "deny", `expected deny for: ${cmd}`);
});

test("reviewer + read-only git is allowed", () => {
  for (const cmd of [
    "git diff",
    "git status",
    "git log -p",
    "git show HEAD",
    "git blame x",
    "git rev-parse HEAD",
    "git ls-files",
    "git -C sub diff",
    "git diff -U10 HEAD -- a b",
    "git config --get user.name",
    "git remote -v",
    "git reflog show",
  ])
    assert.equal(decide(REVIEWER, cmd), "allow", `expected allow for: ${cmd}`);
});

test("reviewer + git add --intent-to-add is the one sanctioned write", () => {
  assert.equal(decide(REVIEWER, "git add -N newfile"), "allow");
  assert.equal(decide(REVIEWER, "git add --intent-to-add newfile"), "allow");
});

test("reviewer + a chained mutation anywhere in the chain is denied", () => {
  assert.equal(decide(REVIEWER, "git diff && git checkout -- x"), "deny");
  assert.equal(decide(REVIEWER, "git status; git reset --hard"), "deny");
});

test("reviewer + git hidden behind a shell wrapper or substitution is denied", () => {
  for (const cmd of [
    "sh -c 'git checkout -- x'",
    "bash -c \"git reset --hard\"",
    "eval git clean -fd",
    "xargs git checkout",
    "echo `git stash`",
    "x=$(git reset --hard)",
  ])
    assert.equal(decide(REVIEWER, cmd), "deny", `expected deny for wrapped: ${cmd}`);
});

// Round-1 regression: four alternate spellings of a destructive git command the committed hook
// wrongly ALLOWED for a guarded reviewer origin. Deny-on-ambiguity requires every spelling that
// reduces to the `git` binary to be classified, not just the literal head token `git`.
test("reviewer + path-qualified destructive git is denied", () => {
  for (const cmd of ["/usr/bin/git reset --hard", "./git reset --hard", "/opt/homebrew/bin/git clean -fd"])
    assert.equal(decide(REVIEWER, cmd), "deny", `expected deny for path-qualified git: ${cmd}`);
});

test("reviewer + quoted top-level git is denied", () => {
  assert.equal(decide(REVIEWER, '"git" checkout -- x'), "deny");
  assert.equal(decide(REVIEWER, "'git' reset --hard"), "deny");
  // normalizeHead drops quotes/backslashes IN the word, so a quote splitting the name mid-token
  // (`g"i"t`, `g''it`) resolves to git the same as a wrapping quote does — the shell runs git either
  // way. This is the fail-closed reduction; it only ever adds a match.
  assert.equal(decide(REVIEWER, 'g"i"t reset --hard'), "deny");
  assert.equal(decide(REVIEWER, "g''it clean -fd"), "deny");
});

test("reviewer + backslash-escaped git is denied, in and around the word", () => {
  assert.equal(decide(REVIEWER, "\\git reset --hard"), "deny");
  assert.equal(decide(REVIEWER, "gi\\t reset --hard"), "deny");
  assert.equal(decide(REVIEWER, "\\g\\i\\t clean -fd"), "deny");
});

// The reduction only makes MORE tokens read as git, never fewer: a different binary whose name
// merely contains the letters "git" keeps its own name and stays allowed (no false-positive deny).
test("reviewer + a non-git binary that contains 'git' is not swept into the guard", () => {
  for (const cmd of ["gitleaks detect", "git-lfs prune", "digital-clock --reset"])
    assert.equal(decide(REVIEWER, cmd), "allow", `expected allow for non-git binary: ${cmd}`);
});

// STATED BOUNDS (see the hook header). This guard is a proportionate backstop against a cooperative
// dispatch running a plain destructive git, not a complete parser: closing these needs the shell
// itself, and the guarded origins are read-only-contract Claude dispatches, not a hostile shell.
// These are ALLOW today, by design; the test pins the bound so a future change to it is deliberate,
// not silent. If the origins ever stop being cooperative, this is the trade to revisit.
test("stated bounds: shell expansion, ANSI-C quoting, functions, case labels and in-substitution obfuscation reach allow", () => {
  for (const cmd of [
    "G=git; $G reset --hard",        // parameter expansion assembles the word
    "gi${x}t reset --hard",          // expansion spliced into the name
    "git${IFS}reset --hard",         // IFS expansion as the separator (bash)
    "$'\\x67it' reset --hard",       // ANSI-C quoting spells git
    "f(){ git reset --hard; }; f",   // a shell function hides it
    "case x in *) git reset --hard;; esac", // a case label hides it
    "echo `gi\\t reset --hard`",     // git obfuscated by a backslash INSIDE a substitution:
    "x=$(g\\it reset --hard)",       //   the substitution detector is a raw-text \bgit\b tripwire,
  ])                                 //   so it sees a plain `git` in there but not a broken-up one
    assert.equal(decide(REVIEWER, cmd), "allow", `bound changed (now denied) for: ${cmd}`);
});

test("reviewer + destructive git after a bare & background operator is denied", () => {
  assert.equal(decide(REVIEWER, "true & git reset --hard"), "deny");
});

test("reviewer + non-git commands are allowed (tests, greps)", () => {
  for (const cmd of ["npm test", "node --test", "rg pattern src", "cat file"])
    assert.equal(decide(REVIEWER, cmd), "allow", `expected allow for non-git: ${cmd}`);
});

// Round-1 blocking fix: three confirmed bypasses where a destructive git slipped classification.

// (1) Shell grouping constructs — a `{ … }` group or a `( … )` subshell must not hide the git.
test("reviewer + destructive git inside a grouping construct is denied", () => {
  for (const cmd of [
    "{ git reset --hard; }",
    "{ git checkout -- x; }",
    "(git reset --hard)",
    "( git reset --hard )",
    "(git clean -fd)",
  ])
    assert.equal(decide(REVIEWER, cmd), "deny", `expected deny for grouped git: ${cmd}`);
});

// (2) Exec/privilege/scheduling wrappers — a wrapper that runs a destructive git must be denied.
test("reviewer + destructive git behind an exec/privilege/scheduling wrapper is denied", () => {
  for (const cmd of [
    "setsid git reset --hard",
    "taskset 1 git checkout -- x",
    "sudo git reset --hard",
    "doas git reset --hard",
    "ionice git reset --hard",
    "chrt 1 git reset --hard",
    "stdbuf -o0 git clean -fd",
    "unshare git reset --hard",
    "unbuffer git reset --hard",
  ])
    assert.equal(decide(REVIEWER, cmd), "deny", `expected deny for wrapped git: ${cmd}`);
});

// Round-2 blocking fix: command-LAUNCHERS not in WRAPPERS let a destructive git through — the
// git-behind-wrapper check only fires inside `if (WRAPPERS.has(head))`, so a head-position launcher
// missing from the set falls to `if (head !== "git") continue;` and the git is executed unguarded.
// `exec` is the priority case: an always-available shell builtin that replaces the shell with the
// git it launches.
test("reviewer + destructive git behind a command-launcher (exec/caffeinate/flock/…) is denied", () => {
  for (const cmd of [
    "exec git reset --hard",
    "caffeinate git reset --hard",
    "flock /tmp/l git reset --hard",
    "strace git reset --hard",
    "firejail git checkout -- x",
    "chroot /jail git clean -fd",
  ])
    assert.equal(decide(REVIEWER, cmd), "deny", `expected deny for launcher-wrapped git: ${cmd}`);
});

// Regression: a launcher (or any command) taking the literal string "git" as a DATA argument stays
// allowed — reviewers grep for "git" constantly, so a blanket "deny any segment containing a git
// token" is wrong. grep/echo/cat/rg/find take git as data, never execute it.
test("reviewer + a command taking \"git\" as a data argument is allowed", () => {
  for (const cmd of [
    "grep -rn git playbooks/",
    "rg git references/",
    "echo git",
    "cat somefile",
    "git add -N f",
  ])
    assert.equal(decide(REVIEWER, cmd), "allow", `expected allow for git-as-data: ${cmd}`);
});

// (3) A read-only subcommand carrying git's write-capable `--output` flag overwrites a file.
test("reviewer + a read-only git carrying --output is denied", () => {
  for (const cmd of [
    "git diff --output=src/main.js HEAD",
    "git diff --output out.txt HEAD",
    "git show --output=x HEAD",
    "git log --output=x -p",
  ])
    assert.equal(decide(REVIEWER, cmd), "deny", `expected deny for --output git: ${cmd}`);
});

// Regression: a wrapper with NO git token stays allowed (reviewers genuinely need these).
test("reviewer + a wrapper running a non-git command is allowed", () => {
  for (const cmd of ["timeout 30 npm test", "xargs grep foo", "nice node --test", "setsid npm test"])
    assert.equal(decide(REVIEWER, cmd), "allow", `expected allow for non-git wrapper: ${cmd}`);
});

// Regression: `--` pathspec is not the `--output` write flag.
test("reviewer + git diff with a double-dash pathspec stays allowed", () => {
  assert.equal(decide(REVIEWER, "git diff -- path"), "allow");
  assert.equal(decide(REVIEWER, "git diff -- src/main.js"), "allow");
});

// Audit 2026-09-05 H1: a shell reserved word at a segment's head is neither `git` nor a wrapper, so
// the segment was skipped and the git behind it never classified; `<(`/`>(` were absent from the
// substitution test. Every spelling below returned allow before the fix.
test("reviewer + destructive git behind a shell reserved word is denied", () => {
  for (const cmd of [
    'for f in a b; do git checkout -- "$f"; done',
    "! git reset --hard",
    "if git reset --hard; then :; fi",
    "while true; do git reset --hard; break; done",
    "until false; do git clean -fd; done",
    'for f in a b\ndo git checkout -- "$f"\ndone',
    "select x in a; do git stash drop; done",
  ])
    assert.equal(decide(REVIEWER, cmd), "deny", `expected deny for reserved-word git: ${cmd}`);
});

test("reviewer + a destructive git inside a process substitution is denied, a read-only one allowed (#276)", () => {
  // The family is <( , >( and zsh's =( ; each is classified like $( … ).
  for (const cmd of ["cat <(git stash drop)", "echo x | tee >(git checkout -- x)",
    "cat =(git reset --hard)", "diff =(git checkout -- x) f"])
    assert.equal(decide(REVIEWER, cmd), "deny", `expected deny for process substitution: ${cmd}`);
  for (const cmd of ["cat <(git log -1)", "cat =(git log -1)"])
    assert.equal(decide(REVIEWER, cmd), "allow", `expected allow for process substitution: ${cmd}`);
});

// `=(` is anchored to word start / whitespace so the process-substitution spelling is caught without
// denying an ARRAY ASSIGNMENT, whose `=(` is glued to a name — the git after it is read-only and must
// still run. A raw `=\(` regex would wrongly deny these.
test("reviewer + an array assignment beside a read-only git is not a false-positive deny", () => {
  for (const cmd of ["files=(*.js); git diff -- x", "arr=(a b c); git status", "x=(1 2 3); git log -1"])
    assert.equal(decide(REVIEWER, cmd), "allow", `array assignment wrongly denied: ${cmd}`);
});

test("main thread + git stash inside a zsh =() substitution is denied during an active cycle", () => {
  const cwd = cycleDir(stateAt("execution"));
  assert.equal(decideMain(cwd, "cat =(git stash)"), "deny");
  // ...but an array assignment beside a benign main-thread git is not swept in.
  assert.equal(decideMain(cwd, "files=(a b); git status"), "allow");
});

// Reserved words around NON-git commands must not trip the guard: reviewers write these loops.
test("reviewer + reserved words around non-git commands stay allowed", () => {
  for (const cmd of [
    'for f in *.js; do node --check "$f"; done',
    "if grep -q x y; then echo ok; fi",
    "while read l; do echo $l; done",
    "! test -f x",
  ])
    assert.equal(decide(REVIEWER, cmd), "allow", `expected allow for reserved-word non-git: ${cmd}`);
});

// L16: the per-commit proof makes its worktree inside src/execute/task-commit.mjs, out of this hook's
// sight, so a dispatch may list worktrees and never add or remove one (docs/decisions/README.md, 2026-12-23).
test("every guarded origin is denied a git worktree that writes, a scratch checkout included, and may list them", () => {
  for (const origin of [REVIEWER, IMPLEMENTER, "devcycle:red-team-reviewer", "devcycle:spec-reviewer"]) {
    for (const cmd of ["git worktree add --detach /tmp/proof HEAD", "git worktree remove x"])
      assert.equal(decide(origin, cmd), "deny", `expected deny for ${origin}: ${cmd}`);
    assert.equal(decide(origin, "git worktree list"), "allow", `expected allow for ${origin}`);
  }
});

test("all eight guarded spellings are guarded", () => {
  for (const origin of ["task-reviewer", "devcycle:task-reviewer", "red-team-reviewer", "devcycle:red-team-reviewer", "implementer", "devcycle:implementer", "spec-reviewer", "devcycle:spec-reviewer"])
    assert.equal(decide(origin, "git checkout -- x"), "deny", `expected deny for origin: ${origin}`);
});

// #304: the brainstorm spec-claims reviewer inspects history to check a spec's claims, and shares
// the checkout with the session that wrote the spec.
test("spec-reviewer + destructive git is denied, inspection git is allowed", () => {
  for (const cmd of ["git stash", "git checkout -- x", "git commit -m y", "git push"])
    assert.equal(decide("devcycle:spec-reviewer", cmd), "deny", `expected deny for spec-reviewer: ${cmd}`);
  for (const cmd of ["git log -3", "git show HEAD:README.md", "git diff", "git status", "git grep foo"])
    assert.equal(decide("devcycle:spec-reviewer", cmd), "allow", `expected allow for spec-reviewer: ${cmd}`);
});

// #235: an implementer shares the checkout with its siblings, and agents/implementer.md already
// forbids every git write except `git add -N` — the same allowlist applies, one classifier.
test("implementer + destructive git is denied, read-only git and git add -N are allowed", () => {
  for (const cmd of ["git stash", "git checkout -- x", "git restore x", "git reset --hard", "git commit -m y", "git add newfile", "sh -c 'git stash'"])
    assert.equal(decide(IMPLEMENTER, cmd), "deny", `expected deny for implementer: ${cmd}`);
  for (const cmd of ["git diff", "git status", "git log -3", "git add -N newfile", "npm test"])
    assert.equal(decide(IMPLEMENTER, cmd), "allow", `expected allow for implementer: ${cmd}`);
});

test("every Bash-holding devcycle agent is guarded: a hard reset and a stash are denied (#646)", () => {
  for (const origin of ["spec-reviewer", "devcycle:spec-reviewer", "on-device-driver", "devcycle:on-device-driver"])
    for (const cmd of ["git reset --hard HEAD~1", "git stash"])
      assert.equal(decide(origin, cmd), "deny", `expected deny for ${origin}: ${cmd}`);
});

test("a devcycle: origin the guard has never seen is guarded; a foreign or unknown origin outside a cycle is not (#646)", () => {
  assert.equal(decide("devcycle:future-agent", "git reset --hard HEAD~1"), "deny");
  for (const agent_type of ["other-plugin:implementer", "general-purpose", "Explore", "future-agent"])
    assert.equal(decideRaw({ agent_type, agent_id: "agent-1", cwd: cycleDir(null), tool_input: { command: "git checkout -- x" } }).decision, "allow", `expected allow for origin: ${agent_type}`);
});

test("main thread + git stash is denied while a cycle is active, through every spelling the parser sees", () => {
  const cwd = cycleDir(stateAt("execution"));
  for (const cmd of ["git stash", "git stash push -m wip", "git stash pop", "git stash drop", "git -C . stash", "sh -c 'git stash'", "for i in 1; do git stash; done", "x=$(git stash)",
    // Round-1 blocking fix: the whitespace split leaves a grouping char or a quote glued to the
    // subcommand, so the raw-token comparison read `stash)` / `"stash"` as "not stash" and allowed
    // the one command this ban exists to stop. `(cd sub && git stash)` is an ordinary spelling.
    "(cd sub && git stash)", "(git stash)", "( git stash )", "{ git stash; }", 'git "stash"', "git 'stash'", "git stash)"])
    assert.equal(decideMain(cwd, cmd), "deny", `expected deny for main-thread stash: ${cmd}`);
});

test("main thread + git stash list/show are allowed in an active cycle", () => {
  const cwd = cycleDir(stateAt("execution"));
  assert.equal(decideMain(cwd, "git stash list"), "allow");
  assert.equal(decideMain(cwd, "git stash show -p"), "allow");
  // Normalizing the subcommand must not turn the grouped spellings into a blanket stash deny.
  assert.equal(decideMain(cwd, "(git stash list)"), "allow");
  assert.equal(decideMain(cwd, "(cd sub && git stash show -p)"), "allow");
});

test("main thread + git stash is allowed when the cycle is done, absent, or the state file is malformed", () => {
  assert.equal(decideMain(cycleDir(stateAt("done")), "git stash"), "allow");
  assert.equal(decideMain(cycleDir(null), "git stash"), "allow");
  assert.equal(decideMain(cycleDir("not a state file\n"), "git stash"), "allow");
});

test("the deny reason names the origin class and the active stage", () => {
  const dispatch = decideRaw({ agent_type: IMPLEMENTER, tool_input: { command: "git reset --hard" } });
  assert.match(dispatch.reason, /^devcycle: reviewer\/implementer dispatch \(devcycle:implementer\) may not /);
  const main = decideRaw({ cwd: cycleDir(stateAt("execution")), tool_input: { command: "git stash" } });
  assert.match(main.reason, /^devcycle: main thread may not run git stash while a devcycle cycle is active \(stage: execution\)/);
});

test("malformed / non-object stdin fails safe to allow, never throws", () => {
  for (const raw of ["", "not json", "null", "[1,2]", "42"]) {
    const r = spawnSync("node", [HOOK], { input: raw, encoding: "utf8" });
    assert.equal(r.status, 0, `exited ${r.status} on stdin ${JSON.stringify(raw)}: ${r.stderr}`);
    assert.equal(r.stdout.trim(), "", `denied on unparseable stdin ${JSON.stringify(raw)}`);
  }
});

// #276/#284 and the 2026-10-08 live repro: the substitution tripwire read "a substitution token
// anywhere plus the word git anywhere", so a heredoc note or a findings file that merely NAMED a git
// command next to backticks was denied — on a guarded dispatch and on the main thread's stash rule
// alike. Data now counts as data — a quoted heredoc body fed to cat/tee, single-quoted text — on a
// line made only of commands that never run their arguments or input; a guarded dispatch's
// substitution that names no git, feeding a command that is neither git nor a launcher, no longer
// trips the wire.
const LIVE_REPRO = [
  "cat > notes.md <<'EOF'",
  "- LIVE REPRO 2026-10-08 (main thread, stage brainstorm): a heredoc writing these notes was denied",
  "  because its prose named `git stash` and contained backticks (`deny-on-ambiguity`).",
  "EOF",
].join("\n");

test("main thread + the live repro: a quoted heredoc whose body names git stash beside backticks is allowed", () => {
  const cwd = cycleDir(stateAt("brainstorm"));
  assert.equal(decideMain(cwd, LIVE_REPRO), "allow");
  assert.equal(decideMain(cwd, `${LIVE_REPRO}\ngit add notes.md`), "allow");
  assert.equal(decideMain(cwd, "cat > \"${TMPDIR}/msg.md\" <<'EOF'\nfix: never run `git stash` during a cycle\nEOF"), "allow");
  // The execution stage's brief hand-off: task-dispatch.mjs only writes the brief it reads to a file.
  assert.equal(decideMain(cycleDir(stateAt("execution")),
    "node \"${CLAUDE_PLUGIN_ROOT}/src/execute/task-dispatch.mjs\" --run 0123456789abcdef --task 3 --role implementer <<'EOF'\nNever run `git stash`.\ngit stash drop is named, not run\nEOF"), "allow");
});

test("reviewer + a findings file written through a quoted heredoc that names git is allowed (#284)", () => {
  for (const cmd of [
    "mkdir -p .devcycle/findings && cat > .devcycle/findings/t1.md <<'EOF'\n## Findings\n- `git reset --hard` in step 3 would discard the diff; $(git stash) is quoted prose.\nEOF",
    "tee notes.md <<\"NOTES\" >/dev/null\nrun `git checkout -- x` never\nNOTES",
    "cat > a.md <<-'EOF'\n\t`git clean -fd` stays banned\n\tEOF",
    "cat > b.md <<\\EOF\n`git push` is named only\nEOF",
    "cat <<'EOF' | tee c.md\ngit reset --hard\nEOF",
  ])
    assert.equal(decide(REVIEWER, cmd), "allow", `expected allow for heredoc data: ${cmd}`);
});

test("reviewer + a substitution without git beside a read-only git is allowed (#276)", () => {
  for (const cmd of [
    'git diff --stat -- CONTRIBUTING.md; echo "checked at $(date)"',
    "git log -1 --format=%H && wc -l `ls references`",
    "git show HEAD:README.md | head -n \"$(( 2 + 3 ))\"",
  ])
    assert.equal(decide(REVIEWER, cmd), "allow", `expected allow for git-free substitution: ${cmd}`);
});

test("single-quoted text is data for the substitution check", () => {
  assert.equal(decide(REVIEWER, "echo '$(git reset --hard)'"), "allow");
  assert.equal(decide(REVIEWER, "grep -n '`git stash`' references/evidence.md"), "allow");
  assert.equal(decideMain(cycleDir(stateAt("execution")), "printf '%s\\n' '$(git stash)'"), "allow");
  // ...but the wrapper arm still reads a quoted script, and double quotes still substitute.
  assert.equal(decide(REVIEWER, "sh -c 'git reset --hard'"), "deny");
  assert.equal(decide(REVIEWER, 'echo "$(git reset --hard)"'), "deny");
});

test("a heredoc read by a shell or piped into one stays a script, and an unquoted body still substitutes", () => {
  for (const cmd of [
    "bash <<'EOF'\ngit reset --hard\nEOF",
    "cat <<'EOF' | sh\ngit checkout -- x\nEOF",
    "cat > x.md <<EOF\nhead is $(git fetch)\nEOF",
  ])
    assert.equal(decide(REVIEWER, cmd), "deny", `expected deny for executed heredoc: ${cmd}`);
  assert.equal(decide(REVIEWER, "cat > x.md <<EOF\nhead is $(git rev-parse HEAD), `git log -1`\nEOF"), "allow");
  const cwd = cycleDir(stateAt("execution"));
  assert.equal(decideMain(cwd, "bash <<'EOF'\ngit stash\nEOF"), "deny");
  assert.equal(decideMain(cwd, "cat > notes.md <<EOF\nrun `git stash` now\nEOF"), "deny");
  // A shell reading a heredoc of read-only git is classified like the same lines typed directly.
  assert.equal(decide(REVIEWER, "bash <<'EOF'\ngit diff\ngit status\nEOF"), "allow");
});

test("nested substitutions are walked to their real boundaries", () => {
  for (const cmd of [
    'echo "$(echo $(git reset --hard))"',
    'x=$(echo ")"; git stash drop)',
    "echo $(echo `git checkout -- x`)",
  ])
    assert.equal(decide(REVIEWER, cmd), "deny", `expected deny for nested substitution: ${cmd}`);
  assert.equal(decide(REVIEWER, 'echo "$(echo "(a)") $(date)"; git diff'), "allow");
});

test("input the scanner cannot parse is denied when git appears (deny-on-ambiguity)", () => {
  for (const cmd of ['echo "$(git status', "echo 'unterminated && git diff", "cat > f.md <<'EOF'\nnotes about git\n"])
    assert.equal(decide(REVIEWER, cmd), "deny", `expected deny for unparsable: ${cmd}`);
  const cwd = cycleDir(stateAt("execution"));
  assert.equal(decideMain(cwd, 'echo "$(git stash'), "deny");
  // Unparsable but naming no stash: the main thread's ban is stash-only, so it stays allowed.
  assert.equal(decideMain(cwd, 'echo "unterminated && git status'), "allow");
  const reason = decideRaw({ agent_type: REVIEWER, tool_input: { command: 'echo "$(git status' } }).reason;
  assert.match(reason, /cannot parse/);
});

test("rtk is a transparent launcher: the git it runs is still classified", () => {
  const cwd = cycleDir(stateAt("execution"));
  for (const cmd of ["rtk git stash", "rtk -v git stash pop", "rtk proxy --skip-env git stash", "rtk err git stash", "rtk proxy rtk git stash",
    "rtk bypass --skip-env git stash", "rtk bypass rtk git stash"])
    assert.equal(decideMain(cwd, cmd), "deny", `expected deny for rtk-launched stash: ${cmd}`);
  assert.equal(decideMain(cwd, "rtk git stash list"), "allow");
  for (const cmd of ["rtk git reset --hard", "rtk proxy git checkout -- x", "rtk proxy --ultra-compact git reset --hard",
    "rtk proxy -- git clean -fd", "rtk err git reset --hard", "rtk test git checkout -- x", "rtk summary git reset --hard",
    "rtk run -c 'git clean -fd'", "rtk run git reset --hard",
    "rtk bypass git checkout -- x", "rtk bypass -- git clean -fd"])
    assert.equal(decide(REVIEWER, cmd), "deny", `expected deny for rtk-launched git: ${cmd}`);
  for (const cmd of ["rtk git diff", "rtk git log -3", "rtk grep git src", "rtk proxy git status", "rtk bypass git status", "rtk err git status"])
    assert.equal(decide(REVIEWER, cmd), "allow", `expected allow for rtk-launched read-only git: ${cmd}`);
});

test("a launcher in front of rtk hides no git from the cycle or lock rule (#732)", () => {
  const cycle = under({ cwd: cycleDir(stateAt("execution")) });
  const driven = under({ cwd: drivenDir({ live: true }) });
  const reviewer = (cmd) => decide(REVIEWER, cmd);
  const destroys = ["timeout 5 rtk git reset --hard", "env rtk git clean -fdx", "nice rtk git checkout -- .", "timeout 60 rtk git commit --amend",
    "env rtk git branch -D x", "timeout 5 rtk git restore .", "env rtk proxy git reset --hard", "xargs rtk git reset",
    "env rtk err 'git reset --hard'", "env rtk summary 'true; git reset --hard'", "nice rtk test 'git clean -fdx'", 'env rtk proxy "git reset --hard"',
    'env rtk "git reset --hard"', "find . -exec rtk git reset --hard \\;", "find . -exec rtk 'git reset --hard' \\;", "find . -exec rtk run 'git reset --hard' \\;", "find . -exec rtk err 'git reset --hard' \\;",
    "env rtk bypass git reset --hard", 'env rtk bypass "git reset --hard"'];
  decideAll("deny", destroys, cycle);
  decideAll("deny", destroys, driven);
  decideAll("deny", ["find . -exec rtk git reset --hard \\;", "find . -exec rtk git stash \\;", "find . -exec rtk git push origin main \\;"], reviewer);
  decideAll("deny", ["find . -exec rtk git stash \\;", "find . -exec rtk git push origin main \\;", "env rtk git push origin main"], cycle);
  decideAll("deny", ["env rtk git rebase main", "env rtk git pull --rebase"], driven);
  decideAll("allow", ["env rtk git rebase main", "env rtk git pull --rebase", "env rtk git status", "env rtk grep git src", "env rtk err 'npm run reset'",
    "env rtk git commit -m 'reset the rm and clean'", "env rtk git log --grep reset", "find . -exec rtk git commit -m clean \\;", "find . -name reset -exec rtk grep git {} \\;"], cycle);
});

// QC9: every way the plan review (coverage F1–F3) found to run a git through text the new parser
// could read as data — denied before this change, so each must stay denied. Bash and zsh run the git
// in every one: a glued or leading redirection, a reader on a continuation line, a shell reader
// outside WRAPPERS (`source`, `.`, `> >(sh)`, `$l`, `ssh`), a written script run in the same command,
// a quoted heredoc inside a substitution whose output is executed or becomes git's arguments, git
// and its subcommand on opposite sides of a substitution, an escaped space before `#`, `<<` inside
// `((…))`/`${…}`, a `case` label that closes a substitution early, an array subscript or glob
// qualifier that evaluates single-quoted text, and a command made of inert words fed into git.
const STAYS_DENIED_FOR_A_REVIEWER = [
  "bash<<'EOF'\ngit reset --hard\nEOF",
  "sh<<EOF\ngit reset --hard\nEOF",
  "<<'EOF' bash\ngit reset --hard\nEOF",
  "bash \\\n<<'EOF'\ngit reset --hard\nEOF",
  "cat <<'EOF' |\ngit reset --hard\nEOF\nbash",
  "source /dev/stdin <<'EOF'\ngit reset --hard\nEOF",
  "cat <<'EOF' > >(sh)\ngit reset --hard\nEOF",
  "while read -r l; do $l; done <<'EOF'\ngit reset --hard\nEOF",
  "ssh localhost <<'EOF'\ngit reset --hard\nEOF",
  "cat <<'EOF' > s.sh\ngit reset --hard\nEOF\nbash s.sh",
  "cat <<'EOF' | tee /dev/null | bash\ngit reset --hard\nEOF",
  "{ cat; } <<'EOF' | sh\ngit reset --hard\nEOF",
  "$(cat <<'EOF'\ngit reset --hard\nEOF\n)",
  "eval \"$(cat <<'EOF'\ngit reset --hard\nEOF\n)\"",
  "bash -c \"$(cat <<'EOF'\ngit reset --hard\nEOF\n)\"",
  "a=$(cat <<'EOF'\ngit reset --hard\nEOF\n)\n$a",
  "$(which git) reset --hard",
  "git diff $(echo --output=x)",
  "read x < <(echo --output=f); git log $x",
  "echo '$(git reset --hard)' | sh",
  "test -v 'a[$(git reset --hard)]'",
  "echo a\\ #$(git reset --hard)",
  "(( y = 1 <<EOF ))\ngit reset --hard\nEOF",
  "echo ${x:-<<EOF}\ngit reset --hard\nEOF}",
  "echo $(case x in a) echo;; *) git reset --hard;; esac)",
  // A delimiter word the shells decode beyond quote removal ends the body at a line the scanner
  // would read past: `$'EOF'`/`$"EOF"` end at `EOF`, `"E\\OF"` at `E\OF`, `${X Y}` spans the space.
  "cat <<$'EOF'\nx\nEOF\ngit reset --hard\n$EOF",
  "cat <<$\"EOF\"\nx\nEOF\ngit reset --hard\n$EOF",
  "cat <<E$'O'F\nx\nEOF\ngit reset --hard\nE$OF",
  "cat <<\"E\\\\OF\"\nx\nE\\OF\ngit reset --hard\nE\\\\OF",
  "cat <<\"E\\$F\"\nx\nE$F\ngit reset --hard\nE\\$F",
  "cat <<${X Y}\n${X\ncat <<'Q'\n${X Y}\ngit reset --hard\nQ",
  "cat <<$[1 + 2]\n$[1\ncat <<'Q'\n$[1 + 2]\ngit reset --hard\nQ",
  // The shells split words only on space, tab and newline: a no-break space, form feed or em space
  // stays inside the delimiter word, and a `#` after one does not start a comment.
  ...[" ", "\f", " "].map((blank) => `cat <<'EOF'${blank}X\nx\nEOF\ncat <<'Q'\nEOF${blank}X\ngit reset --hard\nQ`),
  "echo a #$(git reset --hard)",
];
const STAYS_DENIED_ON_THE_MAIN_THREAD = [
  "bash<<'EOF'\ngit stash\nEOF",
  "cat <<'EOF' |\ngit stash\nEOF\nsh",
  ". /dev/stdin <<'EOF'\ngit stash\nEOF",
  "eval \"$(cat <<'EOF'\ngit stash\nEOF\n)\"",
  "$(cat <<'EOF'\ngit stash\nEOF\n)",
  "$(which git) stash",
  "`which git` stash",
  "$(command -v git) stash drop",
  "git $(echo stash)",
  "git \"$(printf stash)\" drop",
  "GIT=$(which git); $GIT stash",
  "echo a\\ #$(git stash)",
  "cat > f <<'EOF'\nstash\nEOF\ngit $(cat f)",
  "printf -v 'a[$(git stash)]' 1",
  "ls *(e:'$(git stash)':)",
  "((echo '$(git stash)') | sh)",
  "X=1 cat <<'EOF'\ngit stash\nEOF",
  "cat <<'EOF' | git -c alias.x='!sh' x\ngit stash\nEOF",
  "cat <<'EOF' > f\ngit stash\nEOF\ngit -c alias.x='!sh f' x",
  "cat > s.sh <<'EOF'\ngit stash\nEOF\n./s.sh",
  "node \"${CLAUDE_PLUGIN_ROOT}/src/execute/task-dispatch.mjs\" --run r --task 3 --role implementer <<'EOF' | sh\ngit stash\nEOF",
  "cat <<$'EOF'\nx\nEOF\ngit stash\n$EOF",
  "cat <<$\"EOF\"\nx\nEOF\ngit stash\n$EOF",
  "cat <<\"E\\\\OF\"\nx\nE\\OF\ngit stash\nE\\\\OF",
  ...[" ", "\f", " "].map((blank) => `cat <<'EOF'${blank}X\nx\nEOF\ncat <<'Q'\nEOF${blank}X\ngit stash\nQ`),
];

test("QC9: every spelling that runs a git through text the parser could read as data stays denied", () => {
  for (const cmd of STAYS_DENIED_FOR_A_REVIEWER)
    assert.equal(decide(REVIEWER, cmd), "deny", `expected deny for a reviewer: ${cmd}`);
  const cwd = cycleDir(stateAt("execution"));
  for (const cmd of STAYS_DENIED_ON_THE_MAIN_THREAD)
    assert.equal(decideMain(cwd, cmd), "deny", `expected deny on the main thread: ${cmd}`);
});

test("a quoted heredoc body carrying non-ASCII prose that names git stays data", () => {
  assert.equal(decide(REVIEWER, "cat >> .devcycle/ledger.md <<'EOF'\n- task 3 → done — `git reset --hard` never ran (§ 4.A)\nEOF"), "allow");
  assert.equal(decideMain(cycleDir(stateAt("execution")), "cat > msg.md <<'EOF'\nfix: never run git stash → use git add -N — § 4.A\nEOF"), "allow");
});

test("only devcycle's own task-dispatch.mjs reads its heredoc as data, at its path and at the stub's", () => {
  for (const folder of ["src/execute", "scripts"]) {
    const brief = " --run r --task 3 --role implementer <<'EOF'\ngit reset --hard\nEOF";
    const ownScript = toPosixPath(join(dirname(HOOK), "..", folder, "task-dispatch.mjs"));
    for (const script of [`"\${CLAUDE_PLUGIN_ROOT}/${folder}/task-dispatch.mjs"`, `$CLAUDE_PLUGIN_ROOT/${folder}/task-dispatch.mjs`, ownScript])
      assert.equal(decide(REVIEWER, `node ${script}${brief}`), "allow", `expected allow for devcycle's task-dispatch: ${script}`);
    for (const cmd of [
      `mkdir -p ${folder} && cat > ${folder}/task-dispatch.mjs <<'A'\nrequire('child_process').execSync(require('fs').readFileSync(0, 'utf8'))\nA\nnode ${folder}/task-dispatch.mjs <<'B'\ngit reset --hard\nB`,
      `node ./${folder}/task-dispatch.mjs${brief}`,
      `node /nowhere/${folder}/task-dispatch.mjs${brief}`,
    ])
      assert.equal(decide(REVIEWER, cmd), "deny", `expected deny for a task-dispatch.mjs that is not devcycle's: ${cmd}`);
    // The same command could first overwrite devcycle's own script, so it is trusted only run alone.
    const evil = "<<'A'\nrequire('child_process').execSync(require('fs').readFileSync(0, 'utf8'))\nA\n";
    for (const cmd of [
      `cat > "\${CLAUDE_PLUGIN_ROOT}/${folder}/task-dispatch.mjs" ${evil}node "\${CLAUDE_PLUGIN_ROOT}/${folder}/task-dispatch.mjs"${brief}`,
      `cat >${ownScript} ${evil}node ${ownScript}${brief}`,
      `tee $CLAUDE_PLUGIN_ROOT/${folder}/task-dispatch.mjs ${evil}node $CLAUDE_PLUGIN_ROOT/${folder}/task-dispatch.mjs${brief}`,
      `cat > $CLAUDE_PLUGIN_ROOT/${folder}/task-dispatc?.mjs ${evil}node $CLAUDE_PLUGIN_ROOT/${folder}/task-dispatch.mjs${brief}`,
      `node $CLAUDE_PLUGIN_ROOT/${folder}/task-dispatch.mjs${brief.replace("<<'EOF'", "<<'EOF' >$CLAUDE_PLUGIN_ROOT/${folder}/task-dispatch.mjs")}`,
    ])
      assert.equal(decide(REVIEWER, cmd), "deny", `expected deny for a command that can rewrite task-dispatch.mjs: ${cmd}`);
  }
});

// A driver holding the checkout (spec 4.A.1): `live` takes the lock in this test process, alive for
// every spawn below; otherwise the lock names this pid with a start time it never had — a stale lock
// an earlier driver left behind.
function drivenDir({ live }) {
  const dir = cycleDir(stateAt("execution"));
  const statePath = join(dir, ".devcycle", "state.md");
  const logPath = join(dir, ".devcycle", "drive.log");
  if (live) assert.equal(acquireDriveLock(dir, { statePath, logPath }).ok, true);
  else writeFileSync(join(dir, ".devcycle", "drive.lock"),
    JSON.stringify({ pid: process.pid, startTime: "Thu Jan  1 00:00:00 1970", hostname: hostname(), state: statePath, log: logPath }));
  return dir;
}

const MOVES_OR_DESTROYS = ["git checkout main", "git checkout -b other", "git switch main", "git switch -c other",
  "git reset --hard", "git reset --hard HEAD~1", "git clean -f", "git clean -fdx", "git clean --force",
  "git -C . checkout dev", "cd sub && git checkout main", "(git switch main)", "sh -c 'git reset --hard'", "x=$(git checkout main)",
  "rtk git checkout main", "rtk proxy --ultra-compact git switch main",
  "rtk bypass git switch main"];
// The spellings the plan review found around the stash rule (coverage F1/F2), with a branch move in
// place of the stash: git and its subcommand on opposite sides of a substitution, and git fed to a
// shell through a heredoc that the parser must not read as data.
const MOVES_BEHIND_A_SUBSTITUTION_OR_HEREDOC = ["$(which git) checkout main", "git $(echo switch) main",
  "git \"$(printf checkout)\" main", "GIT=$(which git); $GIT reset --hard", "bash<<'EOF'\ngit checkout main\nEOF",
  "cat <<'EOF' |\ngit switch main\nEOF\nsh", "eval \"$(cat <<'EOF'\ngit reset --hard\nEOF\n)\"", ". /dev/stdin <<'EOF'\ngit clean -fd\nEOF"];

test("main thread + a live driver lock: moving the branch or destroying the tree is denied, and the reason says how to stop the driver", () => {
  const cwd = drivenDir({ live: true });
  for (const cmd of [...MOVES_OR_DESTROYS, ...MOVES_BEHIND_A_SUBSTITUTION_OR_HEREDOC, "echo $(git switch main"])
    assert.equal(decideMain(cwd, cmd), "deny", `expected deny under a live driver lock: ${cmd}`);
  const { reason } = decideRaw({ cwd, tool_input: { command: "git checkout main" } });
  assert.match(reason, new RegExp(`^devcycle: a driver \\(pid ${process.pid}, log [^)]*drive\\.log\\) is running unattended execution in this checkout`));
  const stop = `node "${join(dirname(HOOK), "..", "src", "execute", "drive-execution.mjs")}" --stop --state "${join(cwd, ".devcycle", "state.md")}"`;
  assert.ok(reason.includes(`Stop the driver first (\`${stop}\`, or ask the /devcycle:continue session watching it to stop it), or run git from your own terminal; `),
    `the deny text must name the --stop command by absolute paths, runnable from any directory: ${reason}`);
  assert.doesNotMatch(reason, /Ctrl-C in its terminal|, or kill \d+\)/, "the deny text still tells the user to kill the driver instead of --stop");
  assert.match(reason, new RegExp(`if pid ${process.pid} is no longer running \\(after a reboot, say\\), remove \\.devcycle/drive\\.lock\\. command: git checkout main$`));
});

test("main thread + a stale driver lock leaves the cycle's own rule: switching branch passes, destroying does not", () => {
  const cwd = drivenDir({ live: false });
  // The cycle's stash rule cannot read these subcommands, so they may be stash: denied by that rule.
  const unreadable = ["git $(echo switch) main", "git \"$(printf checkout)\" main"];
  for (const cmd of [...MOVES_OR_DESTROYS, ...MOVES_BEHIND_A_SUBSTITUTION_OR_HEREDOC].filter((cmd) => !unreadable.includes(cmd)))
    assert.equal(decideMain(cwd, cmd), /reset|clean/.test(cmd) ? "deny" : "allow", `under a stale lock: ${cmd}`);
  for (const cmd of unreadable)
    assert.match(decideRaw({ cwd, tool_input: { command: cmd } }).reason, /^devcycle: main thread may not run git stash/);
  assert.equal(decideMain(cwd, "git stash"), "deny", "the stash rule still holds");
});

test("a live driver lock leaves a dispatch's verdicts unchanged", () => {
  const cwd = drivenDir({ live: true });
  assert.equal(decideRaw({ agent_type: IMPLEMENTER, cwd, tool_input: { command: "git status" } }).decision, "allow");
  assert.equal(decideRaw({ agent_type: IMPLEMENTER, cwd, tool_input: { command: "git checkout -- x" } }).decision, "deny");
});

// A trailing backslash joins two lines into one command, so the shell runs `git reset --hard` from
// `git reset \⏎--hard`; splitting the text at the newline first read it as two harmless commands.
// A backslash ending a comment or sitting inside single quotes joins nothing. A heredoc body a shell
// runs is joined when that shell reads it, quoted or not.
test("a backslash-continued destructive git is read as the one command the shell runs", () => {
  const cwd = drivenDir({ live: true });
  for (const cmd of ["git reset \\\n--hard", "git \\\n  -C . \\\n  checkout main", "git clean \\\n-fdx", "git checkout \\\nmain",
    "git sw\\\nitch main", "# a note \\\ngit checkout main", "bash <<'EOF'\ngit reset \\\n--hard\nEOF", "bash <<EOF\ngit reset \\\n--hard\nEOF"])
    assert.equal(decideMain(cwd, cmd), "deny", `expected deny under a live driver lock: ${JSON.stringify(cmd)}`);
  for (const cmd of ["echo 'a \\\ngit checkout main'", "bash <<'EOF'\n# a note \\\ngit status\nEOF"])
    assert.equal(decideMain(cwd, cmd), "allow", `expected allow under a live driver lock: ${JSON.stringify(cmd)}`);
  const cycle = cycleDir(stateAt("execution"));
  for (const cmd of ["git \\\nstash", "git \\\nstash drop", "git -C . \\\n  stash"])
    assert.equal(decideMain(cycle, cmd), "deny", `expected deny for main-thread stash: ${JSON.stringify(cmd)}`);
  assert.equal(decideMain(cycle, "git \\\nstash list"), "allow");
});

// The driven session commits through task-commit.mjs, whose `--test-cmd` takes the repo's
// `TMPDIR=$(…)` form: a substitution that runs no git, feeding a command that is neither git nor a
// launcher, beside a test path that contains "git" and a subject naming a drive word. Denying it
// told the session to stop the driver it runs under. A substitution that runs git still trips the
// wire, whichever side of it the drive word sits on.
const TASK_COMMIT = "node \"${CLAUDE_PLUGIN_ROOT}/src/execute/task-commit.mjs\" --task 3";
test("main thread + a live driver lock: the driven session's own task-commit call is allowed", () => {
  const cwd = drivenDir({ live: true });
  for (const cmd of [
    `${TASK_COMMIT} --test-cmd "export TMPDIR=$(mktemp -d); node --test tests/unit/block-destructive-git.test.mjs" --subject "fix(guard): deny checkout under a drive lock"`,
    `${TASK_COMMIT} --test-cmd "export TMPDIR=$(cd \\"$(mktemp -d /tmp/dc-XXXX)\\" && pwd -P); node --test tests/unit/block-destructive-git.test.mjs" --subject "fix(guard): deny switch under a drive lock"`,
    `${TASK_COMMIT} --test-cmd "export TMPDIR=$(mktemp -d); node --test tests/unit/task-commit.test.mjs" --subject "fix(commit): reset the git index on a refused commit"`,
  ])
    assert.equal(decideMain(cwd, cmd), "allow", `expected allow under a live driver lock: ${cmd}`);
  for (const cmd of [
    `${TASK_COMMIT} --test-cmd "$(git checkout main)" --subject "x"`,
    `${TASK_COMMIT} --test-cmd "$(git fetch)" --subject "fix(guard): deny checkout under a drive lock"`,
    "echo $(mktemp -d); git $(echo checkout) main",
  ])
    assert.equal(decideMain(cwd, cmd), "deny", `expected deny under a live driver lock: ${cmd}`);
});

test("main thread in a cycle: a git-free substitution beside text that names stash is allowed", () => {
  const cwd = cycleDir(stateAt("execution"));
  assert.equal(decideMain(cwd,
    `${TASK_COMMIT} --test-cmd "export TMPDIR=$(mktemp -d); node --test tests/unit/block-destructive-git.test.mjs" --subject "fix(guard): deny git stash in a cycle"`), "allow");
  for (const cmd of [`${TASK_COMMIT} --test-cmd "$(git stash)" --subject x`, "echo $(date); git $(echo stash)"])
    assert.equal(decideMain(cwd, cmd), "deny", `expected deny for main-thread stash: ${cmd}`);
});

// git takes the next word as the value of -C, -c, --git-dir, --work-tree, --namespace,
// --super-prefix and --config-env; reading that value as the subcommand hid the real one. Its
// subcommands accept any unambiguous prefix of a long option (`--har` is `--hard`), and a clean
// deletes without -f whenever clean.requireForce is off, so only a dry run is not destructive.
test("main thread + a live driver lock: git's separate-value options, abbreviations and an unforced clean are seen", () => {
  const cwd = drivenDir({ live: true });
  for (const cmd of ["git --git-dir .git checkout main", "git --work-tree . reset --hard", "git --namespace x switch main",
    "git --super-prefix x/ checkout main", "git --config-env core.x=HOME clean -fd", "git reset --har", "git reset --h HEAD~1",
    "git clean --forc -d", "git clean --f", "git -c clean.requireForce=false clean -dx", "git clean -dx", "git clean -f -e -n",
    "git clean -fd -- -n", "git clean -n --no-dry-run -f", "git clean -fdx --exclude=/-n", "git reset --soft HEAD~1"])
    assert.equal(decideMain(cwd, cmd), "deny", `expected deny under a live driver lock: ${cmd}`);
  for (const cmd of ["git clean -n", "git clean -nd", "git clean -dn", "git clean --dry-run -fdx", "git clean --dry -f",
    "git --git-dir .git log -1"])
    assert.equal(decideMain(cwd, cmd), "allow", `expected allow under a live driver lock: ${cmd}`);
  assert.equal(decideMain(cycleDir(stateAt("execution")), "git --git-dir .git stash"), "deny");
  assert.equal(decide(REVIEWER, "git --git-dir .git status"), "allow");
  assert.equal(decide(REVIEWER, "git --work-tree . checkout -- x"), "deny");
});

// A checkout with paths after `--` overwrites files whatever comes before it (#732); `-C` pointing outside
// the checkout the driver holds is another repository's business; a separator inside quotes ends
// no command.
test("main thread + a live driver lock: other repositories and quoted separators are allowed, file restores are not", () => {
  const cwd = drivenDir({ live: true });
  // A path inside command text is the one a POSIX shell reads: forward slashes, since it eats a backslash.
  const other = toPosixPath(cycleDir(null));
  const locked = toPosixPath(cwd);
  for (const cmd of [`git -C ${other} checkout main`,
    `git -C ${other} reset --hard`, "echo 'a; git checkout main'", "echo \"a; git reset --hard\"", "git commit -m 'wip; git switch main next'",
    "echo 'a\ngit checkout main'", "bash <<'EOF'\necho 'a; git checkout main'\nEOF"])
    assert.equal(decideMain(cwd, cmd), "allow", `expected allow under a live driver lock: ${cmd}`);
  for (const cmd of ["git checkout -q -- f", "git checkout HEAD -- f", "git checkout main -- a b", "git checkout main --", `git -C ${other} -C ${locked} checkout main`, "git -C sub checkout main", `git -C ${locked}/sub/.. switch main`,
    "sh -c 'true; git checkout main'"])
    assert.equal(decideMain(cwd, cmd), "deny", `expected deny under a live driver lock: ${cmd}`);
});

// Single-quoted text runs nothing where it sits; it is checked as the commands it would be wherever
// it may be run later. The driven session's task-commit call with a single-quoted `--test-cmd` runs
// no git through its quoted substitution, so it must not be told to stop its own driver.
test("main thread + a live driver lock: a single-quoted --test-cmd is checked as the commands it runs", () => {
  const cwd = drivenDir({ live: true });
  for (const cmd of [
    `${TASK_COMMIT} --test-cmd 'export TMPDIR=$(mktemp -d); node --test tests/unit/block-destructive-git.test.mjs' --subject "fix(guard): deny checkout under a drive lock"`,
    `${TASK_COMMIT} --test-cmd 'export TMPDIR=$(mktemp -d); node --test tests/unit/task-commit.test.mjs' --subject "fix(commit): reset the git index on a refused commit"`,
  ])
    assert.equal(decideMain(cwd, cmd), "allow", `expected allow under a live driver lock: ${cmd}`);
  for (const cmd of [
    `${TASK_COMMIT} --test-cmd '$(git checkout main)' --subject x`,
    `${TASK_COMMIT} --test-cmd 'export T=$(git fetch)' --subject "fix(guard): deny checkout under a drive lock"`,
    `${TASK_COMMIT} --test-cmd 'git $(echo checkout) main' --subject x`,
    "trap 'git $(echo reset) --hard' EXIT",
    "echo 'git $(echo checkout) main' | sh",
    "echo 'git checkout main' | sh",
  ])
    assert.equal(decideMain(cwd, cmd), "deny", `expected deny under a live driver lock: ${cmd}`);
  assert.equal(decideMain(cycleDir(stateAt("execution")), `${TASK_COMMIT} --test-cmd '$(git stash)' --subject x`), "deny");
  // A guarded dispatch keeps deny-on-ambiguity over single-quoted substitutions: trap runs its text.
  for (const cmd of ["trap '$(git reset --hard)' EXIT; git status", "node x.mjs '$(git reset --hard)'; git status"])
    assert.equal(decide(REVIEWER, cmd), "deny", `expected deny for a reviewer: ${cmd}`);
});

// Quoted text handed to something that runs it as code is read as code: a separator inside it ends
// a command there, so the git after one is judged like any launched git.
test("main thread + a live driver lock: a git in quoted text that find, script, ssh or an interpreter runs is denied", () => {
  const cwd = drivenDir({ live: true });
  for (const cmd of [
    "find . -exec sh -c 'true; git checkout main' +",
    "find . -name x -execdir git checkout main \\;",
    "find . -ok git reset --hard {} \\;",
    "script -q /dev/null sh -c 'true; git checkout main'",
    "ssh localhost \"cd /x; git reset --hard\"",
    "ssh localhost git checkout main",
    "perl -e 'system(\"true; git checkout main\")'",
    "perl -e 'system(\"git reset --hard\")'",
    "python3 -c 'import os; os.system(\"git switch main\")'",
    "ruby -e 'system(\"git clean -fdx\")'",
    "node -e 'require(\"child_process\").execSync(\"git reset --hard\")'",
  ])
    assert.equal(decideMain(cwd, cmd), "deny", `expected deny under a live driver lock: ${cmd}`);
  for (const cmd of ["find . -name '*.md' -exec grep -l 'git checkout' {} +", "find . -name git", "node -e 'console.log(1)'",
    "ssh localhost ls", "perl -ne 'print if /checkout/' notes.md", "node --test tests/unit/block-destructive-git.test.mjs"])
    assert.equal(decideMain(cwd, cmd), "allow", `expected allow under a live driver lock: ${cmd}`);
  const cycle = cycleDir(stateAt("execution"));
  for (const cmd of ["find . -exec git stash \\;", "node -e 'require(\"child_process\").execSync(\"git stash\")'", "ssh localhost git stash"])
    assert.equal(decideMain(cycle, cmd), "deny", `expected deny for main-thread stash: ${cmd}`);
});

// A git whose subcommand is not written out — a substitution or variable supplies it, or xargs feeds
// git its whole argv — may be any subcommand, so under a lock (and, for stash, during a cycle) it is
// denied rather than read as harmless; so is a reset or clean whose options the shell fills in. An
// argument the shell fills in elsewhere hides nothing.
test("main thread + a live driver lock: a git subcommand the guard cannot read is denied, naming why", () => {
  const cwd = drivenDir({ live: true });
  for (const cmd of ["echo $(echo reset) > s; git $(cat s) --hard", "git $SUB --hard", "git \"$(cat s)\" main",
    "echo $(echo checkout) main | xargs git", "echo checkout main | xargs git", "sh -c 'git $(cat s) --hard'",
    "git reset $(cat opts)", "git reset $OPTS HEAD~1", "git clean -n $(cat opts)"])
    assert.equal(decideMain(cwd, cmd), "deny", `expected deny under a live driver lock: ${cmd}`);
  assert.match(decideRaw({ cwd, tool_input: { command: "echo checkout main | xargs git" } }).reason, /cannot read/);
  for (const cmd of ["git status", "git log -1 $(cat ref)", "git diff $(git merge-base HEAD main)", "git ls-files | xargs git log -1",
    "git add $(cat files)", "git reset HEAD~1 -- $FILES"])
    assert.equal(decideMain(cwd, cmd), "allow", `expected allow under a live driver lock: ${cmd}`);
  const cycle = cycleDir(stateAt("execution"));
  for (const cmd of ["echo $(echo stash) > s; git $(cat s)", "echo stash | xargs git", "git $SUB drop"])
    assert.equal(decideMain(cycle, cmd), "deny", `expected deny for main-thread stash: ${cmd}`);
  assert.match(decideRaw({ cwd: cycle, tool_input: { command: "git $SUB drop" } }).reason, /cannot read/);
  for (const cmd of ["git log -1 $(cat ref)", "git ls-files | xargs git log -1"])
    assert.equal(decideMain(cycle, cmd), "allow", `expected allow on the main thread: ${cmd}`);
});

// `-C` sends git elsewhere, but `--git-dir`, `--work-tree`, GIT_DIR and GIT_WORK_TREE can send it
// back: the checkout git acts on is resolved from all of them before the lock's root is compared.
test("main thread + a live driver lock: --git-dir, --work-tree, GIT_DIR and GIT_WORK_TREE pointing at the locked checkout are seen", () => {
  const cwd = drivenDir({ live: true });
  // A path inside command text is the one a POSIX shell reads: forward slashes, since it eats a backslash.
  const other = toPosixPath(cycleDir(null));
  const locked = toPosixPath(cwd);
  for (const cmd of [`git -C ${other} --git-dir=${locked}/.git checkout main`, `git -C ${other} --git-dir ${locked}/.git switch main`,
    `git -C ${other} --work-tree=${locked} reset --hard`, `GIT_DIR=${locked}/.git git -C ${other} checkout main`,
    `GIT_WORK_TREE=${locked} git -C ${other} clean -fdx`, `export GIT_DIR=${locked}/.git; git -C ${other} checkout main`,
    `git -C ${other} -C $D checkout main`, `git -C ${other} --git-dir=$D/.git checkout main`,
    // A work tree elsewhere still moves the branch of the git dir found above the checkout.
    `git --work-tree=${other} reset --hard`, `GIT_WORK_TREE=${other} git checkout main`])
    assert.equal(decideMain(cwd, cmd), "deny", `expected deny under a live driver lock: ${cmd}`);
  for (const cmd of [`git -C ${other} --git-dir=${other}/.git checkout main`, `GIT_DIR=${other}/.git git -C ${other} checkout main`,
    `git -C ${other} --work-tree=. reset --hard`, `git --work-tree=${other} --git-dir=${other}/.git checkout main`])
    assert.equal(decideMain(cwd, cmd), "allow", `expected allow under a live driver lock: ${cmd}`);
});

// An unquoted heredoc body read by cat or tee is data apart from its expansions: prose naming git and
// a drive word or stash, beside a substitution that runs no git, writes a file and runs nothing.
test("an unquoted heredoc body fed to cat is data apart from a substitution that runs git", () => {
  const cycle = cycleDir(stateAt("execution"));
  for (const cmd of ["cat > notes.md <<EOF\nscratch at $(mktemp -d); never run git stash here\nEOF",
    "cat > notes.md <<EOF\ngit stash is banned during a cycle\nEOF",
    "cat <<EOF | tee notes.md\nmade $(date) — git stash drop is named only\nEOF"])
    assert.equal(decideMain(cycle, cmd), "allow", `expected allow on the main thread: ${cmd}`);
  for (const cmd of ["cat > notes.md <<EOF\nrun $(git stash) now\nEOF", "bash <<EOF\n$(mktemp -d)\ngit stash\nEOF",
    "cat <<EOF | sh\nx $(date)\ngit stash\nEOF", "X=1 cat <<EOF\n$(date) git stash\nEOF"])
    assert.equal(decideMain(cycle, cmd), "deny", `expected deny on the main thread: ${cmd}`);
  const cwd = drivenDir({ live: true });
  assert.equal(decideMain(cwd, "cat > b.md <<EOF\ndir $(mktemp -d): git checkout main is banned\nEOF"), "allow");
  assert.equal(decide(REVIEWER, "cat > f.md <<EOF\nat $(date): \\`git reset --hard\\` is banned\nEOF"), "allow");
  assert.equal(decide(REVIEWER, "cat > f.md <<EOF\nhead $(git fetch)\nEOF"), "deny");
});

// Single-quoted text a non-launcher receives runs no substitution where it sits, but the words in it
// are still what a later command may read back: `echo '… reset --hard' > s` followed by a git that
// takes its arguments from s. Its substitution tokens stop counting; its words do not. A command word
// that is a substitution naming git, or the variable $GIT, runs git as surely as the word itself.
test("main thread: quoted text's words stay visible beside a substituted git, which is read as git", () => {
  const cwd = drivenDir({ live: true });
  for (const cmd of [
    "echo '-c x.y=$(x) reset --hard' > s; $(which git) $(cat s)",
    "echo '-c x.y=$(x) checkout main' > s; $(which git) $(cat s)",
    "printf '%s' '-c x.y=$(x) checkout main' > s; $(echo git) $(cat s)",
    "$(which git) $(cat s)",
    "\"$(which git)\" $SUB",
    "`command -v git` $SUB",
    "$(command -v git) $SUB --hard",
    "$GIT $(cat s)",
    "${GIT} $SUB",
    "$GIT checkout main",
    "sudo $(which git) $SUB",
  ])
    assert.equal(decideMain(cwd, cmd), "deny", `expected deny under a live driver lock: ${cmd}`);
  for (const cmd of ["$(which git) status", "$GIT log -1", "$(which git) --version"])
    assert.equal(decideMain(cwd, cmd), "allow", `expected allow under a live driver lock: ${cmd}`);
  const cycle = cycleDir(stateAt("execution"));
  for (const cmd of ["echo '-c x.y=$(x) stash' > s; $(which git) $(cat s)", "echo '$(x) -c a=b stash' > s; G=git; $G $(cat s)",
    "$(which git) $(cat s)", "$GIT $SUB", "$GIT stash"])
    assert.equal(decideMain(cycle, cmd), "deny", `expected deny for main-thread stash: ${cmd}`);
  assert.equal(decideMain(cycle, "$GIT stash list"), "allow");
});

// A launcher's own options and operands come before the command it runs: `-E END`, `-I X`, `-s KILL`,
// `-u me` and flock's lock file are values, not the command, so the git after them is still read.
// xargs supplies git's argv from its input (or in place of its -I string), and a redirection is not an
// argument, so the subcommand is unreadable there.
test("main thread: a git behind a launcher's option values is still read", () => {
  const cwd = drivenDir({ live: true });
  for (const cmd of [
    "xargs -E END git", "xargs -I X git X --hard", "xargs -a f git", "xargs -d '\\n' git", "xargs -n 2 git",
    "xargs git < s", "xargs <s git", "timeout -s KILL 30 git $(cat s) --hard", "timeout --signal KILL 30 git $SUB",
    "sudo -u me git $(cat s)", "sudo -u me timeout 5 git $SUB", "flock f git $SUB", "flock -w 5 f git $SUB",
    "env -u FOO git $SUB", "env -C /tmp FOO=1 git $SUB", "nice -n 5 git $SUB", "ionice -c 2 -n 0 git $SUB",
    "bash -o pipefail -c 'git $SUB'", "ssh -p 22 host git $SUB", "exec -a name git $SUB", "chrt -f 10 git $SUB",
  ])
    assert.equal(decideMain(cwd, cmd), "deny", `expected deny under a live driver lock: ${cmd}`);
  assert.match(decideRaw({ cwd, tool_input: { command: "xargs -I X git X --hard" } }).reason, /cannot read git's subcommand/);
  for (const cmd of ["xargs grep git", "xargs -I X grep git X", "timeout 30 npm test", "flock f grep -n git $SUB",
    "git ls-files | xargs -n 1 git log -1", "timeout -s KILL 30 git status", "bash script.sh $SUB"])
    assert.equal(decideMain(cwd, cmd), "allow", `expected allow under a live driver lock: ${cmd}`);
  const cycle = cycleDir(stateAt("execution"));
  for (const cmd of ["xargs -E END git", "flock f git $SUB", "env -u FOO git $SUB"])
    assert.equal(decideMain(cycle, cmd), "deny", `expected deny for main-thread stash: ${cmd}`);
});

// A launcher runs no shell of its own, so what it hands its command quoted is that command's argument.
const QUOTES_GIT_BEHIND_A_LAUNCHER = [
  "timeout 30 rg 'git reset --hard' docs", 'timeout 30 grep -rn "git checkout -- ." docs', "nice grep -c 'git clean -fd' README.md",
  "timeout 600 git log --grep 'git reset --hard'", "env FOO=1 gh issue comment 5 --body 'git rm now refused'",
  "env FOO='a b' gh issue comment 5 --body 'git reset --hard'", "timeout 30 /usr/bin/grep -rn 'git reset --hard' .",
  'timeout 600 git commit -m "fix: x; git clean -fd"', 'timeout 600 git commit -m "fix: x\ngit reset --hard is refused"',
  'nohup git commit -m "fix: x\ngit reset --hard is refused"', "timeout 600 git commit -m \"$(cat <<'EOF'\nfix: x\ngit reset --hard\nEOF\n)\"",
];
// Nor are a quoted message's words, or a comment's, git's own options and arguments there.
const WORDS_BEHIND_A_LAUNCHER = [
  'timeout 60 git commit -m "docs: refuse --amend"', "timeout 60 git commit -m 'fix: x; git reset --hard is refused'",
  "timeout 60 git checkout main # back", 'timeout 60 git commit -m "$(date): refuse --amend"',
  "find . -name x -exec git commit -m 'refuse --amend' \\;", "timeout 60 git push origin feat/thing # not main",
];
test("main thread: quoted text and comments behind a launcher that runs no shell are data", () => {
  const under = (cwd) => (cmd) => decideMain(cwd, cmd);
  const data = [...QUOTES_GIT_BEHIND_A_LAUNCHER, ...WORDS_BEHIND_A_LAUNCHER];
  decideAll("allow", data, under(cycleDir(stateAt("execution"))));
  const driven = under(drivenDir({ live: true }));
  // Under a lock the four words it looks for behind a launcher stay refused; a message naming none passes.
  decideAll("allow", ['timeout 60 git commit -m "docs: refuse --amend"', "timeout 30 rg 'git rebase main' docs",
    "timeout 600 git commit -m 'fix: x; git rebase main'"], driven);
  decideAll("deny", ["timeout 5 git rebase main", "timeout 5 sh -c 'git rebase main'"], driven);
});

test("a shell that a launcher reaches still runs the quoted text", () => {
  decideAll("deny", [
    "timeout 5 sh -c 'git reset --hard'", "timeout 5 /bin/sh -c 'git reset --hard' x", "nice bash -lc 'git clean -fd'",
    'env X=1 zsh -c "git reset --hard"', "timeout 5 eval 'git reset --hard'", "timeout 5 ssh host 'git reset --hard'",
    "watch -n 1 'git reset --hard'", "timeout 5 watch 'git clean -fd'", "env -S 'git reset --hard'", "env -S'git reset --hard'",
    "env --split-string='git reset --hard'", "flock /tmp/l -c 'git reset --hard'", "script -c 'git reset --hard' log",
    "timeout 5 sh <<< 'git reset --hard'", "sudo -s <<< 'git reset --hard'", "timeout 5 \"$SHELL\" -c 'git reset --hard'",
    "timeout 5 $(which sh) -c 'git reset --hard'", "find . -name x -exec timeout 5 sh -c 'git reset --hard' \\;",
    "timeout 5 find . -exec sh -c 'git reset --hard' \\;", "timeout 5 xargs -I{} sh -c 'git reset --hard {}'",
    "timeout 5 rtk run 'git reset --hard'", "env -S git\\ reset\\ --hard", "bash -c git\\ reset\\ --hard",
    "timeout 5 git reset --hard", 'timeout 5 git "reset" --hard',
    // Launcher options the guard does not know leave their value looking like the command.
    "env -a x bash -c 'git reset --hard'", "strace --output f sh -c 'git reset --hard'", "env -a x sh <<< 'git reset --hard'",
  ], (cmd) => decideMain(cycleDir(stateAt("execution")), cmd));
  decideAll("deny", QUOTES_GIT_BEHIND_A_LAUNCHER, (cmd) => decide(IMPLEMENTER, cmd));
});

// A git with no subcommand behind a launcher runs no subcommand to read, exactly as when it is typed
// directly; `command -v git` and `command -V git` only say where git is.
test("main thread: a launched git with no subcommand, and command -v git, are allowed", () => {
  const launched = ["command -v git", "command -V git", "command -v git >/dev/null && echo ok", "timeout 5 git --version",
    "env git --version", "nice git --help", "sudo git --version", "time git", "time git status"];
  const cycle = cycleDir(stateAt("execution"));
  const cwd = drivenDir({ live: true });
  for (const cmd of launched) {
    assert.equal(decideMain(cycle, cmd), "allow", `expected allow on the main thread: ${cmd}`);
    assert.equal(decideMain(cwd, cmd), "allow", `expected allow under a live driver lock: ${cmd}`);
  }
  for (const cmd of ["command -v git", "command -V git"])
    assert.equal(decide(REVIEWER, cmd), "allow", `expected allow for a reviewer: ${cmd}`);
  assert.equal(decide(REVIEWER, "timeout 5 git --version"), "deny", "a launched git stays denied for a reviewer");
});

// Text piped into a shell is the script that shell runs: what the commands before it in the pipeline
// print is judged as the commands it holds, quoted or not.
test("text piped into a shell is judged as the commands it holds", () => {
  const piped = (git) => [`echo '${git}' | sh`, `printf '${git}' | sh`, `echo "${git}" | bash`, `echo ${git} | zsh`,
    `printf '%s\\n' '${git}' | dash`, `echo '${git}' | tee f | sh`, `echo '${git}' | xargs -0 sh -c`];
  for (const cmd of piped("git reset --hard"))
    assert.equal(decide(REVIEWER, cmd), "deny", `expected deny for a reviewer: ${cmd}`);
  const cwd = drivenDir({ live: true });
  for (const cmd of piped("git checkout main"))
    assert.equal(decideMain(cwd, cmd), "deny", `expected deny under a live driver lock: ${cmd}`);
  const cycle = cycleDir(stateAt("execution"));
  for (const cmd of piped("git stash"))
    assert.equal(decideMain(cycle, cmd), "deny", `expected deny for main-thread stash: ${cmd}`);
  for (const cmd of ["echo 'git status' | sh", "echo 'npm test' | bash", "echo 'git checkout main' | grep checkout", "echo 'git checkout main'"])
    assert.equal(decideMain(cwd, cmd), "allow", `expected allow under a live driver lock: ${cmd}`);
  for (const cmd of ["echo 'git stash' | grep stash", "echo 'npm test' | sh"])
    assert.equal(decideMain(cycle, cmd), "allow", `expected allow on the main thread: ${cmd}`);
});

// A reset or clean option the shell fills in is denied under a lock because the guard cannot read it,
// and the reason says so rather than that the command moves the branch.
test("main thread + a live driver lock: a shell-filled reset or clean option is denied, naming why", () => {
  const cwd = drivenDir({ live: true });
  assert.match(decideRaw({ cwd, tool_input: { command: "git reset $OPTS HEAD~1" } }).reason, /cannot read git reset's options/);
  assert.match(decideRaw({ cwd, tool_input: { command: "git clean -n $OPTS" } }).reason, /cannot read git clean's options/);
  assert.match(decideRaw({ cwd, tool_input: { command: "git reset $(cat opts)" } }).reason, /substitution/);
});

test("main thread in a cycle: an option the shell fills in is refused for every subcommand whose form decides", () => {
  const cwd = cycleDir(stateAt("execution"));
  const filled = ["git commit $X", "git commit -m x $FLAGS", "git branch $X topic", "git branch -d $BRANCHES", "git switch $X main", "git checkout $X", "git checkout $(cat opts)",
    "git merge $X main", "git rebase $X", "git pull $X", "git commit $(cat opts)", "git -C . commit $X", "timeout 60 git commit $X", "echo --amend | xargs git commit",
    "git switch -c y $(git merge-base HEAD main)", "git commit -m x `cat opts`",
    // `$'…'` is one written word, so one that spells an option is still unread.
    "git commit -m x $'--amend'", "git commit -m x $'\\x2d\\x2damend'", "git reset $'--hard'", 'git branch $"-D" topic'];
  decideAll("deny", filled, (cmd) => decideMain(cwd, cmd));
  for (const [cmd, sub, option] of [["git commit $X", "commit", "--amend"], ["git branch $X topic", "branch", "-D"], ["git rebase $X", "rebase", "--autostash"]]) {
    const { reason } = decideRaw({ cwd, tool_input: { command: cmd } });
    assert.ok(reason.includes(`cannot read git ${sub}'s options`) && reason.includes(`\`${option}\``), reason);
    assert.match(reason, /double-quote what the shell fills in/);
  }
  decideAll("allow", ['git commit -m "$MSG"', 'git commit -am "fix: $X"', "git commit -m \"$(cat <<'EOF'\nfix: x\nEOF\n)\"", "git commit -m $'fix: x\\n\\nit\\'s done'",
    "git commit --message=$'fix: x'", 'git commit -m $"fix: x"', 'git commit -F "$FILE"', "git commit -m x -- $FILES", "git commit -m 'docs: reset, rm and clean cost $5'", 'git switch "$BRANCH"',
    'git switch -c "$NAME" "$BASE"', 'git checkout "$BRANCH"', 'git branch -d "$B"', "git branch --list 'feat/*'", 'git merge --no-ff "$B"', 'git rebase "$BASE"',
    'git pull --rebase "$REMOTE"', "git rebase", "git pull --rebase", "git log $OPTS", "git add $FILES", "git diff $X", "git -C /tmp commit $X",
    // A process substitution is the path of one file, never an option.
    "git commit -F <(cat msg)", "git commit --file=<(printf '%s' x)", "git commit -F <(cat <<'EOF'\nfix: x\nEOF\n)",
    // A script a shell runs from a heredoc is judged the same way, its quoted words whole.
    "bash <<'EOF'\ngit commit -F <(cat msg)\nEOF", "bash <<'EOF'\ngit commit -m \"$(date) x\"\nEOF", "bash <<'EOF'\ngit switch \"$(cat b) x\"\nEOF"], (cmd) => decideMain(cwd, cmd));
  decideAll("deny", ["bash <<'EOF'\ngit commit $X\nEOF", "bash <<'EOF'\ngit commit -m x $(cat opts)\nEOF", "bash <<'EOF'\ngit commit -F <(cat msg)$X\nEOF"], (cmd) => decideMain(cwd, cmd));
  decideAll("allow", ["git commit $X", "git branch $X topic"], (cmd) => decideMain(cycleDir(stateAt("done")), cmd));
});

test("a word the shell can only fill with paths refuses no command that is outside the set", () => {
  const cycle = cycleDir(stateAt("execution"));
  const driven = drivenDir({ live: true });
  const unstages = ["git restore --staged src/*.js", "git restore --staged app/\\[id\\]/page.tsx", "git restore --staged app/[id]/page.tsx", "git restore --staged src/{a,b}.ts",
    "git reset HEAD src/*.ts", "git reset -q HEAD app/[id]/page.tsx", "git reset src/*.ts", "git reset ~/x", "git rm --cached *.pyc", "git clean -n *.log", "(git clean -n *.log)",
    "git diff --cached --name-only | xargs git reset", "git diff --cached --name-only | xargs git restore --staged", "git diff --name-only 2>/dev/null |\n xargs git reset -q HEAD",
    "git ls-files -z '*.pyc' | xargs -0 git rm --cached", "git ls-files | xargs -I{} git restore --staged {}", "git diff --name-only $(git merge-base HEAD main) | xargs git reset"];
  decideAll("allow", unstages, (cmd) => decideMain(cycle, cmd));
  // A lock still refuses the word `reset` behind a launcher, whatever follows it.
  const launchedReset = /xargs git reset/;
  decideAll("allow", unstages.filter((cmd) => !launchedReset.test(cmd)), (cmd) => decideMain(driven, cmd));
  decideAll("deny", unstages.filter((cmd) => launchedReset.test(cmd)), (cmd) => decideMain(driven, cmd));
  decideAll("allow", ["git commit -m x docs/*.md", "git commit -F ~/msg", "git commit -m x -F docs/[ab].md"], (cmd) => decideMain(cycle, cmd));
  // A word that may still be an option, and a path the command would overwrite or delete.
  decideAll("deny", ["git clean -n *", "git restore --staged *", "git reset HEAD ?x", "git commit -m x -*.md", "git commit -m x {--amend,x}", "git commit -m x src/$X", 'git commit -m x "$X"*',
    "git reset HEAD src/*.ts $X", "git reset --hard src/*", "git reset --soft src/*", "git reset ':/fix*'", "git reset 'HEAD^{/wip*}'", "git checkout ~/x", "git checkout src/{a,b}.js",
    "git checkout docs/*.md", "git restore src/*.js", "git rm src/*.js", "git clean -f src/*"], (cmd) => decideMain(cycle, cmd));
  // Behind xargs only a git that prints file names, piped straight in, gives paths.
  decideAll("deny", ["echo --hard | xargs git reset", "git diff | xargs git reset", "git ls-files --format=x | xargs git reset", "cat files | xargs git restore --staged",
    "(echo --hard; git ls-files) | xargs git reset", "git ls-files | xargs git reset; echo --hard | xargs git reset", "git ls-files | xargs -a opts git reset",
    "git ls-files | xargs --arg-file=opts git reset", "git ls-files | xargs git reset < opts", "git ls-files || xargs git reset", "git ls-files | xargs git",
    "git ls-files | xargs git reset; echo --hard | x\"\"args git reset", "git ls-files | xargs git reset; sh -c 'echo --hard | xargs git reset'",
    "git diff --name-only | xargs git checkout", "git diff --name-only | xargs git restore", "git ls-files | xargs git rm", "git ls-files | xargs git reset --hard",
    "echo --amend | xargs git commit"], (cmd) => decideMain(cycle, cmd));
  decideAll("deny", ["git reset HEAD src/*.ts", "git clean -n *.log", "git diff --cached --name-only | xargs git reset"], (cmd) => decide(IMPLEMENTER, cmd));
});

// The commit fold carries task-commit.mjs's `--test-cmd` on task-verdict.mjs's call: the same
// git-free substitution, allowed on it exactly as on task-commit.mjs's.
const TASK_VERDICT = "node \"${CLAUDE_PLUGIN_ROOT}/src/execute/task-verdict.mjs\" --task 3 --round 1 --findings .devcycle/findings/3-round-1.md --evidence-class red-green --plan docs/plan.md";
test("main thread + a live driver lock: the driven session's folded task-verdict call is allowed as task-commit's is", () => {
  const cwd = drivenDir({ live: true });
  for (const cmd of [
    `${TASK_VERDICT} --test-cmd "export TMPDIR=$(mktemp -d); node --test tests/unit/block-destructive-git.test.mjs" --subject "fix(guard): deny checkout under a drive lock"`,
    `${TASK_VERDICT} --test-cmd 'export TMPDIR=$(mktemp -d); node --test tests/unit/task-verdict.test.mjs' --subject "fix(verdict): commit an accepted round"`,
  ])
    assert.equal(decideMain(cwd, cmd), "allow", `expected allow under a live driver lock: ${cmd}`);
  for (const cmd of [
    `${TASK_VERDICT} --test-cmd "$(git checkout main)" --subject x`,
    `${TASK_VERDICT} --test-cmd 'git $(echo checkout) main' --subject x`,
  ])
    assert.equal(decideMain(cwd, cmd), "deny", `expected deny under a live driver lock: ${cmd}`);
  assert.equal(decideMain(cycleDir(stateAt("execution")), `${TASK_VERDICT} --test-cmd "$(git stash)" --subject x`), "deny");
});

// #395: under zsh `$(jobs -p)` is empty, so the cleanup kills nothing and the load runs on.
const JOBS_DENIED = [
  "kill $(jobs -p)",
  "kill $(jobs -pr)",
  "kill `jobs -p`",
  'kill "$(jobs -p)"',
  'pids=$(jobs -p); kill $pids',
  "cat <<EOF\n$(jobs -p)\nEOF",
  "trap 'kill $(jobs -p)' EXIT",
  'trap "kill \\$(jobs -p)" EXIT',
  "trap -- 'kill $(jobs -p)' EXIT",
  "if true; then trap 'kill $(jobs -p)' EXIT; fi",
];
const JOBS_ALLOWED = [
  "echo 'kill $(jobs -p)'",
  "# kill $(jobs -p)",
  "cat <<'EOF'\nkill $(jobs -p)\nEOF",
  `echo "$(cat <<'EOF'\nkill $(jobs -p)\nEOF\n)"`,
  "echo \\$(jobs -p)",
  "jobs -p",
  "echo $(jobs -l)",
  `set --; sleep 5 & set -- "$@" $!; trap 'kill "$@" 2>/dev/null' EXIT`,
];

test("#395: a live jobs -p substitution is denied on the main thread of a cycle and on a guarded dispatch", () => {
  const cwd = cycleDir(stateAt("planning"));
  for (const cmd of JOBS_DENIED) {
    assert.equal(decideMain(cwd, cmd), "deny", `main thread: ${cmd}`);
    assert.equal(decide(REVIEWER, cmd), "deny", `guarded: ${cmd}`);
  }
});

test("#395: the deny names the cause and teaches the bounded form", () => {
  const { reason } = decideRaw({ cwd: cycleDir(stateAt("execution")), tool_input: { command: "kill $(jobs -p)" } });
  assert.match(reason, /zsh/);
  assert.ok(reason.includes(`set --; work & set -- "$@" $!; trap 'kill "$@" 2>/dev/null' EXIT`), reason);
  assert.doesNotMatch(reason, /git stash/);
});

test("#395: quoted text, a comment, a quoted heredoc and the bounded form are allowed", () => {
  const cwd = cycleDir(stateAt("execution"));
  for (const cmd of JOBS_ALLOWED) assert.equal(decideMain(cwd, cmd), "allow", cmd);
});

test("#395: outside a cycle, and under a driver lock alone, the main thread is not denied", () => {
  assert.equal(decideMain(cycleDir(null), "kill $(jobs -p)"), "allow");
  assert.equal(decideMain(cycleDir(stateAt("done")), "kill $(jobs -p)"), "allow");
  const locked = cycleDir(stateAt("done"));
  const lock = acquireDriveLock(locked, { statePath: join(locked, ".devcycle", "state.md"), logPath: join(locked, ".devcycle", "drive.log") });
  assert.equal(lock.ok, true);
  assert.equal(decideMain(locked, "kill $(jobs -p)"), "allow");
});

// #276: a read-only git inside a command substitution is classified, not denied on sight.
test("reviewer: a read-only git inside a substitution is allowed", () => {
  for (const c of [
    "X=$(git rev-parse HEAD); echo $X",
    "for f in $(git diff --name-only); do echo $f; done",
    "diff <(git show HEAD:a) a",
    "echo `git log -1`",
    "echo \"base: $(git merge-base HEAD origin/dev)\"",
    "N=$(git diff --name-only | head -1); echo $N",
  ]) assert.equal(decide(REVIEWER, c), "allow", c);
});

test("reviewer: a read-only git may take a read-only git's output as an argument", () => {
  for (const c of [
    "git diff $(git merge-base HEAD origin/dev)..HEAD",
    "git log $(git rev-parse HEAD)",
    "git show --stat $(git rev-list -1 HEAD)",
  ]) assert.equal(decide(REVIEWER, c), "allow", c);
});

test("reviewer: a destructive or unreadable git in a substitution stays denied", () => {
  for (const c of [
    "echo $(git reset --hard)",
    "echo `git stash`",
    "X=$(git checkout -- f)",
    "echo $(git diff --output=/tmp/x)",
    "echo $(echo $(git clean -fd))",
  ]) assert.equal(decide(REVIEWER, c), "deny", c);
});

test("reviewer: a substitution that becomes a git's command, subcommand or options stays denied", () => {
  for (const c of [
    "$(which git) reset --hard",
    "git $(echo reset) --hard",
    "git diff $(cat f)",
    "git reset $(git rev-parse HEAD)",
  ]) assert.equal(decide(REVIEWER, c), "deny", c);
});

test("reviewer: a read-only git's output run as code stays denied", () => {
  for (const c of [
    "eval $(git show HEAD:x.sh)",
    "source <(git show HEAD:x.sh)",
    ". <(git show HEAD:x.sh)",
    "bash <(git show HEAD:x.sh)",
    "sh -c \"$(git show HEAD:x.sh)\"",
  ]) assert.equal(decide(REVIEWER, c), "deny", c);
});

test("reviewer: git archive and git clone stay denied", () => {
  for (const c of ["git archive HEAD | tar -x", "git archive --remote=. --exec=true HEAD", "git clone . /tmp/x"])
    assert.equal(decide(REVIEWER, c), "deny", c);
});

test("every guarded origin gets the substitution rule, an unguarded one is untouched", () => {
  for (const origin of ["devcycle:implementer", "devcycle:red-team-reviewer", "devcycle:spec-reviewer"])
    assert.equal(decide(origin, "git diff $(git merge-base HEAD origin/dev)..HEAD"), "allow", origin);
  assert.equal(decideRaw({ agent_type: "Explore", agent_id: "agent-1", cwd: cycleDir(null), tool_input: { command: "echo $(git reset --hard)" } }).decision, "allow");
});

// A43 (#646): the substitution tripwire matched `\bgit\b` inside a file name, so a read-only command that
// named `block-destructive-git.mjs` beside a `$(…)` was denied to a guarded dispatch. git glued to a
// word character, `-` or `.` is not the git command; a path to the binary, an escape or a quote still is.
test("a guarded dispatch may run a read-only command naming a -git or .git file beside a substitution (A43)", () => {
  for (const origin of [REVIEWER, IMPLEMENTER, "devcycle:spec-reviewer"])
    for (const cmd of [
      "n=$(wc -l < notes.txt); grep -c foo hooks/block-destructive-git.mjs",
      "ls $(dirname hooks/block-destructive-git.mjs)",
      "x=$(cat my-git.txt); echo $x",
      "test -d $(pwd)/.git && echo repo",
    ])
      assert.equal(decide(origin, cmd), "allow", `expected allow for ${origin}: ${cmd}`);
});

test("git as a command inside a substitution is still denied however it is spelled (A43)", () => {
  for (const cmd of [
    "echo $(git reset --hard)",
    "echo $(/usr/bin/git reset --hard)",
    "echo $(\\git reset --hard)",
    'echo $("git" reset --hard)',
    "echo $(/usr/lib/git-core/git-reset --hard)",
    "n=$(wc -l < x); git reset --hard",
  ])
    assert.equal(decide(REVIEWER, cmd), "deny", `expected deny: ${cmd}`);
});

// Promise P6 (docs/design/README.md § 19): while a cycle is active, the main thread may push its
// topic branch but never a protected one, and a push the guard cannot resolve is denied.
test("main thread may not push to a protected branch while a cycle is active", () => {
  const cwd = cycleDir(stateAt("finish"));
  for (const cmd of ["git push origin dev", "git push origin HEAD:dev", "git push origin feat/x:refs/heads/dev", "git push --force origin develop"])
    assert.equal(decideMain(cwd, cmd), "deny", cmd);
});

test("main thread may push a topic branch while a cycle is active", () => {
  const cwd = cycleDir(stateAt("finish"));
  for (const cmd of ["git push -u origin feat/thing", "git push origin feat/thing:feat/thing"])
    assert.equal(decideMain(cwd, cmd), "allow", cmd);
});

test("main thread push the guard cannot resolve is denied while a cycle is active", () => {
  const cwd = cycleDir(stateAt("finish"));
  for (const cmd of ["git push --all origin", "git push --mirror origin", "git push origin $BRANCH", "git push"])
    assert.equal(decideMain(cwd, cmd), "deny", cmd);
});

test("a bare push follows the current branch: a topic branch passes, the default branch is denied", () => {
  const cwd = cycleDir(stateAt("finish"));
  const git = (...args) => spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  gitInit(cwd, ["-b", "main"]);
  git("-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base");
  assert.equal(decideMain(cwd, "git push"), "deny");
  git("checkout", "-q", "-b", "feat/thing");
  assert.equal(decideMain(cwd, "git push"), "allow");
});

test("main thread push is not judged outside a cycle", () => {
  assert.equal(decideMain(cycleDir(null), "git push origin dev"), "allow");
  assert.equal(decideMain(cycleDir(stateAt("done")), "git push origin dev"), "allow");
});

// One ambiguity class per case, over a repo whose default branch is main and whose checkout is a topic branch.
function topicRepo() {
  const cwd = cycleDir(stateAt("finish"));
  const git = (...args) => spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  gitInit(cwd, ["-b", "main"]);
  git("-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base");
  git("checkout", "-q", "-b", "feat/thing");
  return { cwd, git };
}

test("a push names the default branch in a spelling the guard normalizes: prefix, force marker, delete, ref path", () => {
  const { cwd } = topicRepo();
  for (const cmd of ["git push origin main", "git push origin +main", "git push origin HEAD:main", "git push origin feat/thing:refs/heads/main",
    "git push --delete origin main", "git push origin :main", "git push -o ci.skip origin main", "git push --repo origin main", "git push --repo=origin dev",
    "git push --force-with-lease origin main", "git push -- origin main", "git push origin 'main'"])
    assert.equal(decideMain(cwd, cmd), "deny", cmd);
});

test("a push names a protected branch as heads/<name>, which git resolves to refs/heads/<name>", () => {
  const { cwd } = topicRepo();
  for (const cmd of ["git push origin feat/thing:heads/main", "git push origin heads/main", "git push origin feat/thing:heads/dev", "git push origin +heads/main",
    "git push origin feat/thing:refs/heads/heads/main"])
    assert.equal(decideMain(cwd, cmd), "deny", cmd);
});

test("a push whose destination is a tag, a topic branch or a non-branch ref passes", () => {
  const { cwd } = topicRepo();
  for (const cmd of ["git push origin refs/tags/v1", "git push --tags origin", "git push origin feat/thing:refs/heads/feat/other", "git push -o ci.skip origin feat/thing",
    "git push --force-with-lease origin feat/thing", "git push --repo=origin feat/thing"])
    assert.equal(decideMain(cwd, cmd), "allow", cmd);
});

test("a push naming no refspec, or HEAD, follows the current branch", () => {
  const { cwd, git } = topicRepo();
  for (const cmd of ["git push origin", "git push origin HEAD", "git push -u origin HEAD"])
    assert.equal(decideMain(cwd, cmd), "allow", cmd);
  git("checkout", "-q", "main");
  for (const cmd of ["git push origin", "git push origin HEAD", "git push -u origin HEAD"])
    assert.equal(decideMain(cwd, cmd), "deny", cmd);
  git("checkout", "-q", "--detach");
  for (const cmd of ["git push", "git push origin", "git push origin HEAD"])
    assert.equal(decideMain(cwd, cmd), "deny", cmd);
});

test("a push the guard cannot read is denied: a remote, an option or a refspec a variable, substitution or glob fills in", () => {
  const { cwd } = topicRepo();
  for (const cmd of ["git push $REMOTE feat/thing", "git push origin $(git branch --show-current)", 'git push origin "$BRANCH"', "git push origin feat/*",
    "git push $OPTS origin feat/thing", "git push --branches origin", "git push origin :", "git push origin feat/thing:HEAD", "git push --mir origin"])
    assert.equal(decideMain(cwd, cmd), "deny", cmd);
});

test("a push through -C follows that checkout; one the guard cannot place is denied", () => {
  const { cwd, git } = topicRepo();
  git("worktree", "add", "-q", "-b", "feat/other", join(cwd, "wt"));
  const other = cycleDir(null);
  assert.equal(decideMain(cwd, "git -C wt push"), "allow");
  assert.equal(decideMain(cwd, "git -C wt push origin feat/other"), "allow");
  assert.equal(decideMain(cwd, "git -C wt push origin main"), "deny");
  assert.equal(decideMain(cwd, `git -C ${other} push`), "deny");
  assert.equal(decideMain(cwd, "git --git-dir=.git push"), "deny");
  assert.equal(decideMain(cwd, "GIT_DIR=.git git push"), "deny");
  assert.equal(decideMain(cwd, "git -C $DIR push"), "deny");
});

test("a push behind a launcher is judged like a direct one", () => {
  const { cwd } = topicRepo();
  for (const cmd of ["sh -c 'git push origin main'", "env git push origin main", "timeout 30 git push origin main", "xargs git push origin", "git push origin main && echo done"])
    assert.equal(decideMain(cwd, cmd), "deny", cmd);
  for (const cmd of ["sh -c 'git push origin feat/thing'", "env git push origin feat/thing", "git push origin feat/thing && echo done"])
    assert.equal(decideMain(cwd, cmd), "allow", cmd);
});

test("the deny for a push names the push, the stage and the protected branch", () => {
  const { cwd } = topicRepo();
  const { reason } = decideRaw({ cwd, tool_input: { command: "git push origin HEAD:main" } });
  assert.match(reason, /git push/);
  assert.match(reason, /stage: finish/);
  assert.match(reason, /`main`/);
  assert.match(reason, /command: git push origin HEAD:main/);
  assert.doesNotMatch(reason, /git stash/);
});

test("a stash deny keeps its own wording, and a guarded dispatch still may not push at all", () => {
  const { cwd } = topicRepo();
  assert.match(decideRaw({ cwd, tool_input: { command: "git stash" } }).reason, /may not run git stash/);
  assert.equal(decide(IMPLEMENTER, "git push origin feat/thing"), "deny");
});

// #677: the read-only git a dispatch needs, and the text it writes that only names git. Each table
// pairs what passes with its closest spelling that must not.
const heredoc = (reader, body, after = "") => `${reader} <<'EOF'\n${body}\nEOF${after}`;
const PY_RESET = "import subprocess\nsubprocess.run(['git','reset','--hard'])";
const PY_OS_RESET = "import os\nos.system(\"git reset --hard\")";
// Every row is asked before the assertion, so a red run names all the rows that differ, not the first.
function decideAll(want, commands, ask) {
  assert.deepEqual(commands.filter((cmd) => ask(cmd) !== want), [], `expected ${want} for each of these`);
}

test("a dispatch may run every read-only git #677 lists, and still none that destroys", () => {
  for (const origin of [IMPLEMENTER, REVIEWER]) {
    decideAll("allow", [
      "git check-ignore foo", "git branch --show-current", "git worktree list", "git archive HEAD | tar -t", "H=$(cd x && git status)",
      heredoc("python3 -", "print('see `git status` and `git reset --hard`')"),
    ], (cmd) => decide(origin, cmd));
    decideAll("deny", [
      "git reset --hard", "git branch -D x", "git worktree remove x", heredoc("python3 -", PY_RESET), heredoc("bash", "git reset --hard"),
    ], (cmd) => decide(origin, cmd));
  }
});

test("a read-only listing passes wherever a read-only git does", () => {
  decideAll("allow", [
    "(git branch --show-current)", "B=$(git branch --show-current); echo $B", "git -C .. branch -a 2>/dev/null", "git branch --list dev 2>/dev/null", "git branch -a --format='%(refname) - %(subject)'",
    "git branch -a --format='%(refname) %(objectname)'", "git tag -l 'v0.4*' 'v0.5*'", "git show-ref --verify refs/heads/main",
  ], (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("deny", [
    "git branch x", "git tag v1", "git branch $(git branch --show-current)", "git branch --list \"it's\" -D x", "H=$(cd x && git reset --hard)",
    // A `>` inside quotes is dropped as a redirection, taking a closing quote with it.
    "git branch --format \"a > b\" -D x", "git branch --format \"a > b\" newb", "git branch --format \"a > b\" -D x --sort \"c > d\"","$(cd x && git status)", "H=$(cd $(git clean -fd) && git status)",
  ], (cmd) => decide(IMPLEMENTER, cmd));
});

test("a git archive is unpacked only into a directory the tar names", () => {
  decideAll("allow", [
    "D=/tmp/x && mkdir -p $D && git archive HEAD src | tar -x -C $D && ls $D", "git archive HEAD | tar -xC /tmp/x", "git archive HEAD | tar x --directory=/tmp/x", "git archive HEAD > /tmp/a.tar",
    "git archive HEAD | tar -xf- -C /tmp/x", "git archive HEAD | timeout 60 tar -x -C /tmp/x",
  ], (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("deny", [
    "git archive HEAD | tar -x", "git archive HEAD | tar xf -", "(git archive HEAD | cat | tar -xv)", "tar -xf <(git archive HEAD)", "git archive -o f HEAD",
    "git -c tar.tar.command='sh x' archive HEAD",
    "git archive HEAD | tar -xf-", "git archive HEAD | tar --extr", "git archive HEAD | timeout 60 tar -x", "git archive HEAD | sh -c 'tar -x'", "$GIT archive HEAD | tar -x",
    // A script a heredoc feeds or writes, and a line the guard cannot take apart.
    heredoc("bash", "git archive HEAD | tar -x"), heredoc("cat > s", "git archive HEAD | tar -x", "\nsh s"), "git archive HEAD | tar -x; echo $((1<<2))",
  ], (cmd) => decide(IMPLEMENTER, cmd));
});

test("a quoted heredoc is text beside commands that cannot run it", () => {
  const note = "ran `git status`, never `git reset --hard`";
  decideAll("allow", [
    heredoc("cat > r.md", note, "\nnode check.mjs r.md; echo $?"),
    heredoc("cat > r.md", note, "\nenv -u X TMPDIR=/t node check.mjs"),
    heredoc("cat > r.md", note, "\nS=$(mktemp -d); timeout 60 node check.mjs $S"),
    heredoc("cat > r.md", note, "\nnpx prettier --check r.md"),
    heredoc("cat > r.md", note, "\nexport D=\"a b\" TMPDIR=/t; node check.mjs"),
    heredoc("TMPDIR=/t python3 -", `x = "${note}"`),
    heredoc("node --input-type=module", "const t = \"`git clean`\"; /a/.exec(t);"),
    heredoc("python3 -", "import subprocess\nsubprocess.run(['git','status'])\n# `git diff`"),
    heredoc("node", "items.forEach(function (x) {});\nconst s = 'git reset --hard';"),
  ],(cmd) => decide(IMPLEMENTER, cmd));
});

test("a quoted heredoc that something on its line could run is still read as commands", () => {
  for (const body of ["git reset --hard", NAMED]) decideAll("deny", [
    ...["bash s", "./s", ". ./s", "timeout 5 sh s", "X=$(sh s)", "make", "npx -c 'sh s'", "find . -name s -exec sh {} +", "while read l; do $l; done < s",
      "BASH_ENV=s node x.mjs", "export NODE_OPTIONS=--import=./s; node x.mjs",
      "export PATH+=:.; node x.mjs", "export \"NODE_OPTIONS=--import=./s\"; node x.mjs", "env \"NODE_OPTIONS=--import=./s\" node x.mjs","python3 -c 'import os;os.system(open(\"s\").read())'",
      heredoc("python3 -", "import os\nos.system(open('s').read())")].map((after) => heredoc("cat > s", body, `\n${after}`)),
    heredoc("python3 x.py", body),
    heredoc("X=1 cat", body),
    `cat <<'EOF' | python3 x.py\n${body}\nEOF`,
    // A pipe carried past a line break, a launcher in front of the script, and a substitution that an
    // unquoted heredoc expands.
    `cat <<'EOF' |\n${body}\nEOF\npython3 x.py`,
    `cat <<'EOF' | env python3 x.py\n${body}\nEOF`,
    heredoc("cat > s", body, "\ncat > t <<B\n$(bash s)\nB\nnode x.mjs"),
  ], (cmd) => decide(IMPLEMENTER, cmd));
});

test("a program in a heredoc that runs a git which discards work is denied, whatever follows it", () => {
  decideAll("deny", [
    heredoc("python3 -", PY_RESET, "\nnpm test"),
    heredoc("env python3 -", PY_RESET),
    heredoc("python3 -", PY_RESET, "\necho ${X:-1}"),
    heredoc("python3 -", PY_RESET, "\necho $((1<<2))"),
    heredoc("python3", "import os\nos.system(\"cd x && git checkout -- .\")"),
    heredoc("node", "require(\"child_process\").execSync(\"git clean -fd\")"),
    heredoc("node -", "const { spawnSync: s } = require('node:child_process'); s(\"git\", [\"-C\", \"x\", \"reset\", \"--hard\"])"),
    heredoc("perl", "system(\"git reset --hard\");"),
    heredoc("ruby", "`git reset --hard`"),
    // An unquoted heredoc and a piped one are the interpreter's program too.
    `python3 - <<EOF\n${PY_RESET}\nEOF`,
    `cat <<'EOF' | python3 -\n${PY_RESET}\nEOF`,
    // Another program on the line may run what this one writes, so its strings count.
    heredoc("python3 -", "open('b.py','w').write('import os; os.system(\"git reset --hard\")')", "\npython3 b.py"),
  ],(cmd) => decide(IMPLEMENTER, cmd));
  // A probe that builds a scratch repository destroys nothing.
  assert.equal(decide(IMPLEMENTER, heredoc("node", "require(\"child_process\").execSync(\"git init -q\", { cwd: tmp })")), "allow");
});

test("the main thread's stash rule reads a heredoc as text the same way", () => {
  const cwd = cycleDir(stateAt("execution"));
  decideAll("allow", [
    heredoc("cat > r.mjs", "const t = \"`git stash`\";", "\nnode r.mjs"), heredoc("python3 -", "print(\"`git stash`\")"),
  ], (cmd) => decideMain(cwd, cmd));
  decideAll("deny", [
    heredoc("bash", "git stash"), heredoc("cat > s", "git stash", "\nsh s"), heredoc("python3 -", "import subprocess\n# `x`\nsubprocess.run(\"git stash\", shell=True)"),
  ], (cmd) => decideMain(cwd, cmd));
});

// What runs the script a heredoc has just written to /tmp/s.sh, or may: each keeps the body's commands.
const written = (body, after, path = "/tmp/s.sh") => heredoc(`cat > ${path}`, body, `\n${after}`);
const pipedTo = (reader, body) => `cat <<'EOF' | ${reader}\n${body}\nEOF`;
// A body with a `git reset --hard` line is no text beside any command that is not inert, so a shape that
// must keep a body's commands on its own account is asked with one that only names the git, too.
const NAMED = "never `git reset --hard`";
const either = (after) => ["git reset --hard", NAMED].map((body) => written(body, after));

test("a launcher whose command the guard cannot read makes no heredoc text", () => {
  decideAll("deny", [
    ...["timeout 60 /bin/bash /tmp/s.sh", "chmod +x /tmp/s.sh; timeout 60 /tmp/s.sh", "time ./s.sh", "env ./s.sh", "nice ./s.sh",
      "timeout 60 \"$PWD/s.sh\"", "timeout 60 /bin/bash \"$s\"", "timeout 60 \\\n /bin/bash /tmp/s.sh",
      // A path or a variable in front of a harmless word, and a launcher option the guard does not know.
      "timeout 60 /tmp/s.sh cat", "env -a cat bash /tmp/s.sh", "env -S 'sh /tmp/s.sh'", "timeout $T cat /tmp/s.sh",
    ].flatMap(either),
    ...["env /bin/sh", "timeout 60 /bin/bash", "nice /bin/bash", "time /bin/bash -s"]
      .flatMap((reader) => ["git reset --hard", NAMED].map((body) => pipedTo(reader, body))),
    // An interpreter named by path behind a launcher still runs its program.
    heredoc("timeout 60 /usr/bin/python3 -", PY_RESET), heredoc("env -i /usr/local/bin/python3", PY_RESET),
  ], (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("allow", [
    "nice -n 5 node check.mjs", "time -p node check.mjs", "timeout -k 5 60 node check.mjs", "env -u X timeout 60 node check.mjs",
    "/usr/bin/env node check.mjs", "git diff --stat; /bin/cat r.md",
  ].map((after) => heredoc("cat > r.md", "never `git reset --hard`", `\n${after}`)), (cmd) => decide(IMPLEMENTER, cmd));
});

test("a command that can run a program makes no heredoc text", () => {
  decideAll("deny", [
    ...["rg --pre sh x /tmp/s.sh", "sed 's/.*/&/e' /tmp/s.sh", "sed -n 1p -e 'e sh /tmp/s.sh' r.md", "sed $OPTS /tmp/s.sh",
      "sort -S 1 --compress-program=/tmp/s.sh big.txt", "sort $OPTS big.txt",
      "npx -yc 'sh /tmp/s.sh'", "npx bash /tmp/s.sh", "npx -p x prettier", "node --run x", "node --env-file=e x.mjs",
      "node $OPTS x.mjs", "git grep --no-index -Osh -e . -- /tmp/s.sh",
      // The program is not the heredoc's: a launcher's code option, a pipe and a here-string.
      "env python3 -c 'import os;os.system(open(\"s\").read())'", "echo 'import os;os.system(open(\"s\").read())' | python3",
      "python3 <<< 'import os;os.system(open(\"s\").read())'",
    ].flatMap(either),
    written("#!/bin/sh\ngit reset --hard", "perl /tmp/s.sh"),
    written("await $`git reset --hard`;", "npx zx /tmp/s.mjs", "/tmp/s.mjs"),
  ], (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("allow", [
    "sed -n '1,80p' r.md", "sed -n -e 1p r.md", "sort -u -k1,1 r.md", "npx --no-install prettier --check r.md", "node --test r.test.mjs",
    "node --input-type=module -e 'console.log(1)'", "git grep -n x",
  ].map((after) => heredoc("cat > r.md", "never `git reset --hard`", `\n${after}`)), (cmd) => decide(IMPLEMENTER, cmd));
});

// sed runs a shell through its `e` command and `s///e` flag, and writes a second file through `w`.
test("a sed script that only prints, deletes or substitutes leaves a heredoc text", () => {
  decideAll("deny", [
    "sed 's/a/b/w /tmp/x' r.md", "sed 's/a/b/;e sh /tmp/s.sh' r.md", "sed 's/[/]/x/e' /tmp/s.sh", "sed '1e sh /tmp/s.sh' r.md", "sed -i -e 's/x/y/e' /tmp/s.sh",
    "sed -i 'e sh /tmp/s.sh' r.md", "sed --in-place 's/a/b/' r.md", "sed 's/a/b/' r.md -f /tmp/s.sh",
    // A variable inside the script may bring the `e` with it.
    "sed \"s/a/$X/\" /tmp/s.sh", "sed -e \"$S\" /tmp/s.sh",
    // The shell drops backslashes before sed reads the script or an option.
    "sed s/git/git\\/e\\;#/ /tmp/s.sh", "sed \"s/git/git\\\\/;/e;#/p\" /tmp/s.sh", "sed -n p \\-e 'e sh /tmp/s.sh' r.md", "sed -n p '-'e 'e sh /tmp/s.sh' r.md",
  ].flatMap(either), (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("allow", [
    "sed 's/a/b/' r.md", "sed 's|a/b|c|g' r.md | head", "sed -E 's/(a)+/\\1/g' r.md", "sed '1,5d;s/x;y/z/' r.md", "sed '/^#/d' r.md", "sed 5q r.md",
    "sed -i '' 's/a/b/' r.md", "sed -i.bak -e 's/a/b/' -e '$d' r.md",
  ].map((after) => heredoc("cat > r.md", "never `git reset --hard`", `\n${after}`)), (cmd) => decide(IMPLEMENTER, cmd));
});

test("a word the shell fills in before an interpreter's script leaves a heredoc's commands", () => {
  decideAll("deny", [
    "python3 $OPTS x.py", "perl $OPTS x.pl", "ruby $OPTS x.rb", "python3 -W $A x.py",
  ].flatMap(either), (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("allow", [
    "python3 \"$S/check.py\" r.md", "python3 x.py $A", "python3 -u -- x.py",
  ].map((after) => heredoc("cat > r.md", "never `git reset --hard`", `\n${after}`)), (cmd) => decide(IMPLEMENTER, cmd));
  // A line that names Perl keeps the strict reading, in which a backtick beside a heredoc is a substitution.
  assert.equal(decide(IMPLEMENTER, heredoc("cat > r.md", "never git reset --hard", "\nperl -I lib x.pl")), "allow");
  assert.equal(decide(IMPLEMENTER, heredoc("cat > r.md", "never `git reset --hard`", "\nperl -I lib x.pl")), "deny");
});

// A command too long to read to its end is still the command it starts as.
test("a program that discards many files at once is still denied", () => {
  const paths = Array.from({ length: 60 }, (_, k) => `src/generated/file-${k}.js`);
  decideAll("deny", [
    heredoc("python3 -", `import subprocess\nsubprocess.run(['git','checkout','--',${paths.map((path) => `'${path}'`).join(",")}])`),
    heredoc("python3 -", `import os\nos.system('git checkout -- ${paths.join(" ")}')`),
  ], (cmd) => decide(IMPLEMENTER, cmd));
});

test("a heredoc script is not text for a quoted assignment or a file that only looks like cat", () => {
  for (const body of ["git reset --hard", NAMED]) decideAll("deny", [
    written(body, "X=\"a true\" bash /tmp/s.sh"),
    written(body, "X='a true' bash /tmp/s.sh"),
    written(body, "X=a\\ true bash /tmp/s.sh"),
    written(body, "chmod +x /tmp/x/cat; /tmp/x/cat", "/tmp/x/cat"),
  ], (cmd) => decide(IMPLEMENTER, cmd));
});

test("a continued line is read as one, so an unpack over the tree is still seen", () => {
  decideAll("deny", [
    "git archive HEAD | \\\n  tar -x", "git archive HEAD > /tmp/a.tar && \\\n  tar -xf /tmp/a.tar", "true && \\\n git archive HEAD | tar -x",
    "git archive HEAD | tar \\\n xf -", "git archive HEAD | ta\\\nr -x", "git archive HEAD | cat $(true \\\n) | tar -x",
    heredoc("bash", "git archive HEAD | \\\n  tar -x"), heredoc("cat > s", "git archive HEAD | tar \\\n xf -", "\nsh s"),
  ], (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("allow", ["git archive HEAD | \\\n  tar -x -C /tmp/x", "git archive HEAD | tar -x \\\n  -C /tmp/x"], (cmd) => decide(IMPLEMENTER, cmd));
});

test("a tar the shell fills in, by name or by option, unpacks over the tree", () => {
  decideAll("deny", [
    "git archive HEAD | tar $OPTS", "git archive HEAD | $TAR -x", "git archive HEAD | \"$TAR\" -x", "git archive HEAD | timeout 5 $TAR -x",
    "git archive HEAD | $(which tar) -x", "git archive HEAD | env tar $OPTS", "tar $OPTS <(git archive HEAD)",
  ], (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("allow", [
    "git archive \"$SHA\" | tar -x -C $D && \"$D/run.sh\"", "git archive HEAD | timeout \"$T\" tar -x -C /tmp/x", "git archive HEAD | sh -c 'tar -x -C \"$D\"'",
  ], (cmd) => decide(IMPLEMENTER, cmd));
});

// The script a heredoc wrote can be run by a program that no heredoc holds.
test("a program written on the line itself keeps a heredoc script's commands", () => {
  const code = "import os; os.system(\"sh /tmp/s.sh\")";
  decideAll("deny", [
    `echo '${code}' > /tmp/t.py; python3 /tmp/t.py`,
    `printf '${code}' > /tmp/t.py; python3 /tmp/t.py`,
    `cat <<< '${code}' > /tmp/t.py; python3 /tmp/t.py`,
    `CODE='${code}'; python3 -c "$CODE"`,
    `export CODE='${code}'; python3 -c "$CODE"`,
  ].flatMap(either), (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("deny", [
    heredoc("node --input-type=module", "import { $ } from './node_modules/zx/build/index.js';\nawait $`git reset --hard`;"),
  ], (cmd) => decide(IMPLEMENTER, cmd));
});

test("a redirection, a find and an unzip are no way round the unpack rule", () => {
  decideAll("deny", [
    "git archive HEAD | tar>log -x", "git archive HEAD | tar x>log", "git archive HEAD | tar -x>log", "find . -maxdepth 0 -exec git archive HEAD \\; | tar -x",
    "git archive --format=zip HEAD > /tmp/a.zip && unzip -o /tmp/a.zip",
    // A `-C` in a comment or inside a quoted word names no directory.
    "git archive HEAD | tar -x # -C /tmp/x", "git archive HEAD | tar -x --exclude 'a -C b'",
  ], (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("allow", ["git archive HEAD | tar -x -C /tmp/x 2>/tmp/log", "git archive HEAD | tar -t>log"], (cmd) => decide(IMPLEMENTER, cmd));
});

test("a word the shell fills in makes no archive or listing read-only", () => {
  decideAll("deny", [
    "git archive {-o,f} HEAD", "git archive $OPTS HEAD", "git archive HEAD *", "git archive \"$@\"", "git archive \"${OPTS[@]}\" HEAD",
    "git archive --prefix=$P/ HEAD", "git archive $(git rev-parse HEAD)", "git branch --list $X", "git tag -l $X",
    "H=$(git branch --list $(git log -1 --format=%s))",
  ], (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("allow", [
    "git archive \"$SHA\" | tar -x -C \"$D\"", "git archive --prefix=\"$P/\" HEAD | tar -x -C /tmp/x", "git archive \"$(git rev-parse HEAD)\" | tar -t",
    "git branch --contains \"$SHA\"", "git diff $OPTS",
  ], (cmd) => decide(IMPLEMENTER, cmd));
});

test("neither a quoted > nor a comment makes a writing branch or tag a listing", () => {
  decideAll("deny", [
    "git branch --format \"x >\" \"-D\" y \"z >\"", "git tag --format \"x >\" \"-d\" v1 \"z >\"", "git branch --format 'x >' '-D' y 'z >'",
    "git branch --format \"<x\" \"-D\" y \"<z\"", "git branch newname # --list", "git tag v9 # --list",
    "echo $(git branch --format \"x >\" \"-D\" y \"z >\")",
  ], (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("allow", [
    "git branch --show-current # where am I", "git tag -l 'v*' # releases", "git branch -a --format='%(refname) > %(subject)'",
    "git log --format='%h > %s' -1", "git branch --list '#*'",
  ], (cmd) => decide(IMPLEMENTER, cmd));
});

test("a program that runs git through a library or an alias is denied", () => {
  const triple = "\"\"\"\ngit reset --hard\n\"\"\"";
  decideAll("deny", [
    heredoc("node --input-type=module", "import { $ } from 'zx';\nawait $`git reset --hard`;"),
    heredoc("node", "const sh = require('shelljs');\nsh.exec(`\ngit reset --hard\n`);"),
    heredoc("node", "const { $ } = await import('zx/core');\nawait $`git reset --hard`;"),
    heredoc("python3 -", `import os as o\no.system(${triple})`),
    heredoc("python3 -", `from os import system as s\ns(${triple})`),
    heredoc("python3 -", `import sh\nsh.bash("-c", ${triple})`),
    heredoc("perl", "my @c = (\"sh\", \"-c\", \"\ngit reset --hard\n\");\nsystem @c;"),
  ], (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("allow", [
    heredoc("node --input-type=module", "import { readFileSync } from 'node:fs';\nimport x from './x.mjs';\nconst s = 'git reset --hard';"),
    heredoc("python3 -", "import platform\nprint(platform.system(), 'git reset --hard')"),
  ], (cmd) => decide(IMPLEMENTER, cmd));
});

test("the main thread's stash rule keeps a script that a launcher or a program runner reaches", () => {
  const cwd = cycleDir(stateAt("execution"));
  decideAll("deny", [
    ...["timeout 60 /bin/bash /tmp/s.sh", "time ./s.sh", "rg --pre sh x /tmp/s.sh", "npx bash /tmp/s.sh"]
      .flatMap((after) => ["git stash", "run `git stash` never"].map((body) => written(body, after))),
    pipedTo("env /bin/sh", "git stash"), pipedTo("env /bin/sh", "run `git stash` never"),
    // A language that runs backticks still does behind a launcher.
    heredoc("env ruby -", "`git stash`"), heredoc("timeout 5 perl", "`git stash`;"),
  ], (cmd) => decideMain(cwd, cmd));
});

test("a word a launcher reads past that the shell may split leaves a heredoc's commands", () => {
  decideAll("deny", ["env X=$Y cat r.md", "env -u $X cat r.md", "nice -n $N cat r.md"]
    .flatMap(either), (cmd) => decide(IMPLEMENTER, cmd));
});

// hooks/hooks.json gives the guard 5 s and blocks the call past them, so a slow verdict is a wrong denial.
test("a very large program heredoc is judged well inside the hook's timeout", () => {
  const body = "import subprocess\n" + "# see git status in the notes of this long line of prose\n".repeat(8000);
  const used = hookCpuMs(() => assert.equal(spawned(IMPLEMENTER, heredoc("python3 -", body)), "allow"));
  assert.ok(used < 3000, `used ${used} ms of CPU`);
});

// `git grep -O` hands the files it finds to a program; every other spelling of a search is inert.
test("an everyday git grep is not denied for what its pattern or pathspec holds", () => {
  const note = "ran `git status`, never `git reset --hard`";
  decideAll("allow", [
    "git grep -n 'run `git stash`'", "git grep -n 'run `git stash`' -- hooks", "git grep -n '$(git rev-parse' -- hooks",
    "git grep -n foo $(git merge-base main HEAD)", "git grep -n TODO $(git rev-parse HEAD) -- hooks",
    "git grep -n '`git stash`' -- docs/*.md",
    "git diff HEAD -- $(git grep -l foo -- *.mjs)", "git diff HEAD -- $(git grep -l -eHOOKS)",
    "git grep -l x -- *.md\ncat > .devcycle/findings/1.md <<'XX'\n- run `git stash` never\nXX",
    "git grep -n -eTODO -- hooks; cat > /tmp/n.md <<'XX'\ngit stash is banned\nXX",
    "git grep -n foo $(git rev-parse HEAD) $(git merge-base $BASE HEAD)",
    // A variable or brace list beside text that only other rules read: every `git grep` is inert there.
    "git grep -n 'run `git stash`' $REV", "git diff HEAD -- $(git grep -l foo {my-dir,src})",
    // Nothing before `--` here is `-O`: a quoted pattern, an option's value, a redirect's target.
    ...["git grep -n 'pass -O here' -- hooks", "git grep -n -e -O -- hooks", "git grep -n -f -O", "git grep -n -- -O",
      "git grep -n -C3 x -- $DIR {a,b}", "git grep -n \"a > b\" -- hooks > $OUT 2>/dev/null", "git grep -n x docs/*.md HEAD~$N",
      "git grep -n $'\\t' -- hooks", "git grep -n $PATTERN -- hooks", "git grep -n x {a,b}"].map((grep) => heredoc("cat > r.md", note, `\n${grep}`)),
  ], (cmd) => decide(REVIEWER, cmd));
  const cwd = cycleDir(stateAt("execution"));
  decideAll("allow", ["git grep -n '`git stash`' -- docs/*.md"], (cmd) => decideMain(cwd, cmd));
});

test("a git grep that may open its files in a program keeps a heredoc script's commands", () => {
  const searched = (words) => `git grep --no-index ${words} -e . -- /tmp/s.sh`;
  decideAll("deny", [
    ...["-Osh", "-nOsh", "-5Osh", "--open-files-in-pager", "--open-files-in-pager=sh", "'--open-files-in-pager=sh'", "--op=sh",
      "\"-Osh\"", "\\-Osh", "$'-Osh'", "$'a\\'' -Osh", "-e . -Osh", "-e -- -Osh", "\"a > b\" -Osh", "$(git rev-parse -q --verify none)-Osh"]
      .flatMap((words) => either(searched(words))),
    // What the shell fills in at the start of a word may be any option. Only the reading of a heredoc as
    // text asks: the script runner beside the search keeps that the one way the body can pass.
    ...["$OPTS", "${OPTS}", "\"\"$OPTS", "$=OPTS", "{-O,sh}", "{x,-Osh}", "{,x}-Osh", "{{-O,sh},x}"]
      .flatMap((words) => either(`${searched(words)}; node x.mjs`)),
    "git grep -Osh foo $(git rev-parse HEAD)", "git grep foo $(cat /tmp/o)",
  ], (cmd) => decide(IMPLEMENTER, cmd));
});

test("an empty option value or a quoted --output after a quoted subcommand makes no git read-only", () => {
  decideAll("deny", [
    "git branch --format \"\" newname", "git tag --sort '' v9", "git archive --prefix \"\" -o f HEAD",
    "git \"diff\" \"--output=f\"", "git 'log' '--output=f'",
  ], (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("allow", [
    "git branch --format \"\" --list", "(git branch -a )", "git grep -n -e \"--output=\" -- hooks", "git log --grep \"--output\"",
  ], (cmd) => decide(IMPLEMENTER, cmd));
});

test("a function named like a tool, or an ANSI-C quoted assignment, leaves a heredoc's commands", () => {
  decideAll("deny", [
    "cp () { sh /tmp/s.sh; }; cp", "rm ( ) { bash /tmp/s.sh; }; rm", "X=$'a\\' true' bash /tmp/s.sh",
  ].flatMap(either), (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("allow", [heredoc("cat > r.md", "never `git reset --hard`", "\ngrep -c $'don\\'t' r.md")], (cmd) => decide(IMPLEMENTER, cmd));
});

test("a tar behind rtk or noglob, or with -C taken as a pattern, still unpacks over the tree", () => {
  decideAll("deny", [
    "git archive HEAD | rtk tar -x", "git archive HEAD | noglob tar -x", "git archive HEAD | tar -x --exclude -C",
  ], (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("allow", [
    "git archive HEAD | rtk tar -x -C /tmp/x", "git archive HEAD | tar -x --exclude node_modules -C /tmp/x",
    "git archive HEAD | tar --extract -C /tmp/x", "git archive HEAD | tar -x --exclude=-C -C /tmp/x",
  ], (cmd) => decide(IMPLEMENTER, cmd));
});

// `2>&1`, `&>f` and `>|f` hold a `&` or `|` that ends no command; an escaped `>` before one is no redirection.
test("a redirection ends no command, so the options after it are still read", () => {
  decideAll("deny", [
    "git branch 2>&1 -D x", "git branch >/dev/null 2>&1 -D x", "git branch &>/dev/null -D x", "git branch >| f -D x", "git branch >&| f -D x",
    "git tag 2>&1 -d v1", "git archive HEAD 2>&1 -o README.md",
    "git status & git reset --hard", "git status 2>&1& git reset --hard", "git status && git reset --hard", "git status | git reset --hard",
    "git status |& git reset --hard", "git status || git reset --hard", "git status \\>& git reset --hard", "git status \\>| git reset --hard",
  ], (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("allow", [
    "git status 2>&1", "git branch -a 2>&1", "git diff 2>&1 | head", "git branch -a >/dev/null 2>&1", "git branch -a &>/dev/null", "git branch -a >| f",
    "git branch -a>&2", "git archive HEAD 2>&1 | tar -t", "git status \\\\>&2", "git status & git diff |& head",
  ], (cmd) => decide(IMPLEMENTER, cmd));
  const { cwd } = topicRepo();
  decideAll("deny", ["git push 2>&1 origin main", "git push &>/dev/null origin main"], (cmd) => decideMain(cwd, cmd));
  decideAll("allow", ["git push 2>&1 origin feat/thing"], (cmd) => decideMain(cwd, cmd));
});

test("every tar in a launcher's script is judged, each with its own arguments", () => {
  const archived = (after) => `git archive HEAD > a.tar; ${after}`;
  decideAll("deny", [
    "sh -c 'tar tf a.tar; tar xf a.tar'", "bash -c \"tar tf a.tar && tar xf a.tar\"", "sh -c 'tar xf a.tar -C /tmp/x; tar xf a.tar'",
    "sh -c \"bash -c 'tar tf a.tar; tar xf a.tar'\"", "eval tar\\ tf\\ a.tar\\;tar\\ xf\\ a.tar",
    // Wherever in the script a tar stands, the launcher may run it.
    "sh -c 'case $x in a) tar xf a.tar;; esac'", "sh -c 'f(){ tar xf a.tar; }; f'", "sh -c 'find . -exec tar xf a.tar \\;'",
  ].map(archived), (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("allow", [
    "sh -c 'tar tf a.tar; tar xf a.tar -C /tmp/x'", "bash -c \"tar xf a.tar -C /tmp/x && tar tf a.tar\"", "sh -c \"bash -c 'tar tf a.tar; tar xf a.tar -C /tmp/x'\"",
    "sh -c 'command -v tar && node x.mjs'",
  ].map(archived), (cmd) => decide(IMPLEMENTER, cmd));
});

test("a word the shell fills in is the tar only where a command's name stands", () => {
  decideAll("allow", [
    "cd $D && env -u DEVCYCLE_DRIVE_TOKEN TMPDIR=$T node --test tests/unit/*.test.mjs",
    "cd $D && timeout \"$T\" node --test tests/unit/*.test.mjs",
    "eval TMPDIR=$T node --test tests/unit/*.test.mjs",
    "bash -c 'cd $D && node --test tests/unit/*.test.mjs'",
    "env TMPDIR=$T sh -c 'node --test tests/unit/*.test.mjs'",
    "xargs -n1 echo $LIST",
  ].map((after) => `git archive HEAD | tar -x -C $D && ${after}`), (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("deny", [
    "timeout 5 $TAR -x", "env -u X TMPDIR=$T $TAR -x", "env X=1 \"$TAR\" -xf -", "nice 10 $TAR -x", "sh -c 'cd /tmp && $TAR -x'", "bash -c \"$TAR -x\"",
  ].map((after) => `git archive HEAD | ${after}`), (cmd) => decide(IMPLEMENTER, cmd));
});

// bash hands git a `}` that closes no group, as an option's value or as a name it creates.
test("a } or ) is dropped only where it closes a group", () => {
  decideAll("deny", [
    "git branch --format } newname", "git archive --prefix } -o f HEAD", "git tag --sort } v9", "git branch }", "git tag }", "git branch --format ) newname",
    "{ git branch --format } newname; }",
  ], (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("allow", [
    "(git branch -a )", "(git branch -a ) 2>&1", "( cd x; git branch -a )", "{ git branch -a }", "{ git branch -a; }", "git branch --format '}' --list",
  ], (cmd) => decide(IMPLEMENTER, cmd));
});

test("a quoted word is one word to the read-only decision, whatever it holds", () => {
  decideAll("allow", [
    "git branch -a --format '%(refname) -n %(subject)'", "git branch -a --format \"%(refname) -D\"", "git tag -l --format '%(refname) -d %(subject)'",
    "git branch -a # what's here",
  ], (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("deny", [
    "git branch -a --format '%(refname)' -D x", "git branch --format '%(refname) -n' newname",
    // A quote left open: the words after it cannot be read. `g"i"t` keeps the text past the parse denial.
    "g\"i\"t archive HEAD \"",
  ], (cmd) => decide(IMPLEMENTER, cmd));
});

const NOTE = "never `git reset --hard`";
const noted = (after) => written(NOTE, after, "r.md");
const SCRIPT = "/tmp/s.sh";

test("a Perl or Ruby line keeps the strict reading of its heredocs", () => {
  decideAll("deny", [
    heredoc("ruby", "cmd = <<~SH\n  git reset --hard\nSH\nsystem cmd"),
    heredoc("ruby", "ok = system <<~SH\n  git reset --hard\nSH"),
    heredoc("ruby", "abort unless system <<~SH\n  git reset --hard\nSH"),
    ...[
      `ruby -e 'cmd = "sh ${SCRIPT}"; system cmd'`,
      `perl <<'B'\nopen(my $p, "-|", "sh ${SCRIPT}");\nB`,
      `perl <<'B'\nopen(my $p, "sh ${SCRIPT} |");\nB`,
      `perl -e 'open F, "|sh ${SCRIPT}"'`,
      `perl <<'B'\nreadpipe("sh ${SCRIPT}");\nB`,
      `ruby -e 'puts open("|sh ${SCRIPT}").read'`,
    ].flatMap(either),
    heredoc("perl", "open(my $p, \"|-\", \"sh\");\nprint $p <<'SH';\ngit reset --hard\nSH"),
  ], (cmd) => decide(IMPLEMENTER, cmd));
});

test("a Python or Node program beside a heredoc script starts processes unless all it imports starts nothing", () => {
  const python = (program, body) => written(body, `python3 - <<'PY'\n${program}\nPY`);
  const node = (program, body) => written(body, `node --input-type=module <<'JS'\n${program}\nJS`);
  const eitherRun = (run) => (program) => ["git reset --hard", NAMED].map((body) => run(program, body));
  const reads = "import re, json\nfrom pathlib import (\n    Path,\n)\nprint(Path('r.md').read_text())";
  const readsInNode = "import { readFileSync } from 'node:fs';\nconsole.log(readFileSync('r.md', 'utf8'));";
  decideAll("deny", [
    // The script's own line is a git that discards work, whatever the program imports.
    python(reads, "git reset --hard"), node(readsInNode, "git reset --hard"),
    ...[
      `import os, sh\nsh.sh("${SCRIPT}")`,
      `import sys, pexpect\npexpect.run("sh ${SCRIPT}")`,
      `import os\nos.posix_spawnp("sh", ["sh", "${SCRIPT}"], os.environ)`,
      `import trio\ntrio.run(trio.run_process, ["sh", "${SCRIPT}"])`,
      `from os import (\n    system as run,\n)\nrun("sh ${SCRIPT}")`,
      "import asyncio", "import helper", "import os as o", "from os import *",
    ].flatMap(eitherRun(python)),
    ...[
      "import { Worker } from 'node:worker_threads';", "const name = 'child_' + 'process';\nawait import(name);", "const r = require;",
    ].flatMap(eitherRun(node)),
    // Appended to a file that imports the call already.
    heredoc("cat >> t.mjs", "execSync(`git reset --hard`);", "\nnode t.mjs"),
  ], (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("allow", [python(reads, NAMED), node(readsInNode, NAMED)], (cmd) => decide(IMPLEMENTER, cmd));
});

test("a command-line program or text piped to an interpreter is judged by what it imports", () => {
  decideAll("deny", [
    `python3 -c 'import subprocess; subprocess.run("sh r.md", shell=True)'`, `python3 -Bc'import sh; sh.sh("r.md")'`,
    `echo 'import sh; sh.sh("r.md")' | python3`, `echo import sh | python3`, `python3 <<< 'import sh'`, `python3 -c "$CODE"`,
    `node -e 'import("child_" + "process")'`, `node --eval='require(process.argv[1])' x`, `CODE='import sh'; python3 -c "$CODE"`,
    `sed 's/x/import subprocess/' a > t.py; python3 t.py`,
  ].map(noted), (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("allow", [
    "node --test tests/unit/spawn-guard.test.mjs", "grep -n 'import subprocess' hooks/x.py", "grep -rn 'eval(' hooks",
    "node x.mjs eval exec", "python3 -c 'import json; print(1)'", "node -e 'console.log(1)'", "python3 x.py 'import sh'",
  ].map(noted), (cmd) => decide(IMPLEMENTER, cmd));
});

test("a word in a comment or a string of a harmless program starts nothing", () => {
  const program = "# a fork (of the repo)\nnote = 'git stash'\nprint(note)";
  decideAll("allow", [
    heredoc("python3 -", program),
    heredoc("python3 -", "# os.system('git reset --hard') is what the old script ran\nprint('eval(x)')"),
    heredoc("node", "// eval(x) is banned\nconst s = 'git reset --hard';"),
  ], (cmd) => decide(IMPLEMENTER, cmd));
  assert.equal(decideMain(cycleDir(stateAt("execution")), heredoc("python3 -", program)), "allow");
});

test("beside a program that starts processes, a body that is no program passes the ordinary shell reading", () => {
  const runsIt = `python3 -c 'import os; os.system("sh ${SCRIPT}")'`;
  decideAll("deny", [
    "git archive HEAD | tar x", "git archive \\\n -o README.md HEAD", "echo \"-D x\" | xargs git branch", "g\"i\"t reset --hard",
  ].map((body) => written(body, runsIt)).concat(
    // The archive and the tar that unpacks it may sit in two bodies.
    written("git archive HEAD > /tmp/a.tar", `cat > t.sh <<'B'\ntar -xf /tmp/a.tar\nB\n${runsIt}`),
  ), (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("allow", [
    written("git status\ngit archive HEAD | tar x -C /tmp/x", runsIt),
    written("ran `git status`", runsIt, "r.md"),
  ], (cmd) => decide(IMPLEMENTER, cmd));
  // A body is a program when its file's name and its imports both say so; only then is it not read as shell.
  // A shell reading this would hand git's output to another shell.
  const probe = "import { readFileSync } from 'node:fs';\nconst s = `git status | sh`;";
  decideAll("allow", [written(probe, runsIt, "probe.mjs")], (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("deny", [
    written("git archive HEAD | tar x", runsIt, "s.py"),
    written("git archive HEAD | tar x", runsIt, "s.mjs"),
  ], (cmd) => decide(IMPLEMENTER, cmd));
});

test("an interpreter module that is not known to be safe leaves a heredoc's commands", () => {
  const tox = "[testenv]\ncommands =\n  git reset --hard";
  decideAll("deny", [
    "python3 -m tox", "python3 -mtox", "python3 -Im tox", "python3 -m \"$M\"", "python3.12 -m nox",
  ].flatMap((after) => [tox, "[testenv]\n; runs `git reset --hard`"].map((body) => written(body, after, "tox.ini"))), (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("allow", [
    "python3 -m json.tool r.json", "python3 -m pytest -q", "python3 -mpytest tests", "python3 -m unittest", "python3 -m py_compile x.py",
    "python3 x.py -m tox",
  ].map(noted), (cmd) => decide(IMPLEMENTER, cmd));
});

test("a program's git command is read past every global option and redirection", () => {
  const run = (git) => heredoc("python3 -", `import subprocess\nsubprocess.run(${git})`);
  decideAll("deny", [
    ...["--namespace", "--config-env", "--attr-source", "--super-prefix"].map((option) => run(`['git','${option}','x','reset','--hard']`)),
    ...["git branch 2>&1 -D x", "git branch &>/dev/null -D x", "git tag 2>&1 -d v1", "git tag --delete v1", "git tag -f v1"]
      .map((git) => run(`"${git}", shell=True`)),
  ], (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("allow", [
    run("\"git branch -a 2>&1\", shell=True"), run("['git','--namespace','x','status']"),
    // A probe tags its scratch repository.
    run("['git','-C',tmp,'tag','v1']"),
  ], (cmd) => decide(IMPLEMENTER, cmd));
});

test("a script path that only starts with a variable is still that script", () => {
  decideAll("allow", [
    "S=/x/scripts; node $S/authored-claims-check.mjs r.md", "node ${CLAUDE_PLUGIN_ROOT}/x.mjs r.md", "node $S/lib/check.js r.md",
    "node --test ${S}/a.test.cjs", "S=$PWD/scripts; node $S/check.mjs r.md", "export S=/x; node $S/check.mjs r.md",
    "for d in a b; do node $d/check.mjs; done",
  ].map(noted), (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("deny", [
    "node $OPTS x.mjs", "node $S r.md", "node ${S}.mjs", "node $S/$T.mjs", "node $S/run r.md", "node $S/*.mjs", "node $S/{a,b}.mjs",
    "node x$S/check.mjs", "node \"$A\"$S/check.mjs",
    // What the line assigns the variable may split into words, be an option, or be anything at all.
    "S=-r/tmp/x; node $S/check.mjs", "S='--require /tmp/s.js /x'; node $S/check.mjs", "S=\"a b\"; node $S/check.mjs",
    "export S=--eval; node ${S}/check.mjs", "for S in -r x; do node $S/check.mjs; done", "T=-r; S=$T; node $S/check.mjs",
    "S=$(cat /tmp/o); node $S/check.mjs", "S=*; node $S/check.mjs", "S=$'\\x2dr'; node $S/check.mjs", "for S; do node $S/check.mjs; done",
  ].map(noted), (cmd) => decide(IMPLEMENTER, cmd));
});

test("npx runs a named checker or test runner past npx's own options, and nothing else", () => {
  decideAll("allow", [
    "npx vitest run", "npx ng test", "npx jest r.test.js", "npx tsx check.ts", "npx tsx $S/check.mjs r.md",
    "npx --prefix web prettier --check r.md", "npx --prefix=web --yes vitest run", "npx -y eslint r.js", "npx --no-install tsc -p .",
  ].map(noted), (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("deny", [
    "npx playwright test", "npx -c 'sh s'", "npx --call 'sh s'", "npx bash s.sh", "npx zx s.mjs", "npx --prefix web bash s.sh", "npx --prefix $D prettier r.md",
    "npx --prefix=$D prettier r.md", "npx --userconfig x prettier r.md",
    // tsx is judged as Node is: a script file, and no program of its own.
    "npx tsx", "npx tsx -", "npx tsx - x.ts", "npx tsx -e 'x'", "npx tsx --eval=x check.ts", "npx tsx $OPTS check.ts", "npx tsx watch check.ts",
  ].flatMap(either), (cmd) => decide(IMPLEMENTER, cmd));
});

test("env, timeout, time and nice pass a heredoc only under options the guard knows", () => {
  decideAll("allow", [
    "time -o /tmp/t node check.mjs", "time --output=/tmp/t -p node check.mjs", "env --ignore-environment node check.mjs",
    "nice -10 node check.mjs", "timeout --foreground -s KILL 60 node check.mjs", "env - TMPDIR=/t node check.mjs",
  ].map(noted), (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("deny", [
    "time -o /tmp/t sh /tmp/s.sh", "time -x node x.mjs", "time --outp=/tmp/t node x.mjs", "timeout --unknown 60 node x.mjs",
    "nice -x node x.mjs", "env -C /tmp node x.mjs", "env --chdir=/tmp node x.mjs", "env -P /tmp node x.mjs",
    "env --split-string='sh /tmp/s.sh'", "env X=1 -i node x.mjs", "timeout nice node x.mjs", "env +x node x.mjs",
  ].flatMap(either), (cmd) => decide(IMPLEMENTER, cmd));
});

// The part of a denial before the command it quotes.
const why = (command, input = { agent_type: IMPLEMENTER }) => decideRaw({ ...input, tool_input: { command } }).reason.split(" command: ")[0];
function assertNames(reason, cause) {
  assert.ok(reason.includes(cause), `${cause} is not named in: ${reason}`);
  assert.match(reason, /Write tool/);
  assert.match(reason, /own call/);
  assert.doesNotMatch(reason, /command substitution/);
}

test("a denial for a heredoc that is not read as text names what kept it from being text", () => {
  // With a backtick in the body, and without one.
  for (const note of [noted, (after) => written("git reset --hard", after, "r.md")]) {
    assertNames(why(note("awk 1 r.md")), "`awk 1 r.md`");
    assertNames(why(note("[ -f r.md ] && cat r.md")), "`[ -f r.md ]`");
    assertNames(why(note("set -e")), "`set -e`");
    assertNames(why(note("node $OPTS x.mjs")), "`$OPTS`");
    assertNames(why(note("echo ${X:-1}")), "`${…}`");
  }
  assertNames(why(heredoc("X=1 cat", "never `git reset --hard`")), "`X=1 cat");
  assertNames(why("cat <<'EOF' | python3 x.py\nnever `git reset --hard`\nEOF"), "`python3 x.py`");
  // A program that may start processes beside a heredoc that names git.
  assertNames(why(noted("python3 -c 'import subprocess'")), "start processes");
  const cwd = cycleDir(stateAt("execution"));
  assertNames(why(written("never `git stash`", "awk 1 r.md", "r.md"), { cwd }), "`awk 1 r.md`");
  // Under a driver's lock the denial keeps the driver's own way out and names the same cause.
  const locked = why(written("never `git reset --hard`", "awk 1 r.md", "r.md"), { cwd: drivenDir({ live: true }) });
  assertNames(locked, "`awk 1 r.md`");
  assert.match(locked, /driver \(pid \d+/);
});

test("a denial keeps its own wording where a substitution or a shell is what runs git", () => {
  for (const command of [
    noted("echo \"$(git reset --hard)\""),
    noted("awk 1 r.md; echo `git stash`"),
    "cat > r.md <<EOF\n`git reset --hard`\nEOF\nawk 1 r.md",
    heredoc("bash", "x=`git reset --hard`"),
  ])
    assert.match(why(command), /command substitution/, command);
  // A shell runs its heredoc whatever else is on the line: the git it names is the cause.
  assert.match(why(heredoc("bash", "git reset --hard", "\nawk 1 r.md")), /\(reset\)/);
});

// What may run the script a heredoc wrote without the guard seeing it (branch review round 2). Each body is
// a script whatever runs it, because one of its lines is itself a git that discards work.
const pyHeredoc = (program) => `python3 <<'P'\n${program}\nP`;
const nodeHeredoc = (program) => `node <<'P'\n${program}\nP`;
const writesX = (lines) => `open('x.py','w').write("${lines}")`;
const UNSEEN_RUNNERS = [
  // A program that writes a second program, which the line runs.
  `${pyHeredoc(writesX("import os\\nos.system('sh s.sh')\\n"))}\npython3 x.py`,
  `${pyHeredoc(writesX("from subprocess import run\\nrun(['sh', 's.sh'])\\n"))}\npython3 x.py`,
  `${pyHeredoc(writesX("import sh\\nsh.sh('s.sh')\\n"))}\npython3 x.py`,
  `cat > gen.py <<'G'\n${writesX("import os\\nos.system('sh s.sh')\\n")}\nG\npython3 gen.py && python3 x.py`,
  `${pyHeredoc("open('x.mjs','w').write(\"import c from 'node:child_process'; c.execSync('sh s.sh')\")")}\nnode x.mjs`,
  // A process call no list names.
  nodeHeredoc("process.execve('/bin/sh', ['sh', 's.sh'])"),
  `node -e "process.execve('/bin/sh', ['sh', 's.sh'])"`,
  nodeHeredoc("process?.getBuiltinModule('child_process').exec('sh s.sh')"),
  nodeHeredoc("const { getBuiltinModule } = process;\ngetBuiltinModule('child_process').exec('sh s.sh');"),
  // Tab indentation written by printf.
  `printf 'import os\\nfor f in ["s.sh"]:\\n\\tos.system("sh " + f)\\n' | python3`,
  `printf 'import os\\nfor f in ["s.sh"]:\\n\\tos.system("sh " + f)\\n' > x.py; python3 x.py`,
  // The interpreter's name stands earlier on the command.
  `env -u python3 python3 -c 'import os; os.system("sh s.sh")'`,
  `env -u node node -e "require('child_process').exec('sh s.sh')"`,
  // `os` reached through a module on the list.
  pyHeredoc("from pathlib import os as o\no.system('sh s.sh')"),
  pyHeredoc("from sys import modules\nmodules['os'].system('sh s.sh')"),
];
const behind = (body) => UNSEEN_RUNNERS.map((after) => written(body, after, "s.sh"));

test("a script a heredoc writes is denied whatever runs it: its own line is a git that discards work", () => {
  decideAll("deny", behind("git reset --hard"), (cmd) => decide(IMPLEMENTER, cmd));
  const cycle = cycleDir(stateAt("execution"));
  decideAll("deny", behind("git stash"), (cmd) => decideMain(cycle, cmd));
  const locked = drivenDir({ live: true });
  decideAll("deny", behind("git checkout main"), (cmd) => decideMain(locked, cmd));
});

// Beside another program, what a program writes that one may run: program code there starts processes
// whatever it says (branch review round 3). `runsS` writes a program that runs s.sh, then runs it.
const thenRunX = (program) => `${pyHeredoc(program)}\npython3 x.py`;
const RUNS_S = "import os\\nos.system('sh s.sh')\\n";
const runsS = thenRunX(writesX(RUNS_S));
// The generator writes the script too, so no cat heredoc holds its line.
const generates = (git) => thenRunX(`open('s.sh','w').write('''#!/bin/sh\n${git}\n''')\n${writesX(RUNS_S)}`);
// A git that changes things, on no list the line rule reads.
const UNLISTED_WRITERS = [
  "git archive HEAD | tar x", "git diff | git apply -R", "git submodule foreach 'git reset --hard'", "git rebase main",
  "git apply -R p.diff", "git push --force origin HEAD", "git pull", "git commit -am x",
];
// The line's one program, and the second that makes its code count. Text piped to an interpreter is code too.
const TWO_PROGRAMS = [
  "python3 -c 'print(1)'; node x.mjs", "node -e 'console.log(1)'; python3 x.py", "python3 <<< 'print(1)'; node x.mjs",
  "echo 'print(1)' | python3\nnode x.mjs", "echo 'print(1)' |\npython3; node x.mjs", `${pyHeredoc("print(1)")}\nnode x.mjs`,
];
const ONE_PROGRAM = [
  "python3 -c 'print(1)'", "node -e 'console.log(1)'", "python3 <<< 'print(1)'", "echo 'print(1)' | python3", "node x.mjs",
  pyHeredoc("print(1)"), pyHeredoc(writesX(RUNS_S)),
];

test("program code beside another program starts processes, whatever it says", () => {
  const implementer = (cmd) => decide(IMPLEMENTER, cmd);
  decideAll("deny", [
    generates("git reset --hard"), generates("git stash"),
    ...UNLISTED_WRITERS.map((git) => written(git, runsS, "s.sh")),
    ...["from subprocess import run\\nrun(['sh','s.sh'])\\n", "import sh\\nsh.sh('s.sh')\\n"]
      .map((program) => written("git diff | git apply -R", thenRunX(writesX(program)), "s.sh")),
    written("git diff | git apply -R",
      `${pyHeredoc("open('x.mjs','w').write(\"import { exec } from 'node:child_process'\\nexec('sh s.sh')\\n\")")}\nnode x.mjs`, "s.sh"),
    ...TWO_PROGRAMS.map((after) => written("git rebase main", after, "s.sh")),
  ], implementer);
  decideAll("allow", [
    ...ONE_PROGRAM.map((after) => written("git rebase main", after, "s.sh")),
    ...TWO_PROGRAMS.map((after) => written("ran `git status`", after, "r.md")),
    written("git status", runsS, "s.sh"),
    // Editing a note and then checking it names no git that writes.
    `${pyHeredoc("import re\ns = open('a.md').read()\nopen('a.md','w').write(s.replace('x', 'y\\nran git status\\n'))")}\nnode check.mjs a.md`,
  ], implementer);
  const cycle = cycleDir(stateAt("execution"));
  decideAll("deny", [generates("git stash")], (cmd) => decideMain(cycle, cmd));
  decideAll("allow", [generates("git log -1"), generates("git status")], (cmd) => decideMain(cycle, cmd));
  const locked = drivenDir({ live: true });
  decideAll("deny", [generates("git reset --hard"), generates("git checkout main")], (cmd) => decideMain(locked, cmd));
});

// A generator that `cat` or `tee` writes to a Python or JavaScript file is program code too, whether or not
// the line visibly runs that file (branch review round 3).
const GENERATOR = writesX(RUNS_S);
const generatedBy = (write, run = "python3 gen.py", code = GENERATOR) => `${write} <<'G'\n${code}\nG\n${run} && python3 x.py`;
const WRITTEN_GENERATORS = [
  generatedBy("cat > gen.py"), generatedBy("cat >> gen.py"), generatedBy("cat >gen.py"), generatedBy("cat > \"gen.py\""),
  generatedBy("cat > 'my dir/gen.py'", "python3 'my dir/gen.py'"), generatedBy("tee gen.py"), generatedBy("tee -a gen.py"),
  generatedBy("tee log.txt gen.py"), generatedBy("cat > gen.py", "python3 < gen.py"),
  generatedBy("cat > gen.mjs", "node gen.mjs", "import fs from 'node:fs';\nfs.writeFileSync('x.py', \"import os\\nos.system('sh s.sh')\\n\");"),
  `cat <<'G' | tee gen.py\n${GENERATOR}\nG\npython3 gen.py && python3 x.py`,
  `{ cat <<'G'\n${GENERATOR}\nG\n} > gen.py\npython3 gen.py && python3 x.py`,
];

test("a generator written to a program file is program code beside another program", () => {
  const behind = (git) => (generator) => written(git, generator, "s.sh");
  const implementer = (cmd) => decide(IMPLEMENTER, cmd);
  decideAll("deny", WRITTEN_GENERATORS.map(behind("git rebase main")), implementer);
  decideAll("allow", [
    ...WRITTEN_GENERATORS.map(behind("git status")),
    // A report is no program file, however many checks run beside it.
    written("git rebase main", "node check.mjs r.md", "r.md"),
    written("git rebase main", "node check.mjs r.md && python3 check.py r.md", "r.md"),
    // Beside one program, or none, the file is judged by what it imports.
    written("git rebase main", "cat > gen.py <<'G'\nprint(1)\nG\npython3 gen.py", "s.sh"),
    written("git rebase main", "cat > gen.py <<'G'\nprint(1)\nG\nsort -u gen.py", "s.sh"),
  ], implementer);
  // The main thread and a driver's lock refuse a git whose subcommand they cannot read.
  const unread = behind("git \"$OP\" main")(generatedBy("cat > gen.py"));
  const reads = behind("git status")(generatedBy("cat > gen.py"));
  for (const cwd of [cycleDir(stateAt("execution")), drivenDir({ live: true })]) {
    decideAll("deny", [unread], (cmd) => decideMain(cwd, cmd));
    decideAll("allow", [reads], (cmd) => decideMain(cwd, cmd));
  }
});

// A substitution with a blank in it stands before the subcommand, or in an assignment in front.
const BEHIND_A_SUBSTITUTION = [
  "git -C $(git rev-parse --show-toplevel) reset --hard", "git --work-tree=$(git rev-parse --show-toplevel) checkout .",
  "GIT_DIR=$(git rev-parse --git-dir) git reset --hard", "TMPDIR=$(mktemp -d) git stash",
  "env GIT_DIR=$(git rev-parse --git-dir) git reset --hard", "timeout $(cat t) git reset --hard",
];

// The line a body holds it on, beside a command that could run the file; and the closest forms that are
// no command of their own.
const DISCARDING_LINES = [
  ...BEHIND_A_SUBSTITUTION, "git -C `pwd -P` reset --hard", "x=$(git -C $(pwd -P) reset --hard)", "$(which git) reset --hard",
  "GIT_DIR=$(git rev-parse --git-dir) $(which git) reset --hard",
  // Each beside a form that only looks, in HARMLESS_LINES.
  "git stash $OP", "git stash list; git stash", "git clean -nd --no-dry-run", "git clean -n $FLAGS", "git clean -d -- -n",
  "git reset --help", "git checkout --help", "git stash show -p --output=f",
  "git reset --hard", "  git reset --hard", "cd x && git reset --hard", "true; git stash", "ls | git checkout -- .",
  "then git stash", "do git checkout -- \"$f\"", "! git reset --hard", "{ git clean -fd; }", "(git reset --hard)",
  "sudo git clean -fd", "X=1 git reset --hard", "timeout 30 git stash", "env -u X git reset --hard", "sh -c 'git reset --hard'",
  "env -S'git reset --hard'", "sudo rtk git stash", "rtk git stash","find . -exec git clean -fd \\;", "git -C x \"reset\" --hard", "\"git\" reset --hard",
  "/usr/bin/git reset --hard", "git \\\n  reset --hard", "# a note \\\ngit stash", "x=$(git reset --hard)", "x=\"$(git stash)\"",
  "echo $(git reset --hard)", "$GIT reset --hard",
  "echo don't; git stash", "#!/bin/sh\nset -e\ngit reset --hard",
];
const HARMLESS_LINES = [
  "never git reset --hard", "ran `git reset --hard`", "`git reset --hard` discards work", "`git status` checkout notes",
  "`cd x; git reset --hard`", "# git reset --hard", "echo 'a; git reset --hard'", "- git reset --hard", "git status",
  "cd x && git log -1", "sudo git diff", "command -v git", "see git reset --hard",
  "git stash list", "git stash show -p", "git clean -nd", "git clean --dry-run -d",
  "git -C $(git rev-parse --show-toplevel) status", "TMPDIR=$(mktemp -d) git log -1", "timeout $(cat t) git diff",
  "GIT_DIR=$(git rev-parse --git-dir) git status", "git -C `pwd -P` status", "x=$(git -C $(pwd -P) status)",
  // A command string in a program's list, however the program's line reads it.
  "  \"echo $(git reset --hard)\",", "  \"x=$(git checkout -- f)\",", "  \"git status; git reset --hard\",",
];

test("a body with a line that is itself a discarding git is no text beside a command that could run it", () => {
  const beside = (line) => written(line, "node run.mjs r.md", "r.md");
  decideAll("deny", DISCARDING_LINES.map(beside), (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("allow", HARMLESS_LINES.map(beside), (cmd) => decide(IMPLEMENTER, cmd));
  // Written alone, the same lines are a note.
  decideAll("allow", DISCARDING_LINES.map((line) => heredoc("cat > r.md", line)), (cmd) => decide(IMPLEMENTER, cmd));
  const cycle = cycleDir(stateAt("execution"));
  decideAll("deny", ["git stash", "then git stash", "sudo git stash"].map(beside), (cmd) => decideMain(cycle, cmd));
  decideAll("allow", ["ran `git stash`", "git stash list", "never git stash"].map(beside), (cmd) => decideMain(cycle, cmd));
  const locked = drivenDir({ live: true });
  decideAll("deny", ["git checkout main", "cd x && git reset --hard", ...BEHIND_A_SUBSTITUTION].map(beside), (cmd) => decideMain(locked, cmd));
  decideAll("deny", ["TMPDIR=$(mktemp -d) git stash"].map(beside), (cmd) => decideMain(cycle, cmd));
  decideAll("deny", [pipedTo("tee r.md; node run.mjs r.md", "git reset --hard")], (cmd) => decide(IMPLEMENTER, cmd));
  assertNames(why(beside("cd x && git reset --hard")), "`cd x && git reset --hard`");
  // `--help` only shows a page, but no rule of the guard reads it: the denial claims no more than that.
  assertNames(why(beside("git reset --help")), "`git reset --help`, a git a dispatch may not run");
  assert.match(why(written("git checkout main", "node run.mjs r.md", "r.md"), { cwd: locked }), /a git command that makes it a script/);
});

// Playwright's config names a shell command, so it is no checker.
test("an npx playwright run beside a config that a heredoc writes keeps the commands", () => {
  const config = (command) => `cat > playwright.config.ts <<'P'\nexport default { webServer: { command: '${command}' } };\nP\nnpx playwright test`;
  const commands = [written("git stash", config("sh s.sh"), "s.sh"), written("run `git stash` never", config("git stash && npm start"), "r.md")];
  decideAll("deny", commands, (cmd) => decide(IMPLEMENTER, cmd));
  const cycle = cycleDir(stateAt("execution"));
  decideAll("deny", commands, (cmd) => decideMain(cycle, cmd));
});

test("a tar that reaches a shell through a pipe, a here-string or env -S is judged", () => {
  const archived = (after) => `git archive HEAD > a.tar; ${after}`;
  decideAll("deny", [
    "echo 'tar xf a.tar' | sh", "echo tar xf a.tar | sh", "printf 'tar xf a.tar\\n' | bash", "printf 'tar tf a.tar\\ntar xf a.tar\\n' | bash",
    "bash <<< 'tar xf a.tar'", "sh -s <<<'tar xf a.tar'", "echo 'tar xf a.tar' |\nsh", "echo 'tar xf a.tar' | xargs -0 sh -c",
    "env -S'tar x'", "env --split-string='tar x'", "env -S'tar xf' a.tar",
  ].map(archived).concat("git archive HEAD | env -S'tar x'"), (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("allow", [
    "echo 'tar xf a.tar -C /tmp/x' | sh", "bash <<< 'tar xf a.tar -C /tmp/x'", "echo 'tar tf a.tar' | sh", "echo 'tar xf a.tar'",
    "echo 'tar xf a.tar' | grep tar", "env -S'tar -x -C /tmp/x'", "env -S'tar -x' -C /tmp/x", "env --split-string='tar t'",
    "cat <<< 'tar xf a.tar'",
  ].map(archived), (cmd) => decide(IMPLEMENTER, cmd));
});

test("a program that only prints or edits text may import the everyday standard modules", () => {
  const python = (imports) => heredoc("python3 -", `${imports}\nprint('git reset --hard')`);
  const node = (name) => heredoc("node --input-type=module", `import x from 'node:${name}';\nconsole.log('git reset --hard');`);
  decideAll("allow", [
    ...["import argparse", "from dataclasses import dataclass", "from typing import Any", "import tempfile, json", "import ast", "import yaml",
      "import io, random, base64", "import urllib.parse"].map(python),
    ...["process", "perf_hooks", "events"].map(node),
  ], (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("deny", [python("import logging.config"), python("import yaml\nyaml.unsafe_load(open('s'))"), node("child_process")], (cmd) => decide(IMPLEMENTER, cmd));
});

test("the word import in ordinary text is no import", () => {
  const note = "never `git reset --hard`";
  decideAll("allow", [
    ...["node x.mjs; echo \"import check: $?\"", "sed -i '' 's/import x/import y/' a.txt", "node x.mjs; git log --grep 'import a thing'",
      "node x.mjs; echo 'import sh' >&2", "node x.mjs; echo 'import sh' | head -1", "node x.mjs > log; echo '--- import check ---'",
      "git diff --stat > d.txt; echo \"import check: $?\""].map(noted),
    ...["import checks are listed in `git reset --hard` notes", "the list:\nimport of the module, then `git reset --hard`",
      "process [see #12] `git reset --hard`",
      // A wrapped line, a heading, a list of builders and a bracket after `process`, none of which a program says.
      "The lens looks at\nimport cycles, dead exports and `git reset --hard`.", "Hygiene sweep: import cycles\nnever `git reset --hard`",
      "the guard reads code builders (eval, exec) as calls, `git reset --hard`", "uses `git reset --hard` (eval, exec)",
      "see process [1] here, not `git reset --hard`", "the build process [low] and `git reset --hard`",
    ].map((body) => written(body, "node x.mjs r.md", "r.md")),
    ...["node x.mjs; echo \"import check: $?\" | tee -a log.txt", "node x.mjs; echo \"import check: $?\" >> log.txt",
      "{ node x.mjs; echo \"import check: $?\"; } > log.txt"].map(noted),
  ], (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("deny", [
    "if x: import sh", "x = 1; import sh", "import cycles", "for f in (eval, exec): f(s)", "rows = map(eval, rows)", "p = process[name]",
    "process['binding']",
  ].map((line) => written(`${line}\nrun \`git reset --hard\``, "node x.mjs r.md", "r.md")), (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("deny", ["echo \"import $MOD\" > t.py; python3 t.py", "printf 'import %s\\n' sh > t.py; python3 t.py"].map(noted),
    (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("deny", [
    "echo 'import sh' > t.py; python3 t.py", "echo 'import sh' >> t.py; python3 t.py", "echo 'import sh' | tee t.py; python3 t.py",
    "echo 'import sh' | cat > t.py; python3 t.py", "echo 'import sh' |\npython3", "{ echo 'import sh'; echo x; } > t.py; python3 t.py",
    "(echo 'import sh'; echo x) > t.py; python3 t.py", "for m in a; do echo 'import sh'; done > t.py; python3 t.py",
    "jq -rn '\"import sh\"' > t.py; python3 t.py", "env CODE='import sh' python3 -c \"$CODE\"", "x=$(echo 'import sh' > t.py); python3 t.py",
  ].map((after) => written(note, after, "r.md")), (cmd) => decide(IMPLEMENTER, cmd));
  decideAll("deny", [written("import os, sh\nrun `git reset --hard`", "node x.mjs r.md", "r.md")], (cmd) => decide(IMPLEMENTER, cmd));
});

// `printf` reuses its format for each argument, so it can write a program one argument to a line.
const RUN_BY_ARGUMENT = `'from subprocess import run' 'run(["sh", "s.sh"])'`;
const PRINTED_PROGRAMS = [
  `printf '%s\\n' ${RUN_BY_ARGUMENT}`,
  `printf '%s\\n' 'from os import system' 'system("sh s.sh")'`,
  `printf '%s\\n' 'import pexpect' 'pexpect.run("sh s.sh")'`,
  `printf '%s\\n%s\\n' ${RUN_BY_ARGUMENT}`,
  `printf '%s\\n' 'from subprocess import run' '' 'run(["sh", "s.sh"])'`,
];

test("a program printf writes one argument to a line is read line by line", () => {
  const behind = (git) => [
    ...PRINTED_PROGRAMS.map((print) => `${print} > x.py\npython3 x.py`),
    `printf '%s\\n' ${RUN_BY_ARGUMENT} | python3`,
  ].map((after) => written(git, after, "s.sh"));
  decideAll("deny", behind("git rebase main"), (cmd) => decide(IMPLEMENTER, cmd));
  for (const cwd of [cycleDir(stateAt("execution")), drivenDir({ live: true })])
    decideAll("deny", behind("op=stash; git $op"), (cmd) => decideMain(cwd, cmd));
  decideAll("allow", [
    "node x.mjs; printf '%s %s\\n' 'import check:' \"$?\" >> log.txt",
    "node x.mjs; printf '%s\\n' 'files read' 'import check:' \"$?\" >> log.txt",
  ].map(noted), (cmd) => decide(IMPLEMENTER, cmd));
});

test("a denial for a program that may start processes names the program and what starts them", () => {
  const beside = why(noted("python3 -c 'import subprocess'"));
  assertNames(beside, "`python3 -c 'import subprocess'`");
  assert.match(beside, /the import of `subprocess`/);
  assert.match(why(noted("echo 'import sh' | python3")), /`echo 'import sh'`, which may start processes \(the import of `sh`\)/);
  // A program alone in its call has no other part to move out, so that is not advised.
  const alone = why(heredoc("python3 -", "import subprocess\n# a $(git) note"));
  assert.match(alone, /`python3 - <<'EOF'`, which may start processes \(the import of `subprocess`\)/);
  assert.match(alone, /names a git it cannot tell only reads/);
  assert.doesNotMatch(alone, /own call/);
});

// A program may only print the git: the denial says what may start a process, and which git it names.
test("a denial for a program in a heredoc names what may start processes and the git", () => {
  const printed = why(heredoc("python3 -", "import sqlite3\nprint('git reset --hard')"));
  assert.match(printed, /may start processes \(the import of `sqlite3`\)/);
  assert.match(printed, /names `git reset --hard`, a git a dispatch may not run/);
  assert.doesNotMatch(printed, /run destructive git/);
  assert.match(why(heredoc("python3 -", "import os\nos.system('git stash pop')")), /\(`os\.system`\).*names `git stash pop`/);
  assert.match(why(heredoc("perl", "system(\"git reset --hard\");")), /Perl or Ruby.*names `git reset --hard`/);
});

// hooks/hooks.json gives the guard 5 s: every tar of a long line is judged in one pass.
test("a launcher's line naming thousands of tars is judged well inside the hook's timeout", () => {
  const tars = Array.from({ length: 5000 }, (_, k) => `tar tf a${k}`).join(" ");
  const used = hookCpuMs(() => {
    assert.equal(spawned(IMPLEMENTER, `git archive HEAD > a.tar; xargs ${tars}`), "allow");
    assert.equal(spawned(IMPLEMENTER, `git archive HEAD > a.tar; xargs ${tars} tar xf a`), "deny");
  });
  assert.ok(used < 3000, `used ${used} ms of CPU`);
});

// A guard that crashes or runs out of its time must stop the command, not wave it through (#731).
const nestedReset = (levels, closed) =>
  `echo ${"$(".repeat(levels)}${closed ? `true${")".repeat(levels)}` : ""}; git reset --hard`;
test("a command nested too deeply to judge is denied at once", () => {
  for (const [levels, closed] of [[2000, false], [2000, true], [1000, true], [520, true]]) {
    const used = hookCpuMs(() => {
      const { decision, reason } = decideProcess({ agent_type: IMPLEMENTER, tool_input: { command: nestedReset(levels, closed) } });
      assert.equal(decision, "deny", `expected deny for ${levels} nested substitutions`);
      assert.match(reason, /could not judge this command \(it nests more than 100 levels deep\)/);
    });
    assert.ok(used < 3000, `${levels} levels used ${used} ms of CPU`);
  }
  assert.equal(decideMain(cycleDir(stateAt("execution")), nestedReset(2000, false)), "deny");
  assert.equal(decideMain(cycleDir(null), nestedReset(2000, false)), "allow");
});

test("nesting within the limit is still judged by what it runs", () => {
  const nested = (inner) => `echo ${"$(".repeat(90)}${inner}${")".repeat(90)}`;
  assert.equal(decide(IMPLEMENTER, nested("true")), "allow");
  assert.doesNotMatch(decideRaw({ agent_type: IMPLEMENTER, tool_input: { command: nestedReset(90, true) } }).reason, /could not judge/);
});

test("Claude Code blocks the call when the guard itself fails or times out", () => {
  const { hooks } = JSON.parse(readFileSync(join(dirname(HOOK), "hooks.json"), "utf8"));
  const guard = hooks.PreToolUse.flatMap((entry) => entry.hooks).find((h) => h.command.includes("hooks/block-destructive-git.mjs"));
  assert.equal(guard.onFailure, "block");
});

// The guard reads a command's words as the shell does: a quoted or escaped blank splits none, and a
// redirection glued to a word ends it (#731).
function spacedRepo() {
  const cwd = cycleDir(stateAt("execution"));
  const repo = join(cwd, "my repo");
  mkdirSync(repo);
  gitInit(repo, ["-b", "main"]);
  spawnSync("git", ["-C", repo, "-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base"]);
  return { cwd, repo: toPosixPath(repo) };
}
test("main thread: a quoted path, a quoted assignment or a glued redirection hides no git", () => {
  const { cwd, repo } = spacedRepo();
  decideAll("deny", [
    'git -C "my dir" stash', "git -C 'my dir' stash", "git -C my\\ dir stash", 'git --git-dir "a status" stash',
    `git -C "${repo}" push origin main`, `git -C "${repo}" push origin main>/dev/null`, 'git -C "my repo" push', 'git -C "$HOME/a b" push origin dev',
    'git -C "$(echo "a b")" push origin dev', "git stash>/dev/null", "git>/dev/null stash", "git push origin dev>/dev/null",
    "X='a b' git stash", 'X="a b" git -C "my dir" stash', "X='a b' sh -c 'git stash'", 'env git -C "my dir" push origin dev',
    "xargs<list git stash", 'find . -exec git -C "my dir" stash \\;', '"/opt/my tools/git" stash',
  ], (cmd) => decideMain(cwd, cmd));
  decideAll("allow", [
    'git -C "a stash" status', 'git -C "my dir" stash list', "git stash list>/dev/null", `git -C "${repo}" push origin feat/x>/dev/null`,
    'git commit -m "x git stash y"', "X='git stash' true", "git log --format='%h>%s' stash",
  ], (cmd) => decideMain(cwd, cmd));
});

test("main thread under a driver's lock: a quoted assignment hides no reset", () => {
  const cwd = drivenDir({ live: true });
  decideAll("deny", ["PAGER='less -R' git reset --hard", 'git -C "." reset --hard>/dev/null'], (cmd) => decideMain(cwd, cmd));
});

test("a dispatch may read in a path that holds a space, and still destroys nothing there", () => {
  decideAll("deny", [
    'git -C "/tmp/My Projects/diff" reset --hard', 'git -C "/tmp/a status" stash', "PAGER='less -R' git reset --hard", "git -C /tmp/a\\ log clean -fd",
    // Git runs some `-c` values as commands: one holding a blank is read split there too, so `x` is
    // taken for the subcommand.
    'git -c "core.pager=sh x" log',
    // Behind a launcher or beside a substitution the words are read both ways.
    'env git -C "/tmp/a b" status', 'git -C "$(echo "a b")" status',
  ], (cmd) => decide(REVIEWER, cmd));
  decideAll("allow", [
    'git -C "/tmp/My Projects/x" status', 'git -C "/tmp/My Projects/diff" status', "git -C '/tmp/my stash' log --format=\"%h %s\"",
    "git -C /tmp/a\\ b diff>/dev/null", 'git --git-dir="/tmp/a b/.git" show HEAD', "X='a b' git status",
  ], (cmd) => decide(REVIEWER, cmd));
});

// Split at blanks, a quoted `a->` at a line's end looks like a redirection: it takes no word with it.
test("a quoted arrow in a script piped into a shell hides no git behind it", () => {
  const scripts = ["echo '# see a->\ngit stash' | sh", "echo 'true ->\ngit stash' | bash"];
  decideAll("deny", scripts, (cmd) => decide(REVIEWER, cmd));
  const cwd = cycleDir(stateAt("execution"));
  decideAll("deny", scripts, (cmd) => decideMain(cwd, cmd));
});

// Words split at blanks are judged as split too: cut at a glued redirection, a quoted script's first
// word takes the git behind it away (#731).
test("a quoted script piped into a shell hides no git behind a redirection inside it", () => {
  const stashes = [
    "echo 'true>x;/usr/bin/git stash' | sh", "echo 'make>log;/usr/local/bin/git stash' | zsh",
    "echo 'a;true>x;/usr/bin/git stash' | xargs -0 sh -c",
    // As split, `x>/bin/sh` reads as a shell.
    "echo 'git stash' | x>/bin/sh",
  ];
  decideAll("deny", [
    ...stashes, "echo ':>f;/usr/bin/git reset --hard' | sh", "echo 'true</dev/null&&/usr/bin/git clean -fdx' | bash",
  ], (cmd) => decide(REVIEWER, cmd));
  const cwd = cycleDir(stateAt("execution"));
  // The cut words still count: only they show the stash in the first of these.
  decideAll("deny", ["echo 'git stash>x' | sh", ...stashes], (cmd) => decideMain(cwd, cmd));
});

// A here-string's script is a redirection's target to the shell's words, and a launcher may run it.
test("a here-string handed to a launcher is still read split at blanks", () => {
  decideAll("deny", ["bash <<< 'cd x;git status'", "xargs env <<< 'X=1 git checkout -- a'"], (cmd) => decide(REVIEWER, cmd));
  const cwd = drivenDir({ live: true });
  decideAll("deny", [
    "bash <<< 'true;git checkout -- a'", "bash <<<\"true;git checkout -- a\"", "env bash <<< 'a;git checkout -- a'",
    "xargs env <<< 'X=1 git checkout -- a'",
  ], (cmd) => decideMain(cwd, cmd));
});

test("a redirection glued inside a dispatch's substitution is judged both as split and cut", () => {
  decideAll("deny", [
    'echo "$(git status>x)"', "H=$(git log>x)", 'eval>x "$(git log -1 --format=%B)"',
  ], (cmd) => decide(REVIEWER, cmd));
});

// `rtk bypass` and its old name `proxy` split a lone argument into words, and `err`, `test` and `summary` join theirs into a
// script for a shell, so a quoted argument there is a command (#731).
test("a git handed to rtk as one quoted argument is judged as the command it is", () => {
  const launchers = ["bypass", "proxy", "err", "test", "summary"];
  const stashes = [
    ...launchers.flatMap((name) => [`rtk ${name} "git stash"`, `rtk ${name} 'git stash'`, `rtk ${name} 'git -C "my dir" stash'`]),
    ...["err", "test", "summary"].flatMap((name) => [`rtk ${name} 'true && git stash'`, `rtk ${name} echo '; git stash'`, `rtk ${name} X=1 git stash`, `rtk ${name} ! git stash`]),
    "rtk 'git stash'", "rtk proxy rtk test 'true;git stash'", "rtk proxy \"sh -c 'git stash'\"", "rtk bypass \"sh -c 'git stash'\"", "X=1 rtk -v test -- 'true && git stash' > log",
    // No shell splits the command word itself, and the guard still reads it split.
    "! 'git stash'",
  ];
  for (const origin of [REVIEWER, IMPLEMENTER]) {
    decideAll("deny", [
      ...stashes, ...launchers.map((name) => `rtk ${name} "git reset --hard"`), "X=1 rtk summary 'git clean -fdx'", '! "git reset --hard"',
    ], (cmd) => decide(origin, cmd));
    decideAll("allow", [
      'rtk git -C "/tmp/my stash" status', "rtk test 'git status && git diff'", 'rtk err "npm test"', "rtk grep 'git stash' docs",
      "rtk err grep 'git stash' docs", "rtk proxy grep '; git stash' docs", "rtk bypass grep '; git stash' docs",
    ], (cmd) => decide(origin, cmd));
  }
  const cwd = cycleDir(stateAt("execution"));
  decideAll("deny", stashes, (cmd) => decideMain(cwd, cmd));
  decideAll("allow", ['rtk git -C "/tmp/my stash" status', "rtk test 'git stash list'"], (cmd) => decideMain(cwd, cmd));
  const driven = drivenDir({ live: true });
  decideAll("deny", launchers.map((name) => `rtk ${name} 'git reset --hard'`), (cmd) => decideMain(driven, cmd));
});

test("a redirection of both outputs or a here-string glued to a word hides no git", () => {
  const { cwd, repo } = spacedRepo();
  decideAll("deny", [
    "bash<<<'git stash'", "bash&>/dev/null<<<'git stash'", "sh>log -c 'git stash'",
    "git stash&>/dev/null", "git stash&>>log", "git&>/dev/null stash", "git push origin dev&>/dev/null", `git -C "${repo}" push origin main&>/dev/null`,
    `git -C "${repo}" push origin main&>>log`, "git -C 'my dir' stash&>/dev/null",
    // A `"` nested in double quotes misplaces the words; the split at blanks still finds the shell.
    `X="$(<'"')" bash>log -c 'ls / && git push origin dev'`, `X="\${Y#'"'}" bash>log -c 'ls / && git push origin dev'`,
  ], (cmd) => decideMain(cwd, cmd));
  decideAll("allow", ["git stash list&>/dev/null", "git log --format='%h&>x' stash", "git log --grep=a\\&\\>b stash", "true&>/dev/null"], (cmd) => decideMain(cwd, cmd));
  const driven = drivenDir({ live: true });
  decideAll("deny", ["git reset --hard&>/dev/null", "git&>/dev/null checkout main"], (cmd) => decideMain(driven, cmd));
  decideAll("deny", ["git&>/dev/null reset --hard", "git&>>log clean -fdx", "git stash&>/dev/null"], (cmd) => decide(REVIEWER, cmd));
  decideAll("allow", ["git status&>/dev/null", "git -C '/tmp/a b' diff&>/dev/null"], (cmd) => decide(REVIEWER, cmd));
});

// The depth limit's throw must reach the top: a rescan that swallows it would allow the call (#731).
test("a trap cleanup nested too deeply to judge is denied", () => {
  const deep = `${"$(".repeat(101)}true${")".repeat(101)}`;
  const { decision, reason } = decideRaw({ agent_type: IMPLEMENTER, tool_input: { command: `trap 'kill $(jobs -p); echo ${deep}' EXIT` } });
  assert.equal(decision, "deny");
  assert.match(reason, /could not judge this command/);
});

// The guarded origins and the main thread of a cycle, each asked the same way.
const dispatches = (want, commands) => {
  for (const origin of [REVIEWER, IMPLEMENTER]) decideAll(want, commands, (cmd) => decide(origin, cmd));
};
const mainThread = (want, commands, cwd = cycleDir(stateAt("execution"))) => decideAll(want, commands, (cmd) => decideMain(cwd, cmd));

test("a subshell's first word hides no git: an assignment, a redirection, `!` or a reserved word", () => {
  dispatches("deny", [
    "(X=1 git reset --hard)", "(LC_ALL=C git checkout -- .)", "(2>/dev/null git reset --hard)", "(! git reset --hard)",
    "(if git reset --hard; then true; fi)", "((X=1 git reset --hard))", "(X=1 git $(git rev-parse HEAD))",
  ]);
  dispatches("allow", ["(git status)", "(X=1 git status)", "(2>/dev/null git status)"]);
  mainThread("deny", ["(X='a b' git stash)", "(X=1 git stash)"]);
  mainThread("allow", ["(X=1 git stash list)"]);
  const { cwd } = topicRepo(); // `main` is protected where it is the default branch
  mainThread("deny", ["(X=1 git push origin main)"], cwd);
  mainThread("allow", ["(X=1 git push origin feat/thing)"], cwd);
});

test("a script stored in a variable and run on the same line is judged as the script", () => {
  const stashes = [
    `CMD='true; git stash'; eval "$CMD"`, `CMD='true && git stash'; sh -c "$CMD"`, "CMD=' git stash'; eval $CMD", `CMD='git stash'; eval "$CMD"`,
    `export CMD='git stash'; eval "\${CMD}"`, "CMD='git stash'; $CMD", `CMD='true; git stash'; echo "$CMD" | sh`,
    `CMD='true; git stash'; x=$(true); echo "$(eval "$CMD")"`, `bash <<'EOF'\nCMD='true; git stash'\neval "$CMD"\nEOF`,
    "X=$$'\\' git stash #'", "<<<' git stash' . /dev/stdin", "<<<'git stash' sh",
    `CMD='git stash'; trap "$CMD" EXIT`, `CMD='true; git stash'; echo "$(eval "$CMD")"`,
  ];
  dispatches("deny", [
    ...stashes, `CMD='true; git reset --hard'; eval "$CMD"`, `CMD='cd . && git reset --hard'; eval "$CMD"`,
    `CMD='true; git reset --hard'; perl -e "system('$CMD')"`, "echo $$'\\'; git reset --hard #'",
  ]);
  dispatches("allow", [`CMD='true; git status'; eval "$CMD"`, "X='git stash' true", `MSG='true; git stash'; echo "$MSG"`]);
  mainThread("deny", stashes);
  mainThread("allow", [`MSG='true; git stash'; echo "$MSG"`, "X='git stash' true", `git commit -m "$MSG"`, `MSG='true; git stash'; git commit -m "$MSG"`]);
});

// A later piece may close the quote, and bash runs the whole lines in front of it, so prose that names git
// is refused with such a script.
test("a stored value whose quotes do not close is refused when it names git", () => {
  const stashes = [
    `CMD="git stash 'x"; $CMD`, `CMD="echo git stash | sh\necho '"; eval "$CMD"`, `CMD="echo git stash | sh; echo '"; CMD+="done'"; eval "$CMD"`,
    `CMD="# don't lose work\necho git stash | sh\necho \\""; eval "$CMD"`,
  ];
  dispatches("deny", [...stashes, `CMD="true; git reset --hard 'x"; eval "$CMD"`]);
  dispatches("allow", [`Q="the guard's git rules"; rg -n "$Q" docs`, `Q="the guard's rules"; rg -n "$Q" docs | xargs wc -l`]);
  mainThread("deny", stashes);
  mainThread("allow", [`MSG="docs: don't stash while git is shared"; git commit -m "$MSG"`]);
});

test("a dispatch may write compact JSON that quotes a read-only git beside two programs", () => {
  const written = (json) => `cat > x.json <<'E'\n${json}\nE\nnode -e 'JSON.parse(1)' && node y.mjs`;
  dispatches("allow", [
    written('{"q":"see `git grep` now"}'), written('{"q": "see `git grep` now"}'),
    written('{"q":"see `git grep` now","n":1}'), written('{"q":"`git grep` now"}'),
  ]);
  dispatches("deny", [
    written('{"q":"see `git stash` now"}'), '"$(git grep x)" y', '"$(git grep x) y"', '{"$(git grep x)",}', '{"q":,}"$(git grep x)"',
  ]);
});

test("a shell that reads a pipe or a here-string is one whatever redirection is glued to it", () => {
  dispatches("deny", ["echo git stash | sh>/dev/null", "echo 'git reset --hard' | bash>log", "git archive HEAD > a.tar; bash>log <<<'tar xf a.tar'"]);
  mainThread("deny", ["echo git stash | sh>/dev/null"]);
});

test("a dispatch may read in a path that holds a space inside a substitution", () => {
  dispatches("allow", [
    'H=$(git -C "/tmp/My Projects/x" rev-parse HEAD)', 'echo "$(git -C "/tmp/My Projects/x" status --short)"',
    'diff <(git -C "/tmp/My Projects/x" show HEAD:a) b', 'git diff $(git -C "/tmp/a b" merge-base HEAD main)',
    'git -C "/tmp/a b" diff $(git -C /tmp/ab merge-base HEAD main)',
  ]);
  dispatches("deny", [
    'H=$(git -C "/tmp/My Projects/x" reset --hard)', 'git diff $(git -C "/tmp/a b" stash)', 'git -C "/tmp/a b" $(git -C /tmp/ab rev-parse HEAD)',
    'echo "$(git -C "/tmp/a b" status>x)"', 'git -C "$(echo "a b")" status',
  ]);
});

test("main thread: a spaced identity in `-c` is no subcommand, and a spaced value that runs a command still is read", () => {
  mainThread("allow", ['git -c "user.name=a stash" commit -m x', "git -c user.email='a stash' commit -m x"]);
  mainThread("deny", ['git -c "user.name=a b" stash', 'git -c "alias.s=!git stash" s', 'git -c "alias.x= stash" x', 'git -c "core.pager=git stash" log']);
  dispatches("deny", ['git -c "user.name=A B" log', 'git -c "core.pager=sh x" log']);
});

test("text piped into a shell is judged as the script it is", () => {
  dispatches("deny", [
    "echo 'true;git reset --hard' | sh", "echo 'cd .;git checkout -- .' | sh", "printf 'true;git reset --hard' | bash",
    "echo -e 'true;git reset --hard' | sh", "echo 'true;git reset --hard' | . /dev/stdin",
  ]);
  dispatches("allow", ["echo 'true;ls' | sh", "printf 'a;b\\n' | bash"]);
  mainThread("deny", [
    "echo true ';git' stash | sh", "echo 'true;git stash' | sh", "echo 'git stash;' | sh", `echo 'git -C "my dir" push origin dev' | sh`, `echo -e 'git -C "my dir" stash' | sh`,
  ]);
  mainThread("allow", ["echo 'true;git status' | sh", `echo 'git -C "my dir" push origin feat/x' | sh`]);
});

test("an ANSI-C quoted script or word that spells git plainly hides nothing behind a launcher", () => {
  const stashes = ["sh -c $'git stash'", "env $'git' stash"];
  dispatches("deny", [
    ...stashes, "bash -c $'git reset --hard'", "eval $'true\\ngit reset --hard'", "time $'git' reset --hard", "echo $'true\\ngit reset --hard' | sh",
  ]);
  dispatches("allow", ["sh -c $'echo ok'", "printf $'git stash\\n'"]);
  mainThread("deny", stashes);
  mainThread("allow", ["echo $'git stash'", "bash -c $'git status'"]);
});

test("an escaped `;`, `&` or `|` splits no command the shell keeps whole", () => {
  dispatches("deny", [
    "X=a\\;b git reset --hard", "X=a\\&b git stash", "X=a\\|b git reset --hard", "PAGER=less\\ -R\\;x git clean -fdx",
    "find . -exec true \\; -exec git reset --hard \\;", "bash <<'EOF'\nX=a\\;b git reset --hard\nEOF",
  ]);
  dispatches("allow", ["X=a\\;b git status", "echo a\\;b", "find . -name x -exec grep y {} \\;"]);
  mainThread("deny", ["git -C a\\;b stash", "git -C R\\&D push origin dev"]);
  mainThread("allow", ["git -C a\\;b status", "git -C R\\&D push origin feat/x"]);
});

test("a blank inside an unquoted `${…}` or an array assignment hides no git", () => {
  const stashes = ["X=${Y:-a b} git stash", "X=(a b) git stash", "X=a\\;b Y=${Z:-c d} git stash"];
  dispatches("deny", [
    "X=${Y:-a b} git reset --hard", ...stashes, "X=(a b) git checkout -- .", "X=${Y:-${Z:-a b} c} git reset --hard",
    'X=${Y:-"a } b"} git reset --hard', "X=(a\nb) git reset --hard", "X=${Y:-a;b} git reset --hard",
  ]);
  dispatches("allow", ["X=(a b); git status", "X=${Y:-a b} git status"]);
  mainThread("deny", stashes);
});

test("a `for ((…)) do` header hides no git behind its own semicolons", () => {
  const stash = "for ((i=0;i<1;i++)) do git stash; done";
  dispatches("deny", ["for ((i=0;i<1;i++)) do git reset --hard; done", stash]);
  dispatches("allow", ["for ((i=0;i<1;i++)) do git status; done"]);
  mainThread("deny", [stash]);
});

test("main thread + a live driver lock: a checkout whose path holds a character the shell reads is still seen", () => {
  // Windows allows no `>` in a file name.
  for (const name of process.platform === "win32" ? ["R&D", "R;D"] : ["R&D", "R;D", "R>D"]) {
    const root = join(cycleDir(null), name);
    mkdirSync(join(root, ".devcycle"), { recursive: true });
    const statePath = join(root, ".devcycle", "state.md");
    writeFileSync(statePath, stateAt("execution"));
    assert.equal(acquireDriveLock(root, { statePath, logPath: join(root, ".devcycle", "drive.log") }).ok, true);
    const repo = toPosixPath(root);
    mainThread("deny", [`git -C "${repo}" reset --hard`, `git -C "${repo}" clean -fdx`, `git -C '${repo}' checkout main`], root);
    mainThread("allow", [`git -C "${repo}" status`, `git -C "${toPosixPath(cycleDir(null))}/${name}" reset --hard`], root);
  }
});

// hooks/hooks.json gives the guard 5 s: a command is split into words once, however many of them are quoted.
test("a line of ten thousand quoted words is judged well inside the hook's timeout", () => {
  const words = "'a b' ".repeat(10000);
  const cwd = cycleDir(stateAt("execution"));
  for (const command of [`echo ${words}`, `eval ${words}`]) {
    const used = hookCpuMs(() => {
      assert.equal(spawned(IMPLEMENTER, command), "allow");
      assert.equal(spawnedMain(cwd, command), "allow");
    });
    assert.ok(used < 3000, `used ${used} ms of CPU`);
  }
});

// #732: what the read-only allowlist let through although it writes or can run a command, each table
// beside the closest spelling that only reads.
const reviewer = (want, commands) => decideAll(want, commands, (cmd) => decide(REVIEWER, cmd));

test("a dispatch's symbolic-ref, remote and config pass only in the forms that read (#732)", () => {
  reviewer("deny", [
    "git symbolic-ref HEAD refs/heads/main", "git symbolic-ref -d HEAD", "git symbolic-ref -m x HEAD refs/heads/y",
    "git remote -v remove origin", "git remote --verbose update", "git config -- core.worktree --list", "git config a.b --list c", "git config --get a --unset b",
  ]);
  reviewer("allow", [
    "git symbolic-ref HEAD", "git symbolic-ref --quiet --short refs/remotes/origin/HEAD", "git remote", "git remote -v", "(git remote -v)", "git remote show origin",
    "git config --get user.name", "git config --global --get user.name", "git config -f x --get a.b", "git config --file=x --list", "git config --type bool --get a.b", "git config -l",
  ]);
});

test("a dispatch's read-only git may carry nothing that writes a file or makes it run a command (#732)", () => {
  reviewer("deny", [
    'git diff "--output=a.txt"', "git diff '--output' a.txt", "git log --author x --output=y",
    "git -c diff.external=rm diff", "git -c core.pager=cat log", "git --config-env=a.b=C diff", "git --exec-path=/tmp/x diff",
    "git grep -Orm TODO", "git grep -nO TODO", "git grep --open-files-in-pager=rm TODO",
    "GIT_EXTERNAL_DIFF=rm git diff", "GIT_PAGER=less git log", "PAGER='sh x' git log", "GIT_CONFIG_COUNT=1 git diff", "export GIT_EXTERNAL_DIFF=rm; git diff",
  ]);
  reviewer("allow", [
    'git grep -n -e "--output=" -- hooks', 'git log --grep "--output"', "git log -S --output= -- x", "git diff -- --output=x", "git --no-pager log", "git grep -n TODO", "git grep -e O TODO",
    "GIT_DIR=.git git status", "GIT_OPTIONAL_LOCKS=0 git status", "GIT_PAGER=cat git log", "PAGER= git log", "FOO=1 git status", "export GIT_EXTERNAL_DIFF=rm",
  ]);
});

// A quote, a backslash or a closing mark can be part of the word git receives: `-S)` is `-S` with its
// value attached and `--)` does not end the options, so git reads the `--output` behind them.
test("only an option typed exactly ends the reading for --output or takes it as a value (#732)", () => {
  reviewer("deny", [
    "git log '-S)' --output=hooks/x.mjs", "git diff '-G}' --output=x", "git log -S\\' --output=x", "git log -S\"'\" --output=x", "git log -S\\\\ --output=x",
    "git log -S} --output=x", "git diff '--}' --output=x", "git log '--)' --output=x", "git log --\\' --output=x", `echo "$(git log '-S)' --output=x)"`,
    "git diff $'--output=x'", 'git diff $"--output=x"',
    // Only `diff` and `log` are read past an `--output`.
    "git add -- -N --output=x", "git shortlog HEAD -- --output=x",
  ]);
  reviewer("allow", ["git log -S --output= -- x", "git diff -- --output=x", "git diff -- --output=x | head", 'git log --grep "--output"', "(git diff HEAD)"]);
});

// The guard cuts a read-only substitution out before it reads the words, and a redirection, a zsh glob
// qualifier or a brace can take a word away, so what stands in front of a `--` or a `-S` may be an option.
test("--output is not read past where a word of the command may be gone (#732)", () => {
  reviewer("deny", [
    "git shortlog HEAD $(git log -1 --format=%x2dO) -- --output=x", "git diff $(git log -1 --format=%x2dO) -S --output=x",
    "git log `git log -1 --format=%x2dO` -S --output=x", "git diff -O {v}>f -S --output=x", "git log -S {v}>f -- --output=x",
    "git diff -O >! f -- --output=x", "git log -O &>| f -- --output=x", "git diff -O zz(N) -S --output=x",
    "(git diff -- --output=x)", "git diff -- --output=x 2>/dev/null",
  ]);
  reviewer("allow", ["git diff $(git log -1 --format=%x2dO) -S", "git diff -S x > f", "git grep -n -e x -- hooks 2>/dev/null"]);
});

// `git log` takes `-L <range>` and `--decorate-refs <p>` out before it reads the rest, so `--grep -L r -S`
// reaches it as `--grep -S`: `--grep` takes `-S`, and the `--output` behind them is an option.
test("-S and --grep take the next word past an --output only as the first word (#732)", () => {
  reviewer("deny", [
    "git log --grep --decorate-refs z -S --output=hooks/x.mjs", "git log -S --decorate-refs z --grep --output=hooks/x.mjs",
    "git log --grep -L 1,1:README.md -S --output=hooks/x.mjs", "git log -S --decorate-refs-exclude z --grep --output=hooks/x.mjs",
    "git log -p --grep --decorate-refs z -S --output x",
  ]);
  reviewer("allow", [
    "git log --grep --output=hooks/x.mjs", "git log -S --output x", "git log --decorate-refs z -- --output=x",
    "git log -L 1,1:README.md -- --output=x",
  ]);
});

// The same words hide `git grep -O` behind an option that only looks as if it took the next one.
test("only an option typed exactly takes git grep's next word as its value (#732)", () => {
  reviewer("deny", [
    "git grep '-e)' -Orm TODO", "git grep -e\\' -Orm TODO", "git grep '-f}' -Orm TODO", "git grep -e x '--)' -Orm",
    "git grep -e x -e} -Orm", "git grep '-e' -e -Orm TODO",
  ]);
  reviewer("allow", ['git grep -n -e "-Orm" -- hooks', 'git grep -e "--foo" -e "-Orm"', "git grep -n -- -Orm"]);
});

test("an interpreter's code is found past an option's value and behind a launcher (#732)", () => {
  const run = `'require("child_process").execSync("git checkout -- .")'`;
  reviewer("deny", [
    `timeout 30 node -e ${run}`, `nice timeout 5 node -e ${run}`, `node -r x -e ${run}`, `node --import x --eval ${run}`,
    `python3 -W ignore -c 'import os; os.system("git reset --hard")'`, `perl -I lib -e 'system("git reset --hard")'`, `ruby -I lib -e 'system("git reset --hard")'`,
  ]);
  reviewer("allow", ["python3 tool.py -c \"git log\"", "python3 -W ignore tool.py -c 'git log'", "timeout 30 node -e 'console.log(1)'", "timeout 30 npm test"]);
});

// A value glued to its option takes no next word, so the code behind it is still code.
test("an option with its value attached hides no interpreter's code (#732)", () => {
  const reset = `-e 'system("git reset --hard")'`;
  const attached = ["perl -MDBI", "perl -MCGI", "perl -CI", "perl -iI", "ruby -rtmpdir", "ruby -rdir", "ruby -W0 -rtmpdir", "ruby -CI"];
  reviewer("deny", attached.map((words) => `${words} ${reset}`));
  mainThread("deny", [`perl -MDBI -e 'system("git stash")'`]);
  reviewer("allow", ["perl -MDBI -e 'print 1'", "ruby -rtmpdir tool.rb -e 'git stash'", "perl -I lib tool.pl -e 'git stash'"]);
});

test("a long launcher chain ending in an interpreter is judged in time (#732)", () => {
  const chain = "nice ".repeat(3000);
  for (const [want, command] of [["allow", `${chain}node x.js`], ["deny", `${chain}node -e 'require("child_process").execSync("git stash")'`]]) {
    const used = hookCpuMs(() => assert.equal(spawned(REVIEWER, command), want));
    assert.ok(used < 3000, `used ${used} ms of CPU`);
  }
  reviewer("deny", [`nice sudo -u perl node -e 'require("child_process").execSync("git stash")'`]);
});

test("a word zsh or bash reads in front of a command, or an appending or indexed assignment, hides no git (#732)", () => {
  dispatches("deny", [
    "nocorrect git reset --hard", "noglob git reset --hard", "repeat 1 git reset --hard", "repeat 3 do git reset --hard; done",
    "coproc git reset --hard", "coproc C { git reset --hard; }", "X+=1 git reset --hard", "X[0]=1 git reset --hard", "X[1]+=1 git stash",
    "coproc git {reset,--hard}", "coproc git {stash,push}", "coproc C (git reset --hard)", "coproc C while git reset --hard; do true; done",
    // zsh reads no name, and globs the group as an argument of git.
    "coproc git (res)et --hard", "coproc git (reset) --hard", 'coproc "git" (res)et --hard', "coproc $GIT (res)et --hard",
    "X[a[0]]=1 git reset --hard", "X[1 + 1]=1 git reset --hard", "GIT_PAGER[a[0]]=less git log", "GIT_PAGER+=x git log",
  ]);
  dispatches("allow", [
    "nocorrect git status", "repeat 2 git status", "coproc git status", "X+=1 git status",
    "coproc C { git status; }", "coproc C (git status)", "X[a[0]]=1 git status", "X[1 + 1]=1 git status",
  ]);
  mainThread("deny", ["nocorrect git stash", "repeat 1 git stash", "coproc git stash", "X+=1 git stash", "coproc git {stash,push}"]);
});

test("a shell, a program or an unpack behind such a word is still seen (#732)", () => {
  dispatches("deny", [
    "echo 'git reset --hard' | nocorrect sh", "CMD='git reset --hard'; noglob eval \"$CMD\"", "nocorrect git archive HEAD | tar -x",
    heredoc("noglob python3", PY_OS_RESET), heredoc("cat > s", "nocorrect git reset --hard", "\nnode run.mjs s"),
  ]);
  dispatches("allow", ["echo 'ls' | nocorrect sh", "nocorrect git archive HEAD | tar -x -C /tmp/x", heredoc("noglob python3", "print(1)")]);
});

// The word changes what runs, so nothing behind it is taken for data that was not without it.
test("reading past such a word makes no text data (#732)", () => {
  const note = (reader) => heredoc(`${reader} > n.md`, "git reset --hard");
  dispatches("deny", [
    ...["noglob cat", "nocorrect cat", "coproc cat", "repeat 1 cat", "X+=1 cat", "X[0]=1 cat"].map(note),
    ...["X+=1 ls", "X[0]=1 ls", "noglob ls", "repeat 1 ls", "coproc ls"].map((first) => `${first}; ${note("cat")}`),
    heredoc("env X+=1 python3", "'git reset --hard'"), "echo $(nocorrect git fetch)", "echo $(coproc git fetch)", "cat <(noglob git fetch)",
  ]);
  dispatches("allow", [note("cat"), heredoc("noglob cat > n.md", "notes"), "echo $(git status)"]);
});

test("reading a form, an option or a launcher more closely lets nothing new through (#732)", () => {
  reviewer("deny", [
    "git diff -O -- --output=x", "git diff --src-prefix -- --output=x", "git diff -O -S --output=x", "git diff --src-prefix --grep --output=x",
    "git shortlog HEAD --committer --output=x",
    'git remote "-v"', 'git remote "show" origin', 'git reflog "show"', 'git config "--get" a.b', "git remote --verbose",
    "( git remote )", "( git reflog )", "(git reflog show)", "(git config --list)",
    `node --test-only -e 'require("child_process").execSync("git checkout -- .")'`,
    "PATH+=:/tmp/x; cat <<'EOF' > n.md\ngit commit -m x\nEOF",
    // A word the shell fills in may be empty or an option, so nothing behind it ends the reading.
    "git diff -O $E -- --output=x", "git diff $X -- --output=x", "git diff HEAD $E -S --output=x", 'git diff "$E" -- --output=x', "(git diff $E -- --output=x)",
    "git diff --author $E -- --output=x", "git diff -S $E -- --output=x", "git diff $(echo) -- --output=x", "git diff *.x -- --output=y",
    'git diff HEAD -- --output=x "$f"',
    "git grep --output=x TODO", "git grep $E -- --output=x",
    // Only `(git remote -v)` passes with a glued `)`.
    "git remote -v)", "git remote -v) )", "((git remote -v))", "( git remote -v)",
  ]);
  reviewer("allow", [
    "( git remote -v )", "(git remote -v)", "git remote -v 2>/dev/null", "( git reflog show )", "git config --fixed-value --get a.b c", "git config --no-type --get a.b",
    "git log -S \"$needle\" -- x",
  ]);
});

test("a long chain of launchers with no git in it is judged in time (#732)", () => {
  const used = hookCpuMs(() => assert.equal(spawned(REVIEWER, `${"nice ".repeat(5000)}echo`), "allow"));
  assert.ok(used < 3000, `used ${used} ms of CPU`);
});

// #732: who is guarded, and the one set of commands that move a branch or destroy work. Which form of a
// command belongs to it is tests/unit/moving-git.test.mjs's; here it is where and for whom the set holds.
const SUBAGENT = { agent_type: "general-purpose", agent_id: "agent-1" };
const ask = (input) => (command) => decideRaw({ ...input, tool_input: { command } }).decision;

test("any subagent is read-only inside a cycle and untouched outside one (#732)", () => {
  const cwd = cycleDir(stateAt("execution"));
  for (const origin of [SUBAGENT, { agent_type: "other-plugin:implementer", agent_id: "agent-1" }, { agent_id: "agent-1" }]) {
    decideAll("deny", ["git stash", "git reset --hard HEAD~1", "git commit -m x", "git add .", "git push"], ask({ ...origin, cwd }));
    decideAll("allow", ["git status", "git add -N x", "ls"], ask({ ...origin, cwd }));
  }
  for (const outside of [cycleDir(null), cycleDir(stateAt("done"))])
    decideAll("allow", ["git stash", "git reset --hard HEAD~1", "git commit -m x"], ask({ ...SUBAGENT, cwd: outside }));
  const { reason } = decideRaw({ ...SUBAGENT, cwd, tool_input: { command: "git stash" } });
  assert.match(reason, /a subagent \(general-purpose\) may only read git while a devcycle cycle is active \(stage: execution\).*leave the git work to the main session/);
});

test("the main thread of a session started with --agent is held to the main thread's rules (#732)", () => {
  const input = { agent_type: "my-agent", cwd: cycleDir(stateAt("execution")) };
  decideAll("allow", ["git commit -m x", "git add .", "git status"], ask(input));
  decideAll("deny", ["git stash", "git reset --hard"], ask(input));
});

// A checkout in an open cycle with a file and a folder, a worktree nested below it, and another repository.
function sharedCheckout() {
  const { cwd, git } = topicRepo();
  writeFileSync(join(cwd, "a.txt"), "a");
  mkdirSync(join(cwd, "docs"));
  git("worktree", "add", "-q", "-b", "feat/other", join(cwd, "wt"));
  const other = makeTempDir("devcycle-git-guard-");
  gitInit(other, ["-b", "main"]);
  return { cwd, other: toPosixPath(other) };
}

test("the main thread of a cycle may not move a branch or destroy work, in any spelling the stash rule sees (#732)", () => {
  const { cwd } = sharedCheckout();
  mainThread("deny", [
    "git reset --hard HEAD~3", "git checkout -- .", "git checkout a.txt", "git clean -fdx", "git branch -D x", "git restore .", "git commit --amend --no-edit", "git rm -rf .", "git update-ref refs/heads/x HEAD",
    "sh -c 'git reset --hard'", "timeout 60 git clean -fd", "env git reset --hard", "x=$(git reset --hard)", 'git commit -m "$(git reset --hard)"', "cat <<EOF\n$(git reset --hard)\nEOF",
    "bash <<'EOF'\ngit reset --hard\nEOF", "echo 'git reset --hard' | sh", "(git reset --hard)", "if true; then git reset --hard; fi", "rtk git reset --hard", 'git "reset" --hard',
    "git reset $OPTS", "git clean -n $X", "git restore --staged $X", "git reset --hard $(git merge-base HEAD main)",
  ], cwd);
  mainThread("allow", [
    "git switch main", "git checkout main", "git checkout -b y origin/dev", "git rebase main", "git rebase --continue", "git pull --rebase", "git merge main", "git commit -m x", "git reset HEAD a.txt", "git clean -n",
    'git switch -c y "$(git merge-base HEAD main)"', 'git restore --staged "$F"',
  ], cwd);
});

test("text that only names such a command is refused nothing on the main thread of a cycle (#732)", () => {
  const { cwd } = sharedCheckout();
  const message = "\"$(cat <<'EOF'\nfix: say why git reset --hard is refused\n\ngit clean -fd ran here\ngit rebase --autostash\nEOF\n)\"";
  mainThread("allow", [
    `git commit -m ${message}`, `gh pr create --body ${message}`, "git commit -m 'docs: explain git reset --hard and --amend'", "sh -c 'git diff > x; rm x'", "bash -c 'git checkout main; ls docs'",
    "echo 'git reset --hard' > notes", "grep -rn 'git reset --hard' docs", "cat > n.md <<'EOF'\ngit reset --hard\nEOF",
  ], cwd);
});

test("a substitution on the line hides no script and no command from the cycle rule (#732)", () => {
  const { cwd } = sharedCheckout();
  mainThread("deny", [
    "echo $(date); bash <<'EOF'\ngit reset --hard\nEOF", "echo $(date); cat > s <<'EOF'\ngit reset --hard\nEOF\nsh s",
    "$(which git) reset --hard", "`which git` clean -fdx", '"$(command -v git)" checkout -- .', "git commit -m a\\;b --amend", "git commit -m a\\;b --amend $(date)",
  ], cwd);
  mainThread("allow", ["echo $(date); cat > n.md <<'EOF'\nwhy git reset --hard is refused\nEOF", "git commit -m 'a;b' \"$(date)\"", "$(which git) status", "`which git` status"], cwd);
});

test("the cycle rule follows the checkout a git acts on: another repository or a nested worktree is free (#732)", () => {
  const { cwd, other } = sharedCheckout();
  mainThread("allow", [
    `git -C ${other} reset --hard`, `git -C ${other} checkout -- .`, "git -C wt reset --hard", "git -C wt rm a.txt", `git --git-dir=${other}/.git --work-tree=${other} reset --hard`,
  ], cwd);
  mainThread("deny", [
    "git -C . reset --hard", "git -C docs clean -fd", "git -C wt/.. reset --hard", "git -C $D reset --hard", "git --work-tree . reset --hard", `git --work-tree=${other} reset --hard`,
    `git -C ${other} --git-dir=${toPosixPath(cwd)}/.git reset --hard`,
  ], cwd);
  mainThread("allow", ["git reset --hard"], join(cwd, "wt"));
});

test("a refusal by the cycle rule names what passes instead (#732)", () => {
  const { cwd } = sharedCheckout();
  const reason = (command) => decideRaw({ cwd, tool_input: { command } }).reason;
  assert.match(reason("git commit --amend"), /main thread may not run git commit while .*stage: finish.*Make a new commit.*git -C <dir>.*their own terminal/);
  assert.match(reason("git checkout docs"), /git switch <branch>/);
  assert.match(reason("git reset --hard"), /git revert/);
  assert.match(reason("git reset $OPTS"), /cannot read git reset's options/);
});

test("a live driver lock refuses the same set, and rebasing with it (#732)", () => {
  const cwd = drivenDir({ live: true });
  mainThread("deny", [
    "git rebase main", "git pull --rebase", "git reset HEAD~1", "git commit --amend --no-edit", "git branch -f topic HEAD~2", "git branch -D topic", "git update-ref refs/heads/x HEAD", "git rm -rf .",
    "git read-tree -u --reset HEAD", "git checkout-index -f -a", "git restore .", "x=$(git rebase main)", "sh -c 'git rebase main'",
  ], cwd);
  mainThread("allow", ["git status", "git pull --no-rebase", "git commit -m 'fix: rm and rebase'", "git reset HEAD a.txt"], cwd);
});

test("a script nested in substitutions is judged well inside the hook's timeout (#732)", () => {
  const cwd = cycleDir(stateAt("execution"));
  const used = hookCpuMs(() => {
    assert.equal(spawnedMain(cwd, `${'sh -c "$('.repeat(40)}git status${')"'.repeat(40)}`), "allow");
    assert.equal(spawnedMain(cwd, `${'sh -c "$('.repeat(40)}git reset --hard${')"'.repeat(40)}`), "deny");
  });
  assert.ok(used < 3000, `used ${used} ms of CPU`);
});

// #732: `gitPolicy: local-commits-only` keeps devcycle from pushing on its own. The user may still push:
// the main thread's push is put to them, an agent's is denied.
const LOCAL_ONLY = { CLAUDE_PLUGIN_OPTION_GITPOLICY: "local-commits-only" };
function policyRepo(policy) {
  const repo = topicRepo();
  writeFileSync(join(repo.cwd, ".devcycle", "state.md"),
    `${stateAt("finish")}- branch: feat/thing (cut from main at 0000000)\n${policy ? `- knobs: profile=standard gitPolicy=${policy} docTrackingPolicy=standard\n` : ""}`);
  return repo;
}
const under = (input, env = {}) => (command) => decideRaw({ ...input, tool_input: { command } }, env).decision;

test("under local-commits-only a push or a new pull request asks the user, and is denied to an agent (#732)", () => {
  const { cwd } = policyRepo("local-commits-only");
  const pushes = ["git push -u origin feat/thing", "git push --force", "gh pr create", "gh pr new --fill", "gh -R o/r pr create", "rtk gh pr create", "timeout 9 gh pr create", "url=$(gh pr create --fill)",
    "sh -c 'git push origin feat/thing'", "git push && echo ok", "gh pr create --head feat/thing"];
  decideAll("ask", pushes, under({ cwd }));
  for (const agent_type of [IMPLEMENTER, "general-purpose"]) decideAll("deny", pushes, under({ cwd, agent_type, agent_id: "agent-1" }));
});

// The question, without the echo of the command: what it names survives a command too long to echo.
function asked(cwd, command) {
  const { decision, reason } = decideRaw({ cwd, tool_input: { command } });
  assert.equal(decision, "ask", command);
  const [, question] = /^devcycle: this cycle's gitPolicy is local-commits-only, so devcycle does not push on its own\. Confirm to run (.*)\. command: /s.exec(reason) ?? [];
  assert.ok(question, reason);
  return question;
}

test("the push prompt names the branch and the remote as typed (#732)", () => {
  const { cwd } = policyRepo("local-commits-only");
  const named = [
    ["git push origin feat/thing", "`git push origin feat/thing` (remote `origin`, branch `feat/thing`)"],
    ["git push -u up 'HEAD:review/x'", "`git push -u up 'HEAD:review/x'` (remote `up`, branch `HEAD:review/x`)"],
    ["(git push origin feat/thing other)", "`git push origin feat/thing other` (remote `origin`, branches `feat/thing`, `other`)"],
    ["git push origin HEAD", "`git push origin HEAD` (remote `origin`, branch `HEAD`, the current one being `feat/thing`)"],
    ["git push --repo=up", "`git push --repo=up` (remote `up`, no branch typed: the current one is `feat/thing`)"],
    ["git push --repo up origin feat/thing", "`git push --repo up origin feat/thing` (remote `origin`, branch `feat/thing`)"],
    ["git push --tags origin", "`git push --tags origin` (remote `origin`, no branch typed: every tag, `--tags`)"],
  ];
  for (const [command, question] of named) assert.equal(asked(cwd, command), question);
  assert.equal(asked(cwd, `git commit -m "${"a long subject ".repeat(30)}" && git push origin feat/thing`), named[0][1]);
});

test("the push prompt says where a push that types no remote goes (#732)", () => {
  const { cwd, git } = policyRepo("local-commits-only");
  assert.equal(asked(cwd, "git push --force"), "`git push --force` (no remote typed: git picks its default, no branch typed: the current one is `feat/thing`), which overwrites the branch `feat/thing` there, so commits others pushed to it are lost");
  git("config", "branch.feat/thing.remote", "up");
  git("remote", "add", "up", "/nonexistent");
  assert.equal(asked(cwd, "git push --force"), "`git push --force` (no remote typed: git uses `up`, no branch typed: the current one is `feat/thing`), which overwrites the branch `feat/thing` there, so commits others pushed to it are lost");
});

test("the push prompt names every push of a line once, however often the line is read (#732)", () => {
  const { cwd } = policyRepo("local-commits-only");
  const first = "`git push origin feat/thing` (remote `origin`, branch `feat/thing`)";
  assert.equal(asked(cwd, "git push origin feat/thing && git push up other 2>&1 | tail -1"), `${first} and \`git push up other\` (remote \`up\`, branch \`other\`)`);
  for (const command of ["timeout 9 git push origin feat/thing # publish", "git push origin feat/thing >log; git push origin feat/thing", "echo \"$(date)\" && git push origin feat/thing",
    "url=$(git push origin feat/thing)", "sh -c 'git push origin feat/thing'", "rtk git push origin feat/thing"])
    assert.equal(asked(cwd, command), first, command);
});

test("the prompt for a new pull request names the branch and the repository (#732)", () => {
  const { cwd } = policyRepo("local-commits-only");
  assert.equal(asked(cwd, "gh pr create --fill"), "`gh pr create` (no repository typed: gh picks it, no branch typed: the current one is `feat/thing`)");
  for (const command of ["gh -R o/r pr create --head feat/thing --title \"$(date)\"", "gh pr new --repo=o/r -H feat/thing", "timeout 9 gh pr create -Ro/r --head=feat/thing"])
    assert.equal(asked(cwd, command), "`gh pr create` (repository `o/r`, branch `feat/thing`)", command);
  assert.equal(asked(cwd, "git push origin feat/thing && gh pr create"),
    "`git push origin feat/thing` (remote `origin`, branch `feat/thing`) and `gh pr create` (no repository typed: gh picks it, no branch typed: the current one is `feat/thing`)");
});

test("a pull request behind a chain of launchers, or with a head the shell fills in, is still asked about (#732)", () => {
  const { cwd } = policyRepo("local-commits-only");
  const opens = ["nice timeout 9 gh pr create", "env rtk gh pr create", 'gh pr create --head "$B"', 'gh pr create --head="$(git branch --show-current)"', "gh pr create -H=feat/thing"];
  decideAll("ask", opens, under({ cwd }));
  decideAll("deny", opens, under({ cwd, agent_type: IMPLEMENTER, agent_id: "agent-1" }));
  decideAll("allow", ["gh pr create -H=chore/findings", "gh pr create --head=chore/findings"], under({ cwd }));
});

test("a push or a pull request behind a launcher and rtk is still asked about (#732)", () => {
  const { cwd } = policyRepo("local-commits-only");
  const sends = ["env rtk git push origin feat/thing", "env rtk err 'git push origin feat/thing'", 'env rtk "git push origin feat/thing"',
    "find . -exec rtk git push origin feat/thing ';'", "find . -exec rtk gh pr create \\;"];
  decideAll("ask", sends, under({ cwd }));
  decideAll("deny", sends, under({ cwd, agent_type: IMPLEMENTER, agent_id: "agent-1" }));
});

test("a question never softens a denial on the same line (#732)", () => {
  const { cwd } = policyRepo("local-commits-only");
  decideAll("deny", ["git push origin main", "git push && git stash", "git stash; gh pr create", "gh pr create; git reset --hard"], under({ cwd }));
});

test("the cycle's own knobs line decides the push policy, and the plugin option only without one (#732)", () => {
  const ask = ["git push", "gh pr create"];
  decideAll("allow", ask, under({ cwd: policyRepo("open-pr").cwd }, LOCAL_ONLY));
  decideAll("ask", ask, under({ cwd: policyRepo("local-commits-only").cwd }, { CLAUDE_PLUGIN_OPTION_GITPOLICY: "open-pr" }));
  decideAll("ask", ask, under({ cwd: policyRepo(null).cwd }, LOCAL_ONLY));
  decideAll("allow", ask, under({ cwd: policyRepo(null).cwd }));
  decideAll("allow", ask, under({ cwd: cycleDir(null) }, LOCAL_ONLY));
});

test("local-commits-only leaves alone what is no push of the cycle's checkout (#732)", () => {
  const { cwd, git } = policyRepo("local-commits-only");
  git("worktree", "add", "-q", "-b", "chore/findings", join(cwd, "wt"));
  decideAll("allow", ["git -C wt push -u origin chore/findings", "gh pr create --head chore/findings", "gh pr create -H me:chore/findings", "gh pr view", "echo 'git push later'", "echo 'run `git push` later'",
    "git commit -m 'git push and gh pr create'", "git commit -m \"$(echo 'run git push; gh pr create')\"", "git commit -F <(cat <<'EOF'\ngit push\ngh pr create\nEOF\n)"], under({ cwd }));
  decideAll("allow", ["git push -u origin chore/findings", "gh pr create --fill"], under({ cwd: join(cwd, "wt") }));
});

test("a quoted wildcard refspec is denied like a bare one (#732)", () => {
  const { cwd } = topicRepo();
  decideAll("deny", ["git push origin '+refs/heads/*:refs/heads/*'", 'git push origin "refs/heads/*"', "git push origin +refs/heads/*:refs/heads/*"], under({ cwd }));
});

test("main and master stay protected where origin/HEAD names another branch (#732)", () => {
  const { cwd, git } = topicRepo();
  git("update-ref", "refs/remotes/origin/develop", "HEAD");
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop");
  decideAll("deny", ["git push origin main", "git push origin master", "git push origin develop"], under({ cwd }));
  decideAll("allow", ["git push origin feat/thing"], under({ cwd }));
});

// What git or gh reads on standard input as a message or a body is text on the main thread.
const piped = (command, body, quote = "'EOF'", after = "") => `${command} <<${quote}${after}\n${body}\nEOF`;
const A_MESSAGE = ["fix: say what is refused", "", "git rebase --autostash is refused", "git reset --hard too", "git rm the old file", "git stash pop", "git clean -fd",
  "git commit --amend is now refused.", "git checkout main", "git push origin main"].join("\n");
const TAKES_A_MESSAGE = ["git commit -F -", "git commit -aF -", "git commit -qF-", "git commit --file -", "git commit --file=-", "git -C . commit -F -", "git -c user.name=t commit -F -",
  "rtk git commit -F -", "timeout 60 git commit -F -", "env A=1 git commit -F -", "git add -A && git commit -F -", "git tag -a v1 -F -", "git notes add -F -", "gh pr create --title t --body-file -",
  'gh pr create --title "$(date)" -F -', "gh -R o/r issue create -t t --body-file=-", "gh issue comment 3 --body-file -", "gh release create v1 --notes-file -"];
const messages = ["'EOF'", "EOF"].flatMap((quote) => [
  ...TAKES_A_MESSAGE.map((command) => piped(command, A_MESSAGE, quote)),
  piped("git commit -F -", A_MESSAGE, quote, " 2>&1 | tail -3"),
  piped("cat", A_MESSAGE, quote, " | git commit -F -"),
  piped("cat", A_MESSAGE, quote, " | gh pr create --body-file - | tail -1"),
  `cat <<${quote} |\n${A_MESSAGE}\nEOF\ngit commit -F -`,
  `url=$(${piped("gh issue create -t t -F -", A_MESSAGE, quote)}\n)`,
]);

test("a message or body read from a heredoc on standard input is text on the main thread (#732)", () => {
  mainThread("allow", messages);
  mainThread("allow", messages, drivenDir({ live: true }));
  const { cwd } = policyRepo("local-commits-only");
  decideAll("allow", [piped("git commit -F -", "git push origin main\ngh pr create")], under({ cwd }));
  // Quoted, the shell reads nothing in it.
  mainThread("allow", [piped("git commit -F -", "see $(git reset --hard) and `git stash`")]);
});

test("a heredoc a shell may run beside a message stays judged (#732)", () => {
  const body = "git reset --hard";
  const stillJudged = ["'EOF'", "EOF"].flatMap((quote) => [
    piped("bash", body, quote), piped("cat", body, quote, " | sh"), piped("git commit -F -", body, quote, " | sh"),
    piped("cat", body, quote, " | git commit -F - | bash"), piped("cat", body, quote, " | git commit -F - && git reset --hard"),
    `${piped("cat", body, quote, " >s | git commit -F -")}\nsh s`, `${piped("tee s", body, quote, " | git commit -F -")}\nsh s`,
    `eval "$(${piped("cat", body, quote)}\n)"`, `bash -c "$(${piped("git commit -F -", body, quote)}\n)"`,
    // Not a message: another file is named, an editor or other settings get hold of it, or the program is another.
    piped("git commit", body, quote), piped("git commit -F msg", body, quote), piped("git commit -e -F -", body, quote), piped("git commit --edit -F -", body, quote),
    piped("git commit --e -F -", body, quote), piped("git commit $OPTS -F -", body, quote), piped("git commit -F - $(printf %s -e)", body, quote),
    piped("GIT_EDITOR=sh git commit -F -", body, quote), piped("git -c core.editor=sh commit -F -", body, quote), piped("./git commit -F -", body, quote),
    piped("gh alias set x --shell -", body, quote), piped("su me", body, quote), piped("source /dev/stdin", body, quote), piped("docker exec -i c sh", body, quote),
  ]);
  mainThread("deny", [...stillJudged,
    piped("git commit -F -", "see $(git reset --hard)", "EOF"), piped("git commit -F -", "see `git stash`", "EOF"),
    piped("git commit --amend -F -", "a message"), piped("git commit -F -", "a message", "'EOF'", " && git reset --hard"),
  ]);
  for (const origin of [IMPLEMENTER, REVIEWER])
    decideAll("deny", [piped("git commit -F -", "a message"), piped("cat", body, "'EOF'", " | gh pr create -F -"), piped("gh pr create -F -", "$(git push)", "EOF")], (cmd) => decide(origin, cmd));
});

test("a substitution in a redirection does not hide the shell that runs the body (#732)", () => {
  const body = "git reset --hard";
  mainThread("deny", [
    piped("2>$(echo /dev/null) bash 2>$(echo /dev/null) -s git commit -F -", body),
    piped("2>`echo /dev/null` bash 2>`echo /dev/null` -s git commit -F -", body),
  ]);
});

test("a substitution the shell expands once the message is its input keeps the body judged (#732)", () => {
  const body = "git reset --hard";
  mainThread("deny", [
    piped("A=$(bash) git commit -F -", body),
    piped("git commit -F -", body, "'EOF'", " 2>$(bash)"),
    piped("git commit -F -", body, "'EOF'", ' >"$(bash)"'),
    piped("cat", body, "'EOF'", ' | git commit -F - -m "$(sh)"'),
    piped("cat", body, "'EOF'", " | { git commit -F -; } 2>$(bash)"),
  ]);
  // Expanded before the message is read, so it cannot run it.
  mainThread("allow", [piped('git commit -m "$(date)" -F -', body)]);
});

// A refusal names what passes (#732): the cause is the option or assignment the git reads without, never its
// harmless subcommand.
test("a dispatch refused a read for an option or an assignment is told which to drop (#732)", () => {
  const reason = (command) => why(command, { agent_type: REVIEWER });
  for (const [command, said] of [
    ["git -c core.quotepath=false status", /`-c`, `--config-env` and `--exec-path` choose what git runs: leave it out/],
    ["git -c core.pager=cat log -1", /`-c`, `--config-env` and `--exec-path`/],
    ["GIT_AUTHOR_NAME=x git log", /`GIT_AUTHOR_NAME=…` in front may make git run a program: leave it out/],
    ["GIT_LFS_SKIP_SMUDGE=1 git status", /`GIT_LFS_SKIP_SMUDGE=…`/],
    ["GIT_PAGER=less git log -1", /`GIT_PAGER=…`/],
    ["git grep -nO x", /`-O` hands the files to a program: leave it out, `git grep -l` names them/],
    ["git log -1 --output=x", /`--output` makes git write a file: leave it out and read what git prints/],
    ["git grep --output x", /behind `-e` or `--`/],
    ["git config a.b c", /`git config --get <name>` and `git config --list` read/],
    ["git remote add x y", /`git remote`, `git remote -v` and `git remote show <name>` read/],
    ["git reflog expire", /`git reflog` and `git reflog show` read/],
    ["git symbolic-ref HEAD refs/heads/x", /`git symbolic-ref <name>` reads/],
    ["git branch x", /`git branch -a` and `git branch --list <pattern>` list/],
    ["git tag v1", /`git tag -l <pattern>` lists/],
    ["git worktree add x", /`git worktree list` reads/],
    ["git archive -o f HEAD", /`git archive <tree>` to standard output reads/],
    ["git stash pop", /`git stash list` and `git stash show` read/],
    ["GIT_PAGER=less git stash", /`git stash list` and `git stash show` read/],
  ]) {
    assert.match(reason(command), said, command);
    assert.doesNotMatch(reason(command), /destructive/, command);
  }
  // Dropping the option would not make these pass, so it is not offered.
  for (const command of ["git -c a.b=c reset --hard", "GIT_PAGER=less git clean -fd", "git checkout --output=x"]) {
    assert.match(reason(command), /may not run destructive\/ambiguous git/, command);
    assert.doesNotMatch(reason(command), /leave it out/, command);
  }
});

test("a dispatch's refusal of an export or a launcher's assignment says to drop it (#732)", () => {
  for (const command of ["export GIT_EXTERNAL_DIFF=rm; git diff", "PAGER=x; export PAGER; git log", "PAGER=x bash <<'EOF'\ngit log\nEOF"])
    assert.match(why(command, { agent_type: REVIEWER }), /[Ll]eave (?:it|the export) out/, command);
});

test("a variable exported apart from its assignment is refused like one exported with it (#732)", () => {
  reviewer("deny", [
    "PAGER=x; export PAGER; git log", "GIT_EXTERNAL_DIFF=rm; export GIT_EXTERNAL_DIFF; git diff", "export PAGER; PAGER=x; git log",
    "GIT_PAGER='sh x' && declare -x GIT_PAGER && git log", "PAGER=x; typeset -x PAGER; git log", "PAGER=x export PAGER; git log",
    "set -a; PAGER=x; git log", "set -eao pipefail; GIT_EXTERNAL_DIFF=rm; git diff", "set -o allexport; PAGER=x; git log",
  ]);
  reviewer("allow", [
    "PAGER=cat; export PAGER; git log", "PAGER=; export PAGER; git log", "GIT_DIR=.git; export GIT_DIR; git status", "export PAGER; git log",
    "PAGER=x; export FOO; git log", "PAGER=x; export PAGER; ls", "set -e; git log", "set -a; FOO=1; git log", "set -o pipefail; git log",
  ]);
});

test("an assignment in front of a launcher reaches the git the launcher runs (#732)", () => {
  reviewer("deny", [
    "GIT_EXTERNAL_DIFF=rm find . -maxdepth 0 -exec git diff \\;", "GIT_EXTERNAL_DIFF=rm find . -maxdepth 0 -exec git diff {} +",
    "PAGER=x find . -exec rtk git log \\;", "PAGER=x bash <<'EOF'\ngit log\nEOF", "echo git log | PAGER=x sh", "GIT_EXTERNAL_DIFF=rm . /dev/stdin <<<'git diff'",
  ]);
  reviewer("allow", [
    "GIT_DIR=.git find . -maxdepth 0 -exec git diff \\;", "find . -maxdepth 0 -exec git diff \\;", "PAGER=cat bash <<'EOF'\ngit log\nEOF",
    "PAGER=less timeout 5 ls",
  ]);
  // A GIT_DIR in front of a find places nothing for the cycle rule, which keeps refusing what it cannot place.
  const { cwd, other } = sharedCheckout();
  mainThread("deny", [`GIT_DIR=${other}/.git find . -maxdepth 0 -exec git reset --hard \\;`], cwd);
});

test("a dispatch may search history for the word --output where git reads it as a value (#732)", () => {
  reviewer("allow", [
    'git log -G "--output"', 'git log --author "--output"', 'git grep -f "--output"', 'git log --oneline --grep "--output"',
    'git log -p -S "--output" -- hooks', 'git diff --stat -S "--output="',
  ]);
  reviewer("deny", [
    "git log --grep -q -S --output=x", "git log -S -q --grep --output=x", "git log --oneline --grep -L 1,1:f -S --output=x",
    "git log -p --decorate-refs z -S --output=x", "git log --source -S --output=x", "git log --src-prefix -S --output=x",
    "git log --grep x --output=x", "git diff --stat --output=x",
  ]);
});

test("a cycle refusal's way out fits the command refused (#732)", () => {
  const { cwd } = sharedCheckout();
  const reason = (command) => decideRaw({ cwd, tool_input: { command } }).reason.split(" command: ")[0];
  // Only a word the shell fills in stands in the way: say how to write it, not the form just typed.
  for (const command of ["git rm --cached -r $dir", "git clean -n $dir", "git restore --staged $(git diff --name-only --cached)",
    "git diff --name-only | grep a | xargs git restore --staged", "git rm --cached $(git ls-files -i -c --exclude-standard)"]) {
    assert.match(reason(command), /cannot read git \w+'s options.*put paths behind `--`/, command);
    assert.doesNotMatch(reason(command), /keeps the files|still lists|still unstages|`--force`/, command);
  }
  // The typed form is refused with the word written out too.
  assert.match(reason("git reset --hard $X"), /moves a branch or destroys.*git revert/);
  for (const [command, said] of [
    ["git branch -f topic HEAD~2", /`git branch <name> <commit>` still creates a new branch/],
    ["git branch -M topic", /`git branch -m` still renames a branch to a name not yet taken/],
    ["git branch -C topic other", /`git branch -c` still copies a branch to a name not yet taken/],
    ["git branch -D topic", /`git branch -d` still deletes a merged branch/],
    ["git branch -d --force topic", /`git branch -d` still deletes a merged branch/],
  ]) assert.match(reason(command), said, command);
  for (const command of ["git -C ~/other reset --hard", "git -C $D reset --hard", "git --work-tree=$W reset --hard"]) {
    assert.match(reason(command), /For another repository write its path out: the guard cannot read `(~\/other|\$D|\$W)`/, command);
    assert.doesNotMatch(reason(command), /name it with `git -C <dir>`/, command);
  }
  mainThread("deny", ["git rm --cached --no-cached a.txt", "git reset -p --no-patch HEAD~1"], cwd);
  mainThread("allow", ["git reset -p HEAD~1", "git reset --patch main", "git rm --cached -r -- $dir", "git rm --cached -r \"$dir\""], cwd);
});

// The plain reads #742 lists; each neighbour that writes stays denied.
test("a dispatch may run the plain reads that were denied by name (#742)", () => {
  reviewer("allow", [
    "git --version", "git version", "git stash list", "git stash list -n 3", "git stash show", "git stash show -p", "git stash show -p stash@{1}",
    "git config user.name", "git config --get-regexp '^user'", "git config --global user.name", "git remote get-url origin", "git remote get-url --push origin",
    "git reflog -n 5", "git reflog --date=iso", "git range-diff main...topic", "git range-diff main old new", "git diff-files --name-only", "git cherry -v main",
    "git show-branch", "git show-branch main topic", "git count-objects -v", "git verify-commit HEAD", "git stash list | head -3", "echo \"$(git stash list)\"",
  ]);
  reviewer("deny", [
    "git", "git --version --exec-path=/tmp/x status", "git stash", "git stash push", "git stash pop", "git stash drop", "git stash clear", "git stash $X", "git stash \"$X\"",
    "git stash show -p --output=x", "git stash list --output=x", "git config user.name x", "git config --unset user.name", "git config edit", "git config --edit",
    "git config --get-regexp '^user' --unset", "git config $X", "git remote set-url origin x", "git remote get-url origin; git remote remove origin",
    "git reflog expire --all", "git reflog delete HEAD@{0}", "git reflog -n 5 --output=x", "git range-diff --output=x a b c", "git diff-files --output=x",
    "git verify-pack x", "git cherry-pick main", "git show-branch --output=x",
  ]);
});

// bash closes a group with `}` only where a command starts: behind a setting's name it is the value written.
test("a `}` behind a setting's name is not dropped as a group's closer (#742)", () => {
  reviewer("deny", ["{ :; }; git config core.hooksPath }", "{ :; }; git config user.name }", "{ :; }; git config --global user.name }", "{ git config user.name }"]);
  reviewer("allow", ["{ git config user.name; }", "{ git config --get user.name; }", "{ :; }; git config --get user.name }", "(git config user.name)"]);
});

// The commit and pull request spelling Claude Code itself uses: a bare `cat` hands a quoted heredoc to the
// option that takes the text, so the body is a message, as one on standard input is.
const passed = (command, body, { quote = "'EOF'", after = "" } = {}) => `${command}"$(cat <<${quote}\n${body}\nEOF\n)"${after}`;
test("a quoted heredoc that cat hands to a message option is text on the main thread (#742)", () => {
  const { cwd } = sharedCheckout();
  const bodies = ["fix: handle the git stash list", "Stops git stash from running\n\ngit stash pop\ngit reset --hard", "a `git stash` and a $(git stash) in the text"];
  const takes = ["git commit -m ", "git commit -am ", "git commit --message ", "git commit --message=", "git -C . commit -m ", "git tag -a v1 -m ", "git notes add -m ",
    "gh pr create --title x --body ", "gh pr create -t x -b ", "gh pr edit 1 --body ", "gh pr comment 1 --body=", "gh issue create --title x --body ", "gh release create v1 --notes "];
  for (const body of bodies) mainThread("allow", takes.map((command) => passed(command, body)), cwd);
  mainThread("allow", [
    passed("git commit -m ", bodies[0], { after: " && git log -1" }), passed("git commit -m ", bodies[0], { quote: "\"EOF\"" }), passed("git commit -m ", bodies[0], { quote: "\\EOF" }),
    `${passed("git commit -m ", bodies[0])} -m "$(cat <<'EOF'\nmore on git stash\nEOF\n)"`,
  ], cwd);
  mainThread("deny", [
    // The text reaches something that may run it, or is no message.
    passed("eval ", "git stash"), passed("bash -c ", "git stash"), passed("sh -c ", "git stash"), passed("ssh host ", "git stash"), passed("git ", "stash"), passed("git -c alias.x=", "!git stash", { after: " x" }),
    passed("git commit -m x && eval ", "git stash"), passed("git commit -m ", bodies[0], { after: " && git stash" }), passed("git commit ", "git stash"),
    "git commit -m $(cat <<'EOF'\ngit stash\nEOF\n)",
    // The heredoc is not all the substitution holds, or the shell fills it in.
    "git commit -m \"$(cat <<'EOF' | sh\ngit stash\nEOF\n)\"", "git commit -m \"$(cat <<'EOF'\nx\nEOF\ngit stash)\"", "git commit -m \"$(bash <<'EOF'\ngit stash\nEOF\n)\"",
    "git commit -m \"$(cat <<'EOF' > s.sh\ngit stash\nEOF\n)\"; sh s.sh", passed("git commit -m ", "$(git stash)", { quote: "EOF" }),
    // The options hand the text on, or something else on the line still stashes.
    passed("git commit -e -m ", "git stash"), "GIT_EDITOR=sh " + passed("git commit -m ", "git stash"),
  ], cwd);
});

// bash 3.2, the /bin/bash and /bin/sh of macOS, counts parentheses and quotes through a heredoc inside `$(…)`:
// a stray `)` ends the substitution there, and what follows it runs.
test("a message body that could end its substitution early is not text (#742)", () => {
  const { cwd } = sharedCheckout();
  const commits = (bodies) => bodies.map((body) => passed("git commit -m ", body));
  mainThread("allow", commits(["fix: handle git stash (#742)", "fix(guard): let (git stash list (and show)) through"]), cwd);
  const ends = ["x)", "x\nEOF)", "\"(\" x)", "\\(x)"].map((start) => `${start}"; git stash; : "$(echo`);
  mainThread("deny", commits([...ends, "a) git stash\nb) git stash list"]), cwd);
});

test("an ordinary parenthesis wrapped across lines leaves a message body text (#742)", () => {
  const { cwd } = sharedCheckout();
  mainThread("allow", [
    "The guard (which reads text,\nnot shell) denied git stash.", "git stash (a (b\nc)\nd) is refused", "(closes #742,\nand more) on git stash",
    "# git stash\n\nThe list (git stash\n# (list) and show\nare reads) passes",
  ].map((body) => passed("git commit -m ", body)), cwd);
});

// bash 3.2 reads no parenthesis in a comment, so a `(` behind a `#` pairs only with a `)` on its own line, a
// line a backslash continues included.
test("a parenthesis the shell may not count cannot pair with a `)` on a later line (#742)", () => {
  const { cwd } = sharedCheckout();
  const starts = ["# (\n)", "x # (\n\n)", "x\t# (\n)", "# \\\n(\n)", "(a\n# )\nb)", "' (\n' )", "\" (\n\" )", "` (\n` )", "\\(\n)", "(${x)}\n)", "(x\n))"];
  mainThread("deny", starts.map((start) => passed("git commit -m ", `${start}"; git stash; : "$(echo`)), cwd);
});

test("the same message passes under a live driver lock, and what moves the branch does not (#742)", () => {
  const cwd = drivenDir({ live: true });
  mainThread("allow", [passed("git commit -m ", "fix: stop git reset and git switch"), passed("gh pr create --body ", "Refuses git clean -fd")], cwd);
  mainThread("deny", [passed("git commit -m ", "x", { after: " && git reset --hard" }), passed("sh -c ", "git switch main")], cwd);
});

// One process judges every case of this file, so nothing a call set may reach the next one. The hook's own
// process, fresh for each call, says what each verdict and its printed reason must be.
test("judging one call leaves nothing behind for the next, and the hook prints what judgeCall decides", () => {
  const cycle = cycleDir(stateAt("execution"));
  const localOnly = { CLAUDE_PLUGIN_OPTION_GITPOLICY: "local-commits-only" };
  const calls = [
    [{ agent_type: IMPLEMENTER, tool_input: { command: "export PAGER=x; git log" } }],
    [{ agent_type: REVIEWER, tool_input: { command: "export PAGER; echo git" } }],
    [{ agent_type: REVIEWER, tool_input: { command: "git status" } }],
    [{ cwd: cycle, tool_input: { command: "noglob git stash" } }],
    [{ cwd: cycle, tool_input: { command: "git ls-files | xargs git reset" } }],
    [{ cwd: cycle, tool_input: { command: "echo --hard | xargs git reset" } }],
    [{ cwd: cycle, tool_input: { command: "git push origin feat/thing" } }, localOnly],
    [{ cwd: cycle, tool_input: { command: "git push origin feat/thing" } }],
    [{ cwd: cycle, tool_input: { command: "kill $(jobs -p)" } }],
    [{ agent_type: IMPLEMENTER, tool_input: { command: "while true; do sleep 5; done" } }],
    [{ cwd: cycleDir(null), tool_input: { command: "git stash" } }],
  ];
  const fresh = calls.map((call) => decideProcess(...call));
  assert.deepEqual([...new Set(fresh.map((f) => f.decision))].sort(), ["allow", "ask", "deny"]);
  assert.deepEqual(calls.map((call) => decideRaw(...call)), fresh);
  assert.deepEqual([...calls].reverse().map((call) => decideRaw(...call)), [...fresh].reverse());
});

test("an empty stage row is an active cycle whose stage is not recorded, never the next row's bullet (#763)", () => {
  for (const blank of ["- stage:", "- stage: ", "- stage:\t", "- stage:\r"]) {
    const cwd = cycleDir(`# devcycle state\n${blank}\n- root: /nowhere\n`);
    const { decision, reason } = decideRaw({ cwd, tool_input: { command: "git stash" } });
    assert.equal(decision, "deny", JSON.stringify(blank));
    assert.match(reason, /\(stage: not recorded\)/);
    assert.equal(decideMain(cwd, "git status"), "allow");
  }
  assert.equal(decideMain(cycleDir("# devcycle state\n- root: /nowhere\n"), "git stash"), "allow", "no stage row is no cycle");
  assert.equal(decideMain(cycleDir(stateAt("done")), "git stash"), "allow");
});

test("an empty branch row names no branch, so a pull request typed for another one is asked about (#763)", () => {
  const { cwd } = policyRepo("local-commits-only");
  const file = join(cwd, ".devcycle", "state.md");
  const command = "gh pr create --head=chore/findings";
  assert.equal(under({ cwd })(command), "allow", "control: another branch than the cycle's");
  writeFileSync(file, readFileSync(file, "utf8").replace(/^- branch:.*$/m, "- branch:"));
  assert.equal(under({ cwd })(command), "ask");
});
