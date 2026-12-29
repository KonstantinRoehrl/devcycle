// scripts/plan-relations.mjs: what a plan task's own text says it takes away.
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertedPhrases, editedTexts, movedFiles, removedNames, sqlObjects } from "../../scripts/plan-relations.mjs";

// Each row: a task's text, the names it states are removed from src/lib.mjs, the names it only mentions.
const readsRemovals = (rows) => {
  for (const [block, stated, mentioned] of rows) {
    const read = removedNames(block, "src/lib.mjs");
    assert.deepEqual([[...read.stated], [...read.mentioned]], [stated, mentioned], block);
  }
};

test("removedNames states the names a plain imperative step takes out of the file", () => {
  readsRemovals([
    ["Delete `a1`, `b1()` and the `c1` helper.", ["a1", "b1", "c1"], []],
    ["Remove both `a1` and `b1`.", ["a1", "b1"], []],
    ["Retire the `a1` constant, the `b1` type, and `c1`!", ["a1", "b1", "c1"], []],
    ["- [ ] **Step 3: Delete `a1`**", ["a1"], []],
    ["### Task 2: Drop the `a1` export.", ["a1"], []],
    ["2. Rename `a1` to `b1` in `lib.mjs`.", ["a1"], []],
    ["In `src/lib.mjs`, delete `a1`.", ["a1"], []],
    ["Delete `a1` from `use.mjs` and `./src/lib.mjs:12`.", ["a1"], []],
    ["Keep `z1`; delete `a1`.", ["a1"], []],
    ["Delete `a1` in `src/use.mjs`.", [], []],
    ["In `use.mjs` and `other.mjs`, delete `a1`.", [], []],
    ["Delete `a1` from `other-lib.mjs`.", [], []],
  ]);
});

test("removedNames only mentions the names of any other sentence with a removal verb", () => {
  readsRemovals([
    ["Replacing `load()` also removes `oldName`.", [], ["load", "oldName"]],
    ["Check that no caller is left since this commit removes `oldName`.", [], ["oldName"]],
    ["This step currently removes `oldName`.", [], ["oldName"]],
    ["Delete the `writeInto` and `other` imports and the calls in `tests/unit/z.test.mjs`.", [], ["writeInto", "other"]],
    ["Delete `oldName` and its definition in `src/other.mjs`.", [], ["oldName"]],
    ["Delete the local `a1` copy in `src/lib.mjs`.", [], ["a1"]],
    ["Delete `a1` from `Clip`.", [], ["a1", "Clip"]],
    ["Delete `a1` from `docs/guide.md`.", [], ["a1"]],
    ["Do not delete `a1`; nothing removes `b1`.", [], ["a1", "b1"]],
    ["The loader is unused, so we\ndelete `a1`.", [], ["a1"]],
    ["Run it, e.g. delete `a1`.", [], ["a1"]],
  ]);
});

test("removedNames reads nothing without a present-tense removal verb, in a fence or on a `Red if` line", () => {
  readsRemovals([
    ["`a1`, removed by Task 2.", [], []],
    ["`a1` goes away.", [], []],
    ["Call `remove()` on `a1`.", [], []],
    ["```js\n// delete `a1`\n```\n- Red if: the change deletes `b1`\n- [ ] Delete `c1`.", ["c1"], []],
  ]);
});

test("editedTexts skips a text the line says not to change", () => {
  assert.deepEqual(editedTexts('Do not change "one old sentence here".'), []);
  assert.deepEqual(editedTexts('"one old sentence here" must not change.'), []);
  assert.deepEqual(editedTexts('Replace "one old sentence here" with "one new sentence here"; do not reword "a third sentence here".'),
    ["one old sentence here", "one new sentence here"]);
});

test("the relations read a line that only opens like a `Red if` line", () => {
  const line = '- Red if nobody looks, delete `oldName`, drop table old_rows and remove "one old sentence here".';
  assert.deepEqual([...removedNames(line, "src/lib.mjs").mentioned], ["oldName"]);
  assert.deepEqual(editedTexts(line), ["one old sentence here"]);
  assert.deepEqual([...sqlObjects(line).others], ["old_rows"]);
});

test("editedTexts takes quoted phrases beside an edit verb and a diff's old lines, never a command", () => {
  const block = [
    'Replace "one old sentence here" with "one new sentence here".', "The page says `an unrelated old phrase`.",
    "Change `node scripts/validate.mjs --all` and `short`.", "```diff", "-the old line of text", "+the new line of text", "```",
  ].join("\n");
  assert.deepEqual(editedTexts(block), ["one old sentence here", "one new sentence here", "the old line of text"]);
});

test("a command word counts only as a whole word, never as the start of a prose word", () => {
  for (const text of [
    "should stop at the first error", "shows every error at once", "shared context is dropped", "nodes are merged in order",
    "ghost entries stay listed", "cdn assets are cached", "gitignored files stay listed", "make sure every error is listed",
  ]) {
    assert.deepEqual(editedTexts(`Replace "${text}" with "x".`), [text], text);
    assert.deepEqual(assertedPhrases(`it("${text}", run);`), [text], text);
  }
  for (const command of ["sh -c 'exit 1'", "gh pr create --fill", "cd scripts && ls", "CI=1 git status --short", "#!/usr/bin/env node"])
    assert.deepEqual(editedTexts(`Change \`${command}\`.`), [], command);
});

test("assertedPhrases unescapes strings and patterns and skips single words", () => {
  assert.deepEqual(assertedPhrases('assert.match(x, /ends\\. Then\\s+more text/); f("a plain old phrase", "word", \'it says so\');'),
    ["ends. Then more text", "a plain old phrase", "it says so"]);
});

test("assertedPhrases reads template literals and keeps the quoted phrases inside one", () => {
  assert.deepEqual(assertedPhrases("x.includes(`the gate stops here`); y.includes(`it names ${file} and then stops`);"),
    ["the gate stops here", "and then stops"]);
  assert.deepEqual(assertedPhrases("// a stray ` in a comment\nx.includes(`run \"one quoted phrase\" now`);"),
    ["one quoted phrase", 'run "one quoted phrase" now']);
});

test("sqlObjects splits callables from tables and names a policy's table", () => {
  const { callables, others } = sqlObjects("create or replace function public.do_it() ...; drop table if exists \"old_rows\";\ncreate policy \"read all\" on public.spots for select;\ngrant select on table cities to anon; grant execute on function other_fn(int) to anon");
  assert.deepEqual([...callables].sort(), ["do_it", "other_fn"]);
  assert.deepEqual([...others].sort(), ["cities", "old_rows", "spots"]);
});

test("movedFiles takes a move word only from a sentence that speaks of files or names the path", () => {
  const paths = new Map([["README.md", ["README.md"]], ["thing.ts", ["src/old/thing.ts"]]]);
  const moves = (to, text) => movedFiles(`**Files:**\n- Create: \`${to}\`\n\n${text}`, paths).map(({ from }) => from);
  for (const text of [
    "When the user moves the slider, save the value.", "Rename the `volume` prop.",
    "When the user moves the slider, save the value. The file then holds it.", "Rename the `profile` field.",
  ]) assert.deepEqual(moves("docs/guide/README.md", text), [], text);
  for (const text of [
    "Move the file into its new folder.", "Both directories are renamed.", "Run `mv` for each entry of the table.",
    "The readme moves: `README.md` goes under the docs.", "Move everything under `guide/`.",
  ]) assert.deepEqual(moves("docs/guide/README.md", text), ["README.md"], text);
  assert.deepEqual(moves("src/new/thing.ts", "Move what `old/` holds."), ["src/old/thing.ts"]);
});

test("movedFiles reads a move told by its object, by a folder without a slash or by an mv in a fence", () => {
  const paths = new Map([["thing.ts", ["src/old/thing.ts"]]]);
  const moves = (to, text) => movedFiles(`**Files:**\n- Create: \`${to}\`\n\n${text}`, paths).map(({ from }) => from);
  const fence = (command, info = "bash") => `- [ ] Move it:\n\n\`\`\`${info}\n${command}\n\`\`\`\n`;
  for (const [to, text] of [
    ["src/shared/thing.ts", "Move the component to `src/shared`."],
    ["src/shared/thing.ts", "Move `thing` into the shared package."],
    ["src/new/thing.ts", "- [ ] Move `Thing` into `src/new`."],
    ["src/new/thing.ts", "Move both hooks into `src/new`."],
    ["src/new/thing.ts", "Move the component to its new home."],
    ["src/new/thing.ts", "Rename the module. Its new path is `src/new/thing.ts`."],
    ["src/new/thing.ts", fence("git mv src/old/thing.ts src/new/thing.ts")],
    ["src/new/thing.ts", fence("mkdir -p src/new && git mv -f src/old/thing.ts src/new/")],
  ]) assert.deepEqual(moves(to, text), ["src/old/thing.ts"], text);
  for (const text of [
    "Do not rename the module.", "When the user moves the component, save its place.", "Rename the component prop.",
    "Rename the module's export.", "Rename the `thing` field.",
    fence("git mv src/old/other.ts src/new/other.ts"), fence("mv src/old/thing.ts /tmp/thing.bak"),
  ]) assert.deepEqual(moves("src/new/thing.ts", text), [], text);
});
