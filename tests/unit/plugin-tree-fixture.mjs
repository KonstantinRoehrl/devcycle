// A throwaway plugin tree that `scripts/validate.mjs` accepts, and the ways to check it. Apart from
// helpers.mjs, so a test that needs none of it does not load the validator.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { DECISIONS_DOC } from "../../scripts/doc-paths.mjs";
import { closure } from "../../scripts/context-closure.mjs";
import { formatResult, runChecks } from "../../scripts/validate-checks.mjs";
import { writeInto } from "./helpers.mjs";

const VALIDATE_SCRIPT = fileURLToPath(new URL("../../scripts/validate.mjs", import.meta.url));
const CONTEXT_BUDGET = "tests/fixtures/context-budget.json";

// Throwaway plugin tree that `scripts/validate.mjs` accepts as-is: both
// manifests, one well-formed playbook, and a routing table whose single row
// matches the one fixture command. Each validator test starts from this green
// tree and breaks exactly one thing. The routing table lives at docs/routing.md,
// outside the runtime surface, so no reference file needs a consumer here.
export const FIXTURE_PLAYBOOK_HEAD = "# Demoing things\n\nA fixture playbook.\n";

export function makePluginFixture() {
  const dir = makeTempDir("devcycle-test-plugin-");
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
          profile: {
            type: "string",
            title: "Pipeline profile",
            default: "standard",
            options: ["lean", "standard", "thorough"],
            description: "Fixture knob.",
          },
        },
      },
      null,
      2
    ) + "\n"
  );
  writeInto(
    dir,
    ".claude-plugin/marketplace.json",
    JSON.stringify(
      { name: "devcycle", owner: { name: "fixture" }, plugins: [{ name: "devcycle", source: "./" }] },
      null,
      2
    ) + "\n"
  );
  writeInto(dir, "playbooks/demoing-things.md", FIXTURE_PLAYBOOK_HEAD);
  // Check 38 reads promise P8's roster of standalone tools, so every fixture tree ships a § 19 naming its one command.
  writeInto(dir, "docs/design/README.md", "# Design\n\n## 19. Promises\n\n- **P8** Standalone tools: cycle.\n");
  writeInto(
    dir,
    "docs/routing.md",
    "# Routing\n\n| intent | entry point | consequence | model-invocable |\n| --- | --- | --- | --- |\n| run the pipeline | `cycle` | confirm-first | yes |\n"
  );
  writeInto(dir, "commands/cycle.md", '---\ndescription: "Fixture command."\n---\n\n# /devcycle:cycle\n\n- stage: <scoping|planning|execution>\n');
  // Check 14 requires the vocabulary to exist; every fixture tree therefore ships a minimal
  // valid one, the same way it ships a routing table for check 6.
  writeInto(
    dir,
    "references/culprits.json",
    JSON.stringify(
      [{ slug: "fixture-pattern", kind: "friction", phase: ["execution"], desc: "Fixture entry.", since: "0.0.1" }],
      null,
      2
    ) + "\n"
  );
  // Check 18 requires the tier table to exist; every fixture tree ships a minimal valid one,
  // the same way it ships a culprit vocabulary.
  writeInto(
    dir,
    "references/model-tiers.json",
    JSON.stringify([{ family: "fixture-family", rank: 1, match: "fixture" }], null, 2) + "\n"
  );
  // Check 27 requires a stage table wherever commands/cycle.md declares a stage enum, so every
  // fixture tree ships one keyed by exactly the enum above.
  writeInto(
    dir,
    "references/stages.json",
    JSON.stringify(
      Object.fromEntries(["scoping", "planning", "execution"].map((s) => [s, { entry: "playbooks/demoing-things.md", note: "" }])),
      null,
      2
    ) + "\n"
  );
  // Check 9 reads its limits from a committed baseline, so every fixture tree ships one.
  writeInto(
    dir,
    "tests/fixtures/surface-budget.json",
    JSON.stringify({ surfaceTotal: 3620, commandMax: 104, playbookMax: 154 }, null, 2) + "\n"
  );
  // Check 15 reads each entry point's context budget from a committed baseline, so every fixture
  // tree ships one covering its playbook and every command, at the measured figure its ratchet
  // accepts; the tests that exercise the check overwrite it.
  writeInto(
    dir,
    CONTEXT_BUDGET,
    JSON.stringify({ "playbooks/demoing-things.md": 0, "commands/cycle.md": 0 }, null, 2) + "\n"
  );
  // Check 15's retired-reference rule reads the decisions log's `budget:` lines, so every fixture
  // tree ships a log recording the figures above.
  rebaseline(dir);
  return dir;
}

// Rewrites a fixture tree's context budget so every existing key holds its measured figure — an
// entry point's refs-only closure, a reference's own bytes, the figures check 15 measures — then
// records the result. A test that edits the surface to exercise another check calls this, so
// check 15 does not fail it for growth that test never meant to exercise. A key naming no file keeps its value.
export function rebaseline(dir) {
  const context = JSON.parse(readFileSync(join(dir, CONTEXT_BUDGET), "utf8"));
  for (const key of Object.keys(context)) {
    if (!existsSync(join(dir, key))) continue;
    context[key] = key.startsWith("references/")
      ? Buffer.byteLength(readFileSync(join(dir, key), "utf8"))
      : closure(key, { follow: "refs", root: dir }).bytes;
  }
  writeInto(dir, CONTEXT_BUDGET, JSON.stringify(context, null, 2) + "\n");
  recordBudgets(dir);
}

// Rewrites a fixture tree's decisions log so its `budget:` lines record exactly the tree's current
// budget fixtures. Only check 15's retired-reference rule reads those lines now: a key the log
// has recorded keeps its reference required while the file exists.
export function recordBudgets(dir) {
  const lines = ["surface-budget.json", "context-budget.json"].flatMap((fixture) =>
    Object.entries(JSON.parse(readFileSync(join(dir, "tests/fixtures", fixture), "utf8"))).map(
      ([key, value]) => `budget: ${fixture} ${key} ${value}`
    )
  );
  writeInto(dir, DECISIONS_DOC, "# Decision log\n\n```text\n" + lines.join("\n") + "\n```\n");
}

// Runs `scripts/validate.mjs` against a fixture tree, exactly as CI invokes it:
// a subprocess rooted at the tree via cwd.
export function runValidate(cwd) {
  return spawnSync(process.execPath, [VALIDATE_SCRIPT], { cwd, encoding: "utf8" });
}

// The result `runValidate` returns, computed in process: only the checks named when `ids` is given.
export function checkResult(cwd, ids) {
  return formatResult(runChecks(cwd, ids));
}
