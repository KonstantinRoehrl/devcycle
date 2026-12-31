// scripts/boundary-rules.mjs: a fact src/core/ owns is stated there and nowhere else, and imports run
// one way. Planted files stand in for a copy or a wrong import; the last test holds the real tree.
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { boundaryErrors } from "../../scripts/boundary-rules.mjs";
import { runChecks } from "../../scripts/validate-checks.mjs";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const errorsIn = (rel, ...lines) => boundaryErrors([{ rel, text: `${lines.join("\n")}\n` }]);
const copyOf = (fact, owner, rel, line = 1) => [`${rel}:${line}: states ${fact} again — import it from ${owner}`];

test("each spelling of the plugin root path outside its owner is a copy, and the message names the owner", () => {
  const rootCopy = (rel, line) => copyOf("the plugin root path", "src/core/plugin-root.mjs", rel, line);
  for (const spelling of [
    'const ROOT = fileURLToPath(new URL("..", import.meta.url));',
    'const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");',
    "const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));",
  ]) assert.deepEqual(errorsIn("scripts/x.mjs", "", spelling), rootCopy("scripts/x.mjs", 2), spelling);
  assert.deepEqual(errorsIn("hooks/lib/x.mjs", 'const ROOT = fileURLToPath(new URL("../../", import.meta.url));'), rootCopy("hooks/lib/x.mjs"));
});

test("the owner itself, a comment naming a copy and a path to one file of the plugin are no copies", () => {
  assert.deepEqual(errorsIn("src/core/plugin-root.mjs", 'export const PLUGIN_ROOT = fileURLToPath(new URL("..", import.meta.url));'), []);
  assert.deepEqual(errorsIn("scripts/x.mjs", '// was fileURLToPath(new URL("..", import.meta.url))', 'const T = new URL("../references/t.json", import.meta.url);'), []);
});

test("src/core/ imports only itself, node: modules and the platform layer", () => {
  const allowed = ['import { join } from "node:path";', 'import platform from "../../workflows/lib/platform.js";', 'import { a } from "./a.mjs";'];
  assert.deepEqual(errorsIn("src/core/x.mjs", ...allowed), []);
  assert.deepEqual(errorsIn("src/core/x.mjs", ...allowed, 'import { b } from "../../scripts/b.mjs";', 'const c = await import("../../hooks/lib/c.mjs");'), [
    "src/core/x.mjs:4: src/core/ may import only src/core/, node: modules and workflows/lib/platform.js, not scripts/b.mjs",
    "src/core/x.mjs:5: src/core/ may import only src/core/, node: modules and workflows/lib/platform.js, not hooks/lib/c.mjs",
  ]);
});

test("src/core/pure/ imports only itself and uses no Node", () => {
  assert.deepEqual(errorsIn("src/core/pure/x.mjs", 'import { a } from "./a.mjs";', "export const processed = (row) => row.process;"), []);
  assert.deepEqual(errorsIn("src/core/pure/x.mjs", 'import { join } from "node:path";', 'import { a } from "../a.mjs";', "export const dir = process.env.HOME;"), [
    "src/core/pure/x.mjs:1: src/core/pure/ may import only src/core/pure/, not node:path",
    "src/core/pure/x.mjs:2: src/core/pure/ may import only src/core/pure/, not src/core/a.mjs",
    "src/core/pure/x.mjs:3: src/core/pure/ runs without Node, so it may not use process",
  ]);
});

test("a script that passes a core export on is named, whichever way it does it", () => {
  const passes = (names) => [`scripts/x.mjs:1: passes on ${names} from src/core/ — its importers take it from src/core/a.mjs`];
  assert.deepEqual(errorsIn("scripts/x.mjs", 'export { a, b as c } from "../src/core/a.mjs";'), passes("a, b"));
  assert.deepEqual(errorsIn("scripts/x.mjs", 'export * from "../src/core/a.mjs";'), passes("everything"));
  assert.deepEqual(errorsIn("scripts/x.mjs", 'import { a } from "../src/core/a.mjs"; export { a };'), passes("a"));
  assert.deepEqual(errorsIn("scripts/x.mjs", 'import { a } from "../src/core/a.mjs";', "export const b = a + 1;"), []);
});

test("an exception nothing needs any more fails, so the table only shrinks", () => {
  assert.deepEqual(errorsIn("scripts/md-field.mjs", "export const x = 1;"),
    ["scripts/md-field.mjs: its exception for passing on core exports is no longer needed — remove it from scripts/boundary-rules.mjs"]);
});

test("the plugin's own code holds every rule", () => {
  assert.deepEqual(runChecks(REPO_ROOT, ["45"]).errors, []);
});
