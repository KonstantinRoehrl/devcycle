import { test, expect } from 'claude-code/testing';
import { CEILING, HARD_STOP, OVER_BUDGET, wholePercent } from '../../scripts/depth-bands.mjs';
import { costUSD } from '../../scripts/pricing.mjs';
import { resetAnswer } from '../../scripts/reset-rule.mjs';
import { HAIKU, appended, compact, complete, engine, mainCall, session, spawn, step, usage } from './harness.ts';

// HAIKU is priced, with a 200k window, so the ceiling sits at 70k. MYTHOS has no price, so the rule falls
// back to the bands; given a 200k window it is over budget from 30k and at the hard stop from 40k.
const MYTHOS = 'claude-mythos-9';
const fallbackNote = (at: number, band: string) =>
  `devcycle budget: this subagent is at ≈${at}% of its context window, and its reset cost cannot be priced (no price for ${MYTHOS}; ${band} band), ` +
  `so the fallback bands apply: over budget at ${wholePercent(OVER_BUDGET)}%, hard stop at ${wholePercent(HARD_STOP)}%. Finish with what you have; name what you did not explore.`;
const resetNote = (why: string) =>
  `devcycle budget: hand this work to a fresh agent — ${why}. Finish the current step; write what is done, ` +
  'what is left and the files you touched to the continuation file your brief names, then write the report you owe with status ' +
  '`reset` naming that file, and hand back. If your brief names no continuation file, put those three in that report.';
const BY_COST = 'carrying this context now costs more than a fresh agent would';
const AT_CEILING = `it reached the ${wholePercent(CEILING)}% ceiling of its context window`;
const HARD_STOP_DENY = `devcycle budget: hard stop at ${wholePercent(HARD_STOP)}% of the context window. Do not read further; ` +
  'return what you have and name what you did not explore.';
const CEILING_DENY = `devcycle budget: this subagent reached the ${wholePercent(CEILING)}% ceiling of its context window. Do not read further; ` +
  'write your continuation file and the report you owe with status `reset`, then hand back.';
// A task reviewer's reset is a verdict, the one form scripts/task-verdict.mjs reads from its findings file.
const VERDICT_HANDOVER = 'write your findings file with a `Verdict: reset` line and no `Culprit:` line, put what is done, ' +
  'what is left and the files you read below it, and hand back with `verdict: reset`.';
const REVIEWER_NOTE = `devcycle budget: hand this work to a fresh agent — it reached the ${wholePercent(CEILING)}% ceiling of its context window. ` +
  `Finish the current step; ${VERDICT_HANDOVER}`;
const REVIEWER_CEILING_DENY = `devcycle budget: this subagent reached the ${wholePercent(CEILING)}% ceiling of its context window. Do not read further; ${VERDICT_HANDOVER}`;
const READS = [
  { tool: 'Read', file_path: '/repo/a.md' }, { tool: 'Grep', pattern: 'x' }, { tool: 'Glob', pattern: '*.md' },
  { tool: 'WebFetch', url: 'https://example.com', prompt: 'p' }, { tool: 'WebSearch', query: 'q' },
];
const WRITES = [
  { tool: 'Write', file_path: '/repo/b.md', content: 'c' }, { tool: 'Edit', file_path: '/repo/b.md', old_string: 'c', new_string: 'd' },
  { tool: 'Bash', command: 'ls' },
];
const unpriced = (depth: number) => ({ usage: () => usage(depth, MYTHOS), windows: { a1: 200_000 } });
const figures = (resetCost: number) => JSON.stringify({ implementer: { resetCost, resetCostSource: 'measured', model: HAIKU }, writtenAt: '2026-12-03T00:00:00Z' });

async function subagentAt($: any) {
  await $.turn.start({ text: 'go', turnId: 'm1' });
  await spawn($);
  await step($, 'a1');
}
const read = ($: any, i = 0) => $.tool.call({ tool: 'Read', file_path: `/repo/f${i}.md`, agentId: 'a1' });

test('cost: a deep subagent whose carried cost is under the reset cost goes on unnoted and unrefused, even under enforce', { options: { subagentBudget: 'enforce' } }, async ($, on) => {
  session(on);
  engine(on, { usage: () => usage(44_000) });
  await subagentAt($);
  const r: any = await read($);
  expect([r.deny, r.text, r.context]).toEqual([undefined, 'body', undefined]);
});

test('cost: the reset note comes on the step resetAnswer says reset, not one step earlier, with K from the figures file', async ($, on) => {
  session(on, { figures: figures(0.0035) });
  const depths = [10_000, 30_000, 30_000];
  engine(on, { usage: (i) => usage(depths[i]) });
  await $.turn.start({ text: 'go', turnId: 'm1' });
  await spawn($);
  const contexts = [];
  for (let i = 0; i < depths.length; i++) {
    await step($, 'a1', i);
    contexts.push((await read($, i)).context);
  }
  const answers = depths.map((_, i) => resetAnswer({ depths: depths.slice(0, i + 1), restartDepth: depths[0], resetCost: 0.0035,
    resetCostSource: 'measured', model: HAIKU, window: 200_000 }));
  expect(answers.map((a) => [a.action, a.rule])).toEqual([['continue', 'cost'], ['continue', 'cost'], ['reset', 'cost']]);
  expect(contexts).toEqual([undefined, undefined, [resetNote(BY_COST)]]);
});

test('cost: a continued agent keeps its restart depth and carried cost, so a later turn resets on the same sum', async ($, on) => {
  session(on, { figures: figures(0.0035) });
  const depths = [10_000, 30_000, 30_000];
  engine(on, { usage: (i) => usage(depths[i]) });
  await $.turn.start({ text: 'go', turnId: 'm1' });
  await spawn($);
  await step($, 'a1', 0);
  await step($, 'a1', 1);
  expect((await read($, 0)).context).toBeUndefined();
  await complete($, 'a1');
  await step($, 'a1', 2);
  expect((await read($, 1)).context).toEqual([resetNote(BY_COST)]);
});

test('cost: a compacted subagent restarts its carried cost, its restart depth staying its first request\'s', async ($, on) => {
  session(on, { figures: figures(0.0035) });
  const depths = [10_000, 30_000, 30_000, 30_000];
  engine(on, { usage: (i) => usage(depths[i]) });
  await $.turn.start({ text: 'go', turnId: 'm1' });
  await spawn($);
  await step($, 'a1', 0);
  await step($, 'a1', 1);
  await compact($, 'a1');
  await step($, 'a1', 2);
  expect((await read($, 0)).context).toBeUndefined();
  await step($, 'a1', 3);
  expect((await read($, 1)).context).toEqual([resetNote(BY_COST)]);
});

test('a compacted subagent is not refused on the depth it had before, until a step measures it again', { options: { subagentBudget: 'enforce' } }, async ($, on) => {
  session(on);
  engine(on, { usage: () => usage(72_000) });
  await subagentAt($);
  await compact($, 'a1');
  const r: any = await read($);
  expect([r.deny, r.text, r.context]).toEqual([undefined, 'body', undefined]);
});

test('a precompute, the main conversation\'s compaction and another agent\'s leave a subagent\'s carried cost standing', async ($, on) => {
  session(on, { figures: figures(0.0035) });
  const depths = [10_000, 30_000, 30_000];
  engine(on, { usage: (i) => usage(depths[i]) });
  await $.turn.start({ text: 'go', turnId: 'm1' });
  await spawn($);
  await step($, 'a1', 0);
  await step($, 'a1', 1);
  await compact($, 'a1', 'precompute');
  await compact($);
  await compact($, 'b2');
  await step($, 'a1', 2);
  expect((await read($)).context).toEqual([resetNote(BY_COST)]);
});

test('a skipped compaction leaves the carried cost standing', async ($, on) => {
  session(on, { figures: figures(0.0035) });
  const depths = [10_000, 30_000, 30_000];
  engine(on, { usage: (i) => usage(depths[i]), compactSkips: true });
  await $.turn.start({ text: 'go', turnId: 'm1' });
  await spawn($);
  await step($, 'a1', 0);
  await step($, 'a1', 1);
  await compact($, 'a1');
  await step($, 'a1', 2);
  expect((await read($)).context).toEqual([resetNote(BY_COST)]);
});

test('a task reviewer is told to hand over through a reset verdict, in the note and in the ceiling refusal', { options: { subagentBudget: 'enforce' } }, async ($, on) => {
  session(on);
  engine(on, { usage: () => usage(72_000) });
  await $.turn.start({ text: 'go', turnId: 'm1' });
  await spawn($, { subagentType: 'devcycle:task-reviewer' });
  await step($, 'a1');
  expect(await read($)).toEqual({ deny: REVIEWER_CEILING_DENY });
  const r: any = await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'a1' });
  expect(r.context).toEqual([REVIEWER_NOTE]);
});

test('cost: a missing or malformed figures file falls back to the labelled subagent figure and never throws', async ($, on) => {
  session(on, { figures: '{not json' });
  const depths = [10_000, 30_000, 30_000];
  engine(on, { usage: (i) => usage(depths[i]) });
  await $.turn.start({ text: 'go', turnId: 'm1' });
  await spawn($);
  const contexts = [];
  for (let i = 0; i < depths.length; i++) {
    await step($, 'a1', i);
    contexts.push((await read($, i)).context);
  }
  expect(contexts).toEqual([undefined, undefined, undefined]);
});

test('ceiling: past it the reset note comes whatever the cost, on the first result and every 5th after', async ($, on) => {
  session(on);
  engine(on, { usage: () => usage(72_000), toolText: 'body' });
  await subagentAt($);
  const results = [];
  for (let i = 0; i < 7; i++) results.push(await read($, i));
  const n = resetNote(AT_CEILING);
  expect(results.map((r: any) => r.context ?? [])).toEqual([[n], [], [], [], [], [n], []]);
  expect(results.every((r: any) => r.text === 'body')).toBe(true);
});

test('enforce: at the ceiling reads are refused, Write, Edit and Bash pass, and the record counts both under its end rule', { options: { subagentBudget: 'enforce' } }, async ($, on) => {
  const seen = session(on);
  engine(on, { usage: () => usage(72_000) });
  await subagentAt($);
  for (const input of READS) expect(await $.tool.call({ ...input, agentId: 'a1' } as never)).toEqual({ deny: CEILING_DENY });
  for (const input of WRITES) expect(((await $.tool.call({ ...input, agentId: 'a1' } as never)) as any).text).toBe('body');
  await complete($, 'a1');
  const [{ record }] = appended(seen);
  expect([record.refused, record.warned, record.endRule, record.costBeforeFirstEdit]).toEqual([5, 1, 'ceiling', costUSD(usage(72_000), HAIKU)]);
});

test('warn never refuses, even at the ceiling', { options: { subagentBudget: 'warn' } }, async ($, on) => {
  session(on);
  engine(on, { usage: () => usage(72_000) });
  await subagentAt($);
  const r: any = await read($);
  expect([r.deny, r.text, r.context]).toEqual([undefined, 'body', [resetNote(AT_CEILING)]]);
});

test('fallback: an unpriced model past the over-budget band gets the fallback note, first and every 5th', async ($, on) => {
  session(on);
  engine(on, { ...unpriced(32_000), toolText: 'body' });
  await subagentAt($);
  const results = [];
  for (let i = 0; i < 7; i++) results.push(await read($, i));
  const n = fallbackNote(16, 'over-budget');
  expect(results.map((r: any) => r.context ?? [])).toEqual([[n], [], [], [], [], [n], []]);
});

test('fallback: below the over-budget band nothing is attached', async ($, on) => {
  session(on);
  engine(on, unpriced(20_000));
  await subagentAt($);
  expect((await read($)).context).toBeUndefined();
});

test('fallback: an errored tool result past the budget carries the note too', async ($, on) => {
  session(on);
  engine(on, { ...unpriced(32_000), toolError: true });
  await subagentAt($);
  const r: any = await read($);
  expect([r.isError, r.context]).toEqual([true, [fallbackNote(16, 'over-budget')]]);
});

test('a result that already carries context keeps it, and the note comes after it', async ($, on) => {
  session(on);
  // The loader takes one tool.call per test, so the engine's own answer is extended in place.
  const withContext = (event: string, fn: any) =>
    on(event, event === 'tool.call' ? (...args: any[]) => ({ ...fn(...args), context: ['from beneath'] }) : fn);
  engine(withContext, unpriced(32_000));
  await subagentAt($);
  expect((await read($)).context).toEqual(['from beneath', fallbackNote(16, 'over-budget')]);
});

test('fallback: enforce refuses reads at the hard-stop band, and the record names the fallback rule', { options: { subagentBudget: 'enforce' } }, async ($, on) => {
  const seen = session(on);
  engine(on, unpriced(44_000));
  await subagentAt($);
  for (const input of READS) expect(await $.tool.call({ ...input, agentId: 'a1' } as never)).toEqual({ deny: HARD_STOP_DENY });
  for (const input of WRITES) expect(((await $.tool.call({ ...input, agentId: 'a1' } as never)) as any).text).toBe('body');
  await complete($, 'a1');
  const [{ record }] = appended(seen);
  expect([record.refused, record.warned, record.endRule, record.costBeforeFirstEdit]).toEqual([5, 1, 'fallback', null]);
});

test('fallback: enforce over budget but below the hard stop does not refuse a read, it carries the note', { options: { subagentBudget: 'enforce' } }, async ($, on) => {
  session(on);
  engine(on, unpriced(32_000));
  await subagentAt($);
  const r: any = await read($);
  expect([r.deny, r.text, r.context]).toEqual([undefined, 'body', [fallbackNote(16, 'over-budget')]]);
});

test('an unrecognised tier reads as warn: the note is attached and nothing refused', { options: { subagentBudget: 'bogus' } }, async ($, on) => {
  session(on);
  engine(on, unpriced(44_000));
  await subagentAt($);
  const r: any = await read($);
  expect([r.deny, r.text, r.context]).toEqual([undefined, 'body', [fallbackNote(22, 'hard-stop')]]);
});

test('an assumed window counts: an unpriced model past 15% of 1M gets the fallback note', async ($, on) => {
  session(on);
  engine(on, { usage: () => usage(160_000, MYTHOS) });
  await subagentAt($);
  expect((await read($)).context).toEqual([fallbackNote(16, 'over-budget')]);
});

test('a window the agent list reports bounds the subagent even where the pricing table\'s window would not', async ($, on) => {
  session(on);
  engine(on, { usage: () => usage(20_000, MYTHOS), windows: { a1: 125_000 } });
  await subagentAt($);
  expect((await read($)).context).toEqual([fallbackNote(16, 'over-budget')]);
});

test('once the run is no longer active, a tracked subagent past the ceiling gets no note and no deny', { options: { subagentBudget: 'enforce' } }, async ($, on) => {
  const world: { state?: string; mtime?: number } = {};
  session(on, world);
  engine(on, { usage: () => usage(72_000) });
  await subagentAt($);
  world.state = '# devcycle state\n- stage: done\n- run: none\n';
  await $.turn.start({ text: 'next', turnId: 'm2' });
  const r: any = await read($);
  expect([r.deny, r.text, r.context]).toEqual([undefined, 'body', undefined]);
});

test('forks and teammates are never bounded', { options: { subagentBudget: 'enforce' } }, async ($, on) => {
  session(on);
  engine(on, { usage: () => usage(72_000) });
  await $.turn.start({ text: 'go', turnId: 'm1' });
  await spawn($, { description: 'f1', fork: true });
  await step($, 'f1');
  await spawn($, { description: 't1', isTeammate: true });
  await step($, 't1');
  for (const agentId of ['f1', 't1']) {
    const r: any = await $.tool.call({ tool: 'Read', file_path: '/repo/a.md', agentId });
    expect([r.deny, r.text, r.context]).toEqual([undefined, 'body', undefined]);
  }
});

test('an engine fork, never spawned and listed nowhere, is never bounded', { options: { subagentBudget: 'enforce' } }, async ($, on) => {
  session(on);
  engine(on, { usage: () => usage(72_000) });
  await $.turn.start({ text: 'go', turnId: 'm1' });
  await step($, 'c1');
  const r: any = await $.tool.call({ tool: 'Read', file_path: '/repo/a.md', agentId: 'c1' });
  expect([r.deny, r.text, r.context]).toEqual([undefined, 'body', undefined]);
});

test('off: nothing is attached, nothing refused, and no end rule is recorded', { options: { subagentBudget: 'off' } }, async ($, on) => {
  const seen = session(on);
  engine(on, { usage: () => usage(72_000) });
  await subagentAt($);
  const r: any = await read($);
  expect([r.deny, r.text, r.context]).toEqual([undefined, 'body', undefined]);
  await complete($, 'a1');
  const { record } = appended(seen)[0];
  expect([record.warned, record.refused, record.endRule]).toEqual([0, 0, null]);
});

test('the main loop is never limited', { options: { subagentBudget: 'enforce' } }, async ($, on) => {
  session(on);
  engine(on, { usage: () => usage(72_000) });
  await subagentAt($);
  const r: any = await mainCall($);
  expect([r.deny, r.text]).toEqual([undefined, 'body']);
});
