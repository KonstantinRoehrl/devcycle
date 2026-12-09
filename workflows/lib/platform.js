// platform.js — every OS difference in devcycle.
//
// What a command name means, how a child is started, and which tools a test may never start for real
// differ between Windows and POSIX, as do when a process started, whether a lock's holder still runs, the
// machine's identity, and where Git for Windows keeps `sh`, `ps` and `kill`. They are answered here,
// once, so the rest of the plugin asks this module instead of checking `process.platform` itself or
// spawning a bare `claude`/`gh`/`codex`.
//
// CommonJS because the Node that runs the plugin is not pinned and nothing here may `require()` an ES
// module. Every function takes an injectable `{ platform, env }`, so a test runs the Windows and the
// POSIX branch on any OS.

"use strict";

const { readFileSync, statSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const path = require("node:path");

// A test that spawns one of these must put a fake first on PATH: a real, signed-in CLI would spend
// the developer's quota and act on their account. The marker is how spawnSpec tells a fake's bin
// directory from an installed CLI's.
const FAKE_BIN_MARKER = ".devcycle-fake-bin";
const GUARDED_TOOLS = Object.freeze(["claude", "gh", "codex"]);

// cmd.exe's metacharacters. ^ escapes one outside quotes, and a ^-escaped quote does not open one, so
// escaping every one of them leaves cmd nothing to interpret.
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

// A copied env object is no longer case-insensitive the way process.env is on Windows.
const envValue = (env, name) => env[Object.keys(env).find((key) => key.toUpperCase() === name) ?? name];
const systemRoot = (env = process.env) => envValue(env, "SYSTEMROOT") || "C:\\Windows";

const isFile = (p) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

// The file `cmd` runs as. On Windows that is the file cmd.exe would run: a name with a directory is
// looked up beside it, a bare name along PATH, each with every PATHEXT extension when it has none.
// Elsewhere it is the file the shell would run: a name with a `/` as given, a bare name in the first
// PATH entry holding it. The current directory is never searched, so a checkout cannot plant its own
// `claude`. Null when nothing is found.
function resolveCommand(cmd, { platform = process.platform, env = process.env } = {}) {
  if (platform === "win32") {
    const exts = (envValue(env, "PATHEXT") || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
    const named = (base) => (path.win32.extname(base) ? [base] : exts.map((ext) => base + ext));
    const dirs = /[\\/]/.test(cmd) ? [""] : (envValue(env, "PATH") || "").split(";").filter(Boolean);
    for (const dir of dirs) for (const candidate of named(dir ? path.win32.join(dir, cmd) : cmd)) if (isFile(candidate)) return candidate;
    return null;
  }
  if (cmd.includes("/")) return isFile(cmd) ? cmd : null;
  for (const dir of (env.PATH || "").split(":").filter(Boolean)) {
    const candidate = path.posix.join(dir, cmd);
    if (isFile(candidate)) return candidate;
  }
  return null;
}

// C-runtime quoting — backslashes doubled before a quote and at the end — then every metacharacter
// escaped twice: cmd /c strips one level, and the shim's `%*` is parsed again (npm's claude.cmd ends in
// `"…\claude.exe" %*`).
function quoteCmdShimArg(arg) {
  const quoted = `"${String(arg).replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`;
  return quoted.replace(CMD_META, "^$1").replace(CMD_META, "^$1");
}

// Under the node test runner a guarded tool may only resolve to a fake. Keyed on `env` alone so a test
// can turn the guard off by leaving NODE_TEST_CONTEXT out of it.
function refuseRealTool(cmd, { platform, env }) {
  if (!Object.keys(env).some((key) => key.toUpperCase() === "NODE_TEST_CONTEXT")) return;
  const p = platform === "win32" ? path.win32 : path.posix;
  const tool = p.parse(cmd).name.toLowerCase();
  if (!GUARDED_TOOLS.includes(tool)) return;
  const resolved = resolveCommand(cmd, { platform, env });
  if (!resolved || isFile(p.join(p.dirname(resolved), FAKE_BIN_MARKER))) return;
  throw new Error(`refusing to start the real ${tool} (${resolved}) under the test runner: put a fake first on PATH with makeFakeBin (tests/unit/helpers.mjs)`);
}

// How to start `cmd`: as given off Windows. On Windows a .exe or .com runs by its resolved path, and a
// .cmd or .bat — which Node refuses to spawn without a shell (EINVAL) — through cmd.exe.
function spawnSpec(cmd, args, { platform = process.platform, env = process.env } = {}) {
  refuseRealTool(cmd, { platform, env });
  if (platform !== "win32") return { file: cmd, args, options: {} };
  const resolved = resolveCommand(cmd, { platform, env });
  if (!resolved) return { file: cmd, args, options: {} };
  if (!/\.(cmd|bat)$/i.test(resolved)) return { file: resolved, args, options: {} };
  const line = [resolved.replace(CMD_META, "^$1"), ...args.map(quoteCmdShimArg)].join(" ");
  return {
    file: path.win32.join(systemRoot(env), "System32", "cmd.exe"),
    args: ["/d", "/s", "/c", `"${line}"`],
    options: { windowsVerbatimArguments: true },
  };
}

// Claude Code's directory name under ~/.claude/projects for a working directory: every character that is
// not a letter or digit becomes `-`. A Windows drive path therefore gains `--` and `.`/`_` are replaced too.
function projectSlug(absPath) {
  return absPath.replace(/[^A-Za-z0-9]/g, "-");
}

// A path as persisted or printed: forward slashes. Only Windows converts, because a backslash is a legal
// character in a POSIX file name.
function toPosixPath(p, { platform = process.platform } = {}) {
  return platform === "win32" ? p.replaceAll("\\", "/") : p;
}

// `p` relative to the repo `root`, forward-slashed: the form every persisted or printed repo path takes.
function repoPath(root, p, { platform = process.platform } = {}) {
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  return toPosixPath(pathApi.relative(root, p), { platform });
}

const isWindows = ({ platform = process.platform } = {}) => platform === "win32";

// .NET counts 100 ns ticks from 0001-01-01; the Unix epoch is this many of them.
const UNIX_EPOCH_TICKS = 621355968000000000n;
// Warm, a read takes ~300 ms; a first PowerShell start on a busy or scanned machine (a CI runner with ten
// test processes starting at once) can take more than three seconds, and a timed-out read of the driver's
// own start time stops it from taking its lock at all. Only a hung PowerShell ever waits this long.
const POWERSHELL_TIMEOUT_MS = 15000;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// The shape `ps -o lstart=` prints under LC_ALL=C TZ=UTC, so a lock written on Windows reads like a
// POSIX one to every `Date.parse(\`${startTime} UTC\`)`.
function lstartFromTicks(ticks) {
  const d = new Date(Number((BigInt(ticks) - UNIX_EPOCH_TICKS) / 10000n));
  const two = (n) => String(n).padStart(2, "0");
  return `${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2)} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())} ${d.getUTCFullYear()}`;
}

// `lstart` is printed in the caller's timezone and locale, so it is pinned: a lock written from one
// terminal is compared by a process started from another.
const runPs = (pid, env) => spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { ...env, LC_ALL: "C", TZ: "UTC" } });
const startTimeFrom = (ps) => (ps.status === 0 && ps.stdout.trim()) || null;

// Windows PowerShell 5.1 by absolute path, so a PATH entry cannot stand in for it; DEVCYCLE_POWERSHELL
// replaces it for tests.
function powershell(env) {
  const root = envValue(env, "SYSTEMROOT");
  return envValue(env, "DEVCYCLE_POWERSHELL") || (root ? path.win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe") : "powershell.exe");
}

// Judged by stdout alone: PowerShell's exit code for a missing pid depends on how the expression is
// written, and its error text is localized. Nothing on stdout — no such pid, another user's process,
// a PowerShell that cannot run or timed out — is null.
function readWindowsStart(pid, env) {
  if (!Number.isInteger(pid)) return null;
  const command = `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { $p.StartTime.ToUniversalTime().Ticks }`;
  const r = spawnSync(powershell(env), ["-NoProfile", "-NonInteractive", "-Command", command],
    { encoding: "utf8", windowsHide: true, timeout: POWERSHELL_TIMEOUT_MS });
  const ticks = (r.stdout ?? "").trim();
  return /^\d+$/.test(ticks) ? lstartFromTicks(ticks) : null;
}

// A process's own start never changes, and each PowerShell read costs ~300 ms.
let ownWindowsStart = null;

// When `pid` started, in the `ps -o lstart=` shape on either OS; null when it cannot be read — no such
// process, or a ps or PowerShell that cannot run. Null is "unknown", never "stopped".
function processStartTime(pid, { platform = process.platform, env = process.env } = {}) {
  if (platform !== "win32") return startTimeFrom(runPs(pid, env));
  if (pid !== process.pid) return readWindowsStart(pid, env);
  return (ownWindowsStart ??= readWindowsStart(pid, env));
}

// `ps` derives a start time from the boot time, which a clock step moves, so one process can read a
// second or two apart between two calls; a pid reused by a later process starts further off than that.
const START_TOLERANCE_MS = 2000;
const startedAt = (lstart) => Date.parse(`${lstart} UTC`);

// Whether `current` is the start time `recorded` names. A process that cannot be read never matches; a
// recording that was never made matches only where the caller says an unrecorded start does.
function startTimeMatches(current, recorded, { whenUnknown }) {
  if (current === null) return false;
  if (recorded === null) return whenUnknown;
  return current === recorded || Math.abs(startedAt(current) - startedAt(recorded)) <= START_TOLERANCE_MS;
}

// kill(pid, 0) sends nothing: ESRCH says the pid is gone, EPERM that it exists under another user.
function pidExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

// Whether `pid` is still the process that recorded `recordedStart`. A `ps` that could not run says
// nothing about the holder, and a wrong "dead" takes a live lock, so it reads as alive; so does a live
// pid whose start time cannot be read, or that was never recorded. Windows asks two questions: whether
// the pid exists, which needs no PowerShell, and whether it is still the recorded process.
function holderAlive(pid, recordedStart, { platform = process.platform, env = process.env } = {}) {
  if (platform === "win32") {
    if (!pidExists(pid)) return false;
    const started = processStartTime(pid, { platform, env });
    return started === null || startTimeMatches(started, recordedStart, { whenUnknown: true });
  }
  const ps = runPs(pid, env);
  if (ps.error) return true;
  return startTimeMatches(startTimeFrom(ps), recordedStart, { whenUnknown: true });
}

const readText = (p) => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
};

// macOS renames a host with the network it joins, so a lock a crash left before a reboot can name
// another host than this machine now does. The lock also names the machine by an id that survives
// that — systemd's machine-id, or the Mac's platform UUID. Null where the machine has none, as on Windows.
function readMachineId({ platform = process.platform } = {}) {
  if (platform === "win32") return null;
  for (const p of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
    const id = readText(p)?.trim();
    if (id) return id;
  }
  if (platform !== "darwin") return null;
  const ioreg = spawnSync("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], { encoding: "utf8" });
  return ioreg.stdout?.match(/"IOPlatformUUID" = "([^"]+)"/)?.[1] ?? null;
}

// The kernel instance: each boot draws a new one, so a clone of this machine running beside it, with
// the same machine id, has another.
function readBootId({ platform = process.platform } = {}) {
  if (platform === "win32") return null;
  if (platform !== "darwin") return readText("/proc/sys/kernel/random/boot_id")?.trim() || null;
  return spawnSync("sysctl", ["-n", "kern.bootsessionuuid"], { encoding: "utf8" }).stdout?.trim() || null;
}

// Git for Windows' root from `git --exec-path`, whichever toolchain directory (mingw64, ucrt64, ...) it
// ships; null when the path has another shape.
function gitRootFromExecPath(execPath) {
  const toolchainDir = /[\\/](?:mingw64|ucrt64|clangarm64|mingw32)[\\/]libexec[\\/]git-core[\\\/]?$/;
  return toolchainDir.test(execPath) ? execPath.replace(toolchainDir, "") : null;
}

function gitExecPath() {
  const r = spawnSync("git", ["--exec-path"], { encoding: "utf8", windowsHide: true });
  return r.status === 0 ? r.stdout.trim() || null : null;
}

// Memoised for the real environment only: a call that injects `env` or `execPath` is asking about that
// environment, and must not be answered from, or poison, the real one's answer.
const msysToolCache = new Map();

// An MSYS tool by absolute path. On Windows a bare `ps` or `kill` is not on PATH, and a bare `bash`
// resolves to System32\bash.exe, the WSL launcher, not Git for Windows' shell, so each is found under
// the Git for Windows install that `git --exec-path` (or, failing that, Claude Code's own
// CLAUDE_CODE_GIT_BASH_PATH) names.
function msysTool(name, { platform = process.platform, env = process.env, execPath } = {}) {
  if (platform !== "win32") return name;
  const cacheable = execPath === undefined && env === process.env;
  if (cacheable && msysToolCache.has(name)) return msysToolCache.get(name);
  const roots = [];
  const fromGit = gitRootFromExecPath(execPath ?? gitExecPath() ?? "");
  if (fromGit) roots.push(fromGit);
  const bashPath = envValue(env, "CLAUDE_CODE_GIT_BASH_PATH");
  if (bashPath && /[\\/]bin[\\/]bash\.exe$/i.test(bashPath)) roots.push(bashPath.replace(/[\\/]bin[\\/]bash\.exe$/i, ""));
  const candidates = roots.map((root) => path.win32.join(root, "usr", "bin", `${name}.exe`));
  const found = candidates.find(isFile);
  if (!found) {
    const tried = candidates.length ? candidates.join(", ") : "any location: `git --exec-path` named no Git for Windows install and CLAUDE_CODE_GIT_BASH_PATH is unset";
    throw new Error(`devcycle on Windows needs Git for Windows: ${name}.exe was not found under ${tried} — install Git for Windows, or set CLAUDE_CODE_GIT_BASH_PATH to its bin\\bash.exe`);
  }
  if (cacheable) msysToolCache.set(name, found);
  return found;
}

module.exports = {
  resolveCommand, spawnSpec, quoteCmdShimArg, systemRoot, projectSlug, toPosixPath, repoPath,
  isWindows, processStartTime, lstartFromTicks, startTimeMatches, holderAlive, readMachineId, readBootId, gitRootFromExecPath, msysTool,
  FAKE_BIN_MARKER, GUARDED_TOOLS,
};
