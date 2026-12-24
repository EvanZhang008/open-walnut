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
 * the browser's own Back and Forward, and by the rail's Tasks tab). A phone draws no Threads pane
 * beside a chat (its cards page one at a time over the chat), so the pane is walked wide only.
 *
 * Home stays on the page behind every other page (web/src/utils/home-away.ts): a look at another page
 * from a task's pane takes nothing off the page, and the list must stand as it stood all the same.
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
import { RAIL, openLead, preparePage } from './thread-leave-stay-helpers'
import { FLAGS, T, cleanLook, seedLook, type Look } from './thread-look-helpers'
import { removeTask, send } from './thread-reply-card-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const MEASURE = process.env.PLACE_MEASURE ?? ''
const LIMIT_PX = 1
/** PLACE_ONLY=<surface>:<walk> (pane:other): only those walks, for one more look at a part of the table. */
const [ONLY_SURFACE, ONLY_WALK] = (process.env.PLACE_ONLY ?? '').split(':')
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
// A key that is not there fails its walk, never the whole test's time.
test.use({ actionTimeout: 20_000 })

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
    // A layout that takes no wheel (a phone's): the box is scrolled as a finger's fling ends, by its own scroll.
    if (i === 3 && Math.abs((await read(page, scope, view)).top - at.top) < 1) await page.locator(scope.box).evaluate((el, to) => { el.scrollTop = to }, to)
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
  // A file that cannot be written loses no row: each one is in the run's own output above.
  if (MEASURE) { try { fs.mkdirSync(path.dirname(MEASURE), { recursive: true }); fs.appendFileSync(MEASURE, `${JSON.stringify(row)}\n`) } catch (e) { console.log(`[place] not written to ${MEASURE}: ${String(e).split('\n')[0]}`) } }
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
    // Home stays on the page behind the Org page (home-away.ts): the pane is moved out of view, not taken away.
    await page.getByTestId('sidebar-org').click()
    await expect(page.getByTestId('org-page')).toBeVisible({ timeout: 30_000 })
    await framesDrawn(page, 20)
    await page.locator('.sidebar-nav a[href="/"]').first().click()
    await expect(page.getByTestId('org-page')).toBeHidden({ timeout: 15_000 })
    await expect(list).toBeVisible({ timeout: 30_000 })
    return 'side bar: Org, then Home'
  }
  // A chat with its Threads open stands full screen over the task list: he leaves full screen first.
  const panel = page.locator(panelOf(pane.sid))
  const isFull = () => panel.evaluate((el) => el.classList.contains('open-walnut-fullscreen'))
  const full = await isFull()
  if (full) {
    await panel.locator('.session-panel-expand').click()
    await expect(panel).not.toHaveClass(/open-walnut-fullscreen/)
  }
  // Another task's session, found the way he finds it (the task list's search), then this one again.
  await openTask(page, aside)
  const left = (await list.count()) === 0
  await openTask(page, pane)
  // The pane closed with its chat: opened again by its chip, as he would.
  const chip = page.locator(panelOf(pane.sid)).getByTestId('session-threads-chip')
  const closed = (await chip.getAttribute('aria-pressed')) !== 'true'
  if (closed) await chip.click()
  await expect(list).toBeVisible({ timeout: 30_000 })
  // Full screen again, as he read it.
  if (full && !(await isFull())) {
    await page.locator(panelOf(pane.sid)).locator('.session-panel-expand').click()
    await expect(page.locator(panelOf(pane.sid))).toHaveClass(/open-walnut-fullscreen/)
  }
  return `${full ? 'full screen left, ' : ''}another task from the task list's search, then this one (${left ? 'the pane left the page' : 'the pane stayed on the page'}${closed ? ', and was opened again by its chip' : ''})`
}

/** A task's chat opened from the task list's search, by its title. */
async function openTask(page: Page, t: { task: string; sid: string; title: string }): Promise<void> {
  const search = page.locator('.todo-search-input')
  await search.click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.type(t.title, { delay: 10 })
  const row = page.locator(`.todo-panel-item[data-task-id="${t.task}"]`)
  await expect(row).toBeVisible({ timeout: 30_000 })
  await row.locator('.todo-item-title').click()
  await expect(page.locator(panelOf(t.sid))).toBeVisible({ timeout: 30_000 })
}

/** Every view and every way out and back on one list. */
async function walkAll(page: Page, scope: Scope, size: { width: number; height: number }, phone: boolean): Promise<void> {
  test.skip(!!ONLY_SURFACE && ONLY_SURFACE !== scope.name, 'PLACE_ONLY names another surface')
  const where = `${size.width}x${size.height}`
  for (const view of VIEWS) {
    for (const walk of WALKS) {
      if (ONLY_WALK && walk !== ONLY_WALK) continue
      const blank = { surface: scope.name, size: where, view, walk, how: '', card: null, before: null, after: null, diff: null, scrollBefore: -1, scrollAfter: -1, viewAfter: '' }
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
        // What the page showed as the walk failed, beside the rows.
        const shot = `${path.dirname(MEASURE)}/failed-${scope.name}-${where}-${view}-${walk}.png`
        await page.screenshot({ path: shot, timeout: 10_000 }).catch(() => {})
        const seen = await read(page, scope, view).catch(() => null)
        record({ ...blank, scrollBefore: seen?.top ?? -1, note: `walk failed: ${String(e instanceof Error ? e.message : e).replace(/\u001b\[[0-9;]*m/g, '').split('\n')[0]!.slice(0, 160)} (box range ${seen?.max ?? '?'})` })
        // The next walk starts from the list's own page.
        if (await page.getByTestId('org-page').isVisible().catch(() => false) && scope.name === 'pane') await page.locator('.sidebar-nav a[href="/"]').first().click().catch(() => {})
      }
    }
  }
}

/** The lead's Threads on the Org page; a phone's width is opened wide (the side bar leads to the node), then narrowed. */
async function openRail(page: Page, v: typeof WIDE, phone: boolean): Promise<void> {
  await preparePage(page, phone ? { width: 1256, height: 775, theme: v.theme } : v, ALL_FLAGS)
  await openLead(page, look!.project, T.pond)
  await expect(page.locator(`${railScope.root} [data-testid="org-threads-view-time"]`)).toBeVisible({ timeout: 30_000 })
  if (phone) await page.setViewportSize({ width: v.width, height: v.height })
  await framesDrawn(page, 12)
}

/** The task's Threads pane beside its chat, open. */
async function openPane(page: Page, v: typeof WIDE): Promise<Scope> {
  await preparePage(page, v, ALL_FLAGS)
  await seedColumns(page, [pane.sid])
  await loadHome(page)
  const chip = page.locator(panelOf(pane.sid)).getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  const scope = paneScope(pane.sid)
  await expect(page.locator(`${scope.root} [data-testid="org-thread"]:not([data-copy])`).first()).toBeVisible({ timeout: 30_000 })
  await framesDrawn(page, 12)
  return scope
}

test('the Org page\'s Threads of a node, 1440 x 900: every view is back at the row he read after another page, another node and a reload', async ({ page }) => {
  await openRail(page, WIDE, false)
  await walkAll(page, railScope, WIDE, false)
})

test('the Org page\'s Threads at 390 x 844', async ({ page }) => {
  await openRail(page, PHONE, true)
  await walkAll(page, railScope, PHONE, true)
})

test('a task\'s Threads pane beside its chat, 1440 x 900: every view is back at the row he read after another page, another task and a reload', async ({ page }) => {
  const scope = await openPane(page, WIDE)
  await walkAll(page, scope, WIDE, false)
})

test('a phone draws no Threads pane beside a chat: its cards page one at a time, so there is no list to come back to', async ({ page }) => {
  await preparePage(page, { width: 1256, height: 775, theme: PHONE.theme }, ALL_FLAGS)
  await seedColumns(page, [pane.sid])
  await loadHome(page)
  await expect(page.locator(panelOf(pane.sid)).getByTestId('session-threads-chip')).toBeVisible({ timeout: 30_000 })
  await page.setViewportSize({ width: PHONE.width, height: PHONE.height })
  await expect(page.locator(paneScope(pane.sid).root)).toBeHidden({ timeout: 15_000 })
  for (const view of VIEWS) for (const walk of WALKS) record({ surface: 'pane', size: `${PHONE.width}x${PHONE.height}`, view, walk, how: '', card: null, before: null, after: null, diff: null, scrollBefore: -1, scrollAfter: -1, viewAfter: '', note: 'not walked: a phone draws no Threads pane beside a chat' })
})
