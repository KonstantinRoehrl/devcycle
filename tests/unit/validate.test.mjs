// Cross-reference checks in scripts/validate.mjs, exercised against throwaway
// plugin trees. Every test starts from a green fixture and breaks one thing.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { DECISIONS_DOC, ASSUMPTIONS_DOC } from "../../scripts/doc-paths.mjs";
import { gitInit, commitAll, writeInto } from "./helpers.mjs";
import { makePluginFixture as makeBaseFixture, runValidate, checkResult, recordBudgets, rebaseline, FIXTURE_PLAYBOOK_HEAD } from "./plugin-tree-fixture.mjs";
import { CHECKS, RESERVED_CHECK_IDS, ARGUMENTS_SUBSTITUTIONS, formatResult, runChecks, buildContext, recordStoreTrackingErrors, docsSubdirTrackingErrors } from "../../scripts/validate-checks.mjs";
import { withHeadroom } from "../../scripts/budget-decisions.mjs";
import { closure } from "../../scripts/context-closure.mjs";
import { ROLES_TABLE_HEAD, rolesTableRows } from "../../scripts/model-policy.mjs";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

// The routing table check 6 reads. `cycle` is confirm-first, so the table has to
// name its justification; helpers.mjs's base table predates that arm and is owned
// elsewhere, so every fixture tree gets the table from here instead.
const ROUTING_PATH = "docs/routing.md";
// Check 6 reads the allowed consequence classes out of this bullet list rather than from a
// hardcoded copy, so every fixture table has to carry one. Entries open "- `<class>` — ".
const ROUTING_CLASS_BULLETS = [
  "- `read-only` — writes nothing outside its own report. Must **not** carry `disable-model-invocation`.",
  "- `confirm-first` — may write, but takes no irreversible action before its first confirmation.",
  "- `side-effectful` — writes before any confirmation gate. Must carry `disable-model-invocation`.",
  "- `resume` — acts on existing state. Must carry `disable-model-invocation`.",
];
const routingHead = (bullets) =>
  "# Routing\n\n" +
  "`consequence` is one of:\n\n" +
  bullets.join("\n") +
  "\n\n" +
  "| intent | entry point | consequence | model-invocable |\n| --- | --- | --- | --- |\n";
const ROUTING_HEAD = routingHead(ROUTING_CLASS_BULLETS);
const CYCLE_ROW = "| run the pipeline | `cycle` | confirm-first | yes |\n";
const CYCLE_JUSTIFICATION =
  "\n**`cycle`'s justification.** Model-invocable by deliberate exception so a wrapper can drive the\n" +
  "pipeline programmatically: it creates no branch and makes no commit before its first user\n" +
  "confirmation, and it surfaces a state-file collision rather than overwriting one.\n";
const routing = (...rows) => ROUTING_HEAD + CYCLE_ROW + rows.join("") + CYCLE_JUSTIFICATION;
// The same fixture with a different class list: the vocabulary tests below vary the list, not the rows.
const routingWithClasses = (bullets, ...rows) =>
  routingHead(bullets) + CYCLE_ROW + rows.join("") + CYCLE_JUSTIFICATION;

const makePluginFixture = () => {
  const dir = makeBaseFixture();
  writeInto(dir, ROUTING_PATH, routing());
  return dir;
};

// Replaces the fixture playbook's body, keeping the fixture head. Playbooks
// have no frontmatter.
const playbook = (dir, body) => writeInto(dir, "playbooks/demoing-things.md", FIXTURE_PLAYBOOK_HEAD + "\n" + body);

// A fixture that names a reference bare (an owner) must ship that file, or check 26's bare-exists
// fails, and must read it prefixed somewhere, or check 11 finds no consumer. The read sits under its
// own heading so it never widens check 23's window around a dispatch.
const readSection = (name) => `\n## Inputs\n\nRead \`\${CLAUDE_PLUGIN_ROOT}/references/${name}\` first.\n`;

// Check 15 holds every entry point (command or playbook) to a context-budget entry, so a test that
// adds one gives it an entry, and rebaseline sets every entry to its measured figure and re-records
// the decisions log's budget lines, which check 15's retired-reference rule reads.
const budgetEntryPoints = (dir, ...paths) => {
  const context = JSON.parse(readFileSync(join(dir, CONTEXT_PATH), "utf8"));
  for (const p of paths) context[p] = 0;
  writeInto(dir, CONTEXT_PATH, JSON.stringify(context, null, 2) + "\n");
  rebaseline(dir);
};

// The stage enum lives in commands/cycle.md; checks that consult it need it present, and check 27
// holds the stage table to it.
const withStageEnum = (dir) => {
  writeInto(
    dir,
    "commands/cycle.md",
    "---\ndescription: Fixture command.\n---\n\n" +
      "```markdown\n# devcycle state\n" +
      "- stage: <scoping|planning|execution|finish|done>  (the stage to RESUME at)\n" +
      "```\n"
  );
  const entry = { entry: "playbooks/demoing-things.md", note: "" };
  writeInto(dir, "references/stages.json", JSON.stringify({ scoping: entry, planning: entry, execution: entry, finish: entry }));
};

const ok = (res) => assert.equal(res.status, 0, `expected pass, got:\n${res.stdout}${res.stderr}`);
const failsWith = (res, ...patterns) => {
  assert.equal(res.status, 1, `expected failure, got:\n${res.stdout}${res.stderr}`);
  for (const p of patterns) assert.match(res.stderr, p);
};

// --- check 1: backticked stage references against cycle.md's enum ---

test("stage check: backticked stages in the enum pass, and unbackticked prose is not a reference", () => {
  const dir = makePluginFixture();
  withStageEnum(dir);
  playbook(
    dir,
    "Write `stage: planning`, then `stage: done`.\n\n" +
      "The `stage:` line records the stage to resume at.\n\n" +
      "The pipeline's last stage: resolve the effective git policy.\n"
  );
  rebaseline(dir);
  ok(checkResult(dir, ["1"]));
});

test("stage check: a backticked stage outside the enum fails, naming file and token", () => {
  const dir = makePluginFixture();
  withStageEnum(dir);
  playbook(dir, "Write `stage: reviewing` and continue.\n");
  failsWith(checkResult(dir, ["1"]), /playbooks\/demoing-things\.md/, /reviewing/);
});

// --- check 2: ${user_config.X} against plugin.json's userConfig ---

test("user_config check: a declared knob inside a command's resolver invocation passes, and the literal ${user_config.KEY} placeholder is exempt", () => {
  const dir = makePluginFixture();
  playbook(dir, "The convention is `${user_config.KEY}`.\n");
  // The invocation's ${CLAUDE_PLUGIN_ROOT}/scripts/... path must name a file (check 4).
  writeInto(dir, "scripts/resolve-knobs.mjs", "");
  writeInto(
    dir,
    "commands/cycle.md",
    readFileSync(join(dir, "commands/cycle.md"), "utf8") +
      "\n```\nnode \"${CLAUDE_PLUGIN_ROOT}/scripts/resolve-knobs.mjs\" \\\n  --gitPolicy '${user_config.gitPolicy}'\n```\n"
  );
  withUserConfig(dir, fixedSetKnobs());
  rebaseline(dir);
  ok(checkResult(dir, ["2"]));
});

for (const [where, rel, body] of [
  ["a playbook", "playbooks/demoing-things.md", null],
  ["an agent", "agents/demo.md", "---\nname: demo\n---\n\nResolve `${user_config.profile}`.\n"],
  ["command prose outside the invocation", "commands/cycle.md", null],
]) {
  test(`user_config check: a declared knob in ${where} fails, naming the file`, () => {
    const dir = makePluginFixture();
    if (rel === "playbooks/demoing-things.md") playbook(dir, "Resolve `${user_config.profile}` first.\n");
    else if (rel === "commands/cycle.md")
      writeInto(dir, rel, readFileSync(join(dir, rel), "utf8") + "\nResolve `${user_config.profile}` first.\n");
    else writeInto(dir, rel, body);
    failsWith(checkResult(dir, ["2"]), new RegExp(rel.replace(/[./]/g, "\\$&")), /outside the resolve-knobs\.mjs invocation/);
  });
}

test("user_config check: a resolver invocation copied into a playbook still fails — only command text is templated", () => {
  const dir = makePluginFixture();
  writeInto(dir, "scripts/resolve-knobs.mjs", "");
  playbook(dir, "```\nnode \"${CLAUDE_PLUGIN_ROOT}/scripts/resolve-knobs.mjs\" \\\n  --gitPolicy '${user_config.gitPolicy}'\n```\n");
  withUserConfig(dir, fixedSetKnobs());
  failsWith(checkResult(dir, ["2"]), /playbooks\/demoing-things\.md/, /outside the resolve-knobs\.mjs invocation/);
});

test("user_config check: an undeclared knob fails, naming file and token", () => {
  const dir = makePluginFixture();
  playbook(dir, "Resolve `${user_config.noSuchKnob}` before reviewing.\n");
  failsWith(checkResult(dir, ["2"]), /playbooks\/demoing-things\.md/, /noSuchKnob/);
});

test("user_config check: an unreadable knob list fails loudly rather than skipping the check", () => {
  // Missing entirely, and present but not an object. Either way the check cannot
  // run, and a check that cannot run must not report success.
  for (const userConfig of [undefined, "not-an-object", []]) {
    const dir = makePluginFixture();
    writeInto(
      dir,
      ".claude-plugin/plugin.json",
      JSON.stringify(
        {
          name: "devcycle",
          version: "0.0.1",
          description: "Fixture plugin.",
          license: "MIT",
          dependencies: [{ name: "superpowers", marketplace: "claude-plugins-official" }],
          ...(userConfig === undefined ? {} : { userConfig }),
        },
        null,
        2
      ) + "\n"
    );
    playbook(dir, "Resolve `${user_config.profile}` before planning.\n");
    failsWith(checkResult(dir, ["2"]), /playbooks\/demoing-things\.md/, /profile/, /unverifiable/);
  }
});

test("manifest check: a userConfig entry whose type is outside Claude Code's allowed set fails, naming the knob and the type", () => {
  // Regression guard for 0.17.0: two settings shipped with type "integer",
  // which the plugin loader rejects (allowed: string|number|boolean|directory|file), so the
  // whole plugin failed to load on update. validate.mjs must catch an invalid manifest type
  // before it ships, not the user's loader after release.
  const dir = makePluginFixture();
  writeInto(
    dir,
    ".claude-plugin/plugin.json",
    JSON.stringify(
      {
        name: "devcycle",
        version: "0.0.1",
        description: "Fixture plugin.",
        license: "MIT",
        dependencies: [{ name: "superpowers", marketplace: "claude-plugins-official" }],
        userConfig: {
          profile: { type: "string", title: "Pipeline profile", default: "standard", description: "Fixture knob." },
          staleness: { type: "integer", title: "Staleness", default: 5, description: "Bad-type knob." },
        },
      },
      null,
      2
    ) + "\n"
  );
  failsWith(checkResult(dir, ["manifests"]), /plugin\.json/, /staleness/, /integer/);
});

test("manifest check: every allowed userConfig type passes", () => {
  const dir = makePluginFixture();
  writeInto(
    dir,
    ".claude-plugin/plugin.json",
    JSON.stringify(
      {
        name: "devcycle",
        version: "0.0.1",
        description: "Fixture plugin.",
        license: "MIT",
        dependencies: [{ name: "superpowers", marketplace: "claude-plugins-official" }],
        userConfig: {
          s: { type: "string", title: "s", default: "x", description: "d" },
          n: { type: "number", title: "n", default: 1, description: "d" },
          b: { type: "boolean", title: "b", default: false, description: "d" },
          d: { type: "directory", title: "d", default: ".", description: "d" },
          f: { type: "file", title: "f", default: "x", description: "d" },
        },
      },
      null,
      2
    ) + "\n"
  );
  ok(checkResult(dir, ["manifests"]));
});

// A fixture manifest carrying exactly the given userConfig entries.
const withUserConfig = (dir, userConfig) =>
  writeInto(
    dir,
    ".claude-plugin/plugin.json",
    JSON.stringify(
      { name: "devcycle", version: "0.0.1", description: "Fixture plugin.", license: "MIT", dependencies: [{ name: "superpowers", marketplace: "claude-plugins-official" }], userConfig },
      null,
      2
    ) + "\n"
  );
const stringKnob = (fields) => ({ type: "string", title: "Knob", description: "Fixture knob.", ...fields });

// The fixed-set knobs as `/plugin configure` must list them: exactly the resolver's values.
const FIXED_SET_OPTIONS = {
  gitPolicy: { default: "local-commits-only", options: ["local-commits-only", "push-allowed", "open-pr"] },
  docTrackingPolicy: { default: "standard", options: ["all-local", "standard", "all-tracked"] },
  onDeviceGate: { default: "auto", options: ["auto", "human-required", "auto-ok"] },
};
const fixedSetKnobs = (overrides = {}) =>
  Object.fromEntries(
    Object.entries({ ...FIXED_SET_OPTIONS, ...overrides }).map(([key, fields]) => [key, stringKnob(fields)])
  );

test("manifest check: an options list the plugin loader would reject fails, naming the knob", () => {
  // Claude Code's `claude plugin validate --strict` rejects each of these shapes, and a rejected
  // manifest means the plugin does not load at all — catch it here, before it ships.
  for (const [shape, fields, pattern] of [
    ["an empty list", { default: "x", options: [] }, /at least one/],
    ["a bare string", { default: "x", options: "x" }, /array of strings/],
    ["a non-string entry", { default: "x", options: ["x", 2] }, /array of strings/],
    ["a default outside the list", { default: "z", options: ["x", "y"] }, /default "z" is not one of/],
  ]) {
    const dir = makePluginFixture();
    withUserConfig(dir, { ...fixedSetKnobs(), color: stringKnob(fields) });
    const res = checkResult(dir, ["manifests"]);
    assert.equal(res.status, 1, `${shape}: expected failure, got:\n${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /userConfig\.color\.options/, shape);
    assert.match(res.stderr, pattern, shape);
  }
});

test("manifest check: a fixed-set knob whose options differ from the resolver's values fails, naming the knob and the expected list", () => {
  for (const [shape, key, fields] of [
    ["missing", "onDeviceGate", { default: "auto" }],
    ["a value short", "gitPolicy", { default: "local-commits-only", options: ["local-commits-only", "open-pr"] }],
    ["out of order", "docTrackingPolicy", { default: "standard", options: ["standard", "all-local", "all-tracked"] }],
    ["auto on a knob whose values lack it", "gitPolicy", { default: "auto", options: ["auto", "local-commits-only", "push-allowed", "open-pr"] }],
  ]) {
    const dir = makePluginFixture();
    withUserConfig(dir, fixedSetKnobs({ [key]: fields }));
    const res = checkResult(dir, ["manifests"]);
    assert.equal(res.status, 1, `${shape}: expected failure, got:\n${res.stdout}${res.stderr}`);
    assert.match(res.stderr, new RegExp(`userConfig\\.${key}\\.options`), shape);
    assert.match(res.stderr, /resolve-knobs\.mjs/, shape);
  }
});

test("manifest check: fixed-set options matching the resolver pass, and knobs outside the fixed set need none", () => {
  const dir = makePluginFixture();
  withUserConfig(dir, {
    ...fixedSetKnobs(),
    subagentModel: stringKnob({ default: "auto" }),
    drivePlugins: stringKnob({ default: "none" }),
  });
  ok(checkResult(dir, ["manifests"]));
});

// --- check 3: devcycle:<name> against agents and commands ---

test("devcycle: reference check: names resolving to an agent or a command all pass", () => {
  const dir = makePluginFixture();
  withStageEnum(dir);
  writeInto(dir, "agents/task-reviewer.md", "---\nname: task-reviewer\n---\n\nReviewer.\n");
  writeInto(dir, "references/config.md", "# Config\n");
  playbook(
    dir,
    "Dispatch `devcycle:task-reviewer` with the `subagentModel` per `references/config.md`, resume via `/devcycle:cycle`.\n" +
      readSection("config.md")
  );
  rebaseline(dir);
  ok(checkResult(dir, ["3"]));
});

test("devcycle: reference check: a name resolving to nothing fails, naming file and token", () => {
  const dir = makePluginFixture();
  playbook(dir, "Invoke `devcycle:ghost-stage` to finish.\n");
  failsWith(checkResult(dir, ["3"]), /playbooks\/demoing-things\.md/, /devcycle:ghost-stage/);
});

test("devcycle: reference check: a name resolving to a playbook fails, asking for the path form", () => {
  // Playbooks are addressed by path, never by a devcycle: id — a devcycle:<playbook>
  // is someone invoking stage logic as if it were a user-facing skill.
  const dir = makePluginFixture();
  writeInto(dir, "playbooks/padding-things.md", "# Padding things\n");
  playbook(dir, "Invoke `devcycle:padding-things` to finish.\n");
  failsWith(
    checkResult(dir, ["3"]),
    /playbooks\/demoing-things\.md/,
    /devcycle:padding-things names a playbook/,
    /\$\{CLAUDE_PLUGIN_ROOT\}\/playbooks\/padding-things\.md/
  );
});

test("devcycle: reference check: an anchor inside an HTML comment is exempt, the same name in prose is not", () => {
  // A splice anchor a script renders into its output is not an invocation, so a surface file
  // may state one verbatim. Nothing else about the check moves: the same name in prose still
  // has to resolve to an agent or a command.
  const dir = makePluginFixture();
  playbook(dir, "Replace `<!-- devcycle:highlights -->` with prose.\n");
  rebaseline(dir);
  ok(checkResult(dir, ["3"]));
  playbook(dir, "Replace `<!-- devcycle:highlights -->` with prose, then run `devcycle:highlights`.\n");
  failsWith(checkResult(dir, ["3"]), /playbooks\/demoing-things\.md/, /devcycle:highlights/);
});

test("devcycle: reference check: the comment exemption is scoped to a bare anchor, not any comment containing one", () => {
  // The exemption covers a comment whose entire body is a devcycle:<name> splice anchor. A
  // comment that merely mentions one inline, inside a longer sentence of prose, is not a
  // splice anchor and must still be checked like any other text.
  const dir = makePluginFixture();
  playbook(dir, "<!-- a note about devcycle:not-a-real-thing in passing -->\n");
  failsWith(checkResult(dir, ["3"]), /playbooks\/demoing-things\.md/, /devcycle:not-a-real-thing/);
  playbook(dir, "<!-- devcycle:highlights -->\n");
  rebaseline(dir);
  ok(checkResult(dir, ["3"]));
});

// --- check 4: ${CLAUDE_PLUGIN_ROOT}/<path> against the tree ---

test("plugin-root check: a path that does not exist fails, naming file and token", () => {
  const dir = makePluginFixture();
  playbook(dir, "Read `${CLAUDE_PLUGIN_ROOT}/references/nowhere.md` and follow it.\n");
  failsWith(checkResult(dir, ["4"]), /playbooks\/demoing-things\.md/, /references\/nowhere\.md/);
});

// --- check 5: a playbook emitting a handoff block must name the reference ---

test("handoff check: a playbook emitting a handoff block that names references/handoff.md passes", () => {
  const dir = makePluginFixture();
  writeInto(dir, "references/handoff.md", "# Handoff\n\nThe block shape.\n");
  playbook(dir, "Read `${CLAUDE_PLUGIN_ROOT}/references/handoff.md` and follow it.\n\n## Handoff\n\nEmit the block.\n");
  rebaseline(dir);
  ok(checkResult(dir, ["5"]));
});

test("handoff check: a playbook emitting a handoff block without the reference fails, naming file and token", () => {
  const dir = makePluginFixture();
  playbook(dir, "## Handoff\n\nEmit whatever block you like.\n");
  failsWith(checkResult(dir, ["5"]), /playbooks\/demoing-things\.md/, /references\/handoff\.md/);
});

// The tree spells the same act three ways; the check has to recognise all three.
// Sources: playbooks/scoping-the-request.md ("## Output and handoff"),
// playbooks/taking-the-fast-path.md ("6. **Handoff.**"),
// playbooks/reviewing-code.md ("emit the handoff block per …").
for (const [form, body] of [
  ["a heading that names the handoff among other words", "## Output and handoff\n\nEmit the block.\n"],
  ["a bold run-in step label", "6. **Handoff.** Emit this stage's block with the fields below.\n"],
  ["an inline instruction to emit the block", "Close the state file, then emit the handoff block with the paths.\n"],
])
  test(`handoff check: ${form} without the reference fails, naming file and token`, () => {
    const dir = makePluginFixture();
    playbook(dir, body);
    failsWith(checkResult(dir, ["5"]), /playbooks\/demoing-things\.md/, /references\/handoff\.md/);
  });

test("handoff check: a playbook that states it emits no handoff block is not an emitter", () => {
  // playbooks/learning-from-sessions.md, profiling-sessions.md and onboarding-a-repo.md
  // all say this and reference nothing; a matcher on the bare phrase would fail them.
  const dir = makePluginFixture();
  playbook(dir, "This run starts no cycle and emits no handoff block.\n\nNeither mode emits a handoff block.\n");
  rebaseline(dir);
  ok(checkResult(dir, ["5"]));
});

// --- check 6: commands against the routing table in docs/routing.md ---

test("routing check: a command missing from the routing table fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, "commands/verify.md", '---\ndescription: "v"\n---\n');
  const { status, stderr } = checkResult(dir, ["6"]);
  assert.equal(status, 1);
  assert.match(stderr, /verify\.md.*routing table/);
});

test("routing check: a side-effectful command without the guard fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, ROUTING_PATH, routing("| set up a repo | `onboard` | side-effectful | no |\n"));
  writeInto(dir, "commands/onboard.md", '---\ndescription: "o"\n---\n');
  const { status, stderr } = checkResult(dir, ["6"]);
  assert.equal(status, 1);
  assert.match(stderr, /onboard\.md.*disable-model-invocation/);
});

test("routing check: a read-only command carrying the guard fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, ROUTING_PATH, routing("| review code | `review` | read-only | yes |\n"));
  writeInto(dir, "commands/review.md", '---\ndescription: "r"\ndisable-model-invocation: true\n---\n');
  const { status, stderr } = checkResult(dir, ["6"]);
  assert.equal(status, 1);
  assert.match(stderr, /review\.md.*forbids disable-model-invocation/);
});

// The third clause of the consequence contract: `confirm-first` is the deliberate
// exception class, and every member names its justification inline.

test("routing check: a confirm-first command whose justification is missing fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, ROUTING_PATH, ROUTING_HEAD + CYCLE_ROW);
  failsWith(checkResult(dir, ["6"]), /docs\/routing\.md/, /cycle.*confirm-first.*justification/);
});

test("routing check: a confirm-first justification that is only a label fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, ROUTING_PATH, ROUTING_HEAD + CYCLE_ROW + "\n**`cycle`'s justification.**\n");
  failsWith(checkResult(dir, ["6"]), /docs\/routing\.md/, /cycle.*confirm-first.*justification/);
});

test("routing check: a justification naming another command does not cover this one", () => {
  const dir = makePluginFixture();
  writeInto(
    dir,
    ROUTING_PATH,
    ROUTING_HEAD +
      CYCLE_ROW +
      "| plan a change | `sketch` | confirm-first | yes |\n" +
      CYCLE_JUSTIFICATION
  );
  writeInto(dir, "commands/sketch.md", '---\ndescription: "s"\n---\n');
  failsWith(checkResult(dir, ["6"]), /docs\/routing\.md/, /sketch.*confirm-first.*justification/);
});

test("routing check: a command listed twice in the routing table fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, ROUTING_PATH, ROUTING_HEAD + CYCLE_ROW + CYCLE_ROW + CYCLE_JUSTIFICATION);
  failsWith(checkResult(dir, ["6"]), /docs\/routing\.md.*cycle appears more than once/);
});

test("routing check: a routing row naming no command fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, ROUTING_PATH, routing("| do the thing | `ghost` | read-only | yes |\n"));
  failsWith(checkResult(dir, ["6"]), /docs\/routing\.md.*"ghost" names no command/);
});

// --- check 6, fourth clause: the description's consequence term vs. the routing row ---

test("consequence parity: a description naming its own consequence passes", () => {
  const dir = makePluginFixture();
  writeInto(dir, ROUTING_PATH, routing("| review code | `review` | read-only | yes |\n"));
  writeInto(dir, "commands/review.md", '---\ndescription: "Review a branch. Read-only, starts no cycle."\n---\n');
  budgetEntryPoints(dir, "commands/review.md");
  ok(checkResult(dir, ["6"]));
});

test("consequence parity: a description naming a different consequence fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, ROUTING_PATH, routing("| review code | `review` | read-only | yes |\n"));
  writeInto(dir, "commands/review.md", '---\ndescription: "Review a branch. Side-effectful — it edits docs."\n---\n');
  failsWith(checkResult(dir, ["6"]), /review\.md/, /side-effectful/, /docs\/routing\.md assigns "read-only"/);
});

// continue.md's real description is unquoted where every other command's is quoted, so a
// quoted-only reader would skip exactly the file most likely to drift.
test("consequence parity: an unquoted description is read, not skipped", () => {
  const dir = makePluginFixture();
  writeInto(dir, ROUTING_PATH, routing("| review code | `review` | read-only | yes |\n"));
  writeInto(dir, "commands/review.md", "---\ndescription: Review a branch. Confirm-first, it asks before writing.\n---\n");
  failsWith(checkResult(dir, ["6"]), /review\.md/, /confirm-first/, /docs\/routing\.md assigns "read-only"/);
});

// The mirror image of the test above: `read-only` has to be caught as a *detected* term and
// not only as the matching consequence. A command whose description calls itself read-only
// while the table assigns side-effectful is exactly the drift this clause exists to catch.
test("consequence parity: a description claiming read-only against a side-effectful row fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, ROUTING_PATH, routing("| turn sessions into rules | `learn` | side-effectful | no |\n"));
  writeInto(
    dir,
    "commands/learn.md",
    '---\ndescription: "Distil sessions into landed rules. Read-only — it writes nothing."\ndisable-model-invocation: true\n---\n'
  );
  failsWith(checkResult(dir, ["6"]), /learn\.md/, /read-only/, /docs\/routing\.md assigns "side-effectful"/);
});

// --- check 6, fifth clause: the routing row's consequence is one of routing.md's own classes ---

test("consequence classes: a typo'd consequence cell fails, naming the row and the allowed classes", () => {
  const dir = makePluginFixture();
  writeInto(dir, ROUTING_PATH, routing("| review code | `review` | readonly | yes |\n"));
  writeInto(dir, "commands/review.md", '---\ndescription: "Review a branch."\n---\n');
  failsWith(
    checkResult(dir, ["6"]),
    /docs\/routing\.md.*"review".*"readonly"/,
    /read-only.*confirm-first.*side-effectful.*resume/
  );
});

// A typo is not merely unnoticed: an unknown class matches none of the three guard clauses, so
// it silently waives the guard the real class would have required.
test("consequence classes: a typo'd side-effectful row no longer waives disable-model-invocation", () => {
  const dir = makePluginFixture();
  writeInto(dir, ROUTING_PATH, routing("| turn sessions into rules | `learn` | side-effectfull | no |\n"));
  writeInto(dir, "commands/learn.md", '---\ndescription: "Distil sessions into landed rules."\n---\n');
  failsWith(checkResult(dir, ["6"]), /docs\/routing\.md.*"learn".*"side-effectfull"/);
});

// Losing the class list must be reported as itself. Falling through to "no classes known, so
// every cell is fine" would disarm this clause exactly when routing.md is the thing that broke.
test("consequence classes: a routing.md whose class list is unreadable fails loudly", () => {
  const dir = makePluginFixture();
  writeInto(
    dir,
    ROUTING_PATH,
    "# Routing\n\n| intent | entry point | consequence | model-invocable |\n| --- | --- | --- | --- |\n" +
      CYCLE_ROW +
      CYCLE_JUSTIFICATION
  );
  failsWith(checkResult(dir, ["6"]), /docs\/routing\.md.*class list/);
});

// --- check 6, sixth clause: routing.md's vocabulary and the classes the guards act on agree ---

test("consequence vocabulary: a fifth class no clause acts on fails, naming it", () => {
  const dir = makePluginFixture();
  writeInto(dir, ROUTING_PATH, routingWithClasses([...ROUTING_CLASS_BULLETS, "- `advisory` — reports and nothing else."]));
  failsWith(checkResult(dir, ["6"]), /docs\/routing\.md.*"advisory".*no clause/);
});

test("consequence vocabulary: a class the guards act on that routing.md stops defining fails", () => {
  const dir = makePluginFixture();
  const dropped = ROUTING_CLASS_BULLETS.filter((b) => !b.startsWith("- `resume`"));
  writeInto(dir, ROUTING_PATH, routingWithClasses(dropped));
  failsWith(checkResult(dir, ["6"]), /docs\/routing\.md.*"resume".*no longer defines/);
});

// The scan ends at the blank line after the list, so a later top-level bullet of the same shape is
// not absorbed into the vocabulary. Only the table's position prevented that before; here the list
// is followed by a stray bullet, and the run has to stay green.
// A wrong vocabulary and a typo'd cell are independently actionable, so reporting only the
// vocabulary would hide the typo until someone fixed the vocabulary and CI ran again.
test("consequence vocabulary: a disagreement and a typo'd row are both reported in one run", () => {
  const dir = makePluginFixture();
  const renamed = ROUTING_CLASS_BULLETS.map((b) => b.replace("`side-effectful`", "`mutating`"));
  writeInto(dir, ROUTING_PATH, routingWithClasses(renamed, "| review code | `review` | readonly | yes |\n"));
  writeInto(dir, "commands/review.md", '---\ndescription: "Review a branch."\n---\n');
  failsWith(
    checkResult(dir, ["6"]),
    /docs\/routing\.md.*"mutating".*no clause/,
    /docs\/routing\.md.*"side-effectful".*no longer defines/,
    /docs\/routing\.md.*"review".*"readonly"/
  );
});

test("consequence vocabulary: a top-level bullet past the end of the list is not absorbed", () => {
  const dir = makePluginFixture();
  const stray = [...ROUTING_CLASS_BULLETS, "", "- `legacy` — a later top-level bullet, not part of the vocabulary."];
  writeInto(dir, ROUTING_PATH, routingWithClasses(stray));
  ok(checkResult(dir, ["6"]));
});

// --- check 7: a skill is a standalone helper pointing at one playbook ---

const SKILL_ROW = "| show the fixture things | `show-things` | read-only | yes |\n";
const skillMd = ({ name = "show-things", extra = "", description = "Show the fixture things on request.", body } = {}) =>
  `---\nname: ${name}\ndescription: "${description}"\n${extra}---\n\n# show-things\n\n` +
  (body ?? "Follow `${CLAUDE_PLUGIN_ROOT}/playbooks/demoing-things.md`.\n\nReport per `${CLAUDE_PLUGIN_ROOT}/references/output.md`.\n");
// A green fixture with one skill, its routing row, an output reference to read and a measured budget.
const withSkill = ({ id = "show-things", row = SKILL_ROW, ...md } = {}) => {
  const dir = makePluginFixture();
  writeInto(dir, "references/output.md", "# Output\n\nHow a fixture reports.\n");
  writeInto(dir, `skills/${id}/SKILL.md`, skillMd(md));
  writeInto(dir, "docs/design/README.md", `# Design\n\n## 19. Promises\n\n- **P8** Standalone tools: cycle, ${id}.\n`);
  writeInto(dir, ROUTING_PATH, routing(row));
  budgetEntryPoints(dir, `skills/${id}/SKILL.md`);
  return dir;
};

test("skills check: a thin skill pointing at one playbook passes", () => {
  ok(checkResult(withSkill(), ["7"]));
});

test("skills check: a file beside SKILL.md fails", () => {
  const dir = withSkill();
  writeInto(dir, "skills/show-things/notes.md", "# Notes\n");
  failsWith(checkResult(dir, ["7"]), /skills\/show-things\/notes\.md: a skill directory holds only SKILL\.md/);
});

test("skills check: a frontmatter name that differs from the directory id fails", () => {
  failsWith(checkResult(withSkill({ name: "something-else" }), ["7"]), /frontmatter name "something-else" must equal the directory id "show-things"/);
});

test("skills check: a frontmatter key beyond name and description fails", () => {
  failsWith(checkResult(withSkill({ extra: "disable-model-invocation: true\n" }), ["7"]), /frontmatter carries exactly name and description/);
});

test("skills check: a gerund skill id fails", () => {
  const dir = withSkill({ id: "listing", name: "listing", row: "| list | `listing` | read-only | yes |\n" });
  failsWith(checkResult(dir, ["7"]), /skills\/listing: skill ids are verbs, not gerunds/);
});

test("skills check: a skill id that a command already uses fails", () => {
  const dir = withSkill({ id: "cycle", name: "cycle", row: "" });
  failsWith(checkResult(dir, ["7"]), /skills\/cycle: shares its id with commands\/cycle\.md/);
});

test("skills check: a body reading two playbooks fails", () => {
  const body = "Follow `${CLAUDE_PLUGIN_ROOT}/playbooks/demoing-things.md`, then `${CLAUDE_PLUGIN_ROOT}/playbooks/other-thing-doing.md`.\n\nReport per `${CLAUDE_PLUGIN_ROOT}/references/output.md`.\n";
  failsWith(checkResult(withSkill({ body }), ["7"]), /reads 2 playbooks — a skill points at exactly one/);
});

test("skills check: a body with no Report-per read of references/output.md fails", () => {
  failsWith(checkResult(withSkill({ body: "Follow `${CLAUDE_PLUGIN_ROOT}/playbooks/demoing-things.md`.\n" }), ["7"]), /carries no "Report per" read of references\/output\.md/);
});

test("skills check: a playbook that writes the state file cannot back a skill", () => {
  const dir = withSkill();
  playbook(dir, "Write `.devcycle/state.md` with the stage.\n");
  rebaseline(dir);
  failsWith(checkResult(dir, ["7"]), /playbooks\/demoing-things\.md:\d+: uses the cycle machinery, but skills\/show-things\/SKILL\.md points at it/);
});

test("skills check: a playbook that runs the handoff machinery cannot back a skill", () => {
  const dir = withSkill();
  playbook(dir, "Run `handoff-mark.mjs --ready` at the end.\n");
  rebaseline(dir);
  failsWith(checkResult(dir, ["7"]), /uses the cycle machinery/);
});

test("skills check: a playbook that only denies using the state file passes", () => {
  const dir = withSkill();
  playbook(dir, "It starts no cycle and creates, reads, or writes no `.devcycle/state.md`.\n");
  rebaseline(dir);
  ok(checkResult(dir, ["7"]));
});

test("skills check: a skill missing from the routing table fails", () => {
  failsWith(checkResult(withSkill({ row: "" }), ["6"]), /skills\/show-things\/SKILL\.md: missing from the routing table/);
});

test("skills check: a side-effectful skill fails — a skill is read-only or confirm-first", () => {
  const dir = withSkill({ row: "| show | `show-things` | side-effectful | no |\n" });
  failsWith(checkResult(dir, ["6"]), /consequence "side-effectful" — a skill is read-only or confirm-first/);
});

test("skills check: a confirm-first skill with no justification fails", () => {
  const dir = withSkill({ row: "| show | `show-things` | confirm-first | yes |\n" });
  failsWith(checkResult(dir, ["6"]), /`show-things` is confirm-first but names no justification/);
});

test("skills check: a skill description that names another class fails the parity check", () => {
  failsWith(checkResult(withSkill({ description: "Show the fixture things. Side-effectful." }), ["6"]), /skills\/show-things\/SKILL\.md: description says "side-effectful"/);
});

test("skills check: devcycle:<id> resolves to a skill", () => {
  const dir = withSkill();
  playbook(dir, "Offer `devcycle:show-things` when the user asks.\n");
  rebaseline(dir);
  ok(checkResult(dir, ["7"]));
});

test("skills check: a skill's description counts toward the description budget", () => {
  failsWith(checkResult(withSkill({ description: "x".repeat(6001) }), ["description-budget"]), /total description budget \d+ > 6000/);
});

test("skills check: a skill with no context-budget entry fails check 15", () => {
  const dir = withSkill();
  const context = JSON.parse(readFileSync(join(dir, CONTEXT_PATH), "utf8"));
  delete context["skills/show-things/SKILL.md"];
  writeInto(dir, CONTEXT_PATH, JSON.stringify(context, null, 2) + "\n");
  recordBudgets(dir);
  failsWith(checkResult(dir, ["15"]), /skills\/show-things\/SKILL\.md: no entry in tests\/fixtures\/context-budget\.json/);
});

test("skills check: a SKILL.md over commandMax fails check 9", () => {
  const dir = withSkill();
  writeInto(dir, "tests/fixtures/surface-budget.json", JSON.stringify({ surfaceTotal: 3620, commandMax: 5, playbookMax: 154 }, null, 2) + "\n");
  recordBudgets(dir);
  failsWith(checkResult(dir, ["9"]), /skills\/show-things\/SKILL\.md: \d+ lines > 5/);
});

// --- check 8: commands are verbs, playbooks are gerunds ---

test("naming check: a command named as a gerund fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, "commands/reviewing.md", '---\ndescription: "r"\n---\n');
  const { status, stderr } = checkResult(dir, ["8"]);
  assert.equal(status, 1);
  assert.match(stderr, /reviewing\.md.*verbs, not gerunds/);
});

test("naming check: a playbook that is not a gerund fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, "playbooks/fast-path.md", "# Fast path\n");
  const { status, stderr } = checkResult(dir, ["8"]);
  assert.equal(status, 1);
  assert.match(stderr, /fast-path\.md.*gerunds/);
});

// --- check 9: line budgets, per file and across the surface ---

test("budget check: a command over 100 lines fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, "commands/cycle.md", '---\ndescription: "c"\n---\n' + "x\n".repeat(120));
  const { status, stderr } = checkResult(dir, ["9"]);
  assert.equal(status, 1);
  assert.match(stderr, /commands\/cycle\.md: \d+ lines > 104/);
});

// Pads the surface with `count` gerund-named playbooks of 100 lines each — each
// one under the 150-line per-file ceiling, so only the total arm can fire.
// Each padding playbook also gets a context-budget entry at its measured figure: check 15 requires
// every entry point to declare one, and these exist to move the line total. The decisions log
// records the new entries for check 15's retired-reference rule.
const padSurface = (dir, count) => {
  const padding = Array.from({ length: count }, (_, i) => `playbooks/padding-${i}.md`);
  for (const p of padding) writeInto(dir, p, "x\n".repeat(100));
  budgetEntryPoints(dir, ...padding);
};

test("budget check: a surface over 3500 lines in total fails", () => {
  const dir = makePluginFixture();
  padSurface(dir, 40); // 4000 lines
  const { status, stderr } = checkResult(dir, ["9"]);
  assert.equal(status, 1);
  assert.match(stderr, /runtime surface \d+ lines > baseline 3620/);
  assert.doesNotMatch(stderr, /lines > 154/); // the total arm fired, not the per-file arm
});

test("budget check: a playbook over 150 lines fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, "playbooks/padding-things.md", "x\n".repeat(160));
  const { status, stderr } = checkResult(dir, ["9"]);
  assert.equal(status, 1);
  assert.match(stderr, /playbooks\/padding-things\.md: \d+ lines > 154/);
  assert.doesNotMatch(stderr, /runtime surface/); // the per-file arm fired, not the total arm
});

// Writes one padding playbook of `count` lines with a context-budget entry at its measured figure.
const padPlaybook = (dir, count) => {
  writeInto(dir, "playbooks/padding-things.md", "x\n".repeat(count));
  budgetEntryPoints(dir, "playbooks/padding-things.md");
};

test("budget check: a playbook fewer than 5 lines under playbookMax passes with a notice naming it and the fix", () => {
  const dir = makePluginFixture();
  padPlaybook(dir, 154 - 2);
  const { status, stdout } = checkResult(dir, ["9"]);
  assert.equal(status, 0, stdout);
  assert.match(
    stdout,
    /^validate: notice: playbooks\/padding-things\.md: 152 lines, fewer than 5 under the playbookMax ceiling 154 — trim it before adding to it, or raise the ceiling with a decisions entry$/m
  );
  assert.equal(stdout.match(/validate: notice:/g).length, 1, stdout);
});

test("budget check: a command fewer than 5 lines under commandMax passes with a notice", () => {
  const dir = makePluginFixture();
  const command = readFileSync(join(dir, "commands/cycle.md"), "utf8");
  const have = command.replace(/\n$/, "").split("\n").length;
  writeInto(dir, "commands/cycle.md", command + "x\n".repeat(104 - 1 - have));
  rebaseline(dir);
  const { status, stdout } = checkResult(dir, ["9"]);
  assert.equal(status, 0, stdout);
  assert.match(stdout, /^validate: notice: commands\/cycle\.md: 103 lines, fewer than 5 under the commandMax ceiling 104 — /m);
});

test("budget check: a playbook over playbookMax gets its failure and no notice", () => {
  const dir = makePluginFixture();
  padPlaybook(dir, 154 + 1);
  const { status, stdout, stderr } = checkResult(dir, ["9"]);
  assert.equal(status, 1);
  assert.match(stderr, /playbooks\/padding-things\.md: 155 lines > 154/);
  assert.doesNotMatch(stdout, /validate: notice:/);
});

test("budget check: a playbook 5 lines under playbookMax prints no notice", () => {
  const dir = makePluginFixture();
  padPlaybook(dir, 154 - 5);
  const { status, stdout } = checkResult(dir, ["9"]);
  assert.equal(status, 0, stdout);
  assert.doesNotMatch(stdout, /validate: notice:/);
});

// --- check 10: no agent pins a model ---

test("agent check: a model: pin in agent frontmatter fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, "agents/implementer.md", "---\nname: implementer\nmodel: sonnet\n---\n");
  const { status, stderr } = checkResult(dir, ["10"]);
  assert.equal(status, 1);
  assert.match(stderr, /agents\/implementer\.md.*must not set model:/);
});

// --- check 11: every reference has a consumer ---

test("reference check: a reference with no consumer fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, "references/orphan.md", "# Orphan\n");
  const { status, stderr } = checkResult(dir, ["11"]);
  assert.equal(status, 1);
  assert.match(stderr, /orphan\.md.*no consumer/);
});

test("reference check: a reference that mentions only itself is still an orphan", () => {
  const dir = makePluginFixture();
  writeInto(dir, "references/orphan.md", "# Orphan\n\nSee references/orphan.md for the shape.\n");
  const { status, stderr } = checkResult(dir, ["11"]);
  assert.equal(status, 1);
  assert.match(stderr, /orphan\.md.*no consumer/);
});

test("reference check: references/README.md (the index) is exempt from the consumer gate, but a real orphan still fails", () => {
  // The index is a consumer OF references, not a loadable reference — nothing cites it, and
  // requiring it to have a consumer would be self-defeating. The exemption is scoped to it alone.
  const indexed = makePluginFixture();
  writeInto(indexed, "references/README.md", "# References\n\n- `handoff.md` — the handoff block shape.\n");
  ok(checkResult(indexed, ["11"]));

  // Discriminating case: any other consumer-less reference must still fail, so the exemption
  // cannot let the whole gate pass vacuously.
  const orphaned = makePluginFixture();
  writeInto(orphaned, "references/README.md", "# References\n\n- `orphan.md` — a reference.\n");
  writeInto(orphaned, "references/orphan.md", "# Orphan\n");
  failsWith(checkResult(orphaned, ["11"]), /orphan\.md.*no consumer/);
});

// --- the description budget reads commands, not whatever else lands in the directory ---

test("description budget: a .DS_Store beside the commands is not read as a command", () => {
  const dir = makePluginFixture();
  writeInto(dir, "commands/.DS_Store", "\x00\x00\x00\x01Bud1\x00\x00\x00\x00");
  ok(checkResult(dir, ["description-budget"]));
});

// --- check 12: the state-file shape, resume.md declaring it and a fixture carrying it ---

const STATE_FIELDS = ["stage", "root", "branch", "request", "plan", "ledger", "updated"];

// references/resume.md owns the shape. A script consumer keeps check 11 satisfied.
const declareState = (dir, fields = STATE_FIELDS) => {
  writeInto(
    dir,
    "references/resume.md",
    "# Resuming a run\n\nThe state file's shape:\n\n```markdown\n# devcycle state\n" +
      fields.map((f) => `- ${f}: <value>\n`).join("") +
      "```\n"
  );
  writeInto(dir, "scripts/reads-state.mjs", 'readFileSync(join(root, "references/resume.md"), "utf8");\n');
};
const stateFixture = (dir, lines) =>
  writeInto(dir, "tests/fixtures/golden-path/state.md", "# devcycle state\n" + lines.join("\n") + "\n");
const allFields = (fields = STATE_FIELDS) => fields.map((f) => `- ${f}: something`);

test("state-file check: a fixture missing a declared field fails, naming file and field", () => {
  const dir = makePluginFixture();
  declareState(dir);
  stateFixture(dir, allFields().filter((l) => !l.startsWith("- plan:")));
  failsWith(checkResult(dir, ["12"]), /tests\/fixtures\/golden-path\/state\.md/, /plan/);
});

test("state-file check: a declared field left blank is missing", () => {
  const dir = makePluginFixture();
  declareState(dir);
  stateFixture(dir, allFields().map((l) => (l.startsWith("- plan:") ? "- plan:" : l)));
  failsWith(checkResult(dir, ["12"]), /tests\/fixtures\/golden-path\/state\.md/, /plan/);
});

test("state-file check: a fixture may carry a field the shape does not declare", () => {
  // references/resume.md: "A stage may add evidence rows of its own for states this
  // table does not name" — an extra row is not drift.
  const dir = makePluginFixture();
  declareState(dir);
  stateFixture(dir, [...allFields(), "- reviewCommit: abc1234"]);
  ok(checkResult(dir, ["12"]));
});

test("state-file check: a declared shape with no fixture carrying it fails", () => {
  const dir = makePluginFixture();
  declareState(dir);
  writeInto(dir, "tests/fixtures/golden-path/ledger.md", "# ledger\n");
  failsWith(checkResult(dir, ["12"]), /state file/, /no fixture/);
});

test("state-file check: a fixture whose shape is declared nowhere fails as unverifiable", () => {
  const dir = makePluginFixture();
  stateFixture(dir, allFields());
  failsWith(checkResult(dir, ["12"]), /tests\/fixtures\/golden-path\/state\.md/, /unverifiable/);
});

test("state-file check: a blank line inside the template does not drop the fields after it", () => {
  // The extraction used to read a run of consecutive `- ` lines, which stops at the first
  // line that is not a field: one blank line took it from every field to the few above the
  // gap, and the check then passed while the fixture had genuinely drifted.
  const dir = makePluginFixture();
  declareState(dir);
  const resume = join(dir, "references/resume.md");
  writeFileSync(resume, readFileSync(resume, "utf8").replace("- plan:", "\n- plan:"));
  stateFixture(dir, allFields().filter((l) => !l.startsWith("- updated:")));
  failsWith(checkResult(dir, ["12"]), /state file drifted/, /updated/);
});

test("state-file check: two declared shapes fail rather than the first one silently winning", () => {
  const dir = makePluginFixture();
  declareState(dir);
  stateFixture(dir, allFields());
  const resume = join(dir, "references/resume.md");
  writeFileSync(resume, readFileSync(resume, "utf8") + "\n```markdown\n# devcycle state\n- stage: <stale>\n```\n");
  failsWith(checkResult(dir, ["12"]), /references\/resume\.md/, /declared exactly once/);
});

test("state-file check: a resume.md that declares no template fails instead of going quiet", () => {
  // Renaming the header on both sides while the checker's constant stays stale used to empty
  // the template AND the fixture list at once, so every branch went silent.
  const dir = makePluginFixture();
  declareState(dir);
  const resume = join(dir, "references/resume.md");
  writeFileSync(resume, readFileSync(resume, "utf8").replace("# devcycle state", "# devcycle run state"));
  stateFixture(dir, allFields());
  failsWith(checkResult(dir, ["12"]), /references\/resume\.md/, /undeclared/);
});

// --- check 13: the run-record schema and its golden fixture ---

// Check 13 reads the schema, the golden file, the culprit slugs the golden file names, and the
// surface prose that names every flag rule 2 requires; the fixture carries those and nothing else,
// not a copy of the working tree. The playbook below stands for the commands and references that
// name the flags in the shipped surface, and the slugs keep their shipped entries under the
// fixture's own stage enum.
const RUN_RECORD_FLAGS = ["plugin-version", "plugin-sha", "knobs", "sessionId", "driven", "stage"];
const makeRunRecordFixture = () => {
  const dir = makePluginFixture();
  for (const rel of ["tests/fixtures/run-record.schema.json", "tests/fixtures/run-record.golden.jsonl"])
    writeInto(dir, rel, readFileSync(join(REPO_ROOT, rel), "utf8"));
  const named = new Set(readFileSync(join(dir, "tests/fixtures/run-record.golden.jsonl"), "utf8").match(/(?<="culprit":")[^"]+/g));
  const shipped = JSON.parse(readFileSync(join(REPO_ROOT, "references/culprits.json"), "utf8"));
  writeInto(dir, "references/culprits.json", JSON.stringify(shipped.filter((c) => named.has(c.slug)).map((c) => ({ ...c, phase: ["execution"] })), null, 2) + "\n");
  playbook(dir, `Record the run with ${RUN_RECORD_FLAGS.map((flag) => `--${flag} <value>`).join(" ")}.\n`);
  rebaseline(dir);
  return dir;
};

test("check 13 fails when the golden record violates the schema", () => {
  const dir = makeRunRecordFixture();
  writeFileSync(
    join(dir, "tests/fixtures/run-record.golden.jsonl"),
    JSON.stringify({ kind: "dispatch", runId: "r1", modelSource: "guessed" }) + "\n"
  );
  const r = checkResult(dir, ["13"]);
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /run-record\.golden\.jsonl/);
});

test("check 13 fails when the schema declares a kind the golden record never exercises", () => {
  const dir = makeRunRecordFixture();
  const schema = JSON.parse(
    readFileSync(join(dir, "tests/fixtures/run-record.schema.json"), "utf8")
  );
  schema.oneOf.push({
    type: "object",
    properties: { kind: { const: "phantom" }, runId: { type: "string" } },
    required: ["kind", "runId"],
    additionalProperties: false,
  });
  writeFileSync(
    join(dir, "tests/fixtures/run-record.schema.json"),
    JSON.stringify(schema, null, 2) + "\n"
  );
  const r = checkResult(dir, ["13"]);
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /phantom/);
});

// check 13's "missing required field" arm used `!(req in obj)` alone, which JSON.parse can
// never distinguish from "present as JS-undefined" — that shape only exists in-memory (e.g.
// run-record.mjs's own writeLine() building `{ pluginVersion: flags["plugin-version"] }` when
// the flag is absent), and collapses to a truly-absent key the instant it round-trips through
// JSON.stringify (which drops undefined-valued keys) and back through JSON.parse from disk —
// the only way check 13 ever sees a golden line. Confirmed live (see task 37's report): this
// reproduction is already rejected by the pre-fix `!(req in obj)` check, so it is not a
// red-green pair for the added `|| obj[req] === undefined` arm — kept as a regression test for
// the missing-field message, with the finding disclosed rather than a fabricated red.
test("check 13 rejects a golden line missing a required field via JSON.stringify's undefined-drop", () => {
  const dir = makeRunRecordFixture();
  const golden = readFileSync(join(dir, "tests/fixtures/run-record.golden.jsonl"), "utf8").trim().split("\n");
  const runLine = JSON.parse(golden[0]);
  const broken = [JSON.stringify({ ...runLine, pluginVersion: undefined }), ...golden.slice(1)].join("\n") + "\n";
  writeFileSync(join(dir, "tests/fixtures/run-record.golden.jsonl"), broken);
  const r = checkResult(dir, ["13"]);
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /pluginVersion/);
});

test("check 13 rejects a golden line whose integer field violates the schema's minimum", () => {
  const dir = makeRunRecordFixture();
  const golden = readFileSync(join(dir, "tests/fixtures/run-record.golden.jsonl"), "utf8").trim().split("\n");
  const verdictLine = JSON.parse(golden.find((l) => JSON.parse(l).kind === "verdict"));
  verdictLine.round = -1; // schema declares "round": { "type": "integer", "minimum": 1 }
  const lines = golden.map((l) => (JSON.parse(l).kind === "verdict" ? JSON.stringify(verdictLine) : l));
  writeFileSync(join(dir, "tests/fixtures/run-record.golden.jsonl"), lines.join("\n") + "\n");
  const r = checkResult(dir, ["13"]);
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /round/);
});

test("check 13 fails when a declared optional schema field is never exercised by the golden fixture", () => {
  const dir = makeRunRecordFixture();
  const schemaPath = join(dir, "tests/fixtures/run-record.schema.json");
  const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
  // Add a field nothing in the (post-Task-36) golden fixture carries.
  const dispatchSub = schema.oneOf.find((s) => s.properties?.kind?.const === "dispatch");
  dispatchSub.properties.neverExercised = { type: "string" };
  writeFileSync(schemaPath, JSON.stringify(schema));
  // golden.jsonl copied unchanged — it never mentions "neverExercised".
  const r = checkResult(dir, ["13"]);
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /neverExercised/);
});

test("check 13 rule 2 fails when the schema declares a field no surface file's run-record.mjs append instruction names", () => {
  const dir = makeRunRecordFixture();
  const schemaPath = join(dir, "tests/fixtures/run-record.schema.json");
  const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
  // Rule 2 is scoped to "run"/"session" kinds only (2026-08-11 decision, docs/DECISIONS.md) —
  // "session" carries the fewest fields, so it is the simplest kind to inject an orphan into.
  const sessionSub = schema.oneOf.find((s) => s.properties?.kind?.const === "session");
  sessionSub.properties.orphanField = { type: "string" };
  sessionSub.required.push("orphanField");
  writeFileSync(schemaPath, JSON.stringify(schema));
  // Satisfy the required-field check so only rule 2 (no surface instruction names
  // --orphanField) can fail this — the fixture's surface names the real flags only, never
  // "orphanField" or "--orphanField".
  const goldenPath = join(dir, "tests/fixtures/run-record.golden.jsonl");
  const lines = readFileSync(goldenPath, "utf8").trim().split("\n").map((l) => {
    const o = JSON.parse(l);
    if (o.kind === "session") o.orphanField = "x";
    return JSON.stringify(o);
  });
  writeFileSync(goldenPath, lines.join("\n") + "\n");
  const r = checkResult(dir, ["13"]);
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /orphanField/);
});

test("check 13 rule 2 fails when no surface instruction names --knobs for the knobs field, and passes once one does", () => {
  // Failing half: a surface whose every --knobs became a longer flag that merely starts with it
  // must not be waved through.
  const failDir = makeRunRecordFixture();
  const path = join(failDir, "playbooks/demoing-things.md");
  writeFileSync(path, readFileSync(path, "utf8").replaceAll("--knobs ", "--knobs-extra "));
  rebaseline(failDir);
  const rFail = checkResult(failDir, ["13"]);
  assert.notStrictEqual(rFail.status, 0);
  assert.match(rFail.stdout + rFail.stderr, /knobs/);

  // Passing half: the unmodified fixture surface names --knobs.
  const passDir = makeRunRecordFixture();
  const rPass = checkResult(passDir, ["13"]);
  assert.strictEqual(rPass.status, 0, rPass.stdout + rPass.stderr);
});

test("check 13 rule 2 fails on a run-record.mjs new instruction that carries no --knobs, though the flag is named elsewhere", () => {
  const mint = (flags) => `Mint: \`node "\${CLAUDE_PLUGIN_ROOT}/scripts/run-record.mjs" new --plugin-version <v>\n${flags}\`.\n`;
  const outcome = (flags) => {
    const dir = makeRunRecordFixture();
    const path = join(dir, "playbooks/demoing-things.md");
    writeFileSync(path, readFileSync(path, "utf8") + mint(flags));
    rebaseline(dir);
    return checkResult(dir, ["13"]);
  };
  failsWith(outcome("--plugin-sha <sha>"), /demoing-things\.md: a run-record\.mjs new instruction names no --knobs/);
  const carried = outcome("--knobs '<the knobs: line>'");
  assert.strictEqual(carried.status, 0, carried.stdout + carried.stderr);
});

test("check 13 catches a minimum that is not a number", () => {
  const dir = makeRunRecordFixture();
  const schemaPath = join(dir, "tests/fixtures/run-record.schema.json");
  const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
  const sub = schema.oneOf.find((s) => s.properties?.kind?.const === "verdict");
  sub.properties.round.minimum = "1";
  writeFileSync(schemaPath, JSON.stringify(schema, null, 2) + "\n");
  const goldenPath = join(dir, "tests/fixtures/run-record.golden.jsonl");
  const lines = readFileSync(goldenPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  for (const obj of lines) if (obj.kind === "verdict") obj.round = 0;
  writeFileSync(goldenPath, lines.map((o) => JSON.stringify(o)).join("\n") + "\n");
  const r = checkResult(dir, ["13"]);
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /must be >= 1/);
});

test("check 13 rejects a golden line naming an unknown culprit slug", () => {
  const dir = makeRunRecordFixture();
  const goldenPath = join(dir, "tests/fixtures/run-record.golden.jsonl");
  const lines = readFileSync(goldenPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const carrier = lines.find((o) => "culprit" in o);
  assert.ok(carrier, "the golden fixture must carry a culprit field for this test to mean anything");
  carrier.culprit = "not-a-real-slug";
  writeFileSync(goldenPath, lines.map((o) => JSON.stringify(o)).join("\n") + "\n");
  const r = checkResult(dir, ["13"]);
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /is neither a culprits\.json slug nor a novel: slug/);
});

// --- check 14: the culprit vocabulary is well-formed ---

const culprits = (dir, entries) => writeInto(dir, "references/culprits.json", JSON.stringify(entries));

test("check 14 fails on an unsorted culprits.json", () => {
  const dir = makePluginFixture();
  culprits(dir, [
    { slug: "zebra-pattern", kind: "friction", phase: ["execution"], desc: "z", since: "0.13.0" },
    { slug: "alpha-pattern", kind: "friction", phase: ["execution"], desc: "a", since: "0.13.0" },
  ]);
  failsWith(checkResult(dir, ["14"]), /must be sorted by slug/);
});

test("check 14 fails on a kind outside the enum and a phase outside the stage enum", () => {
  const dir = makePluginFixture();
  culprits(dir, [
    { slug: "alpha-pattern", kind: "not-a-kind", phase: ["not-a-stage"], desc: "a", since: "0.13.0" },
  ]);
  failsWith(
    checkResult(dir, ["14"]),
    /kind "not-a-kind" is not one of/,
    /phase "not-a-stage" is not in commands\/cycle\.md's stage enum/
  );
});

test("check 14 fails on a duplicate slug", () => {
  const dir = makePluginFixture();
  culprits(dir, [
    { slug: "alpha-pattern", kind: "friction", phase: ["execution"], desc: "a", since: "0.13.0" },
    { slug: "alpha-pattern", kind: "win", phase: ["execution"], desc: "b", since: "0.13.0" },
  ]);
  failsWith(checkResult(dir, ["14"]), /duplicate slug\(s\) alpha-pattern/);
});

test("check 14 fails when culprits.json is missing entirely", () => {
  const dir = makePluginFixture();
  rmSync(join(dir, "references/culprits.json"), { force: true });
  failsWith(checkResult(dir, ["14"]), /references\/culprits\.json: missing/);
});

test("check 14 fails when culprits.json's whole content is the JSON literal null, not silently passing", () => {
  const dir = makePluginFixture();
  // `null` is valid JSON and the parse-failure sentinel used to be `null` itself, so a file
  // containing exactly this bypassed both the array guard and the per-entry loop.
  writeInto(dir, "references/culprits.json", "null");
  failsWith(checkResult(dir, ["14"]), /references\/culprits\.json: must be an array/);
});

test("check 14 fails on a null entry instead of crashing on the \"slug\" in e check", () => {
  const dir = makePluginFixture();
  writeInto(dir, "references/culprits.json", JSON.stringify([null]));
  failsWith(checkResult(dir, ["14"]), /VALIDATION FAILED/, /references\/culprits\.json\[0\]/);
});

test("check 14 fails on a bare-string entry instead of crashing on the \"slug\" in e check", () => {
  const dir = makePluginFixture();
  writeInto(dir, "references/culprits.json", JSON.stringify(["x"]));
  failsWith(checkResult(dir, ["14"]), /VALIDATION FAILED/, /references\/culprits\.json\[0\]/);
});

test("check 14 passes on the repo's own shipped vocabulary", () => {
  const r = spawnSync(process.execPath, [join(REPO_ROOT, "scripts/validate.mjs")],
    { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
});

// --- check 9: the line budgets are a committed baseline, not hardcoded constants ---

const BUDGET_PATH = "tests/fixtures/surface-budget.json";
const budget = (dir, over = {}) =>
  writeInto(dir, BUDGET_PATH, JSON.stringify({ surfaceTotal: 3620, commandMax: 104, playbookMax: 154, ...over }, null, 2) + "\n");

test("budget baseline: a missing baseline file fails", () => {
  const dir = makePluginFixture();
  rmSync(join(dir, BUDGET_PATH), { force: true });
  const { stderr } = checkResult(dir, ["9"]);
  assert.match(stderr, /surface-budget\.json/);
  assert.match(stderr, /baseline/);
});

test("budget baseline: surface growth past the baseline fails and names the overage", () => {
  const dir = makePluginFixture();
  budget(dir, { surfaceTotal: 1 });
  const { stderr } = checkResult(dir, ["9"]);
  assert.match(stderr, /runtime surface \d+ lines > baseline 1/);
  assert.match(stderr, /review the growth: trim it, or set the ceiling to \d+ \(5% headroom\) and record "budget: surface-budget\.json surfaceTotal \d+" in docs\/decisions\/README\.md/);
});

test("budget baseline: a surface smaller than the baseline passes and the baseline is not rewritten", () => {
  const dir = makePluginFixture();
  budget(dir, { surfaceTotal: 9999 });
  recordBudgets(dir);
  assert.equal(checkResult(dir, ["9"]).status, 0);
  assert.match(readFileSync(join(dir, BUDGET_PATH), "utf8"), /"surfaceTotal": 9999/);
});

test("budget baseline: a command over commandMax fails against the baseline's value", () => {
  const dir = makePluginFixture();
  budget(dir, { commandMax: 2 });
  const { stderr } = checkResult(dir, ["9"]);
  assert.match(stderr, /commands\/cycle\.md: \d+ lines > 2/);
});

test("budget baseline: a playbook over playbookMax fails against the baseline's value", () => {
  const dir = makePluginFixture();
  budget(dir, { playbookMax: 1 });
  const { stderr } = checkResult(dir, ["9"]);
  assert.match(stderr, /playbooks\/demoing-things\.md: \d+ lines > 1/);
});

test("budget baseline: a non-integer baseline value fails rather than coercing", () => {
  const dir = makePluginFixture();
  writeInto(dir, BUDGET_PATH, JSON.stringify({ surfaceTotal: "3620", commandMax: 104, playbookMax: 154 }) + "\n");
  assert.match(checkResult(dir, ["9"]).stderr, /surfaceTotal.*integer/);
});

// A baseline file legally parses to `null`, so a `budgets === null` sentinel cannot tell a
// thrown parse from a file that simply says `null` — the same defect checks 14 and 18 already
// carry the `parsed` sentinel to close.
test("budget baseline: a baseline whose whole content is the JSON literal null fails rather than disabling the check", () => {
  const dir = makePluginFixture();
  writeInto(dir, BUDGET_PATH, "null\n");
  const { status, stderr } = checkResult(dir, ["9"]);
  assert.equal(status, 1, `expected failure, got:\n${stderr}`);
  assert.match(stderr, /surface-budget\.json: must be a JSON object/);
});

test("budget baseline: a baseline that is not an object fails naming the shape, not a missing key", () => {
  const dir = makePluginFixture();
  writeInto(dir, BUDGET_PATH, "[]\n");
  const { status, stderr } = checkResult(dir, ["9"]);
  assert.equal(status, 1, `expected failure, got:\n${stderr}`);
  assert.match(stderr, /surface-budget\.json: must be a JSON object/);
  assert.doesNotMatch(stderr, /TypeError/);
});

// --- check 34: a tracked repo-local skill (.claude/skills/<id>/, re-included by .gitignore) ---

const REPO_GITIGNORE = ".claude/*\n!.claude/skills/\n.claude/skills/*\n!.claude/skills/release/\n";
const repoSkillMd = ({ name = "release", extra = "", body = "# release\n\nRun `node scripts/validate.mjs`.\n" } = {}) =>
  `---\nname: ${name}\ndescription: "Release things."\n${extra}---\n\n${body}`;
const withRepoSkill = ({ skill = repoSkillMd(), files = {}, gitignore = REPO_GITIGNORE, max = 20 } = {}) => {
  const dir = makePluginFixture();
  writeInto(dir, ".gitignore", gitignore);
  writeInto(dir, ".claude/skills/release/SKILL.md", skill);
  for (const [path, text] of Object.entries(files)) writeInto(dir, path, text);
  budget(dir, max === null ? {} : { repoSkillMax: max });
  recordBudgets(dir);
  return dir;
};

test("repo skill check: a tracked skill within its ceiling that names real paths passes", () => {
  ok(checkResult(withRepoSkill({ files: { "scripts/validate.mjs": "" } }), ["34"]));
});

test("repo skill check: a skill directory that .gitignore does not re-include is a local skill and is never read", () => {
  const dir = withRepoSkill({ files: { "scripts/validate.mjs": "", ".claude/skills/mine/SKILL.md": "no frontmatter\n", ".claude/skills/mine/notes.md": "x\n" } });
  ok(checkResult(dir, ["34"]));
});

test("repo skill check: a file beside SKILL.md fails", () => {
  failsWith(checkResult(withRepoSkill({ files: { ".claude/skills/release/notes.md": "x\n" } }), ["34"]), /\.claude\/skills\/release\/notes\.md: a repo-local skill directory holds only SKILL\.md/);
});

test("repo skill check: a third frontmatter key fails", () => {
  failsWith(checkResult(withRepoSkill({ skill: repoSkillMd({ extra: "model: opus\n" }) }), ["34"]), /\.claude\/skills\/release\/SKILL\.md: frontmatter carries exactly name and description, got description, model, name/);
});

test("repo skill check: a name that differs from the directory id fails", () => {
  failsWith(checkResult(withRepoSkill({ skill: repoSkillMd({ name: "shipping" }) }), ["34"]), /frontmatter name "shipping" must equal the directory id "release"/);
});

test("repo skill check: a re-included id with no directory, or no SKILL.md, fails", () => {
  const gitignore = REPO_GITIGNORE + "!.claude/skills/ghost/\n!.claude/skills/empty/\n";
  const dir = withRepoSkill({ gitignore, files: { ".claude/skills/empty/README.md": "x\n" } });
  failsWith(checkResult(dir, ["34"]), /\.claude\/skills\/ghost: \.gitignore re-includes it but the directory does not exist/, /\.claude\/skills\/empty\/: holds no SKILL\.md/);
});

test("repo skill check: a skill over repoSkillMax fails and names the baseline", () => {
  failsWith(checkResult(withRepoSkill({ max: 3 }), ["34"]), /\.claude\/skills\/release\/SKILL\.md: 8 lines > 3 \(baseline tests\/fixtures\/surface-budget\.json\)/);
});

test("repo skill check: a tracked skill with no repoSkillMax in the baseline fails", () => {
  failsWith(checkResult(withRepoSkill({ max: null }), ["34"]), /surface-budget\.json: repoSkillMax must be an integer, got undefined/);
});

test("repo skill check: a named script, reference or playbook that does not exist fails", () => {
  const body = "# release\n\nRun `node scripts/gone.mjs`, read references/gone.md and playbooks/gone.md.\n";
  failsWith(
    checkResult(withRepoSkill({ skill: repoSkillMd({ body }) }), ["34"]),
    /SKILL\.md: names scripts\/gone\.mjs, which does not exist/,
    /SKILL\.md: names references\/gone\.md, which does not exist/,
    /SKILL\.md: names playbooks\/gone\.md, which does not exist/,
  );
});

test("repo skill check: a named src module that does not exist fails, at any depth", () => {
  const body = "# release\n\nRead src/core/gone.mjs and src/core/pure/gone.mjs.\n";
  failsWith(
    checkResult(withRepoSkill({ skill: repoSkillMd({ body }) }), ["34"]),
    /SKILL\.md: names src\/core\/gone\.mjs, which does not exist/,
    /SKILL\.md: names src\/core\/pure\/gone\.mjs, which does not exist/,
  );
});

// --- check 15: each stage's transitive context cost against a committed baseline ---

const CONTEXT_PATH = "tests/fixtures/context-budget.json";
const PLAYBOOK = "playbooks/demoing-things.md";
// Sets the named context-budget entries and records them, leaving every other entry as it is.
const budgetContext = (dir, entries) => {
  const context = JSON.parse(readFileSync(join(dir, CONTEXT_PATH), "utf8"));
  writeInto(dir, CONTEXT_PATH, JSON.stringify({ ...context, ...entries }, null, 2) + "\n");
  recordBudgets(dir);
};
const fileBytes = (dir, rel) => Buffer.byteLength(readFileSync(join(dir, rel), "utf8"));

test("context budget: a playbook missing from the baseline fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, CONTEXT_PATH, JSON.stringify({}, null, 2) + "\n");
  const { stderr } = checkResult(dir, ["15"]);
  assert.match(stderr, /playbooks\/demoing-things\.md.*no entry in/);
});

test("context budget: a baseline whose whole content is the JSON literal null fails rather than disabling the check", () => {
  const dir = makePluginFixture();
  writeInto(dir, CONTEXT_PATH, "null\n");
  const { status, stderr } = checkResult(dir, ["15"]);
  assert.equal(status, 1, `expected failure, got:\n${stderr}`);
  assert.match(stderr, /context-budget\.json: must be a JSON object/);
});

// The `in` operator throws on a primitive right-hand side, so an unguarded truthy non-object
// baseline crashed the validator before checks 17 and 18 could run at all.
test("context budget: a baseline that is not an object fails with a message rather than crashing", () => {
  const dir = makePluginFixture();
  writeInto(dir, CONTEXT_PATH, "5\n");
  const { status, stderr } = checkResult(dir, ["15"]);
  assert.equal(status, 1, `expected failure, got:\n${stderr}`);
  assert.match(stderr, /context-budget\.json: must be a JSON object/);
  assert.doesNotMatch(stderr, /TypeError|Cannot use 'in' operator/);
});

test("context budget: growth past a playbook's baseline fails and names both numbers", () => {
  const dir = makePluginFixture();
  writeInto(dir, CONTEXT_PATH, JSON.stringify({ "playbooks/demoing-things.md": 1 }, null, 2) + "\n");
  const { stderr } = checkResult(dir, ["15"]);
  assert.match(stderr, /playbooks\/demoing-things\.md: \d+ bytes > baseline 1/);
  assert.match(stderr, new RegExp(`set the ceiling to ${withHeadroom(fileBytes(dir, PLAYBOOK))} \\(5% headroom\\)`));
});

test("context budget: a command missing from the baseline fails — commands are entry points too — and names the figure to add", () => {
  const dir = makePluginFixture();
  writeInto(dir, CONTEXT_PATH, JSON.stringify({ [PLAYBOOK]: fileBytes(dir, PLAYBOOK) }, null, 2) + "\n");
  const { bytes } = closure("commands/cycle.md", { follow: "refs", root: dir });
  const { status, stderr } = checkResult(dir, ["15"]);
  assert.equal(status, 1);
  assert.match(
    stderr,
    new RegExp(
      `commands/cycle\\.md: no entry in tests/fixtures/context-budget\\.json — an entry point must declare its context budget; ` +
        `add "commands/cycle\\.md": ${withHeadroom(bytes)}`
    )
  );
});

test("context budget: growth past a command's baseline fails and names both numbers", () => {
  const dir = makePluginFixture();
  budgetContext(dir, { "commands/cycle.md": 1 });
  const { status, stderr } = checkResult(dir, ["15"]);
  assert.equal(status, 1);
  assert.match(
    stderr,
    /commands\/cycle\.md: \d+ bytes > baseline 1 \(tests\/fixtures\/context-budget\.json, entry point plus its cited references\) — review the growth: trim it, or set the ceiling to \d+ \(5% headroom\) and record "budget: context-budget\.json commands\/cycle\.md \d+"/
  );
});

test("context budget: a baseline entry for an entry point that no longer exists fails, naming the retire line", () => {
  const dir = makePluginFixture();
  budgetContext(dir, { "playbooks/gone-away.md": 10 });
  assert.match(
    checkResult(dir, ["15"]).stderr,
    /context-budget\.json: entry "playbooks\/gone-away\.md" names no such entry point or reference — remove it with a "budget: context-budget\.json playbooks\/gone-away\.md retired" line, or restore the file/
  );
});

test("context budget: validate reports each entry point's all-hops figure beside its gated refs-only bytes", () => {
  const dir = makePluginFixture();
  writeInto(dir, "playbooks/showing-things.md", "# Showing things\n\nA second fixture playbook.\n");
  playbook(dir, "Read `${CLAUDE_PLUGIN_ROOT}/playbooks/showing-things.md` next.\n");
  budgetEntryPoints(dir, "playbooks/showing-things.md");
  const res = checkResult(dir, ["15"]);
  ok(res);
  assert.match(res.stdout, /context \(check 15 gates each entry point's refs-only bytes and, where surface-budget\.json holds a ceiling, its all-hops bytes\):/);
  assert.match(res.stdout, /playbooks\/demoing-things\.md {2}refs-only (\d+)\/\1 B {2}all-hops 2 files, \d+ words/);
});

test("context budget: one byte less than the transitive total fails, proving the closure is followed", () => {
  const dir = makePluginFixture();
  writeInto(dir, "references/alpha.md", "# Alpha\n\nA reference the playbook loads.\n");
  writeInto(
    dir,
    "playbooks/demoing-things.md",
    FIXTURE_PLAYBOOK_HEAD + "\nLoad ${CLAUDE_PLUGIN_ROOT}/references/alpha.md.\n"
  );
  const playbookBytes = Buffer.byteLength(readFileSync(join(dir, "playbooks/demoing-things.md"), "utf8"));
  writeInto(dir, CONTEXT_PATH, JSON.stringify({ "playbooks/demoing-things.md": playbookBytes }, null, 2) + "\n");
  assert.match(checkResult(dir, ["15"]).stderr, /playbooks\/demoing-things\.md: \d+ bytes > baseline/);
});

test("context budget: a missing baseline file fails", () => {
  const dir = makePluginFixture();
  rmSync(join(dir, CONTEXT_PATH), { force: true });
  assert.match(checkResult(dir, ["15"]).stderr, /context-budget\.json: missing/);
});

// A reference read by `count` fixture playbooks, alternating a prefixed read and a section read,
// each playbook with an entry-point budget at its measured figure. Returns the reference's own bytes.
const HUB = "references/hub.md";
const hubReadBy = (dir, count) => {
  writeInto(dir, HUB, "# Hub\n\n## One\n\nA reference many playbooks read.\n");
  writeInto(dir, "scripts/read-section.mjs", "// fixture script\n");
  const readers = Array.from({ length: count }, (_, i) => `playbooks/reading-${i + 1}.md`);
  readers.forEach((p, i) =>
    writeInto(
      dir,
      p,
      "# Reading\n\n" +
        (i % 2
          ? `Run \`node "\${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" ${HUB} one\` first.\n`
          : `Read \`\${CLAUDE_PLUGIN_ROOT}/${HUB}\` first.\n`)
    )
  );
  budgetEntryPoints(dir, ...readers);
  return Buffer.byteLength(readFileSync(join(dir, HUB), "utf8"));
};
const budgetHub = (dir, limit) => {
  const context = JSON.parse(readFileSync(join(dir, CONTEXT_PATH), "utf8"));
  writeInto(dir, CONTEXT_PATH, JSON.stringify({ ...context, [HUB]: limit }, null, 2) + "\n");
  recordBudgets(dir);
};

test("context budget: a reference read by 8 files with no entry fails, naming its reader count and the threshold", () => {
  const dir = makePluginFixture();
  hubReadBy(dir, 8);
  failsWith(
    checkResult(dir, ["15"]),
    /references\/hub\.md: read by 8 files \(threshold 8\) and has no entry in tests\/fixtures\/context-budget\.json — a high-fan-in reference declares its own byte budget; add "references\/hub\.md": \d+/
  );
});

test("context budget: a reference with 7 readers needs no entry, and an entry it carries keeps gating", () => {
  const dir = makePluginFixture();
  const bytes = hubReadBy(dir, 7);
  ok(checkResult(dir, ["15"]));
  budgetHub(dir, bytes - 1);
  failsWith(checkResult(dir, ["15"]), new RegExp(`references/hub\\.md: ${bytes} bytes > baseline ${bytes - 1}`));
  budgetHub(dir, bytes);
  ok(checkResult(dir, ["15"]));
});

// An entry is removed only with its file: a reference that dropped below the fan-in threshold must
// not shed the entry that gates its growth. `history` is the decisions log's lines for the hub,
// newest first, written above the lines recordBudgets keeps for the rest of the tree.
const shedHubEntry = (dir, history) => {
  const context = JSON.parse(readFileSync(join(dir, CONTEXT_PATH), "utf8"));
  delete context[HUB];
  writeInto(dir, CONTEXT_PATH, JSON.stringify(context, null, 2) + "\n");
  recordBudgets(dir);
  const log = join(dir, DECISIONS_DOC);
  writeFileSync(log, readFileSync(log, "utf8").replace("```text\n", "```text\n" + history.join("\n") + "\n"));
};

test("context budget: a reference whose entry was retired while the file still exists fails, naming the entry to restore", () => {
  const dir = makePluginFixture();
  const bytes = hubReadBy(dir, 7);
  budgetHub(dir, bytes);
  ok(checkResult(dir, ["15"]));
  shedHubEntry(dir, [`budget: context-budget.json ${HUB} retired`, `budget: context-budget.json ${HUB} ${bytes}`]);
  failsWith(
    checkResult(dir, ["15"]),
    new RegExp(
      `references/hub\\.md: its context-budget entry was retired while the file still exists — ` +
        `restore the entry at ${withHeadroom(bytes)}; an entry is removed only with its file`
    )
  );
});

test("context budget: a reference with recorded budget lines but no entry fails the same way", () => {
  const dir = makePluginFixture();
  const bytes = hubReadBy(dir, 7);
  shedHubEntry(dir, [`budget: context-budget.json ${HUB} ${bytes}`]);
  failsWith(
    checkResult(dir, ["15"]),
    new RegExp(`references/hub\\.md: its context-budget entry was retired while the file still exists — restore the entry at ${withHeadroom(bytes)}`)
  );
});

// --- check 4, revisited: citations outside references/ resolve too ---
// "Every ${CLAUDE_PLUGIN_ROOT} citation resolves" is check 4's job already, for every surface
// file and every path shape; a second walk over the same files with the same regex would only
// have reported each broken citation twice. The case check 4 had no test for is a citation
// that names something other than a reference, so that is what this adds.

// --- check 17: the command count is a regression guard ---

test("command ceiling: an eleventh command fails", () => {
  const dir = makePluginFixture();
  for (const name of ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"])
    writeInto(dir, `commands/${name}.md`, `---\ndescription: "Fixture command."\n---\n\n# /devcycle:${name}\n`);
  const { stderr } = checkResult(dir, ["17"]);
  assert.match(stderr, /11 commands > 10/);
  assert.match(stderr, /surface decision/);
});

// --- check 18: the model-tier table is well-formed ---

const TIERS_PATH = "references/model-tiers.json";
const tiers = (dir, value) => writeInto(dir, TIERS_PATH, JSON.stringify(value, null, 2) + "\n");

test("model tiers: a missing table fails", () => {
  const dir = makePluginFixture();
  rmSync(join(dir, TIERS_PATH));
  assert.match(checkResult(dir, ["18"]).stderr, /model-tiers\.json: missing/);
});

test("model tiers: a table that is JSON null fails instead of passing silently", () => {
  const dir = makePluginFixture();
  tiers(dir, null);
  assert.match(checkResult(dir, ["18"]).stderr, /model-tiers\.json: must be an array/);
});

test("model tiers: non-ascending ranks fail", () => {
  const dir = makePluginFixture();
  tiers(dir, [
    { family: "sonnet", rank: 2, match: "sonnet" },
    { family: "haiku", rank: 1, match: "haiku" },
  ]);
  assert.match(checkResult(dir, ["18"]).stderr, /ranks must ascend/);
});

test("model tiers: duplicate ranks fail", () => {
  const dir = makePluginFixture();
  tiers(dir, [
    { family: "haiku", rank: 1, match: "haiku" },
    { family: "sonnet", rank: 1, match: "sonnet" },
  ]);
  assert.match(checkResult(dir, ["18"]).stderr, /ranks must ascend/);
});

test("model tiers: a match that is not a valid regular expression fails", () => {
  const dir = makePluginFixture();
  tiers(dir, [{ family: "haiku", rank: 1, match: "haiku(" }]);
  assert.match(checkResult(dir, ["18"]).stderr, /match .* is not a valid regular expression/);
});

test("model tiers: a duplicate family fails", () => {
  const dir = makePluginFixture();
  tiers(dir, [
    { family: "haiku", rank: 1, match: "haiku" },
    { family: "haiku", rank: 2, match: "haiku-2" },
  ]);
  assert.match(checkResult(dir, ["18"]).stderr, /duplicate family/);
});

test("model tiers: a table that is not valid JSON fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, TIERS_PATH, "[{ family: haiku }]\n");
  assert.match(checkResult(dir, ["18"]).stderr, /model-tiers\.json: not valid JSON/);
});

test("model tiers: an entry with no family fails", () => {
  const dir = makePluginFixture();
  tiers(dir, [{ rank: 1, match: "haiku" }]);
  assert.match(checkResult(dir, ["18"]).stderr, /model-tiers\.json\[0\]: family must be a non-empty string, got undefined/);
});

test("model tiers: a non-integer rank fails rather than coercing", () => {
  const dir = makePluginFixture();
  tiers(dir, [{ family: "haiku", rank: "1", match: "haiku" }]);
  assert.match(checkResult(dir, ["18"]).stderr, /model-tiers\.json\[0\]: rank must be an integer, got "1"/);
});

test("model tiers: an empty match fails", () => {
  const dir = makePluginFixture();
  tiers(dir, [{ family: "haiku", rank: 1, match: "" }]);
  assert.match(checkResult(dir, ["18"]).stderr, /model-tiers\.json\[0\]: match must be a non-empty string, got ""/);
});

test("model tiers: an empty table fails rather than ranking nothing", () => {
  const dir = makePluginFixture();
  tiers(dir, []);
  const { stderr } = checkResult(dir, ["18"]);
  assert.match(stderr, /model-tiers\.json: 0 entries, at least 1 required/);
  assert.match(stderr, /session tier/);
});

test("model tiers: a well-formed table passes", () => {
  const dir = makePluginFixture();
  tiers(dir, [
    { family: "haiku", rank: 1, match: "haiku" },
    { family: "sonnet", rank: 2, match: "sonnet" },
  ]);
  assert.equal(checkResult(dir, ["18"]).status, 0, checkResult(dir, ["18"]).stderr);
});

// --- check 19: every CHANGELOG version heading carries its release date ---

test("changelog dates: a version heading with no date fails", () => {
  // A heading with no date drops that release out of doctor's recency band, and nothing in the
  // report says so.
  const dir = makePluginFixture();
  writeInto(dir, "CHANGELOG.md", "# Changelog\n\n## 1.0.0\n\n- feat(x): a thing\n");
  const res = checkResult(dir, ["19"]);
  assert.notEqual(res.status, 0);
  assert.match(res.stdout + res.stderr, /CHANGELOG\.md.*1\.0\.0.*date/s);
});

test("changelog dates: a heading date that is not a real calendar date fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, "CHANGELOG.md", "# Changelog\n\n## 1.0.0 — 2026-02-30\n\n- feat(x): a thing\n");
  assert.notEqual(checkResult(dir, ["19"]).status, 0);
});

// --- recordStoreTrackingErrors: the learn loop's compiled memory must stay tracked ---

test("recordStoreTrackingErrors flags a re-ignored learn store, passes when tracked", () => {
  const root = makeTempDir("track-");
  gitInit(root);
  mkdirSync(join(root, "docs/devcycle/promotions"), { recursive: true });
  writeFileSync(join(root, "docs/devcycle/lessons.md"), "# Lessons\n");
  writeFileSync(join(root, ".gitignore"), "docs/devcycle/lessons.md\ndocs/devcycle/promotions/\n");
  assert.ok(recordStoreTrackingErrors(root).length >= 1);
  writeFileSync(join(root, ".gitignore"), "node_modules/\n");
  assert.deepEqual(recordStoreTrackingErrors(root), []);
});

test("recordStoreTrackingErrors still fires when the store is tracked AND re-ignored", () => {
  // `git check-ignore` reports "not ignored" for any path already in the index, so once the
  // learn store is committed/staged the guard is dead unless it consults the ignore rules
  // regardless of index state (--no-index). Reproduce the tracked-and-re-ignored state and
  // assert the guard still fires.
  const root = makeTempDir("track-indexed-");
  gitInit(root);
  mkdirSync(join(root, "docs/devcycle/promotions"), { recursive: true });
  writeFileSync(join(root, "docs/devcycle/lessons.md"), "# Lessons\n");
  writeFileSync(join(root, "docs/devcycle/promotions/p.md"), "# A promotion\n");
  execFileSync("git", ["add", "docs/devcycle/lessons.md", "docs/devcycle/promotions/"], { cwd: root });
  writeFileSync(join(root, ".gitignore"), "docs/devcycle/lessons.md\ndocs/devcycle/promotions/\n");
  assert.ok(recordStoreTrackingErrors(root).length >= 1);
});

const ALLOWLIST = "docs/*\n!docs/devcycle/\ndocs/devcycle/*\n!docs/devcycle/promotions/\n" +
  "!docs/devcycle/maintenance-findings/\n!docs/devcycle/lessons.md\n";

test("recordStoreTrackingErrors flags a re-ignored maintenance-findings store", () => {
  const root = makeTempDir("track-maint-");
  gitInit(root);
  writeFileSync(join(root, ".gitignore"), "docs/devcycle/maintenance-findings/\n");
  assert.ok(recordStoreTrackingErrors(root).some((e) => e.includes("docs/devcycle/maintenance-findings/")));
});

test("recordStoreTrackingErrors accepts the allowlist shape even when the stores are empty", () => {
  // Under `docs/devcycle/*` a bare directory path reads as ignored once nothing sits in it, so the
  // guard must probe a file path inside each store, which the re-include keeps visible.
  const root = makeTempDir("track-allow-");
  gitInit(root);
  writeFileSync(join(root, ".gitignore"), ALLOWLIST);
  assert.deepEqual(recordStoreTrackingErrors(root), []);
});

test("this repo's .gitignore tracks the three docs/devcycle/ stores and nothing else there", () => {
  const repo = fileURLToPath(new URL("../..", import.meta.url));
  const ignored = (p) => spawnSync("git", ["check-ignore", "-q", "--no-index", p], { cwd: repo }).status === 0;
  for (const p of ["docs/devcycle/lessons.md", "docs/devcycle/promotions/x.md", "docs/devcycle/maintenance-findings/x.md"])
    assert.equal(ignored(p), false, `${p} must stay tracked`);
  for (const p of ["docs/devcycle/reports/r.md", "docs/devcycle/routing-advisories.md", "docs/devcycle/new-surface.md"])
    assert.equal(ignored(p), true, `${p} must stay local`);
});

// --- check 25: a docs/ file this repo tracks must stay visible to its own ignore rules ---

// Ignore rules in the shape references/config.md § Doc tracking asks for when an artifact's row
// reads `local` in every column: the directory is re-included so it is visible, its contents are
// re-ignored so no run's record is ever committed.
const LOCAL_AUDITS_IGNORE = "docs/*\n!docs/*.md\n!docs/audits/\ndocs/audits/*\n";

// A throwaway repo carrying `tracked` under the given .gitignore body. The files are staged
// before the ignore rules are written, the way a tracked file predates the pattern that hides it.
const trackedDocsRepo = (body, tracked = ["docs/audits/report.md"]) => {
  const root = makeTempDir("docs-tracking-");
  gitInit(root);
  for (const p of tracked) {
    mkdirSync(join(root, dirname(p)), { recursive: true });
    writeFileSync(join(root, p), "# Report\n");
    execFileSync("git", ["add", p], { cwd: root });
  }
  writeFileSync(join(root, ".gitignore"), body);
  return root;
};

test("docsSubdirTrackingErrors flags a tracked docs file the ignore rules hide, and passes once it is allowlisted", () => {
  const errs = docsSubdirTrackingErrors(trackedDocsRepo(LOCAL_AUDITS_IGNORE));
  assert.equal(errs.length, 1, `expected one error, got ${JSON.stringify(errs)}`);
  assert.match(errs[0], /docs\/audits\/report\.md/);
  assert.match(errs[0], /config\.md/);

  const allowlisted = trackedDocsRepo(LOCAL_AUDITS_IGNORE + "!docs/audits/report.md\n");
  assert.deepEqual(docsSubdirTrackingErrors(allowlisted), []);
});

// The local-at-every-depth surface itself is not a defect: with nothing tracked inside it, a
// re-included-then-re-ignored directory is exactly what that table's `local` cells call for.
test("docsSubdirTrackingErrors leaves a deliberately local docs surface alone", () => {
  assert.deepEqual(docsSubdirTrackingErrors(trackedDocsRepo(LOCAL_AUDITS_IGNORE, [])), []);
});

// Asking git which tracked paths it would ignore covers every way to hide one, including the
// three a literal `docs/<sub>/*` match misses — and an excluded directory is the worse trap,
// since no `!` line can re-open anything inside it.
test("docsSubdirTrackingErrors catches every ignore shape that hides a tracked docs file", () => {
  for (const shape of ["docs/audits/", "docs/audits", "docs/audits/**"]) {
    const errs = docsSubdirTrackingErrors(trackedDocsRepo(`docs/*\n!docs/*.md\n!docs/audits/\n${shape}\n`));
    assert.equal(errs.length, 1, `${shape}: expected one error, got ${JSON.stringify(errs)}`);
  }
});

test("docsSubdirTrackingErrors ignores a tree git cannot answer for", () => {
  assert.deepEqual(docsSubdirTrackingErrors(makeTempDir("no-repo-")), []);
});

test("docsSubdirTrackingErrors: every docs file this repo tracks stays un-ignored", () => {
  assert.deepEqual(docsSubdirTrackingErrors(REPO_ROOT), []);
});

// The other half of the same agreement, and the reason the check cannot demand a `*.md`
// allowlist: the audit-report row reads `local` in every column, so a report written here must
// stay ignored — only the disposition register docs/decisions/README.md cites is allowlisted.
test("this repo's .gitignore keeps a new audit report local, as the doc-tracking table requires", () => {
  const res = spawnSync("git", ["check-ignore", "--no-index", "-q", "docs/audits/2026-01-01-fixture.md"], {
    cwd: REPO_ROOT,
  });
  assert.equal(
    res.status,
    0,
    "a new docs/audits/ report must stay ignored — references/config.md § Doc tracking keeps audit reports local at every policy depth"
  );
});

test("check 25 is wired into validate: a tracked docs file the ignore rules hide fails the run", () => {
  const dir = makePluginFixture();
  gitInit(dir);
  writeInto(dir, "docs/audits/report.md", "# Report\n");
  execFileSync("git", ["add", "docs/audits/report.md"], { cwd: dir });
  // `!docs/devcycle/` keeps the learn-store guard quiet, so check 25 is the one thing broken here.
  writeInto(dir, ".gitignore", "docs/*\n!docs/*.md\n!docs/devcycle/\n!docs/audits/\ndocs/audits/*\n");
  failsWith(checkResult(dir, ["25"]), /docs\/audits\/report\.md/, /config\.md/);
});

// --- check 20: a read-only-mandate agent must disclaim commit and push ---
// An agent whose frontmatter grants Bash and whose body claims read-only access must name
// both "commit" and "push" among the git operations it disallows — Bash itself is not
// restricted by the harness, so the prose is the only thing standing between the mandate
// and a write that sticks.

const readOnlyAgent = (dir, name, body) =>
  writeInto(dir, `agents/${name}.md`, `---\nname: ${name}\ntools: Read, Grep, Glob, Bash\n---\n\n${body}`);

test("read-only mandate check: an agent naming commit but not push fails, naming file and word", () => {
  const dir = makePluginFixture();
  readOnlyAgent(dir, "example-reviewer", "Your access is read-only: never a route to committing.\n");
  failsWith(checkResult(dir, ["20"]), /agents\/example-reviewer\.md/, /push/);
});

test("read-only mandate check: naming the git guard stands in for naming commit and push", () => {
  const dir = makePluginFixture();
  readOnlyAgent(dir, "example-reviewer", "Your access is read-only; `hooks/block-destructive-git.mjs` refuses every git write.\n");
  ok(checkResult(dir, ["20"]));
});

test("read-only mandate check: an agent with no Bash tool is exempt regardless of its prose", () => {
  const dir = makePluginFixture();
  writeInto(
    dir,
    "agents/example-reviewer.md",
    "---\nname: example-reviewer\ntools: Read, Grep, Glob\n---\n\nYour access is read-only.\n"
  );
  ok(checkResult(dir, ["20"]));
});

test("read-only mandate check: an agent with Bash that never claims read-only access is exempt", () => {
  const dir = makePluginFixture();
  readOnlyAgent(dir, "example-implementer", "You may write files, run commands, and commit.\n");
  ok(checkResult(dir, ["20"]));
});

// --- check 21: a checkout's persist-credentials: false followed by a later `git push` in the
// same job must show re-authentication evidence in between (a checkout that drops the push
// credential and a push with no replacement credential fails at push time, or worse, someone
// "fixes" it by dropping persist-credentials: false instead) ---

const workflow = (dir, name, body) => writeInto(dir, `.github/workflows/${name}.yml`, body);

test("workflow re-auth check: persist-credentials: false then a bare git push with no re-auth evidence fails, naming file and job", () => {
  const dir = makePluginFixture();
  workflow(
    dir,
    "bad",
    "name: Bad workflow\n" +
      "on: push\n" +
      "jobs:\n" +
      "  bad-job:\n" +
      "    runs-on: ubuntu-24.04\n" +
      "    steps:\n" +
      "      - uses: actions/checkout@abc123\n" +
      "        with:\n" +
      "          persist-credentials: false\n" +
      "      - name: Push without re-auth\n" +
      "        run: |\n" +
      "          git push origin main\n"
  );
  failsWith(checkResult(dir, ["21"]), /\.github\/workflows\/bad\.yml/, /bad-job/);
});

test("workflow re-auth check: a bare git push with no persist-credentials: false anywhere in the job passes", () => {
  const dir = makePluginFixture();
  workflow(
    dir,
    "default-creds",
    "name: Default credentials workflow\n" +
      "on: push\n" +
      "jobs:\n" +
      "  default-creds-job:\n" +
      "    runs-on: ubuntu-24.04\n" +
      "    steps:\n" +
      "      - uses: actions/checkout@abc123\n" +
      "      - name: Push with the default checkout credential\n" +
      "        run: git push origin main\n"
  );
  ok(checkResult(dir, ["21"]));
});

// --- C2: check 4b, repo-relative engine dispatch in the surface ---

test("4b: a leading ./ does not evade the check", () => {
  const dir = makePluginFixture();
  playbook(dir, "Run `node ./scripts/doctor.mjs` first.\n");
  failsWith(checkResult(dir, ["4b"]), /node \.\/scripts\/doctor\.mjs/);
});

test("4b: a quoted repo-relative path does not evade the check", () => {
  const dir = makePluginFixture();
  playbook(dir, 'Run `node "scripts/doctor.mjs"` first.\n');
  failsWith(checkResult(dir, ["4b"]), /node "scripts\/doctor\.mjs"/);
});

test("4b: one file with two bare invocations is reported once per invocation, not per line", () => {
  const dir = makePluginFixture();
  playbook(dir, "Run `node scripts/doctor.mjs`.\n\nThen run `node scripts/doctor.mjs` again.\n");
  const res = checkResult(dir, ["4b"]);
  assert.equal(res.status, 1, res.stdout + res.stderr);
  const hits = res.stderr.split("\n").filter((l) => l.includes("node scripts/doctor.mjs"));
  assert.equal(hits.length, 1, `expected one de-duplicated report, got:\n${hits.join("\n")}`);
});

test("4b: a bare workflows/ dispatch is caught too — workflows/ ships engines just as scripts/ does", () => {
  const dir = makePluginFixture();
  playbook(dir, "Run `node workflows/demo-engine.js` on the branch.\n");
  failsWith(
    checkResult(dir, ["4b"]),
    /playbooks\/demoing-things\.md/,
    /node workflows\/demo-engine\.js/,
    /\$\{CLAUDE_PLUGIN_ROOT\}\/workflows\/demo-engine\.js/
  );
});

test("4b: a runner flag between node and the path does not evade the check", () => {
  const dir = makePluginFixture();
  playbook(dir, "Run `node --experimental-strip-types scripts/doctor.mjs` first.\n");
  failsWith(checkResult(dir, ["4b"]), /scripts\/doctor\.mjs/, /\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/doctor\.mjs/);
});

test("4b: a sentence-initial capitalised Node does not evade the check", () => {
  const dir = makePluginFixture();
  playbook(dir, "Node scripts/doctor.mjs is how the gate runs today.\n");
  failsWith(checkResult(dir, ["4b"]), /scripts\/doctor\.mjs/, /\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/doctor\.mjs/);
});

test("4b control: prose hard-breaking after the word node, ahead of a scripts/ path, stays clean", () => {
  const dir = makePluginFixture();
  playbook(dir, "- probe: the word node\\\nscripts/legacy-report.sh is unrelated tooling.\n");
  rebaseline(dir);
  ok(checkResult(dir, ["4b"]));
});

test("4b: a nested target keeps its subdirectory, so the suggested fix names a real file", () => {
  const dir = makePluginFixture();
  playbook(dir, "Run `node scripts/lib/doctor.mjs` first.\n");
  const res = checkResult(dir, ["4b"]);
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stderr, /\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/lib\/doctor\.mjs/);
});

test("4b: trailing sentence punctuation is stripped from the suggested target", () => {
  const dir = makePluginFixture();
  playbook(dir, "The gate runs via node scripts/doctor.mjs.\n");
  const res = checkResult(dir, ["4b"]);
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stderr, /\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/doctor\.mjs(?!\.)/);
  assert.ok(
    !res.stderr.includes("${CLAUDE_PLUGIN_ROOT}/scripts/doctor.mjs."),
    `suggested target kept the sentence period:\n${res.stderr}`
  );
});

// Round 2: three shapes of the banned class that a balanced-quote requirement let through,
// plus the hard-wrapped invocation a newline-free separator let through.
test("4b: an unterminated opening quote does not evade the check", () => {
  const dir = makePluginFixture();
  playbook(dir, 'Run `node "scripts/doctor.mjs` before starting.\n');
  failsWith(checkResult(dir, ["4b"]), /scripts\/doctor\.mjs/, /\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/doctor\.mjs/);
});

test("4b: an unterminated single quote does not evade the check", () => {
  const dir = makePluginFixture();
  playbook(dir, "Run `node 'scripts/doctor.mjs` before starting.\n");
  failsWith(checkResult(dir, ["4b"]), /scripts\/doctor\.mjs/, /\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/doctor\.mjs/);
});

test("4b: a quote closing after the arguments, out of the path's reach, does not evade the check", () => {
  const dir = makePluginFixture();
  playbook(dir, 'Run `node "scripts/doctor.mjs --lessons planning"` before starting.\n');
  failsWith(checkResult(dir, ["4b"]), /scripts\/doctor\.mjs/, /\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/doctor\.mjs/);
});

test("4b: an invocation hard-wrapped across a line does not evade the check", () => {
  const dir = makePluginFixture();
  playbook(dir, "The completeness gate runs as `node\nscripts/doctor.mjs` before the handoff.\n");
  failsWith(checkResult(dir, ["4b"]), /scripts\/doctor\.mjs/, /\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/doctor\.mjs/);
});

test("4b: a hard wrap whose next line is indented does not evade the check", () => {
  const dir = makePluginFixture();
  playbook(dir, "The completeness gate runs as `node\n  scripts/doctor.mjs --lessons planning`.\n");
  failsWith(checkResult(dir, ["4b"]), /scripts\/doctor\.mjs/, /\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/doctor\.mjs/);
});

test("4b control: a paragraph break is not a separator, so prose either side of it is not stapled into a hit", () => {
  const dir = makePluginFixture();
  playbook(dir, "The gate is dispatched with node\n\nscripts/doctor.mjs is the engine it names.\n");
  rebaseline(dir);
  ok(checkResult(dir, ["4b"]));
});

// --- check 4c: a section read names a shipped reference and a `##` section it has ---

const sectionRead = (dir, target, slug) => {
  writeInto(dir, "scripts/read-section.mjs", "// fixture script\n");
  playbook(dir, `Run \`node "\${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" ${target} ${slug}\` first.\n`);
};

test("4c: a section read of a reference that does not ship fails, reported once", () => {
  const dir = makePluginFixture();
  sectionRead(dir, "references/missing.md", "one");
  const res = checkResult(dir, ["4c"]);
  failsWith(
    res,
    /playbooks\/demoing-things\.md/,
    /section read of references\/missing\.md names no file in the plugin — fix the path or restore the reference/
  );
  assert.equal(res.stderr.split("\n").filter((l) => l.includes("references/missing.md")).length, 1, res.stderr);
});

// A section read wrapped onto the next line, as markdown reflow leaves it, is the same read.
const wrappedSectionRead = (dir, target, slug) => {
  writeInto(dir, "scripts/read-section.mjs", "// fixture script\n");
  playbook(dir, `Run \`node "\${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" ${target}\n${slug}\` first.\n`);
};

test("4c: a wrapped section read whose slug no heading has fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, "references/handoff.md", "# Handoff\n\n## The block shape\n\nFields.\n");
  wrappedSectionRead(dir, "references/handoff.md", "the-blokc-shape");
  failsWith(checkResult(dir, ["4c"]), /playbooks\/demoing-things\.md/, /names "the-blokc-shape", which no "## " heading/);
});

// --- check 4d: every read-section.mjs call in surface text is one check 4c can parse ---

const UNPARSED = /playbooks\/demoing-things\.md: `.*` is a read-section\.mjs call validate cannot parse — write it as node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/read-section\.mjs" references\/<file>\.md <lowercase-slug>/;

test("4d: a section read with an uppercase slug fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, "references/handoff.md", "# Handoff\n\n## The block shape\n\nFields.\n");
  sectionRead(dir, "references/handoff.md", "The-block-shape");
  failsWith(checkResult(dir, ["4d"]), UNPARSED);
});

test("4d: a slug with a tail the slug class stops short of fails rather than reading as the slug", () => {
  const dir = makePluginFixture();
  writeInto(dir, "references/handoff.md", "# Handoff\n\n## The block shape\n\nFields.\n");
  sectionRead(dir, "references/handoff.md", "the-block-shape.extra");
  failsWith(checkResult(dir, ["4d"]), UNPARSED);
});

test("4d: a section read with an argument past the slug fails rather than reading as the slug", () => {
  const dir = makePluginFixture();
  writeInto(dir, "references/handoff.md", "# Handoff\n\n## The block shape\n\nFields.\n");
  sectionRead(dir, "references/handoff.md", "the-block-shape extra");
  failsWith(checkResult(dir, ["4d"]), UNPARSED);
});

test("4d: a section read naming two slugs fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, "references/handoff.md", "# Handoff\n\n## The block shape\n\nFields.\n\n## Other\n\nMore.\n");
  sectionRead(dir, "references/handoff.md", "the-block-shape other");
  failsWith(checkResult(dir, ["4d"]), UNPARSED);
});

test("4d: a quoted reference argument fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, "references/handoff.md", "# Handoff\n\n## The block shape\n\nFields.\n");
  sectionRead(dir, '"references/handoff.md"', "the-block-shape");
  failsWith(checkResult(dir, ["4d"]), UNPARSED);
});

// --- check 22: hooks/hooks.json registration ---

const hooksFixture = (dir, doc, { withScript = true } = {}) => {
  if (withScript) writeInto(dir, "hooks/guard.mjs", "process.exit(0);\n");
  writeInto(dir, "hooks/hooks.json", typeof doc === "string" ? doc : JSON.stringify(doc, null, 2) + "\n");
  return dir;
};

const goodHooks = {
  hooks: {
    PreToolUse: [
      {
        matcher: "mcp__claude-in-chrome__.*",
        hooks: [{ type: "command", command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/guard.mjs"', timeout: 5 }],
      },
    ],
  },
};

test("hooks check: a well-formed registration whose command resolves passes", () => {
  ok(checkResult(hooksFixture(makePluginFixture(), goodHooks), ["22"]));
});

test("hooks check: a command naming a script that does not ship fails", () => {
  const dir = hooksFixture(makePluginFixture(), goodHooks, { withScript: false });
  failsWith(checkResult(dir, ["22"]), /hooks\/hooks\.json/, /hooks\/guard\.mjs names no file/);
});

test("hooks check: an empty matcher fails — it registers a hook that never fires", () => {
  const doc = JSON.parse(JSON.stringify(goodHooks));
  doc.hooks.PreToolUse[0].matcher = "   ";
  failsWith(checkResult(hooksFixture(makePluginFixture(), doc), ["22"]), /PreToolUse\[0\]/, /matcher must be a non-empty string/);
});

test("hooks check: a repo-relative command fails — a hook's cwd is the user's repo, not the plugin", () => {
  const doc = JSON.parse(JSON.stringify(goodHooks));
  doc.hooks.PreToolUse[0].hooks[0].command = "node hooks/guard.mjs";
  failsWith(checkResult(hooksFixture(makePluginFixture(), doc), ["22"]), /PreToolUse\[0\]\.hooks\[0\]/, /CLAUDE_PLUGIN_ROOT/);
});

test("hooks check: an entry with no commands fails", () => {
  const doc = JSON.parse(JSON.stringify(goodHooks));
  doc.hooks.PreToolUse[0].hooks = [];
  failsWith(checkResult(hooksFixture(makePluginFixture(), doc), ["22"]), /PreToolUse\[0\]/, /non-empty array of commands/);
});

test("hooks check: malformed JSON fails rather than skipping the guard", () => {
  failsWith(checkResult(hooksFixture(makePluginFixture(), "{not json"), ["22"]), /hooks\/hooks\.json/, /not valid JSON/);
});

test("hooks check: a hooks.json with no hooks object fails", () => {
  failsWith(checkResult(hooksFixture(makePluginFixture(), { PreToolUse: [] }), ["22"]), /hooks\/hooks\.json/, /"hooks" object/);
});

test("hooks check: hooks/ ships but hooks.json is missing fails rather than validating clean", () => {
  const dir = makePluginFixture();
  // hooks/ exists (a script ships) but hooks.json itself was deleted or renamed — the exact
  // disarm this check exists to catch, so it must not fall through to exit 0.
  writeInto(dir, "hooks/guard.mjs", "process.exit(0);\n");
  failsWith(checkResult(dir, ["22"]), /hooks\/hooks\.json/, /missing/);
});

test("hooks check: a command entry with no type field fails — it is not a command hook", () => {
  const doc = JSON.parse(JSON.stringify(goodHooks));
  delete doc.hooks.PreToolUse[0].hooks[0].type;
  failsWith(checkResult(hooksFixture(makePluginFixture(), doc), ["22"]), /PreToolUse\[0\]\.hooks\[0\]/, /type must be "command"/);
});

test("hooks check: a command entry with a misspelt type fails — it is not a command hook", () => {
  const doc = JSON.parse(JSON.stringify(goodHooks));
  doc.hooks.PreToolUse[0].hooks[0].type = "comand";
  failsWith(checkResult(hooksFixture(makePluginFixture(), doc), ["22"]), /PreToolUse\[0\]\.hooks\[0\]/, /type must be "command"/);
});

test("hooks check: a matcher that does not compile as a regular expression fails", () => {
  const doc = JSON.parse(JSON.stringify(goodHooks));
  doc.hooks.PreToolUse[0].matcher = "mcp__claude-in-chrome__[(";
  failsWith(checkResult(hooksFixture(makePluginFixture(), doc), ["22"]), /PreToolUse\[0\]/, /not a valid regular expression/);
});

test('hooks check: the documented match-all matcher "*" passes rather than failing to compile', () => {
  // "*" is not valid regex syntax (`new RegExp("*")` throws "Nothing to repeat"), but the harness
  // documents it as a literal meaning "match every tool" — a registration using it must not be
  // rejected with a message asserting the hook can never fire, when in fact it fires on everything.
  const doc = JSON.parse(JSON.stringify(goodHooks));
  doc.hooks.PreToolUse[0].matcher = "*";
  ok(checkResult(hooksFixture(makePluginFixture(), doc), ["22"]));
});

const withModules = (modules) => ({ ...goodHooks, modules });

test("hooks check: a modules entry naming a missing file fails — the module never loads", () => {
  failsWith(checkResult(hooksFixture(makePluginFixture(), withModules(["./mod.mjs"])), ["22"]), /hooks\/hooks\.json: modules\[0\] "\.\/mod\.mjs" names no file in hooks\//);
});

test("hooks check: modules with two entries fails — Claude Code loads exactly one", () => {
  const dir = hooksFixture(makePluginFixture(), withModules(["./a.mjs", "./b.mjs"]));
  writeInto(dir, "hooks/a.mjs", "export function register() {}\n");
  writeInto(dir, "hooks/b.mjs", "export function register() {}\n");
  failsWith(checkResult(dir, ["22"]), /hooks\/hooks\.json: "modules" must be an array of exactly one path/);
});

test("hooks check: a modules path that leaves hooks/ fails", () => {
  const dir = hooksFixture(makePluginFixture(), withModules(["../scripts/mod.mjs"]));
  writeInto(dir, "scripts/mod.mjs", "export function register() {}\n");
  failsWith(checkResult(dir, ["22"]), /hooks\/hooks\.json: modules\[0\] "\.\.\/scripts\/mod\.mjs" must be a relative path inside hooks\//);
});

test("hooks check: an unknown top-level key fails — Claude Code reads only hooks and modules", () => {
  const dir = hooksFixture(makePluginFixture(), { ...goodHooks, Modules: ["./mod.mjs"] });
  writeInto(dir, "hooks/mod.mjs", "export function register() {}\n");
  failsWith(checkResult(dir, ["22"]), /hooks\/hooks\.json: unknown top-level key "Modules"/);
});

// --- continue.md resume discovery must stay hook-proof ---

// commands/*.md need frontmatter with a description (validate.mjs), so each fixture continue.md
// carries one — otherwise the positive case would fail on a frontmatter error, not the guard.
const CONTINUE_FM = "---\ndescription: Fixture continue command.\n---\n\n";

test("continue discovery guard: fails when the discovery step drops the find-state-files.mjs reference", () => {
  const dir = makePluginFixture();
  writeInto(dir, "commands/continue.md", CONTINUE_FM + "Run `find . -name state.md` to enumerate.\n");
  failsWith(checkResult(dir, ["continue"]), /must invoke scripts\/find-state-files\.mjs/);
});

test("continue discovery guard: fails when continue.md references the script but the file is missing", () => {
  const dir = makePluginFixture();
  writeInto(dir, "commands/continue.md", CONTINUE_FM + "Run `node ${CLAUDE_PLUGIN_ROOT}/scripts/find-state-files.mjs`.\n");
  failsWith(checkResult(dir, ["continue"]), /references scripts\/find-state-files\.mjs but that script is missing/);
});

// --- check 14: observes/prevents vocabulary fields ---

test("check 14 rejects prevents on a non-win entry", () => {
  const dir = makePluginFixture();
  const vocabPath = join(dir, "references", "culprits.json");
  const vocab = JSON.parse(readFileSync(vocabPath, "utf8"));
  const target = vocab.find((e) => e.kind !== "win");
  target.prevents = ["review-reject:execution"];
  writeFileSync(vocabPath, JSON.stringify(vocab, null, 2));
  failsWith(checkResult(dir, ["14"]), /"prevents" is only meaningful on a win-kind entry/);
});

test("check 14 rejects a malformed impact key and an unresolvable bare slug", () => {
  const dir = makePluginFixture();
  const vocabPath = join(dir, "references", "culprits.json");
  const vocab = JSON.parse(readFileSync(vocabPath, "utf8"));
  vocab.push({
    slug: "fixture-win-entry",
    kind: "win",
    phase: ["execution"],
    desc: "Fixture win entry for vocab tests.",
    since: "0.0.1",
    observes: ["Not A Key"],
    prevents: ["no-such-slug-here"],
  });
  writeFileSync(vocabPath, JSON.stringify(vocab, null, 2));
  failsWith(
    checkResult(dir, ["14"]),
    /observes key "Not A Key" is not a slug or <event>:<stage>/,
    /prevents key "no-such-slug-here" names no entry in this file/
  );
});

test("check 14 accepts the shipped observes/prevents on win entries", () => {
  const dir = makePluginFixture();
  const vocabPath = join(dir, "references", "culprits.json");
  const vocab = JSON.parse(readFileSync(vocabPath, "utf8"));
  vocab.push({
    slug: "fixture-win-entry",
    kind: "win",
    phase: ["execution"],
    desc: "Fixture win entry for vocab tests.",
    since: "0.0.1",
    observes: ["fixture-event:execution"],
    prevents: ["fixture-pattern"],
  });
  writeFileSync(vocabPath, JSON.stringify(vocab, null, 2));
  ok(checkResult(dir, ["14"]));
});

// --- check 23: every dispatch instruction names its governing model-tier rule ---

test("dispatch-governance check: an ungoverned devcycle:task-reviewer dispatch fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, "agents/task-reviewer.md", "---\nname: task-reviewer\n---\n\nReviewer.\n");
  playbook(
    dir,
    "## The mini-cycle\n\n" +
      "1. **Light review.** Dispatch exactly ONE `devcycle:task-reviewer` subagent with the diff.\n"
  );
  const { status, stderr } = checkResult(dir, ["23"]);
  assert.equal(status, 1);
  assert.match(stderr, /demoing-things\.md:\d+: dispatch ".*devcycle:task-reviewer.*" names no governing model-tier rule/);
  assert.match(stderr, /see references\/model-routing\.md § Model tiers/);
});

test("dispatch-governance check: a citation in one step does not govern an unrelated dispatch in another step", () => {
  const dir = makePluginFixture();
  writeInto(dir, "agents/task-reviewer.md", "---\nname: task-reviewer\n---\n\nReviewer.\n");
  playbook(
    dir,
    "## The walk\n\n" +
      "1. **Derive parameters.** Resolve the model from the `subagentModel` knob.\n\n" +
      "2. **Light review.** Dispatch exactly ONE `devcycle:task-reviewer` subagent with the diff.\n"
  );
  const { status, stderr } = checkResult(dir, ["23"]);
  assert.equal(status, 1);
  assert.match(stderr, /demoing-things\.md:\d+: dispatch ".*devcycle:task-reviewer.*" names no governing model-tier rule/);
});

test("dispatch-governance check: a reversed-phrasing dispatch (agent before dispatch) that is ungoverned fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, "agents/implementer.md", "---\nname: implementer\n---\n\nImplementer.\n");
  playbook(
    dir,
    "## Findings loop\n\n" +
      "1. **Round 1.** Log a review-round event.\n\n" +
      "2. **Fix dispatch.** Send a fresh `devcycle:implementer` dispatch with the finding.\n"
  );
  const { status, stderr } = checkResult(dir, ["23"]);
  assert.equal(status, 1);
  assert.match(stderr, /demoing-things\.md:\d+: dispatch ".*devcycle:implementer.*" names no governing model-tier rule/);
});

// --- check 24: the shipped reinforcement policy parses and holds its invariants ---

// A fixture whose reinforcement policy carries the machine block between its markers but breaks
// the strict win>culprit asymmetry. The consumer line keeps this test pointed at check 24 (the
// asymmetry) rather than tripping check 11 (a reference with no consumer) as well.
const reinforcementPolicyFixture = (dir, policy) => {
  writeInto(
    dir,
    "references/reinforcement-policy.md",
    "# Reinforcement policy\n\nFixture policy file.\n\n" +
      "<!-- reinforcement-policy:begin -->\n```json\n" +
      JSON.stringify(policy, null, 2) +
      "\n```\n<!-- reinforcement-policy:end -->\n"
  );
  writeInto(
    dir,
    "playbooks/demoing-things.md",
    FIXTURE_PLAYBOOK_HEAD + "\nThe reinforcement bars live in `${CLAUDE_PLUGIN_ROOT}/references/reinforcement-policy.md`.\n"
  );
};

test("reinforcement-policy check: a policy whose win bar is not strictly above the culprit bar fails, naming the file", () => {
  const dir = makePluginFixture();
  reinforcementPolicyFixture(dir, {
    severityPercentile: 60,
    culpritRecurrenceBar: 3,
    winRecurrenceBar: 3,
    graduationRuns: 3,
    minPricedKeysForPercentile: 3,
  });
  failsWith(checkResult(dir, ["24"]), /references\/reinforcement-policy\.md/, /strictly greater/);
});

test("reinforcement-policy check: the real repo's shipped policy parses and passes validate", () => {
  ok(runValidate(REPO_ROOT));
});

// --- check 26: the citation grammar ---

test("grammar: a reference citing a playbook prefixed fails (back-edge)", () => {
  const dir = makePluginFixture();
  writeInto(dir, "references/thing.md", "Uses `${CLAUDE_PLUGIN_ROOT}/playbooks/demoing-things.md`.\n");
  playbook(dir, "Read `${CLAUDE_PLUGIN_ROOT}/references/thing.md`.\n");
  failsWith(checkResult(dir, ["26"]), /references\/thing\.md:1: back-edge:/);
});

test("grammar: a prefixed owner sentence fails, and the same sentence with a read verb passes", () => {
  const dir = makePluginFixture();
  writeInto(dir, "references/thing.md", "# Thing\n");
  playbook(dir, "The rule `${CLAUDE_PLUGIN_ROOT}/references/thing.md` owns.\n");
  failsWith(checkResult(dir, ["26"]), /playbooks\/demoing-things\.md:\d+: owner-sentence:/);
  playbook(dir, "Follow `${CLAUDE_PLUGIN_ROOT}/references/thing.md`, which owns the rule.\n");
  rebaseline(dir);
  ok(checkResult(dir, ["26"]));
});

test("grammar: an imperative read of a bare path fails (bare-read)", () => {
  const dir = makePluginFixture();
  writeInto(dir, "references/thing.md", "# Thing\n");
  playbook(dir, "Consumed: `${CLAUDE_PLUGIN_ROOT}/references/thing.md` is read below.\n\nRead `references/thing.md` first.\n");
  failsWith(checkResult(dir, ["26"]), /bare-read:/);
});

test("grammar: a bare path that names no file fails (bare-exists)", () => {
  const dir = makePluginFixture();
  playbook(dir, "The owner is `references/missing.md`.\n");
  failsWith(checkResult(dir, ["26"]), /bare-exists: references\/missing\.md names no file/);
});

// --- check 11, tightened: a bare mention is not a consumer ---

test("reference check: a reference named only bare has no consumer", () => {
  const dir = makePluginFixture();
  writeInto(dir, "references/orphan.md", "# Orphan\n");
  playbook(dir, "The owner is `references/orphan.md`.\n");
  failsWith(checkResult(dir, ["11"]), /references\/orphan\.md: no consumer/);
});

// --- check 27: references/stages.json ---

test("stages: keys must be the stage enum minus done, and a playbook entry must exist", () => {
  const dir = makePluginFixture();
  withStageEnum(dir);
  writeInto(
    dir,
    "references/stages.json",
    JSON.stringify({ scoping: { entry: "playbooks/demoing-things.md", note: "" }, planning: { entry: "playbooks/gone.md", note: "" } })
  );
  failsWith(
    checkResult(dir, ["27"]),
    /references\/stages\.json: keys \[planning, scoping\] must be exactly commands\/cycle\.md's stage enum minus done/,
    /references\/stages\.json: "planning" enters through playbooks\/gone\.md, which names no file/
  );
});

test("stages: with no stage enum to compare against, the table's keys fail as unverifiable", () => {
  const dir = makePluginFixture();
  writeInto(dir, "commands/cycle.md", "---\ndescription: Fixture command.\n---\n\n# /devcycle:cycle\n");
  writeInto(dir, "references/stages.json", JSON.stringify({ bogus: { entry: "playbooks/demoing-things.md", note: "" } }));
  failsWith(checkResult(dir, ["27"]), /references\/stages\.json: keys unverifiable — no stage enum in commands\/cycle\.md/);
});

test("stages: a plugin whose commands/cycle.md declares a stage enum fails without the table", () => {
  const dir = makePluginFixture();
  ok(checkResult(dir, ["27"]));
  rmSync(join(dir, "references/stages.json"));
  failsWith(checkResult(dir, ["27"]), /references\/stages\.json: missing — commands\/cycle\.md declares a stage enum/);
});

test("stages: a surface path in a note must name a file in the plugin", () => {
  const dir = makePluginFixture();
  const table = JSON.parse(readFileSync(join(dir, "references/stages.json"), "utf8"));
  table.planning.note = "re-read playbooks/demoing-things.md, then references/renamed.md § Somewhere";
  writeInto(dir, "references/stages.json", JSON.stringify(table));
  failsWith(checkResult(dir, ["27"]), /references\/stages\.json: "planning" note: references\/renamed\.md names no file in the plugin/);
  assert.doesNotMatch(checkResult(dir, ["27"]).stderr, /demoing-things\.md names no file/);
});

test("stages: a malformed table fails with its reason, naming the file once and relative to the plugin", () => {
  const dir = makePluginFixture();
  writeInto(dir, "references/stages.json", "{ nope");
  failsWith(checkResult(dir, ["27"]), /^ - references\/stages\.json is not valid JSON — /m);
});

test("check 29: engages only where the format module ships, and fails with no contract fixture", () => {
  const dir = makePluginFixture();
  assert.doesNotMatch(checkResult(dir, ["27","29"]).stderr ?? "", /cycle-format-contract/);
  writeInto(dir, "scripts/cycle-format.mjs", "// present\n");
  const r = checkResult(dir, ["27","29"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /tests\/fixtures\/cycle-format-contract\.json/);
});

// --- check 31: the Claude Code floor ---

// A tree with the versions owner file is held to it, so the green tree ships every floor mirror at
// the owner's floor and a decisions line recording it. hooks/ needs a registration (check 22).
const withFloor = (dir) => {
  const owner = { private: true, description: "x", claudeCodeFloor: "2.1.287", devDependencies: { "@anthropic-ai/claude-code": "2.1.332" } };
  writeInto(dir, ".github/claude-code/package.json", JSON.stringify(owner, null, 2) + "\n");
  writeInto(dir, "hooks/devcycle-mod.mjs", "const MIN_CLAUDE_CODE = [2, 1, 287];\n");
  writeInto(dir, "hooks/hooks.json", JSON.stringify({ modules: ["devcycle-mod.mjs"], hooks: {} }, null, 2) + "\n");
  writeInto(dir, "README.md", "# Fixture\n\nRequires Claude Code 2.1.287 or later.\n");
  writeInto(dir, "docs/README.md", "# Docs\n\nThe hooks module (Claude Code 2.1.287 or later) does nothing below 2.1.287.\n");
  writeInto(dir, "scripts/doctor.mjs", "// Claude Code below 2.1.287 runs no hooks module.\n");
  writeInto(dir, DECISIONS_DOC, readFileSync(join(dir, DECISIONS_DOC), "utf8") + "\n```text\nclaude-code-floor: 2.1.287\n```\n");
  return dir;
};
const LITERAL_WORKFLOW = "name: CI\non: push\npermissions:\n  contents: read\njobs:\n  a:\n    env:\n      CLI: 2.1.300\n";

test("floor check: a tree that agrees with its owner file passes, and a drifted mirror fails naming the file", () => {
  const dir = withFloor(makePluginFixture());
  ok(checkResult(dir, ["31"]));
  writeInto(dir, "README.md", "# Fixture\n\nRequires Claude Code 2.1.286 or later.\n");
  failsWith(checkResult(dir, ["31"]), /README\.md: the README's requirement line says 2\.1\.286/);
});

test("floor check: a Claude Code version literal in a workflow fails, and a tree without the owner file is not checked", () => {
  const dir = withFloor(makePluginFixture());
  writeInto(dir, ".github/workflows/ci.yml", LITERAL_WORKFLOW);
  failsWith(checkResult(dir, ["31"]), /\.github\/workflows\/ci\.yml:8: Claude Code version literal 2\.1\.300/);
  const plain = makePluginFixture();
  writeInto(plain, ".github/workflows/ci.yml", LITERAL_WORKFLOW);
  ok(checkResult(plain, ["31"]));
});

test("floor check: an owner file that does not parse fails, naming it", () => {
  const dir = withFloor(makePluginFixture());
  writeInto(dir, ".github/claude-code/package.json", "{");
  failsWith(checkResult(dir, ["31"]), /\.github\/claude-code\/package\.json/);
});

// --- check 32: the role table ---

// The policy file needs a script that names it (check 11) and model-routing.md a prefixed read.
const ROLE_POLICY = {
  fastFamily: "sonnet",
  roles: {
    driver: { layer: "Node script", default: "none: model-free", tier: "none", knob: null, effort: null },
    implementer: { layer: "subagent", default: "fast; session tier on a signal", tier: "auto", knob: "subagentModel", effort: "inherit", limits: { maxFiles: 5 } },
  },
};
const withRoles = (dir, rows = rolesTableRows(ROLE_POLICY)) => {
  writeInto(dir, "references/model-policy.json", JSON.stringify(ROLE_POLICY, null, 2) + "\n");
  writeInto(dir, "scripts/reads-policy.mjs", 'export const POLICY = "references/model-policy.json";\n');
  writeInto(dir, "references/model-routing.md", `# Model routing\n\n## Roles\n\n${ROLES_TABLE_HEAD}\n${rows.join("\n")}\n`);
  playbook(dir, readSection("model-routing.md"));
  rebaseline(dir);
  return dir;
};

test("role table check: rows rendered from the policy pass, and a drifted cell fails naming the role", () => {
  ok(checkResult(withRoles(makePluginFixture()), ["32"]));
  const [driver, implementer] = rolesTableRows(ROLE_POLICY);
  failsWith(checkResult(withRoles(makePluginFixture(), [driver, implementer.replace("fast;", "session;")]), ["32"]),
    /references\/model-routing\.md § Roles: the implementer row differs from references\/model-policy\.json/);
});

test("role table check: an unparseable policy fails, and a tree without the policy file is not checked", () => {
  const dir = withRoles(makePluginFixture());
  writeInto(dir, "references/model-policy.json", "{ not json\n");
  failsWith(checkResult(dir, ["32"]), /references\/model-policy\.json: not valid JSON/);
  const plain = makePluginFixture();
  writeInto(plain, "references/model-routing.md", "# Model routing\n\n## Roles\n\n| `oracle` | x | y | none |\n");
  playbook(plain, readSection("model-routing.md"));
  rebaseline(plain);
  ok(checkResult(plain, ["32"]));
});

test("role table check: an unknown effort level, or one on a role that passes none on, fails naming the role", () => {
  const dir = withRoles(makePluginFixture());
  const broken = structuredClone(ROLE_POLICY);
  broken.roles.driver.effort = "low";
  broken.roles.implementer.effort = "bogus";
  writeInto(dir, "references/model-policy.json", JSON.stringify(broken, null, 2) + "\n");
  const result = checkResult(dir, ["32"]);
  failsWith(result, /references\/model-policy\.json: roles\.driver\.effort is "low"/);
  failsWith(result, /references\/model-policy\.json: roles\.implementer\.effort is "bogus"/);
});

// --- check 35: the assumption register ---

// A tree with the register is held to it; the base fixture has none, so no other test is checked.
const REGISTER = [
  "# Platform assumptions",
  "",
  "## Mechanisms",
  "",
  "### A-1 — Context reset at stage boundaries",
  "- Assumption: a model cannot hold a whole cycle in one context",
  "- Why it exists: [decisions 2026-07-31](../decisions/README.md)",
  "- Doc URL: https://code.claude.com/docs/en/context-window.md",
  "- Verified: verified against Claude Code 2.1.333 on 2026-12-01",
  "- Overlap: none known",
  "- Retest trigger: a model release with a larger usable window",
  "- Ablation: protocol pending PC13 (#470)",
  "- Owner decision: kept",
  "",
  "## Platform-overlap watch list",
  "",
  "| Feature | URL | Verified | Disposition | Mechanism ids |",
  "| --- | --- | --- | --- | --- |",
  "| `/goal` | https://code.claude.com/docs/en/goal.md | verified against Claude Code 2.1.333 on 2026-12-01 | overlap | A-1 |",
  "",
].join("\n");

test("assumption register check: a complete register passes, and each mandatory field missing in turn fails naming it", () => {
  const dir = makePluginFixture();
  writeInto(dir, ASSUMPTIONS_DOC, REGISTER);
  ok(checkResult(dir, ["35"]));
  for (const name of ["Doc URL", "Verified", "Retest trigger"]) {
    writeInto(dir, ASSUMPTIONS_DOC, REGISTER.replace(new RegExp(`^- ${name}: .*\\n`, "m"), ""));
    failsWith(checkResult(dir, ["35"]), new RegExp(`docs/platform-assumptions/README\\.md: A-1: missing ${name}`));
  }
});

// --- check 36: the platform sources list ---

const REAL_SOURCES = readFileSync(join(REPO_ROOT, "references/platform-sources.json"), "utf8");
const withSources = (text) => {
  const dir = makePluginFixture();
  writeInto(dir, "references/platform-sources.json", text);
  return dir;
};

test("platform sources check: devcycle's own list passes, and a tree without one is not checked", () => {
  ok(checkResult(withSources(REAL_SOURCES), ["36"]));
  ok(checkResult(makePluginFixture(), ["36"]));
});

test("platform sources check: a source off https fails, naming the list and the source", () => {
  const http = REAL_SOURCES.replace('"https://code.claude.com/llms.txt"', '"http://code.claude.com/llms.txt"');
  failsWith(checkResult(withSources(http), ["36"]), /references\/platform-sources\.json: sources\[1\]: url "http:\/\/code\.claude\.com\/llms\.txt" is not https on an allowed host/);
});

test("platform sources check: a list that is not JSON fails", () => {
  failsWith(checkResult(withSources("{ not json"), ["36"]), /references\/platform-sources\.json: not valid JSON/);
});

// --- check 37: volatile-fact stamps ---

const FACT_STAMP = "verified against Claude Code 2.1.334 on 2026-12-02";
const FACTS_MD = [
  "# Platform sources", "", "## Facts", "",
  "| Id | Fact (fallback) | Source | Stamp |", "| --- | --- | --- | --- |",
  `| \`bash-timeout-ceiling\` | 600000 ms | \`tools-reference\` docs page | ${FACT_STAMP} |`, "",
].join("\n");
const withFactOwners = ({ notes = `# Notes\n\n## (a) One\n\nStamp: ${FACT_STAMP}.\n`, facts = FACTS_MD, pricing = `// ${FACT_STAMP}\n` } = {}) => {
  const dir = makePluginFixture();
  writeInto(dir, "docs/platform-notes.md", notes);
  writeInto(dir, "references/platform-sources.md", facts);
  playbook(dir, readSection("platform-sources.md"));
  writeInto(dir, "scripts/pricing.mjs", pricing);
  rebaseline(dir);
  return dir;
};

test("volatile-fact stamp check: stamped owners pass, and a tree without them is not checked", () => {
  ok(checkResult(withFactOwners(), ["37"]));
  ok(checkResult(makePluginFixture(), ["37"]));
});

test("volatile-fact stamp check: an unstamped note section, Facts row or code owner fails, naming it", () => {
  failsWith(checkResult(withFactOwners({ notes: "# Notes\n\n## (a) One\n\nBody.\n" }), ["37"]), /docs\/platform-notes\.md: § \(a\) does not open with a parseable/);
  failsWith(checkResult(withFactOwners({ facts: FACTS_MD.replace(FACT_STAMP, "unchecked") }), ["37"]), /references\/platform-sources\.md § Facts: row bash-timeout-ceiling: unparseable stamp "unchecked"/);
  failsWith(checkResult(withFactOwners({ pricing: "export const X = 1;\n" }), ["37"]), /scripts\/pricing\.mjs: carries no verified stamp/);
});

// --- check 43: retest terms ---

const withTerms = (items, body) => {
  const dir = withFactOwners();
  writeInto(dir, "docs/platform-assumptions/retest-terms.json", body ?? JSON.stringify({ readThrough: "2.1.334", items }));
  return dir;
};
const NOTE_TERMS = { "docs/platform-notes.md": { "(a)": { terms: ["userConfig"] } } };
const FACT_TERMS = { "references/platform-sources.md": { "bash-timeout-ceiling": { terms: [], reason: "a tool schema value" } } };

test("retest terms check: a covered item passes, and a tree without the file is not checked", () => {
  ok(checkResult(withTerms({ ...NOTE_TERMS, ...FACT_TERMS }), ["43"]));
  ok(checkResult(withFactOwners(), ["43"]));
});

test("retest terms check: a stamped item without an entry, or a broken file, fails naming the file", () => {
  failsWith(checkResult(withTerms(NOTE_TERMS), ["43"]), /docs\/platform-assumptions\/retest-terms\.json: references\/platform-sources\.md: stamped item "bash-timeout-ceiling" has no entry/);
  failsWith(checkResult(withTerms(null, "{"), ["43"]), /docs\/platform-assumptions\/retest-terms\.json: not valid JSON/);
});

// One-way gate (assessment A1): a trim passes with the fixture unchanged, growth past a ceiling fails,
// and the all-hops ceilings are gated by check 15 itself.
test("context budget: an entry 300 B above its measured closure passes — a trim needs no fixture edit", () => {
  const dir = makePluginFixture();
  budgetContext(dir, { [PLAYBOOK]: fileBytes(dir, PLAYBOOK) + 300 });
  ok(checkResult(dir, ["15"]));
});

test("context budget: growth inside the headroom passes with no fixture edit, and one byte past it fails", () => {
  const dir = makePluginFixture();
  const measured = fileBytes(dir, PLAYBOOK);
  budgetContext(dir, { [PLAYBOOK]: withHeadroom(measured) });
  const text = readFileSync(join(dir, PLAYBOOK), "utf8");
  const room = withHeadroom(measured) - measured;
  assert.ok(room > 0, "the fixture playbook is too small to have headroom");
  writeInto(dir, PLAYBOOK, text + "x".repeat(room));
  ok(checkResult(dir, ["15"]));
  writeInto(dir, PLAYBOOK, text + "x".repeat(room + 1));
  failsWith(checkResult(dir, ["15"]), /playbooks\/demoing-things\.md: \d+ bytes > baseline \d+/);
});

test("context budget: an allHopsBytes ceiling below the entry's all-hops closure fails check 15", () => {
  const dir = makePluginFixture();
  const path = join(dir, "tests/fixtures/surface-budget.json");
  const surface = JSON.parse(readFileSync(path, "utf8"));
  writeInto(dir, "tests/fixtures/surface-budget.json", JSON.stringify({ ...surface, [`allHopsBytes:${PLAYBOOK}`]: 1 }, null, 2) + "\n");
  failsWith(checkResult(dir, ["15"]), /allHopsBytes:playbooks\/demoing-things\.md/);
});

// The two closures every cycle loads keep their all-hops ceiling: deleting the key would otherwise
// turn the ceiling off and still pass.
for (const cycleEntry of ["playbooks/reviewing-the-branch.md", "playbooks/planning-waves.md"]) {
  test(`context budget: a surface-budget.json without the allHopsBytes ceiling for ${cycleEntry} fails check 15`, () => {
    const dir = makePluginFixture();
    writeInto(dir, cycleEntry, "# Cycle entry\n\nA fixture playbook every cycle loads.\n");
    budgetEntryPoints(dir, cycleEntry);
    const path = join(dir, "tests/fixtures/surface-budget.json");
    const surface = JSON.parse(readFileSync(path, "utf8"));
    const key = `allHopsBytes:${cycleEntry}`;
    writeInto(dir, "tests/fixtures/surface-budget.json", JSON.stringify({ ...surface, [key]: 1000000 }, null, 2) + "\n");
    ok(checkResult(dir, ["15"]));
    delete surface[key];
    writeInto(dir, "tests/fixtures/surface-budget.json", JSON.stringify(surface, null, 2) + "\n");
    failsWith(checkResult(dir, ["15"]), new RegExp(`${key.replace(/[.]/g, "\\.")}: no ceiling in tests/fixtures/surface-budget\\.json`));
  });
}

test("context budget: the real tree holds both cycle-entry all-hops ceilings and passes check 15", () => {
  const surface = JSON.parse(readFileSync(join(REPO_ROOT, "tests/fixtures/surface-budget.json"), "utf8"));
  assert.ok(Number.isInteger(surface["allHopsBytes:playbooks/reviewing-the-branch.md"]));
  assert.ok(Number.isInteger(surface["allHopsBytes:playbooks/planning-waves.md"]));
  ok(checkResult(REPO_ROOT, ["15"]));
});

test("budget fixtures need no matching budget: line — a log without one passes", () => {
  const dir = makePluginFixture();
  writeInto(dir, "docs/decisions/README.md", "# Decision log\n");
  ok(checkResult(dir, ["15"]));
});

// A15: validate reads what git tracks, plus new files git would track; a gitignored draft is not its business.
test("fences: a gitignored markdown draft with an odd fence count does not fail validate", () => {
  const dir = makePluginFixture();
  gitInit(dir, ["-b", "main"]);
  writeInto(dir, ".gitignore", ".devcycle/\n");
  commitAll(dir, "base");
  writeInto(dir, ".devcycle/notes/draft.md", "# Draft\n\n```js\nunclosed\n");
  ok(checkResult(dir, ["fences"]));
});

test("fences: an untracked, unignored markdown file is still checked", () => {
  const dir = makePluginFixture();
  gitInit(dir, ["-b", "main"]);
  commitAll(dir, "base");
  writeInto(dir, "docs/new.md", "# New\n\n```js\nunclosed\n");
  failsWith(checkResult(dir, ["fences"]), /docs[\\/]new\.md/);
});

// Promise P8 (docs/design/README.md § 19): every standalone tool the promise lists ships.
test("check 38: a standalone tool listed in P8 with no command or skill fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, "docs/design/README.md", "# Design\n\n## 19. Promises\n\n- **P8** Standalone tools: cycle, verify. More text.\n");
  failsWith(checkResult(dir, ["38"]), /P8.*verify/);
});

test("check 38: a shipped skill missing from P8 fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, "skills/write-issue/SKILL.md", '---\nname: write-issue\ndescription: "Fixture skill."\n---\n\nRead `${CLAUDE_PLUGIN_ROOT}/playbooks/demoing-things.md`.\n');
  failsWith(checkResult(dir, ["38"]), /P8.*write-issue/);
});

// Promise P9: built on superpowers, unmodified.
test("check 39: a manifest without the superpowers dependency fails", () => {
  const dir = makePluginFixture();
  const path = ".claude-plugin/plugin.json";
  const manifest = JSON.parse(readFileSync(join(dir, path), "utf8"));
  writeInto(dir, path, JSON.stringify({ ...manifest, dependencies: [] }, null, 2) + "\n");
  failsWith(checkResult(dir, ["39"]), /superpowers/);
});

test("check 39: a local skill named like a cited superpowers skill fails", () => {
  const dir = makePluginFixture();
  writeInto(dir, "playbooks/demoing-things.md", "# Demoing things\n\nUse `superpowers:brainstorming` first.\n");
  writeInto(dir, "skills/brainstorming/SKILL.md", '---\nname: brainstorming\ndescription: "Shadow."\n---\n\nRead `${CLAUDE_PLUGIN_ROOT}/playbooks/demoing-things.md`.\n');
  failsWith(checkResult(dir, ["39"]), /P9.*superpowers:brainstorming/);
});

const FIRST_HALF = ["manifests", "description-budget", "fences", "1", "2", "3", "4", "4b", "4c", "4d", "continue",
  "5", "6", "7", "8", "9", "10", "11", "12", "13", "14"];

test("registry: the first half of validate's checks are registered once each, in run order, with a title", () => {
  const ids = CHECKS.map((c) => c.id);
  assert.deepEqual(ids.slice(0, FIRST_HALF.length), FIRST_HALF);
  assert.equal(new Set(ids).size, ids.length, "an id is registered twice");
  for (const c of CHECKS) {
    assert.ok(typeof c.title === "string" && c.title.length > 0, `check ${c.id} has no title`);
    assert.equal(typeof c.run, "function");
  }
});

test("registry: runChecks runs only the checks it is given and refuses an unknown id", () => {
  const dir = makePluginFixture();
  withStageEnum(dir);
  playbook(dir, "Write `stage: reviewing` and continue.\n");
  assert.equal(runChecks(dir, ["1"]).errors.length, 1);
  assert.match(runChecks(dir, ["1"]).errors[0], /playbooks\/demoing-things\.md.*reviewing|reviewing.*playbooks\/demoing-things\.md/);
  assert.deepEqual(runChecks(dir, ["2"]).errors, []);
  assert.throws(() => runChecks(dir, ["no-such-check"]), /unknown check id: no-such-check/);
});

test("registry: a context computes its root-relative paths without reading the working directory", () => {
  const dir = makePluginFixture();
  const ctx = buildContext(dir);
  assert.equal(ctx.rel(join(dir, "playbooks", "demoing-things.md")), "playbooks/demoing-things.md");
  ctx.fail("x");
  ctx.notice("y");
  assert.deepEqual([ctx.errors, ctx.notices], [["x"], ["y"]]);
});

test("validate --check runs the named checks only and exits 2 on an id it does not know", () => {
  const dir = makePluginFixture();
  withStageEnum(dir);
  playbook(dir, "Write `stage: reviewing` and continue.\n");
  const run = (args) => spawnSync(process.execPath, [join(REPO_ROOT, "scripts/validate.mjs"), ...args], { cwd: dir, encoding: "utf8" });
  failsWith(run(["--check", "1"]), /reviewing/);
  const other = run(["--check", "2,3"]);
  assert.equal(other.status, 0, other.stderr);
  assert.match(other.stdout, /^validate: ok$/m);
  const unknown = run(["--check", "nope"]);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /validate: unknown check id: nope/);
});

test("registry: checks 1 to 4d keep their file-by-file order when run together or one at a time", () => {
  const dir = makePluginFixture();
  withStageEnum(dir);
  const broken = "Write `stage: bogus` and invoke devcycle:nope.\n";
  playbook(dir, broken);
  writeInto(dir, "playbooks/checking-things.md", FIXTURE_PLAYBOOK_HEAD + "\n" + broken);
  const files = (ids) => runChecks(dir, ids).errors.map((e) => e.match(/^playbooks\/[a-z-]+\.md/)[0]);
  const together = files(["1", "3"]);
  assert.equal(together.length, 4);
  assert.deepEqual(together, [together[0], together[0], together[2], together[2]], "one file's failures are adjacent");
  assert.notEqual(together[0], together[2]);
  assert.deepEqual(runChecks(dir, ["3", "1"]).errors, runChecks(dir, ["1", "3"]).errors, "the order of the ids given does not matter");
  assert.deepEqual(runChecks(dir, ["1"]).errors.map((e) => e.match(/unknown stage/) !== null), [true, true]);
});

test("validate --check refuses a command line it cannot classify instead of running everything", () => {
  const dir = makePluginFixture();
  const run = (args) => spawnSync(process.execPath, [join(REPO_ROOT, "scripts/validate.mjs"), ...args], { cwd: dir, encoding: "utf8" });
  const refused = [
    [["--check"], /--check needs a comma-separated list of check ids/],
    [["--check", "--check"], /--check needs a comma-separated list of check ids/],
    [["--check", ""], /has an empty check id/],
    [["--check", "1,,2"], /has an empty check id/],
    [["--check", "1", "--check", "2"], /--check given more than once/],
    [["--chek", "1"], /unknown argument: --chek/],
    [["1"], /unknown argument: 1/],
    [["--check", "16"], /unknown check id: 16/],
  ];
  for (const [args, pattern] of refused) {
    const res = run(args);
    assert.equal(res.status, 2, `${args.join(" ")}: expected exit 2, got ${res.status}\n${res.stdout}${res.stderr}`);
    assert.match(res.stderr, pattern);
    assert.equal(res.stdout, "", `${args.join(" ")}: a refused command line ran a check`);
  }
  ok(run(["--check=2"]));
  ok(run(["--check", "2, 3,2"]));
});

test("registry: every check is registered once, after the first half, and no reserved number is reused", () => {
  const ids = CHECKS.map((c) => c.id);
  assert.deepEqual(ids.slice(21), ["15", "17", "18", "19", "20", "21", "22", "23", "24", "25", "record-stores", "26", "27",
    "29", "30", "31", "32", "34", "35", "36", "37", "38", "39", "40", "41", "42", "43", "44", "45"]);
  assert.deepEqual(RESERVED_CHECK_IDS, ["16", "28", "33"]);
  for (const id of RESERVED_CHECK_IDS) assert.ok(!ids.includes(id), `reserved check ${id} is registered`);
});

test("registry: formatResult prints report lines, then notices, then the verdict, as validate always has", () => {
  assert.deepEqual(formatResult({ errors: [], notices: ["n1"], report: ["r1", "r2"] }),
    { status: 0, stdout: "r1\nr2\nn1\nvalidate: ok\n", stderr: "" });
  assert.deepEqual(formatResult({ errors: ["a", "b"], notices: [], report: [] }),
    { status: 1, stdout: "", stderr: "VALIDATION FAILED:\n - a\n - b\n" });
});

test("registry: the in-process result equals the spawned script's on the same fixture", () => {
  const dir = makePluginFixture();
  withStageEnum(dir);
  playbook(dir, "Write `stage: reviewing` and continue.\n");
  const spawned = runValidate(dir);
  const inProcess = checkResult(dir);
  assert.deepEqual([inProcess.status, inProcess.stdout, inProcess.stderr], [spawned.status, spawned.stdout, spawned.stderr]);
});

test("validate --check takes a check from the second half", () => {
  const dir = makePluginFixture();
  const r = spawnSync(process.execPath, [join(REPO_ROOT, "scripts/validate.mjs"), "--check", "17"], { cwd: dir, encoding: "utf8" });
  assert.notEqual(r.status, 2, r.stderr);
  assert.doesNotMatch(r.stderr, /unknown check id/);
});

// --- checks 4, 40, 41: cross-references (folded from scripts/xref-check.mjs) ---

test("check 4 reads CONTRIBUTING.md, the design doc and repo-local skills, and skips placeholder paths", () => {
  const dir = makePluginFixture();
  writeInto(dir, "CONTRIBUTING.md", "Run `${CLAUDE_PLUGIN_ROOT}/scripts/nope.mjs`.\n");
  writeInto(dir, "docs/design/README.md", "# Design\n\nSee `${CLAUDE_PLUGIN_ROOT}/scripts/<name>.mjs` and `${CLAUDE_PLUGIN_ROOT}/scripts/`.\n");
  writeInto(dir, ".claude/skills/rel/SKILL.md", "---\nname: rel\ndescription: x\n---\nUse `${CLAUDE_PLUGIN_ROOT}/agents/ghost.md`.\n");
  const r = checkResult(dir, ["4"]);
  failsWith(r, /CONTRIBUTING\.md: \$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/nope\.mjs names no file/, /\.claude\/skills\/rel\/SKILL\.md: .*agents\/ghost\.md/);
  assert.doesNotMatch(r.stderr, /docs\/design\/README\.md/);
});

test("check 40 fails a relative link to a missing file or a missing anchor, and passes a resolving one", () => {
  const dir = makePluginFixture();
  writeInto(dir, "references/links.md",
    "# Links\n\n[ok](../playbooks/demoing-things.md)\n[gone](../playbooks/missing.md)\n[bad](../playbooks/demoing-things.md#no-such-heading)\n[web](https://example.com)\n");
  failsWith(checkResult(dir, ["40"]),
    /references\/links\.md:4 → \.\.\/playbooks\/missing\.md \(missing file\)/,
    /references\/links\.md:5 → \.\.\/playbooks\/demoing-things\.md#no-such-heading \(missing anchor #no-such-heading\)/);
  writeInto(dir, "references/links.md", "# Links\n\n[ok](../playbooks/demoing-things.md)\n");
  ok(checkResult(dir, ["40"]));
});

test("check 41 fails a §M citation with no definition and passes a defined one", () => {
  const dir = makePluginFixture();
  writeInto(dir, "references/labels.md", "# Labels\n\nSee §M7.\n");
  failsWith(checkResult(dir, ["41"]), /references\/labels\.md:3 → §M7 \(no definition in surface\)/);
  writeInto(dir, "CONTRIBUTING.md", "# Contributing\n\n- **§M7** the defined label.\n");
  ok(checkResult(dir, ["41"]));
});

// --- check 42: the instruction-writing lint (CONTRIBUTING.md § Writing instructions) ---

test("check 42 fails a capitalised emphasis word and passes code, compounds, verdict tokens and the hard STOP", () => {
  const dir = makePluginFixture();
  writeInto(dir, "playbooks/lint.md",
    "# Lint\n\nYou NEVER push.\nRun `NEVER` as a literal.\nA READ-ONLY step, a GO or NO-GO verdict, then a hard STOP.\n\n```\nMUST stay in a fence\n```\nnever is fine in lower case.\n");
  const r = checkResult(dir, ["42"]);
  failsWith(r, /playbooks\/lint\.md:3: capitalised emphasis "NEVER"/);
  assert.equal(r.stderr.split("\n").filter((l) => l.startsWith(" - ")).length, 1, r.stderr);
});

test("check 42 fails DO NOT and an anti-rationalisation table", () => {
  const dir = makePluginFixture();
  writeInto(dir, "references/lint.md", "# Lint\n\nDO NOT skip it.\n\n| Rationalization | Reality |\n| --- | --- |\n| a | b |\n");
  failsWith(checkResult(dir, ["42"]),
    /references\/lint\.md:3: capitalised emphasis "DO NOT"/,
    /references\/lint\.md:5: anti-rationalisation table/);
});

test("check 42 allows $ARGUMENTS only at the commands' substitution points", () => {
  assert.deepEqual(ARGUMENTS_SUBSTITUTIONS, { "commands/cycle.md": 2, "commands/reconcile.md": 1, "commands/verify.md": 1 });
  const dir = makePluginFixture();
  writeInto(dir, "commands/cycle.md", "# Cycle\n\nRun the request in `$ARGUMENTS`.\n\nJudge `$ARGUMENTS` on three axes.\n");
  ok(checkResult(dir, ["42"]));
  writeInto(dir, "commands/cycle.md", "# Cycle\n\nRun `$ARGUMENTS`.\n\nJudge `$ARGUMENTS`.\n\nAnd `$ARGUMENTS` again.\n");
  writeInto(dir, "commands/maintain.md", "# Maintain\n\n**`$ARGUMENTS` grammar.**\n");
  failsWith(checkResult(dir, ["42"]),
    /commands\/cycle\.md:7: \$ARGUMENTS outside a substitution point/,
    /commands\/maintain\.md:3: \$ARGUMENTS outside a substitution point/);
});

// --- check 44: leftover merge markers ---

// The markers are built here, so this file holds no line that starts with one.
const [OURS, BASE, THEIRS] = ["<", "|", ">"].map((c) => c.repeat(7));

test("check 44 fails each leftover merge marker, naming the file and line", () => {
  const dir = makePluginFixture();
  writeInto(dir, "CHANGELOG.md", `# Changelog\n\n${OURS} HEAD\na\n${BASE} base\nb\n=======\nc\n${THEIRS} topic\n`);
  const r = checkResult(dir, ["44"]);
  failsWith(r, /CHANGELOG\.md:3: leftover merge marker/, /CHANGELOG\.md:5: leftover merge marker/, /CHANGELOG\.md:9: leftover merge marker/);
  assert.equal(r.stderr.split("\n").filter((l) => l.startsWith(" - ")).length, 3, r.stderr);
});

test("check 44 passes a marker inside a line, a setext underline, a table row and a binary file", () => {
  const dir = makePluginFixture();
  writeInto(dir, "docs/notes.md", `Title\n=======\n\nA \`${OURS}\` line.\n  ${THEIRS} indented\n| | |\n`);
  writeInto(dir, "docs/blob.bin", `\0\n${OURS} HEAD\n`);
  ok(checkResult(dir, ["44"]));
});

test("check 44 in a checkout reads what git tracks or would track, not an ignored file", () => {
  const dir = makePluginFixture();
  writeInto(dir, ".gitignore", "drafts/\n");
  writeInto(dir, "drafts/conflict.md", `${OURS} HEAD\n`);
  writeInto(dir, "notes.txt", `${THEIRS} topic\n`);
  gitInit(dir, ["-b", "main"]);
  commitAll(dir, "base");
  const r = checkResult(dir, ["44"]);
  failsWith(r, /notes\.txt:1: leftover merge marker/);
  assert.doesNotMatch(r.stderr, /drafts/);
});
