/**
 * The heavy lab page with its draw counters on, for the specs that read what a click draws
 * (click-draws-heavy.spec.ts, click-draws-random.spec.ts): Home with four long working chats,
 * about 1,200 tasks, an org of Main and six VPs with Main's chat and two chats pinned beside it
 * (heavy-page.ts), the production bundle.
 */
import { expect, type Page } from '@playwright/test'
import { isolateUiPrefs } from './todo-panel-helpers'
import { answerConfig, loadHome, REAL_PANEL, seedColumns } from './draft-helpers'
import { keepTaskFramesTo } from './task-list-stub'
import { census, heavyOrg, pinBesideMain, withOrgWork } from './heavy-page'
import { HEAVY_HOME_SESSIONS, HEAVY_MAIN_SESSION, HEAVY_PIN_SESSIONS } from './heavy-page-fixture'
import { DENSE_SESSION } from './threads-fixture'

export type Counts = Record<string, number>

const TASKS = 1169
export const HOME_COLUMNS = [DENSE_SESSION, ...HEAVY_HOME_SESSIONS]
/** Closed chats the taskbar keeps under Recent: two pills, the third behind "1 more". */
export const RECENT = [HEAVY_MAIN_SESSION, ...HEAVY_PIN_SESSIONS]

/**
 * The panel count is answered for this page alone (answerConfig): the fixture's shared value is
 * never written, so this spec holds no panel count lock (panel-count-lock.ts).
 */
const PANEL_COUNT_KEY = 'session_panels'


/** A task of the list that a chat on Home links to (a task link is drawn for an id shaped as a real one). */
export const LINK_TASK = { id: 'gardenb1-0a01', title: 'Water the bean bed' }

/** LINK_TASK's row as the list answers it, with `change` laid over it (a frame about it carries the whole row). */
export const linkTaskRow = (change: Record<string, unknown> = {}): Record<string, unknown> & { id: string } => ({
  id: LINK_TASK.id, title: LINK_TASK.title, status: 'todo', phase: 'TODO', priority: 'none', project: 'Project 1', source: 'local',
  description: '', summary: '', note: '', subtasks: [], tags: [], session_ids: [], ...change,
})

/** A chat history's draw count key, a home column's panel body's, and a chat's message rows' (web/src/utils/render-count.ts). */
export const chatKey = (sid: string) => `SessionChatHistory@${sid}`
export const bodyKey = (sid: string) => `SessionPanelBody@home-column/${sid}`
export const ROWS_KEY = 'SessionMessageBubble@'

function denseTasks(n: number): Array<Record<string, unknown>> {
  const at = new Date().toISOString()
  return Array.from({ length: n }, (_, i) => ({
    id: `draws-${i}`, title: `Review item ${i}: ${'a deliberately long task title '.repeat(i % 6 === 0 ? 4 : 1)}`,
    status: i < n * 0.84 ? 'done' : i < n * 0.86 ? 'in_progress' : 'todo',
    phase: i < n * 0.84 ? 'COMPLETE' : i < n * 0.86 ? 'IN_PROGRESS' : 'TODO',
    priority: 'none', project: i % 61 === 60 ? '' : `Project ${i % 61}`,
    source: 'local', created_at: at, updated_at: at,
    description: 'x'.repeat(i % 7 === 0 ? 1200 : 80), summary: 's'.repeat(200), note: 'n'.repeat(i % 5 === 0 ? 3000 : 100),
    subtasks: [], tags: ['a', 'b'], session_ids: [],
  }))
}

/** The draw counters on, and each trusted click timed in the page: its first frame, then its work settled. */
export async function instrument(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __walnutRenderCounts: Record<string, number>; __clicks: Array<{ paint: number; settled: number; before: Record<string, number> }> }
    w.__walnutRenderCounts = {}
    w.__clicks = []
    const task = (cb: () => void) => { const c = new MessageChannel(); c.port1.onmessage = () => cb(); c.port2.postMessage(0) }
    document.addEventListener('click', (e) => {
      if (!e.isTrusted) return
      const t0 = e.timeStamp
      const out = { paint: -1, settled: -1, before: { ...w.__walnutRenderCounts } }
      w.__clicks.push(out)
      requestAnimationFrame(() => task(() => {
        const painted = performance.now()
        out.paint = Math.round(painted - t0)
        let prev = painted
        let busy = painted
        const frame = () => {
          const at = performance.now()
          if (at - prev > 50) busy = at
          prev = at
          if (at - busy >= 150 || at - t0 > 5_000) { out.settled = Math.round(busy - t0); return }
          requestAnimationFrame(frame)
        }
        requestAnimationFrame(frame)
      }))
    }, true)

    // The app's socket, kept for a frame the spec plays as the server's (`frameRead`). Subclassed
    // before any route is set: Playwright's route then opens its server side through this class,
    // so a frame dispatched on it goes the way a server's does (task-list-stub.ts).
    const Native = window.WebSocket
    let socket: WebSocket | null = null
    window.WebSocket = class extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        if (new URL(String(url), window.location.href).pathname === '/ws') socket = this
      }
    }
    // The frame played, then every animation frame watched until the page is at rest again.
    ;(window as unknown as { __play: (name: string, data: Record<string, unknown>) => Promise<unknown> }).__play = (name, data) => new Promise((done) => {
      if (!socket) { done({ error: 'the app opened no socket' }); return }
      const before = { ...w.__walnutRenderCounts }
      const moved = () => Object.entries(w.__walnutRenderCounts).some(([k, v]) => v !== (before[k] ?? 0))
      const t0 = performance.now()
      socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'event', name, seq: 1, data }) }))
      let prev = t0
      let busy = t0
      let block = 0
      let drew = -1
      const frame = () => {
        const at = performance.now()
        block = Math.max(block, at - prev)
        if (at - prev > 50) busy = at
        if (drew < 0 && moved()) drew = at
        prev = at
        // At rest: no block for 150 ms, a second after the frame was played (it reaches the app through the route).
        if ((at - busy >= 150 && at - t0 >= 1_000) || at - t0 > 8_000) {
          const draws: Record<string, number> = {}
          for (const [k, v] of Object.entries(w.__walnutRenderCounts)) { const d = v - (before[k] ?? 0); if (d > 0) draws[k] = d }
          done({ shown: drew < 0 ? -1 : Math.round(drew - t0), settled: Math.round(busy - t0), block: Math.round(block), draws })
          return
        }
        requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    })
  })
}

/** What a frame from the server costs the page: see `frameRead`. */
export interface FrameRead { shown: number; settled: number; block: number; draws: Counts }

/**
 * One event frame played as the server's (`task:updated` for a task renamed on another device),
 * and what the page did for it, read in the page from every animation frame until it is at rest:
 *  - `draws`: how often each counted component's body ran;
 *  - `block`: the longest time between two frames, ms: how long the page stood still for it
 *    (about 16 when it did not);
 *  - `shown`: ms from the frame played to the first frame after anything counted drew (-1: nothing
 *    drew), and `settled`: to the end of the last block over 50 ms. Both hold the frame's way
 *    through the route, a few ms.
 */
export async function frameRead(page: Page, name: string, data: Record<string, unknown>): Promise<FrameRead> {
  await idle(page)
  const read = await page.evaluate(([n, d]) => (window as unknown as { __play: (name: string, data: unknown) => Promise<FrameRead & { error?: string }> }).__play(n as string, d), [name, data] as const)
  if (read.error) throw new Error(read.error)
  await idle(page)
  return read
}

/** Until the main thread has been free of blocks over 50 ms for 600 ms (cap 10 s). */
export async function idle(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((done) => {
    const until = performance.now() + 10_000
    let free = performance.now()
    let last = performance.now()
    const tick = () => {
      const now = performance.now()
      if (now - last > 50) free = now
      last = now
      if (now - free >= 600 || now > until) { done(); return }
      setTimeout(tick, 0)
    }
    setTimeout(tick, 0)
  }))
}


/** Every counted draw so far. */
export const countsNow = (page: Page): Promise<Counts> => page.evaluate(() => ({ ...(window as unknown as { __walnutRenderCounts: Record<string, number> }).__walnutRenderCounts }))

/** The counted draws an action makes, from before it until the page is idle again. */
export async function drawsDuring(page: Page, act: () => Promise<void>): Promise<Counts> {
  await idle(page)
  const before = await countsNow(page)
  await act()
  await idle(page)
  const after = await countsNow(page)
  const out: Counts = {}
  for (const [k, v] of Object.entries(after)) { const d = v - (before[k] ?? 0); if (d > 0) out[k] = d }
  return out
}

/**
 * Home of the heavy page, open and at rest, with the counters on. The first home column's chat
 * ends with a link to LINK_TASK (its history answer is given one more sentence).
 * The spec serves the production bundle first (`await serveProductionBundle(page)`, in its own
 * text: tests/scripts/browser-spec-ratchets.test.ts reads it there for a spec that judges time).
 */
export async function openHeavyHome(page: Page, flags?: Record<string, boolean>): Promise<void> {
  const mode = { flags }
  const at = new Date().toISOString()
  const linked = linkTaskRow({ created_at: at, updated_at: at })
  const tasks = withOrgWork([...denseTasks(TASKS), linked, ...heavyOrg()])
  await isolateUiPrefs(page)
  await instrument(page)
  // One route for the panel count, the experiments and the taskbar's switch (answerConfig: a second
  // config route would answer instead of this one). Recent alone draws a taskbar only with it off.
  await answerConfig(page, { ui: { [PANEL_COUNT_KEY]: '4', taskbar_hide_recent_only: false }, ...(mode.flags ? { experimental: mode.flags } : {}) })
  await page.addInitScript((recent) => {
    if (sessionStorage.getItem('pw-click-draws-seeded')) return
    sessionStorage.setItem('pw-click-draws-seeded', '1')
    localStorage.setItem('walnut:taskbar-settings', JSON.stringify({ hideRecentOnly: false }))
    localStorage.setItem('open-walnut-layout:home-minimized', JSON.stringify({ v: 1, value: [] }))
    localStorage.setItem('open-walnut-layout:home-recent', JSON.stringify({ v: 1, value: recent }))
  }, RECENT)
  const ours = new Set<string>()
  await page.route('**/api/tasks?*', async (route) => {
    if (new URL(route.request().url()).pathname !== '/api/tasks') return route.continue()
    const real = await (await route.fetch()).json() as { tasks: Array<{ id: string }> }
    const list = [...real.tasks, ...tasks] as Array<{ id: string }>
    for (const t of list) ours.add(t.id)
    await route.fulfill({ json: { ...real, tasks: list } })
  })
  await keepTaskFramesTo(page, ours)
  // One more sentence at the end of the first heavy chat: a link to LINK_TASK.
  await page.route(new RegExp(`/api/sessions/${HEAVY_HOME_SESSIONS[0]}/history(\\?|$)`), async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const res = await route.fetch()
    const body = await res.json() as { messages?: Array<{ role?: string; text?: unknown }> }
    const last = [...(body.messages ?? [])].reverse().find((m) => m.role === 'assistant' && typeof m.text === 'string' && m.text.length > 0)
    if (last) last.text = `${last.text as string}\n\nSee <task-ref id="${LINK_TASK.id}" label="${LINK_TASK.title}"/>.`
    await route.fulfill({ response: res, json: body })
  })
  await seedColumns(page, HOME_COLUMNS)
  await pinBesideMain(page)
  await loadHome(page)
  await expect(page.locator(`${REAL_PANEL} .markdown-body`).first()).toBeVisible({ timeout: 30_000 })
  await expect(page.locator(REAL_PANEL)).toHaveCount(4, { timeout: 30_000 })
  await expect.poll(async () => {
    const a = (await census(page)).nodes
    await page.waitForTimeout(1_500)
    return (await census(page)).nodes - a
  }, { timeout: 90_000, intervals: [500], message: 'Home stopped growing' }).toBe(0)
}
