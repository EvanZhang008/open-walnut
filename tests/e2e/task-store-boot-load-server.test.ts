/**
 * A real server's start loads the task store off the loop thread (task-manager.ts, the boot load):
 * whichever of the server's boot steps reads tasks first, that first full load goes through the
 * worker and nothing loads the store in place on the loop before the server listens.
 *
 * 2026-12-13 review: the prewarm before listen was not the first load; the one-tree boot step
 * (server.ts) read tasks 1,800 lines earlier, in place, on the cold file.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-boot-load-server'))

import { startServer, stopServer } from '../../src/web/server.js'
import * as tm from '../../src/core/task-manager.js'
import * as taskDb from '../../src/core/task-db.js'
import { log } from '../../src/logging/index.js'

afterAll(async () => {
  await stopServer()
})

describe('a real server start on a home with tasks', () => {
  it('loads the store once, off the loop thread, before it listens', async () => {
    await tm.addTasksBulk(Array.from({ length: 300 }, (_, i) => ({ title: `Task ${i}`, project: 'Acme', note: `note ${i}` })) as never)
    // A restart: a new connection and an empty cache; the rows stay in the file.
    taskDb.closeDb()
    tm._resetForTesting()
    const info = vi.spyOn(log.task, 'info')
    const stats0 = tm._storeStatsForTesting()

    await startServer({ port: 0, dev: true })

    const offThread = info.mock.calls.filter((c) => c[0] === 'task store loaded off the loop thread')
    const stats = tm._storeStatsForTesting()
    console.log(`[server boot] off-thread loads logged: ${offThread.length}, full scans ${stats.fullScans - stats0.fullScans}, in place ${stats.inPlaceLoads}, off thread ${stats.offThreadLoads}`)
    expect(offThread).toHaveLength(1)
    expect(stats.offThreadLoads).toBe(1)
    expect(stats.inPlaceLoads).toBe(0)
  }, 120_000)
})
