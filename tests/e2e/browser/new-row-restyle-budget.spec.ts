/**
 * A row that enters a chat has the engine style that row, and nothing that was there before it.
 *
 * 2026-12-22, the heavy Home: one new row of 3 elements had the engine style 55 elements on Home
 * and 70 with the chat in full screen, where it styles 4 now. The rest were elements that were
 * there before the row, styled again for two rules that had nothing to do with a chat row:
 *  - a rule whose subject names no element, with a `:has()` in it
 *    (`:where(:has(> .label[data-mark]))`): the engine tries it on every element, so every element
 *    is marked as one a `:has()` was asked of;
 *  - a `:has()` with a descendant argument on a box that holds a chat
 *    (`.column:has(.draft-panel)`): the engine tries the argument on everything under the box, and
 *    marks each element it tried.
 * An element that enters under a marked parent starts a walk up its marked ancestors, and each one
 * a `:has()` was asked of is styled again. With the first rule's subject named and the second
 * asking the box's children only (`:has(> .draft-panel)`) the walk does not start. In a long chat
 * it was paid on every row a turn streams.
 *
 * This is that guard, on the built page, by the work the engine does and not by the clock: Home at
 * the user's weight (four long working chats, heavy-page-fixture.ts, the production bundle), a copy
 * of one chat's last row put into its history (new-row-style.ts), and Chrome's own count of the
 * elements the style recalc that follows computed, on Home and with that chat in full screen.
 * Chromium only: WebKit keeps no such count.
 *
 * What it catches is the class, whatever sheet the rule stands in: a rule that makes the engine
 * style what was already there when a row enters. tests/web/css-subject-keys.test.ts and
 * tests/web/css-crowd-tag-subjects.test.ts name such a rule of web/src by its text; this one also
 * sees a package's, and one whose text those readers do not know.
 *
 * The second test, in both engines, holds what the second rule now stands on: a draft's panel is
 * drawn right under its column of Home, so the column that asks its children finds it. A panel
 * drawn one element deeper would lose the two rows of its header beside other columns.
 */
import { test, expect, type Page } from '@playwright/test'
import { serveProductionBundle } from './production-bundle'
import { isolateUiPrefs } from './todo-panel-helpers'
import { answerPanelCount, DRAFT_PANEL, loadHome, REAL_PANEL, seedColumns } from './draft-helpers'
import { HEAVY_HOME_SESSIONS, HEAVY_PIN_SESSIONS } from './heavy-page-fixture'
import { census } from './heavy-page'
import { insertClonedRows, traceSelectorStats } from './new-row-style'

test.use({ viewport: { width: 1600, height: 900 } })
test.setTimeout(300_000)

const COLUMNS = [...HEAVY_HOME_SESSIONS, HEAVY_PIN_SESSIONS[0]]
const PANEL = `.main-page-session-column .session-panel[data-session-id="${COLUMNS[0]}"]`

/**
 * Elements the engine may style beside the new row's own when one row enters: 1 (read 2026-12-22,
 * Chromium 145, on Home and in full screen: 4 styled for a row of 3). It only goes down. A rule
 * that marks the row's ancestors has them styled again on top (51 and 66 more with the two above).
 */
const BEYOND_THE_ROW_BUDGET = 1
/** Steps in each place. The first is not judged: it is the first row the page sees enter that chat there. */
const STEPS = 6

interface Step { newElements: number; styled: number; recalcs: number }

/** The page holds still in size: each chat's window is fully drawn (it grows a step a frame). */
async function heldStill(page: Page): Promise<void> {
  let last = -1
  await expect.poll(async () => { const n = (await census(page)).nodes; const still = n === last; last = n; return still }, { timeout: 120_000, intervals: [2_500] }).toBe(true)
}

test('one row that enters a chat has the engine style the row and one element more, on Home and in full screen', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'the count of styled elements is Chrome\'s trace')
  await serveProductionBundle(page)
  await isolateUiPrefs(page)
  await answerPanelCount(page, '4')
  await seedColumns(page, COLUMNS)
  await loadHome(page)
  await expect(page.locator(`${REAL_PANEL} .markdown-body`).first()).toBeVisible({ timeout: 60_000 })
  await expect(page.locator(REAL_PANEL)).toHaveCount(COLUMNS.length, { timeout: 60_000 })
  await heldStill(page)
  const c = await census(page)
  const panel = page.locator(PANEL)
  const read: Record<'Home' | 'full screen', Step[]> = { 'Home': [], 'full screen': [] }
  for (const place of ['Home', 'full screen'] as const) {
    if (place === 'full screen') {
      await panel.locator('.session-panel-expand').click()
      await expect(panel).toHaveClass(/open-walnut-fullscreen/)
      await heldStill(page)
    }
    for (let k = 0; k < STEPS; k++) {
      // A count needs no selector list: the trace costs the recalc next to nothing.
      const stop = await traceSelectorStats(page, undefined, undefined, false)
      const cost = await insertClonedRows(page, PANEL, 1, 1)
      const stats = await stop()
      expect(cost.rows, `${place}, step ${k}: one row entered`).toBe(1)
      read[place].push({ newElements: cost.elements, styled: stats.elements, recalcs: stats.recalcs })
    }
  }
  const facts = { census: c, budget: BEYOND_THE_ROW_BUDGET, ...read }
  console.log('NEW-ROW-RESTYLE ' + JSON.stringify(facts))
  test.info().annotations.push({ type: 'new-row-restyle', description: JSON.stringify(facts) })
  // The fixture is at the user's weight, and the recalc read is the one that styled the new row.
  expect(c.panels, JSON.stringify(facts)).toBeGreaterThanOrEqual(COLUMNS.length)
  for (const place of ['Home', 'full screen'] as const) {
    for (const [k, step] of read[place].entries()) {
      if (k === 0) continue
      expect(step.styled, `${place}, step ${k}: the recalc styled the new row: ${JSON.stringify(facts)}`).toBeGreaterThanOrEqual(step.newElements)
      expect(step.styled - step.newElements, `${place}, step ${k}: elements styled beside the new row's own ${step.newElements} (budget ${BEYOND_THE_ROW_BUDGET}). A rule has the engine style what was already there when a row enters: a :has() it tries on every element (name the rule's subject), or a :has() that looks through a box holding a chat (ask its children, :has(> .x), or have the component mark the box). ${JSON.stringify(facts)}`).toBeLessThanOrEqual(BEYOND_THE_ROW_BUDGET)
    }
  }
})

test('a draft beside other session columns stands right under its column, where the rule for its two-row header asks', async ({ page }) => {
  await serveProductionBundle(page)
  await isolateUiPrefs(page)
  await answerPanelCount(page, '4')
  await seedColumns(page, ['pw-normal-session', 'pw-plan-session-completed'])
  await loadHome(page)
  await expect(page.locator(REAL_PANEL)).toHaveCount(2, { timeout: 30_000 })
  await page.locator('.new-launcher-btn').click()
  await expect(page.locator(DRAFT_PANEL)).toHaveCount(1, { timeout: 30_000 })
  const read = await page.evaluate(() => {
    const drafts = [...document.querySelectorAll('.main-page-session-column .draft-session-panel')]
    const column = drafts[0]?.closest('.main-page-session-column') ?? null
    const toolRow = drafts[0]?.querySelector('.session-panel-header > .draft-header-tool-row') ?? null
    return {
      columns: document.querySelectorAll('.main-page-session-column').length,
      drafts: drafts.length,
      // A draft's panel under a column that is not that column's child: the column's rule does not find it.
      deeper: drafts.filter((d) => !d.parentElement?.matches('.main-page-session-column')).length,
      // What the column says to the draft's header when other columns stand beside it (styles/walnut-agent.css).
      saidByColumn: column ? getComputedStyle(column).getPropertyValue('--draft-tool-row').trim() : null,
      toolRow: toolRow ? getComputedStyle(toolRow).display : null,
    }
  })
  console.log('DRAFT-UNDER-COLUMN ' + JSON.stringify(read))
  expect(read.columns, JSON.stringify(read)).toBeGreaterThanOrEqual(3)
  expect(read.drafts, JSON.stringify(read)).toBe(1)
  expect(read.deeper, `a draft's panel is its column's child: ${JSON.stringify(read)}`).toBe(0)
  expect({ saidByColumn: read.saidByColumn, toolRow: read.toolRow }, `the column finds its draft and gives its header the tool row: ${JSON.stringify(read)}`).toEqual({ saidByColumn: 'flex', toolRow: 'flex' })
})
