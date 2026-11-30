/**
 * The Done check's read may outlast the Stop check (src/core/org/done-read.ts; 2026-11-30,
 * production: all eight reads hit the old 2.5 s deadline, so no verdict ever reached a node).
 *
 *   - a verdict inside the Stop check's wait goes back there, and the turn's end tells nothing;
 *   - a later one is told at the turn's end, once, with one model call;
 *   - no answer by the cap tells nothing, and the line is read again when written again, up to
 *     DONE_READ_TRIES reads;
 *   - with the switch off no call is made and nothing waits;
 *   - a `result` verdict tells nothing; a turn end with no Stop check reads the lines itself;
 *   - the day rows count late verdicts and timeouts apart.
 * The model is the test seam; the times are shortened through setDoneReadTimes.
 */
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-done-read'))
const sw = { on: true }
vi.mock('../../../src/core/org/done-has-result.js', async (orig) => ({ ...(await orig<object>()), doneHasResultOn: async () => sw.on }))

import { DONE_READ_TRIES, resetDoneReads, setDoneJudgeOverride, setDoneReadTimes, type LineLike, type ThreadLike } from '../../../src/core/org/done-has-result.js'
import { doneInTime, doneLateSettled, resetDoneReadsShared, startDoneRead, tellDoneLate } from '../../../src/core/org/done-read.js'
import { DONE_LATE_TAIL, resetToldRefusals } from '../../../src/core/org/reply-card-told.js'
import { CARD_STOP_LINES } from '../../../src/core/org/reply-card-stop.js'
import { clearRiding, pendingRiding } from '../../../src/core/sessions/status-riding.js'
import { resetLineAsks } from '../../../src/core/sessions/status-thread-asked.js'
import { normalizeAudit, recordDoneReads, countsView } from '../../../src/core/org/thread-audit-store.js'

const TASK = 'orchard-done-read'
const SID = 'orchard-done-session'
const POTS = 'th-00000000d1'
const HANDED = 'Handed to the nursery task; it reports back here.'
const THREADS: ThreadLike[] = [{ id: POTS, title: 'Clay pots', state: 'working', messages: [{ text: 'Buy a dozen clay pots.', via: 'chat' }] }]
const LINES: LineLike[] = [{ thread: POTS, state: 'answered', summary: HANDED }]
const END = '2026-11-30T09:00:00.000Z'

const model = { calls: 0 }
/** The model answers `kind` for every card after `ms`; never, with `ms` null. */
function answers(kind: string, ms: number | null): void {
  setDoneJudgeOverride((input) => {
    model.calls++
    if (ms === null) return new Promise(() => {})
    const ids = input.split('\n').filter((l) => l.startsWith('{')).map((l) => (JSON.parse(l) as { id: string }).id)
    return new Promise((r) => setTimeout(() => r(ids.map((id) => JSON.stringify({ id, kind, why: 'by its words' })).join('\n')), ms))
  })
}

const late = async () => { tellDoneLate({ taskId: TASK, sessionId: SID, threads: THREADS, lines: LINES, turnEnd: END }); await doneLateSettled(SID) }

beforeEach(() => {
  sw.on = true
  model.calls = 0
  resetDoneReads()
  resetDoneReadsShared()
  resetToldRefusals()
  resetLineAsks()
  clearRiding()
  setDoneReadTimes({ capMs: 600, stopWaitMs: 100 })
})
afterAll(() => { setDoneJudgeOverride(null); setDoneReadTimes() })

describe('the Done check read, shared by the Stop check and the turn\'s end', () => {
  it('a verdict inside the Stop check\'s wait goes back there; the turn\'s end tells nothing', async () => {
    answers('handed', 10)
    const read = await startDoneRead(TASK, SID, THREADS, LINES, true)
    expect([...(await doneInTime(read)).keys()]).toEqual([POTS])
    await late()
    expect(pendingRiding(SID)).toBeNull()
    expect(model.calls).toBe(1)
  })

  it('a verdict after it is told at the turn\'s end, once, with one model call', async () => {
    answers('handed', 250)
    const read = await startDoneRead(TASK, SID, THREADS, LINES, true)
    expect((await doneInTime(read)).size).toBe(0)
    await late()
    const told = pendingRiding(SID)
    expect(told?.text).toContain(CARD_STOP_LINES.nothing(POTS, 'handed'))
    expect(told?.text).toContain(DONE_LATE_TAIL)
    told!.markTold()
    // The same turn end again, or a later one with the same line: no second read, nothing told again.
    await late()
    expect(pendingRiding(SID)).toBeNull()
    expect(model.calls).toBe(1)
  })

  it('no answer by the cap tells nothing; the line is read again when written again, up to its limit', async () => {
    answers('handed', null)
    const read = await startDoneRead(TASK, SID, THREADS, LINES, true)
    expect((await doneInTime(read)).size).toBe(0)
    await late()
    expect(pendingRiding(SID)).toBeNull()
    expect(model.calls).toBe(1)
    for (let i = 1; i < DONE_READ_TRIES; i++) await late()
    expect(model.calls).toBe(DONE_READ_TRIES)
    expect(await startDoneRead(TASK, SID, THREADS, LINES, true)).toBeNull()
    expect(model.calls).toBe(DONE_READ_TRIES)
  }, 10_000)

  it('the switch off: no call, no read, and the turn\'s end tells nothing', async () => {
    sw.on = false
    answers('handed', 0)
    expect(await startDoneRead(TASK, SID, THREADS, LINES, true)).toBeNull()
    const t0 = Date.now()
    await late()
    expect(Date.now() - t0).toBeLessThan(100)
    expect(model.calls).toBe(0)
    expect(pendingRiding(SID)).toBeNull()
  })

  it('a result tells nothing; a turn end with no Stop check reads the lines itself, once', async () => {
    answers('result', 200)
    await late()
    expect(model.calls).toBe(1)
    expect(pendingRiding(SID)).toBeNull()
    resetDoneReads()
    answers('handed', 200)
    await late()
    expect(model.calls).toBe(2)
    expect(pendingRiding(SID)?.text).toContain(CARD_STOP_LINES.nothing(POTS, 'handed'))
  })

  it('the day rows count late verdicts and timeouts apart', () => {
    const now = Date.parse(END)
    let f = recordDoneReads(normalizeAudit(null), TASK, ['handed'], 3000, now, { late: true })
    f = recordDoneReads(f, TASK, ['none'], 8000, now, { timedOut: true })
    f = recordDoneReads(f, TASK, ['result'], 900, now)
    const t = countsView(f, { days: 1, task: TASK }, now).totals
    expect(t).toMatchObject({ done: { handed: 1, none: 1, result: 1 }, doneLate: 1, doneTimedOut: 1, doneMs: 11_900 })
  })
})
