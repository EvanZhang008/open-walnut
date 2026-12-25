/**
 * What the walks of a Threads list's place share (thread-place-kept.spec.ts: another page, another
 * task or node, a reload; thread-place-kept-columns.spec.ts: two chats side by side, the browser's
 * Back; thread-place-kept-search.spec.ts: a search and its end): the made-up tasks and threads, the
 * read of the row at the top of a list, the wheel to its middle, and the table's rows.
 *
 * PLACE_MEASURE=<file>: every walk is written there as one line and nothing fails (the table of a
 * build before a fix). Never production.
 */
import fs from 'node:fs'
import path from 'node:path'
import { expect, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumnsOnce } from './draft-helpers'
import { pressHeaderTool } from './header-tool-helpers'
import { waitForSessionLink } from './home-search-open'
import { framesDrawn } from './thread-close-motion-helpers'
import { RAIL, preparePage } from './thread-leave-stay-helpers'
import { FLAGS, cleanLook, seedLook, type Look } from './thread-look-helpers'
import { removeTask, send } from './thread-reply-card-helpers'
import { wheelLanded } from './wheel-seen'

export const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
export const MEASURE = process.env.PLACE_MEASURE ?? ''
export const LIMIT_PX = 1
/** PLACE_ROWS=<count>: how many threads the read task has (36: a list of some 15,000 px; 400 for a list a place far down is slow to reach). */
const ROWS = Math.max(8, Number(process.env.PLACE_ROWS ?? 36) || 36)
export const ALL_FLAGS = [...FLAGS, 'threads_time_view']
export const WIDE = { width: 1440, height: 900, theme: 'light' as const }
export const PHONE = { width: 390, height: 844, theme: 'light' as const }

export type View = 'list' | 'tree' | 'time-thread' | 'time-conversation'
export const VIEWS: readonly View[] = ['list', 'tree', 'time-thread', 'time-conversation']

/** One list on the page: the box that scrolls it and its own root. */
export interface Scope { name: 'rail' | 'pane' | 'only'; box: string; root: string }
export const railScope: Scope = { name: 'rail', box: `${RAIL} .org-rail-body`, root: `${RAIL} [data-testid="org-threads"]` }
export const panelOf = (sid: string) => `.main-page-session-column .session-panel[data-session-id="${sid}"]`
export const paneScope = (sid: string): Scope => ({ name: 'pane', box: `${panelOf(sid)} .session-threads-body`, root: `${panelOf(sid)} [data-testid="org-threads"]` })
/** A task shown as its Threads only (the task's `threads_only`): the list stands in the chat's own column. */
export const onlyScope = (sid: string): Scope => ({ name: 'only', box: `${panelOf(sid)} [data-testid="threads-only-view"]`, root: `${panelOf(sid)} [data-testid="threads-only-view"] [data-testid="org-threads"]` })

/** A made-up task with a session and threads of its own. */
export interface Made { task: string; sid: string; title: string }
/** What a spec file's walks are made on: two leads on the Org page, the task whose pane is read, and two more he looks at meanwhile. */
export interface Seeded { look: Look; other: Look; pane: Made; aside: Made; third: Made; sheet: Made; made: string[] }

/** A task of `project` with a session and `count` answered threads of its own, its Threads on. */
async function taskWithThreads(request: APIRequestContext, s: { made: string[] }, project: string, title: string, count: number, walnutHome: string, cwd: string): Promise<Made> {
  const { task } = await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project, source: 'local' })
  s.made.push(task.id)
  await send(request, 'patch', `/api/tasks/${task.id}`, { threads_on: true })
  const now = Date.now()
  // Each thread's last words are older than the one's before it, however many there are.
  const ago = (min: number) => new Date(now - (min + Math.max(0, count - 100)) * 60_000).toISOString()
  const threads = Array.from({ length: count }, (_, i) => ({
    id: `th-0e${i.toString(16).padStart(2, '0')}`.padEnd(15, '0'), title: `Row ${i + 1}: confirm the sowing date`, titled: true, state: 'answered', createdAt: ago(900 + i), updatedAt: ago(100 + i),
    messages: [{ id: `tm-0e00${(i + 1).toString(16).padStart(6, '0')}`, at: ago(200 - i), text: `When is row ${i + 1} sown?`, via: 'chat', readsNothing: true, answer: { text: `Row ${i + 1} is sown next week, after the frost.`, at: ago(199 - i), part: true } }],
  }))
  fs.writeFileSync(`${walnutHome}/org/threads/${task.id}.json`, JSON.stringify({ version: 1, taskId: task.id, threads }))
  await expect.poll(async () => (((await (await request.get(`/api/v1/tasks/${task.id}/threads`)).json()) as { threads?: unknown[] }).threads ?? []).length, { timeout: 30_000 }).toBe(count)
  const { sessionId: sid } = await send<{ sessionId: string }>(request, 'post', '/api/sessions/quick-start', { cwd, message: 'snapshot-clean-turn:Started.', taskId: task.id })
  // Its row opens the session only once the task names it.
  await waitForSessionLink(request, task.id, sid, { readyMs: 90_000 })
  return { task: task.id, sid, title }
}

/**
 * The made-up leads and tasks of one spec file. `third`: a third task with a chat, for the walks with
 * two chats side by side; `only`: the task whose list is read shows as its Threads only, and one more
 * task with as many threads (`sheet`) keeps its Threads in the pane beside its chat.
 */
export async function seedPlaces(request: APIRequestContext, stamp: string, { third = false, only = false } = {}): Promise<Seeded> {
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const made: string[] = []
  const look = await seedLook(request, 'Place walk', stamp)
  const other = await seedLook(request, 'Place aside', stamp)
  const { fixtureRoot, walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const cwd = `${fixtureRoot}/projects/walnut`
  const task = (title: string, count: number) => taskWithThreads(request, { made }, look.project, `${title} ${stamp}`, count, walnutHome, cwd)
  const pane = await task('Sow the rows', ROWS)
  if (only) await send(request, 'patch', `/api/tasks/${pane.task}`, { threads_only: true })
  const aside = await task('Mend the gate', 2)
  const none = { task: '', sid: '', title: '' }
  return { look, other, pane, aside, third: third ? await task('Prune the vine', 2) : none, sheet: only ? await task('Stake the beans', ROWS) : none, made }
}

export async function cleanPlaces(request: APIRequestContext, s: Seeded | undefined): Promise<void> {
  if (!s) return
  for (const id of [...s.made].reverse()) await removeTask(request, id)
  await cleanLook(request, s.look)
  await cleanLook(request, s.other)
}

export interface Read {
  /** The box's scroll position, and how far it can go. */
  top: number; max: number
  /** The row he reads: the first that shows below the bar row. */
  id: string | null
  /** How far that row's top stands from the box's top (px). */
  offset: number | null
  /** Cards still drawn as their title only. */
  soon: number
  /** The view the switch says is picked. */
  view: string
}

/** What he reads in the list now; `id`: that row's place, whichever row is first now. */
export const read = (page: Page, scope: Scope, view: View, id?: string | null): Promise<Read> => page.evaluate(({ scope, view, id }) => {
  const box = document.querySelector<HTMLElement>(scope.box)
  const root = document.querySelector<HTMLElement>(scope.root)
  if (!box || !root) return { top: -1, max: -1, id: null, offset: null, soon: -1, view: '' }
  const edge = box.getBoundingClientRect().top
  const below = root.querySelector<HTMLElement>('[data-thread-list-bar]')?.getBoundingClientRect().bottom ?? edge
  const byItem = view === 'time-conversation'
  const rows = Array.from(root.querySelectorAll<HTMLElement>(byItem ? '.thread-time-item[data-group]' : 'li.org-thread[data-thread-id]:not([data-copy]):not(.is-merged), li.org-thread-folded[data-thread-id]:not([data-copy])'))
    .filter((el) => el.getClientRects().length > 0)
  const name = (el: HTMLElement) => (byItem ? el.dataset.group : el.dataset.threadId) ?? null
  const at = id ? rows.find((el) => name(el) === id) : rows.find((el) => el.getBoundingClientRect().bottom > below + 1)
  const picked = root.querySelector('[data-testid^="org-threads-view-"][aria-checked="true"]')?.getAttribute('data-testid')?.replace('org-threads-view-', '') ?? ''
  const way = root.querySelector('[data-testid^="org-threads-time-"][aria-checked="true"]')?.getAttribute('data-testid')?.replace('org-threads-time-', '') ?? ''
  return { top: Math.round(box.scrollTop * 10) / 10, max: box.scrollHeight - box.clientHeight, id: at ? name(at) : null, offset: at ? Math.round((at.getBoundingClientRect().top - edge) * 10) / 10 : null, soon: root.querySelectorAll('.is-soon').length, view: picked === 'time' ? `time-${way}` : picked }
}, { scope, view, id })

/** The view picked by its own keys, as he picks it. */
export async function pick(page: Page, scope: Scope, view: View): Promise<void> {
  const key = (name: string) => page.locator(`${scope.root} [data-testid="${name}"]`)
  const main = view.startsWith('time') ? 'time' : view
  if ((await key(`org-threads-view-${main}`).getAttribute('aria-checked')) !== 'true') await key(`org-threads-view-${main}`).click()
  if (main === 'time') {
    const way = view === 'time-thread' ? 'thread' : 'conversation'
    if ((await key(`org-threads-time-${way}`).getAttribute('aria-checked')) !== 'true') await key(`org-threads-time-${way}`).click()
  }
  await expect.poll(async () => (await read(page, scope, view)).view, { timeout: 15_000 }).toBe(view)
  await framesDrawn(page, 12)
}

/** The list scrolled to the middle of its range with the wheel, at rest. False: it does not scroll. */
export async function toMiddle(page: Page, scope: Scope, view: View): Promise<boolean> {
  const box = (await page.locator(scope.box).boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height, page.viewportSize()!.height - box.y) - 40)
  const list = page.locator(scope.box)
  for (let i = 0; i < 8; i++) {
    const at = await read(page, scope, view)
    if (at.max < 300) return false
    const to = Math.round(at.max / 2)
    if (Math.abs(at.top - to) < 40) break
    // The wheel's scroll reached the page before the place is read (wheel-seen.ts). A layout that takes no wheel
    // (a phone's): the box is scrolled as a finger's fling ends, by its own scroll.
    if (await wheelLanded(page, list, to - at.top, { timeoutMs: 5_000 }) === 'stuck') await list.evaluate((el, to) => { el.scrollTop = to }, to)
  }
  await expect.poll(async () => (await read(page, scope, view)).soon, { timeout: 30_000 }).toBe(0)
  // The place is read once the box rests after a scroll (scrolled-at-rest.ts).
  await framesDrawn(page, 40)
  return true
}

export interface Row { surface: string; size: string; view: View; walk: string; how: string; card: string | null; before: number | null; after: number | null; diff: number | null; scrollBefore: number; scrollAfter: number; viewAfter: string; note: string }
export const rows: Row[] = []
export function record(row: Row): void {
  rows.push(row)
  console.log(`[place] ${JSON.stringify(row)}`)
  // A file that cannot be written loses no row: each one is in the run's own output above.
  if (MEASURE) { try { fs.mkdirSync(path.dirname(MEASURE), { recursive: true }); fs.appendFileSync(MEASURE, `${JSON.stringify(row)}\n`) } catch (e) { console.log(`[place] not written to ${MEASURE}: ${String(e).split('\n')[0]}`) } }
}
/** A row of the table with nothing read yet. */
export const blankRow = (surface: string, size: { width: number; height: number }, view: View, walk: string): Omit<Row, 'note'> =>
  ({ surface, size: `${size.width}x${size.height}`, view, walk, how: '', card: null, before: null, after: null, diff: null, scrollBefore: -1, scrollAfter: -1, viewAfter: '' })

/** The row `was.id` read again once the list is back: its distance from where it stood (null: it is not drawn). */
export async function back(page: Page, scope: Scope, view: View, was: Read): Promise<{ now: Read; diff: number | null }> {
  const off = async () => { const now = await read(page, scope, view, was.id); return now.offset === null ? 9999 : Math.abs(now.offset - was.offset!) }
  // Measuring a build that does not come back: its place after a short wait is what he sees.
  await expect.poll(off, { timeout: MEASURE ? 5_000 : 15_000 }).toBeLessThanOrEqual(LIMIT_PX).catch((e) => { if (!MEASURE) throw e })
  await expect.poll(async () => (await read(page, scope, view)).soon, { timeout: 30_000 }).toBe(0).catch((e) => { if (!MEASURE) throw e })
  await framesDrawn(page, 30)
  const now = await read(page, scope, view, was.id)
  return { now, diff: now.offset === null ? null : Math.round(Math.abs(now.offset - was.offset!) * 10) / 10 }
}

/** The walk that failed while measuring: what the page showed, beside the rows. */
export async function recordFailed(page: Page, scope: Scope, blank: Omit<Row, 'note'>, e: unknown): Promise<void> {
  const shot = `${path.dirname(MEASURE)}/failed-${blank.surface}-${blank.size}-${blank.view}-${blank.walk.replace(/[^a-z0-9]+/gi, '-')}.png`
  await page.screenshot({ path: shot, timeout: 10_000 }).catch(() => {})
  const seen = await read(page, scope, blank.view).catch(() => null)
  record({ ...blank, scrollBefore: seen?.top ?? -1, note: `walk failed: ${String(e instanceof Error ? e.message : e).replace(/\u001b\[[0-9;]*m/g, '').split('\n')[0]!.slice(0, 160)} (box range ${seen?.max ?? '?'})` })
}

/** One walk of the table: its row is written whatever it finds; it fails the test only outside the measuring mode. */
export async function walked(page: Page, scope: Scope, blank: Omit<Row, 'note'>, walk: () => Promise<Row | null>): Promise<void> {
  try {
    const row = await walk()
    if (!row) return
    record(row)
    if (MEASURE) return
    const what = `${row.surface} ${row.size} ${row.view} ${row.walk}`
    expect(row.viewAfter, `${what}: the view he had`).toBe(row.view)
    expect(row.diff, `${what}: the row he read is back where it stood`).not.toBeNull()
    expect(row.diff!, `${what}: the row he read is back where it stood`).toBeLessThanOrEqual(LIMIT_PX)
  } catch (e) {
    if (!MEASURE) throw e
    await recordFailed(page, scope, blank, e)
  }
}

/** The list scrolled to its middle in `view` and the row he reads there; null: this view is shorter than its box (its row says so). */
export async function readAtMiddle(page: Page, scope: Scope, blank: Omit<Row, 'note'>): Promise<Read | null> {
  // Since 2026-12-25 (62ebd16789) a phone's bar keeps the count and the view keys alone while the list is scrolled: the line
  // By thread / By conversation is under them until the list stands at its start, so he goes there to press one of the two.
  if (await page.locator(`${scope.root} [data-thread-list-bar][data-tucks-line]`).count()) await page.locator(scope.box).evaluate((el) => { el.scrollTop = 0 })
  await pick(page, scope, blank.view)
  if (!(await toMiddle(page, scope, blank.view))) { record({ ...blank, note: 'not walked: this view is shorter than its box here' }); return null }
  const was = await read(page, scope, blank.view)
  expect(was.id, 'a row is read at the top of the view').not.toBeNull()
  expect(was.top, 'the list is scrolled').toBeGreaterThan(100)
  return was
}

/** The row of a walk that came back: where the row he read stands now. */
export const rowOf = (blank: Omit<Row, 'note'>, how: string, was: Read, now: Read, diff: number | null, note = ''): Row =>
  ({ ...blank, how, card: was.id, before: was.offset, after: now.offset, diff, scrollBefore: was.top, scrollAfter: now.top, viewAfter: now.view, note: diff === null ? `the row he read is not drawn${note ? `; ${note}` : ''}` : note })

/** The chat of `sid` out of full screen (it stands over the task list there) or back in it, by its own key. */
export async function setFull(page: Page, sid: string, want: boolean): Promise<boolean> {
  const panel = page.locator(panelOf(sid))
  const was = await panel.evaluate((el) => el.classList.contains('open-walnut-fullscreen'))
  if (was !== want) {
    await panel.locator('.session-panel-expand').click()
    await expect.poll(() => panel.evaluate((el) => el.classList.contains('open-walnut-fullscreen'))).toBe(want)
    await framesDrawn(page, 12)
  }
  return was
}

/** A task's chat opened from the task list's search, by its title. */
export async function openTask(page: Page, t: Made): Promise<void> {
  const search = page.locator('.todo-search-input')
  await search.click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.type(t.title, { delay: 10 })
  const row = page.locator(`.todo-panel-item[data-task-id="${t.task}"]`)
  await expect(row).toBeVisible({ timeout: 30_000 })
  await row.locator('.todo-item-title').click()
  await expect(page.locator(panelOf(t.sid))).toBeVisible({ timeout: 30_000 })
}

/** The Threads key of `t`'s chat pressed where its header offers it: on the row, or in the header's "..." menu of a narrow column. */
export const pressThreads = (page: Page, t: Made): Promise<void> => pressHeaderTool(page, page.locator(panelOf(t.sid)), 'threads')

/** The Threads pane of `t`'s chat shown, by its key when it is closed (true: it was closed). */
export async function showPane(page: Page, t: Made): Promise<boolean> {
  const chip = page.locator(panelOf(t.sid)).getByTestId('session-threads-chip')
  await expect(chip).toHaveCount(1, { timeout: 30_000 })
  const closed = (await chip.getAttribute('aria-pressed')) !== 'true'
  if (closed) await pressThreads(page, t)
  await expect(page.locator(paneScope(t.sid).root)).toBeVisible({ timeout: 30_000 })
  return closed
}

/** Home with these chats side by side, and the Threads pane of the first one open beside its chat. */
export async function openPane(page: Page, v: typeof WIDE, chats: readonly Made[], flags: readonly string[] = ALL_FLAGS, before?: () => Promise<void>): Promise<Scope> {
  await preparePage(page, v, flags)
  // What the walk sets before Home loads with its chats (how many stand side by side).
  await before?.()
  await seedColumnsOnce(page, chats.map((c) => c.sid))
  await loadHome(page)
  await showPane(page, chats[0]!)
  const scope = paneScope(chats[0]!.sid)
  await expect(page.locator(`${scope.root} [data-testid="org-thread"]:not([data-copy])`).first()).toBeVisible({ timeout: 30_000 })
  await framesDrawn(page, 12)
  return scope
}

/** Home with these chats side by side, the first one shown as its Threads only (onlyScope). */
export async function openOnly(page: Page, v: { width: number; height: number; theme: 'light' }, chats: readonly Made[], before?: () => Promise<void>): Promise<Scope> {
  await preparePage(page, v, ALL_FLAGS)
  // What the walk sets before Home loads with its chats (how many stand side by side).
  await before?.()
  await seedColumnsOnce(page, chats.map((c) => c.sid))
  await loadHome(page)
  const scope = onlyScope(chats[0]!.sid)
  await expect(page.locator(`${scope.root} [data-testid="org-thread"]:not([data-copy])`).first()).toBeVisible({ timeout: 30_000 })
  await framesDrawn(page, 12)
  return scope
}

/** What the tab keeps as this list's place in `view` (thread-place-store.ts), as text: beside a row that did not come back. */
export const keptPlace = (page: Page, list: string, view: View): Promise<string> => page.evaluate(({ list, view }) => {
  try {
    const all = JSON.parse(sessionStorage.getItem('walnut.threads.places') ?? '[]') as Array<Record<string, unknown>>
    const at = all.find((p) => p.node === list)
    return at ? JSON.stringify(at[view] ?? null) : 'no place kept for this list'
  } catch (e) { return String(e) }
}, { list, view })

/**
 * The measuring mode's own look at who moves a list: from now on every write of the scroll position
 * of the box `scope` scrolls in is kept with where it came from (the page's own code is not changed:
 * the write goes through as it was made). Each call starts the record again; a load of the page ends it.
 */
export async function watchScrolls(page: Page, scope: Scope): Promise<void> {
  if (!MEASURE) return
  await page.evaluate((sel) => {
    const w = window as unknown as { __placeBox?: string; __placeWrites?: string[] }
    w.__placeBox = sel
    if (w.__placeWrites) { w.__placeWrites.length = 0; return }
    const writes: string[] = (w.__placeWrites = [])
    const own = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
    Object.defineProperty(Element.prototype, 'scrollTop', {
      configurable: true,
      get: own.get,
      set(this: Element, v: number) {
        if (w.__placeBox && this.matches(w.__placeBox) && writes.length < 40) {
          const from = (new Error().stack ?? '').split('\n').slice(2, 6).map((l) => l.trim().replace(/^at /, '').replace(/\(?https?:\/\/[^/]+\//, '').replace(/\?[^:)]*/, '').replace(/\)$/, '').slice(0, 80)).join(' < ')
          writes.push(`${Math.round(own.get!.call(this) as number)} to ${Math.round(v)} by ${from}`)
        }
        own.set!.call(this, v)
      },
    })
  }, scope.box)
}

/** The writes kept since watchScrolls, as text ('' outside the measuring mode, or after a load of the page). */
export const scrollsSeen = async (page: Page): Promise<string> => {
  if (!MEASURE) return ''
  const seen = await page.evaluate(() => (window as unknown as { __placeWrites?: string[] }).__placeWrites ?? null).catch(() => null)
  return seen === null ? 'writes: not watched (the page loaded again)' : `writes (${seen.length}): ${seen.join(' | ') || 'none'}`
}

/**
 * Who moves a list at a press: from now on every scroll of any box of the page is kept, and before it
 * every call that can cause one (a write of scrollTop, scrollTo, scrollBy, scrollIntoView, a focus,
 * with or without preventScroll) with where it came from, and every move of the focus. A scroll with
 * no call before it is the browser's own (the focus followed, an anchor kept). Each call starts the
 * record again; a load of the page ends it. The page's own code is not changed.
 */
export async function watchMoves(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __moves?: string[] }
    if (w.__moves) throw new Error('watchMoves: once a page')
    const moves: string[] = (w.__moves = [])
    const t0 = performance.now()
    const name = (e: Element | null) => !e ? 'none' : `${e.tagName.toLowerCase()}${(e as HTMLElement).dataset?.testid ? `[${(e as HTMLElement).dataset.testid}]` : `.${String((e as HTMLElement).className ?? '').trim().split(/\s+/).slice(0, 2).join('.')}`}`
    const from = () => (new Error().stack ?? '').split('\n').slice(3, 9).map((l) => l.trim().replace(/^at /, '').replace(/\(?https?:\/\/[^/]+\//, '').replace(/\?[^:)]*/, '').replace(/\)$/, '').slice(0, 90)).join(' < ')
    const keep = (what: string) => { if (moves.length < 200 && !/ (\d+) to \1 by /.test(what)) moves.push(`+${Math.round(performance.now() - t0)}ms ${what}`) }
    const own = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
    Object.defineProperty(Element.prototype, 'scrollTop', {
      configurable: true,
      get: own.get,
      set(this: Element, v: number) { keep(`scrollTop of ${name(this)} ${Math.round(own.get!.call(this) as number)} to ${Math.round(v)} by ${from()}`); own.set!.call(this, v) },
    })
    for (const fn of ['scrollTo', 'scrollBy', 'scrollIntoView'] as const) {
      const was = Element.prototype[fn] as (...a: unknown[]) => void
      ;(Element.prototype as unknown as Record<string, unknown>)[fn] = function (this: Element, ...a: unknown[]) { keep(`${fn} on ${name(this)} ${JSON.stringify(a)} by ${from()}`); return was.apply(this, a) }
    }
    const focus = HTMLElement.prototype.focus
    HTMLElement.prototype.focus = function (this: HTMLElement, o?: FocusOptions) { keep(`focus on ${name(this)} ${JSON.stringify(o ?? null)} by ${from()}`); return focus.call(this, o) }
    document.addEventListener('scroll', (e) => { const el = e.target instanceof Element ? e.target : document.scrollingElement; keep(`SCROLLED ${name(el)} now ${Math.round(el?.scrollTop ?? 0)} of ${Math.round((el?.scrollHeight ?? 0) - (el?.clientHeight ?? 0))}, focus on ${name(document.activeElement)}`) }, true)
    document.addEventListener('focusin', (e) => keep(`focusin ${name(e.target as Element)}`), true)
    document.addEventListener('focusout', (e) => keep(`focusout ${name(e.target as Element)}`), true)
    // Each box that stands scrolled now, and from here every frame in which one of them changed how far it can scroll (its content's height).
    const boxes = Array.from(document.querySelectorAll<HTMLElement>('*')).filter((el) => el.scrollTop > 0)
    const far = (el: HTMLElement) => Math.round(el.scrollHeight - el.clientHeight)
    const was = boxes.map(far)
    boxes.forEach((el, i) => keep(`AT REST ${name(el)} at ${Math.round(el.scrollTop)} of ${was[i]}`))
    let frames = 0
    // What of a list changed its height in that frame: each card, each group, and the room the box keeps above and below its rows (its padding).
    const sized = new Map<string, number>()
    const sizes = () => {
      const out = new Map<string, number>()
      document.querySelectorAll<HTMLElement>('[data-testid="org-thread"], [data-testid="org-thread-group-head"]').forEach((el, i) => out.set(`${name(el)} ${el.dataset.threadId ?? i}`, Math.round(el.getBoundingClientRect().height)))
      boxes.forEach((el) => { const cs = getComputedStyle(el); out.set(`padding of ${name(el)}`, Math.round(parseFloat(cs.paddingTop)) * 100000 + Math.round(parseFloat(cs.paddingBottom))) })
      return out
    }
    sizes().forEach((v, k) => sized.set(k, v))
    // Which part of a card that changed its height did it: the deepest parts whose height is not the one they had at the start, or that came since.
    const had = new WeakMap<Element, number>()
    const tall = (e: Element) => Math.round(e.getBoundingClientRect().height)
    document.querySelectorAll('[data-testid="org-thread"] *').forEach((e) => had.set(e, tall(e)))
    let told = 0
    const partsOf = (id: string): string => {
      const card = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="org-thread"]')).find((c) => c.dataset.threadId === id)
      if (!card || ++told > 3) return ''
      const changed = Array.from(card.querySelectorAll('*')).filter((e) => { const h = tall(e); return had.get(e) !== h && (h > 0 || had.has(e)) })
      const deep = changed.filter((e) => !changed.some((o) => o !== e && e.contains(o)))
      return `: ${deep.slice(0, 6).map((e) => `${name(e)} "${(e.textContent ?? '').trim().slice(0, 60)}" ${had.get(e) ?? 'new'} to ${tall(e)}`).join('; ')}`
    }
    const tick = () => {
      boxes.forEach((el, i) => { const now = far(el); if (now !== was[i]) { keep(`ROOM of ${name(el)} ${was[i]} to ${now}, at ${Math.round(el.scrollTop)}`); was[i] = now } })
      sizes().forEach((v, k) => { if (sized.get(k) !== v) { keep(`SIZE of ${k} ${sized.get(k) ?? 'none'} to ${v}${k.startsWith('li[org-thread] ') ? partsOf(k.slice('li[org-thread] '.length)) : ''}`); sized.set(k, v) } })
      if (++frames < 400) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}

/** A mark of the walk's own in the record (where the card stands at a step). */
export const noteMove = (page: Page, what: string): Promise<void> => page.evaluate((what) => { (window as unknown as { __moves?: string[] }).__moves?.push(`WALK ${what}`) }, what)

/** The moves kept since watchMoves, one a line. */
export const movesSeen = async (page: Page): Promise<string> => {
  const seen = await page.evaluate(() => (window as unknown as { __moves?: string[] }).__moves ?? null).catch(() => null)
  return seen === null ? 'moves: not watched (the page loaded again)' : `moves (${seen.length}):\n${seen.join('\n') || 'none'}`
}
