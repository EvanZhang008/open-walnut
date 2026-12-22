/**
 * A switch of the config's `ui` block is a store its views read (web/src/hooks/ui-flag.ts).
 *
 * The switch was a state of each view, set from an effect. A view that mounted once the config was
 * read set its state to the value it had started from, and the first read of the config told every
 * mounted view the value it already showed. React renders nothing for such a call, but keeps it in
 * the view's queue, and the view's next draw at another priority runs once more for it alone.
 * 2026-12-22, Home > Org in both engines: a message row reads two switches, and 770 of the 881
 * hook queues that held such a call with the page at rest were theirs.
 *
 * Real React over linkedom. A host mounts views of one switch; the config's answers, the server's
 * `config:changed` and the write of the key are the test's. Each world has a document and the
 * app's modules of its own (the switch keeps its value in its module).
 *
 * Held:
 *  - no view is left with an update waiting in its queue (helpers/queued-updates.ts), whenever it
 *    mounts: before the config is read, once it is, or while a value is being set;
 *  - a read or a write that says what the views show runs no view's body; one that says another
 *    value runs each once;
 *  - what the switch did before: one config request for the page, the last value read here until
 *    it answers, `whenUnset` and the fallback for an unset key, the one key written, the echo of
 *    its own write passed over.
 * The control mounts a view on a state of its own that an effect sets to the value it holds, as a
 * view of the switch was: one update waits on each.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { watchQueuedUpdates } from './helpers/queued-updates'

// Before any react-dom loads: each copy looks for the commit hook once, as it loads.
const queued = watchQueuedUpdates()

const CONFIG = '../../web/src/api/config'
const WS = '../../web/src/api/ws'
const STORAGE_KEY = 'walnut:show-walnut-additions'
const KEY = 'show_walnut_additions'
/** ui-flag.ts SELF_CHANGE_COOLDOWN: how long the echo of the switch's own write is passed over. */
const SELF_CHANGE_COOLDOWN_MS = 3000

interface World {
  /** `n` more views of the switch. `flipTo`: a sibling mounted with them sets the switch as the commit lays out, before any of them listens. */
  mount(n: number, flipTo?: boolean): Promise<void>
  /** `n` views on a state of their own, set from an effect to the value it holds. */
  mountPlain(n: number): Promise<void>
  /** What each view shows, in the order they mounted. */
  shown(): string[]
  /** How often each view's body ran. */
  runs(): number[]
  /** The updates waiting in the views' queues. */
  waiting(): number
  /** The config requests made so far. */
  asked(): number
  /** The oldest request not yet answered answers with this `ui` block. */
  answer(ui: Record<string, unknown>): Promise<void>
  /** The server says the config changed (`key`: the block that did; none: it does not say). */
  changed(key?: string): Promise<void>
  set(v: boolean): Promise<void>
  now(): boolean
  /** The keys written to the config, in order. */
  wrote(): Array<[string, unknown]>
  stored(): string | null
}

/** The pages a test opened: closed after it, passed or not, so the next test counts its own views alone. */
const open: Array<() => Promise<void>> = []

/** The switch in a page of its own. `stored`: what an earlier visit left in localStorage. */
async function world(opts: { stored?: '0' | '1'; fallback?: boolean; whenUnset?: () => Promise<boolean> } = {}): Promise<World> {
  const { window: win, document: doc } = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const store = new Map<string, string>()
  if (opts.stored) store.set(STORAGE_KEY, opts.stored)
  const g = globalThis as unknown as Record<string, unknown>
  Object.assign(g, {
    window: win, document: doc, Node: win.Node, Element: win.Element, HTMLElement: win.HTMLElement, Event: win.Event,
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) } },
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  if (!g.navigator) g.navigator = { platform: 'Linux', userAgent: 'node' }

  const asks: Array<(config: unknown) => void> = []
  let asked = 0
  const wrote: Array<[string, unknown]> = []
  const heard: Record<string, (data: unknown) => void> = {}
  vi.resetModules()
  vi.doMock(CONFIG, () => ({
    fetchConfig: () => { asked++; return new Promise((resolve) => { asks.push(resolve) }) },
    updateConfigKeys: async (section: string, keys: unknown) => { wrote.push([section, keys]); return { ok: true } },
  }))
  vi.doMock(WS, () => ({ wsClient: { onEvent: (name: string, cb: (data: unknown) => void) => { heard[name] = cb } } }))
  const { act, createElement, useEffect, useLayoutEffect, useState } = await import('../../web/node_modules/react/index.js')
  const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
  const { createUiFlag } = await import('../../web/src/hooks/ui-flag')
  const flag = createUiFlag({ key: KEY, storageKey: STORAGE_KEY, fallback: opts.fallback ?? false, ...(opts.whenUnset ? { whenUnset: opts.whenUnset } : {}) })

  const runs: number[] = []
  function View({ id }: { id: number }) {
    runs[id] = (runs[id] ?? 0) + 1
    return createElement('i', { 'data-view': id }, flag.use() ? 'on' : 'off')
  }
  function PlainView({ id }: { id: number }) {
    runs[id] = (runs[id] ?? 0) + 1
    const [on, setOn] = useState(true)
    useEffect(() => { setOn(true) }, [])
    return createElement('i', { 'data-view': id }, on ? 'on' : 'off')
  }
  function Flipper({ to }: { to: boolean }) {
    useLayoutEffect(() => { flag.set(to) }, [to])
    return null
  }
  let grow: (more: unknown[]) => void = () => {}
  function Host() {
    const [parts, setParts] = useState<unknown[]>([])
    grow = (more) => setParts((was: unknown[]) => [...was, ...more])
    return parts
  }
  const host = doc.createElement('div')
  doc.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement(Host)) })
  open.push(async () => { await act(async () => { root.unmount() }) })
  let views = 0
  const add = async (n: number, of: typeof View, also: unknown[] = []) => {
    const more = Array.from({ length: n }, () => { const id = views++; return createElement(of, { key: `v${id}`, id }) })
    await act(async () => { grow([...also, ...more]) })
  }

  return {
    mount: (n, flipTo) => add(n, View, flipTo === undefined ? [] : [createElement(Flipper, { key: `flip${views}`, to: flipTo })]),
    mountPlain: (n) => add(n, PlainView),
    shown: () => [...host.querySelectorAll('[data-view]')].map((el) => el.textContent ?? ''),
    runs: () => [...runs],
    waiting: () => queued.read().filter((q) => q.component === 'View' || q.component === 'PlainView').reduce((n, q) => n + q.lanes.length, 0),
    asked: () => asked,
    // The answer, then the turns the switch takes to publish it (one more where `whenUnset` is asked).
    answer: async (ui) => { await act(async () => { asks.shift()!({ ui }); for (let turn = 0; turn < 8; turn++) await Promise.resolve() }) },
    changed: async (key) => { await act(async () => { heard['config:changed']!(key === undefined ? {} : { key }) }) },
    set: async (v) => { await act(async () => { flag.set(v) }) },
    now: () => flag.now(),
    wrote: () => wrote,
    stored: () => store.get(STORAGE_KEY) ?? null,
  }
}

const all = (n: number, value: string | number) => Array.from({ length: n }, () => value)

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }) })
afterEach(async () => {
  for (const close of open.splice(0)) await close()
  vi.useRealTimers(); vi.doUnmock(CONFIG); vi.doUnmock(WS)
})

describe('a switch of the ui block is a store its views read', () => {
  it('views mounted before the config is read show the last value read here, ask once, and hear nothing when the config says the same', async () => {
    const w = await world({ stored: '1' })
    await w.mount(5)
    expect(w.shown()).toEqual(all(5, 'on'))
    expect(w.asked(), 'config requests for five views').toBe(1)
    await w.answer({ [KEY]: true })
    expect({ shown: w.shown(), runs: w.runs(), waiting: w.waiting() }).toEqual({ shown: all(5, 'on'), runs: all(5, 1), waiting: 0 })
  })

  it('a view that mounts once the config is read starts with its value, asks nothing and holds no update', async () => {
    const w = await world({ stored: '1' })
    await w.mount(2)
    await w.answer({ [KEY]: true })
    await w.mount(5)
    expect({ shown: w.shown(), runs: w.runs(), waiting: w.waiting(), asked: w.asked() }).toEqual({ shown: all(7, 'on'), runs: all(7, 1), waiting: 0, asked: 1 })
  })

  it('a config that says another value draws every view once with it, and is what the next visit starts from', async () => {
    const w = await world({ stored: '1' })
    await w.mount(4)
    await w.answer({ [KEY]: false })
    expect({ shown: w.shown(), runs: w.runs(), waiting: w.waiting(), stored: w.stored() }).toEqual({ shown: all(4, 'off'), runs: all(4, 2), waiting: 0, stored: '0' })
    await w.mount(2)
    expect({ shown: w.shown(), runs: w.runs().slice(4) }).toEqual({ shown: all(6, 'off'), runs: all(2, 1) })
  })

  it('the server\'s word that the ui block changed reads the config again: the same value runs no view, another runs each once', async () => {
    const w = await world({ stored: '0' })
    await w.mount(3)
    await w.answer({ [KEY]: false })
    await w.changed('ui')
    expect(w.asked(), 'config requests after a change of the ui block').toBe(2)
    await w.answer({ [KEY]: false })
    expect({ runs: w.runs(), waiting: w.waiting() }, 'after a read that says the same').toEqual({ runs: all(3, 1), waiting: 0 })
    await w.changed('hosts')
    expect(w.asked(), 'config requests after a change of another block').toBe(2)
    await w.changed()
    expect(w.asked(), 'config requests after a change that names no block').toBe(3)
    await w.answer({ [KEY]: true })
    expect({ shown: w.shown(), runs: w.runs(), waiting: w.waiting() }, 'after a read that says another value').toEqual({ shown: all(3, 'on'), runs: all(3, 2), waiting: 0 })
  })

  it('set: every view shows the value at once, the one key is written, and the echo of that write is not read again', async () => {
    const w = await world({ stored: '0' })
    await w.mount(3)
    await w.answer({ [KEY]: false })
    await w.set(true)
    expect({ shown: w.shown(), runs: w.runs(), waiting: w.waiting(), now: w.now(), stored: w.stored() }).toEqual({ shown: all(3, 'on'), runs: all(3, 2), waiting: 0, now: true, stored: '1' })
    expect(w.wrote()).toEqual([['ui', { [KEY]: true }]])
    await w.changed('ui')
    expect(w.asked(), 'config requests while the write\'s echo is due').toBe(1)
    await w.set(true)
    expect({ runs: w.runs(), waiting: w.waiting() }, 'set to the value shown').toEqual({ runs: all(3, 2), waiting: 0 })
    vi.setSystemTime(Date.now() + SELF_CHANGE_COOLDOWN_MS + 1)
    await w.changed('ui')
    expect(w.asked(), 'config requests once the echo is past').toBe(2)
  })

  it('a value set between a view\'s draw and its start of listening is the one it shows', async () => {
    const w = await world({ stored: '1' })
    await w.mount(1)
    await w.answer({ [KEY]: true })
    // The new views draw `on`; a sibling's layout effect sets `off` before any of them listens.
    await w.mount(4, false)
    expect({ shown: w.shown(), waiting: w.waiting() }).toEqual({ shown: all(5, 'off'), waiting: 0 })
    expect(Math.max(...w.runs()), 'runs of a view\'s body').toBeLessThanOrEqual(2)
  })

  it('a key the config does not set: the fallback, or what `whenUnset` answers', async () => {
    const plain = await world({ fallback: true })
    await plain.mount(2)
    expect(plain.shown(), 'nothing read here yet: the fallback').toEqual(all(2, 'on'))
    await plain.answer({})
    expect({ shown: plain.shown(), runs: plain.runs(), stored: plain.stored() }).toEqual({ shown: all(2, 'on'), runs: all(2, 1), stored: '1' })
    const asked = await world({ fallback: false, whenUnset: async () => true })
    await asked.mount(2)
    expect(asked.shown()).toEqual(all(2, 'off'))
    await asked.answer({})
    expect({ shown: asked.shown(), runs: asked.runs(), waiting: asked.waiting() }).toEqual({ shown: all(2, 'on'), runs: all(2, 2), waiting: 0 })
  })

  it('the control: a view on a state of its own, set from an effect to the value it holds, is left with one update', async () => {
    const w = await world()
    await w.mountPlain(3)
    expect({ shown: w.shown(), runs: w.runs(), waiting: w.waiting() }).toEqual({ shown: all(3, 'on'), runs: all(3, 1), waiting: 3 })
  })
})
