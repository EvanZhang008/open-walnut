/**
 * The leader's privacy (host-private.ts hostPrivacyNow) is worked out once per change of the task
 * and session stores: every host slice and copy round asks, and a read that walks every task and
 * session each time costs too much CPU when many rounds run after a restart. A change of either
 * store, a kept flag set or cleared, a new session of a kept task, is read at once.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-privacy-memo', { CLOUD_MODE: false }))

import { WALNUT_HOME } from '../../../src/constants.js'
import { addTask, setTaskSyncHold, taskStoreForReplica } from '../../../src/core/task-manager.js'
import { createSessionRecord } from '../../../src/core/session-tracker.js'
import { hostPrivacyNow, _resetHostPrivacyMemoForTesting } from '../../../src/core/replication/host-private.js'

const HOLD = { target: 'acme', state: 'chosen' as const, at: '2026-01-01T00:00:00.000Z' }

beforeEach(() => {
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  _resetHostPrivacyMemoForTesting()
})

describe('hostPrivacyNow follows the stores', () => {
  it('reads the same answer until a store changes, and each caller gets its own derived', async () => {
    const kept = (await addTask({ title: 'Seed list notes', project: 'Work' })).task
    const open = (await addTask({ title: 'Open worker', project: 'Work' })).task
    expect((await hostPrivacyNow()).tasks.size).toBe(0)

    await setTaskSyncHold(kept.id, HOLD)
    const a = await hostPrivacyNow()
    expect([...a.tasks]).toEqual([kept.id])
    const b = await hostPrivacyNow()
    expect(b.tasks).toBe(a.tasks)
    expect(b.derived).not.toBe(a.derived)

    const sid = randomUUID()
    await createSessionRecord(sid, kept.id, 'Work', WALNUT_HOME)
    expect((await hostPrivacyNow()).sessions.has(sid)).toBe(true)

    const child = (await addTask({ title: 'Seed list follow-up', project: 'Work', parent_task_id: kept.id })).task
    expect((await hostPrivacyNow()).tasks.has(child.id)).toBe(true)
    expect((await hostPrivacyNow()).tasks.has(open.id)).toBe(false)

    // Released, the task leaves the kept set at once (its subtask, made under a kept task, keeps
    // its own hold), the same as a fresh read says.
    await setTaskSyncHold(kept.id, null)
    const memoed = [...(await hostPrivacyNow()).tasks]
    _resetHostPrivacyMemoForTesting()
    expect(memoed).not.toContain(kept.id)
    expect(memoed).toEqual([...(await hostPrivacyNow()).tasks])
  })
})

describe('hostPrivacyNow(rows), the replica round\'s form', () => {
  // Every task replica round asks with its own copy of the list, so the memo compares the row objects.
  it('the same row objects give the same answer; a changed row, a new session or a released hold is read at once', async () => {
    const kept = (await addTask({ title: 'Seed list notes', project: 'Work' })).task
    await addTask({ title: 'Open worker', project: 'Work' })
    await setTaskSyncHold(kept.id, HOLD)
    const rows = async () => [...(await taskStoreForReplica()).tasks]
    const a = await hostPrivacyNow(await rows())
    const b = await hostPrivacyNow(await rows())
    expect([...a.tasks]).toEqual([kept.id])
    expect(b.tasks).toBe(a.tasks) // worked out once for the same rows
    expect(b.derived).not.toBe(a.derived)

    const sid = randomUUID()
    await createSessionRecord(sid, kept.id, 'Work', WALNUT_HOME)
    expect((await hostPrivacyNow(await rows())).sessions.has(sid)).toBe(true)

    const child = (await addTask({ title: 'Seed list follow-up', project: 'Work', parent_task_id: kept.id })).task
    expect((await hostPrivacyNow(await rows())).tasks.has(child.id)).toBe(true)

    await setTaskSyncHold(kept.id, null)
    await setTaskSyncHold(child.id, null)
    // Nothing kept now: no answer from before stands.
    expect((await hostPrivacyNow(await rows())).tasks.size).toBe(0)
  })
})
