// A guarded devcycle dispatch waiting on a capture in an until/while loop that sleeps can wait forever:
// #385's implementer polled for a marker line an earlier `&&` step's failure meant would never be
// written. The bounded forms are a foreground capture under the Bash tool's own timeout, or a
// background one waited on with capture-evidence.mjs --await, which blocks in Node. A loop that never sleeps is not a wait.
// A `for` loop is bounded by its list or its `((…))` condition; with that condition blank it never ends and counts like
// `while`. A `while` loop whose whole condition is one plain `read` (assignments, `read`, its options and names) ends with
// its input, so it is bounded too, and one fed by a pipe that never ends is left alone. `until read`, `! read` and a
// `read` with a redirection, a pipe or a second command beside it still count.
//
// One left-to-right pass, linear in the command's length (a hook must answer whatever it is fed): a
// word counts as a loop keyword or as `sleep` only in command position and unquoted, comments and
// heredoc bodies are skipped as data (inside `((…))` a `<<` is a shift and opens none), and a `sleep` is a
// poll only inside an open polling loop's own do…done body (or its condition), nested loops tracked on a stack. A sleep spelled by path
// (`/bin/sleep`) or behind a wrapper (`env`, `timeout`, `nohup`…) still counts, and the string a
// `bash -c` or `eval` runs is scanned as a script of its own, to a fixed depth so the work stays linear.
// Like the git guard beside it, this is a backstop for cooperative dispatches, not a shell parser:
// another interpreter's sleep (`python -c time.sleep`, `node -e setTimeout`), a heredoc a shell then
// runs, a function that hides the loop, `case` patterns spelling keywords, a `sudo` prefix and a
// value-taking `bash -O opt -c` are left alone.

import { BASH_TIMEOUT_CEILING_MS } from "../../scripts/platform-limits.mjs";

// Separators end a command, so the next word is in command position again.
const SEPARATORS = new Set([";", "&", "|", "(", ")", "`", "\n"]);
// Reserved words after which the next word is still in command position.
const LEADS_A_COMMAND = new Set(["while", "until", "do", "then", "else", "elif", "if", "!", "{"]);
// Commands that run the command word after their own options and operands.
const WRAPPERS = new Set(["command", "builtin", "exec", "nohup", "time", "env", "timeout", "nice", "eval"]);
// Options that take the next word as their value, per wrapper: `nice -n 5`, `timeout -k 5 -s KILL`.
const OPTION_TAKING_VALUE = { nice: new Set(["-n"]), timeout: new Set(["-k", "-s"]), env: new Set(["-u", "-C"]), exec: new Set(["-a"]) };
const LOOKUP_OPTIONS = new Set(["-v", "-V"]); // `command -v sleep` names a command and runs nothing
const SHELLS = new Set(["bash", "sh", "zsh", "dash"]);
const COMMAND_STRING_FLAG = /^-[A-Za-z]*c$/;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const DURATION = /^\d+(\.\d+)?[smhd]?$/;
const MAX_SCRIPT_DEPTH = 3; // nested `bash -c` strings scanned; each is a disjoint slice, so work stays linear

export function isPollLoop(command) {
  return scanScript(String(command), 0);
}

// Whether the wrapper consumes `word` as its own operand, leaving the command word still to come.
function consumesOperand(wrapper, word) {
  if (wrapper.takesValue) { wrapper.takesValue = false; return true; }
  if (word.startsWith("-")) { wrapper.takesValue = OPTION_TAKING_VALUE[wrapper.name]?.has(word) ?? false; return true; }
  if (wrapper.name === "env") return ASSIGNMENT.test(word);
  if (wrapper.name === "timeout" && !wrapper.hasDuration && DURATION.test(word)) return (wrapper.hasDuration = true);
  return false;
}

// Follows a `while`'s condition while it may still be one plain `read`, and returns null once that is settled:
// the loop stops polling only if `do` comes right after the `read`.
function followCondition(condition, { raw, value, bare, quoted }) {
  if (!condition.read) {
    if (ASSIGNMENT.test(raw)) return condition;
    condition.read = !quoted && value === "read";
    return condition.read ? condition : null;
  }
  if (!condition.ended) return /[<>]/.test(bare) ? null : condition;
  if (!quoted && value === "do") condition.loop.polls = false;
  return null;
}

function scanScript(text, depth) {
  const length = text.length;
  const loops = []; // one frame per open loop: { polls: may wait forever, body: past its `do` }
  let pollingBodies = 0; // open polling frames past their `do`
  let condition = null; // the newest `while`, as { loop, read, ended }, while its condition may be one plain `read`
  let arithmetic = 0; // parentheses open since an unquoted `((`
  let forLoop = null; // the frame of a `for` whose `((` header may come next
  let header = null; // that header, as { loop, depth, semicolons, blank: nothing between the semicolons so far }
  let commandStart = true;
  let wrapper = null; // a wrapper command whose operands are being skipped to reach the command word
  let shellFlags = null; // a `bash`-like word seen; { script } is set once its -c flag is, so the next word is the script
  let heredocs = []; // delimiters whose bodies start after the current line
  let heredocWantsDelimiter = null; // `<<` seen with its delimiter still to come as the next word
  let i = 0;

  const skipHeredocBodies = () => {
    for (const { delimiter, stripTabs } of heredocs) {
      while (i < length) {
        const end = text.indexOf("\n", i);
        const lineEnd = end === -1 ? length : end;
        let line = text.slice(i, lineEnd);
        if (stripTabs) line = line.replace(/^\t+/, "");
        i = lineEnd + 1;
        if (line === delimiter) break;
      }
    }
    heredocs = [];
  };

  // A heredoc's delimiter, glued to its `<<` or `asDelimiter` the next word, ends at an unquoted `<` or `>`.
  const readWord = (asDelimiter) => {
    let value = "";
    let bare = ""; // the word's unquoted characters
    let quoted = false;
    let heredoc = null; // { at: where in `value` the delimiter starts, stripTabs } once an unquoted `<<` is read
    while (i < length) {
      const c = text[i];
      if (c === " " || c === "\t" || SEPARATORS.has(c)) break;
      if ((c === "<" || c === ">") && ((asDelimiter && (value || quoted)) || (heredoc && value.length > heredoc.at))) break;
      if (c === "<" && text[i + 1] === "<" && !arithmetic) {
        const operator = text[i + 2] === "<" ? "<<<" : text[i + 2] === "-" ? "<<-" : "<<";
        value += operator;
        bare += operator;
        i += operator.length;
        if (operator !== "<<<") heredoc = { at: value.length, stripTabs: operator === "<<-" };
      } else if (c === "\\") {
        value += text[i + 1] ?? "";
        quoted = true;
        i += 2;
      } else if (c === "'") {
        const end = text.indexOf("'", i + 1);
        const stop = end === -1 ? length : end;
        value += text.slice(i + 1, stop);
        quoted = true;
        i = stop + 1;
      } else if (c === '"') {
        let j = i + 1;
        while (j < length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
        value += text.slice(i + 1, Math.min(j, length));
        quoted = true;
        i = j + 1;
      } else {
        value += c;
        bare += c;
        i += 1;
      }
    }
    return { value, bare, quoted, heredoc };
  };

  const readHeaderSeparator = (c) => {
    if (arithmetic < header.depth) {
      header = null;
    } else if (c === ";" && arithmetic === header.depth) {
      header.semicolons += 1;
      if (header.semicolons < 2) return;
      if (header.blank && !header.loop.body) header.loop.polls = true;
      header = null;
    } else if (header.semicolons === 1 && c !== "\n") {
      header.blank = false;
    }
  };

  const readSeparator = (c) => {
    if (condition) {
      if (c === "\n") condition.ended ||= condition.read;
      else if (c === ";" && condition.read && !condition.ended) condition.ended = true;
      else condition = null;
    }
    // `((` may also be two subshells, so what it holds is still scanned as commands.
    if (c === "(" && text[i + 1] === "(" && (forLoop || !arithmetic)) {
      arithmetic += 2;
      if (forLoop) header = { loop: forLoop, depth: arithmetic, semicolons: 0, blank: true };
      i += 2;
    } else {
      if (arithmetic) arithmetic += c === "(" ? 1 : c === ")" ? -1 : 0;
      if (header) readHeaderSeparator(c);
      i += 1;
      if (c === "\n") skipHeredocBodies();
    }
    if (c !== "\n") forLoop = null;
  };

  while (i < length) {
    const c = text[i];
    if (c === " " || c === "\t") { i += 1; continue; }
    if (c === "\\" && text[i + 1] === "\n") { i += 2; continue; }
    if (SEPARATORS.has(c)) { readSeparator(c); commandStart = true; wrapper = shellFlags = null; continue; }
    if (c === "#") {
      const end = text.indexOf("\n", i);
      i = end === -1 ? length : end;
      continue;
    }

    const start = i;
    const { value, bare, quoted, heredoc } = readWord(heredocWantsDelimiter !== null);
    forLoop = null;
    if (header?.semicolons === 1) header.blank = false;
    if (condition) condition = followCondition(condition, { raw: text.slice(start, i), value, bare, quoted });
    if (heredocWantsDelimiter) {
      heredocs.push({ delimiter: value, ...heredocWantsDelimiter });
      heredocWantsDelimiter = null;
      continue;
    }
    if (heredoc) {
      const delimiter = value.slice(heredoc.at);
      if (delimiter) heredocs.push({ delimiter, stripTabs: heredoc.stripTabs });
      else heredocWantsDelimiter = { stripTabs: heredoc.stripTabs };
    }
    if (shellFlags) {
      if (shellFlags.script) {
        shellFlags = null;
        if (depth < MAX_SCRIPT_DEPTH && scanScript(value, depth + 1)) return true;
        continue;
      }
      if (COMMAND_STRING_FLAG.test(value)) { shellFlags.script = true; continue; }
      if (/^[-+]/.test(value)) continue;
      shellFlags = null;
    }
    if (wrapper) {
      if (wrapper.name === "eval" && quoted) {
        wrapper = null;
        commandStart = false;
        if (depth < MAX_SCRIPT_DEPTH && scanScript(value, depth + 1)) return true;
        continue;
      }
      if (wrapper.name === "command" && !quoted && LOOKUP_OPTIONS.has(value)) {
        wrapper = null;
        commandStart = false;
        continue;
      }
      if (!quoted && consumesOperand(wrapper, value)) continue;
      wrapper = null;
    }
    if (!commandStart || quoted) { commandStart = false; continue; }

    if (value === "while" || value === "until") {
      loops.push({ polls: true, body: false });
      if (value === "while") condition = { loop: loops.at(-1), read: false, ended: false };
    } else if (value === "for" || value === "select") {
      loops.push({ polls: false, body: false });
      if (value === "for") forLoop = loops.at(-1);
    } else if (value === "do") {
      const loop = loops.at(-1);
      if (loop && !loop.body) {
        loop.body = true;
        if (loop.polls) pollingBodies += 1;
      }
    } else if (value === "done") {
      const loop = loops.pop();
      if (loop?.polls && loop.body) pollingBodies -= 1;
    } else {
      const name = value.slice(value.lastIndexOf("/") + 1);
      const loop = loops.at(-1);
      if (name === "sleep" && (pollingBodies > 0 || (loop?.polls && !loop.body))) return true;
      if (WRAPPERS.has(name)) wrapper = { name, takesValue: false, hasDuration: false };
      else if (SHELLS.has(name)) shellFlags = { script: false };
    }

    commandStart = LEADS_A_COMMAND.has(value) || ASSIGNMENT.test(value) || wrapper !== null;
  }
  return false;
}

export const POLL_DENY_TAIL =
  `poll in an until/while loop that sleeps — run a capture in the foreground with the Bash tool's timeout: ${BASH_TIMEOUT_CEILING_MS}, ` +
  "or in the background and then wait on it with capture-evidence.mjs --await; never poll an evidence file";

// capture-evidence.mjs --await waits only on an implementer's evidence capture, and a reviewer has neither that capture nor Monitor (#542).
export const REVIEWER_POLL_DENY_TAIL =
  `poll in an until/while loop that sleeps — run the command in the foreground with the Bash tool's timeout: ${BASH_TIMEOUT_CEILING_MS}; ` +
  "a command that can outlive that is not re-run: report the check as unverified and name the command";

export function pollDenyTail(agentType) {
  return agentType === "implementer" || agentType === "devcycle:implementer" ? POLL_DENY_TAIL : REVIEWER_POLL_DENY_TAIL;
}
