/**
 * A Threads list comes back where he read it (web/src/components/org/thread-cards-tree.tsx, its places
 * kept in thread-place-store.ts): the card at the top of his view stands where it stood, to the pixel,
 * after he looks at another page, at another task or node, and after a reload of the page.
 *
 * Walked on made-up threads (thread-look-helpers.ts) in both places a list is read: the Org page's
 * Threads of a node, and a task's Threads pane beside its chat. In each view (List, Tree, Time by
 * thread, Time by conversation) the list is scrolled to its middle with the wheel, the card at the top
 * of the view and its distance from the box's top are read, he leaves and comes back, and the same card
 * is read again; a task's pane is also closed and opened again by its Threads key, its chat staying. At 1440 x 900 and at 390 x 844 (a phone's layout has no side bar: there he leaves by
 * the browser's own Back and Forward, and by the rail's Tasks tab). A phone draws no Threads pane
 * beside a chat (its cards page one at a time over the chat), so the pane is walked wide only.
 *
 * Home stays on the page behind every other page (web/src/utils/home-away.ts): a look at another page
 * from a task's pane takes nothing off the page, and the list must stand as it stood all the same.
 *
 * What the walks share, and the measuring mode (PLACE_MEASURE), are in thread-place-helpers.ts; two
 * chats side by side and the browser's Back are walked in thread-place-kept-columns.spec.ts, a search
 * and its end in thread-place-kept-search.spec.ts.
 */
import { expect, test, type Page } from '@playwright/test'
import { loadHome, seedColumnsOnce } from './draft-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { RAIL, openLead, preparePage } from './thread-leave-stay-helpers'
import { T } from './thread-look-helpers'
import { ALL_FLAGS, PHONE, VIEWS, WIDE, back, blankRow, cleanPlaces, openPane, openTask, panelOf, paneScope, pressThreads, railScope, readAtMiddle, record, rowOf, scrollsSeen, seedPlaces, setFull, showPane, walked, watchScrolls, type Scope, type Seeded } from './thread-place-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
/** PLACE_ONLY=<surface>:<walk> (pane:other): only those walks, for one more look at a part of the table. */
const [ONLY_SURFACE, ONLY_WALK] = (process.env.PLACE_ONLY ?? '').split(':')
type Walk = 'page' | 'other' | 'reload' | 'again'
const WALKS: readonly Walk[] = ['page', 'other', 'reload', 'again']
const WALK_NAME: Record<Walk, string> = { page: 'another page', other: 'another task or node', reload: 'reload', again: 'closed and opened again' }

let s: Seeded | undefined

test.setTimeout(20 * 60_000)
// A key that is not there fails its walk, never the whole test's time.
test.use({ actionTimeout: 20_000 })

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`

test.beforeAll(async ({ request }) => {
  test.setTimeout(600_000)
  s = await seedPlaces(request, STAMP)
})
test.afterAll(async ({ request }) => { await cleanPlaces(request, s) })

/** How he leaves the list and comes back, on each surface and layout; the words say what was pressed. */
async function leaveAndBack(page: Page, scope: Scope, walk: Walk, phone: boolean): Promise<string> {
  const list = page.locator(scope.root)
  if (walk === 'reload') {
    await page.reload()
    await expect(list).toBeVisible({ timeout: 60_000 })
    return 'page reload'
  }
  if (walk === 'again') {
    // The pane closed by its Threads key and opened again: its chat stays, only the list leaves the page.
    await pressThreads(page, s!.pane)
    await expect(list).toHaveCount(0)
    await pressThreads(page, s!.pane)
    await expect(list).toBeVisible({ timeout: 30_000 })
    await watchScrolls(page, scope)
    return 'the pane closed by its Threads key, then opened again by it'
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
    await page.locator(`[data-testid="org-channel"][data-key="${rowKey(s!.other.project)}"]`).click()
    await expect(detail).toHaveAttribute('data-key', rowKey(s!.other.project))
    await expect(page.locator(`${RAIL} [data-testid="org-threads"]`)).toBeVisible({ timeout: 30_000 })
    await page.locator(`[data-testid="org-channel"][data-key="${rowKey(s!.look.project)}"]`).click()
    await expect(detail).toHaveAttribute('data-key', rowKey(s!.look.project))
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
  // The Threads of a chat are a full screen sheet over the task list: he leaves it (the pane closes
  // with it), finds another task's chat the way he finds one (the task list's search), then this one again.
  const full = await setFull(page, s!.pane.sid, false)
  await openTask(page, s!.aside)
  const left = (await list.count()) === 0
  await openTask(page, s!.pane)
  // The pane closed with its sheet or its chat: opened again by its key, as he would (full screen again).
  const closed = await showPane(page, s!.pane)
  await watchScrolls(page, scope)
  if (full) await setFull(page, s!.pane.sid, true)
  return `${full ? 'full screen left, ' : ''}another task from the task list's search, then this one (${left ? 'the pane left the page' : 'the pane stayed on the page'}${closed ? ', and was opened again by its Threads key' : ''})`
}

/** Every view and every way out and back on one list. */
async function walkAll(page: Page, scope: Scope, size: { width: number; height: number }, phone: boolean): Promise<void> {
  test.skip(!!ONLY_SURFACE && ONLY_SURFACE !== scope.name, 'PLACE_ONLY names another surface')
  for (const view of VIEWS) {
    for (const walk of WALKS) {
      if (ONLY_WALK && walk !== ONLY_WALK && !(ONLY_WALK === 'other' && walk === 'again')) continue
      // Only a chat's pane is closed and opened by a key of its header (the Org page's tabs are its 'another node' walk).
      if (walk === 'again' && scope.name !== 'pane') continue
      const blank = blankRow(scope.name, size, view, WALK_NAME[walk])
      await walked(page, scope, blank, async () => {
        const was = await readAtMiddle(page, scope, blank)
        if (!was) return null
        const how = await leaveAndBack(page, scope, walk, phone)
        const { now, diff } = await back(page, scope, view, was)
        // Measuring: who moved a list that did not come back (the writes since it was drawn again).
        return rowOf(blank, how, was, now, diff, diff === null || diff > 1 ? await scrollsSeen(page) : '')
      })
      // The next walk starts from the list's own page.
      if (scope.name === 'pane' && await page.getByTestId('org-page').isVisible().catch(() => false)) await page.locator('.sidebar-nav a[href="/"]').first().click().catch(() => {})
    }
  }
}

/** The lead's Threads on the Org page; a phone's width is opened wide (the side bar leads to the node), then narrowed. */
async function openRail(page: Page, v: typeof WIDE, phone: boolean): Promise<void> {
  await preparePage(page, phone ? { width: 1256, height: 775, theme: v.theme } : v, ALL_FLAGS)
  await openLead(page, s!.look.project, T.pond)
  await expect(page.locator(`${railScope.root} [data-testid="org-threads-view-time"]`)).toBeVisible({ timeout: 30_000 })
  if (phone) await page.setViewportSize({ width: v.width, height: v.height })
  await framesDrawn(page, 12)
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
  const scope = await openPane(page, WIDE, [s!.pane])
  await walkAll(page, scope, WIDE, false)
})

test('a phone draws no Threads pane beside a chat: its cards page one at a time, so there is no list to come back to', async ({ page }) => {
  await preparePage(page, { width: 1256, height: 775, theme: PHONE.theme }, ALL_FLAGS)
  await seedColumnsOnce(page, [s!.pane.sid])
  await loadHome(page)
  await expect(page.locator(panelOf(s!.pane.sid)).getByTestId('session-threads-chip')).toBeVisible({ timeout: 30_000 })
  await page.setViewportSize({ width: PHONE.width, height: PHONE.height })
  await expect(page.locator(paneScope(s!.pane.sid).root)).toBeHidden({ timeout: 15_000 })
  for (const view of VIEWS) for (const walk of WALKS) record({ ...blankRow('pane', PHONE, view, WALK_NAME[walk]), note: 'not walked: a phone draws no Threads pane beside a chat' })
})
