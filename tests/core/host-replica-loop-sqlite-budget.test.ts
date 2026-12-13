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
 * round (its own-row ids, then a put), the host's own writes, and the reads between them, judged by
 * the test clocks as loop-sqlite-budget.test.ts judges a leader's stores (the same verdict, from
 * tests/helpers/loop-sqlite-verdict.ts). A caller over the budget that BASELINE does not name fails.
 * Linux only, as that test (the bytes clock).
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
import { buildLateIndexesNow } from '../../src/lib/sqlite-late-index.js'
import * as sdb from '../../src/core/session-db.js'
import * as tracker from '../../src/core/session-tracker.js'
import type { SessionRecord } from '../../src/core/types.js'
import { loopDriver, loopVerdict, type LoopBaseline } from '../helpers/loop-sqlite-verdict.js'
import {
  HOST_JUDGED_ROWS, HOST_OTHER_PAYLOAD_BYTES, HOST_OWN_PAYLOAD_BYTES, HOST_OWN_ROWS, HOST_SESSION_ROWS, REPLICA_HOST, fillHostReplicaSessions,
} from '../helpers/real-size-home.js'

/** Callers still over the budget here. DO NOT raise a number or add a caller. */
const BASELINE: LoopBaseline = {
  // A store function's tail call leaves no frame of its own: the scan's statement (sessionCacheRows) is named by its caller.
  'loadStoreRows session-tracker.ts': [1, 'the store\'s full scan at a start (every row, its payload included)'],
}

const { drive, seen } = loopDriver(/host-replica-loop-sqlite-budget\.test/)
let judged: string[] = []
let ids: string[] = []

beforeAll(async () => {
  if (process.platform !== 'linux') return
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  for (const k of ['WALNUT_PLACEMENT', 'WALNUT_HOST_SERVER']) delete process.env[k]
  process.env.WALNUT_ROLE = 'replica'
  process.env.WALNUT_HOST_KEY = REPLICA_HOST
  _resetServerRoleForTesting()
  ;({ judged, ids } = await fillHostReplicaSessions())
  // The indexes a store gets after its open (sqlite-late-index.ts), as two minutes after a start.
  await buildLateIndexesNow()
  // A restart: the connections and the store cache are new; this host runs its sessions.
  sdb.closeDb()
  tracker._resetSessionTrackerForTesting()
  sdb.allowOwnRowWrites(REPLICA_HOST)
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
  for (const k of ['WALNUT_ROLE', 'WALNUT_HOST_KEY']) delete process.env[k]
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

  it('a start, the copy\'s rounds and the host\'s own writes, and the reads between them', async () => {
    await drive('sessionCacheRows', () => tracker.listSessions())
    const scans = tracker._sessionStoreStatsForTesting().fullScans
    for (let round = 0; round < 3; round++) {
      // The copy's round: its own-row ids (localKeys), then a put of rows that changed on the leader.
      const own = await drive('ownSessionIdsInStore', () => sdb.ownSessionIdsInStore(REPLICA_HOST))
      expect(own.sort()).toEqual([...judged].sort())
      // A put as the leader sends one: rows up to 256 KB (replication/kind.ts PUT_BATCH_BYTES).
      const leaderIds = new Set(ids.filter((id) => !judged.includes(id)).slice(round * 100, round * 100 + 100))
      const rows: SessionRecord[] = []
      let bytes = 0
      for (const s of await tracker.listSessions()) {
        if (!leaderIds.has(s.claudeSessionId)) continue
        const row = { ...s, activity: `leader round ${round}` }
        const n = JSON.stringify(row).length
        if (rows.length > 0 && bytes + n > 256 * 1024) break
        rows.push(row)
        bytes += n
      }
      expect(rows.length).toBeGreaterThan(sdb.COPY_SLICE_ROWS)
      await drive('applySessionCopyInSlices', () => sdb.applySessionCopyInSlices({ rows, ownHost: REPLICA_HOST }))
      const afterCopy = await drive('listSessions', () => tracker.listSessions())
      expect(afterCopy.find((s) => s.claudeSessionId === rows[rows.length - 1]!.claudeSessionId)?.activity).toBe(`leader round ${round}`)
      // The host's own writes: a status line of a session it runs.
      await drive('updateSessionRecord', () => tracker.updateSessionRecord(judged[round]!, { activity: `own round ${round}` }))
      const afterOwn = await drive('listSessions', () => tracker.listSessions())
      expect(afterOwn.find((s) => s.claudeSessionId === judged[round])?.activity).toBe(`own round ${round}`)
      await drive('listSessionsForHealthScan', () => tracker.listSessionsForHealthScan())
      expect((await tracker.getSessionByClaudeId(judged[round]!))?.activity).toBe(`own round ${round}`)
    }
    // Every write of the process reached the snapshot as a patch: no read scanned the store again.
    expect(tracker._sessionStoreStatsForTesting().fullScans).toBe(scans)
  }, 300_000)

  it('every caller over the budget is in BASELINE, at most that many times, and BASELINE holds no caller that is not', () => {
    const { problems, report } = loopVerdict(seen, BASELINE)
    console.info(report)
    expect(problems, `${problems.join('\n')}\n\n${report}`).toEqual([])
  })
})
