// scripts/plan-relations.mjs: what a plan task's own text says it takes away.
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertedPhrases, editedTexts, movedFiles, removedNames, sqlObjects } from "../../scripts/plan-relations.mjs";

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

test("removedNames ignores a negated removal, a removal someone else does and a name another verb takes", () => {
  for (const [line, names] of [
    ["Do not rename `parseClip`.", []],
    ["Do not just delete `a1`.", []],
    ["You do not need to remove `a1`.", []],
    ["This task does not delete `loadClips`.", []],
    ["Change the loader without removing `loadAll`.", []],
    ["Don't delete `a1`, `b1` or `c1`.", []],
    ["Never delete `a1` or rename `b1`; delete `c1`.", ["c1"]],
    ["When the user removes a clip, `onSelect` fires.", []],
    ["When the user removes `clip1`, nothing happens.", []],
    ["Add a drop zone and export `DropZone`.", []],
    ["Change the reader, deleting `depthNow` and importing `depthReading`.", ["depthNow"]],
    ["Delete `a1` but not `b1`, and keep `c1`.", ["a1"]],
    ["Delete `a1` without touching `b1`.", ["a1"]],
    ["This task removes `a1`; it also retires `b1`.", ["a1", "b1"]],
    ["- [ ] **Step 1:** Removes `a1`, the old `b1` helper and its `c1`.", ["a1", "b1", "c1"]],
    ["When you remove a clip, `onSelect` fires.", []],
    ["If `a1` is unused, delete the file walks and regex readers, `b1`.", ["b1"]],
    ["The panel pushes `a1`, drops its `b1`.", ["b1"]],
  ]) assert.deepEqual([...removedNames(line)], names, line);
});

test("removedNames reads a third-person removal by the code or a task, never by a person or in a clause on another time", () => {
  for (const [line, names] of [
    ["This step removes `loadAll`.", ["loadAll"]],
    ["The refactor removes `a1`.", ["a1"]],
    ["`src/lib.mjs` drops `oldName`.", ["oldName"]],
    ["The module removes `a1`.", ["a1"]],
    ["Task 3 removes `a1`.", ["a1"]],
    ["The new reader renames `a1` to `b1`.", ["a1"]],
    ["The signed-in user removes `clip1`.", []],
    ["An admin drops `clip1`.", []],
    ["`a1` stays until Task 8 removes `b1`.", []],
    ["When the panel removes `clip1`, nothing happens.", []],
  ]) assert.deepEqual([...removedNames(line)], names, line);
});

test("removedNames reads no removal in a third-person sentence that says what stays or how the code behaves", () => {
  for (const [line, names] of [
    ["Nothing removes `a1`.", []],
    ["Add a guard so nothing removes `a1`.", []],
    ["Nobody deletes `a1`.", []],
    ["Nothing else may remove `a1`.", []],
    ["No other caller drops `a1`.", []],
    ["No caller may delete `a1`.", []],
    ["None of the callers removes `a1`.", []],
    ["Assert that `reset()` drops `a1`.", []],
    ["Assert that the loader drops `a1`.", []],
    ["Check whether the reader removes `a1`.", []],
    ["Today `migrate()` removes `a1` on boot.", []],
    ["`migrate(db)` removes `a1`.", []],
    ["The `reset()` helper also drops `a1`.", []],
    ["The loader currently removes `a1`.", []],
    ["Today the loader removes `a1` on boot.", []],
    ["With no callers delete `a1`.", ["a1"]],
    ["No caller is left, so this step removes `a1`.", ["a1"]],
    ["Check that nothing imports it, then this step removes `a1`.", ["a1"]],
    ["Confirm that no test reads it and this step removes `a1`.", ["a1"]],
    ["Since it is currently unused this step removes `a1`.", ["a1"]],
    ["This step drops the call to `reset()` and removes `a1`.", ["a1"]],
    ["`reset()` is gone, so delete `a1`.", ["a1"]],
    ["Delete `reset()` and `a1`.", ["reset", "a1"]],
  ]) assert.deepEqual([...removedNames(line)], names, line);
});

test("removedNames of a file leaves out a name taken from another file or called a copy", () => {
  for (const [line, names] of [
    ["Delete `a1` from `src/lib.mjs`.", ["a1"]],
    ["Delete `a1` from the `lib.mjs` module.", ["a1"]],
    ["Delete `a1` from `use.mjs` and `./src/lib.mjs`.", ["a1"]],
    ["Delete the local `a1` copy in `src/lib.mjs`.", ["a1"]],
    ["Delete the local `a1`; delete `a1`.", ["a1"]],
    ["Delete `a1` from `Clip`.", ["a1"]],
    ["Delete `a1` as `use.mjs` does.", ["a1"]],
    ["Delete `a1` and drop the `b1` import in `use.mjs`.", ["a1"]],
    ["Delete `a1`, and in `use.mjs` update the caller.", ["a1"]],
    ["Delete `a1` in `src/use.mjs`.", []],
    ["Delete `a1`, `b1()` and the `c1` helper from `use.mjs`.", []],
    ["Delete the `a1` function in `use.mjs:12`.", []],
    ["- [ ] **Step 1:** In `use.mjs` and `other.mjs`, delete `a1`.", []],
    ["Delete the local `a1` and import the shared one.", []],
    ["Remove both `a1` copies.", []],
  ]) assert.deepEqual([...removedNames(line, "src/lib.mjs")], names, line);
});

test("removedNames of a file does not take the place of a name's import, call or copy elsewhere for the name's own", () => {
  for (const [line, names] of [
    ["Delete `a1` and its import in `src/use.mjs`.", ["a1"]],
    ["Delete `a1` and its imports from `use.mjs`.", ["a1"]],
    ["Delete `a1` and the call in `use.mjs`.", ["a1"]],
    ["Delete `a1`, its calls in `use.mjs`.", ["a1"]],
    ["Delete `a1` or its copy in `use.mjs`.", ["a1"]],
    ["Delete the `a1` helper and its export in `index.mjs`.", ["a1"]],
    ["Delete the `a1` function, and the import in `use.mjs`.", ["a1"]],
    ["Delete `a1` and `b1` and the calls in `use.mjs`.", ["a1", "b1"]],
    ["Delete the `a1` import and its call in `use.mjs`.", []],
    ["Delete the `a1` call and the import in `use.mjs`.", []],
    ["Delete the `a1` copy and its call in `use.mjs`.", []],
    ["Delete the unused import `a1` and its call in `use.mjs`.", []],
    ["Delete the local `a1` and its import in `use.mjs`.", []],
    ["In `use.mjs`, delete `a1` and its import.", []],
    ["Delete `a1` from `use.mjs` and its import in `other.mjs`.", []],
    ["Delete `a1` and the `b1` import in `use.mjs`.", []],
  ]) assert.deepEqual([...removedNames(line, "src/lib.mjs")], names, line);
});

test("editedTexts skips a text the line says not to change", () => {
  assert.deepEqual(editedTexts('Do not change "one old sentence here".'), []);
  assert.deepEqual(editedTexts('"one old sentence here" must not change.'), []);
  assert.deepEqual(editedTexts('Replace "one old sentence here" with "one new sentence here"; do not reword "a third sentence here".'),
    ["one old sentence here", "one new sentence here"]);
});

test("removedNames skips fences and `Red if` lines", () => {
  assert.deepEqual([...removedNames("```js\n// delete `a1`\n```\n- Red if: the change deletes `b1`\n- [ ] Delete `c1`.")], ["c1"]);
});

test("the relations read a line that only opens like a `Red if` line", () => {
  const line = '- Red if nobody looks, delete `oldName`, drop table old_rows and remove "one old sentence here".';
  assert.deepEqual([...removedNames(line)], ["oldName"]);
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
