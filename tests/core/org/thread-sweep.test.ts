/**
 * The sweep's pure rule (src/core/org/thread-sweep.ts, experiment threads_sweep): what is unseen on a
 * card and when it was written, which cards count and in which order, the split at the moment the
 * switch came on, the words of the head, and what one "Acknowledge all before" reads on a card.
 * Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead, type ViewMessage } from '../../../src/core/org/thread-view'
import { SWEEP_ID, ackBeforeLabel, olderAcks, olderWords, sweepCount, sweepUnseen, sweepWords, type SweepCard, type SweepThread } from '../../../src/core/org/thread-sweep'

/** threads_holding_ack came on long before every word below. */
const HOLDING_SINCE = '2026-11-01T00:00:00.000Z'
const NOW = Date.parse('2026-12-14T12:00:00.000Z')
/** The moment threads_sweep came on. */
const SINCE = '2026-12-14T08:00:00.000Z'
const OLD_Q = '2026-12-10T09:00:00.000Z'
const OLD_A = '2026-12-10T09:05:00.000Z'
const NEW_Q = '2026-12-14T09:00:00.000Z'
const NEW_A = '2026-12-14T09:05:00.000Z'

beforeAll(() => { setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => HOLDING_SINCE) })
afterAll(() => { setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined) })

type Msg = ViewMessage
const ask = (id: string, at: string, text: string, answer?: Msg['answer'], more: Partial<Msg> = {}): Msg => ({ id, at, text, via: 'chat', readsNothing: true, ...(answer ? { answer } : {}), ...more })
const part = (text: string, at: string, more: Partial<NonNullable<Msg['answer']>> = {}): NonNullable<Msg['answer']> => ({ text, at, part: true, ...more })
let seq = 0
function thread(state: string, messages: Msg[], more: Partial<SweepThread> = {}): SweepThread {
  seq++
  return { id: `th-0000000c${String(seq).padStart(4, '0')}`, title: 'The compost heap', state, messages, ...more } as SweepThread
}
const card = (t: SweepThread, group: SweepCard['group'], shown = true): SweepCard => ({ t, group, shown })

const oldAnswer = () => thread('answered', [ask('tm-00000000a001', OLD_Q, 'Is the compost ready to spread?', part('Not yet: two more weeks.', OLD_A))])
const newAnswer = () => thread('answered', [ask('tm-00000000a002', NEW_Q, 'Did the seeds arrive?', part('Yes, three packets of beans.', NEW_A))])
const readAnswer = () => thread('answered', [ask('tm-00000000a003', OLD_Q, 'Is the greenhouse heater on?', part('It is on, set to 12 degrees.', OLD_A), { readAt: OLD_A })])
const bothAnswers = () => thread('answered', [
  ask('tm-00000000a004', OLD_Q, 'Is the compost ready to spread?', part('Not yet: two more weeks.', OLD_A)),
  ask('tm-00000000a005', NEW_Q, 'And the leaf mould?', part('Ready now, bag it this week.', NEW_A)),
])
/** A card waiting on his decision whose question is its summary: nothing on it to acknowledge. */
const decision = () => thread('needs', [ask('tm-00000000a006', OLD_Q, 'Plan the greenhouse heater for winter')], { reply: 'Gas or electric for the greenhouse heater?', replyAt: OLD_A, replyIs: 'reply', needsAt: OLD_A } as Partial<SweepThread>)

/** When he could first see the newest words on a card he has not read. */
const unseenAt = (t: SweepThread, now: number) => sweepUnseen(t, now).map((u) => u.seen).sort().at(-1) ?? null

describe('what is unseen on a card, and since when', () => {
  it('names the experiment', () => { expect(SWEEP_ID).toBe('threads_sweep') })

  it('is the time of the newest unread answer, and null when every answer is read', () => {
    expect(unseenAt(oldAnswer(), NOW)).toBe(OLD_A)
    expect(unseenAt(bothAnswers(), NOW)).toBe(NEW_A)
    expect(unseenAt(readAnswer(), NOW)).toBeNull()
  })

  it('reads an answer from when he could first see it: one filed late counts from its filing', () => {
    const filed = '2026-12-14T10:00:00.000Z'
    const t = thread('answered', [ask('tm-00000000a010', OLD_Q, 'Is the compost ready to spread?', part('Not yet: two more weeks.', OLD_A, { filedAt: filed }))])
    expect(unseenAt(t, NOW)).toBe(filed)
    // What its Acknowledge names is still the answer's own time, as the card draws it.
    expect(sweepUnseen(t, NOW)).toEqual([{ id: 'tm-00000000a010', at: OLD_A, seen: filed }])
  })

  it('counts the node\'s unread first post and its unread update', () => {
    const posted = thread('answered', [], { opener: { text: 'The seed order is placed: beans, peas and chard.', at: OLD_A, from: 'node' } })
    expect(sweepUnseen(posted, NOW)).toEqual([{ id: 'opener', at: OLD_A, seen: OLD_A }])
    const updated = thread('answered', [ask('tm-00000000a011', OLD_Q, 'Is the greenhouse heater on?', part('It is on, set to 12 degrees.', OLD_A), { readAt: OLD_A })], { reply: 'The heater ran all night and held 12 degrees.', replyAt: NEW_A })
    expect(sweepUnseen(updated, NOW)).toEqual([{ id: 'description', at: NEW_A, seen: NEW_A }])
    expect(unseenAt(updated, NOW)).toBe(NEW_A)
  })

  it('holding words with words for him are unseen until read', () => {
    const held = thread('working', [ask('tm-00000000a012', NEW_Q, 'Can the heater run on the timer?', part('Checking the timer wiring with the electrician first; the old switch may not carry the load.', NEW_A, { interim: true }), { via: 'follow-up' })])
    expect(sweepUnseen(held, NOW)).toEqual([{ id: 'tm-00000000a012', at: NEW_A, seen: NEW_A }])
  })

  it('nothing on a closed card, and never the box of a decision', () => {
    expect(unseenAt({ ...oldAnswer(), closed: { by: 'human' } }, NOW)).toBeNull()
    expect(unseenAt(decision(), NOW)).toBeNull()
    // A decision card with an unread answer beside its question: that answer alone.
    const d = decision()
    const withAnswer = { ...d, messages: [...d.messages, ask('tm-00000000a013', NEW_Q, 'How much gas is left?', part('Half a bottle.', NEW_A))], needsAt: OLD_A } as SweepThread
    expect(sweepUnseen(withAnswer, NOW).map((u) => u.id)).toEqual(['tm-00000000a013'])
  })
})

describe('sweepCount', () => {
  it('keeps the drawn order, and splits at the moment the switch came on', () => {
    const a = newAnswer(), b = oldAnswer(), c = bothAnswers(), d = newAnswer()
    const out = sweepCount([card(a, 'read'), card(b, 'read'), card(c, 'read'), card(d, 'working')], SINCE, NOW)
    expect(out).toMatchObject({ recent: [a.id, c.id, d.id], older: [b.id], decisions: [] })
  })

  it('with no moment recorded everything counted is recent', () => {
    const a = oldAnswer(), b = newAnswer()
    expect(sweepCount([card(a, 'read'), card(b, 'read')], undefined, NOW)).toMatchObject({ recent: [a.id, b.id], older: [], decisions: [] })
  })

  it('the split is exact: words written at the moment are recent, a millisecond before it older', () => {
    const at = thread('answered', [ask('tm-00000000a020', OLD_Q, 'Is the compost ready to spread?', part('Not yet: two more weeks.', SINCE))])
    const before = thread('answered', [ask('tm-00000000a021', OLD_Q, 'Is the compost ready to spread?', part('Not yet: two more weeks.', '2026-12-14T07:59:59.999Z'))])
    expect(sweepCount([card(at, 'read'), card(before, 'read')], SINCE, NOW)).toMatchObject({ recent: [at.id], older: [before.id], decisions: [] })
    // A moment written in another zone is the same moment.
    expect(sweepCount([card(at, 'read'), card(before, 'read')], '2026-12-14T09:00:00.000+01:00', NOW)).toMatchObject({ recent: [at.id], older: [before.id], decisions: [] })
  })

  it('leaves out a card the server does not show him and a closed one', () => {
    const hidden = oldAnswer(), closed = { ...newAnswer(), closed: { by: 'human' } }, kept = newAnswer()
    expect(sweepCount([card(hidden, 'read', false), card(closed, 'done'), card(kept, 'read')], SINCE, NOW)).toMatchObject({ recent: [kept.id], older: [], decisions: [] })
  })

  it('a card in the results group always counts; outside it only with unseen words', () => {
    const inResults = readAnswer(), working = readAnswer(), waiting = oldAnswer()
    const out = sweepCount([card(inResults, 'read'), card(working, 'working'), card(waiting, 'waiting')], SINCE, NOW)
    // The results card has only its card's own Acknowledge: nothing to read by time, so it is recent.
    expect(out).toMatchObject({ recent: [inResults.id], older: [waiting.id], decisions: [] })
  })

  it('a decision is counted as one and as nothing else by the served status, whatever is unseen on the card', () => {
    const decide = (t: SweepThread): SweepThread => ({ ...t, status5: { thread: 'decide' } })
    const d3 = decision()
    const seen = decide(decision())
    const unseen = decide({ ...d3, messages: [...d3.messages, ask('tm-00000000a023', NEW_Q, 'How much gas is left?', part('Half a bottle.', NEW_A))] } as SweepThread)
    const old = decide({ ...decision(), messages: [ask('tm-00000000a024', OLD_Q, 'Is the flue swept?', part('Yes, last week.', OLD_A))] } as SweepThread)
    const toRead = { ...newAnswer(), status5: { thread: 'read' } } as SweepThread
    const hidden = decide(decision()), closed = { ...decide(decision()), closed: { at: NEW_A } } as SweepThread
    const out = sweepCount([card(unseen, 'needs'), card(toRead, 'needs'), card(seen, 'needs'), card(old, 'needs'), card(hidden, 'needs', false), card(closed, 'done')], SINCE, NOW)
    // Every open decision is named from the start, in drawn order; its unseen words count it nowhere else.
    expect(out).toMatchObject({ recent: [toRead.id], older: [], decisions: [unseen.id, seen.id, old.id] })
  })

  it('the class: for every group and every unseen state, the decisions are exactly the shown, open cards served as to decide', () => {
    const groups: Array<SweepCard['group']> = ['needs', 'read', 'working', 'waiting', 'known', 'done']
    const bodies = [decision, newAnswer, oldAnswer, readAnswer]
    const cards: SweepCard[] = []
    for (const g of groups) for (const body of bodies) for (const s of ['decide', 'read', 'wip', 'wait', 'done']) for (const shown of [true, false]) {
      cards.push(card({ ...body(), status5: { thread: s } } as SweepThread, g, shown))
    }
    const out = sweepCount(cards, SINCE, NOW)
    expect(out.decisions).toEqual(cards.filter((c) => c.shown && c.t.status5?.thread === 'decide').map((c) => c.t.id))
    // Each card is in one number (2026-12-23: 6 decisions open and 24 to acknowledge over 28 cards).
    expect(out.decisions.some((id) => out.recent.includes(id) || out.older.includes(id))).toBe(false)
  })

  it('no served status (an older server): a card in Needs you he has seen is a decision, never counted; with unseen words beside it, it counts', () => {
    const d1 = decision(), d2 = decision()
    const d3 = decision()
    const unseen = { ...d3, messages: [...d3.messages, ask('tm-00000000a022', NEW_Q, 'How much gas is left?', part('Half a bottle.', NEW_A))] } as SweepThread
    const out = sweepCount([card(d1, 'needs'), card(unseen, 'needs'), card(d2, 'needs')], SINCE, NOW)
    // The decisions are named in the order drawn: the page lands on them by its decisions key.
    expect(out).toMatchObject({ recent: [unseen.id], older: [], decisions: [d1.id, d2.id] })
  })

  it('the cards that still need him are the cards of the three lists, each in one of them, in drawn order: the head\'s one number is their sum', () => {
    const groups: Array<SweepCard['group']> = ['needs', 'read', 'working', 'waiting', 'known', 'done']
    const bodies = [decision, newAnswer, oldAnswer, readAnswer]
    const cards: SweepCard[] = []
    for (const g of groups) for (const body of bodies) for (const s of ['decide', 'read', 'wip', 'wait', 'done', undefined]) for (const shown of [true, false]) {
      cards.push(card({ ...body(), ...(s ? { status5: { thread: s } } : {}) } as SweepThread, g, shown))
    }
    const out = sweepCount(cards, SINCE, NOW)
    const parts = new Set([...out.decisions, ...out.recent, ...out.older])
    expect(out.needs).toEqual(cards.filter((c) => parts.has(c.t.id)).map((c) => c.t.id))
    // A thread served as seen or finished (done), at work (wip) or handed on or snoozed (wait) counts only by what the bar itself counts on it.
    for (const c of cards) if (['done', 'wip', 'wait'].includes(c.t.status5?.thread ?? '') && !parts.has(c.t.id)) expect(out.needs).not.toContain(c.t.id)
    expect(new Set(out.needs).size).toBe(out.needs.length)
    // The bar says that number, and "All seen" only when it is none.
    expect(sweepWords(out.needs.length)).toEqual({ key: `${out.needs.length} need you`, said: null })
    expect(out.needs.length).toBe(out.decisions.length + out.recent.length + out.older.length)
    // Nothing he cannot see, and nothing closed.
    for (const c of cards) if (!c.shown || c.t.closed) expect(out.needs).not.toContain(c.t.id)
    // The moment the switch came on moves cards between recent and older, never in or out of the number.
    expect(sweepCount(cards, undefined, NOW).needs).toEqual(out.needs)
  })

  it('a thread drawn twice (its Watching copy) counts once, at its first place', () => {
    const a = newAnswer(), b = newAnswer()
    expect(sweepCount([card(a, 'read'), card(b, 'read'), card(a, 'read')], SINCE, NOW).recent).toEqual([a.id, b.id])
  })
})

describe('sweepWords', () => {
  it('a part of the list says how many the whole has, and never "All seen" while the rest needs him', () => {
    expect(sweepWords(13, 43)).toEqual({ key: '13 of 43 need you', said: null });
    expect(sweepWords(0, 44)).toEqual({ key: null, said: '0 of 44 need you', part: true });
    expect(sweepWords(4, 4)).toEqual({ key: '4 need you', said: null });
    expect(sweepWords(0, 0)).toEqual({ key: null, said: 'All seen' });
  });
  it('one number, to read or to decide alike; "All seen" only when none is left', () => {
    expect(sweepWords(16)).toEqual({ key: '16 need you', said: null })
    expect(sweepWords(1)).toEqual({ key: '1 needs you', said: null })
    expect(sweepWords(0)).toEqual({ key: null, said: 'All seen' })
  })
  it('a card with a decision open and an answer not read beside it never reads "All seen" (2026-12-24: it said "1 decision open, All seen")', () => {
    const d = decision()
    const both = { ...d, status5: { thread: 'decide' }, messages: [...d.messages, ask('tm-00000000a040', NEW_Q, 'How much gas is left?', part('Half a bottle.', NEW_A))] } as SweepThread
    for (const since of [SINCE, undefined]) expect(sweepWords(sweepCount([card(both, 'needs')], since, NOW).needs.length)).toEqual({ key: '1 needs you', said: null })
    // An answer from before the switch counts too, the only thing left on the page.
    expect(sweepWords(sweepCount([card(oldAnswer(), 'needs')], SINCE, NOW).needs.length)).toEqual({ key: '1 needs you', said: null })
  })
  it('the older line and its key', () => {
    expect(olderWords(18)).toBe('18 older cards not marked')
    expect(olderWords(1)).toBe('1 older card not marked')
    expect(ackBeforeLabel('Dec 14')).toBe('Acknowledge all before Dec 14')
  })
})

describe('olderAcks', () => {
  it('names every unseen entry of a card whose words are all from before the moment, as its Acknowledge sends them', () => {
    expect(olderAcks(oldAnswer(), SINCE, NOW)).toEqual([{ id: 'tm-00000000a001', at: OLD_A }])
    const two = thread('answered', [
      ask('tm-00000000a030', OLD_Q, 'Is the compost ready to spread?', part('Not yet: two more weeks.', OLD_A)),
      ask('tm-00000000a031', '2026-12-11T09:00:00.000Z', 'And the leaf mould?', part('Ready now, bag it this week.', '2026-12-11T09:05:00.000Z')),
    ])
    expect(olderAcks(two, SINCE, NOW)).toEqual([{ id: 'tm-00000000a030', at: OLD_A }, { id: 'tm-00000000a031', at: '2026-12-11T09:05:00.000Z' }])
  })

  it('names nothing on a card with any unseen words from the moment on: that card is recent', () => {
    expect(olderAcks(newAnswer(), SINCE, NOW)).toEqual([])
    expect(olderAcks(bothAnswers(), SINCE, NOW)).toEqual([])
    const at = thread('answered', [ask('tm-00000000a032', OLD_Q, 'Is the compost ready to spread?', part('Not yet: two more weeks.', SINCE))])
    expect(olderAcks(at, SINCE, NOW)).toEqual([])
    // Dated before the moment but filed after it: he could not see it before.
    const late = thread('answered', [ask('tm-00000000a033', OLD_Q, 'Is the compost ready to spread?', part('Not yet: two more weeks.', OLD_A, { filedAt: NEW_A }))])
    expect(olderAcks(late, SINCE, NOW)).toEqual([])
  })

  it('names nothing on a read card, a closed one, or a decision', () => {
    expect(olderAcks(readAnswer(), SINCE, NOW)).toEqual([])
    expect(olderAcks({ ...oldAnswer(), closed: { by: 'human' } }, SINCE, NOW)).toEqual([])
    expect(olderAcks(decision(), SINCE, NOW)).toEqual([])
  })

  it('is exactly the cards sweepCount calls older', () => {
    const all = [oldAnswer(), newAnswer(), bothAnswers(), readAnswer(), decision()]
    const older = sweepCount(all.map((t) => card(t, t.state === 'needs' ? 'needs' : 'read')), SINCE, NOW).older
    expect(all.filter((t) => olderAcks(t, SINCE, NOW).length > 0).map((t) => t.id)).toEqual(older)
  })
})
