// Plan gate leg `proportion`: a plan stays in proportion to the spec it implements. Plan bytes against
// spec bytes, and the share of the plan inside code fences (a red-green task's failing-test fences
// aside), each have a warn figure (a note) and a fail figure (a finding) unless a
// `- Proportion override: <reason>` line outside a fence says why. A ticket-copy spec (first line
// `Spec source: ticket`) is terse by nature, so only the fence share is measured against it.
// See references/plan-task-format.md; `plan-check.mjs --help` lists the legs.
import { nonTestFenceShare, lineFences } from "../../scripts/task-files.mjs";

export const PROPORTION = Object.freeze({ warnRatio: 5, failRatio: 8, warnFenceShare: 0.2, failFenceShare: 0.3 });

export const TICKET_SPEC_PREFIX = "Spec source: ticket";
export function isTicketSpec(specText) {
  return String(specText).split("\n", 1)[0].startsWith(TICKET_SPEC_PREFIX);
}

const OVERRIDE_RE = /^\s*-\s*Proportion override:\s*(.*)$/;
const REMEDY = 'cut code bodies to the contract, or record "- Proportion override: <reason>"';

// The first override line outside every fenced block, or null.
function overrideOf(planText) {
  const fences = lineFences(planText);
  for (const [i, line] of planText.split("\n").entries()) {
    const m = !fences[i] && line.match(OVERRIDE_RE);
    if (m) return { reason: m[1].trim() };
  }
  return null;
}

export function proportionLeg(planText, { specText = null } = {}) {
  if (!specText) return { findings: [], notes: ["no spec — proportion not measured"] };
  const share = nonTestFenceShare(planText);
  const pct = Math.round(share * 100);
  const findings = [];
  const notes = [];
  const measure = (value, { warn, fail }, failText, warnText) => {
    if (value > fail) findings.push(`${failText} — ${REMEDY}`);
    else if (value > warn) notes.push(warnText);
  };
  if (isTicketSpec(specText)) notes.push("spec is a ticket copy — plan/spec ratio not measured");
  else {
    const ratio = Math.round((Buffer.byteLength(planText) / Buffer.byteLength(specText)) * 10) / 10;
    measure(ratio, { warn: PROPORTION.warnRatio, fail: PROPORTION.failRatio },
      `plan/spec ${ratio.toFixed(1)}× exceeds the ${PROPORTION.failRatio}× limit`,
      `plan/spec ${ratio.toFixed(1)}× is above the ${PROPORTION.warnRatio}× target`);
  }
  measure(share, { warn: PROPORTION.warnFenceShare, fail: PROPORTION.failFenceShare },
    `non-test code-fence share ${pct}% exceeds the ${Math.round(PROPORTION.failFenceShare * 100)}% limit`,
    `non-test code-fence share ${pct}% is above the ${Math.round(PROPORTION.warnFenceShare * 100)}% target`);
  const override = findings.length ? overrideOf(planText) : null;
  if (override === null) return { findings, notes };
  if (override.reason === "")
    return { findings: ['malformed Proportion override (needs "<reason>")', ...findings], notes };
  return { findings: [], notes: [...notes, ...findings.map((f) => `${f.split(" — ")[0]} (overridden: ${override.reason})`)] };
}
