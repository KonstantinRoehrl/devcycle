// src/core/pure/state-field.mjs: how a row of the state file reads as a word.
import test from "node:test";
import assert from "node:assert/strict";
import { isUnset, recordedPath, recordedValue, stateWord } from "../../src/core/pure/state-field.mjs";

const state = (value) => `# devcycle state\n- plan: ${value}\n- run: 00000000000000a1\n`;
const NO_ROW = "# devcycle state\n";

test("recordedValue is the row's first word, and null where the row names nothing", () => {
  assert.equal(recordedValue(state("docs/p.md (committed)"), "plan"), "docs/p.md");
  assert.equal(recordedValue(state("nonesuch.md"), "plan"), "nonesuch.md");
  for (const unset of ["none", "none — later", "<tbd>", ""]) assert.equal(recordedValue(state(unset), "plan"), null, unset);
  assert.equal(recordedValue(NO_ROW, "plan"), null);
});

test("stateWord keeps none and <tbd> as words, and is null only for a missing or blank row", () => {
  assert.equal(stateWord(state("feat/x (cut from dev at abc1234)"), "plan"), "feat/x");
  for (const word of ["none", "<tbd>"]) assert.equal(stateWord(state(word), "plan"), word);
  assert.equal(stateWord(state(""), "plan"), null);
  assert.equal(stateWord(NO_ROW, "plan"), null);
});

test("recordedPath also reads a word that starts with none as no path", () => {
  assert.equal(recordedPath(state("docs/p.md — note"), "plan"), "docs/p.md");
  for (const unset of ["none—nothing renders", "none,", "<tbd>", ""]) assert.equal(recordedPath(state(unset), "plan"), null, unset);
});

test("isUnset judges a whole value, so a path with a space in it is set", () => {
  for (const unset of [null, "", "none", "<tbd>"]) assert.equal(isUnset(unset), true, String(unset));
  assert.equal(isUnset("/work/my repo"), false);
});
