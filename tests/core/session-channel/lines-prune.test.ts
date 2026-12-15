/**
 * The prune of the queue rows a leader handed its hosts' sessions (session_host_lines,
 * src/core/session-channel/handed-sessions.ts) runs on its own timer and never inside a write.
 *
 * It ran in the first note after every start and then once an hour, one DELETE that read the whole
 * table (no index on `at`) inside the note's transaction on the loop: on the Mac, 2026-12-12 to
 * 12-15, six loop holds, all within 68 s of a wake or a start, the longest 518 ms with 13 ms of it
 * on the CPU. Now the rows are found on a worker and deleted by id in small transactions, and each
 * tick asks for a background turn (src/core/background-turns.ts), so after a wake it waits for its
 * turn. It writes nothing once a leader switch stopped this home's writes or the store closed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { eventually } from '../../helpers/wall-clock-cures.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-lines-prune'))

import { _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js'
import { closeDb, getDb, _sessionDbOpenForTesting } from '../../../src/core/session-db.js'
import {
  DUE_LINES_SQL, LINES_MS, linesNotOthers, noteLinesHanded, pruneLinesHanded,
  _linesPruneSettledForTesting, _resetLinesPruneForTesting, _setLinesPruneReadForTesting,
} from '../../../src/core/session-channel/handed-sessions.js'
import { __resetBackgroundTurnsForTest, WAKE_QUIET_MS, wakeWindowOpen } from '../../../src/core/background-turns.js'
import { __resetSleepLedgerForTest } from '../../../src/lib/sleep-ledger.js'
import { resumeLeaderClocks, stopLeaderClocks } from '../../../src/lib/leader-clocks.js'
import { WALNUT_HOME } from '../../../src/constants.js'

const DAY = 86_400_000
const ids = (): string[] => (getDb()!.prepare('SELECT id FROM session_host_lines ORDER BY id').all() as Array<{ id: string }>).map((r) => r.id)

beforeEach(async () => {
  closeDb()
  _resetSessionTrackerForTesting()
  _resetLinesPruneForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
})
afterEach(() => {
  vi.useRealTimers()
  resumeLeaderClocks()
  __resetBackgroundTurnsForTest()
  __resetSleepLedgerForTest(null)
  _resetLinesPruneForTesting()
  closeDb()
  _resetSessionTrackerForTesting()
})

describe('the prune of the handed queue rows', () => {
  it('a note never deletes: the rows past the horizon are still there after it', async () => {
    const now = Date.now()
    await noteLinesHanded('s-old', ['qm-old-1', 'qm-old-2'], now - LINES_MS - DAY)
    // The first note after a start, and one an hour later: each used to prune inside its write.
    _resetLinesPruneForTesting()
    await noteLinesHanded('s-new', ['qm-new-1'], now)
    await noteLinesHanded('s-new', ['qm-new-2'], now + 61 * 60_000)
    expect(ids()).toEqual(['qm-new-1', 'qm-new-2', 'qm-old-1', 'qm-old-2'])
  })

  it('forgets the rows past 30 days, found on a worker, and keeps the rest', async () => {
    const now = Date.now()
    const old = Array.from({ length: 250 }, (_, i) => `qm-old-${String(i).padStart(3, '0')}`)
    await noteLinesHanded('s-old', old, now - LINES_MS - 1)
    await noteLinesHanded('s-edge', ['qm-edge'], now - LINES_MS + 60_000)
    await noteLinesHanded('s-new', ['qm-new'], now)
    expect(await pruneLinesHanded(now)).toBe(250)
    expect(ids()).toEqual(['qm-edge', 'qm-new'])
    // Nothing due: nothing goes.
    expect(await pruneLinesHanded(now)).toBe(0)
    expect(linesNotOthers('s-other', ['qm-new', 'qm-edge', 'qm-old-000'], now)).toEqual(['qm-old-000'])
  })

  it('a row noted again while the worker read stays, with its new session', async () => {
    const now = Date.now()
    await noteLinesHanded('s-a', ['qm-moved', 'qm-gone'], now - LINES_MS - DAY)
    _setLinesPruneReadForTesting(async () => {
      // A redelivery lands between the read and the deletes.
      await noteLinesHanded('s-b', ['qm-moved'], now)
      return ['qm-moved', 'qm-gone']
    })
    expect(await pruneLinesHanded(now)).toBe(1)
    expect(ids()).toEqual(['qm-moved'])
    expect(linesNotOthers('s-a', ['qm-moved'], now)).toEqual([])
    expect(linesNotOthers('s-b', ['qm-moved'], now)).toEqual(['qm-moved'])
  })

  it('a read that names rows no longer due ends the prune', async () => {
    const now = Date.now()
    await noteLinesHanded('s-a', ['qm-kept'], now)
    let reads = 0
    // As many rows as a full read holds, none of them due any more: one read, not a loop.
    _setLinesPruneReadForTesting(async () => { reads++; return Array.from({ length: 2_000 }, () => 'qm-kept') })
    expect(await pruneLinesHanded(now)).toBe(0)
    expect(reads).toBe(1)
    expect(ids()).toEqual(['qm-kept'])
  })

  it('the worker\'s read touches what the deletes read: the table and each due row\'s id index entry', async () => {
    await noteLinesHanded('s-a', ['qm-1'], Date.now())
    const plan = (getDb()!.prepare(`EXPLAIN QUERY PLAN ${DUE_LINES_SQL}`).all(0, 10) as Array<{ detail: string }>).map((r) => r.detail)
    expect(plan.some((d) => /^SCAN a$/.test(d)), plan.join(' | ')).toBe(true)
    expect(plan.some((d) => /^SEARCH b USING COVERING INDEX sqlite_autoindex_session_host_lines_1 \(id=\?\)$/.test(d)), plan.join(' | ')).toBe(true)
  })

  it('the first note arms the timer: the prune runs ten minutes later, and again an hour after', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const now = Date.now()
    await noteLinesHanded('s-old', ['qm-old-1'], now - LINES_MS - DAY)
    await noteLinesHanded('s-new', ['qm-new'], now)
    await vi.advanceTimersByTimeAsync(10 * 60_000 - 1)
    await _linesPruneSettledForTesting()
    expect(ids()).toEqual(['qm-new', 'qm-old-1'])
    await vi.advanceTimersByTimeAsync(1)
    await _linesPruneSettledForTesting()
    expect(ids()).toEqual(['qm-new'])
    await noteLinesHanded('s-old', ['qm-old-2'], now - LINES_MS - DAY)
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    await _linesPruneSettledForTesting()
    expect(ids()).toEqual(['qm-new'])
  })

  it('a tick that came due while the machine slept waits for its background turn after the wake', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    let slept = 0
    __resetSleepLedgerForTest({ now: () => Date.now(), monoNow: () => Date.now() - slept })
    __resetBackgroundTurnsForTest(true)
    const now = Date.now()
    await noteLinesHanded('s-old', ['qm-old-1'], now - LINES_MS - DAY)
    await vi.advanceTimersByTimeAsync(10 * 60_000 - 1)
    // The machine sleeps two hours: the wall clock moves, the monotonic one does not. The tick, long due, fires at the wake.
    slept += 2 * 60 * 60_000
    vi.setSystemTime(Date.now() + 2 * 60 * 60_000)
    await vi.advanceTimersByTimeAsync(1)
    expect(wakeWindowOpen()).toBe(true)
    await vi.advanceTimersByTimeAsync(WAKE_QUIET_MS - 2)
    expect(ids()).toEqual(['qm-old-1'])
    await vi.advanceTimersByTimeAsync(2)
    await _linesPruneSettledForTesting()
    expect(ids()).toEqual([])
  })

  it('a leader switch that stopped this home\'s writes: the tick deletes nothing, and the next one after the resume does', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const now = Date.now()
    await noteLinesHanded('s-old', ['qm-old-1'], now - LINES_MS - DAY)
    stopLeaderClocks()
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    await _linesPruneSettledForTesting()
    expect(ids()).toEqual(['qm-old-1'])
    resumeLeaderClocks()
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    await _linesPruneSettledForTesting()
    expect(ids()).toEqual([])
  })

  it('a stop that begins while the worker reads, or between two batches, ends the prune there', async () => {
    const now = Date.now()
    const old = Array.from({ length: 250 }, (_, i) => `qm-old-${String(i).padStart(3, '0')}`)
    await noteLinesHanded('s-old', old, now - LINES_MS - 1)
    _setLinesPruneReadForTesting(async () => { stopLeaderClocks(); return old })
    expect(await pruneLinesHanded(now)).toBe(0)
    expect(ids()).toHaveLength(250)
    resumeLeaderClocks()
    // The pause between two batches waits on a timer the test holds: the stop lands in it, after the first batch (100 rows).
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    _setLinesPruneReadForTesting(async () => old)
    const pass = pruneLinesHanded(now)
    await eventually('the first batch is deleted', () => ids().length === 150)
    stopLeaderClocks()
    await vi.advanceTimersByTimeAsync(250)
    expect(await pass).toBe(100)
    expect(ids()).toHaveLength(150)
  })

  it('a store closed while the worker reads is not opened again, and a pending tick does not run', async () => {
    const now = Date.now()
    await noteLinesHanded('s-old', ['qm-old-1', 'qm-old-2'], now - LINES_MS - DAY)
    _setLinesPruneReadForTesting(async () => { closeDb(); return ['qm-old-1', 'qm-old-2'] })
    expect(await pruneLinesHanded(now)).toBe(0)
    expect(_sessionDbOpenForTesting()).toBe(false)
    expect(ids()).toEqual(['qm-old-1', 'qm-old-2'])
    // A note armed the clock; the store closes before it is due.
    _setLinesPruneReadForTesting(null)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await noteLinesHanded('s-new', ['qm-new'], now)
    closeDb()
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    await _linesPruneSettledForTesting()
    expect(_sessionDbOpenForTesting()).toBe(false)
    // The next note opens the store and arms it again.
    await noteLinesHanded('s-new', ['qm-new-2'], now)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    await _linesPruneSettledForTesting()
    expect(ids()).toEqual(['qm-new', 'qm-new-2'])
  })

  it('a worker read that failed ends the pass: no row is read on the loop instead', async () => {
    const now = Date.now()
    await noteLinesHanded('s-old', ['qm-old-1'], now - LINES_MS - DAY)
    _setLinesPruneReadForTesting(async () => null)
    expect(await pruneLinesHanded(now)).toBe(0)
    expect(ids()).toEqual(['qm-old-1'])
  })
})
