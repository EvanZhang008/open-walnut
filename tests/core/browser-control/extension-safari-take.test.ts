/**
 * `take` in Safari (packages/browser-extension/src/agent.ts), against a fake Safari.
 *
 * 2026-12-22, read in the user's Safari 27.3: the window `focused` flag (and so "the window used
 * last") names one window whoever is in it, and Walnut's agent window, made behind the others,
 * carries it. The guard "never the tab the person is on" then looked at the agent window's front
 * tab, and the tab in front of the person's own window could be taken under their eyes. In
 * Safari the front tab of any window of the person's is refused.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ev = () => ({ addListener() {}, removeListener() {} })
type T = { id: number; windowId: number; url: string; active: boolean; status: string }
const fake = { session: {} as Record<string, unknown>, tabs: new Map<number, T>(), focus: {} as Record<number, boolean>, loads: [] as number[] }
const safari = {
  runtime: { id: 'test', getURL: (p: string) => `safari-web-extension://TEST/${p}`, getManifest: () => ({ version: '0' }), onMessage: ev() },
  storage: {
    session: { get: async (k: string) => ({ [k]: fake.session[k] }), set: async (o: Record<string, unknown>) => { Object.assign(fake.session, o) }, remove: async (k: string | string[]) => { for (const x of Array.isArray(k) ? k : [k]) delete fake.session[x] } },
    local: { get: async () => ({ agentControl: true }), set: async () => {}, remove: async () => {} },
    onChanged: ev(),
  },
  tabs: {
    onCreated: ev(), onRemoved: ev(), onUpdated: ev(),
    get: async (id: number) => { const t = fake.tabs.get(id); if (!t) throw new Error('No tab'); return { ...t } },
    // Safari's "window used last" is the agent window (3): its front tab, never the person's.
    query: async (q: { windowId?: number; active?: boolean; lastFocusedWindow?: boolean }) => [...fake.tabs.values()].filter((t) => (q.lastFocusedWindow ? t.windowId === 3 : q.windowId === undefined || t.windowId === q.windowId) && (q.active === undefined || t.active === q.active)).map((t) => ({ ...t })),
    update: async (id: number, o: { url?: string }) => { if (o?.url) fake.loads.push(id); return { ...fake.tabs.get(id)! } },
    reload: async (id: number) => { fake.loads.push(id) },
    sendMessage: async (id: number, m: { type?: string }) => (m?.type === 'agent-check' && id in fake.focus ? { ok: true, walnut: false, href: fake.tabs.get(id)!.url, doc: 'd1', focus: fake.focus[id] } : null),
  },
  windows: { get: async (id: number) => ({ id, type: 'normal', state: 'normal', focused: id === 3 }), onRemoved: ev() },
  // What is put into a page runs there (a page from before an update still answers no message).
  scripting: { executeScript: async () => [{ frameId: 0 }] },
  permissions: { contains: async () => true, onRemoved: ev() },
  alarms: { create: async () => {}, clear: async () => true, onAlarm: ev() },
}
;(globalThis as any).browser = safari
;(globalThis as any).chrome = safari
;(globalThis as any).fetch = async () => { throw new Error('no network in this test') }

const { isSafari } = await import('../../../packages/browser-extension/src/ext')
const agent = await import('../../../packages/browser-extension/src/agent')
const { walnutCheck, reached } = await import('../../../packages/browser-extension/src/agent-shared')
walnutCheck.isWalnutPage = async () => false

const take = (tab: number) => agent._actForTesting({ id: 'c', action: 'take', args: { tab, owner: 'task:A' }, allow: { any: true, sites: [] } })
  .then(() => 'taken', (e: { code?: string }) => e.code ?? 'error')

beforeEach(() => {
  fake.session = { agentWindow: 3, agentMade: { 31: 0 } }
  fake.focus = {}
  fake.loads = []
  fake.tabs = new Map([
    [31, { id: 31, windowId: 3, url: 'https://shop.example.test/', active: true, status: 'complete' }],
    [11, { id: 11, windowId: 1, url: 'https://mail.example.test/inbox', active: true, status: 'complete' }],
    [12, { id: 12, windowId: 1, url: 'https://docs.example.test/', active: false, status: 'complete' }],
  ])
})

describe('Safari: take never takes the tab in front of a window of the person\'s', () => {
  it('this is the fake Safari', () => { expect(isSafari).toBe(true) })

  it('the front tab of their window is refused, though Safari names another window as the one used last', async () => {
    expect(await take(11)).toBe('person_is_here')
    expect(fake.session.agentTabs).toBeUndefined()
  })

  it('a tab behind it is taken, as the person\'s tab it is', async () => {
    fake.focus[12] = false
    expect(await take(12)).toBe('taken')
    expect((fake.session.agentTabs as Record<string, { taken?: boolean }>)[12].taken).toBe(true)
  }, 60_000)

  it('a page agents made and left in the agent window is held again as their own, not as a tab of the person\'s', async () => {
    // After an update of the extension every page of the agent window is such a leftover (agent-keep.ts);
    // a taken tab there would be the person's, and the window would be given up to them.
    fake.tabs.get(31)!.active = false
    fake.focus[31] = false
    expect(await take(31)).toBe('taken')
    const rec = (fake.session.agentTabs as Record<string, { owner?: string; taken?: boolean }>)[31]
    expect(rec.owner).toBe('task:A')
    expect(rec.taken).toBeUndefined()
    expect(fake.session.agentWindow).toBe(3)
  }, 60_000)

  it('the agent window\'s front tab (a page agents left there): taken while its page has no focus, refused while the person is in it', async () => {
    // (Safari says the agent window is the one used last: that alone refuses nothing.)
    fake.focus[31] = false
    expect(await take(31)).not.toBe('person_is_here')
    fake.session = { agentWindow: 3, agentMade: { 31: 0 } }
    fake.focus[31] = true
    expect(await take(31)).toBe('person_is_here')
  }, 60_000)

  it('a page agents made that sits in a window of the person\'s (they dragged it there) is taken as theirs', async () => {
    fake.session = { agentWindow: 3, agentMade: { 31: 0, 12: 0 } }
    fake.focus[12] = false
    expect(await take(12)).toBe('taken')
    expect((fake.session.agentTabs as Record<string, { taken?: boolean }>)[12].taken).toBe(true)
  }, 60_000)
})

/**
 * After an update of the extension no message reaches a page loaded before it, until the page is
 * loaded again (extension-page-reach.test.ts). Whose page may be loaded again is decided here.
 */
describe('Safari: a page no message reaches is loaded again only when it is the agents\' alone', () => {
  afterEach(() => { vi.useRealTimers() })
  /** One step's reach of the tab, the clock run until it gives up: whether the page was loaded again. */
  async function loadedAgain(tabId: number): Promise<boolean> {
    vi.useFakeTimers()
    let done = false
    const p = reached(tabId).then(() => { done = true }, () => { done = true })
    for (let i = 0; i < 200 && !done; i++) await vi.advanceTimersByTimeAsync(100)
    await p
    vi.useRealTimers()
    return fake.loads.includes(tabId)
  }
  const hold = (id: number, rec: Record<string, unknown>) => { fake.session.agentTabs = { ...(fake.session.agentTabs as object ?? {}), [id]: { owner: 'task:A', history: [], ...rec } } }

  it.each<[string, number, () => void, boolean]>([
    ['a tab an agent holds in the agent window', 31, () => hold(31, {}), true],
    // (Its own tab id: one tab is loaded again once in a while, page-reach.ts RELOAD_AGAIN_MS.)
    ['a page agents left in the agent window, held by nobody', 34, () => { fake.tabs.set(34, { id: 34, windowId: 3, url: 'https://shop.example.test/left', active: false, status: 'complete' }); (fake.session.agentMade as Record<string, number>)[34] = 0 }, true],
    ['a tab in the agent window opened from a tab of the person\'s', 35, () => { fake.tabs.set(35, { id: 35, windowId: 3, url: 'https://shop.example.test/popup', active: false, status: 'complete' }); hold(35, { fromPerson: true }) }, false],
    ['a tab the person handed over', 12, () => hold(12, { handed: 'example.test' }), false],
    ['a tab an agent took from the person', 12, () => hold(12, { taken: true }), false],
    ['a tab an agent holds in a window of the person\'s', 12, () => hold(12, {}), false],
    ['a tab of the person\'s nobody holds', 12, () => undefined, false],
    ['a page agents made that the person dragged to a window of theirs', 12, () => { (fake.session.agentMade as Record<string, number>)[12] = 0 }, false],
  ])('%s', async (_name, tabId, set, loaded) => {
    set()
    expect(await loadedAgain(tabId)).toBe(loaded)
  }, 60_000)

  it('a page in the agent window that no agent made or holds (the person took it back with Stop) is theirs: never loaded again', async () => {
    fake.tabs.set(32, { id: 32, windowId: 3, url: 'https://bank.example.test/account', active: false, status: 'complete' })
    expect(await loadedAgain(32)).toBe(false)
  }, 60_000)
})
