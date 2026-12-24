import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import {
  ADVISOR_ALIASES, advisorCapReachedWhy, advisorToken, CAPPED_OUTCOME_RE, ESCALATE_HASH_LENGTH, POLICY_PATH, ROLES, ROLES_TABLE_HEAD, advisorFamily, advisorUnavailable, cappedOutcome, ceilingFamily, ceilingFrom,
  describeEscalation, dispatchAlias, escalateToken, escalationPlanHash, escalationTarget, familyOf, fastTierId, listedTasks, loadPolicy, newestPricedId,
  parseAdvisor, parseEscalateToken, resolveRole, runAdvisor, rolesTableErrors, rolesTableRows, classStepOf, drafterFactsTag, parseDrafterFactsTag, ranModelOf,
} from "../../scripts/model-policy.mjs";
import { routingLabel } from "../../scripts/drive-progress.mjs";
import { sha256Hex } from "../../scripts/plan-assemble.mjs";
import { fileURLToPath } from "node:url";
import { HIGH_EFFORT, slowTier } from "./helpers.mjs";

const SCRIPT = fileURLToPath(new URL("../../scripts/model-policy.mjs", import.meta.url));
const OPUS = "claude-opus-5-6";
const SONNET = "claude-sonnet-5-6";
const HAIKU = "claude-haiku-5-5";
const FABLE = "claude-fable-5-2";
const UNRANKED = "claude-nova-1";
const policy = loadPolicy();
const quiet = { files: 3, deps: "none", stepsUnspecified: false, priorRejected: false };
const role = (name, opts) => resolveRole(name, { policy, ...opts });
const shape = (r) => [r.model, r.dispatch, r.tier, r.outcome];

test("the policy file holds every role, moves today's limits verbatim and dispatches by alias", () => {
  assert.ok(existsSync(POLICY_PATH));
  assert.deepEqual(Object.keys(policy.roles).sort(), [...ROLES].sort());
  assert.equal(policy.dispatchForm, "alias");
  assert.equal(policy.fastFamily, "sonnet");
  assert.deepEqual(policy.roles.drafter.limits, { maxFiles: 5 });
  const knobs = Object.fromEntries(ROLES.map((r) => [r, policy.roles[r].knob]));
  assert.deepEqual(Object.entries(knobs).filter(([, k]) => k), [
    ["implementer", "implementerModel"], ["task-reviewer", "taskReviewerModel"],
    ["branch-review", "branchReviewModel"], ["walkthrough", "walkthroughModel"],
  ]);
  for (const r of ROLES) {
    assert.equal(typeof policy.roles[r].layer, "string", r);
    assert.equal(typeof policy.roles[r].default, "string", r);
    assert.doesNotMatch(policy.roles[r].layer + policy.roles[r].default, /\|/, `${r}: a pipe breaks the rendered table`);
    assert.equal(policy.roles[r].effort, ["starter", "driver"].includes(r) ? null : "inherit", r);
  }
});

test("fastTierId: the newest priced Sonnet at or below the ceiling, the ceiling itself below Sonnet, null when unranked", () => {
  assert.equal(fastTierId(OPUS), SONNET);
  assert.equal(fastTierId("claude-sonnet-5"), SONNET);
  assert.equal(fastTierId(HAIKU), HAIKU);
  assert.equal(fastTierId(UNRANKED), null);
  assert.equal(fastTierId("unknown"), null);
});

test("dispatchAlias names the family word the Agent tool accepts", () => {
  assert.equal(dispatchAlias(OPUS), "opus");
  assert.equal(dispatchAlias("us.anthropic.claude-sonnet-5-6-v1:0"), "sonnet");
  assert.equal(dispatchAlias(HAIKU), "haiku");
  assert.equal(dispatchAlias(FABLE), "fable");
  assert.equal(dispatchAlias("claude-mythos-1"), null);
  assert.equal(dispatchAlias("unknown"), null);
  assert.equal(dispatchAlias(null), null);
});

test("ceilingFrom: an auto drive row's model, then --orchestrator, then the transcript, else unknown", slowTier(), () => {
  const row = `auto model=${OPUS} effort=high opted=2026-11-26T00:00:00Z via=answer`;
  assert.deepEqual(ceilingFrom({ driveRow: row, callerDriven: true, orchestrator: SONNET, transcriptModel: () => HAIKU }), { ceiling: OPUS, driven: true, escalation: null });
  assert.deepEqual(ceilingFrom({ driveRow: `manual model=${OPUS}`, callerDriven: true, orchestrator: SONNET, transcriptModel: () => HAIKU }), { ceiling: SONNET, driven: false, escalation: null });
  assert.deepEqual(ceilingFrom({ driveRow: "auto opted=2026-11-26T00:00:00Z via=knob", callerDriven: true, transcriptModel: () => HAIKU }), { ceiling: HAIKU, driven: false, escalation: null });
  assert.deepEqual(ceilingFrom({ transcriptModel: () => { throw new Error("no transcript"); } }), { ceiling: "unknown", driven: false, escalation: null });
  assert.deepEqual(ceilingFrom({ transcriptModel: () => "" }), { ceiling: "unknown", driven: false, escalation: null });
  assert.deepEqual(ceilingFrom(), { ceiling: "unknown", driven: false, escalation: null });
});

test("the Node driver resolves to no model and the starter to the user's own; neither carries an effort", () => {
  assert.deepEqual(role("driver", { ceiling: OPUS }), { role: "driver", model: null, dispatch: null, effort: null, tier: "none", outcome: "model none (driver: model-free)", rung: null });
  assert.deepEqual(role("starter", { ceiling: OPUS }), { role: "starter", model: null, dispatch: null, effort: null, tier: "user", outcome: "model user (starter)", rung: null });
});

test("the coordinator runs the fast tier under an Opus-class ceiling and the ceiling itself at or below it", () => {
  assert.deepEqual(role("coordinator", { ceiling: OPUS, driven: true }),
    { role: "coordinator", model: SONNET, dispatch: null, effort: "inherit", tier: "fast", outcome: `model ${SONNET} (coordinator: fast tier under ${OPUS})`, rung: null });
  for (const ceiling of [SONNET, "claude-sonnet-5", HAIKU])
    assert.deepEqual(role("coordinator", { ceiling, driven: true }),
      { role: "coordinator", model: ceiling, dispatch: null, effort: "inherit", tier: "session", outcome: `model ${ceiling} (coordinator: ceiling)`, rung: null }, ceiling);
  assert.deepEqual(role("coordinator", { ceiling: FABLE, driven: true }),
    { role: "coordinator", model: SONNET, dispatch: null, effort: "inherit", tier: "fast", outcome: `model ${SONNET} (coordinator: fast tier under ${FABLE})`, rung: null });
});

test("an unrankable ceiling has no fast tier: a dispatch falls to the session tier as model-routing.md says", () => {
  assert.deepEqual(shape(role("implementer", { ceiling: UNRANKED, facts: quiet })), [null, null, "session", `model session (ceiling: ${UNRANKED} unranked)`]);
  assert.deepEqual(shape(role("implementer", { ceiling: UNRANKED, driven: true, facts: quiet })), [UNRANKED, null, "session", `model session (ceiling: ${UNRANKED} unranked)`]);
  assert.deepEqual(shape(role("implementer", { ceiling: FABLE, driven: true, facts: quiet })), [SONNET, "sonnet", "fast", `model fast:${SONNET} (rung 1)`]);
  assert.deepEqual(shape(role("task-reviewer", { ceiling: "unknown", facts: { stat: { lines: 1, files: 1 } } })),
    [null, null, "session", "model session (ceiling: unknown unranked)"]);
});

test("a set knob resolves through model-pool under the ceiling, its outcome verbatim", () => {
  assert.deepEqual(role("implementer", { ceiling: OPUS, knob: SONNET, facts: quiet }),
    { role: "implementer", model: SONNET, dispatch: "sonnet", effort: "inherit", tier: "knob", outcome: `model ${SONNET} (pinned, rung 1)`, rung: 1 });
  assert.equal(role("implementer", { ceiling: SONNET, knob: OPUS, facts: quiet }).outcome, `model ${SONNET} (pinned, clamped from ${OPUS}, rung 1)`);
  assert.equal(role("task-reviewer", { ceiling: OPUS, knob: `${HAIKU},${SONNET}`, facts: { stat: { lines: 401, files: 1 } } }).outcome, `model ${HAIKU} (pooled: entry 1/2, review)`);
  assert.equal(role("branch-review", { ceiling: OPUS, knob: `${HAIKU},${SONNET},${OPUS}` }).outcome, `model ${OPUS} (pooled: entry 3/3)`);
  assert.deepEqual(shape(role("walkthrough", { ceiling: UNRANKED, knob: SONNET })), [null, null, "knob", `model session (ceiling: ${UNRANKED} unranked)`]);
  assert.deepEqual(shape(role("walkthrough", { ceiling: UNRANKED, driven: true, knob: SONNET })), [UNRANKED, null, "knob", `model session (ceiling: ${UNRANKED} unranked)`]);
  assert.equal(role("walkthrough", { ceiling: FABLE, knob: SONNET }).outcome, `model ${SONNET} (pinned)`);
  assert.equal(role("implementer", { ceiling: OPUS, knob: "auto", facts: quiet }).tier, "fast");
  assert.equal(role("implementer", { ceiling: OPUS, knob: "${user_config.implementerModel}", facts: quiet }).tier, "fast");
});

test("branch review and walkthrough take the session tier, named when driven", () => {
  assert.deepEqual(role("branch-review", { ceiling: OPUS }),
    { role: "branch-review", model: null, dispatch: null, effort: "inherit", tier: "session", outcome: "model session (auto)", rung: null });
  assert.deepEqual(shape(role("walkthrough", { ceiling: OPUS, driven: true })), [OPUS, "opus", "session", `model session:${OPUS} (auto)`]);
});

test("planning roles always name their model: research, spike and checker fast; the planning session the ceiling", () => {
  for (const name of ["research", "spike", "checker"])
    assert.deepEqual(role(name, { ceiling: OPUS }),
      { role: name, model: SONNET, dispatch: "sonnet", effort: "inherit", tier: "fast", outcome: `model fast:${SONNET} (${name}: fast tier)`, rung: null });
  assert.deepEqual(shape(role("planning-session", { ceiling: OPUS })), [OPUS, "opus", "session", `model ${OPUS} (planning-session: session tier)`]);
  assert.deepEqual(shape(role("spike", { ceiling: UNRANKED })), [UNRANKED, null, "session", `model ${UNRANKED} (spike: session tier, no fast tier under ${UNRANKED})`]);
  assert.deepEqual(shape(role("spike", { ceiling: FABLE })), [SONNET, "sonnet", "fast", `model fast:${SONNET} (spike: fast tier)`]);
  assert.deepEqual(shape(role("checker", { ceiling: "unknown" })), [null, null, "session", "model unknown (checker: session tier, no fast tier under unknown)"]);
});

test("a drafter escalates on a code-pinned task, a new abstraction, Files > 5 or cross-package scope; a repair keeps its drafter's tier", () => {
  const plain = { codePinned: false, newAbstraction: false, maxFiles: 5, crossPackage: false };
  assert.deepEqual(shape(role("drafter", { ceiling: OPUS, facts: plain })), [SONNET, "sonnet", "fast", `model fast:${SONNET} (drafter: fast tier)`]);
  assert.deepEqual(shape(role("drafter", { ceiling: OPUS, facts: { ...plain, codePinned: true, maxFiles: 6 } })),
    [OPUS, "opus", "session", `model ${OPUS} (drafter: session tier on code-pinned, files=6)`]);
  assert.equal(role("drafter", { ceiling: OPUS, facts: { ...plain, newAbstraction: true, crossPackage: true } }).outcome,
    `model ${OPUS} (drafter: session tier on new-abstraction, cross-package)`);
  assert.deepEqual(shape(role("repair", { ceiling: OPUS, facts: { drafterTier: "session" } })), [OPUS, "opus", "session", `model ${OPUS} (repair: drafter's session tier)`]);
  assert.deepEqual(shape(role("repair", { ceiling: OPUS, facts: { drafterTier: "fast" } })), [SONNET, "sonnet", "fast", `model fast:${SONNET} (repair: drafter's fast tier)`]);
  assert.equal(role("repair", { ceiling: OPUS }).tier, "session");
});

test("an unknown role throws, naming the roles", () => {
  assert.throws(() => role("pilot", { ceiling: OPUS }), /unknown role "pilot" — one of starter, driver, coordinator/);
});

test("the CLI prints resolveRole's result as one JSON line and exits 2 on a usage error", () => {
  const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
  const ok = run(["--role", "implementer", "--ceiling", OPUS, "--driven", "--facts", JSON.stringify({ ...quiet, files: 9 })]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(JSON.parse(ok.stdout), role("implementer", { ceiling: OPUS, driven: true, facts: { ...quiet, files: 9 } }));
  assert.equal(ok.stdout.trim().split("\n").length, 1);
  assert.equal(JSON.parse(run(["--role", "branch-review", "--ceiling", OPUS, "--knob", SONNET]).stdout).outcome, `model ${SONNET} (pinned)`);
  for (const bad of [
    ["--role", "pilot", "--ceiling", OPUS], ["--role", "driver"], ["--ceiling", OPUS],
    ["--role", "driver", "--ceiling", OPUS, "--sigals", "1"], ["--role", "spike", "--ceiling", OPUS, "--facts", "{not json"],
  ]) {
    const r = run(bad);
    assert.equal(r.status, 2, bad.join(" "));
    assert.match(r.stderr, /^model-policy: /, bad.join(" "));
  }
});

test("--failures prints the model a fix implementer's next attempt runs on, looking up the effort itself", () => {
  const attempt = (args, env = HIGH_EFFORT) =>
    spawnSync(process.execPath, [SCRIPT, "--role", "implementer", "--ceiling", OPUS, ...args], { encoding: "utf8", env: { ...process.env, ...env } });
  const routed = (args, env) => {
    const r = attempt(args, env);
    assert.equal(r.status, 0, r.stderr);
    const { dispatch, effort, outcome } = JSON.parse(r.stdout);
    return { dispatch, effort, outcome };
  };
  assert.deepEqual(routed(["--knob", "auto", "--failures", "0"]), { dispatch: "sonnet", effort: "inherit", outcome: `model fast:${SONNET} (rung 1)` });
  assert.deepEqual(routed(["--knob", "auto", "--failures", "1"]), { dispatch: "sonnet", effort: "xhigh", outcome: `model fast:${SONNET} (rung 2, effort xhigh)` });
  assert.deepEqual(routed(["--knob", "auto", "--failures", "1"], { ...HIGH_EFFORT, CLAUDE_CODE_EFFORT_LEVEL: "high" }),
    { dispatch: null, effort: "inherit", outcome: "model session (rung 3, rung 2 skipped: effort not reachable)" });
  assert.deepEqual(routed(["--knob", "auto", "--failures", "2"]), { dispatch: null, effort: "inherit", outcome: "model session (rung 3)" });
  assert.deepEqual(routed(["--knob", HAIKU, "--failures", "0"]), { dispatch: "haiku", effort: "inherit", outcome: `model ${HAIKU} (pinned, rung 1)` });
  assert.deepEqual(routed(["--knob", HAIKU, "--failures", "1"]), { dispatch: "haiku", effort: "xhigh", outcome: `model ${HAIKU} (pinned, rung 2, effort xhigh)` });
  for (const bad of [["--failures", "-1"], ["--failures", "two"], ["--failures"], ["--role", "branch-review", "--failures", "1"]]) {
    const r = attempt(bad);
    assert.equal(r.status, 2, bad.join(" "));
    assert.match(r.stderr, /^model-policy: .*--failures/, bad.join(" "));
  }
});

test("the role table renders one row per policy role, in key order, with its knob or none", () => {
  const rows = rolesTableRows(policy);
  const keys = Object.keys(policy.roles);
  assert.equal(rows.length, keys.length);
  const r0 = policy.roles[keys[0]];
  assert.equal(rows[0], `| \`${keys[0]}\` | ${r0.layer} | ${r0.default} | ${r0.knob ? `\`${r0.knob}\`` : "none"} |`);
  const imp = policy.roles.implementer;
  assert.ok(rows.includes(`| \`implementer\` | ${imp.layer} | ${imp.default} | \`implementerModel\` |`));
  assert.equal(ROLES_TABLE_HEAD, "| Role | Layer | Default | Override |\n| --- | --- | --- | --- |");
});

test("rolesTableErrors: a matching section passes; a missing section, a drifted row and a stray role each fail", () => {
  const rows = rolesTableRows(policy);
  const doc = (body) => `# Model routing\n\n## Roles\n\n${ROLES_TABLE_HEAD}\n${body.join("\n")}\n\n## Next\n`;
  assert.deepEqual(rolesTableErrors(policy, doc(rows)), []);
  assert.deepEqual(rolesTableErrors(policy, "# Model routing\n"),
    ["references/model-routing.md: no ## Roles section to render references/model-policy.json's role table into"]);
  const drifted = rows.map((row) => (row.startsWith("| `driver` |") ? "| `driver` | Node script | the session tier | none |" : row));
  assert.deepEqual(rolesTableErrors(policy, doc(drifted)),
    [`references/model-routing.md § Roles: the driver row differs from references/model-policy.json — expected: ${rows.find((row) => row.startsWith("| `driver` |"))}`]);
  assert.deepEqual(rolesTableErrors(policy, doc([...rows, "| `oracle` | subagent | session tier | none |"])),
    ["references/model-routing.md § Roles: a row names oracle, which references/model-policy.json does not hold"]);
});

test("the shipped model-routing.md renders the shipped policy", () => {
  const text = readFileSync(new URL("../../references/model-routing.md", import.meta.url), "utf8");
  assert.deepEqual(rolesTableErrors(policy, text), []);
  assert.doesNotMatch(text, /^## Planning dispatches$/m);
});

const HASH = "0123456789ab";
const row = (token) => `auto model=${SONNET} effort=high opted=2026-11-29T10:00:00Z via=answer${token ? ` ${token}` : ""}`;
const OPUS_UP = { family: "opus", id: OPUS };

test("Fable ranks between Opus and Mythos, so a Fable ceiling has a fast tier", () => {
  assert.equal(fastTierId(FABLE), SONNET);
  assert.equal(newestPricedId("fable"), FABLE);
  assert.equal(newestPricedId("sonnet"), SONNET);
  assert.equal(newestPricedId("mythos"), "claude-mythos-5-2");
});

test("escalationPlanHash is the plan-assemble sha256, cut to the token's prefix length", () => {
  assert.equal(ESCALATE_HASH_LENGTH, 12);
  assert.equal(escalationPlanHash("plan text\n"), sha256Hex("plan text\n").slice(0, 12));
});

test("parseEscalateToken reads a listed family, none, and nothing else", () => {
  assert.deepEqual(parseEscalateToken(row(`escalate=opus:3,7@${HASH}~sonnet`)), { family: "opus", tasks: ["3", "7"], planHash: HASH, ceilingFamily: "sonnet" });
  assert.deepEqual(parseEscalateToken(row(`escalate=none@${HASH}~sonnet`)), { family: null, tasks: [], planHash: HASH, ceilingFamily: "sonnet" });
  assert.equal(parseEscalateToken(row()), null);
  assert.equal(parseEscalateToken(row("escalate=opus:@abc~sonnet")), null);
  assert.equal(parseEscalateToken(row("escalate=opus:3")), null);
});

test("escalationTarget: one priced, dispatchable family above the session's, or a higher knob entry's family", () => {
  assert.deepEqual(escalationTarget({ ceiling: HAIKU }), { family: "sonnet", id: SONNET });
  assert.deepEqual(escalationTarget({ ceiling: SONNET }), OPUS_UP);
  assert.deepEqual(escalationTarget({ ceiling: OPUS }), { family: "fable", id: FABLE });
  assert.equal(escalationTarget({ ceiling: FABLE }), null);
  assert.equal(escalationTarget({ ceiling: "claude-nova-1" }), null);
  assert.deepEqual(escalationTarget({ ceiling: HAIKU, knob: `${HAIKU},${OPUS}` }), OPUS_UP);
  assert.deepEqual(escalationTarget({ ceiling: SONNET, knob: "auto" }), OPUS_UP);
});

test("ceilingFrom returns an escalation only for a listed task under a matching plan hash", slowTier(), () => {
  const listed = { driveRow: row(`escalate=opus:3,7@${HASH}~sonnet`), callerDriven: true, planHash: HASH };
  assert.deepEqual(ceilingFrom({ ...listed, task: "3" }), { ceiling: SONNET, driven: true, escalation: OPUS_UP });
  assert.deepEqual(ceilingFrom({ ...listed, task: 7 }), { ceiling: SONNET, driven: true, escalation: OPUS_UP });
  assert.deepEqual(ceilingFrom({ ...listed, task: "4" }), { ceiling: SONNET, driven: true, escalation: null });
  assert.deepEqual(ceilingFrom({ ...listed, task: "3", planHash: "ffffffffffff" }), { ceiling: SONNET, driven: true, escalation: null });
  assert.deepEqual(ceilingFrom({ ...listed, driveRow: row(`escalate=none@${HASH}~sonnet`), task: "3" }), { ceiling: SONNET, driven: true, escalation: null });
  assert.deepEqual(ceilingFrom({ ...listed, driveRow: row(), task: "3" }), { ceiling: SONNET, driven: true, escalation: null });
  assert.deepEqual(ceilingFrom({ ...listed, driveRow: `manual chosen=x via=answer escalate=opus:3@${HASH}~sonnet`, orchestrator: OPUS, task: "3" }), { ceiling: OPUS, driven: false, escalation: null });
});

test("ceilingFrom matches a listed task number exactly, never by prefix", slowTier(), () => {
  const listed = { driveRow: row(`escalate=opus:3,10@${HASH}~sonnet`), callerDriven: true, planHash: HASH };
  assert.deepEqual(ceilingFrom({ ...listed, task: "3" }).escalation, OPUS_UP);
  assert.deepEqual(ceilingFrom({ ...listed, task: "10" }).escalation, OPUS_UP);
  for (const task of ["1", "03", "30", "100"]) assert.equal(ceilingFrom({ ...listed, task }).escalation, null, `task ${task}`);
});

test("ceilingFrom grants only a token family that ranks above the session's, whichever family above it", slowTier(), () => {
  const granted = (family, driveRow = row(`escalate=${family}:3@${HASH}~sonnet`)) => ceilingFrom({ driveRow, callerDriven: true, planHash: HASH, task: "3" }).escalation;
  assert.equal(granted("haiku"), null, "below the session's family");
  assert.equal(granted("sonnet"), null, "the session's own family");
  assert.deepEqual(granted("opus"), OPUS_UP);
  assert.deepEqual(granted("fable"), { family: "fable", id: FABLE }, "a pool knob can name a family more than one above");
  assert.equal(granted("nova"), null, "a family the table cannot rank");
  const unranked = `auto model=${UNRANKED} effort=high opted=2026-11-29T10:00:00Z via=answer escalate=opus:3@${HASH}~unranked`;
  assert.deepEqual(granted("opus", unranked), OPUS_UP, "an unrankable session keeps the grant it always had");
});

test("familyOf names a model's family from the tier table; an id it cannot rank has none", () => {
  assert.equal(familyOf(OPUS), "opus");
  assert.equal(familyOf("claude-haiku-4-5"), "haiku");
  assert.equal(familyOf(UNRANKED), null);
  assert.equal(familyOf("unknown"), null);
  assert.equal(ceilingFamily(OPUS), "opus");
  assert.equal(ceilingFamily(UNRANKED), "unranked");
});

test("an escalate token is bound to the ceiling family it was answered under; a token without one is dropped", () => {
  assert.equal(escalateToken({ family: "opus", tasks: ["3", "7"], planHash: HASH, ceiling: SONNET }), `escalate=opus:3,7@${HASH}~sonnet`);
  assert.equal(escalateToken({ family: null, tasks: [], planHash: HASH, ceiling: SONNET }), `escalate=none@${HASH}~sonnet`);
  assert.equal(escalateToken({ family: null, tasks: [], planHash: HASH, ceiling: UNRANKED }), `escalate=none@${HASH}~unranked`);
  assert.deepEqual(parseEscalateToken(row(`escalate=opus:3,7@${HASH}~sonnet`)), { family: "opus", tasks: ["3", "7"], planHash: HASH, ceilingFamily: "sonnet" });
  assert.deepEqual(parseEscalateToken(row(`escalate=none@${HASH}~sonnet`)), { family: null, tasks: [], planHash: HASH, ceilingFamily: "sonnet" });
  assert.equal(parseEscalateToken(row(`escalate=opus:3@${HASH}`)), null, "a token written before the binding grants nothing");
  assert.equal(parseEscalateToken(row(`escalate=opus:3@${HASH}~`)), null);
});

test("ceilingFrom reads an auto row only for a driven caller, and grants only under the ceiling family the token names", slowTier(), () => {
  const listed = row(`escalate=opus:3@${HASH}~sonnet`);
  assert.deepEqual(ceilingFrom({ driveRow: listed, orchestrator: OPUS, planHash: HASH, task: "3" }), { ceiling: OPUS, driven: false, escalation: null },
    "a leftover auto row outside the driver sets no ceiling");
  assert.deepEqual(ceilingFrom({ driveRow: listed, callerDriven: true, orchestrator: OPUS, planHash: HASH, task: "3" }), { ceiling: SONNET, driven: true, escalation: OPUS_UP });
  const switched = `auto model=${HAIKU} effort=high opted=2026-11-29T10:00:00Z via=answer escalate=opus:3@${HASH}~sonnet`;
  assert.equal(ceilingFrom({ driveRow: switched, callerDriven: true, planHash: HASH, task: "3" }).escalation, null, "a changed model= does not inherit the approval");
  const unranked = `auto model=${UNRANKED} effort=high opted=2026-11-29T10:00:00Z via=answer escalate=opus:3@${HASH}~unranked`;
  assert.deepEqual(ceilingFrom({ driveRow: unranked, callerDriven: true, planHash: HASH, task: "3" }).escalation, OPUS_UP);
});

test("describeEscalation says nothing for a token answered under another ceiling family", slowTier(), () => {
  assert.equal(describeEscalation({ driveRow: row(`escalate=opus:1,2@${HASH}~sonnet`), planHash: HASH }), ", opus approved for tasks 1, 2");
  assert.equal(describeEscalation({ driveRow: row(`escalate=none@${HASH}~sonnet`), planHash: HASH }), ", no escalation approved");
  assert.equal(describeEscalation({ driveRow: row(`escalate=opus:1@${HASH}~opus`), planHash: HASH }), "");
  assert.equal(describeEscalation({ driveRow: row(`escalate=opus:1@${HASH}`), planHash: HASH }), "");
});

test("an advisor answer is bound to the ceiling family it was answered under; under another, or unbound, it is not an answer", () => {
  const bound = (alias, ceiling = SONNET) => row(advisorToken({ alias, ceiling }));
  assert.equal(advisorToken({ alias: "opus", ceiling: SONNET }), "advisor=opus~sonnet");
  assert.equal(parseAdvisor(bound("opus")), "opus");
  assert.equal(parseAdvisor(bound("none")), "none");
  for (const stale of [bound("opus", OPUS), bound("none", OPUS), row("advisor=opus"), row("advisor=opus~"), row(), ""])
    assert.equal(parseAdvisor(stale), null, stale);
  assert.deepEqual(runAdvisor(bound("opus"), {}), { advisor: "opus", withheld: null, cap: null, capReached: false });
  for (const stale of [bound("opus", OPUS), row("advisor=opus")])
    assert.deepEqual(runAdvisor(stale, {}), { advisor: null, withheld: { alias: "opus", why: "not approved under this ceiling" }, cap: null, capReached: false }, stale);
  assert.deepEqual(runAdvisor(bound("none", OPUS), {}), { advisor: null, withheld: null, cap: null, capReached: false });
});

test("a capped advisor answer passes the alias below its run total and withholds it at or above, naming the cap", () => {
  const capped = (cap, ceiling = SONNET) => row(advisorToken({ alias: "opus", ceiling, cap }));
  assert.equal(advisorToken({ alias: "opus", ceiling: SONNET, cap: 5 }), "advisor=opus:5~sonnet");
  assert.equal(advisorToken({ alias: "opus", ceiling: SONNET, cap: null }), "advisor=opus~sonnet");
  assert.equal(parseAdvisor(capped(5)), "opus", "a capped answer is an answer");
  assert.equal(parseAdvisor(capped(5, OPUS)), null);
  assert.deepEqual(runAdvisor(capped(5), {}), { advisor: "opus", withheld: null, cap: 5, capReached: false });
  assert.deepEqual(runAdvisor(capped(5), {}, { used: 4 }), { advisor: "opus", withheld: null, cap: 5, capReached: false });
  assert.deepEqual(runAdvisor(capped(5), {}, { used: 5 }),
    { advisor: null, withheld: { alias: "opus", why: "cap of 5 consultations reached" }, cap: 5, capReached: true });
  assert.equal(runAdvisor(capped(5), {}, { used: Infinity }).capReached, true, "an uncountable run reaches any cap");
  assert.equal(advisorCapReachedWhy(3), "cap of 3 consultations reached");
  assert.deepEqual(runAdvisor(row(advisorToken({ alias: "opus", ceiling: SONNET })), {}, { used: 99 }),
    { advisor: "opus", withheld: null, cap: null, capReached: false }, "an uncapped answer ignores used");
  for (const bad of ["0", "-1", "2.5", "x", ""])
    assert.deepEqual(runAdvisor(row(`advisor=opus:${bad}~sonnet`), {}),
      { advisor: null, withheld: { alias: "opus", why: `cap "${bad}" is not a positive whole number` }, cap: null, capReached: false }, bad);
  assert.deepEqual(runAdvisor(capped(5, OPUS), {}, { used: 9 }),
    { advisor: null, withheld: { alias: "opus", why: "not approved under this ceiling" }, cap: 5, capReached: false }, "an unbound answer is not a reached cap");
  assert.deepEqual(runAdvisor(capped(5), { CLAUDE_CODE_DISABLE_ADVISOR_TOOL: "1" }, { used: 9 }).withheld,
    { alias: "opus", why: "CLAUDE_CODE_DISABLE_ADVISOR_TOOL is set" }, "unavailability is named before the cap");
});

test("advisorFamily: the ceiling's own family above the fast tier, the next one up at the fast tier, none it cannot pair", () => {
  assert.deepEqual(ADVISOR_ALIASES, ["sonnet", "opus", "fable"]);
  assert.equal(advisorFamily(OPUS), "opus");
  assert.equal(advisorFamily(FABLE), "fable");
  assert.equal(advisorFamily(SONNET), "opus");
  assert.equal(advisorFamily(HAIKU), "sonnet");
  assert.equal(advisorFamily(UNRANKED), null);
  assert.equal(advisorFamily("unknown"), null);
});

test("advisorUnavailable: the first reason the advisor cannot run here, else null", () => {
  assert.equal(advisorUnavailable({}), null);
  assert.equal(advisorUnavailable({ CLAUDE_CODE_DISABLE_ADVISOR_TOOL: "" }), null, "an empty variable is not set");
  assert.equal(advisorUnavailable({ CLAUDE_CODE_DISABLE_ADVISOR_TOOL: "1", CLAUDE_CODE_USE_BEDROCK: "1" }), "CLAUDE_CODE_DISABLE_ADVISOR_TOOL is set");
  for (const name of ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"])
    assert.equal(advisorUnavailable({ [name]: "1", DO_NOT_TRACK: "1" }), `provider ${name}`);
  for (const name of ["CLAUDE_CODE_DISABLE_FEATURE_FLAGS", "DISABLE_TELEMETRY", "DO_NOT_TRACK", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"])
    assert.equal(advisorUnavailable({ [name]: "1" }), `feature flags off (${name})`);
});

test("advisorUnavailable: a gateway behind a custom ANTHROPIC_BASE_URL cannot be told to be Anthropic-managed", () => {
  for (const url of ["", "https://api.anthropic.com", "https://api.anthropic.com/"])
    assert.equal(advisorUnavailable({ ANTHROPIC_BASE_URL: url }), null, url);
  for (const url of ["https://gateway.example.com", "http://api.anthropic.com", "https://api.anthropic.com/proxy", "https://api.anthropic.com.example.com", "not a url"])
    assert.equal(advisorUnavailable({ ANTHROPIC_BASE_URL: url }), "custom ANTHROPIC_BASE_URL", url);
});

test("listedTasks: the tasks a list rule places above the session, with each rule's reason; none under the shipped policy", () => {
  const p = { ...policy, qualifiedRules: [
    { id: "wide", kind: "list", reason: "touches many files", evaluation: "test", when: [{ fact: "files", op: ">", value: 8 }] },
    { id: "fresh", kind: "start", reason: "creates a file", evaluation: "test", when: [{ fact: "newFiles", op: ">", value: 0 }] },
  ] };
  const tasks = [{ task: "2", facts: { files: 9, newFiles: 1 } }, { task: "3", facts: { files: 2, newFiles: 1 } }];
  assert.deepEqual(listedTasks(tasks, p), [{ task: "2", reasons: ["touches many files"] }]);
  assert.deepEqual(listedTasks(tasks), []);
  // #533 acceptance: a 2-file task whose only former signal is a dependency stays fast and is no candidate, on Sonnet and on Opus.
  const facts = { files: 2, newFiles: 0, deps: true, depCount: 1, steps: 4, evidenceClass: "red-green" };
  for (const ceiling of [SONNET, OPUS]) {
    assert.equal(resolveRole("implementer", { ceiling, policy, facts: { failures: 0, task: facts } }).tier, "fast", ceiling);
    assert.deepEqual(listedTasks([{ task: "4", facts }]), []);
  }
});

test("a set knob is lifted by an approval only under a list rule", () => {
  const listed = { ...policy, qualifiedRules: [{ id: "test-list", kind: "list", reason: "touches a file", evaluation: "test", when: [{ fact: "files", op: ">=", value: 1 }] }] };
  const pin = { ceiling: SONNET, driven: true, knob: OPUS, escalation: OPUS_UP, facts: { task: { files: 1 } } };
  assert.deepEqual(shape(role("implementer", pin)), [SONNET, "sonnet", "knob", `model ${SONNET} (pinned, clamped from ${OPUS}, rung 1)`]);
  assert.deepEqual(shape(role("implementer", { ...pin, policy: listed })), [OPUS, "opus", "knob", `model ${OPUS} (pinned, rung 1)`]);
});

const everyFileListed = { ...policy, qualifiedRules: [{ id: "test-list", kind: "list", reason: "touches a file", evaluation: "test", when: [{ fact: "files", op: ">=", value: 1 }] }] };
const reviewOfRound = (implemented, opts) => role("task-reviewer",
  { ...opts, facts: { classStep: classStepOf(implemented.outcome), ranModel: ranModelOf(implemented.outcome), task: { files: 1 } } });

test("the reviewer of a round that ran on the task's approved model follows it", slowTier(), () => {
  const facts = { classStep: 1, ranModel: OPUS, task: { files: 1 } };
  const approved = { ceiling: SONNET, driven: true, escalation: OPUS_UP, policy: everyFileListed, facts };
  assert.deepEqual(shape(role("task-reviewer", approved)), [OPUS, "opus", "escalated", `model escalated:${OPUS} (approved escalation)`]);
  assert.equal(routingLabel(role("task-reviewer", approved).outcome), "approved");
  assert.deepEqual(shape(role("task-reviewer", { ...approved, knob: OPUS })), [OPUS, "opus", "knob", `model ${OPUS} (pinned, review)`]);
  assert.equal(role("task-reviewer", { ...approved, facts: { ...facts, classStep: 0, ranModel: SONNET } }).model, SONNET, "a fast-tier round is reviewed on the fast tier");
  assert.equal(role("task-reviewer", { ...approved, policy }).model, SONNET, "no list rule, no lift");
  assert.equal(role("task-reviewer", { ...approved, escalation: null }).model, SONNET);
});

const FABLE_UP = { family: "fable", id: FABLE };
const twiceFailed = { failures: 2, baseEffort: "high", effortReachable: true, task: { files: 1 } };

test("a round an approval ran above the session is reviewed on its model, even short of the approved family", () => {
  const opts = { ceiling: SONNET, driven: true, escalation: FABLE_UP, policy: everyFileListed };
  const implemented = role("implementer", { ...opts, knob: `${SONNET},${OPUS},${FABLE}`, facts: twiceFailed });
  assert.equal(implemented.model, OPUS);
  assert.deepEqual(shape(reviewOfRound(implemented, opts)), [OPUS, "opus", "escalated", `model escalated:${OPUS} (approved escalation)`]);
  const older = "claude-opus-4-1";
  assert.equal(reviewOfRound(role("implementer", { ...opts, knob: older, facts: { task: { files: 1 } } }), opts).model, older, "the very id a pin ran");
});

test("a set reviewer knob is held to the model the lifted round ran on", () => {
  const opts = { ceiling: SONNET, driven: true, escalation: FABLE_UP, policy: everyFileListed };
  const implemented = role("implementer", { ...opts, knob: OPUS, facts: { task: { files: 1 } } });
  for (const [knob, model] of [[FABLE, OPUS], [SONNET, SONNET], [`${SONNET},${OPUS},${FABLE}`, OPUS], [`${SONNET},${FABLE}`, SONNET]])
    assert.equal(reviewOfRound(implemented, { ...opts, knob }).model, model, knob);
});

test("no reviewer is lifted above the approval, whatever its round ran on", () => {
  const facts = { classStep: 1, ranModel: FABLE, task: { files: 1 } };
  assert.equal(role("task-reviewer", { ceiling: SONNET, driven: true, escalation: OPUS_UP, policy: everyFileListed, facts }).model, OPUS);
});

test("a round that stayed at or below the session lifts no reviewer above the ceiling", () => {
  const opts = { ceiling: OPUS, driven: true, escalation: FABLE_UP, policy: everyFileListed };
  const implemented = role("implementer", { ...opts, knob: `${SONNET},${OPUS},${FABLE}`, facts: twiceFailed });
  assert.equal(implemented.model, OPUS);
  assert.deepEqual(shape(reviewOfRound(implemented, opts)), [OPUS, "opus", "session", `model session:${OPUS} (review, class step 1)`]);
  for (const knob of [FABLE, `${SONNET},${FABLE}`])
    assert.notEqual(reviewOfRound(implemented, { ...opts, knob }).model, FABLE, knob);
});

test("a round pinned to an approved model of the fast family is reviewed on it", () => {
  const opts = { ceiling: HAIKU, driven: true, escalation: { family: "sonnet", id: SONNET }, policy: everyFileListed };
  const implemented = role("implementer", { ...opts, knob: SONNET, facts: { task: { files: 1 } } });
  assert.equal(implemented.model, SONNET);
  assert.equal(reviewOfRound(implemented, opts).model, SONNET);
});

test("ranModelOf names the model a dispatched round ran on, and none for the session tier", () => {
  for (const [outcome, model] of [
    [`model escalated:${FABLE} (approved escalation)`, FABLE],
    [`model ${OPUS} (pooled: entry 2/3, rung 3)`, OPUS],
    [`model fast:${SONNET} (rung 1, capped: opus not approved)`, SONNET],
    ["model session (rung 3)", null],
    [`model session:${SONNET} (review, class step 1)`, null],
    [`model session (ceiling: ${UNRANKED} unranked)`, null],
    ["", null],
  ]) assert.equal(ranModelOf(outcome), model, outcome);
});

test("roles outside the per-task dispatches ignore an escalation", () => {
  for (const name of ["coordinator", "branch-review", "walkthrough", "research"])
    assert.deepEqual(role(name, { ceiling: SONNET, driven: true, escalation: OPUS_UP }), role(name, { ceiling: SONNET, driven: true }));
});

test("cappedOutcome writes the capped note inside the trailing parenthesis", () => {
  const out = cappedOutcome(`model session:${SONNET} (auto: escalated on files=9)`, "opus");
  assert.equal(out, `model session:${SONNET} (auto: escalated on files=9, capped: opus not approved)`);
  assert.equal(CAPPED_OUTCOME_RE.exec(out)?.[1], "opus");
  assert.equal(CAPPED_OUTCOME_RE.exec(`model session:${SONNET} (auto: escalated on files=9)`), null);
});

test("describeEscalation names the approval for the driver log, or nothing when stale or absent", slowTier(), () => {
  assert.equal(describeEscalation({ driveRow: row(`escalate=opus:3,7@${HASH}~sonnet`), planHash: HASH }), ", opus approved for tasks 3, 7");
  assert.equal(describeEscalation({ driveRow: row(`escalate=none@${HASH}~sonnet`), planHash: HASH }), ", no escalation approved");
  assert.equal(describeEscalation({ driveRow: row(`escalate=opus:3@${HASH}~sonnet`), planHash: "ffffffffffff" }), "");
  assert.equal(describeEscalation({ driveRow: row(), planHash: HASH }), "");
});

const climbing = (failures, knob, { ceiling = SONNET, baseEffort = "high", effortReachable = true } = {}) =>
  role("implementer", { ceiling, knob, facts: { failures, baseEffort, effortReachable } });

test("a pool the ceiling holds on one model has no stronger class, so every climb is effort", slowTier(), () => {
  for (const [first, second] of [[SONNET, OPUS], [HAIKU, OPUS]]) {
    const knob = `${first},${second}`;
    const clamped = `model ${first} (pooled: entry 2/2, clamped from ${second}, rung 3`;
    const rung3 = climbing(2, knob);
    assert.deepEqual([rung3.model, rung3.effort, rung3.outcome], [first, climbing(1, knob).effort, `${clamped}, effort xhigh)`]);
    assert.equal(climbing(1, knob, { baseEffort: "medium" }).effort, "high");
    assert.equal(climbing(2, knob, { baseEffort: "medium" }).effort, "xhigh");
    assert.equal(climbing(2, knob, { baseEffort: "xhigh" }).outcome, `${clamped}, no stronger tier or effort)`);
    assert.equal(climbing(1, knob, { effortReachable: false }).outcome, `${clamped}, no stronger tier or effort)`);
    assert.equal(routingLabel(rung3.outcome), "pool 2/2, effort xhigh");
    assert.equal(routingLabel(climbing(2, knob, { baseEffort: "xhigh" }).outcome), "pool 2/2 + clamped");
  }
  const twice = climbing(2, `${SONNET},${SONNET}`, { baseEffort: "xhigh" }).outcome;
  assert.equal(routingLabel(twice), "pool 2/2", twice);
});

test("a review follows the tier its implementer's round ran on, not the knob position that chose it", () => {
  const reviewOf = (implemented, ceiling = OPUS) => role("task-reviewer", { ceiling, facts: { classStep: classStepOf(implemented.outcome) } }).tier;
  assert.equal(reviewOf(climbing(0, OPUS, { ceiling: OPUS })), "session", "a pin above the fast tier");
  assert.equal(reviewOf(climbing(0, `${OPUS},${FABLE}`, { ceiling: OPUS })), "session", "pool entry 1 above the fast tier");
  assert.equal(reviewOf(climbing(0, OPUS, { ceiling: FABLE }), FABLE), "session", "between the fast tier and the session");
  assert.equal(reviewOf(climbing(2, `${HAIKU},${SONNET}`, { ceiling: OPUS })), "fast", "pool entry 2 on the fast family");
  assert.equal(reviewOf(climbing(0, SONNET, { ceiling: OPUS })), "fast");
  assert.equal(reviewOf(climbing(2, undefined, { ceiling: OPUS })), "session");
});

test("a drafter resolution carries its facts as a description tag that reads back", () => {
  const facts = { codePinned: true, newAbstraction: false, maxFiles: 7, crossPackage: false };
  const { factsTag } = role("drafter", { ceiling: OPUS, facts });
  assert.equal(factsTag, drafterFactsTag(facts));
  assert.deepEqual(parseDrafterFactsTag(`plan-drafter: Task 3 ${factsTag}`), facts);
  assert.deepEqual(parseDrafterFactsTag(role("drafter", { ceiling: OPUS }).factsTag),
    { codePinned: false, newAbstraction: false, maxFiles: 0, crossPackage: false }, "an omitted fact is recorded as it was routed on");
  assert.equal(parseDrafterFactsTag("plan-drafter: Task 3"), null);
  assert.equal(parseDrafterFactsTag(undefined), null);
  assert.equal(role("research", { ceiling: OPUS }).factsTag, undefined);
});
