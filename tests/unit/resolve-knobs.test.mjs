import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ROSTER, KNOB_RENAMES, isUnset, resolveKnobs, formatKnobsLine, formatExplicitLine, formatRenamedLine, parseRecordedLine, compareKnobs,
  readStoredOptions, recoverRenamedKnobs, inSet,
} from "../../scripts/resolve-knobs.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { writeInto } from "./helpers.mjs";

const SCRIPT = join(process.cwd(), "scripts/resolve-knobs.mjs");
const UNSET = Object.fromEntries(ROSTER.map(({ key }) => [key, "${user_config." + key + "}"]));
const with_ = (overrides) => ({ ...UNSET, ...overrides });
const argv = (raw) => ROSTER.flatMap(({ key }) => [`--${key}`, raw[key]]);
const cli = (args, home = makeTempDir("knob-cli-")) =>
  spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: home } });

const STANDARD_DEFAULTS =
  "knobs: gitPolicy=local-commits-only docTrackingPolicy=standard onDeviceGate=auto " +
  "subagentModel=auto planningStrategy=auto reviewFixes=medium handoffNotification=off executionMode=ask driveWatch=end drivePlugins=none";

test("the roster carries the shipped settings in config.md's roster order", () => {
  assert.deepEqual(ROSTER.map(({ key }) => key), [
    "gitPolicy", "docTrackingPolicy", "onDeviceGate", "subagentModel", "planningStrategy",
    "reviewFixes", "handoffNotification", "executionMode", "driveWatch", "drivePlugins",
  ]);
});

const REMOVED = {
  crossModelReview: "false", reviewDepth: "panel", subagentBudget: "warn",
  implementerModel: "claude-opus-5-6", taskReviewerModel: "claude-haiku-5-5,claude-opus-5-6", branchReviewModel: "claude-opus-5-6",
  walkthroughModel: "claude-sonnet-5-6", planningBudgetUSD: "25", learnStalenessSessions: "3", learnStalenessDays: "7", learnSessionCap: "50", profile: "thorough",
};

test("a removed setting is ignored silently, stored in settings.json or written on an old knobs: line", () => {
  for (const key of Object.keys(REMOVED)) {
    assert.ok(!ROSTER.some((e) => e.key === key), `${key} is still on the roster`);
    assert.ok(!Object.hasOwn(KNOB_RENAMES, key), `${key} would print a rename notice`);
  }
  const home = makeTempDir("knob-removed-");
  writeInto(home, "settings.json", JSON.stringify({ pluginConfigs: { "devcycle@devcycle": { options: REMOVED } } }));
  const stored = cli(argv(UNSET), home);
  // `profile` is named for the first-run test alone; nothing else about a removed key shows.
  assert.deepEqual([stored.status, stored.stdout, stored.stderr], [0, `${STANDARD_DEFAULTS}\nexplicit: profile\n`, ""]);
  const old = `${STANDARD_DEFAULTS} ${Object.entries(REMOVED).map(([key, value]) => `${key}=${value}`).join(" ")}`;
  const resumed = cli([...argv(UNSET), "--compare", old]);
  assert.deepEqual([resumed.status, resumed.stdout, resumed.stderr], [0, "", ""]);
});

test("a removed value of a kept setting reads as auto, silently, wherever it is still recorded", () => {
  for (const value of ["grouped", "status-quo"]) {
    const rendered = cli(argv(with_({ planningStrategy: value })));
    assert.deepEqual([rendered.status, rendered.stdout, rendered.stderr], [0, `${STANDARD_DEFAULTS}\nexplicit:\n`, ""], value);
    const recorded = STANDARD_DEFAULTS.replace("planningStrategy=auto", `planningStrategy=${value}`);
    assert.notEqual(recorded, STANDARD_DEFAULTS);
    const same = cli([...argv(UNSET), "--compare", recorded]);
    assert.deepEqual([same.status, same.stdout, same.stderr], [0, "", ""], value);
    const changed = cli([...argv(with_({ planningStrategy: "inline" })), "--compare", recorded]);
    assert.equal(changed.stdout, "planningStrategy: auto → inline\n", value);
  }
});

test("a user who stored only the retired profile passes /devcycle:cycle's first-run test as configured, without a notice", () => {
  const home = makeTempDir("knob-profile-only-");
  writeInto(home, "settings.json", JSON.stringify({ pluginConfigs: { "devcycle@devcycle": { options: { profile: "standard" } } } }));
  const r = cli(argv(UNSET), home);
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, `${STANDARD_DEFAULTS}\nexplicit: profile\n`, ""]);
  const test = readFileSync(join(process.cwd(), "commands/cycle.md"), "utf8").match(/\*\*First-run test\.\*\*[\s\S]*?read and run/)[0];
  assert.match(test, /`profile`/, "the first-run test must count the answer the resolver names");
});

test("planningStrategy is a non-live enum, auto unless set, and compares like any recorded knob", () => {
  assert.deepEqual(ROSTER.find((e) => e.key === "planningStrategy"),
    { key: "planningStrategy", kind: "enum", values: ["auto", "inline", "checkpointed"], retired: ["status-quo", "grouped"], fallback: "auto" });
  for (const value of ["inline", "checkpointed"]) {
    const { knobs, explicit } = resolveKnobs(with_({ planningStrategy: value }));
    assert.deepEqual([knobs.planningStrategy, explicit], [value, ["planningStrategy"]], value);
  }
  const { knobs, explicit, warnings } = resolveKnobs(with_({ planningStrategy: "parallel" }));
  assert.deepEqual([knobs.planningStrategy, explicit], ["auto", []]);
  assert.deepEqual(warnings, ["planningStrategy=parallel is not one of auto | inline | checkpointed; using auto"]);
  const dropped = resolveKnobs(with_({ planningStrategy: "grouped-fork" }));
  assert.deepEqual([dropped.knobs.planningStrategy, dropped.explicit], ["auto", []]);
  assert.deepEqual(dropped.warnings, ["planningStrategy=grouped-fork is not one of auto | inline | checkpointed; using auto"]);
  assert.deepEqual(compareKnobs({ planningStrategy: "auto" }, resolveKnobs(with_({ planningStrategy: "inline" })).knobs),
    [{ key: "planningStrategy", old: "auto", new: "inline" }]);
});

test("reviewFixes is a non-live enum that falls back to medium, and a line written before it existed asks nothing", () => {
  assert.deepEqual(ROSTER.find((e) => e.key === "reviewFixes"),
    { key: "reviewFixes", kind: "enum", values: ["high", "medium", "all", "ask", "none"], fallback: "medium" });
  for (const value of ["high", "all", "ask", "none"]) {
    const { knobs, explicit, warnings } = resolveKnobs(with_({ reviewFixes: value }));
    assert.deepEqual([knobs.reviewFixes, explicit, warnings], [value, ["reviewFixes"], []], value);
  }
  for (const value of ["auto", "", "medium"]) assert.deepEqual(resolveKnobs(with_({ reviewFixes: value })).knobs.reviewFixes, "medium", value);
  assert.deepEqual(resolveKnobs(with_({ reviewFixes: "low" })).warnings, ["reviewFixes=low is not one of high | medium | all | ask | none; using medium"]);
  const { knobs } = resolveKnobs(with_({ reviewFixes: "ask" }));
  assert.deepEqual(compareKnobs({ reviewFixes: "medium" }, knobs), [{ key: "reviewFixes", old: "medium", new: "ask" }]);
  assert.deepEqual(compareKnobs({ planningStrategy: "auto" }, knobs), [], "a cycle started before the update is asked about a setting it never had");
});

test("empty, a literal placeholder and auto are the three unset forms", () => {
  for (const v of ["", "   ", "${user_config.gitPolicy}", "auto", " auto ", undefined]) assert.equal(isUnset(v), true, String(v));
  assert.equal(isUnset("open-pr"), false);
});

test("an all-unset invocation resolves every knob to its standard fallback, nothing explicit, no warning", () => {
  for (const raw of [UNSET, with_(Object.fromEntries(ROSTER.map(({ key }) => [key, ""]))), with_(Object.fromEntries(ROSTER.map(({ key }) => [key, "auto"])))]) {
    const { knobs, explicit, warnings } = resolveKnobs(raw);
    assert.equal(formatKnobsLine(knobs), STANDARD_DEFAULTS);
    assert.deepEqual(explicit, []);
    assert.deepEqual(warnings, []);
  }
});

test("onDeviceGate lists auto first and falls back to it", () => {
  assert.deepEqual(ROSTER.find((e) => e.key === "onDeviceGate"),
    { key: "onDeviceGate", kind: "enum", values: ["auto", "human-required", "auto-ok"], fallback: "auto" });
});

test("an explicit in-set value wins verbatim over the fallback", () => {
  const { knobs, explicit } = resolveKnobs(with_({ onDeviceGate: "human-required", gitPolicy: "open-pr" }));
  assert.equal(knobs.onDeviceGate, "human-required");
  assert.equal(knobs.gitPolicy, "open-pr");
  assert.deepEqual(explicit, ["gitPolicy", "onDeviceGate"]);
});

test("an out-of-set value warns naming knob, value, allowed set and fallback, then falls back", () => {
  const { knobs, explicit, warnings } = resolveKnobs(with_({ gitPolicy: "open-pr", onDeviceGate: "deep" }));
  assert.equal(knobs.onDeviceGate, "auto");
  assert.deepEqual(explicit, ["gitPolicy"]);
  assert.deepEqual(warnings, ["onDeviceGate=deep is not one of auto | human-required | auto-ok; using auto"]);
});

test("a model setting takes one id; auto stays unset; several ids warn and fall back", () => {
  const { knobs, explicit } = resolveKnobs(with_({ subagentModel: " claude-x " }));
  assert.deepEqual([knobs.subagentModel, explicit], ["claude-x", ["subagentModel"]]);
  const unset = resolveKnobs(with_({ subagentModel: "auto" }));
  assert.deepEqual([unset.knobs.subagentModel, unset.explicit], ["auto", []]);
  for (const value of ["claude-a,claude-b", "claude-a,", "claude-a claude-b", "claude-a\tclaude-b", ", ,"]) {
    const several = resolveKnobs(with_({ subagentModel: value }));
    assert.equal(several.knobs.subagentModel, "auto", value);
    assert.deepEqual(several.explicit, [], value);
    assert.deepEqual(several.warnings, [`subagentModel=${value} is not one of auto | a model id; using auto`]);
  }
});

// Every value a resolution can print must survive its own knobs: line, or `--compare` reports a
// change on every resume.
test("a printed knobs: line round-trips to no change over the out-of-set and edge-case corpus", () => {
  const corpus = [
    UNSET,
    with_(Object.fromEntries(ROSTER.map(({ key }) => [key, ""]))),
    with_(Object.fromEntries(ROSTER.map(({ key }) => [key, "auto"]))),
    with_({ docTrackingPolicy: "all-local" }),
    with_({ onDeviceGate: "human-required", gitPolicy: "open-pr" }),
    with_({ onDeviceGate: "deep" }),
    with_({ docTrackingPolicy: "all-tracked", onDeviceGate: "auto-ok" }),
    with_({ docTrackingPolicy: "extreme", gitPolicy: "yolo" }),
    with_({ subagentModel: "claude-a, claude-b ," }),
    with_({ subagentModel: "claude-x" }),
    with_({ subagentModel: " , ," }),
    with_({ subagentModel: "claude-sonnet-4-5 claude-opus-4-1" }),
    with_({ subagentModel: "claude-a,claude-b claude-c" }),
    with_({ subagentModel: "claude-a\tclaude-b" }),
  ];
  for (const raw of corpus) {
    const { knobs } = resolveKnobs(raw);
    const line = formatKnobsLine(knobs);
    assert.equal(Object.keys(parseRecordedLine(line)).length, ROSTER.length, line);
    assert.deepEqual(compareKnobs(parseRecordedLine(line), knobs), [], line);
  }
});

test("the explicit line is bare when nothing is explicit", () => {
  assert.equal(formatExplicitLine([]), "explicit:");
  assert.equal(formatExplicitLine(["gitPolicy", "onDeviceGate"]), "explicit: gitPolicy onDeviceGate");
});

test("a recorded line yields only roster key=value tokens", () => {
  assert.deepEqual(parseRecordedLine("- knobs: docTrackingPolicy=all-local gitPolicy=open-pr subagentModel=a,b"), { docTrackingPolicy: "all-local", gitPolicy: "open-pr", subagentModel: "a,b" });
  assert.deepEqual(parseRecordedLine("2026-08-06 gitPolicy=open-pr, reviewDepth=auto · profile-asked"), { gitPolicy: "open-pr" });
  assert.deepEqual(parseRecordedLine("defaults"), {});
});

test("compare reports exactly the differing keys, and nothing on agreement", () => {
  const { knobs } = resolveKnobs(with_({ gitPolicy: "open-pr" }));
  assert.deepEqual(compareKnobs(parseRecordedLine(formatKnobsLine(knobs)), knobs), []);
  assert.deepEqual(compareKnobs({ gitPolicy: "local-commits-only", docTrackingPolicy: "standard" }, knobs), [{ key: "gitPolicy", old: "local-commits-only", new: "open-pr" }]);
});

test("compare skips a recorded auto only on a knob whose resolution never prints auto", () => {
  const { knobs } = resolveKnobs(with_({ subagentModel: "claude-x", onDeviceGate: "auto-ok", gitPolicy: "open-pr" }));
  assert.deepEqual(compareKnobs({ gitPolicy: "auto", onDeviceGate: "auto", subagentModel: "auto" }, knobs), [
    { key: "onDeviceGate", old: "auto", new: "auto-ok" },
    { key: "subagentModel", old: "auto", new: "claude-x" },
  ]);
});

test("a knobs: line recorded before auto meant pick-for-me differs on onDeviceGate, and its retired reviewDepth is ignored", () => {
  const { knobs } = resolveKnobs(UNSET);
  assert.deepEqual(compareKnobs(parseRecordedLine("- knobs: reviewDepth=single onDeviceGate=human-required"), knobs), [
    { key: "onDeviceGate", old: "human-required", new: "auto" },
  ]);
});

test("compare leaves out a live knob, whose reader takes the global value and never the knobs: line", () => {
  const { knobs } = resolveKnobs(with_({ gitPolicy: "open-pr", executionMode: "manual" }));
  assert.deepEqual(compareKnobs({ executionMode: "unattended" }, knobs), []);
  assert.deepEqual(compareKnobs({ executionMode: "unattended", gitPolicy: "local-commits-only" }, knobs), [{ key: "gitPolicy", old: "local-commits-only", new: "open-pr" }]);
  assert.deepEqual(ROSTER.filter((e) => e.live).map(({ key }) => key), ["executionMode", "driveWatch", "drivePlugins"]);
});

test("a stored value for a retired setting is ignored silently: same output as no stored value, no warning", () => {
  const home = makeTempDir("knob-retired-stored-");
  writeInto(home, "settings.json", JSON.stringify({ pluginConfigs: { "devcycle@devcycle": { options: { reviewDepth: "panel" } } } }));
  const stored = cli(argv(UNSET), home);
  const plain = cli(argv(UNSET));
  assert.equal(stored.status, 0, stored.stderr);
  assert.equal(stored.stderr, "");
  assert.equal(stored.stdout, plain.stdout);
  assert.doesNotMatch(stored.stdout, /reviewDepth/);
});

test("compare leaves out executionMode, a live knob whose reader takes the fresh value", () => {
  assert.deepEqual(ROSTER.find((e) => e.key === "executionMode"),
    { key: "executionMode", kind: "enum", values: ["ask", "manual", "unattended"], fallback: "ask", live: true });
  const { knobs } = resolveKnobs(with_({ executionMode: "unattended" }));
  assert.equal(knobs.executionMode, "unattended");
  assert.deepEqual(compareKnobs({ executionMode: "ask" }, knobs), []);
});

test("driveWatch and drivePlugins are live knobs closing the roster, and compare leaves them out", () => {
  assert.deepEqual(ROSTER.slice(-2), [
    { key: "driveWatch", kind: "enum", values: ["end", "wave", "all"], fallback: "end", live: true },
    { key: "drivePlugins", kind: "list", fallback: "none", live: true },
  ]);
  const { knobs, explicit } = resolveKnobs(with_({ driveWatch: "wave", drivePlugins: "context7,figma" }));
  assert.deepEqual([knobs.driveWatch, knobs.drivePlugins, explicit], ["wave", "context7,figma", ["driveWatch", "drivePlugins"]]);
  assert.deepEqual(parseRecordedLine(formatKnobsLine(knobs)).drivePlugins, "context7,figma", "a name list round-trips through the knobs: line");
  assert.deepEqual(compareKnobs({ driveWatch: "end", drivePlugins: "none" }, knobs), []);
});

test("a list knob takes none, all or a comma-separated name list; anything else warns and falls back to none", () => {
  for (const value of ["none", "all", "context7", "context7,figma", "my.plugin_2-x", " figma "])
    assert.equal(resolveKnobs(with_({ drivePlugins: value })).knobs.drivePlugins, value.trim(), value);
  for (const value of ["context7, figma", "context7,", ",figma", "none,figma", "figma,all", "figma;rm"]) {
    const { knobs, explicit, warnings } = resolveKnobs(with_({ drivePlugins: value }));
    assert.deepEqual([knobs.drivePlugins, explicit], ["none", []], value);
    assert.deepEqual(warnings, [`drivePlugins=${value} is not one of none, all, or a comma-separated list of plugin names; using none`], value);
  }
});

test("handoffNotification is a non-live enum, off unless set, and compares like any recorded knob", () => {
  assert.deepEqual(ROSTER.find((e) => e.key === "handoffNotification"),
    { key: "handoffNotification", kind: "enum", values: ["off", "terminal", "push", "both"], fallback: "off" });
  assert.equal(resolveKnobs(with_({})).knobs.handoffNotification, "off");
  const { knobs } = resolveKnobs(with_({ handoffNotification: "both" }));
  assert.equal(knobs.handoffNotification, "both");
  assert.deepEqual(compareKnobs({ handoffNotification: "off" }, knobs), [{ key: "handoffNotification", old: "off", new: "both" }]);
  assert.deepEqual(compareKnobs({ gitPolicy: "local-commits-only" }, knobs), [], "a recorded line that predates the knob is never a difference");
});

test("cli: an all-unset invocation prints the knobs and explicit lines and exits 0", () => {
  const r = cli(argv(UNSET));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `${STANDARD_DEFAULTS}\nexplicit:\n`);
  assert.equal(r.stderr, "");
});

test("cli: a missing knob flag exits 1 naming it", () => {
  const r = cli(argv(UNSET).slice(2));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^resolve-knobs: missing --gitPolicy/);
});

test("cli: an unknown flag exits 1 naming it", () => {
  const r = cli([...argv(UNSET), "--gitpolicy", "open-pr"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /resolve-knobs: unrecognised flag --gitpolicy/);
});

test("cli: an out-of-set value warns on stderr and still exits 0", () => {
  const r = cli(argv(with_({ gitPolicy: "yolo" })));
  assert.equal(r.status, 0);
  assert.match(r.stderr, /^resolve-knobs: warning: gitPolicy=yolo is not one of local-commits-only \| push-allowed \| open-pr; using local-commits-only$/m);
});

test("cli: --compare prints only the differing keys, and nothing on agreement", () => {
  const raw = with_({ gitPolicy: "open-pr" });
  const differ = cli([...argv(raw), "--compare", "- knobs: gitPolicy=local-commits-only docTrackingPolicy=standard"]);
  assert.equal(differ.status, 0, differ.stderr);
  assert.equal(differ.stdout, "gitPolicy: local-commits-only → open-pr\n");
  const agree = cli([...argv(raw), "--compare", "knobs: gitPolicy=open-pr"]);
  assert.equal(agree.stdout, "");
});

test("cli: --compare prints nothing for an executionMode-only difference, but still prints a non-live knob's", () => {
  const raw = with_({ executionMode: "manual" });
  const liveOnly = cli([...argv(raw), "--compare", "- knobs: docTrackingPolicy=standard executionMode=ask"]);
  assert.equal(liveOnly.status, 0, liveOnly.stderr);
  assert.equal(liveOnly.stdout, "");
  const mixed = cli([...argv(raw), "--compare", "- knobs: docTrackingPolicy=all-local executionMode=ask"]);
  assert.equal(mixed.status, 0, mixed.stderr);
  assert.equal(mixed.stdout, "docTrackingPolicy: all-local → standard\n");
});

test("cli: driveWatch and drivePlugins print on the knobs: line, and --compare prints nothing for them", () => {
  const raw = with_({ driveWatch: "all", drivePlugins: "figma" });
  assert.match(cli(argv(raw)).stdout.split("\n")[0], / executionMode=ask driveWatch=all drivePlugins=figma$/);
  const r = cli([...argv(raw), "--compare", "- knobs: docTrackingPolicy=standard driveWatch=end drivePlugins=none"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "");
});

test("cli: --json prints knobs, explicit and warnings", () => {
  const r = cli([...argv(with_({ gitPolicy: "open-pr", onDeviceGate: "deep" })), "--json"]);
  const out = JSON.parse(r.stdout);
  assert.equal(out.knobs.gitPolicy, "open-pr");
  assert.deepEqual(out.explicit, ["gitPolicy"]);
  assert.equal(out.warnings.length, 1);
});

const RENAMES = { oldGit: "gitPolicy" };

test("a rename map starts empty", () => {
  assert.deepEqual(KNOB_RENAMES, {});
});

test("an unset new key takes the old key's stored in-set value", () => {
  const { raw, renamed } = recoverRenamedKnobs({ gitPolicy: "${user_config.gitPolicy}" }, { renames: RENAMES, stored: { oldGit: "open-pr" } });
  assert.equal(raw.gitPolicy, "open-pr");
  assert.deepEqual(renamed, [{ old: "oldGit", key: "gitPolicy", value: "open-pr" }]);
});

test("a value already set under the new key wins and nothing is noted", () => {
  const { raw, renamed } = recoverRenamedKnobs({ gitPolicy: "push-allowed" }, { renames: RENAMES, stored: { oldGit: "open-pr" } });
  assert.equal(raw.gitPolicy, "push-allowed");
  assert.deepEqual(renamed, []);
});

test("an out-of-set or absent stored value counts as unset", () => {
  for (const stored of [{ oldGit: "nonsense" }, {}]) {
    const { raw, renamed } = recoverRenamedKnobs({ gitPolicy: "" }, { renames: RENAMES, stored });
    assert.equal(raw.gitPolicy, "");
    assert.deepEqual(renamed, []);
  }
});

test("the recovered value lands in explicit: through resolveKnobs", () => {
  const unset = Object.fromEntries(ROSTER.map(({ key }) => [key, ""]));
  const { raw } = recoverRenamedKnobs(unset, { renames: RENAMES, stored: { oldGit: "open-pr" } });
  const { knobs, explicit } = resolveKnobs(raw);
  assert.equal(knobs.gitPolicy, "open-pr");
  assert.ok(explicit.includes("gitPolicy"));
});

test("the note names how to store the value under the new name", () => {
  assert.match(formatRenamedLine({ old: "oldGit", key: "gitPolicy", value: "open-pr" }), /^knob-renamed: oldGit → gitPolicy=open-pr; .*claude plugin install devcycle@devcycle --config gitPolicy=open-pr/);
});

test("the stored options come from the user settings file, and a missing or broken file is empty", () => {
  const home = makeTempDir("knob-renames-");
  assert.deepEqual(readStoredOptions({ CLAUDE_CONFIG_DIR: home }), {});
  writeInto(home, "settings.json", "{ not json");
  assert.deepEqual(readStoredOptions({ CLAUDE_CONFIG_DIR: home }), {});
  writeInto(home, "settings.json", JSON.stringify({ pluginConfigs: { "devcycle@devcycle": { options: { oldGit: "open-pr", count: 5 } } } }));
  assert.deepEqual(readStoredOptions({ CLAUDE_CONFIG_DIR: home }), { oldGit: "open-pr", count: "5" });
});

test("a recorded line with the old key compares under the new one, and the new key wins when both appear", () => {
  assert.deepEqual(parseRecordedLine("knobs: oldGit=open-pr", RENAMES), { gitPolicy: "open-pr" });
  assert.deepEqual(parseRecordedLine("knobs: gitPolicy=push-allowed oldGit=open-pr", RENAMES), { gitPolicy: "push-allowed" });
  assert.deepEqual(parseRecordedLine("knobs: oldGit=open-pr"), {});
});

test("every manifest default resolves to its knob's fallback, so an injected default changes no value", () => {
  const { userConfig } = JSON.parse(readFileSync(".claude-plugin/plugin.json", "utf8"));
  for (const entry of ROSTER) {
    const declared = String(userConfig[entry.key].default);
    assert.equal(isUnset(declared) ? entry.fallback : inSet(entry, declared), entry.fallback, entry.key);
  }
});

const DECLARED = () => {
  const { userConfig } = JSON.parse(readFileSync(".claude-plugin/plugin.json", "utf8"));
  return Object.fromEntries(ROSTER.map(({ key }) => [key, String(userConfig[key].default)]));
};

test("options rendered as their declared defaults and stored nowhere are not explicit", () => {
  const { knobs, explicit, warnings } = resolveKnobs(DECLARED());
  assert.equal(formatKnobsLine(knobs), STANDARD_DEFAULTS);
  assert.deepEqual(explicit, []);
  assert.deepEqual(warnings, []);
});

test("a value equal to the fallback is explicit only when the stored options carry the same value", () => {
  const raw = with_({ gitPolicy: "local-commits-only", docTrackingPolicy: "standard" });
  assert.deepEqual(resolveKnobs(raw, { stored: { gitPolicy: "local-commits-only", docTrackingPolicy: "standard" } }).explicit, ["gitPolicy", "docTrackingPolicy"]);
  assert.deepEqual(resolveKnobs(raw, { stored: { gitPolicy: "open-pr", docTrackingPolicy: "nonsense" } }).explicit, []);
});

test("a value that differs from the fallback is explicit without any stored option", () => {
  assert.deepEqual(resolveKnobs(with_({ docTrackingPolicy: "all-local", subagentModel: "claude-x" })).explicit, ["docTrackingPolicy", "subagentModel"]);
});

test("an injected default under the new key still takes the old key's stored value", () => {
  const { raw, renamed } = recoverRenamedKnobs({ gitPolicy: "local-commits-only" }, { renames: RENAMES, stored: { oldGit: "open-pr" } });
  assert.equal(raw.gitPolicy, "open-pr");
  assert.deepEqual(renamed, [{ old: "oldGit", key: "gitPolicy", value: "open-pr" }]);
});

test("the fallback value stored under the new key wins over the old key", () => {
  const { raw, renamed } = recoverRenamedKnobs({ gitPolicy: "local-commits-only" }, { renames: RENAMES, stored: { oldGit: "open-pr", gitPolicy: "local-commits-only" } });
  assert.equal(raw.gitPolicy, "local-commits-only");
  assert.deepEqual(renamed, []);
});

test("cli: explicit: reads the user settings file for a value equal to its default", () => {
  const raw = with_({ docTrackingPolicy: "standard", driveWatch: "end" });
  const home = makeTempDir("knob-cli-");
  writeInto(home, "settings.json", JSON.stringify({ pluginConfigs: { "devcycle@devcycle": { options: { docTrackingPolicy: "standard" } } } }));
  assert.equal(cli(argv(raw), home).stdout.split("\n")[1], "explicit: docTrackingPolicy");
  assert.equal(cli(argv(raw)).stdout.split("\n")[1], "explicit:");
});
