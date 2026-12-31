// The git guard in a scratch copy and for harmless reads (#866): which folder a git behind a `cd` or a folder variable
// works in, what passes in a worktree of the cycle's own repository, and the reads an agent may run. Judged in this
// process by `judgeCall`.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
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
  assert.match(judge(`true; cd ${OTHER}; ${DISCARD}`).reason, /follows a `cd` only as the line's first command.*`git -C <dir>`/);
  const shared = judge(`cd ${COPY} && git branch -M feat/thing y`).reason;
  assert.match(shared, /worktree of this repository and shares its branches, so only `checkout <paths>`/);
  assert.doesNotMatch(shared, /git -C/);
});
