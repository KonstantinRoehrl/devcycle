// The `drive:` row's written form and the driver's stages, as references/drive.md and
// commands/continue.md hand them to a session, held to scripts/drive-row-core.mjs, which reads the row.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stagesOf } from "../../scripts/drive-row-core.mjs";
import { sectionText } from "../../scripts/md-sections.mjs";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const drive = (slug) => (sectionText(read("references/drive.md"), slug) ?? "").replace(/\s+/g, " ");

test("every auto row a session writes from now on reaches finish, whatever opted it in", () => {
  const form = /^- `- drive: (auto model=.*?)`/m.exec(sectionText(read("references/drive.md"), "the-drive-row"))?.[1];
  assert.ok(form, "references/drive.md no longer shows the auto row");
  assert.deepEqual(stagesOf(form), ["execution", "branch-review", "finish"]);
  assert.match(drive("the-drive-row"), /without `through=`[^.]*execution (?:only|alone)/, "an older row's reach is no longer stated");
});

test("continue sends execution alone through wave setup, and settles an old driver's end before a later stage", () => {
  const command = read("commands/continue.md").replace(/\s+/g, " ");
  assert.match(command, /A chosen file at `stage: execution` resumes through § Execution resume/);
  assert.doesNotMatch(command, /through=finish|walk-stage/);
  assert.match(command, /past `execution`[^.]*`node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/drive-execution\.mjs" --mark-handled --state <the chosen state file>`/);
  assert.match(command, /a driver is still running this cycle/);
});

test("a stopped review offers its own answers, and a granted round is recorded where both readers look", () => {
  const rows = (sectionText(read("references/drive.md"), "answering-a-stopped-run") ?? "").split("\n");
  const cap = rows.find((line) => line.startsWith("|") && line.includes("`review cap reached:`"));
  assert.ok(cap, "no row answers a stop whose detail starts `review cap reached:`");
  assert.match(cap, /task=branch event=user-decision outcome=review-cap extended to <n>/);
  assert.match(cap, /task=drive event=user-decision/);
});

test("the end of a run has a line for each stage it can end at", () => {
  const end = drive("when-the-run-ends");
  for (const next of ["`branch-review`", "`on-device`", "`finished`", "`resume-stage`"]) assert.ok(end.includes(`- ${next}`), `no line for next: ${next}`);
});

test("#813: a finished run's one line says where the review's record is and that leftovers stayed", () => {
  const finished = drive("when-the-run-ends").split(" - ").find((bullet) => bullet.startsWith("`finished`"));
  assert.match(finished, /one line with the PR link/);
  assert.match(finished, /`reports\/branch-review\.md` \(`playbooks\/finishing-the-cycle\.md` § Archive this cycle's audit trail\)/, "nobody is told where the review report went");
  assert.match(finished, /carry-overs and any lens added without asking/);
  assert.match(finished, /leftover files stayed/, "nobody is told the unasked leftovers are still there");
});

test("#813: a cap used up by a round with no verdict reaches the stop that offers another round", () => {
  const review = read("playbooks/reviewing-the-branch.md");
  const flat = (slug) => (sectionText(review, slug) ?? "").replace(/\s+/g, " ");
  const cap = flat("in-a-driven-session").split(" - ").find((bullet) => bullet.includes("`review cap reached:`"));
  assert.match(cap, /the last round died with no verdict[^.]*\blens\b[^.]*\brefutation\b/, "a dead last round stops without the grant");
  assert.match(cap, /in place of any stop below that leaves no round/, "another stop's own detail may hide the grant");
  assert.match(flat("findings-loop-bounded-by-the-round-cap"), /died with no verdict, which needs that decision even with no blocking finding open/, "a walked session asks nothing");
  const rows = (sectionText(review, "findings-loop-bounded-by-the-round-cap") ?? "").split("\n").filter((line) => line.trim().startsWith("| Cap reached"));
  assert.match(rows.find((row) => row.includes("`exhausted-unresolved`")) ?? "", /last round died/, "a dead last round has no verdict to end on");
  assert.match(rows.find((row) => row.includes("`resolved`")) ?? "", /last round finished, only medium/, "a dead last round may pass as resolved");
});

test("#813: a resumed session can tell which finding each logged branch fix covers", () => {
  const review = read("playbooks/reviewing-the-branch.md");
  const loop = sectionText(review, "findings-loop-bounded-by-the-round-cap") ?? "";
  const [, one, two, three] = loop.split(/^(?=[123]\. )/m).map((step) => step.replace(/\s+/g, " "));
  assert.match(two, /`<n>` the finding's place, from 1, in `findings` of that round's `_refutation\.json`/, "`<n>` is not defined for a branch fix");
  assert.match(two, /directory `refutation-<round>`'s `ref` names/, "the round's findings file cannot be found from the log");
  assert.match(two, /0 for a red gate no fix caused/, "a fix with no finding in the file has no number");
  assert.ok(one.includes('node "${CLAUDE_PLUGIN_ROOT}/scripts/stage-log.mjs" read --state .devcycle/state.md --stage branch-review'), "a cut-off round is finished without reading the log");
  assert.ok(one.includes("--key refutation-<round> "), "the refutation key names the round with `<n>`");
  assert.ok(three.includes("`${CLAUDE_PLUGIN_ROOT}/references/stage-log.md`"), "the step that logs a fix never opens the log's owner");
  assert.ok(!three.includes("<n>` being the round") && !three.includes("--round <n>"), "`<n>` also means the round in the step that logs fixes");
  const row = read("references/stage-log.md").split("\n").find((line) => line.startsWith("| branch-review |"));
  assert.match(row, /`<n>` as in its task id, `playbooks\/reviewing-the-branch\.md` § Findings loop/, "the key row leaves `<n>` undefined");
});
