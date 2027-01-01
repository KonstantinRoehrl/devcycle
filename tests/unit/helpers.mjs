// Shared helpers for the deterministic workflow-script tests.
// Everything here is keyless: the `claude` CLI is stubbed with a fake
// executable placed first on PATH — no model call ever happens.
import { mkdirSync, writeFileSync, readFileSync, chmodSync, cpSync, realpathSync, rmSync } from "node:fs";
import { join, dirname, delimiter, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import platformLayer from "../../workflows/lib/platform.js";

const { FAKE_BIN_MARKER } = platformLayer;
// Turns on the layer's refusal to start a real claude or gh in this process and, through the
// inherited environment, in every script it launches — also when the file is not run by `node --test`.
process.env.DEVCYCLE_TEST_HARNESS = "1";
// A script that sees the session's id reads that session's live transcript on every call.
delete process.env.CLAUDE_CODE_SESSION_ID;
export const GIT_IDENT = ["-c", "user.name=devcycle-test", "-c", "user.email=test@devcycle.invalid"];

// The limit of a wait whose event the test expects: its only job is to end a hang.
export const HANG_MS = 60_000;

// Speed is bounded in CPU time, never elapsed time: a loaded machine stretches the clock, not the work.
export function cpuMs(fn) {
  const before = process.cpuUsage();
  fn();
  const { user, system } = process.cpuUsage(before);
  return (user + system) / 1000;
}

// `--import` this into a started Node process to have it write its CPU time to stderr as it exits.
export const REPORT_CPU = "data:text/javascript,process.on('exit',()=>{const u=process.cpuUsage();process.stderr.write('cpu-us='+(u.user+u.system))})";

export function reportedCpuMs(stderr) {
  const figure = /cpu-us=(\d+)$/.exec(stderr)?.[1];
  if (figure === undefined) throw new Error(`no CPU figure at the end of stderr: ${stderr}`);
  return Number(figure) / 1000;
}

// CPU time counts no waiting, and a hook's timeout does. `--import` this ahead of REPORT_CPU to have a started
// Node process name on stderr, as it exits, every child process it started, timer it armed and `Atomics.wait`
// it made. Other ways of blocking, such as a slow read, go unseen.
export const REPORT_WAITS = `data:text/javascript,${encodeURIComponent(`
import childProcess from "node:child_process";
import { createHook } from "node:async_hooks";
import { syncBuiltinESMExports } from "node:module";
const waits = [];
const record = (owner, name) => {
  const real = owner[name];
  owner[name] = (...args) => { waits.push(name); return real(...args); };
};
for (const name of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) record(childProcess, name);
record(Atomics, "wait");
syncBuiltinESMExports();
createHook({ init: (id, type) => { if (type === "Timeout") waits.push("timer"); } }).enable();
process.on("exit", () => process.stderr.write("waits=" + waits.join() + ";"));
`)}`;

export function reportedWaits(stderr) {
  const names = /waits=([\w,]*);/.exec(stderr)?.[1];
  if (names === undefined) throw new Error(`no report of waits in stderr: ${stderr}`);
  return names === "" ? [] : names.split(",");
}

// This checkout's root, as a script of it names itself in the commands it hands a subagent.
export const PLUGIN_DIR = resolve(fileURLToPath(new URL("../..", import.meta.url)));

// A copy of the plugin's code under a root holding a space, for scripts that name their own root.
export function spacedPluginCopy() {
  const root = join(realpathSync(makeTempDir("devcycle-spaced-")), "plugin root");
  for (const rel of ["scripts", "src", "references", "hooks", "workflows", ".claude-plugin", "data/run-record.schema.json"])
    cpSync(join(PLUGIN_DIR, rel), join(root, rel), { recursive: true });
  return root;
}

// `DEVCYCLE_TEST_TIER=pr` skips the slow tier; CONTRIBUTING.md § Before opening a PR owns the tiers.
export const slowTier = () =>
  process.env.DEVCYCLE_TEST_TIER === "pr"
    ? { skip: "slow tier: runs on Windows only in the weekly and release runs (DEVCYCLE_TEST_TIER=pr)" }
    : {};

export function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: "utf8", ...opts });
}

const initTemplates = new Map();

// `git init` for a throwaway repo, copied from a template built once per `args`. Git for Windows'
// system config sets core.autocrlf=true, which a fresh repo would inherit and then rewrite fixture
// line endings (#419 RC8); `false` keeps LF. The identity is set locally because a CI runner has no
// global one to commit with.
export function gitInit(dir, args = []) {
  // A template is a `.git` folder to copy, which neither a bare repo nor one with a separate git directory has.
  if (args.some((arg) => arg === "--bare" || arg.startsWith("--separate-git-dir="))) return initRepo(dir, args);
  const key = JSON.stringify(args);
  if (!initTemplates.has(key)) {
    const template = makeTempDir("devcycle-test-init-");
    initRepo(template, args);
    // The sample hooks are most of what would be copied; the folder stays, because tests write hooks into it.
    rmSync(join(template, ".git", "hooks"), { recursive: true, force: true });
    mkdirSync(join(template, ".git", "hooks"));
    initTemplates.set(key, join(template, ".git"));
  }
  cpSync(initTemplates.get(key), join(dir, ".git"), { recursive: true });
}

function initRepo(dir, args) {
  sh("git", ["init", "-q", ...args], { cwd: dir });
  sh("git", ["config", "core.autocrlf", "false"], { cwd: dir });
  for (const setting of GIT_IDENT.filter((arg) => arg !== "-c")) sh("git", ["config", ...setting.split("=")], { cwd: dir });
}

// A pid no process has: far above what Linux, macOS or Windows hands out. The pid of a process that has
// just exited will not do, because Windows soon gives it to another.
export const deadPid = () => 2147483644;

// A repo built once, on the first call, and copied on every call: one copy replaces five or more git
// processes. All copies hold the same commits, made in the git environment of the first call. The
// template is never handed out, so no caller can change what the next one gets.
export function repoTemplate(build) {
  let template = null;
  return () => {
    if (template === null) {
      const dir = makeTempDir("devcycle-test-template-");
      build(dir);
      template = dir;
    }
    const copy = makeTempDir("devcycle-test-repo-");
    cpSync(template, copy, { recursive: true });
    return copy;
  };
}

// The `origin/HEAD` a clone has: with it a script names the default branch in one git call. `makeRepo()`
// leaves it unset, because other tests cover the unset path.
export function setOriginHead(dir) {
  sh("git", ["update-ref", "refs/remotes/origin/main", "main"], { cwd: dir });
  sh("git", ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"], { cwd: dir });
}

// Throwaway git repo with one empty root commit on main.
export const makeRepo = repoTemplate((dir) => {
  gitInit(dir, ["-b", "main"]);
  sh("git", [...GIT_IDENT, "commit", "--allow-empty", "-qm", "init"], { cwd: dir });
});

export function commitAll(dir, msg) {
  sh("git", ["add", "-A"], { cwd: dir });
  sh("git", [...GIT_IDENT, "commit", "-qm", msg], { cwd: dir });
}

// The environment minus every GIT_* variable, so a fixture repo is never steered by the git hook
// that launched the suite.
export const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));

// A clone one commit behind its origin: `origin/main` holds `fix: add b (#8)` on top of the commit
// the clone's HEAD sits on, which holds `feat: add a (#7)`.
export function behindClone() {
  const origin = makeRepo();
  writeInto(origin, "scripts/a.mjs", "a\n");
  commitAll(origin, "feat: add a (#7)");
  const clone = join(realpathSync(makeTempDir("triage-clone-")), "c");
  sh("git", ["clone", "-q", origin, clone], { env: cleanEnv() });
  sh("git", ["-C", clone, "config", "core.autocrlf", "false"], { env: cleanEnv() });
  writeInto(origin, "scripts/b.mjs", "b\n");
  commitAll(origin, "fix: add b (#8)");
  sh("git", ["-C", clone, "fetch", "-q"], { env: cleanEnv() });
  return { origin, clone };
}

// `behindClone` plus a linked worktree of the clone on a new branch `topic`.
export function worktreeFixture() {
  const { origin, clone } = behindClone();
  const wt = join(realpathSync(makeTempDir("triage-wt-")), "w");
  sh("git", ["-C", clone, "worktree", "add", "-q", "-b", "topic", wt], { env: cleanEnv() });
  return { origin, clone, wt };
}

// Writes an executable named `name` (e.g. "claude") into a fresh bin dir and
// returns that dir, to be prepended to PATH. `body` is the Node program text.
export function makeFakeBin(name, body) {
  const dir = makeTempDir("devcycle-test-bin-");
  const p = join(dir, name);
  writeFileSync(p, `#!/usr/bin/env node\n${body}`);
  chmodSync(p, 0o755);
  // spawnSpec refuses a real claude or gh under the test runner; this marks the dir as a fake.
  writeFileSync(join(dir, FAKE_BIN_MARKER), "");
  // Node cannot spawn a shebang script on Windows: a .cmd beside it runs the same file with this node,
  // the shape npm gives a global CLI.
  if (process.platform === "win32") writeFileSync(`${p}.cmd`, `@"${process.execPath}" "%~dp0${name}" %*\r\n`);
  return dir;
}

// An empty directory: nothing in it sets an effort or caps one.
export const NO_SETTINGS_DIR = makeTempDir("devcycle-test-no-settings-");
// Keeps a spawned script's effort lookup off this machine's managed settings, which HOME and
// CLAUDE_CONFIG_DIR do not move.
export const NO_MANAGED_SETTINGS = Object.freeze({ DEVCYCLE_MANAGED_SETTINGS_DIR: NO_SETTINGS_DIR });

// The env of a spawn whose ladder climbs from "high": it sets CLAUDE_EFFORT, clears CLAUDE_CODE_EFFORT_LEVEL
// and empties the user and managed settings. A cap in a checkout's .claude/ settings is read from the working
// directory, so the caller passes a `cwd` without one.
export const HIGH_EFFORT = Object.freeze({ CLAUDE_EFFORT: "high", CLAUDE_CODE_EFFORT_LEVEL: "", CLAUDE_CONFIG_DIR: NO_SETTINGS_DIR, ...NO_MANAGED_SETTINGS });

// Reads the prompt as the real CLI does: the whole of stdin when any arrived (a Windows .cmd shim gets
// it there, #562), otherwise the last argument. A makeFakeBin body interpolates it as ${FAKE_CLAUDE_PROMPT}.
export const FAKE_CLAUDE_PROMPT =
  'const prompt = (() => { let piped = ""; try { piped = require("node:fs").readFileSync(0, "utf8"); } catch { /* no readable stdin: the prompt is on argv */ } return piped || process.argv[process.argv.length - 1]; })();';

// Writes `text` to `dir/relPath`, creating parent directories as needed.
export function writeInto(dir, relPath, text) {
  const p = join(dir, relPath);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
  return p;
}

function systemBins() {
  return platformLayer.isWindows()
    ? [dirname(platformLayer.resolveCommand("git")), dirname(platformLayer.msysTool("sh"))]
    : ["/usr/bin", "/bin"];
}

// Runs a workflow script as a subprocess, exactly as a playbook would invoke it,
// with fake CLI dirs prepended to PATH.
//
// `isolatePath` REPLACES PATH instead of prepending to it. Prepending a fake
// that is not executable does not shadow the real CLI — PATH lookup skips it
// and falls through to the developer's real `claude`, which then makes a live
// model call. A test that needs `claude` to be unreachable therefore has to
// remove it from PATH entirely. The replacement keeps the running node's own
// directory (the fake bins' `#!/usr/bin/env node` shebang needs it) plus git
// and the shell: /usr/bin and /bin off Windows, git's own directory and Git
// for Windows' usr/bin on it. Neither holds a `claude`.
export function runScript(scriptPath, jsonArgs, { cwd, binDirs = [], isolatePath = false } = {}) {
  const PATH = isolatePath
    ? [...binDirs, dirname(process.execPath), ...systemBins()].join(delimiter)
    : [...binDirs, process.env.PATH].join(delimiter);
  return spawnSync(process.execPath, [scriptPath, JSON.stringify(jsonArgs)], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, PATH },
  });
}

// A budget-style rule chain for the gate-rules join's own tests. devcycle ships no budget rules (the
// budget gate is one-way: a trim or an unchanged fixture needs no plan-listed file), so the
// mechanisms those rules exercised — a glob that requires a file, one that requires another once per
// task — are tested through this chain, written out beside the repo's shipped rules file.
const BUDGET_STYLE_RULES = [
  {
    id: "surface-budget",
    when: { touches: ["playbooks/**/*.md", "commands/**/*.md", "agents/**/*.md", "references/**/*.md", "skills/**/*.md"] },
    require: ["tests/fixtures/surface-budget.json"],
    why: "growth needs a baseline bump",
  },
  {
    id: "context-budget",
    when: { touches: ["commands/*.md", "playbooks/*.md", "skills/*/SKILL.md", "references/*.md", "agents/**/*.md"] },
    require: ["tests/fixtures/context-budget.json"],
    why: "growth needs a baseline bump",
  },
  {
    id: "budget-decision",
    when: { touches: ["tests/fixtures/surface-budget.json", "tests/fixtures/context-budget.json"] },
    require: ["docs/decisions/README.md"],
    oncePerTask: true,
    why: "every fixture change needs a budget: line there",
  },
];
export const BUDGET_STYLE_GATE_RULES = JSON.stringify({
  version: 1,
  rules: [
    ...BUDGET_STYLE_RULES,
    ...JSON.parse(readFileSync(new URL("../fixtures/gate-rules.json", import.meta.url), "utf8")).rules,
  ],
});

// The receipt a lens that read every page returns: each page's code, read from the diff file's marker lines.
export const receiptOf = (file) =>
  Object.fromEntries([...readFileSync(file, "utf8").matchAll(/^=== page (\d+) of \d+ \| code ([0-9a-f]{8})/gm)].map((m) => [m[1], m[2]]));

// The inherited environment without what names a session or a driver, for a test that runs a script as
// a fresh process. Windows PowerShell, which reads process start times, can hang in a nearly empty one.
export const sessionlessEnv = (home) => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLAUDE|DEVCYCLE_|GIT_)/i.test(name))),
  HOME: home, CLAUDE_DOCTOR_PROJECTS: home });
