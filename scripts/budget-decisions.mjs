// What the budget fixtures measure, and the decisions log's `budget:` lines. `measureBudgets` owns the
// figures validate.mjs checks 9 and 15 compare against tests/fixtures/surface-budget.json and
// context-budget.json, so the gate and anything that rewrites a ceiling read one measurement.
//
// M10: a budget fixture equals what the decisions log records. Each decision that sets a
// budget carries one machine line per key, `budget: <fixture-basename> <key> <value>`; the log is
// newest first, so the first line for a key is its recorded value. A key with no line counts as 0,
// so neither a raise nor a cut can land without a decision naming its exact figure — and no git
// history is needed, so a shallow clone or a tarball checks the same way. `retired` closes a key
// whose fixture entry was removed, because older entries are history and are never rewritten.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { DECISIONS_DOC } from "./doc-paths.mjs";
import { closure } from "./context-closure.mjs";
import { referenceReaders } from "./citation-grammar.mjs";

export const BUDGET_LINE = /^budget:\s+(\S+)\s+(\S+)\s+(\d+|retired)\s*$/;
// An indented, list-item or capitalised near-miss is judged, not skipped: an ignored newer line
// that lowers a figure would leave the older, higher one as the ceiling.
const BUDGET_LIKE = /^\s*[-*]?\s*budget:/i;

export function recordedBudgets(logText) {
  const recorded = new Map();
  const errors = [];
  logText.split("\n").forEach((line, i) => {
    if (!BUDGET_LIKE.test(line)) return;
    const m = BUDGET_LINE.exec(line);
    if (!m) {
      errors.push({ line: i + 1, message: `malformed budget line "${line}" — expected budget: <fixture-basename> <key> <value> at the start of the line` });
      return;
    }
    const key = `${m[1]} ${m[2]}`;
    if (!recorded.has(key))
      recorded.set(key, { value: m[3] === "retired" ? "retired" : Number(m[3]), line: i + 1, fixture: m[1], name: m[2] });
  });
  return { recorded, errors };
}

// One key's newest recorded line from recordedBudgets' map — `retired` included — or undefined when
// the log never names the key.
export const newestRecorded = (recorded, fixture, name) => recorded.get(`${fixture} ${name}`);

export function budgetDecisionErrors({ fixtures, logText, logPath = DECISIONS_DOC }) {
  const { recorded, errors } = recordedBudgets(logText);
  const out = errors.map((e) => `${logPath}:${e.line}: ${e.message}`);
  for (const { value, line, fixture, name } of recorded.values()) {
    if (value === "retired") continue;
    if (!Object.hasOwn(fixtures, fixture))
      out.push(`${logPath}:${line}: budget line names fixture "${fixture}", which is not one of ${Object.keys(fixtures).join(", ")}`);
    else if (!Object.hasOwn(fixtures[fixture], name))
      out.push(
        `${logPath}:${line}: budget line names key "${name}", which ${fixture} does not have — ` +
          `a stale line cannot shadow a real key; restore "${name}" in ${fixture}, or retire it with a newer "budget: ${fixture} ${name} retired" line`
      );
  }
  for (const [fixture, values] of Object.entries(fixtures))
    for (const [name, value] of Object.entries(values)) {
      if (!Number.isInteger(value)) continue;
      // No budget line can record a negative figure, so the only fix is the measured value.
      if (value < 0) {
        out.push(`tests/fixtures/${fixture}: ${name} is ${value}, not a byte or line count — set it to the measured value`);
        continue;
      }
      const r = newestRecorded(recorded, fixture, name);
      const live = r && r.value !== "retired";
      const allowed = live ? r.value : 0;
      const figure = live ? `newest recorded figure ${allowed} (${logPath}:${r.line})` : "unrecorded 0";
      if (value > allowed)
        out.push(
          `tests/fixtures/${fixture}: ${name} is ${value}, above the ${figure} — ` +
            `a raise needs a decision line "budget: ${fixture} ${name} ${value}" in ${logPath}`
        );
      else if (value < allowed)
        out.push(
          `tests/fixtures/${fixture}: ${name} is ${value}, below the ${figure} — ` +
            `a cut records its figure: add "budget: ${fixture} ${name} ${value}" in ${logPath}`
        );
    }
  return out;
}

// The markdown validate.mjs check 9 counts and check 15 reads as a reference's readers.
export const SURFACE_DIRS = ["playbooks", "commands", "agents", "references", "skills"];
// The directories whose top-level markdown files are entry points; skills add skills/<id>/SKILL.md.
export const ENTRY_POINT_DIRS = ["commands", "playbooks"];
// Check 15 holds a reference this many surface files read to its own context-budget entry: its
// bytes land in every reader's closure, so its growth is charged that many times over.
export const FAN_IN_THRESHOLD = 8;

function* markdownUnder(dir) {
  for (const name of readdirSync(dir)) {
    if (name === ".git" || name === "node_modules") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* markdownUnder(p);
    else if (p.endsWith(".md")) yield p;
  }
}

const namesIn = (root, dir) => (existsSync(join(root, dir)) ? readdirSync(join(root, dir)).filter((f) => f.endsWith(".md")) : []);

// Counted the way `wc -l` counts: a file's closing newline terminates its last line.
export const lineCount = (text) => (text === "" ? 0 : text.replace(/\n$/, "").split("\n").length);

// Every command, playbook and skill entry point, as repo-relative paths.
export function entryPointPaths(root) {
  const skillsDir = join(root, "skills");
  const skills = existsSync(skillsDir)
    ? readdirSync(skillsDir).filter((id) => statSync(join(skillsDir, id)).isDirectory() && existsSync(join(skillsDir, id, "SKILL.md")))
    : [];
  return [...ENTRY_POINT_DIRS.flatMap((d) => namesIn(root, d).map((f) => `${d}/${f}`)), ...skills.map((id) => `skills/${id}/SKILL.md`)];
}

// The references read by at least FAN_IN_THRESHOLD surface files, each with its reader count.
export function highFanInReferences(root) {
  const files = SURFACE_DIRS.flatMap((d) => (existsSync(join(root, d)) ? [...markdownUnder(join(root, d))] : [])).map((p) => ({
    rel: relative(root, p).split(sep).join("/"),
    text: readFileSync(p, "utf8"),
  }));
  const counts = new Map();
  for (const [ref, readers] of referenceReaders(files))
    if (readers.size >= FAN_IN_THRESHOLD && /^references\/[^/]+\.md$/.test(ref) && existsSync(join(root, ref))) counts.set(ref, readers.size);
  return counts;
}

// `surface` is what surface-budget.json holds a measured ceiling for: the surface line total and one
// all-hops closure per entry point. `context` is context-budget.json's: each entry point's refs-only
// closure and each high-fan-in reference's own bytes. The hand-set line caps (commandMax, playbookMax,
// repoSkillMax) are never measured.
export function measureBudgets(root) {
  const surfaceTotal = SURFACE_DIRS.flatMap((d) => (existsSync(join(root, d)) ? [...markdownUnder(join(root, d))] : [])).reduce(
    (sum, p) => sum + lineCount(readFileSync(p, "utf8")),
    0
  );
  const surface = { surfaceTotal };
  const context = {};
  for (const entry of entryPointPaths(root)) {
    context[entry] = closure(entry, { follow: "refs", root }).bytes;
    surface[`allHopsBytes:${entry}`] = closure(entry, { follow: "all", root }).bytes;
  }
  for (const ref of highFanInReferences(root).keys()) context[ref] = Buffer.byteLength(readFileSync(join(root, ref), "utf8"));
  return { surface, context };
}
