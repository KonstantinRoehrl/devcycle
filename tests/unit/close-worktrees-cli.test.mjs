import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { GIT_IDENT, writeInto } from "./helpers.mjs";
import { checkpoint, fixture } from "./close-worktrees-fixture.mjs";

const SCRIPT = fileURLToPath(new URL("../../scripts/close-worktrees.mjs", import.meta.url));

// Run as a process, the script takes a worktree below /tmp for a tool's, so the fixtures must lie elsewhere.
if (process.platform !== "win32" && `${realpathSync(tmpdir())}${sep}`.startsWith(`${realpathSync("/tmp")}${sep}`)) process.env.TMPDIR = "/var/tmp";

function run(args, cwd, env = process.env) {
  const done = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, env, encoding: "utf8" });
  return { status: done.status, out: JSON.parse(done.stdout) };
}

// A fixture, and `cli` to run the script in it with a temporary folder of its own, so that only that one and /tmp
// count as a tool's.
function processFixture() {
  const f = fixture();
  const own = join(f.home, "tmp");
  mkdirSync(own);
  const env = { ...f.env, TMPDIR: own, TEMP: own, TMP: own };
  return { ...f, cli: (...args) => run(args, f.repo, env) };
}

// Closes the worktree "a" through the script, from what its scan showed.
function closeAsProcess(f) {
  const row = f.cli("scan").out.worktrees.find((w) => w.name === "a");
  writeInto(f.home, "answers.json", JSON.stringify({ path: f.at("a"), fingerprint: row.fingerprint }));
  return f.cli("close", "--file", join(f.home, "answers.json"));
}

// What the file system does with the two Unicode spellings of one name: macOS takes them for one file.
function keepsBothSpellings() {
  const folder = makeTempDir("devcycle-close-cli-");
  writeFileSync(join(folder, "\u00e9"), "");
  return !existsSync(join(folder, "e\u0301"));
}

// Runs tar and then changes what it unpacked.
const afterUnpacking = (change) => (command, args, options) => {
  const done = spawnSync(command, args, options);
  if (args.includes("-x")) change(options.cwd);
  return done;
};

function relink(path, change) {
  const target = change(readlinkSync(path));
  rmSync(path);
  symlinkSync(target, path);
}

const NAME = "\u00dcn\u00ef \u540d.md";

// A ready worktree holding a file with accented letters and, off Windows, a link that names it.
function accented() {
  const f = fixture();
  const d = f.ready("a");
  writeInto(d, `notes/${NAME}`, "text");
  if (process.platform !== "win32") symlinkSync(NAME, join(d, "notes", "link"));
  return { f, d };
}

test("run as a process, a refusal prints its JSON and exits 1", () => {
  assert.deepEqual(run([], makeTempDir("devcycle-close-cli-")), { status: 1, out: { ok: false, reason: "usage: close-worktrees.mjs <scan|close|forget|discard>" } });
});

test("a command that lacks its flag names it, and a path that is no worktree is refused", () => {
  const f = fixture();
  assert.match(run(["close"], f.repo, f.env).out.reason, /--file/);
  assert.match(run(["forget"], f.repo, f.env).out.reason, /--path/);
  assert.match(run(["discard"], f.repo, f.env).out.reason, /--file/);
  writeInto(f.home, "answers.json", JSON.stringify({ path: join(f.home, "nowhere"), fingerprint: "0" }));
  const refusal = run(["close", "--file", join(f.home, "answers.json")], f.repo, f.env);
  assert.equal(refusal.status, 1);
  assert.match(refusal.out.reason, /no worktree/);
});

test("run as a process, scan shows a worktree without internal fields and close removes it", () => {
  const f = processFixture();
  writeInto(f.ready("a"), "notes/a.md", "a");
  const scan = f.cli("scan");
  assert.deepEqual([scan.status, scan.out.ok], [0, true]);
  const row = scan.out.worktrees.find((w) => w.name === "a");
  assert.equal(row.verdict, "ready");
  assert.deepEqual(scan.out.worktrees.flatMap((w) => Object.keys(w).filter((key) => key === "disk" || key === "merged")), []);
  const closed = closeAsProcess(f);
  assert.deepEqual([closed.status, closed.out.ok], [0, true], closed.out.reason);
  assert.equal(existsSync(f.at("a")), false);
  assert.equal(existsSync(closed.out.saved.archive), true);
});

test("run as a process, forget keeps a record with commits of its own until it is confirmed", () => {
  const f = processFixture();
  f.git(f.repo, "worktree", "add", "-q", "--detach", f.at("x"));
  f.git(f.at("x"), ...GIT_IDENT, "commit", "-q", "--allow-empty", "-m", "stranded");
  renameSync(f.at("x"), join(f.home, "moved-x"));
  const gone = () => f.cli("scan").out.gone.map((g) => g.path);
  const [path] = gone();
  const refusal = f.cli("forget", "--path", path);
  assert.equal(refusal.status, 1);
  assert.match(refusal.out.reason, /second yes/);
  assert.deepEqual(gone(), [path]);
  const done = f.cli("forget", "--path", path, "--confirmed");
  assert.deepEqual([done.status, done.out.ok, done.out.stranded.map((c) => c.subject)], [0, true, ["stranded"]]);
  assert.deepEqual(gone(), []);
});

test("run as a process, discard deletes an archive learn has read", () => {
  const f = processFixture();
  writeInto(f.ready("a"), "notes/a.md", "a");
  const { archive } = closeAsProcess(f).out.saved;
  checkpoint(f, new Date(Date.now() + 60_000).toISOString());
  const done = f.cli("discard", "--file", archive);
  assert.deepEqual([done.status, done.out.ok], [0, true], done.out.reason);
  assert.equal(existsSync(archive), false);
});

test("a name outside ASCII, of a file or a link's target, is saved as it is and the worktree closed", async (t) => {
  // Which tar ran: on a Windows runner it is not known beforehand.
  t.diagnostic(`tar: ${spawnSync("tar", ["--version"], { encoding: "utf8" }).stdout?.split(/\r?\n/)[0]}`);
  const { f, d } = accented();
  try {
    await f.close("a");
  } catch (error) {
    // Only for Windows is it unsettled whether tar keeps such a name; there the worktree may stay.
    if (process.platform !== "win32") throw error;
    assert.match(error.message, /archive/);
    assert.equal(readFileSync(join(d, "notes", NAME), "utf8"), "text");
    return;
  }
  assert.equal(existsSync(d), false);
  const archive = join(f.repo, ".devcycle", readdirSync(join(f.repo, ".devcycle")).find((n) => n.endsWith(".tar.gz")));
  const out = makeTempDir("devcycle-close-cli-");
  assert.equal(spawnSync("tar", ["-x", "-z", "-f", "-"], { cwd: out, input: readFileSync(archive) }).status, 0);
  assert.equal(readFileSync(join(out, "notes", NAME), "utf8"), "text");
  if (process.platform !== "win32") assert.equal(readlinkSync(join(out, "notes", "link")).normalize(), NAME);
});

test("an accented file with other bytes, or a link with another target, fails the proof", { skip: process.platform === "win32" }, async () => {
  const spoil = {
    [NAME]: (out) => writeInto(out, `notes/${NAME}`, "other"),
    link: (out) => relink(join(out, "notes", "link"), () => "elsewhere"),
  };
  for (const [entry, change] of Object.entries(spoil)) {
    const { f, d } = accented();
    await assert.rejects(f.close("a", {}, { run: afterUnpacking(change) }), /does not hold/, entry);
    assert.equal(existsSync(d), true, entry);
  }
});

test("a link's target unpacked in another spelling passes only where both spellings name one file", { skip: process.platform === "win32" }, async () => {
  const { f, d } = accented();
  const respell = (out) => relink(join(out, "notes", "link"), (target) => target.normalize("NFD"));
  const closing = f.close("a", {}, { run: afterUnpacking(respell) });
  if (keepsBothSpellings()) await assert.rejects(closing, /does not hold notes\/link/);
  else await closing;
  assert.equal(existsSync(d), keepsBothSpellings());
});

test("two names that differ only in their spelling are each compared with their own", { skip: process.platform === "win32" || !keepsBothSpellings() }, async () => {
  const [one, other] = ["notes/\u00e9.md", "notes/e\u0301.md"];
  const both = () => {
    const f = fixture();
    const d = f.ready("a");
    writeInto(d, one, "one");
    writeInto(d, other, "other");
    return { f, d };
  };
  const swapped = both();
  const swap = (out) => {
    writeInto(out, one, "other");
    writeInto(out, other, "one");
  };
  await assert.rejects(swapped.f.close("a", {}, { run: afterUnpacking(swap) }), /does not hold/);
  const kept = both();
  await kept.f.close("a");
  assert.equal(existsSync(kept.d), false);
});
