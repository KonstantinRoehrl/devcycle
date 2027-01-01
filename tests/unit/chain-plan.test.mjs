import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { chainPackagesLeg, chainVerdict } from "../../src/plan/chain-plan.mjs";
import { walksInSession } from "../../src/execute/drive-row-core.mjs";
import { packageTests } from "../../src/execute/task-files.mjs";
import { ownTestReds, ownTestsRed } from "../../src/execute/task-ledger.mjs";
import { makeRepo, writeInto } from "./helpers.mjs";

const SCRIPT = resolve("src/plan/chain-plan.mjs");
// `waves` lists how many tasks each wave holds.
function plan(waves, { header = "", file = (n) => `src/f${n}.mjs` } = {}) {
  let n = 0;
  const rows = waves.map((size, i) => `- Wave ${i + 1}: ${Array.from({ length: size }, () => `Task ${(n += 1)}`).join(", ")}`);
  const blocks = Array.from({ length: n }, (_, i) => `### Task ${i + 1}: T\n\n**Files:**\n- Modify: ${file(i + 1)}\n`);
  return `# P\n\n${header}\n\n${blocks.join("\n")}\n## Dispatch Map\n\n${rows.join("\n")}\n`;
}
const offered = (waves) => chainVerdict(plan(waves)).offer;

test("a plan qualifies on two or more waves, a ratio of at least 0.6 and at most 9 tasks", () => {
  assert.equal(offered([1, 1]), true);
  assert.equal(offered([1, 2]), true);
  assert.equal(offered([2, 1, 2]), true, "3 waves over 5 tasks is exactly 0.6");
  assert.equal(offered([2, 2]), false);
  assert.equal(offered([1]), false);
  assert.equal(offered(Array(9).fill(1)), true);
  assert.equal(offered(Array(10).fill(1)), false);
  assert.equal(chainVerdict("# no map\n").offer, false);
  assert.match(chainVerdict(plan([2, 2])).reason, /0\.5/);
});

test("the package tests line maps each directory to its command, and an absent one to nothing", () => {
  const header = "**Package tests:** `.`: `npm test`; `packages/a`: `cd packages/a && npm test; true`";
  assert.deepEqual([...packageTests(plan([1, 1], { header }))], [[".", "npm test"], ["packages/a", "cd packages/a && npm test; true"]]);
  assert.equal(packageTests(plan([1, 1])).size, 0);
});

test("a qualifying plan names a command for every package its files sit in; another plan needs none", () => {
  const repo = makeRepo();
  writeInto(repo, "package.json", "{}");
  writeInto(repo, "packages/a/package.json", "{}");
  const file = (n) => (n === 1 ? "src/x.mjs" : "packages/a/y.mjs");
  const findings = (waves, header) => chainPackagesLeg(plan(waves, { header, file }), { repoRoot: repo }).findings;
  assert.equal(findings([1, 1], "**Package tests:** `.`: `npm test`").length, 1);
  assert.match(findings([1, 1], "**Package tests:** `.`: `npm test`")[0], /packages\/a/);
  assert.deepEqual(findings([1, 1], "**Package tests:** `.`: `npm test`; `packages/a`: `npm test -w a`"), []);
  assert.deepEqual(findings([2, 2], ""), []);
});

test("a manifest the plan creates makes its directory a package that needs a command of its own", () => {
  const repo = makeRepo();
  writeInto(repo, "package.json", "{}");
  writeInto(repo, "packages/a/package.json", "{}");
  const header = "**Package tests:** `.`: `npm test`";
  const unnamed = (...files) => chainPackagesLeg(plan([1, 1], { header, file: (n) => files[n - 1] }), { repoRoot: repo })
    .findings.map((finding) => /no full test command for package `([^`]+)`/.exec(finding)?.[1]);
  assert.deepEqual(unnamed("packages/new/package.json", "packages/new/src/x.mjs"), ["packages/new"]);
  assert.deepEqual(unnamed("apps/New/New.csproj", "src/y.mjs"), ["apps/New"]);
  assert.deepEqual(unnamed("package.json", "packages/a/y.mjs"), ["packages/a"], "the nearer manifest on disk still wins");
});

// The package lookup walks up until ".", so without a root manifest an absolute path would never end it.
test("a qualifying plan listing an absolute path is refused instead of looked up", () => {
  const repo = makeRepo();
  writeInto(repo, "package.json", "{}");
  const text = plan([1, 1], { header: "**Package tests:** `.`: `npm test`", file: (n) => (n === 1 ? "/outside/x.mjs" : "src/y.mjs") });
  const { findings } = chainPackagesLeg(text, { repoRoot: repo });
  assert.equal(findings.length, 1);
  assert.match(findings[0], /^\/outside\/x\.mjs is not a repo-relative path/);
});

test("only a manual row with walk=session walks in the session", () => {
  assert.equal(walksInSession("manual chosen=2026-12-30T10:00:00Z via=answer walk=session"), true);
  assert.equal(walksInSession("manual chosen=2026-12-30T10:00:00Z via=answer"), false);
  assert.equal(walksInSession("auto model=m walk=session"), false);
  assert.equal(walksInSession(null), false);
});

test("failed tries are counted from the user's latest decision on", () => {
  const red = { event: "gate", outcome: ownTestsRed(1) };
  assert.equal(red.outcome, "red (own tests: exit 1)");
  assert.equal(ownTestReds([red, red, { event: "gate", outcome: "retried (red, then green)" }]), 2);
  assert.equal(ownTestReds([red, red, red, { event: "user-decision", outcome: "try again" }, red]), 1);
});

test("offer prints the verdict planning keys on", () => {
  const repo = makeRepo();
  const offer = (waves) => {
    writeInto(repo, "docs/plan.md", plan(waves));
    const r = spawnSync(process.execPath, [SCRIPT, "offer", "--plan", "docs/plan.md"], { cwd: repo, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  assert.equal(offer([1, 1]).offer, true);
  assert.equal(offer([2, 2]).offer, false);
});

test("accept writes the row for a qualifying plan and refuses any other, leaving the state file alone", () => {
  const accept = (waves, header) => {
    const repo = makeRepo();
    writeInto(repo, "package.json", "{}");
    writeInto(repo, "docs/plan.md", plan(waves, { header }));
    writeInto(repo, ".devcycle/state.md", "# devcycle state\n- stage: planning\n- plan: docs/plan.md\n- drive: auto model=m\n");
    const r = spawnSync(process.execPath, [SCRIPT, "accept", "--state", ".devcycle/state.md"], { cwd: repo, encoding: "utf8" });
    return { r, state: readFileSync(join(repo, ".devcycle/state.md"), "utf8") };
  };
  const yes = accept([1, 1], "**Package tests:** `.`: `npm test`");
  assert.equal(yes.r.status, 0, yes.r.stderr);
  assert.match(yes.state, /^- drive: manual chosen=\S+ via=answer walk=session$/m);
  assert.doesNotMatch(yes.state, /drive: auto/);
  for (const [waves, header] of [[[2, 2], "**Package tests:** `.`: `npm test`"], [[1, 1], ""]]) {
    const no = accept(waves, header);
    assert.equal(no.r.status, 1);
    assert.match(no.state, /^- drive: auto model=m$/m);
  }
});
