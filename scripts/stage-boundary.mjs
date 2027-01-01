#!/usr/bin/env node
// One call for a whole stage boundary (references/handoff.md): the stage row, what the stage's reviews
// found, the state rewrite, the depth probe, the handoff marks and the next stage's entry, then the lead
// line and block to emit. The receipt beside the state file, `boundary.json`, is what makes running it
// again safe.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import platform from "../workflows/lib/platform.js";
import { atomicWrite } from "./atomic-write.mjs";
import { parseFlags } from "./cli-flags.mjs";
import { gitOut } from "../src/execute/commit-proof.mjs";
import { depthLine, resolveReset } from "../src/measure/depth-probe.mjs";
import { walksInSession } from "../src/execute/drive-row-core.mjs";
import { recordStageFindings } from "./finding-rows.mjs";
import { gitToplevel } from "../src/core/git-identity.mjs";
import { markHandoff, withStateRow } from "./handoff-mark.mjs";
import { isMain } from "./is-main.mjs";
import { field } from "../src/core/pure/md-field-core.mjs";
import { hashSession } from "../src/core/run-store.mjs";
import { executionRefusal } from "../src/plan/spec-claims.mjs";
import { entryLines, loadStages, planningRefusal, stageEntry } from "./stage-entry.mjs";
import { now } from "./stamp.mjs";
import { appendRunRecordOnce } from "../src/execute/task-ledger.mjs";
import { PLUGIN_ROOT } from "../src/core/plugin-root.mjs";
import { RUN_ID } from "../src/core/pure/run-id.mjs";
import { readJsonOrNull } from "../src/core/json-file.mjs";

const SET_KEYS = ["branch", "scope", "audit", "diagnosis", "spec", "plan", "plan-counts", "checklist"];
const OUTCOMES = ["complete", "blocked", "skipped", "partial"];
const CONTEXT_ACTIONS = { continue: "Continue", clear: "Clear + /devcycle:continue", fresh: "Fresh session" };
// A session that ends inside a stage: the block's first field, and what the ready mark says is done.
const UNITS = {
  "--wave": { first: (k, n, stage) => `Wave completed: ${k} of ${n} (stage: ${stage})`, done: (k, n) => `wave ${k} of ${n}` },
  "--mid-wave": { first: (k, n, stage) => `Session ended mid-wave: ${k} of ${n} tasks done (stage: ${stage})`, done: (k, n) => `${k} of ${n} tasks` },
  "--planning-group": { first: (k, m) => `Session ended mid-planning: group ${k} of ${m}`, done: (k, m) => `planning group ${k} of ${m}` },
};
const FLAGS = {
  "--state": "value", "--completed": "value", "--next": "value", "--outcome": "value", "--wave": "value", "--mid-wave": "value",
  "--planning-group": "value", "--skipped": "value", "--set": "repeat", "--artifact": "repeat", "--after-artifacts": "value",
  "--lessons": "value", "--carry-over": "repeat",
};
const USAGE = "usage: stage-boundary.mjs --state <path> --completed <stage> --next <stage> [--outcome complete|blocked|skipped|partial] " +
  "[--wave <n>/<m> | --mid-wave <k>/<n> | --planning-group <k>/<m>] [--skipped <stage>] [--set <key>=<value>]… " +
  "[--artifact <line>]… [--after-artifacts <line>] [--lessons <text>] [--carry-over <text>]…";

// The `| Boundary | Action |` table of references/handoff.md is the rule's one owner; each cell is read
// without its qualifiers.
export function tableAction(from, to) {
  const table = readFileSync(join(PLUGIN_ROOT, "references/handoff.md"), "utf8").split(/^\| Boundary \| Action \|\r?$/m)[1] ?? "";
  for (const line of table.split(/\r?\n/).slice(2)) {
    if (!line.startsWith("|")) break;
    const [, boundary, action] = line.split("|").map((cell) => cell.trim());
    const name = boundary.replace("(end)", "done").replace(/\s*\([^)]*\)/g, "").replace(", in-cycle", "");
    if (name === `${from} → ${to}`) return /^[A-Za-z ]+/.exec(action)?.[0].trim() ?? null;
  }
  return null;
}

function parseUnit(flags) {
  const given = Object.keys(UNITS).filter((name) => flags[name] !== undefined);
  if (given.length > 1) throw new Error(`pass at most one of ${Object.keys(UNITS).join(", ")}`);
  if (!given.length) return null;
  const [flag] = given;
  const counts = /^(\d+)\/(\d+)$/.exec(flags[flag]);
  if (!counts) throw new Error(`${flag} takes two whole numbers as <done>/<total>, got "${flags[flag]}"`);
  return { flag, counts: counts.slice(1), ...UNITS[flag] };
}

// Everything that can be judged from the arguments alone.
function readCall(argv) {
  const { flags } = parseFlags(argv, FLAGS, { requireValues: "nonEmpty" });
  for (const name of ["--state", "--completed", "--next"])
    if (flags[name] === undefined) throw new Error(`${name} is required`);
  for (const [name, value] of Object.entries(flags))
    if ([value].flat().some((v) => /[\r\n]/.test(v))) throw new Error(`${name} must be one line`);
  const sets = (flags["--set"] ?? []).map((pair) => {
    const [key, ...rest] = pair.split("=");
    const value = rest.join("=");
    if (!SET_KEYS.includes(key) || !value.trim()) throw new Error(`--set takes one of ${SET_KEYS.join(", ")} as <key>=<value>, got "${pair}"`);
    return [key, value];
  });
  const completed = flags["--completed"];
  const next = flags["--next"];
  const unit = parseUnit(flags);
  if (unit && next !== completed) throw new Error(`${unit.flag} ends a session inside a stage, so --next must be ${completed}`);
  const outcome = flags["--outcome"] ?? (unit ? "partial" : "complete");
  if (!OUTCOMES.includes(outcome)) throw new Error(`--outcome takes one of ${OUTCOMES.join(", ")}`);
  const skipped = flags["--skipped"];
  if (skipped !== undefined && !Object.hasOwn(loadStages(), skipped)) throw new Error(`--skipped names no stage: "${skipped}"`);
  return {
    given: flags["--state"], statePath: resolve(flags["--state"]), completed, next, unit, outcome, skipped, sets,
    artifacts: flags["--artifact"] ?? [], afterArtifacts: flags["--after-artifacts"], lessons: flags["--lessons"],
    carryOvers: flags["--carry-over"] ?? [],
  };
}

const rewritten = (text, { next, sets }, stamp) =>
  [["stage", next], ...sets, ["updated", stamp]].reduce((out, [key, value]) => withStateRow(out, key, value), text);

// A stage that stops unfinished where it is, waiting on the user.
const stops = ({ completed, next, unit, outcome }) => !unit && completed === next && (outcome === "blocked" || outcome === "partial");

// The handoff table's row for this call; a session cut off inside a stage has none and always clears.
function boundaryRow(call) {
  const { completed, next, unit } = call;
  if (unit && unit.flag !== "--wave") return null;
  const row = unit ? tableAction("wave", "wave") : tableAction(completed, next) ?? (stops(call) ? "Reset rule" : null);
  if (row === null)
    throw new Error(`references/handoff.md names no boundary ${completed} → ${next}; a stage that stops where it is passes --next ${completed} --outcome blocked`);
  return row;
}

const entersExecution = ({ completed, next }) => completed === "planning" && next === "execution";

// `resumed` is a call whose earlier run stopped part way, so the state may already be at --next.
function checkState(call, text, resumed) {
  const { given, statePath, completed, next } = call;
  if (!RUN_ID.test(field(text, "run") ?? "") || !field(text, "updated"))
    throw new Error(`${given} needs its run: and updated: rows for the stage row`);
  const stage = field(text, "stage");
  // receiving-review.md runs only on a finished cycle and never moves its stage off done.
  const closed = completed === "receiving-review" && next === "done" && stage === "done";
  if (stage !== completed && !closed && !(resumed && stage === next))
    throw new Error(`${given} is at stage: ${stage}, not ${completed}`);
  if (next === "planning" && completed !== "planning") {
    const refusal = planningRefusal(statePath, rewritten(text, call, now()));
    if (refusal) throw new Error(refusal);
  }
  if (entersExecution(call)) {
    // Judged on the text about to be written, so a `--set plan=` in this same call counts.
    const refusal = executionRefusal(rewritten(text, call, now()), dirname(dirname(statePath)));
    if (refusal) throw new Error(refusal);
  }
  if (completed === "execution" && next === "branch-review" && walksInSession(field(text, "drive"))) {
    const refusal = exitCheckRefusal(dirname(dirname(statePath)));
    if (refusal) throw new Error(refusal);
  }
}

// An in-session run has no task reviews, so it leaves execution only behind the exit check of HEAD that
// `fast-path.mjs close` accepted: the report `review` wrote names the commit it proved, and `review` retires
// any earlier status line, so one on disk is close's answer to that report. scripts/fast-path.mjs writes both.
function exitCheckRefusal(root) {
  const read = (rel) => (existsSync(join(root, rel)) ? readFileSync(join(root, rel), "utf8") : "");
  const reportPath = ".devcycle/reports/fast.md";
  const report = read(reportPath);
  const reported = (name) => new RegExp(`^- ${name}: (.*)$`, "m").exec(report)?.[1];
  const fastPath = `node "${platform.toPosixPath(join(PLUGIN_ROOT, "scripts/fast-path.mjs"))}"`;
  const head = reported("Reviewed head");
  if (!head || head !== gitOut(root, ["rev-parse", "HEAD"]).trim())
    return `${reportPath} records no exit check of HEAD — run ${fastPath} review --lens-review --class convention, ` +
      "then close it as references/in-session-run.md § With every task committed says";
  const reds = JSON.parse(reported("Inherited reds") ?? "[]");
  if (existsSync(join(root, ".devcycle/findings/fast-path-status.md"))) return null;
  const close = reds.length ? `exhausted-with-residue --residue ${reds.length} --carried-to branch-review` : "resolved";
  return `the exit check of HEAD is not closed${reds.length ? `, red on ${reds.join(", ")} as the base is: on the user's answer` : ":"} ` +
    `run ${fastPath} close --status ${close} --rounds 1 --lens-review`;
}

// The probe and the ceiling and block rules below also serve `fast-path.mjs close`'s boundary.
export function probeDepth(env, root, next) {
  try {
    const reading = resolveReset(env, root, { stage: next, boundary: true });
    return { depth: depthLine(reading).replace(/^depth: /, ""), reset: reading.reset };
  } catch (err) {
    return { depth: `unknown (${err.message.replace(/\s*[\r\n]+\s*/g, " ")})`, reset: null };
  }
}

// references/handoff.md § The ceiling overrides the table. A failed probe has no reset and overrides nothing.
export const ceilingOverrides = (reset) => reset?.action === "reset" && (reset.rule === "ceiling" || reset.rule === "fallback");

// `rule` is "table" only where the action is fixed, so the session's ending names the probe's rule everywhere else.
function decide({ row, reset, driven, over }) {
  if (driven || row === null || (!over && ceilingOverrides(reset))) return { action: "clear", rule: null };
  if (row === "Fresh session") return { action: "fresh", rule: "table" };
  // A finished cycle has nothing to clear for, so neither the ceiling nor a failed probe changes anything there.
  if (reset === null) return over ? { action: "continue", rule: "table" } : { action: "clear", rule: null };
  if (row === "Reset rule") return { action: reset.action === "continue" ? "continue" : "clear", rule: null };
  return { action: "continue", rule: "table" };
}

// A boundary this session must stop at must not read Continue: hooks/proceed-guard.mjs would send the
// session on. That is a stage waiting on the user, or an in-session walk, which starts in a fresh session.
const held = (decided) => (decided.action === "continue" ? { action: "clear", rule: "table" } : decided);

export function handoffBlock({ first, artifacts, afterArtifacts, lessons, carryOvers, depth, action }) {
  return [
    "## Handoff",
    `- ${first}`,
    ...(artifacts.length > 1 ? ["- Artifacts:", ...artifacts.map((line) => `  ${line}`)] : [`- Artifacts: ${artifacts[0] ?? "none"}`]),
    ...(afterArtifacts ? [`- ${afterArtifacts.replace(/^-\s+/, "")}`] : []),
    `- Lessons read: ${lessons ?? "not recorded"}`,
    `- Carry-overs: ${carryOvers.join("; ") || "none"}`,
    `- Context depth: ${depth}`,
    `- Context action: ${CONTEXT_ACTIONS[action]}`,
  ];
}

// Runs one named step, so a failure says which one broke and which already stand.
function stepRunner() {
  const done = [];
  return (name, run) => {
    try {
      const out = run();
      done.push(name);
      return out;
    } catch (err) {
      throw Object.assign(new Error(err.message), { step: name, done });
    }
  };
}

function runSteps(call, { row, env, startedAt, endedAt }) {
  const { statePath, completed, next, unit, outcome, skipped } = call;
  const root = dirname(dirname(statePath));
  const driven = Boolean(env.DEVCYCLE_DRIVE_TOKEN);
  const step = stepRunner();

  step("stage-row", () => {
    const toplevel = gitToplevel(root);
    const run = field(readFileSync(statePath, "utf8"), "run");
    const append = (stage, result, from) => appendRunRecordOnce({
      toplevel, run, kind: "stage", matchKeys: ["stage", "startedAt"], fields: { stage, startedAt: from, endedAt, outcome: result },
    });
    append(completed, outcome, startedAt);
    // A stage skipped before entry is a zero-width window, charged nothing.
    if (skipped) append(skipped, "skipped", endedAt);
  });
  const notices = recordStageFindings({ statePath, stage: completed, outcome });
  step("state", () => atomicWrite(statePath, rewritten(readFileSync(statePath, "utf8"), call, endedAt)));
  const { depth, reset } = step("depth", () => probeDepth(env, root, next));
  const decided = decide({ row, reset, driven, over: next === "done" });
  const mustStop = stops(call) || (entersExecution(call) && walksInSession(field(readFileSync(statePath, "utf8"), "drive")));
  const { action, rule } = mustStop ? held(decided) : decided;
  const label = unit ? unit.done(...unit.counts) : completed;
  const ready = step("ready-mark", () => markHandoff({ statePath, state: "ready", action, completed: label, env, rule }));
  const lead = ready.lines.find((line) => line.startsWith("lead: "))?.slice("lead: ".length);

  const goesOn = !driven && action === "continue" && next !== "done";
  // wave-setup.mjs asks about a pending mark as an unfinished handoff, so the execution resume makes that one.
  const toExecution = entersExecution(call);
  const pending = goesOn && !toExecution ? step("pending-mark", () => markHandoff({ statePath, state: "pending", env }).lines) : [];
  const entry = !goesOn ? [] : step("entry", () => (toExecution
    ? [`next: ${platform.toPosixPath(join(PLUGIN_ROOT, "commands/continue.md"))} § Execution resume`]
    : entryLines(stageEntry(next))));

  // With no next stage to price, the probe's reset clause would advise a clear that nothing is waiting for.
  const ended = !driven && next === "done";
  return [
    ...notices, ...ready.lines.filter((line) => !line.startsWith("lead: ")), ...pending, ...entry, "",
    ...(lead ? [lead, ""] : []),
    ...(ended && ceilingOverrides(reset) ? ["Use /clear before you start something new.", ""] : []),
    ...handoffBlock({ ...call, first: unit ? unit.first(...unit.counts, completed) : `Stage completed: ${completed}`,
      depth: ended ? depth.split(" — reset: ")[0] : depth, action }),
  ];
}


// A review round leaves the stage, the arguments and usually the session as they were. What tells two
// apart is the envelope scripts/pr-review-intake.mjs rewrites at the start of each.
function intakeTime(devcycleDir) {
  const dir = join(devcycleDir, "review-intake");
  if (!existsSync(dir)) return null;
  const times = readdirSync(dir).filter((name) => name.endsWith(".json")).map((name) => statSync(join(dir, name)).mtimeMs);
  return times.length ? Math.max(...times) : null;
}

function stageBoundary(argv, env = process.env) {
  const call = readCall(argv);
  const { statePath, completed, next } = call;
  const text = readFileSync(statePath, "utf8");
  const receiptPath = join(dirname(statePath), "boundary.json");
  const session = env.CLAUDE_CODE_SESSION_ID ? hashSession(env.CLAUDE_CODE_SESSION_ID) : null;
  const kept = readJsonOrNull(receiptPath);
  const round = completed === "receiving-review" ? intakeTime(dirname(statePath)) : null;
  const same = kept !== null && kept.run === field(text, "run") && JSON.stringify(kept.args) === JSON.stringify(argv) &&
    (kept.round ?? null) === round;
  // A call that leaves the stage where it was, a review round on a done cycle included, can be made again by
  // a later session that ends at the very same point, and a driven one leaves the handoff row alone. A round
  // its intake already tells apart needs no session to go by.
  const movesStage = next !== completed && completed !== "receiving-review";
  if (same && kept.lines && kept.handoff === (field(text, "handoff") ?? null) && (movesStage || round !== null || kept.session === session))
    return kept.lines;

  const row = boundaryRow(call);
  const resumed = same && !kept.lines;
  checkState(call, text, resumed);
  const times = resumed ? { startedAt: kept.startedAt, endedAt: kept.endedAt } : { startedAt: field(text, "updated"), endedAt: now() };
  const receipt = { run: field(text, "run"), args: argv, session, round, ...times };
  atomicWrite(receiptPath, `${JSON.stringify(receipt)}\n`);
  const lines = runSteps(call, { row, env, ...times });
  const handoff = field(readFileSync(statePath, "utf8"), "handoff") ?? null;
  atomicWrite(receiptPath, `${JSON.stringify({ ...receipt, lines, handoff })}\n`);
  return lines;
}

if (isMain(import.meta.url, process.argv[1])) {
  try {
    for (const line of stageBoundary(process.argv.slice(2))) console.log(line);
  } catch (err) {
    if (err.step) {
      console.error(`stage-boundary: failed: ${err.step} — ${err.message}`);
      console.error(`stage-boundary: done before it: ${err.done.join(", ") || "none"}`);
    } else {
      console.error(`stage-boundary: ${err.message}`);
      console.error(`stage-boundary: ${USAGE}`);
    }
    process.exit(1);
  }
}
