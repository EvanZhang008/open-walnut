/**
 * The mark of an end told (OrgThread.endedTold, src/core/org/thread-work-ended.ts) through the real
 * store, on both of its backends (the JSON files and the database, experiment threads_sqlite): a
 * write and a read give it back, it moves no clock of the thread, later writes of the node keep it,
 * and a field the store does not know yet survives the same trip (an older version keeps what a
 * newer one wrote).
 */
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-ended-told-store'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { _setThreadsExportEveryForTesting, flushThreadsExports } from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'

const NODE = 'node-orchard'
const T0 = '2026-12-10T08:00:00.000Z'
const END = '2026-12-10T09:00:00.000Z'
const TOLD = '2026-12-10T09:06:00.000Z'

beforeEach(async () => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  _setThreadsExportEveryForTesting(undefined)
})

afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['the JSON files', false], ['the database', true]] as const)('the mark of an end told, on %s', (_name, onDb) => {
  beforeEach(() => _resetThreadsBackendForTesting(onDb))

  it('is read back as written, moves no clock, and stays through the node\'s later writes', async () => {
    expect(await useThreadsDb()).toBe(onDb)
    const filed = await store.fileThreadMessage(NODE, { text: 'Turn the compost before the frost', via: 'chat', at: T0 })
    const other = await store.fileThreadMessage(NODE, { text: 'Order the orchard netting', via: 'chat', at: T0 })
    const id = filed.thread.id
    const before = (await store.readThreads(NODE)).threads.find((t) => t.id === id)!

    await store.noteThreadsEndedTold(NODE, new Map([[id, { end: END, at: TOLD, pending: true }]]))
    let read = (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
    expect(read.endedTold).toEqual({ end: END, at: TOLD, pending: true })
    expect(read.updatedAt).toBe(before.updatedAt)
    expect({ ...read, endedTold: undefined }).toEqual({ ...before, endedTold: undefined })
    // Only the thread named is marked.
    expect((await store.readThreads(NODE)).threads.find((t) => t.id === other.thread.id)!.endedTold).toBeUndefined()

    // Confirmed after the send: the same mark without pending.
    await store.noteThreadsEndedTold(NODE, new Map([[id, { end: END, at: TOLD }]]))
    read = (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
    expect(read.endedTold).toEqual({ end: END, at: TOLD })
    expect(read.updatedAt).toBe(before.updatedAt)

    // The overdue clock's own mark and a write of the node leave it where it is.
    await store.noteThreadsRechecked(NODE, new Map([[id, { since: T0, at: TOLD, why: 'reply' as const }]]))
    await store.patchThread(NODE, id, { title: 'Compost', state: 'answered', reply: 'Turned on Tuesday; it is covered for the frost.' }, 'agent')
    read = (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
    expect(read.endedTold).toEqual({ end: END, at: TOLD })
    expect(read.recheck).toMatchObject({ since: T0, why: 'reply' })
    expect(read.state).toBe('answered')

    // No mark, nothing written.
    await store.noteThreadsEndedTold(NODE, new Map())
    expect((await store.readThreads(NODE)).threads.find((t) => t.id === id)!.endedTold).toEqual({ end: END, at: TOLD })
  })

  it('a field this version does not know survives a write and a read', async () => {
    const filed = await store.fileThreadMessage(NODE, { text: 'Mulch the raspberry rows', via: 'chat', at: T0 })
    const id = filed.thread.id
    await store.writeThreadsFor(NODE, (cur) => ({
      file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, laterField: { since: END, rows: 3 } } as typeof t : t)) }, out: undefined,
    }))
    await store.noteThreadsEndedTold(NODE, new Map([[id, { end: END, at: TOLD }]]))
    const read = (await store.readThreads(NODE)).threads.find((t) => t.id === id)! as unknown as Record<string, unknown>
    expect(read.laterField).toEqual({ since: END, rows: 3 })
    expect(read.endedTold).toEqual({ end: END, at: TOLD })
    if (onDb) {
      // The database's file written back for sync holds both.
      await flushThreadsExports()
      const onDisk = JSON.parse(fs.readFileSync(path.join(WALNUT_HOME, 'org', 'threads', `${NODE}.json`), 'utf8')) as { threads: Array<Record<string, unknown>> }
      const row = onDisk.threads.find((t) => t.id === id)!
      expect(row.laterField).toEqual({ since: END, rows: 3 })
      expect(row.endedTold).toEqual({ end: END, at: TOLD })
    }
  })
})
