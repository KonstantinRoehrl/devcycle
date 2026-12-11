import { test } from "node:test";
import assert from "node:assert/strict";
import { FRAMEWORKS, extractTestUnits } from "../../scripts/hygiene-test-units.mjs";
import { ROWS } from "./test-hygiene-fixture.mjs";

test("every framework row is sourced, and the rows are the pinned set", () => {
  assert.deepEqual(FRAMEWORKS.map((f) => f.id), ROWS.map((r) => r.id));
  for (const f of FRAMEWORKS) assert.ok(f.docs.length > 0 && f.docs.every((u) => u.startsWith("https://")), f.id);
});

for (const row of ROWS) {
  test(`${row.id}: one skipped, one hollow and one asserting test`, () => {
    const units = extractTestUnits(row.file, row.text).filter((u) => u.kind === "test");
    assert.deepEqual(units.map((u) => u.name), row.names);
    assert.ok(units.every((u) => u.framework === row.id), JSON.stringify(units.map((u) => u.framework)));
    const [skipped, hollow, asserts] = units;
    assert.ok(skipped.disabled, "the first test is disabled");
    assert.equal(skipped.disabled.reason, row.reason);
    assert.equal(skipped.disabled.conditional, false);
    assert.equal(hollow.disabled, null);
    assert.deepEqual(hollow.assertions, []);
    assert.equal(asserts.disabled, null);
    assert.ok(asserts.assertions.length > 0, "the asserting test has an assertion");
  });
}

test("a file matching no framework row has no units", () => {
  assert.deepEqual(extractTestUnits("src/add.rb", "def test_x; end\n"), []);
  assert.deepEqual(extractTestUnits("src/Plain.java", "public class Plain { void x() {} }\n"), []);
});

test("a disabled describe is a group unit carrying the marker", () => {
  const units = extractTestUnits("a.test.js", 'describe.skip("later", () => {\n  test("x", () => { expect(1).toBe(1); });\n});\n');
  const group = units.find((u) => u.kind === "group");
  assert.deepEqual([group.name, group.disabled.line], ["later", 1]);
  assert.equal(units.find((u) => u.kind === "test").group, "later");
});
