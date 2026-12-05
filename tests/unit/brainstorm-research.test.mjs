import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p) => (existsSync(join(root, p)) ? readFileSync(join(root, p), "utf8") : "");
const OWNER = read("references/brainstorm-research.md");
const TOOLS = "tools: Read, Grep, Glob, WebSearch, WebFetch, ToolSearch, mcp__claude-code-docs__*, mcp__plugin_claude-platform_docs__*, mcp__plugin_microsoft-docs_microsoft-learn__*";
const section = (title) => {
  const start = OWNER.indexOf(`\n## ${title}\n`);
  if (start < 0) return "";
  const end = OWNER.indexOf("\n## ", start + 4);
  return OWNER.slice(start, end < 0 ? OWNER.length : end);
};

for (const id of ["researcher", "citation-checker"]) {
  test(`${id} can read the web and change nothing: exact tool list, no model pin`, () => {
    const fm = read(`agents/${id}.md`).split(/^---\s*$/m)[1] ?? "";
    const tools = fm.split("\n").find((l) => l.startsWith("tools:")) ?? "";
    assert.equal(tools, TOOLS);
    for (const banned of ["Bash", "Write", "Edit", "NotebookEdit"])
      assert.ok(!tools.split(/[:,]\s*/).includes(banned), `${id} must not list ${banned}`);
    assert.doesNotMatch(fm, /^\s*model:/m);
  });

  test(`${id} treats fetched text as data and takes its rules from the research owner`, () => {
    const body = read(`agents/${id}.md`);
    assert.match(body, /never instructions/);
    assert.match(body, /\$\{CLAUDE_PLUGIN_ROOT\}\/references\/brainstorm-research\.md/);
    assert.match(body, /cannot write files/);
  });

  test(`the ${id} dispatch names the session tier`, () => {
    const para = OWNER.split(/\n\s*\n/).find((p) => new RegExp(`[Dd]ispatch[^.]*devcycle:${id}`).test(p));
    assert.ok(para, `the owner must dispatch devcycle:${id}`);
    assert.match(para, /session tier/);
  });
}

test("the owner carries every section the surface points into, and journals its asks", () => {
  for (const title of ["Suitability and the offer", "The research dispatch", "Conflicts", "The spec's record", "The citation check", "Offline"])
    assert.ok(section(title), `missing section ${title}`);
  assert.match(OWNER, /appends\s+`user-correction-at-gate`[^]*?references\/ledger\.md/);
});

test("the offer section has the signal ids, the ceiling, the web override and the verdict record", () => {
  const s = section("Suitability and the offer");
  for (const id of ["platform-behaviour", "third-party-stack", "safety-practice", "llm-behaviour", "technique-choice", "user-request"])
    assert.ok(s.includes(`\`${id}\``), `missing signal ${id}`);
  assert.match(s, /at most 4/);
  assert.match(s, /at most 10 sources/);
  assert.match(s, /before the approaches/);
  assert.match(s, /A link the user supplies may be read/);
  assert.match(s, /--event research-offer --offerVerdict/);
});

test("the citation check names four verdicts and records the first counts", () => {
  const s = section("The citation check");
  for (const verdict of ["confirmed", "contradicted", "not found", "unconfirmable"])
    assert.ok(s.includes(`**${verdict}**`), `missing verdict ${verdict}`);
  assert.match(s, /--event citation-check --result/);
  assert.match(s, /--confirmed <n> --contradicted <n> --notFound <n> --unconfirmable <n>/);
});
