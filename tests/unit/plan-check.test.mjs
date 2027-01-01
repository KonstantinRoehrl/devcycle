import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { commitAll, makeRepo, writeInto, BUDGET_STYLE_GATE_RULES } from "./helpers.mjs";
import { gitToplevel } from "../../src/core/git-identity.mjs";
import { repoSlug } from "../../src/core/run-store.mjs";
import { findingLines, planDigest } from "../../src/plan/plan-check.mjs";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../../src/plan/plan-check.mjs", import.meta.url));
const WAVE = fileURLToPath(new URL("../../src/plan/wave-disjointness-check.mjs", import.meta.url));

const task = (n, files) => [
  `### Task ${n}: Thing ${n}`, "", "**Files:**", ...files.map((f) => `- Modify: ${f}`), `- Test: tests/t${n}.test.mjs`, "",
  "**Interfaces:**", "- Consumes: nothing.", "- Produces: nothing.", "",
  "**Dependencies:** none (completely independent)", "**Evidence:** red-green", "**Test command:** `npm run test:unit`", "**Estimated lines:** 40",
  "**Quality constraints:** none", "**Lessons:**", "", "- [ ] step", "```js", "assert.ok(true);", "```", "- Red if: the step is dropped", "",
].join("\n");
const plan = (body, map = "## Dispatch Map\n\n- Wave 1: Task 1, Task 2 (file-disjoint, no dependencies)\n") =>
  `# P Implementation Plan\n\n**Verification gate:** \`npm test\`\n\n${body}\n${map}`;

// Every fixture plan cites these, so the briefFacts leg finds them in whichever repo a test runs in.
const CITED = ["src/a.txt", "src/b.txt", "playbooks/x.md"];

function run(planText, { repo = realpathSync(makeTempDir("plan-check-repo")), args = [], env = {} } = {}) {
  for (const path of CITED) if (!existsSync(join(repo, path))) writeInto(repo, path, "");
  const p = join(repo, "plan.md");
  writeFileSync(p, planText);
  return spawnSync(process.execPath, [SCRIPT, p, repo, ...args], { encoding: "utf8", cwd: repo,
    env: { ...process.env, DEVCYCLE_RUNS_DIR: makeTempDir("plan-check-runs"), ...env } });
}

test("a clean plan prints one ok line naming all fourteen legs", () => {
  const r = run(plan(task(1, ["src/a.txt"]) + task(2, ["src/b.txt"])));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "plan-check: ok — 14 leg(s): codeBlocks, briefCompleteness, blastRadius, contentCoupling, gateRules, waveDisjointness, authoredClaims, briefFacts, proportion, crossTask, gateResolve, taskSize, untrackedOutput, chainPackages");
});

test("the same surface edit passes the gateRules leg in a repo with no rules file, with a note", () => {
  const r = run(plan(task(1, ["playbooks/x.md"]) + task(2, ["src/b.txt"])), { args: ["--only", "gateRules", "--verbose"] });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /^plan-check: gateRules: no tests\/fixtures\/gate-rules\.json in this repo -- no gate rules to check$/m);
});

test("no Dispatch Map fails closed before any leg runs (M16)", () => {
  const r = run(plan(task(1, ["src/a.txt"]), ""));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^plan-check: dispatchMap: missing "## Dispatch Map" section/m);
  assert.doesNotMatch(r.stderr, /plan-check: (codeBlocks|waveDisjointness):/);
});

test("a same-wave overlap is a waveDisjointness finding, matching the standalone CLI's verdict", () => {
  const text = plan(task(1, ["src/a.txt"]) + task(2, ["src/a.txt"]));
  const r = run(text);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^plan-check: waveDisjointness: Wave 1 -- Task 1 and Task 2 both list src\/a\.txt/m);
  const dir = realpathSync(makeTempDir("plan-check-cli"));
  writeFileSync(join(dir, "plan.md"), text);
  assert.equal(spawnSync(process.execPath, [WAVE, join(dir, "plan.md")], { encoding: "utf8" }).status, 1);
});

// A fixture repo carrying a budget-style rules file, so the gateRules leg has rules to hold a plan to.
function rulesRepo() {
  const repo = realpathSync(makeTempDir("plan-check-repo"));
  writeInto(repo, "tests/fixtures/gate-rules.json", BUDGET_STYLE_GATE_RULES);
  return repo;
}

test("a gate-rule gap is reported once, by the gateRules leg", () => {
  const r = run(plan(task(1, ["playbooks/x.md"]) + task(2, ["src/b.txt"])), { repo: rulesRepo() });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^plan-check: gateRules: .*surface-budget\.json/m);
  assert.doesNotMatch(r.stderr, /^plan-check: briefCompleteness: .*surface-budget\.json/m);
});

test("--only runs one leg", () => {
  const r = run(plan(task(1, ["src/a.txt"]) + task(2, ["src/a.txt"])), { args: ["--only", "codeBlocks"] });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "plan-check: ok — 1 leg(s): codeBlocks");
});

test("an unknown --only leg is a usage error", () => {
  const r = run(plan(task(1, ["src/a.txt"])), { args: ["--only", "nope"] });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unknown leg "nope"/);
});

test("with a run in .devcycle/state.md, each run appends one gate-ran event with its result", () => {
  const repo = makeRepo();
  writeInto(repo, ".devcycle/state.md", "# devcycle state\n- stage: planning\n- run: 00000000000000b2\n");
  const runsDir = makeTempDir("plan-check-runs");
  run(plan(task(1, ["src/a.txt"]) + task(2, ["src/a.txt"])), { repo, env: { DEVCYCLE_RUNS_DIR: runsDir } });
  const dir = join(runsDir, repoSlug(gitToplevel(repo)));
  assert.ok(existsSync(dir));
  const events = readdirSync(dir).flatMap((f) => readFileSync(join(dir, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)))
    .filter((o) => o.kind === "event");
  assert.deepEqual(events.map((e) => [e.event, e.stage, e.result]), [["gate-ran", "planning", "fail"]]);
});

// The gate-ran rows one plan-check run appended for a repo whose state file names a run.
function gateRan(planText, prepare = () => {}) {
  const repo = makeRepo();
  // The fixture plans' gate is npm test, which the gateResolve leg resolves through package.json at HEAD.
  writeInto(repo, "package.json", JSON.stringify({ scripts: { test: "node --version" } }));
  commitAll(repo, "package.json");
  prepare(repo);
  writeInto(repo, ".devcycle/state.md", "# devcycle state\n- stage: planning\n- run: 00000000000000d4\n");
  const runsDir = makeTempDir("plan-check-runs");
  run(planText, { repo, env: { DEVCYCLE_RUNS_DIR: runsDir } });
  const dir = join(runsDir, repoSlug(gitToplevel(repo)));
  return readdirSync(dir).flatMap((f) => readFileSync(join(dir, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)))
    .filter((o) => o.kind === "event" && o.event === "gate-ran");
}

test("a failing plan records gate-ran fail with the sorted, unique failing legs", () => {
  // blastRadius crashes on a dangling link and Task 2 drops its Evidence line (briefCompleteness).
  // LEGS runs briefCompleteness first; the record must still list them sorted, each once.
  const noEvidence = task(2, ["src/b.txt"]).replace("**Evidence:** red-green\n", "");
  const events = gateRan(plan(task(1, ["src/a.txt"]) + noEvidence), (repo) => {
    mkdirSync(join(repo, ".venv", "bin"), { recursive: true });
    symlinkSync(join(repo, "gone", "python3"), join(repo, ".venv", "bin", "python"));
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].result, "fail");
  assert.equal(events[0].legs, "blastRadius,briefCompleteness");
});

test("a plan with no Dispatch Map records its failing leg as dispatchMap", () => {
  const events = gateRan(plan(task(1, ["src/a.txt"]), ""));
  assert.deepEqual(events.map((e) => [e.result, e.legs]), [["fail", "dispatchMap"]]);
});

test("a passing plan records gate-ran pass with no legs field", () => {
  const events = gateRan(plan(task(1, ["src/a.txt"]) + task(2, ["src/b.txt"])));
  assert.equal(events.length, 1);
  assert.equal(events[0].result, "pass");
  assert.ok(!("legs" in events[0]), "a pass carries no legs");
});

function referencerRepo() {
  const repo = realpathSync(makeTempDir("plan-check-repo"));
  writeInto(repo, "lib/use.mjs", 'import data from "../src/a.txt";\n');
  return repo;
}
const OVERRIDE = "- Blast-radius override: src/a.txt → lib/use.mjs — it only reads the file's bytes\n\n";
const COUNT_LINE = /^plan-check: blastRadius: 1 note\(s\) — rerun with --verbose to list them$/m;
const NOTE_LINE = /^plan-check: blastRadius: override -- lib\/use\.mjs references src\/a\.txt, cleared: /m;

test("a passing run summarizes each leg's notes as one count line", () => {
  const r = run(plan(task(1, ["src/a.txt"]) + OVERRIDE + task(2, ["src/b.txt"])), { repo: referencerRepo() });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, COUNT_LINE);
  assert.doesNotMatch(r.stderr, /override --/);
  assert.match(r.stdout, /^plan-check: ok — 14 leg\(s\)/);
});

test("--verbose lists every note on a passing run", () => {
  const r = run(plan(task(1, ["src/a.txt"]) + OVERRIDE + task(2, ["src/b.txt"])), { repo: referencerRepo(), args: ["--verbose"] });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, NOTE_LINE);
  assert.doesNotMatch(r.stderr, COUNT_LINE);
});

test("a failing run lists every note without --verbose", () => {
  const r = run(plan(task(1, ["src/a.txt"]) + OVERRIDE + task(2, ["src/a.txt"])), { repo: referencerRepo() });
  assert.equal(r.status, 1);
  assert.match(r.stderr, NOTE_LINE);
  assert.doesNotMatch(r.stderr, COUNT_LINE);
});

// The wording moved with the parse: scripts/cli-flags.mjs owns "unrecognised flag", and the usage
// line still follows it.
test("an unknown flag is a usage error that names --verbose", () => {
  const r = run(plan(task(1, ["src/a.txt"]) + task(2, ["src/b.txt"])), { args: ["--bogus"] });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unrecognised flag --bogus/);
  assert.match(r.stderr, /--verbose/);
});

test("an empty --only is a usage error, not a run of every leg", () => {
  const r = run(plan(task(1, ["src/a.txt"]) + task(2, ["src/b.txt"])), { args: ["--only", ""] });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^plan-check: --only requires a value — usage: /);
  assert.equal(r.stdout, "");
});

// The leg names on every "plan-check: <leg>: …" line a failing run printed, bar three standing notes a
// fixture repo always earns: the proportion leg's that no spec was given, the gateRules leg's that
// the repo has no rules file and the gateResolve leg's that the repo has no commit to build from.
const reportingLegs = (stderr) =>
  new Set([...stderr.matchAll(/^plan-check: (\w+): (?!no spec — proportion not measured|no tests\/fixtures\/gate-rules\.json in this repo|gates not pre-flighted)/gm)].map((m) => m[1]));

const withProse = (n, files, prose) => task(n, files).replace("- [ ] step", `- [ ] ${prose}`);

// One minimal plan per leg that trips that leg and no other, so a leg swapped for a no-op fails here.
const TRIPS = {
  codeBlocks: () => run(plan(task(1, ["src/a.txt"]) + "(unrun: a deliberately broken block)\n```js\nconst = ;\n```\n\n" + task(2, ["src/b.txt"]))),
  briefCompleteness: () => run(plan(task(1, ["src/a.txt"]).replace("**Quality constraints:** none\n", "") + task(2, ["src/b.txt"]))),
  blastRadius: () => run(plan(task(1, ["src/a.txt"]) + task(2, ["src/b.txt"])), { repo: referencerRepo() }),
  contentCoupling: () => run(plan(task(1, ["src/a.txt"]) + withProse(2, ["src/b.txt"], "copy the header out of src/a.txt"))),
  gateRules: () => run(plan(task(1, ["playbooks/x.md"]) + task(2, ["src/b.txt"])), { repo: rulesRepo() }),
  waveDisjointness: () => run(plan(task(1, ["src/a.txt"]) + task(2, ["src/a.txt"]))),
  authoredClaims: () => {
    const repo = realpathSync(makeTempDir("plan-check-repo"));
    writeInto(repo, "src/b.txt", "one line\n");
    return run(plan(task(1, ["src/a.txt"]) + withProse(2, ["src/b.txt"], "extend src/b.txt:1")), { repo });
  },
  briefFacts: () => run(plan(task(1, ["src/a.txt"]) + task(2, ["src/gone.txt"]))),
  proportion: () => {
    const repo = realpathSync(makeTempDir("plan-check-repo"));
    writeInto(repo, "spec.md", "s\n");
    return run(plan(task(1, ["src/a.txt"]) + task(2, ["src/b.txt"])), { repo, args: ["--spec", join(repo, "spec.md")] });
  },
  taskSize: () => run(plan(task(1, ["src/a.txt"]) + task(2, ["src/b.txt"]).replace("**Estimated lines:** 40\n", ""))),
  crossTask: () => run(plan(task(1, ["src/a.txt"]) + withProse(2, ["src/b.txt"], "handle edge cases"))),
  // The fixture plan's gate is `npm test`, which a repo at HEAD with no package.json cannot run.
  gateResolve: () => run(plan(task(1, ["src/a.txt"]) + task(2, ["src/b.txt"])), { repo: realpathSync(makeRepo()) }),
  untrackedOutput: () => run(plan(task(1, ["src/a.txt"]) + task(2, ["src/b.txt"]).replace("**Estimated lines:** 40\n", "**Estimated lines:** 40\n**Untracked output:** `src/b.txt`\n"))),
  // Two waves over two tasks qualifies for a chain, and the header names no package test command.
  chainPackages: () => run(plan(task(1, ["src/a.txt"]) + task(2, ["src/b.txt"]), "## Dispatch Map\n\n- Wave 1: Task 1\n- Wave 2: Task 2 (needs Task 1 committed)\n")),
};

test("a task above the size bound fails the plan and its own draft until it gives a reason", () => {
  const large = (value) => task(2, ["src/b.txt"]).replace("**Estimated lines:** 40", `**Estimated lines:** ${value}`);
  const failed = run(plan(task(1, ["src/a.txt"]) + large("501")));
  assert.equal(failed.status, 1, failed.stdout);
  assert.deepEqual([...reportingLegs(failed.stderr)], ["taskSize"], failed.stderr);
  const passed = run(plan(task(1, ["src/a.txt"]) + large("501 — one rename, no part works alone")), { args: ["--verbose"] });
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stderr, /^plan-check: taskSize: Task 2: 501 estimated lines, above 500: one rename/m);
  const repo = realpathSync(makeTempDir("plan-check-draft-size"));
  writeInto(repo, "src/b.txt", "");
  writeInto(repo, "tasks/task-2.md", large("501"));
  const draft = draftRun(repo, join(repo, "tasks/task-2.md"));
  assert.equal(draft.status, 1);
  assert.match(draft.stderr, /^plan-check: taskSize: Task 2: 501 estimated lines is above the 500-line bound/m);
});

for (const [leg, trip] of Object.entries(TRIPS)) {
  test(`a plan that trips only ${leg} fails with a finding attributed to ${leg}`, () => {
    const r = trip();
    assert.equal(r.status, 1, r.stdout);
    assert.deepEqual([...reportingLegs(r.stderr)], [leg], r.stderr);
  });
}

test("#868: an unmarked count passes the plan gate and is listed without --verbose, for the user who approves the plan", () => {
  const r = run(plan(task(1, ["src/a.txt"]) + withProse(2, ["src/b.txt"], "touch 3 files")));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /^plan-check: authoredClaims: .*unverified count claim "3 files"/m);
  assert.doesNotMatch(r.stderr, /authoredClaims: 1 note\(s\)/);
});

test("a plan with no **Verification gate:** line trips only the briefCompleteness leg", () => {
  const r = run(plan(task(1, ["src/a.txt"]) + task(2, ["src/b.txt"])).replace("**Verification gate:** `npm test`\n\n", ""));
  assert.equal(r.status, 1, r.stdout);
  assert.deepEqual([...reportingLegs(r.stderr)], ["briefCompleteness"], r.stderr);
  assert.match(r.stderr, /^plan-check: briefCompleteness: missing \*\*Verification gate:\*\*/m);
});

test("a convention task whose parenthetical is prose trips only the briefCompleteness leg", () => {
  const prose = task(2, ["src/b.txt"]).replace("**Evidence:** red-green", "**Evidence:** convention (whole-gate green-before/green-after)");
  const r = run(plan(task(1, ["src/a.txt"]) + prose));
  assert.equal(r.status, 1, r.stdout);
  assert.deepEqual([...reportingLegs(r.stderr)], ["briefCompleteness"], r.stderr);
  assert.match(r.stderr, /^plan-check: briefCompleteness: Task 2: \*\*Evidence:\*\* convention must carry its gate command as exactly one code span/m);
});

test("a leg that throws becomes that leg's finding: the other legs still report and gate-ran records fail", () => {
  const repo = makeRepo();
  writeInto(repo, ".devcycle/state.md", "# devcycle state\n- stage: planning\n- run: 00000000000000c3\n");
  // A dangling interpreter link (a .venv after a Homebrew upgrade) makes blastRadius's walk throw.
  mkdirSync(join(repo, ".venv", "bin"), { recursive: true });
  symlinkSync(join(repo, "gone", "python3"), join(repo, ".venv", "bin", "python"));
  const runsDir = makeTempDir("plan-check-runs");
  const r = run(plan(task(1, ["src/a.txt"]) + task(2, ["src/a.txt"])), { repo, env: { DEVCYCLE_RUNS_DIR: runsDir } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^plan-check: blastRadius: crashed — ENOENT/m);
  assert.match(r.stderr, /^plan-check: waveDisjointness: Wave 1 -- Task 1 and Task 2 both list src\/a\.txt/m);
  assert.doesNotMatch(r.stderr, /^\s+at /m, "no raw stack trace");
  const dir = join(runsDir, repoSlug(gitToplevel(repo)));
  const events = readdirSync(dir).flatMap((f) => readFileSync(join(dir, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)))
    .filter((o) => o.kind === "event");
  assert.deepEqual(events.map((e) => [e.event, e.result]), [["gate-ran", "fail"]]);
});

// #322: with a required-checks manifest at the repo root, a pinned gate that omits a check fails at plan time.
test("a pinned gate omitting a required-checks manifest entry trips only the briefCompleteness leg; no manifest, no check", () => {
  const withManifest = () => {
    const repo = realpathSync(makeTempDir("plan-check-repo"));
    mkdirSync(join(repo, "tests/fixtures"), { recursive: true });
    writeFileSync(join(repo, "tests/fixtures/required-gate-checks.json"), JSON.stringify(["redaction-check.mjs"]));
    return repo;
  };
  const fullGate = "npm test && node scripts/redaction-check.mjs";
  const narrow = task(2, ["src/b.txt"]).replace("**Evidence:** red-green", "**Evidence:** convention (`npm test`)");
  const gated = (body) => plan(body).replace("`npm test`", `\`${fullGate}\``);

  const r = run(gated(task(1, ["src/a.txt"]) + narrow), { repo: withManifest() });
  assert.equal(r.status, 1, r.stdout);
  assert.deepEqual([...reportingLegs(r.stderr)], ["briefCompleteness"], r.stderr);
  assert.match(r.stderr, /^plan-check: briefCompleteness: Task 2: convention command `npm test` omits required gate check "redaction-check\.mjs"/m);

  const header = run(plan(task(1, ["src/a.txt"]) + task(2, ["src/b.txt"])), { repo: withManifest() });
  assert.match(header.stderr, /^plan-check: briefCompleteness: the \*\*Verification gate:\*\* `npm test` omits required gate check "redaction-check\.mjs"/m);

  const full = task(2, ["src/b.txt"]).replace("**Evidence:** red-green", `**Evidence:** convention (\`${fullGate}\`)`);
  assert.equal(run(gated(task(1, ["src/a.txt"]) + full), { repo: withManifest() }).status, 0);
  assert.equal(run(plan(task(1, ["src/a.txt"]) + narrow)).status, 0, "no manifest at the repo root");
});

test("a guard note alone leaves plan-check passing, counted by default and listed with --verbose", () => {
  const p = plan(task(1, ["src/a.txt"]) + withProse(2, ["src/b.txt"], "assert that `git worktree add ../wt` is denied"));
  const quiet = run(p);
  assert.equal(quiet.status, 0, quiet.stderr);
  assert.match(quiet.stderr, /^plan-check: briefCompleteness: 1 note\(s\) — rerun with --verbose to list them$/m);
  const loud = run(p, { args: ["--verbose"] });
  assert.equal(loud.status, 0, loud.stderr);
  assert.match(loud.stderr, /^plan-check: briefCompleteness: Task 2: names `git worktree add \.\.\/wt`, which the dispatch guard denies an implementer — .*\(worktree\): `git worktree list` reads\./m);
});

test("a red-green task creating a source file with no stub trips only briefCompleteness, with a denied command it prescribes beside it", () => {
  const creates = withProse(2, ["src/b.txt"], "run `git rm src/old.mjs`").replace("- Modify: src/b.txt", "- Create: src/b.mjs");
  const r = run(plan(task(1, ["src/a.txt"]) + creates));
  assert.equal(r.status, 1, r.stdout);
  assert.deepEqual([...reportingLegs(r.stderr)], ["briefCompleteness"], r.stderr);
  assert.match(r.stderr, /^plan-check: briefCompleteness: Task 2: \*\*Evidence:\*\* red-green creates src\/b\.mjs but no step writes a stub/m);
  assert.match(r.stderr, /^plan-check: briefCompleteness: Task 2: prescribes `git rm src\/old\.mjs`/m);
});

test("--help prints every leg's check in LEGS order and the six override forms, exit 0", async () => {
  const planCheck = await import("../../src/plan/plan-check.mjs");
  assert.deepEqual(Object.keys(planCheck.LEG_HELP ?? {}), Object.keys(planCheck.LEGS));
  assert.ok(Object.isFrozen(planCheck.LEG_HELP));
  const r = spawnSync(process.execPath, [SCRIPT, "--help"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `${planCheck.helpText?.()}\n`);
  const lines = r.stdout.split("\n");
  assert.match(lines[0], /^usage: plan-check\.mjs .*\[--help\]$/);
  assert.equal(lines[1], "");
  assert.deepEqual(lines.slice(2, 16).map((l) => l.split(":")[0]), Object.keys(planCheck.LEGS));
  assert.match(r.stdout, /^gateRules: .*tests\/fixtures\/gate-rules\.json/m);
  assert.match(r.stdout, /^chainPackages: .*full test command/m);
  assert.equal(lines[16], "--draft: the path is one drafted task file; runs codeBlocks, briefCompleteness, gateRules, authoredClaims, briefFacts, taskSize, untrackedOutput and records nothing.");
  assert.deepEqual(lines.slice(17, 25), ["", "Overrides (each needs a reason):",
    "- Blast-radius override: <changed-file> [→ <referencer>[, <referencer>…]] — <reason>",
    "- Content-coupling override: Task B → <file> (Task A) — <reason>",
    "- Gate-rule override: <trigger-file | required-file | rule-id> — <reason>",
    "- Citation override: <path> — <reason>",
    "- Proportion override: <reason>",
    "- Test-file override: <reason>"]);
});

test("--spec feeds the proportion leg; without it the state file's spec: line does", () => {
  const repo = realpathSync(makeTempDir("plan-check-spec"));
  writeInto(repo, "spec.md", "s\n");
  const big = plan(task(1, ["src/a.txt"]) + task(2, ["src/b.txt"]));
  const flagged = run(big, { repo, args: ["--spec", join(repo, "spec.md")] });
  assert.equal(flagged.status, 1, flagged.stderr);
  assert.match(flagged.stderr, /plan-check: proportion: plan\/spec \d+\.\d× exceeds the 8× limit/);
  writeInto(repo, ".devcycle/state.md", "# devcycle state\n- spec: spec.md (spec review: clean)\n");
  assert.match(run(big, { repo }).stderr, /plan-check: proportion: plan\/spec \d+\.\d× exceeds the 8× limit/);
  const missing = run(big, { repo, args: ["--spec", join(repo, "nope.md")] });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /plan-check: spec not found: /);
});

const draftRun = (repo, file, args = []) => spawnSync(process.execPath, [SCRIPT, "--draft", file, repo, ...args],
  { encoding: "utf8", cwd: repo, env: { ...process.env, DEVCYCLE_RUNS_DIR: makeTempDir("plan-check-runs") } });

test("--draft gates one task file with the per-task legs, needs no Dispatch Map and records nothing", () => {
  const repo = realpathSync(makeTempDir("plan-check-draft"));
  writeInto(repo, "src/a.txt", "");
  writeInto(repo, ".devcycle/state.md", "# devcycle state\n- stage: planning\n- run: 0123456789abcdef\n");
  writeInto(repo, "tasks/task-1.md", task(1, ["src/a.txt"]));
  const runs = makeTempDir("plan-check-draft-runs");
  const r = spawnSync(process.execPath, [SCRIPT, "--draft", join(repo, "tasks/task-1.md"), repo],
    { encoding: "utf8", cwd: repo, env: { ...process.env, DEVCYCLE_RUNS_DIR: runs } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "plan-check: ok — draft, 7 leg(s): codeBlocks, briefCompleteness, gateRules, authoredClaims, briefFacts, taskSize, untrackedOutput");
  assert.deepEqual(readdirSync(runs, { recursive: true }), [], "a draft run records no gate-ran event");
  const bad = draftRun(repo, join(repo, "tasks/task-1.md"), ["--only", "proportion"]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /plan-check: --draft runs only codeBlocks, briefCompleteness, gateRules, authoredClaims, briefFacts, taskSize, untrackedOutput/);
});

test("--draft still fails a task missing a field", () => {
  const repo = realpathSync(makeTempDir("plan-check-draft-field"));
  writeInto(repo, "src/a.txt", "");
  writeInto(repo, "tasks/task-1.md", task(1, ["src/a.txt"]).replace("**Quality constraints:** none\n", ""));
  const r = draftRun(repo, join(repo, "tasks/task-1.md"));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /plan-check: briefCompleteness: Task 1: missing \*\*Quality constraints:\*\* field/);
});

test("--draft still fails a red-green task that lists no test file (#545)", () => {
  const repo = realpathSync(makeTempDir("plan-check-draft-no-test"));
  writeInto(repo, "src/a.txt", "");
  writeInto(repo, "tasks/task-1.md", task(1, ["src/a.txt"]).replace("- Test: tests/t1.test.mjs\n", ""));
  const r = draftRun(repo, join(repo, "tasks/task-1.md"));
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /plan-check: briefCompleteness: Task 1: \*\*Evidence:\*\* red-green lists no test file in \*\*Files:\*\*/);
});

test("--draft resolves a path a sibling task file creates or the draft's Consumes (Task N) line names", () => {
  const repo = realpathSync(makeTempDir("plan-check-draft-sibling"));
  const consumer = task(3, ["src/new.mjs"]);
  writeInto(repo, "tasks/task-3.md", consumer);
  assert.match(draftRun(repo, join(repo, "tasks/task-3.md")).stderr, /briefFacts: .*src\/new\.mjs/);
  writeInto(repo, "tasks/task-2.md", task(2, []).replace("**Files:**\n", "**Files:**\n- Create: src/new.mjs\n"));
  assert.equal(draftRun(repo, join(repo, "tasks/task-3.md")).status, 0);
  const alone = realpathSync(makeTempDir("plan-check-draft-consumes"));
  writeInto(alone, "tasks/task-3.md", consumer.replace("- Consumes: nothing.", "- Consumes (Task 2): `src/new.mjs` exports `x()`."));
  assert.equal(draftRun(alone, join(alone, "tasks/task-3.md")).status, 0);
});

test("--draft leaves the required-checks manifest to the assembled plan", () => {
  const repo = realpathSync(makeTempDir("plan-check-draft-manifest"));
  writeInto(repo, "src/a.txt", "");
  writeInto(repo, "tests/fixtures/required-gate-checks.json", '["node --test"]');
  const convention = task(1, ["src/a.txt"]).replace("**Evidence:** red-green", "**Evidence:** convention (`npm run lint`)");
  writeInto(repo, "tasks/task-1.md", convention);
  assert.equal(draftRun(repo, join(repo, "tasks/task-1.md")).status, 0);
  writeInto(repo, "plan.md", plan(convention));
  const whole = spawnSync(process.execPath, [SCRIPT, join(repo, "plan.md"), repo, "--only", "briefCompleteness"], { encoding: "utf8", cwd: repo,
    env: { ...process.env, DEVCYCLE_RUNS_DIR: makeTempDir("plan-check-runs") } });
  assert.match(whole.stderr, /omits required gate check "node --test"/);
});

test("planDigest is the first 12 hex of the plan text's sha256", () => {
  assert.equal(planDigest(""), "e3b0c44298fc");
  assert.match(planDigest("x"), /^[0-9a-f]{12}$/);
  assert.notEqual(planDigest("a"), planDigest("b"));
});

test("every gate-ran event carries the digest of the plan it checked", () => {
  const text = plan(task(1, ["src/a.txt"]) + task(2, ["src/a.txt"]));
  const events = gateRan(text);
  assert.equal(events.length, 1);
  assert.equal(events[0].planDigest, planDigest(text));
});

// Findings that repeat one message over many files share a line, and every file stays named (#697).
const omits = (file, fixture) => ({ leg: "gateRules", text: `Task 1 edits ${file} but its Files omit ${fixture} — add it` });

test("findingLines: three findings with one message print it once and name every file", () => {
  const found = [omits("references/a.md", "tests/fixtures/x.json"), omits("references/a.md", "tests/fixtures/y.json"), omits("references/b.md", "tests/fixtures/x.json")];
  assert.deepEqual(findingLines(found), [
    "gateRules: Task 1 edits <1> but its Files omit <2> — add it — 3 findings, <1> · <2>: references/a.md · tests/fixtures/x.json; references/a.md · tests/fixtures/y.json; references/b.md · tests/fixtures/x.json",
  ]);
});

test("findingLines: two alike findings, another leg's, and ones that differ in more than a path stay as they are", () => {
  const two = [omits("references/a.md", "x.json"), omits("references/b.md", "x.json")];
  assert.deepEqual(findingLines(two), two.map((f) => `${f.leg}: ${f.text}`));
  const legs = [omits("a.md", "x.json"), omits("b.md", "x.json"), { ...omits("c.md", "x.json"), leg: "blastRadius" }];
  assert.deepEqual(findingLines(legs), legs.map((f) => `${f.leg}: ${f.text}`));
  const tasks = [1, 2, 3].map((n) => ({ leg: "briefFacts", text: `Task ${n}: "src/a.txt" is gone` }));
  assert.deepEqual(findingLines(tasks), tasks.map((f) => `${f.leg}: ${f.text}`));
  const pathless = [1, 2, 3].map(() => ({ leg: "proportion", text: "the plan is too long" }));
  assert.deepEqual(findingLines(pathless), pathless.map((f) => `${f.leg}: ${f.text}`));
});

test("cli: a file many others reference fails with one line that names each of them", () => {
  const repo = realpathSync(makeRepo());
  writeInto(repo, "lib/core.mjs", "export const core = 1;\n");
  const users = ["one", "two", "three", "four"].map((n) => writeInto(repo, `lib/${n}.mjs`, 'import { core } from "./core.mjs";\nexport default core;\n') && `lib/${n}.mjs`);
  commitAll(repo, "init");
  const r = run(plan(task(1, ["lib/core.mjs"]) + task(2, ["src/b.txt"])), { repo, args: ["--only", "blastRadius"] });
  assert.equal(r.status, 1);
  const lines = r.stderr.trim().split("\n").filter((l) => l.startsWith("plan-check: blastRadius: Task 1"));
  assert.equal(lines.length, 1, r.stderr);
  for (const user of users) assert.ok(lines[0].includes(user), `${user} is missing from: ${lines[0]}`);
});

test("cli: the override notes a failing run lists share a line as findings do, reason and files included", () => {
  const repo = realpathSync(makeRepo());
  writeInto(repo, "lib/core.mjs", "export const core = 1;\n");
  const users = ["one", "two", "three", "four"].map((n) => `lib/${n}.mjs`);
  for (const user of users) writeInto(repo, user, 'import { core } from "./core.mjs";\nexport default core;\n');
  commitAll(repo, "init");
  const cleared = task(1, ["lib/core.mjs"]).replace("**Lessons:**", "**Lessons:**\n\n- Blast-radius override: lib/core.mjs — its export stays");
  const r = run(plan(cleared + task(2, ["src/b.txt"])), { repo, args: ["--only", "blastRadius", "--verbose"] });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stderr.trim().split("\n").filter((l) => l.includes("its export stays"));
  assert.equal(lines.length, 1, r.stderr);
  for (const user of users) assert.ok(lines[0].includes(user), `${user} is missing from: ${lines[0]}`);
});
