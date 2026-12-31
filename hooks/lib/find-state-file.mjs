// Bounded upward walk from `start` for the directory holding `.devcycle/<name>`. Shared by every
// hook that finds the active cycle, or a file kept beside it, from the hook input's `cwd`. No git
// spawn: the idle path — a Bash call outside any cycle, the common case — must stay near-free.
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { STATE_FILE, MAX_WALK } from "../../src/core/pure/devcycle-paths.mjs";

export function findDevcycleFile(start, name) {
  let dir = start;
  for (let i = 0; i < MAX_WALK; i++) {
    const p = join(dir, ".devcycle", name);
    if (existsSync(p)) return p;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export const findStateFile = (start) => findDevcycleFile(start, STATE_FILE);
