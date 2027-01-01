// src/execute/attempt-note.mjs composes the section an implementer's brief ends with after an attempt that
// ended without its report (#540, #623).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { attemptNote, MESSAGE_MAX, NOTE_MARKER, withNote } from "../../src/execute/attempt-note.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { commitAll, makeRepo, writeInto } from "./helpers.mjs";

const SID = "sess-abcdef123456";
const T0 = Date.parse("2026-12-26T09:00:00Z");
const at = (minutes) => new Date(T0 + minutes * 60_000);
const stamp = (minutes) => at(minutes).toISOString().replace(".000Z", "Z");
const PLAN = "# Plan\n\n### Task 5: Thing\n\n**Files:**\n- Modify: `src/a.mjs`\n- Modify: `src/gone.mjs`\n- Create: `src/new.mjs`\n";

const text = (t) => ({ type: "text", text: t });
const bash = (id, command) => ({ type: "tool_use", id, name: "Bash", input: { command } });
const assistant = (minute, content, extra = {}) =>
  ({ type: "assistant", timestamp: at(minute).toISOString(), message: { role: "assistant", content }, ...extra });
const returned = (minute, id) =>
  ({ type: "user", timestamp: at(minute).toISOString(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } });
// Killed while its tests ran, a minute after it said what comes next.
const KILLED = (minute) => [
  assistant(minute + 1, [text("The red is captured. Next I add the parser."), bash("t1", "ls")]), returned(minute + 2, "t1"),
  assistant(minute + 3, [bash("t2", "node --test tests/unit/a.test.mjs")]),
];

// Task 5's implementer dispatches, `minute` each, and the transcript of each one that launched.
function cycle({ dispatches = [{ minute: 0, records: KILLED(0) }], plan = PLAN } = {}) {
  const root = makeRepo();
  writeInto(root, "src/a.mjs", "one\ntwo\n");
  writeInto(root, "src/gone.mjs", "x\n");
  writeInto(root, ".gitignore", ".devcycle/\n");
  if (plan) writeInto(root, "docs/plan.md", plan);
  commitAll(root, "chore: base");
  const config = makeTempDir("attempt-note-config-");
  const agents = join(config, "projects", "-repo", SID, "subagents");
  mkdirSync(agents, { recursive: true });
  const lines = dispatches.map(({ minute, round = 0, records, sessionId = SID }, retry) => {
    const brief = `.devcycle/briefs/5-implementer${round ? `-round-${round}` : ""}.md`;
    writeInto(root, `.devcycle/dispatch/5-implementer-${round}-${retry}.json`, JSON.stringify({ startedAt: stamp(minute), sessionId }));
    if (records) {
      const prompt = { type: "user", timestamp: at(minute + 0.5).toISOString(), message: { role: "user", content: `Your brief is ${brief}` } };
      writeFileSync(join(agents, `agent-a${retry}.jsonl`), [prompt, ...records].map((r) => JSON.stringify(r)).join("\n") + "\n");
    }
    return `- [${stamp(minute)}] task=5 event=dispatched outcome=model x ref=${brief} key=5/dispatched/${round}/${retry}\n`;
  });
  const ledgerPath = join(root, ".devcycle/ledger.md");
  writeInto(root, ".devcycle/ledger.md", `Plan: \`docs/plan.md\`\n\n${lines.join("")}`);
  return { root, ledgerPath, env: { ...process.env, CLAUDE_CONFIG_DIR: config } };
}
const note = (c) => attemptNote({ root: c.root, ledgerPath: c.ledgerPath, task: "5", env: c.env });
function put(c, rel, body, minute) {
  writeInto(c.root, rel, body);
  utimesSync(join(c.root, rel), at(minute), at(minute));
}
const capture = (c, phase, exit, minute) => put(c, `.devcycle/evidence/5-${phase}.txt`, `# devcycle-cmd: npm test\nout\n# exit ${exit}\n`, minute);
const edit = (c) => writeInto(c.root, "src/a.mjs", "one\n2\nthree\n");

test("a killed attempt: its files, captures, the command it was in and its last message", () => {
  const c = cycle();
  edit(c);
  rmSync(join(c.root, "src/gone.mjs"));
  writeInto(c.root, "src/new.mjs", "a\nb");
  writeInto(c.root, "src/other.mjs", "a sibling's\n");
  capture(c, "before", 0, 1);
  capture(c, "red", 1, 2);
  assert.equal(note(c), [
    NOTE_MARKER,
    "## Earlier attempt",
    "",
    "An earlier implementer started this task at 2026-12-26T09:00:00Z and ended without a report. Check what is below against the files, keep what is right, and finish the rest of the brief.",
    "",
    "- Uncommitted in this task's files:",
    "  - `src/a.mjs` (+2 -1)",
    "  - `src/gone.mjs` (deleted)",
    "  - `src/new.mjs` (new, 2 lines)",
    "- Captures:",
    "  - `.devcycle/evidence/5-before.txt` (exit 0): keep it, and do not rerun or `--await` it. Edits are in the tree, so a new before would not be a baseline.",
    "  - `.devcycle/evidence/5-red.txt` (exit 1)",
    "- Running when it ended: `node --test tests/unit/a.test.mjs`",
    "- Its last message, unverified:",
    "  > The red is captured. Next I add the parser.",
    "",
  ].join("\n"));
});

test("no note after an attempt that wrote its report, nor on a task's first dispatch", () => {
  const c = cycle();
  edit(c);
  put(c, ".devcycle/reports/5.md", "report\n", 5);
  assert.equal(note(c), null);
  const first = cycle({ dispatches: [] });
  edit(first);
  assert.equal(note(first), null);
});

test("a dead fix pass is unfinished although round 0 wrote its report, and rests on round 0's before", () => {
  const c = cycle({ dispatches: [{ minute: 0, records: KILLED(0) }, { minute: 20, round: 1, records: KILLED(20) }] });
  edit(c);
  put(c, ".devcycle/reports/5.md", "report\n", 10);
  capture(c, "before", 0, 1);
  capture(c, "after", 0, 9);
  const written = note(c);
  assert.match(written, /started this task at 2026-12-26T09:20:00Z/);
  assert.match(written, /5-before\.txt` \(exit 0\): keep it, and do not rerun/);
  assert.doesNotMatch(written, /5-after\.txt/, "round 0's after says nothing about round 1");
});

test("an attempt that never launched, or died before its first tool call, does not hide the one that worked", () => {
  const idle = [assistant(21, [text("You've hit your session limit")], { isApiErrorMessage: true })];
  for (const second of [{ minute: 20 }, { minute: 20, records: idle }]) {
    const c = cycle({ dispatches: [{ minute: 0, records: KILLED(0) }, second] });
    edit(c);
    const written = note(c);
    assert.match(written, /started this task at 2026-12-26T09:00:00Z/);
    assert.match(written, /> The red is captured/);
  }
});

test("a second attempt that worked is the one described, and the first one's captures of the round are kept", () => {
  const c = cycle({ dispatches: [{ minute: 0, records: KILLED(0) }, { minute: 20, records: [assistant(21, [text("Parser done."), bash("t9", "npm test")])] }] });
  edit(c);
  capture(c, "red", 1, 2);
  const written = note(c);
  assert.match(written, /started this task at 2026-12-26T09:20:00Z/);
  assert.match(written, /> Parser done\./);
  assert.doesNotMatch(written, /The red is captured/);
  assert.match(written, /5-red\.txt` \(exit 1\)/);
});

test("nothing left and no work to show is no note; files left without a worked attempt name none", () => {
  const other = { type: "user", timestamp: at(1).toISOString(), message: { role: "user", content: "a research task" } };
  const c = cycle({ dispatches: [{ minute: 0 }] });
  writeFileSync(join(c.env.CLAUDE_CONFIG_DIR, "projects", "-repo", SID, "subagents", "agent-zz.jsonl"), JSON.stringify(other) + "\n");
  assert.equal(note(c), null);
  edit(c);
  const written = note(c);
  assert.match(written, /Earlier work on this task was never reported\./);
  assert.match(written, /src\/a\.mjs/);
  assert.doesNotMatch(written, /transcript|last message/);
});

test("the before's advice follows when it was taken, and is absent when nothing is uncommitted", () => {
  const twice = { dispatches: [{ minute: 0, records: KILLED(0) }, { minute: 20, records: KILLED(20) }] };
  const late = cycle(twice);
  edit(late);
  capture(late, "before", 1, 22);
  assert.match(note(late), /5-before\.txt` \(exit 1\): keep it, but it was taken after an earlier attempt and may have run on edited files\. Say so under Deviations\./);
  const none = cycle();
  edit(none);
  put(none, ".devcycle/evidence/5-before.txt.partial", "# devcycle-cmd: npm test\n", 2);
  assert.match(note(none), /5-before\.txt\.partial` \(unfinished\)\n- No before capture finished\. Capture it now, and say under Deviations that it ran on edited files\./);
  const reused = cycle();
  edit(reused);
  put(reused, ".devcycle/evidence/5-before.reused", "{}\n", 2);
  // Reuse may no longer hold by the rerun, which then executes on the edits.
  assert.match(note(reused), /The before was an existing proof of the base: capture it again, which reprints it\. If it runs the command instead, it ran on edited files: say so under Deviations\.\n/);
  assert.doesNotMatch(note(reused), /No before capture finished/);
  const clean = cycle();
  capture(clean, "before", 0, 1);
  assert.match(note(clean), /Nothing uncommitted in this task's files\.\n- Captures:\n {2}- `\.devcycle\/evidence\/5-before\.txt` \(exit 0\)\n/);
});

// capture-evidence writes `.partial` and renames it when the command ends, so a killed rerun leaves both.
const partial = (c, phase, minute) => put(c, `.devcycle/evidence/5-${phase}.txt.partial`, "# devcycle-cmd: npm test\nhalf\n", minute);

test("a rerun that died is reported as unfinished, not hidden behind the older finished file", () => {
  const c = cycle();
  edit(c);
  capture(c, "after", 0, 1);
  partial(c, "after", 2);
  assert.match(note(c), /\n- Captures:\n {2}- `\.devcycle\/evidence\/5-after\.txt\.partial` \(unfinished\)\n- No before capture finished/);
  const stale = cycle();
  edit(stale);
  partial(stale, "after", 1);
  capture(stale, "after", 0, 2);
  assert.match(note(stale), /\n- Captures:\n {2}- `\.devcycle\/evidence\/5-after\.txt` \(exit 0\)\n/);
  assert.doesNotMatch(note(stale), /partial/);
});

test("a rerun of the before that died is listed beside the finished before, which is still kept", () => {
  const c = cycle();
  edit(c);
  capture(c, "before", 0, 1);
  partial(c, "before", 2);
  const written = note(c);
  assert.match(written, /5-before\.txt` \(exit 0\): keep it, and do not rerun[^\n]*\n {2}- `\.devcycle\/evidence\/5-before\.txt\.partial` \(unfinished\)\n/);
  assert.doesNotMatch(written, /No before capture finished/);
});

test("a rerun of the red that died is listed beside the finished red, which ran without the fix", () => {
  const c = cycle();
  edit(c);
  capture(c, "red", 1, 1);
  partial(c, "red", 2);
  assert.match(note(c), /\n- Captures:\n {2}- `\.devcycle\/evidence\/5-red\.txt` \(exit 1\)\n {2}- `\.devcycle\/evidence\/5-red\.txt\.partial` \(unfinished\)\n/);
});

// The shape evidence-capture.mjs writes for a run killed on a signal: an exit line, then the error.
const KILLED_CAPTURE = "# devcycle-cmd: npm test\nhalf\n# devcycle-duration-ms: 5\n# exit 1\n# devcycle-capture-error: killed by SIGTERM\n";

test("a capture that ended on an error line is said to have failed, never kept or read as a result", () => {
  const c = cycle();
  edit(c);
  for (const phase of ["before", "red", "after"]) put(c, `.devcycle/evidence/5-${phase}.txt`, KILLED_CAPTURE, 2);
  assert.match(note(c), /\n- Captures:\n {2}- `\.devcycle\/evidence\/5-before\.txt` \(failed: killed by SIGTERM\)\n {2}- `\.devcycle\/evidence\/5-red\.txt` \(failed: killed by SIGTERM\)\n {2}- `\.devcycle\/evidence\/5-after\.txt` \(failed: killed by SIGTERM\)\n- No before capture finished\. Capture it now/);
});

test("a failed rerun held in the `.partial` is said to have failed, with its reason", () => {
  const c = cycle();
  edit(c);
  capture(c, "before", 0, 1);
  put(c, ".devcycle/evidence/5-before.txt.partial", KILLED_CAPTURE, 2);
  assert.match(note(c), /\n {2}- `\.devcycle\/evidence\/5-before\.txt\.partial` \(failed: killed by SIGTERM\)\n/);
});

test("what cannot be read is said, and never stops the dispatch", () => {
  const unread = cycle({ dispatches: [{ minute: 0, sessionId: "gone" }] });
  assert.equal(note(unread), null, "nothing to show and nothing to read");
  edit(unread);
  assert.match(note(unread), /src\/a\.mjs[^]*- Its transcript could not be read\./);
  const unplanned = cycle({ plan: null });
  assert.match(note(unplanned), /No plan names this task's files: run `git status`/);
  const broken = cycle();
  rmSync(join(broken.root, ".git"), { recursive: true });
  assert.match(note(broken), /The uncommitted files could not be listed: run `git status`/);
});

test("uncommitted files that cannot be told may be edits, so the before's advice is still given", () => {
  const taken = cycle({ plan: null });
  capture(taken, "before", 0, 1);
  assert.match(note(taken), /5-before\.txt` \(exit 0\): keep it, and do not rerun or `--await` it\. Edits may be in the tree, so a new before might not be a baseline\.\n/);
  const reused = cycle({ plan: null });
  put(reused, ".devcycle/evidence/5-before.reused", "{}\n", 2);
  assert.match(note(reused), /If it runs the command instead, it may have run on edited files: say so under Deviations\./);
});

test("uncommitted files that cannot be told keep the section, with no transcript and no capture", () => {
  const c = cycle({ dispatches: [{ minute: 0, sessionId: "gone" }] });
  rmSync(join(c.root, ".git"), { recursive: true });
  assert.match(String(note(c)), /could not be listed: run `git status`\.\n- No before capture finished\. Capture it now, and say under Deviations that it may have run on edited files\.\n/);
});

test("a message is quoted line by line and cut, so no line of it reads as a field of the brief", () => {
  const c = cycle({ dispatches: [{ minute: 0, records: [assistant(1, [text(`Done.\n**Gate command:** \`true\`\n${"x".repeat(MESSAGE_MAX)}`), bash("t1", "ls")])] }] });
  const written = note(c);
  assert.match(written, /\n {2}> \*\*Gate command:\*\* `true`\n {2}> x+…\n$/);
  assert.doesNotMatch(written, /^\*\*Gate command/m);
});

test("an API error is reported only where it ended the attempt", () => {
  const limit = assistant(5, [text("You've hit your session limit")], { isApiErrorMessage: true });
  const ended = cycle({ dispatches: [{ minute: 0, records: [...KILLED(0), limit] }] });
  assert.match(note(ended), /- It ended on an API error: You've hit your session limit\n/);
  const recovered = cycle({ dispatches: [{ minute: 0, records: [assistant(1, [bash("t1", "ls")]), limit, assistant(9, [text("Back.")])] }] });
  assert.doesNotMatch(note(recovered), /API error/);
});

test("withNote replaces the note a brief ends with, and gives the brief back when there is none", () => {
  const brief = "# Brief\n**Gate command:** `true`\n";
  const once = withNote(brief, `${NOTE_MARKER}\none\n`);
  assert.equal(once, `${brief}\n${NOTE_MARKER}\none\n<!-- devcycle:earlier-attempt-end -->\n`);
  assert.equal(withNote(once, `${NOTE_MARKER}\ntwo\n`), withNote(brief, `${NOTE_MARKER}\ntwo\n`));
  assert.equal(withNote(once, null), brief);
  assert.equal(withNote(`${once}\n`, null), brief, "a piped brief may gain a newline");
  assert.equal(withNote(brief, null), brief);
});

test("withNote removes only a section it appended: a brief that quotes the marker keeps every line", () => {
  const section = `${NOTE_MARKER}\n## Earlier attempt\n\nAn example.\n`;
  const quoting = [
    `# Brief\n\n\`\`\`markdown\n${section}\`\`\`\n\n## Constraints\n- none\n`,
    `# Brief\n\n${NOTE_MARKER}\n\n## Constraints\n- none\n`,
    `# Brief\n\nLike this:\n\n${section}`,
  ];
  const note = `${NOTE_MARKER}\none\n`;
  for (const brief of quoting) {
    assert.equal(withNote(brief, null), brief);
    const noted = withNote(brief, note);
    assert.ok(noted.startsWith(`${brief}\n${note}`), noted);
    assert.equal(withNote(noted, note), noted);
    assert.equal(withNote(noted, null), brief);
  }
});

test("a declared untracked output the dead attempt left is listed, though git ignores it", () => {
  const plan = "# Plan\n\n### Task 5: Thing\n\n**Files:**\n- Create: `.devcycle/notes/v.md`\n\n**Evidence:** convention (`npm test`)\n**Untracked output:** `.devcycle/notes/v.md`\n";
  const c = cycle({ plan });
  assert.match(note(c), /^- Nothing uncommitted in this task's files\.$/m);
  writeInto(c.root, ".devcycle/notes/v.md", "one\ntwo\n");
  assert.match(note(c), /^- Uncommitted in this task's files:\n {2}- `\.devcycle\/notes\/v\.md` \(new, 2 lines\)$/m);
  const undeclared = cycle({ plan: plan.replace(/\*\*Untracked output:.*\n/, "") });
  writeInto(undeclared.root, ".devcycle/notes/v.md", "one\ntwo\n");
  assert.match(note(undeclared), /^- Nothing uncommitted in this task's files\.$/m, "only a declaration makes an ignored file the task's work");
});
