import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const UNIT = fileURLToPath(new URL(".", import.meta.url));
const SELF = "win32-skips.test.mjs";
// A test skipped on Windows says why in one of two forms, so the PR can list every skip and none
// hides a Windows bug: the POSIX-only behaviour it exercises, or the follow-up issue it waits on.
const WIN32_SKIP = /\bskip:\s*\(?\s*(?:process\.platform\s*===\s*["']win32["']|WINDOWS)\s*(?:&&|\?)\s*(["'`])((?:(?!\1)[^\\]|\\.)*)\1/g;
const ALLOWED = [/^POSIX only: \S/, /^Windows: .+, #\d+$/];

function badWin32Skips(file, text) {
  return [...text.matchAll(WIN32_SKIP)]
    .filter((m) => !ALLOWED.some((form) => form.test(m[2])))
    .map((m) => `${file}:${text.slice(0, m.index).split("\n").length}: ${m[2]}`);
}

test("the scanner accepts the two reason forms and names every other win32 skip", () => {
  const text = [
    'test("a", { skip: process.platform === "win32" && "POSIX only: a file mode of 0 does not deny reading on Windows" }, () => {});',
    'test("b", { skip: process.platform === "win32" && "Windows: the 8.3 name is not expanded, #612" }, () => {});',
    "test(\"c\", { skip: process.platform === 'win32' && 'POSIX-only: a Windows stop signals nothing' }, () => {});",
    'test("d", { skip: process.platform === "win32" ? "POSIX only: a read-only mode does not stop writes on Windows" : false }, () => {});',
    'test("e", { skip: (process.platform === "win32" && "Windows: outside the driver path (#419)") || false }, () => {});',
    'test("f", { skip: process.platform !== "win32" && "Windows only" }, () => {});',
    'const pid = process.platform === "win32" ? "powershell" : "ps";',
    'test("g", { skip: WINDOWS && "a POSIX PATH is colon-separated" }, () => {});',
    'test("h", { skip: !WINDOWS && "Windows only: MSYS process groups" }, () => {});',
  ].join("\n");
  assert.deepEqual(badWin32Skips("x.test.mjs", text), [
    "x.test.mjs:3: POSIX-only: a Windows stop signals nothing",
    "x.test.mjs:5: Windows: outside the driver path (#419)",
    "x.test.mjs:8: a POSIX PATH is colon-separated",
  ]);
});

test("every win32 skip in the unit suite names a POSIX-only behaviour or a follow-up issue", () => {
  const found = readdirSync(UNIT)
    .filter((f) => f.endsWith(".mjs") && f !== SELF)
    .flatMap((f) => badWin32Skips(f, readFileSync(join(UNIT, f), "utf8")));
  assert.deepEqual(found, []);
});
