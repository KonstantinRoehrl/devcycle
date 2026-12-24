import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { claudeConfigHome, EFFORT_LEVELS, MANAGED_SETTINGS_DIRS, perDispatchEffort, permissionSettingsPaths, resolveEffort, USER_EFFORT_IGNORED_FROM } from "../../scripts/claude-settings.mjs";

const MODEL = "claude-sonnet-5-5";
const LEVELS = "not one of low, medium, high, xhigh, max";
const FILE_LEVELS = "not one of low, medium, high, xhigh";

// A checkout and a config home, both temp, with whichever settings files the test names; a string is
// written as is (a torn file), anything else as JSON. CLAUDE_CONFIG_DIR always points at the temp home,
// so nothing here reads the real ~/.claude.
function world({ local, project, user, managed, dropIns = {} } = {}) {
  const cwd = makeTempDir("devcycle-settings-cwd-");
  const config = makeTempDir("devcycle-settings-home-");
  const files = { local: join(cwd, ".claude", "settings.local.json"), project: join(cwd, ".claude", "settings.json"), user: join(config, "settings.json") };
  for (const [name, value] of Object.entries({ local, project, user })) {
    if (value === undefined) continue;
    mkdirSync(dirname(files[name]), { recursive: true });
    writeFileSync(files[name], typeof value === "string" ? value : JSON.stringify(value));
  }
  const managedDir = makeTempDir("devcycle-settings-managed-");
  if (managed) writeFileSync(join(managedDir, "managed-settings.json"), JSON.stringify(managed));
  mkdirSync(join(managedDir, "managed-settings.d"));
  for (const [name, value] of Object.entries(dropIns)) writeFileSync(join(managedDir, "managed-settings.d", name), JSON.stringify(value));
  return { cwd, files, managedDir, env: { CLAUDE_CONFIG_DIR: config } };
}
const effortIn = (w, env = {}, model = MODEL) => resolveEffort({ env: { ...w.env, ...env }, cwd: w.cwd, model, managedDir: w.managedDir });
const perModel = (level, model = MODEL) => ({ modelSettings: { [model]: { effortLevel: level } } });

test("EFFORT_LEVELS are the five levels claude --effort accepts", () => {
  assert.deepEqual(EFFORT_LEVELS, ["low", "medium", "high", "xhigh", "max"]);
});

test("perDispatchEffort: reachable unless CLAUDE_CODE_EFFORT_LEVEL is set", () => {
  assert.deepEqual(perDispatchEffort({ env: {} }), { reachable: true });
  assert.deepEqual(perDispatchEffort({ env: { CLAUDE_CODE_EFFORT_LEVEL: "" } }), { reachable: true });
  assert.deepEqual(perDispatchEffort({ env: { CLAUDE_CODE_EFFORT_LEVEL: "high" } }), { reachable: false });
});

test("claudeConfigHome is CLAUDE_CONFIG_DIR when set, and ~/.claude when it is unset or empty", () => {
  assert.equal(claudeConfigHome({ CLAUDE_CONFIG_DIR: "/elsewhere/config" }), "/elsewhere/config");
  assert.equal(claudeConfigHome({}), join(homedir(), ".claude"));
  assert.equal(claudeConfigHome({ CLAUDE_CONFIG_DIR: "" }), join(homedir(), ".claude"));
});

test("CLAUDE_EFFORT beats every settings file; an empty one counts as unset", () => {
  const w = world({ local: { ...perModel("xhigh"), effortLevel: "low" } });
  assert.deepEqual(effortIn(w, { CLAUDE_EFFORT: "medium" }), { effort: "medium", source: "env" });
  assert.deepEqual(effortIn(w, { CLAUDE_EFFORT: "" }), { effort: "xhigh", source: "modelSettings" });
});

// A settings file's "max" is a value Claude Code drops (its schema takes low|medium|high|xhigh there), so
// the fixtures below use xhigh, the highest level a file can carry.
test("the first file that sets a level for the model decides, its modelSettings entry before its effortLevel", () => {
  const spread = world({ local: { effortLevel: "low" }, project: perModel("xhigh"), user: perModel("high") });
  assert.deepEqual(effortIn(spread), { effort: "low", source: "effortLevel" });
  assert.deepEqual(effortIn(world({ project: { ...perModel("xhigh"), effortLevel: "low" } })), { effort: "xhigh", source: "modelSettings" });
  assert.deepEqual(effortIn(world({ local: perModel("medium"), project: perModel("xhigh") })), { effort: "medium", source: "modelSettings" });
  assert.deepEqual(effortIn(world({ user: perModel("xhigh") })), { effort: "xhigh", source: "modelSettings" });
  assert.deepEqual(effortIn(world({ project: { ...perModel("xhigh", "claude-opus-5-5"), effortLevel: "high" } })),
    { effort: "high", source: "effortLevel" }, "another model's entry was used");
});

test("the user file's effortLevel counts only for models older than Opus, Sonnet and Haiku 5.5 and Fable 5.2", () => {
  const user = (extra = {}) => world({ user: { effortLevel: "high", ...extra } });
  const unknown = { effort: "default", source: "default" };
  for (const model of ["claude-haiku-5-5", "claude-sonnet-5-6", "claude-opus-5-5[1m]", "claude-opus-6", "claude-fable-5-2", "claude-mythos-5", "opus", "some-gateway-model", undefined])
    assert.deepEqual(resolveEffort({ ...user(), model }), unknown, String(model));
  for (const model of ["claude-haiku-4-5-20251001", "claude-sonnet-5", "claude-opus-5-4", "claude-fable-5-1"])
    assert.deepEqual(effortIn(user(), {}, model), { effort: "high", source: "effortLevel" }, model);
  assert.deepEqual(effortIn(user(perModel("low"))), { effort: "low", source: "modelSettings" }, "the user file's own entry still counts");
  assert.deepEqual(effortIn(world({ project: { effortLevel: "high" } })), { effort: "high", source: "effortLevel" }, "a project level counts for every model");
});

test("a modelSettings entry matches its model's alias, [1m], dated and provider ids; an alias with several entries is unknown", () => {
  const w = world({ user: { modelSettings: { "claude-opus-5-5": { effortLevel: "low" }, "claude-sonnet-5-6": { effortLevel: "xhigh" } } } });
  for (const model of ["claude-opus-5-5", "claude-opus-5-5[1m]", "claude-opus-5-5-20260901", "us.anthropic.claude-opus-5-5-v1:0", "opus", "opus[1m]"])
    assert.deepEqual(effortIn(w, {}, model), { effort: "low", source: "modelSettings" }, model);
  assert.deepEqual(effortIn(w, {}, "claude-opus-5-6"), { effort: "default", source: "default" });
  const two = world({ local: { modelSettings: { "claude-opus-5-5": { effortLevel: "low" }, "claude-opus-5-6": { effortLevel: "xhigh" } } }, project: { effortLevel: "high" } });
  assert.deepEqual(effortIn(two, {}, "opus"), { effort: "default", source: "default" });
  assert.deepEqual(effortIn(two, {}, "claude-opus-5-6[1m]"), { effort: "xhigh", source: "modelSettings" });
  assert.deepEqual(effortIn(world({ project: perModel("low", "my-gateway-model") }), {}, "my-gateway-model"), { effort: "low", source: "modelSettings" });
});

test("a full id takes its exact key, then its undated name's, then another key of its version, then an alias key", () => {
  const level = (modelSettings, model) => effortIn(world({ user: { modelSettings } }), {}, model).effort;
  const low = { effortLevel: "low" }, medium = { effortLevel: "medium" }, xhigh = { effortLevel: "xhigh" };
  assert.equal(level({ "opus": xhigh, "claude-opus-5-5": low }, "claude-opus-5-5"), "low");
  const both = { "claude-opus-5-5": low, "claude-opus-5-5[1m]": xhigh };
  assert.equal(level(both, "claude-opus-5-5"), "low");
  assert.equal(level(both, "claude-opus-5-5[1m]"), "xhigh");
  assert.equal(level({ "opus": xhigh, "claude-opus-5-5[1m]": medium, "claude-opus-5-5": low }, "claude-opus-5-5-20260901"), "low");
  assert.equal(level({ "opus": xhigh, "claude-opus-5-5[1m]": medium }, "claude-opus-5-5"), "medium");
});

test("an alias with several entries of its family is unknown, whatever each entry sets", () => {
  const mixed = world({
    local: { modelSettings: { "claude-opus-5-5": { effortLevel: "xhigh" }, "claude-opus-5-6": { maxEffortLevel: "low" } } },
    project: { effortLevel: "high" },
  });
  assert.deepEqual(effortIn(mixed, {}, "opus"), { effort: "default", source: "default" });
  assert.deepEqual(effortIn(mixed, {}, "claude-opus-5-5"), { effort: "xhigh", source: "modelSettings" });
});

test("DEVCYCLE_MANAGED_SETTINGS_DIR replaces the default managed directory of resolveEffort only", () => {
  const w = world({ managed: { effortLevel: "low" } });
  const env = { ...w.env, DEVCYCLE_MANAGED_SETTINGS_DIR: w.managedDir };
  assert.deepEqual(resolveEffort({ env, cwd: w.cwd, model: MODEL }), { effort: "low", source: "effortLevel" });
  assert.deepEqual(resolveEffort({ env, cwd: w.cwd, model: MODEL, managedDir: makeTempDir("devcycle-settings-managed-") }),
    { effort: "default", source: "default" }, "a managedDir the caller passes wins");
  assert.ok(!permissionSettingsPaths({ env, cwd: w.cwd, repoRoot: w.cwd }).some((path) => path.startsWith(w.managedDir)),
    "the variable reached the files that decide permissions");
});

test("managed settings come before every other file, a later drop-in over an earlier one and over managed-settings.json", () => {
  assert.deepEqual(effortIn(world({ managed: { effortLevel: "low" }, local: perModel("xhigh") })), { effort: "low", source: "effortLevel" });
  const merged = world({ managed: { effortLevel: "low" }, dropIns: { "10-a.json": { effortLevel: "medium" }, "20-b.json": { effortLevel: "high" } } });
  assert.deepEqual(effortIn(merged), { effort: "high", source: "effortLevel" });
  assert.deepEqual(effortIn(world({ managed: perModel("low"), dropIns: { "10-a.json": { effortLevel: "high" } } })), { effort: "low", source: "modelSettings" },
    "the managed files are one source, so their entry for the model beats a drop-in's effortLevel");
});

test("the lowest maxEffortLevel of any file caps a known level, and a model's own cap replaces its file's", () => {
  assert.deepEqual(effortIn(world({ local: { effortLevel: "xhigh" }, project: { maxEffortLevel: "high" }, user: { maxEffortLevel: "medium" } })), { effort: "medium", source: "effortLevel" });
  assert.deepEqual(effortIn(world({ project: { effortLevel: "xhigh", maxEffortLevel: "low", modelSettings: { [MODEL]: { maxEffortLevel: "high" } } } })), { effort: "high", source: "effortLevel" });
  assert.deepEqual(effortIn(world({ user: { maxEffortLevel: "high" } }), { CLAUDE_EFFORT: "max" }), { effort: "high", source: "env" });
  assert.deepEqual(effortIn(world({ local: { effortLevel: "low" }, user: { maxEffortLevel: "max" } })), { effort: "low", source: "effortLevel" });
  assert.deepEqual(effortIn(world({ user: { maxEffortLevel: "low" } })), { effort: "default", source: "default" }, "a cap is no level");
});

test("a max hides no level or cap it should not, and a bad managed value names its own file", () => {
  const hidden = world({ managed: { effortLevel: "high" }, dropIns: { "10-a.json": { effortLevel: "max" } } });
  assert.deepEqual(effortIn(hidden), { effort: "high", source: "effortLevel" });
  const entry = world({ managed: perModel("medium"), dropIns: { "10-a.json": perModel("max") } });
  assert.deepEqual(effortIn(entry), { effort: "medium", source: "modelSettings" });
  const bad = world({ managed: { effortLevel: "low" }, dropIns: { "10-a.json": { effortLevel: "turbo" } } });
  assert.equal(effortIn(bad).problem, `effortLevel in ${join(bad.managedDir, "managed-settings.d", "10-a.json")} is "turbo", ${FILE_LEVELS}`);
  const uncapped = world({ project: { effortLevel: "xhigh", maxEffortLevel: "low", modelSettings: { [MODEL]: { maxEffortLevel: "max" } } } });
  assert.deepEqual(effortIn(uncapped), { effort: "xhigh", source: "effortLevel" });
});

test("effortLevel is read local → project → user, and nothing set anywhere is Claude Code's default", () => {
  assert.deepEqual(effortIn(world({ project: { effortLevel: "medium" }, user: { effortLevel: "high" } })), { effort: "medium", source: "effortLevel" });
  assert.deepEqual(effortIn(world({ local: { effortLevel: "low" }, project: { effortLevel: "medium" } })), { effort: "low", source: "effortLevel" });
  assert.deepEqual(effortIn(world()), { effort: "default", source: "default" });
});

test("a missing, unparseable or non-object settings file is skipped", () => {
  assert.deepEqual(effortIn(world({ local: "{ torn", project: "[]", user: "null" })), { effort: "default", source: "default" });
  assert.deepEqual(effortIn(world({ local: "{ torn", project: { effortLevel: "high" } })), { effort: "high", source: "effortLevel" });
});

test("max reaches the driver from CLAUDE_EFFORT, which reports the active turn's effort", () => {
  assert.deepEqual(effortIn(world(), { CLAUDE_EFFORT: "max" }), { effort: "max", source: "env" });
});

test("a max in a settings file is dropped as Claude Code drops it, so the next source decides and nothing refuses", () => {
  assert.deepEqual(effortIn(world({ user: { effortLevel: "max" } })), { effort: "default", source: "default" });
  assert.deepEqual(effortIn(world({ project: { ...perModel("max"), effortLevel: "high" } })), { effort: "high", source: "effortLevel" });
  assert.deepEqual(effortIn(world({ local: { effortLevel: "max" }, project: { effortLevel: "medium" } })), { effort: "medium", source: "effortLevel" });
  assert.deepEqual(effortIn(world({ local: perModel("max"), user: perModel("low") })), { effort: "low", source: "modelSettings" });
});

test("a value outside the levels is unresolvable, naming where it was found, and is never passed over for a later one", () => {
  assert.deepEqual(effortIn(world(), { CLAUDE_EFFORT: "turbo" }),
    { effort: null, source: "env", problem: `CLAUDE_EFFORT is "turbo", ${LEVELS}` });
  const project = world({ project: perModel("auto"), user: { effortLevel: "high" } });
  assert.deepEqual(effortIn(project),
    { effort: null, source: "modelSettings", problem: `modelSettings["${MODEL}"].effortLevel in ${project.files.project} is "auto", ${FILE_LEVELS}` });
  const shared = world({ project: { effortLevel: 3 }, user: perModel("high") });
  assert.deepEqual(effortIn(shared), { effort: null, source: "effortLevel", problem: `effortLevel in ${shared.files.project} is 3, ${FILE_LEVELS}` });
  assert.equal(effortIn(world({ local: { ...perModel("turbo"), effortLevel: "low" } })).effort, null,
    "the file's valid effortLevel stood in for its unusable modelSettings value");
  assert.deepEqual(effortIn(world({ user: { effortLevel: 3 } })), { effort: "default", source: "default" }, "an ignored key cannot refuse a start");
});

test("permissionSettingsPaths: local, project, user, then the managed file and its drop-ins in name order", () => {
  const managedDir = makeTempDir("devcycle-managed-");
  mkdirSync(join(managedDir, "managed-settings.d"));
  for (const f of ["20-b.json", "10-a.json", ".hidden.json", "notes.txt"]) writeFileSync(join(managedDir, "managed-settings.d", f), "{}");
  const local = (dir) => join(dir, ".claude", "settings.local.json");
  const project = (dir) => join(dir, ".claude", "settings.json");
  assert.deepEqual(permissionSettingsPaths({ env: { CLAUDE_CONFIG_DIR: "/cfg" }, cwd: "/repo/sub", repoRoot: "/repo", mainRoot: "/main", managedDir }), [
    local("/repo"), local("/main"), local("/repo/sub"), project("/repo"), project("/repo/sub"), join("/cfg", "settings.json"),
    join(managedDir, "managed-settings.json"), join(managedDir, "managed-settings.d", "10-a.json"), join(managedDir, "managed-settings.d", "20-b.json"),
  ]);
  assert.deepEqual(permissionSettingsPaths({ env: { CLAUDE_CONFIG_DIR: "/cfg" }, cwd: "/repo", repoRoot: "/repo" }), [local("/repo"), project("/repo"), join("/cfg", "settings.json")]);
});

test("MANAGED_SETTINGS_DIRS are the three documented directories, and the platform-sources row states each", () => {
  assert.deepEqual(MANAGED_SETTINGS_DIRS, { darwin: "/Library/Application Support/ClaudeCode", linux: "/etc/claude-code", win32: "C:\\Program Files\\ClaudeCode" });
  const row = readFileSync("references/platform-sources.md", "utf8").split("\n").find((line) => line.startsWith("| `managed-settings-paths` |"));
  assert.ok(row, "references/platform-sources.md § Facts has no managed-settings-paths row");
  for (const dir of Object.values(MANAGED_SETTINGS_DIRS)) assert.ok(row.includes(dir), `the row does not state ${dir}`);
});

test("USER_EFFORT_IGNORED_FROM holds the versions the platform-sources row states", () => {
  assert.deepEqual(USER_EFFORT_IGNORED_FROM, { opus: [5, 5], sonnet: [5, 5], haiku: [5, 5], fable: [5, 2] });
  const row = readFileSync("references/platform-sources.md", "utf8").split("\n").find((line) => line.startsWith("| `effort-resolution` |"));
  assert.ok(row, "references/platform-sources.md § Facts has no effort-resolution row");
  for (const [family, version] of Object.entries(USER_EFFORT_IGNORED_FROM)) {
    const name = family[0].toUpperCase() + family.slice(1);
    // The row may list several families before the one version they share: "Opus, Sonnet and Haiku 5.5".
    assert.match(row, new RegExp(`${name}(?:(?:, | and )[A-Z][a-z]+)* ${version.join("\\.")}\\b`), `the row does not state ${name} ${version.join(".")}`);
  }
});
