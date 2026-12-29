// What a plan task's own text says it takes away, for blast-radius-check's gate: the exports it removes,
// the text it replaces, the SQL objects its migration touches and the files it moves. The readers of a
// task's block answer from the words alone, so a change the plan never names is not seen. A `Red if`
// line describes breakage on purpose and is never read (references/plan-task-format.md).
import { basename } from "node:path";
import { createdFiles, filesFieldValue, isRedIfLine, isTestPath, lineFences, normalizeFileToken, testFiles } from "./task-files.mjs";

const lines = (block) => {
  const fences = lineFences(block);
  return block.split("\n").map((text, i) => ({ text, fence: fences[i] })).filter(({ text }) => !isRedIfLine(text));
};
const prose = (block) => lines(block).filter(({ fence }) => !fence).map(({ text }) => text);

// The clause up to `index`. An aside in brackets is a clause of its own.
const clauseBefore = (line, index) => line.slice(0, index).replace(/\([^()]*\)/g, "").split(/[.;:](?:\s|$)|\(/).pop();
// Present tense only: "removed by Task 2" tells what another task did.
const REMOVAL_VERB_RE = /\b(?:delet(?:e|es|ing)|remov(?:e|es|ing)|drop(?:s|ping)?|renam(?:e|es|ing)|retir(?:e|es|ing))\b/i;
const SYMBOL_SPAN_RE = /`([A-Za-z_$][\w$]*)(?:\([^`]*\))?`/g;

// "drop the field from `Clip`" and "delete the tests of `Clip`" name the place, not what goes; "drop `export`
// from `Clip`" takes the export away. Read right before the name, or before the list it stands in.
const LIST_BEFORE_RE = /(?:`[^`]*`|[\s,]|\b(?:and|or|the|its|both|an?)\b)+$/;
const PLACE_WORD_RE = /\b(?:from|in|into|inside|on|to|of|with|by|for|via|through|when|where|that|which|if|than|as|uses?|calls?)$/i;
const UNEXPORT_RE = /`export`\s+from$/i;
const removes = (clause) => {
  const before = clause.replace(LIST_BEFORE_RE, "");
  return REMOVAL_VERB_RE.test(before) && (!PLACE_WORD_RE.test(before) || UNEXPORT_RE.test(before));
};

// The code-spanned names a removal verb precedes in the same clause.
export function removedNames(block) {
  const names = new Set();
  for (const line of prose(block))
    for (const m of line.matchAll(SYMBOL_SPAN_RE))
      if (removes(clauseBefore(line, m.index))) names.add(m[1]);
  return names;
}

const EDIT_VERB_RE = /\b(?:replace|change|rewrite|reword|delete|remove|drop|becomes?|instead of)/i;
const QUOTED_RE = /(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)|"([^"\n]+)"|“([^”\n]+)”/g;
// A command is quoted to be run or cited, and the same one stands in many unrelated tests.
const COMMAND_RE = /^(?:[A-Za-z_]\w*=\S*\s+)*(?:node|npm|npx|pnpm|yarn|git|python3?|cd|claude|gh|sh|bash|#!)/;
const MIN_TEXT = 10;
const isPhrase = (text) => text.length >= MIN_TEXT && /\s/.test(text) && /[a-z]{3}/i.test(text) && !COMMAND_RE.test(text);

// The texts a task says it edits: quoted on a line with an edit verb, or a `-` line of a diff fence.
export function editedTexts(block) {
  const texts = new Set();
  for (const { text, fence } of lines(block)) {
    if (fence) {
      if (fence.info === "diff" && /^\s*-[^-]/.test(text)) texts.add(text.trim().slice(1).trim());
    } else if (EDIT_VERB_RE.test(text)) {
      for (const m of text.matchAll(QUOTED_RE)) texts.add((m[2] ?? m[3] ?? m[4]).trim());
    }
  }
  return [...texts].filter(isPhrase);
}

const LITERAL_RE = /"((?:\\.|[^"\\\n])*)"|'((?:\\.|[^'\\\n])*)'|\/((?:\\.|[^/\\\n])+)\/[dgimsuvy]*/g;
const unescape = (text) => text.replace(/\\([`'"\\/.*+?()[\]{}|^$-])/g, "$1").replace(/\\s[+*]?/g, " ");

// The phrases a test file holds in a string or a regular expression.
export function assertedPhrases(text) {
  const found = new Set();
  for (const m of text.matchAll(LITERAL_RE)) {
    const phrase = unescape(m[1] ?? m[2] ?? m[3]).trim();
    if (isPhrase(phrase)) found.add(phrase);
  }
  return [...found];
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

// The files a task moves: each new path it lists whose file name exists exactly once in the repo, as
// `{ from, to }`, on a task whose prose speaks of moving or renaming. `pathsNamed` maps a file name to
// the repo's paths that carry it.
export function movedFiles(block, pathsNamed) {
  if (!prose(block).some((line) => MOVE_WORD_RE.test(line))) return [];
  const field = filesFieldValue(block) ?? "";
  return [...new Set([...createdFiles(field), ...testFiles(field)])].flatMap((to) => {
    const same = pathsNamed.get(basename(to)) ?? [];
    // A path the Files grammar cannot hold could never be listed, so it is not asked for.
    if (!to.includes("/") || same.length !== 1 || same[0] === to || normalizeFileToken(`\`${same[0]}\``) === null) return [];
    return [{ from: same[0], to }];
  });
}
