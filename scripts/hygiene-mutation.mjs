// Readers for the mutation reports the test-hygiene sweep's mutation tools write. A mutation-blind
// test covers at least one mutant and sees every one survive: it runs the code but would not notice
// the code changing. Both readers are pure: a parsed report in, the blind tests out, sorted. The two
// config helpers shape what each tool is run with in the scratch copy `hygiene-sweep.mjs mutate` makes.
import { join } from "node:path";

// Key order is the preference when a repo declares several runners.
export const STRYKER_RUNNERS = { vitest: "@stryker-mutator/vitest-runner", jest: "@stryker-mutator/jest-runner", mocha: "@stryker-mutator/mocha-runner" };

// Every path Stryker writes is absolute and outside the project it mutates.
export function strykerConfig({ runner, scratch }) {
  return { testRunner: runner, plugins: [STRYKER_RUNNERS[runner]], coverageAnalysis: "perTest", reporters: ["json"],
    jsonReporter: { fileName: join(scratch, "mutation.json") }, tempDirName: join(scratch, "stryker-tmp"), cleanTempDir: true };
}

// mutmut reads its config only from the pyproject.toml in its working directory; an absolute `mutants_dir` moves its output out of that copy.
export function withMutantsDir(pyproject, dir) {
  const line = `mutants_dir = ${JSON.stringify(dir)}`;
  const lines = pyproject.split("\n");
  const header = lines.findIndex((l) => /^\[tool\.mutmut\]\s*$/.test(l));
  if (header < 0) return `${pyproject === "" || pyproject.endsWith("\n") ? pyproject : `${pyproject}\n`}\n[tool.mutmut]\n${line}\n`;
  const end = lines.findIndex((l, i) => i > header && /^\[/.test(l));
  const table = lines.slice(header + 1, end < 0 ? lines.length : end).filter((l) => !/^\s*mutants_dir\s*=/.test(l));
  const text = [...lines.slice(0, header + 1), line, ...table, ...(end < 0 ? [] : lines.slice(end))].join("\n");
  return text.endsWith("\n") ? text : `${text}\n`;
}

const MUTMUT_SURVIVED = new Set([0]);
const MUTMUT_KILLED = new Set([1, 3]);

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function relativeTo(path, root) {
  const file = path.replaceAll("\\", "/");
  const base = typeof root === "string" ? root.replaceAll("\\", "/").replace(/\/$/, "") : "";
  return base && file.startsWith(`${base}/`) ? file.slice(base.length + 1) : file;
}

export function strykerBlind(report) {
  const statuses = new Map();
  for (const file of Object.values(report.files ?? {})) {
    for (const mutant of file.mutants ?? []) {
      for (const id of mutant.coveredBy ?? []) statuses.set(id, [...(statuses.get(id) ?? []), mutant.status]);
    }
  }
  const blind = [];
  for (const [path, { tests = [] }] of Object.entries(report.testFiles ?? {})) {
    for (const t of tests) {
      const covered = statuses.get(t.id) ?? [];
      const survived = covered.filter((status) => status === "Survived").length;
      if (covered.length && survived === covered.length)
        blind.push({ file: relativeTo(path, report.projectRoot), test: t.name, line: t.location?.start?.line ?? null, covered: covered.length, survived });
    }
  }
  return blind.sort((a, b) => compare(a.file, b.file) || compare(a.line ?? 0, b.line ?? 0) || compare(a.test, b.test));
}

export function mutmutBlind({ metas, stats }) {
  const codes = Object.assign({}, ...metas.map((meta) => meta.exit_code_by_key ?? {}));
  const byFunction = new Map();
  for (const [key, code] of Object.entries(codes)) {
    const fn = key.replace(/__mutmut_\d+$/, "");
    const tally = byFunction.get(fn) ?? { covered: 0, survived: 0 };
    if (MUTMUT_SURVIVED.has(code)) { tally.covered += 1; tally.survived += 1; }
    else if (MUTMUT_KILLED.has(code)) tally.covered += 1;
    byFunction.set(fn, tally);
  }
  const reached = new Map();
  for (const [fn, ids] of Object.entries(stats.tests_by_mangled_function_name ?? {})) {
    for (const id of ids) reached.set(id, [...(reached.get(id) ?? []), fn]);
  }
  const blind = [];
  for (const [id, functions] of reached) {
    const covered = functions.reduce((n, fn) => n + (byFunction.get(fn)?.covered ?? 0), 0);
    const survived = functions.reduce((n, fn) => n + (byFunction.get(fn)?.survived ?? 0), 0);
    const split = id.indexOf("::");
    if (split > 0 && covered && survived === covered) {
      blind.push({ file: id.slice(0, split), test: id.slice(split + 2), line: null, covered, survived });
    }
  }
  return blind.sort((a, b) => compare(a.file, b.file) || compare(a.test, b.test));
}
