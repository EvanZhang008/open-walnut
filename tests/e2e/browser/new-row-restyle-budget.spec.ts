/**
 * A message that enters a chat has the engine style its row, and next to nothing that was there
 * before it.
 *
 * 2026-12-22, the heavy Home: one message's row entering a chat, 22 elements, had the engine style
 * 78 elements on Home and 93 with the chat in full screen, where it styles 27 now. The rest were
 * elements that were there before the row, styled again for two rules that had nothing to do with
 * a chat:
 *  - a rule whose subject names no element, with a `:has()` in it
 *    (`:where(:has(> .label[data-mark]))`): the engine tries it on every element, so every element
 *    is marked as one a `:has()` was asked of;
 *  - a `:has()` with a descendant argument on a box that holds a chat
 *    (`.column:has(.draft-panel)`): the engine tries the argument on everything under the box, and
 *    marks each element it tried.
 * An element that enters under a marked parent starts a walk up its marked ancestors, and each one
 * a `:has()` was asked of is styled again: the history, the panel, its column and every box above
 * them up to the root (the engine's invalidation tracking names each, "Affected by :has()"), and
 * then what the sheets hang on those. With the first rule's subject named and the second asking
 * the box's children only (`:has(> .draft-panel)`) the walk does not start, and the tracking names
 * the entering row alone. It was paid on every row that entered a chat.
 *
 * This is that guard, on the built page, by the work the engine does and not by the clock: Home at
 * the user's weight (four long working chats, heavy-page-fixture.ts, the production bundle), and
 * Chrome's own count of the elements the style recalc computed after something entered one chat's
 * history (new-row-style.ts), on Home and with that chat in full screen. Chromium only: WebKit
 * keeps no such count. Two things enter, each held to its own reading:
 *  - a message's row, the step a turn takes: a copy of the chat's last message row (22 elements
 *    here, a message with its words rendered) put right after it, where the chat draws its next
 *    row, before the key that scrolls to the bottom;
 *  - that key, the history's last child (3 elements), a copy of it appended at the history's end.
 *    No step of the app: it is what this spec entered at first, under the name of a row, and what
 *    each of the two rules alone was first read with (52 and 67 elements beside it with the first
 *    rule alone, 19 and 34 with the second alone, 1 now). Kept as the smallest thing that can
 *    enter there.
 *
 * What it catches is the class, whatever sheet the rule stands in: a rule that makes the engine
 * style what was already there when a row enters. tests/web/css-subject-keys.test.ts and
 * tests/web/css-crowd-tag-subjects.test.ts name such a rule of web/src by its text; this one also
 * sees a package's, and one whose text those readers do not know.
 *
 * The second test, in both engines, holds what the second rule now stands on: a column's own
 * draft, the one New task opens in Home's strip, is drawn right under its column, so the column
 * that asks its children finds it. A draft drawn deeper in a column is not the column's own and
 * is not matched, on purpose. One is drawn there today: the Drawing app's assistant in a session's
 * App pane (SessionPluginAppPane, DrawingAssistant, AskObjectDrawer). It is a plain chat, which
 * has no session header, so nothing of it read what the column says
 * (tests/web/pane-head-guard.test.ts holds that it is one).
 */
import { test, expect, type Page } from '@playwright/test'
import { serveProductionBundle } from './production-bundle'
import { isolateUiPrefs } from './todo-panel-helpers'
import { answerPanelCount, DRAFT_PANEL, loadHome, REAL_PANEL, seedColumns } from './draft-helpers'
import { HEAVY_HOME_SESSIONS, HEAVY_PIN_SESSIONS } from './heavy-page-fixture'
import { census, drawWholeChats } from './heavy-page'
import { insertClonedRows, insertMessageRow, traceSelectorStats } from './new-row-style'

test.use({ viewport: { width: 1600, height: 900 } })
test.setTimeout(300_000)

const COLUMNS = [...HEAVY_HOME_SESSIONS, HEAVY_PIN_SESSIONS[0]]
const PANEL = `.main-page-session-column .session-panel[data-session-id="${COLUMNS[0]}"]`

/**
 * What may enter, and the elements the engine may style beside its own. Each limit is the reading
 * plus one (2026-12-22, Chromium 145), and only goes down.
 *
 * Why one above the reading and not at it: builds that held either rule above read one more
 * element on some page loads (6 of 21 that day; on such a load at every step, for the row and for
 * the key alike, and with the same elements named by the engine's tracking), why was not found,
 * and a spec that holds a speed budget may not go red for a cause nobody knows. It did not show
 * once on the 40 page loads read of the build without the two rules. A rule that marks the
 * ancestors is far above either limit: beside a message's row 56 and 71 with the first rule above,
 * alone or with the second, and 22 and 37 as read with the second alone.
 */
const ENTERS = [
  // 27 styled for the row's 22, at every step read.
  { what: 'a message row', budget: 6, enter: (page: Page) => insertMessageRow(page, PANEL) },
  // 4 styled for the key's 3, at every step read.
  { what: 'the key that scrolls to the bottom', budget: 2, enter: (page: Page) => insertClonedRows(page, PANEL, 1, 1) },
] as const
/** Steps of each thing in each place. The first is not judged: it is the first of its kind the page sees enter that chat there. */
const STEPS = 6

interface Step { what: string; newElements: number; styled: number; recalcs: number }

/** The page holds still in size, each chat's window fully drawn. */
async function heldStill(page: Page): Promise<void> {
  await drawWholeChats(page)
  let last = -1
  await expect.poll(async () => { const n = (await census(page)).nodes; const still = n === last; last = n; return still }, { timeout: 120_000, intervals: [2_500] }).toBe(true)
}

test('a message that enters a chat has the engine style its row and next to nothing beside it, on Home and in full screen', async ({ page, browserName }) => {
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
  const read: Record<'Home' | 'full screen', Step[][]> = { 'Home': [], 'full screen': [] }
  for (const place of ['Home', 'full screen'] as const) {
    if (place === 'full screen') {
      await panel.locator('.session-panel-expand').click()
      await expect(panel).toHaveClass(/open-walnut-fullscreen/)
      await heldStill(page)
    }
    for (const { what, enter } of ENTERS) {
      const steps: Step[] = []
      for (let k = 0; k < STEPS; k++) {
        // A count needs no selector list: the trace costs the recalc next to nothing.
        const stop = await traceSelectorStats(page, undefined, undefined, false)
        const cost = await enter(page)
        const stats = await stop()
        expect(cost.rows, `${place}, ${what}, step ${k}: one thing entered`).toBe(1)
        steps.push({ what, newElements: cost.elements, styled: stats.elements, recalcs: stats.recalcs })
      }
      read[place].push(steps)
    }
  }
  const facts = { census: c, budgets: ENTERS.map((e) => [e.what, e.budget]), ...read }
  console.log('NEW-ROW-RESTYLE ' + JSON.stringify(facts))
  test.info().annotations.push({ type: 'new-row-restyle', description: JSON.stringify(facts) })
  // The fixture is at the user's weight, and the recalc read is the one that styled what entered.
  expect(c.panels, JSON.stringify(facts)).toBeGreaterThanOrEqual(COLUMNS.length)
  for (const place of ['Home', 'full screen'] as const) {
    for (const [i, { what, budget }] of ENTERS.entries()) {
      for (const [k, step] of read[place][i]!.entries()) {
        if (k === 0) continue
        expect(step.styled, `${place}, ${what}, step ${k}: the recalc styled what entered: ${JSON.stringify(facts)}`).toBeGreaterThanOrEqual(step.newElements)
        expect(step.styled - step.newElements, `${place}, ${what}, step ${k}: elements styled beside its own ${step.newElements} (budget ${budget}). A rule has the engine style what was already there when a row enters: a :has() it tries on every element (name the rule's subject), or a :has() that looks through a box holding a chat (ask its children, :has(> .x), or have the component mark the box). ${JSON.stringify(facts)}`).toBeLessThanOrEqual(budget)
      }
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
