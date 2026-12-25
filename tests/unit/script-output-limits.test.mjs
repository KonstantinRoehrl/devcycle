// The scripts whose printed output the main session carries longest (#697): each one's normal output
// stays under a limit, and the errors and decisions among it are still printed. A script that needs
// more room writes the rest to a file its output names; raising a limit here is a decision.
// blast-radius-check --scan and spec-claims check print one entry per input, and the step that runs
// them acts on every entry, so theirs hold for the input sizes below.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { SECTION_READ } from "../../scripts/citation-grammar.mjs";
import { sectionText } from "../../scripts/md-sections.mjs";
import { commitAll, writeInto } from "./helpers.mjs";
import { ROOT, KNOBS, PLAN, WALK, committed, cycle } from "./wave-setup-harness.mjs";

// Characters a normal call may print.
const LIMITS = {
  "wave-setup.mjs": 2200,
  "find-state-files.mjs": 900,
  "plan-check.mjs": 1300,
  "resolve-knobs.mjs": 400,
  "stage-log.mjs": 350,
  "dream.mjs": 3000,
  "blast-radius-check.mjs": 1500,
  "spec-claims.mjs": 850,
};
const SECTION_LIMIT = 11400;

const home = makeTempDir("output-limits-home-");
const env = { PATH: process.env.PATH, HOME: home, CLAUDE_DOCTOR_PROJECTS: home, DEVCYCLE_RUNS_DIR: join(home, "runs") };
const run = (script, args, cwd) => {
  const r = spawnSync(process.execPath, [join(ROOT, "scripts", script), ...args], { cwd, env, encoding: "utf8" });
  return { status: r.status, text: r.stdout + r.stderr };
};
const within = (script, { text }) => assert.ok(text.length <= LIMITS[script], `${script} printed ${text.length} characters, over its limit of ${LIMITS[script]}:\n${text.slice(0, 600)}`);

const GATED_PLAN = PLAN.replace("# Fixture plan\n", "# Fixture plan\n\n**Verification gate:** `npm run gate`\n");
const walked = () => cycle({ ledger: [committed(1)], plan: GATED_PLAN, state: [`- ${KNOBS}`] });

test("wave-setup, find-state-files and stage-log stay under their limits on a running cycle", () => {
  const c = walked();
  for (const [script, args] of [
    ["wave-setup.mjs", ["--state", c.statePath, "--knobs", WALK]],
    ["find-state-files.mjs", []],
    ["stage-log.mjs", ["log", "--state", c.statePath, "--stage", "planning", "--key", "plan-draft-1", "--ref", ".devcycle/plan-work/00000000000000a1/tasks/task-1.md"]],
  ]) {
    const r = run(script, args, c.repo);
    assert.equal(r.status, 0, r.text);
    within(script, r);
  }
});

test("a wave-setup stop still prints its reason", () => {
  const c = cycle({ root: "/somewhere/else" });
  const r = JSON.parse(run("wave-setup.mjs", ["--state", c.statePath, "--knobs", WALK], c.repo).text);
  assert.deepEqual([r.action, r.stopReason], ["stop", "foreign-state"]);
  assert.ok(r.stopDetail.includes("/somewhere/else"));
});

test("a plan-check run with one finding repeated over thirty files stays under its limit and names each file", () => {
  const c = cycle();
  const users = Array.from({ length: 30 }, (_, i) => `lib/user-${i}.mjs`);
  writeInto(c.repo, "src/b.mjs", "export const b = 1;\n");
  for (const user of users) writeInto(c.repo, user, 'import { b } from "../src/b.mjs";\nexport default b;\n');
  const r = run("plan-check.mjs", [join(c.repo, "docs/plan.md"), c.repo, "--only", "blastRadius"], c.repo);
  assert.equal(r.status, 1);
  within("plan-check.mjs", r);
  for (const user of users) assert.ok(r.text.includes(user), `${user} is not named`);
});

test("a scan with ten referencers and a check of ten claims stay under their limits and print every entry", () => {
  const c = cycle();
  const users = Array.from({ length: 10 }, (_, i) => `lib/user-${i}.mjs`);
  writeInto(c.repo, "src/b.mjs", "export const b = 1;\n");
  for (const user of users) writeInto(c.repo, user, 'import { b } from "../src/b.mjs";\nexport default b;\n');
  commitAll(c.repo, "files");
  const scan = run("blast-radius-check.mjs", ["--scan", "src/b.mjs"], c.repo);
  assert.equal(scan.status, 0, scan.text);
  within("blast-radius-check.mjs", scan);
  for (const user of users) assert.ok(scan.text.includes(user), `${user} is not named`);

  writeInto(c.repo, "docs/spec.md", "# Spec\n");
  writeInto(c.repo, ".devcycle/spec-verified.md", users.map((user) => `- \`${user}\` imports b · paths: ${user} · cmd: \`grep -n b ${user}\``).join("\n") + "\n");
  const written = run("spec-claims.mjs", ["write", "--spec", "docs/spec.md", "--verified", ".devcycle/spec-verified.md"], c.repo);
  assert.equal(written.status, 0, written.text);
  const check = run("spec-claims.mjs", ["check", "--spec", "docs/spec.md"], c.repo);
  assert.equal(check.status, 0, check.text);
  within("spec-claims.mjs", check);
  for (const user of users) assert.ok(check.text.includes(user), `${user} is not named`);
});

// A fixture store, not this repo's own: that one grows with every landed lesson.
test("dream --lessons stays under its limit on ten lessons a stage and prints each one", () => {
  const c = cycle();
  const lessons = Array.from({ length: 10 }, (_, i) => `- ${"check the call site ".repeat(10)}[novel:fixture-${i}]`);
  writeInto(c.repo, "docs/devcycle/lessons.md", `# Lessons\n\n## execution\n${lessons.join("\n")}\n`);
  const r = run("dream.mjs", ["--lessons", "execution"], c.repo);
  assert.equal(r.status, 0, r.text);
  within("dream.mjs", r);
  for (const lesson of lessons) assert.ok(r.text.includes(lesson), `${lesson} is not printed`);
});

test("resolve-knobs stays under its limit in this repo", () => {
  const values = Object.fromEntries(KNOBS.replace(/^knobs: /, "").split(" ").map((pair) => pair.split("=")));
  const r = run("resolve-knobs.mjs", Object.entries(values).flatMap(([k, v]) => [`--${k}`, v]), ROOT);
  assert.equal(r.status, 0, r.text);
  within("resolve-knobs.mjs", r);
});

test("every section a command, playbook, agent or reference reads stays under the section limit", () => {
  const cited = new Map();
  for (const dir of ["agents", "commands", "playbooks", "references"])
    for (const file of readdirSync(join(ROOT, dir)).filter((f) => f.endsWith(".md")))
      for (const [, ref, slug] of readFileSync(join(ROOT, dir, file), "utf8").matchAll(SECTION_READ)) cited.set(`${ref} ${slug}`, sectionText(readFileSync(join(ROOT, ref), "utf8"), slug));
  assert.ok(cited.size > 0, "no section read was found, so the pattern no longer matches");
  for (const [name, text] of cited) {
    assert.ok(text, `${name} names a section its file does not have`);
    assert.ok(text.length <= SECTION_LIMIT, `${name} prints ${text.length} characters, over ${SECTION_LIMIT}: split it, so a step reads only what it executes`);
  }
});
