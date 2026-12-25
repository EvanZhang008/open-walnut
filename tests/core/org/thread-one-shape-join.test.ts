/**
 * Older words and the decision of the same write become one message (src/core/org/thread-one-shape-join.ts): which two
 * is told by stored facts alone, the decision keeps its id, time, choice and standing, no word is lost, he has nothing
 * more and nothing less to do, and the way back gives both again. Invented garden data; then made-up threads of every shape.
 */
import { describe, expect, it } from 'vitest'
import { same, takenBack } from '../../../src/core/org/thread-one-shape.js'
import { inShape, namedOn } from '../../../src/core/org/thread-one-shape-steps.js'
import { clipTo, EARLIER_MAX } from '../../../src/core/org/thread-answer-max.js'
import { textsStand } from '../../../src/core/org/thread-one-shape-join.js'
import { normalizeThreads, type OrgThread } from '../../../src/core/org/threads-model.js'
import { MADE_UP_NOW, madeUpThread, seeded } from '../../helpers/made-up-threads.js'

type Raw = Record<string, any>
const STEPS = ['told', 'words_and_decision'] as const
const T0 = Date.parse('2026-11-10T09:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const WORDS = 'The pear trees are pruned and tied.', WAYS = 'Two ways to feed them are open now.', BOTH = `${WORDS}\n\n${WAYS}`
const read = (raw: unknown): OrgThread | undefined => normalizeThreads({ version: 1, taskId: 'garden', threads: [structuredClone(raw)] }, 'garden').threads[0]

const words = (over: Raw = {}): Raw => ({ name: 'A1', id: 'rp-0000000000a1', n: 2, at: at(5), filedAt: at(5), kind: 'answer', text: WORDS, from: 'answer', write: 'row-1', msgId: 'row-1', ...over })
const ask = (over: Raw = {}): Raw => ({ name: 'A2', id: 'rp-0000000000a2', n: 3, at: at(6), filedAt: at(6), kind: 'ask', text: WAYS, from: 'ask', write: 'row-1', ask: 'Bark or straw?', options: ['Bark', 'Straw'], askId: 'ask-000000000001', ...over })
const thread = (replies: Raw[], over: Raw = {}, more: Raw[] = []): Raw => ({
  id: 'th-0000000000a0', title: 'Pears', state: 'needs', by: 'agent', createdAt: at(0), updatedAt: at(6), needsAt: at(6), ask: 'Bark or straw?', askId: 'ask-000000000001', options: [{ label: 'Bark' }, { label: 'Straw' }],
  messages: [{ id: 'tm-0000000000a0', at: at(1), text: 'How are the pears?', via: 'chat', n: 1, req: 1, round: 'A', replies }, ...more], ...over,
})
const make = (raw: Raw, named = namedOn([raw])) => {
  const x = inShape(raw, read, T0 + 60 * 60_000, STEPS, named)
  expect(x.faults).toEqual([])
  expect(takenBack(x.made, raw, x.made, x.joined).thread).toEqual(raw)
  const replies = [(x.made as Raw).opener, ...(x.made as Raw).messages].flatMap((h: Raw | undefined) => h?.replies ?? [])
  return { ...x, replies, why: x.two.map((t) => t.why) }
}
const OVER = { state: 'working', ask: undefined, askId: undefined, options: undefined, needsAt: undefined }

describe('words and the decision of one write', () => {
  it('it waits on him: one message, the decision with its id, time and choices, both texts whole', () => {
    const { replies, joined, before, after, twice } = make(thread([words(), ask()]))
    expect(replies).toEqual([{ ...ask(), msgId: 'row-1', from: 'answer', text: BOTH }])
    expect(joined).toEqual([{ head: 'tm-0000000000a0', into: 'rp-0000000000a2', from: 'tm-0000000000a0', gone: 'rp-0000000000a1', unread: true }])
    expect([before.unread, before.decisions, after.unread, after.decisions]).toEqual([1, 1, 0, 1])
    expect(before.characters - after.characters).toBe(twice)
  })
  it.each<[string, Raw, Raw]>([
    ['the same chat row', { write: undefined }, { write: 'row-1' }], ['the same call', { msgId: undefined, write: 'call-7' }, { write: 'call-7' }],
    ['the same stored time, before a write had a name', { write: undefined, msgId: undefined, at: at(6) }, { write: undefined }],
  ])('one write is told by %s', (_name, w, a) => expect(make(thread([words(w), ask(a)])).joined).toHaveLength(1))
  it('one text that holds the other stands once', () => {
    const whole = `${WORDS}\n\n${WAYS}`
    expect(make(thread([words({ text: whole }), ask()])).replies[0].text).toBe(whole)
  })
  it('words that only told are in it, and it is not more to read', () => {
    const { replies, before, after } = make(thread([words({ kind: 'working', text: 'On it.' }), ask()]))
    expect([replies.length, replies[0].kind, replies[0].told, replies[0].acted, before.unread, after.unread]).toEqual([1, 'ask', undefined, undefined, 0, 0])
  })
  it('he chose, and pressed on the words: his choice stays', () => {
    const chosen = { acted: { at: at(9), how: 'choice' } }
    expect(make(thread([words({ acted: { at: at(8), how: 'ack' } }), ask(chosen)], OVER)).replies).toEqual([expect.objectContaining({ id: 'rp-0000000000a2', kind: 'ask', text: BOTH, ...chosen })])
  })
  it.each<[string, Raw | undefined]>([['words he had not read are still his to read', undefined], ['words he had read stay read', { at: at(8), how: 'ack', in: at(9) }]])('a question that is over: %s', (_name, acted) => {
    const { replies, before, after } = make(thread([words({ acted }), ask({ acted: { at: at(9), how: 'legacy' } })], OVER))
    expect(replies).toEqual([expect.objectContaining({ id: 'rp-0000000000a2', at: at(6), kind: 'answer', text: BOTH, ask: 'Bark or straw?', options: ['Bark', 'Straw'] })])
    expect(replies[0].acted).toEqual(acted)
    expect(after.unread).toBe(before.unread)
  })
  it('words under another message of the same Request are the same message', () => {
    const raw = thread([words()], {}, [{ id: 'tm-0000000000a9', at: at(2), text: 'And the plums?', via: 'chat', n: 4, req: 1, round: 'A', replies: [ask({ at: at(5), msgId: 'row-1' })] }])
    const { joined, why } = make(raw)
    expect([joined.map((j) => [j.from, j.head]), why]).toEqual([[['tm-0000000000a0', 'tm-0000000000a9']], []])
  })
  it('all a write said before it asked is in the one message, in order, and a second run finds nothing more', () => {
    const more = words({ name: 'A0', id: 'rp-0000000000a4', at: at(4), text: 'The ladder is back in the shed.' }), x = make(thread([more, words(), ask()]))
    expect(x.replies.map((r) => r.text)).toEqual([`${more.text}\n\n${BOTH}`])
    expect([x.joined.map((j) => j.gone), x.why, x.before.unread - x.after.unread]).toEqual([[words().id, more.id], [], 2])
    expect(make(x.made).changes).toBe(false)
  })
  it('a write that asked twice: the newest asking has the words, the older one stays as it is', () => {
    const again = ask({ name: 'A3', id: 'rp-0000000000a5', text: 'Bark or straw, then? Both are here.' }), { replies, joined } = make(thread([words(), ask(), again]))
    expect(replies.map((r) => [r.id, r.kind, r.text])).toEqual([[ask().id, 'ask', WAYS], [again.id, 'ask', `${WORDS}\n\n${again.text}`]])
    expect(joined.map((j) => j.into)).toEqual([again.id])
  })
  it.each<[string, Raw]>([
    ['the first has the words', ask({ at: at(5), write: undefined })],
    ['none has them when the first is over with an act of his', ask({ at: at(5), write: undefined, acted: { at: at(30), how: 'choice' } })],
  ])('asked again an hour later, with the time of the first: %s, never the later one', (_name, first) => {
    const later = ask({ name: 'A3', id: 'rp-0000000000a5', at: at(5), filedAt: at(66), write: undefined, text: 'And which posts for the plums?', askId: 'ask-000000000002' })
    const raw = thread([words({ write: undefined, msgId: undefined }), first, later], { askId: 'ask-000000000002' }), x = make(raw)
    expect(x.replies.at(-1)).toEqual(later)
    expect(x.joined.map((j) => [j.into, j.unread])).toEqual(first.acted ? [] : [[first.id, false]])
    expect([x.before.unread, x.before.decisions]).toEqual([x.after.unread, x.after.decisions])
  })
  it('words the store had cut short in a paragraph, which the decision says whole, are one message with it; a lost paragraph is told', () => {
    // The store's own cut, in the middle of the second paragraph.
    const second = 'The compost is turned and covered until the weather is dry again, and the barrow stands beside it.', whole = `${WORDS} ${'The plums are next. '.repeat(17)}\n\n${second}\n\nBark or straw?`, cut = clipTo(whole, EARLIER_MAX)
    expect(cut).toMatch(/\n\nThe compost [^\n]*\u2026$/)
    const raw = thread([words({ text: cut }), ask({ text: whole })]), { replies, joined, made } = make(raw)
    expect(replies.map((r) => r.text)).toEqual([whole])
    expect(textsStand(raw, made, joined)).toBe(true)
    const lost = structuredClone(made) as Raw
    lost.messages[0].replies[0].text = whole.replace(second, 'The gate still hangs.')
    expect(textsStand(raw, lost, joined)).toBe(false)
  })
  it('two that one merge brought here are one message as anywhere', () => {
    const by = { mergedFrom: 'th-0000000000b0', mergedAt: at(8) }, raw = thread([words()], {}, [{ id: 'tm-0000000000a9', at: at(2), text: 'And the plums?', via: 'chat', n: 4, req: 1, round: 'A', ...by, replies: [ask()] }])
    Object.assign(raw.messages[0], by)
    expect(make(raw).joined).toHaveLength(1)
  })
})

describe('two that stay two, each with why', () => {
  it.each<[string, Raw]>([
    ['he chose, and never pressed on the words', thread([words(), ask({ acted: { at: at(9), how: 'choice' } })], OVER)],
    ['he pressed on the words, and the decision waits', thread([words({ acted: { at: at(8), how: 'ack' } }), ask()])],
    ['they stand in different Requests', thread([words()], {}, [{ id: 'tm-0000000000a9', at: at(2), text: 'And the plums?', via: 'chat', n: 4, req: 2, round: 'A', replies: [ask({ name: 'A1' })] }])],
    ['they came by different merges', thread([words()], {}, [{ id: 'tm-0000000000a9', at: at(2), text: 'And the plums?', via: 'chat', n: 4, req: 1, round: 'A', mergedFrom: 'th-0000000000b0', mergedAt: at(8), replies: [ask({ name: 'A2' })] }])],
    ['another message names the words', thread([words(), ask(), words({ name: 'A3', id: 'rp-0000000000a3', at: at(4), filedAt: at(4), write: 'row-0', msgId: 'row-0', replaces: 'A1' })])],
    ['another message names the words', thread([words(), ask()], {}, [{ id: 'tm-0000000000a9', at: at(2), text: 'And that?', via: 'chat', n: 4, req: 2, round: 'A', replyTo: { thread: 'th-0000000000a0', id: 'rp-0000000000a1' } }])],
  ])('%s', (why, raw) => {
    const x = make(raw)
    expect([x.joined, x.why, x.changes, x.made]).toEqual([[], [why], false, raw])
  })
  it('two writes are two messages, and are not named', () => {
    const x = make(thread([words({ write: 'row-0', msgId: 'row-0' }), ask()]))
    expect([x.joined, x.two]).toEqual([[], []])
  })
})

it('taken back after he chose on it: the one message stays, with both texts', () => {
  const raw = thread([words(), ask()]), x = make(raw), now = structuredClone(x.made) as Raw
  now.messages[0].replies[0].acted = { at: at(30), how: 'choice' }
  expect(takenBack(now, raw, x.made, x.joined)).toEqual({ thread: now, back: 0, kept: 1 })
})

it('taken back after a new message came: both stand again, before it', () => {
  const raw = thread([words(), ask()]), x = make(raw), now = structuredClone(x.made) as Raw, fresh = words({ name: 'A3', id: 'rp-0000000000a3', at: at(40), write: 'row-9' })
  now.messages[0].replies.push(fresh)
  expect((takenBack(now, raw, x.made, x.joined).thread as Raw).messages[0].replies).toEqual([words(), ask(), fresh])
})

it('made-up threads of every shape add up, come back to the letter, and a second time change nothing', () => {
  const random = seeded(7)
  let joined = 0
  for (let i = 0; i < 400; i++) {
    const raw = JSON.parse(JSON.stringify(madeUpThread(random, i, i % 4 === 0))) as Raw
    const heads = [raw.opener, ...raw.messages].filter((h) => h?.replies?.length) as Raw[]
    // Some decisions get the write of words of their Request, as those of one turn have.
    for (const h of heads) for (const a of h.replies as Raw[]) {
      const w = a.kind === 'ask' ? heads.filter((x) => x.req === h.req).flatMap((x) => x.replies as Raw[]).find((r) => r.kind !== 'ask' && r.from !== 'opener') : undefined
      if (w) { if (random() < 0.5) w.write = a.write = `w-${i}`; else w.at = a.at }
      // And some of those turns asked twice.
      if (w && random() < 0.4) { h.replies.splice(random() < 0.5 ? 0 : h.replies.length, 0, { ...a, name: `Y${i}`, id: `rp-${String(i).padStart(12, '7')}`, ...(random() < 0.5 ? { text: `${a.text} Which one?` } : {}) }); break }
    }
    const x = inShape(raw, read, MADE_UP_NOW, STEPS, namedOn([raw]))
    expect(x.faults, `thread ${i}`).toEqual([])
    expect(same(takenBack(x.made, raw, x.made, x.joined).thread, raw), `thread ${i} comes back`).toBe(true)
    expect(inShape(x.made, read, MADE_UP_NOW, STEPS, namedOn([x.made])).changes, `thread ${i} a second time`).toBe(false)
    joined += x.joined.length
  }
  expect(joined).toBeGreaterThan(5)
})
