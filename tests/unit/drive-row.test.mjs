import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { makeRepo, slowTier } from "./helpers.mjs";
import { gitToplevel, repoSlug } from "../../scripts/run-record.mjs";
import { rewriteCeiling, rowField, setAdvisor, setEscalate } from "../../scripts/drive-row.mjs";
import { ceilingFrom, describeEscalation, parseAdvisor, parseEscalateToken } from "../../scripts/model-policy.mjs";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../../scripts/drive-row.mjs", import.meta.url));
const HASH = "0123456789ab";
const ROW = `auto model=claude-opus-5-5 effort=high opted=2026-12-05T09:00:00Z via=answer escalate=fable:2@${HASH}~opus advisor=opus~opus`;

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
    advisor: parseAdvisor(row),
    tokenCeiling: parseEscalateToken(row)?.ceilingFamily,
    escalation: describeEscalation({ driveRow: row, planHash: HASH }),
  }, { ceiling: "claude-opus-5-5", advisor: "opus", tokenCeiling: "opus", escalation: ", no escalation approved" });
});

test("rewriteCeiling sets model= and effort= and clears every answer given under the old ceiling", slowTier(), () => {
  assert.equal(rewriteCeiling(ROW, { model: "claude-sonnet-5-5", effort: "medium" }),
    "auto model=claude-sonnet-5-5 effort=medium opted=2026-12-05T09:00:00Z via=answer");
  assert.equal(rewriteCeiling("auto model=claude-opus-5-5 opted=x via=knob", { model: "claude-sonnet-5-5", effort: "default" }),
    "auto model=claude-sonnet-5-5 effort=default opted=x via=knob");
});

test("setAdvisor and setEscalate replace their own field, or append it", slowTier(), () => {
  assert.equal(setAdvisor(ROW, "advisor=none~opus"), ROW.replace("advisor=opus~opus", "advisor=none~opus"));
  assert.equal(setAdvisor("auto model=m via=answer", "advisor=opus~unranked"), "auto model=m via=answer advisor=opus~unranked");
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
  write(ROW);
  const r = run("--ceiling", "claude-sonnet-5-5", "--effort", "high");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { ok: true, row: "auto model=claude-sonnet-5-5 effort=high opted=2026-12-05T09:00:00Z via=answer" });
  assert.equal(driveRow(), "auto model=claude-sonnet-5-5 effort=high opted=2026-12-05T09:00:00Z via=answer");
  assert.match(readFileSync(state, "utf8"), /^- stage: execution\n- drive: .*\n- run: 0123456789abcdef\n$/m);
  assert.equal(run("--escalate", `opus:3,7@${HASH}`).status, 0);
  assert.match(driveRow(), new RegExp(` escalate=opus:3,7@${HASH}~sonnet$`));
  assert.equal(run("--advisor", "opus").status, 0);
  assert.match(driveRow(), / advisor=opus~sonnet$/, "the answer is bound to the row's ceiling");
  for (const bad of [["--advisor", "haiku"], ["--advisor", "opus~sonnet"], ["--escalate", "opus:@x"], ["--ceiling", "claude-sonnet-5-5"], ["--effort", "high"], ["--advisor", "none", "--escalate", `none@${HASH}`], ["--ceiling", "claude-sonnet-5-5", "--effort", "loud"]]) {
    const b = run(...bad);
    assert.equal(b.status, 2, bad.join(" "));
    assert.match(b.stderr, /^drive-row: /);
  }
  write("manual chosen=2026-12-05T09:00:00Z via=answer");
  assert.equal(run("--advisor", "opus").status, 2);
});

test("--advisor-cap writes the run's used consultations plus N, and refuses none, no alias, a bad N or an uncountable run", () => {
  const root = makeRepo();
  const runs = makeTempDir("drive-row-runs-");
  const statePath = join(root, ".devcycle", "state.md");
  mkdirSync(dirname(statePath), { recursive: true });
  writeFileSync(statePath, ["# devcycle state", "- stage: execution", "- drive: auto model=claude-sonnet-5-5 effort=high opted=x via=answer", "- run: 0123456789abcdef", ""].join("\n"));
  const record = join(runs, repoSlug(gitToplevel(root)), "0123456789abcdef.jsonl");
  const rows = (...r) => {
    mkdirSync(dirname(record), { recursive: true });
    writeFileSync(record, r.map((x) => JSON.stringify(x)).join("\n") + "\n");
  };
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, "--state", statePath, ...args], { encoding: "utf8", env: { ...process.env, DEVCYCLE_RUNS_DIR: runs } });
  const driveRow = () => readFileSync(statePath, "utf8").match(/^- drive: (.*)$/m)[1];
  const ok = (...args) => {
    const r = run(...args);
    assert.equal(r.status, 0, `${args.join(" ")}: ${r.stderr}`);
  };
  ok("--advisor", "opus", "--advisor-cap", "5");
  assert.match(driveRow(), / advisor=opus:5~sonnet$/);
  assert.equal(parseAdvisor(driveRow()), "opus");
  rows({ kind: "drive", advisorCalls: 3, advisorCostUsd: 0.3 }, { kind: "drive", advisorCalls: 2, advisorCostUsd: 0.2 });
  ok("--advisor", "opus", "--advisor-cap", "4");
  assert.match(driveRow(), / advisor=opus:9~sonnet$/, "N more than the run already used");
  ok("--advisor", "opus");
  assert.match(driveRow(), / advisor=opus~sonnet$/, "an uncapped answer drops the cap");
  for (const bad of [["--advisor", "none", "--advisor-cap", "3"], ["--advisor-cap", "3"], ["--advisor", "opus", "--advisor-cap", "0"],
    ["--advisor", "opus", "--advisor-cap", "x"], ["--ceiling", "claude-opus-5-5", "--effort", "high", "--advisor-cap", "2"]]) {
    const b = run(...bad);
    assert.equal(b.status, 2, bad.join(" "));
    assert.match(b.stderr, /^drive-row: /);
  }
  rows({ kind: "drive", advisorCalls: 1, advisorCostUsd: 0.1 }, { kind: "drive", advisorCountUnknown: true });
  const unknown = run("--advisor", "opus", "--advisor-cap", "2");
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /^drive-row: the run's advisor consultations could not be counted/);
  assert.match(driveRow(), / advisor=opus~sonnet$/, "a refused answer leaves the row as it was");
});
