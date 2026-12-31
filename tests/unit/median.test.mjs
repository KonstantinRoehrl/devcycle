// src/core/pure/median.mjs: three answers that differ on an empty list and on an even one.
import test from "node:test";
import assert from "node:assert/strict";
import { median, medianOrNull, upperMedian } from "../../src/core/pure/median.mjs";

test("an even list's median is the mean of its two middle values, and its upper median the larger one", () => {
  const values = [10, 2, 4, 1];
  assert.deepEqual([median(values), medianOrNull(values), upperMedian(values)], [3, 3, 4]);
  assert.deepEqual(values, [10, 2, 4, 1]);
});

test("an odd list's median is its middle value by number, whichever is asked for", () => {
  assert.deepEqual([median, medianOrNull, upperMedian].map((of) => of([100, 9, 10])), [10, 10, 10]);
});

test("nothing to take a median of is 0, or null where the caller asks to tell the two apart", () => {
  assert.deepEqual([median([]), medianOrNull([])], [0, null]);
});
