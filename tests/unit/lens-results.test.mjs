import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { makeRepo, commitAll, receiptOf, repoTemplate, sh, writeInto } from "./helpers.mjs";
import { SEVERITIES } from "../../src/core/pure/severities.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "lens-results.mjs");
const DIR = ".devcycle/review/round-1";
const LENSES = [
  { key: "alpha", charter: "alpha review." },
  { key: "beta", charter: "beta review." },
];
const REF = "HEAD~1..HEAD";
const FINDING = { file: "src/a.js", line: 1, claim: "wrong value", severity: "high", measuredAgainst: "docs/spec.md" };

// A repo one commit past its root, the reviewed range being that commit, with the spec in it.
const reviewedRepo = repoTemplate((dir) => {
  cpSync(makeRepo(), dir, { recursive: true });
  writeInto(dir, "src/a.js", "module.exports = 1;\n");
  writeInto(dir, "docs/spec.md", "# Spec\n");
  commitAll(dir, "feature");
});

// The round directory that some commands leave in a fresh fixture, made once per `key` and copied into
// `repo`: every fixture holds the same commits, so the copied files answer the same there. A repo that has
// committed since keeps a valid lens set, which names the range, but needs its own diff file.
const rounds = new Map();
function copyRound(repo, key, make) {
  if (!rounds.has(key)) {
    const source = fixture();
    make(source);
    rounds.set(key, join(source.repo, DIR));
  }
  cpSync(rounds.get(key), join(repo, DIR), { recursive: true });
}

function fixture() {
  const repo = reviewedRepo();
  const payloads = makeTempDir("devcycle-lens-payloads-");
  let n = 0;
  const payload = (value) => {
    const path = join(payloads, `${n++}.json`);
    writeFileSync(path, JSON.stringify(value));
    return path;
  };
  const run = (...args) => {
    const r = spawnSync(process.execPath, [CLI, ...args], { cwd: repo, encoding: "utf8" });
    return { status: r.status, out: r.stdout ? JSON.parse(r.stdout) : null, stderr: r.stderr };
  };
  const save = (lenses = LENSES) =>
    run("save-lenses", "--dir", DIR, "--ref", REF, "--from", payload({ lenses, specPath: "docs/spec.md", lessons: "- lesson one" }));
  // Writes the round's diff file and returns the receipt a lens that read every page gives back.
  const receipt = (dir = DIR) => {
    const r = run("write-diff", "--dir", dir, "--ref", REF);
    assert.equal(r.status, 0, r.stderr);
    return receiptOf(join(repo, dir, "_diff.txt"));
  };
  // What `save()`, or `save()` then `receipt()`, leave, for a case that tests neither command.
  const saved = () => copyRound(repo, "saved", (source) => assert.equal(source.save().status, 0));
  const written = (lenses = LENSES) => {
    copyRound(repo, `written ${lenses.map((lens) => lens.key)}`, (source) => {
      assert.equal(source.save(lenses).status, 0);
      source.receipt();
    });
    return receiptOf(join(repo, DIR, "_diff.txt"));
  };
  return { repo, payload, run, save, saved, written, receipt };
}

test("with no saved lens set, lenses and missing exit non-zero and name the file", () => {
  const { run } = fixture();
  for (const command of ["lenses", "missing"]) {
    const r = run(command, "--dir", DIR);
    assert.equal(r.status, 3, command);
    assert.match(r.out.error, /no saved lens set at .*_lenses\.json/);
  }
});

test("save-lenses then lenses round-trips the lens set, the spec path and the lessons", () => {
  const { repo, run, save } = fixture();
  const saved = save();
  assert.equal(saved.status, 0, saved.stderr);
  assert.deepEqual([saved.out.saved, saved.out.lenses], [true, ["alpha", "beta"]]);
  const loaded = run("lenses", "--dir", DIR);
  assert.equal(loaded.status, 0);
  assert.deepEqual(
    { ref: loaded.out.ref, specPath: loaded.out.specPath, lessons: loaded.out.lessons, lenses: loaded.out.lenses },
    { ref: "HEAD~1..HEAD", specPath: "docs/spec.md", lessons: "- lesson one", lenses: LENSES },
  );
  assert.ok(existsSync(join(repo, DIR, "_lenses.json")));
  assert.equal(existsSync(join(repo, DIR, "_args.json")), false, "the panel's saved-arguments file is never written");
});

test("a recorded lens leaves missing and comes back in its results, in the panel's stored shape", () => {
  const { repo, run, saved, payload, receipt } = fixture();
  saved();
  assert.deepEqual(run("missing", "--dir", DIR).out.missing, ["alpha", "beta"]);
  const rec = run("record", "--dir", DIR, "--lens", "alpha", "--from", payload({ findings: [FINDING], strengths: [], receipt: receipt() }));
  assert.equal(rec.status, 0, rec.stderr);
  assert.deepEqual([rec.out.recorded, rec.out.stored, rec.out.findings], ["alpha", true, 1]);
  const after = run("missing", "--dir", DIR).out;
  assert.deepEqual(after.missing, ["beta"]);
  const stored = { ...FINDING, needsExecution: false, lens: "alpha" };
  assert.deepEqual(after.results, [{ lens: "alpha", findings: [stored], strengths: [] }]);
  const file = JSON.parse(readFileSync(join(repo, DIR, "alpha.json"), "utf8"));
  assert.deepEqual(Object.values(file), [{ findings: [stored], strengths: [] }]);
});

test("a moved branch, a changed charter or an edited spec makes a recorded lens missing again", () => {
  const { repo, run, save, payload, written } = fixture();
  const receipt = written();
  run("record", "--dir", DIR, "--lens", "alpha", "--from", payload({ findings: [], receipt }));
  assert.deepEqual(run("missing", "--dir", DIR).out.missing, ["beta"]);

  writeFileSync(join(repo, "docs", "spec.md"), "# Spec, edited\n");
  assert.deepEqual(run("missing", "--dir", DIR).out.missing, ["alpha", "beta"], "an edited spec");
  writeFileSync(join(repo, "docs", "spec.md"), "# Spec\n");
  assert.deepEqual(run("missing", "--dir", DIR).out.missing, ["beta"], "the spec restored");

  save([{ key: "alpha", charter: "alpha review, sharper." }, LENSES[1]]);
  assert.deepEqual(run("missing", "--dir", DIR).out.missing, ["alpha", "beta"], "a changed charter");
  save();
  assert.deepEqual(run("missing", "--dir", DIR).out.missing, ["beta"], "the charter restored");

  writeFileSync(join(repo, "src", "a.js"), "module.exports = 2;\n");
  commitAll(repo, "move the branch");
  assert.deepEqual(run("missing", "--dir", DIR).out.missing, ["alpha", "beta"], "a moved branch");
});

test("an invalid payload exits non-zero and stores nothing, so the lens stays missing", () => {
  const { repo, run, payload, written } = fixture();
  const full = written();
  const bad = [
    { strengths: [] },
    { findings: [{ ...FINDING, severity: "urgent" }] },
    { findings: [{ ...FINDING, measuredAgainst: "" }] },
    { findings: [{ ...FINDING, line: 0 }] },
    { findings: [], strengths: [{ file: "src/a.js", claim: "good" }] },
  ];
  for (const body of bad) {
    const r = run("record", "--dir", DIR, "--lens", "alpha", "--from", payload({ ...body, receipt: full }));
    assert.equal(r.status, 2, JSON.stringify(body));
    assert.equal(r.out.ok, false);
  }
  assert.equal(existsSync(join(repo, DIR, "alpha.json")), false);
  assert.deepEqual(run("missing", "--dir", DIR).out.missing, ["alpha", "beta"]);
});

// A diff over 30,000 characters whose defect is its last line: a lens that read only the first page never saw it.
function longFixture() {
  const f = fixture();
  const lines = Array.from({ length: 900 }, (_, i) => `const value${i} = compute(${i}, "some argument");`);
  writeFileSync(join(f.repo, "src", "a.js"), [...lines, "module.exports = dividesByZero;", ""].join("\n"));
  commitAll(f.repo, "a long change");
  return f;
}

test("a receipt that misses a page exits non-zero and stores nothing, and the lens runs again", () => {
  const { repo, run, saved, payload, receipt } = longFixture();
  saved();
  const full = receipt();
  const pages = Object.keys(full).length;
  assert.ok(pages > 1);
  assert.ok(readFileSync(join(repo, DIR, "_diff.txt"), "utf8").length > 30_000);

  for (const partial of [undefined, { 1: full[1] }]) {
    const r = run("record", "--dir", DIR, "--lens", "alpha", "--from", payload({ findings: [], receipt: partial }));
    assert.equal(r.status, 2);
    assert.match(r.out.error, /receipt/);
  }
  assert.equal(existsSync(join(repo, DIR, "alpha.json")), false);
  assert.deepEqual(run("missing", "--dir", DIR).out.missing, ["alpha", "beta"]);

  const again = run("record", "--dir", DIR, "--lens", "alpha", "--from", payload({ findings: [{ ...FINDING, line: 901 }], receipt: full }));
  assert.equal(again.status, 0, again.stderr);
  assert.deepEqual(run("missing", "--dir", DIR).out.missing, ["beta"]);
});

test("record without a diff file is an environment error that names write-diff", () => {
  const { run, saved, payload } = fixture();
  saved();
  const r = run("record", "--dir", DIR, "--lens", "alpha", "--from", payload({ findings: [], receipt: { 1: "00000000" } }));
  assert.equal(r.status, 3);
  assert.match(r.out.error, /no diff file at .*_diff\.txt: run write-diff/);
});

test("check-receipt gives the same answer with no saved lens set and writes nothing", () => {
  const { repo, run, payload, receipt } = longFixture();
  const dir = ".devcycle/review/standalone";
  const full = receipt(dir);
  const check = (value) => run("check-receipt", "--dir", dir, "--ref", REF, "--from", payload({ findings: [], receipt: value }));
  assert.deepEqual([check(full).status, check(full).out.covered], [0, true]);
  assert.equal(check({ 1: full[1] }).status, 2);
  assert.deepEqual(readdirSync(join(repo, dir)), ["_diff.txt"]);
});

// What playbooks/reviewing-code.md § 3 relies on: a block `record` or `check-receipt` refuses is exit 2.
test("every block a lens can get wrong exits 2, from record and from check-receipt, and stores nothing", () => {
  const { repo, run, payload, written } = fixture();
  const full = written();
  const unreadable = join(makeTempDir("devcycle-lens-unreadable-"), "block.json");
  writeFileSync(unreadable, "I could not finish the review.");
  const blocks = [unreadable, payload({}), payload([]), payload({ findings: [] }), payload({ findings: [], receipt: { 1: "00000000" } })];
  for (const from of blocks) {
    for (const command of [["record", "--lens", "alpha"], ["check-receipt", "--ref", REF]]) {
      const r = run(...command, "--dir", DIR, "--from", from);
      assert.equal(r.status, 2, `${command[0]} ${readFileSync(from, "utf8")}`);
    }
  }
  assert.equal(run("record", "--dir", DIR, "--lens", "alpha", "--from", payload({ receipt: full })).status, 2, "no findings");
  assert.equal(existsSync(join(repo, DIR, "alpha.json")), false);
});

test("write-diff prints an absolute path for a relative --dir", () => {
  const { repo, run } = fixture();
  const r = run("write-diff", "--dir", DIR, "--ref", REF);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(isAbsolute(r.out.file), r.out.file);
  assert.equal(readFileSync(r.out.file, "latin1"), readFileSync(join(repo, DIR, "_diff.txt"), "latin1"));
});

test("record refuses a lens that is not in the saved lens set", () => {
  const { run, saved, payload } = fixture();
  saved();
  const r = run("record", "--dir", DIR, "--lens", "gamma", "--from", payload({ findings: [] }));
  assert.equal(r.status, 2);
  assert.match(r.out.error, /"gamma" is not in the saved lens set/);
});

const OTHER = { file: "src/a.js", line: 3, claim: "callers get the previous export", severity: "critical", measuredAgainst: "docs/other.md" };

// A round with a lens set saved, one lens per key, and each lens's findings recorded.
function recorded(byLens) {
  const f = fixture();
  copyRound(f.repo, JSON.stringify(byLens), (source) => {
    const receipt = source.written(Object.keys(byLens).map((key) => ({ key, charter: `${key} review.` })));
    for (const [key, findings] of Object.entries(byLens)) {
      const r = source.run("record", "--dir", DIR, "--lens", key, "--from", source.payload({ findings, receipt }));
      assert.equal(r.status, 0, r.stderr);
    }
  });
  const onDisk = (name, dir = DIR) => JSON.parse(readFileSync(join(f.repo, dir, name), "utf8"));
  const propose = (...args) => f.run("propose-merges", "--dir", DIR, ...args);
  const refute = (verdicts, dir = DIR) => f.run("record-refutation", "--dir", dir, "--from", f.payload({ verdicts }));
  return { ...f, onDisk, propose, refute };
}
const verdict = (finding, extra = {}) => ({ finding, outcome: "verified", verification: "read src/a.js", ...extra });
const DEFER = { disposition: "defer", reason: "wording only" };

test("propose-merges numbers each lens's findings, writes them to a file and prints only its path, count and groups", () => {
  const t = recorded({ alpha: [FINDING, { ...FINDING, line: 14, claim: "unrelated heading typo" }], "be#ta": [OTHER] });
  const r = t.propose();
  assert.equal(r.status, 0, r.out?.error);
  assert.deepEqual([r.out.findings, r.out.refutation], [3, "needed"]);
  assert.ok(isAbsolute(r.out.file));
  assert.ok(!JSON.stringify(r.out).includes(FINDING.claim), "the claims belong in the file");
  const saved = t.onDisk("_findings.json");
  assert.deepEqual(saved.findings.map((f) => f.ref), ["alpha#1", "alpha#2", "be#ta#1"]);
  assert.deepEqual(saved.reviewed.branch, sh("git", ["rev-parse", "HEAD"], { cwd: t.repo }).trim());
  assert.deepEqual(r.out.groups.map((g) => g.refs), [["alpha#1", "be#ta#1"]], "close lines in one file are proposed, the far one is not");
  assert.ok(r.out.groups[0].why.length > 0);
});

test("propose-merges proposes findings in different files whose claims share most of their words", () => {
  const claim = "the timeout option is ignored when the retry flag is set";
  const t = recorded({ alpha: [{ ...FINDING, claim }], beta: [{ ...FINDING, file: "src/z.js", line: 400, claim: `${claim} twice` }] });
  assert.deepEqual(t.propose().out.groups.map((g) => g.refs), [["alpha#1", "beta#1"]]);
});

test("a finding with no line is proposed with its file's others, and a chain of near lines stays one group", () => {
  const at = (line, claim, file = "src/a.js") => ({ ...FINDING, file, line, claim });
  const t = recorded({
    alpha: [at(1, "first"), at(400, "fourth", "src/z.js")],
    beta: [at(11, "second"), at(null, "fifth", "src/z.js")],
    gamma: [at(21, "third")],
  });
  assert.deepEqual(t.propose().out.groups.map((g) => g.refs), [["alpha#1", "beta#1", "gamma#1"], ["alpha#2", "beta#2"]]);
});

test("propose-merges refuses while a lens is missing, and names it", () => {
  const f = fixture();
  const receipt = f.written();
  f.run("record", "--dir", DIR, "--lens", "alpha", "--from", f.payload({ findings: [FINDING], receipt }));
  const r = f.run("propose-merges", "--dir", DIR);
  assert.equal(r.status, 3);
  assert.match(r.out.error, /beta/);
});

test("two lenses reporting one defect in different words become one finding with both locations and the higher severity", () => {
  const t = recorded({ alpha: [FINDING], beta: [OTHER] });
  t.propose();
  const r = t.refute([verdict(["alpha#1", "beta#1"])]);
  assert.equal(r.status, 0, r.out?.error);
  assert.deepEqual([r.out.findings, r.out.outcomes, r.out.unjudged], [1, { verified: 1, unverified: 0, refuted: 0 }, []]);
  assert.deepEqual(t.onDisk("_refutation.json").findings, [{
    refs: ["alpha#1", "beta#1"],
    file: OTHER.file, line: OTHER.line, claim: OTHER.claim, severity: "critical",
    locations: [{ file: "src/a.js", line: 1 }, { file: "src/a.js", line: 3 }],
    lenses: ["alpha", "beta"],
    claims: [FINDING.claim, OTHER.claim],
    measuredAgainst: [FINDING.measuredAgainst, OTHER.measuredAgainst],
    needsExecution: false,
    outcome: "verified", verification: "read src/a.js", ran: null,
  }]);
});

test("a merged finding needs execution when any member does, keeps the verdict's ran, and a severity tie goes to the first named", () => {
  const second = { ...OTHER, severity: "high", needsExecution: true };
  const t = recorded({ alpha: [FINDING], beta: [second] });
  t.propose();
  assert.equal(t.refute([verdict(["alpha#1", "beta#1"], { ran: "node --test" })]).status, 0);
  const [merged] = t.onDisk("_refutation.json").findings;
  assert.deepEqual([merged.claim, merged.line, merged.needsExecution, merged.ran], [FINDING.claim, FINDING.line, true, "node --test"]);
});

test("two defects on neighbouring lines stay two when the reader returns them apart", () => {
  const t = recorded({ alpha: [FINDING], beta: [OTHER] });
  assert.equal(t.propose().out.groups.length, 1, "the script does propose them");
  const r = t.refute([verdict("alpha#1"), verdict(["beta#1"], { outcome: "refuted" })]);
  assert.equal(r.status, 0, r.out?.error);
  assert.deepEqual(t.onDisk("_refutation.json").findings.map((f) => [f.refs, f.severity, f.outcome]),
    [[["alpha#1"], "high", "verified"], [["beta#1"], "critical", "refuted"]]);
});

test("a finding no verdict names is stored as unverified and listed as unjudged", () => {
  const t = recorded({ alpha: [FINDING], beta: [OTHER] });
  t.propose();
  const r = t.refute([verdict(["alpha#1"])]);
  assert.equal(r.status, 0, r.out?.error);
  assert.deepEqual([r.out.unjudged, r.out.outcomes], [["beta#1"], { verified: 1, unverified: 1, refuted: 0 }]);
  const left = t.onDisk("_refutation.json").findings.find((f) => f.refs[0] === "beta#1");
  assert.equal(left.outcome, "unverified");
  assert.match(left.verification, /no verdict/);
});

test("a refused verdict exits 2, stores nothing and says what was expected", () => {
  const t = recorded({ alpha: [FINDING, { ...FINDING, line: 2, needsExecution: true }], beta: [OTHER] });
  t.propose();
  const reworded = { ...FINDING, claim: "the value is wrong", needsExecution: false, lens: "alpha" };
  const refused = [
    [[verdict(reworded)], /verdicts\[0\]\.finding.*"alpha#1"/],
    [[verdict({ ...reworded, claim: FINDING.claim })], /verdicts\[0\]\.finding.*"alpha#1"/],
    [[verdict(0)], /verdicts\[0\]\.finding.*"alpha#1"/],
    [[verdict([])], /verdicts\[0\]\.finding.*"alpha#1"/],
    [[verdict("finding 1")], /"finding 1".*alpha#1, alpha#2, beta#1/],
    [[verdict(["alpha#1"]), verdict(["beta#1", "alpha#1"])], /verdicts\[1\]\.finding.*"alpha#1"/],
    [[verdict(["alpha#1"], { outcome: true })], /verdicts\[0\]\.outcome.*verified, unverified, refuted/],
    [[verdict(["alpha#1"], { verification: " " })], /verdicts\[0\]\.verification/],
    [[verdict(["alpha#1", "alpha#2"])], /verdicts\[0\]\.ran.*alpha#2/],
  ];
  for (const [verdicts, message] of refused) {
    const r = t.refute(verdicts);
    assert.equal(r.status, 2, JSON.stringify(verdicts));
    assert.match(r.out.error, message);
  }
  assert.equal(existsSync(join(t.repo, DIR, "_refutation.json")), false);
  assert.equal(t.refute([verdict(["alpha#2"], { ran: "node --test" })]).status, 0);
  assert.equal(t.refute([verdict(["alpha#2"], { outcome: "unverified" })]).status, 0, "only a verified outcome needs ran");
});

test("record-refutation names propose-merges when there is no findings file or the branch has moved", () => {
  const t = recorded({ alpha: [FINDING] });
  assert.equal(t.refute([verdict(["alpha#1"])]).status, 3);
  t.propose();
  writeFileSync(join(t.repo, "src", "a.js"), "module.exports = 2;\n");
  commitAll(t.repo, "move the branch");
  const moved = t.refute([verdict(["alpha#1"])]);
  assert.equal(moved.status, 3);
  assert.match(moved.out.error, /propose-merges/);
});

test("a finished refutation survives a second propose-merges, and a changed finding ends it", () => {
  const t = recorded({ alpha: [FINDING] });
  t.propose();
  assert.equal(t.propose().out.refutation, "needed", "the reader never answered");
  t.refute([verdict(["alpha#1"])]);
  assert.equal(t.propose().out.refutation, "current");
  assert.equal(t.onDisk("_refutation.json").findings.length, 1);
  t.run("record", "--dir", DIR, "--lens", "alpha", "--from", t.payload({ findings: [OTHER], receipt: receiptOf(join(t.repo, DIR, "_diff.txt")) }));
  assert.equal(t.propose().out.refutation, "needed");
  assert.equal(existsSync(join(t.repo, DIR, "_refutation.json")), false);
});

test("--carry brings an earlier round's fixed findings in as previous#n, and leaves refuted and deferred ones", () => {
  const low = { ...FINDING, file: "docs/other.md", line: 90, severity: "low", claim: "heading typo" };
  const medium = { ...FINDING, file: "docs/spec.md", line: 1, severity: "medium", claim: "missing section" };
  const t = recorded({ alpha: [FINDING, low, medium], beta: [OTHER, { ...OTHER, file: "src/z.js", claim: "unused branch" }] });
  t.propose();
  t.refute([verdict(["alpha#1", "beta#1"], { outcome: "unverified" }), verdict(["alpha#2"], DEFER), verdict(["alpha#3"]), verdict(["beta#2"], { outcome: "refuted" })]);
  const next = ".devcycle/review/round-2";
  const r = t.run("propose-merges", "--dir", next, "--carry", join(DIR, "_refutation.json"));
  assert.equal(r.status, 0, r.out?.error);
  const carried = t.onDisk("_findings.json", next).findings;
  assert.deepEqual(carried.map((f) => [f.ref, f.severity]), [["previous#1", "critical"], ["previous#2", "medium"]]);
  assert.equal(t.refute([verdict(["previous#1"], { outcome: "refuted" }), verdict(["previous#2"])], next).status, 0);
  const again = t.onDisk("_refutation.json", next).findings;
  assert.deepEqual(again[0].locations, [{ file: "src/a.js", line: 1 }, { file: "src/a.js", line: 3 }], "a carried finding keeps its locations");
  assert.deepEqual(again[0].lenses, ["alpha", "beta"]);
  assert.deepEqual(again[0].measuredAgainst, [FINDING.measuredAgainst, OTHER.measuredAgainst]);
  assert.deepEqual(again[0].claims, [FINDING.claim, OTHER.claim]);

  assert.equal(t.run("propose-merges", "--dir", next, "--carry", join(next, "_refutation.json")).status, 0, "the carried file may lie in the same directory");
  assert.deepEqual(t.onDisk("_findings.json", next).findings.map((f) => [f.ref, f.severity]), [["previous#1", "medium"]]);
});

test("a --carry file that is missing or unreadable is refused before anything is written", () => {
  const f = fixture();
  const next = ".devcycle/review/round-2";
  const garbled = join(f.repo, "garbled.json");
  writeFileSync(garbled, "{");
  for (const carry of [join(DIR, "_refutation.json"), garbled]) {
    const r = f.run("propose-merges", "--dir", next, "--carry", carry);
    assert.equal(r.status, 2, carry);
    assert.match(r.out.error, /--carry must name/);
  }
  assert.equal(existsSync(join(f.repo, next)), false);
});

test("beside a saved lens set, --from adds findings no lens returned, and --carry keeps the lenses' own too", () => {
  const t = recorded({ alpha: [FINDING] });
  const from = t.payload({ lenses: [{ key: "code-review", findings: [OTHER] }] });
  const r = t.propose("--from", from);
  assert.equal(r.status, 0, r.out?.error);
  assert.deepEqual(t.onDisk("_findings.json").findings.map((f) => f.ref), ["alpha#1", "code-review#1"]);
  assert.equal(t.refute([verdict("alpha#1"), verdict("code-review#1")]).status, 0);
  assert.equal(t.propose("--from", from).out.refutation, "current");
  const again = t.propose("--from", from, "--carry", join(DIR, "_refutation.json"));
  assert.equal(again.status, 0, again.out?.error);
  assert.deepEqual(t.onDisk("_findings.json").findings.map((f) => f.ref), ["alpha#1", "code-review#1", "previous#1", "previous#2"]);
});

test("--from cannot stand in for a saved lens or for the carried findings", () => {
  const t = recorded({ alpha: [FINDING] });
  for (const key of ["alpha", "previous"]) {
    const r = t.propose("--from", t.payload({ lenses: [{ key, findings: [OTHER] }] }));
    assert.equal(r.status, 2, key);
    assert.ok(r.out.error.includes(`"${key}"`), r.out.error);
  }
  assert.equal(existsSync(join(t.repo, DIR, "_findings.json")), false);
});

test("--leave drops a carried finding by any of its references, and refuses a reference the file does not hold", () => {
  const medium = { ...FINDING, file: "docs/spec.md", severity: "medium", claim: "missing section" };
  const t = recorded({ alpha: [FINDING, medium], beta: [OTHER] });
  t.propose();
  t.refute([verdict(["alpha#1", "beta#1"]), verdict("alpha#2", { outcome: "refuted" })]);
  const next = ".devcycle/review/round-2";
  const carry = (...args) => t.run("propose-merges", "--dir", next, "--carry", join(DIR, "_refutation.json"), ...args);

  const unknown = carry("--leave", "beta#1,beta#9");
  assert.equal(unknown.status, 2);
  assert.match(unknown.out.error, /"beta#9".*alpha#1, beta#1, alpha#2/);
  assert.equal(existsSync(join(t.repo, next)), false);
  assert.equal(t.run("propose-merges", "--dir", next, "--leave", "beta#1").status, 2, "nothing is carried");

  const r = carry("--leave", "beta#1, alpha#2");
  assert.equal(r.status, 0, r.out?.error);
  assert.equal(r.out.findings, 0, "a refuted reference may be named too");
});

test("--include carries a named finding --carry would drop, refuted, low or left", () => {
  const low = { ...FINDING, file: "docs/spec.md", line: 90, severity: "low", claim: "heading typo" };
  const t = recorded({ alpha: [FINDING, low], beta: [OTHER] });
  t.propose();
  t.refute([verdict("alpha#1", { outcome: "refuted" }), verdict("alpha#2", DEFER), verdict("beta#1", { outcome: "refuted" })]);
  const next = ".devcycle/review/round-2";
  const carry = (...args) => t.run("propose-merges", "--dir", next, "--carry", join(DIR, "_refutation.json"), ...args);

  const unknown = carry("--include", "alpha#9");
  assert.equal(unknown.status, 2);
  assert.match(unknown.out?.error ?? "", /--include names "alpha#9"/);
  assert.equal(t.run("propose-merges", "--dir", next, "--include", "alpha#1").status, 2, "nothing is carried");

  const r = carry("--include", "alpha#1,alpha#2", "--leave", "alpha#2");
  assert.equal(r.status, 0, r.out?.error);
  const carried = t.onDisk("_findings.json", next).findings;
  assert.deepEqual(carried.map((f) => [f.ref, f.severity, f.previously.outcome]), [["previous#1", "high", "refuted"], ["previous#2", "low", "verified"]]);
});

test("a review without a lens set gives its findings by --from, and its reader answers in the same shape", () => {
  const f = fixture();
  const dir = ".devcycle/review/standalone";
  const lenses = [{ key: "alpha", findings: [FINDING] }, { key: "beta", findings: [OTHER] }];
  const r = f.run("propose-merges", "--dir", dir, "--from", f.payload({ lenses }));
  assert.equal(r.status, 0, r.out?.error);
  assert.equal(f.run("record-refutation", "--dir", dir, "--from", f.payload({ verdicts: [verdict(["alpha#1", "beta#1"])] })).status, 0);
  const bad = f.run("propose-merges", "--dir", dir, "--from", f.payload({ lenses: [{ key: "alpha", findings: [{ ...FINDING, severity: "urgent" }] }] }));
  assert.equal(bad.status, 2);
  assert.match(bad.out.error, /severity must be one of/);
  assert.equal(f.run("propose-merges", "--dir", DIR).status, 3, "nothing to read");
});

test("the lens key previous is reserved", () => {
  const r = fixture().save([{ key: "previous", charter: "x" }]);
  assert.equal(r.status, 2);
  assert.match(r.out.error, /previous/);
});

test("record-refutation accepts the example verdict playbooks/reviewing-code.md shows the reader", () => {
  const playbook = readFileSync(new URL("../../playbooks/reviewing-code.md", import.meta.url), "utf8");
  const example = [...playbook.matchAll(/^ *```json\n([\s\S]*?)^ *```/gm)].map((m) => m[1]).find((block) => block.includes('"verdicts"'));
  assert.ok(example, "§ 3 shows no complete verdict");
  const { verdicts } = JSON.parse(example);
  const refs = verdicts.flatMap((v) => v.finding);
  const low = new Set(verdicts.filter((v) => v.disposition).flatMap((v) => v.finding));
  assert.ok(low.size, "§ 3 shows the reader no low finding's disposition");
  const count = {};
  for (const ref of refs) {
    const [, key, n] = /^(.*)#(\d+)$/.exec(ref);
    count[key] = Math.max(count[key] ?? 0, Number(n));
  }
  const byLens = Object.fromEntries(Object.entries(count).map(([key, n]) => [key, Array.from({ length: n }, (_, i) => ({ ...FINDING, line: i + 1, needsExecution: !low.has(`${key}#${i + 1}`), severity: low.has(`${key}#${i + 1}`) ? "low" : "high" }))]));
  const t = recorded(byLens);
  t.propose();
  const r = t.refute(verdicts);
  assert.equal(r.status, 0, r.out?.error);
  assert.deepEqual(new Set(verdicts.map((v) => v.outcome)), new Set(["verified", "refuted"]));
});

test("a directory outside .devcycle/review/ and a ref git would read as an option are refused", () => {
  const { run, payload } = fixture();
  for (const dir of ["src", ".devcycle/review", ".devcycle/review/a/b"]) {
    assert.equal(run("missing", "--dir", dir).status, 2, dir);
  }
  const from = payload({ lenses: LENSES });
  for (const ref of ["--output=x..HEAD", "HEAD~1..-x", "HEAD", "HEAD~1..HEAD..x"]) {
    assert.equal(run("save-lenses", "--dir", DIR, "--ref", ref, "--from", from).status, 2, ref);
  }
});

test("the severity scale is the run record's, and lens-results does not read it from the panel workflow", () => {
  assert.deepEqual(SEVERITIES, ["critical", "high", "medium", "low"]);
  assert.ok(Object.isFrozen(SEVERITIES));
  assert.doesNotMatch(readFileSync(new URL("../../scripts/lens-results.mjs", import.meta.url), "utf8"), /review-panel/);
});

test("SEVERITIES matches the severity table in references/findings.md, in rank order", () => {
  const doc = readFileSync(new URL("../../references/findings.md", import.meta.url), "utf8");
  const section = doc.split(/^## Severity$/m)[1]?.split(/^## /m)[0] ?? "";
  const documented = [...section.matchAll(/^\| `([a-z]+)` \|/gm)].map((m) => m[1]);
  assert.deepEqual(SEVERITIES, documented);
});

// A finding as record-refutation stores it, and a round directory holding the given ones.
const judged = ({ file = "src/a.js", also = [], ...over }) => ({
  refs: ["alpha#1"], file, line: 1, claim: "wrong value", severity: "high", outcome: "verified",
  locations: [file, ...also].map((path) => ({ file: path, line: 1 })), ...over,
});
// The default directory is the first round's; OTHER_DIR is one no round of a branch review has, as reconcile's.
const OTHER_DIR = ".devcycle/review/reconcile-7-20270101";
function judgedRound(findings, dir = DIR) {
  const { repo, run } = fixture();
  mkdirSync(join(repo, dir), { recursive: true });
  if (findings) writeFileSync(join(repo, dir, "_refutation.json"), JSON.stringify({ reviewed: null, findings: findings.map(judged) }));
  return (...args) => run("fix-groups", "--dir", dir, ...args);
}

test("fix-groups gives one group per file, joins findings that share one, and numbers a group by its first finding", () => {
  const groups = judgedRound([
    {}, { file: "src/b.js", severity: "medium" }, { severity: "medium" }, { file: "src/c.js", also: ["src/b.js"], severity: "medium" }, { file: "src/d.js", outcome: "unverified" },
  ]);
  const r = groups();
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.out.groups, [
    { n: 1, files: ["src/a.js"], findings: [1, 3], blocking: true },
    { n: 2, files: ["src/b.js", "src/c.js"], findings: [2, 4], blocking: false },
    { n: 5, files: ["src/d.js"], findings: [5], blocking: true },
  ]);
  assert.equal(r.out.summary, "Fix agents: 3, for 5 findings in 4 files");
  assert.deepEqual(groups().out, r.out, "a resumed session gets other groups");
});

test("fix-groups joins two groups a later finding connects", () => {
  const { groups } = judgedRound([{}, { file: "src/b.js" }, { file: "src/a.js", also: ["src/b.js"] }])().out;
  assert.deepEqual(groups, [{ n: 1, files: ["src/a.js", "src/b.js"], findings: [1, 2, 3], blocking: true }]);
});

test("outside a round of a branch review, fix-groups fixes medium and above, and a carried medium once", () => {
  const groups = judgedRound([
    { outcome: "refuted" }, { severity: "low" }, { severity: "medium", refs: ["combined#1", "previous#2"] }, { severity: "medium", refs: ["alpha#4"] },
    { file: "src/e.js", refs: ["previous#1"] }, { file: "src/f.js", severity: "medium", refs: ["alpha#6"] },
  ], OTHER_DIR);
  const { out } = groups("--leave", "alpha#4");
  assert.deepEqual(out.groups.map((g) => [g.n, g.findings]), [[5, [5]], [6, [6]]]);
  assert.deepEqual(out.skipped, [
    { finding: 1, why: "refuted" }, { finding: 2, why: "below the bar" }, { finding: 3, why: "already fixed once" }, { finding: 4, why: "left by the user" },
  ]);
  const unknown = groups("--leave", "alpha#9");
  assert.equal(unknown.status, 2);
  assert.match(unknown.out.error, /--leave names "alpha#9"/);
});

test("fix-groups --include groups a named finding whatever it would be left out for", () => {
  const groups = judgedRound([
    { outcome: "refuted", refs: ["previous#1"] },
    { severity: "medium", refs: ["previous#2"] },
    { file: "src/b.js", severity: "low", refs: ["alpha#1"] },
    { file: "src/c.js", severity: "medium", refs: ["alpha#2"] },
    { file: "src/d.js", outcome: "refuted", refs: ["previous#3", "alpha#3"] },
  ], OTHER_DIR);
  const { status, out, stderr } = groups("--include", "previous#1");
  assert.equal(status, 0, stderr);
  assert.deepEqual(out.groups.map((g) => [g.n, g.findings, g.blocking]), [[1, [1], true], [4, [4], false]]);
  assert.deepEqual(out.skipped.map((s) => s.finding), [2, 3, 5], "a finding that was not named came along");
  const all = groups("--leave", "alpha#2", "--include", "previous#1,previous#2,alpha#1,alpha#2,alpha#3").out;
  assert.deepEqual(all.groups.map((g) => [g.n, g.findings]), [[1, [1, 2]], [3, [3]], [4, [4]], [5, [5]]]);
  assert.deepEqual(all.skipped, []);
  const unknown = groups("--include", "alpha#9");
  assert.equal(unknown.status, 2);
  assert.match(unknown.out.error, /--include names "alpha#9"/);
});

test("fix-groups with nothing to fix answers no group, and without a finished refutation it fails", () => {
  assert.deepEqual(judgedRound([{ severity: "low" }])().out.summary, "Fix agents: 0, for 0 findings in 0 files");
  const r = judgedRound(null)();
  assert.equal(r.status, 3);
  assert.match(r.out.error, /_refutation\.json/);
});

const fixedIn = ({ out }) => out.groups.map((g) => g.findings);
const leftIn = ({ out }) => Object.fromEntries(out.skipped.map((s) => [s.finding, s.why]));
const roundDir = (n) => `.devcycle/review/round-${n}`;
const MIXED = [
  { severity: "medium", refs: ["alpha#1"] },
  { severity: "low", refs: ["alpha#2"], disposition: "defer", reason: "wording only" },
  { file: "src/b.js", severity: "low", refs: ["alpha#3"], disposition: "fix", reason: "wrong exit code" },
  { file: "src/b.js", severity: "low", refs: ["alpha#4"], disposition: "defer", reason: "naming" },
  { file: "src/c.js", severity: "low", refs: ["alpha#5"], disposition: "defer", reason: "needs its own agent" },
  { also: ["src/d.js"], severity: "low", refs: ["alpha#6"], disposition: "defer", reason: "opens a second file" },
  { severity: "low", refs: ["previous#1"], disposition: "fix", reason: "still wrong" },
  { severity: "high", outcome: "refuted", refs: ["alpha#7"] },
];

test("round 1 fixes medium and above, and each low one that is recommended or adds no file", () => {
  const r = judgedRound(MIXED.slice(0, 6))();
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(fixedIn(r), [[1, 2], [3, 4]], "a low one in an opened file is fixed although the reader deferred it");
  assert.deepEqual(leftIn(r), { 5: "deferred: needs its own agent", 6: "deferred: opens a second file" });
});

test("round 2 fixes medium and above, and a low one the fixes introduced that adds no file", () => {
  const r = judgedRound(MIXED, roundDir(2))();
  assert.deepEqual(fixedIn(r), [[1, 2]]);
  assert.deepEqual(leftIn(r), {
    3: "recommended, but below the bar of round 2", 4: "deferred: naming", 5: "deferred: needs its own agent",
    6: "deferred: opens a second file", 7: "already fixed once", 8: "refuted",
  });
});

test("round 3 and every later one fix medium and above only", () => {
  const third = judgedRound(MIXED, roundDir(3))();
  assert.deepEqual(fixedIn(third), [[1]]);
  assert.deepEqual([leftIn(third)[2], leftIn(third)[3]], ["deferred: wording only", "recommended, but below the bar of round 3"]);
  assert.deepEqual(fixedIn(judgedRound(MIXED, roundDir(4))()), [[1]]);
});

test("a low one that touches two opened files joins their groups, and opens no file for a further low one", () => {
  const low = (refs, files) => ({ file: files[0], also: files.slice(1), severity: "low", refs: [refs], disposition: "defer", reason: "r" });
  const r = judgedRound([
    { severity: "medium", refs: ["alpha#1"] }, { file: "src/b.js", severity: "medium", refs: ["alpha#2"] },
    low("alpha#3", ["src/a.js", "src/b.js"]), low("alpha#4", ["src/a.js", "src/c.js"]), low("alpha#5", ["src/c.js"]),
  ])();
  assert.deepEqual(fixedIn(r), [[1, 2, 3]]);
  assert.deepEqual(Object.keys(leftIn(r)), ["4", "5"]);
});

test("in rounds 1 and 2 an opened file does not get a refuted low one, or one the user left, fixed", () => {
  const findings = [
    { severity: "medium", refs: ["alpha#1"] },
    { severity: "low", refs: ["alpha#2"], outcome: "refuted" },
    { severity: "low", refs: ["alpha#3"], ...DEFER },
    { severity: "low", refs: ["alpha#4"], ...DEFER },
  ];
  for (const round of [1, 2]) {
    const r = judgedRound(findings, roundDir(round))("--leave", "alpha#3");
    assert.deepEqual(fixedIn(r), [[1, 4]], `round ${round}`);
    assert.deepEqual(leftIn(r), { 2: "refuted", 3: "left by the user" }, `round ${round}`);
  }
});

test("a carried medium that still holds is fixed again in every later round", () => {
  for (const round of [2, 3]) assert.deepEqual(fixedIn(judgedRound([{ severity: "medium", refs: ["previous#1"] }], roundDir(round))()), [[1]], `round ${round}`);
});

test("a result stored without dispositions still groups, and its other low ones are listed as deferred", () => {
  const r = judgedRound([{ severity: "medium" }, { severity: "low", refs: ["alpha#2"] }, { file: "src/b.js", severity: "low", refs: ["alpha#3"] }])();
  assert.deepEqual(fixedIn(r), [[1, 2]]);
  assert.deepEqual(leftIn(r), { 3: "deferred: no recommendation was recorded" });
});

test("a finding the user left opens no file, and one the user added opens its own", () => {
  const groups = judgedRound([
    { severity: "high" }, { severity: "low", refs: ["alpha#2"], ...DEFER },
    { file: "src/b.js", severity: "low", refs: ["alpha#3"], ...DEFER }, { file: "src/b.js", severity: "low", refs: ["alpha#4"], ...DEFER },
  ]);
  const r = groups("--leave", "alpha#1", "--include", "alpha#3");
  assert.deepEqual(fixedIn(r), [[3, 4]]);
  assert.deepEqual(leftIn(r), { 1: "left by the user", 2: "deferred: wording only" });
});

test("the fix value is gone from both commands", () => {
  for (const [command, args] of [["fix-groups", []], ["propose-merges", ["--carry", join(DIR, "_refutation.json")]]]) {
    const r = fixture().run(command, "--dir", DIR, ...args, "--fix", "medium");
    assert.equal(r.status, 2, command);
    assert.match(r.out.error, /--fix/, command);
  }
});

test("--carry brings back every finding the earlier round fixed, by that round's own bar", () => {
  const at = (file, severity, line = 1) => ({ ...FINDING, file, line, severity, claim: `${severity} in ${file}` });
  const t = recorded({ alpha: [at("docs/m.md", "medium"), at("docs/m.md", "low", 300), at("docs/own.md", "low"), at("docs/rest.md", "low")] });
  t.propose();
  const r = t.refute([verdict("alpha#1"), verdict("alpha#2", DEFER), verdict("alpha#3", { disposition: "fix", reason: "wrong name" }), verdict("alpha#4", DEFER)]);
  assert.equal(r.status, 0, r.out?.error);
  const carriedFrom = (dir, next = roundDir(2)) => {
    const merged = t.run("propose-merges", "--dir", next, "--carry", join(dir, "_refutation.json"));
    assert.equal(merged.status, 0, merged.out?.error);
    return t.onDisk("_findings.json", next).findings;
  };
  const carried = carriedFrom(DIR);
  assert.deepEqual(carried.map((f) => [f.file, f.severity]), [["docs/m.md", "medium"], ["docs/m.md", "low"], ["docs/own.md", "low"]]);
  assert.ok(carried.every((f) => !("disposition" in f) && !("reason" in f)), "the next reader sees the earlier recommendation");
  writeFileSync(join(t.repo, roundDir(2), "_refutation.json"), JSON.stringify(t.onDisk("_refutation.json")));
  assert.deepEqual(
    carriedFrom(roundDir(2), roundDir(3)).map((f) => [f.file, f.severity]),
    [["docs/m.md", "medium"], ["docs/m.md", "low"]],
    "a recommended low one that round 2 left unfixed is carried as fixed",
  );
  mkdirSync(join(t.repo, OTHER_DIR), { recursive: true });
  const stored = t.onDisk("_refutation.json");
  stored.findings[0].refs = ["previous#1"];
  writeFileSync(join(t.repo, OTHER_DIR, "_refutation.json"), JSON.stringify(stored));
  assert.deepEqual(carriedFrom(OTHER_DIR).map((f) => f.severity), ["medium"], "reconcile no longer re-checks a medium one that had its fix");
});

test("in a round of a branch review a low verdict needs a disposition and a reason, and nothing above low is ever deferred", () => {
  const low = { ...FINDING, file: "docs/spec.md", line: 90, severity: "low", claim: "heading typo" };
  const t = recorded({ alpha: [FINDING, low] });
  t.propose();
  const refused = [
    [verdict("alpha#2"), /verdicts\[0\]\.disposition.*"fix" or "defer"/],
    [verdict("alpha#2", { disposition: "later", reason: "r" }), /verdicts\[0\]\.disposition.*"fix" or "defer"/],
    [verdict("alpha#2", { disposition: "defer", reason: " " }), /verdicts\[0\]\.reason/],
    [verdict("alpha#1", DEFER), /verdicts\[0\]\.disposition.*high/],
    [verdict(["alpha#1", "alpha#2"], DEFER), /verdicts\[0\]\.disposition.*high/],
  ];
  for (const [given, message] of refused) {
    const r = t.refute([given]);
    assert.equal(r.status, 2, JSON.stringify(given));
    assert.match(r.out.error, message);
  }
  assert.equal(existsSync(join(t.repo, DIR, "_refutation.json")), false);
  assert.equal(t.refute([verdict("alpha#2", { outcome: "refuted" })]).status, 0, "a refuted low one needs no disposition");
  assert.equal(t.refute([verdict("alpha#1", { disposition: "fix", reason: "r" }), verdict("alpha#2", { disposition: "fix", reason: "one\n  line" })]).status, 0);
  const [high, kept] = t.onDisk("_refutation.json").findings;
  assert.equal("disposition" in high, false, "only a low one's recommendation is kept");
  assert.deepEqual([kept.disposition, kept.reason], ["fix", "one line"]);
});

test("outside a round of a branch review the disposition is optional, and a deferred high one is still refused", () => {
  const f = fixture();
  const low = { ...FINDING, severity: "low" };
  assert.equal(f.run("propose-merges", "--dir", OTHER_DIR, "--from", f.payload({ lenses: [{ key: "alpha", findings: [low, { ...OTHER, file: "src/z.js" }] }] })).status, 0);
  const refute = (...verdicts) => f.run("record-refutation", "--dir", OTHER_DIR, "--from", f.payload({ verdicts }));
  assert.equal(refute(verdict("alpha#1")).status, 0);
  assert.equal(refute(verdict("alpha#2", DEFER)).status, 2);
});
