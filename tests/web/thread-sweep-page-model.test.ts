/**
 * The page's side of the Threads sweep (web/src/components/org/thread-sweep-page-model.ts, experiment
 * threads_sweep): the cards in the order the list draws them, what a card his press holds counts as,
 * which counted cards are new in this visit, and the card the count key goes to next. The rule of
 * what is unseen is the shared one (tests/core/org/thread-sweep.test.ts). Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead, type ViewMessage } from '../../src/core/org/thread-view'
import { setReplyIsCard } from '../../src/core/org/reply-is-card-switch'
import { setReplyTag } from '../../src/core/org/reply-card-switch'
import { sweepWords } from '../../src/core/org/thread-sweep'
import { THREAD_GROUPS, type ThreadGroup } from '../../src/core/org/thread-groups'
import type { OrgThread } from '../../web/src/api/org-threads'
import {
  LINE_BACK_MS, NO_FRESH, OLDER_SCOPE_NOTE, OLDER_UNDO_MS, SWEEP_GROUP_ORDER, SWEEP_OPTION_KEYS, ackOlderKey, drawnSweepCards, failedPress, footKeys, freshCount, lineLeftFocus, nextSweepCard, olderCards, olderScopes, pageSweep, pickKeys, refusedWords, runCards, stepFresh, sweepDay, sweepKeyOf, sweepKeysArmed, sweepShownIn, undoneWords, SWEEP_SETTLE_MS,
  type SweepDrawn, type SweepHeld,
} from '../../web/src/components/org/thread-sweep-page-model'

const NOW = Date.parse('2026-12-14T12:00:00.000Z')
/** The moment threads_sweep came on. */
const SINCE = '2026-12-14T08:00:00.000Z'
const OLD_Q = '2026-12-10T09:00:00.000Z'
const OLD_A = '2026-12-10T09:05:00.000Z'
const NEW_Q = '2026-12-14T09:00:00.000Z'
const NEW_A = '2026-12-14T09:05:00.000Z'
const LATER_A = '2026-12-14T11:00:00.000Z'

beforeAll(() => { setReplyIsCard(true); setReplyTag(true); setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => '2026-11-01T00:00:00.000Z') })
afterAll(() => { setReplyIsCard(false); setReplyTag(false); setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined) })

type Msg = ViewMessage
const ask = (id: string, at: string, text: string, answer?: { text: string; at: string }, more: Partial<Msg> = {}): Msg => ({ id, at, text, via: 'chat', readsNothing: true, ...(answer ? { answer: { ...answer, part: true } } : {}), ...more })
const thread = (id: string, state: string, messages: Msg[], more: Record<string, unknown> = {}): OrgThread => ({ id, title: `Thread ${id}`, state, messages, createdAt: OLD_Q, updatedAt: NEW_A, ...more } as unknown as OrgThread)

/** One unread answer written after the switch came on. */
const fresh = (id: string, state = 'answered') => thread(id, state, [ask(`tm-${id}`, NEW_Q, 'Did the seeds arrive?', { text: 'Yes, three packets of beans.', at: NEW_A })])
/** One unread answer from before it. */
const old = (id: string, state = 'answered') => thread(id, state, [ask(`tm-${id}`, OLD_Q, 'Is the compost ready to spread?', { text: 'Not yet: two more weeks.', at: OLD_A })])
/** Its one answer read. */
const read = (id: string, state = 'answered') => thread(id, state, [ask(`tm-${id}`, OLD_Q, 'Is the greenhouse heater on?', { text: 'It is on, set to 12 degrees.', at: OLD_A }, { readAt: OLD_A })])
/** Waiting on his decision, nothing on it to acknowledge. */
const decision = (id: string) => thread(id, 'needs', [ask(`tm-${id}`, OLD_Q, 'Plan the greenhouse heater for winter')], { reply: 'Gas or electric for the greenhouse heater?', replyAt: OLD_A, replyIs: 'reply', needsAt: OLD_A })
/** Waiting on his decision, with one answer beside it he has not read (the decision's own box is never one to acknowledge). */
const asking = (id: string) => thread(id, 'needs', [
  ask(`tm-${id}`, OLD_Q, 'Plan the greenhouse heater for winter'),
  ask(`tm-${id}-b`, NEW_Q, 'Can the trailer reach the back gate?', { text: 'Yes, the lane is wide enough for the trailer.', at: NEW_A }),
], { reply: 'Gas or electric for the greenhouse heater?', replyAt: OLD_A, replyIs: 'reply', needsAt: OLD_A })

const groupsOf = (g: Partial<Record<ThreadGroup, OrgThread[]>>): Record<ThreadGroup, OrgThread[]> =>
  Object.fromEntries(THREAD_GROUPS.map((k) => [k, g[k] ?? []])) as Record<ThreadGroup, OrgThread[]>
const drawn = (g: Partial<Record<ThreadGroup, OrgThread[]>>, more: Partial<SweepDrawn> = {}): SweepDrawn => {
  const groups = groupsOf(g)
  return { groups, rows: Object.values(groups).flat(), held: () => null, shown: () => true, shared: new Set(), ...more }
}
const heldAs = (m: Record<string, SweepHeld>) => (id: string) => m[id] ?? null

describe('the cards in drawn order', () => {
  it('goes through the groups top to bottom as the list draws them, each in list order', () => {
    expect([...SWEEP_GROUP_ORDER]).toEqual(['needs', 'read', ...THREAD_GROUPS.filter((g) => g !== 'needs' && g !== 'read')])
    expect(new Set(SWEEP_GROUP_ORDER)).toEqual(new Set(THREAD_GROUPS))
    const d = drawn({ working: [fresh('w1'), fresh('w2')], needs: [asking('n1')], done: [fresh('d1')], read: [fresh('r1')] })
    expect(drawnSweepCards(d).cards.map((c) => c.t.id)).toEqual(['n1', 'r1', 'w1', 'w2', 'd1'])
    expect(pageSweep(d, SINCE, NOW).count.recent).toEqual(['n1', 'r1', 'w1', 'w2', 'd1'])
    expect(pageSweep(d, SINCE, NOW).order).toEqual(['n1', 'r1', 'w1', 'w2', 'd1'])
  })

  it('a thread drawn twice counts once, and a card in Pending triage never', () => {
    const twice = fresh('w1')
    const d = drawn({ working: [twice, fresh('w2')], waiting: [twice] }, { triage: new Set(['w2']) })
    expect(drawnSweepCards(d).cards.map((c) => c.t.id)).toEqual(['w1'])
    expect(pageSweep(d, SINCE, NOW).count.recent).toEqual(['w1'])
  })

  it('a card the server does not show him is not counted; a folded group\'s cards are', () => {
    const d = drawn({ archived: [fresh('a1'), fresh('a2')] }, { shown: (t) => t.id !== 'a2' })
    expect(pageSweep(d, SINCE, NOW).count.recent).toEqual(['a1'])
  })

  it('a node\'s own card reads the shared answers, a card of a task below none', () => {
    const below = { ...fresh('b1'), owner: { task_id: 'task-pump', title: 'The pump' } } as unknown as OrgThread
    const shared = new Set(['tm-x'])
    const { cards } = drawnSweepCards(drawn({ working: [fresh('w1'), below] }, { shared }))
    expect(cards.map((c) => c.shared)).toEqual([shared, undefined])
  })

  it('splits what is unseen at the moment the switch came on, and counts a seen decision as open', () => {
    const d = drawn({ needs: [decision('n1')], read: [old('r1'), fresh('r2')], working: [read('w1'), old('w2')] })
    const s = pageSweep(d, SINCE, NOW)
    expect(s.count).toMatchObject({ recent: ['r2'], older: ['r1', 'w2'], decisions: ['n1'] })
    // No moment known yet: everything unseen is recent.
    expect(pageSweep(d, undefined, NOW).count.recent).toEqual(['r1', 'r2', 'w2'])
  })
})

describe('decisions and results under one head (drawnGroups)', () => {
  it('each card is counted by what it is, in drawn order, and the decisions key goes from one decision to the next past the results', () => {
    const d = drawn({ needs: [read('r1'), decision('n1'), fresh('r2'), decision('n2'), old('r3')] })
    const s = pageSweep(d, SINCE, NOW)
    // r1 is a result with only its card's own Acknowledge: counted; a decision never is one.
    expect(s.count).toMatchObject({ recent: ['r1', 'r2'], older: ['r3'], decisions: ['n1', 'n2'] })
    expect(nextSweepCard(s, 'decisions', null)).toBe('n1')
    expect(nextSweepCard(s, 'decisions', 'n1')).toBe('n2')
    expect(nextSweepCard(s, 'decisions', 'n2')).toBe('n1')
  })

  it('a result he pressed there is no result to acknowledge any more; a decision he pressed is not open while it is greyed', () => {
    const d = drawn({ needs: [fresh('r1'), read('r2'), decision('n1')] }, { rows: [read('r1'), read('r2'), decision('n1')], held: heldAs({ r1: 'part', n1: 'whole' }) })
    expect(pageSweep(d, SINCE, NOW).count).toMatchObject({ recent: ['r2'], decisions: [] })
  })
})

describe('a card his press holds in place is counted by the node\'s own row', () => {
  it('reads the row as the server has it, not the card drawn as it stood', () => {
    // Drawn as at his press (still unread); the node's row has his Acknowledge on it.
    const stood = fresh('w1')
    const d = drawn({ working: [stood] }, { rows: [read('w1')], held: heldAs({ w1: 'part' }) })
    expect(pageSweep(d, SINCE, NOW).count.recent).toEqual([])
  })

  it('greyed whole, it has nothing left to acknowledge, even with words still unread on its row', () => {
    const d = drawn({ working: [fresh('w1'), fresh('w2')] }, { held: heldAs({ w1: 'whole' }) })
    expect(pageSweep(d, SINCE, NOW).count.recent).toEqual(['w2'])
  })

  it('in the results group with every word read, it is no result to acknowledge any more', () => {
    const d = drawn({ read: [fresh('r1'), read('r2')] }, { rows: [read('r1'), read('r2')], held: heldAs({ r1: 'part' }) })
    // r2 is a result with only its card's own Acknowledge: counted; r1 he pressed: not.
    expect(pageSweep(d, SINCE, NOW).count.recent).toEqual(['r2'])
  })

  it('with other words still unread on its row, it stays counted', () => {
    const two = thread('r1', 'answered', [
      ask('tm-a', NEW_Q, 'Did the seeds arrive?', { text: 'Yes, three packets of beans.', at: NEW_A }, { readAt: NEW_A }),
      ask('tm-b', NEW_Q, 'And the chard?', { text: 'On Thursday.', at: LATER_A }),
    ])
    const d = drawn({ read: [fresh('r1')] }, { rows: [two], held: heldAs({ r1: 'part' }) })
    expect(pageSweep(d, SINCE, NOW).count.recent).toEqual(['r1'])
  })

  it('a decision greyed whole by his press is counted nowhere; one no longer greyed that still waits is open again', () => {
    const waits = drawn({ needs: [fresh('n1', 'needs')] }, { rows: [read('n1', 'needs')], held: heldAs({ n1: 'whole' }) })
    expect(pageSweep(waits, SINCE, NOW).count).toMatchObject({ recent: [], older: [], decisions: [], needs: [] })
    expect(pageSweep(drawn({ needs: [read('n1', 'needs')] }), SINCE, NOW).count).toMatchObject({ recent: [], older: [], decisions: ['n1'], needs: ['n1'] })
    const answered = drawn({ needs: [fresh('n1', 'needs')] }, { rows: [read('n1', 'working')], held: heldAs({ n1: 'whole' }) })
    expect(pageSweep(answered, SINCE, NOW).count).toMatchObject({ recent: [], older: [], decisions: [] })
  })

  it('held with its row gone from the node\'s list, it is not counted at all', () => {
    const d = drawn({ working: [fresh('w1')] }, { rows: [], held: heldAs({ w1: 'whole' }) })
    expect(pageSweep(d, SINCE, NOW)).toMatchObject({ count: { recent: [], older: [], decisions: [] }, order: [] })
  })
})

describe('which counted cards are new in this visit', () => {
  const words = (keys: string[], s = NO_FRESH) => sweepWords({ recent: keys.length, older: 0, decisions: 0, fresh: freshCount(s, keys) }).key

  it('nothing is new before the count stood at zero once', () => {
    const s = stepFresh(NO_FRESH, ['a\n1', 'b\n1'])
    expect(freshCount(s, ['a\n1', 'b\n1'])).toBe(0)
    expect(words(['a\n1', 'b\n1'], s)).toBe('2 to acknowledge')
    // One more arrives while cards are still left: not new either.
    const more = stepFresh(s, ['a\n1', 'b\n1', 'c\n1'])
    expect(freshCount(more, ['a\n1', 'b\n1', 'c\n1'])).toBe(0)
  })

  it('a card that arrives after the count stood at zero is new', () => {
    let s = stepFresh(NO_FRESH, ['a\n1'])
    s = stepFresh(s, [])
    expect(s.zero).toBe(true)
    s = stepFresh(s, ['b\n1'])
    expect(freshCount(s, ['b\n1'])).toBe(1)
    expect(words(['b\n1'], s)).toBe('1 new')
    s = stepFresh(s, ['b\n1', 'c\n1'])
    expect(words(['b\n1', 'c\n1'], s)).toBe('2 new')
  })

  it('a list that opens with nothing to acknowledge counts what arrives as new', () => {
    const s = stepFresh(stepFresh(NO_FRESH, []), ['a\n1'])
    expect(words(['a\n1'], s)).toBe('1 new')
  })

  it('his own Undo brings a card back as one to acknowledge, never as new', () => {
    let s = stepFresh(NO_FRESH, ['a\n1'])
    s = stepFresh(s, [])
    s = stepFresh(s, ['a\n1'])
    expect(freshCount(s, ['a\n1'])).toBe(0)
    expect(words(['a\n1'], s)).toBe('1 to acknowledge')
  })

  it('words written later on a card he acknowledged are new: the key carries their time', () => {
    const one = thread('w1', 'answered', [ask('tm-a', NEW_Q, 'Did the seeds arrive?', { text: 'Yes, three packets of beans.', at: NEW_A })])
    const two = thread('w1', 'answered', [
      ask('tm-a', NEW_Q, 'Did the seeds arrive?', { text: 'Yes, three packets of beans.', at: NEW_A }, { readAt: NEW_A }),
      ask('tm-b', NEW_Q, 'And the chard?', { text: 'On Thursday.', at: LATER_A }),
    ])
    const before = pageSweep(drawn({ working: [one] }), SINCE, NOW).keys
    const after = pageSweep(drawn({ working: [two] }), SINCE, NOW).keys
    expect(before).toEqual([`w1\n${NEW_A}`])
    expect(after).toEqual([`w1\n${LATER_A}`])
    let s = stepFresh(NO_FRESH, before)
    s = stepFresh(s, [])
    s = stepFresh(s, after)
    expect(words(after, s)).toBe('1 new')
  })

  it('mixed with one he knew, the count reads "to acknowledge"; the next zero forgets the new ones', () => {
    let s = stepFresh(NO_FRESH, ['a\n1'])
    s = stepFresh(s, [])
    s = stepFresh(s, ['a\n1', 'b\n1'])
    expect(freshCount(s, ['a\n1', 'b\n1'])).toBe(1)
    expect(words(['a\n1', 'b\n1'], s)).toBe('2 to acknowledge')
    s = stepFresh(s, [])
    expect(s.fresh.size).toBe(0)
    expect(freshCount(stepFresh(s, ['b\n1']), ['b\n1'])).toBe(0)
  })

  it('reading the same keys again changes nothing (the same state object)', () => {
    const s = stepFresh(stepFresh(NO_FRESH, []), ['a\n1'])
    expect(stepFresh(s, ['a\n1'])).toBe(s)
    const zero = stepFresh(NO_FRESH, [])
    expect(stepFresh(zero, [])).toBe(zero)
  })
})

describe('the card a key of the bar goes to next', () => {
  const order = ['a', 'b', 'c', 'd', 'e', 'f']
  /** One list: `b` and `d` unseen (the count key's run), `c` and `f` waiting on his decision with nothing unseen (the decisions key's). */
  const list = { order, count: { recent: ['b', 'd'], older: ['a'], decisions: ['c', 'f'] } }
  const only = (recent: string[], decisions: string[] = []) => ({ order, count: { recent, older: [], decisions } })

  it('with no card focused yet, the first counted card', () => {
    expect(nextSweepCard(list, 'count', null)).toBe('b')
  })

  it('the counted card after the focused one, in drawn order', () => {
    expect(nextSweepCard(list, 'count', 'b')).toBe('d')
    expect(nextSweepCard(list, 'count', 'c')).toBe('d')
    expect(nextSweepCard(list, 'count', 'a')).toBe('b')
  })

  it('wraps to the first after the last', () => {
    expect(nextSweepCard(list, 'count', 'd')).toBe('b')
    expect(nextSweepCard(list, 'count', 'e')).toBe('b')
  })

  it('the only counted card is the answer again from itself, unless it is the one to skip', () => {
    expect(nextSweepCard(only(['c']), 'count', 'c')).toBe('c')
    expect(nextSweepCard(only(['c']), 'count', 'c', 'c')).toBeNull()
  })

  it('after his press the pressed card is skipped even while the list still counts it', () => {
    expect(nextSweepCard(list, 'count', 'b', 'b')).toBe('d')
    expect(nextSweepCard(list, 'count', 'd', 'd')).toBe('b')
  })

  it('a focused card no longer drawn starts from the top; nothing counted answers null', () => {
    expect(nextSweepCard(list, 'count', 'gone')).toBe('b')
    expect(nextSweepCard(only([]), 'count', 'a')).toBeNull()
    expect(nextSweepCard({ order: [], count: list.count }, 'count', null)).toBeNull()
  })

  // The next open decision: the same rule over the other run. [from, skip, answer]
  const DECISIONS: Array<[string | null, string | undefined, string | null]> = [
    [null, undefined, 'c'],   // nothing focused yet: the first open decision
    ['a', undefined, 'c'],    // from a card before the first
    ['b', undefined, 'c'],    // from a counted card: the next decision after it, never the next counted card
    ['c', undefined, 'f'],    // from a decision: the next one
    ['d', undefined, 'f'],
    ['f', undefined, 'c'],    // going round
    ['gone', undefined, 'c'], // a card no longer drawn: from the top
    ['c', 'c', 'f'],          // he answered `c`: on to the next, though the list still holds it open for a moment
    ['f', 'f', 'c'],
  ]
  it.each(DECISIONS)('the next open decision from %s (skipping %s) is %s', (from, skip, want) => {
    expect(nextSweepCard(list, 'decisions', from, skip)).toBe(want)
  })

  it('the only open decision is the answer again from itself; once he answered it, none is left', () => {
    expect(nextSweepCard(only(['b'], ['e']), 'decisions', 'e')).toBe('e')
    expect(nextSweepCard(only(['b'], ['e']), 'decisions', 'e', 'e')).toBeNull()
    // No decision open: the key has nowhere to go (the bar draws none then).
    expect(nextSweepCard(only(['b', 'd']), 'decisions', null)).toBeNull()
  })

  it('a card is in one run or in neither', () => {
    expect(runCards(list.count, 'count')).toEqual(['b', 'd'])
    expect(runCards(list.count, 'decisions')).toEqual(['c', 'f'])
    const d = drawn({ needs: [decision('n1'), asking('n2')], read: [fresh('r1')], working: [read('w1')] })
    const s = pageSweep(d, SINCE, NOW)
    expect(s.count).toMatchObject({ recent: ['n2', 'r1'], older: [], decisions: ['n1'] })
    expect(nextSweepCard(s, 'decisions', null)).toBe('n1')
    expect(nextSweepCard(s, 'decisions', 'n1')).toBe('n1')
    expect(nextSweepCard(s, 'count', 'n1')).toBe('n2')
  })
})

describe('what a focused card\'s foot says its keys do', () => {
  it('Enter\'s Acknowledge first; with none, its options\' numbers; else nothing', () => {
    expect(footKeys({ ack: true, options: false })).toBe('ack')
    // A counted card that also has options keeps the one line it had.
    expect(footKeys({ ack: true, options: true })).toBe('ack')
    expect(footKeys({ ack: false, options: true })).toBe('pick')
    expect(footKeys({ ack: false, options: false })).toBe('')
  })

  it('names the number keys that choose: the first, and the last of as many as the keys reach', () => {
    expect(pickKeys(0)).toBeNull()
    expect(pickKeys(1)).toEqual({ first: '1', last: null })
    expect(pickKeys(2)).toEqual({ first: '1', last: '2' })
    expect(pickKeys(3)).toEqual({ first: '1', last: '3' })
    expect(pickKeys(9)).toEqual({ first: '1', last: '9' })
    // The number keys press the first nine options (sweepKeyOf): a tenth is never named.
    expect(pickKeys(12)).toEqual({ first: '1', last: String(SWEEP_OPTION_KEYS) })
    expect(sweepKeyOf({ key: '9', code: 'Digit9', repeat: false, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false })).toEqual({ kind: 'option', n: SWEEP_OPTION_KEYS })
    expect(sweepKeyOf({ key: '0', code: 'Digit0', repeat: false, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false })).toBeNull()
  })
})

describe('where the focus goes when a line of the bar leaves with the key he pressed in it', () => {
  // [older line drawn, count key drawn, waiting for the older line, answer]
  const ROWS: Array<[boolean, boolean, boolean, string | null]> = [
    [true, true, false, 'older'],   // the older line is back: its key, before the count key
    [true, false, false, 'older'],
    [true, true, true, 'older'],    // waited for, and there
    [false, true, false, 'count'],  // no older line: the count key
    [false, false, false, 'card'],  // neither: the first card of the list
    [false, true, true, null],      // his Undo brought older cards back and their line is not drawn yet: wait
    [false, false, true, null],
  ]
  it.each(ROWS)('older line %s, count key %s, waiting %s: %s', (older, count, wait, want) => {
    expect(lineLeftFocus({ older, count }, wait)).toBe(want)
  })

  it('waits for the older line no longer than a moment', () => {
    expect(LINE_BACK_MS).toBeGreaterThan(0)
    expect(LINE_BACK_MS).toBeLessThanOrEqual(5_000)
  })
})

describe('the words around "Acknowledge all before"', () => {
  it('offers this view at once, every view with its number once known, and never two rows for the same cards', () => {
    expect(olderScopes(18, null).map((s) => [s.scope, s.what])).toEqual([['node', 'The 18 older cards in this view'], ['all', 'Every older card, every Threads view']])
    expect(olderScopes(18, 64).map((s) => [s.scope, s.what])).toEqual([['node', 'The 18 older cards in this view'], ['all', 'Every older card, every Threads view (64)']])
    expect(olderScopes(18, 64)[1]!.note).toBe('The same, across all your Threads views.')
    expect(olderScopes(18, 18).map((s) => s.scope)).toEqual(['node'])
    expect(olderScopes(1, null)[0]!.what).toBe('The 1 older card in this view')
    expect(olderScopes(2, 5)[0]!.note).toBe('Marks them seen. Decisions stay yours to decide.')
  })

  it('names the key of a choice with one scope by the act and its number', () => {
    expect(ackOlderKey(15)).toBe('Acknowledge 15')
    expect(ackOlderKey(1)).toBe('Acknowledge 1')
  })

  it('counts cards in the singular and the plural', () => {
    expect(olderCards(1)).toBe('1 older card')
    expect(olderCards(18)).toBe('18 older cards')
  })

  it('writes the day the switch came on as a short month and day, and nothing for no moment', () => {
    const now = Date.parse('2026-12-20T12:00:00.000Z')
    expect(sweepDay('2026-12-14T08:00:00.000Z', now)).toMatch(/^Dec 1[34]$/)
    expect(sweepDay(undefined, now)).toBe('')
    expect(sweepDay('not a time', now)).toBe('')
  })

  it('names the year of a day that is not this year: the same month and day of another year are other cards', () => {
    const now = Date.parse('2027-03-02T12:00:00.000Z')
    expect(sweepDay('2026-06-14T12:00:00.000Z', now)).toBe('Jun 14, 2026')
    expect(sweepDay('2027-02-14T12:00:00.000Z', now)).toBe('Feb 14')
  })

  it('writes the day as a date even when the switch came on today or yesterday', () => {
    // "Acknowledge all before today" would name another day tomorrow: always the date (utils/time.ts dayDate, dated).
    const now = Date.parse('2026-12-14T20:00:00.000Z')
    expect(sweepDay('2026-12-14T19:00:00.000Z', now)).toMatch(/^Dec 1[345]$/)
    expect(sweepDay('2026-12-13T19:00:00.000Z', now)).toMatch(/^Dec 1[234]$/)
  })

  it('says what an Undo could not bring back, and nothing when it brought back all', () => {
    expect(undoneWords(15, 3)).toBe('Brought back 15 cards \u00b7 3 had been closed since and stay closed')
    expect(undoneWords(1, 1)).toBe('Brought back 1 card \u00b7 1 had been closed since and stays closed')
    expect(undoneWords(0, 3)).toBe('Nothing to bring back: 3 cards had been closed since')
    expect(undoneWords(0, 1)).toBe('Nothing to bring back: 1 card had been closed since')
    // Every card came back, or a server that does not say how many did not: no line.
    expect(undoneWords(18, 0)).toBeNull()
    expect(undoneWords(18, undefined)).toBeNull()
    expect(undoneWords(0, 0)).toBeNull()
  })

  it('says how many of the cards an Undo brought back it had to open again', () => {
    expect(undoneWords(3, 0, 1)).toBe('Brought back 3 cards, 1 reopened')
    expect(undoneWords(1, 0, 1)).toBe('Brought back 1 card, 1 reopened')
    expect(undoneWords(3, undefined, 3)).toBe('Brought back 3 cards, 3 reopened')
    // With cards that could not come back too: both, the closed ones in the words they always had.
    expect(undoneWords(3, 2, 1)).toBe('Brought back 3 cards, 1 reopened \u00b7 2 had been closed since and stay closed')
    // None reopened, or a server that does not say: the words as before.
    expect(undoneWords(3, 0, 0)).toBeNull()
    expect(undoneWords(3, 1, 0)).toBe('Brought back 3 cards \u00b7 1 had been closed since and stays closed')
    expect(undoneWords(0, 2, 0)).toBe('Nothing to bring back: 2 cards had been closed since')
  })

  it('the choice says what is true of the act: it closes nothing itself, a seen card may close later, one Undo takes all of it back', () => {
    expect(OLDER_SCOPE_NOTE).toBe('This closes nothing. Seen cards may close later, as after your Acknowledge. Undo (15 min) brings all back.')
    // Never the old promise, which his own switches make untrue.
    expect(OLDER_SCOPE_NOTE).not.toMatch(/Nothing is closed/)
    // Short enough for two lines of the choice at 390 px (about 55 characters a line).
    expect(OLDER_SCOPE_NOTE.length).toBeLessThanOrEqual(110)
    expect(OLDER_UNDO_MS).toBe(15 * 60_000)
  })

  it('keeps the Undo as long as the server keeps the batch', () => {
    expect(OLDER_UNDO_MS).toBe(15 * 60_000)
  })
})

describe('the keys of the sweep on the focused card', () => {
  const plain = { repeat: false, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false }
  const k = (key: string, code: string, more: Partial<typeof plain> = {}) => sweepKeyOf({ key, code, ...plain, ...more })

  it('Enter acknowledges, Escape leaves, a number presses that option', () => {
    expect(k('Enter', 'Enter')).toEqual({ kind: 'ack' })
    expect(k('Escape', 'Escape')).toEqual({ kind: 'leave' })
    expect(k('1', 'Digit1')).toEqual({ kind: 'option', n: 1 })
    expect(k('9', 'Digit9')).toEqual({ kind: 'option', n: 9 })
    expect(k('3', 'Numpad3')).toEqual({ kind: 'option', n: 3 })
  })

  it('a key of the number pad is a number only while it types one: with NumLock off it is End, an arrow, Home or a page key', () => {
    expect(k('End', 'Numpad1')).toBeNull()
    expect(k('1', 'Numpad1')).toEqual({ kind: 'option', n: 1 })
    // Every key of the pad as NumLock off names it (5 is Clear, or nothing), with its code unchanged.
    const off: Record<string, string> = { Numpad1: 'End', Numpad2: 'ArrowDown', Numpad3: 'PageDown', Numpad4: 'ArrowLeft', Numpad5: 'Clear', Numpad6: 'ArrowRight', Numpad7: 'Home', Numpad8: 'ArrowUp', Numpad9: 'PageUp' }
    for (const [code, key] of Object.entries(off)) {
      expect(k(key, code), code).toBeNull()
      expect(k(key, code, { shiftKey: true }), code).toBeNull()
      expect(k(code.slice(-1), code), code).toEqual({ kind: 'option', n: Number(code.slice(-1)) })
    }
    expect(k('Unidentified', 'Numpad5')).toBeNull()
  })

  it('a held key is never one of them: holding Enter or a number reads nothing more', () => {
    expect(k('Enter', 'Enter', { repeat: true })).toBeNull()
    expect(k('1', 'Digit1', { repeat: true })).toBeNull()
    expect(k('Escape', 'Escape', { repeat: true })).toBeNull()
  })

  it('a number is read by its key on the keyboard, so a layout whose digits need Shift presses the same option', () => {
    // A layout that writes "&" on the first key of the digit row and "1" with Shift.
    expect(k('&', 'Digit1')).toEqual({ kind: 'option', n: 1 })
    expect(k('1', 'Digit1', { shiftKey: true })).toEqual({ kind: 'option', n: 1 })
    expect(k('2', 'Numpad2', { shiftKey: true })).toEqual({ kind: 'option', n: 2 })
  })

  it('Shift is allowed for numbers only; any other modifier makes the key the page\'s', () => {
    expect(k('Enter', 'Enter', { shiftKey: true })).toBeNull()
    expect(k('Escape', 'Escape', { shiftKey: true })).toBeNull()
    for (const mod of ['altKey', 'ctrlKey', 'metaKey'] as const) {
      expect(k('Enter', 'Enter', { [mod]: true })).toBeNull()
      expect(k('1', 'Digit1', { [mod]: true })).toBeNull()
    }
  })

  it('zero, letters, Space and the function row are not the sweep\'s', () => {
    expect(k('0', 'Digit0')).toBeNull()
    expect(k('0', 'Numpad0')).toBeNull()
    expect(k(' ', 'Space')).toBeNull()
    expect(k('a', 'KeyA')).toBeNull()
    expect(k('F1', 'F1')).toBeNull()
  })

  it('waits a moment after landing on a card, long enough to see it and short enough not to feel', () => {
    expect(SWEEP_SETTLE_MS).toBeGreaterThanOrEqual(300)
    expect(SWEEP_SETTLE_MS).toBeLessThanOrEqual(600)
  })

  it('a key acts only once the card has been on screen for the settle time, by when the key was pressed', () => {
    const shown = 10_000
    expect(sweepKeysArmed(shown, shown)).toBe(false)
    expect(sweepKeysArmed(shown, shown + SWEEP_SETTLE_MS - 1)).toBe(false)
    expect(sweepKeysArmed(shown, shown + SWEEP_SETTLE_MS)).toBe(true)
    expect(sweepKeysArmed(shown, shown + 5_000)).toBe(true)
    // A press made before the card was drawn, handled after it.
    expect(sweepKeysArmed(shown, shown - 200)).toBe(false)
    // Not drawn yet with the sweep on it: no press acts, however late.
    expect(sweepKeysArmed(Number.POSITIVE_INFINITY, 1e12)).toBe(false)
    expect(sweepKeysArmed(shown, Number.NaN)).toBe(false)
  })

  it('the clock of a card\'s keys starts at a frame that finds it on screen, never the first after the landing', () => {
    // The first frame: the jump has not put the card in its place yet.
    expect(sweepShownIn(1, true)).toBe(false)
    expect(sweepShownIn(1, false)).toBe(false)
    expect(sweepShownIn(2, true)).toBe(true)
    // Not on screen (the jump ended before it moved the list): no frame starts the clock, however late.
    expect(sweepShownIn(2, false)).toBe(false)
    expect(sweepShownIn(500, false)).toBe(false)
    // On screen at last (his own press brought it): that frame does.
    expect(sweepShownIn(501, true)).toBe(true)
  })

  it('says which card an Acknowledge was refused on, and which decision an answer was not sent for', () => {
    expect(refusedWords('Greenhouse heater')).toBe('Could not acknowledge: Greenhouse heater')
    expect(refusedWords('Greenhouse heater', 'ack')).toBe('Could not acknowledge: Greenhouse heater')
    expect(refusedWords('Compost delivery', 'option')).toBe('Could not answer: Compost delivery')
  })

  it('knows the write that did not go as the press the sweep made: an Acknowledge for Enter, his choice or answer for a number', () => {
    expect(failedPress('ack', 'ack')).toBe(true)
    expect(failedPress('option', 'choice')).toBe(true)
    expect(failedPress('option', 'answer')).toBe(true)
    // Another control's failure on that card is not the sweep's press; nor is no failure at all.
    for (const how of ['snooze', 'watch', 'reopen', 'move', 'split', 'undo', 'drop', 'other', 'follow-up', 'reply', undefined]) {
      expect(failedPress('ack', how), String(how)).toBe(false)
      expect(failedPress('option', how), String(how)).toBe(false)
    }
    expect(failedPress('ack', 'choice')).toBe(false)
    expect(failedPress('option', 'ack')).toBe(false)
  })
})
