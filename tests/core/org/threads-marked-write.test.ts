/**
 * A write that only puts a turn's marks on threads (src/core/org/turn-wrote.ts markTurnLines) is
 * told with the quiet kind of `org-threads:changed` (src/lib/threads-change.ts THREADS_MARKED), and
 * reaches only the listeners that read a mark: the reply-thread index (it keeps the node's marks) and
 * the session's open chat (useTurnWroteRefresh). Every other listener skips it through marksOnly, and
 * the search index is not told (it reads no mark). Which reader hears which kind, from the source:
 * tests/core/org/org-threads-changed-readers-guard.test.ts.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-threads-marked-write'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { markTurnLines, turnThreadsOn, writtenByTurn } from '../../../src/core/org/turn-wrote.js'
import { onThreadsWritten } from '../../../src/core/org/threads-written.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { marksOnly, THREADS_MARKED } from '../../../src/lib/threads-change.js'

describe('marksOnly', () => {
  it('is the quiet kind and nothing else', () => {
    expect(marksOnly({ taskId: 't', kind: THREADS_MARKED, wroteBy: 's' })).toBe(true)
    for (const kind of ['filed', 'opened', 'updated', 'merged', 'split', 'answered', 'swept', 'moved', 'below', 'cards-read']) expect(marksOnly({ taskId: 't', kind }), kind).toBe(false)
    expect([marksOnly(null), marksOnly(undefined), marksOnly({})]).toEqual([false, false, false])
  })
})

describe('a mark-only write through the real store', () => {
  let NODE = 'node-marked'
  let n = 0
  const events: Array<{ taskId?: string; kind?: string; wroteBy?: string }> = []
  const written: string[] = []
  const offWritten = onThreadsWritten((node) => written.push(node))
  bus.subscribe('test-threads-marked', (e) => { events.push(e.data as { taskId?: string; kind?: string }) }, { global: true, interest: [EventNames.ORG_THREADS_CHANGED] })

  beforeEach(async () => {
    NODE = `node-marked-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { reply_turn_threads: true } })
    expect(await turnThreadsOn()).toBe(true)
  })

  afterAll(async () => {
    offWritten()
    bus.unsubscribe('test-threads-marked')
    _resetThreadsBackendForTesting(undefined)
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  })

  it('is told once as the quiet kind with its session, and the search index is not told', async () => {
    const id = (await store.fileThreadMessage(NODE, { text: 'when does the compost get turned?', via: 'chat', at: new Date().toISOString() })).thread.id
    events.length = 0
    written.length = 0
    const marked = await writtenByTurn({ sid: 'sid-compost', at: new Date().toISOString(), row: 'msg-compost-1' }, () => markTurnLines(NODE, [id]))
    expect(marked).toEqual([id])
    expect((await store.readThreads(NODE)).threads.find((t) => t.id === id)?.turnWrites?.map((w) => w.row)).toEqual(['msg-compost-1'])
    expect(events.filter((e) => e.taskId === NODE)).toEqual([{ taskId: NODE, kind: THREADS_MARKED, threadId: id, wroteBy: 'sid-compost' }])
    expect(written.filter((t) => t === NODE)).toEqual([])
    // A write that changes his card is told as before, and reaches the index.
    await store.patchThread(NODE, id, { reply: 'Every two weeks in summer.', state: 'answered' }, 'agent')
    expect(events.filter((e) => e.taskId === NODE).map((e) => e.kind)).toEqual([THREADS_MARKED, 'updated'])
    expect(written.filter((t) => t === NODE)).toEqual([NODE])
  })
})
