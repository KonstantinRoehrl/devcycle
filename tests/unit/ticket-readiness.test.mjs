import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { commitAll, makeRepo, writeInto } from "./helpers.mjs";
import { readiness } from "../../scripts/ticket-readiness.mjs";

const SCRIPT = fileURLToPath(new URL("../../scripts/ticket-readiness.mjs", import.meta.url));

function repoWith(files) {
  const dir = makeRepo();
  for (const [p, text] of Object.entries(files)) writeInto(dir, p, text);
  commitAll(dir, "fixture");
  return dir;
}

const READY = [
  "# Add a retry to the fetcher",
  "",
  "Change `src/fetch.js` so `fetchOnce` retries once on a timeout.",
  "",
  "## Acceptance criteria",
  "- [ ] a timeout retries once",
  "- [ ] a second timeout throws",
  "",
].join("\n");

test("a one-package ticket with criteria and resolving paths is ready", () => {
  const dir = repoWith({ "src/fetch.js": "export function fetchOnce() {}\n" });
  assert.deepEqual(readiness(READY, { repoRoot: dir }), {
    ready: true, criteria: 2, namedPaths: ["src/fetch.js", "fetchOnce"], unresolved: [], openMarkers: [],
  });
});

test("a ticket with a <tbd> is not ready", () => {
  const dir = repoWith({ "src/fetch.js": "export function fetchOnce() {}\n" });
  const out = readiness(READY.replace("retries once", "retries <tbd> times"), { repoRoot: dir });
  assert.equal(out.ready, false);
  assert.deepEqual(out.openMarkers, ["<tbd>"]);
});

test("a ticket naming a missing file stays ready and reports the file in unresolved", () => {
  const dir = repoWith({ "src/fetch.js": "export function fetchOnce() {}\n" });
  const out = readiness(READY.replace("Change `src/fetch.js`", "Create `src/retry.js` beside `src/fetch.js`"), { repoRoot: dir });
  assert.equal(out.ready, true);
  assert.deepEqual(out.unresolved, ["src/retry.js"]);
});

test("list items under an Acceptance heading count once each, checklists anywhere count, fences never", () => {
  const dir = repoWith({ "lib/a.py": "def run():\n    pass\n" });
  const text = [
    "Fix `lib/a.py`.", "", "- [x] already checked elsewhere", "",
    "## Acceptance", "- runs clean", "1. exits 0", "- [ ] logs once", "",
    "```md", "- [ ] inside a fence", "TODO in a fence", "```", "",
  ].join("\n");
  const out = readiness(text, { repoRoot: dir });
  assert.equal(out.criteria, 4);
  assert.deepEqual(out.openMarkers, []);
});

test("open markers: TBD, TODO, open question, decide at, and a question under an Open heading", () => {
  const dir = repoWith({ "a.txt": "x\n" });
  const text = [
    "Touch `a.txt`.", "- [ ] done", "", "Size is TBD. TODO: name it.",
    "There is an open question about caching; decide at review.", "",
    "## Open items", "Should it log?", "",
  ].join("\n");
  assert.deepEqual(readiness(text, { repoRoot: dir }).openMarkers,
    ["TBD", "TODO", "open question", "decide at", "Should it log?"]);
});

test("a ticket with no criteria or no named path is not ready; URLs are not paths", () => {
  const dir = repoWith({ "a.txt": "x\n" });
  assert.equal(readiness("Touch `a.txt`.\n", { repoRoot: dir }).ready, false);
  const out = readiness("See https://example.com/a/b.html\n- [ ] works\n", { repoRoot: dir });
  assert.deepEqual([out.ready, out.namedPaths], [false, []]);
});

test("an unresolved backticked symbol is reported", () => {
  const dir = repoWith({ "src/x.js": "export const known = 1;\n" });
  const out = readiness("Rename `known` to `unknownName` in `src/x.js`.\n- [ ] renamed\n", { repoRoot: dir });
  assert.deepEqual(out.unresolved, ["unknownName"]);
});

test("the CLI prints one JSON line and exits 0; an unreadable ticket exits 2", () => {
  const dir = repoWith({ "src/fetch.js": "export function fetchOnce() {}\n" });
  const ticket = writeInto(dir, "ticket.md", READY);
  const ok = spawnSync(process.execPath, [SCRIPT, ticket, "--repo", dir], { encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).ready, true);
  const bad = spawnSync(process.execPath, [SCRIPT, join(dir, "missing.md"), "--repo", dir], { encoding: "utf8" });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /^ticket-readiness: /);
});

test("a negated open-question phrase is not a marker, an affirmative one still is", () => {
  const dir = repoWith({ "src/fetch.js": "export function fetchOnce() {}\n" });
  const markers = (extra) => readiness(READY + extra, { repoRoot: dir }).openMarkers;
  for (const clean of ["No open questions remain.", "There are none open questions.", "Zero open question left.", "Every resolved open question is closed.", "Shipped without open questions."])
    assert.deepEqual(markers(clean), [], clean);
  assert.deepEqual(markers("One open question remains."), ["open question"]);
  assert.deepEqual(markers("No decision yet; open question: which retry count?"), ["open question"]);
  assert.equal(readiness(READY + "No open questions remain.", { repoRoot: dir }).ready, true);
});

test("a negation far from the phrase, past punctuation, or inside a hyphenated word does not hide a real open question", () => {
  const dir = repoWith({ "src/fetch.js": "export function fetchOnce() {}\n" });
  const markers = (extra) => readiness(READY + extra, { repoRoot: dir }).openMarkers;
  for (const open of [
    "There is no agreed retry count, open question: how many?",
    "Retries are out of scope (no decision yet) - open question: which backoff?",
    "This is a no-op for now, open question: which?",
    "There is no-op open question: which?",
    "No, open question: which?",
  ])
    assert.deepEqual(markers(open), ["open question"], open);
  assert.equal(readiness(READY + "There is no agreed retry count, open question: how many?", { repoRoot: dir }).ready, false);
});

test("a prose host path is not a named repo path, while a repo directory that looks like a host still is", () => {
  const dir = repoWith({ "src/fetch.js": "export function fetchOnce() {}\n", "docs.io/guide/index.html": "<p></p>\n" });
  const out = readiness(READY + "See example.com/guide/index.html and `docs.io/guide/index.html`.\n", { repoRoot: dir });
  assert.deepEqual(out.namedPaths, ["src/fetch.js", "fetchOnce", "docs.io/guide/index.html"]);
  assert.deepEqual(out.unresolved, []);
});
