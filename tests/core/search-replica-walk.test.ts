/**
 * The search copy's rounds on a seeded random walk (tests/core/search-replica-walk.ts says what
 * moves and what is checked after each round): changes in random order, the companion and a
 * resting host, the export worker failing and coming back, the leader restarting.
 * The short walk, on every change (quick tier); the long one is search-replica-walk-long.test.ts.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-search-replica-walk', { CLOUD_MODE: false }))
// The export reads, as they are, but for the walk's switch (search-replica-walk.ts ExportFaults):
// the read numbered `failAt` in a round rejects as a worker that failed or was late does, or every
// read from it on as when no worker can start (search-reader.ts SearchWorkerError, `reason`).
const faults = vi.hoisted(() => ({ reads: 0, failAt: null as number | null, reason: 'failed' as 'failed' | 'late' | 'unavailable' }))
vi.mock('../../src/lib/hybrid-search/search-reader.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/hybrid-search/search-reader.js')>()
  return {
    ...real,
    searchReader: (...args: Parameters<typeof real.searchReader>) => {
      const reader = real.searchReader(...args)
      return Object.assign(Object.create(reader) as typeof reader, {
        read: ((req, opts) => {
          if (req.op !== 'export') return reader.read(req, opts)
          const n = ++faults.reads
          const fails = faults.failAt !== null && (faults.reason === 'unavailable' ? n >= faults.failAt : n === faults.failAt)
          return fails
            ? Promise.reject(new real.SearchWorkerError(`the export worker ${faults.reason === 'unavailable' ? 'could not start' : 'failed a moment ago'}`, faults.reason, 1))
            : reader.read(req, opts)
        }) as typeof reader.read,
      })
    },
  }
})

import { createSearchIndex, type SearchIndex } from '../../src/lib/hybrid-search/index.js'
import * as wiring from '../../src/core/search/wiring.js'
import { _resetSearchReplicaForTesting } from '../../src/core/replication/search-replica.js'
import { _resetRoundOutagesForTesting } from '../../src/core/replication/round-outage.js'
import { runReplicaWalk } from './search-replica-walk.js'

let dir = ''
let index: SearchIndex | null = null
beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wn-replica-walk-')) })
afterEach(() => {
  index?.close()
  index = null
  faults.failAt = null
  _resetSearchReplicaForTesting()
  _resetRoundOutagesForTesting()
})
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }) })

const fresh = (seed: number): SearchIndex => (index = createSearchIndex({ dbPath: path.join(dir, `search-${seed}.sqlite`), kinds: wiring.SEARCH_V2_KIND_WEIGHTS }))

describe('the search copy over random rounds: level, nothing sent twice, nothing dropped, no wait left shown', () => {
  it('a seeded walk of 150 docs and 200 rounds', async () => {
    const report = await runReplicaWalk(fresh(20261217), faults, { seed: 20261217, docs: 150, rounds: 200 })
    expect(report.rounds).toBe(200)
    // The walk met what it is for.
    for (const f of ['none', 'failed', 'unavailable']) expect(report.faults[f] ?? 0, f).toBeGreaterThan(2)
    expect(report.restarts).toBeGreaterThan(1)
    expect(report.skippedResting).toBeGreaterThan(10)
    expect(report.synced).toBeGreaterThan(20)
    // Edits that kept some vectors, never seq 0, before the backfill wrote them all with seq 0 last.
    expect(report.partial).toBeGreaterThan(5)
  }, 240_000)
})
