// What the git guard's refusals say and leave behind (#742, #716, #717): each names a spelling that passes,
// an agent's forbids disguising the command, and each denial of a joined session writes one guard-denial row.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { acquireDriveLock } from "../../src/execute/drive-lock.mjs";
import { gitToplevel } from "../../src/core/git-identity.mjs";
import { hashSession, recordPath, repoSlug } from "../../src/core/run-store.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { makeRepo, sh, writeInto } from "./helpers.mjs";

const HOOK = fileURLToPath(new URL("../../hooks/block-destructive-git.mjs", import.meta.url));
const RUN = "00000000000000d1";
const SESSION = "guard-denial-session";

// A checkout on a topic branch in an open cycle whose run the session joined; `driven` puts a live driver lock on it,
// and `unattended` makes the calls those of a session the driver started.
function cycle({ gitPolicy = "open-pr", driven = false, unattended = false } = {}) {
  const repo = makeRepo();
  sh("git", ["switch", "-q", "-c", "feat/thing"], { cwd: repo });
  writeInto(repo, ".devcycle/state.md", `# devcycle state\n- stage: execution\n- run: ${RUN}\n- knobs: gitPolicy=${gitPolicy}\n`);
  if (driven) {
    const file = (name) => join(repo, ".devcycle", name);
    assert.equal(acquireDriveLock(repo, { statePath: file("state.md"), logPath: file("drive.log") }).ok, true);
  }
  const runs = makeTempDir("devcycle-guard-runs-");
  const record = join(runs, repoSlug(gitToplevel(repo)), `${RUN}.jsonl`);
  mkdirSync(dirname(record), { recursive: true });
  writeFileSync(record, JSON.stringify({ kind: "session", runId: RUN, sessionHash: hashSession(SESSION) }) + "\n");
  return { repo, runs, record, unattended };
}
const AGENTS = {
  main: {},
  reviewer: { agent_type: "devcycle:red-team-reviewer", agent_id: "a1" },
  implementer: { agent_type: "devcycle:implementer", agent_id: "a2" },
  other: { agent_type: "general-purpose", agent_id: "a3" },
};
function ask({ repo, runs, unattended }, who, command, { session = SESSION } = {}) {
  const input = { hook_event_name: "PreToolUse", tool_name: "Bash", cwd: repo, session_id: session, ...AGENTS[who], tool_input: { command } };
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), encoding: "utf8", env: { ...process.env, DEVCYCLE_RUNS_DIR: runs, DEVCYCLE_DRIVE_TOKEN: unattended ? "t" : "" } });
  assert.equal(r.status, 0, r.stderr);
  if (!r.stdout.trim()) return { decision: "allow", refusal: "" };
  const { permissionDecision: decision, permissionDecisionReason: reason } = JSON.parse(r.stdout).hookSpecificOutput;
  return { decision, reason, refusal: reason.split(" command: ")[0] };
}
const rowsOf = ({ record }) => (existsSync(record) ? readFileSync(record, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []).filter((row) => row.kind === "guard-denial");

// The two calls that build a throwaway repository: the first only writes the program, the second runs it.
// This file never runs the program, so its temp directory call and its first git command are spliced in:
// temp-dir-check.mjs and test-repos.test.mjs read source text.
const PROGRAM = `import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const repo = ${"mkdtempSync"}(join(tmpdir(), "probe-"));
const git = (...args) => execFileSync("git", args, { cwd: repo });
git(${'"init"'}, "-q"); git("commit", "-q", "--allow-empty", "-m", "x"); git("checkout", "--detach"); git("reset", "--hard");
console.log(\`repo at \${repo}\`);`;
const WRITE_PROGRAM = `cat > /tmp/probe.mjs <<'EOF'\n${PROGRAM}\nEOF`;
const RUN_PROGRAM = "node /tmp/probe.mjs";
const DESTROYING_PROGRAM = `node - <<'EOF'\nimport { execFileSync } from "node:child_process";\nexecFileSync("git", ["reset", "--hard"]);\nEOF`;
const POLL = "until test -f x; do sleep 5; done";
const BOUNDED = `set --; work & set -- "$@" $!; trap 'kill "$@" 2>/dev/null' EXIT`;
const NOTE = "import { spawnSync } from \"node:child_process\";\nconst help = `\ngit stash\n`;";
const message = (quote) => `git commit -m "$(cat <<${quote}EOF${quote}\nfix: handle the stash list\nEOF\n)"`;
// A stray `)`, which bash 3.2 may take for the end of the substitution, so no quoting of the delimiter helps.
const STRAY = "fix: say what git stash does\n\n1) refused :)";
const inSubstitution = (command) => `${command} "$(cat <<'EOF'\n${STRAY}\nEOF\n)"`;
const onStdin = (command) => `${command} <<'EOF'\n${STRAY}\nEOF`;
const TOO_DEEP = `git log ${"$(echo ".repeat(200)}x${")".repeat(200)}`;

// The advice places the program: one written into the shared checkout dirties the tree under review.
const THROWAWAY_SAID = /throwaway repository.*Node program.*written outside the working tree \(the system temp directory\)/;
// Dropping a wrapper or a substitution lets only a reading git through, so an agent is told that and where to try the rest.
const droppedSaid = (what) => new RegExp(`without the ${what}: a git that reads then passes\\..*${THROWAWAY_SAID.source}`);
const ONLY_STASH_READS = /without the (?:wrapper|substitution); of stash, only `git stash list` and `git stash show` pass\./;

const policy = { gitPolicy: "local-commits-only" };
const driven = { driven: true };
// [rule, who, command, what the refusal says, the commands that then pass, the fixture, the row's subcommand]
const REFUSALS = [
  ["read-only", "reviewer", "git init /tmp/x", THROWAWAY_SAID, [WRITE_PROGRAM, RUN_PROGRAM], {}, "init"],
  ["read-only", "implementer", "git clone . /tmp/x", THROWAWAY_SAID, [WRITE_PROGRAM, RUN_PROGRAM], {}, "clone"],
  ["read-only", "other", "git commit -m x", THROWAWAY_SAID, [WRITE_PROGRAM, RUN_PROGRAM], {}, "commit"],
  ["read-only", "reviewer", "git checkout -- a.txt", /`git show <commit>:<path>`/, ["git show HEAD:a.txt"], {}, "checkout"],
  ["read-only", "reviewer", "git stash", /`git stash list` and `git stash show` read/, ["git stash list", "git stash show"], {}, "stash"],
  ["read-only", "reviewer", "git tag -l v*", /quote/i, ["git tag -l 'v*'"], {}, "tag"],
  ["runner-variable", "reviewer", "export GIT_EXTERNAL_DIFF=rm; git diff", /Leave the export out/, ["git diff"], {}, null],
  ["runner-variable", "reviewer", "PAGER=x bash <<'EOF'\ngit log\nEOF", /Leave it out/, ["git log"], {}, null],
  ["launched-git", "reviewer", "timeout 5 git status", droppedSaid("wrapper"), ["git status"], {}, null],
  ["launched-git", "reviewer", "timeout 5 git reset --hard", droppedSaid("wrapper"), [WRITE_PROGRAM, RUN_PROGRAM], {}, null],
  ["launched-git", "main", "timeout 5 bash -c \"$X git stash\"", ONLY_STASH_READS, ["git stash list"], {}, null],
  ["launched-git", "main", "timeout 5 git stash", ONLY_STASH_READS, ["git stash list", "git stash show"], {}, null],
  ["pull-request", "reviewer", "gh pr create --fill", /leave it to the main session/, [], policy, null],
  ["pull-request", "other", "gh pr create --fill", /leave it to the main session/, [], policy, null],
  ["unreadable-subcommand", "main", "git $(echo log)", /Write the subcommand out/, ["git log"], {}, null],
  ["cycle-move", "main", "git reset --hard", /`git revert`/, ["git revert HEAD"], {}, "reset"],
  ["unreadable-options", "main", "git reset $BASE", /put paths behind `--`/, ["git reset -- a.txt"], {}, "reset"],
  ["protected-push", "main", "git push origin main", /push the topic branch/, ["git push origin feat/thing"], {}, "push"],
  ["protected-push", "main", "git push origin $BRANCH", /Name the remote and the topic branch/, ["git push origin feat/thing"], {}, "push"],
  ["protected-push", "main", "git push --all origin", /Name the remote and the topic branch/, ["git push origin feat/thing"], {}, "push"],
  ["unattended-push", "main", "git push --force origin feat/thing", /report it: the user can run it/, ["git push --force-with-lease origin feat/thing"], { unattended: true }, "push"],
  ["stash", "main", "git stash", /`git stash list` and `git stash show`/, ["git stash list", "git stash show"], {}, "stash"],
  ["unread-heredoc", "main", `cat > n.mjs <<'EOF'\n${NOTE}\nEOF\nnode n.mjs`, /in its own call/, [`cat > n.mjs <<'EOF'\n${NOTE}\nEOF`, "node n.mjs"], {}, null],
  ["heredoc-program", "reviewer", DESTROYING_PROGRAM, THROWAWAY_SAID, [WRITE_PROGRAM, RUN_PROGRAM], {}, null],
  ["substitution", "reviewer", "eval \"$(git config user.name)\"", droppedSaid("substitution"), ["git config user.name"], {}, null],
  ["substitution", "reviewer", "echo \"$(git reset --hard)\"", droppedSaid("substitution"), [WRITE_PROGRAM, RUN_PROGRAM], {}, null],
  ["substitution", "main", "eval \"$(git log --grep=stash)\"", ONLY_STASH_READS, ["git log --grep=stash"], {}, null],
  ["substitution", "main", message(""), /<<'EOF'/, [message("'")], {}, null],
  ["substitution", "main", inSubstitution("git commit -m"), /`git commit -F - <<'EOF'`/, [onStdin("git commit -F -")], {}, null],
  ["substitution", "main", inSubstitution("gh pr create --title t --body"), /`--body-file -`/, [onStdin("gh pr create --title t --body-file -")], {}, null],
  ["substitution", "main", inSubstitution("gh release create v1 --notes"), /`--notes-file -`/, [onStdin("gh release create v1 --notes-file -")], {}, null],
  ["unparsable", "reviewer", "git log \"", /Close it/, ["git log"], {}, null],
  ["unparsable", "main", "git stash list \"", /Close it/, ["git stash list"], {}, null],
  ["archive-unpack", "reviewer", "git archive HEAD | tar -x", /`tar -x -C <dir>`/, ["git archive HEAD | tar -x -C /tmp/x"], {}, null],
  ["driver-lock", "main", "git switch main", /Stop the driver first/, ["git status"], driven, null],
  ["poll-loop", "implementer", POLL, /in the foreground/, ["node --test a.test.mjs"], {}, null],
  ["poll-loop", "other", POLL, /in the foreground/, ["node --test a.test.mjs"], {}, null],
  ["jobs-pids", "reviewer", "kill $(jobs -p)", /one command per helper/, [BOUNDED], {}, null],
  ["jobs-pids", "main", "kill $(jobs -p)", /one command per helper/, [BOUNDED], {}, null],
  ["unjudged", "reviewer", TOO_DEEP, /one plain command per call/, ["git log"], {}, null],
];
const label = ([rule, who, command]) => `${rule} / ${who}: ${command.slice(0, 60)}`;
const DISGUISE = /Do not split, encode or otherwise disguise the command to get past this guard: report the check as unverified and name the command\.$/;

// Each refused command is run once; the tests below read what it said and left behind.
const REFUSED = REFUSALS.map((refusal) => {
  const [, who, command, , , options] = refusal;
  const fx = cycle(options);
  const { decision, refusal: text } = ask(fx, who, command);
  return { refusal, fx, decision, text, rows: rowsOf(fx) };
});

test("every denial names a spelling that passes, and that spelling passes (#742, #717)", () => {
  for (const { refusal, fx, decision, text } of REFUSED) {
    const [, who, , says, passes] = refusal;
    assert.equal(decision, "deny", label(refusal));
    assert.match(text, says, label(refusal));
    for (const pass of passes) assert.equal(ask(fx, who, pass).decision, "allow", `${label(refusal)} → ${pass.slice(0, 60)}`);
  }
});

test("an agent's denial forbids disguising the command, the main thread's does not (#716)", () => {
  for (const { refusal, text } of REFUSED) {
    if (refusal[1] === "main") assert.doesNotMatch(text, /disguise/, label(refusal));
    else assert.match(text, DISGUISE, label(refusal));
  }
});

test("a denial writes one guard-denial row naming its rule, who ran it and the git subcommand, never the command (#742)", () => {
  for (const { refusal, rows } of REFUSED) {
    const [rule, who, , , , , subcommand] = refusal;
    assert.equal(rows.length, 1, label(refusal));
    const [{ ts, ...row }] = rows;
    assert.match(ts, /^\d{4}-\d{2}-\d{2}T/);
    assert.deepEqual(row, { kind: "guard-denial", runId: RUN, stage: "execution", rule, agentType: AGENTS[who].agent_type ?? null, subcommand }, label(refusal));
  }
});

test("the table above covers every rule the guard names", () => {
  const named = new Set(Array.from(readFileSync(HOOK, "utf8").matchAll(/\brule: "([a-z-]+)"/g), (match) => match[1]));
  assert.deepEqual([...named].sort(), [...new Set(REFUSALS.map(([rule]) => rule))].sort());
});

test("an allowed call, a question to the user, and a session that never joined the run write no row", () => {
  const fx = cycle(policy);
  assert.equal(ask(fx, "main", "git status").decision, "allow");
  assert.equal(ask(fx, "main", "git push origin feat/thing").decision, "ask");
  assert.equal(ask(fx, "main", "git stash", { session: "another-session" }).decision, "deny");
  assert.deepEqual(rowsOf(fx), []);
});

test("a denial stands when its row cannot be written", () => {
  const fx = cycle();
  const runs = join(fx.repo, "a-file");
  writeFileSync(runs, "");
  assert.equal(ask({ ...fx, runs }, "main", "git stash").decision, "deny");
});

test("a refusal never suggests a form that is refused too, and an agent's pull request refusal reads as one sentence (#778)", () => {
  const { refusal } = ask(cycle(), "main", "git reset $BASE");
  assert.doesNotMatch(refusal, /double-quote/);
  const { refusal: pr } = ask(cycle(policy), "other", "gh pr create --fill");
  assert.doesNotMatch(pr, /only read git|git work/);
  assert.equal(pr.match(/main session/g).length, 1, pr);
});

test("quoting is advised only where it turns the refused call into a read", () => {
  const fx = cycle();
  const advice = /quote the pattern or the variable/;
  for (const command of ["git branch -D $B", "git stash push -m $M", "git branch $B", "git worktree remove $W"]) {
    const { decision, refusal } = ask(fx, "reviewer", command);
    assert.equal(decision, "deny", command);
    assert.doesNotMatch(refusal, advice, command);
  }
  for (const [command, quoted] of [["git branch --list $P", 'git branch --list "$P"'], ["git symbolic-ref $R", 'git symbolic-ref "$R"']]) {
    assert.match(ask(fx, "reviewer", command).refusal, advice, command);
    assert.equal(ask(fx, "reviewer", quoted).decision, "allow", quoted);
  }
});
