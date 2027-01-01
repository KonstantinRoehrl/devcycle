// src/plan/brief-facts-check.mjs: what a plan's briefs cite resolves before anything is dispatched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { makeRepo, writeInto } from "./helpers.mjs";
import { briefFactsLeg } from "../../src/plan/brief-facts-check.mjs";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../../src/plan/brief-facts-check.mjs", import.meta.url));
const TEN = "1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n";
const task = (n, body) => `### Task ${n}: Thing ${n}\n\n${body}\n\n`;

function run(planText, { repo = realpathSync(makeTempDir("bfc-")), files = {} } = {}) {
  for (const [path, text] of Object.entries(files)) writeInto(repo, path, text);
  const plan = join(repo, "plan.md");
  writeFileSync(plan, planText);
  const r = spawnSync(process.execPath, [SCRIPT, plan, repo], { encoding: "utf8", cwd: repo });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

test("a missing Modify path fails, naming the task; a task that creates it clears it", () => {
  const modify = task(1, "**Files:**\n- Modify: `src/gone.mjs`");
  const r = run(modify);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^brief-facts-check: Task 1: cites src\/gone\.mjs — not in the working tree and no task creates it$/m);
  assert.equal(run(modify + task(2, "**Files:**\n- Create: `src/gone.mjs`")).code, 0);
});

test("a new test file under Test: counts as created, for its own task and for a later citation", () => {
  assert.equal(run(task(1, "**Files:**\n- Modify: `src/a.mjs`\n- Test: `tests/unit/new.test.mjs`"), { files: { "src/a.mjs": "" } }).code, 0);
  assert.equal(run(task(1, "**Files:**\n- Test: `tests/unit/new.test.mjs`") + task(2, "see `tests/unit/new.test.mjs:3`")).code, 0);
});

test("a missing path outside every task block is the plan's own finding", () => {
  const r = run(`# P\n\nsee \`docs/gone.md\`\n\n${task(1, "x")}`);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^brief-facts-check: Plan: cites docs\/gone\.md — not in the working tree/m);
});

test("a line past the end fails in a code span and in plain prose; a line within it passes", () => {
  const files = { "scripts/x.mjs": TEN };
  for (const prose of ["see `scripts/x.mjs:9999`", "see scripts/x.mjs:9999 (verified: wc -l)", "see `scripts/x.mjs:3-11`"]) {
    const r = run(task(1, prose), { files });
    assert.equal(r.code, 1, `${prose}\n${r.out}`);
    assert.match(r.out, /Task 1: cites scripts\/x\.mjs:(9999|11) — the file has 10 lines/, prose);
  }
  assert.equal(run(task(1, "see `scripts/x.mjs:10` and scripts/x.mjs:1-10"), { files }).code, 0);
});

test("a trailing newline adds no line, and a last line without one still counts", () => {
  const files = { "a/two.txt": "a\nb", "a/one.txt": "a\n" };
  assert.equal(run(task(1, "`a/two.txt:2` and `a/one.txt:1`"), { files }).code, 0);
  assert.match(run(task(1, "`a/one.txt:2`"), { files }).out, /cites a\/one\.txt:2 — the file has 1 lines/);
});

test("a placeholder, glob, URL, import specifier, home or absolute path and a gitignored runtime path are never cited", () => {
  const repo = makeRepo();
  writeInto(repo, ".gitignore", ".devcycle/\n");
  const prose = "`src/<name>.mjs`, `tests/unit/*.test.mjs`, `https://x.dev/a/b.md`, `../../scripts/x.mjs`, " +
    "`./task-files.mjs`, `~/notes/a.md`, `/etc/a.conf`, `$HOME/a.md`, `.devcycle/reports/3.md`";
  const r = run(task(1, prose), { repo });
  assert.equal(r.code, 0, r.out);
});

test("a Files annotation, glob, home path or bare directory is never cited, while a real missing Files path still is", () => {
  const annotation = "- Modify: `a.json` (drop `dispatch.toolCalls` from `required`;\n  keep `stage.path` and state.md alone)";
  for (const entry of [annotation, "- Modify: tests/unit/*.mjs", "- Modify: `tests/*.test.mjs`", "- Modify: `~/.claude/projects/x/y.md`", "- Modify: skills/"]) {
    const r = run(task(1, `**Files:**\n${entry}`), { files: { "a.json": "{}" } });
    assert.equal(r.code, 0, `${entry}\n${r.out}`);
  }
  for (const missing of ["scripts/missing.mjs", "README-missing.md"]) {
    const r = run(task(1, `**Files:**\n- Modify: \`${missing}\` (see \`dispatch.toolCalls\`)`));
    assert.equal(r.code, 1, `${missing}\n${r.out}`);
    assert.match(r.out, new RegExp(`Task 1: cites ${missing.replace(".", "\\.")} — not in the working tree`));
    assert.doesNotMatch(r.out, /dispatch\.toolCalls/);
  }
});

test("a missing Delete or Rename path and a path outside the prose-span charset are still cited", () => {
  for (const entry of ["- Delete: `src/gone/old.mjs`", "- Delete: src/gone/old.mjs", "- Rename: src/old.mjs to src/new.mjs", "- Modify: `app/(shop)/page.tsx`", "- Modify: `packages/@scope/pkg/index.ts`", "- Modify: `docs/café.md`"]) {
    const r = run(task(1, `**Files:**\n${entry}`));
    assert.equal(r.code, 1, `${entry}\n${r.out}`);
  }
});

test("a missing root-level Delete or Rename file is cited, but a slash-bearing word in an annotation is not", () => {
  for (const entry of ["- Delete: old.md", "- Delete: `CHANGELOG.old.md`", "- Rename: old.md to new.md"]) {
    const r = run(task(1, `**Files:**\n${entry}`));
    assert.equal(r.code, 1, `${entry}\n${r.out}`);
  }
  for (const note of ["(set `Content-Type` to `application/json`)", "(e.g. `i/o`)", "(bump v1.2/v1.3)"]) {
    const r = run(task(1, `**Files:**\n- Modify: \`a.json\` ${note}`), { files: { "a.json": "{}" } });
    assert.equal(r.code, 0, `${note}\n${r.out}`);
  }
});

test("a Files entry that is a placeholder, URL or absolute path is never cited", () => {
  for (const entry of ["src/<name>.mjs", "a/b?.mjs", "https://x.dev/a/b.md", "/etc/a.conf"]) {
    const r = run(task(1, `**Files:**\n- Delete: ${entry}`));
    assert.equal(r.code, 0, `${entry}\n${r.out}`);
  }
});

test("a Delete path in a grammar directory is a host file: the plugin root never answers for it", () => {
  const r = run(task(1, "**Files:**\n- Delete: `references/evidence.md`"));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Task 1: cites references\/evidence\.md — not in the working tree/);
});

test("a Test-labelled new file stays created beside an annotated Files line", () => {
  const files = "**Files:**\n- Modify: `a.json` (drop `dispatch.toolCalls`)\n- Test: `tests/unit/new.test.mjs`";
  assert.equal(run(task(1, files), { files: { "a.json": "{}" } }).code, 0);
});

test("a prefixed plugin path resolves under the plugin root; a bare one only inside a grammar directory", () => {
  for (const prose of ["`${CLAUDE_PLUGIN_ROOT}/references/evidence.md`", '`"{{devcycle-root}}/src/plan/plan-check.mjs"`', "`references/evidence.md`"])
    assert.equal(run(task(1, prose)).code, 0, prose);
  assert.equal(run(task(1, "`src/plan/plan-check.mjs`")).code, 1);
  assert.equal(run(task(1, "`${CLAUDE_PLUGIN_ROOT}/references/no-such.md`")).code, 1);
});

test("a reasoned Citation override clears a missing path; a reasonless one is a finding", () => {
  const body = task(1, "**Files:**\n- Modify: `src/gone.mjs`") + "## Plan-check overrides\n\n";
  const cleared = run(`${body}- Citation override: src/gone.mjs — the host generates it at build time\n`);
  assert.equal(cleared.code, 0, cleared.out);
  const bare = run(`${body}- Citation override: src/gone.mjs\n`);
  assert.equal(bare.code, 1, bare.out);
  assert.match(bare.out, /malformed Citation override/);
});

test("an unresolved call-shaped span is a note, never a finding; a tracked or plan-defined one is not, and no repo means no note", () => {
  const repo = makeRepo();
  writeInto(repo, "src/real.mjs", "export function realThing() {}\n");
  const r = run(task(1, "call `fooBar()`, `realThing(x)` and `made()`\n\n(unrun: shape only)\n```js\nfunction made() {}\n```"), { repo });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^brief-facts-check: note: Task 1: names fooBar\(\) — /m);
  assert.doesNotMatch(r.out, /realThing|names made/);
  assert.doesNotMatch(run(task(1, "call `fooBar()`")).out, /note:/);
});

// A fenced block pinned in a task's brief is not asked for a run marker (#314 retired).

// Parallel drafters: a producer's task file may not be written yet when a consumer's gate runs.
const consumer = (dependencies) => task(3, `**Files:**\n- Modify: \`src/new.mjs\`\n\n**Dependencies:** ${dependencies}`);
const draftOf = (text, siblings = {}) => {
  const repo = realpathSync(makeTempDir("bfc-draft-"));
  for (const [name, body] of Object.entries({ "task-3.md": text, ...siblings })) writeInto(repo, `tasks/${name}`, body);
  return briefFactsLeg(text, { planPath: join(repo, "tasks/task-3.md"), repoRoot: repo, draft: true });
};
const wholePlan = (text) => {
  const repo = realpathSync(makeTempDir("bfc-whole-"));
  return briefFactsLeg(text, { planPath: join(repo, "plan.md"), repoRoot: repo });
};

test("--draft defers a path to the whole-plan gate when a named dependency's task file is not on disk yet", () => {
  const r = draftOf(consumer("Task 2"));
  assert.deepEqual(r.findings, []);
  assert.deepEqual(r.notes, ["deferred to the whole-plan gate: src/new.mjs (Task 2 not drafted yet)"]);
});

test("--draft still fails a path when the named dependency is on disk and does not create it", () => {
  const producer = task(2, "**Files:**\n- Create: `src/other.mjs`");
  const r = draftOf(consumer("Task 2"), { "task-2.md": producer });
  assert.deepEqual(r.findings, ["Task 3: cites src/new.mjs — not in the working tree and no task creates it"]);
  assert.deepEqual(r.notes, []);
});

test("--draft still fails a path when no dependency is absent from disk", () => {
  for (const dependencies of ["none", "Task 3"]) {
    const r = draftOf(consumer(dependencies));
    assert.deepEqual(r.findings, ["Task 3: cites src/new.mjs — not in the working tree and no task creates it"], dependencies);
  }
});

test("whole-plan mode never defers a path, whatever its dependencies name", () => {
  const r = wholePlan(consumer("Task 2"));
  assert.deepEqual(r.findings, ["Task 3: cites src/new.mjs — not in the working tree and no task creates it"]);
});

// --- test selectors that match no test (#622) ---

const testCommand = (command, files = "- Modify: `web/src/a.ts`", steps = "") =>
  task(1, `**Files:**\n${files}\n\n**Test command:** \`${command}\`\n\n${steps || "- [ ] step"}`);
const WEB = { "web/package.json": "{}", "web/src/a.ts": "", "web/src/svc/a.spec.ts": "", "web/src/empty/b.ts": "", "tests/unit/x.test.mjs": "" };

test("a selector that matches no test file fails, naming the task, the command and the token to override", () => {
  for (const [command, selector] of [
    ["node --test tests/unit/gone.test.mjs", "tests/unit/gone.test.mjs"],
    ["node --test tests/unit/y*.test.mjs", "tests/unit/y*.test.mjs"],
    ["cd web && npx ng test --include=src/empty", "web/src/empty"],
    ["cd web && npm test -- --include 'src/none/**/*.spec.ts'", "web/src/none/**/*.spec.ts"],
    ["npm --prefix web test -- --include=src/empty", "web/src/empty"],
    ["mocha tests/unit/gone.test.mjs", "tests/unit/gone.test.mjs"],
    ["ng test --include=src/empty", "src/empty"],
    ["supabase test db supabase/tests/gone.sql", "supabase/tests/gone.sql"],
  ]) {
    const r = run(testCommand(command), { files: WEB });
    assert.equal(r.code, 1, `${command}\n${r.out}`);
    assert.ok(r.out.includes(`Task 1: \`${command}\` selects ${selector}, which matches no test file in the working tree and none a task lists`), r.out);
    const cleared = run(`${testCommand(command)}\n- Citation override: ${selector} — the step writes a probe there\n`, { files: WEB });
    assert.equal(cleared.code, 0, cleared.out);
  }
});

test("a selector passes when a test file, a directory of tests, a glob or a listed new test matches", () => {
  for (const command of [
    "node --test tests/unit/x.test.mjs", "node --test tests/unit/*.test.mjs", "cd web && npx ng test --include=src/svc",
    "cd web && npx ng test --include='src/**/*.spec.ts'", "npx ng test --include=src/svc/a.spec.ts",
    "ng test --include=src/svc", "mocha tests/unit/x.test.mjs",
  ]) assert.equal(run(testCommand(command), { files: WEB }).code, 0, command);
  assert.equal(run(testCommand("node --test tests/unit/new.test.mjs", "- Test: `tests/unit/new.test.mjs`"), { files: WEB }).code, 0);
  // The directory a manager option names is where the command runs, not something it selects.
  const pkg = run(testCommand("pnpm --dir apps/e2e test"), { files: { ...WEB, "apps/e2e/package.json": "{}" } });
  assert.equal(pkg.code, 0, pkg.out);
});

test("a specs/ or e2e/ directory passes on files that are named neither .test nor .spec", () => {
  const files = { ...WEB, "specs/unit/login.js": "", "e2e/login.e2e.ts": "" };
  for (const command of ["npx mocha specs/unit", "npx vitest e2e/"]) {
    const r = run(testCommand(command), { files });
    assert.equal(r.code, 0, `${command}\n${r.out}`);
  }
});

test("a test run captured to a file is not held to the file it writes", () => {
  for (const command of [
    "node --test tests/unit/x.test.mjs > .devcycle/tmp/test_output.txt",
    "node --test tests/unit/x.test.mjs 2>&1 > test-results/test/out.log",
    "pytest tests/ --junitxml reports/test_results.xml",
  ]) {
    const r = run(testCommand(command), { files: WEB });
    assert.equal(r.code, 0, `${command}\n${r.out}`);
  }
});

test("a step's test command is held to it; placeholders, substitutions, other tools and quoted commands are not", () => {
  const step = (text) => run(testCommand("node --test tests/unit/x.test.mjs", undefined, `- [ ] ${text}`), { files: WEB });
  assert.equal(step("Run `node --test tests/unit/gone.test.mjs`").code, 1);
  for (const text of ["Run `node --test tests/unit/<name>.test.mjs`", "Run `npx ng test $(grep -rl x src --include=*.spec.ts)`", "Run `npx prettier tests/unit/*.test.ts`"])
    assert.equal(step(text).code, 0, text);
  assert.equal(run(testCommand("node --test tests/unit/x.test.mjs").replace("**Test", "It used `node --test tests/unit/gone*.test.mjs`.\n\n**Test"), { files: WEB }).code, 0);
});

test("a test command on a `Red if` line names breakage, so its selector is not read", () => {
  const redIf = '- Red if "x": `node --test tests/unit/nope.test.mjs` stays green';
  const only = run(testCommand("node --test tests/unit/x.test.mjs", undefined, `- [ ] step\n${redIf}`), { files: WEB });
  assert.equal(only.code, 0, only.out);
  const stepped = run(testCommand("node --test tests/unit/x.test.mjs", undefined, `- [ ] Run \`node --test tests/unit/nope.test.mjs\`\n${redIf}`), { files: WEB });
  assert.equal(stepped.code, 1, stepped.out);
});

test("under --draft a selector waits for a dependency that is not drafted yet", () => {
  const repo = realpathSync(makeTempDir("bfc-draft-"));
  const text = testCommand("node --test tests/unit/later*.test.mjs").replace("**Files:**", "**Dependencies:** Task 2\n\n**Files:**");
  writeInto(repo, "web/src/a.ts", "");
  const leg = briefFactsLeg(text, { planPath: join(repo, "tasks/task-1.md"), repoRoot: repo, draft: true });
  assert.deepEqual(leg.findings, []);
  assert.ok(leg.notes.some((n) => n.startsWith("deferred to the whole-plan gate: tests/unit/later*.test.mjs")), leg.notes.join("\n"));
});

test("a path on disk or listed by a task is read as written, brackets and all", () => {
  const files = { ...WEB, "web/src/[id]/a.spec.ts": "" };
  for (const selector of ["src/[id]/a.spec.ts", "src/[id]"]) {
    const r = run(testCommand(`cd web && npx ng test --include='${selector}'`), { files });
    assert.equal(r.code, 0, r.out);
  }
  const listed = run(testCommand("npx vitest tests/[slug]", "- Test: `tests/[slug]/b.test.ts`"), { files: WEB });
  assert.equal(listed.code, 0, listed.out);
});

const FILTERED = {
  "tests/a_test.go": "", "internal/e2e/a_test.go": "", "e2e/login.spec.ts": TEN, "src/components/__tests__/Button.test.tsx": "",
};

test("a Go package pattern and a runner's path filter pass when a test file answers them", () => {
  for (const command of [
    "go test ./tests/...", "go test ./internal/e2e/...", "go test ./internal/.../e2e",
    "npx playwright test e2e/login", "npx playwright test ./e2e/login", "npx playwright test e2e/login.spec.ts:2",
    "npx vitest run components/__tests__/Button", "npx jest --testPathPattern=components/__tests__/Button",
    "npx jest --testPathPatterns Button", "bun test components/__tests__/Button", "npm test -- components/__tests__/Button",
  ]) {
    const r = run(testCommand(command), { files: { ...WEB, ...FILTERED } });
    assert.equal(r.code, 0, `${command}\n${r.out}`);
  }
  const listed = run(testCommand("npx playwright test e2e/signup", "- Test: `e2e/signup.spec.ts`"), { files: WEB });
  assert.equal(listed.code, 0, listed.out);
});

test("a Go package pattern or a runner's path filter that no test file answers still fails", () => {
  for (const [command, selector] of [
    ["go test ./tests/gone/...", "tests/gone"],
    ["npx playwright test e2e/logout", "e2e/logout"],
    ["npx jest --testPathPattern=components/__tests__/Modal", "components/__tests__/Modal"],
    ["cd web && npx vitest run components/__tests__/Button", "web/components/__tests__/Button"],
  ]) {
    const r = run(testCommand(command), { files: { ...WEB, ...FILTERED } });
    assert.equal(r.code, 1, `${command}\n${r.out}`);
    assert.ok(r.out.includes(`selects ${selector}, which matches no test file`), r.out);
  }
});
