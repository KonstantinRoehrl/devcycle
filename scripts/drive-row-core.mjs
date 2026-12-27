// The one reader of a `key=value` field of the state file's `drive:` row, with no import:
// scripts/drive-row.mjs re-exports it beside the writers, and scripts/model-policy.mjs, which that
// module imports, reads the row through it here without importing its importer. It also owns how far a
// row lets a driver run, and how a stage after the waves is named.
export const fieldRe = (key) => new RegExp(`(?<!\\S)${key}=(\\S*)`);

export const rowField = (row, key) => fieldRe(key).exec(row ?? "")?.[1] || null;

// A Map, so that a `through=` value such as `constructor` names nothing.
const STAGES_THROUGH = new Map([["finish", ["execution", "branch-review", "finish"]]]);
// The `checklist:` form playbooks/reviewing-the-branch.md § Handoff writes when on-device is skipped.
const NOTHING_RENDERS = /^none — on-device not applicable\b/;

export const stagesOf = (row) =>
  /^auto(?!\S)/.test(row ?? "") ? [...(STAGES_THROUGH.get(rowField(row, "through")) ?? ["execution"])] : [];

export const drivesStage = (row, stage, checklist) =>
  stagesOf(row).includes(stage) && (stage !== "finish" || NOTHING_RENDERS.test(checklist ?? ""));

export function stageText(stage, reviewRound) {
  if (stage === "branch-review") return reviewRound > 0 ? `branch review · round ${reviewRound}` : "branch review";
  return stage === "finish" ? "finish" : null;
}
