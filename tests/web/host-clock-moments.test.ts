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
import { PICKER_GIVE_UP_MS, hostClockMoment, nextHostClockChange } from '@/hooks/host-clock-moments'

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
  it('the earliest over several hosts; none for none', () => {
    const a = up({ host: 'a', connectedAt: T0 - 1_000, readiness: undefined })
    const b = up({ host: 'b', connectedAt: T0 - 15_000, readiness: undefined })
    expect(nextHostClockChange([a, b, undefined], T0)).toBe(T0 - 15_000 + READINESS_ANSWER_GRACE_MS)
    expect(nextHostClockChange([], T0)).toBeNull()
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

  it('a frame that moves only the clock still draws nothing', async () => {
    await act(() => { vi.advanceTimersByTime(20_000) })
    await act(() => ws.emit('host:status', up({ at: T0 + 20_000, serverNow: T0 + 20_000 })))
    expect(draws).toEqual({ alpha: 0, beta: 0 })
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
