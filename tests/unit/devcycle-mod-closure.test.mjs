import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stopStands } from "../../hooks/lib/drive-start.mjs";
import { recordAnswers } from "../../src/execute/hold-answers.mjs";
import { appendLedgerLine } from "../../src/execute/task-ledger.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { slowTier, writeInto } from "./helpers.mjs";
import { ANSWERS_REL, LEDGER_REL } from "../../src/core/pure/devcycle-paths.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ENTRY = join(ROOT, "hooks", "devcycle-mod.mjs");
const SPECIFIER = /\b(?:import|export)\b[^;]*?\bfrom\s*["']([^"']+)["']|\bimport\s*["']([^"']+)["']/g;
const specifiers = (text) => [...text.matchAll(SPECIFIER)].map((m) => m[1] ?? m[2]);

// Every file the module's static imports reach: the module runs without Node, so each must too.
function closureOf(entry) {
  const seen = new Set();
  const walk = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const spec of specifiers(readFileSync(file, "utf8")))
      if (spec.startsWith("./") || spec.startsWith("../")) walk(resolve(dirname(file), spec));
  };
  walk(entry);
  return [...seen];
}

test("the hooks module's import closure is the node-free leaves and nothing else", () => {
  assert.deepEqual(closureOf(ENTRY).map((f) => relative(ROOT, f).replaceAll("\\", "/")).sort(), [
    "hooks/devcycle-mod.mjs", "hooks/lib/drive-start.mjs", "hooks/lib/file-url-path.mjs", "hooks/lib/row-format.mjs", "src/core/pure/depth-bands.mjs", "src/core/pure/devcycle-paths.mjs", "src/core/pure/drive-run.mjs", "src/core/pure/md-field-core.mjs", "src/core/pure/pricing.mjs", "src/core/pure/run-id.mjs", "src/core/pure/run-scope.mjs", "src/core/pure/stages.mjs", "src/core/pure/state-field.mjs", "src/core/pure/versions.mjs", "src/execute/drive-result-core.mjs", "src/execute/drive-row-core.mjs",
  ]);
});

test("no file in that closure imports a node: or bare specifier, calls require, imports dynamically, or reads process", () => {
  for (const file of closureOf(ENTRY)) {
    const at = relative(ROOT, file);
    const text = readFileSync(file, "utf8");
    for (const spec of specifiers(text))
      assert.ok(spec.startsWith("./") || spec.startsWith("../"), `${at} imports "${spec}" — only a relative ES import resolves without Node`);
    assert.doesNotMatch(text, /\brequire\s*\(/, `${at} calls require`);
    assert.doesNotMatch(text, /\bimport\s*\(/, `${at} imports dynamically`);
    assert.doesNotMatch(text, /(?<![\w$]|(?<!\.\.)\.)process\./, `${at} reads the Node process global`);
  }
});

// The module reads the recorded answers and the ledger without their Node writers, so this runs the writers.
test("what the answer recorder and the ledger writer write releases a needs-user stop", slowTier(), () => {
  const root = makeTempDir("devcycle-mod-closure-");
  recordAnswers(root, { toolUseId: "t", answers: { "Which library?": "the other one" } });
  writeInto(root, LEDGER_REL, "");
  appendLedgerLine(join(root, LEDGER_REL), { task: "2", event: "user-decision", outcome: "the other library", ref: ".devcycle/state.md" });
  const result = JSON.stringify({ outcome: "gate-stop", reason: "needs-user", task: "2", endedAt: "2000-01-01T00:00:00Z" });
  const [answers, ledger] = [ANSWERS_REL, LEDGER_REL].map((rel) => readFileSync(join(root, rel), "utf8"));
  assert.equal(stopStands({ result, request: null, answers, ledger }), false);
  assert.equal(stopStands({ result, request: null, answers, ledger: null }), true);
});

// The hooks module no longer asks the reset rule (its closure above omits reset-rule.mjs); the depth probe is its one caller.
test("the depth probe asks resetAnswer and does not restate the ceiling or the cost comparison", () => {
  const text = readFileSync(join(ROOT, "src/measure/depth-probe.mjs"), "utf8");
  assert.ok(specifiers(text).some((s) => s.endsWith("/reset-rule.mjs")), "src/measure/depth-probe.mjs does not import src/measure/reset-rule.mjs");
  assert.match(text, /\bresetAnswer\(/, "src/measure/depth-probe.mjs does not call resetAnswer");
  assert.doesNotMatch(text, /\bCEILING\s*\*|\b0\.35\b|carried\s*>=?\s*\w*resetCost/, "src/measure/depth-probe.mjs restates the rule");
});
