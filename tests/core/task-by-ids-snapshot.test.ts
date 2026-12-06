/**
 * listTasksByIds reads the cached snapshot, as getTask does. 2026-12-06, the Mac's server: its
 * `SELECT * FROM tasks WHERE id IN (...)` decoded each asked row's whole text and JSON again, about
 * 2 MB a call, 180 MB in a few minutes (the sqlite caller note's largest reader after a boot).
 * Guard: with the snapshot warm a lookup runs no statement, hands out copies, and sees a write at once.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants())

import { addTask, getTask, listTasks, listTasksByIds, updateTask, _resetForTesting, _storeStatsForTesting } from '../../src/core/task-manager.js'
import { closeDb, getDb } from '../../src/core/task-db.js'
import { closeDb as closeSessionDb } from '../../src/core/session-db.js'
import { WALNUT_HOME } from '../../src/constants.js'

beforeEach(async () => {
  closeDb()
  closeSessionDb()
  _resetForTesting()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

afterEach(async () => {
  vi.restoreAllMocks()
  closeDb()
  closeSessionDb()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('listTasksByIds off the snapshot', () => {
  it('runs no statement with the snapshot warm, hands out copies, and sees a write at once', async () => {
    const { task: a } = await addTask({ title: 'Marina page' })
    const { task: b } = await addTask({ title: 'Acme report' })
    await listTasks() // warm
    const db = getDb()!
    const prepare = vi.spyOn(db, 'prepare')
    const scans = _storeStatsForTesting().fullScans
    const got = await listTasksByIds([b.id, a.id, b.id, 'missing-id'])
    expect(got.map((t) => t.title)).toEqual(['Acme report', 'Marina page'])
    expect(prepare.mock.calls.filter(([sql]) => /FROM tasks WHERE id IN/.test(String(sql)))).toEqual([])
    // Nor a reread of the whole table behind it.
    expect(_storeStatsForTesting().fullScans).toBe(scans)
    // A copy: changing it leaves the stored task as it was.
    got[0]!.title = 'changed by a caller'
    expect((await getTask(b.id)).title).toBe('Acme report')
    await updateTask(a.id, { title: 'Marina page v2' })
    expect((await listTasksByIds([a.id]))[0]!.title).toBe('Marina page v2')
  })
})
