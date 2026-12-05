/**
 * Every question keeps its own answer (threads_reply_is_card, phase 2; src/core/org/reply-part-answers.ts,
 * threads-model.ts setAnswers and answerShareable): a line's part is filed as the answer under each
 * message of his in its thread the turn answered, the whole reply read from the chat never goes over
 * it (in either order), and a part is never "one reply to this and another thread". With no part
 * written (the switch off, a reply with no line) every answer is filed as before. Invented garden data.
 */
import { describe, it, expect } from 'vitest'
import { byMessage, heldBackAnswers, partAnswers } from '../../../src/core/org/reply-part-answers.js'
import { queueFateOf, type QueueRowSeen } from '../../../src/core/org/reply-queue-taken.js'
import { cardOpenLine, cardTagLine, readCardTags } from '../../../src/lib/card-tag.js'
import { answerShareable, emptyThreads, fileMessage, normalizeThreads, setAnswers, updateThread, THREAD_ANSWER_MAX, type ThreadAnswer, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { markAnswered } from '../../../src/core/org/thread-answered-check.js'
import { waitsOnHim } from '../../../src/core/org/thread-settle.js'
import { ackAnswerOn } from '../../../src/core/org/thread-answer-ack.js'
import { overdueLine, OVERDUE_SHOW_MS, REPLY_DUE_MS, threadOverdue } from '../../../src/core/org/thread-view.js'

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

describe('a holding part is not the answer (phase 2c)', () => {
  const T1 = { after: at(0), upTo: at(10) }
  const T2 = { after: at(10), upTo: at(20) }
  const HOLD = 'On it: pricing the wire at the yard now.'
  const HOLD2 = 'Still on it: the yard calls back after lunch.'
  const RESULT = 'Welded mesh, 2 m, 140 for the whole north side; posts on Monday.'
  /** His question at 1 in a new thread; the first turn answers it with a working line and words. */
  function held(): { f: ThreadsFile; id: string } {
    const f = fileMessage(emptyThreads('lead-1'), { text: 'which wire for the fence, and what does it cost?', via: 'chat', at: at(1) }).file
    const id = f.threads[0].id
    return { f: fileParts(f, `${HOLD}\n<walnut-card thread="${id}" state="working"/>`, T1), id }
  }

  it('a working line\'s part is marked holding; an answered, done or needs line\'s part is not', () => {
    const { f, id } = held()
    expect(msgs(f, id)[0].answer).toMatchObject({ text: HOLD, part: true, interim: true })
    for (const state of ['answered', 'done', 'needs']) {
      const g = fileMessage(emptyThreads('lead-1'), { text: 'which wire?', via: 'chat', at: at(1) }).file
      const [p] = partAnswers(g, cardsOf(`${RESULT}\n<walnut-card thread="${g.threads[0].id}" state="${state}"${state === 'needs' ? ' ask="Order the mesh?" options="Order; Wait" kind="spending" why="it costs money"' : ''}/>`), SAW, T1, T1.upTo)
      expect(p.answer.interim, state).toBeUndefined()
    }
    const g = fileMessage(emptyThreads('lead-1'), { text: 'which wire?', via: 'chat', at: at(1) }).file
    const [p] = partAnswers(g, cardsOf(`${HOLD}\n<walnut-card thread="${g.threads[0].id}" state="waiting"/>`), SAW, T1, T1.upTo)
    expect(p.answer.interim).toBe(true)
  })

  it('q1, a working line, then a later turn\'s answered line with no new message: q1\'s answer is the result, the holding words gone, one exchange', () => {
    const { f, id } = held()
    const next = fileParts(f, `${RESULT}\n<walnut-card thread="${id}" state="answered"/>`, T2)
    expect(msgs(next, id)).toHaveLength(1)
    expect(msgs(next, id)[0].answer).toMatchObject({ text: RESULT, at: at(20), part: true })
    expect(msgs(next, id)[0].answer!.interim).toBeUndefined()
    expect(JSON.stringify(next)).not.toContain('pricing the wire')
  })

  it('q1 held, q2 typed, then an answered line: the result goes under q2, the turn\'s newer question; q1 keeps its holding words (review round 2, M1)', () => {
    const { f, id } = held()
    const g = fileMessage(f, { text: 'and is it rabbit proof?', via: 'chat', threadId: id, at: at(12) }).file
    const next = fileParts(g, `${RESULT}\n<walnut-card thread="${id}" state="answered"/>`, T2)
    const [q1, q2] = msgs(next, id)
    expect(q2.answer).toMatchObject({ text: RESULT, part: true })
    expect(q1.answer).toMatchObject({ text: HOLD, part: true, interim: true })
  })

  it('two working lines in a row: the newer holding words are under q1, still holding', () => {
    const { f, id } = held()
    const next = fileParts(f, `${HOLD2}\n<walnut-card thread="${id}" state="working"/>`, T2)
    expect(msgs(next, id)[0].answer).toMatchObject({ text: HOLD2, part: true, interim: true })
  })

  it('a real part is never replaced: not by a later part, the chat\'s whole reply or the answered check', () => {
    const { f, id } = held()
    const answered = fileParts(f, `${RESULT}\n<walnut-card thread="${id}" state="answered"/>`, T2)
    const q = msgs(answered, id)[0].id
    // A later turn's line: q1 is neither this turn's message nor a holding one.
    expect(partAnswers(answered, cardsOf(`Other words.\n<walnut-card thread="${id}" state="answered"/>`), SAW, { after: at(20), upTo: at(30) }, at(30))).toEqual([])
    expect(setAnswers(answered, new Map([[q, { text: 'Other words.', at: at(30), part: true }]])).changed).toEqual([])
    expect(setAnswers(answered, new Map([[q, { text: WHOLE, at: at(30) }]])).changed).toEqual([])
    expect(setAnswers(answered, new Map([[q, { text: WHOLE, at: at(30), judged: true }]]), { replace: true }).changed).toEqual([])
  })

  it('a real part gives way only to its own turn\'s other words: a part, filed again with the time the earlier read filed it (review round 1, S2)', () => {
    const { f, id } = held()
    const answered = fileParts(f, `${RESULT}\n<walnut-card thread="${id}" state="answered"/>`, T2)
    const q = msgs(answered, id)[0]
    const filedAt = q.answer!.at
    const fuller = { text: `${RESULT} And a fuller word.`, at: at(30), part: true }
    expect(setAnswers(answered, new Map([[q.id, fuller]]), { again: at(29) }).changed).toEqual([])
    expect(setAnswers(answered, new Map([[q.id, { text: WHOLE, at: at(30) }]]), { again: filedAt }).changed).toEqual([])
    const next = setAnswers(answered, new Map([[q.id, fuller]]), { again: filedAt })
    expect(next.changed).toEqual([id])
    expect(msgs(next.file, id)[0].answer).toMatchObject({ text: fuller.text, part: true })
  })

  it('the chat\'s whole reply (another thread\'s turn) never replaces a holding part', () => {
    const { f, id } = held()
    const q = msgs(f, id)[0].id
    expect(setAnswers(f, new Map([[q, { text: WHOLE, at: at(15) }]])).changed).toEqual([])
    expect(msgs(f, id)[0].answer?.text).toBe(HOLD)
  })

  it('a thread_update summary that answers the thread replaces the holding part under q1; one that keeps it working does not', () => {
    const { f, id } = held()
    const working = updateThread(f, id, { state: 'working', reply: 'Still pricing the wire.' }, BY, at(14)).file
    expect(msgs(working, id)[0].answer?.text).toBe(HOLD)
    const answered = updateThread(f, id, { state: 'answered', reply: RESULT }, BY, at(15), { sid: 'lead-session' }).file
    expect(msgs(answered, id)[0].answer).toEqual({ text: RESULT, at: at(15), part: true, sid: 'lead-session' })
    // His own edit of the card is no answer.
    expect(msgs(updateThread(f, id, { state: 'answered', reply: RESULT }, 'human', at(15)).file, id)[0].answer?.text).toBe(HOLD)
  })

  it('his Acknowledge of a held question waits for the result, and acknowledges the result once it replaced the holding words', () => {
    const { f, id } = held()
    const q = msgs(f, id)[0].id
    expect(ackAnswerOn(f.threads[0], q, at(15))).toMatchObject({ ok: false, code: 'no_answer' })
    const next = fileParts(f, `${RESULT}\n<walnut-card thread="${id}" state="answered"/>`, T2)
    const ack = ackAnswerOn(next.threads.find((t) => t.id === id)!, q, at(25))
    expect(ack).toMatchObject({ ok: true, answer: { text: RESULT, at: at(20) }, last: true })
  })

  it('the overdue reminder on a held question says it still waits for its answer', () => {
    const { f, id } = held()
    const t = updateThread(f, id, { state: 'working' }, BY, at(10), undefined, { line: true }).thread
    const late = Date.parse(at(10)) + REPLY_DUE_MS + OVERDUE_SHOW_MS + 60_000
    expect(threadOverdue(t, late)).toMatchObject({ why: 'reply', unanswered: false, holding: true })
    expect(overdueLine(t, 'Garden lead', late)).toMatch(/^Your question still waits for Garden lead's answer/)
  })

  it('the answered check reads a holding answer as still waiting and puts its judged reply there', () => {
    const { f, id } = held()
    const g = updateThread(f, id, { state: 'working' }, BY, at(11), undefined, { line: true }).file
    const r = markAnswered(g, id, { text: RESULT, at: at(16) }, at(17), at(0))
    expect(r.out).toBe(true)
    expect(msgs(r.file, id)[0].answer).toMatchObject({ text: RESULT, judged: true })
  })
})

// Review round 2, L4, and round 3, H1 (threads_card_stream): his message reads as not seen at the
// turn's end only because the queue row the turn took has not left the queue yet. The lines are
// refused for it (he_wrote_since), and before L4 the pairs' words reached no card. They go under the
// message whose queue row the CLI took (as its line says), as holding words where that cannot be
// told, and never under a message still in line, one he wrote since that the turn never saw (H1:
// that real answer would stay there for good). No state moves (the words only).
describe('a pair\'s words when the turn\'s end reads its thread as still queued', () => {
  const pair = (id: string, words: string, state = 'answered') => [cardOpenLine(id), words, cardTagLine(id, state)].join('\n')
  const NOT_SEEN = () => false
  const NO_START = { upTo: TURN.upTo }
  const row = (thread: string, text: string, status: QueueRowSeen['status']): QueueRowSeen => ({ thread, text, status, sentBy: 'person' })

  for (const turn of [TURN, NO_START]) {
    const known = turn === TURN ? 'the turn\'s start known' : 'no turn start'
    it(`the race (${known}): the CLI took his message's row, the words go under it as the line says`, () => {
      const { f, seeds } = twoThreads()
      const cards = readCardTags(pair(seeds, SEEDS), { reply: true }).cards
      expect(partAnswers(f, cards, NOT_SEEN, turn, turn.upTo)).toEqual([])
      const rows = [row(seeds, 'separately: which seed potatoes?', 'processing')]
      const held = heldBackAnswers(f, cards, new Set(), new Set([seeds]), turn, turn.upTo, rows)
      expect(held).toEqual([{ thread: seeds, messages: [msgs(f, seeds)[0].id], answer: { text: SEEDS, at: turn.upTo, part: true } }])
      const filed = setAnswers(f, byMessage(held)).file
      expect(msgs(filed, seeds)[0].answer?.text).toBe(SEEDS)
      // The words only: the thread's state is the line's to move, and the line was refused.
      expect(filed.threads.find((t) => t.id === seeds)!.state).toBe(f.threads.find((t) => t.id === seeds)!.state)
    })

    it(`the review's H1 (${known}): his new message still in line gets nothing, and the next turn's answer lands there`, () => {
      let f = fileMessage(emptyThreads('lead-1'), { text: 'how tall should the fence be?', via: 'chat', at: at(1) }).file
      const id = f.threads[0].id
      f = setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: 'Two metres, I will check the posts.', at: at(2) }]])).file
      f = fileMessage(f, { text: 'and which paint?', via: 'chat', threadId: id, at: at(9) }).file
      const cards = readCardTags(pair(id, 'The posts are in and set.'), { reply: true }).cards
      const rows = [row(id, 'and which paint?', 'pending')]
      expect(heldBackAnswers(f, cards, new Set(), new Set([id]), turn, turn.upTo, rows)).toEqual([])
      const next = setAnswers(f, new Map([[msgs(f, id)[1].id, { text: 'Green wood stain.', at: at(12), part: true }]])).file
      expect(msgs(next, id)[1].answer?.text).toBe('Green wood stain.')
    })

    it(`a message taken and a newer one still in line (${known}): the words go under the one taken`, () => {
      let { f, seeds } = twoThreads()
      f = fileMessage(f, { text: 'and how deep?', via: 'chat', threadId: seeds, at: at(9) }).file
      const cards = readCardTags(pair(seeds, SEEDS), { reply: true }).cards
      const rows = [row(seeds, 'separately: which seed potatoes?', 'processing'), row(seeds, 'and how deep?', 'pending')]
      const held = heldBackAnswers(f, cards, new Set(), new Set([seeds]), turn, turn.upTo, rows)
      expect(held.map((p) => [p.messages, p.answer.interim])).toEqual([[[msgs(f, seeds)[0].id], undefined]])
    })

    it(`no row reads as his message (${known}): holding words, which his real answer replaces`, () => {
      const { f, seeds } = twoThreads()
      const cards = readCardTags(pair(seeds, SEEDS), { reply: true }).cards
      // The thread's row reads otherwise than his filed words (it cannot be told whose it is).
      const held = heldBackAnswers(f, cards, new Set(), new Set([seeds]), turn, turn.upTo, [row(seeds, 'a pasted note about seeds', 'processing')])
      expect(held).toEqual([{ thread: seeds, messages: [msgs(f, seeds)[0].id], answer: { text: SEEDS, at: turn.upTo, part: true, interim: true } }])
      const filed = setAnswers(f, byMessage(held)).file
      const real = setAnswers(filed, new Map([[msgs(f, seeds)[0].id, { text: 'Charlotte, 5 kg.', at: at(12), part: true }]])).file
      expect(msgs(real, seeds)[0].answer).toMatchObject({ text: 'Charlotte, 5 kg.' })
      expect(msgs(real, seeds)[0].answer?.interim).toBeUndefined()
    })

    it(`an older message whose row left the queue and a newer one still in line (${known}): holding words on the older, the newer untouched`, () => {
      let { f, seeds } = twoThreads()
      f = fileMessage(f, { text: 'and how deep?', via: 'chat', threadId: seeds, at: at(9) }).file
      const cards = readCardTags(pair(seeds, SEEDS), { reply: true }).cards
      const held = heldBackAnswers(f, cards, new Set(), new Set([seeds]), turn, turn.upTo, [row(seeds, 'and how deep?', 'pending')])
      expect(held).toEqual([{ thread: seeds, messages: [msgs(f, seeds)[0].id], answer: { text: SEEDS, at: turn.upTo, part: true, interim: true } }])
      expect(msgs(setAnswers(f, byMessage(held)).file, seeds)[1].answer).toBeUndefined()
    })
  }

  it('a thread not queued, or one that got its part, or a merge or close line: nothing more', () => {
    const { f, fence, seeds } = twoThreads()
    const cards = readCardTags([pair(seeds, SEEDS), pair(fence, FENCE)].join('\n'), { reply: true }).cards
    const rows = [row(seeds, 'separately: which seed potatoes?', 'processing')]
    expect(heldBackAnswers(f, cards, new Set(), new Set(), TURN, TURN.upTo, rows)).toEqual([])
    expect(heldBackAnswers(f, cards, new Set([seeds, fence]), new Set([seeds, fence]), TURN, TURN.upTo, rows)).toEqual([])
    expect(heldBackAnswers(f, cards, new Set(), new Set([seeds]), undefined, TURN.upTo, rows)).toEqual([])
  })
})

describe('whether the CLI took his message\'s queue row (reply-queue-taken.ts)', () => {
  const m = { text: 'and which paint?', via: 'chat' as const, at: at(9) }
  it('taken, waiting, unsure; read by his words, the hints off', () => {
    expect(queueFateOf({ id: 'th-a' }, m, [{ thread: 'th-a', text: 'and which paint?', status: 'processing' }])).toBe('taken')
    expect(queueFateOf({ id: 'th-a' }, m, [{ thread: 'th-a', text: 'and which paint?', status: 'pending' }])).toBe('waiting')
    expect(queueFateOf({ id: 'th-a' }, m, [{ thread: 'th-a', text: 'and which paint?', status: 'parked' }])).toBe('waiting')
    expect(queueFateOf({ id: 'th-a' }, m, [{ thread: 'th-a', text: 'and the hinges?', status: 'processing' }])).toBe('unsure')
    expect(queueFateOf({ id: 'th-a' }, m, [{ thread: 'th-b', text: 'and which paint?', status: 'processing' }])).toBe('unsure')
    // Another session's mail is never his message.
    expect(queueFateOf({ id: 'th-a' }, m, [{ thread: 'th-a', text: 'and which paint?', status: 'processing', sentBy: 'agent' }])).toBe('unsure')
  })
})
