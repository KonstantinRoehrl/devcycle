// The commands a plan task's brief prescribes, and plan-check's rules about them. For `briefCompleteness`: a
// green-green baseline step runs the command its evidence is captured with (a finding), and a step
// command that runs a gate tool across the repo for a one-package task is reported (a note). For
// `briefFacts`: a test selector of a test command that matches no test file is returned to that leg.
import { existsSync, globSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, matchesGlob, posix, resolve } from "node:path";
import { fieldValue, isRedIfForm, isTestPath, lineFences, pinnedTestCommand, verificationGate } from "./task-files.mjs";
import { MARKER_RE } from "./authored-claims-check.mjs";
import { PACKAGE_RUNNERS, SHELL_BUILTINS, commandSegments, packageScript, packageScripts } from "./gate-resolve-check.mjs";
import { packageRoots } from "./review-risk.mjs";
import { NEGATION } from "./plan-relations.mjs";

export const SHELL_FENCE_INFO = new Set(["bash", "sh", "zsh", "shell", "console"]);
const CODE_SPAN_RE = /(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/g;
export const COMMAND_LINE_RE = /^(?:\$\s+)?(?:[A-Za-z_]\w*=\S*\s+)*(?:node|npm|npx|pnpm|yarn|bun|deno|python3?|pytest|go|cargo|git|make|sh|bash|env|claude|jest|vitest|tsc|php|composer|dotnet|mvn|gradle|ruby|rspec|cd)(?:\s|$)/;
const STEP_LINE_RE = /^\s*- \[[ xX]\] /;
// The capture helper run by node, which runs the pinned command itself.
const CAPTURE_CALL_RE = /^(?:[A-Za-z_]\w*=\S*\s+)*node\s+["']?(?:[^"'\s]*\/)?scripts\/capture-evidence\.mjs["']?(?:\s|$)/;

// A command wrapped with a trailing `\` is one logical line, reported at the line it starts on. A `#`
// comment ends at its own line break, even when it ends in `\`, so it never carries into the line below.
export function logicalLines(lines) {
  const joined = [];
  let carry = "", start = null;
  for (const [i, line] of lines.entries()) {
    const text = line.trim();
    if (text.startsWith("#")) joined.push({ at: i, text });
    else if (text.endsWith("\\")) {
      start ??= i;
      carry += `${text.slice(0, -1).trimEnd()} `;
    } else {
      joined.push({ at: start ?? i, text: (carry + text).trim() });
      carry = "";
      start = null;
    }
  }
  if (carry) joined.push({ at: start, text: carry.trim() });
  return joined;
}

// Escapes and quoted strings are matched so a `#` inside them survives. It runs over a whole fence body,
// because a string may close on a later line; an unbalanced quote keeps the rest of its line.
const COMMENT_RE = /\\.|'[^']*'|"(?:\\.|[^"\\])*"|["'].*|(?<!\S)#.*/g;

function fenceCommands(lines) {
  const body = lines.map((line) => line.trim().replace(/^\$\s+/, "")).join("\n");
  return logicalLines(body.replace(COMMENT_RE, (part) => (part.startsWith("#") ? "" : part)).split("\n"));
}

// Every inline code span and every command of a shell fence, with its 0-based line. Other fences hold
// test code, whose commands no shell is asked to run.
export function briefCommands(block) {
  const found = [];
  const fences = lineFences(block);
  const lines = block.split("\n");
  for (const [i, line] of lines.entries()) {
    const fence = fences[i];
    if (!fence) {
      for (const span of line.matchAll(CODE_SPAN_RE)) found.push({ line: i, command: span[2].trim() });
    } else if (i === fence.open && SHELL_FENCE_INFO.has(fence.info)) {
      for (const { at, text } of fenceCommands(lines.slice(i + 1, fence.close ?? undefined)))
        if (text) found.push({ line: i + 1 + at, command: text });
    }
  }
  return found;
}

export function stepLines(block) {
  const fences = lineFences(block);
  return block.split("\n").flatMap((line, i) => (!fences[i] && STEP_LINE_RE.test(line) ? [i] : []));
}

// The commands of the steps: everything from the first one on. A `Red if` line names breakage, not a command to run.
function stepCommands(block) {
  const lines = block.split("\n");
  const [first = Infinity] = stepLines(block);
  return briefCommands(block).filter(({ line }) => line >= first && !isRedIfForm(lines[line]));
}

// How a later paragraph marks its fence as not to be run: "do not run", "never typed", "reference only".
const NOT_TO_BE_RUN_RE = new RegExp(`\\breference only\\b|${NEGATION}(?:[\\s*]+(?:ever|also|yet|to|try|be))*[\\s*]+(?:run|typed?|executed?)\\b`, "i");
const HEADING_RE = /^#{1,6}\s/;

// Whether the fence opening at line `open` is a step's. It is, unless the text leading into it is a later
// paragraph that stands under a heading or marks the fence as not to be run, and does not `ask` for it anyway.
// Other fences, claim markers and `Red if` lines lead into nothing and are passed over.
export function fenceInStep(block, open, asks) {
  const lines = block.split("\n");
  const fences = lineFences(block);
  const isText = (i) => !fences[i] && lines[i].trim() !== "";
  const step = stepLines(block).findLast((i) => i < open);
  if (step === undefined) return false;
  const headed = lines.slice(step, open).some((line, i) => !fences[step + i] && HEADING_RE.test(line));
  for (let i = open - 1; i >= step; i--) {
    if (!isText(i) || isRedIfForm(lines[i]) || lines[i].trim().search(MARKER_RE) === 0) continue;
    let start = i;
    while (!STEP_LINE_RE.test(lines[start]) && isText(start - 1)) start--;
    const lead = lines.slice(start, i + 1).join(" ");
    return STEP_LINE_RE.test(lines[start]) || /^\s/.test(lead) || asks(lead) || (!headed && !NOT_TO_BE_RUN_RE.test(lead));
  }
  return false;
}

// Only a written **Test command:** line counts: the command inferred from a step naming its test file
// would let a shortened baseline match itself.
export function baselineErrors(num, block, planText) {
  if ((fieldValue(block, "Evidence") ?? "").split(/\s+/)[0] !== "green-green") return [];
  const gate = verificationGate(planText);
  if (gate === null) return [];
  const [, next = Infinity] = stepLines(block);
  const step = stepCommands(block).filter((c) => c.line < next).map((c) => c.command);
  const pinned = pinnedTestCommand(block);
  const named = step.filter((command) => COMMAND_LINE_RE.test(command));
  if (named.length === 0 || step.some((command) => command === gate || command === pinned || CAPTURE_CALL_RE.test(command))) return [];
  const remedy = pinned
    ? `run the task's **Test command:** \`${pinned}\` or the plan's **Verification gate:** \`${gate}\``
    : `run the plan's **Verification gate:** \`${gate}\`, or declare the narrower command on a **Test command:** line`;
  return [`Task ${num}: its baseline step runs ${named.map((command) => `\`${command}\``).join(" and ")}, not the command its evidence is captured with — ${remedy} (references/plan-task-format.md § The task block)`];
}

const RUNNERS = new Set(["npx", "bunx"]);
const RUNNER_VERBS = new Set(["npm exec", "pnpm exec", "pnpm dlx", "yarn exec", "yarn dlx", "bun x"]);
const INTERPRETERS = new Set(["node", "deno", "bun", "python", "python3", "ruby", "php"]);
// Like `-m`, these name nothing to run without the word after them.
const SCRIPT_VERBS = new Set(["bun run", "deno run", "deno task"]);
const SUBCOMMAND_RE = /^[A-Za-z][\w:-]*$/;
// File housekeeping around a gate's tools: none of it checks the repo.
const SETUP_COMMANDS = new Set(["mkdir", "rm", "cp", "mv", "touch"]);
const DIR_OPTIONS = new Set(["--prefix", "--dir", "-C", "--cwd"]);
const WORKSPACE_OPTIONS = new Set(["--workspace", "-w", "--filter", "-F"]);

// A package-manager segment without the options ahead of its subcommand and script name, the
// directory they move it to, and whether they point it away from the repo as a whole.
function managerCall(segment) {
  const [name, ...rest] = segment;
  let dir = ".";
  let narrowed = false;
  if (!PACKAGE_RUNNERS.has(name)) return { words: segment, dir, narrowed };
  const words = [name];
  let i = 0;
  while (i < rest.length && (words.length === 1 || (words.length === 2 && /^run(-script)?$/.test(words[1])))) {
    const word = rest[i++];
    if (!word.startsWith("-")) {
      words.push(word);
      continue;
    }
    const [option, inline] = word.split("=");
    // pnpm's -w is --workspace-root: it takes no value.
    const workspace = WORKSPACE_OPTIONS.has(option) && !(name === "pnpm" && option === "-w");
    if (!workspace && !DIR_OPTIONS.has(option)) continue;
    const value = inline ?? rest[i++];
    if (!workspace) dir = value ?? ".";
    narrowed = true;
  }
  return { words: [...words, ...rest.slice(i)], dir, narrowed };
}

// A segment's words without its package runner, a package script spelled `<manager> run <script>`.
function invocation(call) {
  const { words: segment } = managerCall(call);
  let start = RUNNERS.has(segment[0]) ? 1 : RUNNER_VERBS.has(`${segment[0]} ${segment[1]}`) ? 2 : 0;
  if (start) while (segment[start]?.startsWith("-")) start++;
  const words = segment.slice(start);
  const script = packageScript(words);
  return script === null ? words : [words[0], "run", script, ...words.slice(words[1] === "test" ? 2 : 3)];
}

// An interpreter's first argument is part of what it runs: `python manage.py` is a tool, and
// `node --test` never matches `node tool.mjs`.
function interpreterWords(words) {
  const [name, next, third] = words;
  if (!next) return null;
  if (next === "-m") return words.slice(0, 3);
  if (SCRIPT_VERBS.has(`${name} ${next}`)) return third && !third.startsWith("-") ? words.slice(0, 3) : null;
  return words.slice(0, 2);
}

// The leading words that identify what an invocation runs, or null when it names no tool.
function toolWords(words, repoRoot) {
  const [name, next] = words;
  if (!name || SHELL_BUILTINS.includes(name) || SETUP_COMMANDS.has(name)) return null;
  // A package manager's next word is always its subcommand, even where a directory shares the name.
  if (PACKAGE_RUNNERS.has(name) && packageScript(words) === null) return next ? [name, next] : null;
  if (INTERPRETERS.has(name)) return interpreterWords(words);
  if (packageScript(words) !== null) return words.slice(0, 3);
  return next && SUBCOMMAND_RE.test(next) && !existsSync(join(repoRoot, next)) ? [name, next] : [name];
}

function gateTools(gate, repoRoot) {
  return commandSegments(gate).flatMap((segment) => {
    const { words, dir } = managerCall(segment);
    const cwd = resolve(repoRoot, dir);
    const scripts = packageScripts(cwd);
    const script = packageScript(words);
    const tools = [toolWords(invocation(segment), repoRoot)];
    if (script !== null && Object.hasOwn(scripts, script))
      tools.push(...commandSegments(String(scripts[script])).map((inner) => toolWords(invocation(inner), cwd)));
    return tools.filter(Boolean);
  });
}

function manifestName(repoRoot, pkg) {
  try {
    return JSON.parse(readFileSync(join(repoRoot, pkg, "package.json"), "utf8")).name;
  } catch {
    return undefined;
  }
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// packageRoots never returns on an absolute path when the root holds no manifest.
const insideRepo = (files) => files.map((f) => posix.normalize(f)).filter((f) => !isAbsolute(f) && f.split("/")[0] !== "..");

export function wideCommandNotes(num, block, files, { planText, repoRoot }) {
  const inside = insideRepo(files);
  const packages = packageRoots(inside, repoRoot);
  const gate = verificationGate(planText);
  if (packages.length !== 1 || packages[0] === "." || gate === null) return [];
  const [pkg] = packages;
  const tools = gateTools(gate, repoRoot);
  const scopes = [pkg, posix.basename(pkg), manifestName(repoRoot, pkg), ...inside.map((f) => posix.basename(f))].filter(Boolean);
  const namesScope = new RegExp(`(?<![\\w-])(?:${scopes.map(escapeRegExp).join("|")})(?![\\w-])`);
  const commands = new Set(stepCommands(block).map((c) => c.command));
  const runsGateTool = (command) => commandSegments(command).some((segment) => {
    if (managerCall(segment).narrowed) return false;
    const words = invocation(segment);
    return tools.some((tool) => tool.every((word, i) => words[i] === word));
  });
  return [...commands]
    .filter((command) => command !== gate && !namesScope.test(command) && runsGateTool(command))
    .map((command) => `Task ${num}: step command \`${command}\` runs across the whole repo, while the task's files all sit in ${pkg} — ` +
      "scope it to that package where the tool has a scoped form (references/plan-task-format.md § The task block)");
}

// A segment that runs a test runner by name, or a package's test script. The runner itself is never
// started: a dry run needs installed dependencies, and a path that matches nothing is what fails.
const TEST_RUN_RE = /(?:^|\s)(?:(?:npx|bunx)\s+)?(?:(?:ng|playwright|supabase|deno|bun|go|cargo)\s+test|(?:npm|pnpm|yarn)\s+(?:run\s+)?test\S*|vitest|jest|mocha|pytest|node\s(?:.*\s)?--test)(?=\s|$)/;
const SELECTOR_OPTION_RE = /^--(?:include|testPathPatterns?|runTestsByPath)$/;
// These read a path argument as a filter on test file paths, not as a path. A package's test script
// counts: what it runs is unknown here.
const FILTER_RUN_RE = /(?:^|\s)(?:vitest|jest|(?:playwright|bun)\s+test|(?:npm|pnpm|yarn)\s+(?:run\s+)?test\S*)(?=\s|$)/;
const FILTER_OPTION_RE = /^--testPathPatterns?$/;
// A placeholder, a variable, a regular expression or Go's mid-path `...` names no path.
const NOT_A_SELECTOR_RE = /[$<>…{}()|\\^]|(?:^|\/)\.\.\.\//;
// Directories a runner is pointed at beyond isTestPath's own, whose files need no test name.
const RUNNER_DIR_RE = /(?:^|\/)(?:specs|e2e)\//;
const countsAsTest = (path) => isTestPath(path) || RUNNER_DIR_RE.test(path);
const TEST_NAME_PART_RE = /\.(?:test|spec)\.|_test\.|(?:^|\/)test_/;
// A directory is read as a selector only where what sits in it can answer it.
const namesATest = (word) => countsAsTest(`${word}/`) || TEST_NAME_PART_RE.test(word);
const GLOB_RE = /[*?[]/;
// The word after a redirect operator or an output option is a file, not a selector. A target glued to
// its operator needs no entry: NOT_A_SELECTOR_RE drops a word with `<` or `>`.
const FILE_VALUE_NEXT_RE = /^(?:(?:\d*|&)>>?|>&|<|--(?:junit-?xml|junit-path|log-file|html|output|output-?[Ff]ile(?:\.\w+)?|coverageDirectory|test-reporter-destination)|-coverprofile)$/;

// The path-shaped test selectors of one segment: the value of an include option, and each positional
// argument that names a test file, a test directory or a glob of them. `filter` marks one the runner
// matches against test file paths.
function segmentSelectors(words) {
  const filters = FILTER_RUN_RE.test(words.join(" ")) && !words.includes("--runTestsByPath");
  const selectors = [];
  for (let i = 1; i < words.length; i++) {
    if (FILE_VALUE_NEXT_RE.test(words[i])) {
      i++;
      continue;
    }
    const [option, inline] = words[i].split(/=(.*)/s);
    if (SELECTOR_OPTION_RE.test(option)) selectors.push({ path: inline ?? words[++i], filter: FILTER_OPTION_RE.test(option) });
    else if (!words[i].startsWith("-") && words[i].includes("/") && namesATest(words[i])) {
      // Go's `dir/...` is every package under `dir`; a filtering runner also takes `file:line`.
      const path = words[i].split("::")[0].replace(/\/\.\.\.$/, "");
      selectors.push({ path: filters ? path.replace(/(?::\d+)+$/, "") : path, filter: filters });
    }
  }
  return selectors.filter(({ path }) => path && !NOT_A_SELECTOR_RE.test(path) && !isAbsolute(path) && !path.startsWith("~"));
}

const filesMatching = (pattern, cwd) =>
  globSync(pattern, { cwd, exclude: (name) => String(name).split(/[\\/]/).includes("node_modules") })
    .map((file) => file.split("\\").join("/"));

// Whether `path`, a file, a directory or a glob under the repo root, holds a test file on disk or in `created`.
// A name on disk or listed by a task is meant as written: a framework's `[id]` directory is no glob.
function selectsATest(path, { repoRoot, created }) {
  const base = path.replace(/\/+$/, "");
  const glob = GLOB_RE.test(base);
  if (created.some((file) => file === base || (countsAsTest(file) && (file.startsWith(`${base}/`) || (glob && matchesGlob(file, base)))))) return true;
  const full = join(repoRoot, base);
  const onDisk = existsSync(full);
  if (onDisk && !statSync(full).isDirectory()) return true;
  const pattern = onDisk ? `${base.replaceAll("[", "[[]")}/**/*` : glob ? base : `${base}/**/*`;
  return filesMatching(pattern, repoRoot).some(countsAsTest);
}

// A filter is plan text. NOT_A_SELECTOR_RE lets no group through, so its matching time grows only as a power of
// its quantifier count, and past this many one filter can hold plan-check for hours.
const MAX_QUANTIFIERS = 2;
const QUANTIFIER_RE = /[*+?]\??/g;

// Whether a test file under `dir`, on disk or in `created`, has a path that `filter` is part of or
// matches as a regular expression of at most MAX_QUANTIFIERS quantifiers.
function filtersATest(filter, dir, { repoRoot, created }) {
  const part = posix.normalize(filter);
  let regex = null;
  try {
    if ((part.match(QUANTIFIER_RE)?.length ?? 0) <= MAX_QUANTIFIERS) regex = new RegExp(part);
  } catch {
    // Not a regular expression: only the substring counts.
  }
  const root = posix.relative(".", dir);
  const under = root && `${root}/`;
  const files = [...created.filter((file) => file.startsWith(under)), ...filesMatching("**/*", join(repoRoot, root)).map((file) => under + file)];
  return files.some((file) => countsAsTest(file) && (file.includes(part) || regex?.test(file)));
}

// COMMAND_LINE_RE names few of TEST_RUN_RE's runners, so a command that opens with one is read too.
function opensWithRunner(command) {
  const [words = []] = commandSegments(command.replace(/^\$\s+/, ""));
  return words[0] === "bunx" || TEST_RUN_RE.exec(words.join(" "))?.index === 0;
}

// Each test selector of the **Test command:** line and the step commands that matches no test file in the
// working tree and none in `created`, the paths the plan's tasks write, as `{ selector, command }`. A
// selector resolves from the directory an earlier `cd` segment, or the manager's own option, moves to. With
// neither, the packages of the task's `files` count beside the repo root: a step often says "from `web/`" in
// prose. `selector` is the path the message and an override name.
export function unmatchedSelectors(block, { repoRoot, created, files }) {
  const stepped = stepCommands(block).map((c) => c.command);
  const commands = new Set([pinnedTestCommand(block), ...stepped].filter((c) => c && (COMMAND_LINE_RE.test(c) || opensWithRunner(c))));
  const paths = [...created];
  const homes = [".", ...packageRoots(insideRepo(files), repoRoot)];
  const missed = new Map();
  for (const command of commands) {
    // The words of a command substitution are another command's.
    if (/\$\(|`/.test(command)) continue;
    let cwd = ".";
    for (const words of commandSegments(command)) {
      if (words[0] === "cd") {
        cwd = words[1] && !NOT_A_SELECTOR_RE.test(words[1]) && !isAbsolute(words[1]) ? posix.join(cwd, words[1]) : null;
        continue;
      }
      const call = managerCall(words);
      if (cwd === null || !TEST_RUN_RE.test(call.words.join(" "))) continue;
      const dir = posix.join(cwd, call.dir);
      for (const { path, filter } of segmentSelectors(call.words)) {
        const selector = posix.join(dir, path);
        const from = dir === "." ? homes : ["."];
        if (selector.startsWith("..") || missed.has(selector)) continue;
        if (from.some((home) => selectsATest(posix.join(home, selector), { repoRoot, created: paths }))) continue;
        if (!filter || !filtersATest(path, dir, { repoRoot, created: paths })) missed.set(selector, command);
      }
    }
  }
  return [...missed].map(([selector, command]) => ({ selector, command }));
}
