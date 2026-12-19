/**
 * Retry in the folder picker, when the connect fails again before its request answers: the new
 * failure shows at once, not when the slow listing request answers.
 *
 * The note's Retry connects first and lists after (HostNote connectThenRelist). The connect's
 * answer is seeded into the store, and it can already be a failure of its own (the dial failed
 * fast). retryHost used to take whatever the store held when the listing began as "the failure
 * the person retried" and hid it, so the retry's own failure was hidden behind "loading" until
 * the listing answered. The failure retried is the one on screen at the press.
 *
 * The real picker parts: the store, useLiveDirs and HostNote, with only the network mocked.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../../web/node_modules/react/index.js'
import { createRoot } from '../../../web/node_modules/react-dom/client.js'
import type { HostStatus } from '../../../web/src/api/hosts'

const listDirsCached = vi.hoisted(() => vi.fn())
vi.mock('@/api/sessions', () => ({ listDirsCached }))
// The server: the latest frame it sent, and what its connect answers.
const server = vi.hoisted(() => ({ latest: null as unknown, connect: null as unknown }))
vi.mock('@/api/hosts', () => ({
  fetchHostStatus: async () => (server.latest ? [structuredClone(server.latest)] : []),
  connectHost: async () => { server.latest = server.connect; return structuredClone(server.connect) },
  checkHostReadiness: async () => undefined,
}))
vi.mock('@/hooks/useServerRole', () => ({ useIsReplicaServer: () => false }))
const ws = vi.hoisted(() => {
  const handlers = new Map<string, Set<(data: unknown) => void>>()
  return {
    wsClient: {
      state: 'connected', onConnectionChange() {}, offConnectionChange() {}, subscribeAll: () => () => {},
      onEvent(name: string, cb: (data: unknown) => void) { (handlers.get(name) ?? handlers.set(name, new Set()).get(name)!).add(cb) },
      offEvent(name: string, cb: (data: unknown) => void) { handlers.get(name)?.delete(cb) },
    },
    emit(name: string, data: unknown) { server.latest = data; for (const cb of handlers.get(name) ?? []) cb(structuredClone(data)) },
  }
})
vi.mock('@/api/ws', () => ({ wsClient: ws.wsClient }))

const { MemoryRouter } = await import('../../../web/node_modules/react-router-dom')
const { useLiveDirs } = await import('../../../web/src/components/sessions/path-selector/useLiveDirs')
const { HostNote } = await import('../../../web/src/components/sessions/path-selector/HostNote')
const store = await import('../../../web/src/hooks/useHostStatus')
const { __resetHostActionStoreForTests } = await import('../../../web/src/utils/host-action-store')

const T0 = 1_900_000_000_000
const base = { host: 'devbox', label: 'Dev box', hostname: 'devbox.example.com', connected: false, phase: 'failed', phaseLabel: '', steps: [], phaseElapsedMs: 0, connectElapsedMs: 0, retryable: true }
const AUTH = { ...base, kind: 'auth', error: 'Permission denied (publickey).', hint: 'Check the key.', at: T0, serverNow: T0 } as unknown as HostStatus
// The retry's own failure: another cause, a newer clock.
const TIMEOUT = { ...base, kind: 'timeout', error: 'ssh: connect to host devbox.example.com port 22: Operation timed out', hint: 'Check the network.', at: T0 + 4_000, serverNow: T0 + 4_000 } as unknown as HostStatus
const HOSTS = [{ alias: 'devbox', label: 'Dev box', hostname: 'devbox.example.com' }]

let live: ReturnType<typeof useLiveDirs>
function Picker() {
  live = useLiveDirs('/srv/data/', 'devbox', HOSTS as never)
  return createElement(HostNote, { hostKey: 'devbox', label: 'Dev box', live: live.byHost.get('devbox'), path: '/srv/data/', onRelist: live.retryHost, onOpenSettings: () => {} })
}

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let el: HTMLElement
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
})
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.setSystemTime(T0)
  store.__resetHostStatusForTests()
  __resetHostActionStoreForTests()
  listDirsCached.mockReset()
  ws.emit('host:status', AUTH)
  listDirsCached.mockResolvedValueOnce({ dirs: [], parent: '', exists: true, hostError: { kind: 'auth', message: 'Permission denied (publickey).', hint: 'Check the key.' } })
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(Picker))) })
  await act(async () => { await vi.advanceTimersByTimeAsync(200) })
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
  vi.useRealTimers()
})

const devbox = () => live.byHost.get('devbox')
const retryButton = () => el.querySelector('[data-testid="sps-note-retry"]') as HTMLElement | null

describe('the picker: a Retry whose connect fails again shows that failure', () => {
  it('the first failure is on screen with its Retry', () => {
    expect(devbox()?.status).toBe('error')
    expect(retryButton()).not.toBeNull()
  })

  it('the connect answers a new failure before the listing does: it shows at once', async () => {
    server.connect = TIMEOUT
    // The listing the Retry sends never answers.
    listDirsCached.mockReturnValue(new Promise(() => {}))
    vi.setSystemTime(T0 + 4_000)
    await act(async () => { retryButton()!.click(); await vi.advanceTimersByTimeAsync(0) })
    expect(store.getHostStatus('devbox')?.kind).toBe('timeout')
    expect(devbox()?.status).toBe('error')
    expect(devbox()?.hostError?.kind).toBe('timeout')
  })

  it('the connect answers that it is connecting: the old failure stays hidden while the listing runs', async () => {
    server.connect = { ...base, phase: 'ssh', phaseLabel: 'Opening an SSH connection to Dev box', kind: undefined, error: undefined, attemptStartedAt: T0 + 4_000, at: T0 + 4_000, serverNow: T0 + 4_000 }
    listDirsCached.mockReturnValue(new Promise(() => {}))
    vi.setSystemTime(T0 + 4_000)
    await act(async () => { retryButton()!.click(); await vi.advanceTimersByTimeAsync(0) })
    expect(devbox()?.status).toBe('loading')
  })

  it('the connect restates the failure that was on screen: it stays hidden while the listing runs', async () => {
    server.connect = AUTH
    listDirsCached.mockReturnValue(new Promise(() => {}))
    vi.setSystemTime(T0 + 4_000)
    await act(async () => { retryButton()!.click(); await vi.advanceTimersByTimeAsync(0) })
    expect(store.getHostStatus('devbox')?.kind).toBe('auth')
    expect(devbox()?.status).toBe('loading')
  })
})
