/**
 * WALNUT_THREADS_BOOT_READ_OFF_LOOP=0: the Threads store's boot read is off (threads-sync.ts), and a
 * server's start reads as it did before it: every node loaded in place on the loop, no worker
 * thread, the same data. The switch is read once, when the module loads, so this file sets it
 * before its imports and has the module to itself (tests/core/org/threads-boot-read.test.ts is the
 * switch left alone).
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

const env = vi.hoisted(() => {
  const before = process.env.WALNUT_THREADS_BOOT_READ_OFF_LOOP
  process.env.WALNUT_THREADS_BOOT_READ_OFF_LOOP = '0'
  return { before }
})

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-threads-boot-read-off'))

const worker = vi.hoisted(() => ({ calls: 0 }))
vi.mock('../../../src/lib/sqlite-read-worker.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/lib/sqlite-read-worker.js')>()
  return { ...actual, readOffThread: (...args: Parameters<typeof actual.readOffThread>) => { worker.calls++; return actual.readOffThread(...args) } }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { normalizeThreads, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { closeThreadsDb, replaceNode, setMeta, threadsDb, threadsDbPath } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { armThreadsBootRead, threadsBootReadArmed } from '../../../src/core/org/threads-boot-arm.js'
import * as sync from '../../../src/core/org/threads-sync.js'
import { baseLoadNodes } from '../../helpers/threads-base-load.js'

const at = (min: number) => new Date(Date.now() - 86_400_000 + min * 60_000).toISOString()
const NODES = ['plot-a', 'plot-b', 'plot-c']

function node(name: string): ThreadsFile {
  return normalizeThreads({
    version: 1, taskId: name,
    threads: [0, 1, 2].map((i) => ({
      id: `th-${Buffer.from(name).toString('hex').slice(0, 12)}0${i}`, title: `Hedge ${i}`, titled: true, state: 'pending', tasks: ['hedges'],
      createdAt: at(i), updatedAt: at(i + 1),
      messages: [{ id: `tm-${i}`, at: at(i), text: `Trim hedge ${i}?`, via: 'web', answer: { text: `Hedge ${i} is trimmed.`, at: at(i + 1) } }],
    })),
  }, name)
}

afterAll(async () => {
  if (env.before === undefined) delete process.env.WALNUT_THREADS_BOOT_READ_OFF_LOOP
  else process.env.WALNUT_THREADS_BOOT_READ_OFF_LOOP = env.before
  sync._forgetThreadsSyncForTesting()
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the boot read switched off', () => {
  it('an armed start reads and writes every node in place, with no worker, and the data is the same', async () => {
    _resetThreadsBackendForTesting(true)
    threadsDb().transaction(() => {
      for (const name of NODES) replaceNode(name, node(name), { hash: null, mtime: null, size: null })
      setMeta('imported_at', at(0))
    })()
    sync._forgetThreadsSyncForTesting()
    closeThreadsDb()
    expect(await useThreadsDb()).toBe(true)
    const want = baseLoadNodes(threadsDbPath(), NODES)

    armThreadsBootRead()
    for (const name of NODES) expect(await sync.dbReadThreads(name), name).toStrictEqual(want.get(name)!.file)
    expect(await sync.dbMutateThreads('plot-b', (cur) => ({ ...cur, threads: cur.threads.slice(1) }), () => true)).toBe(true)
    expect((await sync.dbReadThreads('plot-b')).threads.map((t) => t.id)).toEqual(want.get('plot-b')!.file.threads.slice(1).map((t) => t.id))

    expect(worker.calls).toBe(0)
    expect(sync._threadsBootReadInFlightForTesting()).toBeNull()
    expect(sync._threadsLoadStatsForTesting()).toMatchObject({ bootReads: 0, seeded: 0, decoded: 0, inPlace: NODES.length })
    // Nothing took the arm: it stays for a store that would.
    expect(threadsBootReadArmed()).toBe(true)
  })
})
