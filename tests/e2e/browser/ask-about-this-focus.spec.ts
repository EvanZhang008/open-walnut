/**
 * Playwright browser tests: clicking "Ask about this" (the selection pill's
 * "Quote in chat" since the pill grew more actions) must land the caret in the
 * session composer, so the user can start typing immediately.
 *
 * The 2026-08-13 report ("when I click this ask this, this doesn't auto put the
 * cursor to the input box… I want the cursor to change and I can directly start
 * typing") turned out to be TWO distinct failures, both reproduced here first:
 *
 *  1. CHAT COLUMN COLLAPSED — the composer is `display:none`, so ChatInput's
 *     focus() is silently swallowed by the browser, activeElement stays on
 *     <body>, and every keystroke after the click is LOST. Fix: handleSelectCode
 *     un-collapses the chat column, and ChatInput retries focus until the
 *     textarea is actually laid out (offsetParent non-null).
 *  2. FILE VIEW FULLSCREEN — focus/caret were technically correct, but the
 *     fullscreen shell is a fixed inset:0 overlay at z-index 10000 covering the
 *     composer, so the user saw an unchanged file and read it as "nothing
 *     happened". Fix: committing a selection leaves fullscreen.
 *
 * The assertion that matters in every case is the same one the user cares about:
 * type right after the click, and the characters land in the composer.
 *
 * Surface used: the Source tab (CodeMirror), which reports selections through
 * `onSelectText` → the shared SelectionAskPill. The markdown Preview tab is the
 * WYSIWYG editor and raises a bubble-menu "Ask" button instead of the pill, so
 * it is a different affordance and not what the report was about.
 */
import { test, expect, type Page, type Locator } from '@playwright/test'
import { pressBarTool } from './doc-bar-helpers'
import { goToSessionFolder } from './todo-panel-helpers'
import { openSessionFromTaskSearch } from './home-search-open'

const SESSION_ID = 'pw-vscode-session'
const TASK_ID = 'pw-task-vscode'

/**
 * Open the fixture session's panel from the homepage (real clicks, no page.goto). The row is
 * waited for as long as a loaded machine needs to draw the task list (home-search-open.ts:
 * 2026-12-16, all four tests here failed on a single 15 s wait while the page still loaded it).
 */
async function openSessionPanel(page: Page) {
  const panel = page.locator(`.session-panel[data-session-id="${SESSION_ID}"]`)
  await openSessionFromTaskSearch(page, SESSION_ID, TASK_ID, panel, { readyMs: 60_000 })
  await expect(panel).toBeVisible()
  return panel
}

async function openFiles(panel: Locator) {
  await panel.getByRole('button', { name: 'Files', exact: true }).click()
  const explorer = panel.locator('.session-file-explorer')
  await expect(explorer).toBeVisible({ timeout: 10_000 })
  await goToSessionFolder(explorer)
  return explorer
}

/** Open incident-report.md on its Source tab (CodeMirror, which raises the pill). */
async function openReportSource(explorer: Locator) {
  await explorer.locator('.sfe-name', { hasText: 'incident-report.md' }).click()
  await expect(explorer.locator('.fv-html-toolbar')).toBeVisible({ timeout: 10_000 })
  await pressBarTool(explorer.page(), explorer.locator('.fv-doc-bar'), 'Source')
  const editor = explorer.locator('.cm-content')
  await expect(editor).toBeVisible({ timeout: 10_000 })
  await expect(explorer.locator('.cm-line').first()).toContainText('Controller restart loop')
  return editor
}

/**
 * Drag-select a few lines inside `within` and click the pill's "Quote in chat".
 * A real mouse drag is required: the pill only appears on a genuine selection,
 * and its placement is derived from the pointer position at mouseup.
 *
 * In the Files tab the pill holds several actions (Comment, Ask here, Quote in
 * chat), so the button is named, never the pill's middle: "Ask about this" became
 * "Quote in chat" when Ask here joined it, and the middle of the pill became
 * "Ask here" once Comment led it (2026-11-01), which opens a card beside the
 * passage and leaves the composer alone.
 */
async function selectAndAsk(page: Page, within: Locator) {
  const lines = within.locator('.cm-line')
  const first = await lines.nth(2).boundingBox()
  const last = await lines.nth(5).boundingBox()
  if (!first || !last) throw new Error('editor lines have no box')
  await page.mouse.move(first.x + 10, first.y + 4)
  await page.mouse.down()
  await page.mouse.move(last.x + 180, last.y + 6, { steps: 14 })
  await page.mouse.up()
  const quote = page.getByTestId('file-ask-pill').getByTestId('file-ask-quote')
  await expect(quote).toBeVisible({ timeout: 5_000 })
  await quote.click()
}

/** The composer textarea of the given session panel. */
function composer(panel: Locator) {
  return panel.locator('textarea.chat-input-textarea')
}

/** The scrolling timeline element of the session panel. */
function timeline(panel: Locator) {
  return panel.locator('.session-history')
}

/** Distance from the bottom of the timeline, in px. */
async function distanceFromBottom(scroller: Locator): Promise<number> {
  return scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)
}

// The ceiling of a test whose first step may wait a minute for the task list (see openSessionPanel).
test.describe.configure({ timeout: 180_000 })

test.beforeEach(async ({ page, baseURL }) => {
  // Pin the Files tree EXPANDED before first render: the collapse pref key
  // syncs to the SHARED fixture server (ui-prefs), so a parallel run of
  // file-explorer-tree-collapse.spec.ts would otherwise boot this page with
  // no tree at all. A locally-written value wins the boot merge.
  await page.addInitScript(() => {
    try { localStorage.setItem('open-walnut-file-explorer-tree-collapsed', '0') } catch { /* off */ }
  })
  await page.setContent(`<a href="${baseURL}/">Open Walnut</a>`)
  await page.getByRole('link', { name: 'Open Walnut' }).click()
  await page.waitForLoadState('networkidle')
})

test('ask about this focuses the composer and typing lands in it', async ({ page }) => {
  const panel = await openSessionPanel(page)
  const explorer = await openFiles(panel)
  const editor = await openReportSource(explorer)

  await selectAndAsk(page, editor)

  const input = composer(panel)
  await expect(input).toBeFocused()
  await expect(input).toHaveValue(/^About incident-report\.md/)

  // THE user-facing contract: start typing immediately, no extra click.
  await page.keyboard.type('why is this happening?')
  await expect(input).toHaveValue(/why is this happening\?$/)
})

test('a collapsed chat column re-opens so the caret is not lost', async ({ page }) => {
  const panel = await openSessionPanel(page)
  const explorer = await openFiles(panel)
  const editor = await openReportSource(explorer)

  // Collapse the chat column — this is what made focus() a no-op and swallowed
  // every keystroke (the composer was display:none).
  await panel.locator('.session-chat-collapse-btn').click()
  await expect(panel.locator('.session-panel-split.is-chat-collapsed')).toHaveCount(1)

  await selectAndAsk(page, editor)

  // The panel must have re-opened the chat column on its own.
  await expect(panel.locator('.session-panel-split.is-chat-collapsed')).toHaveCount(0)
  const input = composer(panel)
  await expect(input).toBeVisible()
  await expect(input).toBeFocused()

  await page.keyboard.type('explain the restart loop')
  await expect(input).toHaveValue(/explain the restart loop$/)
})

test('fullscreen file view steps aside so the composer is visible', async ({ page }) => {
  const panel = await openSessionPanel(page)
  const explorer = await openFiles(panel)
  await openReportSource(explorer)

  // Fullscreen is a row of the file line's ⋯ menu since the file page redesign (862b0daea).
  await explorer.getByRole('button', { name: 'More file actions' }).click()
  await page.getByTestId('fv-more-menu').getByRole('menuitem', { name: 'Fullscreen' }).click()
  const fullscreenView = page.locator('.file-content-view.fv-fullscreen')
  await expect(fullscreenView).toHaveCount(1)

  await selectAndAsk(page, fullscreenView.locator('.cm-content'))

  // The overlay that covered the composer must be gone, not merely behind it.
  await expect(page.locator('.file-content-view.fv-fullscreen')).toHaveCount(0)
  const input = composer(panel)
  await expect(input).toBeVisible()
  await expect(input).toBeFocused()

  await page.keyboard.type('summarize this section')
  await expect(input).toHaveValue(/summarize this section$/)
})

test('the timeline jumps to the bottom, so the prefilled composer is in context', async ({ page }) => {
  const panel = await openSessionPanel(page)
  const scroller = timeline(panel)
  // The history arrives after the panel opens: read the slack once it has, or the skip
  // below fires on an empty timeline (it skipped every local run this way, 2026-11-02).
  const slack = () => scroller.evaluate((el) => el.scrollHeight - el.clientHeight)
  await expect.poll(slack, { timeout: 15_000 }).toBeGreaterThan(500).catch(() => undefined)
  const scrollable = await slack()
  test.skip(scrollable < 500, `fixture timeline is not scrollable enough (${scrollable}px of slack)`)

  const explorer = await openFiles(panel)
  const editor = await openReportSource(explorer)

  // Scroll up with a REAL wheel gesture, not `scrollTop = 0`. Only the wheel
  // makes the component's own scroll handler set isAtBottom=false; a scripted
  // scrollTop write is silently undone by the next follow-bottom pass, which
  // made an earlier version of this test pass without the fix (vacuously).
  const box = await scroller.boundingBox()
  if (!box) throw new Error('timeline has no box')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  for (let i = 0; i < 12; i++) {
    await page.mouse.wheel(0, -400)
    await page.waitForTimeout(60)
  }
  await expect.poll(() => distanceFromBottom(scroller)).toBeGreaterThan(500)

  await selectAndAsk(page, editor)

  // The prefill is useless if the conversation it refers to is off-screen.
  // Measured without the fix: still ~2900px up. With it: 0.
  await expect.poll(() => distanceFromBottom(scroller), { timeout: 5_000 }).toBeLessThan(30)
})
