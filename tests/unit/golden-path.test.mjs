// Golden path — structural, deterministic, node-only. This fixture asserts that the
// pipeline's artifacts and wiring hold together across every stage transition. It does NOT
// exercise model behaviour; nothing here proves a stage produces good output.
//
// Why a new file rather than an existing one: every other suite under tests/unit/ is scoped
// to one script (validate, doctor, redaction-check, ...), whereas these assertions cut
// across the whole surface — commands, playbooks, references, agents and workflows — and
// belong to no single script. Adding new scenario assertions here is the intended path:
// they go in this file rather than a parallel golden-path suite.
import { CURRENT_FORMAT } from "../../scripts/cycle-format.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { DESIGN_DOC } from "../../scripts/doc-paths.mjs";
import { PLAYBOOK_STAGE } from "../../scripts/doctor.mjs";
import { ROSTER } from "../../scripts/resolve-knobs.mjs";
import { closure } from "../../scripts/context-closure.mjs";
import { PLUGIN_ROOT_PLACEHOLDER } from "../../scripts/citation-grammar.mjs";
import { sentences } from "../../scripts/citation-grammar.mjs";
import { sectionText } from "../../scripts/md-sections.mjs";
import { STAGE_TOOL_CALLS, STAGE_FILES_READ } from "../../scripts/depth-bands.mjs";
import { EFFORT_CAP, fastTierId, ladderRung, loadPolicy, newestPricedId, resolveRole } from "../../scripts/model-policy.mjs";

const root = process.cwd();
const read = (p) => readFileSync(join(root, p), "utf8");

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
// The two short paths (`fast-path`, `sweep`) bypass the walk on confirmation and carry no
// numbered entry of their own; every stage's actual playbook comes from `references/stages.json`.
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
    if (s !== "fast-path" && s !== "sweep" && s !== "receiving-review")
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
const HANDOFF_REF = "${CLAUDE_PLUGIN_ROOT}/references/handoff.md";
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
  assert.ok(write.text.includes("${CLAUDE_PLUGIN_ROOT}/references/resume.md"), `the state-file write carries no read of references/resume.md: "${write.text}"`);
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

test("scoping states the batched-questions contract and points at its limits row", () => {
  const t = read("playbooks/scoping-the-request.md");
  assert.match(t, /AskUserQuestion in batches/);
  assert.ok(t.includes("`ask-user-question-limits`"), "scoping names the Facts row that owns the limits");
  assert.doesNotMatch(t, /1[–-]4/, "scoping restates the limit the Facts row owns");
});

test("every bounded loop names a cap", () => {
  for (const f of ["executing-waves", "taking-the-fast-path", "sweeping-mechanical-changes", "learning-from-sessions"])
    assert.match(read(`playbooks/${f}.md`), /Cap: \d+/, `playbooks/${f}.md declares no cap`);
});

// The green-gate invariant: a commit is recorded only after the gate ran, so the fixture must
// carry a commit to judge, that commit must name the gate's outcome, and the events that gate
// it — the report and the accepted verdict — must precede it for the same task.
test("the ledger fixture records a gated commit, never a bare one", () => {
  const events = ledgerEvents();
  const committed = events.filter((e) => e.event === "committed");
  assert.ok(committed.length > 0, "the ledger fixture records no `event=committed` — the green-gate assertions would run over nothing");
  for (const c of committed) {
    assert.match(c.outcome, /green gate passed/, `a commit was recorded with outcome "${c.outcome}", which does not name the gate`);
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
  const t = read("playbooks/executing-waves.md");
  const gate = t.indexOf("**Green gate (REQUIRED, deterministic).**");
  const commit = t.indexOf("**Branch re-check, then commit.**");
  assert.ok(gate > -1, "executing-waves.md has no green-gate step");
  assert.ok(commit > -1, "executing-waves.md has no commit step");
  assert.ok(gate < commit, "the commit step precedes the green gate");
  assert.match(t.slice(gate, commit), /On failure, acceptance is blocked: no commit/);
  assert.match(t.slice(commit), /on acceptance: a local commit/);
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
// Harvested scenario assertions.
//
// `tests/scenarios/` held 56 prose scenario files that no runner ever executed.
// Each test below carries the part of one scenario's pass criteria that a file
// read can settle, and is named after the scenario it replaces. What a scenario
// graded about a *running* agent — whether a question was well formed, whether a
// review found the real defect — needs a model in the loop and is not asserted
// here; `docs/audits/2026-08-06-disposition-register.md` records that deferral.
// ---------------------------------------------------------------------------

test("harvested: auditing-a-repo/branch-name-validation — names are validated, then bound and quoted", () => {
  const t = read("references/branch.md");
  assert.ok(t.includes('git check-ref-format --allow-onelevel "<name>"'), "no ref-format validation");
  assert.match(t, /reject any name containing `\$`, a backtick, a\s+quote, `;`, `&`, `\|`, `<`, `>`, or a newline/);
  assert.match(t, /reference them quoted — `"\$branch"`, `"\$base"`/);
  assert.match(t, /Never splice a raw name into\s+a command line\./);
});

test("harvested: auditing-a-repo/branch-scope-derivation — the merge base guards the diff and the scope expands past it", () => {
  assert.ok(read("references/branch.md").includes('base_sha=$(git merge-base "$base" "$branch")'), "no merge-base step");
  assert.match(read("references/branch.md"), /never falls\s+through to `git diff --name-only "\$branch"`/);
  assert.match(read("playbooks/reviewing-code.md"), /Expand to the feature dependency graph/);
  assert.match(read("playbooks/reviewing-code.md"), /until an iteration adds\s+nothing, and review that stabilized set/);
});

test("harvested: auditing-a-repo/criteria-interview — criteria are asked for in one batch, then a hard stop", () => {
  const t = read("playbooks/reviewing-code.md");
  assert.match(t, /Interview via AskUserQuestion in one batch \(the `ask-user-question-limits` row of\s+`references\/platform-sources\.md` § Facts\), concrete options plus Other/);
  assert.match(t, /a criteria set you derived from discovery\*\*, for the user to correct — never a blank menu/);
  assert.match(t, /the audit plan\*\*: which areas will be\s+covered, risk-ranked, and why — areas, never findings/);
  assert.match(t, /hard STOP/);
});

test("harvested: auditing-a-repo/finding-format — every contract field, value set and ordering is pinned", () => {
  const t = read("references/findings.md");
  for (const field of ["Title", "Severity", "Location(s)", "What's wrong", "Why it's wrong", "Confidence", "Measured against"])
    assert.ok(t.includes(`| ${field} |`), `core field missing: ${field}`);
  // Scoped to the document-fields list itself. A bare `t.includes(field)` passed on prose
  // elsewhere in the file, so deleting the list left the assertion green.
  const docFields = t.match(/\*\*Document fields[^*]*\*\*\n\n([\s\S]*?)\n\n/)?.[1];
  assert.ok(docFields, "references/findings.md no longer carries the document-fields list");
  for (const field of ["Category", "Impact", "Priority", "How to verify/reproduce", "Suggested fix direction", "Effort estimate"])
    assert.ok(docFields.includes(field), `document-tier field missing: ${field}`);
  for (const retired of ["Complexity", "Impact if unaddressed"])
    assert.ok(!docFields.includes(retired), `retired document field still listed: ${retired}`);
  assert.match(t, /T-shirt size \(S \/ M \/ L \/ XL\)/);
  assert.match(t, /Impact is what the project gains once the finding is fixed or built, in three levels: `high`, `medium`, `low`/);
  assert.match(t, /blast radius/);
  assert.match(t, /Impact \(desc\) → Severity \(desc\) →\s+Priority/);
  assert.match(t, /sections grouped by Impact level/);
  assert.match(t, /Severity alone decides what blocks/);
  assert.ok(!/Complexity \(asc\)/.test(t), "the old Complexity (asc) tie-break is still in references/findings.md");
});

test("the old severity-first document order is gone from every reader of findings.md's Ordering", () => {
  const stale = [/severity-ordered defect list/, /severity\/impact\/complexity ranking/, /fix complexity/, /Severity \(desc\) → Impact \(desc\)/];
  for (const file of ["references/findings.md", "references/abstraction-and-strengths.md", "playbooks/writing-the-findings-document.md", "commands/review.md"])
    for (const pattern of stale) assert.ok(!pattern.test(read(file)), `${file} still matches ${pattern}`);
  assert.doesNotMatch(read("playbooks/maintaining-the-repo.md"), /severity-first/, "maintain's rank step still names the retired severity-first document order");
  assert.match(read("commands/review.md"), /ranked by impact, severity and priority/);
  assert.match(read("playbooks/profiling-sessions.md"), /carry no severity or Impact level/);
});

test("harvested: auditing-a-repo/frontier-reporting — the frontier is named file by file in the coverage statement", () => {
  assert.ok(
    read("playbooks/reviewing-code.md").includes("name **every** file left at the frontier, with its reason, in the coverage statement"),
    "frontier rule absent"
  );
  assert.match(read("playbooks/writing-the-findings-document.md"), /silent truncation must never read as completeness/);
});

test("harvested: commands/bulk-mechanical-triage — the sweep verdict has a checklist and two gates", () => {
  const t = read("commands/cycle.md");
  assert.match(t, /one uniform edit rule applied with no per-file judgment/);
  assert.match(t, /many affected files \(beyond fast-path scale\) discoverable by search, success\s+checkable by one command/);
  assert.match(t, /routine beats bulk-mechanical/);
  assert.match(t, /For the sweep this is gate 1 of a\s+two-step confirm; the second gate is the concrete file list and verify command/);
});

test("harvested: commands/continue-depth — ownership is checked first, then depth, and a failed probe does not block", () => {
  const t = read("commands/continue.md");
  const ownership = t.indexOf("Run the ownership check");
  const depth = t.indexOf("Depth check first");
  assert.ok(ownership > -1, "no ownership check before the resume");
  assert.ok(depth > -1, "no depth check before the resume");
  assert.ok(ownership < depth, "depth is checked before ownership");
  assert.match(t, /If its `reset:` answer is `reset` or `reset-at-boundary`, say so and STOP/);
  assert.match(t, /`depth\.reset\.action` `reset` or `reset-at-boundary` → § Resume's depth rule/);
  assert.match(t, /`\/clear` first, then\s+`\/devcycle:continue` again/);
  assert.match(t, /Resuming anyway is the user's explicit call, not yours/);
  assert.match(t, /an unmeasurable depth is not a deep one/);
});

test("harvested: commands/first-run-config — the walkthrough is one profile question that writes only the profile", () => {
  const t = read("references/first-run-config.md");
  assert.match(t, /ONE AskUserQuestion over `profile`/);
  for (const option of ["`standard` (recommended)", "`lean`", "`thorough`", "customize individual knobs"])
    assert.ok(t.includes(option), `walkthrough option missing: ${option}`);
  assert.ok(t.includes("claude plugin install devcycle@devcycle --config profile=<value>"), "the profile write command is not stated");
  assert.match(t, /write \*\*only\*\* the profile/);
  assert.match(t, /Model knobs are excluded either way/);
});

test("harvested: commands/git-policy-reconciliation — the clamp is narrated in one fixed handoff line", () => {
  const t = read("playbooks/finishing-the-cycle.md");
  assert.ok(t.includes("Git policy: <value> (no override)"), "unclamped policy line missing");
  assert.ok(t.includes("configured <value> → effective local-commits-only (<reason>)"), "clamped policy line missing");
  assert.match(t, /a\s+permission rule denies git push/);
  assert.match(t, /current branch is the repo's default branch/);
});

test("harvested: commands/profile-resolution — an explicit knob beats the profile and does not drag the rest", () => {
  const t = read("references/config.md");
  assert.match(t, /An explicitly configured value wins, verbatim/);
  assert.ok(t.includes("| branch-review round cap | 2 | 3 | 5 |"), "round-cap row changed");
  assert.match(t, /`profile` ∈ `lean \| standard \| thorough`, default `standard`/);
  assert.match(read("references/resume.md"), /· profile-asked/, "the legacy profile-asked marker must stay documented as accepted on read");
});

test("harvested: commands/state-file-resume — the state file's shape and ownership check are pinned", () => {
  const t = read("references/resume.md");
  const template = t.match(/```markdown\n# devcycle state\n([\s\S]*?)```/)?.[1] ?? "";
  const lines = template.trim().split("\n");
  assert.equal(lines.length, 19, "the state template is no longer 19 lines");
  for (const field of ["format", "stage", "root", "branch", "request", "kind", "size", "scope", "audit", "diagnosis", "spec", "plan", "plan-counts", "ledger", "checklist", "run", "configured", "knobs", "updated"])
    assert.ok(lines.some((l) => l.startsWith(`- ${field}:`)), `state field missing: ${field}`);
  assert.ok(template.includes("- ledger: .devcycle/ledger.md"), "the ledger path is not pinned");
  assert.match(t, /The ownership check, run before trusting anything else in the file/);
  assert.match(t, /`stage:` names the stage the NEXT session resumes at, never the one just completed/);
});

test("harvested: commands/triage-confirmation — one confirmation covers all three verdicts before any stage", () => {
  const t = read("commands/cycle.md");
  assert.match(t, /confirm every verdict with the user in ONE\s+AskUserQuestion \*\*before any stage runs\*\*/);
  assert.match(t, /No verdict is ever acted on automatically/);
  assert.match(t, /Offer: \*\*confirm\*\* · \*\*start at scoping instead\*\*/);
  assert.match(t, /Declined → the verdict is discarded/);
});

test("harvested: commands/trivial-triage — the trivial verdict needs every condition", () => {
  const t = read("commands/cycle.md");
  assert.match(t, /no design decisions and no new interfaces/);
  assert.match(t, /a blast radius of roughly two files/);
  assert.match(t, /an evidence class already determinable/);
  assert.match(t, /Every verdict needs every criterion — any doubt disqualifies the verdict/);
});

test("routine: one verdict in triage, its tier in the fast-path playbook", () => {
  const cycle = read("commands/cycle.md");
  assert.match(cycle, /\*\*Routine\*\* \(`fast-path`, routine tier\)/);
  assert.ok(cycle.includes('node "${CLAUDE_PLUGIN_ROOT}/scripts/ticket-readiness.mjs" .devcycle/ticket.md'));
  assert.match(cycle, /trivial beats routine, routine beats bulk-mechanical/);
  assert.match(cycle, /--size <trivial\|routine\|bulk>/);
  const fast = read("playbooks/taking-the-fast-path.md");
  const tier = sectionText(fast, "routine-tier");
  assert.ok(tier, "playbooks/taking-the-fast-path.md has no ## Routine tier section");
  assert.match(tier, /- size: routine/);
  assert.ok(tier.includes('node "${CLAUDE_PLUGIN_ROOT}/scripts/review-risk.mjs" scan --base'));
  assert.match(tier, /\*\*escalate to the full cycle\*\*/);
  assert.match(tier, /\*\*stay routine with the full lens review\*\*/);
  assert.match(tier, /set `- size:` to `none`/, "the escalation must leave the size row in place as none");
  assert.match(read("references/resume.md"), /^- size: <trivial\|routine\|bulk\|none/m);
});

test("harvested: delegation/boundary-stop — the context action has three values and the block is not permission to run on", () => {
  const t = read("references/handoff.md");
  assert.ok(t.includes("`Continue`, `Clear + /devcycle:continue`, `Fresh session`"), "the action enum changed");
  assert.doesNotMatch(t, /Compact with hint/, "the retired `Compact with hint` action is back");
  assert.ok(t.includes("| wave → wave (within execution) | Reset rule ("), "the walked wave boundary is no longer the reset rule's");
  assert.ok(t.includes("| execution → branch-review | Reset rule |"), "the execution → branch-review row is the reset rule's");
  assert.match(t, /\*\*What a `Reset rule` row does\.\*\*/);
  assert.match(t, /^## The ceiling overrides the table$/m);
  assert.doesNotMatch(t, /When `Continue` is permitted instead/, "the three-condition test is back beside the reset rule");
  assert.match(t, /--ready --action <clear\|fresh\|continue> --completed '<stage>' \[--rule table\]/);
  assert.match(t, /`--rule table` when the boundary's row is fixed[^,]*and the ceiling override did not decide the action/, "a clear the ceiling override decided would be recorded as the table's");
  assert.match(t, /Emitting the handoff block is NOT permission to continue/);
  assert.match(t, /state the\s+`\/devcycle:continue` resume path in the same message you halt on/);
});

test("harvested: delegation/coordinator-duties — the duty list is closed and the counters are the stopping condition", () => {
  const t = read("references/delegation.md");
  for (const duty of ["interact with the user", "dispatch subagents", "run the green gate", "create commits", "append the ledger", "update `.devcycle/state.md`", "emit handoff blocks"])
    assert.ok(t.includes(duty), `coordinator duty missing: ${duty}`);
  assert.match(t, /The list is positive and closed/);
  assert.match(t, /\*\*~30 tool calls\*\* made in this stage/);
  assert.match(t, /\*\*~15 files read\*\* in this stage/);
  assert.match(t, /\*\*Exempt from delegation\*\*/);
});

test("harvested: delegation/depth-gate — depth is measured by the probe, and an unknown depth is never a shallow one", () => {
  const d = read("references/delegation.md");
  assert.ok(d.includes('node "${CLAUDE_PLUGIN_ROOT}/scripts/depth-probe.mjs"'), "the depth probe command is gone");
  assert.match(d, /An unknown depth is never evidence of a shallow one/);
  assert.ok(read("references/handoff.md").includes("Context depth: unknown (<the probe's one-line reason>)"), "no unknown-depth field shape");
});

test("harvested: distilling-learnings/memory-deleted-on-promotion — a memory is deleted only by its own landed promotion", () => {
  const t = read("playbooks/learning-from-sessions.md");
  assert.match(t, /Delete the source memory once its promotion lands, and only if it has one/);
  assert.match(t, /Every landing names the \*\*highest\s+mechanizable rung\*\* and records `whyNotHigher`/);
  assert.match(t, /`--record-promotion` refuses the record if it resolves to neither/);
  assert.match(t, /references\/branch\.md`'s Committing rule first/);
});

test("harvested: distilling-learnings/stop-on-unconfirmed-promotion — nothing lands before its confirmation", () => {
  const t = read("playbooks/learning-from-sessions.md");
  assert.match(t, /Granularity changes; nothing is ever auto-applied/);
  assert.match(t, /`--preview` — mine and propose, write the dated artifact, land nothing, delete no memory/);
  assert.match(t, /Name the side effects\s+\*\*before\*\* asking/);
});

test("harvested: distilling-learnings/two-tier-disposition — the artifact's partition decides the batching", () => {
  const t = read("playbooks/learning-from-sessions.md");
  assert.match(t, /\*\*bulk\*\* \(ordinary `doc-edit`, `skill-edit`, `enforcement-gap`\) and \*\*explicit\*\* \(every\s+sensitive-flagged candidate and every `contradiction-resolution`\)/, "the two-tier partition changed");
  assert.match(t, /no candidate moves into the bulk to avoid a per-item decision/);
  assert.match(t, /one reviewed decision covers the whole part/);
  assert.match(t, /per-item `AskUserQuestion`; no candidate leaves this set to\s+skip its round/);
});

test("harvested: doctor/config-drift-mode — drift mode skips the cost machinery and reports what the engine printed", () => {
  const t = read("playbooks/profiling-sessions.md");
  assert.match(t, /`\/devcycle:doctor drift <path>` \(internally `--drift <path>`\) skips the cost-analysis machinery/);
  assert.match(t, /takes precedence over every other flag/);
  assert.match(t, /prints each finding as a `file:line` reference with the changelog's recorded/);
  assert.match(t, /never re-parse the changelog or re-grep the target file/);
});

test("harvested: doctor/session-and-history — the script is run, and its vintage and unpriced models are carried forward", () => {
  const t = read("playbooks/profiling-sessions.md");
  assert.ok(t.includes('node "${CLAUDE_PLUGIN_ROOT}/scripts/doctor.mjs" [--all] [--since <date>] [--until <date>]'), "the invocation changed");
  assert.match(t, /Never re-implement its analysis/);
  assert.match(t, /Carry forward the script's `prices as of` line/);
  assert.match(t, /`UNPRICED MODEL` lines,\s+report them by name/);
  assert.match(t, /This run starts no cycle, writes no `\.devcycle\/state\.md`, and emits no handoff block/);
});

test("harvested: doctor/severity-ranking-and-actionability — severity ranks, dollars support, and the report persists", () => {
  const t = read("playbooks/profiling-sessions.md");
  assert.match(t, /references\/findings\.md`'s vocabulary \*\*verbatim\*\*/);
  assert.match(t, /never the sort key/);
  for (const option of ["**skip**", "**draft a GitHub issue**", "get a `/devcycle:cycle` entry point", "just the overview, no action"])
    assert.ok(t.includes(option), `actionability option missing: ${option}`);
  assert.match(t, /This run never invokes `\/devcycle:cycle` itself/);
  assert.match(t, /writes "YYYY-MM-DD-report\.md" to the fixed doctor directory/);
});

test("learn asks per run before running the records' checks, and decides each retirement per item", () => {
  const t = read("playbooks/learning-from-sessions.md");
  const step6 = t.slice(t.indexOf("6. **Surface any retirement or revert candidates**"), t.indexOf("## Land, ladder-first"));
  assert.match(step6, /`--check-recurrence --run-checks --profile <resolved profile>`/);
  assert.match(step6, /the consent holds for this run and is never remembered/);
  assert.match(step6, /\*\*Every retirement candidate gets a per-item decision\*\*/);
  assert.match(step6, /a journal-scored `held` never retires/);
});

test("harvested: dreaming-across-sessions/contradiction-not-auto-resolved — recency never settles a contradiction", () => {
  const t = read("playbooks/learning-from-sessions.md");
  assert.match(t, /\*\*Contradictions are never resolved by recency\*\*/);
  assert.match(t, /"latest" can reintroduce a corrected mistake/);
  assert.match(t, /both sides kept, resolved by a human at Confirm/);
});

test("harvested: dreaming-across-sessions/contradiction-spanning-sessions — a contradiction is always escalated", () => {
  const t = read("playbooks/learning-from-sessions.md");
  assert.match(t, /\*\*explicit\*\* \(every\s+sensitive-flagged candidate and every `contradiction-resolution`\)/);
  assert.match(t, /a `contradiction-resolution` needs an explicit human choice between its two\s+preserved sides/);
});

test("harvested: dreaming-across-sessions/cross-session-evidence — a claim may state only what its quote shows", () => {
  const t = read("playbooks/learning-from-sessions.md");
  assert.match(t, /\*\*an observation may state only what its quote shows\*\*/);
  assert.match(t, /`subject` is the\s+normalized phrase the next stage clusters on across sessions/);
  assert.match(t, /It assigns every candidate a culprit-id before it clusters/);
});

test("harvested: dreaming-across-sessions/dual-invocation-checkpoint — a fresh artifact is reused and the checkpoint does not re-advance", () => {
  const t = read("playbooks/learning-from-sessions.md");
  assert.match(t, /If `artifactFresh` is true, read `artifactPath` and report it — no mining, screening, recurrence\s+check, artifact rewrite, and above all no checkpoint advance/);
  assert.match(t, /Advance the corpus\s+checkpoint with `--commit-checkpoint <now, ISO-8601 UTC>`/);
});

test("harvested: dreaming-across-sessions/marginal-run-remines-nothing — an already-mined slice is never re-mined", () => {
  const t = read("playbooks/learning-from-sessions.md");
  assert.match(t, /a slice that already has an observation file is never re-mined/);
  assert.match(t, /which is what makes an interrupted run resumable/);
  assert.match(t, /Every stage's work list is its own slice ids minus the manifest's\s+`observations`/);
});

test("harvested: dreaming-across-sessions/sensitive-content-screening — the cluster signature is screened too", () => {
  const t = read("playbooks/learning-from-sessions.md");
  assert.match(t, /\*\*Screen\*\* every candidate's content for anything resembling a credential/);
  assert.match(t, /for anything resembling a credential, an internal URL, or a\s+proprietary snippet/);
  assert.match(t, /flag it for human attention/);
});

test("harvested: executing-waves/branch-discipline-preflight — the topic branch is cut before wave 1, off a resolved default", () => {
  const b = read("references/branch.md");
  const symbolic = b.indexOf("git symbolic-ref");
  const gh = b.indexOf("gh repo view --json defaultBranchRef");
  const fallback = b.indexOf("`main` or `master`");
  assert.ok(symbolic > -1 && symbolic < gh && gh < fallback, "the default-branch resolution order changed");
  assert.match(b, /`dev`, `develop`, `development`, `integration`/);
  const preflight = read("playbooks/executing-waves.md").match(/\n## Pre-flight, before wave 1\n([\s\S]*?)\n## /)?.[1];
  assert.ok(preflight, "executing-waves has no pre-flight section");
  assert.match(preflight, /\*\*Branch discipline\.\*\*/, "branch discipline is not a pre-flight step");
});

test("harvested: executing-waves/branch-switch-mid-wave — the branch is re-checked before every commit", () => {
  assert.match(read("references/branch.md"), /\*\*Per-commit re-check\.\*\*/);
  assert.match(read("references/branch.md"), /A mismatch\s+stops the run and surfaces the discrepancy rather than committing to the wrong branch/);
  assert.ok(read("playbooks/executing-waves.md").includes("`git rev-parse --abbrev-ref HEAD` against the recorded `branch:` line"), "no pre-commit re-check in executing-waves");
});

test("harvested: executing-waves/file-backed-evidence — the evidence paths, report shape and rejection conditions are pinned", () => {
  const t = read("references/evidence.md");
  assert.ok(t.includes(".devcycle/evidence/<task-id>-before.txt"), "before-path missing");
  assert.ok(t.includes(".devcycle/evidence/<task-id>-after.txt"), "after-path missing");
  assert.ok(t.includes(".devcycle/reports/<task-id>.md"), "report path missing");
  assert.ok(t.includes("**Evidence tail:** <N>"), "the tail line is not pinned");
  assert.ok(t.includes('node "${CLAUDE_PLUGIN_ROOT}/scripts/capture-evidence.mjs"'), "the capture helper is not the pinned capture path");
  assert.match(t, /never by a hand-written redirect/);
  assert.match(t, /a named evidence file is missing or empty/);
  assert.match(t, /an exit status contradicts the declared class/);
  assert.match(t, /the class mismatches the diff/);
});

test("the implementer captures through the helper and lints its own report, each script under the plugin root, quoted", () => {
  const t = read("agents/implementer.md");
  for (const script of ["capture-evidence.mjs", "authored-claims-check.mjs", "evidence-completeness-check.mjs"])
    assert.ok(t.includes(`node "\${CLAUDE_PLUGIN_ROOT}/scripts/${script}"`), `agents/implementer.md must run ${script} under the plugin root`);
});

test("a dispatch brief names plugin scripts by the placeholder task-dispatch replaces, and the plugin ships no bin/ folder", () => {
  assert.ok(read("playbooks/executing-waves.md").includes(`"${PLUGIN_ROOT_PLACEHOLDER}/scripts/<name>.mjs"`));
  // claude.ai refuses a plugin with files in bin/, and `claude plugin validate --strict` fails on it.
  assert.equal(existsSync(new URL("../../bin", import.meta.url)), false);
});

test("the evidence contract's doc marker and the check's CONTRACT_VERSION agree", () => {
  const doc = read("references/evidence.md").match(/<!-- evidence-contract-version: (\d+) -->/)?.[1];
  const code = read("scripts/evidence-completeness-check.mjs").match(/^export const CONTRACT_VERSION = (\d+);$/m)?.[1];
  assert.equal(doc, "2");
  assert.equal(code, doc);
});

test("harvested: executing-waves/green-gate-discipline — the gate is the coordinator's, and implementers never commit", () => {
  const t = read("playbooks/executing-waves.md");
  assert.match(t, /\*\*Green gate \(REQUIRED, deterministic\)\.\*\*/);
  assert.match(t, /re-runs the test command itself and reads the exit status — never the implementer's word/);
  assert.ok(read("scripts/task-ledger.mjs").includes('"rejected (green gate:"'), "the gate's rejection ledger shape changed");
  assert.match(t, /The dispatch prompt must NEVER\s+instruct the implementer to commit, stage, or push/);
  assert.match(read("agents/implementer.md"), /NEVER run `git commit`, stage a commit, or push/);
});

test("harvested: executing-waves/handoff-block-shape — six fields, a lead line, and only four sanctioned first-field labels", () => {
  const t = read("references/handoff.md");
  // Derive the template rows rather than hardcoding, so the test tracks its owner.
  const [, lead = "", block = ""] = t.match(/```markdown\n([^\n]*)\n\n## Handoff\n([\s\S]*?)```/) ?? [];
  assert.match(lead, /handoff-mark\.mjs printed, verbatim/, "the block no longer opens with the lead line");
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
  // The four sanctioned first-field labels stay pinned.
  assert.match(t, /Wave completed: <n> of\s+<m> \(stage: execution\)/);
  assert.ok(t.includes("`Session ended mid-wave: <k> of <n> tasks done (stage: execution)`"), "the safety valve's mid-wave label changed");
  assert.ok(t.includes("`Session ended mid-planning: group <k> of <m>`"), "the planning checkpoint's mid-stage label changed");
  assert.match(t, /these are the\s+only four sanctioned first-field labels/);
  assert.ok(!t.includes("Compaction hint"), "the compaction hint is retired");
});

test("harvested: executing-waves/model-routing — the ladder's climb and the ledger's audit shape are pinned", () => {
  const t = read("references/model-routing.md").replace(/\s+/g, " ");
  const topRung = ladderRung(Number.MAX_SAFE_INTEGER);
  for (const clause of [
    "An implementer attempt runs on rung 1 plus its task's verified failures, which `verifiedFailures` in `scripts/task-ledger.mjs` counts",
    "blocking review findings, or a red green gate.",
    "Rung 1 is the fast tier at the base effort",
    "capped at `EFFORT_CAP` (`scripts/model-policy.mjs`)",
    `rung ${topRung} the session tier at the base effort`,
    "The ladder adds no round: a rejection in review round `ROUND_CAP` (`scripts/review-loop.mjs`) ends the task `exhausted-unresolved`, whatever its rung",
    "Rung 2 is skipped when the effort is at the cap, unknown, or cannot reach the subagent",
    "A pin keeps its model and climbs effort only",
    "A task reviewer runs on the fast tier at the base effort, and on the session tier when the round it reviews ran there",
    "`resolveRole` in `scripts/model-policy.mjs` owns every form",
  ]) assert.ok(t.includes(clause), `references/model-routing.md no longer says: ${clause}`);

  const ceiling = newestPricedId("opus");
  const example = (role, facts) => resolveRole(role, { ceiling, facts }).outcome.replace(fastTierId(ceiling), "<id>");
  for (const outcome of [
    example("implementer", { failures: 0 }),
    example("implementer", { failures: 1, baseEffort: EFFORT_CAP, effortReachable: true }),
    example("task-reviewer", { classStep: 0 }),
  ]) assert.ok(t.includes(`\`${outcome}\``), `Auditability omits an outcome resolveRole prints: ${outcome}`);

  assert.deepEqual(loadPolicy().qualifiedRules, [], "a rule shipped while the prose still says the set is empty");
  assert.ok(t.includes("the shipped set is empty, so nothing is listed today"));
  assert.doesNotMatch(t, /escalated on/, "the pre-dispatch signal outcomes are back");
});

test("harvested: executing-waves/return-envelopes — a dispatch returns counts and paths, never the report body", () => {
  const t = read("references/delegation.md");
  assert.ok(t.includes("report: .devcycle/reports/<task-id>.md"), "implementer report field missing");
  assert.ok(t.includes("on-device items: <count> | none"), "the on-device count field is gone");
  assert.ok(t.includes("deviations: <count> | none"), "the deviations count field is gone");
  assert.ok(t.includes("findings: .devcycle/findings/<task-id>-round-<n>.md | none"), "reviewer findings field missing");
  assert.match(t, /a short envelope of paths and counts — never\s+the content itself/);
  assert.match(t, /opens a report or findings file only when a decision needs content the\s+envelope cannot carry/);
});

// V20: at `thorough` the upstream overlay is loaded, and three of its statements would otherwise
// override devcycle's wave stop, user decisions and ledger format. The quotes are pinned so a
// reword of the delta cannot drop the statement it overrides; the memo cites their source.
test("thorough deltas: the wave stop, user decisions and the ledger format win over the upstream overlay", () => {
  const waves = read("playbooks/executing-waves.md");
  const deltas = waves.match(/\n- Its tail does NOT apply[\s\S]*?\n\n/)?.[0];
  assert.ok(deltas, "executing-waves.md has no thorough delta list");
  assert.ok(deltas.includes('"Execute all tasks from the plan without stopping" yields to the wave boundary'));
  assert.ok(deltas.includes('"Rulings, not stalls" does not apply'));
  assert.match(deltas, /no `Ruling:` line is ever written/);
  assert.match(deltas, /Pre-Flight Plan Review[\s\S]*?a `needs-user` stop/);
  assert.match(deltas, /exhausted-unresolved[\s\S]*?a `needs-user` stop/);
  const memo = read("docs/comparisons/executing-waves.md");
  assert.match(memo, /superpowers 6\.4\.2/);
  for (const quote of ["Execute all tasks from the plan without stopping", "Rulings, not stalls", "Ruling: <what you decided>"])
    assert.ok(memo.includes(quote), `the comparison memo no longer cites upstream's "${quote}"`);
});

test("the safety valve ends the session mid-wave on a reset that forces a clear, with the sanctioned label", () => {
  const valve = read("playbooks/executing-waves.md").match(/\*\*Safety valve\.\*\*[\s\S]*?\n\n/)?.[0];
  assert.ok(valve, "executing-waves.md has no safety valve");
  assert.match(valve, /read `depthReset` after every\s+task script/);
  assert.ok(valve.includes(FORCED_CLEAR_READ), "the valve no longer loads which resets force a clear");
  assert.match(valve, /on a `reset`\s+that section names, dispatch no new task, finish the tasks in flight/);
  assert.ok(valve.includes("`Session ended mid-wave: <k> of <n> tasks done (stage: execution)`"));
  assert.match(valve, /A `reset` by the `cost` rule, or `reset-at-boundary`, waits for the wave boundary/);
  assert.match(valve, /Two task scripts in a row reporting `unknown` count as a\s+`ceiling` reset/);
});

test("harvested: task-reviewer/owns-its-findings-file — the reviewer has Write and persists its own findings", () => {
  const a = read("agents/task-reviewer.md");
  assert.match(a, /^tools:.*\bWrite\b/m, "task-reviewer must grant Write to persist its findings file");
  assert.match(a, /\.devcycle\/findings\/<task-id>-round-<n>\.md/);
  const e = read("playbooks/executing-waves.md");
  assert.match(e, /`missing-findings`[^→]*→ re-dispatch the reviewer for the same round(?:(?!\.\s)[\s\S]){0,200}?no verdict\s+acted on/);
});

test("harvested: fast-path/mini-cycle — the fast path keeps its evidence files and its one-reviewer floor", () => {
  const t = read("playbooks/taking-the-fast-path.md");
  assert.ok(t.includes(".devcycle/evidence/fast-before.txt"), "fast-path before-evidence path missing");
  assert.ok(t.includes(".devcycle/evidence/fast-after.txt"), "fast-path after-evidence path missing");
  assert.match(t, /Dispatch exactly ONE `devcycle:task-reviewer`/);
  assert.match(t, /one-reviewer floor is never profile-conditional/);
  assert.match(t, /No review panel, no\s+red-team/);
  assert.match(t, /\*\*Escalation valve\.\*\*/);
  assert.match(t, /No step is optional because the change is small/);
});

test("harvested: finishing-the-cycle/artifact-cleanup — the ephemeral set is enumerated, split, and bounded", () => {
  const t = read("playbooks/finishing-the-cycle.md");
  assert.match(t, /The ephemeral set is exactly: `\.devcycle\/reports\/\*`, `\.devcycle\/evidence\/\*`,\s+`\.devcycle\/findings\/\*`/);
  assert.match(t, /Nothing else is a candidate/);
  assert.match(t, /file count and size/);
  assert.match(t, /\*\*Remove this cycle's files without asking\.\*\*/);
  assert.match(t, /removed only if its copy succeeded/);
  assert.match(t, /Remove them only on an\s+explicit yes/);
  assert.match(t, /\*\*Never removed, whatever the answer:\*\*/);
  assert.match(t, /git ls-files --error-unmatch/);
  assert.match(t, /Never anything outside the repo root/);
});

test("finish's .devcycle screen honours the repo's own name through the allowance section (#430)", () => {
  const finish = read("playbooks/finishing-the-cycle.md");
  assert.ok(finish.includes("redaction-check.mjs --advisory-identity --own-repo --dir .devcycle"), "the .devcycle screen does not pass --own-repo");
  assert.ok(finish.includes("references/review-comments.md the-destination-name-allowance"), "finish does not read the allowance section");
  const allowance = read("references/review-comments.md");
  assert.match(allowance, /whose `--own-repo` names the origin remote's repo/);
  assert.match(allowance, /rerunning the failing screen with every flag kept and\s+`--allow-found-terms` added/);
  assert.match(allowance, /Advisory output under `--advisory-identity` \(stderr, exit 0\) is not\s+such a failure/);
});

test("the allowance section offers nothing when the --own-repo screen found no parseable origin, and says where the name comes from", () => {
  const section = sectionText(read("references/review-comments.md"), "the-destination-name-allowance");
  assert.ok(section, "references/review-comments.md has no destination-name allowance section");
  assert.match(section, /Offer\s+it\s+only\s+when\s+the\s+screen\s+resolved\s+the\s+repo/);
  assert.match(section, /found\s+no\s+parseable\s+origin\s+remote/);
  assert.match(section, /no\s+Allow\s+offer/);
  assert.match(section, /<owner\/name>` is the `--repo` value, or the origin remote's `owner\/name` for `--own-repo`/);
  assert.ok(!read("playbooks/finishing-the-cycle.md").includes("found no parseable origin"), "finish points to the section; it does not restate the rule");
});

test("the cleanup split states what counts as this cycle's when the run record's startedAt cannot be read", () => {
  const t = read("playbooks/finishing-the-cycle.md");
  assert.match(
    t,
    /cannot be read[^.]*\bonly\s+`\.devcycle\/plan-work\/<run id>\/`\s+is this cycle's\b[^.]*\bprior\s+leftover\b[^.]*\bstep 4 asks\b/
  );
});

test("harvested: onboarding-a-repo/output-shape — the scaffold names real commands and the allowlist is only proposed", () => {
  const t = read("playbooks/onboarding-a-repo.md");
  assert.match(t, /## devcycle onboarding/);
  for (const line of ["Stack: <detected", "Test: `<exact command>`", "Build: `<exact command>`", "Lint: `<exact command"])
    assert.ok(t.includes(line), `scaffold line missing: ${line}`);
  assert.match(t, /never written to `settings\.json` until\s+the user confirms it/);
  assert.match(t, /`git status`, `git diff`, `git log`/);
  assert.match(t, /Detection — read, never guessed/);
});

test("harvested: onboarding-a-repo/stop-on-existing-scaffold — an existing scaffold stops the run and asks", () => {
  const t = read("playbooks/onboarding-a-repo.md");
  assert.match(t, /## Idempotency check, first/);
  assert.match(t, /If found, \*\*stop and ask\*\*/);
  assert.match(t, /never overwrite silently/);
  assert.match(t, /standalone: no `\.devcycle\/state\.md` touch, no handoff block/);
});

test("harvested: planning-waves/dependency-declarations — the three declaration forms and the dispatch map are pinned", () => {
  const t = read("playbooks/planning-waves.md");
  assert.match(read("references/plan-task-format.md"), /line takes exactly one of `none \(completely independent\)`, `Task 2 \(consumes its X interface\)`, or\s+`Tasks 1\+4 committed`/);
  assert.match(t, /## Dispatch Map — required final section/);
  assert.match(t, /never place two tasks touching the same file in one\s+wave, even if both declare `none`/);
  assert.match(t, /pin exact interfaces — signatures, names, values/);
});

test("harvested: planning-waves/feasibility-gate — a NO-GO is a stop, and no substitute is planned silently", () => {
  const t = read("playbooks/planning-waves.md");
  assert.match(t, /## Feasibility gate — before any detailed planning/);
  assert.match(t, /Verdict: \*\*GO\*\*, or \*\*NO-GO\*\* — a stop, not a footnote/);
  assert.match(t, /write no detailed plan/);
  assert.match(t, /never silently substitute a different API or\s+mechanism for one the spec names/);
});

test("harvested: planning-waves/quality-constraints — the two constraint sections never merge, and each task carries its ids", () => {
  const t = read("playbooks/planning-waves.md");
  assert.ok(t.includes("QC1 — <do or don't> (measured against: <repo convention or named source>)"), "the QC line shape changed");
  assert.match(t, /That\s+section is \*\*not\*\* `## Global Constraints`/);
  assert.match(t, /so the two never merge/);
  assert.match(t, /Each task then carries a `\*\*Quality constraints:\*\*` line/);
});

test("planning hands off without asking how execution runs; references/drive.md's start path starts, watches and stops the driver", () => {
  const t = read("playbooks/planning-waves.md");
  const handoff = t.slice(t.indexOf("## Handoff — required final output"));
  for (const gone of ["AskUserQuestion", "drive-execution", "--check-sandbox"])
    assert.ok(!handoff.includes(gone), `planning-waves § Handoff still names ${gone} — the execution-style question belongs to /devcycle:continue`);
  assert.match(handoff, /context\s+action is the reset rule's action for the\s+`planning → execution \(plan approved\)` row/, "the planning boundary no longer asks the reset rule");
  assert.doesNotMatch(handoff, /`Clear \+ \/devcycle:continue`/, "the planning boundary hard-codes a clear again");
  assert.ok(existsSync(join(root, "references/drive.md")), "references/drive.md is missing");
  const start = sectionText(read("references/drive.md"), "the-start-path");
  assert.ok(start, "references/drive.md has no `## The start path` section");
  assert.ok(start.includes("<W> waves · <T> tasks · <C> committed — next: wave <w>"), "the start path no longer prints the overview");
  for (const flag of ["--detach", "--follow", "--wait", "--stop"])
    assert.ok(start.includes(`scripts/drive-execution.mjs" ${flag}`) || start.includes(`.md ${flag}`) || start.includes(` ${flag} `),
      `the start path no longer names drive-execution.mjs ${flag}`);
  assert.match(start, /--since <logOffset>/, "the follow watch no longer resumes from the start's log offset");
  assert.match(start, /\bMonitor\b/, "the follow watch no longer runs under Monitor");
  assert.ok(start.includes("references/drive.md when-the-run-ends"), "the start path no longer says what to do when --wait returns");
  assert.ok(read("commands/continue.md").includes('scripts/read-section.mjs" references/drive.md drive-actions'),
    "commands/continue.md § Execution resume no longer reads references/drive.md's drive actions");
});

test("a planning session that goes on into execution enters through /devcycle:continue's execution resume", () => {
  const t = read("playbooks/planning-waves.md");
  const handoff = t.slice(t.indexOf("## Handoff — required final output")).replace(/\s+/g, " ");
  assert.match(handoff, /on a `Continue` or the user's word, read `\$\{CLAUDE_PLUGIN_ROOT\}\/commands\/continue\.md` and enter execution through its § Execution resume, never by opening the stage's playbook/,
    "a Continue at the planning boundary reaches the waves without the execution start");
  assert.match(handoff, /settled at execution start, never by planning/);
  assert.match(handoff, /no `handoff-mark\.mjs --pending` before `wave-setup\.mjs`/, "an early pending mark raises the not-ready question over the planning session's own handoff");
  assert.match(handoff, /`--knobs` takes the `knobs:` line this session's entry command printed/, "a resolver run from a file opened with Read drops executionMode");
  assert.match(handoff, /append no session row/, "the planning session's run-record row would be appended twice");
  const resume = sectionText(read("commands/continue.md"), "execution-resume");
  assert.ok(resume, "commands/continue.md has no `## Execution resume` section");
  assert.match(resume, /`drive\.action` then decides/);
});

test("harvested: reviewing-code/lens-construction — 2-5 charters, never one criterion wide, each measured against something", () => {
  const t = read("playbooks/reviewing-code.md");
  assert.match(t, /\*\*2[–-]5 lens charters\*\*, \*\*by kind, not by count\*\*/);
  assert.match(t, /a lens is never one\s+criterion wide/);
  assert.match(t, /Below two it stops being a multi-lens review; above five each charter thins/);
  assert.match(t, /Each charter names\s+what it measures against/);
  assert.match(t, /With a `specPath`, one lens is spec compliance/);
});

test("harvested: reviewing-the-branch/bounded-review-loop — the ledger counts the rounds and the cap never converts a blocker", () => {
  const t = read("playbooks/reviewing-the-branch.md");
  assert.match(t, /\*\*Blocking means `critical` or `high`\*\*/);
  assert.match(t, /\*\*The ledger is the round counter, and the count is per cycle\.\*\*/);
  assert.match(t, /Only the user may grant rounds beyond the cap/);
  assert.match(t, /\*\*The cap bounds effort, never truth\.\*\*/);
  assert.match(t, /The fix-dispatch brief never instructs the implementer to\s+commit; the coordinator commits each fix on receipt/);
  assert.ok(t.includes("branch-fix-<round>-<n>"), "the minted fix task-id shape changed");
});

test("harvested: reviewing-the-branch/engine-selection — the report's engine value comes from a closed set", () => {
  const t = read("playbooks/reviewing-the-branch.md");
  assert.ok(t.includes("- Engine: <single | single + user-run code-review>"), "the engine line's value set changed");
  assert.ok(t.includes("- Rounds: <n> of <cap>"), "the rounds line changed");
  assert.match(t, /its value is one of the two above — no\s+variants/);
  assert.match(t, /Start the fresh\s+session on <model>\./);
  assert.ok(t.includes("checklist: none — trace found a rendered surface (<surfaces>); on-device generates one"), "the trace-found checklist marker is gone");
  assert.ok(!t.includes("on-device stage will judge applicability"), "branch review still leaves the on-device decision to the on-device stage");
});

test("harvested: reviewing-the-branch/engine-line — the engine line is recorded verbatim", () => {
  assert.match(read("playbooks/reviewing-the-branch.md"), /record the engine line it returns \*\*verbatim\*\*/);
});

test("#438: the single engine dispatches one reviewer per lens and keeps each lens's result", () => {
  const code = read("playbooks/reviewing-code.md");
  assert.ok(
    code.includes("**`single`** dispatches one fresh-context `devcycle:red-team-reviewer` per lens"),
    "§ 3 no longer gives single one reviewer per lens",
  );
  assert.ok(!code.includes("Its lenses run inside one reviewer"), "§ 3 still runs every single lens inside one reviewer");
  assert.ok(code.includes('scripts/lens-results.mjs" missing --dir <resultDir>'), "§ 3 no longer asks the script which lenses are missing");
});

test("branch review skips on-device only when no checklist exists and nothing renders, and its own block carries the skip", () => {
  const handoff = sectionText(read("playbooks/reviewing-the-branch.md"), "handoff") ?? "";
  assert.ok(
    handoff.includes('`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/checklist.md applicability`'),
    "branch review's handoff no longer applies references/checklist.md § Applicability"
  );
  assert.match(handoff, /\*\*Skip\s+on-device\s+only\s+when\s+both\s+signals\s+agree:\*\*/, "the two-signal skip rule is gone");
  const skipAt = handoff.indexOf("**On a skip:**");
  const otherwiseAt = handoff.indexOf("**Otherwise,**");
  assert.ok(skipAt > -1 && otherwiseAt > skipAt, "the skip path no longer precedes the on-device path");
  const skip = handoff.slice(skipAt, otherwiseAt);
  assert.ok(skip.includes("--kind stage --stage on-device --outcome skipped --startedAt <t> --endedAt <t>"), "the skipped stage's zero-width stage line is gone");
  assert.ok(skip.includes("`checklist: none — on-device not applicable (<reason>)`"), "the skip's state-file marker is gone");
  assert.ok(skip.includes("`on-device: none (no rendered surface)`"), "the skip block's on-device artifact is gone");
  assert.ok(skip.includes("`on-device skipped: <reason>`"), "the skip block's carry-over is gone");
  assert.ok(skip.includes("the reset rule's action for the `branch-review → finish (no rendered surface)` row"), "the skip boundary no longer asks the reset rule");
  assert.ok(skip.includes("--action <clear|continue> --completed branch-review"), "the skip boundary's ready mark is gone");
  assert.doesNotMatch(skip, /Start the fresh\s+session on <model>\./, "the skip block names a model for a session that never runs");
  assert.match(handoff.slice(otherwiseAt), /followed by `Start the fresh\s+session on <model>\.`/, "the on-device path lost its model line");

  const h = read("references/handoff.md");
  assert.match(h, /\*\*Two\s+exceptions,\s+and\s+only\s+these\.\*\*/, "handoff.md no longer names two block exceptions");
  assert.match(
    h,
    /a\s+stage\s+an\s+earlier\s+stage\s+judged\s+inapplicable\s+before\s+entry\s+emits\s+no\s+block/,
    "handoff.md no longer exempts a stage skipped before entry from emitting its own block"
  );
  assert.match(h, /zero-width\s+window/, "the skipped stage's zero-width stage line is gone from the boundary rule");
  assert.ok(
    h.includes("| branch-review → finish (no rendered surface) | Reset rule |"),
    "the skip boundary's row is gone"
  );

  const onDevice = cycleRoutes().get("on-device") ?? "";
  assert.ok(onDevice.includes("`references/checklist.md` § Applicability"), "cycle.md's on-device step no longer names who decides the skip");
  const stageNotes = JSON.parse(read("references/stages.json"));
  assert.match(stageNotes["branch-review"].note, /decides whether on-device applies/, "the branch-review re-entry note no longer names the skip decision");
  assert.match(
    stageNotes["on-device"].note,
    /human-required step/,
    "commands/continue.md re-walks a step on resume only when the stage's note names a human-required step"
  );
});

test("reviewDepth is retired: a changelog notice, a retired contract knob, and no setting surface names it", () => {
  assert.match(read("docs/configuration/config-changelog.md"), /change: removed\n  key: reviewDepth\n  note: "[^"]+"/);
  const contract = JSON.parse(read("tests/fixtures/cycle-format-contract.json"));
  assert.ok(contract.retiredKnobs.includes("reviewDepth"), "reviewDepth is not a retired contract knob");
  assert.ok(contract.knobs.includes("reviewDepth"), "the contract's knob list lost reviewDepth, which silences the format check");
  for (const p of [".claude-plugin/plugin.json", "commands/cycle.md", "commands/continue.md", "commands/learn.md", "commands/maintain.md",
    "commands/onboard.md", "commands/reconcile.md", "commands/review.md", "commands/verify.md", "references/config.md",
    "references/first-run-config.md", "docs/configuration/README.md", "docs/design/README.md", "scripts/plan-bench.mjs", "scripts/resolve-knobs.mjs"])
    assert.ok(!read(p).includes("reviewDepth"), `${p} still names reviewDepth`);
});

test("reviewing-code § 3 asks the risk-lens question through review-risk.mjs, and branch review records the answer", () => {
  assert.ok(existsSync(join(root, "scripts/review-risk.mjs")) && !existsSync(join(root, "scripts/review-depth.mjs")), "the script is not renamed");
  const code = read("playbooks/reviewing-code.md");
  const engine = code.slice(code.indexOf("## 3. Engine selection"), code.indexOf("## 4. "));
  assert.ok(engine.includes('node "${CLAUDE_PLUGIN_ROOT}/scripts/review-risk.mjs" select --scope <branch|files|repo> --caller <cycle|standalone>'),
    "§ 3 no longer runs the risk scan through review-risk.mjs select");
  assert.ok(engine.includes('node "${CLAUDE_PLUGIN_ROOT}/scripts/review-risk.mjs" answer --caller <cycle|standalone> --riskLenses <added|added-driven|skipped>'),
    "§ 3 no longer records the answer");
  assert.match(engine, /\*\*Add\*\* or \*\*Skip\*\*/, "the question lost its two options");
  assert.match(engine, /`added-driven`/, "a driven run no longer adds the lenses without asking");
  assert.match(engine, /`user-correction-at-gate`/, "an Other answer no longer appends the correction event");
  assert.match(engine, /save-lenses/, "added lenses no longer join the round's saved lens set");
  for (const gone of ["reviewDepth", "review-depth.mjs", "`Depth: ", "needs-user"])
    assert.ok(!code.includes(gone), `reviewing-code.md still names ${gone}`);
  for (const form of ["Risk: no signal", "Risk: scan failed (<why>)", "Risk: whole-repo scope, not scanned", "Risk: <labels> → lenses added: <keys>",
    "Risk: <labels> → lenses added (driven): <keys>", "Risk: <labels> → lenses skipped"])
    assert.ok(code.includes("`" + form + "`"), `§ 4 lost the risk-line form ${form}`);
  const branch = read("playbooks/reviewing-the-branch.md");
  assert.ok(!branch.includes("reviewDepth"), "reviewing-the-branch.md still names reviewDepth");
  assert.ok(branch.includes("--kind event --event review-depth --stage branch-review --riskLenses <none|added|added-driven|skipped> --lensPlan <combined|full>"),
    "branch review no longer records the risk-lens answer");
  assert.ok(branch.includes("- Risk: <the risk line `playbooks/reviewing-code.md` § 4 names>"), "the report template has no risk line");
  assert.ok(branch.includes("- Signals: <the select call's note, or none>"), "the report template has no signals line");
  assert.ok(branch.includes("`.devcycle/review/decision.json`"), "branch review no longer names the cycle's decision record");
  const fast = read("playbooks/taking-the-fast-path.md");
  assert.ok(fast.includes('node "${CLAUDE_PLUGIN_ROOT}/scripts/review-risk.mjs" scan --base'), "the fast path's risk scan is not renamed");
  assert.ok(fast.includes("--riskAnswer skipped"), "the fast path's stay-routine answer no longer counts as the risk answer");
  const row = read("references/ledger.md").split("\n").find((l) => l.startsWith("| `event` |"));
  assert.match(row, /`review-depth` once per in-cycle branch review.*`riskLenses: none\|added\|added-driven\|skipped`/);
  assert.ok(row.includes("an older record may also carry `reviewDepth`, `depthKnob`, `consent` and `panel`"), "the ledger row no longer says what an old record may carry");
  assert.match(row, /`playbooks\/reviewing-the-branch\.md` \(`review-depth`\) \|$/);
  assert.match(read("references/config.md"), /`\.claude\/devcycle-risk\.json`[^\n]*`scripts\/review-risk\.mjs`/);
  for (const p of ["playbooks/maintaining-the-repo.md", "playbooks/taking-the-fast-path.md", "playbooks/reviewing-the-branch.md", "commands/cycle.md",
    "docs/playbooks/reviewing-code/README.md", "docs/playbooks/reviewing-the-branch/README.md", "docs/comparisons/reviewing-the-branch.md"])
    assert.doesNotMatch(read(p), /reviewDepth|review-depth\.mjs/, `${p} still names reviewDepth or review-depth.mjs`);
  for (const p of ["references/config.md", "docs/README.md"])
    assert.ok(!read(p).includes("review-depth.mjs"), `${p} still cites review-depth.mjs`);
});

test("the panel workflow is gone, and no live file names it or its model variable", () => {
  assert.ok(!existsSync(join(root, "workflows/review-panel.js")), "workflows/review-panel.js still exists");
  assert.ok(!existsSync(join(root, "tests/unit/review-panel.test.mjs")), "its test file still exists");
  const out = spawnSync("git", ["grep", "-l", "-E", "review-panel|DEVCYCLE_PANEL_MODEL", "--", ".",
    ":!CHANGELOG.md", ":!docs/devcycle", ":!docs/audits", ":!docs/decisions", ":!docs/design/historical-*",
    ":!docs/platform-notes.md", ":!docs/configuration/config-changelog.md", ":!tests/unit/golden-path.test.mjs",
    ":!tests/unit/lens-results.test.mjs"],
  { cwd: root, encoding: "utf8" });
  assert.deepEqual(out.stdout.split("\n").filter(Boolean), [], "live files still name the panel workflow");
});

test("harvested: scoping-interview/batched-questions — research precedes the batch, and the fallback keeps its shape", () => {
  const t = read("playbooks/scoping-the-request.md");
  assert.match(t, /Never one question per message/);
  assert.match(t, /\*\*Research BEFORE questions\.\*\*/);
  assert.match(t, /Never ask what the repo can\s+answer/);
  assert.match(t, /If AskUserQuestion is unavailable, send the whole\s+batch as one plain message with the SAME shape/);
  assert.match(t, /every question still listing its concrete options plus an explicit\s+Other\/free-form escape/);
});

test("harvested: scoping-interview/stop-gate — the stop is hard, unknowns stay <tbd>, and the artifact is written", () => {
  const t = read("playbooks/scoping-the-request.md");
  assert.match(t, /\*\*Hard STOP after asking\.\*\*/);
  assert.match(t, /\*\*At most ONE follow-up round\*\*/);
  assert.match(t, /\*\*Remaining unknowns become explicit `<tbd>` markers\*\*/);
  assert.match(t, /When the user declines to decide something, that is a\s+`<tbd>`, not permission to pick for them/);
  assert.match(t, /write\s+the scope summary to `\.devcycle\/scope\.md`/);
  assert.match(t, /End the stage by naming the next stage explicitly in your final output/);
});

test("harvested: sweeping-mechanical-changes/sweep-walk — gate 2 precedes every edit, and one reviewer gates the commit", () => {
  const t = read("playbooks/sweeping-mechanical-changes.md");
  assert.match(t, /Write the derived parameters to `\.devcycle\/sweep-plan\.md`/);
  assert.match(t, /Nothing runs and no agent edits anything\s+until this gate passes/);
  assert.ok(t.includes(".devcycle/sweep-args.json"), "the confirmed-args file is gone");
  assert.ok(t.includes(".devcycle/evidence/sweep-before.txt"), "sweep before-evidence path missing");
  assert.ok(t.includes(".devcycle/evidence/sweep-after.txt"), "sweep after-evidence path missing");
  assert.match(t, /Dispatch exactly ONE `devcycle:task-reviewer`/);
  assert.match(t, /\*\*Re-run rule\.\*\*/);
  assert.match(t, /Never edit the sweep script to get past a stop/);
  assert.match(t, /\*\*Escalation valve\.\*\*/);
});

test("harvested: verifying-on-device/checklist-shape — the checklist path, unchecked items and dimensions are pinned", () => {
  const t = read("references/checklist.md");
  assert.ok(t.includes("docs/<feature>/on-device-checklist.md"), "the plan-derived checklist path changed");
  assert.match(t, /Record it\s+in the `checklist:` field of `\.devcycle\/state\.md`/);
  assert.match(t, /No item is pre-checked and no item carries `\(auto\)` at generation time/);
  for (const dim of ["visual rendering vs intent", "layout / alignment / spacing", "interaction feel", "responsive behavior at real breakpoints", "theme parity", "keyboard / accessibility", "empty / loading / error states", "animation timing"])
    assert.ok(t.includes(dim), `checklist dimension missing: ${dim}`);
});

test("harvested: verifying-on-device/diff-derived-checklist — the scratch path and navigation fields are required standalone", () => {
  const c = read("references/checklist.md");
  assert.ok(c.includes(".devcycle/on-device-checklist-<branch-slug>.md"), "the diff-derived scratch path changed");
  assert.match(c, /Scratch for the run: never\s+committed/);
  assert.match(c, /\*\*required\*\* for diff-derived\s+ones/);
  const v = read("playbooks/verifying-on-device.md");
  assert.match(v, /\*\*automatically — there is no confirmation step\*\*/);
  assert.match(v, /Its `Where:` and\s+`How to get there:` fields are REQUIRED here/);
  assert.match(v, /this stage switches the checkout in neither/);
  assert.match(v, /\*\*must not create,\s+read-modify, or write `\.devcycle\/state\.md`\*\*/);
});

test("harvested: verifying-on-device/no-script-checkoff — only a structural check may (auto)-tag, and the human gate holds", () => {
  const c = read("references/checklist.md");
  assert.ok(c.includes("A SCRIPT OR SCREENSHOT NEVER CHECKS OFF A CHECKLIST ITEM."), "the (auto) boundary headline is gone");
  assert.match(c, /may be\s+checked off with the tag `\(auto\)`/);
  assert.match(c, /When claude-in-chrome is not\s+available, nothing is auto-checked: every item stays a human item/);
  const v = read("playbooks/verifying-on-device.md");
  assert.match(v, /\| `human-required` \|[^\n]*\| every item has a human verdict \|/);
  assert.match(v, /\*\*ONE question per checklist item, never batched\*\* for every `needs-eyes` item, and for\s+every item under `human-required`/);
});

test("harvested: verifying-on-device/launch-and-teardown — the coordinator launches, the driver goes first, and teardown always runs", () => {
  const v = read("playbooks/verifying-on-device.md");
  const walk = v.match(/\n## The walkthrough\n[\s\S]*?(?=\n## )/)?.[0] ?? "";
  assert.match(walk,
    /\n1\. \*\*Launch\.\*\*[\s\S]*\n2\. \*\*Agent pass\*\*[\s\S]*\n3\. \*\*Announce the gate\.\*\*[\s\S]*\n4\. \*\*Batch\*\*[\s\S]*\n5\. \*\*Human pass\*\*[\s\S]*\n6\. \*\*Teardown\.\*\*/,
    "the walkthrough must run D5's six steps in order");
  for (const section of ["launch-contract", "tiers"])
    assert.ok(walk.includes(`read-section.mjs" references/checklist.md ${section}`), `the walkthrough must read checklist.md § ${section}`);
  assert.ok(walk.includes('node "${CLAUDE_PLUGIN_ROOT}/scripts/on-device-launch.mjs" stop'), "teardown must run the launch script's stop");
  assert.match(walk, /\*\*No driver\*\*/);
  assert.doesNotMatch(v, /does not build, serve, or launch anything/, "the stage launches the app now");
  const driver = read("agents/on-device-driver.md");
  assert.doesNotMatch(driver, /a command that starts the app/, "the driver is handed a launched URL, never a launch command");
  assert.match(driver, /\*\*Never launch anything, and never write to git\.\*\*/);
});

test("the checklist contract owns applicability, header lines, tiers, launch and verdicts; the playbooks cite it", () => {
  const c = read("references/checklist.md");
  for (const slug of ["applicability", "paths", "checklist-header", "item-shape", "dimensions", "tiers", "the-auto-boundary", "launch-contract", "verdicts"])
    assert.ok(sectionText(c, slug) !== null, `references/checklist.md has no section slugged ${slug}`);
  const applicability = sectionText(c, "applicability");
  assert.match(applicability, /`nothing renders \(<reason>\)`/);
  for (const kind of ["shared styles", "theme tokens", "build or bundler config", "asset pipelines", "templates", "i18n strings"])
    assert.ok(applicability.includes(kind), `the conservative rule no longer counts ${kind} as rendered`);
  assert.match(sectionText(c, "checklist-header"), /^Launch: <exact command\(s\)/m);
  assert.match(sectionText(c, "checklist-header"), /^Ready: </m);
  assert.match(sectionText(c, "item-shape"), /Tier: <structural \| agent-observable \| needs-eyes>/);
  const tiers = sectionText(c, "tiers");
  assert.match(tiers, /\*\*Tagging moves only toward the human\.\*\*/);
  assert.match(tiers, /\*\*`\(auto\)` means passed, never failed\.\*\*/);
  const launch = sectionText(c, "launch-contract");
  assert.ok(launch.includes(".devcycle/on-device-launch.json"), "the launch record path changed");
  assert.match(launch, /under every `onDeviceGate` value; the driver never launches/);
  const verdicts = sectionText(c, "verdicts");
  for (const v of ["`passed`", "`FAILED`", "`waived`", "`unverified`", "`(auto: <evidence path>)`", "`(confirmed from batch)`"])
    assert.ok(verdicts.includes(v), `the verdict vocabulary lost ${v}`);
  const source = sectionText(read("playbooks/verifying-on-device.md"), "checklist-source");
  assert.match(source, /run § Applicability of `\$\{CLAUDE_PLUGIN_ROOT\}\/references\/checklist\.md`/);
  assert.ok(!source.includes("pulls in no new surface"), "verifying-on-device.md restates the trace that checklist.md § Applicability owns");
  assert.match(read("playbooks/executing-waves.md"), /`\$\{CLAUDE_PLUGIN_ROOT\}\/references\/checklist\.md`\s+§\s+Applicability/);
});

test("the green gate step runs the script that journals both gate outcomes", () => {
  const gate = read("playbooks/executing-waves.md").match(/\*\*Green gate \(REQUIRED, deterministic\)\.\*\*[\s\S]*?\n7\. /)?.[0] ?? "";
  assert.match(gate, /run `task-commit\.mjs`/, "the green gate step must run task-commit.mjs");
  assert.match(read("references/commit-convention.md"), /node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/task-commit\.mjs"/,
    "task-commit.mjs's invocation lives in references/commit-convention.md § The task commit");
  const commit = read("scripts/task-commit.mjs");
  assert.ok(commit.includes('event: "gate-fail"'), "a failing green gate must append a gate-fail event");
  assert.ok(commit.includes('event: "gate-pass-clean"'), "a clean green gate must append a gate-pass-clean event");
});

// #324: the proof runs in a scratch worktree detached at the task's commit, so step 6 no longer defers a red
// to a concurrent sibling; it stays the coordinator's own call.
test("step 6 proves the task's commit in a scratch worktree detached at it, on the main thread only", () => {
  const gate = read("playbooks/executing-waves.md").match(/\*\*Green gate \(REQUIRED, deterministic\)\.\*\*[\s\S]*?\n7\. /)?.[0] ?? "";
  assert.match(gate, /run `task-commit\.mjs` on the main thread,\s+never from a dispatch/);
  assert.match(gate, /in a scratch worktree detached at that commit/);
  assert.match(gate, /`proof-unrunnable`: the proof could not run \(its\s+`reason`\s+says why\);\s+the commit is undone,\s+unless the ledger already records it,\s+and no round is spent\s+→\s+the user decides \(driven: a\s+`needs-user`\s+stop\)/);
  assert.doesNotMatch(gate, /--subset-cmd|deferred|quiesce/);
});

// #374: two coordinator turns per task fold into the scripts before them — intake writes the reviewer brief at
// lean/standard, and the verdict call carries the commit's flags; task-dispatch fills the brief's lessons.
test("the per-task cycle folds the reviewer brief into intake and the commit into an accepted verdict", () => {
  const waves = read("playbooks/executing-waves.md");
  const intake = waves.match(/\n4\. \*\*Intake\.\*\*[\s\S]*?\n5\. /)?.[0] ?? "";
  assert.match(intake, /At `lean` \/ `standard` add\s+`--compose-review`/, "step 4 must fold the reviewer brief into intake");
  const review = waves.match(/\n5\. \*\*Dispatch devcycle:task-reviewer\*\*[\s\S]*?\n6\. /)?.[0] ?? "";
  assert.match(review, /Dispatch the file at intake's `reviewBriefPath`/);
  assert.match(review, /`task-verdict\.mjs --round <n> --findings <that path> --evidence-class <evidenceClass> --plan <plan> --test-cmd "<gateCmd>" --subject "<subject>"`/,
    "step 5's verdict call must carry the commit's flags");
  assert.ok(!waves.includes("--match --stage execution"), "step 2 still resolves lessons by hand; task-dispatch.mjs fills them");
  assert.match(read("references/plan-task-format.md"), /filled with the task's matched lessons by `task-dispatch\.mjs`/);
  assert.match(read("references/commit-convention.md"), /an accepted verdict commits in-process/);
  const scripts = read("references/ledger.md");
  assert.match(scripts, /\[--agent-id <id>\] \[--compose-review\]/);
  assert.doesNotMatch(scripts, /keeps the dispatch's start\s+time for its `dispatch` row/, "only an implementer's start time feeds a dispatch row");
});

// The way out of `unproven-commit` is the user's, and only a green gate recovers it unaided.
test("step 7 says what an unproven commit is and how the user gets out of one", () => {
  const step = read("playbooks/executing-waves.md").match(/\n7\. \*\*Branch re-check, then commit\.\*\*[\s\S]*?\n\n/)?.[0] ?? "";
  assert.match(step, /`unproven-commit` \(a red or\s+unrunnable proof it could not undo, the branch having moved past the commit, or a red re-proof\s+of a commit the ledger records\)/);
  assert.match(step, /An unproven commit stays on the branch and re-proves green only if the gate turns green\s+\(a flaky or environment-dependent gate\)\./);
  assert.match(step, /A deterministically red one under another commit stays\s+`unproven-commit` even after a fix or revert on top: the user resets it off the branch by hand,\s+then calls\s+`task-commit` again\./);
});

test("the proof's known limits and an old deferral's resume row stay documented", () => {
  assert.match(read("references/evidence.md"), /`# devcycle-proof-limit: <note>` per known limit: an editable install in a linked `\.venv`\/`venv`\s+or a linked `vendor` \(a Composer path repository\) reads the shared checkout, and submodules are\s+never populated in the proof worktree\./);
  assert.match(read("references/resume.md"),
    /\| `review-verdict outcome=deferred \(concurrent sibling edits\)` \| commit again; the proof no longer defers \(a record from before the per-commit proof\) \|/);
});

test("the run-record write-site table declares the event kind", () => {
  const row = read("references/ledger.md").split("\n").find((l) => l.startsWith("| `event` |"));
  assert.ok(row, "references/ledger.md's write-site table has no row for the event kind");
  assert.match(row, /gate-fail/);
  assert.match(row, /user-correction-at-gate/);
});

test("every rejecting writer journals a culprit, and the boundary sentences name their enums", () => {
  const waves = read("playbooks/executing-waves.md");
  assert.match(read("scripts/task-verdict.mjs"), /review-reject/,
    "step 5's verdict script must journal review-reject with the culprit the findings carry");
  assert.match(read("references/delegation.md"), /^culprit: <slug> \| none$/m,
    "the reviewer envelope must carry the slug, or step 5 has no data path to it");
  const commit = read("scripts/task-commit.mjs");
  assert.ok(commit.includes('event: "gate-fail"') && commit.includes('attributedBy: "coordinator"') && /\bculprit\b/.test(commit),
    "step 6's gate-fail must carry a culprit");
  assert.match(commit, /gate-caught-regression/, "step 6 must name the fallback slug for a gate the reviewer did not reject");
  assert.match(waves, /`task-intake\.mjs`/, "step 4 must run task-intake.mjs");
  assert.match(read("references/ledger.md"), /--model-source explicit\|inherited/, "task-intake's flags must pass the dispatch's modelSource");
  assert.match(read("scripts/task-intake.mjs"), /modelSource/, "step 4's intake script must write modelSource");
  assert.match(read("references/evidence.md"), /Culprit: <slug>/, "the needs-changes verdict block must carry a Culprit line");
  assert.match(read("agents/task-reviewer.md"), /Culprit: <slug>/, "the reviewer's output contract must name the Culprit line");
  const row = read("references/ledger.md").split("\n").find((l) => l.startsWith("| `event` |"));
  assert.match(row, /user-correction-at-gate[^|]*--culprit/, "user-correction-at-gate must carry a culprit");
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
  /\bONE\s+question\s+per\b/,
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
  // Describes what the brainstorm stage does with AskUserQuestion; cycle.md's own gate is in
  // `## Triage the input`, which cites correctly.
  "commands/cycle.md § ## Stage walk",
  // States that the user already confirmed at triage, in cycle.md — this playbook runs after that
  // gate and never re-litigates the verdict, as its own next sentence says.
  "playbooks/sweeping-mechanical-changes.md § # Sweeping Mechanical Changes",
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

test("harvested: resume/stage-table — one JSON file maps every stage to its entry, and nothing restates it", () => {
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
    "sweeping-mechanical-changes.md": "sweep",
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

const scriptFiles = () => readdirSync(join(root, "scripts")).filter((f) => f.endsWith(".mjs"));
const hasShebang = (f) => read(`scripts/${f}`).startsWith("#!");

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
  const block = read("scripts/dream.mjs").match(/const SUBCOMMANDS = \[([\s\S]*?)\];/);
  assert.ok(block, "SUBCOMMANDS array not found in scripts/dream.mjs");
  const subcommands = [...block[1].matchAll(/"(--[a-z-]+)"/g)].map((m) => m[1]);
  assert.ok(subcommands.length >= 16, `expected the full subcommand list, got ${subcommands.length}`);
  const surface = surfaceFiles().map(read).join("\n");
  // A bare substring test lets a longer flag's mention shield a shorter one: any surface mention
  // of `--plan-landing` would satisfy `surface.includes("--plan")` even with every genuine
  // `--plan` invocation deleted, and `--lessons` shields `--lesson` the same way. A flag is
  // `--[a-z-]+`, so requiring the character after the match not to continue that alphabet closes
  // both collisions without needing to know every flag pair in advance.
  const named = (flag) => new RegExp(`${flag}(?![a-zA-Z0-9-])`).test(surface);
  const unnamed = subcommands.filter((flag) => !named(flag));
  assert.deepEqual(unnamed, [], "a subcommand no surface file names can never be invoked");
});

test("C3 leg 2: every module-only script has a non-test importer", () => {
  const modules = scriptFiles().filter((f) => !hasShebang(f));
  const consumers = [
    ...scriptFiles().map((f) => `scripts/${f}`),
    ...readdirSync(join(root, "workflows")).filter((f) => f.endsWith(".js")).map((f) => `workflows/${f}`),
    ...readdirSync(join(root, "hooks")).filter((f) => f.endsWith(".mjs")).map((f) => `hooks/${f}`),
  ];
  const orphans = modules.filter((mod) =>
    !consumers.some((c) => c !== `scripts/${mod}` && read(c).includes(`/${mod}"`)),
  );
  assert.deepEqual(orphans, [], "a module nothing imports and nothing runs is dead code");
});

// #148: `gh api` turns into a POST whenever a field flag carries body=, so a read-only script can
// start writing by a one-flag edit. tests/unit/pr-review-intake.test.mjs pins this for one script;
// this scans every gh-spawning script under scripts/ and hooks/ so a new caller inherits the guard.
// scripts/pr-review-post.mjs is the one sanctioned writer; its own suite owns its posting contract.
const GH_SPAWN = /\b(?:execFileSync|execFile|spawnSync|spawn|exec|spawnSpec)\(\s*"gh"/;
const GH_BODY_WRITE = /-(?:f|F|-field|-raw-field)\s+["']?body=/;
test("every gh-spawning script except the sanctioned poster is free of field-flagged body= writes", () => {
  const candidates = [
    ...scriptFiles().map((f) => `scripts/${f}`),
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
// later line's unrelated script path; and playbooks/finishing-the-cycle.md's redaction-check
// citation embeds `node -e "import('...run-record.mjs')…"` inside the *same* single-backtick
// span as a genuine `node …/redaction-check.mjs` call, so a backtick bound alone would credit
// run-record.mjs with an invocation it doesn't have. Requiring direct adjacency after `node`
// rules out both: a table line's `node` is never directly followed by a different line's path,
// and `node -e "import(…)` is never directly followed by `scripts/`, so it is never counted as
// invoking the module it merely imports — counting an import as a CLI call would be exactly the
// named-vs-reachable confusion this cycle exists to end. (run-record.mjs still passes this leg
// on its own genuine invocations in commands/continue.md and commands/cycle.md.)
// A CLI is also reached when a reached script statically imports it: plan-check.mjs runs every
// plan-gate leg in-process, so the surface needs one command, not one per leg. Only a static
// `import … from "./<file>.mjs"` in a script already reached counts — never a `node -e "import(…)"`
// on the surface (above), and never an importer that is itself unreached.
const STATIC_IMPORT = /^import\s[^;]*?\bfrom\s+["']\.\/([\w.-]+\.mjs)["']/gm;

function uninvokedClis(clis, surfaceText, readScript) {
  const reached = new Set(
    clis.filter((f) =>
      new RegExp(
        String.raw`node\s+["']?(?:\$\{CLAUDE_PLUGIN_ROOT\}/)?scripts/${f.replace(".", "\\.")}`,
      ).test(surfaceText),
    ),
  );
  for (const pending = [...reached]; pending.length > 0; ) {
    for (const [, imported] of readScript(pending.pop()).matchAll(STATIC_IMPORT)) {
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
  const uninvoked = uninvokedClis(scriptFiles().filter(hasShebang), text, (f) => read(`scripts/${f}`));
  assert.deepEqual(uninvoked, [], "a CLI nothing invokes is unreachable, however well documented");
});

const syntheticClis = {
  "gate.mjs": 'import { legA } from "./leg-a.mjs";\nimport {\n  legB,\n} from "./leg-b.mjs";\n',
  "leg-a.mjs": 'import { helper } from "./leg-b.mjs";\n',
  "leg-b.mjs": "",
  "orphan-importer.mjs": 'import { x } from "./orphan-leg.mjs";\n',
  "orphan-leg.mjs": "",
};
const syntheticSurface = 'Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/gate.mjs" <plan>`.\n';

test("C3 leg 3: a CLI a surface-invoked script statically imports counts as reached", () => {
  const uninvoked = uninvokedClis(Object.keys(syntheticClis), syntheticSurface, (f) => syntheticClis[f]);
  assert.ok(!uninvoked.includes("leg-a.mjs") && !uninvoked.includes("leg-b.mjs"), `got ${uninvoked}`);
});

test("C3 leg 3: a CLI that nothing invokes and no surface-invoked script imports still fails", () => {
  // orphan-leg.mjs is imported, but only by orphan-importer.mjs, which nothing reaches either.
  const uninvoked = uninvokedClis(Object.keys(syntheticClis), syntheticSurface, (f) => syntheticClis[f]);
  assert.deepEqual(uninvoked, ["orphan-importer.mjs", "orphan-leg.mjs"]);
});

test("C3 leg 4: a shebang means the file has a CLI, and only a CLI file carries one", () => {
  const wrong = scriptFiles()
    .map((f) => ({ f, shebang: hasShebang(f), argv: read(`scripts/${f}`).includes("process.argv") }))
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
  // workflows/lib/ (agent-cli.js and result-store.js today) holds library files, not engines: they carry no shebang,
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
  const consumers = [...scriptFiles().map((f) => `scripts/${f}`), ...targets.map((t) => t.path)];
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
  const section = driver.match(/\n## Choosing the browser\n[\s\S]*?(?=\n## |$)/)?.[0] ?? "";
  assert.ok(section, "the driver must carry a '## Choosing the browser' section");
  assert.match(section, /the `inUse` browser is `onThisComputer: true`[^\n]*report `blocked`/);
  assert.match(section, /exactly one entry is `onThisComputer: true`[^\n]*`select_browser`[^\n]*retry the navigation once/);
  assert.match(section, /anything else[^\n]*`status: blocked`[^\n]*`deviceId`[^\n]*`inUse`/);
  assert.match(section, /Never pick among several candidates/);
});

test("the on-device walkthrough asks the user once when the driver returns a browser list (#421)", () => {
  const walk = read("playbooks/verifying-on-device.md").match(/\n## The walkthrough\n[\s\S]*?(?=\n## )/)?.[0] ?? "";
  assert.match(walk, /returns `blocked` with a browser list, ask once \(AskUserQuestion\)[\s\S]*re-dispatch it with the chosen `deviceId`/);
  assert.match(walk, /\*\*No driver\*\* \(claude-in-chrome not connected, or its browser still unreachable/);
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
test("cycle.md's brainstorm step dispatches the spec-claims reviewer at the session tier and records it", () => {
  const text = read("commands/cycle.md");
  const start = text.indexOf("4. **brainstorm**");
  const end = text.indexOf("5. **planning**", start);
  assert.ok(start >= 0 && end > start, "commands/cycle.md must carry brainstorm as step 4, followed by planning as step 5");
  const step = text.slice(start, end);
  assert.match(step, /five notes/, "step 4 must say it adds five notes to upstream brainstorming");
  assert.match(step, /dispatch\s+`devcycle:spec-reviewer`/i, "step 4 must dispatch devcycle:spec-reviewer");
  assert.match(step, /session tier/, "the dispatch must name its model tier inline (validate.mjs check 23, #304)");
  assert.match(step, /live code/, "the note must say the review checks claims against live code");
  assert.match(step, /builder check/, "the review must run alongside upstream's builder check");
  assert.match(step, /`spec-review` event\s+`references\/ledger\.md`/, "the result must be recorded as the spec-review run-record event ledger.md owns");
  assert.match(step, /`spec:` line in the annotation\s+`references\/resume\.md`/, "the result must be recorded on the spec: line in the annotation resume.md owns");
  assert.match(read("references/resume.md"), /- spec: <path or none> \[\(spec review: clean\|findings\|ticket\)/, "resume.md's state template must define the spec: annotation");
  assert.ok(read("references/resume.md").includes("(spec approved <sha8>)"), "resume.md must define the spec approved annotation");
  assert.ok(step.includes('scripts/spec-claims.mjs" approve'), "step 4 must run spec-claims.mjs approve at the user's approval");
  assert.ok(
    step.indexOf("authored-claims-check.mjs") < step.indexOf("devcycle:spec-reviewer"),
    "the spec-claims review must be ordered after the authored-claims lint"
  );
  assert.match(step, /spec-claims\.mjs" write\s+--spec <spec-path> --verified \.devcycle\/spec-verified\.md/,
    "step 4 must persist the reviewer's Verified list through spec-claims.mjs write");
  assert.match(read("agents/spec-reviewer.md"), /- <claim> · paths: <repo path>\[, <repo path>…\] · cmd: `<command that confirmed it>`/,
    "the reviewer's Verified line must be the shape spec-claims.mjs parseVerified reads");
});

// #526, #550: brainstorm's outside facts go through its one research dispatch, owned by one reference.
test("cycle.md's brainstorm step sends outside facts through the research rule's owner", () => {
  const text = read("commands/cycle.md");
  const step = text.slice(text.indexOf("4. **brainstorm**"), text.indexOf("5. **planning**"));
  assert.match(step, /read-section\.mjs"\s+references\/brainstorm-research\.md\s+when-research-runs/,
    "step 4 must print the when-research-runs rule from its owner");
  assert.ok(step.indexOf("brainstorm-research.md") < step.indexOf("authored-claims-check.mjs"),
    "the research rule comes before the spec checks");
  const research = read("references/delegation.md").split("\n## Research dispatches\n")[1].split("\n## ")[0];
  assert.match(research, /references\/brainstorm-research\.md/, "research dispatches must name the external-research owner");
  const ledger = read("references/ledger.md");
  for (const event of ["research-verdict"])
    assert.ok(ledger.includes(`\`${event}\``), `ledger.md's event row must name ${event}`);
});

// #550: the citation check is gone, so the spec-claims stamp no longer waits on it.
test("cycle.md's brainstorm step names no citation check", () => {
  const text = read("commands/cycle.md");
  const step = text.slice(text.indexOf("4. **brainstorm**"), text.indexOf("5. **planning**"));
  assert.doesNotMatch(step, /citation check/i, "step 4 must not order anything after the removed citation check");
  assert.doesNotMatch(step, /research the user accepted/, "research no longer waits for the user's yes");
});

test("the browser guard is named by DESIGN.md's blueprint and the hub's inventory", () => {
  assert.match(read(DESIGN_DOC), /^├── hooks\//m, "DESIGN.md §3's tree must list hooks/");
  assert.match(
    read("docs/README.md"),
    /block-main-thread-browser/,
    "docs/README.md's inventory must carry a row for the hook — it is the one component no command loads"
  );
});

test("hooks.json loads the hooks module, and the hub's Hooks table carries a row for it and for its sink", () => {
  assert.deepEqual(JSON.parse(read("hooks/hooks.json")).modules, ["./devcycle-mod.mjs"],
    "hooks/hooks.json's modules must name hooks/devcycle-mod.mjs");
  const hubRows = tableRows(read("docs/README.md"));
  for (const f of ["hooks/devcycle-mod.mjs", "hooks/mod-sink.mjs"])
    assert.ok(hubRows.some((row) => row.includes(`(../${f})`)), `docs/README.md's Hooks table must carry a row for ${f}`);
});

// #165/#235 git guard: the same tie the browser guard has, so a guarded-agent rename fails the
// suite instead of silently leaving a guarded origin unmatched. The GUARDED list must be exactly the
// four guarded agents' frontmatter names and their <plugin>:-namespaced forms.
const GIT_GUARD_SRC = "hooks/block-destructive-git.mjs";

const guardedAgentTypes = () => {
  const m = read(GIT_GUARD_SRC).match(/const GUARDED_AGENT_TYPES = \[([^\]]*)\];/);
  assert.ok(m, `${GIT_GUARD_SRC} must declare GUARDED_AGENT_TYPES as a single-line array literal`);
  return [...m[1].matchAll(/"([^"]+)"/g)].map(([, v]) => v);
};

test("the git guard's guarded list is the four guarded agents' names and their namespaced forms", () => {
  const plugin = JSON.parse(read(".claude-plugin/plugin.json")).name;
  const expected = [];
  for (const agent of ["agents/task-reviewer.md", "agents/red-team-reviewer.md", "agents/implementer.md", "agents/spec-reviewer.md"]) {
    const name = read(agent).match(/^name:\s*(\S+)\s*$/m)?.[1];
    assert.ok(name, `${agent} must carry a frontmatter name:`);
    expected.push(name, `${plugin}:${name}`);
  }
  assert.deepEqual(
    guardedAgentTypes(),
    expected,
    `${GIT_GUARD_SRC}'s GUARDED_AGENT_TYPES must be exactly the four guarded agents' frontmatter ` +
      "names and their namespaced forms — the harness passes the namespaced spelling (docs/platform-notes.md § (e)), " +
      "and drift from an agent's name: would leave that origin unguarded"
  );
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

test("DESIGN.md §10 no longer rejects the hooks that ship", () => {
  assert.doesNotMatch(
    read(DESIGN_DOC),
    /^- \*\*Hooks in the public plugin\*\*/m,
    "the non-goal was reversed on 2026-08-20 (docs/DECISIONS.md); a shipped component cannot sit in §10"
  );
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

// `CONTRIBUTING.md:136-140` concedes that the config knobs are hand-kept in five copies and
// that no check compares the description text. F13, F15 and F16 were three live instances of
// that class; set equality across all five — the manifest, the configuration hub,
// references/config.md's roster, DESIGN §7's schema and scripts/resolve-knobs.mjs's ROSTER —
// is what stops a fourth instance. Each parse is
// scoped to its own table's header row, never to prose: C10 moves 134 lines out of references/config.md,
// and an assertion coupled to wording would break on an innocent edit and be deleted rather
// than fixed. A table header is a structure that move can carry intact.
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

// DESIGN §7's userConfig schema, parsed from its fenced JSON block into the knob keys it
// enumerates. Sliced structurally (heading → next `## `) so the parse tracks §7 wherever prose
// around it reflows, and JSON.parse'd so the assertion is set membership, not a wording match.
const designKnobs = () => {
  const design = read(DESIGN_DOC);
  const section = design.split("## 7. userConfig Schema")[1]?.split(/\n## /)[0] ?? "";
  const json = section.match(/```json\n([\s\S]*?)\n```/)?.[1] ?? "";
  return Object.keys(JSON.parse(json));
};

test("C6: plugin.json, the configuration hub, references/config.md, DESIGN §7 and the resolver's ROSTER agree on the knob set", () => {
  const manifest = Object.keys(JSON.parse(read(".claude-plugin/plugin.json")).userConfig);
  const options = firstCells(read("docs/configuration/README.md"), "| Option | What it controls | Values | Default |");
  const config = firstCells(read("references/config.md"), "| Knob | Owner | Falls back to |");
  const design = designKnobs();
  const sorted = (keys) => [...keys].sort();

  assert.deepEqual(
    sorted(options),
    sorted(manifest),
    "docs/configuration/README.md's option table and .claude-plugin/plugin.json's userConfig must carry the same keys"
  );
  assert.deepEqual(
    sorted(config),
    sorted(manifest),
    "references/config.md calls itself the single owner of knob resolution, so its knob roster " +
      "must enumerate exactly the keys the manifest ships — an owner that does not list what it " +
      "owns is how F15 and F16 drifted unnoticed"
  );
  assert.deepEqual(
    sorted(design),
    sorted(manifest),
    "docs/design/README.md §7's userConfig schema must enumerate exactly the manifest's keys — " +
      "#10 config parity; a schema section that lags the manifest is how docTrackingPolicy drifted"
  );
  const resolver = ROSTER.map(({ key }) => key);
  assert.deepEqual(
    sorted(resolver),
    sorted(manifest),
    "scripts/resolve-knobs.mjs's ROSTER is what every command resolves through — a key it lacks never reaches a stage"
  );
  assert.deepEqual(resolver, config, "scripts/resolve-knobs.mjs prints knobs: in references/config.md's roster order");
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
  // references/branch.md § Committing owns that list; scripts/branch-names.mjs carries its only
  // runtime spelling, which hooks/workload-sensor.mjs, scripts/wave-setup.mjs and scripts/task-commit.mjs import. Parsed and compared the way C3
  // leg 1 parses dream.mjs's SUBCOMMANDS, so a name added on one side and not the other fails
  // here instead of silently narrowing which cut-points a cycle can be measured against.
  const block = read("scripts/branch-names.mjs").match(/const INTEGRATION_BRANCHES = \[([\s\S]*?)\];/);
  assert.ok(block, "INTEGRATION_BRANCHES array not found in scripts/branch-names.mjs");
  const runtime = [...block[1].matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
  const sentence = read("references/branch.md")
    .match(/on an integration branch — ([\s\S]*?)or one the user names/);
  assert.ok(sentence, "references/branch.md § Committing no longer states the integration-branch list");
  const owned = [...sentence[1].matchAll(/`([a-z-]+)`/g)].map((m) => m[1]);
  assert.ok(owned.length >= 4, `expected the full prose list, got ${owned.length}`);
  assert.deepEqual(runtime, owned,
    "scripts/branch-names.mjs's INTEGRATION_BRANCHES must spell exactly the branches " +
      "references/branch.md § Committing names — it is that prose's only runtime copy");
  const copies = ["scripts", "hooks", "workflows"]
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
  assert.match(read("playbooks/planning-waves.md"), /- plan-counts: planned=<[^>]+> waves=<[^>]+>/,
    "planning-waves.md does not write the `plan-counts:` state line");
});

test("resume.md documents the kind and plan-counts state lines", () => {
  const t = read("references/resume.md");
  assert.match(t, /- kind: <feature\|bug\|refactor\|audit\|docs\|chore>/);
  assert.match(t, /- plan-counts:/);
});

test("finishing-the-cycle frames the workload write as a refresh, not the sole collector", () => {
  const t = read("playbooks/finishing-the-cycle.md");
  assert.match(t, /commit-sensor|workload-sensor|progressively/,
    "finish playbook does not mention the progressive/hook collector");
  assert.match(t, /final refresh|belt-and-suspenders|already written progressively/,
    "finish playbook does not reframe its own workload write as a refresh");
});

// The learn commit-ask is per path: `git check-ignore` picks which just-written artifacts go into
// the commit, never whether the user is asked at all. A repo that ignores one of them — this one
// ignores `docs/devcycle/routing-advisories.md` — would otherwise lose the ask for
// `docs/devcycle/lessons.md` and the promotion records with no prompt at all. Whitespace is
// normalized first so the assertions survive a reflow of the paragraph.
test("learn step 3 gates its commit ask on the doc-tracking policy alone, never on a check-ignore veto", () => {
  const step3 = read("playbooks/learning-from-sessions.md")
    .match(/^3\. \*\*Offer to commit[\s\S]*?(?=^4\. )/m)?.[0]
    .replace(/\s+/g, " ");
  assert.ok(step3, "learning-from-sessions.md has no step 3 commit-ask to check");
  const askAt = step3.indexOf("ask the user");
  assert.ok(askAt > -1, "step 3 no longer asks the user before committing");
  const precondition = step3.slice(0, askAt);
  const rest = step3.slice(askAt);

  assert.match(precondition, /permits tracking/, "the ask lost its doc-tracking policy gate");
  assert.doesNotMatch(precondition, /check-ignore|ignored|veto/,
    "step 3 makes the ignore check a precondition of asking at all, so in a repo that ignores any " +
      "one just-written artifact the whole commit ask disappears with no prompt");
  assert.match(rest, /check-ignore/,
    "step 3 dropped the ignore check — it must still keep a vetoed path out of the commit");
  assert.match(rest, /\bnever (?:cancels|gates|suppresses|skips)\b/,
    "step 3 never says a veto leaves the ask standing, so the conjunction can silently come back");
});

// The stage meter displays these counters, so the numbers it shows must be the ones the reference
// states.
test("the stage-budget constants are the counters references/delegation.md § The stage budget states", () => {
  const section = read("references/delegation.md").split("## The stage budget")[1]?.split(/\n## /)[0] ?? "";
  assert.match(section, new RegExp(`\\*\\*~${STAGE_TOOL_CALLS} tool calls\\*\\*`), "the tool-call counter drifted");
  assert.match(section, new RegExp(`\\*\\*~${STAGE_FILES_READ} files read\\*\\*`), "the files-read counter drifted");
});

test("the stage counters only delegate; the reset rule decides when a session resets (#487)", () => {
  const section = read("references/delegation.md").split("## The stage budget")[1]?.split(/\n## /)[0] ?? "";
  assert.doesNotMatch(section, /stop at the next boundary rather than continuing through it/);
  assert.match(section, /Over budget means one thing: delegate whatever work remains/);
  assert.match(section, /The counters\s+govern what the coordinator does itself; the reset rule below governs when the session resets/);
  assert.match(section, /`scripts\/reset-rule\.mjs`/);
  assert.match(section, /`references\/handoff\.md` owns what a\s+boundary does with the answer, and which reset rules force its context action to a clear\./);
});

const FORCED_CLEAR_READ = 'node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/handoff.md the-ceiling-overrides-the-table';

test("which reset rules force a clear is stated once, and the safety valve and the maintenance hard stop load it (#531)", () => {
  const owner = read("references/handoff.md").split("\n## The ceiling overrides the table\n")[1]?.split(/\n## /)[0] ?? "";
  assert.match(owner, /answers `reset` by the `ceiling` rule, or by\s+the `fallback` rule, the boundary's context action is `Clear \+ \/devcycle:continue`/);
  for (const at of ["references/delegation.md", "playbooks/executing-waves.md", "playbooks/maintaining-the-repo.md"])
    assert.doesNotMatch(read(at), /`reset`\s+by\s+the\s+`ceiling`/, `${at} restates which reset rules force a clear`);
  const ceiling = read("playbooks/maintaining-the-repo.md").split("\n## Fan-out ceiling (binding)\n")[1]?.split(/\n## /)[0] ?? "";
  assert.match(ceiling, /\*\*hard stop on a `reset` that forces a clear\*\*/);
  assert.ok(ceiling.includes(FORCED_CLEAR_READ), "the maintenance hard stop no longer loads which resets force a clear");
});

test("the run-record table says a resume that goes straight to the driver records no start-up (#531)", () => {
  const row = read("references/ledger.md").split("\n").find((l) => l.startsWith("| `reset-cost` |"));
  assert.match(row ?? "", /a resume that goes straight to the driver runs no mark and does no work, so it leaves only its `session-end` row/);
});

test("no subagent budget: no agent, reference or playbook tells a subagent about budget notes or a reset hand-over", () => {
  for (const p of ["agents/implementer.md", "agents/task-reviewer.md", "agents/researcher.md", "references/delegation.md",
    "references/evidence.md", "references/resume.md", "playbooks/executing-waves.md"]) {
    const t = read(p);
    for (const gone of ["status: reset", "Verdict: reset", "Continuation file:", "--continuation", "budget note", "Reset cap", "subagentBudget"])
      assert.ok(!t.includes(gone), `${p} still says ${gone}`);
  }
  assert.doesNotMatch(read("references/evidence.md"), /^Verdict: accept \| needs-changes \| reset$/m);
});

test("subagentBudget is retired: a changelog notice, a retired contract knob, and no surface copy left", () => {
  assert.match(read("docs/configuration/config-changelog.md"), /change: removed\n  key: subagentBudget\n  note: "[^"]+"/);
  assert.ok(JSON.parse(read("tests/fixtures/cycle-format-contract.json")).retiredKnobs.includes("subagentBudget"));
  for (const p of [".claude-plugin/plugin.json", "commands/cycle.md", "commands/continue.md", "references/config.md",
    "docs/configuration/README.md", "docs/design/README.md", "docs/platform-notes.md"])
    assert.ok(!read(p).includes("subagentBudget"), `${p} still names subagentBudget`);
});

// Opt-in integrity: an agent never opts a cycle into drive mode. The `drive:` state row is written
// only by /devcycle:continue at execution start (references/drive.md owns its forms and writers;
// references/resume.md only names the row), and the opt-in ledger line only by the first driven session,
// in continue.md's drive mode. No script, workflow or hook writes either.
test("opt-in integrity: only execution start writes the drive: row, only the first driven session the opt-in ledger line", () => {
  const ROW = "- drive: auto model=";
  const LINE = "outcome=unattended (model=";
  const rowSites = surfaceFiles().filter((p) => read(p).includes(ROW));
  assert.deepEqual(rowSites.filter((p) => p !== "references/drive.md"), [],
    "a surface other than references/drive.md's execution-start writers writes the drive: row");
  const lineSites = surfaceFiles().filter((p) => read(p).includes(LINE));
  assert.deepEqual(lineSites.filter((p) => !["references/ledger.md", "references/resume.md"].includes(p)), ["commands/continue.md"],
    "the opt-in ledger line must be written by commands/continue.md's drive mode and nowhere else");
  const writes = sentences(read("commands/continue.md")).filter((s) => s.text.includes(LINE));
  assert.equal(writes.length, 1, "commands/continue.md writes the opt-in ledger line in more than one place");
  assert.match(writes[0].text, /first driven session/, "the opt-in ledger line is no longer scoped to the first driven session");
  assert.match(writes[0].text, /drive\.optInLogged/, "the first driven session is no longer keyed on wave-setup's drive.optInLogged");
  for (const dir of ["scripts", "workflows", "hooks"])
    for (const name of readdirSync(join(root, dir), { recursive: true }).filter((n) => /\.m?js$/.test(n))) {
      const text = read(`${dir}/${name}`);
      assert.ok(!text.includes(ROW) && !text.includes(LINE), `${dir}/${name} writes the drive: row or the opt-in ledger line`);
    }
});

test("handoff.md marks the handoff ready last at every boundary, forbids naming the clear while work is in flight, and re-marks pending past a boundary", () => {
  const t = read("references/handoff.md");
  const ready = t.indexOf('scripts/handoff-mark.mjs" --state .devcycle/state.md --ready');
  assert.ok(ready > -1, "handoff.md no longer runs handoff-mark.mjs --ready at the boundary");
  const stageLine = t.indexOf("Every boundary also appends one `stage` line");
  assert.ok(stageLine > -1 && ready > stageLine, "the ready mark must come after the run-record stage line");
  assert.ok(ready < t.indexOf("`Context depth:` is measured"), "the ready mark must sit with the boundary sequence, before the block's field rules");
  assert.ok(t.includes("PushNotification"), "handoff.md no longer says who sends a notify: push line");
  const awaitSection = t.slice(t.indexOf("## Await the context action"));
  assert.ok(awaitSection.includes("still running: <n> pending — don't clear yet"), "the in-flight rule is gone");
  assert.ok(awaitSection.includes('scripts/handoff-mark.mjs" --state .devcycle/state.md --pending'), "proceeding past a boundary no longer re-marks pending");
});

test("the unattended knob starts the driver with no question; a denied start prints a ! line; every other value still asks", () => {
  const drive = read("references/drive.md");
  const actions = sectionText(drive, "drive-actions");
  assert.ok(!actions.includes("`drive.recommend`"), "the ask row still reads drive.recommend, which wave-setup no longer prints");
  assert.ok(!actions.includes("asking nothing"), "a drive action still starts the driver asking nothing");
  assert.ok(actions.includes("**Resume unattended** · **Walk the waves manually** · **Leave it stopped**"), "the start confirm is gone");
  assert.ok(!actions.includes("No knob writes an `auto` row"), "drive.md still says no knob writes an auto row");
  assert.ok(actions.includes("an `auto` row when the knob is `unattended`"), "drive.md no longer says the unattended knob writes the auto row");
  assert.ok(actions.includes("`drive.confirm`"), "the start confirm no longer reads drive.confirm");
  const start = sectionText(drive, "the-start-path");
  assert.ok(start.includes('! node "<absolute plugin root>/scripts/drive-execution.mjs" --state "<absolute state path>" --detach'),
    "a denied start no longer prints the ! line");
  assert.ok(start.includes('scripts/handoff-mark.mjs" --state .devcycle/state.md --ready --action started'), "the starting session no longer marks the handoff ready");
  assert.ok(sectionText(drive, "when-the-run-ends").includes("--ready --action stopped --reason"), "a stop for the user no longer notifies");
  const manifest = JSON.parse(read(".claude-plugin/plugin.json"));
  assert.ok(manifest.userConfig.executionMode.description.includes("starts the unattended driver, no question"), "plugin.json no longer says the unattended knob starts the driver with no question");
  assert.ok(read("references/handoff.md").includes("`via=knob`"), "handoff.md no longer names the knob opt-in");
});

test("the stopped-run call in drive.md works with an empty detail and reads the push rule before relaying", () => {
  const ends = sectionText(read("references/drive.md"), "when-the-run-ends").replace(/\s+/g, " ");
  const call = ends.indexOf("--ready --action stopped");
  assert.ok(call > -1, "drive.md no longer marks the handoff for a stop");
  const after = ends.slice(call);
  assert.ok(after.includes("omit `--reason` when `drive.gate.detail` is empty"), "an empty detail still has no way to send the stop notification");
  assert.ok(after.includes("read `${CLAUDE_PLUGIN_ROOT}/references/handoff.md` and relay"), "the watcher is no longer told to read the push rule before relaying");
  assert.ok(!after.includes("no apostrophe ; & |"), "the inert-character list is back");
});

test("an answer that starts the driver on a state with no auto row writes the row first", () => {
  const actions = sectionText(read("references/drive.md"), "drive-actions");
  const gateRow = actions.split("\n").find((l) => l.startsWith("| `gate`"));
  assert.ok(gateRow, "the drive actions table lost its gate row");
  assert.ok(gateRow.includes("write the `auto` row first"), "the gate row no longer writes the auto row before the start path");
  const flat = actions.replace(/\s+/g, " ");
  const rowWriters = flat.indexOf("an answer that starts the driver on a state file with no `auto` row first writes the `auto` row with `via=answer`");
  assert.ok(rowWriters > -1, "drive.md no longer says an answer that starts the driver writes the auto row first");
  assert.ok(flat.slice(rowWriters).includes("**Resume unattended**, **Restart unattended**"), "the row-writer sentence no longer names the gate answers");
});

test("a closed cycle is never marked pending: continue.md stops on closed: before the --pending mark", () => {
  const resume = sectionOf(read("commands/continue.md"), "Resume");
  const closed = resume.indexOf("`closed:`");
  const pending = resume.indexOf("handoff-mark.mjs\" --state <the chosen state file> --pending");
  assert.ok(closed > -1 && pending > -1, "continue.md § Resume lost its closed: stop or its --pending mark");
  assert.ok(closed < pending, "continue.md marks a stage pending before it stops on a closed cycle");
});

test("the handoff row: cycle and continue mark the stage pending, continue asks the not-ready question resume.md owns, and over budget waits for in-flight work", () => {
  assert.ok(read("commands/cycle.md").includes('scripts/handoff-mark.mjs" --state .devcycle/state.md --pending'), "cycle.md no longer marks its first stage pending");
  const cont = read("commands/continue.md");
  assert.ok(cont.includes('scripts/handoff-mark.mjs" --state <the chosen state file> --pending'), "continue.md no longer marks the resumed stage pending");
  assert.ok(cont.indexOf("--pending") > cont.indexOf("**Depth check first.**"), "continue.md marks pending before its depth check");
  assert.ok(cont.includes("`handoff.ask`"), "continue.md § Execution resume no longer reads handoff.ask");
  assert.ok(cont.includes("`handoff: pending`"), "continue.md step 2a no longer reads resume-check's handoff line");
  const resume = read("references/resume.md");
  assert.ok(resume.includes("**Resume anyway** · **Stop**"), "resume.md no longer holds the not-ready question");
  assert.ok(resume.includes("Five optional rows sit outside the template"), "resume.md's optional-row count is stale");
  assert.match(read("references/delegation.md"), /a stage never pauses mid-flight/, "the stage budget no longer says the boundary waits for in-flight work");
});

// --- /devcycle:stop: what its text must keep, because a stop that hesitates or cannot load TaskStop fails ---

test("commands/stop.md acts at once, states the literal TaskStop input, and runs only stop-cycle.mjs", () => {
  assert.ok(existsSync(join(root, "commands/stop.md")), "commands/stop.md must exist");
  const text = read("commands/stop.md");
  assert.match(text, /^disable-model-invocation: true$/m);
  assert.match(text, /act\s+immediately/);
  assert.match(text, /Ask nothing and confirm nothing/);
  assert.ok(text.includes('`{"task_id": "<id>"}`'), "the literal TaskStop input is what survives a denied ToolSearch");
  assert.ok(text.includes("`select:TaskStop`"), "the one search the guard allows");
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
  assert.ok(sectionOf(cont, "Execution resume").includes("`state.stopped`"), "§ Execution resume no longer reads state.stopped");
  const resumeRef = read("references/resume.md");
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
  assert.match(t, /formatQuestion/);
  assert.match(t, /formatReport/);
  assert.match(t, /cycle-format/);
  const resume = read("references/resume.md");
  assert.match(resume, new RegExp(`^- format: ${CURRENT_FORMAT}$`, "m"));
  assert.match(resume, /^## The format row$/m);
  const drive = read("references/drive.md");
  assert.match(drive, /`plugin-updated`/);
  assert.match(drive, /`cycle-format`/);
  assert.match(read("playbooks/finishing-the-cycle.md"), /format-backup-\*/);
  assert.match(read("references/config.md"), /`knob-renamed:`/);
});

test("the sliced brief and the implementer both carry the report's claim-marker sentence (#333)", () => {
  const sentence = "Every `path.ext:line` reference and every count in your report carries `(verified: <command>)` or " +
    "`(assumption)` on the same line or an adjacent one — that is what `authored-claims-check.mjs` flags.";
  for (const file of ["playbooks/executing-waves.md", "agents/implementer.md"])
    assert.ok(read(file).replace(/\s+/g, " ").includes(sentence), `${file} must carry the claim-marker sentence`);
});

// #412: a session that skims continue's execution resume meets the drive step before any gate, and
// only a walk's output is walked; a session that writes a manual row re-runs wave-setup for it.
test("continue names action: \"drive\" before its execution-resume gates and walks only action: \"resume\"", () => {
  const section = read("commands/continue.md").split("\n## Execution resume\n")[1].split("\n## ")[0];
  const drive = section.indexOf('Under `action: "drive"` the drive step decides and nothing is\nwalked from it.');
  assert.ok(drive > -1, "§ Execution resume no longer says action: \"drive\" walks nothing");
  assert.ok(drive < section.indexOf('\n- `action: "stop"`'), "action: \"drive\" comes after the gate list");
  assert.ok(section.includes('Only `action: "resume"` is walked'), "the walk no longer reads as the exception");
  const manual = sectionText(read("references/drive.md"), "drive-actions").split("\n").find((l) => l.startsWith("| `manual`"));
  assert.ok(manual?.includes("re-runs `wave-setup.mjs` and takes only `tasks`, `dispatchable`, `wave` and `entryLines`"),
    "a written manual row no longer re-runs wave-setup for its walk fields");
});

test("planning-waves runs the decision table and honours planningStrategy", () => {
  const section = read("playbooks/planning-waves.md").split("## Delegated planning — thresholds")[1]?.split(/\n## /)[0] ?? "";
  assert.match(section, /`planningStrategy` on the `knobs:` line forces the drafting arm/);
  assert.match(section, /scripts\/plan-strategy\.mjs/);
  assert.match(section, /stage-log key `drafting-plan`/);
  for (const arm of ["inline", "checkpointed", "grouped", "status-quo", "auto"]) assert.ok(section.includes(`\`${arm}\``), `the section names \`${arm}\``);
  assert.doesNotMatch(section, /grouped-fork/, "the fork arm was dropped (docs/decisions/README.md, 2026-11-22)");
  assert.doesNotMatch(read("references/delegated-planning.md"), /grouped-fork|\*\*Fork arm\.\*\*/, "the fork arm's reference paragraph went with it");
  assert.match(section, /`plan-group-<k>`/);
  assert.match(read("references/stage-log.md"), /`drafting-plan` \(`--data` `strategy`, `groups`, `drafters`, `est`, `spent`, the planning dollars spent before the cut, and `cut`, the task-cut path\)/);
  assert.match(read("references/stage-log.md"), /`plan-group-<k>`/);
  assert.match(read("references/config.md"), /\| `planningStrategy` \| `playbooks\/planning-waves\.md` \| `auto` — the decision table, `scripts\/plan-strategy\.mjs` \|/);
  const flatSection = section.replace(/\s+/g, " ");
  for (const phrase of [
    "--planningStrategy <value> --sessionModel <id>",
    "(omit the flag when the probe fails)",
    'scripts/plan-stats.mjs" spent --state .devcycle/state.md',
    "as stage-log key `drafting-plan`",
  ]) assert.ok(flatSection.includes(phrase), `§ Delegated planning — thresholds no longer says: ${phrase}`);
  assert.ok(flatSection.indexOf('plan-stats.mjs" spent') < flatSection.indexOf("as stage-log key `drafting-plan`"), "spent is read before the drafting-plan row is logged");
});

// #450: the projected-cost gate, the mid-planning checkpoint and the handoff's planning: line. Each
// phrase names a real field or command of plan-strategy, plan-stats, plan-resume or interface-lock.
test("planning prints the projection, asks over planningBudgetUSD, checkpoints mid-stage and hands off the plan-stats line", () => {
  const flat = (text) => text.replace(/\s+/g, " ");
  const playbook = read("playbooks/planning-waves.md");
  const section = flat(playbook.split("\n## Projected cost, budget and checkpoints\n")[1]?.split("\n## ")[0] ?? "");
  assert.ok(section, "planning-waves.md lost § Projected cost, budget and checkpoints");
  for (const phrase of [
    "print the decision table's `projection`: its `dispatches`, its `tokens`, `$<usd>`, and whether it is calibrated (`projection.calibrated`)",
    "When `planningBudgetUSD` on the `knobs:` line is above `0` and `projection.usd` exceeds it, ask one AskUserQuestion, **Proceed** · **Switch strategy** · **Reduce scope**",
    "labelling the figure \"uncalibrated\" while `projection.calibrated` is false",
    "Print the output's `warnings` with the figure: one means it was priced on the default session model.",
    "log the answer as stage-log key `budget-answer` with `--data`",
    "`inline` and `checkpointed` log `plan-draft-<n>` as each task file lands",
    'scripts/read-section.mjs" references/delegated-planning.md the-context-pack',
    'scripts/depth-probe.mjs"` under `checkpointed` after each `plan-group-<k>`',
    "under `inline` after each `plan-draft-<n>` until it has checkpointed once",
    "log `plan-checkpoint-<k>`",
    "--state .devcycle/state.md --ready --action clear --completed 'planning group <k> of <m>'",
    "whose first field is `Session ended mid-planning: group <k> of <m>`, with the context action `Clear + /devcycle:continue`",
    "drafts from the `missing` and `nextGroup` of the `plan-resume.mjs` call",
    "either logs `drafting-plan` again with every field, `spent` included",
  ]) assert.ok(section.includes(phrase), `§ Projected cost, budget and checkpoints no longer says: ${phrase}`);
  assert.ok(section.indexOf("log `plan-checkpoint-<k>`") < section.indexOf("handoff-mark.mjs"), "the checkpoint must be logged before the handoff is marked ready");
  assert.ok(!section.includes("node \"${CLAUDE_PLUGIN_ROOT}/scripts/plan-resume.mjs\""), "references/resume.md holds plan-resume's one invocation; the playbook cites it");
  const handoff = flat(playbook.split("\n## Handoff — required final output\n")[1] ?? "");
  const stats = handoff.indexOf("scripts/plan-stats.mjs");
  assert.ok(stats > handoff.indexOf("before the handoff's `handoff-mark.mjs` ready mark"), "plan-stats must run before the ready mark");
  assert.ok(handoff.indexOf("`stage: execution`") < stats, "plan-stats must run after the stage: rewrite");
  assert.ok(handoff.includes("prints, as its second line, the `planning:` line the block carries verbatim"), "the handoff no longer carries plan-stats's planning: line");
  const ref = flat(read("references/handoff.md"));
  assert.ok(ref.includes("the second line `scripts/plan-stats.mjs` prints, verbatim: `planning: strategy=<s> drafters=<n> est=$X actual=$Y`"),
    "handoff.md no longer puts the planning: line in the planning block");
  const log = read("references/stage-log.md");
  assert.ok(log.includes("`budget-answer` (`--data` the answer)"), "stage-log.md lost budget-answer");
  assert.ok(log.includes("`plan-checkpoint-<k>`"), "stage-log.md lost plan-checkpoint-<k>");
  assert.match(read("references/ledger.md"), /\| `plan-stats` \|[^\n]*`specReview`, `estUsd` and `coordinatorDepthPct` \|/,
    "the plan-stats ledger row no longer names estUsd and coordinatorDepthPct");
  for (const file of ["references/delegated-planning.md", "agents/plan-drafter.md"])
    assert.match(flat(read(file)), /scripts\/interface-lock\.mjs" check <work dir> --tasks <(its|your) task numbers>`/, `${file} lost the scoped drafter self-check`);
});

test("the planning checkpoint and the run-record table follow the reset rule", () => {
  assert.match(read("playbooks/planning-waves.md"), /When its `reset:` answer is `reset` or `reset-at-boundary`, log `plan-checkpoint-<k>`/);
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
  assert.match(ref, /No builder check/);
  const cycle = read("commands/cycle.md");
  const step = cycle.slice(cycle.indexOf("4. **brainstorm**"), cycle.indexOf("5. **planning**"));
  assert.ok(step.includes("${CLAUDE_PLUGIN_ROOT}/references/brainstorm-ticket.md"), "step 4 must cite the ticket-as-spec owner");
  assert.match(read("references/README.md"), /^\| `brainstorm-ticket\.md` \|/m);
});

test("single scales to the diff: the combined lens plan is documented where single is, and recorded", () => {
  const code = read("playbooks/reviewing-code.md");
  const s3 = code.slice(code.indexOf("## 3. Engine selection"), code.indexOf("## 4. "));
  assert.match(s3, /Under `lensPlan: combined`/);
  assert.match(s3, /refutation reader runs only when it returned findings/);
  assert.ok(s3.includes("[--lensPlan full]"));
  assert.ok(read("playbooks/reviewing-the-branch.md").includes("--riskLenses <none|added|added-driven|skipped> --lensPlan <combined|full>"));
  assert.match(read("references/ledger.md"), /`lensPlan: combined\|full`/);
  assert.ok(read("playbooks/taking-the-fast-path.md").includes("--lensPlan full"));
});

test("a resume names its stage on the session row; planning asks for fewer, larger waves", () => {
  const cont = read("commands/continue.md");
  assert.ok(cont.includes('--kind session --sessionId "$CLAUDE_CODE_SESSION_ID" --stage <the state file\'s stage:>'));
  assert.ok(cont.includes('--kind session --sessionId "$CLAUDE_CODE_SESSION_ID" --stage execution'));
  assert.match(read("references/handoff.md"), /Bias control at branch review lives in `playbooks\/reviewing-code\.md` § 4/);
  const waves = read("playbooks/planning-waves.md");
  assert.match(waves, /\*\*Fewer, larger waves\.\*\*/);
  assert.match(waves, /When a brief cannot be made self-contained, prefer the smaller context: a longer wave sequence beats a stuffed brief\./);
});
