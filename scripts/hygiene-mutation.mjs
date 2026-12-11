// Readers for the mutation reports the test-hygiene sweep's mutation tools write. A mutation-blind
// test covers at least one mutant and sees every one survive: it runs the code but would not notice
// the code changing. Both readers are pure: a parsed report in, the blind tests out, sorted.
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
