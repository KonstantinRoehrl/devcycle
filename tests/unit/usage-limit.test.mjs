import { test } from "node:test";
import assert from "node:assert/strict";
import { endingLimit, LIMIT_INFO_FIELDS, pendingRetry, RESET_MARGIN_MS, rejectedLimit, retryLimit, resetWaitMs, stopLabel, textLimit } from "../../scripts/usage-limit.mjs";

test("rejectedLimit reads a rejected rate_limit_event's reset, and no other event", () => {
  const limit = (info) => rejectedLimit({ type: "rate_limit_event", rate_limit_info: info });
  assert.deepEqual(limit({ status: "rejected", resetsAt: 1795273200 }),
    { resetAt: 1795273200, credits: "unknown", reason: null, info: { status: "rejected", resetsAt: 1795273200 } });
  assert.equal(limit({ status: "rejected" }).resetAt, null);
  assert.equal(limit({ status: "rejected", resetsAt: "4pm" }).resetAt, null);
  assert.equal(limit({ status: "allowed", resetsAt: 1795273200 }), null);
  assert.equal(limit({ status: "allowed_warning", resetsAt: 1795273200 }), null);
  assert.equal(rejectedLimit({ type: "result", rate_limit_info: { status: "rejected", resetsAt: 1 } }), null);
  assert.equal(rejectedLimit(null), null);
});

test("rejectedLimit says whether usage credits carry the session on, and keeps only the documented fields", () => {
  const limit = (extra) => rejectedLimit({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1795273200, ...extra } });
  assert.equal(limit({ overageStatus: "allowed" }).credits, "in-use");
  assert.equal(limit({ overageStatus: "allowed_warning", rateLimitType: "five_hour" }).credits, "in-use");
  assert.deepEqual(limit({ errorCode: "credits_required" }), {
    resetAt: 1795273200, credits: "unavailable", reason: "credits_required",
    info: { status: "rejected", resetsAt: 1795273200, errorCode: "credits_required" },
  });
  assert.equal(limit({ overageStatus: "rejected" }).credits, "unavailable");
  assert.deepEqual(
    [limit({ overageDisabledReason: "org_disabled" }).credits, limit({ overageDisabledReason: "org_disabled" }).reason],
    ["unavailable", "org_disabled"]);
  assert.equal(limit({ overageStatus: "allowed", errorCode: "credits_required" }).credits, "unavailable", "a contradiction never reads as spending");
  assert.equal(limit({ rateLimitType: "seven_day" }).credits, "unknown");
  assert.deepEqual(Object.keys(limit({ accountUuid: "x", overageEnabled: true, rateLimitType: "overage" }).info),
    ["status", "resetsAt", "rateLimitType", "overageEnabled"], "an undocumented field never reaches the log");
  assert.deepEqual(LIMIT_INFO_FIELDS,
    ["status", "resetsAt", "rateLimitType", "overageStatus", "overageResetsAt", "overageDisabledReason", "errorCode", "overageEnabled"]);
  assert.ok(Object.isFrozen(LIMIT_INFO_FIELDS));
});

test("textLimit reads a limit from a result's text, and the reset from its |<epoch seconds> suffix", () => {
  assert.deepEqual(textLimit("Claude usage limit reached ∙ resets 4pm|1766000000"), { resetAt: 1766000000 });
  assert.deepEqual(textLimit("You have hit your limit"), { resetAt: null });
  assert.deepEqual(textLimit("Claude usage limit reached|0"), { resetAt: null });
  assert.deepEqual(textLimit("Rate limit exceeded|12345"), { resetAt: null });
  assert.equal(textLimit("The build failed with exit 1"), null);
  assert.equal(textLimit(""), null);
});

test("textLimit reads an interactive session's limit wording, and not a sentence that only says 'hit your'", () => {
  assert.deepEqual(textLimit("You've hit your 5-hour limit"), { resetAt: null });
  assert.deepEqual(textLimit("You've hit your session limit · resets 5:40pm (Europe/Vienna)"), { resetAt: null });
  assert.deepEqual(textLimit("You've reached your weekly limit"), { resetAt: null });
  assert.equal(textLimit("Hit your stride"), null);
});

const RETRY = { type: "system", subtype: "api_retry", attempt: 1, error_status: 429, usage_limit: { resets_at: 1795273200, rate_limit_type: "seven_day" } };

test("retryLimit reads the reset an api_retry waits for, and no other event", () => {
  assert.deepEqual(retryLimit(RETRY),
    { resetAt: 1795273200, credits: "unknown", reason: null, info: { resetsAt: 1795273200, rateLimitType: "seven_day" }, signal: "api_retry" });
  assert.equal(retryLimit({ ...RETRY, usage_limit: undefined }), null);
  assert.equal(retryLimit({ ...RETRY, usage_limit: { resets_at: "4pm" } }), null);
  assert.equal(retryLimit({ ...RETRY, subtype: "init" }), null);
  assert.equal(retryLimit(null), null);
});

test("pendingRetry holds the last retry until a model answers; the error turn Claude Code writes itself is no answer", () => {
  const said = (model) => ({ type: "assistant", message: { model } });
  assert.equal(pendingRetry(null, RETRY), RETRY);
  assert.equal(pendingRetry(RETRY, { type: "user" }), RETRY);
  assert.equal(pendingRetry(RETRY, said("<synthetic>")), RETRY);
  assert.equal(pendingRetry(RETRY, said("claude-sonnet-5-6")), null);
});

test("endingLimit: a stated status other than 429 is no limit; else the rejected event, the retry's reset, then the text", () => {
  const seen = { resetAt: 1 };
  const failed = (extra = {}) => ({ is_error: true, result: "usage limit reached|1766000000", ...extra });
  assert.equal(endingLimit({ seen, retry: RETRY, result: failed({ api_error_status: 400 }) }), null);
  assert.equal(endingLimit({ seen, retry: RETRY, result: failed({ api_error_status: 429 }) }), seen);
  assert.equal(endingLimit({ seen: null, retry: RETRY, result: failed() }).resetAt, 1795273200);
  assert.deepEqual(endingLimit({ seen: null, retry: null, result: failed({ api_error_status: null }) }), { resetAt: 1766000000 });
  assert.equal(endingLimit({ seen: null, retry: RETRY, result: null }).resetAt, 1795273200);
  assert.equal(endingLimit({ seen: null, retry: RETRY, result: { is_error: false, result: "done" } }), null);
  assert.equal(endingLimit({ seen, retry: null, result: { is_error: false, result: "done" } }), seen);
});

test("stopLabel names a usage limit, any other API error, or no error text at all", () => {
  assert.equal(stopLabel(null), "unknown");
  assert.equal(stopLabel(undefined), "unknown");
  assert.equal(stopLabel(""), "unknown");
  assert.equal(stopLabel("  "), "unknown");
  assert.equal(stopLabel("You've hit your session limit · resets 5:40pm"), "usage-limit");
  assert.equal(stopLabel("API Error: 500 Internal Server Error"), "api-error");
  assert.equal(stopLabel("Overloaded"), "api-error");
});

test("resetWaitMs waits to the reset plus a one-minute margin, and only the margin once the reset has passed", () => {
  assert.equal(RESET_MARGIN_MS, 60_000);
  assert.equal(resetWaitMs(1000, 400_000), 660_000);
  assert.equal(resetWaitMs(1000, 2_000_000), 60_000);
});
