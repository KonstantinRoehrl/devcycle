// The boundary of src/core/ (#601), which check 45 of scripts/validate.mjs holds: a fact it owns is
// stated there and nowhere else, and imports run one way. The check is syntactic, so a copy written in
// a form no pattern covers passes and review owns that rest. A row is added in the change that deletes
// a fact's last copy.
//
// Two narrower checks stay beside it: scripts/temp-dir-check.mjs reads tests/ as well, and
// tests/unit/platform-ownership.test.mjs also asks that a wrapper which may name a tool resolves it through
// the platform layer.
import { posix } from "node:path";
import { ACTIVE_STAGES, CYCLE_STAGES, ENTRY_STAGES, RECORD_STAGES, SESSION_END_STAGES, SESSION_STAGES } from "../src/core/pure/stages.mjs";

const CORE = "src/core/";
const PURE = "src/core/pure/";
const PLATFORM = "workflows/lib/platform.js";

// Comments are found by reading the source token by token, so a `/*` or `//` inside a string, a template,
// a regular expression or another comment starts none.
const TOKEN = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?|[\w$]+|\+\+|--|\s+|[\s\S]/y;
// The rest of a template literal, up to its end or its next `${`.
const TEMPLATE = /(?:\\[\s\S]|\$(?!\{)|[^`\\$])*(?:`|\$\{|$)/y;
const REGEX = /\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\/[a-z]*/y;
// A `/` opens a regular expression after an operator, an opening bracket, a block, the condition of one of
// CONDITIONS or one of these words, and divides after anything else.
const WORDS_BEFORE_REGEX = new Set(["return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw", "instanceof", "yield", "await", "default"]);
const CONDITIONS = new Set(["if", "while", "for", "with"]);

const blank = (text) => text.replace(/[^\n]/g, " ");
const hollow = (quoted) => (quoted.length < 2 ? quoted : quoted[0] + blank(quoted.slice(1, -1)) + quoted.at(-1));

// The source twice over, line for line: `code` without its comments, `bare` without what its strings,
// templates and regular expressions hold either.
function readSource(text) {
  let code = "";
  let bare = "";
  let at = 0;
  let regexNext = true;
  let previous = "";
  const braces = []; // "`" for the `{` of a `${`, "{" for any other
  const parens = []; // whether each open `(` holds a condition
  const take = (pattern) => {
    pattern.lastIndex = at;
    const found = pattern.exec(text)?.[0];
    if (found !== undefined) at += found.length;
    return found;
  };
  const put = (kept, hidden = kept) => {
    code += kept;
    bare += hidden;
  };
  const template = () => {
    const piece = take(TEMPLATE);
    const end = piece.match(/(?:`|\$\{)$/)?.[0] ?? "";
    put(piece, blank(piece.slice(0, piece.length - end.length)) + end);
    if (end === "${") braces.push("`");
    regexNext = end === "${";
  };

  if (text.startsWith("#!")) put(take(/.*/y));
  while (at < text.length) {
    const regex = regexNext && text[at] === "/" && !"/*".includes(text[at + 1]) ? take(REGEX) : undefined;
    if (regex) {
      const close = regex.lastIndexOf("/");
      put(regex, `/${blank(regex.slice(1, close))}${regex.slice(close)}`);
      regexNext = false;
      continue;
    }
    const token = take(TOKEN);
    if (token.startsWith("//")) continue;
    if (token.startsWith("/*")) {
      put(blank(token));
      continue;
    }
    if (/^\s/.test(token)) {
      put(token);
      continue;
    }
    if (/^["']/.test(token)) {
      put(token, hollow(token));
      regexNext = false;
    } else {
      put(token);
      if (token === "`") template();
      else if (token === "(") {
        parens.push(CONDITIONS.has(previous));
        regexNext = true;
      } else if (token === ")") regexNext = parens.pop() === true;
      else if (token === "{") {
        braces.push("{");
        regexNext = true;
      } else if (token === "}") {
        if (braces.pop() === "`") template();
        else regexNext = true;
      } else if (/^[\w$]/.test(token)) regexNext = WORDS_BEFORE_REGEX.has(token) && previous !== ".";
      else regexNext = !["]", "++", "--"].includes(token);
    }
    previous = token;
  }
  return { code, bare };
}

// Exported for the test that holds it to the plugin's own files.
export const withoutComments = (text) => readSource(text).code;

const lineAt = (text, index) => text.slice(0, index).split("\n").length;
const linesMatching = (text, patterns) =>
  [...new Set(patterns.flatMap((pattern) => [...text.matchAll(pattern)].map((m) => lineAt(text, m.index))))];

// Static, side-effect, dynamic, require() and createRequire() imports.
const SPECIFIERS = [
  /(?:^|;)[ \t]*(?:import|export)\b[^'"`;]*?\bfrom\s*["']([^"']+)["']/gm,
  /(?:^|;)[ \t]*import\s*["']([^"']+)["']/gm,
  /\b(?:import|require)\(\s*["'`]([^"'`$]+)["'`]/g,
  /\bcreateRequire\(\s*import\.meta\.url\s*\)\(\s*["'`]([^"'`$]+)["'`]/g,
];

const targetOf = (rel, spec) => (spec.startsWith(".") ? posix.join(posix.dirname(rel), spec) : spec);

const importsOf = ({ rel, text }) => SPECIFIERS.flatMap((pattern) => [...text.matchAll(pattern)].map((m) => ({
  line: lineAt(text, m.index + m[0].lastIndexOf(m[1])),
  target: targetOf(rel, m[1]),
})));

// The [name, local name] pairs of a braced import or export list.
const bindings = (braces) => braces.slice(1, -1).split(",").map((part) => part.trim()).filter(Boolean)
  .map((part) => { const [name, local = name] = part.split(/\s+as\s+/); return [name, local]; });

// Every way a module hands on what src/core/ exports: `export … from`, or an import and then an export.
function passedOn({ rel, text }) {
  const found = [];
  const report = (index, names, source) => {
    if (source.startsWith(CORE))
      found.push({ line: lineAt(text, index), message: `passes on ${names} from src/core/ — its importers take it from ${source}` });
  };
  for (const m of text.matchAll(/(?<=^|;)[ \t]*export\s*(\*(?:\s*as\s+[\w$]+)?|\{[^}]*\})\s*from\s*["']([^"']+)["']/gm))
    report(m.index, m[1].startsWith("*") ? "everything" : bindings(m[1]).map(([name]) => name).join(", "), targetOf(rel, m[2]));

  const imported = new Map();
  for (const m of text.matchAll(/(?<=^|;)[ \t]*import\s*(?:[\w$]+\s*,\s*)?(\{[^}]*\})\s*from\s*["']([^"']+)["']/gm))
    for (const [name, local] of bindings(m[1])) imported.set(local, { name, source: targetOf(rel, m[2]) });
  for (const m of text.matchAll(/(?<=^|;)[ \t]*export\s*(\{[^}]*\})(?!\s*from\b)/gm)) {
    const bySource = new Map();
    for (const [local] of bindings(m[1])) {
      const from = imported.get(local);
      if (from) bySource.set(from.source, [...(bySource.get(from.source) ?? []), from.name]);
    }
    for (const [source, names] of bySource) report(m.index, names.join(", "), source);
  }
  return found;
}

// This file's own folder, and a string that only climbs out of a folder.
const HERE = String.raw`(?:dirname\(\s*fileURLToPath\(\s*import\.meta\.url\s*\)\s*\)|import\.meta\.dirname)`;
const UP = String.raw`["'](?:\.\.\/?)+["']`;

// The plugin root reached by climbing from this file, directly or through a variable that names its folder.
function rootDerivations(text) {
  const named = [...text.matchAll(new RegExp(String.raw`(?:const|let|var)\s+([\w$]+)\s*=\s*${HERE}\s*(?:;|$)`, "gm"))]
    .map((m) => m[1].replaceAll("$", "\\$"));
  return linesMatching(text, [
    new RegExp(String.raw`new URL\(\s*${UP}\s*,\s*import\.meta\.url\s*\)`, "g"),
    ...[HERE, ...named].flatMap((folder) => [
      new RegExp(String.raw`(?:join|resolve)\(\s*${folder}\s*,\s*${UP}`, "g"),
      new RegExp(String.raw`dirname\(\s*${folder}\s*\)`, "g"),
    ]),
  ]);
}

// A parameter that defaults to node's own launcher starts git wherever the same file hands it that name.
const defaultedLaunches = (text) => [...text.matchAll(/([\w$]+)\s*=\s*(?:spawnSync|execFileSync)\s*[,)}]/g)]
  .map(([, name]) => new RegExp(String.raw`(?<![\w$.])${name.replaceAll("$", "\\$")}\(\s*${QUOTE}git${QUOTE}`, "g"));

const stageCount = (names) => new Set(names.filter((name) => RECORD_STAGES.includes(name))).size;

// A list of stage names, as an array's own elements or as a pattern's alternatives.
const stageLists = (text) => [
  ...[...text.matchAll(/\[[^[\]]*\]/g)]
    .filter((list) => stageCount([...list[0].matchAll(/(?<=[[,]\s*)["']([a-z-]+)["'](?=\s*[,\]])/g)].map((m) => m[1])) >= 4),
  ...[...text.matchAll(/(?:[a-z-]+\|){3,}[a-z-]+/g)].filter((alternatives) => stageCount(alternatives[0].split("|")) >= 4),
].map((m) => lineAt(text, m.index));

// The two halves of the active-run test.
const RUN_TEST = String.raw`\bRUN_ID\.test\(`;
const STAGE_TEST = String.raw`(?<![\w$])(?:ACTIVE_)?STAGES\.(?:includes|has)\(`;
// The state file's run and stage, both read by where the second half ends: two argument checks read none.
const STATE_READS = ["run", "stage"]
  .map((key) => String.raw`(?<=\bfield(?:Text)?\([^;\n]*?,\s*["'\x60]${key}["'\x60]\s*\)[\s\S]{0,400})`).join("");

// Between two parts of a path: a slash, or the end of one argument and the start of the next.
const PATH_STEP = String.raw`(?:\/|["'\x60]\s*,\s*["'\x60])`;
const QUOTE = String.raw`["'\x60]`;

// Each fact src/core/ owns: where it lives and how a second statement of it reads.
const FACTS = [
  {
    fact: "the plugin root path",
    owner: "src/core/plugin-root.mjs",
    find: rootDerivations,
  },
  {
    fact: "the run id pattern",
    owner: "src/core/pure/run-id.mjs",
    find: (text) => linesMatching(text, [/\[(?:0-9a-f|a-f0-9)\]\{16\}/g]),
  },
  {
    fact: "a list of stage names",
    owner: "src/core/pure/stages.mjs",
    find: stageLists,
  },
  {
    fact: "which state file names an active run",
    owner: "src/core/pure/run-scope.mjs",
    find: (text) => linesMatching(text, [[RUN_TEST, STAGE_TEST], [STAGE_TEST, RUN_TEST]]
      .map(([first, second]) => new RegExp(String.raw`${first}[\s\S]{0,200}?${second}[^;\n]*?${STATE_READS}`, "g"))),
  },
  {
    fact: "how a state field reads as a word",
    owner: "src/core/pure/state-field.mjs",
    find: (text) => linesMatching(text, [
      /\bfield(?:Text)?\([^;\n]*?\)[^;\n]{0,12}?\.split\(\s*\/\\s\+?\/\s*\)\s*\[0\]/g,
      new RegExp(`${QUOTE}<tbd>${QUOTE}`, "g"),
    ]),
  },
  {
    fact: "a shared file's name under .devcycle/",
    owner: "src/core/pure/devcycle-paths.mjs",
    // A whole string, or a template's end after a `${…}/` folder, so a message that names the file in its text is none.
    find: (text) => linesMatching(text, [
      new RegExp(String.raw`(?:${QUOTE}(?:\.devcycle${PATH_STEP})?|\}\/(?:\.devcycle\/)?)(?:state\.md|ledger\.md|drive-progress\.json|answers\.jsonl)${QUOTE}`, "g"),
    ]),
    exceptions: [{ file: "scripts/dream.mjs", reason: "the state.md under .devcycle/dreaming/ is its own checkpoint" }],
  },
  {
    fact: "how far up a state file is looked for",
    owner: "src/core/pure/devcycle-paths.mjs",
    find: (text) => linesMatching(text, [/\bMAX_WALK\s*=/g, /<\s*64\s*;/g]),
  },
  {
    fact: "where a verify walk is marked",
    owner: "src/core/pure/devcycle-paths.mjs",
    find: (text) => linesMatching(text, [new RegExp(`(?:${QUOTE}|\\.devcycle/)verify-walk(?:/|${QUOTE})`, "g")]),
  },
  {
    fact: "how a drive run's progress reads",
    owner: "src/core/pure/drive-run.mjs",
    find: (text) => linesMatching(text, [
      /["']running["']\s*,\s*["']waiting["']/g,
      /\bimplementing\s*:\s*["']implementer["']/g,
      /\b(?:SILENT_AFTER|HEARTBEAT)_MS\s*=/g,
    ]),
  },
  {
    fact: "the reasons a driven session stops with",
    owner: "src/core/pure/drive-run.mjs",
    find: (text) => linesMatching(text, [/["']knob-drift["']\s*,\s*["']foreign-state["']/g]),
  },
  {
    fact: "the severity scale",
    owner: "src/core/pure/severities.mjs",
    // As a list or as an object's keys, from either end.
    find: (text) => linesMatching(text, [
      /\bcritical["']?\s*(?::\s*\d+\s*)?,\s*["']?high\b/g,
      /\bhigh["']?\s*(?::\s*\d+\s*)?,\s*["']?critical\b/g,
    ]),
  },
  {
    fact: "the retry cap",
    owner: "src/core/pure/retry-cap.mjs",
    find: (text) => linesMatching(text, [/\bRETRY_CAP\s*=/g]),
  },
  {
    fact: "the form of a ledger's lines",
    owner: "src/core/ledger.mjs",
    find: (text) => linesMatching(text, [/outcome=\(\.\*\?\) ref=/g, /\^(?:Plan|Run):\\{1,2}s\*/g]),
  },
  {
    fact: "reading a ledger's lines",
    owner: "src/core/ledger.mjs",
    find: (text) => linesMatching(text, [/\.map\(\s*parseLedgerLine\s*\)/g]),
  },
  {
    fact: "which tasks a ledger shows as committed",
    owner: "src/core/ledger.mjs",
    find: (text) => linesMatching(text, [/\.filter\([^;\n]*?\.event === ["']committed["']\s*\)\s*\.map\(/g]),
  },
  {
    fact: "where Claude Code keeps its configuration",
    owner: "src/core/claude/config-home.mjs",
    find: (text) => linesMatching(text, [/\bCLAUDE_CONFIG_DIR\s*(?:\|\||\?\?)/g]),
  },
  {
    fact: "where Claude Code writes transcripts",
    owner: "src/core/claude/transcripts.mjs",
    find: (text) => linesMatching(text, [
      new RegExp(`(?:join|lastIndexOf)\\([^;\\n]*${QUOTE}subagents${QUOTE}`, "g"),
      new RegExp(`join\\([^;\\n]*${QUOTE}projects${QUOTE}\\s*\\)`, "g"),
    ]),
  },
  {
    fact: "an agent's sidecar file",
    owner: "src/core/claude/transcripts.mjs",
    find: (text) => linesMatching(text, [new RegExp(`\\.meta\\.json${QUOTE}`, "g")]),
  },
  {
    fact: "the text of a transcript's message",
    owner: "src/core/claude/transcripts.mjs",
    find: (text) => linesMatching(text, [
      /\.type === ["']text["'][^;\n]*?\.map\(/g,
      /\.text \?\? ["']{2}\)\s*\.join\(/g,
    ]),
  },
  {
    fact: "starting git",
    owner: "src/core/git.mjs",
    // Not a launcher that is only injected, which is handed the name of any command.
    find: (text) => linesMatching(text, [
      new RegExp(String.raw`\b(?:spawn|execFile)(?:Sync)?\(\s*${QUOTE}git${QUOTE}`, "g"),
      new RegExp(String.raw`\bexec(?:Sync)?\(\s*${QUOTE}git `, "g"),
      ...defaultedLaunches(text),
    ]),
    exceptions: [
      { file: "workflows/lib/platform.js", reason: "it is CommonJS, a layer below the core, and asks git where Git for Windows is installed" },
      { file: "hooks/block-destructive-git.mjs", reason: "#865 is changing it, until the last pull request of #601" },
    ],
  },
  {
    fact: "the test for a plain object",
    owner: "src/core/pure/plain-object.mjs",
    find: (text) => linesMatching(text, [/typeof ([\w.$?]+) [!=]== ["']object["'][^;\n]{0,60}?Array\.isArray\(\1\)/g]),
    exceptions: [
      { file: "workflows/lib/agent-cli.js", reason: "it is CommonJS, a layer below the core" },
      { file: "hooks/block-destructive-git.mjs", reason: "#865 is changing it, until the last pull request of #601" },
    ],
  },
  {
    fact: "the escape of a text inside a pattern",
    owner: "src/core/pure/regex.mjs",
    find: (text) => linesMatching(text, [/\.replace(?:All)?\(\s*\/\[\.\*\+\?/g]),
  },
  {
    fact: "how a median is taken",
    owner: "src/core/pure/median.mjs",
    find: (text) => linesMatching(text, [/\.length\s*>>\s*1\b/g, /Math\.floor\(\s*[\w.$]+\.length\s*\/\s*2\s*\)/g]),
  },
  {
    fact: "how a version number reads and compares",
    owner: "src/core/pure/versions.mjs",
    find: (text) => linesMatching(text, [
      /\/\^\\d\+\\\.\\d\+\\\.\\d\+\$\//g,
      /\.split\(\s*["']\.["']\s*\)\.map\(\s*Number\s*\)/g,
      /\(\\d\+\)\\\.\(\\d\+\)\\\.\(\\d\+\)/g,
    ]),
  },
  {
    fact: "reading a JSON file",
    owner: "src/core/json-file.mjs",
    // A hook's input is no file of its own: it is read from file descriptor 0.
    find: (text) => linesMatching(text, [/JSON\.parse\(\s*(?:await\s+)?(?:[\w$]+\.)?readFile(?:Sync)?\(\s*(?!0\s*,)/g]),
  },
  {
    fact: "where run records live",
    owner: "src/core/run-store.mjs",
    // A path the code opens or builds on, not one a message spells out after `~`.
    find: (text) => linesMatching(text, [
      new RegExp(String.raw`(?:["'\x60]\/?|\}\/)\.claude${PATH_STEP}devcycle${PATH_STEP}runs(?![\w-])`, "g"),
    ]),
  },
  {
    fact: "the repo slug or the session hash",
    owner: "src/core/run-store.mjs",
    find: (text) => linesMatching(text, [
      /sha256\(\s*[\w.]*[tT]oplevel[\w.]*\s*\)\.slice\(\s*0\s*,\s*8\s*\)/g,
      /\.update\(\s*[\w.]*[tT]oplevel[\w.]*\s*\)\.digest\(\s*["']hex["']\s*\)\.slice\(\s*0\s*,\s*8/g,
      /(?:sha256|createHash\(\s*["']sha256["']\s*\)\.update)\(\s*[\w.]*[sS]ession[\w.]*\s*\)/g,
    ]),
  },
  {
    fact: "reading every row of a JSONL file",
    owner: "src/core/jsonl.mjs",
    // A visitor whose whole body pushes the row it was given.
    find: (text) => linesMatching(text, [
      /eachRecord\([^;]*?,\s*(?:\(\s*(\w+)\s*\)|(\w+))\s*=>\s*(?:\{\s*|void\s+)?[\w$]+\.push\(\1\2\);?\s*\}?\s*[,)]/g,
    ]),
  },
  {
    fact: "reading a run record's lines",
    owner: "src/core/run-store.mjs",
    // Only in a file that locates run records: splitting and parsing other files is not this fact, and
    // neither is taking one split-off line by its index.
    find: (text) => (/\b(?:recordPath|runsDirForRepo|runsRoot)\b/.test(text)
      ? linesMatching(text, [
        /\.split\(\s*(?:["'`]\\n["'`]|\/(?:\\r\?)?\\n\/)\s*(?:,\s*\d+\s*)?\)(?!\s*\[)[\s\S]{0,300}?JSON\.parse(?:\(\s*[\w$]+(?:\.trim\(\))?\s*\)|\b(?!\s*\())/g,
      ])
      : []),
    exceptions: [{ file: "scripts/doctor.mjs", reason: "its loop keeps its session windows, until #603" }],
  },
];

// What needs Node, or loads a module by hand. A property or a property key of the same name is none of
// these, a spread of one is.
const NOT_A_PROPERTY = String.raw`(?<![\w$]|(?<!\.\.)\.)`;
const NODE_ONLY = [
  ...["process", "Buffer"].map((name) => [name, new RegExp(String.raw`${NOT_A_PROPERTY}(?!(?<=[{,]\s*)${name}\s*:)${name}(?![\w$])`, "g")]),
  ...["__dirname", "__filename"].map((name) => [name, new RegExp(String.raw`${NOT_A_PROPERTY}${name}(?![\w$])`, "g")]),
  ...["require", "import"].map((name) => [`${name}()`, new RegExp(String.raw`${NOT_A_PROPERTY}${name}\s*\(`, "g")]),
  ...["dirname", "filename"].map((name) => [`import.meta.${name}`, new RegExp(String.raw`import\.meta\.${name}\b`, "g")]),
];

// The findings for each import of `file` that `refused` names, kept by target for the exceptions.
const refusedImports = (file, refused, message) => importsOf(file)
  .filter(({ target }) => refused(target))
  .map(({ line, target }) => ({ line, target, message: message(target) }));

// One rule per thing a file can get wrong. An exception names a file, and for an import the one module it
// may import; `what` names the rule where an exception is no longer needed.
const RULES = [
  ...FACTS.map(({ fact, owner, find, exceptions }) => ({
    what: `stating ${fact}`,
    exceptions,
    check: ({ rel, text }) => (rel === owner ? [] : find(text).map((line) => ({ line, message: `states ${fact} again — import it from ${owner}` }))),
  })),
  {
    what: "importing from outside src/core/pure/",
    check: (file) => (file.rel.startsWith(PURE) ? [
      ...refusedImports(file, (target) => !target.startsWith(PURE), (target) => `src/core/pure/ may import only src/core/pure/, not ${target}`),
      ...NODE_ONLY.flatMap(([name, pattern]) => linesMatching(file.bare, [pattern])
        .map((line) => ({ line, message: `src/core/pure/ runs without Node, so it may not use ${name}` }))),
    ] : []),
  },
  {
    what: "importing from outside src/core/",
    check: (file) => (file.rel.startsWith(CORE) && !file.rel.startsWith(PURE)
      ? refusedImports(file, (target) => !target.startsWith(CORE) && !target.startsWith("node:") && target !== PLATFORM,
        (target) => `src/core/ may import only src/core/, node: modules and ${PLATFORM}, not ${target}`)
      : []),
  },
  {
    what: "importing a hook file",
    exceptions: [
      { file: "scripts/perf-bench.mjs", imports: "hooks/devcycle-mod.mjs", reason: "it times the hooks module" },
    ],
    check: (file) => (file.rel.startsWith("scripts/")
      ? refusedImports(file, (target) => target.startsWith("hooks/"), (target) => `scripts/ may not import ${target} — move the shared part to src/core/`)
      : []),
  },
  {
    what: "passing on core exports",
    exceptions: [
      { file: "scripts/run-record.mjs", reason: "playbooks/finishing-the-cycle.md and the tests import from it, until the last pull request of #601" },
      { file: "scripts/task-ledger.mjs", reason: "the tests import from it, until the last pull request of #601" },
    ],
    check: (file) => (file.rel.startsWith(CORE) ? [] : passedOn(file)),
  },
];

// What one rule reports for one file: what its exceptions leave, and each exception that covers nothing.
function reported(file, { what, exceptions = [], check }) {
  const found = check(file);
  const own = exceptions.filter((exception) => exception.file === file.rel);
  const covers = (exception, finding) => exception.imports === finding.target;
  return [
    ...found.filter((finding) => !own.some((exception) => covers(exception, finding))),
    ...own.filter((exception) => !found.some((finding) => covers(exception, finding))).map(({ imports }) => ({
      line: 0,
      message: `its exception for ${imports ? `importing ${imports}` : what} is no longer needed — remove it from scripts/boundary-rules.mjs`,
    })),
  ];
}

// Each import cycle among `files`, static and on-demand imports alike, as the path through it.
function cycles(files) {
  const edges = new Map(files.map((file) => [file.rel, importsOf(file).map(({ target }) => target)]));
  const seen = new Set();
  const stack = [];
  const found = new Map();
  const walk = (rel) => {
    const at = stack.indexOf(rel);
    if (at !== -1) {
      const loop = stack.slice(at);
      found.set([...loop].sort().join(), `import cycle: ${[...loop, rel].join(" → ")}`);
      return;
    }
    if (seen.has(rel) || !edges.has(rel)) return;
    stack.push(rel);
    for (const target of edges.get(rel)) walk(target);
    stack.pop();
    seen.add(rel);
  };
  for (const rel of [...edges.keys()].sort()) walk(rel);
  return [...found.values()];
}

// `files` are `{ rel, text }`, `rel` a forward-slashed path from the plugin root.
export function boundaryErrors(files) {
  const sources = files.map(({ rel, text }) => {
    const { code, bare } = readSource(text);
    return { rel, text: code, bare };
  });
  const perFile = sources.flatMap((file) => RULES.flatMap((rule) => reported(file, rule))
    .sort((a, b) => a.line - b.line)
    .map(({ line, message }) => (line ? `${file.rel}:${line}: ${message}` : `${file.rel}: ${message}`)));
  return [...perFile, ...cycles(sources)];
}

// The stage enums written outside the code: commands/cycle.md's and the run-record schema's. A row
// kind the table does not name takes the stages a session does work in.
const SCHEMA_GROUPS = { stage: RECORD_STAGES, session: SESSION_STAGES, "session-end": SESSION_END_STAGES };

export function stageStatementErrors({ cycleStages, schema }) {
  const differs = (at, stated, group) => (stated.join() === group.join() ? []
    : [`${at} [${stated.join(", ")}] differs from src/core/pure/stages.mjs [${group.join(", ")}]`]);
  return [
    ...differs("commands/cycle.md: its stage enum", cycleStages, CYCLE_STAGES),
    ...schema.oneOf.flatMap(({ properties }) => ["stage", "entryStage"].filter((key) => properties[key]).flatMap((key) => {
      const kind = properties.kind.const;
      const group = key === "entryStage" ? ENTRY_STAGES : SCHEMA_GROUPS[kind] ?? ACTIVE_STAGES;
      return differs(`tests/fixtures/run-record.schema.json: ${kind}.${key}`, properties[key].enum ?? [], group);
    })),
  ];
}
