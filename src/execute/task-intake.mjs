#!/usr/bin/env node
// Called once the implementer's envelope returns: confirms the report exists and carries its
// evidence line, runs the two report lints a reviewer would otherwise spend a round on, and writes
// the `report-received` ledger line and the `dispatch` run-record row for the task's latest
// dispatch. The envelope's `status:` arrives as --status, since the report itself carries none.
// A report bound for review also puts the task's gate on the early proof's list (src/execute/early-proof.mjs),
// so it can run beside the review.
// With --compose-review, a report bound for review also gets its reviewer brief and dispatch here;
// task-dispatch resolves the reviewer's model from the task's diff, so the coordinator never reads it.
// Contract: references/ledger.md § Task scripts; resume rows and retry caps: references/resume.md.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import platform from "../../workflows/lib/platform.js";
import { atomicWrite } from "../../scripts/atomic-write.mjs";
import { NOTE_PREFIX, authoredClaimsLeg, noteLines } from "../../scripts/authored-claims-check.mjs";
import { startEarlyProof } from "./early-proof.mjs";
import { gitToplevel } from "../core/git-identity.mjs";
import { isMain } from "../../scripts/is-main.mjs";
import { PLUGIN_ROOT } from "../core/plugin-root.mjs";
import { LEDGER_REL } from "../core/pure/devcycle-paths.mjs";
import { RETRY_CAP } from "../core/pure/retry-cap.mjs";
import { now } from "../../scripts/stamp.mjs";
import { roundFindingsPath } from "./dispatch-paths.mjs";
import { dispatch, implementerStartedAt, readDispatchFacts, routeDispatch } from "./task-dispatch.mjs";
import { proofPaths } from "./task-files.mjs";
import {
  UsageError, appendLedgerLine, appendRunRecordOnce, checkIds, latestKeyed, ledgerKey, ledgerPlanText,
  nextReviewRound, retryCount, runTaskScript, taskEntries, taskFiles, taskFlags, taskGate, taskOutput, workTreeRoot,
} from "./task-ledger.mjs";
import { evidenceFiles, proofRequest, unrecognisedAfter } from "../../scripts/test-evidence.mjs";

const FLAGS = {
  "--run": "value", "--task": "value", "--report": "value", "--status": "value", "--agent-type": "value",
  "--model": "value", "--model-source": "value", "--agent-id": "value", "--ledger": "value", "--compose-review": "none",
  "--orchestrator": "value",
};
const REQUIRED = ["--run", "--task", "--status"];
const EVIDENCE_COMPLETENESS = fileURLToPath(new URL("../../scripts/evidence-completeness-check.mjs", import.meta.url));
// The report shape's evidence line (references/evidence.md § File-backed evidence); its absence
// is the "mismatched" half of today's missing-report rejection, not a lint finding.
const EVIDENCE_LINE_RE = /^-\s*Evidence:/m;
const MISSING = "rejected (missing report file)";
const BOUNCE = "rejected (intake bounce)";
// A dispatch row's model is an id (claude-sonnet-5-5, a dated or provider-prefixed id), never a tier
// or family word: an id has a hyphen-joined part and a digit, which no tier word has.
const MODEL_ID_RE = /^(?=\S*\d)[^\s-]+(?:-[^\s-]+)+$/;

// Both lints over the report: what they refuse, and what they only note for the reviewer; evidence-completeness-check runs against
// the task's gate as the CLI it is (it has no importable entry), from the checkout root its relative
// paths assume.
function lintReport(root, reportRel, text, { task, ledger }) {
  const claims = authoredClaimsLeg(text, { planPath: reportRel });
  const findings = claims.findings.map((f) => `authored-claims-check: ${f}`);
  const args = [EVIDENCE_COMPLETENESS, reportRel, "--task", task, "--ledger", ledger];
  const ec = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8" });
  if (ec.status !== 0) findings.push(...ec.stderr.split("\n").filter(Boolean));
  return { findings, notes: [...claims.notes.map((n) => `authored-claims-check: ${NOTE_PREFIX}${n}`), ...noteLines(ec.stdout)] };
}

// The task's constraints, verbatim from its implementer brief, where references/per-task-cycle.md
// step 2 slices them in, under whatever form it gives them: its Global/Quality Constraints sections
// and its `**Global constraints:**` / `**Quality constraints:**` labels. A section runs to the next
// heading; a label's block runs over the bullets directly beneath it, to the next blank line, heading
// or bold label. The tail task-dispatch appends (the gate line, the capture lines) is no constraint.
const CONSTRAINTS_HEADING_RE = /^## (Global|Quality) Constraints\b/i;
const CONSTRAINTS_LABEL_RE = /^\*\*(Global|Quality) constraints:\*\*/i;
const BOLD_LABEL_RE = /^\*\*[^*]+:\*\*/;
function constraintsOf(briefText) {
  const kept = [];
  let inSection = false;
  let inLabelBlock = false;
  const lines = briefText.split("\n");
  const tailAt = lines.findIndex((line) => line.startsWith("**Gate command:**") || line.startsWith("**Capture command:**"));
  for (const line of tailAt < 0 ? lines : lines.slice(0, tailAt)) {
    if (/^#{1,3} /.test(line)) inSection = CONSTRAINTS_HEADING_RE.test(line);
    if (!line.trim() || /^#{1,3} /.test(line) || BOLD_LABEL_RE.test(line)) inLabelBlock = CONSTRAINTS_LABEL_RE.test(line);
    if (inSection || inLabelBlock) kept.push(line);
  }
  return kept.join("\n").trim();
}

// The task's gate, started now or when its turn comes, so its commit need not wait for it. A proof-paths
// line that does not parse starts nothing: the commit reports it.
function startTaskProof(root, ledger, { run, task, round, retry }) {
  let paths;
  try {
    paths = proofPaths(ledgerPlanText(ledger) ?? "");
  } catch (err) {
    return { started: false, reason: err.message };
  }
  const files = taskFiles(ledger, task) ?? new Set();
  const gate = taskGate(ledger, task)?.cmd ?? null;
  return startEarlyProof({ root, ledger, run, task, round, retry, files, gate, proofPaths: paths });
}

// The reviewer's instruction to write its verdict, and to confirm the file exists before it returns.
const verdictParagraph = (code, findingsAbs) =>
  `Write your verdict block to ${code(findingsAbs)} in the shape \`"${platform.toPosixPath(join(PLUGIN_ROOT, "references/evidence.md"))}"\` ` +
  "§ Reviewer verdicts defines. The file is required: an unwritten one, or one with no verdict line that shape admits, " +
  `costs this round a re-dispatch. Run \`ls -la ${findingsAbs}\` before you return, and return only the task-reviewer envelope.`;

// What a reviewer is told about the lines the report checks let pass.
const NOTES_REQUEST = "The report checks passed the report and left these to you. Judge each: a note alone rejects nothing.";

// The reviewer brief references/per-task-cycle.md step 5 prescribes, from the ledger, the plan and
// the two files the implementer left: no coordinator slicing between intake and the review, naming
// the findings file by absolute path, which the reviewer must confirm it wrote.
function reviewerBrief({ root, ledger, task, round, reportRel, report, notes, findingsPath, dispatched }) {
  const first = latestKeyed(ledger, task, "dispatched", { round: 0 }) ?? dispatched;
  const firstAbs = join(root, first.ref);
  const constraints = existsSync(firstAbs) ? constraintsOf(readFileSync(firstAbs, "utf8")) : "";
  const files = [...(taskFiles(ledger, task) ?? [])];
  const evidenceClass = taskGate(ledger, task)?.evidenceClass;
  const rejected = round > 1 ? latestKeyed(ledger, task, "review-verdict", { round: round - 1 }) : null;
  const evidence = ["Before", "Red", "After"].flatMap((key) => evidenceFiles(report, key));
  const unread = unrecognisedAfter(root, report, reportRel);
  const code = (path) => `\`${path}\``;
  const output = taskOutput(ledger, task);
  // The reviewer runs `ls -la` on it in a POSIX shell, where a backslash is an escape.
  const findingsAbs = platform.toPosixPath(join(root, findingsPath));
  return [
    `# Task-reviewer brief — Task ${task}, round ${round}`,
    "",
    `**Task id:** ${task}`,
    `**Round:** ${round}`,
    ...(evidenceClass ? [`**Evidence class:** ${evidenceClass}`] : []),
    "",
    `Review task ${task}'s ${output ? "untracked output" : "uncommitted diff"} against its implementer brief. Read-only, apart from writing your findings file.`,
    "",
    `- The implementer brief (task steps, pinned interfaces, constraints): ${code(first.ref)}`,
    ...(dispatched.ref !== first.ref ? [`- The latest fix-pass brief: ${code(dispatched.ref)}`] : []),
    ...(rejected ? [`- Round ${round - 1} was rejected by ${code(rejected.ref)}: confirm each blocking finding there is resolved`] : []),
    `- The implementer's report: ${code(reportRel)}`,
    `- Evidence files: ${evidence.length ? evidence.map(code).join(" and ") : "none named in the report"}`,
    "- The task's files:",
    ...(files.length ? files.map((f) => `  - ${code(f)}`) : ["  - the implementer brief's **Files:** list (the plan names none for this task)"]),
    "",
    (output
      ? `The task's output is ${code(output)}, which git ignores, so there is no diff: read the files above directly. `
      : "Produce the diff yourself: first `git add -N` the task's new (untracked) files from the list above, or they are " +
        "invisible to diff, then `git diff -U10 HEAD -- <the files above>`. ") +
      "Other tasks may be in flight in this working tree; judge only these files.",
    "",
    verdictParagraph(code, findingsAbs),
    "",
    ...(unread ? [proofRequest(unread), ""] : []),
    ...(notes.length ? [NOTES_REQUEST, "", ...notes.map((n) => `- ${n}`), ""] : []),
    constraints || "**Constraints:** none extracted — read the implementer brief for constraints",
    "",
  ].join("\n");
}

// The review step 4 hands on, dispatched here through task-dispatch's own reviewer path, so its
// ledger line and findings set-aside stay that script's. A round already dispatched since the latest
// report makes this a re-run: it points at that round's brief and writes nothing.
function composeReview({ root, ledger, run, task, cwd, ledgerFlag, orchestrator, reportRel, report, notes, dispatched, routing }) {
  const entries = taskEntries(ledger, task);
  const round = nextReviewRound(entries);
  const findingsPath = roundFindingsPath(task, round);
  const since = entries.slice(entries.findLastIndex((e) => e.event === "report-received") + 1);
  const sent = since.find((e) => e.event === "review-round" && Number(e.key?.split("/")[2]) === round);
  if (sent) return { reviewBriefPath: sent.ref, findingsPath, reviewRound: round, ...routing, appended: [] };
  const brief = reviewerBrief({ root, ledger, task, round, reportRel, report, notes, findingsPath, dispatched });
  const argv = ["--run", run, "--task", task, "--role", "reviewer", "--round", String(round), ...(orchestrator ? ["--orchestrator", orchestrator] : []), ...(ledgerFlag ? ["--ledger", ledgerFlag] : [])];
  const { briefPath, appended } = dispatch(argv, brief, cwd);
  return { reviewBriefPath: briefPath, findingsPath, reviewRound: round, ...routing, appended };
}

export function intake(argv, cwd = process.cwd()) {
  const flags = taskFlags(argv, FLAGS, REQUIRED);
  const { "--run": run, "--task": task, "--status": status } = flags;
  checkIds({ run, task });
  if (!["complete", "blocked"].includes(status))
    throw new UsageError(`--status must be complete or blocked, got "${status}"`);

  const root = workTreeRoot(cwd);
  const ledger = flags["--ledger"] ?? join(root, LEDGER_REL);
  const dispatched = latestKeyed(ledger, task, "dispatched");
  if (!dispatched) throw new Error(`no dispatched line for task ${task} in ${ledger} — dispatch through task-dispatch.mjs first`);
  const { round, retry } = dispatched;
  // The routed model is kept out of the row's facts: the row's model is `model`, which is what ran.
  const { model: routed, ...facts } = readDispatchFacts(root, { task, role: "implementer", round, retry }) ?? {};
  const model = flags["--model"] || routed;
  const modelSource = flags["--model-source"] || (routed ? "explicit" : "inherited");
  if (!["explicit", "inherited"].includes(modelSource))
    throw new UsageError(`--model-source must be explicit or inherited, got "${modelSource}"`);
  if (!model)
    throw new UsageError("--model is required: the dispatch inherited this session's model, so pass this session's own model id");
  if (!MODEL_ID_RE.test(model))
    throw new UsageError(`--model must be a model id such as claude-sonnet-5-5, got "${model}": pass the model task-dispatch printed, ` +
      "or this session's own model id when it printed null and the dispatch inherited it");
  const agentType = flags["--agent-type"] || "devcycle:implementer";
  const reportRel = platform.repoPath(root, flags["--report"] ? resolve(cwd, flags["--report"]) : join(root, ".devcycle/reports", `${task}.md`));
  const reportAbs = join(root, reportRel);
  const text = existsSync(reportAbs) ? readFileSync(reportAbs, "utf8") : "";

  const appended = [];
  const ledgerLine = (outcome, ref) => {
    if (appendLedgerLine(ledger, { task, event: "report-received", outcome, ref, round, retry }).appended)
      appended.push(ledgerKey({ task, event: "report-received", round, retry }));
  };
  const startedAt = implementerStartedAt(root, task, dispatched);
  const dispatchRow = (outcome) => {
    const fields = {
      taskId: task, agentType, model, modelSource, startedAt, endedAt: now(),
      outcome, reviewRound: round, retryIndex: retry, role: "implementer", ...facts,
      ...(flags["--agent-id"] ? { agentId: flags["--agent-id"] } : {}),
    };
    const toplevel = gitToplevel(root);
    if (appendRunRecordOnce({ toplevel, run, kind: "dispatch", fields, matchKeys: ["taskId", "role", "reviewRound", "retryIndex"] }).appended)
      appended.push("rr:dispatch");
  };
  const capped = (prefix) => retryCount(ledger, task, prefix) > RETRY_CAP;
  const base = { task, round, retry, reportPath: reportRel };

  if (status === "blocked") {
    ledgerLine("blocked", existsSync(reportAbs) ? reportRel : "none");
    dispatchRow("blocked");
    return { ...base, action: "needs-user", reason: "implementer reported status: blocked", appended };
  }
  if (!text.trim() || !EVIDENCE_LINE_RE.test(text)) {
    ledgerLine(MISSING, reportRel);
    dispatchRow("rejected");
    return capped(MISSING)
      ? { ...base, action: "needs-user", reason: "retry cap: a third missing report file", appended }
      : { ...base, action: "missing-report", appended };
  }
  const { findings, notes } = lintReport(root, reportRel, text, { task, ledger });
  if (findings.length) {
    const findingsRel = `.devcycle/findings/${task}-intake-${round}-${retry}.md`;
    mkdirSync(join(root, ".devcycle/findings"), { recursive: true });
    atomicWrite(join(root, findingsRel), `# Intake findings — task ${task}\n\n${findings.map((f) => `- ${f}`).join("\n")}\n`);
    ledgerLine(BOUNCE, findingsRel);
    dispatchRow("rejected");
    return capped(BOUNCE)
      ? { ...base, action: "needs-user", reason: "retry cap: a third intake bounce", findings, findingsPath: findingsRel, appended }
      : { ...base, action: "bounce", findings, findingsPath: findingsRel, appended };
  }
  ledgerLine("complete", reportRel);
  dispatchRow("complete");
  const earlyProof = startTaskProof(root, ledger, { run, task, round, retry });
  const orchestrator = flags["--orchestrator"];
  const route = routeDispatch({ role: "reviewer", root, ledger, task, orchestrator, cwd });
  const routing = { reviewModel: route.model, reviewDispatchModel: route.dispatchModel, reviewEffort: route.effort, reviewDecision: route.modelOutcome };
  // For a brief the coordinator writes itself; a composed one already carries them.
  const noted = notes.length ? { notes } : {};
  if (!flags["--compose-review"]) return { ...base, action: "review", earlyProof, ...noted, ...routing, appended };
  const review = composeReview({ root, ledger, run, task, cwd, ledgerFlag: flags["--ledger"], orchestrator, reportRel, report: text, notes, dispatched, routing });
  return { ...base, action: "review", earlyProof, ...noted, ...review, appended: [...appended, ...review.appended] };
}

if (isMain(import.meta.url, process.argv[1])) runTaskScript("task-intake", () => intake(process.argv.slice(2)));
