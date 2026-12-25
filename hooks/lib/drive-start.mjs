// Decides whether a Bash command is the unattended driver's own start and whether a state file holds
// the user's opt-in to it, for hooks/devcycle-mod.mjs, which approves that one command and nothing
// else (docs/decisions/README.md, 2026-12-25). Node-free, as that module is.
import { fieldRe, rowField } from "../../scripts/drive-row-core.mjs";
import { field } from "../../scripts/md-field-core.mjs";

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
