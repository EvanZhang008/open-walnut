/**
 * A move to and from Home draws no chat history (2026-12-11).
 *
 * App.tsx keeps Home mounted behind every other route and hides it. SessionChatHistory read
 * RouteShownContext (and so did useReadingPlace, which it calls), so every show and hide drew the
 * whole chat again, every row built anew: on a big chat a Chromium profile measured 108 ms a return
 * to Home (rowsOf 40 ms, isAckPart 31 ms) against a 300 ms budget for the whole switch. What only
 * has to stop while Home is away and go on once it shows reads RouteShownSignalContext instead,
 * and watches it: the held history read, the line anchor, the reading place's restore.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const fake = vi.hoisted(() => ({
  cached: null as null | Record<string, unknown>,
  fetches: [] as string[],
  anchorReads: 0,
  applied: 0,
  place: null as null | Record<string, unknown>,
}))
vi.mock('@/api/sessions', () => ({
  HISTORY_TAIL_LIMIT: 400,
  HISTORY_LOADING_JOIN_BUDGET_MS: 600_000,
  HISTORY_LOADING_JOIN_GAP_MS: 1_000,
  fetchSessionHistory: async (sessionId: string) => {
    fake.fetches.push(sessionId)
    const rows = (fake.cached?.messages ?? []) as unknown[]
    return { messages: rows, cursor: rows.length }
  },
  fetchSessionHistoryBefore: async () => ({ messages: [] }),
}))
vi.mock('@/cache/session-cache', () => ({
  trackSession: () => {},
  getHistoryCache: () => fake.cached ?? undefined,
  setHistoryCache: () => {},
}))
vi.mock('@/cache/history-idb', () => ({ idbGetHistory: async () => null }))
vi.mock('@/api/session-open-prime', () => ({ takeSessionOpenHistory: () => null }))
vi.mock('@/utils/session-open-latency', () => ({
  hasReadableOpenRows: (rows: unknown[]) => rows.length > 0,
  rowsChange: () => ({}),
  noteSessionOpenSource: () => {},
  noteSessionReadHeld: () => () => {},
  sessionOpenCurrentRecorder: () => Object.assign(() => {}, { drop: () => {} }),
  sessionOpenStageRecorder: () => () => {},
}))
// The rest of the module as it is: a new export its hook reads needs no line here.
vi.mock('../../web/src/components/sessions/line-anchor', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../web/src/components/sessions/line-anchor')>()),
  readLineAnchor: () => { fake.anchorReads++; return { node: null, offset: 0, top: 0 } },
  lineAnchorDrift: () => null,
  applyLineAnchor: () => {},
  followsAtResize: () => false,
}))
vi.mock('../../web/src/components/sessions/reading-place', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../web/src/components/sessions/reading-place')>(),
  getPlace: () => fake.place ?? undefined,
  applyPlace: () => { fake.applied++; return 'bottom' },
  readPlace: () => null,
  setPlace: () => {},
  flushPlaces: () => {},
  placeDrift: () => null,
}))

const { useSessionHistory } = await import('../../web/src/hooks/useSessionHistory')
const { useLineAnchor } = await import('../../web/src/components/sessions/useLineAnchor')
const { useReadingPlace } = await import('../../web/src/components/sessions/useReadingPlace')
const { RouteShownSignalContext, useRouteShownSignal, whileShown } = await import('../../web/src/contexts/RouteShownContext')

/** The page's signal as App.tsx owns it (useRouteShownSignal): moved in the commit that shows or hides the page. */
function pageSignal(shown: boolean) {
  const watchers = new Set<(s: boolean) => void>()
  return {
    shown,
    watch(fn: (s: boolean) => void) { watchers.add(fn); return () => { watchers.delete(fn) } },
    set(next: boolean) { if (this.shown === next) return; this.shown = next; for (const fn of [...watchers]) fn(next) },
  }
}
type Signal = ReturnType<typeof pageSignal>

/** A scroll box with a size (linkedom lays nothing out). */
function box(): HTMLDivElement {
  const el = document.createElement('div') as HTMLDivElement
  for (const [k, v] of Object.entries({ clientWidth: 600, clientHeight: 400, scrollHeight: 2000 })) Object.defineProperty(el, k, { value: v, configurable: true })
  document.body.appendChild(el)
  return el
}

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
})

let root: ReturnType<typeof createRoot> | undefined
let draws = 0
beforeEach(() => {
  draws = 0
  Object.assign(fake, { cached: null, fetches: [], anchorReads: 0, applied: 0, place: null })
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (cb: (t: number) => void) => setTimeout(() => cb(performance.now()), 16))
  vi.stubGlobal('cancelAnimationFrame', (id: ReturnType<typeof setTimeout>) => clearTimeout(id))
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('MutationObserver', class { observe() {} disconnect() {} takeRecords() { return [] } })
  root = createRoot(document.createElement('div'))
})
afterEach(async () => {
  await act(async () => { root?.unmount() })
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
const flip = async (signal: Signal, shown: boolean) => { await act(async () => { signal.set(shown) }) }
const frames = async (ms = 50) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const inPage = (signal: Signal | null, el: ReturnType<typeof createElement>) => createElement(RouteShownSignalContext.Provider, { value: signal }, el)

describe('useSessionHistory watches the page it is on', () => {
  const rows = [{ role: 'user', text: 'Ship the fix', msgId: 'm-1' }]
  function Chat({ shown }: { shown: Signal | boolean | null }) {
    draws++
    useSessionHistory('s-1', 0, shown)
    return null
  }

  it('holds the full read while away and runs it once shown, with no draw for the flip', async () => {
    fake.cached = { messages: rows, msgCount: 1, baseOffset: 0 }
    const signal = pageSignal(false)
    await act(async () => { root!.render(createElement(Chat, { shown: signal })) })
    await frames()
    expect(fake.fetches, 'no server read while the page is away').toEqual([])
    const before = draws
    await flip(signal, true)
    expect(draws - before, 'draws for showing the page').toBe(0)
    await frames(1)
    expect(fake.fetches, 'the held read, once shown').toEqual(['s-1'])
    await frames()
    await flip(signal, false)
    await flip(signal, true)
    await frames()
    expect(fake.fetches, 'nothing more was held').toEqual(['s-1'])
  })

  it('draws nothing and reads nothing for a move away and back with nothing held', async () => {
    fake.cached = { messages: rows, msgCount: 1, baseOffset: 0 }
    const signal = pageSignal(true)
    await act(async () => { root!.render(createElement(Chat, { shown: signal })) })
    await frames()
    expect(fake.fetches).toEqual(['s-1'])
    const before = draws
    await flip(signal, false)
    await frames()
    await flip(signal, true)
    await frames()
    expect(draws - before, 'draws for a move away and back').toBe(0)
    expect(fake.fetches).toEqual(['s-1'])
  })

  it('still takes a value from a caller that draws for it (SessionPanel)', async () => {
    fake.cached = { messages: rows, msgCount: 1, baseOffset: 0 }
    await act(async () => { root!.render(createElement(Chat, { shown: false })) })
    await frames()
    expect(fake.fetches).toEqual([])
    await act(async () => { root!.render(createElement(Chat, { shown: true })) })
    await frames()
    expect(fake.fetches).toEqual(['s-1'])
  })
})

describe('useLineAnchor watches the page it is on', () => {
  it('reads no anchor while away and reads it again once shown, with no draw', async () => {
    const el = box()
    const containerRef = { current: el }
    const isAtBottom = { current: false }
    const selectionActive = () => false
    function Timeline({ signal }: { signal: Signal }) {
      draws++
      useLineAnchor({ containerRef, isAtBottom, shown: signal, selectionActive })
      return null
    }
    const signal = pageSignal(false)
    await act(async () => { root!.render(createElement(Timeline, { signal })) })
    await frames()
    expect(fake.anchorReads, 'anchor reads while the page is away').toBe(0)
    const before = draws
    await flip(signal, true)
    await frames()
    expect(fake.anchorReads, 'the anchor is read again once shown').toBe(1)
    expect(draws - before, 'draws for showing the page').toBe(0)
  })
})

describe('useReadingPlace watches the page it is on', () => {
  it('holds a kept place while away and restores it once shown, with no draw', async () => {
    fake.place = { rows: [], width: 600, atBottom: true, at: 1 }
    const el = box()
    const containerRef = { current: el }
    const isAtBottom = { current: false }
    const args = { sessionId: 's-1', pageKey: 'root', view: 'linear', containerRef, isAtBottom, messages: [], renderNonce: '0', showRow: () => {}, drawnFrom: () => 0, loaded: true, older: false, loadOlder: () => {} }
    function Timeline() {
      draws++
      useReadingPlace(args)
      return null
    }
    const signal = pageSignal(false)
    await act(async () => { root!.render(inPage(signal, createElement(Timeline))) })
    await frames()
    expect(fake.applied, 'restores while the page is away').toBe(0)
    const before = draws
    await flip(signal, true)
    expect(fake.applied, 'the kept place, in the commit that shows the page').toBe(1)
    expect(isAtBottom.current).toBe(true)
    await frames()
    expect(draws - before, 'draws for showing the page').toBe(0)
  })
})

describe('nothing the chat history calls draws for a move to and from Home', () => {
  const WEB = path.resolve('web/src')
  const READS = /\b(useContext|use)\(RouteShownContext\)/
  const resolve = (from: string, spec: string): string | null => {
    const base = spec.startsWith('@/') ? path.join(WEB, spec.slice(2)) : spec.startsWith('.') ? path.resolve(path.dirname(from), spec) : null
    if (!base) return null
    for (const ext of ['', '.ts', '.tsx', '/index.ts', '/index.tsx']) {
      if (fs.existsSync(base + ext) && fs.statSync(base + ext).isFile()) return base + ext
    }
    return null
  }

  it('SessionChatHistory, and every hook it calls at any depth, reads the signal, never the context', () => {
    // A component it draws may read the context: that draws the component, not the rows. A hook
    // it calls runs in its render, so reading the context there draws the whole chat.
    const start = path.join(WEB, 'components/sessions/SessionChatHistory.tsx')
    const seen = new Set([start])
    const queue = [start]
    while (queue.length) {
      const file = queue.shift()!
      for (const m of fs.readFileSync(file, 'utf8').matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+['"]([^'"]+)['"]/g)) {
        const names = m[1]!.split(',').map((n) => n.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]!)
        if (!names.some((n) => /^use[A-Z]/.test(n))) continue
        const next = resolve(file, m[2]!)
        if (next && !seen.has(next)) { seen.add(next); queue.push(next) }
      }
    }
    expect(seen.size, 'the hook files it reaches (the walk works)').toBeGreaterThan(20)
    for (const f of ['components/sessions/useReadingPlace.ts', 'components/sessions/useLineAnchor.ts', 'hooks/useSessionHistory.ts']) {
      expect(seen.has(path.join(WEB, f)), f).toBe(true)
    }
    const readers = [...seen].filter((f) => READS.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(WEB, f))
    expect(readers, 'reads RouteShownContext: read RouteShownSignalContext and watch it (isShown, whileShown)').toEqual([])
  })
})

describe('the page signal under a watcher that fails, and a hide and a show in one task', () => {
  /** The owner's signal, made as App.tsx makes it (one object for the page's life). */
  async function ownedSignal(shown: boolean) {
    let made: ReturnType<typeof useRouteShownSignal> | null = null
    const root = createRoot(document.createElement('div'))
    await act(async () => { root.render(createElement(function Owner() { made = useRouteShownSignal(shown); return null })) })
    return { signal: made!, done: () => act(async () => { root.unmount() }) }
  }

  it('one watcher that throws leaves the rest to hear the change, and its error is thrown on its own', async () => {
    const { signal, done } = await ownedSignal(true)
    const later: Array<() => void> = []
    vi.stubGlobal('queueMicrotask', (fn: () => void) => { later.push(fn) })
    const heard: boolean[] = []
    signal.watch(() => { throw new Error('a column failed') })
    signal.watch((s) => { heard.push(s) })
    expect(() => signal.set(false)).not.toThrow()
    expect(heard, 'the watcher after the one that threw').toEqual([false])
    expect(signal.shown).toBe(false)
    expect(later).toHaveLength(1)
    expect(later[0]!, 'the error, thrown again in its own task').toThrow('a column failed')
    vi.unstubAllGlobals()
    await done()
  })

  it('after a commit, a hide and a show in one task start the work again; a show and a hide do nothing', async () => {
    vi.useFakeTimers()
    const { signal, done } = await ownedSignal(true)
    const log: string[] = []
    const end = whileShown(signal, () => { log.push('start'); return () => { log.push('stop') } }, { afterCommit: true })
    expect(log).toEqual(['start'])
    signal.set(false); signal.set(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(log, 'hidden and shown again in one task').toEqual(['start', 'stop', 'start'])
    signal.set(false)
    await vi.advanceTimersByTimeAsync(1)
    signal.set(true); signal.set(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(log, 'shown and hidden again in one task, while stopped').toEqual(['start', 'stop', 'start', 'stop'])
    end()
    expect(log.at(-1)).toBe('stop')
    vi.useRealTimers()
    await done()
  })
})
