/**
 * Playwright browser test: Model Switch UI (/model command).
 *
 * Tests the ModelPicker UI flow:
 *  1. /model command appears in session command palette with Control badge
 *  2. Selecting /model opens the ModelPicker drawer
 *  3. Model cards render correctly (7 fallback options including 1M variants)
 *  4. Selecting a model closes the picker
 *
 * Requires seed data in test-server.ts:
 *  - Task: pw-task-model-switch (in_progress, with session)
 *  - Session: pw-model-switch-session (seeded as running, reconciled to stopped)
 */
import { test, expect } from '@playwright/test'
import { presetPanelView } from './todo-panel-helpers'
import { REAL_PANEL } from './draft-helpers'
import { waitForBoardList } from './home-navigation-helpers'

/**
 * Opens the SessionPanel for the model-switch test task.
 *
 * Flow: home page → find the task row → plain click (a task with a session
 * opens the SessionPanel inline). Both panel axes are preset via localStorage:
 * the SECTION tab to 'all' (the panel defaults to Focus, which doesn't mount the
 * main task list) and the PROJECT chip to '' = All.
 */
async function openSessionPanel(page: import('@playwright/test').Page) {
  await presetPanelView(page)
  await page.goto('/')
  // The rows are read once the board list is in, never on network idle: the console draws in
  // slices after load and the network goes quiet between them (browser-networkidle-row-read-guard).
  await waitForBoardList(page)

  // Plain click on a task row with a session opens the SessionPanel inline.
  const taskItem = page.locator('.todo-panel-item', { hasText: 'Model switch test task' }).first()
  await expect(taskItem).toBeVisible({ timeout: 5000 })
  await taskItem.click()
  await page.waitForTimeout(500)

  // Verify the SessionPanel is open with its chat input.
  //
  // Scoped to the session COLUMN (`REAL_PANEL`): the home page's chat spot is the
  // Ask Walnut slot, which mounts a real `SessionPanel` of its own for the selected
  // ask, so a bare `.session-panel .chat-input-textarea` resolves to TWO elements
  // and every expect() below it dies of a strict-mode violation.
  const sessionPanelInput = page.locator(`${REAL_PANEL} .chat-input-textarea`)
  await expect(sessionPanelInput).toBeVisible({ timeout: 5000 })

  return sessionPanelInput
}

/**
 * The picker `/model` opens, where the user sees it. It anchors to the column's
 * composer model pill and is PORTALLED to <body> (`.model-picker-popout`, see
 * ModelPicker.tsx), so it is not inside `REAL_PANEL`. Only one picker is open at a
 * time; callers check that none was open before and exactly one after.
 */
function modelPickerPopout(page: import('@playwright/test').Page) {
  return page.locator('body > .model-picker.model-picker-popout')
}

/**
 * Types /m in the session chat input and selects the /model command from the palette.
 * Returns after the ModelPicker is visible.
 */
async function openModelPicker(page: import('@playwright/test').Page, input: import('@playwright/test').Locator) {
  // Type /m to trigger the command palette
  await input.focus()
  await input.fill('/m')
  await page.waitForTimeout(300)

  // Wait for command palette to appear (scoped to session panel)
  const palette = page.locator(`${REAL_PANEL} .command-palette`)
  await expect(palette).toBeVisible({ timeout: 3000 })

  // Find the /model palette item (use control class to avoid matching commands with "model" in description)
  const modelItem = palette.locator('.command-palette-item.command-palette-control', { hasText: 'model' })
  await expect(modelItem).toBeVisible({ timeout: 3000 })
  const modelPicker = modelPickerPopout(page)
  await expect(modelPicker).toHaveCount(0)
  // Use mousedown (CommandPalette uses onMouseDown, not onClick)
  await modelItem.dispatchEvent('mousedown')

  // Verify exactly one ModelPicker is open
  await expect(modelPicker).toBeVisible({ timeout: 3000 })
  await expect(modelPicker).toHaveCount(1)

  return modelPicker
}

// ── Tests ──

test.describe('Model Switch UI', () => {
  test('opens ModelPicker via /model command', async ({ page }) => {
    const input = await openSessionPanel(page)

    // Type /m to trigger the command palette
    await input.focus()
    await input.fill('/m')
    await page.waitForTimeout(300)

    // Command palette should appear (scoped to session panel)
    const palette = page.locator(`${REAL_PANEL} .command-palette`)
    await expect(palette).toBeVisible({ timeout: 3000 })

    // Verify /model entry exists with correct description (use control class to disambiguate)
    const modelItem = palette.locator('.command-palette-item.command-palette-control', { hasText: 'model' })
    await expect(modelItem).toBeVisible({ timeout: 3000 })
    // The description names no model list: what the picker offers comes from the engine's catalog.
    await expect(modelItem.locator('.command-palette-desc')).toHaveText('Switch model')

    // Verify Control badge on /model entry
    const controlBadge = modelItem.locator('.command-palette-source-control')
    await expect(controlBadge).toBeVisible()
    await expect(controlBadge).toHaveText('Control')

    // Click /model to open the picker
    const modelPicker = modelPickerPopout(page)
    await expect(modelPicker).toHaveCount(0)
    await modelItem.dispatchEvent('mousedown')

    // Exactly one ModelPicker should be visible
    await expect(modelPicker).toBeVisible({ timeout: 3000 })
    await expect(modelPicker).toHaveCount(1)

    // Input should be cleared (control command resets input)
    await expect(input).toHaveValue('')
  })

  test('renders model cards correctly', async ({ page }) => {
    const input = await openSessionPanel(page)
    const picker = await openModelPicker(page, input)

    // Fallback registry: 7 model rows (incl. 1M + Fable variants) in the
    // flat two-column list (design pick 2026-08-15: no cards, no per-row
    // Switch buttons — the row itself is the switch).
    // Catalog rows only: a model saved by an earlier test that is not in the
    // catalog shows as its own checked row (data-testid picker-out-of-catalog).
    const catalogRows = '.model-picker-col-models .model-picker-row:not([data-testid="picker-out-of-catalog"])'
    const options = picker.locator(catalogRows)
    await expect(options).toHaveCount(7)

    const names = picker.locator(`${catalogRows} .model-picker-row-name`)
    await expect(names.nth(0)).toHaveText('Haiku')
    await expect(names.nth(1)).toHaveText('Sonnet')
    await expect(names.nth(2)).toHaveText('Sonnet 1M')
    await expect(names.nth(3)).toHaveText('Fable')
    await expect(names.nth(4)).toHaveText('Fable 1M')
    await expect(names.nth(5)).toHaveText('Opus')
    await expect(names.nth(6)).toHaveText('Opus 1M')

    // The description rides the row tooltip now, not a visible line.
    await expect(names.nth(1)).toHaveText('Sonnet')
    const sonnetRow = picker.locator('.model-picker-col-models .model-picker-row', { hasText: 'Sonnet' }).first()
    await expect(sonnetRow).toHaveAttribute('title', /Balanced/)
  })

  test('selecting model closes picker', async ({ page, request }) => {
    // Saved on another model first: a click on the row already saved sends nothing
    // and leaves the picker open, so a run after this one found Sonnet saved.
    expect((await request.post('/api/sessions/pw-model-switch-session/model', { data: { model: 'haiku' } })).ok()).toBe(true)
    const input = await openSessionPanel(page)
    const picker = await openModelPicker(page, input)

    // Click the plain Sonnet row (exact name — 'Sonnet 1M' is a separate row)
    await picker.locator('.model-picker-col-models .model-picker-row')
      .filter({ has: page.locator('.model-picker-row-name', { hasText: /^Sonnet$/ }) }).click()

    // ModelPicker should close
    await expect(picker).toBeHidden({ timeout: 3000 })
  })

  test('shows Control badge styling on /model', async ({ page }) => {
    const input = await openSessionPanel(page)

    // Type /m to show the palette
    await input.focus()
    await input.fill('/m')
    await page.waitForTimeout(300)

    const palette = page.locator(`${REAL_PANEL} .command-palette`)
    await expect(palette).toBeVisible({ timeout: 3000 })

    // Find the /model item (use control class to disambiguate)
    const modelItem = palette.locator('.command-palette-item.command-palette-control', { hasText: 'model' })
    await expect(modelItem).toBeVisible()

    // Verify the Control badge element exists with correct class
    const badge = modelItem.locator('.command-palette-source-control')
    await expect(badge).toBeVisible()
    await expect(badge).toHaveText('Control')

    // Verify the badge has the source-specific class (command-palette-source-control)
    // which applies amber styling
    await expect(badge).toHaveClass(/command-palette-source-control/)
  })
})
