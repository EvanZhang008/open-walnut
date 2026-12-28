/**
 * The takeaway of an archived question (src/core/sessions/takeaway-line.ts, thread-takeaway.ts),
 * C57: it is a sentence of the answer itself, preamble ("Good question.") skipped; no model writes
 * it; a user edit is final; one archived during a streaming answer gets it at that turn's result.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-takeaway'));

import { closeDb } from '../../src/core/session-db.js';
import {
  _resetSessionTrackerForTesting, createSessionRecord, getSessionByClaudeId, updateSessionRecord,
} from '../../src/core/session-tracker.js';
import { bus, EventNames } from '../../src/core/event-bus.js';
import { patchSession } from '../../src/core/sessions/session-lifecycle.js';
import { __resetThreadMetaForTesting } from '../../src/core/sessions/thread-meta.js';
import { __setThreadAiModelForTesting } from '../../src/core/sessions/thread-ai-stub.js';
import {
  __resetThreadTakeawaysForTesting, __threadTakeawaysIdleForTesting, startThreadTakeaways,
} from '../../src/core/sessions/thread-takeaway.js';
import { fallbackTakeaway } from '../../src/core/sessions/takeaway-line.js';
import { noteTurnUserUuid } from '../../src/providers/batch-uuid.js';
import { WALNUT_HOME } from '../../src/constants.js';
import type { SessionThreadMeta } from '../../src/core/types.js';

const SID = 'unit-ai-takeaway-0001';
const ANSWER = 'Good question.\n\nThe cache warms on boot because the loader primes every shard first.';
const FALLBACK = 'The cache warms on boot because the loader primes every shard first.';

let modelCalls = 0;
let handle: { stop: () => void };

const anchor = (msgId: string) => ({ msgId, parent: 'reply-1', quote: { exact: 'the cache' }, source: 'selection' as const, at: '2026-09-26T10:00:00.000Z' });
const tick = (ms = 25) => new Promise((r) => setTimeout(r, ms));
async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) { await tick(); await __threadTakeawaysIdleForTesting(); }
}
async function metaOf(headId: string): Promise<SessionThreadMeta | undefined> {
  return (await getSessionByClaudeId(SID))?.threadMeta?.find((e) => e.headId === headId);
}
async function seed(headId: string): Promise<void> {
  await updateSessionRecord(SID, {
    threadAnchors: [anchor(headId)],
    threadMeta: [{ headId, status: 'open', question: 'why is it warm?', updatedAt: new Date().toISOString() }],
  });
}
function emitResult(result = ANSWER): void {
  bus.emit(EventNames.SESSION_RESULT, { sessionId: SID, result, isError: false }, ['*']);
}
const archive = (headId: string, over: Record<string, unknown> = {}) => ({
  thread_meta: [{ headId, status: 'resolved', ...over }],
});

beforeEach(async () => {
  process.env.WALNUT_THREAD_AI_STUB = 'unit-ai-';
  closeDb();
  _resetSessionTrackerForTesting();
  __resetThreadMetaForTesting();
  __resetThreadTakeawaysForTesting();
  bus.clear();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
  await createSessionRecord(SID, 'task-takeaway', 'proj', '/tmp');
  modelCalls = 0;
  __setThreadAiModelForTesting(async () => { modelCalls += 1; return 'Words of a model.'; });
  handle = startThreadTakeaways();
});

afterEach(async () => {
  handle.stop();
  await settle();
  expect(modelCalls, 'no model writes a takeaway').toBe(0);
  __setThreadAiModelForTesting(null);
  noteTurnUserUuid(SID, undefined);
  delete process.env.WALNUT_THREAD_AI_STUB;
  closeDb();
  _resetSessionTrackerForTesting();
});

describe('fallbackTakeaway', () => {
  it('skips a "Good question." preamble and short sentences', () => {
    expect(fallbackTakeaway(ANSWER)).toBe(FALLBACK);
    expect(fallbackTakeaway('Sure, here it is. Let me explain how the loader primes every shard.')).toBe('Sure, here it is.');
    expect(fallbackTakeaway('Intro.\n\nOK, so. The loader primes every shard before the first request.')).toBe('The loader primes every shard before the first request.');
  });

  it('reads the last prose paragraph: no heading, code fence, table or markdown mark', () => {
    expect(fallbackTakeaway('The loader fills **every** `shard` before the first request.\n\n```\ncode block\n```\n\n| a | b |\n|---|---|')).toBe('The loader fills every shard before the first request.');
    expect(fallbackTakeaway('One. Two. Three.')).toBe('One.');
    // The tag an answer stands in, as a turn's raw text carries it.
    expect(fallbackTakeaway('<walnut-ask-answer thread="3" name="flash">\nA long flash lasts about two seconds.\n</walnut-ask-answer>')).toBe('A long flash lasts about two seconds.');
    expect(fallbackTakeaway(`${'word '.repeat(60)}end.`)).toMatch(/^(word )+word\u2026$/);
    // CJK sample ("the cache warms at startup because the loader fills it first"), as escapes.
    const cjk = '\u7f13\u5b58\u5728\u542f\u52a8\u65f6\u9884\u70ed\u56e0\u4e3a\u52a0\u8f7d\u5668\u4f1a\u5148\u586b\u5145\u3002';
    expect(fallbackTakeaway(cjk)).toBe(cjk);
    expect(fallbackTakeaway('')).toBe('');
    expect(fallbackTakeaway(undefined)).toBe('');
  });
});

describe('the takeaway of an archived question (C57)', () => {
  it('the sentence the page sent stays as it is', async () => {
    await seed('head-t');
    noteTurnUserUuid(SID, 'head-t');
    emitResult();
    await settle();
    await patchSession(SID, archive('head-t', { takeaway: FALLBACK, takeawaySource: 'fallback' }));
    await settle();
    expect(await metaOf('head-t')).toMatchObject({ status: 'resolved', takeaway: FALLBACK, takeawaySource: 'fallback' });
  });

  it('archived while the answer streams: filled in at its result, from that answer', async () => {
    await seed('head-s');
    noteTurnUserUuid(SID, 'head-s'); // delivered, no result yet
    await patchSession(SID, archive('head-s'));
    await settle();
    expect((await metaOf('head-s'))?.takeaway).toBeUndefined();
    emitResult();
    await settle();
    expect(await metaOf('head-s')).toMatchObject({ takeaway: FALLBACK, takeawaySource: 'fallback' });
  });

  it('words the user wrote while the answer streamed are final', async () => {
    await seed('head-u');
    noteTurnUserUuid(SID, 'head-u');
    await patchSession(SID, archive('head-u'));
    await settle();
    await patchSession(SID, { thread_meta: [{ headId: 'head-u', takeaway: 'My words', takeawaySource: 'user' }] });
    emitResult();
    await settle();
    expect(await metaOf('head-u')).toMatchObject({ takeaway: 'My words', takeawaySource: 'user' });
  });

  it('a page from before that still asks for a model\'s sentence gets none, and no waiting state is stored', async () => {
    await seed('head-o');
    await patchSession(SID, archive('head-o', { takeaway: FALLBACK, takeawaySource: 'fallback', takeawayState: 'pending' }));
    await settle();
    const e = await metaOf('head-o');
    expect(e?.takeaway).toBe(FALLBACK);
    expect(e?.takeawayState).toBeUndefined();
  });

  it('no answer text in memory (a restart): the question keeps no takeaway', async () => {
    await seed('head-x');
    await patchSession(SID, archive('head-x'));
    await settle();
    expect((await metaOf('head-x'))?.takeaway).toBeUndefined();
  });
});
