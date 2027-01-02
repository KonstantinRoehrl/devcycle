// What learn has read of a worktree: its sessions, and the archives saved from worktrees that are gone.
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { findTranscriptFiles, owningSession } from "../core/claude/transcripts.mjs";
import { readJsonObject } from "../core/json-file.mjs";
import { planCandidates, readCheckpoint, resolveProjectsRoot } from "../../scripts/dream.mjs";
import platform from "../../workflows/lib/platform.js";
import { realOf } from "./worktree-state.mjs";

export const ARCHIVE_PREFIX = "worktree-archive-";
export const ARCHIVE_SUFFIX = ".tar.gz";
export const sidecarOf = (archive) => `${archive.slice(0, -ARCHIVE_SUFFIX.length)}.json`;

// The sessions learn has still to read, or null where that cannot be told.
function unreadSessions(source, projectsDir) {
  const since = readCheckpoint(source).lastDreamedThrough;
  if (!since) return null;
  try {
    return planCandidates({ repoRoot: source, projectsDir, since, includeOversized: true }).candidates;
  } catch {
    return null;
  }
}

// A Map from each path to `{ state, sessions }`: "yes", "no", "no sessions" or "not known", and the number of
// its sessions not read yet.
export function learnedState({ source, paths, env = process.env }) {
  const projectsDir = resolveProjectsRoot(env);
  const readable = existsSync(projectsDir);
  const unread = readable ? unreadSessions(source, projectsDir) : null;
  const stateOf = (path) => {
    const folders = [...new Set([path, realOf(path)])].map((p) => join(projectsDir, platform.projectSlug(p)));
    let sessions;
    try {
      sessions = new Set(folders.flatMap((folder) => findTranscriptFiles(folder) ?? []).map(owningSession)).size;
    } catch {
      return { state: "not known", sessions: 0 };
    }
    if (!readable) return { state: "not known", sessions: 0 };
    if (!sessions) return { state: "no sessions", sessions: 0 };
    if (unread === null) return { state: "not known", sessions };
    const left = unread.filter((c) => c.files.some((file) => folders.some((folder) => file.startsWith(`${folder}${sep}`)))).length;
    return { state: left ? "no" : "yes", sessions: left };
  };
  return new Map(paths.map((path) => [path, stateOf(path)]));
}

// Every archive saved into the checkout. `learned` only where a learn run started after it was saved, which an
// archive without its description can never show.
export function savedArchives({ source }) {
  const folder = join(source, ".devcycle");
  if (!existsSync(folder)) return [];
  const through = Date.parse(readCheckpoint(source).lastDreamedThrough ?? "");
  return readdirSync(folder).filter((name) => name.startsWith(ARCHIVE_PREFIX) && name.endsWith(ARCHIVE_SUFFIX)).sort().map((name) => {
    const file = join(folder, name);
    const about = readJsonObject(sidecarOf(file));
    const savedAt = Number.isNaN(Date.parse(about?.savedAt)) ? null : about.savedAt;
    return { file, bytes: statSync(file).size, savedAt, learned: savedAt !== null && through > Date.parse(savedAt), unread: Array.isArray(about?.unread) ? about.unread : [] };
  });
}
