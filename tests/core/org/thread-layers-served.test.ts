/**
 * What a thread the server sends says of its tree (src/core/org/thread-layers-served.ts): an answer about
 * one thread of a long node reads that thread's own line of the tree and nothing beside it, and an
 * answer about all of them never holds the event loop from the first to the last. Counted, never timed
 * against a clock. Invented garden data; the switches as a config gives them.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-layers-served'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setConversationStatus } from '../../../src/core/org/conversation-status-switch.js'
import { layerFields } from '../../../src/core/org/thread-layers-served.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const at = (s: number) => new Date(Date.parse('2026-12-21T08:00:00.000Z') + s * 1000).toISOString()
const idOf = (i: number) => `th-${(i + 1).toString(16).padStart(12, '0')}`
/** `count` threads in families of ten, each a chain; the last of each has an answer he has not read. */
const node = (count: number, words = 'The beds are dug.'): OrgThread[] => Array.from({ length: count }, (_, i) => ({
  id: idOf(i), title: `Bed ${i}`, state: 'working', createdAt: at(0), updatedAt: at(i), by: 'human', tno: i + 1,
  messages: Array.from({ length: 3 }, (_, q) => ({
    id: `tm-${i}-${q}`, at: at(q), text: 'Which compost for the roses?', via: 'chat', n: q + 1, req: q + 1, round: 'A',
    replies: q === 2 && i % 10 === 9 ? [{ name: 'A1', id: `rp-${i}`, n: 9, at: at(9), filedAt: at(9), text: words, from: 'answer', kind: 'answer' }] : [],
  })),
  ...(i % 10 ? { branchOf: { id: idOf(i - 1), by: 'agent', at: at(2), via: 'said' } } : {}),
} as unknown as OrgThread))

beforeAll(async () => {
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { threads_layers: true, threads_conversation_status: true } })
  setConversationStatus(true)
})
afterAll(async () => {
  setConversationStatus(false)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('what the server says of a thread in its tree', () => {
  it('its own status, and the most urgent below it only when that is another', async () => {
    const all = await layerFields('garden-lead', node(20))
    expect(all!.get(idOf(0))).toMatchObject({ status5: { thread: 'wip' }, treeStatus: 'read' })
    expect(all!.get(idOf(5))).toMatchObject({ parent: { id: idOf(0) }, status5: { thread: 'wip' }, treeStatus: 'read' })
    expect(all!.get(idOf(9))).toMatchObject({ rootOf: { id: idOf(0) }, status5: { thread: 'read' } })
    expect(all!.get(idOf(9))).not.toHaveProperty('treeStatus')
  })

  it('a parent moved to another task ends the chain: what hung under it says that one, and those above say nothing of it', async () => {
    const threads = node(10).map((t, i) => (i === 4 ? { ...t, movedTo: { task: 'orchard', title: 'Orchard', at: at(20), by: 'human' }, closed: { how: 'dropped', at: at(20), by: 'human' } } as unknown as OrgThread : t))
    const all = await layerFields('garden-lead', threads)
    for (const i of [0, 1, 2, 3]) expect(all!.get(idOf(i)), `bed ${i}`).not.toHaveProperty('treeStatus')
    expect(all!.get(idOf(3))).toMatchObject({ rootOf: { id: idOf(0) } })
    for (const i of [5, 9]) expect(all!.get(idOf(i)), `bed ${i}`).toMatchObject({ rootOf: { id: idOf(4) } })
    expect(all!.get(idOf(5))).toMatchObject({ status5: { thread: 'wip' }, treeStatus: 'read' })
  })

  it('an answer about one thread reads no message of any thread beside its own line, and says the same as the whole list', async () => {
    const threads = node(2_000)
    const whole = await layerFields('garden-lead', threads)
    const read = new Set<string>()
    const watched = threads.map((t) => new Proxy(t, { get(target, key, receiver) { if (key === 'messages') read.add(target.id); return Reflect.get(target, key, receiver) } }))
    const id = idOf(1_004)
    const one = await layerFields('garden-lead', watched, undefined, [id])
    expect([...one!.keys()]).toEqual([id])
    expect(one!.get(id)).toEqual(whole!.get(id))
    // Its family: the ten threads from the top of its chain to the last below it.
    expect([...read].sort()).toEqual(Array.from({ length: 10 }, (_, k) => idOf(1_000 + k)))
  })

  it('a long list is judged in slices: the loop runs between them', async () => {
    const judged = new Set<string>()
    let most = 0
    let going = true
    const turn = () => { most = Math.max(most, judged.size); judged.clear(); if (going) setImmediate(turn) }
    // Judged: its messages are read (how many there are is asked of every thread at once, and costs nothing).
    const threads = node(6_000, 'The beds are dug. '.repeat(40)).map((t) => ({ ...t, messages: new Proxy(t.messages, { get(target, key, receiver) { if (key !== 'length') judged.add(t.id); return Reflect.get(target, key, receiver) } }) }))
    setImmediate(turn)
    const all = await layerFields('garden-lead', threads)
    turn()
    going = false
    expect(all!.size).toBe(6_000)
    expect(most, 'threads judged in one turn of the loop').toBeGreaterThan(0)
    expect(most, 'threads judged in one turn of the loop').toBeLessThan(3_000)
  })
})
