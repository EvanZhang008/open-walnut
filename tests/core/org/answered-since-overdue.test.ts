/**
 * A thread the node answered after his last message owes him nothing (answered-since.ts): no overdue
 * reminder, no holding sentence, no `no_answer` refusal of its close, whatever older holding words it
 * still holds (2026-12-12: a node answered one thread in full four times, its state answered, because
 * the reminder kept naming an older question's holding words that a newer message with no answer kept
 * from ever being replaced). The still-owed shapes stay owed: a held question on a thread in another
 * state, one he wrote past the summary, holding words filed after the summary. Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { answeredSince, heldOwed, owesNothingSince } from '../../../src/core/org/answered-since.js'
import { REPLY_DUE_MS, threadOverdue } from '../../../src/core/org/thread-view.js'
import { threadRecheckBody, threadsDueRecheck } from '../../../src/core/org/thread-recheck.js'
import { emptyThreads, updateThread, ThreadError, type OrgThread } from '../../../src/core/org/threads-model.js'
import { setThreadsKept } from '../../../src/core/org/threads-kept.js'
import { threadWordsOf } from '../../../src/core/sessions/user-asks-threads.js'
import type { UserAsk } from '../../../src/core/sessions/user-asks-model.js'
import { needName, resultDue } from '../../../src/core/sessions/status-thread-pick.js'

afterEach(() => setThreadsKept(false))

const day = (h: number, m: number, s = 0) => new Date(Date.UTC(2026, 2, 14, h, m, s)).toISOString()
const NODE = 'task:node-1' as const
const HOLD = 'Looking into it.'
const SUMMARY = 'The roses go by the south fence, the beans by the shed, the mulch after the first frost.'
/** The words a part filed under one message carries (another text than the summary's). */
const PART = 'The roses go by the south fence.'

type Msg = OrgThread['messages'][number]
const msg = (id: string, at: string, text: string, answer?: Partial<NonNullable<Msg['answer']>>): Msg =>
  ({ id, at, text, via: 'chat', ...(answer ? { answer: { text: PART, part: true, ...answer } } : {}) }) as Msg
const heldAns = (at: string, extra: Partial<NonNullable<Msg['answer']>> = {}) => ({ text: HOLD, at, interim: true, ...extra })

function thread(state: OrgThread['state'], messages: Msg[], replyAt: string, extra: Partial<OrgThread> = {}): OrgThread {
  return {
    id: 'th-garden', title: 'Planting plan', state, createdAt: messages[0]?.at ?? replyAt, updatedAt: replyAt, by: NODE,
    // Its own TL;DR.
    reply: SUMMARY, replyAt, reply_by: NODE, latest: 'Planting plan: roses by the fence, beans in bed two.', messages, ...extra,
  } as OrgThread
}

const ms = (iso: string) => Date.parse(iso)
const SUB = 'sub-1'
const subWorks = [{ id: SUB, phase: 'IN_PROGRESS' as const, due_date: undefined, updated_at: day(10, 30) }]
const SAYS_OWED = /holding|no reply|still answered/

/** A2: an older message's holding words handed to a task that still works, a newer message with no answer, the summary after both. */
function handOffShape(): OrgThread {
  return thread('answered', [
    msg('tm-1', day(9, 0), 'which bed gets the roses?', { at: day(9, 2) }),
    msg('tm-2', day(9, 10), 'and the beans?', heldAns(day(9, 12), { handedTo: [SUB] })),
    msg('tm-3', day(9, 15), 'what about the mulch?'),
  ], day(11, 0))
}

describe('a thread answered after his last message is not reminded', () => {
  it('A2: held hand-off words under an older message, a newer one with no answer, answered summary after both', () => {
    const t = handOffShape()
    const now = ms(day(11, 0)) + REPLY_DUE_MS + 5 * 60_000
    expect(answeredSince(t)).toBe(true)
    expect(threadOverdue(t, now, undefined, (id) => (id === SUB ? { working: true, at: day(10, 30) } : undefined))).toBeNull()
    const due = threadsDueRecheck([t], now, subWorks)
    expect(due).toEqual([])
  })

  it('holding words filed by the same write as the answered summary, under an old question: not due 31 s later', () => {
    const write = day(10, 7, 44)
    const t = thread('answered', [msg('tm-1', day(6, 40), 'when do I prune the apple tree?', heldAns(write))], write)
    expect(heldOwed(t, t.messages[0])).toBe(false)
    const now = ms(write) + 31_000
    expect(threadOverdue(t, now)).toBeNull()
    expect(threadsDueRecheck([t], now)).toEqual([])
  })

  /** B: held messages older than the answered summary, two messages with no answer between, the recheck mark lost. */
  function heldOlderShape(recheck?: OrgThread['recheck']): OrgThread {
    return thread('answered', [
      msg('tm-1', day(1, 8), 'how deep do the bulbs go?', heldAns(day(3, 15))),
      msg('tm-2', day(2, 10), 'and the tulips?', { at: day(2, 17) }),
      msg('tm-3', day(2, 16), 'is clay soil fine?'),
      msg('tm-4', day(2, 20), 'should I add sand?'),
      msg('tm-5', day(3, 0), 'what about the daffodils?', heldAns(day(3, 1))),
      msg('tm-6', day(5, 14), 'and the crocuses?', { at: day(5, 40) }),
    ], day(5, 54), { ...(recheck ? { recheck } : {}), lineState: day(4, 1) })
  }

  it('B1: held messages older than the answered summary are not overdue in the record', () => {
    const t = heldOlderShape({ since: day(1, 8), at: day(4, 0), why: 'reply' })
    expect(threadOverdue(t, ms(day(16, 20)))).toBeNull()
  })

  it('B2: the same thread with its recheck mark lost is not due', () => {
    const t = heldOlderShape()
    expect(threadsDueRecheck([t], ms(day(16, 20)))).toEqual([])
  })

  it('his plain reaction after the summary leaves it answered, and its close is not refused no_answer', () => {
    const t = thread('answered', [
      msg('tm-1', day(9, 10), 'when do the beans go in?', heldAns(day(9, 12))),
      msg('tm-2', day(9, 15), 'and the peas?'),
      msg('tm-3', day(11, 30), 'ok, thanks'),
    ], day(11, 0))
    expect(owesNothingSince(t)).toBe(true)
    const file = { ...emptyThreads('node-1'), threads: [t] }
    let code: string | undefined
    try { updateThread(file, t.id, { close: 'acked' }, NODE, day(11, 40)) } catch (e) { code = e instanceof ThreadError ? e.code : String(e) }
    expect(code).not.toBe('no_answer')
    // His "ok, thanks" after the answer is his reaction, as today's close rule reads it: the close goes through.
    expect(updateThread(file, t.id, { close: 'acked' }, NODE, day(11, 40)).thread.closed).toMatchObject({ how: 'acked' })
  })

  it('the Stop hook reads his asks on it as answered, the one without an answer of its own too', () => {
    const t = handOffShape()
    const asks = t.messages.map((m) => ({ id: `ask-${m.id}`, at: m.at, text: m.text, via: 'chat', state: 'open' }) as unknown as UserAsk)
    expect([...threadWordsOf(asks, [t]).values()]).toEqual(['answered', 'answered', 'answered'])
    // He wrote after the summary: owed again, the held one too.
    const later = { ...t, messages: [...t.messages, msg('tm-4', day(11, 10), 'and the hedge?')] }
    expect(threadWordsOf(asks, [later]).get('ask-tm-2')).toBe('waits')
  })

  it('the status question neither ranks it owed nor asks the result of its finished hand-off', () => {
    const t = handOffShape()
    const stopped = (id: string) => (id === SUB ? { working: false, at: day(10, 30) } : undefined)
    expect(resultDue(t, stopped)).toBe(false)
    const plain = thread('answered', [msg('tm-1', day(9, 10), 'when do the beans go in?', heldAns(day(9, 12))), msg('tm-2', day(9, 15), 'and the peas?')], day(11, 0))
    expect(needName(plain, ms(day(12, 0)), { overdue: false })).not.toBe('owed')
    // Holding words filed after the summary: still owed, its result still due.
    const after = thread('answered', [msg('tm-1', day(9, 10), 'when do the beans go in?', heldAns(day(11, 5), { handedTo: [SUB] }))], day(11, 0))
    expect(resultDue(after, stopped)).toBe(true)
  })

  it('the body names no such thread, whatever overdue it is handed', () => {
    const t = handOffShape()
    const now = ms(day(12, 0))
    const body = threadRecheckBody([{ thread: t, overdue: { why: 'reply', since: day(9, 10), dueAt: day(9, 40), showAt: day(10, 10), unanswered: false, holding: true } }], now)
    expect(body).not.toContain(t.id)
    // The first line is the head every reminder has; no line under it says this thread is owed.
    expect(body.split('\n').slice(1).join('\n')).not.toMatch(SAYS_OWED)
  })
})

describe('what is still owed stays owed, with its holding sentence', () => {
  const now = ms(day(12, 0))
  const owed = (t: OrgThread) => {
    const due = threadsDueRecheck([t], now)
    expect(due.map((d) => d.thread.id)).toEqual([t.id])
    expect(due[0].overdue.holding).toBe(true)
    expect(threadRecheckBody(due, now)).toContain('only your holding words')
  }

  for (const state of ['working', 'pending', 'new'] as const) {
    it(`a held question on a thread whose state is ${state}`, () => {
      owed(thread(state, [msg('tm-1', day(9, 10), 'when do the beans go in?', heldAns(day(9, 12)))], day(11, 0)))
    })
  }

  it('a held question when he wrote after the last summary', () => {
    owed(thread('answered', [
      msg('tm-1', day(9, 10), 'when do the beans go in?', heldAns(day(9, 12))),
      msg('tm-2', day(11, 10), 'and how far apart?', { at: day(11, 12) }),
    ], day(11, 0)))
  })

  it('a held question whose holding words a later write filed after the answered summary (review round 3, M3)', () => {
    owed(thread('answered', [
      msg('tm-1', day(9, 0), 'which bed gets the roses?', { at: day(9, 2) }),
      msg('tm-2', day(10, 50), 'and the beans?', heldAns(day(11, 5))),
    ], day(11, 0)))
  })

  it('a held question beside another answered one, the summary the reply part filed under it (review round 3, M3)', () => {
    owed(thread('answered', [
      msg('tm-1', day(9, 0), 'how tall should the fence be?', heldAns(day(9, 1))),
      msg('tm-2', day(9, 30), 'what colour should the gate be?', { text: SUMMARY, at: day(11, 0) }),
    ], day(11, 0), { replyIs: 'reply' }))
  })

  it('on an answered thread the holding sentence never says to send the answer again, and a summary of the whole thread settles it', () => {
    const t = thread('answered', [
      msg('tm-1', day(9, 0), 'how tall should the fence be?', heldAns(day(9, 1))),
      msg('tm-2', day(9, 30), 'what colour should the gate be?', { text: SUMMARY, at: day(11, 0) }),
    ], day(11, 0), { replyIs: 'reply' })
    const now = ms(day(11, 0)) + REPLY_DUE_MS + 5 * 60_000
    const due = threadsDueRecheck([t], now)
    expect(due.map((d) => d.thread.id)).toEqual(['th-garden'])
    const body = threadRecheckBody(due, now)
    expect(body).toContain('only your holding words so far (state answered')
    expect(body).toContain('do not send that answer again')
    // The node's word on the whole thread (its own thread_update, no reply part), written later: nothing owed.
    const settled = { ...t, replyIs: undefined, reply: `${SUMMARY} The fence stays at five feet.`, replyAt: day(12, 0), updatedAt: day(12, 0) } as OrgThread
    expect(threadsDueRecheck([settled], ms(day(12, 0)) + REPLY_DUE_MS + 5 * 60_000)).toEqual([])
    // A thread in another state keeps the plain sentence.
    const working = thread('working', [msg('tm-1', day(9, 0), 'how tall should the fence be?', heldAns(day(9, 1)))], day(9, 1))
    const at = ms(day(9, 1)) + REPLY_DUE_MS + 5 * 60_000
    const plain = threadRecheckBody(threadsDueRecheck([working], at), at)
    expect(plain).toContain('Give him the answer to it now')
    expect(plain).not.toContain('do not send that answer again')
  })

  it('the close of such a thread is still refused no_answer', () => {
    const t = thread('answered', [
      msg('tm-1', day(9, 0), 'which bed gets the roses?', { at: day(9, 2) }),
      msg('tm-2', day(10, 50), 'and the beans?', heldAns(day(11, 5))),
    ], day(11, 0))
    const file = { ...emptyThreads('node-1'), threads: [t] }
    expect(() => updateThread(file, t.id, { close: 'acked' }, NODE, day(11, 40))).toThrow(expect.objectContaining({ code: 'no_answer' }))
  })
})
