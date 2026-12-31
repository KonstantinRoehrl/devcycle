// src/core/claude/transcripts.mjs: the text of a message and the sidecar beside an agent's transcript.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { agentSidecar, agentTranscript, contentText, textBlocks, transcriptOfSidecar } from "../../src/core/claude/transcripts.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";

const BLOCKS = [{ type: "text", text: "one" }, null, { type: "tool_use", id: "t1", text: "no" }, { type: "text" }, { type: "text", text: "two" }];

test("a message's text is its string or its text blocks, joined by what the caller names", () => {
  assert.deepEqual(textBlocks("plain"), ["plain"]);
  assert.deepEqual(textBlocks(BLOCKS), ["one", "two"]);
  for (const none of [undefined, null, { type: "text", text: "x" }]) assert.deepEqual(textBlocks(none), []);
  assert.equal(contentText(BLOCKS, "\n"), "one\ntwo");
  assert.equal(contentText(BLOCKS, ""), "onetwo");
});

test("an agent's sidecar is found from its transcript and back, and a missing or torn one reads as null", () => {
  const transcript = agentTranscript(makeTempDir("transcripts-"), "s1", "a1");
  const sidecar = transcript.replace(/jsonl$/, "meta.json");
  mkdirSync(dirname(transcript), { recursive: true });
  assert.equal(agentSidecar(transcript), null);
  writeFileSync(sidecar, '{"agentType":"devc');
  assert.equal(agentSidecar(transcript), null);
  writeFileSync(sidecar, '{"agentType":"devcycle:implementer"}');
  assert.deepEqual(agentSidecar(transcript), { agentType: "devcycle:implementer" });
  assert.equal(transcriptOfSidecar(basename(sidecar)), basename(transcript));
  assert.equal(transcriptOfSidecar(basename(transcript)), null);
});
