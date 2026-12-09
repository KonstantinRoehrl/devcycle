// .devcycle/drive-progress.json, the drive band's one data file (docs/decisions/README.md, 2026-10-25):
// the driver writes it from scripts/wave-setup.mjs's planProgress before every log line and on a
// heartbeat, the beat adding each in-flight dispatch's health from scripts/dispatch-health.mjs, and
// hooks/devcycle-mod.mjs reads nothing else.
// Schema v 2: the driver session, the driven session and each running dispatch are their own tiers (docs/decisions/README.md).
import { rmSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite } from "./atomic-write.mjs";
import { windowFor } from "./depth-bands.mjs";
import { now } from "./stamp.mjs";
import { ENVIRONMENTAL_MARK, GATE_RED_OPENING, distinctRejections, nextReviewRound, routingAudit } from "./task-ledger.mjs";

export const PROGRESS_REL = ".devcycle/drive-progress.json";
const INTAKE_BOUNCE = "rejected (intake bounce)";

// A task's step on the band, from its wave-setup.mjs position. Every position missing here waits on
// a person: a decision, a block, a retry cap, a sweep.
const STEPS = {
  "not-dispatched": "pending", dispatched: "implementing", "missing-report": "implementing",
  "report-received": "reviewing", "review-round": "reviewing", "missing-findings": "reviewing",
  "dead-implementer": "implementing", "dead-reviewer": "reviewing",
  "reset-implementer": "implementing", "reset-reviewer": "reviewing",
  rejected: "fixing", "intake-bounce": "fixing", accepted: "committing", deferred: "committing", "gate-noted": "committing", committed: "committed",
};

// An implementer dispatched after a rejection or an intake bounce is a fix pass: it writes a fresh
// `dispatched` line, so the rejection is only visible in the task's own ledger lines.
const IMPLEMENTER_POSITIONS = new Set(["dispatched", "missing-report", "dead-implementer", "reset-implementer"]);

// The round of the task's latest review-round line, read as nextReviewRound reads it; 0 before any.
function roundOf(entries) {
  const last = entries.findLastIndex((e) => e.event === "review-round");
  return last < 0 ? 0 : nextReviewRound(entries.slice(0, last + 1));
}

// Rounds spent and reports bounced, which the band warns about. The ladder climbs on a narrower
// count, `verifiedFailures` in scripts/task-ledger.mjs.
const rejectionsOf = (entries) => distinctRejections(entries).length +
  entries.filter((e) => e.outcome.startsWith(INTAKE_BOUNCE)).length;

const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// The green-gate line scripts/task-commit.mjs writes for a red that its parent commit shares.
const ENVIRONMENTAL_RED_FORM = new RegExp(`^${literal(GATE_RED_OPENING)} exit \\d+, ${literal(ENVIRONMENTAL_MARK)}\\)$`);

// The band's routing label for a ledger `outcome=` text. Producers: scripts/task-commit.mjs for an
// environmental red gate; for a routing decision scripts/model-policy.mjs, through
// scripts/task-dispatch.mjs, and scripts/model-pool.mjs for a set knob, whose outcome the policy closes
// with its rung or review note, and a reset re-dispatch puts its reset ahead of it. A driven dispatch names the ceiling after `session:`. Released plugins up to 0.34.0 write the
// prefix twice ("model model fast…"), so every leading "model " is stripped, and any form that is neither
// a routing decision nor that red gate reads as null: the band then draws no routing. Each form carries its documented
// label template, which docs/playbooks/executing-waves/unattended.md lists and a test keeps equal.
// A capped note can close any form, so it is matched first.
export const ROUTING_FORMS = Object.freeze([
  [/^\S+ \(.*, capped: (\S+) not approved\)$/, (m) => `capped ${m[1]}`, "capped <family>"],
  [/^escalated:\S+ \(approved escalation\)$/, () => "approved", "approved"],
  [/^session(?::\S+)? \(rung 3, start rule (\S+)\)$/, (m) => `start ${m[1]}`, "start <rule>"],
  [/^session(?::\S+)? \(rung 3, rung 2 skipped: (.+)\)$/, (m) => `session, ${m[1]}`, "session, <why rung 2 was skipped>"],
  [/^fast(?::\S+)? \((?:rung 1|review, class step \d+)\)$/, () => "fast", "fast"],
  [/^fast(?::\S+)? \(rung \d, effort (\S+)\)$/, (m) => `fast, effort ${m[1]}`, "fast, effort <level>"],
  [/^fast(?::\S+)? \(rung \d, no stronger tier or effort\)$/, () => "fast, at its limit", "fast, at its limit"],
  [/^session(?::\S+)? \((?:auto|rung 3|review, class step \d+)\)$/, () => "session", "session"],
  [/^session \(ceiling: .*\)$/, () => "ceiling", "ceiling"],
  [/^\S+ \(pinned(?:, rung \d(?:, no stronger tier or effort)?|, review)\)$/, () => "pinned", "pinned"],
  [/^\S+ \(pinned(?:, clamped from \S+)?, rung \d, effort (\S+)\)$/, (m) => `pinned, effort ${m[1]}`, "pinned, effort <level>"],
  [/^\S+ \(pinned, clamped from \S+(?:, rung \d(?:, no stronger tier or effort)?|, review)?\)$/, () => "pinned, clamped", "pinned, clamped"],
  [/^\S+ \(pooled: entry (\d+\/\d+)(?:, rung \d(?:, no stronger tier or effort)?|, review)\)$/, (m) => `pool ${m[1]}`, "pool <i>/<len>"],
  [/^\S+ \(pooled: entry (\d+\/\d+)(?:, clamped from \S+)?, rung \d, effort (\S+)\)$/, (m) => `pool ${m[1]}, effort ${m[2]}`, "pool <i>/<len>, effort <level>"],
  [/^\S+ \(pooled: entry (\d+\/\d+), clamped from \S+(?:, rung \d(?:, no stronger tier or effort)?|, review)\)$/, (m) => `pool ${m[1]} + clamped`, "pool <i>/<len> + clamped"],
  [ENVIRONMENTAL_RED_FORM, () => "environmental red", "environmental red"],
]);
export const PRODUCIBLE_ROUTING_LABELS = Object.freeze(ROUTING_FORMS.map(([, , template]) => template));

export function routingLabel(outcome) {
  if (typeof outcome !== "string") return null;
  const decision = routingAudit(outcome).replace(/^(?:model )+/, "");
  for (const [form, label] of ROUTING_FORMS) {
    const m = form.exec(decision);
    if (m) return label(m);
  }
  return null;
}

// The ledger event that records each role's routing decision.
const ROUTING_EVENT = { implementer: "dispatched", reviewer: "review-round" };
const LIVE_DISPATCH = new Set(["running", "quiet"]);
// The role whose dispatch a step is: the beat's health lags the ledger by up to one heartbeat, so a task
// that moved on keeps the last beat's role until the step, not the health, says the dispatch has ended.
// hooks/devcycle-mod.mjs repeats this map, as it may import nothing that imports a node: module.
export const STEP_ROLE = { implementing: "implementer", fixing: "implementer", reviewing: "reviewer" };

// One tier's fields with every empty one dropped, an effort of "default" counted as empty, and the
// model's window added once `tokens` says how deep it is: the one home of the window rule for all tiers.
function tier({ model, effort, tokens, ...rest }) {
  const fields = { ...rest, model, effort: effort === "default" ? null : effort, tokens };
  const known = typeof tokens === "number" && typeof model === "string" ? windowFor(model) : null;
  if (known) {
    fields.window = known.window;
    if (known.windowAssumed) fields.windowAssumed = true;
  }
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value != null));
}

export function buildProgress({ run, plan, health = null, tiers = null }) {
  const { state, session, model, effort, startedAt, waitUntil, waitWhat, stopDetail, outcome } = run;
  const driver = tiers?.driver ? tier(tiers.driver) : tier({ model, effort, watcher: false });
  const driven = tiers?.session
    ? tier({ n: session, startedAt: tiers.session.startedAt, model: tiers.session.model ?? model,
      effort: tiers.session.effort ?? effort, tokens: tiers.session.tokens })
    : null;
  const head = { v: 2, state, startedAt, updatedAt: now(), waitUntil, waitWhat, stopDetail, outcome, driver, session: driven };
  if (!plan) return { ...head, currentWave: null, committed: 0, total: 0, waves: [] };
  const dispatchOf = (live, entries) => {
    const labelOf = (event) => routingLabel(entries.findLast((e) => e.event === event)?.outcome);
    const event = ROUTING_EVENT[live.role];
    // A fix pass answering an environmental red climbed nothing for it, so its label says why.
    const answered = live.role === "implementer" ? labelOf("review-verdict") : null;
    const routing = [event ? labelOf(event) : null, answered].filter(Boolean).join(", ") || null;
    const dispatch = tier({ role: live.role, model: live.model, effort: live.effort, tokens: live.tokens, routing });
    return Object.keys(dispatch).length > 0 ? dispatch : null;
  };
  const taskOf = (task) => {
    const entries = plan.entries.get(task) ?? [];
    const position = plan.positions.get(task)?.position;
    const rejections = rejectionsOf(entries);
    const step = rejections > 0 && IMPLEMENTER_POSITIONS.has(position) ? STEPS.rejected : STEPS[position] ?? "needs-user";
    const live = health?.get(task);
    const dispatch = live && LIVE_DISPATCH.has(live.state) && STEP_ROLE[step] === live.role ? dispatchOf(live, entries) : null;
    return {
      task, step, round: roundOf(entries), rejections,
      ...(live ? { health: { state: live.state, elapsedMs: live.elapsedMs, toolUses: live.toolUses, sinceActivityMs: live.sinceActivityMs } } : {}),
      ...(dispatch ? { dispatch } : {}),
    };
  };
  const { overview } = plan;
  return {
    ...head, currentWave: overview.nextWave, committed: overview.committed, total: overview.tasks,
    waves: overview.perWave.map(({ wave, tasks, committed }) => ({ wave, committed, tasks: tasks.map(taskOf) })),
  };
}

export function writeProgress(root, progress) {
  atomicWrite(join(root, PROGRESS_REL), JSON.stringify(progress) + "\n");
}

export function removeProgress(root) {
  rmSync(join(root, PROGRESS_REL), { force: true });
}
