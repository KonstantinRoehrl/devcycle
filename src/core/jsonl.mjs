// A chunked, synchronous JSONL reader. Reading fixed-size chunks and handing each record to a visitor
// keeps peak memory with the work being done rather than with the size of the file, so a caller that
// only needs the first matching record pays for the first chunk.
//
// StringDecoder rather than buf.toString(): a 64KB read can land mid-character in UTF-8, and
// decoding each chunk independently would corrupt every multi-byte character on a boundary.
//
// `onChunk` receives the DECODED text, not the read buffer. Two reasons, both load-bearing: the
// buffer is reused on every readSync, so any Buffer handed out would be overwritten under a
// caller that kept it; and concatenated decoder output is exactly readFileSync(file, "utf8"), so
// a caller hashing these chunks gets the digest the previous whole-file hash.update(raw) produced
// — including for a transcript that is not well-formed UTF-8, where the raw bytes and the decoded
// text differ. `bytes` is the raw on-disk count, unaffected by decoding.
//
// `lineFilter(line) → boolean` skips a line before it is parsed, and a skipped line is not counted
// in `records`. A line that is not JSON is skipped as well, since a file appended live can end in a
// partial one: `onDamaged(lineNumber, error)` hears of it, counting every line from 1, and may throw.
// A missing file reads as an empty one unless `mustExist` is set.
import { openSync, readSync, closeSync, fstatSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { isPlainObject } from "./pure/plain-object.mjs";

// Exported for the boundary tests alone: a fixture that has to straddle a chunk boundary can only
// be built against the size the reader actually uses. Kept private, a change here left those
// fixtures decoding wholly inside one chunk and passing while asserting nothing.
export const CHUNK = 64 * 1024;

export function eachRecord(file, visit, { onChunk, lineFilter, onDamaged, mustExist = false } = {}) {
  let fd;
  try {
    fd = openSync(file, "r");
  } catch (err) {
    // A file that is simply not there is an empty corpus, not a fault. Anything else is a real
    // failure and must surface.
    if (err.code === "ENOENT" && !mustExist) return { records: 0, bytes: 0, stopped: false };
    throw err;
  }

  const buf = Buffer.allocUnsafe(CHUNK);
  const decoder = new StringDecoder("utf8");
  let carry = "";
  let bytes = 0;
  let records = 0;
  let lineNumber = 0;
  let stopped = false;

  const offer = (line) => {
    lineNumber += 1;
    if (!line.trim()) return true;
    // Consulted on the whole reassembled line, before JSON.parse: a rejected line costs no parse and is
    // not a record. This is what lets a caller keep a cheap substring skip without a whole-file string.
    if (lineFilter && !lineFilter(line)) return true;
    let record;
    try {
      record = JSON.parse(line);
    } catch (error) {
      onDamaged?.(lineNumber, error);
      return true;
    }
    // A null, scalar or array line parses but is no record either: every visitor reads fields.
    if (!isPlainObject(record)) return true;
    records += 1;
    return visit(record) !== false;
  };

  try {
    outer: for (;;) {
      const n = readSync(fd, buf, 0, CHUNK, null);
      if (n === 0) break;
      bytes += n;
      const text = decoder.write(buf.subarray(0, n));
      if (onChunk && text) onChunk(text);
      carry += text;
      let nl;
      while ((nl = carry.indexOf("\n")) !== -1) {
        const line = carry.slice(0, nl);
        carry = carry.slice(nl + 1);
        if (!offer(line)) {
          stopped = true;
          break outer;
        }
      }
    }
    if (!stopped) {
      // decoder.end() flushes a trailing incomplete sequence as U+FFFD, which readFileSync's utf8
      // decode also does — so it must reach onChunk too or the digest diverges on the last bytes.
      const tail = decoder.end();
      if (onChunk && tail) onChunk(tail);
      carry += tail;
      if (!offer(carry)) stopped = true;
    }
  } finally {
    closeSync(fd);
  }

  return { records, bytes, stopped };
}

// Every record of the file, in order, with eachRecord's options.
export function allRecords(file, options) {
  const rows = [];
  eachRecord(file, (row) => { rows.push(row); }, options);
  return rows;
}

// One value from the END of a file too large to read whole on every heartbeat: the first non-null
// pick(record) counting back from the last line. The file is read backward in chunks and split on
// "\n" BYTES before any decoding, because a chunk boundary can land inside a multi-byte character
// and only a whole line is safe to decode. A torn or unparseable line is skipped. `capBytes` bounds
// how far back it looks: past it the answer is null rather than a read of the whole file.
export const TAIL_CAP = 8 * 1024 * 1024;

const pickFromLine = (bytes, pick) => {
  const line = bytes.toString("utf8").trim();
  if (!line) return null;
  try {
    return pick(JSON.parse(line)) ?? null;
  } catch {
    return null;
  }
};

export function lastRecord(file, pick, { chunkBytes = CHUNK, capBytes = TAIL_CAP } = {}) {
  let fd;
  try {
    fd = openSync(file, "r");
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
  try {
    let pos = fstatSync(fd).size;
    let read = 0;
    // The bytes before a chunk's first newline: the end of a line whose start is not read yet.
    let head = Buffer.alloc(0);
    while (pos > 0 && read < capBytes) {
      const n = Math.min(chunkBytes, pos, capBytes - read);
      const chunk = Buffer.alloc(n);
      pos -= n;
      readSync(fd, chunk, 0, n, pos);
      read += n;
      const buf = Buffer.concat([chunk, head]);
      const firstNl = pos > 0 ? buf.indexOf(0x0a) : -1;
      if (pos > 0 && firstNl === -1) {
        head = buf;
        continue;
      }
      head = pos > 0 ? buf.subarray(0, firstNl) : Buffer.alloc(0);
      const lines = pos > 0 ? buf.subarray(firstNl + 1) : buf;
      for (let end = lines.length; end >= 0; ) {
        const start = end === 0 ? 0 : lines.lastIndexOf(0x0a, end - 1) + 1;
        const found = pickFromLine(lines.subarray(start, end), pick);
        if (found !== null) return found;
        end = start - 1;
      }
    }
    return null;
  } finally {
    closeSync(fd);
  }
}
