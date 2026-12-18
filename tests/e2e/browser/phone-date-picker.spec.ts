/**
 * On a phone the date picker takes a finger (C19): its quick pills, the month's two steps and every
 * day offer 44 px each way, and no control's 44 px reaches over a neighbour.
 *
 * 2026-12-18, the UI audit at 393 px: the task detail's Due picker was portalled outside the phone
 * layer, so its pills were 28 px tall with 6 px between their rows, a day 45x26 and a month step
 * 24x24: 44 controls under a finger's size.
 *
 * iPhone 15 emulation. First load is a `goto`; the rest are taps. The task is made over the
 * fixture's REST API in a project of its own and deleted after.
 */
import { expect, test, type Page } from '@playwright/test'
import { isolateUiPrefs } from './todo-panel-helpers'
import { presetPanelDesign } from './status-section-helpers'
import { PHONE, findSmallTargets, menuButton } from './phone-helpers'

test.use({
  viewport: PHONE.viewport,
  screen: PHONE.screen,
  deviceScaleFactor: PHONE.deviceScaleFactor,
  isMobile: true,
  hasTouch: true,
  userAgent: PHONE.userAgent,
})
test.setTimeout(180_000)

const PROJECT = 'Picker probe'
const created: string[] = []
test.afterEach(async ({ page }) => {
  for (const id of created.splice(0)) await page.request.delete(`/api/tasks/${id}?force=true`).catch(() => {})
})

const row = (page: Page, title: string) => page.locator('.todo-panel .todo-panel-item', { has: page.locator('.todo-item-title', { hasText: title }) }).first()

/** Home on a phone, a task of this spec's own, its detail open. */
async function openDetail(page: Page, title: string) {
  await isolateUiPrefs(page)
  // By project: the new row stands in its own project, folded on a first visit.
  await presetPanelDesign(page, 'project')
  await page.addInitScript(() => { try { localStorage.setItem('open-walnut-home-chat-visible', 'false') } catch { /* storage off */ } })
  await page.goto('/')
  await expect(menuButton(page)).toBeVisible({ timeout: 60_000 })
  await expect(page.locator('.todo-search-input')).toBeVisible({ timeout: 30_000 })
  // pinned:false keeps the new task in its project's list (a new task lands in Focus otherwise).
  const res = await page.request.post('/api/tasks', { data: { source: 'local', pinned: false, title, project: PROJECT } })
  expect(res.ok(), await res.text()).toBe(true)
  created.push(((await res.json()) as { task: { id: string } }).task.id)
  const header = page.locator('.todo-panel .todo-group-project-header', { has: page.locator('.todo-group-project-name', { hasText: new RegExp(`^${PROJECT}$`) }) }).first()
  await expect(header).toBeVisible({ timeout: 20_000 })
  await header.scrollIntoViewIfNeeded()
  if (/to expand/.test((await header.getAttribute('title')) ?? '')) await header.tap({ position: { x: 48, y: 22 } })
  const r = row(page, title)
  await expect(r).toBeVisible({ timeout: 15_000 })
  await r.scrollIntoViewIfNeeded()
  await r.locator('.todo-item-title').tap()
  const detail = page.locator('.task-detail-modal-overlay.is-phone-layer')
  await expect(detail).toBeVisible({ timeout: 15_000 })
  return detail
}

/**
 * What a finger can reach: the picker inside the window, no sideways scroll in it (a month wider
 * than its layer hid Saturday and Next month behind one), its last column and Next month in its box.
 */
function reach(page: Page) {
  return page.locator('.dp-popover').evaluate((el) => {
    const b = el.getBoundingClientRect()
    const inBox = (x: Element | null | undefined) => { const r = x?.getBoundingClientRect(); return !!r && r.left >= b.left - 0.5 && r.right <= b.right + 0.5 }
    const days = el.querySelectorAll('[data-testid="dp-month-day"]')
    return {
      inWindow: b.left >= -0.5 && b.right <= window.innerWidth + 0.5 && b.top >= -0.5 && b.bottom <= window.innerHeight + 0.5,
      sideways: el.scrollWidth > el.clientWidth + 1,
      nextMonthIn: inBox(el.querySelector('[data-testid="dp-month-next"]')),
      lastDayIn: inBox(days[days.length - 1]),
    }
  })
}

test('C19: the Due picker gives every pill, month step and day a finger target, and a tapped day is the due date', async ({ page }) => {
  const detail = await openDetail(page, `Picker probe ${test.info().project.name} ${Date.now().toString(36)}`)
  const due = detail.locator('.dp-trigger[title="Set due"]')
  await due.scrollIntoViewIfNeeded()
  await due.tap()
  const picker = page.locator('.dp-popover')
  await expect(picker).toBeVisible({ timeout: 10_000 })
  await expect(picker).toHaveClass(/is-phone-layer/)

  // Every control: 44 px each way in hit testing, none taken by a neighbour's target. Read once the
  // popover is placed (it is measured, then moved into the window).
  await expect.poll(() => findSmallTargets(page, '.dp-popover', undefined, { covered: true }), { timeout: 15_000 }).toEqual([])
  const days = picker.getByTestId('dp-month-day')
  const dayBox = (await days.first().boundingBox())!
  expect(dayBox.height, 'a day is 44 px tall').toBeGreaterThanOrEqual(43.5)
  expect(dayBox.width, 'a day is 44 px wide').toBeGreaterThanOrEqual(43.5)
  expect(await reach(page), 'the picker is inside the window, never scrolls sideways, and its last column and Next month are in it').toEqual({ inWindow: true, sideways: false, nextMonthIn: true, lastDayIn: true })

  // A tapped day is the due date, and the picker closes.
  const day = days.last()
  await day.scrollIntoViewIfNeeded()
  await day.tap()
  await expect(picker).toHaveCount(0)
  await expect(detail.locator('.dp-trigger[title^="Due:"]')).toBeVisible({ timeout: 10_000 })
})

test.describe('on the narrowest phone (320 px)', () => {
  test.use({ viewport: { width: 320, height: 568 }, screen: { width: 320, height: 568 } })

  // Seven 44 px days do not fit 320 px: the days are narrower there, and none is cut off.
  test('the month fits the window: no sideways scroll, Saturday and Next month in reach', async ({ page }) => {
    const detail = await openDetail(page, `Picker probe narrow ${test.info().project.name} ${Date.now().toString(36)}`)
    const due = detail.locator('.dp-trigger[title="Set due"]')
    await due.scrollIntoViewIfNeeded()
    await due.tap()
    const picker = page.locator('.dp-popover')
    await expect(picker).toBeVisible({ timeout: 10_000 })
    await expect(picker).toHaveClass(/is-phone-layer/)
    await expect.poll(() => reach(page), { timeout: 15_000 }).toMatchObject({ sideways: false, nextMonthIn: true, lastDayIn: true })
    const box = (await picker.boundingBox())!
    expect(box.x, 'inside the window on the left').toBeGreaterThanOrEqual(0)
    expect(box.x + box.width, 'inside the window on the right').toBeLessThanOrEqual(320.5)
    const day = (await picker.getByTestId('dp-month-day').first().boundingBox())!
    expect(day.height, 'a day is still 44 px tall').toBeGreaterThanOrEqual(43.5)
    // Next month answers a tap.
    const month = picker.getByTestId('dp-month')
    const before = await month.getAttribute('data-month')
    await picker.getByTestId('dp-month-next').tap()
    await expect(month).not.toHaveAttribute('data-month', before!)
  })
})
