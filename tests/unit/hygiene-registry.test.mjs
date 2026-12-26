import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { METRICS, REGISTRY_PATH, kindIndex, loadRegistry, validateRegistry } from "../../scripts/hygiene-registry.mjs";

const fresh = () => structuredClone(loadRegistry());
const tool = (reg, id) => reg.tools.find((t) => t.id === id);
const expectError = (mutate, pattern) => {
  const reg = fresh();
  mutate(reg);
  const errors = validateRegistry(reg);
  assert.ok(errors.some((e) => pattern.test(e)), `expected ${pattern}, got: ${errors.join(" | ") || "no errors"}`);
};

test("the shipped registry validates and REGISTRY_PATH names it", () => {
  assert.match(REGISTRY_PATH, /references[\\/]hygiene-sweeps\.json$/);
  assert.deepEqual(validateRegistry(loadRegistry()), []);
});

test("the dead-code sweep carries exactly the slice's kinds and default severities", () => {
  const kinds = loadRegistry().sweeps["dead-code"].kinds;
  assert.deepEqual(Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, v.severity])), {
    "dead-code": "medium", "test-only-code": "medium", "over-exported": "low", "test-coverage-gap": "low",
    "commented-out-code": "low", "stale-todo": "low", "unused-env-var": "low",
  });
  assert.equal(loadRegistry().sweeps["dead-code"].notCovered.length, 4);
});

test("knip static mode disables all 202 plugins of the 6.44.2 pin, and only those", () => {
  const knip = tool(loadRegistry(), "knip");
  assert.equal(knip.version, "6.44.2");
  const cfg = knip.modes.static.files["knip.json"];
  const plugins = Object.keys(cfg).filter((k) => k !== "entry");
  assert.equal(plugins.length, 202);
  assert.ok(plugins.every((k) => cfg[k] === false));
  assert.deepEqual(plugins, [...plugins].sort());
  assert.ok(plugins.includes("vite") && plugins.includes("jest") && plugins.includes("eslint"));
});

test("every executing-capable tool keeps a read-only invocation", () => {
  for (const t of loadRegistry().tools)
    for (const mode of Object.values(t.modes))
      for (const inv of mode.invocations)
        assert.ok(!inv.args.some((a) => ["--fix", "--write", "--with-metadata", "--output-file"].includes(a)), `${t.id}/${inv.id}`);
});

test("every pinned tool says when its version was last checked, and only a pinned tool does", () => {
  expectError((r) => { delete tool(r, "knip").checkedOn; }, /^tools\[knip\]\.checkedOn: /);
  expectError((r) => { tool(r, "knip").checkedOn = "2026-02-30"; }, /^tools\[knip\]\.checkedOn: /);
  expectError((r) => { tool(r, "cargo-check").checkedOn = "2026-11-22"; }, /^tools\[cargo-check\]\.checkedOn: /);
});

test("validateRegistry names each violation by path", () => {
  expectError((r) => { tool(r, "knip").stacks = ["cobol"]; }, /^tools\[knip\]\.stacks: /);
  expectError((r) => { tool(r, "tsc").kinds = ["no-such-kind"]; }, /^tools\[tsc\]\.kinds: /);
  expectError((r) => { tool(r, "vulture").adapter = "magic"; }, /^tools\[vulture\]\.adapter: /);
  expectError((r) => { tool(r, "knip").version = "latest"; }, /^tools\[knip\]\.version: /);
  expectError((r) => { tool(r, "knip").command.fetch = ["npx", "-y", "knip"]; }, /^tools\[knip\]\.command\.fetch: /);
  expectError((r) => { tool(r, "tsc").modes.dynamic = tool(r, "tsc").modes.static; }, /^tools\[tsc\]\.modes: /);
  expectError((r) => { tool(r, "knip").modes.executing.invocations[0].args.push("--fix"); },
    /^tools\[knip\]\.modes\.executing\.invocations\[default\]\.args: /);
  expectError((r) => { tool(r, "eslint").modes.executing.invocations[0].args = ["-f", "unix", "--cache", "."]; },
    /^tools\[eslint\]\.modes\.executing\.invocations\[main\]\.args: /);
  expectError((r) => { tool(r, "vulture").modes.static.invocations[0].args = ["{repo}"]; },
    /^tools\[vulture\]\.modes\.static\.invocations\[main\]\.args: /);
  expectError((r) => { tool(r, "knip").modes.static.files["knip.json"].vite = true; }, /^tools\[knip\]\.modes\.static\.files: /);
  expectError((r) => { r.sweeps["dead-code"].kinds["dead-code"].severity = "urgent"; }, /^sweeps\.dead-code\.kinds\.dead-code\.severity: /);
  expectError((r) => { r.scanners["stale-todo"].kinds = ["nope"]; }, /^scanners\.stale-todo\.kinds: /);
  expectError((r) => { r.tools.push(structuredClone(tool(r, "knip"))); }, /^tools\[knip\]: duplicate id/);
});

test("loadRegistry refuses an invalid file and an unreadable one", () => {
  const dir = makeTempDir("hyg-reg-");
  const bad = join(dir, "bad.json");
  writeFileSync(bad, JSON.stringify({ version: 2, stacks: {}, sweeps: {}, scanners: {}, config: {}, tools: [] }));
  assert.throws(() => loadRegistry(bad), /^Error: invalid hygiene registry: .*version/);
  assert.throws(() => loadRegistry(join(dir, "missing.json")), /cannot read /);
});

test("the registry owns tsc's per-project expansion and the raw tools' output formats", () => {
  const reg = loadRegistry();
  assert.deepEqual(tool(reg, "tsc").projects, { config: "tsconfig.json", cap: 20 });
  assert.ok(tool(reg, "tsc").modes.static.invocations[0].args.includes("{project}"));
  assert.equal(tool(reg, "cargo-machete").outputFormat, "cargo-machete");
  assert.equal(tool(reg, "purgecss").outputFormat, "purgecss-json");
});

test("validateRegistry checks the project expansion fields and the raw output formats", () => {
  expectError((r) => { tool(r, "tsc").projects = { config: "tsconfig.json", cap: 0 }; }, /^tools\[tsc\]\.projects: /);
  expectError((r) => { tool(r, "tsc").projects = { config: "/etc/tsconfig.json", cap: 5 }; }, /^tools\[tsc\]\.projects: /);
  expectError((r) => { delete tool(r, "tsc").projects; }, /^tools\[tsc\]\.modes\.static\.invocations\[main\]\.args: .*\{project\}/);
  expectError((r) => { tool(r, "vulture").modes.static.invocations[0].args = ["{project}"]; },
    /^tools\[vulture\]\.modes\.static\.invocations\[main\]\.args: .*\{project\}/);
  expectError((r) => { tool(r, "purgecss").outputFormat = "yaml"; }, /^tools\[purgecss\]\.outputFormat: /);
  expectError((r) => { tool(r, "tsc").outputFormat = "cargo-machete"; }, /^tools\[tsc\]\.outputFormat: .*raw/);
});

test("each sweep names its section title and its coverage noun", () => {
  const dead = loadRegistry().sweeps["dead-code"];
  assert.equal(dead.title, "Dead code");
  assert.equal(dead.noun, "dead-code");
  expectError((r) => { delete r.sweeps["dead-code"].title; }, /sweeps\.dead-code\.title: must be a non-empty string/);
  expectError((r) => { r.sweeps["dead-code"].noun = "Dead Code"; }, /sweeps\.dead-code\.noun: must be a lowercase slug/);
});

test("a kind declared under two sweeps is rejected", () => {
  expectError((r) => {
    r.sweeps.other = { title: "Other", noun: "other", kinds: { "stale-todo": { severity: "low" } }, notCovered: [] };
  }, /sweeps\.other\.kinds\.stale-todo: already declared under sweeps\.dead-code/);
});

test("a kind may cap its severity raise and name the reasons that pass the cap", () => {
  const ok = fresh();
  ok.sweeps["dead-code"].kinds["stale-todo"] = { severity: "low", maxSeverity: "medium", raiseBeyondCapWhen: ["undocumented non-obvious invariant"] };
  assert.deepEqual(validateRegistry(ok), []);
  expectError((r) => { r.sweeps["dead-code"].kinds["stale-todo"].maxSeverity = "urgent"; }, /kinds\.stale-todo\.maxSeverity: must be one of critical, high, medium, low/);
  expectError((r) => { r.sweeps["dead-code"].kinds["dead-code"].maxSeverity = "low"; }, /kinds\.dead-code\.maxSeverity: must not be below its severity medium/);
  expectError((r) => { r.sweeps["dead-code"].kinds["stale-todo"].raiseBeyondCapWhen = ["x"]; }, /kinds\.stale-todo\.raiseBeyondCapWhen: needs a maxSeverity/);
  expectError((r) => { Object.assign(r.sweeps["dead-code"].kinds["stale-todo"], { maxSeverity: "medium", raiseBeyondCapWhen: [] }); },
    /kinds\.stale-todo\.raiseBeyondCapWhen: must be a non-empty array of strings/);
});

test("a kind routes to verification by default or to judgment, and kindIndex lists every kind once", () => {
  const ok = fresh();
  ok.sweeps["dead-code"].kinds["stale-todo"].route = "judgment";
  assert.deepEqual(validateRegistry(ok), []);
  expectError((r) => { r.sweeps["dead-code"].kinds["stale-todo"].route = "lens"; }, /kinds\.stale-todo\.route: must be one of verification, judgment, watch/);
  assert.deepEqual(kindIndex(ok).get("stale-todo"),
    { sweep: "dead-code", severity: "low", maxSeverity: null, raiseBeyondCapWhen: [], route: "judgment" });
  const shipped = loadRegistry();
  assert.equal(kindIndex(shipped).get("dead-code").route, "verification");
  assert.deepEqual([...kindIndex(shipped).keys()], Object.values(shipped.sweeps).flatMap((s) => Object.keys(s.kinds)));
});

test("a scanner may be scoped to the hotspot files, and the hotspot cap is configured", () => {
  assert.equal(loadRegistry().config.hotspotCap, 30);
  const ok = fresh();
  ok.scanners["stale-todo"].scope = "hotspots";
  assert.deepEqual(validateRegistry(ok), []);
  expectError((r) => { r.scanners["stale-todo"].scope = "everywhere"; }, /scanners\.stale-todo\.scope: must be "hotspots" when set/);
  expectError((r) => { r.config.hotspotCap = 0; }, /config\.hotspotCap: must be a positive integer/);
});

test("a scanner that shares a tool's excluded paths must name a registered tool whose invocation passes --ignore", () => {
  assert.equal(loadRegistry().scanners["duplicate-constants"].excludePathsOf, "jscpd");
  assert.deepEqual(validateRegistry(fresh()), []);
  expectError((r) => { r.scanners["duplicate-constants"].excludePathsOf = "jscdp"; },
    /^scanners\.duplicate-constants\.excludePathsOf: must name a registered tool whose invocation passes --ignore/);
  expectError((r) => { r.scanners["duplicate-constants"].excludePathsOf = "knip"; },
    /^scanners\.duplicate-constants\.excludePathsOf: must name a registered tool whose invocation passes --ignore/);
  const ok = fresh();
  ok.scanners["stale-todo"].excludePathsOf = "jscpd";
  assert.deepEqual(validateRegistry(ok), []);
});

test("a tool may be gated on a repo-root package.json dependency", () => {
  const ok = fresh();
  tool(ok, "eslint").when.packageDependency = ["eslint-plugin-jsdoc"];
  assert.deepEqual(validateRegistry(ok), []);
  expectError((r) => { tool(r, "eslint").when.packageDependency = []; }, /tools\[eslint\]\.when\.packageDependency: must be a non-empty array of strings/);
  expectError((r) => { tool(r, "eslint").when.anyFiles = ["x"]; }, /tools\[eslint\]\.when: unknown key anyFiles/);
});

test("write flags are forbidden and every output location sits under {scratch}/", () => {
  const args = (r) => tool(r, "vulture").modes.static.invocations[0].args;
  expectError((r) => { args(r).push("--generate-badge"); }, /forbidden arg --generate-badge/);
  expectError((r) => { args(r).push("--output", "report"); }, /--output: an output location must start with \{scratch\}\//);
  expectError((r) => { args(r).push("--output-dir=out"); }, /--output-dir: an output location must start with \{scratch\}\//);
  const ok = fresh();
  args(ok).push("--output", "{scratch}/report", "--report-dir={scratch}/r");
  assert.deepEqual(validateRegistry(ok), []);
});

test("the duplication sweep carries its kinds, default severities, routes and scanners", () => {
  const reg = loadRegistry();
  const sweep = reg.sweeps.duplication;
  assert.deepEqual([sweep.title, sweep.noun], ["Duplication / single source of truth", "duplication"]);
  assert.deepEqual(Object.fromEntries(Object.entries(sweep.kinds).map(([k, v]) => [k, [v.severity, v.route ?? "verification"]])), {
    "duplicate-constant": ["medium", "verification"], "restated-literal": ["medium", "verification"],
    "missing-owner": ["medium", "verification"], "duplicate-logic": ["medium", "verification"],
    "semantic-duplicate": ["medium", "judgment"], "scattered-env-read": ["low", "verification"],
  });
  assert.deepEqual(sweep.notCovered, ["types and DTOs mirrored across a language boundary",
    "validation rules and error messages restated in prose", "routes and storage keys outside string literals",
    "semantic duplicates outside the hotspot files"]);
  assert.deepEqual(reg.scanners["duplicate-constants"], { sweep: "duplication", kinds: ["duplicate-constant", "restated-literal", "missing-owner"], stacks: null, excludePathsOf: "jscpd" });
  assert.deepEqual(reg.scanners["scattered-env-reads"], { sweep: "duplication", kinds: ["scattered-env-read"], stacks: null, excludePathsOf: "jscpd" });
});

const METRIC_DEFAULT = (value) => ({ value, source: "ESLint", url: "https://eslint.org/docs/latest/rules/complexity" });
const fullDefaults = () => Object.fromEntries(["ccn", "cognitive", "nesting", "params", "nloc", "fileLines"].map((m) => [m, METRIC_DEFAULT(10)]));
const withComplexity = (reg) => {
  reg.complexity = {
    defaults: { "js-ts": fullDefaults(), other: fullDefaults() },
    configKeys: {
      eslint: { stack: "js-ts", files: "eslint-row", keys: { complexity: "ccn", "max-depth": "nesting" } },
      python: { stack: "other", files: ["setup.cfg"], keys: { "max-complexity": "ccn" } },
    },
  };
  return reg;
};

test("the watch route, and no kind carries a history field", () => {
  assert.deepEqual(METRICS, ["ccn", "cognitive", "nesting", "params", "nloc", "fileLines"]);
  const ok = fresh();
  Object.assign(ok.sweeps["dead-code"].kinds["stale-todo"], { route: "watch" });
  assert.deepEqual(validateRegistry(ok), []);
  assert.deepEqual(kindIndex(ok).get("stale-todo"),
    { sweep: "dead-code", severity: "low", maxSeverity: null, raiseBeyondCapWhen: [], route: "watch" });
  assert.ok([...kindIndex(loadRegistry()).values()].every((kind) => !("history" in kind)));
});

test("a fallback tool names another tool of its sweep that shares a stack", () => {
  const ok = fresh();
  tool(ok, "tsc").fallbackFor = "knip";
  assert.deepEqual(validateRegistry(ok), []);
  const bad = /tools\[tsc\]\.fallbackFor: must name another tool of sweep dead-code that shares a stack/;
  expectError((r) => { tool(r, "tsc").fallbackFor = "tsc"; }, bad);
  expectError((r) => { tool(r, "tsc").fallbackFor = "vulture"; }, bad);
  expectError((r) => { tool(r, "tsc").fallbackFor = "nope"; }, bad);
});

test("lizard's write flags are forbidden, and the adapter list comes from the adapters module", () => {
  const args = (r) => tool(r, "vulture").modes.static.invocations[0].args;
  expectError((r) => { args(r).push("-o", "report.csv"); }, /forbidden arg -o/);
  expectError((r) => { args(r).push("--output_file"); }, /forbidden arg --output_file/);
  expectError((r) => { tool(r, "vulture").adapter = "magic"; }, /tools\[vulture\]\.adapter: must be one of raw, knip, tsc/);
});

test("config.hotCommits ships as 3 and must be a positive integer", () => {
  assert.equal(loadRegistry().config.hotCommits, 3);
  expectError((r) => { r.config.hotCommits = 0; }, /config\.hotCommits: must be a positive integer/);
  expectError((r) => { delete r.config.hotCommits; }, /config\.hotCommits: must be a positive integer/);
});

test("the complexity block validates its defaults and config key map", () => {
  assert.deepEqual(validateRegistry(withComplexity(fresh())), []);
  const expectComplexity = (mutate, pattern) => expectError((r) => mutate(withComplexity(r)), pattern);
  expectComplexity((r) => { r.complexity = []; }, /complexity: must be an object/);
  expectComplexity((r) => { delete r.complexity.defaults.other; }, /complexity\.defaults: must be an object with an "other" entry/);
  expectComplexity((r) => { r.complexity.defaults.cobol = fullDefaults(); }, /complexity\.defaults\.cobol: not a stack/);
  expectComplexity((r) => { r.complexity.defaults.other.depth = METRIC_DEFAULT(3); }, /complexity\.defaults\.other\.depth: not a metric/);
  expectComplexity((r) => { delete r.complexity.defaults["js-ts"].nloc; }, /complexity\.defaults\.js-ts\.nloc: must be \{ value: a positive integer/);
  expectComplexity((r) => { r.complexity.defaults.other.ccn.value = 1.5; }, /complexity\.defaults\.other\.ccn: must be/);
  expectComplexity((r) => { r.complexity.defaults.other.ccn.url = "http://x"; }, /complexity\.defaults\.other\.ccn: must be/);
  expectComplexity((r) => { r.complexity.configKeys.eslint.stack = "go"; }, /complexity\.configKeys\.eslint\.stack: must be a stack with defaults/);
  expectComplexity((r) => { r.complexity.configKeys.python.files = []; }, /complexity\.configKeys\.python\.files: must be a non-empty array/);
  expectComplexity((r) => { delete tool(r, "eslint").when; }, /complexity\.configKeys\.eslint\.files: "eslint-row" needs an eslint tool with when\.anyFile/);
  expectComplexity((r) => { r.complexity.configKeys.python.keys = { "max-complexity": "depth" }; }, /complexity\.configKeys\.python\.keys: must map config keys to metrics/);
});

test("the registry ships the test-hygiene sweep and a java stack", () => {
  const reg = loadRegistry();
  assert.deepEqual(reg.stacks.java, { signals: ["pom.xml", "build.gradle", "build.gradle.kts"] });
  assert.deepEqual(Object.keys(reg.sweeps["test-hygiene"].kinds),
    ["obsolete-test", "legacy-test", "hollow-test", "redundant-test", "disabled-test", "mutation-blind-test"]);
  assert.deepEqual(reg.sweeps["test-hygiene"].kinds["obsolete-test"].dependsOnKinds, ["dead-code"]);
  assert.equal(kindIndex(reg).get("obsolete-test").dependsOnKinds[0], "dead-code");
  assert.equal(kindIndex(reg).get("legacy-test").dependsOnKinds, undefined);
  assert.deepEqual(validateRegistry(reg), []);
});

test("dependsOnKinds must name kinds of another sweep", () => {
  expectError((reg) => { reg.sweeps["test-hygiene"].kinds["obsolete-test"].dependsOnKinds = ["legacy-test"]; },
    /sweeps\.test-hygiene\.kinds\.obsolete-test\.dependsOnKinds: must name kinds of other sweeps/);
  expectError((reg) => { reg.sweeps["test-hygiene"].kinds["obsolete-test"].dependsOnKinds = ["no-such-kind"]; },
    /dependsOnKinds: must name kinds of other sweeps/);
});

test("a mutation mode is a known mode, and inPlace and apply are forbidden", () => {
  const mutationTool = (reg, mode) => reg.tools.push({ ...structuredClone(tool(reg, "knip")), id: "mut", modes: { mutation: mode } });
  const ok = fresh();
  mutationTool(ok, { invocations: [{ id: "default", args: ["run"] }] });
  assert.deepEqual(validateRegistry(ok), []);
  expectError((reg) => mutationTool(reg, { invocations: [{ id: "default", args: ["run", "--inPlace"] }] }), /forbidden arg --inPlace/);
  expectError((reg) => mutationTool(reg, { invocations: [{ id: "default", args: ["apply", "x"] }] }), /forbidden arg apply/);
  expectError((reg) => mutationTool(reg, { invocations: [{ id: "default", args: ["run"] }], files: { "stryker.config.json": { inPlace: true } } }),
    /files\.stryker\.config\.json: inPlace rewrites the repo's sources/);
});

test("inPlace is rejected in every written config form and every argument form", () => {
  const mutationTool = (reg, mode) => reg.tools.push({ ...structuredClone(tool(reg, "knip")), id: "mut", modes: { mutation: mode } });
  const withFiles = (files) => (reg) => mutationTool(reg, { invocations: [{ id: "default", args: ["run"] }], files });
  const withArgs = (...args) => (reg) => mutationTool(reg, { invocations: [{ id: "default", args }] });
  const inPlaceFile = /files\.cfg: inPlace rewrites the repo's sources/;
  for (const text of ['{"inPlace": true}', "{'inPlace': true}", "inPlace = true", "inPlace: true", '{"inPlace":"true"}', "module.exports = { inPlace: true };"])
    expectError(withFiles({ cfg: text }), inPlaceFile);
  expectError(withFiles({ cfg: { inPlace: true } }), inPlaceFile);
  expectError(withFiles({ cfg: { nested: { inPlace: true } } }), inPlaceFile);
  expectError(withFiles({ cfg: { json: '{"inPlace": true}' } }), inPlaceFile);
  expectError(withArgs("run", "--inPlace=true"), /forbidden arg --inPlace=true/);
  expectError(withArgs("run", "--inPlace=1"), /forbidden arg --inPlace=1/);
  expectError(withArgs("run", "--inPlace", "true"), /forbidden arg --inPlace/);

  const okFiles = fresh();
  withFiles({ a: '{"inPlace": false}', b: "inPlace = false", c: '{"inPlaceX": true}', d: { inPlace: false }, e: '{"enabled": true}', f: "notinPlace: true" })(okFiles);
  assert.deepEqual(validateRegistry(okFiles), []);
  const okArgs = fresh();
  withArgs("run", "--inPlace=false", "--inPlaceMode=true")(okArgs);
  assert.deepEqual(validateRegistry(okArgs), []);
});

test("the test-hygiene scanner is registered for every stack, with its five kinds", () => {
  assert.deepEqual(loadRegistry().scanners["test-hygiene"],
    { sweep: "test-hygiene", kinds: ["obsolete-test", "legacy-test", "hollow-test", "redundant-test", "disabled-test"], stacks: null });
});

test("the registry marks which dead-code sources find symbol-level dead code, and which kind waits on them", () => {
  const reg = loadRegistry();
  const symbolLevel = reg.tools.filter((t) => t.symbolLevel).map((t) => t.id).sort();
  assert.deepEqual(symbolLevel, ["knip"], "only a tool that names an exported symbol only tests use is symbol-level");
  assert.equal(Object.values(reg.scanners).some((s) => s.symbolLevel), false, "no built-in scanner finds symbol-level dead code");
  assert.equal(kindIndex(reg).get("obsolete-test").needsSymbolLevelSource, true);
  assert.equal(kindIndex(reg).get("legacy-test").needsSymbolLevelSource, undefined);
});

test("symbolLevel is only claimed by a tool or scanner whose kinds include test-only-code", () => {
  for (const id of ["tsc", "eslint", "dotnet-build", "vulture"]) {
    expectError((reg) => { tool(reg, id).symbolLevel = true; }, new RegExp(`tools\\[${id}\\]\\.symbolLevel: .*test-only-code`));
  }
  expectError((reg) => { reg.scanners["static-assets"].symbolLevel = true; }, /scanners\.static-assets\.symbolLevel: .*test-only-code/);
  const reg = fresh();
  tool(reg, "knip").symbolLevel = true;
  assert.deepEqual(validateRegistry(reg), []);
});

test("symbolLevel is a boolean on a tool or scanner, and needsSymbolLevelSource needs dependsOnKinds", () => {
  expectError((reg) => { tool(reg, "knip").symbolLevel = "yes"; }, /tools\[knip\]\.symbolLevel: must be a boolean/);
  expectError((reg) => { reg.scanners["static-assets"].symbolLevel = 1; }, /scanners\.static-assets\.symbolLevel: must be a boolean/);
  expectError((reg) => { reg.sweeps["test-hygiene"].kinds["obsolete-test"].needsSymbolLevelSource = "yes"; },
    /sweeps\.test-hygiene\.kinds\.obsolete-test\.needsSymbolLevelSource: must be a boolean/);
  expectError((reg) => { reg.sweeps["test-hygiene"].kinds["legacy-test"].needsSymbolLevelSource = true; },
    /sweeps\.test-hygiene\.kinds\.legacy-test\.needsSymbolLevelSource: needs dependsOnKinds/);
});
