import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { platformFactErrors } from "../../scripts/platform-facts.mjs";

const REAL_FACTS = readFileSync(new URL("../../references/platform-sources.md", import.meta.url), "utf8");
const STAMP = "verified against Claude Code 2.1.334 on 2026-12-02";
const NOTES = ["# Platform notes", "", "## (a) First", "", `Stamp: ${STAMP}.`, "", "Body.", "", "## (b) Second", "", `Stamp: ${STAMP}.`, ""].join("\n");
const ROW = `| \`bash-timeout-ceiling\` | 600000 ms | \`tools-reference\` docs page | ${STAMP} |`;
const factsDoc = (...rows) =>
  ["# Platform sources", "", "## Facts", "", "| Id | Fact (fallback) | Source | Stamp |", "| --- | --- | --- | --- |", ...rows, "",
    "## Digest freshness", "", "| Not | a | facts | row |", ""].join("\n");
const OWNER = { path: "src/core/pure/pricing.mjs", text: `// Prices and windows ${STAMP}\nexport const X = 1;\n` };
const CLEAN = { notes: NOTES, sources: factsDoc(ROW), owners: [OWNER] };
const NOTE_ERROR = (letter) =>
  `docs/platform-notes.md: § (${letter}) does not open with a parseable "Stamp: verified against Claude Code X.Y.Z on YYYY-MM-DD." line`;

test("a stamped tree has no errors, and absent files hold nothing", () => {
  assert.deepEqual(platformFactErrors(CLEAN), []);
  assert.deepEqual(platformFactErrors({ notes: null, sources: null, owners: [] }), []);
});

test("a lettered note section whose first line is not a stamp fails, naming the section", () => {
  const notes = NOTES.replace(`## (b) Second\n\nStamp: ${STAMP}.`, "## (b) Second\n\nBody first.");
  assert.deepEqual(platformFactErrors({ ...CLEAN, notes }), [NOTE_ERROR("b")]);
});

test("a note stamp on a day that does not exist fails", () => {
  const notes = NOTES.replace(`Stamp: ${STAMP}.`, "Stamp: verified against Claude Code 2.1.334 on 2026-02-30.");
  assert.deepEqual(platformFactErrors({ ...CLEAN, notes }), [NOTE_ERROR("a")]);
});

test("a sources file without a Facts table, or with another header, fails", () => {
  assert.deepEqual(platformFactErrors({ ...CLEAN, sources: "# Platform sources\n\n## Stamp\n" }), [
    "references/platform-sources.md: no ## Facts table",
  ]);
  const renamed = factsDoc(ROW).replace("| Id | Fact (fallback) | Source | Stamp |", "| Id | Fact | Source | Stamp |");
  assert.deepEqual(platformFactErrors({ ...CLEAN, sources: renamed }), [
    'references/platform-sources.md § Facts: the header is not "| Id | Fact (fallback) | Source | Stamp |"',
  ]);
});

test("a Facts row with an empty field, a missing cell or an unparseable stamp fails, naming the row", () => {
  const noSource = ROW.replace("`tools-reference` docs page", "");
  assert.deepEqual(platformFactErrors({ ...CLEAN, sources: factsDoc(noSource) }), [
    "references/platform-sources.md § Facts: row bash-timeout-ceiling: Source is empty",
  ]);
  assert.deepEqual(platformFactErrors({ ...CLEAN, sources: factsDoc("| `bash-timeout-ceiling` | 600000 ms | docs |") }), [
    "references/platform-sources.md § Facts: row bash-timeout-ceiling: has 3 cells, not 4",
  ]);
  const badStamp = ROW.replace(STAMP, "verified against Claude Code 2.1 on 2026-12-02");
  assert.deepEqual(platformFactErrors({ ...CLEAN, sources: factsDoc(badStamp) }), [
    'references/platform-sources.md § Facts: row bash-timeout-ceiling: unparseable stamp "verified against Claude Code 2.1 on 2026-12-02"',
  ]);
});

test("an unstamped note section with a longer letter heading fails too", () => {
  const notes = `${NOTES}\n## (aa) Later\n\nBody first.\n`;
  assert.deepEqual(platformFactErrors({ ...CLEAN, notes }), [NOTE_ERROR("aa")]);
});

test("a Facts table that holds no row fails", () => {
  assert.deepEqual(platformFactErrors({ ...CLEAN, sources: factsDoc() }), [
    "references/platform-sources.md § Facts: the table holds no row",
  ]);
});

test("a Facts table without a separator row under its header fails", () => {
  const unseparated = factsDoc(ROW).replace("| --- | --- | --- | --- |\n", "");
  assert.deepEqual(platformFactErrors({ ...CLEAN, sources: unseparated }), [
    'references/platform-sources.md § Facts: no "---" separator row follows the header',
  ]);
});

test("a Facts row written without a leading pipe fails, naming the row", () => {
  const pipeless = ROW.replace("| ", "");
  for (const sources of [factsDoc(pipeless), factsDoc(ROW, pipeless)])
    assert.deepEqual(platformFactErrors({ ...CLEAN, sources }), [
      'references/platform-sources.md § Facts: row bash-timeout-ceiling: does not open with "|"',
    ]);
});

test("every Facts row runtime prose names exists", () => {
  for (const id of ["ask-user-question-limits", "subagent-model-precedence", "terminal-notifications"])
    assert.ok(
      REAL_FACTS.split("\n").some((line) => line.startsWith(`| \`${id}\` |`)),
      `references/platform-sources.md § Facts has no ${id} row`,
    );
});

test("a code owner without a stamp, or with a malformed one, fails naming the file", () => {
  assert.deepEqual(platformFactErrors({ ...CLEAN, owners: [{ path: "src/measure/depth-probe.mjs", text: "export const Y = 2;\n" }] }), [
    "src/measure/depth-probe.mjs: carries no verified stamp",
  ]);
  const malformed = { path: "scripts/claude-settings.mjs", text: "// verified against Claude Code 2.1.334 on 2026-13-01\n" };
  assert.deepEqual(platformFactErrors({ ...CLEAN, owners: [malformed] }), [
    'scripts/claude-settings.mjs:1: unparseable stamp "verified against Claude Code 2.1.334 on 2026-13-01"',
  ]);
});

test("a heading or an HTML comment directly under the last Facts row ends the table", () => {
  const under = (line) => ["# Platform sources", "", "## Facts", "", "| Id | Fact (fallback) | Source | Stamp |", "| --- | --- | --- | --- |", ROW, line, "", "Prose.", ""].join("\n");
  assert.deepEqual(platformFactErrors({ ...CLEAN, sources: under("### Reading the table") }), []);
  assert.deepEqual(platformFactErrors({ ...CLEAN, sources: under("<!-- generated rows end here -->") }), []);
});

test("a pipe-led broken row after a blank line is still rejected", () => {
  const sources = factsDoc(ROW).replace(`${ROW}\n`, `${ROW}\n\n| \`broken\` | only two |\n`);
  assert.notDeepEqual(platformFactErrors({ ...CLEAN, sources }), []);
});
