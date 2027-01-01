import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BASH_TIMEOUT_CEILING_MS } from "../../scripts/platform-limits.mjs";
import { WAIT_MAX_MS } from "../../src/execute/dispatch-health.mjs";
import { DISPATCH_ALIASES } from "../../scripts/model-policy.mjs";
import { POLL_DENY_TAIL } from "../../hooks/lib/poll-guard.mjs";

const FACTS = readFileSync(new URL("../../references/platform-sources.md", import.meta.url), "utf8");
const row = (id) => FACTS.split("\n").find((line) => line.startsWith(`| \`${id}\` |`)) ?? "";

test("the Bash ceiling constant is the figure its Facts row states", () => {
  assert.ok(row("bash-timeout-ceiling"), "references/platform-sources.md § Facts has no bash-timeout-ceiling row");
  assert.match(row("bash-timeout-ceiling"), new RegExp(`(^|[^\\d-])${BASH_TIMEOUT_CEILING_MS} ms`));
});

test("one --wait call stays 10 s under the Bash ceiling", () => {
  assert.equal(WAIT_MAX_MS, BASH_TIMEOUT_CEILING_MS - 10_000);
});

test("the alias row names every alias the policy dispatches", () => {
  assert.ok(row("agent-model-aliases"), "references/platform-sources.md § Facts has no agent-model-aliases row");
  for (const alias of DISPATCH_ALIASES) assert.ok(row("agent-model-aliases").includes(`\`${alias}\``), alias);
});

test("every instruction that sends a command to the background passes the figure its Facts row states", () => {
  assert.match(row("bash-background-time-limit"), /(^|[^\d-])7200000 ms/);
  const text = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
  const rule = text("references/evidence.md").split(/^## /m).find((section) => section.startsWith("Background processes"));
  assert.ok(rule?.includes("`timeout: 7200000`"), "references/evidence.md § Background processes");
  const proof = text("playbooks/executing-waves.md").split("\n5. **Base proof.**")[1]?.split("\n\n")[0];
  assert.ok(proof?.includes("`timeout: 7200000`"), "the base-proof step of playbooks/executing-waves.md");
});

test("the poll-loop deny text is unchanged, byte for byte", () => {
  assert.equal(
    POLL_DENY_TAIL,
    "poll in an until/while loop that sleeps — run a capture in the foreground with the Bash tool's timeout: 600000, " +
      "or in the background and then wait on it with capture-evidence.mjs --await; never poll an evidence file"
  );
});
