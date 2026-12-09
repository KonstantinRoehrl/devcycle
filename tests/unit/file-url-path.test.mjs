import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { fileUrlPath } from "../../hooks/lib/file-url-path.mjs";

test("a POSIX file URL becomes its decoded path", () => {
  assert.equal(fileUrlPath("file:///srv/app/a%20b/mod-sink.mjs"), "/srv/app/a b/mod-sink.mjs");
});

test("a Windows drive URL loses the slash before the drive letter (#419 RC5)", () => {
  assert.equal(fileUrlPath("file:///C:/work/a%20b/hooks/mod-sink.mjs"), "C:/work/a b/hooks/mod-sink.mjs");
  assert.equal(fileUrlPath(new URL("file:///d:/x/y.mjs")), "d:/x/y.mjs");
});

test("it agrees with node:url's fileURLToPath on both platforms, up to the separator", () => {
  const cases = [
    ["file:///srv/app/a%20b/mod-sink.mjs", false],
    ["file:///C:/work/a%20b/hooks/mod-sink.mjs", true],
    ["file:///C:/Program%20Files/x%23y.mjs", true],
  ];
  for (const [url, windows] of cases)
    assert.equal(fileUrlPath(url), fileURLToPath(url, { windows }).replaceAll("\\", "/"), url);
});

test("the hooks module builds SINK through fileUrlPath, never from a raw URL pathname", () => {
  const text = readFileSync(new URL("../../hooks/devcycle-mod.mjs", import.meta.url), "utf8");
  assert.match(text, /const SINK = fileUrlPath\(new URL\("\.\/mod-sink\.mjs", import\.meta\.url\)\);/);
  assert.doesNotMatch(text, /\.pathname\b/);
});
