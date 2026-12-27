/**
 * Where a thread lives (src/core/org/thread-holder-find.ts) on the store production runs: the Threads
 * database (experiment threads_sqlite, forced on here), made-up garden nodes written through the
 * store's own functions. The JSON store's side: tests/web/routes/thread-holder-find.test.ts.
 *
 * What it holds:
 *  - a thread is found by the indexed id column: only its own node is parsed, out of many;
 *  - an id no thread has answers null;
 *  - a thread that MOVED after an earlier lookup remembered its node: the remembered node is asked
 *    first and passes (it keeps only a pointer), and the answer is where the thread lives now;
 *  - a closed thread and a merged one answer as the full walk (the old thread-popup.ts locateThread,
 *    kept below as `walk`; locateThread now calls the lookup) does;
 *  - a filing pending on the holder's node: the lookup waits for it, and a filing that moved the
 *    thread away is never answered with the node it left.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-holder-find-db'))

const probe = vi.hoisted(() => ({ parses: [] as string[] }))
vi.mock('../../../src/core/org/threads-store.js', async (orig) => {
  const m = await orig<typeof import('../../../src/core/org/threads-store.js')>()
  return { ...m, readThreads: async (id: string) => { probe.parses.push(id); return m.readThreads(id) } }
})

const { WALNUT_HOME } = await import('../../../src/constants.js')
const { closeThreadsDb } = await import('../../../src/core/org/threads-db.js')
const { _resetThreadsBackendForTesting, useThreadsDb } = await import('../../../src/core/org/threads-backend.js')
const store = await import('../../../src/core/org/threads-store.js')
const { reserveFiling } = await import('../../../src/core/org/thread-filings.js')
const { findThreadHolder, _forgetThreadHoldersForTesting } = await import('../../../src/core/org/thread-holder-find.js')
const { locateThread } = await import('../../../src/core/org/thread-popup.js')
const { movedAway } = await import('../../../src/core/org/threads-model.js')

/** The old locateThread: every node in turn, the first live record of the id. */
async function walk(id: string): Promise<{ node: string; thread: { id: string } } | null> {
  for (const node of await store.threadTaskIds()) {
    const t = (await store.readThreads(node)).threads.find((x) => x.id === id && !movedAway(x))
    if (t) return { node, thread: t }
  }
  return null
}

const NODES = 40
const bed = (n: number) => `task-bed-${String(n).padStart(3, '0')}`
const AT = '2026-12-01T08:00:00.000Z'
const ask = (node: string, text: string) => store.fileThreadMessage(node, { text, via: 'chat', at: AT })

beforeAll(async () => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  _resetThreadsBackendForTesting(true)
  expect(await useThreadsDb()).toBe(true)
  for (let n = 0; n < NODES; n++) await ask(bed(n), `Which compost goes on bed ${n}?`)
}, 60_000)

afterEach(() => {
  probe.parses = []
  _forgetThreadHoldersForTesting()
})

afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the holder of a thread in the Threads database', () => {
  it('is found by the indexed id column, parsing only its own node out of many', async () => {
    const r = await ask(bed(NODES - 1), 'Should the last bed get straw mulch?')
    probe.parses = []
    const hit = await findThreadHolder(r.thread.id)
    expect(hit?.node).toBe(bed(NODES - 1))
    expect(hit?.thread.id).toBe(r.thread.id)
    expect(probe.parses).toEqual([bed(NODES - 1)])
  })

  it('locateThread (findThreadOwner\'s last resort) parses only the node that holds the id, not every node before it', async () => {
    const r = await ask(bed(NODES - 2), 'Is the cold frame open at night?')
    _forgetThreadHoldersForTesting()
    probe.parses = []
    expect((await locateThread(r.thread.id))?.node).toBe(bed(NODES - 2))
    expect(probe.parses).toEqual([bed(NODES - 2)])
  })

  it('an id no thread has answers null', async () => {
    expect(await findThreadHolder('th-0000000bad00')).toBeNull()
  })

  it('a node to skip is never answered, as locateThread skips its viewer', async () => {
    const r = await ask(bed(2), 'Are the bean poles tall enough?')
    expect(await findThreadHolder(r.thread.id, bed(2))).toBeNull()
    expect(await locateThread(r.thread.id, bed(2))).toBeNull()
    expect((await findThreadHolder(r.thread.id))?.node).toBe(bed(2))
  })

  it('a thread moved after its node was remembered answers where it lives now, never the node it left', async () => {
    const r = await ask(bed(3), 'Do the raspberry canes need a trellis?')
    expect((await findThreadHolder(r.thread.id))?.node).toBe(bed(3))
    await store.moveThread({ from: { task: bed(3), title: 'Bed 3' }, to: { task: bed(7), title: 'Bed 7' }, threadId: r.thread.id, by: 'human', kind: 'hand', owners: bed(7) })
    probe.parses = []
    const hit = await findThreadHolder(r.thread.id)
    expect(hit?.node).toBe(bed(7))
    // The remembered node was asked first and passed over: it keeps only the moved thread's pointer.
    expect(probe.parses[0]).toBe(bed(3))
    // Asked again, the node it lives on now is the one remembered.
    probe.parses = []
    expect((await findThreadHolder(r.thread.id))?.node).toBe(bed(7))
    expect(probe.parses).toEqual([bed(7)])
  })

  it('a closed thread and a merged one answer as the full walk does', async () => {
    const closed = await ask(bed(5), 'Is the rain barrel full?')
    await store.patchThread(bed(5), closed.thread.id, { close: 'dropped' }, 'human')
    const hit = await findThreadHolder(closed.thread.id)
    expect(hit?.node).toBe(bed(5))
    expect(hit?.thread.closed).toBeTruthy()

    const into = await ask(bed(9), 'Order the seed trays')
    const from = await ask(bed(9), 'Book the mulch delivery')
    await store.mergeThread(bed(9), from.thread.id, into.thread.id, 'human')
    for (const id of [from.thread.id, into.thread.id]) {
      _forgetThreadHoldersForTesting()
      const walked = await walk(id)
      const found = await findThreadHolder(id)
      expect(found?.node ?? null, id).toBe(walked?.node ?? null)
      expect(found?.thread.id ?? null, id).toBe(walked?.thread.id ?? null)
    }
  })

  it('a filing pending on the holder is waited for, and a filing that moves the thread away never answers the node it left', async () => {
    const r = await ask(bed(11), 'When do the onion sets go in?')
    const filing = reserveFiling(bed(11))
    const lookup = findThreadHolder(r.thread.id)
    await new Promise((res) => setTimeout(res, 50))
    // The filing that commits moves the thread to another bed before any reader of bed 11 goes on.
    await filing.file(async () => {
      await store.moveThread({ from: { task: bed(11), title: 'Bed 11' }, to: { task: bed(12), title: 'Bed 12' }, threadId: r.thread.id, by: 'human', kind: 'hand', owners: bed(12) })
    })
    expect((await lookup)?.node).toBe(bed(12))
  })
})
