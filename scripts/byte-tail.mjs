// Owns reading the bytes a growing file has appended.
import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs";

export function fileSize(path) {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

// The file's bytes from `start` to its current end; a missing file reads as empty.
export function readFrom(path, start) {
  let fd;
  try {
    fd = openSync(path, "r");
  } catch {
    return Buffer.alloc(0);
  }
  try {
    const bytes = Buffer.alloc(Math.max(fstatSync(fd).size - start, 0));
    return bytes.subarray(0, readSync(fd, bytes, 0, bytes.length, start));
  } finally {
    closeSync(fd);
  }
}

// One follow step over a growing file: the complete lines past `offset`, each with the byte offset it
// ends at, and where to go on; a partial last line waits for its newline. A file shorter than `size`,
// the bytes the caller has seen, was rewritten, so it is read from its start.
export function appendedLines(path, offset, size = offset) {
  const from = fileSize(path) < size ? 0 : offset;
  const bytes = readFrom(path, from);
  const lines = [];
  let start = 0;
  for (let nl = bytes.indexOf(0x0a); nl !== -1; nl = bytes.indexOf(0x0a, start)) {
    lines.push({ text: bytes.toString("utf8", start, nl), end: from + nl + 1 });
    start = nl + 1;
  }
  return { lines, offset: from + start, size: from + bytes.length };
}
