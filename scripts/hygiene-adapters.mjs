// The hygiene sweep's output adapters, one per registry `adapter` value. Each turns a tool's runs
// into candidates. The spine has already failed a tool whose run errored or exited outside its
// `okExit`, so an adapter judges only its own output. `raw` serves every tool without its own
// parser: it keeps the lines that name a tracked file and a line number, parses the two outputs
// that carry none (`outputFormat`), and surfaces every other line the tool's filter lets through as
// a candidate on the file it names, so non-empty output is never read as a clean run. The full
// output stays in the tool's scratch directory for verification to read. The jscpd adapter reads
// the report file the tool wrote under its scratch directory, not the run's output.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { complexityResult } from "./hygiene-complexity.mjs";
import { mutmutBlind, strykerBlind } from "./hygiene-mutation.mjs";
import { isPlainObject } from "../src/core/pure/plain-object.mjs";
import { escapeRegExp } from "../src/core/pure/regex.mjs";

const LOCATION = /^(.+?)[:(](\d+)/;
const PATH_TOKEN = /[^\s"'`()[\]<>:,;]+/g;
const MACHETE_HEADER = /^(\S.*?) -- (.+):$/;
const DETAIL_CAP = 500;

function relativize(path, repoRoot) {
  const prefix = repoRoot.endsWith("/") ? repoRoot : `${repoRoot}/`;
  const rel = path.startsWith(prefix) ? path.slice(prefix.length) : path;
  return rel.replace(/^\.\//, "");
}

const firstLine = (text) => (text ?? "").split("\n").find((l) => l.trim())?.trim() ?? "no output";

function failedExit(run, what) {
  return { ok: false, candidates: [], note: `${run.invocationId}: exit ${run.status} reported ${what}, but its output held none: ${firstLine(run.stderr || run.stdout)}` };
}

// cargo-machete lists `<crate> -- <manifest>:` and then one indented dependency name per line.
function macheteFindings(run, ctx) {
  const found = [];
  let manifest = null;
  for (const line of run.stdout.split("\n")) {
    const header = MACHETE_HEADER.exec(line);
    if (header) { manifest = relativize(header[2], ctx.repoRoot); continue; }
    if (manifest && /^\s+\S+\s*$/.test(line)) found.push({ file: manifest, symbol: line.trim(), detail: `unused dependency: ${line.trim()}` });
    else manifest = null;
  }
  return { found };
}

// `purgecss --rejected` prints a JSON array of { css, file, rejected: [selector] }.
function purgecssFindings(run, ctx) {
  let parsed;
  try { parsed = JSON.parse(run.stdout); } catch { parsed = null; }
  if (!Array.isArray(parsed)) return { error: `${run.invocationId}: unparseable purgecss JSON` };
  const found = parsed.flatMap((entry) => (Array.isArray(entry?.rejected) ? entry.rejected : []).map((selector) =>
    ({ file: relativize(String(entry.file ?? ""), ctx.repoRoot), symbol: String(selector), detail: `purgecss rejected selector: ${selector}` })));
  return { found };
}

const FORMATS = { "cargo-machete": macheteFindings, "purgecss-json": purgecssFindings };

function locatedLines(run, ctx, tracked, candidates, unlocated) {
  const filter = ctx.tool.lineFilter ? new RegExp(ctx.tool.lineFilter) : null;
  let recognised = 0;
  for (const [stream, text] of [["stdout", run.stdout], ["stderr", run.stderr]]) {
    if (stream === "stderr" && !filter) continue;
    for (const line of text.split("\n").map((l) => l.trim())) {
      if (!line || (filter && !filter.test(line))) continue;
      recognised += 1;
      const m = LOCATION.exec(line);
      if (m) {
        const file = relativize(m[1], ctx.repoRoot);
        if (tracked.has(file)) candidates.push({ kind: ctx.tool.kinds[0], file, line: Number(m[2]), symbol: null, detail: line, noisy: true });
        continue;
      }
      const named = [...line.matchAll(PATH_TOKEN)].map((t) => relativize(t[0], ctx.repoRoot)).find((f) => tracked.has(f));
      unlocated.push({ file: named ?? null, line });
    }
  }
  return recognised;
}

export const raw = {
  normalize(runs, ctx) {
    const tracked = new Set(ctx.files);
    const kind = ctx.tool.kinds[0];
    const candidates = [];
    const unlocated = [];
    const format = FORMATS[ctx.tool.outputFormat];
    for (const run of runs) {
      let recognised;
      if (format) {
        const { found, error } = format(run, ctx);
        if (error) return { ok: false, candidates: [], note: error };
        recognised = found.length;
        for (const f of found) if (tracked.has(f.file)) candidates.push({ kind, file: f.file, line: null, symbol: f.symbol, detail: f.detail, noisy: true });
      } else {
        recognised = locatedLines(run, ctx, tracked, candidates, unlocated);
      }
      if (run.status !== 0 && run.status !== null && recognised === 0) return failedExit(run, "findings");
    }
    const anchor = ctx.anchorFiles?.[0] ?? ctx.files[0] ?? null;
    const byFile = new Map();
    for (const u of unlocated) byFile.set(u.file ?? anchor, [...(byFile.get(u.file ?? anchor) ?? []), u.line]);
    if (byFile.has(null)) return { ok: false, candidates: [], note: "output names no tracked file and the repo has none to anchor it on" };
    for (const [file, lines] of byFile)
      candidates.push({ kind, file, line: null, symbol: null, detail: lines.join(" | ").slice(0, DETAIL_CAP), noisy: true });
    return { ok: true, candidates, note: `tool-run, heuristic-normalized; full output in ${relative(ctx.repoRoot, ctx.scratch)}` };
  },
};

const KNIP_MANIFEST = ["dependencies", "devDependencies"];
const KNIP_MEMBERS = ["enumMembers", "namespaceMembers"];
const KNIP_EXPORTS = ["exports", "types", "nsExports", "nsTypes"];
const KNIP_MAPPED = new Set(["files", ...KNIP_MANIFEST, ...KNIP_MEMBERS, ...KNIP_EXPORTS, "file"]);
const STATIC_NOTE = "static mode: knip plugins off, so unused files and dependencies are noisy";
const UNUSED_SYMBOL_CODES = new Set(["TS6133", "TS6138", "TS6192", "TS6196", "TS6198", "TS7027"]);
const TSC_DIAGNOSTIC = /^(.+)\((\d+),(\d+)\): error (TS\d+): (.*)$/;

function parseKnip(run) {
  try {
    const parsed = JSON.parse(run.stdout);
    return Array.isArray(parsed?.issues) ? parsed.issues : null;
  } catch {
    return null;
  }
}

function occursElsewhere(name, line, source) {
  if (source == null) return false;
  const word = new RegExp(`(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`);
  return source.split("\n").some((text, i) => i + 1 !== line && word.test(text));
}

function knipFindings(issues, ctx, tracked) {
  const findings = [];
  const ignored = new Map();
  for (const issue of issues) {
    const file = relativize(issue.file ?? "", ctx.repoRoot);
    const items = (type) => (Array.isArray(issue[type]) ? issue[type] : []);
    for (const type of Object.keys(issue)) {
      if (!KNIP_MAPPED.has(type) && items(type).length) ignored.set(type, (ignored.get(type) ?? 0) + items(type).length);
    }
    if (!tracked.has(file)) continue;
    const base = (type, item, rest) => findings.push({ type, file, line: item.line ?? null, ...rest });
    for (const item of items("files")) base("files", item, { kind: "dead-code", symbol: null, noisy: ctx.mode === "static" });
    for (const type of KNIP_MANIFEST) {
      for (const item of items(type)) {
        base(type, item, { kind: "dead-code", symbol: item.name, noisy: ctx.mode === "static" || !ctx.dependenciesInstalled });
      }
    }
    for (const type of KNIP_MEMBERS) {
      for (const item of items(type)) base(type, item, { kind: "dead-code", symbol: `${item.namespace}.${item.name}`, noisy: false });
    }
    const source = ctx.read(file);
    for (const type of KNIP_EXPORTS) {
      for (const item of items(type)) {
        const kind = occursElsewhere(item.name, item.line, source) ? "over-exported" : "dead-code";
        base(type, item, { kind, symbol: item.name, noisy: false });
      }
    }
  }
  return { findings, ignored };
}

export const knip = {
  normalize(runs, ctx) {
    const parsed = new Map();
    for (const run of runs.filter((r) => r.invocationId === "default" || r.invocationId === "production")) {
      const issues = parseKnip(run);
      if (!issues) return { ok: false, candidates: [], note: `${run.invocationId}: unparseable knip JSON` };
      parsed.set(run.invocationId, issues);
    }
    const tracked = new Set(ctx.files);
    const kindOf = (kind) => {
      if (!ctx.tool.kinds.includes(kind)) throw new Error(`registry row lacks kind "${kind}"`);
      return kind;
    };
    const key = (f) => `${f.type}|${f.file}|${f.symbol}`;
    const defaults = knipFindings(parsed.get("default") ?? [], ctx, tracked);
    const known = new Set(defaults.findings.map(key));
    const testOnly = knipFindings(parsed.get("production") ?? [], ctx, tracked).findings
      .filter((f) => !known.has(key(f))).map((f) => ({ ...f, kind: "test-only-code" }));
    const candidates = [...defaults.findings, ...testOnly].map((f) => (
      { kind: kindOf(f.kind), file: f.file, line: f.line, symbol: f.symbol, detail: `knip ${f.type}${f.symbol ? `: ${f.symbol}` : ""}`, noisy: f.noisy }));
    const ignored = [...defaults.ignored].sort(([a], [b]) => (a < b ? -1 : 1)).map(([type, n]) => `${n} ${type}`);
    const notes = [ignored.length ? `not dead-code issues, ignored: ${ignored.join(", ")}` : null, ctx.mode === "static" ? STATIC_NOTE : null];
    return { ok: true, candidates, note: notes.filter(Boolean).join("; ") || null };
  },
};

export const tsc = {
  normalize(runs, ctx) {
    const tracked = new Set(ctx.files);
    const candidates = [];
    let others = 0;
    for (const run of runs) {
      let diagnostics = 0;
      for (const line of run.stdout.split("\n")) {
        const m = TSC_DIAGNOSTIC.exec(line.trim());
        if (!m) continue;
        diagnostics += 1;
        const [, path, row, , code, message] = m;
        if (!UNUSED_SYMBOL_CODES.has(code)) { others += 1; continue; }
        const file = relativize(path, ctx.repoRoot);
        if (!tracked.has(file)) continue;
        candidates.push({ kind: ctx.tool.kinds[0], file, line: Number(row), symbol: /'([^']+)'/.exec(message)?.[1] ?? null,
          detail: `${code}: ${message}`, noisy: false });
      }
      if (run.status !== 0 && run.status !== null && diagnostics === 0) return failedExit(run, "diagnostics");
    }
    return { ok: true, candidates, note: others ? `${others} other diagnostics ignored` : null };
  },
};

// jscpd reports clone pairs, so a clone in three files arrives as two or more pairs. Joining the two
// instances of every pair makes a family the connected set, and the family's key is a hash of its
// smallest normalized fragment, so the same clone keeps one key across passes while lines move.
function readJscpdReport(scratch) {
  try {
    const report = JSON.parse(readFileSync(join(scratch, "report", "jscpd-report.json"), "utf8"));
    if (!Array.isArray(report?.duplicates)) return { error: "no duplicates array" };
    return { duplicates: report.duplicates };
  } catch (err) {
    return { error: err.message };
  }
}

// The globs a tool's first invocation excludes through `--ignore`; the heuristic scanners share this list, so it has one owner.
export function ignoreGlobs(tool, mode) {
  const args = tool.modes?.[mode]?.invocations?.[0]?.args ?? [];
  return args.flatMap((arg, i) => (args[i - 1] === "--ignore" ? arg.split(",") : []));
}

function jscpdIgnores(ctx) {
  const globs = ignoreGlobs(ctx.tool, ctx.mode);
  return globs.length ? `excludes ${globs.join(", ")}` : null;
}

export const jscpd = {
  normalize(runs, ctx) {
    const { duplicates, error } = readJscpdReport(ctx.scratch);
    if (error) return { ok: false, candidates: [], note: `jscpd report missing or unreadable: ${error}` };
    const tracked = new Set(ctx.files);
    const parent = new Map();
    const find = (x) => {
      while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); }
      return x;
    };
    const instances = new Map();
    const pairs = [];
    for (const dup of duplicates) {
      const ends = [dup.firstFile, dup.secondFile].map((side) => {
        const file = relativize(String(side?.name ?? ""), ctx.repoRoot);
        const key = `${file}:${side?.start}:${side?.end}`;
        if (!instances.has(key)) instances.set(key, { key, file, line: side?.start, lines: dup.lines, tokens: dup.tokens, format: dup.format });
        if (!parent.has(key)) parent.set(key, key);
        return key;
      });
      parent.set(find(ends[0]), find(ends[1]));
      pairs.push({ root: ends[0], fragment: String(dup.fragment ?? "").replace(/\s+/g, " ") });
    }
    const fragments = new Map();
    for (const { root, fragment } of pairs) {
      const family = find(root);
      const smallest = fragments.get(family);
      if (smallest === undefined || fragment < smallest) fragments.set(family, fragment);
    }
    const kept = new Map();
    for (const inst of instances.values()) {
      if (!tracked.has(inst.file)) continue;
      const family = find(inst.key);
      kept.set(family, [...(kept.get(family) ?? []), inst]);
    }
    const candidates = [];
    for (const [family, members] of kept) {
      if (members.length < 2) continue;
      const clusterKey = `clone ${createHash("sha256").update(fragments.get(family)).digest("hex").slice(0, 12)}`;
      for (const m of members) {
        candidates.push({ kind: ctx.tool.kinds[0], file: m.file, line: m.line, symbol: null,
          detail: `${m.lines} lines, ${m.tokens} tokens (${m.format})`, clusterKey, anchor: clusterKey, noisy: false });
      }
    }
    candidates.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
    return { ok: true, candidates, note: jscpdIgnores(ctx) };
  },
};

// lizard's `--csv` output has no header and quotes its text fields; `""` inside one is a quote.
const LIZARD_COLUMNS = 13;
const LIZARD_NUMERIC = [0, 1, 2, 3, 4, 9, 10, 11, 12];
const LIZARD_NOTE = "lizard skips a file byte-identical to one it already read (MD5), so a copied file is measured once";

function csvFields(line) {
  const fields = [];
  let i = 0;
  while (i <= line.length) {
    if (line[i] === '"') {
      let value = "";
      for (i += 1; i < line.length; i += 1) {
        if (line[i] === '"' && line[i + 1] === '"') { value += '"'; i += 1; }
        else if (line[i] === '"') break;
        else value += line[i];
      }
      fields.push(value);
      i += 2;
    } else {
      const end = line.indexOf(",", i);
      fields.push(line.slice(i, end < 0 ? undefined : end));
      i = end < 0 ? line.length + 1 : end + 1;
    }
  }
  return fields;
}

function lizardRows(stdout, repoRoot) {
  const rows = [];
  for (const line of stdout.split("\n")) {
    const f = csvFields(line.trim());
    if (f.length !== LIZARD_COLUMNS || !LIZARD_NUMERIC.every((n) => /^\d+$/.test(f[n]))) continue;
    rows.push({ file: relativize(f[6], repoRoot), name: f[7], line: Number(f[9]), ccn: Number(f[1]), cognitive: Number(f[11]),
      nloc: Number(f[0]), params: Number(f[3]), nesting: Number(f[12]) });
  }
  return rows;
}

export const lizard = {
  normalize(runs, ctx) {
    const stdout = runs[0]?.stdout ?? "";
    const rows = lizardRows(stdout, ctx.repoRoot);
    if (stdout.trim() && !rows.length) return { ok: false, candidates: [], note: `lizard output held no CSV rows: ${firstLine(stdout)}` };
    return complexityResult(rows, ctx, { notes: [LIZARD_NOTE] });
  },
};

function radonRows(parsed, repoRoot) {
  const rows = [];
  const errors = [];
  for (const [path, blocks] of Object.entries(parsed)) {
    const file = relativize(path, repoRoot);
    if (!Array.isArray(blocks)) { errors.push(`radon could not parse ${file}: ${blocks?.error ?? "unknown error"}`); continue; }
    const seen = new Set();
    const add = (block, name) => {
      if (seen.has(block.lineno)) return;
      seen.add(block.lineno);
      rows.push({ file, name, line: block.lineno, ccn: block.complexity, cognitive: null, nloc: null, params: null, nesting: null });
    };
    for (const block of blocks) {
      if (block.type === "function") add(block, block.name);
      if (block.type === "method") add(block, `${block.classname}.${block.name}`);
      for (const method of block.type === "class" ? block.methods ?? [] : []) add(method, `${method.classname ?? block.name}.${method.name}`);
    }
  }
  return { rows, errors };
}

export const radon = {
  normalize(runs, ctx) {
    const stdout = (runs[0]?.stdout ?? "").trim() || "{}";
    let parsed;
    try { parsed = JSON.parse(stdout); } catch { parsed = null; }
    if (!isPlainObject(parsed))
      return { ok: false, candidates: [], note: `radon output is not JSON: ${firstLine(stdout)}` };
    const { rows, errors } = radonRows(parsed, ctx.repoRoot);
    return complexityResult(rows, ctx, { notes: [...errors, "radon measures CCN only; cognitive, nesting, params and nloc not measured"] });
  },
};

// The mutation tools write their reports under the scratch directory; the adapters read them there.
// A mutation-blind test is one that covers mutants and sees every one survive (hygiene-mutation.mjs).
function blindCandidates(blind, ctx, describe) {
  if (!ctx.tool.kinds.includes("mutation-blind-test")) throw new Error('registry row lacks kind "mutation-blind-test"');
  return blind.map((b) => ({ kind: "mutation-blind-test", file: b.file, line: b.line, symbol: b.test, detail: describe(b),
    clusterKey: b.file, anchor: `mutation-blind ${b.file}` }));
}

export const stryker = {
  normalize(runs, ctx) {
    let blind;
    try { blind = strykerBlind(JSON.parse(readFileSync(join(ctx.scratch, "mutation.json"), "utf8"))); } catch (err) {
      return { ok: false, candidates: [], note: `stryker report missing or unreadable: ${err.message}` };
    }
    return { ok: true, candidates: blindCandidates(blind, ctx, (b) => `covers ${b.covered} mutants and every one survived`), note: null };
  },
};

export const mutmut = {
  normalize(runs, ctx) {
    const dir = join(ctx.scratch, "mutants");
    let stats;
    try { stats = JSON.parse(readFileSync(join(dir, "mutmut-stats.json"), "utf8")); } catch (err) {
      return { ok: false, candidates: [], note: `mutmut stats missing or unreadable: ${err.message}` };
    }
    const names = readdirSync(dir, { recursive: true }).filter((name) => name.endsWith(".meta")).sort();
    if (!names.length) return { ok: false, candidates: [], note: "mutmut wrote no .meta files; a src/__init__.py layout fails this way" };
    let metas;
    try { metas = names.map((name) => JSON.parse(readFileSync(join(dir, name), "utf8"))); } catch (err) {
      return { ok: false, candidates: [], note: `mutmut .meta unreadable: ${err.message}` };
    }
    const candidates = blindCandidates(mutmutBlind({ metas, stats }), ctx, (b) => `reaches ${b.covered} mutants and every one survived (function-level)`);
    return { ok: true, candidates, note: null };
  },
};

export const ADAPTERS = { raw, knip, tsc, jscpd, lizard, radon, stryker, mutmut };
