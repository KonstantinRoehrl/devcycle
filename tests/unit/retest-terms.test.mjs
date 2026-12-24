// scripts/retest-terms.mjs: which stamped platform facts a Claude Code release may have changed.
import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { STAMPED_DOCS, TERMS_JSON, changelogReleases, firedTriggers, stampedItems, termsErrors } from "../../scripts/retest-terms.mjs";
import { scanStamps } from "../../scripts/assumption-register.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const stamp = (v) => `verified against Claude Code ${v} on 2026-12-01`;
const DOC = [
  "# Register", "",
  "### A-1 — Reset", "",
  "- Doc URL: https://code.claude.com/docs/en/context-window.md",
  `- Verified: ${stamp("2.1.10")}`, "",
  "## (b) Notes", "",
  `Stamp: ${stamp("2.1.12")}.`, "",
  "## List", "",
  "| Feature | Source | Stamp |", "| --- | --- | --- |",
  `| \`/goal\` (a gloss) | \`goal\` docs page | ${stamp("2.1.10")} |`,
].join("\n");
const CHANGELOG = [
  "# Changelog", "* a line before any release",
  "**2.1.13**", "", "December 3, 2026", "", "* Fixed Compaction losing the plan", "* Added a thing, see [goals](https://code.claude.com/docs/en/goal)",
  "**2.1.12**", "", "* Changed `/goal` limits", "* See https://code.claude.com/docs/en/goal-setting",
  "**2.1.10**", "", "* Changed compaction",
].join("\n");
const registry = (over = {}) => ({ readThrough: "2.1.1", items: { "doc.md": { "A-1": { terms: ["compact"] }, "(b)": { terms: [], reason: "a local measurement" }, "/goal": { terms: ["/goal"] } } }, ...over });
const run = (over = {}) => firedTriggers({ registry: registry(), docs: { "doc.md": DOC }, releases: changelogReleases(CHANGELOG), installed: "2.1.13", ...over });

test("a stamped item is a table row by its name, or the lettered or A-<n> section around the stamp", () => {
  assert.deepEqual(stampedItems(DOC), [
    { key: "A-1", line: 6, version: "2.1.10", pages: ["context-window"] },
    { key: "(b)", line: 10, version: "2.1.12", pages: [] },
    { key: "/goal", line: 16, version: "2.1.10", pages: ["goal"] },
  ]);
});

test("every stamp in devcycle's own three docs belongs to a named item", () => {
  for (const path of STAMPED_DOCS) {
    const text = readFileSync(join(ROOT, path), "utf8");
    const items = stampedItems(text);
    assert.equal(items.length, scanStamps(text).length, path);
    assert.ok(items.length > 0, path);
    assert.deepEqual(items.filter((item) => item.key.startsWith("line ")), [], path);
  }
});

test("the changelog splits into releases, newest first, keeping only bullets under a release", () => {
  const releases = changelogReleases(CHANGELOG);
  assert.deepEqual(releases.map((r) => [r.version, r.lines.length]), [["2.1.13", 2], ["2.1.12", 2], ["2.1.10", 1]]);
  assert.equal(releases[0].lines[0], "* Fixed Compaction losing the plan");
});

test("a term or a link to the item's page fires, bug fixes included, only after the stamp and up to the installed version", () => {
  const { checked, fired, unknown } = run();
  assert.equal(checked, 3);
  assert.deepEqual(unknown, []);
  assert.deepEqual(fired, [
    { path: "doc.md", line: 6, key: "A-1", stamped: "2.1.10", matches: [{ version: "2.1.13", line: "* Fixed Compaction losing the plan" }] },
    { path: "doc.md", line: 16, key: "/goal", stamped: "2.1.10", matches: [
      { version: "2.1.13", line: "* Added a thing, see [goals](https://code.claude.com/docs/en/goal)" },
      { version: "2.1.12", line: "* Changed `/goal` limits" },
    ] },
  ]);
  assert.deepEqual(run({ installed: "2.1.12" }).fired.map((f) => [f.key, f.matches.length]), [["/goal", 1]]);
});

test("a page link counts wherever it sits on the line, and only as a Claude Code docs address", () => {
  const hits = (line) => run({ releases: [{ version: "2.1.13", lines: [line] }, { version: "2.1.10", lines: [] }] }).fired.map((f) => f.key);
  assert.deepEqual(hits("* See https://code.claude.com/docs/en/goal-setting and https://code.claude.com/docs/en/goal"), ["/goal"]);
  assert.deepEqual(hits("* See https://platform.claude.com/docs/en/goal"), []);
});

test("readThrough moves the start past what was already read, and never before a newer stamp", () => {
  assert.deepEqual(run({ registry: registry({ readThrough: "2.1.13" }) }).fired, []);
  assert.deepEqual(run({ registry: registry({ readThrough: "2.1.12" }) }).fired.map((f) => f.matches.map((m) => m.version)), [["2.1.13"], ["2.1.13"]]);
});

test("a range the changelog does not cover is unknown, never clean", () => {
  const cut = changelogReleases(CHANGELOG).slice(0, 1);
  assert.deepEqual(run({ releases: cut }).unknown[0], "doc.md:6: A-1: the changelog read covers 2.1.13 to 2.1.13, not 2.1.10 to 2.1.13");
  assert.deepEqual(run({ releases: cut }).fired, []);
  assert.equal(run({ installed: "2.1.14" }).unknown.length, 3);
  assert.match(run({ releases: [] }).unknown[0], /covers no release, not 2\.1\.10 to 2\.1\.13$/);
  const broken = run({ docs: { "doc.md": DOC.replace("2.1.12 on", "2.1 on") } });
  assert.deepEqual(broken.unknown, ["doc.md:10: (b): its stamp is unreadable"]);
});

test("the terms file must name every stamped item, no other, and say why an item has no terms", () => {
  const errors = (edit) => {
    const r = registry();
    edit(r);
    return termsErrors(r, { "doc.md": DOC });
  };
  assert.deepEqual(errors(() => {}), []);
  assert.deepEqual(errors((r) => { delete r.items["doc.md"]["A-1"]; }), ['doc.md: stamped item "A-1" has no entry']);
  assert.deepEqual(errors((r) => { r.items["doc.md"]["A-9"] = { terms: ["x"] }; }), ['doc.md: entry "A-9" names no stamped item']);
  assert.deepEqual(errors((r) => { delete r.items["doc.md"]["(b)"].reason; }), ['doc.md: entry "(b)" has no terms and no reason']);
  assert.deepEqual(errors((r) => { r.items["doc.md"]["A-1"].terms = [" "]; }), ['doc.md: entry "A-1" terms must be an array of non-empty strings']);
  assert.deepEqual(errors((r) => { r.items["other.md"] = {}; }), ['"other.md" is not a stamped doc']);
  assert.deepEqual(errors((r) => { r.readThrough = "latest"; }), ['readThrough "latest" is not X.Y.Z']);
  assert.deepEqual(termsErrors([], {}), ["needs a readThrough version and an items object"]);
  assert.deepEqual(termsErrors(registry(), { "doc.md": `${DOC}\n| \`/goal\` | x | ${stamp("2.1.10")} |` }), ['doc.md: two stamped items are named "/goal"']);
});

test("devcycle's own terms file covers its own docs", () => {
  const docs = Object.fromEntries(STAMPED_DOCS.map((path) => [path, readFileSync(join(ROOT, path), "utf8")]));
  assert.deepEqual(termsErrors(JSON.parse(readFileSync(join(ROOT, TERMS_JSON), "utf8")), docs), []);
});

test("a markdown escape in a changelog line does not hide a term, and the line is reported as published", () => {
  const line = "* Fixed agent\\_type and BASH\\_MAX\\_TIMEOUT\\_MS";
  for (const term of ["agent_type", "BASH_MAX_TIMEOUT_MS"]) {
    const escaped = run({
      registry: registry({ items: { "doc.md": { "A-1": { terms: [term] } } } }),
      releases: [{ version: "2.1.13", lines: [line] }, { version: "2.1.10", lines: [] }],
    });
    assert.deepEqual(escaped.fired.map((f) => [f.key, f.matches]), [["A-1", [{ version: "2.1.13", line }]]], term);
  }
});

test("a changelog with no release is unknown even when nothing is left to read, and a readable one is not", () => {
  const nothingLeft = { registry: registry({ readThrough: "2.1.13" }) };
  assert.deepEqual(run({ ...nothingLeft, releases: changelogReleases("") }).unknown, ["the changelog read covers no release"]);
  assert.deepEqual(run(nothingLeft).unknown, []);
});

test("a model release line fires every register entry that names a model release as its retest trigger", () => {
  const docs = Object.fromEntries(STAMPED_DOCS.map((path) => [path, readFileSync(join(ROOT, path), "utf8")]));
  const terms = JSON.parse(readFileSync(join(ROOT, TERMS_JSON), "utf8"));
  for (const line of ["* Added Claude Opus 9, $4/$20 per Mtok", "* Claude Opus 9 is now the default Opus model"]) {
    const releases = [{ version: "99.0.0", lines: [line] }, { version: terms.readThrough, lines: [] }];
    const keys = firedTriggers({ registry: terms, docs, releases, installed: "99.0.0" }).fired.map((f) => f.key);
    for (const key of ["A-1", "A-2", "A-3", "A-4"]) assert.ok(keys.includes(key), `${key} did not fire on ${line}`);
  }
});
