/**
 * The workflow panel (web/src/hooks/useBackgroundTasks.ts) while its session's host is reconnecting:
 * the route says "not known yet" (503 host_reconnecting) or gives the host's last panel (`stale`), and
 * the hook asks again until the host has said, so the panel of a session that ran a workflow comes
 * back by itself. A host whose link is down is asked when it is back, not on a clock; one whose link is
 * up a few times on a clock. A page put away asks nothing. "None" (204) is asked once.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import type { HostStatus } from '@/api/hosts'

const answers = vi.hoisted(() => ({ next: [] as unknown[], asked: 0 }))
const wsEvents = vi.hoisted(() => new Map<string, (data: unknown) => void>())
vi.mock('@/api/sessions', () => ({
  WORKFLOW_NOT_KNOWN_YET: 'not-known-yet',
  fetchWorkflowProgress: async () => { answers.asked += 1; return answers.next.length > 1 ? answers.next.shift() : answers.next[0] },
}))
vi.mock('@/hooks/useWebSocket', () => ({ useEvent: (name: string, fn: (data: unknown) => void) => { wsEvents.set(name, fn) } }))
vi.mock('../../web/src/hooks/useWebSocket', () => ({ useEvent: (name: string, fn: (data: unknown) => void) => { wsEvents.set(name, fn) } }))
vi.mock('@/api/hosts', () => ({ fetchHostStatus: vi.fn(() => new Promise(() => {})), connectHost: vi.fn(), checkHostReadiness: vi.fn() }))
vi.mock('@/api/ws', () => ({
  wsClient: { state: 'connected', onEvent() {}, offEvent() {}, onConnectionChange() {}, offConnectionChange() {}, subscribeAll: () => () => {} },
}))
const infos = vi.hoisted(() => [] as string[])
vi.mock('@/utils/log', () => ({ log: { info: (_s: string, line: string) => { infos.push(line) }, warn() {}, debug() {}, error() {} } }))

const LATER = 'not-known-yet'
const panel = (workflowName: string, more: object = {}) => ({ sessionId: 's1', workflowName, inFlight: 0, tasks: [], phases: [], agents: [], ...more })

type ReactModule = typeof import('../../web/node_modules/react/index.js')
let React: ReactModule
let root: { render(node: unknown): void; unmount(): void }
let shown: string | undefined
let draws: number
let useBackgroundTasks: typeof import('../../web/src/hooks/useBackgroundTasks').useBackgroundTasks
let hosts: typeof import('../../web/src/hooks/useHostStatus')
let route: typeof import('../../web/src/contexts/RouteShownContext')

function Panel({ sid }: { sid: string }) {
  shown = useBackgroundTasks(sid, 'box').workflowName
  draws += 1
  return null
}
/** The page the panel is on, shown or put away without a draw (App.tsx's Home behind another route). */
const page = {
  shown: true,
  watchers: new Set<(shown: boolean) => void>(),
  watch(fn: (shown: boolean) => void) { page.watchers.add(fn); return () => { page.watchers.delete(fn) } },
  async show(to: boolean) { page.shown = to; await act(() => { for (const fn of [...page.watchers]) fn(to) }); await pass(0) },
}
let at = 0
const link = (connected: boolean) => act(() => hosts.seedHostStatus({ host: 'box', label: 'box', phase: connected ? 'connected' : 'reconnecting', connected, at: ++at, serverNow: at } as unknown as HostStatus))
const hostAnswersReads = () => act(() => wsEvents.get('host:answers-reads')?.({ host: 'box' }))
const act = (fn: () => unknown) => React.act(async () => { await fn() })
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const mount = (sid = 's1') => act(() => root.render(React.createElement(route.RouteShownSignalContext.Provider, { value: page }, React.createElement(Panel, { sid }))))

beforeAll(() => {
  const dom = parseHTML('<!doctype html><html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
})
beforeEach(async () => {
  vi.resetModules()
  React = await import('../../web/node_modules/react/index.js')
  const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
  ;({ useBackgroundTasks } = await import('../../web/src/hooks/useBackgroundTasks'))
  hosts = await import('../../web/src/hooks/useHostStatus')
  route = await import('../../web/src/contexts/RouteShownContext')
  page.shown = true
  page.watchers.clear()
  infos.length = 0
  draws = 0
  at = 0
  wsEvents.clear()
  root = createRoot(document.createElement('div')) as typeof root
  answers.asked = 0
  shown = undefined
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(async () => {
  await act(() => root.unmount())
  vi.useRealTimers()
})

describe('the workflow panel while its host is reconnecting', () => {
  it('asks again until the host has said, then shows its panel and asks no more', async () => {
    answers.next = [LATER, LATER, panel('first')]
    await mount()
    expect(shown).toBeUndefined()
    await pass(2_000)
    await pass(3_000)
    expect(shown).toBe('first')
    await pass(60_000)
    expect(answers.asked).toBe(3)
  })

  it('"none" is asked once', async () => {
    answers.next = [null]
    await mount()
    await pass(60_000)
    expect(answers.asked).toBe(1)
  })

  it('a host back within seconds shows its own panel, never the stale one first; one that stays out shows the stale one', async () => {
    answers.next = [panel('old', { stale: true }), panel('new')]
    await mount()
    expect(shown).toBeUndefined()
    await pass(2_000)
    expect(shown).toBe('new')
    answers.next = [panel('old', { stale: true })]
    await mount('s2')
    await pass(4_000)
    expect(shown).toBeUndefined()
    await pass(1_000)
    expect(shown).toBe('old')
    // The host is back at last: its own answer takes the stale one's place.
    answers.next = [panel('new')]
    await hostAnswersReads()
    expect(shown).toBe('new')
  })

  it('its link is down: no clock asks, and its return is asked at once', async () => {
    answers.next = [LATER]
    await link(false)
    await mount()
    await pass(3_600_000)
    expect(answers.asked).toBe(1)
    // The link first; its server answers reads a moment later.
    await link(true)
    expect(answers.asked).toBe(2)
    answers.next = [panel('first')]
    await hostAnswersReads()
    expect(answers.asked).toBe(3)
    expect(shown).toBe('first')
    await hostAnswersReads()
    await pass(3_600_000)
    expect(answers.asked).toBe(3)
  })

  it('its link is up but it does not answer: asked on a clock a few times, then only on its signals', async () => {
    answers.next = [LATER]
    await link(true)
    await mount()
    await pass(3_600_000)
    expect(answers.asked).toBe(7)
    answers.next = [panel('first')]
    await hostAnswersReads()
    expect(shown).toBe('first')
  })

  it('a page put away asks nothing, whatever the host does, and asks once as it shows', async () => {
    answers.next = [LATER]
    await mount()
    await page.show(false)
    await pass(60_000)
    await link(false)
    await link(true)
    await hostAnswersReads()
    expect(answers.asked).toBe(1)
    answers.next = [panel('first')]
    await page.show(true)
    expect(answers.asked).toBe(2)
    expect(shown).toBe('first')
    // Known now: coming back again asks no more.
    await page.show(false)
    await page.show(true)
    expect(answers.asked).toBe(2)
  })

  it('a stale panel goes when its host says no workflow ran', async () => {
    answers.next = [panel('old', { stale: true })]
    await mount()
    await pass(5_000)
    expect(shown).toBe('old')
    answers.next = [null]
    await hostAnswersReads()
    expect(shown).toBeUndefined()
  })

  it('the same answer again draws nothing and says nothing', async () => {
    answers.next = [panel('old', { stale: true })]
    await mount()
    await pass(5_000)
    expect(shown).toBe('old')
    const [drawn, said] = [draws, infos.length]
    await pass(60_000)
    expect(answers.asked).toBeGreaterThan(4)
    expect(draws).toBe(drawn)
    expect(infos).toHaveLength(said)
  })

  it('a live event, or leaving the session, ends the asking', async () => {
    answers.next = [LATER]
    await mount()
    await act(() => wsEvents.get('session:background-tasks')!(panel('live')))
    await pass(60_000)
    await hostAnswersReads()
    expect(answers.asked).toBe(1)
    expect(shown).toBe('live')
    await mount('s2')
    await act(() => root.render(null))
    await link(false)
    await link(true)
    await pass(60_000)
    expect(answers.asked).toBe(2)
  })
})
