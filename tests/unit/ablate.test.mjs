import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseGuards, applyRemoval } from "../../scripts/ablate.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { writeInto, gitInit, commitAll } from "./helpers.mjs";

const REPO = process.cwd();
const CLI = join(REPO, "scripts/ablate.mjs");
const cli = (args, cwd) => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [CLI, ...args], { cwd, env, encoding: "utf8" });
};

const RULE = "export function limit(n) {\n  if (n > 3) return 3;\n  return n;\n}\nexport const unused = 1;\n";
const RULE_TEST =
  'import { test } from "node:test";\nimport assert from "node:assert/strict";\n' +
  'import { limit } from "../../scripts/rule.mjs";\n' +
  'test("limit caps at three", () => assert.equal(limit(5), 3));\n';
const design = (children) =>
  `# Design\n\n## 19. Promises\n\nIntro.\n\n- **P1** Limits hold.\n${children.join("\n")}\n\n---\n\n## 20. Compatibility\n\nText.\n`;
const GOOD = '  - `P1a` guard `tests/unit/rule.test.mjs` "limit caps at three" remove lines `if \\(n > 3\\)` in `scripts/rule.mjs`';

function repo(children, extra = {}) {
  const dir = makeTempDir("ablate-test-");
  writeInto(dir, "docs/design/README.md", design(children));
  writeInto(dir, "scripts/rule.mjs", RULE);
  writeInto(dir, "tests/unit/rule.test.mjs", RULE_TEST);
  for (const [p, t] of Object.entries(extra)) writeInto(dir, p, t);
  gitInit(dir, ["-b", "main"]);
  commitAll(dir, "fixture");
  return dir;
}

test("parseGuards reads guard and eval lines from section 19 only", () => {
  const text = design([GOOD, "  - `P1b` eval `evals/p1b-case` (authored, never run)",
    '  - `P1c` guard `tests/unit/rule.test.mjs` "limit caps at three" remove section `## Gate` in `playbooks/x.md`']);
  const { guards, evals, errors } = parseGuards(text);
  assert.deepEqual(errors, []);
  assert.deepEqual(guards.map((g) => [g.id, g.promise, g.removal.kind, g.removal.target, g.removal.path]), [
    ["P1a", "P1", "lines", "if \\(n > 3\\)", "scripts/rule.mjs"],
    ["P1c", "P1", "section", "## Gate", "playbooks/x.md"],
  ]);
  assert.equal(guards[0].name, "limit caps at three");
  assert.deepEqual(evals, [{ id: "P1b", promise: "P1", dir: "evals/p1b-case" }]);
});

test("parseGuards reports a malformed line, a duplicate id, a file removal and a bare promise", () => {
  const text = design([GOOD, GOOD, "  - `P1e` guard tests/unit/rule.test.mjs limit",
    '  - `P1f` guard `tests/unit/rule.test.mjs` "x" remove file `scripts/rule.mjs`']);
  const bare = text.replace("## 20.", "- **P2** Nothing guards this.\n\n## 20.");
  const { errors } = parseGuards(bare);
  assert.equal(errors.length, 4, errors.join("\n"));
  assert.ok(errors.some((e) => /P1a/.test(e) && /duplicate/i.test(e)));
  assert.ok(errors.some((e) => /P2/.test(e)));
  assert.ok(errors.some((e) => /^a promise guard may not remove a whole file.*\(P1f\)/.test(e)), errors.join("\n"));
});

test("applyRemoval drops matching lines, or a section up to the next heading of its level outside fences", () => {
  assert.equal(applyRemoval("a\nb1\nc\nb2\n", { kind: "lines", target: "^b" }), "a\nc\n");
  assert.equal(applyRemoval("a\n", { kind: "lines", target: "^z" }), null);
  const md = "# T\n\n## Gate\n\nkeep out\n\n```\n## not a heading\n```\n\n### Sub\n\nx\n\n## Next\n\ny\n";
  assert.equal(applyRemoval(md, { kind: "section", target: "## Gate" }), "# T\n\n## Next\n\ny\n");
  assert.equal(applyRemoval(md, { kind: "section", target: "## Missing" }), null);
});

test("--promises proves a guard that goes red without its rule and lists eval cases as unverified", () => {
  const dir = repo([GOOD, "  - `P1b` eval `evals/p1b-case` (authored, never run)"],
    { "evals/p1b-case/prompt.md": "---\nmodel: sonnet\n---\nHi\n", "evals/p1b-case/graders/g.md": "---\ntype: llm\n---\nPASS if hi.\n" });
  try {
    const r = cli(["--promises"], dir);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^ablate: P1a proven \(tests\/unit\/rule\.test\.mjs › limit caps at three\)$/m);
    assert.match(r.stdout, /^ablate: P1b eval evals\/p1b-case \(authored, never run\)$/m);
    assert.match(r.stdout, /^ablate: 1 guard\(s\) proven, 1 eval case\(s\) unverified$/m);
    const json = JSON.parse(cli(["--promises", "--json"], dir).stdout);
    assert.deepEqual(json.guards, [{ id: "P1a", status: "proven" }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const failing = [
  ["a guard that stays green", '  - `P1a` guard `tests/unit/rule.test.mjs` "limit caps at three" remove lines `^export const unused` in `scripts/rule.mjs`', /stays green after removal/],
  ["a test name that matches nothing", '  - `P1a` guard `tests/unit/rule.test.mjs` "no such test" remove lines `if \\(n > 3\\)` in `scripts/rule.mjs`', /matched no test/],
  ["a removal that matches nothing", '  - `P1a` guard `tests/unit/rule.test.mjs` "limit caps at three" remove lines `^zzz` in `scripts/rule.mjs`', /removal matched nothing/],
  ["a removal that breaks syntax", '  - `P1a` guard `tests/unit/rule.test.mjs` "limit caps at three" remove lines `^}` in `scripts/rule.mjs`', /removal breaks scripts\/rule\.mjs syntax/],
  ["a removal that breaks the test's import", '  - `P1a` guard `tests/unit/rule.test.mjs` "limit caps at three" remove lines `^\\}$|^  return n;$|if \\(n > 3\\)|^export function limit` in `scripts/rule.mjs`', /removal breaks the test's import, so the test never ran/],
];
for (const [label, line, reason] of failing) {
  test(`--promises fails ${label}`, () => {
    const dir = repo([line]);
    try {
      const r = cli(["--promises"], dir);
      assert.equal(r.status, 1, r.stdout);
      assert.match(r.stdout, reason);
      assert.match(r.stdout, /^ablate: 1 of 1 guard\(s\) failed$/m);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

// The same rule as a script the test runs as a subprocess, so a broken script never fails to load here.
const CLI_RULE =
  'import { cap } from "./cap-lib.mjs";\nconst limit = 3;\nconst n = Number(process.argv[2]);\n' +
  'if (n <= limit) process.exit(0);\nthrow new Error(`over the limit: ${cap(n)}`);\n';
const CLI_LIB = "#!/usr/bin/env node\n// The cap.\n/* Its\n   helpers. */\nexport const cap = (n) => n;\nexport const other = 1;\n";
const CLI_TEST =
  'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { spawnSync } from "node:child_process";\n' +
  'const run = (n) => spawnSync(process.execPath, ["scripts/cap.mjs", n], { encoding: "utf8" });\n' +
  'test("over three is refused, three is not", () => {\n' +
  '  assert.equal(run("3").status, 0);\n  assert.match(run("5").stderr, /over the limit: 5/);\n});\n';
const subprocessResult = (target, path = "scripts/cap.mjs") => {
  const dir = repo(
    [`  - \`P1a\` guard \`tests/unit/cap.test.mjs\` "over three is refused, three is not" remove lines \`${target}\` in \`${path}\``],
    { "scripts/cap.mjs": CLI_RULE, "scripts/cap-lib.mjs": CLI_LIB, "scripts/cap.txt": "3\n", "tests/unit/cap.test.mjs": CLI_TEST }
  );
  try {
    return cli(["--promises"], dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const crashing = [
  ["deletes a name a script the test runs still uses", ["^const limit"], /removal deletes a name that a script the test runs still uses \(ReferenceError: limit is not defined\)/],
  ["deletes an export a script the test runs imports", ["^export const cap", "scripts/cap-lib.mjs"], /still uses \(SyntaxError: .*does not provide an export named 'cap'\)/],
  ["leaves no code in the file", ["."], /removal leaves no code in scripts\/cap\.mjs/],
  ["leaves only a shebang and comments in a script", ["^export", "scripts/cap-lib.mjs"], /removal leaves no code in scripts\/cap-lib\.mjs/],
  ["empties a file that is not a script", [".", "scripts/cap.txt"], /removal leaves no code in scripts\/cap\.txt/],
];
for (const [label, args, reason] of crashing) {
  test(`--promises fails a removal that ${label}`, () => {
    const r = subprocessResult(...args);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, reason);
  });
}

// Each changes what the script decides, and the script then fails on purpose or by the changed path.
for (const [label, target] of [
  ["now refuses with an uncaught error of its own", "^if \\(n <= limit\\)"],
  ["no longer refuses", "^throw new Error"],
]) {
  test(`--promises proves a removal after which a script the test runs ${label}`, () => {
    const r = subprocessResult(target);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^ablate: P1a proven /m);
  });
}

test("--promises fails a guard already red before removal", () => {
  const dir = repo([GOOD], { "scripts/rule.mjs": "export function limit(n) {\n  if (n > 3) return 4;\n  return n;\n}\n" });
  try {
    const r = cli(["--promises"], dir);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /red before removal/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--promises runs nothing on a grammar error, a missing eval case or outside git", () => {
  const bad = repo(["  - `P1a` guard nonsense"]);
  const noEval = repo([GOOD, "  - `P1b` eval `evals/missing` (authored, never run)"]);
  const plain = makeTempDir("ablate-plain-");
  writeInto(plain, "docs/design/README.md", design([GOOD]));
  try {
    assert.equal(cli(["--promises"], bad).status, 1);
    assert.equal(cli(["--promises"], noEval).status, 1);
    const r = cli(["--promises"], plain);
    assert.equal(r.status, 1);
    assert.match(r.stdout + r.stderr, /needs a git checkout/);
    assert.equal(cli(["--bogus"], bad).status, 2);
  } finally {
    for (const d of [bad, noEval, plain]) rmSync(d, { recursive: true, force: true });
  }
});

test("--file reports which tests go red as each section is removed and never gates", () => {
  const doc = "# Demo\n\n## Gate\n\nRun the gate.\n\n## Notes\n\nFree text.\n";
  const docTest =
    'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { readFileSync } from "node:fs";\n' +
    'test("the demo names its gate", () => assert.match(readFileSync("playbooks/demo.md", "utf8"), /^## Gate$/m));\n';
  const dir = repo([GOOD], { "playbooks/demo.md": doc, "tests/unit/demo.test.mjs": docTest });
  try {
    const r = cli(["--file", "playbooks/demo.md"], dir);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^ablate: playbooks\/demo\.md ## Gate: red — tests\/unit\/demo\.test\.mjs › the demo names its gate$/m);
    assert.match(r.stdout, /^ablate: playbooks\/demo\.md ## Notes: no test went red$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("validate.mjs and ablate.mjs can be imported with no entry script, and run nothing then (#763)", () => {
  for (const name of ["validate", "ablate"]) {
    const url = pathToFileURL(join(REPO, "scripts", `${name}.mjs`)).href;
    const r = spawnSync(process.execPath, ["-e", `import(${JSON.stringify(url)})`], { cwd: REPO, encoding: "utf8" });
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, "", ""], name);
  }
});
