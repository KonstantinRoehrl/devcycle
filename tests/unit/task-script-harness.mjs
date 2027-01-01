// Calls a task script the way its command line runs it, with the same arguments, folder, environment,
// printed JSON object and exit status, but in the test process: its exported function answers without
// starting Node.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import "./helpers.mjs";
import { taskCommit } from "../../src/execute/task-commit.mjs";
import { dispatch } from "../../src/execute/task-dispatch.mjs";
import { intake } from "../../src/execute/task-intake.mjs";
import { runTaskScript } from "../../src/execute/task-ledger.mjs";
import { verdict } from "../../src/execute/task-verdict.mjs";

const BODIES = {
  "task-commit": (argv) => taskCommit(argv),
  "task-dispatch": (argv, input) => dispatch(argv, input),
  "task-intake": (argv) => intake(argv),
  "task-verdict": (argv) => verdict(argv),
};

// Changes process.env in place: replacing the object would not reach os.homedir() or os.tmpdir().
function setEnvironment(env) {
  for (const key of Object.keys(process.env)) if (env[key] === undefined) delete process.env[key];
  for (const [key, value] of Object.entries(env)) if (value !== undefined) process.env[key] = value;
}

function inProcess(name, args, { cwd, env, input }) {
  const saved = { env: { ...process.env }, cwd: process.cwd(), exitCode: process.exitCode, out: process.stdout.write, err: process.stderr.write };
  const result = { status: 0, stdout: "", stderr: "" };
  try {
    setEnvironment(env);
    process.chdir(cwd);
    process.exitCode = undefined;
    process.stdout.write = (text) => { result.stdout += text; return true; };
    process.stderr.write = (text) => { result.stderr += text; return true; };
    runTaskScript(name, () => BODIES[name](args, input));
    result.status = process.exitCode ?? 0;
  } finally {
    process.stdout.write = saved.out;
    process.stderr.write = saved.err;
    process.exitCode = saved.exitCode;
    process.chdir(saved.cwd);
    setEnvironment(saved.env);
  }
  // task-verdict.mjs answers a failed commit in a wrapper it does not export, and in process that
  // failure reads as exit 3 whatever its cause.
  if (name === "task-verdict" && result.status === 3)
    throw new Error(`task-verdict exit 3 can differ from its command line, so pass launch: true: ${result.stdout}`);
  return result;
}

/**
 * `{ status, stdout, stderr }` of the task script `name`. `launch: true` starts it as a process, which a
 * test needs for the command line itself, a module preloaded through NODE_OPTIONS, or a task-verdict
 * exit 3, which in process throws instead.
 */
export function callTaskScript(name, args, { cwd, env = process.env, input = "", launch = false }) {
  if (!launch) return inProcess(name, args, { cwd, env, input });
  const script = fileURLToPath(new URL(`../../src/execute/${name}.mjs`, import.meta.url));
  return spawnSync(process.execPath, [script, ...args], { cwd, env, input, encoding: "utf8" });
}
