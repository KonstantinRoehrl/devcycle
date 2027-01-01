// scripts/stage-entry.mjs: each stage's entry and re-entry note, read from references/stages.json.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import platform from "../../workflows/lib/platform.js";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { writeInto } from "./helpers.mjs";
import { loadStages, stageEntry, entryLines } from "../../scripts/stage-entry.mjs";
import { PLUGIN_ROOT } from "../../src/core/plugin-root.mjs";

const stageEnum = () =>
  readFileSync(join(PLUGIN_ROOT, "commands/cycle.md"), "utf8").match(/stage:\s*<([a-z|-]+)>/)[1].split("|");

test("the shipped table has an entry for every stage in the enum except done", () => {
  const keys = Object.keys(loadStages()).sort();
  assert.deepEqual(keys, stageEnum().filter((s) => s !== "done").sort());
});

test("a playbook entry prints as an absolute path that exists, with an empty note shown as none", () => {
  const e = stageEntry("planning");
  assert.ok(e.entry.endsWith("playbooks/planning-waves.md"), e.entry);
  assert.ok(existsSync(e.entry), e.entry);
  assert.deepEqual(entryLines(e), [`entry: ${e.entry}`, "note: none"]);
});

test("a skill entry prints verbatim and a surface path in the note prints absolute", () => {
  const e = stageEntry("brainstorm");
  assert.equal(e.entry, "superpowers:brainstorming");
  assert.ok(e.note.includes(platform.toPosixPath(join(PLUGIN_ROOT, "references/brainstorm-notes.md"))), e.note);
});

test("a surface path in a note prints absolute whatever its name's case or punctuation", () => {
  const dir = makeTempDir("stage-entry-");
  try {
    const path = writeInto(dir, "stages.json", JSON.stringify({ planning: { entry: "playbooks/planning-waves.md", note: "see references/README.md first" } }));
    assert.equal(stageEntry("planning", { path, root: "/plugin" }).note, `see ${platform.toPosixPath(join("/plugin", "references/README.md"))} first`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an unknown stage, and done, have no entry", () => {
  assert.throws(() => stageEntry("nope"), /no entry for stage "nope"/);
  assert.throws(() => stageEntry("done"), /no entry for stage "done"/);
});

test("a missing, malformed, or mis-shaped table throws with its reason", () => {
  const dir = makeTempDir("stage-entry-");
  try {
    assert.throws(() => loadStages(join(dir, "absent.json")), /cannot read/);
    const bad = writeInto(dir, "bad.json", "{ not json");
    assert.throws(() => loadStages(bad), /is not valid JSON/);
    const arr = writeInto(dir, "arr.json", "[]");
    assert.throws(() => loadStages(arr), /must be a JSON object/);
    const entry = writeInto(dir, "entry.json", JSON.stringify({ planning: { entry: "planning-waves.md", note: "" } }));
    assert.throws(() => loadStages(entry), /"planning"\.entry must be playbooks\/<file>\.md or superpowers:<skill>/);
    const note = writeInto(dir, "note.json", JSON.stringify({ planning: { entry: "playbooks/planning-waves.md" } }));
    assert.throws(() => loadStages(note), /"planning"\.note must be a string/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const CLI = fileURLToPath(new URL("../../scripts/stage-entry.mjs", import.meta.url));

test("CLI: prints the entry and note for a stage, and exits 1 with the reason otherwise", () => {
  // A directory of its own: `execution` is judged on the state file under it, and a checkout may hold a live one.
  const ok = spawnSync(process.execPath, [CLI, "execution"], { cwd: makeTempDir("stage-entry-cli-"), encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /^entry: .*playbooks\/executing-waves\.md\nnote: resume each task/m);
  const unknown = spawnSync(process.execPath, [CLI, "nope"], { encoding: "utf8" });
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /stage-entry: no entry for stage "nope"/);
  const none = spawnSync(process.execPath, [CLI], { encoding: "utf8" });
  assert.equal(none.status, 1);
  assert.match(none.stderr, /usage: stage-entry\.mjs <stage>/);
});

const runCli = (args, cwd) =>
  spawnSync(process.execPath, [join(PLUGIN_ROOT, "scripts/stage-entry.mjs"), ...args], { cwd, encoding: "utf8" });
const sha8 = (text) => createHash("sha256").update(text).digest("hex").slice(0, 8);
function cycleWithSpec(specRow) {
  const dir = makeTempDir("stage-entry-gate-");
  writeInto(dir, "docs/spec.md", "# Spec\n");
  writeInto(dir, ".devcycle/state.md", `# devcycle state\n- format: 2\n- stage: planning\n- spec: ${specRow}\n`);
  return dir;
}

test("planning is refused while the spec has no approval", () => {
  const dir = cycleWithSpec("docs/spec.md");
  try {
    const r = runCli(["planning"], dir);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /^stage-entry: planning needs an approved spec/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("planning is entered once the spec row records the spec's current hash", () => {
  const dir = cycleWithSpec(`docs/spec.md (spec approved ${sha8("# Spec\n")})`);
  try {
    const r = runCli(["planning"], dir);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^entry: .*playbooks\/planning-waves\.md$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an approval goes stale when the spec changes after it", () => {
  const dir = cycleWithSpec(`docs/spec.md (spec approved ${sha8("# Spec\n")})`);
  try {
    writeInto(dir, "docs/spec.md", "# Spec, edited after approval\n");
    assert.equal(runCli(["planning"], dir).status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("spec: none, another stage, or no state file enters planning ungated", () => {
  const none = cycleWithSpec("none");
  const unapproved = cycleWithSpec("docs/spec.md");
  const bare = makeTempDir("stage-entry-bare-");
  try {
    assert.equal(runCli(["planning"], none).status, 0);
    assert.equal(runCli(["execution"], unapproved).status, 0);
    assert.equal(runCli(["planning"], bare).status, 0);
  } finally {
    for (const d of [none, unapproved, bare]) rmSync(d, { recursive: true, force: true });
  }
});

test("--state names the state file the gate reads, and an unreadable one is refused", () => {
  const dir = cycleWithSpec("docs/spec.md");
  const elsewhere = makeTempDir("stage-entry-cwd-");
  try {
    const state = join(dir, ".devcycle/state.md");
    assert.equal(runCli(["planning", "--state", state], elsewhere).status, 1);
    const unreadable = join(dir, ".devcycle/dir-state.md");
    mkdirSync(unreadable);
    const r = runCli(["planning", "--state", unreadable], elsewhere);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^stage-entry: cannot read /m);
  } finally {
    for (const d of [dir, elsewhere]) rmSync(d, { recursive: true, force: true });
  }
});

test("a spec row naming a path with a malformed approval, or a missing spec, is refused", () => {
  const malformed = cycleWithSpec("docs/spec.md (spec approved xyz)");
  const missing = cycleWithSpec(`docs/gone.md (spec approved ${sha8("# Spec\n")})`);
  try {
    assert.equal(runCli(["planning"], malformed).status, 1);
    assert.equal(runCli(["planning"], missing).status, 1);
  } finally {
    for (const d of [malformed, missing]) rmSync(d, { recursive: true, force: true });
  }
});

const DELEGATED = '- delegated: triage, brainstorm — "Judge for yourself, including approval of the spec."';
const WITHDRAWN = "- delegated: withdrawn 2026-12-27T20:00:00Z";
const delegatedAt = (stage, rows, spec = "docs/spec.md") => {
  const dir = makeTempDir("stage-entry-delegated-");
  writeInto(dir, "docs/spec.md", "# Spec\n");
  writeInto(dir, "docs/plan.md", "# Plan\n");
  writeInto(dir, ".devcycle/state.md", ["# devcycle state", `- stage: ${stage}`, `- spec: ${spec}`, "- plan: docs/plan.md", ...rows, ""].join("\n"));
  return dir;
};

test("a delegated cycle is refused the short path until the delegation is withdrawn (#722)", () => {
  for (const [rows, status] of [[[DELEGATED], 1], [["- delegated: triage"], 1], [[WITHDRAWN], 0], [[], 0]]) {
    const r = runCli(["fast-path"], delegatedAt("scoping", rows));
    assert.equal(r.status, status, r.stderr + r.stdout);
    if (status) assert.match(r.stderr, /^stage-entry: a delegated cycle takes no short path/m);
  }
});

test("a cycle enters execution only on the user's plan approval, and one with no plan is not asked (#722, #833)", () => {
  assert.match(runCli(["execution"], delegatedAt("execution", [])).stderr, /^stage-entry: approval needed: the user has not approved the plan/m);
  const plain = runCli(["execution"], delegatedAt("execution", [`- plan-approved: ${sha8("# Plan\n")}`]));
  assert.equal(plain.status, 0, plain.stderr);
  const planless = delegatedAt("execution", []);
  const state = join(planless, ".devcycle/state.md");
  writeFileSync(state, readFileSync(state, "utf8").replace("- plan: docs/plan.md", "- plan: none"));
  assert.equal(runCli(["execution"], planless).status, 0);
  const spec = `docs/spec.md (spec approved ${sha8("# Spec\n")} by agent)`;
  assert.match(runCli(["execution"], delegatedAt("execution", [DELEGATED], spec)).stderr, /^stage-entry: approval needed: the user has not approved the plan/m);
  const r = runCli(["execution"], delegatedAt("execution", [DELEGATED, `- plan-approved: ${sha8("# Plan\n")}`], spec));
  assert.equal(r.status, 0, r.stderr);
});

test("the planning refusal names the agent's call only while a delegated brainstorm is open (#722)", () => {
  assert.match(runCli(["planning"], delegatedAt("brainstorm", [DELEGATED])).stderr, /approve --delegated/);
  for (const dir of [delegatedAt("planning", [DELEGATED]), delegatedAt("brainstorm", [WITHDRAWN]), delegatedAt("brainstorm", [])]) {
    const r = runCli(["planning"], dir);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /ask for approval, then run spec-claims\.mjs approve$/m);
  }
});

// What a refusal over a missing spec tells the session to do: write it, name it on the row, approve it.
function applySpecRemedy(dir, ...form) {
  const state = join(dir, ".devcycle/state.md");
  writeFileSync(state, readFileSync(state, "utf8").replace("- spec: none", "- spec: docs/spec.md"));
  const r = spawnSync(process.execPath, [join(PLUGIN_ROOT, "src/plan/spec-claims.mjs"), "approve", "--spec", "docs/spec.md", "--state", ".devcycle/state.md", ...form],
    { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
}

test("a delegated cycle does not enter planning on a spec row naming none, and the named remedy works (#722)", () => {
  for (const [row, form] of [[DELEGATED, ["--delegated"]], [WITHDRAWN, []]]) {
    const dir = delegatedAt("brainstorm", [row], "none");
    const state = join(dir, ".devcycle/state.md");
    writeFileSync(state, readFileSync(state, "utf8").replace("- plan: docs/plan.md", "- plan: none"));
    const r = runCli(["planning"], dir);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /spec: row names none.*write the design document/);
    assert.equal(r.stderr.includes("approve --delegated"), form.length > 0, r.stderr);
    applySpecRemedy(dir, ...form);
    const after = runCli(["planning"], dir);
    assert.equal(after.status, 0, after.stderr);
  }
});

test("a delegated cycle that reached execution with no spec is told a remedy that works (#722)", () => {
  for (const row of [DELEGATED, WITHDRAWN]) {
    const dir = delegatedAt("planning", [row, `- plan-approved: ${sha8("# Plan\n")}`], "none");
    const r = runCli(["execution"], dir);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /^stage-entry: approval needed: the spec: row names none.*write the design document/m);
    applySpecRemedy(dir);
    const after = runCli(["execution"], dir);
    assert.equal(after.status, 0, after.stderr);
  }
});
