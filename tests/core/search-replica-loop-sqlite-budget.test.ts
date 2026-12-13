/**
 * No synchronous SQLite call of a follower's search copy (src/core/replication/search-replica-store.ts)
 * holds the loop thread past the loop budget (src/core/sqlite-loop-budget.ts) at a start, on a copy of
 * a host's size: the budget test's 22,000-doc index (tests/helpers/real-size-home.ts fillSearchIndex),
 * every doc stamped as the copy's are (clouddev's copy, 2026-12-13: 22,266 docs, all stamped).
 *
 * After every start a host server reads all its stamps (the full pass of refreshMap, for the digest
 * it answers the primary's status step with) while the copy's pages are out of the OS cache. On the
 * loop that pass, 50 stamps a call joined to their docs by the table's rowid (a 9 KB body a page),
 * held clouddev's loop 0.6 to 2.4 s of every 5 s for 40 s after each start, while the history reads
 * of open chats waited 15 to 25 s (2026-12-13). Drives that start (the file evicted from the OS
 * cache, the storage clock on), then a round with many docs written here (the incremental read of
 * their stamps), judged as loop-sqlite-budget.test.ts judges a leader's stores. Linux only, as that
 * test (the bytes clocks).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-search-replica-loop-sqlite', { CLOUD_MODE: false }))

import { WALNUT_HOME } from '../../src/constants.js'
import { _resetBlockingCallsForTesting, installBlockingCallTiming } from '../../src/core/blocking-calls.js'
import { _setLoopSqliteBudgetForTesting, _setLoopSqliteStorageClockForTesting } from '../../src/core/sqlite-loop-budget.js'
import { _resetServerRoleForTesting } from '../../src/core/server-role.js'
import { setWalCheckpointsOffLoop } from '../../src/lib/sqlite.js'
import { buildLateIndexesNow, hasIndex } from '../../src/lib/sqlite-late-index.js'
import { DOC_HEAD } from '../../src/lib/hybrid-search/db.js'
import * as wiring from '../../src/core/search/wiring.js'
import * as store from '../../src/core/replication/search-replica-store.js'
import { loopDriver, loopVerdict, type LoopBaseline } from '../helpers/loop-sqlite-verdict.js'
import { SEARCH_DOCS, evictFromOsCache, fillSearchIndex } from '../helpers/real-size-home.js'

/** Callers still over the budget here. DO NOT raise a number or add a caller. */
const BASELINE: LoopBaseline = {}

const MODEL = 'fake/model'
const { drive, seen } = loopDriver(/search-replica-loop-sqlite-budget\.test/)
let file = ''

beforeAll(async () => {
  if (process.platform !== 'linux') return
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(path.join(WALNUT_HOME, 'cache'), { recursive: true })
  // A host server: a follower (core/server-role.ts) that keeps the copy at cache/search-replica.sqlite.
  process.env.WALNUT_ROLE = 'replica'
  process.env.WALNUT_HOST_KEY = 'host-a'
  process.env.WALNUT_PLACEMENT = 'host'
  process.env.WALNUT_HOST_SERVER = '1'
  _resetServerRoleForTesting()
  file = wiring.searchV2IndexPath()
  expect(file).toBe(path.join(WALNUT_HOME, 'cache', 'search-replica.sqlite'))
  await fillSearchIndex(file)
  // Every doc stamped, as a copy the primary filled: its manifest value (a hash and the vector state).
  const { default: Database } = await import('../../src/lib/sqlite.js')
  const db = new Database(file)
  try {
    db.exec(`INSERT INTO replica_tag (doc_id, tag) SELECT id, substr(hex(randomblob(8)), 1, 16) || 'v' FROM doc`)
  } finally {
    db.close()
  }
  setWalCheckpointsOffLoop(true)
  installBlockingCallTiming()
  _setLoopSqliteBudgetForTesting({ testClocks: true })
}, 600_000)

afterAll(async () => {
  _resetBlockingCallsForTesting()
  _setLoopSqliteBudgetForTesting(null)
  setWalCheckpointsOffLoop(false)
  await wiring.closeSearchV2Index()
  for (const k of ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_HOST_SERVER', 'WALNUT_HOST_KEY']) delete process.env[k]
  _resetServerRoleForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** The primary's status step as it comes at the start of a round (a digest the copy does not match yet). */
const status = () => store.searchReplicaStatus({ mode: 'on', model: MODEL, digest: 'not-yet' })

/** A start: the copy opened again (its late indexes there, as two minutes after the first open), its pages out of the OS cache. */
async function restart(): Promise<void> {
  await wiring.closeSearchV2Index()
  store._resetSearchReplicaStoreForTesting({ totalMb: () => 64_000, macAway: async () => false, model: () => MODEL })
  // The open itself (its version gates and late indexes) is not what this test drives.
  const index = wiring.getSearchV2Index()
  await buildLateIndexesNow()
  expect(hasIndex(index.db, DOC_HEAD)).toBe(true)
  expect(await evictFromOsCache([file, `${file}-wal`]), 'the OS cache could not be emptied on this filesystem (tmpfs?)').toBe(true)
}

describe.skipIf(process.platform !== 'linux')('synchronous SQLite on a follower\'s loop thread: its search copy\'s stamps at a start', () => {
  it('the full pass after a start: every stamp read, none on the loop past the budget', async () => {
    await restart()
    _setLoopSqliteStorageClockForTesting()
    try {
      const r = await drive('status', status)
      expect(r).toMatchObject({ ok: true, enabled: true, inSync: false })
      // Every stamped doc of a kind the copy keeps is in the map (the fixture's notes are no file under the home: no key).
      const keyed = Math.round(SEARCH_DOCS * 4 / 5)
      expect((r as { docs?: number }).docs).toBe(keyed)
    } finally {
      _setLoopSqliteStorageClockForTesting(null)
    }
  }, 300_000)

  it('a round after many docs were written here: their stamps read again, none on the loop past the budget', async () => {
    const index = wiring.getSearchV2Index()
    // Docs this box wrote while the Mac was away, spread over the copy: each write drops the doc's stamp.
    const written: number[] = []
    for (let id = 7; id <= SEARCH_DOCS && written.length < 500; id += 43) written.push(id)
    const rows = index.db.prepare(`SELECT id, kind, ref, title, updated_at FROM doc WHERE id IN (${written.map(() => '?').join(',')})`).all(...written) as Array<{ id: number; kind: string; ref: string; title: string; updated_at: number }>
    for (const d of rows) index.upsert({ kind: d.kind, ref: d.ref, title: `${d.title} (edited here)`, updatedAt: d.updated_at + 1 })
    expect(await evictFromOsCache([file, `${file}-wal`])).toBe(true)
    _setLoopSqliteStorageClockForTesting()
    try {
      const r = await drive('status', status)
      // The written docs have no stamp now: the map lost the keyed ones among them.
      const keyedWritten = rows.filter((d) => d.kind !== 'note').length
      expect((r as { docs?: number }).docs).toBe(Math.round(SEARCH_DOCS * 4 / 5) - keyedWritten)
    } finally {
      _setLoopSqliteStorageClockForTesting(null)
    }
  }, 300_000)

  it('every caller over the budget is in BASELINE, at most that many times, and BASELINE holds no caller that is not', () => {
    const { problems, report } = loopVerdict(seen, BASELINE)
    console.info(report)
    expect(problems, `${problems.join('\n')}\n\n${report}`).toEqual([])
  })
})
