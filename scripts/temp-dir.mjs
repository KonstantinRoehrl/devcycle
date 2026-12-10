// #257: a mkdtempSync fixture used to outlive the process that made it. On a machine whose
// tmpdir() is not cleared per run — Claude Code's sandboxed bash maps /tmp to a root that
// survives until reboot — that accumulated ~60GB/day of dead fixtures.
//
// The owner of a temp directory's lifetime is this module, not the call site: creation
// registers the directory, and one exit handler removes every registered directory when the
// process ends. Both the test suite and the scripts use it, which is why it lives under
// scripts/ rather than tests/ — tests/ is not importable from production code.
//
// What this does NOT cover: a process killed uncatchably (kill -9) runs no exit handler, so a
// fixture leaked that way stays leaked.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const pending = [];
let armed = false;

function removeAll() {
  while (pending.length > 0) {
    const dir = pending.pop();
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Deliberately swallowed, and only here. An exception thrown from an exit handler
      // changes the process's exit status, so one undeletable fixture would turn a passing
      // test run red — a worse failure than the leak this module exists to prevent.
    }
  }
}

// Creates a temp directory under tmpdir() and returns its absolute path. This module guarantees
// removal when the process exits, so no caller is ever required to remove it. A caller MAY remove
// it earlier — idempotently, `rmSync(dir, { recursive: true, force: true })`, which makes the exit
// handler's second removal a no-op — and the suites do, because eager removal is what bounds peak
// temp usage during a run while the exit handler covers the paths that never reach their finally.
export function makeTempDir(prefix) {
  if (!armed) {
    // Armed once, not per call: tests/unit/doctor.test.mjs alone makes 30 of these, and one
    // listener each would trip Node's max-listeners warning on every run.
    process.on("exit", removeAll);
    armed = true;
  }
  // The canonical path, not the 8.3 short form (`RUNNER~1`) a Windows runner's tmpdir() can hold: git
  // and the platform layer report the long one, so a fixture path compared with either never matches.
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  pending.push(dir);
  return dir;
}
