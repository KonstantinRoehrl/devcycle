// The hold's recorded answers, one owner: which AskUserQuestion answers decide a task's held gate
// (hooks/answer-recorder.mjs records them), the ledger line each writes, and the check a narrowed
// gate makes against them. Nothing here asks the user.
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { eachRecord } from "../src/core/jsonl.mjs";
import { narrowCommandProblem, narrowDecision, reviewLoopId } from "./review-loop.mjs";
import { now } from "./stamp.mjs";
import { appendLedgerLine, nextRetry } from "./task-ledger.mjs";

export const ANSWERS_FILE = ".devcycle/answers.jsonl";
const LEDGER_FILE = ".devcycle/ledger.md";
const NARROW_LABEL = "Narrow the gate";
const NARROW_PREFIX = `${NARROW_LABEL}:`;
export const HOLD_LABELS = Object.freeze(["Fix the environment", NARROW_LABEL, "The red is the task's own"]);
const HOLD_QUESTION_RE = /\btask-(\d+)-review\b/;

// The decisions a batch of AskUserQuestion answers (question text -> answer text) carries. A question
// decides only the task it names, an answer only by one of the canonical labels, and a narrowing only
// with a command the ledger line can hold.
export function holdDecisions(answers) {
  const decisions = [];
  for (const [question, answer] of Object.entries(answers ?? {})) {
    const task = HOLD_QUESTION_RE.exec(question)?.[1];
    const label = typeof answer === "string" ? HOLD_LABELS.find((l) => answer.includes(l)) : undefined;
    if (!task || !label) continue;
    if (label !== NARROW_LABEL) {
      decisions.push({ task, label, cmd: null });
      continue;
    }
    if (!answer.includes(NARROW_PREFIX)) continue;
    const cmd = answer.slice(answer.indexOf(NARROW_PREFIX) + NARROW_PREFIX.length).trim();
    if (narrowCommandProblem(cmd) === null) decisions.push({ task, label, cmd });
  }
  return decisions;
}

// The ledger outcome of a decision, shaped for pendingReviewLoop (the loop id) and narrowingDecided
// (the narrowDecision tail).
export function decisionOutcome({ task, label, cmd }) {
  const loop = reviewLoopId(task);
  return label === NARROW_LABEL ? `${loop}: ${label} — ${narrowDecision(task, cmd)}` : `${loop}: ${label}`;
}

export function readAnswerRecords(root) {
  const records = [];
  eachRecord(join(root, ANSWERS_FILE), (record) => void records.push(record));
  return records;
}

// Whether a record stamped after `after` carries the user's narrowing of `task` to exactly `cmd`.
export const narrowingAnswered = (records, task, cmd, after) =>
  records.some((r) => r.stamp > after
    && holdDecisions(r.answers).some((d) => d.task === String(task) && d.label === NARROW_LABEL && d.cmd === cmd));

export function recordAnswers(root, { toolUseId, answers }) {
  const answersPath = join(root, ANSWERS_FILE);
  mkdirSync(dirname(answersPath), { recursive: true });
  appendFileSync(answersPath, `${JSON.stringify({ stamp: now(), toolUseId, answers })}\n`);
  const ledgerPath = join(root, LEDGER_FILE);
  if (!existsSync(ledgerPath)) return { decisions: 0 };
  const decisions = holdDecisions(answers);
  for (const d of decisions) {
    // A fresh retry keeps a second decision on one task from colliding with the first's key.
    const retry = nextRetry(ledgerPath, d.task, "user-decision");
    appendLedgerLine(ledgerPath, { task: d.task, event: "user-decision", outcome: decisionOutcome(d), ref: ANSWERS_FILE, retry });
  }
  return { decisions: decisions.length };
}
