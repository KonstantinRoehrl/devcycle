import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import {
  bumpLevel,
  nextVersion,
  notesForVersion,
  changelogWithSection,
  changelogWithReleasedMarkers,
  releasingSubjects,
  subjectForVersion,
} from "../../scripts/bump-version.mjs";
import "./helpers.mjs";

test("bumpLevel: a feat subject promotes to minor", () => {
  assert.equal(bumpLevel(["fix(a): x", "feat(b): y"]), "minor");
});

test("bumpLevel: no feat and no breaking change stays patch", () => {
  assert.equal(bumpLevel(["fix(a): x", "docs(b): y", "chore: z"]), "patch");
});

test("bumpLevel: a `!` subject promotes to major even alongside a feat", () => {
  assert.equal(bumpLevel(["feat(a): x", "fix(b)!: y"]), "major");
});

// The bump takes ONE thing from the release: its title, passed as `--subject`. The two tests below
// drive that real path via a subprocess, which pins
// its input contract — not the removal of bumpLevel's `bodies` parameter, which no subprocess test
// can see, because main() has always called bumpLevel([subject]) with a single argument. The
// direct-call test after them is the one that discriminates the removal.
function bumpFixture() {
  const dir = makeTempDir("bump-");
  mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
  writeFileSync(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ version: "0.14.0" }) + "\n");
  return dir;
}

const SCRIPT = fileURLToPath(new URL("../../scripts/bump-version.mjs", import.meta.url));

test("release path: a `!` title is the major trigger, end to end", () => {
  const dir = bumpFixture();
  const r = spawnSync(process.execPath, [SCRIPT, "--subject", "feat(x)!: y", "--dry-run"], {
    cwd: dir,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "major 1.0.0");
});

test("release path: a BREAKING CHANGE trailer is NOT a trigger — no body reaches versioning", () => {
  // The release PR's body is authored by release-pr.yml (`gh pr create --body`), after the bump, so
  // no body text exists for the script to read. A title without `!` stays a patch even
  // when the words appear in it. CONTRIBUTING.md documents `!` as the sole trigger for this reason.
  const dir = bumpFixture();
  const r = spawnSync(
    process.execPath,
    [SCRIPT, "--subject", "fix(x): drop the flag — BREAKING CHANGE: the flag is gone", "--dry-run"],
    { cwd: dir, encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "patch 0.14.1");
});

test("bumpLevel: everything past the subjects argument is ignored, so `bodies` cannot come back", () => {
  // The removed second parameter made a `BREAKING CHANGE:` trailer a major trigger, so this exact
  // call returned "major" before the removal. Nothing in the release path can supply a body.
  assert.equal(bumpLevel(["fix(a): x"], ["BREAKING CHANGE: the flag is gone"]), "patch");
});

test("bumpLevel: subjects that are not Conventional Commits are invisible to versioning", () => {
  // The exact failure the pr-title CI job exists to prevent: a malformed subject
  // contributes nothing, so a "feature" released under one ships no minor bump.
  assert.equal(bumpLevel(["Add dreaming across sessions", "9 fixes"]), "patch");
  assert.deepEqual(releasingSubjects(["Add a thing", "feat: real"]), ["feat: real"]);
});

test("nextVersion: each level moves the right component and zeroes the rest", () => {
  assert.equal(nextVersion("0.11.0", "major"), "1.0.0");
  assert.equal(nextVersion("0.11.4", "minor"), "0.12.0");
  assert.equal(nextVersion("0.11.4", "patch"), "0.11.5");
});

test("nextVersion: a malformed current version fails loudly rather than producing NaN", () => {
  assert.throws(() => nextVersion("0.11", "patch"), /not MAJOR\.MINOR\.PATCH/);
  assert.throws(() => nextVersion("v0.11.0", "patch"), /not MAJOR\.MINOR\.PATCH/);
});

const CHANGELOG = `# Changelog

## 0.12.0

- feat(dream): add dreaming across sessions
- fix(doctor): forward-fill attribution

## 0.11.0

- feat: earlier thing
`;

test("notesForVersion: returns only the requested version's entries", () => {
  assert.equal(
    notesForVersion(CHANGELOG, "0.12.0"),
    "- feat(dream): add dreaming across sessions\n- fix(doctor): forward-fill attribution",
  );
  assert.equal(notesForVersion(CHANGELOG, "0.11.0"), "- feat: earlier thing");
});

test("notesForVersion: an absent or empty section returns null, never an empty release body", () => {
  assert.equal(notesForVersion(CHANGELOG, "9.9.9"), null);
  assert.equal(notesForVersion("# Changelog\n\n## 0.1.0\n\n## 0.0.9\n\n- x\n", "0.1.0"), null);
});

test("notesForVersion: the version is matched literally, not as a regex", () => {
  // "0.1.0" must not match "0x1y0" via the dots-as-wildcards reading.
  assert.equal(notesForVersion("# Changelog\n\n## 0x1y0\n\n- nope\n", "0.1.0"), null);
});

test("changelogWithSection: prepends above every existing section", () => {
  const out = changelogWithSection("# Changelog\n\n## 0.11.0\n\n- old\n", "0.12.0", "- new", "2026-08-13");
  assert.match(out, /^# Changelog\n\n## 0\.12\.0 — 2026-08-13\n\n- new\n\n## 0\.11\.0\n/);
  assert.equal(notesForVersion(out, "0.12.0"), "- new");
  assert.equal(notesForVersion(out, "0.11.0"), "- old");
});

test("notesForVersion reads a dated heading", () => {
  const log = "# Changelog\n\n## 1.2.0 — 2026-08-13\n\n- feat(x): a thing\n\n## 1.1.0 — 2026-08-01\n\n- fix(y): older\n";
  assert.equal(notesForVersion(log, "1.2.0"), "- feat(x): a thing");
  assert.equal(notesForVersion(log, "1.1.0"), "- fix(y): older");
});

test("notesForVersion still reads an undated heading, so an old tag can still be released", () => {
  assert.equal(notesForVersion("# Changelog\n\n## 1.0.0\n\n- feat(x): a thing\n", "1.0.0"), "- feat(x): a thing");
});

test("notesForVersion returns null for an empty dated section rather than the next section", () => {
  const log = "# Changelog\n\n## 1.2.0 — 2026-08-13\n\n## 1.1.0 — 2026-08-01\n\n- fix(y): older\n";
  assert.equal(notesForVersion(log, "1.2.0"), null);
});

test("changelogWithSection writes the date it was given", () => {
  assert.match(
    changelogWithSection("# Changelog\n\n## 1.1.0 — 2026-08-01\n\n- old\n", "1.2.0", "- feat(x): new", "2026-08-13"),
    /^# Changelog\n\n## 1\.2\.0 — 2026-08-13\n\n- feat\(x\): new\n/,
  );
});

test("changelogWithSection refuses a date that is not YYYY-MM-DD rather than writing a bad heading", () => {
  assert.throws(
    () => changelogWithSection("# Changelog\n", "1.2.0", "- feat(x): new", "13-08-2026"),
    /not a YYYY-MM-DD date/,
  );
});

// docs/configuration/config-changelog.md:12-13 promises the release step replaces `version: "unreleased"`
// with the version the change landed in. Before this, no script and no workflow did it — four
// records sat permanently unreleased. These pin the promise.
const FIXTURE_CHANGELOG = `# Config changelog

Prose above the block.

\`\`\`yaml
- version: "0.8.0"
  change: added
  key: gitPolicy
- version: "unreleased"
  change: added
  key: implementerModel
  note: "pool support"
- version: "unreleased"
  change: added
  key: taskReviewerModel
\`\`\`

## A section below the block

Prose that happens to mention version: "unreleased" and must not be touched.

\`\`\`yaml
- version: "unreleased"
  change: added
  key: illustrativeExample
\`\`\`
`;

/** The fixture's first fenced block — everything above the prose section. Assertions about what
 *  was stamped scope to it, because the block below it is deliberately left pending. */
const firstBlockOf = (text) => text.slice(0, text.indexOf("## A section below the block"));

test("changelogWithReleasedMarkers: stamps every pending record with the released version", () => {
  const out = changelogWithReleasedMarkers(FIXTURE_CHANGELOG, "0.15.0");
  assert.equal((out.match(/version: "0\.15\.0"/g) ?? []).length, 2);
  assert.ok(
    !/- version: "unreleased"/.test(firstBlockOf(out)),
    "a record in the parsed block still carries the unreleased marker",
  );
});

test("changelogWithReleasedMarkers: leaves the released records and the prose below the block alone", () => {
  const out = changelogWithReleasedMarkers(FIXTURE_CHANGELOG, "0.15.0");
  assert.match(out, /- version: "0\.8\.0"/, "an already-released record was rewritten");
  assert.match(
    out,
    /Prose that happens to mention version: "unreleased" and must not be touched\./,
    "text outside the first yaml block was rewritten — only the block doctor parses may be stamped"
  );
});

test("changelogWithReleasedMarkers: no pending record is the common case and returns the input unchanged", () => {
  const settled = FIXTURE_CHANGELOG.replaceAll('- version: "unreleased"', '- version: "0.9.0"');
  assert.equal(changelogWithReleasedMarkers(settled, "0.15.0"), settled);
});

test("changelogWithReleasedMarkers: a triple backtick inside a field value does not end the block", () => {
  // Unanchored, the closing-fence match stopped at the first ``` anywhere in the block, so every
  // record below a `note:` quoting a code span went silently unstamped — the rot F13 exists to end.
  const quoting = FIXTURE_CHANGELOG.replace('note: "pool support"', 'note: "written as ``` fenced yaml"');
  const out = changelogWithReleasedMarkers(quoting, "0.15.0");
  assert.equal((out.match(/version: "0\.15\.0"/g) ?? []).length, 2);
});

test("changelogWithReleasedMarkers: a CRLF file is stamped rather than falling into the no-op path", () => {
  // "No fence matched" and "no pending record" both return the input unchanged, so a CRLF file
  // would rot exactly as the unowned marker did, with nothing to distinguish it from a clean run.
  const crlf = FIXTURE_CHANGELOG.replaceAll("\n", "\r\n");
  const out = changelogWithReleasedMarkers(crlf, "0.15.0");
  assert.equal((out.match(/version: "0\.15\.0"/g) ?? []).length, 2);
  assert.ok(!/[^\r]\n/.test(out), "a stamped line lost its CRLF ending");
});

test("release path: a real bump stamps the config changelog alongside plugin.json and CHANGELOG.md", () => {
  const dir = makeTempDir("bump-");
  mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
  mkdirSync(join(dir, "docs", "configuration"), { recursive: true });
  writeFileSync(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ version: "0.14.0" }) + "\n");
  writeFileSync(join(dir, "CHANGELOG.md"), "# Changelog\n\n## 0.14.0 — 2026-08-19\n\n- old\n");
  writeFileSync(join(dir, "docs", "configuration", "config-changelog.md"), FIXTURE_CHANGELOG);

  const r = spawnSync(
    process.execPath,
    [SCRIPT, "--subject", "feat(x): y", "--date", "2026-09-01"],
    { cwd: dir, encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "0.15.0");

  const stamped = readFileSync(join(dir, "docs", "configuration", "config-changelog.md"), "utf8");
  assert.equal((stamped.match(/version: "0\.15\.0"/g) ?? []).length, 2);
  assert.ok(
    !/- version: "unreleased"/.test(firstBlockOf(stamped)),
    "the release left a pending marker behind",
  );
});

// Flag errors are refused before any file is touched. The byte comparison is the proof: a check
// that only asserted the exit status would pass against the old script, which exited 0 after a
// misspelled --dry-run had already written the release.
function releaseFixture() {
  const dir = bumpFixture();
  writeFileSync(join(dir, "CHANGELOG.md"), "# Changelog\n\n## 0.14.0 — 2026-08-19\n\n- old\n");
  const snapshot = () => ["CHANGELOG.md", ".claude-plugin/plugin.json"].map((p) => readFileSync(join(dir, p)));
  return { dir, before: snapshot(), snapshot };
}

const bump = (dir, args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: "utf8" });

test("a misspelled --dry-run is refused and writes nothing", () => {
  const { dir, before, snapshot } = releaseFixture();
  const r = bump(dir, ["--subject", "feat(x): y", "--dryrun"]);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, "bump-version: unrecognised flag --dryrun\n");
  assert.deepEqual(snapshot(), before);
});

test("a valueless --date is refused before anything is written, with or without --dry-run", () => {
  for (const args of [["--subject", "feat(x): y", "--date"], ["--subject", "feat(x): y", "--date", "--dry-run"]]) {
    const { dir, before, snapshot } = releaseFixture();
    const r = bump(dir, args);
    assert.equal(r.status, 1, args.join(" "));
    assert.equal(r.stderr, "bump-version: --date requires a value\n");
    assert.deepEqual(snapshot(), before);
  }
});

test("--dry-run refuses a malformed --date like the real run and writes nothing", () => {
  const { dir, before, snapshot } = releaseFixture();
  const r = bump(dir, ["--subject", "fix: x", "--date", "2026-1-1", "--dry-run"]);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, 'bump-version: release date "2026-1-1" is not a YYYY-MM-DD date\n');
  assert.deepEqual(snapshot(), before);
});

test("an empty --subject or --date is refused like a missing one", () => {
  for (const [args, flag] of [[["--subject", "", "--dry-run"], "--subject"], [["--subject", "feat(x): y", "--date", " "], "--date"]]) {
    const { dir, before, snapshot } = releaseFixture();
    const r = bump(dir, args);
    assert.equal(r.status, 1);
    assert.equal(r.stderr, `bump-version: ${flag} requires a value\n`);
    assert.deepEqual(snapshot(), before);
  }
});

test("--notes-for takes no other flag", () => {
  const { dir } = releaseFixture();
  const r = bump(dir, ["--notes-for", "0.14.0", "--dry-run"]);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, "bump-version: unrecognised flag --dry-run\n");
  const ok = bump(dir, ["--notes-for", "0.14.0"]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout, "- old\n");
});

test("a malformed --date is refused before plugin.json is rewritten", () => {
  const { dir, before, snapshot } = releaseFixture();
  const r = bump(dir, ["--subject", "feat(x): y", "--date", "2026-1-1"]);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, 'bump-version: release date "2026-1-1" is not a YYYY-MM-DD date\n');
  assert.deepEqual(snapshot(), before);
});

test("subjectForVersion reads the release title from the version's first CHANGELOG bullet", () => {
  const log = "# Changelog\n\n## 0.42.0 — 2026-12-20\n\n- feat: one validation per tree\n\nProse.\n\n## 0.41.0 — 2026-12-11\n\n- feat: older\n";
  assert.equal(subjectForVersion(log, "0.42.0"), "feat: one validation per tree");
  assert.equal(subjectForVersion(log, "0.41.0"), "feat: older");
  assert.equal(subjectForVersion(log, "0.40.0"), null);
  assert.equal(subjectForVersion("# Changelog\n\n## 0.42.0 — 2026-12-20\n\nProse only.\n", "0.42.0"), null);
});

test("--subject-for prints the title alone, and fails naming a version that has none", () => {
  const { dir } = releaseFixture();
  writeFileSync(join(dir, "CHANGELOG.md"), "# Changelog\n\n## 0.14.0 — 2026-08-19\n\n- feat: the title\n- fix: more\n");
  const ok = bump(dir, ["--subject-for", "0.14.0"]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout, "feat: the title\n");
  const missing = bump(dir, ["--subject-for", "9.9.9"]);
  assert.equal(missing.status, 1);
  assert.equal(missing.stderr, "bump-version: CHANGELOG.md has no subject bullet for 9.9.9\n");
});

// `--subject` refused this at bump time, but the bullet can be hand-edited before the release PR is opened.
test("--subject-for refuses a title that is not a Conventional Commit, naming it", () => {
  const { dir } = releaseFixture();
  writeFileSync(join(dir, "CHANGELOG.md"), "# Changelog\n\n## 0.14.0 — 2026-08-19\n\n- Add the title\n- fix: more\n");
  const r = bump(dir, ["--subject-for", "0.14.0"]);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, 'bump-version: release title "Add the title" is not a Conventional Commit\n');
  assert.equal(r.stdout, "");
});
