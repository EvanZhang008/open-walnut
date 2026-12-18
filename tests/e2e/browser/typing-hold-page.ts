/**
 * A heavy Home (the fixture of heavy-page.ts) with what the typing specs read from it: how often each counted
 * component drew, each key's time from its own event to the frame after it, task writes handed to
 * the page's socket, and whether a run of keys reached the page as one burst
 * (tests/e2e/browser/typing-holds-list.spec.ts).
 */
import { expect, type Page } from '@playwright/test'
import { serveProductionBundle } from './production-bundle'
import { isolateUiPrefs } from './todo-panel-helpers'
import { answerPanelCount, loadHome, REAL_PANEL, seedColumns } from './draft-helpers'
import { keepTaskFramesTo } from './task-list-stub'
import { census, heavyOrg, pinBesideMain, withOrgWork } from './heavy-page'
import { HEAVY_HOME_SESSIONS } from './heavy-page-fixture'
import { DENSE_SESSION } from './threads-fixture'

export const TASKS = 1169
export const KEY_BUDGET_MS = 50
export const KEY_GAP_MS = 110
export const WRITE_GAP_MS = 2_000
/** Longer than the typing's quiet gap (TYPING_QUIET_MS, 1 s) and the draw that follows it. */
export const AFTER_PAUSE_MS = 1_600
export const NEW_TASK = process.platform === 'darwin' ? 'Meta+n' : 'Alt+n'
export const HOME_SHOWN = '.main-page-wrapper:not(.main-page-wrapper-hidden) .main-page-session-column .session-panel'
/** The components that count their draws (web/src/utils/render-count.ts callers). */
export const COUNTED = ['MainPage', 'TodoPanel', 'TaskRowBody', 'SessionPanelBody', 'SessionChatHistory', 'DraftSessionPanel', 'OrgPage', 'OrgThreads', 'OrgTaskRail', 'OrgTaskTabRow', 'OrgSidePanel', 'OrgNodeDetail', 'OrgChannelList', 'OrgChannelRow']
export type Counts = Record<string, number>
export type Row = Record<string, unknown>

export function denseTasks(n: number): Row[] {
  const at = new Date().toISOString()
  return Array.from({ length: n }, (_, i) => ({
    id: `density-${i}`, title: `Review item ${i}: ${'a deliberately long task title '.repeat(i % 6 === 0 ? 4 : 1)}`,
    status: i < n * 0.84 ? 'done' : i < n * 0.86 ? 'in_progress' : 'todo',
    phase: i < n * 0.84 ? 'COMPLETE' : i < n * 0.86 ? 'IN_PROGRESS' : 'TODO',
    priority: 'none', project: i % 61 === 60 ? '' : `Project ${i % 61}`,
    source: 'local', created_at: at, updated_at: at,
    description: 'x'.repeat(i % 7 === 0 ? 1200 : 80), summary: 's'.repeat(200), note: 'n'.repeat(i % 5 === 0 ? 3000 : 100),
    subtasks: [], tags: ['a', 'b'], session_ids: [],
  }))
}

/** An open task no column shows, written by the agent behind it: what the server sends most. */
export function statusWrite(tasks: Row[], n: number): Row {
  const open = tasks.slice(Math.floor(TASKS * 0.86), TASKS)
  const task = open[n % open.length]!
  return { task: { ...task, updated_at: new Date(Date.now() + n).toISOString(), user_status: { state: 'working', now: `Reading the logs, step ${n}`, next: 'Fix it', at: new Date().toISOString() } } }
}

export async function instrument(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>
    w.__walnutRenderCounts = {}
    const Native = window.WebSocket
    const socks: WebSocket[] = []
    w.__pwSocks = socks
    class Probe extends Native { constructor(u: string | URL, p?: string | string[]) { super(u, p); socks.push(this) } }
    window.WebSocket = Probe as unknown as typeof WebSocket
    // A key's time: its own event time to the task after the frame that follows.
    const times: number[] = []
    w.__keyTimes = times
    document.addEventListener('keydown', (e) => {
      if (!e.isTrusted || e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1) return
      const i = times.length
      times.push(-1)
      requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => { times[i] = performance.now() - e.timeStamp }; c.port2.postMessage(0) })
    }, true)
    const deliver = (frames: unknown[]) => {
      const sock = socks.find((s) => s.readyState === 1)
      if (!sock?.onmessage) throw new Error('the page has no open socket')
      for (const data of frames) sock.onmessage(new MessageEvent('message', { data: JSON.stringify({ type: 'event', name: 'task:updated', seq: 1, data }) }))
    }
    w.__deliver = deliver
    // The widest gap between two keys since it was last asked, by the keys' own event times: a
    // runner that stalled between two presses for the page's quiet gap typed two bursts, not one.
    let lastKey = 0
    let widest = 0
    document.addEventListener('keydown', (e) => {
      if (!e.isTrusted) return
      if (lastKey) widest = Math.max(widest, e.timeStamp - lastKey)
      lastKey = e.timeStamp
    }, true)
    w.__widestKeyGap = () => { const gap = widest; widest = 0; lastKey = 0; return gap }
    // One frame every `everyMs` from the next key on, by the page's own clock: the first comes
    // after the typing began, however late the test process is.
    let writer = 0
    let sent = 0
    w.__writesFromNextKey = (frames: unknown[], everyMs: number) => {
      sent = 0
      const start = (e: KeyboardEvent) => {
        if (!e.isTrusted) return
        document.removeEventListener('keydown', start, true)
        writer = window.setInterval(() => { if (sent < frames.length) deliver([frames[sent++]]) }, everyMs)
      }
      document.addEventListener('keydown', start, true)
    }
    w.__writesStop = () => { window.clearInterval(writer); return sent }
  })
}

export const draws = (page: Page): Promise<Counts> => page.evaluate(() => { const w = window as unknown as { __walnutRenderCounts: Record<string, number> }; const c = { ...w.__walnutRenderCounts }; w.__walnutRenderCounts = {}; return c })
export const deliver = (page: Page, frames: Row[]): Promise<void> => page.evaluate((f) => (window as unknown as { __deliver: (f: unknown[]) => void }).__deliver(f), frames)
export const keyTimes = (page: Page): Promise<number[]> => page.evaluate(() => (window as unknown as { __keyTimes: number[] }).__keyTimes.splice(0))

/** Until Home draws nothing for 700 ms. */
export async function quiet(page: Page): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await draws(page)
    await page.waitForTimeout(700)
    const c = await draws(page)
    if (!c.MainPage && !c.TodoPanel && !c.SessionPanelBody && !c.SessionChatHistory) return
  }
  throw new Error('Home kept drawing with nothing happening')
}

export interface HeavyHomeOpts {
  /** The chats open in Home's columns (default: the dense one and the three heavy ones). */
  columns?: readonly string[]
  /** Run before the page loads (a saved preference, say). */
  before?: (page: Page) => Promise<void>
  /** The task list's answer waits for this. */
  listGate?: Promise<void>
  /** false: back as soon as Home is on show, while its chats still grow. */
  settle?: boolean
  /** false: everything is set up and the caller loads the page itself. */
  load?: boolean
}

/** A heavy Home: four chats open, a dense task list, an org; other workers' task frames kept out. */
export async function openHeavyHome(page: Page, opts: HeavyHomeOpts = {}): Promise<Row[]> {
  const columns = opts.columns ?? [DENSE_SESSION, ...HEAVY_HOME_SESSIONS]
  const tasks = withOrgWork([...denseTasks(TASKS), ...heavyOrg()])
  await serveProductionBundle(page)
  await isolateUiPrefs(page)
  await instrument(page)
  await opts.before?.(page)
  await answerPanelCount(page, '4')
  const ours = new Set<string>()
  await page.route('**/api/tasks?*', async (route) => {
    if (new URL(route.request().url()).pathname !== '/api/tasks') return route.continue()
    const real = await (await route.fetch()).json() as { tasks: Array<{ id: string }> }
    const list = [...real.tasks, ...tasks] as Array<{ id: string }>
    for (const t of list) ours.add(t.id)
    if (opts.listGate) await opts.listGate
    await route.fulfill({ json: { ...real, tasks: list } })
  })
  await keepTaskFramesTo(page, ours)
  await seedColumns(page, columns)
  await pinBesideMain(page)
  if (opts.load === false) return tasks
  await loadHome(page)
  if (opts.settle === false) return tasks
  await expect(page.locator(`${REAL_PANEL} .markdown-body`).first()).toBeVisible({ timeout: 30_000 })
  await expect(page.locator(REAL_PANEL)).toHaveCount(Math.min(4, columns.length), { timeout: 30_000 })
  // Every chat's window grows a step a frame: measure the page at its full weight.
  await expect.poll(async () => {
    const a = (await census(page)).nodes
    await page.waitForTimeout(1_500)
    return (await census(page)).nodes - a
  }, { timeout: 90_000, intervals: [500], message: 'Home stopped growing' }).toBe(0)
  console.log(`TYPING-HOLD census ${JSON.stringify(await census(page))}`)
  await quiet(page)
  return tasks
}

/** Keys one after another, `gapMs` apart as the browser's driver paces them: never by this process's clock. */
export const typeKeys = (page: Page, text: string, gapMs: number): Promise<void> => page.keyboard.type(text, { delay: gapMs })
/** Keys all closer than this are one burst to the page (its quiet gap is 1 s). */
export const ONE_BURST_MS = 800
/**
 * Whether the keys since the last ask came as one burst, read from the page's own event times
 * (and the count starts again). On a loaded host a 110 ms wait of the runner can take most of a
 * second: such a round says nothing about the hold and is typed again, never judged.
 */
export const oneBurst = async (page: Page): Promise<boolean> => (await page.evaluate(() => (window as unknown as { __widestKeyGap: () => number }).__widestKeyGap())) < ONE_BURST_MS

export const boxState = (page: Page, sel: string, nth = 0) => page.locator(sel).nth(nth).evaluate((el) => {
  const b = el as HTMLTextAreaElement
  return { value: b.value, start: b.selectionStart, end: b.selectionEnd }
})
export const only = (c: Counts, names: readonly string[]): Counts => Object.fromEntries(names.map((n) => [n, c[n] ?? 0]))
export const LETTERS = 'abcdefghijklmnopqrstuvwxyz      '

/** A run of keys' times, sorted: how many, how many over the budget, the middle, the 95th, the worst. */
export function keySummary(times: readonly number[]): { keys: number; over: number; p50: number; p95: number; max: number } {
  const sorted = times.filter((t) => t >= 0).sort((a, b) => a - b)
  const pick = (p: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0)
  return { keys: sorted.length, over: sorted.filter((t) => t > KEY_BUDGET_MS).length, p50: pick(0.5), p95: pick(0.95), max: Math.round(sorted.at(-1) ?? 0) }
}
