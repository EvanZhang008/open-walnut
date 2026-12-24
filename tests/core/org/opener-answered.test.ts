/** A question that is a thread's first post is read by his answer to it, however fast he answered (src/core/org/opener-answered.ts). */
import { describe, expect, it } from 'vitest'
import { exchangesOf, type ViewThread } from '../../../src/core/org/thread-view.js'

const T0 = Date.parse('2026-12-01T10:00:00.000Z')
const at = (ms: number) => new Date(T0 + ms).toISOString()
const POST = 'Which tree for the corner? The larch is in stock and the oak comes in May. Once you pick, I order it and plant it.'
const his = (ms: number, more: object = {}) => ({ id: 'tm-0000000c0a01', at: at(ms), text: 'Which grows faster?', via: 'thread', ...more })
const thread = (acted: object | undefined, messages: object[], ask: object = {}): ViewThread => ({
  id: 'th-0000000c0a00', title: 'Pick a tree', titled: true, state: 'answered', createdAt: at(0), updatedAt: at(9_000), by: 'task:garden',
  opener: { text: POST, at: at(0), from: 'node', by: 'task:garden', req: 1, round: 'A', replies: [{ name: 'A1', at: at(0), filedAt: at(0), text: POST, kind: 'ask', from: 'ask', options: ['Larch', 'Oak'], askId: 'ask-tree-1', ...(acted ? { acted } : {}), ...ask }] },
  messages,
}) as unknown as ViewThread
const read = (t: ViewThread): boolean => exchangesOf(t)[0]!.known

describe('a first post that is a question he answered', () => {
  it.each([
    ['his choice, a second after it', { at: at(1_000), how: 'choice' }, [his(1_000, { text: 'Oak', picked: true, reactsTo: { req: 1 } })]],
    ['his own words, a second after it', { at: at(1_020), how: 'legacy' }, [his(1_000)]],
  ])('is read by %s', (_, acted, messages) => {
    expect(read(thread(acted, messages))).toBe(true)
  })

  it.each([
    ['nobody answered', undefined, []],
    ['the node took it back, no word of his', { at: at(1_000), how: 'legacy' }, []],
    ['another task replied in his place', { at: at(1_020), how: 'legacy' }, [his(1_000, { delivery: { by: 'task:orchard' } })]],
    ['his message came in from a merged thread, then the node took it back', { at: at(1_020), how: 'legacy' }, [his(1_000, { mergedFrom: 'th-0000000c0b00' })]],
    ['he wrote only after the node took it back', { at: at(1_000), how: 'legacy' }, [his(1_500)]],
  ])('stays his to read when %s', (_, acted, messages) => {
    expect(read(thread(acted, messages))).toBe(false)
  })

  it('a question asked later on the thread is not its first post', () => {
    expect(read(thread({ at: at(1_020), how: 'legacy' }, [his(1_000)], { at: at(500) }))).toBe(false)
  })
})
