// platform.js — every OS difference in devcycle.
//
// What a command name means, how a child is started, how a prompt reaches it, and which tools a test may never start for real
// differ between Windows and POSIX, as do when a process started, whether a lock's holder still runs, the
// machine's identity, where Git for Windows keeps `sh`, `ps` and `kill`, and how a child's whole process
// tree is found, signalled and checked for survivors, and how the machine's processes are listed. They are
// answered here, once, so the rest of the plugin asks this module instead of checking `process.platform`
// itself or spawning a bare `claude`/`gh`.
//
// Two environment variables are test hooks: DEVCYCLE_POWERSHELL replaces the PowerShell a Windows query
// runs, and DEVCYCLE_PS replaces the process listing on every OS with a program that prints POSIX `ps`
// rows.
//
// CommonJS because the Node that runs the plugin is not pinned and nothing here may `require()` an ES
// module. Every function takes an injectable `{ platform, env }`, so a test runs the Windows and the
// POSIX branch on any OS.

"use strict";

const { readFileSync, statSync } = require("node:fs");
const childProcess = require("node:child_process");
const path = require("node:path");

// Looked up at each call, so a test that replaces child_process.spawnSync after this module loaded
// still intercepts the layer's own spawns.
const spawnSync = (...args) => childProcess.spawnSync(...args);

// A test that spawns one of these must put a fake first on PATH: a real, signed-in CLI would spend
// the developer's quota and act on their account. The marker is how spawnSpec tells a fake's bin
// directory from an installed CLI's.
const FAKE_BIN_MARKER = ".devcycle-fake-bin";
const GUARDED_TOOLS = Object.freeze(["claude", "gh"]);

// cmd.exe's metacharacters. ^ escapes one outside quotes, and a ^-escaped quote does not open one, so
// escaping every one of them leaves cmd nothing to interpret.
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

// A copied env object is no longer case-insensitive the way process.env is on Windows, and one built as
// `{ ...process.env, PATH: x }` under a shell that spells it `Path` holds both. Node starts a child with the
// first of such spellings in code-unit order, so that is the one read.
const envValue = (env, name) => env[Object.keys(env).filter((key) => key.toUpperCase() === name).sort()[0] ?? name];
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

// Under a test a guarded tool may only resolve to a fake. NODE_TEST_CONTEXT is set only by the runner's
// per-file children, so tests/unit/helpers.mjs also sets DEVCYCLE_TEST_HARNESS: a test file started
// without the runner still carries a mark, and so do the scripts it launches. Keyed on `env` alone so a
// test can turn the guard off by leaving both out of it.
const TEST_MARKS = ["NODE_TEST_CONTEXT", "DEVCYCLE_TEST_HARNESS"];
function refuseRealTool(cmd, { platform, env }) {
  if (!Object.keys(env).some((key) => TEST_MARKS.includes(key.toUpperCase()))) return;
  const p = platform === "win32" ? path.win32 : path.posix;
  const tool = p.parse(cmd).name.toLowerCase();
  if (!GUARDED_TOOLS.includes(tool)) return;
  const resolved = resolveCommand(cmd, { platform, env });
  if (!resolved || isFile(p.join(p.dirname(resolved), FAKE_BIN_MARKER))) return;
  throw new Error(`refusing to start the real ${tool} (${resolved}) under the test runner: put a fake first on PATH with makeFakeBin (tests/unit/helpers.mjs)`);
}

const isCmdShim = (file) => /\.(cmd|bat)$/i.test(file);

// How to start `cmd`: as given off Windows. On Windows a .exe or .com runs by its resolved path, and a
// .cmd or .bat — which Node refuses to spawn without a shell (EINVAL) — through cmd.exe.
function spawnSpec(cmd, args, { platform = process.platform, env = process.env } = {}) {
  refuseRealTool(cmd, { platform, env });
  if (platform !== "win32") return { file: cmd, args, options: {} };
  const resolved = resolveCommand(cmd, { platform, env });
  if (!resolved) return { file: cmd, args, options: {} };
  if (!isCmdShim(resolved)) return { file: resolved, args, options: {} };
  const line = [resolved.replace(CMD_META, "^$1"), ...args.map(quoteCmdShimArg)].join(" ");
  return {
    file: path.win32.join(systemRoot(env), "System32", "cmd.exe"),
    args: ["/d", "/s", "/c", `"${line}"`],
    options: { windowsVerbatimArguments: true },
  };
}

// Where a prompt for `cmd` goes: the last argument, or, for a Windows .cmd or .bat shim, the child's stdin
// (`input`, which the caller writes). A shim starts through `cmd.exe /c`, whose command line ends at its
// first newline and cannot pass 8191 characters whatever the quoting, while cmd.exe hands its own stdin to
// the shim's child untouched. Only resolves, never refuses: spawnSpec holds the real-tool guard, inside the
// caller's try.
function promptArgs(cmd, args, prompt, { platform = process.platform, env = process.env } = {}) {
  const resolved = platform === "win32" ? resolveCommand(cmd, { platform, env }) : null;
  return resolved && isCmdShim(resolved) ? { args: [...args], input: prompt } : { args: [...args, prompt], input: undefined };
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

// The OS name devcycle keys per-OS data on (darwin, linux, win32).
function currentPlatform({ platform = process.platform } = {}) {
  return platform;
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

// Windows PowerShell started without PSModulePath can hang before it runs its command, so a caller's bare
// environment gets PowerShell's own module folder; a path the caller set is kept.
function powershellEnv(env) {
  if (envValue(env, "PSMODULEPATH")) return env;
  return { ...env, PSModulePath: path.win32.join(systemRoot(env), "System32", "WindowsPowerShell", "v1.0", "Modules") };
}

// Judged by stdout alone: PowerShell's exit code for a missing pid depends on how the expression is
// written, and its error text is localized. Nothing on stdout — no such pid, another user's process,
// a PowerShell that cannot run or timed out — is null.
function readWindowsStart(pid, env) {
  if (!Number.isInteger(pid)) return null;
  const command = `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { $p.StartTime.ToUniversalTime().Ticks }`;
  const r = spawnSync(powershell(env), ["-NoProfile", "-NonInteractive", "-Command", command],
    { encoding: "utf8", env: powershellEnv(env), windowsHide: true, timeout: POWERSHELL_TIMEOUT_MS });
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

// How long treeTarget waits for an sh it just started to appear in MSYS's process list.
const MSYS_GROUP_WAIT_MS = 3000;
// One `ps -l` row: an optional status flag, PID PPID PGID WINPID TTY UID, STIME as a time or a date, COMMAND.
const MSYS_PS_ROW = /^\s*(?:[A-Z]\s+)?(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+\d+\s+(?:\d\d:\d\d:\d\d|[A-Z][a-z]{2}\s+\d{1,2})\s+(.*?)\s*$/;
// taskkill's exit code for "no such process". Its message is localized, so only the code is read.
const TASKKILL_NOT_FOUND = 128;

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// The OS calls the tree functions make, each replaceable so a test runs both branches on any OS.
function processOpts({ platform = process.platform, env = process.env, spawnSync: run = spawnSync,
  kill = (pid, sig) => process.kill(pid, sig), tool, waitMs = MSYS_GROUP_WAIT_MS } = {}) {
  return { platform, env, spawnSync: run, kill, waitMs, tool: tool ?? ((name) => msysTool(name, { platform, env })) };
}

// On Windows the script is followed by `exit $?`, so the shell never execs its last command: an exec
// moves the shell's MSYS row to the new process's Windows pid, and treeTarget finds the group by the
// shell's own Windows pid.
function shCommand(script, opts = {}) {
  return { file: msysTool("sh", opts), args: ["-c", isWindows(opts) ? `${script}\nexit $?` : script] };
}

function parseMsysPs(text) {
  return text.split("\n").flatMap((line) => {
    const m = MSYS_PS_ROW.exec(line);
    return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), winpid: Number(m[4]), tty: m[5], command: m[6] }] : [];
  });
}

function msysRows(o) {
  const ps = o.tool("ps");
  const r = o.spawnSync(ps, ["-l"], { encoding: "utf8", windowsHide: true, timeout: 10_000 });
  if (r.error || r.status !== 0) throw new Error(`cannot list processes with ${ps} -l: ${r.error?.message ?? (r.stderr || `exit ${r.status}`).trim()}`);
  return parseMsysPs(r.stdout);
}

// Signal 0: true when the pid answers (EPERM is someone else's live process), false on ESRCH, else cannot tell.
function pidAnswer(o, pid) {
  try {
    o.kill(pid, 0);
    return true;
  } catch (e) {
    if (e.code === "ESRCH") return false;
    return e.code === "EPERM" ? true : null;
  }
}

function treeTarget(child, { viaMsysSh = false } = {}, opts) {
  const o = processOpts(opts);
  if (o.platform !== "win32") return { kind: "posix", pid: child.pid, pgid: child.pid };
  if (!viaMsysSh) return { kind: "native", pid: child.pid, pgid: child.pid };
  // An sh started from a non-MSYS parent leads its own MSYS group, and its descendants join it.
  for (const deadline = Date.now() + o.waitMs; ; sleepSync(50)) {
    const row = msysRows(o).find((r) => r.winpid === child.pid);
    if (row) return { kind: "msys", pid: child.pid, pgid: row.pgid };
    if (pidAnswer(o, child.pid) === false) return { kind: "msys", pid: child.pid, pgid: null };
    if (Date.now() >= deadline) {
      throw new Error(`cannot find the MSYS process group of sh (Windows pid ${child.pid}) after ${o.waitMs} ms, so the processes it starts could not be stopped: check that ${o.tool("ps")} -l lists it`);
    }
  }
}

function signalTree(target, signal, opts) {
  const o = processOpts(opts);
  if (target.kind === "posix") {
    try {
      o.kill(-target.pgid, signal);
      return "delivered";
    } catch (e) {
      if (e.code === "ESRCH") return "gone";
      throw e;
    }
  }
  if (target.kind === "native") {
    // A native tree has no group to signal: taskkill /T follows parent pids, and /F is the only stop it has.
    const r = o.spawnSync(path.win32.join(systemRoot(o.env), "System32", "taskkill.exe"), ["/PID", String(target.pid), "/T", "/F"],
      { windowsHide: true, stdio: "ignore", timeout: 10_000 });
    if (r.error) throw r.error;
    if (r.status === 0) return "delivered";
    if (r.status === TASKKILL_NOT_FOUND) return "gone";
    throw new Error(`taskkill /PID ${target.pid} /T /F exited ${r.status}: end that process tree yourself, from Task Manager or an administrator's taskkill`);
  }
  if (target.pgid === null) throw new Error(`the MSYS process group of Windows pid ${target.pid} is unknown, so its processes cannot be signalled`);
  const kill = o.tool("kill");
  const name = String(signal).replace(/^SIG/, "");
  const r = o.spawnSync(kill, [`-${name}`, "--", `-${target.pgid}`], { encoding: "utf8", windowsHide: true, timeout: 10_000 });
  if (!r.error && r.status === 0) return "delivered";
  if (treeAlive(target, opts) === false) return "gone";
  throw new Error(`${kill} -${name} -- -${target.pgid} failed: ${r.error?.message ?? (r.stderr || `exit ${r.status}`).trim()}; run that kill yourself from Git Bash`);
}

function treeAlive(target, opts) {
  const o = processOpts(opts);
  if (target.kind === "posix") return pidAnswer(o, -target.pgid);
  if (target.kind === "native") return pidAnswer(o, target.pid);
  if (target.pgid === null) return null;
  try {
    return msysRows(o).some((r) => r.pgid === target.pgid);
  } catch {
    return null;
  }
}

// End a child's whole tree (audit H5: a grandchild that inherited the stdio pipes — `sh -c "sleep 4;
// echo done"`, a backgrounded server in a verify command — survived a kill of the direct child).
//
// A group id names a group, not this child, and once the leader has been reaped that number is only
// still this run's while the group still has a member: POSIX will not recycle a pid that is an existing
// group's pgid, but the moment the group empties the kernel may hand the pid to a stranger who leads a
// group of their own. Asking the kernel does not separate the two — `kill(-pid, 0)` answers "some group
// has this pgid", which the stranger answers as well as we do — so the evidence has to come from the
// caller: call this only while the child is unreaped (timeout, overflow, the signal sweep), or while
// something is still demonstrably holding the group open (see agent-cli's settle()). The POSIX branch
// keeps sweeping a reaped leader's group only because the kernel never recycles a live group's pgid;
// MSYS does not promise that (Cygwin's `create_cygwin_pid`, in msys2-runtime's process-info source,
// skips only pids that a live process holds), and Windows reuses pids too, so off POSIX only an
// unreaped child is evidence. The fallback to the direct child covers a tree signal that was not
// delivered, and stays on the unreaped side of the same rule.
function killChildTree(child, target, opts) {
  if (!child.pid) return;
  const t = target ?? treeTarget(child, { viaMsysSh: false }, opts);
  const unreaped = child.exitCode === null && child.signalCode === null;
  if (t.kind !== "posix" && !unreaped) return;
  let outcome;
  try {
    outcome = signalTree(t, "SIGKILL", opts);
  } catch {
    outcome = "failed";
  }
  if (outcome !== "delivered" && unreaped) {
    try { child.kill("SIGKILL"); } catch { /* already exited */ }
  }
}

const POSIX_PS_ARGS = ["-axww", "-o", "pid=,ppid=,pgid=,tty=,etime=,pcpu=,command="];
const POSIX_PS_ROW = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+((?:\d+-)?(?:\d+:)?\d+:\d+)\s+([\d.,]+)\s+(.*)$/;
const POSIX_LISTING_TIMEOUT_MS = 2000;
// The leftover hook has five seconds in all, and a warm query takes about half a second.
const WINDOWS_LISTING_TIMEOUT_MS = 4000;
// One line of .NET ticks for "now", then pid, creation ticks, kernel+user CPU (100 ns units) and command
// line per process, tab-separated. WMIC is gone from Windows 11 24H2, so CIM it is.
const CIM_LISTING = "[Console]::OutputEncoding = [Text.Encoding]::UTF8; \"now`t\" + [DateTime]::UtcNow.Ticks; " +
  "Get-CimInstance Win32_Process | ForEach-Object { '' + $_.ProcessId + \"`t\" + $_.CreationDate.ToUniversalTime().Ticks + \"`t\" + " +
  "($_.KernelModeTime + $_.UserModeTime) + \"`t\" + ($_.CommandLine -replace '[\\r\\n\\t]', ' ') }";
const TICKS_PER_SECOND = 10_000_000;

function etimeSeconds(etime) {
  const [days, clock] = etime.includes("-") ? etime.split("-") : ["0", etime];
  const seconds = clock.split(":").reduce((total, part) => total * 60 + Number(part), 0);
  return Number(days) * 86400 + seconds;
}

function parsePosixPs(text) {
  return text.split("\n").flatMap((line) => {
    const m = POSIX_PS_ROW.exec(line);
    if (!m) return [];
    return [{
      pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), tty: m[4],
      ageSeconds: etimeSeconds(m[5]), cpu: Number(m[6].replace(",", ".")), command: m[7],
    }];
  });
}

const failed = (what, r) =>
  r.error ? `${what} failed: ${r.error.message}` : `${what} exited ${r.status}${(r.stderr ?? "").trim() ? `: ${r.stderr.trim().split(/\r?\n/)[0]}` : ""}`;

function parseCimProcesses(text) {
  let nowTicks = null;
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const clock = /^now\t(\d+)$/.exec(line);
    if (clock) {
      nowTicks = BigInt(clock[1]);
      continue;
    }
    const m = /^(\d+)\t(\d+)\t(\d+)\t(.*)$/.exec(line);
    if (m) rows.push({ winpid: Number(m[1]), startTicks: BigInt(m[2]), cpuTicks: BigInt(m[3]), command: m[4] });
  }
  return { nowTicks, rows };
}

function joinWindowsRows(msysRows, { nowTicks, rows }) {
  const byWinpid = new Map(rows.map((r) => [r.winpid, r]));
  return msysRows.map(({ pid, ppid, pgid, winpid, tty, command }) => {
    const cim = byWinpid.get(winpid);
    const elapsed = cim && nowTicks !== null ? Number(nowTicks - cim.startTicks) : 0;
    return {
      pid, ppid, pgid, tty,
      ageSeconds: elapsed > 0 ? Math.floor(elapsed / TICKS_PER_SECOND) : 0,
      cpu: elapsed > 0 ? (Number(cim.cpuTicks) / elapsed) * 100 : 0,
      command: cim?.command || command,
    };
  });
}

// Every process on the machine as { pid, ppid, pgid, tty, ageSeconds, cpu, command }, or why it cannot be
// listed: an unreadable listing is never an empty one. On Windows the pids and pgids are MSYS ones, the
// numbers Git for Windows' `kill -- -<pgid>` takes, so a group reported here can be signalled as reported.
function listProcesses(opts) {
  const o = processOpts(opts);
  try {
    if (o.env.DEVCYCLE_PS || o.platform !== "win32") {
      const spec = o.env.DEVCYCLE_PS
        ? spawnSpec(o.env.DEVCYCLE_PS, POSIX_PS_ARGS, { platform: o.platform, env: o.env })
        : { file: "ps", args: POSIX_PS_ARGS, options: {} };
      const r = o.spawnSync(spec.file, spec.args,
        { ...spec.options, encoding: "utf8", windowsHide: true, timeout: POSIX_LISTING_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
      return r.error || r.status !== 0 ? { ok: false, reason: failed("ps", r) } : { ok: true, rows: parsePosixPs(r.stdout) };
    }
    const msys = msysRows(o);
    const r = o.spawnSync(powershell(o.env), ["-NoProfile", "-NonInteractive", "-Command", CIM_LISTING],
      { encoding: "utf8", env: powershellEnv(o.env), windowsHide: true, timeout: WINDOWS_LISTING_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
    if (r.error || r.status !== 0) return { ok: false, reason: failed("Get-CimInstance Win32_Process through PowerShell", r) };
    return { ok: true, rows: joinWindowsRows(msys, parseCimProcesses(r.stdout)) };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
}

module.exports = {
  listProcesses, parsePosixPs, parseCimProcesses, joinWindowsRows,
  resolveCommand, spawnSpec, promptArgs, quoteCmdShimArg, systemRoot, projectSlug, toPosixPath, repoPath,
  currentPlatform, isWindows, shCommand, parseMsysPs, treeTarget, signalTree, treeAlive, killChildTree, processStartTime, lstartFromTicks, startTimeMatches, pidExists, holderAlive, readMachineId, readBootId, gitRootFromExecPath, msysTool,
  FAKE_BIN_MARKER, GUARDED_TOOLS, POWERSHELL_TIMEOUT_MS,
};
