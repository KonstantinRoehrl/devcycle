import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { allRecords, eachRecord, lastRecord, CHUNK } from "../../src/core/jsonl.mjs";
import { readRecords } from "../../src/measure/doctor-corpus.mjs";

const write = (name, text) => {
  const dir = makeTempDir("jsonl-test-");
  const file = join(dir, name);
  writeFileSync(file, text);
  return file;
};

test("eachRecord visits every record and reports raw byte length", () => {
  const text = `{"a":1}\n{"a":2}\n{"a":3}\n`;
  const file = write("s.jsonl", text);
  const seen = [];
  const out = eachRecord(file, (r) => { seen.push(r.a); });
  assert.deepEqual(seen, [1, 2, 3]);
  assert.equal(out.records, 3);
  assert.equal(out.bytes, Buffer.byteLength(text));
  assert.equal(out.stopped, false);
});

test("eachRecord stops at the first visit returning false and reports stopped", () => {
  const file = write("s.jsonl", `{"a":1}\n{"a":2}\n{"a":3}\n`);
  const seen = [];
  const out = eachRecord(file, (r) => { seen.push(r.a); return false; });
  assert.deepEqual(seen, [1], "must not parse past the record that stopped the read");
  assert.equal(out.records, 1);
  assert.equal(out.stopped, true);
});

test("eachRecord reassembles a record split across a 64KB chunk boundary", () => {
  const filler = "x".repeat(70000);
  const text = `{"big":"${filler}"}\n{"a":2}\n`;
  const file = write("s.jsonl", text);
  // The straddle measured on the bytes on disk rather than assumed from 70000 > 64KB: were CHUNK
  // ever raised past this filler, the record would decode wholly inside the first chunk and nothing
  // here would exercise reassembly. The reader must still have to carry across a chunk.
  assert.ok(!readFileSync(file).subarray(0, CHUNK).includes(0x0a),
    "the first chunk must contain no line terminator, or the record never spans a boundary");
  const seen = [];
  eachRecord(file, (r) => { seen.push(r.big ? r.big.length : r.a); });
  assert.deepEqual(seen, [70000, 2], "a record longer than one chunk must survive reassembly");
});

test("eachRecord skips lines the lineFilter rejects without parsing or counting them", () => {
  // Every line is valid JSON, so a skipped line is indistinguishable from a malformed one only if the
  // filter did not run: the rejected record would otherwise be visited and counted.
  const file = write("s.jsonl", `{"keep":1}\n{"drop":2}\n{"keep":3}\n`);
  const seen = [];
  const out = eachRecord(
    file,
    (r) => { seen.push(r.keep); },
    { lineFilter: (line) => line.includes('"keep"') },
  );
  assert.deepEqual(seen, [1, 3]);
  assert.equal(out.records, 2, "a rejected line is not a record");
  assert.equal(out.stopped, false);
});

test("eachRecord hands the lineFilter whole reassembled lines across a chunk boundary", () => {
  const filler = "x".repeat(70000);
  const first = `{"keep":"${filler}"}`;
  const file = write("s.jsonl", `${first}\n{"drop":2}\n{"keep":3}\n`);
  assert.ok(!readFileSync(file).subarray(0, CHUNK).includes(0x0a),
    "the first chunk must contain no line terminator, or the line never spans a boundary");
  const lengths = [];
  const seen = [];
  eachRecord(
    file,
    (r) => { seen.push(typeof r.keep === "string" ? r.keep.length : r.keep); },
    { lineFilter: (line) => { lengths.push(line.length); return line.includes('"keep"'); } },
  );
  assert.deepEqual(lengths, [first.length, '{"drop":2}'.length, '{"keep":3}'.length],
    "the filter must see each complete line, never a chunk-sized fragment");
  assert.deepEqual(seen, [70000, 3]);
});

test("eachRecord does not call the lineFilter for a blank line", () => {
  const file = write("s.jsonl", `{"keep":1}\n\n   \n{"keep":2}\n`);
  let calls = 0;
  eachRecord(file, () => {}, { lineFilter: () => { calls += 1; return true; } });
  assert.equal(calls, 2);
});

test("eachRecord reassembles a multi-byte character split across a chunk boundary", () => {
  // The character has to START on the last byte of a chunk: one that merely sits somewhere in the
  // second chunk is decoded whole even by a per-chunk buf.toString("utf8"), which is the defect
  // this test exists to catch. So the padding runs to one byte short of a 64KB boundary, leaving
  // the 3-byte "€" split 1 + 2 across it.
  //
  // The two constants below are deliberately NOT one constant. The pad is built from the fixture's
  // own pinned 64KB, and only the assertion consults the reader's CHUNK — so a change to CHUNK
  // breaks this test loudly and a human re-derives the fixture. Deriving the pad from the import
  // instead would make the fixture re-adapt to any new chunk size and assert nothing: that was the
  // tautology removed here earlier. Do not "simplify" the duplication away.
  const FIXTURE_CHUNK = 64 * 1024;
  assert.equal(CHUNK, FIXTURE_CHUNK,
    "the reader's chunk size moved: this fixture pads to a 64KB boundary, so at any other size the € " +
    "lands wholly inside one chunk and nothing here decodes across a boundary any more");
  const open = `{"s":"`;
  const pad = "a".repeat(FIXTURE_CHUNK - 1 - Buffer.byteLength(open));
  const file = write("s.jsonl", `${open}${pad}€"}\n`);
  // The straddle measured on the bytes on disk, not restated from the arithmetic that built them:
  // decoding the reader's first chunk alone has to end in a replacement character.
  assert.ok(readFileSync(file).subarray(0, CHUNK).toString("utf8").endsWith("\uFFFD"),
    "the first chunk must end mid-character, or the read below never crosses one");
  let value = null;
  eachRecord(file, (r) => { value = r.s; });
  assert.equal(value, `${pad}€`, "a decoder that splits UTF-8 mid-character corrupts the string");
});

test("eachRecord parses a final line with no trailing newline", () => {
  const file = write("s.jsonl", `{"a":1}\n{"a":2}`);
  const seen = [];
  const out = eachRecord(file, (r) => { seen.push(r.a); });
  assert.deepEqual(seen, [1, 2]);
  assert.equal(out.records, 2);
});

test("eachRecord returns zeros for an empty file and for a missing file", () => {
  const empty = write("s.jsonl", "");
  assert.deepEqual(eachRecord(empty, () => {}), { records: 0, bytes: 0, stopped: false });
  const missing = join(makeTempDir("jsonl-test-"), "nope.jsonl");
  assert.deepEqual(eachRecord(missing, () => {}), { records: 0, bytes: 0, stopped: false });
});

test("eachRecord skips a malformed line instead of throwing, matching readRecords", () => {
  const file = write("s.jsonl", `{"a":1}\nnot json\n{"a":2}\n`);
  const seen = [];
  const out = eachRecord(file, (r) => { seen.push(r.a); });
  assert.deepEqual(seen, [1, 2]);
  assert.equal(out.records, 2);
});

test("onChunk receives decoded text so a caller can hash without holding the file", () => {
  const text = `{"a":1}\n{"a":2}\n`;
  const file = write("s.jsonl", text);
  const chunks = [];
  eachRecord(file, () => {}, { onChunk: (chunk) => chunks.push(chunk) });
  assert.ok(chunks.every((c) => typeof c === "string"),
    "a Buffer view into the reader's reused read buffer would alias and be overwritten");
  assert.equal(chunks.join(""), text, "concatenated chunks must equal the file's decoded text");
});

test("hashing onChunk output matches hashing the whole file, including invalid UTF-8", () => {
  const dir = makeTempDir("jsonl-test-");
  const file = join(dir, "s.jsonl");
  // A lone 0xFF byte is not valid UTF-8: readFileSync(file, "utf8") replaces it with U+FFFD, and
  // the streaming decoder must land on the same text or every sliceId for such a transcript moves.
  writeFileSync(file, Buffer.concat([Buffer.from(`{"a":1}\n`), Buffer.from([0xff]), Buffer.from("\n")]));
  const streamed = createHash("sha256");
  eachRecord(file, () => {}, { onChunk: (chunk) => streamed.update(chunk) });
  assert.equal(
    streamed.digest("hex"),
    createHash("sha256").update(readFileSync(file, "utf8")).digest("hex"),
    "hashing raw bytes instead of decoded text changes the digest, and with it sliceId, for any non-UTF-8 transcript",
  );
});

test("readRecords still returns every record, now through the streaming reader", () => {
  const file = write("s.jsonl", `{"a":1}\nnot json\n{"a":2}`);
  assert.deepEqual(readRecords(file).map((r) => r.a), [1, 2],
    "the delegation must keep readRecords' skip-malformed and no-trailing-newline tolerance");
  assert.deepEqual(readRecords(join(makeTempDir("jsonl-test-"), "nope.jsonl")), [],
    "a missing transcript is an empty session, not a throw");
});

test("lastRecord returns the last record pick accepts, reading backward across chunk boundaries", () => {
  const file = join(makeTempDir("jsonl-last-"), "t.jsonl");
  const rows = Array.from({ length: 50 }, (_, i) => JSON.stringify({ i, pad: "é".repeat(i % 7), keep: i % 10 === 3 }));
  writeFileSync(file, rows.join("\n") + "\n");
  for (const chunkBytes of [7, 64, 1000, CHUNK]) assert.equal(lastRecord(file, (r) => (r.keep ? r.i : null), { chunkBytes }), 43, `chunk ${chunkBytes}`);
  assert.equal(lastRecord(file, (r) => (r.i === 0 ? "first" : null), { chunkBytes: 7 }), "first", "the file's first line is read whole");
});

test("lastRecord skips a torn trailing line and an unparseable one, and is null with no match, no file, or past its cap", () => {
  const dir = makeTempDir("jsonl-last-");
  const file = join(dir, "t.jsonl");
  writeFileSync(file, `${JSON.stringify({ ok: 1 })}\nnot json\n${JSON.stringify({ ok: 2 })}\n{"ok": 3, "torn`);
  assert.equal(lastRecord(file, (r) => r.ok ?? null, { chunkBytes: 5 }), 2);
  assert.equal(lastRecord(file, () => null), null);
  assert.equal(lastRecord(join(dir, "absent.jsonl"), () => 1), null);
  const big = join(dir, "big.jsonl");
  writeFileSync(big, JSON.stringify({ ok: "early" }) + "\n" + "x".repeat(4096) + "\n");
  assert.equal(lastRecord(big, (r) => r.ok ?? null, { chunkBytes: 512, capBytes: 1024 }), null, "gave up before reaching the match");
  assert.equal(lastRecord(big, (r) => r.ok ?? null, { chunkBytes: 512 }), "early");
});

test("eachRecord hands on only plain objects: a null, scalar or array line is no record", () => {
  const file = write("s.jsonl", `{"a":1}\nnull\n7\n"text"\n[{"a":9}]\n{"a":2}\n`);
  const seen = [];
  const out = eachRecord(file, (r) => { seen.push(r?.a); });
  assert.deepEqual(seen, [1, 2]);
  assert.equal(out.records, 2);
});

test("onDamaged gets a damaged line's number, blank and filtered lines counted, and reading goes on unless it throws", () => {
  const file = write("s.jsonl", `{"a":1}\n\n{torn\nskip {this\n{"a":2}\n{"a":3, "to`);
  const damaged = [];
  const rows = allRecords(file, { lineFilter: (line) => !line.startsWith("skip"), onDamaged: (line, error) => damaged.push([line, error.name]) });
  assert.deepEqual(rows, [{ a: 1 }, { a: 2 }]);
  assert.deepEqual(damaged, [[3, "SyntaxError"], [6, "SyntaxError"]]);
  assert.throws(() => allRecords(file, { onDamaged: (line, error) => { throw new Error(`line ${line}: ${error.message}`); } }), /^Error: line 3: /);
});

test("a missing file is an empty one unless the caller says it must exist", () => {
  const missing = join(makeTempDir("jsonl-test-"), "nope.jsonl");
  assert.deepEqual(allRecords(missing), []);
  assert.throws(() => allRecords(missing, { mustExist: true }), { code: "ENOENT" });
});
