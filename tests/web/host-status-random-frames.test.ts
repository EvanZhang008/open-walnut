/**
 * Seeded random host status traffic against the real store (web/src/hooks/useHostStatus.ts) and
 * real readers, the way a day of use sends it: frames that change a host, frames that move only
 * its clock (a running timer, a countdown), the same frame twice, a late frame older than what the
 * store holds, a whole re-read of the list (a wake, a page past the 15 s TTL), a host dropping and
 * coming back, pages switched (readers mounted and unmounted), typing (a parent drawing again
 * above memoised readers) and time passing with no frame at all.
 *
 * After every step: each host's entry says what the newest frame the server sent says; a reader
 * drew in that step only when its own host changed (2026-12-17: every frame drew every reader,
 * because each carried the server's clock), or a moment of its verdict passed (the store wakes
 * its readers then: host-clock-moments.ts); and a plain reader's dot shows what hostDotOf says of
 * the entry now, also once a checking window, a flap or a reconnect's first two minutes ended
 * with no frame; a reader of the notification panel's host row and the folder picker's give-up
 * shows what those rules say now. The page's clock is not kind: a frame's server clock is off the
 * local one by up to 300 ms either way (the skew estimate moves with it), and the machine sleeps
 * (the wall clock jumps while timers keep their own delay, so they run late). A failing seed
 * prints its steps.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import type { HostStatus } from '@/api/hosts'
import { HOST_STATUS_CLOCK_FIELDS } from '@/hooks/useHostStatus'

/** The server answers a read with each host's frame built at that moment, as it does. */
const api = vi.hoisted(() => ({ build: (() => []) as () => HostStatus[], skew: 0 }))
vi.mock('@/api/hosts', () => ({
  fetchHostStatus: vi.fn(async () => api.build().map((h) => structuredClone(h))),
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
    reset() { handlers.clear() },
  }
})
vi.mock('@/api/ws', () => ({ wsClient: ws.wsClient }))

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

const HOSTS = ['alpha', 'beta', 'gamma'] as const
type Host = typeof HOSTS[number]
const T0 = 1_800_000_000_000

/** What a host is, apart from the clock: one of a few states, each with the moments it names. */
type Content =
  | { s: 'up'; connectedAt: number; checked: boolean; drops: number[] }
  | { s: 'connecting'; phase: 'ssh' | 'tunnel'; startedAt: number; phaseAt: number }
  | { s: 'failed'; kind: 'unreachable' | 'auth'; retryAt: number }
  | { s: 'reconnecting'; since: number; kind: 'unreachable' | 'timeout' }

/** The frame the server builds of `c` at `at` (its clock fields measured at `at`). */
function build(host: Host, c: Content, at: number): HostStatus {
  const base = { host, label: host, hostname: `${host}.example.com`, at, serverNow: at + api.skew, phaseElapsedMs: 0, connectElapsedMs: 0 }
  if (c.s === 'up') {
    return { ...base, connected: true, phase: 'connected', phaseLabel: `Connected to ${host}`, steps: [], connectedAt: c.connectedAt, drops: c.drops,
      ...(c.checked ? { readiness: { checkedAt: c.connectedAt + 2_000, claude: { found: true, version: '2.1.0', auth: 'ok' }, problems: [] } } : {}) } as unknown as HostStatus
  }
  if (c.s === 'connecting') {
    return { ...base, connected: false, phase: c.phase, phaseLabel: `Connecting to ${host}`, steps: [], attemptStartedAt: c.startedAt,
      phaseElapsedMs: Math.max(1, at - c.phaseAt), connectElapsedMs: Math.max(1, at - c.startedAt) } as unknown as HostStatus
  }
  if (c.s === 'reconnecting') {
    return { ...base, connected: false, phase: 'reconnecting', phaseLabel: `Reconnecting to ${host}`, steps: [], reconnectSince: c.since,
      lastKind: c.kind, lastError: `ssh: ${c.kind}`, lastHint: 'Check the network, then Retry.' } as unknown as HostStatus
  }
  return { ...base, connected: false, phase: 'failed', phaseLabel: `Could not connect to ${host}`, steps: [], error: c.kind === 'auth' ? 'Permission denied' : 'timed out',
    kind: c.kind, retryable: true, retryAt: c.retryAt, retryInMs: Math.max(1, c.retryAt - at) } as unknown as HostStatus
}

/** The entry without its clock fields, to compare with the frame the server sent last. */
const sansClock = (s: HostStatus | undefined) => {
  if (!s) return undefined
  const o = { ...(s as unknown as Record<string, unknown>) }
  for (const k of HOST_STATUS_CLOCK_FIELDS) delete o[k]
  return JSON.stringify(Object.keys(o).sort().map((k) => [k, o[k]]))
}

beforeAll(() => {
  const dom = parseHTML('<!doctype html><html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
})

async function run(seed: number, steps = 45): Promise<{ ok: true } | { ok: false; why: string; log: string[] }> {
  const rnd = mulberry32(seed)
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!
  const log: string[] = []
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(T0)
  vi.resetModules()
  ws.reset()
  const React = await import('../../web/node_modules/react/index.js')
  const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
  const hosts = await import('../../web/src/hooks/useHostStatus')
  const { hostDotOf } = await import('@open-walnut/host-problem')
  const { hostClockMoment } = await import('../../web/src/hooks/host-clock-moments')
  const { hostRowFor } = await import('../../web/src/utils/attention-banner-model')
  const { connectGaveUp } = await import('../../web/src/components/sessions/path-selector/host-status-merge')
  api.skew = 0
  const act = (fn: () => unknown) => React.act(async () => { await fn() })
  const h = React.createElement

  // The server: each host's content, and every frame it sent (a late one is one of these).
  const now = () => Date.now()
  const content = new Map<Host, Content>(HOSTS.map((x, i) => [x, i === 2
    ? { s: 'failed', kind: 'unreachable', retryAt: T0 + 60_000 }
    : { s: 'up', connectedAt: T0 - 600_000, checked: true, drops: [] }]))
  const sent = new Map<Host, HostStatus[]>(HOSTS.map((x) => [x, []]))
  const current = (x: Host) => {
    // A failure the server is about to try again has a new retry time (its countdown never ends at 0 here).
    const c = content.get(x)!
    if (c.s === 'failed' && now() >= c.retryAt - 2_000) content.set(x, { ...c, retryAt: now() + 60_000 })
    return build(x, content.get(x)!, now())
  }
  // Each answer is a frame of each host too (a failure due to retry has its new time in it).
  api.build = () => HOSTS.map((x) => { const f = current(x); sent.get(x)!.push(f); return f })

  const draws: Record<string, number> = {}
  const drawn: Record<string, string> = {}
  const One = React.memo(function One({ host, page }: { host: Host; page: string }) {
    hosts.useHostStatus(host)
    draws[`${page}:${host}`] = (draws[`${page}:${host}`] ?? 0) + 1
    return null
  })
  const Dot = React.memo(function Dot({ host }: { host: Host }) {
    // A plain reader with no clock of its own, as every view is: the store wakes it.
    const s = hosts.useHostStatus(host)
    draws[`dot:${host}`] = (draws[`dot:${host}`] ?? 0) + 1
    // What it drew last, read straight (linkedom does not follow React's text node updates).
    const title = hostDotOf(s, { now: hosts.serverNow(), label: host }).title
    drawn[host] = title
    return h('i', { 'data-dot': host }, title)
  })
  // The notification panel's row for the host (a reconnect takes one at two minutes) and the
  // folder picker's give-up at five: the two moments a dot does not show.
  const rowOf = (s: HostStatus | undefined, now: number) => s
    ? `${hostRowFor(s, { now, replica: false })?.type ?? 'line'}|${connectGaveUp(s, now) ? 'gave up' : 'waits'}`
    : 'none'
  const rowShown: Record<string, string> = {}
  const Row = React.memo(function Row({ host }: { host: Host }) {
    const s = hosts.useHostStatus(host)
    rowShown[host] = rowOf(s, hosts.serverNow())
    return null
  })
  // A reader of every host that is not memoised (the picker tabs, the quick chips, the problem
  // rows): it draws on any host's change, whatever the skew estimate says then.
  const allShown: Record<string, string> = {}
  function All() {
    const all = hosts.useAllHostStatus()
    for (const s of all) allShown[s.host] = hostDotOf(s, { now: hosts.serverNow(), label: s.host }).title
    return null
  }
  let setTyped: (n: number) => void = () => {}
  let setPage: (p: number) => void = () => {}
  function App() {
    const [typed, st] = React.useState(0)
    const [page, sp] = React.useState(0)
    setTyped = st; setPage = sp
    return h('div', { 'data-typed': typed },
      ...HOSTS.map((x) => h(One, { key: `home-${x}`, host: x, page: 'home' })),
      ...HOSTS.map((x) => h(Dot, { key: `dot-${x}`, host: x })),
      ...HOSTS.map((x) => h(Row, { key: `row-${x}`, host: x })),
      h(All, { key: 'all' }),
      ...(page === 1 ? HOSTS.map((x) => h(One, { key: `org-${x}`, host: x, page: 'org' })) : []))
  }
  const el = document.createElement('div')
  document.body.append(el)
  const root = createRoot(el) as { render(n: unknown): void; unmount(): void }
  await act(async () => { root.render(h(App)) })
  await act(() => hosts.hydrateHostStatus({ force: true }))
  let page = 0
  const changedBy = (before: Map<Host, string | undefined>) => new Set(HOSTS.filter((x) => sansClock(hosts.getHostStatus(x)) !== before.get(x)))
  const fail = (why: string) => ({ ok: false as const, why, log })

  try {
    for (let step = 0; step < steps; step++) {
      for (const k of Object.keys(draws)) draws[k] = 0
      const before = new Map(HOSTS.map((x) => [x, sansClock(hosts.getHostStatus(x))] as const))
      const entryBefore = new Map(HOSTS.map((x) => [x, hosts.getHostStatus(x)] as const))
      const startNow = hosts.serverNow()
      const x = pick(HOSTS)
      const r = rnd()
      let mounted = ''
      // Each frame's server clock is off the local one by up to 300 ms either way.
      api.skew = Math.floor(rnd() * 601) - 300
      if (r < 0.2) {
        // The host changes: up, a new connect, a failure, a link that drops and comes back.
        vi.advanceTimersByTime(200 + Math.floor(rnd() * 3_000))
        const c = content.get(x)!
        const t = now()
        const k = rnd()
        const next: Content = k < 0.3 ? { s: 'up', connectedAt: t, checked: rnd() < 0.5, drops: c.s === 'up' ? c.drops : [] }
          : k < 0.5 ? { s: 'connecting', phase: pick(['ssh', 'tunnel'] as const), startedAt: t, phaseAt: t }
          : k < 0.62 ? { s: 'failed', kind: pick(['unreachable', 'auth'] as const), retryAt: t + 30_000 + Math.floor(rnd() * 60_000) }
          : k < 0.75 ? { s: 'reconnecting', since: t, kind: pick(['unreachable', 'timeout'] as const) }
          : k < 0.88 ? { s: 'up', connectedAt: t, checked: true, drops: [...(c.s === 'up' ? c.drops : []), t - 1_000].slice(-5) }
          // A link that dropped three times in a row: "Unstable" until the oldest is half an hour old.
          : { s: 'up', connectedAt: t, checked: rnd() < 0.5, drops: [t - 3_000, t - 2_000, t - 1_000] }
        content.set(x, next)
        const f = current(x)
        sent.get(x)!.push(f)
        log.push(`change ${x} ${next.s}`)
        await act(() => ws.emit('host:status', f))
      } else if (r < 0.4) {
        // Only the clock moves: the same state read again later.
        vi.advanceTimersByTime(500 + Math.floor(rnd() * 10_000))
        const f = current(x)
        sent.get(x)!.push(f)
        log.push(`clock ${x}`)
        await act(() => ws.emit('host:status', f))
      } else if (r < 0.5) {
        // The same frame delivered twice in a row (a push and the answer to a read built in the same
        // moment). Only back to back: a frame replayed a minute late would also set the page's
        // estimate of the server clock back by that minute (noteClock), which no server does.
        vi.advanceTimersByTime(300)
        const f = current(x)
        sent.get(x)!.push(f)
        log.push(`one frame twice ${x}`)
        await act(() => ws.emit('host:status', f))
        await act(() => ws.emit('host:status', f))
      } else if (r < 0.6) {
        // A late frame, older than the newest the store holds.
        // Strictly older: a frame of the same moment delivered minutes late is no server's.
        const newestAt = Math.max(...sent.get(x)!.map((f) => f.at))
        const older = sent.get(x)!.filter((f) => f.at < newestAt)
        if (older.length) { log.push(`late frame ${x}`); await act(() => ws.emit('host:status', pick(older))) }
      } else if (r < 0.7) {
        vi.advanceTimersByTime(1_000 + Math.floor(rnd() * 20_000))
        log.push('whole list read again')
        await act(() => hosts.hydrateHostStatus({ force: true }))
      } else if (r < 0.8) {
        page = 1 - page
        mounted = page === 1 ? 'org' : ''
        log.push(page === 1 ? 'switch to a page with more readers' : 'switch back')
        await act(() => setPage(page))
      } else if (r < 0.9) {
        log.push('typing')
        for (let i = 0; i < 4; i++) { vi.advanceTimersByTime(90); await act(() => setTyped(step * 10 + i)) }
      } else if (r < 0.95) {
        // The machine sleeps: the wall clock jumps and the timers keep their delay, so they run
        // late. On waking a frame comes (the server pushes, the page reads again on focus).
        const ms = pick([200, 1_000, 20_000, 3 * 60_000, 31 * 60_000])
        log.push(`sleep ${ms / 1000} s`)
        vi.setSystemTime(now() + ms)
        const f = current(x)
        sent.get(x)!.push(f)
        await act(() => ws.emit('host:status', f))
        await act(() => { vi.advanceTimersByTime(100) })
      } else {
        // Time passes with no frame: a checking window ends, a countdown runs.
        const ms = pick([5_000, 20_000, 60_000, 130_000, 31 * 60_000, 40 * 60_000])
        log.push(`${ms / 1000} s pass`)
        await act(() => { vi.advanceTimersByTime(ms) })
      }

      for (const y of HOSTS) {
        const newest = sent.get(y)!.reduce<HostStatus | undefined>((a, f) => (!a || f.at >= a.at ? f : a), undefined)
        if (newest && sansClock(hosts.getHostStatus(y)) !== sansClock(newest)) return fail(`step ${step}: ${y}'s entry is not the newest frame's`)
      }
      const changed = changedBy(before)
      for (const y of HOSTS) {
        // A moment of its verdict passed in this step, early enough for the store's timer (50 ms
        // after it) to have run: the store woke and drew its readers. One within a step's edge may
        // be drawn in this step or the one before.
        const moment = hostClockMoment(entryBefore.get(y), startNow)
        const woke = moment !== null && moment <= hosts.serverNow() - 400
        const edge = hostClockMoment(entryBefore.get(y), startNow - 400)
        const mayWake = edge !== null && edge <= hosts.serverNow()
        const want = changed.has(y) ? 1 : 0
        // At most a frame's draw and a moment's or two (a skew moved back brings one round again).
        const ok = (n: number) => n <= want + 2 && (woke ? n >= Math.max(1, want) : mayWake ? n >= want : n === want)
        if (!mayWake && hosts.getHostStatus(y) !== entryBefore.get(y) && !changed.has(y)) return fail(`step ${step}: ${y}'s entry is a new object with nothing changed and no moment passed`)
        if (!ok(draws[`home:${y}`] ?? 0)) return fail(`step ${step}: home reader of ${y} drew ${draws[`home:${y}`] ?? 0}, its host changed: ${want === 1}, a moment passed: ${woke}`)
        if (mounted !== 'org' && page === 1 && !ok(draws[`org:${y}`] ?? 0)) return fail(`step ${step}: org reader of ${y} drew ${draws[`org:${y}`] ?? 0}, its host changed: ${want === 1}, a moment passed: ${woke}`)
        const shown = drawn[y]
        const truth = hostDotOf(hosts.getHostStatus(y), { now: hosts.serverNow(), label: y }).title
        // The wake fires 50 ms after the moment, and the skew estimate moves by up to 600 ms with a
        // frame: a step that ends inside that may still show the verdict of just before. What is
        // wrong is a verdict a second or more out of date (it never moves on by itself).
        const SLACK = 1_000
        const justBefore = hostDotOf(hosts.getHostStatus(y), { now: hosts.serverNow() - SLACK, label: y }).title
        if (shown !== truth && shown !== justBefore) return fail(`step ${step}: ${y}'s dot shows "${shown}", hostDotOf says "${truth}" of ${JSON.stringify(hosts.getHostStatus(y))} at ${hosts.serverNow() - T0}`)
        if (allShown[y] !== truth && allShown[y] !== justBefore) return fail(`step ${step}: the every-host reader shows ${y} as "${allShown[y]}", hostDotOf says "${truth}" at ${hosts.serverNow() - T0}`)
        const row = rowOf(hosts.getHostStatus(y), hosts.serverNow())
        const rowBefore = rowOf(hosts.getHostStatus(y), hosts.serverNow() - SLACK)
        if (rowShown[y] !== row && rowShown[y] !== rowBefore) return fail(`step ${step}: ${y}'s row shows "${rowShown[y]}", the rules say "${row}" at ${hosts.serverNow() - T0}`)
      }
    }
    return { ok: true }
  } finally {
    await act(async () => { root.unmount() })
    el.remove()
    vi.useRealTimers()
  }
}

describe('host status frames in random order, repeated, clock only, with page switches and typing', () => {
  it('120 seeded runs: each entry is the newest frame, a reader draws only for its own host, a clock dot is right', async () => {
    const failed: Array<{ seed: number; why: string; log: string[] }> = []
    for (let seed = 1; seed <= 120; seed++) {
      const r = await run(seed)
      if (!r.ok) failed.push({ seed, why: r.why, log: r.log })
    }
    if (failed.length) {
      expect.fail(`${failed.length} of 120 seeds: ${failed.map((f) => f.seed).join(' ')}\n${failed.slice(0, 3).map((f) => `seed ${f.seed}: ${f.why}\n  ${f.log.join('\n  ')}`).join('\n')}`)
    }
  }, 240_000)
})
