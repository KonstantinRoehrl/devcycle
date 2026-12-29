#!/usr/bin/env node
// Pre-flight check for a devcycle plan: for each non-test file a task modifies, find repo code files
// that name it but appear in no task's Files block. Such a referencer -- test or non-test -- is a hard
// failure (it almost certainly needs updating), cleared only by adding it to a Files block or recording
// an override. The gate walks only JS/TS/Python files (CODE_EXT) and matches a changed code file by its
// basename with its extension, and a changed non-code file by its written-out `<parent>/<basename>`
// behind a path character.
// Two relations only ever add a note, never a finding, because measured on recent plans each flagged far
// more files than any task changed (docs/decisions/README.md, 2026-11-27): a quoted extensionless import
// of a changed code file (`from './foo'`), and a second hop -- a test named after a cleared referencer
// that names it, and is in no Files block.
// Four more relations come from what a task's text says it takes away (scripts/plan-relations.mjs): a file
// using an export it removes, a test asserting text it edits, a SQL test calling a function its migration
// touches, and the old path of a file it moves. A file-wide override never clears one of these: it was
// written for the name relation above. Their noisier forms are notes (docs/decisions/README.md, 2026-12-28),
// and so is a removed export whose removal no plain imperative step ("Delete `x`.") states.
// What the gate never sees, each pinned by a test:
//   - coupling the plan's text never names: a SQL test of a function no task names, an edit whose old text is
//     not quoted, an export the text takes away without a present-tense removal verb;
//   - a path built in pieces (`join(root, "docs", "guide", "README.md")`) or named relatively (`"./ledger.md"`);
//   - a referencer outside CODE_EXT, and a stem on an import line with no quoted path -- `--scan` reports both;
//   - a test of a cleared referencer that is not named after it, and any third hop.
// `--scan` is the planner's wider, advisory pass over the same walk. See playbooks/planning-waves.md.
import { readFileSync, existsSync, readdirSync, statSync, realpathSync } from "node:fs";
import { join, basename, dirname, extname, relative, resolve, isAbsolute, sep, posix } from "node:path";
import { taskBlocks, taskFileMap, TEST_PATH_SUFFIXES, normalizeFileToken, isTestPath } from "./task-files.mjs";
import { parseFlags } from "./cli-flags.mjs";
import { isMain } from "./is-main.mjs";
import { SOURCE_EXTENSIONS } from "./hygiene-scanners.mjs";
import { assertedPhrases, editedTexts, isSqlTest, movedFiles, removedNames, sqlObjects } from "./plan-relations.mjs";

// The failing gate's reach is narrower than SOURCE_EXTENSIONS on purpose: how often it would misfire in
// another language is not measured (decision of 2026-11-11).
export const CODE_EXT = new Set([".mjs", ".js", ".jsx", ".ts", ".tsx", ".mts", ".cts", ".py"]);
const IGNORE_DIRS = new Set(["node_modules", ".git", "dist", "build", "coverage", ".devcycle", ".worktrees"]);

const isTestFile = (p) => TEST_PATH_SUFFIXES.some((s) => p.endsWith(s));

function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    if (IGNORE_DIRS.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, acc);
    else acc.push(full);
  }
  return acc;
}

// The resolution references/plan-task-format.md documents: a planner acknowledges a referencer (test or
// non-test) that does not need updating, with a reason, and the gate clears rather than being
// walked around in prose.
//   - Blast-radius override: <changed-file>[#<symbol>] [→ <referencer>[, <referencer>…]] — <reason>
// File-only clears every referencer of that file; "→ <referencer>[, <referencer>…]" clears just the
// pairs it lists. "#<symbol>", which needs the list, also clears those files' use of a removed export.
// A missing reason is an error — an unexplained override is exactly the silent walk-around this
// gate prevents.
const OVERRIDE_START = /^\s*-\s*Blast-radius override:/;
const OVERRIDE_RE = /^\s*-\s*Blast-radius override:\s*(\S+?)(?:\s*→\s*([^—]+?))?\s*—\s*(.*\S)\s*$/;
const MALFORMED_OVERRIDE =
  'malformed override (needs "<changed-file> [→ <referencer>[, <referencer>…]] — <reason>", e.g. "- Blast-radius override: scripts/a.mjs → tests/unit/a.test.mjs — only a comment names it")';

// The text the gate looks for in a referencer. A code file is named by its basename with the
// extension (`widget.mjs`); any other file -- Markdown, JSON -- by its last two path segments, since
// a bare `README.md` or `config.json` names a different file in every directory.
export function referenceToken(changedFile) {
  if (CODE_EXT.has(extname(changedFile))) return basename(changedFile);
  return changedFile.split("/").slice(-2).join("/");
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The gate and --scan share these matchers. `namesByStem` (a quoted extensionless path, `from './foo'`)
// never fails the gate: measured on 12 TS plans it flagged about 15 referencers per plan that no task
// changed (docs/decisions/README.md), so it only adds a note.
export const stemOf = (path) => basename(path, extname(path));
export const namesFile = (content, file) => new RegExp(`[/.'"\`]${escapeRe(referenceToken(file))}\\b`).test(content);
export const quotedPathStemRe = (stem) => new RegExp(`/${escapeRe(stem)}['"\`]`);
export const namesByStem = (content, file) => CODE_EXT.has(extname(file)) && quotedPathStemRe(stemOf(file)).test(content);


// The stem of the file a test is named after: its suffix stripped per language; a suffix-less test pairs by its own stem.
const TEST_SUFFIX_RES = [/^test_(.+)\.py$/, /^(.+)_test\.(?:py|go)$/, /^(.+)\.(?:test|spec)\.[A-Za-z0-9]+$/, /^(.+)_spec\.rb$/];
export function pairedStem(testPath) {
  const name = basename(testPath);
  for (const re of TEST_SUFFIX_RES) {
    const m = name.match(re);
    if (m) return m[1];
  }
  return stemOf(testPath);
}

// The tests among `files` named after `ref` that also name it.
export const pairedTestsOf = (ref, files, read) =>
  files.filter((path) => {
    if (path === ref || !isTestPath(path) || pairedStem(path) !== stemOf(ref)) return false;
    const text = read(path);
    return text !== null && (namesFile(text, ref) || namesByStem(text, ref));
  });

// A reader that reads each file once for the gate or --scan's whole walk; null when unreadable.
function cachedReader(repoRoot) {
  const contents = new Map();
  return (path) => {
    if (!contents.has(path)) {
      let text = null;
      try {
        text = readFileSync(join(repoRoot, path), "utf8");
      } catch {}
      contents.set(path, text);
    }
    return contents.get(path);
  };
}

// The parsed override lines of a plan's blocks, or the first malformed one. `symbol` is split off before
// the path is normalized, which would otherwise read it as part of the extension.
function parseOverrides(blocks) {
  const overrides = [];
  for (const { text } of blocks) {
    for (const line of text.split("\n")) {
      if (!OVERRIDE_START.test(line)) continue;
      const m = line.match(OVERRIDE_RE);
      const [, path, symbol = null] = m?.[1].match(/^([^#]+)(?:#`?([A-Za-z_$][\w$]*)`?)?$/) ?? [];
      // Normalize every capture through the same normalizeFileToken the declaration side ran
      // every "**Files:**" token through, so an override written with backticks or trailing
      // punctuation -- exactly how planners write paths elsewhere -- still matches `chg` below.
      const file = path ? normalizeFileToken(path) : null;
      const tests = m && m[2] !== undefined ? m[2].split(",").map((part) => normalizeFileToken(part.trim())) : null;
      // A listed "→ <referencer>" whose token does not normalize to a path is malformed just as a
      // bad changed-file token is; otherwise it would silently widen the override from the listed
      // pairs to every referencer of the changed file.
      if (file === null || (tests !== null && tests.includes(null)) || (symbol !== null && tests === null))
        return { error: `${MALFORMED_OVERRIDE}: ${line.trim()}` };
      overrides.push({ file, symbol, tests, reason: m[3] });
    }
  }
  return { overrides };
}

// What the tasks' own text says they take away, against the files no task lists.
function statedRelations(blocks, { filesByTask, declared, files, read, overrides }) {
  const findings = [];
  const notes = [];
  const seen = new Set();
  const reported = new Set();
  const once = (key) => !seen.has(key) && seen.add(key);
  const pairOverride = (file, target, symbol = null) =>
    overrides.find((o) => o.file === file && o.tests?.includes(target) && (symbol === null || o.symbol === symbol));
  const report = (override, cleared, text, form) => {
    if (override) notes.push(`override -- ${cleared}, cleared: ${override.reason}`);
    else findings.push(`${text} -- list it, or record "- Blast-radius override: ${form} — <reason>"`);
  };
  const unlisted = files.filter((path) => !declared.has(path));
  const unlistedCode = unlisted.filter((path) => CODE_EXT.has(extname(path)));
  const unlistedTests = unlisted.filter((path) => SOURCE_EXTENSIONS.has(extname(path)) && isTestPath(path));
  const sqlTests = unlisted.filter(isSqlTest);
  const phrases = new Map();
  const phrasesOf = (path) => {
    if (!phrases.has(path)) phrases.set(path, assertedPhrases(read(path) ?? ""));
    return phrases.get(path);
  };
  const names = (path, file) => namesFile(read(path) ?? "", file) || namesByStem(read(path) ?? "", file);
  const pathsNamed = Map.groupBy(files, (path) => basename(path));

  for (const { num, text: block } of blocks) {
    const listed = [...(filesByTask.get(num) ?? [])];
    const mine = listed.filter((path) => !isTestPath(path) && !isSqlTest(path));
    // Test paths count here: a helper under tests/ has importers like any other module.
    for (const file of listed.filter((path) => CODE_EXT.has(extname(path)))) {
      const { stated, mentioned } = removedNames(block, file);
      for (const symbol of exportedSymbols(file, read(file) ?? "").filter((name) => (stated.has(name) || mentioned.has(name)) && !isStoplisted(name))) {
        const re = symbolRe(symbol);
        const users = unlistedCode.filter((user) => {
          const text = read(user);
          return text !== null && re.test(text) && (names(user, file) || stemRe(stemOf(file)).test(text));
        });
        if (!stated.has(symbol)) {
          if (users.length)
            notes.push(`removal -- Task ${num} may remove ${symbol} from ${file}, which ${users.join(", ")} use; a note, not a finding -- list the ones this task breaks`);
          continue;
        }
        for (const user of users) {
          if (!once(`${file}#${symbol} ${user}`)) continue;
          reported.add(`${file} ${user}`);
          report(pairOverride(file, user, symbol), `${user} uses ${symbol} from ${file}`,
            `Task ${num}: ${user} uses ${symbol}, which this task removes from ${file}, but is in no task's Files block`, `${file}#${symbol} → ${user}`);
        }
      }
    }

    const quoted = editedTexts(block);
    const edited = quoted.length ? mine.flatMap((file) => quoted.filter((text) => read(file)?.includes(text)).map((text) => ({ file, text }))) : [];
    for (const test of edited.length ? unlistedTests : []) {
      const hits = edited.flatMap(({ file, text }) => {
        const phrase = phrasesOf(test).find((p) => text.includes(p));
        return phrase ? [{ file, phrase }] : [];
      });
      if (hits.length === 0) continue;
      const hit = hits.find(({ file }) => names(test, file));
      const { file, phrase } = hit ?? hits[0];
      if (!once(`text ${file} ${test}`)) continue;
      if (hit) {
        reported.add(`${file} ${test}`);
        report(pairOverride(file, test), `${test} asserts "${phrase}" from ${file}`,
          `Task ${num}: ${test} asserts "${phrase}", text this task edits in ${file}, but is in no task's Files block`, `${file} → ${test}`);
      } else {
        notes.push(`text -- ${test} holds "${phrase}", text Task ${num} edits in ${file}, without naming that file; a note, not a finding -- list it if this task breaks it`);
      }
    }

    // The task's text does not say which of its SQL files touches an object, so each is named and may carry the override.
    const sqls = mine.filter((path) => /\.sql$/i.test(path));
    if (sqls.length && sqlTests.length) {
      const { callables, others } = sqlObjects(block);
      const touching = sqls.join(" or ");
      for (const test of sqlTests) {
        const name = [...callables].find((n) => new RegExp(`(?<!\\w)${escapeRe(n)}"?\\s*\\(`, "i").test(read(test) ?? ""));
        if (name && once(`sql ${touching} ${test}`))
          report(sqls.map((sql) => pairOverride(sql, test)).find(Boolean), `${test} calls ${name}, which ${touching} touches`,
            `Task ${num}: ${test} calls ${name}, which this task's ${touching} touches, but is in no task's Files block`, `${sqls[0]} → ${test}`);
      }
      for (const name of others) {
        const users = sqlTests.filter((test) => new RegExp(`(?<!\\w)${escapeRe(name)}(?!\\w)`, "i").test(read(test) ?? ""));
        if (users.length && once(`sql ${touching} ${name}`))
          notes.push(`sql -- Task ${num} touches ${name}, which unlisted SQL tests use: ${users.join(", ")}; a note, not a finding -- list the ones this task breaks`);
      }
    }

    for (const { from, to } of movedFiles(block, pathsNamed)) {
      if (filesByTask.get(num)?.has(from)) continue;
      const override = pairOverride(from, to);
      if (override) notes.push(`override -- ${to} is not a move of ${from}, cleared: ${override.reason}`);
      else findings.push(`Task ${num}: moves ${from} to ${to} but its own Files block omits the old path -- add "- Delete: \`${from}\`", or record "- Blast-radius override: ${from} → ${to} — <reason>"`);
    }
  }
  return { findings, notes, reported };
}

const failed = (finding) => ({ findings: [finding], ok: "", notes: [] });

// A finding opens with the task(s) whose Files block declares the changed file, so a delegated
// merge can route it back to the drafter that wrote that block.
export const owningTasks = (filesByTask, file) =>
  [...filesByTask].filter(([, files]) => files.has(file)).map(([num]) => num);
export const taskLabel = (nums) => (nums.length === 1 ? `Task ${nums[0]}` : `Tasks ${nums.join("+")}`);

export function blastRadiusLeg(planText, { planPath, repoRoot }) {
  const blocks = taskBlocks(planText);
  // A plan that yields no tasks is a parse failure, not a plan with no blast radius: without this
  // the walk below has nothing to match and reports ok against an empty list.
  if (blocks.length === 0) return failed(`no "### Task N" blocks found in ${planPath}`);
  const filesByTask = taskFileMap(planText);
  const declared = new Set([...filesByTask.values()].flatMap((files) => [...files]));
  // The walk below reasons over `declared`, not over the blocks: a plan whose tasks name no files
  // at all matches nothing and would report ok against an empty list just as a heading-less one would.
  if (declared.size === 0) {
    // The same split, from the same map, as wave-disjointness-check's -- and deliberately the same
    // sentence. Both gates read one taskFileMap, so a plan whose blocks say "none" that made one
    // gate report the blocks missing and the other report them empty sent the author to two repairs
    // for one plan.
    return failed(
      filesByTask.size === 0
        ? `no "**Files:**" blocks found in ${planPath}`
        : `no task in ${planPath} declares a file -- its "**Files:**" blocks are present but empty`
    );
  }
  const changed = [...declared].filter((f) => !isTestFile(f));

  const files = walk(repoRoot).map((p) => relative(repoRoot, p).split(sep).join("/"));
  const codeFiles = files.filter((p) => CODE_EXT.has(extname(p)));

  const { overrides, error } = parseOverrides(blocks);
  if (error) return failed(error);

  const read = cachedReader(repoRoot);
  const { findings, notes, reported } = statedRelations(taskBlocks(planText, { stopAtPlanSection: true }), { filesByTask, declared, files, read, overrides });
  const cleared = [];
  for (const chg of changed) {
    for (const cand of codeFiles) {
      if (cand === chg || declared.has(cand)) continue;
      const content = read(cand);
      if (content === null) continue;
      const named = namesFile(content, chg);
      if (!named && !namesByStem(content, chg)) continue;
      const ov = overrides.find((o) => o.file === chg && (o.tests === null || o.tests.includes(cand)));
      if (ov) {
        notes.push(`override -- ${cand} references ${chg}, cleared: ${ov.reason}`);
        if (!isTestPath(cand)) cleared.push({ chg, ref: cand });
      } else if (!named) {
        notes.push(
          `stem -- ${cand} imports ${chg} by its extensionless path (…/${stemOf(chg)}); a note, not a finding -- list it if this task breaks it`
        );
      } else if (!reported.has(`${chg} ${cand}`)) {
        const kind = isTestFile(cand) ? "test" : "non-test";
        findings.push(
          `${taskLabel(owningTasks(filesByTask, chg))}: ${cand} (${kind}) references ${chg} but is in no task's Files block -- add it or record an override`
        );
      }
    }
  }

  for (const { chg, ref } of cleared) {
    for (const test of pairedTestsOf(ref, codeFiles, read)) {
      if (declared.has(test)) continue;
      const ov = overrides.find((o) => o.file === ref && (o.tests === null || o.tests.includes(test)));
      notes.push(
        ov
          ? `override -- ${test} tests ${ref}, cleared: ${ov.reason}`
          : `second hop -- ${test} tests ${ref}, a cleared referencer of ${chg}, and is in no Files block; a note, not a finding -- list it if this task breaks it, or record "- Blast-radius override: ${ref} → ${test} — <reason>"`
      );
    }
  }

  return {
    findings,
    ok: "ok -- every JS/TS/Python referencer of a changed file is in a Files block or overridden",
    notes,
  };
}

// --scan: the planner's pass while deriving a task's Files block (references/plan-task-format.md
// § The task block). Wider than the gate on purpose -- any text code file, declared symbols as well as the
// basename -- and advisory: it exits 0 whatever it finds, and the gate stays the authority at merge.
// An auto-extracted name this short or this common matches half of any repo, so it is listed as
// skipped instead of searched. An explicit --symbol is never skipped. Entries are lowercase and
// compared case-insensitively: C# `Name` and `Update()` are as common as `name` and `update`.
export const SCAN_MIN_SYMBOL = 4;
export const SCAN_STOPLIST = new Set([
  "main", "init", "test", "tests", "self", "this", "that", "class", "type", "enum",
  "value", "name", "data", "item", "index", "default", "constructor", "tostring", "equals", "hashcode",
  "setup", "teardown", "start", "stop", "close", "open", "load", "save", "parse", "apply", "call",
  "render", "update", "handle", "string", "number", "boolean", "object", "void",
]);
const onStoplist = (name) => SCAN_STOPLIST.has(name.toLowerCase());
export const isStoplisted = (name) => name.length < SCAN_MIN_SYMBOL || onStoplist(name);

// Line-anchored, so a keyword in a comment or in prose ("// a class that ...") declares nothing.
// Modifiers cover the common languages in SOURCE_EXTENSIONS; a name these miss is passed with --symbol.
const IDENT = "[A-Za-z_$][\\w$]*";
const MODIFIERS =
  "(?:(?:export|default|declare|public|private|protected|internal|abstract|sealed|static|final|open|data|" +
  "inline|async|partial|readonly|unsafe|override|virtual|extern|const|pub(?:\\([^)]*\\))?)\\s+)*";
const DECLARATION_RES = [
  new RegExp(`^[ \\t]*${MODIFIERS}(?:class|interface|struct|enum|record|trait|type|protocol|object|module)\\s+(${IDENT})`, "gm"),
  new RegExp(`^[ \\t]*${MODIFIERS}(?:def|fun|fn|sub|function\\*?|func(?:\\s*\\([^)]*\\))?)\\s+(${IDENT})`, "gm"),
  new RegExp(`^[ \\t]*export\\s+(?:default\\s+)?(?:const|let|var)\\s+(${IDENT})`, "gm"),
  new RegExp(
    `^[ \\t]*(?:\\w+\\s+)*?public\\s+(?:(?:static|final|abstract|virtual|override|async|readonly|sealed|partial|const|new|required)\\s+)*` +
      `(?:[\\w$.<>\\[\\],?]+\\s+)?(${IDENT})\\s*[({=;]`,
    "gm"
  ),
];

// In an ES module only what it exports -- on the declaration or in an `export { a, b as c }` list --
// can be referenced from another file; its other declarations are file-local and would match every
// unrelated file with a helper of the same name.
const ES_EXPORT_RE = /^[ \t]*export\s/m;
const EXPORT_LIST_RE = /^[ \t]*export\s*\{([^}]*)\}/gm;

export function extractSymbols(text) {
  const esModule = ES_EXPORT_RE.test(text);
  const listed = new Set(
    [...text.matchAll(EXPORT_LIST_RE)].flatMap((m) => m[1].split(",").map((entry) => entry.trim().split(/\s+as\s+/)[0]))
  );
  const names = new Set();
  for (const re of DECLARATION_RES)
    for (const m of text.matchAll(re)) if (!esModule || ES_EXPORT_RE.test(m[0]) || listed.has(m[1])) names.add(m[1]);
  return [...names];
}

// What another file can import: a Python method or nested function is reached through its owner, and its
// name alone matches every unrelated file with a method of the same name.
const exportedSymbols = (file, text) =>
  extractSymbols(extname(file) === ".py" ? text.split("\n").filter((line) => !/^\s/.test(line)).join("\n") : text);

const symbolRe = (name) => new RegExp(`(?<![\\w$])${escapeRe(name)}(?![\\w$])`);
// An inheritance marker right after a declared type's name -- `extends`/`implements`/`inherits`, a
// C#/Kotlin/Swift/C++ `:`, a Python `(` or a Ruby `<` -- with the name before the body opens, so a
// `Print(Shape s)` parameter or an `x: Shape` annotation is a consumer, not a subclass.
const inheritsRe = (name) =>
  new RegExp(
    `\\b(?:class|struct|interface|record|object|protocol|trait|enum)\\s+[\\w$]+(?:\\s*<[^>\\n]*>)?\\s*` +
      `(?:\\(|:|<|\\bextends\\b|\\binherits\\b|\\bimplements\\b)[^{\\n]*?(?<![\\w$])${escapeRe(name)}(?![\\w$])`,
    "m"
  );

// A line that begins with an import-style keyword and holds the stem as a whole identifier or path
// segment; a `.js`-family extension after the stem is not an identifier character, so it is allowed.
const IMPORT_KEYWORDS = "import|from|require_relative|require|include|load|use|using";
const stemRe = (stem) =>
  new RegExp(
    `${quotedPathStemRe(stem).source}|^[ \\t]*(?:${IMPORT_KEYWORDS})\\b[^\\n]*?(?<![\\w$])${escapeRe(stem)}(?![\\w$])`,
    "m"
  );

function classify(path, content, inherits) {
  if (isTestPath(path)) return "test";
  if (inherits?.test(content)) return "subclass";
  return "consumer";
}

// One entry per changed file, in argument order: whether it is on disk and whether symbols could be
// extracted from its type, the names searched, the auto-extracted names skipped, and per name or
// basename the referencers that matched it, each tagged test, subclass or consumer; a non-test
// referencer also lists the tests named after it that name it (`paired`). A changed file
// that does not exist yet (a task creates it) is matched by name only.
export function scanReferencers({ changed, symbols = [], repoRoot }) {
  const codeFiles = walk(repoRoot)
    .map((p) => relative(repoRoot, p).split(sep).join("/"))
    .filter((p) => SOURCE_EXTENSIONS.has(extname(p)))
    .sort();
  const read = cachedReader(repoRoot);
  return changed.map((file) => {
    const onDisk = existsSync(join(repoRoot, file));
    const parsed = SOURCE_EXTENSIONS.has(extname(file));
    const own = parsed && onDisk ? extractSymbols(read(file) ?? "") : [];
    const skipped = [...new Set(own.filter(isStoplisted))];
    const names = [...new Set([...own.filter((n) => !isStoplisted(n)), ...symbols])];
    const base = basename(file);
    const stem = stemOf(file);
    const matchers = names.map((name) => ({ match: name, re: symbolRe(name), inherits: inheritsRe(name) }));
    // The gate's basename match, plus the stem two ways: as the last segment of a quoted path
    // (`from './foo'` names foo.ts), and as an identifier or path segment on a line that opens with an
    // import keyword (`import './foo.js'`, `from pkg import foo`, `require 'foo'`). Both are
    // path-shaped, so neither the stoplist nor the length rule applies to the stem.
    matchers.push({ match: base, re: new RegExp(`[/.'"\`]${escapeRe(base)}\\b`), inherits: null });
    if (stem && stem !== base) matchers.push({ match: stem, re: stemRe(stem), inherits: null });
    const groups = [];
    for (const { match, re, inherits } of matchers) {
      const referencers = [];
      for (const path of codeFiles) {
        if (path === file) continue;
        const content = read(path);
        if (content === null || !re.test(content)) continue;
        const kind = classify(path, content, inherits);
        referencers.push({ path, kind, paired: kind === "test" ? [] : pairedTestsOf(path, codeFiles, read) });
      }
      if (referencers.length) groups.push({ match, referencers });
    }
    return { file, onDisk, parsed, symbols: names, skipped, groups };
  });
}

export function formatScan(results) {
  const lines = [
    "blast-radius-check: scan (advisory) -- put every referencer below in the task's Files block, or record a Blast-radius override with a reason",
    `referencers are searched only in files ending ${[...SOURCE_EXTENSIONS].sort().join(", ")}; files of any other type are never read`,
    `directories not searched, at any depth: ${[...IGNORE_DIRS].join(", ")}`,
  ];
  for (const { file, onDisk, parsed, symbols, skipped, groups } of results) {
    lines.push(file);
    if (!onDisk) lines.push("  not on disk -- matched by name only");
    else if (!parsed) {
      const ext = extname(file);
      lines.push(`  no symbols extracted from ${ext ? `a ${ext} file` : "a file with no extension"} -- referencers matched by file name only`);
    }
    lines.push(`  symbols: ${symbols.join(", ") || "(none)"}${skipped.length ? ` (skipped: ${skipped.join(", ")})` : ""}`);
    if (groups.length === 0) {
      lines.push(
        skipped.length
          ? "  no referencers found; skipped names were not searched -- pass --symbol <name> to search one"
          : "  no referencers found"
      );
    }
    for (const { match, referencers } of groups) {
      lines.push(`  ${match}`);
      for (const { path, kind, paired } of referencers) {
        lines.push(`    ${path} (${kind})`);
        for (const test of paired) lines.push(`      paired test: ${test}`);
      }
    }
  }
  return lines.join("\n");
}

const SCAN_FLAGS = { "--scan": "none", "--symbol": "repeat", "--root": "value" };
const SCAN_USAGE = "usage: node scripts/blast-radius-check.mjs --scan <changed-file>... [--symbol <name>]... [--root <repo-root>]";

// The real path of `p`, resolving symlinks in its deepest existing ancestor and re-appending the
// part that does not exist yet: a file a task creates is a legitimate changed-file argument.
function realpathWithTail(p) {
  let head = p;
  const tail = [];
  while (!existsSync(head)) {
    const parent = dirname(head);
    if (parent === head) return p;
    tail.unshift(basename(head));
    head = parent;
  }
  return join(realpathSync(head), ...tail);
}

// A changed-file argument as a repo-relative POSIX path, or null when it points outside `repoRoot`.
// An absolute argument and the root are compared as real paths, so a symlinked root or `/var` versus
// `/private/var` does not read as "outside".
export function normalizeScanPath(raw, repoRoot) {
  const folded = raw.replaceAll("\\", "/");
  const relativePath = isAbsolute(folded)
    ? relative(realpathWithTail(resolve(repoRoot)), realpathWithTail(resolve(folded))).split(sep).join("/")
    : posix.normalize(folded);
  return relativePath === ".." || relativePath.startsWith("../") || isAbsolute(relativePath) ? null : relativePath;
}

function scanMain(argv) {
  let parsed;
  try {
    parsed = parseFlags(argv, SCAN_FLAGS, { allowPositionals: true, requireValues: "nonEmpty" });
  } catch (e) {
    console.error(`blast-radius-check: ${e.message}\n${SCAN_USAGE}`);
    process.exit(1);
  }
  const { flags, positionals } = parsed;
  if (positionals.length === 0) {
    console.error(`blast-radius-check: --scan needs at least one changed file\n${SCAN_USAGE}`);
    process.exit(1);
  }
  const repoRoot = flags["--root"] ?? process.cwd();
  const changed = [];
  for (const raw of positionals) {
    if (raw.trim() === "") {
      console.error(`blast-radius-check: an empty argument is not a changed file -- pass changed files`);
      process.exit(1);
    }
    const file = normalizeScanPath(raw, repoRoot);
    if (file === null) {
      console.error(`blast-radius-check: ${raw} is outside the repo root ${repoRoot}`);
      process.exit(1);
    }
    if (file === "." || (existsSync(join(repoRoot, file)) && statSync(join(repoRoot, file)).isDirectory())) {
      console.error(`blast-radius-check: ${raw} is a directory, not a changed file -- pass changed files`);
      process.exit(1);
    }
    changed.push(file);
  }
  const results = scanReferencers({ changed, symbols: flags["--symbol"] ?? [], repoRoot });
  console.log(formatScan(results));
  process.exit(0);
}

function main() {
  if (process.argv.includes("--scan")) scanMain(process.argv.slice(2));
  const [, , planPath, repoRootArg] = process.argv;
  if (!planPath) {
    console.error(`usage: node scripts/blast-radius-check.mjs <plan-file> [repo-root]\n${SCAN_USAGE}`);
    process.exit(1);
  }
  if (!existsSync(planPath)) {
    console.error(`blast-radius-check: plan file not found: ${planPath}`);
    process.exit(1);
  }
  const repoRoot = repoRootArg || process.cwd();

  const { findings, ok, notes } = blastRadiusLeg(readFileSync(planPath, "utf8"), { planPath, repoRoot });
  for (const n of notes) console.error(`blast-radius-check: ${n}`);
  if (findings.length > 0) {
    for (const f of findings) console.error(`blast-radius-check: ${f}`);
    process.exit(1);
  }
  console.log(`blast-radius-check: ${ok}`);
  process.exit(0);
}

if (isMain(import.meta.url, process.argv[1])) main();
