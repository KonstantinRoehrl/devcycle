#!/usr/bin/env node
// The fast path's bookkeeping in two calls, each at the only moment its facts are known. `review`, after the
// commit, writes and checks the implementer report, runs the routine tier's risk scan and prints what the
// reviewer dispatch needs. `close`, once the review is settled, writes the loop status, the stage row, the
// review's findings rows and the stage change, marks the boundary and prints its handoff block; a rerun
// repeats that boundary.
// An in-session run (#675) takes the same two calls at stage: execution: `review` proves it with
// scripts/exit-check.mjs, and `close` prints the boundary call instead of moving the stage itself. A check the
// base fails too is closed over only as carried residue, never as resolved.
// Exit 0: done. 1: refused, reason on stderr. 3: a user decision is needed, on an `ask:` line.
// `.devcycle/` and the diff are the worktree's own; only the run record is keyed on the main checkout.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { atomicWrite } from "./atomic-write.mjs";
import { parseCut } from "./branch-landed.mjs";
import { VALID_EVIDENCE_CLASSES } from "./brief-completeness-check.mjs";
import { parseFlags, requireCount } from "./cli-flags.mjs";
import { shortPathRefusal } from "./delegation.mjs";
import { resolveReset } from "../src/measure/depth-probe.mjs";
import { walksInSession } from "../src/execute/drive-row-core.mjs";
import { EXIT_GATE, exitCheck } from "./exit-check.mjs";
import { recordFastPathFindings } from "./finding-rows.mjs";
import { gitToplevel } from "../src/core/git-identity.mjs";
import { leadLine, markHandoff, withStateRow } from "./handoff-mark.mjs";
import { isMain } from "./is-main.mjs";
import { eachRecord } from "../src/core/jsonl.mjs";
import { field } from "../src/core/pure/md-field-core.mjs";
import { resolveRole } from "./model-policy.mjs";
import { parsePin } from "./model-tiers.mjs";
import { slugify } from "./promotions.mjs";
import { parseRecordedLine } from "./resolve-knobs.mjs";
import { packageRoots, scanRisk } from "./review-risk.mjs";
import { recordPath } from "../src/core/run-store.mjs";
import { ceilingOverrides, handoffBlock, probeDepth } from "./stage-boundary.mjs";
import { now } from "./stamp.mjs";
import { gateCommand, parseDispatchMap } from "../src/execute/task-files.mjs";
import { appendRunRecordOnce, ledgerPlanText, workTreeRoot } from "../src/execute/task-ledger.mjs";
import { parseVerdict } from "../src/execute/task-verdict.mjs";
import { noteLines } from "./authored-claims-check.mjs";
import { proofRequest, testProofProblem, unrecognisedAfter } from "./test-evidence.mjs";
import { RUN_ID } from "../src/core/pure/run-id.mjs";
import { stateWord } from "../src/core/pure/state-field.mjs";
import { LEDGER_REL, STATE_REL } from "../src/core/pure/devcycle-paths.mjs";
import { gitIn } from "../src/core/git.mjs";

const REPORT = ".devcycle/reports/fast.md";
const STATUS = ".devcycle/findings/fast-path-status.md";
// The plan gate's proof on the untouched base (src/execute/base-proof.mjs): an in-session run's before.
const BASE_GATE = ".devcycle/evidence/base-gate.txt";
const STAGE_BOUNDARY = fileURLToPath(new URL("./stage-boundary.mjs", import.meta.url));
const ROUND_CAP = 2;
const STATUSES = ["resolved", "exhausted-with-residue", "exhausted-unresolved"];
// agents/implementer.md owns this figure: the lines of the after capture a report tails.
const TAIL_LINES = 20;
const SHA = /^[0-9a-f]{40}$/;
// The reviewer rejects a report on either, so both run before one is dispatched.
const REPORT_CHECKS = [
  ["completeness", fileURLToPath(new URL("./evidence-completeness-check.mjs", import.meta.url))],
  ["authored-claims", fileURLToPath(new URL("./authored-claims-check.mjs", import.meta.url))],
];

const findingsFile = (round) => `.devcycle/findings/fast-round-${round}.md`;
const captureFile = (phase) => `.devcycle/evidence/fast-${phase}.txt`;
const readIfThere = (root, rel) => (existsSync(join(root, rel)) ? readFileSync(join(root, rel), "utf8") : null);
const reportField = (report, name) => new RegExp(`^- ${name}: (.*)$`, "m").exec(report ?? "")?.[1] ?? null;

function git(root, ...args) {
  const r = gitIn(root, args);
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed (${(r.stderr ?? "").trim() || `exit ${r.status}`})`);
  return r.stdout.trim();
}

const inSessionRun = (state) => field(state, "stage") === "execution" && walksInSession(field(state, "drive"));

function readState(root) {
  const text = readIfThere(root, STATE_REL);
  if (text === null) throw new Error(`no cycle state at ${STATE_REL}`);
  // An in-session run had its plan gate, so it is no short path.
  const refusal = inSessionRun(text) ? null : shortPathRefusal(text);
  if (refusal) throw new Error(refusal);
  return text;
}

const recordedBranch = (state) => stateWord(state, "branch") ?? "";

// The recorded branch, and with `committed` nothing a reviewer could not have been handed.
function requireCheckout(root, state, { committed = true } = {}) {
  const branch = git(root, "rev-parse", "--abbrev-ref", "HEAD");
  if (branch !== recordedBranch(state)) throw new Error(`checked-out branch ${branch} is not the recorded branch ${recordedBranch(state)}`);
  const dirty = committed ? git(root, "status", "--porcelain", "--untracked-files=no") : "";
  if (dirty) throw new Error(`uncommitted tracked files, which no reviewer would see — commit them first:\n${dirty}`);
}

function readCapture(root, rel) {
  const lines = (readIfThere(root, rel) ?? "").replace(/\n$/, "").split("\n");
  // A proof capture follows its exit line with `# devcycle-proof…` lines (src/execute/commit-proof.mjs).
  while (lines.length > 1 && lines.at(-1).startsWith("# devcycle-proof")) lines.pop();
  const cmd = /^# devcycle-cmd: (.*)$/.exec(lines[0])?.[1];
  const exit = /^# exit (-?\d+)$/.exec(lines.at(-1))?.[1];
  if (cmd === undefined || exit === undefined) throw new Error(`${rel} is missing or not a finished capture — write it with capture-evidence.mjs`);
  let end = lines.length;
  while (end > 1 && /^# (?:devcycle-[a-z-]+:|exit -?\d+$)/.test(lines[end - 1])) end -= 1;
  return { rel, cmd, exit, body: lines.slice(1, end) };
}

// Round 2 reads only what followed the head round 1 reviewed. A rerun of round 2 keeps the base its first
// run took, since the report's own reviewed head has moved on by then.
function diffBase(root, round, cutBase) {
  if (round === 1) return cutBase;
  const prior = readIfThere(root, REPORT);
  const base = reportField(prior, Number(reportField(prior, "Review round")) === 2 ? "Diff base" : "Reviewed head");
  if (!SHA.test(base ?? "")) throw new Error(`${REPORT} records no head round 1 reviewed — run review for round 1 first`);
  return base;
}

// references/loops.md § Stale statuses are archived, never left in place: a superseded file of this loop
// moves to the cycle's archive, under a free directory so none is overwritten.
function archive(root, branch, rel) {
  const name = basename(rel);
  const base = join(root, `.devcycle/archive-${now().slice(0, 10)}-${slugify(branch)}`);
  let dir = base;
  for (let n = 2; existsSync(join(dir, name)); n++) dir = `${base}-${n}`;
  mkdirSync(dir, { recursive: true });
  renameSync(join(root, rel), join(dir, name));
}

// A findings file answers for the one head its round reviewed: any other must not accept this one.
function retireFindings(root, branch, round, head) {
  const prior = readIfThere(root, REPORT);
  const sameReview = Number(reportField(prior, "Review round")) === round && reportField(prior, "Reviewed head") === head;
  if (!sameReview && existsSync(join(root, findingsFile(round)))) archive(root, branch, findingsFile(round));
}

const capturedAt = (root, phase) => statSync(join(root, captureFile(phase))).mtimeMs;

function reportText({ root, evidenceClass, files, flags, round, base, head, afterRel = captureFile("after"), inheritedReds = [] }) {
  const before = readCapture(root, captureFile("before"));
  const after = readCapture(root, afterRel);
  // A red older than this change's `before` capture is left over from an abandoned one.
  const ownRed = existsSync(join(root, captureFile("red"))) && capturedAt(root, "red") >= capturedAt(root, "before");
  const red = evidenceClass === "red-green" && ownRed ? readCapture(root, captureFile("red")) : null;
  const captures = [before, red, after].filter(Boolean);
  const evidenceLine = (label, c) => `- ${label}: ${c.rel} (exit ${c.exit})`;
  const narrowing = flags["--narrowing"];
  return {
    captures,
    text: [
      "## Task report",
      `- Files changed: ${files.join(", ") || "none"}`,
      `- Evidence: ${evidenceClass} | cmd: ${after.cmd}`,
      evidenceLine("Before", before),
      ...(red ? [evidenceLine("Before", red)] : []),
      evidenceLine("After", after),
      `- Tail (after, last ${TAIL_LINES} lines):`,
      ...after.body.slice(-TAIL_LINES).map((line) => `  ${line}`),
      `- Deviations: ${flags["--deviations"] ?? "none"}`,
      ...(narrowing ? [`- Narrowing: ${narrowing}`] : []),
      `- Claims: ${flags["--claims"] ?? "none"}`,
      `- On-device items: ${flags["--on-device"] ?? "none"}`,
      `- Review round: ${round}`,
      `- Diff base: ${base}`,
      `- Reviewed head: ${head}`,
      // What `close` judges an in-session run's status by.
      ...(inheritedReds.length ? [`- Inherited reds: ${JSON.stringify(inheritedReds)}`] : []),
      "",
    ].join("\n"),
  };
}

// The routine tier's second risk scan: the ask line when the change needs the user, else null.
function riskQuestion(root, cutSha) {
  let scan;
  try {
    scan = scanRisk({ scope: "worktree", base: cutSha, cwd: root });
  } catch (err) {
    throw new Error(`the risk scan failed: ${err.message}`);
  }
  const packages = packageRoots(scan.files.map((f) => f.path), root);
  if (!scan.matched.length && packages.length <= 1) return null;
  const signals = scan.matched.map((h) => `${h.id} (${h.paths.join(", ")})`).join("; ") || "no signal";
  return `ask: risk scan: ${signals}; packages: ${packages.join(", ")} — escalate to the full cycle, or stay routine with the full lens review?`;
}

// The exit check stands in for the change's own captures: the gate's proof on the base is the before, its
// proof on HEAD the after. Returns the reds, all of them red on the base too (any other red throws), and a
// task of the plan: the completeness check reads the plan's gate from it, so a gate that itself filters or
// names one test file is not taken for a narrowed run.
function exitProof(root, base, branch) {
  // A refused run leaves no report for close to accept, and an earlier run's close does not answer for this one.
  rmSync(join(root, REPORT), { force: true });
  if (existsSync(join(root, STATUS))) archive(root, branch, STATUS);
  const ledgerPath = join(root, LEDGER_REL);
  const planText = ledgerPlanText(ledgerPath);
  if (planText === null) throw new Error(`${LEDGER_REL} names no readable plan`);
  const baseGate = readIfThere(root, BASE_GATE);
  if (baseGate === null) throw new Error(`${BASE_GATE} is missing — base-proof.mjs proves the gate on the base before the first task`);
  const { ok, reason, checks } = exitCheck({ root, planText, ledgerPath, base });
  const reds = checks.filter((check) => check.status !== 0 || check.noTests);
  if (!ok && !(reds.length && reds.every((check) => check.redOnBase))) throw new Error(`the exit check failed: ${reason}`);
  atomicWrite(join(root, captureFile("before")), baseGate);
  const gateTask = [...parseDispatchMap(planText).values()].flat().find((task) => gateCommand(planText, task));
  return { reds, gateTask };
}

function reviewerLines(root, state) {
  const knob = parseRecordedLine(field(state, "knobs") ?? "").subagentModel;
  let ceiling;
  try {
    ceiling = resolveReset(process.env, root, { stage: "fast-path" }).model;
  } catch {
    // An unmeasured session names no ceiling. A configured reviewer model still wins, standing as its
    // own ceiling; with none set there is nothing to name.
    ceiling = parsePin(knob) ?? "unknown";
  }
  const { dispatch, effort } = resolveRole("task-reviewer", { ceiling, knob, facts: { classStep: 1 } });
  return [`reviewer-model: ${dispatch ?? "no override"}`, `reviewer-effort: ${effort}`];
}

function review(flags, cwd) {
  const evidenceClass = flags["--class"];
  if (!VALID_EVIDENCE_CLASSES.includes(evidenceClass)) throw new Error(`--class must be one of ${VALID_EVIDENCE_CLASSES.join(", ")}`);
  const round = requireCount(flags, "--round") ?? 1;
  if (round > ROUND_CAP) throw new Error(`the fast path's review is capped at ${ROUND_CAP} rounds`);
  const root = workTreeRoot(cwd);
  const state = readState(root);
  const stage = field(state, "stage");
  const inSession = inSessionRun(state);
  if (stage !== "fast-path" && !inSession) throw new Error(`${STATE_REL} is at stage: ${stage}, not fast-path`);
  if (inSession && !(flags["--lens-review"] && evidenceClass === "convention" && round === 1))
    throw new Error("an in-session run is reviewed with: review --lens-review --class convention");
  requireCheckout(root, state);
  const cut = parseCut(field(state, "branch") ?? "");
  if (!cut) throw new Error(`the branch: row of ${STATE_REL} records no "(cut from <base> at <sha>)"`);

  const cutBase = git(root, "merge-base", cut.sha, "HEAD");
  const head = git(root, "rev-parse", "HEAD");
  const base = diffBase(root, round, cutBase);
  // Round 2's diff is only the fix, so its reviewer also needs what round 1 found. Under --lens-review a round 1
  // whose run devcycle could read took no task reviewer, so there the file may rightly be absent.
  const prior = round === 2 && (!flags["--lens-review"] || existsSync(join(root, findingsFile(1)))) ? findingsFile(1) : null;
  if (prior && !existsSync(join(root, prior))) throw new Error(`${prior} is missing — round 2 checks its findings, so round 1's reviewer has to write it`);
  const files = git(root, "-c", "core.quotePath=false", "diff", "--name-only", cutBase, head).split("\n").filter(Boolean);
  const { reds, gateTask } = inSession ? exitProof(root, cutBase, recordedBranch(state)) : { reds: [] };
  const inherited = reds.map((c) => `${c.name} (${c.noTests ? "no test ran" : `exit ${c.status}`}, ${c.evidence}; on the base ${c.baseEvidence})`).join("; ");
  const deviations = [flags["--deviations"], inherited && `red on the base too, by exit status alone: ${inherited}`].filter(Boolean).join("; ");
  const report = reportText({ root, evidenceClass, files, flags: { ...flags, "--deviations": deviations || undefined }, round, base, head,
    afterRel: inSession ? EXIT_GATE : undefined, inheritedReds: reds.map((c) => c.name) });
  retireFindings(root, recordedBranch(state), round, head);
  mkdirSync(dirname(join(root, REPORT)), { recursive: true });
  atomicWrite(join(root, REPORT), report.text);
  const notes = [];
  for (const [name, script] of REPORT_CHECKS) {
    const task = name === "completeness" && gateTask !== undefined ? ["--task", String(gateTask)] : [];
    const check = spawnSync(process.execPath, [script, REPORT, ...task], { cwd: root, encoding: "utf8" });
    if (check.status === 0) {
      notes.push(...noteLines(check.stdout).map((line) => `report-note: ${line}`));
      continue;
    }
    if (inSession) rmSync(join(root, REPORT), { force: true });
    throw new Error(`${REPORT} failed its ${name} check:\n${(check.stderr || check.stdout).trim()}`);
  }

  if (inherited) return { code: 3, lines: [`report: ${REPORT}`, ...notes,
    `ask: these checks fail on HEAD and on the base alike: ${inherited} — only the exit status was compared, not which failures, ` +
      "so the branch may have added some; close the run with these reds, or fix them first?"] };

  // Under --lens-review the user already answered the risk question, and the lenses are the review. They write no
  // verdict, so a run devcycle cannot read still takes the one task reviewer, whose line is the proof.
  const unread = unrecognisedAfter(root, report.text, REPORT);
  const lens = flags["--lens-review"];
  if (lens && !unread) return { code: 0, lines: [`report: ${REPORT}`, ...notes] };
  const ask = !lens && field(state, "size") === "routine" ? riskQuestion(root, cut.sha) : null;
  if (ask) return { code: 3, lines: [ask] };
  const ifThere = (label, rel) => (existsSync(join(root, rel)) ? [`${label}: ${rel}`] : []);
  return {
    code: 0,
    lines: [
      ...reviewerLines(root, state),
      `diff: git diff ${base} ${head}`,
      ...ifThere("ticket", ".devcycle/ticket.md"),
      `report: ${REPORT}`,
      `evidence: ${report.captures.map((c) => c.rel).join(" ")}`,
      ...ifThere("instructions", ".devcycle/instructions.md"),
      ...(prior ? [`prior-findings: ${prior}`] : []),
      ...(unread ? [`test-proof: ${proofRequest(unread)}`] : []),
      ...notes,
      `findings: ${findingsFile(round)}`,
    ],
  };
}

const statusLine = (status, rounds, residue, carriedTo) =>
  `status: ${status} rounds: ${rounds}/${ROUND_CAP} residue: ${residue ?? "none"} carried-to: ${carriedTo ?? "none"}\n`;

function writeStatus(root, branch, line) {
  const file = join(root, STATUS);
  if (existsSync(file)) {
    if (readFileSync(file, "utf8") === line) return;
    archive(root, branch, STATUS);
  }
  mkdirSync(dirname(file), { recursive: true });
  atomicWrite(file, line);
}

// The one independent review, checked: the round the report was last written for must have accepted.
function requireAccept(root, rounds) {
  const reported = Number(reportField(readIfThere(root, REPORT), "Review round") ?? rounds);
  const file = findingsFile(reported);
  if (reported !== rounds) throw new Error(`--rounds ${rounds} is not the report's review round: ${file} decides a resolved status`);
  const text = readIfThere(root, file);
  const parsed = text === null ? { reason: "absent file" } : parseVerdict(text);
  if (parsed.verdict !== "accept") throw new Error(`resolved needs an accepting ${file} (${parsed.reason ?? `verdict ${parsed.verdict}`})`);
}

// The proof is a line in the reviewer's findings file, so a refusal here is that reviewer's to answer.
function requireTestProof(root, rounds) {
  const problem = testProofProblem(root, readIfThere(root, REPORT) ?? "", readIfThere(root, findingsFile(rounds)) ?? "", REPORT);
  if (problem)
    throw new Error(`resolved needs proof that a test ran: ${problem} — dispatch the task reviewer again for round ${rounds} ` +
      "with this reason and the test-proof: line review printed; on a third such refusal, ask the user");
}

function recordUnreviewed(root, commits, why) {
  const row = `- Unreviewed commits: ${commits} — ${why}`;
  const report = readFileSync(join(root, REPORT), "utf8");
  const earlier = /^- Unreviewed commits: .*$/m;
  atomicWrite(join(root, REPORT), earlier.test(report) ? report.replace(earlier, () => row) : `${report}${row}\n`);
}

// An in-session run leaves the stage change and the stage row to the boundary call it prints. The report's
// inherited reds decide the status: with any it is carried residue, which that call passes on.
function closeInSession(root, state, flags) {
  const status = flags["--status"];
  if (!(["resolved", "exhausted-with-residue"].includes(status) && flags["--rounds"] === "1" && flags["--lens-review"]))
    throw new Error("an in-session run is closed with: close --status resolved --rounds 1 --lens-review");
  requireCheckout(root, state);
  const report = readIfThere(root, REPORT);
  if (reportField(report, "Reviewed head") !== git(root, "rev-parse", "HEAD"))
    throw new Error(`${REPORT} records no exit check of HEAD — run review again`);
  const reds = JSON.parse(reportField(report, "Inherited reds") ?? "[]");
  if (!reds.length && status !== "resolved")
    throw new Error("the exit check of HEAD had no red, so there is no residue: close with --status resolved");
  if (reds.length && !(status === "exhausted-with-residue" && Number(flags["--residue"]) === reds.length))
    throw new Error(`the exit check of HEAD is red on ${reds.join(", ")}, as the base is: close over that only on the user's answer, ` +
      `with --status exhausted-with-residue --residue ${reds.length} --carried-to branch-review`);
  const carriedTo = reds.length ? flags["--carried-to"] : undefined;
  const red = `red on the base too: ${reds.join(", ")}`;
  writeStatus(root, recordedBranch(state), statusLine(status, 1, reds.length || undefined, carriedTo && `${carriedTo} (${red})`));
  const carryOver = `residue ${reds.length} carried to ${carriedTo}, ${red} (exit statuses alone compared), in ${REPORT}`;
  const carried = reds.length ? ` --carry-over '${carryOver.replaceAll("'", "'\\''")}'` : "";
  return { code: 0, lines: [`next: node "${STAGE_BOUNDARY}" --state "${join(root, STATE_REL)}" --completed execution --next branch-review${carried}`] };
}

function close(flags, cwd) {
  const status = flags["--status"];
  if (!STATUSES.includes(status)) throw new Error(`--status must be one of ${STATUSES.join(", ")}`);
  const rounds = requireCount(flags, "--rounds");
  if (rounds === undefined) throw new Error("--rounds is required");
  if (rounds > ROUND_CAP) throw new Error(`the fast path's review is capped at ${ROUND_CAP} rounds`);
  const residue = requireCount(flags, "--residue");
  const carriedTo = flags["--carried-to"];
  if (status === "exhausted-with-residue" && !(residue && carriedTo))
    throw new Error("exhausted-with-residue needs --residue <count> and --carried-to <where>");

  const root = workTreeRoot(cwd);
  const state = readState(root);
  if (inSessionRun(state)) return closeInSession(root, state, flags);
  const stage = field(state, "stage");
  if (stage !== "fast-path" && stage !== "finish") throw new Error(`${STATE_REL} is at stage: ${stage}, not fast-path`);
  const run = field(state, "run");
  const startedAt = field(state, "updated");
  if (!RUN_ID.test(run ?? "") || !startedAt) throw new Error(`${STATE_REL} needs its run: and updated: rows for the stage row`);
  const report = readIfThere(root, REPORT);
  const boundary = { root, run, rounds, residue, carriedTo };
  // Everything up to the stage change is done; a close that died after it still owes the boundary and block.
  if (stage === "finish") {
    const commits = Number.parseInt(reportField(report, "Unreviewed commits") ?? "0", 10);
    return { code: 0, lines: ["already closed: the cycle is at stage: finish", ...boundaryLines({ ...boundary, commits })] };
  }
  // exhausted-unresolved leaves the cycle here, so work in progress may stay uncommitted.
  requireCheckout(root, state, { committed: status !== "exhausted-unresolved" });
  if (status === "resolved") {
    // A lens review has a verdict to hold only where its run also took the task reviewer.
    if (!flags["--lens-review"] || unrecognisedAfter(root, report ?? "", REPORT)) requireAccept(root, rounds);
    requireTestProof(root, rounds);
  }

  const head = reportField(report, "Reviewed head");
  const reviewed = SHA.test(head ?? "") ? head : null;
  if (status === "resolved" && !reviewed) throw new Error(`${REPORT} records no reviewed head — run review first`);
  if (reviewed && git(root, "merge-base", reviewed, "HEAD") !== reviewed)
    throw new Error(`the reviewed head ${reviewed} is no longer an ancestor of HEAD — run review again`);
  // exhausted-unresolved settles nothing yet, so it leaves the report as it is.
  const commits = reviewed && status !== "exhausted-unresolved" ? Number(git(root, "rev-list", "--count", `${reviewed}..HEAD`)) : 0;
  const unreviewed = flags["--unreviewed"];
  if (status === "resolved" && commits && !unreviewed)
    throw new Error(`${commits} commit(s) follow the reviewed head — review them in another round, or pass --unreviewed "<why they change no behaviour>"`);
  if (commits) recordUnreviewed(root, commits, unreviewed ?? `carried to ${carriedTo}`);

  writeStatus(root, recordedBranch(state), statusLine(status, rounds, residue, carriedTo));
  if (status === "exhausted-unresolved")
    return { code: 3, lines: ["ask: the review rounds are spent and nothing carries the residue — decide it, then run close again with the settled status"] };

  appendRunRecordOnce({
    toplevel: gitToplevel(root), run, kind: "stage", matchKeys: ["stage", "startedAt"],
    fields: { stage: "fast-path", startedAt, endedAt: now(), outcome: "complete" },
  });
  const notices = recordFastPathFindings({ root, run, rounds, status, lensReview: Boolean(flags["--lens-review"]) });
  atomicWrite(join(root, STATE_REL), withStateRow(withStateRow(state, "stage", "finish"), "updated", now()));
  return { code: 0, lines: [...notices, ...boundaryLines({ ...boundary, commits })] };
}

// A ready mark records the session's end, so a row at finish means the closed cycle's mark already ran.
function hasEnding(root, run) {
  let found = false;
  eachRecord(recordPath(gitToplevel(root), run), (r) => {
    found ||= r.kind === "session-end" && r.stage === "finish";
  });
  return found;
}

function boundaryLines({ root, run, rounds, residue, carriedTo, commits }) {
  // A failed probe stays: fast-path → finish is a fixed Continue row.
  const { depth, reset } = probeDepth(process.env, root, "finish");
  const clear = ceilingOverrides(reset);
  const statePath = join(root, STATE_REL);
  const ready = () => hasEnding(root, run)
    ? [`lead: ${leadLine({ action: "continue", stage: "finish", rule: "table" })}`]
    : markHandoff({ statePath, state: "ready", action: "continue", completed: "fast-path", rule: "table" }).lines;
  const marks = clear ? [] : [...ready(), ...markHandoff({ statePath, state: "pending" }).lines];
  const lead = marks.find((line) => line.startsWith("lead: "));
  const carryOvers = [
    ...(residue ? [`residue ${residue} carried to ${carriedTo ?? "none"}`] : []),
    ...(commits ? [`${commits} unreviewed commit(s), in ${REPORT}`] : []),
  ];
  const artifacts = [REPORT, STATUS, ...Array.from({ length: rounds }, (_, i) => findingsFile(i + 1))]
    .filter((rel) => existsSync(join(root, rel)));
  return [
    `boundary: ${clear ? "clear" : "continue"}`,
    ...marks,
    ...(clear ? ["next: nothing is marked yet — follow references/handoff.md for this clear, its handoff-mark.mjs --ready call included"] : []),
    "",
    ...(lead ? [lead.slice("lead: ".length), ""] : []),
    ...handoffBlock({ first: "Stage completed: fast-path", artifacts, lessons: "<fill in: N matched / M consulted>",
      carryOvers, depth, action: clear ? "clear" : "continue" }),
  ];
}

const COMMANDS = {
  review: {
    run: review,
    flags: { "--class": "value", "--round": "value", "--narrowing": "value", "--deviations": "value", "--claims": "value", "--on-device": "value", "--lens-review": "none" },
  },
  close: {
    run: close,
    flags: { "--status": "value", "--rounds": "value", "--residue": "value", "--carried-to": "value", "--unreviewed": "value", "--lens-review": "none" },
  },
};
const USAGE = `usage: fast-path.mjs review --class <${VALID_EVIDENCE_CLASSES.join("|")}> [--round <n>] [--narrowing <t>] [--deviations <t>] [--claims <t>] [--on-device <t>] [--lens-review]
       fast-path.mjs close --status <${STATUSES.join("|")}> --rounds <n> [--residue <count>] [--carried-to <where>] [--unreviewed <why>] [--lens-review]`;

function cli([name, ...rest], cwd) {
  if (!Object.hasOwn(COMMANDS, name ?? "")) throw new Error(`unknown call ${JSON.stringify(name ?? null)}\n${USAGE}`);
  const { flags } = parseFlags(rest, COMMANDS[name].flags, { requireValues: "nonEmpty" });
  // Each value lands on one line of the report or the status file, so a line break would forge another.
  for (const [flag, value] of Object.entries(flags))
    if (/[\r\n]/.test(value)) throw new Error(`${flag} must be one line`);
  return COMMANDS[name].run(flags, cwd);
}

if (isMain(import.meta.url, process.argv[1])) {
  try {
    const { code, lines } = cli(process.argv.slice(2), process.cwd());
    for (const line of lines) console.log(line);
    process.exitCode = code;
  } catch (err) {
    console.error(`fast-path: ${err.message}`);
    process.exitCode = 1;
  }
}
