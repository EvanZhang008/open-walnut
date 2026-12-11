/**
 * His follow-up on a matter an open thread holds joins that thread (experiment threads_followup_joins,
 * src/core/org/thread-followup-joins.ts), on a real threads store, each door that would hang his
 * message's thread under an open one: the session's branch_of (a card line's under= takes the same
 * write) in the turn answering him, the turn end's judge reading BRANCH, and Walnut's own read of a
 * new thread. A separate piece of work the session names, and a parent waiting on his decision, still
 * branch; with the switch off every door is as before. Invented garden data.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-followup-joins'))

import { WALNUT_HOME } from '../../../src/constants.js'
import '../../../src/core/config-manager.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { emptyThreads, fileMessage, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { patchThread, readThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setThreadsLayers } from '../../../src/core/org/thread-layers-switch.js'
import { settleForNow } from '../../../src/core/org/thread-for-now.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { fileUnderOpen, resetLayersAutoForTests } from '../../../src/core/org/thread-layers-auto.js'
import { FOLLOW_UP_JOINED_LOG, followUpJoinTarget, forgetHeldJoins, followUpThread } from '../../../src/core/org/thread-followup-joins.js'
import { log } from '../../../src/logging/index.js'

const SID = 'sess-garden-followup'
const T0 = Date.parse('2026-12-10T09:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const turn = { sid: SID, after: at(30), upTo: at(50) }
let n = 0
let switches: Record<string, boolean> = {}

/** A node with his answered thread on the hedge, and his follow-up that opened a thread this turn (minute 40). `hedge` patches the hedge thread. */
async function node(hedge: Partial<OrgThread> = {}): Promise<{ taskId: string; hedge: string; fresh: string }> {
  n += 1
  const taskId = `garden-followup-${n}`
  const one = fileMessage(emptyThreads(taskId), { text: 'When should the beech hedge be trimmed?', via: 'chat', sid: SID, at: at(0) })
  const f1: ThreadsFile = { ...one.file, threads: one.file.threads.map((t) => ({ ...t, state: 'answered' as const, forNow: undefined, ...hedge })) }
  const two = fileMessage(f1, { text: 'And how low can the beech go in spring?', via: 'chat', sid: SID, at: at(40) })
  expect(two.thread.forNow).toBe(at(40))
  await writeThreadsFor(taskId, () => ({ file: two.file, out: undefined }))
  return { taskId, hedge: one.thread.id, fresh: two.thread.id }
}
const threadOf = async (taskId: string, id: string): Promise<OrgThread> => (await readThreads(taskId)).threads.find((t) => t.id === id)!
const joinedRows = (taskId: string) => vi.mocked(log.task.info).mock.calls.filter(([m, d]) => m === FOLLOW_UP_JOINED_LOG && (d as { taskId?: string }).taskId === taskId).map(([, d]) => d as Record<string, unknown>)
const line = (id: string, under: string) => `The beech takes a hard cut to a foot in early spring.\n\n<walnut-card thread="${id}" state="answered" title="Beech height" under="${under}"/>`
const BY = (taskId: string) => `task:${taskId}` as const

beforeAll(async () => {
  closeThreadsDb(); await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  setOneMatter(true); setReplyTag(true); setThreadsLayers(true)
  setExperimentConfigReader(async () => ({ experimental: switches }))
  vi.spyOn(log.task, 'info')
})
beforeEach(() => { switches = { threads_layers: true, threads_followup_joins: true, threads_layers_auto: true } })
afterEach(() => { vi.mocked(log.task.info).mockClear(); forgetHeldJoins(); setAuditReadOverride('join', null); setAuditReadOverride('file', null); resetLayersAutoForTests() })
afterAll(async () => { setOneMatter(false); setReplyTag(false); setThreadsLayers(false); vi.restoreAllMocks(); _resetThreadsBackendForTesting(undefined); closeThreadsDb(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe('which threads join (pure)', () => {
  it('his message thread under an open thread he may join: that thread; a decision, a named parent, a node\'s own thread or one with sub-threads: none', async () => {
    const { taskId, hedge, fresh } = await node()
    const file = await readThreads(taskId)
    expect(followUpJoinTarget(file, fresh, hedge)?.id).toBe(hedge)
    expect(followUpJoinTarget(file, fresh, 'tp-hedgework')).toBeNull()
    const decision = { ...file, threads: file.threads.map((t) => (t.id === hedge ? { ...t, state: 'needs' as const, options: ['Trim in May', 'Trim in August'] } : t)) }
    expect(followUpJoinTarget(decision, fresh, hedge)).toBeNull()
    const opened = { ...file, threads: file.threads.map((t) => (t.id === fresh ? { ...t, opener: { text: 'Mulch plan', at: at(40), by: BY(taskId) } } : t)) } as ThreadsFile
    expect(followUpThread(opened, opened.threads.find((t) => t.id === fresh))).toBe(false)
    const parent = { ...file, threads: [...file.threads, { ...file.threads.find((t) => t.id === hedge)!, id: 'th-0a1b2c3d4e5f', branchOf: { id: fresh, by: BY(taskId), at: at(41), via: 'said' as const } }] }
    expect(followUpJoinTarget(parent, fresh, hedge)).toBeNull()
  })
})

describe('door 1: the session\'s branch in the turn answering him', () => {
  it('a box-less follow-up the session put under the hedge thread joins it at the turn end: one card, his words on it', async () => {
    const { taskId, hedge, fresh } = await node()
    await patchThread(taskId, fresh, { branch_of: hedge }, BY(taskId))
    // Held: nothing of the branch is written before the turn end, the mark stays for it.
    const heldNow = await threadOf(taskId, fresh)
    expect(heldNow.branchOf).toBeUndefined()
    expect(heldNow.forNow).toBe(at(40))
    await settleForNow({ taskId, sessionId: SID, reply: line(fresh, hedge), stopRan: true, after: at(30), turn, judge: true })
    expect((await threadOf(taskId, fresh)).mergedInto?.id).toBe(hedge)
    const kept = await threadOf(taskId, hedge)
    expect(kept.messages.map((m) => m.id)).toContain(heldNow.messages[0]!.id)
    expect(joinedRows(taskId)).toEqual([expect.objectContaining({ threadId: fresh, into: hedge, door: 'session' })])
  })

  it('a separate piece of work the session names still branches', async () => {
    const { taskId, hedge, fresh } = await node()
    await patchThread(taskId, fresh, { branch_of: hedge, separate_reason: 'ordering new beech whips for the gap' }, BY(taskId))
    const t = await threadOf(taskId, fresh)
    expect(t.branchOf).toMatchObject({ id: hedge, via: 'said' })
    expect(t.mergedInto).toBeUndefined()
    expect(joinedRows(taskId)).toEqual([])
  })

  it('under a thread waiting on his decision it branches (a join would read his words as his answer)', async () => {
    const { taskId, hedge, fresh } = await node({ state: 'needs', options: ['Trim in May', 'Trim in August'], ask: 'When do we trim?' } as Partial<OrgThread>)
    await patchThread(taskId, fresh, { branch_of: hedge }, BY(taskId))
    expect((await threadOf(taskId, fresh)).branchOf?.id).toBe(hedge)
    expect(joinedRows(taskId)).toEqual([])
  })

  it('switch off: the branch is written at once, as before', async () => {
    switches = { threads_layers: true, threads_followup_joins: false }
    const { taskId, hedge, fresh } = await node()
    await patchThread(taskId, fresh, { branch_of: hedge }, BY(taskId))
    const t = await threadOf(taskId, fresh)
    expect(t.branchOf?.id).toBe(hedge)
    expect(t.forNow).toBeUndefined()
    await settleForNow({ taskId, sessionId: SID, reply: line(fresh, hedge), stopRan: true, after: at(30), turn, judge: true })
    expect((await threadOf(taskId, fresh)).mergedInto).toBeUndefined()
    expect(joinedRows(taskId)).toEqual([])
  })
})

describe('door 2: the turn end\'s judge reading BRANCH', () => {
  const plain = (id: string) => `A foot above the ground.\n\n<walnut-card thread="${id}" state="answered" title="Beech height"/>`
  it('on: another question of the hedge thread\'s matter joins it; off: it stays its own card', async () => {
    setAuditReadOverride('join', async () => '1. BRANCH: another question of the hedge work')
    const on = await node()
    await settleForNow({ taskId: on.taskId, sessionId: SID, reply: plain(on.fresh), stopRan: true, after: at(30), turn, judge: true })
    await vi.waitFor(async () => expect((await threadOf(on.taskId, on.fresh)).mergedInto?.id).toBe(on.hedge))
    expect(joinedRows(on.taskId)).toEqual([expect.objectContaining({ door: 'judge' })])

    switches = { threads_layers: true, threads_followup_joins: false }
    const off = await node()
    await settleForNow({ taskId: off.taskId, sessionId: SID, reply: plain(off.fresh), stopRan: true, after: at(30), turn, judge: true })
    await vi.waitFor(async () => expect((await threadOf(off.taskId, off.fresh)).forNow).toBeUndefined())
    expect((await threadOf(off.taskId, off.fresh)).mergedInto).toBeUndefined()
    expect(joinedRows(off.taskId)).toEqual([])
  })
})

describe('door 3: Walnut\'s own read of a new thread', () => {
  /** His follow-up's thread placed by its turn (mark gone), read by Walnut against the hedge thread. */
  async function placed(): Promise<{ taskId: string; hedge: string; fresh: string }> {
    const x = await node()
    await writeThreadsFor(x.taskId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => ({ ...t, forNow: undefined })) }, out: undefined }))
    setAuditReadOverride('file', async () => '{"under":1,"why":"a question of the hedge work"}')
    return x
  }
  it('on: his message\'s thread joins the thread it was read under; off: it hangs under it, as before', async () => {
    const on = await placed()
    expect(await fileUnderOpen(on.taskId, on.fresh)).toBe('placed')
    expect((await threadOf(on.taskId, on.fresh)).mergedInto?.id).toBe(on.hedge)
    expect(joinedRows(on.taskId)).toEqual([expect.objectContaining({ door: 'walnut', writer: 'agent' })])

    switches = { threads_layers: true, threads_layers_auto: true, threads_followup_joins: false }
    const off = await placed()
    expect(await fileUnderOpen(off.taskId, off.fresh)).toBe('placed')
    const t = await threadOf(off.taskId, off.fresh)
    expect(t.branchOf).toMatchObject({ id: off.hedge, via: 'walnut' })
    expect(t.mergedInto).toBeUndefined()
  })
})
