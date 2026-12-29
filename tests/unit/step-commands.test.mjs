import { test } from "node:test";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { baselineErrors, briefCommands, fenceInStep, unmatchedSelectors, wideCommandNotes } from "../../scripts/step-commands.mjs";
import { writeInto } from "./helpers.mjs";

// Whether the last shell fence below the steps in `lines` counts as a step's, with a lead-in that never asks to run it.
function lastFenceInStep(lines) {
  const block = ["- [ ] step", "", ...lines, "```bash", "ls", "```"].join("\n");
  return fenceInStep(block, block.split("\n").lastIndexOf("```bash"), () => false);
}

test("fenceInStep keeps a fence in its step unless the plan marks it as not to be run", () => {
  for (const lines of [["Then:"], ["**Commands:**", ""], ["The file is not needed:"], ["```text", "out", "```", "It prints that. Now:"]])
    assert.equal(lastFenceInStep(lines), true, lines.join(" / "));
  for (const lines of [
    ["Reference only:", ""],
    ["Do not run this:"],
    ["Never execute this:"],
    ["This is not to be run:"],
    ["Shown here, never typed:"],
    ["#### Reference", ""],
    ["#### Reference", "", "The old command:", ""],
  ]) assert.equal(lastFenceInStep(lines), false, lines.join(" / "));
});

const planOf = (gate, block) => `# P\n\n**Verification gate:** \`${gate}\`\n\n${block}`;
const brief = (steps, { evidence = "green-green (behavior-preserving)", pin = null } = {}) => [
  "### Task 1: T", "**Files:**", "- Modify: `packages/web/src/view.ts`", `**Evidence:** ${evidence}`,
  ...(pin ? [`**Test command:** \`${pin}\``] : []), "**Lessons:**", ...steps, "",
].join("\n");
const baseline = (steps, opts, gate = "npm test && npm run build") => baselineErrors(1, brief(steps, opts), planOf(gate, brief(steps, opts)));

test("briefCommands lists code spans and shell-fence lines with their line, never another fence's lines or a comment", () => {
  const text = ["Run `npm test`.", "```bash", "# a note", "$ npm run lint", "```", "```js", "run(`x`);", "```"].join("\n");
  assert.deepEqual(briefCommands(text), [{ line: 0, command: "npm test" }, { line: 3, command: "npm run lint" }]);
});

test("briefCommands joins a wrapped shell-fence line and drops its trailing comment, never a quoted or in-word #", () => {
  const text = [
    "```bash", "npm run lint && \\", "  npm test  # expect green", "echo 'a # b' \"c # d\" ${#x} e#f # gone",
    "echo x # note \\", "$ # a prompt before a comment", "npm ci # don't", 'echo "fix', 'closes # 12" && npm test', "```",
  ].join("\n");
  assert.deepEqual(briefCommands(text), [
    { line: 1, command: "npm run lint && npm test" },
    { line: 3, command: "echo 'a # b' \"c # d\" ${#x} e#f" },
    { line: 4, command: "echo x" },
    { line: 6, command: "npm ci" },
    { line: 7, command: 'echo "fix' },
    { line: 8, command: 'closes # 12" && npm test' },
  ]);
});

test("a baseline step that copies the gate or the test command wrapped or commented in a fence passes", () => {
  assert.deepEqual(baseline(["- [ ] Baseline:", "```bash", "npm test && \\", "  npm run build", "```"]), []);
  assert.deepEqual(baseline(["- [ ] Baseline:", "```bash", "npm run test:web  # expect green", "```"], { pin: "npm run test:web" }), []);
});

test("a baseline step that runs neither the gate nor a declared test command is a finding naming all three", () => {
  const [undeclared, ...rest] = baseline(["- [ ] Baseline: `node --test packages/web/src/view.test.ts` — green."]);
  assert.equal(rest.length, 0);
  assert.match(undeclared, /^Task 1: its baseline step runs `node --test packages\/web\/src\/view\.test\.ts`, not the command its evidence is captured with — run the plan's \*\*Verification gate:\*\* `npm test && npm run build`, or declare the narrower command on a \*\*Test command:\*\* line/);
  const [shortened] = baseline(["- [ ] Baseline: `npm test` — green."], { pin: "npm run test:web" });
  assert.match(shortened, /runs `npm test`, .* run the task's \*\*Test command:\*\* `npm run test:web` or the plan's \*\*Verification gate:\*\*/);
  assert.equal(baseline(["- [ ] Baseline:", "```bash", "npm test", "```"]).length, 1, "a shell fence in step 1 counts");
});

test("a baseline step that runs the gate or the test command, or names no command, passes", () => {
  assert.deepEqual(baseline(["- [ ] Baseline: `npm test && npm run build` — green."]), []);
  assert.deepEqual(baseline(["- [ ] Baseline: `npm run test:web` — green."], { pin: "npm run test:web" }), []);
  assert.deepEqual(baseline(["- [ ] Run the task's **Test command:** on `view.ts` — green.", "- [ ] Then `npm test`."]), []);
  assert.deepEqual(baseline(["- [ ] Write the failing test, run `npm test` — red."], { evidence: "red-green" }), []);
});

test("a baseline step passes when any of its commands is the gate, the test command or a capture helper call", () => {
  const helper = 'node "${CLAUDE_PLUGIN_ROOT}/scripts/capture-evidence.mjs" --task 4 --phase before';
  assert.deepEqual(baseline([`- [ ] Baseline: \`${helper}\` — green.`]), []);
  assert.deepEqual(baseline(["- [ ] Baseline:", "```bash", "node --version", "npm test && npm run build", "```"]), []);
  assert.deepEqual(baseline(["- [ ] Check `git status --porcelain`, then `npm run test:web` — green."], { pin: "npm run test:web" }), []);
  assert.deepEqual(baseline(["- [ ] Check `node --version`, then `./check.sh` — green."], {}, "./check.sh"), []);
  const [finding, ...rest] = baseline(["- [ ] Check `node --version`, then `npm test` — green."]);
  assert.equal(rest.length, 0);
  assert.match(finding, /runs `node --version` and `npm test`, not the command/);
  assert.equal(baseline(["- [ ] Run `node --test scripts/capture-evidence.mjs` — green."]).length, 1, "testing the helper is not calling it");
});

function monorepo(extra = {}) {
  const repo = realpathSync(makeTempDir("step-commands-"));
  const files = {
    "package.json": JSON.stringify({ name: "root", scripts: { lint: "eslint ." } }),
    "packages/web/package.json": JSON.stringify({ name: "@acme/site" }), "packages/web/src/view.ts": "export const v = 1;\n", ...extra,
  };
  for (const [path, text] of Object.entries(files)) writeInto(repo, path, text);
  return repo;
}
const wide = (command, { gate = "npm run lint && node --test", files = ["packages/web/src/view.ts"], repoRoot = monorepo() } = {}) => {
  const block = brief([`- [ ] Run \`${command}\` — clean.`]);
  return wideCommandNotes(1, block, files, { planText: planOf(gate, block), repoRoot });
};

test("a step command that runs a gate tool across the repo is noted when the task's files sit in one package", () => {
  for (const command of ["npx eslint .", "eslint .", "npm run lint", "node --test", "npx --no-install eslint ."]) {
    const notes = wide(command);
    assert.equal(notes.length, 1, command);
    assert.ok(notes[0].startsWith(`Task 1: step command \`${command}\` runs across the whole repo, while the task's files all sit in packages/web — `), notes[0]);
  }
});

test("a step command scoped to the package, by directory, name, file or cd, is not noted", () => {
  for (const command of ["npx eslint packages/web", "cd packages/web && npx eslint .", "npm run lint --workspace @acme/site", "npm run lint -- --filter=web", "node --test src/view.ts"])
    assert.deepEqual(wide(command), [], command);
});

const noteCount = (rows) => {
  for (const [gate, command, count, extra] of rows) assert.equal(noted(gate, command, extra), count, `${gate} / ${command}`);
};

test("a script or subcommand the gate runs through an interpreter is noted when a step runs it across the repo", () => {
  noteCount([
    ["python manage.py test && flake8", "python manage.py test", 1],
    ["php artisan test", "php artisan test --parallel", 1],
    ["node scripts/lint.mjs && npm test", "node scripts/lint.mjs", 1],
    ["npm run check", "node scripts/lint.mjs", 1, { "package.json": JSON.stringify({ scripts: { check: "node scripts/lint.mjs" } }) }],
    ["bun run lint && bun test", "bun run lint", 1],
    ["deno task lint && deno test", "deno task lint", 1],
    ["bun x eslint .", "npx eslint .", 1],
  ]);
});

test("an interpreter's other script, subcommand or a scoped form of the gate's is not noted", () => {
  noteCount([
    ["python manage.py test && flake8", "python other.py", 0],
    ["python manage.py test && flake8", "python manage.py test web", 0],
    ["python manage.py test && flake8", "cd packages/web && python manage.py test", 0],
    ["php artisan test && composer lint", "php artisan test packages/web", 0],
    ["node scripts/lint.mjs && npm test", "node scripts/lint.mjs src/view.ts", 0],
    ["node --test && npm run lint", "node tool.mjs", 0],
    ["bun run lint && bun test", "bun run db:seed", 0],
    ["deno task lint && deno test", "deno task seed", 0],
    ["deno run -A scripts/lint.ts", "deno run -A scripts/seed.ts", 0],
    ["bun x eslint .", "bun x prettier --check .", 0],
  ]);
});

test("where the gate runs a subcommand, only a step that runs the same subcommand is noted", () => {
  noteCount([
    ["go test ./...", "go test -race ./...", 1],
    ["go test ./...", "go build ./...", 0],
    ["make test", "make test -j4", 1],
    ["make test", "make lint", 0],
  ]);
});

test("no note for the gate itself, a tool the gate does not run, a script it does not run, or a task outside one package", () => {
  assert.deepEqual(wide("npm run lint && node --test"), []);
  assert.deepEqual(wide("npx prettier --check ."), []);
  assert.deepEqual(wide("npx eslint .", { gate: "./check.sh" }), []);
  assert.deepEqual(wide("node tool.mjs"), []);
  assert.deepEqual(wide("node tool.mjs", { gate: "node tool.mjs" }), []);
  assert.deepEqual(wide("npx eslint .", { files: ["packages/web/src/view.ts", "README.md"] }), []);
  assert.deepEqual(wide("npx eslint .", { files: ["README.md"] }), []);
});

test("an absolute path or one outside the repo is left out of the package lookup instead of hanging it", () => {
  const repoRoot = realpathSync(makeTempDir("step-commands-"));
  assert.deepEqual(wide("npx eslint .", { gate: "npx eslint .", files: ["/etc/foo/bar.md", "../x/y.md"], repoRoot }), []);
  assert.equal(wide("npx eslint .", { files: ["/etc/foo/bar.md", "packages/web/src/view.ts"] }).length, 1);
});

test("a trailing comment in a fence neither scopes a step command nor hides a copy of the gate", () => {
  const repoRoot = monorepo();
  const notes = (...lines) => {
    const block = brief(["- [ ] Run:", "```bash", ...lines, "```"]);
    return wideCommandNotes(1, block, ["packages/web/src/view.ts"], { planText: planOf("npm run lint && node --test", block), repoRoot });
  };
  assert.deepEqual(notes("npm run lint && \\", "  node --test  # all of it"), []);
  const [note, ...rest] = notes("npx eslint .  # web only later");
  assert.equal(rest.length, 0);
  assert.match(note, /step command `npx eslint \.` runs across the whole repo/);
});

const noted = (gate, command, extra) => wide(command, { gate, repoRoot: monorepo(extra) }).length;

test("options before a package manager's subcommand, or file housekeeping, leave other commands of that executable alone", () => {
  for (const [gate, ...commands] of [
    ["npm --prefix web run lint && npm --prefix web test", "npm ci", "npm run db:seed", "npm --version"],
    ["pnpm -r test", "pnpm install", "pnpm run db:seed", "pnpm --version"],
    ["yarn --cwd web test", "yarn install", "yarn db:seed"],
    ["npm --version && npm test", "npm ci"],
    ["pnpm build", "pnpm install"],
    ["mkdir -p tmp && node --test", "mkdir -p out"],
  ])
    for (const command of commands) assert.equal(noted(gate, command, { "build/out.js": "" }), 0, `${gate} / ${command}`);
});

test("options before a package manager's subcommand do not hide the subcommand", () => {
  for (const [gate, command] of [
    ["npm --prefix web run lint && npm --prefix web test", "npm test"],
    ["pnpm -r test", "pnpm test"],
    ["yarn --cwd=web test", "yarn test"],
    ["pnpm run lint", "pnpm -w run lint"],
    ["npm run lint", "npm run --silent lint"],
  ])
    assert.equal(noted(gate, command), 1, `${gate} / ${command}`);
});

test("a gate script run in another directory is expanded through that directory's package.json", () => {
  const web = { "packages/web/package.json": JSON.stringify({ scripts: { lint: "eslint src" } }) };
  for (const gate of ["npm --prefix packages/web run lint", "pnpm -C packages/web run lint", "yarn --cwd packages/web run lint"])
    assert.equal(noted(gate, "npx eslint .", web), 1, gate);
});

test("a step command that a directory or workspace option points elsewhere is not noted", () => {
  for (const [gate, command] of [
    ["npm run lint", "npm --prefix tools run lint"],
    ["pnpm -r test", "pnpm --filter api test"],
    ["npm test", "npm -w api test"],
  ])
    assert.equal(noted(gate, command), 0, `${gate} / ${command}`);
});

test("a redirect target and an output option's value are not selectors, the arguments around them still are", () => {
  const repoRoot = realpathSync(makeTempDir("step-commands-"));
  writeInto(repoRoot, "tests/unit/a.test.mjs", "");
  const missed = (command) => unmatchedSelectors(brief([`- [ ] Run \`${command}\``]), { repoRoot, created: [], files: [] }).map((m) => m.selector);
  for (const command of [
    ...[">", ">>", "1>", "2>", "&>", "&>>", ">&", "<"].map((op) => `node --test tests/unit/a.test.mjs ${op} out/test_log.txt`),
    "pytest tests/ --junitxml reports/test_results.xml",
    "pytest tests/ --junit-xml reports/test_results.xml --log-file reports/test_run.log --html reports/test_run.html",
    "npx playwright test --output test-results/test/run",
    "npx jest --outputFile reports/test_a.json --coverageDirectory reports/test/coverage",
    "npx vitest run --outputFile.junit reports/test_a.xml",
    "deno test --junit-path reports/test_a.xml",
    "go test -coverprofile reports/test_cover.out ./tests/...",
    "node --test --test-reporter-destination reports/test_a.txt tests/unit/a.test.mjs",
  ]) assert.deepEqual(missed(command), [], command);
  for (const command of [
    "node --test tests/unit/gone.test.mjs > out/test_log.txt",
    "node --test > out/test_log.txt tests/unit/gone.test.mjs",
    "node --test 2>&1 tests/unit/gone.test.mjs",
    "pytest --junitxml reports/test_results.xml tests/unit/gone.test.mjs",
    "pytest --junitxml=reports/test_results.xml tests/unit/gone.test.mjs",
  ]) assert.deepEqual(missed(command), ["tests/unit/gone.test.mjs"], command);
});

test("whatever sits under specs/ or e2e/ answers a selector there, on disk or listed, and nothing there still fails", () => {
  const repoRoot = realpathSync(makeTempDir("step-commands-"));
  writeInto(repoRoot, "specs/unit/login.js", "");
  writeInto(repoRoot, "e2e/login.e2e.ts", "");
  const missed = (command, created = []) => unmatchedSelectors(brief([`- [ ] Run \`${command}\``]), { repoRoot, created, files: [] }).map((m) => m.selector);
  for (const command of ["npx mocha specs/unit", "npx mocha specs/", "npx mocha 'specs/**/*.js'", "npx vitest e2e/", "npx vitest e2e/log"])
    assert.deepEqual(missed(command), [], command);
  for (const command of ["npx mocha specs/api", "npx mocha 'specs/api/*.js'", "npx vitest src/api/e2e"])
    assert.deepEqual(missed(command, ["specs/api/user.js", "src/api/e2e/user.e2e.ts"]), [], command);
  for (const [command, selector] of [["npx mocha specs/gone", "specs/gone"], ["npx vitest e2e/logout", "e2e/logout"], ["npx mocha 'e2e/*.js'", "e2e/*.js"]])
    assert.deepEqual(missed(command), [selector], command);
});

test("a command that opens with a test runner is read, one that only names a runner is not", () => {
  const repoRoot = realpathSync(makeTempDir("step-commands-"));
  writeInto(repoRoot, "tests/unit/a.test.mjs", "");
  const missed = (command) => unmatchedSelectors(brief([`- [ ] Run \`${command}\``]), { repoRoot, created: [], files: [] }).map((m) => m.selector);
  for (const [command, selector] of [
    ["mocha tests/gone.test.js", "tests/gone.test.js"],
    ["CI=1 mocha tests/gone.test.js", "tests/gone.test.js"],
    ["$ mocha tests/gone.test.js", "tests/gone.test.js"],
    ["ng test --include=src/gone", "src/gone"],
    ["playwright test tests/gone.spec.ts", "tests/gone.spec.ts"],
    ["supabase test db supabase/tests/gone.sql", "supabase/tests/gone.sql"],
    ["bunx vitest run tests/gone.test.ts", "tests/gone.test.ts"],
    ["bunx --bun vitest run tests/gone.test.ts", "tests/gone.test.ts"],
  ]) assert.deepEqual(missed(command), [selector], command);
  for (const command of [
    "mocha tests/unit/a.test.mjs", "bunx vitest run unit/a", "grep -rn jest tests/gone.test.js",
    "echo mocha tests/gone.test.js", "bunx prettier tests/gone.test.js",
  ]) assert.deepEqual(missed(command), [], command);
});

test("a path filter is matched as a regular expression only while it has few enough quantifiers to stay quick", () => {
  const repoRoot = realpathSync(makeTempDir("step-commands-"));
  writeInto(repoRoot, "e2e/checkout-payment-flow-with-a-saved-card-and-a-discount-code.spec.ts", "");
  const missed = (selector) => unmatchedSelectors(brief([`- [ ] Run \`npx playwright test '${selector}'\``]), { repoRoot, created: [], files: [] }).map((m) => m.selector);
  for (const selector of ["e2e/check.*card", "e2e/.*payment.*", "e2e/.*?payment.*?card", "e2e/check[a-z]+.payments?"])
    assert.deepEqual(missed(selector), [], selector);
  for (const selector of ["e2e/.*pay.*card.*", "e2e/c?h?e?ckout"])
    assert.deepEqual(missed(selector), [selector], selector);
  // Each would run for minutes or more as a regular expression.
  for (const selector of [`e2e/${".*".repeat(12)}zzz`, `e2e/${".?".repeat(40)}zzz`])
    assert.deepEqual(missed(selector), [selector], selector);
});

test("only a runner that filters by path reads a selector as part of a test file's name", () => {
  const repoRoot = realpathSync(makeTempDir("step-commands-"));
  writeInto(repoRoot, "web/src/e2e/login.spec.ts", "");
  const missed = (command) => unmatchedSelectors(brief([`- [ ] Run \`${command}\``]), { repoRoot, created: [], files: [] }).map((m) => m.selector);
  for (const command of ["npx vitest run e2e/log", "cd web && npx playwright test e2e/log", "npm --prefix web test -- e2e/log"])
    assert.deepEqual(missed(command), [], command);
  for (const command of ["node --test src/e2e/log", "pytest src/e2e/log", "npx ng test --include=src/e2e/log", "npx jest --runTestsByPath src/e2e/log"])
    assert.deepEqual(missed(command), ["src/e2e/log"], command);
});
