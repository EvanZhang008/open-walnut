/**
 * Words stored as a reply are drawn where that reply is stored, once, with their status and key
 * (web/src/components/org/request-stored-words.ts; 2026-12-26, his open cards: 55 answers stood under a later question, for the
 * one place an answer had before replies held them there too). Every count here runs on the card (List, Tree, chat card) and on
 * By conversation. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EARLIER_LABEL } from '../../src/core/org/thread-reply-view'
import { pressedReplies } from '../../src/core/org/thread-press-replies'
import { eachOf } from '../../web/src/components/org/request-each'
import { besideOwn, ownWords } from '../../web/src/components/org/request-more-answers'
import { headOfBox, requestHeads } from '../../web/src/components/org/request-runs'
import { answeredWith } from '../../web/src/components/org/request-stored-words'
import { answeredAtWords } from '../../web/src/components/org/request-answered-words'
import { waitsOn } from '../../web/src/components/org/waits-on'
import { boxesIn, itemsOfThread } from '../../web/src/components/org/thread-time-model'
import type { CardBox } from '../../web/src/components/org/thread-card-boxes-model'
import type { OrgThread } from '../../src/core/org/threads-model'
import { seeded } from '../helpers/made-up-threads'
import { requestPageBoxes, requestSwitches } from '../helpers/request-page'

beforeEach(() => requestSwitches(true))
afterEach(() => requestSwitches(false))

const NOW = Date.now()
const at = (min: number, s = 0) => new Date(NOW - min * 60_000 + s * 1000).toISOString()
type Row = Record<string, any>
let ids = 0
const id = (p: string) => `${p}-${String(++ids).padStart(12, '0')}`
const reply = (name: string, when: string, text: string, more: Row = {}): Row => ({ name, id: id('rp'), at: when, filedAt: when, kind: 'answer', text, from: 'answer', ...more })
const told = (name: string, when: string, text: string) => reply(name, when, text, { kind: 'update', told: true, acted: { how: 'told', at: when } })
const old = (text: string, when: string, more: Row = {}) => ({ text, at: when, part: true, ...more })
const his = (req: number, min: number, more: Row = {}): Row => ({ id: id('tm'), at: at(min), text: `question ${req}`, via: 'chat', req, round: 'C', asks: `Bed ${req}`, ...more })
const thread = (more: Row): OrgThread => ({ id: 'th-000000000001', title: 'Spring beds', titled: true, state: 'answered', createdAt: at(900), updatedAt: at(1), messages: [], ...more }) as never
const ASK = { state: 'needs', needsAt: at(100), ask: 'Which shelf first?', askId: 'ask-000000000001', options: [{ label: 'South' }, { label: 'North' }] }
const asks = (name: string, when: string, text: string) => reply(name, when, text, { kind: 'ask', from: 'ask', ask: ASK.ask, askId: ASK.askId, options: ['South', 'North'] })
const TRAYS = 'Six trays fit on the south shelf, and the north shelf takes four more.'
const WHY = Array.from({ length: 6 }, (_, i) => `Part ${i} says what each shelf needs before the frost, and what it costs in days and in money.`).join('\n\n')

type Box = CardBox<never>
interface Piece { req: number[]; text: string; status?: string; acks: Array<{ id: string; at: string }>; open: boolean; kind: string }
/** What each view draws of `raw`, piece by piece, as the page does. */
const VIEWS: Record<string, (raw: OrgThread) => { boxes: Box[]; pieces: Piece[] }> = {
  'the card': (raw) => { const { t, boxes: b } = requestPageBoxes(raw); return drawn(t, [...(b.decision ? [[b.decision, true]] : []), ...b.open.map((x) => [x, true]), ...b.earlier.map((x) => [x, false])] as never) },
  'By conversation': (raw) => { const { t } = requestPageBoxes(raw); return drawn(t, itemsOfThread(t as never, new Set(), NOW, { decision: (x) => ({ stored: x, decides: raw.state === 'needs' }), everyAck: true, once: true, status: true }).flatMap((c) => boxesIn(c).sort((x, y) => Number(y.kind === 'decision') - Number(x.kind === 'decision')).map((b) => [b, !c.read])) as never) },
}
function drawn(t: unknown, line: Array<[Box, boolean]>): { boxes: Box[]; pieces: Piece[] } {
  const pieces = line.flatMap(([b, open]) => { const { before, after } = besideOwn(b); return [...before, ownWords(b), ...after].filter((p) => p.text?.trim()).map((p): Piece => {
    const each = eachOf(t as never, b, p)
    return { req: b.messages.map((m) => (m as Row).req), text: p.text!, status: each.status, acks: each.acks, open, kind: b.kind }
  }) })
  return { boxes: line.map(([b]) => b), pieces }
}
const says = (raw: OrgThread, view: string) => VIEWS[view]!(raw).pieces.map((p) => [p.req.join('+'), p.text, p.status])

describe.each(Object.keys(VIEWS))('words stored as a reply, in %s', (view) => {
  it('an answer stays under the question that has it as its reply, though the old place of a later question holds the same words', () => {
    for (const own of [old('On it.', at(290), { interim: true }), old(TRAYS, at(200)), undefined]) {
      const raw = thread({ messages: [his(10, 300, { ...(own ? { answer: own } : {}), replies: [told('C1', at(290), 'On it.'), reply('C2', at(200), TRAYS)] }), his(11, 250, { answer: old(TRAYS, at(200, 1)) })] })
      expect(says(raw, view)).toEqual([['10', 'On it.', 'acknowledged'], ['10', TRAYS, 'read']])
      // Nobody answered the later one: "No reply yet", on the line it folds to as well.
      expect(raw.messages.map(waitsOn(raw as never) as never)).toEqual([false, true])
      expect(VIEWS[view]!(raw).boxes.filter((b) => b.kind === 'waiting').map((b) => [b.messages.map((m) => (m as Row).req), b.waits, answeredWith(raw as never, b)])).toEqual([[[11], undefined, undefined]])
    }
  })

  // 2026-12-27, seven on two of his cards: each had its answer, under what he wrote next, and the server lists none of them.
  it('his words on a decision whose answer stands under his next message do not say No reply yet', () => {
    const act = { ...his(0, 120, { text: 'South, but is it dry enough?', answer: old(TRAYS, at(100, 1)) }), req: undefined, reactsTo: { req: 10 }, answers: { ask_id: ASK.askId } }
    const raw = thread({ messages: [his(10, 300, { replies: [asks('C1', at(200), WHY)] }), act, his(11, 110, { replies: [reply('D1', at(100), TRAYS)] })] })
    expect(waitsOn({ ...raw, status5: { thread: 'done', messages: {} } } as never)(act as never)).toBe(false)
    expect(waitsOn({ ...raw, status5: { thread: 'done', messages: {}, unanswered: [act.id] } } as never)(act as never)).toBe(true)
  })

  it('one answer that is a reply of two questions stands under the newest, once, with one key for both, unread while either is; the other names that Request', () => {
    // Filed a second apart, or at the very same moment (one box of the card till it is cut).
    for (const first of [{}, { acted: { how: 'ack', at: at(100) } }]) for (const s of [0, 1]) {
      const raw = thread({ messages: [his(10, 300, { answer: old(TRAYS, at(200)), replies: [reply('C1', at(200), TRAYS, first)] }), his(11, 250, { answer: old(TRAYS, at(200, s)), replies: [reply('D1', at(200, s), TRAYS)] })] })
      const { boxes, pieces } = VIEWS[view]!(raw)
      expect(pieces.map((p) => [p.req, p.text, p.status])).toEqual([[[11], TRAYS, 'read']])
      expect(pressedReplies(raw as never, pieces[0]!.acks).replies.map((r) => r.name).sort()).toEqual('acted' in first ? ['D1'] : ['C1', 'D1'])
      expect(boxes.filter((b) => b.kind === 'waiting').map((b) => [answeredWith(raw as never, b), b.waits])).toEqual([[raw.messages[1]!.id, false]])
    }
    // Both read: read, and no key.
    const read = { acted: { how: 'ack', at: at(100) } }
    const raw = thread({ messages: [his(10, 300, { replies: [reply('C1', at(200), TRAYS, read)], answer: old(TRAYS, at(200)) }), his(11, 250, { answer: old(TRAYS, at(200, 1)), replies: [reply('D1', at(200, 1), TRAYS, read)] })] })
    expect(VIEWS[view]!(raw).pieces.map((p) => [p.req, p.status, p.acks])).toEqual([[[11], 'acknowledged', []]])
  })

  it('one stored under the later question as an answer to both stands there, and the earlier one names that Request', () => {
    const raw = thread({ messages: [his(10, 300, { answer: old(TRAYS, at(200)) }), his(11, 250, { answer: old(TRAYS, at(200)), replies: [reply('D1', at(200), TRAYS, { for: [10] })] })] })
    const { boxes, pieces } = VIEWS[view]!(raw)
    expect(pieces.map((p) => [p.req, p.status])).toEqual([[[11], 'read']])
    expect(boxes.filter((b) => b.kind === 'waiting').map((b) => answeredWith(raw as never, b))).toEqual([raw.messages[1]!.id])
  })

  it('a question put to him with one more paragraph in the old place is one message: the decision says it whole, and nothing is said twice', () => {
    const news = 'I measured both shelves this morning. '.repeat(12).trim(), whole = `${WHY}\n\nI would start with the south one, for it warms first.`
    const raw = thread({ ...ASK, reply: WHY, replyAt: at(100), messages: [his(10, 300, { answer: old(whole, at(99)), replies: [told('A1', at(290), 'On it.'), reply('A2', at(200), news, { kind: 'update', from: 'summary' }), asks('A3', at(100), WHY)] })] })
    expect(VIEWS[view]!(raw).pieces.map((p) => [p.kind === 'decision', p.text, p.kind === 'decision' || p.status])).toEqual([[true, whole, true], [false, 'On it.', 'acknowledged'], [false, news, 'read']])
  })

  it('an answer no reply on the thread holds is drawn, whatever replies stand beside it', () => {
    const LONG = 'I looked at the hose first: it leaks at the second joint, so I ordered two washers, and I measure the shelves after lunch.', HOSE = 'The hose is mended and the tap no longer drips at night.'
    const ack = { acted: { how: 'ack', at: at(150) } }, chosen = { ...asks('C1', at(200), WHY), acted: { how: 'choice', at: at(150) } }
    const beside: Array<[Row, Row[]]> = [
      [old(TRAYS, at(200)), [told('C1', at(290), 'On it.')]],
      [old(TRAYS, at(100)), [reply('C1', at(200), HOSE, ack)]],
      [old(TRAYS, at(100)), [reply('C1', at(200), HOSE)]],
      [old(`${HOSE}\n\n${TRAYS}`, at(200)), [reply('C1', at(200), HOSE)]],
      [old(TRAYS, at(100)), [chosen]],
      [old(LONG, at(100), { interim: true }), [told('C1', at(290), 'On it.')]],
    ]
    for (const [answer, replies] of beside) {
      const drawn = VIEWS[view]!(thread({ messages: [his(10, 300, { answer, replies })] })).pieces
      for (const text of [answer.text as string, ...replies.map((r) => r.text as string)]) expect([text, drawn.filter((p) => p.text.includes(text)).length]).toEqual([text, 1])
    }
    // One more paragraph than its unread reply: that reply's status and key, as before.
    const [p] = VIEWS[view]!(thread({ messages: [his(10, 300, { answer: beside[3]![0], replies: beside[3]![1] })] })).pieces
    expect([p!.status, p!.acks.length]).toEqual(['read', 1])
  })

  it('a question whose answer stands with another Request keeps what it was told on the way, and waits for nothing', () => {
    const LONG = 'I looked at the hose first, and I measure the shelves after lunch.'
    for (const own of [undefined, old(TRAYS, at(200)), old(LONG, at(290), { interim: true })]) for (const read of [{}, { acted: { how: 'ack', at: at(100) } }]) {
      const raw = thread({ messages: [his(10, 300, { ...(own ? { answer: own } : {}), replies: [told('C1', at(290), LONG), reply('C2', at(200), TRAYS, read)] }), his(11, 250, { answer: old('On it.', at(201), { interim: true }), replies: [told('D1', at(201), 'On it.'), reply('D2', at(200, 1), TRAYS, read)] })] })
      const { boxes, pieces } = VIEWS[view]!(raw)
      expect(pieces.map((p) => [p.req.join(), p.text]).sort()).toEqual([['10', LONG], ['11', 'On it.'], ['11', TRAYS]])
      const first = boxes.find((b) => (b.messages as Row[]).some((m) => m.req === 10))!
      expect([first.kind, first.waits, answeredWith(raw as never, first)]).toEqual(['holding', false, raw.messages[1]!.id])
    }
  })

  it('the same short answer of two turns, seconds apart, is two answers, each with a key of its own', () => {
    for (const ids of [[{ write: 'w1' }, { write: 'w2' }], [{ msgId: 'm1' }, { msgId: 'm2' }]] as const) for (const slots of [true, false]) {
      const raw = thread({ messages: [his(10, 300, { ...(slots ? { answer: old('Done.', at(200)) } : {}), replies: [reply('C1', at(200), 'Done.', ids[0])] }), his(11, 290, { answer: old('Done.', at(200, 40)), replies: [reply('D1', at(200, 40), 'Done.', ids[1])] })] })
      const { pieces } = VIEWS[view]!(raw)
      expect(pieces.map((p) => [p.req.join(), p.text, p.status, pressedReplies(raw as never, p.acks).replies.map((r) => r.name)]).sort()).toEqual([['10', 'Done.', 'read', ['C1']], ['11', 'Done.', 'read', ['D1']]])
    }
    // Both beside longer words of their questions.
    const raw = thread({ messages: [his(10, 300, { answer: old(TRAYS, at(190)), replies: [reply('C1', at(200), 'Done.', { write: 'w1' }), reply('C2', at(190), TRAYS, { write: 'w3' })] }), his(11, 290, { answer: old('Done.', at(200, 40)), replies: [reply('D1', at(200, 40), 'Done.', { write: 'w2' })] })] })
    expect(VIEWS[view]!(raw).pieces.filter((p) => p.text === 'Done.').map((p) => [p.req.join(), p.acks.length]).sort()).toEqual([['10', 1], ['11', 1]])
  })

  it('a reply handled under one question and not read under the next stands once, under the next, with its key; the first waits for nothing', () => {
    for (const s of [0, 1]) for (const [on4, on5] of [[true, true], [true, false], [false, true], [false, false]]) {
      const raw = thread({ messages: [his(4, 300, { ...(on4 ? { answer: old(TRAYS, at(200)) } : {}), replies: [reply('D1', at(200), TRAYS, { acted: { how: 'ack', at: at(100) } })] }), his(5, 250, { ...(on5 ? { answer: old(TRAYS, at(200, s)) } : {}), replies: [reply('E1', at(200, s), TRAYS)] })] })
      const { boxes, pieces } = VIEWS[view]!(raw)
      expect(pieces.map((p) => [p.req, p.status, p.open, pressedReplies(raw as never, p.acks).replies.map((r) => r.name)])).toEqual([[[5], 'read', true, ['E1']]])
      expect(boxes.filter((b) => !b.text).map((b) => [b.waits, answeredWith(raw as never, b)])).toEqual([[false, raw.messages[1]!.id]])
    }
  })

  it('an unread reply stands under its own question, whatever an earlier one was told: the same short words, longer words with these in them, or a part of it', () => {
    const HOSE = 'The hose is mended and the tap no longer drips at night.', WHOLE = `Measured.\n\n${TRAYS}\n\nI start on Saturday.`, ack = { acted: { how: 'ack', at: at(150) } }
    const one = (text: string, when: string) => his(1, 500, { answer: old(text, when), replies: [reply('A1', when, text, ack)] })
    const five = (text: string, when: string, more: Row = {}) => his(5, 250, { answer: old(HOSE, at(190)), replies: [reply('E1', when, text), reply('E2', at(190), HOSE, ack)], ...more })
    const threads: Array<[string, Row[]]> = [
      ['Done.', [one('Done.', at(490)), five('Done.', at(220))]],
      ['Done.', [one('Done.', at(490)), five('Done.', at(200), { answer: old('Done.', at(200)) })]],
      [TRAYS, [one(WHOLE, at(490)), five(TRAYS, at(220))]],
      [WHOLE, [one(TRAYS, at(200)), five(WHOLE, at(200, 1))]],
      [WHOLE, [his(1, 500, { answer: old(TRAYS, at(200)), replies: [told('A1', at(490), 'On it.')] }), five(WHOLE, at(200, 1))]],
      [TRAYS, [his(1, 500, { answer: old(TRAYS, at(200)) }), his(5, 250, { replies: [reply('E1', at(200, 1), TRAYS, { for: [1] })] })]],
    ]
    for (const [text, messages] of threads) {
      const raw = thread({ messages }), { boxes, pieces } = VIEWS[view]!(raw)
      expect(pieces.filter((p) => p.status === 'read').map((p) => [p.req, p.text, p.open, pressedReplies(raw as never, p.acks).replies.map((r) => r.name)])).toEqual([[[5], text, true, ['E1']]])
      // Nothing of it is asked for in Request 1.
      expect(boxes.filter((b) => (b.messages as Row[]).some((m) => m.req === 1)).map((b) => b.ack)).toEqual([null])
    }
    // Sent from Request 1's own Reply, his message is in Request 1, and what answers it with it.
    const raw = thread({ messages: [one(HOSE, at(490)), his(5, 250, { replies: [reply('E1', at(200), TRAYS)] })] })
    ;(raw.messages[1] as Row).sameAs = raw.messages[0]!.id
    const box = VIEWS[view]!(raw).boxes.find((b) => b.text === TRAYS)!, heads = requestHeads(raw as never)
    expect([(b => b.messages.map((m) => (m as Row).req))(box), headOfBox(heads, box)?.n]).toEqual([[5], 1])
  })

  it('an unread reply stands under its own message, once, whatever another message of another moment says in the same words', () => {
    const HOSE = 'The hose is mended and the tap no longer drips at night.', ack = { acted: { how: 'ack', at: at(150) } }
    const post = (text: string) => ({ opener: { id: id('rp'), text, at: at(800), from: 'node', by: 'agent', req: 9, round: 'A', replies: [reply('Z1', at(800), text, { kind: 'update', from: 'opener', ...ack })] } })
    const two = (text: string): Row[] => [his(1, 500, { answer: old(HOSE, at(480)), replies: [reply('A1', at(480), HOSE, ack), reply('A2', at(400), text)] })]
    const threads: Array<[string, Row]> = [
      // The first post said it, long before.
      [TRAYS, { ...post(TRAYS), messages: two(TRAYS) }],
      // His next message has the old place of this one, and a reply of its own later in the very same words.
      ['Done.', { messages: [...two('Done.'), his(5, 300, { answer: old('Done.', at(400)), replies: [reply('E1', at(200), 'Done.', ack)] })] }],
      // A question put to him later says it.
      [TRAYS, { ...ASK, reply: TRAYS, replyAt: at(100), messages: [...two(TRAYS), his(5, 300, { replies: [asks('E1', at(100), TRAYS)] })] }],
      // The card's update carries it as an older note.
      [TRAYS, { reply: `The path is dug.\n\n${EARLIER_LABEL.en} ${TRAYS}`, replyAt: at(90), messages: two(TRAYS) }],
      // The card's update says it later, as one of its own paragraphs, or in nothing but these words.
      ['Done.', { reply: 'The path is dug.\n\nDone.', replyAt: at(90), messages: two('Done.') }],
      [TRAYS, { reply: TRAYS, replyAt: at(90), messages: two(TRAYS) }],
    ]
    for (const [text, more] of threads) {
      const raw = thread(more), its = VIEWS[view]!(raw).pieces.filter((p) => p.acks.some((a) => a.id === '#1 A2'))
      expect(its.map((p) => [p.req, p.text, p.status, p.open])).toEqual([[[1], text, 'read', true]])
    }
  })

  it('a message of his whose answer stands in another box says which one, by its number, his own words there, or what that box is', () => {
    const says = (more: Row, req: number): unknown => {
      const raw = thread(more), { t } = requestPageBoxes(raw), b = VIEWS[view]!(raw).boxes.find((x) => (x.messages as Row[]).at(-1)?.req === req)!, heads = requestHeads(t as never)
      return [b.text, answeredAtWords(b, t as never, heads, headOfBox(heads, b)?.id ?? b.key, NOW)?.words]
    }
    const none = { asks: undefined }, both = (more: Row): Row => ({ messages: [his(10, 300, { ...none, answer: old(TRAYS, at(200)), replies: [reply('C1', at(200), TRAYS)] }), his(11, 250, { ...more, answer: old(TRAYS, at(200, 1)), replies: [reply('D1', at(200, 1), TRAYS)] })] })
    expect(says(both({}), 10)).toEqual([undefined, 'Answered with Request 1'])
    expect(says(both(none), 10)).toEqual([undefined, 'Answered with your message \u201cquestion 11\u201d'])
    // A question he is asked now stands right there, a box of its own: nothing is said of it.
    expect(says({ ...ASK, reply: WHY, replyAt: at(100), messages: [his(10, 300, none), his(11, 250, { ...none, replies: [asks('D1', at(100), WHY)] })] }, 11)).toEqual([undefined, undefined])
    // One nobody answered says nothing of the kind.
    expect(says({ messages: [his(10, 300, { answer: old(TRAYS, at(200)), replies: [reply('C1', at(200), TRAYS)] }), his(11, 150)] }, 11)).toEqual([undefined, undefined])
  })

  it('a reply that opened the card too is one message, under what he asked, with its key; a first post that says more keeps its box', () => {
    const post = (text: string, when: string, ...more: Row[]) => ({ id: id('rp'), text, at: when, from: 'node', by: 'agent', req: 9, round: 'A', replies: [reply('Z1', when, text, { kind: 'update', from: 'opener' }), ...more] })
    const of = (opener: Row) => VIEWS[view]!(thread({ opener, messages: [his(123, 300, { replies: [reply('A1', at(200), TRAYS)] })] })).pieces.map((p) => [p.req.join(), p.text, p.acks.some((a) => a.id === '#123 A1'), p.open]).sort()
    for (const s of [0, 2]) expect(of(post(TRAYS, at(200, s)))).toEqual([['123', TRAYS, true, true]])
    expect(of(post(`The shelves are up.\n\n${TRAYS}`, at(200)))).toEqual([['', `The shelves are up.\n\n${TRAYS}`, false, true], ['123', TRAYS, true, true]])
  })

  // 2026-12-26: the words stood in the first post alone, with the key of #123, whose Request showed only its next answer.
  it('one write filed under what he asked and under the first post stands once, under what he asked, whatever else is stored under either; one press reads both', () => {
    const NEXT = 'The hose is coiled and the tap is shut.', LAST = 'The gate is oiled and it closes by itself.', FIRST = 'I am measuring the shelves.'
    const read = { acted: { how: 'ack', at: at(90) } }, W = { write: 'row-1', sid: 's1' }
    const beside: Record<string, Row[]> = {
      nothing: [], 'one he read': [reply('Z3', at(120), NEXT, { from: 'summary', kind: 'update', ...read })], 'one to read': [reply('Z3', at(120), NEXT, { from: 'summary', kind: 'update' })],
      'one that answers none of his': [reply('Z3', at(120), NEXT, { from: 'summary', kind: 'update', noAnswer: true })], 'the same words once more': [reply('Z3', at(200), TRAYS, { from: 'summary', ...W })],
      'a question he decided': [reply('Z3', at(120), NEXT, { kind: 'ask', from: 'ask', ask: ASK.ask, askId: 'ask-000000000009', options: ['South', 'North'], acted: { how: 'choice', at: at(90) } })],
    }
    for (const [name, more] of Object.entries(beside)) for (const post of [read, {}]) for (const own of ['a later answer', 'its old place too', 'told before', 'nothing']) for (const reply_ of [undefined, TRAYS]) {
      const its = reply(own === 'told before' ? 'B2' : 'B1', at(200, 1), TRAYS, W)
      const replies = own === 'told before' ? [told('B1', at(290), FIRST), its] : own === 'nothing' ? [its] : [its, reply('B2', at(150), LAST, read)]
      const raw = thread({ ...(reply_ ? { reply: reply_, replyAt: at(200) } : {}), opener: { id: id('rp'), text: TRAYS, at: at(200), from: 'node', by: 'agent', req: 9, round: 'A', replies: [reply('Z1', at(200), TRAYS, { from: 'opener', ...W, ...post }), ...more] },
        messages: [his(123, 300, { ...(own === 'its old place too' ? { answer: old(LAST, at(150)) } : {}), replies })] })
      const what = `${name}, ${own}`, { pieces } = VIEWS[view]!(raw), of = (text: string) => pieces.filter((p) => p.text.includes(text)).map((p) => [p.req.join(), p.status, p.open])
      expect(of(TRAYS), what).toEqual([['123', 'read', true]])
      expect(pieces.filter((p) => p.text === NEXT).map((p) => p.req.join()), what).toEqual(['nothing', 'the same words once more'].includes(name) ? [] : [''])
      expect(of(LAST).length, what).toBe(own === 'a later answer' || own === 'its old place too' ? 1 : 0)
      // The press names both, so nothing of these words is his to read after it.
      const pressed = pressedReplies(raw as never, pieces.find((p) => p.text === TRAYS)!.acks).replies.map((r) => r.name).sort()
      expect(pressed, what).toEqual([its.name, ...(post === read ? [] : ['Z1']), ...(name === 'the same words once more' ? ['Z3'] : [])].sort())
    }
  })

  it('the same words under the first post from another turn are another message', () => {
    const raw = thread({ opener: { id: id('rp'), text: 'The shelves are up.', at: at(400), from: 'node', by: 'agent', req: 9, round: 'A', replies: [reply('Z1', at(400), 'The shelves are up.', { from: 'opener' }), reply('Z2', at(200), 'Done.', { write: 'row-1' })] }, messages: [his(123, 300, { replies: [reply('B1', at(200, 1), 'Done.', { write: 'row-2' })] })] })
    expect(VIEWS[view]!(raw).pieces.filter((p) => p.text === 'Done.').map((p) => p.req.join()).sort()).toEqual(['', '123'])
  })

  it('an unread reply is drawn though what he was told on the way to it says its words with more', () => {
    const TOLD = 'The path is dug.\n\nDone.'
    const raw = thread({ reply: TOLD, replyAt: at(90), messages: [his(1, 500, { replies: [told('A1', at(480), TOLD), reply('A2', at(400), 'Done.')] })] })
    expect(VIEWS[view]!(raw).pieces.filter((p) => p.acks.some((a) => a.id === '#1 A2')).map((p) => [p.req, p.text.endsWith('Done.'), p.open])).toEqual([[[1], true, true]])
  })

  it('an answer he read stays under its own message, whatever the next one was told later in the same words', () => {
    const raw = thread({ messages: [his(1, 500, { replies: [reply('A1', at(480), TRAYS, { acted: { how: 'ack', at: at(400) } })] }), his(2, 350, { replies: [told('B1', at(300), TRAYS)] })] })
    expect(says(raw, view).map(([req, text]) => [req, text]).sort()).toEqual([['1', TRAYS], ['2', TRAYS]])
  })

  it('an update is left to the reply that holds it whole only when the two came together', () => {
    const whole = `Measured this morning.\n\n${TRAYS}\n\nI start on Saturday.`
    const made = (summary: string, answer: string, more: Row = {}) => says(thread({ reply: TRAYS, replyAt: summary, messages: [his(10, 300, { answer: old(whole, answer), replies: [reply('A1', answer, whole, more)] })] }), view)
    // One write, or the reply its turn ended with.
    for (const [summary, answer] of [[at(200), at(200)], [at(200, 20), at(200)], [at(210), at(200)]] as const) expect(made(summary, answer)).toEqual([['10', whole, 'read']])
    // A reply he read before the update came holds nothing back.
    expect(made(at(100), at(200), { acted: { how: 'ack', at: at(150) } }).map(([, text]) => text)).toEqual([whole, TRAYS])
  })

  it('a message with no reply at all, from before replies, says what the old place has', () => {
    const raw = thread({ messages: [his(10, 300, { answer: old(TRAYS, at(200)) }), his(11, 100, { answer: old('The hose is mended.', at(90)) })] })
    expect(VIEWS[view]!(raw).pieces.map((p) => [p.req, p.text]).sort()).toEqual([[[10], TRAYS], [[11], 'The hose is mended.']])
  })

  it('a first post and the question of the same write are one box; a question asked later leaves the post its own', () => {
    const POST = 'The shelves are up, and the first trays can go in this week.'
    const opened = (when: string, text: string) => thread({ ...ASK, needsAt: when, reply: text, replyAt: when, opener: { id: id('rp'), text: POST, at: at(100), from: 'node', by: 'agent', req: 3, round: 'A', replies: [reply('A1', at(100), POST, { kind: 'update', from: 'opener' }), asks('A2', when, text)] } })
    expect(VIEWS[view]!(opened(at(100), WHY)).pieces.map((p) => [p.kind, p.text])).toEqual([['decision', `${POST}\n\n${WHY}`]])
    // The question itself is drawn over the box: its words are the post's alone.
    expect(VIEWS[view]!(opened(at(100), ASK.ask)).pieces.map((p) => [p.kind, p.text])).toEqual([['decision', POST]])
    expect(VIEWS[view]!(opened(at(60), WHY)).pieces.map((p) => [p.kind, p.text])).toContainEqual(['opener', POST])
  })
})

/** One made-up thread of `n` questions; `shapes`: which of the forms seen on stored threads each question got. */
function made(rnd: () => number): { raw: OrgThread; shapes: string[] } {
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!
  const n = 1 + Math.floor(rnd() * 4), fresh = rnd() < 0.8, shapes: string[] = [], messages: Row[] = []
  const words = (k: string) => `Bed ${k} was dug and planted, then watered for an hour, note ${++ids}.`
  const act = (): Row => (rnd() < 0.5 ? { acted: { how: 'ack', at: at(1) } } : {})
  for (let i = 0; i < n; i++) {
    const min = 800 - i * 100, L = String.fromCharCode(65 + i), m = his(i + 1, min), before = messages[i - 1], last = before?.replies?.at(-1) as Row | undefined
    const own = reply(`${L}2`, at(min - 20), words(`${i}`), { ...act(), ...(rnd() < 0.3 ? { kind: 'update', from: 'summary' } : {}) })
    // One write a moment after the last question's answer, with no message of his between them.
    const near = last && !last.told ? new Date(Date.parse(last.at) + (rnd() < 0.3 ? 0 : 1000)).toISOString() : ''
    const shape = !fresh ? pick(['old only', 'nothing'] as const)
      : pick(['own, old place the same', 'own, no old place', 'own, old place "on it"', 'own, old place says more', 'own, old place newer', 'on it, old place an answer', 'nothing', 'on it alone', ...(near ? ['old place of the one before', 'old place of the one before, beside an "on it"', 'reply of both', 'reply of both, and its own', 'one reply for both'] as const : [])] as const)
    if (near && /the one before|both/.test(shape)) m.at = new Date(Date.parse(last!.at) - 5000).toISOString()
    shapes.push(shape)
    if (shape === 'old only') m.answer = old(own.text, own.at)
    if (shape.startsWith('own,')) { m.replies = [told(`${L}1`, at(min - 5), `On it, ${ids}.`), own]; if (!shape.endsWith('no old place')) m.answer = shape.endsWith('the same') ? old(own.text, own.at) : shape.endsWith('newer') ? old(words(`${i} again`), at(min - 30)) : shape.endsWith('more') ? old(`${own.text}\n\nAnd more, ${ids}, which no reply says.`, own.at) : old(m.replies[0].text, m.replies[0].at, { interim: true }) }
    if (shape === 'on it, old place an answer') { m.replies = [told(`${L}1`, at(min - 5), `On it, ${ids}.`)]; m.answer = old(own.text, own.at) }
    if (shape === 'on it alone') { m.replies = [told(`${L}1`, at(min - 5), `On it, ${ids}.`)]; m.answer = old(m.replies[0].text, m.replies[0].at, { interim: true }) }
    if (shape.startsWith('old place')) { m.answer = old(last!.text, near); if (shape.endsWith('"')) m.replies = [told(`${L}1`, m.at, `Looking, ${++ids}.`)] }
    if (shape.startsWith('reply of both')) { m.answer = old(last!.text, near); m.replies = [reply(`${L}1`, near, last!.text, act()), ...(shape.endsWith('own') ? [own] : [])] }
    if (shape === 'one reply for both') { m.answer = old(last!.text, last!.at); m.replies = [{ ...last!, id: id('rp'), name: `${L}1`, for: [i] }]; before!.replies = before!.replies.filter((r: Row) => r !== last); if (!before!.replies.length) delete before!.replies; before!.answer = old(last!.text, last!.at) }
    messages.push(m)
  }
  // The card's summary is its newest result.
  const newest = messages.flatMap((m) => (m.replies ?? []) as Row[]).filter((r) => !r.told).sort((a, b) => a.at.localeCompare(b.at)).pop()
  return { raw: thread({ messages, ...(newest && rnd() < 0.6 ? { reply: newest.text, replyAt: newest.at } : {}) }), shapes }
}

describe.each(Object.keys(VIEWS))('made-up threads of every form, in %s', (view) => {
  it('no reply he has not read loses its place or its key, no words written to him are missing or drawn twice, and none stands under a question that does not have it', () => {
    const wrong = new Map<string, number>()
    const count = (what: string, shapes: string[]) => { for (const s of new Set(shapes)) wrong.set(`${what}: ${s}`, (wrong.get(`${what}: ${s}`) ?? 0) + 1) }
    for (let seed = 1; seed <= 1500; seed++) {
      const { raw, shapes } = made(seeded(seed))
      const replies = raw.messages.flatMap((m) => ((m as Row).replies ?? []).map((r: Row) => ({ r, req: (m as Row).req as number }))) as Array<{ r: Row; req: number }>
      const { pieces } = VIEWS[view]!(raw), more = new Set(raw.messages.flatMap((m) => ((m as Row).answer?.text.includes('which no reply says') ? [(m as Row).answer.text as string] : [])))
      for (const text of new Set(replies.map(({ r }) => r.text as string))) {
        const its = replies.filter((x) => x.r.text === text), on = pieces.filter((p) => p.text.includes(text))
        const at = its.map((x) => shapes[x.req - 1]!)
        // An old place that says a reply and more is drawn as it is, for no reply holds all of it: beside that reply, where another question has it.
        if (on.filter((p) => !more.has(p.text)).length > 1) count('drawn twice', [[...new Set([...its.map((x) => x.req), ...on.flatMap((p) => p.req)])].sort().map((q) => shapes[q - 1]).join(' + ')])
        if (!its.some((x) => !x.r.acted)) continue
        if (!on.some((p) => p.open)) count('unread and not in view', at)
        else if (!on.some((p) => p.status === 'read' && p.acks.length)) count('unread with no key', at)
        if (its.length > 1 && on.length && !on.some((p) => p.req.includes(its.at(-1)!.req))) count('not under the newest of two', shapes)
        if (on.length && !on.some((p) => p.req.some((q) => its.some((x) => x.req === q)))) count('under another question', shapes)
      }
      // The words of every old place, and of every reply, stand on the page.
      for (const m of raw.messages as Row[]) for (const text of [m.answer?.text, ...(m.replies ?? []).map((r: Row) => r.text)] as string[]) if (text && !pieces.some((p) => p.text.includes(text))) count('not on the page', [shapes[m.req - 1]!])
      // One with no status is an answer no reply holds yet.
      for (const p of pieces) if (!p.status && replies.some((x) => x.r.text === p.text)) count('a reply with no status', p.req.map((q) => shapes[q - 1]!))
    }
    expect(Object.fromEntries(wrong)).toEqual({})
  }, 60_000)

  it('with the same short words said again and again, each reply he has not read stands once under its own question, and its key is there alone', () => {
    const wrong: string[] = []
    for (let seed = 1; seed <= 1500; seed++) {
      const rnd = seeded(seed), pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!, say = () => pick(['Done.', 'Yes.', TRAYS, `Measured.\n\n${TRAYS}`])
      const messages = Array.from({ length: 2 + Math.floor(rnd() * 3) }, (_, i): Row => {
        const min = 900 - i * 100, replies = Array.from({ length: 1 + Math.floor(rnd() * 2) }, (_, k) => reply(`${String.fromCharCode(65 + i)}${k + 1}`, at(min - 20 - k * 20), k ? `${say()} And once more, ${++ids}.` : say(), rnd() < 0.5 ? { acted: { how: 'ack', at: at(1) } } : {})), slot = pick([...replies, undefined])
        return his(i + 1, min, { replies, ...(slot ? { answer: old(slot.text, slot.at) } : {}) })
      })
      const raw = thread({ messages }), { boxes, pieces } = VIEWS[view]!(raw)
      for (const m of messages) for (const r of m.replies as Row[]) {
        const key = `#${m.req} ${r.name}`, has = pieces.filter((p) => p.acks.some((a) => a.id === key))
        const where = [...has.map((p) => p.req.join('+')), ...boxes.filter((b) => [b.ack, ...(b.also ?? [])].some((a) => a?.id === key)).map((b) => (b.messages as Row[]).map((x) => x.req).join('+'))]
        if (r.acted ? has.length : has.length !== 1 || !has[0]!.open || !has[0]!.text.includes(r.text) || where.some((q) => q !== `${m.req}`)) wrong.push(`${seed}: ${key} in ${where.join()}`)
      }
    }
    expect(wrong.slice(0, 10)).toEqual([])
  }, 60_000)
})
