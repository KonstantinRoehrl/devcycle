import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { STEP_ROLE } from "../../scripts/drive-progress.mjs";
import { briefPathFor, continuationPathFor, roundFindingsPath } from "../../scripts/task-dispatch.mjs";
import { slowTier } from "./helpers.mjs";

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
    "hooks/devcycle-mod.mjs", "hooks/lib/file-url-path.mjs", "hooks/lib/row-format.mjs", "hooks/lib/run-scope.mjs", "scripts/advisor-cost-text.mjs", "scripts/depth-bands.mjs", "scripts/md-field-core.mjs", "scripts/pricing.mjs",
    "scripts/reset-rule.mjs",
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
    assert.doesNotMatch(text, /(?<![\w.$])process\./, `${at} reads the Node process global`);
  }
});

// The module may import no node: module, so it repeats the writer's step-to-role map; this pins the two equal.
test("the hooks module's STEP_ROLE equals the one scripts/drive-progress.mjs writes the band with", slowTier(), () => {
  const literal = /^const STEP_ROLE = \{([^}]*)\};$/m.exec(readFileSync(ENTRY, "utf8"));
  assert.ok(literal, "hooks/devcycle-mod.mjs declares no single-line `const STEP_ROLE = { … };`");
  const copy = Object.fromEntries([...literal[1].matchAll(/(\w+):\s*"([^"]+)"/g)].map((m) => [m[1], m[2]]));
  assert.deepEqual(copy, STEP_ROLE);
});

// The same for the files an agent owes: writing one is not its first edit.
test("the hooks module's OWED_WRITE matches the continuation, report and findings paths the task scripts use, and nothing else", () => {
  const literal = /^const OWED_WRITE = \/(.+)\/;$/m.exec(readFileSync(ENTRY, "utf8"));
  assert.ok(literal, "hooks/devcycle-mod.mjs declares no single-line `const OWED_WRITE = /…/;`");
  const owed = new RegExp(literal[1]);
  for (const rel of [continuationPathFor(briefPathFor("3", "implementer", 0)), continuationPathFor(briefPathFor("3", "implementer", 2)),
    ".devcycle/reports/3.md", roundFindingsPath("3", 1)]) assert.match(`/repo/${rel}`, owed);
  for (const path of ["/repo/scripts/a.mjs", "/repo/docs/reports/a.md", `/repo/${briefPathFor("3", "implementer", 0)}`, "/repo/.devcycle/state.md"])
    assert.doesNotMatch(path, owed);
});

// Acceptance 1 of docs/superpowers/specs/2026-12-03-cost-based-reset-design.md: one rule, asked by both.
test("the limiter and the depth probe both ask resetAnswer, and neither restates the ceiling or the cost comparison", () => {
  for (const at of ["hooks/devcycle-mod.mjs", "scripts/depth-probe.mjs"]) {
    const text = readFileSync(join(ROOT, at), "utf8");
    assert.ok(specifiers(text).some((s) => s.endsWith("/reset-rule.mjs")), `${at} does not import scripts/reset-rule.mjs`);
    assert.match(text, /\bresetAnswer\(/, `${at} does not call resetAnswer`);
    assert.doesNotMatch(text, /\bCEILING\s*\*|\b0\.35\b|carried\s*>=?\s*\w*resetCost/, `${at} restates the rule`);
  }
});
