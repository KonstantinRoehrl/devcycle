// The boundary of src/core/ (#601), which check 45 of scripts/validate.mjs holds: a fact it owns is
// stated there and nowhere else, and imports run one way. The check is syntactic, so a copy written in
// a form no pattern covers passes and review owns that rest. A row is added in the change that deletes
// a fact's last copy.
import { posix } from "node:path";
import { ACTIVE_STAGES, CYCLE_STAGES, ENTRY_STAGES, RECORD_STAGES, SESSION_END_STAGES, SESSION_STAGES } from "../src/core/pure/stages.mjs";

const CORE = "src/core/";
const PURE = "src/core/pure/";
const PLATFORM = "workflows/lib/platform.js";

// Comments blanked in place, so a finding keeps its line number.
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " ")).replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const lineAt = (text, index) => text.slice(0, index).split("\n").length;
const linesMatching = (text, patterns) =>
  [...new Set(patterns.flatMap((pattern) => [...text.matchAll(pattern)].map((m) => lineAt(text, m.index))))];

// Static, side-effect, dynamic, require() and createRequire() imports.
const SPECIFIERS = [
  /(?:^|;)[ \t]*(?:import|export)\b[^'"`;]*?\bfrom\s*["']([^"']+)["']/gm,
  /(?:^|;)[ \t]*import\s*["']([^"']+)["']/gm,
  /\b(?:import|require)\(\s*["']([^"']+)["']/g,
  /\bcreateRequire\(\s*import\.meta\.url\s*\)\(\s*["']([^"']+)["']/g,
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

// Each fact src/core/ owns: where it lives and how a second statement of it reads.
const FACTS = [
  {
    fact: "the plugin root path",
    owner: "src/core/plugin-root.mjs",
    find: (text) => linesMatching(text, [
      /fileURLToPath\(\s*new URL\(\s*["'](?:\.\.\/?)+["']\s*,\s*import\.meta\.url\s*\)/g,
      /dirname\(\s*fileURLToPath\(\s*import\.meta\.url\s*\)\s*\)\s*,\s*["']\.\.["']/g,
      /dirname\(\s*dirname\(\s*fileURLToPath\(\s*import\.meta\.url\s*\)\s*\)\s*\)/g,
    ]),
  },
  {
    fact: "the run id pattern",
    owner: "src/core/pure/run-id.mjs",
    find: (text) => linesMatching(text, [/\[(?:0-9a-f|a-f0-9)\]\{16\}/g]),
  },
  {
    fact: "a list of stage names",
    owner: "src/core/pure/stages.mjs",
    find: (text) => [...text.matchAll(/\[[^[\]]*\]/g)]
      .filter((list) => new Set([...list[0].matchAll(/["']([a-z-]+)["']/g)].map((m) => m[1]).filter((name) => RECORD_STAGES.includes(name))).size >= 4)
      .map((list) => lineAt(text, list.index)),
  },
  {
    fact: "where run records live",
    owner: "src/core/run-store.mjs",
    find: (text) => linesMatching(text, [
      /["']\.claude["']\s*,\s*["']devcycle["']\s*,\s*["']runs["']/g,
      /["'`]\.claude\/devcycle\/runs["'`]/g,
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
    find: (text) => linesMatching(text, [
      /const\s+(\w+)\s*=\s*\[\]\s*;\s*eachRecord\([^;]*?,\s*\(\s*(\w+)\s*\)\s*=>\s*(?:\{\s*|void\s+)\1\.push\(\2\);?\s*\}?\s*\)/g,
    ]),
  },
  {
    fact: "reading a run record's lines",
    owner: "src/core/run-store.mjs",
    // Only in a file that reads run records: splitting and parsing other files is not this fact.
    find: (text) => (/\b(?:recordPath|runsDirForRepo|runsRoot)\b|run-store\.mjs/.test(text)
      ? linesMatching(text, [/\.split\(\s*(?:["'`]\\n["'`]|\/\\r\?\\n\/)\s*\)[\s\S]{0,300}?JSON\.parse\(\s*\w+\s*\)/g])
      : []),
    exceptions: { "scripts/doctor.mjs": "its loop keeps its session windows, until #603" },
  },
];

// One rule per thing a file can get wrong. `what` names the rule where one of its exceptions, each a
// file with its reason, is no longer needed.
const RULES = [
  ...FACTS.map(({ fact, owner, find, exceptions = {} }) => ({
    what: `stating ${fact}`,
    exceptions,
    check: ({ rel, text }) => (rel === owner ? [] : find(text).map((line) => ({ line, message: `states ${fact} again — import it from ${owner}` }))),
  })),
  {
    what: "importing from outside src/core/pure/",
    exceptions: {},
    check: (file) => (file.rel.startsWith(PURE) ? [
      ...importsOf(file).filter(({ target }) => !target.startsWith(PURE))
        .map(({ line, target }) => ({ line, message: `src/core/pure/ may import only src/core/pure/, not ${target}` })),
      ...linesMatching(file.text, [/(?<![\w.$])process(?![\w$])/g])
        .map((line) => ({ line, message: "src/core/pure/ runs without Node, so it may not use process" })),
    ] : []),
  },
  {
    what: "importing from outside src/core/",
    exceptions: {},
    check: (file) => (file.rel.startsWith(CORE) && !file.rel.startsWith(PURE)
      ? importsOf(file)
        .filter(({ target }) => !target.startsWith(CORE) && !target.startsWith("node:") && target !== PLATFORM)
        .map(({ line, target }) => ({ line, message: `src/core/ may import only src/core/, node: modules and ${PLATFORM}, not ${target}` }))
      : []),
  },
  {
    what: "importing a hook file",
    exceptions: {
      "scripts/perf-bench.mjs": "it times the hooks module",
      "scripts/on-device-launch.mjs": "it marks a standalone verify walk, until the second pull request of #601",
    },
    check: (file) => (file.rel.startsWith("scripts/") ? importsOf(file)
      .filter(({ target }) => target.startsWith("hooks/"))
      .map(({ line, target }) => ({ line, message: `scripts/ may not import ${target} — move the shared part to src/core/` })) : []),
  },
  {
    what: "passing on core exports",
    exceptions: {
      "scripts/md-field.mjs": "its importers take the parser and the readers together",
      "scripts/run-record.mjs": "playbooks/finishing-the-cycle.md and the tests import from it, until the last pull request of #601",
    },
    check: (file) => (file.rel.startsWith(CORE) ? [] : passedOn(file)),
  },
];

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
  const sources = files.map(({ rel, text }) => ({ rel, text: code(text) }));
  const perFile = sources.flatMap((file) => RULES.flatMap(({ what, exceptions, check }) => {
    const found = check(file);
    if (!(file.rel in exceptions)) return found.map((f) => ({ ...f, rel: file.rel }));
    return found.length ? [] : [{ rel: file.rel, line: 0, message: `its exception for ${what} is no longer needed — remove it from scripts/boundary-rules.mjs` }];
  })
    .sort((a, b) => a.line - b.line))
    .map(({ rel, line, message }) => (line ? `${rel}:${line}: ${message}` : `${rel}: ${message}`));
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
    ...schema.oneOf.flatMap(({ properties }) => ["stage", "entryStage"].filter((key) => properties[key]?.enum).flatMap((key) => {
      const kind = properties.kind.const;
      const group = key === "entryStage" ? ENTRY_STAGES : SCHEMA_GROUPS[kind] ?? ACTIVE_STAGES;
      return differs(`tests/fixtures/run-record.schema.json: ${kind}.${key}`, properties[key].enum, group);
    })),
  ];
}
