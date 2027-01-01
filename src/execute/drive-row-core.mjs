// The one reader of a `key=value` field of the state file's `drive:` row, with no import:
// src/execute/drive-row.mjs re-exports it beside the writers, and scripts/model-policy.mjs, which that
// module imports, reads the row through it here without importing its importer.
export const fieldRe = (key) => new RegExp(`(?<!\\S)${key}=(\\S*)`);

export const rowField = (row, key) => fieldRe(key).exec(row ?? "")?.[1] || null;

// A manual row whose waves the current session walks itself; src/plan/chain-plan.mjs writes it.
export const walksInSession = (row) => /^manual\b/.test(row ?? "") && rowField(row, "walk") === "session";
