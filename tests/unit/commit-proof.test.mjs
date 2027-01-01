// src/execute/commit-proof.mjs — one commit proven in a scratch worktree detached at it. Every case builds
// a throwaway repo; nothing reads this repo's own checkout.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import platform from "../../workflows/lib/platform.js";
import { LIMIT_PREFIX, linkPath, proofFooter, proofLine, proveCommit, proveTwice, provesGreen, removeProofLinks, removeProofWorktree } from "../../src/execute/commit-proof.mjs";
import { writeCapture } from "../../scripts/evidence-capture.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { makeRepo, commitAll, writeInto, sh } from "./helpers.mjs";

function repo() {
  const dir = makeRepo();
  writeInto(dir, "src/a.txt", "committed\n");
  commitAll(dir, "chore: seed");
  return dir;
}

const rev = (dir, ref) => sh("git", ["rev-parse", ref], { cwd: dir }).trim();
const worktrees = (dir) =>
  sh("git", ["worktree", "list", "--porcelain"], { cwd: dir }).split("\n").filter((l) => l.startsWith("worktree ")).length;

test("proveCommit runs the command at the commit, never in the shared checkout's dirty work tree", () => {
  const dir = repo();
  try {
    writeInto(dir, "src/a.txt", "uncommitted\n");
    const sha = rev(dir, "HEAD");
    const { run, proof, limits } = proveCommit(dir, sha, "cat src/a.txt");
    assert.ok(Number.isInteger(run.durationMs) && run.durationMs >= 0);
    assert.deepEqual({ ...run, durationMs: 0 }, { cmd: "cat src/a.txt", status: 0, output: "committed\n", durationMs: 0 });
    assert.deepEqual(proof, { sha, tree: rev(dir, "HEAD^{tree}"), parent: rev(dir, "HEAD~1") });
    assert.deepEqual(limits, []);
    assert.equal(worktrees(dir), 1, "the proof worktree is removed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a red command is a red run, and its worktree is removed all the same", () => {
  const dir = repo();
  try {
    const { run, unrunnable } = proveCommit(dir, rev(dir, "HEAD"), "exit 3");
    assert.equal(run.status, 3);
    assert.equal(unrunnable, false, "a red gate ran");
    assert.equal(worktrees(dir), 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a proof whose worktree cannot be made is a failed run carrying git's reason, never a throw", () => {
  const dir = repo();
  try {
    writeFileSync(join(dir, ".git/worktrees"), "a file where git keeps worktree registrations\n");
    const { run, unrunnable } = proveCommit(dir, rev(dir, "HEAD"), "true");
    assert.notEqual(run.status, 0);
    assert.match(run.output, /^devcycle: the proof worktree could not be made: /);
    assert.equal(unrunnable, true);
    assert.equal(proveCommit(dir, rev(dir, "HEAD"), "exit 3").unrunnable, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a proof that cannot even make its temp directory is a failed run, never a throw", { skip: process.platform === "win32" && "POSIX only: TMPDIR names the temp directory, and Windows reads TEMP" }, () => {
  const dir = repo();
  const saved = process.env.TMPDIR;
  try {
    process.env.TMPDIR = join(dir, "no-such-dir");
    const { run } = proveCommit(dir, rev(dir, "HEAD"), "true");
    assert.equal(run.status, 1);
    assert.match(run.output, /^devcycle: the proof could not run: /);
  } finally {
    if (saved === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});

// A gate that appends to a file outside the worktree, so the test counts its runs.
const counting = (dir, status) => `node -e "require('fs').appendFileSync('${platform.toPosixPath(join(dir, ".git", "runs"))}', 'x'); process.exit(${status})"`;

test("proveTwice reruns only a runnable red, and returns every run beside the deciding one", () => {
  const dir = repo();
  try {
    const sha = rev(dir, "HEAD");
    const red = proveTwice(dir, sha, counting(dir, 3));
    assert.deepEqual([red.run.status, red.runs.map((r) => r.status), red.unrunnable], [3, [3, 3], false]);
    assert.equal(red.run, red.runs[1], "the second run decides");
    const green = proveTwice(dir, sha, counting(dir, 0));
    assert.deepEqual([green.run.status, green.runs.length], [0, 1]);
    assert.equal(readFileSync(join(dir, ".git", "runs"), "utf8"), "xxx");
    writeFileSync(join(dir, ".git/worktrees"), "a file where git keeps worktree registrations\n");
    const never = proveTwice(dir, sha, "true");
    assert.deepEqual([never.unrunnable, never.runs.length], [true, 1], "a proof that never ran is not run again");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("proofFooter names the tree, then the caller's notes, the proof paths and the limits", () => {
  const proof = { sha: "s", tree: "t", parent: "p" };
  assert.deepEqual(proofFooter({ proof, limits: [], proofPaths: [] }), [proofLine(proof)]);
  assert.deepEqual(proofFooter({ proof, limits: ["gap"], proofPaths: [{ mode: "link", glob: "dist" }, { mode: "copy", glob: "a/*" }], notes: ["# note"] }),
    [proofLine(proof), "# note", "# devcycle-proof-paths: link dist; copy a/*", `${LIMIT_PREFIX} gap`]);
});

test("provesGreen: a capture proves a sha green only when its proof line names that sha and its run passed", () => {
  const sha = "a".repeat(40);
  const line = proofLine({ sha, tree: "b".repeat(40), parent: "c".repeat(40) });
  assert.equal(line, `# devcycle-proof: sha=${sha} tree=${"b".repeat(40)} parent=${"c".repeat(40)}`);
  assert.equal(provesGreen(`# devcycle-cmd: true\n# exit 0\n${line}\n`, sha), true);
  assert.equal(provesGreen(`# devcycle-cmd: false\n# exit 1\n${line}\n`, sha), false);
  assert.equal(provesGreen(`# devcycle-cmd: true\n# exit 0\n${line}\n`, "d".repeat(40)), false);
  assert.equal(provesGreen("# devcycle-cmd: true\n# exit 0\n", sha), false, "a capture from before the proof names no sha");
});

test("provesGreen reads the run's own exit line, the one right before the proof line, never a line of its output", () => {
  const sha = "a".repeat(40);
  const line = proofLine({ sha, tree: "b".repeat(40), parent: "c".repeat(40) });
  assert.equal(provesGreen(`# devcycle-cmd: x\n# exit 0\n# exit 1\n${line}\n`, sha), false, "an output line reading `# exit 0` is not the run's exit");
  assert.equal(provesGreen(`# devcycle-cmd: x\n# exit 0\n${line}\n${LIMIT_PREFIX} a known limit\n`, sha), true, "limit lines follow the proof line");
});

test("a gate whose output has no trailing newline still ends on its own exit line, so its capture reads green", () => {
  const dir = makeTempDir("commit-proof-capture-");
  try {
    const sha = "a".repeat(40);
    const line = proofLine({ sha, tree: "b".repeat(40), parent: "c".repeat(40) });
    writeCapture(dir, "gate.txt", [{ cmd: "printf 'ok 12 tests'", status: 0, output: "ok 12 tests" }], [line]);
    const text = readFileSync(join(dir, "gate.txt"), "utf8");
    assert.equal(text, `# devcycle-cmd: printf 'ok 12 tests'\nok 12 tests\n# exit 0\n${line}\n`);
    assert.equal(provesGreen(text, sha), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ignored dependency directories, nested ones too, are linked into the proof worktree; other ignored ones are not", () => {
  const dir = repo();
  try {
    writeInto(dir, ".gitignore", "node_modules/\nbuild/\n");
    writeInto(dir, "packages/p/index.txt", "p\n");
    commitAll(dir, "chore: a package");
    writeInto(dir, "node_modules/k/index.txt", "dep\n");
    writeInto(dir, "packages/p/node_modules/q/index.txt", "nested dep\n");
    writeInto(dir, "build/out.txt", "build output\n");
    const { run } = proveCommit(dir, rev(dir, "HEAD"), "cat node_modules/k/index.txt packages/p/node_modules/q/index.txt && test ! -e build");
    assert.deepEqual([run.status, run.output], [0, "dep\nnested dep\n"]);
    assert.equal(sh("cat", ["node_modules/k/index.txt"], { cwd: dir }), "dep\n", "removing the worktree leaves the linked directory alone");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a workspace link in node_modules, top-level or scoped, is pointed at the worktree's own copy of the package", () => {
  const dir = repo();
  try {
    writeInto(dir, ".gitignore", "node_modules/\n");
    writeInto(dir, "packages/p/index.txt", "committed p\n");
    commitAll(dir, "chore: a workspace package");
    writeInto(dir, "node_modules/k/index.txt", "dep\n");
    mkdirSync(join(dir, "node_modules/@s"));
    symlinkSync("../packages/p", join(dir, "node_modules/p"));
    symlinkSync("../../packages/p", join(dir, "node_modules/@s/p"));
    writeInto(dir, "packages/p/index.txt", "uncommitted p\n");
    const { run } = proveCommit(dir, rev(dir, "HEAD"), "cat node_modules/p/index.txt node_modules/@s/p/index.txt node_modules/k/index.txt");
    assert.deepEqual([run.status, run.output], [0, "committed p\ncommitted p\ndep\n"]);
    assert.equal(platform.toPosixPath(readlinkSync(join(dir, "node_modules/p"))), "../packages/p", "the shared checkout's own link is untouched");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a node_modules/.bin link into a workspace package resolves to the worktree's own copy", () => {
  const dir = repo();
  try {
    writeInto(dir, ".gitignore", "node_modules/\n");
    writeInto(dir, "packages/p/i.txt", "committed p\n");
    commitAll(dir, "chore: a workspace package with a bin");
    mkdirSync(join(dir, "node_modules/.bin"), { recursive: true });
    symlinkSync("../packages/p", join(dir, "node_modules/p"));
    symlinkSync("../p/i.txt", join(dir, "node_modules/.bin/pbin"));
    writeInto(dir, "packages/p/i.txt", "uncommitted p\n");
    const { run } = proveCommit(dir, rev(dir, "HEAD"), "cat node_modules/.bin/pbin");
    assert.deepEqual([run.status, run.output], [0, "committed p\n"]);
    assert.equal(platform.toPosixPath(readlinkSync(join(dir, "node_modules/.bin/pbin"))), "../p/i.txt", "the shared checkout's own bin link is untouched");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an editable install pointing into the shared checkout is reported as a known limit, not rewritten", () => {
  const dir = repo();
  try {
    writeInto(dir, ".gitignore", ".venv/\n");
    commitAll(dir, "chore: ignore the venv");
    const site = ".venv/lib/python3.12/site-packages";
    writeInto(dir, `${site}/__editable__.p.pth`, `${join(dir, "packages/p")}\n`);
    writeInto(dir, `${site}/other.pth`, "/usr/lib/elsewhere\n");
    const { run, limits } = proveCommit(dir, rev(dir, "HEAD"), "test -L .venv");
    assert.equal(run.status, 0);
    assert.deepEqual(limits, [`editable install ${site}/__editable__.p.pth points into the shared checkout`]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a repo with submodules carries a known-limit note: the proof worktree does not populate them", () => {
  const dir = repo();
  try {
    writeInto(dir, ".gitmodules", '[submodule "lib"]\n\tpath = lib\n\turl = https://example.invalid/lib.git\n');
    commitAll(dir, "chore: declare a submodule");
    const { run, limits } = proveCommit(dir, rev(dir, "HEAD"), "true");
    assert.equal(run.status, 0);
    assert.deepEqual(limits, ["submodules (.gitmodules) are not populated in the proof worktree"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a linked vendor directory carries a known-limit note: a Composer path repository in it can read the shared checkout", () => {
  const dir = repo();
  try {
    writeInto(dir, ".gitignore", "vendor/\n");
    commitAll(dir, "chore: ignore vendor");
    writeInto(dir, "vendor/autoload.php", "<?php\n");
    const { run, limits } = proveCommit(dir, rev(dir, "HEAD"), "test -L vendor");
    assert.equal(run.status, 0);
    assert.deepEqual(limits, ["vendor is linked whole: a Composer path repository in it can read the shared checkout"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("on win32 a directory link is a junction to its absolute target and a file link is a copy of what it resolves to", () => {
  const dir = makeTempDir("commit-proof-link-");
  try {
    writeInto(dir, "src/pkg/index.js", "pkg\n");
    writeInto(dir, "src/tool.js", "tool\n");
    mkdirSync(join(dir, "out"));
    const calls = [];
    const symlink = (...args) => calls.push(args);
    linkPath(join(dir, "src/pkg"), join(dir, "out/pkg"), { os: "win32", symlink });
    linkPath("../src/tool.js", join(dir, "out/tool"), { os: "win32", symlink, resolved: join(dir, "src/tool.js") });
    assert.deepEqual(calls, [[join(dir, "src/pkg"), join(dir, "out/pkg"), "junction"]]);
    assert.ok(lstatSync(join(dir, "out/tool")).isFile(), "a file link becomes a regular file");
    assert.equal(readFileSync(join(dir, "out/tool"), "utf8"), "tool\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("on win32 a link to a path that does not exist yet is a junction, as a dangling symlink is elsewhere", () => {
  const dir = makeTempDir("commit-proof-link-");
  try {
    const calls = [];
    linkPath(join(dir, "packages/p"), join(dir, "p"), { os: "win32", symlink: (...args) => calls.push(args) });
    assert.deepEqual(calls, [[join(dir, "packages/p"), join(dir, "p"), "junction"]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("off win32 a link is the same untyped symlink call as before", () => {
  const calls = [];
  const symlink = (...args) => calls.push(args);
  linkPath("../p/i.txt", "/x/node_modules/.bin/pbin", { os: "linux", symlink, resolved: "/elsewhere" });
  linkPath("/abs/dir", "/x/dir", { os: "darwin", symlink });
  assert.deepEqual(calls, [["../p/i.txt", "/x/node_modules/.bin/pbin"], ["/abs/dir", "/x/dir"]]);
});

test("removeProofLinks removes every link under the untracked and ignored paths without following one", () => {
  const dir = repo();
  const outside = makeTempDir("commit-proof-target-");
  try {
    writeInto(dir, ".gitignore", "node_modules/\n");
    commitAll(dir, "chore: ignore node_modules");
    writeInto(outside, "dep/index.js", "dep\n");
    writeInto(outside, "venv/bin/python", "py\n");
    symlinkSync(join(outside, "venv"), join(dir, ".venv"));
    mkdirSync(join(dir, "node_modules/@s"), { recursive: true });
    symlinkSync(join(outside, "dep"), join(dir, "node_modules/dep"));
    symlinkSync(join(outside, "dep"), join(dir, "node_modules/@s/dep"));
    writeInto(dir, "node_modules/.package-lock.json", "{}\n");
    assert.deepEqual(removeProofLinks(dir), [".venv", "node_modules/@s/dep", "node_modules/dep"]);
    assert.equal(existsSync(join(dir, ".venv")), false);
    assert.equal(existsSync(join(dir, "node_modules/dep")), false);
    assert.ok(existsSync(join(dir, "node_modules/.package-lock.json")), "a regular file stays");
    assert.equal(readFileSync(join(outside, "dep/index.js"), "utf8"), "dep\n", "a link's target keeps its files");
    assert.equal(readFileSync(join(outside, "venv/bin/python"), "utf8"), "py\n");
    assert.deepEqual(removeProofLinks(dir), [], "a second call finds nothing");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("after a proof the shared checkout's linked node_modules and .venv still hold their files", () => {
  const dir = repo();
  try {
    writeInto(dir, ".gitignore", "node_modules/\n.venv/\n");
    commitAll(dir, "chore: ignore dependencies");
    writeInto(dir, "node_modules/dep/index.js", "dep\n");
    writeInto(dir, ".venv/bin/python", "py\n");
    const { run } = proveCommit(dir, rev(dir, "HEAD"), "cat node_modules/dep/index.js .venv/bin/python");
    assert.deepEqual([run.status, run.output], [0, "dep\npy\n"]);
    assert.equal(readFileSync(join(dir, "node_modules/dep/index.js"), "utf8"), "dep\n");
    assert.equal(readFileSync(join(dir, ".venv/bin/python"), "utf8"), "py\n");
    assert.equal(worktrees(dir), 1, "the proof worktree is removed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a node_modules linked whole or rebuilt per entry names the outside-resolving limit", () => {
  const dir = repo();
  try {
    writeInto(dir, ".gitignore", "node_modules/\n");
    writeInto(dir, "web/package.json", "{}\n");
    commitAll(dir, "chore: two package roots");
    writeInto(dir, "node_modules/dep/index.js", "dep\n");
    mkdirSync(join(dir, "packages/p"), { recursive: true });
    mkdirSync(join(dir, "web/node_modules"), { recursive: true });
    symlinkSync("../../packages/p", join(dir, "web/node_modules/p"));
    const { run, limits } = proveCommit(dir, rev(dir, "HEAD"), "true");
    assert.equal(run.status, 0);
    assert.deepEqual(limits, [
      "node_modules dependency links resolve outside the worktree",
      "web/node_modules dependency links resolve outside the worktree",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("copy node_modules materialises it inside the worktree: entries resolve there, workspace links included, and no outside limit", () => {
  const dir = repo();
  try {
    writeInto(dir, ".gitignore", "node_modules/\n");
    writeInto(dir, "packages/p/i.txt", "committed p\n");
    commitAll(dir, "chore: a workspace package");
    writeInto(dir, "node_modules/dep/index.js", "dep\n");
    symlinkSync("../packages/p", join(dir, "node_modules/p"));
    writeInto(dir, "packages/p/i.txt", "uncommitted p\n");
    const inside = `node -e "const fs=require('fs');process.exit(fs.realpathSync('node_modules/dep/index.js').startsWith(fs.realpathSync('.'))?0:1)"`;
    const { run, limits } = proveCommit(dir, rev(dir, "HEAD"), `${inside} && cat node_modules/p/i.txt`,
      { proofPaths: [{ mode: "copy", glob: "node_modules" }] });
    assert.deepEqual([run.status, run.output], [0, "committed p\n"]);
    assert.deepEqual(limits, ["node_modules is copied from the shared checkout"]);
    assert.equal(readFileSync(join(dir, "node_modules/dep/index.js"), "utf8"), "dep\n", "the shared checkout's copy is untouched");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a copied path holding a link out of the checkout keeps it and says so", () => {
  const dir = repo();
  const store = makeTempDir("commit-proof-store-");
  try {
    writeInto(dir, ".gitignore", "tools/\n");
    commitAll(dir, "chore: ignore tools");
    writeInto(store, "pkg/x.txt", "store\n");
    mkdirSync(join(dir, "tools"));
    symlinkSync(join(store, "pkg"), join(dir, "tools/pkg"));
    const { run, limits } = proveCommit(dir, rev(dir, "HEAD"), "cat tools/pkg/x.txt", { proofPaths: [{ mode: "copy", glob: "tools" }] });
    assert.deepEqual([run.status, run.output], [0, "store\n"]);
    assert.deepEqual(limits, ["tools is copied from the shared checkout", "tools keeps links that resolve outside the shared checkout"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(store, { recursive: true, force: true });
  }
});

test("a copied relative link out of the checkout still resolves from the worktree, which sits at another depth", () => {
  const dir = repo();
  const store = makeTempDir("commit-proof-store-");
  try {
    writeInto(dir, ".gitignore", "tools/\n");
    commitAll(dir, "chore: ignore tools");
    writeInto(store, "pkg/x.txt", "store\n");
    mkdirSync(join(dir, "tools"));
    symlinkSync(relative(join(dir, "tools"), join(store, "pkg")), join(dir, "tools/pkg"));
    const { run } = proveCommit(dir, rev(dir, "HEAD"), "cat tools/pkg/x.txt", { proofPaths: [{ mode: "copy", glob: "tools" }] });
    assert.deepEqual([run.status, run.output], [0, "store\n"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(store, { recursive: true, force: true });
  }
});

test("link dist makes a gate reading built output green, and a glob matching nothing is a limit, never an error", () => {
  const dir = repo();
  try {
    writeInto(dir, ".gitignore", "dist/\n");
    commitAll(dir, "chore: ignore dist");
    writeInto(dir, "dist/x.js", "built\n");
    const proofPaths = [{ mode: "link", glob: "dist" }, { mode: "copy", glob: "build/**" }];
    const { run, limits } = proveCommit(dir, rev(dir, "HEAD"), "cat dist/x.js", { proofPaths });
    assert.deepEqual([run.status, run.output], [0, "built\n"]);
    assert.deepEqual(limits, [
      "dist is linked from the shared checkout: it can hold output built from uncommitted sources",
      "build/** matched no ignored path",
    ]);
    assert.equal(readFileSync(join(dir, "dist/x.js"), "utf8"), "built\n", "teardown never deletes through the link");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("without proof paths a gate reading an ignored build directory stays red, as today", () => {
  const dir = repo();
  try {
    writeInto(dir, ".gitignore", "dist/\n");
    commitAll(dir, "chore: ignore dist");
    writeInto(dir, "dist/x.js", "built\n");
    const { run, limits } = proveCommit(dir, rev(dir, "HEAD"), "cat dist/x.js");
    assert.notEqual(run.status, 0);
    assert.deepEqual(limits, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("proveTwice takes a first run made elsewhere: a green one runs nothing, a red one is rerun once", () => {
  const dir = repo();
  try {
    const sha = rev(dir, "HEAD");
    const first = (status) => ({ ...proveCommit(dir, sha, `exit ${status}`), marker: true });
    const green = proveTwice(dir, sha, "exit 9", { first: first(0) });
    assert.deepEqual([green.run.status, green.runs.length, green.marker], [0, 1, true]);
    const red = proveTwice(dir, sha, "exit 0", { first: first(4) });
    assert.deepEqual([red.run.status, red.runs.map((r) => r.status), red.marker], [0, [4, 0], undefined]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("removeProofWorktree takes away a worktree git still holds locked, as a run killed while adding one leaves it", () => {
  // Without its `.git` file git refuses to remove the worktree until the directory is gone too.
  for (const dotGit of ["written", "not yet written"]) {
    const dir = repo();
    const wt = makeTempDir("devcycle-proof-locked-");
    try {
      sh("git", ["worktree", "add", "--quiet", "--detach", wt, "HEAD"], { cwd: dir });
      sh("git", ["worktree", "lock", wt], { cwd: dir });
      if (dotGit === "not yet written") rmSync(join(wt, ".git"));
      removeProofWorktree(dir, wt);
      assert.equal(worktrees(dir), 1, dotGit);
      assert.equal(existsSync(wt), false, dotGit);
    } finally {
      rmSync(wt, { recursive: true, force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
