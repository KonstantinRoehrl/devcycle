// One owner for "what tokens a task's file list contains" — shared by the wave-disjointness
// check (a **Files:** block) and dream.mjs --match (a --files "a,b" CSV) so both agree.
const LABELS = new Set(["Create", "Modify", "Test"]);

// Single owner for the base test-file suffixes, consumed by evidence-completeness-check.mjs
// (narrow-selector detection); TEST_PATH_SUFFIXES below extends it with a few more.
export const TEST_FILE_SUFFIXES = [".test.mjs", ".test.js", ".test.ts", "_test.py"];

// isTestPath is wider than TEST_FILE_SUFFIXES (any language, anything under a test directory); it and
// its regexes live in generated-paths.mjs, re-exported here so every importer keeps its import line.
export { isTestPath } from "./generated-paths.mjs";

// `trusted` skips the path-shape gate and the character denylist — used by the explicit --files CSV,
// where the caller has already asserted every token is a file, so a top-level extensionless name
// (Dockerfile, Makefile, LICENSE) must survive. The **Files:**-block path leaves it off, keeping the
// gate that rejects surrounding prose. The label and line-anchor stripping are shared by both paths.
// The trailing class includes `.` because an inline declaration ends its clause with one
// ("Modify `scripts/a.mjs`. Test: ..."); a token that keeps it is a different string from its
// bare twin, and wave-disjointness — which keys on the exact string — then misses the collision.
// But only for a token that already announced itself as a path, by code-span backticks or a `/`:
// in prose the trailing period belongs to the word, and stripping it off "e.g." or "Node.js."
// leaves something the extension gate below accepts, so surrounding prose became a declared file.
// On the trusted path there is no prose to disambiguate -- the caller asserted every token is a
// file -- so the period always comes off: "CHANGELOG.md." kept it, and matchLessons (exact string
// or glob) then withheld every lesson recorded against CHANGELOG.md.
// `declared` marks a token the author named on purpose, where a `/` alone makes a path
// (`bin/run-app`, `commands/`): extractFiles passes it for a token right after its
// Create/Modify/Test label, and a caller that passes nothing -- blast-radius-check reading an
// override -- is naming a file deliberately too. Anywhere else a `/` is as often prose
// (`step/row`, `Keep/Drop`, `#!/usr/bin/env`), so extractFiles passes `declared: false` and an
// extensionless token counts only as one code span: blast-radius-check greps for every declared
// basename, and `row` matched half the repo.
const CODE_SPAN_RE = /^[(),.;:]*`[^`]+`[(),.;:]*$/;
const LINE_ANCHOR_RE = /:\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*$/;
const EXTENSION_RE = /\.[A-Za-z0-9]+$/;
// No repo path holds these, while code and template text does: `${CLAUDE_PLUGIN_ROOT}/x.md`, a
// quoted string, a regex. Brackets, `$` and `+` stay allowed for target-repo routes (`app/[slug]/`).
const NON_PATH_CHAR_RE = /["'\\`{}]/;

export function normalizeFileToken(raw, { trusted = false, declared = true } = {}) {
  const text = String(raw);
  const codeSpan = CODE_SPAN_RE.test(text);
  const stripsTrailingPeriod = trusted || text.includes("`") || text.includes("/");
  let tok = text.replace(/^[`(),]+/, "").replace(stripsTrailingPeriod ? /[`(),.;:]+$/ : /[`(),;:]+$/, "");
  tok = tok.replace(LINE_ANCHOR_RE, "");
  if (!tok || LABELS.has(tok) || tok === "-") return null;
  if (trusted) return tok;
  if (NON_PATH_CHAR_RE.test(tok)) return null;
  const hasSlash = tok.includes("/");
  if (declared) return hasSlash || EXTENSION_RE.test(tok) ? tok : null;
  const hasExtension = EXTENSION_RE.test(tok.slice(tok.lastIndexOf("/") + 1));
  return hasExtension || (codeSpan && hasSlash) ? tok : null;
}

// The index of the `}` closing the group that opens at `open`, or -1 when it never closes.
function closingBrace(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return i;
  }
  return -1;
}

// Splits on the commas no brace group encloses. Text whose braces never balance splits on every
// comma, as it did before brace lists existed, rather than becoming one piece.
function splitOutsideBraces(text) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}") depth = Math.max(0, depth - 1);
    else if (text[i] === "," && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return depth === 0 ? parts : text.split(",");
}

// Brace lists expand the way bash expands them, so `src/lib/{a,b}.ts` declares two files rather
// than one string no path ever equals: task-commit then committed nothing for an accepted task.
// Only a balanced group holding a top-level comma expands; `{a}`, `${VAR}` and `{1..3}` stay
// literal, for the denylist above to reject.
export function expandBraces(text) {
  for (let open = text.indexOf("{"); open !== -1; open = text.indexOf("{", open + 1)) {
    const close = closingBrace(text, open);
    if (close === -1) continue;
    const alternatives = splitOutsideBraces(text.slice(open + 1, close)).map((alt) => alt.trim());
    if (alternatives.length < 2) continue;
    const head = text.slice(0, open);
    const tails = expandBraces(text.slice(close + 1));
    return alternatives.flatMap((alt) => expandBraces(alt).flatMap((mid) => tails.map((tail) => head + mid + tail)));
  }
  return [text];
}

// Whether the text between a group's braces is a list of alternatives inside ONE path token: no
// code, quote or parenthesis (a "(replace `const o = {`)" aside is prose), and no alternative
// holding a space once trimmed, outside the groups nested in it.
function isPathAlternatives(inner) {
  if (/[`()"']/.test(inner)) return false;
  const alternatives = splitOutsideBraces(inner);
  return alternatives.length > 1 && alternatives.every((alt) => {
    const text = alt.trim();
    for (let i = 0; i < text.length; i++) {
      if (/\s/.test(text[i])) return false;
      if (text[i] !== "{") continue;
      const close = closingBrace(text, i);
      if (close === -1) continue;
      const nested = text.slice(i + 1, close);
      if (splitOutsideBraces(nested).length > 1 ? !isPathAlternatives(nested) : /\s/.test(nested)) return false;
      i = close;
    }
    return true;
  });
}

// A group that is an alternatives list is one token even across spaces (`src/{a, b}.ts`):
// splitting on whitespace first left `src/{a,` and `b}.ts` to be rejected one by one, and the
// group's files with them. Any other `{` splits on whitespace as it always did: fused up to a
// later `}`, a stray `{` in prose or a code span dropped every file between the two. A group never
// spans lines, so a stray `{` cannot swallow the block.
function splitTokens(line) {
  const tokens = [];
  let start = -1;
  for (let i = 0; i <= line.length; i++) {
    if (i < line.length && !/\s/.test(line[i])) {
      if (start === -1) start = i;
      if (line[i] === "{") {
        const close = closingBrace(line, i);
        // A code span opened before this token is still open here, so its `{` is code, not a group.
        const insideEarlierSpan = (line.slice(0, start).match(/`/g) ?? []).length % 2 === 1;
        if (close !== -1 && !insideEarlierSpan && isPathAlternatives(line.slice(i + 1, close))) i = close;
      }
    } else if (start !== -1) {
      tokens.push(line.slice(start, i));
      start = -1;
    }
  }
  return tokens;
}

const LABEL_TOKEN_RE = /^\**(Create|Modify|Test)\**:?\**$/;
const PARENTHETICAL_COLON_RE = /\)\**:\**$/;
const isConjunction = (token) => token === "and" || token === "+";

// The index of the token closing a `(...)` that opens at `tokens[from]` and is followed by the
// label's colon (`Create (tracked, on disk):`), or -1: a parenthetical elsewhere opens nothing.
function labelParentheticalEnd(tokens, from) {
  if (!tokens[from]?.startsWith("(")) return -1;
  let depth = 0;
  for (let i = from; i < tokens.length; i++) {
    for (const ch of tokens[i]) depth += ch === "(" ? 1 : ch === ")" ? -1 : 0;
    if (depth <= 0) return PARENTHETICAL_COLON_RE.test(tokens[i]) ? i : -1;
  }
  return -1;
}

const BULLET_RE = /^\s*-\s/;

// A line the label's list may continue onto: bare paths only, no new bullet, no prose.
function isPathOnlyLine(line, tokens) {
  return tokens.length > 0 && !BULLET_RE.test(line) && tokens.every((token) =>
    isConjunction(token) || expandBraces(token).every((piece) => normalizeFileToken(piece, { declared: true })));
}

// A token is in declaration position right after its label's colon (or the bare label word), after a
// comma, and after `and`/`+` following a declared path. A label ending its line with the colon
// extends that over the path-only lines below it. After `and`/`+` a bare slash token (`bin/b`,
// `skills/`) is still prose (`a.py and step/row`) unless the path before it was bare too -- a list
// of one kind -- so only then does a `/` alone make it a path.
// A label reaches the lines its list continues onto -- the path-only lines below a label ending its
// line, or a line after a trailing comma -- never the next bullet, so a `- Delete:` line after a
// `- Create:` one declares nothing as created.
function scanFiles(block, onFile) {
  let declared = false;
  let afterDeclaredPath = false;
  let afterConjunction = false;
  let precededByBarePath = false;
  let listOpen = false;
  let label = null;
  for (const line of block.split("\n")) {
    const tokens = splitTokens(line);
    if (listOpen) {
      listOpen = isPathOnlyLine(line, tokens);
      declared = declared || listOpen;
    }
    if (!declared || BULLET_RE.test(line)) label = null;
    for (let i = 0; i < tokens.length; i++) {
      const raw = tokens[i];
      const labelMatch = raw.match(LABEL_TOKEN_RE);
      if (labelMatch) {
        label = labelMatch[1];
        declared = true;
        afterDeclaredPath = false;
        afterConjunction = false;
        precededByBarePath = false;
        const parenEnd = raw.includes(":") ? -1 : labelParentheticalEnd(tokens, i + 1);
        if (parenEnd !== -1) i = parenEnd;
        listOpen = (raw.includes(":") || parenEnd !== -1) && i === tokens.length - 1;
        continue;
      }
      if (isConjunction(raw) && (declared || afterDeclaredPath)) {
        declared = true;
        afterDeclaredPath = false;
        afterConjunction = true;
        continue;
      }
      // A token past the end of the declared list is prose, and so is everything after it on the line.
      if (!declared) label = null;
      const slashAloneMakesPath = declared && !(afterConjunction && !precededByBarePath);
      let accepted = false;
      let allBare = true;
      for (const piece of expandBraces(raw)) {
        const tok = /\s/.test(piece) ? null : normalizeFileToken(piece, { declared: slashAloneMakesPath });
        if (tok) {
          onFile(tok, label);
          accepted = true;
          allBare &&= !EXTENSION_RE.test(tok.slice(tok.lastIndexOf("/") + 1));
        }
      }
      afterDeclaredPath = declared && accepted;
      precededByBarePath = afterDeclaredPath && allBare;
      afterConjunction = false;
      declared = declared && raw.endsWith(",");
    }
  }
}

export function extractFiles(block) {
  const files = new Set();
  scanFiles(block, (path) => files.add(path));
  return files;
}

function labelledFiles(block, wanted) {
  const files = new Set();
  scanFiles(block, (path, label) => {
    if (label === wanted) files.add(path);
  });
  return files;
}

// The paths a task creates: the stub check needs them apart from what it modifies or tests.
export function createdFiles(block) {
  return labelledFiles(block, "Create");
}

// The paths a task modifies: the ones that must already exist.
export function modifiedFiles(block) {
  return labelledFiles(block, "Modify");
}

// The paths a task tests. One that does not exist yet is a test file the task writes.
export function testFiles(block) {
  return labelledFiles(block, "Test");
}

export function parseFileList(csv) {
  const out = [];
  for (const raw of splitOutsideBraces(String(csv))) {
    for (const piece of expandBraces(raw.trim())) {
      const tok = normalizeFileToken(piece, { trusted: true });
      if (tok) out.push(tok);
    }
  }
  return out;
}

// The plan-file grammar, owned here because three pre-flight gates parsed it separately and a
// change to the heading format silently emptied two of them. Consumers: brief-completeness-check,
// wave-disjointness-check, blast-radius-check.
const TASK_HEADING_RE = /^### Task (\d+):.*$/gm;
// The value may begin on the line after the label or on the label's own line -- plans write both,
// and a grammar that accepted only the first read every inline declaration as no files at all,
// while brief-completeness-check read the same line as a valid field. The terminator is the one
// every other field uses: the next **Field:**, the next ### heading, or end of input.
// The label is anchored to line start: a mid-line mention of the literal **Files:** in a task's
// prose or a fenced example would otherwise be a match candidate, and the non-global .match below
// takes the FIRST one — so the prose parsed instead of the declaration. The anchor is written as
// an alternation rather than the `m` flag, which would also redefine the `$` in the terminator
// lookahead and move where a field ends.
const FILES_FIELD_RE = /(?:^|(?<=\n))\*\*Files:\*\*([\s\S]*?)(?=\n\*\*|\n###|$)/;

// The one reader for a task's **Files:** field. Returns null when the field is absent and "" when
// it is present but carries no value, so a caller can tell those two apart.
export function filesFieldValue(block) {
  const m = block.match(FILES_FIELD_RE);
  return m ? m[1].trim() : null;
}

// Any other **Field:** of a task block, up to the next **Field:**, the next ### heading, or end of
// input. Returns null when the field is absent.
export function fieldValue(block, field) {
  const re = new RegExp(`\\*\\*${field}:\\*\\*([\\s\\S]*?)(?=\\n\\*\\*|\\n###|$)`);
  const m = block.match(re);
  return m ? m[1].trim() : null;
}

// A heading inside a code fence is example text (a task may carry a whole doc template), not a plan
// section.
export const FENCE_RE = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/;
const PLAN_HEADING_RE = /^#{1,2} /;

// The one owner of fence pairing: a fence closes on the first later fence line of its character, at
// least as long and with no info string; one never closed runs to the end of the text. `info` is
// the opener's first info word, lowercased. Line indexes are 0-based.
export function fencedBlocks(text) {
  const blocks = [];
  let open = null;
  text.split("\n").forEach((line, i) => {
    const marker = line.match(FENCE_RE);
    if (!marker) return;
    if (!open) open = { open: i, char: marker[1][0], length: marker[1].length, info: marker[2].toLowerCase() };
    else if (marker[1][0] === open.char && marker[1].length >= open.length && !marker[2]) {
      blocks.push({ open: open.open, close: i, info: open.info });
      open = null;
    }
  });
  if (open) blocks.push({ open: open.open, close: null, info: open.info });
  return blocks;
}

// Per line of `text`, the fenced block holding it (its fence lines included), or null.
export function lineFences(text) {
  const owners = text.split("\n").map(() => null);
  for (const block of fencedBlocks(text))
    for (let i = block.open; i <= (block.close ?? owners.length - 1); i++) owners[i] = block;
  return owners;
}

function planLevelEnd(text, from) {
  const rest = text.slice(from);
  const fences = lineFences(rest);
  let offset = from;
  for (const [i, line] of rest.split("\n").entries()) {
    if (!fences[i] && i > 0 && PLAN_HEADING_RE.test(line)) return offset;
    offset += line.length + 1;
  }
  return text.length;
}

// A block runs to the next task heading, and the last one to end of file, so the override lines a
// plan keeps in a trailing "## Blast-radius overrides" section stay readable. `stopAtPlanSection`
// ends it at the next plan-level heading (`# `, `## `) instead, for a reader of the task's own
// brief that a trailing "## Self-review" must not feed.
export function taskBlocks(planText, { stopAtPlanSection = false } = {}) {
  const headings = [...planText.matchAll(TASK_HEADING_RE)];
  const blocks = [];
  for (let i = 0; i < headings.length; i++) {
    const start = headings[i].index;
    const nextTask = i + 1 < headings.length ? headings[i + 1].index : planText.length;
    const end = stopAtPlanSection ? Math.min(nextTask, planLevelEnd(planText, start)) : nextTask;
    blocks.push({ num: Number(headings[i][1]), text: planText.slice(start, end) });
  }
  return blocks;
}

// The plan header (playbooks/planning-waves.md § plan header) is everything before the first task.
// Its `**Verification gate:**` line is read line-scoped: fieldValue runs on to the next `**` field,
// so it would swallow the section after the header into the value.
const GATE_LINE_RE = /^\*\*Verification gate:\*\*[ \t]*(.*?)[ \t]*$/m;
const SINGLE_SPAN_RE = /^`([^`]+)`$/;
const planHeader = (planText) => {
  const first = planText.search(/^### Task \d+:/m);
  return first === -1 ? planText : planText.slice(0, first);
};

export function verificationGateField(planText) {
  return planHeader(planText).match(GATE_LINE_RE)?.[1] ?? null;
}

// The header's `**Proof paths:**` line: `;`-separated `link <glob>` / `copy <glob>` entries naming the
// ignored paths a proof worktree gets from the shared checkout (scripts/commit-proof.mjs owns what each does).
const PROOF_PATHS_LINE_RE = /^\*\*Proof paths:\*\*[ \t]*(.*?)[ \t]*$/m;
const PROOF_ENTRY_RE = /^(link|copy)\s+`?([^\s`]+)`?$/;

export function proofPaths(planText) {
  const value = planHeader(planText).match(PROOF_PATHS_LINE_RE)?.[1] ?? "";
  return value.split(";").map((e) => e.trim()).filter(Boolean).map((entry) => {
    const [, mode, glob] = entry.match(PROOF_ENTRY_RE) ?? [];
    if (!mode) throw new Error(`**Proof paths:** entry "${entry}" is not "link <glob>" or "copy <glob>"`);
    return { mode, glob };
  });
}

export function verificationGate(planText) {
  return verificationGateField(planText)?.match(SINGLE_SPAN_RE)?.[1].trim() || null;
}

// A convention parenthetical is a command only when it is exactly one code span
// (references/evidence.md § The three evidence classes). Bare text is prose as often as a command
// ("whole-gate green-before/green-after"), and a span writing into .devcycle/evidence/ is a
// hand-written capture recipe from before the capture helper, so running either would capture
// nonsense or overwrite a capture: both resolve to null, as a cycle planned without a gate does.
export function conventionCommand(evidence) {
  const inner = evidence.split("\n")[0].match(/^convention\s*\((.*)\)\s*$/)?.[1].trim() ?? "";
  const cmd = inner.match(SINGLE_SPAN_RE)?.[1].trim();
  return cmd && !cmd.includes(".devcycle/evidence/") ? cmd : null;
}

// The one resolver for a task's gate command — the capture helper, the evidence check, the brief
// writer and wave setup all read it here: a convention task's own command, any other task's header
// gate. It also carries the task's evidence class, and for a convention task the header gate, which
// its report may declare instead of the parenthetical.
export function gateCommand(planText, taskNum) {
  const block = taskBlocks(planText).find((b) => b.num === taskNum);
  if (!block) return null;
  const evidence = fieldValue(block.text, "Evidence") ?? "";
  const planGate = verificationGate(planText);
  if (/^convention\b/.test(evidence)) {
    const cmd = conventionCommand(evidence);
    return cmd ? { cmd, source: "convention", evidenceClass: "convention", planGate } : null;
  }
  return planGate ? { cmd: planGate, source: "plan-gate", evidenceClass: evidence.split(/\s+/)[0] } : null;
}

export function taskFileMap(planText) {
  const map = new Map();
  for (const { num, text } of taskBlocks(planText)) {
    const value = filesFieldValue(text);
    if (value !== null) map.set(num, extractFiles(value));
  }
  return map;
}

// A task's size estimate (playbooks/planning-waves.md § Plan mechanics owns the rule): one whole number
// of changed lines, with an optional reason behind an em dash. A line inside a fence is example text.
export const ESTIMATE_LABEL = "**Estimated lines:**";
const ESTIMATE_VALUE_RE = /^([1-9]\d*)(?:\s*—\s*(\S.*))?$/;

// The value of a block's first `label` line outside a fence, or null when it has none.
function labelLineValue(block, label) {
  const fences = lineFences(block);
  const line = block.split("\n").find((l, i) => !fences[i] && l.startsWith(label));
  return line === undefined ? null : line.slice(label.length).trim();
}

export function taskEstimate(block) {
  const value = labelLineValue(block, ESTIMATE_LABEL);
  if (value === null) return null;
  const [, lines, reason = null] = value.match(ESTIMATE_VALUE_RE) ?? [];
  return lines ? { lines: Number(lines), reason } : { lines: null, value };
}

// The one file that proves a task whose every file git ignores (references/plan-task-format.md).
export const UNTRACKED_LABEL = "**Untracked output:**";

export function untrackedOutput(block) {
  const value = labelLineValue(block, UNTRACKED_LABEL);
  if (value === null) return null;
  const span = value.match(SINGLE_SPAN_RE)?.[1] ?? "";
  return { path: /\s/.test(span) ? null : normalizeFileToken(span), value };
}

export function taskUntrackedOutput(planText, task) {
  const block = taskBlocks(planText, { stopAtPlanSection: true }).find((b) => b.num === Number(task))?.text;
  return block === undefined ? null : (untrackedOutput(block)?.path ?? null);
}

// Routing facts for a task's dispatch row and for the qualified rules read before its dispatch.
export function planTaskFacts(planText, task) {
  const block = taskBlocks(planText, { stopAtPlanSection: true }).find((b) => b.num === Number(task))?.text;
  if (block === undefined) return null;
  const filesValue = filesFieldValue(block) ?? "";
  const depCount = taskDependencies(block).length;
  const estimatedLines = taskEstimate(block)?.lines;
  return {
    files: extractFiles(filesValue).size,
    newFiles: createdFiles(filesValue).size,
    deps: depCount > 0,
    depCount,
    steps: block.split("\n").filter((line) => /^\s*- \[[ xX]\]/.test(line)).length,
    evidenceClass: fieldValue(block, "Evidence")?.split(/\s+/)[0] || null,
    ...(estimatedLines ? { estimatedLines } : {}),
  };
}

const DISPATCH_MAP_RE = /^## Dispatch Map\b/;

// The `- Wave <n>: <rest>` lines of the plan's Dispatch Map, in file order. The map is the last such
// heading outside a code fence: the plan template puts it last, and a plan about devcycle may quote
// the heading, or a whole example map, anywhere else. A fence nobody closed is a slip, not an example,
// so it hides nothing. Returns null when no such heading exists.
export function dispatchMapWaves(planText) {
  const fences = lineFences(planText);
  const lines = planText.split("\n");
  const quoted = (i) => (fences[i]?.close ?? null) !== null;
  const heading = lines.findLastIndex((line, i) => !quoted(i) && DISPATCH_MAP_RE.test(line));
  if (heading === -1) return null;
  return [...lines.filter((_, i) => i >= heading && !quoted(i)).join("\n").matchAll(/^- Wave (\d+):\s*(.+)$/gm)]
    .map(([, wave, rest]) => ({ wave: Number(wave), rest }));
}

// Only a task named in a wave's own task list counts as assigned: a mention inside a dependency
// parenthetical, e.g. "- Wave 2: Task 3 (needs Task 1 and Task 2)", is a reference, not an
// assignment. Returns null -- distinct from an empty Map -- when no heading exists at all, which
// wave-disjointness-check reports as "cannot verify" rather than as a violation.
export function parseDispatchMap(planText) {
  const lines = dispatchMapWaves(planText);
  if (lines === null) return null;
  const waves = new Map();
  for (const { wave, rest } of lines) {
    const parenIdx = rest.indexOf("(");
    const taskListText = parenIdx === -1 ? rest : rest.slice(0, parenIdx);
    waves.set(wave, [...taskListText.matchAll(/Task (\d+)/g)].map((t) => Number(t[1])));
  }
  return waves;
}

const integersIn = (text) => [...text.matchAll(/\d+/g)].map((m) => Number(m[0]));

// The tasks a task waits on: the integers on the first line of its **Dependencies:** value, before
// that line's first `(`, which opens an explanation that may name other tasks. Only the first line
// counts because the last task's value otherwise runs on into the sections after the plan's tasks.
export function taskDependencies(block) {
  const line = (fieldValue(block, "Dependencies") ?? "").split("\n")[0].split("(")[0];
  return [...new Set(integersIn(line))];
}

const INTERFACE_ITEM_RE = /^-\s*(Consumes|Produces)\b(\s*\([^)]*\))?\s*:\s*(.*)$/;

// The items of a task's **Interfaces:** value, split by kind. An item runs over the indented lines
// below it; the producing tasks of a Consumes item are the integers in its `(Task N; ...)` label,
// ahead of the label's first `;`, which separates them from a note.
export function interfaceLines(block) {
  const consumes = [];
  const produces = [];
  let open = null;
  for (const line of (fieldValue(block, "Interfaces") ?? "").split("\n")) {
    const item = line.match(INTERFACE_ITEM_RE);
    if (item) {
      const owners = (item[2] ?? "").split(";")[0];
      open = { from: /\bTasks?\b/.test(owners) ? integersIn(owners) : [], text: item[3].trim() };
      (item[1] === "Consumes" ? consumes : produces).push(open);
    } else if (open && /^\s+\S/.test(line)) open.text = `${open.text} ${line.trim()}`;
    else open = null;
  }
  return { consumes, produces: produces.map(({ text }) => text) };
}

// One edge per dependency a task names that is itself another task of the plan.
export function planEdges(planText) {
  const blocks = taskBlocks(planText);
  const defined = new Set(blocks.map((b) => b.num));
  const edges = new Map();
  for (const { num, text } of blocks)
    for (const producer of taskDependencies(text))
      if (producer !== num && defined.has(producer)) edges.set(`${num}<${producer}`, { producer, consumer: num });
  return [...edges.values()].sort((a, b) => a.consumer - b.consumer || a.producer - b.producer);
}

// A red-green task's line naming the change that must turn one pinned test red, outside any fence
// (references/plan-task-format.md § The task block owns the form). The name runs to the last `":`.
const RED_IF_START_RE = /^\s*-\s*Red if\b/;
const RED_IF_RE = /^\s*-\s*Red if(?:\s+"(.+)")?:\s*(\S.*)$/;
export const isRedIfLine = (line) => RED_IF_START_RE.test(line);
// The whole form, as redIfLines counts it: anything that exempts a line from a check asks this, not isRedIfLine.
export const isRedIfForm = (line) => RED_IF_RE.test(line.trimEnd());

// The well-formed ones of a block; trimming the end drops the carriage return of a CRLF plan.
export function redIfLines(block) {
  const fences = lineFences(block);
  return block.split("\n").flatMap((line, i) => {
    const m = fences[i] ? null : line.trimEnd().match(RED_IF_RE);
    return m ? [{ name: m[1] ?? null, change: m[2] }] : [];
  });
}

// The class is the first word of a task's **Evidence:** value (references/evidence.md § The three
// evidence classes); a block with no Evidence field is not red-green.
export const isRedGreen = (block) => (fieldValue(block, "Evidence") ?? "").split(/\s+/)[0] === "red-green";

// Fence info words that name a programming language: a fence of any other kind (markdown, json, a
// shell session, output, no info word) holds quoted doc text or data, never a test.
export const TEST_CODE_INFO = new Set([
  "js", "mjs", "cjs", "javascript", "ts", "mts", "cts", "tsx", "jsx", "typescript", "py", "python", "go", "rs",
  "rust", "rb", "ruby", "java", "kt", "kotlin", "cs", "csharp", "php", "swift",
]);

// A line that declares or calls a test in any of the runners above. Each alternative is anchored to
// the line start so an implementation's `RE.test(x)`, a comment or an import never reads as a test.
// An `await`, `async`, `export [default]` or `const|let|var name =` prefix may precede the call
// (`await expect(f()).rejects`, `export const x = test(...)`), but the call itself must stay a bare
// runner call: `const ok = RE.test(x)` is still not a test. `.test(` counts only on the runner
// namespaces Deno, QUnit and Bun; a bare `assert expr` is a Python assert statement, and `async def
// test_` is covered by the `async` prefix. C# is read by its NUnit, xUnit and MSTest attributes and
// its `Assert.` calls; `Debug.Assert(` is production code.
export const TEST_IDIOM_RE = /^\s*(?:await\s+|async\s+|export\s+(?:default\s+)?|(?:const|let|var)\s+\w+\s*=\s*(?:await\s+)?)*(?:(?:test|it|describe)(?:\.\w+)*\s*\(|(?:Deno|QUnit|Bun)\.test\s*\(|assert\s*[.(]|assert[ \t]+\S|expect\s*\(|def test_|func Test|#\[test\]|\[(?:Test|TestCase|TestCaseSource|Fact|Theory|TestMethod|DataTestMethod)\s*[\](,]|Assert\.\w)/m;

// The 0-based line indexes of the fences a red-green task writes to state its failing test: a closed
// fence in a language, whose lines between the fence lines read as a test.
function exemptTestLines(text) {
  const exempt = new Set();
  let cursor = 0;
  for (const block of taskBlocks(text)) {
    const start = text.indexOf(block.text, cursor);
    cursor = start + block.text.length;
    if (!isRedGreen(block.text)) continue;
    const blockLines = block.text.split("\n");
    const firstLine = text.slice(0, start).split("\n").length - 1;
    for (const fence of fencedBlocks(block.text)) {
      if (fence.close === null || !TEST_CODE_INFO.has(fence.info)) continue;
      if (!TEST_IDIOM_RE.test(blockLines.slice(fence.open + 1, fence.close).join("\n"))) continue;
      for (let i = fence.open; i <= fence.close; i++) exempt.add(firstLine + i);
    }
  }
  return exempt;
}

// Bytes inside code fences (less any `exempt` lines), the fence lines themselves included, as a share
// of all bytes. Pairing is fencedBlocks': a ``` or ~~~ fence closes only on its own character, at
// least as long.
function shareOfFences(text, exempt = new Set()) {
  const total = Buffer.byteLength(text);
  if (total === 0) return 0;
  const owners = lineFences(text);
  const fenced = text.split(/(?<=\n)/).reduce((bytes, line, i) => bytes + (owners[i] && !exempt.has(i) ? Buffer.byteLength(line) : 0), 0);
  return Math.round((fenced / total) * 1000) / 1000;
}

export const fenceShare = (text) => shareOfFences(text);

// fenceShare less the fences a red-green task needs to state its failing test: a plan that follows
// the contract-only rule still carries those, so they cannot count against its proportion.
export const nonTestFenceShare = (planText) => shareOfFences(planText, exemptTestLines(planText));


// The wider list a task's own test files are recognised by: TEST_FILE_SUFFIXES plus the jsx, tsx and
// spec suffixes. blast-radius-check.mjs and taskTestCommand read it; the narrow-selector guard keeps
// the narrower TEST_FILE_SUFFIXES.
export const TEST_PATH_SUFFIXES = [...TEST_FILE_SUFFIXES, ".test.jsx", ".test.tsx", ".spec.ts", ".spec.js"];

const TEST_COMMAND_LINE_RE = /^\*\*Test command:\*\*[ \t]*(.*?)[ \t]*$/m;

export const pinnedTestCommand = (block) => block.match(TEST_COMMAND_LINE_RE)?.[1].match(SINGLE_SPAN_RE)?.[1].trim() || null;

// The task's own test run: a `**Test command:**` line holding one code span pins it; otherwise the
// last code span in a step line that names one of its test files and carries arguments. null when
// neither resolves; the coordinator derives it then.
export function taskTestCommand(block, files) {
  const pinned = pinnedTestCommand(block);
  if (pinned) return pinned;
  const tests = files.filter((f) => TEST_PATH_SUFFIXES.some((suffix) => f.endsWith(suffix)));
  let command = null;
  for (const line of block.split("\n").filter((l) => /^\s*- \[[ x]\] /.test(l)))
    for (const [, span] of line.matchAll(/`([^`]+)`/g))
      if (/\s/.test(span.trim()) && tests.some((t) => span.includes(t))) command = span.trim();
  return command;
}
