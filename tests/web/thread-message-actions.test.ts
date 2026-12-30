/**
 * His Snooze of one message of a card (threads_keys_below; web/src/components/org/conversation-status.ts
 * boxSnoozeOf, thread-card-box-menu.tsx): which boxes offer it and the stored replies it names, every kind of box
 * and status placed; drawn at once and over by the page's clock (thread-drawn-now.ts optimistic, waitsEnded), the
 * thread's own status with it and no other message's; said at once on a card held by another press of his
 * (withSnoozesOf). Every status here is the server's rule (status5Of). Invented garden data.
 */
import { describe, expect, it } from 'vitest';
import { cardView } from '@open-walnut/thread-view';
import { MESSAGE_STATUSES5, status5Of, type MessageStatus5, type Status5, type Status5Thread } from '../../src/core/org/thread-status5';
import { itemsRefusal } from '../../src/core/org/thread-message-fields';
import type { OrgThread, OrgThreadPatch } from '../../web/src/api/org-threads';
import { BOX_KINDS, boxesOfCard, type CardBox } from '../../web/src/components/org/thread-card-boxes-model';
import { boxMenuItems } from '../../web/src/components/org/thread-card-box-menu';
import { optimistic, waitsEnded } from '../../web/src/components/org/thread-drawn-now';
import { boxSnoozeOf, cardBoxStatus, conversationsOf, withSnoozesOf } from '../../web/src/components/org/conversation-status';
import type { Stay } from '../../web/src/components/org/ack-stay';
import { greyedLive } from '../../web/src/components/org/ack-stay-draw';
import { oneAnswerOnce } from '../../web/src/components/org/request-one-answer';
import { readEnded, readGoesOut, type ReadsInFlight } from '../../web/src/components/org/reads-in-flight';
import { ackAnswersPatch } from '../../web/src/components/org/thread-card-ack';

const NOW = Date.now();
const at = (min: number) => new Date(NOW + min * 60_000).toISOString();
type Row = OrgThread & { status5?: Status5 };
const served = (t: Record<string, unknown>, now = NOW): Row => ({ ...t, status5: status5Of(t as unknown as Status5Thread, now) }) as unknown as Row;
const reply = (id: string, min: number, text: string, more: Record<string, unknown> = {}) => ({ name: 'A1', id, at: at(min), filedAt: at(min), kind: 'answer', text, from: 'answer', ...more });
/** A thread with one message of his the node answered, unless `more` says otherwise. */
const thread = (more: Record<string, unknown> = {}, r: Record<string, unknown> = {}) => ({
  id: 'th-00000000a001', title: 'Tulip bed', state: 'answered', createdAt: at(-60), updatedAt: at(-20),
  messages: [{ id: 'tm-00000000a001', at: at(-30), text: 'How deep do the bulbs go?', via: 'chat', req: 1, round: 'A', answer: { at: at(-20), text: 'Three times their height.' }, replies: [reply('rp-a00000000001', -20, 'Three times their height.', r)] }],
  ...more,
});
/** A thread the node opened: its first post, with the copy of it the store keeps among its replies. */
const OPENED = { messages: [], opener: { id: 'rp-a00000000002', from: 'node', at: at(-50), text: 'The plot plan is ready.', req: 1, round: 'A', replies: [{ name: 'A1', at: at(-50), filedAt: at(-50), kind: 'update', text: 'The plot plan is ready.', from: 'opener' }] } };
type Boxes = ReturnType<typeof boxesOfCard>;
const boxesOf = (t: Row, decision = false): Boxes => boxesOfCard(t, cardView(t, new Set(), { reply: true }), new Set(), decision, NOW);
const lines = (b: Boxes) => [...(b.decision ? [{ b: b.decision, earlier: false }] : []), ...b.open.map((x) => ({ b: x, earlier: false })), ...b.earlier.map((x) => ({ b: x, earlier: true }))];
/** What the box with `words` (or of `kind`) says and what its Snooze names. */
const said = (t: Row, pick: (b: CardBox) => boolean, decision = false) => {
  const boxes = boxesOf(t, decision);
  const x = lines(boxes).find((l) => pick(l.b as CardBox))!;
  expect(x, 'the box').toBeTruthy();
  const c = conversationsOf(t)!;
  return { says: cardBoxStatus(c, boxes, x.b, { earlier: x.earlier, below: true }), snooze: boxSnoozeOf(c, boxes, [x]) };
};
/** The stored messages a Snooze names. */
const ids = (s: ReturnType<typeof boxSnoozeOf>) => s?.items.map((x) => x.id) ?? null;
const answer = (b: CardBox) => b.kind === 'answer';
const A1 = 'rp-a00000000001';
const put = (id: string) => ({ snooze_replies: [{ id, for: '10m' as const }] });
const back = (id: string) => ({ snooze_replies: [{ id, for: null }] });

describe('which messages offer it', () => {
  const WAITING = { id: 'tm-00000000a001', at: at(-30), text: 'How deep?', via: 'chat', req: 1, round: 'A' };
  const CASES: Record<(typeof BOX_KINDS)[number], () => { t: Row; decision?: boolean; ids: string[] | null }> = {
    answer: () => ({ t: served(thread()), ids: [A1] }),
    // Holding words are never for him, his own words with no answer neither.
    holding: () => ({ t: served(thread({ state: 'working', messages: [{ ...WAITING, answer: { at: at(-20), text: 'Looking.', interim: true }, replies: [reply(A1, -20, 'Looking.', { kind: 'working' })] }] })), ids: null }),
    waiting: () => ({ t: served(thread({ state: 'working', messages: [{ ...WAITING, replies: [] }] })), ids: null }),
    // His question answered and read, then news of the node's own.
    update: () => ({ t: served(thread({ reply: 'The bed is dug.', replyAt: at(-5), messages: [{ ...thread().messages[0], readAt: at(-10), answer: { at: at(-20), text: 'Three times their height.' }, replies: [reply(A1, -20, 'Three times their height.', { acted: { at: at(-10), how: 'ack' } }), reply('rp-a00000000003', -5, 'The bed is dug.', { name: 'A2', from: 'summary', kind: 'update' })] }] })), ids: ['rp-a00000000003'] }),
    opener: () => ({ t: served(thread(OPENED)), ids: ['rp-a00000000002'] }),
    // A decision can be snoozed too, so that it can be made later.
    decision: () => ({
      t: served(thread({ state: 'needs', askId: 'ask-1', needsAt: at(-10), options: [{ label: 'March' }, { label: 'October' }], messages: [{ ...thread().messages[0], readAt: at(-15), replies: [reply(A1, -20, 'Three times their height.', { acted: { at: at(-15), how: 'ack' } }), reply('rp-a00000000004', -10, 'When do we plant?', { name: 'A2', kind: 'ask', from: 'ask', ask: 'When do we plant?', askId: 'ask-1', options: ['March', 'October'] })] }] })),
      decision: true, ids: ['rp-a00000000004'],
    }),
  };
  it.each(BOX_KINDS)('a box of kind %s', (kind) => {
    const { t, decision, ids: want } = CASES[kind]();
    expect(ids(said(t, (b) => b.kind === kind, decision).snooze)).toEqual(want);
  });

  const STORED: Record<MessageStatus5, Record<string, unknown>> = { decide: {}, read: {}, wait: { snoozed: { until: at(10), at: at(0), by: 'human' } }, acknowledged: { acted: { at: at(-10), how: 'ack' } } };
  const WANT: Record<MessageStatus5, boolean | null> = { decide: null, read: false, wait: true, acknowledged: null };
  it.each(MESSAGE_STATUSES5.filter((s) => s !== 'decide'))('an answer that is %s', (s) => {
    const t = served(thread(s === 'acknowledged' ? { messages: [{ ...thread().messages[0], readAt: at(-10), replies: [reply(A1, -20, 'Three times their height.', STORED[s])] }] } : {}, STORED[s]));
    const got = said(t, answer);
    expect(got.says?.status).toBe(s);
    expect(got.snooze?.waits ?? null).toBe(WANT[s]);
  });

  it('the box that shows an answer names that reply alone, also when an older one had the same words', () => {
    const one = (n: number, min: number, words: string) => ({ id: `tm-00000000a01${n}`, at: at(-50 + n), text: `Is bed ${n} dug?`, via: 'chat', req: n, round: 'A', answer: { at: at(min), text: words }, replies: [reply(`rp-a0000000001${n}`, min, words)] });
    const card = (a: string, b: string) => served(thread({ messages: [one(1, -40, a), one(2, -20, b)] }));
    const each = (row: Row) => { const own = boxesOf(row); return own.open.map((b) => ids(boxSnoozeOf(conversationsOf(row)!, own, [{ b, earlier: false }]))); };
    expect(each(card('Done.', 'Done.')).pop()).toEqual(['rp-a00000000012']);
    const t = card('Done.', 'Dug and raked.');
    expect(each(t)).toEqual([['rp-a00000000011'], ['rp-a00000000012']]);
    // A Request over both is one card with one Acknowledge: its Snooze names both, then only the one left.
    const run = (row: Row) => { const own = boxesOf(row); return ids(boxSnoozeOf(conversationsOf(row)!, own, own.open.map((b) => ({ b, earlier: false })))); };
    expect(run(t)).toEqual(['rp-a00000000011', 'rp-a00000000012']);
    expect(run(optimistic(t, put('rp-a00000000011')) as Row)).toEqual(['rp-a00000000012']);
  });

  it('one answer filed under two of his questions is one message: both places it is stored', () => {
    const one = (n: number) => ({ id: `tm-00000000a02${n}`, at: at(-50 + n), text: `Which bed, part ${n}?`, via: 'chat', req: n, round: 'A', answer: { at: at(-20), text: 'The south bed.' }, replies: [reply(`rp-a0000000002${n}`, -20, 'The south bed.')] });
    const t = served(thread({ messages: [one(1), one(2)] }));
    const boxes = oneAnswerOnce(boxesOf(t) as never) as unknown as Boxes;
    const whole = boxes.open.find((b) => b.ack)!;
    expect(ids(boxSnoozeOf(conversationsOf(t)!, boxes, [{ b: whole, earlier: false }]))?.sort()).toEqual(['rp-a00000000021', 'rp-a00000000022']);
  });

  it('a reply stored before ids has none, and neither has a thread served no status (the switch off)', () => {
    expect(said(served(thread({}, { id: undefined })), answer).snooze).toBeNull();
    const { status5: _off, ...t } = served(thread());
    expect(said(t as Row, answer).snooze).toBeNull();
    expect(boxMenuItems(null)).toEqual([]);
  });
});

describe('his press', () => {
  const two = () => served(thread({ messages: [thread().messages[0], { id: 'tm-00000000a002', at: at(-28), text: 'Which bed?', via: 'chat', req: 2, round: 'A', answer: { at: at(-19), text: 'The south one.' }, replies: [reply('rp-a00000000005', -19, 'The south one.')] }] }));

  it('drawn at once: the message waits with its time, and End snooze takes it back', () => {
    const t = served(thread());
    const away = optimistic(t, put(A1)) as Row;
    const m = said(away, answer);
    expect(m.says?.status).toBe('wait');
    // Ten minutes from the press, which is inside this test's own run.
    expect(Date.parse(m.says!.until!)).toBeGreaterThanOrEqual(NOW + 10 * 60_000);
    expect(m.snooze).toMatchObject({ items: [{ id: A1 }], waits: true });
    const again = optimistic(away, back(A1)) as Row;
    expect(said(again, answer).says).toEqual({ status: 'read' });
    expect(again.status5!.thread).toBe('read');
  });

  it('no other message changes, and the thread says the most urgent of the rest', () => {
    const t = two();
    const away = optimistic(t, put(A1)) as Row;
    expect(away.status5!.messages).toEqual({ ...t.status5!.messages, [A1]: 'wait' });
    expect(away.status5!.thread).toBe('read');
    expect(away.updatedAt, 'no news: it keeps its place in the list').toBe(t.updatedAt);
  });

  it('its first post is put aside on the post itself', () => {
    const away = optimistic(served(thread(OPENED)), put('rp-a00000000002')) as Row;
    expect(said(away, (b) => b.kind === 'opener').says).toMatchObject({ status: 'wait', until: expect.any(String) });
  });

  it('comes back by the page\'s clock when its time passed, whatever the served status still says', () => {
    const t = served(thread({}, { snoozed: { until: at(10), at: at(0), by: 'human' } }));
    expect(said(t, answer).says).toEqual({ status: 'wait', until: at(10) });
    // Who works now is the server's to say: a thread it called Wait is never judged again while the message waits.
    const rows = [{ ...t, status5: { ...t.status5!, thread: 'wait' } }] as unknown as OrgThread[];
    expect(waitsEnded(rows, NOW + 9 * 60_000), 'still waiting: the very same rows').toBe(rows);
    const [over] = waitsEnded(rows, NOW + 11 * 60_000) as Row[];
    expect(said(over!, answer).says).toEqual({ status: 'read' });
    expect(over!.status5!.thread).toBe('read');
  });

  it('on a card held as at another press of his, it is said at once, and nothing else is', () => {
    const t = two();
    const held = conversationsOf(t)!;
    const acked = { ...t.messages[1]!, replies: [reply('rp-a00000000005', -19, 'The south one.', { acted: { at: at(0), how: 'ack' } })] };
    const now = optimistic(served({ ...t, messages: [t.messages[0]!, acked] } as never), put(A1)) as Row;
    const drawn = withSnoozesOf(held, conversationsOf(now))!;
    expect(drawn.of!.status5.messages).toEqual({ ...t.status5!.messages, [A1]: 'wait' });
    const boxes = boxesOf(t);
    expect(cardBoxStatus(drawn, boxes, boxes.open[0]!, { earlier: false, below: true })).toEqual({ status: 'wait', until: expect.any(String) });
    // Taken back under the same hold.
    expect(withSnoozesOf(conversationsOf(now), held)!.of!.status5.messages[A1]).toBe('read');
    expect(withSnoozesOf(held, conversationsOf(two())), 'nothing put aside: the held one itself').toBe(held);
  });

  it('on a held card the picture says when each message comes back as it is now, put aside again too', () => {
    const away = (min: number) => served({ ...two(), messages: two().messages.map((m, i) => (i ? m : { ...m, replies: m.replies!.map((r) => ({ ...r, snoozed: { until: at(min), at: at(0), by: 'human' } })) })) } as never) as Row;
    // The card as at his press, drawn from the row as it is now.
    const drawnAt = (press: Row, now: Row) => greyedLive({ ...now, closed: true } as unknown as OrgThread, { row: press } as unknown as Stay) as Row;
    const first = (press: Row, now: Row, t = drawnAt(press, now)) => cardBoxStatus(withSnoozesOf(conversationsOf(press)!, conversationsOf(t))!, boxesOf(t), boxesOf(t).open[0]!, { earlier: false, below: true });
    expect(first(two(), away(10)), 'drawn as at his press, before any snooze').toEqual({ status: 'wait', until: at(10) });
    expect(first(away(5), away(10)), 'and put aside again').toEqual({ status: 'wait', until: at(10) });
  });

  it('names each message with its words as drawn, which the server holds the press to', () => {
    expect(said(served(thread()), answer).snooze!.items).toEqual([{ id: A1, words: 'Three times their height.' }]);
    expect(said(served(thread(OPENED)), (b) => b.kind === 'opener').snooze!.items).toEqual([{ id: 'rp-a00000000002', words: 'The plot plan is ready.' }]);
    const stored = (words: string) => [thread({}, { text: words })] as unknown as Parameters<typeof itemsRefusal>[0];
    const stamps = { thread: 'th-00000000a001', by: 'human' as const, replies: [{ id: A1, words: 'Three times their height.', snooze: { until: at(10) } }] };
    expect(itemsRefusal(stored('Three times their height.'), stamps)).toBeNull();
    expect(itemsRefusal(stored('Three times their height. Not the red ones: those go deeper.'), stamps)).toMatchObject({ status: 409, code: 'thread_changed' });
    // His End snooze, and a caller that names no words, are held to nothing.
    expect(itemsRefusal(stored('Other words.'), { ...stamps, replies: [{ id: A1, snooze: null }] })).toBeNull();
  });

  it('a decision put aside waits with its choices, comes back, and its answer ends it', () => {
    const ask = (more: Record<string, unknown> = {}, r: Record<string, unknown> = {}) => served(thread({ state: 'needs', askId: 'ask-1', needsAt: at(-10), options: [{ label: 'March' }, { label: 'October' }], messages: [{ ...thread().messages[0], readAt: at(-15), replies: [reply(A1, -20, 'Three times their height.', { acted: { at: at(-15), how: 'ack' } }), reply('rp-a00000000004', -10, 'When do we plant?', { name: 'A2', kind: 'ask', from: 'ask', ask: 'When do we plant?', askId: 'ask-1', options: ['March', 'October'], ...r })] }], ...more }));
    const on = (t: Row) => said(t, (b) => b.kind === 'decision', true);
    expect(on(ask())).toMatchObject({ says: { status: 'decide' }, snooze: { waits: false } });
    const away = optimistic(ask(), put('rp-a00000000004')) as Row;
    expect(on(away)).toMatchObject({ says: { status: 'wait', until: expect.any(String) }, snooze: { waits: true, items: [{ id: 'rp-a00000000004' }] } });
    expect([away.state, away.options?.length], 'its choices stay').toEqual(['needs', 2]);
    expect(on(optimistic(away, back('rp-a00000000004')) as Row).says).toEqual({ status: 'decide' });
    const answered = ask({ state: 'working' }, { snoozed: { until: at(10), at: at(0), by: 'human' }, acted: { at: at(0), how: 'choice' } });
    expect(answered.status5!.messages['rp-a00000000004']).toBe('acknowledged');
  });

  it('one put aside until a time he picked is drawn until that time at once', () => {
    const until = at(600), snoozed = (p: OrgThreadPatch) => ((optimistic(two(), p) as Row).messages as Array<{ replies?: Array<{ id?: string; snoozed?: { until: string } }> }>).flatMap((m) => m.replies ?? []).find((r) => r.id === A1)?.snoozed?.until;
    expect(snoozed({ snooze_replies: [{ id: A1, for: until }] })).toBe(until);
    expect(Date.parse(snoozed(put(A1))!) - Date.now()).toBeLessThanOrEqual(10 * 60_000);
  });

  it('two presses before the first is answered: both are drawn, and as each ends the other stays', () => {
    const t = two(), B = 'rp-a00000000005', reads: ReadsInFlight = new Map();
    const statuses = (p: OrgThreadPatch | null | undefined) => { const m = (optimistic(t, p!) as Row).status5!.messages; return [m[A1], m[B]]; };
    const first = put(A1), then = put(B);
    readGoesOut(reads, t.id, first);
    expect(statuses(readGoesOut(reads, t.id, then))).toEqual(['wait', 'wait']);
    expect(statuses(readEnded(reads, t.id, first)!.rest)).toEqual(['read', 'wait']);
    readEnded(reads, t.id, then);
    // The same message twice: his last word.
    readGoesOut(reads, t.id, first);
    expect(statuses(readGoesOut(reads, t.id, back(A1)))).toEqual(['read', 'read']);
    reads.clear();
    // An Acknowledge of the other one.
    readGoesOut(reads, t.id, first);
    const both = readGoesOut(reads, t.id, ackAnswersPatch([{ id: 'tm-00000000a002', at: at(-19) }]));
    const drawn = optimistic(t, both!) as Row;
    expect(drawn.status5!.messages[A1]).toBe('wait');
    expect(drawn.messages.find((m) => m.id === 'tm-00000000a002')!.readAt, 'and it is read').toBeTruthy();
  });

  it('the menu: Snooze 10 min, or End snooze', () => {
    const rows = (waits: boolean) => boxMenuItems(null, { waits, onSelect: () => {} }).map((x) => x.label);
    expect(rows(false)).toEqual(['Snooze 10 min']);
    expect(rows(true)).toEqual(['End snooze']);
  });

  it('the menu of the lighter card: longer than 10 minutes too, while it is not put aside', () => {
    const opened: string[] = [];
    const items = (waits: boolean) => boxMenuItems(null, { waits, onSelect: () => {}, later: () => {} }, null, null, () => opened.push('picker'));
    expect(items(false).map((x) => x.label)).toEqual(['Snooze 10 min', 'Snooze longer\u2026']);
    expect(items(true).map((x) => x.label)).toEqual(['End snooze']);
    items(false)[1]!.onSelect!();
    expect(opened).toEqual(['picker']);
  });
});
