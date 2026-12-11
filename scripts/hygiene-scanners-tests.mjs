// The test-hygiene sweep's built-in scanner: tests that are disabled, and tests that assert nothing.
// It returns candidates for verification to judge, never findings. The id, kinds and stacks are
// `references/hygiene-sweeps.json`'s `scanners`; the framework vocabulary the rules read through
// lives in `hygiene-test-units.mjs`, and which paths are test files in `generated-paths.mjs`.
import { extname } from "node:path";
import { exclusionCategory, testFileClass } from "./generated-paths.mjs";
import { TEST_UNIT_EXTENSIONS, extractTestUnits, isTautology } from "./hygiene-test-units.mjs";

const FOCUS_REASON = "focus: the other tests in this file do not run";
const UNRECOGNIZED_HELPER = "; assertion helper not recognized";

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

function hollowCandidates(file, units) {
  const out = [];
  for (const unit of units) {
    if (unit.kind !== "test" || unit.disabled || units.some((o) => o.kind === "test" && holds(unit, o))) continue;
    const detail = hollowDetail(unit);
    if (!detail) continue;
    const unknown = unit.unknownHelpers.length > 0;
    out.push({ kind: "hollow-test", file, line: unit.line, symbol: unit.name, detail: detail + (unknown ? UNRECOGNIZED_HELPER : ""),
      ...(unknown ? { noisy: true } : {}) });
  }
  return out;
}

export const testHygiene = {
  id: "test-hygiene",
  reads: TEST_UNIT_EXTENSIONS,
  blameUnit: ["file with a disabled test was", "files with a disabled test were"],
  scan({ files, read, blame, now }) {
    const out = [];
    for (const file of [...files].sort()) {
      if (!TEST_UNIT_EXTENSIONS.includes(extname(file)) || exclusionCategory(file)) continue;
      const rustText = file.endsWith(".rs") ? read(file) ?? "" : null;
      if (!testFileClass(file, { text: rustText })) continue;
      const units = extractTestUnits(file, rustText ?? read(file) ?? "");
      let times;
      const age = (line) => {
        times ??= blame(file) ?? [];
        const time = times.find((b) => b.line === line)?.time;
        return time === undefined ? "age: unknown" : `age: ${Math.floor((now - time) / 86_400_000)} days`;
      };
      const found = [...units.filter((u) => u.disabled).map((u) => disabledCandidate(file, u, age)), ...hollowCandidates(file, units)];
      out.push(...found.sort((a, b) => a.line - b.line));
    }
    return out;
  },
};
