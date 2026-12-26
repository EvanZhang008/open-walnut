/**
 * Words stored as a reply are drawn where that reply is stored, once, with their status and key
 * (web/src/components/org/request-stored-words.ts; 2026-12-26, his open cards: 55 answers stood under a later question, for the
 * one place an answer had before replies held them there too). Every count here runs on the card (List, Tree, chat card) and on
 * By conversation. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { pressedReplies } from '../../src/core/org/thread-press-replies'
import { eachOf } from '../../web/src/components/org/request-each'
import { besideOwn, ownWords } from '../../web/src/components/org/request-more-answers'
import { answeredWith } from '../../web/src/components/org/request-stored-words'
import { itemsOfThread } from '../../web/src/components/org/thread-time-model'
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
  'By conversation': (raw) => { const { t } = requestPageBoxes(raw); return drawn(t, itemsOfThread(t as never, new Set(), NOW, { decision: (x) => ({ stored: x, decides: raw.state === 'needs' }), everyAck: true, once: true, status: true }).map((c) => [c.b, !c.read]) as never) },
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
      // Nobody answered the later one: "No reply yet".
      expect(VIEWS[view]!(raw).boxes.filter((b) => b.kind === 'waiting').map((b) => [b.messages.map((m) => (m as Row).req), b.waits, answeredWith(raw as never, b)])).toEqual([[[11], undefined, undefined]])
    }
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

  it('beside its replies, the old place adds no paragraph with no status', () => {
    const news = 'I measured both shelves this morning. '.repeat(12).trim()
    const raw = thread({ ...ASK, reply: WHY, replyAt: at(100), messages: [his(10, 300, { answer: old(`${WHY}\n\nI would start with the south one, for it warms first.`, at(99)), replies: [told('A1', at(290), 'On it.'), reply('A2', at(200), news, { kind: 'update', from: 'summary' }), asks('A3', at(100), WHY)] })] })
    expect(VIEWS[view]!(raw).pieces.map((p) => [p.kind === 'decision', p.text, p.kind === 'decision' || p.status])).toEqual([[true, WHY, true], [false, 'On it.', 'acknowledged'], [false, news, 'read']])
  })

  it('an update that the reply of its turn says whole, with more, is stored as one and drawn as one', () => {
    const whole = `Measured this morning.\n\n${TRAYS}\n\nI start on Saturday.`
    for (const [summary, answer] of [[210, 200], [200, 210]] as const) {
      const raw = thread({ reply: TRAYS, replyAt: at(summary), messages: [his(10, 300, { answer: old(whole, at(answer)), replies: [reply('A1', at(answer), whole)] })] })
      expect(says(raw, view)).toEqual([['10', whole, 'read']])
    }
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
      : pick(['own, old place the same', 'own, no old place', 'own, old place "on it"', 'own, old place says more', 'nothing', 'on it alone', ...(near ? ['old place of the one before', 'old place of the one before, beside an "on it"', 'reply of both', 'reply of both, and its own', 'one reply for both'] as const : [])] as const)
    if (near && /the one before|both/.test(shape)) m.at = new Date(Date.parse(last!.at) - 5000).toISOString()
    shapes.push(shape)
    if (shape === 'old only') m.answer = old(own.text, own.at)
    if (shape.startsWith('own,')) { m.replies = [told(`${L}1`, at(min - 5), `On it, ${ids}.`), own]; if (!shape.endsWith('no old place')) m.answer = shape.endsWith('the same') ? old(own.text, own.at) : shape.endsWith('more') ? old(`${own.text}\n\nAnd more, ${ids}, which no reply says.`, own.at) : old(m.replies[0].text, m.replies[0].at, { interim: true }) }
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
  it('no reply he has not read loses its place or its key, none is drawn twice, and none stands under a question that does not have it', () => {
    const wrong = new Map<string, number>()
    const count = (what: string, shapes: string[]) => { for (const s of new Set(shapes)) wrong.set(`${what}: ${s}`, (wrong.get(`${what}: ${s}`) ?? 0) + 1) }
    for (let seed = 1; seed <= 1500; seed++) {
      const { raw, shapes } = made(seeded(seed))
      const replies = raw.messages.flatMap((m) => ((m as Row).replies ?? []).map((r: Row) => ({ r, req: (m as Row).req as number }))) as Array<{ r: Row; req: number }>
      const { pieces } = VIEWS[view]!(raw)
      for (const text of new Set(replies.map(({ r }) => r.text as string))) {
        const its = replies.filter((x) => x.r.text === text), on = pieces.filter((p) => p.text.includes(text))
        const at = its.map((x) => shapes[x.req - 1]!)
        if (on.length > 1) count('drawn twice', [[...new Set([...its.map((x) => x.req), ...on.flatMap((p) => p.req)])].sort().map((q) => shapes[q - 1]).join(' + ')])
        if (!its.some((x) => !x.r.acted)) continue
        if (!on.some((p) => p.open)) count('unread and not in view', at)
        else if (!on.some((p) => p.status === 'read' && p.acks.length)) count('unread with no key', at)
        if (its.length > 1 && on.length && !on.some((p) => p.req.includes(its.at(-1)!.req))) count('not under the newest of two', shapes)
        if (on.length && !on.some((p) => p.req.some((q) => its.some((x) => x.req === q)))) count('under another question', shapes)
      }
      for (const p of pieces) if (!p.status && replies.some((x) => p.req.includes(x.req))) count('beside replies, with no status', p.req.map((q) => shapes[q - 1]!))
    }
    expect(Object.fromEntries(wrong)).toEqual({})
  }, 60_000)
})
