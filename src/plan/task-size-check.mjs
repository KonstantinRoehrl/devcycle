// The task-size bound and the plan-check leg that enforces it: each task states an estimate of its
// changed lines, and one above the bound says why it stays whole. The bound was measured in
// docs/decisions/README.md (#669); playbooks/planning-waves.md § Plan mechanics owns the rule in prose.
import { ESTIMATE_LABEL, taskBlocks, taskEstimate } from "../../scripts/task-files.mjs";

export const TASK_LINE_BOUND = 500;

export function taskSizeLeg(planText) {
  const findings = [];
  const notes = [];
  for (const { num, text } of taskBlocks(planText, { stopAtPlanSection: true })) {
    const estimate = taskEstimate(text);
    if (estimate === null) {
      findings.push(`Task ${num}: no ${ESTIMATE_LABEL} line — add one with the lines the task changes, added plus deleted`);
    } else if (estimate.lines === null) {
      findings.push(`Task ${num}: malformed ${ESTIMATE_LABEL} value "${estimate.value}" — write a whole number from 1 up, then optionally " — <reason>"`);
    } else if (estimate.lines <= TASK_LINE_BOUND) {
      continue;
    } else if (estimate.reason === null) {
      findings.push(`Task ${num}: ${estimate.lines} estimated lines is above the ${TASK_LINE_BOUND}-line bound — split it where a reviewer could reject one part and accept the other, or add the reason: ${ESTIMATE_LABEL} ${estimate.lines} — <reason>`);
    } else {
      notes.push(`Task ${num}: ${estimate.lines} estimated lines, above ${TASK_LINE_BOUND}: ${estimate.reason}`);
    }
  }
  return { findings, notes };
}
