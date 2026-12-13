/**
 * Which messages of his the node's summary answers (answered-since.ts summaryScope and finishedAfter,
 * review round 2 of 2026-12-12):
 *  - R2-1: the reply's own part whose write filed parts under some of his messages, interim ones
 *    too (an unsure queue fate, a line that hands one on), answers THOSE messages: a question held
 *    under another one stays owed; one held under a message that write filed under is answered past.
 *  - R2-3: a hand-off row is owed its result once its settle is recorded after the summary; its
 *    task's live state alone (seen finished after the summary, no settle) never makes it owed
 *    (2026-12-13: a long-lived task's status writes brought an answered question back again and again).
 *  - R2-4: the reminder on an answered thread asks for the summary in new words; the same words
 *    change nothing, new words end it.
 * Threads are built through the real writers (updateThread, setAnswers). Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { answeredSince, heldOwed, owedAnswer, owesNothingSince } from '../../../src/core/org/answered-since.js'
import { threadWordsOf } from '../../../src/core/sessions/user-asks-threads.js'
import { REPLY_DUE_MS, threadOverdue } from '../../../src/core/org/thread-view.js'
import { threadRecheckBody, threadsDueRecheck } from '../../../src/core/org/thread-recheck.js'
import { emptyThreads, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { setAnswers } from '../../../src/core/org/thread-answer-write.js'
import { setThreadsKept } from '../../../src/core/org/threads-kept.js'
import { resultDue } from '../../../src/core/sessions/status-thread-pick.js'

afterEach(() => setThreadsKept(false))

const day = (h: number, m: number, s = 0) => new Date(Date.UTC(2026, 2, 14, h, m, s)).toISOString()
const ms = (iso: string) => Date.parse(iso)
const NODE = 'task:node-1' as const
const ID = 'th-garden'
const HOLD = 'Looking into it.'
const SUB = 'sub-1'
const WORDS = 'The beans go by the shed, a hand apart.'

type Msg = OrgThread['messages'][number]
type Ans = NonNullable<Msg['answer']>
const msg = (id: string, at: string, text: string, answer?: Ans): Msg => ({ id, at, text, via: 'chat', ...(answer ? { answer } : {}) }) as Msg
const held = (at: string, extra: Partial<Ans> = {}): Ans => ({ text: HOLD, at, part: true, interim: true, ...extra }) as Ans

function fileOf(messages: Msg[]): ThreadsFile {
  const t = { id: ID, title: 'Planting plan', state: 'working', createdAt: messages[0]!.at, updatedAt: messages[messages.length - 1]!.at, by: NODE, messages } as OrgThread
  return { ...emptyThreads('node-1'), threads: [t] }
}
const th = (f: ThreadsFile) => f.threads.find((t) => t.id === ID)!
/** A reply card line's write: the summary first (the line, `reply_is`), then its turn's part under his message, filed a second later. */
function replyTurn(f: ThreadsFile, words: string, lineAt: string, under: string, upTo: string, part: Partial<Ans> = {}): ThreadsFile {
  const next = updateThread(f, ID, { state: 'answered', reply: words, reply_is: 'reply' }, NODE, lineAt, undefined, { line: true }).file
  const filedAt = new Date(ms(lineAt) + 1_000).toISOString()
  return setAnswers(next, new Map([[under, { text: words, at: upTo, part: true, ...part } as Ans]]), { upTo, filedAt }).file
}
const dueIds = (t: OrgThread, now: number, tasks: Parameters<typeof threadsDueRecheck>[2] = []) => threadsDueRecheck([t], now, tasks).map((d) => d.thread.id)
const works = (working: boolean, at: string) => (id: string) => (id === SUB ? { working, at } : undefined)

describe('R2-1: interim parts filed with the summary name the messages it answers', () => {
  // A held at 08:01; B at 09:00; the turn answers B, its part filed as interim; the summary at 09:05.
  const start = () => fileOf([
    msg('tm-a', day(8, 0), 'when do the roses go in?', held(day(8, 1))),
    msg('tm-b', day(9, 0), 'and the beans?'),
  ])
  const later = ms(day(9, 5)) + 35 * 60_000

  for (const [name, part] of [['S1, an unsure queue fate', { interim: true }], ['S2, a line that handed B on', { interim: true, handedTo: [SUB] }]] as const) {
    it(`${name}: A stays owed and the thread is due; B is answered past`, () => {
      const t = th(replyTurn(start(), WORDS, day(9, 5), 'tm-b', day(9, 5), part))
      expect(t.replyIs).toBe('reply')
      expect(t.messages[1]!.answer).toMatchObject({ part: true, interim: true })
      expect(answeredSince(t, t.messages[1]!)).toBe(true)
      expect(heldOwed(t, t.messages[0]!)).toBe(true)
      expect(owesNothingSince(t)).toBe(false)
      expect(threadOverdue(t, later, undefined, works(true, day(9, 5)))).not.toBeNull()
      expect(dueIds(t, later)).toEqual([ID])
    })
  }

  it('holding words the same write filed under his only question are answered past (the 31-second case, real writer)', () => {
    const f = fileOf([msg('tm-a', day(6, 40), 'when do I prune the apple tree?')])
    const t = th(replyTurn(f, 'Prune it in late winter, before the buds swell.', day(10, 7, 44), 'tm-a', day(10, 7, 44), { interim: true, text: HOLD }))
    expect(heldOwed(t, t.messages[0]!)).toBe(false)
    expect(dueIds(t, ms(day(10, 7, 44)) + 31_000)).toEqual([])
  })
})

describe('R2-3: a hand-off owed again only by its settle recorded after the summary, never by its task\'s live state', () => {
  const shape = (settledAt?: string): OrgThread => ({
    id: ID, title: 'Planting plan', state: 'answered', createdAt: day(9, 0), updatedAt: day(11, 0), by: NODE,
    reply: 'The roses go by the south fence, and the mulch waits for the first frost.', replyAt: day(11, 0), reply_by: NODE,
    messages: [
      msg('tm-a', day(9, 0), 'which bed gets the roses?', { text: 'The south bed.', at: day(9, 2), part: true } as Ans),
      msg('tm-b', day(9, 10), 'and the beans?', held(day(9, 12), { handedTo: [SUB], handedAsks: ['rq-beans'], ...(settledAt ? { handedSettledAt: settledAt } : {}) })),
      msg('tm-c', day(9, 15), 'what about the mulch?'),
    ],
  }) as OrgThread

  it('settled at 12:00, after the 11:00 summary: its result is due at once', () => {
    const t = shape(day(12, 0))
    expect(resultDue(t, works(false, day(12, 0)))).toBe(true)
    expect(heldOwed(t, t.messages[1]!)).toBe(true)
    expect(threadOverdue(t, ms(day(13, 0)), undefined, works(false, day(12, 0)))).not.toBeNull()
    const done = [{ id: SUB, phase: 'COMPLETE' as const, due_date: undefined, completed_at: day(12, 0) }]
    const due = threadsDueRecheck([t], ms(day(13, 0)), done)
    expect(due.map((d) => d.thread.id)).toEqual([ID])
    expect(threadRecheckBody(due, ms(day(13, 0)))).toContain('"and the beans?"')
  })

  it('no settle recorded: not owed, still working, finished before the summary or seen finished after it', () => {
    const t = shape()
    expect(t.messages[1]!.answer!.handedSettledAt).toBeUndefined()
    for (const work of [works(true, day(12, 0)), works(false, day(10, 30)), works(false, day(12, 0)), undefined]) {
      expect(resultDue(t, work)).toBe(false)
      expect(threadOverdue(t, ms(day(13, 0)), undefined, work)).toBeNull()
    }
    expect(heldOwed(t, t.messages[1]!)).toBe(false)
    const done = [{ id: SUB, phase: 'COMPLETE' as const, due_date: undefined, completed_at: day(12, 0) }]
    expect(threadsDueRecheck([t], ms(day(13, 0)), done)).toEqual([])
  })
})

describe('R2-4: on an answered thread the reminder asks for the summary in new words', () => {
  // A held at 09:01; B answered by a non-interim part filed with the summary at 11:00.
  const SUMMARY = 'The gate is painted a deep green.'
  const start = () => th(replyTurn(fileOf([
    msg('tm-a', day(9, 0), 'how tall should the fence be?', held(day(9, 1))),
    msg('tm-b', day(9, 30), 'what colour should the gate be?'),
  ]), SUMMARY, day(11, 0), 'tm-b', day(11, 0)))
  const fileWith = (t: OrgThread): ThreadsFile => ({ ...emptyThreads('node-1'), threads: [t] })
  const now = ms(day(12, 0)) + REPLY_DUE_MS + 5 * 60_000

  it('the sentence says new words; the same words leave it due, new words end it', () => {
    const t = start()
    const due = threadsDueRecheck([t], now)
    expect(due.map((d) => d.thread.id)).toEqual([ID])
    const body = threadRecheckBody(due, now)
    expect(body).toContain('rewrite the thread\'s summary in new words that cover this question too')
    expect(body).toContain('the same words change nothing')
    // The same words through thread_update: `replyAt` does not move, the reminder stays.
    const same = th(updateThread(fileWith(t), ID, { state: 'answered', reply: SUMMARY }, NODE, day(12, 0)).file)
    expect(same.replyAt).toBe(t.replyAt)
    expect(dueIds(same, now)).toEqual([ID])
    // New words that cover the fence too: the node's word on the whole thread, nothing due.
    const rewritten = th(updateThread(fileWith(t), ID, { state: 'answered', reply: `${SUMMARY} The fence stays at five feet.` }, NODE, day(12, 0)).file)
    expect(rewritten.replyAt).toBe(day(12, 0))
    expect(owesNothingSince(rewritten)).toBe(true)
    expect(dueIds(rewritten, now)).toEqual([])
  })
})

describe('R3-1: a message with nothing filed under it', () => {
  // B at 09:00; A arrives at 09:04:50, queued while the turn runs; the reply's card line answers B only.
  const start = () => fileOf([
    msg('tm-b', day(9, 0), 'and the beans?'),
    msg('tm-a', day(9, 4, 50), 'when do the roses go in?'),
  ])

  it('the summary whose write answered another message leaves it owed: the Stop hook reads it waiting', () => {
    const t = th(replyTurn(start(), WORDS, day(9, 5), 'tm-b', day(9, 5)))
    expect(t.messages[0]!.answer).toMatchObject({ part: true })
    expect(t.messages[1]!.answer).toBeUndefined()
    expect(owedAnswer(t, t.messages[1]!), 'A, nothing filed under it, outside the write').toBe(true)
    expect(owedAnswer(t, t.messages[0]!), 'B, answered by the part').toBe(false)
    const asks = t.messages.map((m) => ({ id: `ask-${m.id}`, at: m.at, text: m.text, via: 'chat', state: 'open' }) as unknown as Parameters<typeof threadWordsOf>[0][number])
    const words = threadWordsOf(asks, [t])
    expect(words.get('ask-tm-a')).toBe('waits')
    expect(words.get('ask-tm-b')).toBe('answered')
  })

  it('a summary of the whole thread (its write filed no part) answers it: the incident\'s newest message', () => {
    const f = updateThread(start(), ID, { state: 'answered', reply: WORDS, reply_is: 'reply' }, NODE, day(9, 5), undefined, { line: true }).file
    const t = th(f)
    expect(owedAnswer(t, t.messages[0]!)).toBe(false)
    expect(owedAnswer(t, t.messages[1]!)).toBe(false)
  })
})
