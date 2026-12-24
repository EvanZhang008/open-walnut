/**
 * A task's Threads list keeps its place while the chats around it change (the places are kept by
 * thread-place-store.ts; the walks of another page, another task and a reload are in
 * thread-place-kept.spec.ts, what they share in thread-place-helpers.ts). The task is shown as its
 * Threads only, so its list stands in its chat's own column, beside the task list and the other chats
 * (a chat's Threads pane is a full screen sheet: no other chat shows beside it).
 *
 *   Two chats side by side at 1440 x 900 (Settings: 2 panels): he opens a third task from the task
 *   list. Whichever column the third chat takes, the list he read stands where it stood: on the page
 *   still (its column may move to the other side), or once he opens its task again.
 *   The same with a chat's Threads pane (a full screen sheet): he leaves the sheet, which closes the
 *   pane while its chat stays on the page, opens a third task, and opens the pane again by its Threads key.
 *   The browser's Back after another task was opened, with one chat on the page and with two. Off a
 *   phone Home keeps its chats in the tab and writes the address in place, so Back goes to the page
 *   before Home; the list is where he read it when its chat is on the page again.
 *   At 390 x 844 a chat is a layer over the task list and Back closes it, by design
 *   (usePhoneOverlayHistory): the list is where he read it when he opens the task again.
 *
 * PLACE_MEASURE=<file>: every walk is written there as one line and nothing fails. Never production.
 */
import { expect, test, type Page } from '@playwright/test'
import { setPanelMode } from './draft-helpers'
import { holdPanelCountLock } from './panel-count-lock'
import { framesDrawn } from './thread-close-motion-helpers'
import { ALL_FLAGS, MEASURE, PHONE, VIEWS, WIDE, back, blankRow, cleanPlaces, keptPlace, openOnly, openPane, openTask, panelOf, readAtMiddle, rowOf, scrollsSeen, seedPlaces, setFull, showPane, walked, watchScrolls, type Made, type Scope, type Seeded, type View } from './thread-place-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
let s: Seeded | undefined

test.setTimeout(20 * 60_000)
// A key that is not there fails its walk, never the whole test's time.
test.use({ actionTimeout: 20_000 })
// The panel count is one value the whole fixture shares: hold it while each test here runs.
holdPanelCountLock('test')

holdPanelCountLock('test')
test.beforeAll(async ({ request }) => {
  test.setTimeout(600_000)
  s = await seedPlaces(request, STAMP, { third: true, only: true })
})
test.afterAll(async ({ request }) => { await cleanPlaces(request, s) })

const onPage = (page: Page, t: Made): Promise<boolean> => page.locator(panelOf(t.sid)).isVisible()
/** The pane's scroll box marked, so the walk can say whether the same box is on the page afterwards. */
const markBox = (page: Page, scope: Scope): Promise<void> => page.locator(scope.box).evaluate((el) => { el.setAttribute('data-place-walk', '1') })
const sameBox = async (page: Page, scope: Scope): Promise<string> => ((await page.locator(`${scope.box}[data-place-walk]`).count()) ? 'the same list box' : 'a list box drawn again')

/** The list on the page again, however the walk left it: its task opened again when its chat went. */
async function paneBack(page: Page, scope: Scope): Promise<string> {
  const said: string[] = []
  if (!(await onPage(page, s!.pane))) { await openTask(page, s!.pane); said.push('its task opened again from the task list') }
  await expect(page.locator(scope.root)).toBeVisible({ timeout: 30_000 })
  said.push(await sameBox(page, scope))
  return said.join(', ')
}
/** The task's chat on the page, its list drawn. */
async function paneThere(page: Page, scope: Scope): Promise<void> {
  if (!(await onPage(page, s!.pane))) await openTask(page, s!.pane)
  await expect(page.locator(scope.root)).toBeVisible({ timeout: 30_000 })
}
/** How many chats stand side by side, as Settings sets it (the test server's own setting, gone with it). */
const panels = (page: Page, count: '1' | '2') => () => setPanelMode(page, count)

/** What the tab kept for the pane's list, beside a row that did not come back (the measuring mode only). */
const kept = async (page: Page, view: View, diff: number | null, list = `threads-only/${s!.pane.task}`): Promise<string> =>
  (MEASURE && (diff === null || diff > 1) ? `kept: ${await keptPlace(page, list, view)}; ${await scrollsSeen(page)}` : '')
/** The chat beside the one read is one of the two others: the one not on the page is the third task he opens. */
async function thirdTask(page: Page): Promise<Made> {
  const beside = (await onPage(page, s!.aside)) ? s!.aside : (await onPage(page, s!.third)) ? s!.third : null
  if (!beside) await openTask(page, s!.aside)
  return beside === s!.third ? s!.aside : s!.third
}

test('two chats side by side, 1440 x 900: a third task opened leaves the list at the row he read, in every view', async ({ page }) => {
  const scope = await openOnly(page, WIDE, [s!.pane, s!.aside], panels(page, '2'))
  for (const view of VIEWS) {
    const blank = blankRow('only', WIDE, view, 'two chats, a third task opened')
    await walked(page, scope, blank, async () => {
      // Two chats on the page before each walk: the pane's, and one of the two others.
      await paneThere(page, scope)
      const next = await thirdTask(page)
      const was = await readAtMiddle(page, scope, blank)
      if (!was) return null
      await markBox(page, scope)
    await watchScrolls(page, scope)
      await watchScrolls(page, scope)
      const chats = await page.locator('.main-page-session-column .session-panel[data-session-id]').count()
      await openTask(page, next)
      await framesDrawn(page, 20)
      const stayed = await onPage(page, s!.pane)
      const how = `${chats} chats on the page, a third task opened from the task list's search: the pane's chat ${stayed ? 'stayed' : 'gave its column to it'}; ${await paneBack(page, scope)}`
      const { now, diff } = await back(page, scope, view, was)
      return rowOf(blank, how, was, now, diff, await kept(page, view, diff))
    })
  }
})

test('two chats side by side, 1440 x 900: the Threads pane left for a third task and opened again is at the row he read, in every view', async ({ page }) => {
  const t = s!.sheet
  const scope = await openPane(page, WIDE, [t, s!.aside], ALL_FLAGS, panels(page, '2'))
  for (const view of VIEWS) {
    const blank = blankRow('pane', WIDE, view, 'two chats, the sheet left, a third task opened')
    await walked(page, scope, blank, async () => {
      if (!(await onPage(page, t))) await openTask(page, t)
      await showPane(page, t)
      const next = await thirdTask(page)
      const was = await readAtMiddle(page, scope, blank)
      if (!was) return null
      // The sheet covers the task list: left by its own key, which closes the pane and keeps the chat.
      const full = await setFull(page, t.sid, false)
      const chats = await page.locator('.main-page-session-column .session-panel[data-session-id]').count()
      await openTask(page, next)
      await framesDrawn(page, 20)
      const stayed = await onPage(page, t)
      if (!stayed) await openTask(page, t)
      const closed = await showPane(page, t)
      await watchScrolls(page, scope)
      const how = `${full ? 'the sheet left by its key, ' : ''}${chats} chats on the page, a third task opened from the task list's search: the pane's chat ${stayed ? 'stayed' : 'gave its column to it and was opened again'}${closed ? ', the pane opened again by its Threads key' : ''}`
      const { now, diff } = await back(page, scope, view, was)
      return rowOf(blank, how, was, now, diff, await kept(page, view, diff, `chat-pane/${t.task}`))
    })
  }
})

/** Another task opened, then the browser's Back: what Back did, and the list once its chat is on the page again. */
async function backWalk(page: Page, scope: Scope, view: View, walk: string, other: () => Promise<Made>): Promise<void> {
  const blank = blankRow('only', WIDE, view, walk)
  await walked(page, scope, blank, async () => {
    await paneThere(page, scope)
    const was = await readAtMiddle(page, scope, blank)
    if (!was) return null
    await markBox(page, scope)
    await watchScrolls(page, scope)
    const to = await other()
    await openTask(page, to)
    await framesDrawn(page, 20)
    const home = new URL(page.url()).origin
    const urlBefore = page.url()
    await page.goBack()
    await framesDrawn(page, 20).catch(() => {})
    const inWalnut = page.url().startsWith(home)
    let did = page.url() === urlBefore ? 'Back changed no address' : `Back went to ${inWalnut ? `Walnut's ${new URL(page.url()).pathname}` : 'a page outside Walnut'}`
    if (!inWalnut || new URL(page.url()).pathname !== '/') {
      // Home writes its chats into the address in place, so Back leaves Home for the page before it
      // (here Settings, where the walk set the panels): Forward is his way back.
      await page.goForward()
      await expect.poll(() => (page.url().startsWith(home) ? new URL(page.url()).pathname : '')).toBe('/')
      did += ', Forward came back to Home'
    }
    await expect(page.getByTestId('org-page')).toBeHidden()
    await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 60_000 })
    await framesDrawn(page, 20)
    did += (await onPage(page, s!.pane)) ? '; its chat is on the page' : '; its chat is not on the page'
    const how = `another task from the task list's search, then the browser's Back (${did}); ${await paneBack(page, scope)}`
    const { now, diff } = await back(page, scope, view, was)
    return rowOf(blank, how, was, now, diff, await kept(page, view, diff))
  })
}

test('the browser\'s Back after another task, one chat on the page, 1440 x 900: the list is at the row he read', async ({ page }) => {
  const scope = await openOnly(page, WIDE, [s!.pane], panels(page, '1'))
  for (const view of VIEWS) await backWalk(page, scope, view, 'another task, then Back (one chat)', async () => s!.aside)
})

test('the browser\'s Back after a third task, two chats on the page, 1440 x 900: the list is at the row he read', async ({ page }) => {
  const scope = await openOnly(page, WIDE, [s!.pane, s!.aside], panels(page, '2'))
  for (const view of VIEWS) {
    await backWalk(page, scope, view, 'a third task, then Back (two chats)', () => thirdTask(page))
  }
})

test('390 x 844: Back closes the chat, and the list is at the row he read when he opens the task again', async ({ page }) => {
  // Opened wide (the task list's search finds the task), then narrowed: the chat is a layer over the task list.
  const scope = await openOnly(page, { width: 1256, height: 775, theme: PHONE.theme }, [s!.pane])
  await page.setViewportSize({ width: PHONE.width, height: PHONE.height })
  await framesDrawn(page, 20)
  for (const view of VIEWS) {
    const blank = blankRow('only', PHONE, view, 'Back, then the task again')
    await walked(page, scope, blank, async () => {
      await expect(page.locator(scope.root)).toBeVisible({ timeout: 30_000 })
      const was = await readAtMiddle(page, scope, blank)
      if (!was) return null
      await page.goBack()
      // By design a phone's Back closes the chat's layer: the task list is what shows.
      await expect(page.locator(panelOf(s!.pane.sid))).toBeHidden({ timeout: 15_000 })
      await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 15_000 })
      // A phone's search is a layer of its own: the task's row there opens its chat.
      await page.locator('.todo-search-input').click()
      await page.keyboard.type(s!.pane.title, { delay: 10 })
      await page.locator('.phone-search-row').filter({ hasText: s!.pane.title }).first().click()
      await expect(page.locator(scope.root)).toBeVisible({ timeout: 30_000 })
      const { now, diff } = await back(page, scope, view, was)
      return rowOf(blank, 'the browser\'s Back (the chat closed, the task list shows), then the task found by the phone\'s search', was, now, diff, await kept(page, view, diff))
    })
  }
})
