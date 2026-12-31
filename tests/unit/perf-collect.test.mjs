import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { Server } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { cleanSpans, overheadOf, startCollector, tracingEnv } from "../../scripts/perf-collect.mjs";
import { HANG_MS } from "./helpers.mjs";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "cycle-bench.mjs");
const attr = (key, value) => ({ key, value: typeof value === "number" ? { intValue: String(value) } : { stringValue: value } });
const OTLP = {
  resourceSpans: [{
    resource: { attributes: [attr("user.email", "someone@example.com"), attr("service.version", "2.1.358")] },
    scopeSpans: [{ spans: [{
      name: "claude_code.llm_request", traceId: "t", spanId: "b", parentSpanId: "a",
      startTimeUnixNano: "1798272000000000000", endTimeUnixNano: "1798272004500000000",
      attributes: [attr("ttft_ms", 900), attr("agent_id", "ag1"), attr("user.id", "u-1"), attr("prompt", "secret words")],
    }] }],
  }],
};

test("a collector whose output path is a directory does not start", async () => {
  await assert.rejects(startCollector({ out: makeTempDir("perf-collect-dir-"), port: 0 }));
});

test("cleanSpans keeps timing and join keys and drops identity and content", () => {
  assert.deepEqual(cleanSpans(OTLP), [{
    name: "claude_code.llm_request", traceId: "t", spanId: "b", parentSpanId: "a",
    start: 1798272000000, end: 1798272004500, attrs: { ttft_ms: 900, agent_id: "ag1" },
  }]);
});

const post = (port, body) =>
  fetch(`http://127.0.0.1:${port}/v1/traces`, { method: "POST", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(HANG_MS) });

test("the collector answers on loopback only and writes cleaned spans", async (t) => {
  const out = join(makeTempDir("perf-collect-"), "spans.jsonl");
  const listen = t.mock.method(Server.prototype, "listen");
  const collector = await startCollector({ out, port: 0 });
  try {
    assert.equal(listen.mock.calls[0].this.address().address, "127.0.0.1");
    assert.equal((await post(collector.port, JSON.stringify(OTLP))).status, 200);
    assert.equal((await post(collector.port, "not json")).status, 400);
  } finally {
    await collector.close();
  }
  const text = readFileSync(out, "utf8");
  assert.equal(text.trim().split("\n").length, 1);
  assert.equal(/example\.com|u-1|secret/.test(text), false);
});

test("a write that fails is recorded, and the collector keeps serving", async () => {
  const out = join(makeTempDir("perf-collect-"), "spans.jsonl");
  const collector = await startCollector({ out, port: 0 });
  try {
    // A directory in the file's place makes every append fail.
    rmSync(out);
    mkdirSync(out);
    assert.equal((await post(collector.port, JSON.stringify(OTLP))).status, 500);
    assert.notEqual(readFileSync(`${out}.lost`, "utf8").trim(), "");
    rmSync(out, { recursive: true });
    assert.equal((await post(collector.port, JSON.stringify(OTLP))).status, 200);
  } finally {
    await collector.close();
  }
});

test("the tracing environment asks for hook spans on loopback and switches all content logging off", () => {
  const env = tracingEnv(4318);
  assert.equal(env.CLAUDE_CODE_ENABLE_TELEMETRY, "1");
  assert.equal(env.CLAUDE_CODE_ENHANCED_TELEMETRY_BETA, "1");
  assert.equal(env.OTEL_TRACES_EXPORTER, "otlp");
  assert.equal(env.OTEL_EXPORTER_OTLP_PROTOCOL, "http/json");
  assert.equal(env.OTEL_EXPORTER_OTLP_ENDPOINT, "http://127.0.0.1:4318");
  assert.equal(env.BETA_TRACING_ENDPOINT, "http://127.0.0.1:4318");
  assert.equal(env.ENABLE_BETA_TRACING_DETAILED, "1");
  assert.deepEqual(Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith("OTEL_LOG_"))), {
    OTEL_LOG_USER_PROMPTS: "0", OTEL_LOG_ASSISTANT_RESPONSES: "0", OTEL_LOG_TOOL_DETAILS: "0",
    OTEL_LOG_TOOL_CONTENT: "0", OTEL_LOG_RAW_API_BODIES: "0",
  });
});

test("overhead is the median extra time outside the API per tool call", () => {
  const leg = (durationMs, durationApiMs) => ({ durationMs, durationApiMs });
  const pairs = [100, 300, 200].map((extra) => ({ calls: 10, off: leg(9000, 5000), on: leg(9500 + extra, 5500) }));
  assert.deepEqual(overheadOf(pairs), { perCallMs: 20, perRequestMs: null, pairs: 3 });
  assert.deepEqual(overheadOf(pairs.map((p) => ({ ...p, requests: 8 }))), { perCallMs: 20, perRequestMs: 25, pairs: 3 });
  assert.equal(overheadOf([{ calls: 10, off: leg(null, null), on: leg(1, 1) }]).perCallMs, null);
});

test("cli overhead spends nothing without the go-ahead", () => {
  const dir = makeTempDir("perf-collect-cli-");
  spawnSync("git", ["init", "--quiet", dir]);
  const r = spawnSync(process.execPath, [CLI, "overhead", "--pairs", "5", "--pass", "o1", "--budget", "5"], { cwd: dir, encoding: "utf8", env: { ...process.env, DEVCYCLE_DRIVE_TOKEN: "", PLAN_BENCH_STUB_ONLY: "1" } });
  assert.equal(r.status, 3);
  assert.match(r.stdout, /go-ahead: [0-9a-f]{12}/);
});

test("a recorded overhead pass is read again for the time per request and per tool call", () => {
  const dir = makeTempDir("perf-collect-pass-");
  const leg = (durationMs, durationApiMs) => ({ calls: 10, durationMs, durationApiMs });
  writeFileSync(join(dir, "overhead.json"), JSON.stringify({ measured: [{ calls: 10, off: leg(9000, 5000), on: leg(9700, 5500) }] }));
  const reply = (id) => JSON.stringify({ type: "assistant", message: { id, content: [] } });
  for (const mode of ["off", "on"]) writeFileSync(join(dir, `pair-1-${mode}.jsonl`), ["m1", "m1", "m2", "m3", "m4"].map(reply).join("\n") + "\n");
  const baseline = join(dirname(CLI), "perf-baseline.mjs");
  const out = spawnSync(process.execPath, [baseline, "overhead", "--pass", dir], { encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /^\| 20\.0 \| 50\.0 \| 1 \|$/m);
  assert.equal(spawnSync(process.execPath, [baseline, "overhead", "--pass", join(dir, "none")], { encoding: "utf8" }).status, 2);
});
