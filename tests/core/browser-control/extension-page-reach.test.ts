/**
 * Reaching a page's script (packages/browser-extension/src/page-reach.ts).
 *
 * 2026-12-22, read in the user's Safari 27.3: after an update of the extension no message reached
 * a page loaded before it. The script put in again ran, a new copy beside the old one ran, a new
 * listener was added: `tabs.sendMessage` answered nothing, at once, each time; a reload of the
 * page, or a navigation, and it answered. Every agent step in such a tab ended `page_not_ready`
 * for good, and the answer told the agent to reload a tab it has no command to reload.
 *
 * The browser here does the same: a page from before the update answers no message until it is
 * loaded again. An agents' own page is loaded again, once; a page of the person's never is.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const page = {
  /** Loaded before the extension's update: no message reaches it. */
  stale: true,
  /** Its main thread is held: nothing put into it runs. */
  frozen: false,
  /** Busy: a message is answered by nobody until the caller gives up (no answer, not an empty one). */
  slow: false,
  url: 'https://shop.example.test/cart',
  injections: 0,
  loads: [] as string[],
  loading: false,
  loadMs: 800,
}
const load = (how: string) => { page.loads.push(how); page.loading = true; setTimeout(() => { page.loading = false; page.stale = false }, page.loadMs) }
;(globalThis as any).chrome = {
  runtime: { id: 'test', getURL: (p: string) => `chrome-extension://test/${p}` },
  tabs: {
    get: async (id: number) => ({ id, windowId: 3, url: page.url, status: page.loading ? 'loading' : 'complete', discarded: false }),
    sendMessage: () => (page.slow ? new Promise(() => {}) : Promise.resolve(page.stale || page.loading ? undefined : { ok: true, walnut: false, href: page.url, doc: 'd2' })),
    reload: async () => { load('reload') },
    update: async (_id: number, o: { url?: string }) => { load(`to ${o.url}`) },
  },
  scripting: { executeScript: () => { page.injections++; return page.frozen ? new Promise(() => {}) : Promise.resolve([{ frameId: 0 }]) } },
}

const reach = await import('../../../packages/browser-extension/src/page-reach')

/** The call's answer, with the clock run until it comes. */
async function settle<T>(p: Promise<T>): Promise<T> {
  let done = false
  void p.then(() => { done = true }, () => { done = true })
  for (let i = 0; i < 400 && !done; i++) await vi.advanceTimersByTimeAsync(100)
  return p
}

beforeEach(() => { vi.useFakeTimers(); Object.assign(page, { stale: true, frozen: false, slow: false, url: 'https://shop.example.test/cart', injections: 0, loads: [], loading: false, loadMs: 800 }) })
afterEach(() => { vi.useRealTimers() })

const own = { reload: () => true }
let tab = 40

describe('a page that runs what is put into it while every message comes back empty at once', () => {
  beforeEach(() => { tab++ })

  it('an agents\' own page is loaded again once, and answers', async () => {
    const r = await settle(reach.reachPage(tab, true, own))
    expect(r).toMatchObject({ ok: true, doc: 'd2' })
    expect(page.injections).toBe(1)
    // To its own address, not a reload: a page that came from a sent form is never sent again.
    expect(page.loads).toEqual(['to https://shop.example.test/cart'])
  })

  it('an address with a fragment would only scroll: that page is reloaded', async () => {
    page.url = 'https://shop.example.test/cart#items'
    expect(await settle(reach.reachPage(tab, true, own))).toMatchObject({ ok: true })
    expect(page.loads).toEqual(['reload'])
  })

  it('a tab that went on to another page meanwhile is loaded where it is now, never sent back', async () => {
    const r = await settle(reach.reachPage(tab, true, { reload: () => { page.url = 'https://shop.example.test/checkout'; return true } }))
    expect(r).toMatchObject({ ok: true })
    expect(page.loads).toEqual(['to https://shop.example.test/checkout'])
  })

  it('a tab that left the web meanwhile is not loaded at all', async () => {
    expect(await settle(reach.reachPage(tab, true, { reload: () => { page.url = 'about:blank'; return true } }))).toEqual({ ok: false, why: 'no_script' })
    expect(page.loads).toEqual([])
  })

  it('a page of the person\'s is never loaded again: the step says it could not reach the page', async () => {
    expect(await settle(reach.reachPage(tab, true))).toEqual({ ok: false, why: 'no_script' })
    expect(await settle(reach.reachPage(tab + 100, true, { reload: () => false }))).toEqual({ ok: false, why: 'no_script' })
    expect(page.injections).toBe(2)
    expect(page.loads).toEqual([])
  })

  it('whose page it is is asked only when the new load is about to start', async () => {
    let asked = 0
    const r = reach.reachPage(tab, true, { reload: () => { asked++; return true } })
    await vi.advanceTimersByTimeAsync(reach.LISTEN_MS - 400)
    expect(asked).toBe(0)
    expect(await settle(r)).toMatchObject({ ok: true })
    expect(asked).toBe(1)
  })

  it('a page that is only slow to answer (a check ran to its time limit) is never loaded again: it may hold typed text', async () => {
    page.slow = true
    expect(await settle(reach.reachPage(tab, true, own))).toEqual({ ok: false, why: 'no_script', busy: true })
    expect(page.injections).toBe(1)
    expect(page.loads).toEqual([])
  })

  it('a page that runs nothing (its script holds it) is not loaded again: the injection is what says the page runs', async () => {
    page.frozen = true
    expect(await settle(reach.reachPage(tab, true, own))).toEqual({ ok: false, why: 'no_script' })
    expect(page.loads).toEqual([])
  })

  it('a page that answers is left alone', async () => {
    page.stale = false
    expect(await settle(reach.reachPage(tab, true, own))).toMatchObject({ ok: true })
    expect(page.injections).toBe(0)
    expect(page.loads).toEqual([])
  })

  it('no new load with too little of the step\'s time left for it to answer', async () => {
    expect(await settle(reach.reachPage(tab, true, { ...own, deadlineMs: reach.LISTEN_MS + reach.RELOAD_NEEDS_MS - 500 }))).toEqual({ ok: false, why: 'no_script' })
    expect(page.loads).toEqual([])
  })

  it('a page still cut off after its new load is not loaded at every step: once in RELOAD_AGAIN_MS', async () => {
    // (This page never comes back: its new load changes nothing.)
    page.loadMs = 10 * 60_000
    expect(await settle(reach.reachPage(tab, true, own))).toEqual({ ok: false, why: 'no_script' })
    expect(page.loads).toHaveLength(1)
    page.loading = false
    for (let i = 0; i < 3; i++) expect(await settle(reach.reachPage(tab, true, own))).toEqual({ ok: false, why: 'no_script' })
    expect(page.loads).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(reach.RELOAD_AGAIN_MS)
    page.loading = false
    await settle(reach.reachPage(tab, true, own))
    expect(page.loads).toHaveLength(2)
  })
})

describe('only an agents\' own page is loaded again', () => {
  const SRC = path.join(process.cwd(), 'packages/browser-extension/src')
  const code = (f: string) => fs.readFileSync(path.join(SRC, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

  it('a tab is reloaded only where listed', () => {
    const allowed: Record<string, string> = {
      'page-reach.ts': 'a tab the browser discarded (as a click on it would), and an agents\' own page no message reaches',
    }
    const found = fs.readdirSync(SRC).filter((f) => f.endsWith('.ts') && /tabs\??\.reload\b/.test(code(f)))
    expect(found.sort()).toEqual(Object.keys(allowed).sort())
  })

  it('the agent side is the only caller that allows it, and only in Safari, where an update cuts pages off (who may: extension-safari-take.test.ts)', () => {
    expect(code('agent-shared.ts')).toMatch(/reachPage\(tabId, wake, wake && isSafari \? \{ reload: \(\) => agentsPage\(tabId\) \} : \{\}\)/)
    const others = fs.readdirSync(SRC).filter((f) => f.endsWith('.ts') && !['agent-shared.ts', 'page-reach.ts'].includes(f) && /reachPage\([^)]*\breload\b/.test(code(f)))
    expect(others).toEqual([])
  })
})
