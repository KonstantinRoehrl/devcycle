// This plugin copy's root, ending in a path separator, from this file's own location:
// `CLAUDE_PLUGIN_ROOT` is substituted into command and playbook text but is not in a script's own
// environment, and a script runs from the target repo, so reading it from process.env would resolve
// the plugin's files against the wrong tree. See docs/platform-notes.md section (c).
import { fileURLToPath } from "node:url";

export const PLUGIN_ROOT = fileURLToPath(new URL("../..", import.meta.url));
