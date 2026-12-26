import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import childProcess, { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import platform from "../../workflows/lib/platform.js";
import agentCli from "../../workflows/lib/agent-cli.js";
import { makeFakeBin } from "./helpers.mjs";

const {
  resolveCommand, spawnSpec, promptArgs, quoteCmdShimArg, projectSlug, toPosixPath, repoPath, currentPlatform, isWindows, shCommand, parseMsysPs, treeTarget, signalTree, treeAlive, killChildTree, processStartTime, startTimeMatches, holderAlive, gitRootFromExecPath, msysTool,
  listProcesses, parseCimProcesses, joinWindowsRows,
  FAKE_BIN_MARKER, GUARDED_TOOLS,
} = platform;
const WINDOWS = process.platform === "win32";
const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

// A bin dir holding an executable `name` that prints "real", with no fake-bin marker: stands in for an installed CLI.
function realLookingBin(name) {
  const dir = makeTempDir("devcycle-test-realbin-");
  writeFileSync(join(dir, name), `#!/usr/bin/env node\nprocess.stdout.write("real")\n`, { mode: 0o755 });
  if (WINDOWS) writeFileSync(join(dir, `${name}.cmd`), `@"${process.execPath}" "%~dp0${name}" %*\r\n`);
  return dir;
}
const underTest = (PATH) => ({ ...process.env, PATH, NODE_TEST_CONTEXT: "child-v8" });

test("GUARDED_TOOLS names the CLIs a test must never reach for real", () => {
  assert.deepEqual([...GUARDED_TOOLS], ["claude", "gh"]);
  assert.ok(Object.isFrozen(GUARDED_TOOLS));
});

test("makeFakeBin marks its bin dir as a fake", () => {
  const dir = makeFakeBin("claude", "process.stdout.write('fake')");
  assert.ok(existsSync(join(dir, FAKE_BIN_MARKER)), "makeFakeBin must write the fake-bin marker");
});

test("under the test runner, spawnSpec refuses a guarded CLI that is not a fake", () => {
  for (const tool of GUARDED_TOOLS) {
    const env = underTest(realLookingBin(tool));
    assert.throws(() => spawnSpec(tool, ["--version"], { env }), new RegExp(`refusing to start the real ${tool} \\(.+\\) under the test runner: put a fake first on PATH with makeFakeBin`));
  }
});

test("under the test runner, spawnSpec allows a fake, an unguarded tool, and a guarded tool that is not installed", () => {
  const fake = makeFakeBin("claude", "process.stdout.write('fake')");
  assert.doesNotThrow(() => spawnSpec("claude", [], { env: underTest(fake) }));
  assert.doesNotThrow(() => spawnSpec("mytool", [], { env: underTest(realLookingBin("mytool")) }));
  assert.doesNotThrow(() => spawnSpec("gh", [], { env: underTest(makeTempDir("devcycle-test-emptybin-")) }));
});

// A probe test file that asks the layer for a real-looking, unmarked claude. It fails unless the layer
// refuses, and prints REFUSED only after it did. Importing the helpers is what every unit test file does.
function writeGuardProbe() {
  const dir = makeTempDir("devcycle-test-probe-");
  const file = join(dir, "probe.test.mjs");
  const url = (rel) => JSON.stringify(pathToFileURL(join(REPO_ROOT, rel)).href);
  writeFileSync(file, [
    `import test from "node:test";`,
    `import assert from "node:assert/strict";`,
    `import platform from ${url("workflows/lib/platform.js")};`,
    `import ${url("tests/unit/helpers.mjs")};`,
    `test("probe", () => {`,
    `  const env = { ...process.env, PATH: ${JSON.stringify(realLookingBin("claude"))} };`,
    `  assert.throws(() => platform.spawnSpec("claude", [], { env }), /refusing to start the real claude/);`,
    `  console.log("REFUSED");`,
    `});`,
  ].join("\n"));
  return file;
}

// The environment of a test file started by hand: nothing the runner or a helper would have set.
function bareEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(NODE_TEST_CONTEXT|DEVCYCLE_TEST_HARNESS)$/i.test(key)) delete env[key];
  return env;
}

for (const [label, flags] of [
  ["node --test", ["--test"]],
  ["node with no runner", []],
  ["node --test --test-isolation=none", ["--test", "--test-isolation=none"]],
]) {
  test(`spawnSpec refuses an unmarked real claude in a test file started with ${label}`, () => {
    const r = spawnSync(process.execPath, [...flags, writeGuardProbe()], { env: bareEnv(), encoding: "utf8" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /REFUSED/, r.stdout + r.stderr);
  });
}

test("a test file imports the helpers, which turn the guard on in this process and in what it launches", () => {
  assert.equal(process.env.DEVCYCLE_TEST_HARNESS, "1");
  assert.throws(() => spawnSpec("gh", [], { env: { ...process.env, PATH: realLookingBin("gh") } }), /refusing to start the real gh/);
});

test("under node --test, the runner still marks a test file that does not import the helpers", () => {
  const probe = join(makeTempDir("devcycle-test-probe-"), "marked.test.mjs");
  writeFileSync(probe, `import test from "node:test";\nimport assert from "node:assert/strict";\ntest("marked", () => assert.ok(process.env.NODE_TEST_CONTEXT, "node --test no longer sets NODE_TEST_CONTEXT"));\n`);
  const r = spawnSync(process.execPath, ["--test", probe], { env: bareEnv(), encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test("outside the test runner, spawnSpec never refuses", () => {
  const env = { ...underTest(realLookingBin("gh")) };
  delete env.NODE_TEST_CONTEXT;
  delete env.DEVCYCLE_TEST_HARNESS;
  assert.doesNotThrow(() => spawnSpec("gh", ["--version"], { env }));
});

test("resolveCommand off Windows returns the first PATH entry holding the command, or null", { skip: WINDOWS && "POSIX only: a ':'-separated PATH, which a Windows drive path contains" }, () => {
  const first = realLookingBin("tool1"), second = realLookingBin("tool1");
  const PATH = [makeTempDir("devcycle-test-emptybin-"), first, second].join(":");
  assert.equal(resolveCommand("tool1", { platform: "linux", env: { PATH } }), join(first, "tool1"));
  assert.equal(resolveCommand("absent-tool", { platform: "linux", env: { PATH } }), null);
});

test("on Windows a fake .cmd first on PATH wins over a real .exe later on it (#419 RC4)", { skip: !WINDOWS && "Windows only" }, () => {
  const fake = makeFakeBin("claude", "process.stdout.write('fake')");
  const real = makeTempDir("devcycle-test-realbin-");
  writeFileSync(join(real, "claude.exe"), "");
  const env = { ...process.env, PATH: [fake, real].join(delimiter) };
  assert.equal(resolveCommand("claude", { env }).toLowerCase(), join(fake, "claude.cmd").toLowerCase());
  const spec = spawnSpec("claude", ["x"], { env });
  assert.match(spec.file, /cmd\.exe$/i);
  const r = spawnSync(spec.file, spec.args, { ...spec.options, env, encoding: "utf8", windowsHide: true });
  assert.equal(r.stdout, "fake");
});

// A Windows shell that names the variable `Path` gives process.env a `Path`, and `{ ...process.env, PATH: fake }`
// then holds both spellings. Node starts the child with the first key in code-unit order, so a lookup that
// picks another spelling resolves a different PATH than the child will run with.
test("an env holding PATH and Path under win32 is read as Node starts a child with it: the first key in code-unit order", { skip: !WINDOWS && "Windows only: it resolves files on this machine" }, () => {
  const fake = makeFakeBin("claude", "process.stdout.write('fake')");
  const real = realLookingBin("claude");
  const env = { Path: real, PATH: fake, NODE_TEST_CONTEXT: "child-v8" };
  assert.equal(resolveCommand("claude", { platform: "win32", env }).toLowerCase(), join(fake, "claude.cmd").toLowerCase());
  assert.doesNotThrow(() => spawnSpec("claude", [], { platform: "win32", env }));
  assert.equal(resolveCommand("claude", { platform: "win32", env: { PATH: real, Path: fake } }).toLowerCase(), join(real, "claude.cmd").toLowerCase());
});

test("an env that spells PATH only as Path still resolves through it under win32", { skip: !WINDOWS && "Windows only: it resolves files on this machine" }, () => {
  const fake = makeFakeBin("claude", "process.stdout.write('fake')");
  const env = { Path: fake, NODE_TEST_CONTEXT: "child-v8" };
  assert.equal(resolveCommand("claude", { platform: "win32", env }).toLowerCase(), join(fake, "claude.cmd").toLowerCase());
  assert.doesNotThrow(() => spawnSpec("claude", [], { platform: "win32", env }));
});

test("systemRoot reads the first of several spellings in code-unit order, whatever the host OS", () => {
  assert.equal(platform.systemRoot({ SystemRoot: "C:\\Stale", SYSTEMROOT: "D:\\Win" }), "D:\\Win");
  assert.equal(platform.systemRoot({ SystemRoot: "D:\\Win" }), "D:\\Win");
  assert.equal(platform.systemRoot({}), "C:\\Windows");
});

test("spawnSpec leaves a command as given off Windows", () => {
  assert.deepEqual(spawnSpec("mytool", ["-p", "x"], { platform: "linux", env: { PATH: "" } }), { file: "mytool", args: ["-p", "x"], options: {} });
});

// A shim's command line ends at its first newline and cannot pass 8191 characters (#562), so a prompt
// reaches a .cmd or .bat on stdin. A path with its extension resolves as given, so this runs on any OS.
test("promptArgs hands a .cmd or .bat shim its prompt on stdin under win32, and every other command its prompt as the last argument", () => {
  const dir = makeTempDir("devcycle-test-promptargs-");
  for (const name of ["claude.cmd", "claude.BAT", "claude.exe"]) writeFileSync(join(dir, name), "");
  const prompt = `line one\nline "two" %PATH% ^caret ${"x".repeat(9000)}`;
  const args = ["-p", "--model", "m"];
  for (const shim of ["claude.cmd", "claude.BAT"]) {
    assert.deepEqual(promptArgs(join(dir, shim), args, prompt, { platform: "win32", env: {} }), { args: ["-p", "--model", "m"], input: prompt }, `${shim} must get the prompt on stdin`);
  }
  assert.deepEqual(promptArgs(join(dir, "claude.exe"), args, prompt, { platform: "win32", env: {} }), { args: [...args, prompt], input: undefined });
  assert.deepEqual(promptArgs(join(dir, "claude.cmd"), args, prompt, { platform: "linux", env: {} }), { args: [...args, prompt], input: undefined });
  assert.deepEqual(args, ["-p", "--model", "m"], "the caller's array must not change");
});

test("promptArgs passes an unresolvable command its prompt as an argument, and never refuses a real CLI itself", () => {
  assert.deepEqual(promptArgs("no-such-tool-562", ["-p"], "q", { platform: "win32", env: { PATH: "" } }), { args: ["-p", "q"], input: undefined });
  // The guard stays in spawnSpec, inside run()'s try, so a refused claude still comes back as { ok: false }.
  assert.doesNotThrow(() => promptArgs("claude", ["-p"], "q", { env: underTest(realLookingBin("claude")) }));
});

test("quoteCmdShimArg quotes for the C runtime, then escapes every cmd.exe metacharacter twice: once for cmd /c, once for the shim's %*", () => {
  assert.equal(quoteCmdShimArg("plain"), '^^^"plain^^^"');
  assert.equal(quoteCmdShimArg("a b"), '^^^"a^^^ b^^^"');
  assert.equal(quoteCmdShimArg('{"mcpServers":{}}'), '^^^"{\\^^^"mcpServers\\^^^":{}}^^^"');
  assert.equal(quoteCmdShimArg("back\\slash\\"), '^^^"back\\slash\\\\^^^"');
  assert.equal(quoteCmdShimArg(""), '^^^"^^^"');
});

// npm installs claude on Windows as a claude.cmd shim, which re-parses its arguments through cmd.exe's
// `%*`; each list must reach the program unchanged, by explicit path and by a bare name on PATH.
test("spawnSpec hands a .cmd shim every argument unchanged, by path and by bare name on PATH", { skip: process.platform !== "win32" && "Windows only" }, () => {
  const dir = makeFakeBin("claude", "process.stdout.write(JSON.stringify(process.argv.slice(2)))");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PATH"));
  env.PATH = dir;
  const lists = [
    ["-p", "/devcycle:continue --drive .devcycle/state.md", "--model", "claude-opus-5-5"],
    ["--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}'],
    ["--settings", JSON.stringify({ enabledPlugins: { "a@b": false, "c@d e": false } })],
    ["", "a b", 'q"uote', "back\\slash\\", 'tr\\"icky', "%PATH%", "^caret", "a&b", "a|b", "<x>", "(paren)", "!bang!", "semi;colon", "com,ma", "C:\\Program Files\\x"],
  ];
  for (const cmd of [join(dir, "claude"), "claude"]) {
    for (const args of lists) {
      const spec = spawnSpec(cmd, args, { env });
      assert.match(spec.file, /cmd\.exe$/i, `${cmd} must run through cmd.exe`);
      const r = spawnSync(spec.file, spec.args, { ...spec.options, env, encoding: "utf8", windowsHide: true });
      assert.equal(r.status, 0, `${cmd} ${JSON.stringify(args)}: ${r.error ?? r.stderr}`);
      assert.deepEqual(JSON.parse(r.stdout), args, `${cmd} must receive ${JSON.stringify(args)}`);
    }
  }
});

test("agent-cli hands out the layer's own spawnSpec and quoteCmdShimArg", () => {
  assert.equal(agentCli.spawnSpec, spawnSpec);
  assert.equal(agentCli.quoteCmdShimArg, quoteCmdShimArg);
});

test("agent-cli's run() resolves its command through spawnSpec, so a fake first on PATH runs", async () => {
  const fake = makeFakeBin("claude", "process.stdout.write('fake')");
  const res = await agentCli.run("claude", [], { env: { ...process.env, PATH: [fake, process.env.PATH].join(delimiter) }, timeoutMs: 30000 });
  assert.equal(res.spawnError, undefined, String(res.stderr));
  assert.equal(res.stdout, "fake");
});

test("projectSlug is Claude Code's project-directory name: every non-alphanumeric character becomes -", () => {
  assert.equal(projectSlug("C:\\work\\my_repo.v2"), "C--work-my-repo-v2");
  assert.equal(projectSlug("/srv/my_repo.v2"), "-srv-my-repo-v2");
});

test("toPosixPath turns backslashes into slashes on win32 and nowhere else", () => {
  assert.equal(toPosixPath(".devcycle\\reports\\1.md", { platform: "win32" }), ".devcycle/reports/1.md");
  assert.equal(toPosixPath("odd\\name.md", { platform: "linux" }), "odd\\name.md");
});

test("repoPath is the forward-slash path relative to the repo root, on either platform", () => {
  assert.equal(repoPath("C:\\r", "C:\\r\\.devcycle\\reports\\1.md", { platform: "win32" }), ".devcycle/reports/1.md");
  assert.equal(repoPath("/r", "/r/.devcycle/reports/1.md", { platform: "linux" }), ".devcycle/reports/1.md");
});

test("currentPlatform returns the injected platform, else this process's", () => {
  assert.equal(currentPlatform({ platform: "linux" }), "linux");
  assert.equal(currentPlatform(), process.platform);
});

test("isWindows answers for the platform it is given", () => {
  assert.equal(isWindows({ platform: "win32" }), true);
  assert.equal(isWindows({ platform: "darwin" }), false);
});

test("startTimeMatches: no readable process never matches; an unrecorded start is the caller's call", () => {
  const t = "Mon Jan  1 00:00:00 2024";
  assert.equal(startTimeMatches(null, t, { whenUnknown: true }), false);
  assert.equal(startTimeMatches(t, null, { whenUnknown: true }), true);
  assert.equal(startTimeMatches(t, null, { whenUnknown: false }), false);
  assert.equal(startTimeMatches("Mon Jan  1 00:00:02 2024", t, { whenUnknown: false }), true);
  assert.equal(startTimeMatches("Mon Jan  1 00:00:03 2024", t, { whenUnknown: true }), false);
  assert.equal(startTimeMatches("garbled", "garbled", { whenUnknown: false }), true);
  assert.equal(startTimeMatches("garbled", "other", { whenUnknown: true }), false);
});

test("gitRootFromExecPath finds Git for Windows' root from any of its toolchain layouts", () => {
  assert.equal(gitRootFromExecPath("C:/Program Files/Git/ucrt64/libexec/git-core"), "C:/Program Files/Git");
  assert.equal(gitRootFromExecPath("C:\\Program Files\\Git\\mingw64\\libexec\\git-core"), "C:\\Program Files\\Git");
  assert.equal(gitRootFromExecPath("/usr/lib/git-core"), null);
});

test("msysTool off Windows is the bare tool name", () => {
  assert.equal(msysTool("ps", { platform: "linux" }), "ps");
});

test("msysTool on Windows finds sh, ps and kill under Git for Windows' usr/bin", { skip: process.platform !== "win32" && "Windows only: it checks files on this machine" }, () => {
  for (const name of ["sh", "ps", "kill"]) assert.match(msysTool(name), new RegExp(`[\\\\/]usr[\\\\/]bin[\\\\/]${name}\\.exe$`, "i"));
});

test("msysTool on Windows names the tool and Git for Windows when it cannot find it", () => {
  const fakeRoot = makeTempDir("devcycle-test-gitroot-");
  assert.throws(() => msysTool("kill", { platform: "win32", env: {}, execPath: join(fakeRoot, "ucrt64", "libexec", "git-core") }),
    /devcycle on Windows needs Git for Windows: kill\.exe was not found under .+ — install Git for Windows, or set CLAUDE_CODE_GIT_BASH_PATH/);
});

test("processStartTime reads this process's start time in the ps lstart shape", () => {
  assert.match(processStartTime(process.pid) ?? "", /^[A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d \d{4}$/);
});

test("holderAlive: this process with its own start is alive; with another start it is not", () => {
  const own = processStartTime(process.pid);
  assert.equal(holderAlive(process.pid, own), true);
  assert.equal(holderAlive(process.pid, "Mon Jan  1 00:00:00 2001"), false);
});

const MSYS_HEADER = "      PID    PPID    PGID     WINPID   TTY         UID    STIME COMMAND\n";
const msysRow = (pid, ppid, pgid, winpid, command = "/usr/bin/sh") =>
  `${String(pid).padStart(9)} ${String(ppid).padStart(7)} ${String(pgid).padStart(7)} ${String(winpid).padStart(10)}  ?         197615 16:12:32 ${command}`;

// Stands in for every OS call the tree functions make, and records each one.
function fakeOs({ rows = [], psFails = false, kill = {}, msysKill = 0, taskkill = 0 } = {}) {
  const calls = [];
  const spawnSync = (file, args) => {
    calls.push([file, ...args]);
    if (file === "PS") return psFails ? { status: 1, stdout: "", stderr: "ps: broken\n" } : { status: 0, stdout: MSYS_HEADER + rows.join("\n") + "\n", stderr: "" };
    if (file === "KILL") return { status: msysKill, stdout: "", stderr: msysKill ? "kill: No such process\n" : "" };
    if (/taskkill\.exe$/i.test(file)) return { status: taskkill, stdout: "", stderr: "" };
    throw new Error(`unexpected spawn of ${file}`);
  };
  const killFn = (pid, sig) => {
    calls.push(["kill", pid, sig]);
    if (kill[pid]) throw Object.assign(new Error(kill[pid]), { code: kill[pid] });
    return true;
  };
  const opts = (platform) => ({ platform, env: { SystemRoot: "C:\\Windows" }, spawnSync, kill: killFn, tool: (name) => name.toUpperCase(), waitMs: 100 });
  return { calls, opts };
}
const fakeChild = (pid, { reaped = false } = {}) => {
  const killed = [];
  return { pid, exitCode: reaped ? 0 : null, signalCode: null, killed, kill: (sig) => killed.push(sig) };
};

test("parseMsysPs reads Git for Windows' ps -l, including a status flag, a date STIME and a command with spaces", () => {
  const text = MSYS_HEADER + [
    "     5327       1    5266      28052  ?         197615 15:15:00 /usr/bin/bash",
    "     5329    5327    5266      21028  ?         197615 15:15:00 /c/Program Files/nodejs/node",
    "I    6001    6000    6000      30000  pty0      197615   Dec 08 /usr/bin/bash",
  ].join("\n") + "\n";
  assert.deepEqual(parseMsysPs(text), [
    { pid: 5327, ppid: 1, pgid: 5266, winpid: 28052, tty: "?", command: "/usr/bin/bash" },
    { pid: 5329, ppid: 5327, pgid: 5266, winpid: 21028, tty: "?", command: "/c/Program Files/nodejs/node" },
    { pid: 6001, ppid: 6000, pgid: 6000, winpid: 30000, tty: "pty0", command: "/usr/bin/bash" },
  ]);
});

test("treeTarget: a POSIX group, a native Windows tree, or the MSYS group of an sh found by its Windows pid", () => {
  const os = fakeOs({ rows: [msysRow(700, 1, 700, 4242), msysRow(701, 700, 700, 4300, "/c/node")] });
  assert.deepEqual(treeTarget(fakeChild(4242), { viaMsysSh: true }, os.opts("linux")), { kind: "posix", pid: 4242, pgid: 4242 });
  assert.deepEqual(treeTarget(fakeChild(4242), { viaMsysSh: false }, os.opts("win32")), { kind: "native", pid: 4242, pgid: 4242 });
  assert.deepEqual(treeTarget(fakeChild(4242), { viaMsysSh: true }, os.opts("win32")), { kind: "msys", pid: 4242, pgid: 700 });
});

test("treeTarget: an sh already gone has an unknown group; a failed or silent listing throws", () => {
  const gone = fakeOs({ kill: { 4242: "ESRCH" } });
  assert.deepEqual(treeTarget(fakeChild(4242), { viaMsysSh: true }, gone.opts("win32")), { kind: "msys", pid: 4242, pgid: null });
  assert.throws(() => treeTarget(fakeChild(4242), { viaMsysSh: true }, fakeOs({ psFails: true }).opts("win32")), /cannot list processes with PS -l: ps: broken/);
  assert.throws(() => treeTarget(fakeChild(4242), { viaMsysSh: true }, fakeOs().opts("win32")), /cannot find the MSYS process group of sh \(Windows pid 4242\)/);
});

test("signalTree on POSIX signals the group: delivered, gone on ESRCH, and any other error thrown", () => {
  const target = { kind: "posix", pid: 42, pgid: 42 };
  const ok = fakeOs();
  assert.equal(signalTree(target, "SIGTERM", ok.opts("linux")), "delivered");
  assert.deepEqual(ok.calls, [["kill", -42, "SIGTERM"]]);
  assert.equal(signalTree(target, "SIGKILL", fakeOs({ kill: { [-42]: "ESRCH" } }).opts("linux")), "gone");
  assert.throws(() => signalTree(target, "SIGKILL", fakeOs({ kill: { [-42]: "EPERM" } }).opts("linux")), /EPERM/);
});

test("signalTree on a native Windows tree runs taskkill /T /F: exit 0 delivered, 128 gone, anything else thrown", () => {
  const target = { kind: "native", pid: 4242, pgid: 4242 };
  const ok = fakeOs();
  assert.equal(signalTree(target, "SIGTERM", ok.opts("win32")), "delivered");
  assert.match(ok.calls[0][0], /System32[\\/]taskkill\.exe$/i);
  assert.deepEqual(ok.calls[0].slice(1), ["/PID", "4242", "/T", "/F"]);
  assert.equal(signalTree(target, "SIGKILL", fakeOs({ taskkill: 128 }).opts("win32")), "gone");
  assert.throws(() => signalTree(target, "SIGKILL", fakeOs({ taskkill: 1 }).opts("win32")), /taskkill \/PID 4242 \/T \/F exited 1/);
});

test("signalTree on an MSYS group runs Git for Windows' kill, and calls a failure gone only when no member is left", () => {
  const target = { kind: "msys", pid: 4242, pgid: 700 };
  const ok = fakeOs();
  assert.equal(signalTree(target, "SIGTERM", ok.opts("win32")), "delivered");
  assert.deepEqual(ok.calls, [["KILL", "-TERM", "--", "-700"]]);
  assert.equal(signalTree(target, "SIGKILL", fakeOs({ msysKill: 1 }).opts("win32")), "gone");
  assert.throws(() => signalTree(target, "SIGKILL", fakeOs({ msysKill: 1, rows: [msysRow(701, 1, 700, 4300)] }).opts("win32")), /KILL -KILL -- -700 failed/);
  assert.throws(() => signalTree(target, "SIGKILL", fakeOs({ msysKill: 1, psFails: true }).opts("win32")), /KILL -KILL -- -700 failed/);
  assert.throws(() => signalTree({ kind: "msys", pid: 4242, pgid: null }, "SIGKILL", fakeOs().opts("win32")), /MSYS process group of Windows pid 4242 is unknown/);
});

test("treeAlive answers yes, no, or cannot tell, and never reads an unreadable tree as gone", () => {
  const posix = { kind: "posix", pid: 42, pgid: 42 };
  assert.equal(treeAlive(posix, fakeOs().opts("linux")), true);
  assert.equal(treeAlive(posix, fakeOs({ kill: { [-42]: "ESRCH" } }).opts("linux")), false);
  assert.equal(treeAlive(posix, fakeOs({ kill: { [-42]: "EPERM" } }).opts("linux")), true);
  assert.equal(treeAlive(posix, fakeOs({ kill: { [-42]: "EINVAL" } }).opts("linux")), null);
  assert.equal(treeAlive({ kind: "native", pid: 4242, pgid: 4242 }, fakeOs({ kill: { 4242: "ESRCH" } }).opts("win32")), false);
  const msys = { kind: "msys", pid: 4242, pgid: 700 };
  assert.equal(treeAlive(msys, fakeOs({ rows: [msysRow(701, 1, 700, 4300)] }).opts("win32")), true);
  assert.equal(treeAlive(msys, fakeOs({ rows: [msysRow(800, 1, 800, 4400)] }).opts("win32")), false);
  assert.equal(treeAlive(msys, fakeOs({ psFails: true }).opts("win32")), null);
  assert.equal(treeAlive({ kind: "msys", pid: 4242, pgid: null }, fakeOs().opts("win32")), null);
});

test("killChildTree keeps the evidence rule: off POSIX a reaped child's ids are never signalled", () => {
  const posix = fakeOs();
  killChildTree(fakeChild(42, { reaped: true }), { kind: "posix", pid: 42, pgid: 42 }, posix.opts("linux"));
  assert.deepEqual(posix.calls, [["kill", -42, "SIGKILL"]], "a POSIX group still holding the pipes is still swept after the reap");
  for (const target of [{ kind: "msys", pid: 4242, pgid: 700 }, { kind: "native", pid: 4242, pgid: 4242 }]) {
    const os = fakeOs();
    const child = fakeChild(4242, { reaped: true });
    killChildTree(child, target, os.opts("win32"));
    assert.deepEqual([os.calls, child.killed], [[], []], `a reaped ${target.kind} child must not be signalled`);
  }
  const msys = fakeOs();
  killChildTree(fakeChild(4242), { kind: "msys", pid: 4242, pgid: 700 }, msys.opts("win32"));
  assert.deepEqual(msys.calls, [["KILL", "-KILL", "--", "-700"]]);
  const failing = fakeOs({ taskkill: 1 });
  const child = fakeChild(4242);
  killChildTree(child, { kind: "native", pid: 4242, pgid: 4242 }, failing.opts("win32"));
  assert.deepEqual(child.killed, ["SIGKILL"], "an undelivered tree kill falls back to the unreaped child itself");
});

test("shCommand runs a script through the layer's sh and keeps its exit status", () => {
  const { file, args } = shCommand("exit 7");
  if (WINDOWS) {
    assert.match(file, /[\\/]usr[\\/]bin[\\/]sh\.exe$/i);
    assert.deepEqual(args, ["-c", "exit 7\nexit $?"]);
  } else {
    assert.deepEqual({ file, args }, { file: "sh", args: ["-c", "exit 7"] });
  }
  assert.equal(spawnSync(file, args, { windowsHide: true }).status, 7);
});

const PRINT_BACKGROUND_PID = "{ cat /proc/$!/winpid 2>/dev/null || echo $!; }"; // a Windows pid under MSYS, a POSIX pid elsewhere
const gone = (pid) => { try { process.kill(pid, 0); return false; } catch (e) { return e.code === "ESRCH"; } };
async function until(check, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (check()) return true;
  return check();
}

test("an sh started through shCommand is one tree: signalTree ends it with its grandchild, and treeAlive then says so", async () => {
  const node = process.execPath.replaceAll("\\", "/");
  const { file, args } = shCommand(`"${node}" -e "setInterval(() => {}, 1000)" & ${PRINT_BACKGROUND_PID}; wait`);
  const child = spawn(file, args, { stdio: ["ignore", "pipe", "ignore"], detached: !WINDOWS, windowsHide: true });
  const grandchild = await new Promise((resolve) => {
    let out = "";
    child.stdout.on("data", (d) => { out += d; if (out.includes("\n")) resolve(Number(out.trim())); });
  });
  try {
    const target = treeTarget(child, { viaMsysSh: true });
    assert.equal(target.kind, WINDOWS ? "msys" : "posix");
    assert.equal(treeAlive(target), true);
    assert.equal(signalTree(target, "SIGKILL"), "delivered");
    assert.equal(await until(() => gone(grandchild), 3000), true, "the grandchild must die with its group");
    assert.equal(await until(() => treeAlive(target) === false, 3000), true, "treeAlive must see the group gone");
    assert.equal(signalTree(target, "SIGKILL"), "gone");
  } finally {
    try { process.kill(grandchild, "SIGKILL"); } catch { /* already gone */ }
    try { child.kill("SIGKILL"); } catch { /* already gone */ }
  }
});

// The listing's OS calls, faked so every branch runs on any OS.
function fakeListing({ ps = { status: 0, stdout: "", stderr: "" }, msys = { status: 0, stdout: MSYS_HEADER, stderr: "" }, cim = { status: 0, stdout: "", stderr: "" } } = {}) {
  const calls = [];
  const spawnSync = (file, args) => {
    calls.push([file, ...args]);
    if (file === "ps" || file === "/x/fake-ps") return ps;
    if (file === "PS") return msys;
    if (/powershell/i.test(file)) return cim;
    throw new Error(`unexpected spawn of ${file}`);
  };
  const opts = (platform, env = {}) => ({ platform, env: { SystemRoot: "C:\\Windows", ...env }, spawnSync, tool: (name) => name.toUpperCase() });
  return { calls, opts };
}

test("parseCimProcesses reads the clock line and one tab-separated row per process", () => {
  const text = "now\t639324257374071700\r\n21028\t639324225009839990\t1875000\t\"C:\\Program Files\\nodejs\\node.exe\" -e x\r\n4\t639322397612658390\t8378906250\t\r\nnot a row\r\n";
  assert.deepEqual(parseCimProcesses(text), {
    nowTicks: 639324257374071700n,
    rows: [
      { winpid: 21028, startTicks: 639324225009839990n, cpuTicks: 1875000n, command: "\"C:\\Program Files\\nodejs\\node.exe\" -e x" },
      { winpid: 4, startTicks: 639322397612658390n, cpuTicks: 8378906250n, command: "" },
    ],
  });
});

test("joinWindowsRows gives each MSYS process its age, its lifetime CPU share and its command line", () => {
  const msys = [
    { pid: 5329, ppid: 1, pgid: 5266, winpid: 21028, tty: "?", command: "/c/node" },
    { pid: 5400, ppid: 1, pgid: 5400, winpid: 999, tty: "?", command: "/usr/bin/sh" },
  ];
  const nowTicks = 10_000_000_000n;
  const cim = { nowTicks, rows: [{ winpid: 21028, startTicks: nowTicks - 1_200_000_000n, cpuTicks: 600_000_000n, command: "node.exe x" }] };
  assert.deepEqual(joinWindowsRows(msys, cim), [
    { pid: 5329, ppid: 1, pgid: 5266, tty: "?", ageSeconds: 120, cpu: 50, command: "node.exe x" },
    { pid: 5400, ppid: 1, pgid: 5400, tty: "?", ageSeconds: 0, cpu: 0, command: "/usr/bin/sh" },
  ]);
});

test("listProcesses off Windows runs ps and parses it, and a failing ps is unavailable, never empty", () => {
  const ok = fakeListing({ ps: { status: 0, stdout: "42 1 42 ?? 01:00 98.0 node x\n", stderr: "" } });
  assert.deepEqual(listProcesses(ok.opts("linux")), { ok: true, rows: [{ pid: 42, ppid: 1, pgid: 42, tty: "??", ageSeconds: 60, cpu: 98, command: "node x" }] });
  assert.deepEqual(ok.calls, [["ps", "-axww", "-o", "pid=,ppid=,pgid=,tty=,etime=,pcpu=,command="]]);
  const failing = fakeListing({ ps: { status: 1, stdout: "", stderr: "ps: unknown option -- x\n" } });
  assert.deepEqual(listProcesses(failing.opts("linux")), { ok: false, reason: "ps exited 1: ps: unknown option -- x" });
});

test("listProcesses on Windows joins MSYS ps -l with the CIM listing on the Windows pid", () => {
  const nowTicks = 10_000_000_000n;
  const os = fakeListing({
    msys: { status: 0, stdout: MSYS_HEADER + msysRow(5329, 1, 5266, 21028, "/c/node") + "\n", stderr: "" },
    cim: { status: 0, stdout: `now\t${nowTicks}\r\n21028\t${nowTicks - 1_200_000_000n}\t600000000\tnode.exe x\r\n`, stderr: "" },
  });
  assert.deepEqual(listProcesses(os.opts("win32")), { ok: true, rows: [{ pid: 5329, ppid: 1, pgid: 5266, tty: "?", ageSeconds: 120, cpu: 50, command: "node.exe x" }] });
  assert.deepEqual(os.calls[0], ["PS", "-l"]);
  assert.match(os.calls[1].at(-1), /Get-CimInstance Win32_Process/);
});

test("listProcesses on Windows is unavailable when PowerShell or Git for Windows' ps fails, naming what failed", () => {
  const cimFails = fakeListing({ cim: { status: 1, stdout: "", stderr: "Zugriff verweigert\r\n" } });
  assert.deepEqual(listProcesses(cimFails.opts("win32")), { ok: false, reason: "Get-CimInstance Win32_Process through PowerShell exited 1: Zugriff verweigert" });
  const noGit = fakeListing();
  const opts = { ...noGit.opts("win32"), tool: () => { throw new Error("devcycle on Windows needs Git for Windows: ps.exe was not found"); } };
  assert.deepEqual(listProcesses(opts), { ok: false, reason: "devcycle on Windows needs Git for Windows: ps.exe was not found" });
});

test("both PowerShell queries get a module path when the environment has none, and keep the one it has", (t) => {
  const seen = [];
  const run = (file, args, options) => {
    if (/powershell/i.test(file)) seen.push(options.env);
    return { status: 0, stdout: "", stderr: "" };
  };
  t.mock.method(childProcess, "spawnSync", run);
  const envsOf = (env) => {
    seen.length = 0;
    // Another pid: a process's own start time is read once and kept.
    processStartTime(process.ppid, { platform: "win32", env });
    listProcesses({ platform: "win32", env, spawnSync: run, tool: (name) => name });
    return [...seen];
  };
  const bare = { SystemRoot: "D:\\Win", KEEP: "1" };
  const supplied = { ...bare, PSModulePath: "D:\\Win\\System32\\WindowsPowerShell\\v1.0\\Modules" };
  assert.deepEqual(envsOf(bare), [supplied, supplied]);
  assert.deepEqual(envsOf({}).map((env) => env?.PSModulePath), Array(2).fill("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules"));
  const own = { ...bare, PsModulePath: "X:\\modules" };
  assert.deepEqual(envsOf(own), [own, own]);
});

test("DEVCYCLE_PS replaces the listing with a POSIX-format fake on any OS", () => {
  const os = fakeListing({ ps: { status: 0, stdout: "7 1 7 ?? 00:05 0.0 fake\n", stderr: "" } });
  assert.equal(listProcesses(os.opts("linux", { DEVCYCLE_PS: "/x/fake-ps" })).rows[0].command, "fake");
  assert.equal(os.calls[0][0], "/x/fake-ps");
});
