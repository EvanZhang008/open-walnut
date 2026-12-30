/**
 * How a session is asked for its handoff summary (src/core/sessions/handoff-summary.ts askOld): the runner keeps the
 * object of a CLI that exited, so its owner says whether one runs, and only one known to be gone is started again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const R = vi.hoisted(() => ({ calls: [] as string[], asked: [] as unknown[][], cancelled: [] as string[], answer: Promise.resolve('the summary') as Promise<string> }));
vi.mock('../../../src/providers/claude-code-session.js', () => ({
  sessionRunner: {
    reinitialize: async () => { R.calls.push('resume'); },
    // An object is there whether or not its CLI runs, as in the runner.
    getOrAttachLiveSession: async () => {
      R.calls.push('attach');
      return { askSideQuestion: (...a: unknown[]) => { R.asked.push(a); return R.answer; }, cancelSideQuestion: (id: string) => { R.cancelled.push(id); } };
    },
  },
}));

const H = vi.hoisted(() => ({ view: null as unknown }));
vi.mock('../../../src/providers/host-judged-view.js', () => ({ hostJudgedView: async () => H.view }));

import { __setOwnerViewForTesting } from '../../../src/core/sessions/replaced-session.js';
import { askOld, draftQuestion, writeHandoffSummary, __setSummaryDepsForTesting } from '../../../src/core/sessions/handoff-summary.js';

const old = { claudeSessionId: 'sid-parser', engine: 'claude' } as never;

describe('asking a session for its handoff summary', () => {
  beforeEach(() => { R.calls = []; R.asked = []; R.cancelled = []; R.answer = Promise.resolve('the summary'); H.view = null; });
  afterEach(() => { __setOwnerViewForTesting(null); __setSummaryDepsForTesting(null); });

  it('starts one whose CLI exited, though the runner still holds an object of it', async () => {
    __setOwnerViewForTesting(async () => ({ alive: false, hold: 'idle' }) as never);
    expect(await askOld(old, 'Write it.', 5_000)).toBe('the summary');
    expect(R.calls).toEqual(['resume', 'attach']);
  });

  it.each([['runs', { alive: true, hold: 'idle' }], ['is not known to run or not', null]])('never starts one that %s', async (_name, view) => {
    __setOwnerViewForTesting(async () => view as never);
    expect(await askOld(old, 'Write it.', 5_000)).toBe('the summary');
    expect(R.calls).toEqual(['attach']);
  });

  it.each([
    ['ended by its own row', { alive: false, live: false }, ['attach', 'resume', 'attach']],
    ['still running by its own row', { alive: true, live: false }, ['attach']],
    ['not known here', null, ['attach']],
  ])('a host that holds no live session of one %s', async (_name, view, calls) => {
    __setOwnerViewForTesting(async () => null);
    H.view = view;
    let refused = 0;
    Object.defineProperty(R, 'answer', { configurable: true, get: () => (refused++ ? Promise.resolve('the summary') : Promise.reject(new Error('askSideQuestion on cloud: no_live_session'))), set: () => {} });
    try {
      const said = await askOld(old, 'Write it.', 5_000).catch((err: Error) => err.message);
      expect(said).toBe(calls.length > 1 ? 'the summary' : 'askSideQuestion on cloud: no_live_session');
      expect(R.calls).toEqual(calls);
    } finally {
      Object.defineProperty(R, 'answer', { configurable: true, writable: true, value: Promise.resolve('the summary') });
    }
  });

  it('writes no summary of a conversation there is no copy of', async () => {
    const own = vi.fn(async () => 'a summary of nothing');
    __setSummaryDepsForTesting({ own });
    expect(await writeHandoffSummary({ task: { id: 't', title: 'T' }, old, messages: async () => [], where: 'to cloud', away: true })).toBeNull();
    expect(own).not.toHaveBeenCalled();
    expect(await writeHandoffSummary({ task: { id: 't', title: 'T' }, old, messages: async () => [], unread: 'what an earlier move carried', where: 'to cloud', away: true })).toMatchObject({ by: 'walnut' });
  });

  it('takes the question back when nobody waits for it any more', async () => {
    __setOwnerViewForTesting(async () => ({ alive: true, hold: 'idle' }) as never);
    R.answer = new Promise(() => {});
    const cancel = new AbortController();
    const own = vi.fn(async () => null);
    __setSummaryDepsForTesting({ own });
    const written = writeHandoffSummary({ task: { id: 't', title: 'T' }, old, messages: async () => [], where: 'to cloud', signal: cancel.signal });
    await vi.waitFor(() => expect(R.asked).toHaveLength(1));
    cancel.abort();
    expect(await written).toBeNull();
    expect(R.cancelled).toEqual([R.asked[0][3]]);
    expect(own).not.toHaveBeenCalled();
  });

  it('says the conversation is too long only when it is', () => {
    expect(draftQuestion('from this Mac to cloud')).toContain('too long to go with it');
    expect(draftQuestion('to a new session', true)).not.toContain('too long');
  });
});
