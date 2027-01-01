#!/usr/bin/env node
// Owns the fields of the state file's `drive:` row: reading any one (through drive-row-core.mjs,
// re-exported here), and writing `model=`, `effort=` and `escalate=`.
// references/drive.md owns when the row is written.
import { readFileSync } from "node:fs";
import { atomicWrite } from "../../scripts/atomic-write.mjs";
import { EFFORT_CHOICES } from "../../scripts/claude-settings.mjs";
import { parseFlags, requireValue } from "../../scripts/cli-flags.mjs";
import { fieldRe, rowField } from "./drive-row-core.mjs";
import { withStateRow } from "../../scripts/handoff-mark.mjs";
import { isMain } from "../../scripts/is-main.mjs";
import { field } from "../core/pure/md-field-core.mjs";
import { ceilingFamily, escalateToken, parseEscalateToken } from "../../scripts/model-policy.mjs";
import { parseDispatchMap } from "./task-files.mjs";

export { rowField };

// The row as it decides how the waves run. `via=one-wave` records a property of the plan it was
// written for, not a choice by the user or a knob, so on a plan with more waves it reads as no row.
export const decidingRow = (row, planText) =>
  rowField(row, "via") === "one-wave" && (parseDispatchMap(planText ?? "")?.size ?? 0) > 1 ? "" : row;

const setField = (row, key, value) =>
  fieldRe(key).test(row) ? row.replace(fieldRe(key), () => `${key}=${value}`) : `${row} ${key}=${value}`;
const withoutField = (row, key) => row.replace(new RegExp(`\\s+${key}=\\S*`, "g"), "");

// An escalation answer holds only under the ceiling it was given for, so a new one drops it.
export function rewriteCeiling(row, { model, effort }) {
  const named = setField(withoutField(row, "escalate"), "model", model);
  return fieldRe("effort").test(named) ? setField(named, "effort", effort) : named.replace(fieldRe("model"), (found) => `${found} effort=${effort}`);
}

// `token` is the whole field, as escalateToken writes it.
export const setEscalate = (row, token) => setField(row, "escalate", token.slice("escalate=".length));

const FLAGS = { "--state": "value", "--ceiling": "value", "--effort": "value", "--escalate": "value" };
const EDITS = ["--ceiling", "--escalate"];

function editedRow(row, flags) {
  const given = EDITS.filter((name) => name in flags);
  if (given.length !== 1) throw new Error(`pass exactly one of ${EDITS.join(", ")}`);
  const [name] = given;
  const value = requireValue(flags, name, "a value");
  const effort = requireValue(flags, "--effort", "a level");
  if ((name === "--ceiling") !== (effort !== undefined)) throw new Error("--ceiling and --effort go together");
  if (name === "--ceiling") {
    if (/\s/.test(value)) throw new Error("--ceiling takes one model id");
    if (!EFFORT_CHOICES.includes(effort)) throw new Error(`--effort takes one of ${EFFORT_CHOICES.join(", ")}`);
    return rewriteCeiling(row, { model: value, effort });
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
