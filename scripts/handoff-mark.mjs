#!/usr/bin/env node
// The state file's readiness row (references/resume.md § The state file): `- handoff: pending <stamp>`
// while a session works a stage, `- handoff: ready <stamp>` once its boundary completed; a cycle with
// no row reads as ready. It rewrites that one row only, and owns the row edit scripts/stop-cycle.mjs
// uses for its `stopped:` row. A ready mark also prints the boundary block's lead line and the notifications the
// cycle's handoffNotification knob asks for, and records the session's end (scripts/session-end.mjs);
// references/handoff.md owns when each mark runs.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { atomicWrite } from "./atomic-write.mjs";
import { parseFlags, requireValue } from "./cli-flags.mjs";
import { pendingLine, readyLine } from "./depth-probe.mjs";
import { isMain } from "./is-main.mjs";
import { field } from "./md-field.mjs";
import { ROSTER, parseRecordedLine } from "./resolve-knobs.mjs";
import { recordSessionEnd } from "./session-end.mjs";
import { now } from "./stamp.mjs";

export const HANDOFF_STATES = ["pending", "ready"];
export const ACTIONS = ["clear", "fresh", "continue", "started", "stopped"];
export const END_RULES = ["cost", "ceiling", "fallback", "table"];
// What each ready mark records of the session's ending: the recommended action, and the rule where the mark
// itself settles it. After `started` the driver's sessions are the table's clear; a `stopped` run recommends none.
const ENDINGS = {
  clear: { action: "reset" }, fresh: { action: "reset" }, continue: { action: "continue" },
  started: { action: "reset", rule: "table" }, stopped: { action: "continue", rule: "stopped" },
};
const NOTIFY_KNOB = ROSTER.find(({ key }) => key === "handoffNotification");
const CHANNELS = { off: [], terminal: ["terminal"], push: ["push"], both: ["terminal", "push"] };
const ANY_ROW = /^- [a-z][a-z-]*:.*$/gm;

export function parseHandoff(value) {
  const m = /^(pending|ready)(?:\s+(\S+))?/.exec(value ?? "");
  return m ? { state: m[1], stamp: m[2] ?? null } : { state: "ready", stamp: null };
}

// Replaced in place when present, else added after the file's last `- key: value` row.
export function withStateRow(text, key, value) {
  const row = `- ${key}: ${value}`;
  const existing = new RegExp(`^- ${key}:.*$`, "m");
  if (existing.test(text)) return text.replace(existing, () => row);
  const last = [...text.matchAll(ANY_ROW)].at(-1);
  const end = last ? last.index + last[0].length : text.length;
  // The row it extends decides the ending, so one stray CRLF in a body line cannot change the file's style.
  const eol = /^\r?\n/.exec(text.slice(end))?.[0] ?? /\r?\n/.exec(text)?.[0] ?? "\n";
  if (!last) return `${text}${text === "" || text.endsWith("\n") ? "" : eol}${row}${eol}`;
  return `${text.slice(0, end)}${eol}${row}${text.slice(end)}`;
}

export const withoutStateRow = (text, key) => text.replace(new RegExp(`^- ${key}:.*(?:\\r?\\n|$)`, "m"), "");

export const withHandoffRow = (text, state, stamp) => withStateRow(text, "handoff", `${state} ${stamp}`);

// The first line of a handoff boundary's block, so a reader who stops there knows whether they must act.
// <stage> is the one the next session resumes at; a stopped run and a driver start have no boundary to lead.
export function leadLine({ action, stage, rule }) {
  if (rule === "stopped") return null;
  const open = stage && stage !== "done";
  const next = open ? stage : "the cycle";
  if (action === "continue") return open ? `No clear needed: carry on with ${stage} in this session now.` : "No clear needed: the cycle is done.";
  if (action === "clear") return `Clear needed: type /clear, then /devcycle:continue to carry on with ${next}. Nothing runs until you do, or say continue anyway.`;
  if (action === "fresh") return `Fresh session needed: start a new session, then run /devcycle:continue to carry on with ${next}. Nothing runs until you do.`;
  return null;
}

// A Continue boundary and a started driver leave the user nothing to come back for.
export function notifyLines({ knob, action, completed, reason }) {
  const message =
    action === "clear" ? `devcycle: ${completed} done — safe to /clear + /devcycle:continue`
    : action === "fresh" ? `devcycle: ${completed} done — safe to start a fresh session and run /devcycle:continue`
    : action === "stopped" ? `devcycle: unattended run stopped${reason ? ` — ${reason}` : ""}, needs you`
    : null;
  return message ? (CHANNELS[knob] ?? []).map((channel) => `notify: ${channel} ${message}`) : [];
}

// A knobs: line that predates the knob, or carries a value it does not know, keeps the fallback.
export function notificationKnob(stateText) {
  const value = parseRecordedLine(field(stateText, "knobs") ?? "").handoffNotification;
  return NOTIFY_KNOB.values.includes(value) ? value : NOTIFY_KNOB.fallback;
}

// The driver owns a driven session's liveness and restarts it itself, so the mark stays out of its way.
export function markHandoff({ statePath, state, action = null, completed = null, reason = null, env = process.env, rule = null }) {
  if (env.DEVCYCLE_DRIVE_TOKEN) return { written: false, lines: ["handoff: unchanged — a driven session never marks the handoff"] };
  const text = readFileSync(statePath, "utf8");
  const stamp = now();
  atomicWrite(statePath, withHandoffRow(text, state, stamp));
  const notices = state === "ready" ? notifyLines({ knob: notificationKnob(text), action, completed, reason }) : [];
  const line = state === "pending" ? pendingLine(stamp, field(text, "stage")) : readyLine(stamp);
  const lead = state === "ready" ? leadLine({ action, stage: field(text, "stage"), rule }) : null;
  const marked = { written: true, lines: [line, ...(lead ? [`lead: ${lead}`] : []), ...notices] };
  const ending = ENDINGS[action];
  if (state !== "ready" || !ending) return marked;
  // Resolved first: a boundary passes a relative --state, and the transcript lookup keys on the checkout's full path.
  const root = dirname(dirname(resolve(statePath)));
  const endRule = rule ?? ending.rule;
  // A driver start and a stop hand the stage on unfinished.
  const finished = action !== "started" && endRule !== "stopped";
  return { ...marked, sessionEnd: recordSessionEnd({ root, statePath, env, rule: endRule, action: ending.action, finished }) };
}

const FLAGS = { "--state": "value", "--pending": "none", "--ready": "none", "--action": "value", "--completed": "value", "--reason": "value", "--rule": "value" };
const USAGE = `usage: handoff-mark.mjs --state <path> (--pending | --ready --action ${ACTIONS.join("|")} [--completed <label>] [--reason <text>] [--rule ${END_RULES.join("|")}])`;

export function cli(argv, env = process.env) {
  const { flags } = parseFlags(argv, FLAGS);
  const statePath = requireValue(flags, "--state");
  if (!statePath) throw new Error("--state is required");
  const pending = flags["--pending"] === true;
  if (pending === (flags["--ready"] === true)) throw new Error("pass exactly one of --pending and --ready");
  const action = requireValue(flags, "--action", "an action");
  const completed = requireValue(flags, "--completed", "a label");
  // A --stop from another terminal ends the run with no detail, and the stop still has to notify.
  const reason = action === "stopped" && !flags["--reason"]?.trim() ? null : requireValue(flags, "--reason", "a reason");
  const rule = requireValue(flags, "--rule", "a rule");
  if (pending && (action || completed || reason)) throw new Error("--pending takes no --action, --completed or --reason");
  if (pending && rule) throw new Error("--pending takes no --rule");
  if (rule && !END_RULES.includes(rule)) throw new Error(`--rule takes one of ${END_RULES.join(", ")}`);
  if (!pending && !ACTIONS.includes(action)) throw new Error(`--ready needs --action, one of ${ACTIONS.join(", ")}`);
  if ((action === "clear" || action === "fresh") && !completed) throw new Error(`--action ${action} needs --completed <what just finished>`);
  for (const [name, value] of [["--completed", completed], ["--reason", reason]])
    if (value && /[\r\n]/.test(value)) throw new Error(`${name} must be one line`);
  return markHandoff({ statePath, state: pending ? "pending" : "ready", action, completed, reason, env, rule });
}

if (isMain(import.meta.url, process.argv[1])) {
  try {
    for (const line of cli(process.argv.slice(2)).lines) console.log(line);
  } catch (err) {
    console.error(`handoff-mark: ${err.message}`);
    console.error(`handoff-mark: ${USAGE}`);
    process.exit(1);
  }
}
