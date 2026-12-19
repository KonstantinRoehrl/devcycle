// scripts/shell-words.mjs — shell segments and the substitution and redirect scan.
import test from "node:test";
import assert from "node:assert/strict";
import { firstShellHazard, shellSegments } from "../../scripts/shell-words.mjs";

test("shellSegments splits at ; | || && & and newlines outside quotes, drops redirections, and gives nothing for an open quote", () => {
  assert.deepEqual(shellSegments("npm test -- a.test.ts && node b.mjs | tee x; echo 'a && b'"),
    [["npm", "test", "--", "a.test.ts"], ["node", "b.mjs"], ["tee", "x"], ["echo", "a && b"]]);
  assert.deepEqual(shellSegments("cat a.txt > out.txt 2>&1"), [["cat", "a.txt"]]);
  assert.deepEqual(shellSegments("a & b\nc"), [["a"], ["b"], ["c"]]);
  assert.deepEqual(shellSegments("echo 'open"), []);
});

test("firstShellHazard finds a substitution outside single quotes and a redirect outside any quotes", () => {
  assert.equal(firstShellHazard("npm test $(x)"), "$(");
  assert.equal(firstShellHazard('npm test "$(x)"'), "$(");
  assert.equal(firstShellHazard("npm test `x`"), "`");
  assert.equal(firstShellHazard("npm test > out"), ">");
  assert.equal(firstShellHazard("npm test < in"), "<");
  assert.equal(firstShellHazard("npm test '$(x) > y'"), null);
  assert.equal(firstShellHazard('grep "a>b" f'), null);
  assert.equal(firstShellHazard("npm test -- a.test.ts"), null);
});
