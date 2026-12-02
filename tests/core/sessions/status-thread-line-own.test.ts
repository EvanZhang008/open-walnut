/**
 * Member 3 of the class "a card line replaces the node's fuller word" (2026-12-02, production: a
 * later turn's answered line, 240 characters, replaced the summary the node's thread_update had
 * written: how to use the feature, what was left, the path of its proof video).
 * src/core/sessions/status-thread-line.ts answeredSummary, with threads_line_words_current on:
 *
 *   an answered or done line over an answered card that holds the node's own result puts its words
 *   ABOVE that result, kept whole (the `words_over` mark), and the next line replaces only the words;
 *   words the card says already are `same`; no room for both is `kept_result`, with the room;
 *   a done line's kind is judged on the card as it will stand (a kept proof is something to see).
 *   As before: the switch off, a line's own summary, a message of his newer than the summary, a card
 *   Walnut closed on his own word.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { emptyThreads, fileMessage, setAnswers, THREAD_REPLY_MAX, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { setSettle } from '../../../src/core/org/thread-settle.js'
import { lineOutcome, planThreadWrites, setLineWordsCurrent, type StatusThreadLine } from '../../../src/core/sessions/status-thread-line.js'
import { refusal, refusalText } from '../../../src/core/org/reply-card-told.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 2, 7, min)).toISOString()
const NODE = 'task:bike-1' as const
const OP = 'The bike rack is up. Use: lift the front wheel into the hook, then lock the frame to the rail. Left: the second hook, due Thursday. Proof video: /tmp/bike/rack-demo.mp4'
const WORDS = 'Rack is up and in use.'
const HEAD = '**Earlier on this card:**'

afterEach(() => { setLineWordsCurrent(false); setSettle(false) })

/** His request, answered, and the node's own thread_update summary on its card (minute 2). */
function byOp(reply = OP): { f: ThreadsFile; id: string } {
  let f = fileMessage(emptyThreads('bike-1'), { text: 'can you put up the bike rack?', via: 'chat', at: at(0) }).file
  const id = f.threads[0].id
  f = setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: 'Putting it up now.', at: at(1) }]])).file
  return { f: updateThread(f, id, { title: 'Bike rack', state: 'answered', reply }, NODE, at(2), { sid: 'bike-session' }).file, id }
}
const of = (f: ThreadsFile, id: string): OrgThread => f.threads.find((t) => t.id === id)!
const line = (t: OrgThread, state: StatusThreadLine['state'], progress?: string): StatusThreadLine =>
  ({ id: t.id, title: t.title, state, ...(progress ? { progress } : {}), upTo: t.messages[t.messages.length - 1]?.id ?? '' })
/** One line planned and written as writeOwnThreads writes it. */
function write(f: ThreadsFile, id: string, state: StatusThreadLine['state'], words: string, when: string): ThreadsFile {
  const plan = planThreadWrites(f, [line(of(f, id), state, words)], [])
  expect(plan.outcomes[0]?.why, words).toBe('written')
  return updateThread(f, id, plan.writes[0].patch, NODE, when, undefined, { line: true }).file
}

describe('with the switch on, an answered or done line over the node\'s own result', () => {
  it('an answered line puts its words above the whole result; a second one replaces only the words', () => {
    setLineWordsCurrent(true)
    const { f, id } = byOp()
    expect(lineOutcome(of(f, id), line(of(f, id), 'answered', WORDS))).toEqual({ patch: { state: 'answered', reply: `${WORDS}\n\n${HEAD} ${OP}`, words_over: OP }, why: 'written' })
    let g = write(f, id, 'answered', WORDS, at(10))
    expect(of(g, id).reply).toBe(`${WORDS}\n\n${HEAD} ${OP}`)
    g = write(g, id, 'answered', 'The second hook came early; both are up.', at(12))
    expect(of(g, id).reply).toBe(`The second hook came early; both are up.\n\n${HEAD} ${OP}`)
    expect(of(g, id).reply!.split(HEAD)).toHaveLength(2)
  })

  it('a done line does the same, and a kept proof makes it something to see, never the finished kind', () => {
    setLineWordsCurrent(true)
    setSettle(true)
    const { f, id } = byOp()
    const plan = lineOutcome(of(f, id), line(of(f, id), 'done', 'All done.'))
    expect(plan).toEqual({ patch: { state: 'answered', reply: `All done.\n\n${HEAD} ${OP}`, words_over: OP }, why: 'written' })
    expect(plan.patch).not.toHaveProperty('line_done', true)
  })

  it('words the card says already are same; words that do not fit with the whole result are kept_result, with their room', () => {
    setLineWordsCurrent(true)
    const { f, id } = byOp()
    expect(lineOutcome(of(f, id), line(of(f, id), 'answered', 'The bike rack is up.'))).toEqual({ patch: null, why: 'same' })
    const big = byOp('x'.repeat(THREAD_REPLY_MAX - 20))
    const out = lineOutcome(of(big.f, big.id), line(of(big.f, big.id), 'answered', WORDS))
    expect(out).toMatchObject({ patch: null, why: 'kept_result' })
    expect((out as { room?: number }).room).toBeLessThan(WORDS.length)
  })
})

describe('a result he has read, or one too long for words above it', () => {
  it('once he has read the result the words are the summary, however long that result is', () => {
    setLineWordsCurrent(true)
    for (const reply of [OP, 'y'.repeat(THREAD_REPLY_MAX - 20)]) {
      const { f, id } = byOp(reply)
      const read = updateThread(f, id, { known: 'all' }, 'human', at(4)).file
      expect(lineOutcome(of(read, id), line(of(read, id), 'answered', WORDS)).patch).toEqual({ state: 'answered', reply: WORDS })
      expect(lineOutcome(of(read, id), line(of(read, id), 'done', WORDS)).patch).toMatchObject({ state: 'answered', reply: WORDS })
    }
  })

  it('unread and filling the card: kept_result with room 0, told to write the whole card with thread_update', async () => {
    setLineWordsCurrent(true)
    const { f, id } = byOp('z'.repeat(THREAD_REPLY_MAX - 5))
    const out = lineOutcome(of(f, id), line(of(f, id), 'answered', WORDS))
    expect(out).toEqual({ patch: null, why: 'kept_result', room: 0 })
    const told = await refusalText(refusal.unwritten(id, 'kept_result', undefined, 0))
    expect(told).toContain('(0 characters)')
    expect(told).toContain(`thread_update {"id":"${id}","state":"answered"`)
    expect(told).toContain('within 2,000 characters')
  })
})

describe('as before: the words are the summary', () => {
  it('with the switch off', () => {
    const { f, id } = byOp()
    expect(lineOutcome(of(f, id), line(of(f, id), 'answered', WORDS)).patch).toEqual({ state: 'answered', reply: WORDS })
    expect(lineOutcome(of(f, id), line(of(f, id), 'done', WORDS)).patch).toEqual({ state: 'answered', reply: WORDS })
  })

  it('over a line\'s own summary, or once a message of his is newer than the summary', () => {
    setLineWordsCurrent(true)
    const { f, id } = byOp()
    const lined = updateThread(f, id, { reply: 'Rack ordered.' }, NODE, at(5), undefined, { line: true }).file
    expect(lineOutcome(of(lined, id), line(of(lined, id), 'answered', WORDS)).patch).toEqual({ state: 'answered', reply: WORDS })
    const his = fileMessage(f, { text: 'and the second hook?', via: 'follow-up', at: at(6), threadId: id }).file
    expect(lineOutcome(of(his, id), line(of(his, id), 'answered', WORDS)).patch).toEqual({ state: 'answered', reply: WORDS })
  })
})
