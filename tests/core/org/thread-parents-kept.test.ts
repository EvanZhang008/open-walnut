/**
 * A closed parent lives while anything at all hangs under it, and for a full week after the last one
 * left, so every Undo of that week finds it (src/core/org/thread-layers.ts parentsKept, thread-layers-view.ts
 * parentIds, threads-model.ts prune, threads-db.ts dropExpired).
 *
 * The property, over random trees and random writes through the real store, on the JSON files and on the
 * database: threads are moved, taken out, merged, closed and moved to another task, days pass, the
 * sweep runs, the switch is off now and then; after each step every link leads to a thread that is here
 * with its messages, no closed parent is gone within a week of holding one, and each move's Undo puts
 * the thread and the parent it left back exactly as they were stored. Seeded: a failure names its seed.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-parents-kept'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { addTasksBulk } from '../../../src/core/task-manager.js'
import { splitBack } from '../../../src/core/org/thread-merge-back.js'
import { setAskThreads } from '../../../src/core/org/keeps-threads.js'
import { setThreadsLayers } from '../../../src/core/org/thread-layers-switch.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { _setThreadsExportEveryForTesting } from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const HOUR = 3600_000
const DAY = 24 * HOUR
const T0 = Date.parse('2026-12-01T08:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()
const idOf = (i: number) => `th-${(i + 1).toString(16).padStart(12, '0')}`
/** A small seeded generator (mulberry32). */
function random(seed: number): () => number {
  let a = seed
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
const thread = (i: number, extra: Partial<OrgThread> = {}): OrgThread => ({
  id: idOf(i), title: `Bed ${i}`, titled: true, state: 'working', createdAt: iso(T0 - 40 * DAY), updatedAt: iso(T0 - 30 * DAY), by: 'human',
  messages: [{ id: `tm-${(i + 1).toString(16).padStart(12, '0')}`, at: iso(T0 - 30 * DAY), text: `Water bed ${i}`, via: 'chat' }], ...extra,
} as OrgThread)
const under = (i: number) => ({ branchOf: { id: idOf(i), name: `Bed ${i}`, by: 'human' as const, at: iso(T0 - 20 * DAY), via: 'moved' as const } })
const closed = (days: number): Partial<OrgThread> => ({ closed: { how: 'acked', at: iso(T0 - days * DAY), by: 'human' } })

async function seed(node: string, threads: OrgThread[]): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fsp.mkdir(dir, { recursive: true })
  await fsp.writeFile(path.join(dir, `${node}.json`), JSON.stringify({ version: 1, taskId: node, threads }))
  await store.readThreads(node)
}
const stored = async (node: string) => new Map((await store.readThreads(node)).threads.map((t) => [t.id, t] as const))
const undoOf = (was: OrgThread) => ({ branch_of: was.branchOf?.id ?? '', ...(was.branchOf ? { branch_was: { by: was.branchOf.by, at: was.branchOf.at, via: was.branchOf.via } } : {}) }) as Parameters<typeof store.patchThread>[2]

beforeAll(async () => {
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  _setThreadsExportEveryForTesting(0)
  await updateConfig({ experimental: { threads_layers: true } })
})
afterEach(() => { vi.useRealTimers() })
afterAll(async () => {
  setThreadsLayers(false)
  _resetThreadsBackendForTesting(undefined)
  _setThreadsExportEveryForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['the JSON files', false, 'json'], ['the database', true, 'db']] as const)('a closed parent, on %s', (_name, onDb, tag) => {
  let nodes = 0
  /** A node of its own with these threads, and a second one to move threads to; the clock at T0. */
  async function garden(threads: OrgThread[]): Promise<{ node: string; other: string }> {
    const node = `garden-${tag}-${++nodes}`
    vi.useFakeTimers({ toFake: ['Date'], now: T0 })
    // Already faked by the node before: only the time is set back.
    vi.setSystemTime(T0)
    await addTasksBulk([node, `${node}-b`].map((id) => ({ id, title: id, project: 'Garden', phase: 'IN_PROGRESS', status: 'todo', created_at: iso(T0 - 50 * DAY) })) as never)
    setThreadsLayers(true)
    await seed(node, threads)
    // As stored by an older release, then this version's first sweep.
    await store.sweepClosedThreads(Date.now())
    return { node, other: `${node}-b` }
  }
  const pass = (ms: number) => { vi.setSystemTime(Date.now() + ms) }
  const move = (from: string, to: string, threadId: string) => store.moveThread({ from: { task: from, title: from }, to: { task: to, title: to }, threadId, by: 'human' })

  beforeAll(async () => {
    _resetThreadsBackendForTesting(onDb)
    expect(await useThreadsDb()).toBe(onDb)
  })

  it('kept only by its last sub-thread: taken out, its week starts then, and the Undo of that week finds it as it was', async () => {
    const { node } = await garden([thread(0, closed(9)), thread(1, under(0))])
    const before = await stored(node)
    await store.patchThread(node, idOf(1), { branch_of: '' }, 'human')
    pass(6 * DAY)
    await store.sweepClosedThreads(Date.now())
    await store.patchThread(node, idOf(1), undoOf(before.get(idOf(1))!), 'human')
    expect(await stored(node)).toEqual(before)
    // Taken out for good: gone after that week.
    await store.patchThread(node, idOf(1), { branch_of: '' }, 'human')
    pass(7 * DAY + HOUR)
    await store.sweepClosedThreads(Date.now())
    expect([...(await stored(node)).keys()]).toEqual([idOf(1)])
  })

  it('a merge of its last sub-thread, taken back within the week, hangs it there again', async () => {
    const { node } = await garden([thread(0, closed(9)), thread(1, under(0)), thread(2)])
    await store.mergeThread(node, idOf(1), idOf(2), 'human', { undo: true })
    pass(6 * DAY)
    await store.sweepClosedThreads(Date.now())
    await splitBack(node, idOf(2), idOf(1), 'human')
    const now = await stored(node)
    expect(now.get(idOf(1))?.branchOf?.id).toBe(idOf(0))
    expect(now.get(idOf(0))?.messages).toHaveLength(1)
  })

  it('a thread moved to another task still holds the parent above it while one is under its pointer', async () => {
    const { node, other } = await garden([thread(0, closed(9)), thread(1, under(0)), thread(2, under(1))])
    await move(node, other, idOf(1))
    for (let i = 0; i < 4; i++) { pass(5 * DAY); await store.sweepClosedThreads(Date.now()) }
    const now = await stored(node)
    expect([...now.keys()].sort()).toEqual([idOf(0), idOf(1), idOf(2)])
    expect(now.get(idOf(0))?.messages).toHaveLength(1)
  })

  it('a question of the task still holds the parent above it while questions are no threads (ask_threads off), so no write sees it', async () => {
    const asked = iso(T0 - 20 * DAY)
    const question = thread(1, { state: 'pending', messages: [], createdAt: asked, updatedAt: asked, opener: { text: 'Which bed first?', at: asked, from: 'task', by: 'task:garden' }, askThread: { id: 'ask-bed01', at: asked }, reportAsk: { id: 'ask-bed01', at: asked }, ...under(0) } as Partial<OrgThread>)
    setAskThreads(true)
    try {
      const { node } = await garden([thread(0, closed(9)), question, thread(2)])
      const before = await stored(node)
      expect(before.get(idOf(0))?.holds).toBe(true)
      setAskThreads(false)
      expect([...(await stored(node)).keys()], 'out of every reader\'s sight').toEqual([idOf(0), idOf(2)])
      for (let i = 0; i < 3; i++) {
        await store.patchThread(node, idOf(2), { title: `Bed two, day ${i}` }, 'human')
        pass(5 * DAY)
        await store.sweepClosedThreads(Date.now())
      }
      setAskThreads(true)
      const now = await stored(node)
      expect(now.get(idOf(0)), 'as it was, its messages with it').toEqual(before.get(idOf(0)))
      expect(now.get(idOf(1))?.branchOf?.id).toBe(idOf(0))
      // Taken out with the switch on: the parent's own week starts, as for any other thread.
      await store.patchThread(node, idOf(1), { branch_of: '' }, 'human')
      pass(7 * DAY + HOUR)
      await store.sweepClosedThreads(Date.now())
      expect((await stored(node)).has(idOf(0))).toBe(false)
    } finally { setAskThreads(false) }
  })

  it('any sequence of moves, merges, closes, days and sweeps: no parent of anything is deleted, and every Undo puts back what was stored', { timeout: 240_000 }, async () => {
    const did: Record<string, number> = {}
    for (let s = 1; s <= 24; s++) {
      const rnd = random(s)
      const pick = <T>(from: readonly T[]): T | undefined => from[Math.floor(rnd() * from.length)]
      const count = 6 + Math.floor(rnd() * 7)
      const { node, other } = await garden(Array.from({ length: count }, (_, i) => thread(i, { ...(i && rnd() < 0.75 ? under(Math.floor(rnd() * i)) : {}), ...(rnd() < 0.5 ? closed(rnd() * 6) : {}) })))
      const log: string[] = []
      /** When each thread here was last seen with something under it. */
      const held = new Map<string, number>()
      const check = async (what: string) => {
        log.push(what)
        const now = await stored(node)
        const say = `seed ${s}: ${log.join('; ')}`
        for (const t of now.values()) {
          if (!t.branchOf) continue
          const parent = now.get(t.branchOf.id)
          expect(parent, `${say}: ${t.id} hangs under ${t.branchOf.id}, which is gone`).toBeDefined()
          if (!parent!.mergedInto && !parent!.movedTo) expect(parent!.messages.length, say).toBeGreaterThan(0)
          held.set(t.branchOf.id, Date.now())
        }
        for (const [id, at] of held) if (!now.has(id)) { expect(Date.now() - at, `${say}: ${id} gone within a week of its last sub-thread`).toBeGreaterThan(7 * DAY); held.delete(id) }
        return now
      }
      await check('seeded')
      for (let step = 0; step < 14; step++) {
        const all = [...(await stored(node)).values()]
        const live = all.filter((t) => !t.mergedInto && !t.movedTo)
        const open = live.filter((t) => !t.closed)
        const kind = pick(['move', 'move', 'move', 'out', 'out', 'merge', 'close', 'away', 'days', 'days', 'off'])!
        const t = pick(kind === 'merge' || kind === 'close' || kind === 'away' ? open : live)
        if (kind === 'days' || kind === 'off') {
          const ms = Math.floor(rnd() * 5 * DAY)
          // Off (or not read yet at a boot): the sweep's writes run all the same.
          setThreadsLayers(kind !== 'off')
          pass(ms)
          await store.sweepClosedThreads(Date.now())
          setThreadsLayers(true)
          await check(`${kind} ${(ms / DAY).toFixed(1)}`)
        } else if (!t) continue
        else if (kind === 'close') {
          await store.patchThread(node, t.id, { close: 'dropped' }, 'human')
          await check(`close ${t.id}`)
        } else if (kind === 'away') {
          await move(node, other, t.id)
          await check(`away ${t.id}`)
          if (rnd() < 0.5) { await move(other, node, t.id); await check(`home ${t.id}`) }
        } else if (kind === 'merge') {
          const into = pick(open.filter((x) => x !== t))
          if (!into) continue
          const links = (m: Map<string, OrgThread>) => [...m.values()].filter((x) => !x.mergedInto).map((x) => `${x.id}>${x.branchOf?.id ?? ''}`).sort()
          const was = links(await stored(node))
          await store.mergeThread(node, t.id, into.id, 'human', { undo: true })
          await check(`merge ${t.id} into ${into.id}`)
          if (rnd() < 0.6) {
            await splitBack(node, into.id, t.id, 'human')
            expect(links(await check(`split back ${t.id}`)), `seed ${s}: ${log.join('; ')}`).toEqual(was)
          }
        } else {
          const to = kind === 'out' ? undefined : pick(open.filter((x) => x !== t))
          if (kind === 'out' ? !t.branchOf : !to || to.id === t.branchOf?.id) continue
          const before = await stored(node)
          const moved = await store.patchThread(node, t.id, { branch_of: to?.id ?? '' }, 'human').then(() => true, (err) => { expect(String(err), 'only a cycle is refused').toMatch(/hangs under/); return false })
          if (!moved) continue
          await check(`${kind} ${t.id} ${to?.id ?? ''}`)
          if (rnd() < 0.7) {
            // The Undo comes within the week, sweeps between.
            pass(Math.floor(rnd() * 6.5 * DAY))
            await store.sweepClosedThreads(Date.now())
            // A closed thread with nothing under it goes by its own week, moved or not: there is nothing to undo then.
            if (!(await check('a while')).has(t.id)) { expect(t.closed && !held.has(t.id), `seed ${s}: ${log.join('; ')}: ${t.id} gone`).toBeTruthy(); continue }
            await store.patchThread(node, t.id, undoOf(before.get(t.id)!), 'human')
            const now = await check(`undo ${t.id}`)
            const say = `seed ${s}: ${log.join('; ')}: as it was`
            // The thread itself, but for its own hold (what was under it may have gone by its own week since) and the parent before this last move, which every move keeps.
            const bare = (x: OrgThread) => { const { holds: _h, heldUntil: _u, branchBefore: _b, ...rest } = x; return rest }
            expect(bare(now.get(t.id)!), say).toEqual(bare(before.get(t.id)!))
            const parent = before.get(t.id)!.branchOf?.id
            if (parent) expect(now.get(parent), say).toEqual(before.get(parent))
            did.undo = (did.undo ?? 0) + 1
          }
        }
        did[kind] = (did[kind] ?? 0) + 1
      }
    }
    // The walk did every kind of step, and many Undos.
    for (const k of ['move', 'out', 'merge', 'close', 'away', 'days', 'off', 'undo']) expect(did[k] ?? 0, `${k}: ${JSON.stringify(did)}`).toBeGreaterThan(5)
  })
})
