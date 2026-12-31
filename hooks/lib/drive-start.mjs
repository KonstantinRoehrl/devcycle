// Decides whether a Bash command is the unattended driver's own start, whether a state file holds
// the user's opt-in to it, and whether an earlier driver's stop still stands in its way, for
// hooks/devcycle-mod.mjs, which approves that one command and nothing else
// (docs/decisions/README.md, 2026-12-25). Node-free, as that module is.
import { nextFor } from "../../scripts/drive-result-core.mjs";
import { fieldRe, rowField } from "../../scripts/drive-row-core.mjs";
import { field } from "../../src/core/pure/md-field-core.mjs";

// The only words a shell takes literally: anything else could expand, chain or redirect.
const WORD = String.raw`(?:"[^"$\x60\\!\p{Cc}]*"|[A-Za-z0-9_./:@,+\-]+)`;
const ONE_COMMAND = new RegExp(`^ *${WORD}(?: +${WORD})* *$`, "u");
const EACH_WORD = new RegExp(WORD, "gu");

export function driveStartState(command, script) {
  if (typeof command !== "string" || !ONE_COMMAND.test(command)) return null;
  const [program, path, ...args] = command.match(EACH_WORD).map((w) => (w.startsWith('"') ? w.slice(1, -1) : w));
  if (program !== "node" || path !== script) return null;
  const flags = new Map();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flags.has(flag)) return null;
    if (flag === "--detach") flags.set(flag, true);
    else if (flag === "--state" || flag === "--plugins") {
      const value = args[++i];
      if (value === undefined || value.startsWith("-")) return null;
      flags.set(flag, value);
    } else return null;
  }
  return flags.size === 3 ? flags.get("--state") : null;
}

// `folder` is where the state file was found: a `root:` row naming any other means the file was not
// written for this checkout. A stopped run keeps its `drive:` row.
export function driveOptedIn(stateText, folder, executionMode) {
  if (field(stateText, "root") !== folder || field(stateText, "stopped") !== null) return false;
  const row = field(stateText, "drive");
  if (row?.split(/\s/)[0] !== "auto") return false;
  const via = rowField(row, "via");
  if (via === "knob") return executionMode === "unattended";
  // rowField answers null for an empty `via=` too, and only a missing one reads as an answer.
  return via === "answer" || !fieldRe("via").test(row);
}

// Written by scripts/hold-answers.mjs and scripts/task-ledger.mjs, which need Node.
export const ANSWERS_REL = ".devcycle/answers.jsonl";
export const LEDGER_REL = ".devcycle/ledger.md";
// The options references/drive.md's questions offer for starting the driver and for not starting it.
export const GO_LABELS = Object.freeze(["Start unattended", "Resume unattended", "Restart unattended"]);
export const DECLINE_LABELS = Object.freeze(["Walk the waves manually", "Leave it stopped"]);

const GO = new RegExp(`^(?:${GO_LABELS.join("|")})(?: \\(Recommended\\))?$`, "u");
const STAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/u;
const DECISION = /^- \[([^\]]+)\] task=(\S+) event=user-decision /gmu;

// What the user last said about starting, in the answers recorded after `since`, and when they
// first answered anything after the last time they declined.
function answersSince(records, since) {
  let answeredAt = null;
  let last = null;
  for (const line of records.split("\n")) {
    if (!line.trim()) continue;
    const { stamp, answers } = JSON.parse(line);
    if (!(stamp > since)) continue;
    const given = Object.values(answers).map(String);
    if (given.some((a) => DECLINE_LABELS.some((label) => a.includes(label)))) {
      last = "decline";
      answeredAt = null;
      continue;
    }
    answeredAt ??= stamp;
    if (given.some((a) => GO.test(a))) last = "go";
  }
  return { answeredAt, last };
}

// Whether the last driver's end forbids a start: the user left it stopped, or it waits on an answer
// they have not given. Each argument is a file's text, null where there is none; text this cannot
// parse throws, which the caller reads as a refusal.
export function stopStands({ result, request, answers, ledger }) {
  if (result === null && request === null) return false;
  const end = result === null ? null : JSON.parse(result);
  const stamps = [];
  if (request !== null) stamps.push(request.trim());
  if (end !== null) stamps.push(end.endedAt ?? end.startedAt);
  if (!stamps.every((stamp) => STAMP.test(stamp))) return true;
  const since = stamps.sort().at(-1);
  const { answeredAt, last } = answersSince(answers ?? "", since);
  if (last === "go") return false;
  // A request on disk is a --stop the driver has not recorded, or could not.
  if (last !== "decline" && request === null && nextFor(end, "execution").next !== "answer-gate") return false;
  // A needs-user question's own options are free text, so it is answered, an earlier decline taken
  // back, once the user answered something and the session then recorded the stopped task's decision.
  const needsUser = request === null && end.outcome === "gate-stop" && end.reason === "needs-user";
  if (!needsUser || answeredAt === null) return true;
  const task = String(end.task ?? "drive");
  return ![...(ledger ?? "").matchAll(DECISION)].some(([, stamp, decided]) => decided === task && stamp >= answeredAt);
}
