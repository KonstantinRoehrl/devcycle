#!/usr/bin/env node
// Owns finish's effective git policy (#646): which permission settings are read (through
// permissionSettingsPaths), which deny rules clamp, the protected-branch rule (isProtectedBranch),
// every reason string and the `Git policy:` handoff line. It fails safe: whenever it cannot tell, the
// policy is local-commits-only. Sources no script can see (--settings, --disallowedTools, session
// rules, server-managed settings, the macOS plist, the Windows registry, policyHelper) are left to
// Claude Code's own check at push time.
import { readFileSync, realpathSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { isMain } from "./is-main.mjs";
import platformLayer from "../workflows/lib/platform.js";
import { defaultBranches, isProtectedBranch } from "./branch-names.mjs";
import { parseFlags } from "./cli-flags.mjs";
import { MANAGED_SETTINGS_DIRS, permissionSettingsPaths } from "./claude-settings.mjs";
import { gitToplevel } from "../src/core/git-identity.mjs";
import { field } from "../src/core/pure/md-field-core.mjs";
import { stateWord } from "../src/core/pure/state-field.mjs";

export const POLICIES = ["local-commits-only", "push-allowed", "open-pr"];
const FLOOR = POLICIES[0];

export const REASONS = Object.freeze({
  deny: "a permission rule denies git push",
  protectedBranch: "the cycle's branch is the repo's default or an integration branch — direct pushes to it are not allowed",
  noDefault: "cannot resolve the repo's default branch — set origin/HEAD (`git remote set-head origin --auto`)",
  noBranch: "no cycle branch is recorded",
  gitFailed: "a git check failed, so the cycle's branch could not be classified",
  unreadable: (path) => `cannot read the permission settings at ${path}`,
  unknownPolicy: (value) => `unknown configured git policy ${JSON.stringify(value)}`,
  unknownPlatform: (platform) => `no managed settings path is known for ${platform}`,
});

// The four push commands finish may run for its branch.
export const pushForms = (branch) => [["git", "push"], ["git", "push", "origin", branch], ["git", "push", "-u", "origin", branch], ["git", "push", "--set-upstream", "origin", branch]].map((words) => words.join(" "));

const escapeRegex = (text) => text.replace(/[.+?^${}()|[\]\\]/g, "\\$&");

// Claude Code's Bash rule grammar (row `bash-deny-rule-matching` of references/platform-sources.md
// § Facts): `*` matches any text, a trailing ` *` or `:*` also matches the bare command, bare `Bash` and
// `Bash(*)` match every command. A rule naming `git push` itself clamps whatever arguments it pins: an
// exact-args deny states the intent to keep pushes out, and finish cannot tell which push it will make.
export function denyMatchesPush(rule, branch) {
  if (rule === "Bash") return true;
  const inner = /^Bash\((.*)\)$/s.exec(rule)?.[1]?.trim();
  if (inner === undefined) return false;
  if (inner === "*" || inner.startsWith("git push")) return true;
  const pattern = inner.endsWith(":*") ? `${inner.slice(0, -2)} *` : inner;
  const toRegex = (text) => new RegExp(`^${text.split("*").map(escapeRegex).join(".*")}$`, "s");
  const matchers = [toRegex(pattern), ...(pattern.endsWith(" *") ? [toRegex(pattern.slice(0, -2))] : [])];
  return pushForms(branch).some((form) => matchers.some((matcher) => matcher.test(form)));
}

// The deny rules of one settings file, or null when the file is absent. Anything else that is not a
// readable file with a plain-object `permissions` holding an array of strings throws: a rule this
// cannot classify is a rule it cannot rule out.
function denyRules(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  const settings = JSON.parse(text);
  const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  if (!isObject(settings)) throw new TypeError("settings are not an object");
  if (settings.permissions === undefined) return [];
  if (!isObject(settings.permissions)) throw new TypeError("permissions is not an object");
  const { deny = [] } = settings.permissions;
  if (!Array.isArray(deny) || deny.some((entry) => typeof entry !== "string")) throw new TypeError("deny is not a list of strings");
  return deny;
}

export function effectiveGitPolicy({ configured, branch, repoRoot, cwd = repoRoot, env = process.env, platform = platformLayer.currentPlatform(), managedDir = MANAGED_SETTINGS_DIRS[platform] }) {
  const result = (reasons) => ({ configured, effective: reasons.length ? FLOOR : configured, reasons });
  if (configured === FLOOR) return result([]);
  if (!POLICIES.includes(configured)) return result([REASONS.unknownPolicy(configured)]);
  const reasons = new Set();
  if (managedDir === undefined) reasons.add(REASONS.unknownPlatform(platform));
  const seen = new Set();
  for (const path of permissionSettingsPaths({ env, cwd, repoRoot, mainRoot: gitToplevel(repoRoot), managedDir })) {
    let identity = path;
    try {
      identity = realpathSync(path);
    } catch (error) {
      if (error.code === "ENOENT") continue;
    }
    if (seen.has(identity)) continue;
    seen.add(identity);
    try {
      if (denyRules(path)?.some((rule) => denyMatchesPush(rule, branch))) reasons.add(REASONS.deny);
    } catch {
      reasons.add(REASONS.unreadable(path));
    }
  }
  try {
    if (!branch) reasons.add(REASONS.noBranch);
    else {
      const defaults = defaultBranches(repoRoot);
      if (defaults.length === 0) reasons.add(REASONS.noDefault);
      else if (isProtectedBranch(repoRoot, branch, defaults)) reasons.add(REASONS.protectedBranch);
    }
  } catch {
    reasons.add(REASONS.gitFailed);
  }
  return result([...reasons]);
}

export function policyLine({ configured, effective, reasons }) {
  return reasons.length
    ? `Git policy: configured ${configured} → effective ${FLOOR} (${reasons.join("; ")})`
    : `Git policy: ${effective} (no override)`;
}

function main(argv) {
  let flags;
  try {
    ({ flags } = parseFlags(argv, { "--state": "value", "--json": "none" }, { requireValues: "present" }));
    if (!flags["--state"]) throw new Error("--state is required");
  } catch (error) {
    process.stderr.write(`git-policy: ${error.message}\nusage: git-policy.mjs --state <state file> [--json]\n`);
    process.exit(2);
  }
  let state = "";
  try {
    state = readFileSync(flags["--state"], "utf8");
  } catch {
    // An unreadable state file leaves `configured` empty, which clamps through unknownPolicy.
  }
  const topLevel = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8", windowsHide: true });
  const repoRoot = field(state, "root") || (topLevel.status === 0 ? topLevel.stdout.trim() : process.cwd());
  const configured = /\bgitPolicy=(\S+)/.exec(field(state, "knobs") ?? "")?.[1] ?? "";
  const branch = stateWord(state, "branch") ?? "";
  let result;
  try {
    result = effectiveGitPolicy({ configured, branch, repoRoot, cwd: process.cwd() });
  } catch {
    result = { configured, effective: FLOOR, reasons: [REASONS.gitFailed] };
  }
  process.stdout.write(flags["--json"] ? `${JSON.stringify(result)}\n` : `effective: ${result.effective}\n${policyLine(result)}\n`);
}

if (isMain(import.meta.url, process.argv[1])) main(process.argv.slice(2));
