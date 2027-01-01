// The command that runs one of this plugin copy's own scripts, named by its path from the plugin root, for a
// message whose reader runs it in a shell with no plugin-root variable: forward slashes, since a POSIX shell reads a backslash in a path as
// an escape.
import { join } from "node:path";
import platform from "../workflows/lib/platform.js";
import { PLUGIN_ROOT } from "../src/core/plugin-root.mjs";

export const ownScript = (path) => `node "${platform.toPosixPath(join(PLUGIN_ROOT, path))}"`;
