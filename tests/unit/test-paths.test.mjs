import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = dirname(fileURLToPath(import.meta.url));
// A URL's `.pathname` is `/C:/…` on Windows, which node and fs then read as `C:\C:\…` (#419 RC5).
const URL_PATHNAME = /new URL\([^)]*\)\.pathname/;

test("no unit test builds a filesystem path from a URL's pathname", () => {
  const offenders = readdirSync(DIR)
    .filter((name) => name.endsWith(".mjs"))
    .filter((name) => URL_PATHNAME.test(readFileSync(join(DIR, name), "utf8")));
  assert.deepEqual(offenders, [], `use fileURLToPath(new URL(…, import.meta.url)) in: ${offenders.join(", ")}`);
});
