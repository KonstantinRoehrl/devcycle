import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stopStands } from "../../hooks/lib/drive-start.mjs";
import { STEP_ROLE } from "../../scripts/drive-progress.mjs";
import { recordAnswers } from "../../scripts/hold-answers.mjs";
import { appendLedgerLine } from "../../scripts/task-ledger.mjs";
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
    "hooks/devcycle-mod.mjs", "hooks/lib/drive-start.mjs", "hooks/lib/file-url-path.mjs", "hooks/lib/row-format.mjs", "scripts/depth-bands.mjs", "scripts/drive-result-core.mjs", "scripts/drive-row-core.mjs", "scripts/pricing.mjs", "src/core/pure/devcycle-paths.mjs", "src/core/pure/md-field-core.mjs", "src/core/pure/run-id.mjs", "src/core/pure/run-scope.mjs", "src/core/pure/stages.mjs", "src/core/pure/state-field.mjs",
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

// The module may import no node: module, so it repeats the writer's step-to-role map; this pins the two equal.
test("the hooks module's STEP_ROLE equals the one scripts/drive-progress.mjs writes the band with", slowTier(), () => {
  const literal = /^const STEP_ROLE = \{([^}]*)\};$/m.exec(readFileSync(ENTRY, "utf8"));
  assert.ok(literal, "hooks/devcycle-mod.mjs declares no single-line `const STEP_ROLE = { … };`");
  const copy = Object.fromEntries([...literal[1].matchAll(/(\w+):\s*"([^"]+)"/g)].map((m) => [m[1], m[2]]));
  assert.deepEqual(copy, STEP_ROLE);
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
  const text = readFileSync(join(ROOT, "scripts/depth-probe.mjs"), "utf8");
  assert.ok(specifiers(text).some((s) => s.endsWith("/reset-rule.mjs")), "scripts/depth-probe.mjs does not import scripts/reset-rule.mjs");
  assert.match(text, /\bresetAnswer\(/, "scripts/depth-probe.mjs does not call resetAnswer");
  assert.doesNotMatch(text, /\bCEILING\s*\*|\b0\.35\b|carried\s*>=?\s*\w*resetCost/, "scripts/depth-probe.mjs restates the rule");
});
