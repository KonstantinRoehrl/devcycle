import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { taskFileMap } from "../../src/execute/task-files.mjs";
import { BUDGET_STYLE_GATE_RULES } from "./helpers.mjs";
import { briefCompletenessLeg, guardDenials } from "../../scripts/brief-completeness-check.mjs";

const SCRIPT = join(process.cwd(), "scripts/brief-completeness-check.mjs");

// Runs from a scratch work tree, so the real repo's required-checks manifest and gate rules never
// apply; `manifest` and `rules` write one at that tree's root. `out` is what the command line prints,
// stdout then stderr, so notes are in it on success too; `launch: true` starts the script itself. A
// manifest case and a rules case must launch: only that shows main() reading both from its cwd.
function run(planText, { manifest, rules, launch = false } = {}) {
  const dir = realpathSync(makeTempDir("bcc-"));
  const plan = join(dir, "plan.md");
  writeFileSync(plan, planText);
  if (manifest) {
    mkdirSync(join(dir, "tests/fixtures"), { recursive: true });
    writeFileSync(join(dir, "tests/fixtures/required-gate-checks.json"), manifest);
  }
  if (rules) {
    mkdirSync(join(dir, "tests/fixtures"), { recursive: true });
    writeFileSync(join(dir, "tests/fixtures/gate-rules.json"), rules);
  }
  if (launch) {
    const r = spawnSync("node", [SCRIPT, plan], { encoding: "utf8", cwd: dir });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  }
  const { findings, ok, notes } = briefCompletenessLeg(planText, { planPath: plan, repoRoot: dir });
  const noted = notes.map((note) => `note: ${note}`);
  const said = findings.length ? [...noted, ...findings] : [ok, ...noted];
  return { code: findings.length ? 1 : 0, out: said.map((line) => `brief-completeness-check: ${line}\n`).join("") };
}

const COMPLETE = `# Plan
**Verification gate:** \`npm test\`
### Task 1: Thing
**Files:**
- Create: \`a.mjs\`
- Test: \`a.test.mjs\`
**Interfaces:**
- Consumes: nothing.
**Dependencies:** none (completely independent)
**Evidence:** red-green
**Test command:** \`npm run test:unit\`
**Quality constraints:** none
**Lessons:**
- [ ] Write a minimal stub for \`a.mjs\`
- [ ] step
\`\`\`js
test("x", () => {});
\`\`\`
- Red if "x": the step is dropped
## Dispatch Map
- Wave 1: Task 1 (no deps)
`;

test("passes a complete brief", () => {
  const r = run(COMPLETE, { launch: true });
  assert.equal(r.code, 0);
  assert.match(r.out, /ok/);
});

test("fails when Dependencies is missing", () => {
  const r = run(COMPLETE.replace("**Dependencies:** none (completely independent)\n", ""), { launch: true });
  assert.equal(r.code, 1);
  assert.match(r.out, /Task 1: missing \*\*Dependencies:\*\* field/);
});

test("fails on an invalid Evidence class", () => {
  const r = run(COMPLETE.replace("**Evidence:** red-green", "**Evidence:** maybe-tested"));
  assert.equal(r.code, 1);
  assert.match(r.out, /valid class/);
});

test("fails when a task is absent from the Dispatch Map", () => {
  const r = run(COMPLETE.replace("- Wave 1: Task 1 (no deps)", "- Wave 1: (none)"));
  assert.equal(r.code, 1);
  assert.match(r.out, /Task 1: not listed in the ## Dispatch Map/);
});

test("fails on an Evidence value that merely starts with a valid class name", () => {
  const r = run(COMPLETE.replace("**Evidence:** red-green", "**Evidence:** conventionally-wrong-class"));
  assert.equal(r.code, 1);
  assert.match(r.out, /valid class/);
});

test("passes a valid Evidence class with a parenthetical suffix", () => {
  const r = run(COMPLETE.replace("**Evidence:** red-green", "**Evidence:** convention (`node test`)"));
  assert.equal(r.code, 0);
  assert.match(r.out, /ok/);
});

test("fails a convention parenthetical that is not exactly one code span holding the gate command", () => {
  for (const evidence of [
    "convention (whole-gate green-before/green-after)",
    "convention (node test)",
    "convention (`node a.mjs` then `node b.mjs`)",
    "convention (`{ node test; } > .devcycle/evidence/1-after.txt 2>&1`)",
    "convention",
  ]) {
    const r = run(COMPLETE.replace("**Evidence:** red-green", `**Evidence:** ${evidence}`));
    assert.equal(r.code, 1, evidence);
    assert.match(r.out, /Task 1: \*\*Evidence:\*\* convention must carry its gate command as exactly one code span, .*got: .*references\/evidence\.md § The three evidence classes/, evidence);
  }
});

const TWO_TASK = `# Plan
### Task 1: Thing
**Files:**
- Create: \`a.mjs\`
**Interfaces:**
- Consumes: nothing.
**Dependencies:** none (completely independent)
**Evidence:** red-green
**Quality constraints:** none
**Lessons:**
- [ ] step
### Task 2: Other
**Files:**
- Create: \`b.mjs\`
**Interfaces:**
- Consumes: nothing.
**Dependencies:** none (completely independent)
**Evidence:** red-green
**Quality constraints:** none
**Lessons:**
- [ ] step
## Dispatch Map
- Wave 1: Task 1
- Wave 2: Task 1 (needs Task 2)
`;

test("fails when a task appears only inside another wave's dependency parenthetical, never assigned to a wave itself", () => {
  const r = run(TWO_TASK);
  assert.equal(r.code, 1);
  assert.match(r.out, /Task 2: not listed in the ## Dispatch Map/);
});

test("fails when a required field is present but blank", () => {
  const r = run(COMPLETE.replace("**Dependencies:** none (completely independent)", "**Dependencies:**"));
  assert.equal(r.code, 1);
  assert.match(r.out, /\*\*Dependencies:\*\* field is empty/);
});

const INLINE_FILES = COMPLETE.replace("**Files:**\n- Create: `a.mjs`", "**Files:** Create `a.mjs`");

test("the Files field this gate accepts is the same one the plan gates parse", () => {
  // One grammar owns **Files:**. If this gate accepts a declaration the shared owner cannot see,
  // a plan passes brief-completeness and then dies in wave-disjointness on a "no blocks found".
  const r = run(INLINE_FILES);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual([...(taskFileMap(INLINE_FILES).get(1) ?? new Set())], ["a.mjs", "a.test.mjs"]);
});

test("a missing Files field is still named as missing", () => {
  const r = run(COMPLETE.replace("**Files:**\n- Create: `a.mjs`\n", ""));
  assert.equal(r.code, 1);
  assert.match(r.out, /Task 1: missing \*\*Files:\*\* field/);
});

test("a Files field present but blank is still named as empty", () => {
  const r = run(COMPLETE.replace("**Files:**\n- Create: `a.mjs`\n- Test: `a.test.mjs`", "**Files:**"));
  assert.equal(r.code, 1);
  assert.match(r.out, /Task 1: \*\*Files:\*\* field is empty/);
});

test("a mid-line mention of the Files label is not a Files field -- the shared-owner delegation, pinned", () => {
  // readField hands **Files:** to task-files.mjs, whose grammar anchors the label to line start;
  // this gate's own generic field regex does not. So a brief that only mentions the label in
  // prose reads as a present, non-empty field the moment that delegation is reverted.
  const prose = COMPLETE.replace(
    "**Files:**\n- Create: `a.mjs`\n",
    "Every task's **Files:** list is authoritative.\n",
  );
  const r = run(prose);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Task 1: missing \*\*Files:\*\* field/);
});

// The gate-rules join: a brief that mandates doc growth but never lists the baseline that
// growth trips sends the implementer into a validate.mjs failure the brief itself caused.
// The join is owned by gate-rules-check.mjs and read from the repo's rules file, here a budget-style
// chain; this gate runs it so the first scripted check a planner runs already names the missing fixture.
const RULES = BUDGET_STYLE_GATE_RULES;

const SURFACE_EDIT = COMPLETE.replace("- Create: \`a.mjs\`", "- Modify: \`playbooks/planning-waves.md\`");

test("fails when a task edits a budgeted surface file but omits the baseline fixtures that edit trips", () => {
  const r = run(SURFACE_EDIT, { rules: RULES, launch: true });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Task 1: .*playbooks\/planning-waves\.md.*tests\/fixtures\/surface-budget\.json/);
  assert.match(r.out, /Task 1: .*playbooks\/planning-waves\.md.*tests\/fixtures\/context-budget\.json/);
});

test("fails when a task edits a command but omits the context baseline every entry point declares", () => {
  const r = run(
    COMPLETE.replace(
      "- Create: \`a.mjs\`",
      "- Modify: \`commands/continue.md\`\n- Modify: \`tests/fixtures/surface-budget.json\`\n- Modify: \`docs/decisions/README.md\`",
    ),
    { rules: RULES },
  );
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Task 1: .*commands\/continue\.md.*tests\/fixtures\/context-budget\.json/);
});

test("passes once the surface edit lists both baseline fixtures and the decisions log that records them", () => {
  const r = run(
    SURFACE_EDIT.replace(
      "- Modify: \`playbooks/planning-waves.md\`",
      "- Modify: \`playbooks/planning-waves.md\`\n- Modify: \`tests/fixtures/surface-budget.json\`\n- Modify: \`tests/fixtures/context-budget.json\`\n- Modify: \`docs/decisions/README.md\`",
    ),
    { rules: RULES },
  );
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /ok/);
});

test("passes the same surface edit in a repo with no rules file", () => {
  const r = run(SURFACE_EDIT);
  assert.equal(r.code, 0, r.out);
});

test("reports a reasonless Gate-rule override as malformed rather than silently ignoring it", () => {
  const r = run(
    SURFACE_EDIT.replace(
      "- Modify: \`playbooks/planning-waves.md\`",
      "- Modify: \`playbooks/planning-waves.md\`\n- Gate-rule override: playbooks/planning-waves.md",
    ),
    { rules: RULES },
  );
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /malformed override/i);
});

test("names the missing file's own reason and keys the suggested override on it, never on the edited surface file", () => {
  const r = run(
    SURFACE_EDIT.replace(
      "- Modify: \`playbooks/planning-waves.md\`",
      "- Modify: \`playbooks/planning-waves.md\`\n- Modify: \`tests/fixtures/surface-budget.json\`\n- Modify: \`tests/fixtures/context-budget.json\`",
    ),
    { rules: RULES },
  );
  assert.equal(r.code, 1, r.out);
  assert.match(
    r.out,
    /Task 1: \*\*Files:\*\* edits playbooks\/planning-waves\.md but its Files omit docs\/decisions\/README\.md — add it \(every fixture change needs a budget: line there\) or record a "- Gate-rule override: docs\/decisions\/README\.md — <reason>"/,
  );
  assert.doesNotMatch(r.out, /size baseline|override: playbooks\//);
});

test("fails a plan with no **Verification gate:** header line", () => {
  const r = run(COMPLETE.replace("**Verification gate:** `npm test`\n", ""));
  assert.equal(r.code, 1);
  assert.match(r.out, /missing \*\*Verification gate:\*\* line in the plan header/);
});

test("fails a **Verification gate:** value that is not exactly one code span", () => {
  const bare = run(COMPLETE.replace("`npm test`", "npm test"));
  assert.equal(bare.code, 1);
  assert.match(bare.out, /\*\*Verification gate:\*\* must be exactly one backtick-quoted command, got: npm test/);
  const two = run(COMPLETE.replace("`npm test`", "`npm test` && `npm run lint`"));
  assert.equal(two.code, 1);
  assert.match(two.out, /must be exactly one backtick-quoted command/);
});

test("a **Verification gate:** line inside a task block is not the header's", () => {
  const r = run(COMPLETE.replace("**Verification gate:** `npm test`\n", "").replace("**Lessons:**\n", "**Lessons:**\n**Verification gate:** `npm test`\n"));
  assert.equal(r.code, 1);
  assert.match(r.out, /missing \*\*Verification gate:\*\* line/);
});

// --- #322: the required-checks manifest, held at plan time ---

const MANIFEST = JSON.stringify(["validate.mjs", "redaction-check.mjs"]);
const FULL_GATE = "node scripts/validate.mjs && node scripts/redaction-check.mjs && npm test";
const GATED = COMPLETE.replace("`npm test`", `\`${FULL_GATE}\``);

test("fails a convention task whose command omits a required check, naming the task and the check", () => {
  const r = run(GATED.replace("**Evidence:** red-green", "**Evidence:** convention (`node scripts/validate.mjs`)"), { manifest: MANIFEST });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Task 1: convention command `node scripts\/validate\.mjs` omits required gate check "redaction-check\.mjs" \(tests\/fixtures\/required-gate-checks\.json\) — .*references\/evidence\.md § File-backed evidence/);
  assert.doesNotMatch(r.out, /"validate\.mjs"/);
});

test("fails a **Verification gate:** that omits a required check, naming the gate and the check", () => {
  const r = run(COMPLETE, { manifest: MANIFEST, launch: true });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /the \*\*Verification gate:\*\* `npm test` omits required gate check "validate\.mjs"/);
  assert.match(r.out, /the \*\*Verification gate:\*\* `npm test` omits required gate check "redaction-check\.mjs"/);
});

test("a manifest that is not a JSON array of strings fails naming the file, not with a stack trace", () => {
  for (const manifest of ["[validate", JSON.stringify({ checks: [] })]) {
    const r = run(GATED, { manifest });
    assert.equal(r.code, 1, manifest);
    assert.match(r.out, /required-gate-checks\.json: (invalid JSON|must be a JSON array of command substrings)/, manifest);
    assert.doesNotMatch(r.out, /^\s+at /m);
  }
});

// --- #276, #622: a git command the dispatch guard denies fails where a step prescribes it, and is a note where it is quoted ---

const withStep = (step) => COMPLETE.replace("- [ ] step", `- [ ] ${step}`);
const denialsIn = (out) => out.split("\n").filter((line) => line.includes("which the dispatch guard denies"));
const notesIn = (out) => out.split("\n").filter((line) => line.startsWith("brief-completeness-check: note: "));

test("a step prescribing a git deletion fails, naming the task, the command and the guard's reason", () => {
  for (const step of ["Run `git rm src/x.mjs`", "then run: `git rm src/x.mjs`"]) {
    const r = run(withStep(step));
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /^brief-completeness-check: Task 1: prescribes `git rm src\/x\.mjs`, which the dispatch guard denies an implementer — .*\(rm\)\./m);
  }
});

test("a denied git command a brief only quotes is a note: in prose, in a step that does not run it, in a text fence", () => {
  for (const text of ["The hook denies `git rm a.mjs`.", "- [ ] Assert that `git rm a.mjs` is denied", "- [ ] Write the runbook:\n```text\ngit rm a.mjs\n```"]) {
    const r = run(COMPLETE.replace("- [ ] step", text));
    assert.equal(r.code, 0, `${text}\n${r.out}`);
    if (!text.includes("```")) assert.match(notesIn(r.out)[0], /names `git rm a\.mjs`, which the dispatch guard denies .*A note, because no step says to run it/);
  }
  const before = run(COMPLETE.replace("- [ ] Write a minimal stub", "```bash\ngit rm a.mjs\n```\n- [ ] Write a minimal stub"));
  assert.equal(before.code, 0, "a shell fence ahead of the steps is not a step");
});

test("a step that forbids a command does not prescribe it, so it stays a note", () => {
  for (const text of [
    "Do not run `git rm a.mjs`",
    "Never run `git rm a.mjs`",
    "You must not run: `git rm a.mjs`",
    "Don't ever run `git rm a.mjs`",
    "**Never** run `git rm a.mjs`",
    "You cannot run `git rm a.mjs`",
    "step\nDo not run `git rm a.mjs` here.",
    "Do not just run `git rm a.mjs`",
    "Never simply run `git rm a.mjs`",
    "Do not actually run `git rm a.mjs`",
    "You do not need to run `git rm a.mjs`",
    "It must not be run: `git rm a.mjs`",
  ]) {
    const r = run(withStep(text));
    assert.equal(r.code, 0, `${text}\n${r.out}`);
    assert.match(denialsIn(r.out)[0] ?? "", /^brief-completeness-check: note: Task 1: names `git rm a\.mjs`/, text);
  }
});

test("a \"not\" that does not forbid the run, or a later unforbidden run, still prescribes", () => {
  for (const step of [
    "Do not forget to run `git rm a.mjs`",
    "If the file is not needed, run `git rm a.mjs`",
    "Never run `git rm a.mjs` before the test; then run `git rm a.mjs`",
  ]) {
    const r = run(withStep(step));
    assert.equal(r.code, 1, `${step}\n${r.out}`);
    assert.match(denialsIn(r.out)[0], /Task 1: prescribes `git rm a\.mjs`/, step);
  }
});

test("a `Red if` line describes breakage, so a command after \"run\" there stays a note", () => {
  const r = run(COMPLETE.replace('- Red if "x": the step is dropped', '- Red if "x": the guard lets a dispatch run `git rm a.mjs`'));
  assert.equal(r.code, 0, r.out);
  assert.match(denialsIn(r.out)[0] ?? "", /^brief-completeness-check: note: Task 1: names `git rm a\.mjs`/);
});

const FENCE = "```bash\ngit rm a.mjs\n```";

test("a shell fence under a later paragraph or heading is in no step, so it stays a note", () => {
  for (const [lead, why] of [
    ["Reference only, never typed:", "a later paragraph"],
    ["#### Reference", "a heading"],
    ["Do not run this:", "a paragraph that forbids it"],
    ["Rather than run this:", "a paragraph that forbids it in other words"],
    ["Do not just run this:", "a paragraph that forbids it with a filler word"],
    ["Never simply run this:", "a paragraph that forbids it with another filler word"],
    ["Reference only:\n\n```text\nold\n```", "a paragraph two fences up"],
  ]) {
    const r = run(withStep(`step\n\n${lead}\n\n${FENCE}`));
    assert.equal(r.code, 0, `${why}\n${r.out}`);
    assert.match(denialsIn(r.out)[0] ?? "", /^brief-completeness-check: note: Task 1: names `git rm a\.mjs`/, why);
  }
});

test("a later paragraph that does not mark the fence as not to be run leaves it prescribed", () => {
  for (const lead of [
    "Stage the removal and commit:",
    "Then:",
    "Execute:",
    "**Commands:**",
    "Then commit:",
    "Remove the file (it is not needed):",
    "```bash\nls\n```\nThat lists it. Now:",
  ]) {
    const r = run(withStep(`step\n\n${lead}\n\n${FENCE}`));
    assert.equal(r.code, 1, `${lead}\n${r.out}`);
    assert.match(denialsIn(r.out)[0], /Task 1: prescribes `git rm a\.mjs`/, lead);
  }
});

test("a shell fence the step still leads into is prescribed", () => {
  for (const [step, why] of [
    [`step\n\n${FENCE}`, "right under the step"],
    [`step\nthen:\n${FENCE}`, "under a line that continues the step"],
    [`step\n\n  Then:\n\n${FENCE}`, "under text indented into the step"],
    [`step\n\nRun:\n\n${FENCE}`, "under a paragraph that says to run it"],
    [`step\n\n(verified: on a scratch copy)\n\n${FENCE}`, "under a claim marker"],
    [`step\n\`\`\`text\nout\n\`\`\`\n- Red if "y": the step is dropped\n\n${FENCE}`, "under a `Red if` line"],
  ]) {
    const r = run(withStep(step));
    assert.equal(r.code, 1, `${why}\n${r.out}`);
    assert.match(denialsIn(r.out)[0], /Task 1: prescribes `git rm a\.mjs`/, why);
  }
});

test("a span after \"rather than run\" forbids the command, as the other negations do", () => {
  const r = run(withStep("Rather than run `git rm a.mjs`, delete the line"));
  assert.equal(r.code, 0, r.out);
  assert.match(denialsIn(r.out)[0] ?? "", /^brief-completeness-check: note: Task 1: names `git rm a\.mjs`/);
});

test("a command on a `Red if` line is not a step's own, so a baseline step is not held to it", () => {
  const green = COMPLETE.replace("**Evidence:** red-green", "**Evidence:** green-green (behavior-preserving)")
    .replace("- [ ] step", "- [ ] step\n- [ ] later");
  const r = run(green.replace("- [ ] step", '- Red if "x": `node --test one.test.mjs` passes\n- [ ] step'));
  assert.doesNotMatch(r.out, /baseline step/);
  assert.equal(r.code, 0, r.out);
});

test("a denied git inside a substitution or backticks, git archive and git worktree each get one report", () => {
  for (const [step, reason] of [
    ["Read `cat $(git rm a.mjs)/x`", /command substitution/],
    ["Read ``echo `git clean -fd` ``", /command substitution/],
    ["Run `git archive -o x.zip HEAD`", /\(archive\)/],
    ["Run `git worktree add ../wt`", /\(worktree\)/],
  ]) {
    const r = run(withStep(step));
    assert.equal(r.code, step.startsWith("Run") ? 1 : 0, `${step}\n${r.out}`);
    assert.equal(denialsIn(r.out).length, 1, `${step}\n${r.out}`);
    assert.match(denialsIn(r.out)[0], reason, step);
  }
});

test("a read-only git inside a substitution that is an argument gets no note", () => {
  const r = run(withStep("Read `cat $(git rev-parse --show-toplevel)/x`"));
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(notesIn(r.out), [], r.out);
});

test("a line of a shell fence is a prescribed command; a line of a JS fence is not", () => {
  const shell = run(withStep("delete it:\n```bash\ngit rm a.mjs\n```"));
  assert.equal(shell.code, 1, shell.out);
  assert.equal(denialsIn(shell.out).length, 1, shell.out);
  assert.match(denialsIn(shell.out)[0], /`git rm a\.mjs`/);
  const js = run(withStep('write the test:\n```js\nexecFileSync("git", ["commit", "-m", "x"]);\n// git commit -m x\n```'));
  assert.equal(js.code, 0, js.out);
  assert.deepEqual(notesIn(js.out), [], js.out);
});

test("a git command wrapped over two fence lines is read whole, and one in a trailing comment is not prescribed", () => {
  const r = run(withStep("delete it:\n```bash\ngit \\\n  rm a.mjs\nls  # then git rm b.mjs\n```"));
  assert.equal(r.code, 1, r.out);
  assert.equal(denialsIn(r.out).length, 1, r.out);
  assert.match(denialsIn(r.out)[0], /`git rm a\.mjs`/);
});

test("an allowed git command, a repeated one and the task's own convention command add no extra report", () => {
  const allowed = run(withStep("Run `git status --short`"));
  assert.deepEqual(notesIn(allowed.out), [], allowed.out);
  const twice = run(withStep("Run `git rm a.mjs`, then again `git rm a.mjs`"));
  assert.equal(denialsIn(twice.out).length, 1, twice.out);
  const convention = run(COMPLETE.replace("**Evidence:** red-green", "**Evidence:** convention (`cat $(git rm a.mjs)/x`)"));
  assert.equal(convention.code, 0, convention.out);
  assert.deepEqual(notesIn(convention.out), [], convention.out);
});

test("a plan that prescribes no git command prints no note", () => {
  const r = run(COMPLETE);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(notesIn(r.out), []);
});

test("a guard hook that cannot answer yields a could-not-classify note, never a finding or a throw", () => {
  const dir = realpathSync(makeTempDir("bcc-hook-"));
  const blocks = [{ num: 3, text: "### Task 3: X\n- [ ] Run `git rm a.mjs`\n" }];
  const garbled = join(dir, "garbled-hook.mjs");
  writeFileSync(garbled, 'process.stdout.write("not json");\n');
  const { findings, notes: [garbledNote, ...rest] } = guardDenials(blocks, { repoRoot: dir, hookPath: garbled });
  assert.deepEqual([findings, rest], [[], []]);
  assert.match(garbledNote, /^Task 3: the guard leg could not classify `git rm a\.mjs` \(unparsable hook output: not json\)/);
  const failing = join(dir, "failing-hook.mjs");
  writeFileSync(failing, "process.exit(2);\n");
  assert.match(guardDenials(blocks, { repoRoot: dir, hookPath: failing }).notes[0], /could not classify `git rm a\.mjs` \(exit 2/);
});

// --- #321: a red-green task that creates its module under test writes a stub first ---

const NO_STUB = COMPLETE.replace("- [ ] Write a minimal stub for `a.mjs`\n", "");

test("fails a red-green task that creates a source file and never writes a stub, naming the task and the file", () => {
  const r = run(NO_STUB);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Task 1: \*\*Evidence:\*\* red-green creates a\.mjs but no step writes a stub for it — .*references\/evidence\.md § The three evidence classes/);
});

test("passes the same task once any step outside Files mentions the stub", () => {
  assert.equal(run(COMPLETE).code, 0);
  const r = run(NO_STUB.replace("- [ ] step", "- [ ] Stub `a.mjs` with a function that returns null"));
  assert.equal(r.code, 0, r.out);
});

test("a stub named only inside the Files field does not count", () => {
  const r = run(NO_STUB.replace("- Create: `a.mjs`", "- Create: `a.mjs` (stub first)"));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Task 1: .*creates a\.mjs/);
});

test("creating only test files, a doc or a fixture never needs a stub", () => {
  for (const files of ["- Create: `a.test.mjs`", "- Create: `src/a.spec.ts`", "- Create: `tests/helper.mjs`", "- Create: `docs/a.md`", "- Create: `tests/fixtures/a.json`"]) {
    const r = run(NO_STUB.replace("- Create: `a.mjs`", files));
    assert.equal(r.code, 0, `${files}\n${r.out}`);
  }
});

test("green-green and convention tasks creating a source file never need a stub", () => {
  for (const evidence of ["green-green (behavior-preserving)", "convention (`npm test`)"]) {
    const r = run(NO_STUB.replace("**Evidence:** red-green", `**Evidence:** ${evidence}`));
    assert.equal(r.code, 0, `${evidence}\n${r.out}`);
  }
});

test("a path under Modify, or on a Delete line, is never read as created", () => {
  const r = run(NO_STUB.replace("- Create: `a.mjs`", "- Modify: `a.mjs`\n- Delete: `old.mjs`"));
  assert.equal(r.code, 0, r.out);
});

// #545: the implementer touches only the listed files, so its test file has to be one of them.
const NO_TEST_FILE = COMPLETE.replace("- Test: `a.test.mjs`\n", "");

test("a red-green task that lists no test file is a finding naming the task and the missing Test: entry (#545)", () => {
  const r = run(NO_TEST_FILE);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Task 1: \*\*Evidence:\*\* red-green lists no test file in \*\*Files:\*\* — add a `Test:` entry, or a `- Test-file override: <reason>` line/);
});

test("a Test: entry, a test path under another label, or an override with a reason passes (#545)", () => {
  assert.equal(run(COMPLETE).code, 0);
  for (const line of ["- Test: `checks/a.mjs`", "- Modify: `tests/a.test.mjs`", "- Modify: `Shop.Tests/CartTests.cs`"]) {
    const r = run(NO_TEST_FILE.replace("- Create: `a.mjs`\n", `- Create: \`a.mjs\`\n${line}\n`));
    assert.equal(r.code, 0, `${line}\n${r.out}`);
  }
  const override = (reason) => run(NO_TEST_FILE.replace("- [ ] step", `- Test-file override:${reason}\n- [ ] step`));
  assert.equal(override(" the tests are a #[cfg(test)] module in the listed file").code, 0);
  assert.equal(override("").code, 1);
  assert.match(override("").out, /Task 1: malformed override \(needs "- Test-file override: <reason>"\)/);
});

test("a fixture or doc under a test directory is not the task's test file (#545)", () => {
  for (const file of ["tests/fixtures/context-budget.json", "tests/README.md"]) {
    const r = run(NO_TEST_FILE.replace("- Create: `a.mjs`\n", `- Create: \`a.mjs\`\n- Modify: \`${file}\`\n`));
    assert.match(r.out, /Task 1: \*\*Evidence:\*\* red-green lists no test file in \*\*Files:\*\*/, `${file}\n${r.out}`);
  }
});

test("a pgTAP, bats or Gherkin file under a test directory is the task's test file (#545)", () => {
  for (const file of ["supabase/tests/x_test.sql", "test/cli.bats", "tests/features/login.feature"]) {
    const r = run(NO_TEST_FILE.replace("- Create: `a.mjs`\n", `- Create: \`a.mjs\`\n- Modify: \`${file}\`\n`));
    assert.equal(r.code, 0, `${file}\n${r.out}`);
  }
});

test("a green-green or convention task needs no test file in Files (#545)", () => {
  for (const evidence of ["green-green (behavior-preserving)", "convention (`npm test`)"]) {
    const r = run(NO_TEST_FILE.replace("**Evidence:** red-green", `**Evidence:** ${evidence}`));
    assert.equal(r.code, 0, `${evidence}\n${r.out}`);
  }
});

// --- branch-review round 1: the stub and guard legs read only the task's own brief ---

test("a stub named in a section after the last task does not silence the stub leg", () => {
  const r = run(NO_STUB + "\n## Self-review\n- stub coverage checked for every task\n");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Task 1: .*creates a\.mjs/);
});

test("a git command in a section after the last task is not blamed on that task", () => {
  const r = run(COMPLETE + "\n## Self-review\n- cleanup: `git rm old.mjs`\n");
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(notesIn(r.out), [], r.out);
});

test("the stub rule reads the shared source set and knows a .NET or Java test file (#686)", () => {
  for (const file of ["src/Cart.cs", "src/Cart.php", "src/cart.cpp", "build.kts", "src/Cart.scala"]) {
    const r = run(NO_STUB.replace("`a.mjs`", `\`${file}\``));
    assert.equal(r.code, 1, file);
    assert.ok(r.out.includes(`Task 1: **Evidence:** red-green creates ${file} but no step writes a stub for it`), r.out);
  }
  for (const file of ["Shop.Tests/CartTests.cs", "src/CartTest.java"]) {
    const r = run(NO_STUB.replace("`a.mjs`", `\`${file}\``));
    assert.equal(r.code, 0, `${file}\n${r.out}`);
  }
});

test("a SwiftPM Tests/ file, a conftest.py and a .d.ts declaration file never need a stub", () => {
  for (const file of ["Tests/AppTests/AppTests.swift", "conftest.py", "types/index.d.ts", "types/a.d.mts", "types/b.d.cts"]) {
    const r = run(NO_STUB.replace("`a.mjs`", `\`${file}\``));
    assert.equal(r.code, 0, `${file}\n${r.out}`);
  }
  assert.equal(run(NO_STUB.replace("`a.mjs`", "`src/index.ts`")).code, 1);
});

test("a convention command is skipped on the Evidence line only; a step that types it is still scanned", () => {
  const convention = "**Evidence:** convention (`cat $(git rm a.mjs)/x`)";
  const plan = COMPLETE.replace("**Evidence:** red-green", convention);
  assert.deepEqual(notesIn(run(plan).out), []);
  const typed = run(plan.replace("- [ ] step", "- [ ] Run `cat $(git rm a.mjs)/x` by hand"));
  assert.equal(denialsIn(typed.out).length, 1, typed.out);
  assert.match(denialsIn(typed.out)[0], /command substitution/);
});

// --- #331: an interface-pinned task says why and still pins its failing test code ---

const PINNED = COMPLETE.replace(
  "**Evidence:** red-green\n",
  "**Evidence:** red-green\n**Detail:** interface-pinned — new interception layer, design-heavy\n",
).replace("- [ ] step\n", "- [ ] Write the failing test:\n```js\ntest(\"x\", () => {});\n```\n");

test("passes an interface-pinned red-green task with a reason and a fenced test block", () => {
  const r = run(PINNED);
  assert.equal(r.code, 0, r.out);
});

test("fails an interface-pinned task with no reason after the dash", () => {
  const r = run(PINNED.replace("interface-pinned — new interception layer, design-heavy", "interface-pinned"));
  assert.equal(r.code, 1);
  assert.match(r.out, /Task 1: \*\*Detail:\*\* interface-pinned needs a reason after the dash/);
});

test("fails an interface-pinned task whose dash is followed by nothing", () => {
  const r = run(PINNED.replace("interface-pinned — new interception layer, design-heavy", "interface-pinned — "));
  assert.equal(r.code, 1);
  assert.match(r.out, /Task 1: \*\*Detail:\*\* interface-pinned needs a reason after the dash/);
});

test("fails an interface-pinned task whose evidence class is not red-green", () => {
  const r = run(PINNED.replace("**Evidence:** red-green", "**Evidence:** green-green (behavior-preserving)"));
  assert.equal(r.code, 1);
  assert.match(r.out, /Task 1: \*\*Detail:\*\* interface-pinned is allowed only on a red-green task/);
});

test("fails any red-green task whose brief pins no fenced block", () => {
  const r = run(COMPLETE.replace('- [ ] step\n```js\ntest("x", () => {});\n```\n', "- [ ] step\n"));
  assert.equal(r.code, 1);
  assert.match(r.out, /Task 1: a red-green task pins the failing test itself in a fenced block, not only the gate command/);
});

const GATE_ONLY = COMPLETE.replace(
  '- [ ] step\n```js\ntest("x", () => {});\n```\n',
  "- [ ] Write a test that covers the cases\n```bash\nnode --test tests/unit/a.test.mjs\n```\n",
);
const NO_TEST_CODE = /Task 1: a red-green task pins the failing test itself in a fenced block, not only the gate command/;

test("fails a red-green task whose only fenced block is its bash gate command", () => {
  const r = run(GATE_ONLY);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, NO_TEST_CODE);
});

test("fails a red-green task whose only fence is an unlabelled block of command lines", () => {
  const r = run(GATE_ONLY.replace("```bash", "```"));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, NO_TEST_CODE);
});

test("passes a red-green task whose test fence is unlabelled or in another language", () => {
  const body = GATE_ONLY.replace("## Dispatch Map", "```%s\ntest(\"x\", () => {});\n```\n## Dispatch Map");
  for (const info of ["", "ts", "mjs", "python"])
    assert.equal(run(body.replace("%s", info)).code, 0, `fence info "${info}"`);
});

// A fence that holds only the gate command, its output, or a wrapped command line is not test code,
// whatever it is labelled.
const onlyFence = (info, body) => GATE_ONLY.replace(/```bash\nnode --test tests\/unit\/a\.test\.mjs\n```\n/, `\`\`\`${info}\n${body}\n\`\`\`\n`);

test("fails a red-green task whose only fence is an unlabelled gate command followed by its output", () => {
  const r = run(onlyFence("", "$ node --test tests/unit/a.test.mjs\n✖ a fails\nℹ tests 1\nℹ fail 1"));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, NO_TEST_CODE);
});

test("fails a red-green task whose only fence is unlabelled expected output", () => {
  const r = run(onlyFence("", "not ok 1 - a\nAssertionError [ERR_ASSERTION]: expected 1 got 2\nFAIL"));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, NO_TEST_CODE);
});

test("fails a red-green task whose only fence is an unlabelled command wrapped with a trailing backslash", () => {
  const r = run(onlyFence("", "TMPDIR=/tmp/x \\\n  node --test \\\n  tests/unit/a.test.mjs"));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, NO_TEST_CODE);
});

test("fails a red-green task whose only fence carries a non-code label", () => {
  for (const info of ["shell-session", "sh-session", "terminal", "output", "powershell", "fish", "log", "Output"])
    assert.equal(run(onlyFence(info, "node --test tests/unit/a.test.mjs")).code, 1, `fence info "${info}"`);
  // Denied outright: even a line that would read as test code does not count.
  assert.equal(run(onlyFence("output", 'test("x", () => {});')).code, 1);
});

// text, plaintext and txt are judged by their lines: output and commands fail, test-table rows pass.
test("a text-labelled fence is judged by its lines, like an unlabelled one", () => {
  const rows = '    [[entry(2, "review-verdict", "deferred")], "deferred", "commit"],';
  for (const info of ["text", "plaintext", "txt", "TEXT"]) {
    assert.equal(run(onlyFence(info, "node --test tests/unit/a.test.mjs")).code, 1, `command, info "${info}"`);
    assert.equal(run(onlyFence(info, "not ok 1 - a\nAssertionError [ERR_ASSERTION]: boom")).code, 1, `output, info "${info}"`);
    assert.equal(run(onlyFence(info, rows)).code, 0, `test rows, info "${info}"`);
  }
});

test("a wrapped command beside real test lines in one unlabelled fence is still test code", () => {
  const r = run(onlyFence("", "node --test \\\n  tests/unit/a.test.mjs\ntest(\"x\", () => {});"));
  assert.equal(r.code, 0, r.out);
});

test("an unlabelled fence of real test code still passes, with CRLF line endings too", () => {
  const body = 'assert.equal(f(), 2);';
  assert.equal(run(onlyFence("", body)).code, 0);
  assert.equal(run(onlyFence("", body).replaceAll("\n", "\r\n")).code, 0);
  assert.equal(run(onlyFence("", "node --test x").replaceAll("\n", "\r\n")).code, 1);
});

test("an unclosed fence runs to the end of the brief and its test code still counts", () => {
  const unclosed = GATE_ONLY.replace(/```bash\nnode --test tests\/unit\/a\.test\.mjs\n```\n/, "```\nassert.equal(f(), 2);\n")
    .replace("- [ ] Write a minimal stub", "- Red if: f stops adding\n- [ ] Write a minimal stub");
  assert.equal(run(unclosed).code, 0);
});

test("passes a code-pinned task with a reason, on any evidence class", () => {
  const pinned = COMPLETE.replace("**Evidence:** red-green\n", "**Evidence:** red-green\n**Detail:** code-pinned — the merge order is not fixed by the tests\n");
  assert.equal(run(pinned).code, 0, run(pinned).out);
  const green = pinned.replace("**Evidence:** red-green", "**Evidence:** green-green (behavior-preserving)");
  assert.equal(run(green).code, 0, run(green).out);
});

test("fails a code-pinned task with no reason after the dash", () => {
  const r = run(COMPLETE.replace("**Evidence:** red-green\n", "**Evidence:** red-green\n**Detail:** code-pinned\n"));
  assert.equal(r.code, 1);
  assert.match(r.out, /Task 1: \*\*Detail:\*\* code-pinned needs a reason after the dash/);
});

test("a green-green task needs no fenced block", () => {
  const r = run(COMPLETE.replace("**Evidence:** red-green", "**Evidence:** green-green (behavior-preserving)")
    .replace('- [ ] step\n```js\ntest("x", () => {});\n```\n', "- [ ] step\n"));
  assert.equal(r.code, 0, r.out);
});

test("fails an unknown Detail value", () => {
  const r = run(PINNED.replace("interface-pinned — new interception layer, design-heavy", "sketch — too big to write"));
  assert.equal(r.code, 1);
  assert.match(r.out, /Task 1: \*\*Detail:\*\* must be `code-pinned — <reason>`, got: sketch — too big to write/);
});

test("a brief that quotes the Detail form mid-line declares nothing", () => {
  const r = run(COMPLETE.replace("- [ ] step\n", "- [ ] Mention that a task may declare `**Detail:** interface-pinned` instead\n"));
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /Detail/);
});

test("a task without a Detail line is a full-code task and is not checked for one", () => {
  const r = run(COMPLETE);
  assert.equal(r.code, 0);
  assert.doesNotMatch(r.out, /Detail/);
});

test("fails a red-green task whose only fence is a gate command and real runner output (O1)", () => {
  const outputs = {
    pytest: "$ pytest tests/test_a.py\n============ test session starts ============\ntests/test_a.py F\nE       assert 1 == 2\nFAILED tests/test_a.py::test_add - assert 1 == 2\n1 failed in 0.01s",
    go: "$ go test ./...\n=== RUN   TestAdd\n--- FAIL: TestAdd (0.00s)\nFAIL\nFAIL\texample.com/a\t0.002s",
    goOk: "$ go test ./...\nok  \texample.com/a\t0.002s\nPASS",
    cargo: "$ cargo test\nrunning 1 test\ntest tests::adds ... FAILED\ntest result: FAILED. 0 passed; 1 failed",
    npm: "$ npm test\n> a@1.0.0 test\n> node --test\n✖ adds\nnpm ERR! Test failed.",
    node: "$ node --test tests/unit/a.test.mjs\n▶ suite\n  ✖ adds (1.2ms)\n    AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n    Expected: 3\n    Actual: 2",
    // An `npm error`/`npm ERR!` line starts with `npm`, so it already reads as a command, not as output.
    npmErrorLower: "$ npm test\nnpm error Test failed.",
    // One fence per alternative below: its line is the only thing that can make the fence read as output.
    pytestPassedWord: "$ pytest -v\nPASSED tests/test_a.py::test_ok",
    pytestErrorWord: "$ pytest\nERROR tests/test_a.py",
    receivedLine: "$ node --test tests/unit/a.test.mjs\nReceived: 2",
    pytestPassedCount: "$ pytest\n1 passed in 0.01s",
  };
  for (const [name, body] of Object.entries(outputs)) {
    const r = run(onlyFence("", body));
    assert.equal(r.code, 1, `${name}: ${r.out}`);
    assert.match(r.out, NO_TEST_CODE, name);
  }
});

test("test code beside runner output still counts, and ok(value) is test code, not output", () => {
  assert.equal(run(onlyFence("", 'test("x", () => {});\n✖ x\nExpected: 1')).code, 0);
  assert.equal(run(onlyFence("", "ok(value);")).code, 0);
});

test("fails a red-green task whose only fence carries a shell-session or output label (O2)", () => {
  for (const info of ["shellsession", "bash-session", "pwsh", "ps1", "bat", "cmd", "batch", "ksh", "dash", "stdout", "stderr", "tap"])
    assert.equal(run(onlyFence(info, 'test("x", () => {});')).code, 1, `fence info "${info}"`);
  // A diff fence may pin the failing test as a patch, so it is still read as code.
  assert.equal(run(onlyFence("diff", '+test("x", () => {});')).code, 0);
});

test("a # comment ending in a backslash does not swallow the next line (O3)", () => {
  assert.equal(run(onlyFence("", '# run it with \\\ntest("x", () => {});')).code, 0);
  assert.equal(run(onlyFence("", "# the gate \\\nnode --test tests/unit/a.test.mjs")).code, 1);
});

test("a wave line after the first with no reason in parentheses is a note, never a failure", () => {
  const second = COMPLETE.replace("## Dispatch Map", "### Task 2: Other\n**Files:**\n- Create: `b.mjs`\n- Test: `b.test.mjs`\n**Interfaces:**\n- Consumes: nothing.\n" +
    "**Dependencies:** Task 1 (consumes a.mjs)\n**Evidence:** red-green\n**Test command:** `npm run test:b`\n**Quality constraints:** none\n**Lessons:**\n" +
    "- [ ] Write a minimal stub for `b.mjs`\n- [ ] step\n```js\ntest(\"y\", () => {});\n```\n- Red if \"y\": the step is dropped\n## Dispatch Map");
  const bare = run(second.replace("- Wave 1: Task 1 (no deps)\n", "- Wave 1: Task 1 (no deps)\n- Wave 2: Task 2\n"), { launch: true });
  assert.equal(bare.code, 0, bare.out);
  assert.match(bare.out, /note: Wave 2: no reason in parentheses — say why it waits/);
  const reasoned = run(second.replace("- Wave 1: Task 1 (no deps)\n", "- Wave 1: Task 1 (no deps)\n- Wave 2: Task 2 (needs Task 1 committed)\n"));
  assert.equal(reasoned.code, 0, reasoned.out);
  assert.doesNotMatch(reasoned.out, /no reason in parentheses/);
});

test("the wave-reason note reads the real Dispatch Map, not one the plan quotes earlier (#728)", () => {
  const quote = "## Dispatch Map\n\n- Wave 8: Task 8\n- Wave 9: Task 9\n\n";
  const r = run(COMPLETE.replace("# Plan\n", `# Plan\n${quote}`));
  assert.doesNotMatch(r.out, /Wave [89]:/);
});

const testTask = (n, { evidence = "red-green", pin = null, step = "- [ ] step" } = {}) => [
  `### Task ${n}: T${n}`, "**Files:**", `- Create: \`m${n}.mjs\``, `- Test: \`m${n}.test.mjs\``, "**Interfaces:**", "- Consumes: nothing.",
  "**Dependencies:** none (completely independent)", `**Evidence:** ${evidence}`, ...(pin ? [`**Test command:** \`${pin}\``] : []),
  "**Quality constraints:** none", "**Lessons:**", `- [ ] Write a minimal stub for \`m${n}.mjs\``, step, "```js", 'test("x", () => {});', "```", '- Red if "x": the step is dropped', "",
].join("\n");
const twoTaskPlan = (one, two) => `# Plan\n**Verification gate:** \`npm test\`\n${one}\n${two}\n## Dispatch Map\n- Wave 1: Task 1, Task 2 (file-disjoint)\n`;

test("in a plan of two or more, a test-class task with no pin and no step naming its test file is a finding naming that task", () => {
  const r = run(twoTaskPlan(testTask(1, { pin: "node --test m1.test.mjs" }), testTask(2)));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Task 2: no test command resolves — add a \*\*Test command:\*\* line holding one code span that runs the task's own tests \(references\/plan-task-format\.md § The task block\)/);
  assert.doesNotMatch(r.out, /Task 1: no test command/);
});

test("a pin, or a step span naming the task's test file, resolves the command; a convention task needs neither", () => {
  const r = run(twoTaskPlan(testTask(1, { pin: "node --test m1.test.mjs" }),
    testTask(2, { evidence: "green-green (behavior-preserving)", step: "- [ ] Run `node --test m2.test.mjs` — expect green." })));
  assert.equal(r.code, 0, r.out);
  const convention = run(twoTaskPlan(testTask(1, { pin: "node --test m1.test.mjs" }), testTask(2, { evidence: "convention (`npm run lint`)" })));
  assert.equal(convention.code, 0, convention.out);
});

test("a green-green task whose baseline step runs neither the gate nor its Test command line fails, naming the task (#539)", () => {
  const green = (step, pin) => run(twoTaskPlan(testTask(1, { pin: "node --test m1.test.mjs" }),
    testTask(2, { evidence: "green-green (behavior-preserving)", pin, step: "- [ ] step" }).replace("- [ ] Write a minimal stub for `m2.mjs`", step)));
  const shortened = green("- [ ] Baseline: `node --test m2.test.mjs` — green.", null);
  assert.equal(shortened.code, 1, shortened.out);
  assert.match(shortened.out, /Task 2: its baseline step runs `node --test m2\.test\.mjs`, not the command its evidence is captured with/);
  for (const [step, pin] of [["- [ ] Baseline: `node --test m2.test.mjs` — green.", "node --test m2.test.mjs"], ["- [ ] Baseline: `npm test` — green.", "node --test m2.test.mjs"]]) {
    const r = green(step, pin);
    assert.equal(r.code, 0, r.out);
  }
});

test("a repo-wide lint step in a one-package task is a note that never fails the plan (#538)", () => {
  const dir = realpathSync(makeTempDir("bcc-"));
  mkdirSync(join(dir, "packages/web"), { recursive: true });
  writeFileSync(join(dir, "packages/web/package.json"), "{}");
  const lint = (command) => COMPLETE.replace("`npm test`", "`npm test && npx eslint .`").replace("- Create: `a.mjs`\n- Test: `a.test.mjs`",
    "- Create: `packages/web/a.mjs`\n- Test: `packages/web/a.test.mjs`").replace("- [ ] step", `- [ ] Run \`${command}\` — clean.`);
  const leg = (command) => briefCompletenessLeg(lint(command), { planPath: "plan.md", repoRoot: dir }, { includeGateRules: false });
  const wide = leg("npx eslint .");
  assert.deepEqual(wide.findings, []);
  assert.equal(wide.notes.filter((n) => n.startsWith("Task 1: step command `npx eslint .` runs across the whole repo")).length, 1, wide.notes.join("\n"));
  assert.deepEqual(leg("npx eslint packages/web").notes, []);
  const redIf = lint("npx eslint packages/web").replace('- Red if "x": the step is dropped', '- Red if "x": `npx eslint .` stays green');
  assert.deepEqual(briefCompletenessLeg(redIf, { planPath: "plan.md", repoRoot: dir }, { includeGateRules: false }).notes, []);
});

test("a one-task plan never needs a test command", () => {
  const r = run(`# Plan\n**Verification gate:** \`npm test\`\n${testTask(1)}\n## Dispatch Map\n- Wave 1: Task 1 (no deps)\n`);
  assert.equal(r.code, 0, r.out);
});

test("a test command equal to the plan's gate narrows nothing and is a finding", () => {
  const r = run(twoTaskPlan(testTask(1, { pin: "npm test" }), testTask(2, { pin: "node --test m2.test.mjs" })));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Task 1: its test command is the plan's \*\*Verification gate:\*\*, so it narrows nothing — name the task's own tests and their direct importers/);
});

// --- #719: a pinned test names the change that must turn it red ---

const RED_IF = '- Red if "x": the step is dropped\n';

test("a red-green task with no `Red if` line fails with the form; one inside a fence or without a change does not count", () => {
  for (const line of ["", "```text\n- Red if: quoted\n```\n", "- Red if\n", '- Red if "x":\n']) {
    const r = run(COMPLETE.replace(RED_IF, line));
    assert.equal(r.code, 1, `${line}\n${r.out}`);
    assert.match(r.out, /Task 1: no line says what turns its pinned tests red — add `- Red if "<test name>": <change>` per test, outside the fence \(references\/plan-task-format\.md § The task block\)/);
  }
  assert.equal(run(COMPLETE.replace(RED_IF, "- Red if: the step is dropped\n")).code, 0, "a single test may leave its name out");
});

test("a green-green or convention task needs no `Red if` line", () => {
  for (const evidence of ["green-green (behavior-preserving)", "convention (`npm run lint`)"]) {
    const r = run(COMPLETE.replace(RED_IF, "").replace("**Evidence:** red-green", `**Evidence:** ${evidence}`));
    assert.doesNotMatch(r.out, /Red if/, evidence);
  }
});

test("fewer `Red if` lines than recognised tests is a note, and a language the reader cannot read gets none", () => {
  const two = (info, body) => run(COMPLETE.replace('```js\ntest("x", () => {});\n```', `\`\`\`${info}\n${body}\n\`\`\``));
  for (const [info, body] of [["js", 'test("x", () => {});\ntest("y", () => {});'], ["ts", 'it("x", () => {});\nit("y", () => {});'], ["python", "def test_x():\n    assert f()\n\ndef test_y():\n    assert g()"]]) {
    const r = two(info, body);
    assert.equal(r.code, 0, `${info}\n${r.out}`);
    assert.match(r.out, /note: Task 1: 1 `Red if` line\(s\) for 2 pinned tests — each test needs its own/, info);
  }
  assert.doesNotMatch(two("sql", "select is(1, 2);\nselect is(3, 4);").out, /Red if/);
  assert.doesNotMatch(run(COMPLETE).out, /Red if/);
});
