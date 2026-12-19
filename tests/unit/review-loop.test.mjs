// The task review loop's shared pieces, now owned by scripts/review-loop.mjs: the round cap, the loop
// id, the exhausted-unresolved status file and the read that holds a task for the user's decision.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { parseLedgerLine } from "../../scripts/task-ledger.mjs";
import { ROUND_CAP, exhaustReviewLoop, pendingReviewLoop, reviewLoopId, narrowDecision, narrowCommandProblem, narrowingDecided } from "../../scripts/review-loop.mjs";
import { writeInto } from "./helpers.mjs";

const STATUS = "status: exhausted-unresolved rounds: 3/3 residue: 2 carried-to: none\n";
const entry = (event, outcome, key) =>
  parseLedgerLine(`- [2026-10-25T10:00:00Z] task=4 event=${event} outcome=${outcome} ref=none key=${key}`);
const rejectedRound3 = entry("review-verdict", "rejected", "4/review-verdict/3/0");
const UNPARSEABLE = "rejected (unparseable findings file: no verdict line)";

test("the review loop's id and round cap", () => {
  assert.equal(ROUND_CAP, 3);
  assert.equal(reviewLoopId("4"), "task-4-review");
});

test("exhaustReviewLoop writes the exhausted-unresolved status and returns the loop id", () => {
  const root = makeTempDir("review-loop-");
  try {
    assert.equal(exhaustReviewLoop(root, "4", 3, 2), "task-4-review");
    assert.equal(readFileSync(join(root, ".devcycle/findings/task-4-review-status.md"), "utf8"), STATUS);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("pendingReviewLoop holds the task only for an exhaustion this ledger holds and no decision follows", () => {
  const root = makeTempDir("review-loop-");
  try {
    assert.equal(pendingReviewLoop(root, "4", [rejectedRound3]), null, "no status file");
    writeInto(root, ".devcycle/findings/task-4-review-status.md", STATUS);
    assert.equal(pendingReviewLoop(root, "4", [rejectedRound3]), "task-4-review");
    assert.equal(pendingReviewLoop(root, "4", []), null, "an earlier cycle's status file with no exhaustion in this ledger");
    assert.equal(pendingReviewLoop(root, "4", [entry("review-verdict", "rejected (missing findings file)", "4/review-verdict/3/0")]), null,
      "a missing findings file exhausts nothing");
    assert.equal(pendingReviewLoop(root, "4", [entry("review-verdict", UNPARSEABLE, "4/review-verdict/3/0")]), null,
      "an unparseable findings file exhausts nothing");
    assert.equal(pendingReviewLoop(root, "4", [entry("review-verdict", "rejected (green gate: exit 1)", "4/review-verdict/3/1")]), "task-4-review",
      "the green gate's rejection at the cap exhausts the loop");
    assert.equal(pendingReviewLoop(root, "4", [rejectedRound3, entry("user-decision", "continue task-4-review", "4/user-decision/0/0")]), null,
      "a decision on the loop after the exhaustion releases it");
    writeInto(root, ".devcycle/findings/task-4-review-status.md", "status: converged rounds: 2/3\n");
    assert.equal(pendingReviewLoop(root, "4", [rejectedRound3]), null, "a status other than exhausted-unresolved");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a narrowing decision names the review loop and the exact command, and counts only until the next verdict", () => {
  const cmd = "node --test tests/unit/a.test.mjs";
  assert.equal(narrowDecision(4, cmd), `task-4-review narrow gate: ${cmd}`);
  const accepted = entry("review-verdict", "accepted", "4/review-verdict/1/0");
  const held = entry("gate", "held (environmental: red on base, exit 1)", "4/gate/1/0");
  const decided = entry("user-decision", narrowDecision(4, cmd), "4/user-decision/0/0");
  assert.equal(narrowingDecided([accepted, held, decided], 4, cmd), true);
  assert.equal(narrowingDecided([accepted, held, decided, held], 4, cmd), true, "a gate line is not a verdict");
  assert.equal(narrowingDecided([accepted, decided], 4, `${cmd} --other`), false, "another command");
  assert.equal(narrowingDecided([accepted, decided], 4, "a.test.mjs"), false, "a suffix of the command is not the command");
  assert.equal(narrowingDecided([accepted, decided], 5, cmd), false, "another task's loop");
  assert.equal(narrowingDecided([decided, accepted], 4, cmd), false, "older than the latest verdict");
  assert.equal(narrowingDecided([decided, entry("review-verdict", "rejected (missing findings file)", "4/review-verdict/1/1")], 4, cmd), true,
    "a findings file with no verdict is not a verdict");
  assert.equal(narrowingDecided([accepted, entry("user-decision", `commit as it stands (task-4-review)`, "4/user-decision/0/0")], 4, cmd), false);
});

test("a narrowed command that would break a ledger line is refused with a reason", () => {
  for (const good of ["node --test tests/unit/a.test.mjs", "grep -q x src/ref=a.txt"])
    assert.equal(narrowCommandProblem(good), null, good);
  for (const bad of ["", "   ", "a\nb", "a\rb", "true ref=x"])
    assert.equal(typeof narrowCommandProblem(bad), "string", JSON.stringify(bad));
});

test("with the plan gate given, a narrowed command must keep or extend its segments", () => {
  assert.equal(narrowCommandProblem("npm test -- a.test.ts", "npm test"), null, "extends the one segment");
  assert.equal(narrowCommandProblem("npm test", "npm test"), null, "keeps it");
  assert.equal(narrowCommandProblem("node --test a.test.mjs", "node scripts/validate.mjs && node --test"), null, "drops one segment, extends the other");
  assert.equal(narrowCommandProblem("lint", "lint && test"), null, "drops a whole segment");
  assert.match(narrowCommandProblem("true", "npm test"), /^the narrowed segment "true" neither keeps nor extends a segment of the plan gate$/);
  assert.match(narrowCommandProblem("npm test | true", "npm test"), /"true"/);
  assert.match(narrowCommandProblem("npm tes", "npm test"), /"npm tes"/, "a shortened word is no narrowing");
  assert.equal(narrowCommandProblem("npm test $(x)", "npm test"), "the narrowed command adds a $( ($(x)) the plan gate does not have");
  assert.equal(narrowCommandProblem("npm test > /dev/null", "npm test"), "the narrowed command adds a > (> /dev/null) the plan gate does not have");
  // A plan gate with its own redirect or substitution allows only those, word for word, not any others.
  assert.equal(narrowCommandProblem("npm test -- a.test.ts 2>&1", "npm test 2>&1"), null, "the plan's own redirect may stay");
  assert.equal(narrowCommandProblem("npm test 2>&1 | tail", "npm test 2>&1 | tail"), null);
  assert.match(narrowCommandProblem("npm test `id`", "npm test > out.txt"), /^the narrowed command adds a ` /);
  assert.match(narrowCommandProblem("npm test -- a > /etc/x", "npm test 2>&1 | tail"), /adds a > \(> \/etc\/x\)/);
  assert.match(narrowCommandProblem("npm test 2>&1 2>&1", "npm test 2>&1"), /adds a >/, "a hazard is kept once per plan occurrence");
  assert.match(narrowCommandProblem('npm test "$(cat /etc/shadow)"', 'echo "$(cat f)" && npm test'), /adds a \$\(/, "a substitution is compared whole, not by its first word");
  assert.equal(narrowCommandProblem("npm test -- a 2>&1", "npm test 2>&1; echo done"), null, "a redirect glued to an operator still matches");
  assert.equal(narrowCommandProblem("npm test 'a", "npm test"), "the narrowed command cannot be split into shell segments");
  assert.equal(typeof narrowCommandProblem("true ref=x", "true"), "string", "the ledger-line checks still run first");
  assert.equal(narrowCommandProblem("true"), null, "without the plan gate, only the ledger-line checks");
});
