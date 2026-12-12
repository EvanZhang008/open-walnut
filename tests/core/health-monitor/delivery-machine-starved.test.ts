/**
 * A live send's wait is Walnut's to fix only when the machine ran the server.
 *
 * 2026-12-12 the send.delivery alarm opened a fix task on live sends of 46 s, 43 s and 27 s. The
 * Mac had gone into Low Power Sleep at 1 % battery and woken from hibernation when the charger
 * was attached at 06:13:09 UTC. For the next two minutes load read 97 to 490 on 14 cores, free
 * memory 57 to 208 MB, and every loop hold of a second or more (seven, 06:13:09 to 06:15:03)
 * read `starved`; each send's queue write took 8 to 22 s. The loop stall alarms counted those
 * holds as the machine's, the delivery alarm counted the same minutes as Walnut's.
 *
 * This file pins the ledger of starved spans, the starved share of a delivery wait, the replay
 * of that morning (each live send leaves under the alarm's 15 s), and the class rule: every verdict
 * whose cause is the machine feeds the ledger, whatever its name.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  _resetMachineStarvedLedgerForTesting, machineStarvedIntervals, noteMachineStarvedHold, noteOwnHold, starvedEpisodes,
  STARVED_BRIDGE_MS, STARVED_LEDGER_KEEP_MS,
} from '../../../src/core/machine-starved-ledger.js'
import { deliveryLatency, type OutOfPathWaits } from '../../../src/providers/delivery-latency.js'
import { CAUSE_OF_VERDICT } from '../../../src/core/stall-cause.js'
import { setProbeObserver, startEventLoopMonitor, stopEventLoopMonitor, type MonitorClocks } from '../../../src/core/event-loop-monitor.js'
import { log } from '../../../src/logging/index.js'

const none = () => []

afterEach(() => _resetMachineStarvedLedgerForTesting())

describe('machine starved ledger', () => {
  // The ledger's clock: every hold below is recent to it.
  const NOW = 1_000_000

  it('joins holds less than a bridge apart into one episode, and keeps a farther one apart', () => {
    noteMachineStarvedHold(1_000, 3_000, NOW)
    noteMachineStarvedHold(3_000 + STARVED_BRIDGE_MS, 4_000 + STARVED_BRIDGE_MS, NOW)
    noteMachineStarvedHold(4_001 + 2 * STARVED_BRIDGE_MS, 5_000 + 2 * STARVED_BRIDGE_MS, NOW)
    expect(starvedEpisodes()).toEqual([
      { start: 1_000, end: 4_000 + STARVED_BRIDGE_MS },
      { start: 4_001 + 2 * STARVED_BRIDGE_MS, end: 5_000 + 2 * STARVED_BRIDGE_MS },
    ])
  })

  it('a lone hold is its own length, holds out of order still join, and the result is clipped', () => {
    noteMachineStarvedHold(50_000, 52_000, NOW)
    noteMachineStarvedHold(10_000, 12_000, NOW)
    expect(machineStarvedIntervals(0, 100_000)).toEqual([{ start: 10_000, end: 52_000 }])
    expect(machineStarvedIntervals(20_000, 30_000)).toEqual([{ start: 20_000, end: 30_000 }])
    expect(machineStarvedIntervals(60_000, 70_000)).toEqual([])
    expect(machineStarvedIntervals(30_000, 20_000)).toEqual([])
  })

  it('ignores a hold with no length or a bad time, and drops holds past the keep window', () => {
    noteMachineStarvedHold(5_000, 5_000, NOW)
    noteMachineStarvedHold(Number.NaN, 5_000, NOW)
    expect(starvedEpisodes()).toEqual([])
    noteMachineStarvedHold(1_000, 2_000, 2_000)
    noteMachineStarvedHold(STARVED_LEDGER_KEEP_MS + 10_000, STARVED_LEDGER_KEEP_MS + 11_000, STARVED_LEDGER_KEEP_MS + 11_000)
    expect(starvedEpisodes()).toEqual([{ start: STARVED_LEDGER_KEEP_MS + 10_000, end: STARVED_LEDGER_KEEP_MS + 11_000 }])
  })

  it('a hold of Walnut\'s own between two starved ones breaks the bridge: that gap stays Walnut\'s', () => {
    noteMachineStarvedHold(0, 2_000, NOW)
    noteOwnHold(30_000, NOW) // a 20 s synchronous write of Walnut's, say
    noteMachineStarvedHold(55_000, 57_000, NOW)
    expect(starvedEpisodes()).toEqual([{ start: 0, end: 2_000 }, { start: 55_000, end: 57_000 }])
    // A send queued at 5 s and delivered at 50 s: none of it is the machine's.
    const lat = deliveryLatency([{ id: 'qm-1', enqueuedAt: new Date(5_000).toISOString() }], 50_000, undefined, { slept: none })
    expect(lat.deliveryMs).toBe(45_000)
    expect(lat.starvedMs).toBeUndefined()
    // An own hold outside the gap leaves the bridge.
    _resetMachineStarvedLedgerForTesting()
    noteOwnHold(1_000, NOW)
    noteMachineStarvedHold(2_000, 3_000, NOW)
    noteMachineStarvedHold(40_000, 41_000, NOW)
    noteOwnHold(50_000, NOW)
    expect(starvedEpisodes()).toEqual([{ start: 2_000, end: 41_000 }])
  })
})

describe('the starved share of a delivery wait', () => {
  const row = (enqueuedAt: number) => ({ id: 'qm-1', enqueuedAt: new Date(enqueuedAt).toISOString() })
  type Span = { start: number; end: number }
  const within = (list: Span[]) => (from: number, to: number) =>
    list.map((i) => ({ start: Math.max(from, i.start), end: Math.min(to, i.end) })).filter((i) => i.end > i.start)
  const waits = (slept: Span[] = []): OutOfPathWaits => ({ slept: within(slept) })

  it('a wait wholly inside an episode is all the machine\'s; the path\'s wait is not shortened', () => {
    const lat = deliveryLatency([row(10_000)], 40_000, undefined, waits(), within([{ start: 0, end: 50_000 }]))
    expect(lat.deliveryMs).toBe(30_000)
    expect(lat.starvedMs).toBe(30_000)
  })

  it('only the overlap counts, and time already left out (sleep) is not counted twice', () => {
    const partial = deliveryLatency([row(10_000)], 40_000, undefined, waits(), within([{ start: 30_000, end: 35_000 }]))
    expect(partial).toMatchObject({ deliveryMs: 30_000, starvedMs: 5_000 })
    const asleep = deliveryLatency([row(10_000)], 40_000, undefined, waits([{ start: 10_000, end: 25_000 }]), within([{ start: 10_000, end: 30_000 }]))
    expect(asleep).toMatchObject({ deliveryMs: 15_000, sleptMs: 15_000, starvedMs: 5_000 })
  })

  it('no episode, no share', () => {
    expect(deliveryLatency([row(10_000)], 40_000, undefined, { slept: none }, none).starvedMs).toBeUndefined()
    // The default reads the real ledger, empty here.
    expect(deliveryLatency([row(10_000)], 40_000, undefined, { slept: none }).starvedMs).toBeUndefined()
  })

  it('replays 2026-12-12: each live send that rang the alarm is under 15 s once the machine\'s share is out', () => {
    const t = (hms: string) => Date.parse(`2026-12-12T${hms}Z`)
    // Every probe-late hold with a verdict that morning (all `starved`; none of Walnut's own):
    // [late probe less its lateness, late probe].
    const holds: Array<[string, string]> = [
      ['06:13:10.591', '06:13:14.537'], ['06:13:16.669', '06:13:17.891'], ['06:13:41.858', '06:13:43.135'],
      ['06:13:48.741', '06:13:50.148'], ['06:13:52.220', '06:13:54.132'], ['06:14:16.634', '06:14:22.807'],
      ['06:15:01.717', '06:15:03.549'],
    ]
    for (const [a, b] of holds) noteMachineStarvedHold(t(a), t(b), t(b))
    const real: OutOfPathWaits = { slept: none }
    // [messageId's enqueue time, delivered, the deliveryMs the alarm read]
    const sends: Array<[string, string, number]> = [
      ['06:14:00.813', '06:14:46.833', 46_020],
      ['06:14:08.674', '06:14:51.811', 43_137],
      ['06:14:32.000', '06:14:58.573', 26_573],
    ]
    for (const [enq, done, alarmed] of sends) {
      const lat = deliveryLatency([row(t(enq))], t(done), undefined, real)
      expect(lat.deliveryMs).toBe(alarmed)
      expect(lat.deliveryMs! - (lat.starvedMs ?? 0), `the send queued at ${enq}`).toBeLessThan(15_000)
    }
    // A send the next morning, nowhere near an episode, is the path's.
    const later = deliveryLatency([row(t('06:20:00.000'))], t('06:20:20.000'), undefined, real)
    expect(later).toMatchObject({ deliveryMs: 20_000 })
    expect(later.starvedMs).toBeUndefined()
  })
})

describe('every machine verdict feeds the ledger (class rule)', () => {
  let wall = 1_000_000
  let mono = 500_000
  const clocks: MonitorClocks = { now: () => wall, monoNow: () => mono }
  let verdict = 'starved'

  beforeEach(() => {
    vi.useFakeTimers()
    wall = 1_000_000
    mono = 500_000
    vi.spyOn(log.web, 'info').mockImplementation(() => {})
    vi.spyOn(log.web, 'warn').mockImplementation(() => {})
    setProbeObserver({ tick: () => {}, hold: () => ({ verdict }), reported: () => {} })
    startEventLoopMonitor(clocks)
  })
  afterEach(() => {
    stopEventLoopMonitor()
    setProbeObserver(null)
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  // Every verdict there is: a new one is classified in CAUSE_OF_VERDICT (it fails to compile
  // otherwise), and lands here by its cause, never by its name.
  it('a hold with no verdict (under a second, or the recorder off) is neither', () => {
    verdict = undefined as unknown as string
    noteMachineStarvedHold(wall - 10_000, wall - 9_000, wall)
    wall += 3_000
    mono += 3_000
    vi.advanceTimersByTime(1_000)
    noteMachineStarvedHold(wall + 1_000, wall + 2_000, wall)
    expect(starvedEpisodes()).toEqual([{ start: wall - 13_000, end: wall + 2_000 }])
  })

  for (const [v, cause] of Object.entries(CAUSE_OF_VERDICT)) {
    it(`a ${v} hold (${cause}) ${cause === 'machine' ? 'is' : 'is not'} kept as a starved span`, () => {
      verdict = v
      wall += 3_000
      mono += 3_000
      vi.advanceTimersByTime(1_000)
      const spans = machineStarvedIntervals(0, Number.MAX_SAFE_INTEGER)
      // The probe came 2 s past its due time: the hold is those 2 s.
      if (cause === 'machine') expect(spans).toEqual([{ start: wall - 2_000, end: wall }])
      else expect(spans).toEqual([])
    })
  }
})
