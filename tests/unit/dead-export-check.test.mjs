import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync, realpathSync, symlinkSync } from "node:fs";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import "./helpers.mjs";

const SCRIPT = join(process.cwd(), "scripts/dead-export-check.mjs");

function makeFixture(files) {
  const dir = realpathSync(makeTempDir("dead-export-"));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), content, "utf8");
  }
  return dir;
}
const run = (args, cwd) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", cwd });

test("flags an export imported by no module", () => {
  const dir = makeFixture({
    "scripts/a.mjs": "export const used = 1;\nexport const orphan = 2;\n",
    "scripts/b.mjs": "import { used } from './a.mjs';\nconsole.log(used);\n",
  });
  try {
    const res = run(["--dir", dir], dir);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /1 export\(s\) with no non-test importer/);
    assert.match(res.stdout, /a\.mjs:orphan/);
    assert.doesNotMatch(res.stdout, /a\.mjs:used/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a namespace import marks all target exports used", () => {
  const dir = makeFixture({
    "scripts/a.mjs": "export const x = 1;\nexport const y = 2;\n",
    "scripts/b.mjs": "import * as a from './a.mjs';\nconsole.log(a);\n",
  });
  try {
    const res = run(["--dir", dir], dir);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /0 dead/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a static dynamic import marks all target exports used", () => {
  const dir = makeFixture({
    "scripts/a.mjs": "export const x = 1;\n",
    "scripts/b.mjs": "const m = await import('./a.mjs');\nconsole.log(m);\n",
  });
  try {
    const res = run(["--dir", dir], dir);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /0 dead/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a forwarding stub's dynamic import marks nothing used, while its static imports still count", () => {
  const header = "// Forwarding stub, kept until #608 (docs/design/README.md § 20.3): see below.\n";
  const dir = makeFixture({
    "src/plan/moved.mjs": "export const orphan = 1;\n",
    "scripts/moved.mjs": `#!/usr/bin/env node\n${header}await import("../src/plan/moved.mjs");\n`,
    "scripts/lib.mjs": "export const used = 1;\n",
    "scripts/old.mjs": `#!/usr/bin/env node\n${header}import { used } from "./lib.mjs";\nconsole.log(used);\n`,
  });
  try {
    const res = run(["--dir", dir], dir);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /src[\\/]plan[\\/]moved\.mjs:orphan/);
    assert.doesNotMatch(res.stdout, /lib\.mjs:used/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a non-static dynamic import is noted, not silently attributed", () => {
  const dir = makeFixture({
    "scripts/a.mjs": "export const x = 1;\n",
    "scripts/b.mjs": "const name = './a.mjs';\nconst m = await import(name);\nconsole.log(m);\n",
  });
  try {
    const res = run(["--dir", dir], dir);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /unresolved dynamic import/);
    assert.match(res.stdout, /a\.mjs:x/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a fully-used corpus reports 0 dead with exit 0", () => {
  const dir = makeFixture({
    "scripts/a.mjs": "export function f() { return 1; }\n",
    "scripts/b.mjs": "import { f } from './a.mjs';\nf();\n",
  });
  try {
    const res = run(["--dir", dir], dir);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /dead-export-check: ok \(/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("an empty corpus aborts non-zero instead of reporting clean", () => {
  const dir = makeFixture({ "README.md": "# nothing here\n" });
  try {
    const res = run(["--dir", dir], dir);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /dead-export-check: no exporting modules/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("an export imported only from outside scripts/+workflows/ is live (use sites are repo-wide)", () => {
  const dir = makeFixture({
    "scripts/a.mjs": "export const X = 1;\nexport const unusedOrphan = 2;\n",
    "hooks/h.mjs": "import { X } from '../scripts/a.mjs';\nconsole.log(X);\n",
  });
  try {
    const res = run(["--dir", dir], dir);
    assert.equal(res.status, 0, res.stderr);
    // X is imported from hooks/ (outside scripts/+workflows/) and must NOT be flagged dead.
    assert.doesNotMatch(res.stdout, /a\.mjs:X\b/);
    // Non-vacuity: a genuinely-unused export in the same module IS still flagged.
    assert.match(res.stdout, /a\.mjs:unusedOrphan/);
    assert.match(res.stdout, /1 export\(s\) with no non-test importer/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a .js file is ignored: it neither marks exports used nor has its own exports judged", () => {
  const dir = makeFixture({
    "scripts/a.mjs": "export const dead = 1;\n",
    "scripts/consumer.js": "import { dead } from './a.mjs';\nexport const jsThing = 9;\n",
  });
  try {
    const res = run(["--dir", dir], dir);
    assert.equal(res.status, 0, res.stderr);
    // The .js importer does not count, so `dead` has no .mjs importer and IS flagged.
    assert.match(res.stdout, /a\.mjs:dead/);
    // The .js file's own export is never judged, and the file never appears in output.
    assert.doesNotMatch(res.stdout, /consumer\.js/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a dangling symlink under the scan root is skipped, never crashing the walk", (t) => {
  const dir = makeFixture({
    "scripts/a.mjs": "export const used = 1;\nexport const orphan = 2;\n",
    "scripts/b.mjs": "import { used } from './a.mjs';\nconsole.log(used);\n",
  });
  try {
    try {
      symlinkSync("does-not-exist", join(dir, "link"));
    } catch {
      return t.skip("platform cannot create symlinks");
    }
    const res = run(["--dir", dir], dir);
    // A dangling symlink must not crash the process with a raw ENOENT trace: the run
    // completes with exit 0 and a clean dead-export-check summary, having done real work.
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /dead-export-check: 1 export\(s\) with no non-test importer/);
    assert.match(res.stdout, /a\.mjs:orphan/);
    assert.doesNotMatch(res.stderr, /ENOENT|at Object\.<anonymous>/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a --dir with no value fails instead of scanning the cwd", () => {
  const dir = makeFixture({ "scripts/a.mjs": "export const x = 1;\n" });
  try {
    const res = run(["--dir"], dir);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /--dir requires a path argument/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("#183: an .mjs export under workflows/ is no longer an export site", () => {
  const dir = makeFixture({
    "scripts/a.mjs": "export const live = 1;\n",
    "scripts/b.mjs": "import { live } from './a.mjs';\n",
    "workflows/w.mjs": "export const orphanInWorkflows = 1;\n",
  });
  try {
    const res = run(["--dir", dir], dir);
    assert.equal(res.status, 0, res.stderr);
    assert.doesNotMatch(res.stdout, /orphanInWorkflows/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("#183: CommonJS workflows/*.js is named as not covered", () => {
  const dir = makeFixture({
    "scripts/a.mjs": "export const live = 1;\n",
    "scripts/b.mjs": "import { live } from './a.mjs';\n",
    "workflows/lib/x.js": "module.exports = { x: 1 };\n",
  });
  try {
    const res = run(["--dir", dir], dir);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /^dead-export-check: not covered: workflows\/\*\.js \(CommonJS exports are not parsed\)$/m);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("#183: no workflows/ directory, no not-covered line", () => {
  const dir = makeFixture({ "scripts/a.mjs": "export const live = 1;\n", "scripts/b.mjs": "import { live } from './a.mjs';\n" });
  try {
    assert.doesNotMatch(run(["--dir", dir], dir).stdout, /not covered/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("--json prints the dead and the test-only exports as sweep candidates", () => {
  const dir = makeFixture({
    "scripts/a.mjs": "export const used = 1;\n\nexport function orphan() {}\nexport const tested = 3;\n",
    "scripts/b.mjs": "import { used } from './a.mjs';\nconsole.log(used);\n",
    "tests/a.test.mjs": "import { tested } from '../scripts/a.mjs';\n",
  });
  try {
    const res = run(["--json", "--dir", dir], dir);
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(JSON.parse(res.stdout), [
      { kind: "dead-code", file: "scripts/a.mjs", line: 3, symbol: "orphan", detail: "dead-export-check: no importer" },
      { kind: "test-only-code", file: "scripts/a.mjs", line: 4, symbol: "tested", detail: "dead-export-check: imported only by tests" },
    ]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("--json counts a test's namespace import as test use", () => {
  const dir = makeFixture({
    "scripts/a.mjs": "export const x = 1;\n",
    "tests/a.test.mjs": "import * as a from '../scripts/a.mjs';\nconsole.log(a);\n",
  });
  try {
    const res = run(["--json", "--dir", dir], dir);
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(JSON.parse(res.stdout).map((c) => [c.symbol, c.kind]), [["x", "test-only-code"]]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
