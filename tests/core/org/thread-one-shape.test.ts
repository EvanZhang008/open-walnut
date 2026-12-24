/**
 * Older threads brought to today's shape, one thread at a time (src/core/org/thread-one-shape.ts): what the node handed
 * a thread back with is his to read when nothing came after it, told by stored facts alone; and what does not add up is
 * seen. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { countThread, faultsOf, shaped as shapedOf, takenBack } from '../../../src/core/org/thread-one-shape.js'
import { normalizeThreads, type OrgThread } from '../../../src/core/org/threads-model.js'

const T0 = Date.parse('2026-11-10T09:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NOW = T0 + 60 * 60_000
type Raw = Record<string, any>
const WORDS = 'One bed is dug, the other waits for your word.'
const reply = (over: Raw = {}): Raw => ({ name: 'A1', id: 'rp-00000000c001', at: at(20), filedAt: at(20), kind: 'working', text: WORDS, from: 'summary', ...over })
const thread = (replies: Raw[], over: Raw = {}, msg: Raw = {}): Raw => ({ id: 'th-00000000c001', title: 'The beds', state: 'answered', by: 'human', createdAt: at(0), updatedAt: at(20), messages: [{ id: 'tm-00000000c001', at: at(0), text: 'Are the beds dug?', via: 'chat', req: 1, round: 'A', replies, ...msg }], ...over })
const read = (raw: Raw): OrgThread => normalizeThreads({ version: 1, taskId: 'garden', threads: [structuredClone(raw)] }, 'garden').threads[0]!
const shaped = (raw: Raw) => { const s = shapedOf(raw, read(raw)); return { ...s, thread: read(s.made) } }
const saysOf = (t: OrgThread) => (t.messages[0] as unknown as { replies: Raw[] }).replies.map((r) => [r.kind, !!r.told, r.acted?.how])

describe('the words a thread was handed back with', () => {
  it.each(['answered', 'needs'])('state %s, nothing after them: a plain update, his to read', (state) => {
    const s = shaped(thread([reply()], { state }))
    expect([s.back, s.marked, saysOf(s.thread)]).toEqual(['rp-00000000c001', undefined, [['update', false, undefined]]])
    expect([countThread({}, read(thread([reply()], { state })), NOW).unread, countThread({}, s.thread, NOW).unread]).toEqual([0, 1])
  })
  it.each<[string, Raw]>([
    ['the node still works on it', thread([reply()], { state: 'working' })],
    ['someone else has it', thread([reply()], { state: 'pending' })],
    ['the thread is closed', thread([reply()], { closed: { how: 'acked', at: at(30), by: 'human' } })],
    ['later words of the node', thread([reply(), reply({ name: 'A2', id: 'rp-00000000c002', at: at(25), filedAt: at(25), kind: 'answer', text: 'Both are dug.' })])],
    ['a later summary no reply holds', thread([reply()], { reply: 'Both are dug.', replyAt: at(25) })],
    ['a message of his after them', { ...thread([reply()]), messages: [...thread([reply()]).messages, { id: 'tm-00000000c002', at: at(30), text: 'Thanks.', via: 'chat' }] }],
    ['his Acknowledge on them', thread([reply({ acted: { at: at(30), how: 'ack' } })])],
    ['his last reaction after them', thread([reply()], { reactedAt: at(30) })],
  ])('%s: they only tell', (_name, raw) => {
    const s = shaped(raw)
    expect([s.back, s.marked]).toEqual([undefined, undefined])
    expect(saysOf(s.thread)[0]!.slice(0, 2)).toEqual(['update', true])
  })
  it('a read mark after them: they only tell, and are counted', () => {
    const s = shaped(thread([reply()], {}, { readAt: at(30) }))
    expect([s.back, s.marked, saysOf(s.thread)]).toEqual([undefined, 'rp-00000000c001', [['update', true, 'told']]])
  })
})

describe('what does not add up is seen', () => {
  const raw = thread([reply({ name: 'A0', id: 'rp-00000000c000', at: at(10), filedAt: at(10), text: 'On it.' }), reply()])
  const good = shaped(raw)
  const faults = (made: Raw, back = good.back) => faultsOf(raw, made, back, countThread(raw, read(raw), NOW), countThread(made, read(made), NOW)).map((f) => f.what)
  const broken = (f: (r: Raw[]) => Raw[]): Raw => { const t = structuredClone(good.made) as any; t.messages[0].replies = f(t.messages[0].replies); return t }
  it('nothing, when it is as it should be', () => expect(faults(good.made)).toEqual([]))
  it('a field of the thread itself changed', () => expect(faults({ ...good.made, title: 'The bed' })).toEqual(['a field of the thread']))
  it.each<[string, (r: Raw[]) => Raw[], string]>([
    ['a word lost', (r) => [{ ...r[0], text: 'On' }, r[1]!], 'a field of a message'],
    ['a message lost', (r) => r.slice(1), 'messages of the node'],
    ['one more unread', (r) => [{ ...r[0], told: undefined, acted: undefined }, r[1]!], 'unread'],
    ['his to read, marked read', (r) => [r[0]!, { ...r[1], acted: { at: at(20), how: 'legacy' } }], 'unread'],
    ['another time on the mark', (r) => [{ ...r[0], acted: { at: at(11), how: 'told' } }, r[1]!], 'the act on a message'],
    ['its id gone', (r) => [{ ...r[0], id: undefined }, r[1]!], 'a field of a message'],
  ])('%s', (_name, f, what) => expect(faults(JSON.parse(JSON.stringify(broken(f))))).toContain(what))
  it('a message that never said working, changed', () => {
    const plain = thread([reply({ kind: 'answer' })])
    const made = structuredClone(plain) as any
    made.messages[0].replies[0].acted = { at: at(20), how: 'legacy' }
    expect(faultsOf(plain, made, undefined, countThread(plain, read(plain), NOW), countThread(made, read(made), NOW)).map((f) => f.what)).toEqual(expect.arrayContaining(['unread', 'a message that was not working']))
  })
})

it('what no reader takes stays to the letter, and is counted', () => {
  const odd = [{ kind: 'working', text: 'No time on it.' }, { ...reply({ id: 'rp-00000000c009', name: 'A9' }), kind: 'whisper' }, 'a stray word']
  const raw: Raw = { ...thread([reply({ name: 'A0', id: 'rp-00000000c000', at: at(10), filedAt: at(10), text: 'On it.' }), reply()]), letter: 'torn', options: 7 }
  raw.messages[0].replies.push(...odd)
  raw.messages.push({ id: 'tm-00000000c008', at: at(1), text: 'And the rake?', replies: { lost: true } })
  const s = shaped(raw), before = countThread(raw, read(raw), NOW), after = countThread(s.made, s.thread, NOW)
  expect(faultsOf(raw, s.made, s.back, before, after)).toEqual([])
  const now = s.made as any
  expect(now.messages[0].replies.slice(2)).toEqual([{ kind: 'update', told: true, text: 'No time on it.' }, odd[1], odd[2]])
  expect([now.messages[1], now.letter, now.options]).toEqual([raw.messages[1], 'torn', 7])
  expect([before.working, after.working, after.messages, after.characters]).toEqual([3, 0, before.messages, before.characters])
})

it('an act carries what a newer build says of it (the reply that covers it, `in`), and the node\'s done is no press of his', () => {
  const acted = { at: at(21), how: 'done', in: at(20) }
  const raw = thread([reply({ name: 'A0', id: 'rp-00000000c000', at: at(10), filedAt: at(10), kind: 'answer', text: 'One is dug.', acted }), reply()])
  const s = shaped(raw)
  expect((s.thread.messages[0] as unknown as { replies: Raw[] }).replies[0]!.acted).toEqual(acted)
  expect(faultsOf(raw, s.made, s.back, countThread(raw, read(raw), NOW), countThread(s.made, s.thread, NOW))).toEqual([])
})

describe('taken back', () => {
  const was = thread([reply({ name: 'A0', id: 'rp-00000000c000', at: at(10), filedAt: at(10), text: 'On it.' }), reply()]), { made } = shaped(was)
  it('what reads as the change left it is what it was', () => {
    const r = takenBack(made, was, made)
    expect([r.back, r.kept, r.thread]).toEqual([2, 0, was])
  })
  it('one he acted on since stays, and so does a new one', () => {
    const now = structuredClone(made) as any
    now.messages[0].replies[1].acted = { at: at(40), how: 'ack' }
    now.messages[0].replies.push(reply({ name: 'A2', id: 'rp-00000000c002', at: at(50), kind: 'answer', text: 'Both are dug.' }))
    const r = takenBack(now, was, made)
    const want = structuredClone(now)
    want.messages[0].replies[0] = was.messages[0].replies[0]
    expect([r.back, r.kept, r.thread]).toEqual([1, 1, want])
  })
})
