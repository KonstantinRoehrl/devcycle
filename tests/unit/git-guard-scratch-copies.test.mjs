// The git guard in a scratch copy and for harmless reads (#866): which folder a git behind a `cd` or a folder variable
// works in, what passes in a worktree of the cycle's own repository, and the reads an agent may run. Judged in this
// process by `judgeCall`.
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, symlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { judgeCall } from "../../hooks/block-destructive-git.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import platform from "../../workflows/lib/platform.js";
import { gitInit, makeRepo, sh, writeInto } from "./helpers.mjs";

// A path inside command text is the one a POSIX shell reads: forward slashes.
const { toPosixPath } = platform;

// The cycle's checkout, another repository and a worktree of the cycle's own one.
const CYCLE = toPosixPath(makeRepo());
sh("git", ["switch", "-q", "-c", "feat/thing"], { cwd: CYCLE });
writeInto(CYCLE, ".devcycle/state.md", "# devcycle state\n- stage: execution\n- knobs: gitPolicy=open-pr\n");
mkdirSync(join(CYCLE, "sub"));
const OTHER = toPosixPath(makeRepo());
const SCRATCH = toPosixPath(makeTempDir("git-guard-scratch-"));
const COPY = `${SCRATCH}/copy`;
sh("git", ["worktree", "add", "-q", "--detach", COPY], { cwd: CYCLE });
mkdirSync(join(SCRATCH, "plain"));
writeInto(SCRATCH, "afile", "");
// A repository named as the cycle's checkout is, beside a folder that does not exist.
mkdirSync(join(SCRATCH, basename(CYCLE)));
gitInit(join(SCRATCH, basename(CYCLE)));

const AGENT = "devcycle:implementer";
const judge = (command, agent) =>
  judgeCall({ cwd: CYCLE, tool_input: { command }, ...(agent && { agent_type: agent, agent_id: "a1" }) }, {});
// Every command whose verdict is not `decision`, so one failure names them all. A guard that fails on a command denies it
// too, which is no verdict.
const others = (decision, commands, agent) => commands.filter((command) => {
  const verdict = judge(command, agent);
  return verdict.decision !== decision || verdict.rule === "unjudged";
});
const DISCARD = "git checkout -q .";

test("a git behind a leading cd is judged in the folder the cd names (#866)", () => {
  assert.deepEqual(others("allow", [
    `cd ${OTHER} && ${DISCARD}`, `cd ${OTHER}; ${DISCARD}`, `cd "${OTHER}"\n${DISCARD}`, `cd ${OTHER} && git reset --hard HEAD~1`, `cd ${OTHER}; sleep 1 & ${DISCARD}`,
    `S=${SCRATCH}; cd $S/copy && ${DISCARD}`, `S=${SCRATCH}\ncd "$S"/copy\n(${DISCARD})`, `S=${SCRATCH} && R=\${S}/copy; cd "$R"; for i in 1 2; do ${DISCARD}; done`,
    `cd ${SCRATCH} && git -C copy checkout -q .`, `cd ${COPY} && python3 - <<'E'\nimport os\nos.chdir("x") # cd\nE\n${DISCARD}`,
  ]), []);
});

test("a cd is not followed where the git may still run in the cycle's checkout (#866)", () => {
  const conditional = [`cd ${OTHER} || ${DISCARD}`, `true; cd ${OTHER}; ${DISCARD}`, `false && cd ${OTHER}; ${DISCARD}`, `if true; then cd ${OTHER}; fi; ${DISCARD}`];
  const elsewhere = [`cd ${OTHER} | ${DISCARD}`, `cd ${OTHER} & ${DISCARD}`, `cd ${OTHER} && sleep 1 & ${DISCARD}`, `cd ${OTHER} && { sleep 1; } & ${DISCARD}`, `(cd ${OTHER} && ls); ${DISCARD}`];
  const unknown = [`cd ${SCRATCH}/missing; ${DISCARD}`, `cd ${SCRATCH}/missing; git -C ../${basename(CYCLE)} checkout -q .`, `mkdir -p ${SCRATCH}/new; cd ${SCRATCH}/new; ${DISCARD}`, `cd ../x; ${DISCARD}`, `cd ~/x; ${DISCARD}`, `cd $X; ${DISCARD}`, `cd ${SCRATCH}/plain; ${DISCARD}`];
  const back = [`cd ${CYCLE}`, "cd -", `pushd ${CYCLE}`, "popd", `'cd' ${CYCLE}`, `C=cd; $C ${CYCLE}`, "eval \"$X\"", ". ./x.sh", "source x.sh", `trap "cd ${CYCLE}" DEBUG`].map((move) => `cd ${OTHER}; ${move}; ${DISCARD}`);
  const named = [`cd ${CYCLE}/sub; ${DISCARD}`, `cd ${OTHER} && git -C ${CYCLE} checkout .`, `cd ${OTHER} && GIT_DIR=${CYCLE}/.git git reset --hard`, `cd ${OTHER} && git --work-tree=${CYCLE} checkout .`,
    `cd ${OTHER} && git -c core.worktree=${CYCLE} checkout .`];
  const launched = [`cd ${OTHER} && env -C ${CYCLE} ${DISCARD}`, `cd ${OTHER} && env -C ${CYCLE} sh -c '${DISCARD}'`, `cd ${OTHER}; env -C ${CYCLE} bash <<'E'\n${DISCARD}\nE`, `cd ${OTHER}; find ${CYCLE} -execdir ${DISCARD} \\;`];
  const before = [`F=$(${DISCARD}); cd ${OTHER}`, `F=$(ln -s ${CYCLE} ${SCRATCH}/new); cd ${OTHER}; ${DISCARD}`, `IFS=/; S=${dirname(OTHER)}; cd $S; ${DISCARD}`];
  assert.deepEqual(others("deny", [...conditional, ...elsewhere, ...unknown, ...back, ...named, ...launched, ...before]), []);
});

test("in a worktree of the cycle's repository only a git that touches files passes (#866)", () => {
  const there = (git) => [`cd ${COPY} && git ${git}`, `S=${COPY}; git -C $S ${git}`];
  assert.deepEqual(others("allow", ["checkout -q HEAD -- f", "checkout HEAD f", "restore .", "clean -fdq", "rm -q f", "reset -q --hard", "reset --hard HEAD"].flatMap(there)), []);
  assert.deepEqual(others("deny", ["checkout -B feat/thing", "checkout -f feat/thing", "checkout $F -- f", "reset --hard HEAD~1", "commit --amend -m x", "branch -M feat/thing y", "branch -D feat/thing",
    "update-ref refs/heads/feat/thing HEAD", "stash"].flatMap(there)), []);
  assert.deepEqual(others("deny", [`cd ${CYCLE}/.git && git update-ref refs/heads/feat/thing HEAD`]), []);
  // Another repository holds none of the cycle's branches.
  assert.deepEqual(others("allow", [`cd ${OTHER} && git branch -D x`, `S=${OTHER}; git -C $S commit --amend -m x`]), []);
});

test("git -C reads a folder variable the line sets once, in front, and never changes (#866)", () => {
  const read = "git -C $S/copy checkout -q .";
  assert.deepEqual(others("allow", [`S=${SCRATCH}; ${read}`, `S=${SCRATCH}; git -C "$S/copy" checkout -q .`, `F=$(cat x); S=${SCRATCH}\nR=$S/copy\nls; git -C "$R" clean -fd`]), []);
  const changed = [`S=${CYCLE}`, `S+=/x`, "read S", "unset S", `export S=${CYCLE}`, `printf -v S %s ${CYCLE}`, "eval \"$X\""].map((change) => `S=${SCRATCH}; ${change}; ${read}`);
  const unset = [read, `true && S=${SCRATCH}; ${read}`, `S=${SCRATCH} | cat; ${read}`, `S=${SCRATCH}; for S in ${CYCLE}; do git -C $S checkout .; done`, `S=${SCRATCH}; sh -c 'git -C "$S" checkout .'`];
  const other = [`S=${CYCLE}; git -C $S checkout .`, `IFS=/; S=${SCRATCH}; ${read}`, `S=${SCRATCH}; git -C "$S"x checkout .`, `S=${SCRATCH}; git -C $S:h checkout .`, `RANDOM=${OTHER}; git -C $RANDOM checkout .`, `PWD=${OTHER}; cd ${CYCLE}; git -C $PWD checkout .`];
  assert.deepEqual(others("deny", [...changed, ...unset, ...other]), []);
});

test("a refusal names the spelling that works, and none for a branch the worktrees share (#866)", () => {
  // What the guard has not established it does not claim, and `git -C` is advised for another repository alone.
  for (const command of [`true; cd ${OTHER}; ${DISCARD}`, `true; cd ${COPY} && git update-ref refs/heads/feat/thing HEAD`, `cd ${CYCLE} && git reset --hard`, `cd sub && ${DISCARD}`, "git commit --amend -m \"cd x\""]) {
    const { reason } = judge(command);
    assert.match(reason, /For another repository, not a worktree of this one, name it with `git -C <dir>`/, command);
    assert.doesNotMatch(reason, /follows a `cd`/, command);
  }
  const filled = judge(`S=${COPY}; git -C $S checkout "$X" dev feat/thing`).reason;
  assert.match(filled, /a path the shell fills in goes behind `--`/);
  assert.doesNotMatch(filled, /double-quote/);
  const shared = judge(`cd ${COPY} && git branch -M feat/thing y`).reason;
  assert.match(shared, /worktree of this repository and shares its branches, so only `checkout <paths>`/);
  assert.doesNotMatch(shared, /git -C/);
});

test("an agent may list a remote, check a name and pack a tar into a file (#866)", () => {
  assert.deepEqual(others("allow", [
    "git archive -o /tmp/a.tar HEAD", "git archive HEAD src -o \"$T/a.tar.gz\"", "git archive --format=tar -o /tmp/a.tgz HEAD",
    "git ls-remote", "git ls-remote origin", "git ls-remote --heads origin main", "git ls-remote --tags --refs --sort=-version:refname origin 'v1*'",
    "git check-ref-format --branch x", "git check-ref-format --allow-onelevel x",
  ], AGENT), []);
  assert.deepEqual(others("deny", [
    "git archive -o f HEAD", "git archive -o a.zip HEAD", "git archive -o a.tar.evil HEAD", "git archive -o $T HEAD", "git archive -o a.tar --remote=. --exec=x HEAD", "git archive --format=evil -o a.tar HEAD",
    "git archive -o a.tar HEAD; tar -xf a.tar", "git -c tar.tar.gz.command=x archive -o a.tar.gz HEAD",
    "git ls-remote --upload-pack=x origin", "git ls-remote --upload-pack x origin", "git ls-remote --upl=x origin", "git ls-remote --exec=x origin", "git ls-remote -o x origin", "git ls-remote ./x", "git ls-remote 'ext::sh -c x'",
    "git ls-remote $R", "git ls-remote -- --exec=x", "git -c x.y=z ls-remote origin", "GIT_SSH_COMMAND=x git ls-remote origin", "git init x", "git fetch",
  ], AGENT), []);
});

test("in a shared worktree no word the shell fills in may be an option of checkout (#866)", () => {
  const there = (git) => [`S=${COPY}; X=-B; git -C $S ${git}`, `X=-B; cd ${COPY} && git ${git}`];
  assert.deepEqual(others("deny", ['checkout "$X" dev feat/thing~1', 'checkout -q "${X}" dev feat/thing~1', 'checkout "$(echo -B)" dev feat/thing~1', "checkout `echo -B` dev feat/thing~1", "checkout $'-B' dev feat/thing~1", 'checkout HEAD "$f"'].flatMap(there)), []);
  assert.deepEqual(others("allow", ['checkout -q HEAD -- "$f"', 'checkout -- "$(cat x)"', "checkout HEAD src/*.js", 'checkout HEAD "a b.txt"', 'checkout -q HEAD -- f >"$LOG" 2>&1', 'restore "$f"', 'clean -fdq "$d"'].flatMap(there)), []);
});

test("a name is only read as $S or ${S}: any other expansion may assign it (#866)", () => {
  const read = "git -C $S/copy checkout -q .";
  const assigned = [`: \${S::=${CYCLE}};`, `: "\${S::=${CYCLE}}";`, `: <<E\n\${S::=${CYCLE}}\nE\n`].map((change) => `S=${SCRATCH}; ${change} ${read}`);
  assert.deepEqual(others("deny", assigned), []);
  assert.deepEqual(others("allow", [`S=${SCRATCH}; echo $S "\${S}"; ${read}`, `S=${SCRATCH}; cat <<E\n$S \${S}/x\nE\n${read}`]), []);
});

// Only a case-insensitive disk finds a path under another spelling.
const NAME = basename(CYCLE);
const RECASED = `${dirname(CYCLE)}/${NAME === NAME.toUpperCase() ? NAME.toLowerCase() : NAME.toUpperCase()}`;
test("the cycle's checkout is itself under another letter case (#866)", { skip: !existsSync(RECASED) && "the disk is case-sensitive" }, () => {
  assert.deepEqual(others("deny", [
    `cd ${RECASED} && ${DISCARD}`, `cd ${RECASED} && git reset -q --hard`, `cd ${RECASED} && git clean -ffdx`, `S=${RECASED}; git -C $S checkout -q .`, `git -C ${RECASED} checkout -q .`,
    `cd ${RECASED}/sub; ${DISCARD}`,
  ]), []);
});

// From the cycle's checkout this names it, and from a folder in SCRATCH another repository.
const SIBLING = `git -C ../${basename(CYCLE)} checkout -q .`;
test("a cd into a file is not followed, since it fails (#866)", () => {
  assert.deepEqual(others("deny", [`cd ${SCRATCH}/afile; ${SIBLING}`, `S=${SCRATCH}; cd $S/afile; ${SIBLING}`, `cd ${SCRATCH}/afile/; ${SIBLING}`]), []);
});

const UNLOCKABLE = process.platform === "win32" || process.getuid() === 0;
test("a cd into a folder without search permission is not followed (#866)", { skip: UNLOCKABLE && "no permission bit stops this user" }, () => {
  const locked = join(SCRATCH, "locked");
  mkdirSync(locked);
  chmodSync(locked, 0o600);
  try {
    assert.deepEqual(others("deny", [`cd ${toPosixPath(locked)}; ${SIBLING}`]), []);
  } finally {
    chmodSync(locked, 0o700);
  }
});

// Two links: one in the other repository that points into the cycle's checkout, one in the checkout that points out.
const WINDOWS = process.platform === "win32" && "Windows reads `..` from the text, and a link there needs a privilege";
const INTO = `${OTHER}/into`;
const OUT = `${CYCLE}/out`;
if (!WINDOWS) {
  writeInto(CYCLE, "f", "");
  mkdirSync(join(OTHER, "sub"));
  symlinkSync(`${CYCLE}/sub`, INTO);
  symlinkSync(`${OTHER}/sub`, OUT);
}

test("behind a link into the cycle's checkout, `..` is read on disk as git reads it (#866)", { skip: WINDOWS }, () => {
  assert.deepEqual(others("deny", [
    `cd ${INTO}; git -C .. checkout -q .`, `cd ${INTO} && git -C .. checkout -q .`, `cd ${INTO} && git -C .. reset -q --hard`, `cd ${INTO} && git -C .. checkout -q f`,
    `S=${INTO}; git -C $S/.. checkout -q .`, `S=${INTO}; git -C "$S/.." clean -fdq`, `S=${INTO}; cd $S; git -C .. checkout -q .`, `S=${INTO}; cd $S && git -C . -C .. checkout -q .`,
    `git -C ${INTO}/.. checkout -q .`, `git -C ${INTO} -C .. checkout -q .`,
    // A git the guard frees nothing for is read behind the `cd` all the same, and so is one on a line it does not follow.
    `cd ${INTO}; git --no-pager -C .. checkout -q .`, `cd ${INTO}; env git -C .. checkout -q .`, `cd ${INTO}; git -C .. checkout -q .; source x.sh`, `PATH=/x; cd ${INTO}; git -C .. checkout -q .`,
    `cd ${INTO}/; git checkout -q .`,
    // Where a `cd` may leave the shell counts wherever it stands and however it is written.
    `cd ${INTO} 2>/dev/null && git -C .. checkout -q .`, `cd -P ${INTO}; git -C .. checkout -q .`, `pushd ${INTO}; git -C .. checkout -q .`, `true; cd ${INTO}; git -C .. checkout -q .`,
    `if true; then cd ${INTO}; fi; git -C .. checkout -q .`,
  ]), []);
});

test("a cd through `..` is judged both where the text and where the disk puts it (#866)", { skip: WINDOWS }, () => {
  assert.deepEqual(others("deny", [
    // The shell takes the `..` from the text, and stays in the cycle's checkout.
    `cd ${OUT}/..; ${DISCARD}`, `cd ${OUT}/.. && git -C . checkout -q .`, `S=${OUT}; cd $S/..; ${DISCARD}`, `S=${CYCLE}/out/..; cd $S; ${DISCARD}`,
    // Under `set -P` or zsh's `chaseLinks` it takes the `..` from the disk, and lands in it.
    `cd ${INTO}/..; ${DISCARD}`, `S=${INTO}; cd $S/..; ${DISCARD}`,
  ]), []);
  // git itself takes `-C` from the disk: these work in the other repository.
  assert.deepEqual(others("allow", [`git -C ${OUT}/.. checkout -q .`, `S=${OUT}; git -C $S/.. checkout -q .`, `cd ${OUT}; git -C .. checkout -q .`, `cd ${OUT} && ${DISCARD}`]), []);
});

// The guard reads no typed program (#866). Read as calls of git, the first two ran a hard reset.
test("an agent's typed program that calls git is refused (#866)", () => {
  assert.deepEqual(others("deny", [
    String.raw`python3 -c "import subprocess,os; print('subprocess.run([\"git\",\"log\",' + str(os.system(\"git reset -q --hard\")) + '])')"`,
    String.raw`node -e "console.log('execFileSync(\"git\",[\"log\",' + require(\"child_process\").execSync(\"git reset -q --hard\") + '])')"`,
    `node -e 'require("child_process").execFileSync("git",["log"])'`,
  ], AGENT), []);
});

