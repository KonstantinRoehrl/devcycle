// scripts/shell-words.mjs — shell segments and the substitution and redirect scan.
import test from "node:test";
import assert from "node:assert/strict";
import { shellHazards, shellSegments } from "../../scripts/shell-words.mjs";

test("shellSegments splits at ; | || && & and newlines outside quotes, drops redirections, and gives nothing for an open quote", () => {
  assert.deepEqual(shellSegments("npm test -- a.test.ts && node b.mjs | tee x; echo 'a && b'"),
    [["npm", "test", "--", "a.test.ts"], ["node", "b.mjs"], ["tee", "x"], ["echo", "a && b"]]);
  assert.deepEqual(shellSegments("cat a.txt > out.txt 2>&1"), [["cat", "a.txt"]]);
  assert.deepEqual(shellSegments("a & b\nc"), [["a"], ["b"], ["c"]]);
  assert.deepEqual(shellSegments("echo 'open"), []);
});

test("shellHazards finds a substitution outside single quotes and a redirect outside any quotes", () => {
  const kinds = (command) => shellHazards(command).map(({ kind }) => kind);
  assert.deepEqual(kinds("npm test $(x)"), ["$("]);
  assert.deepEqual(kinds('npm test "$(x)"'), ["$("]);
  assert.deepEqual(kinds("npm test `x`"), ["`"]);
  assert.deepEqual(kinds("npm test > out"), [">"]);
  assert.deepEqual(kinds("npm test < in"), ["<"]);
  assert.deepEqual(kinds("npm test '$(x) > y'"), []);
  assert.deepEqual(kinds('grep "a>b" f'), []);
  assert.deepEqual(kinds("npm test -- a.test.ts"), []);
});

test("shellHazards lists every substitution and redirect with the word it runs to", () => {
  assert.deepEqual(shellHazards("npm test 2>&1 | tail > /etc/x"), [{ kind: ">", text: ">&1" }, { kind: ">", text: "> /etc/x" }]);
  assert.deepEqual(shellHazards("a `b` \"$(c d)\" '$(e)'"), [{ kind: "`", text: "`b`" }, { kind: "$(", text: "$(c d)" }]);
  assert.deepEqual(shellHazards("npm test 'a"), [], "an unterminated single quote ends the scan");
  assert.deepEqual(shellHazards("npm test"), []);
});

test("shellHazards ends a substitution at its closing bracket and a redirect before an operator glued to it", () => {
  assert.deepEqual(shellHazards("a $(b $(c) d) e"), [{ kind: "$(", text: "$(b $(c) d)" }, { kind: "$(", text: "$(c)" }]);
  assert.deepEqual(shellHazards("npm test 2>&1; echo"), [{ kind: ">", text: ">&1" }]);
  assert.deepEqual(shellHazards("npm test 2>&1|tail"), [{ kind: ">", text: ">&1" }]);
});
