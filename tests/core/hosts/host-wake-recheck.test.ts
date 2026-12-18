/**
 * startHostWakeRedial (src/core/hosts/host-connect-action.ts) wires the link recheck into the wake
 * and network signals: after a wake, a link that died out of sight is asked at once whether it
 * answers (2026-11-05 review: the first wiring, on the event-loop monitor, almost never fired on
 * the Mac, whose monotonic clock runs through sleep).
 *
 * MACHINE SAFETY: the signal and the links are stand-ins; no timer, socket or process.
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-wake-recheck'))

const seen = vi.hoisted(() => ({ deps: null as null | { recheck?: (k: string) => void }, asked: [] as unknown[], cuts: [] as number[] }))
vi.mock('../../../src/core/hosts/host-wake-signal.js', () => ({
  startHostWakeSignal: (deps: { recheck?: (k: string) => void }) => { seen.deps = deps; return { stop: () => {} } },
  isConfirmedWake: (d?: { fullWake?: boolean }) => d?.fullWake === true,
}))
vi.mock('../../../src/core/hosts/host-credential-signal.js', () => ({
  startHostCredentialSignal: () => ({ stop: () => {} }),
  newestLoginFileMtime: async () => null,
}))
const told = vi.hoisted(() => ({ n: 0, looks: 0, restarted: false, expedited: [] as string[], reconnecting: [] as string[] }))
vi.mock('../../../src/core/hosts/net-link.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/hosts/net-link.js')>()),
  netNetworkChanged: async (o?: { onRestarted?: () => void }) => { told.n++; if (told.restarted) o?.onRestarted?.(); return true },
  netWakeLook: async (o?: { onRestarted?: () => void }) => { told.looks++; if (told.restarted) o?.onRestarted?.(); return { sent: false, restarted: told.restarted } },
}))
vi.mock('../../../src/providers/daemon-connection.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/providers/daemon-connection.js')>()),
  recheckQuietLinks: async (o: unknown) => { seen.asked.push(o); return {} },
  cutDialsAfterSignal: (at: number) => { seen.cuts.push(at); return [] },
  reconnectingHosts: () => told.reconnecting,
  expediteReconnect: (host: string) => { told.expedited.push(host); return true },
}))

import { startHostWakeRedial } from '../../../src/core/hosts/host-connect-action.js'

describe('the wake redial', () => {
  it('asks every link still up on every signal, however lately heard, with a short deadline, the signal counted once', async () => {
    // Review 4: a link heard within 5 s was skipped, though what it said may have crossed before the
    // path died (bytes in flight at the sleep are read on waking).
    const stop = await startHostWakeRedial(() => ({}))
    expect(typeof seen.deps?.recheck).toBe('function')
    seen.deps!.recheck!('wake')
    await vi.waitFor(() => expect(seen.asked).toHaveLength(1))
    // host-wake-signal.ts counted it already (noteHostSignal): the recheck must not count it again.
    expect(seen.asked[0]).toEqual({ quietMs: 0, deadlineMs: 3_000, signalNoted: true })
    stop()
  })

  // 2026-12-14 18:27Z: a reconnect dial begun before a wake waited its whole 30 s through two
  // network changes, as the per-host redial runs only a pending timer, once a minute.
  it('cuts the reconnect dials begun before it on every signal, with the signal\'s own time', async () => {
    seen.cuts = []
    const stop = await startHostWakeRedial(() => ({}))
    const before = Date.now()
    seen.deps!.recheck!('wake')
    seen.deps!.recheck!('network')
    await vi.waitFor(() => expect(seen.cuts).toHaveLength(2))
    for (const at of seen.cuts) expect(at).toBeGreaterThanOrEqual(before)
    stop()
  })

  // 2026-12-11, a shuttle's Wi-Fi: the server saw the network change at 17:46:40 and walnut-net
  // never heard of it; the link it held read as linked until QUIC's 30 s idle timeout.
  it('a network change also reaches this machine\'s walnut-net; a wake does not (walnut-net sees its own sleep)', async () => {
    seen.asked = []
    told.n = 0
    const stop = await startHostWakeRedial(() => ({}))
    seen.deps!.recheck!('wake')
    await vi.waitFor(() => expect(seen.asked).toHaveLength(1))
    expect(told.n).toBe(0)
    seen.deps!.recheck!('network')
    await vi.waitFor(() => expect(told.n).toBe(1))
    await vi.waitFor(() => expect(seen.asked).toHaveLength(2))
    stop()
  })

  // 2026-12-16 18:22Z: walnut-net hung through a sleep's dark wakes; after the full wake only the
  // hold's two missed looks, 5 s apart, ended it (16 s on), and links came back 19.4 s after the wake.
  it('a wake looks at this machine\'s walnut-net at once, and a hung one started again redials every link down on it now', async () => {
    told.looks = 0
    told.n = 0
    told.restarted = false
    told.expedited = []
    told.reconnecting = ['devbox']
    const stop = await startHostWakeRedial(() => ({ devbox: { enabled: true } as never }))
    seen.deps!.recheck!('wake')
    await vi.waitFor(() => expect(told.looks).toBe(1))
    // Answered: nothing is redialled for it (the signal's own redial runs elsewhere).
    expect(told.expedited).toEqual([])
    expect(told.n).toBe(0)
    told.restarted = true
    seen.deps!.recheck!('wake')
    await vi.waitFor(() => expect(told.expedited).toEqual(['devbox']))
    // A network change's cue finding it hung redials the same way.
    seen.deps!.recheck!('network')
    await vi.waitFor(() => expect(told.expedited).toEqual(['devbox', 'devbox']))
    told.restarted = false
    told.reconnecting = []
    stop()
  })

  // Class guard: after a wake, recovery waited on timers (the hold's 5 s looks, a backoff, a poll)
  // instead of acting on the wake. Every recovery path the signal starts here (the look at walnut-net,
  // the cut of dials begun before it, the ask of links still up) runs with no timer firing: one that
  // goes back to waiting on a timer never runs in this test, whose timers never fire.
  it('a wake reaches every recovery path at once, with no timer firing', async () => {
    seen.asked = []
    seen.cuts = []
    told.looks = 0
    const stop = await startHostWakeRedial(() => ({}))
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'setImmediate'] })
    try {
      seen.deps!.recheck!('wake')
      // Only promise jobs and module loads run: no timer is ever advanced.
      for (let i = 0; i < 200 && !(told.looks && seen.cuts.length && seen.asked.length); i++) await new Promise<void>((r) => queueMicrotask(r)).then(() => import('node:fs'))
      expect({ looks: told.looks, cuts: seen.cuts.length, asked: seen.asked.length }).toEqual({ looks: 1, cuts: 1, asked: 1 })
    } finally {
      vi.useRealTimers()
      stop()
    }
  })
})
