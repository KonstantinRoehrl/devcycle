# Executing Waves

The Execution stage. It walks the plan wave by wave: a fresh implementer for each task, a reviewer that only reads,
the repo's own checks, and one commit per task. A plan whose tasks mostly wait on each other can instead be
[implemented in one session](../../../references/in-session-run.md), without those agents.

## How it fits
- Up: [the pipeline](../../pipeline/README.md) — where Execution sits, between Planning and
  Branch review.
- Source: [`playbooks/executing-waves.md`](../../../playbooks/executing-waves.md) — what it does, step by step. The steps of one task, and what each answer of the commit script asks for, are in
  [`references/per-task-cycle.md`](../../../references/per-task-cycle.md), which only a run that dispatches
  agents loads.
- Unattended: [running execution unattended](unattended.md) — a driver walks the waves for you
  after you opt in when `/devcycle:continue` resumes at execution.
