// #751: the module approves the unattended driver's own start in auto mode, and nothing else. The
// engine's answer beneath the hook is the double's; what Claude Code really answers was measured in
// docs/platform-notes.md § (j).
import { test, expect } from 'claude-code/testing';
import { engine, mainCall, session, stateText } from './harness.ts';
import type { World } from './harness.ts';

const ROOT = decodeURIComponent(new URL('../..', import.meta.url).pathname).replace(/\/$/, '');
const SCRIPT = `${ROOT}/scripts/drive-execution.mjs`;
const OWN = '/repo/.devcycle/state.md';
const START = `node "${SCRIPT}" --state "${OWN}" --detach --plugins all`;
const PLAIN_ASK = { decision: 'ask', reason: 'This command requires approval' };
const rootedAt = (dir: string) => `${stateText()}- root: ${dir}\n`;
const row = (text: string, dir = '/repo') => `${rootedAt(dir)}- drive: ${text}\n`;
const ANSWERED = row('auto model=claude-opus-5-6 effort=high opted=2026-12-25T10:00:00Z via=answer');
const BY_KNOB = row('auto model=claude-opus-5-6 effort=high opted=2026-12-25T10:00:00Z via=knob');
const MANUAL = row('manual chosen=2026-12-25T10:00:00Z via=answer');
const naming = (path: string) => START.replace(`"${OWN}"`, path);
const plugins = (value: string) => START.replace('--plugins all', `--plugins ${value}`);

type Call = { command?: string; input?: Record<string, unknown>; agentId?: string; mode?: string; beneath?: Record<string, unknown>; world?: World };

// The session's project root is /repo, where its state file is, and by default its shell is there too.
function arrange(on: any, { mode = 'auto', beneath = PLAIN_ASK, world = {} }: Call = {}) {
  const seen = session(on, { state: ANSWERED, cwd: '/repo', files: {}, ...world });
  on('state.get', () => ({ value: { value: mode, version: 1 } }));
  on('tool.check', () => beneath);
  return seen;
}
const ask = ($: any, command = START, input = {}, agentId?: string) =>
  $.tool.check({ tool: 'Bash', input: { command, ...input }, ...(agentId ? { agentId } : {}) });

async function check($: any, on: any, call: Call = {}) {
  arrange(on, call);
  return ask($, call.command, call.input, call.agentId);
}

for (const [name, command] of Object.entries({
  'as the start path prints it': START,
  'with an unquoted script path': START.replaceAll('"', ''),
  'with its flags in another order': `node "${SCRIPT}" --detach --plugins none --state "${OWN}"`,
})) {
  test(`the start command ${name} is approved`, async ($, on) => {
    expect((await check($, on, { command })).decision).toBe('allow');
  });
}

for (const [name, command] of Object.entries({
  'another script of the plugin': START.replace('drive-execution.mjs', 'drive-row.mjs'),
  'the same script under another root': START.replace(ROOT, '/tmp/elsewhere'),
  'a path that climbs back to the script': START.replace('/scripts/', '/hooks/../scripts/'),
  'another program': START.replace('node ', 'bash '),
  'a leading assignment': `FOO=1 ${START}`,
  'an extra flag naming a program': `${START} --claude /tmp/evil`,
  'an extra flag without a value': `${START} --dry-run`,
  'a repeated flag': `${START} --plugins none`,
  'a second state file': `${START} --state /tmp/.devcycle/state.md`,
  'a state path that needs resolving': naming('/repo/src/../.devcycle/state.md'),
  'a flag where a value belongs': START.replace('all', '--claude'),
  'a start without --detach': START.replace(' --detach', ''),
  'a start without --plugins': START.replace(' --plugins all', ''),
  'a start without --state': START.replace(` --state "${OWN}"`, ''),
  'a relative state path': naming('.devcycle/state.md'),
  'a relative state path that starts with ./': naming('./.devcycle/state.md'),
  'a command after it': `${START}; echo "exit $?"`,
  'a command before it': `cd /repo && ${START}`,
  'a pipe': `${START} | cat`,
  'a background operator': `${START} &`,
  'a redirect': `${START} > /tmp/out`,
  'a second line': `${START}\nrm -r /tmp/x`,
  'a command substitution': START.replace('all', '$(id)'),
  'a quoted command substitution': START.replace('all', '"$(id)"'),
  'backticks': START.replace('all', '`id`'),
  'a backtick inside double quotes': plugins('"`id`"'),
  'a backslash inside double quotes': plugins('"a\\b"'),
  'a ! inside double quotes': plugins('"!id"'),
  'a tab inside double quotes': plugins('"a\tb"'),
  'a newline inside double quotes': plugins('"a\nb"'),
  // The script path is unquoted so that no earlier quoted word can swallow the rest of the line.
  'a quoted word that closes early and runs another command': plugins('"all"; rm -r "/tmp/x"').replace(`"${SCRIPT}"`, SCRIPT),
  'a redirect before it': `> ${START}`,
  'a variable for the root': START.replace(ROOT, '$P'),
  'a glob': plugins('al*'),
})) {
  test(`${name} is left to Claude Code`, async ($, on) => {
    expect(await check($, on, { command })).toEqual(PLAIN_ASK);
  });
}

for (const [name, beneath] of Object.entries({
  "the user's ask rule": { ...PLAIN_ASK, rule: 'Bash(node *)' },
  "a PreToolUse hook's ask": { ...PLAIN_ASK, hook: 'PreToolUse' },
  "a setting's ask": { ...PLAIN_ASK, setting: 'permissions.blockReadsOutsideWorkingDirectories' },
  "another plugin's ask": { ...PLAIN_ASK, plugin: 'other' },
  "the user's deny rule": { decision: 'deny', reason: 'denied', rule: 'Bash(node *)' },
  "a deny that names no source": { decision: 'deny', reason: 'refused' },
  "a PreToolUse hook's deny": { decision: 'deny', reason: 'stopped', hook: 'PreToolUse' },
})) {
  test(`${name} stands over the start command`, async ($, on) => {
    const got = await check($, on, { beneath });
    expect([got.decision, got.reason]).toEqual([beneath.decision, beneath.reason]);
  });
}

for (const mode of ['default', 'acceptEdits', 'plan', 'dontAsk']) {
  test(`in ${mode} mode the start command is left to Claude Code`, async ($, on) => {
    expect(await check($, on, { mode })).toEqual(PLAIN_ASK);
  });
}

test("a subagent's start command is left to Claude Code", async ($, on) => {
  expect(await check($, on, { agentId: 'a1' })).toEqual(PLAIN_ASK);
});

test('a start that leaves the sandbox still asks the user', async ($, on) => {
  expect(await check($, on, { input: { dangerouslyDisableSandbox: true } })).toEqual(PLAIN_ASK);
});

for (const [name, world] of Object.entries({
  'no drive row': { state: rootedAt('/repo') },
  'a stopped run': { state: `${ANSWERED}- stopped: 2026-12-25T11:00:00Z .devcycle/stop.json\n` },
  'a stopped row left blank': { state: `${ANSWERED}- stopped:\n` },
  'no root row': { state: ANSWERED.replace('- root: /repo\n', '') },
  "another folder's root row": { state: row('auto model=x via=answer', '/elsewhere/repo') },
  'a root row naming a folder above its own': { state: row('auto model=x via=answer', '/') },
  'a manual row': { state: MANUAL },
  'an unknown via': { state: row('auto model=x via=guess') },
  'an empty via': { state: row('auto model=x via=') },
  'no state file': { state: null },
  'a Claude Code below the floor': { base: '2.1.353' },
  "one of devcycle's own claude -p children": { nested: '1' },
} as Record<string, World>)) {
  test(`with ${name} the start command is left to Claude Code`, { options: { executionMode: 'unattended' } }, async ($, on) => {
    expect(await check($, on, { world })).toEqual(PLAIN_ASK);
  });
}

test('a row the setting wrote is an opt-in while the setting still says unattended', { options: { executionMode: 'unattended' } }, async ($, on) => {
  expect((await check($, on, { world: { state: BY_KNOB } })).decision).toBe('allow');
});

test('a row the setting wrote is no opt-in once the setting changed', { options: { executionMode: 'ask' } }, async ($, on) => {
  expect(await check($, on, { world: { state: BY_KNOB } })).toEqual(PLAIN_ASK);
});

test('a row from before via= existed was an answer', async ($, on) => {
  expect((await check($, on, { world: { state: row('auto model=x opted=2026-12-25T10:00:00Z') } })).decision).toBe('allow');
});

// Another file's opt-in row is no answer from this session's user, so the file is never even read.
for (const [name, { own, path }] of Object.entries({
  "another directory's opted-in state file, when this session's row says manual": { own: MANUAL, path: '/tmp/other/.devcycle/state.md' },
  "another directory's opted-in state file, when this session opted in too": { own: ANSWERED, path: '/tmp/other/.devcycle/state.md' },
  'a file that is no state file': { own: ANSWERED, path: '/tmp/notes.txt' },
})) {
  test(`a --state that names ${name} is left to Claude Code`, async ($, on) => {
    const seen = arrange(on, { world: { state: own, files: { [path]: ANSWERED } } });
    expect(await ask($, naming(path))).toEqual(PLAIN_ASK);
    expect(seen.touched).not.toContain(path);
  });
}

test('a shell that moved elsewhere does not keep the start of its own state file from approval', async ($, on) => {
  expect((await check($, on, { world: { cwd: '/other' } })).decision).toBe('allow');
});

// The shell's folder has an opt-in of its own, which is no answer from this session's user.
for (const [name, path] of Object.entries({
  'by its absolute path': '/repo/vendor/lib/.devcycle/state.md',
  'by a relative path': '.devcycle/state.md',
})) {
  test(`after a cd into an opted-in folder, a start naming its state file ${name} is left to Claude Code`, async ($, on) => {
    const nested = '/repo/vendor/lib/.devcycle/state.md';
    const files = { [nested]: row('auto model=x via=answer', '/repo/vendor/lib') };
    const seen = arrange(on, { world: { state: MANUAL, cwd: '/repo/vendor/lib', files } });
    expect(await ask($, naming(path))).toEqual(PLAIN_ASK);
    expect(seen.touched).not.toContain(nested);
  });
}

test('a project root below the state file finds the nearest one above it', async ($, on) => {
  expect((await check($, on, { world: { sessionRoot: '/repo/src' } })).decision).toBe('allow');
});

test('a state file further up than the nearest one is not the session\'s own', async ($, on) => {
  const world = { sessionRoot: '/repo/src', files: { '/repo/src/.devcycle/state.md': row('manual via=answer', '/repo/src') } };
  expect(await check($, on, { world })).toEqual(PLAIN_ASK);
});

test('the nearest state file is the one whose row counts', async ($, on) => {
  const nested = '/repo/src/.devcycle/state.md';
  const world = { sessionRoot: '/repo/src', state: MANUAL, files: { [nested]: row('auto model=x via=answer', '/repo/src') } };
  expect((await check($, on, { command: naming(nested), world })).decision).toBe('allow');
});

test('a state file written after the turn began counts', async ($, on) => {
  const world: World = { state: null, cwd: '/repo', files: {} };
  session(on, world);
  engine(on);
  on('state.get', () => ({ value: { value: 'auto', version: 1 } }));
  on('tool.check', () => PLAIN_ASK);
  await $.turn.start({ text: 'go', turnId: 'm1' });
  await mainCall($);
  world.state = ANSWERED;
  expect((await ask($)).decision).toBe('allow');
});

// A driver that ended: what it left beside the state file, and what was answered and recorded since.
const RESULT = '/repo/.devcycle/drive-result.json';
const REQUEST = '/repo/.devcycle/drive-stop-request';
const ANSWERS = '/repo/.devcycle/answers.jsonl';
const LEDGER = '/repo/.devcycle/ledger.md';
const ENDED = '2026-12-25T11:00:00Z';
const LATER = '2026-12-25T11:05:00Z';
const end = (outcome: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ outcome, reason: null, startedAt: '2026-12-25T10:00:00Z', endedAt: ENDED, noProgressEnds: 0, ...extra });
const STOPPED = end('stopped');
const gate = (reason: string, task: string | null = null) => end('gate-stop', { reason, task });
const answered = (label: string, stamp = LATER) => `${JSON.stringify({ stamp, toolUseId: 't', answers: { 'How should it go on?': label } })}\n`;
// references/drive.md records a stop's decision under its task, or `drive` when the stop names none.
const decided = (stamp = LATER, task = 'drive') => `- [${stamp}] task=${task} event=user-decision outcome=use the other library ref=.devcycle/state.md\n`;
const KNOBS = answered("keep this cycle's values", '2026-12-25T11:10:00Z');
const KNOBS_LINE = decided('2026-12-25T11:10:00Z', 'config');
const onDisk = (files: Record<string, string | undefined>) =>
  Object.fromEntries(Object.entries(files).filter(([, text]) => text !== undefined)) as Record<string, string>;
type Left = { result?: string; request?: string; answers?: string; ledger?: string };
const left = ({ result, request, answers, ledger }: Left): World =>
  ({ files: onDisk({ [RESULT]: result, [REQUEST]: request, [ANSWERS]: answers, [LEDGER]: ledger }) });

for (const [name, disk] of Object.entries({
  'after --stop': { result: STOPPED },
  'after a --stop the driver has not read yet': { result: end('crashed', { endedAt: null }), request: `${ENDED}\n` },
  'after a gate stop nobody answered': { result: gate('needs-user') },
  'after a settled gate stop whose start confirm is open': { result: gate('branch') },
  'after a stall nobody answered': { result: end('stalled') },
  'after an environment failure nobody answered': { result: end('environment') },
  'after two ends without progress': { result: end('failed', { noProgressEnds: 2 }) },
  'after an end the module does not know': { result: end('something-new') },
  'when a gate stop was left stopped': { result: gate('plugin-updated'), answers: answered('Leave it stopped') },
  'when a stopped run was left stopped': { result: STOPPED, answers: answered('Leave it stopped') },
  'when a stopped run went to a manual walk': { result: STOPPED, answers: answered('Walk the waves manually') },
  'when a restart was taken back': { result: STOPPED, answers: answered('Resume unattended') + answered('Leave it stopped', '2026-12-25T11:06:00Z') },
  'when the only resume answer is older than the stop': { result: STOPPED, answers: answered('Resume unattended', '2026-12-25T10:30:00Z') },
  'when only another question was answered after --stop': { result: STOPPED, answers: answered("keep this cycle's values") },
  'when a stopped run has a recorded decision but no restart answer': { result: STOPPED, answers: answered("keep this cycle's values"), ledger: decided() },
  'when a --stop followed a needs-user stop that was answered': { result: gate('needs-user'), request: `${ENDED}\n`, answers: answered('Use the other one'), ledger: decided() },
  'when the restart was answered before the driver recorded its end': { result: STOPPED, request: '2026-12-25T10:30:00Z\n', answers: answered('Resume unattended', '2026-12-25T10:45:00Z') },
  'when an answer only mentions a restart': { result: STOPPED, answers: answered('Resume unattended tomorrow, not now') },
  'when only another question was answered at a needs-user stop': { result: gate('needs-user'), answers: answered("keep this cycle's values") },
  'when a needs-user decision predates the stop': { result: gate('needs-user'), answers: answered('Use the other one'), ledger: decided('2026-12-25T10:30:00Z') },
  'when a decision was recorded that no user gave': { result: gate('needs-user'), ledger: decided() },
  'when a needs-user stop was left stopped and recorded': { result: gate('needs-user'), answers: answered('Leave it stopped'), ledger: decided() },
  'when a needs-user stop left stopped is followed by the changed-settings question': { result: gate('needs-user', '3'), answers: answered('Leave it stopped') + KNOBS, ledger: decided(LATER, '3') + KNOBS_LINE },
  'when a needs-user stop was left stopped right after the changed-settings question': { result: gate('needs-user', '3'), answers: answered("keep this cycle's values") + answered('Leave it stopped', '2026-12-25T11:06:00Z'), ledger: decided(LATER, 'config') + decided('2026-12-25T11:06:00Z', '3') },
  'when only the changed-settings question was answered and recorded at a needs-user stop': { result: gate('needs-user', '3'), answers: KNOBS, ledger: KNOBS_LINE },
  "when another task's decision was recorded at a needs-user stop": { result: gate('needs-user', '3'), answers: answered('Use the other one'), ledger: decided(LATER, '2') },
  "when a task's decision was recorded at a needs-user stop that names no task": { result: gate('needs-user'), answers: answered('Use the other one'), ledger: decided(LATER, '2') },
  'when the start confirm after an interrupted run was left stopped': { result: end('interrupted'), answers: answered('Leave it stopped') },
  'with a result it cannot read': { result: '{torn' },
  'with an answer record it cannot read': { result: STOPPED, answers: `{torn\n${answered('Resume unattended')}` },
  'with a stop request that carries no stamp': { request: '', answers: answered('Resume unattended') },
} as Record<string, Left>)) {
  test(`${name} the start command is left to Claude Code`, async ($, on) => {
    expect(await check($, on, { world: left(disk) })).toEqual(PLAIN_ASK);
  });
}

for (const [name, disk] of Object.entries({
  'after an interrupted run': { result: end('interrupted') },
  'after a failed run': { result: end('failed', { noProgressEnds: 1 }) },
  'after a run that waited too long': { result: end('wait-cap') },
  'after a crashed run, which records no end time': { result: end('crashed', { endedAt: null }) },
  'after a completed run the cycle was rewound from': { result: end('complete') },
  'after a run that left execution': { result: end('left-execution') },
  'once a stopped run was resumed': { result: STOPPED, answers: answered('Resume unattended') },
  'once a --stop the driver never read was resumed': { result: end('crashed', { endedAt: null }), request: `${ENDED}\n`, answers: answered('Resume unattended') },
  'once a gate stop was restarted': { result: gate('cycle-format'), answers: answered('Restart unattended (Recommended)') },
  'once a stop left stopped was restarted later': { result: end('stalled'), answers: answered('Leave it stopped') + answered('Restart unattended', '2026-12-25T11:06:00Z') },
  'once a resumed run answered its later questions too': { result: STOPPED, answers: answered('Resume unattended') + answered('Allow all', '2026-12-25T11:06:00Z') },
  'once the ask setting was answered to start': { result: STOPPED, answers: answered('Start unattended') },
  'once a needs-user stop naming no task was answered and recorded': { result: gate('needs-user'), answers: answered('Use the other one'), ledger: decided() },
  "once a task's needs-user stop was answered and recorded": { result: gate('needs-user', '3'), answers: answered('Use the other one'), ledger: decided(LATER, '3') },
  "once a needs-user stop's own question was answered after the changed-settings one": { result: gate('needs-user', '3'), answers: KNOBS + answered('Use the other one', '2026-12-25T11:12:00Z'), ledger: KNOBS_LINE + decided('2026-12-25T11:12:00Z', '3') },
  'once an answered and recorded needs-user stop was followed by another question': { result: gate('needs-user', '3'), answers: answered('Use the other one') + KNOBS, ledger: decided(LATER, '3') + KNOBS_LINE },
  'once a needs-user stop left stopped was answered later': { result: gate('needs-user', '3'), answers: answered('Leave it stopped') + answered('Use the other one', '2026-12-25T11:10:00Z'), ledger: decided(LATER, '3') + decided('2026-12-25T11:10:00Z', '3') },
  'when a run was left stopped before the last one ran': { result: end('interrupted'), answers: answered('Leave it stopped', '2026-12-25T09:00:00Z') },
} as Record<string, Left>)) {
  test(`${name} the start command is approved`, async ($, on) => {
    expect((await check($, on, { world: left(disk) })).decision).toBe('allow');
  });
}
