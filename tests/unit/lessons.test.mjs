import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import platform from "../../workflows/lib/platform.js";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import {
  SECTION_CAP, STAGES, repoStorePath, userRepoStorePath, userGlobalStorePath,
  readSection, renderLessons, planLanding,
  ALWAYS_LOADED_CEILING, budgetStatus,
  fileMatchesGlob, matchLessons, renderMatch, MATCH_CAP, lessonId,
  WIN_VERIFY, lessonKind, isConsolidated, planConsolidation,
} from "../../scripts/lessons.mjs";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

function storeFile(text) {
  const p = join(makeTempDir("devcycle-lessons-"), "lessons.md");
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
  return p;
}

const TWO = `# Lessons

## executing-waves
- Pin the model tier in every dispatch [friction:model-inherited-not-pinned]
- Capture the whole gate, never a subset [friction:partial-evidence-capture]

## branch-review
- Re-review the blocking finding, never assume it fixed [friction:reviewer-role-confusion]
`;

test("readSection returns only the named stage's lines", () => {
  const p = storeFile(TWO);
  assert.deepEqual(readSection(p, "executing-waves"), [
    "- Pin the model tier in every dispatch [friction:model-inherited-not-pinned]",
    "- Capture the whole gate, never a subset [friction:partial-evidence-capture]",
  ]);
  assert.equal(readSection(p, "branch-review").length, 1);
});

test("readSection accepts a bare taxonomy id and the colon form, and lessonId extracts both", () => {
  const p = storeFile(`# Lessons

## execution
- Fix misses the convention [fix-misses-the-convention]
- Pin the model tier [novel:model-inherited-not-pinned]
`);
  const lines = readSection(p, "execution");
  assert.deepEqual(lines, [
    "- Fix misses the convention [fix-misses-the-convention]",
    "- Pin the model tier [novel:model-inherited-not-pinned]",
  ]);
  assert.equal(lessonId(lines[0]), "fix-misses-the-convention");
  assert.equal(lessonId(lines[1]), "novel:model-inherited-not-pinned");
});

test("readSection rejects malformed lesson ids (uppercase, leading/trailing colon)", () => {
  const p = storeFile(`# Lessons

## execution
- good [fix-misses-the-convention]
- bad upper [UPPER]
- bad leading [:leading]
- bad trailing [trailing:]
`);
  assert.deepEqual(readSection(p, "execution"), ["- good [fix-misses-the-convention]"]);
});

test("a missing store is empty, not an error", () => {
  assert.deepEqual(readSection(join(tmpdir(), "no-such-devcycle-lessons.md"), "execution"), []);
});

test("a stage with no section is empty, not an error", () => {
  assert.deepEqual(readSection(storeFile(TWO), "on-device"), []);
});

test("renderLessons labels all three stores and caps each independently", () => {
  const many = Array.from({ length: 20 }, (_, i) => `- Lesson ${i} [friction:l${i}]`);
  const out = renderLessons("execution", { repo: many, userRepo: [], userGlobal: ["- Mine [friction:x]"] });
  assert.match(out, /repo \(docs\/devcycle\/lessons\.md\)/);
  assert.match(out, /user, this repo/);
  assert.match(out, /user, global/);
  assert.equal((out.match(/^- Lesson /gm) ?? []).length, SECTION_CAP,
    "each store is capped on its own, so a reader sees at most 15 lines per store");
  assert.match(out, /user, this repo[^\n]*\n\(none\)/,
    "an empty store says so — a silent gap reads as a store that was never consulted");
});

test("landing into a section under the cap needs no eviction", () => {
  const res = planLanding({
    stage: "execution", line: "- New lesson [friction:new]", culpritId: "friction:new",
    existing: ["- One [friction:a]"], events: [], promotions: [],
  });
  assert.equal(res.fits, true);
  assert.equal(res.eviction, null);
});

test("landing into a full section proposes a never-recurred line over any line that has recurred", () => {
  const existing = Array.from({ length: SECTION_CAP }, (_, i) => `- Lesson ${i} [friction:l${i}]`);
  const events = [
    { runId: "a".repeat(16), culprit: "friction:l0", ts: "2026-08-01T00:00:00Z" },
    { runId: "a".repeat(16), culprit: "friction:l1", ts: "2026-08-09T00:00:00Z" },
  ];
  const res = planLanding({
    stage: "execution", line: "- New [friction:new]", culpritId: "friction:new",
    existing, events, promotions: [],
  });
  assert.equal(res.fits, false);
  // l0 and l1 recurred, so both are protected; l10 is the alphabetically-first id among the
  // 13 never-recurred lines (l2..l9, l10..l14), which the tiebreak proposes first.
  assert.deepEqual(res.eviction, { culpritId: "friction:l10", section: "execution", reason: "cap" });
});

test("a line that recurred survives eviction even when it is the only line with any signal at all", () => {
  const existing = Array.from({ length: SECTION_CAP }, (_, i) => `- Lesson ${i} [friction:l${i}]`);
  const events = [
    { runId: "a".repeat(16), culprit: "friction:l7", ts: "2026-08-19T00:00:00Z" },
  ];
  const res = planLanding({
    stage: "execution", line: "- New [friction:new]", culpritId: "friction:new",
    existing, events, promotions: [],
  });
  assert.equal(res.fits, false);
  assert.notEqual(res.eviction.culpritId, "friction:l7",
    "recurrence is evidence the line is still live — it must not be evicted just because it is the only line with any signal");
  assert.equal(res.eviction.culpritId, "friction:l0",
    "on the unified axis a never-recurred line is staler than any line that has ever recurred, so it is proposed first");
});

test("with an empty journal, a line with neither recurrence nor a landed date outranks one with a landed date", () => {
  const existing = Array.from({ length: SECTION_CAP }, (_, i) => `- Lesson ${i} [friction:l${i}]`);
  const promotions = [
    { culpritId: "friction:l5", landed: "2026-01-01", aliases: [] },
    { culpritId: "friction:l2", landed: "2026-06-01", aliases: [] },
  ];
  const res = planLanding({
    stage: "execution", line: "- New [friction:new]", culpritId: "friction:new",
    existing, events: [], promotions,
  });
  // l5 and l2 at least have a landed date; the other 13 have neither signal at all and so are
  // staler than either of them — l0 is the alphabetically-first id among those 13.
  assert.equal(res.eviction.culpritId, "friction:l0",
    "a line with no recurrence and no landed date sorts oldest of all, staler than any landed-only line");
});

test("with an empty journal and every row landed, the sole eviction proposal is the oldest landed date", () => {
  const existing = Array.from({ length: SECTION_CAP }, (_, i) => `- Lesson ${i} [friction:l${i}]`);
  const promotions = [
    { culpritId: "friction:l0", landed: "2026-05-10", aliases: [] },
    { culpritId: "friction:l1", landed: "2026-03-22", aliases: [] },
    { culpritId: "friction:l2", landed: "2026-07-01", aliases: [] },
    { culpritId: "friction:l3", landed: "2026-01-15", aliases: [] },
    { culpritId: "friction:l4", landed: "2026-09-09", aliases: [] },
    { culpritId: "friction:l5", landed: "2026-02-28", aliases: [] },
    { culpritId: "friction:l6", landed: "2026-11-11", aliases: [] },
    { culpritId: "friction:l7", landed: "2026-04-04", aliases: [] },
    { culpritId: "friction:l8", landed: "2026-08-08", aliases: [] },
    { culpritId: "friction:l9", landed: "2026-06-06", aliases: [] },
    { culpritId: "friction:l10", landed: "2026-12-12", aliases: [] },
    { culpritId: "friction:l11", landed: "2026-01-01", aliases: [] },
    { culpritId: "friction:l12", landed: "2026-10-10", aliases: [] },
    { culpritId: "friction:l13", landed: "2026-03-03", aliases: [] },
    { culpritId: "friction:l14", landed: "2026-07-07", aliases: [] },
  ];
  const res = planLanding({
    stage: "execution", line: "- New [friction:new]", culpritId: "friction:new",
    existing, events: [], promotions,
  });
  // Every row has a distinct landed date and none has recurred, so all 15 sit in the same
  // "landed, never recurred" group; the rule orders that group by landed date, oldest first.
  // friction:l11 landed 2026-01-01, earlier than every other date above (the next-earliest,
  // friction:l3, landed 2026-01-15) — no id tiebreak is exercised, so this isolates the
  // landed-date comparison itself rather than the id fallback.
  assert.equal(res.eviction.culpritId, "friction:l11",
    "among rows that all landed and never recurred, the oldest landed date is proposed first");
});

test("a line whose id has neither a recurrence nor a landed date sorts oldest-first, deterministically", () => {
  const existing = Array.from({ length: SECTION_CAP }, (_, i) => `- Lesson ${i} [friction:l${i}]`);
  const a = planLanding({ stage: "execution", line: "- N [friction:n]", culpritId: "friction:n", existing, events: [], promotions: [] });
  const b = planLanding({ stage: "execution", line: "- N [friction:n]", culpritId: "friction:n", existing, events: [], promotions: [] });
  assert.deepEqual(a.eviction, b.eviction, "two identical calls must propose the same eviction");
  assert.equal(a.eviction.culpritId, "friction:l0");
});

test("STAGES matches the stage enum the run-record schema declares, in the same order", () => {
  const schema = JSON.parse(readFileSync(fileURLToPath(new URL("../fixtures/run-record.schema.json", import.meta.url)), "utf8"));
  const declared = schema.oneOf.find((s) => s.properties?.kind?.const === "stage").properties.stage.enum;
  assert.deepEqual(STAGES, declared,
    "this module restates the enum because the schema is a JSON fixture, not a module — so the two must be pinned to each other");
});

test("STAGES recognizes the maintain stage", () => {
  assert.ok(STAGES.includes("maintain"), "STAGES must include 'maintain'");
});

test("the user store paths sit under the learnings root, mirroring the runs store", () => {
  process.env.DEVCYCLE_LEARNINGS_DIR = "/tmp/learnings";
  assert.match(platform.toPosixPath(userRepoStorePath("/tmp/fake-repo")), /^\/tmp\/learnings\/fake-repo-[0-9a-f]{8}\/lessons\.md$/);
  assert.equal(platform.toPosixPath(userGlobalStorePath()), "/tmp/learnings/global/lessons.md");
  assert.match(platform.toPosixPath(repoStorePath("/tmp/fake-repo")), /\/tmp\/fake-repo\/docs\/devcycle\/lessons\.md$/);
});

// Spec §7: the always-loaded byte budget refuses growth past the aggregate ceiling unless the
// same run retires a lesson to make room. A net-byte count over the ceiling is within budget only
// when a retirement accompanies it.
test("budgetStatus refuses over-ceiling growth without a same-run retirement", () => {
  const over = ALWAYS_LOADED_CEILING + 1;
  assert.equal(budgetStatus(over, false).withinBudget, false);
  assert.equal(budgetStatus(over, true).withinBudget, true);
  assert.equal(budgetStatus(ALWAYS_LOADED_CEILING, false).withinBudget, true,
    "net exactly at the ceiling still fits");
});

test("fileMatchesGlob: * within a segment, ** across", () => {
  assert.equal(fileMatchesGlob("scripts/a.mjs", "scripts/*.mjs"), true);
  assert.equal(fileMatchesGlob("scripts/sub/a.mjs", "scripts/*.mjs"), false);
  assert.equal(fileMatchesGlob("scripts/sub/a.mjs", "scripts/**"), true);
  assert.equal(fileMatchesGlob("scripts/a.mjs", "scripts/a.mjs"), true);
});

test("matchLessons joins by id, ranks exact over glob, dedupes, caps", () => {
  const promotions = [
    { culpritId: "novel:one", aliases: [], path: "docs/devcycle/promotions/2026-08-16-one.md", affectedFiles: ["scripts/a.mjs"], filesTouched: ["scripts/a.mjs"] },
    { culpritId: "novel:two", aliases: [], path: "docs/devcycle/promotions/2026-08-16-two.md", affectedFiles: ["scripts/*.mjs"], filesTouched: [] },
  ];
  const lessonLines = ["- L1 [novel:one]", "- L2 [novel:two]", "- L2dup [novel:two]"];
  const matches = matchLessons({ lessonLines, promotions, files: ["scripts/a.mjs"] });
  assert.deepEqual(matches.map((m) => m.id), ["novel:one", "novel:two"]); // exact before glob, deduped
});

test("matchLessons: no relevant file → empty", () => {
  const promotions = [{ culpritId: "novel:one", aliases: [], path: "p/2026-08-16-one.md", affectedFiles: ["scripts/a.mjs"], filesTouched: [] }];
  assert.deepEqual(matchLessons({ lessonLines: ["- L1 [novel:one]"], promotions, files: ["other/z.md"] }), []);
});

test("matchLessons caps at MATCH_CAP, truncating AFTER the rank sort", () => {
  const promotions = [];
  const lessonLines = [];
  for (let i = 0; i < 6; i++) {
    promotions.push({ culpritId: `novel:g${i}`, aliases: [], path: `p/g${i}.md`, affectedFiles: ["scripts/*.mjs"], filesTouched: [] });
    lessonLines.push(`- Glob ${i} [novel:g${i}]`);
  }
  // The exact-path match is placed LAST in the input: it must survive the cap because it ranks
  // above every glob — proving the slice happens after the sort, not before.
  promotions.push({ culpritId: "novel:exact", aliases: [], path: "p/e.md", affectedFiles: ["scripts/a.mjs"], filesTouched: [] });
  lessonLines.push("- Exact [novel:exact]");
  const matches = matchLessons({ lessonLines, promotions, files: ["scripts/a.mjs"] });
  assert.equal(matches.length, MATCH_CAP, "seven distinct matches collapse to the cap of five");
  assert.equal(matches[0].id, "novel:exact", "the exact match ranks first even though it was last in input");
});

test("matchLessons ranks an exact path over a glob even when the glob is listed first", () => {
  const promotions = [
    { culpritId: "novel:glob", aliases: [], path: "p/g.md", affectedFiles: ["scripts/*.mjs"], filesTouched: [] },
    { culpritId: "novel:exact", aliases: [], path: "p/e.md", affectedFiles: ["scripts/a.mjs"], filesTouched: [] },
  ];
  const lessonLines = ["- Glob [novel:glob]", "- Exact [novel:exact]"];
  const matches = matchLessons({ lessonLines, promotions, files: ["scripts/a.mjs"] });
  assert.deepEqual(matches.map((m) => m.id), ["novel:exact", "novel:glob"],
    "exact must not silently collapse to glob rank — a stable sort would otherwise hide it");
});

test("matchLessons falls back to files-touched when affected-files is empty", () => {
  const promotions = [{ culpritId: "novel:one", aliases: [], path: "p/o.md", affectedFiles: [], filesTouched: ["scripts/a.mjs"] }];
  const matches = matchLessons({ lessonLines: ["- L1 [novel:one]"], promotions, files: ["scripts/a.mjs"] });
  assert.deepEqual(matches.map((m) => m.id), ["novel:one"],
    "an empty affected-files exercises the files-touched runtime fallback");
});

test("matchLessons --culprits keeps only lessons whose bracketed id is in the set", () => {
  const lessonLines = ["- do X [culprit-a]", "- do Y [culprit-b]"];
  const promotions = [
    { culpritId: "culprit-a", aliases: [], path: "p/a.md", affectedFiles: ["scripts/a.mjs"], filesTouched: ["scripts/a.mjs"] },
    { culpritId: "culprit-b", aliases: [], path: "p/b.md", affectedFiles: ["scripts/a.mjs"], filesTouched: ["scripts/a.mjs"] },
  ];
  const files = ["scripts/a.mjs"];
  const all = matchLessons({ lessonLines, promotions, files });
  assert.equal(all.length, 2); // both file-match today
  const only = matchLessons({ lessonLines, promotions, files, culprits: ["culprit-a"] });
  assert.deepEqual(only.map((m) => m.id), ["culprit-a"]);
});

test("matchLessons --keywords keeps only lessons whose line contains a keyword (case-insensitive)", () => {
  const lessonLines = ["- always Redact paths [culprit-a]", "- prefer reuse [culprit-b]"];
  const promotions = [
    { culpritId: "culprit-a", aliases: [], path: "p/a.md", affectedFiles: ["scripts/a.mjs"], filesTouched: ["scripts/a.mjs"] },
    { culpritId: "culprit-b", aliases: [], path: "p/b.md", affectedFiles: ["scripts/a.mjs"], filesTouched: ["scripts/a.mjs"] },
  ];
  const files = ["scripts/a.mjs"];
  const kw = matchLessons({ lessonLines, promotions, files, keywords: ["redact"] });
  assert.deepEqual(kw.map((m) => m.id), ["culprit-a"]);
});

test("renderMatch([]) is the empty string (the Lessons: none fallback)", () => {
  assert.equal(renderMatch([]), "");
});

test("renderMatch appends the pull hint verbatim", () => {
  const out = renderMatch([{ id: "novel:one", line: "- L1 [novel:one]", rank: 0 }]);
  assert.match(out, /- L1 \[novel:one\] → node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/dream\.mjs" --lesson novel:one/);
});

test("lessonKind: win iff verify is journal-reinforcement, else culprit", () => {
  assert.equal(WIN_VERIFY, "journal-reinforcement");
  assert.equal(lessonKind({ verify: "journal-reinforcement" }), "win");
  assert.equal(lessonKind({ verify: "journal-recurrence" }), "culprit");
  assert.equal(lessonKind({ verify: "scripts/x.test.mjs" }), "culprit");
  assert.equal(lessonKind({}), "culprit");
  assert.equal(lessonKind(null), "culprit");
});

test("isConsolidated: truthy consolidated field", () => {
  assert.equal(isConsolidated({ consolidated: "2026-09-11" }), true);
  assert.equal(isConsolidated({ consolidated: null }), false);
  assert.equal(isConsolidated({}), false);
});

test("planConsolidation: only a not-yet-consolidated win may consolidate", () => {
  assert.deepEqual(planConsolidation({ verify: "journal-reinforcement" }), { ok: true });
  assert.deepEqual(planConsolidation({ verify: "journal-recurrence" }),
    { ok: false, reason: "only a win-kind lesson can be consolidated" });
  assert.deepEqual(planConsolidation({ verify: "journal-reinforcement", consolidated: "2026-09-11" }),
    { ok: false, reason: "already consolidated" });
});
