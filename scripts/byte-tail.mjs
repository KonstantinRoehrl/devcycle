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
