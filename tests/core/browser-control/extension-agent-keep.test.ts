/**
 * The agent's state outlives an extension reload (packages/browser-extension/src/agent-keep.ts).
 * 2026-11-10, in the user's Chrome: a self-update reload cleared storage.session while Chrome kept
 * every window and tab, so the next open made a second agent window, the agent's tab read as the
 * person's, and nothing tidied it. A fake browser here keeps its windows, tabs and groups across a
 * "reload" (storage.session emptied, the module started again) the way Chrome does.
 *
 *   - after a reload (self-update's stamp, or Chrome's onInstalled `update`), the agent window,
 *     its page, every holding (grants included), agentMade and the groups come back: the next open
 *     uses the same window, the leftover is tidied LEFT_MS after no agent holds it;
 *   - a kept id is dropped when it no longer names the same thing (gone, another window, another
 *     site, a handed tab now on another site);
 *   - a browser start (onStartup, or no word from Chrome at all) trusts no kept id;
 *   - a wake of the background (storage.session intact) changes nothing;
 *   - Safari (2026-12-22, the user's Safari): an update gives every window and tab a new id and
 *     closes the extension's own page, so no kept id names anything. The old agent window is found
 *     by the sites of its tabs in their order, is the agent window again, and its tabs are tidied;
 *     no holding comes back, and a doubt (two such windows, another tab in it) puts nothing back.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Tab = { id: number; windowId: number; url: string; groupId?: number; active?: boolean; index?: number; mark?: string; noScript?: boolean }
type Listener = (...a: any[]) => void
const listeners = { installed: [] as Listener[], startup: [] as Listener[], changed: [] as Listener[], attached: [] as Listener[], tabCreated: [] as Listener[], tabRemoved: [] as Listener[], tabMoved: [] as Listener[], tabUpdated: [] as Listener[] }
const b = {
  session: {} as Record<string, unknown>,
  local: {} as Record<string, unknown>,
  windows: new Map<number, { id: number; type: string; focused: boolean }>(),
  tabs: new Map<number, Tab>(),
  groups: new Map<number, { id: number; windowId: number }>(),
  createdWindows: 0,
  removed: [] as number[],
  nextId: 500,
  scriptLate: [] as number[],
  queryHangs: 0,
  /** Ends a `tabs.query` that hangs (queryHangs), in the order they were asked. */
  release: [] as Array<() => void>,
  /** The tabs a script was put into. */
  scripts: [] as number[],
}
const PAGE = 'chrome-extension://walnut/agent-window.html'
const area = (name: 'session' | 'local') => ({
  get: async (k: string | string[] | null) => {
    const all = b[name]
    const keys = k === null ? Object.keys(all) : Array.isArray(k) ? k : [k]
    return Object.fromEntries(keys.filter((x) => all[x] !== undefined).map((x) => [x, structuredClone(all[x])]))
  },
  set: async (o: Record<string, unknown>) => {
    const changes: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(o)) { b[name][k] = structuredClone(v); changes[k] = { newValue: v } }
    for (const f of listeners.changed) f(changes, name)
  },
  remove: async (k: string | string[]) => {
    const changes: Record<string, unknown> = {}
    for (const x of Array.isArray(k) ? k : [k]) { delete b[name][x]; changes[x] = {} }
    for (const f of listeners.changed) f(changes, name)
  },
})
const ev = (list: Listener[]) => ({ addListener: (f: Listener) => list.push(f), removeListener() {} })
const noop = () => ({ addListener() {}, removeListener() {} })
const fake = {
  runtime: { id: 'walnut', getURL: (p: string) => `chrome-extension://walnut/${p}`, onInstalled: ev(listeners.installed), onStartup: ev(listeners.startup), onMessage: noop() },
  storage: { session: area('session'), local: area('local'), onChanged: ev(listeners.changed) },
  windows: {
    get: async (id: number) => { const w = b.windows.get(id); if (!w) throw new Error('No window'); return { ...w } },
    create: async (o: { url: string }) => {
      b.createdWindows++
      const id = b.nextId++
      b.windows.set(id, { id, type: 'normal', focused: false })
      const t = { id: b.nextId++, windowId: id, url: o.url }
      b.tabs.set(t.id, t)
      return { id, tabs: [{ ...t }] }
    },
    getAll: async () => [...b.windows.values()].map((w) => ({ ...w, tabs: [...b.tabs.values()].filter((t) => t.windowId === w.id).map((t) => ({ ...t })) })),
    onRemoved: noop(),
  },
  tabs: {
    get: async (id: number) => { const t = b.tabs.get(id); if (!t) throw new Error('No tab'); return { ...t } },
    create: async (o: { url: string; windowId: number }) => { const t = { id: b.nextId++, windowId: o.windowId, url: o.url }; b.tabs.set(t.id, t); return { ...t } },
    update: async (id: number, o: { url?: string; active?: boolean }) => { const t = b.tabs.get(id)!; if (o.url) t.url = o.url; return { ...t } },
    query: async () => {
      const now = () => [...b.tabs.values()].map((t) => ({ ...t }))
      return b.queryHangs-- > 0 ? new Promise<Tab[]>((r) => { b.release.push(() => r(now())) }) : now()
    },
    remove: async (id: number) => { b.removed.push(id); b.tabs.delete(id) },
    ungroup: async (id: number) => { b.tabs.get(id)!.groupId = -1 },
    onAttached: ev(listeners.attached), onCreated: ev(listeners.tabCreated), onRemoved: ev(listeners.tabRemoved), onMoved: ev(listeners.tabMoved), onUpdated: ev(listeners.tabUpdated),
  },
  tabGroups: { get: async (id: number) => { const g = b.groups.get(id); if (!g) throw new Error('No group'); return { ...g } } },
  // The mark a page holds where only the extension's scripts read it (agent-keep.ts): it stays with the page through an update.
  scripting: {
    executeScript: async (o: { target: { tabId: number }; args: [string] }) => {
      const t = b.tabs.get(o.target.tabId)
      b.scripts.push(o.target.tabId)
      if (!t || t.noScript) throw new Error('Cannot access contents of the page')
      if (o.args[0]) t.mark = o.args[0]
      const result = t.mark ?? ''
      // (The page ran it at once; its answer may come back late.)
      const late = b.scriptLate.shift()
      if (late) await new Promise((r) => setTimeout(r, late))
      return [{ result }]
    },
  },
}
;(globalThis as any).chrome = fake

const keep = await import('../../../packages/browser-extension/src/agent-keep')
const { openInAgentWindow } = await import('../../../packages/browser-extension/src/agent-window')
const { tidyLeftovers, LEFT_MS } = await import('../../../packages/browser-extension/src/agent-tidy')
const { agentTabs } = await import('../../../packages/browser-extension/src/agent-shared')
const { KEPT_KEYS } = await import('../../../packages/browser-extension/src/session-keys')
const api = fake as unknown as Parameters<typeof keep.startKeep>[0]

/** The browser as it is mid-work: the agent window (3) with its page (30) and a task's tab (31), the person's window (1) with a tab they handed over (11). */
function working(): void {
  b.windows.set(3, { id: 3, type: 'normal', focused: false })
  b.windows.set(1, { id: 1, type: 'normal', focused: true })
  b.tabs.set(30, { id: 30, windowId: 3, url: PAGE })
  b.tabs.set(31, { id: 31, windowId: 3, url: 'https://github.com/login', groupId: 70 })
  b.tabs.set(11, { id: 11, windowId: 1, url: 'https://mail.example.com/inbox', groupId: 71 })
  b.groups.set(70, { id: 70, windowId: 3 })
  b.groups.set(71, { id: 71, windowId: 1 })
  b.session = {
    agentAlive: 1,
    agentWindow: 3,
    agentPage: 30,
    agentTabs: {
      31: { owner: 'task:a', who: 'Sign in', history: ['https://github.com/login'], grant: 'g1' },
      11: { owner: 'task:b', handed: 'example.com', history: ['https://mail.example.com/inbox'], grant: 'g2', grouped: 'g2' },
    },
    agentMade: { 31: 0 },
    agentGroups: { 'task:a': 70 },
    agentPersonGroups: { 'task:b\u00001': 71 },
    agentFilled: { 123: ['https://github.com'] },
    agentTampered: { 31: { owner: 'task:a', doc: 'd1', at: 1 } },
    agentDownloads: { 9: { owner: 'task:a', tab: 31, at: 1 } },
    debuggerCancelledAt: 5,
  }
}

/** Chrome reloads the extension: storage.session is emptied, windows and tabs stay, the background starts again. */
function reload(): void {
  b.session = {}
  keep._resetKeepForTesting()
  for (const k of Object.keys(listeners) as Array<keyof typeof listeners>) listeners[k].length = 0
}

beforeEach(() => {
  b.session = {}; b.local = {}; b.windows = new Map(); b.tabs = new Map(); b.groups = new Map(); b.createdWindows = 0; b.removed = []; b.nextId = 500; b.scriptLate = []; b.queryHangs = 0; b.release = []; b.scripts = []
  reload()
})
afterEach(() => { vi.useRealTimers(); keep._resetKeepForTesting() })

describe('after a self-update reload the agent keeps what it had', () => {
  it('the window, its page, every holding (same grants), agentMade and the groups come back', async () => {
    working()
    const before = structuredClone(b.session)
    await keep.keepForReload(api)
    reload()
    await keep.startKeep(api)
    // Every kept key is in the fixture, so a new one fails here until its rule puts it back.
    for (const k of KEPT_KEYS) { expect(before[k], k).toBeDefined(); expect(b.session[k], k).toEqual(before[k]) }
  })

  it('the next open uses the same agent window: no second window', async () => {
    working()
    await keep.keepForReload(api)
    reload()
    await keep.startKeep(api)
    const tab = await openInAgentWindow(api as never, 'https://example.org/')
    expect(b.createdWindows).toBe(0)
    expect(tab.windowId).toBe(3)
  })

  it('the restored holding reads as the task\'s, and a leftover is tidied LEFT_MS after no agent holds it', async () => {
    working()
    await keep.keepForReload(api)
    reload()
    await keep.startKeep(api)
    expect((await agentTabs.get(31))?.owner).toBe('task:a')
    expect((await agentTabs.get(11))?.grant).toBe('g2')
    // The task lets its tab go (its holding ends): it is still the agent's own, so it is tidied.
    await agentTabs.delete(31)
    const t0 = Date.now()
    expect(await tidyLeftovers(t0)).toEqual([])
    expect(await tidyLeftovers(t0 + LEFT_MS + 1)).toEqual([31])
    expect(b.removed).toEqual([31])
  })

  it('Chrome\'s onInstalled `update` (a reload with no stamp) puts it back too, once no browser start follows', async () => {
    working()
    await keep.keepForReload(api)
    delete (b.local[keep.KEPT] as { reloading?: number }).reloading
    reload()
    vi.useFakeTimers()
    const ready = keep.startKeep(api)
    for (const f of listeners.installed) f({ reason: 'update' })
    await vi.advanceTimersByTimeAsync(keep.EVENT_WAIT_MS + 10)
    await ready
    expect(b.session.agentWindow).toBe(3)
    expect(Object.keys(b.session.agentTabs as object).sort()).toEqual(['11', '31'])
  })

  it('the stamp counts once: the mirror written after the restore carries none', async () => {
    working()
    await keep.keepForReload(api)
    reload()
    await keep.startKeep(api)
    // The restore removed the stamp; the next thing in storage.local is the mirror written after it.
    await vi.waitFor(() => expect(b.local[keep.KEPT]).toBeDefined(), { timeout: 5000 })
    expect((b.local[keep.KEPT] as { reloading?: number }).reloading).toBeUndefined()
    expect((b.local[keep.KEPT] as { values: Record<string, unknown> }).values.agentWindow).toBe(3)
  })

  it('a stamp asked for while the start still decides waits for it: the kept state is never written over empty', async () => {
    working()
    await keep.keepForReload(api)
    delete (b.local[keep.KEPT] as { reloading?: number }).reloading
    reload()
    vi.useFakeTimers()
    const ready = keep.startKeep(api)
    for (const f of listeners.installed) f({ reason: 'update' })
    const stamping = keep.keepForReload(api)
    await vi.advanceTimersByTimeAsync(keep.EVENT_WAIT_MS + 10)
    await ready
    await stamping
    const kept = b.local[keep.KEPT] as { reloading?: number; values: Record<string, unknown> }
    expect(kept.values.agentWindow).toBe(3)
    expect(typeof kept.reloading).toBe('number')
  })

  it('a change is mirrored into storage.local soon after, so a reload Chrome makes by itself keeps it too', async () => {
    working()
    await keep.startKeep(api)
    await agentTabs.set(31, { owner: 'task:c', grant: 'g9' })
    await vi.waitFor(() => expect((b.local[keep.KEPT] as { values?: { agentTabs?: Record<string, { owner: string }> } } | undefined)?.values?.agentTabs?.['31']?.owner).toBe('task:c'), { timeout: 5000 })
    const kept = b.local[keep.KEPT] as { values: Record<string, Record<string, { owner: string }>>; tabs: Record<string, { windowId: number }> }
    expect(kept.values.agentTabs['31'].owner).toBe('task:c')
    expect(kept.tabs['31']).toEqual({ windowId: 3, origin: 'https://github.com' })
  })

  it('no address goes to disk: only origins, never a holding\'s address list', async () => {
    working()
    b.tabs.get(31)!.url = 'https://github.com/login/oauth?code=SECRET'
    ;(b.session.agentTabs as Record<string, { history: string[] }>)['31'].history = ['https://github.com/login/oauth?code=SECRET']
    await keep.keepForReload(api)
    expect(JSON.stringify(b.local)).not.toContain('SECRET')
    reload()
    await keep.startKeep(api)
    // It comes back as the tab's address now (in storage.session, memory only).
    expect((b.session.agentTabs as Record<string, { history: string[] }>)['31'].history).toEqual(['https://github.com/login/oauth?code=SECRET'])
  })

  it('a steady stream of changes is still mirrored within MIRROR_MAX_MS', async () => {
    working()
    await keep.startKeep(api)
    await new Promise((r) => setTimeout(r, keep.MIRROR_MS + 100))
    vi.useFakeTimers()
    const t0 = Date.now()
    let n = 0
    while (Date.now() - t0 < keep.MIRROR_MAX_MS + 500) {
      await agentTabs.set(31, { owner: `task:${n++}`, grant: 'g' })
      await vi.advanceTimersByTimeAsync(100)
    }
    const owner = (b.local[keep.KEPT] as { values: Record<string, Record<string, { owner: string }>> }).values.agentTabs['31'].owner
    expect(owner).not.toBe('task:a')
  })
})

describe('a kept id comes back only while it names the same thing', () => {
  it('a closed tab, a tab now in another window or on another site, and a handed tab on another site are dropped', async () => {
    working()
    b.tabs.set(32, { id: 32, windowId: 3, url: 'https://docs.example.org/a' })
    b.tabs.set(33, { id: 33, windowId: 3, url: 'https://shop.example.net/' })
    ;(b.session.agentTabs as Record<string, unknown>)[32] = { owner: 'task:a', grant: 'g3' }
    ;(b.session.agentTabs as Record<string, unknown>)[33] = { owner: 'task:a', grant: 'g4' }
    await keep.keepForReload(api)
    reload()
    b.tabs.delete(31) // closed
    b.tabs.get(32)!.windowId = 1 // dragged to the person's window
    b.tabs.get(33)!.url = 'https://evil.example.com/' // another site now
    b.tabs.get(11)!.url = 'https://bank.example.org/' // the handed tab left the site the person allowed
    await keep.startKeep(api)
    expect(b.session.agentTabs).toBeUndefined()
    expect(b.session.agentMade).toBeUndefined()
    expect(b.session.agentTampered).toBeUndefined()
    expect(b.session.agentWindow).toBe(3)
  })

  it('a handed tab on another page of the same origin keeps its holding', async () => {
    working()
    await keep.keepForReload(api)
    reload()
    b.tabs.get(11)!.url = 'https://mail.example.com/thread/7'
    await keep.startKeep(api)
    expect(Object.keys(b.session.agentTabs as object)).toContain('11')
  })

  it('a closed agent window is dropped with its page and groups: the next open makes a new one', async () => {
    working()
    await keep.keepForReload(api)
    reload()
    b.windows.delete(3); b.tabs.delete(30); b.tabs.delete(31); b.groups.delete(70)
    await keep.startKeep(api)
    expect(b.session.agentWindow).toBeUndefined()
    expect(b.session.agentPage).toBeUndefined()
    expect(b.session.agentGroups).toBeUndefined()
    await openInAgentWindow(api as never, 'https://example.org/')
    expect(b.createdWindows).toBe(1)
  })

  it('a group that is gone, or now in another window, is dropped', async () => {
    working()
    await keep.keepForReload(api)
    reload()
    b.groups.delete(70)
    b.groups.get(71)!.windowId = 9
    await keep.startKeep(api)
    expect(b.session.agentGroups).toBeUndefined()
    expect(b.session.agentPersonGroups).toBeUndefined()
  })

  it('what was written since the reload wins over the kept value', async () => {
    working()
    await keep.keepForReload(api)
    reload()
    b.session.agentTabs = { 31: { owner: 'task:new', grant: 'g7' } }
    await keep.startKeep(api)
    expect((b.session.agentTabs as Record<string, { owner: string }>)['31'].owner).toBe('task:new')
    expect((b.session.agentTabs as Record<string, { owner: string }>)['11'].owner).toBe('task:b')
  })
})

describe('a browser start trusts no kept id', () => {
  it('onStartup: nothing comes back, and the mirror is dropped', async () => {
    working()
    await keep.keepForReload(api)
    delete (b.local[keep.KEPT] as { reloading?: number }).reloading
    reload()
    const ready = keep.startKeep(api)
    for (const f of listeners.startup) f()
    await ready
    for (const k of KEPT_KEYS) expect(b.session[k], k).toBeUndefined()
  })

  it('onInstalled `update` and then onStartup (a folder updated while the browser was closed): nothing comes back', async () => {
    working()
    await keep.keepForReload(api)
    delete (b.local[keep.KEPT] as { reloading?: number }).reloading
    reload()
    vi.useFakeTimers()
    const ready = keep.startKeep(api)
    for (const f of listeners.installed) f({ reason: 'update' })
    await vi.advanceTimersByTimeAsync(500)
    for (const f of listeners.startup) f()
    await vi.advanceTimersByTimeAsync(keep.EVENT_WAIT_MS)
    await ready
    for (const k of KEPT_KEYS) expect(b.session[k], k).toBeUndefined()
  })

  it('a stamp, then a browser start (a crash right after it): what came back goes again, what was written since stays', async () => {
    working()
    await keep.keepForReload(api)
    reload()
    await keep.startKeep(api)
    expect(b.session.agentWindow).toBe(3)
    b.windows.set(600, { id: 600, type: 'normal', focused: false })
    await fake.storage.session.set({ agentWindow: 600 })
    for (const f of listeners.startup) f()
    await vi.waitFor(() => { for (const k of KEPT_KEYS.filter((x) => x !== 'agentWindow')) expect(b.session[k], k).toBeUndefined() }, { timeout: 2000, interval: 5 })
    expect(b.session.agentWindow).toBe(600)
  })

  it('no stamp and no word from Chrome within EVENT_WAIT_MS: nothing comes back', async () => {
    working()
    await keep.keepForReload(api)
    ;(b.local[keep.KEPT] as { reloading?: number }).reloading = Date.now() - keep.RELOAD_FRESH_MS - 1
    reload()
    vi.useFakeTimers()
    const ready = keep.startKeep(api)
    await vi.advanceTimersByTimeAsync(keep.EVENT_WAIT_MS + 10)
    await ready
    vi.useRealTimers()
    expect(b.session.agentWindow).toBeUndefined()
    expect(b.session.agentTabs).toBeUndefined()
  })
})

describe('a wake of the background changes nothing', () => {
  it('storage.session intact (its mark there): nothing is written over it', async () => {
    working()
    await keep.keepForReload(api)
    keep._resetKeepForTesting()
    b.session.agentWindow = 4
    b.windows.set(4, { id: 4, type: 'normal', focused: false })
    await keep.startKeep(api)
    expect(b.session.agentWindow).toBe(4)
  })
})

/** Safari replaces the extension: storage.session emptied, every window and tab under a new id, the extension's own page closed. */
function renumber(): void {
  const windows = new Map<number, { id: number; type: string; focused: boolean }>()
  const tabs = new Map<number, Tab>()
  for (const w of b.windows.values()) windows.set(w.id + 1000, { ...w, id: w.id + 1000 })
  for (const t of b.tabs.values()) if (t.url !== PAGE) tabs.set(t.id + 1000, { ...t, id: t.id + 1000, windowId: t.windowId + 1000, groupId: undefined })
  b.windows = windows; b.tabs = tabs; b.groups = new Map()
  reload()
}

/** The background starts in a browser that renumbers, and the browser says the extension was updated. */
async function startAfterUpdate(): Promise<void> {
  vi.useFakeTimers()
  const ready = keep.startKeep(api, true)
  for (const f of listeners.installed) f({ reason: 'update' })
  await vi.advanceTimersByTimeAsync(keep.EVENT_WAIT_MS + 10)
  await ready
  vi.useRealTimers()
}

/** A second page an agent made in the agent window (`working` has tab 31 there). */
function secondAgentPage(): void {
  b.tabs.set(32, { id: 32, windowId: 3, url: 'https://shop.example.net/cart?code=SECRET' })
  ;(b.session.agentMade as Record<string, number>)[32] = 0
}

/** Mid-work in a browser that renumbers: the mirror is written, then the update gives new ids. */
async function updated(before: () => void = () => undefined): Promise<void> {
  working()
  before()
  await keep.startKeep(api, true)
  await keep.keepForReload(api)
  delete (b.local[keep.KEPT] as { reloading?: number }).reloading
  renumber()
}

describe('Safari: an update gives everything a new id, and the old agent window is found again', () => {
  it('it is the agent window again, its tabs are made tabs, and no holding comes back', async () => {
    await updated(secondAgentPage)
    await startAfterUpdate()
    expect(b.session.agentWindow).toBe(1003)
    expect(Object.keys(b.session.agentMade as object).sort()).toEqual(['1031', '1032'])
    for (const k of ['agentTabs', 'agentPage', 'agentGroups', 'agentPersonGroups', 'agentTampered', 'agentDownloads']) expect(b.session[k], k).toBeUndefined()
    // No ids in these: as they were.
    expect(b.session.agentFilled).toEqual({ 123: ['https://github.com'] })
    expect(b.session.debuggerCancelledAt).toBe(5)
  })

  it('the next open uses that window, and the leftovers are tidied once LEFT_MS passed', async () => {
    await updated()
    await startAfterUpdate()
    const t0 = Date.now()
    expect(await tidyLeftovers(t0)).toEqual([])
    const tab = await openInAgentWindow(api as never, 'https://example.org/')
    expect(b.createdWindows).toBe(0)
    expect(tab.windowId).toBe(1003)
    // (The stamp was written on the fake clock, a few seconds ahead of this one.)
    expect(await tidyLeftovers(t0 + LEFT_MS + 10_000)).toEqual([1031])
  })

  // The class: a page of the person's must never become an agents' leftover (the tidy closes those).
  it.each<[string, () => void]>([
    ['a page the person took back with Stop stays there (no agent made or holds it any more)', () => { b.tabs.set(32, { id: 32, windowId: 3, url: 'https://bank.example.com/account' }) }],
    ['a tab the person handed over sits in it', () => { b.tabs.get(11)!.windowId = 3 }],
    ['a tab an agent took from the person sits in it', () => { b.tabs.set(33, { id: 33, windowId: 3, url: 'https://docs.example.com/' }); (b.session.agentTabs as Record<string, unknown>)[33] = { owner: 'task:a', taken: true, history: [] } }],
    ['a blank tab sits in it', () => { b.tabs.set(34, { id: 34, windowId: 3, url: '' }) }],
    ['a tab agents made that the person then handed over sits in it', () => { b.tabs.set(35, { id: 35, windowId: 3, url: 'https://pay.example.com/' }); (b.session.agentMade as Record<string, number>)[35] = 0; (b.session.agentTabs as Record<string, unknown>)[35] = { owner: 'task:a', handed: 'example.com', history: [] } }],
    // (They may be in another app for a code: the tidy would take the page for one nobody is on.)
    ['a tab of the agents\' that the person is driving now sits in it', () => { (b.session.agentTabs as Record<string, Record<string, unknown>>)[31].driving = 1 }],
    ['a tab an agent holds that was opened from a tab of the person\'s sits in it', () => { b.tabs.set(37, { id: 37, windowId: 3, url: 'https://shop.example.net/popup' }); (b.session.agentMade as Record<string, number>)[37] = 0; (b.session.agentTabs as Record<string, unknown>)[37] = { owner: 'task:a', fromPerson: true, history: [] } }],
    ['a page there runs no script, so it cannot be marked', () => { b.tabs.get(31)!.noScript = true }],
  ])('the window is not written down, so never found again, while %s', async (_name, before) => {
    await updated(before)
    expect((b.local[keep.KEPT] as { window?: unknown }).window).toBeUndefined()
    // ... also when another window of the person's then looks like what the agents had.
    await startAfterUpdate()
    expect(b.session.agentWindow).toBeUndefined()
    expect(b.session.agentMade).toBeUndefined()
  })

  it.each<[string, () => void]>([
    ['two windows have the same pages', () => { b.windows.set(2005, { id: 2005, type: 'normal', focused: false }); b.tabs.set(2006, { id: 2006, windowId: 2005, url: 'https://github.com/' }) }],
    ['the person opened a page in it', () => { b.tabs.set(2007, { id: 2007, windowId: 1003, url: 'https://news.example.com/' }) }],
    ['its page is on another site now', () => { b.tabs.get(1031)!.url = 'https://gitlab.example.com/' }],
    ['a blank tab is in it', () => { b.tabs.set(2008, { id: 2008, windowId: 1003, url: '' }) }],
    ['it is a popup window, not a normal one', () => { b.windows.get(1003)!.type = 'popup' }],
    // The extension was off for a while: it did not see which windows were closed and opened since.
    ['the mirror is older than RELOCATE_FRESH_MS', () => { (b.local[keep.KEPT] as { at: number }).at -= keep.RELOCATE_FRESH_MS + 1000 }],
    ['the mirror is from a clock ahead of this one', () => { (b.local[keep.KEPT] as { at: number }).at += 60_000 }],
    // An id that still names something is a reload that kept the ids: the usual way, by ids alone.
    ['a tab still has one of the old ids', () => { b.tabs.set(31, { id: 31, windowId: 1001, url: 'https://github.com/login' }) }],
    // The same sites in a row are no proof: only the pages the mirror marked are the agents'.
    ['the agent window is gone, and a window of the person\'s has the same site in it', () => { b.windows.delete(1003); b.tabs.delete(1031); b.windows.set(2005, { id: 2005, type: 'normal', focused: true }); b.tabs.set(2006, { id: 2006, windowId: 2005, url: 'https://github.com/their-own' }) }],
    ['its page was loaded again since (the mark went with the old page)', () => { delete b.tabs.get(1031)!.mark }],
    ['its page holds the mark of an earlier mirror (the person took it back since)', () => { b.tabs.get(1031)!.mark = 'an-earlier-mark' }],
    ['its page runs no script now', () => { b.tabs.get(1031)!.noScript = true }],
    ['the mirror is from a version that put no mark into the pages', () => { delete (b.local[keep.KEPT] as { window: { mark?: string } }).window.mark }],
  ])('a doubt puts nothing back: %s', async (_name, change) => {
    await updated()
    change()
    await startAfterUpdate()
    expect(b.session.agentWindow).toBeUndefined()
    expect(b.session.agentMade).toBeUndefined()
  })

  it('the person closes an agents\' page there and opens their own on the same site: the mirror is written again at once, and nothing is found', async () => {
    working()
    vi.useFakeTimers()
    await keep.startKeep(api, true)
    await vi.advanceTimersByTimeAsync(keep.MIRROR_MAX_MS + 10)
    const first = (b.local[keep.KEPT] as { window?: { mark?: string } }).window
    expect(first).toEqual({ origins: ['https://github.com'], mark: expect.any(String), tabs: [31] })
    expect(b.tabs.get(31)!.mark).toBe(first!.mark)
    // No kept key changes: only the browser's own tab events say it.
    b.tabs.delete(31)
    for (const f of listeners.tabRemoved) f(31, { windowId: 3 })
    b.tabs.set(36, { id: 36, windowId: 3, url: 'https://github.com/their-own' })
    for (const f of listeners.tabCreated) f({ id: 36, windowId: 3 })
    await vi.advanceTimersByTimeAsync(keep.MIRROR_MAX_MS + 10)
    expect((b.local[keep.KEPT] as { window?: unknown }).window).toBeUndefined()
    // A tab of another window, or a page that only changed its title, writes nothing.
    const at = (b.local[keep.KEPT] as { at: number }).at
    for (const f of listeners.tabCreated) f({ id: 99, windowId: 1 })
    for (const f of listeners.tabUpdated) f(36, { title: 'x' }, { id: 36, windowId: 3 })
    await vi.advanceTimersByTimeAsync(keep.MIRROR_MAX_MS + 10)
    expect((b.local[keep.KEPT] as { at: number }).at).toBe(at)
    for (const f of listeners.tabUpdated) f(36, { url: 'https://github.com/x' }, { id: 36, windowId: 3 })
    await vi.advanceTimersByTimeAsync(keep.MIRROR_MAX_MS + 10)
    const at2 = (b.local[keep.KEPT] as { at: number }).at
    expect(at2).toBeGreaterThan(at)
    // A page that finished loading is a new page: the mark is put into it again.
    for (const f of listeners.tabUpdated) f(36, { status: 'complete' }, { id: 36, windowId: 3 })
    await vi.advanceTimersByTimeAsync(keep.MIRROR_MAX_MS + 10)
    expect((b.local[keep.KEPT] as { at: number }).at).toBeGreaterThan(at2)
    vi.useRealTimers()
    // Chrome keeps its ids: it listens for none of these.
    reload()
    b.local = {}
    await keep.startKeep(api, false)
    for (const k of ['tabCreated', 'tabRemoved', 'tabMoved', 'tabUpdated'] as const) expect(listeners[k], k).toHaveLength(0)
  })

  it('two writes of the mirror at once: the pages hold the mark of the mirror written last', async () => {
    working()
    await keep.startKeep(api, true)
    // The first write's answer from the page comes back after the others wrote.
    b.scriptLate = [40]
    await Promise.all([keep.keepForReload(api), keep.keepForReload(api), keep.keepForReload(api)])
    expect(b.tabs.get(31)!.mark).toBe((b.local[keep.KEPT] as { window: { mark: string } }).window.mark)
  })

  it('a write of the mirror that never ends holds the next one WRITE_MS at most', async () => {
    working()
    await keep.startKeep(api, true)
    vi.useFakeTimers()
    b.queryHangs = 1
    void keep.keepForReload(api)
    let done = false
    void keep.keepForReload(api).then(() => { done = true })
    await vi.advanceTimersByTimeAsync(keep.WRITE_MS - 100)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(200 + keep.MARK_MS)
    expect(done).toBe(true)
    expect((b.local[keep.KEPT] as { reloading?: number }).reloading).toBeGreaterThan(0)
  })

  it('the write right before a reload has its own time limit: the reload never waits on a call that does not answer', async () => {
    working()
    await keep.startKeep(api, true)
    vi.useFakeTimers()
    b.queryHangs = 1
    let ended = false
    void keep.keepForReload(api).then(() => { ended = true })
    await vi.advanceTimersByTimeAsync(2 * keep.WRITE_MS + 10)
    expect(ended).toBe(true)
  })

  // The class: the mirror on disk is the latest write's. A write that hung read the agents' tabs as
  // they were; waking after a later one, it would name a page the person took since as the agents'.
  it('a write that hung and wakes after a later one marks no page and writes nothing', async () => {
    working()
    await keep.startKeep(api, true)
    await keep.keepForReload(api)
    const before = (b.local[keep.KEPT] as { window: { mark: string } }).window.mark
    vi.useFakeTimers()
    b.queryHangs = 1
    void keep.keepForReload(api)
    await vi.advanceTimersByTimeAsync(10)
    expect(b.release).toHaveLength(1)
    // The person takes the agents' page over, in place.
    ;(b.session.agentTabs as Record<string, Record<string, unknown>>)[31].taken = true
    void keep.keepForReload(api)
    await vi.advanceTimersByTimeAsync(keep.WRITE_MS + keep.MARK_MS + 10)
    expect((b.local[keep.KEPT] as { window?: unknown }).window).toBeUndefined()
    const at = (b.local[keep.KEPT] as { at: number }).at
    b.release.shift()!()
    await vi.advanceTimersByTimeAsync(keep.WRITE_MS + keep.MARK_MS + 10)
    expect((b.local[keep.KEPT] as { window?: unknown; at: number })).toMatchObject({ at })
    expect((b.local[keep.KEPT] as { window?: unknown }).window).toBeUndefined()
    expect(b.tabs.get(31)!.mark).toBe(before)
  })

  it('a page dragged out of the agent window loses the mark at once, before the mirror is written again', async () => {
    working()
    await keep.startKeep(api, true)
    await keep.keepForReload(api)
    const mark = (b.local[keep.KEPT] as { window: { mark: string } }).window.mark
    expect(b.tabs.get(31)!.mark).toBe(mark)
    b.tabs.get(31)!.windowId = 1
    for (const f of listeners.attached) f(31)
    await vi.waitFor(() => expect(b.tabs.get(31)!.mark).not.toBe(mark), { timeout: 1000, interval: 5 })
    expect((b.local[keep.KEPT] as { window: { mark: string } }).window.mark).toBe(mark)
    // A tab that holds no mark (one of the person's, between their windows) gets no script.
    b.scripts = []
    // (The listener decides before it returns: a script would have been put in by now.)
    for (const f of listeners.attached) f(11)
    expect(b.scripts).not.toContain(11)
  })

  // The class: a page that stops being the agents' holds no mark the mirror on disk names, from that moment.
  it.each<[string, () => Promise<void>]>([
    ['an agent took it for the person (taken)', async () => { await fake.storage.session.set({ agentTabs: { 31: { owner: 'task:a', taken: true, history: [] } } }) }],
    ['the person was handed it', async () => { await fake.storage.session.set({ agentTabs: { 31: { owner: 'task:a', handed: 'github.com', history: [] } } }) }],
    ['the person drives it', async () => { await fake.storage.session.set({ agentTabs: { 31: { owner: 'task:a', driving: 5, history: [] } } }) }],
    ['the person took it back with Stop', async () => { await fake.storage.session.set({ agentTabs: {}, agentMade: {} }) }],
    ['the person opened a tab of theirs beside it', async () => { b.tabs.set(38, { id: 38, windowId: 3, url: 'https://news.example.com/' }); for (const f of listeners.tabCreated) f({ id: 38, windowId: 3 }) }],
  ])('the page loses its mark at once, before the mirror is written again, when %s', async (_name, change) => {
    working()
    await keep.startKeep(api, true)
    await keep.keepForReload(api)
    const mark = (b.local[keep.KEPT] as { window: { mark: string } }).window.mark
    expect(b.tabs.get(31)!.mark).toBe(mark)
    vi.useFakeTimers()
    await change()
    await vi.advanceTimersByTimeAsync(20)
    expect(b.tabs.get(31)!.mark).not.toBe(mark)
    expect((b.local[keep.KEPT] as { window?: { mark: string } }).window?.mark).toBe(mark)
    await vi.advanceTimersByTimeAsync(keep.MIRROR_MAX_MS + keep.MARK_MS)
    expect((b.local[keep.KEPT] as { window?: unknown }).window).toBeUndefined()
  })

  // The same class right after Safari unloaded the background and an event woke it: the memory of the
  // marked pages is gone, and changes that keep coming may keep the next write from ever ending.
  it.each<[string, () => Promise<void> | void]>([
    ['an agent took it for the person (taken)', () => fake.storage.session.set({ agentTabs: { 31: { owner: 'task:a', taken: true, history: [] } } })],
    ['the person drives it', () => fake.storage.session.set({ agentTabs: { 31: { owner: 'task:a', driving: 5, history: [] } } })],
    ['the person took it back with Stop', () => fake.storage.session.set({ agentTabs: {}, agentMade: {} })],
    ['the person dragged it out', () => { b.tabs.get(31)!.windowId = 1; for (const f of listeners.attached) f(31) }],
    ['the person opened a tab of theirs beside it', () => { b.tabs.set(38, { id: 38, windowId: 3, url: 'https://news.example.com/' }); for (const f of listeners.tabCreated) f({ id: 38, windowId: 3 }) }],
  ])('a woken background still clears the page\'s mark at once, while no mirror write ever ends, when %s', async (_name, change) => {
    for (const when of ['the change woke it', 'it was awake again'] as const) {
      reload()
      b.local = {}; b.tabs = new Map(); b.windows = new Map()
      working()
      await keep.startKeep(api, true)
      await keep.keepForReload(api)
      const mark = (b.local[keep.KEPT] as { window: { mark: string } }).window.mark
      expect(b.tabs.get(31)!.mark).toBe(mark)
      // The background is unloaded and started again: storage.session stays.
      keep._resetKeepForTesting()
      for (const k of Object.keys(listeners) as Array<keyof typeof listeners>) listeners[k].length = 0
      vi.useFakeTimers()
      const ready = keep.startKeep(api, true)
      if (when === 'it was awake again') await ready
      await change()
      await vi.advanceTimersByTimeAsync(20)
      expect(b.tabs.get(31)!.mark, when).not.toBe(mark)
      vi.useRealTimers()
    }
  })

  it('a change that leaves every page the agents\' puts no script into them before the next write', async () => {
    working()
    await keep.startKeep(api, true)
    await keep.keepForReload(api)
    vi.useFakeTimers()
    b.scripts = []
    await fake.storage.session.set({ agentFilled: { 9: ['https://github.com'] } })
    await vi.advanceTimersByTimeAsync(20)
    expect(b.scripts).toEqual([])
  })

  it('the first write of a start is under way (no page holds a mark yet) when the person takes a page: it marks and writes nothing', async () => {
    working()
    vi.useFakeTimers()
    b.queryHangs = 1
    await keep.startKeep(api, true)
    await vi.advanceTimersByTimeAsync(keep.MIRROR_MS + 10)
    expect(b.release).toHaveLength(1)
    await fake.storage.session.set({ agentTabs: { 31: { owner: 'task:a', taken: true, history: [] } } })
    b.release.shift()!()
    await vi.advanceTimersByTimeAsync(5)
    expect(b.tabs.get(31)!.mark).toBeUndefined()
    expect((b.local[keep.KEPT] as { window?: unknown } | undefined)?.window).toBeUndefined()
    await vi.advanceTimersByTimeAsync(keep.MIRROR_MAX_MS + keep.MARK_MS)
    expect(b.tabs.get(31)!.mark).toBeUndefined()
    expect((b.local[keep.KEPT] as { window?: unknown }).window).toBeUndefined()
  })

  it('changes that come one after the other do not keep the mirror from being written', async () => {
    working()
    await keep.startKeep(api, true)
    vi.useFakeTimers()
    let half = 0
    for (let i = 0; i < 60; i++) {
      if (i === 30) half = Date.now()
      await fake.storage.session.set({ agentFilled: { [i]: ['https://github.com'] } })
      await vi.advanceTimersByTimeAsync(100)
    }
    // Written again while the changes still came, not only before them.
    const kept = b.local[keep.KEPT] as { at: number; window?: { mark: string } }
    expect(kept.at).toBeGreaterThan(half)
    expect(b.tabs.get(31)!.mark).toBe(kept.window?.mark)
  })

  it('a write under way when a page is dragged out does not put the mark back', async () => {
    working()
    await keep.startKeep(api, true)
    await keep.keepForReload(api)
    vi.useFakeTimers()
    b.queryHangs = 1
    void keep.keepForReload(api)
    await vi.advanceTimersByTimeAsync(10)
    b.tabs.get(31)!.windowId = 1
    for (const f of listeners.attached) f(31)
    await vi.advanceTimersByTimeAsync(10)
    const cleared = b.tabs.get(31)!.mark
    // The write under way read the tabs before the drag (its answer comes now, as they were then).
    b.tabs.get(31)!.windowId = 3
    b.release.shift()!()
    b.tabs.get(31)!.windowId = 1
    await vi.advanceTimersByTimeAsync(keep.MIRROR_MAX_MS + keep.MARK_MS + 10)
    expect(b.tabs.get(31)!.mark).toBe(cleared)
    expect((b.local[keep.KEPT] as { window?: unknown }).window).toBeUndefined()
  })

  it('the mark lives in the extension\'s own world of the page, which the page cannot read or write: never the page\'s own (MAIN)', () => {
    const SRC = path.join(process.cwd(), 'packages/browser-extension/src')
    // (Comments out, those at a line's end too: a word in one is no option.)
    const code = (f: string) => fs.readFileSync(path.join(SRC, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    expect(code('agent-keep.ts')).toMatch(/executeScript\(/)
    expect(code('agent-keep.ts')).not.toMatch(/\bworld\b|\bMAIN\b/)
    // The class: the page's own world is used only where listed, each for what the page itself must see.
    const main: Record<string, string> = {
      'agent-api.ts': 'only the type of the call (no call of its own)',
      'agent-passkey.ts': 'the passkey watch reads what the page asks of the browser',
      'agent-popups.ts': 'the popup patch replaces the page\'s own window.open',
      'page-leave-ask.ts': 'the leave-page ask is the page\'s own handler',
      'bg-passkey.ts': 'the passkey page script answers the page\'s own calls',
    }
    const found = fs.readdirSync(SRC).filter((f) => f.endsWith('.ts') && /\bMAIN\b/.test(code(f)))
    expect(found.sort()).toEqual(Object.keys(main).sort())
  })

  it('the same sites in another order are not that window', async () => {
    // (Tab order is `index`, not the order the browser lists them in.)
    await updated(() => { secondAgentPage(); b.tabs.get(31)!.index = 2; b.tabs.get(32)!.index = 1; b.tabs.get(30)!.index = 0 })
    expect((b.local[keep.KEPT] as { window?: { origins: string[] } }).window?.origins).toEqual(['https://shop.example.net', 'https://github.com'])
    b.tabs.get(1031)!.index = 0; b.tabs.get(1032)!.index = 1
    await startAfterUpdate()
    expect(b.session.agentWindow).toBeUndefined()
    // ... and in the mirror's order they are.
    b.session = {}
    await updated(() => { secondAgentPage(); b.tabs.get(31)!.index = 2; b.tabs.get(32)!.index = 1 })
    await startAfterUpdate()
    expect(b.session.agentWindow).toBe(1003)
  })

  it('a browser start that is told only after the window was found: what came back goes again', async () => {
    await updated()
    await startAfterUpdate()
    expect(b.session.agentWindow).toBe(1003)
    for (const f of listeners.startup) f()
    await vi.waitFor(() => { expect(b.session.agentWindow).toBeUndefined(); expect(b.session.agentMade).toBeUndefined() }, { timeout: 2000, interval: 5 })
  })

  it('the mirror is written again every SEEN_MS there, so its time says the extension ran until then; not in Chrome', async () => {
    for (const [renumbers, writes] of [[true, true], [false, false]] as const) {
      keep._resetKeepForTesting()
      b.session = {}; b.local = {}
      working()
      vi.useFakeTimers()
      await keep.startKeep(api, renumbers)
      await vi.advanceTimersByTimeAsync(keep.MIRROR_MAX_MS + 10)
      const first = (b.local[keep.KEPT] as { at: number }).at
      await vi.advanceTimersByTimeAsync(keep.SEEN_MS + keep.MIRROR_MAX_MS + 10)
      const at = (b.local[keep.KEPT] as { at: number }).at
      if (writes) expect(at - first).toBeGreaterThanOrEqual(keep.SEEN_MS)
      else expect(at).toBe(first)
      keep._resetKeepForTesting()
      vi.useRealTimers()
    }
    expect(keep.SEEN_MS * 3).toBeLessThan(keep.RELOCATE_FRESH_MS)
  })

  it('ids that still name the same things are the usual reload: holdings and all come back', async () => {
    working()
    await keep.startKeep(api, true)
    await keep.keepForReload(api)
    reload()
    await keep.startKeep(api, true)
    expect(b.session.agentWindow).toBe(3)
    expect((await agentTabs.get(31))?.owner).toBe('task:a')
  })

  it('a browser that keeps its ids never looks for a window by its pages (Chrome)', async () => {
    working()
    await keep.keepForReload(api)
    delete (b.local[keep.KEPT] as { reloading?: number }).reloading
    renumber()
    vi.useFakeTimers()
    const ready = keep.startKeep(api, false)
    for (const f of listeners.installed) f({ reason: 'update' })
    await vi.advanceTimersByTimeAsync(keep.EVENT_WAIT_MS + 10)
    await ready
    vi.useRealTimers()
    expect(b.session.agentWindow).toBeUndefined()
    expect(b.session.agentMade).toBeUndefined()
  })

  it('a browser start after the update trusts nothing there either', async () => {
    working()
    await keep.startKeep(api, true)
    await keep.keepForReload(api)
    delete (b.local[keep.KEPT] as { reloading?: number }).reloading
    renumber()
    vi.useFakeTimers()
    const ready = keep.startKeep(api, true)
    for (const f of listeners.installed) f({ reason: 'update' })
    for (const f of listeners.startup) f()
    await vi.advanceTimersByTimeAsync(keep.EVENT_WAIT_MS + 10)
    await ready
    vi.useRealTimers()
    expect(b.session.agentWindow).toBeUndefined()
  })

  it('only the sites and tab ids of the window\'s pages go to disk for this, in the order of its tabs; nothing in a browser that keeps its ids', async () => {
    working()
    secondAgentPage()
    await keep.startKeep(api, true)
    await keep.keepForReload(api)
    const kept = b.local[keep.KEPT] as { window?: { origins: string[]; mark: string } }
    expect(kept.window).toEqual({ origins: ['https://github.com', 'https://shop.example.net'], mark: expect.any(String), tabs: [31, 32] })
    // Each mirror puts a new mark into every page it writes down.
    expect([b.tabs.get(31)!.mark, b.tabs.get(32)!.mark]).toEqual([kept.window!.mark, kept.window!.mark])
    await keep.keepForReload(api)
    expect((b.local[keep.KEPT] as { window: { mark: string } }).window.mark).not.toBe(kept.window!.mark)
    expect(JSON.stringify(b.local)).not.toContain('SECRET')
    keep._resetKeepForTesting()
    await keep.startKeep(api, false)
    await keep.keepForReload(api)
    expect((b.local[keep.KEPT] as { window?: unknown }).window).toBeUndefined()
  })
})
