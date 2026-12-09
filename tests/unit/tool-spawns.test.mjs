import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CHILD_CALL = /\b(?:spawn|spawnSync|execFile|execFileSync)\(\s*("(?:claude|gh|codex)")/g;
const productFiles = (dir) => readdirSync(join(ROOT, dir), { withFileTypes: true, recursive: true })
  .filter((e) => e.isFile() && /\.m?js$/.test(e.name))
  .map((e) => join(e.parentPath ?? e.path, e.name));

// On Windows a bare "gh" misses an npm .cmd shim and a fake first on PATH, and finds a real gh.exe
// later on it (#419 RC4); spawnSpec resolves it, and under the test runner refuses a real one.
test("no product code launches claude, gh or codex by bare name: each goes through the layer's spawnSpec", () => {
  const offenders = ["scripts", "hooks", "workflows"].flatMap(productFiles)
    .filter((file) => !file.endsWith(join("workflows", "lib", "platform.js")))
    .flatMap((file) => [...readFileSync(file, "utf8").matchAll(CHILD_CALL)].map((m) => `${relative(ROOT, file)}: ${m[1]}`));
  assert.deepEqual(offenders, []);
});
