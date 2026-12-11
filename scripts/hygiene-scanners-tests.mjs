// The test-hygiene sweep's built-in scanner: tests that are disabled, and tests that assert nothing.
// It also reads each test's subjects (the source symbols and files it reaches) for four more rules:
// redundant, obsolete, legacy and restated-constant tests.
// It returns candidates for verification to judge, never findings. The id, kinds and stacks are
// `references/hygiene-sweeps.json`'s `scanners`; the framework vocabulary the rules read through
// lives in `hygiene-test-units.mjs`, and which paths are test files in `generated-paths.mjs`.
import { extname } from "node:path";
import { exclusionCategory, testFileClass } from "./generated-paths.mjs";
import { declarationsIn, literalsIn } from "./hygiene-scanners-duplication.mjs";
import { SOURCE_EXTENSIONS } from "./hygiene-scanners.mjs";
import { TEST_UNIT_EXTENSIONS, extractTestUnits, isTautology, normalizedAssertions, resolveSubjects, wordRegex } from "./hygiene-test-units.mjs";

const FOCUS_REASON = "focus: the other tests in this file do not run";
const UNRECOGNIZED_HELPER = "; assertion helper not recognized";
const RESTATES_CONSTANTS = "only restates constants of the subject module";
const DEAD_KINDS = new Set(["dead-code", "test-only-code"]);
const DEPRECATION_MARKER = /@[Dd]eprecated\b|\/\/\s*Deprecated:|#\[deprecated|\[Obsolete/;
const PY_DEPRECATION_WARNING = /DeprecationWarning/;
const MARKER_LOOKBACK = 3;
const PY_WARNING_LOOKAHEAD = 5;
const DECLARING_KEYWORD = /\b(?:function|class|const|let|var|def|func|fn|struct|enum|trait|type|interface|record|static|public|private|protected|internal|abstract)\b/;

function disabledReason(d) {
  if (d.focus) return FOCUS_REASON;
  if (d.todo) return d.reason ?? "todo: no body";
  if (d.conditional) return `conditional: ${d.reason ?? "unknown"}`;
  return d.reason ?? "none given";
}

function hollowDetail(unit) {
  const { assertions, mockAssertions } = unit;
  if (!assertions.length) return "no assertion";
  if (assertions.every((a) => mockAssertions.includes(a))) return "only mock-interaction assertions";
  if (assertions.every(isTautology)) return "only tautological assertions";
  return null;
}

const holds = (outer, inner) => inner !== outer && inner.line >= outer.line && inner.endLine <= outer.endLine;

function disabledCandidate(file, unit, age) {
  const d = unit.disabled;
  return { kind: "disabled-test", file, line: d.line, symbol: unit.name, detail: `${d.form} ${unit.name}`,
    clusterKey: file, anchor: `disabled ${file}`, evidence: [age(d.line), `reason: ${disabledReason(d)}`],
    ...(d.conditional ? { noisy: true } : {}) };
}

const subjectKey = (s) => `${s.file}#${s.symbol}`;

function restatesConstants(file, unit, read) {
  if (!unit.subjects.length || !unit.assertions.length) return false;
  return unit.assertions.every((line) => unit.subjects.some((subject) => {
    if (!wordRegex(subject.symbol).test(line)) return false;
    const declared = declarationsIn(subject.file, (read(subject.file) ?? "").split("\n")).filter((d) => d.name === subject.symbol);
    return literalsIn(file, line).some((l) => declared.some((d) => d.type === l.type && d.value === l.value));
  }));
}

function hollowCandidates(file, units, read) {
  const out = [];
  for (const unit of liveUnits(units)) {
    const detail = hollowDetail(unit) ?? (restatesConstants(file, unit, read) ? RESTATES_CONSTANTS : null);
    if (!detail) continue;
    const unknown = unit.unknownHelpers.length > 0;
    out.push({ kind: "hollow-test", file, line: unit.line, symbol: unit.name, detail: detail + (unknown ? UNRECOGNIZED_HELPER : ""),
      ...(unknown ? { noisy: true } : {}) });
  }
  return out;
}

const liveUnits = (units) => units.filter((u) => u.kind === "test" && !u.disabled && !units.some((o) => o.kind === "test" && holds(u, o)));

function redundantCandidates(file, units) {
  const subjectsOf = (u) => [...u.subjects.map(subjectKey), ...u.fileSubjects].join("\n");
  const asserted = new Map(units.map((u) => [u, new Set(normalizedAssertions(file, u))]));
  const out = [];
  for (const unit of units) {
    const mine = asserted.get(unit);
    if (!subjectsOf(unit) || !mine.size) continue;
    const other = units.find((o) => o !== unit && subjectsOf(o) === subjectsOf(unit) && asserted.get(o).size > mine.size && [...mine].every((a) => asserted.get(o).has(a)));
    if (!other) continue;
    out.push({ kind: "redundant-test", file, line: unit.line, symbol: unit.name, detail: `assertions are a subset of ${other.name}`,
      clusterKey: `redundant ${file}#${unit.name}`, anchor: `redundant ${file}#${unit.name}`, evidence: [`superset: ${file}#${other.name} (line ${other.line})`] });
  }
  return out;
}

function obsoleteCandidates(file, units, toolCandidates) {
  const dead = toolCandidates.filter((c) => DEAD_KINDS.has(c.kind));
  const out = [];
  for (const unit of units) {
    if (!unit.subjects.length && !unit.fileSubjects.length) continue;
    const matched = [...unit.subjects.map((s) => dead.find((c) => c.file === s.file && c.symbol === s.symbol)),
      ...unit.fileSubjects.map((f) => dead.find((c) => c.file === f && (c.symbol ?? null) === null))];
    if (matched.some((c) => !c)) continue;
    out.push({ kind: "obsolete-test", file, line: unit.line, symbol: unit.name, detail: "every subject is reported dead",
      links: [...new Set(matched.map((c) => c.id))].sort(), noisy: matched.some((c) => c.noisy) });
  }
  return out;
}

function declarationIndex(lines, symbol) {
  const name = wordRegex(symbol);
  return lines.findIndex((line) => {
    const keyword = DECLARING_KEYWORD.exec(line);
    const at = keyword ? line.slice(keyword.index).search(name) : -1;
    return at >= 0 && !/[;{=]/.test(line.slice(keyword.index, keyword.index + at));
  });
}

function onlyTestsUseDeprecated(subject, files, read) {
  const lines = (read(subject.file) ?? "").split("\n");
  const at = declarationIndex(lines, subject.symbol);
  if (at < 0) return false;
  const marked = lines.slice(Math.max(0, at - MARKER_LOOKBACK), at).some((l) => DEPRECATION_MARKER.test(l))
    || (subject.file.endsWith(".py") && lines.slice(at + 1, at + 1 + PY_WARNING_LOOKAHEAD).some((l) => PY_DEPRECATION_WARNING.test(l)));
  if (!marked) return false;
  const name = wordRegex(subject.symbol);
  return !files.some((f) => SOURCE_EXTENSIONS.has(extname(f)) && !testFileClass(f)
    && (read(f) ?? "").split("\n").some((line, i) => name.test(line) && !(f === subject.file && i === at)));
}

function legacyCandidates(file, units, { files, read }) {
  const out = [];
  for (const unit of units) {
    for (const subject of unit.subjects) {
      if (subject.symbol === "default" || !onlyTestsUseDeprecated(subject, files, read)) continue;
      out.push({ kind: "legacy-test", file, line: unit.line, symbol: unit.name, detail: `${subject.symbol} in ${subject.file} is deprecated and only tests use it`,
        clusterKey: `legacy ${subjectKey(subject)}`, anchor: `legacy ${subjectKey(subject)}` });
    }
  }
  return out;
}

export const testHygiene = {
  id: "test-hygiene",
  reads: TEST_UNIT_EXTENSIONS,
  blameUnit: ["file with a disabled test was", "files with a disabled test were"],
  scan({ files, read, blame, now, toolCandidates = [] }) {
    const out = [];
    const cache = new Map();
    const cached = (f) => (cache.has(f) ? cache.get(f) : cache.set(f, read(f)).get(f));
    for (const file of [...files].sort()) {
      if (!TEST_UNIT_EXTENSIONS.includes(extname(file)) || exclusionCategory(file)) continue;
      const rustText = file.endsWith(".rs") ? cached(file) ?? "" : null;
      if (!testFileClass(file, { text: rustText })) continue;
      const text = rustText ?? cached(file) ?? "";
      const units = resolveSubjects(file, text, extractTestUnits(file, text), { files, read: cached });
      let times;
      const age = (line) => {
        times ??= blame(file) ?? [];
        const time = times.find((b) => b.line === line)?.time;
        return time === undefined ? "age: unknown" : `age: ${Math.floor((now - time) / 86_400_000)} days`;
      };
      const live = liveUnits(units);
      const found = [...units.filter((u) => u.disabled).map((u) => disabledCandidate(file, u, age)), ...hollowCandidates(file, units, cached),
        ...redundantCandidates(file, live), ...obsoleteCandidates(file, live, toolCandidates), ...legacyCandidates(file, live, { files, read: cached })];
      out.push(...found.sort((a, b) => a.line - b.line));
    }
    return out;
  },
};
