/**
 * A host replica's session store has one writer in its process (session-db.ts copyWriter: the
 * copy's apply and the host's own rows), which records the rows it changes; the store's snapshot
 * (session-tracker.ts) is judged by that connection's data_version and patched with those rows, so
 * no write of the process makes a reader scan every row again. Only a commit from outside the
 * process does. The own-row guard still refuses any row not the host's, except inside a copy write.
 *
 * Scenarios: a write between a read and its use, two readers at once, a copy applied in slices while
 * a list is read, a copy write that fails half way (and a restart between slices), a file without
 * the judged rows' index (an older build's, a malformed payload on it), an empty store, and a commit
 * from another process.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMockConstants } from '../../helpers/mock-constants.js'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-snapshot-writer', { CLOUD_MODE: false }))

import { WALNUT_HOME } from '../../../src/constants.js'
import { _resetServerRoleForTesting } from '../../../src/core/server-role.js'
import * as sdb from '../../../src/core/session-db.js'
import * as tracker from '../../../src/core/session-tracker.js'
import { markSessionStoppedInSqlite } from '../../../src/hooks/session-status-store.js'
import Database from '../../../src/lib/sqlite.js'
import { buildLateIndexesNow } from '../../../src/lib/sqlite-late-index.js'
import type { SessionRecord } from '../../../src/core/types.js'

const KEY = 'devbox'
const row = (sid: string, extra: Partial<SessionRecord> = {}): SessionRecord => ({
  claudeSessionId: sid, taskId: `t-${sid}`, project: 'p', process_status: 'stopped', mode: 'default',
  startedAt: '2026-12-01T00:00:00.000Z', lastActiveAt: '2026-12-01T00:00:00.000Z', messageCount: 0, ...extra,
} as SessionRecord)
const leaderRows = (n: number, from = 0) => Array.from({ length: n }, (_, i) => row(`leader-${from + i}`, { activity: 'v0' }))
const scans = () => tracker._sessionStoreStatsForTesting().fullScans
const activityOf = async (sid: string) => (await tracker.listSessions()).find((s) => s.claudeSessionId === sid)?.activity

function asHostReplica(): void {
  process.env.WALNUT_ROLE = 'replica'
  process.env.WALNUT_HOST_KEY = KEY
  _resetServerRoleForTesting()
}

async function freshStore(): Promise<void> {
  sdb.allowOwnRowWrites(null)
  sdb.closeDb()
  tracker._resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  asHostReplica()
  sdb.allowOwnRowWrites(KEY)
}

beforeAll(async () => {
  for (const k of ['WALNUT_PLACEMENT', 'WALNUT_HOST_SERVER']) delete process.env[k]
  await freshStore()
})

afterAll(async () => {
  sdb.allowOwnRowWrites(null)
  sdb.closeDb()
  tracker._resetSessionTrackerForTesting()
  for (const k of ['WALNUT_ROLE', 'WALNUT_HOST_KEY']) delete process.env[k]
  _resetServerRoleForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a host replica\'s snapshot follows the writes of its own process', () => {
  it('an empty store: no own rows, no sessions', async () => {
    await freshStore()
    expect(sdb.ownSessionIdsInStore(KEY)).toEqual([])
    expect(await tracker.listSessions()).toEqual([])
  })

  it('a copy put and the host\'s own writes reach the next read, with no rescan', async () => {
    await freshStore()
    sdb.applySessionCopy({ rows: leaderRows(20), ownHost: KEY })
    await tracker.createSessionRecord('own-1', '', 'p', '/tmp', { host: KEY, judge: 'host' } as never)
    expect(await tracker.listSessions()).toHaveLength(21)
    const before = scans()
    // A write between a read and its use: the read after it sees the new value.
    sdb.applySessionCopy({ rows: [row('leader-3', { activity: 'v1' })], ownHost: KEY })
    expect(await activityOf('leader-3')).toBe('v1')
    await tracker.updateSessionRecord('own-1', { activity: 'mine' })
    expect(await activityOf('own-1')).toBe('mine')
    // A removal, and a row new to the copy.
    sdb.applySessionCopy({ rows: [row('leader-new')], removeIds: ['leader-4'], ownHost: KEY })
    const ids = (await tracker.listSessions()).map((s) => s.claudeSessionId)
    expect(ids).toContain('leader-new')
    expect(ids).not.toContain('leader-4')
    // Two readers at once, after a write: both see it.
    sdb.applySessionCopy({ rows: [row('leader-5', { activity: 'v2' })], ownHost: KEY })
    const [list, one] = await Promise.all([tracker.listSessions(), tracker.getSessionByClaudeId('leader-5')])
    expect(list.find((s) => s.claudeSessionId === 'leader-5')?.activity).toBe('v2')
    expect(one?.activity).toBe('v2')
    expect((await tracker.listSessionsForHealthScan()).map((s) => s.claudeSessionId)).not.toContain('leader-4')
    expect(scans()).toBe(before)
    // The own row was never removed by the copy, and the copy keeps refusing to let a put take it.
    sdb.applySessionCopy({ removeIds: ['own-1'], ownHost: KEY })
    expect(await activityOf('own-1')).toBe('mine')
  })

  it('a copy applied in slices while lists are read: every list holds every row, each either before or after the put', async () => {
    await freshStore()
    sdb.applySessionCopy({ rows: leaderRows(40), ownHost: KEY })
    await tracker.listSessions()
    const before = scans()
    const put = sdb.applySessionCopyInSlices({ rows: leaderRows(40).map((r) => ({ ...r, activity: 'v1' })), ownHost: KEY })
    const seen: string[][] = []
    let done = false
    void put.then(() => { done = true })
    while (!done) {
      const list = await tracker.listSessions()
      expect(list).toHaveLength(40)
      seen.push(list.map((s) => s.activity ?? ''))
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    await put
    expect(seen.length).toBeGreaterThan(1)
    for (const acts of seen) expect(new Set(acts).size).toBeLessThanOrEqual(2)
    expect(new Set((await tracker.listSessions()).map((s) => s.activity))).toEqual(new Set(['v1']))
    expect(scans()).toBe(before)
  })

  it('a copy write that fails half way leaves nothing of itself, and the own-row guard stands again', async () => {
    await freshStore()
    sdb.applySessionCopy({ rows: leaderRows(3), ownHost: KEY })
    await tracker.createSessionRecord('own-2', '', 'p', '/tmp', { host: KEY, judge: 'host' } as never)
    await tracker.listSessions()
    // The second row cannot be stored (a value JSON cannot write): the transaction rolls back.
    expect(() => sdb.applySessionCopy({ rows: [row('leader-0', { activity: 'half' }), row('leader-1', { bad: 10n } as never)], ownHost: KEY })).toThrow()
    expect(await activityOf('leader-0')).toBe('v0')
    // The guard is back: the host's own writer still refuses the leader's row.
    await expect(tracker.updateSessionRecord('leader-0', { human_note: 'x' })).rejects.toThrow(sdb.NOT_OWN_ROW)
    // And the next put lands.
    sdb.applySessionCopy({ rows: [row('leader-0', { activity: 'next' })], ownHost: KEY })
    expect(await activityOf('leader-0')).toBe('next')
  })

  it('a restart between two slices of a put: the store opens on what was written, and the rest lands after', async () => {
    await freshStore()
    sdb.applySessionCopy({ rows: leaderRows(2 * sdb.COPY_SLICE_ROWS), ownHost: KEY })
    const rows = leaderRows(2 * sdb.COPY_SLICE_ROWS).map((r) => ({ ...r, activity: 'v1' }))
    // The first slice, then the process stops (the second slice is the next round's).
    sdb.applySessionCopy({ rows: rows.slice(0, sdb.COPY_SLICE_ROWS), ownHost: KEY })
    sdb.allowOwnRowWrites(null)
    sdb.closeDb()
    tracker._resetSessionTrackerForTesting()
    sdb.allowOwnRowWrites(KEY)
    const acts = (await tracker.listSessions()).map((s) => s.activity)
    expect(acts.filter((a) => a === 'v1')).toHaveLength(sdb.COPY_SLICE_ROWS)
    await sdb.applySessionCopyInSlices({ rows, ownHost: KEY })
    expect(new Set((await tracker.listSessions()).map((s) => s.activity))).toEqual(new Set(['v1']))
  })

  it('a commit from another process (the on-stop hook\'s connection) is read: the snapshot scans again', async () => {
    await freshStore()
    await tracker.createSessionRecord('own-3', '', 'p', '/tmp', { host: KEY, judge: 'host' } as never)
    await tracker.updateSessionRecord('own-3', { process_status: 'running', activity: 'working' })
    await tracker.listSessions()
    const before = scans()
    expect(markSessionStoppedInSqlite(sdb.SESSION_DB_PATH, 'own-3')).toBe(true)
    expect((await tracker.listSessions()).find((s) => s.claudeSessionId === 'own-3')?.process_status).toBe('stopped')
    expect(scans()).toBe(before + 1)
  })
})

describe('a copy write never takes a whole put in one transaction', () => {
  it('outside session-db.ts the sessions copy is written only in slices (applySessionCopyInSlices)', () => {
    // A put is up to 256 KB of rows: in one transaction it held clouddev's loop 10 to 40 ms (2026-12-13).
    const out = execFileSync('git', ['grep', '-n', '-E', '\\bapplySessionCopy\\(', '--', 'src'], { cwd: repoRoot, encoding: 'utf8' }).trim().split('\n')
    const outside = out.filter((l) => l && !l.startsWith('src/core/session-db.ts:'))
    expect(outside, 'call applySessionCopyInSlices (the loop is free between its slices)').toEqual([])
  })
})

describe('the own-row ids of a host (the judged rows\' index)', () => {
  it('answered by the index once built, and by the payloads on a file without it (an older build\'s), a malformed payload included', async () => {
    await freshStore()
    sdb.applySessionCopy({ rows: [row('leader-a', { host: KEY }), row('other-host', { host: 'elsewhere', judge: 'host' } as never)] })
    await tracker.createSessionRecord('own-a', '', 'p', '/tmp', { host: KEY, judge: 'host' } as never)
    await tracker.createSessionRecord('own-b', '', 'p', '/tmp', { host: KEY, judge: 'host' } as never)
    // A row of this host whose payload is not JSON (written by hand, or by a broken build).
    const raw = new Database(sdb.SESSION_DB_PATH)
    try {
      raw.prepare("INSERT INTO sessions (claude_session_id, host, payload) VALUES ('broken', ?, '{not json')").run(KEY)
    } finally { raw.close() }
    const want = ['own-a', 'own-b']
    // No index yet: the store's rows had rows at its open, so the index waits for the worker.
    const handle = sdb.getDb()!
    const hasIndex = () => !!handle.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get(sdb.JUDGED_HOST_INDEX)
    if (hasIndex()) {
      const w = new Database(sdb.SESSION_DB_PATH)
      try { w.exec(`DROP INDEX ${sdb.JUDGED_HOST_INDEX}`) } finally { w.close() }
    }
    expect(sdb.ownSessionIdsInStore(KEY).sort()).toEqual(want)
    // Built (as two minutes after an open): the same answer, and the plan reads only the index.
    sdb.allowOwnRowWrites(null)
    sdb.closeDb()
    tracker._resetSessionTrackerForTesting()
    sdb.allowOwnRowWrites(KEY)
    sdb.getDb()
    await buildLateIndexesNow()
    const db = sdb.getDb()!
    expect(!!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get(sdb.JUDGED_HOST_INDEX)).toBe(true)
    expect(sdb.ownSessionIdsInStore(KEY).sort()).toEqual(want)
    const plan = (db.prepare(`EXPLAIN QUERY PLAN SELECT claude_session_id FROM sessions WHERE host = ? AND json_valid(payload) AND json_extract(payload, '$.judge') = 'host'`).all(KEY) as Array<{ detail: string }>).map((r) => r.detail).join(' ')
    expect(plan).toContain(`INDEX ${sdb.JUDGED_HOST_INDEX} (host=?)`)
    // A row made the host's own later is in the index at once.
    await tracker.createSessionRecord('own-c', '', 'p', '/tmp', { host: KEY, judge: 'host' } as never)
    expect(sdb.ownSessionIdsInStore(KEY).sort()).toEqual([...want, 'own-c'])
  })
})
