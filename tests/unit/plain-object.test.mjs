// src/core/pure/plain-object.mjs: which parsed JSON values have named fields.
import test from "node:test";
import assert from "node:assert/strict";
import { isPlainObject } from "../../src/core/pure/plain-object.mjs";

test("only an object with named fields is one: null, a list and a bare value are not", () => {
  assert.deepEqual([{}, { a: 1 }].map(isPlainObject), [true, true]);
  for (const other of [null, undefined, [], "text", 1, true]) assert.equal(isPlainObject(other), false, String(other));
});
