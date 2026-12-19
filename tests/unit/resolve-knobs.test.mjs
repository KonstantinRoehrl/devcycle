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
  "knobs: profile=standard gitPolicy=local-commits-only docTrackingPolicy=standard reviewDepth=auto " +
  "onDeviceGate=auto implementerModel=auto taskReviewerModel=auto " +
  "branchReviewModel=auto walkthroughModel=auto planningStrategy=auto planningBudgetUSD=0 learnStalenessSessions=5 learnStalenessDays=14 learnSessionCap=100 " +
  "handoffNotification=off executionMode=ask driveWatch=end drivePlugins=none";

test("the roster carries the 18 shipped knobs in config.md's roster order", () => {
  assert.deepEqual(ROSTER.map(({ key }) => key), [
    "profile", "gitPolicy", "docTrackingPolicy", "reviewDepth", "onDeviceGate",
    "implementerModel", "taskReviewerModel", "branchReviewModel", "walkthroughModel", "planningStrategy", "planningBudgetUSD",
    "learnStalenessSessions", "learnStalenessDays", "learnSessionCap", "handoffNotification", "executionMode",
    "driveWatch", "drivePlugins",
  ]);
});

test("planningStrategy is a non-live enum, auto unless set, and compares like any recorded knob", () => {
  assert.deepEqual(ROSTER.find((e) => e.key === "planningStrategy"),
    { key: "planningStrategy", kind: "enum", values: ["auto", "status-quo", "inline", "grouped", "checkpointed"], fallback: "auto" });
  for (const value of ["status-quo", "inline", "grouped", "checkpointed"]) {
    const { knobs, explicit } = resolveKnobs(with_({ planningStrategy: value }));
    assert.deepEqual([knobs.planningStrategy, explicit], [value, ["planningStrategy"]], value);
  }
  const { knobs, explicit, warnings } = resolveKnobs(with_({ planningStrategy: "parallel" }));
  assert.deepEqual([knobs.planningStrategy, explicit], ["auto", []]);
  assert.deepEqual(warnings, ["planningStrategy=parallel is not one of auto | status-quo | inline | grouped | checkpointed; using auto"]);
  const dropped = resolveKnobs(with_({ planningStrategy: "grouped-fork" }));
  assert.deepEqual([dropped.knobs.planningStrategy, dropped.explicit], ["auto", []]);
  assert.deepEqual(dropped.warnings, ["planningStrategy=grouped-fork is not one of auto | status-quo | inline | grouped | checkpointed; using auto"]);
  assert.deepEqual(compareKnobs({ planningStrategy: "auto" }, resolveKnobs(with_({ planningStrategy: "inline" })).knobs),
    [{ key: "planningStrategy", old: "auto", new: "inline" }]);
});

test("planningBudgetUSD is a non-live usd knob: a non-negative dollar amount of at most two decimals, 0 unless set", () => {
  assert.deepEqual(ROSTER.find((e) => e.key === "planningBudgetUSD"), { key: "planningBudgetUSD", kind: "usd", fallback: "0" });
  for (const [value, resolved] of [["25", "25"], ["12.5", "12.5"], ["150.00", "150"], ["007.25", "7.25"]]) {
    const { knobs, explicit, warnings } = resolveKnobs(with_({ planningBudgetUSD: value }));
    assert.deepEqual([knobs.planningBudgetUSD, explicit, warnings], [resolved, ["planningBudgetUSD"], []], value);
  }
  for (const value of ["-5", "1.234", "1e3", "$20", ".5", "5."]) {
    const { knobs, explicit, warnings } = resolveKnobs(with_({ planningBudgetUSD: value }));
    assert.deepEqual([knobs.planningBudgetUSD, explicit], ["0", []], value);
    assert.deepEqual(warnings, [`planningBudgetUSD=${value} is not one of a non-negative dollar amount with at most two decimals; using 0`]);
  }
  assert.deepEqual(compareKnobs({ planningBudgetUSD: "0" }, resolveKnobs(with_({ planningBudgetUSD: "40" })).knobs),
    [{ key: "planningBudgetUSD", old: "0", new: "40" }]);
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

test("reviewDepth and onDeviceGate list auto first and fall back to it; no knob falls back to a profile row", () => {
  assert.deepEqual(ROSTER.find((e) => e.key === "reviewDepth"), {
    key: "reviewDepth", kind: "enum", values: ["auto", "profile", "single"], fallback: "auto",
    profileRow: { lean: "single", standard: "single", thorough: "single" },
  });
  assert.deepEqual(ROSTER.find((e) => e.key === "onDeviceGate"),
    { key: "onDeviceGate", kind: "enum", values: ["auto", "human-required", "auto-ok"], fallback: "auto" });
  assert.ok(ROSTER.every((e) => typeof e.fallback === "string"), "a knob still falls back to a profile row");
});

test("reviewDepth and onDeviceGate resolve to auto on every profile when unset", () => {
  for (const profile of ["lean", "standard", "thorough"]) {
    const { knobs, explicit } = resolveKnobs(with_({ profile }), { stored: { profile } });
    assert.equal(knobs.reviewDepth, "auto", profile);
    assert.equal(knobs.onDeviceGate, "auto", profile);
    assert.deepEqual(explicit, ["profile"]);
  }
});

test("reviewDepth=profile is explicit and resolves to the profile's branch-review row", () => {
  for (const [profile, reviewDepth] of Object.entries({ lean: "single", standard: "single", thorough: "single" })) {
    const { knobs, explicit, warnings } = resolveKnobs(with_({ profile, reviewDepth: "profile" }), { stored: { profile } });
    assert.equal(knobs.reviewDepth, reviewDepth, profile);
    assert.deepEqual(explicit, ["profile", "reviewDepth"]);
    assert.deepEqual(warnings, []);
  }
});

test("profile is no value of onDeviceGate: it warns and falls back to auto", () => {
  const { knobs, explicit, warnings } = resolveKnobs(with_({ onDeviceGate: "profile" }));
  assert.equal(knobs.onDeviceGate, "auto");
  assert.deepEqual(explicit, []);
  assert.deepEqual(warnings, ["onDeviceGate=profile is not one of auto | human-required | auto-ok; using auto"]);
});

test("an explicit in-set value wins verbatim over the profile row", () => {
  const { knobs, explicit } = resolveKnobs(with_({ profile: "thorough", reviewDepth: "single", gitPolicy: "open-pr" }));
  assert.equal(knobs.reviewDepth, "single");
  assert.equal(knobs.gitPolicy, "open-pr");
  assert.deepEqual(explicit, ["profile", "gitPolicy", "reviewDepth"]);
});

test("an out-of-set value warns naming knob, value, allowed set and fallback, then falls back", () => {
  const { knobs, explicit, warnings } = resolveKnobs(with_({ profile: "thorough", reviewDepth: "deep" }));
  assert.equal(knobs.reviewDepth, "auto");
  assert.deepEqual(explicit, ["profile"]);
  assert.deepEqual(warnings, ["reviewDepth=deep is not one of auto | profile | single; using auto"]);
});

test("a stored reviewDepth of panel, a value since removed, warns and resolves to auto", () => {
  const { knobs, explicit, warnings } = resolveKnobs(with_({ profile: "thorough", reviewDepth: "panel" }));
  assert.equal(knobs.reviewDepth, "auto");
  assert.deepEqual(explicit, ["profile"]);
  assert.deepEqual(warnings, ["reviewDepth=panel is not one of auto | profile | single; using auto"]);
});

test("an invalid profile falls back to standard with a warning", () => {
  const { knobs, warnings } = resolveKnobs(with_({ profile: "extreme" }));
  assert.equal(knobs.profile, "standard");
  assert.deepEqual(warnings, ["profile=extreme is not one of lean | standard | thorough; using standard"]);
});

test("count knobs: thresholds accept 0, the session cap refuses it, non-integers are refused", () => {
  const ok = resolveKnobs(with_({ learnStalenessSessions: "0", learnStalenessDays: "007" }));
  assert.equal(ok.knobs.learnStalenessSessions, "0");
  assert.equal(ok.knobs.learnStalenessDays, "7");
  assert.deepEqual(ok.explicit, ["learnStalenessSessions", "learnStalenessDays"]);
  const bad = resolveKnobs(with_({ learnSessionCap: "0", learnStalenessDays: "2.5" }));
  assert.equal(bad.knobs.learnSessionCap, "100");
  assert.equal(bad.knobs.learnStalenessDays, "14");
  assert.deepEqual(bad.warnings, [
    "learnStalenessDays=2.5 is not one of a whole number of at least 0; using 14",
    "learnSessionCap=0 is not one of a whole number of at least 1; using 100",
  ]);
});

test("a *Model knob takes a single id or a pool, normalized; auto stays unset", () => {
  const { knobs, explicit } = resolveKnobs(with_({ implementerModel: "claude-a, claude-b ,", taskReviewerModel: "claude-x", branchReviewModel: "auto" }));
  assert.equal(knobs.implementerModel, "claude-a,claude-b");
  assert.equal(knobs.taskReviewerModel, "claude-x");
  assert.equal(knobs.branchReviewModel, "auto");
  assert.deepEqual(explicit, ["implementerModel", "taskReviewerModel"]);
  const bad = resolveKnobs(with_({ walkthroughModel: " , ," }));
  assert.equal(bad.knobs.walkthroughModel, "auto");
  assert.deepEqual(bad.warnings, ["walkthroughModel=, , is not one of auto, a model id, or a comma-separated pool of ids; using auto"]);
});

test("a *Model value with whitespace inside an id is out of set: it warns and falls back", () => {
  for (const value of ["claude-sonnet-4-5 claude-opus-4-1", "claude-a,claude-b claude-c", "claude-a\tclaude-b"]) {
    const { knobs, explicit, warnings } = resolveKnobs(with_({ implementerModel: value }));
    assert.equal(knobs.implementerModel, "auto", value);
    assert.deepEqual(explicit, [], value);
    assert.deepEqual(warnings, [`implementerModel=${value} is not one of auto, a model id, or a comma-separated pool of ids; using auto`]);
  }
});

// Every value a resolution can print must survive its own knobs: line, or `--compare` reports a
// change on every resume.
test("a printed knobs: line round-trips to no change over the out-of-set and edge-case corpus", () => {
  const corpus = [
    UNSET,
    with_(Object.fromEntries(ROSTER.map(({ key }) => [key, ""]))),
    with_(Object.fromEntries(ROSTER.map(({ key }) => [key, "auto"]))),
    with_({ profile: "lean" }),
    with_({ profile: "thorough", reviewDepth: "single", gitPolicy: "open-pr" }),
    with_({ profile: "thorough", reviewDepth: "deep" }),
    with_({ profile: "thorough", reviewDepth: "profile", onDeviceGate: "auto-ok" }),
    with_({ profile: "extreme", gitPolicy: "yolo" }),
    with_({ learnStalenessSessions: "0", learnStalenessDays: "007" }),
    with_({ learnSessionCap: "0", learnStalenessDays: "2.5" }),
    with_({ implementerModel: "claude-a, claude-b ,", taskReviewerModel: "claude-x", branchReviewModel: "auto" }),
    with_({ walkthroughModel: " , ," }),
    with_({ implementerModel: "claude-sonnet-4-5 claude-opus-4-1" }),
    with_({ taskReviewerModel: "claude-a,claude-b claude-c", branchReviewModel: "claude-a\tclaude-b" }),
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
  assert.equal(formatExplicitLine(["gitPolicy", "reviewDepth"]), "explicit: gitPolicy reviewDepth");
});

test("a recorded line yields only roster key=value tokens", () => {
  assert.deepEqual(parseRecordedLine("- knobs: profile=lean gitPolicy=open-pr implementerModel=a,b"), { profile: "lean", gitPolicy: "open-pr", implementerModel: "a,b" });
  assert.deepEqual(parseRecordedLine("2026-08-06 gitPolicy=open-pr, reviewDepth=auto · profile-asked"), { gitPolicy: "open-pr", reviewDepth: "auto" });
  assert.deepEqual(parseRecordedLine("defaults"), {});
});

test("a knobs: line recorded before crossModelReview was retired resumes with no knob change", () => {
  const OLD_LINE =
    "knobs: profile=standard gitPolicy=local-commits-only docTrackingPolicy=standard reviewDepth=auto " +
    "crossModelReview=false onDeviceGate=auto implementerModel=auto taskReviewerModel=auto " +
    "branchReviewModel=auto walkthroughModel=auto planningStrategy=auto planningBudgetUSD=0 learnStalenessSessions=5 learnStalenessDays=14 learnSessionCap=100 subagentBudget=warn " +
    "handoffNotification=off executionMode=ask driveWatch=end drivePlugins=none";
  const recorded = parseRecordedLine(OLD_LINE);
  assert.equal(Object.hasOwn(recorded, "crossModelReview"), false);
  assert.deepEqual(compareKnobs(recorded, resolveKnobs(UNSET).knobs), []);
  const res = cli([...argv(UNSET), "--compare", OLD_LINE]);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, "");
});

test("compare reports exactly the differing keys, and nothing on agreement", () => {
  const { knobs } = resolveKnobs(with_({ gitPolicy: "open-pr" }));
  assert.deepEqual(compareKnobs(parseRecordedLine(formatKnobsLine(knobs)), knobs), []);
  assert.deepEqual(compareKnobs({ gitPolicy: "local-commits-only", profile: "standard" }, knobs), [{ key: "gitPolicy", old: "local-commits-only", new: "open-pr" }]);
});

test("compare skips a recorded auto only on a knob whose resolution never prints auto", () => {
  const { knobs } = resolveKnobs(with_({ implementerModel: "claude-x", reviewDepth: "single", gitPolicy: "open-pr" }));
  assert.deepEqual(compareKnobs({ gitPolicy: "auto", reviewDepth: "auto", onDeviceGate: "auto", implementerModel: "auto" }, knobs), [
    { key: "reviewDepth", old: "auto", new: "single" },
    { key: "implementerModel", old: "auto", new: "claude-x" },
  ]);
});

test("a knobs: line recorded before auto meant pick-for-me differs from the new defaults on both knobs", () => {
  const { knobs } = resolveKnobs(UNSET);
  assert.deepEqual(compareKnobs(parseRecordedLine("- knobs: reviewDepth=single onDeviceGate=human-required"), knobs), [
    { key: "reviewDepth", old: "single", new: "auto" },
    { key: "onDeviceGate", old: "human-required", new: "auto" },
  ]);
});

test("compare leaves out a live knob, whose reader takes the global value and never the knobs: line", () => {
  const { knobs } = resolveKnobs(with_({ gitPolicy: "open-pr", executionMode: "manual" }));
  assert.deepEqual(compareKnobs({ executionMode: "unattended" }, knobs), []);
  assert.deepEqual(compareKnobs({ executionMode: "unattended", gitPolicy: "local-commits-only" }, knobs), [{ key: "gitPolicy", old: "local-commits-only", new: "open-pr" }]);
  assert.deepEqual(ROSTER.filter((e) => e.live).map(({ key }) => key), ["executionMode", "driveWatch", "drivePlugins"]);
});

test("subagentBudget is retired: off the roster, and an old knobs: line carrying it compares clean", () => {
  assert.ok(!ROSTER.some((e) => e.key === "subagentBudget"));
  assert.deepEqual(compareKnobs({ subagentBudget: "enforce" }, resolveKnobs(with_({})).knobs), []);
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

test("reviewDepth's profile row matches config.md's profile matrix, which has no on-device row", () => {
  const config = readFileSync("references/config.md", "utf8");
  const row = (label) => {
    const line = config.split("\n").find((l) => l.startsWith(`| ${label} |`));
    assert.ok(line, `config.md has no "${label}" row`);
    const [lean, standard, thorough] = line.split("|").slice(2, 5).map((c) => c.trim().replace(/`/g, ""));
    return { lean, standard, thorough };
  };
  assert.deepEqual(ROSTER.find((e) => e.key === "reviewDepth").profileRow, row("branch review engine (`reviewDepth`)"));
  assert.ok(!config.split("\n").some((l) => l.startsWith("| on-device gate")), "config.md's profile matrix still carries an on-device row");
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
  assert.match(r.stderr, /^resolve-knobs: missing --profile/);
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
  const differ = cli([...argv(raw), "--compare", "- knobs: gitPolicy=local-commits-only profile=standard"]);
  assert.equal(differ.status, 0, differ.stderr);
  assert.equal(differ.stdout, "gitPolicy: local-commits-only → open-pr\n");
  const agree = cli([...argv(raw), "--compare", "knobs: gitPolicy=open-pr"]);
  assert.equal(agree.stdout, "");
});

test("cli: --compare prints nothing for an executionMode-only difference, but still prints a non-live knob's", () => {
  const raw = with_({ executionMode: "manual" });
  const liveOnly = cli([...argv(raw), "--compare", "- knobs: profile=standard executionMode=ask"]);
  assert.equal(liveOnly.status, 0, liveOnly.stderr);
  assert.equal(liveOnly.stdout, "");
  const mixed = cli([...argv(raw), "--compare", "- knobs: profile=lean executionMode=ask"]);
  assert.equal(mixed.status, 0, mixed.stderr);
  assert.equal(mixed.stdout, "profile: lean → standard\n");
});

test("cli: driveWatch and drivePlugins print on the knobs: line, and --compare prints nothing for them", () => {
  const raw = with_({ driveWatch: "all", drivePlugins: "figma" });
  assert.match(cli(argv(raw)).stdout.split("\n")[0], / executionMode=ask driveWatch=all drivePlugins=figma$/);
  const r = cli([...argv(raw), "--compare", "- knobs: profile=standard driveWatch=end drivePlugins=none"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "");
});

test("cli: --json prints knobs, explicit and warnings", () => {
  const r = cli([...argv(with_({ gitPolicy: "open-pr", reviewDepth: "deep" })), "--json"]);
  const out = JSON.parse(r.stdout);
  assert.equal(out.knobs.gitPolicy, "open-pr");
  assert.deepEqual(out.explicit, ["gitPolicy"]);
  assert.equal(out.warnings.length, 1);
});

const RENAMES = { oldGit: "gitPolicy", oldProfile: "profile" };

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
  const raw = with_({ profile: "standard", planningBudgetUSD: "0", gitPolicy: "local-commits-only" });
  assert.deepEqual(resolveKnobs(raw, { stored: { profile: "standard", planningBudgetUSD: "0" } }).explicit, ["profile", "planningBudgetUSD"]);
  assert.deepEqual(resolveKnobs(raw, { stored: { gitPolicy: "open-pr", profile: "nonsense" } }).explicit, []);
});

test("a value that differs from the fallback is explicit without any stored option", () => {
  assert.deepEqual(resolveKnobs(with_({ profile: "lean", planningBudgetUSD: "25" })).explicit, ["profile", "planningBudgetUSD"]);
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
  const raw = with_({ profile: "standard", driveWatch: "end" });
  const home = makeTempDir("knob-cli-");
  writeInto(home, "settings.json", JSON.stringify({ pluginConfigs: { "devcycle@devcycle": { options: { profile: "standard" } } } }));
  assert.equal(cli(argv(raw), home).stdout.split("\n")[1], "explicit: profile");
  assert.equal(cli(argv(raw)).stdout.split("\n")[1], "explicit:");
});
