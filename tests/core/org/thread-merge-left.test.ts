/**
 * What a merge leaves open stays in his sight (src/core/org/thread-merge-left.ts; 2026-12-24, the
 * user: a thread that was not finished was merged, and nothing tracked its matter any more).
 * Pure: the model, no store. The route and the op: tests/e2e/thread-merge-left.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { leftOpenMissing, leftSaid, leftUnsaidRefusal, leftWrite, needsLeft, nothingLeft } from '../../../src/core/org/thread-merge-left.js';
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js';
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js';
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js';
import { setStatusReads } from '../../../src/core/org/reads-nothing.js';
import { asStored } from '../../../src/core/org/thread-merge-keeps.js';
import { messagesOn } from '../../helpers/numbered-threads.js';
import { mergeThreads } from '../../../src/core/org/threads-model.js';
import { summaryUnread } from '../../../src/core/org/thread-view.js';
import { mergedFromLine } from '../../../src/core/org/merged-from-line.js';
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
      expect(w?.patch).toEqual({ state: 'working', reply: 'Which supplier is not decided.\n\nMerged in: [Order the seeds](thread:th-a00001)' });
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
    expect(w?.patch.reply).toBe('Start with the north bed.\n\n**Also open here:** Which supplier is not decided.\n\nMerged in: [Order the seeds](thread:th-a00001)');
  });

  it('is filed under his message that came with the merge, not as the answer to another question on the card', () => {
    const t = card('th-b00001');
    const his = { ...t.messages[0]!, req: 4 };
    const came = { ...his, id: 'tm-a0000101', req: 7, mergedFrom: 'th-a00001' };
    expect(leftWrite({ ...t, messages: [came, his] } as OrgThread, from, 'Which supplier is not decided.')?.said).toEqual([{ thread: 'th-b00001', kind: 'update', left: true, reqs: [7] }]);
  });

  it('copies no result of the card under it: each is a message of its own there; one he has not read keeps the card in his sight', () => {
    const t = card('th-b00001', { state: 'answered', opener: { text: 'The beds.', at: AT, from: 'node' }, messages: [], reply: 'The beds are dug.', replyAt: '2026-12-01T11:00:00.000Z' } as Partial<OrgThread>);
    const w = leftWrite(t, from, 'Which supplier is not decided.');
    expect(w?.patch.reply).toBe('Which supplier is not decided.\n\nMerged in: [Order the seeds](thread:th-a00001)');
    expect(w?.note).toBeUndefined();
    expect(w?.patch.state).toBe('answered');
  });

  it('"none" writes nothing; words that only start so are words', () => {
    for (const none of ['none', 'None.', ' "none" ']) { expect(nothingLeft(none)).toBe(true); expect(leftWrite(card('th-b00001'), from, none)).toBeNull(); }
    expect(nothingLeft('none of the beds is dug')).toBe(false);
    expect(nothingLeft('None. Context: Ana is still owed a reply.')).toBe(false);
    expect(leftSaid('...')).toBeUndefined();
    expect(leftSaid(' None ')).toBe('None');
  });
});

describe('what a merge left open, when the kept card is part of another merge', () => {
  // 2026-12-25: it stands on a card at work, whose words are else progress, so the next merge's answer put it
  // under itself as words he had read.
  // Each reply kept by itself and read by his acts, as he runs it.
  const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on); setStatusReads(() => on); };
  beforeAll(() => inForce(true));
  afterAll(() => inForce(false));
  const LATER = '2026-12-01T12:00:00.000Z', NOW = '2026-12-01T13:00:00.000Z';
  const words = `The hinge is not picked.\n\n${mergedFromLine({ id: 'th-c00001', title: 'Gate hinge' })}`;
  /** `t` as the store keeps it: its message (or first post) numbered, `text` its reply, unread. */
  const filed = (t: OrgThread, text: string, at: string): OrgThread => {
    const no = t.id.startsWith('th-b') ? 1 : t.id.startsWith('th-a') ? 2 : 3;
    const head = { req: no, round: 'A', n: 1, replies: [{ name: 'A1', id: `rp-${t.id.slice(3)}`, n: 2, text, at, filedAt: at, kind: 'update', from: 'summary', said: true }] };
    return { ...t, tno: no, nextN: 3, ...(t.messages.length ? { messages: [{ ...t.messages[0]!, ...head }] } : { opener: { ...t.opener!, ...head } }) } as unknown as OrgThread;
  };
  const open = (id: string, over: Partial<OrgThread> = {}) => filed(card(id, { reply: words, replyAt: LATER, was: ['th-c00001'], wasBy: { 'th-c00001': { by: NODE, at: LATER, title: 'Gate hinge' } }, ...over }), words, LATER);
  const answer = (id: string, replyAt: string, over: Partial<OrgThread> = {}) => filed(card(id, { state: 'answered', reply: 'The seeds came.', replyAt, ...over }), 'The seeds came.', replyAt);
  const merged = (from: OrgThread, into: OrgThread) => {
    const before = file(from, into);
    return asStored(before, mergeThreads(before, from.id, into.id, NODE, NOW, {}).file, Date.parse(NOW)).threads.find((t) => t.id === into.id)!;
  };

  for (const [age, at] of [['an older', AT], ['a newer', '2026-12-01T12:30:00.000Z']] as const) {
    it(`${age} answer that joins it stands beside it: it keeps its place, unread, on a card still at work`, () => {
      const kept = merged(answer('th-a00001', at), open('th-b00001'));
      expect(kept.reply?.startsWith('The hinge is not picked.')).toBe(true);
      expect(messagesOn(kept, NOW)).toEqual(expect.arrayContaining([['The seeds came.', 'read'], [words, 'read']]));
      expect(kept.state).toBe('working');
    });
  }

  it('its card joins one with an answer: it is on that card, not as words he has read', () => {
    const kept = merged(open('th-b00001'), answer('th-a00001', AT));
    expect(messagesOn(kept, NOW)).toContainEqual([words, 'read']);
  });

  for (const state of ['pending', 'working', 'new', 'answered'] as const) {
    it(`into a card in ${state} that has nothing unread: never answered for it, or it would close once he read it`, () => {
      const at = { state, ...(state === 'answered' ? { reply: 'Old news.', replyAt: AT, entriesRead: { description: AT } } : {}) } as Partial<OrgThread>;
      const from = open('th-b00001');
      const kept = merged(from, card('th-a00001', at));
      expect(kept.reply?.startsWith('The hinge is not picked.')).toBe(true);
      expect(kept.state).not.toBe('answered');
      expect(summaryUnread(kept)).toBe(true);
    });
  }

  it('of a card with no message of his: beside another unread reply the card stays one that shows it, and the next merge does not read it', () => {
    const a = open('th-a00001', { messages: [], opener: { text: 'The gate.', at: AT, from: 'node' } } as Partial<OrgThread>);
    const opener = { text: 'The shed.', at: AT, from: 'node' } as OrgThread['opener'];
    const other = { opener, messages: [{ ...card('th-b00001').messages[0]!, via: 'follow-up', answer: { text: 'Yes.', at: LATER }, replies: [{ name: 'A1', text: 'Yes.', at: LATER, filedAt: LATER, kind: 'answer', from: 'summary', said: true }] }] };
    const read = merged(a, card('th-b00001', { state: 'answered', reply: 'Old news.', replyAt: AT, entriesRead: { description: AT }, ...other } as Partial<OrgThread>));
    expect(read.reply?.startsWith('The hinge is not picked.')).toBe(true);
    expect(read.state).toBe('answered');
    const unread = merged(a, card('th-b00001', { state: 'answered', reply: 'Fresh news.', replyAt: LATER, opener, messages: [] } as Partial<OrgThread>));
    const next = merged(answer('th-c00009', '2026-12-01T12:40:00.000Z', { opener, messages: [] }), unread);
    expect(messagesOn(next, NOW)).toContainEqual([words, 'read']);
  });

  it('his chat message filed onto a card is no merge of two cards: no title of it is kept', () => {
    const into = card('th-b00001');
    expect(merged(card('th-a00001', { titled: false, forNow: AT, chatOnly: true } as Partial<OrgThread>), into).wasBy?.['th-a00001']).toMatchObject({ by: NODE });
    expect(merged(card('th-a00001', { titled: false, forNow: AT, chatOnly: true } as Partial<OrgThread>), into).wasBy?.['th-a00001']?.title).toBeUndefined();
    expect(merged(card('th-a00001', { titled: false }), into).wasBy?.['th-a00001']?.title).toBe('Matter th-a00001');
  });

  it('once he has read it, it makes room as any words do', () => {
    const kept = merged(answer('th-a00001', '2026-12-01T12:30:00.000Z'), open('th-b00001', { entriesRead: { description: LATER } } as Partial<OrgThread>));
    expect(kept.reply?.startsWith('The seeds came.')).toBe(true);
  });
});
