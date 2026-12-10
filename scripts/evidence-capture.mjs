// One owner for running a verification command and writing its capture, in the shape
// references/evidence.md § File-backed evidence pins: `# devcycle-cmd: <the string run>`, the output,
// then `# exit <n>`. The header is exactly the command given, so a capture cannot name a command other
// than the one it ran; on Windows the layer follows the command with `exit $?`, which changes nothing
// the command does.
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { atomicWrite } from "./atomic-write.mjs";
import platform from "../workflows/lib/platform.js";

// The command runs through the shell exactly as typed; its output goes to the capture, never to the
// caller's stdout.
export function runShell(cwd, cmd) {
  let sh;
  try {
    sh = platform.shCommand(cmd);
  } catch (e) {
    throw new Error(`cannot run "${cmd}": ${e.message}`);
  }
  const r = spawnSync(sh.file, sh.args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  if (r.error) throw new Error(`cannot run "${cmd}": ${r.error.message}`);
  return { cmd, status: r.status ?? 1, output: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

// `footer` lines follow the last run's `# exit <n>`, so the header stays the capture's first line. The
// exit line always starts a line of its own, even after output with no trailing newline.
export function writeCapture(root, rel, runs, footer = []) {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  const ended = (output) => (output && !output.endsWith("\n") ? `${output}\n` : output);
  const body = runs.map((r) => `# devcycle-cmd: ${r.cmd}\n${ended(r.output)}# exit ${r.status}\n`).join("\n");
  atomicWrite(abs, body + footer.map((line) => `${line}\n`).join(""));
  return rel;
}
