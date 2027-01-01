/**
 * A Follow up typed in one box of a boxed card (experiment threads_box_input;
 * src/core/org/thread-box-follow-up.ts): filed with the box it follows (`re`), it reads exactly what
 * that box's own Acknowledge reads, and nothing else on the card; while another box is unread the card
 * keeps its state (listed for him), and once none is left it is the node's turn, as his message always
 * made it. A box refused at the send (one the thread does not hold, a card waiting on his decision)
 * is not kept and the message reads nothing: it never reads more than its box. The normalizer drops
 * a box id that names nothing on its thread (a split, a merge), the message still reading nothing,
 * and the node's note names the question in a few words, cut by width and bytes. Every way a box is
 * lost or refused: tests/core/org/thread-box-lost-guard.test.ts. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { callsNamed } from '../../helpers/source-calls'
import { emptyThreads, fileMessage, mergeThreads, normalizeThreads, setAnswers, splitThreadMessage, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { cardView, listedForHim } from '../../../src/core/org/thread-view.js'
import { ackAnswersOn } from '../../../src/core/org/thread-answer-ack.js'
import { boxQuestionOf, boxRefOf, cut, namesBoxOf, withLiveRe, BOX_CLAUSE_MAX_BYTES, BOX_WORDS_MAX, BOX_WORDS_MAX_BYTES } from '../../../src/core/org/thread-box-follow-up.js'
import { threadHintText, type ThreadHintState } from '../../../src/core/org/thread-capture.js'
import { readTo, typedOnItsCard } from '../../../src/core/org/reads-nothing.js'
import { widthUnits } from '../../../src/lib/thread-latest.js'

const T0 = Date.UTC(2026, 11, 7, 9, 0)
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NODE = 'lead-garden'

const TOMATO = 'Plant the tomatoes in the south bed, about sixty centimetres apart, once the nights stay above ten degrees.'
const BASIL = 'Basil goes between them: it keeps the whitefly off and likes the same water.'

const answer = (f: ThreadsFile, id: string, text: string, min: number) => setAnswers(f, new Map([[id, { text, at: at(min) }]])).file
const one = (f: ThreadsFile, id: string): OrgThread => f.threads.find((t) => t.id === id)!
// The agent's mark that a message of his asks nothing (a react): thanks are words like any others without it.
const markedNothing = (t: OrgThread, mid: string): OrgThread => ({ ...t, messages: t.messages.map((m) => (m.id === mid ? { ...m, asksNothing: { by: 'task:node-1', at: m.at } } : m)) })
const entries = (t: OrgThread) => cardView(t, new Set(), { reply: true }).entries!.map((e) => e.ackId)
const answered = (f: ThreadsFile, id: string): ThreadsFile => ({ ...f, threads: f.threads.map((t) => (t.id === id ? { ...t, state: 'answered' as const } : t)) })

/** Two questions on one thread, each answered, both unread: a card of two boxes. */
function twoBoxes(): { f: ThreadsFile; id: string; q1: string; q2: string } {
  let f = fileMessage(emptyThreads(NODE), { text: 'Where do the tomatoes go?', via: 'chat', at: at(0) }).file
  const id = f.threads[0]!.id
  const q1 = f.threads[0]!.messages[0]!.id
  // The second question typed in the chat into the thread: it reads nothing before it, so both answers stay unread.
  const r = fileMessage(f, { text: 'And what goes beside them?', via: 'chat', at: at(0.2), threadId: id })
  const q2 = r.message.id
  f = answer(answer(r.file, q1, TOMATO, 1), q2, BASIL, 2)
  return { f: answered(f, id), id, q1, q2 }
}

describe('a Follow up from one box', () => {
  it('two unread boxes: a Follow up from the first reads it alone, the second keeps its Acknowledge and the card stays listed for him', () => {
    const { f, id, q1, q2 } = twoBoxes()
    expect(entries(one(f, id))).toEqual([q1, q2])
    const r = fileMessage(f, { text: 'How deep should the holes be?', via: 'follow-up', at: at(5), threadId: id, re: q1, reAt: at(1) })
    const t = one(r.file, id)
    expect(r.message.re).toBe(q1)
    expect(r.message.readsNothing).toBe(true)
    expect(t.messages.find((m) => m.id === q1)!.readAt).toBe(at(5))
    expect(t.messages.find((m) => m.id === q2)!.readAt).toBeUndefined()
    expect(entries(t)).toEqual([q2])
    // The card keeps its state: still answered, so listed for him with its other box to read.
    expect(t.state).toBe('answered')
    expect(listedForHim(r.file.threads, Date.parse(at(5))).map((x) => x.id)).toContain(id)
    // What it read is what that box's Acknowledge reads: the same messages.
    const viaAck = ackAnswersOn(one(f, id), [{ id: q1, at: at(1) }], at(5))
    expect(viaAck.ok && viaAck.messages.map((m) => m.readAt)).toEqual(t.messages.slice(0, 2).map((m) => m.readAt))
  })

  it('from the last unread box: the card is the node\'s turn again (working), as an acknowledged card that still owes him an answer', () => {
    const { f, id, q1, q2 } = twoBoxes()
    const first = fileMessage(f, { text: 'How deep should the holes be?', via: 'follow-up', at: at(5), threadId: id, re: q1, reAt: at(1) })
    const r = fileMessage(first.file, { text: 'Can the basil go in now?', via: 'follow-up', at: at(6), threadId: id, re: q2, reAt: at(2) })
    const t = one(r.file, id)
    expect(entries(t)).toEqual([])
    expect(t.state).toBe('working')
  })

  it('a box whose question still waits draws no Acknowledge: its Follow up reads nothing', () => {
    const { f, id, q1, q2 } = twoBoxes()
    const waiting = fileMessage(f, { text: 'Water them how often?', via: 'chat', at: at(3), threadId: id })
    const r = fileMessage(answered(waiting.file, id), { text: 'In the morning or the evening?', via: 'follow-up', at: at(4), threadId: id, re: waiting.message.id })
    const t = one(r.file, id)
    expect(r.message.re).toBe(waiting.message.id)
    expect(entries(t)).toEqual([q1, q2])
    expect(t.state).toBe('answered')
  })

  it('a box this thread does not hold is refused, the send files and reads nothing; on a card waiting on his decision the box is kept and the decision stays', () => {
    const { f, id, q1, q2 } = twoBoxes()
    const foreign = fileMessage(f, { text: 'And the peppers?', via: 'follow-up', at: at(5), threadId: id, re: 'tm-0123456789ab', reAt: at(1) })
    expect(foreign.message.re).toBeUndefined()
    // Typed in a box, kept or not: no receipt (this release, and the one before through notLive).
    expect(foreign.message).toMatchObject({ inBox: true, notLive: true, readsNothing: true })
    expect(entries(one(foreign.file, id))).toEqual([q1, q2])
    expect(one(foreign.file, id).state).toBe('answered')
    const needs = { ...f, threads: f.threads.map((t) => (t.id === id ? { ...t, state: 'needs' as const } : t)) }
    const decided = fileMessage(needs, { text: 'How deep, then?', via: 'follow-up', at: at(5), threadId: id, re: q1, reAt: at(1) })
    // A card waiting on a decision takes box input. Text typed in a box is a question about that box,
    // never the decision's answer: the box is kept and read, the decision stays (its state).
    expect(decided.message.re).toBe(q1)
    expect(decided.message).toMatchObject({ inBox: true, notLive: true, readsNothing: true })
    expect(one(decided.file, id).state).toBe('needs')
    expect(entries(one(decided.file, id))).toEqual([q2])
  })

  it('a send that names no box files exactly as before (the same reads, the same state)', () => {
    const { f, id } = twoBoxes()
    const plain = fileMessage(f, { text: 'How deep should the holes be?', via: 'follow-up', at: at(5), threadId: id })
    const t = one(plain.file, id)
    expect(plain.message.re).toBeUndefined()
    expect(entries(t)).toEqual([])
    expect(t.state).toBe('working')
    expect(t.messages.slice(0, 2).map((m) => m.readAt)).toEqual([at(5), at(5)])
  })

  it('the node\'s own boxes: a summary box is named "description" and read as its Acknowledge reads it', () => {
    const { f, id } = twoBoxes()
    expect(namesBoxOf(one(f, id), 'description')).toBe(false)
    expect(namesBoxOf({ messages: [], reply: 'The beds are ready.' }, 'description')).toBe(true)
    expect(namesBoxOf({ messages: [], opener: { text: 'x' } }, 'opener')).toBe(true)
    expect(namesBoxOf({ messages: [] }, 'opener')).toBe(false)
  })
})

describe('the box a send names, as it came', () => {
  it('only an id of his message or a node box, a time only as an ISO time', () => {
    expect(boxRefOf('tm-0123456789ab', at(1))).toEqual({ re: 'tm-0123456789ab', at: at(1) })
    expect(boxRefOf('tm-0123456789ab', undefined)).toEqual({ re: 'tm-0123456789ab' })
    expect(boxRefOf('description', '')).toEqual({ re: 'description', at: '' })
    expect(boxRefOf('tm-0123456789ab', '')).toEqual({ re: 'tm-0123456789ab' })
    expect(boxRefOf('th-0123456789ab', at(1))).toBeUndefined()
    expect(boxRefOf(42, at(1))).toBeUndefined()
    expect(boxRefOf('tm-0123456789ab', 'soon')).toEqual({ re: 'tm-0123456789ab' })
  })
  it('a message typed in one box is no receipt for the whole card', () => {
    expect(typedOnItsCard({ via: 'follow-up' })).toBe(true)
    expect(typedOnItsCard({ via: 'follow-up', re: 'tm-0123456789ab' })).toBe(false)
    expect(typedOnItsCard({ via: 'follow-up', inBox: true })).toBe(false)
    // Switch or not: one typed in a box reads nothing before it.
    expect(readTo({ at: at(1), via: 'follow-up', inBox: true })).toBe('')
  })
})

describe('never a dangling box id', () => {
  it('kept through the normalizer while it names a box of its thread', () => {
    const { f, id, q1 } = twoBoxes()
    const r = fileMessage(f, { text: 'How deep should the holes be?', via: 'follow-up', at: at(5), threadId: id, re: q1, reAt: at(1) })
    const back = normalizeThreads(JSON.parse(JSON.stringify(r.file)), NODE)
    expect(one(back, id).messages.find((m) => m.id === r.message.id)!.re).toBe(q1)
  })

  it('a split that takes his message out: the box it named is not on the new thread, so it is dropped', () => {
    const { f, id, q1 } = twoBoxes()
    const r = fileMessage(f, { text: 'How deep should the holes be?', via: 'follow-up', at: at(5), threadId: id, re: q1, reAt: at(1) })
    const split = splitThreadMessage(r.file, id, r.message.id, 'human', at(6))
    const back = normalizeThreads(JSON.parse(JSON.stringify(split.file)), NODE)
    const moved = back.threads.find((t) => t.messages.some((m) => m.id === r.message.id))!
    expect(moved.id).not.toBe(id)
    const m = moved.messages.find((x) => x.id === r.message.id)!
    expect(m.re).toBeUndefined()
    // The box went with the split, his words did not become a receipt for anything.
    expect(m).toMatchObject({ inBox: true, notLive: true, readsNothing: true })
    expect(readTo(m)).toBe('')
  })

  it('a merge keeps an id of his message that came along, and drops a node box (its opener and summary were the other thread\'s)', () => {
    const { f, id, q1 } = twoBoxes()
    const r = fileMessage(f, { text: 'How deep should the holes be?', via: 'follow-up', at: at(5), threadId: id, re: q1, reAt: at(1) })
    const other = fileMessage(r.file, { text: 'When do the beans go in?', via: 'chat', at: at(7) })
    const merged = mergeThreads(other.file, id, other.thread.id, 'human', at(8))
    const back = normalizeThreads(JSON.parse(JSON.stringify(merged.file)), NODE)
    const into = one(back, other.thread.id)
    expect(into.messages.find((m) => m.id === r.message.id)!.re).toBe(q1)
    // A node box named on a message a merge brought: dropped.
    const t = { messages: [{ id: 'tm-aaaaaaaaaaaa', re: 'description', mergedFrom: 'th-bbbbbbbbbbbb' }], reply: 'Beds ready.' }
    expect(withLiveRe(t).messages[0]!.re).toBeUndefined()
    expect(withLiveRe(t).messages[0]).toMatchObject({ inBox: true, notLive: true, readsNothing: true })
    expect(withLiveRe({ ...t, messages: [{ id: 'tm-aaaaaaaaaaaa', re: 'description' }] }).messages[0]!.re).toBe('description')
  })
})

describe('the node hears which question', () => {
  const base: ThreadHintState = { threadId: 'th-0123456789ab', title: 'Tomato bed', created: false, followUp: true, duplicate: false, open: [], closed: [] }
  it('a few words of his question, one line, only on a message that names a box', () => {
    const plain = threadHintText(base)
    const boxed = threadHintText({ ...base, box: { kind: 'his', words: cut('Where do the tomatoes go?\nand how far apart?') } })
    expect(plain).toBe('a follow-up in thread th-0123456789ab "Tomato bed", filed there. End your reply with: <walnut-card thread="th-0123456789ab" state="done"/> (reply state: wip, snoozed, done).')
    expect(boxed).toBe(plain.replace(' End your reply', ' It follows his question "Where do the tomatoes go? and how far\u2026". End your reply'))
    expect(boxed).not.toMatch(/\n/)
  })
  it('what it adds is at most BOX_CLAUSE_MAX_BYTES, whatever the script, and no clause for a question of pictures alone', () => {
    const plain = threadHintText(base)
    // Test data in escapes: wide characters (2 width units, 3 bytes), a supplementary one (4 bytes), quotes and a backslash.
    const words = ['\u756a\u8304\u79cd\u5728\u54ea\u91cc'.repeat(8), '\u{1d400}'.repeat(60), '"\\"'.repeat(30), 'x'.repeat(200)]
    for (const w of words) {
      const named = cut(w)
      expect(widthUnits(named)).toBeLessThanOrEqual(BOX_WORDS_MAX)
      expect(Buffer.byteLength(named)).toBeLessThanOrEqual(BOX_WORDS_MAX_BYTES)
      for (const kind of ['his', 'opener', 'description'] as const) {
        const boxed = threadHintText({ ...base, box: { kind, words: named } })
        expect(Buffer.byteLength(boxed) - Buffer.byteLength(plain)).toBeLessThanOrEqual(BOX_CLAUSE_MAX_BYTES)
      }
    }
    expect(BOX_CLAUSE_MAX_BYTES).toBe(95)
    // A question of pictures alone: nothing to name, no clause at all (never an empty quote).
    expect(boxQuestionOf({ messages: [{ id: 'tm-cccccccccccc', at: at(1), text: '' }] }, 'tm-cccccccccccc')).toBeNull()
    expect(boxQuestionOf({ messages: [], reply: '   ' }, 'description')).toBeNull()
  })
  it('names the question of the box: the first message of the exchange that holds it, or the node\'s own words', () => {
    const { f, id, q1 } = twoBoxes()
    expect(boxQuestionOf(one(f, id), q1)).toEqual({ kind: 'his', words: 'Where do the tomatoes go?' })
    expect(boxQuestionOf({ messages: [], reply: TOMATO }, 'description')).toEqual({ kind: 'description', words: cut(TOMATO) })
    expect(widthUnits(cut(TOMATO))).toBeLessThanOrEqual(BOX_WORDS_MAX)
    expect(boxQuestionOf(one(f, id), 'tm-0123456789ab')).toBeNull()
  })
})

describe('his new question from a box, the card still answered for its other box: the node still owes it', () => {
  it('on an answered card and on a pending one: unanswered (replyStanding), and overdue on the reply clock', async () => {
    const { replyStanding, threadOverdue } = await import('../../../src/core/org/thread-view.js')
    const { f, id, q1 } = twoBoxes()
    for (const state of ['answered', 'pending'] as const) {
      const start = { ...f, threads: f.threads.map((t) => (t.id === id ? { ...t, state } : t)) }
      const r = fileMessage(start, { text: 'How deep should the holes be?', via: 'follow-up', at: at(5), threadId: id, re: q1, reAt: at(1) })
      const t = one(r.file, id)
      // The other box is still unread, so the card keeps its state (listed for him)...
      expect(t.state, state).toBe(state)
      // ...and every reader of "the node owes him an answer" still sees his new question.
      expect(replyStanding(t).unanswered, state).toBe(true)
      expect(threadOverdue(t, Date.parse(at(5)) + 6 * 3600_000)?.why, state).toBe('reply')
      // Once the node answers it, none of them asks any more.
      const answeredNow = one(setAnswers(r.file, new Map([[r.message.id, { text: 'Twice the depth of the pot.', at: at(7) }]])).file, id)
      expect(replyStanding(answeredNow).unanswered, state).toBe(false)
    }
  })
})

// Review round 2 of the box fields (S2): the owed rule is the card's, by exchange and time, never per message.
describe('a box message the node owes nothing on: no reminder', () => {
  const overdueAt = async (t: OrgThread, hours: number) => (await import('../../../src/core/org/thread-view.js')).threadOverdue(t, T0 + hours * 3600_000, undefined, () => undefined)
  it('"ok thanks" in box A the agent marked as asking nothing, while box B is unread: the card stays answered and is never overdue, as the same thanks from the card\'s own field', async () => {
    const { boxAskWaits } = await import('../../../src/core/org/reads-nothing.js')
    const { f, id, q1 } = twoBoxes()
    const r = fileMessage(f, { text: 'ok thanks', via: 'follow-up', at: at(5), threadId: id, re: q1, reAt: at(1) })
    expect(one(r.file, id).state).toBe('answered')
    expect(boxAskWaits(one(r.file, id))).toBe(true)
    const t = markedNothing(one(r.file, id), r.message.id)
    expect(boxAskWaits(t)).toBe(false)
    for (const h of [1, 6, 25, 49]) expect(await overdueAt(t, h), `+${h} h`).toBeNull()
  })
  it('two questions in one box in a row, the node\'s one reply filed under the later: nothing is owed', async () => {
    const { boxAskWaits } = await import('../../../src/core/org/reads-nothing.js')
    const { replyStanding } = await import('../../../src/core/org/thread-view.js')
    const { f, id, q1 } = twoBoxes()
    const a = fileMessage(f, { text: 'How deep should the holes be?', via: 'follow-up', at: at(5), threadId: id, re: q1, reAt: at(1) })
    const b = fileMessage(a.file, { text: 'And how far apart?', via: 'follow-up', at: at(5.3), threadId: id, re: a.message.id })
    const t = one(answered(answer(b.file, b.message.id, 'Twenty centimetres deep, sixty apart, both at once.', 8), id), id)
    expect(cardView(t, new Set(), { reply: true }).asks ?? []).toEqual([])
    expect(replyStanding(t).unanswered).toBe(false)
    expect(boxAskWaits(t)).toBe(false)
    expect(await overdueAt(t, 49)).toBeNull()
  })
  it('a box question the node answered, then his thanks from that box the agent marked as asking nothing: nothing owed', async () => {
    const { boxAskWaits } = await import('../../../src/core/org/reads-nothing.js')
    const { f, id, q1 } = twoBoxes()
    const r = fileMessage(f, { text: 'How deep should the holes be?', via: 'follow-up', at: at(5), threadId: id, re: q1, reAt: at(1) })
    const done = answered(answer(r.file, r.message.id, 'Twice the depth of the pot.', 9), id)
    const thanked = fileMessage(done, { text: 'thanks', via: 'follow-up', at: at(10), threadId: id, re: r.message.id })
    const t = markedNothing(one(thanked.file, id), thanked.message.id)
    expect(boxAskWaits(t)).toBe(false)
    expect(await overdueAt(t, 49)).toBeNull()
  })
  it('owes only a box question: a question of his from elsewhere on the card is the reply clock\'s own, whatever box words the agent marked as asking nothing came after it', async () => {
    const { boxAskWaits } = await import('../../../src/core/org/reads-nothing.js')
    const t = {
      state: 'answered',
      messages: [
        { id: 'tm-aaaaaaaaaaa1', at: at(0), text: 'Where do the tomatoes go?', via: 'chat', answer: { text: 'South bed.', at: at(1) } },
        { id: 'tm-aaaaaaaaaaa2', at: at(5), text: 'And the soil?', via: 'chat' },
        { id: 'tm-aaaaaaaaaaa3', at: at(6), text: 'thanks', via: 'follow-up', inBox: true as const, asksNothing: { by: 'task:node-1', at: at(6) } },
      ],
    }
    expect(boxAskWaits(t)).toBe(false)
  })
  it('a real question from a box with no answer still counts, and stops counting once answered', async () => {
    const { boxAskWaits } = await import('../../../src/core/org/reads-nothing.js')
    const { f, id, q1 } = twoBoxes()
    const r = fileMessage(f, { text: 'How deep should the holes be?', via: 'follow-up', at: at(5), threadId: id, re: q1, reAt: at(1) })
    const t = one(r.file, id)
    expect(t.state).toBe('answered')
    expect(boxAskWaits(t)).toBe(true)
    expect((await overdueAt(t, 7))?.why).toBe('reply')
    // A plain reaction after it is no answer: the question still waits.
    const thanks = one(fileMessage(r.file, { text: 'thanks', via: 'follow-up', at: at(6), threadId: id, re: q1 }).file, id)
    expect(boxAskWaits(thanks)).toBe(true)
    expect(boxAskWaits(one(answer(r.file, r.message.id, 'Twice the depth of the pot.', 9), id))).toBe(false)
  })
})

// Review round 2 (S4): the card began to wait on his decision between its draw and his send from a box.
describe('a box send on a card waiting on his decision', () => {
  it('is filed on the thread as his question, not the decision\'s answer: needs and its options stay, that box alone read', () => {
    const { f, id, q1, q2 } = twoBoxes()
    const asked = { ...f, threads: f.threads.map((t) => (t.id === id ? { ...t, state: 'needs' as const, options: ['South bed', 'North bed'] } : t)) }
    const r = fileMessage(asked, { text: 'How deep should the holes be?', via: 'follow-up', at: at(30), threadId: id, re: q1, reAt: at(1) })
    const t = one(r.file, id)
    expect(r.created).toBe(false)
    expect(t.state).toBe('needs')
    expect(t.options).toEqual(['South bed', 'North bed'])
    expect(t.messages.at(-1)).toMatchObject({ text: 'How deep should the holes be?', inBox: true, readsNothing: true })
    expect(t.messages.at(-1)!.re).toBe(q1)
    expect(t.messages.find((m) => m.id === q1)!.readAt).toBe(at(30))
    expect(t.messages.find((m) => m.id === q2)!.readAt).toBeUndefined()
    // The same words from the card's own field answer the decision, as before.
    const plain = one(fileMessage(asked, { text: 'South bed.', via: 'follow-up', at: at(30), threadId: id }).file, id)
    expect(plain.state).toBe('working')
    expect(plain.options).toBeUndefined()
  })
  it('says its box to the one that answers a letter or a Board choice with his words (follow-up-answer.ts), on every arrival', async () => {
    const { answerFollowUp } = await import('../../../src/core/org/follow-up-answer.js')
    const fs = await import('node:fs')
    const path = await import('node:path')
    const ROOT = path.resolve(__dirname, '../../..')
    expect(await answerFollowUp({ taskId: 'mtask-garden-0001', threadId: 'th-0a1b2c3d4e5f', text: 'How deep?', person: true, box: { re: 'tm-0a1b2c3d4e5f' } })).toBeNull()
    const source = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
    for (const [f, box] of [
      ['src/web/routes/session-chat.ts', '...(namedBox ? { box: namedBox } : {})'],
      ['src/web/routes/session-send-v1.ts', '...(namedBox ? { box: namedBox } : {})'],
      ['src/core/org/delivered-send-filing.ts', 'input.box ? { box: input.box }'],
    ] as const) expect(callsNamed(source(f), ['answerFollowUp'], f).some((call) => call.includes(box)), f).toBe(true)
    expect(source('src/providers/daemon-connection.ts')).toMatch(/await this\.answerRelayedFollowUp\([^\n]*threadId, box, framed\)/)
    // Every caller of answerFollowUp is one of these (a new one fails until it passes the box on). held-send.ts names no box:
    // it asks only for a send with none, or one whose place gives way to the question's id, and only finds an answer on record.
    expect(callsNamed(source('src/web/routes/session-chat.ts'), ['lateSendAnswersAnother']).some((call) => call.includes('box: namedBox'))).toBe(true)
    expect(fs.readFileSync(path.join(ROOT, 'src/core/org/held-send.ts'), 'utf8')).toMatch(/\(send\.box && !idOverPlace\([^\n]*answersAnother\([^\n]*return false;\n\s*return !\(await answerFollowUp/)
    const callers: string[] = []
    const walk = (d: string) => { for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) { const p = `${d}/${e.name}`; if (e.isDirectory()) walk(p); else if (/\.ts$/.test(e.name) && /answerFollowUp\(\{/.test(fs.readFileSync(path.join(ROOT, p), 'utf8'))) callers.push(p) } }
    walk('src')
    expect(callers.sort()).toEqual(['src/core/org/delivered-send-filing.ts', 'src/core/org/held-send.ts', 'src/providers/daemon-connection.ts', 'src/web/routes/session-chat.ts', 'src/web/routes/session-send-v1.ts'])
  })
})
