/**
 * What a merge leaves open stays in his sight (src/core/org/thread-merge-left.ts; 2026-12-24, the
 * user: a thread that was not finished was merged, and nothing tracked its matter any more).
 * Pure: the model, no store. The route and the op: tests/e2e/thread-merge-left.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { leftOpenMissing, leftSaid, leftUnsaidRefusal, leftWrite, needsLeft, nothingLeft } from '../../../src/core/org/thread-merge-left.js';
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js';

const AT = '2026-12-01T10:00:00.000Z';
const NODE = 'task:garden';

function card(id: string, over: Partial<OrgThread> = {}, replies?: string[]): OrgThread {
  return {
    id, title: `Matter ${id}`, titled: true, state: 'working',
    messages: [{ id: `tm-${id.slice(3)}01`, at: AT, text: `question of ${id}`, via: 'chat', ...(replies ? { replies: replies.map((text, i) => ({ name: `r${i}`, text, at: AT, filedAt: AT, kind: 'answer', from: 'summary' })) } : {}) }],
    createdAt: AT, updatedAt: AT, ...over,
  } as OrgThread;
}
const file = (...threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: 'garden', threads }) as ThreadsFile;

describe('who must say what a merge leaves open', () => {
  it('a thread the node wrote on, or one with no message of his; not his words nobody answered', () => {
    expect(needsLeft(card('th-a00001', { reply: 'The seeds are ordered.' }))).toBe(true);
    expect(needsLeft(card('th-a00002', {}, ['The seeds are ordered.']))).toBe(true);
    expect(needsLeft(card('th-a00003', { messages: [] }))).toBe(true);
    expect(needsLeft(card('th-a00004'))).toBe(false);
  });

  it('the refusal names the call to send and says why; it says nothing of a merge refused for another reason', () => {
    const from = card('th-a00001', { reply: 'The seeds are ordered.', state: 'answered' });
    const refusal = leftUnsaidRefusal(file(from, card('th-b00001')), 'th-a00001', 'th-b00001', NODE, {});
    expect(refusal?.message).toBe(leftOpenMissing(from, 'th-b00001').message);
    expect(refusal?.message).toContain('thread_update {"id":"th-a00001","merge_into":"th-b00001","left_open":"..."}');
    expect(refusal?.message).toContain('its title leaves his list');
    // The other card was closed: the merge itself says so, once.
    const closed = card('th-b00001', { closed: { at: AT, how: 'acked', by: NODE } as OrgThread['closed'] });
    expect(leftUnsaidRefusal(file(from, closed), 'th-a00001', 'th-b00001', NODE, {})).toBeNull();
  });
});

describe('where what is left is written on the kept card', () => {
  const from = { id: 'th-a00001', title: 'Order the seeds' };

  it('a card that works or was answered: news while the work goes on, what is left first, the old title last', () => {
    for (const state of ['working', 'answered'] as const) {
      const w = leftWrite(card('th-b00001', { state }), from, 'Which supplier is not decided.');
      expect(w?.patch).toEqual({ state: 'working', reply: 'Which supplier is not decided.\n\nFrom "Order the seeds" (th-a00001)' });
      expect(w?.said).toEqual([{ thread: 'th-b00001', kind: 'update', left: true }]);
    }
  });

  it('a card others have stays with them', () => {
    expect(leftWrite(card('th-b00001', { state: 'pending' }), from, 'A reply to the supplier is owed.')?.patch.state).toBe('pending');
  });

  it('a card that waits on his decision: its words stay on top, its state is not touched', () => {
    const w = leftWrite(card('th-b00001', { state: 'needs', ask: 'Which bed first?', reply: 'Start with the north bed.' }), from, 'Which supplier is not decided.');
    expect(w?.patch.state).toBeUndefined();
    expect(w?.said).toBeUndefined();
    expect(w?.patch.reply).toBe('Start with the north bed.\n\n**Also open here:** Which supplier is not decided.\n\nFrom "Order the seeds" (th-a00001)');
  });

  it('is filed under his message that came with the merge, not as the answer to another question on the card', () => {
    const t = card('th-b00001');
    const his = { ...t.messages[0]!, req: 4 };
    const came = { ...his, id: 'tm-a0000101', req: 7, mergedFrom: 'th-a00001' };
    expect(leftWrite({ ...t, messages: [came, his] } as OrgThread, from, 'Which supplier is not decided.')?.said).toEqual([{ thread: 'th-b00001', kind: 'update', left: true, reqs: [7] }]);
  });

  it('with no reply kept by itself, the results on the card stay under it, and one he has not read stays in his sight', () => {
    const t = card('th-b00001', { state: 'answered', reply: 'The beds are dug.\n\n**Earlier on this card:** The seeds came.', replyAt: '2026-12-01T11:00:00.000Z', replyBy: NODE } as Partial<OrgThread>);
    const w = leftWrite(t, from, 'Which supplier is not decided.', false);
    expect(w?.patch.reply).toMatch(/^Which supplier is not decided\./);
    expect(w?.patch.reply).toContain('The beds are dug.');
    expect(w?.note.text).toBe('The seeds came.');
    expect(w?.patch.state).toBe('answered');
    const needs = leftWrite({ ...t, state: 'needs', ask: 'Which bed?' }, from, 'Which supplier is not decided.', false);
    expect(needs?.note.text).toBe('The seeds came.');
  });

  it('"none" writes nothing; words that only start so are words', () => {
    for (const none of ['none', 'None.', ' "none" ']) { expect(nothingLeft(none)).toBe(true); expect(leftWrite(card('th-b00001'), from, none)).toBeNull(); }
    expect(nothingLeft('none of the beds is dug')).toBe(false);
    expect(nothingLeft('None. Context: Ana is still owed a reply.')).toBe(false);
    expect(leftSaid('...')).toBeUndefined();
    expect(leftSaid(' None ')).toBe('None');
  });
});
