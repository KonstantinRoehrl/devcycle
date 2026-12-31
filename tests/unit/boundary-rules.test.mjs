// scripts/boundary-rules.mjs: a fact src/core/ owns is stated there and nowhere else, and imports run
// one way. Planted files stand in for a copy or a wrong import; the last test holds the real tree.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { boundaryErrors, stageStatementErrors } from "../../scripts/boundary-rules.mjs";
import { runChecks } from "../../scripts/validate-checks.mjs";
import { makePluginFixture, writeInto } from "./helpers.mjs";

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

const SCHEMA = "tests/fixtures/run-record.schema.json";
const schemaText = () => readFileSync(join(REPO_ROOT, SCHEMA), "utf8");
const cycleStages = () => readFileSync(join(REPO_ROOT, "commands/cycle.md"), "utf8").match(/stage: <([a-z|-]+)>/)[1].split("|");

test("the run id pattern outside its owner is a copy, inside a longer pattern too", () => {
  for (const line of ["const ID = /^[0-9a-f]{16}$/;", "const HEAD = /^Run:\\s*([a-f0-9]{16})$/m;"])
    assert.deepEqual(errorsIn("scripts/x.mjs", line), copyOf("the run id pattern", "src/core/pure/run-id.mjs", "scripts/x.mjs"), line);
  assert.deepEqual(errorsIn("scripts/x.mjs", "const SHA = /^[0-9a-f]{40}$/;"), []);
});

test("a list of four stage names is a copy, three are not", () => {
  assert.deepEqual(errorsIn("hooks/x.mjs", "const S = new Set([", '  "planning", "execution",', '  "branch-review", "finish",', "]);"),
    copyOf("a list of stage names", "src/core/pure/stages.mjs", "hooks/x.mjs"));
  assert.deepEqual(errorsIn("hooks/x.mjs", 'const S = ["planning", "execution", "finish", "user"];'), []);
});

test("a script may not import a hook file, statically, on demand or through createRequire", () => {
  for (const line of ['import { a } from "../hooks/lib/a.mjs";', 'const a = await import("../hooks/lib/a.mjs");', 'const a = createRequire(import.meta.url)("../hooks/lib/a.mjs");'])
    assert.deepEqual(errorsIn("scripts/x.mjs", line), ["scripts/x.mjs:1: scripts/ may not import hooks/lib/a.mjs — move the shared part to src/core/"], line);
  assert.deepEqual(errorsIn("hooks/x.mjs", 'import { a } from "../scripts/a.mjs";'), []);
});

test("a stage enum that differs from its group is named with both lists: the cycle command's and each run-record row's", () => {
  assert.deepEqual(stageStatementErrors({ cycleStages: cycleStages(), schema: JSON.parse(schemaText()) }), []);
  const schema = JSON.parse(schemaText());
  const row = (kind) => schema.oneOf.find((s) => s.properties.kind.const === kind).properties;
  for (const [kind, key] of [["stage", "stage"], ["session", "stage"], ["session-end", "stage"], ["triage", "entryStage"], ["agent-cost", "stage"]])
    row(kind)[key].enum.pop();
  const errors = stageStatementErrors({ cycleStages: ["planning", "done"], schema });
  assert.match(errors[0], /^commands\/cycle\.md: its stage enum \[planning, done\] differs from src\/core\/pure\/stages\.mjs \[scoping, .*, done\]$/);
  assert.deepEqual(errors.slice(1).map((e) => e.match(/^tests\/fixtures\/run-record\.schema\.json: (\S+) \[/)?.[1]).sort(),
    ["agent-cost.stage", "session-end.stage", "session.stage", "stage.stage", "triage.entryStage"]);
});

test("check 45 compares the stage enums only in a tree that has the core's stage module", () => {
  const dir = makePluginFixture();
  writeInto(dir, SCHEMA, schemaText());
  writeInto(dir, "src/core/a.mjs", "export const a = 1;\n");
  assert.deepEqual(runChecks(dir, ["45"]).errors, []);
  writeInto(dir, "src/core/pure/stages.mjs", "export const S = 1;\n");
  assert.match(runChecks(dir, ["45"]).errors.join("\n"), /^commands\/cycle\.md: its stage enum \[/);
});

test("the run-record folder, the repo slug and the session hash outside the run store are copies", () => {
  const store = "src/core/run-store.mjs";
  assert.deepEqual(errorsIn("scripts/x.mjs", 'const DIR = join(homedir(), ".claude", "devcycle", "runs");'), copyOf("where run records live", store, "scripts/x.mjs"));
  for (const line of ["const slug = sha256(toplevel).slice(0, 8);", 'const h = createHash("sha256").update(sessionId).digest("hex");'])
    assert.deepEqual(errorsIn("hooks/x.mjs", line), copyOf("the repo slug or the session hash", store, "hooks/x.mjs"), line);
  assert.deepEqual(errorsIn("scripts/x.mjs", 'const L = join(homedir(), ".claude", "devcycle", "learnings");', "const d = sha256(text);"), []);
});

test("a helper that only collects every row is a copy of allRecords, one that picks rows is not", () => {
  for (const push of ["(row) => { rows.push(row); }", "(row) => void rows.push(row)"])
    assert.deepEqual(errorsIn("scripts/x.mjs", "const rows = [];", `eachRecord(file, ${push});`), copyOf("reading every row of a JSONL file", "src/core/jsonl.mjs", "scripts/x.mjs"), push);
  assert.deepEqual(errorsIn("scripts/x.mjs", "const rows = [];", 'eachRecord(file, (row) => { if (row.kind === "run") rows.push(row); });'), []);
});

test("a split-and-parse loop is a copy only in a file that reads run records", () => {
  const loop = ['const rows = readFileSync(path, "utf8").split("\\n").map((line) => JSON.parse(line));'];
  assert.deepEqual(errorsIn("hooks/x.mjs", "const path = recordPath(top, run);", ...loop), copyOf("reading a run record's lines", "src/core/run-store.mjs", "hooks/x.mjs", 2));
  assert.deepEqual(errorsIn("hooks/x.mjs", ...loop), []);
});

test("an import cycle is named as the path through it, an import on demand included", () => {
  const planted = (c) => boundaryErrors([
    { rel: "scripts/a.mjs", text: 'import { b } from "./b.mjs";\n' },
    { rel: "scripts/b.mjs", text: 'export const c = () => import("./c.mjs");\n' },
    { rel: "scripts/c.mjs", text: c },
  ]);
  assert.deepEqual(planted('import { a } from "./a.mjs";\n'), ["import cycle: scripts/a.mjs → scripts/b.mjs → scripts/c.mjs → scripts/a.mjs"]);
  assert.deepEqual(planted('import { join } from "node:path";\n'), []);
});

test("an exception nothing needs any more fails, so the table only shrinks", () => {
  assert.deepEqual(errorsIn("scripts/md-field.mjs", "export const x = 1;"),
    ["scripts/md-field.mjs: its exception for passing on core exports is no longer needed — remove it from scripts/boundary-rules.mjs"]);
});

test("the plugin's own code holds every rule", () => {
  assert.deepEqual(runChecks(REPO_ROOT, ["45"]).errors, []);
});
