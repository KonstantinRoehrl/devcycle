import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import platform from "../../workflows/lib/platform.js";
import agentCli from "../../workflows/lib/agent-cli.js";
import { makeFakeBin } from "./helpers.mjs";

const {
  resolveCommand, spawnSpec, quoteCmdShimArg, projectSlug, toPosixPath, repoPath, isWindows, shCommand, parseMsysPs, treeTarget, signalTree, treeAlive, killChildTree, processStartTime, startTimeMatches, holderAlive, gitRootFromExecPath, msysTool,
  FAKE_BIN_MARKER, GUARDED_TOOLS,
} = platform;
const WINDOWS = process.platform === "win32";

// A bin dir holding an executable `name` that prints "real", with no fake-bin marker: stands in for an installed CLI.
function realLookingBin(name) {
  const dir = makeTempDir("devcycle-test-realbin-");
  writeFileSync(join(dir, name), `#!/usr/bin/env node\nprocess.stdout.write("real")\n`, { mode: 0o755 });
  if (WINDOWS) writeFileSync(join(dir, `${name}.cmd`), `@"${process.execPath}" "%~dp0${name}" %*\r\n`);
  return dir;
}
const underTest = (PATH) => ({ ...process.env, PATH, NODE_TEST_CONTEXT: "child-v8" });

test("GUARDED_TOOLS names the CLIs a test must never reach for real", () => {
  assert.deepEqual([...GUARDED_TOOLS], ["claude", "gh", "codex"]);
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

test("outside the test runner, spawnSpec never refuses", () => {
  const env = { ...underTest(realLookingBin("gh")) };
  delete env.NODE_TEST_CONTEXT;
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

test("spawnSpec leaves a command as given off Windows", () => {
  assert.deepEqual(spawnSpec("mytool", ["-p", "x"], { platform: "linux", env: { PATH: "" } }), { file: "mytool", args: ["-p", "x"], options: {} });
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

test("msysTool on Windows names the tool and Git for Windows when it cannot find it", { skip: process.platform !== "win32" && "Windows only: it checks files on this machine" }, () => {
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
