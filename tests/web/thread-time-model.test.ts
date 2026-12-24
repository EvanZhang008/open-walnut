/** The Time view of a Threads list (web/src/components/org/thread-time-model.ts): made-up threads only. */
import { describe, expect, it } from 'vitest';
import type { OrgThread } from '@/api/org-threads';
import { byConversation, placed, threadsByTime, wordsAt, withAnswered, type CardFacts, type Conversation } from '@/components/org/thread-time-model';

const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const said = (id: string, min: number, text: string, answer?: string, read = false) => ({
  id, at: ago(min), text, via: 'chat',
  ...(answer ? { answer: { text: answer, at: ago(min - 1), part: true } } : {}), ...(read ? { readAt: ago(min - 2) } : {}),
});
const thread = (id: string, messages: unknown[], more: Record<string, unknown> = {}): OrgThread => ({ id, title: id, titled: true, state: 'answered', createdAt: ago(5000), updatedAt: ago(0), messages, ...more }) as unknown as OrgThread;
const NONE: ReadonlySet<string> = new Set();
const FACTS: CardFacts = { everyAck: true, decision: (t) => ({ stored: t, decides: t.state === 'needs' }) };

const heat = thread('heat', [said('m1', 1500, 'Why the alarm?', 'Still looking into it, the line is lower tonight.', true), said('m2', 5, 'Fixed?', 'Fixed, the sensor was loose.')]);
const quote = thread('quote', [said('m3', 60, 'Are the quotes in?', 'Both are in.')]);
const water = thread('water', [said('m4', 20, 'Move the watering to six')], { state: 'working' });

describe('an answer the node wrote on the thread', () => {
  const reply = (id: string, min: number, text: string, kind = 'answer') => ({ id, name: id, at: ago(min), filedAt: ago(min), text, kind, from: 'summary', placed: true });
  const asked = (id: string, min: number, text: string, replies: unknown[]) => ({ ...said(id, min, text), replies });
  const itemsOf = (t: OrgThread) => byConversation([t], NONE, NOW, FACTS);

  it('is in the item of the question it answers, once, with its Acknowledge; not a second item over a question with no answer', () => {
    const lock = thread('lock', [asked('m7', 30, 'Is the lock mended?', [reply('A1', 20, 'It sticks.', 'working'), reply('A2', 5, 'A locksmith comes at three.')])], { reply: 'A locksmith comes at three.', replyAt: ago(5) });
    const list = itemsOf(lock);
    expect(list.map((c) => [c.b?.messages.map((m) => m.text), c.b?.text, c.his, c.read])).toEqual([[['Is the lock mended?'], 'A locksmith comes at three.', false, false]]);
    expect(list[0]!.at).toBe(ago(5));
    expect(list[0]!.b?.ack).toBeTruthy();
    // The same item as before its answer came: it stays where he has it.
    expect(itemsOf(thread('lock', [asked('m7', 30, 'Is the lock mended?', [])], { state: 'working' })).map((c) => c.id)).toEqual(list.map((c) => c.id));
  });

  it('one whose foot says Acknowledged is read, and one whose foot says Needs you is not: the dot and the word are one', () => {
    // Two questions with one answer: the first holds only words on how the work went, which ask nothing of him.
    const all = { text: 'All the codes are on the lids.', at: ago(5), part: true };
    const ask = (n: number, r: Record<string, unknown>) => ({ ...asked(`tm-${n}`, 60 - n, `Which code is on lid ${n}?`, [r]), answer: all, req: n, round: 'AB'[n - 1] });
    const labels = thread('labels', [
      ask(1, { ...reply('rp-0000000001', 49, 'Looking at lid 1.', 'update'), told: true, acted: { at: ago(49), how: 'told' } }),
      ask(2, reply('rp-0000000002', 5, all.text)),
    ], { reply: all.text, replyAt: ago(5), status5: { thread: 'read', messages: { 'rp-0000000001': 'acknowledged', 'rp-0000000002': 'read' }, boxes: {} } });
    const read = (status: boolean) => byConversation([labels], NONE, NOW, { ...FACTS, once: true, status }).map((c) => [c.b?.messages[0]?.id, c.read]).sort();
    expect(read(true)).toEqual([['tm-1', true], ['tm-2', false]]);
    expect(read(false), 'with no status said, by its marks as before').toEqual([['tm-1', false], ['tm-2', false]]);
  });

  it('what he asked after it waits in an item of its own, whether he has read the answer or not', () => {
    const one = asked('m7', 30, 'Is the lock mended?', [reply('A1', 20, 'It sticks.')]);
    const two = said('m9', 5, 'Then call someone');
    const lock = (more: Record<string, unknown>) => itemsOf(thread('lock', [one, two], { state: 'working', reply: 'It sticks.', replyAt: ago(20), ...more }));
    for (const [more, read] of [[{}, false], [{ ackedAt: ago(10), entriesRead: { summary: ago(20) } }, true]] as const) {
      const list = lock(more);
      expect(list.map((c) => [c.b?.messages.map((m) => m.text), c.b?.text, c.his]), `read: ${read}`).toEqual([[['Then call someone'], undefined, true], [['Is the lock mended?'], 'It sticks.', false]]);
      expect(list[0]).toMatchObject({ at: ago(5), read: false, said: '' });
      expect(list[1]).toMatchObject({ at: ago(20), said: ago(20) });
    }
    // The first keeps the id it had alone, so it stays where he has it.
    expect(lock({})[1]!.id).toBe(itemsOf(thread('lock', [one], { reply: 'It sticks.', replyAt: ago(20) }))[0]!.id);
  });

  it('its answer comes into that item, and the first keeps its own; so too while the thread asks him something', () => {
    const one = asked('m7', 30, 'Is the lock mended?', [reply('A1', 20, 'It sticks.')]);
    const two = (replies: unknown[]) => asked('m9', 10, 'Then call someone', replies);
    const now = (messages: unknown[], more: Record<string, unknown>) => itemsOf(thread('lock', messages, more));
    const said = (list: Conversation[]) => list.map((c) => [c.b?.messages.map((m) => m.text) ?? [], c.b?.text, c.read, c.his]);
    const waiting = now([one, two([])], { state: 'working', reply: 'It sticks.', replyAt: ago(20) });
    const done = now([one, two([reply('B1', 5, 'He comes at three.')])], { reply: 'He comes at three.', replyAt: ago(5) });
    expect(said(done)).toEqual([[['Then call someone'], 'He comes at three.', false, false], [['Is the lock mended?'], 'It sticks.', true, false]]);
    expect(done.map((c) => c.id)).toEqual(waiting.map((c) => c.id));
    // A decision asked after his words is what they wait on now: read, as on the card.
    const asks = now([one, two([])], { state: 'needs', needsAt: ago(3), ask: 'Which locksmith?', reply: 'Which locksmith?', replyAt: ago(3) });
    expect(said(asks.filter((c) => c.b?.kind !== 'decision'))).toEqual([[['Then call someone'], undefined, true, true], [['Is the lock mended?'], 'It sticks.', true, false]]);
  });

  it('holding words are its own too: the next question keeps its item when its answer comes', () => {
    const one = asked('m7', 30, 'Is the lock mended?', [reply('A1', 20, 'On it, checking.', 'working')]);
    const waiting = itemsOf(thread('lock', [one, asked('m9', 10, 'Then call someone', [])], { state: 'working', reply: 'On it, checking.', replyAt: ago(20) }));
    const done = itemsOf(thread('lock', [one, asked('m9', 10, 'Then call someone', [reply('B1', 5, 'He comes at three.')])], { reply: 'He comes at three.', replyAt: ago(5) }));
    expect(done.map((c) => c.id)).toEqual(waiting.map((c) => c.id));
    expect(done.map((c) => [c.b?.messages.map((m) => m.text), c.b?.text])).toEqual([[['Then call someone'], 'He comes at three.'], [['Is the lock mended?'], 'On it, checking.']]);
  });

  it('as Requests, words kept as said at work under one question and as the answer of the next, a moment apart, are said once, under the next', () => {
    const lock = thread('lock', [asked('m7', 30, 'Is the lock mended?', [reply('A1', 4, 'He comes at three.', 'working')]), asked('m9', 10, 'Then call someone', [reply('B1', 5, 'He comes at three.')])], { reply: 'He comes at three.', replyAt: ago(5) });
    const list = byConversation([lock], NONE, NOW, { ...FACTS, once: true });
    expect(list.map((c) => [c.b?.messages.map((m) => m.id), c.b?.text])).toEqual([[['m9'], 'He comes at three.'], [['m7'], undefined]]);
  });

  it('a decision he has not made is said once, and the question it is stored under keeps the answer it had', () => {
    const needs = { state: 'needs', needsAt: ago(3), ask: 'Which locksmith?', askId: 'a1', reply: 'The near one is cheaper.', replyAt: ago(3) };
    const ask = { ...reply('B1', 3, 'The near one is cheaper.', 'ask'), ask: 'Which locksmith?', askId: 'a1' };
    const only = itemsOf(thread('lock', [asked('m9', 10, 'Then call someone', [ask])], needs));
    expect(only.filter((c) => c.b?.kind !== 'decision').map((c) => c.b?.text)).toEqual([undefined]);
    const both = itemsOf(thread('lock', [asked('m9', 10, 'Then call someone', [reply('A1', 8, 'Two are near.'), ask])], needs));
    expect(both.filter((c) => c.b?.kind !== 'decision').map((c) => c.b?.text)).toEqual(['Two are near.']);
  });

  it('a long answer he has not read stays unread and whole when a newer one keeps only its head', () => {
    const long = 'The frame is wet, so the lock swells. '.repeat(14).trim();
    const list = itemsOf(thread('lock', [asked('m7', 30, 'Is the lock mended?', [reply('A1', 20, long)]), asked('m9', 10, 'Then call someone', [reply('B1', 5, 'He comes at three.')])], { reply: `He comes at three.\n\n**Earlier on this card:** ${long.slice(0, 399).trimEnd()}\u2026`, replyAt: ago(5) }));
    expect(list.map((c) => [c.b?.messages.map((m) => m.text), c.b?.text, c.read, !!c.b?.ack])).toEqual([[['Then call someone'], 'He comes at three.', false, true], [['Is the lock mended?'], long, false, true]]);
  });

  it('words after it that ask nothing are read, and wait for nothing', () => {
    const list = itemsOf(thread('lock', [asked('m7', 30, 'Is the lock mended?', [reply('A1', 20, 'Yes, since noon.')]), said('m9', 5, 'ok, thanks')], { reply: 'Yes, since noon.', replyAt: ago(20) }));
    expect(list.filter((c) => c.b?.messages.some((m) => m.text === 'ok, thanks')).map((c) => c.read)).toEqual([true]);
  });

  it('is under the question it was written for, when an older one was answered in the same words', () => {
    const list = itemsOf(thread('bulb', [asked('m1', 90, 'Change the hall bulb', [reply('A1', 80, 'Done.')]), said('m2', 60, 'Which size was it?', 'A small one.', true), asked('m3', 20, 'Change the attic bulb', [reply('B1', 5, 'Done.')])], { reply: 'Done.', replyAt: ago(5) }));
    expect(list[0]).toMatchObject({ at: ago(5), read: false });
    expect([list[0]!.b?.messages.map((m) => m.text), list[0]!.b?.text, !!list[0]!.b?.ack]).toEqual([['Change the attic bulb'], 'Done.', true]);
    expect(list.filter((c) => !c.read && !c.his)).toHaveLength(1);
  });

  it('under a question that has its answer it is more news: an item of its own', () => {
    const bed = thread('bed', [{ ...said('m8', 90, 'When is it planted?', 'Next week.', true), replies: [reply('A1', 89, 'Next week.'), reply('A2', 5, 'The frame is wet.')] }], { reply: 'The frame is wet.', replyAt: ago(5) });
    expect(itemsOf(bed).map((c) => c.b?.text)).toEqual(['The frame is wet.', 'Next week.']);
  });
});

describe('by conversation', () => {
  const list = byConversation([quote, heat, water], NONE, NOW, FACTS);

  it('shows each conversation once, at its own time, newest first', () => {
    expect(list.map((c) => c.t.id)).toEqual(['heat', 'water', 'quote', 'heat']);
    expect([...list].sort((a, b) => b.at.localeCompare(a.at)).map((c) => c.id)).toEqual(list.map((c) => c.id));
    expect(new Set(list.map((c) => c.id)).size).toBe(list.length);
  });

  it('knows what he read and what is his own word with no answer', () => {
    expect(list.map((c) => c.read)).toEqual([false, false, false, true]);
    expect(list.map((c) => c.his)).toEqual([false, true, false, false]);
  });

  it('says no news for words of his own on the card of a task below', () => {
    const below = (messages: unknown[]) => byConversation([thread('gate', messages, { state: 'needs', reply: 'Oak or larch?', replyAt: ago(50), needsAt: ago(50), owner: { task_id: 'task-gate', title: 'Gate' } })], NONE, NOW, FACTS)[0]!;
    const [before, after] = [below([said('m1', 60, 'Which wood?')]), below([said('m1', 60, 'Which wood?'), said('m2', 2, 'Let me think')])];
    expect([before.said, after.said]).toEqual([ago(50), ago(50)]);
    expect(after.at).toBe(ago(2));
  });

  it('gives an open decision its own item, at the time it was asked', () => {
    const asks = thread('floor', [said('m7', 40, 'Which wood?', 'Larch or oak, larch is my pick.')], { state: 'needs', needsAt: ago(8), reply: 'Larch or oak, larch is my pick.', replyAt: ago(8) });
    const items = byConversation([asks, quote], NONE, NOW, FACTS);
    expect(items.filter((c) => c.b?.kind === 'decision').map((c) => c.t.id)).toEqual(['floor']);
    expect(items[0]!.t.id).toBe('floor');
    expect(items.find((c) => c.b?.kind === 'decision')!.read).toBe(false);
  });

  it('leaves out a thread put aside and the line of a merged one', () => {
    const aside = thread('aside', [said('m5', 9, 'Later', 'Yes.')], { snoozed: { until: ago(-600), at: ago(0), by: 'human' } });
    const merged = thread('merged', [said('m6', 9, 'Same', 'Yes.')], { closed: { how: 'dropped', at: ago(1), by: 'agent' }, mergedInto: { id: 'heat', title: 'heat', at: ago(1), by: 'agent' } });
    expect(byConversation([aside, merged, quote], NONE, NOW, FACTS).map((c) => c.t.id)).toEqual(['quote']);
  });
});

it('by thread shows each thread once, the newest content first', () => {
  expect(threadsByTime([quote, heat, water], NOW).map((t) => t.id)).toEqual(['heat', 'water', 'quote']);
});

it('by thread a close is no news: a done thread stands at the time of its words', () => {
  const done = { ...heat, id: 'done', messages: [said('m1', 180, 'Is it on?', 'It is on.', true)], closed: { how: 'acked', at: ago(1), by: 'agent' } } as unknown as OrgThread;
  expect(threadsByTime([done, quote], NOW).map((t) => t.id)).toEqual(['quote', 'done']);
  expect(wordsAt(done)).toBe(ago(179));
});

it('a question the agent opened, answered in his own words, has nothing left for him: read, as after a pick', () => {
  const cutter = thread('cutter', [said('m1', 5, 'Battery, the quiet one')], { state: 'working', by: 'agent', opener: { by: 'agent', text: 'Which hedge cutter do I order?', at: ago(60) }, ask: 'Which hedge cutter do I order?', needsAt: ago(60) });
  const items = byConversation([cutter], NONE, NOW, FACTS);
  expect(items.map((c) => [c.b?.kind, c.read])).toEqual([['waiting', false], ['opener', true]]);
});

describe('where a conversation is drawn', () => {
  const c = (id: string, t: string, his = false, min = 0) => ({ id, t: { id: t }, his, at: ago(min) }) as unknown as Conversation;
  const was = { order: ['a', 'b', 'c'], added: 0 };
  const list = [c('a', 'A', false, 10), c('b', 'B', false, 20), c('c', 'C', false, 30)];
  const wrote = { under: 'b', thread: 'B', text: 'Check it again', at: NOW };
  const mine = (id: string, his = true, min = 0) => ({ ...c(id, 'B', his, min), b: { messages: [{ id, text: 'Check it again', at: ago(min) }] } }) as unknown as Conversation;

  it('is by time when the view opens', () => {
    expect(placed(null, [c('n', 'N'), ...list])).toEqual({ order: ['n', 'a', 'b', 'c'], added: 0, shown: [] });
  });

  it('puts a new one on top and moves none he had among the others', () => {
    expect(placed(was, [c('n', 'N'), c('c', 'C', false, 1), list[0]!, list[1]!])).toEqual({ order: ['n', 'a', 'b', 'c'], added: 1, shown: [] });
  });

  it('puts one that comes back at its own time', () => {
    expect(placed(was, [list[0]!, c('m', 'M', false, 15), list[1]!, list[2]!]).order).toEqual(['a', 'm', 'b', 'c']);
  });

  it('shows the words he sent here at once, under the conversation he wrote them in', () => {
    expect(placed(was, [mine('n'), ...list], [wrote])).toEqual({ order: ['a', 'b', 'n', 'c'], added: 1, shown: ['n'] });
  });

  it('keeps them there when the server files them under another id, and when their reply comes', () => {
    expect(placed({ order: ['a', 'b', 'n', 'c'], added: 1 }, [mine('m'), ...list], [{ ...wrote, id: 'n' }])).toMatchObject({ order: ['a', 'b', 'm', 'c'], shown: ['m'] });
    expect(placed({ order: ['a', 'b', 'm', 'c'], added: 1 }, [mine('m', false), ...list], [{ ...wrote, id: 'm' }]).order).toEqual(['a', 'b', 'm', 'c']);
  });

  it('shows them where that one stood when his words took it away', () => {
    expect(placed(was, [mine('n'), list[0]!, list[2]!], [wrote]).order).toEqual(['a', 'n', 'c']);
  });

  it('takes words that joined the conversation he wrote in as shown, and never his older same words', () => {
    expect(placed(was, [list[0]!, { ...mine('b'), at: ago(20) }, list[2]!], [wrote])).toEqual({ order: ['a', 'b', 'c'], added: 0, shown: ['b'] });
    expect(placed(was, [...list, mine('old', false, 60)], [wrote]).shown).toEqual([undefined]);
  });

  it('puts words he sent in the chat beside it on top, as any new one', () => {
    expect(placed(was, [c('n', 'A', true), ...list], [wrote])).toEqual({ order: ['n', 'a', 'b', 'c'], added: 1, shown: [undefined] });
  });

  it('drops one that is gone', () => {
    expect(placed(was, [list[0]!, list[2]!]).order).toEqual(['a', 'c']);
  });
});

describe('a decision he answered in the By conversation view', () => {
  const asks = thread('th-1', [said('m1', 60, 'Which bed?', 'The south bed.')], { state: 'needs', needsAt: ago(5), askId: 'ask-1', ask: 'Which day?' });
  const past = thread('th-1', asks.messages as unknown as unknown[], { state: 'answered' });
  const list = (t: OrgThread) => byConversation([t], NONE, NOW, FACTS);
  const decision = (l: readonly Conversation[]) => l.filter((c) => c.b?.kind === 'decision');
  it('stays an item, done with, while the list holds his press, and goes with it', () => {
    const was = new Map<string, Conversation>();
    const id = decision(withAnswered(list(asks), was, [asks], () => true, () => true))[0]!.id;
    expect(decision(list(past)), 'the thread itself has none now').toEqual([]);
    const kept = decision(withAnswered(list(past), was, [past], () => false, () => true));
    expect(kept.map((c) => [c.id, c.t, c.read])).toEqual([[id, past, true]]);
    expect(decision(withAnswered(list(past), was, [past], () => false, () => false))).toEqual([]);
    expect(decision(withAnswered(list(past), was, [past], () => false, () => true)), 'once let go it does not come back').toEqual([]);
  });
  it('one he did not answer goes with its question', () => {
    const was = new Map<string, Conversation>();
    withAnswered(list(asks), was, [asks], () => false, () => true);
    expect(decision(withAnswered(list(past), was, [past], () => false, () => true))).toEqual([]);
  });
});
