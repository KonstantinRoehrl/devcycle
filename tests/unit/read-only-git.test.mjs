// hooks/lib/read-only-git.mjs: which git subcommands, with which options, only read (#677).
import test from "node:test";
import assert from "node:assert/strict";
import { isGitCommand, onlyReads } from "../../hooks/lib/read-only-git.mjs";

const reads = (line) => {
  const [sub, ...args] = line.split(" ").filter(Boolean);
  return onlyReads(sub, args);
};

test("a listing, a query and an archive to standard output only read", () => {
  for (const line of [
    "status", "check-ignore -v foo", "show-ref --verify refs/heads/main",
    "branch", "branch --show-current", "branch -a", "branch -avv", "branch -a --contains abc", "branch --list dev x*", "branch -r --merged origin/dev",
    "branch --sort -committerdate", "branch --format=%(refname)",
    "tag", "tag -l v0.4*", "tag -n3", "tag --sort=-v:refname", "tag --points-at HEAD",
    "worktree list", "worktree list --porcelain -z",
    "archive HEAD", "archive --format=tar --prefix=a/ HEAD src", "archive --format tar.gz -9 HEAD",
  ]) assert.equal(reads(line), true, line);
});

test("the same subcommands do not only read once a word creates, moves, deletes, writes a file or runs a command", () => {
  for (const line of [
    "reset --hard", "stash", "add x",
    "branch x", "branch -D x", "branch -av x", "branch --show-current x", "branch --delete --list x", "branch --set-upstream-to=o/x", "branch -m a b", "branch --sort refname x",
    "tag v1", "tag -d v1", "tag -l -d v1", "tag -a v1", "tag -v v1", "tag -f v1",
    "worktree", "worktree add x", "worktree remove x", "worktree prune", "worktree list x",
    "archive -o f HEAD", "archive -of HEAD", "archive --output=f HEAD", "archive --remote=x HEAD", "archive --exec=x HEAD", "archive --format=evil HEAD", "archive --format evil HEAD",
  ]) assert.equal(reads(line), false, line);
});

// `unzip` unpacks into the current directory unless told otherwise, so a zip is not an archive a dispatch needs.
test("an archive in zip form is not read-only", () => {
  assert.deepEqual(["archive --format=zip HEAD", "archive --format zip -9 HEAD"].filter(reads), []);
});

test("an abbreviated option git would accept is not read-only", () => {
  for (const line of ["branch --del x --list", "archive --outp=f HEAD", "tag --del v1 --list"]) assert.equal(reads(line), false, line);
});

test("an archive whose config is overridden can run a command, so it does not only read", () => {
  for (const globals of [["-c", "tar.tar.command=x"], ["--config-env=tar.tar.command=X"], ["--exec-path=/x"]])
    assert.equal(onlyReads("archive", ["HEAD"], globals), false, globals.join(" "));
  assert.equal(onlyReads("archive", ["HEAD"], ["-C", "sub"]), true);
});

test("isGitCommand knows a git command from the prose after the word git", () => {
  for (const word of ["status", "reset", "worktree"]) assert.equal(isGitCommand(word), true, word);
  for (const word of ["repository", "{cmd}", "args", undefined]) assert.equal(isGitCommand(word), false, String(word));
});
