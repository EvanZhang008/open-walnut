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
 *   - the day rows count late verdicts and timeouts apart;
 *   - review of 2026-11-30: two Stop checks in one turn, however far apart, lose no verdict; a
 *     verdict is skipped at the turn's end only where its check really sent it back, decided after
 *     the check said so (a turn's end that comes while the check is still running, a check that
 *     gave up after the verdict); a rewritten line is never told the old text's verdict; a read that
 *     made no model call costs no try.
 * The model is the test seam; the times are shortened through setDoneReadTimes.
 */
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-done-read'))
const sw = { on: true }
vi.mock('../../../src/core/org/done-has-result.js', async (orig) => ({ ...(await orig<object>()), doneHasResultOn: async () => sw.on }))

import { DONE_READ_TRIES, doneCardsToRead, doneReadKind, noteDoneRead, resetDoneReads, setDoneJudgeOverride, setDoneReadTimes, type LineLike, type ThreadLike } from '../../../src/core/org/done-has-result.js'
import { doneInTime, doneVerdictsFirst, doneLateSettled, resetDoneReadsShared, sentAtStop, startDoneRead, stopCheckEnded, stopCheckHeard, tellDoneLate, toldAtStop } from '../../../src/core/org/done-read.js'
import { DONE_HANDED_LATE_TAIL, DONE_LATE_TAIL, DONE_UNDONE_TAIL, resetToldRefusals } from '../../../src/core/org/reply-card-told.js'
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
const HOSE = 'th-00000000d2'
const THREADS2: ThreadLike[] = [...THREADS, { id: HOSE, title: 'Garden hose', state: 'working', messages: [{ text: 'Which hose length fits?', via: 'chat' }] }]
const HOSE_LINE: LineLike = { thread: HOSE, state: 'answered', summary: 'Asked the shop; it reports back here.' }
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

const late = async (lines: LineLike[] = LINES, turnEnd = END) => { tellDoneLate({ taskId: TASK, sessionId: SID, threads: THREADS2, lines, turnEnd }); await doneLateSettled(SID) }
/** A Stop check, as reply-card-stop.ts runs one: begin the read, wait its share, say what went back. */
async function stopCheck(lines: LineLike[], sendBack: boolean): Promise<Map<string, unknown>> {
  const check = {}
  const read = await startDoneRead(TASK, SID, THREADS2, lines, check)
  const inTime = await doneInTime(read)
  sentAtStop(read, sendBack ? [...inTime.keys()] : [])
  stopCheckEnded(check)
  return inTime
}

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
    answers('merged', 10)
    expect([...(await stopCheck(LINES, true)).keys()]).toEqual([POTS])
    await late()
    expect(pendingRiding(SID)).toBeNull()
    expect(model.calls).toBe(1)
  })

  it('a verdict after it is told at the turn\'s end, once, with one model call', async () => {
    answers('merged', 250)
    expect((await stopCheck(LINES, true)).size).toBe(0)
    await late()
    const told = pendingRiding(SID)
    expect(told?.text).toContain(CARD_STOP_LINES.nothing(POTS, 'merged'))
    expect(told?.text).toContain(DONE_LATE_TAIL)
    told!.markTold()
    // What the late read said is kept for the line's kind (status-threads.ts), as an in-time one is.
    expect(doneReadKind(TASK, POTS, HANDED)).toBe('merged')
    // The same turn end again, or a later one with the same line: no second read, nothing told again.
    await late()
    expect(pendingRiding(SID)).toBeNull()
    expect(model.calls).toBe(1)
  })

  it('no answer by the cap tells nothing; the line is read again when written again, up to its limit', async () => {
    answers('merged', null)
    expect((await stopCheck(LINES, true)).size).toBe(0)
    await late()
    expect(pendingRiding(SID)).toBeNull()
    expect(model.calls).toBe(1)
    // No answer is no kind: the line stays unread.
    expect(doneReadKind(TASK, POTS, HANDED)).toBeUndefined()
    for (let i = 1; i < DONE_READ_TRIES; i++) await late()
    expect(model.calls).toBe(DONE_READ_TRIES)
    expect(await startDoneRead(TASK, SID, THREADS, LINES, {})).toBeNull()
    expect(model.calls).toBe(DONE_READ_TRIES)
  }, 10_000)

  it('the switch off: no call, no read, and the turn\'s end tells nothing', async () => {
    sw.on = false
    // A model that never answers and a ten-minute cap: a turn's end that read would never return.
    setDoneReadTimes({ capMs: 600_000, stopWaitMs: 100 })
    answers('merged', null)
    expect(await startDoneRead(TASK, SID, THREADS, LINES, {})).toBeNull()
    await late()
    expect(model.calls).toBe(0)
    expect(pendingRiding(SID)).toBeNull()
  })

  it('a result tells nothing; a turn end with no Stop check reads the lines itself, once', async () => {
    answers('result', 200)
    await late()
    expect(model.calls).toBe(1)
    expect(pendingRiding(SID)).toBeNull()
    resetDoneReads()
    answers('merged', 200)
    await late()
    expect(model.calls).toBe(2)
    expect(pendingRiding(SID)?.text).toContain(CARD_STOP_LINES.nothing(POTS, 'merged'))
  })

  it('two Stop checks in one turn, further apart than twice the cap: the first one\'s late verdict is still told', async () => {
    answers('merged', 250)
    expect((await stopCheck(LINES, true)).size).toBe(0)
    // The session was sent back for another reason and took its time; it keeps the line and adds one.
    await new Promise((r) => setTimeout(r, 2 * 600 + 300))
    await stopCheck([...LINES, HOSE_LINE], true)
    await late([...LINES, HOSE_LINE])
    const told = pendingRiding(SID)?.text ?? ''
    expect(told).toContain(CARD_STOP_LINES.nothing(POTS, 'merged'))
    expect(told).toContain(CARD_STOP_LINES.nothing(HOSE, 'merged'))
    expect(model.calls).toBe(2)
  }, 10_000)

  it('a turn\'s end that comes while its Stop check still runs: a verdict the check sends back is not told again', async () => {
    answers('merged', 10)
    const check = {}
    const read = await startDoneRead(TASK, SID, THREADS, LINES, check)
    // The turn ends first; the read answers; only then the check says it sent the verdict back.
    tellDoneLate({ taskId: TASK, sessionId: SID, threads: THREADS, lines: LINES, turnEnd: END })
    const inTime = await doneInTime(read)
    await new Promise((r) => setTimeout(r, 50))
    sentAtStop(read, inTime.keys())
    stopCheckEnded(check)
    await doneLateSettled(SID)
    expect(pendingRiding(SID)).toBeNull()
    expect(model.calls).toBe(1)
  })

  it('a check that gave up after the verdict came (it sent nothing back): told at the turn\'s end', async () => {
    answers('merged', 10)
    const check = {}
    const read = await startDoneRead(TASK, SID, THREADS, LINES, check)
    tellDoneLate({ taskId: TASK, sessionId: SID, threads: THREADS, lines: LINES, turnEnd: END })
    expect((await doneInTime(read)).size).toBe(1)
    // Gave up: it ends without saying it sent anything.
    stopCheckEnded(check)
    await doneLateSettled(SID)
    expect(pendingRiding(SID)?.text).toContain(CARD_STOP_LINES.nothing(POTS, 'merged'))
  })

  it('a line rewritten after its read: the old text\'s verdict is never told, the new text is read on its own', async () => {
    answers('merged', 250)
    expect((await stopCheck(LINES, true)).size).toBe(0)
    answers('result', 10)
    await late([{ thread: POTS, state: 'answered', summary: 'Bought 12 clay pots; the receipt is in the shed.' }])
    expect(pendingRiding(SID)).toBeNull()
    expect(model.calls).toBe(2)
  })

  it('a verdict of handed on a line the write held is not told again at the turn\'s end (doneVerdictsFirst, 2026-12-12)', async () => {
    answers('handed', 250)
    expect((await stopCheck(LINES, true)).size).toBe(0)
    // The turn's end waits for the read before it writes, so the verdict is known to the write.
    expect([...(await doneVerdictsFirst(TASK, SID, THREADS2, LINES))]).toEqual([])
    expect(doneReadKind(TASK, POTS, HANDED)).toBe('handed')
    tellDoneLate({ taskId: TASK, sessionId: SID, threads: THREADS2, lines: LINES, turnEnd: END, held: new Set([POTS]) })
    await doneLateSettled(SID)
    expect(pendingRiding(SID)).toBeNull()
    expect(model.calls).toBe(1)
  })

  it('a verdict of handed on a line the write did not hold (its id a merge of the turn moved) is still told (review r1 of the fix, m2)', async () => {
    answers('handed', 250)
    expect((await stopCheck(LINES, true)).size).toBe(0)
    await doneVerdictsFirst(TASK, SID, THREADS2, LINES)
    tellDoneLate({ taskId: TASK, sessionId: SID, threads: THREADS2, lines: LINES, turnEnd: END, held: new Set() })
    await doneLateSettled(SID)
    expect(pendingRiding(SID)?.text).toContain(CARD_STOP_LINES.nothing(POTS, 'handed'))
  })

  it('the turn\'s end waits for a read slower than its bound only to the bound: the line is late (review r1 of the fix, B1)', async () => {
    // The model never answers and its cap is past the test's timeout: a wait for the read outlasts the test (tests/helpers/wall-clock-bound.ts).
    setDoneReadTimes({ capMs: 600_000, stopWaitMs: 100, turnWaitMs: 150 })
    answers('handed', null)
    const t0 = Date.now()
    const lateLines = await doneVerdictsFirst(TASK, SID, THREADS2, LINES)
    expect(Date.now() - t0).toBeGreaterThanOrEqual(140)
    expect([...lateLines]).toEqual([POTS])
    expect(doneReadKind(TASK, POTS, HANDED)).toBeUndefined()
    // An explicit bound already past: no wait at all. The default wait is made longer than the test, so taking it, or the read's, outlasts the test.
    setDoneReadTimes({ capMs: 600_000, stopWaitMs: 100, turnWaitMs: 600_000 })
    expect([...(await doneVerdictsFirst(TASK, SID, THREADS2, LINES, Date.now() - 1))]).toEqual([POTS])
  })

  it('a verdict the Stop check sent back is told at the turn\'s end no second time only when a later Stop check proves the session heard it (M3)', async () => {
    answers('handed', 10)
    stopCheckHeard(SID)
    expect([...(await stopCheck(LINES, true)).keys()]).toEqual([POTS])
    // The hook may have timed out: no later Stop check, so the turn's end still tells.
    expect([...toldAtStop(TASK, SID, LINES)]).toEqual([])
    stopCheckHeard(SID)
    expect([...toldAtStop(TASK, SID, LINES)]).toEqual([POTS])
    // A line rewritten since is another line: its nothing_to_read is told.
    expect([...toldAtStop(TASK, SID, [{ thread: POTS, state: 'answered', summary: 'Passed to the nursery.' }])]).toEqual([])
  })

  it('a late handed verdict once told holds the same line again with no second telling; a new wording is told anew (the verdict always wins, 2026-12-12)', async () => {
    answers('handed', 250)
    expect((await stopCheck(LINES, true)).size).toBe(0)
    await late()
    const told = pendingRiding(SID)
    expect(told?.text).toContain(CARD_STOP_LINES.nothing(POTS, 'handed'))
    // Not undone (no write of the line known here): it stays, and the same line again is still held.
    expect(told?.text).toContain(DONE_HANDED_LATE_TAIL)
    expect(told?.text).not.toContain(DONE_LATE_TAIL)
    told!.markTold()
    expect(doneReadKind(TASK, POTS, HANDED)).toBe('handed')
    // No Stop check heard since: only the late telling marks the very line as told.
    expect([...toldAtStop(TASK, SID, LINES)]).toEqual([POTS])
    expect([...toldAtStop(TASK, SID, [{ thread: POTS, state: 'answered', summary: 'Passed to the nursery.' }])]).toEqual([])
    expect(model.calls).toBe(1)
  })

  it('the tails say what is true: a late handed verdict never promises the next line is written as given', () => {
    expect(DONE_LATE_TAIL).toMatch(/taken as written/)
    expect(DONE_UNDONE_TAIL).not.toMatch(/taken as written/)
    expect(DONE_HANDED_LATE_TAIL).not.toMatch(/taken as written/)
    expect(DONE_UNDONE_TAIL).toMatch(/give the result itself/)
  })

  it('a read that made no model call (a test run, background AI off) costs no try', () => {
    const { cards, keys } = doneCardsToRead(TASK, THREADS, LINES)
    for (let i = 0; i <= DONE_READ_TRIES; i++) noteDoneRead(TASK, cards, keys, { verdicts: null, called: false, ms: 0 }, false)
    expect(doneCardsToRead(TASK, THREADS, LINES).cards).toHaveLength(1)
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
