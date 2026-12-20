// Claude Code's own settings, read as Claude Code reads them: the config home (CLAUDE_CONFIG_DIR when
// set, ~/.claude otherwise) and the effort a session started in a checkout runs at.
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { cmpSemver, SEMVER_RE } from "./semver.mjs";

// The model effort levels of the model configuration page, https://code.claude.com/docs/en/model-config.md
// verified against Claude Code 2.1.334 on 2026-12-02
export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"];
// A driven run's effort: "default", resolveEffort's answer when nothing sets a level, passes no --effort.
export const EFFORT_CHOICES = Object.freeze([...EFFORT_LEVELS, "default"]);
// Claude Code's settings schema takes only these four: a "max" in a file is dropped as if unset, while
// --effort and CLAUDE_EFFORT (the active turn's effort) can carry it.
const SETTINGS_EFFORT_LEVELS = EFFORT_LEVELS.filter((level) => level !== "max");

// The oldest probed release whose Agent tool takes a per-invocation effort, which it also withholds while
// CLAUDE_CODE_EFFORT_LEVEL is set: row `agent-effort-parameter` of references/platform-sources.md § Facts.
// verified against Claude Code 2.1.336 on 2026-12-04
export const PER_DISPATCH_EFFORT_SINCE = "2.1.332";

export function perDispatchEffort({ env = process.env, version }) {
  const reachable = !env.CLAUDE_CODE_EFFORT_LEVEL && SEMVER_RE.test(version) && cmpSemver(version, PER_DISPATCH_EFFORT_SINCE) >= 0;
  return { reachable };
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

// Local, then project, then user settings; a missing or unparseable file is skipped.
function settingsFiles(env, cwd) {
  const paths = [join(cwd, ".claude", "settings.local.json"), join(cwd, ".claude", "settings.json"), join(claudeConfigHome(env), "settings.json")];
  return paths.flatMap((path) => {
    try {
      return [{ path, settings: JSON.parse(readFileSync(path, "utf8")) }];
    } catch {
      return [];
    }
  });
}

// The effort precedence of docs/decisions/README.md (2026-10-25): CLAUDE_EFFORT, else the first
// modelSettings["<model>"].effortLevel, else the first effortLevel, else Claude Code's default. The
// first value found decides: one outside the levels its source takes is unresolvable, never passed over
// for a later one. A file's "max" is no value found at all, since Claude Code does not read it either.
export function resolveEffort({ env = process.env, cwd = process.cwd(), model }) {
  const level = (source, where, value, levels) => (levels.includes(value)
    ? { effort: value, source }
    : { effort: null, source, problem: `${where} is ${JSON.stringify(value)}, not one of ${levels.join(", ")}` });
  if (env.CLAUDE_EFFORT) return level("env", "CLAUDE_EFFORT", env.CLAUDE_EFFORT, EFFORT_LEVELS);
  const set = (value) => value !== undefined && value !== "max";
  const files = settingsFiles(env, cwd);
  const perModel = model ? files.find(({ settings }) => set(settings?.modelSettings?.[model]?.effortLevel)) : undefined;
  if (perModel) return level("modelSettings", `modelSettings["${model}"].effortLevel in ${perModel.path}`, perModel.settings.modelSettings[model].effortLevel, SETTINGS_EFFORT_LEVELS);
  const shared = files.find(({ settings }) => set(settings?.effortLevel));
  if (shared) return level("effortLevel", `effortLevel in ${shared.path}`, shared.settings.effortLevel, SETTINGS_EFFORT_LEVELS);
  return { effort: "default", source: "default" };
}
