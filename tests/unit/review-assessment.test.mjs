import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { closure } from "../../scripts/context-closure.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => (existsSync(join(root, rel)) ? readFileSync(join(root, rel), "utf8") : "");
const ASSESSMENT = "references/assessment.md";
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

const HEADINGS = [
  "Promises",
  "Research before the interview",
  "Earlier audits as leads",
  "Usage evidence",
  "The interview",
  "Earned place",
  "Concept inventory",
  "Leads, not findings",
  "Verdict per level",
  "Lenses",
  "The document",
  "Slices",
];

test("references/assessment.md carries its twelve sections in order", () => {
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
  for (const entry of ["playbooks/reviewing-the-branch.md", "playbooks/planning-waves.md"]) {
    const { files } = closure(entry, { follow: "all", root });
    assert.ok(files.length > 1, `${entry}: closure walked nothing, so this check would pass vacuously`);
    for (const leak of [ASSESSMENT, "commands/review.md"]) {
      assert.ok(!files.includes(leak), `${entry} reaches ${leak}, so the stage now loads the assessment`);
    }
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

test("usage never decides alone, levels are three, and slices name a matching issue", () => {
  assert.match(section("Usage evidence"), /never decides a verdict on its own/i);
  const levels = section("Verdict per level");
  for (const level of [/whole repository/i, /subsystem/i, /component/i]) assert.match(levels, level);
  const slices = section("Slices");
  assert.match(slices, /\*\*Then stop\.\*\*/);
  assert.match(slices, /names that issue/i);
  assert.match(slices, /write-issue/);
});

test("the interview fits one call and keeps the core parts always on", () => {
  const text = section("The interview");
  assert.match(text, /four questions/i);
  assert.match(text, /earned-place test and the per-level verdicts always run/i);
});
