import fs from 'node:fs/promises'
import { test, expect, type Page, type Response } from '@playwright/test'
import type { PageModuleWindow } from './page-modules'
import { isolateUiPrefs, presetPanelView } from './todo-panel-helpers'

const API = `http://localhost:${process.env.PW_TEST_PORT ?? 3457}`
const SHOTS = '/tmp/task-pin-first-level'

test.use({ viewport: { width: 1280, height: 850 } })
test.setTimeout(120_000)

async function openMenu(page: Page, id: string) {
  const row = page.locator(`.todo-panel-item[data-task-id="${id}"]`).first()
  await row.getByRole('button', { name: 'More actions' }).click()
  const menu = page.locator('.task-kebab-menu:visible')
  await expect(menu).toBeVisible()
  await expect(menu.getByTestId('kebab-group-pin').locator('.task-kebab-group-toggle')).toHaveCount(0)
  for (const tier of ['focus', 'satellite']) await expect(menu.getByTestId(`kebab-pin-${tier}`)).toBeVisible()
  return menu
}

test('first-level pin choices switch tiers, unpin, undo and keep custom names inside the menu', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await isolateUiPrefs(page)
  await presetPanelView(page, { section: 'all' })
  const title = `First-level pin ${Date.now()}`
  const created = await request.post('/api/tasks', { data: { title, source: 'local' } })
  expect(created.ok()).toBe(true)
  const { task } = await created.json()
  // Pin inheritance from the test runner's caller is not this test's starting state.
  expect((await request.delete(`/api/focus/tasks/${task.id}`)).ok()).toBe(true)
  const custom = await request.post('/api/focus/tiers', { data: { label: 'ExtendedCustomTierNameForWrapping' } })
  expect(custom.ok()).toBe(true)
  const tierId = (await custom.json()).tier.id
  const storedTier = async () => {
    const data = await (await request.get(`/api/tasks/${task.id}`)).json()
    return data.task.pinned ? (data.task.focus_tier ?? 'satellite') : null
  }
  let releaseHeld: (() => void) | undefined
  try {
    await page.setContent(`<a href="${API}/">Open Walnut</a>`)
    await page.getByRole('link', { name: 'Open Walnut', exact: true }).click()
    await page.waitForLoadState('load') // the dev server holds load until the console's modules are in
    await page.locator('.todo-search-input').fill(title)
    let menu = await openMenu(page, task.id)
    await expect(menu.getByTestId('kebab-unpin')).toHaveCount(0)
    await expect(menu.locator('[aria-pressed="true"]')).toHaveCount(0)
    // A pin and its chosen tier share one request, even when that write is held.
    let releasePin!: () => void
    const held = new Promise<void>((resolve) => { releasePin = resolve; releaseHeld = resolve })
    let enteredPin!: () => void
    const pinEntered = new Promise<void>((resolve) => { enteredPin = resolve })
    let tierRequests = 0
    await page.route(`**/api/focus/tasks/${task.id}/tier`, async route => { tierRequests++; await route.continue() })
    await page.route('**/api/focus/batch', async route => {
      const response = await route.fetch()
      enteredPin()
      await held
      await route.fulfill({ response })
    })
    await menu.getByTestId('kebab-pin-focus').click()
    await expect(menu).toHaveCount(0)
    await pinEntered
    expect(tierRequests).toBe(0)
    // Undo before the write answers must survive a fresh list read and the delayed response.
    await page.keyboard.press('ControlOrMeta+z')
    menu = await openMenu(page, task.id)
    await expect(menu.getByTestId('kebab-unpin')).toHaveCount(0)
    await expect(menu.locator('.task-kebab-tier-options [aria-pressed="true"]')).toHaveCount(0)
    await page.keyboard.press('Escape')
    // The server already applied the pin, but its answer is held from the browser.
    expect(await storedTier()).toBe('focus')
    const listAnswered = page.waitForResponse(response => new URL(response.url()).pathname === '/api/tasks' && response.request().method() === 'GET')
    await page.evaluate(async () => {
      const { wsClient } = await (window as unknown as PageModuleWindow).__walnutPageModules['/src/api/ws.ts']()
      await wsClient.resync('pull')
    })
    const listResponse = await listAnswered
    expect(listResponse.ok()).toBe(true)
    expect((await listResponse.json()).tasks.find((row: { id: string }) => row.id === task.id)?.pinned).toBe(true)
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    menu = await openMenu(page, task.id)
    await expect(menu.getByTestId('kebab-unpin')).toHaveCount(0)
    await expect(menu.locator('.task-kebab-tier-options [aria-pressed="true"]')).toHaveCount(0)
    await page.keyboard.press('Escape')
    // Both writes are batches (pin-restore.ts, 2026-12-07): the pin names its tier, and its Undo,
    // sent once the pin has answered, takes exactly this task off the board (tier null, no family).
    const batchOf = (response: Response) => response.url().endsWith('/api/focus/batch') && response.request().method() === 'POST'
      ? response.request().postDataJSON() as { task_ids: string[]; tier: string | null; family?: boolean }
      : null
    const pinAnswered = page.waitForResponse(response => { const body = batchOf(response); return !!body && body.tier !== null })
    const undoAnswered = page.waitForResponse(response => {
      const body = batchOf(response)
      return !!body && body.tier === null && body.family === false && body.task_ids.length === 1 && body.task_ids[0] === task.id
    })
    releasePin()
    expect((await pinAnswered).ok()).toBe(true)
    expect((await undoAnswered).ok()).toBe(true)
    await expect.poll(storedTier).toBeNull()
    await expect.poll(async () => (await request.get(`/api/focus/tasks`)).json().then(data => data.pinned_tasks.includes(task.id))).toBe(false)
    expect(tierRequests).toBe(0)
    await page.unroute('**/api/focus/batch')
    await page.unroute(`**/api/focus/tasks/${task.id}/tier`)
    menu = await openMenu(page, task.id)
    await menu.getByTestId('kebab-pin-focus').click()
    await expect.poll(storedTier).toBe('focus')
    for (const tier of [tierId, 'satellite']) {
      menu = await openMenu(page, task.id)
      await expect(menu.locator('.task-kebab-tier-options [aria-pressed="true"]')).toHaveCount(tier === tierId ? 1 : 0)
      if (tier === tierId) {
        await menu.getByTestId('kebab-pin-more').click()
        await page.getByTestId('task-pin-flyout').getByTestId(`kebab-pin-option-${tier}`).click()
      } else await menu.getByTestId(`kebab-pin-${tier}`).click()
      await expect.poll(storedTier).toBe(tier)
    }
    menu = await openMenu(page, task.id)
    await expect(menu.getByTestId('kebab-pin-satellite')).toHaveAttribute('aria-pressed', 'true')
    await fs.mkdir(SHOTS, { recursive: true })
    await menu.screenshot({ path: `${SHOTS}/first-level.png` })
    await expect(menu.getByTestId('kebab-unpin')).toHaveCount(0)
    await menu.getByTestId('kebab-pin-satellite').click()
    await expect.poll(storedTier).toBeNull()
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(storedTier).toBe('satellite')
    // The old shortcut still works: pressing the current tier unpins too.
    menu = await openMenu(page, task.id)
    await menu.getByTestId('kebab-pin-satellite').click()
    await expect.poll(storedTier).toBeNull()

    await page.setViewportSize({ width: 800, height: 500 })
    menu = await openMenu(page, task.id)
    await menu.getByTestId('kebab-pin-more').click()
    const flyout = page.getByTestId('task-pin-flyout')
    await flyout.getByTestId(`kebab-pin-option-${tierId}`).scrollIntoViewIfNeeded()
    const flyoutFit = await flyout.evaluate(el => { const box = el.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight })
    expect(flyoutFit).toBe(true)
    await page.keyboard.press('Escape')
    await expect(flyout).toHaveCount(0)
    const fit = await menu.evaluate((el) => {
      const box = el.getBoundingClientRect()
      return { left: box.left >= 0, right: box.right <= innerWidth, top: box.top >= 0, bottom: box.bottom <= innerHeight, noHorizontalScroll: el.scrollWidth <= el.clientWidth + 1 }
    })
    expect(fit).toEqual({ left: true, right: true, top: true, bottom: true, noHorizontalScroll: true })
    await page.keyboard.press('Escape')
    menu = await openMenu(page, task.id)
    await menu.getByTestId('kebab-pin-focus').click()
    await expect.poll(storedTier).toBe('focus')
    await expect(page.locator('.task-kebab-menu')).toHaveCount(0)
    expect(errors).toEqual([])
  } finally {
    releaseHeld?.()
    // A test that timed out has closed its page: the cleanup on the server below still runs.
    await page.unroute('**/api/focus/batch').catch(() => {})
    await request.delete(`/api/focus/tasks/${task.id}`)
    await request.delete(`/api/tasks/${task.id}?force=true`)
    await request.delete(`/api/focus/tiers/${tierId}`)
  }
})
