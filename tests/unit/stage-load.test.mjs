// What a stage outside execution loads (#697): each step reads the section it uses, and text only one path
// needs stays off the others. execution-load.test.mjs holds the same for execution.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SECTION_READ } from "../../scripts/citation-grammar.mjs";
import { sectionText } from "../../scripts/md-sections.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (file) => readFileSync(`${ROOT}${file}`, "utf8");
const flat = (text) => (text ?? "").replace(/\s+/g, " ");
const sectionReads = (text) => [...text.matchAll(SECTION_READ)].map(([, file, slug]) => `${file} ${slug}`);
const wholeRead = (file) => "${CLAUDE_PLUGIN_ROOT}/" + file;
const surface = () => ["commands", "playbooks", "references"].flatMap((dir) =>
  readdirSync(`${ROOT}${dir}`).filter((name) => name.endsWith(".md")).map((name) => `${dir}/${name}`));

const HANDOFF = "references/handoff.md";
const AWAIT = "await-the-context-action-never-run-past-a-recommended-compact-or-clear";

test("nobody reads the handoff reference whole", () => {
  for (const file of surface()) assert.ok(!read(file).includes(wholeRead(HANDOFF)), file);
});

test("a stage that ends through the boundary call reads the two sections that bind it", () => {
  for (const file of ["commands/continue.md", "commands/cycle.md", "playbooks/scoping-the-request.md", "playbooks/planning-waves.md",
    "playbooks/executing-waves.md", "playbooks/reviewing-the-branch.md", "playbooks/verifying-on-device.md", "playbooks/finishing-the-cycle.md",
    "playbooks/receiving-review.md", "playbooks/writing-the-findings-document.md"]) {
    const reads = sectionReads(read(file));
    for (const slug of ["at-a-boundary", AWAIT]) assert.ok(reads.includes(`${HANDOFF} ${slug}`), `${file} does not read ${slug}`);
  }
});

test("what tells a session what to do at a boundary sits in the sections every stage reads", () => {
  const loaded = flat(sectionText(read(HANDOFF), "at-a-boundary")) + flat(sectionText(read(HANDOFF), AWAIT));
  for (const rule of [/One block per completed stage/, /PushNotification/, /Recommend the context action/, /`--stage` flag inside a stage/,
    /never opts a cycle in, never answers a gate, and never starts a driver/, /Never name the clear while work is in flight/,
    /unconditional for the agent and overridable only by the user/]) assert.match(loaded, rule);
});

test("a session that writes the block itself reads its shape", () => {
  for (const file of ["playbooks/taking-the-fast-path.md", "playbooks/verifying-on-device.md", "references/drive.md"])
    assert.ok(sectionReads(read(file)).includes(`${HANDOFF} writing-the-block-yourself`), file);
  assert.ok(sectionText(read(HANDOFF), "writing-the-block-yourself")?.includes("- Context action: "));
});

test("a session that writes the block itself prints what fills it in that same command", () => {
  for (const [file, section, slugs] of [["references/drive.md", "when-the-run-ends", ["at-a-boundary", "the-context-action"]],
    ["playbooks/verifying-on-device.md", "handoff", ["at-a-boundary"]]]) {
    const commands = (sectionText(read(file), section).match(/`[^`\n]+`/g) ?? []).map(sectionReads)
      .filter((reads) => reads.includes(`${HANDOFF} writing-the-block-yourself`));
    assert.equal(commands.length, 1, file);
    for (const slug of slugs) assert.ok(commands[0].includes(`${HANDOFF} ${slug}`), `${file} does not read ${slug}`);
  }
  assert.ok(sectionText(read(HANDOFF), "the-context-action")?.includes("| Boundary | Action |"));
});

const RESUME = "references/resume.md";

test("the execution half of a resume is read at execution alone", () => {
  const command = read("commands/continue.md");
  const stub = sectionText(command, "execution-resume");
  assert.ok(sectionReads(stub).includes(`${RESUME} execution-resume`));
  assert.ok(!command.includes("wave-setup.mjs"), "every resume still loads the execution steps");
  assert.ok(sectionText(read(RESUME), "execution-resume").includes("src/execute/wave-setup.mjs"));
});

test("a new cycle loads the state file's shape without the optional rows or the not-ready question", () => {
  const shape = sectionText(read(RESUME), "the-state-file");
  for (const kept of ["- format: ", "Eight optional rows", "**The ownership check"]) assert.ok(shape.includes(kept), kept);
  for (const gone of ["- `- knobs-declined:", "- `- stopped:", "**Resume anyway** · **Stop**", "**The recovery gate.**"]) assert.ok(!shape.includes(gone), gone);
  assert.ok(shape.includes("§ The optional rows") && shape.includes("§ The not-ready question"), "the kept section does not say where the rest is");
  assert.ok(!sectionReads(read("commands/cycle.md")).some((r) => /the-optional-rows|the-not-ready-question/.test(r)));
});

test("a resume reads the optional rows and the not-ready question at the gate that needs them", () => {
  const reads = sectionReads(sectionText(read("commands/continue.md"), "re-derive-position-from-files"));
  for (const slug of ["the-optional-rows", "the-not-ready-question"]) assert.ok(reads.includes(`${RESUME} ${slug}`), slug);
});

test("a resume reads the rule that skips the knob question before it asks it", () => {
  const steps = sectionText(read("commands/continue.md"), "re-derive-position-from-files");
  const knobs = steps.split(/^(?=2b\. |3\. )/m).find((step) => step.startsWith("2b. ")) ?? "";
  assert.equal(sectionReads(knobs).filter((r) => r === `${RESUME} the-optional-rows`).length, 1);
  const rule = knobs.indexOf(`${RESUME} the-optional-rows`), choices = knobs.search(/\*\*apply\b/);
  assert.ok(rule !== -1 && choices !== -1 && rule < choices, "the question is asked before the rule that skips it is read");
});

test("nobody reads the stage log's owner whole", () => {
  for (const file of surface()) assert.ok(!read(file).includes(wholeRead("references/stage-log.md")), file);
});

test("a stage reads how to read a knob, not how a command resolves one", () => {
  const STAGE = "references/config.md reading-a-knob-in-a-stage";
  for (const name of ["reviewing-the-branch", "finishing-the-cycle", "reviewing-code", "verifying-on-device"]) {
    const reads = sectionReads(read(`playbooks/${name}.md`));
    assert.ok(reads.includes(STAGE) && !reads.includes("references/config.md knob-channel"), name);
  }
  for (const name of ["cycle", "continue", "learn", "onboard", "maintain", "reconcile"]) assert.ok(sectionReads(read(`commands/${name}.md`)).includes(STAGE), `no path of ${name} reads the stage rule`);
  assert.match(flat(sectionText(read("references/config.md"), "reading-a-knob-in-a-stage")), /never falls back to defaults/);
});

test("only the two commands that run the drift notice load it", () => {
  const readers = surface().filter((file) => sectionReads(read(file)).includes("references/config.md the-drift-notice"));
  assert.deepEqual(readers, ["commands/continue.md", "commands/cycle.md"]);
});

const ENGINE = "playbooks/reviewing-code.md";

test("the branch review does not load what only an audit run uses", () => {
  const engine = read(ENGINE);
  assert.ok(!engine.includes("What separates an audit from a code review") && !engine.includes("review-conventions.mjs"), "the interview or another branch's rules are back in the engine");
  const start = engine.indexOf("## 1. Discovery");
  assert.match(flat(engine.slice(start, engine.indexOf("## 2. "))), /The branch-review stage runs none and does not read it\./);
  for (const slug of ["the-criteria-interview", "a-branch-that-is-not-the-users-own"]) {
    assert.ok(sectionReads(engine).includes(`references/audit-run.md ${slug}`), slug);
    assert.ok(sectionText(read("references/audit-run.md"), slug), slug);
  }
  assert.ok(!surface().some((file) => file !== ENGINE && read(file).includes("references/audit-run.md ")), "a second reader of the audit text");
});

test("the engine reads the strengths rule, a branch's file set and the finding rules by section", () => {
  const reads = sectionReads(read(ENGINE));
  for (const want of ["references/branch.md deriving-a-branchs-file-set", "references/abstraction-and-strengths.md strengths-not-only-defects",
    "references/findings.md severity", "references/findings.md the-finding-contract", "references/findings.md evidence-discipline", "references/findings.md ordering"]) assert.ok(reads.includes(want), want);
  for (const file of ["references/branch.md", "references/abstraction-and-strengths.md"]) assert.ok(!read(ENGINE).includes(wholeRead(file)), file);
});

test("the branch review reads the commit rule where it commits a fix", () => {
  const loop = sectionText(read("playbooks/reviewing-the-branch.md"), "findings-loop-bounded-by-the-round-cap");
  const three = loop.split(/^(?=3\. )/m)[1] ?? "";
  assert.ok(sectionReads(three).includes("references/branch.md committing"));
});
