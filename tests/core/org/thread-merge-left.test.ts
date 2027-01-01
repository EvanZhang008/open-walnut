/**
 * What a merge leaves open stays in the user's sight (src/core/org/thread-merge-left.ts): when an
 * unfinished thread is merged, its open matter must still be tracked.
 * Pure: the model, no store. The route and the op: tests/e2e/thread-merge-left.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { leftOpenMissing, leftSaid, leftUnsaidRefusal, leftWrite, needsLeft, nothingLeft } from '../../../src/core/org/thread-merge-left.js';
import { setStatusReads } from '../../../src/core/org/reads-nothing.js';
import { asStored } from '../../../src/core/org/thread-merge-keeps.js';
import { mergeStored, messagesOn, numbered } from '../../helpers/numbered-threads.js';
import type { ThreadReply } from '../../../src/core/org/thread-requests.js';
import { hasWords, waitsOnNode } from '../../../src/core/org/thread-reminded.js';
import { owedQuestions } from '../../../src/core/org/thread-owed.js';
import { unmergeThread } from '../../../src/core/org/thread-unmerge.js';
import { mergeThreads } from '../../../src/core/org/threads-model.js';
import { plainLine, summaryUnread } from '../../../src/core/org/thread-view.js';
import { mergedFromLine, withoutMergeSaid } from '../../../src/core/org/merge-message.js';
import { FIRST_MARKS, withRequests } from '../../../src/core/org/thread-requests-write.js';
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js';
import { named } from '../../../src/core/org/which-message-name.js';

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
      expect(w?.said).toEqual([{ thread: 'th-b00001', kind: 'update', left: true, owed: true }]);
    }
  });

  it('a card others have stays with them', () => {
    expect(leftWrite(card('th-b00001', { state: 'pending' }), from, 'A reply to the supplier is owed.')?.patch.state).toBe('pending');
  });

  it('a card that waits on his decision: one more message, its own words not written again and its state not touched', () => {
    const w = leftWrite(card('th-b00001', { state: 'needs', ask: 'Which bed first?', reply: 'Start with the north bed.' }), from, 'Which supplier is not decided.');
    expect(w?.patch.state).toBeUndefined();
    expect(w?.said).toEqual([{ thread: 'th-b00001', kind: 'update', left: true, owed: true }]);
    expect(w?.patch.reply).toBe('Which supplier is not decided.\n\nMerged in: [Order the seeds](thread:th-a00001)');
  });

  it('is filed under his message that came with the merge, not as the answer to another question on the card', () => {
    const t = card('th-b00001');
    const his = { ...t.messages[0]!, req: 4 };
    const came = { ...his, id: 'tm-a0000101', req: 7, mergedFrom: 'th-a00001' };
    expect(leftWrite({ ...t, messages: [came, his] } as OrgThread, from, 'Which supplier is not decided.')?.said).toEqual([{ thread: 'th-b00001', kind: 'update', left: true, owed: true, reqs: [7] }]);
  });

  it('copies no result of the card under it: each is a message of its own there; one he has not read keeps the card in his sight', () => {
    const t = card('th-b00001', { state: 'answered', opener: { text: 'The beds.', at: AT, from: 'node' }, messages: [], reply: 'The beds are dug.', replyAt: '2026-12-01T11:00:00.000Z' } as Partial<OrgThread>);
    const w = leftWrite(t, from, 'Which supplier is not decided.');
    expect(w?.patch.reply).toBe('Which supplier is not decided.\n\nMerged in: [Order the seeds](thread:th-a00001)');
    expect(w?.patch.state).toBe('answered');
  });

  it('"none" writes nothing; words that only start so are words', () => {
    for (const none of ['none', 'None.', ' "none" ']) { expect(nothingLeft(none)).toBe(true); expect(leftWrite(card('th-b00001'), from, none)).toBeNull(); }
    expect(nothingLeft('none of the beds is dug')).toBe(false);
    expect(nothingLeft('None. Context: Alice is still owed a seed list.')).toBe(false);
    expect(leftSaid('...')).toBeUndefined();
    expect(leftSaid(' None ')).toBe('None');
  });
});

describe('what a merge left open, when the kept card is part of another merge', () => {
  // It stands on a card at work, whose words are else progress, so the next merge's answer must not put it
  // under itself as words already read.
  // Each reply is kept by itself and read by the user's acts.
  const inForce = (on: boolean) => { setStatusReads(() => on); };
  beforeAll(() => inForce(true));
  afterAll(() => inForce(false));
  const LATER = '2026-12-01T12:00:00.000Z', NOW = '2026-12-01T13:00:00.000Z';
  const words = `The hinge is not picked.\n\n${mergedFromLine({ id: 'th-c00001', title: 'Gate hinge' })}`;
  /** `t` as the store keeps it: its message (or first post) numbered, `text` its reply, unread. */
  const filed = (t: OrgThread, text: string, at: string): OrgThread => {
    const no = t.id.startsWith('th-b') ? 1 : t.id.startsWith('th-a') ? 2 : 3;
    const head = { req: no, round: 'A', n: 1, replies: [{ name: 'A1', id: `rp-${t.id.slice(3)}`, n: 2, text, at, filedAt: at, kind: 'update', from: 'summary', said: true, ...(text === words ? { mergeOf: 'th-c00001' } : {}) }] };
    return { ...t, tno: no, nextN: 3, ...(t.messages.length ? { messages: [{ ...t.messages[0]!, ...head }] } : { opener: { ...t.opener!, ...head } }) } as unknown as OrgThread;
  };
  const open = (id: string, over: Partial<OrgThread> = {}) => filed(card(id, { reply: words, replyAt: LATER, was: ['th-c00001'], wasBy: { 'th-c00001': { by: NODE, at: LATER, title: 'Gate hinge' } }, ...over }), words, LATER);
  const answer = (id: string, replyAt: string, over: Partial<OrgThread> = {}) => filed(card(id, { state: 'answered', reply: 'The seeds came.', replyAt, ...over }), 'The seeds came.', replyAt);
  const merged = (from: OrgThread, into: OrgThread) => {
    const before = file(named(from), named(into));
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

describe('a merge is one message on the kept card', () => {
  beforeAll(() => { setStatusReads(() => true); });
  afterAll(() => { setStatusReads(() => false); });
  const NOW = '2026-12-01T13:00:00.000Z';
  const seeds = () => card('th-a00001', { title: 'Order the seeds', state: 'answered', reply: 'They are ordered.', replyAt: '2026-12-01T11:00:00.000Z' });
  const LINE = 'Merged in: [Order the seeds](thread:th-a00001)';
  /** The messages a merge wrote on `t`: words, thread that came in, how it was read. */
  const said = (t: OrgThread) => t.messages.flatMap((m) => (m as { replies?: ThreadReply[] }).replies ?? []).filter((r) => r.mergeOf).map((r) => [r.text, r.mergeOf, r.acted?.how, r.at]);
  const without = (l: Array<[string, string]>) => l.filter(([text]) => text !== LINE);

  for (const by of [NODE, 'human', 'agent'] as const) {
    it(`by ${by}: the old title, handled from the merge's own time, and nothing else on the card is changed by it`, () => {
      const file0 = numbered(file(by === 'human' ? seeds() : { ...seeds(), messages: [], opener: { text: 'The seeds.', at: AT, from: 'node' } } as OrgThread, card('th-b00001', { state: 'needs', ask: 'Which bed first?', needsAt: AT, reply: 'Start with the north bed.', replyAt: AT, options: [{ id: 'o1', label: 'North' }, { id: 'o2', label: 'South' }] as never })), NOW);
      const kept = mergeStored(file0, 'th-a00001', 'th-b00001', by, NOW).thread, told = mergeStored(file0, 'th-a00001', 'th-b00001', by, NOW, { trial: true }).thread;
      expect(said(kept)).toEqual([[LINE, 'th-a00001', 'done', NOW]]);
      // The same merge that writes none: the card is the same but for that message.
      expect(said(told)).toEqual([]);
      const rest = ({ messages: _m, nextN: _n, ...t }: OrgThread) => t;
      expect(rest(kept)).toEqual(rest(told));
      expect(without(messagesOn(kept, NOW))).toEqual(messagesOn(told, NOW));
      expect(messagesOn(kept, NOW).find(([text]) => text === LINE)?.[1]).toBe('acknowledged');
      expect(kept.state).toBe('needs');
    });
  }

  it('stands under words he was told already, never under a question nobody answered nor one that came with the merge', () => {
    const answered = { id: 'tm-b0000101', at: AT, text: 'Is the bed dug?', via: 'chat', answer: { text: 'It is.', at: '2026-12-01T10:05:00.000Z' } };
    const waits = { id: 'tm-b0000102', at: '2026-12-01T10:10:00.000Z', text: 'And watered?', via: 'chat' };
    const under = (t: OrgThread) => t.messages.filter((m) => (m as { replies?: ThreadReply[] }).replies?.some((r) => r.mergeOf)).map((m) => m.id);
    const into = card('th-b00001', { messages: [answered, waits] as never });
    const kept = mergeStored(file(seeds(), into), 'th-a00001', 'th-b00001', NODE, NOW).thread;
    expect(under(kept)).toEqual(['tm-b0000101']);
    // Nothing was ever said there: under his own, and it is still a question with no word of the node.
    const bare = mergeStored(file(card('th-a00001', { title: 'Order the seeds', state: 'new' }), card('th-b00001', { state: 'new' })), 'th-a00001', 'th-b00001', NODE, NOW).thread;
    expect(under(bare)).toEqual(['tm-b0000101']);
    expect(waitsOnNode(bare).map((m) => [m.id, hasWords(bare, m)])).toEqual([['tm-b0000101', false], ['tm-a0000101', false]]);
    expect(owedQuestions(bare).map((q) => q.why)).toEqual(['none', 'none']);
    // And the thread is still one of words nobody answered, for the next merge.
    expect(needsLeft(bare)).toBe(false);
  });

  /** `t` as it is stored after his next words on it, a minute after the merge. */
  const says = (t: OrgThread, words: string, over: object = {}): OrgThread => {
    const at = '2026-12-01T13:01:00.000Z', cur = file(t);
    return withRequests(cur, file({ ...t, messages: [...t.messages, { id: 'tm-c0000101', at, text: words, via: 'chat', ...over }] as never }), { node: 'garden', marks: FIRST_MARKS, at }).file.threads[0]!;
  };

  for (const words of ['and the paths too', 'ok, thanks']) {
    it(`under his question nobody answered it answers nothing: his next words ("${words}") are taken as with no merge message there`, () => {
      const last = { id: 'tm-b0000101', at: '2026-12-01T12:59:00.000Z', text: 'Rake the beds', via: 'chat' };
      const kept = mergeStored(file(card('th-a00001', { title: 'Order the seeds', state: 'new' }), card('th-b00001', { state: 'new', messages: [last] as never })), 'th-a00001', 'th-b00001', NODE, NOW).thread;
      expect(said(kept)).toHaveLength(1);
      const placed = (t: OrgThread) => { const m = says(t, words).messages.at(-1) as { req?: number; reactsTo?: unknown }; return [m.req, m.reactsTo]; };
      expect(placed(kept)).toEqual(placed(withoutMergeSaid(kept, 'th-a00001')));
    });
  }

  it('his reply in its box leaves it handled as the merge stored it, so the next merge asks for no left_open', () => {
    const kept = mergeStored(file(card('th-a00001', { title: 'Order the seeds', state: 'new' }), card('th-b00001', { state: 'new' })), 'th-a00001', 'th-b00001', NODE, NOW).thread;
    const on = kept.messages.find((m) => (m as { replies?: ThreadReply[] }).replies?.some((r) => r.mergeOf))!, name = (on as { replies?: ThreadReply[] }).replies!.find((r) => r.mergeOf)!.name;
    const after = says(kept, 'Leave the paths as they are.', { via: 'follow-up', re: on.id, reReplies: [name] });
    expect(said(after)).toEqual(said(kept));
    expect(needsLeft(after)).toBe(false);
  });

  it('an answer that says it answers nothing of his is still words he was told', () => {
    const told = (over: object) => ({ id: 'tm-b0000101', at: AT, text: 'Is the hedge cut?', via: 'chat', replies: [{ id: 'rp-1', name: 'a1', at: AT, filedAt: AT, kind: 'update', from: 'summary', noAnswer: true, text: 'The hedge is cut.', ...over }] });
    const why = (over: object) => hasWords(card('th-b00001', { messages: [told(over)] as never }), told(over) as never);
    expect(why({})).toBe(true);
    expect(why({ mergeOf: 'th-a00001', acted: { at: AT, how: 'done' } })).toBe(false);
  });

  it('his words that move whole wait for their answer as before', () => {
    const kept = mergeStored(file(card('th-a00001', { title: 'Order the seeds', state: 'new' }), card('th-b00001')), 'th-a00001', 'th-b00001', NODE, NOW).thread;
    expect(said(kept)).toHaveLength(1);
    expect(kept.messages.find((m) => m.mergedFrom === 'th-a00001')?.answer).toBeUndefined();
    expect(kept.state).toBe('working');
  });

  it('a chat message Walnut files onto the card is no merge of two cards: no message', () => {
    for (const mark of [{ forNow: AT }, { chatOnly: true }]) {
      const kept = mergeStored(file(card('th-a00001', { titled: undefined, ...mark } as Partial<OrgThread>), card('th-b00001')), 'th-a00001', 'th-b00001', NODE, NOW).thread;
      expect(said(kept)).toEqual([]);
    }
  });

  it('its one line on a folded card is the title in plain words, brackets of the title too', () => {
    expect(plainLine(mergedFromLine({ id: 'th-a00001', title: 'Seeds [old] and tins' }))).toBe('Merged in: Seeds [old] and tins');
  });

  it('its Undo takes the message off, and another merge\'s stays', () => {
    const one = mergeStored(file(seeds(), card('th-c00001', { title: 'Gate hinge' }), card('th-b00001')), 'th-a00001', 'th-b00001', NODE, NOW).file;
    const two = mergeStored(one, 'th-c00001', 'th-b00001', NODE, '2026-12-01T14:00:00.000Z');
    expect(said(two.thread).map((x) => x[1]).sort()).toEqual(['th-a00001', 'th-c00001']);
    const back = unmergeThread(two.file, 'th-b00001', 'th-a00001', 'human', '2026-12-01T15:00:00.000Z')!;
    expect(back.file.threads.flatMap(said).map((x) => x[1])).toEqual(['th-c00001']);
  });
});
