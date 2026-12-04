#!/usr/bin/env node
// Owns the fields of the state file's `drive:` row: reading any one, and writing `model=`, `effort=`,
// `advisor=` and `escalate=`. references/drive.md owns when the row is written.
import { readFileSync } from "node:fs";
import { atomicWrite } from "./atomic-write.mjs";
import { EFFORT_LEVELS } from "./claude-settings.mjs";
import { parseFlags, requireValue } from "./cli-flags.mjs";
import { withStateRow } from "./handoff-mark.mjs";
import { isMain } from "./is-main.mjs";
import { field } from "./md-field.mjs";
import { ADVISOR_ALIASES, ceilingFamily, escalateToken, parseEscalateToken } from "./model-policy.mjs";

const fieldRe = (key) => new RegExp(`(?<!\\S)${key}=(\\S*)`);

export const rowField = (row, key) => fieldRe(key).exec(row)?.[1] || null;

const setField = (row, key, value) =>
  fieldRe(key).test(row) ? row.replace(fieldRe(key), () => `${key}=${value}`) : `${row} ${key}=${value}`;
const withoutField = (row, key) => row.replace(new RegExp(`\\s+${key}=\\S*`, "g"), "");

// An advisor or escalation answer holds only under the ceiling it was given for, so a new one drops both.
export function rewriteCeiling(row, { model, effort }) {
  const named = setField(withoutField(withoutField(row, "escalate"), "advisor"), "model", model);
  return fieldRe("effort").test(named) ? setField(named, "effort", effort) : named.replace(fieldRe("model"), (found) => `${found} effort=${effort}`);
}

export const setAdvisor = (row, value) => setField(row, "advisor", value);

// `token` is the whole field, as escalateToken writes it.
export const setEscalate = (row, token) => setField(row, "escalate", token.slice("escalate=".length));

const FLAGS = { "--state": "value", "--ceiling": "value", "--effort": "value", "--advisor": "value", "--escalate": "value" };
const EDITS = ["--ceiling", "--advisor", "--escalate"];

function editedRow(row, flags) {
  const given = EDITS.filter((name) => name in flags);
  if (given.length !== 1) throw new Error(`pass exactly one of ${EDITS.join(", ")}`);
  const [name] = given;
  const value = requireValue(flags, name, "a value");
  const effort = requireValue(flags, "--effort", "a level");
  if ((name === "--ceiling") !== (effort !== undefined)) throw new Error("--ceiling and --effort go together");
  if (name === "--ceiling") {
    const choices = [...EFFORT_LEVELS, "default"];
    if (/\s/.test(value)) throw new Error("--ceiling takes one model id");
    if (!choices.includes(effort)) throw new Error(`--effort takes one of ${choices.join(", ")}`);
    return rewriteCeiling(row, { model: value, effort });
  }
  if (name === "--advisor") {
    const choices = [...ADVISOR_ALIASES, "none"];
    if (!choices.includes(value)) throw new Error(`--advisor takes one of ${choices.join(", ")}`);
    return setAdvisor(row, value);
  }
  // The answer arrives without the ceiling it is bound to; the whole token must read back unchanged.
  const ceiling = rowField(row, "model");
  const bound = `escalate=${value}~${ceilingFamily(ceiling)}`;
  const answer = parseEscalateToken(bound);
  if (!answer || escalateToken({ ...answer, ceiling }) !== bound)
    throw new Error(`--escalate takes <family>:<n>[,<n>…]@<hash> or none@<hash>, got ${JSON.stringify(value)}`);
  return setEscalate(row, bound);
}

function cli(argv) {
  const { flags } = parseFlags(argv, FLAGS);
  const statePath = requireValue(flags, "--state");
  if (!statePath) throw new Error("--state is required");
  const text = readFileSync(statePath, "utf8");
  const row = field(text, "drive") ?? "";
  if (!/^auto\b/.test(row)) throw new Error("the state file has no auto drive row");
  const next = editedRow(row, flags);
  atomicWrite(statePath, withStateRow(text, "drive", next));
  return { ok: true, row: next };
}

if (isMain(import.meta.url, process.argv[1])) {
  try {
    console.log(JSON.stringify(cli(process.argv.slice(2))));
  } catch (e) {
    console.error(`drive-row: ${e.message}`);
    process.exit(2);
  }
}
