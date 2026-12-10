import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { agentWindowsPath, platformWindowFor, recordAgentWindow } from "../../hooks/lib/agent-windows.mjs";

const RUN = "00000000000000a1";

test("agentWindowsPath: one file per run under agent-windows/", () => {
  assert.equal(agentWindowsPath("/r/.devcycle", RUN), join("/r/.devcycle", "agent-windows", `${RUN}.jsonl`));
});

test("recordAgentWindow appends one line per call, creating the directory", () => {
  const dir = makeTempDir("agent-windows");
  recordAgentWindow(dir, RUN, "a1", 200_000);
  recordAgentWindow(dir, RUN, "a2", 1_000_000);
  assert.deepEqual(readFileSync(agentWindowsPath(dir, RUN), "utf8").trim().split("\n").map((l) => JSON.parse(l)),
    [{ agentId: "a1", window: 200_000 }, { agentId: "a2", window: 1_000_000 }]);
});

test("platformWindowFor: the agent's last usable line wins; another agent's, a missing file or a bad value is null", () => {
  const dir = makeTempDir("agent-windows");
  assert.equal(platformWindowFor(dir, RUN, "a1"), null);
  recordAgentWindow(dir, RUN, "a1", 200_000);
  recordAgentWindow(dir, RUN, "a1", 1_000_000);
  assert.equal(platformWindowFor(dir, RUN, "a1"), 1_000_000);
  assert.equal(platformWindowFor(dir, RUN, "b2"), null);
  writeFileSync(agentWindowsPath(dir, RUN), ['{"agentId":"c3","window":0}', "not json", '{"agentId":"c3","window":"9"}', ""].join("\n"), { flag: "a" });
  assert.equal(platformWindowFor(dir, RUN, "c3"), null);
  assert.equal(existsSync(join(dir, "agent-windows")), true);
});
