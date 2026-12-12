// scripts/drive-watcher.mjs: which session watches an unattended run, and that session's last usage record.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { SYNTHETIC_MODEL } from "../../scripts/depth-probe.mjs";
import { processStartTime } from "../../scripts/file-lock.mjs";
import { CACHE_LIFETIME_MS, WATCHER_FILE, cacheWindow, driverTier, liveWatcher, registerWatcher, sessionTranscript, unregisterWatcher, watcherPath } from "../../scripts/drive-watcher.mjs";
import { slowTier } from "./helpers.mjs";

const deadPid = () => Number(spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout);
function cycle() {
  const root = makeTempDir("drive-watcher-");
  mkdirSync(join(root, ".devcycle"));
  const statePath = join(root, ".devcycle", "state.md");
  writeFileSync(statePath, "# devcycle state\n");
  return statePath;
}
const read = (statePath) => JSON.parse(readFileSync(watcherPath(statePath), "utf8"));
// Entries as written, minus the start time, which a fake pid may or may not have on this machine.
const entries = (statePath) => read(statePath).watchers.map(({ startTime, ...w }) => w);
const alive = (pids) => ({ pid }) => pids.includes(pid);
const at = (iso) => Date.parse(iso);
const usage = (model, effort, tokens) => JSON.stringify({ type: "assistant", timestamp: "2026-11-25T10:00:00.000Z", ...(effort ? { effort } : {}),
  message: { role: "assistant", model, content: [], usage: { input_tokens: tokens } } });
// A Claude config dir whose one project holds this session's main transcript, the lines joined with no trailing newline.
function transcript(sessionId, lines) {
  const config = makeTempDir("drive-watcher-config-");
  mkdirSync(join(config, "projects", "-w"), { recursive: true });
  writeFileSync(join(config, "projects", "-w", `${sessionId}.jsonl`), lines.join("\n"));
  return { ...process.env, CLAUDE_CONFIG_DIR: config };
}

test("the watcher file sits beside the state file", slowTier(), () => {
  const statePath = cycle();
  assert.equal(watcherPath(statePath), join(statePath, "..", WATCHER_FILE));
});

test("a registration replaces the same session's and prunes dead pids; the latest live one is the watcher", () => {
  const statePath = cycle();
  registerWatcher({ statePath, sessionId: "s-1", pid: 101, now: at("2026-11-25T10:00:00Z"), isAlive: alive([101, 102]) });
  registerWatcher({ statePath, sessionId: "s-2", pid: 102, now: at("2026-11-25T10:01:00Z"), isAlive: alive([101, 102]) });
  assert.deepEqual(entries(statePath), [
    { sessionId: "s-1", pid: 101, startedAt: "2026-11-25T10:00:00.000Z" },
    { sessionId: "s-2", pid: 102, startedAt: "2026-11-25T10:01:00.000Z" },
  ]);
  assert.deepEqual(liveWatcher({ statePath, isAlive: alive([101, 102]) }).sessionId, "s-2");
  registerWatcher({ statePath, sessionId: "s-1", pid: 103, now: at("2026-11-25T10:02:00Z"), isAlive: alive([103]) });
  assert.deepEqual(entries(statePath), [{ sessionId: "s-1", pid: 103, startedAt: "2026-11-25T10:02:00.000Z" }], "s-1 replaced, s-2's dead pid pruned");
  assert.equal(liveWatcher({ statePath, isAlive: alive([103]) }).pid, 103);
  assert.equal(liveWatcher({ statePath, isAlive: alive([]) }), null);
});

test("unregistering removes only this pid's entry, and the file once it is empty", () => {
  const statePath = cycle();
  const isAlive = alive([201, 202]);
  registerWatcher({ statePath, sessionId: "s-1", pid: 201, isAlive });
  registerWatcher({ statePath, sessionId: "s-2", pid: 202, isAlive });
  unregisterWatcher({ statePath, pid: 202 });
  assert.deepEqual(read(statePath).watchers.map((w) => w.sessionId), ["s-1"]);
  unregisterWatcher({ statePath, pid: 201 });
  assert.equal(existsSync(watcherPath(statePath)), false);
  unregisterWatcher({ statePath, pid: 201 });
  assert.equal(liveWatcher({ statePath }), null, "no file is no watcher");
});

test("a registration records the process's start time, and is live while that process runs", () => {
  const statePath = cycle();
  registerWatcher({ statePath, sessionId: "s-1" });
  const [entry] = read(statePath).watchers;
  assert.equal(entry.pid, process.pid);
  assert.equal(entry.startTime, processStartTime(process.pid));
  assert.equal(liveWatcher({ statePath })?.sessionId, "s-1");
});

test("an entry whose pid now belongs to a different process is not live", () => {
  const statePath = cycle();
  writeFileSync(watcherPath(statePath), JSON.stringify({ v: 1, watchers: [
    { sessionId: "s-1", pid: process.pid, startTime: "Mon Jan  1 00:00:00 2001", startedAt: "2001-01-01T00:00:00.000Z" },
  ] }));
  assert.equal(liveWatcher({ statePath }), null, "the pid is live but started long after the entry was written");
});

test("an entry written without a start time is live while its pid exists, and gone once it exits", () => {
  const statePath = cycle();
  writeFileSync(watcherPath(statePath), JSON.stringify({ v: 1, watchers: [{ sessionId: "s-1", pid: process.pid, startedAt: "2026-11-25T10:00:00.000Z" }] }));
  assert.equal(liveWatcher({ statePath })?.sessionId, "s-1");
  writeFileSync(watcherPath(statePath), JSON.stringify({ v: 1, watchers: [{ sessionId: "s-2", pid: deadPid(), startedAt: "2026-11-25T10:00:00.000Z" }] }));
  assert.equal(liveWatcher({ statePath }), null, "an exited child is not live");
});

test("driverTier reads the live watcher's last usage record, past a synthetic record and a torn tail", () => {
  const statePath = cycle();
  const env = transcript("watch-1", [usage("claude-opus-5-5", "high", 100), usage("claude-opus-5-5", "xhigh", 230_100), usage("<synthetic>", null, 0), '{"type":"assist']);
  registerWatcher({ statePath, sessionId: "watch-1" });
  assert.deepEqual(driverTier({ statePath, env }), { watcher: true, model: "claude-opus-5-5", effort: "xhigh", tokens: 230_100 });
  const bare = cycle();
  registerWatcher({ statePath: bare, sessionId: "watch-2" });
  assert.deepEqual(driverTier({ statePath: bare, env: transcript("watch-2", [usage("claude-opus-5-5", null, 7)]) }),
    { watcher: true, model: "claude-opus-5-5", effort: null, tokens: 7 }, "a record with no effort field");
});

test("driverTier is null with no live watcher, no transcript for it, or no usage record in it", () => {
  const statePath = cycle();
  const env = transcript("watch-1", [usage("claude-opus-5-5", "high", 100)]);
  assert.equal(driverTier({ statePath, env }), null, "nobody registered");
  registerWatcher({ statePath, sessionId: "watch-1", pid: deadPid() });
  assert.equal(driverTier({ statePath, env }), null, "its pid is dead");
  registerWatcher({ statePath, sessionId: "watch-9" });
  assert.equal(driverTier({ statePath, env }), null, "no transcript for the live watcher");
  const noUsage = cycle();
  registerWatcher({ statePath: noUsage, sessionId: "watch-3" });
  assert.equal(driverTier({ statePath: noUsage, env: transcript("watch-3", [JSON.stringify({ type: "user", message: { content: "hi" } })]) }), null);
});

const rec = (fields) => JSON.stringify(fields);
const ONE_HOUR_WRITE = { ephemeral_1h_input_tokens: 900, ephemeral_5m_input_tokens: 0 };
const FIVE_MINUTE_WRITE = { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 900 };
const NO_WRITE = { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 };
const reply = (iso, id, written, extra = {}) => rec({ type: "assistant", ...(iso ? { timestamp: iso } : {}), ...extra,
  message: { id, role: "assistant", model: "claude-opus-5-5", content: [], usage: { input_tokens: 1, ...(written ? { cache_creation: written } : {}) } } });
const prompt = (iso) => rec({ type: "user", timestamp: iso, message: { role: "user", content: "go" } });
const windowOf = (sessionId, lines) => cacheWindow(sessionTranscript(sessionId, transcript(sessionId, lines)));

test("sessionTranscript names the session's main transcript, and null when no project holds it", slowTier(), () => {
  const env = transcript("watch-7", [prompt("2026-12-09T10:00:00.000Z")]);
  assert.equal(sessionTranscript("watch-7", env), join(env.CLAUDE_CONFIG_DIR, "projects", "-w", "watch-7.jsonl"));
  assert.equal(sessionTranscript("watch-8", env), null, "no project holds it");
  assert.equal(sessionTranscript("../escape", env), null, "not a session id");
});

test("cacheWindow anchors on the first record of the last response, past late and unstamped records, and takes the lifetime from the latest cache write", slowTier(), () => {
  const window = windowOf("watch-4", [
    prompt("2026-12-09T10:00:00.000Z"),
    reply("2026-12-09T10:00:05.000Z", "msg_1", ONE_HOUR_WRITE),
    rec({ type: "user", timestamp: "2026-12-09T10:00:06.000Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1" }] } }),
    rec({ type: "queue-operation", timestamp: "2026-12-09T10:00:07.000Z" }),
    rec({ type: "api-request-route" }),
    reply("2026-12-09T10:00:09.000Z", "msg_2", NO_WRITE),
    rec({ type: "tools-used" }),
    reply("2026-12-09T10:00:21.000Z", "msg_2", NO_WRITE),
    rec({ type: "attachment", timestamp: "2026-12-09T10:00:21.500Z" }),
    reply("2026-12-09T10:00:30.000Z", "msg_side", ONE_HOUR_WRITE, { isSidechain: true }),
    rec({ type: "system", timestamp: "2026-12-09T10:00:31.000Z" }),
  ]);
  assert.deepEqual(window, { anchorMs: Date.parse("2026-12-09T10:00:09.000Z"), lifetimeMs: CACHE_LIFETIME_MS.oneHour });
  assert.deepEqual(CACHE_LIFETIME_MS, { oneHour: 3_600_000, fiveMinutes: 300_000 });
});

test("cacheWindow takes the lifetime the latest write chose, and anchors on a response with no request before it", slowTier(), () => {
  assert.deepEqual(windowOf("watch-5", [reply("2026-12-09T10:00:05.000Z", "msg_1", FIVE_MINUTE_WRITE)]),
    { anchorMs: Date.parse("2026-12-09T10:00:05.000Z"), lifetimeMs: CACHE_LIFETIME_MS.fiveMinutes });
  assert.equal(windowOf("watch-6", [
    reply("2026-12-09T10:00:05.000Z", "msg_1", FIVE_MINUTE_WRITE), prompt("2026-12-09T10:01:00.000Z"),
    reply("2026-12-09T10:01:02.000Z", "msg_2", ONE_HOUR_WRITE),
  ])?.lifetimeMs, CACHE_LIFETIME_MS.oneHour);
  assert.equal(windowOf("watch-9", [
    reply("2026-12-09T10:00:05.000Z", "msg_1", ONE_HOUR_WRITE), prompt("2026-12-09T10:01:00.000Z"),
    reply("2026-12-09T10:01:02.000Z", "msg_2", FIVE_MINUTE_WRITE),
  ])?.lifetimeMs, CACHE_LIFETIME_MS.fiveMinutes);
});

test("cacheWindow ignores a synthetic assistant record, which sent no request and refreshed no cache", slowTier(), () => {
  const synthetic = rec({ type: "assistant", timestamp: "2026-12-09T10:50:00.000Z",
    message: { id: "msg_synthetic", role: "assistant", model: SYNTHETIC_MODEL, content: [], usage: { input_tokens: 0, output_tokens: 0 } } });
  assert.deepEqual(windowOf("watch-14", [
    prompt("2026-12-09T10:00:00.000Z"),
    reply("2026-12-09T10:00:05.000Z", "msg_1", ONE_HOUR_WRITE),
    synthetic,
  ]), { anchorMs: Date.parse("2026-12-09T10:00:05.000Z"), lifetimeMs: CACHE_LIFETIME_MS.oneHour });
  assert.equal(windowOf("watch-15", [prompt("2026-12-09T10:00:00.000Z"), synthetic]), null, "a synthetic record alone anchors nothing");
});

test("cacheWindow is null with no cache write, no stamped response, no transcript, or one it cannot read", slowTier(), () => {
  assert.equal(windowOf("watch-10", [prompt("2026-12-09T10:00:00.000Z"), reply("2026-12-09T10:00:05.000Z", "msg_1", NO_WRITE)]), null, "no write");
  assert.equal(windowOf("watch-11", [prompt("2026-12-09T10:00:00.000Z"), reply("2026-12-09T10:00:05.000Z", "msg_1")]), null, "no cache split");
  assert.equal(windowOf("watch-12", [prompt("2026-12-09T10:00:00.000Z")]), null, "no response");
  assert.equal(windowOf("watch-13", [reply(null, "msg_1", ONE_HOUR_WRITE)]), null, "no timestamp");
  assert.equal(cacheWindow(null), null);
  const dir = makeTempDir("drive-watcher-unreadable-");
  assert.equal(cacheWindow(join(dir, "missing.jsonl")), null, "missing");
  assert.equal(cacheWindow(dir), null, "a directory, which cannot be read as a file");
});
