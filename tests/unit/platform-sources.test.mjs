// scripts/platform-sources.mjs: the live-source list's shape and the host allow-list every fetch passes.
import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { SOURCES_JSON, isAllowedUrl, sourcesErrors, readSources, installedVersion, stampStatus, digestFreshness, fetchSource } from "../../scripts/platform-sources.mjs";
import { STAMPED_DOCS, TERMS_JSON, stampedItems } from "../../scripts/retest-terms.mjs";
import { readVersions } from "../../scripts/claude-code-versions.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const HOSTS = ["code.claude.com", "platform.claude.com"];
const realRegistry = () => JSON.parse(readFileSync(join(REPO_ROOT, SOURCES_JSON), "utf8"));
const mutated = (edit) => {
  const registry = realRegistry();
  edit(registry);
  return sourcesErrors(registry);
};

test("isAllowedUrl accepts https on an allow-listed host only", () => {
  assert.equal(isAllowedUrl("https://code.claude.com/docs/en/hooks.md", HOSTS), true);
  assert.equal(isAllowedUrl("https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices.md", HOSTS), true);
  for (const bad of [
    "http://code.claude.com/x",
    "https://docs.claude.com/x",
    "https://code.claude.com.evil.com/x",
    "https://notcode.claude.com/x",
    "https://code.claude.com@evil.example/",
    "https://user:pw@code.claude.com/x",
    "https://code.claude.com:8443/x",
    "not a url",
  ])
    assert.equal(isAllowedUrl(bad, HOSTS), false, bad);
});

test("sourcesErrors: devcycle's own list is well-formed", () => {
  assert.deepEqual(sourcesErrors(realRegistry()), []);
});

test("sourcesErrors: a top level that is not an object, or an empty source list, stops there", () => {
  for (const bad of [null, [], "x"]) assert.deepEqual(sourcesErrors(bad), ["top level is not an object"], JSON.stringify(bad));
  assert.deepEqual(sourcesErrors({ allowedHosts: HOSTS, sources: [] }), ["sources must be a non-empty array"]);
});

test("sourcesErrors: the allow-list must be a non-empty list of distinct hosts", () => {
  assert.equal(mutated((r) => { r.allowedHosts = []; })[0], "allowedHosts must be a non-empty array of host names");
  assert.deepEqual(mutated((r) => { r.allowedHosts = ["code.claude.com", "code.claude.com", "platform.claude.com"]; }), ["allowedHosts lists code.claude.com twice"]);
});

test("sourcesErrors: each broken source field yields exactly its own message", () => {
  const cases = [
    [(r) => { r.sources[1].id = ""; }, "sources[1]: id must be a non-empty string"],
    [(r) => { r.sources[4].id = "llms-txt"; }, 'sources[4]: id "llms-txt" is used twice'],
    [(r) => { r.sources[4].kind = "blog"; }, 'sources[4]: kind "blog" is not one of mcp, manifest, page, changelog, digest'],
    [(r) => { r.sources[1].url = "http://code.claude.com/llms.txt"; }, 'sources[1]: url "http://code.claude.com/llms.txt" is not https on an allowed host'],
    [(r) => { r.sources[2].url = "https://docs.claude.com/docs/en/<page>.md"; }, 'sources[2]: url "https://docs.claude.com/docs/en/<page>.md" is not https on an allowed host'],
    [(r) => { r.sources[1].optional = "yes"; }, "sources[1]: optional must be true or false"],
    [(r) => { r.sources[0].fallback = "nope"; }, 'sources[0]: fallback "nope" names no other source'],
    [(r) => { r.sources[5].fallback = "whats-new"; }, 'sources[5]: fallback "whats-new" names no other source'],
    [(r) => { delete r.sources[2].maxBytes; }, "sources[2]: maxBytes must be a positive integer"],
    [(r) => { r.sources[0].maxBytes = 1000; }, "sources[0]: an mcp source takes no maxBytes"],
  ];
  for (const [edit, message] of cases) assert.deepEqual(mutated(edit), [message], message);
});

// --- the CLI: stamp staleness and allow-listed fetches with an offline fallback ---

const SCRIPT = join(REPO_ROOT, "scripts/platform-sources.mjs");
const WHATS_NEW = readFileSync(join(REPO_ROOT, "tests/fixtures/platform-sources/whats-new-index.md"), "utf8");
const at = (iso) => new Date(`${iso}T12:00:00Z`);

// A fetch stand-in: answers each call with the next scripted Response and records what it was asked.
const fakeFetcher = (...responses) => {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init });
    const next = responses[calls.length - 1];
    if (next instanceof Error) throw next;
    return next;
  };
  return { fetcher, calls };
};
const redirect = (location, status = 301) => new Response(null, { status, headers: location ? { location } : {} });
const fetched = (registry, id, opts) => fetchSource(registry, id, { today: at("2026-09-21"), ...opts });

test("readSources reads devcycle's own list", () => {
  assert.deepEqual(readSources(REPO_ROOT), realRegistry());
});

test("stampStatus places a stamp against the installed version", () => {
  const stamp = (v) => `verified against Claude Code ${v} on 2026-12-01`;
  assert.deepEqual(stampStatus(stamp("2.1.333"), "2.1.333"), { status: "current", stamped: "2.1.333" });
  assert.deepEqual(stampStatus(stamp("2.1.300"), "2.1.333"), { status: "behind", stamped: "2.1.300", part: "patch", by: 33 });
  assert.deepEqual(stampStatus(stamp("2.1.333"), "2.2.0"), { status: "behind", stamped: "2.1.333", part: "minor", by: 1 });
  assert.deepEqual(stampStatus(stamp("2.1.333"), "2.1.332"), { status: "ahead", stamped: "2.1.333", part: "patch", by: 1 });
  assert.deepEqual(stampStatus("verified against Claude Code 2.1 on 2026-12-01", "2.1.333"), { status: "unreadable", stamped: null });
});

test("installedVersion reads claude --version, and falls back to the CI pin", () => {
  assert.deepEqual(installedVersion({ run: () => "2.1.333 (Claude Code)\n", root: REPO_ROOT }), { version: "2.1.333", source: "claude --version" });
  const pin = { version: readVersions(REPO_ROOT).current, source: "the CI pin" };
  assert.deepEqual(installedVersion({ run: () => { throw new Error("ENOENT"); }, root: REPO_ROOT }), pin);
  assert.deepEqual(installedVersion({ run: () => "garbage", root: REPO_ROOT }), pin);
});

test("digestFreshness measures the newest week in ISO weeks behind today", () => {
  assert.deepEqual(digestFreshness(WHATS_NEW, at("2026-12-01")), { fresh: false, newest: "2026-W37", weeksBehind: 12 });
  assert.deepEqual(digestFreshness(WHATS_NEW, at("2026-09-21")), { fresh: true, newest: "2026-W37", weeksBehind: 2 });
  assert.deepEqual(digestFreshness(WHATS_NEW, at("2026-09-28")), { fresh: false, newest: "2026-W37", weeksBehind: 3 });
  const w53 = "[Read](https://code.claude.com/docs/en/whats-new/2026-w53) [Read](https://code.claude.com/docs/en/whats-new/2026-w52)";
  assert.deepEqual(digestFreshness(w53, at("2027-01-11")), { fresh: true, newest: "2026-W53", weeksBehind: 2 });
  assert.deepEqual(digestFreshness(w53, at("2027-01-18")), { fresh: false, newest: "2026-W53", weeksBehind: 3 });
  assert.deepEqual(digestFreshness("no weeks", at("2026-12-01")), { fresh: false, newest: null, weeksBehind: null });
});

test("fetchSource reads a source up to its byte cap, asking fetch not to follow redirects", async () => {
  const registry = realRegistry();
  registry.sources[1].maxBytes = 100;
  const { fetcher, calls } = fakeFetcher(new Response("x".repeat(300)));
  const result = await fetched(registry, "llms-txt", { fetcher });
  assert.equal(result.status, "ok");
  assert.equal(result.url, "https://code.claude.com/llms.txt");
  assert.equal(result.body.length, 100);
  assert.equal(calls[0].init.redirect, "manual");
});

test("fetchSource follows an allow-listed redirect and fills in a docs page", async () => {
  const { fetcher, calls } = fakeFetcher(redirect("/docs/en/hooks-guide.md"), new Response("# Hooks"));
  const result = await fetched(realRegistry(), "docs-page", { fetcher, page: "hooks" });
  assert.deepEqual(result, { status: "ok", url: "https://code.claude.com/docs/en/hooks-guide.md", body: "# Hooks" });
  assert.equal(calls[0].url, "https://code.claude.com/docs/en/hooks.md");
});

test("fetchSource falls back, naming the reason and the offline rule, on every failure", async () => {
  const cases = [
    [[redirect("https://evil.example/x")], "https://evil.example/x is not https on an allowed host", 1],
    [[redirect("/a"), redirect("/b"), redirect("/c"), redirect("/d")], "more than 3 redirects", 4],
    [[new Response("gone", { status: 404 })], "HTTP 404", 1],
    [[new Error("boom")], "network error: boom", 1],
    [[redirect(null)], "HTTP 301 without a Location", 1],
  ];
  for (const [responses, reason, callCount] of cases) {
    const { fetcher, calls } = fakeFetcher(...responses);
    const result = await fetched(realRegistry(), "changelog", { fetcher });
    assert.deepEqual(result, {
      status: "fallback",
      notice: `platform-sources: changelog unavailable — ${reason}; keep the stamped value (references/platform-sources.md § Offline rule)`,
    }, reason);
    assert.equal(calls.length, callCount, reason);
  }
});

test("fetchSource falls back on a failure after the headers arrived, and still throws a usage error", async () => {
  const midBodyError = () => new Response(new ReadableStream({
    pull(controller) {
      if (midBodyError.sent) return controller.error(new Error("connection reset"));
      midBodyError.sent = true;
      controller.enqueue(new TextEncoder().encode("partial"));
    },
  }));
  const cases = [
    [midBodyError(), "body read failed: connection reset"],
    [new Response(null, { status: 204 }), "response has no body"],
    [redirect("http://["), 'bad redirect Location "http://["'],
  ];
  for (const [response, reason] of cases) {
    const result = await fetched(realRegistry(), "changelog", { fetcher: fakeFetcher(response).fetcher });
    assert.deepEqual(result, {
      status: "fallback",
      notice: `platform-sources: changelog unavailable — ${reason}; keep the stamped value (references/platform-sources.md § Offline rule)`,
    }, reason);
  }
  await assert.rejects(fetched(realRegistry(), "nope", { fetcher: fakeFetcher().fetcher }), /^Error: unknown source "nope"/);
});

test("fetchSource takes a stale digest's fallback path and passes a fresh one", async () => {
  const stale = await fetchSource(realRegistry(), "whats-new", { fetcher: fakeFetcher(new Response(WHATS_NEW)).fetcher, today: at("2026-12-01") });
  assert.equal(stale.status, "fallback");
  assert.match(stale.notice, /digest stale: newest week 2026-W37 is 12 weeks old/);
  const fresh = await fetched(realRegistry(), "whats-new", { fetcher: fakeFetcher(new Response(WHATS_NEW)).fetcher });
  assert.equal(fresh.status, "ok");
});

test("fetchSource refuses a usage error before any fetch", async () => {
  const { fetcher, calls } = fakeFetcher();
  const refusals = [
    ["nope", {}, /^unknown source "nope"; known: docs-mcp, llms-txt, docs-page, changelog, skill-best-practices, whats-new$/],
    ["docs-mcp", {}, /^"docs-mcp" is an MCP server, not fetchable — see references\/platform-sources\.md § Sources$/],
    ["docs-page", {}, /^"docs-page" needs --page <slug>$/],
    ["changelog", { page: "hooks" }, /^"changelog" takes no --page$/],
    ["docs-page", { page: "../etc/passwd" }, /^--page "\.\.\/etc\/passwd" is not a docs page slug$/],
  ];
  for (const [id, opts, message] of refusals) await assert.rejects(fetched(realRegistry(), id, { fetcher, ...opts }), { message });
  assert.equal(calls.length, 0);
});

test("staleness --file prints each stamp's status by version alone and a summary, and exits 0", () => {
  const dir = makeTempDir("platform-sources-");
  const file = join(dir, "register.md");
  writeFileSync(file, [
    "- Verified: verified against Claude Code 2.1.333 on 2026-12-01",
    "- Verified: verified against Claude Code 2.1.300 on 2026-11-02",
    "- Verified: verified against Claude Code 2.2.0 on 2026-12-01",
    "- Verified: verified against Claude Code 2.1 on 2026-12-01",
  ].join("\n"));
  const res = spawnSync(process.execPath, [SCRIPT, "staleness", "--file", file, "--installed", "2.1.333"], { encoding: "utf8" });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, [
    `${file}:1: current 2.1.333`,
    `${file}:2: behind 2.1.300 (33 patch)`,
    `${file}:3: ahead 2.2.0 (1 minor)`,
    `${file}:4: unreadable "verified against Claude Code 2.1 on 2026-12-01"`,
    "staleness: 4 stamps against Claude Code 2.1.333 (--installed) — 1 current, 1 behind, 1 ahead, 1 unreadable",
    "",
  ].join("\n"));
});

// The real terms and docs, with a made-up changelog that starts where the recorded reading ended.
const triggerRun = (newLines, { installed = "99.0.0", oldest } = {}) => {
  const { readThrough } = JSON.parse(readFileSync(join(REPO_ROOT, TERMS_JSON), "utf8"));
  const file = join(makeTempDir("platform-changelog-"), "changelog.md");
  writeFileSync(file, ["**99.0.0**", "", ...newLines, "", `**${oldest ?? readThrough}**`, "", "* Changed compaction"].join("\n"));
  return spawnSync(process.execPath, [SCRIPT, "staleness", "--installed", installed, "--changelog", file], { encoding: "utf8" });
};

test("staleness exits 1 on a fired trigger, printing the entry and the changelog line", () => {
  const res = triggerRun(["* Changed `claude -p` to run with `--bare` by default"]);
  assert.equal(res.status, 1, res.stderr);
  assert.match(res.stdout, /^docs\/platform-assumptions\/README\.md:\d+: A-5: fired, stamped \d+\.\d+\.\d+\n {2}99\.0\.0 \* Changed `claude -p` to run with `--bare` by default$/m);
  assert.match(res.stdout, / fired, 0 unknown\nRead each line above, re-verify and re-stamp what it changed, then set readThrough in docs\/platform-assumptions\/retest-terms\.json to 99\.0\.0\.\n$/);
});

test("staleness exits 0 when the newer releases mention no term, over the stamps of all three docs", () => {
  const res = triggerRun(["* Improved nothing in particular"]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const stamps = STAMPED_DOCS.reduce((n, path) => n + stampedItems(readFileSync(join(REPO_ROOT, path), "utf8")).length, 0);
  assert.match(res.stdout, new RegExp(`^staleness: ${stamps} stamps against Claude Code 99\\.0\\.0 \\(--installed\\), changelog read through \\d+\\.\\d+\\.\\d+ — 0 fired, 0 unknown\\n$`));
});

test("staleness exits 3 when the changelog does not cover the range, so an unread release is never clean", () => {
  const short = triggerRun(["* Improved nothing in particular"], { oldest: "98.0.0" });
  assert.equal(short.status, 3, short.stdout + short.stderr);
  assert.match(short.stdout, /the changelog read covers 98\.0\.0 to 99\.0\.0, not .*: unknown$/m);
  assert.equal(triggerRun([], { installed: "99.0.1" }).status, 3);
});

test("staleness exits 3 on an empty changelog even when no release is left to read, and 0 on a readable one", () => {
  const { readThrough } = JSON.parse(readFileSync(join(REPO_ROOT, TERMS_JSON), "utf8"));
  const file = join(makeTempDir("platform-changelog-"), "changelog.md");
  const check = (text) => {
    writeFileSync(file, text);
    return spawnSync(process.execPath, [SCRIPT, "staleness", "--installed", readThrough, "--changelog", file], { encoding: "utf8" });
  };
  const empty = check("");
  assert.equal(empty.status, 3, empty.stdout + empty.stderr);
  assert.match(empty.stdout, /^the changelog read covers no release: unknown$/m);
  const read = check(`**${readThrough}**\n\n* Changed compaction\n`);
  assert.equal(read.status, 0, read.stdout + read.stderr);
});

// A copy of the script and the docs it reads, with one stamp broken so that part of the run is unknown.
test("staleness does not advise moving readThrough while part of the range is unknown", () => {
  const dir = makeTempDir("platform-checkout-");
  for (const path of ["scripts", "src", "workflows", "docs/platform-assumptions", "docs/platform-notes.md", "references/platform-sources.md"])
    cpSync(join(REPO_ROOT, path), join(dir, path), { recursive: true });
  const facts = join(dir, "references/platform-sources.md");
  writeFileSync(facts, readFileSync(facts, "utf8").replace(/(verified against Claude Code \d+\.\d+)\.\d+( on )/, "$1$2"));
  const { readThrough } = JSON.parse(readFileSync(join(dir, TERMS_JSON), "utf8"));
  const changelog = join(dir, "changelog.md");
  writeFileSync(changelog, `**99.0.0**\n\n* Changed compaction\n**${readThrough}**\n\n* Nothing\n`);
  const res = spawnSync(process.execPath, [join(dir, "scripts/platform-sources.mjs"), "staleness", "--installed", "99.0.0", "--changelog", changelog], { encoding: "utf8" });
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stdout, / fired, 1 unknown\n/);
  assert.match(res.stdout, /Do not move readThrough in docs\/platform-assumptions\/retest-terms\.json until the whole range has been read\.\n$/);
  assert.doesNotMatch(res.stdout, /set readThrough/);
});

test("fetchSource takes a larger byte cap from its caller than the source list's", async () => {
  const registry = realRegistry();
  registry.sources[3].maxBytes = 100;
  const { fetcher } = fakeFetcher(new Response("x".repeat(300)));
  assert.equal((await fetched(registry, "changelog", { fetcher, maxBytes: 250 })).body.length, 250);
});

test("the CLI exits 2 with its usage on a usage error, before any fetch", () => {
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
  for (const [args, message] of [
    [[], /a subcommand is required/],
    [["staleness", "--installed", "2.1"], /--installed "2\.1" is not X\.Y\.Z/],
    [["staleness", "--file", "no/such/file.md", "--installed", "2.1.333"], /--file no\/such\/file\.md does not exist/],
    [["staleness", "--changelog", "no/such/log.md", "--installed", "2.1.333"], /--changelog no\/such\/log\.md does not exist/],
    [["staleness", "--file", "README.md", "--changelog", "README.md"], /--file compares versions only and takes no --changelog/],
    [["fetch", "nope"], /unknown source "nope"/],
    [["fetch", "docs-page"], /"docs-page" needs --page <slug>/],
    [["fetch", "docs-mcp"], /"docs-mcp" is an MCP server/],
    [["fetch"], /fetch takes exactly one source id/],
  ]) {
    const res = run(...args);
    assert.equal(res.status, 2, args.join(" "));
    assert.match(res.stderr, message, args.join(" "));
    assert.match(res.stderr, /usage: platform-sources\.mjs staleness/, args.join(" "));
  }
});
