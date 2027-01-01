/**
 * A heavy Home (the fixture of heavy-page.ts) with what the typing specs read from it: how often each counted
 * component drew, each key's time from its own event to the frame after it, task writes handed to
 * the page's socket, whether a run of keys reached the page as one burst, and what reached the
 * page's task list that the spec did not send (tests/e2e/browser/typing-holds-list.spec.ts).
 *
 * The page's task list is the spec's own: the fixture server is shared by every parallel worker,
 * so its rows are served as first read, every task event that is not about one of the spec's
 * tasks is dropped (a folder change and a new order too), and a list read again is answered with
 * each of the spec's rows as its last frame carried it (task-list-stub.ts on why: rows older than
 * the frames are a write of each row the frames had moved). A round "with no writes" then has
 * none, and `arrived` says so for each round.
 */
import { expect, type Page } from '@playwright/test'
import { isolateUiPrefs } from './todo-panel-helpers'
import { answerPanelCount, loadHome, REAL_PANEL, seedColumns } from './draft-helpers'
import { keepTaskFramesTo, PlayedRows } from './task-list-stub'
import { census, drawWholeChats, heavyOrg, pinBesideMain, USER_PAGE, withOrgWork } from './heavy-page'
import { HEAVY_HOME_SESSIONS } from './heavy-page-fixture'
import { DENSE_SESSION } from './threads-fixture'
import { ONE_BURST_MS } from './typing-round-judge'
import { anchoredUppers, installEventStart, type EventStartFrom, type EventStartPage } from './event-start'

export { ONE_BURST_MS }

export const TASKS = 1169
export const KEY_BUDGET_MS = 50
export const KEY_GAP_MS = 110
/** One write about every 0.7 s: some fourteen inside a round of 9.9 s of keys. */
export const WRITE_GAP_MS = 700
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
  await installEventStart(page)
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>
    const startOf = (e: Event) => (window as unknown as EventStartPage).__walnutEventStart(e)
    w.__walnutRenderCounts = {}
    const Native = window.WebSocket
    const socks: WebSocket[] = []
    w.__pwSocks = socks
    class Probe extends Native { constructor(u: string | URL, p?: string | string[]) { super(u, p); socks.push(this) } }
    window.WebSocket = Probe as unknown as typeof WebSocket
    // A key's time: its own event time to the task after the frame that follows (event-start.ts:
    // the listener's time where the event's is on another clock). Each key as read (its start, its
    // stamp, and `at`, that task's time), for its upper bound (keyTimes).
    const keys: KeyRead[] = []
    w.__keyTimes = () => keys.splice(0)
    document.addEventListener('keydown', (e) => {
      if (!e.isTrusted || e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1) return
      const key: KeyRead = { ...startOf(e), at: -1 }
      keys.push(key)
      requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => { key.at = performance.now() }; c.port2.postMessage(0) })
    }, true)
    const deliver = (frames: unknown[]) => {
      const sock = socks.find((s) => s.readyState === 1)
      if (!sock?.onmessage) throw new Error('the page has no open socket')
      for (const data of frames) sock.onmessage(new MessageEvent('message', { data: JSON.stringify({ type: 'event', name: 'task:updated', seq: 1, data }) }))
    }
    w.__deliver = deliver
    // The widest gap between two keys since it was last asked, by the keys' own event times: a
    // runner that stalled between two presses for the page's quiet gap typed two bursts, not one.
    // By the stamps' difference, right on another clock too (its offset cancels: event-start.ts);
    // only between a stamp on the page's clock and one on another, by the two listeners' starts.
    let last: { stamp: number; from: string; t0: number } | null = null
    let widest = 0
    document.addEventListener('keydown', (e) => {
      if (!e.isTrusted) return
      const s = startOf(e)
      if (last) widest = Math.max(widest, s.from === last.from ? s.stamp - last.stamp : s.t0 - last.t0)
      last = s
    }, true)
    w.__widestKeyGap = () => { const gap = widest; widest = 0; last = null; return gap }
    // The page's own long tasks since last asked, each in ms, as the engine reports them
    // (Chromium; an engine with no such entry reports none, and a key's own time says it then).
    const long: number[] = []
    try {
      new PerformanceObserver((list) => { for (const e of list.getEntries()) long.push(Math.round(e.duration)) }).observe({ type: 'longtask' })
    } catch { /* no long task entries in this engine */ }
    w.__longTasks = () => long.splice(0)
    // One frame `everyMs` after the frame that follows the one before, from the next key on, by the
    // page's own clock: the first comes after the typing began, however late the test process is,
    // and a page that cannot keep up is never handed frames faster than it draws.
    let writer = 0
    let sent = 0
    let writing = false
    w.__writesFromNextKey = (frames: unknown[], everyMs: number) => {
      sent = 0
      writing = true
      const next = () => {
        writer = window.setTimeout(() => {
          if (!writing || sent >= frames.length) return
          deliver([frames[sent++]])
          requestAnimationFrame(next)
        }, everyMs)
      }
      const start = (e: KeyboardEvent) => {
        if (!e.isTrusted) return
        document.removeEventListener('keydown', start, true)
        next()
      }
      document.addEventListener('keydown', start, true)
    }
    w.__writesStop = () => { writing = false; window.clearTimeout(writer); return sent }
  })
}

export const draws = (page: Page): Promise<Counts> => page.evaluate(() => { const w = window as unknown as { __walnutRenderCounts: Record<string, number> }; const c = { ...w.__walnutRenderCounts }; w.__walnutRenderCounts = {}; return c })
export const deliver = (page: Page, frames: Row[]): Promise<void> => page.evaluate((f) => (window as unknown as { __deliver: (f: unknown[]) => void }).__deliver(f), frames)
/** One key as the page read it: its start (event-start.ts), and `at`, the task after its frame (-1 until then). */
interface KeyRead { t0: number; from: EventStartFrom; stamp: number; at: number }

/**
 * Each key's time since the last ask, in ms (and the list starts again; -1: no frame yet), and how
 * many were timed from the listener (event-start.ts): those times are lower bounds, and `upper`
 * holds each key's upper bound from `anchor`, the page's clock read just before the first key was
 * sent (anchorSend). Every key from the event: `upper` is `times`.
 */
export async function keyTimes(page: Page, anchor = Number.NaN): Promise<{ times: number[]; upper: number[]; fromListener: number }> {
  const keys = await page.evaluate(() => (window as unknown as { __keyTimes: () => KeyRead[] }).__keyTimes())
  const times = keys.map((k) => (k.at < 0 ? -1 : k.at - k.t0))
  const fromListener = keys.filter((k) => k.from === 'listener').length
  return { times, upper: fromListener === 0 ? times : anchoredUppers(keys, anchor), fromListener }
}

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

export interface HeavyHome {
  /** The spec's own tasks, the ones its writes are about. */
  tasks: Row[]
  /**
   * Since it was last asked: the task events that reached the page (the spec's own writes among
   * them) and the task list reads answered. A round in which more reached the page than the spec
   * sent, or the list was read, is not the round the spec meant to type.
   */
  arrived: () => { taskFrames: number; listReads: number }
}

/**
 * A heavy Home, as heavy as his (heavy-page.ts USER_PAGE): four chats open, a dense task list, an
 * org, every experiment on, settled. The caller serves the build he runs first
 * (production-bundle.ts serveProductionBundle, the spec's beforeEach): the development build draws
 * every body twice.
 */
export async function openHeavyHome(page: Page): Promise<HeavyHome> {
  const tasks = withOrgWork([...denseTasks(TASKS), ...heavyOrg()])
  await isolateUiPrefs(page)
  await instrument(page)
  // Every experiment on, as his Mac app runs and as the page his weight was read on
  // (home-to-org-commit-reads.ts openHeavyHome; quiet_rail off, as there). With the experiments
  // as shipped this page held 16,932 to 17,017 nodes against his 17,200, and the spec's first run
  // in a browser ended here, before a key (2026-12-18).
  await answerPanelCount(page, '4', { every_experiment: true, quiet_rail: false })
  const ours = new Set(tasks.map((t) => t.id as string))
  const played = new PlayedRows()
  const seen = { taskFrames: 0, listReads: 0 }
  // The fixture server's own rows, as each query first read them.
  const real = new Map<string, { tasks: Array<{ id: string }> }>()
  await page.route('**/api/tasks?*', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname !== '/api/tasks') return route.continue()
    let first = real.get(url.search)
    if (!first) real.set(url.search, first = await (await route.fetch()).json() as { tasks: Array<{ id: string }> })
    seen.listReads++
    await route.fulfill({ json: { ...first, tasks: [...first.tasks, ...played.over(tasks as Array<{ id: string }>)] } })
  })
  await keepTaskFramesTo(page, ours, (text) => {
    played.note(text, ours)
    if (isTaskEvent(text)) seen.taskFrames++
  }, { onlyOurs: true })
  await seedColumns(page, [DENSE_SESSION, ...HEAVY_HOME_SESSIONS])
  await pinBesideMain(page)
  await loadHome(page)
  // Said in words when the answer above did not reach the page, not as a page a little too light.
  const flags = await page.evaluate(() => fetch('/api/config').then((r) => r.json()).then((b: { config?: { experimental?: Record<string, boolean> } }) => b.config?.experimental ?? {}))
  expect(flags.every_experiment, 'the page reads every experiment on').toBe(true)
  await expect(page.locator(`${REAL_PANEL} .markdown-body`).first()).toBeVisible({ timeout: 30_000 })
  await expect(page.locator(REAL_PANEL)).toHaveCount(4, { timeout: 30_000 })
  // The chats read through: his page's weight first, then settled there.
  await drawWholeChats(page)
  await expect.poll(async () => (await census(page)).nodes, { timeout: 120_000, intervals: [500], message: `the node count reaches his (${USER_PAGE.home.nodes})` }).toBeGreaterThanOrEqual(USER_PAGE.home.nodes)
  await expect.poll(async () => {
    const a = (await census(page)).nodes
    await page.waitForTimeout(1_500)
    return (await census(page)).nodes - a
  }, { timeout: 90_000, intervals: [500], message: 'Home stopped growing' }).toBe(0)
  const weight = await census(page)
  console.log(`TYPING-HOLD census ${JSON.stringify(weight)}`)
  // As heavy as his: a lighter page says nothing about the keys he types.
  expect(weight.nodes, `Home's nodes (his: ${USER_PAGE.home.nodes})`).toBeGreaterThanOrEqual(USER_PAGE.home.nodes)
  expect(weight.panels, `Home's chats (his: ${USER_PAGE.home.panels})`).toBeGreaterThanOrEqual(USER_PAGE.home.panels)
  await quiet(page)
  return { tasks, arrived: () => { const got = { ...seen }; seen.taskFrames = 0; seen.listReads = 0; return got } }
}

/** Whether a frame that reached the page is an event the task store takes (web/src/hooks/useTasks.ts: every `task:` event). */
function isTaskEvent(text: string): boolean {
  try {
    const frame = JSON.parse(text) as { type?: string; name?: unknown }
    return frame?.type === 'event' && typeof frame.name === 'string' && frame.name.startsWith('task:')
  } catch { return false }
}

/** Keys one after another, `gapMs` apart by the runner's own timer (page.keyboard.type's delay): a stall of it is told by oneBurst. */
export const typeKeys = (page: Page, text: string, gapMs: number): Promise<void> => page.keyboard.type(text, { delay: gapMs })
/** The widest gap between two keys since the last ask, in ms, read from the page's own event times (and the count starts again). */
export const widestKeyGap = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as { __widestKeyGap: () => number }).__widestKeyGap())
/**
 * Whether the keys since the last ask came as one burst (closer than ONE_BURST_MS, where the
 * page's quiet gap is 1 s). On a loaded host a 110 ms wait of the runner can take most of a
 * second: such a stretch says nothing about the hold and is typed again, never judged. The rounds
 * of the key budget ask who left the gap first (typing-round-judge.ts gapCause).
 */
export const oneBurst = async (page: Page): Promise<boolean> => (await widestKeyGap(page)) < ONE_BURST_MS
/** The page's own long tasks since the last ask, each in ms (and the list starts again). */
export const longTasks = (page: Page): Promise<number[]> => page.evaluate(() => (window as unknown as { __longTasks: () => number[] }).__longTasks())

/** A task row's title, in the list's rows and in its pinned cards (web/src/components/tasks/TodoPanel.tsx). */
export const ROW_TITLE = '.todo-item-title, .todo-pinned-title'
/**
 * A row of the task list that is on screen and is one of the spec's own tasks (`own`: their ids):
 * the first in the list's order, so the same row every run on this fixture. Its id, or null when
 * the list shows none of them.
 */
export const ownRowOnScreen = (page: Page, own: readonly string[]): Promise<string | null> => page.evaluate(([ids, titleSel]) => {
  const mine = new Set(ids)
  for (const el of document.querySelectorAll('.todo-panel [data-task-id]')) {
    const id = el.getAttribute('data-task-id') ?? ''
    const title = el.querySelector(titleSel)
    if (!mine.has(id) || !title) continue
    const r = title.getBoundingClientRect()
    if (r.width >= 4 && r.height >= 4 && r.top >= 0 && r.bottom <= innerHeight) return id
  }
  return null
}, [own, ROW_TITLE] as const)

export const boxState = (page: Page, sel: string, nth = 0) => page.locator(sel).nth(nth).evaluate((el) => {
  const b = el as HTMLTextAreaElement
  return { value: b.value, start: b.selectionStart, end: b.selectionEnd }
})
export const only = (c: Counts, names: readonly string[]): Counts => Object.fromEntries(names.map((n) => [n, c[n] ?? 0]))
export const LETTERS = 'abcdefghijklmnopqrstuvwxyz      '

export interface KeySummary {
  /** The keys the page saw. */
  keys: number
  /** The keys whose frame never came by the time they were read. */
  missing: number
  /** The keys over the budget as written (KEY_BUDGET_MS): the same count on any machine, for a pair of builds. */
  over: number
  /** The keys over `budgetMs`, the budget as it holds on the machine that typed them. */
  overHere: number
  p50: number
  p95: number
  max: number
}

/** A run of keys' times: how many, how many with no frame, how many over each budget, the middle, the 95th, the worst. */
export function keySummary(times: readonly number[], budgetMs: number = KEY_BUDGET_MS): KeySummary {
  const sorted = times.filter((t) => t >= 0).sort((a, b) => a - b)
  const pick = (p: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0)
  return {
    keys: times.length, missing: times.length - sorted.length,
    over: sorted.filter((t) => t > KEY_BUDGET_MS).length, overHere: sorted.filter((t) => t > budgetMs).length,
    p50: pick(0.5), p95: pick(0.95), max: Math.round(sorted.at(-1) ?? 0),
  }
}
