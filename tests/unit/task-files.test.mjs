import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeFileToken,
  expandBraces,
  extractFiles,
  parseFileList,
  taskBlocks,
  taskFileMap,
  proofPaths,
  parseDispatchMap,
  filesFieldValue,
  gateCommand,
  conventionCommand,
  verificationGate,
  verificationGateField,
  createdFiles,
  testFiles,
  modifiedFiles,
  isTestPath,
  fencedBlocks,
  lineFences,
  planTaskFacts,
  taskTestCommand,
  TEST_PATH_SUFFIXES,
} from "../../scripts/task-files.mjs";

test("normalizeFileToken strips ranges, backticks, and rejects non-paths", () => {
  assert.equal(normalizeFileToken("`scripts/a.mjs:12-20`"), "scripts/a.mjs");
  assert.equal(normalizeFileToken("Modify"), null);
  assert.equal(normalizeFileToken("-"), null);
  assert.equal(normalizeFileToken("prose"), null);
  assert.equal(normalizeFileToken("a.mjs"), "a.mjs");
});

test("normalizeFileToken strips a sentence-final period, so a period-terminated declaration is one file", () => {
  // A prose declaration ends its clause: "Modify `scripts/a.mjs`. Test: ...". Keeping that
  // trailing period made the same file read as two different tokens, and wave-disjointness --
  // which keys its owners Map on the exact string -- printed ok on a genuine same-wave collision.
  assert.equal(normalizeFileToken("`scripts/a.mjs`."), "scripts/a.mjs");
  assert.equal(normalizeFileToken("`README.md`."), "README.md");
  assert.equal(normalizeFileToken("a/b.mjs."), "a/b.mjs");
  // The surrounding token rules are unchanged by that one character.
  assert.equal(normalizeFileToken("scripts/a.mjs"), "scripts/a.mjs");
  assert.equal(normalizeFileToken("docs/x.md,"), "docs/x.md");
  assert.equal(normalizeFileToken("scripts/a.mjs:12-40"), "scripts/a.mjs");
  assert.equal(normalizeFileToken("..."), null);
  assert.equal(normalizeFileToken("Dockerfile"), null);
});

test("extractFiles pulls path tokens out of a Files block", () => {
  const block = "- Create: `scripts/x.mjs`\n- Modify: `refs/y.md:3-9` (a note)\n";
  assert.deepEqual([...extractFiles(block)].sort(), ["refs/y.md", "scripts/x.mjs"]);
});

test("parseFileList normalizes a CSV --files argument", () => {
  assert.deepEqual(parseFileList("scripts/a.mjs:1-9, `b/c.md` , Modify"), ["scripts/a.mjs", "b/c.md"]);
});

test("parseFileList keeps a top-level extensionless file the caller explicitly named", () => {
  // The --files CSV is caller-asserted: these ARE files, so the path-shape gate must not drop
  // Dockerfile/Makefile/LICENSE, or their lessons are silently withheld.
  assert.deepEqual(parseFileList("Dockerfile"), ["Dockerfile"]);
  assert.deepEqual(parseFileList("Dockerfile, Makefile, scripts/a.mjs"),
    ["Dockerfile", "Makefile", "scripts/a.mjs"]);
  // Labels and bare dashes are still dropped even on the trusted path.
  assert.deepEqual(parseFileList("Modify, -, LICENSE"), ["LICENSE"]);
});

test("extractFiles still rejects a bare extensionless token as prose (the asymmetry the fix preserves)", () => {
  // The **Files:**-block parse path stays strict: an extensionless word with no slash reads as
  // surrounding prose, so wave-disjointness parity is unchanged.
  assert.deepEqual([...extractFiles("Dockerfile is the build entrypoint")], []);
});

const PLAN = [
  "### Task 1: First",
  "",
  "**Files:**",
  "- Modify: `scripts/a.mjs`",
  "",
  "**Evidence:** red-green",
  "",
  "### Task 2: Second",
  "",
  "**Files:**",
  "- Modify: `scripts/b.mjs`",
  "",
  "## Dispatch Map",
  "- Wave 1: Task 1, Task 2 (file-disjoint)",
  "- Wave 2: Task 3 (needs Task 1 and Task 2)",
  "",
].join("\n");

test("taskBlocks numbers each block and slices to the next heading", () => {
  const blocks = taskBlocks(PLAN);
  assert.deepEqual(blocks.map((b) => b.num), [1, 2]);
  assert.ok(blocks[0].text.includes("scripts/a.mjs"));
  assert.ok(!blocks[0].text.includes("scripts/b.mjs"), "block 1 must stop at the next heading");
});

test("taskFileMap maps each task number to its declared files", () => {
  const map = taskFileMap(PLAN);
  assert.deepEqual([...map.get(1)], ["scripts/a.mjs"]);
  assert.deepEqual([...map.get(2)], ["scripts/b.mjs"]);
});

test("parseDispatchMap reads only the text before the first paren", () => {
  const waves = parseDispatchMap(PLAN);
  assert.deepEqual(waves.get(1), [1, 2]);
  assert.deepEqual(waves.get(3), undefined);
  assert.deepEqual(waves.get(2), [3], "a dependency parenthetical is not a wave assignment");
});

test("parseDispatchMap returns null when no Dispatch Map heading exists", () => {
  assert.equal(parseDispatchMap("### Task 1: Only\n"), null);
});

// #728: a plan about devcycle quotes the heading before its real map.
const REAL_MAP = "## Dispatch Map\n\n- Wave 1: Task 1\n- Wave 2: Task 2 (needs Task 1)\n- Wave 3: Task 3 (needs Task 2)\n";
const quotedMaps = {
  "in prose": "The plan ends with `## Dispatch Map`:\n\n- Wave 4: Task 9\n\n",
  "on a line of its own": "## Dispatch Map\n\n- Wave 4: Task 9\n\n",
  "in a code fence": "```markdown\n## Dispatch Map\n\n- Wave 4: Task 9\n```\n\n",
};
for (const [where, quote] of Object.entries(quotedMaps))
  test(`parseDispatchMap ignores a Dispatch Map heading quoted ${where} before the real one`, () => {
    assert.deepEqual([...parseDispatchMap(quote + REAL_MAP)], [[1, [1]], [2, [2]], [3, [3]]]);
  });

test("parseDispatchMap ignores a fenced heading after the real map, and is null when every heading is fenced", () => {
  const fenced = "```markdown\n## Dispatch Map\n\n- Wave 4: Task 9\n```\n";
  assert.deepEqual([...parseDispatchMap(`${REAL_MAP}\n${fenced}`).keys()], [1, 2, 3]);
  assert.equal(parseDispatchMap(fenced), null);
});

test("parseDispatchMap accepts a heading that carries a suffix", () => {
  assert.deepEqual([...parseDispatchMap(REAL_MAP.replace("Dispatch Map", "Dispatch Map (3 waves)")).keys()], [1, 2, 3]);
});

test("parseDispatchMap finds the heading in a plan with CRLF line endings", () => {
  assert.deepEqual([...parseDispatchMap(REAL_MAP.replaceAll("\n", "\r\n")).keys()], [1, 2, 3]);
});

test("taskBlocks returns an empty array for a document with no task headings", () => {
  assert.deepEqual(taskBlocks("# Not a plan\n\nProse only.\n"), []);
});

// A plan writes the same declaration two ways: the value on the line after the label (block form)
// and the value on the label's own line (inline form). One grammar owns both, so neither may
// parse to a different file set than the other.
const INLINE_PLAN = [
  "### Task 1: First",
  "",
  "**Files:** Modify `scripts/a.mjs`, Test: `tests/unit/a.test.mjs`",
  "",
  "**Evidence:** red-green",
  "",
  "## Dispatch Map",
  "- Wave 1: Task 1",
  "",
].join("\n");

test("taskFileMap reads a Files field whose value starts on the label's own line", () => {
  const files = taskFileMap(INLINE_PLAN).get(1) ?? new Set();
  assert.deepEqual([...files].sort(), ["scripts/a.mjs", "tests/unit/a.test.mjs"]);
});

test("the inline and block forms of one declaration parse to the same file set", () => {
  const decl = "Modify `scripts/a.mjs`. Test: `tests/unit/a.test.mjs`";
  const inline = `### Task 1: T\n**Files:** ${decl}\n\n**Evidence:** red-green\n`;
  const block = `### Task 1: T\n**Files:**\n${decl}\n\n**Evidence:** red-green\n`;
  // The exact set, not just "equal and non-empty": both forms mangling the period-terminated
  // token identically satisfied that weaker pair of assertions while the parse was wrong.
  const expected = ["scripts/a.mjs", "tests/unit/a.test.mjs"];
  assert.deepEqual([...(taskFileMap(inline).get(1) ?? new Set())].sort(), expected);
  assert.deepEqual([...(taskFileMap(block).get(1) ?? new Set())].sort(), expected);
});

test("filesFieldValue tells an absent Files field apart from an empty one", () => {
  assert.equal(filesFieldValue("### Task 1: T\n**Interfaces:** none\n"), null);
  assert.equal(filesFieldValue("### Task 1: T\n**Files:**\n**Interfaces:** none\n"), "");
  assert.equal(filesFieldValue("### Task 1: T\n**Files:** `a.mjs`\n"), "`a.mjs`");
});

test("the Files field ends at the next bolded field, the next task heading, or end of input", () => {
  assert.equal(filesFieldValue("**Files:** `a.mjs`\n**Interfaces:** none\n"), "`a.mjs`");
  assert.equal(filesFieldValue("**Files:** `a.mjs`\n### Task 2: Next\n**Files:** `b.mjs`\n"), "`a.mjs`");
  assert.equal(filesFieldValue("**Files:** `a.mjs`\n"), "`a.mjs`");
});

test("filesFieldValue reads the declaration at line start, not a mid-line mention of the label", () => {
  // A task whose prose quotes the label before its real field used to parse the prose: an empty
  // file set and two silent plan gates, while brief-completeness reported the field present.
  const block = [
    "### Task 1: T",
    "The dispatch brief's **Files:** list is authoritative for `docs/wrong.md`.",
    "",
    "**Files:** Modify `scripts/right.mjs`",
    "",
  ].join("\n");
  assert.equal(filesFieldValue(block), "Modify `scripts/right.mjs`");
  assert.equal(filesFieldValue("### Task 1: T\nSee the **Files:** field convention.\n"), null);
  // Both accepted forms of a real declaration still parse.
  assert.equal(filesFieldValue("**Files:** `a.mjs`\n"), "`a.mjs`");
  assert.equal(filesFieldValue("### Task 1: T\n**Files:**\n- Modify: `a.mjs`\n"), "- Modify: `a.mjs`");
});

test("a task with no Files field at all is absent from the map, so the gates can still hard-fail", () => {
  const noFiles = "### Task 1: T\n**Interfaces:** none\n\n## Dispatch Map\n- Wave 1: Task 1\n";
  assert.equal(taskFileMap(noFiles).size, 0);
});

test("a trailing period comes off a path-shaped token and stays on a prose abbreviation", () => {
  // The period strip exists so "Modify `scripts/a.mjs`." is the same token as its bare twin. Run
  // unconditionally it also rewrites prose: "e.g." became "e.g", which the extension gate then
  // accepted, so two tasks that merely both wrote "e.g." collided on a file that does not exist.
  const table = [
    ["`scripts/a.mjs`.", "scripts/a.mjs"],
    ["`README.md`.", "README.md"],
    ["a/b.mjs.", "a/b.mjs"],
    ["scripts/a.mjs:12-40.", "scripts/a.mjs"],
    ["scripts/a.mjs", "scripts/a.mjs"],
    ["docs/x.md,", "docs/x.md"],
    ["./x.mjs", "./x.mjs"],
    ["../rel/p.mjs", "../rel/p.mjs"],
    ["a.b.c.mjs", "a.b.c.mjs"],
    ["e.g.", null],
    ["i.e.", null],
    ["Node.js.", null],
    ["0.5.", null],
    ["etc.", null],
    ["...", null],
    ["..", null],
    // A bare extensionless basename stays prose on this path (F55, owned by C9).
    ["Dockerfile", null],
    ["Makefile", null],
  ];
  for (const [raw, expected] of table) {
    assert.equal(normalizeFileToken(raw), expected, `normalizeFileToken(${JSON.stringify(raw)})`);
  }
});

test("extractFiles reads the declaration in a Files block and none of the prose around it", () => {
  const block = "Modify `scripts/a.mjs` -- the loader, e.g. the cache band. Node.js. 0.5. etc.";
  assert.deepEqual([...extractFiles(block)], ["scripts/a.mjs"]);
});

test("the trusted path drops a trailing period the caller typed, so the lesson still matches", () => {
  // --files is caller-asserted: every token IS a file, so a sentence-final period is never part of
  // the name. Keeping it made matchLessons -- exact string or glob -- miss a lesson recorded
  // against CHANGELOG.md, and the brief reported "**Lessons:** none".
  assert.deepEqual(parseFileList("CHANGELOG.md."), ["CHANGELOG.md"]);
  assert.deepEqual(parseFileList("Dockerfile."), ["Dockerfile"]);
  assert.deepEqual(parseFileList("scripts/a.mjs., CHANGELOG.md."), ["scripts/a.mjs", "CHANGELOG.md"]);
  // Tokens that are nothing but punctuation still drop out rather than becoming "".
  assert.deepEqual(parseFileList("..., .."), []);
  // The untrusted path keeps its prose gate unchanged: that is what stops "e.g." becoming a
  // phantom file, and it is why a bare "CHANGELOG.md." there stays prose while the same token
  // announced as a path does not.
  assert.equal(normalizeFileToken("CHANGELOG.md."), null);
  assert.equal(normalizeFileToken("`CHANGELOG.md`."), "CHANGELOG.md");
  assert.equal(normalizeFileToken("docs/CHANGELOG.md."), "docs/CHANGELOG.md");
  assert.equal(normalizeFileToken("e.g."), null);
  assert.equal(normalizeFileToken("Node.js."), null);
});

const GATE = "node scripts/validate.mjs && node --test tests/unit/*.test.mjs";
const GATED_PLAN = [
  "# P Implementation Plan", "",
  `**Verification gate:** \`${GATE}\``,
  "## Global Constraints", "- none", "",
  "### Task 1: Code", "**Files:**", "- Modify: src/a.mjs", "**Evidence:** red-green", "**Quality constraints:** none", "",
  "### Task 2: Refactor", "**Files:**", "- Modify: src/b.mjs", "**Evidence:** green-green (behavior-preserving)", "**Quality constraints:** none", "",
  "### Task 3: Docs", "**Files:**", "- Modify: README.md", "**Evidence:** convention (`node scripts/validate.mjs`)", "**Quality constraints:** none", "",
  "### Task 4: Bare docs", "**Files:**", "- Modify: docs/a.md", "**Evidence:** convention (node scripts/validate.mjs)", "**Quality constraints:** none", "",
  "### Task 5: Procedure", "**Files:**", "- Modify: docs/b.md", "**Evidence:** convention (`node a.mjs` then `node b.mjs`)", "**Quality constraints:** none", "",
  "### Task 6: Capture recipe", "**Files:**", "- Modify: docs/c.md", "**Evidence:** convention (`{ node scripts/validate.mjs; } > .devcycle/evidence/6-after.txt 2>&1`)", "**Quality constraints:** none", "",
  "### Task 7: Prose", "**Files:**", "- Modify: docs/d.md", "**Evidence:** convention (whole-gate green-before/green-after)", "**Quality constraints:** none", "",
  "## Dispatch Map", "", "- Wave 1: Task 1, Task 2, Task 3, Task 4, Task 5, Task 6, Task 7", "",
].join("\n");
const ungated = (text) => text.replace(/^\*\*Verification gate:\*\*.*\n/m, "");

test("gateCommand: a test-class task's gate is the plan header's Verification gate, alongside the task's class", () => {
  assert.deepEqual(gateCommand(GATED_PLAN, 1), { cmd: GATE, source: "plan-gate", evidenceClass: "red-green" });
  assert.deepEqual(gateCommand(GATED_PLAN, 2), { cmd: GATE, source: "plan-gate", evidenceClass: "green-green" });
});

test("gateCommand: a convention task's gate is its one-code-span parenthetical, and it carries the plan's header gate", () => {
  assert.deepEqual(gateCommand(GATED_PLAN, 3), { cmd: "node scripts/validate.mjs", source: "convention", evidenceClass: "convention", planGate: GATE });
  assert.deepEqual(gateCommand(ungated(GATED_PLAN), 3), { cmd: "node scripts/validate.mjs", source: "convention", evidenceClass: "convention", planGate: null });
});

test("gateCommand: null for a parenthetical that is not one runnable code span, an unknown task, or a test-class task in an ungated plan", () => {
  for (const task of [4, 5, 6, 7]) assert.equal(gateCommand(GATED_PLAN, task), null, `Task ${task}`);
  assert.equal(gateCommand(GATED_PLAN, 9), null);
  assert.equal(gateCommand(ungated(GATED_PLAN), 1), null);
});

test("conventionCommand: only exactly one code span that is no capture recipe is a command", () => {
  assert.equal(conventionCommand("convention (`npm run lint`)"), "npm run lint");
  assert.equal(conventionCommand("convention (whole-gate green-before/green-after)"), null);
  assert.equal(conventionCommand("convention (node scripts/validate.mjs)"), null);
  assert.equal(conventionCommand("convention (`a` then `b`)"), null);
  assert.equal(conventionCommand("convention (`npm test > .devcycle/evidence/9-after.txt 2>&1`)"), null);
  assert.equal(conventionCommand("convention"), null);
});

test("the Verification gate is read from the header line only, never from a task block or a following section", () => {
  assert.equal(verificationGateField(GATED_PLAN), `\`${GATE}\``);
  assert.equal(verificationGate(GATED_PLAN), GATE);
  const inTask = ungated(GATED_PLAN).replace("**Quality constraints:** none\n", "**Quality constraints:** none\n**Verification gate:** `npm test`\n");
  assert.equal(verificationGateField(inTask), null);
  const twoSpans = GATED_PLAN.replace(`\`${GATE}\``, "`npm test` and `npm run lint`");
  assert.equal(verificationGateField(twoSpans), "`npm test` and `npm run lint`");
  assert.equal(verificationGate(twoSpans), null);
});

test("expandBraces expands a comma group the way bash does and leaves every other brace literal", () => {
  assert.deepEqual(expandBraces("src/lib/{a,b}.ts"), ["src/lib/a.ts", "src/lib/b.ts"]);
  assert.deepEqual(expandBraces("a/{b,c}/{d,e}.mjs"), ["a/b/d.mjs", "a/b/e.mjs", "a/c/d.mjs", "a/c/e.mjs"]);
  assert.deepEqual(expandBraces("a/{b,c/{d,e}}.mjs"), ["a/b.mjs", "a/c/d.mjs", "a/c/e.mjs"]);
  // Code-span backticks and punctuation around the group survive, for normalizeFileToken to strip.
  assert.deepEqual(expandBraces("`dir/{a,b}.mjs`."), ["`dir/a.mjs`.", "`dir/b.mjs`."]);
  // No top-level comma, or no closing brace: not a list, so the text is returned as written.
  for (const literal of ["{a}.mjs", "${CLAUDE_PLUGIN_ROOT}/x.md", "s/{1..3}.md", "s/{a,b.md"]) {
    assert.deepEqual(expandBraces(literal), [literal], literal);
  }
});

test("extractFiles expands a brace list into every path it declares", () => {
  // task-commit stages only the paths in the map, so the unexpanded pattern committed nothing.
  assert.deepEqual([...extractFiles("- Create: `src/lib/{a,b}.ts`")], ["src/lib/a.ts", "src/lib/b.ts"]);
  assert.deepEqual([...extractFiles("- Modify: `a/{b,c}/{d,e}.mjs`.")],
    ["a/b/d.mjs", "a/b/e.mjs", "a/c/d.mjs", "a/c/e.mjs"]);
  assert.deepEqual([...extractFiles("- Modify: a/{b,c/{d,e}}.mjs")], ["a/b.mjs", "a/c/d.mjs", "a/c/e.mjs"]);
  // A group with no comma stays literal, and a path still holding a brace is no repo path.
  assert.deepEqual([...extractFiles("- Modify: `${CLAUDE_PLUGIN_ROOT}/x.md`, `src/{a}.ts`")], []);
});

test("extractFiles rejects prose that merely contains a slash, keeping the real path beside it", () => {
  // blast-radius-check greps the repo for every declared file's basename, so `step/row` reported
  // every file mentioning "row" as a referencer.
  assert.deepEqual([...extractFiles("- Modify: `scripts/a.mjs` (adds the step/row column)")], ["scripts/a.mjs"]);
  for (const prose of ["Keep/Drop", "9a/9b", "#!/usr/bin/env", "/10", "//", "`repoShape`/`issueBody`"]) {
    assert.deepEqual([...extractFiles(`- Modify: \`scripts/a.mjs\` -- see ${prose} here`)], ["scripts/a.mjs"], prose);
  }
  // An identifier in a code span is no file either, or sibling tasks would collide on `main`.
  assert.deepEqual([...extractFiles("- Modify: `scripts/a.mjs` -- exports `main` and `parseArgs`.")], ["scripts/a.mjs"]);
});

test("an extensionless path survives right after its label or as a code span, and nowhere else", () => {
  assert.deepEqual([...extractFiles("- Modify: bin/run-app")], ["bin/run-app"]);
  assert.deepEqual([...extractFiles("- Create: commands/, skills/")], ["commands/", "skills/"]);
  assert.deepEqual([...extractFiles("- Create: {commands,skills}/")], ["commands/", "skills/"]);
  assert.deepEqual([...extractFiles("- Modify: `scripts/a.mjs` (and `bin/run-app`, its caller)")],
    ["scripts/a.mjs", "bin/run-app"]);
  assert.deepEqual([...extractFiles("- Modify: `scripts/a.mjs` (under `docs/superpowers/`; untracked)")],
    ["scripts/a.mjs", "docs/superpowers/"]);
  // Bare in trailing prose it reads exactly like step/row, so it is not a declaration.
  assert.deepEqual([...extractFiles("- Modify: `scripts/a.mjs` (and bin/run-app)")], ["scripts/a.mjs"]);
});

test("target-repo path characters survive: brackets, dollar signs and plus signs", () => {
  assert.deepEqual([...extractFiles("- Create: `app/[slug]/page.tsx`, `routes/$id.tsx`, `src/[id]/+page.svelte`")],
    ["app/[slug]/page.tsx", "routes/$id.tsx", "src/[id]/+page.svelte"]);
});

test("a line anchor of any shape comes off the path, on both paths", () => {
  assert.deepEqual([...extractFiles("- Modify: `scripts/doctor.mjs:565`, `scripts/wave-disjointness-check.mjs:24,31-43`")],
    ["scripts/doctor.mjs", "scripts/wave-disjointness-check.mjs"]);
  assert.equal(normalizeFileToken("scripts/a.mjs:7", { trusted: true }), "scripts/a.mjs");
});

test("parseFileList splits only on commas outside a brace list, then expands it", () => {
  assert.deepEqual(parseFileList("src/{a,b}.ts, c.md"), ["src/a.ts", "src/b.ts", "c.md"]);
});

test("an omitted declared option judges a token by the declaration-position gate, the denylist still applying", () => {
  // blast-radius-check normalizes an override capture with no options: a token the author named on
  // purpose, so `bin/run-app` is a path there even though extractFiles calls it prose in
  // trailing text.
  assert.equal(normalizeFileToken("bin/run-app"), "bin/run-app");
  assert.equal(normalizeFileToken("commands/"), "commands/");
  assert.equal(normalizeFileToken("bin/run-app", { declared: false }), null);
  assert.equal(normalizeFileToken("prose"), null);
  for (const notAPath of ['"dir/x"', "a/{b}", "src\\a/b", "a`b/c", "${VAR}/x.md"]) {
    assert.equal(normalizeFileToken(notAPath), null, notAPath);
  }
});

test("a brace list with a space after the comma stays one token and expands to every file", () => {
  // The whitespace split ran before the expansion, so `src/{a,` and `b}.ts` never met and the
  // group vanished while the file beside it kept the block looking non-empty.
  assert.deepEqual([...extractFiles("- Modify: `src/{a, b}.ts`, `x.md`")], ["src/a.ts", "src/b.ts", "x.md"]);
  assert.deepEqual([...extractFiles("- Modify: src/{a, b}.ts")], ["src/a.ts", "src/b.ts"]);
  assert.deepEqual([...extractFiles("- Create: src/{a,  b ,c}.ts, x.md")], ["src/a.ts", "src/b.ts", "src/c.ts", "x.md"]);
  assert.deepEqual(expandBraces("src/{a, b}.ts"), ["src/a.ts", "src/b.ts"]);
  assert.deepEqual(parseFileList("src/{a, b}.ts, c.md"), ["src/a.ts", "src/b.ts", "c.md"]);
});

test("an unbalanced brace does not swallow the rest of the line or the next line", () => {
  assert.deepEqual([...extractFiles("- Modify: src/{a, then prose and `x.md`")], ["x.md"]);
  assert.deepEqual([...extractFiles("- Modify: `scripts/z.mjs`, src/{a, then prose y/z\n- Test: `tests/z.test.mjs` }")],
    ["scripts/z.mjs", "tests/z.test.mjs"]);
});

test("a label may carry bold markers or a parenthetical and still open declaration position", () => {
  const cases = [
    ["- Create (executable): bin/run-app", ["bin/run-app"]],
    ["- Create (tracked, already on disk): bin/run-app", ["bin/run-app"]],
    ["- **Create (executable):** bin/run-app", ["bin/run-app"]],
    ["- **Modify:** commands/", ["commands/"]],
    ["- **Modify**: commands/", ["commands/"]],
    ["- **Modify** commands/", ["commands/"]],
  ];
  for (const [block, expected] of cases) assert.deepEqual([...extractFiles(block)], expected, block);
  // A parenthetical that is not between a label and its colon opens nothing.
  assert.deepEqual([...extractFiles("- Modify: `scripts/a.mjs` (executable): bin/run-app")], ["scripts/a.mjs"]);
});

test("and / + after a declared path continue declaration position, and never after a rejected token", () => {
  assert.deepEqual([...extractFiles("- Create: bin/a and bin/b")], ["bin/a", "bin/b"]);
  assert.deepEqual([...extractFiles("- Create: bin/a + bin/b")], ["bin/a", "bin/b"]);
  assert.deepEqual([...extractFiles("- Create: bin/a, and bin/b and bin/c")], ["bin/a", "bin/b", "bin/c"]);
  assert.deepEqual([...extractFiles('- Create: "q" and bin/b')], []);
  assert.deepEqual([...extractFiles("- Create: prose and bin/b")], []);
  // The conjunction is never a file itself.
  assert.deepEqual([...extractFiles("- Create: x.md and y.md")], ["x.md", "y.md"]);
});

test("a label alone on its line opens declaration position for the path-only lines after it", () => {
  assert.deepEqual([...extractFiles("- Modify:\n  commands/\n  skills/")], ["commands/", "skills/"]);
  assert.deepEqual([...extractFiles("- Modify:\n  commands/\n  skills/\n- Test: tests/x.test.mjs\n")],
    ["commands/", "skills/", "tests/x.test.mjs"]);
  // Prose ends it, so a later path-shaped word stays prose.
  assert.deepEqual([...extractFiles("- Modify:\n  the plan/gate flow\n  commands/")], []);
  // A blank line and a new bullet end it too.
  assert.deepEqual([...extractFiles("- Modify:\n  commands/\n\n  skills/")], ["commands/"]);
  assert.deepEqual([...extractFiles("- Modify:\n- Create: x.md\n  skills/")], ["x.md"]);
});

test("a stray open brace in a code span or parenthetical fuses nothing, so the files around it survive", () => {
  // Fusing ran on any `{` with a later `}` and a comma between, blind to backticks and parentheses:
  // everything between became one whitespace-bearing token and every file in it dropped.
  assert.deepEqual([...extractFiles("- Modify: `src/a.ts` (opens the `{` block), `src/b.ts` (closes it with `}`)")],
    ["src/a.ts", "src/b.ts"]);
  assert.deepEqual([...extractFiles("- Modify: `a.ts` (replace `const o = {` in `b.ts` and `c.ts`, then add `x, y }`)")],
    ["a.ts", "b.ts", "c.ts"]);
  assert.deepEqual([...extractFiles("- Modify: {see `a/b.mjs`, and `c.mjs`}")], ["a/b.mjs"]);
  // A real group later on the same line still expands.
  assert.deepEqual([...extractFiles("- Modify: `a.ts` (replace `const o = {` here), `src/{x, y}.ts`")],
    ["a.ts", "src/x.ts", "src/y.ts"]);
});

test("a brace group still fuses across spaces when it is an alternatives list inside one path", () => {
  assert.deepEqual([...extractFiles("- Modify: { a , b }.ts")], ["a.ts", "b.ts"]);
  assert.deepEqual([...extractFiles("- Modify: src/{a, b}.ts, lib/{c, d}.ts")],
    ["src/a.ts", "src/b.ts", "lib/c.ts", "lib/d.ts"]);
  assert.deepEqual([...extractFiles("- Modify: src/{a, b/{c, d}}.ts")], ["src/a.ts", "src/b/c.ts", "src/b/d.ts"]);
});

test("after and / + a bare extensionless slash token is a path only when it continues a list of bare paths", () => {
  // `step/row` after a ticked or dotted path is prose, and blast-radius-check would grep for `row`.
  assert.deepEqual([...extractFiles("- Modify: `a.py` and step/row")], ["a.py"]);
  assert.deepEqual([...extractFiles("- Modify: `a.py` + step/row")], ["a.py"]);
  assert.deepEqual([...extractFiles("- Modify: `a.py` and `b.py` and Keep/Drop")], ["a.py", "b.py"]);
  assert.deepEqual([...extractFiles("- Modify: a.py and Keep/Drop")], ["a.py"]);
  assert.deepEqual([...extractFiles("- Modify: a.py and step/row and foo/bar")], ["a.py"]);
  // A list of the same kind keeps every member.
  assert.deepEqual([...extractFiles("- Create: bin/a and bin/b")], ["bin/a", "bin/b"]);
  assert.deepEqual([...extractFiles("- Create: bin/a + bin/b and bin/c")], ["bin/a", "bin/b", "bin/c"]);
  assert.deepEqual([...extractFiles("- Create: commands/ and skills/")], ["commands/", "skills/"]);
  // A ticked path after the conjunction is path-shaped on its own.
  assert.deepEqual([...extractFiles("- Modify: a.py and `tests/x.mjs`")], ["a.py", "tests/x.mjs"]);
  assert.deepEqual([...extractFiles("- Modify: a.py and `bin/run-app`")], ["a.py", "bin/run-app"]);
});

test("createdFiles reads only the paths a Create label declares, in every form extractFiles reads", () => {
  assert.deepEqual([...createdFiles("- Create: `src/a.mjs`\n- Modify: `src/b.mjs`\n- Test: `tests/unit/a.test.mjs`")], ["src/a.mjs"]);
  assert.deepEqual([...createdFiles("Create `a.mjs`. Test: `a.test.mjs`")], ["a.mjs"]);
  assert.deepEqual([...createdFiles("- Create (tracked, already on disk): bin/run-app")], ["bin/run-app"]);
  assert.deepEqual([...createdFiles("- Create: `src/lib/{a,b}.ts`")], ["src/lib/a.ts", "src/lib/b.ts"]);
  assert.deepEqual([...createdFiles("- Create: `a.mjs`, `b.mjs`")], ["a.mjs", "b.mjs"]);
  assert.deepEqual([...createdFiles("- Create:\n  scripts/a.mjs\n  scripts/b.mjs\n- Modify: scripts/c.mjs")], ["scripts/a.mjs", "scripts/b.mjs"]);
});

test("createdFiles reads a Create list that wraps onto the next line after a trailing comma", () => {
  const block = [
    "- Create: `playbooks/scoping-the-request.md`, `playbooks/planning-waves.md`,",
    "  `playbooks/executing-waves.md`, `playbooks/reviewing-code.md`,",
    "  `playbooks/auditing-a-repo.md`",
    "- Delete: `skills/` (all 14 directories)",
    "- Modify: `scripts/validate.mjs`, `tests/unit/validate.test.mjs`",
  ].join("\n");
  assert.deepEqual([...createdFiles(block)], [
    "playbooks/scoping-the-request.md",
    "playbooks/planning-waves.md",
    "playbooks/executing-waves.md",
    "playbooks/reviewing-code.md",
    "playbooks/auditing-a-repo.md",
  ]);
  assert.deepEqual([...createdFiles("- Create: `a.mjs`,\n- Delete: `old.mjs`")], ["a.mjs"]);
});

test("createdFiles never reads a path under another label, or a Delete line after a Create one, as created", () => {
  assert.deepEqual([...createdFiles("- Create: `a.mjs`\n- Delete: `old.mjs`")], ["a.mjs"]);
  assert.deepEqual([...createdFiles("- Modify: `a.mjs`, `b.mjs`")], []);
  // The labeled read changes nothing extractFiles returns.
  assert.deepEqual([...extractFiles("- Create: `a.mjs`\n- Delete: `old.mjs`")], ["a.mjs", "old.mjs"]);
  assert.deepEqual([...extractFiles("- Create:\n  scripts/a.mjs\n  scripts/b.mjs\n- Modify: scripts/c.mjs")], ["scripts/a.mjs", "scripts/b.mjs", "scripts/c.mjs"]);
});

test("isTestPath recognizes test files in any language and anything under a test directory", () => {
  for (const p of ["a.test.mjs", "src/a.spec.ts", "tests/helper.mjs", "test/x.js", "src/__tests__/x.tsx",
    "spec/models/user.rb", "pkg/x_test.go", "lib/x_test.py", "lib/test_x.py", "models/user_spec.rb"]) {
    assert.equal(isTestPath(p), true, p);
  }
  for (const p of ["src/a.mjs", "scripts/attest.mjs", "src/contest/x.ts", "latest_x.py", "docs/testing.md"]) {
    assert.equal(isTestPath(p), false, p);
  }
});

test("createdFiles stops reading a Create label once its declared list has ended on the line", () => {
  assert.deepEqual([...createdFiles("- Create: `tests/unit/a.test.mjs` (covers the existing `scripts/a.mjs`)")], ["tests/unit/a.test.mjs"]);
  assert.deepEqual([...createdFiles("- Create: `docs/a.md` (documents `scripts/x.mjs`)")], ["docs/a.md"]);
  assert.deepEqual([...createdFiles("- Create: `docs/a.md`, wired into `scripts/x.mjs`")], ["docs/a.md"]);
  assert.deepEqual([...createdFiles("- Create: `a.mjs` and `b.mjs`, read by `c.mjs`")], ["a.mjs", "b.mjs"]);
  assert.deepEqual([...createdFiles("- Create: `a.mjs` + `b.mjs`")], ["a.mjs", "b.mjs"]);
});

test("isTestPath recognizes a SwiftPM Tests/ directory and conftest.py, and still not a name that merely ends in tests", () => {
  for (const p of ["Tests/AppTests/AppTests.swift", "conftest.py", "pkg/conftest.py"]) assert.equal(isTestPath(p), true, p);
  for (const p of ["src/contests/x.ts", "src/myconftest.py", "scripts/conftest.mjs"]) assert.equal(isTestPath(p), false, p);
});

test("taskBlocks by default runs the last block to the end of the plan, trailing plan-level sections included", () => {
  const plan = "### Task 1: A\n**Files:** `a.mjs`\n\n### Task 2: B\n**Files:** `b.mjs`\n\n## Dispatch Map\n- Wave 1: Task 1, Task 2\n\n## Blast-radius overrides\n- Blast-radius override: b.mjs — x\n";
  const [, last] = taskBlocks(plan);
  assert.ok(last.text.includes("## Dispatch Map") && last.text.includes("Blast-radius override"), last.text);
  assert.ok(taskBlocks("### Task 1: A\n## Notes\nx\n### Task 2: B\ny\n")[0].text.includes("## Notes"));
});

test("taskBlocks with stopAtPlanSection ends a block at a level-1 or level-2 heading", () => {
  const plan = "### Task 1: A\n**Files:** `a.mjs`\n\n### Task 2: B\n**Files:** `b.mjs`\n\n## Dispatch Map\n- Wave 1: Task 1, Task 2\n\n# Appendix\nmore\n";
  const [, last] = taskBlocks(plan, { stopAtPlanSection: true });
  assert.ok(last.text.includes("b.mjs"));
  assert.ok(!last.text.includes("Dispatch Map") && !last.text.includes("Appendix"), last.text);
  assert.ok(taskBlocks("### Task 1: A\n## Notes\nx\n### Task 2: B\ny\n", { stopAtPlanSection: true })[1].text.startsWith("### Task 2"));
});

test("taskBlocks with stopAtPlanSection keeps a heading inside a code fence in the task's block", () => {
  const plan = "### Task 1: A\n```markdown\n# Title\n## Section\n```\nafter the fence\n## Dispatch Map\n";
  const [block] = taskBlocks(plan, { stopAtPlanSection: true });
  assert.ok(block.text.includes("## Section") && block.text.includes("after the fence"), block.text);
  assert.ok(!block.text.includes("Dispatch Map"));
});

test("fencedBlocks pairs each fence with the first closer of its character, at least as long and with no info string", () => {
  const text = ["a", "````JS title", "x", "```", "```js", "~~~", "````", "b", "~~~~ bash", "~~~", "~~~~", "```md"].join("\n");
  assert.deepEqual(fencedBlocks(text), [
    { open: 1, close: 6, info: "js" },
    { open: 8, close: 10, info: "bash" },
    { open: 11, close: null, info: "md" },
  ]);
  assert.deepEqual(fencedBlocks("```\nplain\n```\n"), [{ open: 0, close: 2, info: "" }]);
  assert.deepEqual(fencedBlocks("no fences here\n"), []);
});

test("lineFences maps every line to the block holding it, fence lines included, and null outside one", () => {
  const owners = lineFences("a\n```sh\nls\n```\nb\n~~~\nopen to the end");
  assert.deepEqual(owners.map((block) => block && block.open), [null, 1, 1, 1, null, 5, 5]);
  assert.equal(owners[2].info, "sh");
  assert.equal(owners[6].close, null);
});

test("testFiles reads only the paths a Test label declares", () => {
  assert.deepEqual([...testFiles("- Create: `src/a.mjs`\n- Modify: `src/b.mjs`\n- Test: `tests/unit/a.test.mjs`")], ["tests/unit/a.test.mjs"]);
  assert.deepEqual([...testFiles("- Modify: `src/b.mjs`")], []);
});

test("modifiedFiles reads only the paths a Modify label declares, not an annotation behind one", () => {
  assert.deepEqual([...modifiedFiles("- Create: `src/a.mjs`\n- Modify: `src/b.mjs` (drop `x.y` from the list)\n- Test: `tests/unit/a.test.mjs`")], ["src/b.mjs"]);
});

import { taskDependencies, interfaceLines, planEdges, fenceShare, nonTestFenceShare, isRedGreen, isRedIfForm, TEST_CODE_INFO, TEST_IDIOM_RE } from "../../scripts/task-files.mjs";

test("isRedIfForm accepts only the whole line form, with or without a test name", () => {
  for (const line of ['- Red if "keeps it": the step is dropped', "- Red if: the step is dropped\r", '  - Red if "a": b'])
    assert.equal(isRedIfForm(line), true, line);
  for (const line of ["- Red if nobody looks: 14 files", "- Red if-less prose: 7 files", '- Red if "x"', '- Red if "x":', "- Red if"])
    assert.equal(isRedIfForm(line), false, line);
});

const depBlock = (deps) => `### Task 9: X\n\n**Files:**\n- Modify: a.mjs\n\n**Dependencies:** ${deps}\n**Evidence:** red-green\n`;

test("taskDependencies reads the task numbers on the first line, before its first parenthesis", () => {
  assert.deepEqual(taskDependencies(depBlock("none (completely independent)")), []);
  assert.deepEqual(taskDependencies(depBlock("Task 2 (consumes its X interface from Task 7)")), [2]);
  assert.deepEqual(taskDependencies(depBlock("Tasks 1+4 committed")), [1, 4]);
  assert.deepEqual(taskDependencies(depBlock("Tasks 3+3 committed")), [3]);
  assert.deepEqual(taskDependencies("### Task 1: no field\n"), []);
  // The last task's value would otherwise run into a following section's numbers.
  assert.deepEqual(taskDependencies(`${depBlock("Tasks 1+4 committed").replace("\n**Evidence:** red-green\n", "")}\n## Dispatch Map\n\n- Wave 3: Task 7\n`), [1, 4]);
});

const ifaceBlock = [
  "### Task 5: Y", "", "**Files:**", "- Modify: b.mjs", "",
  "**Interfaces:**",
  "- Consumes: `now()` from `scripts/stamp.mjs`.",
  "- Consumes (Task 2): `export function f(a)` → `number`;",
  "  continued on the next line.",
  "- Consumes (Tasks 3+4; verified: x.mjs:19 read): `g()`.",
  "- Produces: `export const K = 1`.",
  "- Produces (D2): `h(x)` → string, per field:",
  "  - `a` → 1",
  "",
  "**Dependencies:** Tasks 2+3+4 committed",
  "**Evidence:** red-green", "",
].join("\n");

test("interfaceLines splits Consumes and Produces items, their task labels and continuation lines", () => {
  assert.deepEqual(interfaceLines(ifaceBlock), {
    consumes: [
      { from: [], text: "`now()` from `scripts/stamp.mjs`." },
      { from: [2], text: "`export function f(a)` → `number`; continued on the next line." },
      { from: [3, 4], text: "`g()`." },
    ],
    produces: ["`export const K = 1`.", "`h(x)` → string, per field: - `a` → 1"],
  });
  assert.deepEqual(interfaceLines("### Task 1: none\n\n**Files:**\n- Modify: a\n"), { consumes: [], produces: [] });
});

test("planEdges lists producer→consumer pairs only for dependencies the plan defines", () => {
  const plan = [
    "# P", "",
    "### Task 1: A", "**Dependencies:** none (completely independent)", "",
    "### Task 2: B", "**Dependencies:** Task 1 (consumes its A)", "",
    "### Task 3: C", "**Dependencies:** Tasks 2+1+9 committed", "",
    "## Dispatch Map", "", "- Wave 1: Task 1", "",
  ].join("\n");
  assert.deepEqual(planEdges(plan), [
    { producer: 1, consumer: 2 },
    { producer: 1, consumer: 3 },
    { producer: 2, consumer: 3 },
  ]);
  assert.deepEqual(planEdges("# P\n"), []);
});

test("fenceShare counts fenced bytes, fence lines included, rounded to three decimals", () => {
  assert.equal(fenceShare(""), 0);
  assert.equal(fenceShare("abc\n"), 0);
  // "```js\n" (6) + "x\n" (2) + "```\n" (4) = 12 of 18 bytes.
  assert.equal(fenceShare("prose\n```js\nx\n```\n"), 0.667);
});

test("planEdges ignores a task naming itself, and interfaceLines ends an item at a blank line", () => {
  assert.deepEqual(planEdges("### Task 1: A\n**Dependencies:** Tasks 1+2 committed\n\n### Task 2: B\n**Dependencies:** none\n"), [
    { producer: 2, consumer: 1 },
  ]);
  assert.deepEqual(interfaceLines("### Task 1: A\n**Interfaces:**\n- Produces: `f()`.\n\n  stray indented line\n"), {
    consumes: [],
    produces: ["`f()`."],
  });
});

test("interfaceLines reads producing tasks only from a Task or Tasks label, never from other digits in it", () => {
  assert.deepEqual(interfaceLines("### Task 1: A\n**Interfaces:**\n- Consumes (D2): `k()`.\n- Consumes (verified: x.mjs:19): `m()`.\n"), {
    consumes: [{ from: [], text: "`k()`." }, { from: [], text: "`m()`." }],
    produces: [],
  });
});

const tick = "```";
const fenceOf = (info, body) => `${tick}${info}\n${body}\n${tick}\n`;
const taskOf = (n, evidence, ...fences) => `### Task ${n}: t\n\n**Evidence:** ${evidence}\n\n${fences.join("\n")}\n`;
const TEST_BODY = 'test("adds", () => {\n  assert.equal(add(1, 2), 3);\n});';
const share = (bytes, plan) => Math.round((bytes / Buffer.byteLength(plan)) * 1000) / 1000;

test("isRedGreen reads the first word of the Evidence field", () => {
  assert.equal(isRedGreen(taskOf(1, "red-green")), true);
  assert.equal(isRedGreen(taskOf(1, "green-green (behavior-preserving)")), false);
  assert.equal(isRedGreen("### Task 1: t\n"), false);
});

test("TEST_CODE_INFO names languages and TEST_IDIOM_RE finds a test", () => {
  for (const info of ["js", "mjs", "ts", "py", "go", "rs"]) assert.ok(TEST_CODE_INFO.has(info), info);
  for (const info of ["", "text", "md", "markdown", "json", "bash", "sh", "output"]) assert.ok(!TEST_CODE_INFO.has(info), info);
  for (const s of ['test("x", () => {})', "it('y', f)", "describe ( 'z'", "assert.equal(a, b)", "expect(x).toBe(1)", "def test_add():", "func TestAdd(t *testing.T)", "#[test]"])
    assert.ok(TEST_IDIOM_RE.test(s), s);
  assert.ok(!TEST_IDIOM_RE.test("export function add(a, b) { return a + b; }"));
});

test("TEST_IDIOM_RE matches a line that declares or calls a test, never an implementation's .test call, comment or import", () => {
  for (const s of [
    "if (TOKEN_RE.test(line)) return true;", "const ok = RE.test(x);", "const ok = RE.test(x)", "const ok = await RE.test(x);",
    "export const ok = RE.test(x);", "const ok = checker.test(x);", "// assert nothing", 'import assert from "node:assert/strict";',
    "const ok = RE\n  .test(x);", "Foo.test('x', f)",
  ])
    assert.ok(!TEST_IDIOM_RE.test(s), s);
  for (const s of ["  it('y', f)", 'const a = 1;\ntest("x", () => {})', "  it.only('y', f)", "  describe.skip('z', f)", "\tassert(ok)", "  expect(x).toBe(1)"])
    assert.ok(TEST_IDIOM_RE.test(s), s);
});

test("TEST_IDIOM_RE still matches async python tests, runner-namespace .test calls, awaited and declared tests and a bare assert", () => {
  for (const s of [
    "@pytest.mark.asyncio\nasync def test_add():\n    assert await add(1,2)==3",
    "Deno.test('x', () => {\n  assertEquals(1,1);\n});", "QUnit.test('x', () => {});", "  Bun.test('x', f)",
    "await assert.rejects(f(), /x/);", "await expect(f()).rejects.toThrow();",
    "assert add(1,2) == 3",
    "export const x = test('a', () => {})", "const t = it('b', f)", "export default test('c', f)", "let u = await it('d', f)",
  ])
    assert.ok(TEST_IDIOM_RE.test(s), s);
});

const CS_TESTS = {
  NUnit: "[TestCase(1, 2)]\npublic void Adds(int a, int b)\n{\n    Assert.That(Sum.Of(a, b), Is.EqualTo(3));\n}",
  xUnit: '[Fact(DisplayName = "adds")]\npublic void Adds()\n{\n    Sum.Of(1, 2).Should().Be(3);\n}',
  MSTest: "[TestMethod]\npublic void Adds()\n{\n    Sum.Of(1, 2).Should().Be(3);\n}",
};

test("TEST_IDIOM_RE finds a C# test by its attribute or an Assert. call, never by production code (#686)", () => {
  for (const s of [...Object.values(CS_TESTS), "[Test]", '  [Test, Category("slow")]', "[TestCaseSource(nameof(Cases))]", "[Theory]", "[DataTestMethod]",
    "    Assert.Equal(3, sum);", "await Assert.ThrowsAsync<E>(f);", "var ex = Assert.Throws<E>(f);"])
    assert.ok(TEST_IDIOM_RE.test(s), s);
  for (const s of ["public int Add(int a, int b) => a + b;", "Debug.Assert(a > 0);", "[Serializable]\npublic class Test {}", "[TestFixture]", "[Testable]", "// [Test]", "seen[Test] = true;"])
    assert.ok(!TEST_IDIOM_RE.test(s), s);
});

test("nonTestFenceShare exempts a C# test in each framework and still counts a C# block without one (#686)", () => {
  for (const [framework, body] of Object.entries(CS_TESTS))
    assert.equal(nonTestFenceShare(`# Plan\n\n${taskOf(1, "red-green", fenceOf("csharp", body))}`), 0, framework);
  const production = `# Plan\n\n${taskOf(1, "red-green", fenceOf("cs", "public static int Of(int a, int b)\n{\n    Debug.Assert(a > 0);\n    return a + b;\n}"))}`;
  assert.equal(nonTestFenceShare(production), fenceShare(production));
});

test("nonTestFenceShare exempts a red-green task's failing-test fence and nothing else", () => {
  const testOnly = `# Plan\n\n${taskOf(1, "red-green", fenceOf("js", TEST_BODY))}`;
  assert.ok(fenceShare(testOnly) > 0.3);
  assert.equal(nonTestFenceShare(testOnly), 0);

  const docFence = fenceOf("md", "## A heading quoted from a doc\n\nSome prose.");
  const implFence = fenceOf("js", "export function add(a, b) {\n  return a + b;\n}");
  const mixed = `# Plan\n\n${taskOf(1, "red-green", fenceOf("js", TEST_BODY), docFence, implFence)}`;
  assert.equal(nonTestFenceShare(mixed), share(Buffer.byteLength(docFence) + Buffer.byteLength(implFence), mixed));

  const greenGreen = `# Plan\n\n${taskOf(1, "green-green (behavior-preserving)", fenceOf("js", TEST_BODY))}`;
  assert.equal(nonTestFenceShare(greenGreen), fenceShare(greenGreen));
  const outsideTask = `# Plan\n\n${fenceOf("js", TEST_BODY)}`;
  assert.equal(nonTestFenceShare(outsideTask), fenceShare(outsideTask));
  assert.equal(nonTestFenceShare(""), 0);
});

test("nonTestFenceShare exempts only a closed language fence whose body reads as a test", () => {
  const counted = (...fences) => {
    const plan = `# Plan\n\n${taskOf(1, "red-green", ...fences)}`;
    return nonTestFenceShare(plan) === fenceShare(plan);
  };
  assert.ok(counted(fenceOf("md", TEST_BODY)), "a non-language fence holding test text still counts");
  assert.ok(counted(fenceOf("", TEST_BODY)), "a fence with no info word still counts");
  assert.ok(counted(fenceOf("js", "export const add = (a, b) => a + b;")), "a language fence with no test idiom still counts");
  assert.ok(counted(`${tick}js\n${TEST_BODY}\n`), "a fence never closed still counts");
  assert.ok(!counted(fenceOf("py", "def test_add():\n    assert add(1, 2) == 3")), "a python test is exempt");
});

test("nonTestFenceShare counts a red-green implementation fence whose only idiom word is a .test call or a comment", () => {
  const impl = (inner) => `function check(line) {\n  ${inner}\n  return false;\n}\n`;
  for (const inner of ["if (TOKEN_RE.test(line)) return true;", "// assert nothing"]) {
    const plan = `# Plan\n\n${taskOf(1, "red-green", fenceOf("js", impl(inner).repeat(5)))}`;
    assert.ok(fenceShare(plan) > 0.5, inner);
    assert.equal(nonTestFenceShare(plan), fenceShare(plan), inner);
  }
});

test("nonTestFenceShare exempts a pytest-asyncio and a Deno.test fence, and still counts an implementation fence that assigns RE.test(x)", () => {
  const asyncPy = fenceOf("py", "@pytest.mark.asyncio\nasync def test_add():\n    assert await add(1,2)==3");
  const deno = fenceOf("ts", "Deno.test('x', () => {\n  assertEquals(1,1);\n});");
  const plan = `# Plan\n\n${taskOf(1, "red-green", asyncPy.repeat(5), deno.repeat(5))}`;
  assert.ok(fenceShare(plan) > 0.5);
  assert.equal(nonTestFenceShare(plan), 0);

  const impl = fenceOf("js", "function check(x) {\n  const ok = RE.test(x);\n  return ok;\n}").repeat(5);
  const implPlan = `# Plan\n\n${taskOf(1, "red-green", impl)}`;
  assert.ok(fenceShare(implPlan) > 0.5);
  assert.equal(nonTestFenceShare(implPlan), fenceShare(implPlan));
});

test("nonTestFenceShare exempts only the red-green task's own fences", () => {
  const second = taskOf(2, "green-green (behavior-preserving)", fenceOf("js", TEST_BODY));
  const plan = `# Plan\n\n${taskOf(1, "red-green", fenceOf("js", TEST_BODY))}\n${second}`;
  assert.equal(nonTestFenceShare(plan), share(Buffer.byteLength(fenceOf("js", TEST_BODY)), plan));
});

test("planTaskFacts: a task's file, new-file, dependency and step counts and its evidence class", () => {
  const plan = [
    "# P", "",
    "### Task 1: First", "**Files:**", "- Create: `src/new.mjs`, `src/other.mjs`", "- Modify: `src/a.mjs`", "- Test: `tests/a.test.mjs`",
    "**Dependencies:** none (completely independent)", "**Evidence:** red-green", "", "- [ ] Step 1: a", "- [ ] Step 2: b", "- [x] Step 3: c", "",
    "### Task 2: Second", "**Files:**", "- Modify: `src/b.mjs`", "**Dependencies:** Tasks 1+3 committed (needs Task 4 too)",
    "**Evidence:** convention (`node scripts/validate.mjs`)", "", "- [ ] Step 1: only", "",
    "### Task 3: No fields", "", "Prose only.", "",
    "## Dispatch Map", "", "- [ ] not a step of Task 3", "- Wave 1: Task 1", "",
  ].join("\n");
  assert.deepEqual(planTaskFacts(plan, 1), { files: 4, newFiles: 2, deps: false, depCount: 0, steps: 3, evidenceClass: "red-green" });
  assert.deepEqual(planTaskFacts(plan, "2"), { files: 1, newFiles: 0, deps: true, depCount: 2, steps: 1, evidenceClass: "convention" });
  assert.deepEqual(planTaskFacts(plan, 3), { files: 0, newFiles: 0, deps: false, depCount: 0, steps: 0, evidenceClass: null });
  assert.equal(planTaskFacts(plan, 9), null);
  const sized = plan.replace("**Evidence:** red-green", "**Evidence:** red-green\n**Estimated lines:** 640 — one rename");
  assert.equal(planTaskFacts(sized, 1).estimatedLines, 640);
  assert.equal("estimatedLines" in planTaskFacts(sized.replace("640", "about 640"), 1), false, "an unreadable estimate is left out");
});

test("proofPaths reads the header's link and copy entries, ignores a task's line, and refuses a malformed entry", () => {
  const header = (line) => `# P\n\n**Verification gate:** \`npm test\`\n${line}\n\n### Task 1: one\n\n**Proof paths:** link ignored\n`;
  assert.deepEqual(proofPaths(header("**Proof paths:** copy node_modules; link `dist`; link packages/*/build;")), [
    { mode: "copy", glob: "node_modules" },
    { mode: "link", glob: "dist" },
    { mode: "link", glob: "packages/*/build" },
  ]);
  assert.deepEqual(proofPaths(header("")), [], "only a task block carries one");
  assert.throws(() => proofPaths(header("**Proof paths:** move dist")),
    { message: '**Proof paths:** entry "move dist" is not "link <glob>" or "copy <glob>"' });
  assert.throws(() => proofPaths(header("**Proof paths:** link")), /entry "link" is not/);
});

const block = (lines) => ["### Task 4: X", "**Files:**", "- Modify: src/x.mjs", "- Test: tests/x.test.mjs, e2e/y.spec.ts", "**Evidence:** red-green", ...lines].join("\n");
const FILES = ["src/x.mjs", "tests/x.test.mjs", "e2e/y.spec.ts"];

test("taskTestCommand: a **Test command:** line holding one code span pins the command over any step", () => {
  const b = block(["**Test command:** `node --test tests/x.test.mjs tests/z.test.mjs`", "- [ ] Run `node --test tests/x.test.mjs` — expect green."]);
  assert.equal(taskTestCommand(b, FILES), "node --test tests/x.test.mjs tests/z.test.mjs");
});

test("taskTestCommand: without a pin it derives the last step span naming a test file, now including .spec.ts", () => {
  assert.equal(taskTestCommand(block(["- [ ] Run `npx playwright test e2e/y.spec.ts` — expect red."]), FILES), "npx playwright test e2e/y.spec.ts");
  assert.equal(taskTestCommand(block(["- [ ] Run `node --test tests/x.test.mjs` — red.", "- [ ] Run `node --test tests/x.test.mjs --test-reporter=spec` — green."]), FILES),
    "node --test tests/x.test.mjs --test-reporter=spec");
});

test("taskTestCommand: a prose pin, a pin not at the start of a line and a step with no test file resolve nothing", () => {
  assert.equal(taskTestCommand(block(["**Test command:** the unit tests", "- [ ] Run `npm run lint` — clean."]), FILES), null);
  assert.equal(taskTestCommand(block(["Note: **Test command:** `node --test tests/z.test.mjs` lands later.", "- [ ] Run `npm run lint` — clean."]), FILES), null);
  assert.equal(taskTestCommand(block(["- [ ] Run `npm test` — green."]), FILES), null);
});

test("TEST_PATH_SUFFIXES widens TEST_FILE_SUFFIXES with the jsx, tsx and spec suffixes", () => {
  assert.deepEqual(TEST_PATH_SUFFIXES, [".test.mjs", ".test.js", ".test.ts", "_test.py", ".test.jsx", ".test.tsx", ".spec.ts", ".spec.js"]);
});
