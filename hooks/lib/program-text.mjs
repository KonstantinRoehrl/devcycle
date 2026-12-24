// Reads the text of a program or a note a heredoc carries (#677): does it start processes, and which git
// commands does it name. A reader of imports and marker words, not a parser:
// hooks/block-destructive-git.mjs decides what follows from the answers, and states as a bound that code
// can assemble either out of pieces.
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
const ITEM = /^\s*([\w.]+)(\s+as\s+\w+)?\s*$/;
const LIST = /[^\n;#]*/y;
const LONGEST_LIST = 2000;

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
  const items = list.split(",");
  if (grouped && items.length > 1 && !items.at(-1).trim()) items.pop();
  const allowed = (name) => PYTHON_MODULES.has(name.split(".")[0]) && !/^logging\.config\b/.test(name);
  if (module !== undefined) {
    if (!allowed(module)) return imports(module);
    // `*` brings in the starting names with the rest; `logging` does not export its `config`.
    if (list.trim() === "*") return module === "os" || module === "yaml" ? imports(`${module}.*`) : { starts: false, end: at };
  }
  let bindsOs = false;
  for (const item of items) {
    const [, name, alias] = ITEM.exec(item) ?? [];
    if (name === undefined) return { starts: true, unread: true };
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
    const statement = pythonImport(code, match);
    // In text of no known language, words that are no import statement are prose: a line that starts
    // with `import`, and whatever follows a `;` or `:`.
    if (statement.unread && !language && !fragment && (match[1] === undefined || /^[;:]/.test(match[0]))) continue;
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

const GIT = /(?<![\w.-])git(?![\w-]|\.\w)/g;
// How far a command is read, so that reading a large text stays linear: a hook that times out stops
// nothing. One that runs on further keeps the words read, and ends in a word no read-only reading takes,
// so it is never read as read-only from its first half and still counts as the command it starts as.
const WINDOW = 500;
const UNFINISHED = "--output";
// What may follow the last literal of a list read to its end: its closing bracket, or an item that is no literal.
const LIST_ENDS = /^\s*(?:[\])]|,\s*[A-Za-z_*$.])/;
// The literals of an argument list after "git": `, ["reset", "--hard"`. Stops at the first other item.
function listedWords(after, cut) {
  const words = [];
  const literal = /^\s*,?\s*[[(]?\s*(["'])((?:(?!\1)[^\\\n])*)\1/;
  let rest = after;
  for (let m; (m = literal.exec(rest)); rest = rest.slice(m[0].length)) words.push(m[2]);
  return cut && !LIST_ENDS.test(rest) ? [...words, UNFINISHED] : words;
}
function commandWords(after, quote, cut) {
  const command = after.split(quote ?? "\n")[0].split(SEPARATORS)[0].split(/[)\]`]/)[0];
  const words = command.replace(/["']/g, "").split(/\s+/).filter(Boolean);
  return cut && command.length === after.length ? [...words, UNFINISHED] : words;
}
// Whether only blanks sit between `index` and the start of the text, a line, a command or a quote.
function startsACommand(text, index) {
  let k = index - 1;
  while (k >= 0 && /[^\S\n]/.test(text[k])) k -= 1;
  return k < 0 || /[\n;|&(`"']/.test(text[k]);
}
/**
 * The words after each `git` a text names, whether they are a git command or not. `asCommand` is false
 * for a git in the middle of a sentence.
 * @returns {{words: string[], asCommand: boolean}[]}
 */
export function namedGits(text) {
  return [...text.matchAll(GIT)].map(({ index }) => {
    const end = index + 3 + WINDOW;
    const after = text.slice(index + 3, end);
    const cut = end < text.length;
    const quote = /["'`]/.test(text[index - 1] ?? "") ? text[index - 1] : undefined;
    const words = quote && after.startsWith(quote) ? listedWords(after.slice(1), cut) : commandWords(after, quote, cut);
    return { words, asCommand: startsACommand(text, index) };
  });
}
