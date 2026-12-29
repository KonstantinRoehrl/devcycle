// scripts/plan-relations.mjs: what a plan task's own text says it takes away.
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertedPhrases, editedTexts, removedNames, sqlObjects } from "../../scripts/plan-relations.mjs";

test("removedNames reads the name a removal verb takes, never the place it is taken from", () => {
  for (const [line, names] of [
    ["Delete `a1`, `b1()` and the `c1` helper.", ["a1", "b1", "c1"]],
    ["In `lib.mjs`, rename `old1` to `new1`.", ["old1"]],
    ["Drop `export` from `kept1` and `kept2`.", ["export", "kept1", "kept2"]],
    ["Drop the `rating` field from `Clip`.", ["rating"]],
    ["Delete the tests of `rungFor`.", []],
    ["Delete `t1` (its `Clip(x)` no longer builds).", ["t1"]],
    ["Remove the block; `after1` stays.", []],
    ["`gone1`, removed by Task 2.", []],
  ]) assert.deepEqual([...removedNames(line)], names, line);
});

test("removedNames skips fences and `Red if` lines", () => {
  assert.deepEqual([...removedNames("```js\n// delete `a1`\n```\n- Red if: the change deletes `b1`\n- [ ] Delete `c1`.")], ["c1"]);
});

test("editedTexts takes quoted phrases beside an edit verb and a diff's old lines, never a command", () => {
  const block = [
    'Replace "one old sentence here" with "one new sentence here".', "The page says `an unrelated old phrase`.",
    "Change `node scripts/validate.mjs --all` and `short`.", "```diff", "-the old line of text", "+the new line of text", "```",
  ].join("\n");
  assert.deepEqual(editedTexts(block), ["one old sentence here", "one new sentence here", "the old line of text"]);
});

test("assertedPhrases unescapes strings and patterns and skips single words", () => {
  assert.deepEqual(assertedPhrases('assert.match(x, /ends\\. Then\\s+more text/); f("a plain old phrase", "word", \'it says so\');'),
    ["ends. Then more text", "a plain old phrase", "it says so"]);
});

test("sqlObjects splits callables from tables and names a policy's table", () => {
  const { callables, others } = sqlObjects("create or replace function public.do_it() ...; drop table if exists \"old_rows\";\ncreate policy \"read all\" on public.spots for select;\ngrant select on table cities to anon; grant execute on function other_fn(int) to anon");
  assert.deepEqual([...callables].sort(), ["do_it", "other_fn"]);
  assert.deepEqual([...others].sort(), ["cities", "old_rows", "spots"]);
});
