import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import platform from "../../workflows/lib/platform.js";
import { NO_MANAGED_SETTINGS, writeInto } from "./helpers.mjs";
import { repoSlug } from "../../src/core/run-store.mjs";
import { MIN_ROWS } from "../../src/measure/reset-rule.mjs";
import {
  pendingLine, readyLine, transcriptReads, transcriptStage, transcriptStats, transcriptDepths,
  resolveDepth, depthLine, isMarkCall, markLines,
} from "../../src/measure/depth-probe.mjs";
import { windowFor, ASSUMED_WINDOW } from "../../src/core/pure/depth-bands.mjs";
import { sessionCosts } from "../../scripts/session-end.mjs";
import { resolveTranscript } from "../../src/core/claude/transcripts.mjs";

const SCRIPT = fileURLToPath(new URL("../../src/measure/depth-probe.mjs", import.meta.url));
const usage = (i, cc, cr, o) => ({ input_tokens: i, cache_creation_input_tokens: cc, cache_read_input_tokens: cr, output_tokens: o });
const assistant = (model, u, ts, content = []) => ({ type: "assistant", timestamp: ts, message: { model, usage: u, content } });

function writeJsonl(path, records) {
  writeFileSync(path, records.map((r) => JSON.stringify(r)).join("\n") + "\n");
}

test("transcriptStats: final depth, model, tool uses and duration from one subagent transcript", () => {
  const dir = makeTempDir("depth-probe");
  const file = join(dir, "agent-a1.jsonl");
  writeJsonl(file, [
    { type: "user", timestamp: "2026-10-07T07:18:05.680Z", message: { content: "go" } },
    assistant("claude-haiku-4-5-20251001", usage(8, 100, 0, 5), "2026-10-07T07:18:07.000Z",
      [{ type: "tool_use", id: "t1", name: "Bash", input: {} }]),
    assistant("claude-haiku-4-5-20251001", usage(8, 1986, 14155, 38), "2026-10-07T07:18:12.261Z",
      [{ type: "text", text: "PONG" }]),
  ]);
  assert.deepEqual(transcriptStats(file), { depth: 16149, model: "claude-haiku-4-5-20251001", toolUses: 1, durationMs: 6581 });
});

test("transcriptStats: a transcript with no usage record is null", () => {
  const dir = makeTempDir("depth-probe");
  const file = join(dir, "agent-a2.jsonl");
  writeJsonl(file, [{ type: "user", timestamp: "2026-10-07T07:18:05.680Z", message: { content: "go" } }]);
  assert.equal(transcriptStats(file), null);
});

test("transcriptStats: an attachment inherited from the parent session does not start or end the clock", () => {
  const dir = makeTempDir("depth-probe");
  const file = join(dir, "agent-a3.jsonl");
  writeJsonl(file, [
    { type: "attachment", timestamp: "2026-10-07T06:00:00.000Z", attachment: { type: "queued_command" } },
    { type: "user", timestamp: "2026-10-07T07:18:05.000Z", message: { content: "go" } },
    assistant("claude-haiku-4-5-20251001", usage(8, 100, 0, 5), "2026-10-07T07:18:12.000Z", [{ type: "text", text: "PONG" }]),
    { type: "attachment", timestamp: "2026-10-07T09:00:00.000Z", attachment: { type: "hook_success" } },
  ]);
  assert.equal(transcriptStats(file).durationMs, 7000);
});

test("windowFor: an unpriced model is measured against an assumed window and says so", () => {
  assert.deepEqual(windowFor("claude-zephyr-9"), { window: ASSUMED_WINDOW, windowAssumed: true });
});

// Sonnet 4.5 and Opus 4.1 ran a 200k window: measured against the assumed 1M, 190k would read as
// 19% (over-budget) instead of 95% of the window. An unknown window must stay unknown.
test("windowFor: an older member of a priced family has no knowable window, never the assumed one", () => {
  assert.equal(windowFor("claude-sonnet-4-5-20250929"), null);
  assert.equal(windowFor("claude-opus-4-1-20250805"), null);
  assert.equal(windowFor("claude-3-5-sonnet-20241022"), null);
});

test("windowFor: every current canonical id resolves to its priced or provisional window", () => {
  assert.deepEqual(windowFor("claude-opus-5-5"), { window: 1_000_000 });
  assert.deepEqual(windowFor("claude-fable-5-1"), { window: 1_000_000 });
  assert.deepEqual(windowFor("claude-sonnet-5-5"), { window: 1_000_000 });
  assert.deepEqual(windowFor("claude-haiku-4-5-20251001"), { window: 200_000 });
  assert.deepEqual(windowFor("claude-haiku-5-5"), { window: 1_000_000 });
  assert.deepEqual(windowFor("claude-haiku-4-5"), { window: 200_000, windowProvisionalAs: "claude-haiku-4-5-20251001" });
  assert.deepEqual(windowFor("claude-opus-6"), { window: 1_000_000, windowProvisionalAs: "claude-opus-5-6" });
});

// Hosting platforms and Claude Code wrap the id they report; the wrapped model is still the priced one.
test("windowFor: a wrapped id of a priced model resolves to that model's window", () => {
  assert.deepEqual(windowFor("claude-opus-5-5[1m]"), { window: 1_000_000 });
  assert.deepEqual(windowFor("us.anthropic.claude-opus-5-5-v1:0"), { window: 1_000_000 });
  assert.deepEqual(windowFor("claude-opus-5-5@20260901"), { window: 1_000_000 });
  assert.equal(windowFor("us.anthropic.claude-sonnet-4-5-20250929-v1:0"), null);
});

test("windowFor: an id that does not parse as a family and version falls back to the assumed window", () => {
  assert.deepEqual(windowFor("claude-opus-6-preview"), { window: ASSUMED_WINDOW, windowAssumed: true });
});

// A dated snapshot of a priced version is that version: its window is known, not unknown.
test("windowFor: a dated snapshot of a priced version takes that version's window", () => {
  assert.deepEqual(windowFor("claude-opus-4-8-20260101"), { window: 1_000_000, windowProvisionalAs: "claude-opus-4-8" });
});

test("cli: an unpriced version between two priced ones is not called older than every priced model", () => {
  const dir = makeTempDir("depth-probe");
  const file = join(dir, "t.jsonl");
  writeJsonl(file, [assistant("claude-opus-5-1", usage(10, 0, 0, 1), "2026-10-07T07:00:00Z")]);
  const r = spawnSync(process.execPath, [SCRIPT, "--transcript", file], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.equal(r.stderr, "depth-probe: no context window known for claude-opus-5-1 (not priced, and older than its " +
    "family's newest priced model; add it to src/core/pure/pricing.mjs) — 10 tokens, band unknown\n");
});

test("cli: an older model of a priced family exits 1 with its depth unbanded", () => {
  const dir = makeTempDir("depth-probe");
  const file = join(dir, "t.jsonl");
  writeJsonl(file, [assistant("claude-sonnet-4-5-20250929", usage(90000, 0, 100000, 9), "2026-10-07T07:00:00Z")]);
  const r = spawnSync(process.execPath, [SCRIPT, "--transcript", file], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /^depth-probe: no context window known for claude-sonnet-4-5-20250929 .*190000 tokens/);
});

test("resolveDepth: --agent resolves <session>/subagents/agent-<id>.jsonl under the cwd slug", () => {
  const root = makeTempDir("depth-probe-root");
  const cwd = "/work/repo";
  const sessionDir = join(root, platform.projectSlug(cwd), "sess-1", "subagents");
  mkdirSync(sessionDir, { recursive: true });
  writeJsonl(join(sessionDir, "agent-abc123.jsonl"), [assistant("claude-opus-5", usage(100, 200, 300, 5), "2026-10-07T07:00:00Z")]);
  const r = resolveDepth({ CLAUDE_CODE_SESSION_ID: "sess-1", CLAUDE_DOCTOR_PROJECTS: root }, cwd, { agentId: "abc123" });
  assert.equal(r.depth, 600);
  assert.equal(r.band, "ok");
});

// HOME is a fresh directory too, so a probe that ignored CLAUDE_CONFIG_DIR finds nothing rather
// than walking this machine's real transcripts.
test("cli: the session's transcript is found under CLAUDE_CONFIG_DIR's projects when it is set", () => {
  const config = makeTempDir("depth-probe-config");
  const slug = join(config, "projects", "-elsewhere");
  mkdirSync(slug, { recursive: true });
  writeJsonl(join(slug, "sess-cfg.jsonl"), [assistant("claude-opus-5", usage(100, 200, 300, 5), "2026-10-07T07:00:00Z")]);
  const { CLAUDE_DOCTOR_PROJECTS: _override, ...env } = process.env;
  const r = spawnSync(process.execPath, [SCRIPT, "--json"], {
    encoding: "utf8",
    env: { ...env, HOME: makeTempDir("depth-probe-home"), CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_SESSION_ID: "sess-cfg",
      DEVCYCLE_RUNS_DIR: makeTempDir("depth-probe-runs-") },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).depth, 600);
});

// The drive row's effort= is this field (references/drive.md § The drive row). The checkout and the
// config home are temp, the managed directory is empty and CLAUDE_EFFORT is dropped unless a case sets
// it, so no real setting is read.
test("cli: --json adds the effort resolved for the probed model", () => {
  const cwd = makeTempDir("depth-probe-cwd");
  mkdirSync(join(cwd, ".claude"));
  const file = join(cwd, "t.jsonl");
  writeJsonl(file, [assistant("claude-opus-5", usage(100, 200, 300, 5), "2026-10-07T07:00:00Z")]);
  const { CLAUDE_EFFORT: _effort, ...env } = process.env;
  const probe = (settings, extra = {}) => {
    writeFileSync(join(cwd, ".claude", "settings.json"), JSON.stringify(settings));
    const r = spawnSync(process.execPath, [SCRIPT, "--transcript", file, "--json"], {
      cwd, encoding: "utf8",
      env: { ...env, HOME: makeTempDir("depth-probe-home"), CLAUDE_CONFIG_DIR: makeTempDir("depth-probe-config"),
        DEVCYCLE_RUNS_DIR: makeTempDir("depth-probe-runs-"), ...NO_MANAGED_SETTINGS, ...extra },
    });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const perModel = probe({ modelSettings: { "claude-opus-5": { effortLevel: "xhigh" } }, effortLevel: "low" });
  assert.equal(perModel.depth, 600);
  assert.equal(perModel.effort, "xhigh");
  assert.equal(perModel.effortProblem, null);
  assert.equal(probe({ effortLevel: "low" }, { CLAUDE_EFFORT: "medium" }).effort, "medium");
  assert.equal(probe({}).effort, "default");
  const managed = makeTempDir("depth-probe-managed-");
  writeInto(managed, "managed-settings.json", JSON.stringify({ effortLevel: "medium" }));
  assert.equal(probe({ effortLevel: "low" }, { DEVCYCLE_MANAGED_SETTINGS_DIR: managed }).effort, "medium");
  const unresolvable = probe({ effortLevel: "turbo" });
  assert.equal(unresolvable.effort, null, "an unresolvable effort is printed as null, not refused");
  assert.match(unresolvable.effortProblem, /^effortLevel in \S+[\\/]\.claude[\\/]settings\.json is "turbo", not one of low, medium, high, xhigh$/);
});

test("depthLine: an assumed window is labelled with the file that would fix it", () => {
  const line = depthLine({ depth: 600, model: "claude-zephyr-9", window: ASSUMED_WINDOW, windowAssumed: true, fraction: 0.0006, band: "ok" });
  assert.equal(line, "depth: 600 tokens (0.1% of 1000000, model claude-zephyr-9, window assumed — model not in src/core/pure/pricing.mjs) — band: ok (estimated)");
});

test("cli: --transcript prints one depth line and exits 0", () => {
  const dir = makeTempDir("depth-probe");
  const file = join(dir, "t.jsonl");
  writeJsonl(file, [assistant("claude-opus-5", usage(52340, 0, 100000, 9), "2026-10-07T07:00:00Z")]);
  const r = spawnSync(process.execPath, [SCRIPT, "--transcript", file],
    { encoding: "utf8", cwd: dir, env: { ...process.env, DEVCYCLE_RUNS_DIR: makeTempDir("depth-probe-runs-") } });
  assert.equal(r.status, 0, r.stderr);
  // claude-opus-5 reads cache at $0.5/M: 56,933 tokens past the fallback restart depth = $0.03; the `other`
  // fallback $0.72 on Opus 5.5 ($0.2/M) scales to $1.80.
  assert.equal(r.stdout.trim(),
    "depth: 152340 tokens (15.2% of 1000000, model claude-opus-5) — reset: continue (cost rule: carrying has cost $0.03, a reset costs $1.80, default estimate)");
});

test("depthLine: prints the verdict of the rule that decided, and a band only under the fallback rule", () => {
  const base = { depth: 164510, model: "claude-opus-5-5", window: 1000000, fraction: 0.16451, band: "over-budget" };
  const answer = (over) => ({ carried: 0.21, resetCost: 1.49, resetCostSource: "measured", depth: 164510, window: 1000000, ceilingDepth: 350000, ...over });
  const prefix = "depth: 164510 tokens (16.5% of 1000000, model claude-opus-5-5)";
  const cost = depthLine({ ...base, reset: answer({ action: "continue", rule: "cost", reason: "carried cost under the reset cost" }) });
  assert.equal(cost, `${prefix} — reset: continue (cost rule: carrying has cost $0.21, a reset costs $1.49, measured)`);
  assert.doesNotMatch(cost, /band/, "a priced verdict prints no band beside it");
  assert.equal(depthLine({ ...base, reset: answer({ action: "reset", rule: "cost", reason: "carried cost reached the reset cost", carried: 1.6, resetCostSource: "fallback" }) }),
    `${prefix} — reset: reset (cost rule: carrying has cost $1.60, a reset costs $1.49, default estimate)`);
  assert.equal(depthLine({ ...base, reset: answer({ action: "continue", rule: "cost", reason: "x", resetCostSource: null }) }),
    `${prefix} — reset: continue (cost rule: carrying has cost $0.21, a reset costs $1.49, source unknown)`);
  assert.equal(depthLine({ ...base, reset: answer({ action: "reset", rule: "ceiling", reason: "depth at or past the 35% ceiling" }) }),
    `${prefix} — reset: reset (ceiling rule: depth at or past the 35% ceiling)`);
  assert.equal(depthLine({ ...base, reset: answer({ action: "reset-at-boundary", rule: "fallback", reason: "reset cost unknown; over-budget band", carried: null, resetCost: null, resetCostSource: null }) }),
    `${prefix} — reset: reset-at-boundary (fallback rule: reset cost unknown; over-budget band, estimated)`);
});

test("transcriptDepths: one depth per request, split records collapsed, synthetic records skipped", () => {
  const dir = makeTempDir("depth-probe");
  const file = join(dir, "t.jsonl");
  const turn = (requestId, u) => ({ ...assistant("claude-opus-5-5", u, "2026-12-03T10:00:00Z"), requestId });
  writeJsonl(file, [
    turn("r1", usage(10, 0, 90_000, 5)),
    turn("r2", usage(10, 0, 95_000, 1)),
    turn("r2", usage(10, 0, 95_000, 40)),
    assistant("<synthetic>", usage(0, 0, 0, 0), "2026-12-03T10:00:01Z"),
    turn("r3", usage(10, 2_000, 100_000, 7)),
  ]);
  assert.deepEqual(transcriptDepths(file), { depths: [90_010, 95_010, 102_010], compacted: false, model: "claude-opus-5-5" });
});

test("transcriptDepths: an auto compaction boundary marks the session compacted; a manual one, or a quoted marker, does not", () => {
  const dir = makeTempDir("depth-probe");
  const rec = (trigger) => ({ type: "system", subtype: "compact_boundary", compactMetadata: { trigger, preTokens: 360_000 } });
  const quoted = { type: "user", message: { content: 'the "compact_boundary" record with "trigger":"auto"' } };
  const turn = assistant("claude-opus-5-5", usage(10, 0, 90_000, 5), "2026-12-03T10:00:00Z");
  for (const [name, records, want] of [["auto", [turn, rec("auto")], true], ["manual", [turn, rec("manual")], false], ["quoted", [turn, quoted], false]]) {
    const file = join(dir, `${name}.jsonl`);
    writeJsonl(file, records);
    assert.equal(transcriptDepths(file).compacted, want, name);
  }
});

test("transcriptDepths: a compaction of either trigger restarts the depths; the flag and the model outlive it", () => {
  const dir = makeTempDir("depth-probe");
  const turn = (depth) => assistant("claude-opus-5-5", usage(0, 0, depth, 9), "2026-12-03T10:00:00Z");
  for (const [trigger, auto] of [["manual", false], ["auto", true]]) {
    const boundary = { type: "system", subtype: "compact_boundary", compactMetadata: { trigger } };
    const file = join(dir, `restart-${trigger}.jsonl`);
    writeJsonl(file, [turn(300_000), boundary, turn(100_000)]);
    assert.deepEqual(transcriptDepths(file), { depths: [100_000], compacted: auto, model: "claude-opus-5-5" }, trigger);
    writeJsonl(file, [turn(300_000), boundary]);
    assert.deepEqual(transcriptDepths(file), { depths: [], compacted: auto, model: "claude-opus-5-5" }, trigger);
  }
});

// --transcript against an empty run-record pool, so every figure is the fallback.
function probeRecords(records, args = []) {
  const dir = makeTempDir("depth-probe");
  const file = join(dir, "t.jsonl");
  writeJsonl(file, records);
  return spawnSync(process.execPath, [SCRIPT, "--transcript", file, "--json", "--stage", "execution", ...args],
    { encoding: "utf8", cwd: dir, env: { ...process.env, DEVCYCLE_RUNS_DIR: makeTempDir("depth-probe-runs-") } });
}
const BOUNDARY = { type: "system", subtype: "compact_boundary", compactMetadata: { trigger: "manual" } };
const at = (depth) => assistant("claude-opus-5-5", usage(0, 0, depth, 9), "2026-12-03T10:00:00Z");

test("cli: cost carried before a compaction does not reset the shallow session after it", () => {
  const r = probeRecords([...Array.from({ length: 20 }, () => at(300_000)), BOUNDARY, at(100_000)]);
  assert.equal(r.status, 0, r.stderr);
  const { reset } = JSON.parse(r.stdout);
  assert.deepEqual([reset.action, reset.rule], ["continue", "cost"]);
  assert.ok(Math.abs(reset.carried - (100_000 - 95_407) * 0.2 / 1e6) < 1e-12, `${reset.carried}`);
});

test("cli: a subagent's restart depth stays its own first request across a compaction", () => {
  const r = probeRecords([at(50_000), BOUNDARY, at(200_000)], ["--agent", "a1"]);
  assert.equal(r.status, 0, r.stderr);
  const { reset } = JSON.parse(r.stdout);
  assert.ok(Math.abs(reset.carried - 150_000 * 0.2 / 1e6) < 1e-12, `${reset.carried}`);
});

test("cli: no request since the last compaction is unmeasured, never the depth before it", () => {
  const r = probeRecords([at(300_000), BOUNDARY]);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /^depth-probe: no usage record since the last compaction/);
});

test("cli: --json carries the reset answer and the compaction flag, never the per-request depths", () => {
  const dir = makeTempDir("depth-probe");
  const file = join(dir, "t.jsonl");
  writeJsonl(file, [assistant("claude-opus-5-5", usage(0, 0, 360_000, 9), "2026-12-03T10:00:00Z")]);
  const r = spawnSync(process.execPath, [SCRIPT, "--transcript", file, "--json", "--stage", "execution"],
    { encoding: "utf8", cwd: dir, env: { ...process.env, DEVCYCLE_RUNS_DIR: makeTempDir("depth-probe-runs-") } });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.depths, undefined);
  assert.equal(out.compacted, false);
  assert.deepEqual([out.reset.action, out.reset.rule, out.reset.resetCostSource], ["reset", "ceiling", "fallback"]);
});

test("cli: a failure exits 1 with one depth-probe line on stderr", () => {
  const r = spawnSync(process.execPath, [SCRIPT], { encoding: "utf8", env: { ...process.env, CLAUDE_CODE_SESSION_ID: "" } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^depth-probe: CLAUDE_CODE_SESSION_ID is not set/);
});

test("cli: a --transcript that does not exist says so, not that it holds no usage record", () => {
  const missing = join(makeTempDir("depth-probe"), "nonexistent.jsonl");
  const r = spawnSync(process.execPath, [SCRIPT, "--transcript", missing], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.equal(r.stderr, `depth-probe: transcript not found: ${missing}\n`);
});

// One tool call and its result, as a subagent transcript records them.
const toolCall = (id, name, input, content, cwd = "/w/repo") => [
  { type: "assistant", cwd, timestamp: "2026-11-19T10:00:00.000Z", message: { model: "claude-sonnet-5-5", content: [{ type: "tool_use", id, name, input }] } },
  { type: "user", cwd, timestamp: "2026-11-19T10:00:01.000Z", message: { content: [{ type: "tool_result", tool_use_id: id, content }] } },
];

test("transcriptReads: Read results and Bash source prints become per-path token estimates", () => {
  const dir = makeTempDir("depth-probe");
  const file = join(dir, "agent-a4.jsonl");
  writeJsonl(file, [
    ...toolCall("r1", "Read", { file_path: "/w/repo/scripts/a.mjs" }, "x".repeat(401)),
    ...toolCall("b1", "Bash", { command: "cat scripts/b.mjs | head -5" }, "y".repeat(8)),
    ...toolCall("b2", "Bash", { command: "sed -n '1,20p' scripts/c.mjs" }, "abcd"),
    ...toolCall("b3", "Bash", { command: "git log --oneline | head -5" }, "z".repeat(40)),
    ...toolCall("b4", "Bash", { command: "cd /w/repo && head -n 20 notes.txt 2>/dev/null" }, "n".repeat(10)),
    ...toolCall("b5", "Bash", { command: "sed 's/a/b/' scripts/d.mjs" }, "d".repeat(40)),
    ...toolCall("b6", "Bash", { command: "cat /elsewhere/x.md scripts/a.mjs" }, "w".repeat(16)),
    ...toolCall("r2", "Read", { file_path: "/w/repo/scripts/e.mjs" }, [{ type: "text", text: "abcd" }, { type: "text", text: "efgh" }]),
    ...toolCall("g1", "Grep", { pattern: "x" }, "g".repeat(400)),
  ]);
  assert.deepEqual(transcriptReads(file), {
    sourcePrints: 4,
    reads: { "scripts/a.mjs": 103, "scripts/b.mjs": 2, "scripts/c.mjs": 1, "notes.txt": 3, [resolve("/elsewhere/x.md")]: 2, "scripts/e.mjs": 2 },
  });
});

test("transcriptReads: a transcript with no tool calls read nothing", () => {
  const dir = makeTempDir("depth-probe");
  const file = join(dir, "agent-a5.jsonl");
  writeJsonl(file, [{ type: "user", timestamp: "2026-11-19T10:00:00.000Z", message: { content: "go" } }]);
  assert.deepEqual(transcriptReads(file), { sourcePrints: 0, reads: {} });
});

// One Bash call per entry, each answered with `result`; returns what transcriptReads made of them.
function readsOf(commands, result = "abcd") {
  const file = join(makeTempDir("depth-probe"), "agent-reads.jsonl");
  writeJsonl(file, commands.flatMap((command, i) => toolCall(`c${i}`, "Bash", { command }, result)));
  return transcriptReads(file);
}

test("transcriptReads: a heredoc write is not a print and its body words are not read paths", () => {
  const r = readsOf(["cat > notes.md <<'EOF'\nthe pack lists constructor and toString\nEOF"]);
  assert.deepEqual(r, { sourcePrints: 0, reads: {} });
});

test("transcriptReads: a heredoc body is dropped, the command around it still counts", () => {
  const r = readsOf(["cat <<-EOF > out.md\nbody words\n\tEOF\ncat scripts/a.mjs"]);
  assert.deepEqual(r, { sourcePrints: 1, reads: { "scripts/a.mjs": 1 } });
});

test("transcriptReads: an output redirect with no read operand is not a print", () => {
  assert.deepEqual(readsOf(["cat >> log.txt", "head -n 3 > out.txt"]), { sourcePrints: 0, reads: {} });
});

test("transcriptReads: a quoted path keeps its spaces", () => {
  assert.deepEqual(readsOf(['cat "my file.md"']), { sourcePrints: 1, reads: { "my file.md": 1 } });
});

test("transcriptReads: a quoted sed script holding a semicolon stays one argument", () => {
  assert.deepEqual(readsOf(["sed -n '1,20p;40,50p' f.md"]), { sourcePrints: 1, reads: { "f.md": 1 } });
});

test("transcriptReads: sed with -n inside a short-flag cluster is a print", () => {
  assert.deepEqual(readsOf(["sed -ne 5p f.md", "sed -En 5p g.md"]), { sourcePrints: 2, reads: { "f.md": 1, "g.md": 1 } });
});

test("transcriptReads: a path named like an Object.prototype member stays an integer count", () => {
  const r = readsOf(["cat constructor", "cat toString"], "x".repeat(80));
  assert.equal(r.reads.constructor, 20);
  assert.equal(r.reads.toString, 20);
});

test("transcriptReads: a print under .devcycle/ is read but is not a source print", () => {
  assert.deepEqual(readsOf(["cat .devcycle/plan-work/r/pack.md"]), { sourcePrints: 0, reads: { ".devcycle/plan-work/r/pack.md": 1 } });
  assert.equal(readsOf(["cat .devcycle/plan-work/r/pack.md scripts/a.mjs"]).sourcePrints, 1);
});

test("transcriptReads: the recognised print forms still count", () => {
  assert.deepEqual(readsOf(["sed -n 5p f", "head -n 20 a", "head -20 b", "tail -n 5 c", "cat a.mjs"]), {
    sourcePrints: 5, reads: { f: 1, a: 1, b: 1, c: 1, "a.mjs": 1 },
  });
});

test("an apostrophe inside a shell comment does not drop the command's prints", () => {
  assert.deepEqual(readsOf(["cat scripts/a.mjs # don't worry"]), { sourcePrints: 1, reads: { "scripts/a.mjs": 1 } });
  assert.deepEqual(readsOf(["# it's a note\ncat scripts/b.mjs"]), { sourcePrints: 1, reads: { "scripts/b.mjs": 1 } });
});

test("an in-place sed edit is not a source print", () => {
  assert.deepEqual(readsOf(["sed -ni 's/a/b/p' f.md", "sed -i -n 5p g.md", "sed --in-place -n 5p h.md", "sed --in-place=.bak -n 5p k.md"]), { sourcePrints: 0, reads: {} });
  assert.deepEqual(readsOf(["sed -n 5p f.md"]), { sourcePrints: 1, reads: { "f.md": 1 } });
});

test("cli: --transcript prices the reset with this repo's measured figures once there are enough rows", () => {
  const dir = makeTempDir("depth-probe");
  const runs = makeTempDir("depth-probe-runs-");
  const slugDir = join(runs, repoSlug(dir));
  mkdirSync(slugDir, { recursive: true });
  const rows = [];
  for (let i = 0; i < MIN_ROWS; i++) {
    rows.push({ kind: "reset-cost", stage: "execution", startUpUSD: 0.5, restartDepth: 50_000, model: "claude-opus-5-5" });
    rows.push({ kind: "session-end", sessionHash: `s${i}`, stage: "execution", closeOutUSD: 0.1, model: "claude-opus-5-5" });
  }
  writeFileSync(join(slugDir, "r.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  const file = join(dir, "t.jsonl");
  writeJsonl(file, [assistant("claude-opus-5-5", usage(0, 0, 100_000, 9), "2026-12-03T10:00:00Z")]);
  const r = spawnSync(process.execPath, [SCRIPT, "--transcript", file, "--json", "--stage", "execution"],
    { encoding: "utf8", cwd: dir, env: { ...process.env, DEVCYCLE_RUNS_DIR: runs } });
  assert.equal(r.status, 0, r.stderr);
  const { reset } = JSON.parse(r.stdout);
  assert.equal(reset.resetCostSource, "measured");
  assert.ok(Math.abs(reset.resetCost - 0.6) < 1e-9);
  assert.ok(Math.abs(reset.carried - 50_000 * 0.2 / 1e6) < 1e-12);
});

test("resolveTranscript finds a session under Claude's project-directory name for a cwd with . and _ in it", () => {
  const root = makeTempDir("devcycle-test-projects-");
  const cwd = join(makeTempDir("devcycle-test-cwd-"), "my_repo.v2");
  const right = join(root, platform.projectSlug(cwd), "sess-9.jsonl");
  writeInto(dirname(right), "sess-9.jsonl", "{}\n");
  // Before the fix the probe looked under cwd with only "/" replaced; plant a decoy there off Windows,
  // where that name is a valid directory, so a regression returns the decoy instead of scanning.
  if (process.platform !== "win32") writeInto(join(root, cwd.replaceAll("/", "-")), "sess-9.jsonl", "{}\n");
  assert.equal(resolveTranscript({ CLAUDE_CODE_SESSION_ID: "sess-9", CLAUDE_DOCTOR_PROJECTS: root }, cwd), right);
});

// A session as its transcript holds it: `t(n)` is n requests, `mark(...)` one request running a command and the line it printed.
let ids = 0;
const t = (n, depth = 100_000) => Array.from({ length: n }, () => ({ ...at(depth), requestId: `r${++ids}` }));
function mark(command, content, depth = 100_000) {
  const id = `c${++ids}`;
  return [{ ...assistant("claude-opus-5-5", usage(0, 0, depth, 9), "2026-12-03T10:00:00Z", [{ type: "tool_use", id, name: "Bash", input: { command } }]), requestId: `r${++ids}` },
    { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] } }];
}
const STAMP = "2026-12-03T10:00:00Z";
const pending = (stage, depth) => mark("node scripts/handoff-mark.mjs --state .devcycle/state.md --pending", pendingLine(STAMP, stage), depth);
const ready = (action = "continue", depth) => mark(`node scripts/handoff-mark.mjs --state .devcycle/state.md --ready --action ${action}`, `${readyLine(STAMP)}\nlead: x`, depth);
const written = (...parts) => {
  const file = join(makeTempDir("depth-probe-stage-"), "t.jsonl");
  writeJsonl(file, parts.flat());
  return file;
};
const stageOf = (...parts) => transcriptStage(written(...parts));

test("transcriptStage: a stage runs from its pending mark's result to the first ready mark, counted in main-thread requests", () => {
  const split = { ...at(100_000), requestId: "split" };
  assert.deepEqual(stageOf(t(3), pending("planning"), t(4), [split, split], { ...at(100_000), requestId: "side", isSidechain: true }),
    { marked: "planning", open: "planning", turns: 5 });
  assert.deepEqual(stageOf(t(3), pending("planning"), t(4), ready(), t(6)), { marked: "planning", open: null, turns: null });
  assert.deepEqual(stageOf(t(3)), { marked: null, open: null, turns: null });
});

test("transcriptStage: a second pending mark adds to its stage, and another stage's mark starts afresh", () => {
  // The wave's own ready mark request is part of it; the pending mark after it belongs to no stage.
  assert.equal(stageOf(pending("execution"), t(4), ready(), t(9), pending("execution"), t(5)).turns, 4 + 1 + 5);
  assert.deepEqual(stageOf(pending("scoping"), t(4), pending("brainstorm"), t(2)), { marked: "brainstorm", open: "brainstorm", turns: 2 });
});

test("transcriptStage: a pending mark inside its open stage does not start a second span", () => {
  // Uncounting the driver start has to drop everything since the first mark, not only since the repeat.
  assert.equal(stageOf(pending("execution"), t(4), pending("execution"), t(5), ready("started"), t(3), pending("execution"), t(2)).turns, 2);
});

test("transcriptStage: a compaction inside a stage does not restart its turn count", () => {
  const compaction = { type: "system", subtype: "compact_boundary", compactMetadata: { trigger: "auto" } };
  assert.equal(stageOf(pending("planning"), t(4), compaction, t(3)).turns, 7);
});

test("transcriptStage: a driver start or a stop closes the stage uncounted", () => {
  for (const close of [ready("started"), ready("stopped"), mark('node "x/scripts/stop-cycle.mjs" finalize --state "s.md"', "{}")]) {
    assert.deepEqual(stageOf(pending("execution"), t(4), close, t(9)), { marked: "execution", open: null, turns: null });
    assert.equal(stageOf(pending("execution"), t(4), close, t(9), pending("execution"), t(5)).turns, 5);
  }
});

test("transcriptStage: a quoted mark is not one", () => {
  assert.deepEqual(stageOf(t(1), mark("cat notes.txt", pendingLine(STAMP, "planning")), t(2)), { marked: null, open: null, turns: null });
  assert.equal(stageOf(pending("planning"), t(2), mark("cat notes.txt", readyLine(STAMP)), t(2)).turns, 5);
});

// resume-check.mjs prints the state row as `handoff: pending <stamp>`, with no stage, and one call can run both scripts.
const MARK_CALL = "node scripts/handoff-mark.mjs --state .devcycle/state.md --pending";
const RESUME_CALL = "node scripts/resume-check.mjs --state .devcycle/state.md";

test("transcriptStage: a stage-less pending line after the mark's own leaves the stage marked and counting", () => {
  const both = mark(`${MARK_CALL}; ${RESUME_CALL}`, `${pendingLine(STAMP, "planning")}\nresume-check: ok\n${pendingLine(STAMP)}`);
  assert.deepEqual(stageOf(both, t(4)), { marked: "planning", open: "planning", turns: 4 });
});

test("sessionCosts: a stage-less pending line ahead of the mark's own does not name the resumed stage", () => {
  const both = mark(`${RESUME_CALL}; ${MARK_CALL}`, `${pendingLine(STAMP)}\n${pendingLine(STAMP, "planning")}`);
  assert.equal(sessionCosts(written(both)).resumedStage, "planning");
});

test("sessionCosts: a ready line ahead of the pending mark does not stand in for it", () => {
  const both = mark(`${RESUME_CALL}; ${MARK_CALL}`, `${readyLine(STAMP)}\n${pendingLine(STAMP, "planning")}`);
  assert.equal(sessionCosts(written(both)).resumedStage, "planning");
});

// 20 requests at 210k carry $0.46 against execution's $0.61 fallback reset; its 17 turns would add $0.39.
const DEEP = 210_000;
const probed = (records, args) => JSON.parse(spawnProbe(records, args).stdout).reset;
function spawnProbe(records, args) {
  const dir = makeTempDir("depth-probe");
  const file = join(dir, "t.jsonl");
  writeJsonl(file, records.flat());
  return spawnSync(process.execPath, [SCRIPT, "--transcript", file, ...args],
    { encoding: "utf8", cwd: dir, env: { ...process.env, DEVCYCLE_RUNS_DIR: makeTempDir("depth-probe-runs-") } });
}
const PLANNED = [pending("planning", DEEP), t(19, DEEP)];

test("cli: --stage at a stage change looks ahead, and the printed line names the added part", () => {
  const reset = probed(PLANNED, ["--json", "--stage", "execution"]);
  assert.deepEqual([reset.action, reset.rule, reset.nextTurns, reset.nextTurnsSource], ["reset", "cost", 17, "fallback"]);
  assert.match(spawnProbe(PLANNED, ["--stage", "execution"]).stdout,
    /reset: reset \(cost rule: carrying has cost \$0\.46, the next stage would add \$0\.39, a reset costs \$0\.61, default estimate\)/);
});

test("cli: wave to wave, no mark, a quoted mark, no --stage, done and a subagent do not look ahead", () => {
  const cases = {
    "wave to wave": [[pending("execution", DEEP), t(19, DEEP)], ["--stage", "execution"]],
    "no mark": [t(20, DEEP), ["--stage", "execution"]],
    "quoted mark": [[mark("cat notes.txt", pendingLine(STAMP, "planning"), DEEP), t(19, DEEP)], ["--stage", "execution"]],
    "no --stage": [PLANNED, []],
    done: [PLANNED, ["--stage", "done"]],
    subagent: [PLANNED, ["--stage", "execution", "--agent", "a1"]],
  };
  for (const [name, [records, args]] of Object.entries(cases)) assert.equal("expected" in probed(records, ["--json", ...args]), false, name);
});

test("depthLine: the turns' source is named only where it differs from the reset cost's", () => {
  const line = (nextTurnsSource) => depthLine({ depth: 320_000, model: "claude-opus-5-5", window: 1_000_000, fraction: 0.32, band: "hard-stop",
    reset: { action: "reset", rule: "cost", carried: 1.52, expected: 0.76, nextTurnsSource, resetCost: 2.11, resetCostSource: "measured" } });
  assert.match(line("measured"), /\(cost rule: carrying has cost \$1\.52, the next stage would add \$0\.76, a reset costs \$2\.11, measured\)$/);
  assert.match(line("fallback"), /the next stage would add \$0\.76 \(default estimate\), a reset costs \$2\.11, measured\)$/);
});

test("isMarkCall: the fast path's close is a mark too, its review call is not", () => {
  const call = (command) => ({ type: "tool_use", name: "Bash", input: { command } });
  assert.equal(isMarkCall(call('node "/p/scripts/fast-path.mjs" close --status resolved --rounds 1')), true);
  assert.equal(isMarkCall(call("node /p/scripts/fast-path.mjs review --class red-green")), false);
  assert.equal(isMarkCall(call("node /p/scripts/handoff-mark.mjs --pending")), true);
  assert.equal(isMarkCall(call("node /p/scripts/stage-boundary.mjs --completed scoping --next brainstorm")), true);
});

test("markLines: a mark that opens a second text block is found, whether or not the first ends its line", () => {
  const blocks = (first) => [{ type: "text", text: first }, { type: "text", text: pendingLine("2026-12-30T10:00:00Z", "planning") }];
  assert.deepEqual(markLines(blocks("stage row written")), [{ state: "pending", stage: "planning" }]);
  assert.deepEqual(markLines(blocks("stage row written\n")), [{ state: "pending", stage: "planning" }]);
});
