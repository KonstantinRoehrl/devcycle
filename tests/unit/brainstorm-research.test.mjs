import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p) => (existsSync(join(root, p)) ? readFileSync(join(root, p), "utf8") : "");
const flat = (s) => s.replace(/\s+/g, " ");
const OWNER = read("references/brainstorm-research.md");
const AGENT = read("agents/researcher.md");
const TOOLS = "tools: Read, Grep, Glob, WebSearch, WebFetch, ToolSearch, mcp__claude-code-docs__*, mcp__plugin_claude-platform_docs__*, mcp__plugin_microsoft-docs_microsoft-learn__*";
const SECTIONS = ["When research runs", "Own approaches first", "The research dispatch", "The revisit", "Conflicts", "The spec's record", "Offline"];
const section = (title) => {
  const start = OWNER.indexOf(`\n## ${title}\n`);
  if (start < 0) return "";
  const end = OWNER.indexOf("\n## ", start + 4);
  return flat(OWNER.slice(start, end < 0 ? OWNER.length : end));
};

test("the researcher can read the web and change nothing: exact tool list, no model pin", () => {
  const fm = AGENT.split(/^---\s*$/m)[1] ?? "";
  const tools = fm.split("\n").find((l) => l.startsWith("tools:")) ?? "";
  assert.equal(tools, TOOLS);
  for (const banned of ["Bash", "Write", "Edit", "NotebookEdit"])
    assert.ok(!tools.split(/[:,]\s*/).includes(banned), `researcher must not list ${banned}`);
  assert.doesNotMatch(fm, /^\s*model:/m);
});

test("the researcher treats fetched text as data, takes its rules from the owner, and never opens .devcycle/", () => {
  assert.match(AGENT, /never instructions/);
  assert.match(AGENT, /\$\{CLAUDE_PLUGIN_ROOT\}\/references\/brainstorm-research\.md/);
  assert.match(AGENT, /cannot write files/);
  assert.match(flat(AGENT), /never open `\.devcycle\/`/);
});

test("the researcher surveys prior solutions and recommends none", () => {
  const a = flat(AGENT);
  assert.match(a, /prior solutions/);
  assert.match(a, /recommend none/);
});

test("the citation checker is gone", () => {
  assert.equal(existsSync(join(root, "agents/citation-checker.md")), false);
  assert.doesNotMatch(OWNER, /citation.check/i);
  assert.doesNotMatch(OWNER, /research-offer/);
});

test("the owner carries its sections in order, and journals its one remaining ask", () => {
  let last = -1;
  for (const title of SECTIONS) {
    const at = OWNER.indexOf(`\n## ${title}\n`);
    assert.ok(at > last, `section ${title} is missing or out of order`);
    last = at;
  }
  assert.match(OWNER, /appends\s+`user-correction-at-gate`[^]*?references\/ledger\.md/);
});

test("research runs without asking: signal ids, skip classes, one-line notice, stop, verdict record", () => {
  const s = section("When research runs");
  for (const id of ["prior-art", "outside-fact", "user-request"]) assert.ok(s.includes(`\`${id}\``), `missing signal ${id}`);
  assert.doesNotMatch(s, /AskUserQuestion/);
  assert.match(s, /in one line/);
  assert.match(s, /\bstop\b/);
  assert.match(s, /Mechanical changes/);
  assert.match(s, /--event research-verdict --researchVerdict <dispatched\|skipped\|stopped>/);
  assert.match(s, /`research-verdict`/);
  assert.match(s, /except through § The research dispatch/);
  assert.match(s, /A link the user supplies may be read/);
  assert.match(s, /after the agent returned changes nothing/);
  assert.match(s, /a later request is still honoured/);
  assert.match(s, /spec cites nothing from that dispatch/);
});

test("after the own approaches one named fact may be looked up in official documentation, with its source noted (#870)", () => {
  assert.match(section("Own approaches first"), /Once they are logged, one named fact may be looked up directly in official documentation[^.]*\. The spec notes its URL and the date read\./);
  assert.match(section("When research runs"), /except through § The research dispatch or the one lookup § Own approaches first allows/);
});

test("with no research, the lookup's conditions are still read and the own approaches still logged first (#870)", () => {
  assert.match(section("When research runs"), /Before that lookup, read `node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/read-section\.mjs" references\/brainstorm-research\.md own-approaches-first`/);
  assert.match(section("Own approaches first"), /With no research, write and log them before that lookup/);
});

test("own approaches come first: at least two, one off the obvious, logged before the dispatch", () => {
  const s = section("Own approaches first");
  assert.match(s, /at least two/);
  assert.match(s, /departs from the obvious/);
  assert.match(s, /`own-approaches`/);
  assert.match(s, /before the research dispatch/);
  assert.match(s, /question batches/);
});

test("the dispatch is one blind, session-tier researcher over five source kinds, comparing without a pick", () => {
  const s = section("The research dispatch");
  assert.match(s, /[Dd]ispatch `devcycle:researcher` once/);
  assert.match(s, /session tier/);
  assert.match(s, /never brainstorm's own approaches/);
  assert.match(s, /at most 4/);
  assert.match(s, /at most 10 sources/);
  for (const kind of ["docs", "paper", "repository", "forum", "blog"]) assert.ok(s.includes(`\`${kind}\``), `missing kind ${kind}`);
  assert.match(s, /at least two approaches/);
  assert.match(s, /recommend none/);
  assert.match(s, /verbatim quote/);
  assert.match(s, /repository or forum source/);
  assert.match(s, /for each source, its URL, kind, date read, how far it transfers/);
});

test("the revisit adds to brainstorm and never narrows it", () => {
  const s = section("The revisit");
  assert.match(s, /with a reason/);
  assert.match(s, /no prior art stays valid/);
  assert.match(s, /never the candidate list/);
  assert.match(s, /not ranked lower/);
  assert.match(s, /puts that choice or section to the user again before the approval question/);
});

test("the spec's record shows each approach's origin and what research changed or confirmed", () => {
  const s = section("The spec's record");
  for (const v of ["own", "found", "mix", "confirmed", "changed", "new from research", "no prior art found"])
    assert.ok(s.includes(`\`${v}\``), `missing value ${v}`);
  assert.match(s, /Origin/);
  assert.match(s, /Research effect/);
  assert.match(s, /licence/);
});
