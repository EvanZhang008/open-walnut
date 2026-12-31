/**
 * Settings > Usage & Costs: one picture of what models cost (every coding agent
 * and Walnut itself), one smooth stacked chart with a Break down by switch
 * (agent, model, project, host), each choice per day, and a table under it that
 * follows the choice. Runs in both engines: WebKit with
 * `PW_WEBKIT=1 ... --project=webkit`. Reads come from the fixture; every write is
 * refused so the page cannot change anything.
 */
import { devices, test, expect, type Page } from '@playwright/test'
import { LONG_TITLE, routeCosts } from './usage-costs-fixture'
import { expectTooltipNotPeek } from './truncation-peek-helpers'
import { cutLargeText, usageFigureProblems } from './figure-fit-helpers'

if (process.env.PW_WEBKIT) test.use({ browserName: 'webkit', userAgent: devices['Desktop Safari'].userAgent })
test.setTimeout(120_000)

async function openUsage(page: Page) {
  const url = test.info().project.use.baseURL + '/'
  await page.evaluate((u) => { window.location.href = u }, url).catch(() => page.goto(url))
  await expect(page.locator('.app-shell')).toBeVisible({ timeout: 30_000 })
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  const nav = page.getByTestId('settings-nav-usage')
  await nav.scrollIntoViewIfNeeded()
  await nav.click()
  await expect(page.getByTestId('usage-total-cost')).toBeVisible({ timeout: 20_000 })
}

function localDay(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const rowNames = (page: Page, id: string) => page.getByTestId(`usage-group-${id}`).locator('tbody tr .usage-bd-name')

test('one picture: dollars first, and every Break down by choice shows its lines per day', async ({ page }) => {
  const errors: string[] = []
  // WebKit reports a request the reload cuts off ("... due to access control checks") as a page error.
  page.on('pageerror', (e) => { if (!/due to access control checks|Load failed/.test(e.message)) errors.push(e.message) })
  await page.goto('about:blank')
  // Start from no remembered choice, once: the reload below must keep what was picked.
  await page.addInitScript(() => {
    if (sessionStorage.getItem('usage-spec-fresh')) return
    localStorage.removeItem('walnut-usage-breakdown')
    localStorage.removeItem('walnut-usage-grain')
    sessionStorage.setItem('usage-spec-fresh', '1')
  })
  const asked = await routeCosts(page)
  await openUsage(page)
  const pane = page.locator('.settings-pane')

  // The whole picture over 30 days by default: today and the 29 days before.
  const today = new Date(), monthAgo = new Date(); monthAgo.setDate(monthAgo.getDate() - 29)
  await expect.poll(() => asked.at(-1)?.searchParams.get('view')).toBe('all')
  expect(asked.at(-1)!.searchParams.get('start')).toBe(localDay(monthAgo))
  expect(asked.at(-1)!.searchParams.get('end')).toBe(localDay(today))
  expect(asked.every((u) => !u.searchParams.has('engine'))).toBe(true)
  // No view or engine switch: one total with Walnut as one part of it.
  await expect(pane.getByRole('radiogroup', { name: 'Show' })).toHaveCount(0)
  await expect(pane.getByRole('radiogroup', { name: 'Engine' })).toHaveCount(0)
  await expect(page.getByTestId('usage-total-cost')).toContainText('Estimated cost')
  await expect(page.getByTestId('usage-average-day')).toContainText('Average day')

  const chart = page.getByTestId('usage-breakdown-chart')
  await expect(chart).toHaveAttribute('data-buckets', '30')
  await expect(page.getByTestId('usage-breakdown-agent')).toHaveAttribute('aria-checked', 'true')
  await expect(rowNames(page, 'agent')).toHaveText(['Claude Code', 'Codex', 'Walnut'])
  await expect(chart.locator('path.usage-bd-area')).toHaveCount(3)

  // Model: the five biggest are drawn and the rest are one Other layer; the table keeps every line.
  await page.getByTestId('usage-breakdown-model').click()
  await expect(page.getByTestId('usage-breakdown').locator('.usage-bd-body')).toHaveAttribute('data-breakdown', 'model')
  await expect(chart.locator('path.usage-bd-area')).toHaveCount(6)
  await expect(chart.locator('path[data-series="__other__"] title')).toHaveText('Other (6)')
  await expect(rowNames(page, 'model')).toHaveCount(8)
  await expect(page.getByTestId('usage-breakdown-more')).toHaveText(/^3 more · \$[\d,]+\.\d\d$/)
  await page.getByTestId('usage-breakdown-more').click()
  await expect(rowNames(page, 'model')).toHaveCount(11)

  // Project: Walnut's own calls are one line, a task with no project reads Inbox.
  await page.getByTestId('usage-breakdown-project').click()
  await expect(rowNames(page, 'project')).toHaveText(['Walnut', 'Notes', 'Walnut itself', 'Inbox'])
  await expect(page.getByTestId('usage-breakdown-more')).toHaveCount(0)
  // Host, by the name the user gave it.
  await page.getByTestId('usage-breakdown-host').click()
  await expect(rowNames(page, 'host')).toHaveCount(2)
  await expect(chart.locator('path.usage-bd-area')).toHaveCount(2)

  // Each row: cost, share, requests and its own trend over the same days.
  const first = page.getByTestId('usage-group-host').locator('tbody tr').first()
  await expect(first.locator('td').nth(2)).toHaveText('60%')
  await expect(first.locator('td').nth(3)).toHaveText('36,000')
  await expect(first.locator('.usage-bd-spark path')).toHaveCount(1)

  // The curves are smooth: every layer is cubic segments, no straight polyline corners.
  const d = await chart.locator('path.usage-bd-area').first().getAttribute('d')
  expect(d).toMatch(/^M[\d.]+,[\d.]+ C/)
  expect((d!.match(/ L/g) ?? []).length).toBe(1) // only the join from the top edge to the bottom one

  // Hovering a day lists that day's split, largest first.
  const box = (await chart.boundingBox())!
  await page.mouse.move(box.x + box.width * 0.6, box.y + 100)
  const tip = page.getByTestId('usage-breakdown-tip')
  await expect(tip).toBeVisible()
  await expect(tip.locator('.usage-bd-tip-row')).toHaveCount(2)
  await expect(tip.locator('.usage-bd-tip-head b')).toHaveText(/^\$[\d,]+\.\d\d$/)
  await page.mouse.move(box.x + box.width / 2, box.y + box.height + 200)
  await expect(tip).toHaveCount(0)

  // The choice is remembered the next time the page opens.
  await page.getByTestId('usage-breakdown-project').click()
  await openUsage(page)
  await expect(page.getByTestId('usage-breakdown-project')).toHaveAttribute('aria-checked', 'true')

  // The counting details sit in one collapsed block, never in the headline.
  const how = pane.getByTestId('usage-how')
  await expect(how).not.toHaveAttribute('open', '')
  await expect(pane.getByTestId('usage-summary')).not.toContainText(/verified|matched|reconcil/i)
  await expect(pane.getByTestId('usage-unpriced')).toHaveText('Not in the total: 14 requests to internal-model (Claude Code) have no public price.')
  await how.locator(':scope > summary').click()
  // The price list it used is the Prices row's hover; its help line stays short.
  await expect(how.locator('[title*="LiteLLM price list"]')).toHaveCount(1)
  await expect(how).toContainText('Walnut from its own records')

  // The most expensive tasks follow, one line each, short sessions folded.
  const tasks = pane.getByTestId('usage-group-task')
  await expect(tasks.locator('.settings-group-title')).toContainText('Most expensive tasks')
  await expect(tasks.locator('.usage-line').first()).toContainText(LONG_TITLE.slice(0, 30))
  await expect(tasks).toContainText('140 more tasks')
  const short = pane.getByTestId('usage-short-sessions')
  await expect(short.locator(':scope > summary')).toHaveText(/12 short sessions \(tests and one-offs\) · \$2\.40/)
  const label = tasks.locator('.usage-line-label').first()
  const fit = await label.evaluate((el) => ({ h: el.getBoundingClientRect().height, lh: parseFloat(getComputedStyle(el).lineHeight) || 18,
    cut: el.scrollWidth > el.clientWidth }))
  expect(fit.h).toBeLessThan(fit.lh * 1.6)
  expect(fit.cut).toBe(true)
  // Settings is no peek zone: hovering the cut line opens nothing and moves nothing; its whole
  // text is in a native tooltip (utils/truncation-peek-find.ts peekAllowed).
  await expectTooltipNotPeek(label, LONG_TITLE, 'the cut task line')

  // Periods: Today is one flat band, All time asks for no bounds.
  await page.getByTestId('usage-period-today').click()
  await expect.poll(() => asked.at(-1)?.searchParams.get('start')).toBe(localDay(today))
  await expect(chart).toHaveAttribute('data-buckets', '1')
  await expect(chart.locator('path.usage-bd-area')).not.toHaveCount(0)
  await page.getByTestId('usage-period-all').click()
  await expect.poll(() => asked.at(-1)?.searchParams.has('start')).toBe(false)
  await expect(chart).toHaveAttribute('data-buckets', '23')

  const text = await pane.textContent()
  expect(text).not.toMatch(/[\u2013\u2014]/)
  expect(errors).toEqual([])
})

test('token types show their share of tokens and of cost, kinds of work split, and the grain and what is stored are plain', async ({ page }) => {
  const errors: string[] = []
  // WebKit reports a request the reload cuts off ("... due to access control checks") as a page error.
  page.on('pageerror', (e) => { if (!/due to access control checks|Load failed/.test(e.message)) errors.push(e.message) })
  await page.goto('about:blank')
  await page.addInitScript(() => {
    if (sessionStorage.getItem('usage-spec-fresh')) return
    for (const k of ['walnut-usage-breakdown', 'walnut-usage-grain']) localStorage.removeItem(k)
    sessionStorage.setItem('usage-spec-fresh', '1')
  })
  // A fresh install: usage is stored from ten days ago, and the last read is old.
  const tenAgo = new Date(); tenAgo.setDate(tenAgo.getDate() - 10)
  await routeCosts(page, undefined, { storedFrom: localDay(tenAgo) })
  await openUsage(page)
  const chart = page.getByTestId('usage-breakdown-chart')
  await expect(chart).toHaveAttribute('data-buckets', '30')

  const coverage = page.getByTestId('usage-coverage')
  await expect(coverage).toContainText('Recorded from ')
  await expect(coverage).toContainText('The grey days before have none: those transcripts were gone before Walnut kept usage.')
  await expect(coverage).toContainText('The latest hours are still being read.')
  await expect(page.getByTestId('usage-breakdown-unrecorded')).toBeVisible()
  // Hovering an unrecorded day says so, instead of "no model calls".
  const box = (await chart.boundingBox())!
  await page.mouse.move(box.x + 70, box.y + 100)
  await expect(page.getByTestId('usage-breakdown-tip').locator('[data-coverage="none"]')).toContainText('No data')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height + 200)

  // Token type: tokens and cost are two different shares.
  await page.getByTestId('usage-breakdown-token').click()
  const table = page.getByTestId('usage-group-token')
  await expect(table.locator('thead th')).toHaveText(['Token type', 'Tokens', 'Share of tokens', 'Cost', 'Share of cost', 'By day'])
  await expect(rowNames(page, 'token')).toHaveText(['Cache read', 'Cache write, 1 hour', 'Output', 'Cache write, 5 minutes', 'Input'])
  const cacheRead = table.locator('tbody tr').first().locator('td')
  await expect(cacheRead.nth(1)).toHaveText('95.0B')
  await expect(cacheRead.nth(2)).toHaveText('98%')
  await expect(cacheRead.nth(4)).toHaveText('48%')
  await expect(chart.locator('path.usage-bd-area')).toHaveCount(5)

  // Kind of work, in cost order, with Walnut's own calls as one kind.
  await page.getByTestId('usage-breakdown-kind').click()
  await expect(rowNames(page, 'kind')).toHaveText(['Interactive', 'Subagents', 'Routines', 'Walnut itself'])
  await expect(page.getByTestId('usage-group-kind').locator('thead th').first()).toHaveText('Kind of work')

  // Day, week, month: the heading, the points and the trend column follow the grain.
  await page.getByTestId('usage-grain-week').click()
  await expect(page.getByTestId('usage-breakdown').locator('.settings-group-title')).toHaveText('Cost per week')
  const weeks = Number(await chart.getAttribute('data-buckets'))
  expect(weeks).toBeGreaterThanOrEqual(5)
  expect(weeks).toBeLessThanOrEqual(6)
  await expect(page.getByTestId('usage-group-kind').locator('thead th').last()).toHaveText('By week')
  await page.getByTestId('usage-period-all').click()
  await page.getByTestId('usage-grain-month').click()
  await expect(chart).toHaveAttribute('data-buckets', '1')
  await expect(page.getByTestId('usage-breakdown').locator('.settings-group-title')).toHaveText('Cost per month')
  // The picked grain is remembered.
  await openUsage(page)
  await expect(page.getByTestId('usage-grain-month')).toHaveAttribute('aria-checked', 'true')
  await page.getByTestId('usage-grain-day').click()
  await expect(chart).toHaveAttribute('data-buckets', '30')
  expect(errors).toEqual([])
})

test('days imported from a bill are named as such in the line above the chart and in the hover', async ({ page }) => {
  await page.goto('about:blank')
  const day = (back: number) => { const d = new Date(); d.setDate(d.getDate() - back); return localDay(d) }
  // Walnut recorded itself from 10 days ago; the bill brought in the 10 days before that.
  await routeCosts(page, undefined, { storedFrom: day(10), fresh: true, imported: { from: day(20), to: day(11) } })
  await openUsage(page)
  const coverage = page.getByTestId('usage-coverage')
  await expect(coverage).toContainText('imported from Cloud usage bill, counted for the whole account, with no sessions or projects.')
  await expect(coverage).toContainText('Nothing earlier in it.')
  await expect(page.getByTestId('usage-imported-note')).toContainText('imported from the usage bill')
  await expect(coverage).toContainText('Recorded by Walnut from ')
  await expect(coverage).not.toContainText('transcripts were gone')
  // Nine days before the bill: not recorded. Then the bill's days. Hover one of each.
  const chart = page.getByTestId('usage-breakdown-chart')
  const box = (await chart.boundingBox())!
  await page.mouse.move(box.x + box.width * 0.5, box.y + 100)
  await expect(page.getByTestId('usage-breakdown-tip').locator('[data-coverage="imported"]')).toContainText('Imported from the usage bill')
  await page.mouse.move(box.x + 70, box.y + 100)
  await expect(page.getByTestId('usage-breakdown-tip').locator('[data-coverage="none"]')).toContainText('No data')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height + 200)
})

test('a period that is all stored and freshly read says so, with nothing shaded', async ({ page }) => {
  await page.goto('about:blank')
  await routeCosts(page, undefined, { storedFrom: '2026-01-01', fresh: true })
  await openUsage(page)
  await expect(page.getByTestId('usage-coverage')).toHaveText('Every day of this period is stored.')
  await expect(page.getByTestId('usage-breakdown-unrecorded')).toHaveCount(0)
})

test('a task row opens its session on the home page', async ({ page }) => {
  await page.goto('about:blank')
  await routeCosts(page)
  await openUsage(page)
  const row = page.getByTestId('usage-group-task').locator('.usage-line').nth(1)
  await row.locator('button').click()
  await expect.poll(() => new URL(page.url()).pathname).toBe('/')
})

test('a task opens to what it cost each day, week or month, and its amount still opens its session', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => { if (!/due to access control checks|Load failed/.test(e.message)) errors.push(e.message) })
  await page.goto('about:blank')
  await page.addInitScript(() => { localStorage.removeItem('walnut-usage-task-grain') })
  // The per-task breakdown is behind an experimental flag, so the config read turns it on.
  await page.route((url) => url.pathname === '/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const res = await route.fetch()
    const body = await res.json()
    body.config = { ...body.config, experimental: { ...(body.config?.experimental ?? {}), usage_task_breakdown: true } }
    return route.fulfill({ response: res, json: body })
  })
  await routeCosts(page)
  await openUsage(page)
  const tasks = page.getByTestId('usage-group-task')
  const toggles = tasks.getByTestId('usage-task-toggle')
  await expect(toggles).toHaveCount(25)
  await expect(tasks.getByTestId('usage-task-breakdown')).toHaveCount(0)

  // The second task: a 30-day period opens by day, newest first, only the days it cost something.
  const second = toggles.nth(1)
  await expect(second).toHaveAttribute('aria-expanded', 'false')
  await second.click()
  await expect(second).toHaveAttribute('aria-expanded', 'true')
  const panel = tasks.getByTestId('usage-task-breakdown')
  await expect(panel).toHaveCount(1)
  await expect(panel).toHaveAttribute('data-task', 'task:t1')
  await expect(panel).toHaveAttribute('data-grain', 'day')
  await expect(panel.locator('tbody tr')).toHaveCount(8)
  await expect(panel.getByTestId('usage-task-breakdown-more')).toBeVisible()
  const firstDay = await panel.locator('tbody tr').first().getAttribute('data-start')
  const secondDay = await panel.locator('tbody tr').nth(1).getAttribute('data-start')
  expect(firstDay! > secondDay!).toBe(true)

  // By month the rows add up to the task's own amount.
  await panel.getByTestId('usage-task-grain-month').click()
  await expect(panel).toHaveAttribute('data-grain', 'month')
  const sum = await panel.locator('tbody tr td.usage-line-cost').evaluateAll((els) =>
    els.reduce((n, el) => n + Number(el.textContent!.replace(/[$,]/g, '')), 0))
  const amount = await tasks.locator('.usage-line').nth(1).locator('.usage-line-cost').textContent()
  expect(Math.abs(sum - Number(amount!.replace(/[$,]/g, '')))).toBeLessThan(0.5)
  await panel.getByTestId('usage-task-grain-week').click()
  await expect(panel).toHaveAttribute('data-grain', 'week')
  await expect(panel.locator('tbody tr').first()).toContainText(/Week of/)

  // One open at a time: opening another closes this one, and the pick is kept for it.
  await toggles.nth(0).click()
  await expect(tasks.getByTestId('usage-task-breakdown')).toHaveCount(1)
  await expect(tasks.getByTestId('usage-task-breakdown')).toHaveAttribute('data-task', 'task:t0')
  await expect(tasks.getByTestId('usage-task-breakdown')).toHaveAttribute('data-grain', 'week')
  await toggles.nth(0).click()
  await expect(tasks.getByTestId('usage-task-breakdown')).toHaveCount(0)

  // The panel stays inside the card, wide or narrow: no sideways scroll, and "N more" shows the rest.
  await toggles.nth(1).click()
  await panel.getByTestId('usage-task-grain-day').click()
  expect(await tasks.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await panel.getByTestId('usage-task-breakdown-more').click()
  await expect(panel.getByTestId('usage-task-breakdown-more')).toHaveCount(0)
  expect(await panel.locator('tbody tr').count()).toBeGreaterThan(8)
  const wide = page.viewportSize()!
  await page.setViewportSize({ width: 700, height: wide.height })
  expect(await tasks.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await page.setViewportSize(wide)

  // The amount still opens the task's session.
  await tasks.locator('.usage-line').nth(1).locator('.settings-row-actions button').click()
  await expect.poll(() => new URL(page.url()).pathname).toBe('/')
  expect(errors).toEqual([])
})

test('the chart axis text is readable, and a click on a day opens that day', async ({ page }) => {
  const errors: string[] = []
  // WebKit reports a request the reload cuts off ("... due to access control checks") as a page error.
  page.on('pageerror', (e) => { if (!/due to access control checks|Load failed/.test(e.message)) errors.push(e.message) })
  await page.goto('about:blank')
  const asked = await routeCosts(page)
  await openUsage(page)
  const chart = page.getByTestId('usage-breakdown-chart')
  await expect(chart).toHaveAttribute('data-buckets', '30')
  const sizes = await chart.locator('.usage-bd-tick').evaluateAll((els) => els.map((t) => parseFloat(getComputedStyle(t).fontSize)))
  expect(sizes.length).toBeGreaterThan(6)
  for (const px of sizes) expect(px).toBeGreaterThanOrEqual(10.9)
  // The x labels never overlap each other.
  const xs = await chart.locator('text.usage-bd-tick[text-anchor]').evaluateAll((els) => els
    .filter((t) => Number(t.getAttribute('y')) > 200).map((t) => { const r = t.getBoundingClientRect(); return [r.left, r.right] }))
  xs.sort((a, b) => a[0] - b[0])
  for (let i = 1; i < xs.length; i++) expect(xs[i][0]).toBeGreaterThan(xs[i - 1][1])

  const box = (await chart.boundingBox())!
  await page.mouse.click(box.x + box.width - 14, box.y + 100)
  const today = localDay(new Date())
  await expect.poll(() => asked.at(-1)?.searchParams.get('start')).toBe(today)
  expect(asked.at(-1)!.searchParams.get('end')).toBe(today)
  await expect(page.getByTestId('usage-period-custom')).toHaveAttribute('aria-pressed', 'true')
  // The pointer stays on the chart while it turns into one day: the hover follows, nothing breaks.
  await expect(chart).toHaveAttribute('data-buckets', '1')
  await page.mouse.move(box.x + box.width / 2, box.y + 110)
  await expect(page.getByTestId('usage-breakdown-tip')).toBeVisible()
  // The same day again goes back to the month.
  await page.mouse.click(box.x + box.width / 2, box.y + 100)
  await expect(chart).toHaveAttribute('data-buckets', '30')
  expect(errors).toEqual([])
})

test('a slow reply for a period the user left is not shown for the new one', async ({ page }) => {
  const errors: string[] = []
  // WebKit reports a request the reload cuts off ("... due to access control checks") as a page error.
  page.on('pageerror', (e) => { if (!/due to access control checks|Load failed/.test(e.message)) errors.push(e.message) })
  await page.goto('about:blank')
  let release: (() => void) | undefined
  let holdToday = false
  const today = localDay(new Date())
  const asked = await routeCosts(page, (url) => {
    if (!holdToday || url.searchParams.get('start') !== today || url.searchParams.get('end') !== today) return undefined
    holdToday = false
    return new Promise<void>((resolve) => { release = resolve })
  })
  await openUsage(page)
  const chart = page.getByTestId('usage-breakdown-chart')
  await expect(chart).toHaveAttribute('data-buckets', '30')
  holdToday = true
  await page.getByTestId('usage-period-today').click()
  await expect.poll(() => release !== undefined).toBe(true)
  await page.getByTestId('usage-period-7d').click()
  await expect(chart).toHaveAttribute('data-buckets', '7')
  release!()
  await page.waitForTimeout(300)
  await expect(chart).toHaveAttribute('data-buckets', '7')
  expect(asked.every((u) => u.searchParams.get('view') === 'all')).toBe(true)
  expect(errors).toEqual([])
})

test('the Custom period opens in full above the card edge, applies a range and closes on an outside press', async ({ page }) => {
  await page.goto('about:blank')
  const asked = await routeCosts(page)
  await openUsage(page)
  const trigger = page.getByTestId('usage-period-custom')
  for (const size of [{ width: 1280, height: 800 }, { width: 900, height: 560 }]) {
    await page.setViewportSize(size)
    await trigger.scrollIntoViewIfNeeded()
    await trigger.click()
    const pop = page.getByTestId('usage-daterange-pop')
    await expect(pop).toBeVisible()
    // It opens on the whole range there is data for.
    await expect(pop.locator('input[type="date"]').first()).toHaveValue('2026-09-01')
    await expect(pop.locator('input[type="date"]').nth(1)).toHaveValue('2026-09-23')
    await expect(pop.getByRole('button', { name: 'Apply' })).toBeInViewport({ ratio: 1 })
    const fit = await pop.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const clippedBy: string[] = []
      for (let a = el.parentElement; a; a = a.parentElement) {
        const cs = getComputedStyle(a)
        if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue
        const b = a.getBoundingClientRect()
        if (a !== document.body && a !== document.documentElement
          && (r.left < b.left - 0.5 || r.right > b.right + 0.5 || r.top < b.top - 0.5 || r.bottom > b.bottom + 0.5)) clippedBy.push(a.className)
      }
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: window.innerWidth, h: window.innerHeight,
        inPane: !!el.closest('.settings-pane, .settings-group'), clippedBy, fullHeight: el.scrollHeight <= el.clientHeight + 1 }
    })
    expect(fit.left).toBeGreaterThanOrEqual(0)
    expect(fit.top).toBeGreaterThanOrEqual(0)
    expect(fit.right).toBeLessThanOrEqual(fit.w)
    expect(fit.bottom).toBeLessThanOrEqual(fit.h)
    expect(fit.inPane).toBe(false)
    expect(fit.clippedBy).toEqual([])
    expect(fit.fullHeight).toBe(true)
    // A press inside keeps it open; a press outside closes it.
    await pop.locator('input[type="date"]').first().click()
    await expect(pop).toBeVisible()
    await page.getByTestId('usage-summary').click({ position: { x: 10, y: 10 } })
    await expect(pop).toHaveCount(0)
  }

  await trigger.click()
  const pop = page.getByTestId('usage-daterange-pop')
  const [from, to] = [pop.locator('input[type="date"]').nth(0), pop.locator('input[type="date"]').nth(1)]
  await expect(from).toHaveAttribute('min', '2026-09-01')
  await expect(to).toHaveAttribute('max', '2026-09-23')
  await from.fill('2026-09-10')
  await to.fill('2026-09-05')
  await expect(pop.getByRole('button', { name: 'Apply' })).toBeDisabled()
  await to.fill('2026-09-12')
  await pop.getByRole('button', { name: 'Apply' }).click()
  await expect(pop).toHaveCount(0)
  await expect.poll(() => asked.at(-1)?.searchParams.get('start')).toBe('2026-09-10')
  expect(asked.at(-1)!.searchParams.get('end')).toBe('2026-09-12')
  await expect(trigger).toHaveText(/09-10 to 09-12/)
  await expect(trigger).toHaveAttribute('aria-pressed', 'true')
  // Escape closes it too.
  await trigger.click()
  await expect(pop).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(pop).toHaveCount(0)
})

test('a reopened pane shows its last report at once while the server is slow, then the server\'s replaces it', async ({ page }) => {
  // The cached report stays on screen until the server's data arrives, however long that takes.
  await page.goto('about:blank')
  let hold = false
  const held: Array<() => void> = []
  await routeCosts(page, () => (hold ? new Promise<void>((resolve) => { held.push(resolve) }) : undefined))
  await openUsage(page)
  const total = (await page.getByTestId('usage-total-cost').textContent()) ?? ''
  hold = true
  const url = test.info().project.use.baseURL + '/'
  await page.evaluate((u) => { window.location.href = u }, url)
  await expect(page.locator('.app-shell')).toBeVisible({ timeout: 30_000 })
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await page.getByTestId('settings-nav-usage').click()
  // The server has not answered: the pane paints the report this browser kept, never "Loading usage...".
  await expect(page.getByTestId('usage-total-cost')).toHaveText(total, { timeout: 10_000 })
  await expect(page.getByText('Loading usage...')).toHaveCount(0)
  // It says the numbers are the ones read before, and how old they are.
  await expect(page.getByTestId('usage-kept')).toHaveText(/^Showing the report read (just now|\d+ min ago); reading it again\.$/)
  try {
    expect(held.length).toBeGreaterThan(0)
  } finally {
    hold = false
    for (const r of held) r()
  }
  await expect(page.getByTestId('usage-costs')).not.toHaveAttribute('aria-busy', 'true')
  await expect(page.getByTestId('usage-kept')).toHaveCount(0)
  await expect(page.getByTestId('usage-total-cost')).toHaveText(total)
})

test('work Walnut did not start is counted by default, a filter narrows it, and the account billed directly leads', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => { if (!/due to access control checks|Load failed/.test(e.message)) errors.push(e.message) })
  await page.goto('about:blank')
  await page.addInitScript(() => {
    if (sessionStorage.getItem('usage-spec-fresh')) return
    for (const k of ['walnut-usage-breakdown', 'walnut-usage-origin']) localStorage.removeItem(k)
    sessionStorage.setItem('usage-spec-fresh', '1')
  })
  const asked = await routeCosts(page)
  await openUsage(page)
  const money = (text: string | null) => Number((text ?? '').replace(/[^0-9.]/g, ''))

  // Both origins count by default, each choice names what it holds, and the first read asks for no filter.
  await expect(page.getByRole('radiogroup', { name: 'Started by' })).toBeVisible()
  expect(asked.every((u) => !u.searchParams.has('origin'))).toBe(true)
  const all = money(await page.getByTestId('usage-total-cost').textContent())
  await expect(page.getByTestId('usage-origin-outside')).toContainText('Outside Walnut $')
  const outsideAmount = money(await page.getByTestId('usage-origin-outside').textContent())
  expect(outsideAmount).toBeGreaterThan(0)
  expect(outsideAmount).toBeLessThan(all)

  // What bills the signed-in account directly is called out beside the total.
  await expect(page.getByTestId('usage-direct-cost')).toContainText('Billed directly')
  expect(money(await page.getByTestId('usage-direct-cost').textContent())).toBeGreaterThan(0)
  await expect(page.getByTestId('usage-direct-note')).toContainText('part of the total')
  // On a desktop pane the four figures stay one row, each whole (the phone's two rows: phone-choice-strips).
  const tops = await page.locator('.settings-addons-stat').evaluateAll((cards) => cards.map((c) => Math.round(c.getBoundingClientRect().top)))
  expect(tops).toHaveLength(4)
  expect(new Set(tops).size, 'one row').toBe(1)
  expect(await usageFigureProblems(page)).toEqual([])
  expect(await cutLargeText(page)).toEqual([])
  // The account Codex went through: the one billed directly is first and marked.
  const accounts = page.getByTestId('usage-accounts')
  await expect(accounts).toBeVisible()
  const rows = accounts.locator('.usage-account')
  await expect(rows).toHaveCount(3)
  await expect(rows.first()).toContainText('Bedrock account')
  await expect(rows.first()).toContainText('Billed directly')
  await expect(rows.first()).toContainText('outside Walnut')
  await expect(rows.nth(1)).not.toContainText('Billed directly')

  // Account is a breakdown of its own, with the same lines.
  await page.getByTestId('usage-breakdown-account').click()
  await expect(rowNames(page, 'account')).toHaveText(['Bedrock account', 'Local proxy', 'Proxy: box-one'])

  // Narrowing to what Walnut did not start asks the server, shows that share, and keeps the other choice's amount.
  await page.getByTestId('usage-origin-outside').click()
  await expect.poll(() => asked.at(-1)?.searchParams.get('origin')).toBe('outside')
  await expect.poll(async () => money(await page.getByTestId('usage-total-cost').textContent())).toBeCloseTo(outsideAmount, 0)
  await expect(page.getByTestId('usage-origin-walnut')).toContainText('Walnut $')
  // The choice survives a reload.
  await page.reload()
  await expect(page.locator('.app-shell')).toBeVisible({ timeout: 30_000 })
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await page.getByTestId('settings-nav-usage').click()
  await expect(page.getByTestId('usage-origin-outside')).toHaveAttribute('aria-checked', 'true')
  await page.getByTestId('usage-origin-all').click()
  await expect.poll(async () => money(await page.getByTestId('usage-total-cost').textContent())).toBeCloseTo(all, 0)
  expect(errors).toEqual([])
})
