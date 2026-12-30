#!/usr/bin/env node
// Which playbook or skill each stage is entered through, and its re-entry note, read from
// references/stages.json — the stage dispatch's single owner. resume-check.mjs and
// find-state-files.mjs print the same two lines, so neither command opens references/resume.md
// to find an entry. Run it as `stage-entry.mjs <stage> [--state <path>]` at a stage transition;
// `planning` is refused while the state file's spec row names a spec that has no current approval,
// and `execution` without the user's approval of the plan (references/plan-approval.md). A delegated
// cycle (references/delegated-approval.md) is also refused `fast-path`, `planning` while that row names
// no spec, and `execution` without a current spec approval.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "./is-main.mjs";
import platform from "../workflows/lib/platform.js";
import { parseFlags } from "./cli-flags.mjs";
import { BARE } from "./citation-grammar.mjs";
import { delegationOf, shortPathRefusal } from "./delegation.mjs";
import { field } from "./md-field.mjs";
import { executionRefusal, specApproval } from "./spec-claims.mjs";

export const PLUGIN_ROOT = fileURLToPath(new URL("..", import.meta.url));
// DEVCYCLE_STAGES_PATH lets a test point the loader at a broken table; nothing else sets it.
export const stagesPath = () => process.env.DEVCYCLE_STAGES_PATH || join(PLUGIN_ROOT, "references/stages.json");

const ENTRY = /^(?:playbooks\/[a-z0-9-]+\.md|superpowers:[a-z-]+)$/;

export function loadStages(path = stagesPath()) {
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    throw new Error(`cannot read ${path}`);
  }
  let table;
  try {
    table = JSON.parse(raw);
  } catch (err) {
    throw new Error(`${path} is not valid JSON — ${err.message}`);
  }
  if (typeof table !== "object" || table === null || Array.isArray(table))
    throw new Error(`${path} must be a JSON object mapping each stage to { entry, note }`);
  for (const [stage, spec] of Object.entries(table)) {
    if (typeof spec?.entry !== "string" || !ENTRY.test(spec.entry))
      throw new Error(`${path}: "${stage}".entry must be playbooks/<file>.md or superpowers:<skill>, got ${JSON.stringify(spec?.entry)}`);
    if (typeof spec.note !== "string")
      throw new Error(`${path}: "${stage}".note must be a string (empty when the entry needs no note)`);
  }
  return table;
}

// The session reading these lines runs in the user's repo, where a plugin-relative path resolves
// to nothing — so a playbook entry, and any surface path in the note, prints absolute. A printed path
// is forward-slashed: the session pastes it into a shell command, where a backslash is an escape.
export function stageEntry(stage, { path = stagesPath(), root = PLUGIN_ROOT } = {}) {
  const table = loadStages(path);
  if (!Object.hasOwn(table, stage)) throw new Error(`no entry for stage "${stage}" in ${path}`);
  const { entry, note } = table[stage];
  return {
    entry: entry.startsWith("playbooks/") ? platform.toPosixPath(join(root, entry)) : entry,
    note: note.replace(BARE, (m) => platform.toPosixPath(join(root, m))),
  };
}

export const entryLines = ({ entry, note }) => [`entry: ${entry}`, `note: ${note || "none"}`];

// `done` is in the enum but not the table: a closed cycle resumes at nothing, which is an answer,
// not a fault, so resume-check.mjs and find-state-files.mjs print this instead of an entry.
export const CLOSED_STAGE = "done";
export const CLOSED_LINE = "closed: this cycle is done — nothing to resume; /devcycle:cycle reuses its state file";
// Where a session reads the dispatch when no entry line printed; absolute for the same reason as an entry.
export const FALLBACK = `${platform.toPosixPath(join(PLUGIN_ROOT, "references/resume.md"))} § Resuming at the recorded stage`;

const DEFAULT_STATE = join(".devcycle", "state.md");

// The spec the state file's `spec:` row names, or null when it names none (absent, blank, `<tbd>`, `none…`).
const specRowPath = (stateText) => {
  const path = field(stateText, "spec")?.split(/\s+/)[0] ?? "";
  return ["", "<tbd>"].includes(path) || path.startsWith("none") ? null : path;
};

// The one read behind every refusal below. An absent state file is no gate (`text: null`); one that
// exists but cannot be read is refused (`error`) rather than treated as absent.
function readState(statePath) {
  if (!existsSync(statePath)) return { text: null };
  try {
    return { text: readFileSync(statePath, "utf8") };
  } catch (err) {
    return { error: `cannot read ${statePath} — ${err.message}` };
  }
}

const gate = (statePath, refusal) => {
  const { text, error } = readState(statePath);
  return error ?? (text === null ? null : refusal(text));
};

// The checkout that holds the state file's .devcycle/, which its relative paths resolve against.
const checkoutOf = (statePath) => dirname(dirname(statePath));

// Planning is entered only on an approved spec; a spec row naming none is ungated unless the cycle is
// delegated, whose execution asks for that approval. `text` stands in for the file's content, for a
// caller checking the state it is about to write.
export function planningRefusal(statePath, text) {
  const onDisk = readState(statePath);
  if (text === undefined) {
    if (onDisk.error) return onDisk.error;
    if (onDisk.text === null) return null;
    text = onDisk.text;
  }
  const spec = specRowPath(text);
  if (spec === null ? delegationOf(text) === null : specApproval(text, checkoutOf(statePath))?.current) return null;
  // The stage comes from the file: a boundary's `text` already reads `planning`. Past brainstorm only
  // the user approves (references/delegated-approval.md), and an unreadable file names no stage.
  const agents = delegationOf(text) === "standing" && field(onDisk.text ?? "", "stage") === "brainstorm";
  const remedy = agents
    ? "approve it as references/delegated-approval.md says, with spec-claims.mjs approve --delegated"
    : "ask for approval, then run spec-claims.mjs approve";
  const why = spec === null ? "the spec: row names none, so write the design document and name it there" : `${spec} has no current approval`;
  return `planning needs an approved spec: ${why} — ${remedy}`;
}

// The stages this command refuses to enter, each with its reason or null.
const REFUSALS = {
  planning: (statePath) => planningRefusal(statePath),
  "fast-path": (statePath) => gate(statePath, shortPathRefusal),
  execution: (statePath) => gate(statePath, (text) => executionRefusal(text, checkoutOf(statePath))),
};

function main(argv) {
  let positionals;
  let flags;
  try {
    ({ positionals, flags } = parseFlags(argv, { "--state": "value" }, { allowPositionals: true, requireValues: "nonEmpty" }));
  } catch (err) {
    console.error(`stage-entry: ${err.message}`);
    process.exit(1);
  }
  if (positionals.length !== 1) {
    console.error("stage-entry: usage: stage-entry.mjs <stage> [--state <path>]");
    process.exit(1);
  }
  try {
    const refusal = Object.hasOwn(REFUSALS, positionals[0]) ? REFUSALS[positionals[0]](flags["--state"] ?? DEFAULT_STATE) : null;
    if (refusal) throw new Error(refusal);
    for (const line of entryLines(stageEntry(positionals[0]))) console.log(line);
  } catch (err) {
    console.error(`stage-entry: ${err.message}`);
    process.exit(1);
  }
}

if (isMain(import.meta.url, process.argv[1])) main(process.argv.slice(2));
