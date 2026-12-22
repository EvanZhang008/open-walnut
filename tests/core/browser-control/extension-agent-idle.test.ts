/**
 * The agent's pill shows only on a tab an agent really uses (2026-12-15, the user's Chrome: "why the
 * walnut show in every page, it shodl be in a group tag or specific page htatar e monotor right?").
 * A task's tab was left in a window that became his; every tab he opened from it (a link, Ctrl+T)
 * became the task's, and each of those the next one's: eleven of his pages wore the pill.
 * Guards, in the extension's own code (packages/browser-extension/src) against a fake browser:
 *   - a tab opened from an agent's tab is the agent's only while a step of it runs (agent-opened.ts
 *     watchOpened, openerOf); every adoption path goes through that check;
 *   - a holding outside the agent window no agent used for IDLE_MS is let go where it is
 *     (agent-idle.ts), never the person's own tab, one they drive, or one in the agent window.
 */
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { callsOf } from '../../helpers/source-calls'

const ev = () => ({ addListener() {}, removeListener() {} })
type T = { id: number; windowId: number; url: string; active?: boolean; status?: string; openerTabId?: number }
const fake = {
  session: {} as Record<string, unknown>,
  tabs: new Map<number, T>(),
  created: [] as Array<(t: T) => void>,
}
;(globalThis as any).chrome = {
  runtime: { id: 'test', getURL: (p: string) => `chrome-extension://test/${p}`, getManifest: () => ({ version: '0' }), onMessage: ev() },
  storage: {
    session: {
      get: async (k: string | string[]) => Object.fromEntries((Array.isArray(k) ? k : [k]).map((x) => [x, fake.session[x]])),
      set: async (o: Record<string, unknown>) => { Object.assign(fake.session, structuredClone(o)) },
      remove: async (k: string | string[]) => { for (const x of Array.isArray(k) ? k : [k]) delete fake.session[x] },
    },
    local: { get: async () => ({ agentControl: true }), set: async () => {}, remove: async () => {} },
    onChanged: ev(),
  },
  tabs: {
    onCreated: { addListener: (f: (t: T) => void) => { fake.created.push(f) }, removeListener() {} }, onRemoved: ev(), onUpdated: ev(),
    get: async (id: number) => { const t = fake.tabs.get(id); if (!t) throw new Error('No tab'); return { status: 'complete', ...t } },
    query: async (q: { windowId?: number }) => [...fake.tabs.values()].filter((t) => q.windowId === undefined || t.windowId === q.windowId),
    sendMessage: async () => null,
    update: async () => ({}),
  },
  // Window 3 is an agent's popup window (minimized); 99 is one Chrome fails to read just now.
  windows: { get: async (id: number) => { if (id === 99) throw new Error('No window'); return { id, type: id === 3 ? 'popup' : 'normal', state: id === 3 ? 'minimized' : 'normal' } }, onRemoved: ev() },
  permissions: { contains: async () => true, onRemoved: ev() },
}

const shared = await import('../../../packages/browser-extension/src/agent-shared')
const { releaseIdle, IDLE_MS } = await import('../../../packages/browser-extension/src/agent-idle')
const { watchOpened, _openedChecksForTesting } = await import('../../../packages/browser-extension/src/agent-opened')
const { agentTabs, acting, opening } = shared
watchOpened()

const AGENT_WIN = 1
const HIS_WIN = 2
const SRC = path.resolve(__dirname, '../../../packages/browser-extension/src')
const src = (f: string) => fs.readFileSync(path.join(SRC, f), 'utf8')

beforeEach(() => {
  fake.session = { agentWindow: AGENT_WIN }
  fake.tabs.clear()
  acting.clear(); opening.clear()
})

describe('a tab opened from an agent\'s tab is the agent\'s only while its step runs', () => {
  /** A new tab with an opener; its adoption check decides (adopted: its holding is set first, before the page loads). */
  const opened = async (id: number, opener: number) => {
    const t = { id, windowId: HIS_WIN, url: 'https://review.example.test/x', openerTabId: opener }
    fake.tabs.set(id, t)
    for (const f of fake.created) f(t)
    const check = _openedChecksForTesting().at(-1)!
    // Either the check ends with no adoption, or the holding appears (the rest of the adoption waits on the page).
    await Promise.race([check, vi.waitFor(async () => { if (!(await agentTabs.get(id))) throw new Error('not yet') }).catch(() => undefined)])
    return agentTabs.get(id)
  }

  it('no step runs: the person\'s new tab (a link, Ctrl+T) stays theirs, so nothing cascades from it', async () => {
    fake.tabs.set(10, { id: 10, windowId: HIS_WIN, url: 'https://forms.example.test/' })
    await agentTabs.set(10, { owner: 'task:T1' })
    expect(await opened(11, 10)).toBeUndefined()
    // A popup the agent once had is no opener of the agent's either.
    fake.tabs.set(20, { id: 20, windowId: HIS_WIN, url: 'https://review.example.test/a' })
    await agentTabs.set(20, { owner: 'task:T1', popup: true })
    expect(await opened(21, 20)).toBeUndefined()
  })

  it('a step runs in the opener (any step: opening; input: acting): its new tab is the agent\'s popup', async () => {
    fake.tabs.set(10, { id: 10, windowId: AGENT_WIN, url: 'https://shop.example.test/' })
    await agentTabs.set(10, { owner: 'task:A' })
    opening.set(10, Date.now() + 10_000)
    expect(await opened(12, 10)).toMatchObject({ owner: 'task:A', popup: true })
    opening.clear(); acting.set(10, Date.now() + 10_000)
    expect(await opened(13, 10)).toMatchObject({ owner: 'task:A', popup: true })
  })

  it('the person\'s own tab (handed): only while an agent acts in it, not during a read step', async () => {
    fake.tabs.set(30, { id: 30, windowId: HIS_WIN, url: 'https://mail.example.test/' })
    await agentTabs.set(30, { owner: 'task:A', handed: 'mail.example.test' })
    opening.set(30, Date.now() + 10_000)
    expect(await opened(31, 30)).toBeUndefined()
    acting.set(30, Date.now() + 10_000)
    expect(await opened(32, 30)).toMatchObject({ owner: 'task:A', fromPerson: true })
  })

  it('a sign-in\'s chain: a window its popup opens is the agent\'s while a step runs up the chain, not after', async () => {
    fake.tabs.set(40, { id: 40, windowId: AGENT_WIN, url: 'https://app.example.test/' })
    await agentTabs.set(40, { owner: 'task:A' })
    opening.set(40, Date.now() + 10_000)
    expect(await opened(41, 40)).toMatchObject({ owner: 'task:A', popup: true, from: 40 })
    // The popup's consent window, while the step in 40 still runs: the agent's.
    expect(await opened(42, 41)).toMatchObject({ owner: 'task:A', popup: true, from: 41 })
    // The step is over: a new tab from the popup (the person's Ctrl+T there) is theirs.
    opening.clear()
    expect(await opened(43, 42)).toBeUndefined()
  })

  it('every adoption path checks the step: watchOpened\'s named opener, openerOf\'s candidates, openLink (a step\'s own open)', () => {
    const s = src('agent-opened.ts')
    expect([...s.matchAll(/await adoptOpened\(/g)].length).toBe(4)
    expect(s).toMatch(/if \(!rec \|\| !\(await chainLive\(opener, rec\)\)\) return undefined/)
    expect(s).toMatch(/\.filter\(\(id\) => stepLive\(id, now\)\)/)
    // openLink is called only from a step's command code (a link click, a page's window.open during its step).
    for (const f of fs.readdirSync(SRC).filter((x) => x.endsWith('.ts'))) {
      const t = src(f)
      if (f !== 'agent-opened.ts' && f !== 'agent-tab-kind.ts') expect(t, f).not.toMatch(/\bpopupRecord\(|\badoptOpened\(/)
    }
  })
})

describe('a holding outside the agent window that no agent used lately is let go there', () => {
  const released: number[] = []
  const pass = (now = Date.now()) => releaseIdle(async (id) => { released.push(id) }, now)
  const hold = async (id: number, win: number, rec: Record<string, unknown>, usedAgo?: number) => {
    fake.tabs.set(id, { id, windowId: win, url: `https://site${id}.example.test/` })
    await agentTabs.set(id, { owner: 'task:T1', ...rec })
    if (usedAgo === undefined) await agentTabs.update(id, ({ usedAt: _u, ...r }) => r)
    else await agentTabs.update(id, (r) => ({ ...r, usedAt: Date.now() - usedAgo }))
  }
  beforeEach(() => { released.length = 0 })

  it('lets go the unused ones in the person\'s window; the tab stays open', async () => {
    await hold(2, HIS_WIN, {}, IDLE_MS + 1)
    await hold(3, HIS_WIN, {}, IDLE_MS - 60_000)
    expect(await pass()).toEqual([2])
    expect(released).toEqual([2])
    expect(await agentTabs.get(2)).toBeUndefined()
    expect(await agentTabs.get(3)).toBeDefined()
    expect(fake.tabs.has(2)).toBe(true)
  })

  it('an older holding with no usedAt (a reload, an older build) starts its clock when first seen, never goes at once', async () => {
    await hold(1, HIS_WIN, { popup: true })
    const now = Date.now()
    expect(await pass(now)).toEqual([])
    expect((await agentTabs.get(1))!.usedAt).toBe(now)
    expect(await pass(now + IDLE_MS - 1)).toEqual([])
    expect(await pass(now + IDLE_MS + 1)).toEqual([1])
  })

  it('a holding made with setIf (an agent\'s open) is stamped in use too', async () => {
    fake.tabs.set(15, { id: 15, windowId: HIS_WIN, url: 'https://o.example.test/' })
    const before = Date.now()
    expect(await agentTabs.setIf(15, (cur) => cur === undefined, { owner: 'task:A', grant: 'g1' })).toBe(true)
    expect((await agentTabs.get(15))!.usedAt).toBeGreaterThanOrEqual(before)
    expect(await pass()).toEqual([])
  })

  it('never the person\'s own tab, one they drive, one a step runs in, or anything in the agent window', async () => {
    await hold(4, HIS_WIN, { handed: 'site4.example.test' })
    await hold(5, HIS_WIN, { taken: true })
    await hold(6, HIS_WIN, { driving: Date.now() - IDLE_MS * 2 })
    await hold(7, HIS_WIN, {})
    opening.set(7, Date.now() + 10_000)
    await hold(8, AGENT_WIN, {})
    expect(await pass()).toEqual([])
    for (const id of [4, 5, 6, 7, 8]) expect(await agentTabs.get(id)).toBeDefined()
  })

  it('an agent\'s popup window is not the person\'s: its idle tab stays held for Walnut\'s tidy', async () => {
    await hold(16, 3, { popup: true }, IDLE_MS * 2)
    expect(await pass()).toEqual([])
    expect(await agentTabs.get(16)).toBeDefined()
  })

  it('no agent window known (one on record Chrome cannot read just now): no pass (its tabs would look like the person\'s)', async () => {
    fake.session.agentWindow = 99
    await hold(17, 99, {}, IDLE_MS * 2)
    await hold(18, HIS_WIN, {}, IDLE_MS * 2)
    expect(await pass()).toEqual([])
    expect(await agentTabs.get(17)).toBeDefined()
  })

  it('a step this background noted, whose write to the holding is still on its way, keeps it', async () => {
    await hold(19, HIS_WIN, {}, IDLE_MS * 2)
    const now = Date.now()
    shared.noteUsed(19, now)
    expect(await pass(now + 1000)).toEqual([])
  })

  it('Hand back after a long Take over: in use from then, not let go at the next pass', async () => {
    const { handBack } = await import('../../../packages/browser-extension/src/agent-takeover')
    await hold(20, HIS_WIN, { driving: Date.now() - IDLE_MS * 2 }, IDLE_MS * 2)
    expect(await handBack(20)).toBe(true)
    expect(await pass()).toEqual([])
    expect((await agentTabs.get(20))?.driving).toBeUndefined()
  })

  it('a new holding counts as used (set stamps usedAt), and a step\'s use is written to it', async () => {
    fake.tabs.set(9, { id: 9, windowId: HIS_WIN, url: 'https://x.example.test/' })
    const before = Date.now()
    await agentTabs.set(9, { owner: 'task:A' })
    const at = (await agentTabs.get(9))!.usedAt!
    expect(at).toBeGreaterThanOrEqual(before)
    expect(await pass(at + IDLE_MS - 1)).toEqual([])
    shared.noteUsed(9, at + IDLE_MS)
    await vi.waitFor(async () => expect((await agentTabs.get(9))!.usedAt).toBe(at + IDLE_MS))
    expect(await pass(at + IDLE_MS * 2 - 1)).toEqual([])
    expect(await pass(at + IDLE_MS * 2 + 1)).toEqual([9])
  })

  it('runs on the agent alarm, and every step notes its tab\'s use', () => {
    const a = src('agent.ts')
    const wake = callsOf(a, 'ext.alarms.onAlarm.addListener').filter((c) => c.includes("'walnut-agent'"))
    expect(wake).toHaveLength(1)
    expect(wake[0]).toContain('releaseIdle()')
    expect(a).toMatch(/noteWorked\(c\.args\.tab\); noteUsed\(c\.args\.tab\)/)
  })
})
