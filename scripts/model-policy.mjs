#!/usr/bin/env node
// Owns which model each devcycle role runs on: the roles, their default tiers, the ladder a failing
// implementer climbs, the qualified rules, and the audit string every resolution records.
// references/model-policy.json holds the data; this file resolves it. scripts/task-ledger.mjs owns the
// count of verified failures the ladder climbs on. scripts/model-pool.mjs keeps the knob arithmetic
// (pin, pool, class step, ceiling) and is called here for a set `*Model` knob;
// references/model-routing.md states the policy in prose for the reader. It also owns the `escalate=` token a driven run's drive row
// can carry (what the user approved above the session's model, bound to the ceiling family it was
// answered under), the `advisor=` token bound the same way, and the capped note a refused escalation
// records.
//
// `model: null` is the session tier's interactive form: dispatch with no override and inherit the
// orchestrator. A driven run names the ceiling instead, because there the implicit inherit is not
// reliable. `dispatch` is the family alias the Agent tool's `model` argument accepts; `model` is the
// full id the ledger and `claude -p --model` take.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { EFFORT_LEVELS, perDispatchEffort, resolveEffort } from "./claude-settings.mjs";
import { parseFlags, requireCount, requireValue } from "./cli-flags.mjs";
import { rowField } from "./drive-row-core.mjs";
import { isMain } from "./is-main.mjs";
import { sectionText } from "./md-sections.mjs";
import { loadTable, parsePool, rank, resolveModel } from "./model-pool.mjs";
import { sha256Hex } from "./plan-assemble.mjs";
import { installedVersion } from "./platform-sources.mjs";
import { PRICING, compareSegments, parseModelId } from "./pricing.mjs";

export const POLICY_PATH = fileURLToPath(new URL("../references/model-policy.json", import.meta.url));

export const ROLES = Object.freeze([
  "starter", "driver", "coordinator", "implementer", "task-reviewer", "branch-review", "walkthrough",
  "planning-session", "research", "spike", "checker", "drafter", "repair",
]);

// The aliases devcycle dispatches; what the Agent tool accepts is row `agent-model-aliases` of
// references/platform-sources.md § Facts.
export const DISPATCH_ALIASES = ["sonnet", "opus", "haiku", "fable"];

export function loadPolicy(path = POLICY_PATH) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function dispatchAlias(id) {
  if (typeof id !== "string") return null;
  const lower = id.toLowerCase();
  return DISPATCH_ALIASES.find((alias) => lower.includes(alias)) ?? null;
}

export function familyOf(id, table = loadTable()) {
  return table.find((entry) => new RegExp(entry.match, "i").test(id))?.family ?? null;
}

// The form an approval is bound to: every id the table cannot rank shares one name.
export function ceilingFamily(id, table = loadTable()) {
  return familyOf(id, table) ?? "unranked";
}

const familiesAbove = (ceilingRank, table) =>
  table.filter((entry) => entry.rank > ceilingRank).sort((a, b) => a.rank - b.rank).map((entry) => entry.family);

export function newestPricedId(family, { pricing = PRICING } = {}) {
  let best = null;
  for (const id of Object.keys(pricing.models)) {
    const parsed = parseModelId(id);
    if (parsed?.family !== family) continue;
    if (!best || compareSegments(parsed.version, best.version) > 0) best = { id, version: parsed.version };
  }
  return best?.id ?? null;
}

export function fastTierId(ceiling, { table = loadTable(), pricing = PRICING } = {}) {
  const ceilingRank = rank(ceiling, table);
  if (ceilingRank === null) return null;
  const { fastFamily } = loadPolicy();
  if (ceilingRank < rank(fastFamily, table)) return ceiling;
  return newestPricedId(fastFamily, { pricing });
}

export const ESCALATE_HASH_LENGTH = 12;
export const CAPPED_OUTCOME_RE = /, capped: (\S+) not approved\)$/;
const ESCALATE_VALUE_RE = /^(?:none|([a-z]+):(\d+(?:,\d+)*))@([0-9a-f]+)~([a-z]+)$/;

export const escalationPlanHash = (planText) => sha256Hex(planText).slice(0, ESCALATE_HASH_LENGTH);

export function parseEscalateToken(driveRow) {
  const match = ESCALATE_VALUE_RE.exec(rowField(driveRow, "escalate") ?? "");
  if (!match) return null;
  const [, family, tasks, planHash, boundTo] = match;
  return { family: family ?? null, tasks: tasks ? tasks.split(",") : [], planHash, ceilingFamily: boundTo };
}

export function escalateToken({ family, tasks, planHash, ceiling }) {
  const answer = family === null ? "none" : `${family}:${tasks.join(",")}`;
  return `escalate=${answer}@${planHash}~${ceilingFamily(ceiling)}`;
}

export const advisorCapReachedWhy = (cap) => `cap of ${cap} consultations reached`;

// `<alias>` or `<alias>:<n>`; <n> is the run total at which the advisor stops being passed.
const ADVISOR_CAP_RE = /^[1-9]\d*$/;

export function advisorToken({ alias, ceiling, cap = null }) {
  return `advisor=${alias}${cap === null ? "" : `:${cap}`}~${ceilingFamily(ceiling)}`;
}

function advisorAnswer(driveRow) {
  const value = rowField(driveRow, "advisor");
  if (value === null) return null;
  const [answer, boundTo] = value.split("~");
  const colon = answer.indexOf(":");
  const alias = colon === -1 ? answer : answer.slice(0, colon);
  const raw = colon === -1 ? null : answer.slice(colon + 1);
  const malformedCap = raw !== null && !ADVISOR_CAP_RE.test(raw) ? raw : null;
  const cap = raw === null || malformedCap !== null ? null : Number(raw);
  return { alias, cap, malformedCap, bound: boundTo === ceilingFamily(rowField(driveRow, "model")) };
}

// The row's answer, or null when none was given under the ceiling family its `model=` now names.
export function parseAdvisor(driveRow) {
  const answer = advisorAnswer(driveRow);
  return answer?.bound ? answer.alias : null;
}

// The families row `advisor-pairing` of references/platform-sources.md § Facts names by alias.
export const ADVISOR_ALIASES = ["sonnet", "opus", "fable"];

// An advisor ranks at or above the model it advises (row `advisor-pairing`). A ceiling in the fast
// tier's own family is paired one family up: its own would add no stronger judgment.
export function advisorFamily(ceiling, { table = loadTable(), pricing = PRICING } = {}) {
  const fast = fastTierId(ceiling, { table, pricing });
  if (fast === null) return null;
  const own = familyOf(ceiling, table);
  if (own !== familyOf(fast, table)) return ADVISOR_ALIASES.includes(own) ? own : null;
  return familiesAbove(rank(ceiling, table), table)
    .find((family) => ADVISOR_ALIASES.includes(family) && newestPricedId(family, { pricing })) ?? null;
}

// Row `advisor-availability` of references/platform-sources.md § Facts: providers without the advisor.
// One devcycle cannot tell is Anthropic-managed counts as unavailable.
const ADVISORLESS_PROVIDERS = ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"];
// Row `advisor-availability`: each turns off the feature-flag fetching the advisor needs.
const FEATURE_FLAG_SWITCHES = [
  "CLAUDE_CODE_DISABLE_FEATURE_FLAGS", "DISABLE_TELEMETRY", "DO_NOT_TRACK", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
];
// A gateway behind any other ANTHROPIC_BASE_URL may serve any provider.
const ANTHROPIC_API_URL = "https://api.anthropic.com/";
const customBaseUrl = (url) => Boolean(url) && URL.parse(url)?.href !== ANTHROPIC_API_URL;

export function advisorUnavailable(env = process.env) {
  if (env.CLAUDE_CODE_DISABLE_ADVISOR_TOOL) return "CLAUDE_CODE_DISABLE_ADVISOR_TOOL is set";
  const provider = ADVISORLESS_PROVIDERS.find((name) => env[name]);
  if (provider) return `provider ${provider}`;
  if (customBaseUrl(env.ANTHROPIC_BASE_URL)) return "custom ANTHROPIC_BASE_URL";
  const off = FEATURE_FLAG_SWITCHES.find((name) => env[name]);
  return off ? `feature flags off (${off})` : null;
}

// What a driven run's sessions get of the row's `advisor=` answer: the alias the driver passes as
// `--advisor`, or why a named one is withheld. A capped answer is passed only below its cap, `used`
// being the run's consultations so far. The driver and each dispatch row both ask here, in
// environments that agree on every variable read.
export function runAdvisor(driveRow, env = process.env, { used = 0 } = {}) {
  const answer = advisorAnswer(driveRow);
  if (answer === null || answer.alias === "none") return { advisor: null, withheld: null, cap: null, capReached: false };
  const { alias, cap, malformedCap, bound } = answer;
  const withheld = (why, capReached = false) => ({ advisor: null, withheld: { alias, why }, cap, capReached });
  if (malformedCap !== null) return withheld(`cap "${malformedCap}" is not a positive whole number`);
  if (!ADVISOR_ALIASES.includes(alias)) return withheld(`not one of ${ADVISOR_ALIASES.join(", ")}`);
  if (!bound) return withheld("not approved under this ceiling");
  const unavailable = advisorUnavailable(env);
  if (unavailable) return withheld(unavailable);
  if (cap !== null && used >= cap) return withheld(advisorCapReachedWhy(cap), true);
  return { advisor: alias, withheld: null, cap, capReached: false };
}

// The one family a user can be asked to approve: the next ranked one above the session's that can be
// dispatched and priced. A knob whose last entry already ranks higher names the family instead.
export function escalationTarget({ ceiling, knob, table = loadTable(), pricing = PRICING }) {
  const ceilingRank = rank(ceiling, table);
  if (ceilingRank === null) return null;
  const pool = parsePool(knob);
  const top = pool.entries.at(-1);
  if (pool.kind !== "unset" && rank(top, table) > ceilingRank && dispatchAlias(top)) {
    const family = familyOf(top, table);
    return { family, id: newestPricedId(family, { pricing }) ?? top };
  }
  for (const family of familiesAbove(ceilingRank, table)) {
    const id = newestPricedId(family, { pricing });
    if (dispatchAlias(family) && id) return { family, id };
  }
  return null;
}

// An outcome's notes all live inside its trailing parenthesis.
const noted = (outcome, note) => outcome.replace(/\)$/, `, ${note})`);

export function cappedOutcome(outcome, family) {
  return noted(outcome, `capped: ${family} not approved`);
}

export function describeEscalation({ driveRow, planHash }) {
  const token = parseEscalateToken(driveRow);
  if (!token || token.planHash !== planHash || token.ceilingFamily !== ceilingFamily(rowField(driveRow, "model"))) return "";
  return token.family === null ? ", no escalation approved" : `, ${token.family} approved for tasks ${token.tasks.join(", ")}`;
}

export function ceilingFrom({ driveRow = "", callerDriven = false, orchestrator, transcriptModel, task, planHash, table = loadTable() } = {}) {
  // Outside a driven run an `auto` row is a leftover, so it sets no ceiling.
  const driven = callerDriven && /^auto\s/.test(driveRow) ? rowField(driveRow, "model") : null;
  if (driven) return { ceiling: driven, driven: true, escalation: approvedEscalation({ driveRow, task, planHash, ceiling: driven, table }) };
  if (orchestrator) return { ceiling: orchestrator, driven: false, escalation: null };
  let fromTranscript;
  try {
    fromTranscript = transcriptModel?.();
  } catch {
    fromTranscript = undefined;
  }
  return { ceiling: fromTranscript || "unknown", driven: false, escalation: null };
}

// A token grants an escalation only under the ceiling family it was answered under, and only above
// it; a session the table cannot rank has no family to be above, and keeps the grant.
function approvedEscalation({ driveRow, task, planHash, ceiling, table }) {
  const token = parseEscalateToken(driveRow);
  if (!token || token.planHash !== planHash || token.family === null || !token.tasks.includes(String(task))) return null;
  if (token.ceilingFamily !== ceilingFamily(ceiling, table)) return null;
  const ceilingRank = rank(ceiling, table);
  if (ceilingRank !== null && !(rank(token.family, table) > ceilingRank)) return null;
  const id = newestPricedId(token.family);
  return id ? { family: token.family, id } : null;
}

export const EFFORT_CAP = "xhigh";
const TOP_RUNG = 3;

export function ladderRung(failures) {
  return Math.min(1 + Math.max(0, Math.trunc(failures || 0)), TOP_RUNG);
}

export function stepEffort(base, steps) {
  const from = EFFORT_LEVELS.indexOf(base);
  if (from === -1) return { effort: null, stepped: 0 };
  const cap = EFFORT_LEVELS.indexOf(EFFORT_CAP);
  if (from >= cap) return { effort: base, stepped: 0 };
  const to = Math.min(from + steps, cap);
  return { effort: EFFORT_LEVELS[to], stepped: to - from };
}

const COMPARE = {
  ">": (a, b) => a > b, ">=": (a, b) => a >= b, "<": (a, b) => a < b, "<=": (a, b) => a <= b,
  "==": (a, b) => a === b, "!=": (a, b) => a !== b,
};

export function qualifiedRules(taskFacts, policy = loadPolicy()) {
  const holds = ({ fact, op, value }) => taskFacts[fact] != null && COMPARE[op](taskFacts[fact], value);
  return policy.qualifiedRules.filter((rule) => rule.when.every(holds)).map(({ id, kind, reason }) => ({ id, kind, reason }));
}

export function listedTasks(tasks, policy = loadPolicy()) {
  return tasks.flatMap(({ task, facts }) => {
    const reasons = qualifiedRules(facts, policy).filter((rule) => rule.kind === "list").map((rule) => rule.reason);
    return reasons.length ? [{ task, reasons }] : [];
  });
}

const ranWord = (outcome) => /^model (\S+)/.exec(outcome)?.[1] ?? "";

// The class step a round's review takes: 1 when the round ran above the fast tier. The model that ran
// decides, never the pool position or rung that chose it.
export function classStepOf(outcome, { policy = loadPolicy(), table = loadTable() } = {}) {
  const ran = ranWord(outcome);
  if (/^(session|escalated)\b/.test(ran)) return 1;
  if (ran.startsWith("fast:")) return 0;
  return rank(ran, table) > rank(policy.fastFamily, table) ? 1 : 0;
}

// The model a round ran on. An interactive session tier names none, and a driven one names the
// ceiling, which lifts nothing: both read null.
export function ranModelOf(outcome) {
  const ran = ranWord(outcome).replace(/^(fast|escalated):/, "");
  return !ran || /^session\b/.test(ran) ? null : ran;
}

// What an approval lifts a reviewer to: the model its round ran on where that is above the session,
// and never above the approval.
function reviewLift(approval, ran, ceiling, table) {
  const ranRank = rank(ran ?? "", table);
  if (!approval || ranRank === null || ranRank <= (rank(ceiling, table) ?? 0)) return null;
  return ranRank > rank(approval.family, table) ? approval : { id: ran };
}

// A drafter's facts travel on its dispatch description, which is where hooks/dispatch-sensor.mjs
// reads them back onto the agent-cost row.
const DRAFTER_TAG_RE = /\[codePinned=(true|false) newAbstraction=(true|false) maxFiles=(\d+) crossPackage=(true|false)\]/;

export function drafterFactsTag({ codePinned, newAbstraction, maxFiles = 0, crossPackage } = {}) {
  return `[codePinned=${Boolean(codePinned)} newAbstraction=${Boolean(newAbstraction)} maxFiles=${maxFiles} crossPackage=${Boolean(crossPackage)}]`;
}

export function parseDrafterFactsTag(description) {
  const match = typeof description === "string" ? DRAFTER_TAG_RE.exec(description) : null;
  if (!match) return null;
  const [, codePinned, newAbstraction, maxFiles, crossPackage] = match;
  return { codePinned: codePinned === "true", newAbstraction: newAbstraction === "true", maxFiles: Number(maxFiles), crossPackage: crossPackage === "true" };
}

// What the ladder climbs on for an implementer's next attempt: its verified failures, and the effort a
// retry can raise. Only a retry uses the effort, so no first attempt pays for a `claude --version`.
export function attemptFacts({ failures, ceiling, env = process.env, cwd = process.cwd() }) {
  const retried = failures > 0;
  return {
    failures,
    baseEffort: retried ? resolveEffort({ env, cwd, model: ceiling }).effort : null,
    effortReachable: retried && perDispatchEffort({ env, version: installedVersion().version }).reachable,
  };
}

function rungTwoSkip({ baseEffort, effortReachable }) {
  if (!effortReachable) return "effort not reachable";
  const { effort, stepped } = stepEffort(baseEffort, 1);
  if (effort === null) return "effort unknown";
  return stepped ? null : "effort at cap";
}

// With a stronger class to climb to: rung 2 raises effort, rung 3 changes class at the base effort.
function classLadder(rung, facts) {
  const skipped = rung === 2 ? rungTwoSkip(facts) : null;
  if (rung === TOP_RUNG || skipped) return { rung: TOP_RUNG, classStep: 1, effort: null, skipped };
  return { rung, classStep: 0, effort: rung === 2 ? stepEffort(facts.baseEffort, 1).effort : null, skipped };
}

// With no stronger class (a pin, a pool the ceiling holds on one model, or a fast tier that is the
// session tier): every climb is effort.
function effortLadder(rung, { baseEffort, effortReachable }) {
  if (rung === 1) return { rung, effort: null, note: `rung ${rung}` };
  const { effort, stepped } = effortReachable ? stepEffort(baseEffort, rung - 1) : { stepped: 0 };
  return stepped
    ? { rung, effort, note: `rung ${rung}, effort ${effort}` }
    : { rung: TOP_RUNG, effort: null, note: `rung ${TOP_RUNG}, no stronger tier or effort` };
}

export function resolveRole(role, { ceiling, driven = false, knob, facts = {}, escalation = null, policy = loadPolicy(), table = loadTable() }) {
  if (!ROLES.includes(role)) throw new Error(`unknown role "${role}" — one of ${ROLES.join(", ")}`);
  const entry = policy.roles[role];
  const fast = fastTierId(ceiling, { table });
  const sameTier = fast !== null && dispatchAlias(fast) === dispatchAlias(ceiling);
  // "unknown" is the ceiling's absence, never a model id to hand to a dispatch.
  const named = ceiling === "unknown" ? null : ceiling;

  const result = (model, tier, outcome, { effort = null, rung = null } = {}) => ({
    role, model, dispatch: dispatchAlias(model), effort: effort ?? entry.effort, tier, outcome, rung,
  });

  // The session tier: no override interactive; the ceiling by name when driven. A `(ceiling: …)`
  // outcome is model-pool's own wording for an unranked ceiling and stays verbatim.
  const sessionTier = (outcome, extra, tier = "session") => {
    if (!driven) return result(null, tier, outcome, extra);
    const recorded = outcome.startsWith("model session (ceiling:") ? outcome : outcome.replace(/^model session/, `model session:${ceiling}`);
    return result(ceiling, tier, recorded, extra);
  };
  const unranked = (extra) => sessionTier(`model session (ceiling: ${ceiling} unranked)`, extra);
  const fromKnob = (pooled, outcome, extra) => result(pooled.model ?? (driven ? ceiling : null), "knob", outcome, extra);

  // A planning role always names its model, so there is no no-override form to fall back to.
  const planningTier = (label, fastOutcome) => fast !== null
    ? result(fast, "fast", `model fast:${fast} (${label}: ${fastOutcome})`)
    : result(named, "session", `model ${ceiling} (${label}: session tier, no fast tier under ${ceiling})`);
  const sessionNamed = (label, why) => result(named, "session", `model ${ceiling} (${label}: ${why})`);

  const setKnob = Boolean(entry.knob) && parsePool(knob).kind !== "unset";
  const liftFor = (rules) => (escalation && rules.some((rule) => rule.kind === "list") ? escalation : null);
  const approved = ({ id }, extra) => result(id, "escalated", `model escalated:${id} (approved escalation)`, extra);

  const implementer = () => {
    const { failures = 0, baseEffort = null, effortReachable = false, task = {} } = facts;
    const effortFacts = { baseEffort, effortReachable };
    const rules = qualifiedRules(task, policy);
    const startRule = rules.find((rule) => rule.kind === "start");
    const rung = startRule ? TOP_RUNG : ladderRung(failures);
    const lifted = liftFor(rules);

    if (setKnob) {
      const at = (classStep) => resolveModel({ value: knob, classStep, orchestratorId: lifted?.id ?? ceiling, table });
      // A pin's two class steps always resolve alike, as do a pool's once the ceiling holds both on one model.
      const climb = at(0).model === at(1).model ? effortLadder(rung, effortFacts) : classLadder(rung, effortFacts);
      // Rung 3 still asks for the next entry when it climbs by effort, so the outcome logs its clamp.
      const pooled = at(climb.classStep ?? Number(climb.rung === TOP_RUNG));
      if (pooled.model === null) return fromKnob(pooled, pooled.outcome, { rung: climb.rung });
      const note = climb.note ?? `rung ${climb.rung}${climb.effort ? `, effort ${climb.effort}` : ""}`;
      return fromKnob(pooled, noted(pooled.outcome, note), { effort: climb.effort, rung: climb.rung });
    }
    if (fast === null) return unranked({ rung });
    if (lifted) return approved(lifted, { rung });
    if (sameTier) {
      const climb = effortLadder(rung, effortFacts);
      return result(fast, "fast", `model fast:${fast} (${climb.note})`, climb);
    }
    const climb = classLadder(rung, effortFacts);
    if (climb.classStep === 0) {
      const note = climb.effort ? `, effort ${climb.effort}` : "";
      return result(fast, "fast", `model fast:${fast} (rung ${climb.rung}${note})`, climb);
    }
    const why = startRule ? `, start rule ${startRule.id}` : climb.skipped ? `, rung 2 skipped: ${climb.skipped}` : "";
    return sessionTier(`model session (rung ${climb.rung}${why})`, { rung: climb.rung });
  };

  const taskReviewer = () => {
    const { classStep = 0, ranModel = null, task = {} } = facts;
    // The lift is also the ceiling a set knob is held to.
    const lifted = reviewLift(liftFor(qualifiedRules(task, policy)), ranModel, ceiling, table);
    if (setKnob) {
      const pooled = resolveModel({ value: knob, classStep, orchestratorId: lifted?.id ?? ceiling, table });
      return fromKnob(pooled, pooled.model === null ? pooled.outcome : noted(pooled.outcome, "review"));
    }
    if (fast === null) return unranked();
    if (lifted) return approved(lifted);
    const outcome = `(review, class step ${classStep})`;
    return classStep > 0 && !sameTier ? sessionTier(`model session ${outcome}`) : result(fast, "fast", `model fast:${fast} ${outcome}`);
  };

  // Branch review and walkthrough judge, so a pool saturates at its top entry.
  const judging = () => {
    if (!setKnob) return sessionTier("model session (auto)");
    const pooled = resolveModel({ value: knob, classStep: Infinity, orchestratorId: ceiling, table });
    return fromKnob(pooled, pooled.outcome);
  };

  switch (role) {
    case "implementer":
      return implementer();
    case "task-reviewer":
      return taskReviewer();
    case "branch-review": case "walkthrough":
      return judging();
    case "driver":
      return { role, model: null, dispatch: null, effort: null, tier: "none", outcome: "model none (driver: model-free)", rung: null };
    case "starter":
      return { role, model: null, dispatch: null, effort: null, tier: "user", outcome: "model user (starter)", rung: null };
    case "coordinator": {
      if (fast === null || rank(ceiling, table) <= rank(fast, table))
        return { ...result(ceiling, "session", `model ${ceiling} (coordinator: ceiling)`), dispatch: null };
      return { ...result(fast, "fast", `model ${fast} (coordinator: fast tier under ${ceiling})`), dispatch: null };
    }
    case "planning-session":
      return sessionNamed("planning-session", "session tier");
    case "research": case "spike": case "checker":
      return planningTier(role, "fast tier");
    case "drafter": {
      const { codePinned, newAbstraction, maxFiles = 0, crossPackage } = facts;
      const reasons = [];
      if (codePinned) reasons.push("code-pinned");
      if (newAbstraction) reasons.push("new-abstraction");
      if (maxFiles > entry.limits.maxFiles) reasons.push(`files=${maxFiles}`);
      if (crossPackage) reasons.push("cross-package");
      const resolved = reasons.length
        ? sessionNamed("drafter", `session tier on ${reasons.join(", ")}`)
        : planningTier("drafter", "fast tier");
      return { ...resolved, factsTag: drafterFactsTag(facts) };
    }
    case "repair":
      return facts.drafterTier === "fast" && fast !== null
        ? result(fast, "fast", `model fast:${fast} (repair: drafter's fast tier)`)
        : sessionNamed("repair", "drafter's session tier");
  }
}

// references/model-routing.md § Roles renders this table from the policy; validate check 32 holds
// the two together, so the role table is written once, in references/model-policy.json.
export const ROLES_TABLE_HEAD = "| Role | Layer | Default | Override |\n| --- | --- | --- | --- |";

export function rolesTableRows(policy = loadPolicy()) {
  return Object.entries(policy.roles).map(
    ([role, { layer, default: fallback, knob }]) => `| \`${role}\` | ${layer} | ${fallback} | ${knob ? `\`${knob}\`` : "none"} |`,
  );
}

export function rolesTableErrors(policy, routingText) {
  const section = sectionText(routingText, "roles");
  if (section === null)
    return ["references/model-routing.md: no ## Roles section to render references/model-policy.json's role table into"];
  const present = section.split("\n").filter((line) => line.startsWith("| `"));
  const roleOf = (row) => /^\| `([^`]+)`/.exec(row)?.[1];
  const errors = [];
  for (const row of rolesTableRows(policy)) {
    if (!present.includes(row))
      errors.push(`references/model-routing.md § Roles: the ${roleOf(row)} row differs from references/model-policy.json — expected: ${row}`);
  }
  for (const row of present) {
    if (!Object.hasOwn(policy.roles, roleOf(row)))
      errors.push(`references/model-routing.md § Roles: a row names ${roleOf(row)}, which references/model-policy.json does not hold`);
  }
  return errors;
}

// Every flag this CLI reads; an unrecognised one is an operator error, as in scripts/model-pool.mjs.
const KNOWN_FLAGS = { "--role": "value", "--ceiling": "value", "--driven": "none", "--knob": "value", "--facts": "value", "--failures": "value" };

function cliResolve(argv) {
  const { flags } = parseFlags(argv, KNOWN_FLAGS);
  const role = requireValue(flags, "--role", "a role id");
  if (role === undefined) throw new Error("--role is required");
  const ceiling = requireValue(flags, "--ceiling", "a model id");
  if (ceiling === undefined) throw new Error("--ceiling is required");
  const rawFacts = requireValue(flags, "--facts", "a JSON object");
  let facts = {};
  if (rawFacts !== undefined) {
    try {
      facts = JSON.parse(rawFacts);
    } catch (e) {
      throw new Error(`--facts is not valid JSON: ${e.message}`);
    }
  }
  const failures = requireCount(flags, "--failures", { min: 0 });
  if (failures !== undefined) {
    if (role !== "implementer") throw new Error("--failures goes with --role implementer, the only role with a ladder");
    facts = { ...facts, ...attemptFacts({ failures, ceiling }) };
  }
  return resolveRole(role, { ceiling, driven: "--driven" in flags, knob: requireValue(flags, "--knob", "a model id or pool"), facts });
}

if (isMain(import.meta.url, process.argv[1])) {
  try {
    console.log(JSON.stringify(cliResolve(process.argv.slice(2))));
  } catch (e) {
    console.error(`model-policy: ${e.message}`);
    process.exit(2);
  }
}
