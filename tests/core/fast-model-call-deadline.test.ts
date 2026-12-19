/**
 * A fast-model read something waits on (it carries a cap) never outlasts its caller
 * (src/core/fast-model-call.ts fitToCaller, src/lib/answer-by.ts): inside a request that says when
 * its caller stops waiting, the read's budget is cut to what is left less ANSWER_RETURN_MS; with
 * less than MIN_READ_MS left it throws its timeout at once; a read built to outlive its request
 * (outlivesCaller, the Done check's) keeps its own cap; a read with no cap is background work and
 * keeps its budget whichever request started it; the thread check's capped reads (auditRead)
 * answer null with no call when no time is left.
 * Fake: sendMessage, getConfig. Real: the budgets and the deadline scope.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const sendMessageMock = vi.fn();
vi.mock('../../src/model/model.js', () => ({
  sendMessage: (...args: unknown[]) => sendMessageMock(...args),
}));
vi.mock('../../src/core/config-manager.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/config-manager.js')>()),
  getConfig: async () => ({ agent: { main_provider: 'bedrock' }, providers: { bedrock: {} } }),
}));
vi.mock('../../src/core/cheap-model.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/cheap-model.js')>()),
  backgroundAiDisabled: () => false,
}));

import { ANSWER_RETURN_MS, callFastModel, fitToCaller, MIN_READ_MS } from '../../src/core/fast-model-call.js';
import { FastCallTimeoutError } from '../../src/core/cheap-model.js';
import { withAnswerBy } from '../../src/lib/answer-by.js';
import { auditRead, setAuditReadOverride } from '../../src/core/org/thread-audit-call.js';
import { DONE_READ_CAP_MS, judgeDoneCards } from '../../src/core/org/done-has-result.js';

const text = (t: string) => ({ content: [{ type: 'text', text: t }], stopReason: 'end_turn' });
/** A model that answers only when its call is given up (aborted), as a slow one does. */
const slowModel = () => sendMessageMock.mockImplementation(({ signal }: { signal: AbortSignal }) =>
  new Promise((resolve) => signal.addEventListener('abort', () => resolve({ content: [], aborted: true }), { once: true })));
/** The abort timers callFastModel set, by their milliseconds. */
let timers: number[] = [];
/** The longest timer armed (above 100 ms, so not a poll); one must have been armed. */
const longestTimer = (): number => {
  const long = timers.filter((ms) => ms > 100);
  expect(long.length).toBeGreaterThan(0);
  return Math.max(...long);
};

beforeEach(() => {
  sendMessageMock.mockReset();
  timers = [];
  const real = globalThis.setTimeout;
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
    timers.push(ms ?? 0);
    return real(fn, ms, ...rest);
  }) as typeof setTimeout);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); setAuditReadOverride('whole', null); });

/**
 * Holds Date still (timers stay real): the read's lazy imports before it reads the clock took
 * past the caller's deadline on a loaded machine (2026-12-03, 48 spinners on 48 CPUs: no time was
 * left, so no abort timer was armed at all). With the clock held, what is left is exactly the
 * deadline given, and the abort timer's delay says which budget the read took.
 */
const holdDate = () => vi.useFakeTimers({ toFake: ['Date'] });

describe('fitToCaller', () => {
  it('keeps the budget outside a request, cuts it inside one, and is null with too little left', () => {
    const now = Date.now();
    expect(fitToCaller(8_000, now)).toBe(8_000);
    withAnswerBy(now + 5_000, () => {
      expect(fitToCaller(8_000, now)).toBe(5_000 - ANSWER_RETURN_MS);
      expect(fitToCaller(2_000, now)).toBe(2_000);
    });
    withAnswerBy(now + ANSWER_RETURN_MS + MIN_READ_MS - 1, () => expect(fitToCaller(8_000, now)).toBeNull());
  });
});

describe('callFastModel under its caller\'s deadline', () => {
  it('a read inside a live scope gives up before the caller does', async () => {
    slowModel();
    holdDate();
    const by = Date.now() + 3_000;
    await expect(withAnswerBy(by, () => callFastModel({ system: 's', input: 'i', source: 'thread-audit', directMs: 8_000, capMs: 8_000 })))
      .rejects.toBeInstanceOf(FastCallTimeoutError);
    // The slow model answers only on its abort: the abort timer, armed for the caller's deadline
    // less ANSWER_RETURN_MS and not for the read's own 8 s, is what ended the read.
    expect(timers).toContain(3_000 - ANSWER_RETURN_MS);
    expect(longestTimer()).toBeLessThanOrEqual(3_000 - ANSWER_RETURN_MS);
  });

  it('throws its timeout at once, with no call, when less than MIN_READ_MS is left', async () => {
    await expect(withAnswerBy(Date.now() + ANSWER_RETURN_MS + 500, () => callFastModel({ system: 's', input: 'i', source: 'thread-audit', directMs: 8_000, capMs: 8_000 })))
      .rejects.toBeInstanceOf(FastCallTimeoutError);
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it('a read with no cap is background work: started inside a request, it keeps its whole budget', async () => {
    // 2026-11-30 review: a thread check or a join check started beside a write, while the write's
    // handler still ran, was cut to the caller's last seconds or skipped, and that work was lost.
    sendMessageMock.mockResolvedValue(text('ok'));
    const out = await withAnswerBy(Date.now() + ANSWER_RETURN_MS + 500, () => callFastModel({ system: 's', input: 'i', source: 'thread-audit', directMs: 30_000 }));
    expect(out.text).toBe('ok');
    expect(timers).toContain(30_000);
  });

  it('outlivesCaller keeps its own cap inside a live scope', async () => {
    sendMessageMock.mockResolvedValue(text('ok'));
    const out = await withAnswerBy(Date.now() + 3_000, () => callFastModel({ system: 's', input: 'i', source: 'thread-done-check', directMs: 20_000, capMs: 20_000, outlivesCaller: true }));
    expect(out.text).toBe('ok');
    expect(timers).toContain(20_000);
  });

  it('the Done check\'s 20 s read inside a live 3 s scope is not cut', async () => {
    sendMessageMock.mockResolvedValue(text('1: result | holds the link'));
    await withAnswerBy(Date.now() + 3_000, () => judgeDoneCards('task-1', [{ id: 'c1', title: 'Report', summary: 'The report is at the link.' }]));
    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    expect(timers).toContain(DONE_READ_CAP_MS);
  });
});

describe('auditRead under its caller\'s deadline', () => {
  it('a seam that answers slowly is cut at the caller\'s deadline, and no time left makes no call', async () => {
    let calls = 0;
    setAuditReadOverride('whole', () => { calls += 1; return new Promise<string>(() => {}); });
    holdDate();
    const r = await withAnswerBy(Date.now() + 3_000, () => auditRead('whole', { system: 's', input: 'i', taskId: 't', capMs: 8_000 }));
    expect(r).toMatchObject({ text: null, called: true });
    // The seam never answers, so the cut timer ended the read: it was armed for the caller's
    // deadline less ANSWER_RETURN_MS, not for the read's own 8 s cap.
    expect(timers).toContain(3_000 - ANSWER_RETURN_MS);
    expect(longestTimer()).toBeLessThanOrEqual(3_000 - ANSWER_RETURN_MS);
    const none = await withAnswerBy(Date.now() + ANSWER_RETURN_MS + 500, () => auditRead('whole', { system: 's', input: 'i', taskId: 't', capMs: 8_000 }));
    expect(none).toEqual({ text: null, called: false, ms: 0, miss: 'no_time' });
    expect(calls).toBe(1);
  });

  it('a read with no cap is made whatever is left of the request that started it', async () => {
    setAuditReadOverride('matter', async () => 'NONE');
    const r = await withAnswerBy(Date.now() + ANSWER_RETURN_MS + 500, () => auditRead('matter', { system: 's', input: 'i', taskId: 't' }));
    expect(r).toMatchObject({ text: 'NONE', called: true });
    setAuditReadOverride('matter', null);
  });
});
