/**
 * The new Threads screen's model (experiment threads_request_view,
 * web/src/components/org/request-view-model.ts): requests grouped by their one status under thread
 * headers, replies as named cards, holding words as no card, a correction folding the old answer,
 * unread cards left two hours folding into A(1,2,3), what one Acknowledge sends and reads, and the
 * readable version shown only for the words it was made from. Invented garden data.
 */
import { describe, expect, it } from 'vitest';
import { ackAllOf, ackPatchOf, ackSeenOf, cardKey, choiceOf, COMPACT_AFTER_MS, earlierChoicesOf, entriesOf, pagePressOf, patchBoxes, followUpOf, followUpsOf, groupCounts, pageThread, pressBoxes, readableOf, readByAck, requestCards, requestGroups, requestHeadCounts, rowOrder, snoozedThreads } from '../../web/src/components/org/request-view-model';
import { oldCardsAfter, oldCardThreads } from '../../web/src/components/org/request-view-old-model';
import { wordsMark } from '../../src/core/org/thread-readable';
import { heardOn } from '../../web/src/components/org/thread-drawn-now';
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

  it('while the stay holds, a request filed since (his Reply\'s next round) never grows the header line above the card he pressed', () => {
    const first = [msg('tm-1', 300, 'Check every valve', { req: 59, round: 'A', replies: [reply('A1', 200, 'update', 'Valves fine.')] })]
    const drawn = thread('th-water', first, { tno: 13 })
    const placed = new Map(entriesOf(drawn).map((e) => [e.key, e.r.status] as const))
    const now = thread('th-water', [...first, msg('tm-2', 1, 'Should valve 3 get a filter?', { req: 62, round: 'B', replies: [] })], { tno: 13 })
    expect(requestGroups([now], NOW).fyi[0]!.elsewhere, 'drawn as the server has it: one more request').toBe(1)
    expect(requestGroups([now], NOW, placed).fyi[0]!.elsewhere, 'held: as drawn at his press').toBe(0)
  });

  it('his words drawn before the server files them (heardOn) make no request on a numbered thread, so nothing appears and leaves again', () => {
    const t = thread('th-roses', [
      msg('tm-1', 300, 'Which roses survive clay soil?', { req: 57, round: 'A', replies: [reply('A1', 200, 'answer', 'Morden Blush.')] }),
      msg('tm-2', 50, 'How much compost for the whole bed?', { req: 58, round: 'B', replies: [reply('B1', 40, 'ask', 'Order 180 litres or 240?', { from: 'ask', options: ['180 litres', '240 litres'] })] }),
    ], { state: 'needs', tno: 12 });
    const before = entriesOf(t).map((e) => e.key);
    for (const words of ['180 litres', 'Do the climbers need the same compost?']) {
      const drawn = heardOn(t, undefined, words, at(0));
      expect(drawn.messages.length, 'heardOn draws his words on the thread').toBe(3);
      expect(entriesOf(drawn).map((e) => e.key), `"${words}" before the server answers`).toEqual(before);
    }
    // A thread written before numbers keeps the old reading: his words are their own exchange at once.
    const old = thread('th-old', [msg('tm-1', 300, 'Water the tulips?', { answer: { text: 'Done.', at: at(200) } } as Partial<Msg>)]);
    expect(entriesOf(heardOn(old, undefined, 'And the lilies?', at(0))).length).toBe(entriesOf(old).length + 1);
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

  it('a correction (its `replaces` names the answer it corrects) is the card, the old one folded under its Earlier', () => {
    const e = entry([reply('A1', 30, 'answer', 'Mint in the shade.'), reply('A2', 10, 'answer', 'Correction: mint in half sun.', { replaces: 'A1' })]);
    const c = requestCards(e.r, NOW);
    expect(c.cards.map((x) => x.name)).toEqual(['A2']);
    const card = c.cards[0]!;
    expect(card.kind === 'reply' && card.earlier.map((r) => r.name)).toEqual(['A1']);
  });

  it('two answers that both stand are two cards: a newer answer alone never folds an older one', () => {
    const e = entry([reply('A1', 30, 'answer', 'Mint goes in the shade bed.'), reply('A2', 10, 'answer', 'Basil goes in the sunny bed.')]);
    const c = requestCards(e.r, NOW);
    expect(c.cards.map((x) => x.name)).toEqual(['A1', 'A2']);
    expect(c.cards.every((x) => x.kind === 'reply' && !x.earlier.length)).toBe(true);
  });

  it('a correction of a correction folds the whole chain under the newest, oldest first; another answer beside it stays its own card', () => {
    const e = entry([
      reply('A1', 40, 'answer', 'Sow the beans in May.'),
      reply('A2', 30, 'answer', 'The peas go in March.'),
      reply('A3', 20, 'answer', 'Sow the beans in late April.', { replaces: 'A1' }),
      reply('A4', 10, 'answer', 'Sow the beans after the last frost.', { replaces: 'A3' }),
    ]);
    const c = requestCards(e.r, NOW);
    expect(c.cards.map((x) => x.name)).toEqual(['A2', 'A4']);
    const last = c.cards[1]!;
    expect(last.kind === 'reply' && last.earlier.map((r) => r.name)).toEqual(['A1', 'A3']);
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

  it('the fold he pressed stays that one fold, greyed in place, after the server read its replies; a new reply is one more card beside it', () => {
    const acted = { acted: { at: at(1), how: 'reply' } }
    const read = [reply('A1', 200, 'update', 'Valves 1 and 2 are fine.', acted), reply('A2', 190, 'update', 'Valve 3 flows 40% below.', acted), reply('A3', 180, 'update', 'Valve 3 cleaned.', acted)]
    const kept = new Set(['A1', 'A2', 'A3'])
    expect(requestCards(entry(read).r, NOW, kept).cards.map((x) => `${x.kind}:${x.name}`)).toEqual(['compact:A(1,2,3)'])
    const more = requestCards(entry([...read, reply('A4', 1, 'update', 'Filter fitted.')]).r, NOW, kept).cards
    expect(more.map((x) => `${x.kind}:${x.name}`)).toEqual(['compact:A(1,2,3)', 'reply:A4'])
  });

  it('a card he acted on in this stay stays drawn; read ones go to the folded list', () => {
    const e = entry([reply('A1', 30, 'update', 'Seeds ordered.', { acted: { at: at(1), how: 'ack' } }), reply('A2', 20, 'update', 'Trays ordered.', { acted: { at: at(1), how: 'ack' } })]);
    const c = requestCards(e.r, NOW, new Set(['A2']));
    expect(c.cards.map((x) => x.name)).toEqual(['A2']);
    expect(c.read.map((x) => x.name)).toEqual(['A1']);
  });

  it('a card he is busy on stays in the list it was drawn in: in sight after its stay, in the read fold when his press keeps it', () => {
    const acked = { acted: { at: at(1), how: 'ack' } };
    const e = entry([reply('A1', 30, 'update', 'Seeds ordered.', acked), reply('A2', 20, 'update', 'Trays ordered.', acked), reply('A3', 10, 'update', 'Labels ordered.')]);
    // His Reply box open on A2 after the stay that kept it ended: A2 stays in sight.
    const sight = requestCards(e.r, NOW, new Set(), new Map([['A2', 'sight']]));
    expect(sight.cards.map((x) => x.name)).toEqual(['A2', 'A3']);
    expect(sight.read.map((x) => x.name)).toEqual(['A1']);
    // His Branch out from A1 in the read fold: its press keeps A1, the pin keeps it in the fold.
    const read = requestCards(e.r, NOW, new Set(['A1']), new Map([['A1', 'read']]));
    expect(read.cards.map((x) => x.name)).toEqual(['A3']);
    expect(read.read.map((x) => x.name)).toEqual(['A1', 'A2']);
    // Pinned in the fold, an unread card stays there too; no pin, the reads decide as before.
    expect(requestCards(e.r, NOW, new Set(), new Map([['A3', 'read']])).read.map((x) => x.name)).toEqual(['A1', 'A2', 'A3']);
    expect(requestCards(e.r, NOW, new Set(['A1'])).cards.map((x) => x.name)).toEqual(['A1', 'A3']);
  });

  it('a read fold A(1,2,3) he is busy on in sight stays that one fold, by any of its names', () => {
    const acted = { acted: { at: at(1), how: 'ack' } };
    const old = [reply('A1', 200, 'update', 'Soil tested.', acted), reply('A2', 190, 'update', 'pH 7.4.', acted), reply('A3', 180, 'update', 'Six of eleven fail.', acted)];
    const pin = new Map(['A1', 'A2', 'A3'].map((n) => [n, 'sight'] as const));
    expect(requestCards(entry(old).r, NOW, new Set(), pin).cards.map((x) => `${x.kind}:${x.name}`)).toEqual(['compact:A(1,2,3)']);
    // A correction filed since names its chain anew: a pin on an earlier name holds it.
    const fixed = entry([reply('A1', 30, 'answer', 'Mint in the shade.', acted), reply('A2', 10, 'answer', 'Mint in half sun.', { ...acted, replaces: 'A1' })]);
    expect(requestCards(fixed.r, NOW, new Set(), new Map([['A1', 'sight']])).cards.map((x) => x.name)).toEqual(['A2']);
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

describe('review round 1 of slice A: what stays put and what one rule counts', () => {
  const herbs = (replies: ThreadReply[], more: Partial<OrgThread> = {}) => entriesOf(thread('th-h', [msg('tm-1', 300, 'Plan the herb bed', { req: 9, round: 'A', replies })], more))[0]!;

  it('a decision that no longer waits on him is read: nothing on it to press, so it never stays in sight', () => {
    const e = herbs([reply('A1', 30, 'ask', 'Sage or thyme?', { from: 'ask', options: ['Sage', 'Thyme'] }), reply('A2', 10, 'answer', 'Went with thyme.', { acted: { at: at(1), how: 'ack' } })]);
    const c = requestCards(e.r, NOW);
    expect(c.cards).toEqual([]);
    expect(c.read.map((x) => x.name)).toEqual(['A1', 'A2']);
  });

  it('a card he greyed in this stay never folds with a new one: the new reply is one more card', () => {
    const e = herbs([reply('A1', 200, 'update', 'Beds dug.', { acted: { at: at(1), how: 'ack' } }), reply('A2', 2, 'update', 'Compost in.')]);
    const cards = requestCards(e.r, NOW, new Set(['A1'])).cards;
    expect(cards.map((x) => `${x.kind}:${x.name}`)).toEqual(['reply:A1', 'reply:A2']);
  });

  it('a card keeps its key through a newer answer and through the fold, so an open Reply field stays', () => {
    const one = requestCards(herbs([reply('A1', 30, 'answer', 'Mint in shade.')]).r, NOW).cards[0]!;
    const two = requestCards(herbs([reply('A1', 30, 'answer', 'Mint in shade.'), reply('A2', 10, 'answer', 'Mint in half sun.')]).r, NOW).cards[0]!;
    expect([cardKey(one), cardKey(two)]).toEqual(['A1', 'A1']);
    const fold = requestCards(herbs([reply('A1', 200, 'update', 'a'), reply('A2', 190, 'update', 'b')]).r, NOW).cards[0]!;
    expect(fold.kind).toBe('compact');
    expect(cardKey(fold)).toBe('A1');
  });

  it('"Acknowledge n replies" needs two cards (a fold has its own key), and none on a closed thread', () => {
    const fold = herbs([reply('A1', 200, 'update', 'a'), reply('A2', 190, 'update', 'b'), reply('A3', 180, 'update', 'c')]);
    expect(ackAllOf(fold, requestCards(fold.r, NOW).cards)).toBeNull();
    const two = herbs([reply('A1', 20, 'update', 'a'), reply('A2', 10, 'update', 'b')], { closed: { at: at(1), how: 'acked' } } as Partial<OrgThread>);
    expect(ackAllOf(two, requestCards(two.r, NOW).cards)).toBeNull();
  });

  it('counts every request by its status as the server has it, wherever the stay keeps it drawn; the header counts threads for him', () => {
    const t = thread('th-c', [msg('tm-1', 90, 'Order compost?', { req: 3, round: 'A', replies: [reply('A1', 80, 'answer', 'Ordered.')] })]);
    const key = entriesOf(t)[0]!.key;
    const held = requestGroups([t], NOW, new Map([[key, 'needs']]));
    expect(held.needs).toHaveLength(1);
    expect(groupCounts(held)).toEqual({ needs: 0, fyi: 1, working: 0, done: 0 });
    expect(requestHeadCounts([t], NOW)).toEqual({ shown: 1, needs: 0 });
  });

  it('holds the order of the rows drawn at his first press; a newer thread comes after them', () => {
    const a = thread('th-a1', [msg('tm-1', 90, 'Prune?', { req: 1, round: 'A', replies: [reply('A1', 50, 'answer', 'Pruned.')] })]);
    const b = thread('th-b1', [msg('tm-2', 90, 'Mulch?', { req: 2, round: 'A', replies: [reply('A1', 40, 'answer', 'Mulched.')] })]);
    const order = rowOrder(requestGroups([a, b], NOW));
    expect(requestGroups([a, b], NOW).fyi.map((r) => r.t.id)).toEqual(['th-b1', 'th-a1']);
    const newer = { ...a, messages: [msg('tm-1', 90, 'Prune?', { req: 1, round: 'A', replies: [reply('A1', 50, 'answer', 'Pruned.'), reply('A2', 1, 'update', 'Also the hedge.')] })] } as OrgThread;
    const c = thread('th-c1', [msg('tm-3', 5, 'Seeds?', { req: 3, round: 'A', replies: [reply('A1', 1, 'answer', 'Sown.')] })]);
    expect(requestGroups([newer, b, c], NOW, undefined, order).fyi.map((r) => r.t.id)).toEqual(['th-b1', 'th-a1', 'th-c1']);
  });

  it('the thread page follows a merge to the live thread, and draws no moved copy', () => {
    const live = thread('th-live', [msg('tm-1', 10, 'Water?', { req: 1, round: 'A', replies: [] })]);
    const merged = thread('th-old', [msg('tm-0', 20, 'Water?', { req: 1, round: 'A', replies: [] })], { mergedInto: { id: 'th-live', title: 'x', at: at(1), by: 'node' } });
    const moved = thread('th-moved', [msg('tm-2', 20, 'Rake?', { req: 2, round: 'A', replies: [] })], { movedTo: { task: 't', title: 't', at: at(1), by: 'node' } });
    expect(pageThread([live, merged, moved], 'th-old')?.id).toBe('th-live');
    expect(pageThread([live, merged, moved], 'th-moved')).toBeUndefined();
  });

  it('says what a request follows up, his final choice, and the boxes an Acknowledge by name is recorded under', () => {
    const t = thread('th-f', [
      msg('tm-1', 300, 'Which roses for clay?', { req: 57, round: 'A', replies: [reply('A1', 200, 'ask', '180 or 240 litres?', { from: 'ask', options: ['180', '240'], acted: { at: at(150), how: 'choice' } })] }),
      { ...msg('tm-c', 150, '180'), reactsTo: { req: 57 } } as Msg,
      { ...msg('tm-2', 100, 'And for the shade bed?', { req: 58, round: 'B', replies: [] }), re: 'tm-1' } as Msg,
    ]);
    const [a, b] = entriesOf(t);
    expect(followUpOf(b!)).toBe('#57');
    expect(followUpsOf(a!)).toEqual(['#58']);
    expect(choiceOf(a!, a!.r.replies[0]!)).toBe('180');
    expect(pressBoxes(a!, ['A1', 'A2'])).toEqual(['#57 A1', '#57 A2']);
    expect(pressBoxes({ r: { ...a!.r, node: 'nd-2' } }, ['A1'])).toEqual(['nd-2#57 A1']);
  });

  it('his changed answer: the final choice is the message at acted.at, the earlier ones listed oldest first', () => {
    const t = thread('th-c', [
      msg('tm-1', 300, 'How much compost?', { req: 58, round: 'B', replies: [reply('B1', 200, 'ask', '180 or 240 litres?', { from: 'ask', options: ['180 litres', '240 litres'], acted: { at: at(100), how: 'choice' } })] }),
      { ...msg('tm-c1', 150, '180 litres'), reactsTo: { req: 58 } } as Msg,
      { ...msg('tm-c2', 100, '240 litres'), reactsTo: { req: 58 } } as Msg,
    ]);
    const [e] = entriesOf(t);
    expect(choiceOf(e!, e!.r.replies[0]!)).toBe('240 litres');
    expect(earlierChoicesOf(e!, e!.r.replies[0]!)).toEqual(['180 litres']);
  });

  it('the Undo of an Acknowledge takes back the server\'s record of THIS press, else the page\'s own; never an older record of the same boxes', () => {
    const boxes = patchBoxes({ ack_replies: [{ req: 57, name: 'A1' }] });
    expect(boxes).toEqual(['#57 A1']);
    expect(patchBoxes({ ack_answers: [{ id: 'tm-1', at: at(5) }] })).toEqual(['tm-1']);
    const old = { at: at(60), boxes: ['#57 A1'] };
    // Filed by this write: the record the thread did not hold before.
    expect(pagePressOf(new Set([old.at]), { ackUndo: [old, { at: at(0), boxes: ['#57 A1'] }] }, boxes, NOW)).toEqual({ at: at(0), boxes: ['#57 A1'] });
    // The server read nothing (it filed no record): the page's own, never the old press of the same box.
    expect(pagePressOf(new Set([old.at]), { ackUndo: [old] }, boxes, NOW)).toEqual({ at: new Date(NOW).toISOString(), boxes: ['#57 A1'], local: true });
    // A request from before the numbers names its old entry: kept the same way.
    expect(pagePressOf(new Set(), { ackUndo: [{ at: at(0), boxes: ['tm-1'] }] }, ['tm-1'], NOW)).toEqual({ at: at(0), boxes: ['tm-1'] });
    expect(pagePressOf(new Set(), undefined, [], NOW)).toBeUndefined();
  });

  it('a thread he snoozes in this stay keeps its place in its groups and is not in the Snoozed list till the stay ends', () => {
    const base = [msg('tm-1', 30, 'Water the tulips?', { req: 1, round: 'A', replies: [] })];
    const drawn = thread('th-tulips', base);
    const placed = new Map(entriesOf(drawn).map((e) => [e.key, e.r.status] as const));
    const snoozedNowT = thread('th-tulips', base, { snoozed: { until: at(-60), at: at(0), by: 'human' } });
    expect(requestGroups([snoozedNowT], NOW, placed).working.map((x) => x.t.id), 'held where it was').toEqual(['th-tulips']);
    expect(snoozedThreads([snoozedNowT], NOW, placed)).toEqual([]);
    expect(requestGroups([snoozedNowT], NOW).working).toEqual([]);
    expect(snoozedThreads([snoozedNowT], NOW).map((t) => t.id), 'after the stay: in Snoozed').toEqual(['th-tulips']);
    // Held in place, it is counted in no group (round 4); unsnoozed (his Undo), it counts again.
    expect(groupCounts(requestGroups([snoozedNowT], NOW, placed)).working, 'held: counted nowhere').toBe(0);
    expect(groupCounts(requestGroups([drawn], NOW, placed)).working, 'his Undo: counted again').toBe(1);
  });

  it('draws with their old card the threads whose card has keys the new cards lack: one from a task below, one an approval waits on; open ones only, waiting on him first (round 4)', () => {
    const base = [msg('tm-1', 30, 'Trim the box hedge?', { req: 1, round: 'A', replies: [] })];
    const below = thread('th-below', base, { owner: { task_id: 'task-hedge', title: 'Hedge' }, state: 'needs' });
    const approval = thread('th-approval', base);
    const plain = thread('th-plain', base);
    const closed = thread('th-closed', base, { owner: { task_id: 'task-hedge', title: 'Hedge' }, closed: { at: at(1), by: 'human' } } as Partial<OrgThread>);
    const waiting = new Map([['th-approval', 1]]);
    expect(oldCardThreads([plain, approval, closed, below], waiting, NOW).map((t) => t.id)).toEqual(['th-below', 'th-approval']);
  });

  it('lists his snoozed threads apart, soonest back first', () => {
    const base = [msg('tm-1', 30, 'Water the tulips?', { req: 1, round: 'A', replies: [] })];
    const late = thread('th-late', base, { snoozed: { until: at(-120), at: at(5), by: 'human' } });
    const soon = thread('th-soon', base, { snoozed: { until: at(-30), at: at(5), by: 'human' } });
    expect(snoozedThreads([late, soon, thread('th-now', base)], NOW).map((t) => t.id)).toEqual(['th-soon', 'th-late']);
  });
});


describe('where the old cards stand among the groups (QA walk 2026-12-09)', () => {
  it('after Needs you when one waits on him, else after For your information: what needs him comes first', () => {
    expect(oldCardsAfter(true)).toBe('needs');
    expect(oldCardsAfter(false)).toBe('fyi');
  });
});
