// Where one task dispatch keeps its files, for the script that writes them (src/execute/task-dispatch.mjs)
// and those that read them back. A module of its own, so that a reader of a dispatch's files need not
// import the script that dispatches.

// The brief's path for a dispatch: dispatch-health.mjs binds a subagent's transcript to its dispatch by
// finding this path in the dispatch prompt.
export const briefPathFor = (task, role, round) => `.devcycle/briefs/${task}-${role}${round ? `-round-${round}` : ""}.md`;

// The round's findings path, as references/delegation.md names it: the reviewer writes its verdict
// there, and task-verdict reads it back.
export const roundFindingsPath = (task, round) => `.devcycle/findings/${task}-round-${round}.md`;

// The dispatch's start record.
export const dispatchRecordPath = (task, role, round, retry) => `.devcycle/dispatch/${task}-${role}-${round}-${retry}.json`;
