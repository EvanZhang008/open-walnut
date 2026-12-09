/**
 * Playwright browser test: ModelPicker catalog-driven rendering.
 *
 * The picker's rows come from GET /api/sessions/:id/models — the session's TRUE
 * selectable catalog (CLI initialize response), falling back to the static
 * SESSION_MODELS registry when the CLI can't answer.
 *
 * Two regimes are covered:
 *  1. FALLBACK (real test server, mock CLI can't answer initialize):
 *     the 7 legacy alias rows render, Switch sends the alias id.
 *  2. CLI catalog (route intercepted with a fixed catalog): rows render from
 *     displayName, disabled rows are greyed with no Switch, the active row is
 *     matched via resolvedModel, an out-of-catalog live model yields a
 *     synthetic non-clickable "Active" row, and Switch POSTs the row's VALUE
 *     (full provider ID) — the load-bearing contract of the whole feature.
 *
 * Requires seed data in test-server.ts:
 *  - Task: pw-task-model-picker-<browser> (in_progress, with session)
 *  - Session: pw-model-picker-session-<browser> (seeded as running, reconciled to stopped)
 */
import { test, expect } from '@playwright/test'
import path from 'node:path'
import { presetPanelView } from './todo-panel-helpers'
import { REAL_PANEL } from './draft-helpers'
import { waitForBoardList } from './home-navigation-helpers'

const SCREENSHOT_DIR = '/tmp/test-and-verify'
// Its own session per browser (test-server.ts): other specs pick models on
// pw-model-switch-session at the same time, and a saved pick is shared state.
let SESSION_ID = 'pw-model-picker-session-chromium'
let TASK_TITLE = 'Model picker test task chromium'
// In file order, in one worker: two tests read back what they saved on the record.
test.describe.configure({ mode: 'default' })
test.beforeEach(async ({ request }, info) => {
  const browser = info.project.name.includes('webkit') ? 'webkit' : 'chromium'
  SESSION_ID = `pw-model-picker-session-${browser}`
  TASK_TITLE = `Model picker test task ${browser}`
  // Every test starts on the same saved model: a click on the row already saved
  // sends nothing, and a saved out-of-catalog pick adds a row, so what an earlier
  // run saved changed what the next one saw.
  expect((await request.post(`/api/sessions/${SESSION_ID}/model`, { data: { model: 'sonnet' } })).ok()).toBe(true)
})

/** Answer a model or effort switch without saving it: a test that checks only what
 *  the request carries must not change the saved settings the next test reads. */
async function answerSwitch(page: import('@playwright/test').Page, what: 'model' | 'effort') {
  await page.route((url) => url.pathname === `/api/sessions/${SESSION_ID}/${what}`, (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    const body = route.request().postDataJSON() as Record<string, string>
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ [what]: body[what], appliedLive: false }) })
  })
}

/** A CLI-shaped catalog (2.1.199 initialize response, trimmed) used by the
 *  interception tests: one default row, one enabled row, one disabled row. */
const CLI_CATALOG = {
  source: 'cli',
  live: true,
  fetchedAt: new Date(0).toISOString(),
  models: [
    { value: 'default', resolvedModel: 'global.anthropic.claude-fable-5', displayName: 'Default' },
    {
      value: 'global.anthropic.claude-fable-5',
      resolvedModel: 'global.anthropic.claude-fable-5',
      displayName: 'Fable', description: 'Fast & capable',
      supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
    },
    {
      value: 'global.anthropic.claude-opus-4-8[1m]',
      resolvedModel: 'global.anthropic.claude-opus-4-8[1m]',
      displayName: 'Opus (1M context)', description: 'Restricted example',
      disabled: true,
    },
  ],
}

const STRENGTH_CATALOG = {
  source: 'cli',
  live: true,
  fetchedAt: new Date(0).toISOString(),
  models: [
    {
      value: 'global.anthropic.claude-opus-5[1m]',
      resolvedModel: 'global.anthropic.claude-opus-5[1m]',
      displayName: 'Opus',
    },
    {
      value: 'default',
      resolvedModel: 'global.anthropic.claude-opus-5[1m]',
      displayName: 'Default',
    },
    {
      value: 'global.anthropic.claude-fable-5[1m]',
      resolvedModel: 'global.anthropic.claude-fable-5[1m]',
      displayName: 'Fable',
    },
    {
      value: 'global.anthropic.claude-sonnet-5',
      resolvedModel: 'global.anthropic.claude-sonnet-5',
      displayName: 'Sonnet',
    },
    {
      value: 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
      resolvedModel: 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
      displayName: 'Haiku',
    },
    {
      value: 'openai.gpt-5.6-sol',
      resolvedModel: 'openai.gpt-5.6-sol',
      displayName: 'GPT-5.6 Sol',
    },
  ],
}

async function openSessionPanel(page: import('@playwright/test').Page) {
  // The SECTION tab defaults to Focus, which doesn't mount the main task list.
  // Preset both axes to "All" before the first render.
  await presetPanelView(page)
  await page.goto('/')
  // The rows are read once the board list is in, never on network idle: the console draws in
  // slices after load and the network goes quiet between them, so idle came before the list was
  // even asked for, and the 5 s row check below ran out under load (2026-12-09).
  await waitForBoardList(page)

  // Plain click on a task row with a session opens the SessionPanel inline.
  const taskItem = page.locator('.todo-panel-item', { hasText: TASK_TITLE }).first()
  await expect(taskItem).toBeVisible({ timeout: 5000 })
  await taskItem.click()
  await page.waitForTimeout(500)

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
 * time; `openModelPicker` checks that none was open before and exactly one after.
 */
function modelPickerPopout(page: import('@playwright/test').Page) {
  return page.locator('body > .model-picker.model-picker-popout')
}

async function openModelPicker(page: import('@playwright/test').Page, input: import('@playwright/test').Locator, realClick = false) {
  await input.focus()
  await input.fill('/m')
  await page.waitForTimeout(300)

  const palette = page.locator(`${REAL_PANEL} .command-palette`)
  await expect(palette).toBeVisible({ timeout: 3000 })

  const modelItem = palette.locator('.command-palette-item.command-palette-control', { hasText: 'model' })
  await expect(modelItem).toBeVisible({ timeout: 3000 })
  const modelPicker = modelPickerPopout(page)
  await expect(modelPicker).toHaveCount(0)
  if (realClick) await modelItem.click()
  else await modelItem.dispatchEvent('mousedown')

  await expect(modelPicker).toBeVisible({ timeout: 3000 })
  await expect(modelPicker).toHaveCount(1)

  return modelPicker
}

/** Intercept the catalog route with a fixed CLI-shaped catalog. */
async function interceptCatalog(page: import('@playwright/test').Page, body: unknown) {
  await page.route(`**/api/sessions/${SESSION_ID}/models*`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }))
}

/** Intercept the live-settings pull so the "live" model is deterministic. */
async function interceptLiveSettings(
  page: import('@playwright/test').Page,
  appliedModel: string | null,
  appliedEffort: string | null = null,
  configuredEffort: string | null = null,
) {
  await page.route(`**/api/sessions/${SESSION_ID}/settings*`, (route) =>
    route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({
        live: appliedModel !== null,
        requested: { model: appliedModel ?? undefined },
        applied: appliedModel !== null ? { model: appliedModel, effort: appliedEffort, mode: null } : null,
        effective: configuredEffort !== null ? { effortLevel: configuredEffort } : null,
      }),
    }))
}

// ── Regime 1: FALLBACK (no interception — real server, CLI can't answer) ──

test.describe('ModelPicker fallback registry', () => {
  test('renders all 7 legacy rows including 1M variants', async ({ page }) => {
    const input = await openSessionPanel(page)
    const picker = await openModelPicker(page, input)

    const options = picker.locator('.model-picker-col-models .model-picker-row')
    await expect(options).toHaveCount(7)

    const names = picker.locator('.model-picker-col-models .model-picker-row-name')
    await expect(names.nth(0)).toHaveText('Haiku')
    await expect(names.nth(1)).toHaveText('Sonnet')
    await expect(names.nth(2)).toHaveText('Sonnet 1M')
    await expect(names.nth(3)).toHaveText('Fable')
    await expect(names.nth(4)).toHaveText('Fable 1M')
    await expect(names.nth(5)).toHaveText('Opus')
    await expect(names.nth(6)).toHaveText('Opus 1M')

    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'model-picker-fallback-7-options.png') })
  })

  // A 1M pick is stored as its CLI value ('sonnet[1m]'). The active-row match
  // used to strip '[1m]' first and check the plain 'Sonnet' row, so the user saw
  // the 200K model selected and picking it "again" really switched to 200K.
  // The tests below answer their switches without saving, so nothing else writes this pick.
  test('a 1M pick is the checked row after a reload', async ({ page }) => {
    const rowNamed = (picker: import('@playwright/test').Locator, name: string) =>
      picker.locator('.model-picker-col-models .model-picker-row')
        .filter({ has: page.locator('.model-picker-row-name', { hasText: new RegExp(`^${name}$`) }) })
    let input = await openSessionPanel(page)
    let picker = await openModelPicker(page, input)
    const [req] = await Promise.all([
      page.waitForRequest((r) => r.url().includes(`/api/sessions/${SESSION_ID}/model`) && r.method() === 'POST'),
      rowNamed(picker, 'Sonnet 1M').click(),
    ])
    expect(req.postDataJSON()).toEqual({ model: 'sonnet-1m' })
    expect((await req.response())?.ok()).toBe(true)
    await expect(picker).toBeHidden({ timeout: 3000 })

    // Cold: the server's record is the only memory of the pick.
    input = await openSessionPanel(page)
    picker = await openModelPicker(page, input)
    const active = picker.locator('.model-picker-col-models [aria-selected="true"] .model-picker-row-name')
    await expect(active).toHaveCount(1)
    await expect(active).toHaveText('Sonnet 1M')
    await picker.screenshot({ path: path.join(SCREENSHOT_DIR, 'model-picker-fallback-1m-checked.png') })
  })

  test('Switch in fallback mode sends the legacy alias id', async ({ page }) => {
    await answerSwitch(page, 'model')
    const input = await openSessionPanel(page)
    const picker = await openModelPicker(page, input)

    const [req] = await Promise.all([
      page.waitForRequest((r) => r.url().includes(`/api/sessions/${SESSION_ID}/model`) && r.method() === 'POST'),
      picker.locator('.model-picker-col-models .model-picker-row', { hasText: 'Haiku' }).click(),
    ])
    expect(req.postDataJSON()).toEqual({ model: 'haiku' })

    await expect(picker).toBeHidden({ timeout: 3000 })
  })

  test('Escape key closes the ModelPicker', async ({ page }) => {
    const input = await openSessionPanel(page)
    const picker = await openModelPicker(page, input)
    await expect(picker).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(picker).toBeHidden({ timeout: 3000 })
  })
})

// ── Regime 2: CLI catalog (route intercepted) ──

test.describe('ModelPicker CLI catalog', () => {
  test('sorts mixed provider models and effort from low to high', async ({ page }) => {
    await interceptCatalog(page, STRENGTH_CATALOG)
    // The live session reports a short canonical ID that does not match the
    // catalog's provider-prefixed Fable row by id: it runs that row (same name),
    // so no second "Fable 5 1M" of its own. The Default row names the same model
    // as the Opus row, and the list keeps one row per model (2026-11-06).
    await interceptLiveSettings(page, 'claude-fable-5[1m]', 'high')

    const input = await openSessionPanel(page)
    const picker = await openModelPicker(page, input)

    // Retried: the picker draws the static rows until the catalog fetch answers.
    await expect(picker.locator('.model-picker-col-models .model-picker-row-name')).toHaveText([
      'Haiku 4.5',
      'Sonnet 5',
      'Fable 5 1M',
      'GPT-5.6 Sol',
      'Opus 5 1M',
    ])
    await expect(picker.locator('.model-picker-col-models [aria-selected="true"] .model-picker-row-name')).toHaveText('Fable 5 1M')

    await expect(picker.locator('.model-picker-col-effort .model-picker-row-name')).toHaveText(['Low', 'Medium', 'High', 'X-High', 'Max'])

    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'model-picker-strength-order.png') })
  })

  test('renders catalog rows; disabled row greyed with no Switch; active via resolvedModel', async ({ page }) => {
    await interceptCatalog(page, CLI_CATALOG)
    // Live model = fable full ID → matches the SPECIFIC Fable row (not 'default',
    // which shares the same resolvedModel — tier-2 beats tier-3).
    await interceptLiveSettings(page, 'global.anthropic.claude-fable-5')

    const input = await openSessionPanel(page)
    const picker = await openModelPicker(page, input)

    const options = picker.locator('.model-picker-col-models .model-picker-row')
    await expect(options).toHaveCount(2)

    // Rows carry the version derived from the full provider ID (caa9e214). The
    // Default row resolves to Fable 5 too, and one model is one row.
    const names = picker.locator('.model-picker-col-models .model-picker-row-name')
    await expect(names.nth(0)).toHaveText('Fable 5')
    await expect(names.nth(1)).toHaveText('Opus 4.8 1M')

    // Active row = Fable (resolvedModel match on the non-default row): a Picked row, its name in
    // --accent-text, no checkmark. Scoped to the Model column: the Effort column marks its own.
    const active = picker.locator('.model-picker-col-models [aria-selected="true"]')
    await expect(active).toHaveCount(1)
    await expect(active.locator('.model-picker-row-name')).toHaveText('Fable 5')
    await expect(active).toHaveClass(/wn-pick-row/)
    const accentText = await page.evaluate(() => {
      const probe = document.createElement('span')
      probe.style.color = 'var(--accent-text)'
      document.body.appendChild(probe)
      const c = getComputedStyle(probe).color
      probe.remove()
      return c
    })
    const rowColor = (row: typeof active) => row.locator('.model-picker-row-name').evaluate((el) => getComputedStyle(el).color)
    expect(await rowColor(active), 'the pick is the name in --accent-text').toBe(accentText)
    expect(await rowColor(picker.locator('.model-picker-col-models [aria-selected="false"]').first())).not.toBe(accentText)
    await expect(page.locator('.model-picker-row-check')).toHaveCount(0)
    expect(await active.innerText()).not.toMatch(/[✓✔]/)

    // Disabled row: greyed and not clickable.
    const disabled = picker.locator('.model-picker-row-disabled')
    await expect(disabled).toHaveCount(1)
    await expect(disabled.locator('.model-picker-row-name')).toHaveText('Opus 4.8 1M')
    await expect(disabled).toBeDisabled()

    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'model-picker-cli-catalog.png') })
  })

  test('Switch sends the catalog row VALUE (full provider ID) verbatim', async ({ page }) => {
    await answerSwitch(page, 'model')
    await interceptCatalog(page, CLI_CATALOG)
    // Live = opus[1m] (the disabled row) so Fable is switchable.
    await interceptLiveSettings(page, 'global.anthropic.claude-opus-4-8[1m]')

    const input = await openSessionPanel(page)
    const picker = await openModelPicker(page, input)

    // Exact name (the Default row, which names Fable 5 too, folds into this one).
    const fableRow = picker.locator('.model-picker-col-models .model-picker-row')
      .filter({ has: page.locator('.model-picker-row-name', { hasText: /^Fable 5$/ }) })
    const [req] = await Promise.all([
      page.waitForRequest((r) => r.url().includes(`/api/sessions/${SESSION_ID}/model`) && r.method() === 'POST'),
      fableRow.click(),
    ])
    // THE load-bearing assertion: the body carries the value, never an alias.
    expect(req.postDataJSON()).toEqual({ model: 'global.anthropic.claude-fable-5' })
  })

  test('out-of-catalog live model renders a synthetic non-clickable Active row', async ({ page }) => {
    await interceptCatalog(page, CLI_CATALOG)
    // Live model that NO catalog row claims (e.g. org tightened the allowlist
    // mid-session): the picker must show it truthfully with no row selected.
    await interceptLiveSettings(page, 'us.anthropic.claude-sonnet-4-6[1m]')

    const input = await openSessionPanel(page)
    const picker = await openModelPicker(page, input)

    const synthetic = picker.locator('[data-testid="picker-out-of-catalog"]')
    await expect(synthetic).toBeVisible()
    await expect(synthetic).toHaveAttribute('title', /not in this session's selectable catalog/)
    // Named as every other row is, never the raw id ("sonnet-4-6 1M").
    await expect(synthetic.locator('.model-picker-row-name')).toHaveText('Sonnet 4.6 1M')

    // No CATALOG row is active — the synthetic row is the only active-styled one
    // in the Model column (the Effort column marks its own active row).
    const actives = picker.locator('.model-picker-col-models [aria-selected="true"]')
    await expect(actives).toHaveCount(1)
    await expect(actives).toHaveAttribute('data-testid', 'picker-out-of-catalog')

    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'model-picker-out-of-catalog.png') })
  })

  test('effort buttons follow the active row supportedEffortLevels', async ({ page }) => {
    // Catalog whose active row lacks xhigh/max — those two segments must disable.
    const catalog = JSON.parse(JSON.stringify(CLI_CATALOG)) as typeof CLI_CATALOG
    catalog.models[1] = {
      ...catalog.models[1],
      supportsEffort: true,
      supportedEffortLevels: ['low', 'medium', 'high'],
    }
    await interceptCatalog(page, catalog)
    await interceptLiveSettings(page, 'global.anthropic.claude-fable-5')

    const input = await openSessionPanel(page)
    const picker = await openModelPicker(page, input)

    const segs = picker.locator('.model-picker-col-effort .model-picker-row')
    await expect(segs).toHaveCount(5)
    await expect(segs.nth(0)).toBeEnabled()   // low
    await expect(segs.nth(1)).toBeEnabled()   // medium
    await expect(segs.nth(2)).toBeEnabled()   // high
    await expect(segs.nth(3)).toBeDisabled()  // xhigh — not in supportedEffortLevels
    await expect(segs.nth(4)).toBeDisabled()  // max   — not in supportedEffortLevels
  })

  test('GPT live capabilities enable all effort levels and use configured xhigh', async ({ page }) => {
    await answerSwitch(page, 'effort')
    const gptCatalog = {
      source: 'cli',
      live: true,
      fetchedAt: new Date(0).toISOString(),
      models: [{
        value: 'gpt-5.6-sol',
        resolvedModel: 'gpt-5.6-sol',
        displayName: 'GPT-5.6 Sol',
        description: 'OpenAI GPT-5.6 Sol via Bedrock Mantle',
        supportsEffort: true,
        supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
      }],
    }
    await interceptCatalog(page, gptCatalog)
    await interceptLiveSettings(page, 'gpt-5.6-sol', null, 'xhigh')

    const input = await openSessionPanel(page)
    const picker = await openModelPicker(page, input)

    await expect(picker.locator('.model-picker-col-models [aria-selected="true"] .model-picker-row-name')).toHaveText('GPT-5.6 Sol')
    // No effort applied on its own: the Details fold's live strip names the settings' one.
    await picker.getByTestId('picker-fold-details').click()
    await expect(picker.getByTestId('picker-fold-body-details').getByTestId('picker-live-strip')).toContainText('effort from settings xhigh')
    const segs = picker.locator('.model-picker-col-effort .model-picker-row')
    await expect(segs).toHaveCount(5)
    for (const seg of await segs.all()) await expect(seg).toBeEnabled()
    await expect(segs.nth(3)).toHaveAttribute('aria-selected', 'true')

    await page.screenshot({ path: '/tmp/walnut-effort/gpt-live-xhigh.png', fullPage: true })

    const [req] = await Promise.all([
      page.waitForRequest((r) => r.url().includes(`/api/sessions/${SESSION_ID}/effort`) && r.method() === 'POST'),
      segs.nth(0).click(),
    ])
    expect(req.postDataJSON()).toEqual({ effort: 'low' })
  })

  // Not live, the picker shows the SAVED settings (its fold bar and Details say so). A pick
  // on a stopped session lives only in the record, and the picker used to read
  // the model from the pill alone, so it checked nothing, or the old model.
  test('a saved out-of-catalog pick is the checked row while the session is not live', async ({ page }) => {
    await interceptCatalog(page, CLI_CATALOG)
    let input = await openSessionPanel(page)
    let picker = await openModelPicker(page, input)
    // An out-of-catalog id is saved the way the terminal's `/model <id>` or an
    // agent's op does it (the picker's own custom-id box was removed 2026-11-01).
    const res = await page.request.post(`/api/sessions/${SESSION_ID}/model`, { data: { model: 'global.anthropic.claude-mythos-1' } })
    expect(res.ok()).toBe(true)

    input = await openSessionPanel(page)
    picker = await openModelPicker(page, input)
    await expect(picker.getByTestId('picker-fold-status')).toHaveText('Session not running')
    await picker.getByTestId('picker-fold-details').click()
    await expect(picker.getByTestId('picker-live-strip')).toContainText('Not live — showing saved settings')
    const saved = picker.getByTestId('picker-out-of-catalog')
    await expect(saved).toHaveCount(1)
    await expect(saved.locator('.model-picker-row-name')).toHaveText('mythos-1')
    await expect(saved).toHaveAttribute('title', /^Saved model/)
    await expect(picker.locator('.model-picker-col-models [aria-selected="true"]')).toHaveCount(1)
  })

  // The popout has no header: no title, no "Current: …" line and no × (Escape or an outside
  // click closes it). The live model is named once, by its ticked row; the live strip in
  // Details says only what the rows do not.
  test('the live model is named once, by its ticked row', async ({ page }) => {
    await interceptCatalog(page, CLI_CATALOG)
    await interceptLiveSettings(page, 'global.anthropic.claude-fable-5')

    const input = await openSessionPanel(page)
    const picker = await openModelPicker(page, input)

    await expect(picker.locator('.model-picker-col-models [aria-selected="true"] .model-picker-row-name')).toHaveText('Fable 5')
    await expect(picker.locator('.model-picker-header, .model-picker-title, .model-picker-current, .model-picker-close')).toHaveCount(0)
    await expect(picker).not.toContainText('Current:')
    await expect(picker.getByTestId('picker-folds')).toBeVisible()
    await picker.getByTestId('picker-fold-details').click()
    const strip = picker.getByTestId('picker-live-strip')
    await expect(strip).toContainText('Live')
    await expect(strip).not.toContainText('Fable')

    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'model-picker-header-current.png') })
  })
})

// `/model` before the session record loads.
//
// Home now warms the recent-session records before a task is opened. Holding only
// the detail request no longer guarantees a cold panel: the pill can already mount
// from that list. Keep the original delayed-mount guard by excluding only this
// record from the warm list, and also cover the seeded path while detail is held.
// Unit level: tests/web/composer-model-pill-open-request.test.ts.

test.describe('ModelPicker requested before the session loads', () => {
  test.use({ viewport: { width: 1280, height: 720 } })

  test('/model picked while the record loads opens the picker once the pill mounts', async ({ page }) => {
    await page.route('**/api/sessions/recent*', async (route) => {
      const response = await route.fetch()
      const body = await response.json()
      await route.fulfill({ response, json: {
        ...body, sessions: body.sessions.filter((s: { claudeSessionId: string }) => s.claudeSessionId !== SESSION_ID),
      } })
    })
    // No cached record for this id: the pill must wait for the detail response.
    let release!: () => void
    let held = 0
    const gate = new Promise<void>((resolve) => { release = resolve })
    await page.route(`**/api/sessions/${SESSION_ID}`, async (route) => {
      held++
      await gate
      await route.continue()
    })

    try {
      await presetPanelView(page)
      const home = new URL('/', test.info().project.use.baseURL).href
      await page.setContent(`<a href="${home}">Open Walnut</a>`)
      await page.getByRole('link', { name: 'Open Walnut' }).click()
      await page.waitForLoadState('load') // the dev server holds load until the console's modules are in
      const taskItem = page.locator('.todo-panel-item', { hasText: TASK_TITLE }).first()
      await expect(taskItem).toBeVisible({ timeout: 15_000 })
      await taskItem.click()
      const input = page.locator(`${REAL_PANEL} .chat-input-textarea`)
      await expect(input).toBeVisible({ timeout: 10_000 })
      await expect.poll(() => held).toBeGreaterThan(0)
      await expect(page.locator(`${REAL_PANEL} .session-panel-badge`, { hasText: 'Loading' })).toBeVisible()
      const pill = page.locator(`${REAL_PANEL} [data-control-id="model"]`)
      await expect(pill).toHaveCount(0)

      await input.fill('/m')
      const palette = page.locator(`${REAL_PANEL} .command-palette`)
      const modelItem = palette.locator('.command-palette-item.command-palette-control', { hasText: 'model' })
      await expect(modelItem).toBeVisible({ timeout: 3000 })
      await modelItem.click()
      await expect(input).toHaveValue('')
      const picker = modelPickerPopout(page)
      await expect(picker).toHaveCount(0)

      release()
      await expect(pill).toHaveCount(1, { timeout: 10_000 })
      await expect(picker).toBeVisible({ timeout: 5000 })
      await expect(picker).toHaveCount(1)
      await expect(picker.locator('.model-picker-col-models .model-picker-row:not([data-testid="picker-out-of-catalog"])')).toHaveCount(7)
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'model-picker-cold-delayed.png'), scale: 'css' })

      // Served once: closed, it stays closed. A new command still opens it.
      await page.keyboard.press('Escape')
      await expect(picker).toHaveCount(0)
      await openModelPicker(page, input, true)
      await page.keyboard.press('Escape')
      await expect(picker).toHaveCount(0)
    } finally {
      release()
    }
  })

  test('/model opens from a seeded record before detail returns and is not replayed by the refresh', async ({ page }) => {
    let release!: () => void
    let held = 0
    const gate = new Promise<void>((resolve) => { release = resolve })
    await page.route(`**/api/sessions/${SESSION_ID}`, async (route) => {
      held++
      await gate
      await route.continue()
    })
    await answerSwitch(page, 'model')

    try {
      await presetPanelView(page)
      const recent = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/sessions/recent' && r.ok())
      const home = new URL('/', test.info().project.use.baseURL).href
      await page.setContent(`<a href="${home}">Open Walnut</a>`)
      await page.getByRole('link', { name: 'Open Walnut' }).click()
      await page.waitForLoadState('load') // the dev server holds load until the console's modules are in
      const body = await (await recent).json()
      expect(body.sessions.some((s: { claudeSessionId: string }) => s.claudeSessionId === SESSION_ID)).toBe(true)
      const taskItem = page.locator('.todo-panel-item', { hasText: TASK_TITLE }).first()
      await expect(taskItem).toBeVisible({ timeout: 15_000 })
      await taskItem.click()
      const input = page.locator(`${REAL_PANEL} .chat-input-textarea`)
      await expect(input).toBeVisible({ timeout: 10_000 })
      await expect.poll(() => held).toBeGreaterThan(0)
      const pill = page.locator(`${REAL_PANEL} [data-control-id="model"]`)
      await expect(pill).toHaveCount(1)
      await expect(page.locator(`${REAL_PANEL} .session-panel-badge`, { hasText: 'Loading' })).toHaveCount(0)
      const picker = await openModelPicker(page, input, true)
      await expect(input).toHaveValue('')
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'model-picker-seeded-held.png'), scale: 'css' })
      await page.keyboard.press('Escape')
      await expect(picker).toHaveCount(0)

      const refreshed = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/sessions/${SESSION_ID}` && r.ok())
      release()
      await (await refreshed).finished()
      await expect(pill).toHaveCount(1)
      await expect(picker).toHaveCount(0)
      await openModelPicker(page, input, true)
      const [request] = await Promise.all([
        page.waitForRequest((r) => new URL(r.url()).pathname === `/api/sessions/${SESSION_ID}/model` && r.method() === 'POST'),
        picker.locator('.model-picker-row', { has: page.locator('.model-picker-row-name', { hasText: /^Haiku$/ }) }).click(),
      ])
      expect(request.postDataJSON()).toEqual({ model: 'haiku' })
      await expect(picker).toHaveCount(0)
    } finally {
      release()
    }
  })
})
