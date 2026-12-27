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

test("a command that runs no test has no width, one that only names a test file or quotes a run included", () => {
  cases("none", [
    "npm run build",
    "npx prettier --check src/a.spec.ts",
    "node scripts/validate.mjs",
    "node scripts/task-dispatch.mjs --task 1 --capture-cmd \"node --test tests/unit/a.test.mjs\"",
    "git status",
    "",
  ]);
});

test("the widest run of a command counts", () => {
  cases("whole", ["node --test tests/unit/a.test.mjs && node --test tests/unit/*.test.mjs"]);
});
