// How a row of the state file reads as a word. A row can carry an annotation after its value
// (`feat/x (cut from dev at abc1234)`), so the value is the row's first word.
import { field } from "./md-field-core.mjs";

const UNSET = new Set(["", "none", "<tbd>"]);

// Judges a whole value, so one that may hold a space, as `root:` may, is passed as it stands.
export const isUnset = (value) => UNSET.has(value ?? "");

// `none` and `<tbd>` come back as words, for a caller that names what the row says.
export const stateWord = (text, key) => field(text, key)?.split(/\s+/)[0] || null;

// Null for a row that names nothing.
export function recordedValue(text, key) {
  const word = stateWord(text, key);
  return isUnset(word) ? null : word;
}

// Null also for a `none` with a note attached to it (`none—nothing renders`).
export function recordedPath(text, key) {
  const word = stateWord(text, key);
  if (isUnset(word) || word.startsWith("none")) return null;
  return word;
}
