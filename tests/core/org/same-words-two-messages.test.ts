/**
 * Two messages may say the same words. Which one is meant, was read, or was corrected is told by its id, its time or a
 * mark on it, never by the words being alike. Each case: the same words twice, one record apart. Made-up garden threads.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { earlierAsksOf } from '../../../src/core/org/ask-earlier.js'
import { decisionBoxSeen, inDecision, questionMessage } from '../../../src/core/org/choice-reads.js'
import { EARLIER_LABEL, replyDescription } from '../../../src/core/org/thread-reply-view.js'
import { boxesOfCard } from '../../../src/core/org/thread-card-boxes.js'
import { cardView, exchangesOf } from '../../../src/core/org/thread-view.js'
import { nodeWroteSince } from '../../../src/core/org/still-waits.js'
import { answerMark } from '../../../src/core/org/answer-mark.js'
import { answerReplacedInRequests, setAnswerReplacedRead } from '../../../src/core/org/thread-answer-replaced.js'
import { oneBody } from '../../../src/core/org/thread-one-body.js'
import { pressedReplies } from '../../../src/core/org/thread-press-replies.js'
import { repliedSeen } from '../../../src/core/org/thread-requests-ack.js'
import { replyBox } from '../../../src/core/org/thread-requests.js'
import { named } from '../../../src/core/org/which-message-name.js'

const at = (min: number) => new Date(Date.UTC(2026, 0, 5, 8) + min * 60_000).toISOString()
const SAME = 'The long bed is dug and the beans went in this morning.'
const reply = (n: number, min: number, extra: object = {}) => ({ id: `rp-${String(n).padStart(12, '0')}`, n, name: `A${n}`, kind: 'answer', text: SAME, at: at(min), filedAt: at(min), from: 'summary', placed: true, ...extra })
const his = (id: string, req: number, min: number, replies: object[], extra: object = {}) => ({ id, req, round: 'A', via: 'chat', at: at(min), text: 'Is it dug?', replies, ...extra })
const thread = (messages: object[], extra: object = {}) => named({ id: 'th-garden000001', title: 'Beds', state: 'answered', tno: 1, createdAt: at(0), updatedAt: at(60), messages, ...extra }) as never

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
    // Other words a moment after it are words of its own too.
    expect(nodeWroteSince({ messages: [m], reply: 'The spade broke.', replyAt: at(2.5), replyIs: 'update' } as never, m as never)).toBe(true)
  })

  it('words are a decision\'s own by the time they were said, whatever another message says', () => {
    const one = { reply: reply(1, 5, { kind: 'ask' }), text: SAME, under: ['tm-beans'], beside: [{ at: at(9), text: SAME }] } as never
    expect(inDecision(SAME, at(5), [{ id: 'tm-beans' }], one)).toBe(true)
    expect(inDecision(SAME, at(9.01), [{ id: 'tm-beans' }], one)).toBe(false)
  })

  it('in doubt the words are the other message\'s, his to read: two of one time, or one that says them elsewhere', () => {
    const one = (beside: object) => ({ reply: reply(1, 5, { kind: 'ask' }), text: `${SAME} Now or later?`, under: ['tm-beans'], beside: [beside] }) as never
    const his_ = [{ id: 'tm-beans' }]
    expect(inDecision(SAME, at(5), his_, one({ at: at(5), text: SAME }))).toBe(false)
    expect(inDecision(SAME, at(5), his_, one({ at: at(5), text: 'Another.' }))).toBe(true)
    expect(inDecision(SAME, at(5.01), his_, one({ at: at(9), text: SAME }))).toBe(false)
    expect(inDecision(SAME, at(5.01), his_, one({ at: at(9), text: 'Another.' }))).toBe(true)
  })

  it('an answer is no draft of a question for standing near it in time: put again elsewhere, it leaves the answer unread', () => {
    const PEAS = 'The peas are in, two rows by the fence.', a = { text: PEAS, at: at(5) }
    for (const min of [5.2, 4.2]) for (const words of ['Canes or spirals?', `${PEAS}\n\nCanes or spirals?`, PEAS]) {
      const peas = his('tm-peas', 1, 1, [reply(1, 2, { text: 'The net is on order.' }), reply(2, 3, { text: 'The net came today.', replaces: 'A1' }),
        reply(3, 5.01, { text: `${PEAS}\n\n${EARLIER_LABEL.en} The net came today.` })], { answer: a, answerFiled: answerMark(a) })
      const asks = { kind: 'ask', askId: 'ak-1', ask: 'Canes or spirals?' }
      const beans = his('tm-beans', 2, 1, [reply(1, min, { ...asks, text: words, acted: { how: 'legacy', at: at(9) } }), reply(2, 9, { ...asks, text: 'Canes or spirals now?' })])
      // Only its copy, letter for letter, says it was that question's draft.
      expect(answerReplacedInRequests({ messages: [peas, beans] }, peas), `${min} ${words}`).toBe(words === PEAS)
    }
  })

  it('the summary that is a copy of the newest answer stays the summary, whichever was filed a moment later', () => {
    const at5 = { text: SAME, at: at(5.01) }, t = thread([his('tm-beans', 1, 1, [], { answer: at5, readAt: at(6) })], { reply: SAME, replyAt: at(5) }) as never as Parameters<typeof cardView>[0]
    expect(replyDescription(t, exchangesOf(t), new Set(), at(5))).toMatchObject({ text: SAME, stored: true })
  })

  it('the box of a decision and his choice stand on one entry, though another message says the same words', () => {
    const answer = (min: number) => ({ text: SAME, at: at(min), part: true })
    const t = thread([
      his('tm-beans', 1, 1, [reply(1, 5, { kind: 'ask', askId: 'ak-1', ask: 'Beans or peas?', options: ['Beans', 'Peas'], from: 'ask' })], { answer: answer(5) }),
      his('tm-peas', 2, 10, [reply(1, 15, { round: 'B' })], { answer: answer(15) }),
    ], { state: 'needs', ask: 'Beans or peas?', askId: 'ak-1', needsAt: at(5), options: ['Beans', 'Peas'], reply: SAME, replyAt: at(15), replyIs: 'reply' }) as never as Parameters<typeof cardView>[0]
    const b = boxesOfCard(t as never, cardView(t, new Set(), { reply: true }), new Set(), true, Date.parse(at(60)))
    expect(decisionBoxSeen(t as never, new Set())).toEqual({ id: 'tm-beans', at: at(5) })
    expect(b.decision?.messages.map((m) => m.id)).toEqual(['tm-beans'])
    expect(b.open.find((x) => x.key === 'tm-peas')?.ack, 'the other one keeps its Acknowledge').toEqual({ id: 'tm-peas', at: at(15) })
  })

  it('a kept question with no id is found by the name the page gives it, so its earlier words open', () => {
    const q = { id: undefined, kind: 'ask', askId: 'ak-1', ask: 'Dig now?', from: 'ask' }
    const t = thread([his('tm-beans', 1, 1, [reply(1, 5, { ...q, text: 'The soil is dry.' }), reply(2, 9, { ...q, text: 'The soil is wet now.' })]), { id: 'tm-late', at: at(7), text: 'And the peas?', via: 'chat' }])
    expect(earlierAsksOf(t, `A2 ${at(9)}`)).toHaveLength(earlierAsksOf(thread([his('tm-beans', 1, 1, [reply(1, 5, { ...q, text: 'The soil is dry.' }), reply(2, 9, { ...q, id: 'rp-x00000000002', text: 'The soil is wet now.' })]), { id: 'tm-late', at: at(7), text: 'And the peas?', via: 'chat' }]), 'rp-x00000000002').length)
    expect(earlierAsksOf(t, `A2 ${at(9)}`).map((v) => v.text)).toEqual(['The soil is dry.'])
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
