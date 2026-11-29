import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => (existsSync(join(root, rel)) ? readFileSync(join(root, rel), "utf8") : "");
const pb = () => read("playbooks/triaging-issues.md");
const HEADINGS = ["## Boundaries", "## Lookup", "## Fetch", "## Carry", "## Read and decompose", "## Verify", "## Rank", "## Cluster", "## Roadmap cross-check", "## Report", "## Delta", "## Cost"];
const section = (h) => (pb().split(`\n${h}\n`)[1] ?? "").split("\n## ")[0];

test("the skill is a thin pointer at the triaging-issues playbook", () => {
  const skill = read("skills/triage-issues/SKILL.md");
  assert.match(skill, /^---\nname: triage-issues\ndescription: "[^"]+"\n---\n/);
  assert.ok(skill.includes("Follow `${CLAUDE_PLUGIN_ROOT}/playbooks/triaging-issues.md`."));
});

test("the playbook walks its sections in order and follows the shared issue-folding owner", () => {
  const at = HEADINGS.map((h) => pb().indexOf(`\n${h}\n`));
  assert.ok(at.every((i) => i > 0), `missing a section: ${HEADINGS.filter((_, k) => at[k] <= 0)}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at);
  assert.ok(section("## Fetch").includes("${CLAUDE_PLUGIN_ROOT}/references/issue-folding.md"));
  assert.doesNotMatch(pb(), /#44/, "the issue-folding worked example belongs to the reference, not here");
});

test("the fetch keeps tracked issues and stops on any unavailable reason", () => {
  const f = section("## Fetch");
  assert.match(f, /issue-intake\.mjs" --repo <owner\/name> --scratch \.devcycle\/issue-intake\/triage-<date> --include-tracked/);
  assert.match(f, /count-mismatch/);
  assert.match(f, /stops the run/);
});

test("it is read-only toward GitHub and denies the state file", () => {
  assert.doesNotMatch(pb(), /gh\s+issue\s+(create|close|comment|edit|label|delete|reopen)\b/);
  assert.match(section("## Boundaries"), /starts no cycle/);
  assert.match(section("## Boundaries"), /no `\.devcycle\/state\.md`/);
});

test("the roadmap answer is recorded and a missing roadmap is an explicit line", () => {
  const r = section("## Roadmap cross-check");
  assert.match(r, /`previous`'s `roadmap`/);
  assert.match(r, /ROADMAP\.md/);
  assert.match(r, /Roadmap: none found\./);
});

test("the report ends in the data block and each cluster carries a self-contained task text", () => {
  const r = section("## Report");
  assert.match(r, /YYYY-MM-DD-issue-triage\.md/);
  assert.match(r, /issue-triage\.mjs" remember --report-dir <dir> --roadmap <path\|none>/);
  assert.match(r, /self-contained task text/);
  assert.match(r, /\/devcycle:cycle /);
  assert.match(r, /issue-triage-data/);
});

test("the delta is script-computed from the previous report's block", () => {
  const d = section("## Delta");
  assert.match(d, /issue-triage\.mjs" delta --previous <previous> --current <new report>/);
  assert.match(d, /First run: no previous report\./);
});

test("the routing table and the docs hub carry triage-issues", () => {
  assert.match(read("docs/routing.md"), /\| `triage-issues` \| read-only \| yes \|/);
  const hub = read("docs/README.md");
  assert.ok(hub.includes("(../skills/triage-issues/SKILL.md)"));
  assert.ok(hub.includes("(playbooks/triaging-issues/README.md)"));
});

test("the report is written to the path next prints, so a same-day rerun keeps the earlier report", () => {
  assert.match(section("## Report"), /issue-triage\.mjs" next --dir <reportDir>/);
  const d = section("## Delta");
  assert.match(d, /Run `next` and write/);
  assert.match(d, /same-day rerun/);
});

test("a lookup runs show from any worktree, writes nothing and runs no other step", () => {
  const l = section("## Lookup");
  assert.match(l, /issue-triage\.mjs" show \[C<n>\]/);
  assert.match(l, /--kickoff/);
  assert.match(l, /writes nothing/);
  assert.match(l, /at most one `gh` call/);
});

test("the run fetches first and verifies on the base worktree, never the checkout", () => {
  assert.match(section("## Fetch"), /`git fetch`/);
  assert.match(section("## Boundaries"), /\.devcycle\/issue-triage\/base/);
  const v = section("## Verify");
  assert.match(v, /issue-triage\.mjs" tree add/);
  assert.match(v, /tree remove/);
  assert.match(v, /on the base worktree/);
  assert.match(v, /never verifies on the checkout/);
  assert.doesNotMatch(pb(), /on the user's current branch/);
  const folding = read("references/issue-folding.md");
  assert.doesNotMatch(folding, /on the user's current branch/);
  assert.match(folding, /base worktree `playbooks\/triaging-issues\.md` § Verify/);
});

test("the header names how far the checkout is behind the base it was verified on", () => {
  const r = section("## Report");
  assert.match(r, /Checkout is <n> commits behind <base> \(as of the fetch at the start of this run\); verified on <base> at <sha>\./);
  assert.match(r, /level with <base>/);
});

test("the report writes a version 2 data block with fragments, outcomes and stable cluster ids", () => {
  const r = section("## Report");
  assert.ok(r.includes("{version:2, generatedAt, repo, branch, commit, base, behind, total, fetched, roadmap, nextCluster, issues:[{number,title,updatedAt,impact,severity,clusters,fixedBy,outcome,seenFixes,tracked?}], fragments:[{id,issue,kind,claim,anchors,verdict,commit,fixedBy}], clusters:[{id,title,fragments,issues,dependsOn,status,summary,task}]}"));
  assert.match(r, /`tracked` is `true` for an issue devcycle's own intake tracks/);
  assert.match(r, /`partial`/);
  assert.match(r, /without the prefix/);
  assert.match(section("## Read and decompose"), /anchors/);
});

test("the skill and the docs name the lookup and the base, not the user's branch", () => {
  const skill = read("skills/triage-issues/SKILL.md");
  assert.match(skill, /'what is in C14'/);
  assert.match(skill, /'show the open clusters'/);
  for (const rel of ["skills/triage-issues/SKILL.md", "docs/README.md", "docs/playbooks/triaging-issues/README.md"])
    assert.doesNotMatch(read(rel), /on your branch/, rel);
  for (const rel of ["README.md", "docs/README.md", "docs/playbooks/triaging-issues/README.md"])
    assert.match(read(rel), /`show`/, rel);
});

test("carry drafts the rerun from the previous report before anything is decomposed", () => {
  const c = section("## Carry");
  assert.match(c, /issue-triage\.mjs" carry --intake \.devcycle\/issue-intake\/triage-<date>\/intake\.json --previous <previous> --out \.devcycle\/issue-intake\/triage-<date>\/carry\.json/);
  for (const field of ["needsRank", "needsDecompose", "candidates", "missingAnchors", "reverify", "stale"])
    assert.match(c, new RegExp("`" + field + "`"), field);
  assert.match(c, /first run/);
  assert.match(section("## Fetch"), /> \.devcycle\/issue-intake\/triage-<date>\/intake\.json/);
});

test("only flagged issues are decomposed and ranked, and verify adds candidates and reverify fragments", () => {
  assert.match(section("## Read and decompose"), /`needsDecompose`/);
  assert.match(section("## Rank"), /`needsRank`/);
  const v = section("## Verify");
  for (const word of ["candidates", "reverify", "seenFixes", "partial"]) assert.match(v, new RegExp("`" + word + "`"), word);
  assert.match(section("## Cost"), /`needsDecompose`/);
});

test("cluster ids are stable: new clusters take nextCluster and stale ones are rewritten", () => {
  const c = section("## Cluster");
  assert.match(c, /`nextCluster`/);
  assert.match(c, /never reused or renumbered/);
  assert.match(c, /`stale`/);
  assert.match(c, /`done`/);
});

test("the written block drops the draft-only fields", () => {
  assert.match(section("## Report"), /`needsRank`, `needsDecompose`, `candidates`, `missingAnchors`, `reverify` and `stale`/);
});

test("the shared reference verifies scan candidates and reverify fragments and defines partial, and the docs name carry", () => {
  const folding = read("references/issue-folding.md");
  assert.match(folding, /scan candidate/);
  assert.match(folding, /`reverify`/);
  assert.match(folding, /`partial`/);
  for (const rel of ["README.md", "docs/playbooks/triaging-issues/README.md"]) assert.match(read(rel), /`carry`/, rel);
});

test("the fetch creates its scratch directory before the redirect opens a file in it", () => {
  assert.match(section("## Fetch"), /mkdir -p \.devcycle\/issue-intake\/triage-<date> && node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/issue-intake\.mjs".* > \.devcycle\/issue-intake\/triage-<date>\/intake\.json/);
});

test("previous is resolved once, before carry uses it, and later sections reuse that value", () => {
  const ran = pb().indexOf('issue-triage.mjs" previous');
  assert.ok(ran > 0, "previous is never run");
  assert.ok(ran < pb().indexOf("--previous <previous>"), "previous is run after --previous <previous> is used");
  assert.match(section("## Carry") + section("## Fetch"), /`previous` field/);
  assert.doesNotMatch(section("## Roadmap cross-check"), /issue-triage\.mjs" previous/);
  assert.doesNotMatch(section("## Delta"), /issue-triage\.mjs" previous/);
});
