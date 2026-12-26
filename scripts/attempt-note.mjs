// Composes the section an implementer's brief ends with after an attempt at its task ended without a
// report (#540, #623): what is uncommitted in the task's files, which captures exist, and what that
// attempt was doing. All of it is read back from disk, so nothing is asked of the attempt that died.
// scripts/task-dispatch.mjs puts the section in the brief.
import { existsSync, readFileSync, statSync } from "node:fs";
import { capturePaths, readCapture } from "./capture-evidence.mjs";
import { unfinishedAttempts } from "./dispatch-health.mjs";
import { fileChanges } from "./gate-paths.mjs";
import { taskEntries, taskFiles } from "./task-ledger.mjs";

export const NOTE_MARKER = "<!-- devcycle:earlier-attempt -->";
export const MESSAGE_MAX = 600;
const LISTED_MAX = 20;
const HEADING = `${NOTE_MARKER}\n## Earlier attempt\n\n`;
// A whole line only: a brief or a quoted message may name the marker in passing.
const MARKER_LINE = new RegExp(`^${NOTE_MARKER}$`, "gm");
// Only withNote writes it: a brief may quote the marker and the heading, so neither shows where a
// section this module appended begins unless the brief also ends with this line.
const END_LINE = "<!-- devcycle:earlier-attempt-end -->";

// `brief` with `note` last, in place of any note it already ends with; a null note only removes.
export function withNote(brief, note) {
  const at = brief.trimEnd().endsWith(`\n${END_LINE}`) ? [...brief.matchAll(MARKER_LINE)].at(-1)?.index : undefined;
  const bare = at === undefined ? brief : brief.slice(0, at).replace(/\n\n$/, "\n");
  return note ? `${bare.replace(/\n*$/, "\n")}\n${note}${END_LINE}\n` : bare;
}

const oneLine = (text) => text.replace(/\s+/g, " ").trim();
const cut = (text) => (text.length > MESSAGE_MAX ? `${text.slice(0, MESSAGE_MAX)}…` : text);

const listed = (items) => [
  ...items.slice(0, LISTED_MAX),
  ...(items.length > LISTED_MAX ? [`and ${items.length - LISTED_MAX} more`] : []),
].map((item) => `  - ${item}`);

const changeItem = ({ path, state, added, removed }) => {
  if (state === "deleted") return `\`${path}\` (deleted)`;
  if (state === "new") return `\`${path}\` (new, ${added} ${added === 1 ? "line" : "lines"})`;
  return `\`${path}\` (+${added} -${removed})`;
};

// The task's uncommitted files; `changes` is null when they cannot be told, and `lines` says why.
function uncommitted(root, ledgerPath, task) {
  const files = taskFiles(ledgerPath, task);
  if (!files) return { changes: null, lines: ["- No plan names this task's files: run `git status` to see what is uncommitted."] };
  let changes;
  try {
    changes = fileChanges(root, files);
  } catch {
    return { changes: null, lines: ["- The uncommitted files could not be listed: run `git status`."] };
  }
  const lines = changes.length
    ? ["- Uncommitted in this task's files:", ...listed(changes.map(changeItem))]
    : ["- Nothing uncommitted in this task's files."];
  return { changes, lines };
}

const writtenSince = (path, since) => existsSync(path) && statSync(path).mtimeMs >= since;

// The phase's captures written since `since`; `exit` is null for one that is unfinished or failed. A
// `.partial` newer than the capture file is a rerun that never ended. An after in that file is left out:
// it ran on older code than the rerun. A before is listed beside it, as the next attempt may rest on it.
// So is a red, which is meant to run on code without the fix: unmentioned, it could be overwritten by one
// retaken over the implementation.
function capturesSince(root, task, phase, since) {
  const { rel, abs } = capturePaths(root, task, phase);
  const partial = `${abs}.partial`;
  let finished = null;
  if (writtenSince(abs, since)) {
    const { status, failure } = readCapture(readFileSync(abs, "utf8"));
    finished = { rel, exit: status, failure, writtenAt: statSync(abs).mtimeMs };
  }
  const rerunDied = writtenSince(partial, since) && !(finished && statSync(partial).mtimeMs <= finished.writtenAt);
  if (!rerunDied) return finished ? [finished] : [];
  const unfinished = { rel: `${rel}.partial`, exit: null };
  return finished && phase !== "after" ? [finished, unfinished] : [unfinished];
}

// A red or after speaks for its own round only; the before is the task's, from its first dispatch on.
// The before's advice matters only over edits: without them it can simply be taken again. `changes` as
// `uncommitted` returns it: files that cannot be told may be edits, so only a known-clean tree drops it.
function captureLines(root, ledgerPath, task, round, changes) {
  const edited = !changes || changes.length > 0;
  const ran = changes ? "ran" : "may have run";
  const sent = taskEntries(ledgerPath, task)
    .filter((e) => e.event === "dispatched" && e.key)
    .map((e) => ({ round: Number(e.key.split("/")[2]), startedAt: Date.parse(e.stamp) }));
  const firstStart = sent[0].startedAt;
  const roundStart = sent.find((s) => s.round === round).startedAt;
  const captures = ["before", "red", "after"].flatMap((phase) =>
    capturesSince(root, task, phase, phase === "before" ? firstStart : roundStart).map((c) => ({ phase, ...c })));
  const before = captures.find((c) => c.phase === "before" && c.exit !== null);
  // Taken before any second attempt, it cannot have run on another attempt's edits.
  const advice = before && before.writtenAt < (sent[1]?.startedAt ?? Infinity)
    ? `: keep it, and do not rerun or \`--await\` it. ${changes ? "Edits are in the tree, so a new before would" : "Edits may be in the tree, so a new before might"} not be a baseline.`
    : ": keep it, but it was taken after an earlier attempt and may have run on edited files. Say so under Deviations.";
  const outcome = ({ exit, failure }) => {
    if (failure !== undefined) return `failed: ${cut(oneLine(failure))}`;
    return exit === null ? "unfinished" : `exit ${exit}`;
  };
  const items = captures.map((c) => `\`${c.rel}\` (${outcome(c)})${edited && c === before ? advice : ""}`);
  const lines = items.length ? ["- Captures:", ...listed(items)] : [];
  if (edited && !before) {
    lines.push(writtenSince(capturePaths(root, task, "before").asked, firstStart)
      ? `- The before was an existing proof of the base: capture it again, which reprints it. If it runs the command instead, it ${ran} on edited files: say so under Deviations.`
      : `- No before capture finished. Capture it now, and say under Deviations that it ${ran} on edited files.`);
  }
  return { found: captures.length > 0, lines };
}

function transcriptLines(transcript) {
  if (!transcript) return ["- Its transcript could not be read."];
  const { endError, pendingCall, lastText } = transcript;
  const lines = [];
  if (endError) lines.push(`- It ended on an API error: ${cut(oneLine(endError))}`);
  if (pendingCall) lines.push(`- Running when it ended: ${pendingCall.summary ? `\`${cut(pendingCall.summary)}\`` : `a ${pendingCall.name} call`}`);
  // Quoted line by line, so no line of it reads as a field of the brief.
  if (lastText) lines.push("- Its last message, unverified:", ...cut(lastText).split(/\r?\n|\r/).map((line) => `  > ${line}`));
  return lines;
}

function compose({ root, ledgerPath, task, env }) {
  const attempts = unfinishedAttempts({ root, ledgerPath, task, env });
  if (!attempts.length) return null;
  // An attempt that died before its first tool call did nothing a next one could be told about.
  const worked = attempts.find((a) => a.transcript?.toolUses > 0);
  const described = worked ?? attempts.find((a) => a.launched === null);
  const { changes, lines: fileLines } = uncommitted(root, ledgerPath, task);
  const captures = captureLines(root, ledgerPath, task, attempts[0].round, changes);
  // Only a tree known to be clean leaves nothing to say.
  if (!worked && changes?.length === 0 && !captures.found) return null;
  const opening = described
    ? `An earlier implementer started this task at ${described.startedAt} and ended without a report.`
    : "Earlier work on this task was never reported.";
  return [
    `${HEADING}${opening} Check what is below against the files, keep what is right, and finish the rest of the brief.`,
    "",
    ...fileLines,
    ...captures.lines,
    ...(described ? transcriptLines(described.transcript) : []),
    "",
  ].join("\n");
}

// The section, or null when no earlier attempt left anything to say. It never blocks a dispatch: what
// cannot be read is said in the section.
export function attemptNote({ root, ledgerPath, task, env = process.env }) {
  try {
    return compose({ root, ledgerPath, task, env });
  } catch (err) {
    return `${HEADING}What an earlier attempt at this task left could not be read (${cut(oneLine(err.message))}): run \`git status\` before changing anything.\n`;
  }
}
