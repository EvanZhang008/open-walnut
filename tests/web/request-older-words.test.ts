/**
 * The older words at the end of a reply ("Earlier on this card: ...") are drawn in it, unless the very same words stand
 * elsewhere on the card (web/src/components/org/request-older-words.ts; 2026-12-26: 13 replies on his cards, 5 of them not
 * read, had such an end that stood nowhere). Counted over made-up threads, on the card and in Time, and with it no key,
 * status or place of any box changes. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EARLIER_LABEL, notesIn, splitEarlier } from '../../src/core/org/thread-reply-view'
import { cardBoxStatus, conversationsOf } from '../../web/src/components/org/conversation-status'
import { eachOf } from '../../web/src/components/org/request-each'
import { withOlderOf } from '../../web/src/components/org/request-older-words'
import { flat } from '../../web/src/components/org/thread-card-boxes-model'
import { boxesIn, itemsOfThread } from '../../web/src/components/org/thread-time-model'
import type { OrgThread } from '../../src/core/org/threads-model'
import { madeUpThread, seeded } from '../helpers/made-up-threads'
import { requestPageBoxes, requestSwitches } from '../helpers/request-page'

/** The step under test, left out while `off`: what it changes is then its own doing. */
const step = vi.hoisted(() => ({ off: false }))
vi.mock('../../web/src/components/org/request-older-words', async (orig) => {
  const real = await orig<typeof import('../../web/src/components/org/request-older-words')>()
  return { ...real, withOlderWords: ((b, t) => (step.off ? b : real.withOlderWords(b, t))) as typeof real.withOlderWords }
})

beforeEach(() => requestSwitches(true))
afterEach(() => { step.off = false; requestSwitches(false) })

type Row = Record<string, any>
const NOW = Date.now()
const at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const VIEWS: Record<string, (raw: Row) => { t: Row; boxes: Row[] }> = {
  'the card': (raw) => { const { t, boxes: b } = requestPageBoxes(raw as OrgThread); return { t, boxes: [b.decision, ...b.open, ...b.earlier].filter(Boolean) as Row[] } },
  'By conversation': (raw) => {
    const { t } = requestPageBoxes(raw as OrgThread)
    const items = itemsOfThread(t as never, new Set(), NOW, { decision: (x) => ({ stored: x, decides: raw.state === 'needs' }), everyAck: true, once: true, status: true })
    return { t, boxes: items.flatMap((c) => boxesIn(c)) as Row[] }
  },
}
/** What a box draws: a copy that holds its own words stands in their place. */
const drawnIn = (b: Row): Row[] => [...(b.text?.trim() && !b.more?.some((r: Row) => r.whole) ? [b] : []), ...(b.more ?? [])]
const textsOf = (boxes: Row[]): string[] => boxes.flatMap(drawnIn).map((x) => x.text as string)
const times = (texts: string[], words: string): number => flat(texts.join('\n')).split(flat(words)).length - 1

const heads = (raw: Row): Row[] => [raw.opener, ...raw.messages].filter(Boolean)
/** Older words at the end of about half of the stored replies, as an older write left them; the first post and its stored copy hold the same. */
function planted(raw: Row, r: () => number, i: number): Row {
  const all = heads(raw).flatMap((m) => m.replies ?? []) as Row[]
  let k = 0
  for (const x of all) {
    if (!x.text || notesIn(x.text).length || r() < 0.5) continue
    for (let n = r() < 0.3 ? 2 : 1; n > 0; n--) {
      const other = all[Math.floor(r() * all.length)]!
      const words = r() < 0.2 && other !== x ? splitEarlier(other.text).head : r() < 0.2 ? `Short ${i} ${++k}.` : `Bed ${i} row ${++k} was dug on Monday.\n\nIt was watered twice, as note ${k} said.`
      x.text += `\n\n${r() < 0.8 ? EARLIER_LABEL.en : EARLIER_LABEL.zh}${r() < 0.8 ? ' ' : '\n'}${words}`
    }
    if (x.from === 'opener') raw.opener.text = x.text
  }
  return raw
}

const reply = (name: string, min: number, text: string, more: Row = {}): Row => ({ name, id: `rp-${name}-${min}`, at: at(min), filedAt: at(min), kind: 'answer', text, from: 'answer', placed: true, ...more })
const his = (id: string, req: number, min: number, replies: Row[], more: Row = {}): Row => ({ id, at: at(min), text: `Question ${req}?`, via: 'chat', readsNothing: true, req, round: 'A', asks: `Question ${req}?`, replies, ...more })
const thread = (messages: Row[], more: Row = {}): Row => ({ id: 'th-000000000001', title: 'Spring beds', titled: true, state: 'answered', createdAt: at(900), updatedAt: at(1), messages, ...more })
const OLD = 'The trench on the north side is forty centimetres deep, and the straw goes on tomorrow.'
const over = (own: string, ...notes: string[]) => [own, ...notes.map((n) => `${EARLIER_LABEL.en} ${n}`)].join('\n\n')

describe.each(Object.keys(VIEWS))('older words at the end of a reply, on %s', (view) => {
  const draw = VIEWS[view]!

  it('stand in the reply, read or not, its key and status as before', () => {
    for (const acted of [undefined, { how: 'ack', at: at(5) }]) for (const kind of ['answer', 'update', 'working']) {
      const raw = thread([his('m1', 1, 60, [reply('A1', 30, over('Both beds are dug.', OLD), { kind, ...(acted ? { acted } : {}) })])])
      const { t, boxes } = draw(raw), box = boxes.find((b) => drawnIn(b).some((x) => x.text.includes(OLD)))!
      expect(times(textsOf(boxes), OLD), `${kind} ${acted?.how}`).toBe(1)
      const piece = drawnIn(box).find((x) => x.text.includes(OLD))!
      expect(piece.text).toContain('Both beds are dug.')
      if (acted) expect(eachOf(t as never, box as never, piece as never)).toMatchObject({ status: 'acknowledged', acks: [] })
    }
  })

  it('stand in a question he is asked, as its decision or back in its Request', () => {
    const ask = (more: Row) => reply('A1', 30, over('The south bed warms first.', OLD), { kind: 'ask', from: 'ask', ask: 'Which bed first?', askId: 'ask-1', options: ['South', 'North'], ...more })
    const needs = { state: 'needs', ask: 'Which bed first?', askId: 'ask-1', needsAt: at(30), options: [{ id: 'o1', label: 'South' }, { id: 'o2', label: 'North' }], reply: 'The south bed warms first.', replyAt: at(30) }
    for (const raw of [thread([his('m1', 1, 60, [ask({})])], needs), thread([his('m1', 1, 60, [ask({})])], { ...needs, state: 'working' })]) {
      const texts = textsOf(draw(raw).boxes)
      expect(times(texts, OLD), raw.state).toBe(1)
      expect(times(texts, 'The south bed warms first.'), raw.state).toBe(1)
    }
  })

  it('are not said again where the very same words stand on the card', () => {
    const texts = textsOf(draw(thread([his('m1', 1, 60, [reply('A1', 50, OLD)]), his('m2', 2, 40, [reply('A1', 30, over('Both beds are dug.', OLD))])])).boxes)
    expect(times(texts, OLD)).toBe(1)
  })

  it('are not said again where they are several replies that stand on the card, and a press names only its own', () => {
    const straw = 'The straw lies in the shed, dry and in two bales, enough for both beds.', fresh = 'The rake was lent to the corner house and comes back on Friday.'
    const make = (...notes: string[]) => thread([his('m1', 1, 90, [reply('A1', 80, OLD), reply('A2', 70, straw), reply('A3', 60, over('Both beds are dug.', notes.join('\n\n')), { kind: 'update', from: 'summary' }), reply('A4', 20, 'The gate is painted.')])])
    const { t, boxes } = draw(make(OLD, straw))
    expect([OLD, straw].map((w) => times(textsOf(boxes), w))).toEqual([1, 1])
    const keys = boxes.flatMap((b) => drawnIn(b).filter((x) => x.text.includes('Both beds are dug.')).map((x) => eachOf(t as never, b as never, x as never).acks.length))
    expect(keys).toEqual([1])
    // One paragraph that stands nowhere else is kept, alone.
    const some = textsOf(draw(make(OLD, fresh)).boxes)
    expect([OLD, fresh].map((w) => times(some, w))).toEqual([1, 1])
  })

  it('short ones inside other words are not said by them', () => {
    const texts = textsOf(draw(thread([his('m1', 1, 60, [reply('A1', 50, 'The hose is mended. All dry.')]), his('m2', 2, 40, [reply('A1', 30, over('Both beds are dug.', 'All dry.'))])])).boxes)
    expect(texts).toContain(over('Both beds are dug.', 'All dry.'))
  })

  it('none is lost on made-up threads, and no key, status or place changes for them', () => {
    const random = seeded(7), lost: string[] = [], moved: string[] = []
    let notes = 0, added = 0
    for (let i = 0; i < 3000; i++) {
      const raw = planted(madeUpThread(random, i) as unknown as Row, random, i)
      const { t, boxes } = draw(raw), texts = textsOf(boxes)
      const says = texts.flatMap((x) => [x, splitEarlier(x).head, ...notesIn(x)]).map(flat)
      for (const r of heads(raw).flatMap((m) => m.replies ?? []) as Row[]) for (const n of notesIn(r.text ?? '')) {
        notes++
        const w = flat(n)
        if (!says.some((s) => s === w || (w.length >= 40 && s.includes(w)))) lost.push(`${i}: ${r.kind} ${r.from} "${w}" is not in ${JSON.stringify(texts)}`)
      }
      const look = (v: { t: Row; boxes: Row[] }) => v.boxes.map((b) => [b.key, b.kind, b.ack?.id ?? null, cardBoxStatus(conversationsOf(v.t as never)!, { decision: (v.boxes.find((x) => x.kind === 'decision') ?? null) as never, open: v.boxes as never }, b as never, { earlier: false, below: true })?.status ?? null, drawnIn(b).map((p) => { const e = eachOf(v.t as never, b as never, p as never); return [flat(splitEarlier(p.text).head || p.text), p.at, e.status ?? null, e.acks] })])
      step.off = true
      const before = draw(raw)
      step.off = false
      if (JSON.stringify(look({ t, boxes })) !== JSON.stringify(look(before))) moved.push(`${i}: ${JSON.stringify(look({ t, boxes }))}\n   ${JSON.stringify(look(before))}`)
      if (JSON.stringify(boxes) !== JSON.stringify(before.boxes)) added++
    }
    expect(notes).toBeGreaterThan(1000)
    expect(added, 'threads where another step had left older words out').toBeGreaterThan(100)
    expect(lost.slice(0, 3), `${lost.length} of ${notes}`).toEqual([])
    expect(moved.slice(0, 2), `${moved.length} moved`).toEqual([])
  })
})

it('a decision drawn with the words of its task keeps the older ones its box has', () => {
  expect(withOlderOf('Which bed first?', over('Another wording.', OLD))).toBe(over('Which bed first?', OLD))
  expect(withOlderOf(over('Which bed first?', OLD), over('Another wording.', OLD))).toBe(over('Which bed first?', OLD))
})
