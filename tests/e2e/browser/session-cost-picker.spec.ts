/**
 * The model picker's session cost (SessionCostBlock in the picker's Cost fold), opened
 * the way the user opens it: the composer's `/model` control on a real session column,
 * then the "Cost $X" toggle under the Model | Effort columns.
 *
 * The first two tests answer GET /api/sessions/:id/cost with a payload shaped
 * like a session's (invented round numbers: three models, a tiered one, one model
 * without a price, five days of runtime); the third runs the real route against
 * the fixture server, whose seeded session has no transcript, and checks the
 * line settles on its reason instead of spinning.
 */
import { test, expect, type Page, type Locator } from '@playwright/test'
import fs from 'node:fs'
import { presetPanelView } from './todo-panel-helpers'
import { REAL_PANEL, openPickerFold } from './draft-helpers'
import { openHome } from './home-navigation-helpers'

const SHOTS = '/tmp/walnut-session-cost'
// openHome alone may take 90 s on a loaded machine, so the default 30 s test budget is too short to reach the picker.
test.describe.configure({ timeout: 120_000 })
const SESSION_ID = 'pw-model-switch-session'

const COST = {
  sessionId: SESSION_ID, engine: 'claude', source: 'claude-transcript', status: 'partial',
  // Invented totals: the sums of the synthetic models below.
  totalUsd: 100 + 30, responses: 1500 + 200 + 4, unpricedResponses: 4,
  firstAt: '2026-01-01T00:00:00.000Z', lastAt: '2026-01-06T12:00:00.000Z',
  apiDurationMs: 3_900_000,
  prices: { source: 'litellm', asOf: '2026-01-06T00:00:00.000Z' },
  models: [
    // Synthetic tiered model: some requests exceed the 272K threshold. Each line's count times its rate must equal
    // its cost; tier and model totals are rounded to cents.
    { model: 'gpt-6-1-sol', speed: 'standard', responses: 1500, costUsd: 100, unpricedResponses: 0, longResponses: 500,
      webSearches: 0, usRegionResponses: 0,
      tokens: { input: 750_000, output: 1_500_000, cacheRead: 300_000_000, cacheWrite5m: 0, cacheWrite1h: 0, cacheWrite: 10_000_000 },
      rates: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, threshold: 272_000,
        long: { input: 4, output: 15, cacheRead: 0.2, cacheWrite: 5 }, singleCacheWrite: true },
      tiers: [
        { tier: 'base', responses: 1000, costUsd: 1 + 20 + 10 + 9, lines: [
          { kind: 'input', count: 500_000, rate: 2, costUsd: 1 },
          { kind: 'cacheWrite', count: 8_000_000, rate: 2.5, costUsd: 20 },
          { kind: 'cacheRead', count: 100_000_000, rate: 0.1, costUsd: 10 },
          { kind: 'output', count: 900_000, rate: 10, costUsd: 9 },
        ] },
        { tier: 'long', responses: 500, costUsd: 1 + 10 + 40 + 9, lines: [
          { kind: 'input', count: 250_000, rate: 4, costUsd: 1 },
          { kind: 'cacheWrite', count: 2_000_000, rate: 5, costUsd: 10 },
          { kind: 'cacheRead', count: 200_000_000, rate: 0.2, costUsd: 40 },
          { kind: 'output', count: 600_000, rate: 15, costUsd: 9 },
        ] },
      ],
      priceSource: { kind: 'litellm', key: 'gpt-6.1-sol', asOf: '2026-01-06T00:00:00.000Z' },
      firstAt: '2026-01-01T01:00:00.000Z', lastAt: '2026-01-05T00:00:00.000Z' },
    { model: 'claude-opus-5-5', speed: 'standard', responses: 200, costUsd: 4 + 12 + 8 + 4 + 2, unpricedResponses: 0, longResponses: 0,
      webSearches: 0, usRegionResponses: 0,
      tokens: { input: 1_000_000, output: 200_000, cacheRead: 40_000_000, cacheWrite5m: 0, cacheWrite1h: 1_500_000, cacheWrite: 0 },
      rates: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8 },
      tiers: [{ tier: 'base', responses: 200, costUsd: 4 + 12 + 8 + 4 + 2, lines: [
        { kind: 'input', count: 1_000_000, rate: 4, costUsd: 4 },
        { kind: 'cacheWrite5m', count: 0, rate: 5, costUsd: 0 },
        { kind: 'cacheWrite1h', count: 1_500_000, rate: 8, costUsd: 12 },
        { kind: 'cacheRead', count: 40_000_000, rate: 0.2, costUsd: 8 },
        { kind: 'output', count: 200_000, rate: 20, costUsd: 4 },
        { kind: 'webSearch', count: 200, rate: 10, costUsd: 2 },
      ] }],
      priceSource: { kind: 'litellm', key: 'claude-opus-5-5', asOf: '2026-01-06T00:00:00.000Z' },
      firstAt: '2026-01-01T00:00:00.000Z', lastAt: '2026-01-06T12:00:00.000Z' },
    { model: 'some-unreleased-model', speed: 'standard', responses: 4, costUsd: null, unpricedResponses: 4,
      unpricedReason: 'no price for some-unreleased-model', longResponses: 0, webSearches: 0, usRegionResponses: 0,
      tokens: { input: 1_200, output: 900, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheWrite: 0 }, tiers: [],
      firstAt: '2026-01-05T00:00:00.000Z', lastAt: '2026-01-05T01:00:00.000Z' },
  ],
}

async function openPicker(page: Page): Promise<Locator> {
  await presetPanelView(page)
  await openHome(page, String(test.info().project.use.baseURL), 90_000)
  await page.locator('.todo-panel-item', { hasText: 'Model switch test task' }).first().click()
  const input = page.locator(`${REAL_PANEL} .chat-input-textarea`)
  await expect(input).toBeVisible({ timeout: 10_000 })
  await input.focus()
  await input.fill('/m')
  const palette = page.locator(`${REAL_PANEL} .command-palette`)
  await expect(palette).toBeVisible({ timeout: 15_000 })
  await palette.locator('.command-palette-item.command-palette-control', { hasText: 'model' }).dispatchEvent('mousedown')
  const picker = page.locator('body > .model-picker.model-picker-popout')
  // The picker shows once its catalog loads: at load 60, three WebKit workers saw it open just past 5 s.
  await expect(picker).toBeVisible({ timeout: 20_000 })
  return picker
}

test.beforeAll(() => fs.mkdirSync(SHOTS, { recursive: true }))

test('shows the session total, what it leaves out, how long it ran, and each model\'s rates', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route(`**/api/sessions/${SESSION_ID}/cost`, (route) => route.fulfill({ json: COST }))
  await page.setViewportSize({ width: 1280, height: 860 })
  const picker = await openPicker(page)
  // Closed, the Cost toggle carries the total alone; "+" says some requests have no price.
  const toggle = picker.getByTestId('picker-fold-cost')
  await expect(toggle).toHaveText(/^Cost\s*\$130\+/)
  await expect(picker.getByTestId('session-cost')).toHaveCount(0)
  // Open, the fold says the whole sentence and how long it ran, and lists every model at once
  // (no head of its own to open), the most expensive first.
  const block = (await openPickerFold(picker, 'cost')).getByTestId('session-cost')
  await expect(block).toHaveAttribute('data-status', 'partial')
  await expect(block.getByTestId('session-cost-total')).toHaveText('$130 + 4 requests without a price')
  await expect(block.getByTestId('session-cost-times')).toHaveText('span 5d 12h · model time 1h 5m')
  await expect(block.locator('.session-cost-head')).toHaveCount(0)
  const rows = block.getByTestId('session-cost-model')
  await expect(rows).toHaveCount(3)
  await expect(rows.nth(0).locator('.session-cost-model-name')).toHaveText('GPT-6.1 Sol')
  // Folded: its chevron points right (the shared DisclosureChevron, not a typed triangle).
  await expect(rows.nth(0).locator('.session-cost-model-name .wn-disclosure-chevron:not(.is-open)')).toHaveCount(1)
  await expect(rows.nth(0).getByTestId('session-cost-model-usd')).toHaveText('$100')
  await expect(rows.nth(1).locator('.session-cost-model-name')).toHaveText('Opus 5.5')
  await expect(rows.nth(2).getByTestId('session-cost-model-usd')).toHaveText('no price')
  await expect(block).toContainText("Priced per request from Claude Code's own usage records (1704 requests, subagents included).")

  // A model opens to its cost table: tokens x price per million = cost, one block per prompt tier.
  await rows.nth(0).locator('.session-cost-model-row').click()
  const sol = rows.nth(0).getByTestId('session-cost-table')
  const cells = (tr: Locator) => tr.locator('th, td').allInnerTexts()
  await expect(sol.locator('thead tr')).toHaveCount(1)
  expect(await cells(sol.locator('thead tr'))).toEqual(['', 'Tokens', 'Price / 1M', 'Cost'])
  const base = sol.locator('tbody[data-tier="base"]')
  expect(await cells(base.locator('tr.session-cost-tier'))).toEqual(['Prompt up to 272K · 1,000 requests', '$40.00'])
  expect(await cells(base.locator('tr[data-kind="cacheWrite"]'))).toEqual(['Cache write', '8M', '$2.5', '$20.00'])
  expect(await cells(base.locator('tr[data-kind="cacheRead"]'))).toEqual(['Cache read', '100M', '$0.1', '$10.00'])
  const long = sol.locator('tbody[data-tier="long"]')
  expect(await cells(long.locator('tr.session-cost-tier'))).toEqual(['Prompt over 272K · 500 requests', '$60.00'])
  expect(await cells(long.locator('tr[data-kind="input"]'))).toEqual(['Input', '250K', '$4', '$1.00'])
  expect(await cells(long.locator('tr[data-kind="cacheRead"]'))).toEqual(['Cache read', '200M', '$0.2', '$40.00'])
  expect(await cells(long.locator('tr[data-kind="output"]'))).toEqual(['Output', '600K', '$15', '$9.00'])
  await expect(sol.getByTestId('session-cost-table-total')).toHaveText('$100.00')
  const solDetail = rows.nth(0).getByTestId('session-cost-model-detail')
  await expect(solDetail).toContainText('A request whose prompt is over 272K tokens pays the higher prices on all of its tokens.')
  await expect(solDetail).toContainText('Prices: LiteLLM price list (gpt-6.1-sol')

  // Claude's two cache lifetimes are their own rows; an unused one and its $0 stay out.
  await rows.nth(1).locator('.session-cost-model-row').click()
  const opus = rows.nth(1).getByTestId('session-cost-table')
  await expect(opus.locator('tr.session-cost-tier')).toHaveCount(0)
  await expect(opus.locator('tr[data-kind="cacheWrite5m"]')).toHaveCount(0)
  expect(await cells(opus.locator('tr[data-kind="cacheWrite1h"]'))).toEqual(['Cache write (1h)', '1.5M', '$8', '$12.00'])
  expect(await cells(opus.locator('tr[data-kind="webSearch"]'))).toEqual(['Web search', '200 searches', '$10 / 1K', '$2.00'])
  await rows.nth(2).locator('.session-cost-model-row').click()
  await expect(rows.nth(2).getByTestId('session-cost-model-detail')).toContainText('4 requests without a price: no price for some-unreleased-model')
  await expect(rows.nth(2).getByTestId('session-cost-table')).toHaveCount(0)

  // Nothing in the block spills out of the picker.
  const pickerBox = (await picker.boundingBox())!
  for (const box of await block.locator('.session-cost-model, .session-cost-table').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()))) {
    expect(box.right).toBeLessThanOrEqual(pickerBox.x + pickerBox.width + 1)
  }
  await block.screenshot({ path: `${SHOTS}/cost-open-${info.project.name}.png` })
  expect(errors).toEqual([])
})

test('prices the same usage on other models, the picker\'s and popular ones', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const asked: string[][] = []
  await page.route(`**/api/sessions/${SESSION_ID}/cost`, (route) => route.fulfill({ json: { ...COST, status: 'priced', unpricedResponses: 0,
    totalUsd: 100, models: [COST.models[0]] } }))
  const rates = { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1 }
  await page.route(`**/api/sessions/${SESSION_ID}/cost/compare**`, (route) => {
    asked.push((new URL(route.request().url()).searchParams.get('models') ?? '').split(',').filter(Boolean))
    return route.fulfill({ json: { sessionId: SESSION_ID, status: 'ok', responses: 1500, unknown: [], rows: [
      { id: 'deepseek-v4-flash', key: 'deepseek-v4-flash', label: 'DeepSeek V4 Flash', group: 'popular', costUsd: 5, longResponses: 0, rates, assumptions: [], current: false, priceSource: { kind: 'litellm', key: 'deepseek-v4-flash' } },
      { id: 'kimi-k3', key: 'kimi-k3', label: 'Kimi K3', group: 'popular', costUsd: 150, longResponses: 0, rates, assumptions: ['cache writes at the input price (no cache write price listed)'], current: false, priceSource: { kind: 'litellm', key: 'moonshot/kimi-k3' } },
      { id: 'converse/global.openai.gpt-6.1-sol', key: 'gpt-6-1-sol', group: 'walnut', costUsd: 100, longResponses: 500, rates: { ...rates, threshold: 272_000 }, assumptions: [], current: true, priceSource: { kind: 'litellm', key: 'gpt-6.1-sol' } },
      { id: 'claude-opus-5-5', key: 'claude-opus-5-5', group: 'walnut', costUsd: 160, longResponses: 0, rates, assumptions: [], current: false, priceSource: { kind: 'litellm', key: 'claude-opus-5-5' } },
    ] } })
  })
  await page.setViewportSize({ width: 1280, height: 860 })
  const picker = await openPicker(page)
  await expect(picker.getByTestId('picker-fold-cost')).toHaveText(/^Cost\s*\$100/)
  const block = (await openPickerFold(picker, 'cost')).getByTestId('session-cost')
  await expect(block).toHaveAttribute('data-status', 'priced')
  // The fold's first line is the total with its times (design A): "Total $100 · span ...".
  await expect(block.getByTestId('session-cost-total')).toHaveText('$100')
  const compare = block.getByTestId('session-cost-compare')
  // Nothing is asked until the section is opened.
  expect(asked).toEqual([])
  await compare.locator('.session-cost-compare-head').click()
  const table = compare.getByTestId('session-cost-compare-table')
  await expect(table).toBeVisible()
  // The picker's own models went along with the request.
  expect(asked.length).toBeGreaterThan(0)
  expect(asked.at(-1)!.length).toBeGreaterThan(0)
  const cells = (tr: Locator) => tr.locator('th, td').allInnerTexts()
  const walnut = table.locator('tbody[data-group="walnut"] tr:not(.session-cost-tier)')
  await expect(walnut).toHaveCount(2)
  expect(await cells(walnut.nth(0))).toEqual(['GPT-6.1 Sol · used in this session', '$100.00', 'same'])
  expect(await cells(walnut.nth(1))).toEqual(['Opus 5.5', '$160.00', '1.6x'])
  const popular = table.locator('tbody[data-group="popular"] tr:not(.session-cost-tier)')
  expect(await cells(popular.nth(0))).toEqual(['DeepSeek V4 Flash', '$5.00', '0.05x'])
  expect(await cells(popular.nth(1))).toEqual(['Kimi K3', '$150.00', '1.5x'])
  await expect(popular.nth(1)).toHaveAttribute('title', /\$1 in · \$2 out[\s\S]*cache writes at the input price/)
  await expect(table.locator('tbody[data-group="walnut"] tr.session-cost-tier')).toHaveText('In Walnut')
  await expect(table.locator('tbody[data-group="popular"] tr.session-cost-tier')).toHaveText('Popular, not in Walnut')
  await expect(compare).toContainText('read this as a guide')
  await compare.scrollIntoViewIfNeeded()
  await compare.screenshot({ path: `${SHOTS}/compare-${info.project.name}.png` })
  // Closing and opening again asks again (the session may have grown).
  const before = asked.length
  await compare.locator('.session-cost-compare-head').click()
  await expect(table).toHaveCount(0)
  await compare.locator('.session-cost-compare-head').click()
  await expect(compare.getByTestId('session-cost-compare-table')).toBeVisible()
  expect(asked.length).toBe(before + 1)
  expect(errors).toEqual([])
})

test('an unreadable session says why, with nothing to open', async ({ page }) => {
  await page.route(`**/api/sessions/${SESSION_ID}/cost`, (route) => route.fulfill({ json: {
    sessionId: SESSION_ID, engine: 'goose', source: 'none', status: 'unavailable',
    reason: 'Goose keeps only session totals, without the cache detail a price needs.',
    totalUsd: null, responses: 0, unpricedResponses: 0, models: [], prices: { source: 'litellm' },
  } }))
  const picker = await openPicker(page)
  await expect(picker.getByTestId('picker-fold-cost')).toHaveText(/^Cost\s*n\/a/)
  const block = (await openPickerFold(picker, 'cost')).getByTestId('session-cost')
  await expect(block.getByTestId('session-cost-total')).toHaveText('not available')
  await expect(block.getByTestId('session-cost-reason')).toHaveText('Goose keeps only session totals, without the cache detail a price needs.')
  // Nothing priced, nothing listed: no model rows, no usage-records line, no comparison.
  await expect(block.getByTestId('session-cost-model')).toHaveCount(0)
  await expect(block.getByTestId('session-cost-compare')).toHaveCount(0)
  await expect(block).not.toContainText('usage records')
})

test('the real route settles on an answer for a session with no transcript', async ({ page }) => {
  const picker = await openPicker(page)
  const toggle = picker.getByTestId('picker-fold-cost')
  const block = (await openPickerFold(picker, 'cost')).getByTestId('session-cost')
  await expect(block).not.toHaveAttribute('data-status', 'loading', { timeout: 40_000 })
  await expect(toggle).toHaveText(/^Cost\s*(n\/a|\$0)/)
  await expect(block).toHaveAttribute('data-status', /^(unavailable|empty)$/)
  await expect(block.getByTestId('session-cost-total')).not.toHaveText('calculating…')
})

test('the budget sits under the cost: set from the picker, then shown as spent of limit, and paused when over', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route(`**/api/sessions/${SESSION_ID}/cost`, (route) => route.fulfill({ json: { ...COST, status: 'priced', unpricedResponses: 0,
    totalUsd: 100, models: [COST.models[0]] } }))
  const budget = { limitUsd: null as number | null, spentUsd: null as number | null, state: 'unlimited', reason: null as string | null, revision: 0,
    updatedAt: null, responses: 0, unpricedResponses: 0, unpricedModel: null, pausedAt: null, pauseId: null as string | null, stopError: null, engine: 'codex' }
  let patches = 0
  // By path: the read carries a query (?absent=null), which a plain glob does not match.
  await page.route((url) => url.pathname === `/api/usage/sessions/${SESSION_ID}`, (route) => route.fulfill({ json: {
    sessionId: SESSION_ID, title: 'Model switch test task', engine: 'codex', checkEverySec: 5, budget, checkedAt: null } }))
  await page.route(`**/api/usage/sessions/${SESSION_ID}/budget`, async (route) => {
    patches++
    const body = route.request().postDataJSON()
    Object.assign(budget, { limitUsd: body.limitUsd, revision: budget.revision + 1, spentUsd: 100, responses: 1500,
      state: body.limitUsd !== null && body.limitUsd <= 100 ? 'paused' : 'active', reason: body.limitUsd !== null && body.limitUsd <= 100 ? 'limit' : null })
    await route.fulfill({ json: { sessionId: SESSION_ID, engine: 'codex', checkEverySec: 5, budget, checkedAt: new Date().toISOString() } })
  })
  await page.setViewportSize({ width: 1280, height: 860 })
  const picker = await openPicker(page)
  const row = (await openPickerFold(picker, 'cost')).getByTestId('session-cost-budget')
  await expect(row.getByTestId('session-cost-budget-summary')).toHaveText('No budget')
  await row.getByRole('button', { name: 'Set budget' }).click()
  const dialog = page.getByRole('dialog', { name: 'Usage & Budget' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('Checked at the end of each turn and every 5 s.')
  // Opened from the picker's popout, it sits above it (on prod a long model list covered its Close
  // button). Dialogs and menus share one layer, so the one opened last is on top: its Close button
  // is what a press there reaches.
  const close = dialog.getByRole('button', { name: 'Close', exact: true })
  const cb = (await close.boundingBox())!
  expect(await close.evaluate((n, p) => n.contains(document.elementFromPoint(p.x, p.y)), { x: cb.x + cb.width / 2, y: cb.y + cb.height / 2 })).toBe(true)
  await dialog.getByRole('textbox', { name: 'Budget for this session (USD)' }).fill('200')
  await dialog.getByRole('button', { name: 'Save limit' }).click()
  await expect(dialog.getByText('Saved limit: $200.00')).toBeVisible()
  await expect(dialog.getByText('Remaining: $100.00')).toBeVisible()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(row.getByTestId('session-cost-budget-summary')).toHaveText('$100.00 of $200.00')
  await expect(row.getByRole('button', { name: 'Change' })).toBeVisible()
  // Lowered under what it already spent: paused, and the line says so.
  await row.getByRole('button', { name: 'Change' }).click()
  await dialog.getByRole('textbox', { name: 'Budget for this session (USD)' }).fill('50')
  await dialog.getByRole('button', { name: 'Save limit' }).click()
  await expect(dialog.getByText('Paused at budget: $100.00 of $50.00').first()).toBeVisible()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(row).toHaveAttribute('data-state', 'paused')
  await expect(row.getByTestId('session-cost-budget-summary')).toHaveText('Paused at budget: $100.00 of $50.00')
  await expect(page.locator(`${REAL_PANEL} .session-budget-status`)).toContainText('Paused at budget: $100.00 of $50.00')
  expect(patches).toBe(2)
  const pickerBox = (await picker.boundingBox())!
  const rowBox = (await row.boundingBox())!
  expect(rowBox.x + rowBox.width).toBeLessThanOrEqual(pickerBox.x + pickerBox.width + 1)
  await picker.screenshot({ path: `${SHOTS}/budget-row-${info.project.name}.png` })
  expect(errors).toEqual([])
})
