import test from "node:test";
import assert from "node:assert/strict";
import { atLeast, cmpSemver, compareVersions, SEMVER_RE } from "../../src/core/pure/versions.mjs";

test("cmpSemver orders by major, minor, patch", () => {
  assert.ok(cmpSemver("0.13.0", "0.12.9") > 0);
  assert.ok(cmpSemver("0.12.0", "0.12.1") < 0);
  assert.equal(cmpSemver("1.2.3", "1.2.3"), 0);
  assert.ok(cmpSemver("1.0.0", "0.99.99") > 0);
});

test("SEMVER_RE accepts x.y.z and rejects others", () => {
  assert.ok(SEMVER_RE.test("0.13.0"));
  assert.ok(!SEMVER_RE.test("v0.13.0"));
  assert.ok(!SEMVER_RE.test("0.13"));
});

test("compareVersions counts a missing part as 0 and orders a label that is no number as text", () => {
  assert.equal(compareVersions("1.2", "1.2.0"), 0);
  assert.ok(compareVersions("1.2.0.1", "1.2.0") > 0);
  assert.ok(compareVersions("unknown", "0.4.0") > 0);
});

test("atLeast reads the version a longer text starts with, and is false without one", () => {
  assert.equal(atLeast("2.1.354 (Claude Code)", [2, 1, 354]), true);
  assert.equal(atLeast("2.2.0", [2, 1, 354]), true);
  assert.equal(atLeast("2.1.353", [2, 1, 354]), false);
  for (const unread of [null, undefined, "", "v2.1.354"]) assert.equal(atLeast(unread, [2, 1, 354]), false, String(unread));
});
