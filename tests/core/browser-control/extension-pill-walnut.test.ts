/**
 * The pill on an agent's tab has "Walnut": the person's own click goes back to the task holding the
 * tab (packages/browser-extension/src/pill-walnut.ts, src/core/browser-control/open-walnut-app.ts).
 * 2026-12-04, the user, on the take-over pill: "i want this aalos able to jump back to walnut".
 * Covered:
 *   - a Walnut tab already open (this window's first) comes forward and goes to the task by its
 *     `#open-link=` fragment: the same page, so nothing typed there is lost;
 *   - none open, a server on this machine: the Mac app comes forward on the task when it has it;
 *   - neither (no app, or a server elsewhere): a new tab of Walnut on the task;
 *   - a session's tab goes to its session, any other holder to Home;
 *   - the app is opened only with a console path, on a Mac that has Walnut.app, never by a test server.
 */
import { describe, expect, it } from 'vitest'

;(globalThis as any).chrome = { runtime: { id: 'test', getURL: (p: string) => `chrome-extension://walnut/${p}`, onMessage: { addListener() {} } }, storage: { local: { get: async () => ({}), set: async () => {} }, session: { get: async () => ({}), set: async () => {} } } }

const { openHolder } = await import('../../../packages/browser-extension/src/pill-walnut')
const { holderPath, parseOpenTargetLink } = await import('../../../src/core/open-target-link')
const { openInWalnutApp } = await import('../../../src/core/browser-control/open-walnut-app')

type T = { id: number; windowId: number; url?: string; active?: boolean }
function fakeApi(tabs: T[]) {
  const log: string[] = []
  let next = 900
  const api = {
    tabs: {
      query: async () => tabs.map((t) => ({ ...t })),
      update: async (id: number, o: { url?: string; active?: boolean }) => { log.push(`update ${id} ${o.url ?? ''}${o.active ? 'active' : ''}`.trim()); return { ...tabs.find((t) => t.id === id)!, ...o } },
      create: async (o: { url: string; active?: boolean; windowId?: number }) => { log.push(`create ${o.url}${o.windowId !== undefined ? ` in ${o.windowId}` : ''}`); return { id: next++, windowId: o.windowId ?? 5, url: o.url } },
      get: async (id: number) => ({ ...tabs.find((t) => t.id === id)! }),
    },
    windows: {
      update: async (id: number, o: { focused?: boolean }) => { if (o.focused) log.push(`focus window ${id}`); return { id } },
      create: async (o: { url: string }) => { log.push(`new window ${o.url}`); return { id: 77 } },
    },
  }
  return { api: api as never, log }
}

const SERVER = 'http://localhost:3456'
const AGENT_WIN = 3
const agentTab = { id: 7, windowId: 5, url: 'https://shop.example.test/cart' }
/** No agent window, no other held tab, unless a test names them. */
const base = (o: Record<string, unknown> = {}) => ({ server: async () => SERVER, agentWindow: async () => AGENT_WIN, held: async () => false, ...o })

describe('the pill\'s Walnut goes back to the task holding the tab', () => {
  it('an open Walnut tab comes forward and goes to the task without a reload (this window\'s first)', async () => {
    const { api, log } = fakeApi([agentTab, { id: 20, windowId: 9, url: `${SERVER}/` }, { id: 21, windowId: 5, url: `${SERVER}/sessions?id=s1#old` }])
    let appAsked = false
    const r = await openHolder(agentTab, 'task:t-42', base({ api, openApp: async () => { appAsked = true; return true } }))
    expect(r).toBe('tab')
    expect(appAsked).toBe(false)
    const link = encodeURIComponent('open-walnut://open?to=%2Ftasks%2Ft-42')
    // Only the fragment changes: the page stays and reads the link on its hash change (web/src/utils/open-link.ts).
    expect(log).toEqual([`update 21 ${SERVER}/sessions?id=s1#open-link=${link}`, 'update 21 active', 'focus window 5'])
    expect(parseOpenTargetLink(decodeURIComponent(link))).toBe('/tasks/t-42')
  })

  it('no Walnut tab, a server on this machine: the Mac app comes forward on the task', async () => {
    const { api, log } = fakeApi([agentTab, { id: 30, windowId: 5, url: 'http://localhost:4000/' }])
    const asked: string[] = []
    const r = await openHolder(agentTab, 'task:t-42', base({ api, openApp: async (to: string) => { asked.push(to); return true } }))
    expect(r).toBe('app')
    expect(asked).toEqual(['/tasks/t-42'])
    expect(log).toEqual([])
  })

  it('no app here, or a server elsewhere: a new tab of Walnut on the task', async () => {
    const none = fakeApi([agentTab])
    expect(await openHolder(agentTab, 'task:t-42', base({ api: none.api, openApp: async () => false }))).toBe('new-tab')
    expect(none.log).toEqual([`create ${SERVER}/tasks/t-42 in 5`, 'update 900 active', 'focus window 5'])
    const far = fakeApi([agentTab])
    let appAsked = false
    expect(await openHolder(agentTab, 'task:t-42', base({ api: far.api, server: async () => 'https://walnut.example.test', openApp: async () => { appAsked = true; return true } }))).toBe('new-tab')
    expect(appAsked).toBe(false)
    expect(far.log[0]).toBe('create https://walnut.example.test/tasks/t-42 in 5')
  })

  it('a Walnut page an agent holds, or one in Walnut\'s agent window, is never the one used', async () => {
    const inAgentWin = { id: 7, windowId: AGENT_WIN, url: 'https://shop.example.test/cart' }
    const { api, log } = fakeApi([inAgentWin, { id: 40, windowId: AGENT_WIN, url: `${SERVER}/` }, { id: 41, windowId: 5, url: `${SERVER}/tasks/other` }, { id: 42, windowId: 6, url: 'https://news.example.test/' }])
    expect(await openHolder(inAgentWin, 'task:t-42', base({ api, held: async (id: number) => id === 41, openApp: async () => false }))).toBe('new-tab')
    // Clicked in the agent window: the new tab goes to a window of the person's.
    expect(log[0]).toBe(`create ${SERVER}/tasks/t-42 in 5`)
  })

  it('only Walnut\'s agent window open: a new window of Walnut on the task', async () => {
    const inAgentWin = { id: 7, windowId: AGENT_WIN, url: 'https://shop.example.test/cart' }
    const { api, log } = fakeApi([inAgentWin])
    expect(await openHolder(inAgentWin, 'task:t-42', base({ api, openApp: async () => false }))).toBe('new-tab')
    expect(log).toEqual([`new window ${SERVER}/tasks/t-42`])
  })

  it('a Walnut tab that closed meanwhile, or an app that fails: the next way is taken', async () => {
    const { api, log } = fakeApi([agentTab, { id: 21, windowId: 5, url: `${SERVER}/` }])
    ;(api as any).tabs.update = async () => { throw new Error('No tab with id: 21') }
    expect(await openHolder(agentTab, 'task:t-42', base({ api, openApp: async () => { throw new Error('offline') } }))).toBe('new-tab')
    expect(log[0]).toBe(`create ${SERVER}/tasks/t-42 in 5`)
  })

  it('a session\'s tab goes to its session, any other holder to Home', () => {
    expect(holderPath('task:abc-1')).toBe('/tasks/abc-1')
    expect(holderPath('session:5f0c')).toBe('/sessions?id=5f0c')
    expect(holderPath('agent')).toBe('/')
    expect(holderPath(undefined)).toBe('/')
    expect(holderPath('task:../../x')).toBe('/')
    for (const owner of ['task:abc-1', 'session:5f0c']) expect(parseOpenTargetLink(`open-walnut://open?to=${encodeURIComponent(holderPath(owner))}`)).toBe(holderPath(owner))
  })
})

describe('the Mac app is opened only where it is, on a place of the console', () => {
  const has = (paths: string[]) => async (p: string) => paths.includes(p)
  it('on a Mac with Walnut.app: its link, once', async () => {
    const opened: string[] = []
    expect(await openInWalnutApp('/tasks/t-42', { platform: 'darwin', home: '/Users/u', exists: has(['/Applications/Walnut.app']), open: async (l) => { opened.push(l) } })).toBe(true)
    expect(await openInWalnutApp('/tasks/t-9', { platform: 'darwin', home: '/Users/u', exists: has(['/Users/u/Applications/Walnut.app']), open: async (l) => { opened.push(l) } })).toBe(true)
    expect(opened).toEqual(['open-walnut://open?to=%2Ftasks%2Ft-42', 'open-walnut://open?to=%2Ftasks%2Ft-9'])
  })
  it('no app, not a Mac, or not a console path: nothing opens', async () => {
    const opened: string[] = []
    const open = async (l: string) => { opened.push(l) }
    expect(await openInWalnutApp('/tasks/t-42', { platform: 'darwin', home: '/Users/u', exists: has([]), open })).toBe(false)
    expect(await openInWalnutApp('/tasks/t-42', { platform: 'linux', exists: has(['/Applications/Walnut.app']), open })).toBe(false)
    for (const to of ['https://evil.example.test', '//evil.example.test', '/settings?walnut-test-run=x', 'tasks/t']) {
      expect(await openInWalnutApp(to, { platform: 'darwin', exists: has(['/Applications/Walnut.app']), open })).toBe(false)
    }
    expect(opened).toEqual([])
  })
  it('a test server never brings the person\'s own app forward', async () => {
    // No `open` given: the real one would run; under a test it never does.
    expect(await openInWalnutApp('/tasks/t-42', { platform: 'darwin', exists: async () => true })).toBe(false)
  })
})
