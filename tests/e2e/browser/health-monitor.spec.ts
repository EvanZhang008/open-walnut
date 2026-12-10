/**
 * Settings > Walnut Health (HealthMonitorSection.tsx) against the fixture's real
 * monitor, seeded with a busy day (health-monitor-fixture.ts): the alarm list with
 * states, values and sparks, a row that opens to what Walnut did and its history,
 * Mute and Unmute round-tripping to the server, and the keyboard opening a row.
 */
import { test, expect, type Page } from '@playwright/test'
import { HEALTH_HOST, HEALTH_SPIKE_SIG } from './health-monitor-fixture'
import { signatureId } from '../../../src/core/health-monitor/log-alarms'
import { isolateUiPrefs } from './todo-panel-helpers'

async function openHealth(page: Page): Promise<void> {
  // Opening the sidebar is a synced layout pref: kept to this spec on the shared fixture.
  await isolateUiPrefs(page)
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  if ((await page.locator('.sidebar.collapsed').count()) > 0) await page.locator('.sidebar-collapse-btn').click()
  await page.locator('.sidebar-nav a[href^="/settings"]').click()
  await page.getByTestId('settings-nav-walnut-health').click()
  await expect(page.locator('#walnut-health')).toBeVisible({ timeout: 10_000 })
}

test.describe('Walnut Health', () => {
  test('lists the alarms, opens one to what Walnut did, and mutes it through the server', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await openHealth(page)
    const section = page.locator('#walnut-health')

    // the seeded alarms lead the list, in ALARM
    const link = section.locator(`tr[data-alarm="host.link{host=${HEALTH_HOST}}"]`)
    await expect(link).toBeVisible()
    await expect(link.locator('.health-pill')).toHaveText('Alarm')
    await expect(link).toContainText('Host link keeps dropping')
    await expect(link).toContainText(HEALTH_HOST)
    await expect(link.locator('.health-did')).toContainText('filed a fix task')
    await expect(link.locator('svg.health-spark path')).toHaveCount(1)
    // The seeded spike by its id: the shared fixture server's own log lines raise spike
    // alarms of their own as other specs run, each with the same title.
    const spike = section.locator(`tr[data-alarm="log.spike:${signatureId(HEALTH_SPIKE_SIG)}"]`)
    await expect(spike).toContainText('A log line far more often than usual')
    await expect(spike).toContainText(HEALTH_SPIKE_SIG)
    await expect(section.getByTestId('health-summary')).toContainText('in alarm')
    // with alarms seeded the count takes the alarm colour (a zero would read plain)
    await expect(section.locator('.health-count-ALARM')).toContainText(/^[1-9]\d* in alarm$/)
    // every built-in alarm has a row, the ones without data too
    expect(await section.locator('tr.health-row').count()).toBeGreaterThanOrEqual(12)

    // open the disk alarm: what Walnut did, its condition and its history
    const disk = section.locator('tr[data-alarm="disk.free"]')
    await disk.click()
    const detail = section.getByTestId('health-detail')
    await expect(detail).toContainText('Alarm when:')
    await expect(detail).toContainText('task-directory sweep')
    await expect(detail).toContainText('History')

    // mute round-trips to the server and back into the row
    await detail.getByRole('button', { name: 'Mute 24 hours' }).click()
    await expect(detail.getByRole('button', { name: 'Unmute' })).toBeVisible()
    await expect(disk.locator('.health-did')).toHaveText('Muted: no actions for now')
    const after = await page.request.get('/api/v1/health-monitor/alarms/disk.free')
    expect((await after.json()).held).toBe(true)
    await detail.getByRole('button', { name: 'Unmute' }).click()
    await expect(detail.getByRole('button', { name: 'Mute 24 hours' })).toBeVisible()
    expect((await (await page.request.get('/api/v1/health-monitor/alarms/disk.free')).json()).held).toBe(false)

    // the same row closes on a second click; the keyboard opens another
    await disk.click()
    await expect(section.getByTestId('health-detail')).toHaveCount(0)
    await link.focus()
    await page.keyboard.press('Enter')
    await expect(section.getByTestId('health-detail')).toContainText('filed a fix task')
    expect(errors).toEqual([])
  })

  // 2026-12-10: at 390 px the five fixed columns left the alarm no room (its name wrapped a word a line under the
  // "Now" header). A small pane renders three columns, and the opened row holds the other two.
  test('a narrow window keeps the alarm readable: three columns, the other two in the opened row', async ({ page }) => {
    await openHealth(page)
    const table = page.locator('#walnut-health table.health-table')
    await expect(table).toHaveAttribute('data-fit', 'mid')
    await expect(table.locator('thead th')).toHaveCount(5)

    await page.setViewportSize({ width: 420, height: 900 })
    // A phone-wide window shows the list first: the pane opens by its row.
    const nav = page.getByTestId('settings-nav-walnut-health')
    if (await nav.isVisible()) await nav.click()
    await expect(table).toHaveAttribute('data-fit', 'small')
    await expect(table.locator('thead th')).toHaveText(['State', 'Alarm', 'Now'])
    const widths = () => table.locator('thead th').evaluateAll((ths) => ths.map((th) => ({ w: Math.round(th.getBoundingClientRect().width), cut: th.scrollWidth > th.clientWidth + 1 })))
    const before = await widths()
    expect(before[1].w, 'the alarm column has room for a name').toBeGreaterThanOrEqual(120)
    expect(before.filter((c) => c.cut), 'no header is cut').toEqual([])

    // An opened row spans exactly the three columns: the columns keep their widths, and it holds what was left out.
    const link = table.locator(`tr[data-alarm="host.link{host=${HEALTH_HOST}}"]`)
    await link.click()
    const facts = page.getByTestId('health-small-facts')
    await expect(facts).toContainText('Last 24 h')
    await expect(facts).toContainText('Last action')
    await expect(facts).toContainText('filed a fix task')
    expect(await widths()).toEqual(before)
    const box = await table.evaluate((t) => ({ table: Math.round(t.getBoundingClientRect().width), card: Math.round(t.closest('.settings-group')!.getBoundingClientRect().width), scroll: t.scrollWidth }))
    expect(box.table, 'the table stays inside its card').toBeLessThanOrEqual(box.card)

    await page.setViewportSize({ width: 1280, height: 900 })
    await expect(table).toHaveAttribute('data-fit', 'mid')
    await expect(table.locator('thead th')).toHaveCount(5)
    await expect(page.getByTestId('health-small-facts')).toHaveCount(0)
  })

  /** Answer the page's reads of the monitor with its actions on or off (the server's own reads are left alone). */
  async function actionsSay(page: Page, on: boolean): Promise<void> {
    await page.route((url) => url.pathname === '/api/v1/health-monitor', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      // A read still in flight when the test ends has no page to answer: that is the end of the test, not a failure of it.
      const res = await route.fetch().catch(() => null)
      if (!res) return
      return route.fulfill({ response: res, json: { ...(await res.json()), actions: on } })
    })
  }

  test('on a server whose actions are off, the fix-task choice reads disabled and says why', async ({ page }) => {
    await actionsSay(page, false)
    await openHealth(page)
    const row = page.getByTestId('health-fix-tasks')
    await expect(row.getByRole('radiogroup', { name: 'When an alarm needs a fix' })).toHaveAttribute('aria-disabled', 'true')
    for (const id of ['health-fix-start', 'health-fix-record', 'health-fix-off']) await expect(row.getByTestId(id).locator('input')).toBeDisabled()
    await expect(row.getByTestId('health-fix-actions-off')).toHaveText('Actions are off on this server, so nothing new is filed or started. Last action shows what was done before.')
  })

  test('the fix-task switch shows the saved choice and changes it on the server, both ways', async ({ page }) => {
    await actionsSay(page, true)
    await openHealth(page)
    const row = page.getByTestId('health-fix-tasks')
    await expect(row.getByTestId('health-fix-actions-off')).toHaveCount(0)
    await expect(row).toContainText('When an alarm needs a fix')
    // What Walnut may still do today sits with the control that sets it, not in the counts line.
    await expect(row.getByTestId('health-fixes-today')).toContainText('Fix tasks today')
    await expect(page.getByTestId('health-summary')).not.toContainText('Fix tasks today')
    const read = async () => (await (await page.request.get('/api/v1/health-monitor')).json()).fixTasks
    const start = row.getByTestId('health-fix-start')
    const record = row.getByTestId('health-fix-record')
    await start.click()
    await expect.poll(read).toBe('start')
    await expect(start.locator('input')).toBeChecked()
    // the choice survives a fresh read of the page
    await page.getByRole('button', { name: 'Refresh' }).click()
    await expect(start.locator('input')).toBeChecked()
    await record.click()
    await expect.poll(read).toBe('record')
    await expect(record.locator('input')).toBeChecked()
  })
})
