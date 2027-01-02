// The forwarding stubs a move to src/ left in scripts/ (docs/design/README.md § 20.3), kept until #608: a plan
// or brief written before the move gets the moved script's own output and exit status, failures included.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { gitOutput } from "../../src/core/git.mjs";
import { PLUGIN_ROOT } from "../../src/core/plugin-root.mjs";
import { commitAll, makeRepo, writeInto } from "./helpers.mjs";

const PLAN = [
  "# Stub Implementation Plan", "", "**Verification gate:** `true`", "", "### Task 1: Only task", "",
  "**Files:**", "- Modify: `src/a.mjs`", "", "**Interfaces:** none", "**Dependencies:** none (completely independent)",
  "**Evidence:** convention (`true`)", "**Estimated lines:** 10", "**Quality constraints:** none", "**Lessons:**", "",
  "- [ ] Edit the file.", "", "## Dispatch Map", "", "- Wave 1: Task 1 (independent)", "",
].join("\n");

const root = makeRepo("moved-stubs-");
writeInto(root, "src/a.mjs", "export const a = 1;\n");
writeInto(root, "docs/plan.md", PLAN);
writeInto(root, "docs/spec.md", `# Spec\n\n${"The module exports one constant.\n".repeat(20)}`);
commitAll(root, "chore: fixture");
writeInto(root, ".devcycle/state.md", "# devcycle state\n- format: 3\n- stage: planning\n- spec: docs/spec.md\n- plan: docs/plan.md\n- run: 00000000000000aa\n");
writeInto(root, "driven.md", "# devcycle state\n- format: 3\n- stage: execution\n- drive: auto model=claude-opus-5-5 effort=high opted=2026-12-05T09:00:00Z via=answer\n");
writeInto(root, ".devcycle/verified.md", "- the file exists · paths: src/a.mjs · cmd: `ls src/a.mjs`\n");
writeInto(root, "cut.json", JSON.stringify([{ num: 1, wave: 1, deps: [], files: ["src/a.mjs"], produces: 0, lines: 10 }]));
const [head, map] = [PLAN.slice(0, PLAN.indexOf("### Task 1")), PLAN.slice(PLAN.indexOf("## Dispatch Map"))];
writeInto(root, "work/plan-header.md", head);
writeInto(root, "work/tasks/task-1.md", PLAN.slice(head.length, PLAN.length - map.length));
writeInto(root, "work/dispatch-map.md", map);
writeInto(root, "CLAUDE.md", "gitPolicy: open-pr\n");
writeInto(root, "rates/note.txt", "no pass here\n");
const TRANSCRIPT = "corpus/project/session.jsonl";
const USAGE = { input_tokens: 10, cache_creation_input_tokens: 20, cache_read_input_tokens: 30, output_tokens: 5 };
writeInto(root, TRANSCRIPT, `${JSON.stringify({ type: "assistant", timestamp: "2026-12-05T09:00:00Z", message: { id: "m1", model: "claude-opus-5-5", usage: USAGE } })}\n`);
writeInto(root, "ids.json", '[\n  "claude-opus-5-5"\n]\n');
writeInto(root, "manifest.json", JSON.stringify({ entries: [{ id: "a", size: "small", repoPath: root, baseSha: gitOutput(["-C", root, "rev-parse", "HEAD"]).trim(), specPath: "docs/spec.md", tasks: 1 }] }));

// Arguments each moved script accepts, by its name.
const PASSING = {
  "blast-radius-check.mjs": ["docs/plan.md", root],
  "brief-facts-check.mjs": ["docs/plan.md", root],
  "chain-plan.mjs": ["offer", "--plan", "docs/plan.md"],
  "content-coupling-check.mjs": ["docs/plan.md"],
  "lint-plan-code-blocks.mjs": ["docs/plan.md"],
  "plan-assemble.mjs": ["work", "--out", "assembled.md"],
  "plan-bench-corpus.mjs": ["--repo", root, "--out", "proposed.json"],
  "plan-bench.mjs": ["estimate", "--manifest", join(root, "manifest.json")],
  "plan-check.mjs": ["docs/plan.md", root],
  "plan-resume.mjs": ["--state", ".devcycle/state.md"],
  "plan-stats.mjs": ["spent", "--state", ".devcycle/state.md"],
  "plan-strategy.mjs": ["cut.json"],
  "spec-claims.mjs": ["write", "--spec", "docs/spec.md", "--verified", ".devcycle/verified.md"],
  "wave-disjointness-check.mjs": ["docs/plan.md"],
  "base-proof.mjs": ["--help"],
  "ledger-slot.mjs": ["--help"],
  "task-commit.mjs": ["--help"],
  "task-dispatch.mjs": ["--help"],
  "task-intake.mjs": ["--help"],
  "task-next.mjs": ["--help"],
  "task-verdict.mjs": ["--help"],
  "wave-setup.mjs": ["--help"],
  "dispatch-health.mjs": ["--help"],
  "drive-execution.mjs": ["--check-sandbox"],
  "drive-row.mjs": ["--state", "driven.md", "--ceiling", "claude-sonnet-5-5", "--effort", "medium"],
  "drive-signal.mjs": ["needs-user", "--detail", "a question", "--state", "driven.md"],
  // --drift reads one file and writes nothing; a report would write into the user's doctor folder.
  "doctor.mjs": ["--drift", "CLAUDE.md"],
  "depth-probe.mjs": ["--transcript", TRANSCRIPT],
  "cost-model-fit.mjs": ["--rates", "rates"],
  "refresh-observed-models.mjs": ["--dir", "corpus", "--out", "ids.json"],
  "drive-watch.mjs": ["--status", "--state", ".devcycle/state.md"],
};

const stubs = readdirSync(join(PLUGIN_ROOT, "scripts"))
  .map((name) => ({ name, target: /^await import\("\.\.\/(src\/[^"]+)"\);$/m.exec(readFileSync(join(PLUGIN_ROOT, "scripts", name), "utf8"))?.[1] }))
  .filter(({ target }) => target);

const run = (script, args) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(PLUGIN_ROOT, script), ...args], {
    cwd: root, encoding: "utf8", env: { ...process.env, DEVCYCLE_RUNS_DIR: join(root, "runs"), CLAUDE_CONFIG_DIR: join(root, "claude") },
  });
  // What a script stamps with the clock differs between two runs.
  return { status, stdout: stdout.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>"), stderr };
};

test("every stub that forwards into src/ has a passing call here", () => {
  assert.deepEqual(stubs.map(({ name }) => name).sort(), Object.keys(PASSING).sort());
});

for (const { name, target } of stubs) {
  test(`scripts/${name} runs ${target}: same output and exit status, on a call that passes and on one that fails`, () => {
    const passed = run(`scripts/${name}`, PASSING[name]);
    assert.equal(passed.status, 0, passed.stdout + passed.stderr);
    assert.notEqual(passed.stdout + passed.stderr, "", "a stub that runs nothing exits 0 and prints nothing");
    assert.deepEqual(passed, run(target, PASSING[name]));

    const failed = run(`scripts/${name}`, ["--no-such-flag"]);
    assert.notEqual(failed.status, 0);
    assert.notEqual(failed.stdout + failed.stderr, "", "a task script answers on stdout, the others on stderr");
    assert.deepEqual(failed, run(target, ["--no-such-flag"]));
  });
}
