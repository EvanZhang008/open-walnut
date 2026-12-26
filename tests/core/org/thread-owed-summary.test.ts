/**
 * His question on holding words is owed only while nothing the node wrote after it answers it
 * (src/core/org/answered-since.ts summaryAnswers, asked by the status rule). 2026-12-16: three answered cards, each summary
 * rewritten after his message, read 1, 6 and 2 unanswered and refused the node's close with "only your
 * holding words", and the call the refusal asked for would have put a card he had read back in his
 * unread. A summary written after his message (the card does not mark it outdated by it), not itself
 * holding words, on a thread in answered or needs, answers it; what still protects him stays refused.
 * Invented garden data; the summaries are written through the real writer (updateThread) where a
 * writer makes the shape, as the store holds them otherwise.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as model from '../../../src/core/org/threads-model.js'
import { finishedCloseRefusal, forgetNodeCloses, setNodeCloses } from '../../../src/core/org/thread-node-close.js'
import { threadRow } from '../../../src/ops/org-answer-shapes.js'
import { owedQuestions, questionRefusal } from '../../../src/core/org/thread-owed.js'
import { summaryAnswers } from '../../../src/core/org/answered-since.js'

const T0 = Date.UTC(2026, 11, 9, 9, 0, 0)
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString()
const by = 'task:lead' as const
const ID = 'th-0d0d0d0d0d01'
const RESULT = 'Sow the peas in March, two rows 40 cm apart; the netting is up.'
const HOLDS = 'On it, will report back.'

/** One thread of node `lead`, state answered, its summary written by a status line at 300 s unless `extra` says otherwise; its own TL;DR. */
const thread = (messages: model.ThreadMessage[], extra: Partial<model.OrgThread> = {}): model.OrgThread => ({
  id: ID, title: 'Pea rows', state: 'answered', createdAt: at(0), updatedAt: at(300), by,
  messages, reply: RESULT, replyAt: at(300), reply_by: by, lineReplyAt: at(300), latest: 'Pea rows: sown in March, netted.', ...extra,
} as model.OrgThread)
const file = (t: model.OrgThread): model.ThreadsFile => ({ version: 1, taskId: 'lead', threads: [t] })
/** His question with holding words a turn's line filed under it `after` seconds later. */
const heldQ = (id: string, sec: number, text: string, after = 10): model.ThreadMessage =>
  ({ id, at: at(sec), text, via: 'chat', answer: { at: at(sec + after), text: `Checking bed ${id.slice(-2)} now.`, part: true, interim: true } } as model.ThreadMessage)
const plainQ = (id: string, sec: number, text: string): model.ThreadMessage => ({ id, at: at(sec), text, via: 'chat' } as model.ThreadMessage)

const read = (t: model.OrgThread) => ({ unanswered: threadRow(t).unanswered, refused: finishedCloseRefusal(t)?.code ?? null })
const close = (t: model.OrgThread) => model.updateThread(file(t), t.id, { close: 'acked', close_why: 'Sown and netted.' }, by, at(9_000))

afterEach(() => forgetNodeCloses())

describe('a summary written after his held question answers it', () => {
  it('one question, holding words, a status line wrote the summary in working and then said answered: 0 unanswered, the close goes through', () => {
    // Through the real writer: a line in working writes no answer under his message, the same words in answered change nothing.
    let f = model.updateThread(file(thread([heldQ('tm-0d0d0d000001', 0, 'When do the peas go in?')], { state: 'working', reply: undefined, replyAt: undefined, lineReplyAt: undefined })), ID, { state: 'working', reply: RESULT }, by, at(200), undefined, { line: true }).file
    f = model.updateThread(f, ID, { state: 'answered', reply: RESULT }, by, at(300), undefined, { line: true }).file
    const t = f.threads[0]!
    expect(t.messages[0]!.answer).toMatchObject({ interim: true })
    expect(t.lineReplyAt).toBe(t.replyAt)
    expect(owedQuestions(t)).toEqual([])
    expect(read(t)).toEqual({ unanswered: 0, refused: null })
    setNodeCloses(true)
    const closed = close(t).thread
    expect(closed.closed).toMatchObject({ how: 'acked', why: 'Sown and netted.' })
    // Nothing written to the thread but the close: his messages, the summary and its time as they were.
    expect(closed.messages).toEqual(t.messages)
    expect({ reply: closed.reply, replyAt: closed.replyAt, state: closed.state }).toEqual({ reply: t.reply, replyAt: t.replyAt, state: t.state })
    expect(closed.messages.every((m) => m.readAt === undefined)).toBe(true)
  })

  it('six questions, each with only holding words, one summary after the last: 0 unanswered, it closes', () => {
    const t = thread([0, 1, 2, 3, 4, 5].map((i) => heldQ(`tm-0d0d0d00001${i}`, i * 600, `Which bed takes row ${i + 1}?`)), { replyAt: at(4_000), lineReplyAt: at(4_000), updatedAt: at(4_000) })
    expect(read(t)).toEqual({ unanswered: 0, refused: null })
    setNodeCloses(true)
    expect(close(t).thread.closed).toMatchObject({ how: 'acked' })
  })

  it('a later question of his outdates the summary for itself only: it is the one owed and named', () => {
    const t = thread([heldQ('tm-0d0d0d000021', 0, 'When do the peas go in?'), plainQ('tm-0d0d0d000022', 400, 'And the beans, when?')])
    expect(owedQuestions(t)).toEqual([{ id: 'tm-0d0d0d000022', why: 'none', text: 'And the beans, when?' }])
    expect(read(t)).toEqual({ unanswered: 1, refused: 'no_answer' })
    expect(questionRefusal(t, 'closed')!.message).toContain('tm-0d0d0d000022')
  })

  it('in needs the summary answers his question too; the close waits on his decision instead', () => {
    const t = thread([heldQ('tm-0d0d0d000031', 0, 'Pot or bed for the mint?')], { state: 'needs', reply: 'Mint spreads: a pot, or the bed with a barrier. Which one?' })
    expect(owedQuestions(t)).toEqual([])
    expect(read(t)).toEqual({ unanswered: 0, refused: 'not_reacted' })
  })
})

describe('what still protects him stays refused', () => {
  const Q = () => heldQ('tm-0d0d0d000041', 0, 'Is the compost ready to spread?')
  const owedHolding = (t: model.OrgThread) => {
    expect(owedQuestions(t).map((q) => q.why)).toEqual(['holding'])
    expect(read(t)).toEqual({ unanswered: 1, refused: 'no_answer' })
    setNodeCloses(true)
    expect(() => close(t)).toThrow(/tm-0d0d0d000041 .*only your holding words/)
  }

  it.each([
    ['no summary at all', { reply: undefined, replyAt: undefined, lineReplyAt: undefined }],
    ['a summary written before his question', { replyAt: at(-60), lineReplyAt: at(-60) }],
    ['a summary he wrote himself', { reply_by: 'human' }],
    ['the summary of a thread in working', { state: 'working' }],
    ['the summary of a thread in pending', { state: 'pending' }],
    ['his Acknowledge after his question, the summary before it', { replyAt: at(-60), lineReplyAt: at(-60), ackedAt: at(500) }],
  ] as Array<[string, Partial<model.OrgThread>]>)('%s: owed and refused', (_name, extra) => {
    owedHolding(thread([Q()], extra))
  })

  it('holding words filed after the summary: the node said it is still on it, owed', () => {
    owedHolding(thread([heldQ('tm-0d0d0d000041', 0, 'Is the compost ready to spread?', 400)]))
  })

  it('a reply\'s part that answered another message of his: its summary is no answer to this one; once handed back, that later answer stands for both, as his card says', () => {
    const t = thread([Q(), { ...plainQ('tm-0d0d0d000042', 100, 'And the leaf mould?'), answer: { at: at(300), text: RESULT, part: true } } as model.ThreadMessage], { replyIs: 'reply' })
    expect(summaryAnswers(t, t.messages[0]!)).toBe(false)
    expect(read(t)).toEqual({ unanswered: 0, refused: null })
    owedHolding({ ...t, state: 'working' })
    // An answer to a message he sent before this one stands for nothing here.
    owedHolding(thread([{ ...plainQ('tm-0d0d0d000042', -100, 'And the leaf mould?'), answer: { at: at(300), text: RESULT, part: true } } as model.ThreadMessage, Q()], { replyIs: 'reply' }))
  })

  it('a working line\'s words above a result he has not read: the result is from before his question, so it stays owed', () => {
    // The result at -60, his question at 0 with holding words at 10, then a working line on the
    // answered card: its words go over the result, the card stays answered (status-thread-line.ts
    // overResult), written through the real writer with the mark it leaves.
    const f0 = file(thread([Q(), heldQ('tm-0d0d0d000043', 5, 'And the leaf mould?')], { replyAt: at(-60), lineReplyAt: undefined }))
    const words = 'Turning the heap: 2 of 3 bays done.'
    const wrote = model.updateThread(f0, ID, { state: 'answered', reply: words, words_over: true }, by, at(400), undefined, { line: true }).file.threads[0]!
    // Both questions as they were: the writer files the words under the newest one.
    const t = { ...wrote, messages: f0.threads[0]!.messages }
    expect(t.wordsOver).toEqual({ at: at(400), resultAt: at(-60) })
    expect(summaryAnswers(t, t.messages[0]!)).toBe(false)
    expect(owedQuestions(t).map((q) => q.id)).toContain('tm-0d0d0d000041')
    expect(read(t).refused).toBe('no_answer')
    // The same words above a result written after his question: that result answers it.
    const later = { ...t, wordsOver: { ...t.wordsOver!, resultAt: at(200) } }
    expect(summaryAnswers(later, later.messages[0]!)).toBe(true)
    // A mark that does not know its result's time answers nothing.
    const noTime = { ...t.wordsOver! }
    delete noTime.resultAt
    expect(summaryAnswers({ ...t, wordsOver: noTime }, t.messages[0]!)).toBe(false)
  })

  it('the refusal\'s call is true: the summary written in answered after it lets the close through', () => {
    setNodeCloses(true)
    const t = thread([Q()], { state: 'working' })
    const answered = model.updateThread(file(t), ID, { reply: 'Spread it now: the heap is dark and crumbly.', state: 'answered' }, by, at(600)).file
    expect(read(answered.threads[0]!).unanswered).toBe(0)
    expect(model.updateThread(answered, ID, { close: 'acked', close_why: 'Compost spread.' }, by, at(700)).thread.closed).toMatchObject({ how: 'acked' })
  })
})

describe('a record an older version wrote', () => {
  it('a summary written before replyAt existed (no time, no writer): it has no time after his question, so it is owed', () => {
    const t = thread([Q0()], { replyAt: undefined, reply_by: undefined, lineReplyAt: undefined })
    expect(read(t)).toEqual({ unanswered: 1, refused: 'no_answer' })
    // The store stamps it on its next write never later than his last message (stampLegacyReplyAt): still owed.
    const stamped = model.stampLegacyReplyAt(file(t)).threads[0]!
    expect(stamped.replyAt! <= stamped.messages[0]!.at).toBe(true)
    expect(read(stamped)).toEqual({ unanswered: 1, refused: 'no_answer' })
  })

  it('a summary with its time but no writer and no line mark (before 2026-11-09 and 2026-11-23): the node\'s, as the card reads it, and it closes', () => {
    const t = thread([Q0()], { reply_by: undefined, lineReplyAt: undefined })
    expect(read(t)).toEqual({ unanswered: 0, refused: null })
    setNodeCloses(true)
    expect(close(t).thread.closed).toMatchObject({ how: 'acked' })
  })
})

function Q0(): model.ThreadMessage {
  return heldQ('tm-0d0d0d000051', 0, 'Should the beans go in now?')
}
