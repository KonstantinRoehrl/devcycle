// Shell splitting for scripts, one owner: the segments of a command and the first substitution or
// redirect in it. Callers read what a command runs; this is no sandbox.

// Characters a backslash escapes inside double quotes; before any other it is kept literally.
const DOUBLE_QUOTE_ESCAPES = new Set(['"', "\\", "$", "`"]);

// Splits a shell command into segments of arguments. Quotes, backslash escapes and heredoc bodies are
// honoured, redirections (and their targets) are dropped, and `;`, `|`, `||`, `&&`, `&` and newlines
// separate segments only outside quotes. A `#` that starts a word outside quotes comments out the rest of its
// line, so an apostrophe in a comment opens no quote. A command with an unterminated quote yields no segments.
export function shellSegments(command) {
  const segments = [];
  const heredocs = [];
  let args = [];
  let word = null;
  let skipTarget = false;
  const endWord = () => {
    if (word !== null && skipTarget) skipTarget = false;
    else if (word !== null) args.push(word);
    word = null;
  };
  const endSegment = () => {
    endWord();
    if (args.length) segments.push(args);
    args = [];
  };
  // The index past the line break at i and the body lines of every pending heredoc, each up to its own tag.
  const skipHeredocBodies = (i) => {
    let pos = i + 1;
    for (const { tag, strip } of heredocs.splice(0)) {
      while (pos < command.length) {
        const end = command.indexOf("\n", pos);
        const line = command.slice(pos, end < 0 ? command.length : end);
        pos = end < 0 ? command.length : end + 1;
        if ((strip ? line.replace(/^\t+/, "") : line) === tag) break;
      }
    }
    return pos;
  };
  const readHeredocTag = (from) => {
    let i = from;
    let tag = "";
    for (let quote = null; i < command.length; i += 1) {
      const c = command[i];
      if (quote) {
        if (c === quote) quote = null;
        else tag += c;
      } else if (c === "'" || c === '"') quote = c;
      else if (/[\s;|&<>()]/.test(c)) break;
      else tag += c;
    }
    return { tag, end: i };
  };
  let i = 0;
  while (i < command.length) {
    const ch = command[i];
    if (ch === "#" && word === null) {
      const end = command.indexOf("\n", i);
      i = end < 0 ? command.length : end;
    } else if (ch === "'") {
      const end = command.indexOf("'", i + 1);
      if (end < 0) return [];
      word = (word ?? "") + command.slice(i + 1, end);
      i = end + 1;
    } else if (ch === '"') {
      let text = "";
      i += 1;
      while (i < command.length && command[i] !== '"') {
        if (command[i] === "\\" && DOUBLE_QUOTE_ESCAPES.has(command[i + 1])) i += 1;
        text += command[i];
        i += 1;
      }
      if (i >= command.length) return [];
      word = (word ?? "") + text;
      i += 1;
    } else if (ch === "\\") {
      if (command[i + 1] !== "\n") word = (word ?? "") + (command[i + 1] ?? "");
      i += 2;
    } else if (ch === "\n") {
      endSegment();
      i = skipHeredocBodies(i);
    } else if (ch === ";" || ch === "|" || (ch === "&" && command[i + 1] !== ">")) {
      endSegment();
      while (command[i] === ch) i += 1;
    } else if (ch === "<" || ch === ">" || ch === "&") {
      if (word !== null && /^\d+$/.test(word)) word = null; // the file-descriptor prefix of `2>`
      else endWord();
      if (command.startsWith("<<", i) && command[i + 2] !== "<") {
        const strip = command[i + 2] === "-";
        let from = i + (strip ? 3 : 2);
        while (command[from] === " " || command[from] === "\t") from += 1;
        const { tag, end } = readHeredocTag(from);
        heredocs.push({ tag, strip });
        i = end;
      } else {
        while (command[i] === "<" || command[i] === ">" || command[i] === "&") i += 1;
        skipTarget = true;
      }
    } else if (ch === " " || ch === "\t" || ch === "\r") {
      endWord();
      i += 1;
    } else {
      word = (word ?? "") + ch;
      i += 1;
    }
  }
  endSegment();
  return segments;
}

// Every `$(` or backtick outside single quotes (a double quote does not stop a substitution) and every `>`
// or `<` outside any quotes, in order, each as `{ kind, text }`: `kind` is `$(`, a backtick, `>` or `<`, and
// `text` runs from it to the end of its word (a redirect's target included), so `2>&1` and `> /etc/x` differ.
// Single quotes, double quotes and backslash escapes are honoured; an unterminated single quote ends the scan.
export function shellHazards(command) {
  const hazards = [];
  // A backtick substitution runs to its closing backtick, which is no hazard of its own; returns where to resume.
  const closing = (at) => {
    const end = command.indexOf("`", at + 1);
    return end < 0 ? at : end;
  };
  const note = (kind, at) => {
    let end = at + kind.length;
    if (kind === ">" || kind === "<") while (command[end] === " " || command[end] === "\t") end += 1;
    while (end < command.length && !/\s/.test(command[end])) end += 1;
    hazards.push({ kind, text: command.slice(at, end) });
  };
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (ch === "\\") i += 1;
    else if (ch === "'") {
      const end = command.indexOf("'", i + 1);
      if (end < 0) break;
      i = end;
    } else if (ch === '"') {
      for (i += 1; i < command.length && command[i] !== '"'; i += 1) {
        if (command[i] === "\\" && DOUBLE_QUOTE_ESCAPES.has(command[i + 1])) i += 1;
        else if (command[i] === "`") {
          note("`", i);
          i = closing(i);
        } else if (command[i] === "$" && command[i + 1] === "(") note("$(", i);
      }
    } else if (ch === "`") {
      note("`", i);
      i = closing(i);
    } else if (ch === "$" && command[i + 1] === "(") note("$(", i);
    else if (ch === ">" || ch === "<") note(ch, i);
  }
  return hazards;
}

// The first of `shellHazards`' kinds, else null.
export const firstShellHazard = (command) => shellHazards(command)[0]?.kind ?? null;
