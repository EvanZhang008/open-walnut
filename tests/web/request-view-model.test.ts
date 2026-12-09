/**
 * The new Threads screen's model (experiment threads_request_view,
 * web/src/components/org/request-view-model.ts): requests grouped by their one status under thread
 * headers, replies as named cards, holding words as no card, a correction folding the old answer,
 * unread cards left two hours folding into A(1,2,3), what one Acknowledge sends and reads, and the
 * readable version shown only for the words it was made from. Invented garden data.
 */
import { describe, expect, it } from 'vitest';
import { ackAllOf, ackPatchOf, ackSeenOf, COMPACT_AFTER_MS, entriesOf, groupCounts, readableOf, readByAck, requestCards, requestGroups } from '../../web/src/components/org/request-view-model';
import { wordsMark } from '../../src/core/org/thread-readable';
import type { OrgThread } from '../../web/src/api/org-threads';
import type { ThreadReply } from '../../src/core/org/thread-requests';

const NOW = Date.parse('2026-12-09T12:00:00Z');
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString();

function reply(name: string, minAgo: number, kind: ThreadReply['kind'], text: string, more: Partial<ThreadReply> = {}): ThreadReply {
  return { name, at: at(minAgo), filedAt: at(minAgo), kind, text, from: 'answer', ...more };
}

type Msg = OrgThread['messages'][number] & { req?: number; round?: string; replies?: ThreadReply[]; readable?: unknown };
function thread(id: string, msgs: Msg[], more: Partial<OrgThread> & { tno?: number } = {}): OrgThread {
  return { id, title: `Thread ${id}`, state: 'answered', messages: msgs, createdAt: at(600), updatedAt: at(1), ...more } as OrgThread;
}
const msg = (id: string, minAgo: number, text: string, more: Partial<Msg> = {}): Msg => ({ id, at: at(minAgo), text, via: 'chat', ...more });

describe('requests in their status groups', () => {
  it('draws each request in its own status group, under its thread, and says how many of the thread stand elsewhere', () => {
    const t = thread('th-roses', [
      msg('tm-1', 300, 'Which roses survive clay soil?', { req: 57, round: 'A', replies: [reply('A1', 200, 'update', 'Checked two nurseries.'), reply('A2', 100, 'answer', 'Morden Blush and Therese Bugnet.')] }),
      msg('tm-2', 50, 'How much compost for the whole bed?', { req: 58, round: 'B', replies: [reply('B1', 40, 'ask', 'Order 180 litres or 240?', { from: 'ask', options: ['180', '240'] })] }),
    ], { state: 'needs', tno: 12 });
    const g = requestGroups([t], NOW);
    expect(g.needs.map((x) => x.requests.map((e) => e.r.no))).toEqual([[58]]);
    expect(g.fyi.map((x) => x.requests.map((e) => e.r.no))).toEqual([[57]]);
    expect(g.fyi[0]!.elsewhere).toBe(1);
    expect(groupCounts(g)).toEqual({ needs: 1, fyi: 1, working: 0, done: 0 });
  });

  it('leaves out what is not the node\'s own live thread: a merged copy, a moved copy, a task\'s thread popped up here, one snoozed', () => {
    const base = [msg('tm-1', 30, 'Water the tulips?', { req: 1, round: 'A', replies: [] })];
    const g = requestGroups([
      thread('th-merged', base, { mergedInto: { id: 'th-x', title: 'x', at: at(1), by: 'node' } }),
      thread('th-moved', base, { movedTo: { task: 't', title: 't', at: at(1), by: 'node' } }),
      thread('th-popped', base, { owner: { task_id: 't', title: 't' } }),
      thread('th-snoozed', base, { snoozed: { until: at(-60), at: at(5), by: 'human' } }),
      thread('th-kept', base),
    ], NOW);
    expect(g.working.map((x) => x.t.id)).toEqual(['th-kept']);
  });

  it('keeps a request in the group the stay placed it in, whatever its status now', () => {
    const t = thread('th-basil', [msg('tm-1', 90, 'Plant the basil?', { req: 3, round: 'A', replies: [reply('A1', 80, 'answer', 'Planted.', { acted: { at: at(1), how: 'ack' } })] })]);
    const key = entriesOf(t)[0]!.key;
    expect(requestGroups([t], NOW).done).toHaveLength(1);
    expect(requestGroups([t], NOW, new Map([[key, 'fyi']])).fyi).toHaveLength(1);
  });
});

describe('the cards under a request', () => {
  const entry = (replies: ThreadReply[], status?: 'needs') => {
    const t = thread('th-a', [msg('tm-1', 300, 'Plan the herb bed', { req: 9, round: 'A', replies, answer: { text: replies.filter((r) => r.from === 'answer').at(-1)?.text ?? '', at: replies.filter((r) => r.from === 'answer').at(-1)?.at ?? at(1) } })], status ? { state: 'needs' } : {});
    return entriesOf(t)[0]!;
  };

  it('"OK, understood" makes no card: the request stays In progress with one quiet line', () => {
    const e = entry([reply('A1', 10, 'working', 'OK, on it.')]);
    expect(e.r.status).toBe('working');
    const c = requestCards(e.r, NOW);
    expect(c.cards).toEqual([]);
    expect(c.holding?.name).toBe('A1');
  });

  it('a corrected answer is the card, the old one folded under its Earlier', () => {
    const e = entry([reply('A1', 30, 'answer', 'Mint in the shade.'), reply('A2', 10, 'answer', 'Correction: mint in half sun.')]);
    const c = requestCards(e.r, NOW);
    expect(c.cards.map((x) => x.name)).toEqual(['A2']);
    const card = c.cards[0]!;
    expect(card.kind === 'reply' && card.earlier.map((r) => r.name)).toEqual(['A1']);
  });

  it('unread cards left two hours fold into one card A(1,2,3); younger ones stay apart; a decision never folds', () => {
    const old = [reply('A1', 200, 'update', 'Soil tested.'), reply('A2', 190, 'update', 'pH 7.4.'), reply('A3', 180, 'update', 'Six of eleven fail.')];
    const folded = requestCards(entry(old).r, NOW).cards;
    expect(folded.map((x) => x.name)).toEqual(['A(1,2,3)']);
    expect(folded[0]!.kind === 'compact' && folded[0]!.replies.map((r) => r.name)).toEqual(['A1', 'A2', 'A3']);
    expect(requestCards(entry(old).r, NOW - COMPACT_AFTER_MS).cards.map((x) => x.name)).toEqual(['A1', 'A2', 'A3']);
    const asks = requestCards(entry([...old, reply('A4', 170, 'ask', 'Which one?', { from: 'ask', options: ['x', 'y'] })], 'needs').r, NOW).cards;
    expect(asks.map((x) => `${x.kind}:${x.name}`)).toEqual(['compact:A(1,2,3)', 'decision:A4']);
  });

  it('a card he acted on in this stay stays drawn; read ones go to the folded list', () => {
    const e = entry([reply('A1', 30, 'update', 'Seeds ordered.', { acted: { at: at(1), how: 'ack' } }), reply('A2', 20, 'update', 'Trays ordered.', { acted: { at: at(1), how: 'ack' } })]);
    const c = requestCards(e.r, NOW, new Set(['A2']));
    expect(c.cards.map((x) => x.name)).toEqual(['A2']);
    expect(c.read.map((x) => x.name)).toEqual(['A1']);
  });
});

describe('what one Acknowledge sends and reads', () => {
  it('names the answer slot that holds the card\'s words; reads that card and the unread ones before it', () => {
    const replies = [reply('A1', 30, 'update', 'Fence half done.', { from: 'summary' }), reply('A2', 10, 'answer', 'Fence done.')];
    const t = thread('th-fence', [msg('tm-9', 60, 'Is the fence done?', { req: 4, round: 'A', replies, answer: { text: 'Fence done.', at: at(10) } })], { replyAt: at(30) });
    const e = entriesOf(t)[0]!;
    const cards = requestCards(e.r, NOW).cards;
    expect(ackSeenOf(e, cards[1]!)).toEqual({ id: 'tm-9', at: at(10) });
    expect(ackSeenOf(e, cards[0]!)).toEqual({ id: 'description', at: at(30) });
    expect(readByAck(e.r, cards[1]!)).toEqual(['A1', 'A2']);
    // A numbered request names its replies: exactly those are read on the server.
    expect(ackPatchOf(e, ['A1'], null)).toEqual({ ack_replies: [{ req: 4, name: 'A1' }] });
    expect(ackAllOf(e, cards)).toEqual({ n: 2, names: ['A1', 'A2'], patch: { ack_replies: [{ req: 4, name: 'A1' }, { req: 4, name: 'A2' }] } });
  });

  it('sends nothing for a card whose slot a newer turn wrote over: a later card reads it', () => {
    const replies = [reply('A1', 30, 'update', 'Half the hedge trimmed.'), reply('A2', 10, 'update', 'Hedge trimmed.')];
    const t = thread('th-hedge', [msg('tm-8', 60, 'Trim the hedge', { req: 5, round: 'A', replies, answer: { text: 'Hedge trimmed.', at: at(10) } })]);
    const e = entriesOf(t)[0]!;
    const cards = requestCards(e.r, NOW).cards;
    expect(ackSeenOf(e, cards[0]!)).toBeNull();
    expect(ackSeenOf(e, cards[1]!)).toEqual({ id: 'tm-8', at: at(10) });
  });
});

describe('a request written before numbers', () => {
  it('names the entry the server\'s card holds for it, or sends nothing when that card holds none', () => {
    const t = thread('th-old', [msg('tm-6', 60, 'Mulch the beds?', { readsNothing: true, answer: { text: 'Mulched.', at: at(30) } })]);
    const e = entriesOf(t)[0]!;
    expect(e.r.no).toBeUndefined();
    const card = requestCards(e.r, NOW).cards[0]!;
    expect(ackPatchOf(e, [card.name], ackSeenOf(e, card, [{ kind: 'exchange', at: at(30), ackId: 'tm-6', exchange: { messages: [{ id: 'tm-6' }] } }]))).toEqual({ ack_answers: [{ id: 'tm-6', at: at(30) }], ack_skip_stale: true });
    expect(ackPatchOf(e, [card.name], ackSeenOf(e, card, []))).toBeNull();
  });
});

describe('the readable version of his words', () => {
  it('shows only while it was made from his words as they are', () => {
    const words = 'the shed door sticks and the roof leaks a bit, which first and what to buy, under 200';
    const readable = { title: 'Shed door and roof: which first', summary: 'Fix the door or the roof first; budget under 200.', lang: 'English', at: at(5), of: wordsMark(words) };
    const t = thread('th-shed', [msg('tm-7', 10, words, { req: 53, round: 'A', replies: [], readable })]);
    expect(readableOf(entriesOf(t)[0]!)?.title).toBe(readable.title);
    const stale = thread('th-shed', [msg('tm-7', 10, `${words} and the gutter`, { req: 53, round: 'A', replies: [], readable })]);
    expect(readableOf(entriesOf(stale)[0]!)).toBeNull();
  });
});
