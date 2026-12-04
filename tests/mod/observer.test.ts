import { test, expect } from 'claude-code/testing';
import { costUSD } from '../../scripts/pricing.mjs';
import { HAIKU, RUN, appended, complete, engine, mainCall, session, spawn, step, usage } from './harness.ts';

const RECORD = {
  agentId: 'a1', agentType: 'devcycle:implementer', requestedModel: 'haiku', resolvedModel: HAIKU, parentAgentId: null,
  background: false, fork: false, steps: 2, peakDepth: 32_000, window: 200_000, windowAssumed: false, windowSource: 'pricing', peakBand: 'over-budget',
  toolResultChars: 42, warned: 0, refused: 0, endRule: null, costBeforeFirstEdit: null, reason: 'answer', isAborted: false,
};

test('spawn, steps and complete start one agent-trace flush through the sink without waiting on it', async ($, on) => {
  const seen = session(on, { hangAppend: true });
  engine(on, { usage: (i) => usage(i === 0 ? 20_000 : 32_000), toolText: 'x'.repeat(42) });
  await $.turn.start({ text: 'go', turnId: 'm1' });
  await spawn($, { model: 'haiku' });
  await step($, 'a1', 0);
  await $.tool.call({ tool: 'Read', file_path: '/repo/a.md', agentId: 'a1' });
  await step($, 'a1', 1);
  await complete($, 'a1');
  expect(seen.runs.filter((r) => r.argv[2] === 'append').map((r) => r.argv.length)).toEqual([3]);
  expect(appended(seen)).toEqual([{ run: RUN, session: 'session-a', cwd: '/repo/src', record: RECORD }]);
});

test('a listed agent first seen at its first step (its spawn lost to a reload) is tracked anyway, with null enrichment', async ($, on) => {
  const seen = session(on);
  engine(on, { usage: () => usage(20_000), listed: ['b2'] });
  await $.turn.start({ text: 'go', turnId: 'm1' });
  await step($, 'b2');
  await complete($, 'b2');
  expect(appended(seen).map((e) => e.record)).toEqual([{
    agentId: 'b2', agentType: null, requestedModel: null, resolvedModel: null, parentAgentId: null, background: false,
    fork: false, steps: 1, peakDepth: 20_000, window: 200_000, windowAssumed: false, windowSource: 'pricing', peakBand: 'ok', toolResultChars: 0,
    warned: 0, refused: 0, endRule: null, costBeforeFirstEdit: null, reason: 'answer', isAborted: false,
  }]);
});

test('a step with no usage is skipped: it neither counts nor moves the peak', async ($, on) => {
  const seen = session(on);
  engine(on, { usage: (i) => (i === 1 ? null : usage(20_000)) });
  await $.turn.start({ text: 'go', turnId: 'm1' });
  await spawn($);
  await step($, 'a1', 0);
  await step($, 'a1', 1);
  await complete($, 'a1');
  const [{ record }] = appended(seen);
  expect([record.steps, record.peakDepth]).toEqual([1, 20_000]);
});

test('an aborted turn is recorded, with its reason and isAborted', async ($, on) => {
  const seen = session(on);
  engine(on);
  await $.turn.start({ text: 'go', turnId: 'm1' });
  await spawn($);
  await step($, 'a1');
  await complete($, 'a1', 'aborted');
  const [{ record }] = appended(seen);
  expect([record.reason, record.isAborted]).toEqual(['aborted', true]);
});

test('a model with no knowable window records null window and band; an unpriced one records the assumed window', async ($, on) => {
  const seen = session(on);
  engine(on, { usage: (_i, agentId) => usage(20_000, agentId === 'a1' ? 'claude-sonnet-4-5-20250929' : 'claude-mythos-9') });
  await $.turn.start({ text: 'go', turnId: 'm1' });
  await spawn($);
  await step($, 'a1');
  await complete($, 'a1');
  await spawn($, { description: 'a2' });
  await step($, 'a2');
  await complete($, 'a2');
  const records = appended(seen).map((e) => e.record);
  expect([records[0].window, records[0].peakBand, records[0].windowAssumed, records[0].windowSource]).toEqual([null, null, false, null]);
  expect([records[1].window, records[1].peakBand, records[1].windowAssumed, records[1].windowSource]).toEqual([1_000_000, 'ok', true, 'assumed']);
});

test('a continued agent writes another record under the same agentId, its counters reset and its identity kept', async ($, on) => {
  const seen = session(on);
  engine(on, { usage: () => usage(20_000) });
  await $.turn.start({ text: 'go', turnId: 'm1' });
  await spawn($);
  await step($, 'a1');
  await step($, 'a1', 1);
  await complete($, 'a1');
  await step($, 'a1', 2);
  await complete($, 'a1');
  const records = appended(seen).map((e) => e.record);
  expect(records.map((r) => [r.agentId, r.agentType, r.steps])).toEqual([['a1', 'devcycle:implementer', 2], ['a1', 'devcycle:implementer', 1]]);
});

test('a continued agent keeps its reported window, and a later turn with no measured step has no band', async ($, on) => {
  const seen = session(on);
  engine(on, { usage: (i) => (i === 1 ? null : usage(20_000)), windows: { a1: 125_000 } });
  await $.turn.start({ text: 'go', turnId: 'm1' });
  await spawn($);
  await step($, 'a1', 0);
  await complete($, 'a1');
  await step($, 'a1', 1);
  await complete($, 'a1');
  const { record } = appended(seen)[1];
  expect([record.steps, record.window, record.windowSource, record.peakBand]).toEqual([0, 125_000, 'platform', null]);
});

test('an engine fork (compaction, memory), never spawned and listed nowhere, is not traced; the list is asked once', async ($, on) => {
  const seen = session(on);
  const asked = engine(on, { usage: () => usage(20_000) });
  await $.turn.start({ text: 'go', turnId: 'm1' });
  await step($, 'c1', 0);
  await $.tool.call({ tool: 'Read', file_path: '/repo/a.md', agentId: 'c1' });
  await step($, 'c1', 1);
  await complete($, 'c1');
  expect([appended(seen), asked.listCalls]).toEqual([[], 1]);
});

test('main-loop steps and completions write nothing', async ($, on) => {
  const seen = session(on);
  engine(on);
  await $.turn.start({ text: 'go', turnId: 'm1' });
  await step($);
  await $.turn.complete({ turnId: 'm1', answer: '', durationMs: 1, isAborted: false, reason: 'answer' });
  await mainCall($);
  expect(appended(seen)).toEqual([]);
});

const windowRuns = (seen: any) => seen.runs.filter((r: any) => r.argv[2] === 'window').map((r: any) => JSON.parse(r.init?.stdin ?? 'null'));

test('a window the agent list reports wins over the pricing table, and the sink records it once, at the first measured step', async ($, on) => {
  const seen = session(on);
  const asked = engine(on, { usage: () => usage(20_000), windows: { a1: 125_000, a2: 1.5 } });
  await $.turn.start({ text: 'go', turnId: 'm1' });
  await spawn($);
  await step($, 'a1', 0);
  await step($, 'a1', 1);
  await complete($, 'a1');
  await step($, 'a1', 2);
  await complete($, 'a1');
  await spawn($, { description: 'a2' });
  await step($, 'a2');
  await complete($, 'a2');
  expect(windowRuns(seen)).toEqual([{ run: RUN, session: 'session-a', cwd: '/repo/src', agentId: 'a1', window: 125_000 }]);
  const records = appended(seen).map((e) => e.record);
  expect(records.map((r) => [r.agentId, r.window, r.windowSource, r.windowAssumed, r.peakBand])).toEqual([
    ['a1', 125_000, 'platform', false, 'over-budget'], ['a1', 125_000, 'platform', false, 'over-budget'], ['a2', 200_000, 'pricing', false, 'ok'],
  ]);
  expect(asked.listCalls).toBe(2);
});

test('a loop with no spawn on record asks the agent list once for both whether it counts and its window', async ($, on) => {
  const seen = session(on);
  const asked = engine(on, { usage: () => usage(20_000), listed: ['b1'], windows: { b1: 125_000 } });
  await $.turn.start({ text: 'go', turnId: 'm1' });
  await step($, 'b1', 0);
  await step($, 'b1', 1);
  await complete($, 'b1');
  expect(asked.listCalls).toBe(1);
  expect(windowRuns(seen)).toEqual([{ run: RUN, session: 'session-a', cwd: '/repo/src', agentId: 'b1', window: 125_000 }]);
  expect(appended(seen)[0].record.window).toBe(125_000);
});

const edit = ($: any, agentId: string) => $.tool.call({ tool: 'Edit', file_path: '/repo/b.md', old_string: 'c', new_string: 'd', agentId });
const write = ($: any, agentId: string, file_path: string) => $.tool.call({ tool: 'Write', file_path, content: 'c', agentId });

test('a continuation turn is never recorded as a start-up cost, whether or not the first turn edited', async ($, on) => {
  const seen = session(on);
  engine(on, { usage: () => usage(10_000) });
  await $.turn.start({ text: 'go', turnId: 'm1' });
  for (const agentId of ['a1', 'a2']) {
    await spawn($, { description: agentId });
    await step($, agentId, 0);
    if (agentId === 'a1') await edit($, agentId);
    await complete($, agentId);
    await step($, agentId, 1);
    await edit($, agentId);
    await complete($, agentId);
  }
  expect(appended(seen).map((e) => [e.record.agentId, e.record.costBeforeFirstEdit]))
    .toEqual([['a1', costUSD(usage(10_000), HAIKU)], ['a1', null], ['a2', null], ['a2', null]]);
});

test('writing the continuation file, the report or the findings file an agent owes is not its first edit', async ($, on) => {
  const seen = session(on);
  engine(on, { usage: () => usage(10_000) });
  await $.turn.start({ text: 'go', turnId: 'm1' });
  await spawn($);
  await step($, 'a1', 0);
  await write($, 'a1', '/repo/.devcycle/briefs/3-implementer-continuation.md');
  await write($, 'a1', '/repo/.devcycle/reports/3.md');
  await complete($, 'a1');
  await spawn($, { description: 'a2' });
  await step($, 'a2', 0);
  await write($, 'a2', '/repo/.devcycle/findings/3-round-1.md');
  await step($, 'a2', 1);
  await edit($, 'a2');
  await step($, 'a2', 2);
  await complete($, 'a2');
  expect(appended(seen).map((e) => [e.record.agentId, e.record.costBeforeFirstEdit]))
    .toEqual([['a1', null], ['a2', 2 * costUSD(usage(10_000), HAIKU)]]);
});

test('costBeforeFirstEdit prices the steps up to the first Edit or Write; an agent that never edits records null', async ($, on) => {
  const seen = session(on);
  engine(on, { usage: () => usage(10_000) });
  await $.turn.start({ text: 'go', turnId: 'm1' });
  await spawn($);
  await step($, 'a1', 0);
  await step($, 'a1', 1);
  await $.tool.call({ tool: 'Edit', file_path: '/repo/b.md', old_string: 'c', new_string: 'd', agentId: 'a1' });
  await step($, 'a1', 2);
  await complete($, 'a1');
  await spawn($, { description: 'a2' });
  await step($, 'a2', 0);
  await complete($, 'a2');
  const [first, second] = appended(seen).map((e) => e.record);
  expect([first.agentId, first.costBeforeFirstEdit, second.agentId, second.costBeforeFirstEdit])
    .toEqual(['a1', 2 * costUSD(usage(10_000), HAIKU), 'a2', null]);
});
