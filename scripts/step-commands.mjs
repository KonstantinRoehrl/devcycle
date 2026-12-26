// The commands a plan task's brief prescribes, and plan-check's two `briefCompleteness` rules about them:
// a green-green baseline step runs the command its evidence is captured with (a finding), and a step
// command that runs a gate tool across the repo for a one-package task is reported (a note).
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, posix, resolve } from "node:path";
import { fieldValue, lineFences, pinnedTestCommand, verificationGate } from "./task-files.mjs";
import { PACKAGE_RUNNERS, SHELL_BUILTINS, commandSegments, packageScript, packageScripts } from "./gate-resolve-check.mjs";
import { packageRoots } from "./review-risk.mjs";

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

function stepLines(block) {
  const fences = lineFences(block);
  return block.split("\n").flatMap((line, i) => (!fences[i] && STEP_LINE_RE.test(line) ? [i] : []));
}

// Only a written **Test command:** line counts: the command inferred from a step naming its test file
// would let a shortened baseline match itself.
export function baselineErrors(num, block, planText) {
  if ((fieldValue(block, "Evidence") ?? "").split(/\s+/)[0] !== "green-green") return [];
  const gate = verificationGate(planText);
  if (gate === null) return [];
  const [first, next = Infinity] = stepLines(block);
  const step = briefCommands(block).filter((c) => c.line >= first && c.line < next).map((c) => c.command);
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

export function wideCommandNotes(num, block, files, { planText, repoRoot }) {
  // packageRoots never returns on an absolute path when the root holds no manifest.
  const inside = files.map((f) => posix.normalize(f)).filter((f) => !isAbsolute(f) && f.split("/")[0] !== "..");
  const packages = packageRoots(inside, repoRoot);
  const gate = verificationGate(planText);
  if (packages.length !== 1 || packages[0] === "." || gate === null) return [];
  const [pkg] = packages;
  const tools = gateTools(gate, repoRoot);
  const scopes = [pkg, posix.basename(pkg), manifestName(repoRoot, pkg), ...inside.map((f) => posix.basename(f))].filter(Boolean);
  const namesScope = new RegExp(`(?<![\\w-])(?:${scopes.map(escapeRegExp).join("|")})(?![\\w-])`);
  const [firstStep] = stepLines(block);
  const commands = new Set(briefCommands(block).filter((c) => c.line >= firstStep).map((c) => c.command));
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
