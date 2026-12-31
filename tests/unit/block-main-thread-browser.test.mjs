// Field contract confirmed against the installed Claude Code binary (2.1.235): `strings -a`
// on the binary surfaced
// the un-minified-enough source of the hook-input builder `Ly(e,t,r,n)`, which returns
// `{ session_id, transcript_path, cwd, prompt_id, permission_mode, agent_id: n?.agentId,
// agent_type: o, effort }` where `o = n?.agentType ?? Z$()`. On the main thread `Z$()` resolves
// to `hookRegistry.mainThreadAgentType()`, whose backing field `#t` starts as `void 0` and is
// only set via `replaceMainThreadAgentType` when a subagent is active — so on the main thread
// `agent_type` is `undefined` and JSON.stringify drops it from the emitted stdin JSON entirely
// (absent key, not empty string). Confirms the brief's expected shape: field name `agent_type`
// (also `agent_id`), empty/absent on the main thread, set to the subagent's name inside one.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import "./helpers.mjs";

const HOOK = join(process.cwd(), "hooks/block-main-thread-browser.mjs");
const cycleAt = (stage) => {
  const dir = makeTempDir("browser-guard-");
  mkdirSync(join(dir, ".devcycle"));
  if (stage !== null) writeFileSync(join(dir, ".devcycle/state.md"), `# devcycle state\n- stage: ${stage}\n`);
  return dir;
};
const CYCLE = cycleAt("execution");
const call = (input, cwd = CYCLE) => spawnSync("node", [HOOK], { input: JSON.stringify({ cwd, session_id: "s1", ...input }), encoding: "utf8", cwd });
const denied = (r) => {
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput.permissionDecision === "deny" : false;
};

const browserCall = (extra) => ({
  hook_event_name: "PreToolUse",
  tool_name: "mcp__claude-in-chrome__computer",
  tool_input: {},
  ...extra,
});

test("allows an on-device-driver subagent browser call", () => {
  const r = call(browserCall({ agent_type: "on-device-driver", agent_id: "abc123" }));
  // allow = either an explicit allow decision or no deny (exit 0, empty/allow output)
  const decision = r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput?.permissionDecision : undefined;
  assert.notEqual(decision, "deny");
  assert.equal(r.status, 0);
});

test("allows the on-device-driver subagent under the plugin-namespaced agent type", () => {
  const r = call(browserCall({ agent_type: "devcycle:on-device-driver", agent_id: "abc123" }));
  const decision = r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput?.permissionDecision : undefined;
  assert.notEqual(decision, "deny");
  assert.equal(r.status, 0);
});

// QC3: the allowlist is two literals rather than a `<plugin>:` prefix strip, so a same-named
// agent from a different plugin stays denied. A strip-based fix passes every other test here.
test("denies another plugin's agent that shares the driver's bare name", () => {
  const r = call(browserCall({ agent_type: "otherplugin:on-device-driver", agent_id: "ghi789" }));
  const out = JSON.parse(r.stdout);
  assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
});

// F29: the malformed-stdin fallback at block-main-thread-browser.mjs:9 must deny, not throw.
test("denies when stdin is not valid JSON", () => {
  const r = spawnSync("node", [HOOK], { input: "{not json", encoding: "utf8", cwd: CYCLE });
  const out = JSON.parse(r.stdout);
  assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  assert.equal(r.status, 0);
});

// branch-fix-1-1 (1): a body of `null` parses fine, so the try/catch never fires, and reading
// `.agent_type` off `null` used to throw — an uncaught throw exits 1 with nothing on stdout,
// which is a non-blocking error to the harness (the browser call proceeds). Must deny instead.
test("denies when stdin parses to null", () => {
  const r = spawnSync("node", [HOOK], { input: "null", encoding: "utf8", cwd: CYCLE });
  assert.equal(r.status, 0, `expected exit 0, got ${r.status} (stderr: ${r.stderr})`);
  const out = JSON.parse(r.stdout);
  assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
});

// branch-fix-1-1 (1): a non-string agent_type used to throw on `.trim()`. None of these shapes
// is a spelling the allowlist can hold, so all three must deny rather than crash.
for (const [shapeName, agentType] of [
  ["a number", 5],
  ["an object", {}],
  ["an array", []],
]) {
  test(`denies a browser call when agent_type is ${shapeName}`, () => {
    const r = call(browserCall({ agent_type: agentType, agent_id: "abc123" }));
    assert.equal(r.status, 0, `expected exit 0, got ${r.status} (stderr: ${r.stderr})`);
    const out = JSON.parse(r.stdout);
    assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  });
}

// branch-fix-1-1 (3): a right-origin/wrong-spelling agent_type must be distinguishable in the
// deny reason from an ordinary main-thread denial, so the reason names the value actually seen.
test("names the received agent_type in the deny reason for a wrong-spelling origin", () => {
  const r = call(browserCall({ agent_type: "devcycle@devcycle:on-device-driver", agent_id: "abc123" }));
  const out = JSON.parse(r.stdout);
  assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /on-device-driver/);
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /devcycle@devcycle:on-device-driver/);
});

// branch-fix-2-1 (1): the deny reason's render (describeAgentType → JSON.stringify) used to sit
// outside the hook's only try/catch. No reachable trigger exists under real stdin (a value from
// JSON.parse carries no throwing getter, no BigInt, no cycle, and V8 does not stack-overflow at a
// depth a successful parse itself can reach) — so this does not send a naturally poisonous
// agent_type. Instead it substitutes a controlled failure for the render step itself: a global
// JSON.stringify is installed that throws only for a marked value, standing in for "rendering this
// value cannot succeed" without depending on a specific unreachable trigger. The guard must still
// produce a deny decision, never an uncaught throw with empty stdout (the same fail-open class
// ba99a9c closed one line earlier).
test("still denies when rendering the deny reason cannot succeed", () => {
  const poisonScript = `
    const original = JSON.stringify;
    JSON.stringify = (value, ...rest) => {
      if (value && typeof value === "object" && value.__poison) {
        throw new RangeError("Maximum call stack size exceeded");
      }
      return original(value, ...rest);
    };
    await import(${JSON.stringify(pathToFileURL(HOOK).href)});
  `;
  const r = spawnSync("node", ["--input-type=module", "-e", poisonScript], {
    input: JSON.stringify(browserCall({ agent_type: { __poison: true } })),
    encoding: "utf8",
    cwd: CYCLE,
  });
  assert.equal(r.status, 0, `expected exit 0 even when rendering throws, got ${r.status} (stderr: ${r.stderr})`);
  const out = JSON.parse(r.stdout);
  assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
});

// #421: the driver picks the browser, so the selection tools must reach the driver and nobody else.
// The guard stays the driver's alone for every tool in the namespace, these three included.
for (const tool of ["list_connected_browsers", "select_browser", "switch_browser"]) {
  const name = `mcp__claude-in-chrome__${tool}`;
  test(`denies ${tool} from the main thread and from another subagent, allows it from the driver`, () => {
    for (const extra of [{}, { agent_type: "" }, { agent_type: "implementer", agent_id: "def456" }]) {
      const out = JSON.parse(call(browserCall({ tool_name: name, ...extra })).stdout);
      assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
    }
    for (const agent_type of ["on-device-driver", "devcycle:on-device-driver"]) {
      const r = call(browserCall({ tool_name: name, agent_type, agent_id: "abc123" }));
      assert.equal(r.status, 0);
      assert.equal(r.stdout.trim(), "");
    }
  });
}

test("a browser call is denied in an active cycle and allowed with no cycle or a finished one (#735)", () => {
  const nested = join(CYCLE, "src/deep");
  mkdirSync(nested, { recursive: true });
  for (const cwd of [CYCLE, nested, cycleAt("on-device")]) assert.equal(denied(call(browserCall(), cwd)), true, cwd);
  for (const cwd of [cycleAt(null), cycleAt("done"), cycleAt("")]) {
    assert.equal(denied(call(browserCall(), cwd)), false, cwd);
    assert.equal(denied(call(browserCall({ agent_type: "general-purpose", agent_id: "x" }), cwd)), false, cwd);
  }
});

const LAUNCH = join(process.cwd(), "scripts/on-device-launch.mjs");
const launch = (sub, dir, session = "s1") =>
  spawnSync("node", [LAUNCH, sub, "--dir", dir], { encoding: "utf8", env: { ...process.env, CLAUDE_CODE_SESSION_ID: session } });

test("a standalone verify denies its own session's browser calls, a stop notwithstanding, until walk-end (#735)", () => {
  const dir = cycleAt(null);
  assert.equal(launch("walk", dir).status, 0);
  const r = call(browserCall(), dir);
  assert.equal(denied(r), true);
  assert.match(JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason, /\/devcycle:verify/);
  assert.equal(denied(call(browserCall({ session_id: "s2" }), dir)), false);
  assert.equal(denied(call(browserCall({ session_id: undefined }), dir)), false);
  assert.equal(denied(call(browserCall({ agent_type: "devcycle:on-device-driver", agent_id: "d" }), dir)), false);
  assert.equal(launch("stop", dir).status, 0);
  assert.equal(denied(call(browserCall(), dir)), true, "a restart of the app must not end the walk");
  assert.equal(launch("walk-end", dir).status, 0);
  assert.equal(denied(call(browserCall(), dir)), false);
});

test("two verify sessions in one checkout each stay guarded until their own walk-end (#735)", () => {
  const dir = cycleAt(null);
  const guarded = (session_id) => denied(call(browserCall({ session_id }), dir));
  for (const session of ["a", "b"]) assert.equal(launch("walk", dir, session).status, 0);
  assert.deepEqual([guarded("a"), guarded("b")], [true, true], "a second walk must not take over the first one's mark");
  assert.equal(launch("stop", dir, "b").status, 0);
  assert.deepEqual([guarded("a"), guarded("b")], [true, true], "another session's stop must not end this walk");
  assert.equal(launch("walk-end", dir, "b").status, 0);
  assert.deepEqual([guarded("a"), guarded("b")], [true, false]);
});

test("a verify marker left behind stops binding after four hours, and an unreadable one never binds (#735)", () => {
  const dir = cycleAt(null);
  assert.equal(launch("walk", dir).status, 0);
  const marks = join(dir, ".devcycle/verify-walk");
  assert.equal(existsSync(marks), true);
  const [name] = readdirSync(marks);
  const path = join(marks, name);
  const marker = JSON.parse(readFileSync(path, "utf8"));
  const aged = (hours) => writeFileSync(path, JSON.stringify({ ...marker, startedAt: new Date(Date.now() - hours * 3_600_000).toISOString() }));
  aged(3.9);
  assert.equal(denied(call(browserCall(), dir)), true);
  aged(4.1);
  assert.equal(denied(call(browserCall(), dir)), false);
  for (const text of ["{not json", "null", "{}", JSON.stringify({ ...marker, startedAt: "soon" })]) {
    writeFileSync(path, text);
    assert.equal(denied(call(browserCall(), dir)), false, text);
  }
});
