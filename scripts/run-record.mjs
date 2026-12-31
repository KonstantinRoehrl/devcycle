#!/usr/bin/env node
// Writes devcycle's run record: append-only JSONL, one object per line, under
// ~/.claude/devcycle/runs/<repo-slug>/<run-id>.jsonl. Ids, counts and enum values only —
// never code, never prose excerpts, never host paths. Session ids are stored hashed so the
// redaction screener's session-id pattern needs no exemption.
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { isMain } from "./is-main.mjs";
import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { now } from "./stamp.mjs";
import { gitToplevel } from "../src/core/git-identity.mjs";
import { parseFlags } from "./cli-flags.mjs";

export { gitToplevel };

// The vocabulary of a findings row (references/ledger.md § The findings row); the schema restates it.
// Severities are the scale of a review finding, most severe first.
export const SEVERITIES = Object.freeze(["critical", "high", "medium", "low"]);
export const CAUGHT_AT = Object.freeze(["task-review", "branch-review", "on-device", "pull-request"]);
export const FINDING_OUTCOMES = Object.freeze(["fixed", "deferred", "refuted", "unverified"]);

const SCHEMA_PATH = fileURLToPath(new URL("../tests/fixtures/run-record.schema.json", import.meta.url));
const CULPRITS_PATH = fileURLToPath(new URL("../references/culprits.json", import.meta.url));
const NOVEL_RE = /^novel:[a-z0-9]+(-[a-z0-9]+){0,5}$/;
const sha256 = (s) => createHash("sha256").update(s).digest("hex");

// Read lazily: the vocabulary file is only touched when a line actually carries a culprit, so
// the common append path does no extra I/O. Phase 1 writes null here, Phase 3 populates it.
export function validateCulprit(value, culpritsPath = CULPRITS_PATH) {
  if (value === null || value === undefined) return [];
  if (NOVEL_RE.test(value)) return [];
  let vocab;
  try {
    vocab = JSON.parse(readFileSync(culpritsPath, "utf8"));
  } catch (err) {
    return [`culprit "${value}" cannot be checked — references/culprits.json unreadable: ${err.message}`];
  }
  if (!Array.isArray(vocab))
    return [`culprit "${value}" cannot be checked — references/culprits.json must be an array`];
  return vocab.some((e) => e && typeof e === "object" && typeof e.slug === "string" && e.slug === value)
    ? []
    : [`culprit "${value}" is neither a culprits.json slug nor a novel: slug`];
}

export function repoSlug(toplevel) {
  const sanitized = basename(toplevel)
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return `${sanitized || "repo"}-${sha256(toplevel).slice(0, 8)}`;
}

export function hashSession(sessionId) {
  return sha256(sessionId);
}

export function runsDirForRepo(toplevel) {
  const base = process.env.DEVCYCLE_RUNS_DIR ?? join(homedir(), ".claude", "devcycle", "runs");
  return join(base, repoSlug(toplevel));
}
export function recordPath(toplevel, runId) {
  return join(runsDirForRepo(toplevel), `${runId}.jsonl`);
}

// The per-run reader every caller of a run's rows shares.
export function runRows(root, run) {
  if (!run) return [];
  let text;
  try {
    text = readFileSync(recordPath(gitToplevel(root), run), "utf8");
  } catch {
    return [];
  }
  return text.split("\n").flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  }).filter(Boolean);
}

export function subSchemaFor(schema, kind) {
  return (schema.oneOf ?? []).find((s) => s.properties?.kind?.const === kind) ?? null;
}

function schemaFor(kind) {
  return subSchemaFor(JSON.parse(readFileSync(SCHEMA_PATH, "utf8")), kind);
}

const typesOf = (prop) => [prop.type ?? []].flat();
const isNumeric = (prop) => typesOf(prop).some((type) => type === "integer" || type === "number");
// Explicit null is a value only where the schema says so: a nullable type, or null in the enum.
export const admitsNull = (prop) => typesOf(prop).includes("null") || (prop.enum ?? []).includes(null);

// What a field means where its enum alone does not say, appended to that field's enum refusal.
const FIELD_MEANINGS = {
  attributedBy: "who chose the culprit slug: a user's gate correction is recorded as coordinator, which picks the slug (references/ledger.md, the event row)",
};

// Validates at write time so a malformed line never reaches the file. CI's check 13 guards the
// declared shape; this guards every real append.
export function validate(obj, sub) {
  const errors = [];
  for (const req of sub.required ?? [])
    if (!(req in obj) || obj[req] === undefined) errors.push(`missing required field "${req}"`);
  for (const [key, value] of Object.entries(obj)) {
    const prop = sub.properties?.[key];
    if (!prop) {
      errors.push(`field "${key}" is not declared for kind "${obj.kind}"`);
      continue;
    }
    if (value === null && admitsNull(prop)) continue;
    if (prop.enum && !prop.enum.includes(value))
      errors.push(`"${key}" value "${value}" is not one of ${prop.enum.join(" | ")}${FIELD_MEANINGS[key] ? ` — ${FIELD_MEANINGS[key]}` : ""}`);
    if (prop.const !== undefined && value !== prop.const)
      errors.push(`"${key}" must be ${JSON.stringify(prop.const)}`);
    if (prop.pattern && !new RegExp(prop.pattern).test(String(value)))
      errors.push(`"${key}" does not match ${prop.pattern}`);
    if (typesOf(prop).includes("integer") && !Number.isInteger(value))
      errors.push(`"${key}" must be an integer`);
    // A non-numeric flag coerces to NaN, which passes `minimum` and serializes as null.
    if (typesOf(prop).includes("number") && (typeof value !== "number" || Number.isNaN(value)))
      errors.push(`"${key}" must be a number`);
    if (typesOf(prop).includes("boolean") && typeof value !== "boolean")
      errors.push(`"${key}" must be a boolean`);
    if (typesOf(prop).includes("object")) {
      if (typeof value !== "object" || value === null || Array.isArray(value)) errors.push(`"${key}" must be an object`);
      else
        for (const [name, each] of Object.entries(value)) {
          if (prop.propertyNames?.pattern && !new RegExp(prop.propertyNames.pattern).test(name))
            errors.push(`"${key}" key "${name}" does not match ${prop.propertyNames.pattern}`);
          if (typeof prop.additionalProperties !== "object") continue;
          if (typesOf(prop.additionalProperties).includes("integer") && !Number.isInteger(each))
            errors.push(`"${key}.${name}" must be an integer`);
          if (prop.additionalProperties.minimum !== undefined && Number(each) < prop.additionalProperties.minimum)
            errors.push(`"${key}.${name}" must be >= ${prop.additionalProperties.minimum}, got ${each}`);
        }
    }
    if (prop.minimum !== undefined && Number(value) < prop.minimum)
      errors.push(`"${key}" must be >= ${prop.minimum}, got ${value}`);
  }
  return errors;
}

export function writeLine(toplevel, runId, obj) {
  const sub = schemaFor(obj.kind);
  if (!sub) die(`unknown kind "${obj.kind}"`);
  const errors = [...validate(obj, sub), ...validateCulprit(obj.culprit)];
  if (errors.length) die(errors.join("; "));
  const p = recordPath(toplevel, runId);
  mkdirSync(dirname(p), { recursive: true });
  appendFileSync(p, JSON.stringify(obj) + "\n");
}

// Number("") is 0, so a blank count, usually a measurement that failed upstream, is refused before it
// is coerced: recorded, it would read as a measured zero.
function refuseBlank(flags, names) {
  const blank = names.filter((name) => flags[name]?.trim() === "");
  if (blank.length) die(`blank value for ${blank.map((name) => `--${name}`).join(", ")}: pass a number, or leave the flag out when the value is unknown`);
}

// A flag whose value is a JSON object, such as --reads; validate() then checks its shape.
function parseJsonFlag(name, raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return die(`--${name} must be JSON, got "${raw}"`);
  }
}

function die(msg) {
  process.stderr.write(`run-record: ${msg}\n`);
  process.exit(1);
}

// One flag map per subcommand, so a flag the subcommand never reads is refused rather than dropped.
// `append` declares every field any kind's schema declares, not just the chosen kind's: the kind is
// itself an argv value, so the parse cannot know it yet. A typo fails here as unrecognised; a real
// field of another kind still reaches validate() and its "not declared for kind" message.
const NEW_FLAGS = {
  "--plugin-version": "value", "--plugin-sha": "value", "--startedAt": "value",
  "--repo": "value", "--knobs": "value",
};
const WORKLOAD_FLAGS = {
  "--run": "value", "--base": "value", "--requestKind": "value", "--planned-task-count": "value",
  "--wave-count": "value", "--repo": "value",
};
function appendFlags() {
  const fields = JSON.parse(readFileSync(SCHEMA_PATH, "utf8")).oneOf
    .flatMap((s) => Object.keys(s.properties ?? {}));
  return {
    ...Object.fromEntries(fields.map((f) => [`--${f}`, "value"])),
    "--run": "value", "--kind": "value", "--repo": "value", "--sessionId": "value",
    "--json": "repeat",
  };
}

// "present", not "nonEmpty": an empty value is a value here, so a cycle start whose
// CLAUDE_CODE_SESSION_ID is unset still records its session, as it always has.
function parseArgs(argv, knownFlags) {
  let parsed;
  try {
    parsed = parseFlags(argv, knownFlags, { requireValues: "present" });
  } catch (e) {
    die(e.message);
  }
  const flags = {}, objects = {};
  for (const [flag, value] of Object.entries(parsed.flags)) {
    const name = flag.slice(2);
    if (name !== "json") {
      flags[name] = value;
      continue;
    }
    for (const pair of value) {
      const eq = pair.indexOf("=");
      if (eq < 1) die(`--json requires KEY=VALUE, got "${pair}"`);
      const key = pair.slice(0, eq);
      objects[key] = parseJsonFlag(`json ${key}`, pair.slice(eq + 1));
    }
  }
  return { flags, objects };
}

// A failed git call is a failed measurement, never zero work: throw with git's own message so
// the finish-stage call fails loudly, while the hook's non-zero-status guard keeps it a no-op.
function gitOutput(cwd, args) {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  if (r.error || r.status !== 0) {
    const why = r.error?.message ?? ((r.stderr ?? "").trim() || `exit ${r.status}`);
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${why}`);
  }
  return r.stdout ?? "";
}

// Derives workload counts from git itself rather than the caller, so a workload line always
// reflects what actually landed between base and HEAD — never a self-reported count.
export function diffStats(base, cwd = process.cwd()) {
  const num = gitOutput(cwd, ["diff", "--numstat", `${base}...HEAD`]);
  const status = gitOutput(cwd, ["diff", "--name-status", `${base}...HEAD`]);
  let insertions = 0, deletions = 0, filesChanged = 0;
  for (const line of num.split("\n").filter(Boolean)) {
    const [add, del] = line.split("\t");
    filesChanged++;
    if (add !== "-") insertions += Number(add);   // "-" marks a binary file
    if (del !== "-") deletions += Number(del);
  }
  let filesCreated = 0, filesDeleted = 0;
  for (const line of status.split("\n").filter(Boolean)) {
    const code = line[0];
    if (code === "A") filesCreated++;
    else if (code === "D") filesDeleted++;
  }
  return { filesChanged, filesCreated, filesDeleted, insertions, deletions };
}

const USAGE = "usage: run-record.mjs <new|append|workload> [flags] — append --help [--kind <kind>] lists a kind's fields";

// append's fields per kind, from the schema it validates against, as the flags that set them: runId
// and kind come from --run and --kind, and a session's sessionHash from --sessionId.
function appendUsage(kind) {
  const kinds = JSON.parse(readFileSync(SCHEMA_PATH, "utf8")).oneOf.filter((s) => !kind || s.properties?.kind?.const === kind);
  if (!kinds.length) die(`unknown kind "${kind}"`);
  const flagOf = (field) => (field === "sessionHash" ? "--sessionId" : `--${field}`);
  const list = (fields) => fields.map(flagOf).join(" ") || "none";
  return kinds.map((s) => {
    const fields = Object.keys(s.properties ?? {}).filter((field) => field !== "kind" && field !== "runId");
    const required = fields.filter((field) => s.required?.includes(field));
    return `append --kind ${s.properties.kind.const}\n  required: ${list(required)}\n  optional: ${list(fields.filter((field) => !required.includes(field)))}`;
  }).join("\n");
}

// The --kind an `append --help` names, in either flag form, or null.
function helpKind(rest) {
  const at = rest.indexOf("--kind");
  return at >= 0 ? (rest[at + 1] ?? null) : (rest.find((arg) => arg.startsWith("--kind="))?.slice("--kind=".length) ?? null);
}

async function main() {
  const [sub, ...rest] = process.argv.slice(2);
  if (sub === "--help") return void process.stdout.write(`${USAGE}\n`);
  if (sub === "append" && rest.includes("--help")) return void process.stdout.write(`${appendUsage(helpKind(rest))}\n`);
  // Own keys only: a bare `{...}[sub]` resolves "constructor" to Object's function, which would
  // reach parseFlags as a flag map. A getter keeps append's schema read off the other subcommands.
  const flagMaps = { new: () => NEW_FLAGS, append: appendFlags, workload: () => WORKLOAD_FLAGS };
  if (!Object.hasOwn(flagMaps, sub)) die(USAGE);
  const knownFlags = flagMaps[sub]();
  const { flags, objects } = parseArgs(rest, knownFlags);
  const toplevel = flags.repo ?? gitToplevel(process.cwd());
  const boolFields = new Set(["background", "fork", "windowAssumed", "isAborted", "explicitModel",
    "consentExecuting", "consentCoverage", "consentMutation", "complete", "compacted", "againstContinue", "driven",
    "codePinned", "newAbstraction", "crossPackage"]);
  const objectFields = new Set(["reads", "counts"]);

  if (sub === "new") {
    // Imported here, not at the top: hooks load this module and must not pay for either.
    const { runConditions } = await import("./run-conditions.mjs");
    const { parseRecordedLine } = await import("./resolve-knobs.mjs");
    const recorded = flags.knobs === undefined ? {} : parseRecordedLine(flags.knobs);
    if (flags.knobs !== undefined && !Object.keys(recorded).length)
      die("--knobs names no setting: pass the knobs: line scripts/resolve-knobs.mjs printed");
    const runId = randomBytes(8).toString("hex");
    writeLine(toplevel, runId, {
      kind: "run",
      runId,
      schemaVersion: 1,
      pluginVersion: flags["plugin-version"],
      pluginSha: flags["plugin-sha"],
      repoSlug: repoSlug(toplevel),
      // The field stays: doctor compares versions within one profile, and older records hold three values.
      profile: "standard",
      knobs: recorded,
      startedAt: flags.startedAt ?? now(),
      ...runConditions({ checkout: flags.repo ?? process.cwd() }),
    });
    process.stdout.write(runId + "\n");
  } else if (sub === "append") {
    const runId = flags.run;
    if (!runId) die("append requires --run <runId>");
    const obj = { kind: flags.kind, runId };
    const sub = schemaFor(flags.kind);
    const numeric = new Set(Object.entries(sub?.properties ?? {}).filter(([, prop]) => isNumeric(prop)).map(([name]) => name));
    refuseBlank(flags, [...numeric]);
    for (const [k, v] of Object.entries(flags)) {
      if (k === "run" || k === "kind" || k === "repo") continue;
      if (k === "sessionId") obj.sessionHash = hashSession(v);
      else if (v === "null" && sub?.properties?.[k] && admitsNull(sub.properties[k])) obj[k] = null;
      else if (boolFields.has(k)) obj[k] = v === "true" ? true : v === "false" ? false : v;
      else if (objectFields.has(k)) obj[k] = parseJsonFlag(k, v);
      else obj[k] = numeric.has(k) ? Number(v) : v;
    }
    for (const [k, v] of Object.entries(objects)) obj[k] = v;
    if (["event", "agent-depth", "agent-trace", "agent-cost", "plan-stats", "session-end", "reset-cost", "guard-denial", "findings"].includes(obj.kind) && obj.ts === undefined)
      obj.ts = now();
    // An estimate nobody gave is recorded as unknown, so every new triage row carries both.
    if (obj.kind === "triage") {
      obj.expectedFiles ??= "unknown";
      obj.expectedPackages ??= "unknown";
    }
    // A driven session records its ending on its drive row, never as session-end: doctor reads this to
    // tell which sessions owe one. A row without it predates session-end records.
    if (obj.kind === "session" && obj.driven === undefined) obj.driven = Boolean(process.env.DEVCYCLE_DRIVE_TOKEN);
    writeLine(toplevel, runId, obj);
  } else if (sub === "workload") {
    const runId = flags.run;
    if (!runId) die("workload requires --run <runId>");
    if (!flags.base) die("workload requires --base <sha>");
    refuseBlank(flags, ["planned-task-count", "wave-count"]);
    // The record path is shared by every worktree of the repo; the diff is the calling checkout's own.
    const checkout = flags.repo ?? process.cwd();
    let stats, baseCommit;
    try {
      stats = diffStats(flags.base, checkout);
      baseCommit = gitOutput(checkout, ["merge-base", flags.base, "HEAD"]).trim();
    } catch (e) { die(e.message); }
    const obj = {
      kind: "workload", runId,
      requestKind: flags.requestKind ?? die("workload requires --requestKind"),
      ...stats,
      plannedTaskCount: Number(flags["planned-task-count"] ?? 0),
      waveCount: Number(flags["wave-count"] ?? 0),
      baseCommit,
    };
    writeLine(toplevel, runId, obj);
  } else {
    die(USAGE);
  }
}

if (isMain(import.meta.url, process.argv[1])) main();
