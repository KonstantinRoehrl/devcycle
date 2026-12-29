// What a plan task's own text says it takes away, for blast-radius-check's gate: the exports it removes,
// the text it replaces, the SQL objects its migration touches and the files it moves. The readers of a
// task's block answer from the words alone, so a change the plan never names is not seen. A `Red if`
// line describes breakage on purpose and is never read (references/plan-task-format.md).
import { basename, dirname, extname } from "node:path";
import { scriptLiterals } from "./citation-grammar.mjs";
import { SOURCE_EXTENSIONS } from "./hygiene-scanners.mjs";
import { createdFiles, filesFieldValue, isRedIfForm, isTestPath, lineFences, normalizeFileToken, testFiles } from "./task-files.mjs";

const lines = (block) => {
  const fences = lineFences(block);
  return block.split("\n").map((text, i) => ({ text, fence: fences[i] })).filter(({ text }) => !isRedIfForm(text));
};
const prose = (block) => lines(block).filter(({ fence }) => !fence).map(({ text }) => text);

// Present tense only: "removed by Task 2" tells what another task did.
const REMOVAL_VERB_RE = /(?<![\w-])(?:delet(?:e|es|ing)|remov(?:e|es|ing)|drop(?:s|ping)?|renam(?:e|es|ing)|retir(?:e|es|ing))(?![\w-])/i;
// "do not delete", "without removing", "never delete x or rename": what stays. Matched against the text before a verb.
const NEGATION = "(?:\\bnot|n['’]t|\\bnever|\\bcannot|\\bwithout|\\brather than|\\binstead of)";
// A negation and the filler words that may stand between it and its verb; `gap` is what separates the words.
export const negatedLead = (gap) => `${NEGATION}(?:${gap}+(?:yet|also|ever|first|just|simply|actually|to|be|have|need|try))*`;
const NEGATED_RE = new RegExp(`${negatedLead("\\s")}\\s*$|${NEGATION}\\b[^,]*\\b(?:or|nor)\\s*$`, "i");
const SYMBOL_SPAN_RE = /`([A-Za-z_$][\w$]*)(?:\([^`]*\))?`/g;

// The whole of a plain imperative step: "In `a.mjs`, delete the `x` helper and `y` from `b.mjs`."
const NAME = "`[A-Za-z_$][\\w$]*(?:\\([^`]*\\))?`";
const ITEM = `(?:(?:the|both)\\s+)?${NAME}(?:\\s+(?:function|helper|constant|class|method|export|type))?`;
const JOIN = "(?:\\s*,\\s*(?:and\\s+)?|\\s+and\\s+)";
const PATHS = `\`[^\`\\s]+\`(?:${JOIN}\`[^\`\\s]+\`)*`;
const IMPERATIVE_RE = new RegExp(
  `^(?:[Ii]n\\s+(?<before>${PATHS})\\s*,\\s*)?(?:[Dd]elete|[Rr]emove|[Dd]rop|[Rr]ename|[Rr]etire)\\s+` +
    `(?<names>${ITEM}(?:${JOIN}${ITEM})*)(?:\\s+to\\s+${NAME})?(?:\\s+(?:from|in)\\s+(?<after>${PATHS}))?[.;!]*$`);
// The list, checkbox, heading and "Step 3:" marks a line opens with.
const STEP_MARKS_RE = /^\s*(?:(?:[-*+]|\d+\.|#+)\s+)*(?:\[[ xX]\]\s*)?(?:(?:Step|Task)\s+\d+\s*:\s*)?/;

const sourcePath = (span) => {
  const path = normalizeFileToken(span)?.replace(/^(?:\.{1,2}\/)+/, "");
  return path && SOURCE_EXTENSIONS.has(extname(path)) ? path : null;
};

// The names a plain imperative sentence takes out of `file`: none where each place it names is another
// file, null where it is no such sentence.
function plainRemovals(sentence, file) {
  const groups = sentence.match(IMPERATIVE_RE)?.groups;
  if (!groups) return null;
  const places = [groups.before, groups.after].flatMap((list) => list?.match(/`[^`]+`/g) ?? []).map(sourcePath);
  if (places.includes(null)) return null;
  if (places.length && !places.some((path) => file === path || file.endsWith(`/${path}`))) return [];
  return [...groups.names.matchAll(SYMBOL_SPAN_RE)].map(([, name]) => name);
}

// What a task's prose says it removes or renames of `file`: `stated` where a plain imperative step says so,
// `mentioned` for any other sentence with a removal verb, which may or may not mean it. Reading that out of
// freer wording kept misreading it (docs/decisions/README.md, 2026-12-28).
export function removedNames(block, file) {
  const stated = new Set();
  const mentioned = new Set();
  for (const line of prose(block)) {
    const sentences = line.replaceAll("**", "").replace(STEP_MARKS_RE, "").split(/(?<=[.;])\s+/).map((s) => s.trim());
    sentences.forEach((sentence, i) => {
      // A lower-case opening is a step only after a ";": else it is a wrapped line or follows an "e.g.".
      const opens = /^[A-Z]/.test(sentence) || sentences[i - 1]?.endsWith(";");
      const plain = opens ? plainRemovals(sentence, file) : null;
      if (plain) for (const name of plain) stated.add(name);
      else if (REMOVAL_VERB_RE.test(sentence.replace(/`[^`]*`/g, "`")))
        for (const [, name] of sentence.matchAll(SYMBOL_SPAN_RE)) mentioned.add(name);
    });
  }
  return { stated, mentioned };
}

const EDIT_VERB_RE = /\b(?:replace|change|rewrite|reword|delete|remove|drop|becomes?|instead of)/gi;
const QUOTED_RE = /(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)|"([^"\n]+)"|“([^”\n]+)”/g;
// A command is quoted to be run or cited, and the same one stands in many unrelated tests. Fewer words than
// step-commands.mjs's COMMAND_LINE_RE: a quoted sentence may well open with "make", "go" or "env".
const COMMAND_RE = /^(?:[A-Za-z_]\w*=\S*\s+)*(?:(?:node|npm|npx|pnpm|yarn|git|python3?|cd|claude|gh|sh|bash)(?:\s|$)|#!)/;
const MIN_TEXT = 10;
const isPhrase = (text) => text.length >= MIN_TEXT && /\s/.test(text) && /[a-z]{3}/i.test(text) && !COMMAND_RE.test(text);

// The line's quotes, less those its edit verb is negated for: the verb before the quote, else every verb.
function editedQuotes(line) {
  const masked = line.replace(QUOTED_RE, (quote) => '"'.repeat(quote.length));
  const verbs = [...masked.matchAll(EDIT_VERB_RE)];
  const negated = (verb) => NEGATED_RE.test(masked.slice(0, verb.index));
  return [...line.matchAll(QUOTED_RE)].filter((m) => {
    const before = verbs.findLast((verb) => verb.index < m.index);
    return before ? !negated(before) : verbs.length === 0 || !verbs.every(negated);
  });
}

// The texts a task says it edits: quoted on a line with an edit verb, or a `-` line of a diff fence.
export function editedTexts(block) {
  const texts = new Set();
  for (const { text, fence } of lines(block)) {
    if (fence) {
      if (fence.info === "diff" && /^\s*-[^-]/.test(text)) texts.add(text.trim().slice(1).trim());
    } else if (text.search(EDIT_VERB_RE) !== -1) {
      for (const m of editedQuotes(text)) texts.add((m[2] ?? m[3] ?? m[4]).trim());
    }
  }
  return [...texts].filter(isPhrase);
}

const LITERAL_RE = /"((?:\\.|[^"\\\n])*)"|'((?:\\.|[^'\\\n])*)'|\/((?:\\.|[^/\\\n])+)\/[dgimsuvy]*/g;
const unescape = (text) => text.replace(/\\([`'"\\/.*+?()[\]{}|^$-])/g, "$1").replace(/\\s[+*]?/g, " ");

// Read apart from LITERAL_RE: backticks in comments would mispair, and a quote inside a template is a phrase too.
const templateTexts = (text) => scriptLiterals(text).filter(({ start }) => text[start] !== '"' && text[start] !== "'").map(({ value }) => value);

// The phrases a test file holds in a string, a template literal or a regular expression.
export function assertedPhrases(text) {
  const quoted = [...text.matchAll(LITERAL_RE)].map((m) => m[1] ?? m[2] ?? m[3]);
  return [...new Set([...quoted, ...templateTexts(text)].map((literal) => unescape(literal).trim()))].filter(isPhrase);
}

const DDL_RE = /\b(?:create(?:\s+or\s+replace)?|drop|alter)\s+(?:materialized\s+)?(function|procedure|table|view|type)\s+(?:if\s+(?:not\s+)?exists\s+)?([\w."]+)/gi;
const ON_TABLE_RE = /\b(?:create|drop|alter)\s+(?:policy|trigger)\b[^;`]*?\bon\s+([\w."]+)/gi;
const GRANT_RE = /\b(?:grant|revoke)\b[^;`]*?\bon\s+(?:(function|procedure|table)\s+)?([\w."]+)/gi;
const bareName = (name) => name.replaceAll('"', "").split(".").pop();
const MIN_SQL_NAME = 4;
const SQL_KEYWORDS = new Set(["function", "procedure", "table", "schema", "all", "tables", "functions", "sequence", "database"]);

// The SQL objects a task's text creates, replaces, drops, alters or grants on: `callables` are its
// functions and procedures, `others` its tables, views and types, a policy's or trigger's table included.
export function sqlObjects(block) {
  const text = lines(block).map((l) => l.text).join("\n");
  const callables = new Set();
  const others = new Set();
  const add = (kind, raw) => {
    const name = bareName(raw);
    if (name.length < MIN_SQL_NAME || SQL_KEYWORDS.has(name.toLowerCase())) return;
    (/^(?:function|procedure)$/i.test(kind ?? "") ? callables : others).add(name);
  };
  for (const [, kind, name] of text.matchAll(DDL_RE)) add(kind, name);
  for (const [, name] of text.matchAll(ON_TABLE_RE)) add("table", name);
  for (const [, kind, name] of text.matchAll(GRANT_RE)) add(kind, name);
  return { callables, others };
}

export const isSqlTest = (path) => /\.sql$/i.test(path) && (isTestPath(path) || /_test\.sql$/i.test(path));

const MOVE_WORD_RE = /\b(?:mov(?:e|es|ed|ing)|mv|renam(?:e|es|ed|ing))\b/i;
const FILE_WORD_RE = /\b(?:mv|files?|folders?|director(?:y|ies))\b/i;
const FOLDER_NAMED_RE = /([\w.-]*[\w-])\//g;

// What "move" or "rename" is told to take: a code span, or a word for a whole file. Only a destination may follow,
// so "rename the component prop" names no file.
const MOVED_OBJECT_RE = /\b(?:move|rename)\s+(?:(?:the|this|that)\s+)?(?:`([^`]+)`|module|component)(?=\s*(?:[.,:;!?]|$)|\s+(?:to|into|out|under|from|and)\b)/gi;
const MV_COMMAND_RE = /(?:^|&&|;)\s*(?:\$\s+)?(?:git\s+)?mv\s/;

// A code span taken must be this file's name without its extension.
const takes = (sentence, to) => [...sentence.matchAll(MOVED_OBJECT_RE)].some((m) =>
  !NEGATED_RE.test(sentence.slice(0, m.index)) && (m[1] === undefined || m[1].toLowerCase() === basename(to, extname(to)).toLowerCase()));

// A move word alone may be about anything ("when the user moves the slider"): its sentence must also speak of
// files, take the module, the component or this file, or name its file name or its old or new folder.
const speaksOf = (sentence, from, to) =>
  FILE_WORD_RE.test(sentence) || sentence.includes(basename(to)) || takes(sentence, to) ||
  [from, to].some((path) => sentence.includes(`\`${dirname(path)}\``)) ||
  [...sentence.matchAll(FOLDER_NAMED_RE)].some(([, folder]) => [from, to].some((path) => basename(dirname(path)) === folder));

// The files a task moves: each new path it lists whose file name exists exactly once in the repo, as
// `{ from, to }`, on a task whose prose speaks of moving or renaming that file, or whose fence runs `mv` on the
// old path into the new folder. `pathsNamed` maps a file name to the repo's paths that carry it.
export function movedFiles(block, pathsNamed) {
  const moving = prose(block).flatMap((line) => line.split(/(?<=[.;!?])\s+/)).filter((sentence) => MOVE_WORD_RE.test(sentence));
  const commands = lines(block).filter(({ text, fence }) => fence && MV_COMMAND_RE.test(text));
  if (moving.length === 0 && commands.length === 0) return [];
  const field = filesFieldValue(block) ?? "";
  return [...new Set([...createdFiles(field), ...testFiles(field)])].flatMap((to) => {
    const same = pathsNamed.get(basename(to)) ?? [];
    // A path the Files grammar cannot hold could never be listed, so it is not asked for.
    if (!to.includes("/") || same.length !== 1 || same[0] === to || normalizeFileToken(`\`${same[0]}\``) === null) return [];
    const moved = moving.some((sentence) => speaksOf(sentence, same[0], to)) ||
      commands.some(({ text }) => text.includes(same[0]) && text.includes(dirname(to)));
    return moved ? [{ from: same[0], to }] : [];
  });
}
