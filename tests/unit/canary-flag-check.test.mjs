// scripts/canary-flag-check.mjs: the unattended driver's flags against what `claude --help` declares.
import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { driverFlags, missingFlags } from "../../scripts/canary-flag-check.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";

const SCRIPT = fileURLToPath(new URL("../../scripts/canary-flag-check.mjs", import.meta.url));
const HELP = readFileSync(new URL("../fixtures/claude-help.txt", import.meta.url), "utf8");
const without = (flag) => HELP.split("\n").filter((line) => !line.trimStart().startsWith(flag)).join("\n");
const run = (text) => {
  const file = join(makeTempDir("canary-flags-"), "help.txt");
  writeFileSync(file, text);
  return spawnSync(process.execPath, [SCRIPT, file], { encoding: "utf8" });
};

test("the flags come from the driver's own arguments, the conditional ones included", () => {
  assert.deepEqual(driverFlags(), ["-p", "--model", "--effort", "--permission-mode", "--output-format", "--verbose", "--strict-mcp-config", "--mcp-config", "--settings"]);
});

test("a help text that declares every flag passes", () => {
  assert.deepEqual(missingFlags(HELP), []);
  assert.equal(run(HELP).status, 0);
});

test("removing any one flag's declaration fails and names the flag", () => {
  for (const flag of driverFlags()) assert.deepEqual(missingFlags(without(flag)), [flag]);
  const res = run(without("--strict-mcp-config"));
  assert.equal(res.status, 1);
  assert.equal(res.stderr, "the unattended driver passes --strict-mcp-config, which claude --help does not list\n");
});

test("a flag that only another option's description mentions is missing", () => {
  assert.deepEqual(missingFlags(`${without("--effort")}\n  --other <x>  Replaces --effort <level>\n                --effort was removed`), ["--effort"]);
});

test("a help file that cannot be read fails the check", () => {
  const res = spawnSync(process.execPath, [SCRIPT, "no/such/help.txt"], { encoding: "utf8" });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /^cannot read the help text: /);
});
