/**
 * A closed thread never takes his reply on its way with it (src/core/org/threads-model.ts
 * holdsHisWords). 2026-12-02 audit: his reply waits pending while its task has no session; when the
 * thread closed meanwhile (his own Acknowledge on another device, the task closing it after it read
 * him whole), the week's sweep, the 200-closed cap and the database's read past a week took the
 * thread, and his words with it, before they ever went.
 *
 * Pinned on both backends: a closed thread holding his open reply is read and kept past its week and
 * through the sweep; once his words went, the next sweep takes it as any other. An agent's reply
 * holds nothing. And a move leaves no open delivery on the copy behind (threads-model.ts leftBehind).
 *
 * Real: the threads store on the JSON files and on the database. Faked: the clock.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-reply-kept-closed'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { _setThreadsExportEveryForTesting } from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'
import { CLOSED_KEPT, holdsHisWords, moveThreadOut, sweepClosed, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'

const NODE = 'node-kept-closed'
const T0 = Date.parse('2026-11-20T08:00:00.000Z')
const DAY = 24 * 3600_000

beforeEach(async () => {
  vi.useRealTimers()
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  _setThreadsExportEveryForTesting(0)
})

afterAll(async () => {
  vi.useRealTimers()
  _resetThreadsBackendForTesting(undefined)
  _setThreadsExportEveryForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['the JSON files', false], ['the database', true]] as const)('a closed thread with his reply on its way, on %s', (_name, onDb) => {
  it('is kept past its week until his words went, then swept; an agent\'s reply keeps nothing', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    _resetThreadsBackendForTesting(onDb)
    expect(await useThreadsDb()).toBe(onDb)
    const at = () => new Date().toISOString()
    const his = await store.fileThreadMessage(NODE, { text: 'Cover the seedlings tonight', via: 'follow-up', at: at(), key: 'k-his', delivery: { state: 'pending', at: at() } })
    const agents = await store.fileThreadMessage(NODE, { text: 'A note from another task', via: 'follow-up', at: at(), key: 'k-agent', delivery: { state: 'pending', at: at(), by: 'agent' } })
    await store.patchThread(NODE, his.thread.id, { close: 'dropped' }, 'human')
    await store.patchThread(NODE, agents.thread.id, { close: 'dropped' }, 'human')

    vi.setSystemTime(T0 + 9 * DAY)
    const ids = async () => (await store.readThreads(NODE)).threads.map((t) => t.id)
    expect(await ids()).toContain(his.thread.id)
    await store.sweepClosedThreads(Date.now())
    expect(await ids()).toContain(his.thread.id)
    expect(await ids()).not.toContain(agents.thread.id)

    // His words went: the next sweep takes the thread like any closed one past its week.
    await store.updateReplyDeliveries(NODE, (_t, m) => (m.id === his.message.id ? { ...m.delivery!, state: 'delivered', at: at() } : undefined))
    await store.sweepClosedThreads(Date.now())
    expect(await ids()).not.toContain(his.thread.id)
  })
})

describe('the model', () => {
  const at = '2026-11-20T08:00:00.000Z'
  const thread = (i: number, delivery?: OrgThread['messages'][number]['delivery']): OrgThread => ({
    id: `th-${String(i).padStart(12, '0')}`, title: `Bed ${i}`, state: 'answered', createdAt: at, updatedAt: at, by: 'human',
    closed: { how: 'acked', at, by: 'human' },
    messages: [{ id: `tm-${String(i).padStart(12, '0')}`, at, text: `Water bed ${i}`, via: 'follow-up', ...(delivery ? { delivery } : {}) }],
  })

  it('the cap on closed threads never takes one holding his reply on its way', () => {
    const file: ThreadsFile = { version: 1, taskId: NODE, threads: [thread(0, { state: 'claimed', at, queued: 'qm-reply-x' }), ...Array.from({ length: CLOSED_KEPT + 5 }, (_, i) => thread(i + 1))] }
    expect(holdsHisWords(file.threads[0]!)).toBe(true)
    const swept = sweepClosed(file, at)
    expect(swept.file.threads.map((t) => t.id)).toContain(file.threads[0]!.id)
    expect(swept.dropped).toBe(5)
  })

  it('the copy a move leaves behind carries no reply on its way: it goes from the node that owns it now', () => {
    const open: OrgThread = { ...thread(1, { state: 'pending', at }), closed: undefined, state: 'working' }
    const done: OrgThread = { ...thread(2, { state: 'delivered', at }), closed: undefined, state: 'working' }
    const file: ThreadsFile = { version: 1, taskId: NODE, threads: [open, done] }
    const a = moveThreadOut(file, open.id, { task: 'node-b', title: 'B' }, 'human', at)
    expect(a.thread.messages[0]!.delivery?.state).toBe('pending')
    const behind = a.file.threads.find((t) => t.id === open.id)!
    expect(behind.movedTo?.task).toBe('node-b')
    expect(behind.messages[0]!.delivery).toBeUndefined()
    const b = moveThreadOut(file, done.id, { task: 'node-b', title: 'B' }, 'human', at)
    expect(b.file.threads.find((t) => t.id === done.id)!.messages[0]!.delivery?.state).toBe('delivered')
  })
})
