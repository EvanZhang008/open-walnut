/**
 * The audit trail of a session rename or delete (src/core/session-audit.ts, session-tracker.ts):
 * a line only for what committed, queued the moment the operation returns, one append for a
 * delete of many rows, its lines in the delete's order, the operations' lines in their commit
 * order, a failed append tried once more, and the lines still waiting written at the process's exit.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-session-audit-trail'))

import { WALNUT_HOME } from '../../src/constants.js'
import { closeDb, getDb } from '../../src/core/session-db.js'
import { log } from '../../src/logging/index.js'
import { auditSessionRecords, sessionAuditsSettled, type SessionAuditEvent } from '../../src/core/session-audit.js'
import {
  createSessionRecord, deleteSessionRecords, getSessionByClaudeId, renameSessionId, _resetSessionTrackerForTesting,
} from '../../src/core/session-tracker.js'

const AUDIT = path.join(WALNUT_HOME as string, 'session-audit.jsonl')
/** The child's Walnut API: a port nothing listens on (tests/AGENTS.md: a spawned child names its server). */
const NO_SERVER = 'http://127.0.0.1:9'

/** A spy on fsp.appendFile that lets every call through; its audit calls only (another append on the path is not counted). */
function spyAuditAppends(): { calls: () => string[] } {
  const append = vi.spyOn(fsp, 'appendFile')
  return { calls: () => append.mock.calls.filter((c) => String(c[0]) === AUDIT).map((c) => String(c[1])) }
}

const del = (sessionId: string): SessionAuditEvent => ({ op: 'delete', sessionId, reason: 'trail-unit' })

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
    const append = spyAuditAppends()
    await renameSessionId('trail-old-0002', 'trail-new-0002')
    expect(append.calls()).toHaveLength(1)
    expect(append.calls()[0]).toContain('"renamedTo":"trail-new-0002"')
    expect((await auditLines()).map((l) => [l.op, l.sessionId, l.renamedTo])).toEqual([['rename', 'trail-old-0002', 'trail-new-0002']])
  })

  it("a delete of many rows writes its lines in one append, in the delete's order", async () => {
    const ids = ['trail-del-c', 'trail-del-a', 'trail-del-b']
    for (const id of ids) await createSessionRecord(id, `task-${id}`, 'proj', '/cwd', { title: id })
    const append = spyAuditAppends()
    expect(await deleteSessionRecords(new Set(ids), 'trail-test')).toBe(3)
    await sessionAuditsSettled()
    expect(append.calls()).toHaveLength(1)
    expect((await auditLines()).map((l) => [l.op, l.sessionId, l.reason, l.record.title])).toEqual(ids.map((id) => ['delete', id, 'trail-test', id]))
  })

  it('a delete of B and a rename of A onto B, queued back to back: the file says the delete first, as they committed', async () => {
    await createSessionRecord('trail-a', 'task-a', 'proj', '/cwd', { title: 'A' })
    await createSessionRecord('trail-b', 'task-b', 'proj', '/cwd', { title: 'B' })
    const append = spyAuditAppends()
    // Neither awaited before the other is asked for: the write lock runs them in this order, and B
    // is free for the rename once the delete committed.
    const deleted = deleteSessionRecords(new Set(['trail-b']), 'trail-order')
    const renamed = renameSessionId('trail-a', 'trail-b')
    expect(await deleted).toBe(1)
    expect((await renamed)?.title).toBe('A')
    await sessionAuditsSettled()
    // The appends start in commit order too, not only land in it.
    expect(append.calls().map((text) => JSON.parse(text.split('\n')[0]!).op)).toEqual(['delete', 'rename'])
    expect((await auditLines()).map((l) => [l.op, l.sessionId, l.renamedTo ?? null, l.record.title]))
      .toEqual([['delete', 'trail-b', null, 'B'], ['rename', 'trail-a', 'trail-b', 'A']])
  })

  it('appends one batch at a time, in the order asked: a later one waits for the earlier append', async () => {
    let open = (): void => {}
    const gate = new Promise<void>((resolve) => { open = resolve })
    const appendFile = fsp.appendFile
    const started: string[] = []
    vi.spyOn(fsp, 'appendFile').mockImplementation(async (...args: Parameters<typeof appendFile>) => {
      if (String(args[0]) === AUDIT) {
        started.push(String(args[1]))
        if (started.length === 1) await gate
      }
      return appendFile(...args)
    })
    const first = auditSessionRecords([del('trail-first')])
    const second = auditSessionRecords([del('trail-second')])
    // An append starts when it is asked for, or not until the one before it ended: only the first has.
    expect(started).toHaveLength(1)
    await Promise.resolve()
    expect(started).toHaveLength(1)
    open()
    await Promise.all([first, second])
    expect(started).toHaveLength(2)
    expect((await auditLines()).map((l) => l.sessionId)).toEqual(['trail-first', 'trail-second'])
  })

  it('a line that cannot be serialized is logged and left out, the others of its batch written', async () => {
    const warn = vi.spyOn(log.session, 'warn')
    // A bigint: JSON.stringify refuses it.
    const bad = { op: 'delete', sessionId: 'trail-bad', reason: 'trail-unit', record: { title: 1n } } as unknown as SessionAuditEvent
    await auditSessionRecords([del('trail-ok-1'), bad, del('trail-ok-2')])
    expect((await auditLines()).map((l) => l.sessionId)).toEqual(['trail-ok-1', 'trail-ok-2'])
    expect(warn).toHaveBeenCalledWith('session audit line not written', expect.objectContaining({ op: 'delete', sessionId: 'trail-bad' }))
  })

  it('a failed append is tried once more, and its lines are written', async () => {
    const appendFile = fsp.appendFile
    let failures = 1
    const append = vi.spyOn(fsp, 'appendFile').mockImplementation(async (...args: Parameters<typeof appendFile>) => {
      if (String(args[0]) === AUDIT && failures-- > 0) throw new Error('EIO: i/o error, write')
      return appendFile(...args)
    })
    await auditSessionRecords([del('trail-retry')])
    expect(append.mock.calls.filter((c) => String(c[0]) === AUDIT)).toHaveLength(2)
    expect((await auditLines()).map((l) => l.sessionId)).toEqual(['trail-retry'])
  })

  it('an append that fails twice warns with the count of its lines and every id, a hundred to a warning', async () => {
    vi.spyOn(fsp, 'appendFile').mockRejectedValue(new Error('ENOSPC: no space left on device, write'))
    const warn = vi.spyOn(log.session, 'warn')
    const ids = Array.from({ length: 250 }, (_, i) => `trail-full-${i}`)
    await auditSessionRecords(ids.map(del))
    const failed = warn.mock.calls.filter((c) => c[0] === 'session audit append failed').map((c) => c[1] as { lines: number; sessionIds: string[]; error: string })
    expect(failed.map((f) => f.lines)).toEqual([250, 250, 250])
    expect(failed.flatMap((f) => f.sessionIds)).toEqual(ids)
    expect(failed[0]!.error).toContain('ENOSPC')
  })

  it('a process that exits with lines not on disk writes them at its exit, the bail\'s exit(1) too', async () => {
    const root = path.resolve(import.meta.dirname, '../..')
    for (const code of [0, 1]) {
      // Asked for, then the process ends before any append could finish: one in flight, one queued.
      const child = spawnSync(process.execPath, ['-e', `
        const audit = await import(${JSON.stringify(path.join(root, 'src/core/session-audit.ts'))})
        void audit.auditSessionRecords([{ op: 'delete', sessionId: 'exit-${code}-a', reason: 'exit-test' }])
        void audit.auditSessionRecords([{ op: 'rename', sessionId: 'exit-${code}-b', renamedTo: 'exit-${code}-c', reason: 'exit-test' }])
        process.exit(${code})
      `], { env: { ...process.env, OPEN_WALNUT_HOME: WALNUT_HOME, NODE_ENV: 'test', OPEN_WALNUT_API_URL: NO_SERVER }, encoding: 'utf8', timeout: 25_000 })
      expect(child.status, child.stderr).toBe(code)
    }
    // The batch whose append was in flight may be there twice: each line is there, in order.
    const ids = (await auditLines()).map((l) => l.sessionId).filter((id, i, all) => all.indexOf(id) === i)
    expect(ids).toEqual(['exit-0-a', 'exit-0-b', 'exit-1-a', 'exit-1-b'])
  })
})
