// Shared helpers for the deterministic workflow-script tests.
// Everything here is keyless: the `claude` CLI is stubbed with a fake
// executable placed first on PATH — no model call ever happens.
import { mkdirSync, writeFileSync, readFileSync, chmodSync, cpSync, existsSync, realpathSync } from "node:fs";
import { join, dirname, delimiter, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { DECISIONS_DOC } from "../../scripts/doc-paths.mjs";
import { closure } from "../../scripts/context-closure.mjs";
import { formatResult, runChecks } from "../../scripts/validate-checks.mjs";
import platformLayer from "../../workflows/lib/platform.js";

const { FAKE_BIN_MARKER } = platformLayer;
// Turns on the layer's refusal to start a real claude or gh in this process and, through the
// inherited environment, in every script it launches — also when the file is not run by `node --test`.
process.env.DEVCYCLE_TEST_HARNESS = "1";
export const GIT_IDENT = ["-c", "user.name=devcycle-test", "-c", "user.email=test@devcycle.invalid"];
const VALIDATE_SCRIPT = fileURLToPath(new URL("../../scripts/validate.mjs", import.meta.url));
const CONTEXT_BUDGET = "tests/fixtures/context-budget.json";

// This checkout's root, as a script of it names itself in the commands it hands a subagent.
export const PLUGIN_DIR = resolve(fileURLToPath(new URL("../..", import.meta.url)));

// A copy of the plugin's code under a root holding a space, for scripts that name their own root.
export function spacedPluginCopy() {
  const root = join(realpathSync(makeTempDir("devcycle-spaced-")), "plugin root");
  for (const rel of ["scripts", "src", "references", "hooks", "workflows", ".claude-plugin", "tests/fixtures/run-record.schema.json"])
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

// `git init` for a throwaway repo. Git for Windows' system config sets core.autocrlf=true, which a
// fresh repo would inherit and then rewrite fixture line endings (#419 RC8); `false` keeps LF.
// The identity is set locally because a CI runner has no global one to commit with.
export function gitInit(dir, args = []) {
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

// Throwaway plugin tree that `scripts/validate.mjs` accepts as-is: both
// manifests, one well-formed playbook, and a routing table whose single row
// matches the one fixture command. Each validator test starts from this green
// tree and breaks exactly one thing. The routing table lives at docs/routing.md,
// outside the runtime surface, so no reference file needs a consumer here.
export const FIXTURE_PLAYBOOK_HEAD = "# Demoing things\n\nA fixture playbook.\n";

export function makePluginFixture() {
  const dir = makeTempDir("devcycle-test-plugin-");
  writeInto(
    dir,
    ".claude-plugin/plugin.json",
    JSON.stringify(
      {
        name: "devcycle",
        version: "0.0.1",
        description: "Fixture plugin.",
        license: "MIT",
        dependencies: [{ name: "superpowers", marketplace: "claude-plugins-official" }],
        userConfig: {
          profile: {
            type: "string",
            title: "Pipeline profile",
            default: "standard",
            options: ["lean", "standard", "thorough"],
            description: "Fixture knob.",
          },
        },
      },
      null,
      2
    ) + "\n"
  );
  writeInto(
    dir,
    ".claude-plugin/marketplace.json",
    JSON.stringify(
      { name: "devcycle", owner: { name: "fixture" }, plugins: [{ name: "devcycle", source: "./" }] },
      null,
      2
    ) + "\n"
  );
  writeInto(dir, "playbooks/demoing-things.md", FIXTURE_PLAYBOOK_HEAD);
  // Check 38 reads promise P8's roster of standalone tools, so every fixture tree ships a § 19 naming its one command.
  writeInto(dir, "docs/design/README.md", "# Design\n\n## 19. Promises\n\n- **P8** Standalone tools: cycle.\n");
  writeInto(
    dir,
    "docs/routing.md",
    "# Routing\n\n| intent | entry point | consequence | model-invocable |\n| --- | --- | --- | --- |\n| run the pipeline | `cycle` | confirm-first | yes |\n"
  );
  writeInto(dir, "commands/cycle.md", '---\ndescription: "Fixture command."\n---\n\n# /devcycle:cycle\n\n- stage: <scoping|planning|execution>\n');
  // Check 14 requires the vocabulary to exist; every fixture tree therefore ships a minimal
  // valid one, the same way it ships a routing table for check 6.
  writeInto(
    dir,
    "references/culprits.json",
    JSON.stringify(
      [{ slug: "fixture-pattern", kind: "friction", phase: ["execution"], desc: "Fixture entry.", since: "0.0.1" }],
      null,
      2
    ) + "\n"
  );
  // Check 18 requires the tier table to exist; every fixture tree ships a minimal valid one,
  // the same way it ships a culprit vocabulary.
  writeInto(
    dir,
    "references/model-tiers.json",
    JSON.stringify([{ family: "fixture-family", rank: 1, match: "fixture" }], null, 2) + "\n"
  );
  // Check 27 requires a stage table wherever commands/cycle.md declares a stage enum, so every
  // fixture tree ships one keyed by exactly the enum above.
  writeInto(
    dir,
    "references/stages.json",
    JSON.stringify(
      Object.fromEntries(["scoping", "planning", "execution"].map((s) => [s, { entry: "playbooks/demoing-things.md", note: "" }])),
      null,
      2
    ) + "\n"
  );
  // Check 9 reads its limits from a committed baseline, so every fixture tree ships one.
  writeInto(
    dir,
    "tests/fixtures/surface-budget.json",
    JSON.stringify({ surfaceTotal: 3620, commandMax: 104, playbookMax: 154 }, null, 2) + "\n"
  );
  // Check 15 reads each entry point's context budget from a committed baseline, so every fixture
  // tree ships one covering its playbook and every command, at the measured figure its ratchet
  // accepts; the tests that exercise the check overwrite it.
  writeInto(
    dir,
    CONTEXT_BUDGET,
    JSON.stringify({ "playbooks/demoing-things.md": 0, "commands/cycle.md": 0 }, null, 2) + "\n"
  );
  // Check 15's retired-reference rule reads the decisions log's `budget:` lines, so every fixture
  // tree ships a log recording the figures above.
  rebaseline(dir);
  return dir;
}

// Rewrites a fixture tree's context budget so every existing key holds its measured figure — an
// entry point's refs-only closure, a reference's own bytes, the figures check 15 measures — then
// records the result. A test that edits the surface to exercise another check calls this, so
// check 15 does not fail it for growth that test never meant to exercise. A key naming no file keeps its value.
export function rebaseline(dir) {
  const context = JSON.parse(readFileSync(join(dir, CONTEXT_BUDGET), "utf8"));
  for (const key of Object.keys(context)) {
    if (!existsSync(join(dir, key))) continue;
    context[key] = key.startsWith("references/")
      ? Buffer.byteLength(readFileSync(join(dir, key), "utf8"))
      : closure(key, { follow: "refs", root: dir }).bytes;
  }
  writeInto(dir, CONTEXT_BUDGET, JSON.stringify(context, null, 2) + "\n");
  recordBudgets(dir);
}

// Rewrites a fixture tree's decisions log so its `budget:` lines record exactly the tree's current
// budget fixtures. Only check 15's retired-reference rule reads those lines now: a key the log
// has recorded keeps its reference required while the file exists.
export function recordBudgets(dir) {
  const lines = ["surface-budget.json", "context-budget.json"].flatMap((fixture) =>
    Object.entries(JSON.parse(readFileSync(join(dir, "tests/fixtures", fixture), "utf8"))).map(
      ([key, value]) => `budget: ${fixture} ${key} ${value}`
    )
  );
  writeInto(dir, DECISIONS_DOC, "# Decision log\n\n```text\n" + lines.join("\n") + "\n```\n");
}

// Runs `scripts/validate.mjs` against a fixture tree, exactly as CI invokes it:
// a subprocess rooted at the tree via cwd.
export function runValidate(cwd) {
  return spawnSync(process.execPath, [VALIDATE_SCRIPT], { cwd, encoding: "utf8" });
}

// The result `runValidate` returns, computed in process: only the checks named when `ids` is given.
export function checkResult(cwd, ids) {
  return formatResult(runChecks(cwd, ids));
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
