// scripts/boundary-rules.mjs: a fact src/core/ owns is stated there and nowhere else, and imports run
// one way. Planted files stand in for a copy or a wrong import; the last test holds the real tree.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { boundaryErrors, stageStatementErrors, withoutComments } from "../../scripts/boundary-rules.mjs";
import { runChecks } from "../../scripts/validate-checks.mjs";
import { writeInto } from "./helpers.mjs";
import { makePluginFixture } from "./plugin-tree-fixture.mjs";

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

const SCHEMA = "data/run-record.schema.json";
const schemaText = () => readFileSync(join(REPO_ROOT, SCHEMA), "utf8");
const cycleStages = () => readFileSync(join(REPO_ROOT, "commands/cycle.md"), "utf8").match(/stage: <([a-z|-]+)>/)[1].split("|");

test("the run id pattern outside its owner is a copy, inside a longer pattern too", () => {
  for (const line of ["const ID = /^[0-9a-f]{16}$/;", "const HEAD = /^run ([a-f0-9]{16})$/m;"])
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
  assert.deepEqual(errorsIn("src/plan/x.mjs", 'import { a } from "../../hooks/lib/a.mjs";'), ["src/plan/x.mjs:1: src/plan/ may not import hooks/lib/a.mjs — move the shared part to src/core/"]);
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
  assert.deepEqual(errors.slice(1).map((e) => e.match(/^data\/run-record\.schema\.json: (\S+) \[/)?.[1]).sort(),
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
    assert.deepEqual(errorsIn("scripts/x.mjs", "const rows = [];", `eachRecord(file, ${push});`), copyOf("reading every row of a JSONL file", "src/core/jsonl.mjs", "scripts/x.mjs", 2), push);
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

test("a state field's first word read by hand is a copy, a list field and a plan's field are not", () => {
  for (const line of [
    'const plan = field(text, "plan")?.split(/\\s+/)[0] ?? null;',
    'const plan = (field(text, "plan") ?? "").split(/\\s+/)[0];',
    'const plan = fieldText(text, "plan").split(/\\s+/)[0];',
    'const NONE = new Set(["none", "<tbd>", ""]);',
  ]) assert.deepEqual(errorsIn("scripts/x.mjs", line), copyOf("how a state field reads as a word", "src/core/pure/state-field.mjs", "scripts/x.mjs"), line);
  assert.deepEqual(errorsIn("scripts/x.mjs", 'const files = field(text, "files").split(",");', 'const kind = fieldValue(block, "Evidence").split(/\\s+/)[0];'), []);
});

test("a shared .devcycle/ file spelled out is a copy, a message that names one and any other file are not", () => {
  for (const line of [
    'const at = join(root, ".devcycle", "state.md");',
    'const at = join(root, ".devcycle/ledger.md");',
    'const at = join(devcycleDir, "ledger.md");',
    'const AT = ".devcycle/drive-progress.json";',
    'const AT = ".devcycle/answers.jsonl";',
    "const at = `${root}/.devcycle/state.md`;",
    "const at = `${devcycleDir}/state.md`;",
    "const at = `${dir}/ledger.md`;",
    "const at = `${dir}/drive-progress.json`;",
    "const at = `${dirname(statePath)}/answers.jsonl`;",
  ]) assert.deepEqual(errorsIn("hooks/x.mjs", line), copyOf("a shared file's name under .devcycle/", "src/core/pure/devcycle-paths.mjs", "hooks/x.mjs"), line);
  for (const line of [
    'throw new Error("--state <path to .devcycle/state.md> is required");',
    'const at = join(root, ".devcycle/ticket.md");',
    "const at = `${dir}/ticket.md`;",
    "const at = `${root}/.devcycle/dreaming/state.md`;",
    "const at = `${dir}/distilling-state.md`;",
    "const say = `write ${dir}/state.md first`;",
  ]) assert.deepEqual(errorsIn("hooks/x.mjs", line), [], line);
});

test("the values the driver, the hooks module and the reviewers' scripts share are copies outside their owners", () => {
  const run = ["how a drive run's progress reads", "src/core/pure/drive-run.mjs"];
  const reasons = ["the reasons a driven session stops with", "src/core/pure/drive-run.mjs"];
  const walk = ["how far up a state file is looked for", "src/core/pure/devcycle-paths.mjs"];
  const mark = ["where a verify walk is marked", "src/core/pure/devcycle-paths.mjs"];
  const scale = ["the severity scale", "src/core/pure/severities.mjs"];
  const cap = ["the retry cap", "src/core/pure/retry-cap.mjs"];
  for (const [[fact, owner], line] of [
    [run, 'const LIVE = new Set(["running", "waiting"]);'],
    [run, 'const ROLE = { implementing: "implementer", reviewing: "reviewer" };'],
    [run, "const SILENT_AFTER_MS = 120_000;"],
    [run, "const HEARTBEAT_MS = Number(process.env.BEAT) || 30_000;"],
    [reasons, 'const SETTLED = new Set(["knob-drift", "foreign-state"]);'],
    [walk, "const MAX_WALK = 64;"],
    [walk, "for (let i = 0; i < 64; i++) up();"],
    [mark, 'const MARKS = "verify-walk";'],
    [mark, "const at = join(dir, `.devcycle/verify-walk/${hash}.json`);"],
    [scale, 'const ORDER = ["low", "medium", "high", "critical"];'],
    [scale, "const ORDER = { critical: 0, high: 1, medium: 2, low: 3 };"],
    [cap, "const RETRY_CAP = 2;"],
  ]) assert.deepEqual(errorsIn("scripts/x.mjs", line), copyOf(fact, owner, "scripts/x.mjs"), line);
});

test("a dispatch's health states, an impact scale and the module that reads the marks are other facts", () => {
  assert.deepEqual(errorsIn("hooks/x.mjs", 'const LIVE = new Set(["running", "quiet"]);', 'const IMPACTS = new Set(["high", "medium", "low"]);',
    "const BLOCKING = /^(critical|high)$/;", 'const walk = await import("./lib/verify-walk.mjs");'), []);
});

test("a ledger's line form, its parsing and its committed tasks are copies outside the ledger module", () => {
  const owner = "src/core/ledger.mjs";
  for (const line of ["const LINE = /^- task=(\\S+) outcome=(.*?) ref=(\\S+)$/;", "const plan = /^Plan:\\s*`([^`]+)`/m.exec(text)?.[1];", "const RUN = new RegExp(`^Run:\\\\s*(${ID})`, \"m\");"])
    assert.deepEqual(errorsIn("scripts/x.mjs", line), copyOf("the form of a ledger's lines", owner, "scripts/x.mjs"), line);
  assert.deepEqual(errorsIn("scripts/x.mjs", 'const rows = text.split("\\n").map(parseLedgerLine).filter(Boolean);'), copyOf("reading a ledger's lines", owner, "scripts/x.mjs"));
  assert.deepEqual(errorsIn("scripts/x.mjs", 'const done = rows.filter((e) => e.event === "committed").map((e) => e.task);'), copyOf("which tasks a ledger shows as committed", owner, "scripts/x.mjs"));
  assert.deepEqual(errorsIn("scripts/x.mjs", "const LOG = /^session \\d+ · task=(\\S+) event=(\\S+) outcome=(.*)$/;", "const BRANCH = /^Branch:\\s*`([^`]+)`/m;",
    'const n = rows.filter((e) => e.event === "committed").length;'), []);
});

test("where Claude Code writes a transcript and how its text reads are copies outside the adapter", () => {
  const owner = "src/core/claude/transcripts.mjs";
  for (const [fact, line] of [
    ["where Claude Code writes transcripts", 'const dir = join(slugDir, sessionId, "subagents");'],
    ["where Claude Code writes transcripts", 'const dir = join(claudeConfigHome(env), "projects");'],
    ["an agent's sidecar file", 'const meta = file.replace(/\\.jsonl$/, ".meta.json");'],
    ["the text of a transcript's message", 'const text = content.filter((b) => b?.type === "text").map((b) => b.text).join("");'],
    ["the text of a transcript's message", 'const text = content.map((b) => b.text ?? "").join("");'],
  ]) assert.deepEqual(errorsIn("hooks/x.mjs", line), copyOf(fact, owner, "hooks/x.mjs"), line);
  assert.deepEqual(errorsIn("hooks/x.mjs", 'const home = env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");'),
    copyOf("where Claude Code keeps its configuration", "src/core/claude/config-home.mjs", "hooks/x.mjs"));
  assert.deepEqual(errorsIn("hooks/x.mjs", 'const who = lane.agent ? "subagents" : "sessions";', 'const n = content.filter((c) => c?.type === "tool_use").map((c) => c.id);'), []);
});

test("testing for a cost-state entry outside the adapter is a copy, naming it as a value is not", () => {
  for (const line of [
    'if (r.type === "cost-state" && typeof r.totalCostUSD === "number") usd = r.totalCostUSD;',
    "if (record?.type !== 'cost-state') return null;",
    'const { type } = record; if (type === "cost-state") read(record);',
    'const rows = records.filter((r) => "cost-state" === r.type);',
  ]) assert.deepEqual(errorsIn("scripts/x.mjs", line), copyOf("reading a cost-state entry", "src/core/claude/cost-state.mjs", "scripts/x.mjs"), line);
  assert.deepEqual(errorsIn("scripts/x.mjs", 'const usdSource = recorded ? "cost-state" : "legs-and-driver";',
    'if (o.usdSource === "cost-state") use(o);', '// a record.type === "cost-state" entry holds the total'), []);
});

test("starting git outside the runner is a copy, starting another program or naming git to a launcher is not", () => {
  for (const line of [
    'const r = spawnSync("git", ["-C", root, "status"], { encoding: "utf8" });',
    'const out = execFileSync(\n  "git", args);',
    'const out = execSync("git ls-files");',
    'const child = spawn("git", args);',
  ]) assert.deepEqual(errorsIn("scripts/x.mjs", line), copyOf("starting git", "src/core/git.mjs", "scripts/x.mjs"), line);
  assert.deepEqual(errorsIn("scripts/x.mjs", 'const r = spawnSync(process.execPath, ["git.mjs"]);', 'const top = exec("git", ["rev-parse"]);', 'spawnSync("gitleaks", []);'), []);
});

test("a launcher that defaults to one of node's and is handed git is a copy, one that is only injected is not", () => {
  for (const [signature, call] of [
    ["export function top(cwd, run = spawnSync) {", 'return run("git", ["-C", cwd]); }'],
    ["function list({ exec = execFileSync } = {}) {", 'return exec(\'git\', ["worktree", "list"]); }'],
    ["const top = ({ spawnSync: $run = spawnSync, cwd }) =>", '$run(\n  "git", ["-C", cwd]);'],
  ]) assert.deepEqual(errorsIn("scripts/x.mjs", signature, call), copyOf("starting git", "src/core/git.mjs", "scripts/x.mjs", 2), signature);
  for (const lines of [
    ["export function top(cwd, run) {", 'return run("git", ["-C", cwd]); }'],
    ["export function top(cwd, run = viaLayer) {", 'return run("git", ["-C", cwd]); }'],
    ["export function top(cwd, run = spawnSync) {", 'return run(process.execPath, ["git"]); }'],
    ["export function top(cwd, run = spawnSync) {", 'return other.run("git", []) ?? rerun("git", []); }'],
  ]) assert.deepEqual(errorsIn("scripts/x.mjs", ...lines), [], lines.join(" "));
});

test("the object test and the escape of a text inside a pattern are copies outside their owners", () => {
  const object = ["the test for a plain object", "src/core/pure/plain-object.mjs"];
  const escape = ["the escape of a text inside a pattern", "src/core/pure/regex.mjs"];
  for (const [[fact, owner], line] of [
    [object, 'const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);'],
    [object, 'if (typeof plugin.userConfig !== "object" || plugin.userConfig === null || Array.isArray(plugin.userConfig)) stop();'],
    [escape, 'const escape = (s) => s.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&");'],
  ]) assert.deepEqual(errorsIn("scripts/x.mjs", line), copyOf(fact, owner, "scripts/x.mjs"), line);
  assert.deepEqual(errorsIn("scripts/x.mjs", 'if (item && typeof item.input === "object") use(item);',
    'const glob = (text) => text.replace(/[.+^${}()|[\\]\\\\]/g, "\\\\$&").replaceAll("*", ".*");'), []);
});

test("a median and a version comparison are copies outside their owners, a half and a version inside a longer line are not", () => {
  const middle = ["how a median is taken", "src/core/pure/median.mjs"];
  const version = ["how a version number reads and compares", "src/core/pure/versions.mjs"];
  for (const [[fact, owner], line] of [
    [middle, "const mid = sorted.length >> 1;"],
    [middle, "const mid = Math.floor(sorted.length / 2);"],
    [version, String.raw`const VERSION = /^\d+\.\d+\.\d+$/;`],
    [version, 'const [major] = String(v).split(".").map(Number);'],
    [version, String.raw`const parts = v.match(/^(\d+)\.(\d+)\.(\d+)/);`],
  ]) assert.deepEqual(errorsIn("scripts/x.mjs", line), copyOf(fact, owner, "scripts/x.mjs"), line);
  assert.deepEqual(errorsIn("scripts/x.mjs", "const mid = (lo + hi + 1) >> 1;", String.raw`const HEADING = /^## \d+\.\d+\.\d+/;`, 'const [linter] = key.split(".");'), []);
});

test("a JSON file read by hand is a copy, a hook's input and a text parsed later are not", () => {
  for (const line of [
    'const plugin = JSON.parse(readFileSync(join(root, "plugin.json"), "utf8"));',
    'const plugin = JSON.parse(\n  await fs.readFile(path, "utf8"));',
  ]) assert.deepEqual(errorsIn("scripts/x.mjs", line), copyOf("reading a JSON file", "src/core/json-file.mjs", "scripts/x.mjs"), line);
  assert.deepEqual(errorsIn("hooks/x.mjs", 'const input = JSON.parse(readFileSync(0, "utf8") || "{}");', 'const rows = JSON.parse(stdout);'), []);
});

test("an exception nothing needs any more fails, so the table only shrinks", () => {
  const unneeded = (rel, what) => [`${rel}: its exception for ${what} is no longer needed — remove it from scripts/boundary-rules.mjs`];
  assert.deepEqual(errorsIn("scripts/dream.mjs", "export const x = 1;"), unneeded("scripts/dream.mjs", "stating a shared file's name under .devcycle/"));
  assert.deepEqual(errorsIn("scripts/perf-bench.mjs", "export const x = 1;"), unneeded("scripts/perf-bench.mjs", "importing hooks/devcycle-mod.mjs"));
});

test("an exception covers one import of one file, not every import that file makes", () => {
  assert.deepEqual(errorsIn("scripts/perf-bench.mjs", 'import { a } from "../hooks/devcycle-mod.mjs";', 'import { b } from "../hooks/lib/b.mjs";'),
    ["scripts/perf-bench.mjs:2: scripts/ may not import hooks/lib/b.mjs — move the shared part to src/core/"]);
});

const PLANTED_ID = "const ID = /^[0-9a-f]{16}$/;";
const planted = (line) => copyOf("the run id pattern", "src/core/pure/run-id.mjs", "scripts/x.mjs", line);

test("a comment opener inside a comment, a string, a template or a regex hides no code after it", () => {
  for (const opener of [
    "// records under docs/devcycle/* stay tracked",
    'const GLOB = "**/*.mjs";',
    "const GLOB = '/*';",
    "const GLOB = `${root}/*`;",
    "const GLOB = `a ${list.map((x) => `${x}/*`).join(\"}\")} /*`;",
    "const RE = /[/*]+/g;",
    "const RE = x.split(/\\/*/);",
    "if (x) /\\/*$/.test(x);",
    "const half = total / 2; // a/*",
    "export default /[/*]/;",
  ]) assert.deepEqual(errorsIn("scripts/x.mjs", opener, PLANTED_ID, "/* a real comment */"), planted(2), opener);
});

test("a comment is removed wherever it sits, and a quote or a slash in code opens none", () => {
  for (const line of [
    "const a = 1; // was /^[0-9a-f]{16}$/",
    "/* was /^[0-9a-f]{16}$/ */",
    "const s = `${a /* [0-9a-f]{16} */}`;",
    "const q = /[\"'`]/; // [0-9a-f]{16}",
    "const n = (a + b) / 2 / c; // [0-9a-f]{16}",
    "i++ / 2; /* [0-9a-f]{16} */",
    "return /'/.test(s); // [0-9a-f]{16}",
    "const n = mod.default / 2; // [0-9a-f]{16}",
  ]) assert.deepEqual(errorsIn("scripts/x.mjs", line), [], line);
});

const sourcesUnder = (dir) => readdirSync(join(REPO_ROOT, dir), { recursive: true })
  .filter((p) => /\.m?js$/.test(p)).map((p) => join(dir, p));
// A string, a template or a regular expression that closes on the line it opens on. A quote left over in
// what is kept before a cut means the cut sits inside one.
const LITERAL = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\[])+\//g;
const leavesQuoteOpen = (code) => /["'`]/.test(code.replace(LITERAL, ""));

// Where `kept` differs from `line`, the line has to open a comment outside every string: a same-line one
// is skipped over, any other has to be all that is left.
function onlyCommentsRemoved(line, kept) {
  for (let i = 0; i < line.length; i += 1) {
    if (kept[i] === line[i]) continue;
    if (leavesQuoteOpen(kept.slice(0, i))) return false;
    const closes = line.startsWith("/*", i) ? line.indexOf("*/", i + 2) : -1;
    if (closes !== -1) i = closes + 1;
    else return /^\s*(?:\/[/*]|$)/.test(line.slice(i));
  }
  return true;
}

// What a stripper that cannot tell a string from code keeps of a line.
const stripBlind = (line) => line.replace(/\/\*.*?\*\//g, (found) => " ".repeat(found.length)).replace(/\/[/*].*$/, "");

test("the check below accepts a removed comment and rejects a cut inside a string or a template", () => {
  const accepts = (line) => onlyCommentsRemoved(line, stripBlind(line));
  for (const line of [
    "const a = 1; // https://example.com",
    "const q = /[\"'`]/; // quotes",
    "const a = \"x\" + `y ${z}` + 'w'; /* \"v\" */ done();",
    "run(); /* don't */ go(); // why",
  ]) assert.equal(accepts(line), true, line);
  for (const line of [
    'const u = "https://example.com";',
    "const g = '**/*.mjs';",
    'const s = "/*" + x + "*/";',
    "const u = `https://example.com`;",
  ]) assert.equal(accepts(line), false, line);
});

test("in the plugin's own code, stripping comments takes no line of code away", () => {
  const lost = ["src", "scripts", "hooks", "workflows", "tests"].flatMap(sourcesUnder).flatMap((rel) => {
    const text = readFileSync(join(REPO_ROOT, rel), "utf8");
    const kept = withoutComments(text).split("\n");
    return text.split("\n").flatMap((line, i) => (/^\s*(?:$|\/\/|\/\*|\*|#!)/.test(line) ||
      (kept[i].trim() && onlyCommentsRemoved(line, kept[i])) ? [] : [`${rel}:${i + 1}`]));
  });
  assert.deepEqual(lost, []);
});

test("reading the state file's run and stage and testing both is a copy of the active-run rule", () => {
  const rule = "which state file names an active run";
  const copy = (rel, line) => copyOf(rule, "src/core/pure/run-scope.mjs", rel, line);
  const head = ['const run = field(state, "run");', 'const stage = field(state, "stage");'];
  for (const test of [
    "return RUN_ID.test(run ?? \"\") && ACTIVE_STAGES.includes(stage) ? { run, stage } : null;",
    "if (!ACTIVE_STAGES.includes(stage) || !RUN_ID.test(run)) return null;",
    "return RUN_ID.test(run ?? \"\") && STAGES.has(stage) ? { run, stage } : null;",
  ]) assert.deepEqual(errorsIn("hooks/x.mjs", ...head, test), copy("hooks/x.mjs", 3), test);
  assert.deepEqual(errorsIn("hooks/x.mjs", head[0], "if (!RUN_ID.test(run)) return null;", head[1], "return ACTIVE_STAGES.includes(stage) ? run : null;"),
    copy("hooks/x.mjs", 2));
  assert.deepEqual(errorsIn("hooks/x.mjs", 'return RUN_ID.test(field(s, "run") ?? "") && ACTIVE_STAGES.includes(field(s, "stage"));'),
    copy("hooks/x.mjs", 1));
  // The module src/core/pure/run-scope.mjs replaced, which states the run id and the stage list too.
  const replaced = [
    'export const STAGES = new Set(["scoping", "audit", "diagnosis", "brainstorm", "planning", "execution",',
    '  "branch-review", "on-device", "fast-path", "sweep", "finish", "maintain"]);',
    "export const RUN_ID = /^[0-9a-f]{16}$/;",
    "export function activeRun(stateText) {",
    ...head,
    '  return RUN_ID.test(run ?? "") && STAGES.has(stage) ? { run, stage } : null;',
    "}",
  ];
  assert.ok(errorsIn("hooks/x.mjs", ...replaced).includes(copy("hooks/x.mjs", 7)[0]));
  // Two argument checks are no statement of the rule, with no state file read or only its run.
  const checks = ["if (!RUN_ID.test(flags.run)) throw new UsageError(flags.run);",
    "if (!ACTIVE_STAGES.includes(flags.stage)) throw new UsageError(flags.stage);"];
  assert.deepEqual(errorsIn("scripts/x.mjs", ...checks), []);
  assert.deepEqual(errorsIn("scripts/x.mjs", head[0], ...checks), []);
  assert.deepEqual(errorsIn("scripts/x.mjs", "if (!RUN_ID.test(run) || !PLAN_GATE_STAGES.includes(stage)) return;"), []);
  assert.deepEqual(errorsIn("scripts/x.mjs", "const stages = ACTIVE_STAGES.filter((stage) => listed.includes(stage));"), []);
});

test("the other ordinary spellings of an owned fact are copies too", () => {
  const rows = (...lines) => errorsIn("scripts/x.mjs", "const rows = [];", ...lines);
  const collects = (line) => copyOf("reading every row of a JSONL file", "src/core/jsonl.mjs", "scripts/x.mjs", line);
  for (const call of [
    "eachRecord(file, (row) => rows.push(row));",
    "eachRecord(file, row => { rows.push(row); });",
    "eachRecord(join(dir, file), (row) => rows.push(row), { onDamaged });",
  ]) assert.deepEqual(rows(call), collects(2), call);
  assert.deepEqual(rows("for (const file of files) {", "  eachRecord(file, (row) => rows.push(row));", "}"), collects(3));
  assert.deepEqual(rows("eachRecord(file, (row) => rows.push(row.id));", "eachRecord(file, (row) => rows.push(pick(row)));"), []);

  for (const loop of [
    'text.split("\\n").filter(Boolean).map(JSON.parse);',
    "text.split(/\\n/).map((l) => JSON.parse(l));",
    'for (const l of text.split("\\n")) rows.push(JSON.parse(l.trim()));',
  ]) assert.deepEqual(errorsIn("hooks/x.mjs", "const text = readFileSync(recordPath(top, run));", loop),
    copyOf("reading a run record's lines", "src/core/run-store.mjs", "hooks/x.mjs", 2), loop);

  for (const dir of [
    "const DIR = `${homedir()}/.claude/devcycle/runs`;",
    'const DIR = homedir() + "/.claude/devcycle/runs";',
    'const DIR = join(homedir(), ".claude/devcycle", "runs");',
    'const DIR = join(homedir(), ".claude", "devcycle/runs");',
  ]) assert.deepEqual(errorsIn("scripts/x.mjs", dir), copyOf("where run records live", "src/core/run-store.mjs", "scripts/x.mjs"), dir);
  assert.deepEqual(errorsIn("scripts/x.mjs", 'const HINT = "rows go to ~/.claude/devcycle/runs";'), []);

  for (const root of [
    ['const ROOT = join(import.meta.dirname, "..");'],
    ["const ROOT = dirname(import.meta.dirname);"],
    ['const ROOT = new URL("..", import.meta.url)' + ".pathname;"],
    ["const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));", 'const ROOT = join(SCRIPT_DIR, "..");'],
    ["const HERE = import.meta.dirname;", 'const ROOT = resolve(HERE, "../..");'],
  ]) assert.deepEqual(errorsIn("scripts/x.mjs", ...root), copyOf("the plugin root path", "src/core/plugin-root.mjs", "scripts/x.mjs", root.length), root.join(" "));
  assert.deepEqual(errorsIn("scripts/x.mjs", "const SCRIPT_DIR = import.meta.dirname;", 'const F = join(SCRIPT_DIR, "redaction-hashes.txt");'), []);

  assert.deepEqual(errorsIn("scripts/x.mjs", "const RE = /^(planning|execution|finish|maintain)$/;"),
    copyOf("a list of stage names", "src/core/pure/stages.mjs", "scripts/x.mjs"));
  assert.deepEqual(errorsIn("scripts/x.mjs", "const RE = /^(planning|execution|finish|user)$/;"), []);

  const refused = ["scripts/x.mjs:1: scripts/ may not import hooks/lib/a.mjs — move the shared part to src/core/"];
  assert.deepEqual(errorsIn("scripts/x.mjs", "const a = await import(`../hooks/lib/a.mjs`);"), refused);
  assert.deepEqual(boundaryErrors([
    { rel: "scripts/a.mjs", text: "export const b = () => import(`./b.mjs`);\n" },
    { rel: "scripts/b.mjs", text: 'import { a } from "./a.mjs";\n' },
  ]), ["import cycle: scripts/a.mjs → scripts/b.mjs → scripts/a.mjs"]);
});

test("src/core/pure/ may not require, import on demand or use a Node global", () => {
  const found = (line) => errorsIn("src/core/pure/x.mjs", line);
  const noNode = (what) => [`src/core/pure/x.mjs:1: src/core/pure/ runs without Node, so it may not use ${what}`];
  for (const [line, what] of [
    ['const a = require("./a.mjs");', "require()"],
    ['const a = await import("./a.mjs");', "import()"],
    ["const a = await import(name);", "import()"],
    ["const b = Buffer.from(text);", "Buffer"],
    ["const d = __dirname;", "__dirname"],
    ["const d = import.meta.dirname;", "import.meta.dirname"],
    ["const e = `${process.env.HOME}`;", "process"],
    ["export const env = { ...process.env };", "process"],
    ["const argv = [...process.argv];", "process"],
    ["const rows = [...require(name)];", "require()"],
    ["const parts = [...import(name)];", "import()"],
    ["const bytes = [...Buffer.from(text)];", "Buffer"],
  ]) assert.deepEqual(found(line), noNode(what), line);
  for (const line of [
    'export const NAMES = { process: "a process", Buffer: 1 };',
    'export const HINT = "require(x), import(y), Buffer, __dirname and process";',
    "export const RE = /process|Buffer|__dirname/;",
    "export const kind = (row) => row.require(row.Buffer);",
  ]) assert.deepEqual(found(line), [], line);
});

test("legitimate code is not flagged: one split-off line and a table of rows per stage", () => {
  assert.deepEqual(errorsIn("scripts/x.mjs", 'import { hashSession } from "../src/core/run-store.mjs";',
    'const first = out.split("\\n")[0];', "const cfg = JSON.parse(raw);"), []);
  assert.deepEqual(errorsIn("scripts/x.mjs", "const path = recordPath(top, run);",
    'const first = out.split("\\n", 1)[0];', "const cfg = JSON.parse(raw);"), []);
  assert.deepEqual(errorsIn("scripts/x.mjs", 'const T = [{ s: "planning" }, { s: "execution" }, { s: "finish" }, { s: "maintain" }];'), []);
});

test("a schema row whose stage enum is gone differs from its group", () => {
  const schema = JSON.parse(schemaText());
  const rows = schema.oneOf.filter((row) => row.properties.stage);
  for (const row of rows) delete row.properties.stage.enum;
  const errors = stageStatementErrors({ cycleStages: cycleStages(), schema });
  assert.equal(errors.length, rows.length);
  assert.match(errors[0], /^data\/run-record\.schema\.json: session\.stage \[\] differs from /);
});

test("the plugin's own code holds every rule", () => {
  assert.deepEqual(runChecks(REPO_ROOT, ["45"]).errors, []);
});
