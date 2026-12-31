import { makeFakeBin } from "./helpers.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import {
  normalizeComments, wrapPaste, normalizeBody, commentKey, djb2,
  dedupeAgainst, priorKeysFrom, intake, defaultGhRunner,
} from "../../scripts/pr-review-intake.mjs";

test("normalizeComments drops resolved threads by REST comment id and keeps diff_hunk + in_reply_to", () => {
  // resolvedThreadIds carries the REST inline-comment ids of comments in GitHub-resolved threads
  // (databaseId of each resolved PullRequestReviewThread's comments) — the ids that match c.id.
  const out = normalizeComments({
    inline: [
      { id: 1, user: { login: "a" }, body: "x", path: "f.js", line: 3, diff_hunk: "@@", in_reply_to_id: null },
      { id: 2, user: { login: "b" }, body: "y", path: "g.js", line: 4, diff_hunk: "@@2", in_reply_to_id: 1 },
    ],
    resolvedThreadIds: [2],
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 1);
  assert.equal(out[0].kind, "inline");
  assert.equal(out[0].diff_hunk, "@@");
  assert.equal(out[0].resolved, false);
});

test("intake drops a GitHub-resolved thread's comment against a realistic defaultGhRunner response", () => {
  // Realistic wiring: defaultGhRunner reads inline comments (REST) plus reviewThreads (GraphQL),
  // correlating resolution to REST ids via each resolved thread's comments' databaseId. Comment 100
  // lives in a resolved thread; comment 200 does not. Only 100 must be dropped.
  const inline = [
    { id: 100, user: { login: "bot" }, body: "resolved take", path: "a.js", line: 1, diff_hunk: "@@", in_reply_to_id: null },
    { id: 200, user: { login: "human" }, body: "open take", path: "b.js", line: 2, diff_hunk: "@@", in_reply_to_id: null },
  ];
  const graphql = {
    data: {
      repository: {
        pullRequest: {
          reviewThreads: {
            nodes: [
              { isResolved: true, comments: { nodes: [{ databaseId: 100 }] } },
              { isResolved: false, comments: { nodes: [{ databaseId: 200 }] } },
            ],
          },
        },
      },
    },
  };
  const exec = (_bin, args) => {
    if (args.includes("graphql")) return JSON.stringify(graphql);
    if (args.some((a) => a.endsWith("/pulls/5/comments"))) return JSON.stringify(inline);
    return "[]";
  };
  const env = intake({
    repo: "o/r", pr: 5, mode: "gh", scratchDir: ".devcycle/tmp",
    ghRunner: (repo, pr) => defaultGhRunner(repo, pr, exec),
    redactRunner: (d) => d,
  });
  assert.equal(env.available, true);
  assert.equal(env.counts.fetched, 2);
  assert.equal(env.counts.resolvedDropped, 1);
  assert.equal(env.comments.length, 1);
  assert.equal(env.comments[0].id, 200);
});

test("wrapPaste makes one pr-level entry per paragraph with author (pasted)", () => {
  const out = wrapPaste("first comment\n\nsecond comment");
  assert.equal(out.length, 2);
  assert.deepEqual(out.map((c) => c.author), ["(pasted)", "(pasted)"]);
  assert.equal(out[0].id, null);
  assert.equal(out[0].kind, "pr-level");
  assert.equal(out[1].body, "second comment");
});

test("commentKey is stable under body whitespace normalization", () => {
  const a = commentKey({ path: "f.js", line: 3, body: "Use  the\twrapper" });
  const b = commentKey({ path: "f.js", line: 3, body: "Use the wrapper\n" });
  assert.equal(a, b);
  assert.notEqual(a, commentKey({ path: "f.js", line: 4, body: "Use the wrapper" }));
});

test("dedupeAgainst drops repeats and keeps fresh", () => {
  const prior = priorKeysFrom([JSON.stringify({ comments: [{ path: "f.js", line: 3, body: "same" }] })]);
  const { kept, dropped } = dedupeAgainst(
    [{ path: "f.js", line: 3, body: "same" }, { path: "f.js", line: 9, body: "new" }],
    prior,
  );
  assert.equal(kept.length, 1);
  assert.equal(dropped.length, 1);
  assert.equal(kept[0].line, 9);
});

test("intake degrades to {available:false, reason} when gh throws", () => {
  const throwingGh = () => { throw new Error("gh not installed"); };
  const noRedact = (dir) => dir;
  const env = intake({ repo: "o/r", pr: 5, mode: "gh", scratchDir: ".devcycle/tmp", ghRunner: throwingGh, redactRunner: noRedact });
  assert.equal(env.available, false);
  assert.match(env.reason, /gh not installed/);
  assert.deepEqual(env.comments, []);
});

test("defaultGhRunner fails closed: a single failing read throws, never fabricates an empty result", () => {
  // Three REST reads succeed with empty arrays; the graphql review-threads read fails (rate limit).
  // A fail-OPEN runner would swallow that and return a truthy { …, resolvedThreadIds: [] } that is
  // indistinguishable from a PR with no comments; fail-CLOSED must let it throw so intake degrades.
  const exec = (_bin, args) => {
    if (args.includes("graphql")) throw new Error("gh api: HTTP 429 rate limited");
    return "[]";
  };
  assert.throws(() => defaultGhRunner("o/r", 5, exec), /429/);
});

test("intake degrades to {available:false, reason} on a partial gh read failure, not just a top-level throw", () => {
  const exec = (_bin, args) => {
    if (args.includes("graphql")) throw new Error("gh api: HTTP 429 rate limited");
    return "[]";
  };
  const env = intake({
    repo: "o/r", pr: 5, mode: "gh", scratchDir: ".devcycle/tmp",
    ghRunner: (repo, pr) => defaultGhRunner(repo, pr, exec),
    redactRunner: (d) => d,
  });
  assert.equal(env.available, false);
  assert.match(env.reason, /429/);
  assert.deepEqual(env.comments, []);
});

test("the intake script never calls a mutating gh subcommand", () => {
  const src = readFileSync(new URL("../../scripts/pr-review-intake.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /-X\s+(POST|PATCH|PUT|DELETE)/);
  assert.doesNotMatch(src, /resolveReviewThread/);
  assert.doesNotMatch(src, /\bgh\b[^\n]*\b(pr|api)\b[^\n]*\b(merge|close|edit|review|comment)\b\s+--/);
  // A gh-api reply post is POST-by-default with a `-f/-F body=` field (or --field/--raw-field);
  // that idiom carries no `-X POST`, so the checks above miss it. This is read-only intake: reject
  // any field-flagged `body=` write while still permitting the reviewThreads GraphQL read (which
  // only passes `-F owner=/name=/pr=`, never `body=`) and the three REST reads.
  assert.doesNotMatch(src, /-(?:f|F|-field|-raw-field)\s+["']?body=/);
});

test("normalizeComments stamps thread_id from threadByComment; null off-thread", () => {
  const out = normalizeComments({
    inline: [{ id: 101, path: "a.js", line: 3, body: "x" }, { id: 102, path: "b.js", line: 4, body: "y" }],
    reviews: [{ id: 201, body: "summary" }],
    prLevel: [{ id: 301, body: "pr-level" }],
    resolvedThreadIds: [],
    threadByComment: { 101: "PRRT_ka" },
  });
  const byId = Object.fromEntries(out.map((c) => [c.id, c]));
  assert.equal(byId[101].thread_id, "PRRT_ka");
  assert.equal(byId[102].thread_id, null);   // in no thread map entry
  assert.equal(byId[201].thread_id, null);   // review-summary never has a thread
  assert.equal(byId[301].thread_id, null);   // pr-level never has a thread
});

test("defaultGhRunner builds threadByComment from reviewThreads node ids", () => {
  const calls = [];
  const exec = (_bin, args) => {
    calls.push(args);
    if (args.includes("graphql")) {
      return JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { nodes: [
        { id: "PRRT_z", isResolved: false, comments: { nodes: [{ databaseId: 101 }, { databaseId: 105 }] } },
      ] } } } } });
    }
    return "[]";
  };
  const raw = defaultGhRunner("o/n", 7, exec);
  assert.deepEqual(raw.threadByComment, { 101: "PRRT_z", 105: "PRRT_z" });
  assert.ok(calls.some((a) => a.join(" ").includes("reviewThreads(first:100){nodes{id ")));
});

test("djb2 is exported for pr-review-post.mjs's shared hash", () => {
  assert.equal(typeof djb2, "function");
  assert.equal(djb2("same"), djb2("same"));
  assert.notEqual(djb2("same"), djb2("different"));
});

test("defaultGhRunner paginates all three REST comment reads", () => {
  const calls = [];
  const exec = (_bin, args) => {
    calls.push(args);
    if (args.includes("graphql")) return "{}";
    return "[]";
  };
  defaultGhRunner("o/n", 7, exec);
  const restCalls = calls.filter((a) => !a.includes("graphql"));
  assert.equal(restCalls.length, 3);
  for (const args of restCalls) assert.ok(args.includes("--paginate"), args.join(" "));
});

// --- redaction failures (#763) --------------------------------------------------------------------

// Assembled, so this file's own source never trips scripts/redaction-check.mjs.
const HOME_PATH = ["", "Users", "someone", "notes.md"].join("/");
const SCRIPT = fileURLToPath(new URL("../../scripts/pr-review-intake.mjs", import.meta.url));

const twoComments = () => ({
  inline: [{ id: 41, user: { login: "human" }, body: `see ${HOME_PATH}`, path: "b.js", line: 9 }],
  prLevel: [{ id: 42, user: { login: "human" }, body: "general note" }],
});
const scratchCopies = (dir) => (existsSync(dir) ? readdirSync(dir).filter((n) => n.startsWith("comment-")) : []);
const ghIntake = (extra) => intake({ repo: "o/r", pr: 5, mode: "gh", ghRunner: twoComments, ...extra });

test("intake stores the text the redactor rewrote", () => {
  const scratchDir = join(makeTempDir("intake-redact-"), "scratch");
  const env = ghIntake({
    scratchDir,
    redactRunner: (dir) => {
      for (const name of readdirSync(dir)) {
        const file = join(dir, name);
        writeFileSync(file, readFileSync(file, "utf8").replaceAll(HOME_PATH, "<redacted-path>"));
      }
    },
  });
  assert.deepEqual(env.comments.map((c) => c.body), ["see <redacted-path>", "general note"]);
});

test("a throwing redactor stops the intake in both modes, names the comment and deletes the raw copies", () => {
  const redactRunner = () => {
    throw Object.assign(new Error("Command failed"), { stderr: " - comment-0.md: contains a session id (redact it)\n" });
  };
  const scratchDir = makeTempDir("intake-redact-");
  writeFileSync(join(scratchDir, "callers-own.md"), "keep me");
  assert.throws(() => ghIntake({ scratchDir, redactRunner }), (e) => {
    assert.match(e.message, /^redaction failed, so no comment was stored: /);
    assert.match(e.message, /comment 41 \(b\.js:9\): contains a session id/);
    return true;
  });
  assert.throws(() => intake({ mode: "paste", pasteText: `see ${HOME_PATH}`, scratchDir, redactRunner }), /pasted comment 1: contains a session id/);
  assert.deepEqual(readdirSync(scratchDir), ["callers-own.md"]);
});

test("a redactor that fails with no stderr is reported by its own message", () => {
  const redactRunner = () => { throw new Error("spawn node ENOENT"); };
  assert.throws(() => ghIntake({ scratchDir: makeTempDir("intake-redact-"), redactRunner }), /no comment was stored: spawn node ENOENT/);
});

test("intake stops when a comment cannot reach the redactor or be read back", () => {
  const file = join(makeTempDir("intake-redact-"), "a-file");
  writeFileSync(file, "");
  // Recorded, not asserted inside: a throw from the runner is rewrapped as a redaction failure.
  let ran = false;
  const never = () => { ran = true; };
  assert.throws(() => ghIntake({ scratchDir: join(file, "scratch"), redactRunner: never }), /^Error: redaction failed/);
  assert.throws(() => ghIntake({ redactRunner: never }), /redaction failed.*no scratch directory/);
  assert.equal(ran, false, "the redactor ran");
  const scratchDir = makeTempDir("intake-redact-");
  assert.throws(() => ghIntake({ scratchDir, redactRunner: (dir) => rmSync(join(dir, "comment-1.md")) }), /^Error: redaction failed/);
  assert.deepEqual(scratchCopies(scratchDir), []);
});

test("intake stops on a failed scratch write instead of reading back what the file already held", {
  skip: process.getuid?.() === 0 && "runs as root, where a read-only mode does not stop writes",
}, () => {
  const scratchDir = makeTempDir("intake-redact-");
  writeFileSync(join(scratchDir, "comment-0.md"), "stale text", { mode: 0o444 });
  assert.throws(() => ghIntake({ scratchDir, redactRunner: () => {} }), /^Error: redaction failed/);
});

test("a comment without a line is still named in the reason", () => {
  const ghRunner = () => ({
    inline: [{ id: 43, user: { login: "human" }, body: "outdated", path: "c.js", line: null }],
    prLevel: [{ id: 42, user: { login: "human" }, body: "general note" }],
  });
  const redactRunner = () => {
    throw Object.assign(new Error("Command failed"), { stderr: "comment-0.md: first\ncomment-1.md: second\n" });
  };
  assert.throws(() => ghIntake({ scratchDir: makeTempDir("intake-redact-"), ghRunner, redactRunner }), (e) => {
    assert.match(e.message, /comment 43 \(c\.js\): first/);
    assert.match(e.message, /comment 42: second/);
    return true;
  });
});

test("a raw copy that cannot be deleted is named, and does not hide why redaction failed", () => {
  const scratchDir = makeTempDir("intake-redact-");
  const stuck = join(scratchDir, "comment-0.md");
  const redactRunner = () => {
    rmSync(stuck);
    mkdirSync(stuck);
    throw new Error("boom");
  };
  assert.throws(() => ghIntake({ scratchDir, redactRunner }), (e) => {
    assert.ok(e.message.includes("no comment was stored: boom; delete ") && e.message.includes(stuck), e.message);
    return true;
  });
});

test("intake with no comments never calls the redactor", () => {
  const env = ghIntake({ ghRunner: () => ({}), redactRunner: () => assert.fail("the redactor ran") });
  assert.deepEqual([env.available, env.comments], [true, []]);
});

const runIntakeCli = (args, { script = SCRIPT, bin } = {}) => {
  const cwd = makeTempDir("intake-cli-");
  writeFileSync(join(cwd, "paste.md"), `see ${HOME_PATH}\n`);
  const res = spawnSync(process.execPath, [script, "--run", "r1", ...args], {
    cwd, encoding: "utf8", env: { ...process.env, ...(bin && { PATH: `${bin}${delimiter}${process.env.PATH}` }) },
  });
  const intakeDir = join(cwd, ".devcycle", "review-intake");
  return { ...res, envelope: join(intakeDir, "r1.json"), scratch: join(intakeDir, "r1", "scratch") };
};
const PASTE = ["--from-paste", "--paste-file", "paste.md"];
const storedBodies = (r) => JSON.parse(readFileSync(r.envelope, "utf8")).comments.map((c) => c.body);

test("CLI: the real redactor rewrites a pasted and a fetched comment before they are stored", () => {
  const pasted = runIntakeCli(PASTE);
  assert.equal(pasted.status, 0, pasted.stderr);
  assert.deepEqual(storedBodies(pasted), ["see <redacted-path>/notes.md"]);

  const inline = JSON.stringify([{ id: 41, user: { login: "human" }, body: `see ${HOME_PATH}`, path: "b.js", line: 9 }]);
  const bin = makeFakeBin("gh", `const a = process.argv.slice(2).join(" ");
process.stdout.write(a.includes("/pulls/5/comments") ? ${JSON.stringify(inline)} : a.includes("graphql") ? "{}" : "[]");`);
  const fetched = runIntakeCli(["--repo", "o/r", "--pr", "5"], { bin });
  assert.equal(fetched.status, 0, fetched.stderr);
  assert.deepEqual(storedBodies(fetched), ["see <redacted-path>/notes.md"]);
});

test("CLI: a failing redactor exits 1 with its reason and leaves no intake file and no raw text", () => {
  const root = makeTempDir("intake-broken-redactor-");
  for (const dir of ["scripts", "src", "workflows"]) cpSync(fileURLToPath(new URL(`../../${dir}`, import.meta.url)), join(root, dir), { recursive: true });
  writeFileSync(join(root, "scripts", "redaction-check.mjs"), 'console.error("deny-list unreadable"); process.exit(1);\n');
  const r = runIntakeCli(PASTE, { script: join(root, "scripts", "pr-review-intake.mjs") });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /^pr-review-intake: redaction failed, so no comment was stored: deny-list unreadable/);
  assert.equal(existsSync(r.envelope), false, "an intake file was written");
  assert.deepEqual(scratchCopies(r.scratch), []);
});
