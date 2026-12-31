import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, chmodSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { basename, join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { OWNERS, makeTempDir } from "../../scripts/temp-dir.mjs";
import "./helpers.mjs";

const HELPER = pathToFileURL(fileURLToPath(new URL("../../scripts/temp-dir.mjs", import.meta.url))).href;

// The helper's whole contract is observable only after its own process has exited, so every
// case here runs the code in a child and inspects what it left behind. Asserting on the
// registry from inside this process would prove nothing about cleanup.
function runChild(body) {
  return spawnSync(process.execPath, ["--input-type=module", "-e", body], { encoding: "utf8" });
}

test("the directory is gone once the creating process exits", () => {
  const r = runChild(`
    import { existsSync } from "node:fs";
    import { makeTempDir } from ${JSON.stringify(HELPER)};
    const dir = makeTempDir("tdtest-exit-");
    if (!existsSync(dir)) { console.error("missing while running"); process.exit(2); }
    console.log(dir);
  `);
  assert.equal(r.status, 0, r.stderr);
  const dir = r.stdout.trim();
  assert.notEqual(dir, "");
  assert.equal(existsSync(dir), false, `leaked ${dir}`);
});

test("a process that throws still cleans up", () => {
  const r = runChild(`
    import { makeTempDir } from ${JSON.stringify(HELPER)};
    console.log(makeTempDir("tdtest-throw-"));
    throw new Error("boom");
  `);
  assert.equal(r.status, 1);
  const dir = r.stdout.trim();
  assert.notEqual(dir, "");
  assert.equal(existsSync(dir), false, `leaked ${dir}`);
});

test("many calls arm exactly one exit listener", () => {
  const r = runChild(`
    import { makeTempDir } from ${JSON.stringify(HELPER)};
    for (let i = 0; i < 20; i++) makeTempDir("tdtest-listeners-");
    console.log(process.listenerCount("exit"));
  `);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "1");
  assert.equal(r.stderr.includes("MaxListenersExceededWarning"), false, r.stderr);
});

test("an unremovable directory does not change the exit status", { skip: process.getuid?.() === 0 ? "runs as root, where mode 0 does not deny access" : process.platform === "win32" && "POSIX only: a directory mode of 0 does not stop its removal on Windows" }, () => {
  const r = runChild(`
    import { mkdirSync, chmodSync } from "node:fs";
    import { join } from "node:path";
    import { makeTempDir } from ${JSON.stringify(HELPER)};
    const dir = makeTempDir("tdtest-locked-");
    mkdirSync(join(dir, "child"));
    chmodSync(dir, 0o000);
    console.log(dir);
  `);
  assert.equal(r.status, 0, r.stderr);
  const dir = r.stdout.trim();
  // The removal failed, which is the point: the directory is still there and the child still
  // exited 0. Unlock and remove it here so this test does not become the leak it is testing.
  assert.equal(existsSync(dir), true);
  chmodSync(dir, 0o700);
  rmSync(dir, { recursive: true, force: true });
});

// A temp root of its own, so no other process on this machine sweeps it while a test looks.
function privateRoot() {
  const root = makeTempDir("tdtest-root-");
  return { root, env: { ...process.env, TMPDIR: root, TMP: root, TEMP: root } };
}
const ownerRecords = (root) => readdirSync(join(root, OWNERS));

// Starts a child that makes a temp directory, prints it and runs `then`; resolves once it has printed.
async function startOwner(env, then = "setInterval(() => {}, 1000);") {
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { spawnSync } from "node:child_process";
    import { makeTempDir } from ${JSON.stringify(HELPER)};
    console.log(makeTempDir("tdtest-signal-"));
    ${then}
  `], { stdio: ["ignore", "pipe", "inherit"], env });
  const ended = once(child, "exit");
  const [chunk] = await once(child.stdout, "data");
  return { child, ended, dir: String(chunk).trim() };
}
const makeOneIn = (env) => spawnSync(process.execPath, ["--input-type=module", "-e",
  `import { makeTempDir } from ${JSON.stringify(HELPER)}; makeTempDir("tdtest-next-");`], { encoding: "utf8", env });

for (const signal of ["SIGINT", "SIGTERM", "SIGKILL"])
  test(`a directory left by ${signal} is removed by the next process that makes one (#740)`, async () => {
    const { root, env } = privateRoot();
    const { child, ended, dir } = await startOwner(env);
    child.kill(signal);
    const [, endSignal] = await ended;
    assert.equal(endSignal, signal, "the process must still end by the signal");
    const next = makeOneIn(env);
    assert.equal(next.status, 0, next.stderr);
    assert.equal(existsSync(dir), false, `leaked ${dir}`);
    assert.deepEqual(ownerRecords(root), [], "no record outlives its directories");
  });

test("a signal stops a script between blocking child processes at once, not after its remaining work (#740)", async () => {
  const { env } = privateRoot();
  const { child, ended } = await startOwner(env,
    `for (let i = 0; i < 20; i++) spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 500)"]);`);
  child.kill("SIGTERM");
  const [code, endSignal] = await ended;
  assert.equal(endSignal, "SIGTERM");
  assert.equal(code, null);
});

test("a directory whose owner still runs is left alone", async () => {
  const { env } = privateRoot();
  const { child, ended, dir } = await startOwner(env);
  assert.equal(makeOneIn(env).status, 0);
  assert.equal(existsSync(dir), true, "a live process lost its directory");
  child.kill("SIGKILL");
  await ended;
});

test("a dead owner's record removes nothing outside the temp root, and another scope's record is left alone", async () => {
  const { root, env } = privateRoot();
  const { child, ended } = await startOwner(env);
  child.kill("SIGKILL");
  await ended;
  const outside = makeTempDir("tdtest-outside-");
  const [mine] = ownerRecords(root);
  appendFileSync(join(root, OWNERS, mine), `../${basename(outside)}\n${outside}\n..\n.\n`);
  mkdirSync(join(root, "foreign"));
  const foreign = mine.replace(/^[0-9a-f]{12}/, "0".repeat(12));
  writeFileSync(join(root, OWNERS, foreign), "foreign\n");
  assert.equal(makeOneIn(env).status, 0);
  assert.equal(existsSync(outside), true);
  assert.equal(existsSync(join(root, "foreign")), true);
  assert.deepEqual(ownerRecords(root), [foreign]);
});
