// src/core/pure/regex.mjs: a text used as a pattern matches itself and nothing else.
import test from "node:test";
import assert from "node:assert/strict";
import { escapeRegExp } from "../../src/core/pure/regex.mjs";

test("every character with a meaning in a pattern is escaped", () => {
  const text = "a.b*c+d?e^f$g{h}i(j)k|l[m]n\\o";
  assert.match(text, new RegExp(`^${escapeRegExp(text)}$`));
  assert.doesNotMatch("axb", new RegExp(`^${escapeRegExp("a.b")}$`));
});
