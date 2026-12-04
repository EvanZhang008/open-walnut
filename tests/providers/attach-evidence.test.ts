/**
 * readAttachEvidence: an on-demand attach (a send waits on it) gives the host's
 * optional reads one budget; the startup attach waits for them as before.
 * 2026-11-12, send.delivery: two first sends after a reboot waited 37 s and 102 s
 * on these reads before their lines were written.
 */
import { describe, it, expect, vi } from 'vitest'
import { readAttachEvidence, readOnPastTailWindow, createReadOnBudget, ON_DEMAND_ATTACH_EVIDENCE_MS, LEADER_READ_ON_MAX_OPEN, judgedReplayFloor, EVIDENCE_TIMEOUT, type AttachEvidenceDeps, type PastTailWindowDeps, type StreamEvidence } from '../../src/providers/attach-evidence.js'

const record = { claudeSessionId: 'sid-1', host: 'devbox', cwd: '/w', consumedOffset: 42 }
const fold = { fold: { turnEnded: true }, fileSize: 10 } as unknown as StreamEvidence

function never<T>(): Promise<T> { return new Promise<T>(() => {}) }
function after<T>(ms: number, v: T): Promise<T> { return new Promise((r) => setTimeout(() => r(v), ms)) }

function deps(over: Partial<AttachEvidenceDeps>): AttachEvidenceDeps {
  return {
    readCostState: async () => ({ totalCostUsd: 1.5 }),
    fetchStreamTailFold: async () => fold,
    now: () => Date.now(),
    ...over,
  }
}

describe('readAttachEvidence', () => {
  it('passes fast reads through, with the record\'s host, session and watermark', async () => {
    const readCostState = vi.fn(async () => ({ totalCostUsd: 2 }))
    const fetchStreamTailFold = vi.fn(async () => fold)
    const ev = await readAttachEvidence(record, { needCost: true, budgetMs: 5000 }, deps({ readCostState, fetchStreamTailFold }))
    expect(ev).toEqual({ cost: { kind: 'read', value: { totalCostUsd: 2 } }, stream: fold })
    expect(readCostState).toHaveBeenCalledWith('devbox', 'sid-1', '/w')
    expect(fetchStreamTailFold).toHaveBeenCalledWith('sid-1', 'devbox', { consumedOffset: 42 })
  })

  it('a host that never answers costs a send the budget, not the reads\' own timeouts', async () => {
    // A fake clock: both reads share ONE budget (they run together), so the answer is there once
    // the budget has passed, not after one budget each.
    vi.useFakeTimers()
    try {
      let ev: Awaited<ReturnType<typeof readAttachEvidence>> | undefined
      void readAttachEvidence(record, { needCost: true, budgetMs: 80 },
        deps({ readCostState: () => never(), fetchStreamTailFold: () => never() })).then((v) => { ev = v })
      await vi.advanceTimersByTimeAsync(80)
      expect(ev).toMatchObject({ cost: { kind: 'timeout' }, stream: EVIDENCE_TIMEOUT })
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the read that answered in time when the other one is slow', async () => {
    const ev = await readAttachEvidence(record, { needCost: true, budgetMs: 80 },
      deps({ readCostState: () => after(5, { totalCostUsd: 3 }), fetchStreamTailFold: () => never() }))
    expect(ev.cost).toEqual({ kind: 'read', value: { totalCostUsd: 3 } })
    expect(ev.stream).toBe(EVIDENCE_TIMEOUT)
  })

  it('a failing read is its own outcome, and a late rejection after the budget is swallowed', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      const ev = await readAttachEvidence(record, { needCost: true, budgetMs: 30 }, deps({
        readCostState: () => Promise.reject(new Error('cost boom')),
        fetchStreamTailFold: () => after(60, null).then(() => { throw new Error('late') }),
      }))
      expect(ev.cost).toEqual({ kind: 'failed', error: 'Error: cost boom' })
      expect(ev.stream).toBe(EVIDENCE_TIMEOUT)
      await after(80, null)
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })

  it('a stream fetch that throws in time reads as evidence-fetch-threw', async () => {
    const ev = await readAttachEvidence(record, { needCost: false, budgetMs: 1000 },
      deps({ fetchStreamTailFold: () => Promise.reject(new Error('boom')) }))
    expect(ev).toEqual({ cost: { kind: 'not-needed' }, stream: 'evidence-fetch-threw' })
  })

  it('does not read the cost state when the record already seeds the watermark', async () => {
    const readCostState = vi.fn(async () => ({ totalCostUsd: 9 }))
    const ev = await readAttachEvidence(record, { needCost: false, budgetMs: 1000 }, deps({ readCostState }))
    expect(readCostState).not.toHaveBeenCalled()
    expect(ev.cost).toEqual({ kind: 'not-needed' })
  })

  it('startup (no budget) waits for slow reads, one after the other', async () => {
    const order: string[] = []
    const ev = await readAttachEvidence(record, { needCost: true }, deps({
      readCostState: async () => { order.push('cost:start'); await after(40, null); order.push('cost:end'); return { totalCostUsd: 4 } },
      fetchStreamTailFold: async () => { order.push('stream:start'); await after(40, null); return fold },
    }))
    expect(ev).toEqual({ cost: { kind: 'read', value: { totalCostUsd: 4 } }, stream: fold })
    expect(order).toEqual(['cost:start', 'cost:end', 'stream:start'])
    expect(ev.late).toBeUndefined()
  })

  it('hands over the answers that missed the budget, and none that made it', async () => {
    const ev = await readAttachEvidence(record, { needCost: true, budgetMs: 30 }, deps({
      readCostState: () => after(80, { totalCostUsd: 7 }),
      fetchStreamTailFold: () => after(5, fold),
    }))
    expect(ev.cost).toEqual({ kind: 'timeout' })
    expect(ev.stream).toBe(fold)
    expect(ev.late?.stream).toBeUndefined()
    await expect(ev.late?.cost).resolves.toEqual({ kind: 'read', value: { totalCostUsd: 7 } })
  })

  it('a late read that fails hands over its failure, never a rejection', async () => {
    const ev = await readAttachEvidence(record, { needCost: true, budgetMs: 20 }, deps({
      readCostState: () => after(50, null).then(() => { throw new Error('late cost') }),
      fetchStreamTailFold: () => after(50, null).then(() => { throw new Error('late stream') }),
    }))
    await expect(ev.late?.cost).resolves.toEqual({ kind: 'failed', error: 'Error: late cost' })
    await expect(ev.late?.stream).resolves.toBe('evidence-fetch-threw')
  })

  it('a reader that throws before it returns a promise is a failed read', async () => {
    const ev = await readAttachEvidence(record, { needCost: true, budgetMs: 1000 }, deps({
      readCostState: () => { throw new Error('sync') },
    }))
    expect(ev.cost).toEqual({ kind: 'failed', error: 'Error: sync' })
  })

  it('local sessions read from __local__', async () => {
    const readCostState = vi.fn(async () => null)
    await readAttachEvidence({ ...record, host: undefined }, { needCost: true, budgetMs: 1000 }, deps({ readCostState }))
    expect(readCostState).toHaveBeenCalledWith('__local__', 'sid-1', '/w')
  })
})

describe('a leader\'s read-on: its floor and the bound on open read-ons (review rounds 1 and 2)', () => {
  const evidence = (fileSize: number, lastEnd: number | null, turnEnded = true) => ({ fileSize, fold: { lastResult: lastEnd === null ? null : { isError: false, endOffset: lastEnd }, turnEnded } }) as unknown as StreamEvidence
  it('a watermark of 0 is no floor, and says why', () => {
    const skipped = vi.fn()
    expect(judgedReplayFloor(false, 0, evidence(900, 800), undefined, null, false, { maxSpan: 8_000_000, skipped })).toBeNull()
    expect(skipped).toHaveBeenCalledWith('zero-watermark', 900)
    expect(judgedReplayFloor(false, 100, evidence(900, 800), undefined, null, false, { maxSpan: 8_000_000, skipped })).toEqual({ floor: 100, from: 'judged', atTurnEnd: true })
  })
  it('the bound counts only the read-ons open now: a fifth waits for one to end, and one that waits too long gets none', async () => {
    vi.useFakeTimers()
    try {
      const b = createReadOnBudget(4, 5_000)
      const open = await Promise.all([1, 2, 3, 4].map(() => b.take(8_000_000)))
      expect(open.every((r) => typeof r === 'function')).toBe(true)
      expect(b.bytes).toBe(32_000_000)
      let fifth: (() => void) | null | undefined
      void b.take(1_000).then((r) => { fifth = r })
      await vi.advanceTimersByTimeAsync(100)
      expect(fifth, 'the fifth waits its turn').toBeUndefined()
      expect(b.waiting).toBe(1)
      open[0]!()
      open[0]!()
      await vi.advanceTimersByTimeAsync(0)
      expect(typeof fifth, 'one ended (its release given once): the fifth reads on').toBe('function')
      expect(b.reading).toBe(4)
      expect(b.bytes).toBe(24_001_000)
      // A sixth while all four still read: it waits out its time and gets none, and while no slot has
      // come back since, the next one does not wait at all.
      let sixth: (() => void) | null | undefined
      void b.take(1_000).then((r) => { sixth = r })
      await vi.advanceTimersByTimeAsync(5_001)
      expect(sixth).toBeNull()
      expect(await b.take(1_000), 'stalled: no second wait').toBeNull()
      fifth!()
      expect(typeof await b.take(1_000), 'a slot came back: read-ons go on').toBe('function')
    } finally { vi.useRealTimers() }
  })
  it('a leader that reads on again and again over a long life keeps reading on, each read still at most the cap', async () => {
    const b = createReadOnBudget()
    for (let i = 0; i < 200; i++) {
      const release = await b.take(8_000_000)
      expect(release, `read-on ${i + 1}`).toBeTypeOf('function')
      release!()
    }
    expect(b.reading).toBe(0)
    expect(b.bytes).toBe(0)
    const skipped = vi.fn()
    expect(judgedReplayFloor(false, 100, evidence(8_000_200, 8_000_100), undefined, null, false, { maxSpan: 8_000_000, skipped }), 'one stretch over the cap').toBeNull()
    expect(skipped).toHaveBeenCalledWith('over-cap', 8_000_100)
  })
})

describe('readOnPastTailWindow: a read-on past a tail window with no turn anchor (item 4, 2026-12-04)', () => {
  const rec = { claudeSessionId: 'sid-2', host: null, streamEpoch: '1:2:3' }
  const file = { path: '/s/sid-2.jsonl', size: 3_000_100, epoch: '1:2:3' }
  const folded = { fold: { turnEnded: true, lastResult: { endOffset: 3_000_000 } }, fileSize: 3_000_100, streamEpoch: '1:2:3' } as unknown as Exclude<StreamEvidence, string>
  const pastDeps = (over: Partial<PastTailWindowDeps> = {}): PastTailWindowDeps => ({ stat: async () => file, fold: async () => folded, now: () => Date.now(), ...over })
  const slots = () => { const released = vi.fn(); const slot = vi.fn(async () => released); return { slot, released } }

  it('folds the stretch after the watermark with a slot of the bound, and hands both on', async () => {
    const { slot, released } = slots()
    const fold = vi.fn(async () => folded)
    const r = await readOnPastTailWindow(rec, 100, { maxBytes: 8_000_000, slot }, pastDeps({ fold }))
    expect(r?.evidence).toBe(folded)
    expect(slot).toHaveBeenCalledWith(3_000_000, undefined)
    expect(fold).toHaveBeenCalledWith('sid-2', null, file, 100, expect.any(AbortSignal))
    expect(released).not.toHaveBeenCalled()
  })
  it('reads nothing, and takes no slot, when the watermark is at the end, over the cap, or not a position of this file', async () => {
    const { slot } = slots()
    const fold = vi.fn(async () => folded)
    for (const [w, r] of [[3_000_100, rec], [50, rec], [0, rec], [3_000_200, rec], [100, { ...rec, streamEpoch: '9:9:9' }], [100, { ...rec, streamEpoch: undefined }]] as const) {
      expect(await readOnPastTailWindow(r, w, { maxBytes: 3_000_000, slot }, pastDeps({ fold })), `watermark ${w}`).toBeNull()
    }
    expect(slot).not.toHaveBeenCalled()
    expect(fold).not.toHaveBeenCalled()
  })
  it('gives its slot back when the fold fails, or once a late fold has stopped; no slot: no fold', async () => {
    const a = slots()
    expect(await readOnPastTailWindow(rec, 100, { maxBytes: 8_000_000, slot: a.slot }, pastDeps({ fold: async () => 'stream-read-failed' }))).toBeNull()
    expect(a.released).toHaveBeenCalledTimes(1)
    // Late: cancelled, and its slot kept until the fold has stopped, so no more than the bound read at once.
    const b = slots()
    let stopped!: () => void
    const late = vi.fn((_s: string, _h: unknown, _f: unknown, _w: number, signal: AbortSignal) => new Promise<StreamEvidence>((resolve) => {
      stopped = () => resolve('fold-cancelled')
      signal.addEventListener('abort', () => { expect(b.released).not.toHaveBeenCalled() })
    }))
    expect(await readOnPastTailWindow(rec, 100, { maxBytes: 8_000_000, slot: b.slot, deadlineAt: Date.now() + 20 }, pastDeps({ fold: late }))).toBeNull()
    expect((late.mock.calls[0]![4] as AbortSignal).aborted, 'the late fold is cancelled').toBe(true)
    expect(b.released, 'its slot held while it still reads').not.toHaveBeenCalled()
    stopped()
    await vi.waitFor(() => { expect(b.released).toHaveBeenCalledTimes(1) })
    const fold = vi.fn(async () => folded)
    expect(await readOnPastTailWindow(rec, 100, { maxBytes: 8_000_000, slot: async () => null }, pastDeps({ fold }))).toBeNull()
    expect(fold).not.toHaveBeenCalled()
  })

  it('an on-demand attach: the stat, the slot wait and the fold all end at its one deadline', async () => {
    vi.useFakeTimers()
    try {
      const at = <T>(ms: number, v: T) => new Promise<T>((r) => setTimeout(() => r(v), ms))
      const run = (over: Partial<PastTailWindowDeps>, slot: (span: number, deadlineAt?: number) => Promise<(() => void) | null>) => {
        const start = Date.now()
        const out = readOnPastTailWindow(rec, 100, { maxBytes: 8_000_000, slot, deadlineAt: start + ON_DEMAND_ATTACH_EVIDENCE_MS }, pastDeps({ now: () => Date.now(), ...over }))
        return { start, out }
      }
      // A slow stat: no slot asked, no fold, done at the deadline.
      const fold = vi.fn(async () => folded)
      const slot = vi.fn(async () => (() => {}))
      const a = run({ stat: () => at(ON_DEMAND_ATTACH_EVIDENCE_MS + 3_000, file), fold }, slot)
      await vi.advanceTimersByTimeAsync(ON_DEMAND_ATTACH_EVIDENCE_MS)
      expect(await a.out).toBeNull()
      expect(slot).not.toHaveBeenCalled()
      expect(fold).not.toHaveBeenCalled()
      // A stat of 2 s and a full slot table: the slot waits only what is left, and no fold starts.
      const full = createReadOnBudget()
      for (let i = 0; i < LEADER_READ_ON_MAX_OPEN; i++) await full.take(1)
      const b = run({ stat: () => at(2_000, file), fold }, (span, deadlineAt) => full.take(span, deadlineAt! - Date.now()))
      let bDone: unknown = 'pending'
      void b.out.then((v) => { bDone = v })
      await vi.advanceTimersByTimeAsync(ON_DEMAND_ATTACH_EVIDENCE_MS - 1)
      expect(bDone, 'still within the one budget').toBe('pending')
      await vi.advanceTimersByTimeAsync(2)
      expect(bDone, 'ended at the deadline, not 2 s + a 5 s wait').toBeNull()
      expect(fold).not.toHaveBeenCalled()
      // A stat of 1 s, a slot at once and a slow fold: cancelled at the deadline, not 1 s + a fresh 5 s.
      const released = vi.fn()
      const slow = vi.fn((_s: string, _h: unknown, _f: unknown, _w: number, signal: AbortSignal) => new Promise<StreamEvidence>((r) => signal.addEventListener('abort', () => r('fold-cancelled'))))
      const c = run({ stat: () => at(1_000, file), fold: slow }, async () => released)
      let cDone: unknown = 'pending'
      void c.out.then((v) => { cDone = v })
      await vi.advanceTimersByTimeAsync(ON_DEMAND_ATTACH_EVIDENCE_MS - 1)
      expect(cDone).toBe('pending')
      await vi.advanceTimersByTimeAsync(2)
      expect(cDone).toBeNull()
      expect((slow.mock.calls[0]![4] as AbortSignal).aborted).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(released, 'its slot back once the fold stopped').toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })
})
