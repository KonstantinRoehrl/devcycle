// plan-check's `gateResolve` leg: every gate command a plan pins must resolve its executables in a
// scratch worktree at HEAD, so a gate naming a binary the machine lacks fails at planning, not at the
// first commit's proof. Each leg lives in the script that serves it (src/plan/plan-check.mjs).
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import platform from "../../workflows/lib/platform.js";
import { createdFiles, filesFieldValue, gateCommand, taskBlocks, taskFileMap, testFiles, verificationGate } from "../../scripts/task-files.mjs";
import { withDetachedWorktree } from "../../scripts/commit-proof.mjs";
import { readJsonOrNull } from "../core/json-file.mjs";

export const SHELL_BUILTINS = Object.freeze([":", ".", "[", "alias", "cd", "command", "echo", "eval", "exec", "exit", "export", "false", "printf", "pwd", "read", "set", "shift", "source", "test", "true", "type", "ulimit", "umask", "unset", "wait"]);

export const PACKAGE_RUNNERS = new Set(["npm", "pnpm", "yarn"]);

// A Test path counts as created: a new test file is listed under Test:, not Create:.
export const createdByTasks = (planText) => taskBlocks(planText).flatMap(({ text }) => {
  const files = filesFieldValue(text) ?? "";
  return [...createdFiles(files), ...testFiles(files)];
});

const ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

// The words of each `&&`, `||`, `;`, `|` or newline segment of `cmd`, one layer of quotes removed
// from each and leading `NAME=value` assignments dropped. An operator inside quotes separates nothing.
export function commandSegments(cmd) {
  const segments = [];
  let words = [];
  let word = "";
  let inWord = false;
  let quote = null;
  const endWord = () => {
    if (inWord) words.push(word);
    word = "";
    inWord = false;
  };
  const endSegment = () => {
    endWord();
    const at = words.findIndex((w) => !ASSIGNMENT_RE.test(w));
    if (at !== -1) segments.push(words.slice(at));
    words = [];
  };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (quote) {
      if (c === quote) quote = null;
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      inWord = true;
    } else if (/\s/.test(c) && c !== "\n") endWord();
    // A lone `&` stays in its word: it is `2>&1` or `&>`, not a separator.
    else if (c === "\n" || c === ";" || c === "|" || (c === "&" && cmd[i + 1] === "&")) {
      endSegment();
      if ((c === "|" || c === "&") && cmd[i + 1] === c) i++;
    } else {
      word += c;
      inWord = true;
    }
  }
  endSegment();
  return segments;
}

export const commandExecutables = (cmd) => commandSegments(cmd).map(([executable]) => executable);

// A token resolves as a shell would find it, where the plan's own tasks may create it.
function resolves(token, { worktree, created }) {
  if (SHELL_BUILTINS.includes(token) || token.includes("$")) return true;
  if (created.has(token.replace(/^\.\//, ""))) return true;
  if (token.includes("/")) return existsSync(isAbsolute(token) ? token : join(worktree, token));
  if (platform.resolveCommand(token) !== null) return true;
  return platform.resolveCommand(token, { env: { PATH: join(worktree, "node_modules", ".bin"), PATHEXT: process.env.PATHEXT } }) !== null;
}

// The package script a `npm|pnpm|yarn run <script>`, `run-script <script>` or `test` segment runs, or null.
export function packageScript([runner, verb, name]) {
  if (!PACKAGE_RUNNERS.has(runner)) return null;
  if (verb === "test") return "test";
  return (verb === "run" || verb === "run-script") && name ? name : null;
}

export const packageScripts = (worktree) => readJsonOrNull(join(worktree, "package.json"))?.scripts ?? {};

// The commands to pre-flight, each once under the first place that pins it.
function pinnedGates(planText) {
  const gates = new Map();
  const add = (cmd, label) => { if (cmd && !gates.has(cmd)) gates.set(cmd, label); };
  add(verificationGate(planText), "Verification gate");
  for (const { num } of taskBlocks(planText)) add(gateCommand(planText, num)?.cmd, `Task ${num}`);
  return gates;
}

export function gateResolveLeg(planText, { repoRoot = process.cwd(), draft = false } = {}) {
  const findings = [];
  const notes = [];
  const gates = pinnedGates(planText);
  if (draft || gates.size === 0) return { findings, notes };
  const created = new Set([...createdByTasks(planText)].map((p) => p.replace(/^\.\//, "")));
  const editsPackageJson = [...taskFileMap(planText).values()].some((files) => [...files].some((f) => f.endsWith("package.json")));
  // A script or tool a task adds to package.json is not at HEAD yet: that is a note, not a finding.
  const report = (message) => (editsPackageJson ? notes : findings).push(message);

  const preflight = (worktree) => {
    const ctx = { worktree, created };
    const scripts = packageScripts(worktree);
    const unresolved = (label, cmd, token, via) => `${label}: gate \`${cmd}\` runs \`${token}\`${via}, which a scratch worktree at HEAD does not resolve (no builtin, path, PATH binary or node_modules/.bin entry)`;
    for (const [cmd, label] of gates) {
      for (const words of commandSegments(cmd)) {
        if (!resolves(words[0], ctx)) report(unresolved(label, cmd, words[0], ""));
        const script = packageScript(words);
        if (script === null) continue;
        if (!(script in scripts)) {
          report(`${label}: gate \`${cmd}\` runs \`${words.join(" ")}\`, but package.json in a scratch worktree at HEAD has no script \`${script}\``);
          continue;
        }
        for (const token of commandExecutables(String(scripts[script])))
          if (!resolves(token, ctx)) report(unresolved(label, cmd, token, ` (package.json script \`${script}\`)`));
      }
    }
  };

  try {
    const result = withDetachedWorktree(repoRoot, "HEAD", preflight, { prefix: "devcycle-gate-resolve-" });
    if (!result.added) notes.push(`gates not pre-flighted: ${result.error}`);
  } catch (err) {
    notes.push(`gates not pre-flighted: ${err.message}`);
  }
  return { findings, notes };
}
