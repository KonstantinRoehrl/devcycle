import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { exitCheck } from "../../scripts/exit-check.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { commitAll, makeRepo, sh, writeInto } from "./helpers.mjs";

const RUN = "0123456789abcdef";
const LINE = "**Package tests:** `.`: `node ok.mjs`; `pkg`: `node pkg/check.mjs`";
const planText = (line = LINE, gate = "node ok.mjs", evidence = null) => ["# Plan", "", `**Verification gate:** \`${gate}\``, line, "",
  "### Task 1: a", "", "**Files:**", "- Modify: pkg/a.txt", "", ...(evidence ? [`**Evidence:** ${evidence}`, ""] : []), "### Task 2: b", "", "**Files:**", "- Modify: root.txt", "",
  "## Dispatch Map", "", "- Wave 1: Task 1", "- Wave 2: Task 2", ""].join("\n");
const done = (n) => `- [2026-12-30T10:00:00Z] task=${n} event=committed outcome=green gate passed ref=abc1234`;

// nth.mjs counts its runs in a file outside the proof worktree and is red on the runs it is given.
const NTH = 'import { appendFileSync, readFileSync } from "node:fs";\nconst [counter, ...red] = process.argv.slice(2);\nappendFileSync(counter, "x");\nprocess.exit(red.includes(String(readFileSync(counter, "utf8").length)) ? 1 : 0);\n';
const redOnRuns = (...runs) => `node nth.mjs "${join(makeTempDir("exit-check-nth-"), "runs").replaceAll("\\", "/")}" ${runs.join(" ")}`;

// pkg/check.mjs prints a clean count and exits by what pkg/a.txt says, as the benchmark's red package did.
function cycle({ baseText = "good\n", text = "good\n", line = LINE, tasks = [1, 2], gate = "node ok.mjs", evidence = null, extra = {} } = {}) {
  const root = makeRepo();
  writeInto(root, ".gitignore", ".devcycle/\nlocal.cfg\n");
  writeInto(root, "nth.mjs", NTH);
  writeInto(root, "package.json", "{}");
  writeInto(root, "pkg/package.json", "{}");
  writeInto(root, "lib/package.json", "{}");
  writeInto(root, "lib/m.js", "export default 1;\n");
  writeInto(root, "ok.mjs", "process.exit(0);\n");
  writeInto(root, "ok.test.mjs", "");
  writeInto(root, "pkg/check.mjs", 'import { readFileSync } from "node:fs";\nconsole.log("# pass 1\\n# fail 0");\nprocess.exit(readFileSync("pkg/a.txt", "utf8").startsWith("good") ? 0 : 1);\n');
  writeInto(root, "pkg/a.txt", baseText);
  writeInto(root, "root.txt", "seed\n");
  writeInto(root, "docs/plan.md", planText(line, gate, evidence));
  for (const [path, content] of Object.entries(extra)) writeInto(root, path, content);
  commitAll(root, "chore: base");
  const base = sh("git", ["rev-parse", "HEAD"], { cwd: root }).trim();
  sh("git", ["switch", "-qc", "feat/x"], { cwd: root });
  writeInto(root, "pkg/a.txt", `${text}changed\n`);
  writeInto(root, "root.txt", "changed\n");
  commitAll(root, "feat: x");
  writeInto(root, ".devcycle/ledger.md", ["Plan: `docs/plan.md`", "", ...tasks.map(done), ""].join("\n"));
  writeInto(root, ".devcycle/evidence/base-gate.txt", `# devcycle-cmd: ${gate}\nran\n# exit 0\n`);
  writeInto(root, ".devcycle/state.md", ["# devcycle state", "- stage: execution", `- root: ${root}`, `- branch: feat/x (cut from main at ${base})`,
    "- size: none", "- plan: docs/plan.md", `- run: ${RUN}`, "- drive: manual chosen=2026-12-30T10:00:00Z via=answer walk=session", "- updated: 2026-12-30T10:00:00Z", ""].join("\n"));
  return { root, base, check: (checked = line) => exitCheck({ root, planText: planText(checked, gate, evidence), ledgerPath: join(root, ".devcycle/ledger.md"), base }) };
}

const REVIEW = ["review", "--lens-review", "--class", "convention"];
const CLOSE = ["close", "--status", "resolved", "--rounds", "1", "--lens-review"];
const closeOver = (reds) => ["close", "--status", "exhausted-with-residue", "--residue", String(reds), "--carried-to", "branch-review", "--rounds", "1", "--lens-review"];
function fastPath() {
  const env = { ...process.env, DEVCYCLE_RUNS_DIR: makeTempDir("exit-check-runs-") };
  delete env.CLAUDE_CODE_SESSION_ID;
  return (root, ...args) => spawnSync(process.execPath, [resolve("scripts/fast-path.mjs"), ...args], { cwd: root, encoding: "utf8", env });
}

test("green needs the gate and every touched package's command, each captured", () => {
  const { root, check } = cycle();
  const r = check();
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.checks.map((c) => [c.name, c.status]), [["gate", 0], [".", 0], ["pkg", 0]]);
  for (const c of r.checks) assert.ok(existsSync(join(root, c.evidence)), c.evidence);
});

test("a package that prints no failure but exits 1 is red, and a red the base shares says so", () => {
  const own = cycle({ text: "bad\n" }).check();
  assert.equal(own.ok, false);
  assert.match(own.reason, /pkg/);
  assert.deepEqual(own.checks.map((c) => [c.name, c.status, c.redOnBase]), [["gate", 0, false], [".", 0, false], ["pkg", 1, false]]);
  assert.equal(cycle({ baseText: "bad\n", text: "bad\n" }).check().checks.at(-1).redOnBase, true);
});

test("a red on HEAD is run once more, and the rerun decides", () => {
  const { root, check } = cycle({ gate: redOnRuns(1) });
  const r = check();
  assert.equal(r.ok, true, r.reason);
  assert.equal(readFileSync(join(root, r.checks[0].evidence), "utf8").match(/^# exit \d+$/gm).join(), "# exit 1,# exit 0");
});

test("a red is inherited only when the base is red twice, and names where the base run is kept", () => {
  const withPkg = (command) => `**Package tests:** \`.\`: \`node ok.mjs\`; \`pkg\`: \`${command}\``;
  const flaky = cycle({ line: withPkg(redOnRuns(1, 2, 3)) }).check().checks.at(-1);
  assert.deepEqual([flaky.status, flaky.redOnBase], [1, false]);
  const { root, check } = cycle({ baseText: "bad\n", text: "bad\n" });
  const [gate, , pkg] = check().checks;
  assert.equal(gate.baseEvidence, undefined, "a green is not tried on the base");
  assert.deepEqual([pkg.redOnBase, pkg.baseEvidence], [true, ".devcycle/evidence/exit-package-2-base.txt"]);
  assert.equal(readFileSync(join(root, pkg.baseEvidence), "utf8").match(/^# exit 1$/gm).length, 2);
});

test("the plan's proof paths reach the proof on HEAD and on the base", () => {
  const needsConfig = "node -e \"require('fs').readFileSync('local.cfg')\" && node pkg/check.mjs";
  const line = `**Package tests:** \`.\`: \`node ok.mjs\`; \`pkg\`: \`${needsConfig}\`\n**Proof paths:** copy local.cfg`;
  const proved = (text) => {
    const { root, check } = cycle({ line, text });
    writeInto(root, "local.cfg", "");
    return check();
  };
  const green = proved("good\n");
  assert.equal(green.ok, true, green.reason);
  const own = proved("bad\n").checks.at(-1);
  assert.deepEqual([own.status, own.redOnBase], [1, false], "the base is green only with the proof paths");
});

test("the cycle's own plan and spec files do not make a package touched", () => {
  const { root, check } = cycle();
  const state = join(root, ".devcycle/state.md");
  writeInto(root, ".devcycle/state.md", readFileSync(state, "utf8").replace("- plan: docs/plan.md", "- plan: lib/plan.md\n- spec: lib/spec.md (approved)"));
  writeInto(root, "lib/plan.md", "plan\n");
  writeInto(root, "lib/spec.md", "spec\n");
  commitAll(root, "docs: plan and spec");
  const r = check();
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.checks.map((c) => c.name), ["gate", ".", "pkg"]);
  writeInto(root, "lib/m.js", "export default 2;\n");
  commitAll(root, "feat: change lib");
  assert.match(check().reason, /package lib$/);
});

test("a touched package with no command, or an uncommitted task, refuses before anything runs", () => {
  const bare = cycle({ line: "**Package tests:** `.`: `node ok.mjs`" }).check();
  assert.deepEqual([bare.ok, bare.checks], [false, []]);
  assert.match(bare.reason, /pkg/);
  const open = cycle({ tasks: [1] }).check();
  assert.deepEqual([open.ok, open.checks], [false, []]);
  assert.match(open.reason, /2/);
});

for (const [what, change] of [
  ["a file moved out of it", (root) => sh("git", ["mv", "lib/m.js", "m.js"], { cwd: root })],
  ["a change to its lockfile alone", (root) => writeInto(root, "lib/package-lock.json", "{}")],
  ["a change under its build directory alone", (root) => writeInto(root, "lib/build/x.js", "")],
]) {
  test(`a package is touched by ${what}`, () => {
    const { root, check } = cycle();
    change(root);
    commitAll(root, "feat: change lib");
    const bare = check();
    assert.deepEqual([bare.ok, bare.checks], [false, []]);
    assert.match(bare.reason, /package lib$/);
    assert.deepEqual(check(`${LINE}; \`lib\`: \`node ok.mjs\``).checks.map((c) => c.name), ["gate", ".", "lib", "pkg"]);
  });
}

test("a proof that could not run says so, with its reason, on HEAD or on the base", () => {
  const head = cycle();
  writeInto(head.root, ".git/worktrees", "a file where git keeps worktree registrations\n");
  const unrun = head.check();
  assert.equal(unrun.ok, false);
  assert.match(unrun.reason, /gate could not run \([^)]*exit-gate\.txt\): devcycle: the proof worktree could not be made: /);

  const { root, base, check } = cycle({ text: "bad\n" });
  writeInto(root, ".git/hooks/post-checkout", `#!/bin/sh\n[ "$2" != ${base} ] || { echo no-base-here >&2; exit 1; }\n`);
  chmodSync(join(root, ".git/hooks/post-checkout"), 0o755);
  const unproven = check();
  assert.match(unproven.reason, /pkg \(exit 1, [^)]*\), not proven on the base: devcycle: the proof worktree could not be made: [\s\S]*no-base-here/);
  assert.equal(unproven.checks.at(-1).redOnBase, false);
  assert.equal(fastPath()(root, ...REVIEW).status, 1, "an unproven base leaves the red the branch's own, never a question");
});

test("a plan gate that names one test file is still the whole gate to the in-session review", () => {
  const { root } = cycle({ gate: "node --test ok.test.mjs" });
  const r = fastPath()(root, ...REVIEW);
  assert.equal(r.status, 0, r.stderr);
});

test("a red the base cannot have, for want of the package or its command's file, is the branch's own", () => {
  const { root, check } = cycle();
  writeInto(root, "new/package.json", "{}");
  writeInto(root, "new/check.mjs", "process.exit(1);\n");
  commitAll(root, "feat: new package");
  for (const command of ["node new/check.mjs", "node -e \"process.exit(1)\""]) {
    const last = check(`${LINE}; \`new\`: \`${command}\``).checks.find((c) => c.name === "new");
    assert.deepEqual([last.status, last.redOnBase], [1, false], command);
  }
  writeInto(root, "pkg/added.mjs", "process.exit(1);\n");
  commitAll(root, "feat: a new file in a package the base has");
  const added = check("**Package tests:** `.`: `node ok.mjs`; `pkg`: `node pkg/added.mjs`; `new`: `node ok.mjs`").checks.at(-1);
  assert.deepEqual([added.name, added.status, added.redOnBase], ["pkg", 1, false]);
});

test("fast-path review and close take an in-session run to the stage boundary and leave the stage alone", () => {
  const fast = fastPath();
  const { root } = cycle();
  assert.equal(fast(root, ...CLOSE).status, 1, "close needs the report review writes");
  const r = fast(root, ...REVIEW);
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(join(root, ".devcycle/reports/fast.md"), "utf8"), /- After: \.devcycle\/evidence\/exit-gate\.txt \(exit 0\)/);
  const closed = fast(root, ...CLOSE);
  assert.equal(closed.status, 0, closed.stderr);
  assert.match(closed.stdout, /stage-boundary\.mjs.*--completed execution --next branch-review/);
  assert.match(readFileSync(join(root, ".devcycle/state.md"), "utf8"), /^- stage: execution$/m);
  writeInto(root, "root.txt", "later\n");
  commitAll(root, "feat: later");
  assert.equal(fast(root, ...CLOSE).status, 1, "a commit after the exit check is unproven");
  assert.equal(fast(cycle({ text: "bad\n" }).root, ...REVIEW).status, 1);
  assert.equal(fast(cycle({ baseText: "bad\n", text: "bad\n" }).root, ...REVIEW).status, 3, "a red the base shares is the user's decision");
  const walked = cycle().root;
  writeInto(walked, ".devcycle/state.md", readFileSync(join(walked, ".devcycle/state.md"), "utf8").replace(" walk=session", ""));
  assert.match(fast(walked, ...REVIEW).stderr, /not fast-path/);
});

test("an in-session review that fails leaves nothing to close on, and takes no other form", () => {
  const fast = fastPath();
  const { root } = cycle();
  for (const args of [["review", "--class", "convention"], ["review", "--lens-review", "--class", "red-green"], ["close", "--status", "exhausted-unresolved", "--rounds", "1", "--lens-review"]]) {
    const r = fast(root, ...args);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /in-session run/);
  }
  assert.equal(fast(root, ...REVIEW).status, 0);
  writeInto(root, ".devcycle/evidence/base-gate.txt", "# devcycle-cmd: node other.mjs\nran\n# exit 0\n");
  assert.equal(fast(root, ...REVIEW).status, 1, "a base proof of another gate is no before");
  assert.equal(fast(root, ...CLOSE).status, 1, "the refused report is gone");
});

test("an inherited red is asked about with both captures, and closes only as residue naming the check", () => {
  const fast = fastPath();
  const { root, base } = cycle({ baseText: "bad\n", text: "bad\n" });
  writeInto(root, ".devcycle/evidence/base-gate.txt", `# devcycle-cmd: node ok.mjs\nran\n# exit 0\n# devcycle-proof: sha=${base} tree=${base} parent=none\n# devcycle-proof-limit: a limit\n`);
  const state = join(root, ".devcycle/state.md");
  writeInto(root, ".devcycle/state.md", `${readFileSync(state, "utf8")}- delegated: triage, brainstorm — "you decide"\n`);
  const r = fast(root, ...REVIEW);
  assert.equal(r.status, 3, r.stderr);
  const both = "pkg (exit 1, .devcycle/evidence/exit-package-2.txt; on the base .devcycle/evidence/exit-package-2-base.txt)";
  const ask = /^ask: .*$/m.exec(r.stdout)[0];
  assert.ok(ask.includes(both), ask);
  assert.match(ask, /only the exit status was compared, not which failures, so the branch may have added some/);
  assert.ok(readFileSync(join(root, ".devcycle/reports/fast.md"), "utf8").includes(`- Deviations: red on the base too, by exit status alone: ${both}`));

  const resolved = fast(root, ...CLOSE);
  assert.equal(resolved.status, 1, "a red run is never resolved");
  assert.match(resolved.stderr, /exhausted-with-residue --residue 1/);
  assert.equal(fast(root, ...closeOver(2)).status, 1, "the residue is the count of red checks");
  assert.equal(existsSync(join(root, ".devcycle/findings/fast-path-status.md")), false);
  const closed = fast(root, ...closeOver(1));
  assert.equal(closed.status, 0, closed.stderr);
  assert.equal(readFileSync(join(root, ".devcycle/findings/fast-path-status.md"), "utf8"),
    "status: exhausted-with-residue rounds: 1/2 residue: 1 carried-to: branch-review (red on the base too: pkg)\n");
  assert.match(closed.stdout, /--next branch-review --carry-over '[^'\n]*red on the base too[^'\n]*: pkg[^'\n]*fast\.md'$/m);
});

test("a green in-session run is closed as resolved, with no residue and no carry-over", () => {
  const fast = fastPath();
  const { root } = cycle();
  assert.equal(fast(root, ...REVIEW).status, 0);
  const over = fast(root, ...closeOver(1));
  assert.equal(over.status, 1, over.stdout);
  assert.match(over.stderr, /--status resolved/);
  const closed = fast(root, ...CLOSE);
  assert.equal(closed.status, 0, closed.stderr);
  assert.doesNotMatch(closed.stdout, /--carry-over/);
});

test("one red of the branch's own beside an inherited one is refused, never asked about", () => {
  const line = "**Package tests:** `.`: `git grep -q seed -- root.txt`; `pkg`: `node pkg/check.mjs`";
  const { root, check } = cycle({ baseText: "bad\n", text: "bad\n", line });
  assert.deepEqual(check().checks.map((c) => [c.name, c.status, c.redOnBase]), [["gate", 0, false], [".", 1, false], ["pkg", 1, true]]);
  const r = fastPath()(root, ...REVIEW);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /the exit check failed/);
  assert.doesNotMatch(r.stdout, /^ask:/m);
  assert.equal(existsSync(join(root, ".devcycle/reports/fast.md")), false);
});

test("the in-session close refuses an uncommitted tracked file and another branch", () => {
  const fast = fastPath();
  const { root } = cycle();
  assert.equal(fast(root, ...REVIEW).status, 0);
  writeInto(root, "root.txt", "edited after review\n");
  assert.match(fast(root, ...CLOSE).stderr, /uncommitted tracked files/);
  writeInto(root, "root.txt", "changed\n");
  sh("git", ["switch", "-qc", "feat/other"], { cwd: root });
  const elsewhere = fast(root, ...CLOSE);
  assert.equal(elsewhere.status, 1, elsewhere.stdout);
  assert.match(elsewhere.stderr, /not the recorded branch/);
});

test("a review the exit check refuses removes the report an earlier green review left", () => {
  const fast = fastPath();
  const { root } = cycle({ gate: redOnRuns(2, 3) });
  const green = fast(root, ...REVIEW);
  assert.equal(green.status, 0, green.stderr);
  assert.match(fast(root, ...REVIEW).stderr, /the exit check failed/);
  const closed = fast(root, ...CLOSE);
  assert.equal(closed.status, 1, closed.stdout);
  assert.match(closed.stderr, /records no exit check of HEAD/);
});

const SILENT_PKG = "**Package tests:** `.`: `node ok.mjs`; `pkg`: `node ok.mjs`";
// Runs a test on the base and none once the branch has changed pkg/a.txt.
const STOPS_TESTING = 'import { readFileSync } from "node:fs";\nif (!readFileSync("pkg/a.txt", "utf8").includes("changed")) console.log("# pass 1");\n';

test("a package a test task touches is not green on a command that runs no test", () => {
  assert.equal(cycle({ evidence: "red-green" }).check().ok, true);
  const line = "**Package tests:** `.`: `node ok.mjs`; `pkg`: `node pkg/quiet.mjs`";
  const own = cycle({ line, evidence: "red-green", extra: { "pkg/quiet.mjs": STOPS_TESTING } }).check();
  assert.equal(own.ok, false);
  assert.match(own.reason, /^red: pkg .*no test ran/);
  assert.deepEqual(own.checks.map((c) => [c.name, Boolean(c.noTests), c.redOnBase]), [["gate", false, false], [".", false, false], ["pkg", true, false]]);
});

test("a package that ran no test on the base either is closed over only on the user's answer", () => {
  const { root, check } = cycle({ line: SILENT_PKG, evidence: "red-green" });
  assert.equal(check().checks.at(-1).redOnBase, true);
  const run = fastPath();
  const reviewed = run(root, ...REVIEW);
  assert.equal(reviewed.status, 3, reviewed.stderr);
  assert.match(reviewed.stdout, /^ask: .*pkg \(no test ran, .*exit-package-2\.txt; on the base .*exit-package-2-base\.txt\)/m);
  assert.notEqual(run(root, ...CLOSE).status, 0);
  assert.equal(run(root, ...closeOver(1)).status, 0);
});

test("a package only convention tasks touch may run no test", () => {
  const r = cycle({ line: SILENT_PKG, evidence: "convention (`node ok.mjs`)" }).check();
  assert.equal(r.ok, true, r.reason);
});

test("an inherited red does not let a package that stopped running tests through", () => {
  const line = "**Package tests:** `.`: `node red.mjs`; `pkg`: `node pkg/quiet.mjs`";
  const { root } = cycle({ line, evidence: "red-green", extra: { "red.mjs": "process.exit(1);\n", "pkg/quiet.mjs": STOPS_TESTING } });
  const r = fastPath()(root, ...REVIEW);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /pkg .*no test ran/);
});
