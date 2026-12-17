/**
 * At a moment a host's verdict changes by the clock alone, the store gives that host a new object
 * and notifies, so every view that reads it draws then (web/src/hooks/host-clock-moments.ts,
 * useHostStatus.ts armClock).
 *
 * 2026-12-17: a host status frame that changes only the clock stopped drawing the views that read
 * it (keptAsSame). Those frames were what moved, among others, the new session folder pill's
 * "Checking Claude Code" dot on to Connected, the picker's host dots, the Settings host row,
 * the refused start bar's clearing, the notification host lines' "Unstable" and the reconnect
 * toast at two minutes. The host dot and the picker tabs had a timer for the checking window only,
 * so their "Unstable" stayed too (review-hoststore-clockwake). The store's own clock covers every
 * view, the ones to come included; the ratchet below fails for a time rule the moments do not know.
 */
import fs from 'node:fs'
import path from 'node:path'
import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import type { HostStatus } from '@/api/hosts'
import { FLAP_WINDOW_MS, READINESS_ANSWER_GRACE_MS, RECONNECT_BANNER_AFTER_MS } from '@open-walnut/host-problem'
import { PICKER_GIVE_UP_MS, hostClockMoment } from '@/hooks/host-clock-moments'

const api = vi.hoisted(() => ({ answer: [] as HostStatus[] }))
vi.mock('@/api/hosts', () => ({
  fetchHostStatus: vi.fn(async () => api.answer.map((h) => structuredClone(h))),
  connectHost: vi.fn(),
  checkHostReadiness: vi.fn(),
}))
const ws = vi.hoisted(() => {
  const handlers = new Map<string, Set<(data: unknown) => void>>()
  return {
    wsClient: {
      state: 'connected', onConnectionChange() {}, offConnectionChange() {}, subscribeAll: () => () => {},
      onEvent(name: string, cb: (data: unknown) => void) { (handlers.get(name) ?? handlers.set(name, new Set()).get(name)!).add(cb) },
      offEvent(name: string, cb: (data: unknown) => void) { handlers.get(name)?.delete(cb) },
    },
    emit(name: string, data: unknown) { for (const cb of handlers.get(name) ?? []) cb(structuredClone(data)) },
  }
})
vi.mock('@/api/ws', () => ({ wsClient: ws.wsClient }))

const T0 = 1_800_000_000_000
const up = (o: Partial<HostStatus> & Record<string, unknown> = {}): HostStatus => ({
  host: 'alpha', label: 'alpha', hostname: 'alpha.example.com', connected: true, phase: 'connected', phaseLabel: 'Connected', steps: [],
  phaseElapsedMs: 0, connectElapsedMs: 0, at: T0, serverNow: T0, connectedAt: T0 - 600_000,
  readiness: { checkedAt: T0 - 590_000, claude: { found: true, version: '2.1.0', auth: 'ok' }, problems: [] }, ...o,
} as unknown as HostStatus)

describe('the moments', () => {
  it('a checking window ends', () => {
    expect(hostClockMoment(up({ connectedAt: T0 - 2_000, readiness: undefined }), T0)).toBe(T0 - 2_000 + READINESS_ANSWER_GRACE_MS)
    expect(hostClockMoment(up(), T0)).toBeNull()
  })
  it('a drop leaves the flapping window, only while it flaps', () => {
    const drops = [T0 - 20 * 60_000, T0 - 10 * 60_000, T0 - 60_000]
    expect(hostClockMoment(up({ drops }), T0)).toBe(drops[0]! + FLAP_WINDOW_MS)
    expect(hostClockMoment(up({ drops: drops.slice(1) }), T0)).toBeNull()
  })
  it('a reconnect old enough for its banner row; the picker gives a connect up', () => {
    const since = T0 - 30_000
    const s = up({ connected: false, phase: 'reconnecting', reconnectSince: since, lastKind: 'unreachable' })
    expect(hostClockMoment(s, T0)).toBe(since + RECONNECT_BANNER_AFTER_MS)
    expect(hostClockMoment(s, since + RECONNECT_BANNER_AFTER_MS)).toBe(since + PICKER_GIVE_UP_MS)
  })
})

describe('the store wakes at a moment and draws only that host', () => {
  type ReactModule = typeof import('../../web/node_modules/react/index.js')
  let React: ReactModule
  let root: { render(node: unknown): void; unmount(): void }
  let el: HTMLElement
  let hosts: typeof import('../../web/src/hooks/useHostStatus')
  let dotOf: typeof import('@open-walnut/host-problem').hostDotOf
  const draws: Record<string, number> = {}
  const shown: Record<string, string> = {}
  const act = (fn: () => unknown) => React.act(async () => { await fn() })

  beforeAll(() => {
    const dom = parseHTML('<!doctype html><html><body></body></html>')
    Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  })
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(T0)
    vi.resetModules()
    React = await import('../../web/node_modules/react/index.js')
    const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
    hosts = await import('../../web/src/hooks/useHostStatus')
    dotOf = (await import('@open-walnut/host-problem')).hostDotOf
    // A plain reader, with no clock of its own: what every view is.
    const Reader = ({ host }: { host: string }) => {
      const s = hosts.useHostStatus(host)
      draws[host] = (draws[host] ?? 0) + 1
      shown[host] = dotOf(s, { now: hosts.serverNow(), label: host }).title
      return null
    }
    api.answer = [up(), up({ host: 'beta', label: 'beta' })]
    el = document.createElement('div')
    document.body.append(el)
    root = createRoot(el) as typeof root
    await act(async () => { root.render(React.createElement(React.Fragment, null, React.createElement(Reader, { host: 'alpha' }), React.createElement(Reader, { host: 'beta' }))) })
    await act(() => hosts.hydrateHostStatus({ force: true }))
    for (const k of Object.keys(draws)) draws[k] = 0
  })
  afterEach(async () => {
    await act(async () => { root.unmount() })
    el.remove()
    hosts.__resetHostStatusForTests()
    vi.useRealTimers()
  })

  it('"Checking Claude Code" turns Connected at the end of the window, with no frame', async () => {
    await act(() => ws.emit('host:status', up({ connectedAt: T0, readiness: undefined, at: T0 + 1, serverNow: T0 + 1 })))
    expect(shown.alpha).toBe('alpha: Checking Claude Code')
    for (const k of Object.keys(draws)) draws[k] = 0
    await act(() => { vi.advanceTimersByTime(READINESS_ANSWER_GRACE_MS - 1_000) })
    expect(draws).toEqual({ alpha: 0, beta: 0 })
    await act(() => { vi.advanceTimersByTime(1_100) })
    expect(shown.alpha).toBe('alpha: Connected')
    expect(draws).toEqual({ alpha: 1, beta: 0 })
  })

  it('"Unstable" turns Connected when the oldest drop leaves the half hour, with no frame', async () => {
    await act(() => ws.emit('host:status', up({ drops: [T0 - FLAP_WINDOW_MS + 6_000, T0 - 60_000, T0 - 30_000], at: T0 + 1, serverNow: T0 + 1 })))
    expect(shown.alpha).toMatch(/^alpha: Unstable/)
    await act(() => { vi.advanceTimersByTime(6_100) })
    expect(shown.alpha).toBe('alpha: Connected')
    expect(draws.beta).toBe(0)
  })

  // The timer does not always run on time (a hidden tab, a Mac that slept, a long task), the skew
  // estimate moves with each frame, and other hosts' frames land in between: the moment still counts.
  const checking = () => ws.emit('host:status', up({ connectedAt: T0, readiness: undefined, at: T0 + 1, serverNow: T0 + 1 }))
  const MOMENT = T0 + READINESS_ANSWER_GRACE_MS

  it('a timer that runs long after the moment (the Mac slept) still turns it Connected', async () => {
    await act(checking)
    expect(shown.alpha).toBe('alpha: Checking Claude Code')
    // The wall clock jumps a minute; the timer keeps its own delay, so it runs well past the moment.
    vi.setSystemTime(T0 + 60_000)
    await act(() => { vi.advanceTimersByTime(READINESS_ANSWER_GRACE_MS + 100) })
    expect(shown.alpha).toBe('alpha: Connected')
  })

  it('a clock frame that moves the skew forward between arming and the moment', async () => {
    await act(checking)
    await act(() => { vi.advanceTimersByTime(5_000) })
    // The same host, nothing new but a server clock 300 ms ahead of the last estimate.
    await act(() => ws.emit('host:status', up({ connectedAt: T0, readiness: undefined, at: T0 + 5_000, serverNow: T0 + 5_300 })))
    await act(() => { vi.advanceTimersByTime(READINESS_ANSWER_GRACE_MS - 5_000) })
    expect(shown.alpha).toBe('alpha: Connected')
  })

  it("another host's frame landing just after the moment, before the timer", async () => {
    await act(checking)
    vi.setSystemTime(MOMENT + 20)
    await act(() => ws.emit('host:status', up({ host: 'beta', label: 'beta', at: MOMENT + 20, serverNow: MOMENT + 20 })))
    await act(() => { vi.advanceTimersByTime(READINESS_ANSWER_GRACE_MS + 100) })
    expect(shown.alpha).toBe('alpha: Connected')
    expect(draws.beta).toBe(0)
  })

  it('the skew moving back after the moment: a reader of every host that draws then moves on again', async () => {
    await act(checking)
    // A reader of every host (the picker tabs, the quick chips, the problem rows) draws on any change.
    // (Subscribed now, inside the list's 15 s freshness: a subscribe past it reads the list again.)
    let all = ''
    const off = hosts.subscribeHostStatus(() => {
      all = dotOf(hosts.getAllHostStatus().find((s) => s.host === 'alpha'), { now: hosts.serverNow(), label: 'alpha' }).title
    })
    await act(() => { vi.advanceTimersByTime(READINESS_ANSWER_GRACE_MS + 100) })
    expect(all).toBe('alpha: Connected')
    // beta changes, in a frame the page took 600 ms late: the skew estimate goes back before alpha's moment.
    const late = Date.now() - 600
    await act(() => ws.emit('host:status', up({ host: 'beta', label: 'beta', phaseLabel: 'Connected (2)', at: late, serverNow: late })))
    expect(all).toBe('alpha: Checking Claude Code')
    await act(() => { vi.advanceTimersByTime(1_000) })
    expect(all).toBe('alpha: Connected')
    off()
  })

  it('a moment weeks ahead arms one timer, not a spin', async () => {
    const spy = vi.spyOn(globalThis, 'setTimeout')
    await act(() => ws.emit('host:status', up({ connectedAt: T0 + 30 * 86_400_000, readiness: undefined, at: T0 + 1, serverNow: T0 + 1 })))
    const armed = spy.mock.calls.length
    await act(() => { vi.advanceTimersByTime(1_000) })
    expect(spy.mock.calls.length - armed).toBe(0)
    spy.mockRestore()
  })

  it('a frame that moves only the clock still draws nothing', async () => {
    await act(() => { vi.advanceTimersByTime(20_000) })
    await act(() => ws.emit('host:status', up({ at: T0 + 20_000, serverNow: T0 + 20_000 })))
    expect(draws).toEqual({ alpha: 0, beta: 0 })
  })
})

describe('between two moments, nothing drawn from a host changes', () => {
  // The rules themselves, however they are written: for a random frame and two times with no moment
  // between them, every verdict the views draw from the frame and the time is the same at both.
  // A new time rule (or a moment taken out of hostClockMoment) makes some seed differ.
  function mulberry32(seed: number): () => number {
    let a = seed >>> 0
    return () => {
      a = (a + 0x6d2b79f5) >>> 0
      let t = a
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }
  it('20,000 random frames and pairs of times', async () => {
    const { hostDotOf, hostProblemOf, hostFlapOf } = await import('@open-walnut/host-problem')
    const { hostRowFor } = await import('../../web/src/utils/attention-banner-model')
    const { connectGaveUp, pickerNoteOf } = await import('../../web/src/components/sessions/path-selector/host-status-merge')
    const rnd = mulberry32(17)
    const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!
    const ago = (max: number) => Math.floor(rnd() * max)
    const verdicts = (s: HostStatus, now: number) => JSON.stringify([
      hostDotOf(s, { now, label: 'alpha' }), hostProblemOf(s)?.type ?? null, hostFlapOf(s, now),
      (() => { const r = hostRowFor(s, { now, replica: false }); return r && { ...r, frameAt: 0 } })(),
      connectGaveUp(s, now), pickerNoteOf({ host: 'alpha', label: 'alpha', status: s, now }),
    ])
    const misses: string[] = []
    for (let i = 0; i < 20_000 && misses.length < 3; i++) {
      const t = T0
      const phase = pick(['connected', 'ssh', 'tunnel', 'reconnecting', 'failed'] as const)
      const connected = phase === 'connected'
      const drops = Array.from({ length: Math.floor(rnd() * 5) }, () => t - ago(40 * 60_000) + (rnd() < 0.1 ? ago(3 * 60_000) : 0))
      const s = up({
        connected, phase, at: t - ago(5_000), serverNow: t,
        connectedAt: connected ? t - ago(60_000) : undefined,
        readiness: connected && rnd() < 0.5 ? up().readiness : undefined,
        drops: rnd() < 0.7 ? drops : undefined,
        ...(phase === 'reconnecting' ? { reconnectSince: rnd() < 0.8 ? t - ago(6 * 60_000) : undefined, lastKind: rnd() < 0.7 ? pick(['unreachable', 'timeout']) : undefined } : {}),
        ...(phase === 'ssh' || phase === 'tunnel' || phase === 'reconnecting' ? { attemptStartedAt: rnd() < 0.8 ? t - ago(6 * 60_000) : undefined } : {}),
        ...(phase === 'failed' ? { kind: pick(['unreachable', 'auth']), error: 'timed out', retryable: true } : {}),
      })
      const t2 = t + 1 + ago(pick([1_000, 30_000, 5 * 60_000, 40 * 60_000]))
      const m = hostClockMoment(s, t)
      if (m !== null && m <= t2) continue
      if (verdicts(s, t) !== verdicts(s, t2)) misses.push(`${JSON.stringify(s)} at +0 and +${t2 - t} ms (moment ${m === null ? 'none' : m - t})`)
    }
    expect(misses, 'a verdict changed with no moment between: hostClockMoment is missing a rule').toEqual([])
  })
})

describe('ratchet: every time rule over a host frame is a moment the store knows', () => {
  const ROOT = path.resolve(import.meta.dirname, '../..')
  /** The modules that judge a host by its frame and the time. */
  const RULES = ['src/core/hosts/host-problem.ts', 'web/src/utils/attention-banner-model.ts', 'web/src/components/sessions/path-selector/host-status-merge.ts',
    'web/src/components/first-run/first-run-model.ts', 'web/src/utils/host-connect.ts']
  /** Time constants a rule compares with `now`, and where the store's moments cover them. */
  const KNOWN: Record<string, string> = {
    READINESS_ANSWER_GRACE_MS: 'hostClockMoment: the checking window',
    FLAP_WINDOW_MS: 'hostClockMoment: a drop leaving the flapping window',
    RECONNECT_BANNER_AFTER_MS: 'hostClockMoment: a reconnect old enough for its banner row',
    PICKER_GIVE_UP_MS: 'hostClockMoment: the picker giving a connect up',
    READY_HOLD_MS: "not a frame's: the banner model's own hold after a fix, woken by its wakeAt (host-attention.ts)",
    DEFER_MAX_MS: "not a frame's: the banner model's pointer deferral, woken by its wakeAt (host-attention.ts)",
  }
  it('each constant compared with the clock in a rule module is known', () => {
    const found = new Set<string>()
    for (const f of RULES) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '')
      for (const line of src.split('\n')) {
        if (/^\s*\/\//.test(line) || !/\bnow\b|serverNow\(/.test(line)) continue
        for (const m of line.matchAll(/\b[A-Z][A-Z0-9_]*_MS\b/g)) found.add(m[0])
      }
    }
    expect([...found].filter((k) => !(k in KNOWN)), 'a host rule compares the clock with a constant the store does not wake for: add its moment to host-clock-moments.ts').toEqual([])
    expect(Object.keys(KNOWN).filter((k) => !found.has(k)), 'listed but no longer read: take it off').toEqual([])
  })
})
