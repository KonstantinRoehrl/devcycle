// Every prose restatement of the context-depth bands, held to scripts/depth-bands.mjs: SITES builds
// each one from CEILING / OVER_BUDGET / HARD_STOP, so changing a constant fails here until the prose moves
// with it, and the coverage guard fails on a band percentage in a file or phrase nobody listed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { CEILING, HARD_STOP, OVER_BUDGET, wholePercent } from "../../scripts/depth-bands.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const OB = wholePercent(OVER_BUDGET);
const HS = wholePercent(HARD_STOP);
const C = wholePercent(CEILING);

const SITES = [
  ["references/delegation.md", `over budget at ≥${OB}% of the window, hard stop at ≥${HS}%`],
  ["playbooks/maintaining-the-repo.md", `hard stop at the ≥${HS}% context-depth band`],
  ["docs/playbooks/maintaining-the-repo/README.md", `hard stop at the ≥${HS}% context-depth band`],
  [".claude-plugin/plugin.json", `or once it reaches ${C}% of its context window`],
  [".claude-plugin/plugin.json", `falls back to a budget note from ${OB}%`],
  [".claude-plugin/plugin.json", `refuses Read, Grep, Glob, WebFetch and WebSearch at ${C}%, or at ${HS}% on the fallback`],
  ["docs/configuration/README.md", `or it reaches ${C}% of its window`],
  ["docs/configuration/README.md", `unpriced, a budget note from ${OB}%`],
  ["docs/configuration/README.md", `refuses reads at ${C}%, or ${HS}% on the fallback`],
  ["docs/design/README.md", `or it reaches ${C}% of its context window`],
  ["docs/design/README.md", `a budget note from ${OB}% when the cost cannot be priced`],
  ["docs/design/README.md", `refuses reads at ${C}%, or ${HS}% on the fallback`],
  ["docs/README.md", `or reaches ${C}% of its window`],
  ["docs/README.md", `a budget note from ${OB}% when the cost cannot be priced`],
  ["docs/README.md", "refuses `Read`/`Grep`/`Glob`/`WebFetch`/`WebSearch` at " + `${C}%, or ${HS}% on the fallback`],
  ["docs/README.md", `marking \`warn\` from ${OB}% and \`breach\` from ${HS}% of the subagent's context window`],
];

// A window percentage that is not a depth band: Claude Code's skill-listing budget.
const NOT_BANDS = [["docs/platform-notes.md", "1% of the model's context window"]];

// A band percentage in prose: tied to the window, after ≥, beside a band name, on a read or a refusal,
// or after the agent-depth classes. Dated history (docs/audits/, docs/decisions/) is not scanned.
const GUARD = [
  /\d+ ?% +of +(?:(?:its|a|the(?: +(?:subagent's|model's|running +model's))?) +)?(?:context +)?window/g,
  /≥ *\d+ ?%/g,
  /(?:hard(?:-| +)stop|over(?:-| +)budget)[^.\n|]{0,40}?\d+ ?%/gi,
  /\d+ ?% +(?:context(?:-| +)depth|hard(?:-| +)stop|over(?:-| +)budget)\b/gi,
  /\bdepth +bands?\b[^.\n|]{0,40}?\d+ ?%/gi,
  /\d+ ?% *(?:and|\/) *\d+ ?% +bands\b/gi,
  /\breads? +(?:at|from|above) +\d+ ?%/gi,
  /\b(?:refus\w*|den(?:y|ies|ied|ying)|block(?:s|ed|ing)?)\b[^.\n|]{0,100}? (?:at|from|above) +\d+ ?%/gi,
  /`?(?:warn|breach)`? +(?:from|above|at) +\d+ ?%/g,
];
const SCANNED = ["commands", "playbooks", "references", "skills", "agents", "docs", ".claude-plugin/plugin.json"];
const UNSCANNED = /^docs\/(?:audits|decisions)\//;

const read = (path) => readFileSync(`${ROOT}${path}`, "utf8");
// Prose wraps at any space and may type its apostrophe curly, so it is matched with a lone newline read
// as a space; both swaps keep every offset, which the covered spans and line numbers rely on.
const flatten = (text) => text.replace(/’/g, "'").replace(/(?<!\n)\n(?!\n)/g, " ");
const guardHits = (text) => GUARD.flatMap((re) => [...flatten(text).matchAll(re)]);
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
    for (const m of guardHits(text))
      if (!covered.some(([from, to]) => m.index >= from && m.index + m[0].length <= to))
        unlisted.push(`${path}:${text.slice(0, m.index).split("\n").length}: ${m[0]}`);
  }
  assert.deepEqual(unlisted, [], "a band percentage outside SITES: list it there, built from the constants");
});

test("the guard catches a hard-stop-only wording and passes the bars that are not bands", () => {
  const hits = (s) => guardHits(s).length > 0;
  for (const s of ["refuses reads at 25%", "hard stop at ≥25%", "from 25% of its window", "marking `warn` from 25%", "over budget at 25%"])
    assert.ok(hits(s), s);
  for (const s of ["20% non-test code fences", "whose bar is `<= 15%`", "P4 `<= 150000`", "8×, 30%"])
    assert.ok(!hits(s), s);
});

test("the guard catches every restatement shape, wrapped lines and typographic apostrophes included", () => {
  const missed = [
    `${OB}% of\nits context window`, `${OB}% of its\n  context window`, `hard stop\nat ${HS}%`, `hard\nstop at ${HS}%`,
    `reads at ${HS}%`, `the ${OB}% context-depth band`, `the ${HS}% hard stop`, `a ${HS}% hard stop`,
    `denies Read and Grep at ${HS}%`, `the ${OB}% and ${HS}% bands`, `context-depth bands (${OB}% / ${HS}%)`,
    `reads at ${HS}% are refused`, `blocks Read at ${HS}%`, `denies WebFetch from ${HS}%`,
    `${OB}% of the subagent’s context window`,
  ].filter((s) => guardHits(s).length === 0);
  assert.deepEqual(missed, []);
});
