/**
 * Every question keeps its own answer (threads_reply_is_card, phase 2; src/core/org/reply-part-answers.ts,
 * threads-model.ts setAnswers): a line's part is filed as the answer under each
 * message of his in its thread the turn answered, the whole reply read from the chat never goes over
 * it (in either order), and a part is never "one reply to this and another thread". With no part
 * written (the switch off, a reply with no line) every answer is filed as before. Invented garden data.
 */
import { afterEach, describe, it, expect } from 'vitest'
import { setCardStream } from '../../../src/core/org/card-stream-switch.js'
import { markedWords } from '../../../src/core/org/reply-card-earlier.js'
import { byMessage, heldBackAnswers, outsideAnswer, partAnswers } from '../../../src/core/org/reply-part-answers.js'
import { queueFateOf, type QueuedLine, type QueuedLines } from '../../../src/core/org/reply-queued.js'
import { cardOpenLine, cardTagLine, readCardTags, type CardTag } from '../../../src/lib/card-tag.js'
import { linesByMessage } from '../../../src/core/org/turn-words.js'
import { emptyThreads, fileMessage, normalizeThreads, setAnswers, updateThread, THREAD_ANSWER_MAX, type ThreadAnswer, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { beforeOwnReply, SHORT_ANSWER, type TurnOwn } from '../../../src/core/org/thread-answer-write.js'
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

  it('two lines with nothing between them that both end their matter: whose the words are cannot be told, so neither thread gets them', () => {
    const { f, fence, seeds } = twoThreads()
    const next = fileParts(f, `${WHOLE}\n<walnut-card thread="${fence}" state="answered"/>\n<walnut-card thread="${seeds}" state="answered"/>`)
    expect(msgs(next, fence)[1].answer).toBeUndefined()
    expect(msgs(next, seeds)[0].answer).toBeUndefined()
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
    // Of the turn whose own message the whole reply is (TurnOwn: its words here, no id stored).
    expect(msgs(setAnswers(first, new Map([[id, part]]), { own: { ids: [], texts: [WHOLE] } }).file, fence)[1].answer).toEqual(part)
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

  it('with no part written, every answer is filed as before', () => {
    const { f, fence } = twoThreads()
    const id = msgs(f, fence)[1].id
    const first = setAnswers(f, new Map([[id, whole]])).file
    // The chat's read keeps the first; the answered check's replace takes its place, as today.
    expect(setAnswers(first, new Map([[id, { text: 'Other.', at: at(11) }]])).changed).toEqual([])
    expect(msgs(setAnswers(first, new Map([[id, { text: 'Other.', at: at(11), judged: true }]]), { replace: true }).file, fence)[1].answer).toEqual({ text: 'Other.', at: at(11), judged: true })
  })
})

/**
 * An answer an earlier turn filed is never replaced by a later turn's part (review 2026-12-05, M2
 * round 1 part 2, round 2 R2-1). The turn is told by its chat messages: a whole reply the Threads read
 * filed carries the id of the chat message it is (ThreadAnswer.msgId), and the turn's end knows the
 * ids of its own messages (TurnOwn). One with no id (filed before ids were kept) is told by whether
 * the turn's own messages hold its start; one too short to tell stays.
 */
describe('a later turn\'s part never replaces an earlier turn\'s answer', () => {
  /** q1 at 1, then the turn's window still from before it (a fenced turn did not move the read mark). */
  const WIDE = { after: at(0), upTo: at(10) }
  function oneQuestion(): { f: ThreadsFile; id: string; q1: string } {
    const f = fileMessage(emptyThreads('lead-1'), { text: 'how tall should the fence be?', via: 'chat', at: at(1) }).file
    return { f, id: f.threads[0].id, q1: f.threads[0].messages[0].id }
  }
  const A1: ThreadAnswer = { text: 'Two metres, welded mesh, the posts set in concrete.', at: at(2), sid: 'lead-session', msgId: 'msg-turn1' }
  const line = (id: string, words: string) => `${words}\n<walnut-card thread="${id}" state="answered"/>`
  /** The parts of `reply` filed as the turn's end files them, with that turn's own messages. */
  const filed = (f: ThreadsFile, reply: string, own: TurnOwn, blocks?: CardTag[][]) =>
    setAnswers(f, byMessage(partAnswers(f, cardsOf(reply), SAW, WIDE, WIDE.upTo, blocks && linesByMessage(blocks), undefined, own), { sid: 'lead-session', host: '__local__' }), { upTo: WIDE.upTo, own }).file

  it('the read between turns filed q1\'s own reply: the next turn\'s part leaves it and goes under no message of an earlier turn', () => {
    const { f, id, q1 } = oneQuestion()
    const read = setAnswers(f, new Map([[q1, A1]])).file
    const own: TurnOwn = { ids: ['msg-turn2'], texts: [line(id, SEEDS)] }
    expect(partAnswers(read, cardsOf(line(id, SEEDS)), SAW, WIDE, WIDE.upTo, undefined, undefined, own)).toEqual([])
    expect(msgs(filed(read, line(id, SEEDS), own), id)[0].answer).toEqual(A1)
    // The store's rule says the same for a part handed to it directly.
    expect(setAnswers(read, new Map([[q1, { text: SEEDS, at: at(10), part: true }]]), { own }).changed).toEqual([])
  })

  it('W1: a later turn\'s short part that also occurs in the earlier reply never replaces it ("Done.", a link, one letter)', () => {
    const { f, id, q1 } = oneQuestion()
    for (const words of ['Done.', 'Yes.', 'https://example.com/pr/12', 'S']) {
      const earlier: ThreadAnswer = { text: 'The oven is fixed; see https://example.com/pr/12 for the change. S. Yes.\n\nDone.', at: at(2), msgId: 'msg-turn1' }
      const read = setAnswers(f, new Map([[q1, earlier]])).file
      expect(msgs(filed(read, line(id, words), { ids: ['msg-turn2'], texts: [line(id, words)] }), id)[0].answer, words).toEqual(earlier)
      // The same with no id stored (an answer kept before ids were): the later turn's words do not hold it.
      const { msgId: _no, ...old } = earlier
      const oldRead = setAnswers(f, new Map([[q1, old]])).file
      expect(msgs(filed(oldRead, line(id, words), { ids: ['msg-turn2'], texts: [line(id, words)] }), id)[0].answer, words).toEqual(old)
    }
  })

  it('W2: a turn of two messages, the read filed its last message first: the part from the first message takes its place under the right question', () => {
    let f = fileMessage(emptyThreads('lead-1'), { text: 'how tall should the fence be?', via: 'chat', at: at(1) }).file
    const fence = f.threads[0].id
    f = fileMessage(f, { text: 'separately: which seed potatoes?', via: 'chat', at: at(2) }).file
    const seeds = f.threads.find((t) => t.id !== fence)!.id
    const first = line(fence, FENCE)
    const last = line(seeds, SEEDS)
    const own: TurnOwn = { ids: ['msg-a', 'msg-b'], texts: [first, last] }
    const q = msgs(f, fence)[0].id
    // Read first: the chat read kept the turn's last message under the fence question.
    const read = setAnswers(f, new Map([[q, { text: SEEDS, at: at(9), msgId: 'msg-b' }]])).file
    // The turn's lines, as its end reads them from both messages (reply-card-earlier.ts earlierLines).
    const both = `${first}\n${last}`
    const blocks = [cardsOf(first), cardsOf(last)]
    const after = filed(read, both, own, blocks)
    expect(msgs(after, fence)[0].answer).toMatchObject({ text: FENCE, part: true })
    expect(msgs(after, seeds)[0].answer).toMatchObject({ text: SEEDS, part: true })
    // Card first: the part is filed, the read after it never goes over it. One answer, the part's words.
    const card = filed(f, both, own, blocks)
    const again = setAnswers(card, new Map([[q, { text: SEEDS, at: at(9), msgId: 'msg-b' }]])).file
    expect(msgs(again, fence)[0].answer).toMatchObject({ text: FENCE, part: true })
    expect(msgs(again, fence)).toHaveLength(1)
  })

  it('a session\'s first turn (no start known), the read filed its whole reply first: the part still takes its place; an earlier turn\'s answer stays', () => {
    const { f, id, q1 } = oneQuestion()
    const FIRST = { upTo: at(10) }
    const reply = line(id, FENCE)
    const own: TurnOwn = { ids: ['msg-turn1'], texts: [reply] }
    const end = (file: ThreadsFile, turnOwn: TurnOwn) => {
      const seen = beforeOwnReply(file, turnOwn)
      return setAnswers(file, byMessage(partAnswers(seen, cardsOf(reply), SAW, FIRST, FIRST.upTo, undefined, undefined, turnOwn)), { upTo: FIRST.upTo, own: turnOwn }).file
    }
    const whole: ThreadAnswer = { text: FENCE, at: at(9), msgId: 'msg-turn1' }
    const readFirst = end(setAnswers(f, new Map([[q1, whole]])).file, own)
    const endFirst = setAnswers(end(f, own), new Map([[q1, whole]])).file
    expect(msgs(readFirst, id)[0].answer).toMatchObject({ text: FENCE, at: at(10), part: true })
    expect(msgs(readFirst, id)[0].answer).toEqual(msgs(endFirst, id)[0].answer)
    // The same whole reply, another turn's: it stays.
    const read = setAnswers(f, new Map([[q1, whole]])).file
    const later: TurnOwn = { ids: ['msg-turn2'], texts: [reply] }
    expect(beforeOwnReply(read, later)).toBe(read)
    expect(msgs(end(read, later), id)[0].answer).toEqual(whole)
  })

  it('W3: the read stored a message the reply-language check sent back, rewritten by the turn: the part takes its place', () => {
    const { f, id, q1 } = oneQuestion()
    const read = setAnswers(f, new Map([[q1, { text: 'Le grillage fait deux metres de haut, en treillis soude.', at: at(9), msgId: 'msg-sent-back' }]])).file
    const own: TurnOwn = { ids: ['msg-sent-back', 'msg-rewrite'], texts: [line(id, FENCE)] }
    expect(msgs(filed(read, line(id, FENCE), own), id)[0].answer).toMatchObject({ text: FENCE, part: true })
    // Laid out differently (an answer with no id, its own words in the turn): its own, the part takes its place.
    const old = setAnswers(f, new Map([[q1, { text: `${FENCE.replace(/ /g, '  ')}\n\n\n`, at: at(9) }]])).file
    expect(msgs(filed(old, line(id, FENCE), { ids: [], texts: [`${FENCE}\n\n${SEEDS}`] }), id)[0].answer).toMatchObject({ text: FENCE, part: true })
  })

  it('an old answer with no id: this turn\'s own when its messages hold the answer\'s start, an earlier turn\'s otherwise; one too short to tell stays', () => {
    const { f, id, q1 } = oneQuestion()
    const old = setAnswers(f, new Map([[q1, { text: WHOLE, at: at(9) }]])).file
    expect(msgs(filed(old, line(id, FENCE), { ids: ['msg-x'], texts: [WHOLE] }), id)[0].answer).toMatchObject({ text: FENCE, part: true })
    expect(msgs(filed(old, line(id, FENCE), { ids: ['msg-x'], texts: [line(id, FENCE)] }), id)[0].answer).toEqual({ text: WHOLE, at: at(9) })
    const short = setAnswers(f, new Map([[q1, { text: 'Two metres.', at: at(9) }]])).file
    expect('Two metres.'.length).toBeLessThan(SHORT_ANSWER)
    expect(msgs(filed(short, line(id, FENCE), { ids: [], texts: [`Two metres. ${FENCE}`] }), id)[0].answer).toEqual({ text: 'Two metres.', at: at(9) })
  })

  it('a Follow up typed on the card between turns: the next turn\'s part goes under it, q1 keeps its answer', () => {
    const { f, id, q1 } = oneQuestion()
    let g = setAnswers(f, new Map([[q1, A1]])).file
    g = fileMessage(g, { text: 'and how deep do the posts go?', via: 'follow-up', threadId: id, at: at(5) }).file
    const next = filed(g, line(id, FENCE), { ids: ['msg-turn2'], texts: [line(id, FENCE)] })
    const [m1, m2] = msgs(next, id)
    expect(m1.answer).toEqual(A1)
    expect(m2.answer).toMatchObject({ text: FENCE, part: true })
  })

  it('the read raced the turn\'s end (its own message first): the part takes its place, and the read again changes nothing', () => {
    const { f, id, q1 } = oneQuestion()
    const raced = setAnswers(f, new Map([[q1, { text: WHOLE, at: at(9), sid: 'lead-session', msgId: 'msg-turn2' }]])).file
    const next = filed(raced, line(id, FENCE), { ids: ['msg-turn2'], texts: [WHOLE] })
    expect(msgs(next, id)[0].answer).toEqual({ text: FENCE, at: at(10), part: true, sid: 'lead-session', host: '__local__' })
    expect(setAnswers(next, new Map([[q1, { text: WHOLE, at: at(9), msgId: 'msg-turn2' }]])).changed).toEqual([])
    expect(msgs(next, id)).toHaveLength(1)
  })

  it('a restart between the turns: the stored answer and its message id alone decide (read back from disk)', () => {
    const { f, id, q1 } = oneQuestion()
    const back = normalizeThreads(JSON.parse(JSON.stringify(setAnswers(f, new Map([[q1, A1]])).file)))
    // The id is kept on the stored answer as it is read back (an older build spreads the answer, so it keeps the field unread).
    expect(msgs(back, id)[0].answer).toEqual(A1)
    expect(msgs(filed(back, line(id, SEEDS), { ids: ['msg-turn2'], texts: [line(id, SEEDS)] }), id)[0].answer).toEqual(A1)
  })

  it('no turn known (a caller with none): a whole reply stays', () => {
    const { f, q1 } = oneQuestion()
    const read = setAnswers(f, new Map([[q1, A1]])).file
    expect(setAnswers(read, new Map([[q1, { text: A1.text, at: at(10), part: true }]])).changed).toEqual([])
  })

  it('holding words are no answer: a later turn\'s part still fills them', () => {
    const { f, id, q1 } = oneQuestion()
    const held = setAnswers(f, new Map([[q1, { text: 'Looking into the fence now.', at: at(2), part: true, interim: true }]])).file
    expect(msgs(filed(held, line(id, FENCE), { ids: ['msg-turn2'], texts: [line(id, FENCE)] }), id)[0].answer).toMatchObject({ text: FENCE, part: true })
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
  /** A queue row of his at minute `min`: one its CLI took (`taken`) or still in line (reply-queued.ts queuedLines). */
  const row = (thread: string, text: string, fate: 'taken' | 'waiting', min: number) => ({ thread, line: { id: `qm-row-${thread}-${min}`, sid: 'sess-1', text, at: at(min), sentBy: 'person' as const, ...(fate === 'taken' ? { taken: true as const } : {}) } })
  const lines = (rows: ReturnType<typeof row>[]): QueuedLines => {
    const out = new Map<string, QueuedLine[]>()
    for (const r of rows) out.set(r.thread, [...(out.get(r.thread) ?? []), r.line])
    return out
  }

  for (const turn of [TURN, NO_START]) {
    const known = turn === TURN ? 'the turn\'s start known' : 'no turn start'
    it(`the race (${known}): the CLI took his message's row, the words go under it as the line says`, () => {
      const { f, seeds } = twoThreads()
      const cards = readCardTags(pair(seeds, SEEDS), { reply: true }).cards
      expect(partAnswers(f, cards, NOT_SEEN, turn, turn.upTo)).toEqual([])
      const rows = [row(seeds, 'separately: which seed potatoes?', 'taken', 6)]
      const held = heldBackAnswers(f, cards, new Set(), lines(rows), turn, turn.upTo)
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
      const rows = [row(id, 'and which paint?', 'waiting', 9)]
      expect(heldBackAnswers(f, cards, new Set(), lines(rows), turn, turn.upTo)).toEqual([])
      const next = setAnswers(f, new Map([[msgs(f, id)[1].id, { text: 'Green wood stain.', at: at(12), part: true }]])).file
      expect(msgs(next, id)[1].answer?.text).toBe('Green wood stain.')
    })

    it(`a message taken and a newer one still in line (${known}): the words go under the one taken`, () => {
      let { f, seeds } = twoThreads()
      f = fileMessage(f, { text: 'and how deep?', via: 'chat', threadId: seeds, at: at(9) }).file
      const cards = readCardTags(pair(seeds, SEEDS), { reply: true }).cards
      const rows = [row(seeds, 'separately: which seed potatoes?', 'taken', 6), row(seeds, 'and how deep?', 'waiting', 9)]
      const held = heldBackAnswers(f, cards, new Set(), lines(rows), turn, turn.upTo)
      expect(held.map((p) => [p.messages, p.answer.interim])).toEqual([[[msgs(f, seeds)[0].id], undefined]])
    })

    it(`no row reads as his message (${known}): holding words, which his real answer replaces`, () => {
      const { f, seeds } = twoThreads()
      const cards = readCardTags(pair(seeds, SEEDS), { reply: true }).cards
      // The thread's row reads otherwise than his filed words (it cannot be told whose it is).
      const held = heldBackAnswers(f, cards, new Set(), lines([row(seeds, 'a pasted note about seeds', 'taken', 6)]), turn, turn.upTo)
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
      const held = heldBackAnswers(f, cards, new Set(), lines([row(seeds, 'and how deep?', 'waiting', 9)]), turn, turn.upTo)
      expect(held).toEqual([{ thread: seeds, messages: [msgs(f, seeds)[0].id], answer: { text: SEEDS, at: turn.upTo, part: true, interim: true } }])
      expect(msgs(setAnswers(f, byMessage(held)).file, seeds)[1].answer).toBeUndefined()
    })
  }

  it('a thread not queued, or one that got its part, or a merge or close line: nothing more', () => {
    const { f, fence, seeds } = twoThreads()
    const cards = readCardTags([pair(seeds, SEEDS), pair(fence, FENCE)].join('\n'), { reply: true }).cards
    const rows = [row(seeds, 'separately: which seed potatoes?', 'taken', 6)]
    expect(heldBackAnswers(f, cards, new Set(), lines([]), TURN, TURN.upTo)).toEqual([])
    expect(heldBackAnswers(f, cards, new Set([seeds, fence]), lines([...rows, row(fence, 'and which wire?', 'taken', 5)]), TURN, TURN.upTo)).toEqual([])
    expect(heldBackAnswers(f, cards, new Set(), lines(rows), undefined, TURN.upTo)).toEqual([])
  })
})

describe('whether the CLI took his message\'s queue row (reply-queued.ts queueFateOf, the fence\'s own placement)', () => {
  const t = (rows: { id: string; text: string; taken?: true; sentBy?: 'person' | 'agent'; thread?: string }[]) => {
    const f = fileMessage(emptyThreads('lead-1'), { text: 'and which paint?', via: 'chat', at: at(9) }).file
    const th = f.threads[0]
    const q = new Map<string, QueuedLine[]>()
    for (const r of rows) q.set(r.thread ?? th.id, [...(q.get(r.thread ?? th.id) ?? []), { id: r.id, sid: 'sess-1', text: r.text, at: at(9), ...(r.taken ? { taken: r.taken } : {}), sentBy: r.sentBy ?? 'person' }])
    return queueFateOf(th, th.messages[0], q)
  }
  it('taken, waiting, unsure; read by his words, the hints off', () => {
    expect(t([{ id: 'qm-1', text: 'and which paint?', taken: true }])).toBe('taken')
    expect(t([{ id: 'qm-1', text: 'and which paint?' }])).toBe('waiting')
    // A taken row and a waiting one that both read as it: still in line.
    expect(t([{ id: 'qm-1', text: 'and which paint?', taken: true }, { id: 'qm-2', text: 'and which paint?' }])).toBe('waiting')
    expect(t([{ id: 'qm-1', text: 'and the hinges?', taken: true }])).toBe('unsure')
    expect(t([{ id: 'qm-1', text: 'and which paint?', taken: true, thread: 'th-other' }])).toBe('unsure')
    // Another session's mail is never his message.
    expect(t([{ id: 'qm-1', text: 'and which paint?', taken: true, sentBy: 'agent' }])).toBe('unsure')
  })
})

describe('words on one card fill no holding words there only while his question elsewhere is still owed an answer (QA r28, review r1 M1)', () => {
  // Home: q1 held by holding words, q2 answered in full since, so a result may fill q1 (mayFillHeld). The turn writes
  // home's result line only; what waits on the other thread decides whether its words are that thread's answer.
  const ago = (min: number) => new Date(Date.UTC(2026, 11, 13, 12, 0) - min * 60000).toISOString()
  const H = 'th-0a1b2c3d4e31', X = 'th-0a1b2c3d4e32'
  const msg = (id: string, min: number, text: string, extra: object = {}) => ({ id, at: ago(min), text, ...extra })
  const home = { id: H, title: 'Bean poles', state: 'working', messages: [
    msg('tm-0000000000r1', 12, 'How tall should the poles be?', { answer: { text: 'Checking the seed packet.', at: ago(11), interim: true } }),
    msg('tm-0000000000r2', 9, 'And how far apart?', { answer: { text: 'About thirty centimetres apart along the row, two rows.', at: ago(8) } }),
  ] }
  const other = (m: object) => ({ id: X, title: 'Wind', state: 'working', messages: [m] })
  const WORDS = 'The poles go two metres tall, the packet says.'
  const filed = (threads: object[]) => partAnswers({ threads } as never, [{ thread: H, part: WORDS, state: 'answered' }] as never, SAW, { after: ago(8), upTo: ago(0) }, ago(0)).flatMap((p) => p.messages)

  it('no other thread: the result fills q1 (the old rule)', () => {
    expect(filed([home])).toEqual(['tm-0000000000r1'])
  })
  it('his question on the other thread still owed: the words are its answer, q1 keeps its holding words (shape a)', () => {
    expect(filed([home, other(msg('tm-0000000000r3', 3, 'Do they need a crossbar?'))])).toEqual([])
  })
  it('a thanks there the agent marked as asking nothing, a reaction to a message, his choice, a dropped delivery, or a question this turn already answered: q1 is filled', () => {
    for (const m of [
      msg('tm-0000000000r4', 3, 'Thanks!', { asksNothing: { by: 'task:node-1', at: ago(2) } }),
      msg('tm-0000000000r5', 3, 'Do they need a crossbar?', { reactsTo: 'tm-0000000000r9' }),
      msg('tm-0000000000r6', 3, 'The second one', { answers: 'ask-1' }),
      msg('tm-0000000000r7', 3, 'The second one', { chose: true }),
      msg('tm-0000000000r8', 3, 'Do they need a crossbar?', { delivery: { state: 'dropped' } }),
      msg('tm-0000000000ra', 3, 'Do they need a crossbar?', { answer: { text: 'Yes, one crossbar near the top.', at: ago(2) } }),
    ]) expect(filed([home, other(m)]), JSON.stringify(m)).toEqual(['tm-0000000000r1'])
  })
  it('a thanks of his on this card too, marked as asking nothing, his question on the other thread still owed: q1 keeps its holding words (review r2, M1b)', () => {
    const homeThanks = { ...home, messages: [...home.messages, msg('tm-0000000000rb', 4, 'Thanks!', { asksNothing: { by: 'task:node-1', at: ago(2) } })] }
    expect(filed([homeThanks, other(msg('tm-0000000000r3', 3, 'Do they need a crossbar?'))])).not.toContain('tm-0000000000r1')
    expect(filed([homeThanks])).toContain('tm-0000000000r1')
  })
})

describe('the words of a turn outside every card', () => {
  const SWITCHES = [setCardStream]
  afterEach(() => { for (const on of SWITCHES) on(false) })
  const OUT = 'The gate stays where it is.'
  const outside = (f: ThreadsFile, cards: CardTag[], words: string | undefined, filed: string[] = [], arrived = 0) => outsideAnswer(f, cards, words ? [{ msg: 0, text: words }] : [], new Set(filed), SAW, TURN, TURN.upTo, () => arrived)

  it('go under the one message of the turn no line gave words to, as holding words', () => {
    const { f, fence, seeds } = twoThreads(), filed = msgs(f, fence).map((m) => m.id)
    const out = outside(f, cardsOf(`${FENCE}\n<walnut-card thread="${fence}" state="answered"/>`), OUT, filed)
    expect(out).toEqual([{ thread: seeds, messages: [msgs(f, seeds)[0]!.id], answer: { text: OUT, at: at(10), part: true, interim: true } }])
    const next = fileParts(setAnswers(f, byMessage(out)).file, `${SEEDS}\n<walnut-card thread="${seeds}" state="answered"/>`, { after: at(10), upTo: at(20) })
    expect(msgs(next, seeds)[0]!.answer, 'the real answer takes their place').toMatchObject({ text: SEEDS, at: at(20) })
    expect(msgs(next, seeds)[0]!.answer!.interim).toBeUndefined()
  })

  it('not on a card whose line has no words: that line says itself whether it takes them', () => {
    const { f, fence, seeds } = twoThreads(), filed = msgs(f, fence).map((m) => m.id)
    expect(outside(f, cardsOf(`${FENCE}\n<walnut-card thread="${fence}" state="answered"/>\n\n<walnut-card open="${seeds}"/>\n<walnut-card thread="${seeds}" state="working"/>`).map((c) => (c.thread === seeds ? { ...c, part: '' } : c)), OUT, filed)).toEqual([])
  })

  it('nor under a message that reached the turn after them', () => {
    const { f, fence } = twoThreads(), filed = msgs(f, fence).map((m) => m.id)
    expect(outside(f, [], OUT, filed, 1)).toEqual([])
  })

  it('are those under <walnut-answer> alone, wherever in the turn: plain words outside a card are the chat\'s', () => {
    for (const on of SWITCHES) on(true)
    const card = `<walnut-card open="th-00000a"/>\nThe posts are in.\n<walnut-card thread="th-00000a" state="answered"/>`
    expect(markedWords(['Let me read the bed plan first.', `Found it.\n<walnut-answer>\n${OUT}`, `Now the posts.\n\n${card}\n\nThat is all.`])).toEqual([{ msg: 1, text: OUT }])
    expect(markedWords([`${OUT}\n\n${card}`])).toEqual([])
  })

  it('go nowhere when two threads wait, when a card took them, when none waits, or when there are none', () => {
    const { f, fence, seeds } = twoThreads(), filed = msgs(f, fence).map((m) => m.id)
    expect(outside(f, [], OUT)).toEqual([])
    expect(outside(f, cardsOf(`${OUT}\n<walnut-card thread="${fence}" state="answered"/>`), OUT, filed)).toEqual([])
    expect(outside(f, [], OUT, [...filed, msgs(f, seeds)[0]!.id])).toEqual([])
    expect(outside(f, [], undefined, filed)).toEqual([])
  })
})
