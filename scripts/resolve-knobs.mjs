#!/usr/bin/env node
// Resolves devcycle's userConfig knobs from the placeholders an entry command renders. Only command
// text is templated -- a playbook or reference a stage opens with Read never sees a substituted
// value -- so every entry command passes all twenty rendered placeholders here and stages read the
// printed `knobs:` line. references/config.md states the resolution order; this file is its
// executable form, and ROSTER is the roster's fifth hand-kept copy that golden-path holds in parity.
// Its enum `values` own each fixed set: validate.mjs holds plugin.json's `options` lists to them.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { claudeConfigHome } from "./claude-settings.mjs";
import { parseFlags, requireValue } from "./cli-flags.mjs";
import { parsePool } from "./model-pool.mjs";

const profileRow = (lean, standard, thorough) => ({ lean, standard, thorough });

// Roster order is references/config.md § The knob roster's order, and the order `knobs:` prints in.
// A `live` knob's reader takes the global value itself rather than the `knobs:` line
// (references/config.md § Knob channel), so a cycle cannot keep an older value of it.
export const ROSTER = [
  { key: "profile", kind: "enum", values: ["lean", "standard", "thorough"], fallback: "standard" },
  { key: "gitPolicy", kind: "enum", values: ["local-commits-only", "push-allowed", "open-pr"], fallback: "local-commits-only" },
  { key: "docTrackingPolicy", kind: "enum", values: ["all-local", "standard", "all-tracked"], fallback: "standard" },
  { key: "reviewDepth", kind: "enum", values: ["auto", "profile", "single", "panel"], fallback: "auto", profileRow: profileRow("single", "single", "panel") },
  { key: "crossModelReview", kind: "boolean", fallback: "false" },
  { key: "onDeviceGate", kind: "enum", values: ["auto", "human-required", "auto-ok"], fallback: "auto" },
  { key: "implementerModel", kind: "model", fallback: "auto" },
  { key: "taskReviewerModel", kind: "model", fallback: "auto" },
  { key: "branchReviewModel", kind: "model", fallback: "auto" },
  { key: "walkthroughModel", kind: "model", fallback: "auto" },
  { key: "planningStrategy", kind: "enum", values: ["auto", "status-quo", "inline", "grouped", "checkpointed"], fallback: "auto" },
  { key: "planningBudgetUSD", kind: "usd", fallback: "0" },
  { key: "learnStalenessSessions", kind: "count", min: 0, fallback: "5" },
  { key: "learnStalenessDays", kind: "count", min: 0, fallback: "14" },
  { key: "learnSessionCap", kind: "count", min: 1, fallback: "100" },
  { key: "subagentBudget", kind: "enum", values: ["off", "warn", "enforce"], fallback: "warn", live: true },
  { key: "handoffNotification", kind: "enum", values: ["off", "terminal", "push", "both"], fallback: "off" },
  { key: "executionMode", kind: "enum", values: ["ask", "manual", "unattended"], fallback: "ask", live: true },
  { key: "driveWatch", kind: "enum", values: ["end", "wave", "all"], fallback: "end", live: true },
  { key: "drivePlugins", kind: "list", fallback: "none", live: true },
];

const ROSTER_KEYS = new Set(ROSTER.map(({ key }) => key));


// A renamed knob, old key to new. An update keeps the old key's stored value in settings.json but
// drops its rendered placeholder (docs/platform-notes.md § (m)), so the resolver's CLI reads it from
// there. Only the user settings file: a project- or local-scoped install falls back to unset.
export const KNOB_RENAMES = {};
const PLUGIN_ID = "devcycle@devcycle";

export function readStoredOptions(env = process.env) {
  try {
    const options = JSON.parse(readFileSync(join(claudeConfigHome(env), "settings.json"), "utf8"))?.pluginConfigs?.[PLUGIN_ID]?.options ?? {};
    return Object.fromEntries(Object.entries(options).map(([key, value]) => [key, String(value)]));
  } catch {
    return {};
  }
}

export function recoverRenamedKnobs(raw, { renames = KNOB_RENAMES, stored = {} } = {}) {
  const next = { ...raw };
  const renamed = [];
  for (const [old, key] of Object.entries(renames)) {
    const entry = ROSTER.find((knob) => knob.key === key);
    if (!entry || isUnset(stored[old])) continue;
    const unset = isUnset(next[key]) || (stored[key] === undefined && inSet(entry, next[key]) === entry.fallback);
    if (!unset) continue;
    const value = inSet(entry, stored[old]);
    if (value === null) continue;
    next[key] = value;
    renamed.push({ old, key, value });
  }
  return { raw: next, renamed };
}

export const formatRenamedLine = ({ old, key, value }) =>
  `knob-renamed: ${old} → ${key}=${value}; your value was kept. To store it under the new name, run: claude plugin install devcycle@devcycle --config ${key}=${value}`;

// A literal placeholder is an option nothing substituted; `auto` is config.md's spelling of unset.
// An unset option can also render as its declared default (`docs/platform-notes.md` § (a)), which
// `resolveKnobs` tells apart only for `explicit:`, since every declared default resolves to the fallback.
export function isUnset(value) {
  const v = (value ?? "").trim();
  return v === "" || v === "auto" || v.startsWith("${user_config.");
}

// The value's normalized in-set form, or null when it lies outside the knob's allowed set.
export function inSet(entry, value) {
  const v = value.trim();
  switch (entry.kind) {
    case "enum":
      return entry.values.includes(v) ? v : null;
    case "boolean":
      return v === "true" || v === "false" ? v : null;
    case "count":
      return /^\d+$/.test(v) && Number(v) >= entry.min ? String(Number(v)) : null;
    case "usd":
      return /^\d+(\.\d{1,2})?$/.test(v) ? String(Number(v)) : null;
    case "model": {
      // An id with whitespace inside it would print unquoted on the knobs: line and split apart
      // when parseRecordedLine reads that line back, so it is refused rather than normalized.
      const pool = parsePool(v);
      return pool.kind === "unset" || pool.entries.some((id) => /\s/.test(id)) ? null : pool.entries.join(",");
    }
    case "list":
      // `none` and `all` are whole values, never members of a list.
      if (v === "none" || v === "all") return v;
      return /^[A-Za-z0-9._-]+(,[A-Za-z0-9._-]+)*$/.test(v) && !v.split(",").some((name) => name === "none" || name === "all") ? v : null;
    default:
      throw new Error(`unknown knob kind ${entry.kind}`);
  }
}

export function allowedSet(entry) {
  switch (entry.kind) {
    case "enum":
      return entry.values.join(" | ");
    case "boolean":
      return "true | false";
    case "count":
      return `a whole number of at least ${entry.min}`;
    case "usd":
      return "a non-negative dollar amount with at most two decimals";
    case "list":
      return "none, all, or a comma-separated list of plugin names";
    default:
      return "auto, a model id, or a comma-separated pool of ids";
  }
}

export function resolveKnobs(raw, { stored = {} } = {}) {
  const knobs = {};
  const explicit = [];
  const warnings = [];
  const resolveOne = (entry, profile) => {
    const value = raw[entry.key];
    if (isUnset(value)) return entry.fallback;
    const normalized = inSet(entry, value);
    if (normalized !== null) {
      if (normalized !== entry.fallback || inSet(entry, stored[entry.key] ?? "") === normalized) explicit.push(entry.key);
      // `profile` is the one explicit value not kept verbatim: it names the profile's row.
      return entry.profileRow && normalized === "profile" ? entry.profileRow[profile] : normalized;
    }
    warnings.push(`${entry.key}=${value.trim()} is not one of ${allowedSet(entry)}; using ${entry.fallback}`);
    return entry.fallback;
  };
  const [profileEntry, ...rest] = ROSTER;
  knobs.profile = resolveOne(profileEntry, undefined);
  for (const entry of rest) knobs[entry.key] = resolveOne(entry, knobs.profile);
  return { knobs, explicit, warnings };
}

export const formatKnobsLine = (knobs) => "knobs: " + ROSTER.map(({ key }) => `${key}=${knobs[key]}`).join(" ");

export const formatExplicitLine = (explicit) => ["explicit:", ...explicit].join(" ");

// Reads `key=value` tokens from a recorded line -- a state file's `- knobs:` line or its
// `configured:` KEY=VALUE list. Tokens split on whitespace and one trailing comma (the
// `configured:` list's separator) is dropped; anything that is not a roster `key=value` -- the
// `knobs:` label, a date, the legacy `· profile-asked` marker -- is ignored.
export function parseRecordedLine(line, renames = KNOB_RENAMES) {
  const recorded = {};
  const fromOld = {};
  for (const token of line.trim().split(/\s+/)) {
    const m = /^([A-Za-z]+)=(.+)$/.exec(token.replace(/,$/, ""));
    if (!m) continue;
    if (ROSTER_KEYS.has(m[1])) recorded[m[1]] = m[2];
    else if (ROSTER_KEYS.has(renames[m[1]])) fromOld[renames[m[1]]] = m[2];
  }
  return { ...fromOld, ...recorded };
}

// A recorded `auto` on a knob whose fallback is not `auto` is only the unset spelling, which that
// knob's resolution never prints, so it is no difference. Where the fallback is `auto` -- the
// `*Model` knobs, reviewDepth, onDeviceGate -- the line prints it, so a recorded `auto` is a value
// like any other. A live knob is never a difference: keeping its recorded value would change
// nothing its reader does.
export function compareKnobs(recorded, knobs) {
  const changes = [];
  for (const entry of ROSTER) {
    if (entry.live || !Object.hasOwn(recorded, entry.key)) continue;
    const old = recorded[entry.key];
    if (old === "auto" && entry.fallback !== "auto") continue;
    const comparable = entry.kind === "model" && old !== "auto" ? parsePool(old).entries.join(",") : old;
    if (comparable !== knobs[entry.key]) changes.push({ key: entry.key, old, new: knobs[entry.key] });
  }
  return changes;
}

const KNOWN_FLAGS = {
  ...Object.fromEntries(ROSTER.map(({ key }) => [`--${key}`, "value"])),
  "--compare": "value",
  "--json": "none",
};

function cli(argv) {
  const { flags } = parseFlags(argv, KNOWN_FLAGS);
  const missing = ROSTER.map(({ key }) => `--${key}`).filter((flag) => !(flag in flags));
  if (missing.length) throw new Error(`missing ${missing.join(", ")} -- pass every knob's rendered placeholder`);
  const provided = Object.fromEntries(ROSTER.map(({ key }) => [key, flags[`--${key}`] ?? ""]));
  const stored = readStoredOptions();
  const { raw, renamed } = recoverRenamedKnobs(provided, { stored });
  const recovered = Object.fromEntries(renamed.map(({ key, value }) => [key, value]));
  const { knobs, explicit, warnings } = resolveKnobs(raw, { stored: { ...stored, ...recovered } });
  for (const w of warnings) console.error(`resolve-knobs: warning: ${w}`);
  const compareLine = requireValue(flags, "--compare", "a recorded knobs: or configured: line");
  const changes = compareLine === undefined ? undefined : compareKnobs(parseRecordedLine(compareLine), knobs);
  if ("--json" in flags) {
    console.log(JSON.stringify(changes === undefined ? { knobs, explicit, warnings } : { knobs, explicit, warnings, changes }));
  } else if (changes !== undefined) {
    for (const c of changes) console.log(`${c.key}: ${c.old} → ${c.new}`);
  } else {
    console.log(formatKnobsLine(knobs));
    console.log(formatExplicitLine(explicit));
    for (const r of renamed) console.log(formatRenamedLine(r));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    cli(process.argv.slice(2));
  } catch (e) {
    console.error(`resolve-knobs: ${e.message}`);
    process.exit(1);
  }
}
