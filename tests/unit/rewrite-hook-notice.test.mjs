// hooks/rewrite-hook-notice.mjs (#620): a session whose settings register a Bash-rewriting hook
// (RTK) starts with references/delegation.md § One Bash call per response; any other session gets nothing.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { readSection } from "../../scripts/read-section.mjs";
import { findRewriter, KNOWN_REWRITERS, rewriteHookNotice } from "../../hooks/rewrite-hook-notice.mjs";

const HOOK = fileURLToPath(new URL("../../hooks/rewrite-hook-notice.mjs", import.meta.url));
const RULE = readSection("references/delegation.md", "one-bash-call-per-response");
const rtkOn = (matcher) => ({ hooks: { PreToolUse: [{ matcher, hooks: [{ type: "command", command: "rtk hook claude" }] }] } });

// A temp checkout and config home; `user` and `project` are written as JSON, a string as is.
function world({ user, project } = {}) {
  const cwd = makeTempDir("devcycle-notice-cwd-");
  const config = makeTempDir("devcycle-notice-home-");
  for (const [path, value] of [[join(config, "settings.json"), user], [join(cwd, ".claude", "settings.json"), project]]) {
    if (value === undefined) continue;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
  }
  return { cwd, env: { ...process.env, CLAUDE_CONFIG_DIR: config } };
}
function run(w, stdin = JSON.stringify({ hook_event_name: "SessionStart", source: "startup", cwd: w.cwd })) {
  const r = spawnSync(process.execPath, [HOOK], { input: stdin, encoding: "utf8", env: w.env });
  assert.equal(r.status, 0, `hook exited ${r.status}: ${r.stderr}`);
  return r.stdout;
}

test("RTK is the one known rewriter", () => {
  assert.deepEqual(KNOWN_REWRITERS.map((r) => r.name), ["RTK"]);
});

test("an RTK hook on Bash in the user settings adds the rule as SessionStart context", () => {
  const out = JSON.parse(run(world({ user: rtkOn("Bash") }))).hookSpecificOutput;
  assert.equal(out.hookEventName, "SessionStart");
  assert.match(out.additionalContext, /^devcycle: your RTK hook rewrites Bash commands after auto mode reviews them \(`rtk hook claude`\)/);
  assert.ok(out.additionalContext.includes(RULE), "the context carries the delegation section verbatim");
});

test("a project settings file and a catch-all matcher are found too", () => {
  for (const matcher of ["*", "Bash|Write", ".*"])
    assert.notEqual(run(world({ project: rtkOn(matcher) })), "", matcher);
});

test("no rewriter, a non-Bash matcher, torn JSON or no settings at all: nothing is written", () => {
  const other = { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "node guard.mjs" }] }] } };
  for (const w of [world({ user: other }), world({ user: rtkOn("Write") }), world({ user: "{torn" }), world()])
    assert.equal(run(w), "");
});

test("malformed stdin writes nothing and still exits 0", () => {
  assert.equal(run(world({ user: rtkOn("Bash") }), "not json"), "");
});

test("findRewriter reports the rewriter's name and command", () => {
  assert.deepEqual(findRewriter([{ path: "x", settings: rtkOn("Bash") }]), { name: "RTK", command: "rtk hook claude" });
  assert.equal(findRewriter([{ path: "x", settings: rtkOn("(") }]), null);
});

test("an unreadable delegation section falls back to a pointer line", () => {
  const w = world({ user: rtkOn("Bash") });
  const notice = rewriteHookNotice({ env: w.env, cwd: w.cwd, root: makeTempDir("devcycle-notice-root-") });
  assert.match(notice, /\n\nRead references\/delegation\.md § One Bash call per response\.$/);
});
