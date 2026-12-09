/**
 * Thread hits of a search answer (web/src/components/tasks/thread-search-hits.ts), the one model the
 * phone search layer and the Home panel's Threads filter both draw: one row per thread, its best
 * ranked request, in the answer's order; rows of other types and rows with no thread are left out;
 * the state word is the thread's own Closed, else none (never the matched request's Done); the
 * second line is `#n · agent · Closed`, the parts a row lacks left out.
 */
import { describe, expect, it } from 'vitest';
import { THREAD_ROWS_SHOWN, foundThreadsLabel, foundThreadsWords, matchWordsOf, moreThreadsThanShown, threadHitKey, threadMetaLine, threadMetaParts, threadRowsOf, threadStateWord } from '../../web/src/components/tasks/thread-search-hits';

const hit = (threadId: string, req: number | undefined, over: Record<string, unknown> = {}) => ({
  type: 'thread', title: `Bed ${threadId}`, snippet: `about ${threadId}`,
  thread: { node: 'node-garden', threadId, ...(req === undefined ? {} : { req }), messageId: `tm-${threadId}-${req ?? 0}`, closed: false, done: false },
  ...over,
});

describe('threadRowsOf', () => {
  it('keeps one row per thread, its first (best) request, in the answer order', () => {
    const rows = threadRowsOf([hit('th-b', 58), hit('th-a', 12), hit('th-b', 57)]);
    expect(rows.map((r) => [r.threadId, r.req])).toEqual([['th-b', 58], ['th-a', 12]]);
    expect(rows[0]).toMatchObject({ node: 'node-garden', title: 'Bed th-b', snippet: 'about th-b', messageId: 'tm-th-b-58', closed: false });
    expect(rows[0]).not.toHaveProperty('done');
  });

  it('leaves out rows of other types and thread rows without a thread', () => {
    const rows = threadRowsOf([
      { type: 'task', title: 'Water the beds', thread: { node: 'node-garden', threadId: 'th-x' } },
      { type: 'thread', title: 'No pointer' },
      hit('th-c', undefined),
    ]);
    expect(rows.map((r) => r.threadId)).toEqual(['th-c']);
    expect(rows[0].req).toBeUndefined();
  });

  it('two nodes with the same thread id are two rows', () => {
    const other = hit('th-a', 3);
    other.thread = { ...other.thread, node: 'node-orchard' };
    expect(threadRowsOf([hit('th-a', 1), other]).map((r) => r.node)).toEqual(['node-garden', 'node-orchard']);
  });
});

describe('threadStateWord', () => {
  it('says the thread\'s own Closed, and nothing for an open thread', () => {
    expect(threadStateWord({ closed: true })).toBe('Closed');
    expect(threadStateWord({ closed: false })).toBeUndefined();
  });

  it('never says a request\'s Done as the thread\'s: an open thread with one done request reads no state', () => {
    const [row] = threadRowsOf([hit('th-a', 4, { thread: { node: 'node-garden', threadId: 'th-a', req: 4, status: 'done', closed: false, done: true } })]);
    expect(threadStateWord(row)).toBeUndefined();
    expect(threadMetaLine(row, 'Orchard notes')).toBe('#4 \u00b7 Orchard notes');
  });
});

describe('the second line of a thread row', () => {
  it('reads #n, the agent and the state word, each set off by the same middle dot', () => {
    const row = { req: 7, closed: true };
    expect(threadMetaParts(row, 'Orchard notes')).toEqual({ where: '#7 \u00b7 Orchard notes', state: 'Closed' });
    expect(threadMetaLine(row, 'Orchard notes')).toBe('#7 \u00b7 Orchard notes \u00b7 Closed');
  });

  it('leaves out what a row lacks: no number, no agent, an open thread', () => {
    expect(threadMetaLine({ closed: true }, 'Orchard notes')).toBe('Orchard notes \u00b7 Closed');
    expect(threadMetaLine({ req: 3, closed: true })).toBe('#3 \u00b7 Closed');
    expect(threadMetaLine({ req: 3, closed: false }, 'Orchard notes')).toBe('#3 \u00b7 Orchard notes');
    expect(threadMetaParts({ closed: false })).toEqual({ where: '' });
    expect(threadMetaLine({ closed: false })).toBe('');
  });

  it('says a count of found threads with what it counts, in Home\'s words', () => {
    expect(foundThreadsLabel(3, false)).toBe('3');
    expect(foundThreadsWords(1, false)).toBe('1 thread');
    expect(foundThreadsWords(3, false)).toBe('3 threads');
    expect(foundThreadsWords(20, true)).toBe('20+ threads');
  });

  it('says "+" only over a full screen of threads: one thread filling the page reads "1 thread"', () => {
    expect(foundThreadsWords(1, true)).toBe('1 thread');
    expect(foundThreadsWords(5, true)).toBe('5 threads');
    expect(foundThreadsLabel(THREAD_ROWS_SHOWN - 1, true)).toBe(String(THREAD_ROWS_SHOWN - 1));
    expect(foundThreadsLabel(THREAD_ROWS_SHOWN, true)).toBe(`${THREAD_ROWS_SHOWN}+`);
    expect(moreThreadsThanShown(THREAD_ROWS_SHOWN, false)).toBe(false);
    expect(moreThreadsThanShown(1, true)).toBe(false);
  });

  it('keys a hit by its agent and thread', () => {
    expect(threadHitKey({ node: 'node-garden', threadId: 'th-bed' })).toBe('node-garden/th-bed');
  });

  it('marks the searched words of two letters or more, each once, in any case', () => {
    expect(matchWordsOf('  Sunny  corner sunny a ')).toEqual(['sunny', 'corner']);
    expect(matchWordsOf('')).toEqual([]);
  });
});
