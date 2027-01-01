/**
 * A heavy Home while agents work: four columns of heavy-page-fixture.ts's long chats, each
 * mid-turn (its working line with its clock, a few calls still running with their live dots),
 * their tasks Working in the list (the breathing glyph). This covers a page with many nodes,
 * several panels and many animations running at once.
 *
 * The turns are the stream snapshot the panel subscribes to (the socket's answer is replaced
 * here), the sessions' records say running, and nothing else is mocked: the server is the
 * fixture's, with its real histories.
 */
import { expect, type Page } from '@playwright/test'
import { isolateUiPrefs } from './todo-panel-helpers'
import { loadHome, REAL_PANEL, seedColumns } from './draft-helpers'
import { drawWholeChats } from './heavy-page'
import { HEAVY_HOME_SESSIONS, HEAVY_MAIN_SESSION, heavyTaskOf } from './heavy-page-fixture'
import { keepTaskFramesTo } from './task-list-stub'

export const WORKING_COLUMNS = [...HEAVY_HOME_SESSIONS, HEAVY_MAIN_SESSION] as const

/** A turn under way: words, three finished calls, and `running` calls still out (a Bash, an Agent). */
function liveTurn(sid: string, running: number): unknown[] {
  const blocks: unknown[] = [{ type: 'text', content: 'Working through the queue now. ', msgId: `${sid}-live-0` }]
  for (let i = 0; i < 3; i++) blocks.push({ type: 'tool_call', toolUseId: `${sid}-done-${i}`, name: 'Bash', input: { command: `bun run step ${i}` }, status: 'done', result: 'ok', msgId: `${sid}-live-${i + 1}` })
  for (let i = 0; i < running; i++) {
    blocks.push({
      type: 'tool_call', toolUseId: `${sid}-running-${i}`, name: i % 2 ? 'Agent' : 'Bash', status: 'calling', msgId: `${sid}-live-${i + 10}`,
      input: i % 2 ? { description: `Worker ${i}`, prompt: 'Look at the queue' } : { command: `sleep 600 # worker ${i}` },
    })
  }
  return blocks
}

/**
 * Opens Home with the four working columns and waits until the page holds still in size.
 * The caller serves the production bundle first (serveProductionBundle: its spec judges CPU, and
 * tests/scripts/browser-spec-ratchets.test.ts reads that in the spec itself).
 * `everyExperiment`: the page reads every_experiment on or off (the default here), whatever the
 * shared server's config says; pinned on the page's config read (page-flags.ts says why).
 */
export async function openWorkingHome(page: Page, opts: { everyExperiment?: boolean } = {}): Promise<void> {
  await isolateUiPrefs(page)
  const streams: Record<string, unknown> = {}
  for (const sid of WORKING_COLUMNS) streams[sid] = { blocks: liveTurn(sid, 6), isStreaming: true }
  await page.addInitScript(({ streams }) => {
    const Native = window.WebSocket
    window.WebSocket = class extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        // While held, the server's pushed events never reach the app (holdServerEvents below). Registered
        // first, so it runs before the app's own handler and can stop it.
        this.addEventListener('message', (e) => {
          const w = window as unknown as { __holdServerEvents?: boolean; __heldServerEvents?: number }
          if (!w.__holdServerEvents) return
          try {
            if (JSON.parse(e.data as string).type !== 'event') return
            w.__heldServerEvents = (w.__heldServerEvents ?? 0) + 1
            e.stopImmediatePropagation()
          } catch { /* not JSON */ }
        })
        const send = this.send.bind(this)
        this.send = (data: string | ArrayBufferLike | Blob | ArrayBufferView) => {
          try {
            const m = JSON.parse(data as string)
            const snapshot = m.type === 'req' && m.method === 'session:stream-subscribe' ? streams[m.payload?.sessionId] : undefined
            if (snapshot) {
              setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'res', id: m.id, ok: true, payload: snapshot }) })), 10)
              return
            }
          } catch { /* not JSON */ }
          send(data)
        }
      }
    } as typeof WebSocket
  }, { streams })
  // Four panels side by side, so every working column is on screen.
  await page.route('**/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const real = await (await route.fetch()).json() as { config?: Record<string, unknown> }
    const cfg = (real.config ?? real) as { ui?: Record<string, unknown>; experimental?: Record<string, boolean> }
    cfg.ui = { ...(cfg.ui ?? {}), session_panels: '4' }
    cfg.experimental = { ...(cfg.experimental ?? {}), every_experiment: opts.everyExperiment === true }
    await route.fulfill({ json: real })
  })
  const working = new Set<string>(WORKING_COLUMNS)
  await page.route('**/api/sessions/*', async (route) => {
    const sid = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop() ?? '')
    if (!working.has(sid) || route.request().method() !== 'GET') return route.continue()
    const real = await (await route.fetch()).json() as { session: Record<string, unknown> }
    await route.fulfill({ json: { ...real, session: { ...real.session, process_status: 'running' } } })
  })
  // The real list, its working tasks marked so; other workers' tasks made meanwhile stay off the page.
  const tasks = new Set(WORKING_COLUMNS.map(heavyTaskOf))
  const ours = new Set<string>()
  await keepTaskFramesTo(page, ours)
  await page.route('**/api/tasks?*', async (route) => {
    if (new URL(route.request().url()).pathname !== '/api/tasks') return route.continue()
    const real = await (await route.fetch()).json() as { tasks: Array<Record<string, unknown>> }
    for (const t of real.tasks) ours.add(String(t.id))
    const at = new Date().toISOString()
    await route.fulfill({
      json: {
        ...real,
        tasks: real.tasks.map((t) => (tasks.has(String(t.id))
          ? { ...t, session_status: { ...(t.session_status as object ?? {}), process_status: 'running' }, user_status: { state: 'working', now: 'Working', at } }
          : t)),
      },
    })
  })
  await seedColumns(page, WORKING_COLUMNS)
  await loadHome(page)
  await expect(page.locator(`${REAL_PANEL} .markdown-body`).first()).toBeVisible({ timeout: 60_000 })
  await expect(page.locator(REAL_PANEL)).toHaveCount(WORKING_COLUMNS.length, { timeout: 60_000 })
  await expect(page.locator(`${REAL_PANEL} .session-working-indicator`)).toHaveCount(WORKING_COLUMNS.length, { timeout: 60_000 })
  // Each column's window fully drawn, then wait until the page stops growing.
  await drawWholeChats(page)
  let last = -1
  for (let i = 0; i < 40; i++) {
    const n = await page.evaluate(() => document.getElementsByTagName('*').length)
    if (n === last) break
    last = n
    await page.waitForTimeout(3_000)
  }
  await page.waitForTimeout(2_000)
}

/**
 * Hold the server's pushed events away from the page, or let them through again. The fixture server
 * is shared by every spec Playwright runs at once: their tasks and sessions reach this page as
 * events and make it work, so a page measured at rest holds them: otherwise its main thread time
 * includes work caused by specs in other workers.
 */
export async function holdServerEvents(page: Page, held: boolean): Promise<void> {
  await page.evaluate((held) => { (window as unknown as { __holdServerEvents?: boolean }).__holdServerEvents = held }, held)
}

/** How many server events the page held so far. */
export async function heldServerEvents(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { __heldServerEvents?: number }).__heldServerEvents ?? 0)
}
