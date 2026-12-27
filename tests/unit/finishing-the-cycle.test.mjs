// playbooks/finishing-the-cycle.md: what finish checks before a push, and what a driven finish does
// with each question.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sectionText } from "../../scripts/md-sections.mjs";

const FINISH = readFileSync(new URL("../../playbooks/finishing-the-cycle.md", import.meta.url), "utf8");
const sectionOf = (slug) => (sectionText(FINISH, slug) ?? "").replace(/\s+/g, " ");

test("the privacy screen and the landing check sit in a section before the one that pushes", () => {
  const checks = sectionOf("before-anything-is-pushed");
  for (const command of ["redaction-check.mjs --advisory-identity --own-repo --dir .devcycle", "self-dev-check.mjs"])
    assert.ok(checks.includes(command), `the checks before the push no longer run ${command}`);
  assert.ok(FINISH.indexOf("## Before anything is pushed") < FINISH.indexOf("## Act on the effective policy"), "the push comes before its checks");
  const act = sectionOf("act-on-the-effective-policy");
  assert.match(act, /`push-allowed`: push the branch/);
  assert.doesNotMatch(act, /redaction-check|self-dev-check/, "a check still follows the push");
});

test("a finish that runs again reuses the open PR, whose description carries what the review left", () => {
  const act = sectionOf("act-on-the-effective-policy");
  assert.match(act, /open a PR, or update the description of the PR already open/);
  assert.match(act, /`\.devcycle\/reports\/branch-review\.md`[^.]*`added \(driven\)`/, "the lens nobody was asked about is not in the PR");
});

test("a driven finish stops for a failed check or a refused push, and leaves prior leftovers in place without asking", () => {
  const driven = sectionOf("in-a-driven-session");
  assert.match(driven, /`needs-user` stop/);
  assert.match(driven, /§ Before anything is pushed fails[^:]*allowance for a name[^:]*push or a PR is refused or fails/);
  assert.match(driven, /prior leftovers is not asked: they stay/);
  assert.match(driven, /`task=drive event=user-decision`/, "a recorded answer is not read before the step repeats");
});
