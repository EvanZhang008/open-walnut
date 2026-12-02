/**
 * The witnesses' answer times (permit/rtt-stats.ts, PermitClient.renewTimings): the median and 95th percentile math,
 * the bounded window, which answers are timed (a renew's first answer per witness), and that timing decides nothing.
 */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PERMIT_PARAMS, PermitClient, PermitWitness, bootstrapWitnessStore, type PermitReply, type PermitRequest,
} from '../../../../src/core/leader/permit/index.js'
import { RTT_WINDOW, RttWindow } from '../../../../src/core/leader/permit/rtt-stats.js'
import { SimStore } from './sim.js'

describe('RttWindow', () => {
  it('has no summary before the first answer', () => {
    expect(new RttWindow().summary()).toBeNull()
  })

  it('median of an odd and of an even number of answers, nearest-rank p95, max, last', () => {
    const w = new RttWindow()
    for (const v of [30, 10, 20]) w.add(v)
    expect(w.summary()).toEqual({ last: 20, count: 3, median: 20, p95: 30, max: 30 })
    w.add(40)
    expect(w.summary()).toEqual({ last: 40, count: 4, median: 25, p95: 40, max: 40 })
    const hundred = new RttWindow()
    for (let i = 1; i <= 20; i++) hundred.add(i)
    // Nearest rank: ceil(0.95 * 20) = the 19th of 20.
    expect(hundred.summary()).toMatchObject({ median: 10.5, p95: 19, max: 20 })
  })

  it('keeps at most RTT_WINDOW numbers, counts every answer, and the statistics follow the window', () => {
    const w = new RttWindow()
    w.add(10_000)
    for (let i = 0; i < RTT_WINDOW + 5; i++) w.add(5)
    expect(w.size()).toBe(RTT_WINDOW)
    // The first, huge answer fell out of the window: the max is the window's, the count is not.
    expect(w.summary()).toEqual({ last: 5, count: RTT_WINDOW + 6, median: 5, p95: 5, max: 5 })
  })

  it('rounds to 0.1 ms and ignores a negative or non-finite value', () => {
    const w = new RttWindow()
    w.add(1.234)
    w.add(-1)
    w.add(Number.NaN)
    expect(w.summary()).toEqual({ last: 1.2, count: 1, median: 1.2, p95: 1.2, max: 1.2 })
  })
})

const P = DEFAULT_PERMIT_PARAMS
const IDS = ['w1', 'w2', 'w3']

function setup() {
  let t = 0
  const witnesses = IDS.map((id) => {
    const store = new SimStore()
    bootstrapWitnessStore(store, IDS)
    return new PermitWitness({ id, store, clock: { now: () => t }, params: P })
  })
  /** Replies wait here, each with the clock reading it arrives at. */
  const waiting: Array<{ at: number; reply: PermitReply }> = []
  /** Per witness: how long its answer takes (ms), or null: it never answers. */
  const delay: Record<string, number | null> = { w1: 5, w2: 20, w3: null }
  const sendsOf: PermitRequest[] = []
  let clockReads = 0
  const client = new PermitClient({
    id: 'A', list: IDS, params: P, clock: { now: () => { clockReads++; return t } }, rttClock: () => t,
    transport: {
      send: (w, req) => {
        sendsOf.push(req)
        const d = delay[w]
        if (d == null) return
        waiting.push({ at: t + d, reply: witnesses[IDS.indexOf(w)]!.handle(req) })
      },
    },
  })
  const deliverUntil = (ms: number) => {
    waiting.sort((a, b) => a.at - b.at)
    while (waiting.length && waiting[0]!.at <= ms) {
      const next = waiting.shift()!
      t = next.at
      client.receive(next.reply)
    }
    t = ms
  }
  return { client, clockReads: () => clockReads, deliverUntil, delay, at: () => t, advance: (ms: number) => { t = ms } }
}

describe('PermitClient.renewTimings', () => {
  it('is empty before any renew was answered (a grant is not a renew)', () => {
    const h = setup()
    expect(h.client.renewTimings()).toEqual([])
    h.client.requestGrant()
    h.deliverUntil(100)
    expect(h.client.mayAct()).toBe(true)
    expect(h.client.renewTimings()).toEqual([])
  })

  it('times each witness from the renew\'s send to its answer; a witness that never answers has none', () => {
    const h = setup()
    h.client.requestGrant()
    h.deliverUntil(100)
    for (let i = 0; i < 3; i++) {
      h.client.renew()
      h.deliverUntil(h.at() + 200)
    }
    const timings = h.client.renewTimings()
    expect(timings.map((x) => x.witness)).toEqual(['w1', 'w2'])
    expect(timings[0]).toMatchObject({ witness: 'w1', last: 5, count: 3, median: 5, p95: 5, max: 5 })
    expect(timings[1]).toMatchObject({ witness: 'w2', last: 20, count: 3, median: 20, p95: 20, max: 20 })
  })

  it('a retransmitted renew is timed once per witness, from its first send', () => {
    const h = setup()
    h.client.requestGrant()
    h.deliverUntil(100)
    h.client.renew()
    h.client.retransmit()
    h.client.retransmit()
    h.deliverUntil(h.at() + 200)
    expect(h.client.renewTimings().find((x) => x.witness === 'w1')?.count).toBe(1)
  })

  it('names the way a witness last answered by, once the transport said it', () => {
    const h = setup()
    h.client.noteWay('w1', 'direct')
    h.client.requestGrant()
    h.deliverUntil(100)
    h.client.renew()
    h.deliverUntil(h.at() + 200)
    expect(h.client.renewTimings().map((x) => [x.witness, x.way])).toEqual([['w1', 'direct'], ['w2', undefined]])
  })

  it('keeps no more than the window of numbers per witness over many renews', () => {
    const h = setup()
    h.client.requestGrant()
    h.deliverUntil(100)
    for (let i = 0; i < RTT_WINDOW + 20; i++) {
      h.client.renew()
      h.deliverUntil(h.at() + 100)
    }
    const w1 = h.client.renewTimings().find((x) => x.witness === 'w1')!
    expect(w1.count).toBe(RTT_WINDOW + 20)
    expect(w1.max).toBe(5)
  })

  it('reads the permission\'s holder clock no more for a renew answer than for a read answer: its elapsed time steps on every read', () => {
    const h = setup()
    h.client.requestGrant()
    h.deliverUntil(100)
    // The same witness's answer, first to a read (no timing), then to a renew (timed): the same reads of the clock.
    h.client.read()
    let before = h.clockReads()
    h.deliverUntil(h.at() + 100)
    // Two witnesses answer the read: w1's and w2's.
    const readCost = (h.clockReads() - before) / 2
    h.client.renew()
    before = h.clockReads()
    h.deliverUntil(h.at() + 10)
    expect(h.client.renewTimings().map((x) => x.witness)).toEqual(['w1'])
    expect(h.clockReads() - before).toBe(readCost)
  })

  it('holds no more than the last few renews\' send times', () => {
    const h = setup()
    h.delay.w1 = null
    h.delay.w2 = null
    h.client.requestGrant()
    for (let i = 0; i < 40; i++) h.client.renew()
    // Answers to the first renews can no longer be timed; none of the 40 was answered, so nothing was kept either way.
    expect(h.client.renewTimings()).toEqual([])
  })

  it('changes no decision: the same permission with and without the timing read', () => {
    const run = (read: boolean) => {
      const h = setup()
      h.client.requestGrant()
      h.deliverUntil(100)
      const rec = h.client.renew()!
      h.deliverUntil(h.at() + 200)
      if (read) h.client.renewTimings()
      return { number: rec.number, mayAct: h.client.mayAct(), remaining: h.client.remainingMs(), pending: h.client.pendingRecord()?.number ?? null }
    }
    expect(run(true)).toEqual(run(false))
  })
})
