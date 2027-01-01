// The slices a learn plan lists beside its sessions, and what it says about the run itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { observationsDir, planCorpus, writeCheckpoint } from "../../scripts/dream.mjs";
import { gitToplevel } from "../../src/core/git-identity.mjs";
import { recordPath } from "../../src/core/run-store.mjs";
import platform from "../../workflows/lib/platform.js";
import { makeRepo, sh } from "./helpers.mjs";

const SCRIPT = fileURLToPath(new URL("../../scripts/dream.mjs", import.meta.url));
const put = (file, text) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};

// A repo with a linked worktree, and a Claude Code home holding one session and the repo's memory store.
function setup() {
  const main = realpathSync(makeRepo());
  const linked = join(realpathSync(makeTempDir("slices-linked-")), "wt");
  sh("git", ["worktree", "add", "-q", "-b", "topic", linked], { cwd: main });
  const config = makeTempDir("slices-config-");
  const project = join(config, "projects", platform.projectSlug(main));
  put(join(project, "s1.jsonl"), `${JSON.stringify({ cwd: main, timestamp: "2026-08-10T00:00:00Z", type: "user", message: { role: "user", content: "hi" } })}\n`);
  return { main, linked, config, memory: join(project, "memory"), runs: makeTempDir("slices-runs-") };
}

const dream = (s, args, cwd = s.main) => {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8", cwd,
    env: { ...process.env, CLAUDE_DREAM_PROJECTS: "", CLAUDE_CONFIG_DIR: s.config, DEVCYCLE_RUNS_DIR: s.runs },
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};
const plan = (s, { since = null, cwd = s.main } = {}) => {
  writeCheckpoint(cwd, { lastDreamedThrough: since, lastArtifact: null });
  return dream(s, ["--plan"], cwd);
};

const note = (s, name, text, written) => {
  put(join(s.memory, name), text);
  utimesSync(join(s.memory, name), new Date(written), new Date(written));
};

test("a memory store that changed since the checkpoint is a new slice of the changed notes (#797)", () => {
  const s = setup();
  note(s, "old.md", "old\n", "2026-08-01T00:00:00Z");
  note(s, "new.md", "new\n", "2026-08-09T00:00:00Z");
  note(s, "notes.txt", "no note\n", "2026-08-09T00:00:00Z");
  const first = plan(s, { since: "2026-08-05T00:00:00Z" }).memory;
  assert.deepEqual(first?.files, ["new.md"]);
  assert.match(first.slice, /^memory@4-[0-9a-f]{8}$/);
  assert.deepEqual(plan(s, { since: "2026-08-05T00:00:00Z" }).memory, first, "an unchanged store keeps its slice");

  note(s, "new.md", "now\n", "2026-08-09T00:00:00Z");
  assert.notEqual(plan(s, { since: "2026-08-05T00:00:00Z" }).memory.slice, first.slice, "the same size with other content is another slice");
  assert.deepEqual(plan(s).memory.files, ["new.md", "old.md"], "without a checkpoint every note is in");
  assert.equal(plan(s, { since: "2026-08-10T00:00:00Z" }).memory, null, "no changed note, no slice");
});

test("a plan made in a linked worktree reads the repo's memory store and run records", () => {
  const s = setup();
  note(s, "a.md", "a\n", "2026-08-09T00:00:00Z");
  process.env.DEVCYCLE_RUNS_DIR = s.runs;
  put(recordPath(gitToplevel(s.main), "0".repeat(16)),
    `${JSON.stringify({ kind: "event", runId: "0".repeat(16), event: "gate-fail", stage: "execution", culprit: "friction:x", ts: "2026-08-09T00:00:00Z" })}\n`);
  const m = plan(s, { cwd: s.linked });
  assert.equal(platform.projectSlug(m.memoryDir), platform.projectSlug(s.memory));
  assert.deepEqual(m.memory.files, ["a.md"]);
  assert.deepEqual([m.journal.empty, m.journal.runs], [false, 1]);
  assert.equal(dream(s, ["--journal-events"], s.linked).events.length, 1);
});

const archive = (checkout, name, { ledger, evidence = {} } = {}) => {
  const dir = join(checkout, ".devcycle", name);
  mkdirSync(dir, { recursive: true });
  if (ledger) put(join(dir, "ledger.md"), ledger);
  for (const [file, text] of Object.entries(evidence)) put(join(dir, "evidence", file), text);
};

test("an archive keeps its id when another one of its day sorts before it, and the other has its own (#797)", () => {
  const s = setup();
  archive(s.main, "archive-2026-08-02-m", { ledger: "m\n" });
  const [before] = plan(s).archives;
  archive(s.main, "archive-2026-08-02-a", { ledger: "a\n" });
  const after = plan(s).archives;
  assert.deepEqual(after.map((a) => a.index), [1, 2]);
  assert.equal(after[1].id, before.id);
  assert.notEqual(after[0].id, before.id);
});

test("archives that differ only in their evidence, with no ledger, are told apart", () => {
  const s = setup();
  archive(s.main, "archive-2026-08-02-a", { evidence: { "1-before.txt": "x" } });
  archive(s.main, "archive-2026-08-02-b", { evidence: { "1-before.txt": "xy" } });
  const found = plan(s).archives;
  assert.equal(new Set(found.map((a) => a.id)).size, 2);
  assert.deepEqual(found.map((a) => a.ledger), [null, null]);
});

// What the learn playbook tells a reader: number `index` of the directories `glob` matches under `checkout`,
// in byte order. Nothing else of the archive's name is known.
const directoryOf = ({ checkout, glob, index }) => {
  const prefix = basename(glob ?? "").replace(/\*$/, "");
  const names = readdirSync(join(checkout, ".devcycle"), { withFileTypes: true })
    .filter((e) => prefix && e.isDirectory() && e.name.startsWith(prefix)).map((e) => e.name)
    .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  return names[index - 1] === undefined ? null : join(checkout, ".devcycle", names[index - 1]);
};
const read = (entry) => {
  const dir = directoryOf(entry);
  if (!dir) return null;
  const ledger = join(dir, "ledger.md");
  const evidence = join(dir, "evidence");
  return {
    ledger: existsSync(ledger) ? readFileSync(ledger, "utf8") : null,
    evidence: existsSync(evidence) ? readdirSync(evidence).sort() : [],
  };
};

test("every archive of a day is found as its own directory, with a ledger or without", () => {
  const s = setup();
  archive(s.main, "archive-2026-08-02-B", { ledger: "B\n" });
  archive(s.main, "archive-2026-08-02-a", { evidence: { "a.txt": "a" } });
  archive(s.main, "archive-2026-08-02-c", { ledger: "c\n", evidence: { "c.txt": "c" } });
  put(join(s.main, ".devcycle", "archive-2026-08-02-0.tar.gz"), "packed, not an archive directory");
  const found = plan(s).archives;
  assert.deepEqual(found.map(read), [
    { ledger: "B\n", evidence: [] },
    { ledger: null, evidence: ["a.txt"] },
    { ledger: "c\n", evidence: ["c.txt"] },
  ]);
  assert.deepEqual(found.map((a) => a.ledger), ["ledger.md", null, "ledger.md"]);
});

test("archives of every live worktree are listed with the checkout they are in, a copy once (#798)", () => {
  const s = setup();
  archive(s.main, "archive-2026-08-02-x", { ledger: "main\n" });
  archive(s.linked, "archive-2026-08-02-x", { ledger: "linked\n" });
  archive(s.main, "archive-2026-08-03-x", { ledger: "copied\n" });
  archive(s.linked, "archive-2026-08-03-y", { ledger: "copied\n" });
  for (const cwd of [s.main, s.linked]) {
    const m = plan(s, { cwd });
    const where = m.archives.filter((a) => a.date === "2026-08-02").map((a) => platform.projectSlug(a.checkout ?? ""));
    assert.deepEqual(where.sort(), [s.main, s.linked].map(platform.projectSlug).sort());
    assert.equal(new Set(m.archives.map((a) => a.id)).size, 3);
    assert.equal(m.archives.length, 3);
    const copied = m.archives.find((a) => a.date === "2026-08-03");
    assert.equal(platform.projectSlug(copied.checkout), platform.projectSlug(s.main), "the main checkout outlives a worktree");
  }
});

test("an observation file is an orphan only when no slice of the plan is named so", () => {
  const s = setup();
  note(s, "a.md", "a\n", "2026-08-09T00:00:00Z");
  archive(s.main, "archive-2026-08-02-x", { ledger: "x\n" });
  const m = plan(s);
  const named = [m.sessions[0].slice, `${m.sessions[0].slice}-corrections`, m.memory?.slice, `archive-${m.archives[0].id}`];
  for (const id of [...named, "memory"]) put(join(observationsDir(s.main), `${id}.json`), "[]");
  assert.deepEqual(plan(s).orphanObservations, ["memory"]);
});

test("the plan says when it was made and how many sessions its limit leaves out", () => {
  const s = setup();
  const projectsDir = join(s.config, "projects");
  const before = new Date().toISOString();
  put(join(projectsDir, platform.projectSlug(s.main), "s2.jsonl"), `${JSON.stringify({ timestamp: "2026-08-11T00:00:00Z" })}\n`);
  const m = planCorpus({ repoRoot: s.main, projectsDir, since: null, cap: 1 });
  assert.equal(m.beyondCap, 1);
  assert.ok(m.plannedAt >= before && m.plannedAt <= new Date().toISOString(), m.plannedAt);
  assert.equal(planCorpus({ repoRoot: s.main, projectsDir, since: null, cap: 2 }).beyondCap, 0);
});
