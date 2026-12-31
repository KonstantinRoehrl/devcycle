import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { cpuMs, reportedCpuMs, REPORT_CPU } from "./helpers.mjs";

const DIR = dirname(fileURLToPath(import.meta.url));
// Static imports open a file, so the first line that is neither one, a comment nor blank ends the search:
// an import quoted later, inside a test's string, is not one of the file's own.
const IMPORT = /^(?:import\s[^"']*?from\s*|import\s*)["']([^"']+)["'];?[^\n]*\n/;
const SKIP = /^(?:\s*\n|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/\s*|#![^\n]*\n)/;

export function importsOf(source) {
  const found = [];
  for (let rest = `${source}\n`; ;) {
    const skipped = SKIP.exec(rest);
    const imported = skipped ? null : IMPORT.exec(rest);
    if (!skipped && !imported) return found;
    if (imported) found.push(imported[1]);
    rest = rest.slice((skipped ?? imported)[0].length);
  }
}

/** The files of tests/unit that `name` loads, itself included, and every module they import. */
function closure(name, files = new Set(), modules = new Set()) {
  if (files.has(name)) return { files, modules };
  files.add(name);
  for (const specifier of importsOf(readFileSync(join(DIR, name), "utf8"))) {
    modules.add(specifier);
    if (specifier.startsWith("./")) closure(specifier.slice(2), files, modules);
  }
  return { files, modules };
}

test("imports are read from a file's own import lines, never from a string further down", () => {
  assert.deepEqual(importsOf('// a note\nimport a, { b } from "node:fs";\nimport {\n  c,\n} from "./c.mjs";\nimport "./d.mjs";\n\nconst s = `\nimport x from "node:child_process";\n`;\n'),
    ["node:fs", "./c.mjs", "./d.mjs"]);
});

test("every test file that starts processes loads helpers.mjs, so none hands them this session's id", () => {
  const leaking = readdirSync(DIR).filter((name) => name.endsWith(".test.mjs")).filter((name) => {
    const { files, modules } = closure(name);
    return modules.has("node:child_process") && !files.has("helpers.mjs");
  });
  assert.deepEqual(leaking, [], `add \`import "./helpers.mjs";\` to: ${leaking.join(", ")}`);
});

test("loading helpers.mjs takes this session's id out of the environment every started process gets", () => {
  const script = `await import(${JSON.stringify(new URL("./helpers.mjs", import.meta.url).href)}); console.log(process.env.CLAUDE_CODE_SESSION_ID ?? "none");`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env: { ...process.env, CLAUDE_CODE_SESSION_ID: "a-live-session" } });
  assert.equal(r.stdout.trim(), "none", r.stderr);
});

const burn = "for (const end = process.cpuUsage().user + 300_000; process.cpuUsage().user < end;);";
test("cpuMs and REPORT_CPU count work and leave out waiting", () => {
  assert.ok(cpuMs(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000)) < 500, "a wait was counted as work");
  assert.ok(cpuMs(() => new Function(burn)()) >= 300, "work was not counted");
  const started = (body) => reportedCpuMs(spawnSync(process.execPath, ["--import", REPORT_CPU, "-e", body], { encoding: "utf8" }).stderr);
  assert.ok(started(burn) >= 300, "a started process's work was not counted");
  assert.throws(() => reportedCpuMs("no figure here"), /no CPU figure/);
});
