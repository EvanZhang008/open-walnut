/**
 * Every question keeps its own answer (threads_reply_is_card, phase 2; src/core/org/reply-part-answers.ts,
 * threads-model.ts setAnswers and answerShareable): a line's part is filed as the answer under each
 * message of his in its thread the turn answered, the whole reply read from the chat never goes over
 * it (in either order), and a part is never "one reply to this and another thread". With no part
 * written (the switch off, a reply with no line) every answer is filed as before. Invented garden data.
 */
import { describe, it, expect } from 'vitest'
import { byMessage, partAnswers } from '../../../src/core/org/reply-part-answers.js'
import { readCardTags } from '../../../src/lib/card-tag.js'
import { answerShareable, emptyThreads, fileMessage, normalizeThreads, setAnswers, updateThread, THREAD_ANSWER_MAX, type ThreadAnswer, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { markAnswered } from '../../../src/core/org/thread-answered-check.js'
import { waitsOnHim } from '../../../src/core/org/thread-settle.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 3, 9, min)).toISOString()
const BY = 'task:lead-1' as const
const SAW = () => true
/** This turn: after minute 3, up to minute 10. */
const TURN = { after: at(3), upTo: at(10) }
const FENCE = 'The fence is two metres of welded mesh; the posts go in on Monday.'
const SEEDS = 'Order Charlotte seed potatoes, about 5 kg, before Friday.'
const WHOLE = `${FENCE}\n\n${SEEDS}`

/** "fence" (his question at 1, answered at 2, a follow-up at 5) and "seeds" (his question at 6). */
function twoThreads(): { f: ThreadsFile; fence: string; seeds: string } {
  let f = fileMessage(emptyThreads('lead-1'), { text: 'how tall should the fence be?', via: 'chat', at: at(1) }).file
  const fence = f.threads[0].id
  f = setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: 'Two metres.', at: at(2) }]])).file
  f = fileMessage(f, { text: 'and which wire?', via: 'chat', threadId: fence, at: at(5) }).file
  f = fileMessage(f, { text: 'separately: which seed potatoes?', via: 'chat', at: at(6) }).file
  const seeds = f.threads.find((t) => t.id !== fence)!.id
  return { f, fence, seeds }
}
const cardsOf = (reply: string) => readCardTags(reply, { reply: true }).cards
const msgs = (f: ThreadsFile, id: string) => f.threads.find((t) => t.id === id)!.messages
const fileParts = (f: ThreadsFile, reply: string, turn = TURN) => setAnswers(f, byMessage(partAnswers(f, cardsOf(reply), SAW, turn, turn.upTo), { sid: 'lead-session', host: '__local__' })).file

describe('a line\'s part is the answer under his messages the turn answered', () => {
  it('one reply for two threads: each thread\'s message carries its own part, never the other\'s words', () => {
    const { f, fence, seeds } = twoThreads()
    const next = fileParts(f, `${FENCE}\n<walnut-card thread="${fence}" state="answered"/>\n${SEEDS}\n<walnut-card thread="${seeds}" state="answered"/>`)
    const [q, follow] = msgs(next, fence)
    // The earlier exchange keeps its own answer: the part goes only under this turn's message.
    expect(q.answer).toMatchObject({ text: 'Two metres.', at: at(2) })
    expect(q.answer!.part).toBeUndefined()
    expect(follow.answer).toEqual({ text: FENCE, at: at(10), part: true, sid: 'lead-session', host: '__local__' })
    expect(msgs(next, seeds)[0].answer).toEqual({ text: SEEDS, at: at(10), part: true, sid: 'lead-session', host: '__local__' })
    expect(JSON.stringify(next.threads.find((t) => t.id === fence))).not.toContain('Charlotte')
    expect(JSON.stringify(next.threads.find((t) => t.id === seeds))).not.toContain('welded')
  })

  it('q1 and q2 typed in a row, one reply: one answer for both', () => {
    let f = fileMessage(emptyThreads('lead-1'), { text: 'how tall should the fence be?', via: 'chat', at: at(4) }).file
    const fence = f.threads[0].id
    f = fileMessage(f, { text: 'and which wire?', via: 'chat', threadId: fence, at: at(5) }).file
    const next = fileParts(f, `${FENCE}\n<walnut-card thread="${fence}" state="answered"/>`)
    const [q1, q2] = msgs(next, fence)
    expect(q1.answer).toEqual(q2.answer)
    expect(q1.answer).toMatchObject({ text: FENCE, part: true })
  })

  it('two lines with nothing between them share one part: both threads get those words', () => {
    const { f, fence, seeds } = twoThreads()
    const next = fileParts(f, `${WHOLE}\n<walnut-card thread="${fence}" state="answered"/>\n<walnut-card thread="${seeds}" state="answered"/>`)
    expect(msgs(next, fence)[1].answer?.text).toBe(WHOLE)
    expect(msgs(next, seeds)[0].answer?.text).toBe(WHOLE)
  })

  it('nothing is filed for a line with no words, a merge or close line, a closed thread, or a turn that answered no message there', () => {
    const { f, fence, seeds } = twoThreads()
    expect(partAnswers(f, cardsOf(`<walnut-card thread="${fence}" state="answered" summary="Two metres of mesh."/>`), SAW, TURN, TURN.upTo)).toEqual([])
    expect(partAnswers(f, cardsOf(`Joined.\n<walnut-card thread="${seeds}" merge="${fence}"/>`), SAW, TURN, TURN.upTo)).toEqual([])
    expect(partAnswers(f, cardsOf(`Closed.\n<walnut-card thread="${seeds}" state="done" words="close it"/>`), SAW, TURN, TURN.upTo)).toEqual([])
    const closed = updateThread(f, seeds, { close: 'acked' }, 'human', at(7)).file
    expect(partAnswers(closed, cardsOf(`${SEEDS}\n<walnut-card thread="${seeds}" state="answered"/>`), SAW, TURN, TURN.upTo)).toEqual([])
    // A later turn (after minute 6): no message of his there is in it.
    expect(partAnswers(f, cardsOf(`${SEEDS}\n<walnut-card thread="${seeds}" state="working"/>`), SAW, { after: at(6), upTo: at(12) }, at(12))).toEqual([])
    // A message the reply did not see (its line still queued) is not its.
    expect(partAnswers(f, cardsOf(`${SEEDS}\n<walnut-card thread="${seeds}" state="answered"/>`), () => false, TURN, TURN.upTo)).toEqual([])
  })

  it('a part over the cap is kept up to it and marked cut', () => {
    const { f, seeds } = twoThreads()
    const long = `${'The seed potatoes chit on the windowsill for six weeks. '.repeat(400).trim()}`
    expect(long.length).toBeGreaterThan(THREAD_ANSWER_MAX)
    const [p] = partAnswers(f, cardsOf(`${long}\n<walnut-card thread="${seeds}" state="answered"/>`), SAW, TURN, TURN.upTo)
    expect(p.answer.clipped).toBe(true)
    expect(p.answer.text.length).toBeLessThanOrEqual(THREAD_ANSWER_MAX)
  })
})

describe('the one rule that keeps a part (setAnswers)', () => {
  const whole: ThreadAnswer = { text: WHOLE, at: at(9) }
  const part: ThreadAnswer = { text: FENCE, at: at(10), part: true }

  it('the whole reply filed first, then the part: the part takes its place', () => {
    const { f, fence } = twoThreads()
    const id = msgs(f, fence)[1].id
    const first = setAnswers(f, new Map([[id, whole]])).file
    expect(msgs(setAnswers(first, new Map([[id, part]])).file, fence)[1].answer).toEqual(part)
  })

  it('the part filed first: the chat\'s whole reply and the answered check\'s replace both leave it', () => {
    const { f, fence } = twoThreads()
    const id = msgs(f, fence)[1].id
    const first = setAnswers(f, new Map([[id, part]])).file
    expect(setAnswers(first, new Map([[id, whole]])).changed).toEqual([])
    expect(setAnswers(first, new Map([[id, { ...whole, judged: true }]]), { replace: true }).changed).toEqual([])
    // A later part never goes over an earlier one either: each exchange keeps its own words.
    expect(setAnswers(first, new Map([[id, { ...part, text: 'Other words.' }]])).changed).toEqual([])
  })

  it('the answered check writes nothing on a thread whose question holds a part', () => {
    let f = fileMessage(emptyThreads('lead-1'), { text: 'which wire for the fence?', via: 'chat', at: at(1) }).file
    const id = f.threads[0].id
    f = setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: 'Looking into the wire now.', at: at(2), part: true }]])).file
    f = updateThread(f, id, { state: 'working', reply: 'Looking into the wire now.' }, BY, at(2), undefined, { line: true }).file
    const r = markAnswered(f, id, { text: 'Welded mesh, 2 m.', at: at(8) }, at(9), at(0))
    expect(r.out).toBe(false)
    expect(r.file).toBe(f)
  })

  it('with no part written, every answer is filed as before', () => {
    const { f, fence } = twoThreads()
    const id = msgs(f, fence)[1].id
    const first = setAnswers(f, new Map([[id, whole]])).file
    // The chat's read keeps the first; the answered check's replace takes its place, as today.
    expect(setAnswers(first, new Map([[id, { text: 'Other.', at: at(11) }]])).changed).toEqual([])
    expect(msgs(setAnswers(first, new Map([[id, { text: 'Other.', at: at(11), judged: true }]]), { replace: true }).file, fence)[1].answer).toEqual({ text: 'Other.', at: at(11), judged: true })
  })
})

describe('a part is never shared with another thread', () => {
  it('answerShareable: a whole reply may be, a part never', () => {
    expect(answerShareable({})).toBe(true)
    expect(answerShareable({ part: true })).toBe(false)
    expect(answerShareable(undefined)).toBe(false)
  })

  it('the settle rule: one whole reply under two threads stays shared_answer; one part two lines shared is not', () => {
    const { f, fence, seeds } = twoThreads()
    const answered = (x: ThreadsFile) => [fence, seeds].reduce((g, id) => updateThread(g, id, { state: 'answered' }, BY, at(11), undefined, { line: true }).file, x)
    const ids = [msgs(f, fence)[1].id, msgs(f, seeds)[0].id]
    const wholeBoth = answered(setAnswers(f, new Map(ids.map((id) => [id, { text: WHOLE, at: at(10) }]))).file)
    expect(waitsOnHim(wholeBoth.threads.find((t) => t.id === seeds)!, wholeBoth, { now: Date.parse(at(12)) })).toBe('shared_answer')
    const partBoth = answered(setAnswers(f, new Map(ids.map((id) => [id, { text: WHOLE, at: at(10), part: true }]))).file)
    expect(waitsOnHim(partBoth.threads.find((t) => t.id === seeds)!, partBoth, { now: Date.parse(at(12)) })).not.toBe('shared_answer')
  })
})

describe('older data and a rollback', () => {
  it('a part reads back as an ordinary answer (text, at) with its mark kept; one without the mark reads as before', () => {
    const { f, fence } = twoThreads()
    const id = msgs(f, fence)[1].id
    const stored = JSON.parse(JSON.stringify(setAnswers(f, new Map([[id, { text: FENCE, at: at(10), part: true, sid: 'lead-session' }]])).file))
    const back = normalizeThreads(stored, 'lead-1')
    expect(msgs(back, fence)[1].answer).toMatchObject({ text: FENCE, at: at(10), part: true })
    delete stored.threads.find((t: { id: string }) => t.id === fence).messages[1].answer.part
    expect(msgs(normalizeThreads(stored, 'lead-1'), fence)[1].answer!.part).toBeUndefined()
  })
})
