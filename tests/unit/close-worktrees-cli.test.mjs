import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { writeInto } from "./helpers.mjs";
import { fixture } from "./close-worktrees-fixture.mjs";

const SCRIPT = fileURLToPath(new URL("../../scripts/close-worktrees.mjs", import.meta.url));

function run(args, cwd, env = process.env) {
  const done = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, env, encoding: "utf8" });
  return { status: done.status, out: JSON.parse(done.stdout) };
}

test("run as a process, a refusal prints its JSON and exits 1", () => {
  assert.deepEqual(run([], makeTempDir("devcycle-close-cli-")), { status: 1, out: { ok: false, reason: "usage: close-worktrees.mjs <scan|close|forget|discard>" } });
});

test("a command that lacks its flag names it, and a path that is no worktree is refused", () => {
  const f = fixture();
  assert.match(run(["close"], f.repo, f.env).out.reason, /--file/);
  assert.match(run(["forget"], f.repo, f.env).out.reason, /--path/);
  assert.match(run(["discard"], f.repo, f.env).out.reason, /--file/);
  writeInto(f.home, "answers.json", JSON.stringify({ path: join(f.home, "nowhere"), fingerprint: "0" }));
  const refusal = run(["close", "--file", join(f.home, "answers.json")], f.repo, f.env);
  assert.equal(refusal.status, 1);
  assert.match(refusal.out.reason, /no worktree/);
});

test("a name outside ASCII is saved as it is, or the worktree stays", async () => {
  const f = fixture();
  const d = f.ready("a");
  writeInto(d, "notes/Ünï 名.md", "text");
  try {
    await f.close("a");
  } catch (error) {
    assert.match(error.message, /archive/);
    assert.equal(readFileSync(join(d, "notes/Ünï 名.md"), "utf8"), "text");
    return;
  }
  assert.equal(existsSync(d), false);
  const archive = join(f.repo, ".devcycle", readdirSync(join(f.repo, ".devcycle")).find((n) => n.endsWith(".tar.gz")));
  const out = makeTempDir("devcycle-close-cli-");
  assert.equal(spawnSync("tar", ["-x", "-z", "-f", "-"], { cwd: out, input: readFileSync(archive) }).status, 0);
  assert.equal(readFileSync(join(out, "notes/Ünï 名.md"), "utf8"), "text");
});
