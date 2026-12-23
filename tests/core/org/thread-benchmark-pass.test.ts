/**
 * One look of the Threads benchmark's clock (src/core/org/thread-benchmark.ts runBenchmarkPass) over
 * a store where most tasks keep Threads and hold none. 2026-12-23: a look counted at most twelve
 * nodes and remembered only in memory which ones held nothing, so on a server restarted a few times a
 * day the empty ones were always first and nodes with many threads had no row for weeks.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-benchmark-pass'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { addTask } from '../../../src/core/task-manager.js'
import { _resetThreadsForEveryTaskForTesting, setThreadsForEveryTask } from '../../../src/core/org/keeps-threads.js'
import { fileThreadMessage } from '../../../src/core/org/threads-store.js'
import { noteChatKept } from '../../../src/core/org/thread-chat-kept.js'
import { resetThreadBenchmarkForTests, runBenchmarkPass } from '../../../src/core/org/thread-benchmark.js'
import { readBench } from '../../../src/core/org/thread-benchmark-store.js'

const NOW = Date.parse('2026-12-20T12:00:00.000Z')
const iso = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString()
const add = async (title: string) => (await addTask({ title, project: 'Bakery', source: 'local' })).task.id

beforeAll(async () => {
  await updateConfig({ experimental: { threads: true, threads_benchmark: true } } as never)
  // Every task keeps Threads (experiment task_threads), whether or not one was ever opened on it.
  setThreadsForEveryTask(true)
})
afterAll(async () => {
  _resetThreadsForEveryTaskForTesting()
  resetThreadBenchmarkForTests()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('one look of the benchmark\'s clock', () => {
  it('counts every node with something to count, however many hold nothing, and again after a restart', async () => {
    for (let i = 0; i < 30; i++) await add(`Empty shelf ${i}`)
    const busy = [await add('Rye orders'), await add('Oven repair'), await add('Weekend rota')]
    for (const id of busy) await fileThreadMessage(id, { text: 'when does the flour arrive', via: 'chat', at: iso(60) })
    // Every message of his stayed chat: no thread, still a day to count.
    const chatOnly = await add('Shop window')
    await noteChatKept(chatOnly, [{ id: 'tm-0kept01', at: iso(30) }], NOW)
    const counted = [...busy, chatOnly].sort()
    const rows = async () => Object.keys((await readBench()).days['2026-12-20'] ?? {}).sort()

    await runBenchmarkPass(NOW)
    expect(await rows()).toEqual(counted)

    // The server restarts (nothing in memory) and six hours pass: each of them is counted again.
    resetThreadBenchmarkForTests()
    const later = NOW + 6 * 3_600_000 + 60_000
    await runBenchmarkPass(later)
    const day = (await readBench()).days['2026-12-20']
    expect(counted.map((id) => day[id]?.at)).toEqual(counted.map(() => new Date(later).toISOString()))
  })
})
