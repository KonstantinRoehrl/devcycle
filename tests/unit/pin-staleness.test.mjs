import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { loadRegistry } from "../../scripts/hygiene-registry.mjs";
import { MAX_AGE_DAYS, NODE_PIN, nodePinErrors, pins, report, stalePins } from "../../scripts/pin-staleness.mjs";
import "./helpers.mjs";

const registry = { tools: [
  { id: "older", version: "1.0.0", checkedOn: "2026-01-01" },
  { id: "newer", version: "v2.1", checkedOn: "2026-03-01" },
  { id: "from-the-repo", version: "repo-toolchain" },
] };
const nodePin = { version: "26.15.1", checkedOn: "2026-02-01" };
const all = pins({ registry, nodePin });
const cli = (...args) => spawnSync(process.execPath, ["scripts/pin-staleness.mjs", ...args], { encoding: "utf8" });

test("every pinned tool and the Node pin are listed, and a tool the repo supplies is not", () => {
  assert.deepEqual(all, [
    { name: "older", version: "1.0.0", checkedOn: "2026-01-01", file: "references/hygiene-sweeps.json" },
    { name: "newer", version: "v2.1", checkedOn: "2026-03-01", file: "references/hygiene-sweeps.json" },
    { name: "node", version: "26.15.1", checkedOn: "2026-02-01", file: ".nvmrc" },
  ]);
});

test("a pin is stale from the day after the limit, and a date in the future is reported too", () => {
  assert.equal(MAX_AGE_DAYS, 90);
  assert.deepEqual(stalePins(all, "2026-04-01"), []);
  assert.deepEqual(stalePins(all, "2026-04-02").map((p) => [p.name, p.ageDays]), [["older", 91]]);
  assert.deepEqual(stalePins(all, "2026-02-15").map((p) => p.name), ["newer"]);
});

test("a date one day ahead of the UTC date passes, since it can already be that day locally, and two days ahead does not", () => {
  assert.deepEqual(stalePins(all, "2026-02-28"), []);
  assert.deepEqual(stalePins(all, "2026-02-27").map((p) => [p.name, p.ageDays]), [["newer", -2]]);
  assert.match(report(all, "2026-02-27").text, /newer v2\.1, last checked 2026-03-01, a date after today/);
});

test("the report names each stale pin, its file and what to do, and passes when none is stale", () => {
  const stale = report(all, "2026-04-02");
  assert.equal(stale.code, 1);
  assert.match(stale.text, /references\/hygiene-sweeps\.json: older 1\.0\.0, last checked 2026-01-01, 91 days ago/);
  assert.match(stale.text, /checkedOn/);
  assert.doesNotMatch(stale.text, /newer/);
  const fresh = report(all, "2026-04-01");
  assert.equal(fresh.code, 0);
  assert.match(fresh.text, /3 pins/);
});

test("the Node pin record must be exact, dated and the version .nvmrc holds", () => {
  assert.deepEqual(nodePinErrors("26.15.1\n", nodePin), []);
  assert.match(nodePinErrors("26\n", { ...nodePin, version: "26" }).join(" | "), /exact/);
  assert.match(nodePinErrors("26.16.0\n", nodePin).join(" | "), /26\.16\.0.*26\.15\.1/);
  assert.match(nodePinErrors("26.15.1\n", { version: "26.15.1", checkedOn: "2026-02-30" }).join(" | "), /checkedOn/);
});

test("this repository's own pins are complete and consistent", () => {
  const own = JSON.parse(readFileSync(NODE_PIN, "utf8"));
  assert.deepEqual(nodePinErrors(readFileSync(".nvmrc", "utf8"), own), []);
  const pinned = loadRegistry().tools.filter((t) => t.version !== "repo-toolchain");
  assert.equal(pins({ registry: loadRegistry(), nodePin: own }).length, pinned.length + 1);
});

test("CLI: exits 1 once the pins are old and 2 on a date it cannot read", () => {
  const old = cli("--today", "2099-01-01");
  assert.equal(old.status, 1, old.stderr);
  assert.match(old.stdout, /knip/);
  assert.match(old.stdout, /\.nvmrc: node/);
  assert.equal(cli("--today", "soon").status, 2);
  assert.equal(cli("--nope").status, 2);
});
