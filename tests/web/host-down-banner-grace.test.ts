/**
 * The session panel's "cannot be reached" notice waits out a short drop (2026-11-11: a
 * link a relay kept ending came back in 3 to 5 s each time, 14 times in 30 minutes, and
 * the notice blinked on and off with every drop, with nothing to explain why).
 *
 *   - a re-dial shows the notice only once it has lasted HOST_DOWN_GRACE_MS, counted from
 *     its start or from when the panel first saw it, whichever is earlier; a dial with no
 *     failure yet (what a drop reads as for its first half minute) counts from the drop;
 *   - a drop that is back within the grace never shows it;
 *   - a failed or switched-off host shows it at once;
 *   - once shown, it stays until the host is connected again;
 *   - also when its grace passed in a draw React dropped (useCommittedEffect.ts);
 *   - every kind of host problem is classified (a new one fails here until it is).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { mountForDrops } from './helpers/dropped-draw'
import type { HostStatus } from '../../web/src/api/hosts'

const state = vi.hoisted(() => ({ current: undefined as unknown }))
vi.mock('@/hooks/useHostStatus', () => ({
  useHostStatus: () => state.current,
  useHostStatusHydration: () => 'done',
  serverNow: () => Date.now(),
  seedHostStatus: () => {},
}))
vi.mock('@/hooks/useServerRole', () => ({ useIsReplicaServer: () => false, useServerCapability: () => false, useSettledServerRole: () => null }))
vi.mock('@/api/hosts', () => ({ connectHost: async () => state.current, checkHostReadiness: async () => state.current }))
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: vi.fn() } }))

const { SessionHostDownBanner, hostDownShowsAt, hostSitsIdle, hostDialsAfterDrop, HOST_DOWN_GRACE_MS } = await import('../../web/src/components/sessions/SessionHostErrorBar')
const { hostProblemOf } = await import('../../src/core/hosts/host-problem')

const T0 = 1_900_000_000_000
const up = {
  host: 'devbox', label: 'Dev box', hostname: 'dev.example.com', connected: true, phase: 'connected',
  phaseLabel: '', steps: [], phaseElapsedMs: 0, connectElapsedMs: 0, at: T0, connectedAt: T0 - 60_000,
} as HostStatus
const reconnecting = (since: number) => ({ ...up, connected: false, phase: 'reconnecting', reconnectSince: since, at: since }) as unknown as HostStatus
/** A re-dial in flight with no failure yet reads as no problem (host-problem.ts). */
const dialing = { ...up, connected: false, phase: 'tunnel', at: T0 } as unknown as HostStatus
const failed = { ...up, connected: false, phase: 'failed', kind: 'unreachable', error: 'ssh: no route', hint: 'Not reachable.', retryable: true } as HostStatus
const off = { ...up, connected: false, phase: 'off' } as unknown as HostStatus

let doc: Document
let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let el: HTMLElement
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  doc = dom.document as unknown as Document
})
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(T0)
  el = doc.createElement('div')
  doc.body.appendChild(el)
  root = createRoot(el)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  doc.body.innerHTML = ''
  vi.useRealTimers()
})

async function show(status: HostStatus | undefined): Promise<void> {
  state.current = status
  await act(async () => { root!.render(createElement(SessionHostDownBanner, { host: 'devbox', label: 'Dev box' })) })
}
async function advance(ms: number): Promise<void> {
  await act(async () => { vi.advanceTimersByTime(ms) })
}
const shown = () => !!el.querySelector('[data-testid="session-host-down"]')

describe('the host-down notice waits out a short drop', () => {
  it('a re-dial shows it only after the grace, and it stays until connected', async () => {
    await show(up)
    await show(reconnecting(T0))
    expect(shown()).toBe(false)
    await advance(HOST_DOWN_GRACE_MS / 2)
    expect(shown()).toBe(false)
    await advance(HOST_DOWN_GRACE_MS / 2 + 100)
    expect(shown()).toBe(true)
    // The next dial reads as no problem for a while: the notice holds.
    await show(dialing)
    expect(shown()).toBe(true)
    await show({ ...up, at: Date.now() })
    expect(shown()).toBe(false)
  })

  it('stays through a re-dial whose own grace is not over, also when the grace of the drop passed in a draw React dropped', async () => {
    let out: unknown = null
    // Down for a while before the panel opened: the notice is due sooner than a grace from now.
    state.current = reconnecting(T0 - HOST_DOWN_GRACE_MS + 4_000)
    const at = mountForDrops(() => { out = SessionHostDownBanner({ host: 'devbox', label: 'Dev box' }) })
    expect(out, 'within the grace').toBeNull()
    // The grace is over by the clock, and the banner's own timer, which waits 50 ms longer, has not come.
    await advance(4_010)
    at.dropped()
    await advance(100)
    expect(out, 'shown').not.toBeNull()
    state.current = dialing
    at.drawn()
    expect(out, 'still shown while it is dialled again').not.toBeNull()
    state.current = { ...up, at: Date.now() }
    at.drawn()
    expect(out, 'gone once connected').toBeNull()
    at.unmount()
  })

  it('a drop that reads as a dial with no failure yet shows it once the grace has passed since the drop', async () => {
    await show(up)
    await show({ ...dialing, at: Date.now() } as HostStatus)
    expect(shown()).toBe(false)
    await advance(HOST_DOWN_GRACE_MS + 100)
    expect(shown()).toBe(true)
    expect(el.textContent).toContain('Dev box')
    // Its first failure later turns it into a reconnect: still shown.
    await show(reconnecting(T0 + 25_000))
    expect(shown()).toBe(true)
    await show({ ...up, at: Date.now() })
    expect(shown()).toBe(false)
    // A dial back within the grace never shows it.
    await show({ ...dialing, at: Date.now() } as HostStatus)
    await advance(4_000)
    await show({ ...up, at: Date.now() })
    await advance(20_000)
    expect(shown()).toBe(false)
    expect(hostDialsAfterDrop(dialing as never, null)).toBe(true)
    expect(hostDialsAfterDrop(up as never, null)).toBe(false)
    expect(hostDialsAfterDrop({ ...dialing, removed: true } as never, null)).toBe(false)
  })

  it('a drop back within the grace never shows it, drop after drop', async () => {
    await show(up)
    for (let i = 0; i < 5; i++) {
      await show(reconnecting(Date.now()))
      await advance(4_000)
      expect(shown()).toBe(false)
      await show({ ...up, at: Date.now() })
      await advance(20_000)
      expect(shown()).toBe(false)
    }
  })

  it('a re-dial already past the grace when the panel opens shows it at once', async () => {
    await show(reconnecting(T0 - 30_000))
    expect(shown()).toBe(true)
  })

  it('a failed or switched-off host shows it at once', async () => {
    await show(failed)
    expect(shown()).toBe(true)
    await show(up)
    expect(shown()).toBe(false)
    await show(off)
    expect(shown()).toBe(true)
  })
})

describe('hostDownShowsAt classifies every kind of host problem', () => {
  it('each problem type in host-problem.ts has its rule', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/core/hosts/host-problem.ts'), 'utf8')
    const union = src.slice(src.indexOf('export type HostProblem ='), src.indexOf('export type HostProblemType'))
    const types = [...union.matchAll(/type: '([a-z-]+)'/g)].map((m) => m[1]).sort()
    const RULES: Record<string, 'at once' | 'after the grace' | 'never'> = {
      off: 'at once', connect: 'at once', reconnecting: 'after the grace', readiness: 'never', listing: 'never',
    }
    expect(types).toEqual(Object.keys(RULES).sort())
    expect(hostDownShowsAt(hostProblemOf(off), T0)).toBe(0)
    expect(hostDownShowsAt(hostProblemOf(failed), T0)).toBe(0)
    expect(hostDownShowsAt(hostProblemOf(reconnecting(T0)), T0 + 5_000)).toBe(T0 + HOST_DOWN_GRACE_MS)
    expect(hostDownShowsAt(hostProblemOf(up), T0)).toBeNull()
    expect(hostDownShowsAt({ type: 'listing', hint: '', summary: '', headline: '' }, T0)).toBeNull()
  })
})

/**
 * A session whose host is added but not connected, with nothing dialling and nothing failed,
 * says so with Connect after the same grace, and a re-dial has Reconnect now: someone who
 * skipped setup must be able to connect with one click, without going to Settings.
 */
describe('one click connects a host from the session panel', () => {
  const idle = { ...up, connected: false, phase: 'idle', connectedAt: undefined } as unknown as HostStatus
  const button = (id: string) => el.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement | null

  it('an idle host shows "not connected" with Connect after the grace, gone once connected', async () => {
    await show(idle)
    expect(shown()).toBe(false)
    await advance(HOST_DOWN_GRACE_MS + 100)
    expect(shown()).toBe(true)
    expect(el.querySelector('[data-testid="session-host-idle"]')?.textContent).toContain('Dev box is not connected right now.')
    expect(button('session-host-connect')?.textContent).toBe('Connect')
    await show({ ...up, at: Date.now() })
    expect(shown()).toBe(false)
  })

  it('an idle host that connects within the grace never shows it', async () => {
    await show(idle)
    await advance(4_000)
    await show({ ...up, at: Date.now() })
    await advance(HOST_DOWN_GRACE_MS)
    expect(shown()).toBe(false)
  })

  it('a re-dial past the grace has Reconnect now', async () => {
    await show(reconnecting(T0 - 30_000))
    expect(button('session-host-reconnect')?.textContent).toBe('Reconnect now')
  })

  it('a failed host keeps Retry', async () => {
    await show(failed)
    expect(button('session-host-retry')?.textContent).toBe('Retry')
  })

  it('a removed or connected host is never idle', async () => {
    expect(hostSitsIdle({ ...idle, removed: true } as never, null)).toBe(false)
    expect(hostSitsIdle(up as never, null)).toBe(false)
    expect(hostSitsIdle(idle as never, null)).toBe(true)
    expect(hostSitsIdle(undefined, null)).toBe(false)
    expect(hostDownShowsAt(null, T0, true)).toBe(T0 + HOST_DOWN_GRACE_MS)
  })
})

describe('the ring is a wait: it turns only while the link is dialled again', () => {
  const idle = { ...up, connected: false, phase: 'idle', connectedAt: undefined } as unknown as HostStatus
  const ring = () => !!el.querySelector('[data-testid="session-host-down"] .panel-notice-glyph .wn-spinner')
  const still = () => !!el.querySelector('[data-testid="session-host-down"] .panel-notice-glyph svg')

  it('a re-dial, and the dial after it, show the ring', async () => {
    await show(reconnecting(T0 - 30_000))
    expect([ring(), still()]).toEqual([true, false])
    await show(dialing)
    expect([ring(), still()]).toEqual([true, false])
  })

  it('a failed, a switched-off and an idle host wait for nothing: a still icon, no ring', async () => {
    await show(failed)
    expect([ring(), still()]).toEqual([false, true])
    await show(up)
    await show(off)
    expect([ring(), still()]).toEqual([false, true])
    await show(up)
    await show(idle)
    await advance(HOST_DOWN_GRACE_MS + 100)
    expect([ring(), still()]).toEqual([false, true])
  })
})
