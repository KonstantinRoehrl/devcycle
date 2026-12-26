// One owner for running a verification command and writing its capture, in the shape
// references/evidence.md § File-backed evidence pins: `# devcycle-cmd: <the string run>`, the output, a
// `# devcycle-duration-ms: <n>` line, then `# exit <n>`. A run that was killed or could not start ends in
// a `# devcycle-capture-error: <message>` line. The header is exactly the command given, so a capture
// cannot name a command other than the one it ran; on Windows the layer follows the command with
// `exit $?`, which changes nothing the command does.
import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { atomicWrite } from "./atomic-write.mjs";
import { makeTempDir } from "./temp-dir.mjs";
import platform from "../workflows/lib/platform.js";

// The command runs through the shell exactly as typed, with stdout and stderr on the one descriptor
// so they interleave in arrival order. Nothing is buffered in this process.
function spawnInto(fd, cwd, cmd) {
  const cannotRun = (message) => ({ error: `cannot run "${cmd}": ${message}` });
  let sh;
  try {
    sh = platform.shCommand(cmd);
  } catch (e) {
    return cannotRun(e.message);
  }
  const startedAt = Date.now();
  const r = spawnSync(sh.file, sh.args, { cwd, stdio: ["ignore", fd, fd], windowsHide: true });
  if (r.error) return cannotRun(r.error.message);
  const durationMs = Date.now() - startedAt;
  return { status: r.status ?? 1, durationMs, ...(r.signal ? { error: `killed by ${r.signal}` } : {}) };
}

const endsInNewline = (fd) => {
  const size = fstatSync(fd).size;
  if (size === 0) return true;
  const last = Buffer.alloc(1);
  readSync(fd, last, 0, 1, size - 1);
  return last[0] === 0x0a;
};

// Writes the capture to `<rel>.partial` as the command runs and renames it into place when it ends, so
// `<rel>` is never a half file. Never throws for a command that fails; the result's `error` says why a
// capture ended on an error line instead of an exit line. With `keepOnError` such a run is not renamed:
// it stays in the `.partial`, and the file already at `rel` is left alone.
export function captureToFile(root, rel, cwd, cmd, { keepOnError = false } = {}) {
  const abs = join(root, rel);
  const partial = `${abs}.partial`;
  mkdirSync(dirname(abs), { recursive: true });
  // Not "a+": on Windows an append-only handle cannot be written through by the shell that inherits it.
  const fd = openSync(partial, "w+");
  let run;
  let finished = false;
  try {
    writeSync(fd, `# devcycle-cmd: ${cmd}\n`);
    run = spawnInto(fd, cwd, cmd);
    if (run.durationMs === undefined) {
      writeSync(fd, `# devcycle-capture-error: ${run.error}\n`);
      return { cmd, status: null, error: run.error };
    }
    const newline = endsInNewline(fd) ? "" : "\n";
    writeSync(fd, `${newline}# devcycle-duration-ms: ${run.durationMs}\n# exit ${run.status}\n${run.error ? `# devcycle-capture-error: ${run.error}\n` : ""}`);
    finished = !run.error;
    return { cmd, ...run };
  } finally {
    closeSync(fd);
    if (finished || !keepOnError) renameSync(partial, abs);
  }
}

// The same run, held in memory for a caller that needs the output; throws when the command cannot start.
export function runShell(cwd, cmd) {
  const dir = makeTempDir("devcycle-run-");
  try {
    const file = join(dir, "output");
    const fd = openSync(file, "w");
    let run;
    try {
      run = spawnInto(fd, cwd, cmd);
    } finally {
      closeSync(fd);
    }
    if (run.durationMs === undefined) throw new Error(run.error);
    return { cmd, status: run.status, output: readFileSync(file, "utf8"), durationMs: run.durationMs };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// `footer` lines follow the last run's `# exit <n>`, so the header stays the capture's first line. The
// exit line always starts a line of its own, even after output with no trailing newline.
export function writeCapture(root, rel, runs, footer = []) {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  const ended = (output) => (output && !output.endsWith("\n") ? `${output}\n` : output);
  const duration = (r) => (typeof r.durationMs === "number" ? `# devcycle-duration-ms: ${r.durationMs}\n` : "");
  const body = runs.map((r) => `# devcycle-cmd: ${r.cmd}\n${ended(r.output)}${duration(r)}# exit ${r.status}\n`).join("\n");
  atomicWrite(abs, body + footer.map((line) => `${line}\n`).join(""));
  return rel;
}
