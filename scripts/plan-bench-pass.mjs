// One benchmark pass (spec §9.9): for each manifest entry and arm, a scratch clone at the entry's
// baseSha, headless `claude -p` legs driven through planning's gates from the entry's answers, the
// optional execution legs, and the run record and transcripts collected for scoring. Headless
// sessions have no AskUserQuestion, so a gate ends the session with its question as result text and
// the answer resumes the same session (docs/platform-notes.md § (r)). Every spawn goes through
// `spawnLeg`, so the tests drive this module without a model.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { field } from "../src/core/pure/md-field-core.mjs";
import { readStage } from "./stage-log.mjs";
import { makeTempDir } from "./temp-dir.mjs";
import { endingLimit, pendingRetry, rejectedLimit, resetWaitMs } from "./usage-limit.mjs";
import { PLANNING_STAGES } from "../src/core/pure/stages.mjs";
import { LEDGER_REL, STATE_FILE, STATE_REL } from "../src/core/pure/devcycle-paths.mjs";

// The branch a replay's clone sits on: an integration branch (references/branch.md § Committing), so execution cuts
// its own topic branch the way it does in a real repo instead of committing onto a detached HEAD.
export const BENCH_BASE_BRANCH = "dev";
// An executing replay runs a leg per wave, so it gets more legs than a plan-only replay's gate round-trips.
export const LEG_CAPS = Object.freeze({ plan: 8, execute: 14 });
export const legCapFor = (execute) => (execute ? LEG_CAPS.execute : LEG_CAPS.plan);
// Execute legs in a row that may move nothing before the replay ends `stalled`.
export const STALL_LEGS = 2;
// The stamps a `/devcycle:continue` leg rewrites whether or not it did any work; everything else is progress.
export const progressKey = (text) => String(text).split("\n").filter((line) => !/^- (?:updated|handoff):/.test(line)).join("\n");
export const CONTINUE_PROMPT = "/devcycle:continue";
// A usage limit is waited out and the same session resumed with this prompt, at most LIMIT_WAITS times a replay and never
// for a reset further off than MAX_LIMIT_WAIT_MS (a weekly window): past either, the replay ends `rate-limited`.
export const LIMIT_RESUME_PROMPT = "A usage limit stopped you and has now reset. Carry on from where you stopped.";
export const LIMIT_WAITS = 3;
export const MAX_LIMIT_WAIT_MS = 6 * 60 * 60_000;
// A session cut off by a lost connection is resumed too, after a wait long enough for a network to come back.
export const UNREACHABLE_RESUME_PROMPT = "The API could not be reached and is back. Carry on from where you stopped.";
export const UNREACHABLE_RETRIES = 3;
export const UNREACHABLE_WAIT_MS = 5 * 60_000;
// The result text: row `result-failure-fields` of references/platform-sources.md § Facts.
const UNREACHABLE = /^API Error: Can't reach the API server\b/;
const sleepSync = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

/**
 * The first prompt of a replay: plan the entry's spec, which the corpus records as approved. Only a plan-only replay is
 * told to stop at the planning handoff: the cycle records the prompt as its `request:`, and an executing replay's
 * `/devcycle:continue` legs would read that stop and refuse to execute.
 */
export const planPrompt = (specRel, execute = false) =>
  `/devcycle:cycle Plan the approved spec at ${specRel}. It is approved: enter planning against it${execute ? "." : " and stop at the planning handoff."}`;

// What a replay leg must not inherit from a driver or a nesting session (scripts/drive-execution.mjs
// childEnv): the drive token stops handoff-mark.mjs ever marking the leg's handoff, a nested-run flag leaves
// the hooks module inert, and the others misreport the session.
const DRIVER_ENV = ["DEVCYCLE_DRIVE_TOKEN", "DEVCYCLE_DRIVER_PLUGIN_VERSION", "DEVCYCLE_NESTED_RUN", "CLAUDECODE", "CLAUDE_EFFORT"];

/** A benchmark leg's environment: `env` without what a driver or a nesting session set, its run record written to `runsDir`. */
export const legEnv = (env, runsDir) => ({
  ...Object.fromEntries(Object.entries(env).filter(([key]) => !DRIVER_ENV.includes(key))),
  DEVCYCLE_RUNS_DIR: runsDir,
  CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "0",
});

const handoffReady = (stateText) => /^ready\b/.test(field(stateText, "handoff") ?? "");

/**
 * What a finished leg means for the replay.
 * @param {{phase: "plan"|"execute", stateText: string, leg: {isError: boolean, text: string|null}, checkpointed?: boolean}} input
 *   `checkpointed`: the leg logged a `plan-checkpoint-<k>` stage-log key
 * @returns {"done"|"next"|"checkpoint"|"no-go"|"question"|"error"}
 *   done: the phase's target stage was reached; next: a handoff inside execution, so a fresh
 *   `/devcycle:continue` leg follows; checkpoint: planning ended mid-stage at a checkpoint, so a fresh
 *   `/devcycle:continue` leg resumes it; no-go: planning handed off without a plan; question: the
 *   session stopped on a gate.
 */
export function classifyLeg({ phase, stateText, leg, checkpointed = false }) {
  if (leg.isError || leg.text === null) return "error";
  const stage = field(stateText, "stage");
  if (phase === "plan") {
    const plan = field(stateText, "plan");
    if (stage && !PLANNING_STAGES.includes(stage) && plan && plan !== "none") return "done";
    if (stage === "planning" && handoffReady(stateText)) return checkpointed ? "checkpoint" : "no-go";
    return "question";
  }
  if (stage && stage !== "execution") return "done";
  return handoffReady(stateText) ? "next" : "question";
}

/**
 * The first answer whose `match` (case-insensitive) finds the question and that is still available;
 * -1 when none does. A per-gate answer is available once; a `standing` answer, the benchmark's default,
 * stays available for every later gate.
 */
export function pickAnswer(answers, used, text) {
  return answers.findIndex((a, i) => (a.standing || !used.has(i)) && new RegExp(a.match, "i").test(text));
}

// A remainder under half a cent must not render as a 0.00 cap.
const MIN_LEG_BUDGET_USD = 0.01;

/**
 * The argv of one headless leg — the driver's flags (docs/platform-notes.md § (k)) plus the bench
 * settings and a spend cap. With no `pluginDir` the installed plugin is the one that loads.
 */
export function legArgs({ prompt, resume, pluginDir, settings, model, maxBudgetUsd, effort }) {
  return [
    "-p", prompt, ...(resume ? ["--resume", resume] : []),
    ...(pluginDir ? ["--plugin-dir", pluginDir] : []), "--settings", JSON.stringify(settings),
    "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
    "--model", model, ...(effort ? ["--effort", effort] : []), "--max-budget-usd", Math.max(maxBudgetUsd, MIN_LEG_BUDGET_USD).toFixed(2),
    "--permission-mode", "auto", "--output-format", "stream-json", "--verbose",
  ];
}

// Claude Code flags a turn as an error when auto mode could not check one of its actions, though the turn ran to its end
// and the session goes on without that action (row `result-failure-fields` of references/platform-sources.md § Facts).
const onlyUncheckedActions = ({ subtype, errors }) =>
  subtype === "success" && Array.isArray(errors) && errors.length > 0 && errors.every((e) => String(e).endsWith("[auto_mode_unchecked]"));

/**
 * A leg's stream-json output, reduced to what the replay needs. No result event reads as an error whose cost is unknown
 * (`costUsd: null`); `limit` is the usage limit the leg ended on (`endingLimit` in scripts/usage-limit.mjs), or null.
 * `durationMs` and `durationApiMs` are null when the result states none.
 */
export function parseLeg(stdout) {
  let init = null;
  let result = null;
  let seen = null;
  let retry = null;
  for (const line of String(stdout).split("\n")) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e?.type === "system" && e.subtype === "init") init = e;
    if (e?.type === "result") result = e;
    seen = rejectedLimit(e) ?? seen;
    retry = pendingRetry(retry, e);
  }
  const limit = endingLimit({ seen, retry, result });
  const ms = (value) => (typeof value === "number" ? value : null);
  const durations = { durationMs: ms(result?.duration_ms), durationApiMs: ms(result?.duration_api_ms) };
  if (!result) return { sessionId: init?.session_id ?? null, costUsd: null, text: null, isError: true, denials: 0, limit, ...durations };
  return {
    sessionId: result.session_id ?? init?.session_id ?? null,
    costUsd: typeof result.total_cost_usd === "number" ? result.total_cost_usd : 0,
    text: typeof result.result === "string" ? result.result : null,
    isError: result.is_error === true && !onlyUncheckedActions(result),
    denials: Array.isArray(result.permission_denials) ? result.permission_denials.length : 0,
    limit,
    ...durations,
  };
}

const round2 = (n) => Math.round(n * 100) / 100;

/**
 * The benchmark's leg loop: spawns headless legs until `classify` ends the run, the budget is spent or the leg cap is
 * reached. A usage limit or a lost connection is waited out, a question is answered by resuming its session, and `next` starts a fresh
 * `/devcycle:continue` leg.
 * @param {{prompt: string, answers: {match: string, reply: string, standing?: boolean}[], budgetUsd: number, legCap: number,
 *   classify: (input: {leg: object}) => {verdict: string, error?: string|null}, settle?: (leftUsd: number) => number,
 *   spawnLeg: (args: {prompt: string, resume: string|null, maxBudgetUsd: number}) => string,
 *   sleep?: (ms: number) => void, now?: () => number}} input
 *   `classify` returns `next`, `question`, `error` or `end:<outcome>`. `settle` runs after every spawn, is given what the
 *   legs so far have left of the budget, and returns the dollars spent outside the legs since its last call. A leg the
 *   usage limit stopped never counts toward `legCap`.
 * @returns {{outcome: string, usd: number,
 *   legs: {sessionId: string|null, costUsd: number, denials: number, verdict: string, charged?: true}[],
 *   question: string|null, error: string|null}} a leg's `costUsd` is its own spend; `charged` marks one that reported
 *   none, so its cost is the cap it ran under
 */
export function runLegs({ prompt, answers, budgetUsd, legCap, classify, settle = () => 0, spawnLeg, sleep = sleepSync, now = Date.now }) {
  const legs = [];
  const used = new Set();
  let resume = null;
  let next = prompt;
  let spent = 0;
  let limitWaits = 0;
  let unreachableRetries = 0;
  const end = (outcome, question = null, error = null) => ({ outcome, usd: round2(spent), legs, question, error });
  // A resumed session's `total_cost_usd` counts its earlier legs too (docs/platform-notes.md § (r)), so a leg's own cost
  // is what that total grew by. A total under the last one cannot be a running total and is counted whole.
  const sessionTotals = new Map();
  const ownCost = ({ sessionId, costUsd }) => {
    const before = resume ? sessionTotals.get(resume) ?? 0 : 0;
    sessionTotals.set(sessionId, Math.max(before, costUsd));
    return costUsd >= before ? costUsd - before : costUsd;
  };
  while (legs.filter((l) => l.verdict !== "rate-limited").length < legCap) {
    if (spent >= budgetUsd) return end("budget-stop");
    // A leg that never reports its cost (killed at --leg-timeout, or ended with no result event) may have spent up to the
    // cap it ran under, so it is charged that cap: real spend stays within the budget however many legs die.
    const cap = Math.max(budgetUsd - spent, MIN_LEG_BUDGET_USD);
    const settleOutside = () => { spent += settle(budgetUsd - spent); };
    const charged = (sessionId, reason) => {
      spent += cap;
      legs.push({ sessionId, costUsd: cap, denials: 0, verdict: "error", charged: true });
      settleOutside();
      return end("error", null, `${reason}; charged its $${cap.toFixed(2)} spend cap`);
    };
    let leg;
    try { leg = parseLeg(spawnLeg({ prompt: next, resume, maxBudgetUsd: cap })); } catch (err) {
      if (err.killed) return charged(null, err.message);
      settleOutside();
      return end("error", null, err.message);
    }
    if (leg.costUsd === null) return charged(leg.sessionId, "the leg ended with no result event");
    const costUsd = ownCost(leg);
    spent += costUsd;
    settleOutside();
    const record = (verdict) => legs.push({ sessionId: leg.sessionId, costUsd, denials: leg.denials, verdict });
    if (leg.limit) {
      record("rate-limited");
      const waitMs = leg.limit.resetAt === null ? null : resetWaitMs(leg.limit.resetAt, now());
      if (waitMs === null || waitMs > MAX_LIMIT_WAIT_MS || limitWaits >= LIMIT_WAITS) return end("rate-limited");
      limitWaits += 1;
      sleep(waitMs);
      // A leg the limit stopped before its session started is re-run as it was; any other resumes its own session.
      if (leg.sessionId) {
        resume = leg.sessionId;
        next = LIMIT_RESUME_PROMPT;
      }
      continue;
    }
    if (leg.isError && leg.sessionId && UNREACHABLE.test(leg.text ?? "") && unreachableRetries < UNREACHABLE_RETRIES) {
      record("unreachable");
      unreachableRetries += 1;
      sleep(UNREACHABLE_WAIT_MS);
      resume = leg.sessionId;
      next = UNREACHABLE_RESUME_PROMPT;
      continue;
    }
    const { verdict, error = null } = classify({ leg });
    record(verdict);
    if (verdict === "error") return end("error", null, error);
    if (verdict.startsWith("end:")) return end(verdict.slice("end:".length));
    if (verdict === "next") {
      resume = null;
      next = CONTINUE_PROMPT;
      continue;
    }
    const i = pickAnswer(answers, used, leg.text);
    if (i === -1) return end("unanswered", leg.text);
    used.add(i);
    resume = leg.sessionId;
    next = answers[i].reply;
  }
  return end("leg-cap");
}

/**
 * Drives one entry × arm to its outcome. Pure apart from `spawnLeg` and `readState`.
 * @param {{execute: boolean, prompt: string, answers: {match: string, reply: string}[], budgetUsd: number,
 *   spawnLeg: (args: {prompt: string, resume: string|null, maxBudgetUsd: number}) => string, readState: () => string,
 *   readProgress?: () => string, readCheckpoints?: () => number, sleep?: (ms: number) => void, now?: () => number}} input
 *   `readProgress` is what an execute leg must change to count as progress; it defaults to `readState`. `readCheckpoints`
 *   counts the `plan-checkpoint-<k>` keys the stage log holds, so a plan leg that raised it ended at a checkpoint.
 *   `sleep` and `now` wait out a usage limit; a leg the limit stopped never counts toward the leg cap.
 * @returns {{outcome: "planned"|"executed"|"no-go"|"unanswered"|"error"|"budget-stop"|"leg-cap"|"stalled"|"rate-limited", usd: number,
 *   legs: {phase: string, sessionId: string|null, costUsd: number, denials: number, verdict: string}[], question: string|null,
 *   error: string|null}} `error` carries the reason a leg could not launch, or the corrupt run id `readCheckpoints` threw on
 *   (the leg it followed stays in `legs` and `usd`); every other outcome leaves it null
 */
export function runEntryArm({
  execute, prompt, answers, budgetUsd, spawnLeg, readState, readProgress = readState, readCheckpoints = () => 0, sleep, now,
}) {
  // One note per spawned leg, in leg order: the phase it ran in and, once classified, its `classifyLeg` verdict.
  const notes = [];
  let phase = "plan";
  let stalledLegs = 0;
  let before = null;
  let checkpointsBefore = 0;
  const classify = ({ leg }) => {
    let checkpointed = false;
    // A corrupt run id makes readCheckpoints throw; that ends this replay as an error with the spend so far kept, not the pass.
    if (phase === "plan") {
      try { checkpointed = readCheckpoints() > checkpointsBefore; } catch (err) { return { verdict: "error", error: err.message }; }
    }
    const verdict = classifyLeg({ phase, stateText: readState(), leg, checkpointed });
    notes.at(-1).verdict = verdict;
    if (verdict === "error") return { verdict };
    if (verdict === "no-go") return { verdict: "end:no-go" };
    if (verdict === "checkpoint") return { verdict: "next" };
    if (verdict === "done" && (phase === "execute" || !execute)) return { verdict: phase === "plan" ? "end:planned" : "end:executed" };
    // A gate question is not an idle leg: like any verdict but a `next` that moved nothing, it resets the count.
    if (phase === "execute") {
      stalledLegs = verdict === "next" && progressKey(readProgress()) === before ? stalledLegs + 1 : 0;
      if (stalledLegs >= STALL_LEGS) return { verdict: "end:stalled" };
    }
    if (verdict === "question") return { verdict };
    phase = "execute";
    return { verdict: "next" };
  };
  const result = runLegs({
    prompt, answers, budgetUsd, legCap: legCapFor(execute), classify, sleep, now,
    spawnLeg: (args) => {
      before = phase === "execute" ? progressKey(readProgress()) : null;
      if (phase === "plan") checkpointsBefore = readCheckpoints();
      notes.push({ phase });
      return spawnLeg(args);
    },
  });
  return { ...result, legs: result.legs.map((l, i) => ({ phase: notes[i].phase, ...l, verdict: notes[i].verdict ?? l.verdict })) };
}

/**
 * Copies each session's transcript and its subagent directory out of the Claude projects root into
 * `dest/<project dir>/`, the layout doctor's --dir reads. Returns the number of sessions found.
 */
export function collectTranscripts({ projectsRoot, sessionIds, dest }) {
  let found = 0;
  const dirs = existsSync(projectsRoot) ? readdirSync(projectsRoot) : [];
  for (const sid of new Set(sessionIds.filter(Boolean))) {
    const project = dirs.find((d) => existsSync(join(projectsRoot, d, `${sid}.jsonl`)));
    if (!project) continue;
    found += 1;
    mkdirSync(join(dest, project), { recursive: true });
    cpSync(join(projectsRoot, project, `${sid}.jsonl`), join(dest, project, `${sid}.jsonl`));
    if (existsSync(join(projectsRoot, project, sid))) cpSync(join(projectsRoot, project, sid), join(dest, project, sid), { recursive: true });
  }
  return found;
}

/** Where an entry's spec is read from: an absolute path as is, a relative one inside the entry's repo. */
export const specSource = ({ repoPath, specPath }) => (isAbsolute(specPath) ? specPath : join(repoPath, specPath));

/**
 * A scratch clone of `repoPath` on `BENCH_BASE_BRANCH` at `baseSha`, with the entry's spec copied in. A clone, not a
 * worktree: a replay's execution leg cuts branches, which must never land in the source repo. `defaultBranch`, when
 * given, is also set to `baseSha`: the clone has no remote, so a driver resolves the default branch from local ones.
 * @returns {{dir: string, specRel: string|null}} `specRel` is null when no `specPath` is given
 */
export function cutClone({ repoPath, baseSha, specPath, parent, defaultBranch }) {
  const dir = join(parent, "repo");
  const git = (args) => {
    const r = spawnSync("git", args, { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.trim()}`);
  };
  git(["clone", "--quiet", "--no-checkout", "--", repoPath, dir]);
  git(["-C", dir, "checkout", "--quiet", "-B", BENCH_BASE_BRANCH, baseSha]);
  // A replay must not be able to push to, or fetch from, the repo it was cut from.
  git(["-C", dir, "remote", "remove", "origin"]);
  if (defaultBranch && defaultBranch !== BENCH_BASE_BRANCH) git(["-C", dir, "branch", "--quiet", "--force", defaultBranch, baseSha]);
  if (!specPath) return { dir, specRel: null };
  const specRel = isAbsolute(specPath) ? `docs/superpowers/specs/${basename(specPath)}` : specPath;
  const source = specSource({ repoPath, specPath });
  mkdirSync(join(dir, specRel, ".."), { recursive: true });
  cpSync(source, join(dir, specRel));
  return { dir, specRel };
}

/**
 * Runs every entry × arm of one pass in order, stopping once the budget is spent, and writes each
 * replay's artifacts under `<passDir>/<id>--<arm>/`: leg-<n>.jsonl, state.md, stage-log.jsonl (its run's stage log), runs/
 * (the DEVCYCLE_RUNS_DIR the session wrote), corpus/ (its transcripts) and outcome.json. `<passDir>/pass.json`
 * names the replays the pass was started with, which is what scoring counts. A replay that cannot start
 * or whose leg cannot launch is recorded as an `error` outcome and the pass carries on with the next one.
 * @param {{entries: object[], arms: string[], answers: {prompt: string|null, answers: object[]}[], budget: number}} common
 * @param {{passDir: string, pluginDir: string, model: string, settingsFor: (arm: string) => object, projectsRoot: string,
 *   spawn: (args: string[], options: {cwd: string, env: object}) => string, env?: object}} opts
 * @returns {object[]} one outcome per replay that ran
 */
export function runPass(common, { passDir, pluginDir, model, settingsFor, projectsRoot, spawn, env = process.env }) {
  const outcomes = [];
  let spent = 0;
  mkdirSync(passDir, { recursive: true });
  writeFileSync(join(passDir, "pass.json"), JSON.stringify({ replays: common.entries.flatMap((e) => common.arms.map((arm) => `${e.id}--${arm}`)) }) + "\n");
  for (const [i, entry] of common.entries.entries())
    for (const arm of common.arms) {
      const budgetUsd = common.budget - spent;
      if (budgetUsd <= 0) return outcomes;
      const out = join(passDir, `${entry.id}--${arm}`);
      mkdirSync(join(out, "runs"), { recursive: true });
      const outcome = replay({ entry, arm, answers: common.answers[i], budgetUsd, out, pluginDir, model, settingsFor, projectsRoot, spawn, env });
      writeFileSync(join(out, "outcome.json"), JSON.stringify(outcome, null, 2) + "\n");
      outcomes.push(outcome);
      spent += outcome.usd;
      if (outcome.outcome === "budget-stop") return outcomes;
    }
  return outcomes;
}

/**
 * How many `plan-checkpoint-<k>` keys the planning stage log of `run` holds. No run yet (a state file with no `run:` row, or
 * none at all, or the `run: none` it carries before the run is minted) is 0; any other run id that is not 16 hex is a
 * corrupt state file and throws, so it is never read as "no checkpoints".
 */
export function countCheckpoints(devcycleDir, run) {
  if (!run || run === "none") return 0;
  return readStage(devcycleDir, { run, stage: "planning" }).filter((l) => l.key.startsWith("plan-checkpoint-")).length;
}

// One replay's outcome; a clone that cannot be cut becomes an `error` outcome instead of ending the pass.
function replay({ entry, arm, answers, budgetUsd, out, pluginDir, model, settingsFor, projectsRoot, spawn, env }) {
  const fail = (err) => ({ id: entry.id, size: entry.size, arm, outcome: "error", usd: 0, legs: [], question: null, error: err.message, sessions: 0 });
  let dir;
  let specRel;
  try { ({ dir, specRel } = cutClone({ ...entry, parent: makeTempDir("plan-bench-") })); } catch (err) { return fail(err); }
  const childEnv = legEnv(env, join(out, "runs"));
  const statePath = join(dir, STATE_REL);
  const ledgerPath = join(dir, LEDGER_REL);
  const readIfThere = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "");
  const run = () => field(readIfThere(statePath), "run");
  const readCheckpoints = () => countCheckpoints(join(dir, ".devcycle"), run());
  let n = 0;
  const drive = () => runEntryArm({
    execute: entry.execute,
    prompt: answers.prompt ?? planPrompt(specRel, entry.execute),
    answers: answers.answers,
    budgetUsd,
    readState: () => readIfThere(statePath),
    // A wave that commits tasks without rewriting state.md still advances the ledger.
    readProgress: () => `${readIfThere(statePath)}\n${readIfThere(ledgerPath)}`,
    readCheckpoints,
    sleep: (ms) => {
      console.error(`plan-bench: ${entry.id}--${arm} hit a usage limit; waiting ${Math.ceil(ms / 60_000)} min for its reset`);
      sleepSync(ms);
    },
    spawnLeg: ({ prompt, resume, maxBudgetUsd }) => {
      const stdout = spawn(legArgs({ prompt, resume, pluginDir, settings: settingsFor(arm), model, maxBudgetUsd }), { cwd: dir, env: childEnv });
      writeFileSync(join(out, `leg-${++n}.jsonl`), stdout);
      return stdout;
    },
  });
  const result = drive();
  if (existsSync(statePath)) cpSync(statePath, join(out, STATE_FILE));
  const stageLog = join(dir, ".devcycle", "stage-log", `${run()}.jsonl`);
  if (existsSync(stageLog)) cpSync(stageLog, join(out, "stage-log.jsonl"));
  const sessions = collectTranscripts({ projectsRoot, sessionIds: result.legs.map((l) => l.sessionId), dest: join(out, "corpus") });
  return { id: entry.id, size: entry.size, arm, ...result, sessions };
}

