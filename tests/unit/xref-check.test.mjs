import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { writeInto } from "./helpers.mjs";
import { makePluginFixture } from "./plugin-tree-fixture.mjs";

const STUB = join(process.cwd(), "scripts/xref-check.mjs");
const run = (args, cwd) => spawnSync(process.execPath, [STUB, ...args], { cwd, encoding: "utf8" });

test("the xref-check stub forwards to validate's checks 4, 40 and 41 and keeps its exit semantics", () => {
  const dir = makePluginFixture();
  writeInto(dir, "references/links.md", "# Links\n\n[gone](../playbooks/missing.md)\n");
  const advisory = run([], dir);
  assert.equal(advisory.status, 0, "without --strict a finding is advisory");
  assert.match(advisory.stdout + advisory.stderr, /references\/links\.md:3 → \.\.\/playbooks\/missing\.md \(missing file\)/);
  assert.equal(run(["--strict"], dir).status, 1);
  assert.equal(run(["--strict", "--dir", dir], process.cwd()).status, 1, "--dir picks the tree to check");
  assert.equal(run(["--dir"], dir).status, 1, "a --dir with no value fails");
  writeInto(dir, "references/links.md", "# Links\n");
  assert.equal(run(["--strict"], dir).status, 0);
});
