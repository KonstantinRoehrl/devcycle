// Every prose restatement of the context-depth bands, held to scripts/depth-bands.mjs: SITES builds
// each one from OVER_BUDGET / HARD_STOP, so changing a constant fails here until the prose moves
// with it, and the coverage guard fails on a band percentage in a file or phrase nobody listed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { HARD_STOP, OVER_BUDGET, wholePercent } from "../../scripts/depth-bands.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const OB = wholePercent(OVER_BUDGET);
const HS = wholePercent(HARD_STOP);

const SITES = [
  ["references/delegation.md", `over budget at ≥${OB}% of the window, hard stop at ≥${HS}%`],
  ["playbooks/maintaining-the-repo.md", `hard stop at the ≥${HS}% context-depth band`],
  ["docs/playbooks/maintaining-the-repo/README.md", `hard stop at the ≥${HS}% context-depth band`],
  [".claude-plugin/plugin.json", `once the subagent passes ${OB}% of its context window`],
  [".claude-plugin/plugin.json", `refuses Read, Grep, Glob, WebFetch and WebSearch at ${HS}%`],
  ["docs/configuration/README.md", `from ${OB}% of its window`],
  ["docs/configuration/README.md", `refuses reads at ${HS}%`],
  ["docs/design/README.md", `passes ${OB}% of its context window`],
  ["docs/design/README.md", `refuses reads at ${HS}%`],
  ["docs/README.md", `passes ${OB}% of its window`],
  ["docs/README.md", "refuses `Read`/`Grep`/`Glob`/`WebFetch`/`WebSearch` at " + `${HS}%`],
  ["docs/README.md", `marking \`warn\` from ${OB}% and \`breach\` from ${HS}% of the subagent's context window`],
];

// A window percentage that is not a depth band: Claude Code's skill-listing budget.
const NOT_BANDS = [["docs/platform-notes.md", "1% of the model's context window"]];

// A band percentage in prose: tied to the window, after ≥, after a band name, after a refused-read
// list, or after the agent-depth classes. Dated history (docs/audits/, docs/decisions/) is not scanned.
const GUARD = [
  /\d+ ?% of (?:the |its |a |the subagent's |the model's |the running model's )?(?:context )?window/g,
  /≥ ?\d+ ?%/g,
  /(?:hard[ -]stop|over[ -]budget)[^.\n|]{0,40}?\d+ ?%/gi,
  /\brefus\w*\b[^.\n|]{0,100}? at \d+ ?%/g,
  /`?(?:warn|breach)`? (?:from|above|at) \d+ ?%/g,
];
const SCANNED = ["commands", "playbooks", "references", "skills", "agents", "docs", ".claude-plugin/plugin.json"];
const UNSCANNED = /^docs\/(?:audits|decisions)\//;

const read = (path) => readFileSync(`${ROOT}${path}`, "utf8");
const spans = (text, phrase) => {
  const found = [];
  for (let i = text.indexOf(phrase); i !== -1; i = text.indexOf(phrase, i + 1)) found.push([i, i + phrase.length]);
  return found;
};

test("every listed site states the bands as the constants render them", () => {
  const missing = SITES.filter(([path, phrase]) => !read(path).includes(phrase));
  assert.deepEqual(missing, [], `band prose drifted from OVER_BUDGET=${OVER_BUDGET} / HARD_STOP=${HARD_STOP}`);
});

test("the coverage guard: every band percentage in the scanned prose is a listed site", () => {
  const files = spawnSync("git", ["ls-files", "--", ...SCANNED], { cwd: ROOT, encoding: "utf8" }).stdout
    .split("\n").filter((f) => /\.(?:md|json)$/.test(f) && !UNSCANNED.test(f));
  assert.ok(files.length > 100, `git ls-files listed ${files.length} files`);
  const unlisted = [];
  for (const path of files) {
    const text = read(path);
    const covered = [...SITES, ...NOT_BANDS].filter(([p]) => p === path).flatMap(([, phrase]) => spans(text, phrase));
    for (const re of GUARD)
      for (const m of text.matchAll(re))
        if (!covered.some(([from, to]) => m.index >= from && m.index + m[0].length <= to))
          unlisted.push(`${path}:${text.slice(0, m.index).split("\n").length}: ${m[0]}`);
  }
  assert.deepEqual(unlisted, [], "a band percentage outside SITES: list it there, built from the constants");
});

test("the guard catches a hard-stop-only wording and passes the bars that are not bands", () => {
  const hits = (s) => GUARD.some((re) => s.match(re) !== null);
  for (const s of ["refuses reads at 25%", "hard stop at ≥25%", "from 25% of its window", "marking `warn` from 25%", "over budget at 25%"])
    assert.ok(hits(s), s);
  for (const s of ["20% non-test code fences", "whose bar is `<= 15%`", "P4 `<= 150000`", "8×, 30%"])
    assert.ok(!hits(s), s);
});
