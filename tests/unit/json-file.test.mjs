// src/core/json-file.mjs: what each reader answers for a file that cannot be used.
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readJson, readJsonObject, readJsonOrNull } from "../../src/core/json-file.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { writeInto } from "./helpers.mjs";

const dir = makeTempDir("devcycle-json-file-");
const file = (name, text) => {
  writeInto(dir, name, text);
  return join(dir, name);
};

test("all three readers return the object a file holds, from a path or a file URL", () => {
  const path = file("object.json", '{"a": [1]}');
  for (const read of [readJson, readJsonOrNull, readJsonObject])
    for (const at of [path, pathToFileURL(path)]) assert.deepEqual(read(at), { a: [1] }, read.name);
});

test("a missing file and a half-written one are an error to readJson and null to the others", () => {
  const damaged = file("damaged.json", '{"a": ');
  assert.throws(() => readJson(join(dir, "missing.json")), { code: "ENOENT" });
  assert.throws(() => readJson(damaged), SyntaxError);
  for (const path of [join(dir, "missing.json"), damaged]) assert.deepEqual([readJsonOrNull(path), readJsonObject(path)], [null, null], path);
});

test("a list is a value to readJsonOrNull and nothing to readJsonObject", () => {
  const list = file("list.json", "[1, 2]");
  assert.deepEqual([readJsonOrNull(list), readJsonObject(list)], [[1, 2], null]);
});
