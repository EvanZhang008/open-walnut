/**
 * host_exec's line (src/core/hosts/host-exec-line.ts). 2026-12-18: one task's subagents called
 * host_exec at once at its own full four (cap=task); each call waited 20 s, was refused, and was
 * sent again 15 to 20 s later, 810 refusals in a day. Here: many calls of one task at a cap of 4
 * are each answered once, get the places in the order they came as the holders end, and a call
 * refused because its own wait was short, sent again only after its retry_after_ms, is never
 * refused again. Fake timers: every run ends at its deadline, the worst case the projection names.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_RUNNING_PER_TASK, MAX_WAITING_PER_TASK, confirmPlace, release, resetHeldMsForTest, resetRefreshesForTest, running } from '../../../src/core/hosts/host-exec-slots.js'
import { RESEND_GAP_MS, RETRY_AFTER_MAX_MS, lineLengthForTest, resetLineForTest, waitInLine, type LineAnswer, type LineCall } from '../../../src/core/hosts/host-exec-line.js'

const RUN_MS = 15_000
const HOLDER_ENDS = [10_000, 20_000, 30_000, 40_000]
const hooks = { recheck: async () => {}, look: async () => {}, lookEveryMs: 2_000, pollMs: 1_000 }

/** A run of task T that already holds a place and ends (its answer comes) after `endsIn`. */
function holder(id: string, endsIn: number): void {
  running.set(id, { taskId: 'T', owner: 'T', host: 'h', until: Date.now() + endsIn, at: 0, waitOnly: false, inCall: true })
  setTimeout(() => release(id), endsIn)
}

interface Seen { placed: string[]; refused: Array<{ id: string; at: number; retryAfterMs: number; firstRetryMs: number; capped: boolean }>; answers: Map<string, number> }

/**
 * One call of task T that may wait `waitMs`. Given a place, its run is sent at once and ends at its
 * deadline (RUN_MS); refused, `onRefused` decides what its caller does next.
 */
function call(seen: Seen, id: string, waitMs: number, onRefused?: (retryAfterMs: number) => void, more: Partial<LineCall> = {}): Promise<LineAnswer> {
  const p = waitInLine({ jobId: id, taskId: 'T', owner: 'T', host: 'h', waitOnly: false, short: false, quick: false, inCall: true, runMs: RUN_MS, waitUntil: Date.now() + waitMs, pendingMs: 75_000, ...more }, hooks)
  void p.then((a) => {
    seen.answers.set(id, (seen.answers.get(id) ?? 0) + 1)
    if ('left' in a) return
    if ('place' in a) {
      seen.placed.push(id)
      confirmPlace(id, { taskId: 'T', owner: 'T', host: 'h', until: Date.now() + RUN_MS, at: Date.now(), waitOnly: false, inCall: true, runMs: RUN_MS })
      setTimeout(() => release(id), RUN_MS)
    } else {
      expect(a.full).toBe('task')
      seen.refused.push({ id, at: Date.now(), retryAfterMs: a.retryAfterMs, firstRetryMs: a.firstRetryMs, capped: a.retryCapped })
      onRefused?.(a.retryAfterMs)
    }
  })
  return p
}

const fresh = (): Seen => ({ placed: [], refused: [], answers: new Map() })

beforeEach(() => { vi.useFakeTimers() })
afterEach(async () => {
  // Every call here has a bounded wait: let each one end before the next test, so none of them
  // wakes there and takes one of its places.
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  vi.useRealTimers(); running.clear(); resetLineForTest(); resetRefreshesForTest(); resetHeldMsForTest()
})

describe('host_exec\'s line at a full cap', () => {
  it('twelve calls at once at a cap of 4 that may wait: each answered once, none refused, places in the order they came', async () => {
    expect(MAX_RUNNING_PER_TASK).toBe(4)
    HOLDER_ENDS.forEach((ms, i) => holder(`held-${i}`, ms))
    const seen = fresh()
    const ids = Array.from({ length: 12 }, (_, i) => `c${i}`)
    for (const id of ids) void call(seen, id, 140_000)
    // A call that comes later never takes a freed place ahead of one already waiting.
    await vi.advanceTimersByTimeAsync(5_000)
    void call(seen, 'late', 140_000)
    await vi.advanceTimersByTimeAsync(200_000)
    expect(seen.refused).toEqual([])
    expect(seen.placed).toEqual([...ids, 'late'])
    expect([...seen.answers.values()].every((n) => n === 1)).toBe(true)
    expect(seen.answers.size).toBe(13)
    expect(lineLengthForTest()).toBe(0)
  })

  it('calls that may wait only 6 s are refused once each with retry_after_ms; sent again then, each runs', async () => {
    HOLDER_ENDS.forEach((ms, i) => holder(`held-${i}`, ms))
    const t0 = Date.now()
    const seen = fresh()
    const ids = Array.from({ length: 12 }, (_, i) => `c${i}`)
    for (const id of ids) {
      void call(seen, id, 6_000, (retryAfterMs) => {
        // Its caller sends it again (a new call, a new job id) only once retry_after_ms has passed.
        setTimeout(() => void call(seen, `${id}-again`, 6_000, () => { throw new Error(`${id} refused again`) }), retryAfterMs)
      })
    }
    await vi.advanceTimersByTimeAsync(400_000)
    // Nothing freed within 6 s: each first call was refused, once, at the end of its wait.
    expect(seen.refused.map((r) => r.id).sort()).toEqual([...ids].sort())
    for (const r of seen.refused) expect(r.at - t0).toBe(6_000)
    // The first in line is due when the first holder ends; each later one no sooner than the one before.
    const byId = new Map(seen.refused.map((r) => [r.id, r.retryAfterMs]))
    expect(byId.get('c0')).toBe(HOLDER_ENDS[0] - 6_000)
    const due = ids.map((id) => byId.get(id)!)
    expect(due).toEqual([...due].sort((a, b) => a - b))
    // Every call sent again after its retry_after_ms ran: no second refusal, each answered once.
    expect(seen.placed.sort()).toEqual(ids.map((id) => `${id}-again`).sort())
    expect(seen.refused).toHaveLength(12)
    expect([...seen.answers.values()].every((n) => n === 1)).toBe(true)
  })

  it('a relayed refused call its gateway asks again within the gap keeps its turn ahead of a call that came later', async () => {
    holder('held-0', 10_000)
    for (let i = 1; i < MAX_RUNNING_PER_TASK; i++) holder(`held-${i}`, 300_000)
    const seen = fresh()
    const relayed = { relayed: true, callId: 'op\u0000first' }
    void call(seen, 'first', 6_000, () => {
      // The host's gateway asks the same call again a second later, under its op id.
      setTimeout(() => void call(seen, 'first-again', 6_000, undefined, relayed), 1_000)
    }, relayed)
    await vi.advanceTimersByTimeAsync(5_000)
    void call(seen, 'later', 60_000)
    await vi.advanceTimersByTimeAsync(6_000)
    expect(RESEND_GAP_MS).toBeGreaterThan(1_000)
    expect(seen.placed).toEqual(['first-again'])
    expect(seen.answers.has('later')).toBe(false)
    expect(seen.refused.map((r) => r.id)).toEqual(['first'])
  })

  it('a kept turn never holds a free place from a live waiter', async () => {
    // The first holder ends at 7 s, while the relayed call refused at 6 s still has its turn kept (to 9 s).
    holder('held-0', 7_000)
    for (let i = 1; i < MAX_RUNNING_PER_TASK; i++) holder(`held-${i}`, 300_000)
    const seen = fresh()
    void call(seen, 'gone', 6_000, undefined, { relayed: true, callId: 'op\u0000gone' })
    await vi.advanceTimersByTimeAsync(5_000)
    void call(seen, 'later', 60_000)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(seen.refused.map((r) => r.id)).toEqual(['gone'])
    expect(seen.placed).toEqual(['later'])
    // A call not through a gateway leaves the line when refused: nothing of it is kept.
    void call(seen, 'local', 1_000)
    await vi.advanceTimersByTimeAsync(RESEND_GAP_MS + 2_000)
    expect(seen.refused.map((r) => r.id)).toEqual(['gone', 'local'])
  })

  it('a call whose caller left leaves the line at once and never takes a place', async () => {
    holder('held-0', 10_000)
    for (let i = 1; i < MAX_RUNNING_PER_TASK; i++) holder(`held-${i}`, 300_000)
    const seen = fresh()
    const gone = new AbortController()
    const left = call(seen, 'left', 140_000, undefined, { signal: gone.signal })
    void call(seen, 'stays', 140_000)
    await vi.advanceTimersByTimeAsync(3_000)
    gone.abort()
    await vi.advanceTimersByTimeAsync(1)
    expect(await left).toMatchObject({ left: true })
    expect(lineLengthForTest()).toBe(1)
    await vi.advanceTimersByTimeAsync(10_000)
    // The freed place went to the call still waiting; the one that left has no place.
    expect(seen.placed).toEqual(['stays'])
    expect(running.has('left')).toBe(false)
  })

  it('a refusal\'s first retry is the recent runs\' median hold; its worst case counts every run to its deadline, capped', async () => {
    // Three runs of 20 s ended: the median hold is 20 s.
    for (const id of ['r1', 'r2', 'r3']) {
      running.set(id, { taskId: 'T', owner: 'T', host: 'h', until: Date.now() + 60_000, at: Date.now(), waitOnly: false })
      setTimeout(() => release(id), 20_000)
    }
    await vi.advanceTimersByTimeAsync(20_000)
    // Four background runs with a 2 hour deadline hold the cap.
    for (let i = 0; i < MAX_RUNNING_PER_TASK; i++) holder(`long-${i}`, 2 * 60 * 60_000)
    const seen = fresh()
    void call(seen, 'c', 6_000)
    await vi.advanceTimersByTimeAsync(7_000)
    expect(seen.refused).toEqual([expect.objectContaining({ id: 'c', firstRetryMs: 20_000, retryAfterMs: RETRY_AFTER_MAX_MS, capped: true })])
  })

  it('two callers full of waits stand in lines of their own: a freed wait of one lets only its own next one in', async () => {
    const wait = (id: string, owner: string, until: number) => running.set(id, { taskId: owner, owner, host: 'h', until: Date.now() + until, at: 0, waitOnly: true })
    for (const o of ['A', 'B']) for (let i = 0; i < MAX_WAITING_PER_TASK; i++) wait(`${o}${i}`, o, 600_000)
    const got: string[] = []
    const ask = (id: string, owner: string, waitMs: number) => waitInLine({ jobId: id, taskId: owner, owner, host: 'h', waitOnly: true, short: false, quick: false, inCall: false, runMs: RUN_MS, waitUntil: Date.now() + waitMs, pendingMs: 75_000 }, hooks)
      .then((a) => { got.push(`${id} ${'place' in a ? 'placed' : 'full' in a ? a.full : 'left'}`) })
    void ask('a-next', 'A', 30_000)
    await vi.advanceTimersByTimeAsync(1_000)
    void ask('b-next', 'B', 30_000)
    await vi.advanceTimersByTimeAsync(1_000)
    release('B0')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(got).toEqual(['b-next placed'])
    await vi.advanceTimersByTimeAsync(40_000)
    expect(got).toEqual(['b-next placed', 'a-next task-waits'])
  })
})
