import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import platform from "../../workflows/lib/platform.js";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { recordPath } from "../../src/core/run-store.mjs";
import { gitToplevel } from "../../src/core/git-identity.mjs";
import { cleanEnv, commitAll, GIT_IDENT, makeRepo, sh, spacedPluginCopy, writeInto } from "./helpers.mjs";

process.env.DEVCYCLE_RUNS_DIR = makeTempDir("fast-path-runs-");
const SCRIPT = resolve("scripts/fast-path.mjs");
const RUN = "0123456789abcdef";
const CMD = 'node --test "tests/*.test.mjs"';
const REPORT = ".devcycle/reports/fast.md";
const STATUS = ".devcycle/findings/fast-path-status.md";
const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" }).stdout.trim();
const capture = (exit, body) => `# devcycle-cmd: ${CMD}\n${body}\n# devcycle-duration-ms: 5\n# exit ${exit}\n`;

function cycle({ size = "routine", knobs = "gitPolicy=local-commits-only", file = "src/a.js" } = {}) {
  const dir = makeRepo();
  writeInto(dir, ".gitignore", ".devcycle/\n");
  writeInto(dir, "package.json", "{}");
  commitAll(dir, "chore: base");
  const cut = git(dir, "rev-parse", "--short", "HEAD");
  sh("git", ["switch", "-qc", "fix/x"], { cwd: dir });
  writeInto(dir, file, "export const a = 1;\n");
  commitAll(dir, "fix: x");
  writeInto(dir, ".devcycle/state.md", ["# devcycle state", "- stage: fast-path", `- root: ${dir}`, `- branch: fix/x (cut from main at ${cut})`,
    `- size: ${size}`, `- run: ${RUN}`, `- knobs: ${knobs}`, "- updated: 2026-12-23T10:00:00Z", ""].join("\n"));
  writeInto(dir, ".devcycle/ticket.md", "ticket");
  writeInto(dir, ".devcycle/evidence/fast-before.txt", capture(1, "# tests 1\n# pass 0\n# fail 1"));
  writeInto(dir, ".devcycle/evidence/fast-after.txt", capture(0, "# tests 1\n# pass 1\n# fail 0"));
  return dir;
}
const { DEVCYCLE_DRIVE_TOKEN, CLAUDE_CODE_SESSION_ID, ...base } = cleanEnv();
const run = (cwd, args, env = {}) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: "utf8", env: { ...base, ...env } });
const review = (dir, ...more) => run(dir, ["review", "--class", "red-green", ...more]);
const CLOSE = ["close", "--status", "resolved", "--rounds", "1"];
const read = (dir, rel) => readFileSync(join(dir, rel), "utf8");
const verdict = (dir, text, round = 1) => writeInto(dir, `.devcycle/findings/fast-round-${round}.md`, text);
const rows = (dir) => {
  const p = recordPath(gitToplevel(dir), RUN);
  return existsSync(p) ? readFileSync(p, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
};
function session(dir, tokens, model = "claude-opus-5-5") {
  const projects = makeTempDir("fast-path-projects-");
  const slug = join(projects, platform.projectSlug(gitRoot(dir)));
  mkdirSync(slug, { recursive: true });
  writeFileSync(join(slug, "s1.jsonl"), `${JSON.stringify({ type: "assistant", timestamp: "2026-12-23T10:00:00Z", message: { id: "m1", model, content: [], usage: { input_tokens: 1, cache_read_input_tokens: tokens, cache_creation_input_tokens: 0, output_tokens: 1 } } })}\n`);
  return { CLAUDE_CODE_SESSION_ID: "s1", CLAUDE_DOCTOR_PROJECTS: projects };
}
const gitRoot = (dir) => git(dir, "rev-parse", "--show-toplevel");

test("review writes a report the completeness check accepts and prints the dispatch facts", () => {
  const dir = cycle();
  const r = review(dir);
  assert.equal(r.status, 0, r.stderr);
  const report = read(dir, REPORT);
  assert.ok(report.includes(`- Evidence: red-green | cmd: ${CMD}`));
  assert.match(report, /- Files changed: src\/a\.js/);
  assert.match(report, /- Before: \.devcycle\/evidence\/fast-before\.txt \(exit 1\)/);
  assert.match(report, /- After: \.devcycle\/evidence\/fast-after\.txt \(exit 0\)/);
  assert.match(report, new RegExp(`- Reviewed head: ${git(dir, "rev-parse", "HEAD")}`));
  assert.match(report, /- Deviations: none/);
  assert.match(r.stdout, /^findings: \.devcycle\/findings\/fast-round-1\.md$/m);
  assert.match(r.stdout, /^diff: git diff [0-9a-f]{7,40} [0-9a-f]{7,40}$/m);
  assert.match(r.stdout, /^ticket: \.devcycle\/ticket\.md$/m);
  assert.match(r.stdout, /^reviewer-model: no override$/m);
  assert.match(r.stdout, /^reviewer-effort: inherit$/m);
  assert.doesNotMatch(r.stdout, /^instructions:/m);
});

test("a task-reviewer effort set in the policy reaches review's reviewer-effort line", () => {
  const plugin = spacedPluginCopy();
  const policy = JSON.parse(read(plugin, "references/model-policy.json"));
  policy.roles["task-reviewer"].effort = "low";
  writeInto(plugin, "references/model-policy.json", JSON.stringify(policy));
  // An exported CLAUDE_CODE_EFFORT_LEVEL would make the resolver answer inherit.
  const r = spawnSync(process.execPath, [join(plugin, "scripts/fast-path.mjs"), "review", "--class", "red-green"],
    { cwd: cycle(), encoding: "utf8", env: { ...base, CLAUDE_CODE_EFFORT_LEVEL: "" } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^reviewer-effort: low$/m);
});

test("review's report carries the last 20 lines of the capture, whatever profile an old knobs: line names", () => {
  const body = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n");
  for (const knobs of ["gitPolicy=open-pr", "profile=lean", "profile=thorough"]) {
    const dir = cycle({ knobs });
    writeInto(dir, ".devcycle/evidence/fast-after.txt", capture(0, `${body}\n# tests 1\n# pass 1\n# fail 0`));
    const r = review(dir);
    assert.equal(r.status, 0, r.stderr);
    assert.match(read(dir, REPORT), /- Tail \(after, last 20 lines\):\n {2}line 14\n/, knobs);
  }
});

test("review names the instructions file when triage wrote one, and a pinned reviewer model wins", () => {
  const dir = cycle({ knobs: "subagentModel=claude-sonnet-5-5" });
  writeInto(dir, ".devcycle/instructions.md", "rules");
  const r = review(dir);
  assert.match(r.stdout, /^instructions: \.devcycle\/instructions\.md$/m);
  assert.match(r.stdout, /^reviewer-model: sonnet$/m);
});

test("review names a subset red on a second Before line, and accepts the other two classes", () => {
  const dir = cycle();
  writeInto(dir, ".devcycle/evidence/fast-before.txt", capture(0, "# tests 1\n# pass 1\n# fail 0"));
  assert.equal(review(dir).status, 1, "a red-green report with no red is refused");
  writeInto(dir, ".devcycle/evidence/fast-red.txt", capture(1, "# tests 1\n# pass 0\n# fail 1"));
  assert.equal(review(dir).status, 0);
  assert.match(read(dir, REPORT), /- Before: \.devcycle\/evidence\/fast-red\.txt \(exit 1\)/);
  assert.equal(run(dir, ["review", "--class", "green-green"]).status, 0);
  assert.equal(run(dir, ["review", "--class", "convention"]).status, 0);
});

test("review refuses the wrong stage, the wrong branch, uncommitted tracked files and a missing capture", () => {
  const cases = [
    [(d) => writeInto(d, ".devcycle/state.md", read(d, ".devcycle/state.md").replace("stage: fast-path", "stage: finish")), /stage/],
    [(d) => sh("git", ["switch", "-qc", "other"], { cwd: d }), /branch/],
    [(d) => writeInto(d, "src/a.js", "changed\n"), /uncommitted/],
    [(d) => writeInto(d, ".devcycle/evidence/fast-after.txt", ""), /fast-after\.txt/],
  ];
  for (const [change, why] of cases) {
    const dir = cycle();
    change(dir);
    const r = review(dir);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, why);
  }
});

test("a routine risk signal or second package asks; trivial and --lens-review do not", () => {
  const risky = cycle({ file: "src/auth/login.js" });
  const r = review(risky);
  assert.equal(r.status, 3);
  assert.match(r.stdout, /^ask: .*auth-security/m);
  assert.doesNotMatch(r.stdout, /^findings:/m);
  const lens = review(risky, "--lens-review");
  assert.equal(lens.status, 0, lens.stderr);
  assert.ok(existsSync(join(risky, REPORT)));
  assert.equal(review(cycle({ size: "trivial", file: "src/auth/login.js" })).status, 0);
  const two = cycle();
  writeInto(two, "packages/b/package.json", "{}");
  writeInto(two, "packages/b/b.js", "1;\n");
  commitAll(two, "fix: b");
  assert.equal(review(two).status, 3);
});

test("round 2 diffs only from the head round 1 reviewed", () => {
  const dir = cycle();
  review(dir);
  verdict(dir, "Verdict: needs-changes\nCulprit: novel:x\n");
  const first = git(dir, "rev-parse", "HEAD");
  writeInto(dir, "src/a.js", "export const a = 2;\n");
  commitAll(dir, "fix: y");
  const r = review(dir, "--round", "2");
  assert.ok(r.stdout.includes(`diff: git diff ${first} ${git(dir, "rev-parse", "HEAD")}`), r.stdout);
  assert.equal(review(dir, "--round", "3").status, 1);
});

test("a rerun of round 2 keeps its diff base, and round 2 needs a round 1 report", () => {
  const dir = cycle();
  assert.equal(review(dir, "--round", "2").status, 1);
  review(dir);
  verdict(dir, "Verdict: needs-changes\nCulprit: novel:x\n");
  const first = git(dir, "rev-parse", "HEAD");
  writeInto(dir, "src/a.js", "export const a = 2;\n");
  commitAll(dir, "fix: y");
  review(dir, "--round", "2");
  const again = review(dir, "--round", "2");
  assert.ok(again.stdout.includes(`diff: git diff ${first} ${git(dir, "rev-parse", "HEAD")}`), again.stdout);
  verdict(dir, "Verdict: accept\n");
  assert.match(run(dir, CLOSE).stderr, /fast-round-2\.md/, "a later round was asked for: its findings decide");
});

test("close refuses resolved without an accepting findings file", () => {
  const dir = cycle();
  review(dir);
  assert.match(run(dir, CLOSE).stderr, /fast-round-1\.md/);
  verdict(dir, "Verdict: needs-changes\nCulprit: novel:x\n");
  assert.equal(run(dir, CLOSE).status, 1);
  assert.match(read(dir, ".devcycle/state.md"), /stage: fast-path/);
  assert.equal(run(dir, [...CLOSE, "--lens-review"]).status, 0);
});

test("an accept answers only for the head it read: a later or earlier findings file does not close", () => {
  const dir = cycle();
  review(dir);
  verdict(dir, "Verdict: accept\n");
  review(dir);
  assert.ok(existsSync(join(dir, ".devcycle/findings/fast-round-1.md")), "a rerun on the same head keeps the verdict");
  writeInto(dir, "src/a.js", "export const a = 9;\n");
  commitAll(dir, "fix: more");
  review(dir);
  const after = run(dir, CLOSE);
  assert.equal(after.status, 1, after.stdout);
  assert.match(after.stderr, /fast-round-1\.md/);

  const leftover = cycle();
  verdict(leftover, "Verdict: accept\n");
  review(leftover);
  assert.equal(run(leftover, CLOSE).status, 1, "a findings file from before this review is not its verdict");
});

test("close on continue: status file, one stage row, both marks, the block, and stage finish", () => {
  const dir = cycle();
  review(dir);
  verdict(dir, "Verdict: accept\n");
  const r = run(dir, CLOSE);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(read(dir, STATUS).trim(), "status: resolved rounds: 1/2 residue: none carried-to: none");
  assert.match(r.stdout, /^boundary: continue$/m);
  assert.match(r.stdout, /^handoff: ready \S+$/m);
  assert.match(r.stdout, /^handoff: pending \S+ stage=finish$/m);
  assert.ok(r.stdout.includes("## Handoff\n- Stage completed: fast-path\n- Artifacts:\n  .devcycle/reports/fast.md\n" +
    "  .devcycle/findings/fast-path-status.md\n  .devcycle/findings/fast-round-1.md\n- Lessons read: <fill in: N matched / M consulted>\n" +
    "- Carry-overs: none\n- Context depth: unknown ("), r.stdout);
  assert.match(r.stdout, /- Context action: Continue/);
  assert.match(read(dir, ".devcycle/state.md"), /- stage: finish[\s\S]*- handoff: pending/);
  const stage = rows(dir).filter((x) => x.kind === "stage");
  assert.equal(stage.length, 1);
  assert.equal(stage[0].startedAt, "2026-12-23T10:00:00Z");
  const again = run(dir, CLOSE);
  assert.equal(again.status, 0);
  assert.match(again.stdout, /already closed/);
  assert.equal(rows(dir).filter((x) => x.kind === "stage").length, 1);
});

test("a rerun after a crash before the state write repeats no stage row", () => {
  const dir = cycle();
  review(dir);
  verdict(dir, "Verdict: accept\n");
  const before = read(dir, ".devcycle/state.md");
  run(dir, CLOSE);
  writeInto(dir, ".devcycle/state.md", before);
  assert.equal(run(dir, CLOSE).status, 0);
  assert.equal(rows(dir).filter((x) => x.kind === "stage").length, 1);
});

test("close at the context ceiling says clear and leaves the mark to handoff-mark.mjs", () => {
  const dir = cycle();
  review(dir);
  verdict(dir, "Verdict: accept\n");
  const r = run(dir, CLOSE, session(dir, 900_000));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^boundary: clear$/m);
  assert.doesNotMatch(r.stdout, /^handoff: /m);
  assert.match(r.stdout, /references\/handoff\.md/);
  assert.match(read(dir, ".devcycle/state.md"), /- stage: finish/);
});

test("commits after the reviewed head need a reason, which the report keeps", () => {
  const dir = cycle();
  review(dir);
  verdict(dir, "Verdict: accept\n");
  writeInto(dir, "src/a.js", "export const a = 1; // note\n");
  commitAll(dir, "docs: note");
  const refused = run(dir, CLOSE);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /1 commit/);
  assert.equal(run(dir, [...CLOSE, "--unreviewed", "comment only"]).status, 0);
  assert.match(read(dir, REPORT), /- Unreviewed commits: 1 — comment only/);
});

test("exhausted-with-residue keeps the unreviewed commits for finish without being asked why", () => {
  const dir = cycle();
  review(dir);
  writeInto(dir, "src/a.js", "export const a = 3;\n");
  commitAll(dir, "fix: z");
  const r = run(dir, ["close", "--status", "exhausted-with-residue", "--rounds", "2", "--residue", "1", "--carried-to", "PR description"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(read(dir, REPORT), /- Unreviewed commits: 1 — carried to PR description/);
  assert.match(r.stdout, /^- Carry-overs: .*residue 1 carried to PR description; 1 unreviewed commit/m);
});

test("exhausted-unresolved asks and stays; the settled status then replaces it and archives the old file", () => {
  const dir = cycle();
  review(dir);
  const r = run(dir, ["close", "--status", "exhausted-unresolved", "--rounds", "2"]);
  assert.equal(r.status, 3);
  assert.match(r.stdout, /^ask: /m);
  assert.match(read(dir, ".devcycle/state.md"), /- stage: fast-path/);
  assert.equal(rows(dir).length, 0);
  const settled = run(dir, ["close", "--status", "exhausted-with-residue", "--rounds", "2", "--residue", "1", "--carried-to", "PR description"]);
  assert.equal(settled.status, 0, settled.stderr);
  assert.equal(read(dir, STATUS).trim(), "status: exhausted-with-residue rounds: 2/2 residue: 1 carried-to: PR description");
  const archive = readdirSync(join(dir, ".devcycle")).find((d) => d.startsWith("archive-"));
  assert.ok(existsSync(join(dir, ".devcycle", archive, "fast-path-status.md")));
});

test("close refuses a third round, an unknown status and residue with nowhere to go", () => {
  const dir = cycle();
  assert.equal(run(dir, ["close", "--status", "resolved", "--rounds", "3"]).status, 1);
  assert.equal(run(dir, ["close", "--status", "done", "--rounds", "1"]).status, 1);
  assert.equal(run(dir, ["close", "--status", "exhausted-with-residue", "--rounds", "2"]).status, 1);
});

test("close refuses uncommitted tracked files for every status that would finish the cycle", () => {
  const dir = cycle();
  review(dir);
  verdict(dir, "Verdict: accept\n");
  writeInto(dir, "src/a.js", "unreviewed\n");
  for (const args of [CLOSE, [...CLOSE, "--unreviewed", "why"],
    ["close", "--status", "exhausted-with-residue", "--rounds", "1", "--residue", "1", "--carried-to", "PR description"]]) {
    const r = run(dir, args);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /uncommitted/);
  }
  assert.match(read(dir, ".devcycle/state.md"), /- stage: fast-path/);
  assert.equal(run(dir, ["close", "--status", "exhausted-unresolved", "--rounds", "1"]).status, 3, "it leaves the cycle where it is");
});

test("close refuses another branch and a reviewed head that HEAD no longer contains", () => {
  const elsewhere = cycle();
  review(elsewhere);
  verdict(elsewhere, "Verdict: accept\n");
  sh("git", ["switch", "-qc", "other"], { cwd: elsewhere });
  const wrong = run(elsewhere, CLOSE);
  assert.equal(wrong.status, 1, wrong.stdout);
  assert.match(wrong.stderr, /other is not the recorded branch fix\/x/);

  const rewritten = cycle();
  review(rewritten);
  verdict(rewritten, "Verdict: accept\n");
  sh("git", [...GIT_IDENT, "commit", "-q", "--amend", "-m", "fix: rewritten"], { cwd: rewritten });
  const r = run(rewritten, [...CLOSE, "--unreviewed", "why"]);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /no longer an ancestor of HEAD/);
  assert.match(read(rewritten, ".devcycle/state.md"), /- stage: fast-path/);
});

test("round 2 names the round 1 findings for its reviewer, and refuses without them", () => {
  const dir = cycle();
  assert.doesNotMatch(review(dir).stdout, /^prior-findings:/m);
  writeInto(dir, "src/a.js", "export const a = 2;\n");
  commitAll(dir, "fix: y");
  const missing = review(dir, "--round", "2");
  assert.equal(missing.status, 1, missing.stdout);
  assert.match(missing.stderr, /fast-round-1\.md is missing/);
  assert.equal(review(dir, "--round", "2", "--lens-review").status, 0, "the lens review keeps its own findings");

  const found = cycle();
  review(found);
  verdict(found, "Verdict: needs-changes\nCulprit: novel:x\n");
  writeInto(found, "src/a.js", "export const a = 2;\n");
  commitAll(found, "fix: y");
  const r = review(found, "--round", "2");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^prior-findings: \.devcycle\/findings\/fast-round-1\.md$/m);
});

test("review refuses an unmarked claim in the report before printing any reviewer fact", () => {
  const dir = cycle();
  for (const flag of ["--deviations", "--claims", "--on-device", "--narrowing"]) {
    const r = review(dir, flag, "src/a.js — src/a.js:1 left as is");
    assert.equal(r.status, 1, `${flag}: ${r.stdout}`);
    assert.match(r.stderr, /unverified line-reference claim "src\/a\.js:1"/);
    assert.equal(r.stdout, "");
  }
  assert.equal(review(dir, "--claims", "2 files changed (assumption)").status, 0);
});

test("#868: review prints what the report checks only note, with a task reviewer and without one", () => {
  const dir = cycle();
  assert.doesNotMatch(review(dir).stdout, /^report-note: /m);
  for (const more of [[], ["--lens-review"]]) {
    const r = review(dir, "--claims", "2 files changed", ...more);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^report-note: authored-claims-check: note — .*unverified count claim "2 files"/m, more.join());
  }
});

test("review names a red only when it was captured after this change's before capture", () => {
  const red = ".devcycle/evidence/fast-red.txt";
  const leftover = (dir) => {
    writeInto(dir, red, capture(1, "# tests 1\n# pass 0\n# fail 1"));
    const earlier = new Date(Date.now() - 60_000);
    utimesSync(join(dir, red), earlier, earlier);
  };
  const failing = cycle();
  leftover(failing);
  assert.equal(review(failing).status, 0);
  assert.doesNotMatch(read(failing, REPORT), /fast-red\.txt/);

  const green = cycle();
  writeInto(green, ".devcycle/evidence/fast-before.txt", capture(0, "# tests 1\n# pass 1\n# fail 0"));
  leftover(green);
  assert.equal(review(green).status, 1, "a leftover red is not this change's failing-first proof");
});

const endings = (dir) => rows(dir).filter((x) => x.kind === "session-end" && x.stage === "finish");

test("a rerun after close marked the boundary repeats the boundary and block, and records nothing twice", () => {
  const dir = cycle();
  review(dir);
  verdict(dir, "Verdict: accept\n");
  assert.equal(run(dir, CLOSE, session(dir, 1_000)).status, 0);
  assert.equal(endings(dir).length, 1);
  // The session has moved on since, so a second ready mark would not match the first row.
  const again = run(dir, CLOSE, session(dir, 2_000));
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /^boundary: continue$/m);
  assert.match(again.stdout, /^No clear needed: carry on with finish/m);
  assert.match(again.stdout, /## Handoff\n- Stage completed: fast-path/);
  assert.equal(endings(dir).length, 1);
  assert.equal(rows(dir).filter((x) => x.kind === "stage").length, 1);
});

test("a rerun after close died past the stage change marks the boundary it never marked", () => {
  const dir = cycle();
  review(dir);
  verdict(dir, "Verdict: accept\n");
  writeInto(dir, ".devcycle/state.md", read(dir, ".devcycle/state.md").replace("stage: fast-path", "stage: finish"));
  const r = run(dir, CLOSE, session(dir, 1_000));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^boundary: continue$/m);
  assert.match(r.stdout, /^handoff: ready \S+$/m);
  assert.match(r.stdout, /## Handoff\n- Stage completed: fast-path/);
  assert.match(read(dir, ".devcycle/state.md"), /- handoff: pending/);
  assert.equal(endings(dir).length, 1);
  assert.equal(rows(dir).filter((x) => x.kind === "stage").length, 0, "the stage row precedes the stage change");
});

test("review and close refuse a delegated cycle until the delegation is withdrawn (#722)", () => {
  const dir = cycle();
  const before = read(dir, ".devcycle/state.md");
  writeInto(dir, ".devcycle/state.md", `${before}- delegated: triage, brainstorm — "you decide, spec approval included"\n`);
  for (const args of [["review", "--class", "red-green"], CLOSE]) {
    const r = run(dir, args);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /a delegated cycle takes no short path/);
  }
  writeInto(dir, ".devcycle/state.md", `${before}- delegated: withdrawn 2026-12-27T20:00:00Z\n`);
  const r = review(dir);
  assert.equal(r.status, 0, r.stderr);
});

test("close records what each fast-path review round found (#691)", () => {
  const dir = cycle();
  assert.equal(review(dir).status, 0);
  verdict(dir, "Verdict: accept\n\n1. [low] a finding\n");
  const r = run(dir, CLOSE);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(rows(dir).filter((row) => row.kind === "findings").map((row) => [row.caughtAt, row.task, row.round, row.counts]),
    [["task-review", "fast", 1, { "low-unverified": 1 }]]);
  assert.doesNotMatch(r.stdout, /findings not recorded/);
});

// #809: Gradle prints this whether or not a test ran.
function unreadableCycle() {
  const dir = cycle();
  writeInto(dir, ".devcycle/evidence/fast-before.txt", capture(1, "ATest > a() FAILED"));
  writeInto(dir, ".devcycle/evidence/fast-after.txt", capture(0, "> Task :test\n\nBUILD SUCCESSFUL in 15s"));
  return dir;
}
const PROOF = ".devcycle/evidence/fast-before.txt — ATest > a() FAILED";

test("#809: review asks for proof of a run devcycle cannot read, and close holds the accept to it", () => {
  assert.doesNotMatch(review(cycle()).stdout, /^test-proof:/m);
  const dir = unreadableCycle();
  const r = review(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^test-proof: .*`Tests ran: <file> — <one line of that file>`/m);
  verdict(dir, "Verdict: accept\n");
  const refused = run(dir, CLOSE);
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stderr, /resolved needs proof that a test ran: .*fast-after\.txt/);
  assert.match(refused.stderr, /dispatch the task reviewer again for round 1 with this reason and the test-proof: line/);
  assert.match(read(dir, ".devcycle/state.md"), /stage: fast-path/);
  verdict(dir, `Verdict: accept\nTests ran: ${PROOF}\n`);
  assert.equal(run(dir, CLOSE).status, 0);
});

test("#809: under --lens-review a run devcycle cannot read still goes to the task reviewer, whose line is the proof", () => {
  assert.equal(review(cycle(), "--lens-review").stdout.trim(), `report: ${REPORT}`);
  const dir = unreadableCycle();
  const r = review(dir, "--lens-review");
  assert.equal(r.status, 0, r.stderr);
  for (const line of [/^reviewer-model: /m, /^diff: git diff /m, /^findings: \.devcycle\/findings\/fast-round-1\.md$/m,
    /^test-proof: .*Reject unless one did\..*A line that only says the build succeeded proves nothing/m])
    assert.match(r.stdout, line);
  const lens = [...CLOSE, "--lens-review"];
  assert.match(run(dir, lens).stderr, /resolved needs an accepting \.devcycle\/findings\/fast-round-1\.md/);
  assert.match(run(dir, [...lens, "--tests-ran", PROOF]).stderr, /unrecognised flag --tests-ran/, "the session cannot write the proof itself");
  verdict(dir, "Verdict: needs-changes\nCulprit: novel:no-test-ran\n");
  assert.match(run(dir, lens).stderr, /verdict needs-changes/);
  verdict(dir, "Verdict: accept\n");
  assert.match(run(dir, lens).stderr, /resolved needs proof that a test ran/);
  assert.match(read(dir, ".devcycle/state.md"), /stage: fast-path/);
  verdict(dir, `Verdict: accept\nTests ran: ${PROOF}\n`);
  assert.equal(run(dir, lens).status, 0);
});

test("#809: under --lens-review the round 2 task reviewer is given what the round 1 one found", () => {
  const dir = unreadableCycle();
  review(dir, "--lens-review");
  verdict(dir, "Verdict: needs-changes\nCulprit: novel:x\n");
  writeInto(dir, "src/a.js", "export const a = 2;\n");
  commitAll(dir, "fix: y");
  const r = review(dir, "--round", "2", "--lens-review");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^prior-findings: \.devcycle\/findings\/fast-round-1\.md$/m);
});

test("#809: review refuses an after capture in which no test ran", () => {
  const dir = cycle();
  writeInto(dir, ".devcycle/evidence/fast-after.txt", capture(0, "# tests 0\n# pass 0\n# fail 0"));
  assert.match(review(dir).stderr, /shows that no test ran/);
});
