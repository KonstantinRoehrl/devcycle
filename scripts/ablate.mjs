#!/usr/bin/env node
// Owns the promise proof (docs/design/README.md § 19): it reads each promise's guard lines, runs the
// guard's named test on an unmodified copy of the checkout, removes the rule the guard protects in a
// fresh copy, and runs the test again, so a guard that stays green without its rule is reported.
// `--file <path>` applies the same removal to every section of one instruction file, as a report that
// never gates. The guard-line grammar is documented in § 19 itself; parseGuards is its parser.
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, extname, join } from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { parseFlags } from "./cli-flags.mjs";
import { DESIGN_DOC } from "./doc-paths.mjs";
import { sections } from "./md-sections.mjs";
import { makeTempDir } from "./temp-dir.mjs";
import { trackedFiles } from "./validate.mjs";

const RUN_TIMEOUT_MS = 120_000;
const USAGE =
  "usage: node scripts/ablate.mjs --promises [--json] [--concurrency <n>] | --file <path> [--concurrency <n>]";

const ID = "P[1-9][a-z]?(?:-[a-z0-9]+)*";
const GUARD = new RegExp(
  "^\\s+- `(" + ID + ")` guard `(tests/unit/[\\w.-]+\\.test\\.mjs)` \"([^\"]+)\" remove (section|lines|file) (?:`([^`]+)` in )?`([^`]+)`\\s*$"
);
const EVAL = new RegExp("^\\s+- `(" + ID + ")` eval `(evals/[^`]+)` \\(authored, never run\\)\\s*$");
const PROMISE = /^- \*\*(P\d+)\*\*/;
const CHILD = /^\s+- `P/;
const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;
const HEADING = /^(#{1,6})\s+(.*?)\s*$/;
const bare = (line) => (line.endsWith("\r") ? line.slice(0, -1) : line);
const isScript = (rel) => [".mjs", ".js", ".cjs"].includes(extname(rel));
const COMMENTS = /^#!.*|\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm;
// The two errors only a lost binding raises. Any other uncaught error can be the very behaviour the
// guard changes, such as a refusal thrown on purpose.
const LOST_NAME = /^(?:ReferenceError: (\S+) is not defined|SyntaxError: The requested module .+ does not provide an export named '([^']+)')$/;

// The guards and eval cases § 19 lists, and one error per line that breaks the grammar.
export function parseGuards(designText) {
  const guards = [];
  const evals = [];
  const errors = [];
  const section = sections(designText).find((s) => /^19\.\s+Promises\b/.test(s.heading));
  if (!section) return { guards, evals, errors: ["no `## 19. Promises` section to read the guards from"] };
  const seen = new Set();
  let open = null; // the promise bullet whose child lines are being read
  const closeBullet = () => {
    if (open && !open.children) errors.push(`promise ${open.id} has no guard or eval line: ${open.line}`);
  };
  for (const raw of section.text.split("\n")) {
    const line = bare(raw);
    const promise = PROMISE.exec(line);
    if (promise) {
      closeBullet();
      open = { id: promise[1], line, children: 0 };
      continue;
    }
    if (!CHILD.test(line)) continue;
    if (open) open.children++;
    const bad = (why) => errors.push(`${why}: ${line.trim()}`);
    const evalLine = EVAL.exec(line);
    const guard = GUARD.exec(line);
    const id = (evalLine ?? guard)?.[1];
    if (!id) {
      bad("not a guard or eval line");
      continue;
    }
    if (seen.has(id)) {
      bad(`duplicate id ${id}`);
      continue;
    }
    seen.add(id);
    const promiseId = /^P\d+/.exec(id)[0];
    if (evalLine) {
      evals.push({ id, promise: promiseId, dir: evalLine[2] });
      continue;
    }
    const [, , file, name, kind, target, path] = guard;
    if (kind === "file")
      bad(`a promise guard may not remove a whole file, which only breaks the test's import (${id}): remove the lines that decide the clause`);
    else if (!target) bad(`a ${kind} removal needs a target (${id})`);
    else if (kind === "lines" && !validRegExp(target)) bad(`the target of ${id} is not a regular expression`);
    else guards.push({ id, promise: promiseId, file, name, removal: { kind, target, path } });
  }
  closeBullet();
  return { guards, evals, errors };
}

function validRegExp(source) {
  try {
    new RegExp(source);
    return true;
  } catch {
    return false;
  }
}

// `lines` drops every line the target matches; `section` drops a heading line and everything up to the
// next heading of the same or a higher level outside fences. `null` when nothing matched.
export function applyRemoval(text, { kind, target }) {
  const endsWithNewline = text.endsWith("\n");
  const lines = text.split("\n");
  if (endsWithNewline) lines.pop();
  const kept = kind === "lines" ? dropLines(lines, new RegExp(target)) : dropSection(lines, target);
  if (!kept || kept.length === lines.length) return null;
  return kept.join("\n") + (endsWithNewline && kept.length ? "\n" : "");
}

const dropLines = (lines, re) => lines.filter((line) => !re.test(bare(line)));

function dropSection(lines, heading) {
  const level = HEADING.exec(heading)?.[1].length;
  if (!level) return null;
  let fence = null; // the open fence's opening run, or null outside one
  let from = -1;
  let to = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const line = bare(lines[i]);
    const f = FENCE.exec(line);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) fence = null;
    } else if (f) fence = f[1];
    else if (from < 0) {
      if (line === heading) from = i;
    } else if ((HEADING.exec(line)?.[1].length ?? 7) <= level) {
      to = i;
      break;
    }
  }
  return from < 0 ? null : [...lines.slice(0, from), ...lines.slice(to)];
}

// A copy of the tracked files under a fresh temp directory. A path the index lists but the working tree
// no longer has (a staged deletion) is skipped.
function copyTree(root, files) {
  const dir = makeTempDir("ablate-");
  for (const rel of files) {
    const from = join(root, rel);
    if (!existsSync(from)) continue;
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    cpSync(from, join(dir, rel));
  }
  return dir;
}

// Loaded into every Node process a test run starts, so an error a script leaves uncaught is recorded
// even though the test sees only that script's output.
function crashProbe(log) {
  const source =
    `import { appendFileSync } from "node:fs";process.on("uncaughtExceptionMonitor", (e) => ` +
    `appendFileSync(${JSON.stringify(log)}, String(e?.name) + ": " + String(e?.message).split("\\n")[0] + "\\n"));`;
  return `--import=data:text/javascript,${encodeURIComponent(source)}`;
}

// `NODE_TEST_CONTEXT` would make a child `node --test` report to this process's runner instead of
// printing TAP; a drive token would let the copy's tests act as the driven session.
function childEnv(nodeOption) {
  const env = { ...process.env };
  if (nodeOption) env.NODE_OPTIONS = [env.NODE_OPTIONS, nodeOption].filter(Boolean).join(" ");
  delete env.NODE_TEST_CONTEXT;
  delete env.DEVCYCLE_DRIVE_TOKEN;
  return env;
}

function runNode(args, cwd, nodeOption) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd, env: childEnv(nodeOption), stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let timedOut = false;
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.resume();
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, RUN_TIMEOUT_MS);
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, timedOut });
    });
  });
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// One test file run in `cwd`, narrowed to the test `name` when given: the tests it ran, the names that failed
// and the errors its processes left uncaught.
async function runTests(cwd, file, name) {
  const args = ["--test", "--test-isolation=none", "--test-reporter=tap"];
  if (name !== undefined) args.push(`--test-name-pattern=^${escapeRegExp(name)}$`);
  const scratch = makeTempDir("ablate-crashes-");
  const log = join(scratch, "uncaught");
  const run = await runNode([...args, file], cwd, crashProbe(log));
  const uncaught = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
  rmSync(scratch, { recursive: true, force: true });
  const count = (re) => Number(re.exec(run.stdout)?.[1] ?? 0);
  return {
    uncaught,
    timedOut: run.timedOut,
    green: run.status === 0 && count(/^# fail (\d+)$/m) === 0,
    tests: count(/^# tests (\d+)$/m),
    // TAP escapes a backslash and `#` in a name; a guard's name is compared unescaped.
    failed: [...run.stdout.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1].replace(/\\([\\#])/g, "$1")),
  };
}

async function pool(items, limit, task) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await task(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// Why the guard's baseline run on the unmodified copy does not count, or null when it is green.
function baselineFailure(run) {
  if (run.timedOut) return "timed out";
  if (run.tests === 0) return "matched no test";
  return run.green ? null : "red before removal";
}

// Whether `rel` still parses after a removal, so a removal that only broke the file is not mistaken for
// the rule's guard going red.
async function parses(dir, rel) {
  const path = join(dir, rel);
  if (isScript(rel)) return (await runNode(["--check", path], dir)).status === 0;
  if (extname(rel) === ".json") {
    try {
      JSON.parse(readFileSync(path, "utf8"));
    } catch {
      return false;
    }
  }
  return true;
}

// A removal that leaves no code behind is a whole-file removal, whatever lines name it.
const leavesNothing = (text, rel) => !(isScript(rel) ? text.replace(COMMENTS, "") : text).trim();

// Whether an uncaught error reports a name that a removed line mentions: the removal deleted its binding.
function lostRemovedName(error, { kind, target }, original) {
  const found = LOST_NAME.exec(error);
  if (!found || kind !== "lines") return false;
  const word = new RegExp(`(?<![\\w$])${escapeRegExp(found[1] ?? found[2])}(?![\\w$])`);
  const removed = new RegExp(target);
  return original.split("\n").some((line) => removed.test(bare(line)) && word.test(line));
}

// Removes the guard's rule in a fresh copy and reruns its test: a failure reason, or null when it went red.
async function proveRemoval(root, files, guard) {
  const dir = copyTree(root, files);
  try {
    const { kind, target, path } = guard.removal;
    const abs = join(dir, path);
    const original = existsSync(abs) ? readFileSync(abs, "utf8") : null;
    const removed = original === null ? null : applyRemoval(original, { kind, target });
    if (removed === null) return "removal matched nothing";
    if (leavesNothing(removed, path)) return `removal leaves no code in ${path}, which is a whole-file removal`;
    writeFileSync(abs, removed);
    if (!(await parses(dir, path))) return `removal breaks ${path} syntax`;
    const run = await runTests(dir, guard.file, guard.name);
    if (run.timedOut) return "timed out";
    if (run.tests === 0) return "matched no test";
    if (run.green) return "stays green after removal";
    // A test file that fails to load is red under its own path, never under the guard's test.
    if (!run.failed.includes(guard.name)) return "removal breaks the test's import, so the test never ran";
    const crash = run.uncaught.find((error) => lostRemovedName(error, guard.removal, original));
    return crash ? `removal deletes a name that a script the test runs still uses (${crash})` : null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function promisesMode(root, { json, concurrency }) {
  const designPath = join(root, DESIGN_DOC);
  const { guards, evals, errors } = parseGuards(existsSync(designPath) ? readFileSync(designPath, "utf8") : "");
  if (!existsSync(designPath)) errors.push(`${DESIGN_DOC} not found`);
  for (const e of evals) if (!existsSync(join(root, e.dir, "prompt.md"))) errors.push(`${e.id}: ${e.dir}/prompt.md not found`);
  const files = trackedFiles(root);
  if (!files) errors.push("ablate: needs a git checkout");
  if (errors.length) {
    if (json) console.log(JSON.stringify({ guards: [], evals: [], errors }, null, 2));
    else for (const e of errors) console.error(e.startsWith("ablate:") ? e : `ablate: ${e}`);
    return 1;
  }
  const base = copyTree(root, files);
  const baselines = await pool(guards, concurrency, (g) => runTests(base, g.file, g.name));
  rmSync(base, { recursive: true, force: true });
  const reasons = await pool(guards, concurrency, (g, i) => baselineFailure(baselines[i]) ?? proveRemoval(root, files, g));
  const failed = reasons.filter(Boolean).length;
  if (json) {
    const result = guards.map((g, i) => ({ id: g.id, status: reasons[i] ? "failed" : "proven", ...(reasons[i] && { reason: reasons[i] }) }));
    console.log(JSON.stringify({ guards: result, evals: evals.map(({ id, dir }) => ({ id, dir })), errors: [] }, null, 2));
  } else {
    guards.forEach((g, i) =>
      console.log(reasons[i] ? `ablate: ${g.id} failed: ${reasons[i]}` : `ablate: ${g.id} proven (${g.file} › ${g.name})`)
    );
    for (const e of evals) console.log(`ablate: ${e.id} eval ${e.dir} (authored, never run)`);
    console.log(
      failed
        ? `ablate: ${failed} of ${guards.length} guard(s) failed`
        : `ablate: ${guards.length} guard(s) proven, ${evals.length} eval case(s) unverified`
    );
  }
  return failed ? 1 : 0;
}

// Which tests go red as each section of `path` is removed alone. A report: it exits 0 once the
// unmodified checkout is green.
async function fileMode(root, path, { concurrency }) {
  const files = trackedFiles(root);
  if (!files) {
    console.error("ablate: needs a git checkout");
    return 1;
  }
  if (!existsSync(join(root, path))) {
    console.error(`ablate: ${path} not found`);
    return 2;
  }
  const text = readFileSync(join(root, path), "utf8");
  const candidates = files.filter(
    (f) => /^tests\/unit\/[^/]+\.test\.mjs$/.test(f) && existsSync(join(root, f)) && readFileSync(join(root, f), "utf8").includes(path)
  );
  if (!candidates.length) {
    console.log(`ablate: ${path}: no test file names it`);
    return 0;
  }
  const base = copyTree(root, files);
  const baseline = await pool(candidates, concurrency, (f) => runTests(base, f));
  rmSync(base, { recursive: true, force: true });
  const red = candidates.filter((_, i) => !baseline[i].green);
  if (red.length) {
    for (const f of red) console.log(`ablate: baseline red: ${f}`);
    return 1;
  }
  let cursor = 0;
  const parts = sections(text).map((s) => {
    const from = text.indexOf(s.text, cursor);
    cursor = from + s.text.length;
    return { heading: bare(s.text.split("\n")[0]), from, to: cursor };
  });
  const lines = await pool(parts, concurrency, async (part) => {
    const dir = copyTree(root, files);
    try {
      writeFileSync(join(dir, path), text.slice(0, part.from) + text.slice(part.to));
      const runs = await Promise.all(candidates.map((f) => runTests(dir, f)));
      const names = candidates.flatMap((f, i) => runs[i].failed.map((n) => `${f} › ${n}`));
      return `ablate: ${path} ${part.heading}: ` + (names.length ? `red — ${names.join(", ")}` : "no test went red");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  for (const line of lines) console.log(line);
  return 0;
}

async function main(argv) {
  let flags;
  try {
    ({ flags } = parseFlags(argv, { "--promises": "none", "--json": "none", "--file": "value", "--concurrency": "value" }, { requireValues: "nonEmpty" }));
  } catch (e) {
    console.error(`ablate: ${e.message}\n${USAGE}`);
    return 2;
  }
  const concurrency = flags["--concurrency"] === undefined ? availableParallelism() : Number(flags["--concurrency"]);
  const usage = (reason) => {
    console.error(`ablate: ${reason}\n${USAGE}`);
    return 2;
  };
  if (!Number.isInteger(concurrency) || concurrency < 1) return usage("--concurrency takes a positive whole number");
  if (flags["--promises"] && flags["--file"] !== undefined) return usage("--promises and --file are exclusive");
  if (flags["--promises"]) return promisesMode(process.cwd(), { json: Boolean(flags["--json"]), concurrency });
  if (flags["--file"] && !flags["--json"]) return fileMode(process.cwd(), flags["--file"].replaceAll("\\", "/"), { concurrency });
  return usage("name a mode: --promises or --file <path>");
}

if (import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
