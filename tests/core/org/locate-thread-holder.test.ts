/**
 * thread-popup.ts locateThread (findThreadOwner's last resort: a thread no longer below its viewer or
 * where it was) answers through thread-holder-find.ts findThreadHolder instead of parsing every node
 * in turn. Its answer is the old walk's, on both stores (the JSON files and the Threads database):
 * for a live thread, a thread moved away (the node it left keeps only a pointer, never the answer),
 * a closed one, a merged pair, an id no thread has; with no node to skip, its holder skipped, another
 * node skipped and the node it left skipped; asked cold and again once its node is remembered. And in
 * the JSON store, a thread the database holds whose export to its file still waits (the experiment
 * just went off): it is found, as the walk's read of each node found it.
 *
 * What's real: the threads store on each backend, the lookup, the walk below (the old locateThread,
 * kept here as the reference). Mocked: the constants (a temp home).
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-locate-thread-holder'))

const { WALNUT_HOME } = await import('../../../src/constants.js')
const { closeThreadsDb } = await import('../../../src/core/org/threads-db.js')
const { _resetThreadsBackendForTesting, useThreadsDb, writeThreadsLeftovers } = await import('../../../src/core/org/threads-backend.js')
const { _setThreadsExportEveryForTesting, dbMutateThreads, flushThreadsExports, threadsJsonFile } = await import('../../../src/core/org/threads-sync.js')
const store = await import('../../../src/core/org/threads-store.js')
const { movedAway } = await import('../../../src/core/org/threads-model.js')
const { findThreadHolder, _forgetThreadHoldersForTesting } = await import('../../../src/core/org/thread-holder-find.js')
const { locateThread } = await import('../../../src/core/org/thread-popup.js')

const plot = (n: number) => `task-plot-${String(n).padStart(3, '0')}`
const AT = '2026-12-01T08:00:00.000Z'
const ask = (node: string, text: string) => store.fileThreadMessage(node, { text, via: 'chat', at: AT })

/** The old locateThread: every node in turn, the first live record of the id. */
async function walk(id: string, skip?: string): Promise<{ node: string; id: string } | null> {
  for (const node of await store.threadTaskIds()) {
    if (node === skip) continue
    const t = (await store.readThreads(node)).threads.find((x) => x.id === id && !movedAway(x))
    if (t) return { node, id: t.id }
  }
  return null
}
const shape = (r: { node: string; thread: { id: string } } | null) => (r ? { node: r.node, id: r.thread.id } : null)

afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

for (const db of [false, true]) {
  describe(`locateThread answers as the walk did, ${db ? 'the Threads database' : 'the JSON files'}`, () => {
    it('for every kind of thread, every node to skip, cold and remembered', async () => {
      closeThreadsDb()
      await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
      _resetThreadsBackendForTesting(db)
      expect(await useThreadsDb()).toBe(db)
      for (let n = 0; n < 10; n++) await ask(plot(n), `Which cover crop goes on plot ${n}?`)
      const live = await ask(plot(4), 'Is the asparagus bed ready to cut?')
      const moved = await ask(plot(2), 'Should the rhubarb be split this year?')
      await store.moveThread({ from: { task: plot(2), title: 'Plot 2' }, to: { task: plot(6), title: 'Plot 6' }, threadId: moved.thread.id, by: 'human', kind: 'hand', owners: plot(6) })
      const closed = await ask(plot(5), 'Is the water butt full?')
      await store.patchThread(plot(5), closed.thread.id, { close: 'dropped' }, 'human')
      const into = await ask(plot(8), 'Order the netting')
      const from = await ask(plot(8), 'Book the manure delivery')
      await store.mergeThread(plot(8), from.thread.id, into.thread.id, 'human')
      // The node it left keeps the moved thread's pointer, which no lookup answers with.
      expect((await store.readThreads(plot(2))).threads.some((t) => t.id === moved.thread.id && movedAway(t))).toBe(true)

      const cases: Array<[string, string, Array<string | undefined>]> = [
        ['live', live.thread.id, [undefined, plot(4), plot(1)]],
        ['moved away', moved.thread.id, [undefined, plot(6), plot(2), plot(1)]],
        ['closed', closed.thread.id, [undefined, plot(5)]],
        ['merged from', from.thread.id, [undefined, plot(8)]],
        ['merged into', into.thread.id, [undefined, plot(8)]],
        ['no such id', 'th-0000000bad00', [undefined, plot(1)]],
      ]
      const answers: Record<string, unknown> = {}
      for (const [name, id, skips] of cases) {
        for (const skip of skips) {
          const want = await walk(id, skip)
          _forgetThreadHoldersForTesting()
          const cold = shape(await locateThread(id, skip))
          const again = shape(await locateThread(id, skip))
          const holder = shape(await findThreadHolder(id, skip))
          const at = `${name}, skip ${skip ?? 'none'}`
          expect({ cold, again, holder }, at).toEqual({ cold: want, again: want, holder: want })
          answers[at] = want?.node ?? null
        }
      }
      // The walk's answers themselves, so the comparison above is not of two empty answers.
      expect(answers).toMatchObject({
        'live, skip none': plot(4), 'live, skip task-plot-004': null,
        'moved away, skip none': plot(6), 'moved away, skip task-plot-006': null, 'moved away, skip task-plot-002': plot(6),
        'closed, skip none': plot(5), 'merged into, skip none': plot(8), 'no such id, skip none': null,
      })
    }, 60_000)
  })
}

describe('the JSON store, a thread whose export to its file still waits', () => {
  it('is found where it lives, as the walk found it', async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    _resetThreadsBackendForTesting(true)
    expect(await useThreadsDb()).toBe(true)
    _setThreadsExportEveryForTesting(60_000)
    try {
      for (let n = 0; n < 6; n++) await ask(plot(n), `Which cover crop goes on plot ${n}?`)
      await flushThreadsExports()
      // The experiment goes off; the JSON side's one look at what the database left is done.
      _resetThreadsBackendForTesting(false)
      expect(await useThreadsDb()).toBe(false)
      await writeThreadsLeftovers()
      // A database write that began before it went off: in the database now, its file's export waits.
      const id = 'th-0000000cafe1'
      await dbMutateThreads(plot(3), (cur) => ({ ...cur, threads: [...cur.threads, { id, title: 'Should the leeks be earthed up?', state: 'pending', tasks: [plot(3)], messages: [{ id: 'tm-0000000cafe1', at: AT, text: 'Should the leeks be earthed up?', via: 'chat' }], createdAt: AT, updatedAt: AT } as never] }), () => true)
      expect(await fsp.readFile(threadsJsonFile(plot(3)), 'utf8'), 'its file does not name it yet').not.toContain(id)
      _forgetThreadHoldersForTesting()
      expect(shape(await locateThread(id))).toEqual({ node: plot(3), id })
      expect(await walk(id)).toEqual({ node: plot(3), id })
    } finally {
      _setThreadsExportEveryForTesting(undefined)
    }
  }, 60_000)
})
