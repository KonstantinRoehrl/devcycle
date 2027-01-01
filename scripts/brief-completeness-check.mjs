#!/usr/bin/env node
// Pre-flight check for a devcycle plan: every "### Task N" block must carry the required
// dispatch fields, the Evidence value must name a valid class, a red-green task that creates a
// non-test source file must carry a stub step, a red-green task must pin its failing test code in a
// fenced block and list a test file in Files (or say why not), a Detail line must say why, "## Dispatch Map" must list every task (outside a draft), every
// pinned gate command must run the repo's required checks, and a Files block must meet the repo's gate rules (devcycle's own: an edited budgeted file lists the size baselines it trips and the decisions log
// that holds them), and a git command the dispatch guard denies an implementer fails when a step prescribes it
// and is a note where the brief only quotes it. A red-green task says what turns its pinned tests red. In a plan of two or more tasks a red-green or
// green-green task must also resolve a test command of its own, never the plan's gate, and
// step-commands.mjs holds the baseline-step and repo-wide step-command rules.
// Modeled on wave-disjointness-check.mjs; a brief missing a field makes the implementer guess.
// See references/evidence.md and playbooks/planning-waves.md.
import { readFileSync, existsSync } from "node:fs";
import { extname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  taskBlocks, parseDispatchMap, dispatchMapWaves, filesFieldValue, fieldValue, verificationGate, verificationGateField, conventionCommand,
  createdFiles, testFiles, lineFences, fencedBlocks, isRedGreen, isRedIfForm, redIfLines, taskFileMap, taskTestCommand,
} from "../src/execute/task-files.mjs";
import { SHELL_FENCE_INFO, COMMAND_LINE_RE, briefCommands, logicalLines, baselineErrors, fenceInStep, stepLines, wideCommandNotes } from "./step-commands.mjs";
import { negatedLead } from "../src/plan/plan-relations.mjs";
import { gateRuleGaps, gapRemedy, gapSubject, loadGateRules } from "../src/plan/gate-rules-check.mjs";
import { isMain } from "./is-main.mjs";
import { testFileClass } from "./generated-paths.mjs";
import { SOURCE_EXTENSIONS } from "./hygiene-scanners.mjs";
import { extractTestUnits } from "./hygiene-test-units.mjs";
import { readJson } from "../src/core/json-file.mjs";

const REQUIRED_FIELDS = ["Files", "Interfaces", "Dependencies", "Evidence", "Quality constraints"];
// The evidence classes references/evidence.md defines; evidence-completeness-check.mjs reads them here too.
export const VALID_EVIDENCE_CLASSES = ["red-green", "green-green", "convention"];

// The required-checks manifest (references/evidence.md § File-backed evidence): substrings every
// whole-gate command must contain. One reader for both holders — this plan-time check and
// evidence-completeness-check.mjs's capture-time one — so the two never disagree on the list.
// Returns null when the manifest is absent, the documented no-op.
export const REQUIRED_CHECKS_PATH = "tests/fixtures/required-gate-checks.json";
export function readRequiredChecks(path) {
  if (!existsSync(path)) return null;
  let checks;
  try {
    checks = readJson(path);
  } catch (e) {
    throw new Error(`${path}: invalid JSON (${e.message})`);
  }
  if (!Array.isArray(checks) || !checks.every((c) => typeof c === "string"))
    throw new Error(`${path}: must be a JSON array of command substrings`);
  return checks;
}
export const missingRequiredChecks = (command, checks) => checks.filter((c) => !command.includes(c));

// #322: a gate pinned narrower than the manifest is caught here, where it is first written, rather
// than after the implementer has captured it. The header gate covers every test-class task; a
// convention task pins its own command.
function requiredCheckErrors(planText, blocks, repoRoot) {
  let checks;
  try {
    checks = readRequiredChecks(join(repoRoot, REQUIRED_CHECKS_PATH));
  } catch (e) {
    return [e.message];
  }
  if (!checks) return [];
  const pinned = [["the **Verification gate:**", verificationGate(planText)]];
  for (const { num, text } of blocks)
    pinned.push([`Task ${num}: convention command`, conventionCommand(fieldValue(text, "Evidence") ?? "")]);
  return pinned
    .filter(([, cmd]) => cmd)
    .flatMap(([who, cmd]) =>
      missingRequiredChecks(cmd, checks).map(
        (check) =>
          `${who} \`${cmd}\` omits required gate check "${check}" (${REQUIRED_CHECKS_PATH}) — pin the whole gate, ` +
          "which runs every check the manifest lists (references/evidence.md § File-backed evidence)",
      ),
    );
}

// **Files:** is read by task-files.mjs, which owns that grammar for every plan gate. Deciding it
// here too is how this gate came to accept declarations wave-disjointness then called missing.
function readField(block, field) {
  return field === "Files" ? filesFieldValue(block) : fieldValue(block, field);
}

// The header's whole-gate line (playbooks/planning-waves.md § plan header): gateCommand resolves
// every test-class task's gate from it, so a plan without it leaves the capture helper, the evidence
// check and the green gate no command to agree on.
function gateLineErrors(planText) {
  const raw = verificationGateField(planText);
  if (raw === null)
    return ["missing **Verification gate:** line in the plan header — add the repo's whole verification gate as one backtick-quoted command before the first task"];
  if (verificationGate(planText) === null)
    return [`**Verification gate:** must be exactly one backtick-quoted command, got: ${raw || "(empty)"}`];
  return [];
}

// #276: a brief that prescribes a git command the dispatch guard denies costs the implementer a
// round of rewrites. The guard itself is the classifier, resolved beside this script so the
// installed plugin's own hook answers, never a second allowlist that drifts from it. The guarded
// origins share one allowlist, so the implementer's verdict covers them all. Only a prescribed command
// fails the plan: most hits on real plans quote a denied spelling (docs/decisions/README.md, 2026-12-28).
const GUARD_HOOK = fileURLToPath(new URL("../hooks/block-destructive-git.mjs", import.meta.url));
const GUARDED_ORIGIN = "devcycle:implementer";
const GIT_WORD_RE = /\bgit\b/;
const EVIDENCE_LINE_RE = /^\*\*Evidence:\*\*/;

// "run", unless it is forbidden: "do not run", "**never** run".
const UNFORBIDDEN_RUN = `(?<!${negatedLead("[\\s*]")}[\\s*]+)\\brun`;
const RUN_BEFORE_SPAN_RE = new RegExp(`${UNFORBIDDEN_RUN}:?\\s*\`+\\s*$`, "i");
const ASKS_TO_RUN_RE = new RegExp(`${UNFORBIDDEN_RUN}\\b`, "i");

// Every command that names git, mapped to whether a step prescribes it: a line of a step's shell fence
// (`fenceInStep`), or a span right after an unforbidden "run" in a step or below it, `Red if` lines
// aside. A command prescribed once stays prescribed where it is also quoted. A fence that is not a shell's
// holds test code whose git runs through execFileSync, which a Bash hook never sees. The task's convention
// command is skipped on its **Evidence:** line only, where the capture helper runs it as its own child
// process; a step that has the implementer type it is still scanned.
function gitCommands(block) {
  const convention = conventionCommand(fieldValue(block, "Evidence") ?? "");
  const lines = block.split("\n");
  const fences = lineFences(block);
  const [firstStep = Infinity] = stepLines(block);
  const asksToRun = (text) => ASKS_TO_RUN_RE.test(text);
  const isPrescribed = ({ line, command }) => line >= firstStep
    && (fences[line] !== null
      ? fenceInStep(block, fences[line].open, asksToRun)
      : !isRedIfForm(lines[line]) && lines[line].split(command).slice(0, -1).some((before) => RUN_BEFORE_SPAN_RE.test(before)));
  const commands = new Map();
  for (const found of briefCommands(block)) {
    if (!GIT_WORD_RE.test(found.command) || (found.command === convention && EVIDENCE_LINE_RE.test(lines[found.line]))) continue;
    commands.set(found.command, commands.get(found.command) || isPrescribed(found));
  }
  return commands;
}

function guardDenial(command, { repoRoot, hookPath = GUARD_HOOK }) {
  const input = JSON.stringify({ agent_type: GUARDED_ORIGIN, cwd: repoRoot, tool_input: { command } });
  const r = spawnSync(process.execPath, [hookPath], { input, encoding: "utf8", cwd: repoRoot, timeout: 10_000 });
  if (r.error) return { denied: false, error: r.error.message };
  if (r.status !== 0) return { denied: false, error: `exit ${r.status}${r.stderr.trim() ? `: ${r.stderr.trim().split("\n")[0]}` : ""}` };
  const out = r.stdout.trim();
  if (!out) return { denied: false };
  let decision;
  try {
    decision = JSON.parse(out)?.hookSpecificOutput;
  } catch {
    return { denied: false, error: `unparsable hook output: ${out.slice(0, 80)}` };
  }
  if (decision?.permissionDecision !== "deny") return { denied: false };
  // The hook echoes the command after its reason; the note already names it.
  return { denied: true, reason: String(decision.permissionDecisionReason ?? "").replace(/ command: [\s\S]*$/, "") };
}

export function guardDenials(blocks, { repoRoot, hookPath = GUARD_HOOK }) {
  const verdicts = new Map();
  const findings = [];
  const notes = [];
  for (const { num, text } of blocks) {
    for (const [command, prescribed] of gitCommands(text)) {
      if (!verdicts.has(command)) verdicts.set(command, guardDenial(command, { repoRoot, hookPath }));
      const verdict = verdicts.get(command);
      if (verdict.error) {
        notes.push(`Task ${num}: the guard leg could not classify \`${command}\` (${verdict.error}) — check it against hooks/block-destructive-git.mjs by hand`);
      } else if (verdict.denied) {
        const denied = `\`${command}\`, which the dispatch guard denies an implementer — ${verdict.reason} `;
        if (prescribed)
          findings.push(`Task ${num}: prescribes ${denied}Rewrite it as a command a guarded dispatch may run (playbooks/executing-waves.md step 2); ` +
            "content a step only writes into a file goes in a fence not labelled as shell");
        else notes.push(`Task ${num}: names ${denied}A note, because no step says to run it`);
      }
    }
  }
  return { findings, notes };
}

// #321: a red-green task that creates its module under test needs a stub step, or its red is a
// missing-module error that passes vacuously once the file exists (references/evidence.md § The
// three evidence classes). Code extensions only: a created doc, fixture or config never runs, and a
// `.d.ts` declaration file has no runtime to stub.
const DECLARATION_FILE_RE = /\.d\.[mc]?ts$/i;
const STUB_RE = /\bstub/i;

function stubErrors(num, block) {
  if (!isRedGreen(block)) return [];
  const files = filesFieldValue(block);
  if (!files) return [];
  const created = [...createdFiles(files)].filter((path) => SOURCE_EXTENSIONS.has(extname(path).toLowerCase()) && !DECLARATION_FILE_RE.test(path) && testFileClass(path) === null);
  if (created.length === 0 || STUB_RE.test(block.replace(files, ""))) return [];
  return [
    `Task ${num}: **Evidence:** red-green creates ${created[0]} but no step writes a stub for it — add a step before the ` +
      "failing test that writes a minimal stub, so the red is an assertion failure rather than a missing module " +
      "(references/evidence.md § The three evidence classes)",
  ];
}

// #545: the implementer touches only the listed files, so a test file left out is one it may not write.
// Outside `Test:` only a code file counts, not a fixture or doc under a test directory.
// A fenced override line is a quoted example, not a declaration.
const TEST_OVERRIDE_RE = /^\s*-\s*Test-file override:\s*(.*)$/;
// Languages tests are written in that SOURCE_EXTENSIONS, read by other scans, does not list: pgTAP, bats, Gherkin.
const TEST_ONLY_EXTENSIONS = new Set([".sql", ".bats", ".feature"]);

function testFileErrors(num, block, files) {
  if (!isRedGreen(block)) return [];
  const fences = lineFences(block);
  const override = block.split("\n").map((line, i) => (fences[i] ? null : line.match(TEST_OVERRIDE_RE))).find(Boolean);
  if (override) return override[1].trim() ? [] : [`Task ${num}: malformed override (needs "- Test-file override: <reason>")`];
  const field = filesFieldValue(block);
  const isTestCode = (path) => {
    const ext = extname(path).toLowerCase();
    return (SOURCE_EXTENSIONS.has(ext) || TEST_ONLY_EXTENSIONS.has(ext)) && testFileClass(path) !== null;
  };
  if (!field || testFiles(field).size > 0 || files.some(isTestCode)) return [];
  return [
    `Task ${num}: **Evidence:** red-green lists no test file in **Files:** — add a \`Test:\` entry, or a \`- Test-file override: <reason>\` line ` +
      "when its tests sit inside a listed source file (references/plan-task-format.md § The task block)",
  ];
}

// `**Detail:** code-pinned — <reason>` marks a task whose pinned code leaves behaviour the tests do not
// fix; the older `interface-pinned — <reason>` (#331) lets a red-green task describe its implementation
// in prose while its interfaces, failing test code and gate commands stay pinned
// (references/plan-task-format.md § No placeholders). This checks the declaration; the task reviewer
// judges behaviour the tests leave open. Only a line that opens with the label declares it: a brief that
// quotes the form mid-sentence, as a plan about this very check does, declares nothing.
export const DETAIL_VALUES = ["code-pinned", "interface-pinned"];
const DETAIL_LINE_RE = /^\*\*Detail:\*\*[ \t]*(.*)$/m;
const DETAIL_RE = /^(\S+)(?:\s+(?:—|--|-)\s*(.*))?$/;

function detailErrors(num, block) {
  const line = block.match(DETAIL_LINE_RE);
  if (line === null) return [];
  const detail = line[1].trim();
  const m = detail.match(DETAIL_RE);
  if (!m || !DETAIL_VALUES.includes(m[1]))
    return [`Task ${num}: **Detail:** must be \`code-pinned — <reason>\`, got: ${detail || "(empty)"}`];
  const errors = [];
  if (!m[2]?.trim()) errors.push(`Task ${num}: **Detail:** ${m[1]} needs a reason after the dash, e.g. \`code-pinned — the recovery order is not fixed by the tests\``);
  if (m[1] === "interface-pinned" && !isRedGreen(block))
    errors.push(`Task ${num}: **Detail:** interface-pinned is allowed only on a red-green task, whose failing test pins the behaviour`);
  return errors;
}

// A red-green task's brief is where its failing test lives: the implementer works test-first from it
// (references/plan-task-format.md § No placeholders). A fence holding only the gate command does not
// pin it, so a shell- or output-labelled fence is not test code, and neither is an unlabelled or
// plain-text one of nothing but command and output lines. Kept apart from SHELL_FENCE_INFO, which
// also decides what the guard leg scans: an `output` fence quotes output, it does not prescribe a command.
// `text`, `plaintext` and `txt` are ambiguous (output, or test-table rows to edit), so they are
// judged by their lines like an unlabelled fence.
// `diff` stays out on purpose: a plan may pin its failing test as a patch, so a `diff` fence is read as code.
// Accepted limit: a code-labelled fence (`js`) holding only the command as a string passes, and so does a
// `diff` fence holding only the command or its output; judging what a language's code asserts, or what a
// patch adds, is not this check's job.
const NON_TEST_FENCE_INFO = new Set([
  ...SHELL_FENCE_INFO, "shell-session", "sh-session", "shellsession", "bash-session", "terminal", "powershell", "pwsh", "ps1",
  "bat", "cmd", "batch", "ksh", "dash", "fish", "output", "stdout", "stderr", "log", "tap",
]);
const JUDGED_BY_LINES_INFO = new Set(["", "text", "plaintext", "txt"]);
// What a test runner prints, per runner. node: the ✖ ✔ ℹ ▶ marks, TAP `ok 1`/`not ok 1`, an assertion or Error
// line, and the `Expected:`/`Actual:` lines of a failure diff. pytest: a `====` banner, `E   ` assertion lines,
// `FAILED`/`PASSED`/`ERROR`, a `<file>.py F.` progress line and `<n> failed`/`<n> passed`. go: `=== RUN`,
// `--- FAIL`, FAIL/PASS and `ok  <package>  <duration>s`. cargo: `running <n> tests`, `test <name> ... ` and
// `test result:`. npm: the `> ` script echo (its `npm ERR!`/`npm error` lines already read as commands). Case-sensitive apart from the first letter
// of expected/actual/received, so a test line such as `ok(value)` is never read as output. `#` comments are
// dropped separately.
const OUTPUT_LINE_RE = new RegExp(
  "^(?:[✖✔ℹ▶]|(?:not )?ok \\d|AssertionError\\b|\\w*Error:|(?:FAIL|PASS)\\b|(?:FAILED|PASSED|ERROR)\\b" +
    "|={3,}|---\\s+(?:FAIL|PASS)\\b|E {2,}|(?:[Ee]xpected|[Aa]ctual|[Rr]eceived) *:" +
    "|running \\d+ tests?\\b|test result:|test \\S+ \\.\\.\\. |ok\\s+\\S+\\s+[\\d.]+s\\b|> " +
    "|\\S+\\.py [.FEsx]+$|\\d+ (?:passed|failed)\\b)",
);

function holdsTestCode(block, fence) {
  if (NON_TEST_FENCE_INFO.has(fence.info)) return false;
  if (!JUDGED_BY_LINES_INFO.has(fence.info)) return true;
  return logicalLines(block.split("\n").slice(fence.open + 1, fence.close ?? undefined))
    .map(({ text }) => text)
    .filter((line) => line !== "" && !line.startsWith("#"))
    .some((line) => !COMMAND_LINE_RE.test(line) && !OUTPUT_LINE_RE.test(line));
}

function fenceErrors(num, block) {
  if (!isRedGreen(block) || fencedBlocks(block).some((fence) => holdsTestCode(block, fence))) return [];
  return [`Task ${num}: a red-green task pins the failing test itself in a fenced block, not only the gate command (references/plan-task-format.md § No placeholders)`];
}

// #719: a pinned test names the change that must turn it red (references/evidence.md § The three evidence
// classes says why). The gate proves the lines exist; the task reviewer judges them. A fence's language picks the
// test reader's file name, and one that reader cannot read counts no tests.
const UNIT_FILE_BY_INFO = new Map(Object.entries({
  "a.test.mjs": ["js", "mjs", "cjs", "javascript", "jsx"], "a.test.ts": ["ts", "mts", "cts", "tsx", "typescript"],
  "test_a.py": ["py", "python"], "a_test.go": ["go"], "a_test.rs": ["rs", "rust"], "ATests.cs": ["cs", "csharp"], "ATest.java": ["java"],
}).flatMap(([file, infos]) => infos.map((info) => [info, file])));

function pinnedTestCount(block) {
  const lines = block.split("\n");
  return fencedBlocks(block).reduce((count, { info, open, close }) => {
    const file = UNIT_FILE_BY_INFO.get(info);
    return file ? count + extractTestUnits(file, lines.slice(open + 1, close ?? undefined).join("\n")).filter((unit) => unit.kind === "test").length : count;
  }, 0);
}

function redIfGaps(num, block) {
  if (!isRedGreen(block)) return { errors: [], notes: [] };
  const stated = redIfLines(block).length;
  if (stated === 0)
    return { notes: [], errors: [`Task ${num}: no line says what turns its pinned tests red — add \`- Red if "<test name>": <change>\` per test, outside the fence (references/plan-task-format.md § The task block)`] };
  const pinned = pinnedTestCount(block);
  return { errors: [], notes: stated < pinned ? [`Task ${num}: ${stated} \`Red if\` line(s) for ${pinned} pinned tests — each test needs its own`] : [] };
}

// wave-setup.mjs pulls ready tasks forward from later Dispatch-Map waves, so any plan of two or more
// tasks can run two at once; a task whose capture would fall back to the whole gate then serialises
// on the shared checkout. A convention task is exempt: its capture runs its own parenthetical command.
function testCommandErrors(num, block, files, planText) {
  const evidenceClass = (fieldValue(block, "Evidence") ?? "").split(/\s+/)[0];
  if (evidenceClass !== "red-green" && evidenceClass !== "green-green") return [];
  const command = taskTestCommand(block, files);
  if (command === null)
    return [`Task ${num}: no test command resolves — add a **Test command:** line holding one code span that runs the task's own tests (references/plan-task-format.md § The task block)`];
  if (command === verificationGate(planText))
    return [`Task ${num}: its test command is the plan's **Verification gate:**, so it narrows nothing — name the task's own tests and their direct importers`];
  return [];
}

// Every wave boundary is a session restart under unattended drive, so a wave after the first says in
// parentheses why it waits (playbooks/planning-waves.md § Execution strategy). Report-only: whether
// the reason is a good one is the plan reviewer's call.
function waveReasonNotes(planText) {
  return (dispatchMapWaves(planText) ?? [])
    .slice(1)
    .filter(({ rest }) => !/\(.+\)/.test(rest))
    .map(({ wave }) => `Wave ${wave}: no reason in parentheses — say why it waits (playbooks/planning-waves.md § Execution strategy)`);
}

// repoRoot is the work tree whose required-checks manifest applies; plan-check passes its own. A `draft` is
// one task file: the plan-level header gate, required-checks and Dispatch Map checks wait for the assembled plan.
export function briefCompletenessLeg(planText, { planPath, repoRoot = process.cwd(), draft = false }, { includeGateRules = true } = {}) {
  const errors = [];
  const blocks = taskBlocks(planText);
  if (blocks.length === 0) {
    return { findings: [`no "### Task N" blocks found in ${planPath}`], ok: "", notes: [] };
  }
  if (!draft) errors.push(...gateLineErrors(planText), ...requiredCheckErrors(planText, blocks, repoRoot));

  // The stub and guard legs read only a task's own brief; the other legs keep the whole-block read.
  const ownBriefs = taskBlocks(planText, { stopAtPlanSection: true });
  const filesByTask = taskFileMap(planText);
  const wideNotes = [];
  const redIfNotes = [];
  for (const [index, { num, text: block }] of blocks.entries()) {
    for (const field of REQUIRED_FIELDS) {
      const val = readField(block, field);
      if (val === null) errors.push(`Task ${num}: missing **${field}:** field`);
      else if (val === "") errors.push(`Task ${num}: **${field}:** field is empty`);
    }
    const evidence = fieldValue(block, "Evidence");
    if (evidence) {
      const evidenceClass = evidence.split(/\s+/)[0];
      if (!VALID_EVIDENCE_CLASSES.includes(evidenceClass)) {
        errors.push(`Task ${num}: **Evidence:** does not name a valid class (${VALID_EVIDENCE_CLASSES.join(" | ")})`);
      } else if (evidenceClass === "convention" && conventionCommand(evidence) === null) {
        errors.push(
          `Task ${num}: **Evidence:** convention must carry its gate command as exactly one code span, ` +
            `convention (\`<cmd>\`), not prose, a procedure or a capture redirect; got: ${evidence.split("\n")[0]} ` +
            "(references/evidence.md § The three evidence classes)",
        );
      }
    }
    const files = [...(filesByTask.get(num) ?? [])];
    const own = ownBriefs[index].text;
    errors.push(...stubErrors(num, own), ...fenceErrors(num, own), ...testFileErrors(num, own, files), ...detailErrors(num, own));
    const redIf = redIfGaps(num, own);
    errors.push(...redIf.errors);
    redIfNotes.push(...redIf.notes);
    if (!draft && blocks.length >= 2) errors.push(...testCommandErrors(num, block, files, planText));
    if (!draft) {
      errors.push(...baselineErrors(num, own, planText));
      wideNotes.push(...wideCommandNotes(num, own, files, { planText, repoRoot }));
    }
  }

  // An incomplete Files block is not only a missing field: a brief that mandates doc growth but
  // never lists the baseline fixture that growth trips hands the implementer a validate.mjs
  // failure the brief itself caused. gate-rules-check.mjs owns the join and the repo's own rules
  // file (tests/fixtures/gate-rules.json) owns what it requires -- deciding it here too is the
  // drift duplication-check.mjs exists to stop. A repo with no rules file is not checked.
  const gateNotes = [];
  if (includeGateRules) {
    const { rules, error } = loadGateRules(repoRoot);
    if (error) {
      errors.push(error);
    } else if (rules) {
      try {
        const { gaps, notes } = gateRuleGaps(planText, rules);
        for (const gap of gaps) errors.push(`Task ${gap.task}: **Files:** ${gapSubject(gap)} — ${gapRemedy(gap)}`);
        gateNotes.push(...notes);
      } catch (e) {
        errors.push(e.message);
      }
    }
  }

  const waves = draft ? undefined : parseDispatchMap(planText);
  if (waves === null) {
    errors.push('missing "## Dispatch Map" section');
  } else if (waves) {
    const mapped = new Set([...waves.values()].flat());
    for (const { num } of blocks) {
      if (!mapped.has(num)) errors.push(`Task ${num}: not listed in the ## Dispatch Map`);
    }
  }

  const guard = guardDenials(ownBriefs, { repoRoot });
  return {
    findings: [...errors, ...guard.findings],
    ok: `ok -- ${blocks.length} task(s), all required fields present`,
    notes: [...guard.notes, ...redIfNotes, ...wideNotes, ...gateNotes, ...(draft ? [] : waveReasonNotes(planText))],
  };
}

function main() {
  const planPath = process.argv[2];
  if (!planPath) {
    console.error("usage: node scripts/brief-completeness-check.mjs <plan-file>");
    process.exit(1);
  }
  if (!existsSync(planPath)) {
    console.error(`brief-completeness-check: plan file not found: ${planPath}`);
    process.exit(1);
  }

  const { findings, ok, notes } = briefCompletenessLeg(readFileSync(planPath, "utf8"), { planPath });
  for (const n of notes) console.error(`brief-completeness-check: note: ${n}`);
  if (findings.length > 0) {
    for (const f of findings) console.error(`brief-completeness-check: ${f}`);
    process.exit(1);
  }
  console.log(`brief-completeness-check: ${ok}`);
  process.exit(0);
}

if (isMain(import.meta.url, process.argv[1])) main();
