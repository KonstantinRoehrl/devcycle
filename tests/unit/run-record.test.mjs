import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync, existsSync, realpathSync, mkdirSync, copyFileSync, rmSync, cpSync } from "node:fs";
import { join, dirname } from "node:path";
import { createHash } from "node:crypto";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { gitInit, makeRepo, slowTier } from "./helpers.mjs";
import platform from "../../workflows/lib/platform.js";
import { diffStats, CAUGHT_AT, FINDING_OUTCOMES } from "../../scripts/run-record.mjs";
import { gitToplevel, worktreeRoots } from "../../src/core/git-identity.mjs";
import { recordedWorktrees } from "../../src/core/worktree-record.mjs";
import { repoSlug, hashSession, recordPath, runRows } from "../../src/core/run-store.mjs";
import { SEVERITIES } from "../../src/core/pure/severities.mjs";
import { readRunRecords } from "../../src/measure/doctor-corpus.mjs";
import { EFFORT_LEVELS } from "../../scripts/claude-settings.mjs";
import { ROSTER, formatKnobsLine } from "../../scripts/resolve-knobs.mjs";

const SCRIPT = fileURLToPath(new URL("../../scripts/run-record.mjs", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

// Both fixtures below are assembled from fragments so this file — which is tracked and so
// scanned by scripts/redaction-check.mjs — carries no literal the check matches. Same idiom as
// tests/unit/redaction-check.test.mjs. The assembled values are unchanged, so the assertions
// still see a genuinely home-shaped path and a genuinely session-id-shaped id.
const SLASH = "/";
const HOME_REPO = `${SLASH}Users${SLASH}someone${SLASH}Programming${SLASH}devcycle`;
const SESSION_ID = ["d5a1382d", "b2d7", "487c", "a88b", "be6d0f794308"].join("-");
const SESSION_HEAD = new RegExp(SESSION_ID.slice(0, 8));

// The session variables a live Claude Code session exports are dropped, so `new` never reads the
// transcript of whoever runs the suite; a test that wants one passes it in `env`.
const { CLAUDE_CODE_SESSION_ID: _id, CLAUDE_EFFORT: _effort, CLAUDE_DOCTOR_PROJECTS: _projects, ...BASE_ENV } = process.env;

function run(args, runsDir, { env = {}, cwd } = {}) {
  // recordPath() reads DEVCYCLE_RUNS_DIR from whichever process calls it, so the assertions
  // below need it set here too, not just in the spawned child.
  process.env.DEVCYCLE_RUNS_DIR = runsDir;
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8", cwd,
    env: { ...BASE_ENV, DEVCYCLE_RUNS_DIR: runsDir, ...env },
  });
}

test("repoSlug is the basename plus a short hash of the toplevel path", () => {
  const slug = repoSlug(HOME_REPO);
  const expected =
    "devcycle-" + createHash("sha256").update(HOME_REPO).digest("hex").slice(0, 8);
  assert.strictEqual(slug, expected);
});

test("repoSlug distinguishes two repos sharing a basename", () => {
  assert.notStrictEqual(repoSlug("/a/devcycle"), repoSlug("/b/devcycle"));
});

test("repoSlug leaks no path segment beyond the basename", () => {
  assert.doesNotMatch(repoSlug(HOME_REPO), /someone|Programming/);
});

test("hashSession returns 64 lowercase hex chars and never the raw id", () => {
  const h = hashSession(SESSION_ID);
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(h, SESSION_HEAD);
});

test("new mints a run id and writes a schema-valid run line", () => {
  const runs = makeTempDir("runs-");
  const r = run(
    ["new", "--repo", "/tmp/demo", "--plugin-version", "0.13.0",
     "--plugin-sha", "ded29c6", "--knobs", "gitPolicy=open-pr"],
    runs
  );
  assert.strictEqual(r.status, 0, r.stderr);
  const runId = r.stdout.trim();
  assert.match(runId, /^[0-9a-f]{16}$/);
  const p = recordPath("/tmp/demo", runId);
  assert.ok(existsSync(p));
  const first = JSON.parse(readFileSync(p, "utf8").split("\n")[0]);
  assert.strictEqual(first.kind, "run");
  assert.strictEqual(first.schemaVersion, 1);
  assert.strictEqual(first.profile, "standard");
  assert.deepStrictEqual(first.knobs, { gitPolicy: "open-pr" });
});

test("append adds one line per call and never rewrites earlier lines", () => {
  const runs = makeTempDir("runs-");
  const runId = run(
    ["new", "--repo", "/tmp/demo2", "--plugin-version", "0.13.0",
     "--plugin-sha", "ded29c6"],
    runs
  ).stdout.trim();
  for (const task of ["1", "2"]) {
    const r = run(
      ["append", "--run", runId, "--repo", "/tmp/demo2", "--kind", "commit",
       "--taskId", task, "--sha", "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d"],
      runs
    );
    assert.strictEqual(r.status, 0, r.stderr);
  }
  const lines = readFileSync(recordPath("/tmp/demo2", runId), "utf8").split("\n").filter(Boolean);
  assert.strictEqual(lines.length, 3);
  assert.strictEqual(JSON.parse(lines[0]).kind, "run");
  assert.deepStrictEqual(lines.slice(1).map((l) => JSON.parse(l).taskId), ["1", "2"]);
});

test("append rejects a missing required field before writing anything", () => {
  const runs = makeTempDir("runs-");
  const runId = run(
    ["new", "--repo", "/tmp/demo3", "--plugin-version", "0.13.0",
     "--plugin-sha", "ded29c6"],
    runs
  ).stdout.trim();
  const r = run(
    ["append", "--run", runId, "--repo", "/tmp/demo3", "--kind", "commit", "--taskId", "1"],
    runs
  );
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /sha/);
  const lines = readFileSync(recordPath("/tmp/demo3", runId), "utf8").split("\n").filter(Boolean);
  assert.strictEqual(lines.length, 1);
});

test("new rejects a required field that is present but explicitly undefined", () => {
  const runs = makeTempDir("runs-");
  // --plugin-sha is omitted entirely, so flags["plugin-sha"] is JS `undefined`, and the object
  // literal in main() still sets pluginSha: undefined — "pluginSha" in obj is true even though
  // no real value exists. The pattern check on pluginSha (a controlled regex) would still catch
  // this by accident; route the assertion through pluginVersion, the field with no pattern/enum
  // guard, to isolate the definedness bug specifically.
  const r = run(
    ["new", "--repo", "/tmp/demo6", "--plugin-sha", "ded29c6"],
    runs
  );
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /pluginVersion/);
});

test("a --json pair with no = is refused by name, never recorded as a garbled key", () => {
  const runs = makeTempDir("runs-");
  const runId = run([...MINT, "--repo", "/tmp/demo7"], runs).stdout.trim();
  const r = run(["append", "--repo", "/tmp/demo7", "--run", runId, "--kind", "session", "--sessionId", "s",
    "--json", "malformed"], runs);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, 'run-record: --json requires KEY=VALUE, got "malformed"\n');
});

test("a --json value that is not JSON is refused by its key, not with a stack trace", () => {
  const runs = makeTempDir("runs-");
  const runId = run([...MINT, "--repo", "/tmp/demo7"], runs).stdout.trim();
  const r = run(["append", "--repo", "/tmp/demo7", "--run", runId, "--kind", "session", "--sessionId", "s",
    "--json", "reads={bad"], runs);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, 'run-record: --json reads must be JSON, got "{bad"\n');
});

test("append rejects an enum value the schema does not permit", () => {
  const runs = makeTempDir("runs-");
  const runId = run(
    ["new", "--repo", "/tmp/demo4", "--plugin-version", "0.13.0",
     "--plugin-sha", "ded29c6"],
    runs
  ).stdout.trim();
  const r = run(
    ["append", "--run", runId, "--repo", "/tmp/demo4", "--kind", "dispatch",
     "--taskId", "1", "--agentType", "devcycle:implementer", "--model", "claude-sonnet-5",
     "--modelSource", "guessed", "--startedAt", "2026-08-07T10:00:00Z",
     "--endedAt", "2026-08-07T10:01:00Z",
     "--outcome", "complete", "--reviewRound", "0", "--retryIndex", "0"],
    runs
  );
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /modelSource/);
});

test("append writes a session line carrying only a hash, never a raw session id", () => {
  const runs = makeTempDir("runs-");
  const runId = run(
    ["new", "--repo", "/tmp/demo5", "--plugin-version", "0.13.0",
     "--plugin-sha", "ded29c6"],
    runs
  ).stdout.trim();
  const r = run(
    ["append", "--run", runId, "--repo", "/tmp/demo5", "--kind", "session",
     "--sessionId", SESSION_ID],
    runs
  );
  assert.strictEqual(r.status, 0, r.stderr);
  const text = readFileSync(recordPath("/tmp/demo5", runId), "utf8");
  assert.doesNotMatch(text, SESSION_HEAD);
  assert.match(text, new RegExp(hashSession(SESSION_ID)));
});

test("append rejects a dispatch reviewRound below the schema's minimum", () => {
  const runs = makeTempDir("runs-");
  const runId = run(
    ["new", "--repo", "/tmp/demo8", "--plugin-version", "0.13.0",
     "--plugin-sha", "ded29c6"],
    runs
  ).stdout.trim();
  const r = run(
    ["append", "--run", runId, "--repo", "/tmp/demo8", "--kind", "dispatch",
     "--taskId", "1", "--agentType", "devcycle:implementer", "--model", "claude-sonnet-5",
     "--modelSource", "explicit", "--startedAt", "2026-08-07T10:00:00Z",
     "--endedAt", "2026-08-07T10:01:00Z",
     "--outcome", "complete", "--reviewRound", "-1", "--retryIndex", "0"],
    runs
  );
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /reviewRound/);
  const lines = readFileSync(recordPath("/tmp/demo8", runId), "utf8").split("\n").filter(Boolean);
  assert.strictEqual(lines.length, 1);
});

test("append rejects a dispatch retryIndex below the schema's minimum", () => {
  const runs = makeTempDir("runs-");
  const runId = run(
    ["new", "--repo", "/tmp/demo9", "--plugin-version", "0.13.0",
     "--plugin-sha", "ded29c6"],
    runs
  ).stdout.trim();
  const r = run(
    ["append", "--run", runId, "--repo", "/tmp/demo9", "--kind", "dispatch",
     "--taskId", "1", "--agentType", "devcycle:implementer", "--model", "claude-sonnet-5",
     "--modelSource", "explicit", "--startedAt", "2026-08-07T10:00:00Z",
     "--endedAt", "2026-08-07T10:01:00Z",
     "--outcome", "complete", "--reviewRound", "0", "--retryIndex", "-1"],
    runs
  );
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /retryIndex/);
});

test("append rejects a verdict round below the schema's minimum", () => {
  const runs = makeTempDir("runs-");
  const runId = run(
    ["new", "--repo", "/tmp/demo10", "--plugin-version", "0.13.0",
     "--plugin-sha", "ded29c6"],
    runs
  ).stdout.trim();
  const r = run(
    ["append", "--run", runId, "--repo", "/tmp/demo10", "--kind", "verdict",
     "--taskId", "1", "--round", "0", "--blockingCount", "0",
     "--evidenceClass", "red-green", "--conformance", "pass"],
    runs
  );
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /round/);
});

test("append rejects a verdict blockingCount below the schema's minimum", () => {
  const runs = makeTempDir("runs-");
  const runId = run(
    ["new", "--repo", "/tmp/demo11", "--plugin-version", "0.13.0",
     "--plugin-sha", "ded29c6"],
    runs
  ).stdout.trim();
  const r = run(
    ["append", "--run", runId, "--repo", "/tmp/demo11", "--kind", "verdict",
     "--taskId", "1", "--round", "1", "--blockingCount", "-1",
     "--evidenceClass", "red-green", "--conformance", "pass"],
    runs
  );
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /blockingCount/);
});

test("repoSlug sanitizes a basename containing spaces and non-ASCII characters", () => {
  const weird = `${SLASH}Users${SLASH}someone${SLASH}My Projects${SLASH}dévcyclé ☂`;
  const slug = repoSlug(weird);
  const expectedHash = createHash("sha256").update(weird).digest("hex").slice(0, 8);
  assert.match(slug, /^[A-Za-z0-9._-]+-[0-9a-f]{8}$/);
  assert.ok(slug.endsWith(`-${expectedHash}`));
});

test("repoSlug falls back to a fixed literal when sanitizing empties the basename", () => {
  const allSymbols = `${SLASH}Users${SLASH}someone${SLASH}☂☂☂`;
  const slug = repoSlug(allSymbols);
  const expectedHash = createHash("sha256").update(allSymbols).digest("hex").slice(0, 8);
  assert.strictEqual(slug, `repo-${expectedHash}`);
});

test("new derives repoSlug from the real git toplevel, not the invoking cwd", () => {
  const runs = makeTempDir("runs-");
  // Create a temporary git repo and spawn from a nested subdirectory inside it (not the root).
  // Without --repo, the script should derive repoSlug from the real git toplevel, not the
  // nested subdir's path.
  const tempRepo = realpathSync(makeTempDir("temp-repo-"));
  // Initialize git repo in temp directory
  gitInit(tempRepo);
  // Create nested subdirectory and spawn from there
  const nestedDir = join(tempRepo, "nested", "subdir");
  mkdirSync(nestedDir, { recursive: true });

  const r = spawnSync(process.execPath, [SCRIPT, "new", "--plugin-version", "0.13.0",
    "--plugin-sha", "ded29c6"], {
    encoding: "utf8", cwd: nestedDir,
    env: { ...process.env, DEVCYCLE_RUNS_DIR: runs },
  });
  assert.strictEqual(r.status, 0, r.stderr);
  const runId = r.stdout.trim();
  process.env.DEVCYCLE_RUNS_DIR = runs;
  // Script invoked from nestedDir, but gitToplevel should resolve to tempRepo (the real toplevel)
  const written = JSON.parse(
    readFileSync(recordPath(platform.toPosixPath(tempRepo), runId), "utf8").split("\n")[0]
  );
  // Verify the slug is derived from the real git toplevel (tempRepo), not the nested dir
  assert.notStrictEqual(written.repoSlug, repoSlug(nestedDir));
  assert.strictEqual(written.repoSlug, repoSlug(platform.toPosixPath(tempRepo)));
});

test("gitToplevel resolves a nested subdirectory to the real git repo root", () => {
  const tempRepo = realpathSync(makeTempDir("temp-repo-"));
  gitInit(tempRepo);
  const nestedDir = join(tempRepo, "nested", "subdir");
  mkdirSync(nestedDir, { recursive: true });

  // Git prints forward slashes on Windows, and gitToplevel returns what git printed.
  assert.strictEqual(gitToplevel(nestedDir), platform.toPosixPath(tempRepo));
  assert.notStrictEqual(gitToplevel(nestedDir), nestedDir);
});

// Same spawn helper as `run` above, under the name the event-kind cases read best with.
const runRecord = run;

test("the event kind accepts a full line and rejects a bad enum value", () => {
  const runs = makeTempDir("rr-event-");
  const runId = "0f1e2d3c4b5a6978";
  const ok = runRecord(["append", "--run", runId, "--kind", "event", "--event", "gate-fail",
    "--stage", "execution", "--task", "3", "--ts", "2026-08-12T10:00:00Z"], runs);
  assert.equal(ok.status, 0, ok.stderr);

  const bad = runRecord(["append", "--run", runId, "--kind", "event", "--event", "not-an-event",
    "--stage", "execution", "--ts", "2026-08-12T10:00:00Z"], runs);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /is not one of/);
});

test("review-reject is a valid run-record event and carries its culprit", () => {
  const runs = makeTempDir("rr-review-reject-");
  const runId = "0f1e2d3c4b5a6978";
  const r = runRecord(["append", "--run", runId, "--kind", "event", "--event", "review-reject",
    "--stage", "execution", "--task", "3", "--culprit", "partial-evidence-capture",
    "--attributedBy", "coordinator", "--ts", "2026-09-05T10:00:00Z"], runs);
  assert.equal(r.status, 0, r.stderr);
  const file = join(runs, repoSlug(gitToplevel(process.cwd())), `${runId}.jsonl`);
  const line = JSON.parse(readFileSync(file, "utf8").trim().split("\n").at(-1));
  assert.equal(line.event, "review-reject");
  assert.equal(line.culprit, "partial-evidence-capture");
  assert.equal(line.attributedBy, "coordinator");
});

test("an event omitting --ts is stamped rather than rejected as missing a required field", () => {
  const runs = makeTempDir("rr-ts-");
  const runId = "0f1e2d3c4b5a6978";
  const r = runRecord(["append", "--run", runId, "--kind", "event",
    "--event", "gate-pass-clean", "--stage", "execution"], runs);
  assert.equal(r.status, 0, r.stderr);
  // recordPath() reads DEVCYCLE_RUNS_DIR from *this* process, which the runRecord helper only
  // sets for the child — so build the path from the same two parts recordPath composes.
  const file = join(runs, repoSlug(gitToplevel(process.cwd())), `${runId}.jsonl`);
  const line = JSON.parse(readFileSync(file, "utf8").trim().split("\n").at(-1));
  assert.match(line.ts, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
});

test("culprit accepts null, a vocabulary slug and a novel: slug, and rejects anything else", () => {
  const runs = makeTempDir("rr-culprit-");
  const runId = "0f1e2d3c4b5a6978";
  const base = ["append", "--run", runId, "--kind", "event", "--event", "gate-fail",
    "--stage", "execution", "--ts", "2026-08-12T10:00:00Z"];

  assert.equal(runRecord([...base, "--culprit", "partial-evidence-capture"], runs).status, 0);
  assert.equal(runRecord([...base, "--culprit", "novel:some-new-pattern"], runs).status, 0);

  const bad = runRecord([...base, "--culprit", "not-in-the-vocabulary"], runs);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /neither a culprits\.json slug nor a novel: slug/);
});

test("an event line may carry attributedBy, and the schema declares it", () => {
  const schema = JSON.parse(
    readFileSync(join(REPO_ROOT, "data/run-record.schema.json"), "utf8")
  );
  const event = schema.oneOf.find((s) => s.properties?.kind?.const === "event");
  assert.ok(event.properties.attributedBy, "the event subschema must declare attributedBy");
  assert.deepEqual(event.properties.attributedBy.enum, ["coordinator", "distillation"]);
  assert.ok(!event.required.includes("attributedBy"), "attribution is optional — Phase 1 wrote none");
});

test("run-record append accepts --attributedBy on an event line", () => {
  const runs = makeTempDir("rr-attributed-");
  const runId = "0f1e2d3c4b5a6978";
  const r = runRecord(["append", "--run", runId, "--kind", "event", "--event", "gate-fail",
    "--stage", "execution", "--culprit", "novel:brief-omitted-a-field",
    "--attributedBy", "coordinator", "--ts", "2026-08-14T00:00:00Z"], runs);
  assert.equal(r.status, 0, r.stderr);
  const file = join(runs, repoSlug(gitToplevel(process.cwd())), `${runId}.jsonl`);
  const last = JSON.parse(readFileSync(file, "utf8").trim().split("\n").at(-1));
  assert.equal(last.attributedBy, "coordinator");
});

test("an undeclared attribution value is rejected at write time", () => {
  const runs = makeTempDir("rr-attributed-bad-");
  const runId = "0f1e2d3c4b5a6978";
  const r = runRecord(["append", "--run", runId, "--kind", "event", "--event", "gate-fail",
    "--stage", "execution", "--attributedBy", "guessed", "--ts", "2026-08-14T00:00:00Z"], runs);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /"attributedBy" value "guessed" is not one of coordinator \| distillation/);
});

test("a stage line accepts outcome=partial alongside complete|blocked|skipped", () => {
  const runs = makeTempDir("rr-stage-partial-");
  const runId = "0f1e2d3c4b5a6978";
  const base = ["append", "--run", runId, "--kind", "stage", "--stage", "execution",
    "--startedAt", "2026-08-18T10:00:00Z", "--endedAt", "2026-08-18T10:01:00Z"];

  for (const outcome of ["complete", "blocked", "skipped", "partial"]) {
    const r = runRecord([...base, "--outcome", outcome], runs);
    assert.equal(r.status, 0, r.stderr);
  }
  const file = join(runs, repoSlug(gitToplevel(process.cwd())), `${runId}.jsonl`);
  const last = JSON.parse(readFileSync(file, "utf8").trim().split("\n").at(-1));
  assert.equal(last.outcome, "partial");
});

test("the stage subschema enumerates outcome as complete|blocked|skipped|partial", () => {
  const schema = JSON.parse(
    readFileSync(join(REPO_ROOT, "data/run-record.schema.json"), "utf8")
  );
  const stage = schema.oneOf.find((s) => s.properties?.kind?.const === "stage");
  assert.deepEqual(stage.properties.outcome.enum, ["complete", "blocked", "skipped", "partial"]);
});

test("culprit lookup fails cleanly, not with a stack trace, when culprits.json is valid JSON but not an array", () => {
  // validateCulprit() resolves both data/run-record.schema.json and
  // references/culprits.json relative to the script's own location, so the script needs to run
  // from a tree shaped like the repo's — but only those fixtures plus the script's own imports
  // (stamp.mjs, src/core/, cli-flags.mjs), not a full copy of the working tree (which would drag
  // gitignored local files into /tmp and leave them there).
  const treeDir = realpathSync(makeTempDir("rr-vocab-tree-"));
  try {
    mkdirSync(join(treeDir, "scripts"), { recursive: true });
    mkdirSync(join(treeDir, "data"), { recursive: true });
    mkdirSync(join(treeDir, "references"), { recursive: true });
    copyFileSync(join(REPO_ROOT, "scripts/run-record.mjs"), join(treeDir, "scripts/run-record.mjs"));
    copyFileSync(join(REPO_ROOT, "scripts/stamp.mjs"), join(treeDir, "scripts/stamp.mjs"));
    cpSync(join(REPO_ROOT, "src/core"), join(treeDir, "src/core"), { recursive: true });
    copyFileSync(join(REPO_ROOT, "scripts/cli-flags.mjs"), join(treeDir, "scripts/cli-flags.mjs"));
    copyFileSync(join(REPO_ROOT, "scripts/is-main.mjs"), join(treeDir, "scripts/is-main.mjs"));
    copyFileSync(
      join(REPO_ROOT, "data/run-record.schema.json"),
      join(treeDir, "data/run-record.schema.json")
    );
    writeFileSync(join(treeDir, "references/culprits.json"), JSON.stringify({ not: "an array" }));

    const runs = makeTempDir("rr-vocab-runs-");
    const runId = "0f1e2d3c4b5a6978";
    const r = spawnSync(process.execPath, [
      join(treeDir, "scripts/run-record.mjs"), "append", "--run", runId, "--kind", "event",
      "--event", "gate-fail", "--stage", "execution", "--ts", "2026-08-12T10:00:00Z",
      "--culprit", "partial-evidence-capture",
    ], { cwd: treeDir, encoding: "utf8", env: { ...process.env, DEVCYCLE_RUNS_DIR: runs } });

    assert.equal(r.status, 1);
    assert.doesNotMatch(r.stderr, /TypeError|at Object|at file:/);
    assert.match(r.stderr, /culprits\.json/);
  } finally {
    rmSync(treeDir, { recursive: true, force: true });
  }
});

test("runsDirForRepo honours DEVCYCLE_RUNS_DIR and composes with recordPath", async () => {
  const { runsDirForRepo, recordPath, repoSlug } = await import("../../src/core/run-store.mjs");
  const top = "/tmp/example-repo";
  const prev = process.env.DEVCYCLE_RUNS_DIR;
  try {
    process.env.DEVCYCLE_RUNS_DIR = "/custom/runs";
    assert.equal(runsDirForRepo(top), join("/custom/runs", repoSlug(top)));
    assert.equal(recordPath(top, "abc123"), join("/custom/runs", repoSlug(top), "abc123.jsonl"));
  } finally {
    if (prev === undefined) delete process.env.DEVCYCLE_RUNS_DIR;
    else process.env.DEVCYCLE_RUNS_DIR = prev;
  }
});

test("runsDirForRepo falls back to ~/.claude/devcycle/runs when the env var is unset", async () => {
  const { runsDirForRepo, repoSlug } = await import("../../src/core/run-store.mjs");
  const { homedir } = await import("node:os");
  const { join } = await import("node:path");
  const prev = process.env.DEVCYCLE_RUNS_DIR;
  try {
    delete process.env.DEVCYCLE_RUNS_DIR;
    assert.equal(runsDirForRepo("/tmp/r"), join(homedir(), ".claude", "devcycle", "runs", repoSlug("/tmp/r")));
  } finally {
    if (prev !== undefined) process.env.DEVCYCLE_RUNS_DIR = prev;
  }
});

import { validate, validateCulprit, subSchemaFor } from "../../scripts/run-record.mjs";
import { fileURLToPath } from "node:url";

test("validate reports every violation of a sub-schema", () => {
  const sub = {
    properties: { kind: { const: "run" }, n: { type: "integer", minimum: 1 } },
    required: ["kind", "n"],
  };
  assert.deepEqual(validate({ kind: "run", n: 3 }, sub), []);
  assert.deepEqual(validate({ kind: "run", n: 0 }, sub), ['"n" must be >= 1, got 0']);
  assert.deepEqual(validate({ kind: "run" }, sub), ['missing required field "n"']);
});

test("the dispatch kind accepts the routing facts as optional flat fields", () => {
  const schema = JSON.parse(readFileSync(join(REPO_ROOT, "data/run-record.schema.json"), "utf8"));
  const sub = subSchemaFor(schema, "dispatch");
  const base = {
    kind: "dispatch", runId: "0123456789abcdef", taskId: "3", agentType: "devcycle:implementer", model: "claude-sonnet-5",
    modelSource: "explicit", startedAt: "2026-12-05T10:00:00Z", endedAt: "2026-12-05T10:05:00Z", outcome: "complete", reviewRound: 0, retryIndex: 0,
  };
  const facts = {
    role: "implementer", rung: 2, tier: "fast", effort: "xhigh", ceiling: "claude-opus-5", advisor: "none", requestedModel: "claude-sonnet-5",
    files: 2, newFiles: 1, deps: true, depCount: 1, steps: 6, stepsUnspecified: false, evidenceClass: "red-green",
    diffLines: 40, diffFiles: 2, diffMeasured: true,
  };
  assert.deepEqual(validate({ ...base, ...facts }, sub), []);
  assert.deepEqual(validate(base, sub), []);
  assert.equal(validate({ ...base, role: "drafter" }, sub).length, 1);
  assert.deepEqual(validate({ ...base, rung: 0 }, sub), ['"rung" must be >= 1, got 0']);
  assert.deepEqual(validate({ ...base, deps: "yes" }, sub), ['"deps" must be a boolean']);
});

test("subSchemaFor selects by kind from an already-parsed schema", () => {
  const schema = { oneOf: [{ properties: { kind: { const: "a" } } }, { properties: { kind: { const: "b" } } }] };
  assert.equal(subSchemaFor(schema, "b").properties.kind.const, "b");
  assert.equal(subSchemaFor(schema, "missing"), null);
});

test("validateCulprit reads the vocabulary from the path it is given", () => {
  const dir = realpathSync(makeTempDir("culprits-"));
  const p = join(dir, "culprits.json");
  writeFileSync(p, JSON.stringify([{ slug: "known-slug" }]));
  assert.deepEqual(validateCulprit("known-slug", p), []);
  assert.deepEqual(validateCulprit("novel:something-new", p), []);
  assert.equal(validateCulprit("unknown-slug", p).length, 1);
  rmSync(dir, { recursive: true, force: true });
});

test("a valid workload record passes validation and rejects unknown fields", () => {
  const schema = JSON.parse(
    readFileSync(join(REPO_ROOT, "data/run-record.schema.json"), "utf8")
  );
  const sub = subSchemaFor(schema, "workload");
  assert.ok(sub, "workload branch exists");
  const good = { kind: "workload", runId: "0123456789abcdef", requestKind: "feature",
    filesChanged: 3, filesCreated: 1, filesDeleted: 0, insertions: 42, deletions: 7,
    plannedTaskCount: 2, waveCount: 1 };
  assert.deepEqual(validate(good, sub), []);
  assert.notDeepEqual(validate({ ...good, bogus: 1 }, sub), []);
  assert.notDeepEqual(validate({ ...good, requestKind: "chore-ish" }, sub), []);
});

test("the workload subcommand computes real git diff stats and writes a schema-valid line", () => {
  const runs = makeTempDir("runs-");
  // Same temp-git-repo idiom as "new derives repoSlug from the real git toplevel" above: a real
  // repo under tmpdir(), not the fixture-string "/tmp/demo" paths the non-git tests use, because
  // diffStats shells out to real `git diff` against it.
  const tempRepo = realpathSync(makeTempDir("temp-repo-workload-"));
  gitInit(tempRepo);
  spawnSync("git", ["config", "user.email", "test@example.com"], { cwd: tempRepo });
  spawnSync("git", ["config", "user.name", "Test"], { cwd: tempRepo });
  writeFileSync(join(tempRepo, "base.txt"), "base\n");
  spawnSync("git", ["add", "."], { cwd: tempRepo });
  spawnSync("git", ["commit", "-q", "-m", "base"], { cwd: tempRepo });
  const base = spawnSync("git", ["rev-parse", "HEAD"], { cwd: tempRepo, encoding: "utf8" }).stdout.trim();

  writeFileSync(join(tempRepo, "new-file.txt"), "line one\nline two\n");
  spawnSync("git", ["add", "."], { cwd: tempRepo });
  spawnSync("git", ["commit", "-q", "-m", "add a file"], { cwd: tempRepo });

  const runId = "0123456789abcdef";
  const r = run(
    ["workload", "--run", runId, "--repo", tempRepo, "--base", base,
     "--requestKind", "feature", "--planned-task-count", "2", "--wave-count", "1"],
    runs
  );
  assert.strictEqual(r.status, 0, r.stderr);

  const schema = JSON.parse(
    readFileSync(join(REPO_ROOT, "data/run-record.schema.json"), "utf8")
  );
  const sub = subSchemaFor(schema, "workload");
  const line = JSON.parse(readFileSync(recordPath(tempRepo, runId), "utf8").trim().split("\n").at(-1));
  assert.deepEqual(validate(line, sub), []);
  assert.strictEqual(line.filesCreated, 1);
  assert.ok(line.insertions >= 1);
});

test("append --kind triage writes a schema-valid triage line", () => {
  const runs = makeTempDir("runs-triage-");
  const mk = run(["new", "--plugin-version", "0.0.0", "--plugin-sha", "abcdef1"], runs);
  const runId = mk.stdout.trim();
  const r = run(["append", "--run", runId, "--kind", "triage",
    "--requestKind", "bug", "--entryStage", "brainstorm"], runs);
  assert.strictEqual(r.status, 0, r.stderr);
  const lines = readFileSync(recordPath(gitToplevel(process.cwd()), runId), "utf8")
    .split("\n").filter(Boolean).map(JSON.parse);
  const triage = lines.find((o) => o.kind === "triage");
  assert.deepStrictEqual(triage,
    { kind: "triage", runId, requestKind: "bug", entryStage: "brainstorm", expectedFiles: "unknown", expectedPackages: "unknown" });
});

test("append --kind triage rejects a requestKind outside the enum", () => {
  const runs = makeTempDir("runs-triage-bad-");
  const runId = run(["new", "--plugin-version", "0.0.0", "--plugin-sha", "abcdef1"], runs).stdout.trim();
  const r = run(["append", "--run", runId, "--kind", "triage",
    "--requestKind", "epic", "--entryStage", "brainstorm"], runs);
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /requestKind/);
});

test("append --kind triage records size when a short path was confirmed, and refuses an unknown size", () => {
  const runs = makeTempDir("runs-triage-size-");
  const runId = run(["new", "--plugin-version", "0.0.0", "--plugin-sha", "abcdef1"], runs).stdout.trim();
  const ok = run(["append", "--run", runId, "--kind", "triage",
    "--requestKind", "feature", "--entryStage", "fast-path", "--size", "routine"], runs);
  assert.strictEqual(ok.status, 0, ok.stderr);
  const lines = readFileSync(recordPath(gitToplevel(process.cwd()), runId), "utf8")
    .split("\n").filter(Boolean).map(JSON.parse);
  assert.deepStrictEqual(lines.find((o) => o.kind === "triage"),
    { kind: "triage", runId, requestKind: "feature", entryStage: "fast-path", size: "routine", expectedFiles: "unknown", expectedPackages: "unknown" });
  const bad = run(["append", "--run", runId, "--kind", "triage",
    "--requestKind", "feature", "--entryStage", "fast-path", "--size", "huge"], runs);
  assert.notStrictEqual(bad.status, 0);
  assert.match(bad.stderr, /size/);
});

test("gate-deferred-foreign-change stays a valid run-record event, so records written before the per-commit proof validate (#167, #324)", () => {
  const schema = JSON.parse(readFileSync(new URL("../../data/run-record.schema.json", import.meta.url), "utf8"));
  const eventSub = (schema.oneOf ?? []).find((s) => s.properties?.kind?.const === "event");
  assert.ok(eventSub, "run-record schema has no `event` sub-schema");
  assert.ok(
    eventSub.properties.event.enum.includes("gate-deferred-foreign-change"),
    "the event enum must keep gate-deferred-foreign-change: run records written before the per-commit proof carry it"
  );
});

test("gitToplevel canonicalizes a linked worktree to the main checkout (#104)", () => {
  const tempRepo = realpathSync(makeTempDir("temp-repo-"));
  gitInit(tempRepo);
  spawnSync("git", ["-C", tempRepo, "config", "user.email", "t@e.st"]);
  spawnSync("git", ["-C", tempRepo, "config", "user.name", "t"]);
  writeFileSync(join(tempRepo, "f"), "x");
  spawnSync("git", ["-C", tempRepo, "add", "-A"]);
  spawnSync("git", ["-C", tempRepo, "commit", "-qm", "init"]);
  const wt = realpathSync(makeTempDir("wt-")) + "/w";
  spawnSync("git", ["-C", tempRepo, "worktree", "add", "-q", "--detach", wt, "HEAD"]);
  try {
    assert.strictEqual(gitToplevel(wt), platform.toPosixPath(tempRepo), "worktree did not resolve to the main root");
    assert.strictEqual(repoSlug(gitToplevel(wt)), repoSlug(platform.toPosixPath(tempRepo)), "slug split across worktree");
  } finally {
    spawnSync("git", ["-C", tempRepo, "worktree", "remove", "--force", wt]);
  }
});

test("diffStats throws on a base git cannot resolve instead of reporting zero work", () => {
  const repo = makeRepo();
  assert.throws(() => diffStats("no-such-ref", repo), /git diff --numstat no-such-ref\.\.\.HEAD failed/);
  assert.throws(() => diffStats("HEAD", makeTempDir("not-a-repo-")), /failed/);
});

test("the workload subcommand exits 1 with the git error on an unresolvable base", () => {
  const runs = makeTempDir("rr-wl-bad-base-");
  const repo = makeRepo();
  const runId = "0f1e2d3c4b5a6978";
  const r = run(["workload", "--run", runId, "--repo", repo, "--base", "no-such-ref",
    "--requestKind", "feature"], runs);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /run-record: git diff --numstat no-such-ref\.\.\.HEAD failed/);
});

test("dispatch: agentId is accepted and optional", () => {
  const schema = JSON.parse(readFileSync(new URL("../../data/run-record.schema.json", import.meta.url), "utf8"));
  const sub = subSchemaFor(schema, "dispatch");
  const base = {
    kind: "dispatch", runId: "0".repeat(16), taskId: "1", agentType: "devcycle:implementer",
    model: "claude-sonnet-5", modelSource: "explicit",
    startedAt: "2026-09-12T10:00:00Z", endedAt: "2026-09-12T10:10:00Z",
    outcome: "complete", reviewRound: 1, retryIndex: 0,
  };
  assert.deepEqual(validate(base, sub), [], "a historical record without agentId still validates");
  assert.deepEqual(validate({ ...base, agentId: "agent-a12394549e76f104a" }, sub), [],
    "a record naming its subagent transcript validates");
  assert.ok(!(sub.required ?? []).includes("agentId"), "agentId must stay optional");
});

function newRun(runs, repo) {
  return run(["new", "--repo", repo, "--plugin-version", "0.23.0", "--plugin-sha", "ded29c6"], runs).stdout.trim();
}
const lastLine = (repo, runId) => JSON.parse(readFileSync(recordPath(repo, runId), "utf8").trim().split("\n").at(-1));

test("append: an agent-depth row coerces its counts and stamps ts", () => {
  const runs = makeTempDir("runs-");
  const runId = newRun(runs, "/tmp/demo-depth");
  const r = run(["append", "--run", runId, "--repo", "/tmp/demo-depth", "--kind", "agent-depth", "--stage", "planning",
    "--agentType", "Explore", "--agentId", "a27cbd72da7b3b62f", "--model", "claude-sonnet-5-5",
    "--tokens", "41091", "--toolUses", "12", "--durationMs", "75398", "--depth", "ok"], runs);
  assert.strictEqual(r.status, 0, r.stderr);
  const line = lastLine("/tmp/demo-depth", runId);
  assert.strictEqual(line.kind, "agent-depth");
  assert.strictEqual(line.tokens, 41091);
  assert.strictEqual(line.toolUses, 12);
  assert.strictEqual(line.durationMs, 75398);
  assert.match(line.ts, /^\d{4}-\d{2}-\d{2}T/);
});

test("append: an agent-depth row with an unknown depth value is refused", () => {
  const runs = makeTempDir("runs-");
  const runId = newRun(runs, "/tmp/demo-depth2");
  const r = run(["append", "--run", runId, "--repo", "/tmp/demo-depth2", "--kind", "agent-depth", "--stage", "planning",
    "--agentType", "Explore", "--model", "claude-sonnet-5-5", "--tokens", "1", "--depth", "deep"], runs);
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /"depth" value "deep" is not one of/);
});

test("append: an agent-depth row takes an unknown depth, and an optional window and windowSource", () => {
  const runs = makeTempDir("runs-");
  const runId = newRun(runs, "/tmp/demo-depth3");
  const base = ["append", "--run", runId, "--repo", "/tmp/demo-depth3", "--kind", "agent-depth", "--stage", "planning",
    "--agentType", "Explore", "--model", "claude-sonnet-5-5", "--tokens", "1"];
  assert.strictEqual(run([...base, "--depth", "unknown"], runs).status, 0);
  const r = run([...base, "--depth", "ok", "--window", "200000", "--windowSource", "pricing"], runs);
  assert.strictEqual(r.status, 0, r.stderr);
  const line = lastLine("/tmp/demo-depth3", runId);
  assert.deepEqual([line.depth, line.window, line.windowSource], ["ok", 200000, "pricing"]);
  const bad = run([...base, "--depth", "ok", "--windowSource", "guessed"], runs);
  assert.notStrictEqual(bad.status, 0);
  assert.match(bad.stderr, /"windowSource" value "guessed" is not one of/);
});

test("append: gate-ran and depth-breach are event values, and gate-ran carries a result", () => {
  const runs = makeTempDir("runs-");
  const runId = newRun(runs, "/tmp/demo-gate");
  const ev = (...extra) => run(["append", "--run", runId, "--repo", "/tmp/demo-gate", "--kind", "event", "--stage", "planning", ...extra], runs);
  assert.strictEqual(ev("--event", "gate-ran", "--result", "fail").status, 0);
  assert.strictEqual(lastLine("/tmp/demo-gate", runId).result, "fail");
  assert.strictEqual(ev("--event", "depth-breach").status, 0);
  assert.notStrictEqual(ev("--event", "gate-ran", "--result", "maybe").status, 0);
});

test("append: spec-review is an event value and carries a pass|fail result", () => {
  const runs = makeTempDir("runs-");
  const runId = newRun(runs, "/tmp/demo-spec-review");
  const ev = (...extra) => run(["append", "--run", runId, "--repo", "/tmp/demo-spec-review", "--kind", "event", "--stage", "brainstorm", ...extra], runs);
  assert.strictEqual(ev("--event", "spec-review", "--result", "pass").status, 0);
  const line = lastLine("/tmp/demo-spec-review", runId);
  assert.strictEqual(line.event, "spec-review");
  assert.strictEqual(line.result, "pass");
  assert.strictEqual(ev("--event", "spec-review", "--result", "fail").status, 0);
  assert.notStrictEqual(ev("--event", "spec-review", "--result", "findings").status, 0);
});

test("append: an old review-depth event's engine still validates, and the unresolved knob never did", () => {
  const runs = makeTempDir("runs-");
  const runId = newRun(runs, "/tmp/demo-review-depth");
  const ev = (...extra) => run(["append", "--run", runId, "--repo", "/tmp/demo-review-depth", "--kind", "event",
    "--event", "review-depth", "--stage", "branch-review", ...extra], runs);
  assert.strictEqual(ev("--reviewDepth", "panel").status, 0);
  const line = lastLine("/tmp/demo-review-depth", runId);
  assert.strictEqual(line.event, "review-depth");
  assert.strictEqual(line.reviewDepth, "panel");
  assert.strictEqual(ev("--reviewDepth", "single").status, 0);
  const unresolved = ev("--reviewDepth", "auto");
  assert.notStrictEqual(unresolved.status, 0, "the event records the engine that ran, never the unresolved knob");
  assert.match(unresolved.stderr, /"reviewDepth" value "auto" is not one of single \| panel/);
});

test("append: review-depth carries the risk-lens answer, and an old event's engine, knob and consent still validate", () => {
  const runs = makeTempDir("runs-");
  const runId = newRun(runs, "/tmp/demo-risk-lenses");
  const ev = (...extra) => run(["append", "--run", runId, "--repo", "/tmp/demo-risk-lenses", "--kind", "event",
    "--event", "review-depth", "--stage", "branch-review", ...extra], runs);
  for (const answer of ["none", "added", "added-driven", "skipped"])
    assert.strictEqual(ev("--riskLenses", answer, "--lensPlan", "full").status, 0, answer);
  const line = lastLine("/tmp/demo-risk-lenses", runId);
  assert.deepStrictEqual([line.riskLenses, line.lensPlan], ["skipped", "full"]);
  assert.match(ev("--riskLenses", "maybe").stderr, /"riskLenses" value "maybe" is not one of none \| added \| added-driven \| skipped/);
  assert.strictEqual(ev("--reviewDepth", "panel", "--depthKnob", "auto", "--consent", "panel").status, 0, "an old event's fields still validate");
});

test("append: an old review-depth event's knob and consent still validate", () => {
  const runs = makeTempDir("runs-");
  const runId = newRun(runs, "/tmp/demo-review-consent");
  const ev = (...extra) => run(["append", "--run", runId, "--repo", "/tmp/demo-review-consent", "--kind", "event",
    "--event", "review-depth", "--stage", "branch-review", "--reviewDepth", "panel", ...extra], runs);
  assert.strictEqual(ev("--depthKnob", "auto", "--consent", "panel").status, 0);
  const line = lastLine("/tmp/demo-review-consent", runId);
  assert.deepStrictEqual([line.reviewDepth, line.depthKnob, line.consent], ["panel", "auto", "panel"]);
  const bad = ev("--depthKnob", "profile", "--consent", "none");
  assert.notStrictEqual(bad.status, 0, "profile is resolved before any review sees it");
  assert.match(bad.stderr, /"depthKnob" value "profile" is not one of auto \| single \| panel/);
  assert.match(ev("--depthKnob", "single", "--consent", "maybe").stderr, /"consent" value "maybe" is not one of none \| panel \| single/);
});

const TRACE = {
  kind: "agent-trace", runId: "0f1e2d3c4b5a6978", stage: "execution", agentId: "a27cbd72da7b3b62f",
  agentType: "devcycle:implementer", requestedModel: null, resolvedModel: "claude-sonnet-5-5", parentAgentId: null,
  background: false, fork: false, steps: 14, peakDepth: 152340, window: 1000000, windowAssumed: false,
  peakBand: "over-budget", toolResultChars: 48211, warned: 1, refused: 0, reason: "answer", isAborted: false,
  ts: "2026-10-07T10:40:30Z",
};
const expectedTrace = (runId) => {
  const { ts: _ts, ...fields } = TRACE;
  return { ...fields, runId };
};
const traceSub = () =>
  subSchemaFor(JSON.parse(readFileSync(join(REPO_ROOT, "data/run-record.schema.json"), "utf8")), "agent-trace");

test("validate: null passes only where the property admits it, and a boolean field takes only a boolean", () => {
  const sub = traceSub();
  assert.deepEqual(validate(TRACE, sub), []);
  assert.deepEqual(validate({ ...TRACE, window: null, peakBand: null, agentType: null, resolvedModel: null }, sub), []);
  assert.match(validate({ ...TRACE, reason: null }, sub).join("; "), /"reason" value "null" is not one of/);
  assert.match(validate({ ...TRACE, fork: "false" }, sub).join("; "), /"fork" must be a boolean/);
  assert.match(validate({ ...TRACE, window: 1.5 }, sub).join("; "), /"window" must be an integer/);
});

test("append: an agent-trace row coerces counts and booleans, writes null where the schema admits it, and stamps ts", () => {
  const runs = makeTempDir("runs-");
  const runId = newRun(runs, "/tmp/demo-trace");
  const r = run(["append", "--run", runId, "--repo", "/tmp/demo-trace", "--kind", "agent-trace", "--stage", "execution",
    "--agentId", "a27cbd72da7b3b62f", "--agentType", "devcycle:implementer", "--requestedModel", "null",
    "--resolvedModel", "claude-sonnet-5-5", "--parentAgentId", "null", "--background", "false", "--fork", "false",
    "--steps", "14", "--peakDepth", "152340", "--window", "1000000", "--windowAssumed", "false",
    "--peakBand", "over-budget", "--toolResultChars", "48211", "--warned", "1", "--refused", "0",
    "--reason", "answer", "--isAborted", "false"], runs);
  assert.strictEqual(r.status, 0, r.stderr);
  const { ts, ...line } = lastLine("/tmp/demo-trace", runId);
  assert.match(ts, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(line, expectedTrace(runId));
});

test("append: an agent-trace row without the retired budget fields validates and is written without them", () => {
  const { warned: _w, refused: _r, ...bare } = TRACE;
  assert.deepEqual(validate(bare, traceSub()), []);
  const runs = makeTempDir("runs-");
  const runId = newRun(runs, "/tmp/demo-trace-bare");
  const r = run(["append", "--run", runId, "--repo", "/tmp/demo-trace-bare", "--kind", "agent-trace", "--stage", "execution",
    "--agentId", "a27cbd72da7b3b62f", "--agentType", "devcycle:implementer", "--requestedModel", "null",
    "--resolvedModel", "claude-sonnet-5-5", "--parentAgentId", "null", "--background", "false", "--fork", "false",
    "--steps", "14", "--peakDepth", "152340", "--window", "1000000", "--windowAssumed", "false",
    "--peakBand", "over-budget", "--toolResultChars", "48211", "--reason", "answer", "--isAborted", "false"], runs);
  assert.strictEqual(r.status, 0, r.stderr);
  const { ts: _ts, ...line } = lastLine("/tmp/demo-trace-bare", runId);
  const { ts: _bareTs, ...expected } = bare;
  assert.deepEqual(line, { ...expected, runId });
});

test("append: an agent-trace row with no known window carries null window and band", () => {
  const runs = makeTempDir("runs-");
  const runId = newRun(runs, "/tmp/demo-trace-nowin");
  const r = run(["append", "--run", runId, "--repo", "/tmp/demo-trace-nowin", "--kind", "agent-trace", "--stage", "planning",
    "--agentId", "b1", "--agentType", "null", "--requestedModel", "null", "--resolvedModel", "null", "--parentAgentId", "null",
    "--background", "true", "--fork", "false", "--steps", "0", "--peakDepth", "0", "--window", "null",
    "--windowAssumed", "false", "--peakBand", "null", "--toolResultChars", "0", "--warned", "0", "--refused", "0",
    "--reason", "aborted", "--isAborted", "true"], runs);
  assert.strictEqual(r.status, 0, r.stderr);
  const line = lastLine("/tmp/demo-trace-nowin", runId);
  assert.equal(line.window, null);
  assert.equal(line.peakBand, null);
  assert.equal(line.agentType, null);
  assert.equal(line.background, true);
  assert.equal(line.isAborted, true);
});

test("append: null is refused where the schema does not admit it, and a non-boolean flag is refused", () => {
  const runs = makeTempDir("runs-");
  const runId = newRun(runs, "/tmp/demo-trace-bad");
  const base = ["append", "--run", runId, "--repo", "/tmp/demo-trace-bad", "--kind", "agent-trace", "--stage", "planning",
    "--agentId", "b1", "--agentType", "null", "--requestedModel", "null", "--resolvedModel", "null", "--parentAgentId", "null",
    "--background", "false", "--steps", "0", "--peakDepth", "0", "--window", "null", "--windowAssumed", "false",
    "--peakBand", "null", "--toolResultChars", "0", "--warned", "0", "--refused", "0", "--isAborted", "false"];
  const nullReason = run([...base, "--fork", "false", "--reason", "null"], runs);
  assert.notStrictEqual(nullReason.status, 0);
  assert.match(nullReason.stderr, /"reason" value "null" is not one of/);
  const maybeFork = run([...base, "--fork", "maybe", "--reason", "answer"], runs);
  assert.notStrictEqual(maybeFork.status, 0);
  assert.match(maybeFork.stderr, /"fork" must be a boolean/);
});

// Execution drive (spec 5.3): the driver appends one `drive` row as each driven session ends, from
// Node rather than through this CLI, so writeLine — the one validated append — is exported for it.
const DRIVE_ROW = {
  kind: "drive",
  runId: "0f1e2d3c4b5a6978",
  sessionHash: "3b1f8c0d2e4a6b8c9d0e1f2a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e",
  startedAt: "2026-10-08T09:00:00Z",
  endedAt: "2026-10-08T09:40:00Z",
  model: "claude-opus-5-5",
  ledgerLinesBefore: 12,
  ledgerLinesAfter: 19,
  committedBefore: 2,
  committedAfter: 3,
  exitReason: "handoff",
  stallCount: 0,
};

test("the drive kind accepts a session-end row with its optional fields and rejects an unknown exitReason", slowTier(), () => {
  const schema = JSON.parse(readFileSync(join(REPO_ROOT, "data/run-record.schema.json"), "utf8"));
  const sub = subSchemaFor(schema, "drive");
  assert.ok(sub, "the schema must declare a drive kind");
  assert.deepEqual(validate(DRIVE_ROW, sub), []);
  assert.deepEqual(
    validate({ ...DRIVE_ROW, exitReason: "stopped", stopReason: "needs-user", costUsd: 1.25, depthTokens: 182000, guardDenials: 1, waveAtStart: 3 }, sub),
    []
  );
  assert.match(validate({ ...DRIVE_ROW, exitReason: "crashed" }, sub).join("; "), /"exitReason" value "crashed" is not one of/);
  assert.match(validate({ ...DRIVE_ROW, stopReason: "bored" }, sub).join("; "), /"stopReason" value "bored" is not one of/);
  const noStalls = { ...DRIVE_ROW };
  delete noStalls.stallCount;
  assert.deepEqual(validate(noStalls, sub), ['missing required field "stallCount"']);
});

test("writeLine is exported and appends one validated row to the run's record", async () => {
  const { writeLine } = await import("../../scripts/run-record.mjs");
  assert.equal(typeof writeLine, "function", "run-record.mjs must export writeLine");
  process.env.DEVCYCLE_RUNS_DIR = makeTempDir("rr-drive-");
  writeLine("/tmp/demo-drive", DRIVE_ROW.runId, DRIVE_ROW);
  const rows = readFileSync(recordPath("/tmp/demo-drive", DRIVE_ROW.runId), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(rows, [DRIVE_ROW]);
});

// Each subcommand parses its argv through scripts/cli-flags.mjs, so a flag it never reads is an
// error instead of a value that silently vanishes from the row.
const MINT = ["new", "--plugin-version", "0.13.0", "--plugin-sha", "ded29c6"];

test("new refuses an unrecognised flag and writes no run line", () => {
  const runs = makeTempDir("runs-");
  const r = run([...MINT, "--repo", "/tmp/demo-flags1", "--nonexistent-flag", "x"], runs);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, "run-record: unrecognised flag --nonexistent-flag\n");
  assert.deepEqual(readdirSync(runs), []);
});

test("a valueless flag is refused instead of swallowing the next flag as its value", () => {
  const runs = makeTempDir("runs-");
  const r = run(["append", "--run", "0f1e2d3c4b5a6978", "--kind", "session", "--sessionId",
    "--repo", "/tmp/demo-flags2"], runs);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, "run-record: --sessionId requires a value\n");
  assert.equal(existsSync(recordPath("/tmp/demo-flags2", "0f1e2d3c4b5a6978")), false);
});

test("an empty value is still a value, so an unset session id records as before", () => {
  const runs = makeTempDir("runs-");
  const r = run(["append", "--run", "0f1e2d3c4b5a6978", "--kind", "session", "--sessionId", "",
    "--repo", "/tmp/demo-flags3"], runs);
  assert.equal(r.status, 0, r.stderr);
  const row = JSON.parse(readFileSync(recordPath("/tmp/demo-flags3", "0f1e2d3c4b5a6978"), "utf8"));
  assert.equal(row.sessionHash, hashSession(""));
});

test("append refuses a bare positional and writes no row", () => {
  const runs = makeTempDir("runs-");
  const r = run(["append", "--run", "0f1e2d3c4b5a6978", "--kind", "event", "--event", "gate-ran",
    "--stage", "planning", "--result", "pass", "stray", "--repo", "/tmp/demo-flags4"], runs);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, 'run-record: unexpected argument "stray"\n');
  assert.equal(existsSync(recordPath("/tmp/demo-flags4", "0f1e2d3c4b5a6978")), false);
});

test("a defaulted flag given with no value is refused rather than defaulted", () => {
  const runs = makeTempDir("runs-");
  const mint = run([...MINT, "--repo", "/tmp/demo-flags5", "--startedAt"], runs);
  assert.equal(mint.status, 1);
  assert.equal(mint.stderr, "run-record: --startedAt requires a value\n");
  const workload = run(["workload", "--run", "0f1e2d3c4b5a6978", "--base", "HEAD", "--requestKind", "bug",
    "--repo", "/tmp/demo-flags5", "--planned-task-count"], runs);
  assert.equal(workload.status, 1);
  assert.equal(workload.stderr, "run-record: --planned-task-count requires a value\n");
  assert.deepEqual(readdirSync(runs), []);
});

// These two already exited non-zero, later and in other words: validate() caught the typo'd field,
// and the enum check caught the --stage that swallowed --kind. The parse now names the flag.
test("a misspelled append field is refused at parse, naming the flag", () => {
  const runs = makeTempDir("runs-");
  const r = run(["append", "--run", "0f1e2d3c4b5a6978", "--kind", "event", "--event", "gate-ran",
    "--stagee", "planning", "--repo", "/tmp/demo-flags6"], runs);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, "run-record: unrecognised flag --stagee\n");
});

test("a field declared only for another kind still fails with the kind's own message", () => {
  const runs = makeTempDir("runs-");
  const r = run(["append", "--run", "0f1e2d3c4b5a6978", "--kind", "session", "--sessionId", "s",
    "--lens", "bugs", "--repo", "/tmp/demo-flags7"], runs);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^run-record: field "lens" is not declared for kind "session"/);
});

test("an unknown subcommand prints the usage line, including names inherited from Object.prototype", () => {
  const runs = makeTempDir("runs-");
  for (const sub of ["bogus", "constructor", "toString", "hasOwnProperty"]) {
    const r = run([sub], runs);
    assert.equal(r.status, 1, sub);
    assert.match(r.stderr, /^run-record: usage: run-record\.mjs <new\|append\|workload> \[flags\]/, sub);
  }
});

test("a value flag followed by another flag names the valueless one", () => {
  const runs = makeTempDir("runs-");
  const r = run(["append", "--run", "0f1e2d3c4b5a6978", "--stage", "--kind", "event",
    "--event", "gate-ran", "--repo", "/tmp/demo-flags8"], runs);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, "run-record: --stage requires a value\n");
});

const KNOB_VALUES = Object.fromEntries(ROSTER.map(({ key, fallback }) => [key, fallback]));

test("new --knobs records every setting of the resolver's line", () => {
  const runs = makeTempDir("runs-");
  const line = formatKnobsLine({ ...KNOB_VALUES, gitPolicy: "open-pr", drivePlugins: "one,two" });
  const r = run([...MINT, "--repo", "/tmp/demo-knobs1", "--knobs", line], runs);
  assert.equal(r.status, 0, r.stderr);
  const row = JSON.parse(readFileSync(recordPath("/tmp/demo-knobs1", r.stdout.trim()), "utf8"));
  assert.deepEqual(row.knobs, { ...KNOB_VALUES, gitPolicy: "open-pr", drivePlugins: "one,two" });
});

test("new --knobs refuses a line that names no setting, and writes no run line", () => {
  const runs = makeTempDir("runs-");
  const r = run([...MINT, "--repo", "/tmp/demo-knobs2", "--knobs", "knobs:"], runs);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, "run-record: --knobs names no setting: pass the knobs: line scripts/resolve-knobs.mjs printed\n");
  assert.equal(existsSync(runs) ? readdirSync(runs).length : 0, 0);
});

test("new records the standard profile on every header and refuses --profile", () => {
  const runs = makeTempDir("runs-");
  const r = run([...MINT, "--repo", "/tmp/demo-profile1", "--knobs", "knobs: gitPolicy=open-pr"], runs);
  assert.equal(r.status, 0, r.stderr);
  const row = JSON.parse(readFileSync(recordPath("/tmp/demo-profile1", r.stdout.trim()), "utf8"));
  assert.deepEqual([row.profile, row.knobs], ["standard", { gitPolicy: "open-pr" }]);
  const refused = run([...MINT, "--repo", "/tmp/demo-profile2", "--profile", "lean"], runs);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /unrecognised flag --profile/);
});

test("new takes the settings as one line, never one flag per setting", () => {
  const runs = makeTempDir("runs-");
  const r = run([...MINT, "--repo", "/tmp/demo-knobs3", "--knob", "gitPolicy=open-pr"], runs);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unrecognised flag --knob/);
});

// The header of an older run holds settings `new` no longer reads off the resolver's line, so the
// minted header is rewritten on disk. readRunRecords keys a run by its session rows.
function readBackWithKnobs(repo, knobs) {
  const runs = makeTempDir("runs-");
  const r = run([...MINT, "--repo", repo], runs);
  assert.equal(r.status, 0, r.stderr);
  const path = recordPath(repo, r.stdout.trim());
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), knobs }) + "\n");
  const session = run(["append", "--run", r.stdout.trim(), "--repo", repo, "--kind", "session", "--sessionId", "s"], runs);
  assert.equal(session.status, 0, session.stderr);
  return readRunRecords(runs).get(hashSession("s"))?.knobs;
}

test("a run minted before crossModelReview was retired still records it and reads back", () => {
  const knobs = { crossModelReview: "false", gitPolicy: "open-pr" };
  assert.deepEqual(readBackWithKnobs("/tmp/demo-flags-retired", knobs), knobs);
});

test("a run minted before reviewDepth was retired still records it and reads back", () => {
  const knobs = { reviewDepth: "panel", gitPolicy: "open-pr" };
  assert.deepEqual(readBackWithKnobs("/tmp/demo-flags-retired-depth", knobs), knobs);
});

test("a run minted before subagentBudget was retired still records it and reads back", () => {
  const knobs = { subagentBudget: "warn", gitPolicy: "open-pr" };
  assert.deepEqual(readBackWithKnobs("/tmp/demo-flags-retired-budget", knobs), knobs);
});

test("a session row for a resumed closed cycle records stage done", () => {
  const runs = makeTempDir("runs-");
  const r = run(["append", "--run", "0f1e2d3c4b5a6978", "--repo", "/tmp/demo-session-done", "--kind", "session", "--sessionId", "s", "--stage", "done"], runs);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(readFileSync(recordPath("/tmp/demo-session-done", "0f1e2d3c4b5a6978"), "utf8").trim().split("\n").at(-1)).stage, "done");
  const stageRow = run(["append", "--run", "0f1e2d3c4b5a6978", "--repo", "/tmp/demo-session-done", "--kind", "stage", "--stage", "done"], runs);
  assert.equal(stageRow.status, 1, "a stage row still refuses done: only the session row mirrors the state file's stage");
});

const RR = fileURLToPath(new URL("../../scripts/run-record.mjs", import.meta.url));
const rr = (args, env = {}) => spawnSync(process.execPath, [RR, ...args],
  { encoding: "utf8", env: { ...process.env, DEVCYCLE_RUNS_DIR: makeTempDir("run-record-help-"), ...env } });

test("a session row says whether a driver started the session, read from the drive token", () => {
  const rowFor = (token) => {
    const runs = makeTempDir("runs-");
    const repo = makeTempDir("run-record-driven-");
    const { DEVCYCLE_DRIVE_TOKEN: _inherited, ...env } = process.env;
    const r = spawnSync(process.execPath, [RR, "append", "--run", "0f1e2d3c4b5a6978", "--kind", "session", "--sessionId", "s", "--repo", repo],
      { encoding: "utf8", env: { ...env, DEVCYCLE_RUNS_DIR: runs, ...(token ? { DEVCYCLE_DRIVE_TOKEN: token } : {}) } });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(readFileSync(join(runs, repoSlug(repo), "0f1e2d3c4b5a6978.jsonl"), "utf8"));
  };
  assert.equal(rowFor(null).driven, false);
  assert.equal(rowFor("a-driven-session").driven, true);
});

test("#275: --help and append --help answer on stdout with exit 0", () => {
  const top = rr(["--help"]);
  assert.equal(top.status, 0, top.stderr);
  assert.match(top.stdout, /^usage: run-record\.mjs <new\|append\|workload>/);
  const dispatch = rr(["append", "--help", "--kind", "dispatch"]);
  assert.equal(dispatch.status, 0, dispatch.stderr);
  assert.match(dispatch.stdout, /^append --kind dispatch\n  required: .*--taskId\b.*\n  optional: /);
  assert.doesNotMatch(dispatch.stdout, /append --kind session/);
  assert.match(rr(["append", "--help", "--kind=session"]).stdout, /^append --kind session\n  required: --sessionId\n  optional: --driven --stage$/m);
  assert.match(rr(["append", "--help"]).stdout, /append --kind event\n/);
  const unknown = rr(["append", "--help", "--kind", "nope"]);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /unknown kind "nope"/);
});

test("#275: attributedBy user still fails, saying what the field means", () => {
  const r = rr(["append", "--run", "0123456789abcdef", "--kind", "event", "--event", "user-correction-at-gate", "--stage", "execution",
    "--culprit", "novel:x", "--attributedBy", "user", "--repo", makeTempDir("run-record-repo-")]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /"attributedBy" value "user" is not one of coordinator \| distillation — who chose the culprit slug: a user's gate correction is recorded as coordinator, which picks the slug \(references\/ledger\.md § A correction at a gate\)/);
});

test("run-record finds its schema under a plugin root whose path holds a space", (t) => {
  const root = join(makeTempDir("run-record-space-"), "plugin root");
  t.after(() => rmSync(dirname(root), { recursive: true, force: true }));
  for (const dir of ["scripts", "src"]) cpSync(join(REPO_ROOT, dir), join(root, dir), { recursive: true });
  mkdirSync(join(root, "data"), { recursive: true });
  mkdirSync(join(root, "references"), { recursive: true });
  copyFileSync(new URL("../../data/run-record.schema.json", import.meta.url), join(root, "data/run-record.schema.json"));
  copyFileSync(new URL("../../references/culprits.json", import.meta.url), join(root, "references/culprits.json"));
  const r = spawnSync(process.execPath, [join(root, "scripts/run-record.mjs"), "append", "--run", "0123456789abcdef", "--kind", "session",
    "--sessionId", "s", "--repo", makeTempDir("run-record-repo-")], { encoding: "utf8", env: { ...process.env, DEVCYCLE_RUNS_DIR: makeTempDir("run-record-space-runs-") } });
  assert.equal(r.status, 0, r.stderr);
});

// Planning telemetry kinds: agent-cost, plan-stats, and the event kind's `legs` field.
const AGENT_COST_ARGS = ["--kind", "agent-cost", "--stage", "planning", "--agentType", "devcycle:plan-drafter",
  "--agentId", "a27cbd72da7b3b62f", "--model", "claude-sonnet-5-5", "--role", "drafter",
  "--inputTokens", "1200", "--cacheWriteTokens", "3400", "--cacheReadTokens", "56000", "--outputTokens", "880",
  "--usd", "0.4125", "--turns", "7", "--explicitModel", "true", "--continuationOf", "0"];

test("append agent-cost round-trips integer, number and boolean fields and fills ts", () => {
  const runs = makeTempDir("runs-");
  const runId = newRun(runs, "/tmp/cost1");
  const r = run(["append", "--run", runId, "--repo", "/tmp/cost1", ...AGENT_COST_ARGS], runs);
  assert.strictEqual(r.status, 0, r.stderr);
  const row = lastLine("/tmp/cost1", runId);
  assert.strictEqual(row.kind, "agent-cost");
  assert.strictEqual(row.role, "drafter");
  assert.strictEqual(row.agentId, "a27cbd72da7b3b62f");
  assert.strictEqual(row.inputTokens, 1200);
  assert.strictEqual(row.cacheWriteTokens, 3400);
  assert.strictEqual(row.cacheReadTokens, 56000);
  assert.strictEqual(row.outputTokens, 880);
  assert.strictEqual(row.usd, 0.4125);
  assert.strictEqual(row.turns, 7);
  assert.strictEqual(row.explicitModel, true);
  assert.strictEqual(row.continuationOf, 0);
  assert.match(row.ts, /^\d{4}-\d\d-\d\dT/);
});

test("append agent-cost --usd null writes JSON null for an unpriced model", () => {
  const runs = makeTempDir("runs-");
  const runId = newRun(runs, "/tmp/cost2");
  const args = AGENT_COST_ARGS.map((a) => (a === "0.4125" ? "null" : a));
  const r = run(["append", "--run", runId, "--repo", "/tmp/cost2", ...args], runs);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(lastLine("/tmp/cost2", runId).usd, null);
});

test("append agent-cost refuses a role outside the enum and writes nothing", () => {
  const runs = makeTempDir("runs-");
  const runId = newRun(runs, "/tmp/cost3");
  const args = AGENT_COST_ARGS.map((a) => (a === "drafter" ? "bogus" : a));
  const r = run(["append", "--run", runId, "--repo", "/tmp/cost3", ...args], runs);
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /"role" value "bogus" is not one of/);
  assert.strictEqual(readFileSync(recordPath("/tmp/cost3", runId), "utf8").split("\n").filter(Boolean).length, 1);
});

test("append plan-stats round-trips counts, the fence share and a null review result", () => {
  const runs = makeTempDir("runs-");
  const runId = newRun(runs, "/tmp/stats1");
  const r = run(
    ["append", "--run", runId, "--repo", "/tmp/stats1", "--kind", "plan-stats", "--stage", "planning",
     "--specBytes", "9120", "--planBytes", "48211", "--fenceShare", "0.61", "--tasks", "8", "--waves", "4",
     "--strategy", "delegated", "--drafters", "3", "--subagentUsd", "null", "--specReview", "null"],
    runs
  );
  assert.strictEqual(r.status, 0, r.stderr);
  const row = lastLine("/tmp/stats1", runId);
  assert.strictEqual(row.kind, "plan-stats");
  assert.strictEqual(row.specBytes, 9120);
  assert.strictEqual(row.planBytes, 48211);
  assert.strictEqual(row.fenceShare, 0.61);
  assert.strictEqual(row.tasks, 8);
  assert.strictEqual(row.waves, 4);
  assert.strictEqual(row.strategy, "delegated");
  assert.strictEqual(row.drafters, 3);
  assert.strictEqual(row.subagentUsd, null);
  assert.strictEqual(row.specReview, null);
  assert.match(row.ts, /^\d{4}-\d\d-\d\dT/);
});

test("append event gate-ran carries the failing plan-check legs", () => {
  const runs = makeTempDir("runs-");
  const runId = newRun(runs, "/tmp/legs1");
  const r = run(
    ["append", "--run", runId, "--repo", "/tmp/legs1", "--kind", "event", "--event", "gate-ran",
     "--stage", "planning", "--result", "fail", "--legs", "blastRadius,authoredClaims"],
    runs
  );
  assert.strictEqual(r.status, 0, r.stderr);
  const row = lastLine("/tmp/legs1", runId);
  assert.strictEqual(row.result, "fail");
  assert.strictEqual(row.legs, "blastRadius,authoredClaims");
});

test("validateCulprit accepts plan-defect from the shipped vocabulary", () => {
  assert.deepEqual(validateCulprit("plan-defect"), []);
});

test("append agent-cost carries a measurement string beside a null usd, and refuses one with characters outside the pattern", () => {
  const runs = makeTempDir("runs-");
  const runId = newRun(runs, "/tmp/cost4");
  const args = [...AGENT_COST_ARGS.map((a) => (a === "0.4125" ? "null" : a)), "--measurement", "unpriced-model:claude-foo"];
  const ok = run(["append", "--run", runId, "--repo", "/tmp/cost4", ...args], runs);
  assert.strictEqual(ok.status, 0, ok.stderr);
  const row = lastLine("/tmp/cost4", runId);
  assert.strictEqual(row.usd, null);
  assert.strictEqual(row.measurement, "unpriced-model:claude-foo");
  const bad = run(["append", "--run", runId, "--repo", "/tmp/cost4", ...args.slice(0, -1), "bad value!"], runs);
  assert.notStrictEqual(bad.status, 0);
  assert.match(bad.stderr, /"measurement" does not match/);
});

test("append agent-cost carries a source-print count and a JSON map of read estimates", () => {
  const runs = makeTempDir("runs-");
  const runId = newRun(runs, "/tmp/cost5");
  const r = run(["append", "--run", runId, "--repo", "/tmp/cost5", ...AGENT_COST_ARGS,
    "--sourcePrints", "2", "--reads", '{"scripts/a.mjs":10,"/elsewhere/x.md":0}'], runs);
  assert.strictEqual(r.status, 0, r.stderr);
  const row = lastLine("/tmp/cost5", runId);
  assert.strictEqual(row.sourcePrints, 2);
  assert.deepEqual(row.reads, { "scripts/a.mjs": 10, "/elsewhere/x.md": 0 });
});

test("append agent-cost refuses reads that are not JSON, not an object, or not non-negative integers, and writes nothing", () => {
  const runs = makeTempDir("runs-");
  const runId = newRun(runs, "/tmp/cost6");
  for (const [reads, why] of [["nope", /--reads must be JSON, got "nope"/], ["[1]", /"reads" must be an object/],
    ['{"a.mjs":-1}', /"reads\.a\.mjs" must be >= 0, got -1/], ['{"a.mjs":1.5}', /"reads\.a\.mjs" must be an integer/]]) {
    const r = run(["append", "--run", runId, "--repo", "/tmp/cost6", ...AGENT_COST_ARGS, "--reads", reads], runs);
    assert.notStrictEqual(r.status, 0, reads);
    assert.match(r.stderr, why);
  }
  assert.strictEqual(readFileSync(recordPath("/tmp/cost6", runId), "utf8").split("\n").filter(Boolean).length, 1);
});

const SCHEMA = JSON.parse(readFileSync(join(REPO_ROOT, "data/run-record.schema.json"), "utf8"));
const GOLDEN = readFileSync(join(REPO_ROOT, "tests/fixtures/run-record.golden.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const SESSION_END = ["--kind", "session-end", "--sessionId", "s1", "--stage", "planning", "--rule", "cost", "--action", "reset",
  "--depth", "240000", "--carried", "1.25", "--resetCost", "1.98", "--resetCostSource", "fallback",
  "--closeOutUSD", "0.31", "--model", "claude-opus-5-5", "--compacted", "false"];

test("append writes a session-end row with typed numbers, a boolean and a stamped ts", () => {
  const runs = makeTempDir("runs-");
  const runId = newRun(runs, "/tmp/demo-se1");
  const r = run(["append", "--run", runId, "--repo", "/tmp/demo-se1", ...SESSION_END], runs);
  assert.strictEqual(r.status, 0, r.stderr);
  const { ts, ...row } = lastLine("/tmp/demo-se1", runId);
  assert.equal(typeof ts, "string");
  assert.deepEqual(row, {
    kind: "session-end", runId, sessionHash: hashSession("s1"), stage: "planning", rule: "cost", action: "reset",
    depth: 240000, carried: 1.25, resetCost: 1.98, resetCostSource: "fallback", closeOutUSD: 0.31, model: "claude-opus-5-5", compacted: false,
  });
});

test("append types a session-end row's optional turns and expectedCarry as numbers", () => {
  const runs = makeTempDir("runs-");
  const repo = "/tmp/demo-se3";
  const runId = newRun(runs, repo);
  const r = run(["append", "--run", runId, "--repo", repo, ...SESSION_END, "--endedStage", "brainstorm", "--turns", "41", "--expectedCarry", "0.39"], runs);
  assert.strictEqual(r.status, 0, r.stderr);
  const row = lastLine(repo, runId);
  assert.deepEqual([row.endedStage, row.turns, row.expectedCarry], ["brainstorm", 41, 0.39]);
});

test("append writes a reset-cost row and accepts null figures only where the schema admits them", () => {
  const runs = makeTempDir("runs-");
  const repo = "/tmp/demo-se2";
  const runId = newRun(runs, repo);
  const cost = run(["append", "--run", runId, "--repo", repo, "--kind", "reset-cost", "--sessionId", "s1", "--stage", "execution",
    "--startUpUSD", "0.42", "--restartDepth", "95407", "--model", "claude-opus-5-5", "--againstContinue", "true"], runs);
  assert.strictEqual(cost.status, 0, cost.stderr);
  const row = lastLine(repo, runId);
  assert.deepEqual([row.startUpUSD, row.restartDepth, row.againstContinue], [0.42, 95407, true]);

  const nulls = SESSION_END.slice();
  for (const flag of ["--depth", "--carried", "--resetCost", "--resetCostSource", "--closeOutUSD", "--model"]) nulls[nulls.indexOf(flag) + 1] = "null";
  const ended = run(["append", "--run", runId, "--repo", repo, ...nulls], runs);
  assert.strictEqual(ended.status, 0, ended.stderr);
  const endRow = lastLine(repo, runId);
  assert.deepEqual([endRow.depth, endRow.carried, endRow.resetCost, endRow.resetCostSource, endRow.closeOutUSD, endRow.model], [null, null, null, null, null, null]);

  const before = readFileSync(recordPath(repo, runId), "utf8");
  const bad = run(["append", "--run", runId, "--repo", repo, "--kind", "reset-cost", "--sessionId", "s1", "--stage", "execution",
    "--startUpUSD", "null", "--restartDepth", "95407", "--model", "claude-opus-5-5", "--againstContinue", "false"], runs);
  assert.notStrictEqual(bad.status, 0);
  assert.equal(readFileSync(recordPath(repo, runId), "utf8"), before);
});

test("session-end, reset-cost and the other model fields admit every id canonicalModelId reads, the Vertex date form included", () => {
  const vertex = "claude-opus-5-5@20261001";
  for (const [kind, key] of [["session-end", "model"], ["reset-cost", "model"], ["drive", "model"], ["agent-depth", "model"], ["agent-cost", "model"], ["agent-trace", "resolvedModel"], ["agent-trace", "requestedModel"]]) {
    const row = GOLDEN.find((o) => o.kind === kind);
    assert.deepEqual(validate({ ...row, [key]: vertex }, subSchemaFor(SCHEMA, kind)), [], `${kind}.${key}`);
  }
});

test("append rejects a session-end rule or action the schema does not permit", () => {
  const runs = makeTempDir("runs-");
  const repo = "/tmp/demo-se3";
  const runId = newRun(runs, repo);
  for (const [flag, value, field] of [["--rule", "guess", /rule/], ["--action", "stay", /action/]]) {
    const args = SESSION_END.slice();
    args[args.indexOf(flag) + 1] = value;
    const r = run(["append", "--run", runId, "--repo", repo, ...args], runs);
    assert.notStrictEqual(r.status, 0);
    assert.match(r.stderr, field);
  }
  assert.equal(readFileSync(recordPath(repo, runId), "utf8").trim().split("\n").length, 1);
});

test("drive and agent-trace rows accept the optional end-rule fields", slowTier(), () => {
  const drive = GOLDEN.find((o) => o.kind === "drive");
  const trace = GOLDEN.find((o) => o.kind === "agent-trace");
  const driveSub = subSchemaFor(SCHEMA, "drive");
  const traceSub = subSchemaFor(SCHEMA, "agent-trace");
  assert.deepEqual(validate({ ...drive, endRule: "ceiling" }, driveSub), []);
  assert.equal(validate({ ...drive, endRule: "cost" }, driveSub).length, 1);
  assert.deepEqual(validate({ ...trace, endRule: "cost", costBeforeFirstEdit: 0.12 }, traceSub), []);
  assert.deepEqual(validate({ ...trace, endRule: null, costBeforeFirstEdit: null }, traceSub), []);
  assert.equal(validate({ ...trace, costBeforeFirstEdit: -1 }, traceSub).length, 1);
});

test("append: research-verdict carries the verdict and the matched signal ids", () => {
  const runs = makeTempDir("runs-");
  const runId = newRun(runs, "/tmp/demo-research-verdict");
  const ev = (...extra) => run(["append", "--run", runId, "--repo", "/tmp/demo-research-verdict", "--kind", "event", "--stage", "brainstorm", "--event", ...extra], runs);
  const ok = ev("research-verdict", "--researchVerdict", "dispatched", "--signals", "prior-art,outside-fact");
  assert.strictEqual(ok.status, 0, ok.stderr);
  const line = lastLine("/tmp/demo-research-verdict", runId);
  assert.strictEqual(line.researchVerdict, "dispatched");
  assert.strictEqual(line.signals, "prior-art,outside-fact");
  assert.strictEqual(ev("research-verdict", "--researchVerdict", "skipped").status, 0);
  assert.strictEqual(ev("research-verdict", "--researchVerdict", "stopped", "--signals", "user-request").status, 0);
  assert.notStrictEqual(ev("research-verdict", "--researchVerdict", "accepted").status, 0);
  assert.notStrictEqual(ev("research-verdict", "--researchVerdict", "skipped", "--signals", "Prior Art").status, 0);
});

test("append: the retired research-offer and citation-check events are rejected", () => {
  const runs = makeTempDir("runs-");
  const runId = newRun(runs, "/tmp/demo-research-retired");
  const ev = (...extra) => run(["append", "--run", runId, "--repo", "/tmp/demo-research-retired", "--kind", "event", "--stage", "brainstorm", "--event", ...extra], runs);
  assert.notStrictEqual(ev("research-offer", "--researchVerdict", "skipped").status, 0);
  assert.notStrictEqual(ev("citation-check", "--result", "pass").status, 0);
});

test("runRows reads one run's record from the repo's runs dir, skipping a torn line, and nothing for no run", () => {
  const root = makeRepo();
  const prior = process.env.DEVCYCLE_RUNS_DIR;
  process.env.DEVCYCLE_RUNS_DIR = makeTempDir("run-rows-");
  try {
    const path = recordPath(gitToplevel(root), "0123456789abcdef");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '{"kind":"run","n":1}\n{"kind":"drive","n":2}\n{"kind":"dri');
    assert.deepEqual(runRows(root, "0123456789abcdef"), [{ kind: "run", n: 1 }, { kind: "drive", n: 2 }]);
    assert.deepEqual(runRows(root, "fedcba9876543210"), [], "a run with no record");
    assert.deepEqual(runRows(root, null), []);
    assert.deepEqual(runRows(root, undefined), []);
  } finally {
    if (prior === undefined) delete process.env.DEVCYCLE_RUNS_DIR;
    else process.env.DEVCYCLE_RUNS_DIR = prior;
  }
});

test("append --kind event spec-review carries specSource, and refuses an unknown source", () => {
  const runs = makeTempDir("runs-spec-source-");
  const runId = run(["new", "--plugin-version", "0.0.0", "--plugin-sha", "abcdef1"], runs).stdout.trim();
  const ok = run(["append", "--run", runId, "--kind", "event", "--event", "spec-review",
    "--stage", "brainstorm", "--result", "pass", "--specSource", "ticket"], runs);
  assert.strictEqual(ok.status, 0, ok.stderr);
  const row = readFileSync(recordPath(gitToplevel(process.cwd()), runId), "utf8")
    .split("\n").filter(Boolean).map(JSON.parse).find((o) => o.event === "spec-review");
  assert.deepStrictEqual([row.result, row.specSource], ["pass", "ticket"]);
  const bad = run(["append", "--run", runId, "--kind", "event", "--event", "spec-review",
    "--stage", "brainstorm", "--result", "pass", "--specSource", "email"], runs);
  assert.notStrictEqual(bad.status, 0);
  assert.match(bad.stderr, /specSource/);
});

test("append --kind session records the stage a resume names, and refuses one outside the enum", () => {
  const runs = makeTempDir("runs-session-stage-");
  const runId = run(["new", "--plugin-version", "0.0.0", "--plugin-sha", "abcdef1"], runs).stdout.trim();
  const ok = run(["append", "--run", runId, "--kind", "session", "--sessionId", "s-1", "--stage", "execution"], runs);
  assert.strictEqual(ok.status, 0, ok.stderr);
  const row = readFileSync(recordPath(gitToplevel(process.cwd()), runId), "utf8")
    .split("\n").filter(Boolean).map(JSON.parse).filter((o) => o.kind === "session").at(-1);
  assert.strictEqual(row.stage, "execution");
  const bad = run(["append", "--run", runId, "--kind", "session", "--sessionId", "s-2", "--stage", "lunch"], runs);
  assert.notStrictEqual(bad.status, 0);
});

// --- #683: the size is the calling checkout's own diff, in the shared record ---

const gitIn = (cwd, ...args) => {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const lastRow = (root, runId, kind) => readFileSync(recordPath(root, runId), "utf8").trim().split("\n")
  .map((l) => JSON.parse(l)).filter((o) => o.kind === kind).at(-1);
const WORKLOAD = ["workload", "--run", "0f1e2d3c4b5a6978", "--requestKind", "bug", "--base"];

// A main checkout and a linked worktree one commit (one file) ahead of it.
function repoWithWorktree() {
  const main = makeRepo();
  const base = gitIn(main, "rev-parse", "HEAD");
  const linked = join(makeTempDir("rr-linked-"), "wt");
  gitIn(main, "worktree", "add", "-q", "-b", "topic", linked);
  writeFileSync(join(linked, "own.txt"), "one\ntwo\n");
  gitIn(linked, "add", "own.txt");
  gitIn(linked, "commit", "-q", "-m", "own work");
  return { main, linked, base };
}

test("workload in a linked worktree measures that worktree and writes to the shared record (#683)", () => {
  const { main, linked, base } = repoWithWorktree();
  const r = run([...WORKLOAD, base], makeTempDir("runs-"), { cwd: linked });
  assert.strictEqual(r.status, 0, r.stderr);
  const row = lastRow(gitToplevel(main), "0f1e2d3c4b5a6978", "workload");
  assert.strictEqual(row.filesChanged, 1);
  assert.strictEqual(row.insertions, 2);
  assert.strictEqual(row.baseCommit, base);
});

test("new records the repo's linked worktrees beside its run records (#890)", () => {
  const { main } = repoWithWorktree();
  const r = run(["new", "--plugin-version", "0.0.0", "--plugin-sha", "abc1234"], makeTempDir("runs-"), { cwd: main });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /^[0-9a-f]{16}\n$/);
  const linked = worktreeRoots(main).filter((root) => root !== gitToplevel(main));
  assert.strictEqual(linked.length, 1);
  assert.deepStrictEqual(recordedWorktrees(main), linked);
});

test("workload with an explicit --repo measures and records in that checkout", () => {
  const { main, linked, base } = repoWithWorktree();
  const r = run([...WORKLOAD, base, "--repo", main], makeTempDir("runs-"), { cwd: linked });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(lastRow(main, "0f1e2d3c4b5a6978", "workload").filesChanged, 0);
});

test("workload records the merge-base as its base commit, in full, when the base has moved on", () => {
  const { main, linked, base } = repoWithWorktree();
  gitIn(main, "commit", "-q", "--allow-empty", "-m", "main moves on");
  const r = run([...WORKLOAD, "main"], makeTempDir("runs-"), { cwd: linked });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(lastRow(gitToplevel(main), "0f1e2d3c4b5a6978", "workload").baseCommit, base);
});

// --- #689: the conditions `new` records ---

const assistant = (over = {}, model = "claude-opus-5-6") => ({ type: "assistant", isSidechain: false, version: "2.1.357", effort: "high",
  message: { model, usage: { input_tokens: 1 } }, ...over });

// Runs `new` in a fresh repo as a session whose transcript holds `records` (null: no transcript file).
function mintIn(records, env = {}) {
  const repo = makeRepo();
  const projects = makeTempDir("rr-projects-");
  const dir = join(projects, platform.projectSlug(repo));
  mkdirSync(dir);
  if (records) writeFileSync(join(dir, `${SESSION_ID}.jsonl`), records.map((o) => JSON.stringify(o)).join("\n") + "\n");
  const r = run(["new", "--plugin-version", "0.13.0", "--plugin-sha", "ded29c6"], makeTempDir("runs-"),
    { cwd: repo, env: { CLAUDE_CODE_SESSION_ID: SESSION_ID, CLAUDE_DOCTOR_PROJECTS: projects, ...env } });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /^[0-9a-f]{16}\n$/, "the run id is the only stdout");
  const { claudeCodeVersion, sessionModel, sessionEffort, baseCommit } = lastRow(gitToplevel(repo), r.stdout.trim(), "run");
  assert.strictEqual(baseCommit, gitIn(repo, "rev-parse", "HEAD"));
  return [claudeCodeVersion, sessionModel, sessionEffort];
}

test("new records the version, model and effort of the latest main-thread assistant record", () => {
  assert.deepStrictEqual(mintIn([
    assistant({ version: "2.1.300", effort: "low" }, "claude-sonnet-5-6"),
    assistant({}, "us.anthropic.claude-opus-5-6-v1:0"),
    assistant({ isSidechain: true, version: "2.1.1", effort: "max" }, "claude-haiku-5-5"),
    assistant({ version: "2.1.2", effort: undefined }, "<synthetic>"),
    { type: "user", version: "2.1.3" },
  ]), ["2.1.357", "claude-opus-5-6", "high"]);
});

test("new takes the effort from CLAUDE_EFFORT when the record has none", () => {
  assert.deepStrictEqual(mintIn([assistant({ effort: undefined })], { CLAUDE_EFFORT: "xhigh" }), ["2.1.357", "claude-opus-5-6", "xhigh"]);
});

test("new records unknown for a condition it cannot read or whose form is not the expected one", () => {
  const nothing = ["unknown", "unknown", "unknown"];
  assert.deepStrictEqual(mintIn(null), nothing, "no transcript");
  assert.deepStrictEqual(mintIn([assistant()], { CLAUDE_CODE_SESSION_ID: "" }), nothing, "no session id");
  assert.deepStrictEqual(mintIn([{ type: "user" }]), nothing, "no assistant record");
  assert.deepStrictEqual(mintIn([assistant({ version: "next", effort: "extreme" }, "arn:aws:bedrock:eu-west-1:123456789012:application-inference-profile/acme")]), nothing);
  assert.deepStrictEqual(mintIn([assistant({}, "claude-acme-prod")]), ["2.1.357", "unknown", "high"], "a deployment name is no model id");
});

test("new --repo takes the base commit from that checkout, not the one it is called from", () => {
  const [repo, caller] = [makeRepo(), makeRepo()];
  gitIn(repo, "commit", "-q", "--allow-empty", "-m", "only here");
  const r = run(["new", "--repo", repo, "--plugin-version", "0.13.0", "--plugin-sha", "ded29c6"],
    makeTempDir("runs-"), { cwd: caller });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(lastRow(repo, r.stdout.trim(), "run").baseCommit, gitIn(repo, "rev-parse", "HEAD"));
});

test("the schema's model pattern and effort list match the ones new writes by", () => {
  const { properties } = subSchemaFor(JSON.parse(readFileSync(join(REPO_ROOT, "data/run-record.schema.json"), "utf8")), "run");
  const [, plain] = readFileSync(join(REPO_ROOT, "scripts/run-conditions.mjs"), "utf8").match(/PLAIN_MODEL_RE = \/\^(.+)\$\/;/);
  assert.strictEqual(properties.sessionModel.pattern, `^(unknown|${plain})$`);
  assert.deepStrictEqual(properties.sessionEffort.enum, [...EFFORT_LEVELS, "unknown"]);
});

test("new outside a git repository records an unknown base commit", () => {
  const dir = makeTempDir("rr-no-repo-");
  const r = run(["new", "--plugin-version", "0.13.0", "--plugin-sha", "ded29c6"], makeTempDir("runs-"), { cwd: dir });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(lastRow(gitToplevel(dir), r.stdout.trim(), "run").baseCommit, "unknown");
});

// --- #689: the upfront size ---

test("append --kind triage records both size estimates and refuses an undeclared band", () => {
  const runs = makeTempDir("runs-");
  const triage = (...bands) => run(["append", "--run", "0f1e2d3c4b5a6978", "--repo", "/tmp/demo-bands", "--kind", "triage",
    "--requestKind", "bug", "--entryStage", "planning", ...bands], runs);
  assert.strictEqual(triage("--expectedFiles", "3-10", "--expectedPackages", "1").status, 0);
  const row = lastRow("/tmp/demo-bands", "0f1e2d3c4b5a6978", "triage");
  assert.deepStrictEqual([row.expectedFiles, row.expectedPackages], ["3-10", "1"]);
  const refused = triage("--expectedFiles", "5");
  assert.strictEqual(refused.status, 1);
  assert.match(refused.stderr, /"expectedFiles" value "5" is not one of 1-2 \| 3-10 \| 11-30 \| 31\+ \| unknown/);
});

test("run, triage and workload rows written before these fields stay valid", () => {
  const schema = JSON.parse(readFileSync(join(REPO_ROOT, "data/run-record.schema.json"), "utf8"));
  const NEW_FIELDS = ["claudeCodeVersion", "sessionModel", "sessionEffort", "baseCommit", "expectedFiles", "expectedPackages"];
  for (const kind of ["run", "triage", "workload"]) {
    const golden = GOLDEN.find((o) => o.kind === kind);
    const old = Object.fromEntries(Object.entries(golden).filter(([field]) => !NEW_FIELDS.includes(field)));
    assert.notDeepStrictEqual(old, golden, `the golden ${kind} row carries a new field`);
    assert.deepStrictEqual(validate(old, subSchemaFor(schema, kind)), []);
  }
});

// Every numeric field of every kind append can write, read off the schema so a new one is covered.
const NUMERIC_FIELDS = JSON.parse(readFileSync(join(REPO_ROOT, "data/run-record.schema.json"), "utf8")).oneOf
  .map((s) => ({
    kind: s.properties.kind.const,
    fields: Object.entries(s.properties).filter(([, prop]) => [prop.type].flat().some((t) => t === "integer" || t === "number")).map(([field]) => field),
  }))
  .filter(({ fields }) => fields.length);
const appendWith = (kind, fields, value, runs) =>
  run(["append", "--run", "0f1e2d3c4b5a6978", "--repo", "/tmp/demo-numeric", "--kind", kind, ...fields.flatMap((f) => [`--${f}`, value])], runs);

test("append coerces every field the schema types as integer or number", () => {
  assert.ok(NUMERIC_FIELDS.length > 5, "the schema lists no numeric fields");
  const runs = makeTempDir("runs-");
  for (const { kind, fields } of NUMERIC_FIELDS)
    assert.doesNotMatch(appendWith(kind, fields, "1", runs).stderr, /must be (an integer|a number)/, kind);
});

test("append refuses a blank or non-numeric value for every numeric field, naming the field, and writes no row", () => {
  const runs = makeTempDir("runs-");
  for (const { kind, fields } of NUMERIC_FIELDS)
    for (const value of ["", " ", "abc"]) {
      const r = appendWith(kind, fields, value, runs);
      assert.strictEqual(r.status, 1, `${kind} ${JSON.stringify(value)}`);
      const named = value === "abc" ? (f) => new RegExp(`"${f}" must be (an integer|a number)`) : (f) => new RegExp(`blank value for .*--${f}\\b`);
      for (const field of fields) assert.match(r.stderr, named(field), `${kind} ${JSON.stringify(value)}`);
    }
  assert.ok(!existsSync(recordPath("/tmp/demo-numeric", "0f1e2d3c4b5a6978")));
});

test("append refuses a blank count on an otherwise valid row", () => {
  const runs = makeTempDir("runs-");
  const depth = (...counts) => run(["append", "--run", "0f1e2d3c4b5a6978", "--repo", "/tmp/demo-blank", "--kind", "agent-depth",
    "--stage", "execution", "--agentType", "x", "--model", "m", "--depth", "ok", ...counts], runs);
  const blank = depth("--tokens", "", "--toolUses", " ", "--durationMs", "");
  assert.strictEqual(blank.status, 1);
  assert.match(blank.stderr, /blank value for --tokens, --toolUses, --durationMs/);
  assert.ok(!existsSync(recordPath("/tmp/demo-blank", "0f1e2d3c4b5a6978")));
  assert.strictEqual(depth("--tokens", "0", "--toolUses", "0", "--durationMs", "0").status, 0, "a measured zero is still a value");
});

test("workload refuses a blank task or wave count, and still reads an omitted one as 0", () => {
  const runs = makeTempDir("runs-");
  const repo = makeRepo();
  const workload = (...counts) => run(["workload", "--run", "0f1e2d3c4b5a6978", "--repo", repo, "--base", "HEAD", "--requestKind", "bug", ...counts], runs);
  const blank = workload("--planned-task-count", "", "--wave-count", " ");
  assert.strictEqual(blank.status, 1);
  assert.match(blank.stderr, /blank value for --planned-task-count, --wave-count/);
  assert.strictEqual(workload().status, 0);
  const row = lastRow(repo, "0f1e2d3c4b5a6978", "workload");
  assert.deepStrictEqual([row.plannedTaskCount, row.waveCount], [0, 0]);
});

test("importing run-record.mjs does not load the transcript reader", () => {
  const script = `const { registerHooks } = await import("node:module");
    const seen = []; registerHooks({ load: (url, ctx, next) => { seen.push(url); return next(url, ctx); } });
    await import(${JSON.stringify(new URL("../../scripts/run-record.mjs", import.meta.url).href)});
    console.log(seen.filter((u) => /run-conditions|depth-probe/.test(u)).length, seen.length > 1);`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
  assert.strictEqual(r.stdout.trim(), "0 true", r.stderr);
});

const FINDINGS_SCHEMA = subSchemaFor(JSON.parse(readFileSync(join(REPO_ROOT, "data/run-record.schema.json"), "utf8")), "findings") ?? { properties: {} };
const findingsErrors = (over) => validate({ kind: "findings", runId: "0f1e2d3c4b5a6978", caughtAt: "task-review", round: 1, counts: {}, ts: "2026-12-30T10:00:00Z", ...over }, FINDINGS_SCHEMA);

test("a findings row holds counts per severity and outcome, and an empty count is a pass that found nothing (#691)", () => {
  assert.deepEqual(FINDINGS_SCHEMA.properties.caughtAt?.enum, [...CAUGHT_AT]);
  assert.deepEqual(findingsErrors({}), []);
  for (const severity of SEVERITIES) for (const outcome of FINDING_OUTCOMES) assert.deepEqual(findingsErrors({ counts: { [`${severity}-${outcome}`]: 2 } }), []);
});

test("a findings row with null counts is a pass that could not be derived, and counts stay an object or null (#691)", () => {
  assert.deepEqual(findingsErrors({ counts: null }), []);
  assert.match(findingsErrors({ counts: "the findings file is gone" }).join(), /"counts" must be an object/);
  assert.match(findingsErrors({ counts: undefined }).join(), /missing required field "counts"/);
});

test("a findings row takes no text: not as a count's key, not as its value, not as a field (#691)", () => {
  assert.match(findingsErrors({ counts: { "the export button is broken": 1 } }).join(), /"counts" key "the export button is broken" does not match/);
  assert.match(findingsErrors({ counts: { "high-fixed": "src/a.js" } }).join(), /"counts\.high-fixed" must be an integer/);
  assert.match(findingsErrors({ counts: { "high-fixed": 0 } }).join(), /must be >= 1/);
  assert.match(findingsErrors({ claim: "leaks" }).join(), /"claim" is not declared/);
  assert.match(findingsErrors({ task: "see src/a.js" }).join(), /"task" does not match/);
});
