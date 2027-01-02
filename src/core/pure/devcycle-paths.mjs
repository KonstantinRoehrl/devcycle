// The files under `.devcycle/` that more than one script or hook opens.
const DIR = ".devcycle";

export const STATE_FILE = "state.md";
export const LEDGER_FILE = "ledger.md";

// From the repository's root.
export const STATE_REL = `${DIR}/${STATE_FILE}`;
export const LEDGER_REL = `${DIR}/${LEDGER_FILE}`;
export const PROGRESS_REL = `${DIR}/drive-progress.json`;
export const ANSWERS_REL = `${DIR}/answers.jsonl`;

// A finished cycle's folder under .devcycle/, which learn reads: its name says it is one.
export const CYCLE_ARCHIVE_RE = /^archive-\d{4}-\d{2}-\d{2}-/;

// How many folders up from a working directory a hook looks for one of these files.
export const MAX_WALK = 64;

// The marks of standalone /devcycle:verify walks, from the .devcycle/ folder, one per session.
export const VERIFY_WALKS = "verify-walk";
export const verifyWalkMark = (sessionHash) => `${VERIFY_WALKS}/${sessionHash}.json`;
