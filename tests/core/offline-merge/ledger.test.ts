/**
 * The applied-ops ledger (src/core/offline-merge/ledger.ts), on a real sqlite file in a
 * temp home, alone and under the real drain (runOfflineHandover over journal-v2):
 *   - the key carries the host: host A and host B both holding `v1-<hash>` style ids
 *     from different journals apply both;
 *   - the same op id with a new rev applies (a coalesced save appended rev + 1);
 *   - two requests with the same op id, the second sent while the first is still in
 *     its handler, apply once and both get the first answer; a drain record whose op a
 *     forward is still applying waits for it and then applies nothing;
 *   - rows expire after 30 days, and a timer's small batches delete them, never a write.
 */
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ledger'))
vi.mock('../../../src/core/sessions/session-send-core.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/sessions/session-send-core.js')>()),
  deliverToSession: vi.fn(async () => ({ delivery: 'queued' })),
}))

import {
  LEDGER_TTL_MS, lookupApplied, PRUNE_STEP_GAP_MS, PRUNE_SWEEP_EVERY_MS, recordApplied, reserveOp, runPruneStep, settleOpsInFlight, _pruneSettledForTesting,
  _setLedgerFileForTesting, _setPruneReadAheadForTesting, _stopPruneTimerForTesting,
} from '../../../src/core/offline-merge/ledger.js'
import { runOfflineHandover, _resetOfflineHandoverForTesting, _setHandoverBackoffForTesting } from '../../../src/core/offline-handover.js'
import { addTask, getTask } from '../../../src/core/task-manager.js'
import { closeDb } from '../../../src/core/task-db.js'
import { _resetHostClocksForTesting, _setHostClockForTesting } from '../../../src/core/offline-merge/host-clock.js'
import { fieldTimeOf } from '../../../src/core/task-field-times.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import { __resetBackgroundTurnsForTest, WAKE_QUIET_MS, wakeWindowOpen } from '../../../src/core/background-turns.js'
import { __resetSleepLedgerForTest } from '../../../src/lib/sleep-ledger.js'
import Database from '../../../src/lib/sqlite.js'
import path from 'node:path'

const SID = 'dddddddd-4444-4444-8444-444444444444'
let seq = 0

function rec(taskId: string, opId: string, value: unknown, rev = 1, field = 'priority', base: unknown = 'none'): Record<string, unknown> & { seq: number } {
  return { v: 2, seq: ++seq, at: Date.now(), kind: 'task-fields', opId, rev, actor: { kind: 'session', sid: SID }, op: 'task_update', taskId, fields: { [field]: { base, value } } }
}

async function drain(host: string, records: Array<Record<string, unknown> & { seq: number }>): Promise<number[]> {
  const acked: number[] = []
  let handed = false
  await runOfflineHandover({
    hostKey: host, journalV2: true,
    send: async (cmd, params) => {
      if (cmd === 'offline.ack') { acked.push(...((params?.seqs as number[]) ?? [])); return { ok: true } }
      if (cmd === 'offline.drain') { const r = handed ? [] : records; handed = true; return { ok: true, records: r, now: Date.now() } }
      return { ok: true }
    },
  })
  return acked
}

beforeEach(() => {
  _resetOfflineHandoverForTesting()
  _resetHostClocksForTesting()
  _setHandoverBackoffForTesting([])
})

afterAll(() => {
  _setHandoverBackoffForTesting(null)
  _setLedgerFileForTesting(null)
  closeDb()
})

describe('applied-ops ledger', () => {
  it('cross-host: host A and host B both with v1-style ids from different journals apply both', async () => {
    const a = (await addTask({ title: 'On marina', project: 'Acme' })).task.id
    const b = (await addTask({ title: 'On acme', project: 'Acme' })).task.id
    const sameId = 'v1-0123456789abcdef'
    expect(await drain('marina', [rec(a, sameId, 'immediate')])).toHaveLength(1)
    expect(await drain('acme', [rec(b, sameId, 'backlog')])).toHaveLength(1)
    expect((await getTask(a)).priority).toBe('immediate')
    expect((await getTask(b)).priority).toBe('backlog')
    expect(lookupApplied({ hostKey: 'marina', home: WALNUT_HOME, opId: sameId, rev: 1 })).toMatchObject({ outcome: 'applied' })
    expect(lookupApplied({ hostKey: 'acme', home: WALNUT_HOME, opId: sameId, rev: 1 })).toMatchObject({ outcome: 'applied' })
    // The same host again: the ledger has it, nothing is applied.
    await drain('marina', [rec(a, sameId, 'important')])
    expect((await getTask(a)).priority).toBe('immediate')
  })

  it('the same op id with a new rev applies', async () => {
    const id = (await addTask({ title: 'Coalesced', project: 'Acme' })).task.id
    _setHostClockForTesting('marina', 0)
    await drain('marina', [rec(id, 'op-coalesce-0001', 'immediate', 1, 'title', 'Coalesced')])
    // Rev 2 writes over the title rev 1 set, from the same base: both changed, so it wins only when
    // it is newer than rev 1's stamp (a tie keeps the Mac's). Made so by construction, never by the
    // clock having moved between the two drains.
    const rev1At = fieldTimeOf(await getTask(id), 'title')
    await drain('marina', [{ ...rec(id, 'op-coalesce-0001', 'Coalesced twice', 2, 'title', 'Coalesced'), at: rev1At + 1 }])
    expect((await getTask(id)).title).toBe('Coalesced twice')
  })

  it('two requests with the same op id, the second while the first is in its handler: one apply, both get the first answer', async () => {
    const key = { hostKey: 'local', home: WALNUT_HOME, opId: 'op-inflight-ledger', rev: 1 }
    const first = reserveOp(key)
    expect(first.owner).toBe(true)
    const second = reserveOp(key)
    expect(second.owner).toBe(false)
    let applies = 0
    if (first.owner) { applies++; recordApplied(key, { outcome: 'applied', status: 201, body: '{"n":1}' }); first.finish({ outcome: 'applied', status: 201, body: '{"n":1}' }) }
    if (!second.owner) expect(await second.wait).toMatchObject({ status: 201, body: '{"n":1}' })
    expect(applies).toBe(1)
    // Once finished, a new request with the id is the owner again, and reads the stored answer first.
    expect(lookupApplied(key)).toMatchObject({ status: 201 })
  })

  it('settleOpsInFlight waits for the writes still running to record, and answers how many still run after its wait', async () => {
    expect(await settleOpsInFlight(10)).toBe(0)
    const key = { hostKey: 'local', home: WALNUT_HOME, opId: 'op-settle-ledger', rev: 1 }
    const held = reserveOp(key)
    expect(held.owner).toBe(true)
    expect(await settleOpsInFlight(10)).toBe(1)
    setTimeout(() => { if (held.owner) held.finish({ outcome: 'applied', status: 201, body: '{}' }) }, 20)
    expect(await settleOpsInFlight(5_000)).toBe(0)
  })

  it('a drain record whose op a forward is still applying waits for it, then applies nothing', async () => {
    const id = (await addTask({ title: 'Raced', project: 'Acme' })).task.id
    const key = { hostKey: 'marina', home: WALNUT_HOME, opId: 'op-forward-race1', rev: 1 }
    const forward = reserveOp(key)
    expect(forward.owner).toBe(true)
    const draining = drain('marina', [rec(id, 'op-forward-race1', 'immediate')])
    await new Promise((r) => setTimeout(r, 100))
    expect((await getTask(id)).priority).not.toBe('immediate')
    // The forward applies and records it (the middleware does this when its handler ends).
    recordApplied(key, { outcome: 'applied', status: 200 })
    if (forward.owner) forward.finish({ outcome: 'applied', status: 200 })
    expect(await draining).toHaveLength(1)
    expect((await getTask(id)).priority).not.toBe('immediate')
  })

  it('a row older than 30 days reads as absent', () => {
    const key = { hostKey: 'marina', home: WALNUT_HOME, opId: 'op-old-0000001', rev: 1 }
    recordApplied(key, { outcome: 'applied' }, 1_000)
    expect(lookupApplied(key, 1_000 + LEDGER_TTL_MS - 1)).not.toBeNull()
    expect(lookupApplied(key, 1_000 + LEDGER_TTL_MS)).toBeNull()
  })

  const rowsIn = (file: string): string[] => {
    const db = new Database(file, { readonly: true })
    try { return (db.prepare('SELECT op_id FROM applied_ops ORDER BY op_id').all() as { op_id: string }[]).map((r) => r.op_id) } finally { db.close() }
  }
  const pruneKey = (opId: string) => ({ hostKey: 'marina', home: WALNUT_HOME, opId, rev: 1 })

  // 2026-12-12: the prune ran inside the first write after a start and held the loop 1,803 ms.
  // 2026-12-30: taken out hour by hour, the rows with random ids cost the disk a page each.
  it('a write never deletes; a sweep begins a month after the oldest row is due, in batches, and takes out every row past 30 days', async () => {
    const now = Date.now()
    const file = path.join(WALNUT_HOME, 'cache', 'applied-ops-prune.sqlite')
    _setLedgerFileForTesting(file)
    try {
      const due = Array.from({ length: 150 }, (_, i) => `op-due-${String((i * 67) % 150).padStart(3, '0')}`)
      const kept = Array.from({ length: 10 }, (_, i) => `op-due-${String(i * 15).padStart(3, '0')}-kept`)
      due.forEach((id, i) => recordApplied(pruneKey(id), { outcome: 'applied' }, now - LEDGER_TTL_MS - 1_000 - i))
      for (const id of kept) recordApplied(pruneKey(id), { outcome: 'applied' }, now - 1_000)
      _stopPruneTimerForTesting()
      expect(await runPruneStep(now)).toBe('done')
      expect(rowsIn(file)).toHaveLength(160)
      expect(lookupApplied(pruneKey(due[0]), now)).toBeNull()

      recordApplied(pruneKey('op-oldest'), { outcome: 'applied' }, now - LEDGER_TTL_MS - PRUNE_SWEEP_EVERY_MS - 1)
      expect(await runPruneStep(now)).toBe('more')
      // The first in the order of the keys, whatever their age, and no more than a batch.
      const first = rowsIn(file).length
      expect(first).toBeLessThan(161)
      expect(first).toBeGreaterThanOrEqual(161 - 8)
      expect(rowsIn(file)).not.toContain('op-due-000')
      // Recorded again after it was found: kept.
      recordApplied(pruneKey('op-due-060'), { outcome: 'applied' }, now)
      let steps = 1
      while (await runPruneStep(now) === 'more') steps++
      expect(steps).toBeLessThanOrEqual(152)
      expect(rowsIn(file)).toEqual([...kept, 'op-due-060'].sort())
      expect(await runPruneStep(now)).toBe('done')
    } finally {
      _setLedgerFileForTesting(null)
    }
  })

  it('a sweep a restart cut short goes on where it stood, though no row is a month past due any more', async () => {
    const now = Date.now()
    const file = path.join(WALNUT_HOME, 'cache', 'applied-ops-sweep.sqlite')
    _setLedgerFileForTesting(file)
    try {
      recordApplied(pruneKey('op-000'), { outcome: 'applied' }, now - LEDGER_TTL_MS - PRUNE_SWEEP_EVERY_MS - 1)
      for (let i = 1; i < 200; i++) recordApplied(pruneKey(`op-${String(i).padStart(3, '0')}`), { outcome: 'applied' }, now - LEDGER_TTL_MS - 1_000)
      _stopPruneTimerForTesting()
      while (rowsIn(file).length > 90) expect(await runPruneStep(now)).toBe('more')
      const left = rowsIn(file)
      _setLedgerFileForTesting(null)
      _setLedgerFileForTesting(file)
      const from: unknown[] = []
      _setPruneReadAheadForTesting(async (_db, _cutoff, after) => { from.push(after?.[2]); return [] })
      expect(await runPruneStep(now)).toBe('done')
      _stopPruneTimerForTesting()
      // At most the rows of one read are looked for again.
      expect(from).toEqual(['op-063'])
      expect(rowsIn(file)).toEqual(left)
    } finally {
      _setPruneReadAheadForTesting(null)
      _setLedgerFileForTesting(null)
    }
  })

  // Review of 2026-12-12: a read ahead that kept failing started a worker before every batch.
  it('a read ahead that fails ends the pass and deletes nothing; the next pass goes on', async () => {
    const now = Date.now()
    const file = path.join(WALNUT_HOME, 'cache', 'applied-ops-read-ahead.sqlite')
    _setLedgerFileForTesting(file)
    try {
      for (let i = 0; i < 30; i++) recordApplied(pruneKey(`op-ahead-${i}`), { outcome: 'applied' }, now - LEDGER_TTL_MS - PRUNE_SWEEP_EVERY_MS - 60_000)
      _stopPruneTimerForTesting()
      _setPruneReadAheadForTesting(async () => { throw new Error('the worker did not start') })
      expect(await runPruneStep(now)).toBe('failed')
      expect(rowsIn(file)).toHaveLength(30)
      _setPruneReadAheadForTesting(null)
      while (await runPruneStep(now) === 'more') { /* the next batch */ }
      expect(rowsIn(file)).toEqual([])
    } finally {
      _setPruneReadAheadForTesting(null)
      _setLedgerFileForTesting(null)
    }
  })

  it('the prune\'s timer starts when the ledger opens and runs its batches until no row is due', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const file = path.join(WALNUT_HOME, 'cache', 'applied-ops-timer.sqlite')
    try {
      _setLedgerFileForTesting(file)
      const now = Date.now()
      for (let i = 0; i < 30; i++) recordApplied({ hostKey: 'marina', home: WALNUT_HOME, opId: `op-timer-${i}`, rev: 1 }, { outcome: 'applied' }, now - LEDGER_TTL_MS - PRUNE_SWEEP_EVERY_MS - 60_000)
      recordApplied({ hostKey: 'marina', home: WALNUT_HOME, opId: 'op-timer-fresh', rev: 1 }, { outcome: 'applied' })
      const count = () => {
        const db = new Database(file, { readonly: true })
        try { return (db.prepare('SELECT count(*) AS n FROM applied_ops').get() as { n: number }).n } finally { db.close() }
      }
      expect(count()).toBe(31)
      // Each batch reads its rows ahead on a worker first (real time): settled before the count.
      await vi.advanceTimersByTimeAsync(60_000)
      await _pruneSettledForTesting()
      expect(count()).toBeLessThan(31)
      // A batch at a time, at least a row each, until none is due.
      for (let i = 0; i < 30 && count() > 1; i++) { await vi.advanceTimersByTimeAsync(PRUNE_STEP_GAP_MS); await _pruneSettledForTesting() }
      expect(count()).toBe(1)
    } finally {
      _setLedgerFileForTesting(null)
      vi.useRealTimers()
    }
  })

  // 2026-12-15T06:29Z, 7 to 17 s after the Mac woke: three batches held the loop 277, 251 and 22 ms.
  it('a prune step that came due while the machine slept waits for its background turn after the wake', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    let slept = 0
    __resetSleepLedgerForTest({ now: () => Date.now(), monoNow: () => Date.now() - slept })
    __resetBackgroundTurnsForTest(true)
    const file = path.join(WALNUT_HOME, 'cache', 'applied-ops-wake.sqlite')
    try {
      _setLedgerFileForTesting(file)
      const now = Date.now()
      for (let i = 0; i < 6; i++) recordApplied({ hostKey: 'marina', home: WALNUT_HOME, opId: `op-wake-${i}`, rev: 1 }, { outcome: 'applied' }, now - LEDGER_TTL_MS - PRUNE_SWEEP_EVERY_MS - 60_000)
      const count = () => {
        const db = new Database(file, { readonly: true })
        try { return (db.prepare('SELECT count(*) AS n FROM applied_ops').get() as { n: number }).n } finally { db.close() }
      }
      await vi.advanceTimersByTimeAsync(60_000 - 1)
      // The machine sleeps two hours: the wall clock moves, the monotonic one does not. The step, long due, fires at the wake.
      slept += 2 * 60 * 60_000
      vi.setSystemTime(Date.now() + 2 * 60 * 60_000)
      await vi.advanceTimersByTimeAsync(1)
      expect(wakeWindowOpen()).toBe(true)
      await vi.advanceTimersByTimeAsync(WAKE_QUIET_MS - 2)
      expect(count()).toBe(6)
      await vi.advanceTimersByTimeAsync(2)
      await _pruneSettledForTesting()
      expect(count()).toBeLessThan(6)
    } finally {
      _setLedgerFileForTesting(null)
      __resetBackgroundTurnsForTest()
      __resetSleepLedgerForTest(null)
      vi.useRealTimers()
    }
  })
})
