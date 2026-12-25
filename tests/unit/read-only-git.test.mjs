// hooks/lib/read-only-git.mjs: which git subcommands, with which options, only read (#677).
import test from "node:test";
import assert from "node:assert/strict";
import { isGitCommand, isOnlyAPath, mayRunACommand, onlyReads, onlyReadsSettings, writesOutput } from "../../hooks/lib/read-only-git.mjs";

test("a filled-in word is only a path where its fixed text keeps it from being an option", () => {
  for (const word of ["src/*.js", "app/[id]/page.tsx", "app/\\[id\\]/page.tsx", "src/{a,b}", "~/msg", "*.pyc", "[id].tsx", "'a b'/*", "\"docs\"/*.md", "*.log)", "'$x'/*"])
    assert.equal(isOnlyAPath(word), true, word);
  for (const word of ["*", "?x", "[id]", "-*.md", "\\-*", "'-'*", "''*", "{--amend,x}", "src/$X", "\"$X\"*.js", "src/$(cat x)", "src/`cat x`", "$'-'*", "*.[ch]", "*(N)", "$xargs_input"])
    assert.equal(isOnlyAPath(word), false, word);
});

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

test("symbolic-ref reads one name, and writes with a second name or -d (#732)", () => {
  for (const line of ["symbolic-ref HEAD", "symbolic-ref -q --short HEAD"]) assert.equal(reads(line), true, line);
  for (const line of ["symbolic-ref HEAD refs/heads/x", "symbolic-ref -d HEAD", "symbolic-ref -m x HEAD"]) assert.equal(reads(line), false, line);
});

test("config, remote and reflog only read in the forms that read (#732)", () => {
  const readsSettings = (line) => {
    const [sub, ...args] = line.split(" ");
    return onlyReadsSettings(sub, args);
  };
  for (const line of ["config --get a.b", "config -f x --type=bool --list", "remote", "remote -v", "remote show o", "reflog", "reflog show"])
    assert.equal(readsSettings(line), true, line);
  for (const line of ["config a.b c", "config a.b --list", "config -- a.b --list", "config --get a --unset b", "remote -v remove o", "reflog expire", "status"])
    assert.equal(readsSettings(line), false, line);
});

test("--output writes a file only where git reads it as an option (#732)", () => {
  for (const [sub, args] of [["diff", ["--output", "f"]], ["log", ["--author", "x", "--output=f"]]])
    assert.equal(writesOutput(sub, args), true, args.join(" "));
  // Behind another option, a `--` or a `-S` may be that option's value, and git still reads what follows.
  for (const args of [["-O", "--", "--output=f"], ["-O", "-S", "--output=f"]])
    assert.equal(writesOutput("diff", args), true, args.join(" "));
  // A word the shell fills in may be empty or an option, so a `--` or a value behind it ends nothing.
  for (const args of [["$E", "--", "--output=f"], ["HEAD", "${E}", "-S", "--output=f"], ["--author", "$E", "--", "--output=f"], ["\u0001", "--", "--output=f"]])
    assert.equal(writesOutput("diff", args), true, args.join(" "));
  assert.equal(writesOutput("diff", ["--", "--output=f", "$E"]), false);
  // Only an option typed exactly ends the reading or takes the next word: a quote, a backslash or a closer is git's.
  for (const args of [["'-S)'", "--output=f"], ["-S}", "--output=f"], ["--\\'", "--output=f"], ["'--)'", "--output=f"], ["'--'", "--output=f"],
    ["-G", "--output=f"], ["--author", "--output=f"], ["'-O'", "--", "--output=f"], ["$'--output=f'"]])
    assert.equal(writesOutput("log", args), true, args.join(" "));
  // Only `diff` and `log` are read that far.
  for (const sub of ["shortlog", "show", "add"]) assert.equal(writesOutput(sub, ["--", "--output=f"]), true, sub);
  for (const [sub, args] of [["grep", ["-n", "-e", "--output=", "--", "hooks"]], ["grep", ["--", "--output=f"]], ["log", ["--grep", "--output"]], ["diff", ["--", "--output=f"]]])
    assert.equal(writesOutput(sub, args), false, args.join(" "));
  // `git grep` writes nothing, but `--output` passes there only where it is surely the pattern or a path.
  for (const args of [["--output=f"], ["$E", "--", "--output=f"]])
    assert.equal(writesOutput("grep", args), true, args.join(" "));
});

test("an assignment may run a command when git reads it as a program or a setting (#732)", () => {
  for (const assignment of ["GIT_EXTERNAL_DIFF=rm", "PAGER=sh x", "GIT_CONFIG_COUNT+=1", "GIT_SSH[0]=x", "GIT_SSH[a[0]]=x", "PAGER[0]=x]=cat"])
    assert.equal(mayRunACommand(assignment), true, assignment);
  for (const assignment of ["GIT_DIR=.git", "PAGER=", "GIT_PAGER=cat", "FOO=1", "not an assignment"])
    assert.equal(mayRunACommand(assignment), false, assignment);
});

test("isGitCommand knows a git command from the prose after the word git", () => {
  for (const word of ["status", "reset", "worktree", "symbolic-ref"]) assert.equal(isGitCommand(word), true, word);
  for (const word of ["repository", "{cmd}", "args", undefined]) assert.equal(isGitCommand(word), false, String(word));
});
