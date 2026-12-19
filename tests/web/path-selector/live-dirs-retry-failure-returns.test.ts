/**
 * After Retry in the folder picker, the failure card comes back as soon as a newer frame says the
 * same failure, not when the slow listing request answers.
 *
 * Retry hides the failure the store held (useLiveDirs retrySuppressRef, isRetriedFailure) until a
 * frame newer than it arrives. Since 2026-12-17 a frame that says what the entry says and moves
 * only the clock keeps the entry's object and draws no reader (useHostStatus keptAsSame), so the
 * picker never looked again: the card stayed hidden behind "loading" until the listing answered.
 * The store now tells every frame it takes (onHostFrame), and the picker lifts the retry then.
 *
 * Where the same failure comes again with a newer clock: the server pushing the host's status
 * again (it pushes on any field change, and on a socket reconnect), a re-read of the list (a wake,
 * a page past the list's freshness), and another view seeding the answer of its own connect.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../../web/node_modules/react/index.js'
import { createRoot } from '../../../web/node_modules/react-dom/client.js'
import type { HostStatus } from '../../../web/src/api/hosts'

const listDirsCached = vi.hoisted(() => vi.fn())
vi.mock('@/api/sessions', () => ({ listDirsCached }))
// The server's answer to a re-read: the latest frame it built.
const server = vi.hoisted(() => ({ latest: null as unknown }))
vi.mock('@/api/hosts', () => ({
  fetchHostStatus: async () => (server.latest ? [structuredClone(server.latest)] : []),
  connectHost: async () => undefined, checkHostReadiness: async () => undefined,
}))
const ws = vi.hoisted(() => {
  const handlers = new Map<string, Set<(data: unknown) => void>>()
  return {
    wsClient: {
      state: 'connected',
      onEvent(name: string, cb: (data: unknown) => void) {
        if (!handlers.has(name)) handlers.set(name, new Set())
        handlers.get(name)!.add(cb)
      },
      offEvent(name: string, cb: (data: unknown) => void) { handlers.get(name)?.delete(cb) },
    },
    emit(name: string, data: unknown) { for (const cb of handlers.get(name) ?? []) cb(structuredClone(data)) },
  }
})
vi.mock('@/api/ws', () => ({ wsClient: ws.wsClient }))

const { useLiveDirs } = await import('../../../web/src/components/sessions/path-selector/useLiveDirs')
const { __resetHostStatusForTests, hydrateHostStatus, seedHostStatus } = await import('../../../web/src/hooks/useHostStatus')

const T0 = 1_900_000_000_000
let at = T0
const FAILED = {
  host: 'devbox', label: 'Dev box', hostname: 'devbox.example.com', connected: false, phase: 'failed', phaseLabel: '',
  steps: [], phaseElapsedMs: 0, connectElapsedMs: 0, kind: 'auth', error: 'Permission denied (publickey).', retryable: true,
}
const failedFrame = (atMs = ++at): HostStatus => ({ ...FAILED, at: atMs, serverNow: atMs } as unknown as HostStatus)
const AUTH = { dirs: [], parent: '', exists: true, hostError: { kind: 'auth', message: 'Permission denied (publickey).', hint: 'Check the key.' } }

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let el: HTMLElement
let live: ReturnType<typeof useLiveDirs>

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => { vi.useRealTimers() })
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(T0)
  at = T0
  listDirsCached.mockReset()
  server.latest = null
  __resetHostStatusForTests()
  el = (globalThis as unknown as { document: Document }).document.createElement('div')
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
})

const HOSTS = [{ alias: 'devbox', label: 'Dev box', hostname: 'devbox.example.com' }]
function Probe() {
  live = useLiveDirs('/srv/data/', 'devbox', HOSTS as never)
  return null
}
const devbox = () => live.byHost.get('devbox')

async function push(f: HostStatus): Promise<void> {
  server.latest = f
  await act(async () => { ws.emit('host:status', f); await vi.advanceTimersByTimeAsync(0) })
}

/** A failed host shows its card; Retry hides it while the listing request it sent never answers. */
async function retried(): Promise<void> {
  await push(failedFrame())
  listDirsCached.mockResolvedValueOnce(AUTH)
  root = createRoot(el)
  await act(async () => { root!.render(createElement(Probe)) })
  await act(async () => { await vi.advanceTimersByTimeAsync(200) })
  expect(devbox()?.status).toBe('error')
  listDirsCached.mockReturnValue(new Promise(() => {}))
  await act(async () => { live.retryHost('devbox'); await vi.advanceTimersByTimeAsync(0) })
  expect(devbox()?.status).toBe('loading')
}

describe('useLiveDirs: a retried failure comes back with the next frame that says it', () => {
  it('a pushed frame with the same failure, only its clock newer', async () => {
    await retried()
    await push(failedFrame())
    expect(devbox()?.status).toBe('error')
    expect(devbox()?.hostError?.kind).toBe('auth')
  })

  it('a re-read of the list that says the same failure', async () => {
    await retried()
    server.latest = failedFrame()
    await act(async () => { await hydrateHostStatus({ force: true }); await vi.advanceTimersByTimeAsync(0) })
    expect(devbox()?.status).toBe('error')
  })

  it("another view's connect answer seeded with the same failure", async () => {
    await retried()
    await act(async () => { seedHostStatus(failedFrame()); await vi.advanceTimersByTimeAsync(0) })
    expect(devbox()?.status).toBe('error')
  })

  it('the very frame the user retried, delivered again, keeps the card hidden', async () => {
    await retried()
    await push(failedFrame(at))
    expect(devbox()?.status).toBe('loading')
  })
})
