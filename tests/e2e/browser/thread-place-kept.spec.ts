/**
 * A Threads list comes back where he read it (web/src/components/org/thread-cards-tree.tsx, its places
 * kept in thread-place-store.ts): the card at the top of his view stands where it stood, to the pixel,
 * after he looks at another page, at another task or node, and after a reload of the page.
 *
 * Walked on made-up threads (thread-look-helpers.ts) in both places a list is read: the Org page's
 * Threads of a node, and a task's Threads pane beside its chat. In each view (List, Tree, Time by
 * thread, Time by conversation) the list is scrolled to its middle with the wheel, the card at the top
 * of the view and its distance from the box's top are read, he leaves and comes back, and the same card
 * is read again. At 1440 x 900 and at 390 x 844 (a phone's layout has no side bar: there he leaves by
 * the browser's own Back and Forward, and by the rail's Tasks tab).
 *
 * PLACE_MEASURE=<file>: every walk is written there as one line and nothing fails (the table of a
 * build before a fix). Never production.
 */
import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { RAIL, preparePage } from './thread-leave-stay-helpers'
import { FLAGS, T, cleanLook, openLook, seedLook, type Look } from './thread-look-helpers'
import { removeTask, send } from './thread-reply-card-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const MEASURE = process.env.PLACE_MEASURE ?? ''
const LIMIT_PX = 1
const ALL_FLAGS = [...FLAGS, 'threads_time_view']
const WIDE = { width: 1440, height: 900, theme: 'light' as const }
const PHONE = { width: 390, height: 844, theme: 'light' as const }

type View = 'list' | 'tree' | 'time-thread' | 'time-conversation'
const VIEWS: readonly View[] = ['list', 'tree', 'time-thread', 'time-conversation']
type Walk = 'page' | 'other' | 'reload'
const WALKS: readonly Walk[] = ['page', 'other', 'reload']

/** One list on the page: the box that scrolls it and its own root. */
interface Scope { name: 'rail' | 'pane'; box: string; root: string }
const railScope: Scope = { name: 'rail', box: `${RAIL} .org-rail-body`, root: `${RAIL} [data-testid="org-threads"]` }

let look: Look | undefined
let other: Look | undefined
const made: string[] = []
/** The task whose pane is read, and another one he looks at meanwhile. */
let pane = { task: '', sid: '', title: '' }
let aside = { task: '', sid: '', title: '' }

test.setTimeout(20 * 60_000)

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`
const panelOf = (sid: string) => `.main-page-session-column .session-panel[data-session-id="${sid}"]`
const paneScope = (sid: string): Scope => ({ name: 'pane', box: `${panelOf(sid)} .session-threads-body`, root: `${panelOf(sid)} [data-testid="org-threads"]` })

/** A task with a session and `count` answered threads of its own, its Threads on. */
async function taskWithThreads(request: APIRequestContext, title: string, count: number, walnutHome: string, cwd: string): Promise<{ task: string; sid: string; title: string }> {
  const { task } = await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: look!.project, source: 'local' })
  made.push(task.id)
  await send(request, 'patch', `/api/tasks/${task.id}`, { threads_on: true })
  const now = Date.now()
  const ago = (min: number) => new Date(now - min * 60_000).toISOString()
  const threads = Array.from({ length: count }, (_, i) => ({
    id: `th-0e${i.toString(16).padStart(2, '0')}`.padEnd(15, '0'), title: `Row ${i + 1}: confirm the sowing date`, titled: true, state: 'answered', createdAt: ago(900 + i), updatedAt: ago(100 + i),
    messages: [{ id: `tm-0e00${(i + 1).toString(16).padStart(6, '0')}`, at: ago(200 - i), text: `When is row ${i + 1} sown?`, via: 'chat', readsNothing: true, answer: { text: `Row ${i + 1} is sown next week, after the frost.`, at: ago(199 - i), part: true } }],
  }))
  fs.writeFileSync(`${walnutHome}/org/threads/${task.id}.json`, JSON.stringify({ version: 1, taskId: task.id, threads }))
  await expect.poll(async () => (((await (await request.get(`/api/v1/tasks/${task.id}/threads`)).json()) as { threads?: unknown[] }).threads ?? []).length, { timeout: 30_000 }).toBe(count)
  await send(request, 'post', '/api/sessions/quick-start', { cwd, message: 'snapshot-clean-turn:Started.', taskId: task.id })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${task.id}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  return { task: task.id, sid, title }
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(600_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  look = await seedLook(request, 'Place walk', STAMP)
  other = await seedLook(request, 'Place aside', STAMP)
  const { fixtureRoot, walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const cwd = `${fixtureRoot}/projects/walnut`
  pane = await taskWithThreads(request, `Sow the rows ${STAMP}`, 36, walnutHome, cwd)
  aside = await taskWithThreads(request, `Mend the gate ${STAMP}`, 2, walnutHome, cwd)
})
test.afterAll(async ({ request }) => {
  for (const id of [...made].reverse()) await removeTask(request, id)
  await cleanLook(request, look)
  await cleanLook(request, other)
})

interface Read {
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
const read = (page: Page, scope: Scope, view: View, id?: string | null): Promise<Read> => page.evaluate(({ scope, view, id }) => {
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
async function pick(page: Page, scope: Scope, view: View): Promise<void> {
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
async function toMiddle(page: Page, scope: Scope, view: View): Promise<boolean> {
  const box = (await page.locator(scope.box).boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height, page.viewportSize()!.height - box.y) - 40)
  for (let i = 0; i < 8; i++) {
    const at = await read(page, scope, view)
    if (at.max < 300) return false
    const to = Math.round(at.max / 2)
    if (Math.abs(at.top - to) < 40) break
    await page.mouse.wheel(0, to - at.top)
    await framesDrawn(page, 8)
  }
  await expect.poll(async () => (await read(page, scope, view)).soon, { timeout: 30_000 }).toBe(0)
  // The place is read once the box rests after a scroll (scrolled-at-rest.ts).
  await framesDrawn(page, 40)
  return true
}

interface Row { surface: string; size: string; view: View; walk: Walk; how: string; card: string | null; before: number | null; after: number | null; diff: number | null; scrollBefore: number; scrollAfter: number; viewAfter: string; note: string }
const rows: Row[] = []
function record(row: Row): void {
  rows.push(row)
  console.log(`[place] ${JSON.stringify(row)}`)
  if (MEASURE) { fs.mkdirSync(path.dirname(MEASURE), { recursive: true }); fs.appendFileSync(MEASURE, `${JSON.stringify(row)}\n`) }
}

/** The row `was.id` read again once the list is back: its distance from where it stood (null: it is not drawn). */
async function back(page: Page, scope: Scope, view: View, was: Read): Promise<{ now: Read; diff: number | null }> {
  const off = async () => { const now = await read(page, scope, view, was.id); return now.offset === null ? 9999 : Math.abs(now.offset - was.offset!) }
  // Measuring a build that does not come back: its place after a short wait is what he sees.
  await expect.poll(off, { timeout: MEASURE ? 5_000 : 15_000 }).toBeLessThanOrEqual(LIMIT_PX).catch((e) => { if (!MEASURE) throw e })
  await expect.poll(async () => (await read(page, scope, view)).soon, { timeout: 30_000 }).toBe(0).catch((e) => { if (!MEASURE) throw e })
  await framesDrawn(page, 30)
  const now = await read(page, scope, view, was.id)
  return { now, diff: now.offset === null ? null : Math.round(Math.abs(now.offset - was.offset!) * 10) / 10 }
}

/** How he leaves the list and comes back, on each surface and layout; the words say what was pressed. */
async function leaveAndBack(page: Page, scope: Scope, walk: Walk, phone: boolean): Promise<string> {
  const list = page.locator(scope.root)
  if (walk === 'reload') {
    await page.reload()
    await expect(list).toBeVisible({ timeout: 60_000 })
    return 'page reload'
  }
  if (walk === 'page' && phone) {
    // A phone's layout has no side bar: the browser's own Back and Forward.
    await page.goBack()
    await expect(list).toHaveCount(0, { timeout: 15_000 })
    await page.goForward()
    await expect(list).toBeVisible({ timeout: 30_000 })
    return 'browser Back, then Forward'
  }
  if (scope.name === 'rail') {
    if (walk === 'page') {
      await page.locator('.sidebar-nav a[href="/"]').first().click()
      await expect(page.getByTestId('org-page')).toBeHidden({ timeout: 15_000 })
      await page.getByTestId('sidebar-org').click()
      await expect(list).toBeVisible({ timeout: 30_000 })
      return 'side bar: Home, then Org'
    }
    if (phone) {
      const rail = page.locator(RAIL)
      await rail.getByTestId('org-top-task').click()
      await expect(list).toHaveCount(0)
      await rail.getByTestId('org-top-threads').click()
      await expect(list).toBeVisible({ timeout: 30_000 })
      return 'the rail\'s Tasks tab, then Threads'
    }
    const detail = page.getByTestId('org-detail')
    await page.locator(`[data-testid="org-channel"][data-key="${rowKey(other!.project)}"]`).click()
    await expect(detail).toHaveAttribute('data-key', rowKey(other!.project))
    await expect(page.locator(`${RAIL} [data-testid="org-threads"]`)).toBeVisible({ timeout: 30_000 })
    await page.locator(`[data-testid="org-channel"][data-key="${rowKey(look!.project)}"]`).click()
    await expect(detail).toHaveAttribute('data-key', rowKey(look!.project))
    await expect(list).toBeVisible({ timeout: 30_000 })
    return 'another node in the Org list, then this one'
  }
  if (walk === 'page') {
    await page.locator('.sidebar-nav a[href^="/calendar"]').first().click()
    await expect(page).toHaveURL(/\/calendar/)
    await expect(list).toBeHidden({ timeout: 15_000 })
    await page.locator('.sidebar-nav a[href="/"]').first().click()
    await expect(list).toBeVisible({ timeout: 30_000 })
    return 'side bar: Calendar, then Home'
  }
  // Another task's session in the same column, then this one again.
  await page.locator('.todo-panel-item', { hasText: aside.title }).first().click()
  await expect(page.locator(panelOf(aside.sid))).toBeVisible({ timeout: 30_000 })
  await expect(list).toHaveCount(0, { timeout: 15_000 })
  await page.locator('.todo-panel-item', { hasText: pane.title }).first().click()
  await expect(page.locator(panelOf(pane.sid))).toBeVisible({ timeout: 30_000 })
  await expect(list).toBeVisible({ timeout: 30_000 })
  return 'another task in the task list, then this one'
}

/** Every view and every way out and back on one list. */
async function walkAll(page: Page, scope: Scope, size: { width: number; height: number }, phone: boolean): Promise<void> {
  const where = `${size.width}x${size.height}`
  for (const view of VIEWS) {
    for (const walk of WALKS) {
      const blank = { surface: scope.name, size: where, view, walk, how: '', card: null, before: null, after: null, diff: null, scrollBefore: -1, scrollAfter: -1, viewAfter: '' }
      // The pane on a phone: another task is picked in the task list, which a phone draws on another screen.
      if (phone && scope.name === 'pane' && walk === 'other') { record({ ...blank, note: 'not walked: a phone shows the task list on another screen' }); continue }
      try {
        await pick(page, scope, view)
        if (!(await toMiddle(page, scope, view))) { record({ ...blank, note: 'not walked: this view is shorter than its box here' }); continue }
        const was = await read(page, scope, view)
        expect(was.id, 'a row is read at the top of the view').not.toBeNull()
        expect(was.top, 'the list is scrolled').toBeGreaterThan(100)
        const how = await leaveAndBack(page, scope, walk, phone)
        const { now, diff } = await back(page, scope, view, was)
        record({ ...blank, how, card: was.id, before: was.offset, after: now.offset, diff, scrollBefore: was.top, scrollAfter: now.top, viewAfter: now.view, note: diff === null ? 'the row he read is not drawn' : '' })
        if (!MEASURE) {
          expect(now.view, `${scope.name} ${where} ${view} ${walk}: the view he had`).toBe(view)
          expect(diff, `${scope.name} ${where} ${view} ${walk}: the row he read is back where it stood`).not.toBeNull()
          expect(diff!, `${scope.name} ${where} ${view} ${walk}: the row he read is back where it stood`).toBeLessThanOrEqual(LIMIT_PX)
        }
      } catch (e) {
        if (!MEASURE) throw e
        record({ ...blank, note: `walk failed: ${String(e instanceof Error ? e.message : e).split('\n')[0]!.slice(0, 160)}` })
      }
    }
  }
}

/** The task's Threads pane beside its chat, open. */
async function openPane(page: Page, v: typeof WIDE, phone: boolean): Promise<Scope> {
  await preparePage(page, phone ? { width: 1256, height: 775, theme: v.theme } : v, ALL_FLAGS)
  await seedColumns(page, [pane.sid])
  await loadHome(page)
  const chip = page.locator(panelOf(pane.sid)).getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  const scope = paneScope(pane.sid)
  await expect(page.locator(`${scope.root} [data-testid="org-thread"]:not([data-copy])`).first()).toBeVisible({ timeout: 30_000 })
  if (phone) await page.setViewportSize({ width: v.width, height: v.height })
  await framesDrawn(page, 12)
  return scope
}

test('the Org page\'s Threads of a node, 1440 x 900: every view is back at the row he read after another page, another node and a reload', async ({ page }) => {
  await openLook(page, look!, WIDE)
  await expect(page.locator(`${railScope.root} [data-thread-id="${T.pond}"]`).first()).toBeVisible()
  await walkAll(page, railScope, WIDE, false)
})

test('the Org page\'s Threads at 390 x 844', async ({ page }) => {
  await openLook(page, look!, PHONE, true)
  await walkAll(page, railScope, PHONE, true)
})

test('a task\'s Threads pane beside its chat, 1440 x 900: every view is back at the row he read after another page, another task and a reload', async ({ page }) => {
  const scope = await openPane(page, WIDE, false)
  await walkAll(page, scope, WIDE, false)
})

test('the pane at 390 x 844', async ({ page }) => {
  const scope = await openPane(page, PHONE, true)
  await walkAll(page, scope, PHONE, true)
})
