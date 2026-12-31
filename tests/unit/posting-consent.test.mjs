// Posting to GitHub asks once (#869): one question shows the screened text and its target, a second one
// in the same call covers closing threads, and nothing is asked again after it.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sectionText } from "../../scripts/md-sections.mjs";

const read = (path) => readFileSync(join(process.cwd(), path), "utf8");
const flat = (text) => (text ?? "").replace(/\s+/g, " ");
const contract = flat(sectionText(read("references/review-comments.md"), "the-reply-posting-contract"));

const ASKS = {
  "playbooks/writing-issues.md": flat(sectionText(read("playbooks/writing-issues.md"), "confirm-then-file")),
  "playbooks/profiling-sessions.md": flat(sectionText(read("playbooks/profiling-sessions.md"), "actionability-optional")),
  "playbooks/writing-the-findings-document.md": flat(read("playbooks/writing-the-findings-document.md")),
  "references/review-comments.md": contract,
};

test("each posting path offers post, keep unposted and change in one question, over the text and its target", () => {
  for (const [file, text] of Object.entries(ASKS)) {
    assert.match(text, /\*\*Post (?:it|all)\*\* · \*\*Right, but do not post\*\* · \*\*Change it\*\*/, file);
    // Bound to the sentence that shows the draft: the word alone also occurs in commands and other steps.
    assert.match(text, /screened (?:text|draft|inline comments)[^.]*\btarget\b/, `${file} names no target in what it shows`);
  }
});

test("no posting text asks for a second approval of the same post", () => {
  const second = /two gates|Gate [123]|(?:first|second|third) gate|both gates|two confirmations|ask(?:s|ed)? separately/i;
  for (const file of [...Object.keys(ASKS), "playbooks/receiving-review.md", "docs/playbooks/receiving-review/README.md", "docs/routing.md"])
    assert.doesNotMatch(flat(read(file)), second, file);
});

test("closing threads is asked in the same call, and a thread closes only after its own reply was posted", () => {
  assert.match(contract, /second question in the same call names each thread/);
  assert.match(contract, /closes only after its own reply was posted/);
  assert.match(contract, /left out, screened out or failed to post leaves its thread open/);
  const step = sectionText(read("playbooks/receiving-review.md"), "batched-posting") ?? "";
  const reply = step.indexOf('pr-review-post.mjs" reply');
  assert.ok(reply !== -1 && reply < step.indexOf('pr-review-post.mjs" resolve'), "the playbook closes threads before it posts replies");
});
