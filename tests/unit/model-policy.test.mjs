import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import {
  CAPPED_OUTCOME_RE, ESCALATE_HASH_LENGTH, POLICY_PATH, ROLES, ROLES_TABLE_HEAD, cappedOutcome, ceilingFrom, describeEscalation, dispatchAlias, escalationPlanHash, escalationTarget, fastTierId,
  implementerSignals, loadPolicy, newestPricedId, parseEscalateToken, resolveRole, reviewerSignals, rolesTableErrors, rolesTableRows,
} from "../../scripts/model-policy.mjs";
import { sha256Hex } from "../../scripts/plan-assemble.mjs";

const SCRIPT = new URL("../../scripts/model-policy.mjs", import.meta.url).pathname;
const OPUS = "claude-opus-5-5";
const SONNET = "claude-sonnet-5-5";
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
  assert.deepEqual(policy.roles.implementer.limits, { maxFiles: 5 });
  assert.deepEqual(policy.roles["task-reviewer"].limits, { maxLines: 400, maxFiles: 5 });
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
  assert.equal(dispatchAlias("us.anthropic.claude-sonnet-5-5-v1:0"), "sonnet");
  assert.equal(dispatchAlias(HAIKU), "haiku");
  assert.equal(dispatchAlias(FABLE), "fable");
  assert.equal(dispatchAlias("claude-mythos-1"), null);
  assert.equal(dispatchAlias("unknown"), null);
  assert.equal(dispatchAlias(null), null);
});

test("ceilingFrom: an auto drive row's model, then --orchestrator, then the transcript, else unknown", () => {
  const row = `auto model=${OPUS} effort=high opted=2026-11-26T00:00:00Z via=answer`;
  assert.deepEqual(ceilingFrom({ driveRow: row, orchestrator: SONNET, transcriptModel: () => HAIKU }), { ceiling: OPUS, driven: true, escalation: null });
  assert.deepEqual(ceilingFrom({ driveRow: `manual model=${OPUS}`, orchestrator: SONNET, transcriptModel: () => HAIKU }), { ceiling: SONNET, driven: false, escalation: null });
  assert.deepEqual(ceilingFrom({ driveRow: "auto opted=2026-11-26T00:00:00Z via=knob", transcriptModel: () => HAIKU }), { ceiling: HAIKU, driven: false, escalation: null });
  assert.deepEqual(ceilingFrom({ transcriptModel: () => { throw new Error("no transcript"); } }), { ceiling: "unknown", driven: false, escalation: null });
  assert.deepEqual(ceilingFrom({ transcriptModel: () => "" }), { ceiling: "unknown", driven: false, escalation: null });
  assert.deepEqual(ceilingFrom(), { ceiling: "unknown", driven: false, escalation: null });
});

test("signals: an implementer's fire past its limits; a reviewer's are null without a stat", () => {
  assert.deepEqual(implementerSignals(quiet, policy), []);
  assert.deepEqual(implementerSignals({}, policy), []);
  assert.deepEqual(implementerSignals({ files: 6, deps: "Tasks 1+3 committed", stepsUnspecified: true, priorRejected: true }, policy),
    ["files=6", "deps=Tasks 1+3 committed", "steps=unspecified", "retry=prior-rejection"]);
  assert.equal(reviewerSignals(null, policy), null);
  assert.deepEqual(reviewerSignals({ lines: 400, files: 5 }, policy), []);
  assert.deepEqual(reviewerSignals({ lines: 401, files: 6 }, policy), ["lines=401", "files=6"]);
});

test("the Node driver resolves to no model and the starter to the user's own; neither carries an effort", () => {
  assert.deepEqual(role("driver", { ceiling: OPUS }), { role: "driver", model: null, dispatch: null, effort: null, tier: "none", outcome: "model none (driver: model-free)" });
  assert.deepEqual(role("starter", { ceiling: OPUS }), { role: "starter", model: null, dispatch: null, effort: null, tier: "user", outcome: "model user (starter)" });
});

test("the coordinator runs the fast tier under an Opus-class ceiling and the ceiling itself at or below it", () => {
  assert.deepEqual(role("coordinator", { ceiling: OPUS, driven: true }),
    { role: "coordinator", model: SONNET, dispatch: null, effort: "inherit", tier: "fast", outcome: `model ${SONNET} (coordinator: fast tier under ${OPUS})` });
  for (const ceiling of [SONNET, "claude-sonnet-5", HAIKU])
    assert.deepEqual(role("coordinator", { ceiling, driven: true }),
      { role: "coordinator", model: ceiling, dispatch: null, effort: "inherit", tier: "session", outcome: `model ${ceiling} (coordinator: ceiling)` }, ceiling);
  assert.deepEqual(role("coordinator", { ceiling: FABLE, driven: true }),
    { role: "coordinator", model: SONNET, dispatch: null, effort: "inherit", tier: "fast", outcome: `model ${SONNET} (coordinator: fast tier under ${FABLE})` });
});

test("an implementer with no signal runs the fast tier, named, in both modes", () => {
  for (const driven of [false, true])
    assert.deepEqual(role("implementer", { ceiling: OPUS, driven, facts: quiet }),
      { role: "implementer", model: SONNET, dispatch: "sonnet", effort: "inherit", tier: "fast", outcome: `model fast:${SONNET} (auto: files=3, deps=none, steps=specified)` });
  assert.equal(role("implementer", { ceiling: OPUS, facts: { ...quiet, stepsUnspecified: false } }).outcome, `model fast:${SONNET} (auto: files=3, deps=none, steps=specified)`);
});

test("an escalated implementer: no override interactive, the ceiling named when driven", () => {
  const facts = { files: 9, deps: "Task 2", stepsUnspecified: true, priorRejected: true };
  assert.deepEqual(shape(role("implementer", { ceiling: OPUS, facts })),
    [null, null, "session", "model session (auto: escalated on files=9, deps=Task 2, steps=unspecified, retry=prior-rejection)"]);
  assert.deepEqual(shape(role("implementer", { ceiling: OPUS, driven: true, facts: { ...quiet, files: 9 } })),
    [OPUS, "opus", "session", `model session:${OPUS} (auto: escalated on files=9)`]);
});

test("where the session tier is the fast tier's family, an escalation records no escalated text", () => {
  for (const driven of [false, true]) {
    const r = role("implementer", { ceiling: SONNET, driven, facts: { ...quiet, files: 9 } });
    assert.deepEqual(shape(r), [SONNET, "sonnet", "fast", `model fast:${SONNET} (auto: session tier is the fast tier; signals files=9)`]);
    assert.doesNotMatch(r.outcome, /escalated/);
  }
  const reviewer = role("task-reviewer", { ceiling: SONNET, facts: { stat: { lines: 401, files: 2 } } });
  assert.equal(reviewer.outcome, `model fast:${SONNET} (auto: session tier is the fast tier; signals lines=401)`);
  assert.equal(role("implementer", { ceiling: HAIKU, facts: { ...quiet, files: 9 } }).outcome,
    `model fast:${HAIKU} (auto: session tier is the fast tier; signals files=9)`);
});

test("an unrankable ceiling has no fast tier: a dispatch falls to the session tier as model-routing.md says", () => {
  assert.deepEqual(shape(role("implementer", { ceiling: UNRANKED, facts: quiet })), [null, null, "session", `model session (ceiling: ${UNRANKED} unranked)`]);
  assert.deepEqual(shape(role("implementer", { ceiling: UNRANKED, driven: true, facts: quiet })), [UNRANKED, null, "session", `model session (ceiling: ${UNRANKED} unranked)`]);
  assert.deepEqual(shape(role("implementer", { ceiling: FABLE, driven: true, facts: quiet })), [SONNET, "sonnet", "fast", `model fast:${SONNET} (auto: files=3, deps=none, steps=specified)`]);
  assert.deepEqual(shape(role("task-reviewer", { ceiling: "unknown", facts: { stat: { lines: 1, files: 1 } } })),
    [null, null, "session", "model session (ceiling: unknown unranked)"]);
  assert.equal(role("task-reviewer", { ceiling: "unknown", facts: { stat: null } }).outcome, "model session (auto: no file list)");
});

test("a task reviewer: fast within 400 lines and 5 files, session past either, session with no file list", () => {
  assert.deepEqual(role("task-reviewer", { ceiling: OPUS, facts: { stat: { lines: 400, files: 5 } } }),
    { role: "task-reviewer", model: SONNET, dispatch: "sonnet", effort: "inherit", tier: "fast", outcome: `model fast:${SONNET} (auto: lines=400, files=5)` });
  assert.deepEqual(shape(role("task-reviewer", { ceiling: OPUS, facts: { stat: { lines: 520, files: 7 } } })),
    [null, null, "session", "model session (auto: escalated on lines=520, files=7)"]);
  assert.deepEqual(shape(role("task-reviewer", { ceiling: OPUS, facts: { stat: null } })), [null, null, "session", "model session (auto: no file list)"]);
  assert.deepEqual(shape(role("task-reviewer", { ceiling: OPUS, driven: true, facts: { stat: null } })),
    [OPUS, "opus", "session", `model session:${OPUS} (auto: no file list)`]);
  assert.deepEqual(shape(role("task-reviewer", { ceiling: OPUS, driven: true, facts: { stat: { lines: 401, files: 1 } } })),
    [OPUS, "opus", "session", `model session:${OPUS} (auto: escalated on lines=401)`]);
});

test("a set knob resolves through model-pool under the ceiling, its outcome verbatim", () => {
  assert.deepEqual(role("implementer", { ceiling: OPUS, knob: SONNET, facts: quiet }),
    { role: "implementer", model: SONNET, dispatch: "sonnet", effort: "inherit", tier: "knob", outcome: `model ${SONNET} (pinned)` });
  assert.equal(role("implementer", { ceiling: SONNET, knob: OPUS, facts: quiet }).outcome, `model ${SONNET} (pinned, clamped from ${OPUS})`);
  assert.equal(role("task-reviewer", { ceiling: OPUS, knob: `${HAIKU},${SONNET}`, facts: { stat: { lines: 401, files: 1 } } }).outcome, `model ${SONNET} (pooled: rung 2/2)`);
  assert.equal(role("task-reviewer", { ceiling: OPUS, knob: `${HAIKU},${SONNET}`, facts: { stat: null } }).outcome, `model ${SONNET} (pooled: rung 2/2)`);
  assert.equal(role("branch-review", { ceiling: OPUS, knob: `${HAIKU},${SONNET},${OPUS}` }).outcome, `model ${OPUS} (pooled: rung 3/3)`);
  assert.deepEqual(shape(role("walkthrough", { ceiling: UNRANKED, knob: SONNET })), [null, null, "knob", `model session (ceiling: ${UNRANKED} unranked)`]);
  assert.deepEqual(shape(role("walkthrough", { ceiling: UNRANKED, driven: true, knob: SONNET })), [UNRANKED, null, "knob", `model session (ceiling: ${UNRANKED} unranked)`]);
  assert.equal(role("walkthrough", { ceiling: FABLE, knob: SONNET }).outcome, `model ${SONNET} (pinned)`);
  assert.equal(role("implementer", { ceiling: OPUS, knob: "auto", facts: quiet }).tier, "fast");
  assert.equal(role("implementer", { ceiling: OPUS, knob: "${user_config.implementerModel}", facts: quiet }).tier, "fast");
});

test("branch review and walkthrough take the session tier, named when driven", () => {
  assert.deepEqual(role("branch-review", { ceiling: OPUS }),
    { role: "branch-review", model: null, dispatch: null, effort: "inherit", tier: "session", outcome: "model session (auto)" });
  assert.deepEqual(shape(role("walkthrough", { ceiling: OPUS, driven: true })), [OPUS, "opus", "session", `model session:${OPUS} (auto)`]);
});

test("planning roles always name their model: research, spike and checker fast; the planning session the ceiling", () => {
  for (const name of ["research", "spike", "checker"])
    assert.deepEqual(role(name, { ceiling: OPUS }),
      { role: name, model: SONNET, dispatch: "sonnet", effort: "inherit", tier: "fast", outcome: `model fast:${SONNET} (${name}: fast tier)` });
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
const big = { files: 9, deps: "none", stepsUnspecified: false, priorRejected: false };
const OPUS_UP = { family: "opus", id: OPUS };

test("Fable ranks between Opus and Mythos, so a Fable ceiling has a fast tier", () => {
  assert.equal(fastTierId(FABLE), SONNET);
  assert.equal(newestPricedId("fable"), FABLE);
  assert.equal(newestPricedId("sonnet"), SONNET);
  assert.equal(newestPricedId("mythos"), null);
});

test("escalationPlanHash is the plan-assemble sha256, cut to the token's prefix length", () => {
  assert.equal(ESCALATE_HASH_LENGTH, 12);
  assert.equal(escalationPlanHash("plan text\n"), sha256Hex("plan text\n").slice(0, 12));
});

test("parseEscalateToken reads a listed family, none, and nothing else", () => {
  assert.deepEqual(parseEscalateToken(row(`escalate=opus:3,7@${HASH}`)), { family: "opus", tasks: ["3", "7"], planHash: HASH });
  assert.deepEqual(parseEscalateToken(row(`escalate=none@${HASH}`)), { family: null, tasks: [], planHash: HASH });
  assert.equal(parseEscalateToken(row()), null);
  assert.equal(parseEscalateToken(row("escalate=opus:@abc")), null);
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

test("ceilingFrom returns an escalation only for a listed task under a matching plan hash", () => {
  const listed = { driveRow: row(`escalate=opus:3,7@${HASH}`), planHash: HASH };
  assert.deepEqual(ceilingFrom({ ...listed, task: "3" }), { ceiling: SONNET, driven: true, escalation: OPUS_UP });
  assert.deepEqual(ceilingFrom({ ...listed, task: 7 }), { ceiling: SONNET, driven: true, escalation: OPUS_UP });
  assert.deepEqual(ceilingFrom({ ...listed, task: "4" }), { ceiling: SONNET, driven: true, escalation: null });
  assert.deepEqual(ceilingFrom({ ...listed, task: "3", planHash: "ffffffffffff" }), { ceiling: SONNET, driven: true, escalation: null });
  assert.deepEqual(ceilingFrom({ driveRow: row(`escalate=none@${HASH}`), planHash: HASH, task: "3" }), { ceiling: SONNET, driven: true, escalation: null });
  assert.deepEqual(ceilingFrom({ driveRow: row(), planHash: HASH, task: "3" }), { ceiling: SONNET, driven: true, escalation: null });
  assert.deepEqual(ceilingFrom({ driveRow: `manual chosen=x via=answer escalate=opus:3@${HASH}`, orchestrator: OPUS, planHash: HASH, task: "3" }), { ceiling: OPUS, driven: false, escalation: null });
});

test("ceilingFrom matches a listed task number exactly, never by prefix", () => {
  const listed = { driveRow: row(`escalate=opus:3,10@${HASH}`), planHash: HASH };
  assert.deepEqual(ceilingFrom({ ...listed, task: "3" }).escalation, OPUS_UP);
  assert.deepEqual(ceilingFrom({ ...listed, task: "10" }).escalation, OPUS_UP);
  for (const task of ["1", "03", "30", "100"]) assert.equal(ceilingFrom({ ...listed, task }).escalation, null, `task ${task}`);
});

test("ceilingFrom grants only a token family that ranks above the session's, whichever family above it", () => {
  const granted = (family, driveRow = row(`escalate=${family}:3@${HASH}`)) => ceilingFrom({ driveRow, planHash: HASH, task: "3" }).escalation;
  assert.equal(granted("haiku"), null, "below the session's family");
  assert.equal(granted("sonnet"), null, "the session's own family");
  assert.deepEqual(granted("opus"), OPUS_UP);
  assert.deepEqual(granted("fable"), { family: "fable", id: FABLE }, "a pool knob can name a family more than one above");
  assert.equal(granted("nova"), null, "a family the table cannot rank");
  const unranked = `auto model=${UNRANKED} effort=high opted=2026-11-29T10:00:00Z via=answer escalate=opus:3@${HASH}`;
  assert.deepEqual(granted("opus", unranked), OPUS_UP, "an unrankable session keeps the grant it always had");
});

test("an approved escalation lands on the approved family; a dispatch that does not escalate is unchanged", () => {
  const sonnetSession = { ceiling: SONNET, driven: true };
  assert.deepEqual(shape(role("implementer", { ...sonnetSession, facts: big, escalation: OPUS_UP })),
    [OPUS, "opus", "escalated", `model escalated:${OPUS} (auto: approved escalation on files=9)`]);
  assert.deepEqual(role("implementer", { ...sonnetSession, facts: quiet, escalation: OPUS_UP }), role("implementer", { ...sonnetSession, facts: quiet }));
  assert.deepEqual(shape(role("task-reviewer", { ...sonnetSession, facts: { stat: { lines: 900, files: 2 } }, escalation: OPUS_UP })),
    [OPUS, "opus", "escalated", `model escalated:${OPUS} (auto: approved escalation on lines=900)`]);
  assert.deepEqual(role("task-reviewer", { ...sonnetSession, facts: { stat: null }, escalation: OPUS_UP }), role("task-reviewer", { ...sonnetSession, facts: { stat: null } }));
  const haiku = { ceiling: HAIKU, driven: true };
  assert.deepEqual(shape(role("implementer", { ...haiku, facts: big, escalation: { family: "sonnet", id: SONNET } })),
    [SONNET, "sonnet", "escalated", `model escalated:${SONNET} (auto: approved escalation on files=9)`]);
  assert.equal(role("implementer", { ...haiku, facts: quiet, escalation: { family: "sonnet", id: SONNET } }).model, HAIKU);
  const opus = { ceiling: OPUS, driven: true };
  assert.equal(role("implementer", { ...opus, facts: big, escalation: { family: "fable", id: FABLE } }).model, FABLE);
  assert.equal(role("implementer", { ...opus, facts: quiet, escalation: { family: "fable", id: FABLE } }).model, SONNET);
});

test("a set knob escalates under the approved family only when its signals fire", () => {
  const pool = `${SONNET},${OPUS}`;
  const lifted = role("implementer", { ceiling: SONNET, driven: true, knob: pool, facts: big, escalation: OPUS_UP });
  assert.deepEqual(shape(lifted), [OPUS, "opus", "knob", `model ${OPUS} (pooled: rung 2/2)`]);
  const calm = role("implementer", { ceiling: SONNET, driven: true, knob: pool, facts: quiet, escalation: OPUS_UP });
  assert.deepEqual(calm, role("implementer", { ceiling: SONNET, driven: true, knob: pool, facts: quiet }));
  const capped = role("implementer", { ceiling: SONNET, driven: true, knob: pool, facts: big });
  assert.equal(capped.outcome, `model ${SONNET} (pooled: rung 2/2, clamped from ${OPUS})`);
});

test("an approved task whose dispatch does not escalate runs where it runs today, under a pin or a pool", () => {
  const sonnetSession = { ceiling: SONNET, driven: true, escalation: OPUS_UP };
  const pin = { ...sonnetSession, knob: OPUS };
  assert.deepEqual(shape(role("implementer", { ...pin, facts: quiet })), [SONNET, "sonnet", "knob", `model ${SONNET} (pinned, clamped from ${OPUS})`]);
  assert.deepEqual(role("implementer", { ...pin, facts: quiet }), role("implementer", { ceiling: SONNET, driven: true, knob: OPUS, facts: quiet }));
  assert.deepEqual(shape(role("implementer", { ...pin, facts: big })), [OPUS, "opus", "knob", `model ${OPUS} (pinned)`]);
  const calmPool = { ...sonnetSession, knob: `${OPUS},${FABLE}`, facts: quiet };
  assert.equal(role("implementer", calmPool).model, SONNET);
  assert.deepEqual(role("implementer", calmPool), role("implementer", { ceiling: SONNET, driven: true, knob: `${OPUS},${FABLE}`, facts: quiet }));
  assert.equal(role("implementer", { ...sonnetSession, knob: `${OPUS},${FABLE}`, facts: big }).model, OPUS);
  const reviewerPin = { ...sonnetSession, knob: OPUS };
  assert.equal(role("task-reviewer", { ...reviewerPin, facts: { stat: { lines: 10, files: 1 } } }).model, SONNET);
  assert.equal(role("task-reviewer", { ...reviewerPin, facts: { stat: { lines: 900, files: 1 } } }).model, OPUS);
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

test("describeEscalation names the approval for the driver log, or nothing when stale or absent", () => {
  assert.equal(describeEscalation({ driveRow: row(`escalate=opus:3,7@${HASH}`), planHash: HASH }), ", opus approved for tasks 3, 7");
  assert.equal(describeEscalation({ driveRow: row(`escalate=none@${HASH}`), planHash: HASH }), ", no escalation approved");
  assert.equal(describeEscalation({ driveRow: row(`escalate=opus:3@${HASH}`), planHash: "ffffffffffff" }), "");
  assert.equal(describeEscalation({ driveRow: row(), planHash: HASH }), "");
});
