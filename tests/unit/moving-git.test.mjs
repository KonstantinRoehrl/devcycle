// hooks/lib/moving-git.mjs (#732): which git commands move a branch or destroy uncommitted work. Each
// table pairs the forms in the set with their closest harmless spelling.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { gitInit } from "./helpers.mjs";
import { DECIDING_OPTION, movesOrDestroys, movesTheCheckout } from "../../hooks/lib/moving-git.mjs";

const ON_DISK = new Set(["a.txt", "docs", "."]);
const split = (command) => command.split(" ").slice(1);
const inSet = (command) => { const [sub, ...args] = split(command); return movesOrDestroys(sub, args, (word) => ON_DISK.has(word)); };
const locked = (command) => { const [sub, ...args] = split(command); return movesTheCheckout(sub, args); };
const expectAll = (want, ask, commands) => assert.deepEqual(commands.filter((command) => ask(command) !== want), [], `expected ${want} for each of these`);

test("a reset is in the set when it moves HEAD or the tree, not when it only unstages", () => {
  expectAll(true, inSet, ["git reset --hard", "git reset --hard HEAD~3", "git reset --har", "git reset --merge", "git reset --keep x", "git reset HEAD~1", "git reset main",
    "git reset --soft HEAD~1", "git reset HEAD~1 --"]);
  expectAll(false, inSet, ["git reset", "git reset -q", "git reset HEAD", "git reset @", "git reset HEAD a.txt", "git reset a.txt", "git reset -- gone.txt", "git reset main -- a.txt",
    "git reset --soft HEAD"]);
});

test("a lone reset word the shell can only fill with paths unstages, and one that may name a commit does not", () => {
  expectAll(false, inSet, ["git reset src/*.ts", "git reset app/[id]/page.tsx", "git reset src/a?.ts", "git reset ~/x"]);
  expectAll(true, inSet, ["git reset --soft src/*.ts", "git reset --hard src/*.ts", "git reset :/fix*", "git reset HEAD^{/wip*}", "git reset @{push}[0]", "git reset HEAD~1"]);
});

test("a checkout is in the set when it overwrites files or forces, not when it changes or creates a branch", () => {
  expectAll(true, inSet, ["git checkout -- .", "git checkout .", "git checkout a.txt", "git checkout docs", "git checkout main a.txt", "git checkout -f main", "git checkout -qf main",
    "git checkout --force main", "git checkout -B x", "git checkout -m main", "git checkout -p", "git checkout --theirs gone.txt", "git checkout *.txt", "git checkout :/", "git checkout ~/x", "git checkout docs/{a,b}"]);
  expectAll(false, inSet, ["git checkout main", "git checkout main --", "git checkout -", "git checkout -b y", "git checkout -b y origin/dev", "git checkout -bfoo", "git checkout --track origin/x",
    "git checkout --detach", "git checkout"]);
});

test("a value joined to a long option hides no checkout or switch that discards, and --conflict merges as --merge does", () => {
  expectAll(true, inSet, ["git switch --force-create=topic HEAD~3", "git switch --force-cr=topic HEAD~3", "git checkout --pathspec-from-file=list", "git checkout --pathspec-fr=list",
    "git checkout --conflict=diff3 main", "git checkout --c=diff3 main", "git switch --conflict=diff3 main", "git switch --conflict diff3 main"]);
  expectAll(false, inSet, ["git switch --create=topic HEAD~3", "git switch --track=direct origin/x", "git checkout --track=direct origin/x", "git checkout --orphan=topic"]);
});

test("a short option's joined value is read as a value, so it takes no word that follows", () => {
  expectAll(true, inSet, ["git commit -minit --amend", "git commit -amtest --amend", "git commit -Sm --amend", "git checkout -Btopic", "git switch -Ctopic"]);
  expectAll(false, inSet, ["git commit -minit", "git commit -am --amend", "git checkout -bfoo", "git switch -ctopic"]);
  expectAll(true, locked, ["git pull -qr", "git pull -rmerges"]);
  expectAll(false, locked, ["git pull -Xtheirs", "git pull -srecursive"]);
});

test("switch, restore and clean are in the set only where they discard", () => {
  expectAll(true, inSet, ["git switch -f main", "git switch --discard-changes main", "git switch -C x", "git switch -m main", "git restore .", "git restore gone.txt", "git restore --staged --worktree a.txt",
    "git restore -SW a.txt", "git restore -s HEAD a.txt", "git clean -fdx", "git clean -f", "git clean -d", "git clean -n --no-dry-run", "git clean -n --exclude=keep --no-dry-run",
    "git clean --dry-run=x"]);
  expectAll(false, inSet, ["git switch main", "git switch -c y origin/dev", "git switch -", "git restore --staged a.txt", "git restore -S .", "git clean -n", "git clean -nd", "git clean --dry-run",
    "git clean --exclude=keep -n"]);
});

test("commit, branch and rm are in the set only where they rewrite or delete", () => {
  expectAll(true, inSet, ["git commit --amend", "git commit -m x --amend", "git commit --am --no-edit", "git branch -D x", "git branch -f topic HEAD~2", "git branch -d --force x", "git branch -M x",
    "git branch -C a b", "git rm a.txt", "git rm -rf ."]);
  expectAll(false, inSet, ["git commit -m x", "git commit -m --amend", "git commit -am x", "git commit -- --amend", "git branch x", "git branch -d x", "git branch -m x", "git branch -vv", "git branch --format=x",
    "git branch -u origin/Dev", "git rm --cached a.txt", "git rm -n a.txt"]);
});

test("a rebase, pull or merge is in the set only with --autostash, and the plumbing that writes always is", () => {
  expectAll(true, inSet, ["git rebase --autostash main", "git pull --rebase --autostash", "git merge --autostash main", "git merge --au main", "git pull --au", "git update-ref refs/heads/x HEAD",
    "git read-tree -u --reset HEAD", "git checkout-index -f -a"]);
  expectAll(false, inSet, ["git rebase main", "git rebase --continue", "git rebase --autosquash main", "git rebase --no-autostash main", "git pull", "git pull --rebase", "git pull --all", "git merge main",
    "git merge --abort", "git status", "git constructor"]);
});

test("every subcommand whose options decide names one that puts it in the set", () => {
  assert.deepEqual(Object.keys(DECIDING_OPTION).sort(), ["branch", "checkout", "clean", "commit", "merge", "pull", "rebase", "reset", "restore", "rm", "switch"]);
  for (const [sub, option] of Object.entries(DECIDING_OPTION)) assert.ok(movesOrDestroys(sub, [option], () => false), `${sub} ${option}`);
});

test("a driver's lock also holds back every switch, checkout and rebase, a rebasing pull included", () => {
  expectAll(true, locked, ["git switch x", "git checkout main", "git checkout -b y", "git rebase main", "git rebase --continue", "git pull --rebase", "git pull -r", "git pull --reb=merges"]);
  expectAll(false, locked, ["git pull", "git pull --no-rebase", "git pull --rebase=false", "git commit -m x", "git status"]);
});

test("a reset in patch mode changes only the index, and --no-patch or --no-cached undoes the harmless form", () => {
  expectAll(false, inSet, ["git reset -p", "git reset -p HEAD~1", "git reset -qp main", "git reset --patch HEAD~1", "git reset --patc main -- a.txt"]);
  expectAll(true, inSet, ["git reset -p --no-patch HEAD~1", "git reset --patch --hard HEAD~1", "git rm --cached --no-cached a.txt", "git rm -n --no-dry-run a.txt"]);
});

test("git itself keeps HEAD and the file where those forms are left out of the set, and not where they are in it", () => {
  const dir = makeTempDir("devcycle-moving-git-");
  const git = (...args) => spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8", input: "" });
  gitInit(dir, ["-b", "main"]);
  for (const text of ["a", "b"]) {
    writeFileSync(join(dir, "a.txt"), text);
    git("add", "a.txt");
    git("commit", "-qm", text);
  }
  const head = () => git("rev-parse", "HEAD").stdout;
  const tip = head();
  git("reset", "-p", "HEAD~1");
  git("reset", "--patch", "HEAD~1");
  assert.equal(head(), tip);
  git("reset", "-p", "--no-patch", "HEAD~1");
  assert.notEqual(head(), tip);
  git("rm", "-qf", "--cached", "--no-cached", "a.txt");
  assert.equal(existsSync(join(dir, "a.txt")), false);
});
