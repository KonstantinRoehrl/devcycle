// Golden path — structural, deterministic, node-only. This fixture asserts that the
// pipeline's artifacts and wiring hold together across every stage transition: a section
// exists, an owner is cited, a script or exact command is invoked, an enum or table
// matches its owner. It pins structure, never prose, and proves no model behaviour —
// nothing here shows a stage produces good output.
//
// Why a new file rather than an existing one: every other suite under tests/unit/ is scoped
// to one script (validate, doctor, redaction-check, ...), whereas these assertions cut
// across the whole surface — commands, playbooks, references, agents and workflows — and
// belong to no single script. Adding new assertions here is the intended path:
// they go in this file rather than a parallel golden-path suite.
import { DECLINE_LABELS, GO_LABELS } from "../../hooks/lib/drive-start.mjs";
import { INTEGRATION_BRANCHES } from "../../scripts/branch-names.mjs";
import { CURRENT_FORMAT } from "../../scripts/cycle-format.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join, posix } from "node:path";
import { spawnSync } from "node:child_process";
import { DESIGN_DOC } from "../../scripts/doc-paths.mjs";
import { PLAYBOOK_STAGE } from "../../scripts/doctor.mjs";
import { HANDLER_NAMES } from "../../scripts/dream.mjs";
import { ROSTER } from "../../scripts/resolve-knobs.mjs";
import { closure } from "../../scripts/context-closure.mjs";
import { PLUGIN_ROOT_PLACEHOLDER } from "../../scripts/citation-grammar.mjs";
import { sentences } from "../../scripts/citation-grammar.mjs";
import { sectionText } from "../../scripts/md-sections.mjs";
import { EFFORT_CAP, fastTierId, loadPolicy, newestPricedId, resolveRole } from "../../scripts/model-policy.mjs";
import { gitToplevel } from "../../src/core/git-identity.mjs";
import { repoSlug } from "../../src/core/run-store.mjs";
import { SEVERITIES } from "../../src/core/pure/severities.mjs";
import { UNTRACKED_OUTCOME } from "../../scripts/task-ledger.mjs";
import { makeTempDir } from "../../scripts/temp-dir.mjs";
import { commitAll, makeRepo, sh, writeInto } from "./helpers.mjs";

const root = process.cwd();
const read = (p) => readFileSync(join(root, p), "utf8");

// Structural anchors for instruction prose. An anchor pins that a section exists, an owner is cited or a
// script is invoked, so the wording around it can change without failing a test.
// A heading of any level whose text — `#` marks and surrounding `*`/`` ` `` removed — equals `heading`.
// Built on `sectionTree`, so a heading-shaped line inside a fence does not count.
const hasHeading = (file, heading) =>
  sectionTree(read(file)).some((s) => s.level > 0 && s.heading.replace(/^#+\s*/, "").replace(/^[*`]+|[*`]+$/g, "").trim() === heading);
// The file names `target` inside a code span, or after the `${CLAUDE_PLUGIN_ROOT}/` read prefix.
const citesPath = (file, target) => {
  const text = read(file);
  return text.includes(`\${CLAUDE_PLUGIN_ROOT}/${target}`) || [...text.matchAll(/`([^`\n]+)`/g)].some((m) => m[1].includes(target));
};
// The file runs `scripts/<script>`, under the plugin root or from a repo checkout.
const invokesScript = (file, script) => {
  const text = read(file);
  return text.includes(`node "\${CLAUDE_PLUGIN_ROOT}/scripts/${script}"`) || text.includes(`node scripts/${script}`);
};

const stages = (read("commands/cycle.md").match(/stage:\s*<([a-z|-]+)>/)?.[1] ?? "").split("|").filter(Boolean);

// `references/stages.json` owns every stage's entry. commands/cycle.md runs scripts/stage-entry.mjs at
// each transition; commands/continue.md follows the same lines resume-check.mjs prints.
const STAGE_ENTRY_REF = "${CLAUDE_PLUGIN_ROOT}/scripts/stage-entry.mjs";
const RESUME_CHECK_REF = "${CLAUDE_PLUGIN_ROOT}/scripts/resume-check.mjs";
const stageEntries = () =>
  new Map(Object.entries(JSON.parse(read("references/stages.json"))).map(([stage, spec]) => [stage, spec.entry]));

// --- deriving a matcher from a documented template -------------------------------------
// Several formats in this surface are pinned as one literal template line in the reference
// that owns them (the ledger's event line, the loop-status line). Tests below derive their
// matcher from that line rather than restating it, so deleting or editing the template is a
// test failure instead of a silent divergence.
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A `<...>` placeholder is either an enum of literal values (`<dispatched|committed>`) or the
// *kind* of value that goes there (`<commit-sha|file|none>` — a sha, a path, or `none`). A
// placeholder naming any of these kinds matches a token rather than the kind's own name.
const KIND_WORDS = new Set(["commit-sha", "file", "id", "short", "destination", "count", "n", "cap", "sha", "path"]);

const atom = (name) => {
  const n = name.trim();
  if (/ISO-8601/.test(n)) return "\\d{4}-\\d{2}-\\d{2}T[\\d:]+Z";
  if (/ or none$/.test(n)) return `(?:${atom(n.replace(/ or none$/, ""))}|none)`;
  if (n === "n" || n === "cap" || n === "count") return "\\d+";
  if (n === "short") return ".+"; // a one-line outcome, which may carry spaces
  const parts = n.split("|");
  if (parts.length > 1 && !parts.some((p) => KIND_WORDS.has(p))) return `(?:${parts.map(esc).join("|")})`;
  return "\\S+";
};

const shapeFromTemplate = (template) =>
  new RegExp("^" + template.split(/<([^>]+)>/).map((part, i) => (i % 2 ? atom(part) : esc(part))).join("") + "$");

test("the stage enum is non-empty and every stage is lowercase-kebab", () => {
  assert.ok(stages.length > 0, "no stage enum found in commands/cycle.md");
  for (const s of stages) assert.match(s, /^[a-z][a-z-]*$/);
});

// `done` is the closed state: no playbook resumes it, and cycle.md closes the state file at
// it. Every other stage in the enum must route somewhere real from both entry points.
const TERMINAL = "done";

// Where a stage's entry sends the run: a playbook file that exists on disk, or an upstream skill
// devcycle delegates the stage to wholesale.
const routesSomewhere = (entry) => ({
  ok: (entry.startsWith("playbooks/") && existsSync(join(root, entry))) || /^superpowers:[a-z-]+$/.test(entry),
  paths: entry.startsWith("playbooks/") ? [entry] : [],
});

// Each stage, as `/devcycle:cycle` itself resolves it: an entry in the numbered stage walk.
// The short path (`fast-path`) bypasses the walk on confirmation and carries no
// numbered entry of its own; every stage's actual playbook comes from `references/stages.json`.
const cycleRoutes = () => {
  const text = read("commands/cycle.md");
  const routes = new Map();
  const walk = text.split("\n## Stage walk\n")[1] ?? "";
  for (const item of walk.split(/\n(?=\d+\. )/)) {
    const stage = item.match(/^\d+\. \*\*([a-z-]+)\*\*/)?.[1];
    if (stage) routes.set(stage, item);
  }
  return routes;
};

test("cycle.md itself routes every stage in its enum to a playbook that exists", () => {
  const cycle = read("commands/cycle.md");
  assert.ok(cycle.includes("`stage: done`"), "cycle.md no longer names the terminal stage");
  assert.ok(
    cycle.includes(STAGE_ENTRY_REF),
    "commands/cycle.md no longer runs scripts/stage-entry.mjs, which prints each stage's entry from references/stages.json"
  );
  const walked = cycleRoutes();
  const entries = stageEntries();
  for (const s of stages) {
    if (s === TERMINAL) continue;
    if (s !== "fast-path" && s !== "receiving-review")
      assert.ok(walked.get(s), `commands/cycle.md names stage "${s}" in its enum but has no numbered walk entry for it`);
    const entry = entries.get(s);
    assert.ok(entry, `references/stages.json has no entry for "${s}" for commands/cycle.md's walk to enter through`);
    const { ok, paths } = routesSomewhere(entry);
    assert.ok(ok, `references/stages.json routes stage "${s}" to no playbook that exists (found: ${paths.join(", ") || entry})`);
  }
});

test("continue routes every resumable stage to a playbook that exists, through the lines resume-check prints", () => {
  const continueText = read("commands/continue.md");
  assert.ok(
    continueText.includes(RESUME_CHECK_REF) && continueText.includes("`entry:`") && continueText.includes("`note:`"),
    "commands/continue.md no longer follows the `entry:` and `note:` lines resume-check.mjs prints"
  );
  const entries = stageEntries();
  for (const s of stages) {
    if (s === TERMINAL) {
      assert.ok(!entries.has(s), `references/stages.json offers to resume the terminal stage "${s}"`);
      continue;
    }
    const entry = entries.get(s);
    assert.ok(entry, `references/stages.json has no entry for stage "${s}"`);
    const { ok, paths } = routesSomewhere(entry);
    assert.ok(ok, `references/stages.json resumes stage "${s}" into no playbook that exists (found: ${paths.join(", ") || entry})`);
  }
});

// A stage entered through an upstream skill has no devcycle playbook to read handoff.md for it, so
// each command that walks it must, in the sentence that names the boundary — held per file, so
// one command's read never covers for the other's.
const HANDOFF_REF = 'scripts/read-section.mjs" references/handoff.md at-a-boundary';
const sectionOf = (text, heading) => text.split(`\n## ${heading}\n`)[1]?.split("\n## ")[0] ?? "";

test("cycle.md reads references/handoff.md in the stage-walk sentence naming the skill-entered stages", () => {
  const skillStages = [...stageEntries()].filter(([, entry]) => entry.startsWith("superpowers:")).map(([stage]) => stage);
  assert.ok(skillStages.length > 0, "references/stages.json enters no stage through a skill — this check would pass vacuously");
  const boundary = sentences(sectionOf(read("commands/cycle.md"), "Stage walk")).find(
    (s) => s.text.includes("boundary") && skillStages.every((stage) => s.text.includes(stage))
  );
  assert.ok(boundary, `commands/cycle.md § Stage walk no longer names the skill-entered stages (${skillStages.join(", ")}) at a boundary`);
  assert.ok(boundary.text.includes(HANDOFF_REF), `the skill-entered stages' boundary carries no read of references/handoff.md: "${boundary.text}"`);
});

test("continue.md's stage-boundary sentence reads references/handoff.md", () => {
  const boundary = sentences(sectionOf(read("commands/continue.md"), "Resume")).find((s) => s.text.includes("stage boundary"));
  assert.ok(boundary, "commands/continue.md § Resume no longer names the stage boundary");
  assert.ok(boundary.text.includes(HANDOFF_REF), `continue.md's stage boundary carries no read of references/handoff.md: "${boundary.text}"`);
});

// A session resumed through /devcycle:continue never loads cycle.md, so each command carries its own.
test("every command reads references/output.md for how it reports", () => {
  for (const f of readdirSync(join(root, "commands")).filter((f) => f.endsWith(".md")))
    assert.ok(
      read(`commands/${f}`).includes("Report per `${CLAUDE_PLUGIN_ROOT}/references/output.md`."),
      `commands/${f} carries no "Report per" read of references/output.md`
    );
});

// The stage-entry failure path's resume.md read fires only on a non-zero exit; the first state-file
// write needs its own, or the file's shape is unreachable on the normal path.
test("cycle.md's first state-file write reads references/resume.md for the shape", () => {
  const cycle = read("commands/cycle.md");
  assert.ok(closure("commands/cycle.md", { follow: "refs", root }).files.includes("references/resume.md"));
  const section = sectionOf(cycle, "Before the first confirmation");
  const write = sentences(section).find((s) => s.text.includes("write `.devcycle/state.md`"));
  assert.ok(write, "commands/cycle.md § Before the first confirmation no longer writes `.devcycle/state.md`");
  assert.ok(write.text.includes('scripts/read-section.mjs" references/resume.md the-state-file'), `the state-file write carries no read of the state file's shape: "${write.text}"`);
});

test("every playbook path referenced anywhere in the surface resolves", () => {
  for (const dir of ["commands", "playbooks", "references", "agents"])
    for (const f of readdirSync(join(root, dir))) {
      if (!f.endsWith(".md")) continue;
      const text = read(`${dir}/${f}`);
      for (const [, target] of text.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/(playbooks\/[A-Za-z0-9._-]+\.md)/g))
        assert.ok(existsSync(join(root, target)), `${dir}/${f} references missing ${target}`);
    }
});

test("the state fixture round-trips through every stage", () => {
  const template = readFileSync(join(root, "tests/fixtures/golden-path/state.md"), "utf8");
  for (const s of stages) {
    const next = template.replace(/^- stage: .*$/m, `- stage: ${s}`);
    assert.match(next, /^- stage: /m);
    assert.match(next, /^- root: /m);
    assert.match(next, /^- branch: /m);
    assert.equal(next.match(/^- stage: /gm).length, 1, `stage line duplicated at ${s}`);
  }
});

test("the loop-status line is the one references/loops.md documents, for all three statuses", () => {
  const loops = read("references/loops.md");
  const template = loops.match(/^\s*status: <.*$/m)?.[0].trim();
  assert.ok(template, "references/loops.md no longer carries the status-line template");
  const documented = [...loops.matchAll(/^- `([a-z-]+)` — /gm)].map((m) => m[1]);
  assert.deepEqual(
    template.match(/<([a-z|-]+)>/)?.[1].split("|"),
    documented,
    "the status-line template and the documented status list name different statuses"
  );
  const shape = shapeFromTemplate(template);
  for (const s of documented)
    assert.match(`status: ${s} rounds: 1/3 residue: none carried-to: none`, shape, `the template rejects status "${s}"`);
  assert.match("status: exhausted-with-residue rounds: 3/3 residue: 4 carried-to: docs/audits/2026-08-06-disposition-register.md", shape);
  // A line missing the fields the template pins is malformed, whatever it says about its cap.
  assert.doesNotMatch("status: resolved rounds: 1/3", shape);
  assert.doesNotMatch("status: cap reached rounds: 3/3 residue: none carried-to: none", shape);
});

const ledgerLines = () =>
  readFileSync(join(root, "tests/fixtures/golden-path/ledger.md"), "utf8")
    .split("\n")
    .filter((l) => l.startsWith("- ["));

const ledgerEvents = () =>
  ledgerLines().map((line) => ({
    line,
    at: line.match(/^- \[([^\]]+)\]/)?.[1] ?? "",
    task: line.match(/ task=(\S+)/)?.[1] ?? "",
    event: line.match(/ event=(\S+)/)?.[1] ?? "",
    outcome: line.match(/ outcome=(.*) ref=/)?.[1] ?? "",
  }));

test("the ledger fixture parses against the event line references/ledger.md owns", () => {
  const template = read("references/ledger.md").match(/^- \[<ISO-8601 UTC>\].*$/m)?.[0];
  assert.ok(template, "references/ledger.md no longer states the per-event line shape");
  const vocabulary = template.match(/event=<([a-z|-]+)>/)?.[1].split("|") ?? [];
  assert.ok(vocabulary.length > 1, "the ledger's event vocabulary is no longer an enum");
  const shape = shapeFromTemplate(template);
  const events = ledgerEvents();
  assert.ok(events.length > 0, "the ledger fixture records no events — every assertion over it would run over nothing");
  for (const e of events) {
    assert.match(e.line, shape);
    assert.ok(vocabulary.includes(e.event), `the fixture uses event "${e.event}", which references/ledger.md does not list`);
  }
});

test("scoping asks through AskUserQuestion and points at its limits row", () => {
  assert.ok(read("playbooks/scoping-the-request.md").includes("AskUserQuestion"), "scoping no longer asks through AskUserQuestion");
  assert.ok(citesPath("playbooks/scoping-the-request.md", "ask-user-question-limits"), "scoping names the Facts row that owns the limits");
});

test("every bounded loop names a cap", () => {
  for (const f of ["references/per-task-cycle.md", "playbooks/taking-the-fast-path.md", "playbooks/learning-from-sessions.md"])
    assert.match(read(f), /Cap: \d+/, `${f} declares no cap`);
});

// The green-gate invariant: a commit is recorded only after the gate ran, so the fixture must
// carry a commit to judge, that commit must name the gate's outcome (or that the task had nothing
// to commit), and the events that gate it — the report and the accepted verdict — must precede it
// for the same task.
test("the ledger fixture records a gated commit, never a bare one", () => {
  const events = ledgerEvents();
  const committed = events.filter((e) => e.event === "committed");
  assert.ok(committed.length > 0, "the ledger fixture records no `event=committed` — the green-gate assertions would run over nothing");
  for (const c of committed) {
    assert.ok(
      c.outcome === UNTRACKED_OUTCOME || /green gate passed/.test(c.outcome),
      `a commit was recorded with outcome "${c.outcome}", which names neither the gate nor an untracked output`
    );
    const before = events.filter((e) => e.task === c.task && e.at < c.at);
    assert.ok(
      before.some((e) => e.event === "report-received"),
      `task=${c.task} was committed with no report-received event before it`
    );
    assert.ok(
      before.some((e) => e.event === "review-verdict" && e.outcome === "accepted"),
      `task=${c.task} was committed with no accepted review verdict before it`
    );
  }
});

test("executing-waves runs the green gate before the commit step, not after it", () => {
  const t = read("references/per-task-cycle.md");
  const gate = t.search(/\n6\. \*\*Green gate/);
  const commit = t.search(/\n7\. \*\*Branch re-check, then commit\./);
  assert.ok(gate > -1, "references/per-task-cycle.md has no green-gate step");
  assert.ok(commit > -1, "references/per-task-cycle.md has no commit step");
  assert.ok(gate < commit, "the commit step precedes the green gate");
  assert.ok(t.slice(gate, commit).includes("task-commit.mjs"), "the green-gate step no longer runs task-commit.mjs");
});

// The no-direct-push invariant: no workflow may push to the release branch. `main` is the
// release branch — `.github/workflows/bump-version.yml`'s header states that it never writes to
// main, and the version bump travels in the dev → main PR instead.
const RELEASE_BRANCH = "main";

// Every `git push` in a shell snippet, reduced to the branches it would write. What matters is
// each refspec's destination: `origin main`, `-u origin main`, `HEAD:main` and `"$REMOTE" main`
// all write main, while `origin "devcycle--v$V"` writes a tag and `origin dev` writes dev.
// The guard deliberately errs toward flagging. A false positive fails CI and gets a human
// look; a false negative ships a direct push to the release branch. So `git push` inside an
// `echo` or a quoted string is still counted — the parser does not model shell context, and
// making it do so would trade the safe error for the unsafe one.
function pushTargets(text) {
  const targets = [];
  // Quote-aware single-pass scanner. Order matters: comments are stripped FIRST (quote-aware),
  // then continuations are joined (only to non-blank lines), then git push destinations extracted.
  // Stripping before joining prevents a comment ending in \ from swallowing the next real line.

  // FIRST PASS: Strip comments from all lines, preserving quote state
  const stripped = text.split(/\r?\n/).map((line) => {
    let code = "", quote = null;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quote) {
        if (ch === "\\" && quote === '"') { code += ch + (line[++i] ?? ""); continue; }
        if (ch === quote) quote = null;
        code += ch;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
        code += ch;
      } else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
        break;
      } else {
        code += ch;
      }
    }
    return code;
  });

  // SECOND PASS: Join continuations (only to non-blank lines) and extract destinations
  for (let i = 0; i < stripped.length; i++) {
    let line = stripped[i];
    // Join continuation backslashes with the next non-blank line only
    while (/\\\s*$/.test(line) && i + 1 < stripped.length && stripped[i + 1].trim() !== "")
      line = line.replace(/\\\s*$/, " ") + stripped[++i].replace(/^\s+/, "");
    line = line.replace(/\\\s*$/, " ");

    // Extract destinations from git push commands in this line
    for (const [, rest] of line.matchAll(/\bgit push\b([^\n;&|]*)/g)) {
      const positional = rest.trim().split(/\s+/).filter((t) => t && !t.startsWith("-"));
      for (const spec of positional.slice(1)) {
        // slice(1) drops the remote, which is never a refspec
        const dest = spec.replace(/["']/g, "").replace(/^\+/, "").split(":").pop();
        // Normalize branch names by stripping refs/heads/ prefix, but only if the result
        // looks like a valid ref (no invalid characters like #)
        const normalized = dest.replace(/^refs\/heads\/(?=[A-Za-z0-9\/_.-]+$)/, "");
        targets.push(normalized);
      }
    }
  }
  return targets;
}

// A destination with no literal part could be anything, including the release branch:
// `git push origin "$BRANCH"` records the literal `$BRANCH`, which is not equal to "main", so the
// equality guard alone passed it. A literal prefix constrains the expansion, so `devcycle--v$V`
// — the legitimate tag push pinned by pushes-elsewhere.yml — is fine.
function isBareVariable(dest) {
  return /^(\$\{?[A-Za-z_][A-Za-z0-9_]*\}?)+$/.test(dest);
}

test("the push guard reads a refspec's destination, whatever form the push takes", () => {
  const flagged = pushTargets(read("tests/fixtures/push-guard/pushes-main.yml"));
  assert.equal(flagged.length, 6, `expected six pushes in the fixture, saw ${flagged.length}`);
  for (const t of flagged) assert.equal(t, RELEASE_BRANCH, `an evasive push to main read as "${t}"`);
  const allowed = pushTargets(read("tests/fixtures/push-guard/pushes-elsewhere.yml"));
  assert.ok(allowed.length > 0, "the allowed-pushes fixture has no pushes in it");
  for (const t of allowed) assert.notEqual(t, RELEASE_BRANCH, "a push that does not target main read as one");
});

test("the push guard survives the shapes that previously blinded it", () => {
  // Each of these was a real false negative or a real false positive at some point in this
  // file's history, so each is pinned rather than described.
  const BS = "\\"; // exactly one backslash — the shell line continuation these cases turn on
  assert.deepEqual(pushTargets(`        git push ${BS}\n          origin main\n`), ["main"], "a wrapped push is missed");

  // Comments are stripped before continuations are joined. Joining first let a comment ending
  // in a backslash swallow the next physical line whole — taking a real push down with it.
  const commentThenPush = `        # example: git push ${BS}\n        git push origin main\n`;
  assert.deepEqual(pushTargets(commentThenPush), ["main"], "a real push after a backslash comment is swallowed");

  // CRLF: a workflow edited on Windows must not silently disable the guard.
  assert.deepEqual(pushTargets(`        git push ${BS}\r\n          origin main\r\n`), ["main"], "a CRLF wrapped push is missed");

  // A comment that merely names a push is prose, not a push.
  assert.deepEqual(pushTargets("        # git push origin main is forbidden\n"), []);
});

test("the push guard sees a push that follows a quoted # on the same line", () => {
  // The quote-unaware strip ate to end of line, dropping this push entirely: a workflow could
  // push main and the guard would report zero destinations.
  assert.deepStrictEqual(
    pushTargets('      - run: echo "note #foo" && git push origin main\n'),
    ["main"]
  );
  assert.deepStrictEqual(
    pushTargets("      - run: echo 'note #foo' && git push origin main\n"),
    ["main"]
  );
});

test("a real comment is still stripped when the # is outside quotes", () => {
  assert.deepStrictEqual(pushTargets("# git push origin main\n"), []);
  assert.deepStrictEqual(pushTargets("echo hi # git push origin main\n"), []);
});

test("a blank line ends a continuation instead of merging two pushes", () => {
  // The `\s*` in the continuation join bridged the blank line, collapsing two statements onto one
  // physical line; the greedy scan then read the second statement's words as refspecs.
  assert.deepStrictEqual(
    pushTargets("git push origin main \\\n\ngit push origin dev\n"),
    ["main", "dev"]
  );
});

test("pushTargets keeps a real destination after a # inside a quoted refspec", () => {
  const yaml = 'run: git push origin "refs/heads/main#not-a-comment"\nrun: git push origin next\n';
  const targets = pushTargets(yaml);
  assert.deepStrictEqual(targets, ["refs/heads/main#not-a-comment", "next"]);
});

test("pushTargets does not bridge a blank line into a continuation join", () => {
  const yaml = 'run: git push \\\n\n  origin main\n';
  // A blank line between the continuation backslash and its intended next line must NOT be
  // silently bridged into one push destination — today's \s* join does exactly that.
  const targets = pushTargets(yaml);
  assert.deepStrictEqual(targets, []); // the malformed continuation yields no valid destination, not a merged wrong one
});

test("a bare-variable push destination is rejected", () => {
  assert.strictEqual(isBareVariable("$BRANCH"), true);
  assert.strictEqual(isBareVariable("${BRANCH}"), true);
  assert.strictEqual(isBareVariable("main"), false);
  // A literal prefix constrains what the variable can expand to.
  assert.strictEqual(isBareVariable("devcycle--v$V"), false);
  assert.strictEqual(isBareVariable("release/$NAME"), false);
});

test("isBareVariable flags a concatenated $A$B destination with no literal part", () => {
  assert.strictEqual(isBareVariable("$A$B"), true);
  assert.strictEqual(isBareVariable("${A}${B}"), true);
  assert.strictEqual(isBareVariable("devcycle--v$V"), false); // literal prefix still passes
});

test("the push guard catches a variable destination that could resolve to main", () => {
  const targets = pushTargets(read("tests/fixtures/push-guard/pushes-bare-variable.yml"));
  assert.ok(targets.length > 0, "fixture produced no targets — the assertion would be vacuous");
  assert.ok(targets.some(isBareVariable), "a bare-variable destination was not detected");
});

test("the legitimate tag push is not caught by the bare-variable rule", () => {
  const targets = pushTargets(read("tests/fixtures/push-guard/pushes-elsewhere.yml"));
  assert.ok(targets.length > 0);
  assert.ok(!targets.some(isBareVariable), "a literal-prefixed destination was wrongly flagged");
});

test("no workflow pushes to the release branch", () => {
  let pushes = 0;
  for (const f of readdirSync(join(root, ".github/workflows"))) {
    for (const target of pushTargets(read(`.github/workflows/${f}`))) {
      pushes++;
      assert.notEqual(target, RELEASE_BRANCH, `${f} pushes ${RELEASE_BRANCH} directly`);
      assert.ok(!isBareVariable(target),
        `${f}: push destination "${target}" is a bare variable and could resolve to ${RELEASE_BRANCH}`);
    }
  }
  assert.ok(pushes > 0, "no `git push` was found in any workflow — this guard would assert nothing");
});

// ---------------------------------------------------------------------------
// Scenario-derived structure assertions.
//
// Each test below pins structure a file read can settle: a section exists, an owner
// is cited, a script or exact command is invoked, an enum or table matches its owner.
// None pins a prose sentence or an emphasis word, so a rewording of the instruction
// text cannot fail one. What a scenario graded about a *running* agent — whether a
// question was well formed, whether a review found the real defect — needs a model in
// the loop and is not asserted here; `docs/audits/2026-08-06-disposition-register.md`
// records that deferral.
// ---------------------------------------------------------------------------

test("auditing-a-repo/branch-name-validation — a branch name is validated with git check-ref-format", () => {
  assert.ok(read("references/branch.md").includes('git check-ref-format --allow-onelevel "<name>"'), "no ref-format validation");
});

test("auditing-a-repo/branch-scope-derivation — the merge base guards the diff and the scope expands past it", () => {
  assert.ok(read("references/branch.md").includes('base_sha=$(git merge-base "$base" "$branch")'), "no merge-base step");
  assert.ok(hasHeading("references/branch.md", "Deriving a branch's file set"));
  assert.ok(hasHeading("playbooks/reviewing-code.md", "Scope"));
});

test("auditing-a-repo/criteria-interview — criteria are asked for in one batch under the platform limits row", () => {
  assert.ok(hasHeading("playbooks/reviewing-code.md", "1. Discovery and the criteria interview — audit runs and `/devcycle:maintain` (maintain skips discovery, not the interview)"));
  const interview = sectionText(read("references/audit-run.md"), "the-criteria-interview") ?? "";
  assert.ok(interview.includes("AskUserQuestion"), "the criteria interview no longer runs through AskUserQuestion");
  assert.ok(interview.includes("ask-user-question-limits"), "the interview no longer names the limits row");
  assert.ok(interview.includes("references/platform-sources.md"), "the limits row's owner is no longer cited");
});

test("auditing-a-repo/finding-format — every contract field and the effort sizes are pinned", () => {
  const t = read("references/findings.md");
  for (const field of ["Title", "Severity", "Location(s)", "What's wrong", "Why it's wrong", "Confidence", "Measured against"])
    assert.ok(t.includes(`| ${field} |`), `core field missing: ${field}`);
  // Scoped to the document-fields list itself. A bare `t.includes(field)` passed on prose
  // elsewhere in the file, so deleting the list left the assertion green.
  const docFields = t.match(/\*\*Document fields[^*]*\*\*\n\n([\s\S]*?)\n\n/)?.[1];
  assert.ok(docFields, "references/findings.md no longer carries the document-fields list");
  for (const field of ["Category", "Impact", "Priority", "How to verify/reproduce", "Suggested fix direction", "Effort estimate"])
    assert.ok(docFields.includes(field), `document-tier field missing: ${field}`);
  assert.match(t, /T-shirt size \(S \/ M \/ L \/ XL\)/);
  for (const heading of ["Severity", "The finding contract", "Ordering"])
    assert.ok(hasHeading("references/findings.md", heading), `references/findings.md has no ${heading} section`);
});

test("findings.md's Ordering section exists and its readers cite findings.md", () => {
  assert.ok(hasHeading("references/findings.md", "Ordering"));
  for (const file of ["playbooks/writing-the-findings-document.md", "playbooks/maintaining-the-repo.md", "playbooks/reviewing-code.md"])
    assert.ok(citesPath(file, "references/findings.md"), `${file} no longer cites references/findings.md`);
});

test("auditing-a-repo/frontier-reporting — the frontier belongs to the review scope and the findings document cites the findings contract", () => {
  assert.ok(hasHeading("playbooks/reviewing-code.md", "Scope"));
  assert.ok(citesPath("playbooks/writing-the-findings-document.md", "references/findings.md"));
});

test("commands/bulk-edit-triage — a uniform edit across many files has no short path and is planned as ordinary wave tasks", () => {
  const triage = sectionText(read("commands/cycle.md"), "triage-the-input");
  assert.ok(triage?.includes("--size <trivial|routine>"), "the triage size enum changed");
  assert.match(triage.replace(/\s+/g, " "), /One uniform edit rule applied across many files has no short path: [^.]*ordinary wave tasks\./);
});

test("commands/continue-depth — the ownership check sits in the re-derive section, ahead of the resume's depth rule", () => {
  const t = read("commands/continue.md");
  for (const heading of ["Re-derive position from files", "Execution resume", "Resume"])
    assert.ok(hasHeading("commands/continue.md", heading), `commands/continue.md has no ${heading} section`);
  assert.ok(sectionText(read("references/resume.md"), "execution-resume")?.includes("depth.reset.action"), "the execution resume no longer reads the depth reset answer");
  assert.ok(t.indexOf("## Re-derive position from files\n") < t.indexOf("## Resume\n"), "the re-derive section no longer precedes the resume");
});

test("commands/first-run-config — one batch of three questions, and every answer is stored", () => {
  const t = read("references/first-run-config.md");
  assert.ok(hasHeading("references/first-run-config.md", "The first-run walkthrough"));
  assert.ok(t.includes("ONE AskUserQuestion"), "the walkthrough no longer asks in one batch");
  for (const key of ["gitPolicy", "docTrackingPolicy", "onDeviceGate"]) {
    assert.ok(t.includes(`- \`${key}\` — `), `the walkthrough lost ${key}`);
    assert.ok(t.includes(`--config ${key}=<value>`), `the write command for ${key} is not stated`);
  }
  assert.doesNotMatch(t, /profile|customize/);
  assert.match(read("commands/cycle.md").replace(/\s+/g, " "), /names none of `profile`, `gitPolicy`, `docTrackingPolicy`, `onDeviceGate`/);
});

test("commands/knob-resolution — what no setting changes has one list, and the legacy marker stays accepted", () => {
  assert.ok(hasHeading("references/config.md", "Knob resolution"));
  const fixed = sectionText(read("references/config.md"), "what-no-setting-changes") ?? "";
  for (const rule of ["state file", "handoff blocks", "evidence classes", "green gate", "branch discipline", "interview rule"])
    assert.ok(fixed.replace(/\s+/g, " ").includes(rule), `the list lost: ${rule}`);
  assert.match(read("references/resume.md"), /· profile-asked/, "the legacy profile-asked marker must stay documented as accepted on read");
});

test("commands/state-file-resume — the state file's shape is pinned", () => {
  const t = read("references/resume.md");
  const template = t.match(/```markdown\n# devcycle state\n([\s\S]*?)```/)?.[1] ?? "";
  const lines = template.trim().split("\n");
  assert.equal(lines.length, 19, "the state template is no longer 19 lines");
  for (const field of ["format", "stage", "root", "branch", "request", "kind", "size", "scope", "audit", "diagnosis", "spec", "plan", "plan-counts", "ledger", "checklist", "run", "configured", "knobs", "updated"])
    assert.ok(lines.some((l) => l.startsWith(`- ${field}:`)), `state field missing: ${field}`);
  assert.ok(template.includes("- ledger: .devcycle/ledger.md"), "the ledger path is not pinned");
  assert.ok(hasHeading("references/resume.md", "The state file"));
});

test("commands/triage-confirmation — triage confirms its verdicts through AskUserQuestion", () => {
  assert.ok(hasHeading("commands/cycle.md", "Triage the input"));
  assert.ok(read("commands/cycle.md").includes("AskUserQuestion"), "triage no longer confirms through AskUserQuestion");
});

test("commands/trivial-triage — the triage section names the size verdicts", () => {
  const t = read("commands/cycle.md");
  assert.ok(hasHeading("commands/cycle.md", "Triage the input"));
  for (const size of ["trivial", "routine"]) assert.ok(t.includes(size), `triage no longer names the ${size} verdict`);
});

test("routine: one verdict in triage, its tier in the fast-path playbook", () => {
  const cycle = read("commands/cycle.md");
  assert.ok(invokesScript("commands/cycle.md", "ticket-readiness.mjs"));
  assert.match(cycle, /--size <trivial\|routine>/);
  assert.ok(hasHeading("playbooks/taking-the-fast-path.md", "Routine tier"));
  const tier = sectionText(read("playbooks/taking-the-fast-path.md"), "routine-tier");
  assert.ok(tier, "playbooks/taking-the-fast-path.md has no ## Routine tier section");
  assert.match(tier, /- size: routine/);
  assert.ok(tier.includes('node "${CLAUDE_PLUGIN_ROOT}/scripts/review-risk.mjs" scan --base'));
  assert.match(read("references/resume.md"), /^- size: <trivial\|routine\|none/m);
});

test("fast path — two bookkeeping calls, one run of the full checks after the review, no pause before finish", () => {
  const t = read("playbooks/taking-the-fast-path.md");
  const at = (needle) => {
    assert.ok(t.includes(needle), `the playbook lost: ${needle}`);
    return t.indexOf(needle);
  };
  const review = at('node "${CLAUDE_PLUGIN_ROOT}/scripts/fast-path.mjs" review --class');
  const reviewer = at("Dispatch exactly ONE `devcycle:task-reviewer`");
  const checks = at("**Full checks, once.**");
  const close = at('node "${CLAUDE_PLUGIN_ROOT}/scripts/fast-path.mjs" close --status');
  assert.ok(review < reviewer && reviewer < checks && checks < close, "the steps are out of order");
  assert.match(t, /Cap: 2 rounds/);
  assert.match(t.slice(0, t.indexOf("**Escalation valve.**")), /`tests\/fixtures\/required-gate-checks\.json`[^.]*every check/,
    "a convention capture is chosen without the repo's required checks, which the report check refuses after the commit");
  assert.match(t.slice(reviewer, checks), /`prior-findings:`/, "a second-round reviewer is not told to check the first round's findings");
  assert.ok(!t.includes("references/evidence.md file-backed-evidence"), "the session no longer reads what the script writes");
  assert.ok(read("references/handoff.md").includes("| fast-path → finish | Continue |"));
  assert.ok(read("playbooks/finishing-the-cycle.md").includes(".devcycle/findings/fast-path-status.md"));
  assert.ok(invokesScript("commands/cycle.md", "repo-instructions.mjs"));
  assert.match(read("commands/cycle.md"), /repo-instructions\.mjs" --paths <[^>]*else \.>`/, "a request that names no file still gets the repo's instructions");
});

test("delegation/boundary-stop — the context action has three values and the reset rule rows stay", () => {
  const t = read("references/handoff.md");
  assert.ok(t.includes("`Continue`, `Clear + /devcycle:continue`, `Fresh session`"), "the action enum changed");
  assert.ok(t.includes("| wave → wave (within execution) | Reset rule ("), "the walked wave boundary is no longer the reset rule's");
  assert.ok(t.includes("| execution → branch-review | Reset rule |"), "the execution → branch-review row is the reset rule's");
  assert.ok(hasHeading("references/handoff.md", "The ceiling overrides the table"));
  assert.ok(hasHeading("references/handoff.md", "Await the context action — never run past a recommended compact or clear"));
  assert.match(t, /--ready --action <clear\|fresh\|continue> --completed '<stage>' \[--rule table\]/);
});

test("delegation/coordinator-duties — the delegation reference owns the duty list and the stage budget", () => {
  for (const heading of ["Coordinator duties", "The stage budget", "Read discipline", "Return envelopes"])
    assert.ok(hasHeading("references/delegation.md", heading), `references/delegation.md has no ${heading} section`);
});

test("delegation/read-discipline — the shared read rule prints files with Read and assumes no Grep or Glob tool", () => {
  const rule = read("references/delegation.md").split("\n## Read discipline\n")[1].split("\n## ")[0];
  assert.match(rule, /`Read`/, "the read rule no longer names Read");
  assert.doesNotMatch(rule, /sed -n/, "the read rule offers a shell file print again");
  // Which sessions have Grep and Glob is a platform fact, so the rule must point at the row that owns it.
  assert.ok(rule.includes("`search-tools-beside-bash`"), "the read rule no longer cites when Grep and Glob exist");
});

test("delegation/depth-gate — depth is measured by the probe script, and the handoff block has a field for an unknown depth", () => {
  assert.ok(invokesScript("references/delegation.md", "depth-probe.mjs"), "the depth probe command is gone");
  assert.ok(read("references/handoff.md").includes("Context depth: unknown (<the probe's one-line reason>)"), "no unknown-depth field shape");
});

test("distilling-learnings/memory-deleted-on-promotion — a landed promotion is recorded through --record-promotion", () => {
  const t = read("playbooks/learning-from-sessions.md");
  assert.ok(hasHeading("playbooks/learning-from-sessions.md", "Land, ladder-first"));
  assert.ok(t.includes("`--record-promotion`"), "the promotion record flag is gone");
  assert.ok(t.includes("`whyNotHigher`"), "the promotion record no longer carries whyNotHigher");
  assert.ok(citesPath("playbooks/learning-from-sessions.md", "references/branch.md"), "the landing no longer cites references/branch.md");
});

test("distilling-learnings/stop-on-unconfirmed-promotion — the Confirm step precedes landing, and --preview lands nothing", () => {
  const t = read("playbooks/learning-from-sessions.md");
  assert.ok(hasHeading("playbooks/learning-from-sessions.md", "Confirm"));
  assert.ok(hasHeading("playbooks/learning-from-sessions.md", "Land, ladder-first"));
  assert.ok(t.indexOf("## Confirm\n") < t.indexOf("## Land, ladder-first\n"), "landing precedes confirming");
  assert.ok(t.includes("`--preview`"), "the preview flag is gone");
});

test("distilling-learnings/two-tier-disposition — the candidate kinds the confirmation partitions are named", () => {
  const t = read("playbooks/learning-from-sessions.md");
  for (const kind of ["`doc-edit`", "`skill-edit`", "`enforcement-gap`", "`contradiction-resolution`"])
    assert.ok(t.includes(kind), `the candidate kind ${kind} is no longer named`);
  assert.ok(t.includes("AskUserQuestion"), "the confirmation no longer asks through AskUserQuestion");
});

test("doctor/config-drift-mode — drift mode is its own section with its own flag", () => {
  const t = read("playbooks/profiling-sessions.md");
  assert.ok(hasHeading("playbooks/profiling-sessions.md", "Config-drift mode"));
  assert.ok(t.includes("`--drift <path>`"), "the drift flag is gone");
});

test("doctor/session-and-history — the script is run, and its vintage and unpriced models are carried forward", () => {
  const t = read("playbooks/profiling-sessions.md");
  assert.ok(hasHeading("playbooks/profiling-sessions.md", "Run the script"));
  assert.ok(t.includes('node "${CLAUDE_PLUGIN_ROOT}/scripts/doctor.mjs" [--all] [--since <date>] [--until <date>]'), "the invocation changed");
  assert.ok(t.includes("`prices as of`"), "the prices-as-of line is no longer carried forward");
  assert.ok(t.includes("`UNPRICED MODEL`"), "the unpriced-model line is no longer reported");
  assert.ok(hasHeading("playbooks/profiling-sessions.md", "Standalone"));
});

test("doctor/severity-ranking-and-actionability — findings vocabulary is cited, and the report persists", () => {
  const t = read("playbooks/profiling-sessions.md");
  assert.ok(citesPath("playbooks/profiling-sessions.md", "references/findings.md"));
  for (const heading of ["Severity, ranking, and systemic recommendations", "Persisted artifact", "Actionability (optional)"])
    assert.ok(hasHeading("playbooks/profiling-sessions.md", heading), `profiling-sessions.md has no ${heading} section`);
  assert.ok(t.includes("YYYY-MM-DD-report.md"), "the persisted report's file name changed");
});

test("learn runs the records' checks through --check-recurrence --run-checks, and mines the same slices every run", () => {
  const t = read("playbooks/learning-from-sessions.md");
  assert.ok(t.includes("`--check-recurrence --run-checks`"));
  assert.ok(hasHeading("playbooks/learning-from-sessions.md", "Cluster, screen, check recurrence"));
  assert.ok(t.includes("| stage | slice source | `<slice-id>` |\n"), "the slice table changed its columns");
  for (const slice of ["`memory`", "`archive-<entry id>`", "`<session-id>-corrections`"]) assert.ok(t.includes(slice), slice);
  assert.doesNotMatch(t, /--profile|`lean`|`thorough`|raw transcripts/);
});

test("dreaming-across-sessions/contradiction-not-auto-resolved — a contradiction is its own candidate kind", () => {
  assert.ok(hasHeading("playbooks/learning-from-sessions.md", "Cluster, screen, check recurrence"));
  assert.ok(read("playbooks/learning-from-sessions.md").includes("`contradiction-resolution`"));
});

test("dreaming-across-sessions/contradiction-spanning-sessions — a contradiction is decided at the Confirm step", () => {
  assert.ok(hasHeading("playbooks/learning-from-sessions.md", "Confirm"));
  assert.ok(read("playbooks/learning-from-sessions.md").includes("`contradiction-resolution`"));
});

test("dreaming-across-sessions/cross-session-evidence — observations carry a clustering subject", () => {
  const t = read("playbooks/learning-from-sessions.md");
  assert.ok(hasHeading("playbooks/learning-from-sessions.md", "Mine each slice"));
  assert.ok(t.includes("`subject`"), "an observation no longer carries its clustering subject");
});

test("dreaming-across-sessions/dual-invocation-checkpoint — a fresh artifact is reused and the checkpoint advances through its flag", () => {
  const t = read("playbooks/learning-from-sessions.md");
  assert.ok(hasHeading("playbooks/learning-from-sessions.md", "Instructions and checkpoints"));
  assert.ok(t.includes("`artifactFresh`") && t.includes("`artifactPath`"), "the fresh-artifact fields are gone");
  assert.ok(t.includes("--commit-checkpoint"), "the checkpoint flag is gone");
});

test("dreaming-across-sessions/marginal-run-remines-nothing — the corpus plan names the per-slice observations", () => {
  assert.ok(hasHeading("playbooks/learning-from-sessions.md", "Plan the corpus"));
  assert.ok(read("playbooks/learning-from-sessions.md").includes("`observations`"), "the manifest's observations field is no longer named");
});

test("dreaming-across-sessions/sensitive-content-screening — screening belongs to the cluster, screen and recurrence step", () => {
  assert.ok(hasHeading("playbooks/learning-from-sessions.md", "Cluster, screen, check recurrence"));
});

test("executing-waves/branch-discipline-preflight — the topic branch is cut before wave 1, off a resolved default", () => {
  const b = read("references/branch.md");
  const symbolic = b.indexOf("git symbolic-ref");
  const gh = b.indexOf("gh repo view --json defaultBranchRef");
  const fallback = b.indexOf("`main` or `master`");
  assert.ok(symbolic > -1 && symbolic < gh && gh < fallback, "the default-branch resolution order changed");
  assert.match(b, /`dev`, `develop`, `development`, `integration`/);
  assert.ok(hasHeading("playbooks/executing-waves.md", "Pre-flight, before wave 1"));
  const preflight = read("playbooks/executing-waves.md").match(/\n## Pre-flight, before wave 1\n([\s\S]*?)\n## /)?.[1];
  assert.ok(preflight, "executing-waves has no pre-flight section");
  assert.ok(preflight.includes("Branch discipline"), "branch discipline is not a pre-flight step");
});

test("executing-waves/branch-switch-mid-wave — the branch is re-checked before every commit", () => {
  assert.ok(read("references/per-task-cycle.md").includes("`git rev-parse --abbrev-ref HEAD`"), "no pre-commit re-check in references/per-task-cycle.md");
  assert.ok(citesPath("playbooks/executing-waves.md", "references/branch.md"), "executing-waves no longer cites references/branch.md");
  assert.match(read("references/branch.md"), /A mismatch\s+stops the run and surfaces the discrepancy/, "a branch mismatch no longer stops the run");
  assert.match(read("references/per-task-cycle.md"), /dispatch prompt never\s+instructs the implementer to commit, stage, or push/, "the dispatch prompt may tell the implementer to commit");
});

test("executing-waves/file-backed-evidence — the evidence paths and report shape are pinned", () => {
  const t = read("references/evidence.md");
  assert.ok(t.includes(".devcycle/evidence/<task-id>-before.txt"), "before-path missing");
  assert.ok(t.includes(".devcycle/evidence/<task-id>-after.txt"), "after-path missing");
  assert.ok(t.includes(".devcycle/reports/<task-id>.md"), "report path missing");
  assert.ok(invokesScript("references/evidence.md", "capture-evidence.mjs"), "the capture helper is not the pinned capture path");
  for (const heading of ["File-backed evidence", "Reviewer verdicts"])
    assert.ok(hasHeading("references/evidence.md", heading), `references/evidence.md has no ${heading} section`);
});

test("the implementer captures through the helper and lints its own report, each script under the plugin root, quoted", () => {
  for (const script of ["capture-evidence.mjs", "authored-claims-check.mjs", "evidence-completeness-check.mjs"])
    assert.ok(invokesScript("agents/implementer.md", script), `agents/implementer.md must run ${script} under the plugin root`);
});

test("a dispatch brief names plugin scripts by the placeholder task-dispatch replaces, and the plugin ships no bin/ folder", () => {
  assert.ok(read("references/per-task-cycle.md").includes(`"${PLUGIN_ROOT_PLACEHOLDER}/scripts/<name>.mjs"`));
  // claude.ai refuses a plugin with files in bin/, and `claude plugin validate --strict` fails on it.
  assert.equal(existsSync(new URL("../../bin", import.meta.url)), false);
});

test("the evidence contract's doc marker and the check's CONTRACT_VERSION agree", () => {
  const doc = read("references/evidence.md").match(/<!-- evidence-contract-version: (\d+) -->/)?.[1];
  const code = read("scripts/evidence-completeness-check.mjs").match(/^export const CONTRACT_VERSION = (\d+);$/m)?.[1];
  assert.equal(doc, "4");
  assert.equal(code, doc);
});

test("executing-waves/green-gate-discipline — the gate step runs task-commit.mjs and a red gate has a ledger shape", () => {
  const t = read("references/per-task-cycle.md");
  assert.match(t, /\n6\. \*\*Green gate/);
  assert.ok(t.includes("task-commit.mjs"), "the gate no longer runs through task-commit.mjs");
  assert.ok(read("scripts/task-ledger.mjs").includes('"rejected (green gate:"'), "the gate's rejection ledger shape changed");
  assert.match(read("agents/implementer.md"), /never run `git commit`, stage a commit, or push/i, "the implementer's rule against committing is gone or inverted");
  assert.match(t, /re-runs the test command itself and reads the exit status\s+—\s+never the implementer's word/, "the gate no longer re-runs the tests itself instead of trusting the implementer");
});

test("executing-waves/handoff-block-shape — six fields, a lead line, and the sanctioned first-field labels", () => {
  const t = read("references/handoff.md");
  // Derive the template rows rather than hardcoding, so the test tracks its owner.
  const [, lead = "", block = ""] = t.match(/```markdown\n([^\n]*)\n\n## Handoff\n([\s\S]*?)```/) ?? [];
  assert.ok(lead.includes("handoff-mark.mjs"), "the block no longer opens with the lead line handoff-mark.mjs prints");
  const labels = [...block.matchAll(/^- ([^:]+):/gm)].map((m) => m[1]);
  assert.equal(labels.length, 6, `handoff template no longer has six rows: ${labels.join(", ")}`);
  for (const label of ["Stage completed", "Artifacts", "Lessons read", "Carry-overs", "Context depth", "Context action"])
    assert.ok(labels.includes(label), `handoff template row missing: ${label}`);
  for (const label of labels)
    assert.ok(t.includes(`- ${label}:`), `handoff field missing from the block: ${label}`);
  // Discrimination: dropping any one row must fail the derived presence check — the gap F27 closes.
  const dropped = block.replace(/^- Context depth:.*\n/m, "");
  assert.notEqual(dropped, block, "the Context depth row wording changed — this discrimination check tests nothing");
  const droppedLabels = [...dropped.matchAll(/^- ([^:]+):/gm)].map((m) => m[1]);
  assert.equal(droppedLabels.length, 5, "removing a template row must reduce the derived label count");
  // The sanctioned first-field labels stay pinned.
  assert.match(t, /Wave completed: <n> of\s+<m> \(stage: execution\)/);
  assert.ok(t.includes("`Session ended mid-wave: <k> of <n> tasks done (stage: execution)`"), "the safety valve's mid-wave label changed");
  assert.ok(t.includes("`Session ended mid-planning: group <k> of <m>`"), "the planning checkpoint's mid-stage label changed");
});

test("executing-waves/model-routing — the routing reference cites the code that owns the ladder and the audit shape is pinned", () => {
  const t = read("references/model-routing.md").replace(/\s+/g, " ");
  for (const owner of ["scripts/task-ledger.mjs", "scripts/model-policy.mjs", "scripts/review-loop.mjs"])
    assert.ok(citesPath("references/model-routing.md", owner), `references/model-routing.md no longer cites ${owner}`);
  for (const symbol of ["verifiedFailures", "EFFORT_CAP", "ROUND_CAP", "resolveRole"])
    assert.ok(t.includes(`\`${symbol}\``), `references/model-routing.md no longer names ${symbol}`);
  for (const heading of ["Model tiers", "Roles"])
    assert.ok(hasHeading("references/model-routing.md", heading), `references/model-routing.md has no ${heading} section`);

  const ceiling = newestPricedId("opus");
  const example = (role, facts) => resolveRole(role, { ceiling, facts }).outcome.replace(fastTierId(ceiling), "<id>");
  for (const outcome of [
    example("implementer", { failures: 0 }),
    example("implementer", { failures: 1, baseEffort: EFFORT_CAP, effortReachable: true }),
    example("task-reviewer", { classStep: 0 }),
  ]) assert.ok(t.includes(`\`${outcome}\``), `Auditability omits an outcome resolveRole prints: ${outcome}`);

  for (const rule of loadPolicy().qualifiedRules)
    assert.ok(t.includes(rule.id), `references/model-routing.md does not list the shipped rule ${rule.id}`);
});

test("executing-waves/return-envelopes — a dispatch returns counts and paths, and the envelope fields are pinned", () => {
  const t = read("references/delegation.md");
  assert.ok(hasHeading("references/delegation.md", "Return envelopes"));
  assert.ok(t.includes("report: .devcycle/reports/<task-id>.md"), "implementer report field missing");
  assert.ok(t.includes("on-device items: <count> | none"), "the on-device count field is gone");
  assert.ok(t.includes("deviations: <count> | none"), "the deviations count field is gone");
  assert.ok(t.includes("findings: .devcycle/findings/<task-id>-round-<n>.md | none"), "reviewer findings field missing");
});

test("every stage runs one engine: no upstream planning or execution skill, and no passage that branches on a profile", () => {
  for (const file of [
    "playbooks/planning-waves.md", "playbooks/executing-waves.md", "playbooks/reviewing-the-branch.md", "playbooks/reviewing-code.md",
    "playbooks/receiving-review.md", "playbooks/verifying-on-device.md", "playbooks/taking-the-fast-path.md", "commands/continue.md",
    "references/evidence.md", "references/ledger.md", "references/output.md", "references/per-task-cycle.md", "references/commit-convention.md", "references/stage-log.md",
  ]) {
    const text = read(file);
    assert.doesNotMatch(text, /`lean`|`thorough`|`profile`|the profile|profile-conditional|every profile/i, file);
    assert.doesNotMatch(text, /superpowers:(?:writing-plans|subagent-driven-development|test-driven-development)/, file);
  }
  assert.ok(hasHeading("playbooks/planning-waves.md", "Plan mechanics"));
});

test("the round cap and the evidence tail each have one owner", () => {
  const configuration = sectionText(read("playbooks/reviewing-the-branch.md"), "configuration") ?? "";
  assert.match(configuration, /\*\*round cap\*\* for the findings loop is 3\b/);
  assert.match(read("agents/implementer.md"), /tail 20 lines/);
  for (const file of ["references/evidence.md", "references/per-task-cycle.md"]) assert.doesNotMatch(read(file), /Evidence tail/, file);
  for (const file of ["playbooks/receiving-review.md", "playbooks/verifying-on-device.md"])
    assert.match(read(file).replace(/\s+/g, " "), /round cap[^.]*`(?:\$\{CLAUDE_PLUGIN_ROOT\}\/)?playbooks\/reviewing-the-branch\.md` § Configuration/, file);
});

test("the safety valve ends the session mid-wave on a reset that forces a clear, through the call that writes the label", () => {
  const valve = read("references/per-task-cycle.md").match(/\*\*Safety valve\.\*\*[\s\S]*?\n\n/)?.[0];
  assert.ok(valve, "references/per-task-cycle.md has no safety valve");
  assert.ok(valve.includes("`depthReset`"), "the valve no longer reads depthReset");
  assert.ok(valve.includes(FORCED_CLEAR_READ), "the valve no longer loads which resets force a clear");
  assert.ok(valve.includes("`--mid-wave <k>/<n>`"), "the valve no longer ends the session with the mid-wave handoff");
});

test("task-reviewer/owns-its-findings-file — the reviewer has Write and persists its own findings", () => {
  const a = read("agents/task-reviewer.md");
  assert.match(a, /^tools:.*\bWrite\b/m, "task-reviewer must grant Write to persist its findings file");
  assert.match(a, /\.devcycle\/findings\/<task-id>-round-<n>\.md/);
  assert.ok(read("references/per-task-cycle.md").includes("`missing-findings`"), "references/per-task-cycle.md no longer handles a missing findings file");
});

test("the agents name the git guard instead of repeating the commands it denies (#734)", () => {
  for (const name of ["implementer", "task-reviewer", "red-team-reviewer", "on-device-driver"]) {
    const text = read(`agents/${name}.md`);
    assert.ok(text.includes("hooks/block-destructive-git.mjs"), `agents/${name}.md must name the git guard`);
    assert.doesNotMatch(text, /git stash|git restore|git reset|git checkout --/, `agents/${name}.md repeats what the git guard denies`);
  }
});

// A bare path to the owning section is not a read and no hook stops a `Bash` write, so each reviewer
// holding `Bash` has to be told in its own prompt.
test("the diff reviewers are told that Bash never writes the tree (#734)", () => {
  for (const name of ["task-reviewer", "red-team-reviewer"]) {
    const text = read(`agents/${name}.md`).replace(/\s+/g, " ");
    assert.match(text, /`Bash` never writes the tree\b/, `agents/${name}.md no longer bans a Bash write`);
  }
  const redTeam = read("agents/red-team-reviewer.md").replace(/\s+/g, " ");
  assert.match(redTeam, /`Bash` never writes the tree\b[^.;]*\bformatter\b[^.;]*\bwrite mode\b/, "the ban no longer covers formatters in write mode");
});

test("fast-path/mini-cycle — the fast path keeps its evidence files and its task reviewer", () => {
  const t = read("playbooks/taking-the-fast-path.md");
  assert.ok(hasHeading("playbooks/taking-the-fast-path.md", "The mini-cycle"));
  assert.ok(t.includes(".devcycle/evidence/fast-before.txt"), "fast-path before-evidence path missing");
  assert.ok(t.includes(".devcycle/evidence/fast-after.txt"), "fast-path after-evidence path missing");
  assert.ok(t.includes("`devcycle:task-reviewer`"), "the fast path no longer dispatches the task reviewer");
});

test("finishing-the-cycle/artifact-cleanup — the ephemeral set is enumerated and a tracked file is never removed", () => {
  const t = read("playbooks/finishing-the-cycle.md");
  assert.ok(hasHeading("playbooks/finishing-the-cycle.md", "Clean up this cycle's ephemeral artifacts"));
  for (const path of [".devcycle/reports/*", ".devcycle/evidence/*", ".devcycle/findings/*"])
    assert.ok(t.includes(`\`${path}\``), `the ephemeral set no longer lists ${path}`);
  assert.ok(t.includes("git ls-files --error-unmatch"), "the tracked-file guard command is gone");
});

test("finish's .devcycle screen honours the repo's own name through the allowance section (#430)", () => {
  const finish = read("playbooks/finishing-the-cycle.md");
  assert.ok(finish.includes("redaction-check.mjs --advisory-identity --own-repo --dir .devcycle"), "the .devcycle screen does not pass --own-repo");
  assert.ok(finish.includes("references/review-comments.md the-destination-name-allowance"), "finish does not read the allowance section");
  assert.ok(read("references/review-comments.md").includes("--allow-found-terms"), "the allowance no longer names its rerun flag");
});

test("the allowance section exists and names where the allowed name comes from", () => {
  const section = sectionText(read("references/review-comments.md"), "the-destination-name-allowance");
  assert.ok(section, "references/review-comments.md has no destination-name allowance section");
  assert.ok(hasHeading("references/review-comments.md", "The destination-name allowance"));
  assert.ok(section.includes("--own-repo") && section.includes("--repo"), "the allowance no longer names the --repo and --own-repo sources");
});

test("the cleanup split names the run record's startedAt and the plan-work directory it falls back to", () => {
  const t = read("playbooks/finishing-the-cycle.md");
  assert.ok(t.includes("startedAt"));
  assert.ok(t.includes(".devcycle/plan-work/<run id>/"));
});

test("onboarding-a-repo/output-shape — the scaffold template names the commands it records", () => {
  const t = read("playbooks/onboarding-a-repo.md");
  assert.ok(hasHeading("playbooks/onboarding-a-repo.md", "Output"));
  assert.ok(hasHeading("playbooks/onboarding-a-repo.md", "Detection — read, never guessed"));
  assert.match(t, /## devcycle onboarding/);
  for (const line of ["Stack: <detected", "Test: `<exact command>`", "Build: `<exact command>`", "Lint: `<exact command"])
    assert.ok(t.includes(line), `scaffold line missing: ${line}`);
});

test("onboarding-a-repo/stop-on-existing-scaffold — the idempotency check runs first", () => {
  assert.ok(hasHeading("playbooks/onboarding-a-repo.md", "Idempotency check, first"));
});

test("planning-waves/dependency-declarations — the three declaration forms and the dispatch map are pinned", () => {
  const format = read("references/plan-task-format.md");
  for (const form of ["none (completely independent)", "Task 2 (consumes its X interface)", "Tasks 1+4 committed"])
    assert.ok(format.includes(form), `the dependency declaration form is gone: ${form}`);
  assert.ok(hasHeading("playbooks/planning-waves.md", "Dispatch Map — required final section"));
});

test("planning-waves/feasibility-gate — the feasibility gate precedes detailed planning and ends in GO or NO-GO", () => {
  assert.ok(hasHeading("playbooks/planning-waves.md", "Feasibility gate — before any detailed planning"));
  const t = read("playbooks/planning-waves.md");
  assert.ok(t.includes("NO-GO"), "the gate no longer ends in a NO-GO verdict");
});

test("planning-waves/quality-constraints — the constraint section keeps its line shape and each task carries its ids", () => {
  const t = read("playbooks/planning-waves.md");
  assert.ok(hasHeading("playbooks/planning-waves.md", "Quality constraints — derived, before any task is written"));
  assert.ok(t.includes("QC1 — <do or don't> (measured against: <repo convention or named source>)"), "the QC line shape changed");
  assert.ok(t.includes("`**Quality constraints:**`"), "tasks no longer carry a Quality constraints line");
});

test("planning hands off through the reset rule; references/drive.md's start path starts, watches and stops the driver", () => {
  const t = read("playbooks/planning-waves.md");
  assert.ok(hasHeading("playbooks/planning-waves.md", "Handoff — required final output"));
  const handoff = t.slice(t.indexOf("## Handoff — required final output"));
  assert.ok(handoff.includes("`planning → execution (plan approved)`"), "the planning boundary no longer names its reset rule row");
  assert.ok(hasHeading("references/drive.md", "The start path"));
  const start = sectionText(read("references/drive.md"), "the-start-path");
  assert.ok(start, "references/drive.md has no `## The start path` section");
  assert.ok(start.includes("<W> waves · <T> tasks · <C> committed — next: wave <w>"), "the start path no longer prints the overview");
  for (const flag of ["--detach", "--follow", "--wait", "--stop"])
    assert.ok(start.includes(`scripts/drive-execution.mjs" ${flag}`) || start.includes(`.md ${flag}`) || start.includes(` ${flag} `),
      `the start path no longer names drive-execution.mjs ${flag}`);
  assert.match(start, /--since <logOffset>/, "the follow watch no longer resumes from the start's log offset");
  assert.match(start, /\bMonitor\b/, "the follow watch no longer runs under Monitor");
  assert.ok(start.includes("references/drive.md when-the-run-ends"), "the start path no longer says what to do when --wait returns");
  assert.ok(sectionText(read("references/resume.md"), "execution-resume")?.includes('scripts/read-section.mjs" references/drive.md drive-actions'),
    "references/resume.md § Execution resume no longer reads references/drive.md's drive actions");
});

test("a planning session that goes on into execution enters through /devcycle:continue's execution resume", () => {
  const handoff = read("playbooks/planning-waves.md");
  assert.ok(citesPath("playbooks/planning-waves.md", "commands/continue.md"), "the planning handoff no longer points at commands/continue.md");
  assert.ok(handoff.includes("handoff-mark.mjs --pending") && handoff.includes("wave-setup.mjs"), "the planning handoff no longer orders the pending mark against wave-setup");
  assert.ok(handoff.includes("`--knobs`"), "the planning handoff no longer passes the knobs line");
  assert.ok(hasHeading("commands/continue.md", "Execution resume"));
  assert.ok(sectionText(read("references/resume.md"), "execution-resume")?.includes("`drive.action`"), "the execution resume no longer reads drive.action");
});

test("reviewing-code/lens-construction — lens construction is its own section and a spec lens needs a specPath", () => {
  assert.ok(hasHeading("playbooks/reviewing-code.md", "2. Research and lens construction"));
  assert.ok(read("playbooks/reviewing-code.md").includes("`specPath`"), "the spec-compliance lens no longer keys on specPath");
});

test("reviewing-the-branch/bounded-review-loop — the findings loop is bounded and mints fix task ids of one shape", () => {
  const t = read("playbooks/reviewing-the-branch.md");
  assert.ok(hasHeading("playbooks/reviewing-the-branch.md", "Findings loop (bounded by the round cap)"));
  assert.ok(t.includes("branch-fix-<round>-<n>"), "the minted fix task-id shape changed");
});

test("reviewing-the-branch/fix-dispatch-model — the findings loop prints each fix's model, and reconcile reuses that loop", () => {
  const loop = sectionText(read("playbooks/reviewing-the-branch.md"), "findings-loop-bounded-by-the-round-cap") ?? "";
  assert.ok(loop.includes('node "${CLAUDE_PLUGIN_ROOT}/scripts/model-policy.mjs" --role implementer --ceiling <this session\'s own model id> --knob "<subagentModel>" --failures <count>'),
    "the findings loop no longer runs the exact call that prints a fix implementer's model");
  assert.ok((sectionText(read("playbooks/receiving-review.md"), "the-actionable-path") ?? "").includes("${CLAUDE_PLUGIN_ROOT}/playbooks/reviewing-the-branch.md"),
    "reconcile no longer reuses the findings loop");
});

test("#812: a fix round is proven once, by the script, and a red gate keeps the loop open", () => {
  const loop = sectionText(read("playbooks/reviewing-the-branch.md"), "findings-loop-bounded-by-the-round-cap") ?? "";
  const rerun = numberedStep(loop, 3);
  assert.ok(rerun.includes('node "${CLAUDE_PLUGIN_ROOT}/scripts/fix-round-gate.mjs" --round <round> --ref <the spec path> --plan <the plan\'s path>'), "the loop no longer runs the round's gate through its script");
  assert.match(rerun, /in the background/, "the gate no longer runs beside the re-review");
  for (const action of ["green", "red", "unrunnable", "busy"]) assert.ok(rerun.includes(`\`${action}\``), `the loop does not say what \`${action}\` leads to`);
  assert.match(numberedStep(loop, 4), /a red gate included/, "the loop can end on a red gate");
});

test("#812: implementers and reviewers are told to run no whole suite or gate of their own", () => {
  const owner = sectionText(read("references/evidence.md"), "how-wide-to-test") ?? "";
  assert.match(owner.replace(/\s+/g, " "), /An implementer or a reviewer runs no whole suite and no whole gate of its own\./);
  for (const agent of ["implementer", "task-reviewer", "red-team-reviewer"])
    assert.match(read(`agents/${agent}.md`).replace(/\s+/g, " "), /never the whole suite or gate \(`references\/evidence\.md` § How wide to test\)/, agent);
});

test("only a blocking finding opens another round; a medium one gets one fix, also in the last round", () => {
  const loop = sectionText(read("playbooks/reviewing-the-branch.md"), "findings-loop-bounded-by-the-round-cap") ?? "";
  const rows = loop.split("\n").filter((l) => /^\s*\|/.test(l) && !/^\s*\|\s*-/.test(l)).map((l) => l.split("|").slice(1, -1).map((c) => c.trim()));
  const outcomeOf = (...words) => rows.find(([situation]) => words.every((w) => situation.toLowerCase().includes(w)))?.[1] ?? "";
  assert.match(outcomeOf("blocking", "rounds left"), /\bre-review\b/);
  assert.match(outcomeOf("only medium"), /^Fix\b[^|]*\bgate\b[^|]*`resolved`[^|]*\bno re-review\b/, "a medium-only round still costs a review round");
  assert.match(outcomeOf("cap reached", "blocking"), /`exhausted-unresolved`/);
  const two = numberedStep(loop, 2);
  assert.match(two, /\*\*Only an open `critical` or `high` finding opens another round\.\*\*/);
  assert.match(two, /`medium` finding gets one fix[^.]*\blast round\b/);
  assert.match(two, /re-review still finds[^.]*\bcarry-over\b[^.]*\bno second fix\b/);
  assert.ok(loop.includes("--carry"), "an open finding is not handed to the next round's reader");
  assert.match(sectionText(read("playbooks/reviewing-the-branch.md"), "review-report") ?? "", /^- Medium findings: .*gate only/m, "a fix no reviewer read is not marked");
});

test("fixes are dispatched one agent per file group, announced first, and logged with the findings they cover", () => {
  const loop = sectionText(read("playbooks/reviewing-the-branch.md"), "findings-loop-bounded-by-the-round-cap") ?? "";
  const two = numberedStep(loop, 2);
  assert.ok(two.includes('node "${CLAUDE_PLUGIN_ROOT}/scripts/lens-results.mjs" fix-groups --dir <the round directory>'), "the groups are judged by hand");
  assert.match(two, /print its `summary`[^.]*before/i, "the number of fix agents is not announced");
  assert.match(two, /one fresh `devcycle:implementer` per group/);
  assert.match(two, /highest[^.]*failed|failed[^.]*highest/, "a group has no failure count");
  assert.match(numberedStep(loop, 3), /`--data '\{"sha":"<commit>","findings":\[<places>\]\}'`/);
  const row = sectionText(read("references/stage-log.md"), "branch-review") ?? "";
  assert.match(row, /`fix-<round>-gate-<k>`/);
  assert.match(row, /`findings`[^|]*without it[^|]*`<n>` alone/, "a line from an older version covers nothing");
});

test("a red gate no blocking fix caused is repaired without a reviewer, and the script says when to stop", () => {
  const three = numberedStep(sectionText(read("playbooks/reviewing-the-branch.md"), "findings-loop-bounded-by-the-round-cap") ?? "", 3);
  assert.match(three, /`blocking`[^.]*\bopen again\b/, "a serious finding whose fix broke the gate may close");
  assert.match(three, /`branch-fix-<round>-gate-<k>`[^.]*`reds`/, "two repairs of one round share an id");
  assert.match(three, /\bno reviewer\b/);
  assert.match(three, /`stop`[^.]*\bask\b/);
  assert.ok(three.includes("`task=branch event=user-decision outcome=gate repair of round <round> granted`"), "a granted repair is recorded where the script does not look");
});

test("a blocking finding a red gate reopened gets its fix group from the script, once the gate has answered", () => {
  const loop = sectionText(read("playbooks/reviewing-the-branch.md"), "findings-loop-bounded-by-the-round-cap") ?? "";
  assert.ok(numberedStep(loop, 2).includes("fix-groups --dir <the round directory> [--leave <ref>[,<ref>…]] [--include <ref>[,<ref>…]]"), "the command cannot take a reopened finding");
  const three = numberedStep(loop, 3);
  assert.match(three, /`blocking` group's `critical` and `high` findings are open again/, "a medium member of the group gets a second fix");
  assert.match(three, /re-review's round directory[^.]*\bafter the gate\b[^.]*`--include <their refs there>`/, "a reopened finding has no group, so no fix agent");
  assert.match(three, /`--carry` drops a `refuted` one that `--include` does not name, so name every reopened finding there/, "a reopened finding is fixed and never re-reviewed");
  assert.doesNotMatch(three, /_added\.json/, "a reopened finding that --include carries is filed a second time");
});

test("a finding a red gate reopened is recorded on the ledger, so a resumed session groups it again", () => {
  const loop = sectionText(read("playbooks/reviewing-the-branch.md"), "findings-loop-bounded-by-the-round-cap") ?? "";
  assert.match(numberedStep(loop, 3), /As soon as the red is judged, also at the cap\b[^.]*, log `task=branch event=gate outcome=round <round> reopened <[^>]*comma-separated>` with the round counter's `ref=`/, "at the cap the reopening lives only in the session and is lost at /clear");
  const one = numberedStep(loop, 1);
  const cutOff = one.slice(one.indexOf("**A round cut off among its fixes"), one.indexOf("**The ledger is the round counter"));
  assert.match(cutOff, /`--include`[^.]*`reopened` line of that round\b/, "a reopened line logged before the round's verdict is missed");
  assert.match(cutOff, /older than that line fixes none/, "the fix that turned the gate red still counts as fixing the finding");
  const owner = sectionText(read("references/ledger.md"), "the-event-line") ?? "";
  assert.match(owner, /`event=gate outcome=round <r> reopened <refs>`/, "the ledger does not own the line");
});

test("every re-review runs one combined reviewer and the refuter, whatever the diff or the risk", () => {
  const selection = (sectionText(read("playbooks/reviewing-the-branch.md"), "engine-selection") ?? "").replace(/\s+/g, " ");
  assert.match(selection, /\*\*Every re-review runs one reviewer\*\*[^.]*`combined`[^.]*every lens charter/);
  assert.match(selection, /`addedLenses`/);
  assert.match(selection, /finishes a first review that died[^.]*its own lens set/, "a dead first review comes back with one reviewer");
  const engine = (sectionText(read("playbooks/reviewing-code.md"), "3-engine-selection") ?? "").replace(/\s+/g, " ");
  assert.match(engine, /`playbooks\/reviewing-the-branch\.md` § Engine selection/, "§ 3 does not name the exception to its lens plan");
  assert.doesNotMatch(engine, /Driven \(unattended\)/);
});

test("only a first review seeds its lens set from the risk answer, so a re-review saves the one lens it runs", () => {
  const engine = (sectionText(read("playbooks/reviewing-code.md"), "3-engine-selection") ?? "").replace(/\s+/g, " ");
  assert.match(engine, /first review's `save-lenses` payload holds § 2's lenses plus those\b/, "the risk lenses of a first review that died unsaved are lost");
  assert.doesNotMatch(engine, /every round's `save-lenses`|each later round/i, "a re-review is told to save the full lens set, and the engine dispatches every lens in it");
});

test("reconcile takes the loop's rules with its own ids, and keeps what it must remember in the ledger", () => {
  const path = (sectionText(read("playbooks/receiving-review.md"), "the-actionable-path") ?? "").replace(/\s+/g, " ");
  assert.match(path, /`reconcile-fix-<round>-<n>`/);
  assert.match(path, /`--task reconcile`/);
  assert.match(path, /`task=reconcile` `event=committed` line `references\/ledger\.md`/);
  assert.match(path, /only those with this run's id as `ref=`/, "a cut-off round may read another run's fix as its own");
  assert.doesNotMatch(path, /even medium ones alone/);
});

test("the ledger's owner defines the reconcile committed line, scoped by the run's own id", () => {
  const line = (sectionText(read("references/ledger.md"), "the-event-line") ?? "").replace(/\s+/g, " ");
  assert.match(line, /`task=reconcile`[^.]*`event=committed outcome=fix-<round>-<n> covers <places>`/);
  assert.match(line, /`ref=`[^.]*reconcile run's own id[^.]*`playbooks\/receiving-review\.md` § Intake/);
});

const reconcilePart = (slug) => (sectionText(read("playbooks/receiving-review.md"), slug) ?? "").replace(/\s+/g, " ");

test("a reconcile run is resumed only once its confirmation is saved, and any other run fetches fresh", () => {
  const intake = reconcilePart("intake");
  assert.match(intake, /never the cycle's/, "two reconciles of one cycle share an id");
  assert.match(intake, /`<pr>` is `paste-<sha>` for a pasted review\b[^.]*`git hash-object <paste file>`/, "a new paste resumes an older one's run and is never read");
  assert.match(intake, /Resume only a run whose `\.devcycle\/review-intake\/reconcile-<pr>-\*\.json` envelope has a `<run-id>\.confirmed` beside it \(§ Batched confirmation\) and no `<run-id>\.done`, when that record names this run's branch/, "an abandoned or empty intake is resumed, and newer comments are never fetched");
  assert.match(intake, /run no intake, classification, cross-reference or confirmation/, "a resumed run redoes what the user already confirmed");
  assert.ok(intake.includes("rename each envelope of this PR (any paste, if pasted) that has no `.done` to `<run-id>.abandoned`"), "a fresh intake drops an abandoned run's comments as already seen");
  assert.match(intake, /mint `reconcile-<pr>-<stamp>`/);
  assert.match(reconcilePart("batched-confirmation"), /save `\.devcycle\/review-intake\/<run-id>\.confirmed`: [^.]*`refs`/, "the confirmation is lost at /clear");
  assert.match(reconcilePart("finish"), /`\.devcycle\/review-intake\/<run-id>\.done`/, "a finished run is resumed by the next one");
});

test("a resumed reconcile reuses its drafted replies, so none is posted twice", () => {
  assert.match(reconcilePart("intake"), /reply draft written after that record is reused unchanged\b[^.]*`pr-review-post\.mjs` skips only an identical body/, "a reworded draft posts a second reply");
});

test("the saved confirmation holds what each reply states, so a resumed run can still write it", () => {
  assert.match(reconcilePart("batched-confirmation"), /\.confirmed`: this run's branch\b[^.]*envelope index[^.]*`file:line`[^.]*\bpassage\b[^.]*\breason\b[^.]*\bgap\b/, "a decline or already-handled reply has no evidence after /clear");
});

test("a failed intake is reported and ends the run, not read as nothing to reconcile", () => {
  assert.match(reconcilePart("intake"), /command exits non-zero\b[^.]*\breport its message and stop\b[^.]*\bnot "nothing to reconcile"/);
});

test("reconcile keeps each check's verdicts in a directory of its own, so no later one renumbers them", () => {
  assert.match(reconcilePart("cross-reference"), /`<dir>` is `\.devcycle\/review\/<run-id>`, a re-check's `\.devcycle\/review\/<run-id>-<round>`/);
  assert.doesNotMatch(read("playbooks/receiving-review.md"), /review\/standalone/, "a shared directory is rewritten by the next review");
});

test("a resumed reconcile finishes the fix of every confirmed comment, one rated low or refuted included", () => {
  assert.match(reconcilePart("intake"), /fix every confirmed comment no logged fix covers, `low` and `refuted` included/);
});

test("reconcile gives every confirmed comment a fix group and a re-check, one the reader refuted or rated low included", () => {
  const path = reconcilePart("the-actionable-path");
  assert.match(path, /first re-check carries\b[^:]*:[^.]*`propose-merges --leave` and each confirmed one's with `--include`/, "a confirmed comment --carry drops is never re-checked");
  assert.match(path, /first fix groups\b[^.]*\bsame two flags\b[^.]*\brefuted\b[^.]*`low`/, "a confirmed comment the script would leave out gets no fix agent");
});

test("reconcile re-reviews a confirmed critical or high comment, also one the reader refuted", () => {
  assert.match(reconcilePart("the-actionable-path"), /confirmed one rated `critical` or `high` counts as blocking for opening a re-review, whatever the reader said\b/, "a refuted finding never blocks, so its fix closes with no re-review");
});

test("reconcile answers a comment the loop carried over as deferred and keeps its thread open", () => {
  const path = (sectionText(read("playbooks/receiving-review.md"), "the-actionable-path") ?? "").replace(/\s+/g, " ");
  assert.match(path, /Once the fix loop has ended\b/, "a reply is drafted before the re-review has judged the fix");
  assert.match(path, /carried over or still open\b[^.]*`medium`[^.]*re-review still finds[^.]*\bdeferred status\b/, "a carried medium comment is answered as fixed");
  assert.match(path, /`Fixed in <file> \(proven by the gate only\): <summary>`/, "a fix no reviewer read is not marked");
  const scope = (read("references/review-comments.md").split("**Closed-from-our-side scope.**")[1] ?? "").split("\n\n")[0].replace(/\s+/g, " ");
  assert.match(scope, /Leave every other thread open\b[^.]*`actionable-valid` item carried over or still open\b/, "a carried comment's thread is resolved as fixed");
});

test("a reply to a fixed comment names the changed file, never a commit id a rebase would replace", () => {
  const table = read("references/review-comments.md").split("\n").find((l) => l.startsWith("| `actionable-valid`")) ?? "";
  for (const [where, text] of [["the playbook", reconcilePart("the-actionable-path")], ["the bucket table", table]]) {
    assert.match(text, /`Fixed in <file>: <summary>`/, `${where} does not name the changed file`);
    assert.doesNotMatch(text, /Fixed in <(?:sha|commit)/i, `${where} cites a commit id`);
  }
  assert.match(reconcilePart("the-actionable-path"), /`<file>` is the repo-relative path\b[^.]*\bnever a commit id\b[^.]*\brebase\b/, "nothing says why the id is left out");
});

// One `<n>.` step of a section, on one line.
const numberedStep = (section, n) =>
  (section.split(/^(?=\d+\. )/m).find((s) => s.startsWith(`${n}. `)) ?? "").replace(/\s+/g, " ");

test("a round with nothing to resume starts from its own lens set, so a re-review stays one reviewer", () => {
  const loop = sectionText(read("playbooks/reviewing-the-branch.md"), "findings-loop-bounded-by-the-round-cap") ?? "";
  assert.match(numberedStep(loop, 1), /With nothing to resume, [^.]*start from the round's own lens set \(§ Engine selection\)/, "a re-review is told to start every lens");
});

test("the loop asks for a green gate only where a fix was committed, so a review with nothing to fix can end", () => {
  const loop = sectionText(read("playbooks/reviewing-the-branch.md"), "findings-loop-bounded-by-the-round-cap") ?? "";
  assert.match(numberedStep(loop, 4), /\bwhere a round committed a fix, the last gate run is `green`/, "a review with nothing to fix waits for a gate it never starts");
});

test("#813: a round cut off among its fixes is finished before the re-review, and each committed fix is logged", () => {
  const loop = sectionText(read("playbooks/reviewing-the-branch.md"), "findings-loop-bounded-by-the-round-cap") ?? "";
  const first = numberedStep(loop, 1);
  assert.match(first, /cut off among its fixes is finished first\.\*\* [^.]*`fix-<round>-<n>`[^.]*before the re-review/, "the open fixes no longer come first");
  assert.match(first, /\balso when no re-review follows\b/, "the last round's medium fixes are lost at a cut-off");
  assert.match(first, /\bits findings that step 2 groups \(by the choices logged for it\b/, "a carried-over finding may be fixed");
  assert.match(first, /\bspends no round\b/, "finishing a cut-off round may spend one");
  assert.match(first, /\bcut-off fix left in the tree stay\b/, "a half-written fix may be thrown away");
  assert.match(numberedStep(loop, 3), /commits each fix on receipt and logs `fix-<round>-<n>`/, "a committed fix is no longer logged");
});

test("at the cap with a blocking finding open, nothing of that round is fixed until another round is granted", () => {
  const loop = sectionText(read("playbooks/reviewing-the-branch.md"), "findings-loop-bounded-by-the-round-cap") ?? "";
  assert.match(numberedStep(loop, 2), /At the cap with a blocking finding open\b[^.]*\bno fix until the user grants another round\b[^.]*`medium` ones are listed/, "the fix rule still sends the exhausted round's findings to a fix");
  const row = loop.split("\n").find((line) => line.trim().startsWith("| Cap reached")) ?? "";
  assert.match(row, /`exhausted-unresolved`: fix nothing more, list the open `medium` findings\b/, "the cap row only says to stop and report");
  assert.match(numberedStep(loop, 1), /\bexcept at the cap with a blocking finding open and no round granted\b/, "a resumed session fixes an exhausted round's findings");
});

test("#680: every caller passes what keeps a left or unfiled finding in or out of the merge", () => {
  const branch = read("playbooks/reviewing-the-branch.md");
  const loop = sectionText(branch, "findings-loop-bounded-by-the-round-cap") ?? "";
  assert.ok(numberedStep(loop, 2).includes("`task=branch event=user-decision outcome=medium findings carried over: <their refs>`"), "a left medium finding is not logged");
  assert.match(numberedStep(loop, 3), /`--carry [^`]*_refutation\.json`[^.]*`--leave`[^.]*`medium`/, "round 2 no longer leaves the medium findings the user asked to leave");
  assert.match(numberedStep(loop, 4), /`medium` finding[^.]*\bleave\b[^.]*\bresidue\b/, "a left medium finding counts as open");
  assert.ok((sectionText(branch, "engine-selection") ?? "").includes("`propose-merges --from`"), "a user-run code-review's findings no longer go through the merge");
  const reconcile = (sectionText(read("playbooks/receiving-review.md"), "the-actionable-path") ?? "").replace(/\s+/g, " ");
  assert.match(reconcile, /_refutation\.json`[^:]*`actionable-valid`[^.]*`propose-merges --leave`/, "reconcile carries comments the user did not confirm");
  const engine = (sectionText(read("playbooks/reviewing-code.md"), "3-engine-selection") ?? "").replace(/\s+/g, " ");
  assert.ok(engine.includes("`--dir .devcycle/review/standalone --from <file>`"), "§ 3 no longer says how to merge without a resultDir");
  assert.match(engine, /`<dir>` is the `resultDir`, else the directory the caller names, else `\.devcycle\/review\/standalone`/, "a caller's own directory is overwritten by the shared one");
  assert.match(engine, /_added\.json`[^.]*`--from`[^.]*`propose-merges`/, "§ 3 no longer passes the unfiled findings beside a saved lens set");
  assert.match(engine, /`--carry [^`]*_refutation\.json>`[^.]*`--leave <ref>/, "§ 3 no longer names the carry and leave flags");
});

test("#680: references/findings.md alone says which outcome blocks, and the branch review shows refuted findings", () => {
  const severity = (sectionText(read("references/findings.md"), "severity") ?? "").replace(/\s+/g, " ");
  assert.match(severity, /`critical` and `high`[^.]*`verified` or `suspected`/, "§ Severity no longer blocks a suspected critical or high finding");
  assert.match(severity, /\brefuted\b[^.;]*\bnever blocks\b/, "§ Severity no longer says a refuted finding does not block");
  const restating = surfaceFiles().filter((f) => f !== "references/findings.md" && /refuted finding never blocks|`verified` or `suspected`/.test(read(f).replace(/\s+/g, " ")));
  assert.deepEqual(restating, [], "which outcome blocks has a second owner");
  assert.ok(!/`medium` and `low` are carry-overs/.test(severity), "§ Severity still calls medium a carry-over");
  assert.ok(read("references/findings.md").includes("`needsExecution`"), "no rule acts on needsExecution");
  const report = sectionText(read("playbooks/reviewing-the-branch.md"), "review-report") ?? "";
  assert.match(report, /^- Refuted: /m, "the branch review report has no line for refuted findings");
});

test("#680: the trust rule has one owner, which runs its script, and the reviewer agent points at it", () => {
  const decides = sectionText(read("playbooks/reviewing-code.md"), "whose-branch-it-is") ?? "";
  assert.ok(decides.includes('scripts/read-section.mjs" references/audit-run.md a-branch-that-is-not-the-users-own'), "the engine no longer sends a review of another's branch to its rules");
  const trust = sectionText(read("references/audit-run.md"), "a-branch-that-is-not-the-users-own");
  assert.ok(trust, "the trust rule has no section of its own");
  assert.ok(trust.includes('node "${CLAUDE_PLUGIN_ROOT}/scripts/review-conventions.mjs" --base "$base" --branch "$branch"'), "the trust rule does not ask the script which commit to read from");
  assert.ok(trust.includes("`references/branch.md` § Deriving a branch's file set"), "the worktree offer it overrides is not named");
  const rules = trust.replace(/\s+/g, " ");
  assert.match(rules, /\breviewer prompt\b/, "the reviewer prompts no longer carry the rules");
  assert.ok(rules.includes("`git show <ref>:<path>`"), "conventions are no longer read from the base");
  assert.match(rules, /\btest, build, script, hook\b/, "code from the branch may run");
  assert.match(rules, /\bprobe\b/, "a probe may load the branch's code");
  assert.ok(rules.includes("`unverified`"), "a finding that needs execution is no longer left unverified");
  assert.match(rules, /`unsafe`[^:]*\bcommand line\b[^.]*\bcharter\b/, "an unsafe path may reach a command line");
  assert.ok(rules.includes("`_ . / @ + , = -`"), "the rule no longer names the characters the script lets through");
  assert.match(rules, /\bsingle-quote\b/, "a branch path may go on a command line unquoted");
  assert.match(rules, /\bbase file\b[^.]*`unsafe`[^.]*\bnot read\b/, "a convention left unread is no longer reported");
  assert.match(rules, /\bworktree\b/, "a worktree of the branch may be offered");
  assert.match(rules, /`checkedOut: true`[^-]*\bstop\b/, "a checkout that holds the branch no longer stops the run");
  const agent = read("agents/red-team-reviewer.md").replace(/\s+/g, " ");
  assert.match(agent, /\bprobe\b[^.]*\(`playbooks\/reviewing-code\.md` § Whose branch it is\)/, "the agent's licence to run tests names no exception");
  const needsRun = (sectionText(read("playbooks/reviewing-code.md"), "3-engine-selection") ?? "").split(/\n\s*\n/)
    .find((p) => p.includes("`needsExecution`") && p.includes("`ran`")) ?? "";
  assert.ok(needsRun.includes("§ Whose branch it is") && needsRun.includes("`unverified`"), "the refutation reader runs a finding on a branch that is not the user's own");
});

test("reviewing-the-branch/engine-selection — the report's engine and rounds lines come from their templates", () => {
  const t = read("playbooks/reviewing-the-branch.md");
  assert.ok(hasHeading("playbooks/reviewing-the-branch.md", "Engine selection"));
  assert.ok(t.includes("- Engine: <single | single + user-run code-review>"), "the engine line's value set changed");
  assert.ok(t.includes("- Rounds: <n> of <cap>"), "the rounds line changed");
  assert.ok(t.includes("`--set 'checklist=none — trace found a rendered surface (<surfaces>); on-device generates one'`"), "the trace-found checklist marker is gone");
});

test("reviewing-the-branch/engine-line — the engine line comes from reviewing-code.md", () => {
  assert.ok(citesPath("playbooks/reviewing-the-branch.md", "playbooks/reviewing-code.md"));
  assert.ok(read("playbooks/reviewing-the-branch.md").includes("- Engine:"));
});

test("#438: the single engine asks lens-results.mjs which lenses are missing", () => {
  const code = read("playbooks/reviewing-code.md");
  assert.ok(hasHeading("playbooks/reviewing-code.md", "3. Engine selection"));
  assert.ok(code.includes('scripts/lens-results.mjs" missing --dir <resultDir>'), "§ 3 no longer asks the script which lenses are missing");
});

test("#671, #680: § 3 alone owns the diff file, the receipt check and the reviewer line", () => {
  const engine = sectionText(read("playbooks/reviewing-code.md"), "3-engine-selection") ?? "";
  for (const call of [
    'scripts/lens-results.mjs" write-diff --dir <dir> --ref <base>..<branch>',
    'scripts/lens-results.mjs" check-receipt --dir <dir> --ref <base>..<branch> --from',
    'scripts/model-policy.mjs" --role branch-review --ceiling <this session\'s own model id> --knob "<subagentModel>"',
    "`Lens reviewers: <n>, on <model>`",
    "`Lens reviewers: 1, carrying all <n> lenses, on <model>`",
  ]) assert.ok(engine.includes(call), `§ 3 no longer names: ${call}`);
  const restating = surfaceFiles().filter((f) => f !== "playbooks/reviewing-code.md" && /write-diff|check-receipt/.test(read(f)));
  assert.deepEqual(restating, [], "the diff file and its receipt have one owner");
});

test("#671: § 3's stop for a failing lens names the ledger event it withholds", () => {
  const engine = sectionText(read("playbooks/reviewing-code.md"), "3-engine-selection") ?? "";
  const vocabulary = read("references/ledger.md").match(/event=<([a-z|-]+)>/)?.[1].split("|") ?? [];
  assert.ok(vocabulary.includes("review-verdict"), "references/ledger.md no longer lists review-verdict");
  assert.ok(engine.includes("`review-verdict`"), "§ 3 no longer says a failing lens leaves the round without its verdict event");
});

test("branch review applies the checklist's applicability rule, and its own block carries the skip", () => {
  const handoff = sectionText(read("playbooks/reviewing-the-branch.md"), "handoff") ?? "";
  assert.ok(
    handoff.includes('`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/checklist.md applicability`'),
    "branch review's handoff no longer applies references/checklist.md § Applicability"
  );
  assert.ok(handoff.includes("`--completed branch-review --next finish --skipped on-device`"), "the skip no longer leaves both stage rows through the boundary call");
  assert.ok(handoff.includes("`--set 'checklist=none — on-device not applicable (<reason>)'`"), "the skip's state-file marker is gone");
  assert.ok(handoff.includes("`on-device: none (no rendered surface)`"), "the skip block's on-device artifact is gone");
  assert.ok(handoff.includes("`on-device skipped: <reason>`"), "the skip block's carry-over is gone");
  assert.ok(handoff.includes("`branch-review → finish (no rendered surface)`"), "the skip boundary no longer names its reset rule row");

  assert.ok(
    read("references/handoff.md").includes("| branch-review → finish (no rendered surface) | Reset rule |"),
    "the skip boundary's row is gone"
  );

  const onDevice = cycleRoutes().get("on-device") ?? "";
  assert.ok(onDevice.includes("references/checklist.md"), "cycle.md's on-device step no longer cites the checklist contract");
  const stageNotes = JSON.parse(read("references/stages.json"));
  assert.ok(stageNotes["branch-review"].note, "the branch-review re-entry note is gone");
  assert.ok(stageNotes["on-device"].note.includes("human-required"), "the on-device re-entry note no longer names the human-required step");
});

test("every removed setting has a changelog record and stays in the contract as retired", () => {
  const { knobs, retiredKnobs } = JSON.parse(read("tests/fixtures/cycle-format-contract.json"));
  const changelog = read("docs/configuration/config-changelog.md");
  for (const key of [
    "crossModelReview", "subagentBudget", "reviewDepth", "implementerModel", "taskReviewerModel", "branchReviewModel",
    "walkthroughModel", "planningBudgetUSD", "learnStalenessSessions", "learnStalenessDays", "learnSessionCap", "profile",
  ]) {
    assert.match(changelog, new RegExp(`change: removed\\n  key: ${key}\\n  note: "[^"]+"`), key);
    assert.ok(retiredKnobs.includes(key), `${key} is not a retired contract knob`);
    assert.ok(knobs.includes(key), `the contract's knob list lost ${key}, which silences the format check`);
  }
});

test("reviewing-code § 3 adds a risk lens without a question through review-risk.mjs, and branch review records it", () => {
  assert.ok(existsSync(join(root, "scripts/review-risk.mjs")), "scripts/review-risk.mjs is missing");
  const code = read("playbooks/reviewing-code.md");
  const engine = code.slice(code.indexOf("## 3. Engine selection"), code.indexOf("## 4. "));
  assert.ok(engine.includes('node "${CLAUDE_PLUGIN_ROOT}/scripts/review-risk.mjs" select --scope <branch|files|repo> --caller <cycle|standalone>'),
    "§ 3 no longer runs the risk scan through review-risk.mjs select");
  assert.ok(engine.includes('node "${CLAUDE_PLUGIN_ROOT}/scripts/review-risk.mjs" answer --caller <cycle|standalone> --riskLenses <added|skipped>'),
    "§ 3 no longer records the added lens");
  const adding = engine.replace(/\s+/g, " ");
  assert.match(adding, /`add-lenses`[^.]*\.[^.]*without a question/, "§ 3 asks before it adds a lens");
  assert.match(adding, /Ask only when `lensRoom`/, "a lens that pushes another out is no longer asked about");
  assert.match(adding, /`Added for <labels> \(<paths>\):/, "§ 3 no longer prints the added lens and its reason");
  assert.match(adding, /<n> lens reviewers run, on <model>/, "§ 3's added-lens line no longer says what the added reviewer costs");
  assert.match(adding, /Say so to leave it out/, "§ 3's added-lens line no longer offers the way out");
  assert.match(adding, /before it returns/, "§ 3 no longer says when a lens can still be left out");
  for (const token of ["`user-correction-at-gate`", "save-lenses"])
    assert.ok(engine.includes(token), `§ 3 no longer names ${token}`);
  for (const form of ["Risk: no signal", "Risk: scan failed (<why>)", "Risk: whole-repo scope, not scanned", "Risk: <labels> → lenses added: <keys>",
    "Risk: <labels> → lenses added (driven): <keys>", "Risk: <labels> → lenses skipped"])
    assert.ok(code.includes("`" + form + "`"), `§ 4 lost the risk-line form ${form}`);
  const branch = read("playbooks/reviewing-the-branch.md");
  assert.ok(branch.includes("--kind event --event review-depth --stage branch-review --riskLenses <none|added|added-driven|skipped> --lensPlan <combined|full>"),
    "branch review no longer records the risk-lens answer");
  assert.ok(branch.includes("- Risk: <the risk line `playbooks/reviewing-code.md` § 4 names>"), "the report template has no risk line");
  assert.ok(branch.includes("- Signals: <the select call's note, or none>"), "the report template has no signals line");
  assert.ok(branch.includes("`.devcycle/review/decision.json`"), "branch review no longer names the cycle's decision record");
  const fast = read("playbooks/taking-the-fast-path.md");
  assert.ok(fast.includes('node "${CLAUDE_PLUGIN_ROOT}/scripts/review-risk.mjs" scan --base'), "the fast path's risk scan is not renamed");
  assert.ok(fast.includes("--riskAnswer skipped"), "the fast path's stay-routine answer no longer counts as the risk answer");
  const row = read("references/ledger.md").split("\n").find((l) => l.startsWith("| `event` |"));
  assert.ok(row.includes("`riskLenses: none|added|added-driven|skipped`"), "the ledger row no longer carries the riskLenses enum");
  assert.match(row, /`playbooks\/reviewing-the-branch\.md` \(`review-depth`\) \|$/);
  assert.ok(citesPath("references/config.md", "scripts/review-risk.mjs"));
  assert.ok(read("references/config.md").includes("`.claude/devcycle-risk.json`"));
});

test("scoping-interview/batched-questions — the discipline section asks its questions through AskUserQuestion", () => {
  const t = read("playbooks/scoping-the-request.md");
  assert.ok(hasHeading("playbooks/scoping-the-request.md", "The discipline"));
  assert.ok(t.includes("AskUserQuestion"), "scoping no longer asks through AskUserQuestion");
});

test("scoping-interview/stop-gate — unknowns stay <tbd> and the scope artifact is written", () => {
  const t = read("playbooks/scoping-the-request.md");
  assert.ok(hasHeading("playbooks/scoping-the-request.md", "Output and handoff"));
  assert.ok(t.includes("`<tbd>`"), "the unknown marker changed");
  assert.ok(t.includes(".devcycle/scope.md"), "the scope artifact path changed");
});

test("verifying-on-device/checklist-shape — the checklist path, state field and dimensions are pinned", () => {
  const t = read("references/checklist.md");
  assert.ok(t.includes("docs/<feature>/on-device-checklist.md"), "the plan-derived checklist path changed");
  assert.ok(t.includes("`checklist:`"), "the state file's checklist field is no longer named");
  assert.ok(t.includes("`(auto)`"), "the auto tag is no longer named");
  for (const dim of ["visual rendering vs intent", "layout / alignment / spacing", "interaction feel", "responsive behavior at real breakpoints", "theme parity", "keyboard / accessibility", "empty / loading / error states", "animation timing"])
    assert.ok(t.includes(dim), `checklist dimension missing: ${dim}`);
});

test("verifying-on-device/diff-derived-checklist — the scratch path and navigation fields are named", () => {
  const c = read("references/checklist.md");
  assert.ok(c.includes(".devcycle/on-device-checklist-<branch-slug>.md"), "the diff-derived scratch path changed");
  assert.ok(hasHeading("playbooks/verifying-on-device.md", "Standalone runs"));
  assert.ok(c.includes("Where:"), "the Where field is no longer named");
  assert.ok(c.includes("How to get there:"), "the How to get there field is no longer named");
});

test("verifying-on-device/no-script-checkoff — the (auto) boundary has its section, and human-required items need a human verdict", () => {
  assert.ok(hasHeading("references/checklist.md", "The `(auto)` boundary"));
  assert.match(read("playbooks/verifying-on-device.md"), /\| `human-required` \|[^\n]*\| every item has a human verdict \|/);
});

test("verifying-on-device/launch-and-teardown — the walkthrough runs its six steps in order and tears down through the launch script", () => {
  const v = read("playbooks/verifying-on-device.md");
  const walk = v.match(/\n## The walkthrough\n[\s\S]*?(?=\n## )/)?.[0] ?? "";
  assert.match(walk,
    /\n1\. \*\*Launch\.\*\*[\s\S]*\n2\. \*\*Agent pass\*\*[\s\S]*\n3\. \*\*Announce the gate\.\*\*[\s\S]*\n4\. \*\*Batch\*\*[\s\S]*\n5\. \*\*Human pass\*\*[\s\S]*\n6\. \*\*Teardown\.\*\*/,
    "the walkthrough must run D5's six steps in order");
  for (const section of ["launch-contract", "tiers"])
    assert.ok(walk.includes(`read-section.mjs" references/checklist.md ${section}`), `the walkthrough must read checklist.md § ${section}`);
  assert.ok(walk.includes('node "${CLAUDE_PLUGIN_ROOT}/scripts/on-device-launch.mjs" stop'), "teardown must run the launch script's stop");
  assert.ok(hasHeading("agents/on-device-driver.md", "On-device driver"));
});

test("the checklist contract owns applicability, header lines, tiers, launch and verdicts; the playbooks cite it", () => {
  const c = read("references/checklist.md");
  for (const slug of ["applicability", "paths", "checklist-header", "item-shape", "dimensions", "tiers", "the-auto-boundary", "launch-contract", "verdicts"])
    assert.ok(sectionText(c, slug) !== null, `references/checklist.md has no section slugged ${slug}`);
  const applicability = sectionText(c, "applicability");
  assert.ok(applicability.includes("`nothing renders (<reason>)`"), "the not-rendered marker changed");
  for (const kind of ["shared styles", "theme tokens", "build or bundler config", "asset pipelines", "templates", "i18n strings"])
    assert.ok(applicability.includes(kind), `the conservative rule no longer counts ${kind} as rendered`);
  assert.match(sectionText(c, "checklist-header"), /^Launch: <exact command\(s\)/m);
  assert.match(sectionText(c, "checklist-header"), /^Ready: </m);
  assert.match(sectionText(c, "item-shape"), /Tier: <structural \| agent-observable \| needs-eyes>/);
  const launch = sectionText(c, "launch-contract");
  assert.ok(launch.includes(".devcycle/on-device-launch.json"), "the launch record path changed");
  const verdicts = sectionText(c, "verdicts");
  for (const v of ["`passed`", "`FAILED`", "`waived`", "`unverified`", "`(auto: <evidence path>)`", "`(confirmed from batch)`"])
    assert.ok(verdicts.includes(v), `the verdict vocabulary lost ${v}`);
  assert.ok(citesPath("playbooks/verifying-on-device.md", "references/checklist.md"), "verifying-on-device.md no longer cites the checklist contract");
  assert.ok(citesPath("playbooks/executing-waves.md", "references/checklist.md"), "executing-waves.md no longer cites the checklist contract");
});

test("the green gate step runs the script that journals both gate outcomes", () => {
  const gate = read("references/per-task-cycle.md").match(/\n6\. \*\*Green gate[\s\S]*?\n7\. /)?.[0] ?? "";
  assert.ok(gate.includes("task-commit.mjs"), "the green gate step must run task-commit.mjs");
  assert.match(read("references/commit-convention.md"), /node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/task-commit\.mjs"/,
    "task-commit.mjs's invocation lives in references/commit-convention.md § The task commit");
  const commit = read("scripts/task-commit.mjs");
  assert.ok(commit.includes('event: "gate-fail"'), "a failing green gate must append a gate-fail event");
  assert.ok(commit.includes('event: "gate-pass-clean"'), "a clean green gate must append a gate-pass-clean event");
});

// #324: the proof runs in a scratch worktree detached at the task's commit, so step 6 no longer defers a red
// to a concurrent sibling; it stays the coordinator's own call.
test("step 6 proves the task's commit through task-commit.mjs and names the unrunnable-proof outcome", () => {
  const gate = read("references/per-task-cycle.md").match(/\n6\. \*\*Green gate[\s\S]*?\n7\. /)?.[0] ?? "";
  assert.ok(gate.includes("task-commit.mjs"), "step 6 must run task-commit.mjs");
  assert.ok(sectionText(read("references/per-task-cycle.md"), "commit-answers").includes("| `proof-unrunnable` |"), "the commit answers no longer name the proof-unrunnable outcome");
  assert.match(gate, /`task-commit\.mjs` on the main thread,\s+never from a dispatch/, "step 6 no longer keeps the commit on the main thread");
  assert.match(gate, /in a scratch worktree detached at that commit/, "step 6 no longer proves the commit in a scratch worktree");
});

// #374: two coordinator turns per task fold into the scripts before them — intake writes the reviewer brief, and
// the verdict call carries the commit's flags; task-dispatch fills the brief's lessons.
test("the per-task cycle folds the reviewer brief into intake and the commit into an accepted verdict", () => {
  const waves = read("references/per-task-cycle.md");
  const intake = waves.match(/\n4\. \*\*Intake\.\*\*[\s\S]*?\n5\. /)?.[0] ?? "";
  assert.ok(intake.includes("--compose-review"), "step 4 must fold the reviewer brief into intake");
  const review = waves.match(/\n5\. \*\*Dispatch devcycle:task-reviewer\*\*[\s\S]*?\n6\. /)?.[0] ?? "";
  assert.match(review, /`reviewBriefPath` without opening it/, "step 5 must dispatch the file at intake's reviewBriefPath, unread");
  // #811: the one call runs both, and it is the subject on it that lets an accept commit.
  assert.match(intake, /task-next\.mjs" --run <id> --subject <n>="<subject>"`/, "the call after each Agent call must carry the commit subject");
  assert.match(review, /`task-verdict\.mjs` on the round's findings[^.]*which commits an accepted task/, "step 5's verdict must commit an accept");
  assert.ok(read("references/plan-task-format.md").includes("`task-dispatch.mjs`"), "the plan task format no longer names task-dispatch.mjs as the lessons filler");
  assert.match(read("references/ledger.md"), /\[--agent-id <id>\] \[--compose-review\]/);
});

// #811: a verdict step sends no notification, so a wake rule that names only dispatches forgets it.
test("the wake rule covers a verdict step left running, not only dispatches", () => {
  const rule = read("references/per-task-cycle.md").match(/\*\*Waiting on dispatches\.\*\*[\s\S]*?\n\n/)?.[0] ?? "";
  assert.match(rule, /While a dispatch is in flight or an answer carries `running`/);
  assert.doesNotMatch(rule, /nothing\s+in flight/);
});

// The way out of `unproven-commit` is the user's, and only a green gate recovers it unaided.
test("the commit answers name the unproven-commit outcome", () => {
  assert.ok(sectionText(read("references/per-task-cycle.md"), "commit-answers").includes("| `unproven-commit` |"), "the commit answers no longer name the unproven-commit outcome");
});

test("the proof's known limit line stays documented", () => {
  assert.ok(read("references/evidence.md").includes("`# devcycle-proof-limit: <note>`"));
});

test("the run-record write-site table declares the event kind", () => {
  const row = read("references/ledger.md").split("\n").find((l) => l.startsWith("| `event` |"));
  assert.ok(row, "references/ledger.md's write-site table has no row for the event kind");
  assert.match(row, /gate-fail/);
  assert.match(row, /user-correction-at-gate/);
});

// One task on a topic branch, with the state, plan and ledger the task scripts read. `run` calls a
// script the way references/per-task-cycle.md does and returns the run-record rows it wrote.
function taskRun(ledgerLines) {
  const RUN = "0123456789abcdef";
  const dir = makeRepo();
  const runsDir = makeTempDir("golden-path-runs-");
  sh("git", ["config", "user.name", "devcycle-test"], { cwd: dir });
  sh("git", ["config", "user.email", "test@devcycle.invalid"], { cwd: dir });
  writeInto(dir, ".gitignore", ".devcycle/\n");
  writeInto(dir, "docs/plan.md", "# Plan\n\n### Task 1: one\n\n**Files:**\n- Modify: src/a.txt\n\n**Evidence:** red-green\n");
  writeInto(dir, "src/a.txt", "a0\n");
  commitAll(dir, "chore: seed");
  const cut = sh("git", ["rev-parse", "--short", "HEAD"], { cwd: dir }).trim();
  sh("git", ["checkout", "-q", "-b", "feat/topic"], { cwd: dir });
  writeInto(dir, ".devcycle/state.md", `# devcycle state\n- stage: execution\n- branch: feat/topic (cut from main at ${cut})\n- run: ${RUN}\n`);
  writeInto(dir, ".devcycle/ledger.md", [
    "Plan: `docs/plan.md`", `Branch: \`feat/topic\` (cut from \`main\` at \`${cut}\`)`, "Profile: `standard` (evidence tail 20 lines)", "",
    ...ledgerLines, "",
  ].join("\n"));
  const env = { ...process.env, DEVCYCLE_RUNS_DIR: runsDir, CLAUDE_DOCTOR_PROJECTS: makeTempDir("golden-path-projects-") };
  delete env.CLAUDE_CODE_SESSION_ID;
  delete env.DEVCYCLE_DRIVE_TOKEN;
  const run = (script, args) => {
    const r = spawnSync(process.execPath, [join(root, "scripts", script), "--run", RUN, "--task", "1", ...args], { cwd: dir, env, encoding: "utf8" });
    assert.equal(r.status, 0, `${script} exited ${r.status}: ${r.stdout}${r.stderr}`);
    return readFileSync(join(runsDir, repoSlug(gitToplevel(dir)), `${RUN}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  };
  return { dir, run };
}
const REVIEW_ROUND = "- [2026-01-01T00:00:00Z] task=1 event=review-round outcome=round 1 ref=none key=1/review-round/1/0";

test("step 5's verdict script journals review-reject with the culprit the findings carry", () => {
  const { dir, run } = taskRun([REVIEW_ROUND]);
  writeInto(dir, ".devcycle/findings/1-round-1.md", "Verdict: needs-changes\nCulprit: novel:missing-edge-case\n\n1. [high] the empty ledger is not handled\n");
  const rows = run("task-verdict.mjs", ["--round", "1", "--findings", ".devcycle/findings/1-round-1.md", "--evidence-class", "red-green"]);
  const [event] = rows.filter((r) => r.kind === "event");
  assert.deepEqual([event?.event, event?.culprit, event?.attributedBy], ["review-reject", "novel:missing-edge-case", "coordinator"]);
});

test("step 6's red gate journals gate-fail with the fallback culprit of a gate the reviewer did not reject", () => {
  const { dir, run } = taskRun([REVIEW_ROUND,
    "- [2026-01-01T00:01:00Z] task=1 event=review-verdict outcome=accepted ref=.devcycle/findings/1-round-1.md key=1/review-verdict/1/0"]);
  writeInto(dir, "src/a.txt", "a1\n");
  const rows = run("task-commit.mjs", ["--plan", "docs/plan.md", "--test-cmd", "grep -q a0 src/a.txt", "--subject", "fix: one"]);
  const [event] = rows.filter((r) => r.kind === "event");
  assert.deepEqual([event?.event, event?.culprit, event?.attributedBy], ["gate-fail", "gate-caught-regression", "coordinator"]);
});

test("step 4's intake script journals the dispatch with its modelSource", () => {
  const { dir, run } = taskRun(["- [2026-01-01T00:00:00Z] task=1 event=dispatched outcome=implementer retry 0 ref=.devcycle/briefs/1-implementer.md key=1/dispatched/0/0"]);
  writeInto(dir, ".devcycle/evidence/1-before.txt", "# devcycle-cmd: npm test\nnot ok 1 - adds\n# exit 1\n");
  writeInto(dir, ".devcycle/evidence/1-after.txt", `# devcycle-cmd: npm test\n${["ℹ pass 3", "ℹ fail 0"].join("\n")}\n# exit 0\n`);
  writeInto(dir, ".devcycle/reports/1.md", "## Task report\n- Files changed: src/a.txt\n- Evidence: red-green | cmd: npm test\n" +
    "- Before: .devcycle/evidence/1-before.txt (exit 1)\n- After: .devcycle/evidence/1-after.txt (exit 0)\n- Deviations: none\n");
  const rows = run("task-intake.mjs", ["--report", ".devcycle/reports/1.md", "--status", "complete",
    "--agent-type", "devcycle:implementer", "--model", "claude-sonnet-5-6", "--model-source", "explicit"]);
  assert.deepEqual(rows.map((r) => [r.kind, r.modelSource]), [["dispatch", "explicit"]]);
});

test("every rejecting writer has a documented culprit, and the boundary sentences name their enums", () => {
  const waves = read("references/per-task-cycle.md");
  assert.match(read("references/delegation.md"), /^culprit: <slug> \| none$/m,
    "the reviewer envelope must carry the slug, or step 5 has no data path to it");
  assert.match(waves, /`task-intake\.mjs`/, "step 4 must run task-intake.mjs");
  assert.match(read("references/ledger.md"), /--model-source explicit\|inherited/, "task-intake's flags must pass the dispatch's modelSource");
  assert.match(read("references/evidence.md"), /Culprit: <slug>/, "the needs-changes verdict block must carry a Culprit line");
  assert.match(read("agents/task-reviewer.md"), /Culprit: <slug>/, "the reviewer's output contract must name the Culprit line");
  assert.match(sectionText(read("references/ledger.md"), "a-correction-at-a-gate") ?? "", /user-correction-at-gate[^|]*--culprit/, "user-correction-at-gate must carry a culprit");
  assert.match(read("references/handoff.md"), /`complete\|blocked\|skipped\|partial`/, "the stage boundary must name the outcome enum");
});

// The invariant, not today's file list: a surface that asks the user anything is a surface
// where an "Other" answer can happen, so it must point at the rule that owns the append —
// wherever that append is possible at all. It needs a run record, and a command that never
// writes a run-record line hands its playbook a run with no id to append to, so the citation
// there would be an instruction no one can follow. Both halves are derived from the surface
// rather than listed, so the exempt set moves by itself when a command starts minting a run
// record. A playbook reachable BOTH ways (`reviewing-code.md` is the audit stage as well as
// standalone `/devcycle:review`) is not exempt: on the in-cycle entry a run record exists, so
// it carries the citation conditioned on one — which is why the run-bearing commands' playbooks
// are subtracted from the exempt set below.
// references/ledger.md is the owner being cited, never a citer of itself.
const OWNER = "references/ledger.md";
const RUN_RECORD = "run-record.mjs";
const TOKEN = "user-correction-at-gate";
// The citation is the bare owner path: under the citation grammar (references/README.md) naming where
// a rule lives is not an instruction to read it. The bare path is a substring of the prefixed form,
// so a surface not yet demoted still matches.
const OWNER_REF = OWNER;

// Every runtime surface file, the same four directories `scripts/validate.mjs` counts, plus every
// shipped `skills/<id>/SKILL.md`.
const surfaceFiles = () => [
  ...["commands", "playbooks", "references", "agents"].flatMap((dir) =>
    readdirSync(join(root, dir))
      .filter((f) => f.endsWith(".md"))
      .map((f) => `${dir}/${f}`)
  ),
  ...(existsSync(join(root, "skills"))
    ? readdirSync(join(root, "skills"))
        .map((id) => `skills/${id}/SKILL.md`)
        .filter((p) => existsSync(join(root, p)))
    : []),
];

test("surfaceFiles reaches every shipped skills/<id>/SKILL.md", () => {
  const skills = existsSync(join(root, "skills")) ? readdirSync(join(root, "skills")).map((id) => `skills/${id}/SKILL.md`) : [];
  for (const p of skills) assert.ok(surfaceFiles().includes(p), `surfaceFiles() misses ${p}`);
  assert.ok(surfaceFiles().every((p) => existsSync(join(root, p))), "surfaceFiles() lists a path that does not exist");
});

// `--set` replaces the whole row, so it would drop the `(cut from <base> at <sha>)` annotation.
test("no surface file has a boundary call overwrite the branch row", () => {
  assert.deepEqual(surfaceFiles().filter((p) => /--set ['"]?branch=/.test(read(p))), []);
});

// `references/stages.json` is the single owner of the stage → playbook mapping; a command that
// follows it reaches every playbook it routes to, exactly as if it named the path inline.
const resumePlaybooks = () => [...stageEntries().values()].filter((entry) => entry.startsWith("playbooks/"));

// The playbooks a command hands its run to, partitioned by whether that command has a run
// record behind it — `cycle.md` mints one, `continue.md` resumes one, everything else has none.
const playbooksReachedFrom = (runBearing) => {
  const reached = new Set();
  for (const path of surfaceFiles().filter((p) => p.startsWith("commands/") || p.startsWith("skills/"))) {
    const text = read(path);
    if (text.includes(RUN_RECORD) !== runBearing) continue;
    for (const [, target] of text.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/(playbooks\/[A-Za-z0-9._-]+\.md)/g))
      reached.add(target);
    if (text.includes(STAGE_ENTRY_REF) || text.includes(RESUME_CHECK_REF)) for (const target of resumePlaybooks()) reached.add(target);
  }
  return reached;
};

// Exempt = entered with no run record on EVERY entry: reachable from a run-less command and
// from no run-bearing one. A dual-entry playbook is subtracted, because the in-cycle entry can
// append and a surface that can ever append must carry the rule.
const runlessSurfaces = () => {
  const runless = playbooksReachedFrom(false);
  for (const target of playbooksReachedFrom(true)) runless.delete(target);
  return runless;
};

// --- what counts as a gate ---------------------------------------------------------------
// A gate is a gate whatever words it uses. Keying this check on the literal `AskUserQuestion`
// let in-cycle surfaces that ask the user in their own words pass while citing nothing, so the
// detector below is a vocabulary rather than one token. It is a heuristic over prose, and its
// limits are the written-down kind rather than the implied kind:
//   - it matches phrasings, not intent, so a gate worded outside the families below reads as
//     no gate at all — which is exactly why the guards below exist;
//   - it deliberately excludes a stage that stops and reports for a decision taken outside the
//     run (`planning-waves.md`'s NO-GO verdict): that presents no options, so it has no "Other"
//     answer to append. The line between that and a gate is a judgement call, not a fact the
//     text carries;
//   - every phrase is `\s+`-joined, because this surface is hard-wrapped and one of the
//     phrasings below ("ask for\n   confirmation") straddles a line break.
// Families, not fingerprints. Each entry below used to match exactly one file, which meant the
// check recognised today's three token-free gates rather than gate-shaped prose — a rewording
// anywhere would have quietly dropped a surface out of the check instead of failing it. The
// families are still a heuristic over prose, and the two guards below still constrain them from
// both sides: every family must match some surface (dead vocabulary fails), and every surface in
// GATES_WITHOUT_THE_TOKEN must still be detected.
const GATE_PHRASES = [
  /AskUserQuestion/,
  // asking the user, in any of its inflections, for a decision or a confirmation
  /\bask(?:s|ing|ed)?\b[^.]{0,40}?\b(?:the\s+user|for\s+(?:an?\s+)?confirmation|which|whether|before)\b/i,
  // confirming with the user before acting
  /\bconfirm(?:s|ing|ed)?\b[^.]{0,30}?\b(?:with\s+the\s+user|before)\b/i,
  // the user's assent as a precondition
  /\bonly\s+the\s+user\s+may\b/i,
  /\bon\s+an\s+explicit\s+yes\b/i,
  /\bthe\s+user'?s?\s+explicit\s+(?:approval|call|decision|permission)\b/i,
  // presenting options for the user to pick from
  /\blet\s+the\s+user\s+(?:choose|decide|pick)\b/i,
];
// A denial contains the gate phrasing by construction ("never asks for confirmation"), so matching
// the phrase alone counted a surface that states it gates nothing as a gate, and then demanded a
// citation for a journal entry it never writes. Same defect, and same fix, as NEGATES_APPEND below:
// decide by the sentence's polarity rather than by whether the words occur. Sentence-scoped on
// purpose — a denial in one sentence must not silence a real gate in the next — and clause-scoped
// within the sentence: the window stops at `,`, `;` and `:` as well as `.`, because a negation
// belonging to an earlier clause ("No prior scaffold exists, so ask ...") does not govern the ask
// that follows it, and reading it as one silenced real gates.
const NEGATES_GATE = /\b(?:never|not|no|none|nothing|nor|doesn't|does\s+not|won't|will\s+not)\b[^.,;:]{0,60}?\b(?:ask|asks|asking|asked|question|confirmation|AskUserQuestion)\b/i;
const gatesUser = (text) =>
  text
    .split(/(?<=\.)\s+/)
    .some((sentence) => GATE_PHRASES.some((phrase) => phrase.test(sentence)) && !NEGATES_GATE.test(sentence));

// The surfaces that gate the user without ever writing `AskUserQuestion`. Named so that the
// vocabulary above cannot silently stop matching them.
const GATES_WITHOUT_THE_TOKEN = [
  "playbooks/verifying-on-device.md",
  "playbooks/reviewing-the-branch.md",
  "playbooks/finishing-the-cycle.md",
];

// --- what a citation claims ---------------------------------------------------------------
// `references/ledger.md`'s rule has three outcomes, not two: a gate appends exactly when a run
// record exists at that moment. So a surface that gates either states the append (affirmative),
// states that no append is possible where it sits (negative — `references/first-run-config.md`'s
// walkthrough runs before `/devcycle:cycle` mints the record), or is exempt. Asking only whether
// the token and the owner path appear could not tell the first two apart, which made a citation
// claiming a journal that cannot happen indistinguishable from a correct one.
// A conditional citation ("appends ... when this stage runs inside a cycle run") is affirmative:
// the append does happen on the entry where a run record exists.
// A block that names the token and the owner but neither claims nor denies the append is
// `unclear`, and satisfies neither position — a rule the reader cannot act on is the failure
// this check exists to catch, so it fails loudly instead of counting as cited.
// A denial contains the affirmative verb by construction ("never appends", "does not append"),
// so testing AFFIRMATIVE before NEGATIVE — or the reverse — both decide polarity by which array
// happens to run first over text that matches both, not by the sentence's actual polarity. The
// guard below is negation-aware instead: a block reads affirmative only if it contains the
// affirmative verb with no negation word governing it nearby, in the same sentence. That is a
// heuristic over prose, not a parser, and it has known blind spots — named here rather than left
// for the check to silently miss:
//   - it covers negation immediately before the verb ("never appends", "does not append", "no …
//     is appended") within one sentence — the scan window stops at the next `.`, so a negation in
//     an earlier or later sentence of the same block is not seen;
//   - a negation word elsewhere in the *same* sentence, unrelated to the append, can still
//     suppress a genuine affirmative — a false negative, which is the safer direction for a check
//     whose job is proving the append is real rather than assuming it.
const NEGATES_APPEND = /\b(?:never|not|no|none|nothing|nor|doesn't|does\s+not|won't|will\s+not)\b[^.]{0,60}?\bappend/i;
const AFFIRMATIVE = [/\bappends\s+`user-correction-at-gate`/];
const NEGATIVE = [
  /\bnone\s+of\s+them\s+journals\b/i,
  /\bjournals\s+(?:no|none)\b/i,
  /\bappends\s+nothing\b/i,
  /\bnever\s+appends\b/i,
  /\bdoes\s+not\s+append\b/i,
  /\bno\b[^.]{0,60}?\bis\s+appended\b/i,
];
const citationBlocks = (text) =>
  text.split(/\n\s*\n/).filter((block) => block.includes(TOKEN) && block.includes(OWNER_REF));

const citationVerdict = (text) => {
  const blocks = citationBlocks(text);
  if (blocks.length === 0) return "none";
  const isNegative = (block) => NEGATIVE.some((phrase) => phrase.test(block)) || NEGATES_APPEND.test(block);
  const isAffirmative = (block) => AFFIRMATIVE.some((phrase) => phrase.test(block)) && !isNegative(block);
  if (blocks.some(isAffirmative)) return "affirmative";
  if (blocks.some(isNegative)) return "negative";
  return "unclear";
};

// --- attributing a citation to the gate it covers -----------------------------------------
// citationVerdict over a whole file answered "does this file cite anywhere", which a file with
// several gates satisfies with one paragraph. Sections answer "does this gate cite". Ancestors
// count: references/first-run-config.md states its negative polarity once, in the `## First-run
// configuration` section whose three subsections do the gating, and demanding three restatements
// of one rule is the duplication this repo's own conventions forbid.
// Fenced blocks are skipped, because a heading-shaped line inside one is not a heading: this
// surface ships file templates (`references/resume.md`'s ```markdown state file opens with
// `# devcycle state`), and reading those as real headings opened a phantom section that swallowed
// the enclosing section's citation and re-parented every later section onto it — the same
// cross-section absolution this whole check exists to remove, one level down.
const sectionTree = (text) => {
  const root = { heading: "(preamble)", level: 0, own: [], parent: null };
  let current = root;
  const all = [root];
  let fenced = false;
  for (const line of text.split("\n")) {
    if (/^\s*```/.test(line)) fenced = !fenced;
    const m = fenced ? null : /^(#{1,6})\s+\S/.exec(line);
    if (!m) { current.own.push(line); continue; }
    const level = m[1].length;
    let parent = current;
    while (parent.level >= level) parent = parent.parent;
    current = { heading: line.trim(), level, own: [], parent };
    all.push(current);
  }
  return all;
};
const ownText = (node) => node.own.join("\n");
// A section's verdict is its own, or the nearest ancestor's that takes a position at all.
const sectionVerdict = (node) => {
  for (let n = node; n; n = n.parent) {
    const verdict = citationVerdict(ownText(n));
    if (verdict !== "none") return verdict;
  }
  return "none";
};
const gatingSections = (text) =>
  sectionTree(text)
    .filter((node) => gatesUser(ownText(node)))
    .map((node) => ({ heading: node.heading, verdict: sectionVerdict(node) }));

// Sections whose gate vocabulary matches a *description* of a gate that runs elsewhere, not a gate
// the section itself runs. Measured, not assumed, against the surfaces as they stand. Guarded below
// — an entry naming a section that no longer exists, or no longer matches the vocabulary, fails
// rather than sitting stale.
const DESCRIBES_NOT_GATES = [
  // Its one question picks which cycle to stop: no decision of the run, and nothing to record.
  "commands/stop.md § # /devcycle:stop",
  // Says the affected-areas list is one "confirmed ... with the user"; the confirming itself is the
  // interview in `## The discipline`, which cites the write site. This section writes the summary
  // the interview produced and asks nothing of its own.
  "playbooks/scoping-the-request.md § ## Output and handoff",
  // Describes the order a committing site follows ("names the side effect, asks the user, then
  // commits"); the gate itself runs at that write site — `playbooks/learning-from-sessions.md`
  // step 3, its named reference implementation, carries the real AskUserQuestion. This table owns
  // what each policy commits, not a gate of its own.
  "references/config.md § ## Doc tracking — what each policy commits",
  // A descriptive review criterion — the judgment method a maintenance/review lens runs over
  // evidence — not a cycle-run gate with a write site. Its outcome vocabulary trips the gate
  // matcher, but nothing in a run writes against it; the section states as much ("No dedicated
  // agent — this is judgment over evidence a generic read-only reviewer already gathers").
  "references/abstraction-and-strengths.md § ## Abstraction — does an existing abstraction still earn its complexity",
  // States the platform's limits on one AskUserQuestion call; the table asks nothing of its own.
  "references/platform-sources.md § ## Facts",
];

// Sections that gate the user but run ONLY on an entry that carries no run record, so their
// gate can never append — the runless twin of PRE_MINT_SURFACES, one level down at the section
// rather than the file. `writing-the-findings-document.md` is read both in-cycle (run-bearing) and
// standalone, so the FILE is not exempt; but its `## Filing …` section runs exclusively on the
// standalone `/devcycle:review` entry, which mints no run record. Such a section must still cite
// the write site — honestly, in the negative — so it is held to verdict "negative" below rather
// than the affirmative every run-bearing gate owes. Listed, not derived: "runs only on the
// standalone entry" is a fact about which entry reaches this section, carried nowhere in the file
// structure. Guarded below: an entry that stops gating, or flips to affirmative, fails.
const RUNLESS_SECTIONS = [
  "playbooks/writing-the-findings-document.md § ## Filing the findings to the PR — standalone `/devcycle:review`, `branch` scope, open PR only",
  // The assessment runs only on standalone `/devcycle:review`, which mints no run record.
  "commands/review.md § # /devcycle:review",
  "references/assessment.md § ## The interview",
  "references/assessment.md § ## The verdict tree",
];

// A gate that runs before any run record exists must say so, rather than claim an append that
// cannot happen there. Listed, not derived: "before the mint" is a fact about when the text runs,
// and nothing in the file structure carries it — `references/first-run-config.md`'s walkthrough is reached
// from `commands/cycle.md` exactly like the stages that do append. The list going stale is
// guarded in the test: an entry that stops gating, or that stops running before the mint, fails.
const PRE_MINT_SURFACES = ["references/first-run-config.md"];
// The command each pre-mint entry is reached from, and the mint call its hand-off must precede —
// listed here rather than derived for the same reason PRE_MINT_SURFACES is: "which command mints
// after handing off to this entry" is not carried anywhere in the file structure, either. Both
// lists have one entry today; a second pre-mint surface would need a citer of its own.
const PRE_MINT_CITER = "commands/cycle.md";
const MINT_CALL = `${RUN_RECORD} new`;

test("the gate vocabulary still sees the surfaces that gate the user without naming AskUserQuestion", () => {
  const files = surfaceFiles();
  for (const path of GATES_WITHOUT_THE_TOKEN) {
    assert.ok(
      gatesUser(read(path)),
      `${path} gates the user in words GATE_PHRASES no longer matches — add the new wording to the vocabulary ` +
        `rather than letting this check go quiet on that surface`
    );
  }
  // The point of this list is proving the vocabulary reaches past the literal token, which needs
  // only one of the three to lack it — not all three. Requiring every entry to lack the token
  // means a benign edit that adds it to just one of them (still caught by GATE_PHRASES on words
  // other than the token) turns CI red with no defect to fix. Requiring none of the three to lack
  // it would be the opposite failure: the proof would go quiet with all three silently converted.
  const stillWordOnly = GATES_WITHOUT_THE_TOKEN.filter((path) => !read(path).includes("AskUserQuestion"));
  assert.ok(
    stillWordOnly.length > 0,
    `every surface in GATES_WITHOUT_THE_TOKEN now names AskUserQuestion literally (${GATES_WITHOUT_THE_TOKEN.join(", ")}); ` +
      `either add the wording one of them switched to into GATE_PHRASES, or drop that surface from this list — ` +
      `the list needs at least one entry the vocabulary catches without the literal token`
  );
  // Dead vocabulary is worse than none: a phrase matching nothing reads as coverage it has not got.
  for (const phrase of GATE_PHRASES)
    assert.ok(
      files.some((p) => phrase.test(read(p))),
      `no surface matches ${phrase} — the phrase is dead vocabulary and overstates what this check covers`
    );
});

test("an affirmative citation and a negative declaration are told apart", () => {
  const preMint = read(PRE_MINT_SURFACES[0]);
  assert.equal(
    citationVerdict(preMint),
    "negative",
    `${PRE_MINT_SURFACES[0]} gates before any run record exists, so its citation must read as a declaration that ` +
      `nothing is journalled there — not merely as present`
  );

  // Flip that declaration into the claim its own position rules out. The verdict must flip with
  // it: this is the polarity that CI could previously not see, in either direction.
  const flipped = preMint.replace(/none of them journals one/, "each of them appends `user-correction-at-gate`");
  assert.notEqual(flipped, preMint, `${PRE_MINT_SURFACES[0]}'s negative wording changed — this flip tests nothing`);
  assert.equal(citationVerdict(flipped), "affirmative", "a claim that the gate journals still reads as a negative");

  // A surface that must cite affirmatively is not satisfied by the negative wording, however
  // faithfully that wording names the token and the owner.
  const negativeBlock = citationBlocks(preMint)[0];
  assert.ok(negativeBlock, `${PRE_MINT_SURFACES[0]} carries no citation block to reuse`);
  assert.equal(
    citationVerdict(`Interview via AskUserQuestion.\n\n${negativeBlock}`),
    "negative",
    "a gate that must cite affirmatively is satisfied by a declaration that nothing is journalled"
  );

  // The remaining verdicts: a real affirmative citer, a text that cites nothing, and a mention
  // that takes no position at all.
  assert.equal(citationVerdict(read("commands/cycle.md")), "affirmative");
  assert.equal(citationVerdict("This stage asks the user nothing about journalling."), "none");
  assert.equal(citationVerdict(`A gate here relates to \`${TOKEN}\`, per \`${OWNER_REF}\`.`), "unclear");
});

test("a denial reads negative through wordings other than the one flip above exercises", () => {
  // Same defect the flip above closed, reachable through different wording: the affirmative
  // pattern (`appends \`user-correction-at-gate\``) matches as a substring of each of these
  // denials, so a check that decides polarity by array order — whichever list it tests first —
  // grades a surface declaring it journals nothing as satisfying the requirement to journal.
  assert.equal(
    citationVerdict(`This surface never appends \`${TOKEN}\`, per \`${OWNER_REF}\`.`),
    "negative",
    `a denial worded "never appends" must read negative, not affirmative`
  );
  assert.equal(
    citationVerdict(`This surface does not append \`${TOKEN}\` here, per \`${OWNER_REF}\`.`),
    "negative",
    `a denial worded "does not append" must read negative, not affirmative`
  );
  assert.equal(
    citationVerdict(`At this point, no \`${TOKEN}\` is appended, per \`${OWNER_REF}\`.`),
    "negative",
    `a denial worded "no ... is appended" must read negative, not affirmative`
  );
});

test("every in-cycle surface that gates the user cites the write site with the polarity its position requires", () => {
  const files = surfaceFiles();
  assert.ok(files.length > 0, "no surface file was scanned — every assertion below would run over nothing");
  assert.ok(
    files.some((p) => read(p).includes(`${RUN_RECORD} new`)),
    `no surface mints a run record (\`${RUN_RECORD} new\`) — the whole surface would read as exempt`
  );
  const exempt = runlessSurfaces();
  assert.ok(exempt.size > 0, "no command outside the cycle hands its run to a playbook — the exemption derived nothing");
  const gating = files.filter((p) => p !== OWNER && gatesUser(read(p)));
  assert.ok(gating.length > 0, "no surface gates the user — every assertion below would run over nothing");
  assert.ok(
    gating.length > files.filter((p) => p !== OWNER && read(p).includes("AskUserQuestion")).length,
    "the vocabulary sees no more than the literal AskUserQuestion token — the widening is not live"
  );

  // The subtraction itself, guarded: a playbook both a run-less and a run-bearing command reach
  // can append on the in-cycle entry, so it is never exempt. Drop the subtraction and this fails.
  const dualEntry = [...playbooksReachedFrom(false)].filter((p) => playbooksReachedFrom(true).has(p));
  assert.ok(dualEntry.length > 0, "no playbook is reachable both standalone and in-cycle — the check below would prove nothing");
  assert.deepEqual(
    dualEntry.filter((p) => exempt.has(p)),
    [],
    `these playbooks are reachable inside a cycle run, where a run record exists, yet the exempt set still excuses ` +
      `them from citing the write site: ${dualEntry.filter((p) => exempt.has(p)).join(", ")}`
  );

  // Whether each gating *section* cites is asserted by "every gating section of every in-cycle
  // surface cites the write site" below; this test keeps the properties that are about files and
  // ordering rather than about individual gates.

  // A pre-mint surface is a gate like any other, so the list is trustworthy only while it still
  // gates and its citation still reads negative. (`!exempt.has(path)` used to stand here too, but
  // it could never fail: `exempt` is built from `playbooksReachedFrom`, which only ever collects
  // `playbooks/…` targets, so a `references/…` entry can never appear in it regardless of whether
  // the entry is actually exempt. Dropped rather than kept as an assertion whose only job was
  // looking thorough — the ordering check below tests the real property this one gestured at.)
  for (const path of PRE_MINT_SURFACES) {
    assert.ok(gatesUser(read(path)), `${path} is listed as a pre-mint gate but no longer gates the user`);
    assert.equal(
      citationVerdict(read(path)),
      "negative",
      `${path} gates before the run record is minted, so it must state that nothing is journalled there; ` +
        `its citation reads "${citationVerdict(read(path))}"`
    );
  }

  // The property that actually defines "pre-mint" — that this entry's gate runs before the run
  // record is minted — is a fact about `${PRE_MINT_CITER}`'s own text order: it hands off to each
  // entry, then mints. Nothing above tests that ordering, so a mint moved earlier in that command
  // would leave a now-wrong entry silently in place. Derived from the citer's text rather than
  // listed a second time, so the two lists cannot drift from each other.
  const citer = read(PRE_MINT_CITER);
  assert.ok(
    citer.includes(MINT_CALL),
    `${PRE_MINT_CITER} no longer mints a run record (\`${MINT_CALL}\`) — the pre-mint ordering check has nothing to compare against`
  );
  for (const path of PRE_MINT_SURFACES) {
    const handoff = `\${CLAUDE_PLUGIN_ROOT}/${path}`;
    assert.ok(
      citer.includes(handoff),
      `${PRE_MINT_CITER} no longer hands off to ${path} — the pre-mint listing has nothing to anchor its ordering to`
    );
    assert.ok(
      citer.indexOf(handoff) < citer.indexOf(MINT_CALL),
      `${PRE_MINT_CITER} now mints the run record before handing off to ${path} — that entry no longer runs before ` +
        `any run record exists, so it must either cite affirmatively or be dropped from PRE_MINT_SURFACES`
    );
  }

  const unfollowable = [...exempt].filter((path) => read(path).includes(TOKEN));
  assert.deepEqual(
    unfollowable,
    [],
    `these surfaces are reached from a command that mints no run record, so there is nothing to append to, ` +
      `yet they instruct the append anyway: ${unfollowable.join(", ")}`
  );
});

test("resume/stage-table — one JSON file maps every stage to its entry, and nothing restates it", () => {
  const cycle = read("commands/cycle.md");
  const enumMatch = cycle.match(/stage:\s*<([a-z|-]+)>/);
  assert.ok(enumMatch, "commands/cycle.md no longer declares the stage enum this table is checked against");
  const stages = enumMatch[1].split("|");
  assert.ok(stages.length > 5, `the stage enum parsed to ${stages.length} entries — the split changed shape`);
  const keys = Object.keys(JSON.parse(read("references/stages.json"))).sort();
  assert.deepEqual(keys, stages.filter((s) => s !== "done").sort(), "references/stages.json's keys must be the stage enum minus done");

  // The duplication the JSON exists to remove: no command, and not resume.md, may carry a second copy.
  for (const path of ["commands/continue.md", "commands/cycle.md", "references/resume.md"]) {
    const text = read(path);
    const rows = stages.filter((s) => new RegExp(`^\\|\\s*\`?${s}\`?\\s*\\|`, "m").test(text));
    assert.deepEqual(rows, [], `${path} restates the stage table (rows: ${rows.join(", ")}) — references/stages.json owns it`);
  }
});

test("the gate vocabulary reads a denial as no gate, the way the citation check reads a denial as negative", () => {
  // The defect: GATE_PHRASES matched "asks for confirmation" wherever it appeared, so a surface
  // stating it never asks was counted as gating and required to cite a journal entry it never writes.
  assert.equal(gatesUser("This stage never asks the user for confirmation."), false);
  assert.equal(gatesUser("This stage does not ask for confirmation before proceeding."), false);
  assert.equal(gatesUser("No confirmation is asked for here."), false);

  // The positive control: a real gate still reads as one, in the same words the surfaces use.
  assert.equal(gatesUser("Ask the user for confirmation before switching branches."), true);
  assert.equal(gatesUser("Interview via AskUserQuestion."), true);
  assert.equal(gatesUser("Only the user may grant another round."), true);

  // Negation is sentence-scoped, so a denial in one sentence cannot silence a gate in the next.
  assert.equal(
    gatesUser("This stage never asks for confirmation. A later step does ask the user for confirmation."),
    true
  );
});

test("the gate vocabulary recognises gate-shaped prose, not only the three phrasings in use today", () => {
  // The carry-over: every phrase matched exactly one file, so the check recognised today's gates
  // rather than gates. These are phrasings no surface uses yet; each must still read as a gate.
  for (const phrasing of [
    "Ask the user which one before resuming.",
    "Confirm with the user before any edit.",
    "This requires the user's explicit approval.",
    "Present the options and let the user choose.",
    "Stop and ask before overwriting it.",
  ])
    assert.equal(gatesUser(phrasing), true, `gate-shaped prose read as no gate: ${phrasing}`);

  // And the other side: prose that merely mentions users or decisions is not a gate.
  for (const phrasing of [
    "The user's recollection is not evidence.",
    "This stage writes the report and moves on.",
    "The coordinator decides which lens applies.",
  ])
    assert.equal(gatesUser(phrasing), false, `non-gating prose read as a gate: ${phrasing}`);
});

test("a negation governing a different clause does not silence a gate in the same sentence", () => {
  // The carry-over: the negation window ran to the end of the sentence, so a "No" belonging to an
  // unrelated clause silenced a real gate standing after it. The window stops at a clause boundary
  // instead, which is what "the negation governs the ask" means in prose this check can read.
  assert.equal(gatesUser("No prior scaffold exists, so ask ONE AskUserQuestion before continuing."), true);
  assert.equal(gatesUser("Drift findings are not candidates: they keep their own AskUserQuestion batching."), true);

  // The denials the guard exists for are unaffected — there the negation does govern the ask.
  assert.equal(gatesUser("This stage never asks the user for confirmation."), false);
  assert.equal(gatesUser("No confirmation is asked for here."), false);
});

test("citation attribution is per section, and a section inherits its ancestors' citation", () => {
  const cite = `appends \`${TOKEN}\`, whose rule \`${OWNER_REF}\` owns`;

  // One citation in one section does not cover a gate in a sibling section.
  const twoSections = `# Thing\n\n## First\n\nInterview via AskUserQuestion. It ${cite}.\n\n## Second\n\nAsk the user for confirmation before acting.\n`;
  const uncited = gatingSections(twoSections).filter((s) => s.verdict !== "affirmative");
  assert.deepEqual(
    uncited.map((s) => s.heading),
    ["## Second"],
    "a gate in an uncited sibling section was treated as covered by the other section's citation"
  );

  // A subsection inherits the citation of the section it sits under — which is what makes the
  // rule correct rather than merely strict: references/first-run-config.md states its polarity once, in the
  // parent of the three subsections that gate.
  const nested = `# Thing\n\n## Parent\n\nThe stage ${cite}.\n\n### Child\n\nAsk the user for confirmation.\n`;
  assert.deepEqual(
    gatingSections(nested).filter((s) => s.verdict !== "affirmative"),
    [],
    "a gating subsection was not covered by its parent section's citation"
  );
});

test("inheritance runs one way: a subsection's citation does not cover a gate in its parent", () => {
  // The fourth attribution direction, and the one that would fail silently: `sectionVerdict` walks
  // upward only, so a citation buried in a subsection must not absolve the gate standing in the
  // parent's own text. Correct today; unpinned until now, so a walk made bidirectional to "be
  // lenient" would have passed CI.
  const cite = `appends \`${TOKEN}\`, whose rule \`${OWNER_REF}\` owns`;
  const text = `# Thing\n\n## Parent\n\nAsk the user for confirmation before acting.\n\n### Child\n\nThe stage ${cite}.\n`;
  assert.deepEqual(
    gatingSections(text).map((s) => `${s.heading} (${s.verdict})`),
    ["## Parent (none)"],
    "a gate was treated as covered by a citation sitting in one of its own subsections"
  );
});

test("a heading-shaped line inside a fenced block does not open a section", () => {
  // The defect this pins: `references/resume.md`'s state-file template contains the literal line
  // `# devcycle state` inside a ```markdown fence. Parsed as a heading, it opened a phantom H1 that
  // swallowed `## The state file`'s own citation and re-parented every later section onto itself —
  // so a gate two sections away inherited a citation that was never about it. That is the
  // cross-section absolution this whole check exists to remove, one level down.
  const cite = `appends \`${TOKEN}\`, whose rule \`${OWNER_REF}\` owns`;
  const fenced = [
    "# Doc",
    "",
    "## Template",
    "",
    "```markdown",
    "# devcycle state",
    "- stage: <a stage>",
    "```",
    "",
    `The stage ${cite}.`,
    "",
    "## Later",
    "",
    "Ask the user for confirmation before acting.",
    "",
  ].join("\n");

  assert.deepEqual(
    sectionTree(fenced).map((s) => s.heading),
    ["(preamble)", "# Doc", "## Template", "## Later"],
    "a heading-shaped line inside a fence was parsed as a real heading"
  );
  assert.deepEqual(
    gatingSections(fenced).map((s) => `${s.heading} (${s.verdict})`),
    ["## Later (none)"],
    "a gating section inherited a citation from a section it does not sit under"
  );
});

test("every gating section of every in-cycle surface cites the write site, or is a named descriptive mention", () => {
  const exempt = runlessSurfaces();
  const offenders = [];
  for (const path of surfaceFiles()) {
    if (path === OWNER || exempt.has(path) || PRE_MINT_SURFACES.includes(path)) continue;
    for (const section of gatingSections(read(path))) {
      const entry = `${path} § ${section.heading}`;
      if (DESCRIBES_NOT_GATES.includes(entry)) continue;
      // A runless section runs only where no run record exists, so it owes an honest negative
      // citation, never the affirmative every run-bearing gate owes. This EXTENDS the invariant —
      // the section must still cite the write site — rather than exempting the section outright.
      const required = RUNLESS_SECTIONS.includes(entry) ? "negative" : "affirmative";
      if (section.verdict !== required) offenders.push(`${entry} (${section.verdict}, want ${required})`);
    }
  }
  assert.deepEqual(offenders, [], `these sections gate inside a cycle run but cite no write site: ${offenders.join(", ")}`);
});

test("the descriptive-mention allowlist cannot go stale", () => {
  for (const entry of DESCRIBES_NOT_GATES) {
    const [path, heading] = entry.split(" § ");
    const sections = gatingSections(read(path));
    assert.ok(
      sections.some((s) => s.heading === heading),
      `${entry} is allowlisted as a descriptive mention, but that section no longer exists or no longer ` +
        `matches the gate vocabulary — drop the entry rather than leaving it to excuse nothing`
    );
  }
});

test("the runless-section list cannot go stale or silently flip to affirmative", () => {
  for (const entry of RUNLESS_SECTIONS) {
    const [path, heading] = entry.split(" § ");
    const sections = gatingSections(read(path));
    const section = sections.find((s) => s.heading === heading);
    assert.ok(
      section,
      `${entry} is listed as a runless gate, but that section no longer exists or no longer matches the ` +
        `gate vocabulary — drop the entry rather than leaving it to hold a citation to nothing`
    );
    // The reason it is listed at all: its gate can never append, so it must declare that in the
    // negative. An entry that flips to affirmative would claim a journal that cannot happen here.
    assert.equal(
      section.verdict,
      "negative",
      `${entry} runs only on an entry that mints no run record, so it must cite the write site in the ` +
        `negative; its citation reads "${section.verdict}"`
    );
  }
});

// The allowance question is a gate (finish runs it inside a run-bearing cycle), but its wording
// ("ask ONE `AskUserQuestion`" ... "never asked again") reads as a denial to NEGATES_GATE, so the
// every-gating-section test above never sees it and stays green with no citation at all. Asserted
// here at the section finish reads, which is the gate's one owner text.
test("the allowance question cites the write site, and finish reaches it by that section", () => {
  const section = sectionText(read("references/review-comments.md"), "the-destination-name-allowance");
  assert.ok(section, "references/review-comments.md has no destination-name allowance section");
  assert.equal(
    citationVerdict(section),
    "affirmative",
    `the allowance question's Other answer must append ${TOKEN} per ${OWNER_REF}; its citation reads "${citationVerdict(section)}"`
  );
  assert.match(read("playbooks/finishing-the-cycle.md"), /read-section\.mjs" references\/review-comments\.md the-destination-name-allowance/);
});

test("every stage playbook reads its own lessons section, and no other file claims to", () => {
  const STAGE_PLAYBOOKS = {
    "scoping-the-request.md": "scoping",
    "reviewing-code.md": "audit",
    "planning-waves.md": "planning",
    "executing-waves.md": "execution",
    "reviewing-the-branch.md": "branch-review",
    "verifying-on-device.md": "on-device",
    "taking-the-fast-path.md": "fast-path",
    "finishing-the-cycle.md": "finish",
  };
  for (const [file, stage] of Object.entries(STAGE_PLAYBOOKS)) {
    const text = readFileSync(join(root, "playbooks", file), "utf8");
    const line = text.split("\n").find((l) => l.includes("--lessons"));
    assert.ok(line, `playbooks/${file} must read its lessons section`);
    assert.match(line, new RegExp(`--lessons ${stage}\\b`),
      `playbooks/${file} must pass the stage "${stage}", not another stage's name`);
  }
  for (const file of ["profiling-sessions.md", "learning-from-sessions.md", "onboarding-a-repo.md"]) {
    const text = readFileSync(join(root, "playbooks", file), "utf8");
    assert.doesNotMatch(text, /--lessons [a-z-]+\b(?![^\n]*owns)/,
      `playbooks/${file} is not a stage playbook and takes no lessons line`);
  }
});

test("every PLAYBOOK_STAGE key doctor re-attributes by names a playbook that exists", () => {
  for (const name of Object.keys(PLAYBOOK_STAGE))
    assert.ok(existsSync(join(root, "playbooks", `${name}.md`)), `playbooks/${name}.md is missing`);
});

test("the lessons line is short enough that duplication-check exempts it", () => {
  for (const file of readdirSync(join(root, "playbooks"))) {
    const text = readFileSync(join(root, "playbooks", file), "utf8");
    for (const para of text.split(/\n\s*\n+/)) {
      if (!para.includes("--lessons ")) continue;
      assert.ok(para.trim().split(/\s+/).length < 20,
        `playbooks/${file}: the lessons paragraph must stay under duplication-check's 20-word floor`);
    }
  }
});

// --- C3: reachability assertions ---
// The audit's headline class: machinery that ships, is tested, and is called by nothing. Being
// *named* on the surface is not being reachable — references/config.md named model-pool.mjs in
// its ${CLAUDE_PLUGIN_ROOT} form throughout the whole period it had no caller — so leg 2 checks
// importers rather than text. Legs 3 and 4 work together: 4 makes the shebang mean "this file
// has a CLI", which is what lets 3 know which files must be invoked. This repo's CLI scripts run
// top-level side effects rather than a uniform main(), so nothing else distinguishes them.

const srcFiles = () => readdirSync(join(root, "src"), { recursive: true }).filter((f) => f.endsWith(".mjs")).map((f) => `src/${f.replaceAll("\\", "/")}`);
const coreFiles = () => srcFiles().filter((f) => f.startsWith("src/core/"));
// A domain folder under src/ holds commands beside its modules, as scripts/ does; src/core/ holds modules only.
const scriptFiles = () => [
  ...readdirSync(join(root, "scripts")).filter((f) => f.endsWith(".mjs")).map((f) => `scripts/${f}`),
  ...srcFiles().filter((f) => !f.startsWith("src/core/")),
];
const hasShebang = (f) => read(f).startsWith("#!");
// A moved script's old path. Only plans and briefs written before the move run it, so no surface text names
// it, and what it forwards to needs a caller of its own.
const isStub = (f) => read(f).includes("\n// Forwarding stub, kept until #608 ");

// The invocation surface is wider than validate.mjs's four directories, and must be:
// CONTRIBUTING.md:84-86 records that surface text uses the ${CLAUDE_PLUGIN_ROOT} form because it
// runs from the installed plugin, while CI and contributor docs run from a checkout and correctly
// use the repo-relative form. This leg checks reachability only; C2's validate.mjs check 4b owns
// the form, in the one place a form can be wrong.
const invocationSurface = () => [
  ...surfaceFiles(),
  ...readdirSync(join(root, ".github/workflows")).map((f) => `.github/workflows/${f}`),
  "CONTRIBUTING.md",
];

test("C3 leg 1: every dream.mjs subcommand is named by at least one surface file", () => {
  assert.ok(HANDLER_NAMES.length >= 16, `expected the full subcommand list, got ${HANDLER_NAMES.length}`);
  const surface = surfaceFiles().map(read).join("\n");
  // A bare substring test lets a longer flag's mention shield a shorter one: any surface mention
  // of `--plan-landing` would satisfy `surface.includes("--plan")` even with every genuine
  // `--plan` invocation deleted, and `--lessons` shields `--lesson` the same way. A flag is
  // `--[a-z-]+`, so requiring the character after the match not to continue that alphabet closes
  // both collisions without needing to know every flag pair in advance.
  const named = (flag) => new RegExp(`${flag}(?![a-zA-Z0-9-])`).test(surface);
  const unnamed = HANDLER_NAMES.filter((flag) => !named(flag));
  assert.deepEqual(unnamed, [], "a subcommand no surface file names can never be invoked");
});

test("C3 leg 2: every module-only script has a non-test importer", () => {
  const modules = [...scriptFiles().filter((f) => !hasShebang(f)), ...coreFiles()];
  const consumers = [
    ...scriptFiles().filter((f) => !isStub(f)),
    ...coreFiles(),
    ...readdirSync(join(root, "workflows")).filter((f) => f.endsWith(".js")).map((f) => `workflows/${f}`),
    ...readdirSync(join(root, "hooks")).filter((f) => f.endsWith(".mjs")).map((f) => `hooks/${f}`),
  ];
  const orphans = modules.filter((mod) =>
    !consumers.some((c) => c !== mod && read(c).includes(`/${mod.split("/").at(-1)}"`)),
  );
  assert.deepEqual(orphans, [], "a module nothing imports and nothing runs is dead code");
});

// #148: `gh api` turns into a POST whenever a field flag carries body=, so a read-only script can
// start writing by a one-flag edit. tests/unit/pr-review-intake.test.mjs pins this for one script;
// this scans every gh-spawning script under scripts/, src/ and hooks/ so a new caller inherits the guard.
// scripts/pr-review-post.mjs is the one sanctioned writer; its own suite owns its posting contract.
const GH_SPAWN = /\b(?:execFileSync|execFile|spawnSync|spawn|exec|spawnSpec)\(\s*"gh"/;
const GH_BODY_WRITE = /-(?:f|F|-field|-raw-field)\s+["']?body=/;
test("every gh-spawning script except the sanctioned poster is free of field-flagged body= writes", () => {
  const candidates = [
    ...scriptFiles(),
    ...coreFiles(),
    ...readdirSync(join(root, "hooks")).filter((f) => f.endsWith(".mjs")).map((f) => `hooks/${f}`),
  ];
  const spawners = candidates.filter((f) => GH_SPAWN.test(read(f)));
  for (const known of ["scripts/doctor.mjs", "scripts/issue-intake.mjs", "scripts/pr-review-intake.mjs", "scripts/pr-review-post.mjs"])
    assert.ok(spawners.includes(known), `${known} spawns gh; the scan must see it or this test is vacuous`);
  for (const f of spawners.filter((f) => f !== "scripts/pr-review-post.mjs"))
    assert.doesNotMatch(read(f), GH_BODY_WRITE, `${f} carries a field-flagged body= — that turns a gh api read into a POST (#148)`);
});

// A real invocation's own syntax is the bound, not an arbitrary character budget: `node`,
// then only whitespace (which \s matches across a line break too, so a prose wrap such as
// commands/continue.md:29-31 and :32-33, commands/cycle.md:24-25 still matches — CommonMark
// itself treats that line break as a plain space when the citation renders) and an optional
// quote and `${CLAUDE_PLUGIN_ROOT}/`, then `scripts/<file>` directly — never "node, then
// anything, eventually scripts/<file>" the way leg 3 first read it. That looser shape had two
// failure modes a tighter one avoids for free, with no magic-number budget to justify: (1) a
// false negative on the exact wrap above, since a plain `[^\n]*` never re-crosses the newline;
// (2) two false positives a "no intervening backtick" bound (the alternative considered here)
// would not have caught, because neither sits inside a single-backtick span at all —
// CONTRIBUTING.md's fenced `node scripts/*.mjs` table lists one command per line with no
// enclosing backticks, so a backtick-bounded search could still pair one line's `node` with a
// later line's unrelated script path; and playbooks/profiling-sessions.md's
// `node -e "import('...doctor.mjs')…"` names the module inside the *same* single-backtick
// span as its `node`, so a backtick bound alone would credit
// doctor.mjs with an invocation it doesn't have. Requiring direct adjacency after `node`
// rules out both: a table line's `node` is never directly followed by a different line's path,
// and `node -e "import(…)` is never directly followed by `scripts/`, so it is never counted as
// invoking the module it merely imports — counting an import as a CLI call would be exactly the
// named-vs-reachable confusion this cycle exists to end. (doctor.mjs still passes this leg
// on its own genuine invocations in playbooks/profiling-sessions.md.)
// A CLI is also reached when a reached script statically imports it: plan-check.mjs runs every
// plan-gate leg in-process, so the surface needs one command, not one per leg. Only a static
// `import … from "./<file>.mjs"` in a script already reached counts — never a `node -e "import(…)"`
// on the surface (above), and never an importer that is itself unreached.
const STATIC_IMPORT = /^import\s[^;]*?\bfrom\s+["'](\.{1,2}\/[\w./-]+\.mjs)["']/gm;

function uninvokedClis(clis, surfaceText, readScript) {
  const reached = new Set(
    clis.filter((f) =>
      new RegExp(
        String.raw`node\s+["']?(?:\$\{CLAUDE_PLUGIN_ROOT\}/)?${f.replace(".", "\\.")}`,
      ).test(surfaceText),
    ),
  );
  for (const pending = [...reached]; pending.length > 0; ) {
    const importer = pending.pop();
    for (const [, specifier] of readScript(importer).matchAll(STATIC_IMPORT)) {
      const imported = posix.join(posix.dirname(importer), specifier);
      if (clis.includes(imported) && !reached.has(imported)) {
        reached.add(imported);
        pending.push(imported);
      }
    }
  }
  return clis.filter((f) => !reached.has(f));
}

test("C3 leg 3: every CLI script is invoked from the surface", () => {
  const text = invocationSurface().map(read).join("\n");
  const uninvoked = uninvokedClis(scriptFiles().filter((f) => hasShebang(f) && !isStub(f)), text, read);
  assert.deepEqual(uninvoked, [], "a CLI nothing invokes is unreachable, however well documented");
});

const syntheticClis = {
  "scripts/gate.mjs": 'import { legA } from "./leg-a.mjs";\nimport {\n  legB,\n} from "./leg-b.mjs";\n',
  "scripts/leg-a.mjs": 'import { helper } from "./leg-b.mjs";\n',
  "scripts/leg-b.mjs": 'import { legC } from "../src/plan/leg-c.mjs";\n',
  "src/plan/leg-c.mjs": "",
  "src/plan/unreached.mjs": "",
  "scripts/orphan-importer.mjs": 'import { x } from "./orphan-leg.mjs";\n',
  "scripts/orphan-leg.mjs": "",
};
const syntheticSurface = 'Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/gate.mjs" <plan>`.\n';

test("C3 leg 3: a CLI a surface-invoked script statically imports counts as reached", () => {
  const uninvoked = uninvokedClis(Object.keys(syntheticClis), syntheticSurface, (f) => syntheticClis[f]);
  assert.ok(!uninvoked.includes("scripts/leg-a.mjs") && !uninvoked.includes("scripts/leg-b.mjs"), `got ${uninvoked}`);
  assert.ok(!uninvoked.includes("src/plan/leg-c.mjs"), "an import that leaves scripts/ for a domain folder counts too");
});

test("C3 leg 3: a CLI that nothing invokes and no surface-invoked script imports still fails", () => {
  // orphan-leg.mjs is imported, but only by orphan-importer.mjs, which nothing reaches either.
  const uninvoked = uninvokedClis(Object.keys(syntheticClis), syntheticSurface, (f) => syntheticClis[f]);
  assert.deepEqual(uninvoked, ["src/plan/unreached.mjs", "scripts/orphan-importer.mjs", "scripts/orphan-leg.mjs"]);
});

test("C3 leg 4: a shebang means the file has a CLI, and only a CLI file carries one", () => {
  const wrong = scriptFiles()
    .map((f) => ({ f, shebang: hasShebang(f), argv: read(f).includes("process.argv") }))
    .filter((r) => r.shebang !== r.argv)
    .map((r) => `${r.f} (shebang=${r.shebang}, reads argv=${r.argv})`);
  assert.deepEqual(wrong, [], "the shebang is what legs 2 and 3 read to tell a CLI from a module");
});

// Legs 1-4 scope every check to `scripts/*.mjs` through scriptFiles(), but `workflows/*.js`
// and `agents/*.md` ship the same way and were uncovered: nothing above would have caught an
// orphaned workflow engine or an orphaned agent definition dropped into the tree. There is no
// live orphan today — the workflow files are named from the surface and
// `agents/red-team-reviewer.md` is named by the surface — so these two legs close the guarantee gap rather than any currently-hidden dead code.

const workflowFiles = () => readdirSync(join(root, "workflows")).filter((f) => f.endsWith(".js"));
const workflowLibFiles = () => readdirSync(join(root, "workflows/lib")).filter((f) => f.endsWith(".js"));

test("C3 leg 5: every workflows/*.js is invoked from the surface or imported by another module", () => {
  // workflows/lib/ (agent-cli.js and platform.js today) holds library files, not engines: they carry no shebang,
  // so they can never satisfy "invoked from the surface", and they import nothing else under
  // workflows/ themselves, so they never discharge another file's half of this check either.
  // They are targets only — reachable exclusively through another workflow file's import — never
  // consumers, which is why they still need naming here even though scriptFiles()'s CLI/module
  // split (legs 2-4) has no equivalent for them.
  const surfaceText = invocationSurface().map(read).join("\n");
  const targets = [
    ...workflowFiles().map((f) => ({ path: `workflows/${f}`, name: f })),
    ...workflowLibFiles().map((f) => ({ path: `workflows/lib/${f}`, name: f })),
  ];
  const consumers = [...scriptFiles(), ...targets.map((t) => t.path)];
  const invoked = (name) =>
    new RegExp(String.raw`node\s+["']?(?:\$\{CLAUDE_PLUGIN_ROOT\}/)?workflows/${name.replace(".", "\\.")}`).test(
      surfaceText,
    );
  const imported = (path, name) => consumers.some((c) => c !== path && read(c).includes(`/${name}"`));
  const unreachable = targets.filter((t) => !invoked(t.name) && !imported(t.path, t.name)).map((t) => t.path);
  assert.deepEqual(unreachable, [], "a workflow engine nothing invokes and nothing imports is unreachable");
});

test("C3 leg 6: every agents/*.md is named by the surface or read by a workflow file", () => {
  // An agent spliced into a prompt by a workflow at runtime is reachable even though no surface file ever
  // names its path — the splice IS the invocation, so a workflow file reading the agent's
  // filename counts exactly like a surface mention does.
  //
  // The credit must come from OUTSIDE the population under scrutiny, not merely outside the
  // one file being checked: excluding only the file under test still lets two orphaned agents
  // name each other (agents/a.md says devcycle:b, agents/b.md says devcycle:a) and both would
  // pass, fully unreachable from anywhere real. One agent naming another proves nothing about
  // whether either can be reached, the same way a file naming itself proves nothing — so the
  // whole agents/ set is dropped from the corpus, exactly as leg 2 counts only non-test
  // importers: a consumer inside the population under scrutiny never discharges the question.
  const agentPaths = surfaceFiles().filter((p) => p.startsWith("agents/"));
  const outsideAgentsText = surfaceFiles()
    .filter((p) => !p.startsWith("agents/"))
    .map(read)
    .join("\n");
  const workflowText = [
    ...workflowFiles().map((f) => `workflows/${f}`),
    ...workflowLibFiles().map((f) => `workflows/lib/${f}`),
  ]
    .map(read)
    .join("\n");
  const namedOutside = (path) => {
    const name = path.replace(/^agents\//, "").replace(/\.md$/, "");
    return new RegExp(`(?:${path.replace(".", "\\.")}|devcycle:${name})(?![a-zA-Z0-9-])`).test(
      outsideAgentsText,
    );
  };
  const unreachable = agentPaths.filter((p) => {
    const file = p.replace(/^agents\//, "");
    return !namedOutside(p) && !workflowText.includes(file);
  });
  assert.deepEqual(unreachable, [], "an agent no surface file names and no workflow reads can never be invoked");
});

// --- C4: hook-guard assertions ---------------------------------------------------------------
// The browser guard is the only component in this plugin that can deny a tool call, and it works
// by matching three spellings that live in three different files: the allowlist literal in the
// hook, the `name:` in the agent's frontmatter, and the plugin id the harness prefixes onto that
// name at dispatch. Nothing else in the repo reads hooks/hooks.json or that literal, so before
// these assertions a rename in any one of the three disarmed the guard silently while the whole
// suite stayed green. scripts/validate.mjs check 22 covers hooks.json well-formedness; what is
// asserted here is the policy that check deliberately leaves alone.

const HOOK_SRC = "hooks/block-main-thread-browser.mjs";
const CHROME_NS = "mcp__claude-in-chrome__";

// ASSUMPTION (not verified from this repo, and load-bearing for the negative leg below): a
// PreToolUse matcher is compiled and tested against a bare tool name UNANCHORED. The basis is an
// inference from observed behaviour, not a quoted document: a bare matcher such as `Edit` is
// reported to also fire on `MultiEdit` and `NotebookEdit`, which only substring testing explains.
// That is specifically the one question this repo's own empirical playbook has not settled here:
// the hook input's shape was recovered from the installed binary (this file's own sibling,
// tests/unit/block-main-thread-browser.test.mjs's header) and agent_type namespacing was settled
// by counting transcript records (docs/platform-notes.md § (e)), but neither method observes the
// harness's internal matcher-test control flow — no stdin capture or transcript record exposes it.
// Every leg below asks that same question via `matches`. If the harness ever turns out to
// full-match instead, it is the must-not-reach leg that stays sound — unanchored-false is implied
// by anchored-false (equivalently, anchored-true implies unanchored-true, so a real full match
// would already have shown up unanchored) — while the two must-cover legs become the unsound ones,
// NOT the safe direction: an unanchored-true found here does not imply an anchored-true, so a
// matcher with its `.*` dropped (e.g. `mcp__claude-in-chrome__` alone) could pass both must-cover
// legs by substring-matching every tool name while a full-matching harness would treat it as
// covering none of them. An earlier version of this file anchored the test to a full match
// (`^(?:pattern)$`) on the theory that "(not) match" should mean "(not) describes the whole tool
// name". That reasoning is half right: anchored-true does imply unanchored-true, so it was sound
// for the two must-cover legs. It is backwards for the must-not-reach leg, because anchored-false
// does NOT imply unanchored-false — a matcher such as `mcp__claude-in-chrome__.*|Ba` fails a full
// match against "Bash" (the trailing "sh" breaks the `$` anchor) while still testing true
// unanchored, which is what the harness actually evaluates: that registration fires on Bash and
// denies it. Anchoring hid exactly the degenerate-matcher class this leg exists to catch.
// "*" is a further special case, consistent with scripts/validate.mjs check 22: the harness
// documents it as a literal meaning "match every tool", not regex syntax (`new RegExp("*")`
// throws "Nothing to repeat"), so compiling it unconditionally would make every leg below throw a
// SyntaxError instead of failing the assertion it exists for.
const matches = (pattern, name) => (pattern === "*" ? true : new RegExp(pattern).test(name));

const findHookEntry = () => {
  const doc = JSON.parse(read("hooks/hooks.json"));
  const entry = (doc.hooks?.PreToolUse ?? []).find((e) =>
    (e.hooks ?? []).some((h) => typeof h.command === "string" && h.command.includes(HOOK_SRC))
  );
  assert.ok(entry, `hooks/hooks.json must register ${HOOK_SRC} on PreToolUse`);
  return entry;
};

const allowedAgentTypes = () => {
  const m = read(HOOK_SRC).match(/const ALLOWED_AGENT_TYPES = \[([^\]]*)\];/);
  assert.ok(m, `${HOOK_SRC} must declare ALLOWED_AGENT_TYPES as a single-line array literal`);
  return [...m[1].matchAll(/"([^"]+)"/g)].map(([, v]) => v);
};

test("the browser guard's allowlist is the driver's frontmatter name and its namespaced form", () => {
  const name = read("agents/on-device-driver.md").match(/^name:\s*(\S+)\s*$/m)?.[1];
  assert.ok(name, "agents/on-device-driver.md must carry a frontmatter name:");
  const plugin = JSON.parse(read(".claude-plugin/plugin.json")).name;
  assert.deepEqual(
    allowedAgentTypes(),
    [name, `${plugin}:${name}`],
    `${HOOK_SRC}'s allowlist must be exactly the agent's frontmatter name and its ${plugin}:-namespaced ` +
      "form — the harness passes the namespaced spelling (docs/platform-notes.md § (e)), and admitting " +
      "anything beyond these two widens a guard whose only job is to narrow"
  );
});

test("the browser guard is registered on PreToolUse over every browser tool the driver is granted", () => {
  const entry = findHookEntry();
  const granted = (read("agents/on-device-driver.md").match(/^tools:\s*(.+)$/m)?.[1] ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter((t) => t.startsWith(CHROME_NS));
  assert.ok(granted.length, "agents/on-device-driver.md must grant at least one browser tool");
  for (const tool of granted)
    assert.ok(
      matches(entry.matcher, tool),
      `hooks.json's matcher "${entry.matcher}" must cover ${tool} — it is one of the browser tools the driver is granted`
    );
});

test("the browser guard's matcher covers the mcp__claude-in-chrome__ namespace, not today's enumeration", () => {
  const entry = findHookEntry();
  // Deliberately not in the driver's current frontmatter (see the tools: line above): this
  // stands in for a browser tool the MCP server adds tomorrow. A matcher narrowed to an
  // enumeration of today's granted tools passes leg 4 above unchanged while leaving that future
  // tool unguarded — this assertion is what turns such a narrowing red.
  const futureTool = `${CHROME_NS}scroll`;
  assert.ok(
    matches(entry.matcher, futureTool),
    `hooks.json's matcher "${entry.matcher}" must cover the whole ${CHROME_NS} namespace, including tools the ` +
      `driver's frontmatter does not list today (e.g. ${futureTool}) — narrowing the matcher to an enumeration ` +
      "of today's tools would leave a newly added browser tool unguarded"
  );
});

test("the browser guard's matcher does not reach ordinary main-thread tools", () => {
  const entry = findHookEntry();
  // This samples five ordinary tool names plus one MCP tool from a different server; it cannot
  // see a matcher scoped to some sixth ordinary name or another MCP server none of them happen to
  // be, so a pass here is evidence against this sample, not exhaustive proof the matcher is safe
  // over every non-browser tool. The MCP sample matters on its own: a matcher widened from
  // mcp__claude-in-chrome__.* to mcp__.* passes every other leg here (the sample was previously
  // all non-MCP names, so it could not see this) while denying every MCP tool call in the session,
  // from every MCP server — a far more plausible degenerate edit than a sixth ordinary name.
  for (const tool of ["Bash", "Read", "Edit", "Write", "Task", "mcp__playwright__navigate"])
    assert.ok(
      !matches(entry.matcher, tool),
      `hooks.json's matcher "${entry.matcher}" must NOT match ${tool} (checked against this sample of ordinary ` +
        "tool names plus one other MCP server's tool, not exhaustively) — a matcher that reaches ordinary " +
        "main-thread tools or another MCP server's tools registers a deny over every one of them, not just " +
        "the browser MCP namespace"
    );
});

test("the on-device driver is granted the browser-selection tools and owns the selection rule (#421)", () => {
  const driver = read("agents/on-device-driver.md");
  const granted = (driver.match(/^tools:\s*(.+)$/m)?.[1] ?? "").split(",").map((t) => t.trim());
  for (const tool of ["list_connected_browsers", "select_browser", "switch_browser"])
    assert.ok(granted.includes(`${CHROME_NS}${tool}`), `the driver's tools: line must grant ${CHROME_NS}${tool}`);
  assert.ok(hasHeading("agents/on-device-driver.md", "Choosing the browser"), "the driver must carry a '## Choosing the browser' section");
  const section = driver.match(/\n## Choosing the browser\n[\s\S]*?(?=\n## |$)/)?.[0] ?? "";
  for (const token of ["`inUse`", "`onThisComputer: true`", "`select_browser`", "`status: blocked`", "`deviceId`"])
    assert.ok(section.includes(token), `§ Choosing the browser no longer names ${token}`);
});

test("the on-device walkthrough hands a browser list to the user and re-dispatches the driver with the chosen deviceId (#421)", () => {
  assert.ok(hasHeading("playbooks/verifying-on-device.md", "The walkthrough"), "verifying-on-device.md lost § The walkthrough");
  const walk = read("playbooks/verifying-on-device.md").match(/\n## The walkthrough\n[\s\S]*?(?=\n## )/)?.[0] ?? "";
  for (const token of ["`blocked`", "AskUserQuestion", "`deviceId`"])
    assert.ok(walk.includes(token), `§ The walkthrough no longer names ${token}`);
});

// Every file the plugin ships under workflows/, by path relative to workflows/ — the roster
// the docs hub's Machinery table must mirror. Walked recursively so a new nested engine (e.g.
// lib/*) is covered, not just the top-level scripts.
const allWorkflowFiles = () => {
  const out = [];
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(`${dir}/${entry.name}`, rel);
      else out.push(rel);
    }
  };
  walk("workflows", "");
  return out;
};

// The rows of a markdown table roster, as raw `|`-led lines. Row EXISTENCE (a line that anchors
// on the component's structural path or backticked name) is what these parity walks assert, not
// row wording — so the check survives prose reflow but still fails when a component ships with no
// roster row at all (QC2).
const tableRows = (text) => text.split("\n").filter((line) => line.startsWith("|"));

test("#14 roster parity: every playbook and workflow has a docs-hub row, every reference a references-index row", () => {
  const hubRows = tableRows(read("docs/README.md"));
  for (const f of readdirSync(join(root, "playbooks"))) {
    if (!f.endsWith(".md")) continue;
    const name = f.replace(/\.md$/, "");
    assert.ok(
      hubRows.some((row) => row.includes(`playbooks/${name}/`)),
      `docs/README.md's playbook roster has no row for playbooks/${f} — a shipped playbook with no hub row`
    );
  }
  for (const rel of allWorkflowFiles()) {
    assert.ok(
      hubRows.some((row) => row.includes(`workflows/${rel}`)),
      `docs/README.md's Machinery roster has no row for workflows/${rel} — a shipped workflow with no hub row`
    );
  }

  const refRows = tableRows(read("references/README.md"));
  for (const f of readdirSync(join(root, "references"))) {
    if (f === "README.md") continue;
    assert.ok(
      refRows.some((row) => row.includes("`" + f + "`")),
      `references/README.md's index has no row for references/${f} — a shipped reference with no index row`
    );
  }
});

test("every shipped agent is named by DESIGN.md's blueprint, DESIGN.md §13, and the docs hub's agent roster", () => {
  const design = read(DESIGN_DOC);
  const hubRows = tableRows(read("docs/README.md"));
  for (const f of readdirSync(join(root, "agents"))) {
    if (!f.endsWith(".md")) continue;
    const id = f.replace(/\.md$/, "");
    assert.ok(design.includes(f), `DESIGN.md §3's tree must list ${f}`);
    assert.ok(design.includes(`devcycle:${id}`), `DESIGN.md §13's agent list must name devcycle:${id}`);
    assert.ok(
      hubRows.some((row) => row.includes(`agents/${id}.md`)),
      `docs/README.md's agent roster must carry a row for agent ${id} — a bare mention elsewhere in the file does not satisfy this`
    );
  }
});

// #304: the brainstorm stage's independent spec-claims review. Step 4 keeps the dispatch, its tier,
// its order (after the claims lint, alongside upstream's builder check) and its recording, or fails.
test("the brainstorm notes dispatch the spec-claims reviewer at the session tier and record it", () => {
  const step = read("references/brainstorm-notes.md");
  assert.ok(step.includes("`devcycle:spec-reviewer`"), "the notes must dispatch devcycle:spec-reviewer");
  assert.ok(step.includes("`spec-review` event") && step.includes("`references/ledger.md`"), "the result must be recorded as the spec-review run-record event ledger.md owns");
  assert.ok(step.includes("`spec:` line") && step.includes("`references/resume.md`"), "the result must be recorded on the spec: line in the annotation resume.md owns");
  assert.match(read("references/resume.md"), /- spec: <path or none> \[\(spec review: clean\|findings\|ticket\)/, "resume.md's state template must define the spec: annotation");
  assert.ok(read("references/resume.md").includes("(spec approved <sha8>)"), "resume.md must define the spec approved annotation");
  assert.ok(step.includes('src/plan/spec-claims.mjs" approve'), "the notes must run spec-claims.mjs approve at the user's approval");
  assert.ok(
    step.indexOf("authored-claims-check.mjs") < step.indexOf("devcycle:spec-reviewer"),
    "the spec-claims review must be ordered after the authored-claims lint"
  );
  assert.ok(step.includes('src/plan/spec-claims.mjs" write') && step.includes("--verified .devcycle/spec-verified.md"),
    "the notes must persist the reviewer's Verified list through spec-claims.mjs write");
  assert.match(read("agents/spec-reviewer.md"), /- <claim> · paths: <repo path>\[, <repo path>…\] · cmd: `<command that confirmed it>`/,
    "the reviewer's Verified line must be the shape spec-claims.mjs parseVerified reads");
});

// #526, #550: brainstorm's outside facts go through its one research dispatch, owned by one reference.
test("the brainstorm notes send outside facts through the research rule's owner", () => {
  const step = read("references/brainstorm-notes.md");
  assert.match(step, /read-section\.mjs"\s+references\/brainstorm-research\.md\s+when-research-runs/,
    "the notes must print the when-research-runs rule from its owner");
  assert.ok(step.indexOf("brainstorm-research.md") < step.indexOf("authored-claims-check.mjs"),
    "the research rule comes before the spec checks");
  const research = read("references/delegation.md").split("\n## Research dispatches\n")[1].split("\n## ")[0];
  assert.match(research, /references\/brainstorm-research\.md/, "research dispatches must name the external-research owner");
  const ledger = read("references/ledger.md");
  for (const event of ["research-verdict"])
    assert.ok(ledger.includes(`\`${event}\``), `ledger.md's event row must name ${event}`);
});

test("the browser guard is named by DESIGN.md's blueprint and the hub's inventory", () => {
  assert.match(read(DESIGN_DOC), /^├── hooks\//m, "DESIGN.md §3's tree must list hooks/");
  assert.match(
    read("docs/README.md"),
    /block-main-thread-browser/,
    "docs/README.md's inventory must carry a row for the hook — it is the one component no command loads"
  );
});

test("a standalone verify marks its walk for the browser guard (#735)", () => {
  const section = sectionText(read("playbooks/verifying-on-device.md"), "standalone-runs") ?? "";
  assert.ok(section.includes('node "${CLAUDE_PLUGIN_ROOT}/scripts/on-device-launch.mjs" walk`'), "§ Standalone runs no longer marks the walk");
  assert.ok(section.includes('node "${CLAUDE_PLUGIN_ROOT}/scripts/on-device-launch.mjs" walk-end`'),
    "the walk must end its own mark without stop, which also restarts the app mid-walk");
  assert.match(section.replace(/\s+/g, " "), /When the walk ends \([^)]*\), run `node [^`]*on-device-launch\.mjs" walk-end`/, "§ Standalone runs must run walk-end at every end of the walk, not only in a throwaway worktree");
});

test("hooks.json loads the hooks module, and the hub's Hooks table carries a row for it and for its sink", () => {
  assert.deepEqual(JSON.parse(read("hooks/hooks.json")).modules, ["./devcycle-mod.mjs"],
    "hooks/hooks.json's modules must name hooks/devcycle-mod.mjs");
  const hubRows = tableRows(read("docs/README.md"));
  for (const f of ["hooks/devcycle-mod.mjs", "hooks/mod-sink.mjs"])
    assert.ok(hubRows.some((row) => row.includes(`(../${f})`)), `docs/README.md's Hooks table must carry a row for ${f}`);
});

test("drive.md defines the one-wave row value and writes the manual row from drive.writeVia", () => {
  const drive = read("references/drive.md");
  assert.ok(drive.includes("- drive: manual chosen=<stamp> via=<answer|knob|one-wave>"), "the manual row's grammar must hold one-wave");
  const manualRow = drive.split("\n").find((l) => l.startsWith("| `manual` |"));
  assert.ok(manualRow.includes("`drive.writeVia`") && manualRow.includes("`one-wave`"), "the manual action must take via= from wave-setup and say why no driver starts");
  const rowSection = sectionText(drive, "the-drive-row");
  assert.ok(rowSection.includes("in place of any `drive:` row it already has"), "a new row must replace a stale one, never join it");
  assert.ok(/`via=one-wave` row[^.]*more than one wave/.test(rowSection), "drive.md must say when a one-wave row stops deciding");
});

test("executing-waves proves the base before wave 1, and drive.md answers a run stopped on it", () => {
  const waves = read("playbooks/executing-waves.md");
  const preflight = waves.slice(waves.indexOf("## Pre-flight, before wave 1"), waves.indexOf("## Wave formation"));
  assert.ok(preflight.includes('scripts/base-proof.mjs" --run'), "the pre-flight must run base-proof.mjs");
  assert.ok(preflight.includes("`run_in_background`") && preflight.includes("`--await`"), "a gate the foreground call cannot outlast needs a way to end");
  const drive = read("references/drive.md");
  const question = drive.slice(drive.indexOf("\n## The base-gate question\n"), drive.indexOf("\n## The start path\n"));
  assert.ok(question.includes(".devcycle/evidence/base-gate.txt") && question.includes("--await"), "the question must say where an unrunnable proof's reason is and how a slow gate is re-proven");
  assert.ok(drive.split("\n").some((l) => l.startsWith("| `needs-user` whose `detail` starts `base gate` |") && l.includes("the-base-gate-question")),
    "the stopped-run table must route a base gate stop to its question");
  assert.ok(drive.includes("\n## The base-gate question\n") && drive.includes("--accept-red"), "drive.md must own the base-gate question");
});

// #165/#235/#646 git guard: every devcycle agent is guarded unless exempted, so the tie is behavioural —
// spawn the hook as each agent whose tools: grants Bash, in both spellings the harness may pass
// (docs/platform-notes.md § (e)), and expect a hard reset denied. A new Bash agent is covered with no
// edit; exempting one fails here until this test says why.
const GIT_GUARD_SRC = "hooks/block-destructive-git.mjs";

test("every agent whose tools: holds Bash is guarded by the git guard, in both spellings", () => {
  const plugin = JSON.parse(read(".claude-plugin/plugin.json")).name;
  const bashAgents = readdirSync(join(root, "agents"))
    .filter((f) => f.endsWith(".md"))
    .filter((f) => /^tools:.*\bBash\b/m.test(read(`agents/${f}`)));
  assert.ok(bashAgents.length > 0, "no agent holds Bash — the agents/ scan is broken");
  for (const file of bashAgents) {
    const name = read(`agents/${file}`).match(/^name:\s*(\S+)\s*$/m)?.[1];
    assert.equal(name, file.replace(/\.md$/, ""), `agents/${file}: the guard keys bare names on the file name, so name: must match it`);
    for (const origin of [name, `${plugin}:${name}`]) {
      const r = spawnSync(process.execPath, [join(root, GIT_GUARD_SRC)], {
        input: JSON.stringify({ agent_type: origin, tool_input: { command: "git reset --hard HEAD~1" } }),
        encoding: "utf8",
      });
      assert.match(r.stdout, /"permissionDecision":"deny"/, `${GIT_GUARD_SRC} must guard ${origin}`);
    }
  }
});

test("the git guard is registered on PreToolUse over Bash", () => {
  const doc = JSON.parse(read("hooks/hooks.json"));
  const entry = (doc.hooks?.PreToolUse ?? []).find((e) =>
    (e.hooks ?? []).some((h) => typeof h.command === "string" && h.command.includes(GIT_GUARD_SRC))
  );
  assert.ok(entry, `hooks/hooks.json must register ${GIT_GUARD_SRC} on PreToolUse`);
  assert.equal(entry.matcher, "Bash", `${GIT_GUARD_SRC} must match Bash, got "${entry.matcher}"`);
});

test("the stop guard is registered on PreToolUse over every tool", () => {
  const STOP_GUARD_SRC = "hooks/stop-guard.mjs";
  const entry = (JSON.parse(read("hooks/hooks.json")).hooks?.PreToolUse ?? []).find((e) =>
    (e.hooks ?? []).some((h) => typeof h.command === "string" && h.command.includes(STOP_GUARD_SRC))
  );
  assert.ok(entry, `hooks/hooks.json must register ${STOP_GUARD_SRC} on PreToolUse`);
  assert.equal(entry.matcher, "*", `${STOP_GUARD_SRC} must match every tool, got "${entry.matcher}"`);
  assert.equal(entry.hooks[0].timeout, 5);
});

test("the process sensor is registered wherever a background task's id or end appears", () => {
  const PROCESS_SENSOR_SRC = "hooks/process-sensor.mjs";
  const hooks = JSON.parse(read("hooks/hooks.json")).hooks;
  const entryOf = (event) => (hooks?.[event] ?? []).find((e) =>
    (e.hooks ?? []).some((h) => typeof h.command === "string" && h.command.includes(PROCESS_SENSOR_SRC))
  );
  for (const tool of ["Agent", "Bash", "Monitor", "TaskStop"])
    assert.ok(matches(entryOf("PostToolUse")?.matcher ?? "^$", tool), `${PROCESS_SENSOR_SRC} must see ${tool} on PostToolUse`);
  // The loader and scripts/validate.mjs both pass an unknown event name, so this spelling is the check.
  assert.equal(entryOf("Stop")?.matcher, "*", `${PROCESS_SENSOR_SRC} must be registered on Stop`);
  assert.equal(entryOf("SubagentStop"), undefined,
    `${PROCESS_SENSOR_SRC} must leave SubagentStop to hooks/dispatch-sensor.mjs, which retires a subagent only on a stop it releases`);
});

// --- C6: surface-agreement assertions ---
// The audit's largest class: a document that describes a surface the code no longer has. Each
// leg here pins one document to a fact a reader can re-derive, so the next drift is a test
// failure rather than a wrong answer given to an installer.

test("C6: docs/known-issues.md records open defects only — no fixed entry survives", () => {
  const fixed = read("docs/known-issues.md")
    .split("\n")
    .filter((line) => /^#{2,3} .*—\s*fixed\b/.test(line));
  assert.deepEqual(
    fixed,
    [],
    "CONTRIBUTING.md:138-139 owns this rule and wins: fixing a defect deletes its entry. A " +
      "heading still carrying a fixed-marker is an entry that should have been deleted, in a " +
      "file README.md links to as \"Open defects\""
  );
});

// ROSTER owns each knob's values and fallback. The manifest and the option table repeat them for their
// readers, and references/config.md names each knob's owner. Each parse is
// scoped to its own table's header row, never to prose: an assertion coupled to wording would break on
// an innocent edit and be deleted rather than fixed.
const OPTION_HEADER = "| Option | What it controls | Values | Default |";
const firstCells = (text, header) => {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.trim() === header);
  if (start === -1) return [];
  const keys = [];
  for (const line of lines.slice(start + 2)) {
    if (!line.startsWith("|")) break;
    const cell = line.split("|")[1].trim();
    const backticked = cell.match(/^`([A-Za-z]+)`$/);
    if (backticked) keys.push(backticked[1]);
  }
  return keys;
};

test("C6: plugin.json, the option table and references/config.md's owners carry exactly the resolver's settings", () => {
  const roster = ROSTER.map(({ key }) => key);
  const sorted = (keys) => [...keys].sort();
  const manifest = Object.keys(JSON.parse(read(".claude-plugin/plugin.json")).userConfig);
  assert.deepEqual(sorted(manifest), sorted(roster), "a setting the manifest offers and ROSTER lacks never reaches a stage");
  assert.deepEqual(firstCells(read("references/config.md"), "| Knob | Owner |"), roster, "references/config.md's table follows the order the knobs: line prints in");
  assert.deepEqual(sorted(firstCells(read("docs/configuration/README.md"), OPTION_HEADER)), sorted(roster));
});

test("the option table users read gives each setting's values and default as the resolver has them", () => {
  for (const { key, values, fallback } of ROSTER) {
    const cells = read("docs/configuration/README.md").split("\n").find((l) => l.startsWith(`| \`${key}\` |`)).split(" | ");
    const [listed, standard] = cells.slice(-2);
    if (values) assert.deepEqual([...listed.matchAll(/`([^`]+)`/g)].map((m) => m[1]).sort(), [...values].sort(), `${key}'s values`);
    assert.ok(standard.startsWith(`\`${fallback}\``), `${key}'s default`);
  }
});

test("every entry command except doctor and stop resolves knobs through the identical full-roster invocation", () => {
  const INVOCATION =
    "```\n" +
    'node "${CLAUDE_PLUGIN_ROOT}/scripts/resolve-knobs.mjs" \\\n' +
    ROSTER.map(({ key }) => `  --${key} '\${user_config.${key}}'`).join(" \\\n") +
    "\n```";
  for (const f of readdirSync(join(root, "commands")).filter((n) => n.endsWith(".md"))) {
    const text = read(`commands/${f}`);
    if (f === "doctor.md" || f === "stop.md") {
      assert.ok(!text.includes("user_config."), `commands/${f} consumes no knob and must carry no placeholder`);
      continue;
    }
    assert.ok(text.includes(`\n\n${INVOCATION}\n\n`), `commands/${f} must carry the resolver invocation verbatim, as its own paragraph (references/config.md § Knob channel)`);
  }
});

test("C6: the shared integration-branch list matches the prose that owns it", () => {
  // references/branch.md § Committing owns that list; scripts/branch-names.mjs carries its only runtime
  // spelling, which hooks/workload-sensor.mjs, scripts/wave-setup.mjs and scripts/task-commit.mjs import.
  // A name added on one side and not the other fails here instead of silently narrowing which
  // cut-points a cycle can be measured against.
  const sentence = read("references/branch.md")
    .match(/on an integration branch — ([\s\S]*?)or one the user names/);
  assert.ok(sentence, "references/branch.md § Committing no longer states the integration-branch list");
  const owned = [...sentence[1].matchAll(/`([a-z-]+)`/g)].map((m) => m[1]);
  assert.ok(owned.length >= 4, `expected the full prose list, got ${owned.length}`);
  assert.deepEqual(INTEGRATION_BRANCHES, owned,
    "scripts/branch-names.mjs's INTEGRATION_BRANCHES must spell exactly the branches " +
      "references/branch.md § Committing names — it is that prose's only runtime copy");
  const copies = ["scripts", "src", "hooks", "workflows"]
    .flatMap((dir) => readdirSync(join(root, dir), { recursive: true }).filter((n) => /\.m?js$/.test(n)).map((n) => `${dir}/${n}`))
    .filter((p) => p !== "scripts/branch-names.mjs" && read(p).includes('"development"'));
  assert.deepEqual(copies, [], "a runtime file spells the integration-branch list instead of importing scripts/branch-names.mjs");
});

test("cycle.md writes the kind line and appends a triage record after triage", () => {
  const t = read("commands/cycle.md");
  assert.match(t, /- kind: <feature\|bug\|refactor\|audit\|docs\|chore>/,
    "cycle.md does not add the state-file `kind:` line at triage");
  assert.match(t, /run-record\.mjs append[^\n]*--kind triage[^\n]*--requestKind[^\n]*--entryStage/,
    "cycle.md does not append the triage run-record line after triage");
});

test("planning-waves writes plan-counts into the state file at handoff", () => {
  assert.match(read("playbooks/planning-waves.md"), /--set 'plan-counts=planned=<[^>]+> waves=<[^>]+>'/,
    "planning-waves.md does not write the `plan-counts:` state line");
});

test("resume.md documents the kind and plan-counts state lines", () => {
  const t = read("references/resume.md");
  assert.match(t, /- kind: <feature\|bug\|refactor\|audit\|docs\|chore>/);
  assert.match(t, /- plan-counts:/);
});

test("finishing-the-cycle refreshes the workload record through run-record.mjs and cites the hook that owns collection", () => {
  assert.ok(invokesScript("playbooks/finishing-the-cycle.md", "run-record.mjs"), "finish must invoke run-record.mjs for the workload refresh");
  assert.ok(citesPath("playbooks/finishing-the-cycle.md", "hooks/workload-sensor.mjs"), "finish must cite the hook that owns workload collection");
});

// The learn commit-ask is per path: `git check-ignore` picks which just-written artifacts go into
// the commit, never whether the user is asked at all. A repo that ignores one of them — this one
// ignores `docs/devcycle/routing-advisories.md` — would otherwise lose the ask for
// `docs/devcycle/lessons.md` and the promotion records with no prompt at all. Whitespace is
// normalized first so the assertions survive a reflow of the paragraph.
test("learn step 3 asks about the commit under the doc-tracking policy and keeps the ignore check after the ask", () => {
  const step3 = read("playbooks/learning-from-sessions.md")
    .match(/^3\. \*\*Offer to commit[\s\S]*?(?=^4\. )/m)?.[0]
    .replace(/\s+/g, " ");
  assert.ok(step3, "learning-from-sessions.md has no step 3 commit-ask to check");
  const askAt = step3.indexOf("ask the user");
  assert.ok(askAt > -1, "step 3 no longer asks the user before committing");
  assert.ok(step3.slice(0, askAt).includes("`docTrackingPolicy`"), "the ask lost its doc-tracking policy gate");
  assert.ok(step3.indexOf("check-ignore") > askAt, "step 3 must keep the ignore check after the ask, where it only narrows the path set");
});

test("no rule limits a stage by a fixed count of calls or files (#870)", () => {
  for (const file of ["references/delegation.md", "references/handoff.md", "playbooks/taking-the-fast-path.md", "playbooks/maintaining-the-repo.md"])
    assert.doesNotMatch(read(file), /\d+ (?:tool calls|files\b)|\bcounters\b/, `${file} limits a stage by a count again`);
  assert.doesNotMatch(read("playbooks/taking-the-fast-path.md"), /rather than pressing on/);
});

test("the main session looks up what is named, and a dispatch finds what is not (#870)", () => {
  const duties = (sectionText(read("references/delegation.md"), "coordinator-duties") ?? "").replace(/\s+/g, " ");
  assert.match(duties, /look up what is named:/);
  assert.match(duties, /the spec, the plan or an already opened file gives/);
  assert.match(duties, /finding out which files matter[^.]*is a dispatch/);
});

test("independent calls may stand beside a Bash call; dependent calls and agent starts may not (#870)", () => {
  const rule = (sectionText(read("references/delegation.md"), "one-bash-call-per-response") ?? "").replace(/\s+/g, " ");
  assert.match(rule, /nothing from each other may stand beside a `Bash` call/);
  assert.match(rule, /Two never do:/);
  assert.match(rule, /needs another's result/);
  assert.match(rule, /an agent start/);
  assert.match(rule, /Send each refused call again once/);
  assert.match(rule, /second refusal/);
  assert.match(rule, /on-device driver[^.]*takes no `Bash` call/);
});

test("a saved repo map is reused only while its paths are unchanged since its commit (#870)", () => {
  const research = (sectionText(read("references/delegation.md"), "research-dispatches") ?? "").replace(/\s+/g, " ");
  assert.match(research, /`commit: <sha>`/);
  assert.match(research, /`git diff --quiet <sha> -- <its paths>`/);
});

test("the stage budget names the reset rule and the handoff reference (#487)", () => {
  const section = read("references/delegation.md").split("## The stage budget")[1]?.split(/\n## /)[0] ?? "";
  assert.ok(section.includes("`scripts/reset-rule.mjs`"), "the stage budget must name the reset rule's script");
  assert.ok(citesPath("references/delegation.md", "references/handoff.md"), "the stage budget must cite handoff.md, which owns what a boundary does");
});

const FORCED_CLEAR_READ = 'node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/handoff.md the-ceiling-overrides-the-table';

test("which reset rules force a clear have one owner section in handoff.md, and the maintenance fan-out ceiling loads it (#531)", () => {
  assert.ok(hasHeading("references/handoff.md", "The ceiling overrides the table"), "handoff.md must own the section that says which reset rules force a clear");
  assert.ok(hasHeading("playbooks/maintaining-the-repo.md", "Fan-out ceiling (binding)"), "maintaining-the-repo.md lost its fan-out ceiling section");
  const ceiling = read("playbooks/maintaining-the-repo.md").split("\n## Fan-out ceiling (binding)\n")[1]?.split(/\n## /)[0] ?? "";
  assert.ok(ceiling.includes(FORCED_CLEAR_READ), "the maintenance fan-out ceiling no longer loads which resets force a clear");
});

test("the run-record table keeps a reset-cost row that names the session-end row (#531)", () => {
  const row = read("references/ledger.md").split("\n").find((l) => l.startsWith("| `reset-cost` |"));
  assert.ok(row, "references/ledger.md lost its `reset-cost` run-record row");
  assert.ok(row.includes("`session-end`"), "the `reset-cost` row must name the `session-end` row a driver resume leaves");
});

test("subagentBudget is retired: a changelog notice and a retired contract knob", () => {
  assert.match(read("docs/configuration/config-changelog.md"), /change: removed\n  key: subagentBudget\n  note: "[^"]+"/);
  assert.ok(JSON.parse(read("tests/fixtures/cycle-format-contract.json")).retiredKnobs.includes("subagentBudget"));
});

// Opt-in integrity: an agent never opts a cycle into drive mode. The `drive:` state row is written
// only by /devcycle:continue at execution start (references/drive.md owns its forms and writers;
// references/resume.md and continue.md only cite it), and the opt-in ledger line only by continue.md's drive
// mode, keyed on `drive.optInLogged`. No script, workflow or hook writes either.
test("opt-in integrity: references/drive.md owns the drive: row and the others only cite it; continue.md alone writes the opt-in ledger line", () => {
  const ROW = "- drive: auto model=";
  const LINE = "outcome=unattended (model=";
  assert.ok(read("references/drive.md").includes(ROW), "references/drive.md no longer writes the drive: row");
  assert.deepEqual(surfaceFiles().filter((p) => p !== "references/drive.md" && read(p).includes(ROW)), [],
    "a surface other than references/drive.md writes the drive: row — it must cite drive.md");
  for (const file of ["commands/continue.md", "references/resume.md"])
    assert.ok(citesPath(file, "references/drive.md"), `${file} names the drive: row, so it must cite references/drive.md, which owns it`);
  const lineSites = surfaceFiles().filter((p) => read(p).includes(LINE));
  assert.deepEqual(lineSites.filter((p) => !["references/ledger.md", "references/resume.md"].includes(p)), ["commands/continue.md"],
    "the opt-in ledger line must be written by commands/continue.md's drive mode and nowhere else");
  const writes = sentences(read("commands/continue.md")).filter((s) => s.text.includes(LINE));
  assert.equal(writes.length, 1, "commands/continue.md writes the opt-in ledger line in more than one place");
  assert.ok(writes[0].text.includes("drive.optInLogged"), "the opt-in ledger line is no longer keyed on wave-setup's drive.optInLogged");
  for (const dir of ["scripts", "src", "workflows", "hooks"])
    for (const name of readdirSync(join(root, dir), { recursive: true }).filter((n) => /\.m?js$/.test(n))) {
      const text = read(`${dir}/${name}`);
      assert.ok(!text.includes(ROW) && !text.includes(LINE), `${dir}/${name} writes the drive: row or the opt-in ledger line`);
    }
});

test("handoff.md marks the handoff ready last at every boundary and re-marks pending past a boundary", () => {
  const t = read("references/handoff.md");
  assert.ok(t.includes('scripts/stage-boundary.mjs" --state .devcycle/state.md --completed <stage> --next <stage>'), "handoff.md no longer runs the boundary call");
  const steps = [...read("scripts/stage-boundary.mjs").matchAll(/step\("([a-z-]+)"/g)].map((m) => m[1]);
  assert.deepEqual(steps, ["stage-row", "state", "depth", "ready-mark", "pending-mark", "entry"], "the ready mark must come after the stage row and the state rewrite");
  const ready = t.indexOf('scripts/handoff-mark.mjs" --state .devcycle/state.md --ready');
  assert.ok(ready > -1, "handoff.md no longer runs handoff-mark.mjs --ready at the boundary");
  const stageLine = t.indexOf("Every boundary also appends one `stage` line");
  assert.ok(stageLine > -1 && ready > stageLine, "the ready mark must come after the run-record stage line");
  assert.ok(ready < t.indexOf("`Context depth:` is measured"), "the ready mark must sit with the boundary sequence, before the block's field rules");
  assert.ok(t.includes("PushNotification"), "handoff.md no longer says who sends a notify: push line");
  assert.ok(t.includes("\n## Await the context action"), "handoff.md lost the section that holds the in-flight rule");
  const awaitSection = t.slice(t.indexOf("## Await the context action"));
  assert.ok(awaitSection.includes('scripts/handoff-mark.mjs" --state .devcycle/state.md --pending'), "proceeding past a boundary no longer re-marks pending");
});

test("the unattended knob starts the driver through the drive actions table; a denied start prints a ! line", () => {
  const drive = read("references/drive.md");
  const actions = sectionText(drive, "drive-actions");
  assert.ok(actions.includes("**Resume unattended** · **Walk the waves manually** · **Leave it stopped**"), "the start confirm is gone");
  assert.ok(actions.includes("`drive.confirm`"), "the start confirm no longer reads drive.confirm");
  const start = sectionText(drive, "the-start-path");
  assert.ok(start.includes('! node "<absolute plugin root>/scripts/drive-execution.mjs" --state "<absolute state path>" --detach'),
    "a denied start no longer prints the ! line");
  assert.ok(start.includes('scripts/handoff-mark.mjs" --state .devcycle/state.md --ready --action started'), "the starting session no longer marks the handoff ready");
  assert.ok(sectionText(drive, "when-the-run-ends").includes("--ready --action stopped --reason"), "a stop for the user no longer notifies");
  assert.ok(read("references/handoff.md").includes("`via=knob`"), "handoff.md no longer names the knob opt-in");
});

test("the start path sends the absolute start alone, and handles a pause before the denial fallback", () => {
  const start = sectionText(read("references/drive.md"), "the-start-path");
  const sent = start.indexOf('`node "${CLAUDE_PLUGIN_ROOT}/scripts/drive-execution.mjs" --state "<absolute state path>" --detach --plugins <drive.plugins>`');
  assert.ok(sent > -1, "the sent start no longer names the state file by its absolute path, the only form the hooks module approves");
  const alone = start.indexOf("`cd`", sent);
  const pause = start.indexOf("pause", sent);
  const denied = start.indexOf('! node "<absolute plugin root>/scripts/drive-execution.mjs"');
  assert.ok(alone > -1 && start.indexOf("`echo`", sent) > -1, "the start may be wrapped in another command, which the hooks module does not approve");
  assert.ok(alone < pause && pause < denied, "the start path must say what to do on a pause, between the sent start and the denial's ! line");
});

test("the answers the hooks module reads before approving a start are options drive.md offers", () => {
  const drive = read("references/drive.md");
  const offered = sectionText(drive, "drive-actions") + sectionText(drive, "answering-a-stopped-run");
  for (const label of [...GO_LABELS, ...DECLINE_LABELS])
    assert.ok(offered.includes(`**${label}**`), `no question in drive.md offers "${label}", which hooks/lib/drive-start.mjs reads`);
  for (const token of ["`task=<n> event=user-decision", "`task=drive event=user-decision"])
    assert.ok(offered.includes(token), `drive.md records no ${token}\`, the task id hooks/lib/drive-start.mjs matches a stop's decision by`);
});

test("the stopped-run call in drive.md marks the handoff and cites the push rule handoff.md owns", () => {
  const ends = sectionText(read("references/drive.md"), "when-the-run-ends").replace(/\s+/g, " ");
  const call = ends.indexOf("--ready --action stopped");
  assert.ok(call > -1, "drive.md no longer marks the handoff for a stop");
  const after = ends.slice(call);
  assert.ok(after.includes("`--reason`") && after.includes("`drive.gate.detail`"), "the stop notification no longer names its --reason and drive.gate.detail inputs");
  assert.ok(after.includes('scripts/read-section.mjs" references/handoff.md at-a-boundary`'), "the watcher is no longer pointed at the push rule handoff.md owns");
});

test("an answer that starts the driver on a state with no auto row names the auto row and via=answer", () => {
  const drive = read("references/drive.md");
  const actions = sectionText(drive, "drive-actions");
  const gateRow = actions.split("\n").find((l) => l.startsWith("| `gate`"));
  assert.ok(gateRow, "the drive actions table lost its gate row");
  assert.ok(gateRow.includes("`auto` row"), "the gate row no longer names the auto row it writes before the start path");
  const row = sectionText(drive, "the-drive-row");
  assert.ok(row.includes("via=answer"), "drive.md no longer records the answer opt-in as via=answer");
  for (const answer of ["**Resume unattended**", "**Restart unattended**"])
    assert.ok(row.replace(/\s+/g, " ").includes(answer), `drive.md no longer names the gate answer ${answer}`);
});

test("a closed cycle is never marked pending: continue.md stops on closed: before the --pending mark", () => {
  const resume = sectionOf(read("commands/continue.md"), "Resume");
  const closed = resume.indexOf("`closed:`");
  const pending = resume.indexOf("handoff-mark.mjs\" --state <the chosen state file> --pending");
  assert.ok(closed > -1 && pending > -1, "continue.md § Resume lost its closed: stop or its --pending mark");
  assert.ok(closed < pending, "continue.md marks a stage pending before it stops on a closed cycle");
});

test("the handoff row: cycle and continue mark the stage pending, and continue asks the not-ready question resume.md owns", () => {
  assert.ok(read("commands/cycle.md").includes('scripts/handoff-mark.mjs" --state .devcycle/state.md --pending'), "cycle.md no longer marks its first stage pending");
  const cont = read("commands/continue.md");
  assert.ok(cont.includes('scripts/handoff-mark.mjs" --state <the chosen state file> --pending'), "continue.md no longer marks the resumed stage pending");
  assert.ok(cont.indexOf("--pending") > cont.indexOf("**Depth check first.**"), "continue.md marks pending before its depth check");
  assert.ok(sectionText(read("references/resume.md"), "execution-resume")?.includes("`handoff.ask`"), "the execution resume no longer reads handoff.ask");
  assert.ok(cont.includes("`handoff: pending`"), "continue.md step 2a no longer reads resume-check's handoff line");
  assert.ok(sectionText(read("references/resume.md"), "the-not-ready-question")?.includes("**Resume anyway** · **Stop**"), "resume.md no longer holds the not-ready question");
});

// --- /devcycle:stop: what its text must keep, because a stop that hesitates or cannot load TaskStop fails ---

test("commands/stop.md states the literal TaskStop input and runs only stop-cycle.mjs", () => {
  assert.ok(existsSync(join(root, "commands/stop.md")), "commands/stop.md must exist");
  const text = read("commands/stop.md");
  assert.match(text, /^disable-model-invocation: true$/m);
  assert.ok(text.includes('`{"task_id": "<id>"}`'), "the literal TaskStop input is what survives a denied ToolSearch");
  assert.ok(text.includes("`select:TaskStop`"), "the one search the guard allows");
  assert.match(text, /ask nothing and confirm nothing/i, "stop no longer acts without asking");
  const commands = [...text.matchAll(/^\s*node .*$/gm)].map((m) => m[0].trim());
  assert.deepEqual(commands, [
    'node "${CLAUDE_PLUGIN_ROOT}/scripts/stop-cycle.mjs" list',
    'node "${CLAUDE_PLUGIN_ROOT}/scripts/stop-cycle.mjs" request --state "<state>"',
    'node "${CLAUDE_PLUGIN_ROOT}/scripts/stop-cycle.mjs" finalize --state "<state>"',
  ]);
});

test("a stopped cycle: continue announces it and closes it with the pending mark, and the start path closes it before a driver starts", () => {
  const cont = read("commands/continue.md");
  const resume = sectionOf(cont, "Resume");
  const close = 'scripts/stop-cycle.mjs" resume --state <the chosen state file>';
  assert.ok(resume.includes(close), "continue.md § Resume no longer closes a recorded stop");
  assert.ok(resume.indexOf("`closed:`") < resume.indexOf(close), "a closed cycle must stop before a stop record is closed");
  assert.ok(resume.indexOf("**Depth check first.**") < resume.indexOf(close), "a depth stop must leave the stop record in place");
  assert.match(sectionOf(cont, "Announce the derived position"), /stopped at <stamp> in <stage>: <position>/);
  const resumeRef = read("references/resume.md");
  assert.ok(sectionOf(resumeRef, "Execution resume").includes("`state.stopped`"), "§ Execution resume no longer reads state.stopped");
  assert.ok(resumeRef.includes("- `- stopped: <stamp> <record path>`"), "resume.md no longer owns the stopped: row");
  const drive = read("references/drive.md");
  const start = drive.slice(drive.indexOf("## The start path"), drive.indexOf("## When the run ends"));
  assert.ok(start.includes('scripts/stop-cycle.mjs" resume --state .devcycle/state.md'), "the start path no longer closes a recorded stop");
  assert.ok(start.indexOf("stop-cycle.mjs") < start.indexOf("--check-sandbox"), "the stop must close before the driver starts");
  assert.ok(read("references/handoff.md").includes("`/devcycle:stop`"), "handoff.md no longer names the continue action a stop uses");
});

test("/devcycle:continue routes every format outcome to the section that owns it", () => {
  const t = read("commands/continue.md");
  assert.match(t, /format-question:/);
  assert.match(t, /format-report:/);
  const resume = read("references/resume.md");
  const execution = sectionText(resume, "execution-resume") ?? "";
  assert.match(execution, /formatQuestion/);
  assert.match(execution, /formatReport/);
  assert.match(execution, /cycle-format/);
  assert.match(resume, new RegExp(`^- format: ${CURRENT_FORMAT}$`, "m"));
  assert.match(resume, /^## The format row$/m);
  const drive = read("references/drive.md");
  assert.match(drive, /`plugin-updated`/);
  assert.match(drive, /`cycle-format`/);
  assert.match(read("playbooks/finishing-the-cycle.md"), /format-backup-\*/);
  assert.match(read("references/config.md"), /`knob-renamed:`/);
});

test("the implementer alone names the claim markers authored-claims-check.mjs reads, and the brief restates none (#333, #868)", () => {
  for (const token of ["`(verified: <command>)`", "`(assumption)`", "authored-claims-check.mjs"]) {
    assert.ok(read("agents/implementer.md").includes(token), `agents/implementer.md must name ${token}`);
    assert.ok(!read("references/per-task-cycle.md").includes(token), `references/per-task-cycle.md restates ${token}`);
  }
});

test("needs-changes takes a blocking finding or a listed evidence fault, and the branch review reads the rest (#868)", () => {
  for (const file of ["references/evidence.md", "agents/task-reviewer.md"])
    assert.match(read(file).replace(/\s+/g, " "), /`needs-changes` takes [^.]*\bblocking finding\b[^.]*\. ?|`needs-changes` takes a blocking finding/, file);
  assert.ok(invokesScript("playbooks/reviewing-the-branch.md", "accepted-findings.mjs"), "nothing hands the accepted tasks' findings to the branch review");
  assert.ok(invokesScript("references/evidence.md", "clean-copy.mjs"), "no rule names a way to run on clean HEAD");
});

// #412: a session that skims continue's execution resume meets the drive step before any gate, and
// only a walk's output is walked; a session that writes a manual row re-runs wave-setup for it.
test("continue names action: \"drive\" before its execution-resume gates and names action: \"resume\"", () => {
  assert.ok(hasHeading("commands/continue.md", "Execution resume"), "commands/continue.md lost § Execution resume");
  const section = sectionOf(read("references/resume.md"), "Execution resume");
  const drive = section.indexOf('`action: "drive"`');
  assert.ok(drive > -1, "§ Execution resume no longer names action: \"drive\"");
  assert.ok(drive < section.indexOf('\n- `action: "stop"`'), "action: \"drive\" comes after the gate list");
  assert.ok(section.includes('`action: "resume"`'), "§ Execution resume no longer names action: \"resume\"");
  const manual = sectionText(read("references/drive.md"), "drive-actions").split("\n").find((l) => l.startsWith("| `manual`"));
  assert.ok(manual?.includes("`wave-setup.mjs`"), "a written manual row no longer re-runs wave-setup for its walk fields");
  for (const field of ["tasks", "dispatchable", "wave", "entryLines"])
    assert.ok(manual.includes(`\`${field}\``), `the manual row no longer takes ${field} from wave-setup`);
});

test("planning-waves runs the decision table and honours planningStrategy", () => {
  const section = read("playbooks/planning-waves.md").split("## Delegated planning — thresholds")[1]?.split(/\n## /)[0] ?? "";
  assert.ok(section.includes("`planningStrategy`"), "§ Delegated planning must name the planningStrategy knob");
  assert.ok(section.includes("src/plan/plan-strategy.mjs"), "§ Delegated planning must run plan-strategy.mjs");
  assert.ok(section.includes("`drafting-plan`"), "§ Delegated planning must log the drafting-plan stage-log key");
  for (const arm of ["inline", "checkpointed", "split", "auto"]) assert.ok(section.includes(`\`${arm}\``), `the section names \`${arm}\``);
  for (const file of ["playbooks/planning-waves.md", "references/delegated-planning.md", "references/stage-log.md", "references/delegation.md", "references/plan-task-format.md"])
    assert.doesNotMatch(read(file), /\b(grouped|status-quo|drafters?|checker)\b/, `${file} still describes a removed drafting arm`);
  assert.ok(section.includes("`plan-group-<k>`"), "§ Delegated planning must name the plan-group-<k> stage-log key");
  const log = read("references/stage-log.md");
  for (const key of ["`drafting-plan`", "`plan-group-<k>`"]) assert.ok(log.includes(key), `stage-log.md must own the ${key} key`);
  assert.match(read("references/config.md"), /\| `planningStrategy` \| `playbooks\/planning-waves\.md` \|/);
  const flatSection = section.replace(/\s+/g, " ");
  for (const phrase of [
    "--planningStrategy <value> --sessionModel <id>",
    'src/plan/plan-stats.mjs" spent --state .devcycle/state.md',
  ]) assert.ok(flatSection.includes(phrase), `§ Delegated planning — thresholds no longer runs: ${phrase}`);
  assert.ok(flatSection.indexOf('plan-stats.mjs" spent') < flatSection.indexOf("as stage-log key `drafting-plan`"), "spent is read before the drafting-plan row is logged");
});

// #450: the printed projection, the mid-planning checkpoint and the handoff's planning: line. Each
// phrase names a real field or command of plan-strategy, plan-stats or plan-resume.
test("planning prints the projection, checkpoints mid-stage and hands off the plan-stats line", () => {
  const flat = (text) => text.replace(/\s+/g, " ");
  const playbook = read("playbooks/planning-waves.md");
  assert.ok(hasHeading("playbooks/planning-waves.md", "Projected cost and checkpoints"), "planning-waves.md lost § Projected cost and checkpoints");
  const section = flat(playbook.split("\n## Projected cost and checkpoints\n")[1]?.split("\n## ")[0] ?? "");
  for (const token of [
    "`projection`", "`projection.calibrated`", "`plan-draft-<n>`", "`plan-checkpoint-<k>`",
    "`missing`", "`nextGroup`", "`plan-resume.mjs`",
    'scripts/read-section.mjs" references/delegated-planning.md the-context-pack',
    'scripts/depth-probe.mjs"',
    "--state .devcycle/state.md --completed planning --next planning --planning-group <k>/<m>",
  ]) assert.ok(section.includes(token), `§ Projected cost and checkpoints no longer names: ${token}`);
  for (const file of ["playbooks/planning-waves.md", "references/stage-log.md"])
    assert.doesNotMatch(read(file), /budget-answer|planningBudgetUSD/, `${file} still asks about a planning budget`);
  assert.ok(section.indexOf("`plan-checkpoint-<k>`") < section.indexOf("stage-boundary.mjs"), "the checkpoint must be logged before the handoff is marked ready");
  assert.ok(citesPath("playbooks/planning-waves.md", "references/resume.md"), "the playbook must cite references/resume.md, which owns plan-resume's one invocation");
  assert.ok(hasHeading("playbooks/planning-waves.md", "Handoff — required final output"), "planning-waves.md lost its handoff section");
  const handoff = flat(playbook.split("\n## Handoff — required final output\n")[1] ?? "");
  const stats = handoff.indexOf("src/plan/plan-stats.mjs");
  assert.ok(stats > -1, "the handoff must run plan-stats.mjs");
  assert.ok(stats < handoff.indexOf("`--completed planning --next execution`"), "plan-stats must run before the boundary call, which carries its line");
  assert.ok(handoff.includes("`planning:` line"), "the handoff must carry plan-stats's planning: line");
  const ref = flat(read("references/handoff.md"));
  assert.ok(ref.includes("`planning: strategy=<s> drafters=<n> est=$X actual=$Y`"), "handoff.md no longer puts the planning: line template in the planning block");
  const log = read("references/stage-log.md");
  assert.ok(log.includes("`plan-checkpoint-<k>`"), "stage-log.md lost `plan-checkpoint-<k>`");
  const planStatsRow = read("references/ledger.md").split("\n").find((l) => l.startsWith("| `plan-stats` |")) ?? "";
  for (const field of ["`estUsd`", "`coordinatorDepthPct`"]) assert.ok(planStatsRow.includes(field), `the plan-stats ledger row no longer names ${field}`);
});

test("the planning checkpoint and the run-record table follow the reset rule", () => {
  const checkpoints = sectionText(read("playbooks/planning-waves.md"), "projected-cost-and-checkpoints");
  for (const token of ["`reset:`", "`reset-at-boundary`", "`plan-checkpoint-<k>`"])
    assert.ok(checkpoints.includes(token), `§ Projected cost and checkpoints must name ${token}`);
  const ledger = read("references/ledger.md");
  for (const kind of ["session-end", "reset-cost"]) assert.ok(ledger.includes(`| \`${kind}\` |`), `no run-record row for ${kind}`);
  assert.ok(ledger.includes("`endRule`"), "the drive and agent-trace rows do not name endRule");
  assert.ok(ledger.includes("`costBeforeFirstEdit`"), "the agent-trace row does not name costBeforeFirstEdit");
});

test("ticket as the spec: one owner, cited from brainstorm, recorded as its own annotation", () => {
  const ref = read("references/brainstorm-ticket.md");
  for (const needle of ["ticket-readiness", "Spec source: ticket", "authored-claims-check.mjs", "spec-claims.mjs\" write",
    "devcycle:spec-reviewer", "unresolved", "## Decisions at the gate", "(spec review: ticket)", "--specSource ticket"])
    assert.ok(ref.includes(needle), `references/brainstorm-ticket.md lost: ${needle}`);
  assert.ok(read("references/brainstorm-notes.md").includes("${CLAUDE_PLUGIN_ROOT}/references/brainstorm-ticket.md"), "the notes must cite the ticket-as-spec owner");
  assert.match(read("references/README.md"), /^\| `brainstorm-ticket\.md` \|/m);
});

test("single scales to the diff: the combined lens plan is documented where single is, and recorded", () => {
  const code = read("playbooks/reviewing-code.md");
  const s3 = code.slice(code.indexOf("## 3. Engine selection"), code.indexOf("## 4. "));
  assert.ok(s3.includes("`lensPlan: combined`"), "§ 3 must document the combined lens plan");
  assert.ok(s3.includes("[--lensPlan full]"));
  assert.ok(read("playbooks/reviewing-the-branch.md").includes("--riskLenses <none|added|added-driven|skipped> --lensPlan <combined|full>"));
  assert.match(read("references/ledger.md"), /`lensPlan: combined\|full`/);
  assert.ok(read("playbooks/taking-the-fast-path.md").includes("--lensPlan full"));
});

test("a resume names its stage on the session row, and the handoff cites the branch-review bias control", () => {
  const cont = read("commands/continue.md");
  assert.ok(cont.includes('--kind session --sessionId "$CLAUDE_CODE_SESSION_ID" --stage <the state file\'s stage:>'));
  assert.ok(sectionText(read("references/resume.md"), "execution-resume")?.includes('--kind session --sessionId "$CLAUDE_CODE_SESSION_ID" --stage execution'));
  assert.ok(citesPath("references/handoff.md", "playbooks/reviewing-code.md"), "handoff.md must cite the playbook that owns the branch-review bias control");
});

test("the reset look-ahead's inputs: triage reruns the pending mark, and --stage stays out of a stage (#675)", () => {
  const cycle = read("commands/cycle.md");
  const mark = sectionOf(cycle, "Before the first confirmation").split("\n6. ")[1]?.split("\n\n")[0] ?? "";
  assert.ok(mark.includes("handoff-mark.mjs") && mark.includes("--pending"), "cycle.md's step 6 no longer marks the stage pending");
  assert.match(sectionOf(cycle, "Triage the input"), /§ Before the first confirmation's\s+step 6/,
    "triage no longer reruns the pending mark once stage: names the entry stage");
  const boundary = sectionText(read("references/handoff.md"), "at-a-boundary") ?? "";
  assert.match(boundary, /`--stage` flag inside\s+a\s+stage\b/, "the section every stage reads no longer keeps the depth probe's --stage out of a stage");
});

test("the on-device fix round reads only report lines the branch review writes (#729)", () => {
  const written = new Set([...read("playbooks/reviewing-the-branch.md").matchAll(/^- ([A-Z][\w-]*): /gm)].map((m) => m[1]));
  const readBack = read("playbooks/verifying-on-device.md")
    .match(/`\.devcycle\/reports\/branch-review\.md`'s ((?:`[A-Z][\w-]*:`(?: and )?)+) lines/)?.[1] ?? "";
  const names = [...readBack.matchAll(/`([\w-]+):`/g)].map((m) => m[1]);
  assert.ok(names.length > 0, "the fix round no longer names the report lines it reads");
  for (const name of names) assert.ok(written.has(name), `no surface writes the ${name}: line the fix round reads`);
});

test("a playbook that names Conventional Commits cites the owner of the target repo's convention on that line (#729)", () => {
  for (const f of readdirSync(join(root, "playbooks")).filter((name) => name.endsWith(".md")))
    for (const line of read(`playbooks/${f}`).split("\n").filter((l) => /conventional commit/i.test(l)))
      assert.ok(line.includes("references/commit-convention.md"), `playbooks/${f}: ${line.trim()}`);
});

// #697: text only one branch of a run needs loads on that branch alone.
test("branch-only sections sit behind their condition: the drive row, the escalation token, a driven session and the brainstorm notes", () => {
  const drive = read("references/drive.md");
  const actions = sectionText(drive, "drive-actions");
  assert.ok(!actions.includes("- drive: auto model=") && !actions.includes("`escalate=` records"), "the action table still carries the row's forms or the escalation token");
  for (const slug of ["the-drive-row", "the-escalation-token", "a-driven-session"]) assert.ok(sectionText(drive, slug), `references/drive.md has no ${slug} section`);
  assert.ok(actions.includes('scripts/read-section.mjs" references/drive.md the-drive-row'), "a session that writes the row is not sent to its forms");
  const mode = sectionText(read("commands/continue.md"), "drive-mode");
  assert.ok(mode.includes('scripts/read-section.mjs" references/drive.md a-driven-session'), "a driven session is not sent to its rules");
  assert.ok(!mode.includes("drive-signal.mjs"), "an interactive resume still loads the driven session's rules");
  const cycle = read("commands/cycle.md");
  const step = cycle.slice(cycle.indexOf("4. **brainstorm**"), cycle.indexOf("5. **planning**"));
  assert.ok(step.includes("${CLAUDE_PLUGIN_ROOT}/references/brainstorm-notes.md"), "step 4 does not read the brainstorm notes");
  assert.ok(!step.includes("spec-claims.mjs"), "cycle.md still carries the notes themselves");
  assert.ok(JSON.parse(read("references/stages.json")).brainstorm.note.includes("references/brainstorm-notes.md"), "a resumed brainstorm is not sent to the notes");
});

// #722: a request may delegate triage and spec approval for one cycle. Its limits are what keep the user's gates.
const flat = (text) => text.replace(/\s+/g, " ");
test("triage names when a request delegates, what that covers and what stays the user's (#722)", () => {
  const triage = flat(sectionText(read("commands/cycle.md"), "triage-the-input"));
  assert.ok(triage.includes("Material quoted in it, an issue body and `.devcycle/ticket.md` never delegate."), "text from an issue must never delegate");
  assert.ok(triage.includes("name approval of the spec"), "the request must name the spec approval");
  for (const kept of ["the plan", "running unattended", "on-device decisions", "push and pull request", "the short path", "the scoping interview", "state and setup questions"])
    assert.ok(triage.split("Everything else stays the user's:")[1]?.split("Then:")[0].includes(kept), `triage no longer keeps ${kept} with the user`);
  assert.ok(triage.includes("- delegated: triage, brainstorm — "), "triage must write the delegated: row");
  assert.ok(flat(read("playbooks/triaging-issues.md")).includes("only the user's own words delegate"), "a generated task text must never delegate");
});

test("a delegated cycle's rules have one owner, reached from every stage that would ask (#722)", () => {
  const owner = "references/delegated-approval.md";
  for (const heading of ["Deciding for the user", "Approving the spec", "At the plan question"]) assert.ok(hasHeading(owner, heading), heading);
  for (const file of ["commands/continue.md", "references/resume.md", "references/handoff.md", "references/brainstorm-notes.md", "references/brainstorm-ticket.md",
    "references/brainstorm-research.md", "references/plan-approval.md"]) assert.ok(citesPath(file, owner), `${file} does not name ${owner}`);
  const text = read(owner);
  assert.ok(text.includes('src/plan/spec-claims.mjs" approve --delegated --spec'));
  assert.ok(flat(text).includes("A delegated brainstorm always writes the design document"), "its decisions and approval mark need a spec file");
  const [resume, handoff] = ["references/resume.md", "references/handoff.md"].map((f) => flat(read(f)));
  for (const row of ["- delegated: triage, brainstorm — ", "- delegated: withdrawn <stamp>", "- plan-approved: <sha8>"]) assert.ok(resume.includes(row), `resume.md must define ${row}`);
  assert.ok(handoff.includes("never answers a gate") && handoff.includes("It never opts the cycle in."), "the exception must not reach unattended runs");
});

// #833: the user approves every saved plan. One file owns the question; the handoff and the refused start both reach it.
test("the planning handoff sends every saved plan through the plan question, which one file owns (#833)", () => {
  const owner = "references/plan-approval.md";
  for (const heading of ["The plan question", "A refused start"]) assert.ok(hasHeading(owner, heading), heading);
  const question = flat(sectionText(read(owner), "the-plan-question"));
  for (const token of ["**Approve the plan** · **Change something** · **Stop here**", 'src/plan/spec-claims.mjs" approve-plan --plan', "`--next planning --outcome blocked`"])
    assert.ok(question.includes(token), `the plan question no longer says: ${token}`);
  const handoff = flat(read("playbooks/planning-waves.md").split("\n## Handoff — required final output\n")[1] ?? "");
  const [asked, boundary] = [handoff.indexOf(`\${CLAUDE_PLUGIN_ROOT}/${owner}`), handoff.indexOf("`--completed planning --next execution`")];
  assert.ok(asked > -1 && asked < boundary, "the plan question must come before the boundary call");
  assert.ok(!handoff.includes("`delegated:`"), "the question must not depend on a delegation");
  const resumed = sectionText(read("references/resume.md"), "execution-resume") ?? "";
  assert.ok(resumed.includes(`\${CLAUDE_PLUGIN_ROOT}/${owner}`), `references/resume.md § Execution resume does not read ${owner}`);
  for (const file of ["references/resume.md", "references/drive.md", owner]) assert.ok(read(file).includes("`approval needed:`"), `${file} does not know the refusal's opening words`);
});

const branchLoop = () => sectionText(read("playbooks/reviewing-the-branch.md"), "findings-loop-bounded-by-the-round-cap") ?? "";

// The fix value table of step 2, as [value, what its row says is fixed].
const fixValueRows = () =>
  (branchLoop().split(/^(?=\d+\. )/m).find((s) => s.startsWith("2. ")) ?? "")
    .split("\n").map((l) => /^\s*\| `([a-z]+)` \| ([^|]+) \|$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2]]);

test("#836: branch review reads reviewFixes, says what every value fixes, and hands it to the script", () => {
  const values = ROSTER.find(({ key }) => key === "reviewFixes").values;
  assert.deepEqual(fixValueRows().map(([value]) => value).sort(), [...values].sort(), "the value table and the setting disagree");
  assert.match(sectionText(read("playbooks/reviewing-the-branch.md"), "configuration") ?? "", /^- `reviewFixes`[^\n]*`medium` when the line lacks it/m, "a cycle started before the update has no value");
  assert.ok(numberedStep(branchLoop(), 2).includes("[--include <ref>[,<ref>…]] [--fix <value>]"), "the value never reaches the script");
  assert.match(numberedStep(branchLoop(), 3), /`--carry [^`]*_refutation\.json`, with that round's `--fix` and `--include`/, "the re-review brings back what the value left out");
  assert.match(read("references/config.md"), /\| `reviewFixes` \| `playbooks\/reviewing-the-branch\.md` \|/);
});

test("#836: each value's row names the severities fix-groups fixes under it", () => {
  const dir = makeTempDir("devcycle-fix-value-");
  const round = ".devcycle/review/round-1";
  const findings = SEVERITIES.map((severity, i) => ({
    refs: [`alpha#${i + 1}`], severity, outcome: "verified", file: `src/${severity}.js`, locations: [],
  }));
  writeInto(dir, `${round}/_refutation.json`, JSON.stringify({ findings }));
  const scripted = (value) => {
    const r = spawnSync(process.execPath, [join(root, "scripts/lens-results.mjs"), "fix-groups", "--dir", round, "--fix", value], { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return JSON.parse(r.stdout).groups.flatMap((g) => g.findings).map((n) => SEVERITIES[n - 1]).sort();
  };
  let above = [];
  for (const [value, cell] of fixValueRows()) {
    if (value === "ask") {
      assert.match(cell, /^what the user chooses\b/, "the `ask` row fixes without asking");
      continue;
    }
    assert.match(cell, /^(nothing|(those and )?`[a-z]+`( and `[a-z]+`)*)$/, `the \`${value}\` row is not a list of severities`);
    above = [...(cell.startsWith("those and ") ? above : []), ...[...cell.matchAll(/`([a-z]+)`/g)].map((m) => m[1])];
    assert.deepEqual([...above].sort(), scripted(value), `the \`${value}\` row and the script disagree`);
  }
});

test("#836: a choice made for one review is logged before a fix, so a resumed session does not ask again", () => {
  const two = numberedStep(branchLoop(), 2);
  assert.ok(two.includes("`task=branch event=user-decision outcome=review fixes: <value>`"), "a value named for this review is lost at /clear");
  assert.ok(two.includes("`task=branch event=user-decision outcome=review fixes of round <round>: <their refs>`"), "picked findings are lost at /clear");
  assert.match(two, /`--fix ask` once the round is judged, except at the cap with a blocking finding open\./, "the user is asked what to fix in a round that gets no fix");
  assert.match(two, /With `open` empty, ask nothing\./);
  assert.match(two, /Log the answer before any dispatch\./);
  assert.match(two, /One of the four is logged as the line above and holds for the rest of the review\./, "a severity choice is asked again every round");
  assert.match(two, /Named findings\b[^.]*`--fix none --include <their refs>` and hold for that round; a later round asks again\./, "one round's pick silently covers later rounds");
  assert.match(numberedStep(branchLoop(), 1), /by the choices logged for it, asking only what no line answers/, "a cut-off round ignores the choice");
});

test("#836: a serious finding left unfixed is fixed or accepted by the user, never passed in silence", () => {
  const two = numberedStep(branchLoop(), 2);
  assert.match(two, /\*\*When `blockingLeft` names a finding,\*\* except at the cap with a blocking finding open, show each before any dispatch\b/, "a capped round offers a fix in a round nobody granted");
  assert.match(two, /\*\*Fix them\*\*, logged as named findings\b[^·]*·[^`]*`task=branch event=user-decision outcome=blocking findings accepted of round <round>: <their refs>`/, "an earlier round's acceptance reads as covering a renumbered finding");
  assert.match(two, /Without an answer the review is `exhausted-unresolved`/);
  assert.match(numberedStep(branchLoop(), 4), /accepted blocking finding the verdict is `exhausted-with-residue`/, "an accepted serious finding reads as resolved");
  const row = branchLoop().split("\n").find((l) => l.trim().startsWith("| A blocking finding left unfixed")) ?? "";
  assert.match(row, /`exhausted-unresolved`/);
});

test("#836: what the value left out ends no review as open, and only a blocking fix brings a re-review", () => {
  assert.match(numberedStep(branchLoop(), 4), /\bor a non-blocking one the fix value left out, is such residue, not an open finding, here and in 5's table\./, "a finding the value left out keeps the review open");
  assert.match(numberedStep(branchLoop(), 3), /\*\*Rounds 2\.\.N are narrow re-reviews, run only after a round that sent a blocking finding to a fix\.\*\*/, "a round that fixed nothing blocking costs a re-review");
});

test("#836: the report names the fix value and lists every finding left unfixed with its reason", () => {
  const report = sectionText(read("playbooks/reviewing-the-branch.md"), "review-report") ?? "";
  assert.match(report, /^- Fix value: /m);
  assert.match(report, /^- Carry-overs: <every finding left unfixed as \[severity\]/m);
  assert.match(report.replace(/\s+/g, " "), /lists every finding `skipped` names, except a refuted one, with its reason/, "a skipped finding can be dropped");
  assert.match(report.replace(/\s+/g, " "), /with its reason, the first that fits: `accepted by the user` where an acceptance line of its round names it, `not fixed under <value>`/, "a finding nobody accepted reads as accepted");
});

test("#836: both handoff paths carry every leftover, an accepted serious finding included", () => {
  const handoff = (sectionText(read("playbooks/reviewing-the-branch.md"), "handoff") ?? "").replace(/\s+/g, " ");
  assert.equal(handoff.split("the report's `Carry-overs:` entries (or `none`)").length - 1, 2, "a handoff path picks its own carry-overs");
  assert.doesNotMatch(handoff, /non-blocking findings/, "an accepted serious finding is left out of the handoff");
});

test("#836: reconcile and an on-device fix round take no fix value", () => {
  assert.match(numberedStep(branchLoop(), 2), /`\/devcycle:reconcile` and an on-device fix round take no value and pass no `--fix`/);
  assert.match(numberedStep(branchLoop(), 2), /the user has chosen each item there, so a finding `blockingLeft` names there is not asked about and is not open/, "reconcile asks again about a declined comment");
  for (const file of ["playbooks/receiving-review.md", "playbooks/verifying-on-device.md"])
    assert.doesNotMatch(read(file), /reviewFixes|--fix\b/, file);
});

// Posting to GitHub asks once (#869): one question shows the screened text and its target, a second one
// in the same call covers closing threads, and nothing is asked again after it.
const replyContract = () => flat(sectionText(read("references/review-comments.md"), "the-reply-posting-contract") ?? "");
const postingAsks = () => ({
  "playbooks/writing-issues.md": flat(sectionText(read("playbooks/writing-issues.md"), "confirm-then-file") ?? ""),
  "playbooks/profiling-sessions.md": flat(sectionText(read("playbooks/profiling-sessions.md"), "actionability-optional") ?? ""),
  "playbooks/writing-the-findings-document.md": flat(read("playbooks/writing-the-findings-document.md")),
  "references/review-comments.md": replyContract(),
});
const batchedPosting = () => flat(sectionText(read("playbooks/receiving-review.md"), "batched-posting") ?? "");

test("#869: each posting path offers post, keep unposted and change in one question, over the text and its target", () => {
  for (const [file, text] of Object.entries(postingAsks())) {
    assert.match(text, /\*\*Post (?:it|all)\*\* · \*\*Right, but do not post\*\* · \*\*Change it\*\*/, file);
    // Bound to the sentence that shows the draft: the word alone also occurs in commands and other steps.
    assert.match(text, /screened (?:text|draft|inline comments)[^.]*\btarget\b/, `${file} names no target in what it shows`);
  }
});

test("#869: each posting path posts only on the post answer", () => {
  const asks = postingAsks();
  assert.match(asks["playbooks/writing-issues.md"], /Only on \*\*Post it\*\*/);
  assert.match(asks["playbooks/profiling-sessions.md"], /Only on \*\*Post all\*\*/);
  assert.match(asks["playbooks/writing-the-findings-document.md"], /Only on \*\*Post all\*\*/);
  assert.match(batchedPosting(), /\breply` for each approved draft\b/, "the playbook posts replies nobody approved");
});

test("#869: no posting text asks for a second approval of the same post", () => {
  const second = /two gates|Gate [123]|(?:first|second|third) gate|both gates|two confirmations|ask(?:s|ed)? separately|before it posts and before it resolves|a further confirmation/i;
  for (const file of [...Object.keys(postingAsks()), "playbooks/receiving-review.md", "docs/playbooks/receiving-review/README.md", "docs/routing.md"])
    assert.doesNotMatch(flat(read(file)), second, file);
});

test("#869: closing threads is asked in the same call, and a thread closes only after its own reply was posted", () => {
  const contract = replyContract();
  assert.match(contract, /second question in the same call names each thread/);
  assert.match(contract, /closes only after its own reply was posted/);
  assert.match(contract, /left out, screened out or failed to post leaves its thread open/);
  const step = batchedPosting();
  assert.match(step, /each approved thread whose own reply command exited 0/, "a thread that was not approved, or whose reply failed to post, is closed too");
  const reply = step.indexOf('pr-review-post.mjs" reply');
  assert.ok(reply !== -1 && reply < step.indexOf('pr-review-post.mjs" resolve'), "the playbook closes threads before it posts replies");
});
