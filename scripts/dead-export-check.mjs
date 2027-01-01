#!/usr/bin/env node
// Reports exported symbols under scripts/ and src/ that NO non-test module imports —
// the "production-dead, maybe still tested" signal the maintain pre-pass's dead-code
// criterion needs. Tests do not count as use, by design: an export whose only importer is a
// test file is reported.
//
// ADVISORY, NOT A GATE. Findings print to stdout and the script exits 0; a non-zero exit is
// reserved for abort() (corpus unreadable), so the maintain pre-pass can tell a produced fact
// from an unreachable tool (playbooks/maintaining-the-repo.md step 4). Do NOT change this to
// exit 1 on findings to match duplication-check.mjs — that script is a gate; this one is a
// fact-gatherer.
//
// We flag exported SYMBOLS, never whole modules, so a CLI entry point invoked as
// `node scripts/x.mjs` (never imported) is never itself flagged; only its individual exports
// unused by production code are reported. Orphan-file detection is out of scope.
//
// `--json` prints the findings as one JSON array, splitting test-only exports from dead ones, for
// `hygiene-sweep.mjs run --extra-candidates` to read.
import { readFileSync, readdirSync, lstatSync, existsSync } from "node:fs";
import { join, relative, resolve, dirname, sep } from "node:path";
import { parseFlags, requireValue } from "./cli-flags.mjs";

// workflows/ holds CommonJS .js, which this script does not parse; it is named as not covered at the end.
const EXPORT_DIRS = ["scripts", "src"];
const args = process.argv.slice(2);
const KNOWN_FLAGS = { "--dir": "value", "--json": "none" };
const root = process.cwd();

let explicitDir = null;
let asJson = false;
try {
  const { flags } = parseFlags(args, KNOWN_FLAGS);
  explicitDir = requireValue(flags, "--dir") ?? null;
  asJson = Boolean(flags["--json"]);
} catch (err) {
  console.error(`dead-export-check: ${err.message}`);
  process.exit(1);
}
const scanRoot = explicitDir ? resolve(explicitDir) : root;

const abort = (m) => {
  console.error(`dead-export-check: ${m}`);
  process.exit(1);
};

// Symlinks are NOT followed: we type-check entries with lstatSync (the link itself, not its
// target). Since collectUseSites walks the whole repo, a dangling symlink would otherwise make
// a target-following statSync throw an uncaught ENOENT (bypassing abort()'s clean contract),
// and a directory-symlink cycle would recurse to stack overflow. With lstatSync a dangling
// symlink neither throws nor looks like a directory, and dir-symlink cycles are structurally
// impossible; a symlink entry is simply not a regular source file, so it is skipped. Only a
// genuinely unreadable directory (the readdirSync catch below) aborts.
const isRegularDir = (p) => lstatSync(p).isDirectory();
const isRegularMjs = (p) => p.endsWith(".mjs") && lstatSync(p).isFile();

// Sorted recursive walk of *.mjs under dir; a dir that cannot be listed aborts.
// .mjs only, by spec ("plain Node ESM (.mjs)") — .js is out of the corpus for both
// export sites and use sites.
function collectSources(dir) {
  const out = [];
  let names;
  try {
    names = [...readdirSync(dir)].sort();
  } catch (e) {
    abort(`cannot read ${dir}: ${e.message}`);
  }
  for (const name of names) {
    const p = join(dir, name);
    if (isRegularDir(p)) out.push(...collectSources(p));
    else if (isRegularMjs(p)) out.push(p);
  }
  return out;
}

// Directories pruned from the repo-wide use-site walk. These are non-source (.git,
// node_modules) or this tool's own run-scratch (.devcycle changes every run), so walking
// them would break the "same tree → same findings in the same order" determinism contract.
// Prune them here rather than widening the walk to literal-every-directory. (tests/ is
// pruned too, and additionally filtered by isTest below — "tests do not count as use".)
const PRUNED_USE_DIRS = new Set(["tests", ".git", "node_modules", ".devcycle"]);

// Sorted recursive walk of *.mjs under dir, skipping PRUNED_USE_DIRS; used to build the
// repo-wide use-site corpus.
function collectUseSites(dir, pruned = PRUNED_USE_DIRS) {
  const out = [];
  let names;
  try {
    names = [...readdirSync(dir)].sort();
  } catch (e) {
    abort(`cannot read ${dir}: ${e.message}`);
  }
  for (const name of names) {
    const p = join(dir, name);
    if (isRegularDir(p)) {
      if (pruned.has(name)) continue;
      out.push(...collectUseSites(p, pruned));
    } else if (isRegularMjs(p)) out.push(p);
  }
  return out;
}

const isTest = (absPath) =>
  relative(scanRoot, absPath).split(sep).includes("tests") ||
  /\.test\.(mjs|js)$/.test(absPath);

// Exported names (regex-based; no AST). Handles export function/const/let/var/class NAME,
// export { A, B as C } (exported name — C), and export default.
function parseExports(src) {
  const names = new Set();
  const decl = /^\s*export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm;
  for (const m of src.matchAll(decl)) names.add(m[1]);
  for (const m of src.matchAll(/^\s*export\s+\{([^}]*)\}/gm)) {
    for (const part of m[1].split(",")) {
      const t = part.trim();
      if (!t) continue;
      const as = /\bas\s+([A-Za-z_$][\w$]*)/.exec(t);
      names.add(as ? as[1] : t.split(/\s+/)[0]);
    }
  }
  if (/^\s*export\s+default\b/m.test(src)) names.add("default");
  return names;
}

// Import statements (static + dynamic). Returns [{ spec, names, namespace, dynamic }].
// A named import contributes the target's export names; a default import contributes "default";
// a namespace import or a static-string dynamic import sets namespace:true (all exports used);
// a non-static dynamic import sets spec:null, dynamic:true (attributes nothing).
// A forwarding stub's static-string dynamic import is left out: it only runs the moved script.
function parseImports(src) {
  const out = [];
  const isStub = /^\/\/ Forwarding stub, kept until #608 /m.test(src);
  for (const m of src.matchAll(/import\s+([^;'"]*?)\s+from\s*["']([^"']+)["']/g)) {
    const clause = m[1];
    const spec = m[2];
    const names = [];
    const namespace = /\*\s*as\s+[\w$]+/.test(clause);
    const braced = /\{([^}]*)\}/.exec(clause);
    if (braced) {
      for (const part of braced[1].split(",")) {
        const t = part.trim();
        if (t) names.push(t.split(/\s+/)[0]); // imported (target export) name, before `as`
      }
    }
    const trimmed = clause.trimStart();
    const lead = /^([\w$]+)\s*(?:,|$)/.exec(trimmed);
    if (lead && !trimmed.startsWith("{") && !trimmed.startsWith("*")) names.push("default");
    out.push({ spec, names, namespace, dynamic: false });
  }
  for (const m of src.matchAll(/import\s*\(\s*(?:["']([^"']+)["']|([^)]*))\)/g)) {
    if (m[1] === undefined) out.push({ spec: null, names: [], namespace: false, dynamic: true });
    else if (!isStub) out.push({ spec: m[1], names: [], namespace: true, dynamic: false });
  }
  return out;
}

const resolveSpec = (fromDir, spec) =>
  spec && spec.startsWith(".") ? resolve(fromDir, spec) : null; // relative specs only

// Two decoupled corpora:
//  - Export sites: non-test *.mjs under scripts/ and src/ only; workflows/*.js is CommonJS and not
//    covered. These are the modules whose exports are judged live-or-dead, and the abort
//    condition is keyed to THIS set — a run that cannot read any exporting module is never
//    reported clean.
//  - Use sites: every non-test *.mjs under scanRoot (minus PRUNED_USE_DIRS), so an import
//    from hooks/ (or any dir) marks a scripts/ or src/ export live.
const exportSites = [];
for (const dirName of [...EXPORT_DIRS].sort()) {
  const abs = join(scanRoot, dirName);
  if (!existsSync(abs)) continue;
  for (const file of collectSources(abs)) if (!isTest(file)) exportSites.push(file);
}
if (exportSites.length === 0)
  abort(`no exporting modules under ${EXPORT_DIRS.map((d) => join(scanRoot, d)).join(", ")}`);

const useSites = collectUseSites(scanRoot).filter((file) => !isTest(file));

const modules = new Map(); // absPath -> { names, namespaceUsed, usedNames, testNamespaceUsed, testUsedNames } — export sites only
for (const file of exportSites)
  modules.set(file, {
    names: parseExports(readFileSync(file, "utf8")),
    namespaceUsed: false,
    usedNames: new Set(),
    testNamespaceUsed: false,
    testUsedNames: new Set(),
  });

const notes = [];
for (const file of useSites) {
  for (const imp of parseImports(readFileSync(file, "utf8"))) {
    if (imp.dynamic) {
      notes.push(`${relative(root, file)}: unresolved dynamic import`);
      continue;
    }
    const target = resolveSpec(dirname(file), imp.spec);
    if (!target || !modules.has(target)) continue;
    const mod = modules.get(target);
    if (imp.namespace) mod.namespaceUsed = true;
    else for (const n of imp.names) mod.usedNames.add(n);
  }
}

const deadExports = [];
for (const [file, mod] of [...modules].sort((a, b) => a[0].localeCompare(b[0]))) {
  if (mod.namespaceUsed) continue;
  for (const name of [...mod.names].sort())
    if (!mod.usedNames.has(name)) deadExports.push({ file, name });
}
const dead = deadExports.map(({ file, name }) => `${relative(root, file)}:${name}`);

// 1-based line of the first declaration of `name`, matched the way parseExports matched it.
function declarationLine(src, name) {
  const lines = src.split("\n");
  const escaped = name.replace(/\$/g, "\\$");
  const patterns =
    name === "default"
      ? [/^\s*export\s+default\b/]
      : [
          new RegExp(`^\\s*export\\s+(?:async\\s+)?(?:function\\*?|const|let|var|class)\\s+${escaped}(?![\\w$])`),
          new RegExp(`^\\s*export\\s+\\{[^}]*(?<![\\w$])${escaped}(?![\\w$])`),
        ];
  for (const re of patterns) {
    const i = lines.findIndex((l) => re.test(l));
    if (i !== -1) return i + 1;
  }
  return null;
}

const byFileThenSymbol = (a, b) =>
  a.file < b.file ? -1 : a.file > b.file ? 1 : a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0;

// Test files sit under tests/, which the production use-site walk prunes, so they get their own walk.
function sweepCandidates() {
  const prunedForTests = new Set([...PRUNED_USE_DIRS].filter((d) => d !== "tests"));
  for (const file of collectUseSites(scanRoot, prunedForTests).filter(isTest)) {
    for (const imp of parseImports(readFileSync(file, "utf8"))) {
      const target = resolveSpec(dirname(file), imp.spec);
      if (!target || !modules.has(target)) continue;
      const mod = modules.get(target);
      if (imp.namespace) mod.testNamespaceUsed = true;
      else for (const n of imp.names) mod.testUsedNames.add(n);
    }
  }
  return deadExports
    .map(({ file, name }) => {
      const mod = modules.get(file);
      const testOnly = mod.testNamespaceUsed || mod.testUsedNames.has(name);
      return {
        kind: testOnly ? "test-only-code" : "dead-code",
        file: relative(scanRoot, file).split(sep).join("/"),
        line: declarationLine(readFileSync(file, "utf8"), name),
        symbol: name,
        detail: testOnly ? "dead-export-check: imported only by tests" : "dead-export-check: no importer",
      };
    })
    .sort(byFileThenSymbol);
}

if (asJson) {
  // Wait for the write before exiting: a pipe reader gets only the first 64 KiB otherwise.
  await new Promise((done) => process.stdout.write(`${JSON.stringify(sweepCandidates(), null, 2)}\n`, done));
  process.exit(0);
}

// True when dir holds a .js file at any depth; symlinks are not followed, as in collectSources.
function holdsJs(dir) {
  let names;
  try {
    names = readdirSync(dir);
  } catch (e) {
    abort(`cannot read ${dir}: ${e.message}`);
  }
  return names.some((name) => {
    const p = join(dir, name);
    if (isRegularDir(p)) return holdsJs(p);
    return name.endsWith(".js") && lstatSync(p).isFile();
  });
}

const moduleCount = modules.size;
const exportCount = [...modules.values()].reduce((n, m) => n + m.names.size, 0);
if (dead.length) {
  console.log(`dead-export-check: ${dead.length} export(s) with no non-test importer`);
  for (const d of dead) console.log(`  - ${d}`);
} else {
  console.log(`dead-export-check: ok (${exportCount} export(s) across ${moduleCount} module(s); 0 dead)`);
}
for (const n of [...new Set(notes)].sort()) console.log(`  - ${n}`);
const workflowsDir = join(scanRoot, "workflows");
if (existsSync(workflowsDir) && holdsJs(workflowsDir))
  console.log("dead-export-check: not covered: workflows/*.js (CommonJS exports are not parsed)");
process.exit(0);
