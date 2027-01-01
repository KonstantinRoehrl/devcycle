// scripts/test-width.mjs: how wide a command's test run is, over the shapes sessions type.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testWidth } from "../../scripts/test-width.mjs";

const cases = (width, commands) => {
  for (const command of commands) assert.equal(testWidth(command), width, command);
};

test("a suite is every test: a pattern over a directory, the directory, or a runner given no file", () => {
  cases("whole", [
    "node --test tests/unit/*.test.mjs",
    "node --test --test-shard=1/4 tests/unit/*.test.mjs > /tmp/out.txt 2>&1",
    "( node scripts/validate.mjs && env -u DRIVE TMPDIR=/tmp node --test tests/unit/*.test.mjs ) > gate.txt 2>&1; echo $?",
    "for c in lint knip; do npm run $c; done; npm test -- --watch=false",
    "PYTHONPATH=\"$PWD\" venv/bin/python -m pytest tests/ -q",
    "npx playwright test --project=chromium",
    "go test ./...",
  ]);
});

test("files, folders of the suite, name filters and lists the shell fills in are named tests", () => {
  cases("named", [
    "node --test tests/unit/a.test.mjs tests/unit/b.test.mjs",
    "node --test tests/unit/{a,b}.test.mjs",
    "node --test tests/unit/doctor*.test.mjs",
    "node --test --test-name-pattern='one case' tests/unit/*.test.mjs",
    "node --test $(grep -l guard tests/unit/*.test.mjs)",
    "(cd /tmp/copy && rtk proxy node --test tests/unit/a.test.mjs)",
    "venv/bin/python -m pytest tests/core -q",
    "pytest tests/test_a.py::test_one",
    "npm test -- --include='src/app/**/*.spec.ts'",
    "npx playwright test -g 'pinch'",
    "npm run test:tools",
  ]);
});

test("a file or package named after a `test` subcommand is a named run, the suite's directory is not", () => {
  cases("named", [
    "npm test -- tests/unit/a.test.mjs",
    "bun test src/a.test.ts",
    "yarn test src/a.spec.ts",
    "npx playwright test e2e/a.spec.ts",
    "flutter test test/a_test.dart",
    "go test ./pkg/foo",
    "go test -count=1 ./pkg/foo/...",
  ]);
  cases("whole", [
    "npm test",
    "npm test -- tests/",
    "flutter test test",
    "go test -count 1 ./...",
    "go test ./tests/...",
    "mocha test --require test/setup.js",
  ]);
});

test("a package script stays a named run with options before it, the `test` script stays the suite", () => {
  cases("named", [
    "npm --prefix web run test:tools",
    "npm run -s test:tools",
    "npm --prefix web run test-e2e",
    "yarn --cwd web test:unit",
    "pnpm -C web test:unit",
    "npm --silent run test:tools",
  ]);
  cases("whole", [
    "npm --prefix web run test",
    "npm --prefix test-app test",
    "npm --prefix test-app run test",
  ]);
});

test("a test run is found behind wrappers, their options and the brackets of a group", () => {
  cases("whole", [
    "env -u DRIVE node --test tests/unit/*.test.mjs",
    "( node --test tests/unit/*.test.mjs )",
    "/usr/bin/time -p npm test",
    "/usr/bin/timeout -k 5 280 npx playwright test",
    "caffeinate -is npm test",
    "npm --prefix web test",
    "npx ng test",
    "npx mocha",
    "bunx vitest run",
    "claude plugin test .",
    "make test",
    "xcodebuild -scheme App test",
  ]);
  cases("named", [
    "(node --test a.test.mjs)",
    "(cd web && rtk proxy node --test a.test.mjs)",
    "/usr/bin/time -p node --test a.test.mjs",
    "npm run test-e2e",
    "pnpm --filter web test",
    // What a pipe hands to xargs is a list the shell fills in.
    "git diff --name-only | xargs env -u DRIVE node --test",
    "cat list.txt | xargs -n 1 pytest",
  ]);
  cases("none", ["command -v pytest", "xargs grep test", "make build", "(npm run build)"]);
});

test("a command that runs no test has no width, one that only names a test file or quotes a run included", () => {
  cases("none", [
    "npm run build",
    "npx prettier --check src/a.spec.ts",
    "node scripts/validate.mjs",
    "node src/execute/task-dispatch.mjs --task 1 --capture-cmd \"node --test tests/unit/a.test.mjs\"",
    "git status",
    "",
  ]);
});

test("the widest run of a command counts", () => {
  cases("whole", ["node --test tests/unit/a.test.mjs && node --test tests/unit/*.test.mjs"]);
});
