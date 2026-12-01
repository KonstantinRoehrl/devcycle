// scripts/platform-sources.mjs: the live-source list's shape and the host allow-list every fetch passes.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SOURCES_JSON, isAllowedUrl, sourcesErrors } from "../../scripts/platform-sources.mjs";

const REPO_ROOT = new URL("../..", import.meta.url).pathname;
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
