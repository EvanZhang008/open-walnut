/**
 * The real useSessionHistory tells the chat-open clocks (web/src/utils/session-open-latency.ts)
 * which full reads are on their way, as the open's wait decides on them:
 *  - a full read the load holds until its page shows is on its way from the hold until the load
 *    sends it (its recorder made first) or ends: back on Home, a restore wait decided in the show's
 *    commit, a task before the held read goes, waits for that read instead of being current at once;
 *  - a full read that gives way to IndexedDB's copy speaks for no open from that moment: it is
 *    dropped then, not when the slow server answers it.
 * Rendered the way tests/web/home-away-chat-history-still.test.ts renders the hook.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

type Row = { role: string; text: string; msgId: string }
const fake = vi.hoisted(() => ({
  cached: null as null | Record<string, unknown>,
  screen: [] as Row[],
  idb: null as null | Promise<unknown>,
  events: [] as string[],
  sent: 0,
}))
vi.mock('@/api/sessions', () => ({
  HISTORY_TAIL_LIMIT: 400,
  HISTORY_LOADING_JOIN_BUDGET_MS: 600_000,
  HISTORY_LOADING_JOIN_GAP_MS: 1_000,
  fetchSessionHistory: (_sessionId: string, opts: { source?: string } = {}) => {
    // The first screen answers at once; a full read stays out (a slow host).
    if (opts.source === 'streams') return Promise.resolve({ messages: fake.screen })
    return new Promise(() => {})
  },
  fetchSessionHistoryBefore: async () => ({ messages: [] }),
}))
vi.mock('@/cache/session-cache', () => ({
  trackSession: () => {},
  getHistoryCache: () => fake.cached ?? undefined,
  setHistoryCache: () => {},
}))
vi.mock('@/cache/history-idb', () => ({ idbGetHistory: () => fake.idb ?? Promise.resolve(null) }))
vi.mock('@/api/session-open-prime', () => ({ takeSessionOpenHistory: () => null }))
vi.mock('@/utils/session-open-latency', () => ({
  hasReadableOpenRows: (rows: unknown[]) => rows.length > 0,
  rowsChange: () => ({}),
  noteSessionOpenSource: () => {},
  noteSessionReadHeld: () => { fake.events.push('held'); return () => { fake.events.push('released') } },
  sessionOpenCurrentRecorder: () => {
    const n = ++fake.sent
    fake.events.push(`sent ${n}`)
    return Object.assign(() => { fake.events.push(`answered ${n}`) }, { drop: () => { fake.events.push(`dropped ${n}`) } })
  },
  sessionOpenStageRecorder: () => () => {},
}))

const { useSessionHistory } = await import('../../web/src/hooks/useSessionHistory')

/** The page's signal as App.tsx owns it: moved in the commit that shows or hides the page. */
function pageSignal(shown: boolean) {
  const watchers = new Set<(s: boolean) => void>()
  return {
    shown,
    watch(fn: (s: boolean) => void) { watchers.add(fn); return () => { watchers.delete(fn) } },
    set(next: boolean) { if (this.shown === next) return; this.shown = next; for (const fn of [...watchers]) fn(next) },
  }
}
type Signal = ReturnType<typeof pageSignal>

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
})

let root: ReturnType<typeof createRoot> | undefined
beforeEach(() => {
  Object.assign(fake, { cached: null, screen: [], idb: null, events: [], sent: 0 })
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (cb: (t: number) => void) => setTimeout(() => cb(performance.now()), 16))
  vi.stubGlobal('cancelAnimationFrame', (id: ReturnType<typeof setTimeout>) => clearTimeout(id))
  root = createRoot(document.createElement('div'))
})
afterEach(async () => {
  await act(async () => { root?.unmount() })
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
const frames = async (ms = 50) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
function Chat({ shown }: { shown: Signal | boolean }) {
  useSessionHistory('s-held', 0, shown)
  return null
}
const rows: Row[] = [{ role: 'user', text: 'Ship the fix', msgId: 'm-1' }]

describe('useSessionHistory: the full reads on their way, as the chat-open clocks read them', () => {
  it("a cached chat's check held while its page is away is on its way until it is sent, its recorder made first", async () => {
    fake.cached = { messages: rows, msgCount: 1, baseOffset: 0 }
    const signal = pageSignal(false)
    await act(async () => { root!.render(createElement(Chat, { shown: signal })) })
    await frames()
    expect(fake.events, 'held while away').toEqual(['held'])
    await act(async () => { signal.set(true) })
    expect(fake.events, 'still held in the show commit').toEqual(['held'])
    await frames(1)
    expect(fake.events).toEqual(['held', 'sent 1', 'released'])
  })

  it('a first load held while its page is away is on its way through the IndexedDB race, until its full read is sent', async () => {
    fake.screen = rows
    const signal = pageSignal(false)
    await act(async () => { root!.render(createElement(Chat, { shown: signal })) })
    await frames()
    expect(fake.events).toEqual(['held'])
    await act(async () => { signal.set(true) })
    // The race's grace, the first screen, then its full read.
    await frames(500)
    expect(fake.events).toEqual(['held', 'sent 1', 'released'])
  })

  it('a load that ends while its page is away releases what it held', async () => {
    fake.cached = { messages: rows, msgCount: 1, baseOffset: 0 }
    const signal = pageSignal(false)
    await act(async () => { root!.render(createElement(Chat, { shown: signal })) })
    await frames()
    await act(async () => { root!.unmount() })
    root = undefined
    expect(fake.events).toEqual(['held', 'released'])
  })

  it("the full read given way to IndexedDB's late copy is dropped then, not when the slow server answers it", async () => {
    let answerIdb: (v: unknown) => void = () => {}
    fake.idb = new Promise((resolve) => { answerIdb = resolve })
    await act(async () => { root!.render(createElement(Chat, { shown: true })) })
    // IndexedDB given up on: the network load, its first screen empty, sends its full read (still out).
    await frames(3_100)
    expect(fake.events).toEqual(['sent 1'])
    await act(async () => { answerIdb({ messages: rows, msgCount: 1, baseOffset: 0 }) })
    await frames(1)
    expect(fake.events.slice(0, 2), 'dropped as it gave way, its fetch still out').toEqual(['sent 1', 'dropped 1'])
    expect(fake.events, "the copy's own check").toContain('sent 2')
  })
})
