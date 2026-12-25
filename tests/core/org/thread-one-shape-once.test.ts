/**
 * Older words one write stored twice become one message (src/core/org/thread-one-shape-once.ts): the fuller one stays to
 * the letter, the copy goes only when nothing of it and nothing of his goes with it, one that he has to read stays to
 * read, every two that stay are named, and the way back gives both again. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { countThread, takenBack } from '../../../src/core/org/thread-one-shape.js'
import { inShape, namedOn, SHAPE_STEPS } from '../../../src/core/org/thread-one-shape-steps.js'
import { copiesStand } from '../../../src/core/org/thread-one-shape-once.js'
import { normalizeThreads, type OrgThread } from '../../../src/core/org/threads-model.js'
import { MADE_UP_NOW, madeUpThread, seeded } from '../../helpers/made-up-threads.js'

type Raw = Record<string, any>
const T0 = Date.parse('2026-11-10T09:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const PART = 'The pear trees along the wall are pruned and tied.', FULL = `${PART} The plums wait for a dry day.\n\nTwine is on order.`
const read = (raw: unknown): OrgThread | undefined => normalizeThreads({ version: 1, taskId: 'garden', threads: [structuredClone(raw)] }, 'garden').threads[0]

const full = (over: Raw = {}): Raw => ({ name: 'A1', id: 'rp-0000000000a1', n: 2, at: at(5), filedAt: at(5), kind: 'answer', text: FULL, from: 'answer', write: 'row-1', msgId: 'row-1', ...over })
const copy = (over: Raw = {}): Raw => ({ name: 'A2', id: 'rp-0000000000a2', n: 3, at: at(6), filedAt: at(6), kind: 'answer', text: PART, from: 'summary', write: 'row-1', ...over })
const his = (n: number, replies: Raw[], over: Raw = {}): Raw => ({ id: `tm-0000000000a${n}`, at: at(1 + n), text: `How are the pears (${n})?`, via: 'chat', n: n * 10 + 1, req: 1, round: 'A', replies, ...over })
const thread = (messages: Raw[], over: Raw = {}): Raw => ({ id: 'th-0000000000a0', title: 'Pears', state: 'answered', by: 'agent', createdAt: at(0), updatedAt: at(6), tno: 1, messages, ...over })
const repliesOf = (t: Raw): Raw[] => [t.opener, ...t.messages].flatMap((h: Raw | undefined) => h?.replies ?? [])
const make = (raw: Raw) => {
  const x = inShape(raw, read, T0 + 60 * 60_000, SHAPE_STEPS, namedOn([raw]))
  expect(x.faults).toEqual([])
  expect(takenBack(x.made, raw, x.made, x.joined).thread).toEqual(raw)
  return { ...x, replies: repliesOf(x.made as Raw), why: x.two.map((t) => t.why) }
}
const ack = { acted: { at: at(9), how: 'ack' } }, legacy = { acted: { at: at(5), how: 'legacy' } }

describe('words one write stored twice', () => {
  it('two he has both to read leave the fuller one to read, as it was stored', () => {
    const { replies, joined, before, after } = make(thread([his(0, [full(), copy()])]))
    expect(replies).toEqual([full()])
    expect(joined).toEqual([{ head: 'tm-0000000000a0', into: full().id, from: 'tm-0000000000a0', gone: copy().id, unread: true }])
    expect([before.unread, after.unread, before.characters - after.characters]).toEqual([2, 1, PART.length])
  })
  it.each<[string, Raw, Raw, string]>([
    ['the copy he never had to press on goes', full(), copy(legacy), 'rp-0000000000a1'],
    ['both pressed: the fuller one stays pressed', full(ack), copy(ack), 'rp-0000000000a1'],
    ['the very same words: the one he has to read stays', full({ text: PART, ...legacy }), copy(), 'rp-0000000000a2'],
    ['the very same words: the one he pressed on stays', full({ text: PART, ...legacy }), copy(ack), 'rp-0000000000a2'],
    ['the same time, before a write had a name', full({ write: undefined, msgId: undefined, at: at(6) }), copy({ write: undefined, ...legacy }), 'rp-0000000000a1'],
  ])('%s, and what he has to do is the same', (_name, a, b, stays) => {
    const { replies, joined, before, after } = make(thread([his(0, [a, b])]))
    expect([replies.map((r) => r.id), joined.map((j) => j.unread)]).toEqual([[stays], [false]])
    expect({ ...after, messages: 0, characters: 0 }).toEqual({ ...before, messages: 0, characters: 0 })
  })
  it('three of one write leave one, and each comes back where it stood', () => {
    const { replies, joined } = make(thread([his(0, [copy({ name: 'A0', id: 'rp-0000000000a0', text: 'Twine is on order.' }), full(), copy()])]))
    expect([replies.map((r) => r.id), joined.map((j) => j.into)]).toEqual([[full().id], [full().id, full().id]])
  })
  it('one decision stored twice by its write is one, with its choices', () => {
    const asked = { kind: 'ask', from: 'ask', text: 'Bark or straw for the pears this winter, both are here?', ask: 'Bark or straw?', options: ['Bark', 'Straw'], askId: 'ask-000000000001' }
    const waits = (over: Raw = {}) => make(thread([his(0, [full(asked), copy({ ...asked, ...over })])], { state: 'needs', needsAt: at(5), ask: asked.ask, askId: asked.askId, options: [{ label: 'Bark' }, { label: 'Straw' }] }))
    const { replies, before, after } = waits()
    expect([replies.map((r) => [r.kind, r.options]), before.decisions, after.decisions]).toEqual([[['ask', ['Bark', 'Straw']]], 1, 1])
    // The newest copy is over: without it the older one would ask him again.
    expect(waits(legacy).why).toEqual(['it would change what he has to do'])
    expect(waits({ options: ['Bark', 'Straw', 'Leaves'] }).why).toEqual(['the copy holds more than its words'])
  })
})

describe('two that stay two, each with why', () => {
  const row0 = { write: 'row-0', msgId: 'row-0', at: at(4), filedAt: at(4) }
  it.each<[string, Raw]>([
    ['written apart', thread([his(0, [full(), copy({ write: 'row-2' })])])],
    ['one is the first post', thread([his(0, [copy()])], { opener: { by: 'agent', text: FULL, at: at(0), replies: [full({ from: 'opener' })] } })],
    ['they stand in different Requests', thread([his(0, [full()]), his(1, [copy({ name: 'A1' })], { req: 2 })])],
    ['they came by different merges', thread([his(0, [full()]), his(1, [copy()], { mergedFrom: 'th-0000000000b0', mergedAt: at(8) })])],
    ['another message names the copy', thread([his(0, [full(), copy(), copy({ name: 'A3', id: 'rp-0000000000a3', text: 'No frost yet.', ...row0, replaces: 'A2' })])])],
    ['another message names the copy', thread([his(0, [full(), copy(), copy({ name: 'A3', id: 'rp-0000000000a3', text: 'No frost yet.', ...row0, acted: { at: at(7), how: 'done', in: at(6) } })])])],
    ['another message names the copy', thread([his(0, [full(), copy()]), his(1, [], { req: 2, replyTo: { thread: 'th-0000000000a0', id: copy().id } })])],
    ['he acted on the copy alone', thread([his(0, [full(), copy(ack)])])],
    ['he acted on the copy alone', thread([his(0, [full(ack), copy({ acted: { at: at(9), how: 'reply' } })])])],
    ['the copy holds more than its words', thread([his(0, [full(), copy({ snoozed: { until: at(900), at: at(7), by: 'human' } })])])],
    ['it would change what he has to do', thread([his(0, [full(ack), copy()])])],
    // Without the one he has to read now, he would have none to read until his snooze ends.
    ['it would change what he has to do', thread([his(0, [full({ text: PART }), copy({ snoozed: { until: at(900), at: at(7), by: 'human' } })])])],
    ['he acted on the copy alone', thread([his(0, [full(ack), copy({ acted: { ...ack.acted, by: 'human' } })])])],
    ['he acted on the copy alone', thread([his(0, [full(ack), copy({ acted: { ...ack.acted, word: { at: at(8), text: 'Read the pears one for me' } } })])])],
  ])('%s', (why, raw) => {
    const x = make(raw)
    expect([x.joined, x.why, x.changes, x.made]).toEqual([[], [why], false, raw])
  })
  it('a few words said again, or a part of a sentence, are no two of one thing', () => {
    expect(make(thread([his(0, [full({ text: 'No frost yet.' }), copy({ text: 'No frost yet.', write: 'row-2' })])])).why).toEqual([])
    expect(make(thread([his(0, [full(), copy({ text: 'trees along the wall are' })])])).changes).toBe(false)
  })
})

it('a text that is not in the message that stays is told', () => {
  const kept = thread([his(0, [full(), copy()])]), { made, joined } = make(kept)
  expect(copiesStand(kept, made, joined)).toBe(true)
  const lost = structuredClone(kept)
  lost.messages[0].replies[1].text = 'The gate still hangs.'
  expect(copiesStand(lost, made, joined)).toBe(false)
  const cut = structuredClone(made) as Raw
  cut.messages[0].replies[0].text = PART
  expect(copiesStand(kept, cut, joined)).toBe(false)
})

it('made-up threads of every shape, some of their words stored twice: every number adds up, each comes back, a second run finds nothing', () => {
  const rnd = seeded(41), pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!
  let joined = 0, unread = 0, n = 0
  const why = new Set<string>()
  for (let i = 0; i < 400; i++) {
    const raw = JSON.parse(JSON.stringify(madeUpThread(rnd, i, i % 4 === 0))) as Raw
    for (const h of [raw.opener, ...raw.messages].filter((x: Raw | undefined) => x?.replies?.length) as Raw[]) {
      const r = pick(h.replies as Raw[]), under = rnd() < 0.7 ? h : pick(raw.messages as Raw[]) ?? h
      if (r.from === 'opener' || rnd() < 0.3) continue
      const { acted: _acted, told: _told, ...said } = r, half = String(r.text).split(/(?<=\.)\s/)[0]!
      ;(under.replies ??= []).push({ ...said, ...(rnd() < 0.5 ? { acted: r.acted } : rnd() < 0.4 ? { acted: { at: r.at, how: pick(['ack', 'legacy']) } } : {}), name: `Z${++n}`, id: `rp-${String(n).padStart(12, '0')}`, text: rnd() < 0.5 ? r.text : half })
    }
    for (const h of [raw.opener, ...raw.messages]) for (const r of h?.replies ?? []) if (r.acted === undefined) delete r.acted
    const x = inShape(raw, read, MADE_UP_NOW, SHAPE_STEPS, namedOn([raw]))
    expect(x.faults, `thread ${i}`).toEqual([])
    // Undone step by step, the last first, as the run does.
    const early = inShape(raw, read, MADE_UP_NOW, SHAPE_STEPS.slice(0, 2), namedOn([raw])), last = inShape(early.made, read, MADE_UP_NOW, ['said_once'], namedOn([raw]))
    expect(last.made).toEqual(x.made)
    expect(takenBack(last.made, early.made, last.made, last.joined).thread, `thread ${i} back`).toEqual(early.made)
    expect(countThread(x.made, read(x.made), MADE_UP_NOW).unread).toBe(early.after.unread - last.joined.filter((j) => j.unread).length)
    expect(inShape(x.made, read, MADE_UP_NOW, SHAPE_STEPS, namedOn([x.made])).changes, `thread ${i} a second time`).toBe(false)
    joined += last.joined.length; unread += last.joined.filter((j) => j.unread).length
    for (const t of last.two) why.add(t.why)
  }
  expect(joined).toBeGreaterThan(60)
  expect(unread).toBeGreaterThan(5)
  expect(why.size).toBeGreaterThan(3)
})
