/**
 * The reads of recently ended sessions find them by time, never by status
 * (session-tracker.ts RECENT_TERMINAL_ROWS): the orphan scan (listOrphanCandidates) and the health
 * scan's SQL read (listSessionsForHealthScan, with the store's snapshot not loaded, as at a start).
 *
 * With no table statistics SQLite prefers the status index's equality to the time index's range,
 * and 'stopped' is nearly every row: the orphan scan read every row of the store to keep about a
 * hundred (the Mac 282 ms 33 s after its start, 2026-12-13; a copy of a host's store, cold, 1.3 s
 * and 23.6 MB from storage). This checks the plan SQLite makes on the store's own schema for each
 * SQL these reads prepare, and that the same SQL without the `+` still reads by status here, so the
 * check would see the old plan come back.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import type { Database as DatabaseType } from '../../src/lib/sqlite.js'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-recent-terminal-plan'))

import { WALNUT_HOME } from '../../src/constants.js'
import { closeDb, getDb } from '../../src/core/session-db.js'
import {
  _dropSessionStoreCacheForTesting, _resetSessionTrackerForTesting, createSessionRecord, listOrphanCandidates, listSessionsForHealthScan,
} from '../../src/core/session-tracker.js'

/** Each SELECT on sessions that `fn` prepared on `db`, with SQLite's plan for it. */
async function plansOf(db: DatabaseType, fn: () => Promise<unknown>): Promise<Array<{ sql: string; plan: string }>> {
  const seen: string[] = []
  const prepare = db.prepare.bind(db)
  const spy = vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => { seen.push(sql); return prepare(sql) }) as typeof db.prepare)
  try {
    await fn()
  } finally {
    spy.mockRestore()
  }
  return seen.filter((sql) => /^\s*SELECT\b[\s\S]*\bFROM sessions\b/i.test(sql)).map((sql) => ({ sql: sql.replace(/\s+/g, ' ').trim(), plan: planOf(db, sql) }))
}

function planOf(db: DatabaseType, sql: string): string {
  return (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all('2026-12-01T00:00:00.000Z') as Array<{ detail: string }>).map((r) => r.detail).join(' | ')
}

const BY_STATUS = /USING (?:COVERING )?INDEX sessions_process_status/g
const BY_TIME = /USING (?:COVERING )?INDEX sessions_last_status_change \(last_status_change>\?\)/

async function wipe(): Promise<void> {
  closeDb()
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
}

beforeEach(async () => {
  await wipe()
  // Rows of each status, so the store is as a server finds it (its indexes made by its open).
  // `old`: ended past the scans' day, with a pid: neither scan keeps it.
  const rows = [['a', 'stopped', 101, 0], ['b', 'stopped', null, 0], ['c', 'error', 102, 0], ['d', 'running', 103, 0], ['e', 'idle', null, 0], ['old', 'stopped', 104, 25]] as const
  for (const [id, status, pid, hoursAgo] of rows) {
    await createSessionRecord(id, `task-${id}`, 'proj', '/tmp')
    getDb()!.prepare('UPDATE sessions SET process_status = ?, pid = ?, last_status_change = ? WHERE claude_session_id = ?').run(status, pid, new Date(Date.now() - hoursAgo * 3_600_000).toISOString(), id)
  }
})
afterEach(wipe)

describe('the reads of recently ended sessions find them by time', () => {
  it('the orphan scan', async () => {
    const db = getDb()!
    const plans = await plansOf(db, async () => {
      expect((await listOrphanCandidates()).map((s) => s.claudeSessionId).sort()).toEqual(['a', 'c'])
    })
    expect(plans).toHaveLength(1)
    expect(plans[0]!.plan, plans[0]!.sql).toMatch(BY_TIME)
    expect(plans[0]!.plan.match(BY_STATUS), plans[0]!.sql).toBeNull()
  })

  it('the health scan\'s SQL read (no snapshot loaded): only its running-or-idle arm reads by status', async () => {
    const db = getDb()!
    _dropSessionStoreCacheForTesting()
    const plans = await plansOf(db, async () => {
      expect((await listSessionsForHealthScan()).map((s) => s.claudeSessionId).sort()).toEqual(['a', 'b', 'c', 'd', 'e'])
    })
    expect(plans).toHaveLength(1)
    expect(plans[0]!.plan, plans[0]!.sql).toMatch(BY_TIME)
    expect(plans[0]!.plan.match(BY_STATUS) ?? [], plans[0]!.sql).toHaveLength(1)
  })

  it('the same SQL without the `+` reads by status on this SQLite (what the checks above would see come back)', () => {
    const db = getDb()!
    const old = planOf(db, `SELECT * FROM sessions WHERE pid IS NOT NULL AND process_status IN ('stopped', 'error') AND last_status_change >= ?`)
    expect(old).toMatch(BY_STATUS)
    expect(old).not.toMatch(BY_TIME)
  })
})
