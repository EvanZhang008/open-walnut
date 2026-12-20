/**
 * A status frame that lands while a host's own read is still in flight is acted on when that
 * read answers `pending`.
 *
 * The picker waits on a host only after its read answered `pending`; a `connected` or `failed`
 * frame acts on the hosts it waits on. The server's wait can end a moment before the connect
 * does, so its `pending` answer reaches the page after the `connected` frame, which found no wait
 * to act on: the host sat under a green dot on the connecting row for a whole poll gap (5 s), and
 * a host whose `failed` frame came first kept being polled behind its failure card. Same race in
 * the browser spec tests/e2e/browser/host-status-live.spec.ts, whose first read landed late on a
 * slow run. Only a frame the picker could not act on is acted on late: a failure the store held
 * before the read left is the one the server just answered past, and the poll stays its judge.
 * Fake timers: every assertion here is read before any poll gap could run out.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../../web/node_modules/react/index.js'
import { createRoot } from '../../../web/node_modules/react-dom/client.js'
import type { HostStatus } from '../../../web/src/api/hosts'

const listDirsCached = vi.hoisted(() => vi.fn())
vi.mock('@/api/sessions', () => ({ listDirsCached }))
const server = vi.hoisted(() => ({ latest: null as unknown }))
vi.mock('@/api/hosts', () => ({
  fetchHostStatus: async () => (server.latest ? [server.latest] : []),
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
    emit(name: string, data: unknown) { for (const cb of handlers.get(name) ?? []) cb(data) },
  }
})
vi.mock('@/api/ws', () => ({ wsClient: ws.wsClient }))

const { useLiveDirs } = await import('../../../web/src/components/sessions/path-selector/useLiveDirs')
const { waitReaction, waitStartOf } = await import('../../../web/src/components/sessions/path-selector/host-status-merge')
const { __resetHostStatusForTests } = await import('../../../web/src/hooks/useHostStatus')
type LiveDirs = ReturnType<typeof useLiveDirs>

const T0 = 1_900_000_000_000
let at = T0
const frame = (o: Partial<HostStatus>): HostStatus => ({
  host: 'devbox', label: 'Dev box', hostname: 'devbox.example.com', connected: false, phase: 'upload', phaseLabel: '',
  steps: [], phaseElapsedMs: 0, connectElapsedMs: 0, at: ++at, ...o,
} as HostStatus)
const UPLOAD = { connected: false, phase: 'upload' } as const
const CONNECTED = { connected: true, phase: 'connected' } as const
const FAILED = { connected: false, phase: 'failed', kind: 'auth', error: 'Permission denied (publickey).' } as const
const PENDING = { dirs: [], parent: '/srv/data/', exists: true, pending: { phase: 'upload', label: 'Uploading', elapsedMs: 0 } }
const LISTED = { dirs: ['/srv/data/a'], parent: '/srv/data/', exists: true }
/** Shorter than any poll gap (1.5 s without pushes, 5 s with them). */
const WELL_BEFORE_A_POLL_MS = 100

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
let seen: LiveDirs | null = null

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
  listDirsCached.mockReset()
  server.latest = null
  seen = null
  __resetHostStatusForTests()
  host = (globalThis as unknown as { document: Document }).document.createElement('div')
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
})

const HOSTS = [{ alias: 'devbox', label: 'Dev box', hostname: 'devbox.example.com' }]
function Probe({ path }: { path: string }) {
  seen = useLiveDirs(path, 'devbox', HOSTS as never)
  return null
}

/** The first read stays in flight until the test answers it. */
function holdFirstRead(): (answer: unknown) => Promise<void> {
  let answer!: (v: unknown) => void
  listDirsCached.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
  return async (v) => { await act(async () => { answer(v); await vi.advanceTimersByTimeAsync(0) }) }
}
async function mount(path = '/srv/data/'): Promise<void> {
  root = createRoot(host)
  await act(async () => { root!.render(createElement(Probe, { path })) })
  // Past the 150 ms debounce: the first read is sent.
  await act(async () => { await vi.advanceTimersByTimeAsync(200) })
}
/** Type on: a new prefix, whose read is sent after the 150 ms debounce (not advanced here). */
async function retype(path: string): Promise<void> {
  await act(async () => { root!.render(createElement(Probe, { path })) })
}
async function push(o: Partial<HostStatus>): Promise<void> {
  const f = frame(o)
  server.latest = f
  await act(async () => { ws.emit('host:status', f); await vi.advanceTimersByTimeAsync(0) })
}
async function elapse(ms: number): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

describe('useLiveDirs: a frame that lands while the first read is in flight', () => {
  it('connected before the pending answer: the host is listed at once, not after a poll gap', async () => {
    await push(UPLOAD)
    const answerFirst = holdFirstRead()
    await mount()
    expect(listDirsCached).toHaveBeenCalledTimes(1)
    await push(CONNECTED)
    listDirsCached.mockResolvedValue(LISTED)
    await answerFirst(PENDING)
    await elapse(WELL_BEFORE_A_POLL_MS)
    expect(listDirsCached).toHaveBeenCalledTimes(2)
    expect(seen?.byHost.get('devbox')?.status).toBe('done')
    expect(seen?.byHost.get('devbox')?.dirs).toEqual(['/srv/data/a'])
  })

  it('a server that answers pending again under a connected store is re-listed once, then polled', async () => {
    await push(UPLOAD)
    const answerFirst = holdFirstRead()
    await mount()
    await push(CONNECTED)
    listDirsCached.mockResolvedValue(PENDING)
    await answerFirst(PENDING)
    await elapse(WELL_BEFORE_A_POLL_MS)
    // The one re-list the connected frame is owed, and no loop after it: the poll goes on.
    expect(listDirsCached).toHaveBeenCalledTimes(2)
    await elapse(1000)
    expect(listDirsCached).toHaveBeenCalledTimes(2)
    await elapse(5000)
    expect(listDirsCached).toHaveBeenCalledTimes(3)
  })

  it('failed before the pending answer: the failure shows at once and the dead host is not polled', async () => {
    await push(UPLOAD)
    const answerFirst = holdFirstRead()
    await mount()
    await push(FAILED)
    listDirsCached.mockResolvedValue(PENDING)
    await answerFirst(PENDING)
    expect(seen?.byHost.get('devbox')?.status).toBe('error')
    expect(seen?.byHost.get('devbox')?.hostError?.kind).toBe('auth')
    await elapse(60_000)
    expect(listDirsCached).toHaveBeenCalledTimes(1)
  })

  it('a frame of a still-connecting phase changes nothing: the poll stays the fallback', async () => {
    await push(UPLOAD)
    const answerFirst = holdFirstRead()
    await mount()
    await push({ connected: false, phase: 'start' })
    listDirsCached.mockResolvedValue(PENDING)
    await answerFirst(PENDING)
    await elapse(WELL_BEFORE_A_POLL_MS)
    expect(listDirsCached).toHaveBeenCalledTimes(1)
    expect(seen?.byHost.get('devbox')?.status).toBe('loading')
  })
})

describe('useLiveDirs: only frames the picker could not act on are acted on late', () => {
  it('a failure the store held before the read was sent is not acted on: the server is dialling again, the poll goes on', async () => {
    await push(FAILED)
    listDirsCached.mockResolvedValue(PENDING)
    await mount()
    expect(listDirsCached).toHaveBeenCalledTimes(1)
    await elapse(6000)
    expect(listDirsCached).toHaveBeenCalledTimes(2)
    // Nor on any later poll of the same wait, nor on a frame of another host.
    await push({ host: 'otherbox', connected: true, phase: 'connected' })
    await elapse(5000)
    expect(listDirsCached).toHaveBeenCalledTimes(3)
  })

  it('a host re-listed after a connect failure that answers pending is not re-listed a second time', async () => {
    await push(FAILED)
    listDirsCached.mockResolvedValueOnce({ dirs: [], parent: '', exists: true, hostError: { kind: 'auth', message: 'Permission denied (publickey).', hint: 'Check the key.' } })
    await mount()
    listDirsCached.mockResolvedValue(PENDING)
    await push({ connected: false, phase: 'reconnecting' })
    await push(CONNECTED)
    expect(listDirsCached).toHaveBeenCalledTimes(2)
    await elapse(WELL_BEFORE_A_POLL_MS)
    expect(listDirsCached).toHaveBeenCalledTimes(2)
  })

  it('connected in a new prefix\'s debounce, while the host is waited on: the new read\'s pending answer lists it at once', async () => {
    await push(UPLOAD)
    listDirsCached.mockResolvedValueOnce(PENDING)
    await mount('/srv/data/')
    expect(listDirsCached).toHaveBeenCalledTimes(1)
    await retype('/srv/data/a')
    await push(CONNECTED)
    // The new prefix's read: the server's wait ended a moment before the connect did.
    listDirsCached.mockResolvedValueOnce(PENDING)
    listDirsCached.mockResolvedValue(LISTED)
    await elapse(200 + WELL_BEFORE_A_POLL_MS)
    expect(listDirsCached).toHaveBeenCalledTimes(3)
    expect(seen?.byHost.get('devbox')?.status).toBe('done')
  })
})

describe('useLiveDirs: a new wait starts clean', () => {
  it('a connected acted on in an earlier wait does not swallow this wait\'s connected frame', async () => {
    await push(UPLOAD)
    listDirsCached.mockResolvedValueOnce(PENDING)
    await mount('/srv/data/')
    listDirsCached.mockResolvedValueOnce(LISTED)
    await push(CONNECTED)
    expect(listDirsCached).toHaveBeenCalledTimes(2)
    expect(seen?.byHost.get('devbox')?.status).toBe('done')
    // The host drops while nothing waits on it; the next prefix finds it connecting.
    await push({ connected: false, phase: 'reconnecting' })
    listDirsCached.mockResolvedValueOnce(PENDING)
    await retype('/srv/data/a')
    await elapse(200)
    expect(listDirsCached).toHaveBeenCalledTimes(3)
    listDirsCached.mockResolvedValue(LISTED)
    await push(CONNECTED)
    expect(listDirsCached).toHaveBeenCalledTimes(4)
  })
})

describe('waitReaction, the one rule both paths read', () => {
  it('acts once per phase, and only on connected or failed', () => {
    const acted = new Map<string, string>()
    expect(waitReaction(acted, 'devbox', undefined)).toBeNull()
    expect(waitReaction(acted, 'devbox', frame(UPLOAD))).toBeNull()
    expect(waitReaction(acted, 'devbox', frame(CONNECTED))).toBe('relist')
    expect(waitReaction(acted, 'devbox', frame(CONNECTED))).toBeNull()
    expect(waitReaction(acted, 'devbox', frame(FAILED))).toBe('failed')
    expect(waitReaction(acted, 'devbox', frame(FAILED))).toBeNull()
  })

  it('counts only a status later than the wait\'s start', () => {
    const failed = frame(FAILED)
    const since = waitStartOf(failed)
    // The status held when the read left: the server answered past it.
    expect(waitReaction(new Map(), 'devbox', failed, since)).toBeNull()
    expect(waitReaction(new Map(), 'devbox', { ...failed, at: failed.at - 1 }, since)).toBeNull()
    // A later frame, or another phase in the same millisecond, is this wait's.
    expect(waitReaction(new Map(), 'devbox', { ...failed, at: failed.at + 1 }, since)).toBe('failed')
    expect(waitReaction(new Map(), 'devbox', frame({ ...CONNECTED, at: failed.at }), since)).toBe('relist')
    expect(waitStartOf(undefined)).toBeUndefined()
  })
})
