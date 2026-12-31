// The one place git is started. Output is text and no console window opens on Windows; a caller that needs
// a larger buffer, raw bytes, an input or an environment passes it as an option of node:child_process.
import { execFileSync, spawnSync } from "node:child_process";

const asText = (options) => ({ encoding: "utf8", windowsHide: true, ...options });

// spawnSync's result, whatever git answered: a failed call has a non-zero `status`, and one that never
// ran a null `status` and an `error`.
export const runGit = (args, options) => spawnSync("git", args, asText(options));

// The same in the checkout at `dir`. A folder that does not exist is git's own error, not a failed start.
export const gitIn = (dir, args, options) => runGit(["-C", dir, ...args], options);

// What git prints; throws where it fails. As execFileSync does, git's error text goes to this process's
// stderr unless `stdio` says otherwise.
export const gitOutput = (args, options) => execFileSync("git", args, asText(options));
