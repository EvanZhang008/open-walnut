/**
 * A re-read of /api/hosts/status that says what the store already holds draws no view that
 * reads host status (web/src/hooks/useHostStatus.ts). Every answer is fresh JSON, and every
 * frame carries the server's clock (`at`, `serverNow`), so the store used to take each host's
 * new object as a change: the hydrate answer after a wake (one per new subscriber past the
 * 15 s TTL) drew every host notice of every open chat again, buttons and all, while the next
 * key waited (cause 5 of the wake typing work, evidence/wake-typing/cause5-*.txt). Compared
 * per host: a host whose fields did change still draws, and only its readers.
 */
import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import type { HostStatus } from '@/api/hosts'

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
    emit(name: string, data: unknown) { for (const cb of handlers.get(name) ?? []) cb(data) },
  }
})
vi.mock('@/api/ws', () => ({ wsClient: ws.wsClient }))

type ReactModule = typeof import('../../web/node_modules/react/index.js')
let React: ReactModule
let root: { render(node: unknown): void; unmount(): void }
let el: HTMLElement
let hosts: typeof import('../../web/src/hooks/useHostStatus')
const draws = { alpha: 0, beta: 0, all: 0 }

const T0 = 1_800_000_000_000
const frame = (host: string, at: number, o: Partial<HostStatus> = {}): HostStatus => ({
  host, label: host, hostname: `${host}.example.com`, connected: false, phase: 'failed', phaseLabel: `Could not connect to ${host}`,
  steps: [{ id: 'ssh', label: 'SSH', state: 'failed' }], phaseElapsedMs: 0, connectElapsedMs: 0, error: 'timed out',
  kind: 'unreachable', retryable: true, retryAt: T0 + 60_000, at, serverNow: at, ...o,
} as HostStatus)

function One({ host }: { host: 'alpha' | 'beta' }) {
  hosts.useHostStatus(host)
  draws[host] += 1
  return null
}
function All() {
  hosts.useAllHostStatus()
  draws.all += 1
  return null
}

beforeAll(() => {
  const dom = parseHTML('<!doctype html><html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
})

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(T0)
  vi.resetModules()
  React = await import('../../web/node_modules/react/index.js')
  const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
  hosts = await import('../../web/src/hooks/useHostStatus')
  api.answer = [frame('alpha', T0), frame('beta', T0)]
  el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el) as typeof root
  await act(async () => {
    root.render(React.createElement(React.Fragment, null,
      React.createElement(One, { host: 'alpha' }), React.createElement(One, { host: 'beta' }), React.createElement(All)))
  })
  await act(() => hosts.hydrateHostStatus({ force: true }))
  expect(hosts.getHostStatus('beta')?.at).toBe(T0)
  draws.alpha = 0; draws.beta = 0; draws.all = 0
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  el.remove()
  vi.useRealTimers()
})

const act = (fn: () => unknown) => React.act(async () => { await fn() })

/** The server's same answer, built later: every host a new object with a newer clock. */
const later = (ms: number) => { api.answer = api.answer.map((h) => ({ ...h, at: h.at + ms, serverNow: h.at + ms })) }

describe('a host status re-read that says the same', () => {
  it('draws no host status reader', async () => {
    vi.setSystemTime(T0 + 20_000)
    later(20_000)
    await act(() => hosts.hydrateHostStatus({ force: true }))
    expect(draws).toEqual({ alpha: 0, beta: 0, all: 0 })
  })

  it('the same frame pushed again draws nothing either', async () => {
    await act(() => ws.emit('host:status', frame('alpha', T0 + 5_000)))
    expect(draws).toEqual({ alpha: 0, beta: 0, all: 0 })
  })

  it('a running timer read again (elapsed grown by the clock) is the same; a phase that started again is not', async () => {
    await act(() => ws.emit('host:status', frame('alpha', T0 + 1_000, { phaseElapsedMs: 1_000, connectElapsedMs: 1_000 })))
    draws.alpha = 0; draws.all = 0
    await act(() => ws.emit('host:status', frame('alpha', T0 + 30_000, { phaseElapsedMs: 30_000, connectElapsedMs: 30_000 })))
    expect(draws).toEqual({ alpha: 0, beta: 0, all: 0 })
    expect(hosts.getHostStatus('alpha')?.at).toBe(T0 + 30_000)
    await act(() => ws.emit('host:status', frame('alpha', T0 + 31_000, { phaseElapsedMs: 2_000, connectElapsedMs: 31_000 })))
    expect(draws).toEqual({ alpha: 1, beta: 0, all: 1 })
  })

  it('a failed host read again as its failure cache counts down is the same; a timer that starts is not', async () => {
    await act(() => ws.emit('host:status', frame('alpha', T0 + 1, { retryInMs: 60_000 })))
    draws.alpha = 0; draws.all = 0
    await act(() => ws.emit('host:status', frame('alpha', T0 + 15_001, { retryInMs: 45_000 })))
    expect(draws).toEqual({ alpha: 0, beta: 0, all: 0 })
    expect(hosts.getHostStatus('alpha')?.retryInMs).toBe(45_000)
    // Not running before (0), running now: the phase started, whatever moment it names.
    await act(() => ws.emit('host:status', frame('alpha', T0 + 15_600, { retryInMs: 44_400, phaseElapsedMs: 500 })))
    expect(draws).toEqual({ alpha: 1, beta: 0, all: 1 })
  })

  it('a host whose fields changed draws its readers, and only them', async () => {
    vi.setSystemTime(T0 + 20_000)
    later(20_000)
    api.answer[1] = { ...api.answer[1], retryAt: T0 + 90_000 }
    await act(() => hosts.hydrateHostStatus({ force: true }))
    expect(draws).toEqual({ alpha: 0, beta: 1, all: 1 })
    expect(hosts.getHostStatus('beta')?.retryAt).toBe(T0 + 90_000)
  })

  it('keeps the newest clock for ordering: a frame older than the kept re-read cannot rewind the host', async () => {
    vi.setSystemTime(T0 + 20_000)
    later(20_000)
    await act(() => hosts.hydrateHostStatus({ force: true }))
    // Built between the first answer and the re-read, delivered late: older than what the store knows.
    await act(() => ws.emit('host:status', frame('alpha', T0 + 10_000, { connected: true, phase: 'connected', phaseLabel: 'Connected' })))
    expect(hosts.getHostStatus('alpha')?.connected).toBe(false)
    expect(draws.alpha).toBe(0)
  })
})
