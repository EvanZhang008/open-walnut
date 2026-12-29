/**
 * Older words said twice become one message (src/core/org/thread-one-shape-once.ts, by the one rule,
 * thread-said-twice.ts): same Request, the words whole in the same text or in a later one, nothing of his between. The
 * fuller one stays to the letter, unread if it was; every two that stay are named; his own words are never compared; the
 * way back gives both again. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { countThread, takenBack } from '../../../src/core/org/thread-one-shape.js'
import { inShape, namedOn, SHAPE_STEPS } from '../../../src/core/org/thread-one-shape-steps.js'
import { copiesStand } from '../../../src/core/org/thread-one-shape-once.js'
import { normalizeThreads, type OrgThread } from '../../../src/core/org/threads-model.js'
import { MADE_UP_NOW, madeUpThread, seeded } from '../../helpers/made-up-threads.js'

type Raw = Record<string, any>
/** Without `asked_time`, which gives a question put again its own time: of what joins, only the steps before it tell. */
const STEPS = SHAPE_STEPS.filter((s) => s !== 'asked_time' && s !== 'question_words' && s !== 'in_request')
const T0 = Date.parse('2026-11-10T09:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const PART = 'The pear trees along the wall are pruned and tied.', FULL = `${PART} The plums wait for a dry day.\n\nTwine is on order.`
const read = (raw: unknown): OrgThread | undefined => normalizeThreads({ version: 1, taskId: 'garden', threads: [structuredClone(raw)] }, 'garden').threads[0]

const full = (over: Raw = {}): Raw => ({ name: 'A1', id: 'rp-0000000000a1', n: 2, at: at(6), filedAt: at(6), kind: 'answer', text: FULL, from: 'answer', write: 'row-1', msgId: 'row-1', ...over })
const copy = (over: Raw = {}): Raw => ({ name: 'A2', id: 'rp-0000000000a2', n: 3, at: at(5), filedAt: at(5), kind: 'answer', text: PART, from: 'summary', write: 'call-1', ...over })
const his = (n: number, replies: Raw[], over: Raw = {}): Raw => ({ id: `tm-0000000000a${n}`, at: at(1 + n), text: `How are the pears (${n})?`, via: 'chat', n: n * 10 + 1, req: 1, round: 'A', replies, ...over })
const thread = (messages: Raw[], over: Raw = {}): Raw => ({ id: 'th-0000000000a0', title: 'Pears', state: 'answered', by: 'agent', createdAt: at(0), updatedAt: at(6), tno: 1, messages, ...over })
const repliesOf = (t: Raw): Raw[] => [t.opener, ...t.messages].flatMap((h: Raw | undefined) => h?.replies ?? [])
const make = (raw: Raw) => {
  const x = inShape(raw, read, T0 + 60 * 60_000, STEPS, { named: namedOn([raw]) })
  expect(x.faults).toEqual([])
  expect(takenBack(x.made, raw, x.made, x.joined).thread).toEqual(raw)
  return { ...x, replies: repliesOf(x.made as Raw), why: x.two.map((t) => t.why) }
}
const ack = { acted: { at: at(9), how: 'ack' } }, legacy = { acted: { at: at(5), how: 'legacy' } }

describe('words said twice, by two doors a moment apart', () => {
  it('two he has both to read leave the fuller one to read, as it was stored, found by the id of its copy too', () => {
    const { replies, joined, before, after } = make(thread([his(0, [full(), copy()])]))
    expect(replies).toEqual([full({ tookIds: [copy().id] })])
    expect(joined).toEqual([{ head: 'tm-0000000000a0', into: full().id, from: 'tm-0000000000a0', gone: copy().id, unread: true }])
    expect([before.unread, after.unread, before.characters - after.characters]).toEqual([2, 1, PART.length])
  })
  it.each<[string, Raw, Raw, string]>([
    ['the copy he never had to press on goes', full(), copy(legacy), 'rp-0000000000a1'],
    ['both pressed: the fuller one stays pressed', full(ack), copy(ack), 'rp-0000000000a1'],
    ['the very same words: the one he has to read stays', full({ text: PART, ...legacy }), copy(), 'rp-0000000000a2'],
    ['the very same words: the one he pressed on stays', full({ text: PART, ...legacy }), copy(ack), 'rp-0000000000a2'],
    ['both read, one by his own marked press: that one stays', full({ text: PART, ...ack }), copy({ acted: { ...ack.acted, by: 'human' } }), 'rp-0000000000a2'],
    ['he pressed on the copy alone, after both stood: the fuller one is still his to read', full(), copy(ack), 'rp-0000000000a1'],
    ['another session said it first', full({ sid: 's-2' }), copy({ at: at(1.01), filedAt: at(1.01), sid: 's-1', ...legacy }), 'rp-0000000000a1'],
  ])('%s, and what he has to do is the same', (_name, a, b, stays) => {
    const { replies, joined, before, after } = make(thread([his(0, [a, b])]))
    expect([replies.map((r) => r.id), joined.map((j) => j.unread)]).toEqual([[stays], [false]])
    expect({ ...after, messages: 0, characters: 0 }).toEqual({ ...before, messages: 0, characters: 0 })
  })
  it('he handled the fuller one: the copy still unread is handled with it, and counted', () => {
    const { replies, joined, before, after } = make(thread([his(0, [full(ack), copy()])]))
    expect([replies, joined.map((j) => j.unread), before.unread, after.unread]).toEqual([[full({ ...ack, tookIds: [copy().id] })], [true], 1, 0])
  })
  it('of the same text under two messages of his, the one under the later message stays: both are answered', () => {
    const one = { at: at(5), filedAt: at(5) }, { joined, before, after } = make(thread([his(0, [copy({ ...one, placed: true })]), his(1, [copy({ ...one, at: at(5), name: 'A3', id: 'rp-0000000000a3', placed: true })])]))
    expect(joined.map((j) => [j.from, j.head])).toEqual([['tm-0000000000a0', 'tm-0000000000a1']])
    expect(after.unanswered).toBe(before.unanswered)
  })
  it('his own words, said again word for word, are never looked at, joined or counted', () => {
    const said = { text: FULL }, hers = full({ kind: 'update', from: 'opener' })
    const x = make(thread([his(0, [], said), his(1, [], said), his(2, [], { ...said, req: 2 }), his(3, [], { text: PART })], { opener: { by: 'human', text: FULL, at: at(0), replies: [hers] } }))
    expect([x.joined, x.two, x.changes]).toEqual([[], [], false])
    // Beside words of the node that say the same: those are one with each other, never with his.
    const both = make(thread([his(0, [], said), his(1, [copy(), full()], said)]))
    expect([both.joined.length, both.made.messages!.map((m: Raw) => m.text)]).toEqual([1, [FULL, FULL]])
    const alone = make(thread([his(0, [], said), his(1, [full()], said)]))
    expect([alone.joined, alone.two]).toEqual([[], []])
  })
  it('three that say one thing leave one, and each comes back where it stood', () => {
    const { replies, joined } = make(thread([his(0, [copy({ name: 'A0', id: 'rp-0000000000a0', text: 'Twine is on order.' }), full(), copy()])]))
    expect([replies.map((r) => r.id), joined.map((j) => j.into)]).toEqual([[full().id], [full().id, full().id]])
  })
  it('one decision stored twice is one, with its choices', () => {
    const asked = { kind: 'ask', from: 'ask', text: 'Bark or straw for the pears this winter, both are here?', ask: 'Bark or straw?', options: ['Bark', 'Straw'], askId: 'ask-000000000001' }
    const waits = (over: Raw = {}) => make(thread([his(0, [full(asked), copy({ ...asked, ...over })])], { state: 'needs', needsAt: at(5), ask: asked.ask, askId: asked.askId, options: [{ label: 'Bark' }, { label: 'Straw' }] }))
    const { replies, before, after } = waits()
    expect([replies.map((r) => [r.kind, r.options]), before.decisions, after.decisions]).toEqual([[['ask', ['Bark', 'Straw']]], 1, 1])
    // The newest copy is over: without it the older one would ask him again.
    expect(waits(legacy).why).toEqual(['it would change what he has to do'])
    expect(waits({ options: ['Bark', 'Straw', 'Leaves'] }).why).toEqual(['the copy holds more than its words'])
  })
  describe('one question put twice', () => {
    const Q = { kind: 'ask', from: 'ask', text: 'Bark or straw for the pears this winter?', ask: 'Bark or straw for the pears this winter?', options: ['Bark', 'Straw'], at: at(5) }
    // The one put again keeps the time of the first: only when it was filed tells them apart.
    const old = (over: Raw = {}) => full({ ...Q, filedAt: at(5), askId: 'ask-000000000001', ...over }), late = (over: Raw = {}) => copy({ ...Q, filedAt: at(8), askId: 'ask-000000000002', replaces: 'A1', ...over })
    const NOW = { state: 'needs', needsAt: at(5), ask: Q.ask, askId: 'ask-000000000002', options: [{ label: 'Bark' }, { label: 'Straw' }] }
    const both = (a: Raw, b: Raw, more: Raw = NOW, others: Raw[] = []) => make(thread([his(0, [a, b]), ...others], more)), OVER = { state: 'answered' }
    it.each<[string, Raw, Raw, Raw, string]>([
      ['the first is over, the last waits: the last stays', old(legacy), late(), NOW, 'rp-0000000000a2'],
      ['both are over: the last stays', old(legacy), late(legacy), OVER, 'rp-0000000000a2'],
      ['he chose on the first, after both stood: the one he answered stays', old({ acted: { at: at(9), how: 'choice' } }), late(legacy), OVER, 'rp-0000000000a1'],
      ['both read, the first by his own marked press: that one stays', old({ acted: { at: at(9), how: 'ack', by: 'human' } }), late({ acted: { at: at(9), how: 'ack' } }), OVER, 'rp-0000000000a1'],
      ['the last has one choice more', old({ ...legacy, options: ['Bark'] }), late(), NOW, 'rp-0000000000a2'],
    ])('%s', (_name, a, b, more, stays) => {
      const x = both(a, b, more)
      expect([x.why, x.replies.map((r) => r.id), x.joined.map((j) => j.question), x.after.decisions]).toEqual([[], [stays], [true], x.before.decisions])
      const { tookIds, ...left } = x.replies[0] as Raw
      expect([a, b]).toContainEqual(left)
      expect(tookIds).toEqual([a, b].map((r) => r.id).filter((id) => id !== stays))
    })
    it('three times the same leave the last', () => {
      const x = both(old(legacy), late(legacy), NOW, [his(0, [late({ name: 'A3', id: 'rp-0000000000a3', n: 4, filedAt: at(9), replaces: 'A2', askId: 'ask-000000000002' })], { id: 'tm-0000000000a7', at: at(1.5) })])
      expect([x.why, x.joined.map((j) => j.gone).sort()]).toEqual([[], ['rp-0000000000a1', 'rp-0000000000a2']])
    })
    it.each<[string, string, Raw, Raw, Raw, Raw[]]>([
      ['he chose, then it was asked again: two questions', 'his_between', old({ acted: { at: at(6), how: 'choice' } }), late(), NOW, []],
      ['he wrote, then it was asked again', 'his_between', old(legacy), late(), NOW, [his(5, [], { req: 2 })]],
      ['the first had a choice the last has not', 'the copy holds more than its words', old({ ...legacy, options: ['Bark', 'Straw', 'Leaves'] }), late(), NOW, []],
      ['a message of his answers the first by its id', 'another message names the copy', old(legacy), late(), NOW, [his(0, [], { id: 'tm-0000000000a8', at: at(1.2), req: 2, answers: { ask_id: 'ask-000000000001' } })]],
      ['the last is over, the first waits', 'it would change what he has to do', old(), late({ ...legacy, askId: 'ask-000000000001' }), { ...NOW, askId: 'ask-000000000001' }, []],
    ])('%s', (_name, why, a, b, more, others) => {
      const x = both(a, b, more, others)
      expect([x.joined, x.why, x.changes]).toEqual([[], [why], false])
    })
    it('the first post and the question in its words stay two: the post cannot hold the choices', () => {
      const x = make(thread([his(0, [late({ replaces: undefined })])], { ...NOW, opener: { by: 'agent', text: Q.text, at: at(0), req: 1, round: 'A', replies: [full({ from: 'opener', kind: 'update', text: Q.text, ...legacy })] } }))
      expect([x.joined, x.why]).toEqual([[], ['one is the first post']])
    })
  })
})

describe('two that stay two, each with why', () => {
  const other = (over: Raw) => copy({ name: 'A3', id: 'rp-0000000000a3', text: 'No frost yet.', at: at(4), filedAt: at(4), write: 'row-0', ...over })
  it.each<[string, Raw]>([
    ['his_between', thread([his(0, [copy({ at: at(1) }), full()]), his(3, [], { req: 2 })])],
    ['his_between', thread([his(0, [copy(), full()]), his(2, [other({ acted: { at: new Date(T0 + 5.5 * 60_000).toISOString(), how: 'ack' } })], { req: 2, at: at(0) })])],
    ['his_between', thread([his(0, [copy({ acted: { at: new Date(T0 + 5.5 * 60_000).toISOString(), how: 'reply' } }), full()])])],
    ['short_after_long', thread([his(0, [full(), copy({ at: at(7) })])])],
    ['one is the first post', thread([his(0, [copy({ at: at(7) })])], { opener: { by: 'agent', text: FULL, at: at(0), req: 1, round: 'A', replies: [full({ from: 'opener' })] } })],
    ['they stand in different Requests', thread([his(0, [full()]), his(1, [copy({ name: 'A1' })], { req: 2 })])],
    ['they came by different merges', thread([his(0, [full()]), his(1, [copy()], { mergedFrom: 'th-0000000000b0', mergedAt: at(8) })])],
    ['another message names the copy', thread([his(0, [full(), copy(), other({ replaces: 'A2' })])])],
    ['another message names the copy', thread([his(0, [full(), copy(), other({ acted: { at: at(7), how: 'done', in: at(5) } })])])],
    ['another message names the copy', thread([his(0, [full(), copy()]), his(1, [], { req: 2, replyTo: { thread: 'th-0000000000a0', id: copy().id } })])],
    ['the copy holds more than its words', thread([his(0, [full(), copy({ snoozed: { until: at(900), at: at(7), by: 'human' } })])])],
    // The fuller one was read by an old mark, not by him: the copy is still his to read.
    ['it would change what he has to do', thread([his(0, [full(legacy), copy()])])],
    // Without the one he has to read now, he would have none to read until his snooze ends.
    ['it would change what he has to do', thread([his(0, [full({ text: PART }), copy({ snoozed: { until: at(900), at: at(7), by: 'human' } })])])],
  ])('%s', (why, raw) => {
    const x = make(raw)
    expect([x.joined, x.why, x.changes, x.made]).toEqual([[], [why], false, raw])
  })
  it('a few words said to another message of his, or a part of a sentence, are no two of one thing', () => {
    expect(make(thread([his(0, [full({ text: 'No frost yet.', at: at(1.5) })]), his(1, [copy({ text: 'No frost yet.' })])])).why).toEqual(['his_between'])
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
  // An old text with no message gets one of its own, and two copies that differ are stored as one text, by later steps that join no messages: thread-text-said.test.ts, thread-copies-joined.test.ts. The one that joins a decision and its own answer has made-up cards of its own: thread-decision-pairs.test.ts.
  // A decision stored with no id gets one by a step that joins nothing either: thread-ask-ids.test.ts.
  const MADE = SHAPE_STEPS.filter((s) => s !== 'old_texts' && s !== 'copies_joined' && s !== 'decision_pairs' && s !== 'last_word_id' && s !== 'ask_ids' && s !== 'question_words' && s !== 'answered_copies' && s !== 'in_request')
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
    // A summary no message says gets one of its own by a later step, which joins nothing (thread-summary-said.test.ts).
    const x = inShape(raw, read, MADE_UP_NOW, MADE.filter((s) => s !== 'summary_reply'), { named: namedOn([raw]) })
    expect(x.faults, `thread ${i}`).toEqual([])
    // Undone step by step, the last first, as the run does.
    const early = inShape(raw, read, MADE_UP_NOW, MADE.slice(0, 2), { named: namedOn([raw]) }), last = inShape(early.made, read, MADE_UP_NOW, ['said_once'], { named: namedOn([raw]) })
    expect(last.made).toEqual(x.made)
    expect(takenBack(last.made, early.made, last.made, last.joined).thread, `thread ${i} back`).toEqual(early.made)
    expect(countThread(x.made, read(x.made), MADE_UP_NOW).unread).toBe(early.after.unread - last.joined.filter((j) => j.unread).length)
    const all = inShape(x.made, read, MADE_UP_NOW, MADE, { named: namedOn([x.made]) })
    expect(all.changes, `thread ${i} a second time`).toBe(!!all.summary?.put)
    // The summary's message may hold a read message's words whole: the next run joins those two, he is asked nothing new, and then it is over.
    const next = inShape(all.made, read, MADE_UP_NOW, MADE, { named: namedOn([all.made]) })
    expect(next.joined.filter((j) => j.unread), `thread ${i} a third time`).toEqual([])
    expect(next.after.unread).toBe(all.after.unread)
    expect(inShape(next.made, read, MADE_UP_NOW, MADE, { named: namedOn([next.made]) }).changes, `thread ${i} a fourth time`).toBe(false)
    joined += last.joined.length; unread += last.joined.filter((j) => j.unread).length
    for (const t of last.two) why.add(t.why)
  }
  expect(joined).toBeGreaterThan(60)
  expect(unread).toBeGreaterThan(5)
  expect(why.size).toBeGreaterThan(2)
})
