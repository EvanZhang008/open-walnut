/**
 * A card holding its task's ask keeps it while the task's session answers a question he typed in one
 * of its boxes (src/core/org/held-through-box.ts, thread-report-ask.ts withHeldAsk; 2026-12-08 review,
 * C2: after a Follow up from a box the status showed no ask while the turn ran, so the card read
 * Working and folded). His box question is about that box; the decision is still his.
 *
 * Fails when the card lets the decision go while the turn answers his box question, or when it keeps
 * the decision past any release: his answer (a choice, words outside a box), a report naming another
 * decision or none, a close, a snooze of the thread, an answer recorded for the ask, another task
 * asking it, the task done, a word of an agent's on his behalf, or a box question from before the ask.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { setOneCard } from '../../../src/core/org/one-card.js'
import { withHeldAsk } from '../../../src/core/org/thread-report-ask.js'
import type { StatusReport, UserStatus } from '../../../src/core/user-status.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const T = (min: number) => new Date(Date.parse('2026-11-20T02:00:00Z') + min * 60_000).toISOString()
const ASK = 'Spread the compost on the beds this week, or wait?'
const ID = 'ask-compost01'
const OPTIONS = [{ id: 'now', label: 'Spread it this week', recommended: true }, { id: 'wait', label: 'Wait for March' }]

/** The report the task asked with (its turn ended at minute 10). */
const report = (over: Partial<StatusReport> = {}): StatusReport => ({ state: 'needs', ask: ASK, ask_id: ID, ask_more: 'The left bin has sat since August.', ask_options: OPTIONS, at: T(10), turn_ended_at: T(10), ...over } as StatusReport)
/** The task while its session takes his box question: the status shows no ask (a turn runs). */
const task = (over: { user_status?: UserStatus; status_report?: StatusReport | null; phase?: string; status?: string } = {}) => ({
  id: 'task-a', phase: 'NEED_ACTION', status: 'todo', threads_on: true,
  user_status: { state: 'working', at: T(21) } as UserStatus, status_report: report(), ...over,
}) as never

/** The thread holding the ask's place since minute 10, an answer box, and his question typed in that box at minute 20. */
const thread = (over: Partial<OrgThread> = {}): OrgThread => ({
  id: 'th-0000000c2001', title: ASK, state: 'pending', createdAt: T(0), updatedAt: T(20),
  reply: 'The left bin is ready; the right one is still green.', replyAt: T(5),
  reportAsk: { id: ID, at: T(10), ask: ASK },
  messages: [
    { id: 'tm-0000000c2a01', at: T(2), text: 'Is the left bin ready?', via: 'chat', answer: { text: 'Yes, it cooled on Tuesday.', at: T(4), part: true } },
    { id: 'tm-0000000c2a02', at: T(20), text: 'How deep on the tomato beds?', via: 'follow-up', inBox: true, re: 'tm-0000000c2a01' },
  ],
  ...over,
} as OrgThread)
const held = (t: OrgThread, k = task()) => withHeldAsk(k, [t])[0]!

beforeEach(() => setOneCard(true))
afterEach(() => setOneCard(false))

describe('a box question keeps the decision while the turn answers it', () => {
  it('the card reads needs with the report\'s decision, its detail and its choices', () => {
    const t = held(thread())
    expect(t.state).toBe('needs')
    expect(t.heldAsk).toMatchObject({ id: ID, ask: ASK, more: 'The left bin has sat since August.', was: 'pending' })
    expect(t.options?.map((o) => o.label)).toEqual(['Spread it this week', 'Wait for March'])
    expect((t as OrgThread).askId).toBe(ID)
  })

  // The task's Needs you that is this card's own (user-status.ts taskThreadNeeds, held) is no ask of the task: the card keeps the
  // decision, or the two would take turns (the card lets it go, the row has no card, the card holds it again).
  it('a Needs you that is the card\'s own keeps it; the task\'s own ask does not', () => {
    const its = { state: 'needs', source: 'thread', ask: ASK, at: T(22), threads: { shown: 1, needs: 0, held: { id: 'th-0000000c2001', title: ASK, ask: ASK } } } as UserStatus
    expect(held(thread(), task({ user_status: its })).heldAsk?.id).toBe(ID)
    expect(held(thread(), task({ user_status: { state: 'needs', source: 'session', ask: ASK, at: T(22) } as UserStatus })).heldAsk).toBeUndefined()
  })

  it('a restart mid-turn reads the same facts: the status rebuilt as working, the report and the thread as stored', () => {
    const rebuilt = task({ user_status: { state: 'working', at: T(40) } as UserStatus })
    expect(held(thread(), rebuilt).heldAsk?.id).toBe(ID)
  })

  it('a box question sent with no word of its own (a file name only) still keeps it', () => {
    const t = thread({ messages: [...thread().messages.slice(0, 1), { id: 'tm-0000000c2a03', at: T(20), text: 'notes/compost.md', via: 'follow-up', re: 'description' } as never] })
    expect(held(t).heldAsk?.id).toBe(ID)
  })
})

describe('counted from the report that asks it now (review P4), never the place\'s first time nor the run\'s start', () => {
  // The user's own card: placed at minute 10; two answers typed in the decision's own field at 12 and 14
  // (each answered); the task asks the same decision again at 30 (its place keeps minute 10); now his
  // question in a box at 40 while the session takes it.
  const field = (id: string, min: number, words: string) => ({ id, at: T(min), text: `Answer to "${ASK}": ${words}`, via: 'follow-up', readsNothing: true, answer: { text: 'Noted.', at: T(min + 1), part: true } })
  const card = () => thread({ messages: [
    field('tm-0000000c2b01', 12, 'which beds first?'), field('tm-0000000c2b02', 14, 'and the beans?'),
    { id: 'tm-0000000c2b03', at: T(40), text: 'How deep for the beans?', via: 'follow-up', inBox: true, re: 'tm-0000000c2b02' },
  ] as never })
  const again = (over: Partial<StatusReport> = {}) => task({ status_report: report({ at: T(30), turn_ended_at: T(30), ...over }), user_status: { state: 'working', at: T(41) } as UserStatus })
  it('his words in the decision\'s field before the task asked again are no reply to this ask: the card keeps it', () => {
    expect(held(card(), again()).heldAsk?.id).toBe(ID)
  })
  it('a report asking on from an earlier one (its run\'s start, `ask_since`, before his words) counts from its own turn: the task asked again after them', () => {
    expect(held(card(), again({ ask_since: T(25) })).heldAsk?.id).toBe(ID)
    expect(held(card(), again({ ask_since: T(11), needs_since: T(11) })).heldAsk?.id).toBe(ID)
  })
  it('his words in the decision\'s field after the report asked are his reply to it: the card lets it go', () => {
    const t = card()
    const late = thread({ messages: [...t.messages, field('tm-0000000c2b05', 35, 'spread it now then')] as never })
    expect(held(late, again()).heldAsk).toBeUndefined()
    // A report written mid-turn counts from its turn's end: words typed after that end are a reply.
    expect(held(late, again({ at: T(38), turn_ended_at: T(32) })).heldAsk).toBeUndefined()
  })
  it('a box question from before the ask again is no reason to keep it', () => {
    const t = thread({ messages: [field('tm-0000000c2b01', 12, 'which beds first?'), { id: 'tm-0000000c2b04', at: T(20), text: 'Which tap?', via: 'follow-up', inBox: true, re: 'tm-0000000c2b01' }] as never })
    expect(held(t, again()).heldAsk).toBeUndefined()
  })
})

describe('two clocks: a box question since the run of asks began, an answer since the current report (review P9)', () => {
  // The reviewer's four cases (2026-12-08, round 3): the ask placed at minute 10 and asked without a
  // break since (ask_since 10); two decision-field answers at 12 and 14; his box question at 40.
  const field = (id: string, min: number, words: string) => ({ id, at: T(min), text: `Answer to "${ASK}": ${words}`, via: 'follow-up', readsNothing: true, answer: { text: 'Noted.', at: T(min + 1), part: true } })
  const boxQ = { id: 'tm-0000000c9b03', at: T(40), text: 'How deep for the beans?', via: 'follow-up', inBox: true, re: 'tm-0000000c9b02' }
  const card = (more: unknown[] = []) => thread({ messages: [field('tm-0000000c9b01', 12, 'which beds first?'), field('tm-0000000c9b02', 14, 'and the beans?'), boxQ, ...more] as never })
  const running = (over: Partial<StatusReport>) => task({ status_report: report({ ask_since: T(10), ...over }), user_status: { state: 'working', at: T(41) } as UserStatus })
  it('1. the task asked again before his box question: kept', () => {
    expect(held(card(), running({ at: T(30), turn_ended_at: T(30) })).heldAsk?.id).toBe(ID)
  })
  it('2. a report the session writes during the turn that answers his box question, after it: kept, no fold until the turn ends', () => {
    expect(held(card(), running({ at: T(42), turn_ended_at: T(42) })).heldAsk?.id).toBe(ID)
  })
  it('3. his real answer outside a box after the current report: let go', () => {
    expect(held(card([{ id: 'tm-0000000c9b04', at: T(43), text: 'Spread it now', via: 'follow-up' }]), running({ at: T(30), turn_ended_at: T(30) })).heldAsk).toBeUndefined()
  })
  it('4. a report written on a status request while idle (its time only), after his box question: kept', () => {
    expect(held(card(), running({ at: T(42), turn_ended_at: undefined })).heldAsk?.id).toBe(ID)
  })
})

describe('what lets it go, as for any held decision', () => {
  it('his answer: a choice he clicked, or words he typed outside a box', () => {
    const choice = { id: 'tm-0000000c2a04', at: T(22), text: 'Spread it this week', via: 'choice' }
    expect(held(thread({ messages: [...thread().messages, choice as never] })).heldAsk).toBeUndefined()
    const words = { id: 'tm-0000000c2a05', at: T(22), text: 'Wait for March then.', via: 'follow-up' }
    expect(held(thread({ messages: [...thread().messages, words as never] })).heldAsk).toBeUndefined()
  })

  it('a report naming another decision, or none', () => {
    expect(held(thread(), task({ status_report: report({ ask_id: 'ask-other0002', ask: 'Order the seed trays?' }) })).heldAsk).toBeUndefined()
    expect(held(thread(), task({ status_report: { state: 'answered', at: T(30) } as StatusReport })).heldAsk).toBeUndefined()
    expect(held(thread(), task({ status_report: null })).heldAsk).toBeUndefined()
  })

  it('a close, a move, or a snooze of the thread', () => {
    expect(held(thread({ closed: { how: 'acked', at: T(23), by: 'human' } } as Partial<OrgThread>)).heldAsk).toBeUndefined()
    expect(held(thread({ snoozed: { until: T(60 * 24 * 365 * 20), at: T(23) } } as Partial<OrgThread>)).heldAsk).toBeUndefined()
  })

  it('an answer recorded for the ask, another task asking it, the ask snoozed, the task done', () => {
    for (const s of [{ answeredFor: { by: 't-up', byTitle: 'Garden', at: T(21), ask: ASK } }, { sameAsk: { task: 't-up' } }, { snoozed: { until: T(90) } }]) {
      expect(held(thread(), task({ user_status: { state: 'working', at: T(21), ...s } as unknown as UserStatus })).heldAsk).toBeUndefined()
    }
    expect(held(thread(), task({ phase: 'COMPLETE' })).heldAsk).toBeUndefined()
  })

  it('no box question since the ask: a box message from before it, an agent\'s word for him, or one that never went', () => {
    const before = thread({ messages: [{ ...thread().messages[1]!, at: T(8) }] as never })
    expect(held(before).heldAsk).toBeUndefined()
    const agent = thread({ messages: [{ ...thread().messages[1]!, delivery: { by: 'agent', state: 'delivered' } }] as never })
    expect(held(agent).heldAsk).toBeUndefined()
    const dropped = thread({ messages: [{ ...thread().messages[1]!, delivery: { state: 'dropped' } }] as never })
    expect(held(dropped).heldAsk).toBeUndefined()
  })

  it('a thread holding no place for this decision, or the status asking again (the usual hold reads it)', () => {
    expect(held(thread({ reportAsk: { id: 'ask-other0002', at: T(10), ask: 'Order the seed trays?' } })).heldAsk).toBeUndefined()
    const asking = task({ user_status: { state: 'needs', source: 'session', ask: ASK, decision: { id: ID, key: ID }, actions: [{ kind: 'ask', id: ID, summary: ASK }] } as unknown as UserStatus })
    expect(held(thread(), asking).heldAsk?.id).toBe(ID)
  })
})
