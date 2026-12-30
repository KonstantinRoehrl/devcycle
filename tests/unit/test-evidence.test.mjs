import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { proofRequest, testEvidence, testProofProblem, unrecognisedAfter } from "../../scripts/test-evidence.mjs";
import { makeRepo, writeInto } from "./helpers.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";

// Real output of each runner, captured 2026-12-30: at most the last 24 lines, local paths replaced. The
// directory names what the reader has to answer.
const CAPTURES = new URL("../fixtures/runner-captures/", import.meta.url);
const captured = (name) => readFileSync(new URL(`${name}.txt`, CAPTURES), "utf8");

for (const answer of ["ran", "none", "unrecognised"])
  test(`every capture under ${answer}/ reads as ${answer}`, () => {
    const names = readdirSync(new URL(`${answer}/`, CAPTURES)).map((file) => file.replace(/\.txt$/, ""));
    assert.ok(names.length > 3, `${names.length} captures`);
    assert.deepEqual(names.filter((name) => testEvidence(captured(`${answer}/${name}`)) !== answer), []);
  });

test("a count reads the same whatever runner printed it; other numbers are no count", () => {
  for (const [output, answer] of [
    ["12 passed, 0 failed", "ran"],
    ["\x1b[32m7 passing\x1b[39m (2s)", "ran"],
    ["5 specs, 0 failures", "ran"],
    ["3 examples, 0 failures, 1 pending", "ran"],
    ["0 passed, 0 failed", "none"],
    ["2 specs, 0 failures, 2 pending", "none"],
    ["3 warnings, 0 failures", "unrecognised"],
    ["all good, no test failed", "unrecognised"],
    ["Build succeeded.\n    0 Warning(s)\n    0 Error(s)", "unrecognised"],
    ["TOTAL: 2 SUCCESS", "ran"],
    ["TOTAL: 0 SUCCESS", "none"],
    // A failure count of zero says nothing about how many tests ran.
    ["lint: 0 failed\n> Task :test\nBUILD SUCCESSFUL", "unrecognised"],
    ["fail 0", "unrecognised"],
    ["Failed: 0", "unrecognised"],
    ["0 failing", "unrecognised"],
    ["Passed: 0, Failed: 0", "none"],
    ["2 tests, 0 failures, 1 pendings, 1 omissions", "none"],
    ["2 tests, 0 failures, 1 skipped (1 skipped)", "ran"],
  ])
    assert.equal(testEvidence(`# devcycle-cmd: check\n${output}\n# exit 0\n`), answer, output);
});

const AFTER = ".devcycle/evidence/5-after.txt";
const BEFORE = ".devcycle/evidence/5-before.txt";
const RESULT = "build/test-results/TEST-ATest.xml";
const CMD = "gradle test";
const REPORT = ".devcycle/reports/5.md";
const report = (evidence = "red-green") =>
  `## Task report\n- Evidence: ${evidence} | cmd: ${CMD}\n- Before: ${BEFORE} (exit 1)\n- After: \`${AFTER}\` (exit 0)\n`;

function gradleTask({ after = captured("unrecognised/gradle-pass"), beforeCmd = CMD } = {}) {
  const repo = makeRepo();
  writeInto(repo, ".gitignore", ".devcycle/\nbuild/\n");
  writeInto(repo, AFTER, after);
  writeInto(repo, BEFORE, captured("ran/gradle-fail").replace(/^.*\n/, `# devcycle-cmd: ${beforeCmd}\n`));
  writeInto(repo, RESULT, '<testsuite name="ATest" tests="1" skipped="0" failures="0">\n');
  writeInto(repo, "src/ATest.java", "class ATest { @Test void a() {} }\n");
  writeInto(repo, ".devcycle/notes.txt", "ATest > a() PASSED\n");
  return repo;
}

test("only an unrecognised after capture of a test class asks for proof", () => {
  assert.equal(unrecognisedAfter(gradleTask(), report(), REPORT), AFTER);
  assert.equal(unrecognisedAfter(gradleTask(), report("green-green"), REPORT), AFTER);
  assert.equal(unrecognisedAfter(gradleTask(), report("convention"), REPORT), null);
  assert.equal(unrecognisedAfter(gradleTask({ after: captured("ran/unittest-pass") }), report(), REPORT), null);
  assert.equal(testProofProblem(gradleTask({ after: captured("ran/go-pass") }), report(), "Verdict: accept\n", REPORT), null);
  assert.match(proofRequest(AFTER), /Tests ran: <file> — <one line of that file>/);
});

test("a line quoted from the capture, from a red of the same command or from an ignored result file is proof", () => {
  const repo = gradleTask();
  for (const line of [
    `Tests ran: ${AFTER} — > Task :test`,
    `Tests ran: ${BEFORE} — ATest > a() FAILED`,
    `- **Tests ran:** \`${RESULT}\` - \`<testsuite name="ATest" tests="1"\``,
    `Tests ran: nowhere.txt — made up\nTests ran: ${BEFORE} — 1 test completed, 1 failed`,
  ])
    assert.equal(testProofProblem(repo, report(), `Verdict: accept\n${line}\n`, REPORT), null, line);
});

test("a missing, invented or misplaced quote is no proof, and the reason names what is wrong", () => {
  const repo = gradleTask();
  for (const [line, why] of [
    ["", /has no "Tests ran: <file> — <one line of that file>" line/],
    [`Tests ran: ${AFTER} — 14 tests passed`, /holds no line "14 tests passed"/],
    [`Tests ran: ${AFTER} — >`, /holds no line/],
    [`Tests ran: ${AFTER} — # exit 0`, /holds no line/],
    ["Tests ran: build/missing.xml — tests=1", /is no file in this checkout/],
    ["Tests ran: build/test-results — tests=1", /is no file in this checkout/],
    ["Tests ran: ../outside.txt — tests=1", /is no file in this checkout/],
    ["Tests ran: src/ATest.java — class ATest", /neither a capture this report names nor a result file git ignores/],
    ["Tests ran: .devcycle/notes.txt — ATest > a() PASSED", /neither a capture this report names/],
  ])
    assert.match(testProofProblem(repo, report(), `Verdict: accept\n${line}\n`, REPORT) ?? "accepted", why, line);
  assert.match(testProofProblem(gradleTask({ beforeCmd: "gradle check" }), report(), `Tests ran: ${BEFORE} — ATest > a() FAILED\n`, REPORT),
    /captured another command than/);
  const silent = gradleTask({ after: `# devcycle-cmd: ${CMD}\nmodule a: checked\nmodule b: no tests found? see log\n` });
  assert.equal(unrecognisedAfter(silent, report(), REPORT), null, "a no-tests message is refused before any reviewer is asked");
  writeInto(repo, RESULT, "0 tests, 0 failures\n");
  assert.match(testProofProblem(repo, report(), `Tests ran: ${RESULT} — 0 tests, 0 failures\n`, REPORT), /says that no test ran/);
});

const accept = (file, quote) => `Verdict: accept\nTests ran: ${file} — ${quote}\n`;
const problem = (repo, text, findings) => testProofProblem(repo, text, findings, REPORT) ?? "accepted";

test("#809: an after capture named from the report's own directory is read and judged like any other", () => {
  const repo = gradleTask();
  const text = report().replace(`\`${AFTER}\``, "../evidence/5-after.txt");
  assert.equal(unrecognisedAfter(repo, text, REPORT), "../evidence/5-after.txt");
  assert.match(problem(repo, text, "Verdict: accept\n"), /has no "Tests ran: /);
  assert.equal(problem(repo, text, accept("../evidence/5-after.txt", "> Task :test")), "accepted");
  assert.equal(problem(repo, text, accept(AFTER, "> Task :test")), "accepted");
});

test("#809: an after capture that cannot be read is never taken as needing no proof", () => {
  const repo = gradleTask();
  rmSync(join(repo, AFTER));
  assert.equal(unrecognisedAfter(repo, report(), REPORT), AFTER);
  for (const findings of ["Verdict: accept\n", accept(RESULT, 'tests="1"'), accept(BEFORE, "ATest > a() FAILED")])
    assert.match(problem(repo, report(), findings), /5-after\.txt cannot be read, so nothing shows that a test ran/);
  const unnamed = report().replace(/^- After:.*$/m, "");
  assert.match(problem(repo, unnamed, "Verdict: accept\n"), /names no "- After:" capture/);
  assert.equal(unrecognisedAfter(repo, report("convention"), REPORT), null);
});

test("#809: a red capture on a - Red: line is proof like a before capture of the same command", () => {
  const repo = gradleTask();
  const RED = ".devcycle/evidence/5-red.txt";
  const text = `${report()}- Red: ${RED} (exit 1)\n`;
  writeInto(repo, RED, `# devcycle-cmd: ${CMD}\nBTest > b() FAILED\n# exit 1\n`);
  assert.equal(problem(repo, text, accept(RED, "BTest > b() FAILED")), "accepted");
  writeInto(repo, RED, "# devcycle-cmd: gradle check\nBTest > b() FAILED\n# exit 1\n");
  assert.match(problem(repo, text, accept(RED, "BTest > b() FAILED")), /captured another command than/);
});

test("#809: a link or another spelling of a path cannot quote from outside the checkout or from .devcycle/", (t) => {
  const repo = gradleTask();
  const outside = makeTempDir("test-evidence-outside-");
  writeInto(outside, "secret.txt", "ATest > a() PASSED\n");
  writeInto(repo, ".devcycle/findings/5.md", "ATest > a() PASSED\n");
  const link = (target, rel) => symlinkSync(target, join(repo, rel));
  writeInto(repo, "build/keep.txt", "");
  try {
    link(join(outside, "secret.txt"), "build/out.txt");
  } catch (err) {
    if (err.code === "EPERM") return t.skip("this Windows account may not create symlinks");
    throw err;
  }
  link(join(repo, ".devcycle/findings/5.md"), "build/own.txt");
  link(join(repo, RESULT), "build/result.xml");
  assert.match(problem(repo, report(), accept("build/out.txt", "ATest > a() PASSED")), /is no file in this checkout/);
  assert.match(problem(repo, report(), accept("build/own.txt", "ATest > a() PASSED")), /neither a capture this report names/);
  // A case-sensitive disk has no such file at all, so either refusal is right.
  assert.match(problem(repo, report(), accept(".Devcycle/findings/5.md", "ATest > a() PASSED")),
    /neither a capture this report names|is no file in this checkout/);
  assert.equal(problem(repo, report(), accept("build/result.xml", 'tests="1"')), "accepted");
});
