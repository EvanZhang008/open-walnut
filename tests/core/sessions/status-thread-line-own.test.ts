/**
 * Member 3 of the class "a card line replaces the node's fuller word" (2026-12-02, production: a
 * later turn's answered line, 240 characters, replaced the summary the node's thread_update had
 * written: how to use the feature, what was left, the path of its proof video).
 * src/core/sessions/status-thread-line.ts lineSummary, with threads_line_words_current on:
 *
 *   an answered or done line over an answered card that holds the node's own result he has not read
 *   writes its words alone and marks the card (`words_over`): that result stands as a reply of its own;
 *   words the card says already are `same`; a done line over such a result is never the finished kind.
 *   As before: the switch off, a line's own summary, a message of his newer than the summary, a card
 *   Walnut closed on his own word.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { emptyThreads, fileMessage, setAnswers, THREAD_REPLY_MAX, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { lineOutcome, planThreadWrites, setLineWordsCurrent, type StatusThreadLine } from '../../../src/core/sessions/status-thread-line.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 2, 7, min)).toISOString()
const NODE = 'task:bike-1' as const
const OP = 'The bike rack is up. Use: lift the front wheel into the hook, then lock the frame to the rail. Left: the second hook, due Thursday. Proof video: /tmp/bike/rack-demo.mp4'
const WORDS = 'Rack is up and in use.'

afterEach(() => { setLineWordsCurrent(false); })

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
  it('an answered line writes its words, marked as over a result; so does a second one', () => {
    setLineWordsCurrent(true)
    const { f, id } = byOp()
    expect(lineOutcome(of(f, id), line(of(f, id), 'answered', WORDS))).toEqual({ patch: { state: 'answered', reply: WORDS, words_over: true }, why: 'written' })
    let g = write(f, id, 'answered', WORDS, at(10))
    expect(of(g, id)).toMatchObject({ reply: WORDS, wordsOver: { at: at(10), resultAt: at(2) } })
    g = write(g, id, 'answered', 'The second hook came early; both are up.', at(12))
    expect(of(g, id)).toMatchObject({ reply: 'The second hook came early; both are up.', wordsOver: { at: at(12), resultAt: at(2) } })
  })

  it('a done line does the same, and a result he has not read under it makes it never the finished kind', () => {
    setLineWordsCurrent(true)
    const { f, id } = byOp()
    const plan = lineOutcome(of(f, id), line(of(f, id), 'done', 'All done.'))
    expect(plan).toEqual({ patch: { state: 'answered', reply: 'All done.', words_over: true }, why: 'written' })
    expect(plan.patch).not.toHaveProperty('line_done', true)
  })

  it('words the card says already are same; a result that fills the card takes no words off a line', () => {
    setLineWordsCurrent(true)
    const { f, id } = byOp()
    expect(lineOutcome(of(f, id), line(of(f, id), 'answered', 'The bike rack is up.'))).toEqual({ patch: null, why: 'same' })
    const big = byOp('x'.repeat(THREAD_REPLY_MAX - 20))
    expect(lineOutcome(of(big.f, big.id), line(of(big.f, big.id), 'answered', WORDS)).patch).toEqual({ state: 'answered', reply: WORDS, words_over: true })
  })
})

describe('a result he has read', () => {
  it('once he has read the result the words are the summary, however long that result is', () => {
    setLineWordsCurrent(true)
    for (const reply of [OP, 'y'.repeat(THREAD_REPLY_MAX - 20)]) {
      const { f, id } = byOp(reply)
      const read = updateThread(f, id, { known: 'all' }, 'human', at(4)).file
      expect(lineOutcome(of(read, id), line(of(read, id), 'answered', WORDS)).patch).toEqual({ state: 'answered', reply: WORDS })
      expect(lineOutcome(of(read, id), line(of(read, id), 'done', WORDS)).patch).toMatchObject({ state: 'answered', reply: WORDS })
    }
  })
})

describe('as before: the words are the summary', () => {
  it('with the switch off', () => {
    const { f, id } = byOp()
    expect(lineOutcome(of(f, id), line(of(f, id), 'answered', WORDS)).patch).toEqual({ state: 'answered', reply: WORDS })
    expect(lineOutcome(of(f, id), line(of(f, id), 'done', WORDS)).patch).toEqual({ state: 'answered', reply: WORDS, line_done: true })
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
