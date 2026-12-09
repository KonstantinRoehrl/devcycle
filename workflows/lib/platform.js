// platform.js — every OS difference in devcycle.
//
// What a command name means, how a child is started, and which tools a test may never start for real
// differ between Windows and POSIX. They are answered here, once, so the rest of the plugin asks this
// module instead of checking `process.platform` itself or spawning a bare `claude`/`gh`/`codex`.
//
// CommonJS because the Node that runs the plugin is not pinned and nothing here may `require()` an ES
// module. Every function takes an injectable `{ platform, env }`, so a test runs the Windows and the
// POSIX branch on any OS.

"use strict";

const { statSync } = require("node:fs");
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

module.exports = { resolveCommand, spawnSpec, quoteCmdShimArg, systemRoot, projectSlug, toPosixPath, repoPath, FAKE_BIN_MARKER, GUARDED_TOOLS };
