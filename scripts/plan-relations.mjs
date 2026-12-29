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

// The clause up to `index`. An aside in brackets is a clause of its own; a call keeps an empty pair.
const clauseBefore = (line, index) => line.slice(0, index)
  .replace(/(`[\w$.]+)\([^`]*\)`/g, "$1()`").replace(/\([^()]+\)/g, "").split(/[.;:](?:\s|$)|\((?!\))/).pop();
// Present tense only: "removed by Task 2" tells what another task did.
const REMOVAL_VERB_RE = /(?<![\w-])(?:delet(?:e|es|ing)|remov(?:e|es|ing)|drop(?:s|ping)?|renam(?:e|es|ing)|retir(?:e|es|ing))(?![\w-])/gi;
// "do not delete", "without removing", "never delete x or rename": what stays. Matched against the text before a verb.
const NEGATION = "(?:\\bnot|n['’]t|\\bnever|\\bcannot|\\bwithout|\\brather than|\\binstead of)";
// A negation and the filler words that may stand between it and its verb; `gap` is what separates the words.
export const negatedLead = (gap) => `${NEGATION}(?:${gap}+(?:yet|also|ever|first|just|simply|actually|to|be|have|need|try))*`;
const NEGATED_RE = new RegExp(`${negatedLead("\\s")}\\s*$|${NEGATION}\\b[^,]*\\b(?:or|nor)\\s*$`, "i");
const SYMBOL_SPAN_RE = /`([A-Za-z_$][\w$]*)(?:\([^`]*\))?`/g;

// "drop the field from `Clip`" and "delete the tests of `Clip`" name the place, not what goes; "drop `export`
// from `Clip`" takes the export away. Read right before the name, or before the list it stands in.
const LIST_BEFORE_RE = /(?:`[^`]*`|[\s,]|\b(?:and|or|the|its|both|an?)\b)+$/;
const PLACE_WORD_RE = /\b(?:from|in|into|inside|on|to|of|with|by|for|via|through|when|where|that|which|if|than|as|uses?|calls?)$/i;
const UNEXPORT_RE = /`export`\s+from$/i;
// "a drop zone", "on rename": a noun, not something the task does.
const NOUN_USE_RE = /\b(?:an?|the|each|every|no|its|on|of)\s+$/i;
// "removes" without a subject, or with one that means the task, is always the task's. With any other subject
// ("the module removes") it is too, unless a person acts ("the user removes") or it stands in a condition.
const OWN_SUBJECT_RE = /^[^a-z`]*(?:step \d+[^a-z`]*)?$|(?:,|\b(?:this|it|task|change|commit|also|and|then))\s*$/i;
const PERSON_SUBJECT_RE = /\b(?:user|visitor|customer|admin|administrator|operator|someone|anyone|he|she)\s*$/i;
// "nothing removes x" and "no caller may delete x" say the name stays; "with no callers delete x" does not.
const FILLER = "(?:\\s+(?:else|ever|may|might|can|could|shall|should|will|would|must))";
const NOBODY_RE = new RegExp(`\\b(?:(?:nothing|nobody|none(?:\\s+of(?:\\s+the)?\\s+[\\w-]+)?)${FILLER}*|no(?:\\s+other)?\\s+[\\w-]+${FILLER}+)\\s*$`, "i");
// A third-person verb also only tells how things are when its subject is a call or "no x", or when it stands in a
// claim to check or right after "today".
const BEHAVIOUR_RE = new RegExp([
  "\\bno(?:\\s+other)?\\s+[\\w-]+",
  "`\\(\\)(?:\\s+(?:function|helper|method|call|also|then|now))*",
  "\\b(?:asserts?|checks?|confirms?|expects?|proves?|verif(?:y|ies))\\s+(?:that|whether)\\b(?:(?!\\b(?:and|then|but)\\b)[^,])*",
  "\\b(?:today|currently),?(?:\\s+(?:the|a|an))?(?:\\s+(?:`(?:\\(\\))?|[\\w-]+))?",
].map((lead) => `${lead}\\s*$`).join("|"), "i");
// "and export x" and ", importing x" hand the name to another verb; "but not x" and "without touching x" keep it.
const NEW_ACTION_RE = /(?:,|\b(?:and|or|but|then|also)\b)\s*(?:(?:add|export|import|keep|call|return|insert|append|extract|expose|read|point|switch|pass)(?:s|es|ing)?|(?:us|mak|mov|leav|creat|writ|defin|declar|introduc|replac|updat|chang)(?:e|es|ing))\b|\b(?:not|never|without)(?![\w-])/i;
// "when the user removes a clip, `onSelect` fires": after the comma the main clause speaks, not the verb.
// "until Task 8 removes it" tells of another time.
const CONDITION_RE = /\b(?:when|whenever|if|once|after|before|while|until)\b[^,]*$/i;
const removes = (clause) => {
  const before = clause.replace(LIST_BEFORE_RE, "");
  if (PLACE_WORD_RE.test(before) && !UNEXPORT_RE.test(before)) return false;
  const masked = clause.replace(/`[^`]*`/g, (span) => (span.endsWith("()`") ? "`()" : "`"));
  const verb = [...masked.matchAll(REMOVAL_VERB_RE)].filter((m) => !NOUN_USE_RE.test(masked.slice(0, m.index))).at(-1);
  if (!verb) return false;
  const lead = masked.slice(0, verb.index).replace(/\[[ x]\]/i, "");
  const object = masked.slice(verb.index + verb[0].length);
  if (NEGATED_RE.test(lead) || NOBODY_RE.test(lead) || NEW_ACTION_RE.test(object)) return false;
  const byOther = () => !OWN_SUBJECT_RE.test(lead) && (PERSON_SUBJECT_RE.test(lead) || CONDITION_RE.test(lead));
  if (/s$/i.test(verb[0]) && (BEHAVIOUR_RE.test(lead) || byOther())) return false;
  return !(CONDITION_RE.test(lead) && object.includes(","));
};

const SPANS = "`[^`\\s]+`(?:(?:\\s*,|\\s+(?:and|or))\\s*`[^`\\s]+`)*";
const USE_OR_COPY = "imports?|calls?|cop(?:y|ies)";
const PARTS = `${USE_OR_COPY}|function|helper|definition|declaration|export`;
// The files a removal is told of: "delete `x` and `y` from `a.mjs`", or "In `a.mjs`, delete `x`" opening the clause.
// ", and in `a.mjs`" starts another action.
const PLACE_AFTER_RE = new RegExp(
  `^(?:\\s*,|\\s+(?:and|or|the|its|${PARTS})(?![\\w$])|\\s*\`[A-Za-z_$][\\w$]*(?:\\([^\`]*\\))?\`)*?` +
    `(?<!,|\\band|\\bor)\\s+(?:in|from|inside)\\s+(?:the\\s+)?(${SPANS})`, "i");
const PLACE_BEFORE_RE = new RegExp(`^(?:[-\\s]|\\*\\s|\\[[ x]\\]|\\d+\\.|\\*\\*[^*]+\\*\\*)*in\\s+(${SPANS})\\s*,`, "i");

// "delete `x` and its import in `a.mjs`" tells where the import is, not where `x` is. Where `x` is itself the
// import, call or copy taken ("the `x` import and its call in `a.mjs`"), the place is that of all of them.
const SECOND_OBJECT_RE = new RegExp(`(?:,|\\band|\\bor)\\s+(?:its|the)\\s+(?:${PARTS})(?![\\w$])`, "i");
const USE_AFTER_RE = new RegExp(`^\\s+(?:${USE_OR_COPY})(?![\\w$-])`, "i");
const USE_BEFORE_RE = /\b(?:imports?|calls?)\s+$/i;

// With no file named, a "local" name or a "copy" of one is not the export other files use.
function takenFrom(file, clause, after) {
  const told = after.match(PLACE_AFTER_RE);
  const ofSecond = told && SECOND_OBJECT_RE.test(told[0]) && !USE_AFTER_RE.test(after) && !USE_BEFORE_RE.test(clause);
  const places = [ofSecond ? null : told, clause.match(PLACE_BEFORE_RE)]
    .flatMap((m) => m?.[1].match(/`[^`]+`/g) ?? [])
    .map((span) => normalizeFileToken(span)?.replace(/^(?:\.{1,2}\/)+/, ""))
    .filter((path) => path && SOURCE_EXTENSIONS.has(extname(path)));
  if (places.length) return places.some((path) => file === path || file.endsWith(`/${path}`));
  return !/(?<![\w-])local\s+$/i.test(clause) && !/^\s+cop(?:y|ies)(?![\w-])/i.test(after);
}

// The code-spanned names a removal verb takes in the same clause; given `file`, only those it takes out of that file.
export function removedNames(block, file) {
  const names = new Set();
  for (const line of prose(block))
    for (const m of line.matchAll(SYMBOL_SPAN_RE)) {
      const clause = clauseBefore(line, m.index);
      if (removes(clause) && (file === undefined || takenFrom(file, clause, line.slice(m.index + m[0].length)))) names.add(m[1]);
    }
  return names;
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
