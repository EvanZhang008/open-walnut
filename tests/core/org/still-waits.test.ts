/**
 * "Still waiting" says one checked fact (2026-12-08, the user, paraphrased, of one card: a box said
 * "Still working" though the work had come back, and a line at the card's top said his answer was still
 * awaited though the node had answered in that thread minutes before). The fact (still-waits.ts
 * stillWaits): his message, or the holding words under it, still waits only while no result of the
 * node's answered past it (one filed under that message or a later one of his, or the node's own
 * summary result), a hand-off by its own settle. Computed once by the server on the whole thread and
 * sent as `result_since` (withResultSince); the box foot (boxFootOf), the holding row and the card's top
 * line (overdueLine through toldOverdue) read that mark. The record (threadOverdue: what lists a card,
 * so its group; the node's reminder and its own read, thread_get's `interim`, review r1 M1) is
 * unchanged. The shape of the reported card, in invented garden words, and the opposite of each rule.
 * Which readers ask which reading is guarded from the source: still-waits-readers-guard.test.ts.
 */
import { boxWords } from '../../helpers/box-words.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cardView, heldOpen, overdueLine, setHoldingAckRead, threadOverdue, toldOverdue, type ViewMessage, type ViewThread } from '../../../src/core/org/thread-view'
import { waitsForAnswer } from '../../../src/core/org/thread-answer-facts'
import { stillWaits, toldWaits, withResultSince } from '../../../src/core/org/still-waits'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch'
import { status5Of } from '../../../src/core/org/thread-status5'
import { setReadsNothingRead } from '../../../src/core/org/reads-nothing'
import { threadRecheckBody, threadsDueRecheck } from '../../../src/core/org/thread-recheck'
import type { OrgThread } from '../../../src/core/org/threads-model'
import { threadRead } from '../../../src/ops/org-answer-shapes'
import { NO_ANSWER_YET, STILL_WAITING, STILL_WORKING } from '../../../src/core/org/thread-card-words'
import { boxFootOf, boxesOfCard, type CardBox } from '../../../web/src/components/org/thread-card-boxes-model'

type M = ViewMessage
type T = ViewThread<M> & { id: string; title: string; state: string; updatedAt: string }
const NONE: ReadonlySet<string> = new Set()
const DAY = '2026-12-07'
const TODAY = '2026-12-08'
const at = (day: string, hm: string) => `${day}T${hm}:00.000Z`
const NOW = Date.parse(at(TODAY, '12:00'))
const LATER = NOW + 60 * 60_000
const RQ = 'rq-aaaaaa000001'
const NAME = 'the garden node'

const LONG = 'The north bed gets the tomatoes and the beans; the soil there tested at pH 6.5 and drains well after rain. Stakes and twine are ordered and the compost is being checked.'
const RESULT = 'The farm shop has peat-free compost in 50 litre bags; two are set aside for Friday and the stakes come with them.'

/** A holding part written at `when`: `interim` is what marks it holding. */
const hold = (when: string, extra: object = {}) => ({ text: LONG, at: when, part: true, interim: true as const, ...extra })
const ask = (id: string, when: string, text = 'where do the tomatoes go?', extra: Partial<M> = {}): M => ({ id, at: when, text, via: 'chat', readsNothing: true, ...extra })
const card = (messages: M[], state = 'answered', extra: Partial<T> = {}): T => ({ id: 'th-bed1', title: 'Planting the north bed', state, updatedAt: at(TODAY, '11:50'), messages, ...extra } as T)
/** The server's mark, judged on the whole thread (the route sends it so). */
const told = (t: T) => withResultSince(t)
/** A card's boxes as the web draws them from what the server sent: the thread with its mark. */
const boxesOf = (t: T) => { const s = told(t); return boxesOfCard(s, cardView(s, NONE, { reply: true }), NONE, false, NOW) }
const heldStillWaits = (t: T, m: M) => m.answer?.interim === true && stillWaits(t, m)
const clock = (when: string) => `at ${when.slice(11, 16)}`
const foot = (b: CardBox<M>, t: T) => boxFootOf(b, { earlier: false, state: t.state }, clock)
const WAIT_WORDS = new RegExp(`${STILL_WORKING}|${STILL_WAITING}|${NO_ANSWER_YET}`)

beforeEach(() => { setReadsNothingRead(() => true); setHoldingAckRead(() => at(DAY, '00:00')) })
afterEach(() => { setReadsNothingRead(() => false); setHoldingAckRead(() => undefined) })

/**
 * The reported card: two short messages the day before with no answer at all; two messages share one
 * holding part; 41 s later another is handed on, and the hand-off settled today when the work came
 * back; the result is filed under a later message, minutes before now.
 */
function reported(extra: Partial<T> = {}): T {
  return card([
    ask('tm-short01', at(DAY, '09:00'), 'and the roses?'),
    ask('tm-short02', at(DAY, '09:01'), 'and the herbs?'),
    { ...ask('tm-bed0001', at(DAY, '10:00'), 'where do the tomatoes go?'), answer: hold(at(DAY, '10:01')) },
    { ...ask('tm-bed0002', at(DAY, '10:00'), 'and the beans?'), answer: hold(at(DAY, '10:01')) },
    { ...ask('tm-pump001', at(DAY, '10:01'), 'is the pond pump worn?'), answer: hold(at(DAY, '10:02'), { text: 'The pump question went to the pump task.', handedTo: ['task-pump'], handedAsks: [RQ], handedSettledAt: at(TODAY, '08:00') }) },
    { ...ask('tm-later001', at(TODAY, '08:20'), 'what about the compost?'), answer: { text: RESULT, at: at(TODAY, '11:50'), part: true, resultOfAsks: [RQ] } },
  ], 'answered', extra)
}
/** One message on holding words with nothing after them. */
const heldAlone = (state = 'answered', day = DAY) => card([{ ...ask('tm-a1', at(day, '10:00')), answer: hold(at(day, '10:01')) }], state)

describe('what counts as a result of the node\'s', () => {
  it('an answer that is not holding words, filed under that message or a later one of his', () => {
    expect(stillWaits(heldAlone(), heldAlone().messages[0]!)).toBe(true)
    const t = card([ask('tm-a1', at(DAY, '10:00')), { ...ask('tm-a2', at(DAY, '10:05'), 'and the roses?'), answer: { text: RESULT, at: at(DAY, '10:06'), part: true } }])
    expect(stillWaits(t, t.messages[0]!)).toBe(false)
  })

  it('a hand-off row is no result, even one with its own words', () => {
    const t = card([ask('tm-a1', at(DAY, '10:00')), { ...ask('tm-a2', at(DAY, '10:05'), 'and the roses?'), answer: hold(at(DAY, '10:06'), { handedTo: ['task-pump'] }) }])
    expect(stillWaits(t, t.messages[0]!)).toBe(true)
  })
})

describe('stillWaits: a message waits until the node spoke a result after it', () => {
  it('the reported card: nothing of his waits, though the store still holds the old holding words', () => {
    const t = reported()
    for (const m of t.messages) expect(stillWaits(t, m), m.id).toBe(false)
    // The store's own reading (writers, settle, what is unread) is unchanged: the first part is never replaced there.
    expect(waitsForAnswer(t, t.messages[2]!)).toBe(true)
    expect(heldStillWaits(t, t.messages[2]!)).toBe(false)
  })

  it('the opposite: his newest message has no answer yet, the older ones stay answered', () => {
    const t = reported()
    t.messages.push(ask('tm-newest1', at(TODAY, '11:55'), 'and the gate?'))
    expect(stillWaits(t, t.messages[6]!)).toBe(true)
    expect(stillWaits(t, t.messages[0]!)).toBe(false)
  })

  it('the opposite: holding words with nothing after them still wait', () => {
    const t = heldAlone()
    expect(heldStillWaits(t, t.messages[0]!)).toBe(true)
  })

  it('the opposite: a result older than the holding words does not end them', () => {
    const t = card([
      { ...ask('tm-a1', at(DAY, '09:00')), answer: { text: RESULT, at: at(DAY, '09:05'), part: true } },
      { ...ask('tm-a2', at(DAY, '10:00')), answer: hold(at(DAY, '10:01')) },
    ])
    expect(heldStillWaits(t, t.messages[1]!)).toBe(true)
  })

  it('the opposite: a hand-off not settled still waits by its own fact, whatever the node said since', () => {
    const t = card([
      { ...ask('tm-a1', at(DAY, '10:00')), answer: hold(at(DAY, '10:01'), { handedTo: ['task-pump'], handedAsks: [RQ] }) },
      { ...ask('tm-a2', at(DAY, '10:05'), 'and the roses?'), answer: { text: RESULT, at: at(TODAY, '11:00'), part: true } },
    ])
    expect(stillWaits(t, t.messages[0]!)).toBe(true)
    // Settled, and the result of its request in: it no longer waits.
    const settled = card([
      { ...t.messages[0]!, answer: { ...t.messages[0]!.answer!, handedSettledAt: at(TODAY, '10:00') } },
      { ...t.messages[1]!, answer: { ...t.messages[1]!.answer!, resultOfAsks: [RQ] } },
    ])
    expect(stillWaits(settled, settled.messages[0]!)).toBe(false)
  })

  it('a decision put before him after his question answers it; one that waited already, reworded, does not', () => {
    const asked = (extra: object) => card([ask('tm-q1', at(TODAY, '10:00'), 'which is cheaper?')], 'needs', { reply: 'Gravel, about 20 a year. Gravel or bark?', replyAt: at(TODAY, '10:05'), ...extra } as never)
    const waits = (extra: object) => { const t = asked(extra); return stillWaits(t, t.messages[0]!) }
    setAnswerBeforeAsk(true)
    try {
      expect(waits({ needsAt: at(TODAY, '10:05') })).toBe(false)
      expect(waits({ needsAt: at(TODAY, '09:00') }), 'he asked in one box of its card').toBe(true)
      // He picked: the thread is at work, with the decision's words, then with a line on the work.
      const picked = (extra: object) => { const t = { ...asked({ needsAt: at(TODAY, '10:05'), ...extra }), state: 'working' }; return stillWaits(t, t.messages[0]!) }
      expect(picked({})).toBe(false)
      expect(picked({ reply: 'Ordering it now.', replyAt: at(TODAY, '10:08'), lineReplyAt: at(TODAY, '10:08') })).toBe(false)
      expect(picked({ needsAt: at(TODAY, '09:00') }), 'never handed back since he asked').toBe(true)
    } finally { setAnswerBeforeAsk(false) }
    expect(waits({ needsAt: at(TODAY, '10:05') }), 'off: as before').toBe(true)
  })

  it('a message that reached the thread after the result (a merge) still waits', () => {
    const t = card([
      ask('tm-a1', at(DAY, '09:00'), 'and the roses?', { arrivedAt: at(TODAY, '11:55') } as Partial<M>),
      { ...ask('tm-a2', at(DAY, '10:00')), answer: { text: RESULT, at: at(TODAY, '11:50'), part: true } },
    ])
    expect(stillWaits(t, t.messages[0]!)).toBe(true)
  })
})

describe('a result filed for an earlier message never ends the wait of a newer one (review r1, M2)', () => {
  const iso = (hms: string) => `${TODAY}T${hms}.000Z`
  /** He sends message 2 while the turn answering message 1 runs; message 1's answer is filed a minute later. */
  const queued = (extra: Partial<T> = {}) => card([
    { ...ask('tm-q1', iso('11:00:00'), 'when do the beans go in?'), answer: { text: RESULT, at: iso('11:01:30'), part: true } },
    ask('tm-q2', iso('11:00:30'), 'and the peas?'),
  ], 'working', extra)

  it('message 2 still waits and still says "No answer yet"; only the line over the card goes, as the node wrote after it', () => {
    const t = queued()
    expect(stillWaits(t, t.messages[1]!)).toBe(true)
    expect(withResultSince(t).messages.map((m) => m.result_since ?? false)).toEqual([false, false])
    expect(foot(boxesOf(t).open.find((b) => b.kind === 'waiting')!, t)).toBe(`${NO_ANSWER_YET} · at 11:00`)
    // The record's schedule stands, so the node is reminded; the line over the card would contradict the newer answer on it (2026-12-24).
    expect(threadOverdue(t, LATER)).toMatchObject({ why: 'reply' })
    expect(told(t).messages.map((m) => m.node_wrote_since ?? false)).toEqual([false, true])
    expect(overdueLine(told(t), NAME, LATER)).toBeNull()
  })

  it('the opposite: a result filed under message 2 or a later message of his ends it', () => {
    const own = queued()
    own.messages[1] = { ...own.messages[1]!, answer: { text: 'Peas go in next week.', at: iso('11:03:00'), part: true } }
    expect(stillWaits(own, own.messages[1]!)).toBe(false)
    const later = queued()
    later.messages.push({ ...ask('tm-q3', iso('11:02:00'), 'and the carrots?'), answer: { text: 'Carrots and peas both go in next week.', at: iso('11:04:00'), part: true } })
    expect(stillWaits(later, later.messages[1]!)).toBe(false)
    expect(withResultSince(later).messages.map((m) => m.result_since ?? false)).toEqual([false, true, false])
  })
})

describe('the box foot says it waits only while the message still waits', () => {
  const boxes = (t: T) => [...boxesOf(t).open, ...boxesOf(t).earlier]

  it('the reported card: no box says "Still working", "Still waiting" or "No answer yet"; a holding box shows its time alone', () => {
    const t = reported()
    for (const b of boxes(t)) expect(foot(b, t) ?? '', b.key).not.toMatch(WAIT_WORDS)
    const held = boxes(t).find((b) => b.kind === 'holding' && b.key === 'tm-bed0001')
    expect(held).toBeDefined()
    expect(held!.waits).toBe(false)
    expect(foot(held!, t)).toBe('at 10:01')
  })

  it('the opposite: holding words with nothing after them say "Still working" (or "Still waiting" on a pending card) with their time', () => {
    const working = heldAlone('working', TODAY)
    expect(foot(boxes(working).find((b) => b.kind === 'holding')!, working)).toBe(`${STILL_WORKING} · at 10:01`)
    const pending = heldAlone('pending', TODAY)
    expect(foot(boxes(pending).find((b) => b.kind === 'holding')!, pending)).toBe(`${STILL_WAITING} · at 10:01`)
  })

  it('the opposite: his newest message with no answer says "No answer yet" with when he asked', () => {
    const t = card([ask('tm-a1', at(TODAY, '11:00'))], 'working')
    expect(foot(boxesOf(t).open.find((b) => b.kind === 'waiting')!, t)).toBe(`${NO_ANSWER_YET} · at 11:00`)
  })

  it('a box of his with no answer that no longer waits shows its time alone', () => {
    expect(boxFootOf({ kind: 'waiting', at: at(DAY, '11:00'), asked: at(DAY, '11:00'), waits: false }, { earlier: false, state: 'working' }, clock)).toBe('at 11:00')
  })

  it('the label and the fact never disagree: whatever says it waits, still waits; an answer box carries no mark', () => {
    for (const t of [reported(), heldAlone('pending', TODAY), card([ask('tm-a1', at(TODAY, '11:00'))], 'working')]) {
      for (const b of boxes(t)) {
        if (b.kind === 'answer') expect(b.waits, b.key).toBeUndefined()
        if (!WAIT_WORDS.test(foot(b, t) ?? '')) continue
        expect(b.exchange!.messages.some((m) => stillWaits(t, m)), b.key).toBe(true)
      }
    }
  })

  it('words of the node he has not read keep their Acknowledge whether the box still waits or not', () => {
    const waiting = heldAlone('working', TODAY)
    expect(boxesOf(waiting).open.find((b) => b.kind === 'holding')!.ack).not.toBeNull()
    const ended = card([
      { ...ask('tm-a1', at(TODAY, '11:00')), answer: hold(at(TODAY, '11:01')) },
      { ...ask('tm-a2', at(TODAY, '11:02'), 'and the gate?'), answer: { text: RESULT, at: at(TODAY, '11:05'), part: true } },
    ], 'working')
    const e = boxesOf(ended).open.find((b) => b.kind === 'holding')!
    expect(foot(e, ended)).toBe('at 11:01')
    expect(e.ack).not.toBeNull()
  })
})

describe('the card\'s top line reads the same fact', () => {
  it('the reported card carries no line that says an answer is awaited, in any state', () => {
    expect(overdueLine(told(reported()), NAME, LATER)).toBeNull()
    for (const state of ['answered', 'working', 'pending']) {
      const t = told(reported({ state }))
      expect(toldOverdue(t, LATER)?.holding ?? false, state).toBe(false)
      expect(toldOverdue(t, LATER)?.unanswered ?? false, state).toBe(false)
      expect(overdueLine(t, NAME, LATER) ?? '', state).not.toMatch(/still waits|No reply/)
    }
  })

  it('the opposite: holding words with nothing after them keep their line, and say the answer is awaited', () => {
    expect(toldOverdue(told(heldAlone()), LATER)).toMatchObject({ why: 'reply', holding: true })
    expect(overdueLine(told(heldAlone()), NAME, LATER)).toContain('still waits')
  })

  it('the opposite: his newest message with no answer is unanswered, and the line says no reply', () => {
    const t = card([{ ...ask('tm-a1', at(DAY, '10:00')), answer: { text: RESULT, at: at(DAY, '10:01'), part: true } }, ask('tm-a2', at(TODAY, '11:00'))], 'working')
    expect(toldOverdue(told(t), LATER)).toMatchObject({ why: 'reply', unanswered: true })
    expect(overdueLine(told(t), NAME, LATER)).toContain('No reply')
  })

  it('the opposite: a hand-off not settled keeps the reply clock by its own fact', () => {
    const t = card([
      { ...ask('tm-a1', at(DAY, '10:00')), answer: hold(at(DAY, '10:01'), { handedTo: ['task-pump'], handedAsks: [RQ] }) },
      { ...ask('tm-a2', at(DAY, '09:55')), answer: { text: RESULT, at: at(DAY, '09:59'), part: true } },
    ], 'answered')
    expect(toldOverdue(told(t), LATER, undefined, () => undefined)?.holding).toBe(true)
  })

  it('the record\'s schedule is unchanged: threadOverdue still owes the held words, so nothing that lists a card moves', () => {
    for (const state of ['answered', 'working']) expect(threadOverdue(reported({ state }), LATER)?.holding, state).toBe(true)
  })
})

describe('the node reads the record in thread_get; its reminder names a held question only while no answer came after it', () => {
  const asOrg = (t: T) => t as unknown as OrgThread
  const interim = (t: T) => (threadRead(t as never).messages_shown as Array<{ id: string; answer?: { interim?: true } }>).filter((m) => m.answer?.interim).map((m) => m.id)

  it('a held question the node answered past: no reminder, and thread_get still marks it interim, though his card says nothing of waiting', () => {
    const t = reported()
    // His later question got its result after these: that one is in front of him (thread-reminded.ts waitsOnNode).
    expect(threadsDueRecheck([asOrg(t)], LATER)).toEqual([])
    // Before that result, on words that only tell, it is reminded by the questions' words (longer ones say something: they count as an answer, thread-status5.ts).
    const before = { ...asOrg(t), state: 'working', reply: undefined, replyAt: undefined, messages: asOrg(t).messages.slice(2, 4).map((m) => ({ ...m, answer: { ...m.answer!, text: 'On it.' } })) } as OrgThread
    const body = threadRecheckBody(threadsDueRecheck([before], LATER), LATER)
    const held = t.messages.filter((m) => heldOpen(t, m))
    expect(held.map((m) => m.id)).toEqual(['tm-bed0001', 'tm-bed0002'])
    // One part held both: thread_get marks the first interim and names it for the second (same_as).
    const shown = threadRead(t as never).messages_shown as Array<{ id: string; answer?: { interim?: true; same_as?: string } }>
    expect(interim(t)).toEqual(['tm-bed0001'])
    for (const m of held) expect(shown.find((x) => x.id === m.id)!.answer, m.id).toSatisfy((a: { interim?: true; same_as?: string }) => a.interim === true || interim(t).includes(a.same_as ?? ''))
    for (const m of held) expect(body).toContain(m.text)
    expect(overdueLine(told(t), NAME, LATER)).toBeNull()
  })

  it('the opposite: holding words the record no longer owes are no interim, and no reminder names them', () => {
    const t = reported()
    expect(interim(t)).not.toContain('tm-pump001')
    expect(threadRecheckBody(threadsDueRecheck([asOrg(t)], LATER), LATER)).not.toContain('is the pond pump worn?')
    expect(interim(heldAlone())).toEqual(['tm-a1'])
  })
})

describe('the card says a question waits in one place: its top line goes once the node wrote anything after it (node_wrote_since)', () => {
  const lineOf = (t: T) => overdueLine(told(t), NAME, LATER + 3 * 24 * 60 * 60_000)
  const wroteOf = (t: T) => told(t).messages.map((m) => m.node_wrote_since ?? false)
  const summary = (when: string, text = 'The trellis is up along the south fence.'): Partial<T> => ({ reply: text, replyAt: when, reply_by: 'task:garden' } as Partial<T>)

  it('a question with no answer at all, then an update of the summary: no line, and the question still waits', () => {
    const q = [ask('tm-a1', at(DAY, '10:00'))]
    expect(lineOf(card(q, 'working'))).toMatch(/^No reply from the garden node/)
    const t = card(q, 'working', summary(at(DAY, '10:30')))
    expect(wroteOf(t)).toEqual([true])
    expect(lineOf(t)).toBeNull()
    expect(toldWaits(told(t), told(t).messages[0]!)).toBe(true)
    // The one place that still says so: the question's own box, by the status the server serves for it.
    const drawn = [...boxesOf(t).open, ...boxesOf(t).earlier].filter((b) => b.messages.some((m) => m.id === 'tm-a1'))
    expect(drawn).toHaveLength(1)
    expect(boxWords(status5Of(told(t) as never, LATER))['tm-a1']).toBe('unanswered')
    // The reminder to the node reads the record, so it goes on.
    expect(threadOverdue(t, LATER + 3 * 24 * 60 * 60_000)).not.toBeNull()
  })

  it('a question on holding words, then an update of the summary: no line', () => {
    const held = [{ ...ask('tm-a1', at(DAY, '10:00')), answer: hold(at(DAY, '10:01')) }]
    expect(lineOf(card(held, 'working'))).toMatch(/^Your question still waits/)
    expect(lineOf(card(held, 'working', summary(at(DAY, '10:30'))))).toBeNull()
  })

  it('a question handed on, then an update of the summary: no line', () => {
    const handed = [{ ...ask('tm-a1', at(DAY, '10:00')), answer: hold(at(DAY, '10:01'), { text: 'The pump question went to the pump task.', handedTo: ['task-pump'] }) }]
    expect(lineOf(card(handed, 'working'))).not.toBeNull()
    const t = card(handed, 'working', summary(at(DAY, '10:30')))
    expect(wroteOf(t)).toEqual([true])
    expect(lineOf(t)).toBeNull()
  })

  it('holding words only: the line stays, also when the summary only repeats them or is older than the question', () => {
    const held = [{ ...ask('tm-a1', at(DAY, '10:00')), answer: hold(at(DAY, '10:01')) }]
    for (const t of [card(held, 'working'), card(held, 'working', summary(at(DAY, '10:02'), LONG)), card(held, 'working', summary(at(DAY, '09:00')))]) {
      expect(wroteOf(t)).toEqual([false])
      expect(lineOf(t)).toMatch(/^Your question still waits/)
    }
  })

  it('a newer question with nothing after it keeps the line; an answer to an earlier one written after it takes it away', () => {
    const first = { ...ask('tm-a1', at(DAY, '10:00')), answer: hold(at(DAY, '10:01')) }
    const t = card([first, ask('tm-a2', at(DAY, '11:00'), 'and the gate?')], 'working', summary(at(DAY, '10:30')))
    expect(wroteOf(t)).toEqual([true, false])
    expect(lineOf(t)).not.toBeNull()
    const since = card([{ ...ask('tm-a1', at(DAY, '10:00')), answer: { text: RESULT, at: at(DAY, '11:05'), part: true } }, ask('tm-a2', at(DAY, '11:00'), 'and the gate?')], 'working')
    expect(wroteOf(since)).toEqual([false, true])
    expect(lineOf(since)).toBeNull()
  })

  it('a holding box that draws its status word shows its time alone beside it', () => {
    for (const state of ['working', 'pending']) {
      const t = heldAlone(state, TODAY)
      const b = boxesOf(t).open.find((x) => x.kind === 'holding')!
      expect(boxFootOf(b, { earlier: false, state, word: true }, clock)).toBe('at 10:01')
      expect(foot(b, t)).toMatch(WAIT_WORDS)
    }
  })
})
