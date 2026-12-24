// Claude Code's own settings, read as Claude Code reads them: the config home (CLAUDE_CONFIG_DIR when
// set, ~/.claude otherwise) and the effort a session started in a checkout runs at.
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import platformLayer from "../workflows/lib/platform.js";
import { canonicalModelId } from "./depth-bands.mjs";
import { compareSegments, parseModelId } from "./pricing.mjs";

// The model effort levels of the model configuration page, https://code.claude.com/docs/en/model-config.md
// verified against Claude Code 2.1.334 on 2026-12-02
export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"];
// A driven run's effort: "default", resolveEffort's answer when it knows no level (none is set, or what
// is set is ignored or ambiguous), passes no --effort.
export const EFFORT_CHOICES = Object.freeze([...EFFORT_LEVELS, "default"]);
// Claude Code's settings schema takes only these four: a "max" in a file is dropped as if unset, while
// --effort and CLAUDE_EFFORT (the active turn's effort) can carry it.
const SETTINGS_EFFORT_LEVELS = EFFORT_LEVELS.filter((level) => level !== "max");

// The Agent tool withholds its per-invocation effort while CLAUDE_CODE_EFFORT_LEVEL is set: row
// `agent-effort-parameter` of references/platform-sources.md § Facts.
// verified against Claude Code 2.1.336 on 2026-12-04
export function perDispatchEffort({ env = process.env } = {}) {
  return { reachable: !env.CLAUDE_CODE_EFFORT_LEVEL };
}

export function claudeConfigHome(env = process.env) {
  return env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
}

// The per-OS managed settings directories: row `managed-settings-paths` of references/platform-sources.md § Facts.
// verified against Claude Code 2.1.353 on 2026-12-20
export const MANAGED_SETTINGS_DIRS = Object.freeze({ darwin: "/Library/Application Support/ClaudeCode", linux: "/etc/claude-code", win32: "C:\\Program Files\\ClaudeCode" });

// Every settings file whose permission rules can bind a session started in cwd: local, project and user
// files, then the managed file and its drop-ins in name order. Existence is the caller's
// to judge. A drop-in directory that exists but cannot be listed is returned as its own path, so the
// caller's read of it fails and clamps rather than skipping rules it could not see.
export function permissionSettingsPaths({ env = process.env, cwd, repoRoot, mainRoot = repoRoot, managedDir }) {
  const local = (dir) => join(dir, ".claude", "settings.local.json");
  const project = (dir) => join(dir, ".claude", "settings.json");
  const paths = [local(repoRoot), local(mainRoot), local(cwd), project(repoRoot), project(cwd), join(claudeConfigHome(env), "settings.json")];
  if (managedDir) paths.push(join(managedDir, "managed-settings.json"), ...managedDropIns(join(managedDir, "managed-settings.d")));
  return [...new Set(paths)];
}

function managedDropIns(dir) {
  try {
    return readdirSync(dir).filter((name) => name.endsWith(".json") && !name.startsWith(".")).sort().map((name) => join(dir, name));
  } catch (error) {
    return error.code === "ENOENT" ? [] : [dir];
  }
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function readSettings(path) {
  try {
    const settings = JSON.parse(readFileSync(path, "utf8"));
    return isObject(settings) ? settings : null;
  } catch {
    return null;
  }
}

// A file's effortLevel "max" is no value at all, since Claude Code does not read it either.
const isSet = (value) => value !== undefined && value !== "max";

// Dropped before a merge, so a later managed file's "max" hides no level an earlier one set.
const withoutUnsetEffort = ({ effortLevel, ...rest }) => (isSet(effortLevel) ? { effortLevel, ...rest } : rest);

function mergeSettings(base, over) {
  const models = { ...base.modelSettings };
  for (const [key, entry] of Object.entries(over.modelSettings ?? {})) models[key] = { ...models[key], ...withoutUnsetEffort(entry ?? {}) };
  return { ...base, ...withoutUnsetEffort(over), modelSettings: models };
}

// The settings sources in the order Claude Code ranks them: managed (its drop-ins merged over
// managed-settings.json in name order), local, project, user. A missing or unparseable file is skipped.
// fileOf names the file whose value a source holds.
function settingsSources({ env, cwd, managedDir }) {
  const read = (path) => ({ path, settings: readSettings(path) });
  const source = (path) => ({ ...read(path), fileOf: () => path });
  const managed = managedDir ? [join(managedDir, "managed-settings.json"), ...managedDropIns(join(managedDir, "managed-settings.d"))] : [];
  const parts = managed.map(read).filter(({ settings }) => settings);
  return [
    {
      settings: parts.length ? parts.map(({ settings }) => settings).reduce(mergeSettings, {}) : null,
      fileOf: (pick) => parts.findLast(({ settings }) => isSet(pick(settings))).path,
    },
    source(join(cwd, ".claude", "settings.local.json")),
    source(join(cwd, ".claude", "settings.json")),
    { ...source(join(claudeConfigHome(env), "settings.json")), user: true },
  ].filter(({ settings }) => settings);
}

// From these versions on, Claude Code ignores the user file's top-level effortLevel: row
// `effort-resolution` of references/platform-sources.md § Facts.
// verified against Claude Code 2.1.358 on 2026-12-24
export const USER_EFFORT_IGNORED_FROM = Object.freeze({ opus: [5, 5], sonnet: [5, 5], haiku: [5, 5], fable: [5, 2] });

// The family and version an id names; an alias names only its family, and any other id neither.
function modelKey(id) {
  const name = canonicalModelId(id);
  return parseModelId(name) ?? (Object.hasOwn(USER_EFFORT_IGNORED_FROM, name) ? { family: name, version: null } : { name });
}

// A model this cannot place counts as newer: no --effort is safer than a level Claude Code ignores.
function readsUserEffort(model) {
  const { family, version } = model ? modelKey(model) : {};
  const from = USER_EFFORT_IGNORED_FROM[family];
  return Boolean(from && version) && compareSegments(version, from) < 0;
}

function sameModel(key, model) {
  const [a, b] = [modelKey(key), modelKey(model)];
  if (!a.family || !b.family) return a.name !== undefined && a.name === b.name;
  return a.family === b.family && (!a.version || !b.version || compareSegments(a.version, b.version) === 0);
}

const isAlias = (model) => modelKey(model).version === null;

// The name Claude Code writes an entry under: row `effort-resolution` of references/platform-sources.md § Facts.
const entryName = (model) => canonicalModelId(model).replace(/-\d{8}$/, "");

// Best first among the keys that match a model: the id itself, its entry name, another key of its
// version, an alias.
const keyRank = (key, model) => (key === model ? 0 : key === entryName(model) ? 1 : isAlias(key) ? 3 : 2);

const modelEntries = (settings, model) => (model ? Object.entries(settings.modelSettings ?? {}) : [])
  .filter(([key]) => sameModel(key, model))
  .sort(([a], [b]) => keyRank(a, model) - keyRank(b, model));

// The lowest maxEffortLevel any source sets, a per-model one standing in for its own source's top-level one.
function effortCap(sources, model) {
  const caps = sources.flatMap(({ settings }) => {
    const own = modelEntries(settings, model).map(([, entry]) => entry?.maxEffortLevel).filter((cap) => EFFORT_LEVELS.includes(cap));
    return own.length ? own : [settings.maxEffortLevel];
  });
  const ranks = caps.map((cap) => EFFORT_LEVELS.indexOf(cap)).filter((rank) => rank !== -1);
  return ranks.length ? Math.min(...ranks) : EFFORT_LEVELS.length - 1;
}

const UNKNOWN_EFFORT = Object.freeze({ effort: "default", source: "default" });

// The effort precedence of docs/decisions/README.md (2026-12-24): CLAUDE_EFFORT, else the first settings
// source that sets a level for the model, its modelSettings entry before its top-level effortLevel, else
// "default": no level is known. The first value found decides: one outside the levels its source takes is
// unresolvable, never passed over for a later one.
// DEVCYCLE_MANAGED_SETTINGS_DIR is the tests' stand-in for the machine's managed directory, read here
// only: scripts/git-policy.mjs decides permissions from the real one.
export function resolveEffort({ env = process.env, cwd = process.cwd(), model, managedDir = env.DEVCYCLE_MANAGED_SETTINGS_DIR || MANAGED_SETTINGS_DIRS[platformLayer.currentPlatform()] }) {
  const sources = settingsSources({ env, cwd, managedDir });
  const level = (source, where, value, levels) => (levels.includes(value)
    ? { effort: EFFORT_LEVELS[Math.min(EFFORT_LEVELS.indexOf(value), effortCap(sources, model))], source }
    : { effort: null, source, problem: `${where} is ${JSON.stringify(value)}, not one of ${levels.join(", ")}` });
  if (env.CLAUDE_EFFORT) return level("env", "CLAUDE_EFFORT", env.CLAUDE_EFFORT, EFFORT_LEVELS);
  for (const { settings, fileOf, user } of sources) {
    const entries = modelEntries(settings, model);
    if (entries.length > 1 && isAlias(model)) return { ...UNKNOWN_EFFORT };
    const own = entries.find(([, entry]) => isSet(entry?.effortLevel));
    if (own) {
      const [key, entry] = own;
      const file = fileOf((part) => part.modelSettings?.[key]?.effortLevel);
      return level("modelSettings", `modelSettings["${key}"].effortLevel in ${file}`, entry.effortLevel, SETTINGS_EFFORT_LEVELS);
    }
    if (isSet(settings.effortLevel) && (!user || readsUserEffort(model)))
      return level("effortLevel", `effortLevel in ${fileOf((part) => part.effortLevel)}`, settings.effortLevel, SETTINGS_EFFORT_LEVELS);
  }
  return { ...UNKNOWN_EFFORT };
}
