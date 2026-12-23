// Reads the text of a program or a note a heredoc carries (#677): does it start processes, and which git
// commands does it name. A list of markers, not a parser: hooks/block-destructive-git.mjs decides what
// follows from the answers, and states as a bound that code can assemble either out of pieces.
import { isBuiltin } from "node:module";
import { isGitCommand } from "./read-only-git.mjs";

// The last three: a method or an imported name called `system` (an alias hides the call itself), and the
// Python libraries whose calls run commands.
const STARTS_PROCESSES =
  /\b(?:\w*subprocess\w*|child_process|p?open[23]|popen|posix_spawn|spawn\w*|execSync|execFile\w*|exec[lv]p?e?|execa|pty|runpy|importlib|__import__|IPC|Open3|qx|Kernel)\b|%x\W|(?<![.\w])(?:system|exec|eval|fork)\s*\(|\bos\.(?:system|popen)|(?<![.\w])(?:system|exec)\s+(?:["'(@$]|q[qwx]?[({\[<|\/#!])|^[ \t]*(?:system|exec)\s+<<[~-]?["'`]?\w|\.system\s*\(\s*(?![\s)])|\bimport\b[^\n]{0,200}\bsystem\b|\b(?:import|from)[ \t]+(?:sh|pexpect|plumbum|invoke|fabric|sarge|delegator|envoy)\b/im;
// Case counts for this marker alone: `Function(` builds code, JavaScript's `function (` starts nothing.
const BUILDS_CODE = /(?<![.\w])Function\s*\(/;
// Perl and Ruby hand a script to the program its first line names, a shell included.
const SHEBANG_ELSEWHERE = /^\t*#!(?![^\n]*\b(?:python|node|perl|ruby)[\d.]*(?![\w/-]))/;
// A package that is not Node's own may run commands (zx, shelljs, …), and they cannot all be listed;
// of Node's own, `cluster` forks and `child_process` is a marker above. A package may be named by its
// path into `node_modules`; any other import by path is this project's code.
const IMPORT = /(?:\brequire\s*\(|\bimport(?:\s*\()?|\}\s*from\b|\bexport\s*\*(?:\s*as\s+[\w$]+)?\s*from\b|\bimport\b[^;"'\n]{0,200}\bfrom\b)\s*(["'`])(@[\w.-]+\/[\w./-]+|[A-Za-z][\w./-]*|[\w./@-]*node_modules\/[\w./@-]+)\1/g;
const importsAPackage = (text) => [...text.matchAll(IMPORT)].some(([, , name]) => !isBuiltin(name) || name === "cluster");
/** @param {{backticksRun: boolean}} options whether the language runs a backticked string (Perl, Ruby) */
export const startsProcesses = (text, { backticksRun }) =>
  STARTS_PROCESSES.test(text) || BUILDS_CODE.test(text) || SHEBANG_ELSEWHERE.test(text) || importsAPackage(text) ||
  (backticksRun && text.includes("`"));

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
  const command = after.split(quote ?? "\n")[0].split(/[\n;|&)\]`]/)[0];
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
 * The git commands a text names where a command can start: each as its words after `git`, or null where
 * the words after it are not a git command (a variable, prose). `asCommand` is false for a git in the
 * middle of a sentence.
 * @returns {{words: string[]|null, asCommand: boolean}[]}
 */
export function namedGits(text) {
  return [...text.matchAll(GIT)].map(({ index }) => {
    const end = index + 3 + WINDOW;
    const after = text.slice(index + 3, end);
    const cut = end < text.length;
    const quote = /["'`]/.test(text[index - 1] ?? "") ? text[index - 1] : undefined;
    const words = quote && after.startsWith(quote) ? listedWords(after.slice(1), cut) : commandWords(after, quote, cut);
    const sub = words?.find((word, k) => !word.startsWith("-") && !["-C", "-c", "--git-dir", "--work-tree"].includes(words[k - 1]));
    return { words: isGitCommand(sub) ? words : null, asCommand: startsACommand(text, index) };
  });
}
