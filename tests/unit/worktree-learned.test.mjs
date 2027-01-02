import { test } from "node:test";
import assert from "node:assert/strict";
import { truncateSync } from "node:fs";
import { basename } from "node:path";
import { writeInto } from "./helpers.mjs";
import { checkpoint, fixture, session } from "./close-worktrees-fixture.mjs";
import { learnedState, savedArchives } from "../../src/worktree/worktree-learned.mjs";

test("a session written after the checkpoint is not learned, one before it is", () => {
  const f = fixture();
  for (const n of ["old", "new", "empty"]) f.add(n);
  session(f, "old", "s1", "2026-12-20T10:00:00Z");
  session(f, "new", "s2", "2026-12-20T10:00:00Z");
  session(f, "new", "s3", "2026-12-28T10:00:00Z");
  const state = () => [...learnedState({ source: f.repo, paths: ["old", "new", "empty"].map(f.at), env: f.env }).values()].map((s) => [s.state, s.sessions]);
  assert.deepEqual(state(), [["not known", 1], ["not known", 2], ["no sessions", 0]]);
  checkpoint(f, "2026-12-26T16:00:00Z");
  writeInto(f.repo, ".devcycle/distilling-state.md", "- last-run: 2026-12-30T00:00:00Z\n");
  assert.deepEqual(state(), [["yes", 0], ["no", 1], ["no sessions", 0]]);
});

test("a session too large for learn counts as not learned", () => {
  const f = fixture();
  f.add("a");
  checkpoint(f, "2026-12-26T16:00:00Z");
  truncateSync(session(f, "a", "big", "2026-12-28T10:00:00Z"), 51 * 1024 * 1024);
  assert.equal(learnedState({ source: f.repo, paths: [f.at("a")], env: f.env }).get(f.at("a")).state, "no");
});

test("without a projects folder that can be read, learned is not known", () => {
  const f = fixture();
  f.add("a");
  assert.equal(learnedState({ source: f.repo, paths: [f.at("a")], env: { ...f.env, CLAUDE_CONFIG_DIR: f.at("nowhere") } }).get(f.at("a")).state, "not known");
});

test("an archive is offered once a learn run started after it was saved, an older kind never", () => {
  const f = fixture();
  const base = ".devcycle/worktree-archive-2026-12-25-a";
  writeInto(f.repo, `${base}.tar.gz`, "x");
  writeInto(f.repo, `${base}.json`, JSON.stringify({ version: 1, savedAt: "2026-12-25T10:00:00.000Z", unread: ["new.txt"] }));
  writeInto(f.repo, ".devcycle/worktree-archive-2026-12-24-b.tar.gz", "yy");
  const offered = () => savedArchives({ source: f.repo }).filter((a) => a.learned).map((a) => [basename(a.file), a.unread]);
  assert.equal(savedArchives({ source: f.repo }).length, 2);
  assert.deepEqual(offered(), []);
  checkpoint(f, "2026-12-25T09:00:00Z");
  assert.deepEqual(offered(), []);
  checkpoint(f, "2026-12-26T16:00:00Z");
  assert.deepEqual(offered(), [["worktree-archive-2026-12-25-a.tar.gz", ["new.txt"]]]);
});
