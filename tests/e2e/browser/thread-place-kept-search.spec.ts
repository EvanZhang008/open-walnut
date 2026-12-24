/**
 * A search of a Threads list ends with the list where he read it (useThreadsViewSearch.ts,
 * threads-search-place.ts): scrolled to its middle with the wheel, words typed in the list's own
 * search field, the hits over the list, then Esc. The row he read stands where it stood before the
 * search, in the List and in Time by thread, on the Org page's Threads of a node and in a task's
 * Threads pane, at 1440 x 900 (where the field always shows and the hits' head line comes and goes
 * with the hits). Twice in a row, so the second search starts from where the first one left the list:
 * once with the pointer left on the field, once with it moved over the hits before Esc (the row under
 * the pointer is the one the list's keeper holds, useScrollAnchor.ts).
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
import { ALL_FLAGS, MEASURE, WIDE, back, blankRow, cleanPlaces, openPane, panelOf, railScope, readAtMiddle, rowOf, scrollsSeen, seedPlaces, walked, watchScrolls, type Scope, type Seeded, type View } from './thread-place-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const SEARCH_FLAGS = [...ALL_FLAGS, 'threads_search']
const SEARCHED: readonly View[] = ['list', 'time-thread']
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

const WAYS = ['a search, then Esc', 'a search, the pointer over the hits, then Esc'] as const

/** One search and its end on the list `scope` (drawn inside `around`), in each view, each way. */
async function searchWalks(page: Page, scope: Scope, around: string): Promise<void> {
  const field = page.locator(around).getByRole('searchbox', { name: 'Search threads' })
  const layer = page.locator(around).getByTestId('threads-search-layer')
  for (const view of SEARCHED) {
    for (const way of WAYS) {
      const blank = blankRow(scope.name, WIDE, view, way)
      await walked(page, scope, blank, async () => {
        const was = await readAtMiddle(page, scope, blank)
        if (!was) return null
        const before = await stood(page, scope, around)
        await watchScrolls(page, scope)
        await field.click()
        await page.keyboard.type('sow', { delay: 40 })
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

test('the Org page\'s Threads of a node, 1440 x 900: a search ended by Esc leaves the list at the row he read', async ({ page }) => {
  await preparePage(page, WIDE, SEARCH_FLAGS)
  await openLead(page, s!.look.project, T.pond)
  await expect(page.locator(`${railScope.root} [data-testid="org-threads-view-time"]`)).toBeVisible({ timeout: 30_000 })
  await framesDrawn(page, 12)
  await searchWalks(page, railScope, RAIL)
})

test('a task\'s Threads pane beside its chat, 1440 x 900: a search ended by Esc leaves the list at the row he read', async ({ page }) => {
  const scope = await openPane(page, WIDE, [s!.pane], SEARCH_FLAGS)
  await searchWalks(page, scope, panelOf(s!.pane.sid))
})
