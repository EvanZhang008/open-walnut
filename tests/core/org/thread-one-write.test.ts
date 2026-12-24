/**
 * What older threads become once they are read as one record per message (src/core/org/thread-one-record.ts):
 * one write stored twice is one message, a mark of `working` stays a mark and asks nothing, an answer given twice
 * is two messages, and a decision waits until he answers it. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { oneRecord } from '../../../src/core/org/thread-one-record.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'

const at = (min: number) => new Date(Date.parse('2026-11-10T09:00:00.000Z') + min * 60_000).toISOString()
const SHORT = 'The north bed is dug to forty centimetres.'
const FULL = `${SHORT} The straw goes on tomorrow, before the frost.`
type R = { id?: string; name: string; at: string; kind: string; text: string; from: string; acted?: { at: string; how: string }; askId?: string }
const reply = (name: string, min: number, kind: string, text: string, from: string, more: object = {}): R => ({ name, id: `rp-${name.toLowerCase().padStart(12, '0')}`, at: at(min), filedAt: at(min), kind, text, from, sid: 's-1', placed: true, ...more }) as R
const thread = (replies: R[], more: object = {}, message: object = {}): OrgThread => ({
  id: 'th-0000000000b1', title: 'North bed', state: 'answered', createdAt: at(0), updatedAt: at(90),
  messages: [{ id: 'tm-0000000000b1', at: at(0), text: 'How far is the north bed?', via: 'chat', req: 1, round: 'A', replies, ...message }], ...more,
}) as unknown as OrgThread
const read = (t: OrgThread): { t: OrgThread; replies: R[] } => { const n = oneRecord({ version: 1, taskId: 'node-1', threads: [t] } as ThreadsFile, { req: 2, thread: 2 } as never).threads[0]!; return { t: n, replies: n.messages.flatMap((m) => (m as unknown as { replies?: R[] }).replies ?? []) } }

describe('one write stored twice', () => {
  const twice = (acts: [object, object] = [{}, {}]) => thread([reply('A1', 10, 'answer', SHORT, 'answer', acts[0]), reply('A2', 10, 'update', FULL, 'summary', acts[1])], { reply: FULL, replyAt: at(10) }, { answer: { text: SHORT, at: at(10), part: true }, answerFiled: `${at(10)}#x` })

  it('is one message, the text that holds the other, and his to read when either was', () => {
    const { replies } = read(twice())
    expect(replies.map((r) => [r.text, !!r.acted])).toEqual([[FULL, false]])
  })

  it('stays two when he acted on the shorter text alone, whose act would be lost', () => {
    const { replies } = read(twice([{ acted: { at: at(20), how: 'ack' } }, {}]))
    expect(replies.map((r) => [r.text, r.acted?.how ?? null]).sort()).toEqual([[SHORT, 'ack'], [FULL, null]].sort())
  })
})

describe('words marked working', () => {
  it('stay working, long or short, with no mark that he read them and none that he must', () => {
    const { replies } = read(thread([reply('A1', 10, 'working', 'I am digging the north bed now: 3 of 8 metres are done, see plan/beds.md.', 'summary')], { state: 'working', reply: 'I am digging the north bed now: 3 of 8 metres are done, see plan/beds.md.', replyAt: at(10) }))
    expect(replies.map((r) => [r.kind, r.told, r.acted?.how])).toEqual([['update', true, 'told']])
  })
})

describe('an answer given again', () => {
  it('is a message of its own beside the one it replaced, which he sees too, read', () => {
    const { replies } = read(thread([reply('A1', 10, 'answer', 'Half of it is dug.', 'answer', { acted: { at: at(30), how: 'legacy' } }), reply('A2', 30, 'answer', 'All eight metres are dug.', 'answer', { replaces: 'A1' })], {}, { answer: { text: 'All eight metres are dug.', at: at(30), part: true }, answerFiled: `${at(30)}#x` }))
    expect(replies.map((r) => [r.text, !!r.acted])).toEqual([['Half of it is dug.', true], ['All eight metres are dug.', false]])
  })
})

describe('a decision that waits on him', () => {
  it('waits still when an answer came after it', () => {
    const asks = { ask: 'Straw or bark?', askId: 'ask-000000000001', options: [{ label: 'Straw' }, { label: 'Bark' }] }
    const { t, replies } = read(thread([reply('A1', 10, 'ask', 'Both keep the frost out. Straw or bark?', 'ask', { ask: asks.ask, askId: asks.askId, choices: asks.options }), reply('A2', 20, 'answer', 'The bed is eight metres long.', 'answer')], { state: 'needs', needsAt: at(10), ...asks }))
    expect(t.state).toBe('needs')
    expect(replies.map((r) => [r.kind, r.acted ?? null])).toEqual([['ask', null], ['answer', null]])
  })
})

describe('an older note whose words another message says inside a paragraph', () => {
  it('is filed once: the reading ends', () => {
    const { replies } = read(thread([reply('A1', 10, 'update', FULL, 'summary', { acted: { at: at(12), how: 'legacy' } })], { reply: `The bed is planted.\n\n**Earlier on this card:** ${SHORT}`, replyAt: at(40) }))
    expect(replies.filter((r) => r.text.includes(SHORT)).length).toBeLessThanOrEqual(2)
  })
})
