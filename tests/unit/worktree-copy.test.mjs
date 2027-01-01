import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, readFileSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { copyFiles, hashFile, matchingFiles, retargetLink } from "../../src/worktree/worktree-copy.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { commitAll, makeRepo, sh, writeInto } from "./helpers.mjs";

const folder = () => realpathSync(makeTempDir("devcycle-worktree-copy-"));
const posixOnly = process.platform === "win32" ? { skip: "a file link needs a privilege on Windows" } : {};

function source() {
  const dir = makeRepo();
  writeInto(dir, ".gitignore", "graphify-out/\n*.local.txt\n.env\n");
  writeInto(dir, "tracked.md", "tracked\n");
  commitAll(dir, "base");
  for (const file of ["graph.json", ".graphify_root", "cache/c.json", "2026-12-30/graph.json", "2026-12-30-old/graph.json"])
    writeInto(dir, `graphify-out/${file}`, file);
  writeInto(dir, "notes/my plan.md", "untracked, not ignored\n");
  writeInto(dir, "terms.local.txt", "private\n");
  writeInto(dir, ".env", "TOKEN=1\n");
  return dir;
}

test("matches are ignored and untracked files alike, hidden ones included, without dated folders or tracked files", () => {
  const dir = source();
  const { files } = matchingFiles(dir, ["# comment", "", "graphify-out/*", "!graphify-out/[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*/", "notes/", "tracked.md"]);
  assert.deepEqual(files, ["graphify-out/.graphify_root", "graphify-out/cache/c.json", "graphify-out/graph.json", "notes/my plan.md"]);
});

test("a checkout inside the source is named apart and never listed file by file", () => {
  const dir = source();
  sh("git", ["worktree", "add", "-q", "--detach", join(dir, "graphify-out/wt")], { cwd: dir });
  const { files, checkouts } = matchingFiles(dir, ["graphify-out/*"]);
  assert.deepEqual(checkouts, ["graphify-out/wt/"]);
  assert.equal(files.some((f) => f.startsWith("graphify-out/wt")), false);
});

const noReading = process.platform === "win32" || process.getuid?.() === 0 ? { skip: "needs a folder this user cannot read" } : {};

test("every folder git cannot open is named with the reason, as long as a line could reach it", noReading, () => {
  const dir = source();
  // The second is outside every line, but which folders a line reaches is not decided here.
  const locked = ["graphify-out/it's \"q\" ü", "elsewhere"];
  for (const folder of locked) {
    writeInto(dir, `${folder}/f`, "f");
    chmodSync(join(dir, folder), 0o000);
  }
  try {
    const { unopened } = matchingFiles(dir, ["graphify-out/*"]);
    assert.deepEqual(unopened.map((u) => u.path).sort(), ["elsewhere/", `${locked[0]}/`]);
    for (const { reason } of unopened) assert.equal(reason, "git could not open this folder (Permission denied), so no declared file in it could be copied");
    assert.deepEqual(matchingFiles(dir, ["# nothing declared", "!graphify-out/*"]).unopened, []);
  } finally {
    for (const folder of locked) chmodSync(join(dir, folder), 0o755);
  }
});

test("each copy is recorded with its size and the hash of what arrived", () => {
  const [dir, worktree] = [source(), folder()];
  const { copied, skipped, needsApproval, failed } = copyFiles({ source: dir, worktree, files: ["graphify-out/graph.json", "notes/my plan.md"] });
  const sha256 = createHash("sha256").update("graph.json").digest("hex");
  assert.deepEqual(copied[0], { path: "graphify-out/graph.json", bytes: 10, sha256 });
  assert.equal(readFileSync(join(worktree, "notes/my plan.md"), "utf8"), "untracked, not ignored\n");
  assert.deepEqual([skipped, needsApproval, failed], [[], [], []]);
  writeInto(worktree, "graphify-out/graph.json", "edited");
  assert.notEqual(hashFile(join(worktree, "graphify-out/graph.json")), sha256);
});

test("a file in the worktree that differs from the source keeps its content and is named as failed", () => {
  const [dir, worktree] = [source(), folder()];
  // As long as the source's file, so only the content tells them apart.
  writeInto(worktree, "graphify-out/graph.json", "theirs-one");
  const result = copyFiles({ source: dir, worktree, files: ["graphify-out/graph.json"] });
  assert.deepEqual([result.copied, result.skipped, result.failed.map((f) => f.path)], [[], [], ["graphify-out/graph.json"]]);
  assert.match(result.failed[0].reason, /differs from the main checkout/);
  assert.equal(readFileSync(join(worktree, "graphify-out/graph.json"), "utf8"), "theirs-one");
});

test("a file that had arrived already is listed with the copies", () => {
  const [dir, worktree] = [source(), folder()];
  const files = ["graphify-out/graph.json"];
  const first = copyFiles({ source: dir, worktree, files });
  assert.deepEqual(copyFiles({ source: dir, worktree, files }), first);
});

test("a credential-looking file waits for approval of that exact path", () => {
  const [dir, worktree] = [source(), folder()];
  writeInto(dir, ".config/.env", "TOKEN=2\n");
  const files = [".config/.env", ".env"];
  assert.deepEqual(copyFiles({ source: dir, worktree, files }).needsApproval, files);
  assert.equal(existsSync(join(worktree, ".env")), false);
  const second = copyFiles({ source: dir, worktree, files, approved: [".env"] });
  assert.deepEqual([second.copied.map((c) => c.path), second.needsApproval], [[".env"], [".config/.env"]]);
});

test("a missing file fails by name and the rest still arrive", () => {
  const [dir, worktree] = [source(), folder()];
  const { copied, failed } = copyFiles({ source: dir, worktree, files: ["gone.txt", "graphify-out/graph.json"] });
  assert.deepEqual([failed.map((f) => f.path), copied.map((c) => c.path)], [["gone.txt"], ["graphify-out/graph.json"]]);
});

test("a link is recreated, and one into the checkout points into the worktree", posixOnly, () => {
  const [dir, worktree, elsewhere] = [realpathSync(source()), folder(), folder()];
  symlinkSync("graph.json", join(dir, "graphify-out/relative"));
  symlinkSync(join(dir, "graphify-out/graph.json"), join(dir, "graphify-out/absolute"));
  symlinkSync(elsewhere, join(dir, "graphify-out/outside"));
  const names = ["relative", "absolute", "outside"].map((n) => `graphify-out/${n}`);
  const { copied } = copyFiles({ source: dir, worktree, files: names });
  const targets = ["graph.json", join(worktree, "graphify-out/graph.json"), elsewhere];
  assert.deepEqual(copied, names.map((path, i) => ({ path, link: targets[i] })));
  assert.deepEqual(names.map((n) => readlinkSync(join(worktree, n))), targets);
  assert.deepEqual(retargetLink(dir, worktree, join(dir, names[2])), { target: elsewhere, outside: true });
});

test("a link that had arrived already is listed, and one pointing elsewhere is named as failed", posixOnly, () => {
  const [dir, worktree] = [realpathSync(source()), folder()];
  symlinkSync("graph.json", join(dir, "graphify-out/latest"));
  symlinkSync("graph.json", join(dir, "graphify-out/moved"));
  const files = ["graphify-out/latest", "graphify-out/moved"];
  copyFiles({ source: dir, worktree, files: [files[0]] });
  symlinkSync("cache/c.json", join(worktree, files[1]));
  const { copied, failed } = copyFiles({ source: dir, worktree, files });
  assert.deepEqual([copied, failed.map((f) => f.path)], [[{ path: files[0], link: "graph.json" }], [files[1]]]);
});

test("a link spelled through another path to the checkout points into the worktree", posixOnly, () => {
  const [dir, worktree, elsewhere] = [realpathSync(source()), folder(), folder()];
  symlinkSync(dir, join(elsewhere, "checkout"));
  symlinkSync(join(dir, "graphify-out"), join(elsewhere, "inner"));
  symlinkSync("graph.json", join(dir, "graphify-out/latest"));
  // name: [how the target is spelled under `elsewhere`, where the new link must point in the worktree]
  const links = {
    file: ["checkout/graphify-out/graph.json", "graphify-out/graph.json"],
    "through-a-link": ["checkout/graphify-out/latest", "graphify-out/latest"],
    "into-a-folder": ["inner/graph.json", "graphify-out/graph.json"],
    "not-there-yet": ["checkout/graphify-out/later", "graphify-out/later"],
    root: ["checkout", "."],
  };
  for (const [name, [spelled]] of Object.entries(links)) symlinkSync(join(elsewhere, spelled), join(dir, `graphify-out/${name}`));
  copyFiles({ source: dir, worktree, files: Object.keys(links).map((name) => `graphify-out/${name}`) });
  for (const [name, [, inside]] of Object.entries(links))
    assert.equal(readlinkSync(join(worktree, `graphify-out/${name}`)), join(worktree, inside), name);
  writeFileSync(join(worktree, "graphify-out/file"), "written in the worktree");
  assert.equal(readFileSync(join(dir, "graphify-out/graph.json"), "utf8"), "graph.json");
});

test("a relative link that leaves the checkout and comes back points into the worktree", posixOnly, () => {
  const [dir, worktree] = [realpathSync(source()), folder()];
  symlinkSync(`../../${basename(dir)}/graphify-out/graph.json`, join(dir, "graphify-out/round"));
  copyFiles({ source: dir, worktree, files: ["graphify-out/round"] });
  assert.equal(readlinkSync(join(worktree, "graphify-out/round")), join(worktree, "graphify-out/graph.json"));
});

test("a link the system refuses is named, and its target's content never arrives", posixOnly, () => {
  const [dir, worktree] = [source(), folder()];
  symlinkSync("graph.json", join(dir, "graphify-out/latest"));
  const refuse = () => { throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" }); };
  const { copied, failed } = copyFiles({ source: dir, worktree, files: ["graphify-out/latest"], symlink: refuse });
  assert.deepEqual([copied, failed], [[], [{ path: "graphify-out/latest", reason: "EPERM: operation not permitted" }]]);
  assert.equal(lstatSync(join(worktree, "graphify-out/latest"), { throwIfNoEntry: false }), undefined);
});

test("a link to a credential waits for approval whatever it is called", posixOnly, () => {
  const [dir, worktree] = [source(), folder()];
  symlinkSync("../.env", join(dir, "graphify-out/settings"));
  assert.deepEqual(copyFiles({ source: dir, worktree, files: ["graphify-out/settings"] }).needsApproval, ["graphify-out/settings"]);
});

test("nothing is written through a folder link that leaves the worktree", posixOnly, () => {
  const [dir, worktree, elsewhere] = [source(), folder(), folder()];
  symlinkSync(elsewhere, join(worktree, "graphify-out"));
  const { copied, skipped } = copyFiles({ source: dir, worktree, files: ["graphify-out/cache/c.json"] });
  assert.deepEqual([copied, skipped.map((s) => s.path)], [[], ["graphify-out/cache/c.json"]]);
  assert.equal(existsSync(join(elsewhere, "cache")), false);
});
