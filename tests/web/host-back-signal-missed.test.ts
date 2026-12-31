/**
 * A page that waits for its host's return asks nothing on a clock, so the word of that return must reach it or
 * be made up for. The word rides the page's socket, and the server keeps none for a page that was not listening:
 * whenever the way was not open while the page waited, the page reads the host's status again once it is, and the
 * workflow panel that waits comes by itself (web/src/api/events-missed.ts). Every way it can be shut is a row here.
 *
 * Real: the socket client, the host status store and the panel's hook. Stood in for: the browser's WebSocket and
 * the two HTTP reads, answered from one made-up server whose events reach only a socket that is open.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'

/** The server: its host's link, its reads, and what it was asked. */
const server = vi.hoisted(() => ({
  back: false, statusReads: 0, asks: 0,
  /** Set: the next status reads wait here, with the answer of when they were asked. */
  hold: null as Promise<void> | null,
}))
vi.mock('@/api/hosts', () => ({
  fetchHostStatus: async () => {
    const at = ++server.statusReads
    const connected = server.back
    if (server.hold) await server.hold
    return [{ host: 'box', label: 'box', phase: connected ? 'connected' : 'reconnecting', connected, at, serverNow: at }]
  },
  connectHost: vi.fn(), checkHostReadiness: vi.fn(),
}))
vi.mock('@/api/sessions', () => ({
  WORKFLOW_NOT_KNOWN_YET: 'not-known-yet',
  fetchWorkflowProgress: async () => {
    server.asks++
    return server.back ? { sessionId: 's1', workflowName: 'first', inFlight: 0, tasks: [], phases: [], agents: [] } : 'not-known-yet'
  },
}))

interface Sock { readyState: number; onopen: (() => void) | null; onclose: ((e: { code: number; reason: string }) => void) | null; onmessage: ((e: { data: string }) => void) | null }
let socks: Sock[]
let hidden: boolean
type ReactModule = typeof import('../../web/node_modules/react/index.js')
let React: ReactModule
let root: { render(node: unknown): void; unmount(): void }
let shown: string | undefined
let ws: typeof import('../../web/src/api/ws').wsClient
let hosts: typeof import('../../web/src/hooks/useHostStatus')
let useBackgroundTasks: typeof import('../../web/src/hooks/useBackgroundTasks').useBackgroundTasks

const act = (fn: () => unknown) => React.act(async () => { await fn() })
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const socketUp = () => act(() => { const s = socks.at(-1)!; s.readyState = 1; s.onopen?.() })
const socketDown = () => act(() => { const s = socks.at(-1)!; s.readyState = 3; s.onclose?.({ code: 1006, reason: '' }) })
const setHidden = (to: boolean) => act(() => { hidden = to; document.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('visibilitychange')) })
/** The host is back: said to a socket that is open in a page that runs, and to no other. */
const hostBack = () => act(() => {
  server.back = true
  const s = socks.at(-1)
  if (s?.readyState !== 1 || hidden) return
  const say = (name: string, data: unknown) => s.onmessage?.({ data: JSON.stringify({ type: 'event', name, data, seq: 1 }) })
  say('host:status', { host: 'box', label: 'box', phase: 'connected', connected: true, at: 1_000, serverNow: 1_000 })
  say('host:answers-reads', { host: 'box' })
})
/** The page opens: its panel asks and the host's status is read, both told that the host is out. */
const openPage = async () => {
  await act(() => root.render(React.createElement(() => { shown = useBackgroundTasks('s1', 'box').workflowName; return null })))
  await pass(0)
}

beforeEach(async () => {
  vi.resetModules()
  const dom = parseHTML('<!doctype html><html><body></body></html>')
  hidden = false
  Object.defineProperty(dom.document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') })
  Object.defineProperty(dom.window, 'location', { configurable: true, value: { protocol: 'http:', host: '127.0.0.1:3999', href: 'http://127.0.0.1:3999/', origin: 'http://127.0.0.1:3999' } })
  Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  socks = []
  const Fake = function () {
    const s = { readyState: 0, send() {}, close() {}, onopen: null, onclose: null, onmessage: null, onerror: null } as Sock
    socks.push(s)
    return s
  } as unknown as typeof WebSocket
  Object.assign(Fake, { OPEN: 1, CONNECTING: 0 })
  vi.stubGlobal('WebSocket', Fake)
  Object.assign(server, { back: false, statusReads: 0, asks: 0, hold: null })
  shown = undefined
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  React = await import('../../web/node_modules/react/index.js')
  const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
  ws = (await import('../../web/src/api/ws')).wsClient
  hosts = await import('../../web/src/hooks/useHostStatus')
  ;({ useBackgroundTasks } = await import('../../web/src/hooks/useBackgroundTasks'))
  root = createRoot(document.createElement('div')) as typeof root
  ws.connect()
})
afterEach(async () => {
  await act(() => root.unmount())
  ws.disconnect()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Each way the word can be missed: the page waits, the host comes back unheard, the way opens again. */
const WAYS: Array<[string, () => Promise<void>]> = [
  ['the socket comes up for the first time after the host is back', async () => {
    await openPage()
    await pass(60_000)
    await hostBack()
    await pass(9_000)
    await socketUp()
  }],
  ['the socket comes up for the first time with an older status read still on its way', async () => {
    let answer!: () => void
    server.hold = new Promise((r) => { answer = r })
    await openPage()
    await hostBack()
    await socketUp()
    server.hold = null
    await act(() => answer())
  }],
  ['the socket drops and comes up again', async () => {
    await socketUp()
    await openPage()
    await pass(60_000)
    await socketDown()
    await hostBack()
    await pass(1_500)
    await socketUp()
  }],
  ['the socket drops and comes up again with an older status read still on its way', async () => {
    await socketUp()
    await openPage()
    await pass(60_000)
    let answer!: () => void
    server.hold = new Promise((r) => { answer = r })
    await act(() => { void hosts.hydrateHostStatus({ force: true }) })
    await socketDown()
    await hostBack()
    await pass(1_500)
    await socketUp()
    server.hold = null
    await act(() => answer())
  }],
  ['the page was frozen in the background, its socket still up', async () => {
    await socketUp()
    await openPage()
    await pass(60_000)
    await setHidden(true)
    await hostBack()
    await setHidden(false)
  }],
]

describe('the word that a host is back, missed by a page that waits for it', () => {
  it.each(WAYS)('%s: the status is read again and the panel comes, with no clock', async (_name, miss) => {
    await miss()
    await pass(0)
    expect(hosts.getHostStatus('box')?.connected).toBe(true)
    expect(shown).toBe('first')
  })

  it('the socket comes up while the host is still out: one more ask, then quiet until its word', async () => {
    await openPage()
    await pass(60_000)
    const before = server.asks
    await socketUp()
    await pass(3_600_000)
    expect(server.asks).toBe(before + 1)
    await hostBack()
    expect(shown).toBe('first')
  })

  it('a page whose socket was up before it read anything reads the status once', async () => {
    await socketUp()
    expect(server.statusReads).toBe(0)
    server.back = true
    await openPage()
    await pass(60_000)
    expect([server.statusReads, server.asks]).toEqual([1, 1])
  })
})
