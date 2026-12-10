/**
 * "Still waits" travels as the server's mark (still-waits.ts): computed once, on the whole thread, and
 * sent per message as `result_since` (src/web/routes/org-threads-v1.ts). A client reads the mark
 * (toldWaits), never its own copy, which can be a window of the thread (review r1, m5); a message with
 * no mark reads as the record, so an older server and the phone keep today's words. And a summary
 * the node wrote itself through the op (thread_update with a reply and state answered) is a result of
 * its own (review r1, M3), built here through the real writers. Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { byMessage, partAnswers } from '../../../src/core/org/reply-part-answers.js'
import { resetReadMarks } from '../../../src/core/org/reply-turn-read.js'
import { readCardTags } from '../../../src/lib/card-tag.js'
import { emptyThreads, fileMessage, setAnswers, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { waitsForAnswer } from '../../../src/core/org/thread-answer-facts.js'
import { resultSinceIds, stillWaits, toldWaits, withResultSince } from '../../../src/core/org/still-waits.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 3, 9, min)).toISOString()
const BY = 'task:lead-1' as const
const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
afterEach(() => { inForce(false); resetReadMarks() })
const fileParts = (f: ThreadsFile, reply: string, turn: { after?: string; upTo: string }) =>
  setAnswers(f, byMessage(partAnswers(f, readCardTags(reply, { reply: true }).cards, () => true, turn, turn.upTo), { sid: 'S1', host: '__local__' })).file
const thread = (f: ThreadsFile, id: string): OrgThread => f.threads.find((t) => t.id === id)!
const HOLD = 'Looking into the fence height.'
const RESULT = 'The fence is 1.2 metres of welded mesh, posts every two metres.'

/** q1 "how tall should the fence be?" held by a working line, written through the card-line path. */
function held(): { f: ThreadsFile; id: string } {
  inForce(true)
  const f = fileMessage(emptyThreads('lead-1'), { text: 'how tall should the fence be?', via: 'chat', sid: 'S1', at: at(1) }).file
  const id = f.threads[0]!.id
  return { f: fileParts(f, `${HOLD}\n<walnut-card thread="${id}" state="working"/>`, { after: at(0), upTo: at(2) }), id }
}

describe('a summary the node wrote itself, through the op, is its result (review r1, M3)', () => {
  /** q1 held, then q2 "what colour should the gate be?" asked: the store fills no holding words while q2 waits (mayFillHeld). */
  const heldThenAsked = () => {
    const { f, id } = held()
    return { f: fileMessage(f, { text: 'what colour should the gate be?', via: 'chat', sid: 'S1', threadId: id, at: at(5) }).file, id }
  }

  it('q1 held and q2 asked, then thread_update with the result as the summary and state answered: neither waits as he is told', () => {
    const { f, id } = heldThenAsked()
    const t = thread(updateThread(f, id, { reply: RESULT, state: 'answered' }, BY, at(20)).file, id)
    const [q1, q2] = t.messages
    // The store keeps q1's holding words and q2 with no answer: the record still holds both waiting.
    expect(q1!.answer?.interim).toBe(true)
    expect(q2!.answer).toBeUndefined()
    expect(stillWaits(t, q1!)).toBe(false)
    expect(stillWaits(t, q2!)).toBe(false)
    expect([...resultSinceIds(t)].sort()).toEqual([q1!.id, q2!.id].sort())
  })

  it('q1 held alone: the same summary fills its holding words in the store, and nothing waits either', () => {
    const { f, id } = held()
    const t = thread(updateThread(f, id, { reply: RESULT, state: 'answered' }, BY, at(20)).file, id)
    expect(stillWaits(t, t.messages[0]!)).toBe(false)
  })

  it('the opposite: the same words as a status line\'s routine summary answer nothing', () => {
    const { f, id } = heldThenAsked()
    const t = thread(updateThread(f, id, { reply: RESULT, state: 'working' }, BY, at(20), undefined, { line: true }).file, id)
    expect(t.messages[0]!.answer?.interim).toBe(true)
    expect(t.messages.map((m) => stillWaits(t, m))).toEqual([true, true])
  })

  it('the opposite: a summary on a card still at work answers nothing', () => {
    const { f, id } = heldThenAsked()
    const t = thread(updateThread(f, id, { reply: RESULT, state: 'working' }, BY, at(20)).file, id)
    expect(t.messages[0]!.answer?.interim).toBe(true)
    expect(t.messages.map((m) => stillWaits(t, m))).toEqual([true, true])
  })
})

describe('the mark: computed on the whole thread, read by every client', () => {
  /** q1 held, then q2 asked and answered with the result: q1's holding words the node answered past. */
  function answeredPast(): OrgThread {
    const { f, id } = held()
    const g = fileMessage(f, { text: 'what colour should the gate be?', via: 'chat', sid: 'S1', threadId: id, at: at(5) }).file
    return thread(fileParts(g, `Paint the gate green.\n<walnut-card thread="${id}" state="answered"/>`, { after: at(4), upTo: at(10) }), id)
  }

  it('marks only a message the record holds waiting that the node answered past', () => {
    const t = answeredPast()
    const [q1, q2] = t.messages
    expect(q1!.answer?.interim).toBe(true)
    expect(waitsForAnswer(t, q1!)).toBe(true)
    expect([...resultSinceIds(t)]).toEqual([q1!.id])
    const sent = withResultSince(t)
    expect(sent.messages.map((m) => (m as { result_since?: true }).result_since ?? false)).toEqual([true, false])
    expect(toldWaits(sent, sent.messages[0]!)).toBe(false)
    expect(toldWaits(sent, sent.messages[1]!)).toBe(waitsForAnswer(t, q2!))
  })

  it('a cut of the thread (a window without the later result) carries the mark the whole thread gives', () => {
    const t = answeredPast()
    const cut = { ...t, messages: t.messages.slice(0, 1) }
    // Judged on the cut alone, the later result is out of sight: q1 would read as still waiting.
    expect(stillWaits(cut, cut.messages[0]!)).toBe(true)
    const sent = withResultSince(cut, t)
    expect(toldWaits(sent, sent.messages[0]!)).toBe(false)
  })

  it('no mark reads as the record: an older server, or the phone before it reads the mark, keeps today\'s words', () => {
    const t = answeredPast()
    expect(toldWaits(t, t.messages[0]!)).toBe(waitsForAnswer(t, t.messages[0]!))
    expect(toldWaits(t, t.messages[0]!)).toBe(true)
  })

  it('the mark is never stored: the writers\' thread carries none', () => {
    const t = answeredPast()
    expect(t.messages.some((m) => 'result_since' in m)).toBe(false)
  })
})
