#!/usr/bin/env node
// Owns the fields of the state file's `drive:` row: reading any one (through drive-row-core.mjs,
// re-exported here), and writing `model=`, `effort=`, `advisor=` (which may carry a cap) and `escalate=`.
// references/drive.md owns when the row is written.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { advisorUseOfRun } from "./advisor-use.mjs";
import { atomicWrite } from "./atomic-write.mjs";
import { EFFORT_CHOICES } from "./claude-settings.mjs";
import { parseFlags, requireValue } from "./cli-flags.mjs";
import { fieldRe, rowField } from "./drive-row-core.mjs";
import { withStateRow } from "./handoff-mark.mjs";
import { isMain } from "./is-main.mjs";
import { field } from "./md-field.mjs";
import { ADVISOR_ALIASES, advisorToken, ceilingFamily, escalateToken, parseEscalateToken } from "./model-policy.mjs";
import { runRows } from "./run-record.mjs";
import { parseDispatchMap } from "./task-files.mjs";

export { rowField };

// The row as it decides how the waves run. `via=one-wave` records a property of the plan it was
// written for, not a choice by the user or a knob, so on a plan with more waves it reads as no row.
export const decidingRow = (row, planText) =>
  rowField(row, "via") === "one-wave" && (parseDispatchMap(planText ?? "")?.size ?? 0) > 1 ? "" : row;

const setField = (row, key, value) =>
  fieldRe(key).test(row) ? row.replace(fieldRe(key), () => `${key}=${value}`) : `${row} ${key}=${value}`;
const withoutField = (row, key) => row.replace(new RegExp(`\\s+${key}=\\S*`, "g"), "");

// An advisor or escalation answer holds only under the ceiling it was given for, so a new one drops both.
export function rewriteCeiling(row, { model, effort }) {
  const named = setField(withoutField(withoutField(row, "escalate"), "advisor"), "model", model);
  return fieldRe("effort").test(named) ? setField(named, "effort", effort) : named.replace(fieldRe("model"), (found) => `${found} effort=${effort}`);
}

// `token` is the whole field, as advisorToken and escalateToken write it.
export const setAdvisor = (row, token) => setField(row, "advisor", token.slice("advisor=".length));

export const setEscalate = (row, token) => setField(row, "escalate", token.slice("escalate=".length));

const FLAGS = { "--state": "value", "--ceiling": "value", "--effort": "value", "--advisor": "value", "--advisor-cap": "value", "--escalate": "value" };
const EDITS = ["--ceiling", "--advisor", "--escalate"];

function editedRow(row, flags, used) {
  const cap = requireValue(flags, "--advisor-cap", "a number");
  if ("--advisor-cap" in flags && !("--advisor" in flags)) throw new Error("--advisor-cap goes with --advisor <alias>");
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
  if (name === "--advisor") {
    const choices = [...ADVISOR_ALIASES, "none"];
    if (!choices.includes(value)) throw new Error(`--advisor takes one of ${choices.join(", ")}`);
    const ceiling = rowField(row, "model");
    if (cap === undefined) return setAdvisor(row, advisorToken({ alias: value, ceiling }));
    if (value === "none") throw new Error("--advisor-cap takes an advisor alias, not none");
    if (!/^[1-9]\d*$/.test(cap)) throw new Error(`--advisor-cap takes a positive whole number, got ${JSON.stringify(cap)}`);
    if (!Number.isFinite(used))
      throw new Error("the run's advisor consultations could not be counted: answer --advisor <alias> without a cap, or --advisor none");
    return setAdvisor(row, advisorToken({ alias: value, ceiling, cap: used + Number(cap) }));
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
  const used = "--advisor-cap" in flags ? advisorUseOfRun(runRows(dirname(dirname(resolve(statePath))), field(text, "run"))).used : 0;
  const next = editedRow(row, flags, used);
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
