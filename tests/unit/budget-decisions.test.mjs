// scripts/budget-decisions.mjs: the decisions log's `budget:` lines, the measured figures, and the
// one-way ceiling tools (--lower and --check-raises).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { recordedBudgets, raisedBudgetErrors, newestRecorded, measureBudgets } from "../../scripts/budget-decisions.mjs";
import { closure } from "../../scripts/context-closure.mjs";
import { makePluginFixture, writeInto, gitInit, commitAll } from "./helpers.mjs";

const CLI = join(process.cwd(), "scripts/budget-decisions.mjs");
const cli = (args, cwd) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
const fixtureOf = (dir, name) => JSON.parse(readFileSync(join(dir, "tests/fixtures", name), "utf8"));
const DOC = "docs/decisions/README.md";

const log = (...lines) => ["# Decision log", "", ...lines, ""].join("\n");

test("the first budget line for a key is its recorded value — the log is newest first", () => {
  const { recorded, errors } = recordedBudgets(log("budget: surface-budget.json surfaceTotal 5000", "budget: surface-budget.json surfaceTotal 6000"));
  assert.deepEqual(errors, []);
  assert.equal(recorded.get("surface-budget.json surfaceTotal").value, 5000);
});

test("newestRecorded returns a key's newest line, retired included, and nothing for an unrecorded key", () => {
  const { recorded } = recordedBudgets(
    log("budget: context-budget.json references/a.md retired", "budget: context-budget.json references/a.md 40")
  );
  assert.equal(newestRecorded(recorded, "context-budget.json", "references/a.md")?.value, "retired");
  assert.equal(newestRecorded(recorded, "context-budget.json", "references/b.md"), undefined);
});

test("measureBudgets returns the figures checks 9 and 15 measure, keyed as the fixtures key them", () => {
  const dir = makePluginFixture();
  try {
    const m = measureBudgets(dir);
    assert.ok(Number.isInteger(m.surface.surfaceTotal) && m.surface.surfaceTotal > 0, JSON.stringify(m.surface));
    assert.equal(m.context["playbooks/demoing-things.md"], closure("playbooks/demoing-things.md", { follow: "refs", root: dir }).bytes);
    assert.equal(m.context["commands/cycle.md"], closure("commands/cycle.md", { follow: "refs", root: dir }).bytes);
    assert.equal(m.surface["allHopsBytes:playbooks/demoing-things.md"], closure("playbooks/demoing-things.md", { follow: "all", root: dir }).bytes);
    for (const cap of ["commandMax", "playbookMax", "repoSkillMax"]) assert.ok(!(cap in m.surface), cap);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a raise with no budget: line naming the new figure is reported", () => {
  const errs = raisedBudgetErrors({
    fixtures: { "context-budget.json": { "playbooks/a.md": 120 }, "surface-budget.json": { surfaceTotal: 10 } },
    baseFixtures: { "context-budget.json": { "playbooks/a.md": 100 }, "surface-budget.json": { surfaceTotal: 10 } },
    logText: "# Decision log\n", logPath: DOC,
  });
  assert.equal(errs.length, 1);
  assert.match(errs[0], /budget: context-budget\.json playbooks\/a\.md 120/);
});

test("a recorded raise and any cut pass", () => {
  assert.deepEqual(raisedBudgetErrors({
    fixtures: { "context-budget.json": { "playbooks/a.md": 120, "playbooks/b.md": 50 } },
    baseFixtures: { "context-budget.json": { "playbooks/a.md": 100, "playbooks/b.md": 80 } },
    logText: "```text\nbudget: context-budget.json playbooks/a.md 120\n```\n", logPath: DOC,
  }), []);
});

test("a key the base lacks is a raise", () => {
  const errs = raisedBudgetErrors({
    fixtures: { "context-budget.json": { "playbooks/new.md": 10 } },
    baseFixtures: { "context-budget.json": {} }, logText: "", logPath: DOC,
  });
  assert.equal(errs.length, 1);
});

test("a raise to a figure only the base log recorded is reported; a line this change added authorises it", () => {
  const args = {
    fixtures: { "context-budget.json": { "commands/a.md": 120 } },
    baseFixtures: { "context-budget.json": { "commands/a.md": 100 } },
    logPath: DOC,
  };
  const old = "budget: context-budget.json commands/a.md 120\n";
  const stale = raisedBudgetErrors({ ...args, logText: old, baseLogText: old });
  assert.equal(stale.length, 1);
  assert.match(stale[0], /budget: context-budget\.json commands\/a\.md 120/);
  assert.deepEqual(raisedBudgetErrors({ ...args, logText: old + old, baseLogText: old }), []);
  assert.deepEqual(raisedBudgetErrors({ ...args, logText: old, baseLogText: "" }), []);
});

test("--lower brings measured ceilings down to their figures and leaves the line caps alone", () => {
  const dir = makePluginFixture();
  try {
    const ctx = fixtureOf(dir, "context-budget.json");
    writeInto(dir, "tests/fixtures/context-budget.json",
      JSON.stringify(Object.fromEntries(Object.keys(ctx).map((k) => [k, ctx[k] + 1000])), null, 2) + "\n");
    const surface = fixtureOf(dir, "surface-budget.json");
    const r = cli(["--lower"], dir);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /budget-decisions: lowered \d+ ceiling/);
    const m = measureBudgets(dir);
    assert.deepEqual(fixtureOf(dir, "context-budget.json"), Object.fromEntries(Object.keys(ctx).map((k) => [k, m.context[k]])));
    const after = fixtureOf(dir, "surface-budget.json");
    assert.equal(after.commandMax, surface.commandMax);
    assert.equal(after.playbookMax, surface.playbookMax);
    assert.ok(after.surfaceTotal <= surface.surfaceTotal);
    assert.match(cli(["--lower"], dir).stdout, /budget-decisions: nothing to lower/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--lower never raises a ceiling that sits below its measured figure", () => {
  const dir = makePluginFixture();
  try {
    const low = { "playbooks/demoing-things.md": 1, "commands/cycle.md": 1 };
    writeInto(dir, "tests/fixtures/context-budget.json", JSON.stringify(low, null, 2) + "\n");
    cli(["--lower"], dir);
    assert.deepEqual(fixtureOf(dir, "context-budget.json"), low);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--check-raises fails an unrecorded raise against the merge base and passes once it is recorded", () => {
  const dir = makePluginFixture();
  try {
    gitInit(dir, ["-b", "main"]);
    commitAll(dir, "base");
    const ctx = fixtureOf(dir, "context-budget.json");
    writeInto(dir, "tests/fixtures/context-budget.json", JSON.stringify({ ...ctx, "commands/cycle.md": ctx["commands/cycle.md"] + 5 }, null, 2) + "\n");
    const red = cli(["--check-raises", "--base", "main"], dir);
    assert.equal(red.status, 1, red.stdout);
    assert.match(red.stdout + red.stderr, /commands\/cycle\.md/);
    writeInto(dir, DOC, `# Decision log\n\n\`\`\`text\nbudget: context-budget.json commands/cycle.md ${ctx["commands/cycle.md"] + 5}\n\`\`\`\n`);
    const green = cli(["--check-raises", "--base", "main"], dir);
    assert.equal(green.status, 0, green.stdout + green.stderr);
    assert.match(green.stdout, /no unrecorded raise/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--check-raises fails when the base cannot be resolved", () => {
  const dir = makePluginFixture();
  try {
    assert.equal(cli(["--check-raises", "--base", "no-such-ref"], dir).status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--check-raises rejects raising a trimmed ceiling back to a figure an older log line recorded", () => {
  const dir = makePluginFixture();
  try {
    const ctx = fixtureOf(dir, "context-budget.json");
    const old = ctx["commands/cycle.md"] + 5;
    writeInto(dir, DOC, `# Decision log\n\n\`\`\`text\nbudget: context-budget.json commands/cycle.md ${old}\n\`\`\`\n`);
    gitInit(dir, ["-b", "main"]);
    commitAll(dir, "base");
    writeInto(dir, "tests/fixtures/context-budget.json", JSON.stringify({ ...ctx, "commands/cycle.md": old }, null, 2) + "\n");
    const red = cli(["--check-raises", "--base", "main"], dir);
    assert.equal(red.status, 1, red.stdout + red.stderr);
    assert.match(red.stdout, /commands\/cycle\.md/);
    const logText = readFileSync(join(dir, DOC), "utf8");
    writeInto(dir, DOC, logText.replace("```text\n", `\`\`\`text\nbudget: context-budget.json commands/cycle.md ${old}\n`));
    const green = cli(["--check-raises", "--base", "main"], dir);
    assert.equal(green.status, 0, green.stdout + green.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
