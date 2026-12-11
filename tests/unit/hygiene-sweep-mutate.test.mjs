import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { mutateSweep, runSweep } from "../../scripts/hygiene-sweep.mjs";
import { withMutantsDir } from "../../scripts/hygiene-mutation.mjs";
import { gitInit } from "./helpers.mjs";

const SCRIPT = fileURLToPath(new URL("../../scripts/hygiene-sweep.mjs", import.meta.url));
const FIXTURES = new URL("../fixtures/maintain/", import.meta.url);
const TREE = JSON.parse(readFileSync(new URL("mutation-repo.json", FIXTURES), "utf8"));
const recorded = (name) => readFileSync(new URL(`sweep-tool-outputs/${name}`, FIXTURES), "utf8");

function fixtureRepo() {
  const repo = makeTempDir("hyg-mutate-repo-");
  gitInit(repo);
  for (const [rel, text] of Object.entries(TREE)) {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(join(repo, rel), text);
  }
  execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "add", "."]);
  execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "init"]);
  return repo;
}

function listing(dir) {
  const out = [];
  const walk = (d) => { for (const e of readdirSync(d)) { const p = join(d, e); out.push(relative(dir, p)); if (statSync(p).isDirectory()) walk(p); } };
  walk(dir);
  return out.sort();
}

// Plays npm, Stryker and mutmut: each writes its report where its config says, and litters its working directory the way the real tool does.
function fakeTools({ installStatus = 0 } = {}) {
  const cwds = [];
  const runTool = ({ argv, cwd }) => {
    cwds.push(cwd);
    if (argv[0] === "npm") {
      mkdirSync(join(cwd, "node_modules", ".bin"), { recursive: true });
      writeFileSync(join(cwd, "node_modules", ".bin", "stryker"), "");
      return { status: installStatus, stdout: "", stderr: installStatus ? "npm ERR! network\n" : "", error: null };
    }
    if (argv[0].endsWith("stryker")) {
      const config = JSON.parse(readFileSync(argv[2], "utf8"));
      writeFileSync(config.jsonReporter.fileName, recorded("stryker-vitest.json"));
      mkdirSync(join(cwd, "reports"), { recursive: true });
      writeFileSync(join(cwd, "reports", "litter"), "");
      return { status: 0, stdout: "", stderr: "", error: null };
    }
    if (argv[0] === "mutmut" && argv[1] === "--version") return { status: 0, stdout: "mutmut 3.10.0\n", stderr: "", error: null };
    if (argv[0] === "mutmut") {
      const dir = JSON.parse(/mutants_dir = (".*")/.exec(readFileSync(join(cwd, "pyproject.toml"), "utf8"))[1]);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "mutmut-stats.json"), recorded("mutmut-stats.json"));
      writeFileSync(join(dir, "calc.py.meta"), recorded("mutmut-calc.py.meta"));
      mkdirSync(join(cwd, "mutants"), { recursive: true });
      writeFileSync(join(cwd, "mutants", "litter"), "");
      return { status: 0, stdout: "", stderr: "", error: null };
    }
    return { status: 127, stdout: "", stderr: `not faked: ${argv[0]}`, error: null };
  };
  return { runTool, cwds };
}

const onPath = (name) => name === "mutmut" || name === "npm";

function sweptRepo() {
  const repo = fixtureRepo();
  const outDir = join(makeTempDir("hyg-mutate-out-"), "sweep");
  runSweep({ repoRoot: repo, outDir, runTool: () => ({ status: 127, stdout: "", stderr: "", error: "not here" }), onPath: () => false });
  return { repo, outDir };
}

test("mutate refuses to run without the mutation consent, or before run", () => {
  const { repo, outDir } = sweptRepo();
  assert.throws(() => mutateSweep({ repoRoot: repo, outDir, consentMutation: false }), /mutate needs --consent-mutation/);
  assert.throws(() => mutateSweep({ repoRoot: repo, outDir: join(outDir, "nope"), consentMutation: true }), /mutate runs after run: .*candidates\.json not found/);
  const cli = spawnSync("node", [SCRIPT, "mutate", "--out", outDir, "--repo", repo], { encoding: "utf8" });
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /hygiene-sweep: mutate needs --consent-mutation/);
});

test("run leaves the mutation tools waiting for their own consent", () => {
  const { outDir } = sweptRepo();
  const rows = JSON.parse(readFileSync(join(outDir, "coverage.json"), "utf8")).rows.filter((r) => ["stryker", "mutmut"].includes(r.source));
  assert.deepEqual(rows.map((r) => [r.source, r.status, r.note]), [
    ["stryker", "needs-consent", "mutation class: needs this pass's mutation consent, then hygiene-sweep.mjs mutate"],
    ["mutmut", "needs-consent", "mutation class: needs this pass's mutation consent, then hygiene-sweep.mjs mutate"],
  ]);
});

test("mutate runs each tool in a scratch copy, writes nothing to the repo, and adds its candidates", () => {
  const { repo, outDir } = sweptRepo();
  const status = () => execFileSync("git", ["-C", repo, "status", "--porcelain", "--untracked-files=all"], { encoding: "utf8" });
  const before = { status: status(), tree: listing(repo) };
  const { runTool, cwds } = fakeTools();
  const { candidates, rows } = mutateSweep({ repoRoot: repo, outDir, consentMutation: true, runTool, onPath });
  assert.deepEqual({ status: status(), tree: listing(repo) }, before, "the repo is untouched");
  assert.ok(cwds.length > 0 && cwds.every((cwd) => cwd !== repo && !existsSync(cwd)), "every tool ran in a copy, and every copy is gone");
  assert.deepEqual(rows.map((r) => [r.source, r.status]), [["stryker", "ran"], ["mutmut", "ran"]]);
  assert.deepEqual(candidates.map((c) => [c.source, c.file, c.symbol]),
    [["stryker", "src/calc.test.js", "checks age"], ["mutmut", "tests/test_calc.py", "test_checks_age"]]);
  const persisted = JSON.parse(readFileSync(join(outDir, "candidates.json"), "utf8"));
  assert.ok(candidates.every((c) => persisted.candidates.some((p) => p.id === c.id)));
  assert.ok(persisted.clusters.some((cl) => cl.kind === "mutation-blind-test" && cl.anchor === "mutation-blind src/calc.test.js"));
  const coverage = JSON.parse(readFileSync(join(outDir, "coverage.json"), "utf8"));
  assert.ok(coverage.sweeps["test-hygiene"].fullKinds.includes("mutation-blind-test"));
  assert.ok(coverage.fullKinds.includes("mutation-blind-test"));
  assert.equal(coverage.rows.filter((r) => r.source === "stryker").length, 1, "the needs-consent row was replaced");
});

test("a failed install fails that tool's row, the other tool still runs, and the copy is still removed", () => {
  const { repo, outDir } = sweptRepo();
  const { runTool, cwds } = fakeTools({ installStatus: 1 });
  const { rows } = mutateSweep({ repoRoot: repo, outDir, consentMutation: true, runTool, onPath });
  assert.deepEqual(rows.map((r) => [r.source, r.status, r.note]), [["stryker", "failed", "install failed: npm ERR! network"], ["mutmut", "ran", null]]);
  assert.ok(cwds.every((cwd) => !existsSync(cwd)));
  const coverage = JSON.parse(readFileSync(join(outDir, "coverage.json"), "utf8"));
  assert.ok(!coverage.sweeps["test-hygiene"].fullKinds.includes("mutation-blind-test"), "one source failed, so the kind is not full");
});

test("withMutantsDir sets mutants_dir in the copy's pyproject, replacing an earlier value", () => {
  assert.equal(withMutantsDir('[project]\nname = "calc"\n', "/s/mutants"), '[project]\nname = "calc"\n\n[tool.mutmut]\nmutants_dir = "/s/mutants"\n');
  assert.equal(withMutantsDir('[tool.mutmut]\nmutants_dir = "old"\npaths_to_mutate = ["calc.py"]\n', "/s/mutants"),
    '[tool.mutmut]\nmutants_dir = "/s/mutants"\npaths_to_mutate = ["calc.py"]\n');
  assert.equal(withMutantsDir("", "C:\\s\\mutants"), '\n[tool.mutmut]\nmutants_dir = "C:\\\\s\\\\mutants"\n');
});
