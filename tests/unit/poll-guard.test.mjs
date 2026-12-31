// hooks/lib/poll-guard.mjs: a guarded devcycle dispatch may not wait on evidence in an until/while loop
// that sleeps — the #385 hang — nor may any subagent inside an open cycle (#732); the main thread may.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isPollLoop, pollDenyTail, POLL_DENY_TAIL, REVIEWER_POLL_DENY_TAIL } from "../../hooks/lib/poll-guard.mjs";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { REPORT_CPU, REPORT_WAITS, cpuMs, reportedCpuMs, reportedWaits } from "./helpers.mjs";

const HOOK = fileURLToPath(new URL("../../hooks/block-destructive-git.mjs", import.meta.url));
const POLL = 'until grep -q "^# exit" .devcycle/evidence/5-after.txt; do sleep 5; done';
const LOOP_FORMS = [POLL, "while ! test -f x; do sleep 1; done", "while true\ndo\n  sleep 30\ndone"];

test("an until/while loop whose body sleeps is a poll; a bounded or sleepless loop is not", () => {
  for (const c of LOOP_FORMS) assert.equal(isPollLoop(c), true, c);
  for (const c of ["while read l; do echo $l; done < f", "for i in 1 2 3; do sleep 1; done", "sleep 5", "node --test tests/unit/a.test.mjs"])
    assert.equal(isPollLoop(c), false, c);
});

test("a sleep counts only inside its own loop's do…done body, including a nested one", () => {
  for (const c of [
    "while x; do for f in a b; do :; done; sleep 1; done",
    "until test -f y; do if true; then sleep 2; fi; done",
    "while true; do echo done; sleep 1; done",
    "out=$(while ! test -f z; do sleep 1; done)",
  ]) assert.equal(isPollLoop(c), true, c);
});

test("a sleepless loop followed by a later sleep, or loop words inside text, is not a poll", () => {
  for (const c of [
    "while read l; do echo $l; done < f; sleep 2; echo done",
    "while read l; do echo $l; done < f\nsleep 2; for x in a; do :; done",
    'git commit -m "wait a while, do not sleep; done"',
    "echo 'until ready; do sleep 1; done'",
    "cat > poll.sh <<'EOF'\nwhile true; do sleep 1; done\nEOF\nnode poll.sh",
    "cat <<-EOF > s.txt\n\twhile true; do sleep 1; done\n\tEOF",
    "while read l; do echo $l; done < f # then sleep 2 and done",
  ]) assert.equal(isPollLoop(c), false, c);
});

test("a sleep spelled through a path or a wrapper command is still a sleep", () => {
  for (const c of [
    "until [ -f x ]; do /bin/sleep 5; done",
    "until [ -f x ]; do /usr/bin/sleep 5; done",
    "until [ -f x ]; do command sleep 5; done",
    "until [ -f x ]; do env sleep 1; done",
    "until [ -f x ]; do env FOO=1 sleep 1; done",
    "until [ -f x ]; do nohup sleep 1; done",
    "while [ ! -f x ]; do timeout 5 sleep 5; done",
  ]) assert.equal(isPollLoop(c), true, c);
});

test("a wrapper's value-taking option does not hide the sleep behind it", () => {
  for (const c of [
    "while true; do env -u FOO sleep 1; done",
    "while true; do env -C /tmp sleep 1; done",
    "until [ -f x ]; do exec -a name sleep 1; done",
    "until [ -f x ]; do command -p sleep 5; done",
    "until [ -f x ]; do nice -n 5 sleep 1; done",
    "until [ -f x ]; do timeout -k 5 -s KILL 10 sleep 1; done",
  ]) assert.equal(isPollLoop(c), true, c);
});

test("command -v and -V only look a name up, so the sleep they name is not run", () => {
  for (const c of [
    "while read l; do command -v sleep >/dev/null || echo nosleep; done < f",
    "while read l; do command -V sleep; done < f",
  ]) assert.equal(isPollLoop(c), false, c);
});

test("a loop hidden in bash -c, sh -c, zsh -c or eval is still a poll", () => {
  for (const c of [
    "bash -c 'until [ -f x ]; do sleep 1; done'",
    'sh -c "while true; do sleep 1; done"',
    "zsh -c 'until [ -f x ]; do sleep 1; done'",
    "bash -lc 'until [ -f x ]; do sleep 1; done'",
    "eval 'until [ -f x ]; do sleep 1; done'",
    `bash -c 'sh -c "until [ -f x ]; do sleep 1; done"'`,
    `bash -c '${"echo a; ".repeat(20_000)}until [ -f x ]; do sleep 1; done'`,
  ]) assert.equal(isPollLoop(c), true, c.slice(0, 80));
});

test("a loop whose condition runs sleep is a poll", () => {
  for (const c of ["while sleep 1; do :; done", "until ! sleep 1; do :; done"]) assert.equal(isPollLoop(c), true, c);
});

test("wrappers, shells and text around a sleep stay allowed unless a poll loop holds it", () => {
  for (const c of [
    "sleep 5",
    "timeout 10 sleep 1",
    "for i in 1 2 3; do sleep 1; done",
    "until [ -f x ]; do echo waiting; done",
    'echo "until x; do sleep 1; done"',
    "bash -c 'echo hi'",
    "bash -c 'sleep 5'",
    "ls",
    "",
  ]) assert.equal(isPollLoop(c), false, c);
});

function hook(agentType, command, { input = {}, ...options } = {}) {
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ agent_type: agentType, cwd: process.cwd(), tool_input: { command }, ...input }), encoding: "utf8", ...options });
  assert.equal(r.signal, null, "the hook must answer before the timeout kills it");
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
}

test("the git guard denies a guarded dispatch's poll loop and names the bounded forms", () => {
  const out = hook("devcycle:implementer", POLL);
  assert.equal(out.permissionDecision, "deny");
  assert.match(out.permissionDecisionReason, /devcycle: reviewer\/implementer dispatch \(devcycle:implementer\) may not poll .*timeout: 600000.*capture-evidence\.mjs --await/);
});

test("every guarded origin's poll loop is denied", () => {
  for (const origin of ["task-reviewer", "devcycle:task-reviewer", "red-team-reviewer", "devcycle:red-team-reviewer", "implementer", "spec-reviewer", "devcycle:spec-reviewer"])
    assert.equal(hook(origin, POLL)?.permissionDecision, "deny", origin);
});

// A subagent that is not devcycle's is guarded only inside an open cycle, so its folder decides.
const exploreIn = (cwd) => ({ input: { agent_id: "agent-1", cwd } });

test("the main thread, and an agent that is not devcycle's outside a cycle, may still loop", () => {
  const outside = makeTempDir("devcycle-poll-guard-");
  for (const c of LOOP_FORMS) {
    assert.equal(hook("", c), null, c);
    assert.equal(hook("Explore", c, exploreIn(outside)), null, c);
  }
});

test("an agent that is not devcycle's may not poll inside an open cycle (#732)", () => {
  const cwd = makeTempDir("devcycle-poll-guard-");
  mkdirSync(join(cwd, ".devcycle"));
  writeFileSync(join(cwd, ".devcycle", "state.md"), "# devcycle state\n- stage: execution\n");
  const out = hook("Explore", POLL, exploreIn(cwd));
  assert.equal(out?.permissionDecision, "deny");
  const [refusal] = out.permissionDecisionReason.split(" command: ");
  assert.match(refusal, /a subagent \(Explore\) may not poll in an until\/while loop that sleeps.*foreground with the Bash tool's timeout: 600000/);
  assert.doesNotMatch(refusal, /\bgit\b/);
});

// The bound is the guard's own configured timeout, past which `onFailure: block` refuses the command. It
// is held against CPU time, since a loaded machine stretches the wall clock but not the hook's work.
const HOOK_TIMEOUT_MS = 1000 * JSON.parse(readFileSync(new URL("../../hooks/hooks.json", import.meta.url), "utf8"))
  .hooks.PreToolUse.flatMap((entry) => entry.hooks).find((h) => h.command.includes("block-destructive-git")).timeout;

test("a 200 KB command full of loop keywords gets the hook's answer within seconds", () => {
  const command = "while a; do b; ".repeat(14_000);
  assert.ok(command.length >= 200_000);
  const r = spawnSync(process.execPath, ["--import", REPORT_WAITS, "--import", REPORT_CPU, HOOK], {
    input: JSON.stringify({ agent_type: "devcycle:implementer", cwd: process.cwd(), tool_input: { command } }),
    encoding: "utf8",
    timeout: 60_000, // only ends a hang
  });
  assert.equal(r.signal, null, "the hook hung");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "", "a loop that never sleeps is allowed");
  assert.deepEqual(reportedWaits(r.stderr), [], "the hook waited, which its CPU time does not count");
  const used = reportedCpuMs(r.stderr);
  assert.ok(used < HOOK_TIMEOUT_MS, `the hook used ${used} ms of CPU; its timeout is ${HOOK_TIMEOUT_MS} ms`);
});

test("a reviewer's poll-loop denial names the foreground form, never capture-evidence", () => {
  for (const origin of ["devcycle:task-reviewer", "devcycle:red-team-reviewer", "devcycle:spec-reviewer", "task-reviewer"]) {
    const reason = hook(origin, POLL).permissionDecisionReason;
    assert.doesNotMatch(reason, /capture-evidence/, origin);
    assert.match(reason, /foreground with the Bash tool's timeout: 600000; a command that can outlive that is not re-run: report the check as unverified/, origin);
  }
});

test("pollDenyTail picks the implementer's tail only for the implementer", () => {
  assert.equal(pollDenyTail("implementer"), POLL_DENY_TAIL);
  assert.equal(pollDenyTail("devcycle:implementer"), POLL_DENY_TAIL);
  for (const origin of ["devcycle:task-reviewer", "red-team-reviewer", "devcycle:spec-reviewer"])
    assert.equal(pollDenyTail(origin), REVIEWER_POLL_DENY_TAIL, origin);
});

test("a shift, or a redirect glued to a heredoc's delimiter, does not hide the loop behind it (#742)", () => {
  for (const c of [
    "echo $((n << 1))\nwhile true; do sleep 5; done",
    "x=$(( (n + 1) << 2 ))\nuntil test -f x; do sleep 5; done",
    "((n <<= 1))\nwhile true; do sleep 5; done",
    "cat <<EOF>out.txt\nhi\nEOF\nwhile true; do sleep 5; done",
    "cat <<'EOF'>>out.txt\nhi\nEOF\nwhile true; do sleep 5; done",
    "cat <<-EOF>out.txt\n\thi\n\tEOF\nwhile true; do sleep 5; done",
    "cat << EOF>out.txt\nhi\nEOF\nwhile true; do sleep 5; done",
  ]) assert.equal(isPollLoop(c), true, c);
  for (const c of [
    "echo $((n << 1))\nsleep 5",
    "cat <<EOF>poll.sh\nwhile true; do sleep 5; done\nEOF",
    "cat <<'E>F'\nwhile true; do sleep 5; done\nE>F",
  ]) assert.equal(isPollLoop(c), false, c);
});

test("an arithmetic for loop with no condition never ends, so its sleep is a poll (#742)", () => {
  for (const c of ["for ((;;)); do sleep 5; done", "for (( ; ; )); do sleep 5; done", "for ((i=0;;i++)); do sleep 5; done", "for((;;)); do sleep 5; done", "for ((;;))\ndo\n  sleep 5\ndone"])
    assert.equal(isPollLoop(c), true, c);
  for (const c of ["for ((i=0;i<3;i++)); do sleep 5; done", "for ((i=0; i < (1 << 2); i++)); do sleep 5; done", "for ((;;)); do echo x; done", "for i in 1 2; do sleep 5; done"])
    assert.equal(isPollLoop(c), false, c);
});

test("a while loop that only reads its input is bounded by it; any other read loop still waits (#742)", () => {
  for (const c of [
    'while read f; do curl -s "$f"; sleep 1; done < urls.txt',
    'while IFS= read -r f; do sleep 1; done < urls.txt',
    'cat urls.txt | while read -r a b; do sleep 1; done',
    "while read f\ndo\n  sleep 1\ndone < urls.txt",
  ]) assert.equal(isPollLoop(c), false, c);
  for (const c of [
    "while ! read f; do sleep 1; done < pipe",
    "until read f; do sleep 1; done < pipe",
    "while read f < state; do sleep 1; done",
    "while read f <state; do sleep 1; done",
    "while read f || true; do sleep 1; done < urls.txt",
    "while read f; true; do sleep 1; done < urls.txt",
    "while true; do read f; sleep 1; done < urls.txt",
    "while read f; do until test -f \"$f\"; do sleep 1; done; done < urls.txt",
    "while true; do while read f; do sleep 1; done < urls.txt; done",
  ]) assert.equal(isPollLoop(c), true, c);
});

test("a 200 KB command of shifts and parentheses is scanned within seconds (#742)", () => {
  for (const c of ["echo $((".repeat(30_000), "for ((".repeat(30_000), "cat <<EOF>x; ".repeat(15_000)]) {
    const used = cpuMs(() => isPollLoop(c));
    assert.ok(used < 2_000, `used ${used} ms of CPU for ${c.slice(0, 20)}`);
  }
});
