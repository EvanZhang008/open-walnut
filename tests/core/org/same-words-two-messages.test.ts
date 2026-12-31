/**
 * Two messages may say the same words. Which one is meant, was read, or was corrected is told by its id, its time or a
 * mark on it, never by the words being alike. Each case: the same words twice, one record apart. Made-up garden threads.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { inDecision, questionMessage } from '../../../src/core/org/choice-reads.js'
import { nodeWroteSince } from '../../../src/core/org/still-waits.js'
import { answerMark } from '../../../src/core/org/answer-mark.js'
import { answerReplacedInRequests, setAnswerReplacedRead } from '../../../src/core/org/thread-answer-replaced.js'
import { oneBody } from '../../../src/core/org/thread-one-body.js'
import { pressedReplies } from '../../../src/core/org/thread-press-replies.js'
import { repliedSeen } from '../../../src/core/org/thread-requests-ack.js'
import { replyBox } from '../../../src/core/org/thread-requests.js'

const at = (min: number) => new Date(Date.UTC(2026, 0, 5, 8) + min * 60_000).toISOString()
const SAME = 'The long bed is dug and the beans went in this morning.'
const reply = (n: number, min: number, extra: object = {}) => ({ id: `rp-${String(n).padStart(12, '0')}`, n, name: `A${n}`, kind: 'answer', text: SAME, at: at(min), filedAt: at(min), from: 'summary', placed: true, ...extra })
const his = (id: string, req: number, min: number, replies: object[], extra: object = {}) => ({ id, req, round: 'A', via: 'chat', at: at(min), text: 'Is it dug?', replies, ...extra })
const thread = (messages: object[], extra: object = {}) => ({ id: 'th-garden000001', title: 'Beds', state: 'answered', tno: 1, createdAt: at(0), updatedAt: at(60), messages, ...extra }) as never

beforeAll(() => { setAnswerReplacedRead(() => true) })
afterAll(() => { setAnswerReplacedRead(() => false) })

describe('the same words in two messages', () => {
  it('a press on one reply reads that one: the other stays unread', () => {
    const t = thread([his('tm-beans', 1, 1, [reply(1, 5)]), his('tm-peas', 2, 10, [reply(1, 15, { id: 'rp-000000000002' })])])
    expect(pressedReplies(t, [{ id: replyBox({ req: 1, name: 'A1' }), at: at(5) }]).replies).toEqual([{ req: 1, name: 'A1' }])
  })

  it('an answer is the reply of its own time: a correction of the other one leaves it standing', () => {
    const slot = (min: number) => { const a = { text: SAME, at: at(min) }; return { answer: a, answerFiled: answerMark(a) } }
    const peas = his('tm-peas', 2, 10, [reply(1, 15), reply(2, 20, { text: 'The peas are in as well.', replaces: 'A1' })], slot(15))
    const beans = his('tm-beans', 1, 1, [reply(1, 5)], slot(5))
    const t = { messages: [beans, peas] }
    expect(answerReplacedInRequests(t, peas)).toBe(true)
    expect(answerReplacedInRequests(t, beans)).toBe(false)
  })

  it('an answer of other words, filed moments from a corrected reply, is not that reply: it stays drawn', () => {
    const a = { text: 'The peas wait for the net.', at: at(15) }
    const peas = his('tm-peas', 2, 10, [reply(1, 15.2), reply(2, 20, { text: 'The peas are in as well.', replaces: 'A1' })], { answer: a, answerFiled: answerMark(a) })
    expect(answerReplacedInRequests({ messages: [peas] }, peas)).toBe(false)
  })

  it('his words to one reply read its copy, and leave another answer of the same moment unread', () => {
    const t = (text: string) => thread([his('tm-beans', 1, 1, [reply(1, 5.2)], { answer: { text, at: at(5) } })])
    const seen = (text: string) => repliedSeen(t(text), [{ req: 1, name: 'A1' }]).map((x) => x.id)
    expect(seen(SAME)).toEqual(['tm-beans'])
    expect(seen('The hose is still missing.')).toEqual([])
  })

  it('a summary that says a holding answer again later is a word of its own; the one written with it is not', () => {
    const m = { id: 'tm-beans', at: at(1), answer: { text: 'Looking now.', at: at(2), interim: true } }
    // A turn's end files the two a moment apart.
    const card = (min: number) => ({ messages: [m], reply: 'Looking now.', replyAt: at(min), replyIs: 'update' }) as never
    expect(nodeWroteSince(card(2.01), m as never)).toBe(false)
    expect(nodeWroteSince(card(9), m as never)).toBe(true)
  })

  it('words are a decision\'s own by the time they were said, whatever another message says', () => {
    const one = { reply: reply(1, 5, { kind: 'ask' }), text: SAME, under: ['tm-beans'], beside: [at(9)] } as never
    expect(inDecision(SAME, at(5), [{ id: 'tm-beans' }], one)).toBe(true)
    expect(inDecision(SAME, at(9.01), [{ id: 'tm-beans' }], one)).toBe(false)
  })

  it('a question whose words differ from it only in a space keeps its words', () => {
    const t = thread([his('tm-beans', 1, 1, [reply(1, 5, { kind: 'ask', askId: 'ak-1', ask: 'Dig now?', text: 'Dig  now?' })])], { state: 'needs', ask: 'Dig now?', askId: 'ak-1' })
    expect(questionMessage(t, 'ak-1')?.text).toBe('Dig  now?')
  })

  it('a first post another spacing apart from the summary is put as the one text both hold', () => {
    const t = thread([], { opener: { text: 'Dig  the bed.', at: at(0), from: 'node', by: 'agent' }, reply: 'Dig the bed.', replyAt: at(0), description: '' }) as never as Parameters<typeof oneBody>[0]
    expect(oneBody(t).opener?.text).toBe('Dig the bed.')
  })
})
