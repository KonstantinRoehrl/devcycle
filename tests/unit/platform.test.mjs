import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import platform from "../../workflows/lib/platform.js";
import agentCli from "../../workflows/lib/agent-cli.js";
import { makeFakeBin } from "./helpers.mjs";

const {
  resolveCommand, spawnSpec, quoteCmdShimArg, projectSlug, toPosixPath, repoPath, isWindows, processStartTime, startTimeMatches, holderAlive, gitRootFromExecPath, msysTool,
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
