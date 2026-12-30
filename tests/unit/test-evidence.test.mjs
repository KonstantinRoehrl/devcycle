import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { proofRequest, testEvidence, testProofProblem, unrecognisedAfter } from "../../scripts/test-evidence.mjs";
import { makeRepo, writeInto } from "./helpers.mjs";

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
  ])
    assert.equal(testEvidence(`# devcycle-cmd: check\n${output}\n# exit 0\n`), answer, output);
});

const AFTER = ".devcycle/evidence/5-after.txt";
const BEFORE = ".devcycle/evidence/5-before.txt";
const RESULT = "build/test-results/TEST-ATest.xml";
const CMD = "gradle test";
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
  assert.equal(unrecognisedAfter(gradleTask(), report()), AFTER);
  assert.equal(unrecognisedAfter(gradleTask(), report("green-green")), AFTER);
  assert.equal(unrecognisedAfter(gradleTask(), report("convention")), null);
  assert.equal(unrecognisedAfter(gradleTask({ after: captured("ran/unittest-pass") }), report()), null);
  assert.equal(testProofProblem(gradleTask({ after: captured("ran/go-pass") }), report(), "Verdict: accept\n"), null);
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
    assert.equal(testProofProblem(repo, report(), `Verdict: accept\n${line}\n`), null, line);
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
    assert.match(testProofProblem(repo, report(), `Verdict: accept\n${line}\n`) ?? "accepted", why, line);
  assert.match(testProofProblem(gradleTask({ beforeCmd: "gradle check" }), report(), `Tests ran: ${BEFORE} — ATest > a() FAILED\n`),
    /captured another command than/);
  const silent = gradleTask({ after: `# devcycle-cmd: ${CMD}\nmodule a: checked\nmodule b: no tests found? see log\n` });
  assert.equal(unrecognisedAfter(silent, report()), null, "a no-tests message is refused before any reviewer is asked");
  writeInto(repo, RESULT, "0 tests, 0 failures\n");
  assert.match(testProofProblem(repo, report(), `Tests ran: ${RESULT} — 0 tests, 0 failures\n`), /says that no test ran/);
});
