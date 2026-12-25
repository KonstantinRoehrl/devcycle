#!/usr/bin/env node
// What the budget fixtures measure, the decisions log's `budget:` lines, and the two tools that keep a
// ceiling one-way. `measureBudgets` owns the figures validate.mjs checks 9 and 15 compare against
// tests/fixtures/surface-budget.json and context-budget.json, so the gate and anything that rewrites a
// ceiling read one measurement. A measured ceiling sits HEADROOM_PERCENT above its figure: growth
// inside that passes, a figure above its ceiling fails the gate, and a trim passes.
//   --lower                      lowers every measured ceiling that sits above its figure plus the
//                                headroom to that value, with no decision entry; never raises a key,
//                                leaves the hand-set line caps
//   --check-raises --base <ref>  fails each ceiling above its value at the merge base with <ref> that
//                                passes its figure plus the headroom, or that the decisions log's
//                                newest `budget:` line for the key does not name in a line this change
//                                added (the merge base's log lacks it)
//
// A decision that raises a ceiling carries one machine line per key, `budget: <fixture-basename> <key>
// <value>`, at the start of a line. The log is newest first, so the first line for a key is its
// recorded value. `retired` closes a key whose fixture entry was removed, because older entries are
// history and are never rewritten.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { isMain } from "./is-main.mjs";
import { DECISIONS_DOC } from "./doc-paths.mjs";
import { closure } from "./context-closure.mjs";
import { referenceReaders } from "./citation-grammar.mjs";
import { parseFlags, requireValue } from "./cli-flags.mjs";

// Room for routine growth without a fixture edit: in the fixtures' history nine in ten raises were
// under about 4%.
export const HEADROOM_PERCENT = 5;
// Multiplies before it divides: 1400 * 1.05 drifts above 1470 and would round up to 1471.
export const withHeadroom = (figure) => Math.ceil((figure * (100 + HEADROOM_PERCENT)) / 100);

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

// The markdown validate.mjs check 9 counts and check 15 reads as a reference's readers.
export const SURFACE_DIRS = ["playbooks", "commands", "agents", "references", "skills"];
// The directories whose top-level markdown files are entry points; skills add skills/<id>/SKILL.md.
export const ENTRY_POINT_DIRS = ["commands", "playbooks", "agents"];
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

// Every command, playbook, agent and skill entry point, as repo-relative paths.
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

const FIXTURE_NAMES = ["surface-budget.json", "context-budget.json"];
const fixtureFile = (root, name) => join(root, "tests/fixtures", name);

// Check 15 keeps gating a reference's entry below FAN_IN_THRESHOLD readers, so its figure is needed for
// as long as the entry is held. A missing or unparseable fixture counts as empty: validate.mjs reports it.
function heldReferences(root) {
  let fixture;
  try {
    fixture = JSON.parse(readFileSync(fixtureFile(root, "context-budget.json"), "utf8"));
  } catch {
    return [];
  }
  return Object.keys(fixture ?? {}).filter((key) => /^references\/[^/]+\.md$/.test(key) && existsSync(join(root, key)));
}

// `surface` is what surface-budget.json holds a measured ceiling for: the surface line total and one
// all-hops closure per entry point. `context` is context-budget.json's: each entry point's refs-only
// closure and the own bytes of each reference that is high-fan-in or holds an entry. The hand-set line
// caps (commandMax, playbookMax, repoSkillMax) are never measured.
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
  for (const ref of [...highFanInReferences(root).keys(), ...heldReferences(root)])
    context[ref] = Buffer.byteLength(readFileSync(join(root, ref), "utf8"));
  return { surface, context };
}

// How many times each `budget: <fixture> <key> <value>` line occurs in a log, keyed by the line's
// three fields, so a line the base already carried can be told from one a change added.
function budgetLineCounts(logText) {
  const counts = new Map();
  for (const line of logText.split("\n")) {
    const m = BUDGET_LINE.exec(line);
    if (!m) continue;
    const triple = `${m[1]} ${m[2]} ${m[3]}`;
    counts.set(triple, (counts.get(triple) ?? 0) + 1);
  }
  return counts;
}

// One message per ceiling that is above its value at the base, or new since it, when it passes its
// figure plus the headroom, or when its newest recorded `budget:` line does not name its current value
// in a line new to this change — an older line that `--lower` or a hand trim left behind never
// authorises raising the ceiling back. A cut or an unchanged key is never reported. `measured` is keyed
// as `fixtures` is; a key it lacks has no headroom to hold. `baseLogText` is the decisions log at the base.
export function raisedBudgetErrors({ fixtures, baseFixtures, measured = {}, logText, baseLogText = "", logPath = DECISIONS_DOC }) {
  const { recorded, errors } = recordedBudgets(logText);
  const nowCounts = budgetLineCounts(logText);
  const baseCounts = budgetLineCounts(baseLogText);
  const out = errors.map((e) => `${logPath}:${e.line}: ${e.message}`);
  for (const [fixture, values] of Object.entries(fixtures))
    for (const [name, value] of Object.entries(values)) {
      if (!Number.isInteger(value)) continue;
      const base = baseFixtures[fixture]?.[name];
      if (Number.isInteger(base) && value <= base) continue;
      const figure = measured[fixture]?.[name];
      // Ahead of the record check, whose message would ask to record a figure this one rejects.
      if (Number.isInteger(figure) && value > withHeadroom(figure)) {
        out.push(
          `tests/fixtures/${fixture}: ${name} is ${value}, more than ${HEADROOM_PERCENT}% above its measured ${figure} — ` +
            `set the ceiling to ${withHeadroom(figure)}`
        );
        continue;
      }
      const triple = `${fixture} ${name} ${value}`;
      if (newestRecorded(recorded, fixture, name)?.value === value && (nowCounts.get(triple) ?? 0) > (baseCounts.get(triple) ?? 0)) continue;
      const since = Number.isInteger(base) ? `above the base's ${base}` : "new since the base";
      out.push(
        `tests/fixtures/${fixture}: ${name} is ${value}, ${since} — ` +
          `a raise needs a decision line "budget: ${fixture} ${name} ${value}" in ${logPath}`
      );
    }
  return out;
}

const gitIn = (root, args) => spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });

function measuredByFixture(root) {
  const { surface, context } = measureBudgets(root);
  return { "surface-budget.json": surface, "context-budget.json": context };
}

// Brings every measured ceiling that sits above its figure plus the headroom down to that value, and
// returns how many ceilings that lowered.
function lower(root) {
  const figures = measuredByFixture(root);
  let lowered = 0;
  for (const name of FIXTURE_NAMES) {
    const file = fixtureFile(root, name);
    const fixture = JSON.parse(readFileSync(file, "utf8"));
    let changed = false;
    for (const [key, figure] of Object.entries(figures[name]))
      if (Number.isInteger(fixture[key]) && fixture[key] > withHeadroom(figure)) {
        fixture[key] = withHeadroom(figure);
        lowered++;
        changed = true;
      }
    if (changed) writeFileSync(file, JSON.stringify(fixture, null, 2) + "\n");
  }
  return lowered;
}

function fixturesAt(root, sha) {
  const out = {};
  for (const name of FIXTURE_NAMES) {
    const r = gitIn(root, ["show", `${sha}:tests/fixtures/${name}`]);
    out[name] = r.status === 0 ? JSON.parse(r.stdout) : {};
  }
  return out;
}

// The decisions log at <sha>: "" when the base has no such file, null when git cannot say.
function decisionsLogAt(root, sha) {
  const listed = gitIn(root, ["ls-tree", sha, "--", DECISIONS_DOC]);
  if (listed.status !== 0) return null;
  if (listed.stdout.trim() === "") return "";
  const shown = gitIn(root, ["show", `${sha}:${DECISIONS_DOC}`]);
  return shown.status === 0 ? shown.stdout : null;
}

function checkRaises(root, base) {
  const mergeBase = gitIn(root, ["merge-base", base, "HEAD"]);
  if (mergeBase.status !== 0) {
    console.error(`budget-decisions: cannot find a merge base of "${base}" and HEAD`);
    return 1;
  }
  const mergeBaseSha = mergeBase.stdout.trim();
  const baseLog = decisionsLogAt(root, mergeBaseSha);
  if (baseLog === null) {
    console.error(`budget-decisions: cannot read ${DECISIONS_DOC} at the merge base of "${base}" and HEAD`);
    return 1;
  }
  const logFile = join(root, DECISIONS_DOC);
  const errors = raisedBudgetErrors({
    fixtures: Object.fromEntries(FIXTURE_NAMES.map((n) => [n, JSON.parse(readFileSync(fixtureFile(root, n), "utf8"))])),
    baseFixtures: fixturesAt(root, mergeBaseSha),
    measured: measuredByFixture(root),
    baseLogText: baseLog,
    logText: existsSync(logFile) ? readFileSync(logFile, "utf8") : "",
  });
  if (errors.length === 0) {
    console.log("budget-decisions: no unrecorded raise");
    return 0;
  }
  for (const e of errors) console.log(e);
  return 1;
}

function main(argv) {
  let flags;
  try {
    ({ flags } = parseFlags(argv, { "--lower": "none", "--check-raises": "none", "--base": "value", "--root": "value" }));
    requireValue(flags, "--base", "a git ref");
    requireValue(flags, "--root");
    if (Boolean(flags["--lower"]) === Boolean(flags["--check-raises"])) throw new Error("pass exactly one of --lower or --check-raises");
    if (flags["--check-raises"] && flags["--base"] === undefined) throw new Error("--check-raises needs --base <ref>");
  } catch (err) {
    console.error(`budget-decisions: ${err.message}`);
    process.exit(2);
  }
  const root = flags["--root"] ?? process.cwd();
  if (flags["--check-raises"]) process.exit(checkRaises(root, flags["--base"]));
  const lowered = lower(root);
  console.log(lowered === 0 ? "budget-decisions: nothing to lower" : `budget-decisions: lowered ${lowered} ceiling(s)`);
}

if (isMain(import.meta.url, process.argv[1])) main(process.argv.slice(2));
