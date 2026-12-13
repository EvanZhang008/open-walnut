/**
 * No synchronous SQLite call of a host replica's session store holds the loop thread past the loop
 * budget (src/core/sqlite-loop-budget.ts), on a store of a busy dev host's size
 * (tests/helpers/real-size-home.ts fillHostReplicaSessions: clouddev's own counts, 2026-12-13).
 *
 * On clouddev, in 15 hours (2026-12-12 18:12Z to 12-13 09:27Z), two calls held its loop about
 * 850 s, and every answer it gave the leader waited behind them:
 *  - the sessions copy's own-row ids (session-db.ts ownSessionIdsInStore), once a round: the
 *    host's 4,981 payloads read for 872 ids, 72 ms of CPU warm, 450 s in all;
 *  - the store's full scan (session-tracker.ts loadStoreRows), after EVERY write of the process:
 *    the copy's apply and the host's own rows wrote through connections other than the one the
 *    snapshot was judged by, so each was a foreign commit; 243 ms of SQL warm, 400 s in all.
 *
 * Drives the host as it runs (a host replica whose service runs its sessions): a start, the copy's
 * round through its follower (the manifest step, whose localKeys read the own-row ids, then a put of
 * the leader's rows with some of the host's own among them), the host's own writes, and the reads
 * between them, judged by the test clocks as loop-sqlite-budget.test.ts judges a leader's stores
 * (the same verdict, from tests/helpers/loop-sqlite-verdict.ts). Once more on the file as an older
 * build left it (no judged rows' index yet: the minutes after an upgrade). A caller over the budget
 * that BASELINE does not name fails. Linux only, as that test (the bytes clock).
 *
 * What it does not see: a host path it does not drive (a new scan elsewhere passes here); many small
 * calls in one tick (each call is judged alone, never the tick); a store of another shape than the
 * measured one; the Mac's SQLite and disks.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-host-replica-loop-sqlite', { CLOUD_MODE: false }))

import { WALNUT_HOME } from '../../src/constants.js'
import { _resetBlockingCallsForTesting, installBlockingCallTiming } from '../../src/core/blocking-calls.js'
import { _setLoopSqliteBudgetForTesting } from '../../src/core/sqlite-loop-budget.js'
import { _resetServerRoleForTesting } from '../../src/core/server-role.js'
import { setWalCheckpointsOffLoop } from '../../src/lib/sqlite.js'
import { buildLateIndexesNow, hasIndex } from '../../src/lib/sqlite-late-index.js'
import * as sdb from '../../src/core/session-db.js'
import * as tracker from '../../src/core/session-tracker.js'
import { projectSession, sessionCopyHash, sessionsFollower, _resetSessionsCopyForTesting } from '../../src/core/replication/kinds/sessions.js'
import type { SessionRecord } from '../../src/core/types.js'
import { loopDriver, loopVerdict, type LoopBaseline } from '../helpers/loop-sqlite-verdict.js'
import {
  HOST_JUDGED_ROWS, HOST_OTHER_PAYLOAD_BYTES, HOST_OWN_PAYLOAD_BYTES, HOST_OWN_ROWS, HOST_SESSION_ROWS, REPLICA_HOST, fillHostReplicaSessions,
} from '../helpers/real-size-home.js'

/** Callers still over the budget here. DO NOT raise a number or add a caller. */
const BASELINE: LoopBaseline = {
  // A store function's tail call leaves no frame of its own: the scan's statement (sessionCacheRows) is named by its caller.
  'loadStoreRows session-tracker.ts': [1, 'the store\'s full scan at a start (every row, its payload included)'],
  // Only on a file whose judged rows' index is not built yet (the first two minutes after the
  // upgrade's first open, or every round after a build that failed): the statement before the index
  // reads the host's payloads. With the index it is a fraction of a millisecond.
  'ownSessionIdsInStore session-db.ts': [1, 'the own-row ids on a file without the judged rows\' index (the no-index run)'],
}

/** The leader's manifest of the store as it stands, every row named: nothing to remove. */
async function manifestOf(rows: SessionRecord[], leftOut: ReadonlySet<string> = new Set()): Promise<Array<{ k: string; h: string }>> {
  return rows.filter((r) => !leftOut.has(r.claudeSessionId)).map((r) => ({ k: r.claudeSessionId, h: sessionCopyHash(projectSession(r)) }))
}

/** A restart: the connections, the store cache and the follower's memory are new; this host runs its sessions. */
function restart(): void {
  sdb.allowOwnRowWrites(null)
  sdb.closeDb()
  tracker._resetSessionTrackerForTesting()
  _resetSessionsCopyForTesting()
  sdb.allowOwnRowWrites(REPLICA_HOST)
}

const { drive, seen } = loopDriver(/host-replica-loop-sqlite-budget\.test/)
let judged: string[] = []
let ids: string[] = []
/** Every row as stored after the fill, read outside any drive (the leader's manifests are made of them). */
let stored: SessionRecord[] = []

beforeAll(async () => {
  if (process.platform !== 'linux') return
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  for (const k of ['WALNUT_PLACEMENT', 'WALNUT_HOST_SERVER']) delete process.env[k]
  process.env.WALNUT_ROLE = 'replica'
  process.env.WALNUT_HOST_KEY = REPLICA_HOST
  _resetServerRoleForTesting()
  ;({ judged, ids } = await fillHostReplicaSessions())
  stored = await tracker.listSessions()
  // The host replica program (it keeps the copies: replication/kinds/gate.ts keepsCopies).
  process.env.WALNUT_PLACEMENT = 'host'
  process.env.WALNUT_HOST_SERVER = '1'
  _resetServerRoleForTesting()
  // The file as an older build left it: the judged rows' index (made at once on the empty table) not there.
  const { default: Database } = await import('../../src/lib/sqlite.js')
  const w = new Database(sdb.SESSION_DB_PATH)
  try { w.exec(`DROP INDEX IF EXISTS ${sdb.JUDGED_HOST_INDEX}`) } finally { w.close() }
  restart()
  setWalCheckpointsOffLoop(true)
  installBlockingCallTiming()
  _setLoopSqliteBudgetForTesting({ testClocks: true })
}, 600_000)

afterAll(async () => {
  _resetBlockingCallsForTesting()
  _setLoopSqliteBudgetForTesting(null)
  setWalCheckpointsOffLoop(false)
  sdb.allowOwnRowWrites(null)
  sdb.closeDb()
  tracker._resetSessionTrackerForTesting()
  for (const k of ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_HOST_SERVER', 'WALNUT_HOST_KEY']) delete process.env[k]
  _resetServerRoleForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.skipIf(process.platform !== 'linux')('synchronous SQLite on a host replica\'s loop thread, on a store of a busy dev host\'s size', () => {
  it('the store is the measured size', async () => {
    const { default: Database } = await import('../../src/lib/sqlite.js')
    const db = new Database(sdb.SESSION_DB_PATH, { readonly: true })
    try {
      const own = db.prepare('SELECT count(*) AS n, sum(length(payload)) AS bytes FROM sessions WHERE host = ?').get(REPLICA_HOST) as { n: number; bytes: number }
      const all = db.prepare('SELECT count(*) AS n, sum(length(payload)) AS bytes FROM sessions').get() as { n: number; bytes: number }
      expect(all.n).toBe(HOST_SESSION_ROWS)
      expect(own.n).toBe(HOST_OWN_ROWS)
      expect(judged).toHaveLength(HOST_JUDGED_ROWS)
      // Within a tenth of the measured payload bytes.
      expect(Math.abs(own.bytes - HOST_OWN_PAYLOAD_BYTES) / HOST_OWN_PAYLOAD_BYTES, `own payload bytes ${own.bytes}`).toBeLessThan(0.1)
      expect(Math.abs((all.bytes - own.bytes) - HOST_OTHER_PAYLOAD_BYTES) / HOST_OTHER_PAYLOAD_BYTES, `other payload bytes ${all.bytes - own.bytes}`).toBeLessThan(0.1)
    } finally {
      db.close()
    }
  })

  it('the copy\'s round on a file without the judged rows\' index (an older build\'s, before its build): the own-row ids are still known', async () => {
    expect(hasIndex(sdb.getDb()!, sdb.JUDGED_HOST_INDEX)).toBe(false)
    // A manifest that leaves out three of the host's own rows: they are its own, kept, never removed.
    const left = new Set(judged.slice(0, 3))
    const r = await drive('sync', async () => sessionsFollower().sync({ entries: await manifestOf(stored, left), keep: [], leftOut: [] }))
    expect(r).toMatchObject({ ok: true, removed: 0 })
    expect(sdb.ownSessionIdsInStore(REPLICA_HOST).sort()).toEqual([...judged].sort())
  }, 300_000)

  it('a start, the copy\'s rounds and the host\'s own writes, and the reads between them', async () => {
    // The indexes a store gets after its open (sqlite-late-index.ts), as two minutes after a start; then a restart.
    await buildLateIndexesNow()
    restart()
    expect(hasIndex(sdb.getDb()!, sdb.JUDGED_HOST_INDEX)).toBe(true)
    await drive('sessionCacheRows', () => tracker.listSessions())
    const scans = tracker._sessionStoreStatsForTesting().fullScans
    const writesBefore = sdb.sessionRowWriteStats()
    let putRows = 0
    for (let round = 0; round < 3; round++) {
      // The copy's round: the manifest step (its localKeys read the own-row ids), three of the host's own rows left out.
      const left = new Set(judged.slice(round * 3, round * 3 + 3))
      const entries = await manifestOf(stored, left)
      const step = await drive('sync', () => sessionsFollower().sync({ entries, keep: [], leftOut: [] }))
      expect(step).toMatchObject({ ok: true, removed: 0 })
      // Then a put as the leader sends one: rows up to 256 KB (replication/kind.ts PUT_BATCH_BYTES),
      // the leader's rows and some of the host's own (their leader fields come down too).
      const leaderIds = new Set(ids.filter((id) => !judged.includes(id)).slice(round * 100, round * 100 + 100))
      const ownIds = new Set(judged.slice(100 + round * 4, 100 + round * 4 + 4))
      const rows: SessionRecord[] = []
      let bytes = 0
      const listed = await tracker.listSessions()
      for (const s of [...listed.filter((x) => ownIds.has(x.claudeSessionId)), ...listed.filter((x) => leaderIds.has(x.claudeSessionId))]) {
        const row = { ...s, activity: `leader round ${round}`, title: `leader round ${round}` }
        const n = JSON.stringify(row).length
        if (rows.length > 0 && bytes + n > 256 * 1024) break
        rows.push(row)
        bytes += n
      }
      expect(rows.length).toBeGreaterThan(sdb.COPY_SLICE_ROWS)
      expect(rows.filter((r) => ownIds.has(r.claudeSessionId)).length).toBeGreaterThan(0)
      const put = await drive('put', () => sessionsFollower().put({ rows }))
      expect(put).toMatchObject({ ok: true, stored: rows.length })
      putRows += rows.length
      const afterCopy = await drive('listSessions', () => tracker.listSessions())
      const lastLeader = rows.filter((r) => leaderIds.has(r.claudeSessionId)).pop()!
      expect(afterCopy.find((s) => s.claudeSessionId === lastLeader.claudeSessionId)?.title).toBe(`leader round ${round}`)
      // The host's own writes: a status line of a session it runs.
      await drive('updateSessionRecord', () => tracker.updateSessionRecord(judged[round]!, { activity: `own round ${round}` }))
      const afterOwn = await drive('listSessions', () => tracker.listSessions())
      expect(afterOwn.find((s) => s.claudeSessionId === judged[round])?.activity).toBe(`own round ${round}`)
      await drive('listSessionsForHealthScan', () => tracker.listSessionsForHealthScan())
      expect((await tracker.getSessionByClaudeId(judged[round]!))?.activity).toBe(`own round ${round}`)
    }
    // Every write of the process reached the snapshot as a patch: no read scanned the store again.
    expect(tracker._sessionStoreStatsForTesting().fullScans).toBe(scans)
    // The rows of the puts (each one changed) and the own writes were compared as stored: every
    // write of the rounds an UPDATE in place, none a whole INSERT OR REPLACE (writes counts both).
    const writes = sdb.sessionRowWriteStats()
    console.info(`session row writes in the rounds: ${writes.writes - writesBefore.writes} writes, ${writes.rowsUpdated - writesBefore.rowsUpdated} updated in place, ${putRows} rows put`)
    expect(writes.rowsUpdated - writesBefore.rowsUpdated).toBeGreaterThanOrEqual(putRows)
    expect(writes.writes - writesBefore.writes).toBe(writes.rowsUpdated - writesBefore.rowsUpdated)
  }, 300_000)

  it('every caller over the budget is in BASELINE, at most that many times, and BASELINE holds no caller that is not', () => {
    const { problems, report } = loopVerdict(seen, BASELINE)
    console.info(report)
    expect(problems, `${problems.join('\n')}\n\n${report}`).toEqual([])
  })
})
