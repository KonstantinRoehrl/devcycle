import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { slowTier } from "./helpers.mjs";
import { drivesStage, rewriteCeiling, rowField, setEscalate, stagesOf, stageText } from "../../scripts/drive-row.mjs";
import { ceilingFrom, describeEscalation, parseEscalateToken } from "../../scripts/model-policy.mjs";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../../scripts/drive-row.mjs", import.meta.url));
const HASH = "0123456789ab";
const ROW = `auto model=claude-opus-5-5 effort=high opted=2026-12-05T09:00:00Z via=answer escalate=fable:2@${HASH}~opus advisor=opus~opus`;
const UNADVISED = ROW.replace(" advisor=opus~opus", "");

test("rowField reads one field of the row, never a field that merely ends in the key", slowTier(), () => {
  assert.equal(rowField(ROW, "model"), "claude-opus-5-5");
  assert.equal(rowField(ROW, "advisor"), "opus~opus");
  assert.equal(rowField(`auto xmodel=a model=b`, "model"), "b");
  assert.equal(rowField("auto opted=x", "advisor"), null);
});

test("the model policy reads each field of the row by rowField's rule, never one that merely ends in the key", slowTier(), () => {
  const row = `auto x-model=claude-haiku-4-5 model=claude-opus-5-5 x-advisor=sonnet advisor=opus~opus x-escalate=opus:1@${HASH}~haiku escalate=none@${HASH}~opus`;
  assert.deepEqual({
    ceiling: ceilingFrom({ driveRow: row, callerDriven: true }).ceiling,
    tokenCeiling: parseEscalateToken(row)?.ceilingFamily,
    escalation: describeEscalation({ driveRow: row, planHash: HASH }),
  }, { ceiling: "claude-opus-5-5", tokenCeiling: "opus", escalation: ", no escalation approved" });
});

test("rewriteCeiling sets model= and effort= and clears every answer given under the old ceiling", slowTier(), () => {
  assert.equal(rewriteCeiling(UNADVISED, { model: "claude-sonnet-5-5", effort: "medium" }),
    "auto model=claude-sonnet-5-5 effort=medium opted=2026-12-05T09:00:00Z via=answer");
  assert.equal(rewriteCeiling("auto model=claude-opus-5-5 opted=x via=knob", { model: "claude-sonnet-5-5", effort: "default" }),
    "auto model=claude-sonnet-5-5 effort=default opted=x via=knob");
});

test("setEscalate replaces its own field, or appends it", slowTier(), () => {
  const token = `escalate=none@${HASH}~opus`;
  assert.equal(setEscalate(ROW, token), ROW.replace(`escalate=fable:2@${HASH}~opus`, token));
  assert.equal(setEscalate("auto model=m via=answer", token), `auto model=m via=answer ${token}`);
});

test("the CLI rewrites only the state file's auto row, binding an escalation answer to the row's ceiling", () => {
  const dir = makeTempDir("drive-row-");
  const state = join(dir, "state.md");
  const write = (row) => writeFileSync(state, ["# devcycle state", "- stage: execution", `- drive: ${row}`, "- run: 0123456789abcdef", ""].join("\n"));
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, "--state", state, ...args], { encoding: "utf8" });
  const driveRow = () => readFileSync(state, "utf8").match(/^- drive: (.*)$/m)[1];
  write(UNADVISED);
  const r = run("--ceiling", "claude-sonnet-5-5", "--effort", "high");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { ok: true, row: "auto model=claude-sonnet-5-5 effort=high opted=2026-12-05T09:00:00Z via=answer" });
  assert.equal(driveRow(), "auto model=claude-sonnet-5-5 effort=high opted=2026-12-05T09:00:00Z via=answer");
  assert.match(readFileSync(state, "utf8"), /^- stage: execution\n- drive: .*\n- run: 0123456789abcdef\n$/m);
  assert.equal(run("--escalate", `opus:3,7@${HASH}`).status, 0);
  assert.match(driveRow(), new RegExp(` escalate=opus:3,7@${HASH}~sonnet$`));
  for (const bad of [["--escalate", "opus:@x"], ["--ceiling", "claude-sonnet-5-5"], ["--effort", "high"], ["--ceiling", "claude-sonnet-5-5", "--effort", "loud"]]) {
    const b = run(...bad);
    assert.equal(b.status, 2, bad.join(" "));
    assert.match(b.stderr, /^drive-row: /);
  }
  for (const gone of [["--advisor", "opus"], ["--advisor", "none"], ["--advisor-cap", "3"]]) {
    const refused = run(...gone);
    assert.equal(refused.status, 2, gone.join(" "));
    assert.match(refused.stderr, /^drive-row: /);
  }
  write(ROW);
  assert.equal(run("--escalate", `fable:3@${HASH}`).status, 0, "a leftover advisor= answer does not stop a rewrite");
  assert.match(driveRow(), new RegExp(` escalate=fable:3@${HASH}~opus`));
  write("manual chosen=2026-12-05T09:00:00Z via=answer");
  assert.equal(run("--escalate", `none@${HASH}`).status, 2);
});

const NOT_RENDERED = "none — on-device not applicable (docs only)";

test("a row without through= lets a driver run execution alone, whatever stage the cycle reached", slowTier(), () => {
  assert.deepEqual(stagesOf(UNADVISED), ["execution"]);
  assert.deepEqual(stagesOf(`${UNADVISED} through=merge`), ["execution"], "a value this version does not know widens nothing");
  assert.deepEqual(stagesOf(`${UNADVISED} through=constructor`), ["execution"]);
  assert.deepEqual([stagesOf("manual chosen=x via=answer through=finish"), stagesOf("automatic through=finish"), stagesOf(""), stagesOf(null)], [[], [], [], []]);
  for (const stage of ["branch-review", "finish", "on-device", "done", "planning"]) assert.equal(drivesStage(UNADVISED, stage, NOT_RENDERED), false, stage);
  assert.equal(drivesStage(UNADVISED, "execution", null), true);
});

test("through=finish adds the branch review, and finish only where the review recorded that nothing renders", slowTier(), () => {
  const row = `${UNADVISED} through=finish`;
  assert.deepEqual(stagesOf(row), ["execution", "branch-review", "finish"]);
  assert.deepEqual(["execution", "branch-review"].map((stage) => drivesStage(row, stage, "none")), [true, true]);
  assert.equal(drivesStage(row, "finish", NOT_RENDERED), true);
  for (const checklist of ["docs/checklists/x.md", "none", "none — trace found a rendered surface (page); on-device generates one", "", null])
    assert.equal(drivesStage(row, "finish", checklist), false, String(checklist));
  for (const stage of ["on-device", "done", "planning", null]) assert.equal(drivesStage(row, stage, NOT_RENDERED), false, String(stage));
});

test("a rewrite of the row keeps through=, and adds none to a row without it", slowTier(), () => {
  const next = { model: "claude-sonnet-5-5", effort: "high" };
  assert.equal(rowField(rewriteCeiling(`${UNADVISED} through=finish`, next), "through"), "finish");
  assert.equal(rowField(rewriteCeiling(UNADVISED, next), "through"), null);
});

test("stageText names a stage after the waves, with the review round once there is one", slowTier(), () => {
  assert.deepEqual([stageText("branch-review", 2), stageText("branch-review", 0), stageText("branch-review"), stageText("finish", 2)],
    ["branch review · round 2", "branch review", "branch review", "finish"]);
  assert.deepEqual([stageText("execution", 1), stageText(null), stageText("done")], [null, null, null]);
});
