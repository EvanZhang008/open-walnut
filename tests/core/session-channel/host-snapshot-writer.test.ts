/**
 * A host replica's session store has one writer in its process (session-db.ts copyWriter: the
 * copy's apply and the host's own rows), which records the rows it changes; the store's snapshot
 * (session-tracker.ts) is judged by that connection's data_version and patched with those rows, so
 * no write of the process makes a reader scan every row again. Only a commit from outside the
 * process does. The own-row guard still refuses any row not the host's, except inside a copy write.
 *
 * Scenarios: a write between a read and its use, two readers at once, a copy applied in slices while
 * a list is read, a read inside an open write section, a lost change record, a copy write that fails
 * half way, a put the follower stops half way (its hashes, a restart), a rename across slices, a
 * start that claims a row while the purge runs, another connection holding the write lock, the
 * leader's rows of a put compared as stored, a nested copy write, a file without the judged rows'
 * index (an older build's, a malformed payload on it, a payload written with spaces), an empty
 * store, and a commit from another process.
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
import { sessionCopyHash, sessionsFollower, projectSession, _resetSessionsCopyForTesting } from '../../../src/core/replication/kinds/sessions.js'
import Database from '../../../src/lib/sqlite.js'
import { buildLateIndexesNow, hasIndex } from '../../../src/lib/sqlite-late-index.js'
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
  // The host replica program (it keeps the copies: replication/kinds/gate.ts keepsCopies).
  Object.assign(process.env, { WALNUT_ROLE: 'replica', WALNUT_PLACEMENT: 'host', WALNUT_HOST_SERVER: '1', WALNUT_HOST_KEY: KEY })
  _resetServerRoleForTesting()
}
const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve))
/** The rows' activities in the store's order, read through a connection of the test's own. */
function storedActivities(): Array<{ id: string; act: string | null }> {
  const db = new Database(sdb.SESSION_DB_PATH, { readonly: true })
  try { return (db.prepare('SELECT claude_session_id AS id, activity AS act FROM sessions ORDER BY rowid').all() as Array<{ id: string; act: string | null }>) } finally { db.close() }
}

async function freshStore(): Promise<void> {
  sdb.allowOwnRowWrites(null)
  sdb.closeDb()
  tracker._resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  _resetSessionsCopyForTesting()
  asHostReplica()
  sdb.allowOwnRowWrites(KEY)
}

beforeAll(async () => {
  await freshStore()
})

afterAll(async () => {
  sdb.allowOwnRowWrites(null)
  sdb.closeDb()
  tracker._resetSessionTrackerForTesting()
  for (const k of ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_HOST_SERVER', 'WALNUT_HOST_KEY']) delete process.env[k]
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
    // Each read is between two slices: the first k slices' rows new, every other row as before.
    for (const acts of seen) {
      const landed = acts.filter((a) => a === 'v1').length
      expect(landed % sdb.COPY_SLICE_ROWS).toBe(0)
      expect(acts).toEqual([...Array(landed).fill('v1'), ...Array(40 - landed).fill('v0')])
    }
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

  it('a put the follower stops half way: the slices in stay after a restart, no row of the put counts as stored, the next round sends it whole', async () => {
    await freshStore()
    const first = leaderRows(2 * sdb.COPY_SLICE_ROWS)
    expect(await sessionsFollower().put({ rows: first })).toMatchObject({ ok: true, stored: first.length })
    // The second slice cannot be stored (a value JSON cannot write), as a stop in the middle of the put.
    // The title changes too: the copy's hash leaves out the activity (sessions.ts VOLATILE_SESSION_FIELDS).
    const next = first.map((r) => ({ ...r, activity: 'v1', title: 'v1' }))
    next[sdb.COPY_SLICE_ROWS] = { ...next[sdb.COPY_SLICE_ROWS]!, bad: 10n } as never
    await expect(sessionsFollower().put({ rows: next })).rejects.toThrow()
    // A restart (the follower's state read again from its file): what the first slice wrote is
    // there, nothing of the second.
    sdb.allowOwnRowWrites(null)
    sdb.closeDb()
    tracker._resetSessionTrackerForTesting()
    _resetSessionsCopyForTesting()
    sdb.allowOwnRowWrites(KEY)
    const follower = sessionsFollower()
    const acts = (await tracker.listSessions()).map((s) => s.activity)
    expect(acts).toEqual([...Array(sdb.COPY_SLICE_ROWS).fill('v1'), ...Array(sdb.COPY_SLICE_ROWS).fill('v0')])
    // The follower's hashes still name the first put's rows: the next manifest asks for every row of the stopped put.
    const good = next.map((r) => ({ ...r, bad: undefined }))
    const asked = await follower.sync({ entries: good.map((r) => ({ k: r.claudeSessionId, h: sessionCopyHash(projectSession(r)) })), keep: [], leftOut: [] })
    expect(asked.ok).toBe(true)
    expect([...((asked as { need?: string[] }).need ?? [])].sort()).toEqual(good.map((r) => r.claudeSessionId).sort())
    expect(await follower.put({ rows: good })).toMatchObject({ ok: true, stored: good.length })
    expect(new Set((await tracker.listSessions()).map((s) => s.activity))).toEqual(new Set(['v1']))
  })

  it('a rename across slices (its old id removed, its new row put): every read between two slices holds one of the two ids', async () => {
    await freshStore()
    sdb.applySessionCopy({ rows: leaderRows(3 * sdb.COPY_SLICE_ROWS), ownHost: KEY })
    await tracker.listSessions()
    // The leader renamed leader-0; its new row is the last of the put.
    const rows = [...leaderRows(3 * sdb.COPY_SLICE_ROWS - 1, 1).map((r) => ({ ...r, activity: 'v1' })), row('leader-0-renamed', { activity: 'v1' })]
    const put = sdb.applySessionCopyInSlices({ rows, removeIds: ['leader-0'], ownHost: KEY })
    let done = false
    void put.then(() => { done = true })
    let reads = 0
    while (!done) {
      const ids = new Set((await tracker.listSessions()).map((s) => s.claudeSessionId))
      expect(ids.has('leader-0') || ids.has('leader-0-renamed')).toBe(true)
      reads++
      await nextTurn()
    }
    await put
    expect(reads).toBeGreaterThan(1)
    const ids = (await tracker.listSessions()).map((s) => s.claudeSessionId)
    expect(ids).toContain('leader-0-renamed')
    expect(ids).not.toContain('leader-0')
  })

  it('an id both removed and put in one put is stored, as one transaction stores it', async () => {
    await freshStore()
    sdb.applySessionCopy({ rows: leaderRows(2), ownHost: KEY })
    await sdb.applySessionCopyInSlices({ rows: [row('leader-1', { activity: 'again' })], removeIds: ['leader-0', 'leader-1'], ownHost: KEY })
    expect(storedActivities()).toEqual([{ id: 'leader-1', act: 'again' }])
  })

  it('a read inside an open write section sees a copy slice that landed meanwhile', async () => {
    await freshStore()
    sdb.applySessionCopy({ rows: leaderRows(4), ownHost: KEY })
    await tracker.listSessions()
    const before = scans()
    await tracker._withSessionWriteLockForTesting(async () => {
      // A section that awaits between its transactions; a copy put lands in the wait.
      await sdb.applySessionCopyInSlices({ rows: [row('leader-2', { activity: 'landed' })], ownHost: KEY })
      expect(await activityOf('leader-2')).toBe('landed')
    })
    expect(await activityOf('leader-2')).toBe('landed')
    expect(scans()).toBe(before)
  })

  it('a change record that cannot be read drops the snapshot: the next read scans and sees the write', async () => {
    await freshStore()
    sdb.applySessionCopy({ rows: leaderRows(4), ownHost: KEY })
    await tracker.listSessions()
    const before = scans()
    sdb.applySessionCopy({ rows: [row('leader-1', { activity: 'unrecorded' })], ownHost: KEY })
    // The record of that write is lost (its temp table gone with its triggers).
    sdb.sessionSnapshotHandle()!.exec(`
      DROP TRIGGER temp.session_rows_changed_insert; DROP TRIGGER temp.session_rows_changed_update;
      DROP TRIGGER temp.session_rows_changed_delete; DROP TABLE temp.session_rows_changed;`)
    expect(await activityOf('leader-1')).toBe('unrecorded')
    expect(scans()).toBe(before + 1)
  })

  it('a start that claims a row while the purge runs keeps it, its prompts and its disown note', async () => {
    await freshStore()
    const n = 4 * sdb.COPY_SLICE_REMOVES
    sdb.applySessionCopy({ rows: leaderRows(n), ownHost: KEY })
    const last = `leader-${n - 1}`
    const purge = sessionsFollower().step('purge', {})
    // Between two slices of the purge: a resume of the last row is handed to this host.
    while (storedActivities().length === n) await nextTurn()
    // The purge is between two slices, the row it would take later still there: the claim lands mid-purge.
    const between = storedActivities().map((r) => r.id)
    expect(between.length).toBeGreaterThan(0)
    expect(between.length).toBeLessThan(n)
    expect(between).toContain(last)
    sdb.claimStartingRow(last, row(last, { appliedAppendSystemPrompt: 'the spawn prompt' } as never))
    expect(await purge).toMatchObject({ ok: true })
    expect(storedActivities().map((r) => r.id)).toEqual([last])
    const db = new Database(sdb.SESSION_DB_PATH, { readonly: true })
    try {
      expect(sdb.readSessionPrompts(db as never, last).appliedAppendSystemPrompt).toBe('the spawn prompt')
      expect(db.prepare('SELECT claude_session_id FROM session_leader_disowns').pluck().all()).toEqual([last])
    } finally { db.close() }
  })

  it('another connection holding the write lock does not hold the loop: a put and an own-row write wait with the loop free', async () => {
    await freshStore()
    await tracker.createSessionRecord('own-lock', '', 'p', '/tmp', { host: KEY, judge: 'host' } as never)
    sdb.applySessionCopy({ rows: leaderRows(2), ownHost: KEY })
    const other = new Database(sdb.SESSION_DB_PATH)
    other.exec('BEGIN IMMEDIATE')
    try {
      // Taken inside SQLite (BEGIN IMMEDIATE under busy_timeout) each call would hold the thread
      // until the timeout and then fail busy; waiting with the loop free, both are still pending
      // after many turns of the loop, and land once the lock is free.
      const settled: string[] = []
      const put = sdb.applySessionCopyInSlices({ rows: [row('leader-0', { activity: 'waited' })], ownHost: KEY })
        .then(() => settled.push('put'), (err) => settled.push(`put failed: ${err}`))
      const own = tracker.updateSessionRecord('own-lock', { activity: 'waited too' })
        .then(() => settled.push('own'), (err) => settled.push(`own failed: ${err}`))
      for (let turn = 0; turn < 50; turn++) await nextTurn()
      expect(settled).toEqual([])
      other.exec('COMMIT')
      await Promise.all([put, own])
      expect(settled.sort()).toEqual(['own', 'put'])
    } finally {
      if (other.inTransaction) other.exec('ROLLBACK')
      other.close()
    }
    expect(await activityOf('leader-0')).toBe('waited')
    expect(await activityOf('own-lock')).toBe('waited too')
  })

  it('a write waiting for the lock when the store closes gives up: nothing reopens the store or commits after the close', async () => {
    await freshStore()
    sdb.applySessionCopy({ rows: leaderRows(2), ownHost: KEY })
    const other = new Database(sdb.SESSION_DB_PATH)
    other.exec('BEGIN IMMEDIATE')
    let put: Promise<unknown>
    try {
      put = sdb.applySessionCopyInSlices({ rows: [row('leader-0', { activity: 'after the close' })], ownHost: KEY })
      void put.catch(() => {})
      for (let turn = 0; turn < 20; turn++) await nextTurn()
      // A shutdown while the write waits.
      sdb.allowOwnRowWrites(null)
      sdb.closeDb()
      tracker._resetSessionTrackerForTesting()
    } finally {
      other.exec('COMMIT')
      other.close()
    }
    await expect(put!).rejects.toThrow('the store closed while this write waited for the lock')
    expect(sdb._sessionDbOpenForTesting()).toBe(false)
    expect(storedActivities().find((r) => r.id === 'leader-0')?.act).toBe('v0')
  })

  it('a copy put compares the leader\'s rows as stored with the own-row guard on: a changed row is updated in place, an unchanged one written not at all', async () => {
    await freshStore()
    sdb.applySessionCopy({ rows: leaderRows(2), ownHost: KEY })
    // An own write puts the guard on the apply connection.
    await tracker.createSessionRecord('own-cmp', '', 'p', '/tmp', { host: KEY, judge: 'host' } as never)
    const rowidOf = (id: string) => {
      const db = new Database(sdb.SESSION_DB_PATH, { readonly: true })
      try { return db.prepare('SELECT rowid FROM sessions WHERE claude_session_id = ?').pluck().get(id) } finally { db.close() }
    }
    const id0 = rowidOf('leader-0')
    let stats = sdb.sessionRowWriteStats()
    await sdb.applySessionCopyInSlices({ rows: [row('leader-0', { activity: 'changed' })], ownHost: KEY })
    expect(sdb.sessionRowWriteStats().rowsUpdated).toBe(stats.rowsUpdated + 1)
    expect(rowidOf('leader-0')).toBe(id0)
    expect(await activityOf('leader-0')).toBe('changed')
    stats = sdb.sessionRowWriteStats()
    await sdb.applySessionCopyInSlices({ rows: [row('leader-0', { activity: 'changed' })], ownHost: KEY })
    const after = sdb.sessionRowWriteStats()
    expect(after.rowsUpdated).toBe(stats.rowsUpdated)
    expect(after.rowsSame).toBe(stats.rowsSame + 1)
    expect(rowidOf('leader-0')).toBe(id0)
    // And the guard still refuses the leader's row to the host's own writer.
    await expect(tracker.updateSessionRecord('leader-1', { human_note: 'x' })).rejects.toThrow(sdb.NOT_OWN_ROW)
  })

  it('a nested copy write leaves the outer one\'s mark: the outer write goes on past it', async () => {
    await freshStore()
    await tracker.createSessionRecord('own-nest', '', 'p', '/tmp', { host: KEY, judge: 'host' } as never)
    sdb._asCopyWriterForTesting((h) => {
      sdb.applySessionCopy({ rows: [row('inner')], ownHost: KEY })
      sdb.putSessionRow(h, row('outer'))
    })
    expect(storedActivities().map((r) => r.id).sort()).toEqual(['inner', 'outer', 'own-nest'])
    await expect(tracker.updateSessionRecord('outer', { human_note: 'x' })).rejects.toThrow(sdb.NOT_OWN_ROW)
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
  it('answered by the index once built, and by the statement before it on a file without it (an older build\'s), a malformed payload and one written with spaces included', async () => {
    await freshStore()
    sdb.applySessionCopy({ rows: [row('leader-a', { host: KEY }), row('other-host', { host: 'elsewhere', judge: 'host' } as never)] })
    await tracker.createSessionRecord('own-a', '', 'p', '/tmp', { host: KEY, judge: 'host' } as never)
    await tracker.createSessionRecord('own-b', '', 'p', '/tmp', { host: KEY, judge: 'host' } as never)
    // Rows of this host written by hand (or by a broken build): a payload that is not JSON, and one
    // whose JSON has a space after each colon.
    const raw = new Database(sdb.SESSION_DB_PATH)
    try {
      raw.prepare("INSERT INTO sessions (claude_session_id, host, payload) VALUES ('broken', ?, '{not json')").run(KEY)
      raw.prepare(`INSERT INTO sessions (claude_session_id, host, payload) VALUES ('spaced', ?, '{"judge": "host", "title": "spaced"}')`).run(KEY)
    } finally { raw.close() }
    const want = ['own-a', 'own-b', 'spaced']
    // The plan of a statement, read on a connection of the test's own: an EXPLAIN run through bun
    // leaves its statement open until it is collected, and the store's handle would read an old snapshot.
    const planOf = (sql: string) => {
      const db = new Database(sdb.SESSION_DB_PATH, { readonly: true })
      try { return (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(KEY) as Array<{ detail: string }>).map((r) => r.detail).join(' ') } finally { db.close() }
    }
    const restart = () => {
      sdb.allowOwnRowWrites(null)
      sdb.closeDb()
      tracker._resetSessionTrackerForTesting()
      sdb.allowOwnRowWrites(KEY)
    }
    // A file without the index: the store's table was empty at its open, so the test drops the one made then.
    const w = new Database(sdb.SESSION_DB_PATH)
    try { w.exec(`DROP INDEX IF EXISTS ${sdb.JUDGED_HOST_INDEX}`) } finally { w.close() }
    restart()
    expect(hasIndex(sdb.getDb()!, sdb.JUDGED_HOST_INDEX)).toBe(false)
    expect(planOf(sdb.ownSessionIdsSql(false))).not.toContain(sdb.JUDGED_HOST_INDEX)
    expect(sdb.ownSessionIdsInStore(KEY).sort()).toEqual(want)
    // The copy's owner check and the judge lookup are the same predicate: the spaced row is the
    // host's own, kept by a removal; the malformed one is no one's.
    expect(sdb.applySessionCopy({ removeIds: ['spaced'], ownHost: KEY }).keptOwn).toBe(1)
    expect(sdb.sessionJudgeInStore('spaced')).toEqual({ host: KEY, judgedByHost: true })
    expect(sdb.sessionJudgeInStore('broken')).toEqual({ host: KEY, judgedByHost: false })
    // Built (as two minutes after an open): the same answer, and the statement the code runs reads the index.
    await buildLateIndexesNow()
    restart()
    expect(hasIndex(sdb.getDb()!, sdb.JUDGED_HOST_INDEX)).toBe(true)
    expect(planOf(sdb.ownSessionIdsSql(true))).toContain(`INDEX ${sdb.JUDGED_HOST_INDEX} (host=?)`)
    expect(sdb.ownSessionIdsInStore(KEY).sort()).toEqual(want)
    // A row made the host's own later is in the index at once.
    await tracker.createSessionRecord('own-c', '', 'p', '/tmp', { host: KEY, judge: 'host' } as never)
    expect(sdb.ownSessionIdsInStore(KEY).sort()).toEqual([...want, 'own-c'].sort())
  })
})
