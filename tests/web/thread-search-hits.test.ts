/**
 * Thread hits of a search answer (web/src/components/tasks/thread-search-hits.ts), the one model the
 * phone search layer and the Home panel's Threads filter both draw: one row per thread, its best
 * ranked request, in the answer's order; rows of other types and rows with no thread are left out;
 * the state word is Closed, else Done, else none.
 */
import { describe, expect, it } from 'vitest';
import { threadRowsOf, threadStateWord } from '../../web/src/components/tasks/thread-search-hits';

const hit = (threadId: string, req: number | undefined, over: Record<string, unknown> = {}) => ({
  type: 'thread', title: `Bed ${threadId}`, snippet: `about ${threadId}`,
  thread: { node: 'node-garden', threadId, ...(req === undefined ? {} : { req }), messageId: `tm-${threadId}-${req ?? 0}`, closed: false, done: false },
  ...over,
});

describe('threadRowsOf', () => {
  it('keeps one row per thread, its first (best) request, in the answer order', () => {
    const rows = threadRowsOf([hit('th-b', 58), hit('th-a', 12), hit('th-b', 57)]);
    expect(rows.map((r) => [r.threadId, r.req])).toEqual([['th-b', 58], ['th-a', 12]]);
    expect(rows[0]).toMatchObject({ node: 'node-garden', title: 'Bed th-b', snippet: 'about th-b', messageId: 'tm-th-b-58', closed: false, done: false });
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
  it('says Closed over Done, Done alone, and nothing for an open thread', () => {
    expect(threadStateWord({ closed: true, done: true })).toBe('Closed');
    expect(threadStateWord({ closed: false, done: true })).toBe('Done');
    expect(threadStateWord({ closed: false, done: false })).toBeUndefined();
  });
});
