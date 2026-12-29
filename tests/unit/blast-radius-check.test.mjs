import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, realpathSync, symlinkSync } from "node:fs";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { CODE_EXT, referenceToken, stemOf, namesFile, namesByStem, quotedPathStemRe, pairedStem } from "../../scripts/blast-radius-check.mjs";
import { SOURCE_EXTENSIONS } from "../../scripts/hygiene-scanners.mjs";

const SCRIPT = join(process.cwd(), "scripts/blast-radius-check.mjs");

function makeRepo(files) {
  const dir = realpathSync(makeTempDir("brc-"));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

function run(planText, repo) {
  const plan = join(repo, "plan.md");
  writeFileSync(plan, planText);
  const r = spawnSync("node", [SCRIPT, plan, repo], { encoding: "utf8" });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

const PLAN = `# Plan
### Task 1: Change widget
**Files:**
- Modify: \`src/widget.mjs\`
## Dispatch Map
- Wave 1: Task 1
`;

test("hard-fails when an unlisted TEST file references the changed file", () => {
  const repo = makeRepo({
    "src/widget.mjs": "export function widget() {}",
    "tests/unit/widget.test.mjs": "import { widget } from '../../src/widget.mjs';",
  });
  const r = run(PLAN, repo);
  assert.equal(r.code, 1);
  assert.match(r.out, /widget\.test\.mjs.*references/s);
});

test("hard-fails when only a non-test file references the changed file", () => {
  const repo = makeRepo({
    "src/widget.mjs": "export function widget() {}",
    "src/consumer.mjs": "import { widget } from './widget.mjs';",
  });
  const r = run(PLAN, repo);
  assert.equal(r.code, 1);
  assert.match(r.out, /consumer\.mjs \(non-test\) references.*widget/s);
});

test("passes when the referencing test file is already in a Files block", () => {
  const plan = PLAN.replace("- Modify: `src/widget.mjs`", "- Modify: `src/widget.mjs`\n- Test: `tests/unit/widget.test.mjs`");
  const repo = makeRepo({
    "src/widget.mjs": "export function widget() {}",
    "tests/unit/widget.test.mjs": "import { widget } from '../../src/widget.mjs';",
  });
  const r = run(plan, repo);
  assert.equal(r.code, 0);
  assert.match(r.out, /ok/);
});

test("a plan with no task headings is an error, not an ok", () => {
  const repo = makeRepo({ "src/widget.mjs": "export const a = 1;\n" });
  const { code, out } = run("# Prose only, no tasks\n", repo);
  assert.equal(code, 1);
  assert.match(out, /no "### Task N" blocks found/);
});

test("a plan whose tasks carry no **Files:** block is an error, not an ok", () => {
  const repo = makeRepo({ "src/widget.mjs": "export const a = 1;\n" });
  const { code, out } = run(
    "# Plan\n### Task 1: No files block\n**Interfaces:** none\n## Dispatch Map\n- Wave 1: Task 1\n",
    repo,
  );
  assert.equal(code, 1);
  assert.match(out, /no "\*\*Files:\*\*" blocks found/);
});

const INLINE_PLAN = `# Plan
### Task 1: Change widget
**Files:** Modify \`src/widget.mjs\`, Test: \`tests/unit/widget.test.mjs\`
## Dispatch Map
- Wave 1: Task 1
`;

test("a Files field written inline on its own label line is read, not reported as missing", () => {
  const repo = makeRepo({
    "src/widget.mjs": "export function widget() {}",
    "tests/unit/widget.test.mjs": "import { widget } from '../../src/widget.mjs';",
  });
  const r = run(INLINE_PLAN, repo);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /ok/);
});

test("an unlisted test consumer is still a hard failure when the Files field is inline", () => {
  const repo = makeRepo({
    "src/widget.mjs": "export function widget() {}",
    "tests/unit/widget.test.mjs": "import { widget } from '../../src/widget.mjs';",
  });
  const r = run("# Plan\n### Task 1: Change widget\n**Files:** Modify `src/widget.mjs`\n## Dispatch Map\n- Wave 1: Task 1\n", repo);
  assert.equal(r.code, 1);
  assert.match(r.out, /widget\.test\.mjs.*references/s);
});

// The two pre-flight gates read the same taskFileMap, so a plan whose blocks say "none" must send
// the plan author to one repair, not two: blast-radius-check used to report the blocks missing for
// a plan that had written them, while wave-disjointness-check reported them present but empty.
const WAVE_SCRIPT = join(process.cwd(), "scripts/wave-disjointness-check.mjs");
const NO_FILES_DECLARED_PLAN =
  "# Plan\n### Task 1: Declares nothing\n**Files:** none\n\n### Task 2: Also nothing\n**Files:** none\n\n## Dispatch Map\n- Wave 1: Task 1, Task 2\n";

test('a plan whose **Files:** blocks are present but declare no file says so, not "blocks found"', () => {
  const repo = makeRepo({ "src/widget.mjs": "export const a = 1;\n" });
  const { code, out } = run(NO_FILES_DECLARED_PLAN, repo);
  assert.equal(code, 1);
  assert.match(out, /"\*\*Files:\*\*" blocks are present but empty/);
  assert.doesNotMatch(out, /no "\*\*Files:\*\*" blocks found/);
});

test("both gates give the same diagnosis for a plan that declares no file", () => {
  const repo = makeRepo({ "src/widget.mjs": "export const a = 1;\n" });
  const plan = join(repo, "plan.md");
  writeFileSync(plan, NO_FILES_DECLARED_PLAN);
  const blast = spawnSync("node", [SCRIPT, plan, repo], { encoding: "utf8" });
  const wave = spawnSync("node", [WAVE_SCRIPT, plan], { encoding: "utf8" });
  assert.equal(blast.status, 1);
  assert.equal(wave.status, 1);
  const diagnosis = (r) => r.stderr.trim().split("\n").pop().replace(/^\S+-check: /, "");
  assert.equal(diagnosis(blast), diagnosis(wave));
});

// F55: the matcher used to key on the extension-stripped basename ("config", not "config.md"),
// so any file merely containing the word matched -- a false-positive flood. It also walked
// .worktrees, and offered no way for a planner to acknowledge a referencing-but-unaffected test.
function planChanging(changedFile, { override, trailingOverride } = {}) {
  const overrideLine = override ? `\n${override}` : "";
  const trailingSection = trailingOverride ? `\n## Blast-radius overrides\n${trailingOverride}\n` : "";
  return `# Plan
### Task 1: Change ${changedFile}
**Files:**
- Modify: \`${changedFile}\`${overrideLine}
## Dispatch Map
- Wave 1: Task 1
${trailingSection}`;
}

test("matcher fires on a path-shaped reference to the changed file", () => {
  const repo = makeRepo({
    "references/config.md": "# config\n",
    "tests/unit/thing.test.mjs": 'import x from "../references/config.md";\n',
  });
  const { code, out } = run(planChanging("references/config.md"), repo);
  assert.equal(code, 1);
  assert.match(out, /config\.md/);
});

test("a per-task override with a reason clears the hard-fail", () => {
  const plan = planChanging("references/config.md", {
    override: "- Blast-radius override: references/config.md — referenced only in a fixture string",
  });
  const repo = makeRepo({
    "references/config.md": "# config\n",
    "tests/unit/thing.test.mjs": '"../references/config.md"',
  });
  const { code, out } = run(plan, repo);
  assert.equal(code, 0, out);
  assert.match(out, /override/i); // acknowledged, reason echoed
});

test("an override in a plan-level section after the last task clears the hard-fail", () => {
  const plan = planChanging("references/config.md", {
    trailingOverride: "- Blast-radius override: references/config.md — referenced only in a fixture string",
  });
  const repo = makeRepo({
    "references/config.md": "# config\n",
    "tests/unit/thing.test.mjs": '"../references/config.md"',
  });
  const { code, out } = run(plan, repo);
  assert.equal(code, 0, out);
  assert.match(out, /override/i);
});

test("an override with no reason is itself an error", () => {
  const plan = planChanging("references/config.md", {
    override: "- Blast-radius override: references/config.md",
  });
  const repo = makeRepo({
    "references/config.md": "# config\n",
    "tests/unit/thing.test.mjs": '"../references/config.md"',
  });
  const { code, out } = run(plan, repo);
  assert.equal(code, 1);
  assert.match(out, /malformed override|needs a reason/i);
});

// F1: the override's changed-file token must go through the same normalization
// (normalizeFileToken) as the declaration side, or a backtick-wrapped path -- exactly how
// planners write paths in a **Files:** block -- never matches and the override is silently
// ignored.
test("an override whose changed-file token is backtick-wrapped still clears the hard-fail (F1)", () => {
  const plan = planChanging("references/config.md", {
    override: "- Blast-radius override: `references/config.md` — referenced only in a fixture string",
  });
  const repo = makeRepo({
    "references/config.md": "# config\n",
    "tests/unit/thing.test.mjs": '"../references/config.md"',
  });
  const { code, out } = run(plan, repo);
  assert.equal(code, 0, out);
  assert.match(out, /override/i); // acknowledged, reason echoed
});

// F3: OVERRIDE_RE's reason group required >=2 characters, so a valid one-character reason was
// wrongly rejected as a malformed override (spec F55: only an empty reason is an error). A
// one-char reason separated from the em-dash by a space ("— x") happens to still match today --
// `\s*—\s*`'s trailing `\s*` backtracks to 0 and donates that space as the reason group's first
// character -- so the discriminating case is the em-dash directly adjacent to the single
// character, with no whitespace left to borrow.
test("a one-character override reason with no space after the em-dash is accepted, not rejected as malformed (F3)", () => {
  const plan = planChanging("references/config.md", {
    override: "- Blast-radius override: references/config.md —x",
  });
  const repo = makeRepo({
    "references/config.md": "# config\n",
    "tests/unit/thing.test.mjs": '"../references/config.md"',
  });
  const { code, out } = run(plan, repo);
  assert.equal(code, 0, out);
  assert.match(out, /override/i);
});

// F1 guard: the `→ <test>` capture is normalized just like the changed-file capture, so a
// pair-form override whose test token is a bare word (no path shape, normalizes to null) is a
// loud malformed error -- not a silent widening of the override to clear every test-referencer
// of the changed file. Without the guard this exits 0 (override acknowledged, widened to file
// scope); with it, exit 1 malformed.
test("a pair-form override whose test token is not a path is malformed, not a silent file-wide clear (F1 guard)", () => {
  const plan = planChanging("references/config.md", {
    override: "- Blast-radius override: references/config.md → config — bogus non-path test token",
  });
  const repo = makeRepo({
    "references/config.md": "# config\n",
    "tests/unit/thing.test.mjs": '"../references/config.md"',
  });
  const { code, out } = run(plan, repo);
  assert.equal(code, 1);
  assert.match(out, /malformed override/i);
});

// An override capture is a token the author named on purpose, so an extensionless file or a
// directory is as valid there as in a Files block -- it was accepted before the Files-block
// grammar learned to tell prose from paths, and must stay so.
test("an override naming an unticked extensionless file is accepted, not malformed", () => {
  const plan = planChanging("bin/run-app", {
    override: "- Blast-radius override: bin/run-app — no referencers matter",
  });
  const repo = makeRepo({
    "bin/run-app": "#!/bin/sh\n",
    "tests/unit/thing.test.mjs": '"../bin/run-app"',
  });
  const { code, out } = run(plan, repo);
  assert.equal(code, 0, out);
  assert.doesNotMatch(out, /malformed override/);
  assert.match(out, /override/i);
});

test("a non-test referencer not in any Files block now hard-fails", () => {
  const repo = makeRepo({
    "scripts/foo.mjs": "export const x = 1;\n",
    "scripts/bar.mjs": 'import "./foo.mjs";\n', // non-test referencer, in no Files block
  });
  const { code, out } = run(planChanging("scripts/foo.mjs"), repo);
  assert.equal(code, 1, out);
  assert.match(out, /scripts\/bar\.mjs \(non-test\) references scripts\/foo\.mjs/);
});

test(".worktrees is not walked", () => {
  const repo = makeRepo({
    "scripts/x.mjs": "export const x = 1;\n",
    ".worktrees/c99/tests/unit/x.test.mjs": 'import "../../../scripts/x.mjs";',
  });
  const { code } = run(planChanging("scripts/x.mjs"), repo);
  assert.equal(code, 0);
});

// --- F6: a finding names the task whose Files block declares the changed file ---

test("a finding opens with the task that declares the changed file", () => {
  const repo = makeRepo({
    "src/widget.mjs": "export function widget() {}",
    "src/consumer.mjs": "import { widget } from './widget.mjs';",
  });
  const r = run(PLAN, repo);
  assert.equal(r.code, 1);
  assert.match(r.out, /blast-radius-check: Task 1: src\/consumer\.mjs \(non-test\) references src\/widget\.mjs but is in no task's Files block/);
});

test("a changed file two tasks declare names both tasks", () => {
  // Joined from an array so that no line of this test opens with a heading: a plan quoting this
  // test in a fenced block would otherwise split into extra tasks.
  const plan = [
    "# Plan",
    "### Task 2: Change widget",
    "**Files:**",
    "- Modify: `src/widget.mjs`",
    "### Task 3: Change widget again",
    "**Files:**",
    "- Modify: `src/widget.mjs`",
    "## Dispatch Map",
    "- Wave 1: Task 2",
    "- Wave 2: Task 3",
  ].join("\n") + "\n";
  const repo = makeRepo({
    "src/widget.mjs": "export function widget() {}",
    "src/consumer.mjs": "import { widget } from './widget.mjs';",
  });
  const r = run(plan, repo);
  assert.equal(r.code, 1);
  assert.match(r.out, /blast-radius-check: Tasks 2\+3: src\/consumer\.mjs \(non-test\) references src\/widget\.mjs/);
});

test("the ok line states the gate's real coverage", () => {
  const repo = makeRepo({ "src/widget.mjs": "export function widget() {}" });
  const r = run(PLAN, repo);
  assert.equal(r.code, 0);
  assert.match(r.out, /ok -- every JS\/TS\/Python referencer of a changed file is in a Files block or overridden/);
});

// --- the stem note: a referencer that names a changed code file only without its extension ---

const GLYPH_PLAN = PLAN.replace("src/widget.mjs", "src/m/glyph-bar.ts");

test("an extensionless import of a changed code file is a stem note, not a finding", () => {
  const repo = makeRepo({
    "src/m/glyph-bar.ts": "export const g = 1;\n",
    "src/m/use.ts": "import { g } from './glyph-bar';\n",
    "src/m/paint.ts": "import { p } from './glyph-bar-paint';\n",
    "src/m/dir.ts": "import { q } from './glyph-bar/index';\n",
  });
  const r = run(GLYPH_PLAN, repo);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /blast-radius-check: stem -- src\/m\/use\.ts imports src\/m\/glyph-bar\.ts by its extensionless path \(…\/glyph-bar\); a note, not a finding/);
  assert.doesNotMatch(r.out, /paint\.ts|dir\.ts/);
});

test("a stem-only referencer an override names gets the override note instead", () => {
  const repo = makeRepo({ "src/m/glyph-bar.ts": "export const g = 1;\n", "src/m/use.ts": 'import { g } from "../m/glyph-bar";\n' });
  // Under a field after Files, as a real plan writes it: inside the Files block the arrow's path would be declared.
  const plan = GLYPH_PLAN.replace("## Dispatch Map", "**Dependencies:** none (completely independent)\n- Blast-radius override: src/m/glyph-bar.ts → src/m/use.ts — reads only g\n## Dispatch Map");
  const r = run(plan, repo);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /override -- src\/m\/use\.ts references src\/m\/glyph-bar\.ts, cleared: reads only g/);
  assert.doesNotMatch(r.out, /stem --/);
});

test("an import written with the extension is still a finding", () => {
  const repo = makeRepo({ "src/m/glyph-bar.ts": "export const g = 1;\n", "src/m/use.ts": "import { g } from './glyph-bar.ts';\n" });
  const r = run(GLYPH_PLAN, repo);
  assert.equal(r.code, 1);
  assert.match(r.out, /Task 1: src\/m\/use\.ts \(non-test\) references src\/m\/glyph-bar\.ts/);
});

test("the shared matchers: a quoted path's last segment, never a sibling or a directory, and only for code files", () => {
  assert.equal(stemOf("src/m/glyph-bar.ts"), "glyph-bar");
  assert.ok(quotedPathStemRe("glyph-bar").test("from '../../models/glyph-bar'"));
  assert.ok(quotedPathStemRe("glyph-bar").test("import(`./glyph-bar`)"));
  assert.ok(!quotedPathStemRe("glyph-bar").test("from './glyph-bar-paint'"));
  assert.ok(!quotedPathStemRe("glyph-bar").test("from './glyph-bar/index'"));
  assert.ok(namesFile("import './widget.mjs'", "src/widget.mjs"));
  assert.ok(!namesFile("import './widget'", "src/widget.mjs"));
  assert.ok(namesByStem("import './widget'", "src/widget.mjs"));
  assert.ok(!namesByStem("see './guide'", "docs/guide.md"));
});

// --- the second-hop note: a cleared referencer's own tests ---

const HOP_PLAN = PLAN.replace("src/widget.mjs", "scripts/git-identity.mjs").replace(
  "## Dispatch Map",
  "**Dependencies:** none (completely independent)\n- Blast-radius override: scripts/git-identity.mjs — callers keep the same signature\n## Dispatch Map"
);
const HOP_REPO = {
  "scripts/git-identity.mjs": "export const id = 1;\n",
  "scripts/dream.mjs": 'import { id } from "./git-identity.mjs";\n',
  "tests/unit/dream.test.mjs": 'import "../../scripts/dream.mjs";\n',
  "tests/unit/other.test.mjs": 'import "../../scripts/dream.mjs";\n',
  "scripts/outer.mjs": 'import "./dream.mjs";\n',
  "tests/unit/outer.test.mjs": 'import "../../scripts/outer.mjs";\n',
};

test("a test named after a cleared referencer that names it is a second-hop note, not a finding", () => {
  const r = run(HOP_PLAN, makeRepo(HOP_REPO));
  assert.equal(r.code, 0, r.out);
  assert.match(
    r.out,
    /blast-radius-check: second hop -- tests\/unit\/dream\.test\.mjs tests scripts\/dream\.mjs, a cleared referencer of scripts\/git-identity\.mjs, and is in no Files block; a note, not a finding -- list it if this task breaks it, or record "- Blast-radius override: scripts\/dream\.mjs → tests\/unit\/dream\.test\.mjs — <reason>"/
  );
});

test("documented miss: a test of a cleared referencer not named after it, and a third hop, get no note", () => {
  const r = run(HOP_PLAN, makeRepo(HOP_REPO));
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /other\.test\.mjs|outer\.test\.mjs/);
});

test("a same-stem test that never names the cleared referencer gets no second-hop note", () => {
  const r = run(HOP_PLAN, makeRepo({ ...HOP_REPO, "tests/e2e/dream.test.mjs": "export const unrelated = 1;\n" }));
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /tests\/e2e\/dream\.test\.mjs/);
});

test("a non-test file sharing the referencer's stem and naming it gets no second-hop note", () => {
  const r = run(HOP_PLAN, makeRepo({ ...HOP_REPO, "src/dream.mjs": 'import "../scripts/dream.mjs";\n' }));
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /src\/dream\.mjs/);
});

test("a cleared referencer that is itself a test starts no second hop", () => {
  const r = run(
    HOP_PLAN,
    makeRepo({
      ...HOP_REPO,
      "tests/unit/probe.mjs": 'import "../../scripts/git-identity.mjs";\n',
      "tests/e2e/probe.test.mjs": 'import "../unit/probe.mjs";\n',
    })
  );
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /override -- tests\/unit\/probe\.mjs references scripts\/git-identity\.mjs, cleared/);
  assert.doesNotMatch(r.out, /probe\.test\.mjs/);
});

test("the pair override turns a second-hop note into an override note; a listed test gets none", () => {
  const cleared = HOP_PLAN.replace("## Dispatch Map", "- Blast-radius override: scripts/dream.mjs → tests/unit/dream.test.mjs — fakes no worktree paths\n## Dispatch Map");
  const r = run(cleared, makeRepo(HOP_REPO));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /override -- tests\/unit\/dream\.test\.mjs tests scripts\/dream\.mjs, cleared: fakes no worktree paths/);
  assert.doesNotMatch(r.out, /second hop/);
  const listed = HOP_PLAN.replace("- Modify: `scripts/git-identity.mjs`", "- Modify: `scripts/git-identity.mjs`\n- Test: `tests/unit/dream.test.mjs`");
  assert.doesNotMatch(run(listed, makeRepo(HOP_REPO)).out, /dream\.test\.mjs/);
});

test("a TS spec importing its referencer without the extension still pairs", () => {
  const repo = makeRepo({
    "src/glyph-bar.ts": "export const g = 1;\n",
    "src/spot-map.component.ts": "import { g } from './glyph-bar.ts';\n",
    "src/spot-map.component.spec.ts": "import { SpotMap } from './spot-map.component';\n",
  });
  const plan = PLAN.replace("src/widget.mjs", "src/glyph-bar.ts").replace(
    "## Dispatch Map",
    "**Dependencies:** none (completely independent)\n- Blast-radius override: src/glyph-bar.ts — comment-only change\n## Dispatch Map"
  );
  const r = run(plan, repo);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /second hop -- src\/spot-map\.component\.spec\.ts tests src\/spot-map\.component\.ts/);
});

test("pairedStem strips each language's test suffix, and a suffix-less test pairs by its stem", () => {
  assert.equal(pairedStem("tests/unit/dream.test.mjs"), "dream");
  assert.equal(pairedStem("src/spot-map.component.spec.ts"), "spot-map.component");
  assert.equal(pairedStem("tests/test_widget.py"), "widget");
  assert.equal(pairedStem("pkg/widget_test.go"), "widget");
  assert.equal(pairedStem("spec/widget_spec.rb"), "widget");
  assert.equal(pairedStem("tests/widget.mjs"), "widget");
});

// --- documented misses: what the gate never sees, each pinned so a change to it is deliberate ---

const planChangingFile = (file) => PLAN.replace("src/widget.mjs", file);

test("documented miss: a SQL test of a function the plan's text never names passes", () => {
  const repo = makeRepo({
    "db/migrations/002_spot_json.sql": "create or replace function public.admin_spot_json() returns json as $$ select 1 $$;\n",
    "db/tests/save_test.sql": "select admin_get_spot(1);\n",
    "db/tests/admin_test.mjs": "// runs admin_spot_json through admin_get_spot\n",
  });
  const r = run(planChangingFile("db/migrations/002_spot_json.sql"), repo);
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /save_test|admin_test/);
});

test("documented miss: a path built in pieces, or named relatively, passes", () => {
  const repo = makeRepo({
    "docs/guide/README.md": "# guide\n",
    "scripts/pieces.mjs": 'const p = join(root, "docs", "guide", "README.md");\n',
    "references/ledger.md": "# ledger\n",
    "references/reader.mjs": 'readFileSync(new URL("./ledger.md", import.meta.url));\n',
  });
  assert.equal(run(planChangingFile("docs/guide/README.md"), repo).code, 0);
  assert.equal(run(planChangingFile("references/ledger.md"), repo).code, 0);
});

test("documented miss: a referencer outside CODE_EXT passes the gate, and --scan reports it", () => {
  const repo = makeRepo({ "src/widget.mjs": "export function widget() {}\n", "cmd/main.go": 'const path = "src/widget.mjs"\n' });
  const r = run(PLAN, repo);
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /main\.go/);
  assert.match(scan(repo, "src/widget.mjs").out, /cmd\/main\.go \(consumer\)/);
});

test("documented miss: a stem on an import line with no quoted path passes, and --scan reports it", () => {
  const repo = makeRepo({ "pkg/widget.py": "def make():\n    pass\n", "pkg/use.py": "from pkg import widget\n" });
  const r = run(planChangingFile("pkg/widget.py"), repo);
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /use\.py/);
  assert.match(scan(repo, "pkg/widget.py").out, /pkg\/use\.py \(consumer\)/);
});

test("every extension the failing gate walks is in the shared source set, which holds the C++ endings --scan read alone (#686)", () => {
  assert.deepEqual([...CODE_EXT].filter((ext) => !SOURCE_EXTENSIONS.has(ext)), []);
  for (const ext of [".cxx", ".hh", ".mm"]) assert.ok(SOURCE_EXTENSIONS.has(ext), ext);
});

// --- --scan: the planner's advisory pass while deriving a Files block ---

function scan(repo, ...args) {
  const r = spawnSync("node", [SCRIPT, "--scan", ...args, "--root", repo], { encoding: "utf8" });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

const CS_REPO = {
  "src/Shapes/Shape.cs": "namespace Shapes;\npublic abstract class Shape\n{\n    public abstract double Area();\n}\n",
  "src/Shapes/Circle.cs": "namespace Shapes;\npublic class Circle : Shape\n{\n    public override double Area() => 3.14;\n}\n",
  "src/Report.cs": "using Shapes;\nclass Report { void Print(Shape s) {} }\n",
  "tests/ShapeTests.cs": "using Shapes;\nclass ShapeTests { Shape s; }\n",
  "src/Unrelated.cs": "class Unrelated { int Shapely; }\n",
};

test("--scan finds a C# subclass, consumer and test by the declared class name", () => {
  const r = scan(makeRepo(CS_REPO), "src/Shapes/Shape.cs");
  assert.equal(r.code, 0);
  assert.match(r.out, /^src\/Shapes\/Shape\.cs\n {2}symbols: Shape, Area\n {2}Shape\n {4}src\/Report\.cs \(consumer\)\n {4}src\/Shapes\/Circle\.cs \(subclass\)\n {4}tests\/ShapeTests\.cs \(test\)$/m);
  assert.doesNotMatch(r.out, /Unrelated\.cs/);
});

test("--scan matches an import written without the extension", () => {
  const repo = makeRepo({
    "src/foo.ts": "export function makeFoo() {}\n",
    "src/app.ts": "import { thing } from './foo';\n",
  });
  const r = scan(repo, "src/foo.ts");
  assert.equal(r.code, 0);
  assert.match(r.out, /\n {2}foo\n {4}src\/app\.ts \(consumer\)/);
});

test("--scan searches an explicit --symbol the extractor misses, even a short one", () => {
  const repo = makeRepo({
    "src/lib.c": "int add(int a, int b) { return a + b; }\n",
    "src/main.c": "int r = add(1, 2);\n",
  });
  const r = scan(repo, "src/lib.c", "--symbol", "add");
  assert.equal(r.code, 0);
  assert.match(r.out, /symbols: add\n {2}add\n {4}src\/main\.c \(consumer\)/);
});

test("--scan lists stoplisted and short auto-extracted names as skipped and never searches them", () => {
  const repo = makeRepo({
    "src/Program.java": "public class Program {\n  public static void main(String[] a) {}\n  public void run() {}\n}\n",
    "src/Other.java": "class Other { void main() { run(); } }\n",
  });
  const r = scan(repo, "src/Program.java");
  assert.equal(r.code, 0);
  assert.match(r.out, /symbols: Program \(skipped: main, run\)/);
  assert.match(r.out, /no referencers found/);
});

test("--scan classifies a Python subclass and walks languages the gate skips", () => {
  const repo = makeRepo({
    "pkg/base.py": "class BaseHandler:\n    def handle_request(self):\n        pass\n",
    "pkg/impl.py": "from pkg.base import BaseHandler\nclass Impl(BaseHandler):\n    pass\n",
    "cmd/run.go": "package main\n// a bridge\nfunc go_handle_request() {}\n",
  });
  const r = scan(repo, "pkg/base.py");
  assert.equal(r.code, 0);
  assert.match(r.out, /symbols: BaseHandler, handle_request/);
  assert.match(r.out, / {2}BaseHandler\n {4}pkg\/impl\.py \(subclass\)/);
  assert.doesNotMatch(r.out, /cmd\/run\.go/, "a longer identifier containing the name is not a match");
});

test("--scan reports a changed file no referencer names, and one that does not exist yet", () => {
  const repo = makeRepo({ "src/alone.mjs": "export function lonelyThing() {}\n" });
  const r = scan(repo, "src/alone.mjs", "src/created-later.mjs");
  assert.equal(r.code, 0);
  assert.match(r.out, /src\/alone\.mjs\n {2}symbols: lonelyThing\n {2}no referencers found/);
  assert.match(r.out, /src\/created-later\.mjs\n {2}not on disk -- matched by name only\n {2}symbols: \(none\)\n {2}no referencers found/);
});

test("--scan with no changed file is a usage error", () => {
  const r = scan(makeRepo({ "a.mjs": "" }));
  assert.equal(r.code, 1);
  assert.match(r.out, /--scan needs at least one changed file\nusage: .*--scan <changed-file>/);
});

test("--scan rejects an unknown flag instead of ignoring it", () => {
  const r = scan(makeRepo({ "a.mjs": "" }), "a.mjs", "--symbols", "x");
  assert.equal(r.code, 1);
  assert.match(r.out, /unrecognised flag --symbols/);
});

test("--scan takes only an ES module's exports, declared inline or in an export list", () => {
  const repo = makeRepo({
    "src/mod.mjs": "function helperWalk() {}\nfunction listedThing() {}\nexport function inlineThing() {}\nexport { listedThing };\n",
    "src/other.mjs": "function helperWalk() {}\n",
  });
  const r = scan(repo, "src/mod.mjs");
  assert.equal(r.code, 0);
  assert.match(r.out, /symbols: listedThing, inlineThing\n/);
  assert.doesNotMatch(r.out, /helperWalk|other\.mjs/);
});

test("--scan reads and parses every type in the shared source set, shell and PowerShell included (#686)", () => {
  const repo = makeRepo({ "bin/deploy.sh": "function release_all() {\n  :\n}\n", "tools/run.ps1": "& bin/deploy.sh\n", "tools/ci.bash": "release_all\n" });
  const r = scan(repo, "bin/deploy.sh");
  assert.equal(r.code, 0);
  assert.match(r.out, /symbols: release_all/);
  assert.match(r.out, /tools\/run\.ps1/);
  assert.match(r.out, /tools\/ci\.bash/);
});

// --- --scan: the output says what it did not look at ---

test("--scan names the extensions it reads, directly under the header, and that other files are never read", () => {
  const r = scan(makeRepo({ "a.mjs": "export function aThing() {}\n" }), "a.mjs");
  const [header, coverage] = r.out.split("\n");
  assert.match(header, /^blast-radius-check: scan \(advisory\)/);
  assert.match(coverage, /referencers are searched only in files ending .*\.c, \.cc, .*\.mjs, .*\.ts/);
  assert.match(coverage, /files of any other type are never read/);
  assert.equal(r.out.split("never read").length - 1, 1, "the coverage line appears once, not per file");
});

test("--scan labels a changed file that is not on disk as matched by name only", () => {
  const repo = makeRepo({ "src/alone.mjs": "export function lonelyThing() {}\n" });
  const r = scan(repo, "src/alone.mjs", "src/typo.mjs");
  assert.equal(r.code, 0);
  assert.match(r.out, /\nsrc\/typo\.mjs\n {2}not on disk -- matched by name only\n/);
  assert.doesNotMatch(r.out, /src\/alone\.mjs\n {2}not on disk/);
});

test("--scan says no symbols were extracted from a changed file of a type it does not parse", () => {
  const repo = makeRepo({ "src/q.sql": "select 1;\n", "src/page.xml": '<a src="q.sql"/>\n', "Makefile": "all:\n" });
  const r = scan(repo, "src/q.sql", "Makefile");
  assert.equal(r.code, 0);
  assert.match(r.out, /\nsrc\/q\.sql\n {2}no symbols extracted from a \.sql file -- referencers matched by file name only\n/);
  assert.match(r.out, /\nMakefile\n {2}no symbols extracted from a file with no extension -- referencers matched by file name only\n/);
  assert.doesNotMatch(r.out, /page\.xml/, "an .xml referencer is never read, which the coverage line states");
});

test("--scan folds ./ prefixes, repeated slashes and backslashes into one repo-relative path", () => {
  const repo = makeRepo({ "src/foo.ts": "export function makeFoo() {}\n", "src/app.ts": "import { x } from './foo';\n" });
  for (const arg of ["./src/foo.ts", "src//foo.ts", "src\\foo.ts"]) {
    const r = scan(repo, arg);
    assert.equal(r.code, 0, arg);
    assert.match(r.out, /\nsrc\/foo\.ts\n {2}symbols: makeFoo\n/, arg);
    assert.doesNotMatch(r.out, /src\/foo\.ts \(/, `${arg}: the changed file is not its own referencer`);
    assert.match(r.out, /src\/app\.ts \(consumer\)/, arg);
  }
});

test("--scan makes an absolute path inside --root relative to it", () => {
  const repo = makeRepo({ "src/foo.ts": "export function makeFoo() {}\n", "src/app.ts": "import { x } from './foo';\n" });
  const r = scan(repo, join(repo, "src/foo.ts"));
  assert.equal(r.code, 0);
  assert.match(r.out, /\nsrc\/foo\.ts\n {2}symbols: makeFoo\n/);
  assert.doesNotMatch(r.out, /not on disk/);
});

test("--scan rejects a path outside --root with a one-line usage error and no scan output", () => {
  const repo = makeRepo({ "src/foo.ts": "export function makeFoo() {}\n" });
  for (const arg of ["../elsewhere.ts", "src/../../elsewhere.ts", "/definitely/not/in/the/repo.ts"]) {
    const r = scan(repo, arg);
    assert.equal(r.code, 1, arg);
    assert.equal(r.out.trim().split("\n").length, 1, `${arg}: one line`);
    assert.ok(r.out.includes(arg), `${arg}: the message names the path`);
    assert.doesNotMatch(r.out, /scan \(advisory\)/, arg);
  }
});

// --- --scan: symlinked roots, skipped directories, directory arguments, import shapes, stoplist case ---

test("--scan accepts an absolute path through a symlinked --root and the reverse, and still rejects a path outside it", () => {
  const repo = makeRepo({ "src/foo.ts": "export function makeFoo() {}\n", "src/app.ts": "import { x } from './foo';\n" });
  const link = join(realpathSync(makeTempDir("brc-link-")), "root-link");
  symlinkSync(repo, link);
  const outside = makeRepo({ "elsewhere.ts": "export const e = 1;\n" });
  const cases = [
    { root: link, arg: join(repo, "src/foo.ts"), label: "symlinked root, real path" },
    { root: repo, arg: join(link, "src/foo.ts"), label: "real root, symlinked path" },
    { root: link, arg: join(repo, "src/not-created-yet.ts"), label: "symlinked root, file not created yet" },
  ];
  for (const { root, arg, label } of cases) {
    const r = spawnSync("node", [SCRIPT, "--scan", arg, "--root", root], { encoding: "utf8" });
    const out = (r.stdout || "") + (r.stderr || "");
    assert.equal(r.status, 0, `${label}: ${out}`);
    assert.doesNotMatch(out, /outside the repo root/, label);
  }
  const created = spawnSync("node", [SCRIPT, "--scan", join(repo, "src/not-created-yet.ts"), "--root", link], { encoding: "utf8" });
  assert.match(created.stdout, /\nsrc\/not-created-yet\.ts\n {2}not on disk -- matched by name only\n/);
  const out = spawnSync("node", [SCRIPT, "--scan", join(outside, "elsewhere.ts"), "--root", link], { encoding: "utf8" });
  assert.equal(out.status, 1);
  assert.match(out.stderr, /elsewhere\.ts is outside the repo root/);
});

test("--scan names the directories its walk skips, once, so a referencer under one is not read as absent", () => {
  const repo = makeRepo({
    "lib/z.ts": "export function zeta() {}\n",
    "build/use.ts": "import { zeta } from '../lib/z';\n",
  });
  const r = scan(repo, "lib/z.ts");
  assert.equal(r.code, 0);
  const skippedLine = r.out.split("\n").find((l) => /not searched/.test(l));
  assert.ok(skippedLine, `a line states the directories not searched:\n${r.out}`);
  for (const dir of ["node_modules", ".git", "dist", "build", "coverage", ".devcycle", ".worktrees"]) {
    assert.ok(skippedLine.includes(dir), `${dir} is named`);
  }
  assert.equal(r.out.split("not searched").length - 1, 1, "stated once, not per file");
});

test("--scan treats a directory, `.` or an empty changed-file argument as a usage error", () => {
  const repo = makeRepo({ "src/a.ts": "export function aThing() {}\n", "pkg.ts/inner.ts": "export const i = 1;\n" });
  for (const arg of ["src", ".", "", "pkg.ts", "src/"]) {
    const r = scan(repo, arg);
    assert.equal(r.code, 1, `[${arg}]: ${r.out}`);
    assert.equal(r.out.trim().split("\n").length, 1, `[${arg}]: one line`);
    assert.match(r.out, /pass changed files/, `[${arg}]`);
    assert.doesNotMatch(r.out, /scan \(advisory\)|no symbols extracted|symbols: \(none\)/, `[${arg}]`);
  }
});

test("--scan finds a TS `.js` import, a Python `import mod`, `from pkg import mod`, and a Ruby `require`", () => {
  const repo = makeRepo({
    "src/foo.ts": "export function makeFoo() {}\n",
    "src/app.ts": "import './foo.js';\n",
    "py/mod.py": "def run_mod():\n    pass\n",
    "py/a.py": "import mod\n",
    "py/b.py": "from pkg import mod\n",
    "rb/helper.rb": "def help_me; end\n",
    "rb/main.rb": "require 'helper'\n",
  });
  const ts = scan(repo, "src/foo.ts");
  assert.match(ts.out, /\n {2}foo\n {4}src\/app\.ts \(consumer\)/);
  const py = scan(repo, "py/mod.py");
  assert.match(py.out, / {2}mod\n {4}py\/a\.py \(consumer\)\n {4}py\/b\.py \(consumer\)/);
  const rb = scan(repo, "rb/helper.rb");
  assert.match(rb.out, / {2}helper\n {4}rb\/main\.rb \(consumer\)/);
});

test("--scan does not match a stem mentioned in prose or a comment without an import keyword", () => {
  const repo = makeRepo({
    "src/foo.ts": "export function makeFoo() {}\n",
    "src/notes.ts": "// we should import foo here later\nconst note = 'see foo for details';\nconst x = foofoo + 1;\n",
    "src/words.py": "# the foo module is great\nprint('foo')\n",
  });
  const r = scan(repo, "src/foo.ts");
  assert.equal(r.code, 0);
  assert.doesNotMatch(r.out, /notes\.ts|words\.py/);
  assert.match(r.out, /no referencers found/);
});

test("--scan compares the stoplist case-insensitively and still searches a distinctive member", () => {
  const repo = makeRepo({
    "src/Widget.cs":
      "public class Widget\n{\n    public string Name;\n    public int Value;\n    public void Update() {}\n    public void Start() {}\n    public void Frobnicate() {}\n}\n",
    "src/Other.cs": "class Other { void Go(Widget w) { w.Name = w.Name; Update(); Start(); w.Frobnicate(); } }\n",
  });
  const r = scan(repo, "src/Widget.cs");
  assert.equal(r.code, 0);
  assert.match(r.out, /symbols: Widget, Frobnicate \(skipped: Name, Value, Update, Start\)/);
  assert.match(r.out, / {2}Frobnicate\n {4}src\/Other\.cs \(consumer\)/);
  assert.doesNotMatch(r.out, / {2}(Name|Value|Update|Start)\n/);
});

test("--scan finds a TS importer of a file whose stem is a plausible class name like result", () => {
  const repo = makeRepo({
    "lib/result.ts": "export function ok(v: number) { return v; }\n",
    "src/use.ts": "import { ok } from './result';\n",
  });
  const r = scan(repo, "lib/result.ts");
  assert.equal(r.code, 0);
  assert.match(r.out, /\n {2}result\n {4}src\/use\.ts \(consumer\)/);
  assert.doesNotMatch(r.out, /no referencers found/);
});

test("--scan finds a Java importer of Message.java and lists no name twice as skipped", () => {
  const repo = makeRepo({
    "src/com/x/Message.java": "package com.x;\npublic class Message {\n}\n",
    "src/App.java": "import com.x.Message;\nclass App {}\n",
  });
  const r = scan(repo, "src/com/x/Message.java");
  assert.equal(r.code, 0);
  assert.match(r.out, /src\/App\.java \(consumer\)/);
  assert.doesNotMatch(r.out, /no referencers found/);
  const skippedNote = r.out.match(/\(skipped: ([^)]*)\)/);
  if (skippedNote) {
    const names = skippedNote[1].split(", ");
    assert.equal(new Set(names).size, names.length, `skipped names are unique: ${skippedNote[1]}`);
  }
});

test("--scan still finds a stem importer when a symbol is stoplisted, and a zero-referencer scan with skipped names says so", () => {
  const found = scan(
    makeRepo({
      "src/update.ts": "export class Update {}\n",
      "src/app.ts": "import { Update } from './update';\n",
    }),
    "src/update.ts"
  );
  assert.equal(found.code, 0);
  assert.match(found.out, /symbols: \(none\) \(skipped: Update\)/);
  assert.match(found.out, /\n {2}update\n {4}src\/app\.ts \(consumer\)/);

  const none = scan(makeRepo({ "src/lonely.ts": "export class Update {}\n" }), "src/lonely.ts");
  assert.equal(none.code, 0);
  assert.match(none.out, /symbols: \(none\) \(skipped: Update\)/);
  assert.doesNotMatch(none.out, /^ {2}no referencers found$/m);
  assert.match(none.out, /^ {2}no referencers found; skipped names were not searched -- pass --symbol <name> to search one$/m);
});

const planOf = (file, override = "") => `# Plan\n### Task 1: Change it\n**Files:**\n- Modify: \`${file}\`\n**Dependencies:** none\n${override ? `${override}\n` : ""}## Dispatch Map\n- Wave 1: Task 1\n`;

test("referenceToken keeps a code file's basename and qualifies any other file by its parent directory", () => {
  assert.equal(referenceToken("src/widget.mjs"), "widget.mjs");
  assert.equal(referenceToken("docs/guide/README.md"), "guide/README.md");
  assert.equal(referenceToken("references/ledger.md"), "references/ledger.md");
  assert.equal(referenceToken("README.md"), "README.md");
  assert.equal(referenceToken("tests/data/table.json"), "data/table.json");
});

test("a changed Markdown file is not matched by a script naming another file of the same basename", () => {
  const repo = makeRepo({
    "docs/guide/README.md": "# guide\n",
    "docs/README.md": "# docs\n",
    "scripts/hub.mjs": 'readFileSync("docs/README.md");',
  });
  const { code, out } = run(planOf("docs/guide/README.md"), repo);
  assert.equal(code, 0, out);
});

test("a changed Markdown file is still matched by a script naming its qualified path", () => {
  const repo = makeRepo({
    "docs/guide/README.md": "# guide\n",
    "scripts/log.mjs": 'readFileSync("docs/guide/README.md");',
  });
  const { code, out } = run(planOf("docs/guide/README.md"), repo);
  assert.equal(code, 1);
  assert.match(out, /scripts\/log\.mjs \(non-test\) references docs\/guide\/README\.md/);
});

test("one override clears every referencer it lists, backticked or not, and no other", () => {
  const files = {
    "references/ledger.md": "# ledger\n",
    "scripts/a.mjs": '"references/ledger.md"',
    "scripts/b.mjs": '"references/ledger.md"',
    "scripts/c.mjs": '"references/ledger.md"',
  };
  const listed = "- Blast-radius override: `references/ledger.md` → `scripts/a.mjs`, scripts/b.mjs — they read it by path only";
  const { code, out } = run(planOf("references/ledger.md", listed), makeRepo(files));
  assert.equal(code, 1);
  assert.match(out, /scripts\/c\.mjs \(non-test\) references references\/ledger\.md/);
  assert.doesNotMatch(out, /scripts\/a\.mjs \(non-test\)|scripts\/b\.mjs \(non-test\)/);
  assert.match(out, /override -- scripts\/a\.mjs references references\/ledger\.md, cleared: they read it by path only/);
  assert.match(out, /override -- scripts\/b\.mjs references references\/ledger\.md, cleared: they read it by path only/);
  const all = "- Blast-radius override: references/ledger.md → scripts/a.mjs, scripts/b.mjs, `scripts/c.mjs` — they read it by path only";
  assert.equal(run(planOf("references/ledger.md", all), makeRepo(files)).code, 0);
});

test("a malformed override names the form with an example", () => {
  const repo = makeRepo({ "references/ledger.md": "# ledger\n", "scripts/a.mjs": '"references/ledger.md"' });
  const { code, out } = run(planOf("references/ledger.md", "- Blast-radius override: references/ledger.md → scripts/a.mjs, ,  — why"), repo);
  assert.equal(code, 1);
  assert.match(out, /malformed override \(needs "<changed-file> \[→ <referencer>\[, <referencer>…\]\] — <reason>", e\.g\. "- Blast-radius override: scripts\/a\.mjs → tests\/unit\/a\.test\.mjs — only a comment names it"\)/);
});

test("--scan lists each non-test referencer's paired tests under it", () => {
  const repo = makeRepo({
    "scripts/git-identity.mjs": "export const id = 1;\n",
    "scripts/dream.mjs": 'import { id } from "./git-identity.mjs";\n',
    "tests/unit/dream.test.mjs": 'import "../../scripts/dream.mjs";\n',
    "tests/unit/other.test.mjs": 'import "../../scripts/dream.mjs";\n',
  });
  const r = scan(repo, "scripts/git-identity.mjs");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /\n {4}scripts\/dream\.mjs \(consumer\)\n {6}paired test: tests\/unit\/dream\.test\.mjs\n/);
  assert.doesNotMatch(r.out, /paired test: tests\/unit\/other\.test\.mjs/);
});

// --- what a task's text says it takes away (#622, #710): a file-wide override never clears these ---

const FILE_WIDE = (file) => `- Blast-radius override: ${file} — only comments name it\n`;
const planWith = (files, body) => `# Plan\n### Task 1: Change things\n**Files:**\n${files}\n**Interfaces:** none\n${body}\n## Dispatch Map\n- Wave 1: Task 1\n`;
const lib = { "src/lib.mjs": "export const keep = 1;\nexport function oldName() {}\n" };
const importer = 'import { oldName } from "../src/lib.mjs";\noldName();\n';

test("an unlisted test importing a removed export fails despite a file-wide override, and a listed one passes", () => {
  const repo = makeRepo({ ...lib, "tests/use.test.mjs": importer });
  const body = `${FILE_WIDE("src/lib.mjs")}- [ ] Delete \`oldName\`.`;
  const r = run(planWith("- Modify: `src/lib.mjs`", body), repo);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Task 1: tests\/use\.test\.mjs uses oldName, which this task removes from src\/lib\.mjs, but is in no task's Files block -- list it, or record "- Blast-radius override: src\/lib\.mjs#oldName → tests\/use\.test\.mjs — <reason>"/);
  assert.equal(run(planWith("- Modify: `src/lib.mjs`\n- Test: `tests/use.test.mjs`", body), repo).code, 0);
});

test("an export removed from a listed test helper fails its unlisted importer despite a file-wide override", () => {
  const repo = makeRepo({
    "tests/unit/helpers.mjs": "export function makeRepo() {}\n",
    "tests/unit/a.test.mjs": 'import { makeRepo } from "./helpers.mjs";\nmakeRepo();\n',
  });
  const body = `${FILE_WIDE("tests/unit/helpers.mjs")}- [ ] Delete \`makeRepo\`.`;
  const r = run(planWith("- Modify: `tests/unit/helpers.mjs`", body), repo);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Task 1: tests\/unit\/a\.test\.mjs uses makeRepo, which this task removes from tests\/unit\/helpers\.mjs, but is in no task's Files block/);
  assert.equal(run(planWith("- Modify: `tests/unit/helpers.mjs`\n- Test: `tests/unit/a.test.mjs`", body), repo).code, 0);
});

test("deleting a local copy of a test helper's export gives its importers no finding", () => {
  const importer = 'import { writeInto } from "./helpers.mjs";\nwriteInto();\n';
  const repo = makeRepo({
    "tests/unit/helpers.mjs": "export function writeInto() {}\n",
    "tests/unit/z.test.mjs": "function writeInto() {}\nwriteInto();\n",
    ...Object.fromEntries(["a", "b", "c", "d"].map((name) => [`tests/unit/${name}.test.mjs`, importer])),
  });
  const verdict = (step) => run(planWith("- Modify: `tests/unit/helpers.mjs`\n- Test: `tests/unit/z.test.mjs`", `${FILE_WIDE("tests/unit/helpers.mjs")}- [ ] ${step}`), repo);
  for (const step of [
    "Delete the local `writeInto` copy in `tests/unit/z.test.mjs` and use the one from `tests/unit/helpers.mjs`.",
    "In `tests/unit/z.test.mjs`, delete `writeInto` and import it from `tests/unit/helpers.mjs`.",
    "Delete the local `writeInto` and use the one from `tests/unit/helpers.mjs`.",
  ]) assert.equal(verdict(step).code, 0, `${step}\n${verdict(step).out}`);
  for (const step of [
    "Delete `writeInto` from `tests/unit/helpers.mjs`.",
    "Delete `writeInto` in `z.test.mjs`, then delete `writeInto` from `helpers.mjs`.",
  ]) assert.equal(verdict(step).out.match(/uses writeInto, which this task removes/g)?.length, 4, step);
});

test("deleting an export together with its import in a listed file still fails the unlisted importer", () => {
  const repo = makeRepo({ ...lib, "src/use.mjs": 'import { oldName } from "./lib.mjs";\noldName();\n', "tests/unit/lib.test.mjs": 'import { oldName } from "../../src/lib.mjs";\noldName();\n' });
  const body = `${FILE_WIDE("src/lib.mjs")}- [ ] Delete \`oldName\` and its import in \`src/use.mjs\`.`;
  const r = run(planWith("- Modify: `src/lib.mjs`\n- Modify: `src/use.mjs`", body), repo);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Task 1: tests\/unit\/lib\.test\.mjs uses oldName, which this task removes from src\/lib\.mjs/);
  assert.equal(run(planWith("- Modify: `src/lib.mjs`\n- Modify: `src/use.mjs`\n- Test: `tests/unit/lib.test.mjs`", body), repo).code, 0);
});

test("a removal told with the module or a task number as its subject still fails the unlisted importer", () => {
  const repo = makeRepo({ ...lib, "b.mjs": importer });
  for (const line of ["`src/lib.mjs` drops `oldName`.", "The module removes `oldName`.", "Task 3 removes `oldName`."]) {
    const r = run(planWith("- Modify: `src/lib.mjs`", `${FILE_WIDE("src/lib.mjs")}- [ ] ${line}`), repo);
    assert.equal(r.code, 1, `${line}\n${r.out}`);
    assert.match(r.out, /Task 1: b\.mjs uses oldName, which this task removes from src\/lib\.mjs/);
  }
});

test("a plan that says it keeps an export gets no finding on that export's importers", () => {
  const repo = makeRepo({ ...lib, "a.mjs": importer, "b.mjs": importer, "c.mjs": importer });
  for (const line of [
    "Do not rename `oldName`.", "Delete `keep` without removing `oldName`.", "Delete `keep` and import `oldName`.",
    "Nothing removes `oldName`.", "Add a guard so nothing removes `oldName`.",
    "Assert that `reset()` drops `oldName`.", "Today `migrate()` removes `oldName` on boot.",
  ]) {
    const r = run(planWith("- Modify: `src/lib.mjs`", `${FILE_WIDE("src/lib.mjs")}- [ ] ${line}`), repo);
    assert.equal(r.code, 0, `${line}\n${r.out}`);
  }
});

test("a removed export's user is one finding, and only an override naming the symbol clears it, in the repo root too", () => {
  const repo = makeRepo({ "lib.mjs": lib["src/lib.mjs"], "use.mjs": 'import { oldName } from "./lib.mjs";\n' });
  const verdict = (override) => run(planWith("- Modify: `lib.mjs`", `${override}\n- [ ] Rename \`oldName\` to \`newName\`.`), repo);
  assert.equal(verdict("").out.match(/use\.mjs/g).length, 2, "one finding: the file and its override form");
  assert.equal(verdict("- Blast-radius override: lib.mjs → use.mjs — a comment").code, 1);
  for (const form of ["lib.mjs#oldName", "`lib.mjs#oldName`", "`lib.mjs`#`oldName`"]) {
    const r = verdict(`- Blast-radius override: ${form} → use.mjs — it re-exports its own oldName`);
    assert.equal(r.code, 0, `${form}\n${r.out}`);
    assert.match(r.out, /override -- use\.mjs uses oldName from lib\.mjs, cleared: it re-exports/);
  }
  assert.match(verdict("- Blast-radius override: lib.mjs#oldName — no list").out, /malformed override/);
});

test("an extensionless and a Python import of a removed export are findings; an unrelated same name is not", () => {
  const ts = makeRepo({ "src/lib.ts": "export const oldName = 1;\n", "src/use.ts": 'import { oldName } from "./lib";\n', "src/other.ts": "const oldName = 2;\n" });
  const r = run(planWith("- Modify: `src/lib.ts`", "- [ ] Remove `oldName`."), ts);
  assert.match(r.out, /src\/use\.ts uses oldName/);
  assert.doesNotMatch(r.out, /other\.ts/);
  const py = makeRepo({ "pkg/lib.py": "def old_name():\n    pass\n\nclass Box:\n    def lift_it(self):\n        pass\n",
    "pkg/use.py": "from pkg.lib import old_name\n", "pkg/lift.py": "from pkg.lib import Box\nBox().lift_it()\n" });
  assert.match(run(planWith("- Modify: `pkg/lib.py`", "- [ ] Drop `old_name()`."), py).out, /pkg\/use\.py uses old_name/);
  assert.equal(run(planWith("- Modify: `pkg/lib.py`", "- [ ] Drop `lift_it`."), py).code, 0, "a method is not an export");
});

test("an unlisted test asserting edited text fails when it names the file, and is a note when it does not", () => {
  const body = `${FILE_WIDE("docs/guide.md")}- [ ] Replace "the gate stops at the first error" with "the gate lists every error".`;
  const files = { "docs/guide.md": "Here the gate stops at the first error.\n" };
  const naming = makeRepo({ ...files, "tests/guide.test.mjs": 'const DOC = "docs/guide.md";\nassert.match(read(DOC), /gate stops at the first/);\n' });
  const r = run(planWith("- Modify: `docs/guide.md`", body), naming);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Task 1: tests\/guide\.test\.mjs asserts "gate stops at the first", text this task edits in docs\/guide\.md, but is in no task's Files block/);
  const cleared = run(planWith("- Modify: `docs/guide.md`", `${body}\n- Blast-radius override: docs/guide.md → tests/guide.test.mjs — it reads an archived copy`), naming);
  assert.equal(cleared.code, 0, cleared.out);
  const silent = makeRepo({ ...files, "tests/any.test.mjs": 'assert.ok(out.includes("gate stops at the first"));\n' });
  const note = run(planWith("- Modify: `docs/guide.md`", body), silent);
  assert.equal(note.code, 0, note.out);
  assert.match(note.out, /text -- tests\/any\.test\.mjs holds "gate stops at the first", text Task 1 edits in docs\/guide\.md, without naming that file; a note/);
});

test("edited text that starts like a command word is still reported", () => {
  const repo = makeRepo({
    "docs/guide.md": "The run should stop at the first error.\n",
    "tests/guide.test.mjs": 'const DOC = "docs/guide.md";\nassert.ok(read(DOC).includes("should stop at the first error"));\n',
  });
  const r = run(planWith("- Modify: `docs/guide.md`", `${FILE_WIDE("docs/guide.md")}- [ ] Replace "should stop at the first error" with "lists every error".`), repo);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Task 1: tests\/guide\.test\.mjs asserts "should stop at the first error", text this task edits in docs\/guide\.md/);
});

test("edited text asserted in a template literal is reported like a quoted one", () => {
  const repo = makeRepo({
    "docs/guide.md": "Here the gate stops at the first error.\n",
    "tests/guide.test.mjs": 'const DOC = "docs/guide.md";\nassert.ok(read(DOC).includes(`gate stops at the first`));\n',
  });
  const r = run(planWith("- Modify: `docs/guide.md`", `${FILE_WIDE("docs/guide.md")}- [ ] Replace "the gate stops at the first error" with "the gate lists every error".`), repo);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Task 1: tests\/guide\.test\.mjs asserts "gate stops at the first", text this task edits in docs\/guide\.md, but is in no task's Files block/);
});

test("documented miss: an edit whose old text the plan never quotes passes", () => {
  const repo = makeRepo({ "docs/guide.md": "The gate stops at the first error.\n", "tests/guide.test.mjs": 'const D = "docs/guide.md"; // "gate stops at the first"\n' });
  assert.equal(run(planWith("- Modify: `docs/guide.md`", `${FILE_WIDE("docs/guide.md")}- [ ] Reword the opening sentence.`), repo).code, 0);
});

test("an unlisted SQL test calling a function the migration replaces fails; a table is one note", () => {
  const repo = makeRepo({
    "db/tests/spot_test.sql": "select is(public.spot_json(1), null);\nselect * from spots;\n",
    "db/checks/foo_test.sql": "select * from spots;\n",
    "db/tests/other.sql": "select spot_json_v2(1);\n",
  });
  const files = "- Create: `db/migrations/002.sql`";
  const r = run(planWith(files, "```sql\ncreate or replace function public.spot_json(id int) returns json as $$ select 1 $$;\n```"), repo);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Task 1: db\/tests\/spot_test\.sql calls spot_json, which this task's db\/migrations\/002\.sql touches, but is in no task's Files block/);
  assert.doesNotMatch(r.out, /other\.sql/);
  for (const text of ["`drop function if exists spot_json(int)`", "`grant execute on function public.spot_json(int) to anon`"])
    assert.equal(run(planWith(files, text), repo).code, 1, text);
  const table = run(planWith(files, "`alter table public.spots add column seen boolean`"), repo);
  assert.equal(table.code, 0, table.out);
  assert.match(table.out, /sql -- Task 1 touches spots, which unlisted SQL tests use: db\/checks\/foo_test\.sql, db\/tests\/spot_test\.sql; a note/);
  const cleared = run(planWith(files, "`drop function spot_json(int)`\n- Blast-radius override: db/migrations/002.sql → db/tests/spot_test.sql — it tests the v1 copy"), repo);
  assert.equal(cleared.code, 0, cleared.out);
});

test("a SQL finding of a task with two SQL files names both, and an override naming either clears it", () => {
  const repo = makeRepo({ "db/tests/spot_test.sql": "select spot_json(1);\n" });
  const files = "- Create: `db/migrations/001_cols.sql`\n- Create: `db/migrations/002_fn.sql`";
  const text = "`drop function spot_json(int)`";
  const r = run(planWith(files, text), repo);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /calls spot_json, which this task's db\/migrations\/001_cols\.sql or db\/migrations\/002_fn\.sql touches/);
  for (const sql of ["db/migrations/002_fn.sql", "db/migrations/001_cols.sql"]) {
    const cleared = run(planWith(files, `${text}\n- Blast-radius override: ${sql} → db/tests/spot_test.sql — it tests the v1 copy`), repo);
    assert.equal(cleared.code, 0, cleared.out);
  }
});

test("a moved file's old path must stand in the task's own Files block", () => {
  const repo = makeRepo({ "src/old/thing.ts": "export const t = 1;\n", "src/a/index.ts": "", "src/b/index.ts": "" });
  const move = "- [ ] Move the file into its new folder.";
  const r = run(planWith("- Create: `src/new/thing.ts`", move), repo);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Task 1: moves src\/old\/thing\.ts to src\/new\/thing\.ts but its own Files block omits the old path -- add "- Delete: `src\/old\/thing\.ts`"/);
  assert.equal(run(planWith("- Create: `src/new/thing.ts`\n- Delete: `src/old/thing.ts`", move), repo).code, 0);
  assert.equal(run(planWith("- Create: `src/new/thing.ts`", "- [ ] Write a second thing."), repo).code, 0, "no word of a move");
  assert.equal(run(planWith("- Create: `src/c/index.ts`", move), repo).code, 0, "a name the repo holds twice");
  assert.equal(run(planWith("- Create: `src/new/thing.ts`", `${move}\n- Blast-radius override: src/old/thing.ts → src/new/thing.ts — a new file of the same name`), repo).code, 0);
});

test("a move told only by its object or by an mv in a step's fence still asks for the old path", () => {
  const repo = makeRepo({ "src/old/thing.ts": "export const t = 1;\n" });
  for (const move of ["- [ ] Move the component to its new home.", "- [ ] Move the component:\n\n```bash\ngit mv src/old/thing.ts src/new/thing.ts\n```"]) {
    const r = run(planWith("- Create: `src/new/thing.ts`", move), repo);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /Task 1: moves src\/old\/thing\.ts to src\/new\/thing\.ts but its own Files block omits the old path/);
  }
});

test("a new file of a common name is no move when the task's move word is about something else", () => {
  const repo = makeRepo({ "README.md": "# repo\n" });
  const r = run(planWith("- Create: `docs/guide/README.md`", "- [ ] When the user moves the slider, save the value."), repo);
  assert.equal(r.code, 0, r.out);
});

test("a `Red if` line describes breakage and is never read as a removal or an edit", () => {
  const repo = makeRepo({ ...lib, "tests/use.test.mjs": importer });
  assert.equal(run(planWith("- Modify: `src/lib.mjs`", `${FILE_WIDE("src/lib.mjs")}- Red if "keeps it": the change drops \`oldName\``), repo).code, 0);
});
