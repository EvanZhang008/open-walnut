/**
 * The Done check's read at the turn's end (src/core/org/done-read.ts):
 *   - the write waits for the read, only to its bound; a line read `handed` by then is known to the write
 *     (2026-12-12: the verdict wins), and the write tells it;
 *   - a `handed` that comes after the write takes the line's words off again, and is told once, with one
 *     model call; when the card moved on meanwhile nothing is told;
 *   - every other verdict tells nothing (2026-12-23): a line written as given is not talked about;
 *   - no answer by the cap tells nothing, and the line is read again when written again, up to
 *     DONE_READ_TRIES reads; a read that made no model call costs no try;
 *   - with the switch off no call is made and nothing waits;
 *   - a rewritten line is never told the old text's verdict.
 * The model is the test seam; the times are shortened through setDoneReadTimes.
 */
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-done-read'))
const sw = { on: true }
vi.mock('../../../src/core/org/done-has-result.js', async (orig) => ({ ...(await orig<object>()), doneHasResultOn: async () => sw.on }))
/** The card a late verdict undoes: it still holds the line's words, or it moved on (done-turn-end.ts undoLate). */
const card = { stillHolds: true, undone: [] as string[] }
vi.mock('../../../src/core/org/done-turn-end.js', async (orig) => ({
  ...(await orig<object>()),
  undoLate: async (_task: string, thread: string) => { if (card.stillHolds) card.undone.push(thread); return card.stillHolds },
}))

import { DONE_KINDS, DONE_READ_TRIES, doneCardsToRead, doneReadKind, noteDoneRead, resetDoneReads, setDoneJudgeOverride, setDoneReadTimes, type LineLike, type ThreadLike } from '../../../src/core/org/done-has-result.js'
import { doneVerdictsFirst, doneLateSettled, resetDoneReadsShared, startDoneRead, tellDoneLate, toldLateOf } from '../../../src/core/org/done-read.js'
import type { LateUndo } from '../../../src/core/org/done-turn-end.js'
import { resetToldRefusals } from '../../../src/core/org/reply-card-told.js'
import { clearRiding, pendingRiding } from '../../../src/core/sessions/status-riding.js'
import { resetLineAsks } from '../../../src/core/sessions/status-thread-asked.js'
import { dayOf, normalizeAudit, recordDoneReads } from '../../../src/core/org/thread-audit-store.js'

const TASK = 'orchard-done-read'
const SID = 'orchard-done-session'
const POTS = 'th-00000000d1'
const HANDED = 'Handed to the nursery task; it reports back here.'
const THREADS: ThreadLike[] = [{ id: POTS, title: 'Clay pots', state: 'working', messages: [{ text: 'Buy a dozen clay pots.', via: 'chat' }] }]
const LINES: LineLike[] = [{ thread: POTS, state: 'answered', summary: HANDED }]
const REWORDED: LineLike[] = [{ thread: POTS, state: 'answered', summary: 'Bought 12 clay pots; the receipt is in the shed.' }]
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

/** A turn's end: the write waits (`waitMs`), then the late verdicts are told. Answers the threads the write went on without. */
async function turnEnd(lines: LineLike[] = LINES, held?: ReadonlySet<string>): Promise<Set<string>> {
  const late = await doneVerdictsFirst(TASK, SID, THREADS, lines)
  tellDoneLate({ taskId: TASK, sessionId: SID, threads: THREADS, lines, turnEnd: END, held, undo: new Map(lines.map((l) => [l.thread, {} as LateUndo])) })
  await doneLateSettled(SID)
  return late
}
const told = () => pendingRiding(SID)?.text ?? ''

beforeEach(() => {
  sw.on = true
  model.calls = 0
  card.stillHolds = true; card.undone = []
  resetDoneReads()
  resetDoneReadsShared()
  resetToldRefusals()
  resetLineAsks()
  clearRiding()
  setDoneReadTimes({ capMs: 600, turnWaitMs: 60 })
})
afterAll(() => { setDoneJudgeOverride(null); setDoneReadTimes() })

describe('the Done check read at the turn\'s end', () => {
  it('a verdict of handed inside the wait is known to the write, which tells it: nothing is told a second time', async () => {
    setDoneReadTimes({ capMs: 600, turnWaitMs: 500 })
    answers('handed', 10)
    expect([...(await turnEnd(LINES, new Set([POTS])))]).toEqual([])
    expect(doneReadKind(TASK, POTS, HANDED)).toBe('handed')
    expect(card.undone).toEqual([])
    expect(told()).toBe('')
    expect(model.calls).toBe(1)
  })

  it('a handed after the write takes the line off the card and is told once, with one model call', async () => {
    answers('handed', 250)
    expect([...(await turnEnd())]).toEqual([POTS])
    expect(card.undone).toEqual([POTS])
    expect(told()).toContain(POTS)
    pendingRiding(SID)!.markTold()
    expect(doneReadKind(TASK, POTS, HANDED)).toBe('handed')
    // The very line again is still held, and known as told; a new wording is not.
    expect([...toldLateOf(TASK, SID, LINES)]).toEqual([POTS])
    expect([...toldLateOf(TASK, SID, REWORDED)]).toEqual([])
    await turnEnd()
    expect(told()).toBe('')
    expect(model.calls).toBe(1)
  })

  it('a late handed whose card moved on meanwhile undoes and tells nothing', async () => {
    card.stillHolds = false
    answers('handed', 250)
    await turnEnd()
    expect(told()).toBe('')
  })

  it('every other verdict tells nothing and takes nothing off, in time or late', async () => {
    for (const kind of DONE_KINDS.filter((k) => k !== 'handed')) {
      for (const ms of [5, 150]) {
        resetDoneReads(); resetDoneReadsShared()
        answers(kind, ms)
        await turnEnd()
        expect(told(), `${kind} ${ms}`).toBe('')
        expect(card.undone, `${kind} ${ms}`).toEqual([])
      }
    }
  })

  it('no answer by the cap tells nothing; the line is read again when written again, up to its limit', async () => {
    answers('handed', null)
    await turnEnd()
    expect(told()).toBe('')
    // No answer is no kind: the line stays unread.
    expect(doneReadKind(TASK, POTS, HANDED)).toBeUndefined()
    for (let i = 1; i < DONE_READ_TRIES; i++) await turnEnd()
    expect(model.calls).toBe(DONE_READ_TRIES)
    expect(await startDoneRead(TASK, SID, THREADS, LINES)).toBeNull()
    expect(model.calls).toBe(DONE_READ_TRIES)
  }, 10_000)

  it('the switch off: no call, no wait, and the turn\'s end tells nothing', async () => {
    sw.on = false
    // A model that never answers and long times: a turn's end that read would never return.
    setDoneReadTimes({ capMs: 600_000, turnWaitMs: 600_000 })
    answers('handed', null)
    expect(await startDoneRead(TASK, SID, THREADS, LINES)).toBeNull()
    await turnEnd()
    expect(model.calls).toBe(0)
    expect(told()).toBe('')
  })

  it('a line rewritten after its read: the old text\'s verdict is never told, the new text is read on its own', async () => {
    answers('handed', 150)
    await startDoneRead(TASK, SID, THREADS, LINES)
    answers('result', 5)
    await turnEnd(REWORDED)
    expect(told()).toBe('')
    expect(card.undone).toEqual([])
    expect(model.calls).toBe(2)
  })

  it('the turn\'s end waits for a read slower than its bound only to the bound: the line is late (review r1 of the fix, B1)', async () => {
    // The model never answers and its cap is past the test's timeout: a wait for the read outlasts the test (tests/helpers/wall-clock-bound.ts).
    setDoneReadTimes({ capMs: 600_000, turnWaitMs: 150 })
    answers('handed', null)
    const t0 = Date.now()
    const lateLines = await doneVerdictsFirst(TASK, SID, THREADS, LINES)
    expect(Date.now() - t0).toBeGreaterThanOrEqual(140)
    expect([...lateLines]).toEqual([POTS])
    expect(doneReadKind(TASK, POTS, HANDED)).toBeUndefined()
    // An explicit bound already past: no wait at all. The default wait is made longer than the test, so taking it, or the read's, outlasts the test.
    setDoneReadTimes({ capMs: 600_000, turnWaitMs: 600_000 })
    expect([...(await doneVerdictsFirst(TASK, SID, THREADS, LINES, Date.now() - 1))]).toEqual([POTS])
  })

  it('a read that made no model call (a test run, background AI off) costs no try', () => {
    const { cards, keys } = doneCardsToRead(TASK, THREADS, LINES)
    for (let i = 0; i <= DONE_READ_TRIES; i++) noteDoneRead(TASK, cards, keys, { verdicts: null, called: false, ms: 0 })
    expect(doneCardsToRead(TASK, THREADS, LINES).cards).toHaveLength(1)
  })

  it('the day rows count timeouts apart', () => {
    const now = Date.parse(END)
    let f = recordDoneReads(normalizeAudit(null), TASK, ['none'], 8000, now, { timedOut: true })
    f = recordDoneReads(f, TASK, ['result'], 900, now)
    expect(f.days[dayOf(now)][TASK]).toMatchObject({ done: { none: 1, result: 1 }, doneTimedOut: 1, doneMs: 8_900 })
  })
})
