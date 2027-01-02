// Where Claude Code writes a session's transcript and those of its subagents, and how the text and the
// sidecar in them read. No docs page describes either; the list at the top of src/measure/depth-probe.mjs
// names every field devcycle reads.
//   <projects>/<slug>/<session>.jsonl
//   <projects>/<slug>/<session>/subagents/agent-<id>.jsonl, and agent-<id>.meta.json beside it
import { existsSync, readdirSync } from "node:fs";
import { basename, join, sep } from "node:path";
import platform from "../../../workflows/lib/platform.js";
import { claudeConfigHome } from "./config-home.mjs";
import { readJson } from "../json-file.mjs";

const AGENTS = "subagents";
const SIDECAR = ".meta.json";
const TRANSCRIPT = ".jsonl";

export function claudeProjectsDir(env = process.env) {
  return join(claudeConfigHome(env), "projects");
}

// Recursively collects .jsonl transcript files under dir. Returns null when dir is simply
// not there (missing, or a path that is not a directory).
export function findTranscriptFiles(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    // An absent path is "nothing here", but a permissions or I/O failure is a real fault and
    // must not read as a directory holding no transcripts.
    if (err.code !== "ENOENT" && err.code !== "ENOTDIR") throw err;
    return null;
  }
  const files = [];
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) files.push(...(findTranscriptFiles(p) ?? []));
    else if (e.isFile() && e.name.endsWith(TRANSCRIPT)) files.push(p);
  }
  return files;
}

// <projects>/<slug> for a session, found by its id rather than derived from the checkout's path, whose
// escaping is Claude Code's to change.
export function sessionSlugDir(sessionId, env = process.env) {
  if (!/^[A-Za-z0-9-]+$/.test(sessionId ?? "")) return null;
  const projects = claudeProjectsDir(env);
  let slugs;
  try {
    slugs = readdirSync(projects);
  } catch {
    return null;
  }
  const slug = slugs.find((p) => existsSync(join(projects, p, `${sessionId}.jsonl`)) || existsSync(join(projects, p, sessionId)));
  return slug ? join(projects, slug) : null;
}

export const agentsDir = (slugDir, sessionId) => join(slugDir, sessionId, AGENTS);
export const agentTranscript = (slugDir, sessionId, agentId) => join(agentsDir(slugDir, sessionId), `agent-${agentId}.jsonl`);

// The session a transcript belongs to, its own or a subagent's.
export function owningSession(file) {
  const parts = file.split(sep);
  const i = parts.lastIndexOf(AGENTS);
  return i > 0 ? parts[i - 1] : basename(file, TRANSCRIPT);
}

// CLAUDE_DOCTOR_PROJECTS overrides the transcript root; it exists so the probe is testable
// without writing into the real ~/.claude. It defaults to claudeProjectsDir.
export function resolveTranscript(env, cwd, { agentId } = {}) {
  const id = env.CLAUDE_CODE_SESSION_ID;
  if (!id) throw new Error("CLAUDE_CODE_SESSION_ID is not set — cannot identify this session");
  const root = env.CLAUDE_DOCTOR_PROJECTS || claudeProjectsDir(env);

  // 1. cwd slug, 2. a filename search for a session whose cwd moved after it started.
  const slugDir = join(root, platform.projectSlug(cwd));
  const direct = agentId ? agentTranscript(slugDir, id, agentId) : join(slugDir, `${id}.jsonl`);
  const file = existsSync(direct) ? direct : (findTranscriptFiles(root) ?? []).find((f) => basename(f) === basename(direct));
  if (!file) throw new Error(`no transcript found for ${agentId ? `agent ${agentId} of ` : ""}session ${id} under ${root}`);
  return file;
}

// The transcript a sidecar sits beside, by file name.
export const transcriptOfSidecar = (name) => (name.endsWith(SIDECAR) ? name.slice(0, -SIDECAR.length) + TRANSCRIPT : null);

// What Claude Code noted about a subagent beside its transcript. A missing or unreadable sidecar is
// "unknown", never a fault, and so is a transcript the caller has no path of.
export function agentSidecar(transcriptPath) {
  try {
    return readJson(transcriptPath.replace(/\.jsonl$/, SIDECAR));
  } catch {
    return null;
  }
}

// A message's or a tool result's content is a string or an array of blocks.
export function textBlocks(content) {
  if (typeof content === "string") return [content];
  return Array.isArray(content) ? content.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text) : [];
}

export const contentText = (content, separator) => textBlocks(content).join(separator);
