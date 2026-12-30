# The pipeline

Stage-level view of devcycle's full cycle: every stage, gate, loop, triage branch, and handoff.
For which commands exist and the guided-vs-standalone split between them, see the top-level
[`README.md`](../../README.md). For a playbook's own internal steps, see `docs/playbooks/`. For
why the pipeline is shaped this way, see `docs/design/`.

```mermaid
---
title: devcycle pipeline — stage-level flow
accDescr: Stage-level flowchart of devcycle's full cycle, from the eight entry commands through triage, scoping, audit, diagnosis, brainstorm, planning, execution, branch review, and on-device verification, down to finish. Diamonds mark genuine decisions and gates; cylinders mark stored artifacts; pills mark standalone commands and terminal points.
---
flowchart TD
    CYCLE(["/devcycle:cycle request"]):::tool
    CONT(["/devcycle:continue"]):::tool
    REVIEWCMD(["/devcycle:review — branch:name, this repo, or paths"]):::tool
    VERIFYCMD(["/devcycle:verify branch"]):::tool
    DOCTORCMD(["/devcycle:doctor — optional --all"]):::tool
    ONBOARDCMD(["/devcycle:onboard"]):::tool
    LEARNCMD(["/devcycle:learn — optional --preview"]):::tool
    RECONCILE(["/devcycle:reconcile"]):::tool

    CYCLE --> STATE("Step 0 · state file<br/>root · branch · request · first-run config"):::stage
    STATE --> TRIAGE{"Triage<br/>maturity · kind · size"}:::stage
    CONT -. "re-derives position from .devcycle/state.md<br/>and re-enters at any stage below — this is how<br/>a cycle crosses every boundary that clears" .-> TRIAGE

    TRIAGE -->|"rough idea"| SCOPING
    TRIAGE -. "mature input — scoping skipped" .-> BRAINSTORM
    TRIAGE -->|"audit-shaped request"| AUDIT
    TRIAGE -. "trivial or routine, after you confirm" .-> FAST

    SCOPING("Scoping<br/>batched interview · dispatched repo research · confirm the picture · hard stop"):::stage
    SCOPING --> A_SCOPE[("confirmed scope")]:::structural
    A_SCOPE --> ISBUG{"bug with no known cause?"}:::stage
    ISBUG -->|yes| DIAG
    ISBUG -. "no — diagnosis skipped" .-> BRAINSTORM

    DIAG("Diagnosis<br/>reproduce · isolate · establish the cause"):::stage
    DIAG --> A_DIAG[("root-cause report")]:::structural --> BRAINSTORM

    AUDIT("Audit<br/>scope + dispatched discovery · criteria gate with audit plan · sweep · fourteen-field findings"):::stage
    AUDIT --> A_AUDIT[("ranked findings document")]:::structural
    A_AUDIT -->|"in cycle — you pick findings to act on"| BRAINSTORM
    A_AUDIT -. "in cycle — nothing picked" .-> STOP
    A_AUDIT -. "standalone — the audit stops here, it starts nothing" .-> AUDITSTOP(["findings document delivered"]):::tool
    A_AUDIT -. "each finding you act on starts its own new cycle" .-> CYCLE

    BRAINSTORM("Brainstorm<br/>design dialogue · approaches · spec self-review · claims review · your approval"):::stage
    BRAINSTORM --> A_SPEC[("approved spec")]:::structural --> PLANNING

    PLANNING("Planning<br/>feasibility gate · dispatched research · task cut · dependencies · dispatch map · your approval"):::stage
    PLANNING -. "NO-GO — blocking unknown" .-> STOP
    PLANNING --> A_PLAN[("approved wave plan")]:::structural --> IMPL

    subgraph EXECUTION["Execution — wave by wave"]
        IMPL("implementer<br/>one task brief · test-first"):::stage
        REVIEW("task-reviewer<br/>produces the diff itself · reads the evidence files"):::stage
        GATE{"green gate<br/>coordinator re-runs the tests itself"}:::stage
        COMMIT("commit + ledger entry"):::stage
        CHK("checklist generated<br/>the moment rendered changes land"):::stage
        IMPL --> REVIEW
        REVIEW -->|rejected| IMPL
        REVIEW -->|accepted| GATE
        GATE -->|fails| IMPL
        GATE -->|passes| COMMIT
        IMPL -. "rendered change" .-> CHK
    end

    COMMIT --> A_EXEC[("committed, reviewed tasks")]:::structural
    CHK --> A_CHK[("on-device checklist")]:::structural
    A_EXEC --> BREVIEW

    BREVIEW("Branch review<br/>fresh reviewer · decides whether on-device applies"):::stage
    BREVIEW --> A_BREV[("review verdict")]:::structural
    A_BREV -->|"findings — bounded rounds"| IMPL
    A_BREV -->|accepted| ONDEV
    A_BREV -. "nothing renders — on-device skipped" .-> FINISH

    ONDEV("On-device verification<br/>launches the app · driver first · one batch to confirm · needs-eyes items one per question"):::stage
    A_CHK -.-> ONDEV
    ONDEV --> A_ONDEV[("results report")]:::structural
    A_ONDEV -->|"in cycle"| FINISH
    A_ONDEV -. "standalone — ends at the report, no cycle to finish" .-> VERIFYSTOP(["results report delivered"]):::tool

    FAST("Fast path<br/>in-session implementation · one task-reviewer pass"):::stage --> FINISH

    FINISH("Finish<br/>resolve gitPolicy · apply the external clamps · clear ephemeral artifacts · hand back"):::stage
    FINISH --> A_FIN[("branch, pushed branch, or PR")]:::structural --> STOP(["cycle closed"]):::tool

    REVIEWCMD -. "standalone — same engine, starts no cycle" .-> AUDIT
    VERIFYCMD -. "standalone — checklist from the branch diff" .-> ONDEV
    DOCTORCMD -. "standalone — profiles cost/depth, starts no cycle" .-> DOCTORSTOP(["report delivered"]):::tool
    ONBOARDCMD -. "standalone — scaffolds the repo, starts no cycle" .-> ONBOARDSTOP(["scaffold written"]):::tool
    LEARNCMD -. "standalone — mine, propose, confirm, land; starts no cycle" .-> LEARNSTOP(["promotions applied"]):::tool
    LEARNCMD -. "--preview — stops at the artifact, lands nothing" .-> PREVIEWSTOP(["candidates delivered"]):::tool
    RECONCILE -. "standalone — triage a PR's review into fixes and consented replies, off the pipeline walk" .-> RECONCILESTOP(["fixes committed, replies posted"]):::tool

    subgraph DELEG["Inside every stage — who does the work"]
        DUTY["the coordinator keeps only these:<br/>interviews · dispatches · the green gate<br/>commits · ledger · state file · handoff blocks"]:::structural
        RSCH["everything else is a dispatch:<br/>searching · mapping · reading source<br/>producing diffs · drafting fix briefs"]:::structural
        ENV[("returns an envelope — paths and counts,<br/>never the file contents")]:::structural
        DUTY --> RSCH --> ENV --> DUTY
    end

    subgraph LEGEND["Legend"]
        L1("a pipeline stage"):::stage
        L2{"a genuine decision or gate"}:::stage
        L3[("a stored artifact — files-as-state")]:::structural
        L4(["a standalone command, or a terminal point"]):::tool
        L5["solid arrow = guided pipeline flow"]:::structural
        L6["dashed arrow = standalone command path"]:::structural
        L7["arrow back up the flow = a loop"]:::structural
        L8["stage-to-stage arrow = also a handoff boundary:<br/>continue, or stop for a clear or fresh session"]:::structural
    end

    classDef stage fill:#EEEDFE,stroke:#534AB7,color:#3C3489;
    classDef tool fill:#E1F5EE,stroke:#0F6E56,color:#085041,stroke-dasharray:5 5;
    classDef structural fill:#F1EFE8,stroke:#5F5E5A,color:#444441;
```

Stage-level — for a playbook's internals, see `docs/playbooks/`; for why it is shaped this way,
see `docs/design/`.

1. **Scoping** — batched interview that turns your request into a precise, well-structured
   goal: you answer questions about intent and desired outcomes; a read-only research
   subagent establishes what the change touches and hands back a map of paths, never the
   files themselves, and devcycle confirms that picture with you — research draws on an
   existing graphify graph when one is available, and also looks for repo orientation docs
   the same way. For a bug, the interview collects the symptom and reproduction (steps,
   expected vs. actual, evidence) instead of design intent.
2. **Audit** — for audit-shaped requests ("audit X", "review the repo for Y" — an
   assessment of existing code rather than a change to it): devcycle interviews you for the
   criteria to measure the repo against — never assuming them — then sweeps the repo and
   writes a ranked findings document to `docs/audits/YYYY-MM-DD-<topic>.md`. You pick which
   findings to act on; those become the cycle's scope and the walk continues at brainstorm.
   The same engine is available on its own as `/devcycle:review` (below), outside any cycle.
   The audit derives its criteria proposal from a dispatched discovery pass over the stacks
   actually present and your repo's own convention documents — those outrank generic best
   practice — and a
   `branch:<name>` token scopes it to one branch, in which case it reviews that branch's diff
   expanded to the feature's dependency graph. Every finding carries fourteen fields — among
   them its `file:line` location, how to reproduce it, the fix direction, a
   confidence tag, and a fix-effort estimate — so you can start work from the finding alone.
3. **Diagnosis** — for bugs whose root cause isn't established yet: reproduce the failure,
   then isolate the cause (upstream `superpowers:systematic-debugging`), ending in a
   root-cause report that the fix's design builds on. A fix is never designed for an
   undiagnosed problem.
4. **Brainstorm** — collaborative design (upstream `superpowers:brainstorming`); ends with a
   spec you approve. When others have likely solved the problem, or the design rests on facts from
   outside your repo — a platform limit, a third-party API, model behaviour, security or
   accessibility practice — brainstorm tells you in one line that it will research, without asking,
   and you can say stop. It first writes down its own approaches, then sends one research agent to
   repositories, forums, blogs, official docs and papers, and revisits its approaches with what
   came back; research adds ideas and never replaces brainstorm's own. The spec's approaches table
   shows where each approach came from and what research changed or confirmed, beside a table of
   sources; there is no separate citation check, and a source that cannot be reached is listed as
   unchecked.
   Before you are asked to approve the spec, an independent reviewer checks its
   claims about your repo against your code. After the reviewer's last pass, brainstorm saves the
   reviewer's Verified list and stamps it with
   `scripts/spec-claims.mjs write` (spec hash and HEAD) into `.devcycle/spec-claims.md`, so
   planning's feasibility gate re-verifies only claims whose files changed. Your approval is recorded in the
   state file, so a resumed session does not ask again while the spec is unchanged.
   A ready ticket that is not routine skips the drafted spec: the ticket's own copy is the spec, and
   brainstorm checks the repo paths and symbols it names against your code before you approve it
   (`references/brainstorm-ticket.md`).
   A request can also [leave triage and the spec to the agent](#delegating-triage-and-the-spec) for one cycle.
5. **Planning** — a feasibility check, then an implementation plan that doubles as the
   execution strategy: the work is cut into small, self-contained tasks — each implementable
   from its own brief alone, so every subagent works with a small context — dependencies are
   derived from what each task consumes, and everything not forced into sequence by a real
   dependency is grouped into *waves* of file-disjoint tasks that run in parallel — research
   is dispatched the same way scoping's is, drawing on an existing graphify graph when one is
   available and looking for implementation-scoped docs alongside it. Planning ends by asking you to
   approve the plan, in every cycle that saves one: **Change something** revises it and asks again, and
   **Stop here** leaves the cycle in planning, where the next `/devcycle:continue` asks again. Execution
   does not start on a plan you have not approved, or one edited since; a run that has already started is
   not held up.
6. **Execution** — each task goes to a fresh implementer subagent carrying only that task's
   brief, working test-first (failing test before code) when the task adds behavior — a
   behavior-preserving task instead proves the suite green before and after the change, per
   the evidence class its plan task declares. A reviewer checks every task — producing the
   task's diff itself rather than being handed one — the coordinator re-runs the tests
   itself before accepting (the *green gate*: the task's gate command must pass in the
   coordinator's own re-run, not just in the implementer's report), and only accepted work
   is committed. A state file whose `drive:` row says `walk=session` changes this: the
   session [implements every task itself](../playbooks/executing-waves/README.md#implementing-in-one-session),
   with no implementer or task reviewer. Planning offers that mode once you have approved a plan that is mostly a chain.
7. **Branch review** — a fresh reviewer (no memory of the implementation) reviews the whole
   branch against the spec: everything the spec asked for is there, nothing it didn't ask
   for crept in. The review is one reviewer per lens plus a refutation reader; a risk signal the change
   matches is named in the report (see `docs/configuration/`).
   Once it passes, it decides whether on-device applies: a branch with no checklist whose diff
   renders nothing goes straight to finish.
8. **On-device verification** — for changes a human can see: a checklist of outcomes to
   confirm on the running app, which the stage launches for you and stops again at the end.
   The browser driver goes first through claude-in-chrome: what it can verify structurally
   (DOM, CSS values, exact text) is ticked `(auto)`, and what it can only observe (a request,
   the console, a route) comes back as proposed verdicts you confirm in one answer. Everything
   a script cannot truly see — feel, alignment, smoothness, legibility — is walked with you
   one item at a time. The checklist comes from the plan during execution — or, for a branch
   nobody planned in this session, from that branch's diff traced out to the screens it
   affects. A `FAILED` item stops the hand-off to finish until you fix, waive or accept it; a
   fix runs in a fresh on-device session on the branch-review model and re-walks only the fixed
   items.
9. **Finish** — hands the branch back per your `gitPolicy` (see `docs/configuration/`); first copies the
   cycle's audit trail (ledger, evidence, findings, reports) into
   `.devcycle/archive-<date>-<branch-slug>/`, unconditionally, then deletes this cycle's
   files that only ever existed to pass content between dispatches (per-task reports,
   evidence, findings), keeping any whose archive copy failed. Leftovers from
   earlier cycles are listed with their total and removed only on an explicit yes. It never
   touches the audit trail — state file, ledger, scope, spec, plan, checklist — or any file
   your repo tracks in git.
   Ahead of that archiving and cleanup, two checks gate the stage's green report: this cycle's
   own `.devcycle/` artifacts are screened for privacy, and the landing guard
   `scripts/self-dev-check.mjs` asserts that the deliverable reached the repo and that the
   installed plugin copy was not written to during the run. Either finding stops the finish
   instead of being reported over. The guard is inert outside devcycle's own source, the one
   repo where the pipeline and its deliverable live in two different trees.

Triage judges size, too. A request at typo, rename, or few-line-fix scale — measured against a
strict checklist, where any doubt on any criterion means not trivial — gets called out before
the walk begins. devcycle announces that verdict and asks; only if you confirm does the run take
the **fast path** instead: the change is implemented in the session you're already in, under the
same evidence discipline a planned task gets, checked by one task-reviewer pass, followed by one
run of the full checks, then handed to the normal finish stage. Decline, and the full pipeline runs
as if the question had never come up.
A routine request — a ticket whose acceptance criteria and named files check out, inside one
package, with no open design decision and no risk area — takes the same fast path with a risk scan
before the first commit and again before the review; a hit asks you to escalate to the full cycle
or stay routine with the full lens review.
A repo can name a command in `.claude/devcycle-instructions.json` that prints its instructions for
the touched packages; it runs once after you confirm a trivial or routine request.
One uniform edit rule across many files has no short path: it takes the normal walk, and planning cuts
it into ordinary wave tasks.

Every stage boundary writes a handoff block that says whether to go on. At most boundaries the reset
rule ([`scripts/reset-rule.mjs`](../../scripts/reset-rule.mjs)) decides: the walk continues in the
same session while what its context has cost to carry, plus what the next stage is expected to add,
stays under the cost of a reset, and otherwise
devcycle halts and asks you to run `/clear` and then `/devcycle:continue`. Some boundaries are fixed:
entering on-device verification, or re-entering it after a fix, asks for a fresh session, and the
fast path goes straight on to finish unless the context ceiling or the fallback bands force a clear.
[`references/handoff.md`](../../references/handoff.md) owns the table, so a cycle plays out as
one or more sessions. Nothing is lost across those stops — the scope, spec, plan,
ledger, and state file on disk are what carry the run forward, and the conversation that
produced them is not needed again. On re-entry `/devcycle:continue` locates that state file with
`scripts/find-state-files.mjs`, a Node walk that consults no gitignore — so the gitignored
`.devcycle/` directory cannot hide a state file from it the way it can from an ad-hoc
`find`/`rg` search. It resumes the current checkout's one open cycle without asking and asks only between
several; `--all` also lists each other worktree's cycles, labelled, as does a checkout with no open cycle. `resume-check` refuses a cycle whose branch already landed or that belongs to
another checkout, and asks you what to do. Compacting is deliberately not one of the options: it leaves
the expensive part of a context behind, where clearing actually returns it. Execution's
wave boundaries can be handed to a driver instead — next section.

### Delegating triage and the spec

When you cannot answer the first questions, say so in the request:

```
/devcycle:cycle add CSV export to the report page. Decide for me and approve the spec yourself.
```

The words can be in any language, and must both hand the decisions to the agent and name approval of
the spec. Being away, or asking for no questions, is not enough, and text quoted from an issue or a
ticket never counts. The agent then states its triage verdicts and goes on, settles brainstorm's
questions itself, records each choice in the spec under `## Decided for you`, and approves the spec
under its own mark. A risky decision (data loss, something you did not ask for, spending money,
weaker security) is still put to you.

This covers one cycle. The plan stays yours to approve, as in every cycle. Unattended runs, on-device
decisions, push and pull request, and setup questions stay yours as well, and such a cycle takes no short
path. To take the delegation back, say so in the session, in any words; the agent's spec approval stops
counting at once.
[`references/delegated-approval.md`](../../references/delegated-approval.md) holds the rules.

### Unattended execution

Opt in by answering **Start unattended** when execution starts, or set
`executionMode` to `unattended` to start it with no question, and that session starts
`scripts/drive-execution.mjs`, which takes over the one boundary that repeats inside execution,
the one between waves, and always clears there. With `executionMode` at `ask` (the default) or
`unattended`, a one-wave plan is walked in the session with no question and no driver. The driver starts a fresh `claude -p` session per wave — the
session `/clear` plus `/devcycle:continue` would give you — and ends at the branch-review handoff,
at the first gate that needs you, or at a stall or a cap. Branch review, on-device verification and
finish stay yours. The starting session watches the run, restarts a resumable end and asks you
about any other. Each driven session starts lean — no MCP servers, only the plugins execution
needs — at the effort recorded when you opted in, and a band above the prompt shows the run's
progress without spending a model turn. How it runs, and how to watch and stop it:
[`docs/playbooks/executing-waves/unattended.md`](../playbooks/executing-waves/unattended.md).

```mermaid
---
title: unattended execution — the driver loop
accDescr: Flowchart of the execution driver. After the user opts in at execution start and /devcycle:continue starts it, a fail-closed pre-flight runs; then, while the state is at execution, the driver starts one fresh claude -p session per wave, records it, waits out a usage limit until its reset and backs off from a transient failure, and ends on a stop the session signalled, transient failures past their cap, or too many sessions in a row without ledger progress, succeeding only when the state reaches branch review.
---
flowchart TD
    OPT(["opt-in at execution start<br/>drive: auto in state.md · started by /devcycle:continue"]):::tool
    OPT --> PRE{"pre-flight — lock · drive row · stage · topic branch · default branch known<br/>ledger slot this run's · no tracked change a remaining task writes · model window · no sandbox · not a driven session's start"}:::stage
    PRE -->|"a check fails"| E3(["exit 3"]):::tool
    PRE -->|passes| STAGE{"state at stage: execution?"}:::stage
    STAGE -->|"branch-review"| E0(["exit 0 — ready for branch review"]):::tool
    STAGE -->|yes| SESSION("fresh claude -p session<br/>/devcycle:continue --drive · one wave"):::stage
    SESSION --> REC[("one drive run-record row")]:::structural
    REC -->|"devcycle not loaded"| E3
    REC --> STOPQ{"drive-stop.json written?"}:::stage
    STOPQ -->|yes| E4(["exit 4 — reason printed"]):::tool
    STOPQ -->|no| LIMIT{"usage limit or transient failure?"}:::stage
    LIMIT -->|"known reset: wait it out · transient: back off within --max-backoff"| STAGE
    LIMIT -->|"backoff cap reached"| E6(["exit 6"]):::tool
    LIMIT -->|no| PROG{"ledger progress?"}:::stage
    PROG -->|"no line beyond a dispatch start or ending --max-stalls in a row, or no report, verdict or commit --max-churn in a row"| E5(["exit 5 — last result printed"]):::tool
    PROG -->|yes| STAGE

    classDef stage fill:#EEEDFE,stroke:#534AB7,color:#3C3489;
    classDef tool fill:#E1F5EE,stroke:#0F6E56,color:#085041,stroke-dasharray:5 5;
    classDef structural fill:#F1EFE8,stroke:#5F5E5A,color:#444441;
```

`--stop` — or a signal (Ctrl-C, `kill`) — stops the running session, writes its record and the
run's result, releases the lock and exits 130. The next `/devcycle:continue` asks the start confirm
(`references/drive.md`; none under the `unattended` setting) before restarting an interrupted run,
and the stopped run's question before resuming a stopped one.

In auto mode devcycle approves its own start, and only that one command, for the session's own cycle
once you opted it in to unattended execution, so the session can start the driver without you; a
start that has to leave Claude Code's Bash sandbox still asks you
([when it applies, and what is untested](../playbooks/executing-waves/unattended.md#when-devcycle-approves-its-own-start)).
If a permission check still
denies the start, the session prints a `!` line for you to type, which runs it as your own command.
Once the driver holds its lock the session marks the handoff ready, so you can clear it and attach later with `/devcycle:continue`.

### What the coordinator does itself

Cost in a pipeline like this is mostly the orchestrator's own context — every file it reads
stays in the window for the rest of the session, and the stages that read the most are the ones
that run first. So the coordinator keeps a short, closed list of duties (interviews, dispatches,
the green gate, commits, the ledger, the state file, handoff blocks, and the writes that persist a
dispatch's result under `.devcycle/`) and delegates everything
else — searching, mapping, reading source, producing diffs, drafting fix briefs — as a dispatch
that returns only an envelope: paths and counts, never file contents. See
[`references/delegation.md`](../../references/delegation.md) for the full duty list, the stage
budget, and the exemptions to it.

Why the stages are shaped this way — fresh-context reviews, files-as-state, wave
parallelism — is covered in [`docs/design/`](../design/README.md).
