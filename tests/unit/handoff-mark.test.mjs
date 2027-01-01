import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { leadLine, markHandoff, notifyLines, notificationKnob, parseHandoff, withHandoffRow } from "../../scripts/handoff-mark.mjs";
import { recordPath } from "../../src/core/run-store.mjs";
import { slowTier } from "./helpers.mjs";

process.env.DEVCYCLE_RUNS_DIR = makeTempDir("handoff-mark-runs-");

const SCRIPT = join(process.cwd(), "scripts/handoff-mark.mjs");
const DRIVE = "- drive: auto model=claude-haiku-4-5 opted=2026-10-08T10:00:00Z via=answer";
const STATE = ["# devcycle state", "- stage: planning", "- run: abc", DRIVE, "- knobs: profile=standard handoffNotification=both", "- updated: 2026-10-16T09:00:00Z", ""].join("\n");
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

function stateFile(text = STATE) {
  const p = join(makeTempDir("handoff-mark-"), "state.md");
  writeFileSync(p, text, "utf8");
  return p;
}
const run = (args, env = {}, cwd = process.cwd()) => {
  const { DEVCYCLE_DRIVE_TOKEN, ...rest } = process.env;
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: "utf8", env: { ...rest, ...env } });
};

test("parseHandoff: pending and ready rows parse; no row, an empty or an unknown value reads as ready", () => {
  assert.deepEqual(parseHandoff("pending 2026-10-16T10:00:00Z"), { state: "pending", stamp: "2026-10-16T10:00:00Z" });
  assert.deepEqual(parseHandoff("ready 2026-10-16T10:00:00Z"), { state: "ready", stamp: "2026-10-16T10:00:00Z" });
  for (const v of [null, "", "garbage"]) assert.deepEqual(parseHandoff(v), { state: "ready", stamp: null }, String(v));
});

test("withHandoffRow adds the row after the last row when absent and replaces it when present, every other line byte-identical", () => {
  const added = withHandoffRow(STATE, "pending", "2026-10-16T10:00:00Z");
  assert.equal(added, STATE.replace("- updated: 2026-10-16T09:00:00Z\n", "- updated: 2026-10-16T09:00:00Z\n- handoff: pending 2026-10-16T10:00:00Z\n"));
  const replaced = withHandoffRow(added, "ready", "2026-10-16T11:00:00Z");
  assert.equal(replaced, added.replace("- handoff: pending 2026-10-16T10:00:00Z", "- handoff: ready 2026-10-16T11:00:00Z"));
  assert.equal(replaced.split("\n").filter((l) => l.startsWith("- handoff:")).length, 1);
  assert.ok(replaced.includes(DRIVE), "the drive: row is carried byte for byte");
});

test("withHandoffRow keeps a CRLF file's line endings: replaced or added row ends in CRLF, no bare LF, every other line byte-identical", () => {
  const crlf = STATE.replaceAll("\n", "\r\n");
  const added = withHandoffRow(crlf, "pending", "2026-10-16T10:00:00Z");
  assert.equal(added, crlf.replace("- updated: 2026-10-16T09:00:00Z\r\n", "- updated: 2026-10-16T09:00:00Z\r\n- handoff: pending 2026-10-16T10:00:00Z\r\n"));
  const replaced = withHandoffRow(added, "ready", "2026-10-16T11:00:00Z");
  assert.equal(replaced, added.replace("- handoff: pending 2026-10-16T10:00:00Z", "- handoff: ready 2026-10-16T11:00:00Z"));
  for (const text of [added, replaced]) assert.equal(text.replaceAll("\r\n", "").match(/[\r\n]/g), null, "a bare CR or LF is left in the file");
});

test("withHandoffRow on a CRLF file with no trailing newline adds one CRLF-terminated row and no bare LF", () => {
  const crlf = STATE.replaceAll("\n", "\r\n").replace(/\r\n$/, "");
  const added = withHandoffRow(crlf, "ready", "2026-10-16T10:00:00Z");
  assert.equal(added, `${crlf}\r\n- handoff: ready 2026-10-16T10:00:00Z`);
  assert.equal(added.replaceAll("\r\n", "").match(/[\r\n]/g), null, "a bare CR or LF is left in the file");
});

test("withHandoffRow takes the line ending from the row it extends, else from the file's first line terminator, else LF", () => {
  const stamp = "2026-10-16T10:00:00Z";
  const stray = "# s\n- run: r\n- request: a\r\nb\n- stage: execution\n";
  assert.equal(withHandoffRow(stray, "ready", stamp), `${stray}- handoff: ready ${stamp}\n`);
  const lfLast = "# s\r\n- run: r\r\n- stage: execution\n";
  assert.equal(withHandoffRow(lfLast, "ready", stamp), `${lfLast}- handoff: ready ${stamp}\n`);
  const crlfLast = "# s\n- run: r\n- stage: execution\r\n";
  assert.equal(withHandoffRow(crlfLast, "ready", stamp), `${crlfLast}- handoff: ready ${stamp}\r\n`);
  const crlfNoTerminator = "# s\r\n- run: r\r\n- stage: execution";
  assert.equal(withHandoffRow(crlfNoTerminator, "ready", stamp), `${crlfNoTerminator}\r\n- handoff: ready ${stamp}`);
  assert.equal(withHandoffRow("", "ready", stamp), `- handoff: ready ${stamp}\n`);
  assert.equal(withHandoffRow("# s\r\nbody\r\n", "ready", stamp), `# s\r\nbody\r\n- handoff: ready ${stamp}\r\n`);
});

test("cli --pending on a CRLF state file leaves only CRLF line endings", () => {
  const p = stateFile(STATE.replaceAll("\n", "\r\n"));
  assert.equal(run(["--state", p, "--pending"]).status, 0);
  const text = readFileSync(p, "utf8");
  assert.equal(text.replaceAll("\r\n", "").match(/[\r\n]/g), null, "a bare CR or LF is left in the file");
  assert.equal(text.split("\r\n").filter((l) => l.startsWith("- handoff: pending ")).length, 1);
});

test("notifyLines: one line per channel the knob names, only for clear, fresh and stopped", () => {
  const done = "devcycle: planning done — safe to /clear + /devcycle:continue";
  assert.deepEqual(notifyLines({ knob: "both", action: "clear", completed: "planning" }), [`notify: terminal ${done}`, `notify: push ${done}`]);
  assert.deepEqual(notifyLines({ knob: "terminal", action: "fresh", completed: "branch-review" }),
    ["notify: terminal devcycle: branch-review done — safe to start a fresh session and run /devcycle:continue"]);
  assert.deepEqual(notifyLines({ knob: "push", action: "stopped", reason: "stalled" }), ["notify: push devcycle: unattended run stopped — stalled, needs you"]);
  for (const action of ["continue", "started"]) assert.deepEqual(notifyLines({ knob: "both", action, completed: "x" }), [], action);
  assert.deepEqual(notifyLines({ knob: "off", action: "clear", completed: "planning" }), []);
});

test("notificationKnob reads the state file's knobs: line; a line without it, or no line, is off", () => {
  assert.equal(notificationKnob(STATE), "both");
  assert.equal(notificationKnob(STATE.replace(" handoffNotification=both", "")), "off");
  assert.equal(notificationKnob(STATE.replace("handoffNotification=both", "handoffNotification=loud")), "off");
  assert.equal(notificationKnob("# devcycle state\n- stage: planning\n"), "off");
});

test("cli --pending writes the row and prints it, with no notification", () => {
  const p = stateFile();
  const r = run(["--state", p, "--pending"]);
  assert.equal(r.status, 0, r.stderr);
  const [line, ...rest] = r.stdout.trim().split("\n");
  const [, state, stamp, stage] = line.split(" ");
  assert.deepEqual([line.startsWith("handoff: "), state, STAMP.test(stamp), stage, rest], [true, "pending", true, "stage=planning", []]);
  assert.equal(readFileSync(p, "utf8"), withHandoffRow(STATE, "pending", stamp));
});

test("cli --ready prints the lead line after the mark and before the notify lines; started prints neither", () => {
  const p = stateFile();
  const clear = run(["--state", p, "--ready", "--action", "clear", "--completed", "planning"]);
  assert.equal(clear.status, 0, clear.stderr);
  const lines = clear.stdout.trim().split("\n");
  assert.match(lines[0], /^handoff: ready \S+$/);
  assert.equal(lines[1], "lead: Clear needed: type /clear, then /devcycle:continue to carry on with planning. Nothing runs until you do, or say continue anyway.");
  assert.deepEqual(lines.slice(2), ["notify: terminal devcycle: planning done — safe to /clear + /devcycle:continue",
    "notify: push devcycle: planning done — safe to /clear + /devcycle:continue"]);
  const cont = run(["--state", p, "--ready", "--action", "continue"]);
  assert.equal(cont.status, 0, cont.stderr);
  assert.deepEqual(cont.stdout.trim().split("\n").slice(1), ["lead: No clear needed: carry on with planning in this session now."]);
  const started = run(["--state", p, "--ready", "--action", "started"]);
  assert.equal(started.status, 0, started.stderr);
  assert.equal(started.stdout.trim().split("\n").length, 1, "a driver start prints no lead line");
});

test("leadLine: Continue never names a command to type; the halting actions name what to type", () => {
  const cont = leadLine({ action: "continue", stage: "finish" });
  assert.equal(cont, "No clear needed: carry on with finish in this session now.");
  assert.equal(leadLine({ action: "continue", stage: "done" }), "No clear needed: the cycle is done.");
  assert.equal(leadLine({ action: "continue", stage: null }), "No clear needed: the cycle is done.");
  for (const line of [cont, leadLine({ action: "continue", stage: "done" })]) {
    assert.ok(!line.includes("/clear"), line);
    assert.ok(!line.includes("/devcycle:continue"), line);
  }
  const clear = leadLine({ action: "clear", stage: "execution" });
  assert.equal(clear, "Clear needed: type /clear, then /devcycle:continue to carry on with execution. Nothing runs until you do, or say continue anyway.");
  const fresh = leadLine({ action: "fresh", stage: "on-device" });
  assert.equal(fresh, "Fresh session needed: start a new session, then run /devcycle:continue to carry on with on-device. Nothing runs until you do.");
  assert.match(leadLine({ action: "clear", stage: "done" }), /carry on with the cycle\./);
  assert.match(leadLine({ action: "fresh", stage: null }), /carry on with the cycle\./);
  for (const action of ["started", "stopped"]) assert.equal(leadLine({ action, stage: "execution" }), null, action);
  assert.equal(leadLine({ action: "continue", stage: "execution", rule: "stopped" }), null, "a /devcycle:stop mark prints no lead");
});

test("notifyLines: a stop with no detail drops the reason clause instead of printing a dangling comma", () => {
  for (const reason of [undefined, null, ""])
    assert.deepEqual(notifyLines({ knob: "push", action: "stopped", reason }), ["notify: push devcycle: unattended run stopped, needs you"], String(reason));
});

test("cli --ready --action stopped accepts a missing or empty --reason and still names a given one", () => {
  const stopped = "devcycle: unattended run stopped, needs you";
  const withReason = "devcycle: unattended run stopped — stalled, needs you";
  for (const args of [[], ["--reason", ""], ["--reason", "  "], ["--reason"]]) {
    const p = stateFile();
    const r = run(["--state", p, "--ready", "--action", "stopped", ...args]);
    assert.equal(r.status, 0, `${args.join(" ")}: ${r.stderr}`);
    assert.deepEqual(r.stdout.trim().split("\n").slice(1), [`notify: terminal ${stopped}`, `notify: push ${stopped}`], args.join(" "));
    assert.match(readFileSync(p, "utf8"), /^- handoff: ready \S+$/m);
  }
  const r = run(["--state", stateFile(), "--ready", "--action", "stopped", "--reason", "stalled"]);
  assert.deepEqual(r.stdout.trim().split("\n").slice(1), [`notify: terminal ${withReason}`, `notify: push ${withReason}`]);
  const empty = run(["--state", stateFile(), "--ready", "--action", "clear", "--completed", "x", "--reason", ""]);
  assert.equal(empty.status, 1, "an empty --reason is still rejected for the other actions");
});

test("cli in a driven session writes nothing and says so", () => {
  const p = stateFile();
  const r = run(["--state", p, "--ready", "--action", "clear", "--completed", "wave 1 of 2"], { DEVCYCLE_DRIVE_TOKEN: "t" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "handoff: unchanged — a driven session never marks the handoff");
  assert.equal(readFileSync(p, "utf8"), STATE);
});

test("cli usage errors exit 1 naming what is wrong, and leave the file alone", () => {
  const p = stateFile();
  const cases = [
    [["--state", p], "pass exactly one of --pending and --ready"],
    [["--state", p, "--pending", "--ready"], "pass exactly one of --pending and --ready"],
    [["--state", p, "--ready"], "--ready needs --action"],
    [["--state", p, "--ready", "--action", "later"], "--ready needs --action"],
    [["--state", p, "--ready", "--action", "clear"], "--action clear needs --completed"],
    [["--state", p, "--ready", "--action", "stopped", "--reason", "a\nb"], "--reason must be one line"],
    [["--state", p, "--ready", "--action", "clear", "--completed", ""], "--completed requires a label"],
    [["--state", p, "--pending", "--action", "clear"], "--pending takes no --action, --completed or --reason"],
    [["--state", p, "--ready", "--action", "clear", "--completed", "a\nb"], "--completed must be one line"],
    [["--pending"], "--state is required"],
  ];
  for (const [args, message] of cases) {
    const r = run(args);
    assert.equal(r.status, 1, args.join(" "));
    assert.ok(r.stderr.includes(`handoff-mark: ${message}`), `${args.join(" ")}: ${r.stderr}`);
    assert.ok(r.stderr.includes("handoff-mark: usage:"), r.stderr);
  }
  assert.equal(readFileSync(p, "utf8"), STATE);
});

test("the script never writes a drive: row", slowTier(), () => {
  assert.ok(!readFileSync(SCRIPT, "utf8").includes("- drive:"), "handoff-mark.mjs names a drive: row");
});

test("cli --rule is --ready only and one of cost, ceiling, fallback, table", () => {
  const p = stateFile();
  const pending = run(["--state", p, "--pending", "--rule", "cost"]);
  assert.equal(pending.status, 1);
  assert.match(pending.stderr, /--rule/);
  const bogus = run(["--state", p, "--ready", "--action", "clear", "--completed", "planning", "--rule", "stopped"]);
  assert.equal(bogus.status, 1);
  assert.match(bogus.stderr, /cost, ceiling, fallback, table/);
  assert.equal(run(["--state", p, "--ready", "--action", "clear", "--completed", "planning", "--rule", "table"]).status, 0);
});

test("markHandoff records the session end on a ready mark only, and a state without a valid run records nothing", () => {
  const p = stateFile();
  assert.equal(markHandoff({ statePath: p, state: "pending", env: {} }).sessionEnd, undefined);
  const ready = markHandoff({ statePath: p, state: "ready", action: "clear", completed: "planning", env: { CLAUDE_CODE_SESSION_ID: "sess-1" } });
  assert.equal(ready.sessionEnd?.written, false, "the fixture's run id abc is not a run");
  assert.equal(ready.lines.length, 4, "the mark, the lead line and the two notify lines");
});

test("cli --ready through a relative --state records the passed rule and the recommended action; started is the table's reset and stopped a stop", () => {
  const runId = "0123456789abcdef";
  // The child reports its working directory resolved, and the run record is keyed on that path.
  const root = realpathSync(makeTempDir("handoff-mark-root-"));
  mkdirSync(join(root, ".devcycle"));
  writeFileSync(join(root, ".devcycle", "state.md"), STATE.replace("- run: abc", `- run: ${runId}`));
  const projects = makeTempDir("handoff-mark-projects-");
  mkdirSync(join(projects, "slug"));
  const turn = { type: "assistant", message: { id: "a", model: "claude-opus-5", content: [],
    usage: { input_tokens: 10_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 110_000, output_tokens: 50 } } };
  const mark = (sid, args) => {
    writeFileSync(join(projects, "slug", `${sid}.jsonl`), `${JSON.stringify(turn)}\n`);
    const r = run(["--state", ".devcycle/state.md", "--ready", ...args], { CLAUDE_CODE_SESSION_ID: sid, CLAUDE_DOCTOR_PROJECTS: projects }, root);
    assert.equal(r.status, 0, r.stderr);
  };
  mark("sess-clear", ["--action", "clear", "--completed", "planning", "--rule", "table"]);
  mark("sess-fresh", ["--action", "fresh", "--completed", "branch-review", "--rule", "ceiling"]);
  mark("sess-continue", ["--action", "continue", "--rule", "fallback"]);
  mark("sess-started", ["--action", "started"]);
  mark("sess-stopped", ["--action", "stopped"]);
  const ends = readFileSync(recordPath(root, runId), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.kind === "session-end");
  assert.deepEqual(ends.map((r) => [r.rule, r.action]), [["table", "reset"], ["ceiling", "reset"], ["fallback", "continue"], ["table", "reset"], ["stopped", "continue"]]);
});

const bash = (command) => ({ type: "tool_use", id: command, name: "Bash", input: { command } });

// A `/devcycle:continue` session's transcript: its resume record, then `turns` calls, each the tool calls of one reply.
function resumedSession(stage, turns) {
  const runId = "fedcba9876543210";
  const root = realpathSync(makeTempDir("handoff-mark-root-"));
  mkdirSync(join(root, ".devcycle"));
  const statePath = join(root, ".devcycle", "state.md");
  writeFileSync(statePath, STATE.replace("- run: abc", `- run: ${runId}`).replace("- stage: planning", `- stage: ${stage}`));
  const projects = makeTempDir("handoff-mark-projects-");
  mkdirSync(join(projects, "slug"));
  const reply = (content, i) => ({ type: "assistant", message: { id: `m${i}`, model: "claude-opus-5", content,
    usage: { input_tokens: 10_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 90_000, output_tokens: 50 } } });
  const lines = [{ type: "user", message: { content: "<command-name>/devcycle:continue</command-name>" } },
    ...turns({ root, statePath }).map((t, i) => (Array.isArray(t) ? reply(t, i) : t))];
  writeFileSync(join(projects, "slug", "s.jsonl"), lines.map((t) => JSON.stringify(t)).join("\n") + "\n");
  const records = () => readFileSync(recordPath(root, runId), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return {
    ready: (action) => markHandoff({ statePath, state: "ready", action, env: { CLAUDE_CODE_SESSION_ID: "s", CLAUDE_DOCTOR_PROJECTS: projects } }),
    rows: () => records().map((r) => [r.kind, r.stage]),
    ends: () => records().filter((r) => r.kind === "session-end"),
  };
}

test("only a mark that finishes the stage records its turns", () => {
  for (const [action, want] of [["continue", 1], ["clear", 1], ["started", undefined], ["stopped", undefined]]) {
    const session = resumedSession("planning", ({ statePath }) => {
      const [line] = markHandoff({ statePath, state: "pending", env: {} }).lines;
      const mark = bash("node scripts/handoff-mark.mjs --state .devcycle/state.md --pending");
      return [[mark], { type: "user", message: { content: [{ type: "tool_result", tool_use_id: mark.id, content: line }] } }, [bash("ls")]];
    });
    session.ready(action);
    assert.deepEqual(session.ends().map((r) => r.turns), [want], action);
  }
});

// commands/continue.md hands a driven execution to references/drive.md's start path before its § Resume, so the
// session runs no --pending mark and makes no work call.
test("a resume that goes straight to the driver records its ending on started and on stopped, and no start-up", () => {
  for (const action of ["started", "stopped"]) {
    const session = resumedSession("execution", () => [
      [bash("node src/execute/wave-setup.mjs --state .devcycle/state.md")],
      [bash("node src/execute/drive-execution.mjs --state .devcycle/state.md --detach")],
      [bash(`node scripts/handoff-mark.mjs --state .devcycle/state.md --ready --action ${action}`)],
    ]);
    session.ready(action);
    assert.deepEqual(session.rows(), [["session-end", "execution"]], action);
  }
});

test("a resumed session that worked behind its --pending mark before ending on started or stopped records its start-up under the stage the mark printed", () => {
  for (const action of ["started", "stopped"]) {
    const session = resumedSession("planning", ({ root, statePath }) => {
      const [line] = markHandoff({ statePath, state: "pending", env: {} }).lines;
      const mark = bash("node scripts/handoff-mark.mjs --state .devcycle/state.md --pending");
      return [
        [mark],
        { type: "user", message: { content: [{ type: "tool_result", tool_use_id: mark.id, content: [{ type: "text", text: line }] }] } },
        [{ type: "tool_use", id: "e", name: "Edit", input: { file_path: join(root, "x.md") } }],
      ];
    });
    session.ready(action);
    assert.deepEqual(session.rows(), [["session-end", "planning"], ["reset-cost", "planning"]], action);
  }
});
