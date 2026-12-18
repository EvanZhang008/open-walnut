/**
 * The audit trail of a session rename or delete (src/core/session-audit.ts, session-tracker.ts):
 * a line only for what committed, queued the moment the operation returns, and one append for a
 * delete of many rows, its lines in the delete's order.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-session-audit-trail'))

import { WALNUT_HOME } from '../../src/constants.js'
import { closeDb, getDb } from '../../src/core/session-db.js'
import {
  createSessionRecord, deleteSessionRecords, getSessionByClaudeId, renameSessionId, sessionAuditsSettled, _resetSessionTrackerForTesting,
} from '../../src/core/session-tracker.js'

const AUDIT = path.join(WALNUT_HOME as string, 'session-audit.jsonl')

async function auditLines(): Promise<Array<Record<string, any>>> {
  await sessionAuditsSettled()
  const text = await fsp.readFile(AUDIT, 'utf-8').catch(() => '')
  return text.trim() ? text.trim().split('\n').map((l) => JSON.parse(l)) : []
}

beforeEach(async () => {
  closeDb()
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME as string, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME as string, { recursive: true })
})
afterEach(async () => {
  vi.restoreAllMocks()
  await sessionAuditsSettled()
  closeDb()
  _resetSessionTrackerForTesting()
})

describe('the session audit trail', () => {
  it('a rename whose COMMIT fails leaves the row where it was and writes no rename line', async () => {
    await createSessionRecord('trail-old-0001', 'task-t', 'proj', '/cwd', { title: 'Stays' })
    const db = getDb()!
    const exec = db.exec.bind(db)
    // The disk refuses the commit (full, an I/O error): the transaction rolls back.
    vi.spyOn(db, 'exec').mockImplementation(((sql: string) => {
      if (sql === 'COMMIT') throw new Error('disk I/O error')
      return exec(sql)
    }) as typeof db.exec)
    await expect(renameSessionId('trail-old-0001', 'trail-new-0001')).rejects.toThrow('disk I/O error')
    vi.restoreAllMocks()
    expect((await getSessionByClaudeId('trail-old-0001'))?.title).toBe('Stays')
    expect(await getSessionByClaudeId('trail-new-0001')).toBeNull()
    expect((await auditLines()).filter((l) => l.op === 'rename')).toEqual([])
  })

  it("a rename's line is on its way when the rename returns (no module to load first)", async () => {
    await createSessionRecord('trail-old-0002', 'task-t', 'proj', '/cwd', { title: 'Moves' })
    const append = vi.spyOn(fsp, 'appendFile')
    await renameSessionId('trail-old-0002', 'trail-new-0002')
    expect(append).toHaveBeenCalledTimes(1)
    expect(String(append.mock.calls[0]![1])).toContain('"renamedTo":"trail-new-0002"')
    expect((await auditLines()).map((l) => [l.op, l.sessionId, l.renamedTo])).toEqual([['rename', 'trail-old-0002', 'trail-new-0002']])
  })

  it("a delete of many rows writes its lines in one append, in the delete's order", async () => {
    const ids = ['trail-del-c', 'trail-del-a', 'trail-del-b']
    for (const id of ids) await createSessionRecord(id, `task-${id}`, 'proj', '/cwd', { title: id })
    const append = vi.spyOn(fsp, 'appendFile')
    expect(await deleteSessionRecords(new Set(ids), 'trail-test')).toBe(3)
    await sessionAuditsSettled()
    expect(append).toHaveBeenCalledTimes(1)
    expect((await auditLines()).map((l) => [l.op, l.sessionId, l.reason, l.record.title])).toEqual(ids.map((id) => ['delete', id, 'trail-test', id]))
  })
})
