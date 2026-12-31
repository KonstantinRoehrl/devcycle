# Verifying On-Device

## Overview

Rendered outcomes — how the UI looks, feels, and behaves on a real device — have no proving
command; the human walking the running app is the verification command. Claiming one from a
script, a screenshot, or a code reading is an unverified completion claim
(background: `superpowers:verification-before-completion`).

This playbook is the on-device stage proper — walkthrough, gate, handoff — run in a fresh
session after the branch review. Report per `${CLAUDE_PLUGIN_ROOT}/references/output.md`.

Read this stage's lessons: `node "${CLAUDE_PLUGIN_ROOT}/scripts/dream.mjs" --lessons on-device`. No store, no output.

## Checklist source

Two sources, one engine. Which one applies is settled before the walkthrough begins;
everything after is identical either way.

**Plan-derived (in-cycle).** `playbooks/executing-waves.md` produced
the checklist during execution; read its path from the `checklist:` field of
`.devcycle/state.md`. When that field reads `none` because branch review's trace found a
rendered surface, generate one diff-derived, as below, and write and record it where
`${CLAUDE_PLUGIN_ROOT}/references/checklist.md` § Paths puts that case.

**Diff-derived (standalone, `/devcycle:verify <branch>`).** No checklist exists yet: generate
one from the branch, **automatically — there is no confirmation step**, because the branch is
the whole instruction.

- *Base and changed files*: follow "Deriving a branch's file set" in
  `${CLAUDE_PLUGIN_ROOT}/references/branch.md`. Its merge-base guard is what keeps the
  walkthrough from being handed a file set built from local uncommitted edits.
- *Affected UI areas*: run § Applicability of `${CLAUDE_PLUGIN_ROOT}/references/checklist.md`
  over that file set. On `nothing renders (<reason>)`, write no checklist and report the stage
  not applicable with that reason.
- *Generation*: follow `${CLAUDE_PLUGIN_ROOT}/references/checklist.md`, header lines and each
  item's `Tier:` included. Its `Where:` and `How to get there:` fields are required here: without
  a plan, nothing else tells the human where to look.

Generating the checklist needs only git refs; the walkthrough needs the branch's files on
disk. When `<branch>` is not the current checkout, generate the checklist, say so plainly, and
offer two ways forward — this stage switches the checkout in neither:

- **The user checks the branch out** in the current checkout; or
- **a throwaway worktree**, offered exactly as `${CLAUDE_PLUGIN_ROOT}/references/branch.md`
  says to offer one. On acceptance, run the rest of the stage from that worktree. The
  checklist stays at its scratch path in the **invoking** checkout, so removing the worktree
  does not take the run's only artifact with it.

Either way this stage launches the app itself, from the checkout it runs in (§ The walkthrough, step 1).

## The walkthrough

Runs in a **fresh session** — it needs only the checklist path and the branch, nothing from
the implementation conversation. Its model cannot be routed from inside it, so the
recommendation travels producer-side: the branch-review handoff carries a `Start the fresh
session on <model>` line, resolved from `subagentModel` for the `walkthrough` role per
`references/model-routing.md`. Where that setting is `auto` rather than a pinned id, the
walkthrough takes the session tier (`references/model-routing.md` § Roles).

§ The gate decides which of steps 2, 4 and 5 run.

**In-cycle, log each verdict as it resolves,** so a stopped walk resumes where it stood.
The keys and the `--data` quoting are what
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/stage-log.md the-rule && node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/stage-log.md on-device`
print. Each `(auto)` tick, waive and per-item human verdict:
`node "${CLAUDE_PLUGIN_ROOT}/scripts/stage-log.mjs" log --state .devcycle/state.md --stage on-device --key item-<n> --data '{"line":"<its report line>","round":<round>}'`,
`<n>` being the item's `#<n>` and `<round>` 0 on the first walk or the fix round's number on a re-walk.
The batch's answer is one call: `--key batch-answer --data '{"lines":{"<n>":"<its report line>"},"round":<round>}'`.

**Entering a walk,** read them back with `node "${CLAUDE_PLUGIN_ROOT}/scripts/stage-log.mjs" read --state .devcycle/state.md --stage on-device`.
An item with a line for this walk's round keeps that verdict and is not driven, proposed or asked again:
it is the user's or the driver's recorded observation. A `batch-answer` for this walk's round is not asked
again. Step 1 still runs, and the announce line counts only what remains. The results report
holds the recorded lines and the new ones.

1. **Launch.** Run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/checklist.md launch-contract`
   and follow it from the checkout this stage runs in, through
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/on-device-launch.mjs"`: first `stop`, which ends whatever
   an earlier session left running, then `start --cmd '<command>'` once per `Launch:` line, then
   `ready` with the checklist's `Ready:` check (`--url <url>` or `--log-match <regex>`). When `stop` exits non-zero, it names each pid it could not stop and what to do: hand that output to the human as a human-required step, and run `start` only once they say those processes are stopped. When
   `start` or `ready` fails, show the human its output and have them start the app; continue
   once they say it is up.
2. **Agent pass** (`auto`, `auto-ok`). Dispatch `devcycle:on-device-driver` with the launched URL
   and every `structural` and `agent-observable` item. It runs on this session's model, the one
   `subagentModel` recommended above for the `walkthrough` role. The driver reports observations, never a verdict. When it
   returns `blocked` with a browser list, ask once (AskUserQuestion): one option per browser, this
   computer's first, then **Open a confirmation screen in every connected Chrome extension**, and
   re-dispatch it with the chosen `deviceId` or that request. Run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/checklist.md tiers` and apply
   it to what the driver reported.
3. **Announce the gate.** One line, before the first question: the gate, why it applies, and the
   split, e.g. `onDeviceGate=auto (default); driver available: 4 structural items auto-checked,
   3 proposed for one confirmation, 2 for you one by one`. Offer every `Feasibility:` item for a
   waive in the same message, before any item is walked.
4. **Batch** (`auto`; under `auto-ok`, the observed failures only). Put every `agent-observable`
   item and every observed failure into ONE question: per item, the proposed verdict (with a
   severity for a `FAILED`), a one-line observation and the evidence path. Options: **Confirm
   all**, or Other, naming the items to override and their verdicts. List the `(auto)`-ticked
   items in the same message; they need no answer.
5. **Human pass** (`auto`: the `needs-eyes` items; `human-required`: every item), under the
   interview rule below.
6. **Teardown.** Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/on-device-launch.mjs" stop` whenever the
   stage ends: complete, blocked, or stopped for a user decision.

**No driver** (claude-in-chrome not connected, or its browser still unreachable after that choice): nothing is ticked `(auto)`, every item goes to
the human pass, and the announce line says so (`driver unavailable: all N items are yours`).

Interview rule: **one question per checklist item, never batched** for every `needs-eyes` item, and for
every item under `human-required`. This is a deliberate exception to devcycle's batched-interview
standard, because findings quality drops when items are bundled. Each question covers exactly
one item and tells the human how to observe it (where to click, which viewport, which theme).
Wait for the verdict before the next item. A verdict given via Other, in the batch or on one
item, appends `user-correction-at-gate` on the in-cycle entry, where a run record exists, and
nothing on standalone `/devcycle:verify` — `references/ledger.md` owns that condition. Under
`human-required` the driver may still observe an item to help the human; the human still gives
every verdict.

The walkthrough ends with an agent-actionable results report, one line per item, plain
language, symptom first. Run
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/checklist.md verdicts` for its
words and markers:

```markdown
## On-device results: <feature>
- #<n> <item>: passed (auto: .devcycle/evidence/<file>) — <what the driver read>
- #<n> <item>: passed (confirmed from batch) — <what the agent observed>
- #<n> <item>: passed — <what the user confirmed seeing>
- #<n> <item>: FAILED — <what the user sees instead> — severity: <high|medium|low>
- #<n> <item>: waived — <the reason>
- #<n> <item>: unverified — <why no one could observe it>
```

`<n>` is the item's 1-based position in the checklist. Write every `FAILED` line in exactly that
shape, the word plain `FAILED` and the symptom ending `(evidence: <path>)` when the driver
captured one: `on-device-routing.mjs` joins on it. In-cycle, write the report to the path
`references/checklist.md` § Paths pins; a standalone run writes no results file and reports the
same lines in its handoff (§ Standalone runs).

## The gate

Read `onDeviceGate` from the `knobs:` line as
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/config.md reading-a-knob-in-a-stage`
prints. What each resolved value means here:

| Value | Agent pass | The human answers | The stage is complete when |
| --- | --- | --- | --- |
| `auto` (default) | yes | the batch and the `needs-eyes` items | every item has an `(auto)` tick, a confirmed batch verdict, or a per-item human verdict |
| `human-required` | none; the driver may observe an item to help the human | every item, one question each | every item has a human verdict |
| `auto-ok` | yes | only the batch of observed failures, when there are any | the agent pass has run and every observed failure has a human verdict; every other item without an `(auto)` tick is listed in the handoff as `unverified` residue |

`auto-ok` relaxes the closing condition, never the reporting: the handoff still states which
happened — a human pass, or a close without one and what stayed unverified. It never licenses
reporting a walkthrough that did not run as done, and never fakes a checkmark.

**A delegated walk.** When the user tells this session to walk the checklist itself ("walk it
yourself", "you check them", "just run them"), that instruction is the answer: confirm nothing. The
gate is `auto-ok` for the rest of this cycle, whatever `onDeviceGate` says, `human-required`
included, and `auto-ok`'s rules apply unchanged: every item without an `(auto)` tick and without an
observed failure is `unverified`. In-cycle, append one ledger line,
`task=on-device event=user-decision outcome=delegated-walk (auto-ok) ref=<the checklist path>`; a
resumed walkthrough and every fix-round re-walk read it as `on-device-routing.mjs`'s `delegated` and
keep `auto-ok` without asking. A standalone run applies it to that run only and writes no line.
Step 3's announce line becomes `delegated walk (auto-ok for this cycle): N auto-checked, F observed
failures for you, U left unverified`. With no driver connected, ask once: **Connect the driver and
retry** · **Walk it yourself** (the human pass under the knob's gate) · **Close all as unverified**,
the last reported in the handoff as a walk that did not run, never as done. An Other answer appends
`user-correction-at-gate` (`references/ledger.md`).

## Failed items

In-cycle, on entry, first rewrite each results-report line from the latest `item-<n>` line or
`batch-answer` with a `round` above 0, so a re-walk a stop interrupted is not walked again. Then run
`node "${CLAUDE_PLUGIN_ROOT}/scripts/on-device-routing.mjs" --state .devcycle/state.md --cap <cap>`,
on entry and again once the results report is written. `<cap>` is the branch review's round cap: read
it in `${CLAUDE_PLUGIN_ROOT}/playbooks/reviewing-the-branch.md` § Configuration. One figure bounds both
fix loops, a deliberate deviation from `references/loops.md`'s "a number, in the loop's own text". On
entry, `undecided` items go straight to the question below, with no re-walk, and `toFix` items run a
fix round; with neither, walk as § The walkthrough says.

**The question.** While `undecided` is non-empty, the stage does not hand off to finish. Ask one
AskUserQuestion listing each by `#<n>`, severity and its one-line symptom: **Fix them on this branch
now** · **Waive them** (with a reason) · **Accept them as known carry-overs**. A per-item split comes
through Other, which appends `user-correction-at-gate` (`references/ledger.md`). Record one ledger
line per item, `task=on-device event=user-decision outcome=failed-item #<n> <item text>: fix|waive (<reason>)|accept ref=<the results path>`.
Any `fix` keeps `stage: on-device` and ends the session with a handoff whose `Carry-overs:` ends
`Start the fresh session on <model>.`, `<model>` being what `subagentModel` resolves to for the
`branch-review` role per `references/model-routing.md`, the tier branch review used.

**A fix round.** `<round>` is the number logged on this round's line, the script's `round` plus one,
so the first round's ids are `on-device-fix-1-<n>`. Log
`task=on-device event=review-round outcome=round <round> ref=<the spec: path>` before any dispatch.
Each `toFix` item goes to a fresh `devcycle:implementer` dispatch with task id
`on-device-fix-<round>-<n>`, `<n>` being the item's `#<n>`; its brief carries the item, the observed symptom, the evidence path,
the spec path and an `**Evidence:**` class line, and never asks it to commit. Commit each fix on
receipt, following `references/commit-convention.md`, then review `<pre-fix HEAD>..<fix commit>` with the engine and lenses that
`.devcycle/reports/branch-review.md`'s `Engine:` and `Risk:` lines record (`single` when the file
is missing); the re-review reruns `select`, which rewrites `.devcycle/review/decision.json`, and fixes a blocking finding inside the same round. Relaunch the app (step 1's `stop`,
`start`, `ready`) and re-walk only the fixed items, under the same gate as the first walk; each keeps
its report line, now `passed (re-walk, round <round>)`, still plain `FAILED` (the round lives in
the ledger, not the line), or, under `auto-ok` or a delegated walk, `unverified (re-walk, round
<round>) — <why no one could observe it>` for a fixed item with no `(auto)` tick and no observed
failure. That is no longer `FAILED`, so it leaves finish's guard; it is never `passed`, and a
`needs-eyes` item is `passed` only on a human verdict.

**Loop exit.** Write `.devcycle/findings/on-device-fix-status.md` in `references/loops.md`'s shape —
never a resume input: `resolved` once every fixed item re-walked `passed`; an `unverified` re-walk is carried residue, so
`exhausted-with-residue` with the same `carried-to`. With `atCap` and items
still `FAILED`, ask the question again for those only, offering waive or accept and, only on the
user's explicit grant, more rounds, recorded as `task=on-device event=user-decision outcome=review-cap extended to <n> ref=<the spec: path>`;
accepting residue writes `exhausted-with-residue` with `carried-to: finish carry-overs + PR body`.

## Standalone runs

`/devcycle:verify <branch>` is not a pipeline stage and owns no cycle. It **must not create,
read-modify, or write `.devcycle/state.md`** — an existing state file belongs to somebody
else's in-flight cycle, exactly as `playbooks/writing-the-findings-document.md`'s
standalone rule establishes. The checklist is scratch at the diff-derived path
`${CLAUDE_PLUGIN_ROOT}/references/checklist.md` pins, handled as that file states, and its
path goes in the handoff and nowhere else. Everything else — walkthrough, interview rule,
gate, results report — is unchanged: a standalone run is a different source for the checklist,
not a different standard for verifying it. § Failed items does not apply: a standalone run
reports its `FAILED` items in the handoff, and a delegated walk covers that run only. It logs nothing
to the stage log, which needs a state file, so a stopped standalone walk starts over.

With no state file, the browser guard learns of this walk from a mark. Before § The walkthrough,
step 1, run `node "${CLAUDE_PLUGIN_ROOT}/scripts/on-device-launch.mjs" walk` from the invoking
checkout, so the guard sends this session's browser calls to the driver. When the walk ends
(complete, blocked, or stopped for a user decision), run
`node "${CLAUDE_PLUGIN_ROOT}/scripts/on-device-launch.mjs" walk-end` from the invoking checkout: it
removes this session's mark, which `stop` keeps. Report a failed `walk` and carry on with the
walkthrough.

## Handoff

The two paths differ in one thing, the state file:

- **In-cycle:** end the stage with the boundary call, which writes the state file:
  `--completed on-device`, then `--next finish` once `on-device-routing.mjs` reports no `undecided`
  and no `toFix` item (plus `--outcome skipped` when this stage judged itself not applicable);
  otherwise `--next on-device --outcome partial` (§ Failed items).
- **Standalone:** write no state file, set no stage, run no boundary call and mark nothing; write
  the block yourself, naming the branch, the checklist path, and the results instead.

In-cycle, run the boundary call
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/handoff.md at-a-boundary && node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/handoff.md await-the-context-action-never-run-past-a-recommended-compact-or-clear`
print. A standalone run writes the block itself, as
`node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/handoff.md writing-the-block-yourself && node "${CLAUDE_PLUGIN_ROOT}/scripts/read-section.mjs" references/handoff.md at-a-boundary`
print. Both carry the same contents:

- `Artifacts:` the checklist path and the results report path — or `none (no rendered
  surface)` when this stage judges itself not applicable. Evidence the driver captured
  (DOM dumps, console output, screenshots) lives under `.devcycle/evidence/`.
- `Carry-overs:` waived and accepted failed items with severity and the results report path,
  unverified residue under `auto-ok` (re-walked fixes included), the skip reason when skipped, or `none`.
