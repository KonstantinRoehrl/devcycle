// Reads the text of a program or a note a heredoc carries (#677): does it start processes, and which git
// commands does it name. `namedGits` also reads a whole command line for the guard (#865): which git each
// one named there is, and whether its command ends where the reading stops. A reader of imports, marker
// words and quoting, not a parser: hooks/block-destructive-git.mjs decides what follows from the answers,
// and states as a bound that code can assemble either out of pieces.
import { isBuiltin } from "node:module";

// Shell operators that separate commands; each segment is classified independently. A lone `&` separates
// as `;` does, and `&&` is matched first so a logical AND is never split on its first `&`. A redirection
// operator ends no command (`>&`, `<&`, `&>`, `>|`, `>&|`), unless its `>` or `<` is escaped.
export const SEPARATORS = /&&|\|\||;|(?<!(?<!\\)(?:\\\\)*>&?)\||(?<!(?<!\\)(?:\\\\)*[<>])&(?!>)|\n/;

// The standard modules that run no command a program chooses (`platform` and `uuid` ask fixed system
// tools). A program that imports anything else may start a process.
const PYTHON_MODULES = new Set([
  "__future__", "argparse", "ast", "base64", "bisect", "collections", "contextlib", "copy", "csv", "dataclasses",
  "datetime", "decimal", "difflib", "enum", "fnmatch", "functools", "glob", "gzip", "hashlib", "heapq", "html", "io",
  "itertools", "json", "logging", "math", "operator", "os", "pathlib", "platform", "pprint", "random", "re", "shlex",
  "shutil", "statistics", "string", "struct", "sys", "tempfile", "textwrap", "time", "traceback", "typing",
  "unicodedata", "urllib", "uuid", "warnings", "yaml", "zipfile", "zlib",
]);
const NODE_MODULES = new Set([
  "assert", "assert/strict", "buffer", "crypto", "events", "fs", "fs/promises", "os", "path", "perf_hooks", "process",
  "querystring", "readline", "readline/promises", "stream", "stream/promises", "string_decoder", "test", "timers",
  "timers/promises", "url", "util", "zlib",
]);

// Python's `os` starts processes through these names; the last two reach any of them.
const OS_STARTS = String.raw`(?:system|popen\w*|exec\w*|spawn\w*|posix_spawn\w*|fork\w*|startfile|__dict__|__getattribute__)\b`;
// The names of a listed module that start a process or build code: `logging.config` and PyYAML's unsafe
// loaders make calls out of a document.
const PYTHON_STARTERS = new Map([
  ["os", new RegExp(`^${OS_STARTS}`)], ["logging", /^config$/], ["yaml", /^(?:C?(?:Unsafe)?Loader|unsafe_load(?:_all)?)$/],
]);
const PROCESS_STARTS = String.raw`(?:binding|_linkedBinding|dlopen|execve|mainModule|getBuiltinModule)\b`;
const PROCESS_NAME = new RegExp(String.raw`\b${PROCESS_STARTS}`);
// What builds code, loads a module or starts a process without an import saying so.
const BUILDERS = String.raw`(?:eval|exec|__import__|require|Function)`;
const CALLS = [
  new RegExp(String.raw`\bos\s*\.\s*${OS_STARTS}`),
  /(?<![.\w$])(?:eval|exec|compile|__import__)\s*\(/,
  /(?<![\w$])Function\s*\(/,
  // Handed on under another name: `f = exec`, `map(eval, …)`.
  new RegExp(String.raw`(?:[=(,:\[]|\breturn\b)[ \t]*${BUILDERS}[ \t]*(?=$|[)\],;}])`, "m"),
  /\b__builtins__\b|\bsys\s*\.\s*modules\b/,
  // `process [see #12]` in a note is no subscript.
  new RegExp(String.raw`\bprocess(?:\[|\s+\[(?!\s*[A-Za-z]+[ \t]+[A-Za-z#])|\s*\.\s*${PROCESS_STARTS})`),
  /\b(?:unsafe_load(?:_all)?\s*\(|C?UnsafeLoader\b)|\byaml\s*\.\s*C?Loader\b/,
  // Calls of what an import brought in, which a heredoc appended to a file does not show.
  /(?<![\w$-])(?:spawn|spawnSync|execSync|execFile|execFileSync)\s*\(/,
  /(?<![$-])\b\w*subprocess\w*(?:\s*\.\s*\w+)?\s*\(/,
];
// A shebang hands a script to the program it names.
const SHEBANG_ELSEWHERE = /^\t*#!(?![ \t]*(?:\S*\/)?(?:env[ \t]+(?:(?:-\S+|\w+=\S*)[ \t]+)*(?:\S*\/)?)?(?:python|node)[\d.]*(?![\w./-]))/m;

// Comments and strings are read per language, and where that cannot be done for certain the text is judged
// whole. `keepStrings` leaves the strings in; comments go either way.
const blank = (part) => part.replace(/[^\n]/g, " ");
const PYTHON_TOKEN = /#[^\n]*|"""[^"\\]*(?:(?:\\[\s\S]|"(?!""))[^"\\]*)*"""|'''[^'\\]*(?:(?:\\[\s\S]|'(?!''))[^'\\]*)*'''|"[^"\\\n]*(?:\\[\s\S][^"\\\n]*)*"|'[^'\\\n]*(?:\\[\s\S][^'\\\n]*)*'|["']/g;
// A JavaScript `/` outside a comment may start a regex that holds a quote, and a template may hold code.
const NODE_TOKEN = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"[^"\\\n]*(?:\\[\s\S][^"\\\n]*)*"|'[^'\\\n]*(?:\\[\s\S][^'\\\n]*)*'|`[^`\\]*(?:\\[\s\S][^`\\]*)*`|["'`/]/g;
// An f-string runs what its braces hold; unbalanced braces mean a nested quote cut it short.
const isFString = (text, at) => /(?:^|\W)[rR]?[fFtT][rR]?$/.test(text.slice(Math.max(0, at - 3), at));
function cutShort(part) {
  const braces = part.replace(/\{\{|\}\}/g, "");
  return braces.split("{").length !== braces.split("}").length;
}
function masked(text, token, keepStrings, codeInside) {
  let out = "";
  let from = 0;
  for (const match of text.matchAll(token)) {
    const [part] = match;
    const comment = part[0] === "#" || part.startsWith("//") || part.startsWith("/*");
    if (!comment && part.length === 1) return null; // a quote left open, or a `/` that is no comment
    let kept = part;
    if (comment) kept = blank(part);
    else {
      const inside = codeInside(part, match.index);
      if (inside === null) return null;
      const quote = part.startsWith('"""') || part.startsWith("'''") ? 3 : 1;
      if (!inside && !keepStrings) kept = part.slice(0, quote) + blank(part.slice(quote, -quote)) + part.slice(-quote);
    }
    out += text.slice(from, match.index) + kept;
    from = match.index + part.length;
  }
  return out + text.slice(from);
}
const codeOf = {
  python: (text, keepStrings) => masked(text, PYTHON_TOKEN, keepStrings, (part, at) => (!isFString(text, at) ? false : cutShort(part) ? null : true)),
  node: (text, keepStrings) => masked(text, NODE_TOKEN, keepStrings, (part) => (part[0] === "`" && part.includes("${") ? null : false)),
};

// JavaScript's `import … from "m"`, `export … from "m"` and `import "m"`, after the keyword.
const FROM_STRING = /[ \t\n]{0,80}(?:(?:type[ \t\n]{1,80})?(?:[\w$]{1,80}[ \t\n]{0,80},?[ \t\n]{0,80})?(?:\*(?:[ \t\n]{1,80}as[ \t\n]{1,80}[\w$]{1,80})?|\{[^{}()]{0,2000}\})?[ \t\n]{0,80}from[ \t\n]{0,80})?(["'])([^"'\n]*)\1/y;
const KEYWORD = /(?<![.\w$])(?:import\b(?![ \t]*[(.])|export\b(?=[ \t\n]*(?:type[ \t\n]+)?[*{]))/g;
// `import("m")` and `require("m")`, whose name must be one plain string.
const LOAD = /(?<![\w$])(?:require|import)\s*\(/g;
// Python's `from m import (`, which holds no such name.
const AFTER_FROM = /(?:^|\W)from[ \t]+[\w.]+[ \t]+$/;
const PLAIN_NAME = /\s*(["'`])([^"'`$\\\n]*)\1\s*[,)]/y;
// Where the language is unknown, what follows may be prose (`the import (see above)`): only an
// expression right behind the word is a call.
const EXPRESSION = /\s*(?:["'`$([]|[\w$.]*[ \t]*[)([+,])/y;
// Python's statements, at a statement's start; in a fragment of a command line, anywhere.
const PYTHON_IMPORT = /(?:^|[;:])[ \t]*(?:from[ \t]+([\w.]+)[ \t]+)?import\b[ \t]*/gm;
const FRAGMENT_IMPORT = /(?<![\w.])(?:from[ \t]+([\w.]+)[ \t]+)?import\b[ \t]*/g;
const ITEM = /^\s*(\w+(?:\.\w+)*)(\s+as\s+\w+)?\s*$/;
// A name with another word or a colon behind it: no statement takes it, whatever completes the line.
const NO_IMPORT = /^\s*\w+(?:\.\w+)*(?:[ \t]*:|[ \t]+(?!as\b)[A-Za-z_])/;
const LONGEST_LIST = 2000;
const LIST = new RegExp(String.raw`[^\n;#]{0,${LONGEST_LIST}}`, "y");

// What only prose says in a body of no known language: builders listed in brackets behind a word or a
// code span, and a plain word before `process[`, which no JavaScript statement has. `x = (eval, exec)`,
// `map(eval, rows)`, `for f in (eval, exec):` and `process[name]` stay code.
const BUILDER_LIST = new RegExp(String.raw`((?<![\w$])[A-Za-z]+|\x60)([ \t]+\(${BUILDERS}(?:,[ \t]*${BUILDERS})*\)(?![ \t]*(?:[(\[:]|\.\w)))`, "g");
const WORD_BEFORE_PROCESS = /((?<![\w$.])[A-Za-z]+[ \t]+)(process)(?=[ \t]*\[)/g;
// The words behind which `process` and its bracket are still JavaScript, and those behind which a
// bracket is still an expression.
const JS_WORDS = ["await", "case", "const", "delete", "do", "else", "in", "instanceof", "let", "new", "of", "return", "throw", "typeof", "var", "void", "yield"];
const BEFORE_PROCESS = new Set(JS_WORDS);
const BEFORE_A_BRACKET = new Set([...JS_WORDS, "and", "assert", "elif", "if", "lambda", "not", "or", "while", "with"]);
const withoutProse = (text) => text
  .replace(BUILDER_LIST, (found, before, list) => (BEFORE_A_BRACKET.has(before) ? found : before + blank(list)))
  .replace(WORD_BEFORE_PROCESS, (found, word, name) => (BEFORE_PROCESS.has(word.trim()) ? found : word + blank(name)));

// Behind a `:` Python takes a statement only where the line heads a compound statement, or closes a
// bracket an earlier line opened.
const HEADER = /^[ \t]*(?:async[ \t]+)?(?:if|elif|else|try|except|finally|for|while|with|def|class|match|case)\b|^[^([{]*[)\]}]/;
const LONGEST_HEADER = 200;
function followsAHeader(code, at) {
  const before = code.slice(Math.max(0, at - LONGEST_HEADER), at);
  const start = before.lastIndexOf("\n");
  // A line longer than is read is judged as code.
  return (start === -1 && at > LONGEST_HEADER) || HEADER.test(before.slice(start + 1));
}

const stickyAt = (pattern, text, at) => {
  pattern.lastIndex = at;
  return pattern.exec(text);
};
// A package may run commands and they cannot all be listed, and a path into `node_modules` names one.
// Any other path is this project's own code, taken as starting nothing (a bound the hook states).
const isProjectFile = (name) => /^(?:\.{1,2}\/|\/)/.test(name) && !name.includes("node_modules");
const nodeModuleStarts = (name) => !isProjectFile(name) && !(isBuiltin(name) && NODE_MODULES.has(name.replace(/^node:/, "")));

// Reads one Python import statement: whether it starts processes, where it ends, whether it binds `os`.
function pythonImport(code, match) {
  const [statement, module] = match;
  let at = match.index + statement.length;
  const grouped = code[at] === "(";
  let list;
  const imports = (name) => ({ starts: true, cause: `the import of \`${name}\`` });
  if (grouped) {
    const close = code.slice(at, at + LONGEST_LIST).indexOf(")");
    if (close === -1) return { starts: true, unread: true };
    list = code.slice(at + 1, at + close).replace(/#[^\n]*/g, "");
    at += close + 1;
  } else {
    list = stickyAt(LIST, code, at)[0];
    at += list.length;
  }
  if (grouped && module === undefined) return { starts: true, unread: true };
  // No name at all is no import: Python runs nothing of a file that says so.
  if (!grouped && !list.trim()) return { starts: false, end: at };
  const star = module !== undefined && list.trim() === "*";
  const items = star ? [] : list.split(",");
  if (grouped && items.length > 1 && !items.at(-1).trim()) items.pop();
  // The whole list is read before any name of it counts: one item that is no module name makes it no
  // statement. A list longer than is read ends in half a word, which says nothing by itself.
  const cut = !grouped && list.length === LONGEST_LIST;
  if (items.some((item, k) => !ITEM.test(item) && !(cut && k === items.length - 1 && !NO_IMPORT.test(item))))
    return { starts: true, unread: true, noStatement: !grouped && items.some((item) => NO_IMPORT.test(item)) };
  if (cut) return { starts: true, cause: "an import list too long to read" };
  const allowed = (name) => PYTHON_MODULES.has(name.split(".")[0]) && !/^logging\.config\b/.test(name);
  if (module !== undefined) {
    if (!allowed(module)) return imports(module);
    // `*` brings in the starting names with the rest; `logging` does not export its `config`.
    if (star) return module === "os" || module === "yaml" ? imports(`${module}.*`) : { starts: false, end: at };
  }
  let bindsOs = false;
  for (const item of items) {
    const [, name, alias] = ITEM.exec(item);
    if (PYTHON_STARTERS.get(module)?.test(name)) return imports(`${module}.${name}`);
    if (module !== undefined) continue;
    if (!allowed(name) || (name === "os" && alias)) return imports(alias ? item.trim() : name);
    bindsOs ||= name === "os" || name.startsWith("os.");
  }
  return { starts: false, end: at, bindsOs };
}

/**
 * What in a program may start a process, in words for a denial, or null: it imports something that is not
 * on the lists above, or calls what starts one without an import. An import that cannot be read counts.
 * @param {object} [options]
 * @param {"python"|"node"} [options.language] the language the text is known to be a program of
 * @param {boolean} [options.stringsAreData] nothing else can run what the program writes, so a string holds no code
 * @param {boolean} [options.fragment] text of a command line, where an import may start anywhere
 * @returns {string|null}
 */
export function processCause(text, { language, stringsAreData = false, fragment = false } = {}) {
  if (SHEBANG_ELSEWHERE.test(text)) return "a shebang naming another program";
  let code = (codeOf[language]?.(text, !stringsAreData) ?? text).replace(/\\\n/g, "  ");
  // `echo` and `printf` may write a line break for a `\n` and a tab for a `\t`.
  if (fragment) code = code.replace(/\\[nt]/g, (escape) => (escape === "\\n" ? " \n" : "  "));
  // A body of no known language may be a report.
  const mayBeProse = !language && !fragment;
  if (mayBeProse) code = withoutProse(code);
  for (const call of CALLS) {
    const found = call.exec(code);
    if (found) return `\`${found[0].replace(/^[\s=(,:[]+|[\s([]+$/g, "")}\``;
  }
  const unreadLoad = "a load of a module whose name is not one plain string";
  const imported = [];
  if (language !== "python") {
    for (const { index, 0: opening } of code.matchAll(LOAD)) {
      if (AFTER_FROM.test(code.slice(Math.max(0, index - 200), index))) continue;
      const name = stickyAt(PLAIN_NAME, text, index + opening.length)?.[2];
      if (name !== undefined) imported.push(name);
      else if (language === "node" || (!/\s\($/.test(opening) && stickyAt(EXPRESSION, text, index + opening.length))) return unreadLoad;
    }
  }
  // The `import` words JavaScript's form has read, which Python's must not read again.
  const read = new Set();
  if (language !== "python") {
    for (const { index, 0: keyword } of code.matchAll(KEYWORD)) {
      const name = stickyAt(FROM_STRING, text, index + keyword.length)?.[2];
      if (name === undefined) continue;
      imported.push(name);
      read.add(index);
    }
  }
  const starter = imported.find(nodeModuleStarts);
  if (starter !== undefined) return `the import of \`${starter}\``;
  // `process` itself starts none; these names of it do, however they are brought in.
  const taken = imported.some((name) => /^(?:node:)?process$/.test(name)) && PROCESS_NAME.exec(code);
  if (taken) return `\`${taken[0]}\` from \`process\``;
  // What this program writes it may then import, so its strings are no longer only data.
  if (stringsAreData && codeOf[language] && imported.some(isProjectFile)) return processCause(text, { language, fragment });
  // node:test's `run` starts a process for each test file.
  if (imported.includes("node:test") && /\.\s*run\b|\{[^{}]{0,200}\brun\b[^{}]{0,200}\}|\*\s*as\b/.test(code)) return "`run` from `node:test`";
  let bindsOs = false;
  const statements = [];
  for (const match of code.matchAll(fragment ? FRAGMENT_IMPORT : PYTHON_IMPORT)) {
    const keyword = match.index + match[0].lastIndexOf("import");
    if (read.has(keyword) || (match[1] === undefined && /^[ \t]*[(.]/.test(code.slice(keyword + 6, keyword + 8)))) continue;
    if (mayBeProse && match[0].startsWith(":") && !followsAHeader(code, match.index)) continue;
    const statement = pythonImport(code, match);
    // In text of no known language, words that are no import statement are prose: a line that starts
    // with `import`, and whatever follows a `;` or `:`. In a fragment of the command line, which the shell
    // or `printf` may still complete, only words that no statement takes are.
    if (statement.unread && !language && (fragment ? statement.noStatement : match[1] === undefined || /^[;:]/.test(match[0]))) continue;
    if (statement.starts) return statement.cause ?? "an import the guard cannot read";
    statements.push([match.index, statement.end]);
    bindsOs ||= statement.bindsOs;
  }
  if (!bindsOs) return null;
  // Every other use of an imported `os` is `os.<name>`: handed on whole, it may start anything.
  let rest = "";
  let from = 0;
  for (const [start, end] of statements) {
    rest += code.slice(from, start);
    from = Math.max(from, end);
  }
  return /(?<![.\w/-])os\b(?![ \t]*\.\s*\w)/.test(rest + code.slice(from)) ? "`os` handed on whole" : null;
}

/** Whether a program may start a process: `processCause` names what in it does. */
export const startsProcesses = (text, options) => processCause(text, options) !== null;

// `git` written out, as the default of a `${NAME-…}` too: there the `-` in front of it is no part of a name. Behind
// bash's `${!NAME-…}` or zsh's `${=NAME-…}` it is not found.
const GIT = /(?<![\w.])(?<!(?<!\$\{(?:\w+|[@*])(?:\[[^\]\n]*\])?:?)-)git(?![\w-]|\.\w)/g;
// How far a command is read, so that reading a large text stays linear: a hook that times out stops
// nothing. One that runs on further keeps the words read, and ends in a word no read-only reading takes,
// so it is never read as read-only from its first half and still counts as the command it starts as.
const WINDOW = 500;
const UNFINISHED = "--output";
// What may follow the last literal of a list read to its end: its closing bracket, or an item that is no literal.
const LIST_ENDS = /^\s*(?:[\])]|,\s*[A-Za-z_*$.])/;
// The literals of an argument list after "git": `, ["reset", "--hard"`. Stops at the first other item. A list was read
// `whole` only where it closes there and commas part every item, which no shell reads as a git's words.
function listedWords(after, cut) {
  const words = [];
  const literal = /^\s*(,?)\s*[[(]?\s*(["'])((?:(?!\2)[^\\\n])*)\2/;
  let rest = after;
  let parted = true;
  for (let m; (m = literal.exec(rest)); rest = rest.slice(m[0].length)) {
    words.push(m[3]);
    parted &&= m[1] === ",";
  }
  const whole = parted && /^\s*[)\]]/.test(rest);
  return { words: cut && !LIST_ENDS.test(rest) ? [...words, UNFINISHED] : words, whole };
}
// A command typed as a string, up to what may end it: `command` is the text the words were read from.
function commandWords(after, quote, cut) {
  const command = after.split(quote ?? "\n")[0].split(SEPARATORS)[0].split(/[)\]`]/)[0];
  const words = command.replace(/["']/g, "").split(/\s+/).filter(Boolean);
  return { words: cut && command.length === after.length ? [...words, UNFINISHED] : words, command };
}
// A run of `plain` characters with any number of `special` parts in it, written so that a long text is read once.
const runOf = (plain, special) => `${plain}*(?:(?:${special})${plain}*)*`;
// A quoted string whose quotes of the other kind pair inside it: it leaves the quoting as it found it, also one level
// up, where its own quotes may close a string.
const quotedString = (plain, special) => ['"', "'"].map((quote) => {
  const other = quote === '"' ? "'" : '"';
  return `${quote}${runOf(plain, `${special}|${other}${runOf(plain, special)}${other}`)}${quote}`;
}).join("|");
// What a command that ends where it was read is written of: plain characters and redirections, `$name` and `${name}`,
// the `@{…}` and `^{…}` of a revision, and quoted strings with no escaped quote, a `$'…'` with no escape at all.
// Anything else may make the command go on behind the words, spell one, or pair differently a quoting level up.
const NAMED_VALUE = String.raw`\$(?:\{[=#]*\w+\}|[=#]*\w+(?!\w)|[@*?$!-]|#(?![\w=#]))`;
const IN_QUOTES = String.raw`\\[^'"\\\n]|${NAMED_VALUE}|\$(?![({\[\w@*?$!#=~^+-])`;
const QUOTED_WORD = quotedString(String.raw`[^'"\`\\$\n]`, IN_QUOTES);
const WRITTEN_OUT = new RegExp(String.raw`^(?:[\w \t./=:,+%@^~*?!#<>&|-]|[@^]\{[\w./-]*\}|\$'[^'"\`\\$\n]*'|${QUOTED_WORD}|${NAMED_VALUE})*$`);
// Behind the quote that cut a reading only a real end may follow: anything else is still part of the command.
const AFTER_A_QUOTE = new RegExp(String.raw`[ \t]*(?:$|\)|${SEPARATORS.source})`, "y");
// Where the line break in front of each line of one word stands, by that word as it is written and, behind a tab, as it
// closes a `<<-` body, which alone may be indented.
function closingLines(text) {
  const lines = new Map();
  const add = (key, index) => {
    if (!lines.has(key)) lines.set(key, []);
    lines.get(key).push(index);
  };
  for (const { 1: tabs, 2: word, index } of text.matchAll(/\n(\t*)([\w.-]+)(?![^\n])/g)) {
    if (!tabs) add(word, index);
    add(`\t${word}`, index);
  }
  for (const list of lines.values()) list.reverse();
  return lines;
}
const WORD_MARKS = /\\[\s\S]|\$\{|\$\(|(?<=[\w\]]\+?)=\(|(?<!<)<<(?!<)|[()}'"`#\n]/g;
// Behind a `<<`: its `-` and the whole delimiter word, which the shell reads with its quotes and backslashes taken off.
const DELIMITER = /(-?)[ \t]*((?:\\.|'[^'\n]*'|"[^"\n]*"|[^ \t\n;&|<>()'"\\])+)/y;
// How the shell stands at a position of a text, read once from its start, so positions are asked in ascending order.
//   opensAQuote — a quoted string opens right in front of it.
//   inBackticks — a backtick is open there, and every one before it paired on its own line with nothing escaped or
//                 left open inside, behind which nothing is certain.
//   held        — the words read there may not be the command's: in a `${…}` or an array's `(…)`, where a line break or
//                 a separator may end no command; in any other quoted string, which only whatever is handed it runs (a
//                 substitution in one holds commands again); and in a heredoc a substitution reads, which it may print
//                 to be kept and run with other words.
// A heredoc's body is quoted by itself; elsewhere a quote that never closes holds the rest. An arithmetic shift is taken
// for a `<<` that opens a heredoc, so a quote opened behind it is forgotten at a line that reads like its delimiter
// (an accepted hole, docs/known-issues.md § Git guard).
function shellStates(text) {
  const frames = [];
  // `backtick`: where among the frames the open backtick is. It ends at the next one, whatever was opened inside it.
  const open = (close, held, ansi = false, substitution = false) =>
    frames.push({ close, held, ansi, substitution, at: mark.index, backtick: close === "`" ? frames.length : frames.at(-1)?.backtick });
  const marks = text.matchAll(WORD_MARKS);
  let mark = marks.next().value;
  let comment = 0; // where the comment last met ends
  let printed = 0; // where the last heredoc a substitution reads ends
  let unpaired = false; // whether a backtick did not pair on its own terms
  const ahead = []; // where each body that a line names ends, in order
  let body = null; // the body being read: where it ends, and what was open in front of it
  let closing = null; // every line that may close a heredoc, by what it says, the last one first
  const endOfBody = (delimiter, from) => {
    closing ??= closingLines(text);
    const ends = closing.get(delimiter) ?? [];
    while (ends.at(-1) < from) ends.pop();
    return ends.at(-1) ?? null;
  };
  return (at) => {
    for (; mark && mark.index < at; mark = marks.next().value) {
      const { 0: found, index } = mark;
      const { close, held = false, ansi, backtick } = frames.at(-1) ?? {};
      if (backtick !== undefined && /^(?:\\['"`\n]|\n)$/.test(found)) unpaired = true;
      if (body && index >= body.end) {
        frames.splice(0, frames.length, ...body.outer);
        body = null;
      }
      if (!body && ahead.length && found === "\n") {
        body = { end: ahead.shift(), outer: frames.splice(0) };
        continue;
      }
      if (index < comment) continue;
      if (found[0] === "\\") {
        // Between single quotes a backslash is an ordinary character, unless `$` stands in front of the opening one.
        if (found === "\\'" && close === "'" && !ansi) frames.pop();
      } else if (found === "`" && backtick !== undefined) {
        unpaired ||= frames.length > backtick + 1;
        frames.length = backtick;
      } else if (found === close) frames.pop();
      else if (close === "'" || found === "\n") continue;
      else if (found === "$(") open(")", false, false, true);
      else if (found === "`") open("`", false);
      else if (found === "${") open("}", true);
      else if (found === "<<") {
        // Named in a string it opens nothing, and a body that was taken out has no closing line.
        if (close === '"' || close === "'") continue;
        const [, tabs, word] = stickyAt(DELIMITER, text, index + 2) ?? [];
        // A line's second body starts behind its first.
        const ends = word && endOfBody(`${tabs && "\t"}${word.replace(/\\(.)|["']/g, "$1")}`, ahead.length ? ahead.at(-1) + 1 : index);
        if (!ends) continue;
        if (backtick !== undefined || frames.some((frame) => frame.substitution)) printed = Math.max(printed, ends);
        if (!body) ahead.push(ends);
      } else if (close === '"') continue;
      else if (found === "#") {
        // Behind an escaped blank or operator a `#` is part of a word.
        if (/[^ \t\n;&|()]/.test(text[index - 1] ?? "") || text[index - 2] === "\\") continue;
        const newline = text.indexOf("\n", index);
        comment = newline === -1 ? text.length : newline;
        // Inside backticks a comment ends with them.
        const end = backtick === undefined ? -1 : text.slice(index, comment).indexOf("`");
        if (end !== -1) comment = index + end;
      } else if (found === "=(") open(")", true);
      else if (found === "(") open(")", held);
      else if (found === '"' || found === "'") open(found, held, text[index - 1] === "$");
    }
    const top = frames.at(-1);
    const quoted = top?.close === '"' || top?.close === "'";
    const opensAQuote = quoted && top.at === at - 1;
    return {
      opensAQuote,
      inBackticks: !unpaired && top?.backtick !== undefined,
      held: at < printed || Boolean(top?.held) || (quoted && !opensAQuote),
    };
  };
}
// The index of the last character in front of `index` that is no blank.
function beforeBlanks(text, index) {
  let k = index - 1;
  while (k >= 0 && /[ \t]/.test(text[k])) k -= 1;
  return k;
}
// A quote in front of a git, blanks aside, that does not itself start a command: what it holds is a command's argument or
// a value, which may be printed or kept and run with words from elsewhere (`$(echo 'git branch') x`, `x=' git branch'`).
// Only a separator the shell reads starts one: an escaped one is part of a word, and a backtick there closes a
// substitution.
function isHandedOn(text, index) {
  const quote = beforeBlanks(text, index);
  if (!/["']/.test(text[quote] ?? "")) return false;
  const before = beforeBlanks(text, quote);
  return before >= 0 && (!/[\n;|&(]/.test(text[before]) || text[before - 1] === "\\");
}
// Whether only blanks sit between `index` and the start of the text, a line, a command or a quote.
function startsACommand(text, index) {
  let k = index - 1;
  while (k >= 0 && /[^\S\n]/.test(text[k])) k -= 1;
  return k < 0 || /[\n;|&(`"']/.test(text[k]);
}
/**
 * The words after each `git` a text names, whether they are a git command or not. `asCommand` is false
 * for a git in the middle of a sentence, and `whole` is false where more words of the command may follow the ones read.
 * @returns {{words: string[], whole: boolean, asCommand: boolean}[]}
 */
export function namedGits(text) {
  const stateAt = shellStates(text);
  return Array.from(text.matchAll(GIT), ({ index }) => {
    const end = index + 3 + WINDOW;
    const after = text.slice(index + 3, end);
    const cut = end < text.length;
    const quote = /["'`]/.test(text[index - 1] ?? "") ? text[index - 1] : undefined;
    const listed = quote && after.startsWith(quote);
    const read = listed ? listedWords(after.slice(1), cut) : commandWords(after, quote, cut);
    const state = stateAt(index);
    // Whether the shell's command ends at the character that cut the reading. A `]` is an ordinary character to it, and
    // a `)`, a separator and a line end are operators.
    const endsThere = (command) => {
      const stop = after[command.length];
      if (stop === undefined) return !cut;
      if (stop === "`") return state.inBackticks;
      // Read in the whole text: the quote may be the last character of the window.
      if (stop === quote) return state.opensAQuote && stickyAt(AFTER_A_QUOTE, text, index + 3 + command.length + 1) !== null;
      return stop !== "]";
    };
    const whole = (read.whole ?? (WRITTEN_OUT.test(read.command) && endsThere(read.command) && !isHandedOn(text, index))) && !state.held;
    return { words: read.words, whole, asCommand: startsACommand(text, index) };
  });
}
