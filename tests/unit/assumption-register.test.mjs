// scripts/assumption-register.mjs: validate check 35 holds every register entry and watch-list row to what a re-test needs.
import test from "node:test";
import assert from "node:assert/strict";
import { ENTRY_FIELDS, STAMP_SHAPE, SEPARATOR_CELL, stampOk, parseStamp, scanStamps, tableCells, assumptionErrors } from "../../scripts/assumption-register.mjs";
import { ASSUMPTIONS_DOC } from "../../scripts/doc-paths.mjs";

const P = ASSUMPTIONS_DOC;
const STAMP = "verified against Claude Code 2.1.333 on 2026-12-01";
const FIELDS = {
  Assumption: "a model cannot hold a whole cycle in one context",
  "Why it exists": "[decisions 2026-07-31](../decisions/README.md)",
  "Doc URL": "https://code.claude.com/docs/en/context-window.md",
  Verified: STAMP,
  Overlap: "none known",
  "Retest trigger": "a model release with a larger usable window",
  Ablation: "protocol pending PC13 (#470)",
  "Owner decision": "kept",
};
// One entry; a field set to null is left out, any other value replaces the default.
const entry = (id, over = {}) => {
  const fields = { ...FIELDS, ...over };
  const lines = Object.entries(fields)
    .filter(([, v]) => v !== null)
    .map(([k, v]) => `- ${k}: ${v}`);
  return `### ${id} — Mechanism ${id}\n${lines.join("\n")}\n`;
};
const row = (...cells) => `| ${cells.join(" | ")} |`;
const WATCH_HEAD = "| Feature | URL | Verified | Disposition | Mechanism ids |\n| --- | --- | --- | --- | --- |\n";
const GOAL_URL = "https://code.claude.com/docs/en/goal.md";
const GOAL_ROW = row("`/goal`", GOAL_URL, STAMP, "overlap", "A-1, A-2");
const WORKFLOWS_ROW = row("dynamic workflows", "https://code.claude.com/docs/en/workflows.md", STAMP, "adopted", "—");
const register = ({ entries = [entry("A-1"), entry("A-2")], rows = [GOAL_ROW, WORKFLOWS_ROW] } = {}) =>
  `# Platform assumptions\n\n## Mechanisms\n\n${entries.join("\n")}\n## Platform-overlap watch list\n\n${WATCH_HEAD}${rows.join("\n")}\n`;

test("a complete register has no errors", () => {
  assert.deepEqual(assumptionErrors(register()), []);
});

test("the entry fields are the eight the spec names, in order, and the stamp shape is the spec's", () => {
  assert.deepEqual(ENTRY_FIELDS, ["Assumption", "Why it exists", "Doc URL", "Verified", "Overlap", "Retest trigger", "Ablation", "Owner decision"]);
  assert.equal(STAMP_SHAPE, "verified against Claude Code X.Y.Z on YYYY-MM-DD");
});

test("each entry field missing, or left blank, fails naming the path, the entry and the field", () => {
  for (const name of ENTRY_FIELDS) {
    assert.deepEqual(assumptionErrors(register({ entries: [entry("A-1"), entry("A-2", { [name]: null })] })), [`${P}: A-2: missing ${name}`]);
    assert.deepEqual(assumptionErrors(register({ entries: [entry("A-1", { [name]: "" }), entry("A-2")] })), [`${P}: A-1: missing ${name}`]);
  }
});

test("a Doc URL that is not an https:// URL fails, quoting it", () => {
  for (const bad of ["see the subagents page", "http://code.claude.com/docs/en/sub-agents.md", "https://"])
    assert.deepEqual(assumptionErrors(register({ entries: [entry("A-1", { "Doc URL": bad }), entry("A-2")] })), [
      `${P}: A-1: Doc URL "${bad}" is not an https:// URL`,
    ]);
});

test("stampOk accepts only the stamp shape with a version and a real date", () => {
  assert.equal(stampOk(STAMP), true);
  for (const bad of [
    "verified on 2026-12-01",
    "verified against Claude Code 2.1 on 2026-12-01",
    "verified against Claude Code 2.1.333 on 2026-02-30",
    "verified against Claude Code 2.1.333 on 2026-13-01",
    "Verified against Claude Code 2.1.333 on 2026-12-01",
    "verified against Claude Code 2.1.333 on 2026-12-01.",
  ])
    assert.equal(stampOk(bad), false, bad);
});

test("a malformed Verified stamp fails, quoting it and the shape it needs", () => {
  const bad = "verified against Claude Code 2.1.333 on 2026-02-30";
  assert.deepEqual(assumptionErrors(register({ entries: [entry("A-1"), entry("A-2", { Verified: bad })] })), [
    `${P}: A-2: Verified "${bad}" is not "verified against Claude Code X.Y.Z on YYYY-MM-DD"`,
  ]);
});

test("a register without its sections, without entries, or with an unnumbered entry heading fails", () => {
  assert.deepEqual(assumptionErrors("# Platform assumptions\n"), [`${P}: no "## Mechanisms" section`, `${P}: no "## Platform-overlap watch list" section`]);
  assert.deepEqual(assumptionErrors(register({ entries: [], rows: [WORKFLOWS_ROW] })), [`${P}: "## Mechanisms" holds no "### A-<n> — <title>" entry`]);
  const unnumbered = entry("A-1").replace("### A-1 — Mechanism A-1", "### Context reset");
  assert.deepEqual(assumptionErrors(register({ entries: [unnumbered, entry("A-2")], rows: [WORKFLOWS_ROW] })), [
    `${P}: heading "### Context reset" is not "### A-<n> — <title>"`,
  ]);
});

test("a watch-list row needs an https:// URL, a well-formed stamp and a known disposition", () => {
  const cases = [
    [row("`/goal`", "—", STAMP, "overlap", "A-1"), `${P}: watch list \`/goal\`: URL "—" is not an https:// URL`],
    [row("`/goal`", GOAL_URL, "checked 2026-12-01", "overlap", "A-1"), `${P}: watch list \`/goal\`: Verified "checked 2026-12-01" is not "verified against Claude Code X.Y.Z on YYYY-MM-DD"`],
    [row("`/goal`", GOAL_URL, STAMP, "maybe", "A-1"), `${P}: watch list \`/goal\`: disposition "maybe" is not adopted, overlap or retired`],
  ];
  for (const [bad, message] of cases) assert.deepEqual(assumptionErrors(register({ rows: [bad, WORKFLOWS_ROW] })), [message]);
});

test("an overlap row names at least one existing mechanism id; an adopted row may name none or some", () => {
  assert.deepEqual(assumptionErrors(register({ rows: [row("`/goal`", GOAL_URL, STAMP, "overlap", "—")] })), [
    `${P}: watch list \`/goal\`: an overlap row names no mechanism id`,
  ]);
  assert.deepEqual(assumptionErrors(register({ rows: [row("`/goal`", GOAL_URL, STAMP, "overlap", "A-1, A-9")] })), [
    `${P}: watch list \`/goal\`: names A-9, which is no entry`,
  ]);
  assert.deepEqual(assumptionErrors(register({ rows: [row("Mods", "https://code.claude.com/docs/en/plugins/mods/overview.md", STAMP, "adopted", "A-2")] })), []);
});

test("a retired row may name no mechanism id, and a named one must still exist", () => {
  const retired = (ids) => row("Advisor tool", "https://code.claude.com/docs/en/advisor.md", STAMP, "retired", ids);
  assert.deepEqual(assumptionErrors(register({ rows: [retired("—"), WORKFLOWS_ROW] })), []);
  assert.deepEqual(assumptionErrors(register({ rows: [retired("A-9"), WORKFLOWS_ROW] })), [`${P}: watch list Advisor tool: names A-9, which is no entry`]);
});

test("a watch-list row with the wrong number of cells fails, naming its first cell", () => {
  assert.deepEqual(assumptionErrors(register({ rows: [row("`/goal`", GOAL_URL, STAMP, "overlap")] })), [`${P}: watch list \`/goal\`: expected 5 cells, got 4`]);
});

const WATCH_HEADER_MESSAGE = `${P}: watch list: expected the header "Feature | URL | Verified | Disposition | Mechanism ids" first, then a "---" separator row`;
// A register whose watch list is `lines` verbatim, under the unchanged Mechanisms section.
const withWatch = (...lines) => `# Platform assumptions\n\n## Mechanisms\n\n${entry("A-1")}${entry("A-2")}\n## Platform-overlap watch list\n\n${lines.join("\n")}\n`;

test("a watch list without its separator row, or without header and separator, fails once", () => {
  const header = WATCH_HEAD.split("\n")[0];
  assert.deepEqual(assumptionErrors(withWatch(header, row("junk"), GOAL_ROW)), [WATCH_HEADER_MESSAGE]);
  assert.deepEqual(assumptionErrors(withWatch(header, GOAL_ROW, WORKFLOWS_ROW)), [WATCH_HEADER_MESSAGE]);
  assert.deepEqual(assumptionErrors(withWatch(GOAL_ROW, WORKFLOWS_ROW)), [WATCH_HEADER_MESSAGE]);
});

test("a watch list with its columns in another order fails once", () => {
  const swapped = "| URL | Feature | Verified | Disposition | Mechanism ids |\n| --- | --- | --- | --- | --- |";
  assert.deepEqual(assumptionErrors(withWatch(swapped, GOAL_ROW)), [WATCH_HEADER_MESSAGE]);
});

test("a watch list with a header and separator but no data row fails", () => {
  assert.deepEqual(assumptionErrors(register({ rows: [] })), [`${P}: "## Platform-overlap watch list" holds no row`]);
});

test("a duplicate entry id fails, naming the id", () => {
  assert.deepEqual(assumptionErrors(register({ entries: [entry("A-1"), entry("A-2"), entry("A-1")] })), [`${P}: A-1: duplicate entry id`]);
});

test("an entry heading or a field line inside a fenced code block is content, not part of the register", () => {
  const fence = (...lines) => ["```", ...lines, "```", ""].join("\n");
  const fencedHeading = entry("A-2").replace("\n- Assumption", `\n${fence("### A-9 — Example", "- Ablation: shown")}- Assumption`);
  assert.deepEqual(assumptionErrors(register({ entries: [entry("A-1"), fencedHeading] })), []);
  const unnumbered = entry("A-2").replace("\n- Assumption", `\n${fence("### Context reset")}- Assumption`);
  assert.deepEqual(assumptionErrors(register({ entries: [entry("A-1"), unnumbered] })), []);
  const fencedField = entry("A-2", { Ablation: null }).replace("\n- Assumption", `\n${fence("- Ablation: protocol pending PC13 (#470)")}- Assumption`);
  assert.deepEqual(assumptionErrors(register({ entries: [entry("A-1"), fencedField] })), [`${P}: A-2: missing Ablation`]);
});

test("parseStamp returns the version and date of a whole-string stamp", () => {
  assert.deepEqual(parseStamp("verified against Claude Code 2.1.333 on 2026-12-01"), { version: "2.1.333", date: "2026-12-01" });
  assert.deepEqual(parseStamp("verified against Claude Code 10.20.3 on 2027-01-04"), { version: "10.20.3", date: "2027-01-04" });
});

test("parseStamp refuses everything stampOk refuses", () => {
  for (const bad of [
    "verified on 2026-12-01",
    "verified against Claude Code 2.1 on 2026-12-01",
    "verified against Claude Code 2.1.333 on 2026-02-30",
    "verified against Claude Code 2.1.333 on 2026-13-01",
    "Verified against Claude Code 2.1.333 on 2026-12-01",
    "verified against Claude Code 2.1.333 on 2026-12-01.",
    " verified against Claude Code 2.1.333 on 2026-12-01",
  ]) {
    assert.equal(parseStamp(bad), null, bad);
    assert.equal(stampOk(bad), false, bad);
  }
});

test("scanStamps finds every stamp in free text with its line, and reads a malformed one as unreadable", () => {
  const text = [
    "# Title",
    "- Verified: verified against Claude Code 2.1.333 on 2026-12-01",
    "| `/goal` | https://code.claude.com/docs/en/goal.md | verified against Claude Code 2.1.300 on 2026-11-02 | overlap | A-5 |",
    "| Verified | The stamp, `verified against Claude Code X.Y.Z on YYYY-MM-DD`. |",
    "- Verified: verified against Claude Code 2.1 on 2026-12-01",
    "- Verified: verified against Claude Code 2.1.333 on 2026-02-30",
    "Two: verified against Claude Code 1.0.0 on 2026-01-01 and verified against Claude Code 1.0.1 on 2026-01-02.",
    "Verified against Claude Code 2.1.333 on 2026-12-01",
    "| A | verified against Claude Code soon | x |",
  ].join("\n");
  assert.deepEqual(scanStamps(text), [
    { line: 2, text: "verified against Claude Code 2.1.333 on 2026-12-01", stamp: { version: "2.1.333", date: "2026-12-01" } },
    { line: 3, text: "verified against Claude Code 2.1.300 on 2026-11-02", stamp: { version: "2.1.300", date: "2026-11-02" } },
    { line: 5, text: "verified against Claude Code 2.1 on 2026-12-01", stamp: null },
    { line: 6, text: "verified against Claude Code 2.1.333 on 2026-02-30", stamp: null },
    { line: 7, text: "verified against Claude Code 1.0.0 on 2026-01-01", stamp: { version: "1.0.0", date: "2026-01-01" } },
    { line: 7, text: "verified against Claude Code 1.0.1 on 2026-01-02", stamp: { version: "1.0.1", date: "2026-01-02" } },
    { line: 9, text: "verified against Claude Code soon", stamp: null },
  ]);
});

test("scanStamps on text with no stamp is empty", () => {
  assert.deepEqual(scanStamps("no stamps here\n| a | b |"), []);
});

test("tableCells trims the line and each cell, and SEPARATOR_CELL matches a separator cell", () => {
  assert.deepEqual(tableCells("  | a | b c |  "), ["a", "b c"]);
  assert.ok(SEPARATOR_CELL.test(":---:"));
  assert.ok(!SEPARATOR_CELL.test("--"));
});
