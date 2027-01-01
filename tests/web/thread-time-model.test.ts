/** The Time view of a Threads list (web/src/components/org/thread-time-model.ts): made-up threads only. */
import { describe, expect, it } from 'vitest';
import type { OrgThread } from '@/api/org-threads';
import { boxesIn, byConversation, newsAt, placed, threadsByTime, wordsAt, withAnswered, withPicks, withoutStanding, type CardFacts, type Conversation } from '@/components/org/thread-time-model';
import { besideDecided } from '@/components/org/beside-decided';
import { sentNow } from '@/components/org/sent-in-place';
import { named } from '../../src/core/org/which-message-name.js';

const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const said = (id: string, min: number, text: string, answer?: string, read = false) => ({
  id, at: ago(min), text, via: 'chat',
  ...(answer ? { answer: { text: answer, at: ago(min - 1), part: true } } : {}), ...(read ? { readAt: ago(min - 2) } : {}),
});
const thread = (id: string, messages: unknown[], more: Record<string, unknown> = {}): OrgThread => named({ id, title: id, titled: true, state: 'answered', createdAt: ago(5000), updatedAt: ago(0), messages, ...more }) as unknown as OrgThread;
const NONE: ReadonlySet<string> = new Set();
const FACTS: CardFacts = { everyAck: true, decision: (t) => ({ stored: t, decides: t.state === 'needs' }) };

/** Each box of his words and what he was answered, with the item it is in. A decision is a message of the Request it was asked in, so both stand in one item. */
const saidIn = (l: readonly Conversation[]) => l.flatMap((c) => boxesIn(c).filter((b) => b.kind !== 'decision').map((b) => ({ c, b, texts: [...(b.more ?? []).map((r) => r.text), b.text] })));
const kindsIn = (l: readonly Conversation[]) => l.map((c) => boxesIn(c).map((b) => b.kind));

const heat = thread('heat', [said('m1', 1500, 'Why the alarm?', 'Still looking into it, the line is lower tonight.', true), said('m2', 5, 'Fixed?', 'Fixed, the sensor was loose.')]);
const quote = thread('quote', [said('m3', 60, 'Are the quotes in?', 'Both are in.')]);
const water = thread('water', [said('m4', 20, 'Move the watering to six')], { state: 'working' });

const reply = (id: string, min: number, text: string, kind = 'answer') => ({ id, name: id, at: ago(min), filedAt: ago(min), text, kind, from: 'summary', placed: true });
const asked = (id: string, min: number, text: string, replies: unknown[]) => ({ ...said(id, min, text), replies });
describe('an answer the node wrote on the thread', () => {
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

  it('is as new as the newest of its answers, in its place and in the time it says', () => {
    const once = (t: OrgThread, decides = false) => byConversation([t], NONE, NOW, { ...FACTS, once: true, decision: (x) => ({ stored: x, decides }) });
    const shed = thread('shed', [asked('m8', 9000, 'Why is the shed door open?', [reply('A1', 6000, 'The hinge is loose.'), reply('A2', 60, 'A new hinge is here.'), reply('A3', 10, 'It is on, the door shuts.')])]);
    const list = once(shed);
    expect(list.map((c) => [c.at, c.said])).toEqual([[ago(10), ago(10)]]);
  });
  // 2026-12-26: "ok, thanks" from a Reply stood apart as "Message, No reply yet", and two of them shared one grey card.
  describe('his short word on an answer is in the item of what it is about, as in the List', () => {
    const ok = (id: string, min: number, text: string, req: number, more: object = {}) => ({ ...said(id, min, text), reactsTo: { req }, ...more });
    const itemsOf = (t: OrgThread, decides = false) => byConversation([t], NONE, NOW, { ...FACTS, once: true, status: true, decision: (x) => ({ stored: x, decides }) });
    const words = (list: readonly Conversation[]) => list.map((c) => boxesIn(c).flatMap((b) => [...b.messages.map((m) => m.text), ...(b.text ? [`> ${b.text}`] : [])])).sort((a, b) => (a[0]! < b[0]! ? -1 : 1));
    const beans = { ...asked('tm-1', 60, 'When do the beans go in?', [reply('A1', 55, 'On Sunday.')]), req: 1, round: 'A' };
    const hose = { ...asked('tm-2', 50, 'Is the hose mended?', [reply('A1', 45, 'It is, both taps run.')]), req: 2, round: 'B' };

    it('two in a row on two Requests, each in its own', () => {
      const t = thread('beds', [beans, hose, ok('tm-3', 10, 'ok, thanks', 1, { re: 'tm-1' }), ok('tm-4', 9, 'great, noted', 2, { re: 'tm-2' })]);
      expect(words(itemsOf(t))).toEqual([['Is the hose mended?', 'great, noted', '> It is, both taps run.'], ['When do the beans go in?', 'ok, thanks', '> On Sunday.']]);
    });
    it('they stay there once he asks the next question in the first', () => {
      const t = thread('beds', [beans, hose, ok('tm-3', 10, 'ok, thanks', 1, { re: 'tm-1' }), ok('tm-4', 9, 'great, noted', 2, { re: 'tm-2' }), { ...said('tm-5', 5, 'And how deep?'), req: 1, round: 'C', re: 'tm-1' }], { state: 'working' });
      expect(words(itemsOf(t))).toEqual([['Is the hose mended?', 'great, noted', '> It is, both taps run.'], ['When do the beans go in?', 'ok, thanks', '> On Sunday.', 'And how deep?']]);
    });
    it('beside an open decision of that Request it is with the answer, over the decision, in one item', () => {
      const ask = 'Oak or pine for the gate post?';
      const gate = { ...asked('tm-6', 60, 'Look at the gate post', [reply('A1', 55, 'It is rotten at the foot.'), { ...reply('A2', 40, 'Oak lasts, pine is half the price.', 'ask'), from: 'ask', ask, askId: 'ask-6', options: ['Oak', 'Pine'] }]), req: 1, round: 'A' };
      const t = thread('gate', [gate, ok('tm-7', 5, 'ok, thanks', 1, { re: 'tm-6' })], { state: 'needs', needsAt: ago(40), askId: 'ask-6', ask, options: [{ id: 'o1', label: 'Oak' }, { id: 'o2', label: 'Pine' }] });
      const list = itemsOf(t, true);
      expect(saidIn(list).map(({ b, texts }) => [b.kind, b.messages.map((m) => m.id), texts])).toEqual([['answer', ['tm-6', 'tm-7'], ['It is rotten at the foot.']]]);
      expect(kindsIn(list)).toEqual([['answer', 'decision']]);
    });
  });

  it('a decision under his question is in the item of his words, under them and the answer they had', () => {
    const words = 'Please decide: does the order go today?';
    const order = thread('order', [{ ...asked('m9', 90, 'So many orders, put them together', [reply('A1', 80, 'Six orders became two.'), { ...reply('A2', 5, words), ask: 'Does the order go today?' }]), answer: { text: words, at: ago(5), part: true } }],
      { state: 'needs', needsAt: ago(5), askId: 'ask-9', ask: 'Does the order go today?', reply: words, replyAt: ago(5) });
    const list = byConversation([order], NONE, NOW, { ...FACTS, once: true, decision: (x) => ({ stored: x, decides: true }) });
    expect(kindsIn(list)).toEqual([['answer', 'decision']]);
    expect(list.map((c) => [c.b!.kind, c.b!.text, c.read]), 'what the item asks him').toEqual([['decision', words, false]]);
    const said = saidIn(list);
    expect(said.map(({ b, texts }) => [b.messages.map((m) => m.id), texts])).toEqual([[['m9'], ['Six orders became two.']]]);
    // As before the question came: the item he has in front of him, and a draft begun in it, stay that one's.
    expect(said.map(({ c, b }) => [c.id, b.key])).toEqual([['/order/m9', 'm9']]);
  });
  it('an answer he has not read beside a decision is said once, under his words, with its Acknowledge; one he has read asks nothing', () => {
    const words = 'Please decide: does the order go today?', first = 'Six orders became two.';
    const items = (read: boolean, more: unknown[] = []) => {
      const a1 = { ...reply('rp-0000000001', 80, first), ...(read ? { acted: { at: ago(70), how: 'ack' } } : {}) }, a2 = { ...reply('rp-0000000002', 5, words, 'ask'), ask: 'Does the order go today?' };
      const order = thread('order', [{ ...asked('tm-9', 90, 'So many orders, put them together', [a1, a2, ...more]), answer: { text: words, at: ago(5), part: true }, req: 1, round: 'A' }],
        { state: 'needs', needsAt: ago(5), askId: 'ask-9', ask: 'Does the order go today?', reply: words, replyAt: ago(5), status5: { thread: 'decide', messages: { 'rp-0000000001': read ? 'acknowledged' : 'read', 'rp-0000000002': 'decide', 'rp-0000000003': 'read' }, boxes: {} } });
      return byConversation([order], NONE, NOW, { ...FACTS, once: true, status: true, decision: (x) => ({ stored: x, decides: true }) });
    };
    const drawn = (list: Conversation[]) => saidIn(list).map(({ b, texts }) => [b.messages.map((m) => m.id), texts, b.ack?.id ?? null, !!b.unread]);
    expect(drawn(items(false))).toEqual([[['tm-9'], [first], '#1 rp-0000000001', true]]);
    expect(drawn(items(true))).toEqual([[['tm-9'], [first], null, false]]);
    for (const read of [true, false]) expect(items(read).map((c) => [c.b!.kind, c.b!.text, c.read]), 'the decision asks him, whatever he read of the rest').toEqual([['decision', words, false]]);
    // One more after the question: the item keeps the name it had.
    const later = items(true, [reply('rp-0000000003', 2, 'The van is full.')]);
    expect(later.map((c) => c.id).sort()).toEqual(items(true).map((c) => c.id).sort());
    expect(drawn(later)).toEqual([[['tm-9'], [first, 'The van is full.'], '#1 rp-0000000003', true]]);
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
    // No reply came between the two: one Request, so one item.
    expect(list.map((c) => boxesIn(c).map((b) => [b.messages.map((m) => m.id), b.text]))).toEqual([[[['m7'], undefined], [['m9'], 'He comes at three.']]]);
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

  it('words after it that the agent marked as asking nothing are read, and wait for nothing; unmarked, they wait as any words', () => {
    const read = (mark: object) => itemsOf(thread('lock', [asked('m7', 30, 'Is the lock mended?', [reply('A1', 20, 'Yes, since noon.')]), { ...said('m9', 5, 'ok, thanks'), ...mark }], { reply: 'Yes, since noon.', replyAt: ago(20) }))
      .filter((c) => c.b?.messages.some((m) => m.text === 'ok, thanks')).map((c) => c.read);
    expect(read({ asksNothing: { by: 'task:lock', at: ago(4) } })).toEqual([true]);
    expect(read({})).toEqual([false]);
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

it('three answers he has not read, then a question: each answer keeps its time and its place', () => {
  const words = ['One bed is dug.', 'The hose has a new washer.', 'A second pump costs 40.'];
  const beds = { ...asked('m1', 60, 'How far are the beds?', words.map((w, i) => reply(`rp-${i}`, 40 - i * 10, w))), req: 1 } as { replies: unknown[] };
  beds.replies.push({ ...reply('rp-3', 5, 'Which pump do I buy?', 'ask'), askId: 'a1', ask: 'Which pump do I buy?' });
  const t = thread('beds', [beds], { state: 'needs', needsAt: ago(5), askId: 'a1', ask: 'Which pump do I buy?', reply: `Which pump do I buy?\n\n**Earlier on this card:** ${words[2]}`, replyAt: ago(5) });
  const said = saidIn(byConversation([t], NONE, NOW, { ...FACTS, once: true }));
  expect(said).toHaveLength(1);
  expect(said[0]!.b.unread, 'his to read').toBe(true);
  expect([...(said[0]!.b.more ?? []), said[0]!.b].map((p) => [p.at, p.text])).toEqual(words.map((w, i) => [ago(40 - i * 10), w]));
});

it('a waiting question put otherwise is news at the time of its newer words, though he is waited on since the first', () => {
  const ask = (id: string, min: number, askId: string, text: string) => ({ ...reply(id, min, text, 'ask'), askId, ask: text });
  const floor = thread('floor', [{ ...said('m1', 60, 'Which floor?'), req: 1, replies: [ask('rp-1', 50, 'a1', 'Oak or larch?'), ask('rp-2', 4, 'a2', 'Oak, larch or cork?')] }],
    { state: 'needs', needsAt: ago(50), askId: 'a2', ask: 'Oak, larch or cork?', reply: 'Oak or larch?', replyAt: ago(50) });
  expect(newsAt(floor)).toBe(ago(4));
});

it('a question the agent opened, answered in his own words, has nothing left for him: read, as after a pick', () => {
  const bench = thread('bench', [said('m1', 5, 'Larch, the lighter one')], { state: 'working', by: 'agent', opener: { by: 'agent', text: 'Larch or oak for the bench?', at: ago(60) }, entriesRead: { opener: ago(60) }, ask: 'Larch or oak for the bench?', needsAt: ago(60) });
  const items = byConversation([bench], NONE, NOW, FACTS);
  expect(items.map((c) => [c.b?.kind, c.read])).toEqual([['waiting', false], ['opener', true]]);
});

describe('where a conversation is drawn', () => {
  const c = (id: string, t: string, his = false, min = 0) => ({ id, t: { id: t }, his, at: ago(min) }) as unknown as Conversation;
  const was = { order: ['a', 'b', 'c'], added: 0 };
  const list = [c('a', 'A', false, 10), c('b', 'B', false, 20), c('c', 'C', false, 30)];

  it('is by time when the view opens', () => {
    expect(placed(null, [c('n', 'N'), ...list])).toEqual({ order: ['n', 'a', 'b', 'c'], added: 0 });
  });

  it('puts a new one on top and moves none he had among the others', () => {
    expect(placed(was, [c('n', 'N'), c('c', 'C', false, 1), list[0]!, list[1]!])).toEqual({ order: ['n', 'a', 'b', 'c'], added: 1 });
  });

  it('puts one that comes back at its own time', () => {
    expect(placed(was, [list[0]!, c('m', 'M', false, 15), list[1]!, list[2]!]).order).toEqual(['a', 'm', 'b', 'c']);
  });

  it('drops one that is gone', () => {
    expect(placed(was, [list[0]!, list[2]!]).order).toEqual(['a', 'c']);
  });
});

describe('what he sent from here', () => {
  const before = thread('pond', [said('m1', 60, 'Is the pond full?', 'Half full.')]);
  const his = said('m2', 1, 'Check it again');
  const waits = { ...before, messages: [...before.messages, his] } as unknown as OrgThread;
  const answered = { ...before, messages: [...before.messages, said('m2', 1, 'Check it again', 'It is full now.')] } as unknown as OrgThread;
  const list = (t: OrgThread) => byConversation([t], NONE, NOW, FACTS);
  const s = sentNow(before, 'Check it again', { from: 'reply', height: 40 });
  const says = (l: readonly Conversation[]) => l.map((c) => c.b!.messages.map((m) => m.id).join());

  it('is no item while it stands where he wrote it, and one once its reply comes', () => {
    expect(says(list(waits))).toEqual(['m2', 'm1']);
    expect(says(withoutStanding(list(waits), [{ thread: 'pond', s }], new Map()))).toEqual(['m1']);
    expect(says(withoutStanding(list(answered), [{ thread: 'pond', s }], new Map()))).toEqual(['m2', 'm1']);
  });
  it('an agent\'s message filed before his answer to a decision is an item, and his answer, which the decision says, none', () => {
    const asks = thread('pump', [said('m1', 60, 'Which pump?', 'Two will do.')], { state: 'needs', needsAt: ago(5), askId: 'a1', ask: 'The small one?' });
    const agents = { ...said('m2', 3, 'The shop closes at six'), delivery: { state: 'pending', by: 'task:shop' } }, mine = said('m3', 1, 'Yes, the small one');
    const now = { ...asks, state: 'working', messages: [...asks.messages, agents, mine] } as unknown as OrgThread, was = new Map([['pump:ask', { t: asks, had: new Set(['m1']) } as unknown as Conversation]]);
    expect(says(withoutStanding(list(now), [], was)).join()).toContain('m2');
    expect(says(withoutStanding(list(now), [], was)).join()).not.toContain('m3');
  });
  it('goes from an item that still waits, whose older words stay', () => {
    const two = { ...before, messages: [said('m0', 5, 'And the pump?'), his] } as unknown as OrgThread;
    expect(says(list(two))).toEqual(['m0,m2']);
    expect(says(withoutStanding(list(two), [{ thread: 'pond', s }], new Map()))).toEqual(['m0']);
  });
  it('is one again when it stands nowhere, on another thread, or with a picture', () => {
    for (const stood of [[], [{ thread: 'other', s }], [{ thread: 'pond', s: { ...s, pictures: true } }]]) expect(says(withoutStanding(list(waits), stood, new Map()))).toEqual(['m2', 'm1']);
  });
  it('the option he picked has its item with the news that comes next, and none while the decision shows it', () => {
    const asks = thread('gate', [], { state: 'needs', needsAt: ago(9), askId: 'ask-1', ask: 'Oak or steel?', opener: { by: 'agent', text: 'A gate is due.', at: ago(90) } });
    const was = new Map<string, Conversation>();
    withAnswered(list(asks), was, [asks], () => true, () => true);
    const picked = { ...said('p1', 2, 'Oak'), via: 'option', readAt: ago(2) };
    const opener = { opener: (asks as unknown as { opener: unknown }).opener };
    const here = (t: OrgThread) => says(withoutStanding(withAnswered(list(t), was, [t], () => false, () => true), [], was));
    expect(here(thread('gate', [picked], opener)).join(), 'the decision shows what he picked').not.toContain('p1');
    expect(here(thread('gate', [picked, said('m9', 1, 'And a lock?')], opener)).join(), 'words he wrote after it show').toContain('m9');
    const came = list(thread('gate', [picked], { ...opener, reply: 'Oak is ordered.', replyAt: ago(1) }));
    const news = withPicks(came, () => false);
    expect(news.filter((c) => c.b?.text === 'Oak is ordered.').map((c) => c.b!.messages.map((m) => m.id))).toEqual([['p1']]);
    expect(says(news).filter((x) => x.includes('p1')), 'what he picked is said once').toEqual(['p1']);
    expect(withPicks(came, (id) => id.includes('p1')), 'one in front of him stays an item').toEqual(came);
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
  it('a question that comes while the first is still held is not taken as answered: what he writes then is never hidden as its answer', () => {
    const was = new Map<string, Conversation>();
    withAnswered(list(asks), was, [asks], () => true, () => true);
    const next = thread('th-1', [...(asks.messages as unknown as unknown[]), said('a1', 4, 'Friday')], { state: 'needs', needsAt: ago(3), askId: 'ask-2', ask: 'Which gate?' });
    const wrote = { ...next, messages: [...next.messages, said('c1', 1, 'Any news of the pond?')] } as unknown as OrgThread;
    const answers = (c: Conversation) => c.t.ask === 'Which day?';
    withAnswered(list(next), was, [next], answers, () => true);
    const shows = withoutStanding(withAnswered(list(wrote), was, [wrote], answers, () => true), [], was);
    expect(shows.flatMap((c) => c.b!.messages.map((m) => m.id))).toContain('c1');
  });
  const words = 'Please decide: does the order go today?', ASK = 'Does the order go today?';
  const asking = { ...reply('rp-0000000002', 30, words, 'ask'), ask: ASK };
  const picked = { ...asking, acted: { at: ago(2), how: 'choice' } };
  /** The list as the page makes it: `steps`, what the thread keeps under his message each time the server serves it, the first with the question open. `slot`: what the message's one answer is (default the last). */
  const walk = (steps: ReadonlyArray<ReadonlyArray<{ id: string; at: string; text: string; acted?: unknown }>>, slot = (l: ReadonlyArray<{ at: string; text: string }>) => l[l.length - 1]!) => {
    const was = new Map<string, Conversation>(), beside = new Set<string>();
    return steps.map((replies, i) => {
      const last = slot(replies), open = i === 0;
      const status5 = { thread: open ? 'decide' : 'read', messages: Object.fromEntries(replies.map((x) => [x.id, x.acted ? 'acknowledged' : x.text === words ? 'decide' : 'read'])), boxes: {} };
      const t = thread('order', [{ ...asked('tm-9', 90, 'So many orders, put them together', [...replies]), answer: { text: last.text, at: last.at, part: true }, ...(replies.every((x) => x.acted) ? { readAt: ago(2) } : {}) }],
        open ? { state: 'needs', needsAt: ago(30), askId: 'ask-9', ask: ASK, reply: words, replyAt: ago(30), status5 } : { state: 'working', status5 });
      const items = byConversation([t], NONE, NOW, { ...FACTS, once: true, status: true, decision: (x) => ({ stored: x, decides: open }) });
      return withAnswered(items, was, [t], () => open, () => true, beside);
    });
  };
  /** What stands beside the decision, as the page draws it: less what the picture of the one he answered says already (beside-decided.ts). `unread`: it has an Acknowledge. */
  const stays = (l: readonly Conversation[]) => saidIn(l).flatMap(({ c, b }) => {
    const drawn = (c.past ? besideDecided(b, [{ box: c.b!, row: c.t, parts: {} }], c.t) : [b]).filter((x) => x.text);
    return drawn.length ? [{ id: c.id, texts: drawn.flatMap((x) => [...(x.more ?? []).map((r) => r.text), x.text]), unread: drawn.some((x) => !!x.ack) }] : [];
  });
  it('an answer beside it that he has not read stays where it is, unread, once he has picked and the next reply came', () => {
    const van = reply('rp-0000000003', 10, 'The van is full.');
    const [before, after, next] = walk([[asking, van], [picked, van], [picked, van, reply('rp-0000000004', 1, 'It goes at noon.')]], (l) => (l.length > 2 ? l[2]! : l[0]!));
    expect(stays(before!)).toEqual([{ id: '/order/tm-9', texts: ['The van is full.'], unread: true }]);
    expect(stays(after!)).toEqual(stays(before!));
    expect(stays(next!)).toEqual([{ id: '/order/tm-9', texts: ['The van is full.', 'It goes at noon.'], unread: true }]);
    expect([before!, after!, next!].map((l) => l.map((c) => [c.id, c.read])), 'one item, his to read all the while').toEqual([[['/order/tm-9', false]], [['/order/tm-9', false]], [['/order/tm-9', false]]]);
    expect(decision(next!).map((c) => c.id), 'and the decision is once where he answered it').toEqual(['/order/tm-9']);
  });
  it('the reply that comes under the words the decision stood on is in that item, unread', () => {
    const [, after, next] = walk([[asking], [picked], [picked, reply('rp-0000000004', 1, 'It goes at noon.')]]);
    expect(stays(after!), 'the question is said on the decision alone').toEqual([]);
    expect(stays(next!)).toEqual([{ id: '/order/tm-9', texts: ['It goes at noon.'], unread: true }]);
    expect(next!.map((c) => [c.id, c.b!.kind, c.read]), 'one item').toEqual([['/order/tm-9', 'decision', false]]);
  });
  it('his words with no answer under them are on the decision alone, and are one line by their own name once it goes', () => {
    const was = new Map<string, Conversation>(), beside = new Set<string>();
    const open = thread('order', [{ ...asked('tm-9', 90, 'So many orders, put them together', [asking]), answer: { text: words, at: ago(30), part: true } }], { state: 'needs', needsAt: ago(30), askId: 'ask-9', ask: ASK, reply: words, replyAt: ago(30) });
    const wrote = thread('order', [said('tm-9', 90, 'So many orders, put them together')], { state: 'working' });
    const made = (t: OrgThread, decides: boolean) => byConversation([t], NONE, NOW, { ...FACTS, once: true, decision: (x) => ({ stored: x, decides }) });
    withAnswered(made(open, true), was, [open], () => true, () => true, beside);
    expect(withAnswered(made(wrote, false), was, [wrote], () => false, () => true, beside).map((c) => [c.id, c.b?.kind])).toEqual([['/order/tm-9', 'decision']]);
    expect(withAnswered(made(wrote, false), was, [wrote], () => false, () => false, beside).map((c) => c.id)).toEqual(['/order/tm-9']);
  });
  it('a read answer beside it does not take the question in once he picked', () => {
    const first = { ...reply('rp-0000000001', 80, 'Six orders became two.'), acted: { at: ago(70), how: 'ack' } };
    const [before, after] = walk([[first, asking], [first, picked]]);
    const says = (l: readonly Conversation[]) => stays(l).map((c) => [c.id, c.texts]);
    expect(says(before!)).toEqual([['/order/tm-9', ['Six orders became two.']]]);
    expect(says(after!)).toEqual(says(before!));
  });
  it('a Reply begun in it is kept by the same key beside the decision, after it and on the next visit', () => {
    const van = reply('rp-0000000003', 10, 'The van is full.');
    const lists = walk([[asking, van], [picked, van]], (l) => l[0]!);
    const t = thread('order', [asked('tm-9', 90, 'So many orders, put them together', [picked, van])], { state: 'working' });
    const again = byConversation([t], NONE, NOW, { ...FACTS, once: true });
    expect([...lists, again].map((l) => saidIn(l).map(({ b }) => b.key))).toEqual([['tm-9'], ['tm-9'], ['tm-9']]);
  });
  it('a decision he made before stays under his words when he answers the next one', () => {
    const old = { ...reply('rp-0000000001', 80, 'The red one is free.', 'ask'), ask: 'Which van do we take?', options: ['Red', 'Blue'], acted: { at: ago(70), how: 'choice' } };
    const [before, after] = walk([[old, asking], [old, picked]]);
    expect(stays(before!).map((c) => c.texts)).toEqual([['The red one is free.']]);
    expect(stays(after!).map((c) => [c.id, c.texts])).toEqual(stays(before!).map((c) => [c.id, c.texts]));
  });
  it('an earlier answer that names the question, not read yet, stays once he picked', () => {
    const early = reply('rp-0000000001', 80, `Six orders became two, and the baker is short of flour. ${ASK} I will ask Ann first.`);
    const [before, after] = walk([[early, asking], [early, picked]]);
    expect(stays(before!).map((c) => [c.texts, c.unread])).toEqual([[[early.text], true]]);
    expect(stays(after!)).toEqual(stays(before!));
  });
  it('what he wrote after his pick shows, on a thread whose messages keep no replies', () => {
    const was = new Map<string, Conversation>(), beside = new Set<string>();
    const first = { ...said('tm-9', 90, 'So many orders, put them together'), answer: { text: words, at: ago(30), part: true } };
    const open = thread('order', [first], { state: 'needs', needsAt: ago(30), askId: 'ask-9', ask: ASK, reply: words, replyAt: ago(30) });
    const next = thread('order', [said('tm-9', 90, 'So many orders, put them together'), said('p1', 3, 'Yes'), said('m10', 1, 'And tell Ann')], { state: 'working' });
    const list = (t: OrgThread, decides: boolean) => withAnswered(byConversation([t], NONE, NOW, { ...FACTS, once: true, decision: (x) => ({ stored: x, decides }) }), was, [t], () => decides, () => true, beside);
    list(open, true);
    const his = saidIn(list(next, false)).flatMap(({ b }) => b.messages.map((m) => m.text));
    expect(his.filter((x) => x === 'And tell Ann')).toHaveLength(1);
    expect(his.at(-1), 'after all he said before it').toBe('And tell Ann');
  });
  it('two questions answered in one visit are each said once, with the reply after them', () => {
    const was = new Map<string, Conversation>(), beside = new Set<string>();
    const second = { ...reply('rp-0000000005', 5, 'Does it go by van?', 'ask'), ask: 'Does it go by van?' };
    const at = (replies: unknown[], more: object) => {
      const now = replies[replies.length - 1] as { text: string; at: string };
      const t = thread('order', [{ ...asked('tm-9', 90, 'So many orders, put them together', replies), answer: { text: now.text, at: now.at, part: true } }], more);
      return withAnswered(byConversation([t], NONE, NOW, { ...FACTS, once: true, decision: (x) => ({ stored: x, decides: (more as { state: string }).state === 'needs' }) }), was, [t], () => true, () => true, beside);
    };
    at([asking], { state: 'needs', needsAt: ago(30), askId: 'ask-9', ask: ASK, reply: words, replyAt: ago(30) });
    at([picked, second], { state: 'needs', needsAt: ago(5), askId: 'ask-10', ask: 'Does it go by van?', reply: 'Does it go by van?', replyAt: ago(5) });
    const last = at([picked, { ...second, acted: { at: ago(1), how: 'choice' } }, reply('rp-0000000006', 1, 'Good.')], { state: 'working' });
    // The one he answered last is the item's decision; the one before it is a message of the Request, answered.
    expect(decision(last).map((c) => c.b!.text)).toEqual(['Does it go by van?']);
    expect(stays(last).flatMap((c) => c.texts)).toEqual([words, 'Good.']);
  });
  it('its name stays for the visit, so nothing moves as the decision goes', () => {
    const van = reply('rp-0000000003', 10, 'The van is full.'), was = new Map<string, Conversation>(), beside = new Set(['/order/tm-9']);
    const t = thread('order', [asked('tm-9', 90, 'So many orders, put them together', [picked, van])], { state: 'working' });
    expect(withAnswered(byConversation([t], NONE, NOW, { ...FACTS, once: true }), was, [t], () => false, () => false, beside).map((c) => c.id)).toEqual(['/order/tm-9/said']);
  });
  it('one he did not answer goes with its question', () => {
    const was = new Map<string, Conversation>();
    withAnswered(list(asks), was, [asks], () => false, () => true);
    expect(decision(withAnswered(list(past), was, [past], () => false, () => true))).toEqual([]);
  });
});
