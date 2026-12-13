import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative, sep } from "node:path";
import { closure } from "../../scripts/context-closure.mjs";
import { maintDir } from "../../scripts/maintenance-findings.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => (existsSync(join(root, rel)) ? readFileSync(join(root, rel), "utf8") : "");
const ASSESSMENT = "references/assessment.md";
const CYCLE_ENTRIES = ["playbooks/reviewing-the-branch.md", "playbooks/planning-waves.md"];
const READ_REF = "${CLAUDE_PLUGIN_ROOT}/" + ASSESSMENT;
const assessment = () => read(ASSESSMENT);
const review = () => read("commands/review.md");
const section = (heading) => {
  const text = assessment();
  const start = text.indexOf(`\n## ${heading}\n`);
  if (start < 0) return "";
  const next = text.indexOf("\n## ", start + 1);
  return text.slice(start, next < 0 ? undefined : next);
};
const prose = (heading) => section(heading).replace(/\s+/g, " ");

const HEADINGS = [
  "Promises",
  "Research before the interview",
  "Earlier audits as leads",
  "Usage evidence",
  "Criteria",
  "The interview",
  "Earned place",
  "Concept inventory",
  "Leads, not findings",
  "The verdict tree",
  "Lenses",
  "The document",
  "Slices",
];

test("references/assessment.md carries its thirteen sections in order", () => {
  const text = assessment();
  const found = HEADINGS.map((h) => text.indexOf(`\n## ${h}\n`));
  assert.ok(found.every((i) => i >= 0), `missing sections: ${HEADINGS.filter((_, k) => found[k] < 0).join(", ")}`);
  assert.deepEqual([...found].sort((a, b) => a - b), found, "sections are out of order");
});

test("commands/review.md selects the assessment with an explicit token and reads the reference", () => {
  assert.match(review(), /`mode:assess`/);
  assert.ok(review().includes(READ_REF), "commands/review.md does not read references/assessment.md");
  assert.ok(
    review().includes("`mode:assess` reviews the whole repository; it cannot be combined with `branch:` or with paths"),
    "the conflict error is missing"
  );
  assert.ok(review().includes("review or assess?"), "the review-or-assess question is missing");
});

test("only commands/review.md reads the assessment reference", () => {
  const readers = [];
  for (const dir of ["commands", "playbooks", "references", "agents"]) {
    for (const f of readdirSync(join(root, dir))) {
      if (f.endsWith(".md") && read(`${dir}/${f}`).includes(READ_REF)) readers.push(`${dir}/${f}`);
    }
  }
  assert.deepEqual(readers, ["commands/review.md"]);
});

test("neither the branch-review nor the planning closure reaches the assessment", () => {
  for (const entry of CYCLE_ENTRIES) {
    const { files } = closure(entry, { follow: "all", root });
    assert.ok(files.length > 1, `${entry}: closure walked nothing, so this check would pass vacuously`);
    for (const leak of [ASSESSMENT, "commands/review.md"]) {
      assert.ok(!files.includes(leak), `${entry} reaches ${leak}, so the stage now loads the assessment`);
    }
  }
});

// Every cycle loads these two closures. Their ceilings sit in a budget fixture, so raising one needs
// a decisions entry (scripts/validate.mjs check 28).
test("the branch-review and planning closures do not grow", () => {
  const budgetPath = "tests/fixtures/surface-budget.json";
  const budgets = JSON.parse(read(budgetPath));
  for (const entry of CYCLE_ENTRIES) {
    const ceiling = budgets[`allHopsBytes:${entry}`];
    assert.ok(Number.isInteger(ceiling), `${budgetPath} holds no all-hops ceiling for ${entry}`);
    const { bytes } = closure(entry, { follow: "all", root });
    assert.ok(
      bytes <= ceiling,
      `${entry}: the all-hops closure is ${bytes} bytes, over its ceiling of ${ceiling}. Cut what grew it; raising the figure is a deliberate decision, not a way to turn this test green`
    );
  }
});

test("earned place names its five points, the shared verdict words and the harm rule", () => {
  const text = section("Earned place");
  for (const point of [/serves a named promise/i, /evidence of need/i, /no simpler or built-in route/i, /proportionate/i, /test that fails without it/i]) {
    assert.match(text, point);
  }
  assert.match(text, /KEEP \| WATCH \| SIMPLIFY \| REMOVE \| CONSOLIDATE/);
  assert.match(text, /`WATCH`[^\n]*condition[^\n]*look again/i);
  assert.match(text, /Every `REMOVE` and `CONSOLIDATE` verdict prints all five points/);
  assert.match(text, /severity of the harm/i);
  assert.match(text, /No case, no finding/);
});

test("the concept inventory labels copies, and only harmful ones become findings", () => {
  const text = section("Concept inventory");
  for (const label of ["`harmful`", "`forced`", "`generated`"]) assert.ok(text.includes(label), `no ${label} label`);
  assert.match(text, /Only `harmful` copies become findings/);
});

test("metric-only observations are leads, and earlier audits are re-verified", () => {
  assert.match(section("Leads, not findings"), /metric-only observation/i);
  assert.match(section("Leads, not findings"), /never in the ranked findings/i);
  const audits = section("Earlier audits as leads");
  for (const mark of ["`holds`", "`fixed`", "`moot`"]) assert.ok(audits.includes(mark), `no ${mark} mark`);
});

test("usage never decides alone, and slices name a matching issue", () => {
  assert.match(section("Usage evidence"), /never decides a verdict on its own/i);
  const slices = section("Slices");
  assert.match(slices, /\*\*Then stop\.\*\*/);
  assert.match(slices, /names that issue/i);
  assert.match(slices, /write-issue/);
});

test("the interview fits one call and keeps the core parts always on", () => {
  const text = section("The interview");
  assert.match(text, /four questions/i);
  assert.match(text, /verdict tree always runs/i);
});

test("lenses report every verdict that changes something, and keep KEEP and WATCH as strengths", () => {
  const text = prose("Lenses");
  assert.match(text, /Every harmful copy and every `SIMPLIFY`, `REMOVE` and `CONSOLIDATE` verdict, at any level, is a finding/);
  assert.match(text, /each defended `KEEP` is a strength, and so is each `WATCH`, with its condition/i);
  assert.match(text, /charter asks for the five points, one short clause each[^.]*claim[^.]*overrides the claim length/i);
});

test("the coordinator only assembles what reviewers returned", () => {
  const text = prose("Lenses");
  assert.match(text, /coordinator only assembles[^.]*from what reviewers returned/i);
  assert.match(text, /reads no source itself: any extra reading[^.]*is a dispatch/i);
  assert.ok(text.includes("`references/delegation.md` § Coordinator duties"), "the dispatch rule's owner is not named");
});

test("forced and generated copies and settled earlier findings reach the coordinator", () => {
  assert.match(prose("Lenses"), /each `forced` or `generated` copy and each `fixed` or `moot` earlier finding is a strength that names it/i);
});

test("an unverified removal is marked, not dropped", () => {
  const text = prose("Lenses");
  assert.match(text, /`REMOVE` and `CONSOLIDATE` goes through the engine's verification/);
  assert.match(text, /an unverified one is marked, never dropped/);
  assert.doesNotMatch(text, /passed refutation/);
});

test("earlier audits name the store's folder and open only the records they need", () => {
  const store = `${relative(root, maintDir(root)).split(sep).join("/")}/`;
  const text = prose("Earlier audits as leads");
  assert.ok(text.includes(`\`${store}\``), `the section does not name ${store}`);
  assert.match(text, /opens a record only when its `affected-files` include a file under check/);
  assert.doesNotMatch(text, /non-`KEEP` verdict/);
  assert.match(text, /skips a record the user dismissed \(`lifecycle: dismissed`\)/);
  assert.doesNotMatch(text, /exports/);
});

test("a part not picked neither runs nor appears", () => {
  assert.match(prose("The interview"), /A part not picked neither runs nor appears/);
  assert.match(prose("Lenses"), /for the parts picked, the concept inventory and the earlier-audit marks/i);
  assert.match(prose("The document"), /for each part picked, the concept inventory, the earlier-audit table/i);
  assert.match(prose("Slices"), /when slices were picked/i);
});

test("slices are not a lens", () => {
  assert.match(prose("Lenses"), /earned place and the picked parts other than slices become/i);
});

test("picked slices are grouped and checked before the document, and the run starts no cycle", () => {
  const text = prose("Slices");
  assert.match(text, /grouped[^.]*checked against the repo's open issues[^.]*both before the document is written/i);
  assert.match(text, /Only the draft offer follows the document/);
  assert.match(text, /stops as that playbook does and never starts a cycle/i);
});

test("a failed point does not decide the verdict alone", () => {
  assert.match(prose("Earned place"), /A failed point does not by itself mean `REMOVE`: the verdict is chosen on the whole case/);
});

test("research feeds the criteria question", () => {
  const text = prose("Research before the interview");
  assert.match(text, /criteria question/i);
  assert.doesNotMatch(text, /slot-1/);
});

test("point 5 is tested by naming the test, and the deletion test informs point 4", () => {
  const text = prose("Earned place");
  assert.match(text, /Test point 5 by naming the test that would fail without the thing/);
  assert.match(text, /never edit the tree to try it/i);
  assert.match(text, /deletion test informs point 4/i);
});

test("the two criteria sets are named, and each gives its own verdict", () => {
  const text = prose("Criteria");
  assert.match(text, /every judged node[^.]*gets a verdict from each/i);
  assert.match(text, /\*\*Earned place\*\* \(should it stay\)[^.]*five points[^.]*\. It always runs/);
  assert.match(text, /\*\*Quality\*\* \(how well it works\): the criteria the user confirms in the interview's criteria question/);
  for (const source of ["`references/quality-criteria.md`", "`references/abstraction-and-strengths.md`", "`## Research before the interview`"]) {
    assert.ok(text.includes(source), `the quality set does not name ${source}`);
  }
});

test("the verdict tree follows the repo's own containment, with no fixed levels", () => {
  const text = prose("The verdict tree");
  assert.match(text, /whole repository is the root/i);
  assert.match(text, /children are the parts the repo itself divides it into/);
  assert.match(text, /inside a file its functions, settings, rules, checks and instructions/);
  assert.match(text, /no fixed number or names/i);
  assert.match(text, /branches may differ in depth/i);
  assert.match(text, /Each verdict carries a one-line reason/);
  assert.doesNotMatch(assessment(), /\bper[- ](level|subsystem|component)/i);
});

test("the smallest node is the smallest part that can be kept or removed on its own", () => {
  const text = prose("The verdict tree");
  assert.match(text, /smallest node is the smallest part that can be kept or removed on its own/i);
  assert.match(text, /a fragment that cannot is judged with the node holding it/);
});

test("an unverified finding keeps a node from sound and marks its verdict", () => {
  const text = prose("The verdict tree");
  assert.match(text, /only a finding a reader actually refuted is left out of the tree/i);
  assert.match(text, /`verified: false` for a failed verifier too, so read `verification`/);
  assert.match(text, /worst severity, or whose earned-place word, rests on an unverified finding is marked, as in `high \(unverified\)`/);
  assert.match(text, /`sound` only when the node was checked and has no such finding, verified or not/);
});

test("a node is checked on quality only when every quality lens named it", () => {
  const text = prose("The verdict tree");
  assert.match(text, /checked only when every quality lens named it, or closed it under a node it named/);
  assert.match(text, /names the criteria not checked \(all of a failed lens's\)/);
  assert.match(text, /`not checked` when no quality lens named it/);
});

test("unopened parts rule out plain sound, and closed branches are not unreached", () => {
  const text = prose("The verdict tree");
  assert.match(text, /with an unreached part below it, `sound where opened`/);
  assert.match(text, /closed because no child could differ takes its node's verdict and is not unreached/);
});

test("no further reader is dispatched until the user answers for that round", () => {
  const text = prose("The verdict tree");
  assert.match(text, /child is opened on a sign seen in its parent that it could differ on either scale, riskiest first/i);
  assert.match(text, /cannot open a branch itself names it in an item whose claim says so/);
  assert.match(text, /After each pass that leaves branches unopened[^.]*before any further reader is dispatched[^.]*one AskUserQuestion[^.]*`ask-user-question-limits`/);
  assert.match(text, /unopened branches riskiest first[^.]*readers opening them takes[^.]*a further round costs more/);
  assert.match(text, /open all, the riskiest few, or none \(Other names branches\)/);
  assert.match(text, /Nothing is dispatched without an answer/);
  assert.match(text, /further reader of the same lens, on the same engine/);
  assert.match(text, /exceed the engine's lens count, an exception this file owns/);
  assert.match(text, /branch not chosen is `not checked` and listed under "Not checked"/);
  assert.doesNotMatch(text, /audit depth/i);
  assert.doesNotMatch(prose("Lenses"), /unopened|could not open/);
});

test("a merge across parts gives each part the verdict", () => {
  const text = prose("The verdict tree");
  assert.match(text, /`CONSOLIDATE` or harmful-copy finding names every part it covers/);
  assert.match(text, /each gets `CONSOLIDATE` naming the others, and the node containing them is judged on its own/);
});

test("a node has one earned-place word, and a disagreement shows both", () => {
  const text = prose("The verdict tree");
  assert.match(text, /five verdict words, the Abstraction criterion's included, always belong here, one per node/);
  assert.match(text, /print both, marked `disputed`/);
});

test("the quality verdict is the worst finding at or below the node", () => {
  const text = prose("The verdict tree");
  assert.match(text, /Quality verdict:\*\* the highest severity[^;]*findings against the confirmed quality criteria at or below the node/);
  assert.ok(text.includes("`references/findings.md` § Severity"), "the severity words' owner is not named");
  assert.doesNotMatch(text, /critical|medium/);
  assert.match(text, /spanning several parts sits at the lowest node containing all of them/);
  assert.match(text, /Earned-place verdict:\*\* judged for the node itself, never computed from its children/);
  assert.match(text, /A node with no word is `not checked`/);
});

test("every lens names its nodes and descends itself, so the coordinator can assemble the tree", () => {
  const text = prose("Lenses");
  assert.match(text, /Every lens charter, quality lenses too/);
  assert.match(text, /upper levels from the confirmed audit plan/);
  assert.match(text, /states the node and descent rules of `## The verdict tree`/);
  assert.match(text, /descend itself/);
  assert.match(text, /open each claim with its node, after any `LEAD:` or `CHECKED:` marker: its path, plus `#` and the symbol or rule for a node inside a file/);
  assert.match(text, /at least one finding or strength for every node it judged/);
  assert.match(text, /Each verdict claim, strengths included, states its verdict word/);
});

test("a lead arrives marked, and stays out of the ranking and the node verdicts", () => {
  const text = prose("Leads, not findings");
  assert.match(text, /Every lens charter asks for one as a finding whose claim starts `LEAD:`/);
  assert.match(text, /moves those to Leads and leaves them out of the ranking and the node verdicts/);
});

test("a clean node feeds the tree without filling Strengths", () => {
  const text = prose("Lenses");
  assert.match(text, /`strengths` entry whose claim starts `CHECKED:` and names the criteria that held; it feeds only the tree and is not listed under Strengths/);
});

test("only a KEEP that survived a suspicion is listed under Strengths", () => {
  const text = prose("Lenses");
  assert.match(text, /defended `KEEP` is one that survived a concrete removal or simplification suspicion/);
  assert.match(text, /`KEEP` with nothing under challenge is a `CHECKED:` entry stating `KEEP`/);
});

test("the plan question shows the tree, and the document prints it with both verdicts", () => {
  assert.match(prose("The interview"), /audit plan[^.]*upper levels of the verdict tree as discovery drafts them, riskiest first/i);
  const doc = prose("The document");
  assert.match(doc, /indented tree[^.]*both verdicts/i);
  assert.match(doc, /chain of nodes with one child and the same verdicts prints as one line/i);
});
