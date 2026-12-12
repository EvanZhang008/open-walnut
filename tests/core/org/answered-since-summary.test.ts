/**
 * Which summary is the node's word that the WHOLE thread is answered (answered-since.ts nodeSummaryAt,
 * review of 2026-12-12): decided from what the record holds about the write, never by comparing words.
 *  - F1: a summary whose words only hold the work is no answer (onlyHoldsWork, the part writer's test).
 *  - F2: the reply's own part whose turn filed a result under one message of his is that message's
 *    answer, however long it is or whatever earlier note it carries: a question held beside it stays owed.
 *  - F3: a hand-off whose requests settled after the summary is owed its result again.
 *  - F4: a status line's routine summary is no result of the node's; the reply's own card line is.
 * Threads are built through the real writers (updateThread, setAnswers). Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { answeredSince, heldOwed, owesNothingSince } from '../../../src/core/org/answered-since.js'
import { REPLY_DUE_MS, threadOverdue } from '../../../src/core/org/thread-view.js'
import { threadsDueRecheck } from '../../../src/core/org/thread-recheck.js'
import { emptyThreads, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { setAnswers } from '../../../src/core/org/thread-answer-write.js'
import { THREAD_REPLY_MAX } from '../../../src/core/org/thread-answer-max.js'
import { HOST_MS } from '../../../src/core/org/thread-reply-view.js'
import { setThreadsKept } from '../../../src/core/org/threads-kept.js'
import { resultDue } from '../../../src/core/sessions/status-thread-pick.js'

afterEach(() => setThreadsKept(false))

const day = (h: number, m: number, s = 0) => new Date(Date.UTC(2026, 2, 14, h, m, s)).toISOString()
const ms = (iso: string) => Date.parse(iso)
const NODE = 'task:node-1' as const
const ID = 'th-garden'
const HOLD = 'Looking into it.'
const STILL_HOLDS = 'On it, will report back.'
const SUB = 'sub-1'

type Msg = OrgThread['messages'][number]
type Ans = NonNullable<Msg['answer']>
const msg = (id: string, at: string, text: string, answer?: Ans): Msg => ({ id, at, text, via: 'chat', ...(answer ? { answer } : {}) }) as Msg
const held = (at: string, extra: Partial<Ans> = {}): Ans => ({ text: HOLD, at, part: true, interim: true, ...extra }) as Ans

function fileOf(messages: Msg[], extra: Partial<OrgThread> = {}): ThreadsFile {
  const t = { id: ID, title: 'Planting plan', state: 'working', createdAt: messages[0]!.at, updatedAt: messages[messages.length - 1]!.at, by: NODE, messages, ...extra } as OrgThread
  return { ...emptyThreads('node-1'), threads: [t] }
}
const th = (f: ThreadsFile) => f.threads.find((t) => t.id === ID)!
/** A reply card line's write: the summary first (the line, `reply_is`), then its turn's part under his message. */
function replyTurn(f: ThreadsFile, words: string, lineAt: string, part?: { under: string; upTo: string; interim?: boolean }): ThreadsFile {
  let next = updateThread(f, ID, { state: 'answered', reply: words, reply_is: 'reply' }, NODE, lineAt, undefined, { line: true }).file
  if (part) {
    const filedAt = new Date(ms(lineAt) + 1_000).toISOString()
    next = setAnswers(next, new Map([[part.under, { text: words, at: part.upTo, part: true, ...(part.interim ? { interim: true as const } : {}) }]]), { upTo: part.upTo, filedAt }).file
  }
  return next
}
const dueIds = (t: OrgThread, now: number) => threadsDueRecheck([t], now).map((d) => d.thread.id)

describe('F1: a summary whose words only hold the work is no answer', () => {
  it('A held, B answered, C new; the turn ends answered with holding words filed under C and as the summary: A and C stay owed', () => {
    let f = fileOf([
      msg('tm-a', day(8, 0), 'when do the roses go in?', held(day(8, 1))),
      msg('tm-b', day(8, 30), 'and the beans?', { text: 'The beans go by the shed.', at: day(9, 0), part: true } as Ans),
      msg('tm-c', day(10, 0), 'and the hinges?'),
    ])
    f = replyTurn(f, STILL_HOLDS, day(11, 0, 5), { under: 'tm-c', upTo: day(11, 0), interim: true })
    const t = th(f)
    expect(t.state).toBe('answered')
    expect(t.messages[2]!.answer).toMatchObject({ text: STILL_HOLDS, interim: true })
    expect(answeredSince(t)).toBe(false)
    expect(heldOwed(t, t.messages[2]!)).toBe(true)
    expect(heldOwed(t, t.messages[0]!)).toBe(true)
    expect(owesNothingSince(t)).toBe(false)
    expect(dueIds(t, ms(day(12, 0)))).toEqual([ID])
  })
})

describe('F2: the reply part that answered one message leaves a question held beside it owed', () => {
  const start = () => fileOf([
    msg('tm-a', day(9, 0), 'how tall should the fence be?', held(day(9, 1))),
    msg('tm-b', day(9, 30), 'what colour should the gate be?'),
  ])
  const owed = (t: OrgThread) => {
    expect(heldOwed(t, t.messages[0]!)).toBe(true)
    expect(owesNothingSince(t)).toBe(false)
    expect(dueIds(t, ms(day(11, 0)) + REPLY_DUE_MS + 5 * 60_000)).toEqual([ID])
  }

  it(`a part over THREAD_REPLY_MAX: the summary is its head, the whole kept beside it`, () => {
    const sentence = 'The gate is painted a deep green to match the hedge along the lane. '
    const long = sentence.repeat(Math.ceil((THREAD_REPLY_MAX + 700) / sentence.length)).trim()
    const t = th(replyTurn(start(), long, day(11, 0, 5), { under: 'tm-b', upTo: day(11, 0) }))
    expect(t.reply!.length).toBeLessThanOrEqual(THREAD_REPLY_MAX)
    expect(t.replyWhole).toBe(long)
    expect(t.messages[1]!.answer).toMatchObject({ part: true })
    owed(t)
  })

  it('a part that carried an earlier note into the summary', () => {
    // An unread summary of the node's before: the reply's part keeps it as the earlier note (reply-earlier.ts).
    const before = updateThread(start(), ID, { state: 'answered', reply: 'The fence posts are set in concrete.' }, NODE, day(10, 0)).file
    const part = 'The gate is green, and the hinges are oiled.'
    const t = th(replyTurn(before, part, day(11, 0, 5), { under: 'tm-b', upTo: day(11, 0) }))
    expect(t.reply).toContain('The fence posts are set in concrete.')
    expect(t.reply).not.toBe(part)
    owed(t)
  })

  it('the incident: a reply part whose turn filed no part under any message is the word on the whole thread', () => {
    const t = th(replyTurn(start(), 'The fence stays at five feet, and the gate is green.', day(11, 0, 5)))
    expect(answeredSince(t)).toBe(true)
    expect(owesNothingSince(t)).toBe(true)
    expect(dueIds(t, ms(day(11, 0)) + REPLY_DUE_MS + 5 * 60_000)).toEqual([])
  })

  it('a part of an earlier turn (more than HOST_MS before the summary) does not make it one message\'s answer', () => {
    const f = setAnswers(start(), new Map([['tm-b', { text: 'The gate is green.', at: day(10, 0), part: true }]]), { upTo: day(10, 0), filedAt: day(10, 0, 1) }).file
    const lineAt = new Date(ms(day(10, 0, 1)) + HOST_MS + 60_000).toISOString()
    const t = th(replyTurn(f, 'The fence stays at five feet, and the gate is green.', lineAt))
    expect(owesNothingSince(t)).toBe(true)
  })
})

describe('F3: a hand-off that settled after the summary is owed its result again', () => {
  const shape = (settledAt: string): OrgThread => ({
    id: ID, title: 'Planting plan', state: 'answered', createdAt: day(9, 0), updatedAt: day(11, 0), by: NODE,
    reply: 'The roses go by the south fence, and the mulch waits for the first frost.', replyAt: day(11, 0), reply_by: NODE,
    messages: [
      msg('tm-a', day(9, 0), 'which bed gets the roses?', { text: 'The south bed.', at: day(9, 2), part: true } as Ans),
      msg('tm-b', day(9, 10), 'and the beans?', held(day(9, 12), { handedTo: [SUB], handedAsks: ['rq-beans'], handedSettledAt: settledAt })),
      msg('tm-c', day(9, 15), 'what about the mulch?'),
    ],
  }) as OrgThread
  const stopped = (at: string) => (id: string) => (id === SUB ? { working: false, at } : undefined)

  it('settled at 12:00, after the 11:00 summary: its result is due, the thread owes him', () => {
    const t = shape(day(12, 0))
    expect(answeredSince(t, t.messages[1]!)).toBe(false)
    expect(heldOwed(t, t.messages[1]!)).toBe(true)
    expect(resultDue(t, stopped(day(12, 0)))).toBe(true)
    expect(owesNothingSince(t)).toBe(false)
    expect(threadOverdue(t, ms(day(13, 0)), undefined, stopped(day(12, 0)))).not.toBeNull()
  })

  it('settled at 10:30, before the summary: nothing owed, as round 1 made it', () => {
    const t = shape(day(10, 30))
    expect(answeredSince(t, t.messages[1]!)).toBe(true)
    expect(resultDue(t, stopped(day(10, 30)))).toBe(false)
  })
})

describe('F4: a status line\'s routine summary is no result of the node\'s', () => {
  const start = () => fileOf([
    msg('tm-a', day(9, 10), 'when do the beans go in?', held(day(9, 12))),
    msg('tm-b', day(9, 15), 'and the peas?'),
  ])
  const now = ms(day(11, 0)) + REPLY_DUE_MS + 5 * 60_000
  const WORDS = 'The beans go in after the last frost, the peas a week before.'

  it('a status line wrote the summary (no reply part): the held question stays owed', () => {
    const t = th(updateThread(start(), ID, { state: 'answered', reply: WORDS }, NODE, day(11, 0), undefined, { line: true }).file)
    expect(t.lineReplyAt).toBe(t.replyAt)
    expect(t.replyIs).toBeUndefined()
    expect(answeredSince(t)).toBe(false)
    expect(heldOwed(t, t.messages[0]!)).toBe(true)
    expect(dueIds(t, now)).toEqual([ID])
  })

  it('the reply\'s own card line wrote it (the incident\'s summaries): nothing owed', () => {
    const t = th(replyTurn(start(), WORDS, day(11, 0)))
    expect(t.lineReplyAt).toBe(t.replyAt)
    expect(t.replyIs).toBe('reply')
    expect(owesNothingSince(t)).toBe(true)
    expect(dueIds(t, now)).toEqual([])
  })
})
