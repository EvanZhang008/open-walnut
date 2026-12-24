/**
 * A search of a Threads list ends with the list where he read it (useThreadsViewSearch.ts,
 * threads-search-place.ts): scrolled to its middle with the wheel, words typed in the list's own
 * search field, the hits over the list, then Esc. The row he read stands where it stood before the
 * search, in every view (List, Tree, Time by thread and by conversation), on the Org page's Threads
 * of a node (beside its chat and at full width) and in a task's Threads pane, at 1440 x 900 (where
 * the field always shows and the hits' head line comes and goes with the hits), and at 390 x 844
 * (where the field opens from its key and closes again). Each way twice in a row, so the next search
 * starts from where the last one left the list: the pointer left on the field, moved over the hits
 * before Esc, moved back over the list before the words (the row under the pointer is the one the
 * list's keeper holds, useScrollAnchor.ts), and words that find one thread only.
 *
 * Walked with the cards' keys at their bottom off and on (threads_keys_below): on, the list is also
 * held in the window while what stands above its box comes and goes (useHeldInWindow.ts), and the
 * search's end must not put the list back a second time (2026-12-24, three measures: the list stood
 * 32 px lower after Esc, the height of the hits' head line).
 *
 * The search is the real one (no stubbed answer): the hits, or their empty state, cover the list
 * either way. What the walks share is in thread-place-helpers.ts.
 *
 * PLACE_MEASURE=<file>: every walk is written there as one line and nothing fails. Never production.
 */
import { expect, test, type Page } from '@playwright/test'
import { framesDrawn } from './thread-close-motion-helpers'
import { RAIL, openLead, preparePage } from './thread-leave-stay-helpers'
import { T } from './thread-look-helpers'
import { ALL_FLAGS, LIMIT_PX, MEASURE, PHONE, VIEWS, WIDE, back, blankRow, cleanPlaces, openPane, panelOf, railScope, read, readAtMiddle, record, rowOf, scrollsSeen, seedPlaces, walked, watchScrolls, type Scope, type Seeded, type View } from './thread-place-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const SEARCH_FLAGS = [...ALL_FLAGS, 'threads_search']
/** The cards' keys at their bottom: with it the list is held in the window as its box moves (useHeldInWindow.ts). */
const KEYS_BELOW = 'threads_keys_below'
const HOLDS = [{ name: 'the keys under each message', flags: [...SEARCH_FLAGS, KEYS_BELOW] }, { name: 'the keys as before', flags: SEARCH_FLAGS }] as const
const SEARCHED: readonly View[] = VIEWS
let s: Seeded | undefined

test.setTimeout(15 * 60_000)
test.use({ actionTimeout: 20_000 })

test.beforeAll(async ({ request }) => {
  test.setTimeout(600_000)
  s = await seedPlaces(request, STAMP)
})
test.afterAll(async ({ request }) => { await cleanPlaces(request, s) })

/** Where the list's box and the search's rows stand (px): beside a row that did not come back. */
const stood = (page: Page, scope: Scope, around: string): Promise<string> => page.evaluate(({ scope, around }) => {
  const box = document.querySelector<HTMLElement>(scope.box)
  const row = document.querySelector<HTMLElement>(`${around} [data-testid="threads-search-row"]`)
  const head = document.querySelector<HTMLElement>(`${around} [data-testid="threads-search-head"]`)
  const r = (n: number | undefined) => (n === undefined ? null : Math.round(n * 10) / 10)
  return JSON.stringify({ boxTop: r(box?.getBoundingClientRect().top), boxHeight: r(box?.clientHeight), scroll: r(box?.scrollTop), padTop: box ? getComputedStyle(box).paddingTop : null, row: r(row?.getBoundingClientRect().height), head: r(head?.getBoundingClientRect().height) })
}, { scope, around })

const WAYS = ['a search, then Esc', 'a search, the pointer over the hits, then Esc', 'a search with the pointer back on the list, then Esc', 'a search that finds one thread, then Esc'] as const

/** One search and its end on the list `scope` (drawn inside `around`), in each view, each way. */
async function searchWalks(page: Page, scope: Scope, around: string, keys: string, surface: string = scope.name): Promise<void> {
  const field = page.locator(around).getByRole('searchbox', { name: 'Search threads' })
  const layer = page.locator(around).getByTestId('threads-search-layer')
  for (const view of SEARCHED) {
    for (const way of WAYS) {
      const blank = blankRow(surface, WIDE, view, `${way}; ${keys}`)
      await walked(page, scope, blank, async () => {
        const was = await readAtMiddle(page, scope, blank)
        if (!was) return null
        const before = await stood(page, scope, around)
        await watchScrolls(page, scope)
        await field.click()
        // The pointer back where he reads, as he types: the row under it is the one the list's keeper holds.
        if (way === WAYS[2]) {
          const at = (await page.locator(scope.box).boundingBox())!
          await page.mouse.move(at.x + at.width / 2, at.y + Math.min(at.height, page.viewportSize()!.height - at.y) / 2, { steps: 4 })
        }
        await page.keyboard.type(way === WAYS[3] ? 'row 13' : 'sow', { delay: 40 })
        await expect(layer).toBeVisible({ timeout: 20_000 })
        if (way === WAYS[1]) {
          const at = (await page.locator(scope.box).boundingBox())!
          await page.mouse.move(at.x + at.width / 2, at.y + Math.min(at.height, page.viewportSize()!.height - at.y) / 2, { steps: 4 })
        }
        await framesDrawn(page, 20)
        const covered = await stood(page, scope, around)
        await page.keyboard.press('Escape')
        await expect(layer).toHaveCount(0, { timeout: 10_000 })
        await expect(field).toHaveValue('')
        const { now, diff } = await back(page, scope, view, was)
        const note = MEASURE ? `before ${before}; under the hits ${covered}; after ${await stood(page, scope, around)}; ${await scrollsSeen(page)}` : ''
        // The field left, as he would before reading on (Esc on the empty field).
        await page.keyboard.press('Escape')
        return rowOf(blank, 'words typed in the list\'s search field, the hits over the list, Esc', was, now, diff, note)
      })
    }
  }
}

for (const hold of HOLDS) {
  test(`the Org page's Threads of a node beside its chat, 1440 x 900, ${hold.name}: a search ended by Esc leaves the list at the row he read`, async ({ page }) => {
    await preparePage(page, WIDE, hold.flags)
    await openLead(page, s!.look.project, T.pond)
    await expect(page.locator(`${railScope.root} [data-testid="org-threads-view-time"]`)).toBeVisible({ timeout: 30_000 })
    await framesDrawn(page, 12)
    await searchWalks(page, railScope, RAIL, hold.name)
  })

  test(`the Org page's Threads of a node at full width, 1440 x 900, ${hold.name}: a search ended by Esc leaves the list at the row he read`, async ({ page }) => {
    await preparePage(page, WIDE, hold.flags)
    await openLead(page, s!.look.project, T.pond)
    await expect(page.locator(`${railScope.root} [data-testid="org-threads-view-time"]`)).toBeVisible({ timeout: 30_000 })
    await page.locator(`${RAIL} [data-testid="org-rail-fullscreen"]`).click()
    await expect(page.locator(`${RAIL} [data-testid="org-rail-fullscreen"]`)).toHaveAttribute('aria-pressed', 'true')
    await framesDrawn(page, 12)
    await searchWalks(page, railScope, RAIL, hold.name, 'rail, full width')
  })

  test(`a task's Threads pane beside its chat, 1440 x 900, ${hold.name}: a search ended by Esc leaves the list at the row he read`, async ({ page }) => {
    const scope = await openPane(page, WIDE, [s!.pane], hold.flags)
    await searchWalks(page, scope, panelOf(s!.pane.sid), hold.name)
  })
}

test('the Org page\'s Threads at 390 x 844, the keys under each message: the words cleared by Esc, then the field closed, leave the list at the row he read', async ({ page }) => {
  await preparePage(page, { width: 1256, height: 775, theme: PHONE.theme }, HOLDS[0].flags)
  await openLead(page, s!.look.project, T.pond)
  await expect(page.locator(`${railScope.root} [data-testid="org-threads-view-time"]`)).toBeVisible({ timeout: 30_000 })
  await page.setViewportSize({ width: PHONE.width, height: PHONE.height })
  await framesDrawn(page, 12)
  const rail = page.locator(RAIL)
  const field = rail.getByRole('searchbox', { name: 'Search threads' })
  const layer = rail.getByTestId('threads-search-layer')
  /** Where the list's box starts in the window (px). */
  const edge = () => page.locator(railScope.box).evaluate((el) => el.getBoundingClientRect().top)
  for (const view of SEARCHED) {
    const cleared = blankRow('rail', PHONE, view, 'a search from its key, the words cleared by Esc')
    const closed = blankRow('rail', PHONE, view, 'a search from its key, the words cleared, then the field closed by Esc')
    await walked(page, railScope, cleared, async () => {
      const was = await readAtMiddle(page, railScope, cleared)
      if (!was) return null
      const edgeWas = await edge()
      await watchScrolls(page, railScope)
      await rail.getByTestId('threads-search-key').click()
      await expect(field).toBeVisible()
      await field.click()
      await page.keyboard.type('sow', { delay: 40 })
      await expect(layer).toBeVisible({ timeout: 20_000 })
      await framesDrawn(page, 20)
      await page.keyboard.press('Escape')
      await expect(layer).toHaveCount(0, { timeout: 10_000 })
      await expect(field).toHaveValue('')
      // The field still stands where the list's bar stood, so the list's box stands lower: the row he
      // read is where it stood in the window (its place in the box moved by what the box did).
      await framesDrawn(page, 30)
      const open = await read(page, railScope, view, was.id)
      const off = open.offset === null ? null : Math.round(Math.abs(open.offset + (await edge()) - (was.offset! + edgeWas)) * 10) / 10
      record(rowOf(cleared, 'the search key, words typed, Esc', was, open, off, MEASURE ? await scrollsSeen(page) : ''))
      if (!MEASURE) expect(off, `${view}: the row he read stands where it stood in the window while the field is open`).toBeLessThanOrEqual(LIMIT_PX)
      await page.keyboard.press('Escape')
      await expect(field).toHaveCount(0)
      const { now, diff } = await back(page, railScope, view, was)
      return rowOf(closed, 'the search key, words typed, Esc, Esc', was, now, diff, MEASURE ? await scrollsSeen(page) : '')
    })
  }
})
