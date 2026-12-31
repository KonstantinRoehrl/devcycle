// A JSON file read whole, under one name per answer to a file that cannot be used.
import { readFileSync } from "node:fs";
import { isPlainObject } from "./pure/plain-object.mjs";

// Throws where the file cannot be read or does not parse.
export const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

// Null there, for a caller to whom a missing, unreadable or half-written file means nothing recorded.
export function readJsonOrNull(path) {
  try {
    return readJson(path);
  } catch {
    return null;
  }
}

// Null for a file that holds anything but an object with named fields, too.
export function readJsonObject(path) {
  const value = readJsonOrNull(path);
  return isPlainObject(value) ? value : null;
}
