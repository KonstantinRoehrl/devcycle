import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync, appendFileSync, chmodSync, copyFileSync, readdirSync, realpathSync, readFileSync, rmSync, symlinkSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import {
  readCheckpoint,
  writeCheckpoint,
  commitCheckpoint,
  planCorpus,
  artifactFresh,
  observationsDir,
  isMined,
  listObservations,
  readObservations,
  dedupeObservations,
  readAllObservations,
  winGroundingRejection,
  extractSession,
  messageText,
  alwaysLoadedNetBytes,
  resolveProjectFiles,
  sessionRepoMatches,
  planCandidates,
  RANK_MARGIN,
  MAX_SESSION_BYTES,
  partitionLedgerSessions,
} from "../../scripts/dream.mjs";
import { eachRecord } from "../../scripts/jsonl.mjs";

// The promotion reader/writer moved to promotions.mjs; the record-shape tests below were
// written against it while it lived in dream.mjs and still pin the same behaviour, so they
// travel with the import rather than being dropped.
import { readPromotions, recordPromotion } from "../../scripts/promotions.mjs";
import { repoSlug, hashSession } from "../../scripts/run-record.mjs";
import { readPolicy } from "../../scripts/reinforcement-policy.mjs";
import { recordMaintenanceFinding } from "../../scripts/maintenance-findings.mjs";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../../scripts/dream.mjs", import.meta.url));
// This repo itself, for the criteria that must run against its real promotion records.
const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

const repo = () => makeTempDir("dream-repo-");

// --render-report writes the report and prints its path. A render's cwd is always a temp root: at the
// real repo it would replace a real same-day artifact and change what latestArtifactFile returns.
const reportAt = (res, root) => readFileSync(join(root, res.stdout.trim()), "utf8");

// Places session fixtures under repoRoot's own escaped-cwd project directory (the
// convention fix 1 scopes planCorpus to), not an arbitrary slug.
function projects(repoRoot, sessions) {
  const dir = makeTempDir("dream-proj-");
  const slug = join(dir, repoRoot.replaceAll("/", "-"));
  mkdirSync(slug, { recursive: true });
  for (const [id, ts] of sessions) {
    const rec = { timestamp: ts, type: "assistant", message: { content: [] } };
    writeFileSync(join(slug, `${id}.jsonl`), JSON.stringify(rec) + "\n");
  }
  return dir;
}

// CLI-level tests always get their own empty CLAUDE_DREAM_PROJECTS so a run never scans
// this machine's real ~/.claude/projects.
const run = (args, cwd, env = {}) =>
  spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    cwd,
    env: { ...process.env, CLAUDE_DREAM_PROJECTS: makeTempDir("dream-cli-empty-"), ...env },
  });

// Claude Code's real project-directory convention (verified on this machine): every
// character that is not alphanumeric becomes its own "-", not merely "/". Mirrors the
// escaping rule fix 2 gives `planCorpus`; `plain `.replaceAll("/", "-")` above still
// matches it for the plain-name fixtures the pre-existing tests use.
const escapedSlug = (root) => root.replace(/[^A-Za-z0-9]/g, "-");

const fakeGit = (root) => (cmd, args) => {
  if (args.includes("worktree")) return { status: 0, stdout: `worktree ${root}\n` };
  // gitToplevel asks for --git-common-dir and returns dirname() of what it gets, so the fixture
  // must emit the .git directory. Emitting `root` itself resolves every toplevel to root's PARENT,
  // which silently relocates corpusCachePath one directory up.
  return { status: 0, stdout: `${join(root, ".git")}\n` };
};

const seedPrimary = () => {
  const root = makeTempDir("dream-repo-");
  const projectsDir = makeTempDir("dream-projects-");
  const slug = join(projectsDir, root.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(slug, { recursive: true });
  writeFileSync(join(slug, "s.jsonl"),
    JSON.stringify({ cwd: root, timestamp: "2026-09-01T00:00:00Z", message: { role: "user", content: "hi" } }) + "\n");
  return { root, projectsDir };
};

test("checkpoint initializes to never and round-trips", () => {
  const root = repo();
  assert.deepEqual(readCheckpoint(root), { lastDreamedThrough: null, lastArtifact: null });
  writeCheckpoint(root, { lastDreamedThrough: "2026-08-01T00:00:00Z", lastArtifact: "a.md" });
  assert.deepEqual(readCheckpoint(root), {
    lastDreamedThrough: "2026-08-01T00:00:00Z",
    lastArtifact: "a.md",
  });
});

// Mutation coverage: dropping the never/none literal handling must fail this test, which
// requires actually reading a file containing those literals (the initialize test above
// only exercises the missing-file early return).
test("checkpoint treats literal never/none values as unset, not as those literal strings", () => {
  const root = repo();
  mkdirSync(join(root, ".devcycle", "dreaming"), { recursive: true });
  writeFileSync(
    join(root, ".devcycle", "dreaming", "state.md"),
    "# dreaming checkpoint\n- last-dreamed-through: never\n- last-artifact: none\n",
  );
  assert.deepEqual(readCheckpoint(root), { lastDreamedThrough: null, lastArtifact: null });
});

test("an empty checkpoint field does not bleed into the next line on read-back", () => {
  const root = repo();
  writeCheckpoint(root, { lastDreamedThrough: "", lastArtifact: "none" });
  assert.deepEqual(readCheckpoint(root), { lastDreamedThrough: null, lastArtifact: null });
});

test("the cap keeps the most recent sessions and flags that it bound the input", () => {
  const root = repo();
  const many = Array.from({ length: 7 }, (_, i) => [
    `sess-${String(i).padStart(2, "0")}`,
    `2026-08-0${i + 1}T00:00:00Z`,
  ]);
  const m = planCorpus({ repoRoot: root, projectsDir: projects(root, many), since: null, cap: 3 });
  assert.equal(m.capped, true);
  assert.equal(m.sessions.length, 3);
  assert.deepEqual(m.sessions.map((s) => s.id), ["sess-06", "sess-05", "sess-04"]);
});

test("an uncapped corpus reports capped false", () => {
  const root = repo();
  const m = planCorpus({
    repoRoot: root,
    projectsDir: projects(root, [["a", "2026-08-01T00:00:00Z"]]),
    since: null,
    cap: 100,
  });
  assert.equal(m.capped, false);
  assert.equal(m.sessions.length, 1);
});

test("since excludes sessions that ended before the checkpoint", () => {
  const root = repo();
  const m = planCorpus({
    repoRoot: root,
    projectsDir: projects(root, [["old", "2026-07-01T00:00:00Z"], ["new", "2026-08-02T00:00:00Z"]]),
    since: "2026-08-01T00:00:00Z",
    cap: 100,
  });
  assert.deepEqual(m.sessions.map((s) => s.id), ["new"]);
});

test("planCorpus reads only this repo's own transcripts, not every project under the projects root", () => {
  const root = repo();
  const projectsDir = makeTempDir("dream-multi-project-");
  const otherSlug = join(projectsDir, "-some-other-repo");
  mkdirSync(otherSlug, { recursive: true });
  writeFileSync(
    join(otherSlug, "other.jsonl"),
    JSON.stringify({ timestamp: "2026-08-06T00:00:00Z", type: "assistant", message: { content: [] } }) + "\n",
  );
  const ownSlug = join(projectsDir, root.replaceAll("/", "-"));
  mkdirSync(ownSlug, { recursive: true });
  writeFileSync(
    join(ownSlug, "own.jsonl"),
    JSON.stringify({ timestamp: "2026-08-06T00:00:00Z", type: "assistant", message: { content: [] } }) + "\n",
  );
  const m = planCorpus({ repoRoot: root, projectsDir, since: null, cap: 100 });
  assert.deepEqual(m.sessions.map((s) => s.id), ["own"]);
});

// A repo with no project directory yet under an *existing* projects root is normal —
// "nothing mined here before" — and stays tolerant. (The projects root itself missing is
// the opposite case, covered separately below: that one now fails per §9.)
test("planCorpus tolerates a missing project directory under an existing projects root instead of crashing", () => {
  const root = repo();
  const projectsDir = makeTempDir("dream-parent-");
  assert.doesNotThrow(() => planCorpus({ repoRoot: root, projectsDir, since: null, cap: 100 }));
  const m = planCorpus({ repoRoot: root, projectsDir, since: null, cap: 100 });
  assert.deepEqual(m.sessions, []);
});

// Round-2 finding F2: Claude Code escapes every non-alphanumeric character, not just
// "/" — a repo path containing "_" or "." previously mined zero sessions and reported
// success. Fixture directory name mirrors the real convention exactly.
test("planCorpus mines sessions for a repo whose path contains underscores and dots", () => {
  const repoRoot = "/srv/code/my_project.site";
  const projectsDir = makeTempDir("dream-underscore-");
  const slug = join(projectsDir, escapedSlug(repoRoot));
  mkdirSync(slug, { recursive: true });
  writeFileSync(
    join(slug, "sess.jsonl"),
    JSON.stringify({ timestamp: "2026-08-06T00:00:00Z", type: "assistant", message: { content: [] } }) + "\n",
  );
  const m = planCorpus({ repoRoot, projectsDir, since: null, cap: 100 });
  assert.deepEqual(m.sessions.map((s) => s.id), ["sess"]);
});

// Same defect, the other reported case.
test("planCorpus mines sessions for a repo whose path is a bare dotted name like site.com", () => {
  const repoRoot = "/srv/code/site.com";
  const projectsDir = makeTempDir("dream-dotted-");
  const slug = join(projectsDir, escapedSlug(repoRoot));
  mkdirSync(slug, { recursive: true });
  writeFileSync(
    join(slug, "sess.jsonl"),
    JSON.stringify({ timestamp: "2026-08-06T00:00:00Z", type: "assistant", message: { content: [] } }) + "\n",
  );
  const m = planCorpus({ repoRoot, projectsDir, since: null, cap: 100 });
  assert.deepEqual(m.sessions.map((s) => s.id), ["sess"]);
});

// Safety net doctor.mjs already has (resolveDepth's filename fallback) and dream lacked:
// when the expected slug directory does not exist at all, fall back to a repo-scoped
// search of the whole projects root instead of reporting an empty corpus. Kept
// repo-scoped by filtering on the session's own recorded `cwd`, so a sibling project's
// sessions still never leak in.
test("planCorpus falls back to a cwd-matched search when the expected slug directory is missing", () => {
  const repoRoot = "/srv/code/another-project";
  const projectsDir = makeTempDir("dream-fallback-");
  const legacySlug = join(projectsDir, "some-unexpected-legacy-name");
  mkdirSync(legacySlug, { recursive: true });
  writeFileSync(
    join(legacySlug, "moved.jsonl"),
    JSON.stringify({
      timestamp: "2026-08-06T00:00:00Z",
      type: "assistant",
      cwd: repoRoot,
      message: { content: [] },
    }) + "\n",
  );
  const otherSlug = join(projectsDir, escapedSlug("/srv/code/other-project"));
  mkdirSync(otherSlug, { recursive: true });
  writeFileSync(
    join(otherSlug, "other.jsonl"),
    JSON.stringify({
      timestamp: "2026-08-06T00:00:00Z",
      type: "assistant",
      cwd: "/srv/code/other-project",
      message: { content: [] },
    }) + "\n",
  );

  const m = planCorpus({ repoRoot, projectsDir, since: null, cap: 100 });
  assert.deepEqual(m.sessions.map((s) => s.id), ["moved"]);
});

// The other half of the safety net: doctor.mjs:624 treats an unreadable directory as a
// hard failure, never as an empty success. A file sitting where the slug directory is
// expected reproduces "exists but can't be read" portably (readdirSync throws ENOTDIR
// on every platform, unlike a chmod trick that root or some CI runners ignore).
test("planCorpus throws instead of silently returning an empty corpus when the project directory is unreadable", () => {
  const root = repo();
  const projectsDir = makeTempDir("dream-unreadable-");
  const slug = join(projectsDir, root.replaceAll("/", "-"));
  writeFileSync(slug, "not a directory\n");
  assert.throws(() => planCorpus({ repoRoot: root, projectsDir, since: null, cap: 100 }));
});

test("cli: --plan fails loudly instead of printing an empty manifest when the project directory is unreadable", () => {
  const root = repo();
  // A spawned process reports its cwd through macOS's realpath (/private/var/... for a
  // path handed in as /var/...), not the string this test built `root` from — resolve it
  // the same way before deriving the slug, or the fixture and the CLI process disagree on
  // which directory the escaped-cwd rule even points at.
  const realRoot = realpathSync(root);
  const projectsDir = makeTempDir("dream-cli-unreadable-");
  const slug = join(projectsDir, realRoot.replaceAll("/", "-"));
  writeFileSync(slug, "not a directory\n");
  const res = run(["--plan"], root, { CLAUDE_DREAM_PROJECTS: projectsDir });
  assert.notEqual(res.status, 0);
  assert.equal(res.stdout.trim(), "");
});

test("archives are enumerated by their dated directory prefix", () => {
  const root = repo();
  const arch = join(root, ".devcycle", "archive-2026-08-02-fix-thing");
  mkdirSync(join(arch, "evidence"), { recursive: true });
  writeFileSync(join(arch, "ledger.md"), "# ledger\n");
  writeFileSync(join(arch, "evidence", "1-before.txt"), "x\n");
  const m = planCorpus({ repoRoot: root, projectsDir: projects(root, []), since: null, cap: 100 });
  assert.equal(m.archives.length, 1);
  assert.equal(m.archives[0].date, "2026-08-02");
  assert.equal(m.archives[0].evidenceCount, 1);
});

// F5: two archives finishing on the same day previously produced byte-identical entries
// (same date, same count, same glob) that a shell expansion could not tell apart. Each
// archive now gets its own id/index, and evidence files are listed by name (never the
// branch-slugged directory) so a reader can actually distinguish and read them.
test("two archives sharing a date get distinct, resolvable handles instead of colliding", () => {
  const root = repo();
  mkdirSync(join(root, ".devcycle", "archive-2026-08-02-feat-alpha", "evidence"), { recursive: true });
  writeFileSync(join(root, ".devcycle", "archive-2026-08-02-feat-alpha", "ledger.md"), "# ledger\n");
  writeFileSync(join(root, ".devcycle", "archive-2026-08-02-feat-alpha", "evidence", "1-before.txt"), "a\n");

  mkdirSync(join(root, ".devcycle", "archive-2026-08-02-fix-beta", "evidence"), { recursive: true });
  writeFileSync(join(root, ".devcycle", "archive-2026-08-02-fix-beta", "ledger.md"), "# ledger\n");
  writeFileSync(join(root, ".devcycle", "archive-2026-08-02-fix-beta", "evidence", "2-before.txt"), "b\n");
  writeFileSync(join(root, ".devcycle", "archive-2026-08-02-fix-beta", "evidence", "2-after.txt"), "b2\n");

  const m = planCorpus({ repoRoot: root, projectsDir: projects(root, []), since: null, cap: 100 });
  assert.equal(m.archives.length, 2);
  const ids = m.archives.map((a) => a.id);
  assert.equal(new Set(ids).size, 2);
  const counts = m.archives.map((a) => a.evidenceFiles.length).sort();
  assert.deepEqual(counts, [1, 2]);

  const json = JSON.stringify(m);
  assert.equal(json.includes("feat-alpha"), false);
  assert.equal(json.includes("fix-beta"), false);
});

// The old check compared only the artifact filename's calendar date, which is true forever
// once the checkpoint and the artifact land the same day. Freshness must instead expire the
// moment a session newer than the covered range shows up — the "real path" fix 2 requires,
// exercised here through the actual writeCheckpoint + planCorpus flow.
test("artifact freshness expires once a session lands after the checkpoint, not just after the day", () => {
  const root = repo();
  writeCheckpoint(root, { lastDreamedThrough: "2026-08-01T00:00:00Z", lastArtifact: null });
  mkdirSync(join(root, ".devcycle", "dreaming"), { recursive: true });
  writeFileSync(join(root, ".devcycle", "dreaming", "2026-08-01-dream.md"), "# dream\n");

  const since = readCheckpoint(root).lastDreamedThrough;
  const noNewSessions = planCorpus({
    repoRoot: root,
    projectsDir: projects(root, [["a", "2026-08-01T00:00:00Z"]]),
    since,
  });
  assert.equal(noNewSessions.artifactFresh, true);

  const withNewSession = planCorpus({
    repoRoot: root,
    projectsDir: projects(root, [["a", "2026-08-01T00:00:00Z"], ["b", "2026-08-01T05:00:00Z"]]),
    since,
  });
  assert.equal(withNewSession.artifactFresh, false);
});

test("artifactFresh compares full timestamps, not just calendar dates", () => {
  const root = repo();
  mkdirSync(join(root, ".devcycle", "dreaming"), { recursive: true });
  writeFileSync(join(root, ".devcycle", "dreaming", "2026-08-03-dream.md"), "# dream\n");
  const since = "2026-08-01T00:00:00Z";
  assert.equal(artifactFresh(root, since, []).fresh, true);
  assert.equal(artifactFresh(root, since, [{ id: "a", lastTimestamp: "2026-08-01T00:00:00Z" }]).fresh, true);
  assert.equal(artifactFresh(root, since, [{ id: "b", lastTimestamp: "2026-08-01T05:00:00Z" }]).fresh, false);
});

// F3: `since = null` must mean "nothing has been mined yet", not "everything is fresh" —
// otherwise an artifact present with the checkpoint still `never` makes every later dream
// a permanent no-op even though un-mined sessions exist.
test("artifactFresh treats since=null as nothing-mined-yet, never as unconditionally fresh", () => {
  const root = repo();
  mkdirSync(join(root, ".devcycle", "dreaming"), { recursive: true });
  writeFileSync(join(root, ".devcycle", "dreaming", "2026-08-01-dream.md"), "# dream\n");
  assert.equal(artifactFresh(root, null, []).fresh, false);
  assert.equal(
    artifactFresh(root, null, [{ id: "a", lastTimestamp: "2026-08-05T00:00:00Z" }]).fresh,
    false,
  );
});

// A record isSelfRecord() matches: a Skill tool_use naming the dreaming skill.
const selfRecord = (ts) => ({
  timestamp: ts,
  type: "assistant",
  message: {
    content: [
      { type: "tool_use", name: "Skill", input: { skill: "devcycle:dreaming-across-sessions" } },
    ],
  },
});
const plainRecord = (ts) => ({ timestamp: ts, type: "assistant", message: { content: [] } });

function projectsWith(repoRoot, entries) {
  const dir = makeTempDir("dream-proj-");
  // Same escaping rule the engine uses: every non-alphanumeric character becomes "-".
  const slug = join(dir, repoRoot.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(slug, { recursive: true });
  for (const [id, records] of entries) {
    writeFileSync(
      join(slug, `${id}.jsonl`),
      records.map((r) => JSON.stringify(r)).join("\n") + "\n",
    );
  }
  return dir;
}

function withArtifact(repoRoot, name = "2026-08-05-dream.md") {
  mkdirSync(join(repoRoot, ".devcycle", "dreaming"), { recursive: true });
  writeFileSync(join(repoRoot, ".devcycle", "dreaming", name), "# dream\n");
}

// F3-F6 fixtures need a session carrying real message text and, for F5, the ability to grow
// after planCorpus has already run once — plainRecord/selfRecord above only carry a timestamp.
// One session per call, always named CORPUS_SESSION_ID: sessionIdOf(root) hands that id back
// so a test never has to know it by magic string.
const CORPUS_SESSION_ID = "s1";
const sessionIdOf = () => CORPUS_SESSION_ID;

function corpusRecord({ role = "user", ts, text, toolResult }) {
  const content =
    toolResult !== undefined
      ? [{ type: "tool_result", content: toolResult }]
      : [{ type: "text", text: text ?? "" }];
  return { timestamp: ts, type: role, message: { role, content } };
}

// `text` is the common case of one user turn; `records` hands raw {role, ts, text|toolResult}
// shapes for a test that needs a specific block type (e.g. a tool_result). `padding` inflates
// on-disk bytes without inflating the extracted text, which is what F4's "extractBytes is far
// smaller than totalBytes" assertion needs something to divide by — it lands as trailing
// whitespace on the JSONL line, which JSON.parse ignores. `append` lets a test grow the session
// after planCorpus has already run once (F5's reopened-slice case).
function corpusWithSession({ text, records, padding = 0 } = {}) {
  const root = realpathSync(repo());
  const dir = makeTempDir("dream-proj-");
  const slug = join(dir, root.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(slug, { recursive: true });
  const file = join(slug, `${CORPUS_SESSION_ID}.jsonl`);
  const entries = records ?? [{ role: "user", ts: "2026-08-05T12:00:00Z", text }];
  const line = (r) => JSON.stringify(corpusRecord(r)) + (padding ? " ".repeat(padding) : "") + "\n";
  writeFileSync(file, entries.map(line).join(""));
  const append = (moreText) =>
    appendFileSync(file, line({ role: "user", ts: "2026-08-05T12:05:00Z", text: moreText }));
  return { root, projects: dir, append };
}

function writeObservationFile(root, id, observations) {
  mkdirSync(observationsDir(root), { recursive: true });
  writeFileSync(join(observationsDir(root), `${id}.json`), JSON.stringify(observations));
}

test("planCorpus: the dream's own session does not make its own artifact stale", () => {
  const root = realpathSync(repo());
  withArtifact(root);
  const proj = projectsWith(root, [["selfsess", [selfRecord("2026-08-05T12:00:00Z")]]]);
  const m = planCorpus({
    repoRoot: root,
    projectsDir: proj,
    since: "2026-08-05T11:00:00Z",
  });
  assert.equal(m.artifactFresh, true, "a self session newer than the checkpoint must not go stale");
  assert.equal(m.sessions.length, 1, "the self session stays mineable in the returned list");
  assert.equal(m.sessions[0].self, true);
});

test("planCorpus: a non-self session newer than the checkpoint does make the artifact stale", () => {
  const root = realpathSync(repo());
  withArtifact(root);
  const proj = projectsWith(root, [["othersess", [plainRecord("2026-08-05T12:00:00Z")]]]);
  const m = planCorpus({
    repoRoot: root,
    projectsDir: proj,
    since: "2026-08-05T11:00:00Z",
  });
  assert.equal(m.artifactFresh, false, "a real new session must make the artifact stale");
  assert.equal(m.sessions[0].self, false);
});

test("artifactFresh: compares instants, not strings, across accepted ISO forms", () => {
  const root = realpathSync(repo());
  withArtifact(root);
  // "+02:00" is 10:00Z — earlier than the 11:00Z session, so the artifact is stale.
  // Lexicographically "2026-08-05T12:00:00+02:00" > "2026-08-05T11:00:00Z", which is the bug.
  assert.equal(
    artifactFresh(root, "2026-08-05T12:00:00+02:00", [{ lastTimestamp: "2026-08-05T11:00:00Z" }])
      .fresh,
    false,
  );
  // Minute precision: 12:00Z is earlier than 12:00:30Z, so the artifact is stale.
  assert.equal(
    artifactFresh(root, "2026-08-05T12:00Z", [{ lastTimestamp: "2026-08-05T12:00:30Z" }]).fresh,
    false,
  );
  // Genuinely covered: the session predates the checkpoint.
  assert.equal(
    artifactFresh(root, "2026-08-05T12:00:00Z", [{ lastTimestamp: "2026-08-05T11:00:00Z" }]).fresh,
    true,
  );
});

test("artifactFresh: ignores self sessions when computing the newest instant", () => {
  const root = realpathSync(repo());
  withArtifact(root);
  assert.equal(
    artifactFresh(root, "2026-08-05T11:00:00Z", [
      { lastTimestamp: "2026-08-05T12:00:00Z", self: true },
    ]).fresh,
    true,
  );
  assert.equal(
    artifactFresh(root, "2026-08-05T11:00:00Z", [
      { lastTimestamp: "2026-08-05T12:00:00Z", self: false },
    ]).fresh,
    false,
  );
});

test("commitCheckpoint rejects a non-ISO value and writes nothing", () => {
  const root = repo();
  assert.throws(() => commitCheckpoint(root, "banana"));
  assert.deepEqual(readCheckpoint(root), { lastDreamedThrough: null, lastArtifact: null });
});

// F3 (related): the strict ISO check must accept the forms a caller would reasonably
// emit, not just the one exact shape the previous regex hard-coded.
test("commitCheckpoint accepts a numeric UTC offset and a minute-precision instant", () => {
  const root = repo();
  assert.doesNotThrow(() => commitCheckpoint(root, "2026-08-05T12:00:00+00:00"));
  assert.equal(readCheckpoint(root).lastDreamedThrough, "2026-08-05T12:00:00+00:00");

  const root2 = repo();
  assert.doesNotThrow(() => commitCheckpoint(root2, "2026-08-05T12:00Z"));
  assert.equal(readCheckpoint(root2).lastDreamedThrough, "2026-08-05T12:00Z");
});

test("commitCheckpoint records which artifact the new checkpoint covers", () => {
  const root = repo();
  mkdirSync(join(root, ".devcycle", "dreaming"), { recursive: true });
  writeFileSync(join(root, ".devcycle", "dreaming", "2026-08-04-dream.md"), "# dream\n");
  commitCheckpoint(root, "2026-08-04T12:00:00Z");
  const back = readCheckpoint(root);
  assert.equal(back.lastDreamedThrough, "2026-08-04T12:00:00Z");
  assert.match(back.lastArtifact, /2026-08-04-dream\.md$/);
});

test("cli: --commit-checkpoint rejects a non-ISO value and exits non-zero", () => {
  const root = repo();
  const res = run(["--commit-checkpoint", "banana"], root);
  assert.notEqual(res.status, 0);
  assert.deepEqual(readCheckpoint(root), { lastDreamedThrough: null, lastArtifact: null });
});

test("cli: --commit-checkpoint combined with --plan fails instead of silently planning", () => {
  const root = repo();
  const res = run(["--commit-checkpoint", "2026-08-01T00:00:00Z", "--plan"], root);
  assert.notEqual(res.status, 0);
  assert.deepEqual(readCheckpoint(root), { lastDreamedThrough: null, lastArtifact: null });
});

// The literal root below must not look like an absolute home directory:
// scripts/redaction-check.mjs fails any tracked file containing one, and this test file
// is tracked.
test("memoryDir follows the escaped-cwd rule, not basename", () => {
  const repoRoot = "/srv/code/Programming/thing";
  const m = planCorpus({
    repoRoot,
    projectsDir: projects(repoRoot, []),
    since: null,
    cap: 100,
  });
  assert.match(m.memoryDir, /-srv-code-Programming-thing\/memory$/);
});

// With no CLAUDE_DREAM_PROJECTS override the transcripts and the memory store are Claude Code's,
// under CLAUDE_CONFIG_DIR when it is set. HOME is a fresh directory so a run that ignored it reads
// nothing real.
test("cli: --plan reads sessions and names the memory store under CLAUDE_CONFIG_DIR when it is set", () => {
  const root = repo();
  const config = makeTempDir("dream-config-");
  const slug = join(config, "projects", realpathSync(root).replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(slug, { recursive: true });
  writeFileSync(join(slug, "s-config.jsonl"), JSON.stringify({ timestamp: "2026-08-10T00:00:00Z", type: "assistant", message: { content: [] } }) + "\n");
  const res = run(["--plan"], root, { CLAUDE_DREAM_PROJECTS: "", CLAUDE_CONFIG_DIR: config, HOME: makeTempDir("dream-home-") });
  assert.equal(res.status, 0, res.stderr);
  const m = JSON.parse(res.stdout);
  assert.deepEqual(m.sessions.map((s) => s.id), ["s-config"]);
  assert.equal(m.memoryDir, join(slug, "memory"));
});

test("the manifest leaks no message text and no branch name", () => {
  const root = repo();
  const dir = makeTempDir("dream-secret-");
  const slug = join(dir, root.replaceAll("/", "-"));
  mkdirSync(slug, { recursive: true });
  writeFileSync(
    join(slug, "s1.jsonl"),
    JSON.stringify({
      timestamp: "2026-08-02T00:00:00Z",
      type: "assistant",
      message: { content: [{ type: "text", text: "SUPERSECRETPAYLOAD" }] },
    }) + "\n",
  );
  mkdirSync(join(root, ".devcycle", "archive-2026-08-02-some-secret-branch-slug", "evidence"), {
    recursive: true,
  });
  writeFileSync(join(root, ".devcycle", "archive-2026-08-02-some-secret-branch-slug", "ledger.md"), "# ledger\n");

  const m = planCorpus({ repoRoot: root, projectsDir: dir, since: null, cap: 100 });
  const json = JSON.stringify(m);
  assert.equal(json.includes("SUPERSECRETPAYLOAD"), false);
  assert.equal(json.includes("some-secret-branch-slug"), false);
});

test("planCorpus excludes devcycle's own dreaming/doctor sessions only when asked", () => {
  const root = repo();
  const dir = makeTempDir("dream-self-");
  const slug = join(dir, root.replaceAll("/", "-"));
  mkdirSync(slug, { recursive: true });
  writeFileSync(
    join(slug, "self-session.jsonl"),
    JSON.stringify({
      timestamp: "2026-08-05T00:00:00Z",
      type: "assistant",
      attributionSkill: "devcycle:dreaming-across-sessions",
      message: { content: [] },
    }) + "\n",
  );

  const included = planCorpus({ repoRoot: root, projectsDir: dir, since: null, cap: 100 });
  assert.deepEqual(included.sessions.map((s) => s.id), ["self-session"]);

  const excluded = planCorpus({ repoRoot: root, projectsDir: dir, since: null, cap: 100, excludeSelf: true });
  assert.deepEqual(excluded.sessions, []);
});

// A dreaming session records `devcycle:learn` — the command that runs this script — now that
// `devcycle:dreaming-across-sessions` names nothing. Missing it puts the run's own echoed
// cluster signatures back in the recurrence corpus, where they self-seed a permanent hit.
test("planCorpus excludes a session attributed to the learn command as one of devcycle's own", () => {
  const root = repo();
  const dir = makeTempDir("dream-self-learn-");
  const slug = join(dir, root.replaceAll("/", "-"));
  mkdirSync(slug, { recursive: true });
  writeFileSync(
    join(slug, "learn-session.jsonl"),
    JSON.stringify({
      timestamp: "2026-08-05T00:00:00Z",
      type: "assistant",
      attributionSkill: "devcycle:learn",
      message: { content: [] },
    }) + "\n",
  );

  const included = planCorpus({ repoRoot: root, projectsDir: dir, since: null, cap: 100 });
  assert.deepEqual(included.sessions.map((s) => s.id), ["learn-session"]);

  const excluded = planCorpus({ repoRoot: root, projectsDir: dir, since: null, cap: 100, excludeSelf: true });
  assert.deepEqual(excluded.sessions, [], "a learn session must not reach the recurrence corpus");
});

const REC = {
  title: "Reviewer rejects unauthorized-file claims",
  promotionType: "skill-edit",
  clusterSignature: "task-reviewer flags files from a concurrent task",
  filesTouched: ["agents/task-reviewer.md"],
  landed: "2026-08-04",
  commit: "abc1234",
};

test("a promotion record round-trips through the committed directory", () => {
  const root = repo();
  const p = recordPromotion(root, REC);
  assert.match(p, /docs\/devcycle\/promotions\/2026-08-04-reviewer-rejects-unauthorized-file-claims\.md$/);
  const [back] = readPromotions(root);
  assert.equal(back.promotionType, "skill-edit");
  assert.equal(back.clusterSignature, REC.clusterSignature);
  assert.deepEqual(back.filesTouched, ["agents/task-reviewer.md"]);
  assert.equal(back.commit, "abc1234");
  assert.match(back.path, /docs\/devcycle\/promotions\/2026-08-04-reviewer-rejects-unauthorized-file-claims\.md$/);
});

// Mutation coverage: the previous version of this test used two different titles, so it
// stayed green even with the collision-suffix loop deleted outright. Recording the same
// title twice actually forces the collision.
test("two promotions with the same title on one day get distinct filenames", () => {
  const root = repo();
  const first = recordPromotion(root, REC);
  const second = recordPromotion(root, { ...REC });
  assert.notEqual(first, second);
  assert.match(second, /-2\.md$/);
  assert.equal(readPromotions(root).length, 2);
});

test("an empty files-touched value does not bleed into the next line on read-back", () => {
  const root = repo();
  recordPromotion(root, { ...REC, filesTouched: [], landed: "2026-08-05" });
  const [back] = readPromotions(root);
  assert.deepEqual(back.filesTouched, []);
  assert.equal(back.landed, "2026-08-05");
});

test("a newline embedded in cluster-signature does not create a phantom landed line", () => {
  const root = repo();
  recordPromotion(root, {
    ...REC,
    clusterSignature: "first part\n- landed: 1999-01-01",
    landed: "2026-08-06",
  });
  const [back] = readPromotions(root);
  assert.equal(back.landed, "2026-08-06");
});

// F6: `oneLine` only sanitized the *joined* filesTouched string; the array branch joined
// its elements raw, so a newline inside one element still forged a phantom `landed` line.
test("a newline inside a filesTouched array element does not forge a phantom landed line", () => {
  const root = repo();
  recordPromotion(root, {
    ...REC,
    filesTouched: ["a.md\n- landed: 1999-01-01"],
    landed: "2026-08-06",
  });
  const [back] = readPromotions(root);
  assert.equal(back.landed, "2026-08-06");
});

// F6 (related): `\r` alone and U+2028 are line terminators for `^`/`$`/`.` in JavaScript
// regexes too, so both open the same phantom-line hole `oneLine`'s `\r?\n`-only pattern
// missed.
test("a lone carriage return does not forge a phantom landed line", () => {
  const root = repo();
  recordPromotion(root, {
    ...REC,
    clusterSignature: "first part\r- landed: 1999-01-01",
    landed: "2026-08-07",
  });
  const [back] = readPromotions(root);
  assert.equal(back.landed, "2026-08-07");
});

test("a U+2028 line separator inside a filesTouched array element does not forge a phantom landed line", () => {
  const root = repo();
  recordPromotion(root, {
    ...REC,
    filesTouched: ["a.md\u2028- landed: 1999-02-02"],
    landed: "2026-08-08",
  });
  const [back] = readPromotions(root);
  assert.equal(back.landed, "2026-08-08");
});

test("filesTouched accepts the documented comma-separated-string form, not just an array", () => {
  const root = repo();
  recordPromotion(root, { ...REC, filesTouched: "a.md, b.md", landed: "2026-08-07" });
  const [back] = readPromotions(root);
  assert.deepEqual(back.filesTouched, ["a.md", "b.md"]);
});

test("recordPromotion does not throw when filesTouched is absent", () => {
  const root = repo();
  const { filesTouched, ...rec } = REC;
  assert.doesNotThrow(() => recordPromotion(root, { ...rec, landed: "2026-08-08" }));
});

test("recordPromotion rejects an invalid promotion-type instead of writing", () => {
  const root = repo();
  assert.throws(() => recordPromotion(root, { ...REC, promotionType: "not-a-real-type" }));
  assert.equal(readPromotions(root).length, 0);
});

test("recordPromotion rejects scratch-code-recurrence — no code path may promote it", () => {
  const root = repo();
  assert.throws(() => recordPromotion(root, { ...REC, promotionType: "scratch-code-recurrence" }));
  assert.equal(readPromotions(root).length, 0);
});

test("recordPromotion rejects a non-ISO landed value instead of writing a bad filename", () => {
  const root = repo();
  assert.throws(() => recordPromotion(root, { ...REC, landed: "whenever" }));
  assert.throws(() => recordPromotion(root, { ...REC, landed: "Aug 4, 2026" }));
  assert.equal(readPromotions(root).length, 0);
});

// F7: `Date.parse("2026-02-30")` rolls over to March 2 in V8 instead of returning NaN, so
// the old `Number.isNaN(Date.parse(...))` half of the check let impossible calendar dates
// through the YYYY-MM-DD shape regex.
test("recordPromotion rejects impossible calendar dates like Feb 30 and Nov 31", () => {
  const root = repo();
  assert.throws(() => recordPromotion(root, { ...REC, landed: "2026-02-30" }));
  assert.throws(() => recordPromotion(root, { ...REC, landed: "2026-11-31" }));
  assert.equal(readPromotions(root).length, 0);
});

// F8: a promotion recorded without a cluster signature is permanently invisible to the
// recurrence check (checkRecurrence skips empty signatures), so it must be rejected at
// write time like the other required fields, not written silently.
test("recordPromotion rejects an empty or missing cluster-signature instead of writing it silently", () => {
  const root = repo();
  assert.throws(() => recordPromotion(root, { ...REC, clusterSignature: "" }));
  assert.throws(() => recordPromotion(root, { ...REC, clusterSignature: undefined }));
  assert.equal(readPromotions(root).length, 0);
});

// F10: `--commit-checkpoint` must not silently swallow `--check-recurrence`, the same way
// it already refuses to silently swallow `--plan`.
test("cli: --commit-checkpoint combined with --check-recurrence fails instead of silently swallowing the check", () => {
  const root = repo();
  const res = run(["--commit-checkpoint", "2026-08-01T00:00:00Z", "--check-recurrence"], root);
  assert.notEqual(res.status, 0);
  assert.deepEqual(readCheckpoint(root), { lastDreamedThrough: null, lastArtifact: null });
});

test("planCorpus: reports per-session and total byte sizes", () => {
  const root = realpathSync(repo());
  const proj = projectsWith(root, [["s1", [plainRecord("2026-08-05T12:00:00Z")]]]);
  const m = planCorpus({ repoRoot: root, projectsDir: proj, since: null });
  assert.ok(m.sessions[0].bytes > 0, "each session carries its byte size");
  assert.equal(m.totalBytes, m.sessions.reduce((n, s) => n + s.bytes, 0));
});

// F5: unmined and observations are now keyed by each session's slice id (session id + size +
// content hash), not the bare session id — a slice id is only knowable after planCorpus has
// looked at the session once, so this reads it back off the first call's own sessions list.
test("planCorpus: unmined lists exactly the sessions with no observation file", () => {
  const root = realpathSync(repo());
  const proj = projectsWith(root, [
    ["mined", [plainRecord("2026-08-05T12:00:00Z")]],
    ["fresh", [plainRecord("2026-08-05T12:30:00Z")]],
  ]);
  const before = planCorpus({ repoRoot: root, projectsDir: proj, since: null });
  const minedSlice = before.sessions.find((s) => s.id === "mined").slice;
  const freshSlice = before.sessions.find((s) => s.id === "fresh").slice;
  writeObservationFile(root, minedSlice, []);
  // A non-session slice: the memory store is mined at every profile and has no session id.
  writeObservationFile(root, "memory", []);
  const m = planCorpus({ repoRoot: root, projectsDir: proj, since: null });
  assert.deepEqual(m.unmined, [freshSlice], "unmined is the session-shaped work list");
  assert.deepEqual(m.observations, ["memory", minedSlice].sort(), "observations lists every slice id");
  assert.equal(isMined(root, minedSlice), true, "a slice whose observation file parses is mined");
  assert.equal(isMined(root, freshSlice), false, "a slice with no observation file is not mined");
  assert.deepEqual(listObservations(root), ["memory", minedSlice].sort());
});

// spec §5.4's observation-record schema. quote is verbatim in this fixture; readObservations
// must hand it back unchanged for the round-trip to mean anything.
const OBSERVATION = {
  session: "f2a2877b",
  ts: "2026-08-03T14:22:10Z",
  kind: "correction",
  subject: "scenario evidence sections omitted",
  target: "CONTRIBUTING.md",
  quote: "a reasonable, disclosed judgment call rather than a spec violation",
  confidence: "high",
};

test("readObservations round-trips a valid record written to the store", () => {
  const root = realpathSync(repo());
  mkdirSync(observationsDir(root), { recursive: true });
  writeFileSync(join(observationsDir(root), "f2a2877b.json"), JSON.stringify([OBSERVATION]));
  const [back] = readObservations(root, "f2a2877b");
  assert.deepEqual(back, OBSERVATION);
});

test("readObservations rejects a record whose kind is outside the five-value enum", () => {
  const root = realpathSync(repo());
  mkdirSync(observationsDir(root), { recursive: true });
  writeFileSync(
    join(observationsDir(root), "bad.json"),
    JSON.stringify([{ ...OBSERVATION, kind: "opinion" }]),
  );
  assert.throws(() => readObservations(root, "bad"), /invalid kind/);
});

test("readObservations accepts a win-kind record (L2)", () => {
  const root = realpathSync(repo());
  mkdirSync(observationsDir(root), { recursive: true });
  writeFileSync(join(observationsDir(root), "w.json"),
    JSON.stringify([{ ...OBSERVATION, kind: "win" }]));
  assert.doesNotThrow(() => readObservations(root, "w"));
});

test("readObservations rejects a record missing subject", () => {
  const root = realpathSync(repo());
  mkdirSync(observationsDir(root), { recursive: true });
  const { subject, ...rest } = OBSERVATION;
  writeFileSync(join(observationsDir(root), "bad.json"), JSON.stringify([rest]));
  assert.throws(() => readObservations(root, "bad"), /subject is required/);
});

test("readObservations rejects a record missing quote — the grounding anchor is not optional", () => {
  const root = realpathSync(repo());
  mkdirSync(observationsDir(root), { recursive: true });
  const { quote, ...rest } = OBSERVATION;
  writeFileSync(join(observationsDir(root), "bad.json"), JSON.stringify([rest]));
  assert.throws(() => readObservations(root, "bad"), /quote is required/);
});

test("readObservations fails loudly on a truncated file left by an interrupted map dispatch", () => {
  const root = realpathSync(repo());
  mkdirSync(observationsDir(root), { recursive: true });
  writeFileSync(join(observationsDir(root), "cut.json"), '[{"session":"s1","kind":"friction"');
  assert.throws(() => readObservations(root, "cut"), /malformed observation file/);
});

test("readObservations fails for a session with no observation file", () => {
  const root = realpathSync(repo());
  assert.throws(() => readObservations(root, "nope"), /no observation file/);
});

// #64: one utterance mined into several sibling session/observation files is one observation,
// not N — deduped by the verbatim quote plus the message timestamp, falling back to the quote
// alone for older files that carry no `ts`.
const readObservationsFixture = (records) => {
  const root = realpathSync(repo());
  writeObservationFile(root, "fixture", records);
  return readObservations(root, "fixture");
};

test("dedupeObservations collapses identical (quote, ts) across sibling files", () => {
  const recs = [
    { kind: "correction", subject: "fps", quote: "Truncate to integer numbers", ts: "2026-07-12T18:33:23Z", target: null },
    { kind: "correction", subject: "fps", quote: "Truncate to integer numbers", ts: "2026-07-12T18:33:23Z", target: null },
    { kind: "correction", subject: "fps", quote: "Truncate to integer numbers", ts: "2026-07-12T18:33:23Z", target: null },
  ];
  assert.equal(dedupeObservations(recs).length, 1);
});
test("dedupeObservations keeps identical quotes with different ts distinct", () => {
  const recs = [
    { kind: "correction", subject: "s", quote: "same words", ts: "2026-07-12T18:33:23Z", target: null },
    { kind: "correction", subject: "s", quote: "same words", ts: "2026-08-08T05:41:33Z", target: null },
  ];
  assert.equal(dedupeObservations(recs).length, 2);
});
test("dedupeObservations falls back to quote-hash when ts is absent", () => {
  const recs = [
    { kind: "correction", subject: "s", quote: "no ts here", target: null },
    { kind: "correction", subject: "s", quote: "no ts here", target: null },
  ];
  assert.equal(dedupeObservations(recs).length, 1);
});
test("validateObservation accepts a record with and without ts", () => {
  assert.doesNotThrow(() => readObservationsFixture([{ kind: "correction", subject: "s", quote: "q", ts: "2026-07-12T18:33:23Z", target: null }]));
  assert.doesNotThrow(() => readObservationsFixture([{ kind: "correction", subject: "s", quote: "q", target: null }]));
});
test("validateObservation rejects a non-string ts", () => {
  assert.throws(
    () => readObservationsFixture([{ kind: "correction", subject: "s", quote: "q", ts: 123, target: null }]),
    /ts must be an ISO-8601 string/,
  );
});
test("readAllObservations concatenates every slice and dedups one utterance across siblings", () => {
  const root = realpathSync(repo());
  const dup = { kind: "correction", subject: "fps", quote: "Truncate to integer numbers", ts: "2026-07-12T18:33:23Z", target: null };
  writeObservationFile(root, "parent", [dup, { kind: "correction", subject: "x", quote: "distinct one", ts: "2026-07-12T18:34:00Z", target: null }]);
  writeObservationFile(root, "child", [dup]); // same utterance mined from a sibling transcript
  const { total, unique, observations } = readAllObservations(root);
  assert.equal(total, 3);
  assert.equal(unique, 2);
  assert.equal(observations.length, 2);
});

// G1-c: readObservations had no caller anywhere in the shipped flow. This is its consumer —
// a CLI subcommand the Map dispatch calls to verify the slice it just wrote, without the
// skill re-reading the file itself ("the skill invokes the CLI, not the module").
test("cli: --check-observations reports ok for a valid observation file", () => {
  const root = realpathSync(repo());
  mkdirSync(observationsDir(root), { recursive: true });
  writeFileSync(join(observationsDir(root), "f2a2877b.json"), JSON.stringify([OBSERVATION]));
  const r = run(["--check-observations", "f2a2877b"], root);
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), "observations: ok");
});

test("cli: --check-observations fails loudly, as dream: <message>, for a missing or malformed file", () => {
  const root = realpathSync(repo());
  const missing = run(["--check-observations", "nope"], root);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /^dream: no observation file/m);

  mkdirSync(observationsDir(root), { recursive: true });
  writeFileSync(join(observationsDir(root), "cut.json"), '[{"session":"s1","kind":"friction"');
  const malformed = run(["--check-observations", "cut"], root);
  assert.equal(malformed.status, 1);
  assert.match(malformed.stderr, /^dream: malformed observation file/m);
});

// Verifying a slice must not print the slice's own content — a subject or a quote in stdout
// would land in this session's own transcript, corpus for a later run, the same reasoning
// that already keeps --check-suppressed and --check-recurrence silent about their subjects.
test("cli: --check-observations never prints the observation's subject or quote", () => {
  const root = realpathSync(repo());
  mkdirSync(observationsDir(root), { recursive: true });
  writeFileSync(join(observationsDir(root), "f2a2877b.json"), JSON.stringify([OBSERVATION]));
  const r = run(["--check-observations", "f2a2877b"], root);
  assert.equal(r.stdout.includes(OBSERVATION.subject), false);
  assert.equal(r.stdout.includes(OBSERVATION.quote), false);
});

test("cli: --check-observations cannot be combined with another subcommand", () => {
  const root = realpathSync(repo());
  const r = run(["--check-observations", "f2a2877b", "--plan"], root);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /cannot be combined/);
});

test("cli: --check-suppressed cannot be combined with --plan, --commit-checkpoint, or --record-promotion", () => {
  const root = realpathSync(repo());
  const recordJson = JSON.stringify({ ...REC, landed: "2026-08-05" });
  for (const other of [
    ["--plan"],
    ["--commit-checkpoint", "2026-08-05T12:00:00Z"],
    ["--record-promotion", recordJson],
  ]) {
    const r = run(["--check-suppressed", "some subject", ...other], root);
    assert.equal(r.status, 1, `--check-suppressed + ${other[0]} must be rejected`);
    assert.match(r.stderr, /cannot be combined/);
  }
});

// G1-b: --extract and --check-recurrence both dispatch and return before --check-suppressed's
// own handler, so without this pair a combined invocation silently ran the other subcommand
// and printed a payload with no `suppressed` key at all — which a caller parsing for
// `{"suppressed": ...}` reads as a confident (and wrong) "not suppressed".
test("cli: --check-suppressed cannot be combined with --extract or --check-recurrence", () => {
  const root = realpathSync(repo());
  for (const other of [["--extract", "some-session"], ["--check-recurrence"]]) {
    const r = run(["--check-suppressed", "some subject", ...other], root);
    assert.equal(r.status, 1, `--check-suppressed + ${other[0]} must be rejected`);
    assert.match(r.stderr, /cannot be combined/);
  }
});

// G1-a: the argument is one culprit-id. A caller who passes anything else — an unquoted title
// the shell split into several argv elements, reproduced here by passing each word as its own
// array element — must be refused: answering for the first element alone would report on an id
// that was never actually checked.
test("cli: --check-suppressed rejects an argument split across several argv elements instead of answering for the first", () => {
  const root = realpathSync(repo());
  const r = run(["--check-suppressed", "scenario", "evidence", "sections", "omitted"], root);
  assert.equal(r.status, 1, "a split argument must be rejected, not matched on its first word");
  assert.match(r.stderr, /^dream: /m);
  assert.equal(r.stdout.trim(), "", "no {\"suppressed\": ...} payload on the rejected path");
});

// Task 4: --consolidate transitions a win to consolidated (folded into a playbook/scaffold). A
// win is the only lesson kind that consolidates — a culprit graduates to r3 instead — and it
// consolidates exactly once.
test("cli: --consolidate marks a win consolidated and exits 0", () => {
  const root = realpathSync(repo());
  recordPromotion(root, { ...REC, culpritId: "win:x", verify: "journal-reinforcement", landed: "2026-08-10" });
  const r = run(["--consolidate", "win:x"], root);
  assert.equal(r.status, 0, r.stderr);
  assert.match(readPromotions(root)[0].consolidated, /^\d{4}-\d{2}-\d{2}$/);
});

test("cli: --consolidate refuses a culprit-kind lesson", () => {
  const root = realpathSync(repo());
  recordPromotion(root, { ...REC, culpritId: "cul:x", verify: "journal-recurrence", landed: "2026-08-10" });
  const r = run(["--consolidate", "cul:x"], root);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /only a win-kind lesson can be consolidated/);
});

test("cli: --consolidate refuses an already-consolidated win", () => {
  const root = realpathSync(repo());
  recordPromotion(root, { ...REC, culpritId: "win:x", verify: "journal-reinforcement", landed: "2026-08-10" });
  assert.equal(run(["--consolidate", "win:x"], root).status, 0);
  const r = run(["--consolidate", "win:x"], root);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /already consolidated/);
});

test("cli: --consolidate cannot be combined with another subcommand", () => {
  const root = realpathSync(repo());
  const r = run(["--consolidate", "win:x", "--novel-slugs"], root);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /cannot be combined/);
});

test("extractSession: returns decoded message text for one session", () => {
  const root = realpathSync(repo());
  const proj = projectsWith(root, [
    [
      "s1",
      [
        {
          timestamp: "2026-08-05T12:00:00Z",
          type: "assistant",
          message: { content: [{ type: "text", text: "line one\nline two" }] },
        },
      ],
    ],
  ]);
  const text = extractSession({ repoRoot: root, projectsDir: proj, sessionId: "s1" });
  assert.match(text, /line one\nline two/);
});

test("extractSession: an unknown session id fails rather than returning empty", () => {
  const root = realpathSync(repo());
  const proj = projectsWith(root, [["s1", [plainRecord("2026-08-05T12:00:00Z")]]]);
  assert.throws(
    () => extractSession({ repoRoot: root, projectsDir: proj, sessionId: "nope" }),
    /no transcript for session: nope/,
  );
});

test("CLI --extract prints text; an unknown id exits 1 with a dream: message", () => {
  const root = realpathSync(repo());
  const proj = projectsWith(root, [
    [
      "s1",
      [
        {
          timestamp: "2026-08-05T12:00:00Z",
          type: "assistant",
          message: { content: [{ type: "text", text: "hello corpus" }] },
        },
      ],
    ],
  ]);
  const ok = spawnSync(process.execPath, [SCRIPT, "--extract", "s1"], {
    cwd: root,
    env: { ...process.env, CLAUDE_DREAM_PROJECTS: proj },
    encoding: "utf8",
  });
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /hello corpus/);

  const bad = spawnSync(process.execPath, [SCRIPT, "--extract", "nope"], {
    cwd: root,
    env: { ...process.env, CLAUDE_DREAM_PROJECTS: proj },
    encoding: "utf8",
  });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /^dream: no transcript for session: nope/m);
});

test("archives: a same-date ledger carries its glob and index together", () => {
  const root = realpathSync(repo());
  for (const name of ["archive-2026-08-02-feat-alpha", "archive-2026-08-02-fix-beta"]) {
    mkdirSync(join(root, ".devcycle", name), { recursive: true });
    writeFileSync(join(root, ".devcycle", name, "ledger.md"), "# ledger\n");
  }
  const m = planCorpus({
    repoRoot: root,
    projectsDir: projectsWith(root, [["s1", [plainRecord("2026-08-05T12:00:00Z")]]]),
    since: null,
  });
  const [first, second] = m.archives;
  assert.deepEqual(first.ledger, { glob: ".devcycle/archive-2026-08-02-*/ledger.md", index: 1 });
  assert.deepEqual(second.ledger, { glob: ".devcycle/archive-2026-08-02-*/ledger.md", index: 2 });
  // Still no branch slug anywhere in the manifest.
  assert.ok(!JSON.stringify(m).includes("feat-alpha"));
});

test("the manifest still carries no message text", () => {
  const root = realpathSync(repo());
  const proj = projectsWith(root, [
    [
      "s1",
      [
        {
          timestamp: "2026-08-05T12:00:00Z",
          type: "assistant",
          message: { content: [{ type: "text", text: "SECRET-CANARY-STRING" }] },
        },
      ],
    ],
  ]);
  const m = planCorpus({ repoRoot: root, projectsDir: proj, since: null });
  assert.ok(!JSON.stringify(m).includes("SECRET-CANARY-STRING"));
});

test("recordPromotion accepts enforcement-gap and rejects extract-to-script", () => {
  const root = realpathSync(repo());
  const ok = recordPromotion(root, {
    title: "Fix dispatches must not instruct the implementer to commit",
    promotionType: "enforcement-gap",
    clusterSignature: "implementer instructed to commit by its own brief",
    filesTouched: "playbooks/reviewing-the-branch.md",
    landed: "2026-08-05",
    commit: "abc1234",
  });
  assert.match(ok, /docs\/devcycle\/promotions\/2026-08-05-/);
  assert.throws(
    () =>
      recordPromotion(root, {
        title: "dead type",
        promotionType: "extract-to-script",
        clusterSignature: "sig",
        filesTouched: "x.md",
        landed: "2026-08-05",
        commit: "abc1234",
      }),
    /promotionType/,
  );
});

test("--check-recurrence reports failures as dream: <message>, not a stack trace", () => {
  // The recurrence corpus is the journal now, so its readable-path failure is a journal line
  // that does not parse — which §9 requires to surface as a failure rather than as an empty
  // (and reassuring) result set.
  const { root, runsDir } = corpusWithJournal({
    promotions: [{ culpritId: "friction:x", rung: "r2", landed: "2026-01-01", verify: "journal-recurrence" }],
  });
  mkdirSync(join(runsDir, repoSlug(root)), { recursive: true });
  writeFileSync(join(runsDir, repoSlug(root), `${"a".repeat(16)}.jsonl`), "{not json\n");
  const r = run(["--check-recurrence"], root, { DEVCYCLE_RUNS_DIR: runsDir });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^dream: /m);
  assert.doesNotMatch(r.stderr, /at .*dream\.mjs:\d+/, "no raw stack trace");
});

test("--record-promotion cannot be combined with the other subcommands", () => {
  const root = realpathSync(repo());
  const json = JSON.stringify({
    title: "t",
    promotionType: "doc-edit",
    clusterSignature: "s",
    filesTouched: "x.md",
    landed: "2026-08-05",
    commit: "abc1234",
  });
  for (const other of [["--plan"], ["--check-recurrence"], ["--commit-checkpoint", "2026-08-05T12:00:00Z"]]) {
    const r = spawnSync(process.execPath, [SCRIPT, "--record-promotion", json, ...other], {
      cwd: root,
      env: { ...process.env, CLAUDE_DREAM_PROJECTS: join(root, "projects") },
      encoding: "utf8",
    });
    assert.equal(r.status, 1, `--record-promotion + ${other[0]} must be rejected`);
    assert.match(r.stderr, /cannot be combined/);
  }
});

test("a missing projects root fails rather than reporting an empty corpus", () => {
  const root = realpathSync(repo());
  const r = spawnSync(process.execPath, [SCRIPT, "--plan"], {
    cwd: root,
    env: { ...process.env, CLAUDE_DREAM_PROJECTS: join(root, "no-such-projects-root") },
    encoding: "utf8",
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^dream: projects root does not exist/m);
});

// F3: the role and timestamp are now part of the returned text (see F3's tests further down),
// so this asserts the prefixed shape rather than the old flat text.
test("messageText: decodes string and text-block content, ignores tool_use blocks", () => {
  assert.equal(
    messageText({ timestamp: "2026-08-05T12:00:00Z", type: "user", message: { content: "plain string" } }),
    "[2026-08-05T12:00:00Z] user: plain string",
  );
  assert.equal(
    messageText({
      timestamp: "2026-08-05T12:00:00Z",
      type: "assistant",
      message: {
        content: [
          { type: "text", text: "kept" },
          { type: "tool_use", name: "Bash", input: { command: "dropped" } },
          { type: "text", text: "also kept" },
        ],
      },
    }),
    "[2026-08-05T12:00:00Z] assistant: kept\nalso kept",
  );
  assert.equal(messageText({ message: {} }), "");
  assert.equal(messageText({}), "");
});

test("a promotion record round-trips the two provenance fields", () => {
  const root = repo();
  const path = recordPromotion(root, {
    title: "Example promotion",
    promotionType: "doc-edit",
    clusterSignature: "example signature",
    filesTouched: ["references/example.md"],
    landed: "2026-08-12",
    commit: "abc1234",
    pluginVersion: "0.13.0",
    sourcedFromMemory: true,
  });
  const text = readFileSync(path, "utf8");
  assert.match(text, /^- plugin-version: 0\.13\.0$/m);
  assert.match(text, /^- sourced-from-memory: true$/m);

  const [rec] = readPromotions(root);
  assert.equal(rec.pluginVersion, "0.13.0");
  assert.equal(rec.sourcedFromMemory, true);
});

test("a promotion recorded without either provenance key round-trips both as absent, not false", () => {
  const root = repo();
  const path = recordPromotion(root, {
    title: "No provenance supplied",
    promotionType: "doc-edit",
    clusterSignature: "no provenance",
    filesTouched: ["a.md"],
    landed: "2026-08-12",
    commit: "abc1234",
  });
  const text = readFileSync(path, "utf8");
  assert.match(text, /^- plugin-version: $/m);
  assert.match(text, /^- sourced-from-memory: $/m);

  const [rec] = readPromotions(root);
  assert.equal(rec.pluginVersion, null);
  assert.equal(rec.sourcedFromMemory, null);
});

test("a promotion recorded with sourcedFromMemory explicitly false round-trips as false, not absent", () => {
  const root = repo();
  const path = recordPromotion(root, {
    title: "Explicit false provenance",
    promotionType: "doc-edit",
    clusterSignature: "explicit false",
    filesTouched: ["a.md"],
    landed: "2026-08-12",
    commit: "abc1234",
    sourcedFromMemory: false,
  });
  assert.match(readFileSync(path, "utf8"), /^- sourced-from-memory: false$/m);

  const [rec] = readPromotions(root);
  assert.equal(rec.sourcedFromMemory, false);
});

test("a non-boolean sourcedFromMemory (a hand-authored \"true\" string) is refused, not silently written as false", () => {
  const root = repo();
  assert.throws(
    () =>
      recordPromotion(root, {
        title: "String provenance",
        promotionType: "doc-edit",
        clusterSignature: "string provenance",
        filesTouched: ["a.md"],
        landed: "2026-08-12",
        commit: "abc1234",
        sourcedFromMemory: "true",
      }),
    /sourced-from-memory must be a boolean or absent/,
  );
});

test("a record written before these fields existed parses with both absent, not defaulted", () => {
  const root = repo();
  mkdirSync(join(root, "docs/devcycle/promotions"), { recursive: true });
  writeFileSync(join(root, "docs/devcycle/promotions/2026-08-05-legacy.md"),
    "# Legacy\n- promotion-type: doc-edit\n- cluster-signature: old\n" +
    "- files-touched: a.md\n- landed: 2026-08-05\n- commit: abc1234\n");
  const [rec] = readPromotions(root);
  assert.equal(rec.pluginVersion, null);
  assert.equal(rec.sourcedFromMemory, null);
});

test("readPromotions reads the culprit id a promotion shipped", () => {
  // Hand-written rather than round-tripped through recordPromotion: that writer gains the
  // field in Phase 3, and the reader has to understand a record before one is ever written —
  // otherwise doctor's Shipped column is empty by construction rather than for want of data.
  const root = repo();
  mkdirSync(join(root, "docs/devcycle/promotions"), { recursive: true });
  writeFileSync(join(root, "docs/devcycle/promotions/2026-08-05-shipped.md"),
    "# Shipped\n- promotion-type: doc-edit\n- cluster-signature: sig\n- files-touched: a.md\n" +
    "- landed: 2026-08-05\n- commit: abc1234\n- plugin-version: 0.13.0\n" +
    "- culprit-id: partial-evidence-capture\n");
  const [rec] = readPromotions(root);
  assert.equal(rec.culpritId, "partial-evidence-capture");
  assert.equal(rec.pluginVersion, "0.13.0");
});

test("a record written before culprit-id existed parses it as absent, not as an empty string", () => {
  const root = repo();
  mkdirSync(join(root, "docs/devcycle/promotions"), { recursive: true });
  writeFileSync(join(root, "docs/devcycle/promotions/2026-08-05-legacy-culprit.md"),
    "# Legacy\n- promotion-type: doc-edit\n- cluster-signature: old\n- files-touched: a.md\n" +
    "- landed: 2026-08-05\n- commit: abc1234\n");
  assert.equal(readPromotions(root)[0].culpritId, null);
});

test("a newline inside a provenance value cannot forge a second field line", () => {
  const root = repo();
  const path = recordPromotion(root, {
    title: "Injection attempt",
    promotionType: "doc-edit",
    clusterSignature: "sig",
    filesTouched: ["a.md"],
    landed: "2026-08-12",
    commit: "abc1234",
    pluginVersion: "0.13.0\n- landed: 1999-01-01",
    sourcedFromMemory: false,
  });
  assert.equal(readFileSync(path, "utf8").match(/^- landed:/gm).length, 1);
});

test("F3: extracted text carries each message's role and timestamp", () => {
  const { root, projects } = corpusWithSession({ text: "hello world" });
  const out = extractSession({ repoRoot: root, projectsDir: projects, sessionId: sessionIdOf(root) });
  assert.match(out, /^\[2\d{3}-\d{2}-\d{2}T[\d:.]+Z?\] (user|assistant): /m,
    "a correction slice cannot separate user turns from assistant turns without the role");
});

test("F3: an AskUserQuestion answer arriving as a tool_result is not silently dropped", () => {
  const { root, projects } = corpusWithSession({
    records: [{ role: "user", ts: "2026-08-01T00:00:00Z", toolResult: "Other: keep the labels off" }],
  });
  const out = extractSession({ repoRoot: root, projectsDir: projects, sessionId: sessionIdOf(root) });
  assert.match(out, /keep the labels off/,
    "the answers to AskUserQuestion arrive as tool_result blocks — dropping them loses the corrections");
});

test("F4: the budgeting number is the extract sum, not the on-disk size", () => {
  const { root, projects } = corpusWithSession({ text: "hello world", padding: 50_000 });
  const m = planCorpus({ repoRoot: root, projectsDir: projects, since: null });
  assert.ok(m.extractBytes > 0, "extractBytes must be populated");
  assert.ok(m.extractBytes < m.totalBytes / 10,
    "the extract sum is the model-visible input; totalBytes is JSONL on disk and overstates it");
});

test("F5: a slice id carries the session's size and content hash", () => {
  const { root, projects } = corpusWithSession({ text: "one" });
  const [a] = planCorpus({ repoRoot: root, projectsDir: projects, since: null }).unmined;
  assert.match(a, /@\d+-[0-9a-f]{8}$/);
});

test("F5: a session that grew is unmined again, under a new slice id", () => {
  const { root, projects, append } = corpusWithSession({ text: "one" });
  const first = planCorpus({ repoRoot: root, projectsDir: projects, since: null }).unmined[0];
  writeObservationFile(root, first, [{ kind: "friction", subject: "s", quote: "q", target: null }]);
  assert.deepEqual(planCorpus({ repoRoot: root, projectsDir: projects, since: null }).unmined, []);
  append("two");
  const after = planCorpus({ repoRoot: root, projectsDir: projects, since: null }).unmined;
  assert.equal(after.length, 1, "growth reopens the slice");
  assert.notEqual(after[0], first, "under a new id, so the old observation file is not overwritten");
});

test("F6: an observation filename that is not a manifest slice id is reported", () => {
  const { root, projects } = corpusWithSession({ text: "one" });
  writeObservationFile(root, "truncated-id", [{ kind: "friction", subject: "s", quote: "q", target: null }]);
  const m = planCorpus({ repoRoot: root, projectsDir: projects, since: null });
  assert.deepEqual(m.orphanObservations, ["truncated-id"],
    "a file the manifest cannot address is named, never silently counted as mined");
});

test("happy-path gap: a truncated observation file counts as unmined, not as mined forever", () => {
  const { root, projects } = corpusWithSession({ text: "one" });
  const [id] = planCorpus({ repoRoot: root, projectsDir: projects, since: null }).unmined;
  mkdirSync(observationsDir(root), { recursive: true });
  writeFileSync(join(observationsDir(root), `${id}.json`), "[{\"kind\":\"fricti");
  const m = planCorpus({ repoRoot: root, projectsDir: projects, since: null });
  assert.deepEqual(m.unmined, [id], "an unreadable file is work still to do");
});

test("happy-path gap: an observation file with an out-of-enum kind counts as unmined", () => {
  const { root, projects } = corpusWithSession({ text: "one" });
  const [id] = planCorpus({ repoRoot: root, projectsDir: projects, since: null }).unmined;
  writeObservationFile(root, id, [{ kind: "guessed", subject: "s", quote: "q", target: null }]);
  assert.deepEqual(planCorpus({ repoRoot: root, projectsDir: projects, since: null }).unmined, [id]);
});

// The rewired CLI's own corpus: corpusWithSession's transcript fixture (QC2 — one corpus
// builder, extended, not a second one beside it) plus the two structured stores the engine now
// reads by id — the friction journal under DEVCYCLE_RUNS_DIR, and promotion records written by
// the same writer the CLI itself uses.
function corpusWithJournal({ events = [], promotions = [], text = "one" } = {}) {
  const { root, projects, append } = corpusWithSession({ text });
  const runsDir = makeTempDir("dream-runs-");
  const byRun = new Map();
  for (const e of events) {
    const runId = e.runId ?? "0".repeat(16);
    if (!byRun.has(runId)) byRun.set(runId, []);
    byRun.get(runId).push({
      kind: "event",
      runId,
      event: "gate-fail",
      stage: "execution",
      culprit: e.culprit,
      ts: e.ts,
    });
  }
  if (byRun.size) {
    const dir = join(runsDir, repoSlug(root));
    mkdirSync(dir, { recursive: true });
    for (const [runId, lines] of byRun)
      writeFileSync(join(dir, `${runId}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  }
  for (const p of promotions)
    recordPromotion(root, {
      title: `promotion for ${p.culpritId}`,
      promotionType: "doc-edit",
      clusterSignature: `signature for ${p.culpritId}`,
      filesTouched: [],
      commit: "abc1234",
      ...p,
    });
  return { root, projects, runsDir, append };
}

// The candidate file exactly as spec §3 pins it — no field added, renamed, dropped or re-typed
// (QC1). Written to a temp path so --render-report has a real file to read.
function writeCandidateFixture() {
  const dir = makeTempDir("dream-candidates-");
  const path = join(dir, "candidates.json");
  writeFileSync(
    path,
    JSON.stringify({
      repo: "devcycle",
      generatedAt: "2026-08-14T00:00:00Z",
      profile: "thorough",
      corpus: {
        sessions: 9,
        from: "2026-08-01",
        to: "2026-08-14",
        capped: false,
        journalEvents: 214,
        journalEmpty: false,
      },
      checkpoint: { before: "2026-08-01T00:00:00Z", after: "2026-08-14T00:00:00Z" },
      attribution: { vocabulary: 17, novel: 3 },
      candidates: [
        {
          title: "Flaky retry masks a real dependency-order bug",
          culpritId: "friction:flaky-test-retry",
          aliases: [],
          disposition: "landed",
          partition: "bulk",
          rung: "r2",
          whyNotHigher: "the fix is a repo-specific fixture ordering issue",
          locations: ["docs/devcycle/lessons.md#executing-waves"],
          fault: "repo",
          scope: "repo-devs",
          impact: 4.1,
          occurrences: 7,
          trend: "recurring",
          priorOccurrences: 4,
          evidenceSessions: 3,
          verify: "journal-recurrence",
          sourcedFromMemory: false,
          sensitive: false,
          legacyDuplicateOf: null,
          declineReason: null,
        },
      ],
      contradictions: [{ culpritId: "contradiction:x", sideA: "...", sideB: "...", chosen: "sideA" }],
      evictions: [{ culpritId: "friction:old-thing", section: "executing-waves", reason: "cap" }],
    }),
  );
  return path;
}

test("criterion 1: a non-empty journal issues zero mining dispatches for the journal slice", () => {
  const { root, projects, runsDir } = corpusWithJournal({
    events: [{ culprit: "friction:flaky-test-retry", ts: "2026-08-10T00:00:00Z" }],
  });
  const m = JSON.parse(
    run(["--plan"], root, { CLAUDE_DREAM_PROJECTS: projects, DEVCYCLE_RUNS_DIR: runsDir }).stdout,
  );
  assert.equal(m.journal.empty, false);
  assert.ok(m.journal.events > 0, "the fixture journal must be non-empty — an empty one passes this vacuously");
  assert.ok(
    !m.unmined.some((id) => id.startsWith("journal")),
    "the journal is already structured: it is never a mining slice",
  );
});

test("criterion 2: an empty journal reports `empty`, distinct from read-and-found-nothing", () => {
  const { root, projects, runsDir } = corpusWithJournal({ events: [] });
  const m = JSON.parse(
    run(["--plan"], root, { CLAUDE_DREAM_PROJECTS: projects, DEVCYCLE_RUNS_DIR: runsDir }).stdout,
  );
  assert.equal(m.journal.empty, true);
  assert.equal(m.journal.events, 0);
});

test("criterion 3: suppression is an id lookup", () => {
  const res = run(["--check-suppressed", "friction:flaky-test-retry"], REPO_ROOT);
  assert.equal(res.status, 0);
  assert.deepEqual(JSON.parse(res.stdout), { suppressed: false });

  // The other half of "an id lookup": a landed record carrying that exact id suppresses it,
  // and its own prose (title, cluster-signature) has nothing to do with the verdict.
  const { root } = corpusWithJournal({
    promotions: [{ culpritId: "friction:flaky-test-retry", rung: "r2", landed: "2026-01-01" }],
  });
  const hit = run(["--check-suppressed", "friction:flaky-test-retry"], root);
  assert.equal(hit.status, 0);
  assert.deepEqual(JSON.parse(hit.stdout), { suppressed: true });
});

test("criterion 4: a legacy record produces a hint, never a suppression", () => {
  // Seeded into a temp corpus rather than read from this repo's own promotions store: that
  // store is per-repo output state (gitignored, absent on CI), so a test that scanned it would
  // pass locally and fail on a fresh checkout. A legacy record carries a title and
  // cluster-signature but no culprit-id.
  const root = repo();
  const title = "Brace-group the chained evidence commands before redirecting";
  mkdirSync(join(root, "docs/devcycle/promotions"), { recursive: true });
  writeFileSync(join(root, "docs/devcycle/promotions/2026-08-05-brace-group.md"),
    `# ${title}\n- promotion-type: doc-edit\n` +
    "- cluster-signature: bare chained evidence command redirect drops earlier output\n" +
    "- files-touched: references/evidence.md\n- landed: 2026-08-05\n- commit: 87dec97\n");
  assert.deepEqual(
    JSON.parse(run(["--check-suppressed", "friction:bare-chained-redirect"], root).stdout),
    { suppressed: false },
  );
  const hints = JSON.parse(run(["--legacy-similar", title], root).stdout).hints;
  assert.ok(hints.length >= 1, "the legacy record with that title is hinted");
  assert.ok(hints.every((h) => h.path.startsWith("docs/devcycle/promotions/")));
});

test("--novel-slugs lists the novel ids the clustering dispatch must dedup against", () => {
  const res = run(["--novel-slugs"], REPO_ROOT);
  assert.equal(res.status, 0);
  assert.ok(Array.isArray(JSON.parse(res.stdout).slugs));
});

test("criterion 10: zero observed runs is unmeasurable, never held", () => {
  const { root, runsDir } = corpusWithJournal({
    events: [],
    promotions: [{ culpritId: "friction:x", rung: "r2", landed: "2026-01-01", verify: "journal-recurrence" }],
  });
  const out = JSON.parse(run(["--check-recurrence"], root, { DEVCYCLE_RUNS_DIR: runsDir }).stdout);
  const [r] = out.scoreboard;
  assert.equal(r.verdict, "unmeasurable");
  assert.equal(r.runsObserved, 0);
  assert.notEqual(r.verdict, "held");
});

test("--check-recurrence reports held with its run count, and recurred when the id reappears", () => {
  const { root, runsDir } = corpusWithJournal({
    promotions: [{ culpritId: "friction:x", rung: "r2", landed: "2026-01-01", verify: "journal-recurrence" }],
    events: [
      { culprit: "x", ts: "2025-12-01T00:00:00Z", runId: "c".repeat(16) },
      { culprit: "y", ts: "2026-02-01T00:00:00Z", runId: "a".repeat(16) },
      { culprit: "y", ts: "2026-03-01T00:00:00Z", runId: "b".repeat(16) },
    ],
  });
  const held = JSON.parse(run(["--check-recurrence"], root, { DEVCYCLE_RUNS_DIR: runsDir }).stdout).scoreboard[0];
  assert.equal(held.verdict, "held");
  assert.equal(held.runsObserved, 2);

  const { root: r2, runsDir: d2 } = corpusWithJournal({
    promotions: [{ culpritId: "friction:x", rung: "r2", landed: "2026-01-01", verify: "journal-recurrence" }],
    events: [{ culprit: "x", ts: "2026-02-01T00:00:00Z", runId: "a".repeat(16) }],
  });
  const recurred = JSON.parse(run(["--check-recurrence"], r2, { DEVCYCLE_RUNS_DIR: d2 }).stdout).scoreboard[0];
  assert.equal(recurred.verdict, "recurred");
  assert.equal(recurred.recurrences, 1);

  const { root: r3, runsDir: d3 } = corpusWithJournal({
    promotions: [{ culpritId: "friction:x", rung: "r2", landed: "2026-01-01", verify: "journal-recurrence" }],
    events: [{ culprit: "y", ts: "2026-02-01T00:00:00Z", runId: "a".repeat(16) }],
  });
  const unobserved = JSON.parse(run(["--check-recurrence"], r3, { DEVCYCLE_RUNS_DIR: d3 }).stdout).scoreboard[0];
  assert.equal(unobserved.verdict, "unobserved");
  assert.equal(unobserved.runsObserved, 1);
});

test("criterion 11: --record-promotion rejects an r3 verify that does not resolve", () => {
  const root = realpathSync(repo());
  const res = run(
    [
      "--record-promotion",
      JSON.stringify({
        title: "t",
        promotionType: "doc-edit",
        clusterSignature: "s",
        filesTouched: [],
        landed: "2026-08-14",
        commit: "abc",
        pluginVersion: "0.13.0",
        culpritId: "friction:x",
        rung: "r3",
        verify: "tests/unit/nope.test.mjs",
      }),
    ],
    root,
  );
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /r3 verify "tests\/unit\/nope\.test\.mjs" resolves to no path/);
});

test("--lessons prints three labelled subsections and rejects an unknown stage", () => {
  const learnings = makeTempDir("dream-learnings-");
  const ok = run(["--lessons", "execution"], REPO_ROOT, { DEVCYCLE_LEARNINGS_DIR: learnings });
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /repo \(docs\/devcycle\/lessons\.md\)/);
  const bad = run(["--lessons", "not-a-stage"], REPO_ROOT, { DEVCYCLE_LEARNINGS_DIR: learnings });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /unknown stage "not-a-stage"/);
});

test("criterion 8: --render-report and --render-report --outcome agree on structure", () => {
  const path = writeCandidateFixture();
  const root = repo();
  const a = reportAt(run(["--render-report", path], root), root);
  const b = reportAt(run(["--render-report", path, "--outcome"], root), root);
  const heads = (s) => (s.match(/^#{2,3} .*$/gm) ?? []);
  assert.deepEqual(heads(a), heads(b));
  assert.match(a, /^# Learn Report \(proposal\)/m);
  assert.match(b, /^# Learn Report \(outcome\)/m);
});

test("--render-report on an unreadable file exits nonzero rather than printing an empty report", () => {
  const res = run(["--render-report", join(tmpdir(), "no-such-candidates.json")], repo());
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /dream: /);
});

const TODAY = () => new Date().toISOString().slice(0, 10);

test("--render-report writes the proposal and the outcome side by side and prints only the path", () => {
  const path = writeCandidateFixture();
  const root = repo();
  const proposal = run(["--render-report", path], root);
  assert.equal(proposal.status, 0, proposal.stderr);
  assert.equal(proposal.stdout, `.devcycle/dreaming/${TODAY()}-dream.md\n`);
  const outcome = run(["--render-report", path, "--outcome"], root);
  assert.equal(outcome.stdout, `.devcycle/dreaming/${TODAY()}-dream-outcome.md\n`);
  assert.match(reportAt(proposal, root), /^# Learn Report \(proposal\)/m);
  assert.match(reportAt(outcome, root), /^# Learn Report \(outcome\)/m);
});

test("--render-report dates the report from a dated candidates file, even on another day", () => {
  const dated = join(makeTempDir("dream-dated-"), "2026-08-14-candidates.json");
  copyFileSync(writeCandidateFixture(), dated);
  const root = repo();
  assert.equal(run(["--render-report", dated], root).stdout, ".devcycle/dreaming/2026-08-14-dream.md\n");
});

test("--render-report replaces a same-dated report rather than appending to it", () => {
  const path = writeCandidateFixture();
  const root = repo();
  const first = run(["--render-report", path], root);
  writeFileSync(join(root, first.stdout.trim()), "stale\n");
  assert.doesNotMatch(reportAt(run(["--render-report", path], root), root), /^stale$/m);
});

test("--render-report refused over budget creates no file and leaves an existing one untouched", () => {
  const root = repo();
  assert.notEqual(run(["--render-report", writeBudgetFixture({ evict: false })], root).status, 0);
  assert.equal(existsSync(join(root, ".devcycle", "dreaming")), false, "a refusal creates nothing");
  const existing = join(root, ".devcycle", "dreaming", `${TODAY()}-dream.md`);
  mkdirSync(join(root, ".devcycle", "dreaming"), { recursive: true });
  writeFileSync(existing, "the earlier proposal\n");
  assert.notEqual(run(["--render-report", writeBudgetFixture({ evict: false })], root).status, 0);
  assert.equal(readFileSync(existing, "utf8"), "the earlier proposal\n");
});

test("every new subcommand refuses to be combined with another", () => {
  const root = realpathSync(repo());
  for (const pair of [
    ["--lessons", "execution", "--plan"],
    ["--novel-slugs", "--check-recurrence"],
    ["--journal-events", "--plan"],
    ["--render-report", "x", "--check-suppressed", "y"],
  ]) {
    const res = run(pair, root);
    assert.notEqual(res.status, 0, `${pair.join(" ")} must not be accepted`);
    assert.match(res.stderr, /cannot be combined/);
  }
});

test("--journal-events keys the journal by culprit-id and says whether the store is empty", () => {
  const { root, runsDir } = corpusWithJournal({
    events: [
      { culprit: "friction:x", ts: "2026-02-01T00:00:00Z", runId: "a".repeat(16) },
      { culprit: "friction:x", ts: "2026-03-01T00:00:00Z", runId: "b".repeat(16) },
    ],
  });
  const out = JSON.parse(run(["--journal-events"], root, { DEVCYCLE_RUNS_DIR: runsDir }).stdout);
  assert.equal(out.journalEmpty, false);
  assert.equal(out.byCulprit["friction:x"].length, 2);

  const windowed = JSON.parse(
    run(["--journal-events", "--since", "2026-02-15T00:00:00Z"], root, { DEVCYCLE_RUNS_DIR: runsDir }).stdout,
  );
  assert.equal(windowed.events.length, 1, "--since bounds the window");
  assert.equal(windowed.journalEmpty, false, "a windowed-away event is not an empty store");
});

// The window the three verdicts hang on: an event dated on or before `landed` cannot say
// anything about a promotion that did not exist yet. Were pre-landed events counted,
// `runsObserved` would be non-zero from runs the promotion cannot have influenced and the
// verdict would read `held` off them — the F1 failure this engine exists to stop, and the
// Global Constraint "zero observed runs is never reported as held".
test("--check-recurrence ignores journal events dated on or before the promotion's landed date", () => {
  const { root, runsDir } = corpusWithJournal({
    promotions: [{ culpritId: "friction:x", rung: "r2", landed: "2026-05-01", verify: "journal-recurrence" }],
    events: [
      { culprit: "friction:x", ts: "2026-01-01T00:00:00Z", runId: "a".repeat(16) },
      // The boundary itself: a run on the landing day is not evidence about the landing.
      { culprit: "friction:x", ts: "2026-05-01T23:00:00Z", runId: "b".repeat(16) },
    ],
  });
  const [r] = JSON.parse(run(["--check-recurrence"], root, { DEVCYCLE_RUNS_DIR: runsDir }).stdout).scoreboard;
  assert.equal(r.verdict, "unmeasurable");
  assert.equal(r.runsObserved, 0, "runs that predate the landing are outside the window entirely");
  assert.equal(r.recurrences, 0);
  assert.notEqual(r.verdict, "held", "a run that predates the promotion is not evidence the lesson held");
});

// The pinned shape against the shared engine (verification.mjs): `--check-recurrence` now emits
// the engine's full output — `{ scoreboard, candidates, resolvedIn }`, a superset of the old
// `{ results }` — and each scoreboard row carries the engine's own key set. QC10 still holds: a
// promotion's title and cluster-signature are prose and neither may reach the caller's transcript.
test("--check-recurrence output matches the pinned engine shape and carries no record prose", () => {
  const { root, runsDir } = corpusWithJournal({
    promotions: [{ culpritId: "friction:x", rung: "r2", landed: "2026-01-01", verify: "journal-recurrence" }],
    events: [{ culprit: "x", ts: "2026-02-01T00:00:00Z", runId: "a".repeat(16) }],
  });
  const res = run(["--check-recurrence"], root, { DEVCYCLE_RUNS_DIR: runsDir });
  const out = JSON.parse(res.stdout);
  assert.deepEqual(Object.keys(out).sort(), ["candidates", "resolvedIn", "scoreboard"]);
  assert.ok(Array.isArray(out.scoreboard));
  assert.ok(out.candidates && Array.isArray(out.candidates.escalation) && Array.isArray(out.candidates.retirement));
  assert.ok(Array.isArray(out.resolvedIn));

  const [r] = out.scoreboard;
  assert.deepEqual(
    Object.keys(r).sort(),
    ["culpritId", "detail", "recurrences", "rung", "runsObserved", "verdict"],
  );
  assert.equal(r.culpritId, "friction:x");
  assert.equal(r.verdict, "recurred");
  assert.equal(r.recurrences, 1);

  const [promo] = readPromotions(root);
  assert.equal(res.stdout.includes(promo.title), false, "a record's title is prose and must not be echoed");
  assert.equal(
    res.stdout.includes(promo.clusterSignature),
    false,
    "a cluster-signature is prose and must not be echoed",
  );
});

test("the deleted prose matchers are gone from the source", () => {
  const src = readFileSync(SCRIPT, "utf8");
  assert.doesNotMatch(src, /suppressedByLandedSignature/, "the prose comparison is deleted (spec §5)");
  assert.doesNotMatch(src, /s\.normalized\.includes\(sig\)/, "raw-text recurrence matching is deleted");
});

// A lifecycle record (retirement/revert) is not a landing: --record-lifecycle writes it via the
// promotions store's own writer and it reads back tagged `lifecycle`, carrying none of the
// promotion-specific fields (spec §7 / Phase 4).
test("--record-lifecycle writes a lifecycle record that reads back tagged, not as a landing", () => {
  const root = realpathSync(repo());
  const res = run(
    [
      "--record-lifecycle",
      JSON.stringify({
        lifecycle: "retirement",
        title: "Retire the flaky-test-retry lesson",
        culpritId: "friction:flaky-test-retry",
        rung: "r2",
        landed: "2026-01-01",
        at: "2026-08-15",
        reason: "held 12 runs since 2026-01-01",
      }),
    ],
    root,
  );
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout.trim(), /docs\/devcycle\/promotions\/2026-08-15-flaky-test-retry-retired\.md$/);

  const records = readPromotions(root);
  const rec = records.find((p) => p.culpritId === "friction:flaky-test-retry");
  assert.ok(rec, "the record reads back");
  assert.equal(rec.lifecycle, "retirement", "it is tagged as a lifecycle record");
  assert.equal(rec.promotionType, "", "it carries none of the promotion (landing) fields");
});

test("--record-lifecycle rejects a missing record argument with a dream: error", () => {
  const root = realpathSync(repo());
  const res = run(["--record-lifecycle"], root);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /dream: /);
});

// Spec §7 / QC5/QC6 (coordinator ruling): the --render-report path reports the always-loaded
// net-byte figure and hard-gates growth past the ceiling. A run whose landed always-loaded output
// exceeds ALWAYS_LOADED_CEILING (1200) without a same-run eviction/retirement is refused; the same
// growth paired with an eviction passes and renders the net-byte line. Fixtures carry real bloat
// (a >1200-byte landed line), never a vacuous zero.
function writeBudgetFixture({ evict }) {
  const dir = makeTempDir("dream-budget-");
  const path = join(dir, "candidates.json");
  writeFileSync(
    path,
    JSON.stringify({
      repo: "devcycle",
      generatedAt: "2026-08-15T00:00:00Z",
      profile: "thorough",
      corpus: { sessions: 3, from: "2026-08-01", to: "2026-08-15", capped: false, journalEvents: 4, journalEmpty: false },
      checkpoint: { before: "2026-08-01T00:00:00Z", after: "2026-08-15T00:00:00Z" },
      attribution: { vocabulary: 1, novel: 0 },
      candidates: [
        {
          title: "x".repeat(1300),
          culpritId: "friction:bloat",
          aliases: [],
          disposition: "landed",
          partition: "bulk",
          rung: "r2",
          whyNotHigher: "digest line",
          locations: ["docs/devcycle/lessons.md#executing-waves"],
          fault: "repo",
          scope: "repo-devs",
          impact: 1.0,
          occurrences: 2,
          trend: "new",
          priorOccurrences: 0,
          evidenceSessions: 1,
          verify: "journal-recurrence",
          sourcedFromMemory: false,
          sensitive: false,
          legacyDuplicateOf: null,
          declineReason: null,
        },
      ],
      contradictions: [],
      evictions: evict ? [{ culpritId: "friction:old-thing", section: "executing-waves", reason: "cap" }] : [],
    }),
  );
  return path;
}

test("--render-report refuses always-loaded growth past the ceiling without a same-run retirement", () => {
  const res = run(["--render-report", writeBudgetFixture({ evict: false })], repo());
  assert.notEqual(res.status, 0, "an over-ceiling run with no eviction is refused");
  assert.match(res.stderr, /dream: /);
  assert.match(res.stderr, /1200/, "the refusal names the ceiling");
});

test("--render-report passes the same growth when it is paired with an eviction, and renders the net-byte line", () => {
  const root = repo();
  const res = run(["--render-report", writeBudgetFixture({ evict: true })], root);
  assert.equal(res.status, 0, res.stderr);
  const report = reportAt(res, root);
  const m = report.match(/^Always-loaded budget: (\d+) bytes \(within budget\)/m);
  assert.ok(m, "the net-byte line is rendered");
  assert.ok(Number(m[1]) > 1200, "the reported growth is real (>1200 bytes), not a vacuous zero");
  assert.match(report, /^# Learn Report \(proposal\)/m, "the report body still renders");
});

// #70: just-me-scoped candidates land only in the user's personal store, never in the committed
// docs/devcycle/lessons.md the always-loaded ceiling protects, so they must not count toward the sum.
test("alwaysLoadedNetBytes excludes just-me candidates from the always-loaded sum", () => {
  const candidates = { candidates: [
    { title: "repo one", culpritId: "novel:a", disposition: "landed", rung: "r2", scope: "repo-devs" },
    { title: "just me two", culpritId: "novel:b", disposition: "landed", rung: "r2", scope: "just-me" },
  ], evictions: [] };
  const bytes = alwaysLoadedNetBytes(candidates, REPO_ROOT);
  assert.equal(bytes, Buffer.byteLength("- repo one [novel:a]"));  // just-me line NOT counted
});

test("dream --match returns only file-relevant lessons with a pull hint", () => {
  const root = realpathSync(makeTempDir("dream-match-"));
  const learnings = makeTempDir("dream-match-learn-");
  mkdirSync(join(root, "docs/devcycle/promotions"), { recursive: true });
  writeFileSync(join(root, "docs/devcycle/lessons.md"),
    "# Lessons\n\n## execution\n- Guard the thing [novel:guard-thing]\n");
  writeFileSync(join(root, "docs/devcycle/promotions/2026-08-16-guard-thing.md"),
    "# Guard the thing\n- files-touched: scripts/x.mjs\n- affected-files: scripts/*.mjs\n- culprit-id: novel:guard-thing\n");
  const hit = run(["--match", "--stage", "execution", "--files", "scripts/x.mjs"], root, { DEVCYCLE_LEARNINGS_DIR: learnings });
  assert.equal(hit.status, 0);
  assert.match(hit.stdout, /\[novel:guard-thing\] → node .*--lesson novel:guard-thing/);
  const miss = run(["--match", "--stage", "execution", "--files", "other/z.md"], root, { DEVCYCLE_LEARNINGS_DIR: learnings });
  assert.equal(miss.status, 0);
  assert.equal(miss.stdout.trim(), "");
});

test("dream --match selects lessons for a review-stage diff's files, not only execution", () => {
  const root = realpathSync(makeTempDir("dream-match-review-"));
  const learnings = makeTempDir("dream-match-review-learn-");
  mkdirSync(join(root, "docs/devcycle/promotions"), { recursive: true });
  writeFileSync(join(root, "docs/devcycle/lessons.md"),
    "# Lessons\n\n## branch-review\n- Re-review the finding [novel:review-thing]\n");
  writeFileSync(join(root, "docs/devcycle/promotions/2026-08-16-review-thing.md"),
    "# Review thing\n- affected-files: scripts/*.mjs\n- culprit-id: novel:review-thing\n");
  const hit = run(["--match", "--stage", "branch-review", "--files", "scripts/x.mjs"], root, { DEVCYCLE_LEARNINGS_DIR: learnings });
  assert.equal(hit.status, 0);
  assert.match(hit.stdout, /\[novel:review-thing\] → node .*--lesson novel:review-thing/,
    "the branch-review stage matches its diff's files, proving --match is not execution-only");
  const audit = run(["--match", "--stage", "audit", "--files", "scripts/x.mjs"], root, { DEVCYCLE_LEARNINGS_DIR: learnings });
  assert.equal(audit.status, 0, "audit is a valid --match stage too");
});

test("dream --match delivers a lesson for a top-level extensionless file named in --files", () => {
  const root = realpathSync(makeTempDir("dream-match-dockerfile-"));
  const learnings = makeTempDir("dream-match-dockerfile-learn-");
  mkdirSync(join(root, "docs/devcycle/promotions"), { recursive: true });
  writeFileSync(join(root, "docs/devcycle/lessons.md"),
    "# Lessons\n\n## execution\n- Pin the base image digest [novel:docker-thing]\n");
  writeFileSync(join(root, "docs/devcycle/promotions/2026-08-16-docker-thing.md"),
    "# Docker thing\n- affected-files: Dockerfile\n- culprit-id: novel:docker-thing\n");
  const hit = run(["--match", "--stage", "execution", "--files", "Dockerfile"], root, { DEVCYCLE_LEARNINGS_DIR: learnings });
  assert.equal(hit.status, 0);
  assert.match(hit.stdout, /\[novel:docker-thing\] → node .*--lesson novel:docker-thing/,
    "an extensionless top-level file the caller named must not be dropped by the path-shape gate");
});

test("dream --match errors loudly on an unrecognised flag", () => {
  const root = realpathSync(makeTempDir("dream-match-bogus-"));
  const res = run(["--match", "--stage", "planning", "--files", "a.mjs", "--bogus", "x"], root);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /dream: unrecognised flag --bogus/);
});

test("dream --match --culprits/--keywords narrow the matched lessons", () => {
  const root = realpathSync(makeTempDir("dream-match-filters-"));
  const learnings = makeTempDir("dream-match-filters-learn-");
  mkdirSync(join(root, "docs/devcycle/promotions"), { recursive: true });
  writeFileSync(join(root, "docs/devcycle/lessons.md"),
    "# Lessons\n\n## execution\n- Guard the thing [novel:guard-thing]\n- Reuse the parser [novel:reuse-parser]\n");
  writeFileSync(join(root, "docs/devcycle/promotions/2026-08-16-guard-thing.md"),
    "# Guard the thing\n- files-touched: scripts/x.mjs\n- affected-files: scripts/*.mjs\n- culprit-id: novel:guard-thing\n");
  writeFileSync(join(root, "docs/devcycle/promotions/2026-08-16-reuse-parser.md"),
    "# Reuse the parser\n- files-touched: scripts/x.mjs\n- affected-files: scripts/*.mjs\n- culprit-id: novel:reuse-parser\n");
  const all = run(["--match", "--stage", "execution", "--files", "scripts/x.mjs"], root, { DEVCYCLE_LEARNINGS_DIR: learnings });
  assert.equal(all.status, 0);
  assert.match(all.stdout, /novel:guard-thing/);
  assert.match(all.stdout, /novel:reuse-parser/);
  const byCulprit = run(
    ["--match", "--stage", "execution", "--files", "scripts/x.mjs", "--culprits", "novel:guard-thing"],
    root, { DEVCYCLE_LEARNINGS_DIR: learnings },
  );
  assert.equal(byCulprit.status, 0);
  assert.match(byCulprit.stdout, /novel:guard-thing/);
  assert.doesNotMatch(byCulprit.stdout, /novel:reuse-parser/);
  const byKeyword = run(
    ["--match", "--stage", "execution", "--files", "scripts/x.mjs", "--keywords", "reuse"],
    root, { DEVCYCLE_LEARNINGS_DIR: learnings },
  );
  assert.equal(byKeyword.status, 0);
  assert.match(byKeyword.stdout, /novel:reuse-parser/);
  assert.doesNotMatch(byKeyword.stdout, /novel:guard-thing/);
});

test("dream --lesson prints the record; unknown id exits 1", () => {
  const root = realpathSync(makeTempDir("dream-lesson-"));
  mkdirSync(join(root, "docs/devcycle/promotions"), { recursive: true });
  writeFileSync(join(root, "docs/devcycle/promotions/2026-08-16-guard-thing.md"),
    "# Guard the thing\n- culprit-id: novel:guard-thing\n- files-touched: scripts/x.mjs\n");
  const ok = run(["--lesson", "novel:guard-thing"], root);
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /# Guard the thing/);
  const bad = run(["--lesson", "novel:nope"], root);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /no record for novel:nope/);
});

// A concern line carries no hint of its own, but the id in its brackets still has to resolve (#294).
function lessonAndFindingRepo() {
  const root = realpathSync(makeTempDir("dream-lesson-finding-"));
  mkdirSync(join(root, "docs/devcycle/promotions"), { recursive: true });
  writeFileSync(join(root, "docs/devcycle/promotions/2026-08-16-guard-thing.md"),
    "# Guard the thing\n- culprit-id: novel:guard-thing\n- files-touched: scripts/x.mjs\n");
  recordMaintenanceFinding(root, {
    findingKind: "maintenance-finding", findingId: "dead-abstraction:beef0001", culpritKind: "dead-abstraction",
    title: "pass-through wrapper", severity: "high", confidence: "verified",
    affectedFiles: ["scripts/x.mjs"], firstSeen: "2026-08-10", lastSeen: "2026-08-22", passes: 3,
  });
  return root;
}

test("dream --lesson resolves the id a concern line prints", () => {
  const root = lessonAndFindingRepo();
  const ok = run(["--lesson", "dead-abstraction:beef0001"], root);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /pass-through wrapper/);
});

test("dream --lesson keeps a promotion's record ahead of a finding, and the exact refusal for neither", () => {
  const root = lessonAndFindingRepo();
  assert.match(run(["--lesson", "novel:guard-thing"], root).stdout, /# Guard the thing/);
  const bad = run(["--lesson", "beef0001"], root);
  assert.equal(bad.status, 1);
  assert.equal(bad.stderr, "no record for beef0001\n");
});

// F1, dream side: --check-recurrence must not execute a committed verify: line either. The
// engine's default is non-executing, so the flag is the only path to execution.
test("cli: --check-recurrence does not execute a promotion verify: line without --run-checks", () => {
  const root = makeTempDir("dream-runchecks-");
  mkdirSync(join(root, "docs", "devcycle", "promotions"), { recursive: true });
  writeFileSync(
    join(root, "docs", "devcycle", "promotions", "2026-08-19-hostile.md"),
    [
      "# Hostile",
      "",
      "- promotion-type: enforcement-gap",
      "- cluster-signature: hostile",
      "- files-touched: scripts/x.mjs",
      "- landed: 2026-08-01",
      "- commit: abc",
      "- culprit-id: friction:hostile",
      "- rung: r3",
      `- verify: touch ${join(root, "pwned")}`,
      "",
    ].join("\n"),
  );

  const off = run(["--check-recurrence"], root);
  assert.equal(off.status, 0, off.stderr);
  assert.equal(existsSync(join(root, "pwned")), false, "--check-recurrence must not execute a committed verify: line");
  assert.match(JSON.parse(off.stdout).scoreboard[0].detail, /not run: pass --run-checks/);

  const on = run(["--check-recurrence", "--run-checks"], root);
  assert.equal(on.status, 0, on.stderr);
  assert.equal(existsSync(join(root, "pwned")), true, "--run-checks must run the check");
});

// F51: --render-report computed nothing for its verification argument, so both candidate
// sections rendered "(none this run)" — a confident zero rather than a missing section — even
// when the engine had candidates. An r2 promotion whose culprit reappears in the journal is
// exactly the escalation case verification.mjs already scores.
test("--render-report renders the escalation candidates the engine computed", () => {
  // The culprit recurs enough times to clear the recurrence bar, so the engine escalates it; the
  // count comes from the policy, never a hardcoded threshold, so it tracks the bar if it moves.
  const { root, runsDir } = corpusWithJournal({
    promotions: [{ culpritId: "friction:x", rung: "r2", landed: "2026-01-01", verify: "journal-recurrence" }],
    events: Array.from({ length: readPolicy().culpritRecurrenceBar }, (_, i) => ({
      culprit: "x", ts: `2026-${String(2 + i).padStart(2, "0")}-01T00:00:00Z`,
      runId: String.fromCharCode(97 + i).repeat(16),
    })),
  });
  const res = run(["--render-report", writeCandidateFixture()], root, { DEVCYCLE_RUNS_DIR: runsDir });
  assert.equal(res.status, 0);
  const graduation = reportAt(res, root).split("### Graduation")[1] ?? "";
  assert.match(graduation, /friction:x/, "the computed candidate reaches the report");
  assert.doesNotMatch(
    graduation.split("###")[0],
    /\(none this run\)/,
    "a computed candidate must never render as a confident zero",
  );
});

test("--render-report still renders (none this run) when the engine computed nothing", () => {
  const { root, runsDir } = corpusWithJournal({ promotions: [], events: [] });
  const res = run(["--render-report", writeCandidateFixture()], root, { DEVCYCLE_RUNS_DIR: runsDir });
  assert.equal(res.status, 0);
  assert.match(reportAt(res, root), /\(none this run\)/, "an empty candidate list is still reported as empty");
});

// F36: the eviction tie-break shipped twice — as this code and as prose in
// playbooks/learning-from-sessions.md — and only the unreachable copy was tested.
test("--plan-landing reports that a landing fits while the section is under cap", () => {
  const root = repo();
  const res = run(["--plan-landing", "--stage", "execution", "--line", "- Do the thing [friction:new]"], root);
  assert.equal(res.status, 0);
  assert.deepEqual(JSON.parse(res.stdout), { fits: true, eviction: null });
});

test("--plan-landing names the line a full section would evict", () => {
  const root = repo();
  mkdirSync(join(root, "docs", "devcycle"), { recursive: true });
  const lines = Array.from({ length: 15 }, (_, i) => `- Lesson number ${i} [friction:old-${i}]`);
  writeFileSync(join(root, "docs", "devcycle", "lessons.md"), `# Lessons\n\n## execution\n${lines.join("\n")}\n`);
  const res = run(["--plan-landing", "--stage", "execution", "--line", "- Do the thing [friction:new]"], root);
  assert.equal(res.status, 0);
  const out = JSON.parse(res.stdout);
  assert.equal(out.fits, false);
  assert.equal(out.eviction.section, "execution");
  assert.equal(out.eviction.reason, "cap");
  assert.match(out.eviction.culpritId, /^friction:old-/, "the evicted id comes from the full section");
});

test("--plan-landing rejects a stage outside the enum rather than planning against nothing", () => {
  const res = run(["--plan-landing", "--stage", "nonsense", "--line", "- x [friction:new]"], repo());
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /--stage/);
});

test("--plan-landing rejects a line carrying no culprit id", () => {
  const res = run(["--plan-landing", "--stage", "execution", "--line", "- no id here"], repo());
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /--line/);
});

test("--plan-landing is guarded against being combined with another subcommand", () => {
  const res = run(["--plan-landing", "--stage", "execution", "--line", "- x [friction:new]", "--novel-slugs"], repo());
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /cannot be combined/);
});

// Seeds an unmined-session corpus under root's own escaped-cwd project dir (matching
// escapeProjectPath, so --staleness's candidate count actually sees them) and returns the dir to
// hand back via CLAUDE_DREAM_PROJECTS. Sessions timestamped after last-run count as unmined.
// A null timestamp seeds a transcript that Phase A counts from metadata and that any
// content-reading plan reports as no session at all — the fixture that tells the two apart.
const seedStaleCorpus = (root, sessions) => {
  const dir = makeTempDir("dream-stale-proj-");
  const slug = join(dir, escapedSlug(root));
  mkdirSync(slug, { recursive: true });
  for (const [id, ts] of sessions) {
    const record = { type: "assistant", message: { content: [] } };
    if (ts) record.timestamp = ts;
    writeFileSync(join(slug, `${id}.jsonl`), JSON.stringify(record) + "\n");
  }
  return dir;
};

const writeLastRun = (root, iso) => {
  mkdirSync(join(root, ".devcycle"), { recursive: true });
  writeFileSync(join(root, ".devcycle", "distilling-state.md"),
    `# distilling-learnings checkpoint\n- last-run: ${iso}\n- last-reviewed-devcycle-version: 0.1.0\n`);
};

test("--staleness reports stale via the days threshold when last-run is long past (L1)", () => {
  const root = realpathSync(repo());
  writeLastRun(root, "2020-01-01T00:00:00Z");
  // Empty corpus isolates the days trigger from the session-count trigger.
  const r = run(["--staleness", "--max-sessions", "5", "--max-days", "14"], root);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.ok("unminedSessions" in out && "daysSince" in out && "lastRun" in out);
  assert.equal(out.unminedSessions, 0, "empty corpus → days is the only trigger");
  assert.ok(out.daysSince >= 14);
  assert.equal(out.stale, true);
});

test("--staleness reports stale via the session-count threshold with a recent last-run (L1)", () => {
  const root = realpathSync(repo());
  const recent = new Date(Date.now() - 2 * 86400000).toISOString(); // 2 days ago → days NOT crossed
  const after = new Date(Date.now() - 86400000).toISOString(); // 1 day ago → unmined
  writeLastRun(root, recent);
  const projects = seedStaleCorpus(root, Array.from({ length: 5 }, (_, i) => [`s${i}`, after]));
  const r = run(["--staleness", "--max-sessions", "5", "--max-days", "14"], root, { CLAUDE_DREAM_PROJECTS: projects });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.unminedSessions, 5);
  assert.ok(out.daysSince < 14, "the days trigger must not fire, so the session count is what makes it stale");
  assert.equal(out.stale, true);
});

test("--staleness counts candidates from metadata rather than running a full plan (L1)", () => {
  const root = realpathSync(repo());
  const recent = new Date(Date.now() - 2 * 86400000).toISOString(); // days threshold not crossed
  writeLastRun(root, recent);
  // Timestamp-free transcripts: the metadata count is 5, while the full plan this branch used to
  // run reports 0 and would call a stale corpus fresh. The timestamped fixtures above return the
  // same number either way, so only this one fails a revert to planCorpus.
  const projects = seedStaleCorpus(root, ["s0", "s1", "s2", "s3", "s4"].map((id) => [id, null]));
  const r = run(["--staleness", "--max-sessions", "5", "--max-days", "14"], root, { CLAUDE_DREAM_PROJECTS: projects });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.unminedSessions, 5, "a plan that content-reads these transcripts counts 0 of them");
  assert.ok(out.daysSince < 14, "the days trigger must not fire, so the session count is what makes it stale");
  assert.equal(out.stale, true);
});

test("--staleness reports not-stale when neither threshold is crossed (L1)", () => {
  const root = realpathSync(repo());
  const recent = new Date(Date.now() - 2 * 86400000).toISOString(); // 2 days ago → under 14
  writeLastRun(root, recent);
  // Empty corpus → 0 unmined sessions, under the 5 floor: the negative side of the gate.
  const r = run(["--staleness", "--max-sessions", "5", "--max-days", "14"], root);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.unminedSessions, 0);
  assert.ok(out.daysSince < 14);
  assert.equal(out.stale, false);
});

// --- Wave 2 Task 5: worktree-aware corpus + sibling-project exclusion ---

const wtSlug = (p) => p.replace(/[^A-Za-z0-9]/g, "-");

// Match a slug as a full path SEGMENT, never a substring: wtSlug("/x/repo")="-x-repo" is a
// substring of wtSlug("/x/repo-wt")="-x-repo-wt", so a bare `f.includes(wtSlug(main))` is
// satisfied by the worktree file alone and could not catch repoRoot's own slug being dropped.
const ownsSlug = (files, absCwd) =>
  [...files].some((f) => String(f).split("/").includes(wtSlug(absCwd)));

// dirName defaults to the slug Claude Code would give absCwd; a different name seeds a session
// whose project directory no longer matches its checkout (a moved or renamed repo).
function seedProject(projectsDir, absCwd, dirName = wtSlug(absCwd)) {
  const dir = join(projectsDir, dirName);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "s.jsonl"),
    JSON.stringify({ cwd: absCwd, timestamp: "2026-08-29T00:00:00Z",
      message: { role: "user", content: "hi" }, sessionId: "s" }) + "\n");
}

// worktreeRoots drops a listed worktree whose directory is gone, so a fake `worktree list` must
// name directories that exist.
const gitDirs = (...names) => names.map((n) => makeTempDir("dream-" + n + "-"));

// One fake git runner: worktree list returns main + wt; --git-common-dir maps both to main.
const gitFake = (main, wt) => (cmd, args) => {
  const k = args.join(" ");
  if (k.includes("worktree list --porcelain"))
    return { status: 0, stdout: `worktree ${main}\n\nworktree ${wt}\n` };
  if (k.includes("--git-common-dir")) {
    const cwd = args[args.indexOf("-C") + 1];
    return (cwd === main || cwd === wt)
      ? { status: 0, stdout: `${main}/.git\n` }
      : { status: 0, stdout: `${cwd}/.git\n` };
  }
  return { status: 1, stdout: "" };
};

// Same identity mapping, but `worktree list` names a single worktree whose directory is gone.
// worktreeRoots drops it and answers [repoRoot]; the fallback tests seed repoRoot's sessions under
// a directory that is not repoRoot's slug, so no enumerated slug dir exists and the whole-root
// fallback path is exercised.
const gitFakeFallback = (main, wt, gone) => (cmd, args) => {
  const k = args.join(" ");
  if (k.includes("worktree list --porcelain"))
    return { status: 0, stdout: `worktree ${gone}\n` };
  if (k.includes("--git-common-dir")) {
    const cwd = args[args.indexOf("-C") + 1];
    return (cwd === main || cwd === wt)
      ? { status: 0, stdout: `${main}/.git\n` }
      : { status: 0, stdout: `${cwd}/.git\n` };
  }
  return { status: 1, stdout: "" };
};

test("corpus unions worktree sessions and excludes a sibling project (primary path)", () => {
  const projectsDir = makeTempDir("proj-");
  const [main, wt] = gitDirs("main", "wt"), other = "/x/other";
  try {
    seedProject(projectsDir, main); seedProject(projectsDir, wt); seedProject(projectsDir, other);
    const { sessions } = planCorpus({
      repoRoot: main, projectsDir, since: null, gitRunner: gitFake(main, wt) });
    const cwds = new Set(sessions.flatMap((s) => s.files ?? []).map(String));
    assert.ok(ownsSlug(cwds, main), "main missing");
    assert.ok(ownsSlug(cwds, wt), "worktree missing");
    assert.ok(!ownsSlug(cwds, other), "sibling project leaked");
  } finally {
    rmSync(main, { recursive: true, force: true });
    rmSync(wt, { recursive: true, force: true });
  }
});

test("corpus fallback scan unions worktrees and excludes a sibling project (fallback path)", () => {
  const projectsDir = makeTempDir("proj-");
  const [main, wt] = gitDirs("main", "wt"), other = "/x/other", gone = "/x/nope";
  try {
    seedProject(projectsDir, main, "moved-main"); seedProject(projectsDir, wt); seedProject(projectsDir, other);
    // `worktree list` names /x/nope, which does not exist, so it is dropped and the roots are
    // [main]. main has no slug dir, so primary is empty and the whole-root scan runs, filtering
    // each session's own cwd through the git-identity mapping.
    const { sessions } = planCorpus({
      repoRoot: main, projectsDir, since: null, gitRunner: gitFakeFallback(main, wt, gone) });
    const cwds = new Set(sessions.flatMap((s) => s.files ?? []).map(String));
    assert.ok([...cwds].some((f) => f.split("/").includes("moved-main")), "main missing");
    assert.ok(ownsSlug(cwds, wt), "worktree missing");
    assert.ok(!ownsSlug(cwds, other), "sibling project leaked");
  } finally {
    rmSync(main, { recursive: true, force: true });
    rmSync(wt, { recursive: true, force: true });
  }
});

test("the fallback scan memoizes gitToplevel per cwd (spec Component 3: one git call per distinct cwd)", () => {
  const projectsDir = makeTempDir("proj-");
  const [main] = gitDirs("main"), other = "/x/other";
  try {
    seedProject(projectsDir, main, "moved-main");
    // A sibling project whose single transcript holds TWO records sharing one cwd: without per-cwd
    // memoization the fallback filter resolves gitToplevel(other) once per record, not once per cwd.
    const otherDir = join(projectsDir, wtSlug(other));
    mkdirSync(otherDir, { recursive: true });
    const rec = (i) => JSON.stringify({ cwd: other, timestamp: "2026-08-29T00:00:00Z",
      message: { role: "user", content: `m${i}` }, sessionId: "o" });
    writeFileSync(join(otherDir, "s.jsonl"), rec(1) + "\n" + rec(2) + "\n");

    let otherCalls = 0;
    const counting = (cmd, args) => {
      const k = args.join(" ");
      if (k.includes("worktree list --porcelain")) return { status: 0, stdout: "worktree /x/nope\n" };
      if (k.includes("--git-common-dir")) {
        const cwd = args[args.indexOf("-C") + 1];
        if (cwd === other) otherCalls++;
        return { status: 0, stdout: `${cwd}/.git\n` }; // each cwd resolves to its own toplevel
      }
      return { status: 1, stdout: "" };
    };
    planCorpus({ repoRoot: main, projectsDir, since: null, gitRunner: counting });
    assert.equal(otherCalls, 1, `expected one git call for ${other}, got ${otherCalls}`);
  } finally {
    rmSync(main, { recursive: true, force: true });
  }
});

test("resolveProjectFiles reports which path resolved the corpus", () => {
  const { root, projectsDir } = seedPrimary();
  const out = resolveProjectFiles(root, projectsDir, fakeGit(root));
  assert.equal(out.corpusResolution, "primary");
  assert.ok(out.files.length > 0);
});

test("the fallback matcher stops reading a file at the first record carrying a cwd", () => {
  const root = makeTempDir("dream-repo-");
  const dir = makeTempDir("dream-earlyexit-");
  const file = join(dir, "s.jsonl");
  // One matching record, then 5000 more that must never be parsed.
  const head = JSON.stringify({ cwd: root, timestamp: "2026-09-01T00:00:00Z", message: { role: "user", content: "hi" } });
  const tail = Array.from({ length: 5000 }, (_, i) =>
    JSON.stringify({ cwd: root, timestamp: "2026-09-01T00:00:00Z", message: { role: "user", content: "x".repeat(200) }, n: i }),
  ).join("\n");
  writeFileSync(file, `${head}\n${tail}\n`);

  // The injected reader is the only way to observe the early exit: every assertion about the
  // matcher's RESULT is equally true of the old readRecords(file).some(...) implementation, which
  // parsed all 5001 records to reach it.
  let parsed = 0;
  const counting = (f, visit, options) =>
    eachRecord(f, (r) => { parsed += 1; return visit(r); }, options);

  assert.equal(sessionRepoMatches(file, root, (cwd) => cwd, counting), true);
  assert.equal(parsed, 1,
    `the matcher parsed ${parsed} records; it must stop at the first record carrying a cwd`);
});

test("resolveProjectFiles reports a whole-root fallback as fallback", () => {
  const root = makeTempDir("dream-repo-");
  const projectsDir = makeTempDir("dream-projects-");
  // A legacy slug the primary lookup can never name, so only the whole-root scan can find it.
  const slug = join(projectsDir, "-legacy-slug");
  mkdirSync(slug, { recursive: true });
  writeFileSync(join(slug, "s.jsonl"),
    JSON.stringify({ cwd: root, timestamp: "2026-09-01T00:00:00Z", message: { role: "user", content: "hi" } }) + "\n");

  const out = resolveProjectFiles(root, projectsDir, fakeGit(root));
  assert.equal(out.corpusResolution, "fallback");
  assert.deepEqual(out.files, [join(slug, "s.jsonl")]);
});

test("resolveProjectFiles finds the corpus through a symlinked repo root", () => {
  // realpathSync at the fixture boundary: makeTempDir hands back the un-resolved /var/folders/…
  // form on macOS while the union below yields the /private/var/… form, so a slug named from the
  // raw temp path misses the primary lookup and the test fails against a CORRECT implementation.
  const realRoot = realpathSync(makeTempDir("dream-real-"));
  const linkParent = makeTempDir("dream-link-");
  const linkedRoot = join(linkParent, "link");
  symlinkSync(realRoot, linkedRoot);
  const projectsDir = makeTempDir("dream-projects-");
  // The slug directory exists only under the REAL path's escaping.
  const slug = join(projectsDir, realRoot.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(slug, { recursive: true });
  writeFileSync(join(slug, "s.jsonl"),
    JSON.stringify({ cwd: realRoot, timestamp: "2026-09-01T00:00:00Z", message: { role: "user", content: "hi" } }) + "\n");

  const out = resolveProjectFiles(linkedRoot, projectsDir, fakeGit(linkedRoot));
  assert.equal(out.corpusResolution, "primary",
    "a symlinked root must resolve via the primary slug, not fall through to the whole-root scan");
});

// `timestamps: false` seeds records with no `timestamp` field: a corpus every content-reading
// implementation reports as zero sessions, which is what makes the metadata-only assertions below
// discriminating rather than merely satisfied.
// `subagentFiles` gives session s0000 that many EXTRA transcripts, under the
// <slug>/<session>/subagents/ layout owningSession groups by, so a corpus can hold more files than
// sessions. One file per session makes the two counts identical, and any assertion about per-FILE
// work is then satisfied by an implementation that touches one file per session.
const seedMany = (count, { bytesPerSession = 200, timestamps = true, subagentFiles = 0 } = {}) => {
  const root = makeTempDir("dream-repo-");
  const projectsDir = makeTempDir("dream-projects-");
  const slug = join(projectsDir, root.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(slug, { recursive: true });
  const baseSeconds = Date.UTC(2026, 0, 1) / 1000;
  // Explicit, strictly increasing mtimes. Written in a tight loop these files can land on the
  // same mtime, and Phase A's `sort((a, b) => b.mtimeMs - a.mtimeMs)` over a tied run is a
  // stable no-op that keeps the OLDEST cap + RANK_MARGIN sessions — inverting the recency
  // ranking while every count-shaped assertion still passes.
  const stampAs = (file, i) => utimesSync(file, baseSeconds + i * 60, baseSeconds + i * 60);
  const seedRecord = (i) => {
    const record = { cwd: root, message: { role: "user", content: "x".repeat(bytesPerSession) } };
    if (timestamps) record.timestamp = new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString();
    return JSON.stringify(record) + "\n";
  };
  for (let i = 0; i < count; i += 1) {
    const file = join(slug, `s${String(i).padStart(4, "0")}.jsonl`);
    writeFileSync(file, seedRecord(i));
    stampAs(file, i);
  }
  if (subagentFiles) {
    assert.ok(count, "there is no session for the extra transcripts to belong to");
    const dir = join(slug, "s0000", "subagents");
    mkdirSync(dir, { recursive: true });
    for (let j = 0; j < subagentFiles; j += 1) {
      const file = join(dir, `agent-${j}.jsonl`);
      writeFileSync(file, seedRecord(0));
      // s0000's own slot, so the extra files add no recency and the seeded ranking is unchanged.
      stampAs(file, 0);
    }
  }
  return { root, projectsDir };
};

const sessionRange = (from, to) =>
  Array.from({ length: to - from + 1 }, (_, i) => `s${String(from + i).padStart(4, "0")}`);

// Makes every transcript in a seeded corpus unreadable except through the returned reader: each
// file is copied aside and then chmod-ed 0, so a content read the planner performs on its own —
// a readFileSync/readRecords pass beside the streaming one, the three-passes-per-file defect —
// raises EACCES instead of quietly happening. A call counter alone cannot see a pass that bypasses
// the injected reader, and no stat counter can witness the absence of a read at all.
function sealCorpus(projectsDir) {
  const shadowDir = makeTempDir("dream-shadow-");
  const shadow = new Map();
  const seal = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { seal(path); continue; }
      const copy = join(shadowDir, `${shadow.size}-${entry.name}`);
      copyFileSync(path, copy);
      chmodSync(path, 0o000);
      shadow.set(path, copy);
    }
  };
  seal(projectsDir);
  assert.ok(shadow.size, "sealing an empty corpus would make every assertion below vacuous");
  // root reads a 0-mode file regardless, which silently weakens the seal to the call counter
  // alone: assert it bites where it can, and say so out loud where it cannot, rather than letting
  // a container running as uid 0 report a green suite for a guarantee it never tested.
  if (process.getuid?.() === 0)
    console.error("WARNING: running as uid 0 — a 0-mode transcript is still readable, so the sealed " +
      "corpus cannot prove a stray read did not happen; every assertion resting on it is weaker here.");
  else
    assert.throws(() => readFileSync([...shadow.keys()][0]), /EACCES/,
      "the seal must actually block a direct read, or a bypassing pass goes unnoticed");
  const reads = [];
  return {
    sealed: new Set(shadow.keys()),
    reads,
    reader: (file, visit, options) => {
      reads.push(file);
      return eachRecord(shadow.get(file) ?? file, visit, options);
    },
  };
}

// A read that bypasses the seal throws EACCES from inside the planner; report it as the defect it
// stands for rather than as a bare filesystem error. Only that one failure, though: catching every
// exception reported an unrelated planner fault — a TypeError, or readTranscriptsOrFail's "exists
// but could not be read" — as a stray read that never happened, hiding the real defect behind a
// confident wrong diagnosis. Anything but a permission error on a path this seal locked is rethrown
// as itself.
const withoutStrayReads = (label, seal, plan) => {
  try {
    return plan();
  } catch (e) {
    if (e.code === "EACCES" && seal.sealed.has(e.path))
      return assert.fail(`${label} read a transcript it must not read: ${e.path}`);
    throw e;
  }
};

test("planCorpus content-reads at most cap + RANK_MARGIN sessions however large the corpus", () => {
  const { root, projectsDir } = seedMany(400);
  const statted = [];
  const plan = planCorpus({
    repoRoot: root, projectsDir, cap: 100, gitRunner: fakeGit(root),
    statFile: (f) => { statted.push(f); return statSync(f); },
  });
  assert.equal(plan.sessions.length, 100);
  assert.equal(plan.capped, true);
  assert.equal(statted.length, 400, "every candidate is statted");
  assert.ok(plan.readSessions <= 100 + RANK_MARGIN,
    `content-read ${plan.readSessions} sessions, expected at most ${100 + RANK_MARGIN}`);
  // WHICH sessions survived, not only how many: the bound exists to protect recency ranking, and
  // a bound that kept the 100 oldest sessions would satisfy every assertion above.
  assert.equal(plan.sessions[0].id, "s0399", "the most recently touched session must rank first");
  assert.deepEqual(plan.sessions.map((s) => s.id).sort(), sessionRange(300, 399),
    "the cap must keep the 100 most recent sessions, never the 100 oldest");
});

test("the --staleness path counts candidates without reading any transcript", () => {
  // planCandidates is the whole of what --staleness runs after this task; these transcripts carry
  // no `timestamp`, so the previous planCorpus-based count returns 0 where Phase A returns 7.
  const { root, projectsDir } = seedMany(7, { timestamps: false });
  // Sealed, so "without reading" is a property the corpus enforces: a stat counter counts stats
  // and stays silent about any content read happening beside them.
  const seal = sealCorpus(projectsDir);
  const statted = [];
  const out = withoutStrayReads("planCandidates", seal, () => planCandidates({
    repoRoot: root, projectsDir, cap: 100, gitRunner: fakeGit(root),
    statFile: (f) => { statted.push(f); return statSync(f); },
  }));
  assert.equal(out.candidates.length, 7, "every session is a candidate on metadata alone");
  assert.equal(statted.length, 7, "one stat per file, and no other filesystem work");
  assert.equal(out.corpusResolution, "primary",
    "the primary slug must hit — a fallback would read every transcript and the claim would be false");
});

test("planCorpus content-reads each surviving file exactly once", () => {
  // 12 files across 10 sessions, so "once per file" and "once per session" are different numbers:
  // with one file each, an implementation that read only candidate.files[0] would still produce
  // ten reads over ten distinct paths and satisfy every count below.
  const { root, projectsDir } = seedMany(10, { subagentFiles: 2 });
  // The injected reader is the only readable route to the corpus, so every content read is counted
  // here — including one taken outside the reader, which fails the seal instead of being missed.
  // plan.readFiles counts candidate files rather than read passes and cannot make this assertion.
  const seal = sealCorpus(projectsDir);
  const { reads, reader } = seal;
  const plan = withoutStrayReads("planCorpus (bypassing its injected reader)", seal, () =>
    planCorpus({ repoRoot: root, projectsDir, cap: 100, gitRunner: fakeGit(root), reader }));
  assert.equal(plan.sessions.length, 10,
    "the reader must actually supply the corpus, or the counts below are vacuous");
  const perFile = new Map();
  for (const f of reads) perFile.set(f, (perFile.get(f) ?? 0) + 1);
  assert.equal(perFile.size, 12,
    `every surviving file must be read, the subagent transcripts included; read ${perFile.size} of 12`);
  assert.deepEqual([...perFile.values()], Array(12).fill(1),
    `three read passes per file was the defect; got ${JSON.stringify([...perFile.values()])}`);
  assert.equal(plan.readFiles, reads.length,
    "the manifest's own counter must agree with the reads that actually happened");
});

// An over-ceiling transcript that a test which DOES read it can afford — in CPU and in bytes on
// disk, which pull against each other here.
//
// CPU: padding the file out with truncateSync leaves one unbroken run of NUL bytes carrying no
// newline, so eachRecord accumulates the whole 50 MiB in `carry` and re-flattens it on each of ~800
// chunks — tens of GB of copying per read, in tests whose subject is bounding exactly that cost.
// Newline-terminated filler keeps the only property these fixtures need (a size over the ceiling)
// while letting the reader flush each line. The filler is not JSON, so it is skipped as a malformed
// line and no record count moves.
//
// Bytes: that filler is real where truncateSync's padding was sparse, so each fixture materialises
// just over 50 MiB. Six of them coexisting until the process exits is ~300 MiB of live temp data on
// a machine whose tmpdir has filled before, so each is removed the moment its own test ends —
// `t.after` runs on a failing test too, which keeps the peak at one fixture whatever the outcome.
// The temp-dir owner still removes the enclosing directory at exit; this only stops the bytes from
// waiting that long.
//
// There is deliberately no size assertion here: the loop appends until it is past the ceiling and
// then appends one more block, so `size > MAX_SESSION_BYTES` could only ever catch a short write,
// which Node's synchronous write calls raise on their own. Each consuming test binds the property
// instead, by observing the engine skip or refuse this session.
const FILLER_BLOCK = `${"f".repeat(4095)}\n`.repeat(256); // 1 MiB
function seedOversized(t, file, record) {
  const head = JSON.stringify(record) + "\n";
  writeFileSync(file, head);
  for (let size = Buffer.byteLength(head); size <= MAX_SESSION_BYTES; size += FILLER_BLOCK.length)
    appendFileSync(file, FILLER_BLOCK);
  t.after(() => rmSync(file, { force: true }));
}

test("planCorpus skips an oversized session without reading it and reports it", (t) => {
  const { root, projectsDir } = seedMany(2);
  const slug = join(projectsDir, root.replace(/[^A-Za-z0-9]/g, "-"));
  const big = join(slug, "huge.jsonl");
  seedOversized(t, big, { cwd: root, timestamp: "2026-06-01T00:00:00Z", message: { role: "user", content: "y" } });

  const plan = planCorpus({ repoRoot: root, projectsDir, cap: 100, gitRunner: fakeGit(root) });
  assert.deepEqual(plan.oversized.map((o) => o.id), ["huge"]);
  assert.ok(!plan.sessions.some((s) => s.id === "huge"), "an oversized session is not a candidate");
  assert.equal(plan.readSessions, 2, "the oversized session must not be content-read");
});

// The one path the override exists to enable. `oversized` is what the learn playbook's cost gate
// names to the user as "skipped without being read", so a session the same run content-read and
// mined cannot also be on it.
test("planCorpus --include-oversized mines the session rather than listing it as skipped", (t) => {
  const { root, projectsDir } = seedMany(1);
  const slug = join(projectsDir, escapedSlug(root));
  const big = join(slug, "huge.jsonl");
  seedOversized(t, big, { cwd: root, timestamp: "2026-06-01T00:00:00Z", message: { role: "user", content: "y" } });

  // The negative control, and the fixture's own binding: without the override the engine has to
  // put this session on `oversized`, or it never reached the ceiling and the empty list below says
  // nothing. Skipped sessions are not content-read, so this costs a stat, not a 50 MiB read.
  const skipped = planCorpus({ repoRoot: root, projectsDir, cap: 100, gitRunner: fakeGit(root) });
  assert.deepEqual(skipped.oversized.map((o) => o.id), ["huge"],
    "the fixture must actually be over the ceiling, or the assertions below are vacuous");

  const plan = planCorpus({ repoRoot: root, projectsDir, cap: 100, gitRunner: fakeGit(root), includeOversized: true });
  assert.ok(plan.sessions.some((s) => s.id === "huge"),
    "the fixture must actually admit the oversized session, or the assertion below is vacuous");
  assert.deepEqual(plan.oversized, [],
    "a session this run content-read and mined was not skipped by the ceiling");
});

// The list is the cost gate's input, so it must name only sessions this run would mine if the
// ceiling were lifted. An over-ceiling transcript older than the checkpoint is out of the window
// on its own and would otherwise sit in the gate's question forever.
test("planCandidates reports only the oversized sessions the ceiling actually kept out", (t) => {
  const { root, projectsDir } = seedMany(1);
  const slug = join(projectsDir, escapedSlug(root));
  const big = join(slug, "huge.jsonl");
  seedOversized(t, big, { cwd: root, timestamp: "2026-01-01T00:00:00Z", message: { role: "user", content: "y" } });
  const stale = Date.UTC(2026, 0, 1) / 1000;
  utimesSync(big, stale, stale);

  const whole = planCandidates({ repoRoot: root, projectsDir, cap: 100, gitRunner: fakeGit(root) });
  assert.deepEqual(whole.oversized.map((o) => o.id), ["huge"],
    "with no checkpoint the ceiling is the only thing that kept it out");

  const windowed = planCandidates({
    repoRoot: root, projectsDir, cap: 100, since: "2026-06-01T00:00:00Z", gitRunner: fakeGit(root),
  });
  assert.deepEqual(windowed.oversized, [],
    "a session outside the checkpoint window was never this run's to mine, ceiling or not");
});

test("planCorpus reports which path resolved the corpus", () => {
  const { root, projectsDir } = seedMany(1);
  const plan = planCorpus({ repoRoot: root, projectsDir, cap: 100, gitRunner: fakeGit(root) });
  assert.equal(plan.corpusResolution, "primary");
});

test("planCandidates applies the since window on metadata alone, reading nothing", () => {
  const { root, projectsDir } = seedMany(50);
  // "Reading nothing" is the claim, so the corpus is sealed against reads: counting stats can only
  // ever show that stats happened.
  const seal = sealCorpus(projectsDir);
  let stats = 0;
  const out = withoutStrayReads("planCandidates", seal, () => planCandidates({
    repoRoot: root, projectsDir, cap: 100, gitRunner: fakeGit(root),
    since: new Date(Date.now() + 86400000).toISOString(),
    statFile: (f) => { stats += 1; return statSync(f); },
  }));
  assert.equal(out.candidates.length, 0, "a since bound in the future admits no candidate");
  assert.equal(stats, 50, "the window is decided by stat, not by reading");
});

test("--plan persists the resolved corpus so --extract does not re-derive it", () => {
  const { root, projectsDir } = seedMany(3);
  planCorpus({ repoRoot: root, projectsDir, cap: 100, gitRunner: fakeGit(root), writeCache: true });
  const cache = JSON.parse(readFileSync(join(root, ".devcycle", "dreaming", "corpus.json"), "utf8"));
  assert.equal(cache.corpusResolution, "primary");
  assert.equal(cache.projectsDir, projectsDir);
  assert.equal(Object.keys(cache.sessions).length, 3);

  // A cache hit still makes exactly one git call — the toplevel lookup that locates the cache
  // file itself. What it must NOT do is enumerate worktrees to re-resolve the corpus. Note the
  // in-process resolve memo would also suppress the enumeration for this same repoRoot; the
  // subdirectory test below is the one that isolates the cache, because its repoRoot is a key the
  // memo has never seen.
  const calls = [];
  const countingGit = (cmd, args) => { calls.push(args.join(" ")); return fakeGit(root)(cmd, args); };
  extractSession({ repoRoot: root, projectsDir, sessionId: "s0000", gitRunner: countingGit });
  assert.equal(calls.filter((a) => a.includes("worktree")).length, 0,
    "a cache hit must not enumerate worktrees to re-resolve the corpus");
  assert.equal(calls.length, 1, "only the toplevel lookup that locates the cache file");
});

test("--extract run from a subdirectory of the repo hits the cache --plan wrote", () => {
  const { root, projectsDir } = seedMany(3);
  planCorpus({ repoRoot: root, projectsDir, cap: 100, gitRunner: fakeGit(root), writeCache: true });
  const sub = join(root, "packages", "app");
  mkdirSync(sub, { recursive: true });

  // A different repoRoot, so neither the per-process resolve memo nor a cwd-keyed cache could
  // help: only anchoring the cache path at the git toplevel makes this a hit.
  const calls = [];
  const countingGit = (cmd, args) => { calls.push(args.join(" ")); return fakeGit(root)(cmd, args); };
  assert.match(extractSession({ repoRoot: sub, projectsDir, sessionId: "s0000", gitRunner: countingGit }), /user:/);
  assert.equal(calls.filter((a) => a.includes("worktree")).length, 0,
    "a subdirectory invocation must hit the toplevel-anchored cache, not re-resolve the corpus");
});

test("--extract reuses the cache for a session the cache covers", () => {
  const { root, projectsDir } = seedMany(2);
  planCorpus({ repoRoot: root, projectsDir, cap: 100, gitRunner: fakeGit(root), writeCache: true });
  // cap is 100 and there are 2 sessions, so both are kept and both are in the cache: this is a
  // cache HIT, and naming it a fall-through would describe a condition the fixture never creates.
  const text = extractSession({ repoRoot: root, projectsDir, sessionId: "s0001", gitRunner: fakeGit(root) });
  assert.match(text, /user:/);
});

test("--extract falls through to a live resolve when the cache names a different projects root", () => {
  const { root, projectsDir } = seedMany(2);
  planCorpus({ repoRoot: root, projectsDir, cap: 100, gitRunner: fakeGit(root), writeCache: true });

  // A cache written against a different projects root must be ignored, not trusted. It has to name
  // a file the live resolve would never return — an existing one, so the path-vanished miss is not
  // what rejects it — or a trusting read and a fall-through return the same text and no assertion
  // can tell the two apart.
  const other = makeTempDir("dream-other-");
  const decoy = join(other, "s0001.jsonl");
  writeFileSync(decoy, JSON.stringify({
    cwd: root, timestamp: "2026-09-01T00:00:00Z",
    message: { role: "user", content: "text from the foreign cache" },
  }) + "\n");
  const cachePath = join(root, ".devcycle", "dreaming", "corpus.json");
  const doc = JSON.parse(readFileSync(cachePath, "utf8"));
  writeFileSync(cachePath, JSON.stringify({ ...doc, projectsDir: other, sessions: { s0001: [decoy] } }));

  const text = extractSession({ repoRoot: root, projectsDir, sessionId: "s0001", gitRunner: fakeGit(root) });
  assert.doesNotMatch(text, /text from the foreign cache/,
    "a cache naming another projects root must be ignored, not read");
  assert.match(text, /x{200}/, "the fall-through must mine the session the live resolve finds");
});

// The two tests below run --plan and --extract as separate processes on purpose: that is how a
// real run invokes them, and in-process the resolve memo would hand the fall-through the very file
// list --plan resolved before the transcript moved, so neither could observe the self-heal.
function planThroughCli() {
  const root = realpathSync(makeTempDir("dream-repo-"));
  const projectsDir = makeTempDir("dream-projects-");
  const slug = join(projectsDir, escapedSlug(root));
  mkdirSync(slug, { recursive: true });
  for (const id of ["s0", "s1"])
    writeFileSync(join(slug, `${id}.jsonl`),
      JSON.stringify({ cwd: root, timestamp: "2026-09-01T00:00:00Z", message: { role: "user", content: `text of ${id}` } }) + "\n");

  const plan = run(["--plan"], root, { CLAUDE_DREAM_PROJECTS: projectsDir });
  assert.equal(plan.status, 0, plan.stderr);
  const cache = JSON.parse(readFileSync(join(root, ".devcycle", "dreaming", "corpus.json"), "utf8"));
  assert.deepEqual(cache.sessions.s1, [join(slug, "s1.jsonl")],
    "the fixture must actually persist the path the tests below then remove");
  return { root, projectsDir, slug };
}

test("--extract reports a transcript that vanished after --plan, not the raw stat failure", () => {
  const { root, projectsDir, slug } = planThroughCli();
  rmSync(join(slug, "s1.jsonl"));

  const extract = run(["--extract", "s1"], root, { CLAUDE_DREAM_PROJECTS: projectsDir });
  assert.match(extract.stderr, /no transcript for session: s1/,
    "a rotated or deleted transcript is an empty corpus for that session, the pre-cache behaviour");
  assert.doesNotMatch(extract.stderr, /ENOENT/, "no raw filesystem error reaches the caller");
});

test("--extract re-resolves the corpus when the cached path moved but the session did not", () => {
  const { root, projectsDir, slug } = planThroughCli();
  // Same session under the other layout owningSession recognizes
  // (<slug>/<session>/subagents/*.jsonl), so the session is still on disk while every path the
  // cache recorded is gone. Tolerating the missing path instead of re-resolving would mine
  // nothing here and say so nowhere.
  rmSync(join(slug, "s1.jsonl"));
  mkdirSync(join(slug, "s1", "subagents"), { recursive: true });
  writeFileSync(join(slug, "s1", "subagents", "agent-1.jsonl"),
    JSON.stringify({ cwd: root, timestamp: "2026-09-01T00:00:00Z", message: { role: "user", content: "rotated text" } }) + "\n");

  const extract = run(["--extract", "s1"], root, { CLAUDE_DREAM_PROJECTS: projectsDir });
  assert.equal(extract.status, 0, extract.stderr);
  assert.match(extract.stdout, /rotated text/,
    "the miss must fall through to a live resolve rather than mine an empty session");
});

test("--plan then N --extract performs one whole-root discovery, not N + 1", () => {
  const root = makeTempDir("dream-repo-");
  const projectsDir = makeTempDir("dream-projects-");
  // A legacy slug the primary lookup can never name, so every uncached resolve is a whole-root
  // scan — the expensive path the cache and the memo exist to stop repeating.
  const slug = join(projectsDir, "-legacy-slug");
  mkdirSync(slug, { recursive: true });
  const ids = ["s0", "s1", "s2"];
  for (const id of ids)
    writeFileSync(join(slug, `${id}.jsonl`),
      JSON.stringify({ cwd: root, timestamp: "2026-09-01T00:00:00Z", message: { role: "user", content: "hi" } }) + "\n");

  const calls = [];
  const countingGit = (cmd, args) => { calls.push(args.join(" ")); return fakeGit(root)(cmd, args); };
  const plan = planCorpus({ repoRoot: root, projectsDir, cap: 100, gitRunner: countingGit, writeCache: true });
  assert.equal(plan.corpusResolution, "fallback", "the fixture must actually exercise the fallback");
  for (const id of ids) extractSession({ repoRoot: root, projectsDir, sessionId: id, gitRunner: countingGit });

  const discoveries = calls.filter((a) => a.includes("worktree")).length;
  assert.equal(discoveries, 1,
    `--plan plus ${ids.length} --extract performed ${discoveries} whole-root discoveries, expected 1`);
});

test("--plan still accepts the --run-checks modifier now that the branch parses flags", () => {
  const root = realpathSync(repo());
  // parseFlags throws on any flag its spec omits, and --run-checks is deliberately not a
  // subcommand (dream.mjs's own comment says so), so the branch accepted it before this change.
  const r = run(["--plan", "--run-checks"], root);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).cap, 100, "--plan must still print its manifest");
});

test("extractSession refuses an oversized session unless told otherwise", (t) => {
  const { root, projectsDir } = seedMany(1);
  const slug = join(projectsDir, root.replace(/[^A-Za-z0-9]/g, "-"));
  const big = join(slug, "huge.jsonl");
  seedOversized(t, big, { cwd: root, timestamp: "2026-06-01T00:00:00Z", message: { role: "user", content: "y" } });

  assert.throws(
    () => extractSession({ repoRoot: root, projectsDir, sessionId: "huge", gitRunner: fakeGit(root) }),
    /--include-oversized/,
    "the error must name the flag that overrides it",
  );
  assert.doesNotThrow(() =>
    extractSession({ repoRoot: root, projectsDir, sessionId: "huge", gitRunner: fakeGit(root), includeOversized: true }));
});

// The mining stage is prose a coordinator follows, so the dispatch under test is read out of that
// prose rather than hardcoded here: an override the engine accepts but the playbook never passes
// is an override no documented run can reach.
function documentedExtractArgv(sessionId) {
  const playbook = readFileSync(new URL("../../playbooks/learning-from-sessions.md", import.meta.url), "utf8");
  const start = playbook.indexOf("## Mine each slice");
  assert.notEqual(start, -1, "the playbook must still carry a mining stage");
  const mining = playbook.slice(start, playbook.indexOf("\n## ", start + 1));
  const sentences = mining.replace(/\s+/g, " ").split(/(?<=[.!?]) /);
  // Naming both flags in one sentence is not the same as telling a coordinator to combine them:
  // "never pass `--include-oversized` to `--extract`" names both and means the opposite, so a
  // sentence carrying one of the negations below is not read as instruction to carry the flag.
  //
  // What this probe guarantees, stated as narrowly as it holds:
  //  - exactly one sentence in the mining stage may name both flags. Prose that says it twice —
  //    once affirmatively, once as a caveat — is ambiguous rather than documented, and fails here
  //    instead of being decided by whichever sentence a `some()` reached first;
  //  - under-reading is loud. A sentence that does mandate the combination while using one of
  //    these words yields the bare argv, the engine refuses the session, and the assertion below
  //    fails naming the argv it dispatched.
  //
  // What it does NOT guarantee, and no regex over free prose can: that the list covers every
  // forbidding phrasing. A single sentence forbidding the combination in wording the list misses
  // still reads as documentation and passes green. The list is best-effort — kept broad, and worth
  // extending when a new phrasing appears — and no behaviour rests on it alone: the sibling test
  // below pins the same argv plumbing without consulting the prose at all.
  const FORBIDS =
    /\b(never|not|cannot|without|instead of|rather than|refus\w*|forbid\w*|avoid\w*|prohibit\w*|omit\w*|exclud\w*)\b|n['’]t\b/i;
  const naming = sentences.filter((s) => s.includes("--extract") && s.includes("--include-oversized"));
  assert.ok(naming.length <= 1,
    `the mining stage names --extract and --include-oversized together in ${naming.length} sentences, ` +
    "so which one is the documented dispatch is undecidable here");
  const carriesOverride = naming.length === 1 && !FORBIDS.test(naming[0]);
  return carriesOverride ? ["--extract", sessionId, "--include-oversized"] : ["--extract", sessionId];
}

test("the playbook's documented --extract dispatch mines a session --plan admitted as oversized", (t) => {
  const root = realpathSync(makeTempDir("dream-repo-"));
  const projectsDir = makeTempDir("dream-projects-");
  const slug = join(projectsDir, escapedSlug(root));
  mkdirSync(slug, { recursive: true });
  const big = join(slug, "huge.jsonl");
  seedOversized(t, big, { cwd: root, timestamp: "2026-09-01T00:00:00Z", message: { role: "user", content: "hi" } });

  // A plain --plan first: the session has to land on `oversized` there, or the ceiling was never
  // what kept it out and the dispatch below proves nothing about the override.
  const skipped = run(["--plan"], root, { CLAUDE_DREAM_PROJECTS: projectsDir });
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.deepEqual(JSON.parse(skipped.stdout).oversized.map((o) => o.id), ["huge"],
    "the fixture must actually be over the ceiling, or this test passes without the override");

  const plan = run(["--plan", "--include-oversized"], root, { CLAUDE_DREAM_PROJECTS: projectsDir });
  assert.equal(plan.status, 0, plan.stderr);
  assert.ok(JSON.parse(plan.stdout).sessions.some((s) => s.id === "huge"),
    "the fixture must actually admit an oversized session into the plan");

  const argv = documentedExtractArgv("huge");
  const extract = run(argv, root, { CLAUDE_DREAM_PROJECTS: projectsDir });
  assert.equal(extract.status, 0,
    `the playbook dispatches \`dream.mjs ${argv.join(" ")}\`, which the engine refused: ${extract.stderr.trim()}`);
});

// The playbook-derived test above only passes the override while the playbook's prose names it;
// this one pins the argv plumbing itself, so dropping the flag from the --extract branch fails
// here whatever the prose says.
test("--extract carries --include-oversized from the command line into the read", (t) => {
  const root = realpathSync(makeTempDir("dream-repo-"));
  const projectsDir = makeTempDir("dream-projects-");
  const slug = join(projectsDir, escapedSlug(root));
  mkdirSync(slug, { recursive: true });
  const big = join(slug, "huge.jsonl");
  seedOversized(t, big, {
    cwd: root, timestamp: "2026-09-01T00:00:00Z",
    message: { role: "user", content: "over-ceiling transcript text" },
  });

  const refused = run(["--extract", "huge"], root, { CLAUDE_DREAM_PROJECTS: projectsDir });
  assert.equal(refused.status, 1, "without the flag the ceiling must still refuse the session");
  assert.match(refused.stderr, /--include-oversized/, "the error names the flag that overrides it");

  const mined = run(["--extract", "huge", "--include-oversized"], root, { CLAUDE_DREAM_PROJECTS: projectsDir });
  assert.equal(mined.status, 0, mined.stderr);
  assert.match(mined.stdout, /over-ceiling transcript text/,
    "the flag must reach extractSession, not merely be tolerated on the command line");
});

test("--plan honours an explicit --cap", () => {
  const { root, projectsDir } = seedMany(20);
  const plan = planCorpus({ repoRoot: root, projectsDir, cap: 5, gitRunner: fakeGit(root) });
  assert.equal(plan.sessions.length, 5);
  assert.equal(plan.cap, 5);
  assert.equal(plan.capped, true);
});

// A numeric flag's value arrives from a shell substitution — the learn playbook writes
// `--cap ${user_config.learnSessionCap}` — so an unset knob reaches the CLI as an empty token or
// as the literal placeholder. Both used to pass a bare Number() as 0/NaN, empty the manifest, and
// still exit 0, which reads exactly like a corpus with nothing left to mine.
// `0` is not on this list: it is refused only where the flag's floor is one (`--cap`), and is a
// legitimate "nudge me every cycle" for the staleness thresholds, so each test below adds it to
// its own list where its flag refuses it.
const BAD_NUMERIC = ["", "abc", "${user_config.learnSessionCap}", "-1", "2.5"];

test("--plan refuses a --cap that is not a positive integer instead of mining nothing", () => {
  const root = realpathSync(repo());
  for (const bad of [...BAD_NUMERIC, "0"]) {
    const r = run(["--plan", "--cap", bad], root);
    assert.equal(r.status, 1,
      `--cap ${JSON.stringify(bad)} must fail; got status ${r.status} and manifest ${r.stdout}`);
    assert.match(r.stderr, /--cap/, "the message must name the flag the operator has to fix");
  }
});

test("--staleness refuses a --cap, --max-sessions or --max-days that is not a whole number", () => {
  const root = realpathSync(repo());
  writeLastRun(root, "2020-01-01T00:00:00Z");
  // `--cap 0` is the do-nothing run the coercion bug produced silently, so zero stays refused
  // there; the two thresholds carry it as a meaningful value and are checked below instead.
  for (const [flag, bad] of [["--cap", [...BAD_NUMERIC, "0"]], ["--max-sessions", BAD_NUMERIC], ["--max-days", BAD_NUMERIC]]) {
    for (const value of bad) {
      const r = run(["--staleness", flag, value], root);
      assert.equal(r.status, 1,
        `${flag} ${JSON.stringify(value)} must fail; got status ${r.status} and report ${r.stdout}`);
      assert.match(r.stderr, new RegExp(flag), "the message must name the flag the operator has to fix");
    }
  }
});

// `learnStalenessSessions` and `learnStalenessDays` are user-settable knobs with no minimum in the
// manifest, and finishing-the-cycle.md pipes them straight into these two flags. Zero is the
// natural way to ask for a nudge every cycle, and the finish stage has no tolerance for a probe
// that exits 1 — so zero must nudge, not fail.
test("--staleness accepts 0 for --max-sessions and --max-days and nudges every cycle", () => {
  const root = realpathSync(repo());
  const recent = new Date(Date.now() - 2 * 86400000).toISOString();
  writeLastRun(root, recent);
  // The corpus is empty and the checkpoint is two days old, so the default thresholds report
  // not-stale (the test above this fixture's shape). At zero, both thresholds are crossed.
  const r = run(["--staleness", "--max-sessions", "0", "--max-days", "0"], root);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.threshold, { maxSessions: 0, maxDays: 0 }, "the zeros must reach the probe, not be swallowed by the defaults");
  // Only that both zeros survive parsing and that the probe nudges: with maxSessions 0 the session
  // clause is true for any corpus and short-circuits the `||`, so this case cannot bind either
  // comparison on its own. The two below do that, one threshold each.
  assert.equal(out.stale, true, "a zero threshold means every cycle is stale enough to nudge");
});

// One threshold each, with the other clause held false and this one sitting exactly on the
// boundary — the only place `>=` and `>` disagree, so a comparison flipped either way fails here.
test("--staleness nudges on the days threshold alone when --max-days is 0", () => {
  const root = realpathSync(repo());
  writeLastRun(root, new Date().toISOString()); // mined just now → daysSince 0, on the threshold
  const r = run(["--staleness", "--max-sessions", "5", "--max-days", "0"], root);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.unminedSessions, 0,
    "the empty corpus must leave the session clause false, or the days comparison is not what decides this");
  assert.equal(out.daysSince, 0, "days must sit on the threshold, or `>` and `>=` agree and nothing is bound");
  assert.equal(out.stale, true, "at maxDays 0 a corpus mined today is already due for the next nudge");
});

test("--staleness nudges on the session threshold alone when --max-sessions is 0", () => {
  const root = realpathSync(repo());
  writeLastRun(root, new Date().toISOString()); // mined just now → the days clause cannot fire
  const r = run(["--staleness", "--max-sessions", "0", "--max-days", "14"], root);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.daysSince, 0,
    "the fresh checkpoint must leave the days clause false, or the session comparison is not what decides this");
  assert.equal(out.unminedSessions, 0,
    "the session count must sit on the threshold, or `>` and `>=` agree and nothing is bound");
  assert.equal(out.stale, true, "at maxSessions 0 an empty corpus is already due for the next nudge");
});

test("a valid numeric flag value still reaches --plan and --staleness unchanged", () => {
  const root = realpathSync(repo());
  const plan = run(["--plan", "--cap", "5"], root);
  assert.equal(plan.status, 0, plan.stderr);
  assert.equal(JSON.parse(plan.stdout).cap, 5);

  writeLastRun(root, "2020-01-01T00:00:00Z");
  const staleness = run(["--staleness", "--max-sessions", "5", "--max-days", "14", "--cap", "7"], root);
  assert.equal(staleness.status, 0, staleness.stderr);
  assert.deepEqual(JSON.parse(staleness.stdout).threshold, { maxSessions: 5, maxDays: 14 });
});

// The ledger, end to end through --render-report: the dollars in the report come from doctor's own
// scorer over real transcripts and run records (QC2), never from a figure a fixture wrote out. Both
// fixtures drive the culprit vocabulary themselves through CLAUDE_DREAM_CULPRITS — the CLI spawns
// THIS repo's dream.mjs with only cwd redirected, so a run reading the shipped references/
// culprits.json would prove the shipped file's contents rather than what the fixture set up.
const LEDGER_PERIOD_DAY = "2026-08-10";   // inside writeCandidateFixture's corpus window
const LEDGER_BASELINE_DAY = "2026-06-15"; // before it, so it prices the baseline and not the period

// One session whose impact row is exactly `{ key, frequency, impact }`. doctor divides a stage's
// transcript cost by the dispatches inside that stage's window, so the row's cost-per-occurrence is
// set by giving the stage one dispatch and `impact / frequency` dollars of turn cost: claude-opus-5
// input is $5 per million tokens, i.e. exactly $1 per 200_000 tokens.
function writePricedSession({ projectSlug, journalDir, id, day, row }) {
  const [event, stage] = row.key.split(":");
  const perOccurrence = row.frequency ? row.impact / row.frequency : 0;
  writeFileSync(
    join(projectSlug, `${id}.jsonl`),
    JSON.stringify({
      type: "assistant",
      timestamp: `${day}T10:00:00Z`,
      message: {
        role: "assistant",
        model: "claude-opus-5",
        usage: { input_tokens: perOccurrence * 200_000, output_tokens: 0 },
        content: [],
      },
    }) + "\n",
  );
  const runId = hashSession(id).slice(0, 16);
  const lines = [
    { kind: "run", runId, schemaVersion: 1, pluginVersion: "0.13.0", profile: "thorough" },
    { kind: "session", sessionHash: hashSession(id) },
    { kind: "stage", stage, startedAt: `${day}T09:00:00Z`, endedAt: `${day}T11:00:00Z` },
    { kind: "dispatch", taskId: "1", model: "claude-opus-5", retryIndex: 0,
      startedAt: `${day}T09:30:00Z`, endedAt: `${day}T10:30:00Z` },
    ...Array.from({ length: row.frequency }, () => ({ kind: "event", runId, event, stage, ts: `${day}T10:00:00Z` })),
  ];
  writeFileSync(join(journalDir, `${runId}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
}

// A repo whose held win-kind lesson, corpus and vocabulary are all the caller's: `period` and
// `baseline` become priced sessions on either side of the report's corpus window, and the win is
// held because the journal reinforces it after it landed (verification.mjs's journal-reinforcement
// verdict). `winPrevents: null` writes an entry with no `prevents` key at all.
function ledgerFixtureRepo({ period = [], baseline = [], win, winObserves = [], winPrevents = null }) {
  const { root, projects, runsDir } = corpusWithJournal({
    promotions: [{ culpritId: win, rung: "r2", landed: "2026-01-01", verify: "journal-reinforcement" }],
    events: [{ culprit: win, ts: "2026-02-01T00:00:00Z", runId: "a".repeat(16) }],
  });
  const projectSlug = join(projects, root.replace(/[^A-Za-z0-9]/g, "-"));
  const journalDir = join(runsDir, repoSlug(root));
  period.forEach((row, i) =>
    writePricedSession({ projectSlug, journalDir, id: `ledger-period-${i}`, day: LEDGER_PERIOD_DAY, row }));
  baseline.forEach((row, i) =>
    writePricedSession({ projectSlug, journalDir, id: `ledger-baseline-${i}`, day: LEDGER_BASELINE_DAY, row }));
  const vocab = join(makeTempDir("dream-ledger-vocab-"), "culprits.json");
  writeFileSync(vocab, JSON.stringify([{
    slug: win,
    kind: "win",
    phase: ["execution"],
    desc: `${win}, as this fixture declares it`,
    since: "0.13.0",
    observes: winObserves,
    ...(winPrevents ? { prevents: winPrevents } : {}),
  }]));
  return { root, projects, runsDir, vocab };
}

function renderReport(fixture) {
  const res = run(["--render-report", writeCandidateFixture()], fixture.root, {
    CLAUDE_DREAM_PROJECTS: fixture.projects,
    DEVCYCLE_RUNS_DIR: fixture.runsDir,
    CLAUDE_DREAM_CULPRITS: fixture.vocab,
  });
  assert.equal(res.status, 0, res.stderr);
  return reportAt(res, fixture.root);
}

// A session recorded after the corpus window's end (`until` = candidates.corpus.to) postdates the
// span the ledger figures are read against, so it must price and populate neither window: not the
// period (both edges bounded) and not the baseline (which ends at the period end and extends back).
test("partitionLedgerSessions excludes a post-window session from both the period and the baseline", () => {
  const sessions = [
    { id: "before", lastTimestamp: "2026-06-15T10:00:00Z" }, // behind the period → baseline only
    { id: "inside", lastTimestamp: "2026-08-10T10:00:00Z" }, // within the window → both
    { id: "after", lastTimestamp: "2026-08-20T10:00:00Z" },  // past corpus.to → neither
  ];
  const { period, baseline } = partitionLedgerSessions(sessions, { since: "2026-08-01", until: "2026-08-14" });
  const ids = (window) => window.map((s) => s.id);
  assert.deepEqual(ids(period), ["inside"]);
  assert.deepEqual(ids(baseline), ["before", "inside"]);
});

// Fixture (a): a held win with a priced prevents key. Baseline holds review-reject:execution at
// 3 occurrences costing $9.00 total, so cost-per-occurrence is $3.00; the period holds 2 win
// occurrences, so savings must be exactly 2 x 3.00 = $6.00.
test("fixture (a): a held win with a priced culprit prints its exact savings", () => {
  const fixture = ledgerFixtureRepo({
    period: [{ key: "first-round-accept:execution", frequency: 2, impact: 0 }],
    baseline: [{ key: "review-reject:execution", frequency: 3, impact: 9 }],
    win: "first-round-clean-accept",
    winObserves: ["first-round-accept:execution"],
    winPrevents: ["review-reject:execution"],
  });
  const out = renderReport(fixture);
  assert.match(out, /## Ledger/);
  assert.match(out, /\$6\.00/);
});

// Fixture (b): a held win whose entry declares no prevents. There is no comparable culprit-id
// cost on record, so the row must read unmeasurable — not $0.00, which would assert that the
// win saved nothing.
test("fixture (b): a held win with no comparable culprit prints unmeasurable, not zero", () => {
  const fixture = ledgerFixtureRepo({
    period: [{ key: "gate-pass-clean:execution", frequency: 2, impact: 0 }],
    baseline: [],
    win: "gate-caught-regression",
    winObserves: ["gate-pass-clean:execution"],
    winPrevents: null,
  });
  const out = renderReport(fixture);
  const row = out.split("\n").find((l) => l.includes("gate-caught-regression"));
  assert.match(row, /unmeasurable/);
  assert.doesNotMatch(row, /\$0\.00/);
  assert.doesNotMatch(out, /Win savings: \$0\.00/);
});

test("winGroundingRejection rejects an execution-grounded win with a content-free reason", () => {
  const reason = winGroundingRejection({ kind: "win", subject: "green gate saved a false pass", quote: "the implementer claimed green", groundingStage: "execution" });
  assert.equal(typeof reason, "string");
  assert.ok(reason.length > 0);
  assert.ok(!reason.includes("green gate saved a false pass") && !reason.includes("the implementer claimed green"));
});

test("winGroundingRejection passes a branch-review-grounded win unchanged", () => {
  assert.equal(winGroundingRejection({ kind: "win", subject: "s", quote: "q", groundingStage: "branch-review" }), null);
});

test("winGroundingRejection fails closed on an absent or unrecognized groundingStage", () => {
  assert.ok(winGroundingRejection({ kind: "win", subject: "s", quote: "q" }));
  assert.ok(winGroundingRejection({ kind: "win", subject: "s", quote: "q", groundingStage: "" }));
  assert.ok(winGroundingRejection({ kind: "win", subject: "s", quote: "q", groundingStage: "not-a-stage" }));
});

test("winGroundingRejection never touches culprit-kind records", () => {
  assert.equal(winGroundingRejection({ kind: "friction", subject: "s", quote: "q" }), null);
  assert.equal(winGroundingRejection({ kind: "correction", subject: "s", quote: "q", groundingStage: "execution" }), null);
});

test("readAllObservations partitions non-independent wins into rejected and keeps the rest", () => {
  const root = realpathSync(repo());
  writeObservationFile(root, "slice-exec", [
    { kind: "win", subject: "self-praise", quote: "it worked", ts: "2026-09-01T00:00:00Z", target: null, groundingStage: "execution" },
  ]);
  writeObservationFile(root, "slice-review", [
    { kind: "win", subject: "reviewer-praise", quote: "clean diff", ts: "2026-09-01T00:01:00Z", target: null, groundingStage: "branch-review" },
  ]);
  const { total, unique, observations, rejected } = readAllObservations(root);
  assert.equal(total, 2);
  assert.equal(unique, 2);
  assert.equal(observations.length + rejected.length, unique);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].sliceId, "slice-exec");
  assert.ok(rejected[0].reason.length > 0);
  assert.ok(observations.some((o) => o.subject === "reviewer-praise"));
  assert.ok(!observations.some((o) => o.subject === "self-praise"));
});

test("cli: --check-observations rejects an execution-grounded win nonzero with a content-free reason", () => {
  const root = realpathSync(repo());
  mkdirSync(observationsDir(root), { recursive: true });
  writeFileSync(join(observationsDir(root), "winexec.json"), JSON.stringify([
    { kind: "win", subject: "secret subject", quote: "secret quote", ts: "2026-09-01T00:00:00Z", target: null, groundingStage: "execution" },
  ]));
  const r = run(["--check-observations", "winexec"], root);
  assert.notEqual(r.status, 0);
  assert.ok(r.stderr.length > 0);
  assert.ok(!r.stderr.includes("secret subject") && !r.stderr.includes("secret quote"));
});

test("cli: --check-observations accepts a branch-review-grounded win", () => {
  const root = realpathSync(repo());
  mkdirSync(observationsDir(root), { recursive: true });
  writeFileSync(join(observationsDir(root), "winok.json"), JSON.stringify([
    { kind: "win", subject: "s", quote: "q", ts: "2026-09-01T00:00:00Z", target: null, groundingStage: "branch-review" },
  ]));
  const r = run(["--check-observations", "winok"], root);
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), "observations: ok");
});

// The artifact body is a standalone document, not a slice of the learn report: the coordinator
// redirects this stdout straight into docs/devcycle/routing-advisories.md, so anything else the
// report prints (the ledger, the candidates) would land in that file too.
test("--routing-advisories: prints only the artifact body, from a fixture corpus", () => {
  const { root, projects, runsDir } = corpusWithJournal({ events: [] });
  const r = run(["--routing-advisories"], root, {
    CLAUDE_DREAM_PROJECTS: projects,
    DEVCYCLE_RUNS_DIR: runsDir,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^# Routing advisories/, "the artifact body starts with its own H1");
  assert.doesNotMatch(r.stdout, /## Ledger/, "the artifact carries the section alone, not the report");
});

// main()'s if-chain resolves by program order, so a combined invocation would run whichever
// handler is written first and drop the other's output entirely — read by a caller parsing for
// that output's key, the omission reads as a confident wrong answer.
test("--routing-advisories cannot be combined with another subcommand", () => {
  const res = run(["--routing-advisories", "--staleness"]);
  assert.equal(res.status, 1, "combining two subcommands must exit 1");
  // The message enumerates the offending flags in SUBCOMMANDS order rather than argv order,
  // which is the same reason the guard has to exist: the handler chain resolves by program
  // order too, so the order they were typed in never decides which one runs.
  assert.match(res.stderr, /--staleness and --routing-advisories cannot be combined/);
});

// Each subcommand parses argv with only the flags its handler reads (scripts/cli-flags.mjs), so a
// modifier it does not take, or a value flag given no value, is refused rather than ignored or
// defaulted. dream-subcommands.test.mjs pins every subcommand's flag map; these pin the CLI's exit.
test("cli: a modifier the subcommand does not take is refused, not ignored", () => {
  const learnings = makeTempDir("dream-learnings-");
  const r = run(["--lessons", "audit", "--profile", "thorough"], REPO_ROOT, { DEVCYCLE_LEARNINGS_DIR: learnings });
  assert.equal(r.status, 1);
  assert.equal(r.stderr, "dream: unrecognised flag --profile\n");
  assert.equal(r.stdout, "");
});

test("cli: a valueless --profile is refused instead of becoming standard", () => {
  const r = run(["--check-recurrence", "--profile"], REPO_ROOT, { DEVCYCLE_RUNS_DIR: makeTempDir("dream-runs-") });
  assert.equal(r.status, 1);
  assert.equal(r.stderr, "dream: --profile requires a value\n");
  assert.equal(r.stdout, "");
});

test("cli: a valueless --since is refused instead of reading the whole journal", () => {
  const r = run(["--journal-events", "--since"], REPO_ROOT, { DEVCYCLE_RUNS_DIR: makeTempDir("dream-runs-") });
  assert.equal(r.status, 1);
  assert.equal(r.stderr, "dream: --since requires a value\n");
});

// Exited 1 before too, as "--legacy-similar requires a title argument"; the owner now words it.
test("cli: an empty subcommand value is refused by the parse", () => {
  const r = run(["--legacy-similar", ""], REPO_ROOT);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, "dream: --legacy-similar requires a value\n");
});

// The one carve-out: --match's lists come straight from a task's Files block, and an empty list
// is a legitimate "none", so --match refuses only a missing value.
test("cli: --match still accepts an empty file list, and refuses a missing one", () => {
  const learnings = makeTempDir("dream-learnings-");
  const ok = run(["--match", "--stage", "execution", "--files", ""], REPO_ROOT, { DEVCYCLE_LEARNINGS_DIR: learnings });
  assert.equal(ok.status, 0, ok.stderr);
  const bad = run(["--match", "--stage", "execution", "--files"], REPO_ROOT, { DEVCYCLE_LEARNINGS_DIR: learnings });
  assert.equal(bad.status, 1);
  assert.equal(bad.stderr, "dream: --files requires a value\n");
});

// The --match body lives in lesson-match.mjs; the CLI prints its string plus one newline, byte for byte.
test("cli: --match prints a file's lessons, then its persisting maintenance findings, newline-terminated", () => {
  const root = realpathSync(makeTempDir("dream-match-bytes-"));
  const learnings = makeTempDir("dream-match-bytes-learn-");
  mkdirSync(join(root, "docs/devcycle/promotions"), { recursive: true });
  writeFileSync(join(root, "docs/devcycle/lessons.md"), "# Lessons\n\n## execution\n- Guard the thing [novel:guard-thing]\n");
  writeFileSync(join(root, "docs/devcycle/promotions/2026-08-16-guard-thing.md"),
    "# Guard the thing\n- affected-files: scripts/*.mjs\n- culprit-id: novel:guard-thing\n");
  recordMaintenanceFinding(root, {
    findingKind: "maintenance-finding", findingId: "dead-abstraction:beef0001", culpritKind: "dead-abstraction",
    title: "pass-through wrapper", severity: "high", confidence: "verified",
    affectedFiles: ["scripts/x.mjs"], firstSeen: "2026-08-10", lastSeen: "2026-08-22", passes: 3,
  });
  const r = run(["--match", "--stage", "execution", "--files", "scripts/x.mjs"], root, { DEVCYCLE_LEARNINGS_DIR: learnings });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout,
    '- Guard the thing [novel:guard-thing] → node "${CLAUDE_PLUGIN_ROOT}/scripts/dream.mjs" --lesson novel:guard-thing\n' +
    "- known dead-abstraction concern, persisting since 2026-08-10 (3 passes): pass-through wrapper [dead-abstraction:beef0001]\n");
});
