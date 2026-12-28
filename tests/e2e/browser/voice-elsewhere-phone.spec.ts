/**
 * The card that says voice is on in a phone's window (390 by 844), where it is one row under the
 * top bar that the page and every cover start below (VoiceElsewhereCard.tsx, corner-stack.tsx,
 * overlay-family.css "Covers under the card that says voice is on"):
 *
 *   1. what covers the keys from the session's own page (one of its views, a tall dialog, a picture
 *      shown large) is drawn with the row already there: nothing moves after its first frame.
 *      2026-12-28: the row came two looks later, about 0.3 to 0.5 s, and pushed the whole layer
 *      down under the finger;
 *   2. a tall dialog's title and close key and a viewer's close key start below the row, and the
 *      dialog ends inside the window (they began under the card);
 *   3. on another page the drawer and the Memory page start below the row and nothing scrolls by
 *      its height; a passing toast hangs under the row;
 *   4. the row's keys take a finger (44px, inside the row), and a sheet that dims by a child of
 *      its own (a task's status sheet) is dimmed whole: a tap on the bar's strip closes it.
 *
 * A mail attachment's viewer at this width is in voice-elsewhere-covers.spec.ts (the mail fixture
 * server). The fakes are the voice card spec's own (voice-elsewhere-helpers.ts).
 */
import { expect, test, type Page } from '@playwright/test'
import { dropFakes } from './route-teardown'
import { framesDrawn } from './thread-close-motion-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import {
  bar, boxOf, card, columnOf, expectFingerKeys, expectGreyedRow, expectInFront, expectOn, expectOnRow, expectOverCovers, expectPressable, expectStill, expectWhole, go,
  openSession, openVoice, overlapsCard, raiseToast, SHOTS, watchTop,
} from './voice-elsewhere-helpers'

test.skip(({ browserName }) => browserName !== 'chromium', 'the synthetic mic needs MediaRecorder')

test.afterEach(async ({ page }) => { await dropFakes(page) })

const PHONE = { width: 390, height: 844 }
/** The session's own layer on the phone: the one column the phone draws. */
const LAYER = '.main-page-session-column.is-mobile-active'
const topBar = (page: Page) => page.locator('.phone-topbar')
const layerTop = (page: Page) => page.locator(LAYER).evaluate((el) => Math.round(el.getBoundingClientRect().top))

test.describe('from the session\'s own page', () => {
  test.use({ viewport: PHONE })

  /** The session open as the phone draws it, voice on, its keys in front: no card. */
  async function sessionPage(page: Page, opts: { picture?: boolean; taskId?: string } = {}) {
    await openSession(page, opts)
    await openVoice(page)
    await expect(topBar(page)).toHaveAttribute('data-layer', 'session')
    await expectInFront(page)
    await expect(card(page)).toHaveCount(0)
  }

  test('one of the session\'s views opened over the chat is drawn with the row there, and Back takes both in one frame', async ({ page }) => {
    test.setTimeout(120_000)
    // A session of a task the fixture has: the bar's menu is the phone's way to the session's views.
    await sessionPage(page, { taskId: 'pw-task-changes' })
    const under = await layerTop(page)
    const frames = await watchTop(page, LAYER)
    await topBar(page).getByRole('button', { name: 'More actions' }).click()
    await page.getByTestId('phone-row-changed').click()
    await expect(topBar(page)).toHaveAttribute('data-layer', 'viewer', { timeout: 20_000 })
    await expectOnRow(page, 'Listening')
    await framesDrawn(page, 60)
    const row = await boxOf(card(page))
    // Every frame the view's layer was the top one: the row is there, and the page under the bar stands below it.
    const over = (await frames.drawn()).filter((frame) => frame.layer === 'viewer')
    expectStill(over, 'the view')
    expect(over[0]!.top).toBeGreaterThanOrEqual(row.y + row.h)
    expect(over[0]!.top).toBeGreaterThan(under)
    await expectWhole(page)
    await expectPressable(page)
    await expectFingerKeys(page)
    await page.screenshot({ path: `${SHOTS}/r2-phone-layer.png` })

    // The bar's Back: the view closes, and the row goes in that frame, not one later.
    const back = await watchTop(page, LAYER)
    await topBar(page).getByRole('button', { name: 'Back', exact: true }).click()
    await expect(topBar(page)).toHaveAttribute('data-layer', 'session')
    await expect(card(page)).toHaveCount(0)
    await expectInFront(page)
    await framesDrawn(page, 40)
    const after = (await back.drawn()).filter((frame) => frame.layer === 'session')
    expect(after.length).toBeGreaterThan(10)
    expect(after.filter((frame) => frame.card || frame.top !== under), JSON.stringify(after.slice(0, 12))).toEqual([])
    await expect(bar(page)).toHaveAttribute('data-phase', 'listening')
  })

  test('a tall dialog starts below the row from its first frame: its title and close key are in reach, and it ends inside the window', async ({ page }) => {
    test.setTimeout(120_000)
    await sessionPage(page)
    const help = page.locator('.shortcuts-help')
    const frames = await watchTop(page, '.shortcuts-help')
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press('?')
    await expect(help).toBeVisible()
    await expectOnRow(page, 'Listening')
    await framesDrawn(page, 60)
    expectStill(await frames.drawn(), 'the dialog')
    const row = await boxOf(card(page))
    const box = await boxOf(help)
    expect(box.y, 'the dialog starts below the row').toBeGreaterThanOrEqual(row.y + row.h)
    expect(box.y + box.h, 'and ends inside the window').toBeLessThanOrEqual(PHONE.height)
    const close = help.getByRole('button', { name: 'Close keyboard shortcuts' })
    expect(await overlapsCard(page, help.getByRole('heading').first())).toBe(false)
    expect(await overlapsCard(page, close)).toBe(false)
    await expectWhole(page)
    await expectOverCovers(page)
    await expectPressable(page)
    await expectFingerKeys(page)
    await page.screenshot({ path: `${SHOTS}/r2-phone-dialog.png` })
    // Its own close key takes the press: the dialog and the row go, and the keys are in front.
    await close.click()
    await expect(help).toHaveCount(0)
    await expect(card(page)).toHaveCount(0)
    await expectInFront(page)
    await expect(bar(page)).toHaveAttribute('data-phase', 'listening')
  })

  test('a picture shown large starts below the row from its first frame, and Back closes it', async ({ page }) => {
    test.setTimeout(120_000)
    await sessionPage(page, { picture: true })
    const picture = columnOf(page).locator('img[data-lightbox-src]').first()
    await expect(picture).toBeVisible({ timeout: 20_000 })
    const viewer = page.locator('.lightbox-overlay')
    const frames = await watchTop(page, '.lightbox-overlay .lightbox-close')
    await picture.click()
    await expect(viewer).toBeVisible()
    await expectOnRow(page, 'Listening')
    await framesDrawn(page, 60)
    expectStill(await frames.drawn(), 'the viewer\'s close key')
    expect(await overlapsCard(page, viewer.locator('.lightbox-close'))).toBe(false)
    expect(await overlapsCard(page, viewer.locator('.lightbox-image'))).toBe(false)
    const shown = await boxOf(viewer.locator('.lightbox-image'))
    expect(shown.y + shown.h).toBeLessThanOrEqual(PHONE.height)
    await viewer.locator('.lightbox-close').click({ trial: true, timeout: 5_000 })
    await expectWhole(page)
    await expectOverCovers(page)
    await expectPressable(page)
    await page.screenshot({ path: `${SHOTS}/r2-phone-viewer.png` })
    // Back, pressed for real: the viewer closes and the session is in front, voice as it was.
    await page.getByTestId('voice-elsewhere-back').click()
    await expect(viewer).toHaveCount(0)
    await expect(card(page)).toHaveCount(0)
    await expectInFront(page)
    await expect(bar(page)).toHaveAttribute('data-phase', 'listening')
  })

  test('a task\'s status sheet over its page is dimmed whole, the bar and the strip beside the row too, and a tap there closes it', async ({ page }) => {
    test.setTimeout(120_000)
    const TASK = 'pw-task-changes'
    // What this page writes to the fixture's task (a read mark) is answered here, never applied.
    await page.route(`**/api/tasks/${TASK}**`, (route) => {
      const asked = route.request()
      if (asked.method() === 'GET' || asked.method() === 'HEAD') return route.fallback()
      return route.fulfill({ json: { task: { id: TASK, ...(JSON.parse(asked.postData() || '{}') as object) } } })
    })
    await sessionPage(page, { taskId: TASK })
    await topBar(page).getByRole('button', { name: 'More actions' }).click()
    await page.locator('.task-kebab-menu').getByText('Task details', { exact: true }).click()
    const detail = page.locator('.task-detail-modal-overlay.is-phone-layer')
    await expect(detail).toBeVisible({ timeout: 20_000 })
    await expectOnRow(page, 'Listening')
    await page.getByTestId('phone-phase-row').click()
    const sheet = page.getByTestId('phone-phase-sheet')
    await expect(sheet.getByRole('option').first()).toBeVisible()
    const row = await boxOf(card(page))
    // The sheet dims by a child of its own, a key that closes it: it covers the whole window, the
    // bar and the row's strip too (it began below them: they stayed bright, and a tap there did nothing).
    const dim = sheet.locator('.phone-confirm-sheet-backdrop')
    expect(await boxOf(dim)).toEqual({ x: 0, y: 0, w: PHONE.width, h: PHONE.height })
    const lands = (x: number, y: number) => page.evaluate(([px, py]) => String(document.elementFromPoint(px!, py!)?.className ?? ''), [x, y])
    expect(await lands(PHONE.width / 2, 20), 'on the bar').toBe('phone-confirm-sheet-backdrop')
    expect(await lands(PHONE.width / 2, row.y + row.h + 24), 'under the row').toBe('phone-confirm-sheet-backdrop')
    // The row alone stays clear over it, and takes its presses.
    await expectOnRow(page, 'Listening')
    await expectOverCovers(page)
    await expectPressable(page)
    await expectFingerKeys(page)
    await page.screenshot({ path: `${SHOTS}/r3-phone-sheet-dimmed.png` })
    // A tap on the bar's strip closes the sheet, and only the sheet.
    await page.mouse.click(PHONE.width / 2, 20)
    await expect(sheet).toHaveCount(0)
    await expect(detail).toBeVisible()
    await expectOnRow(page, 'Listening')
    await expect(bar(page)).toHaveAttribute('data-phase', 'listening')
  })
})

test.describe('on another page', () => {
  // The phone's session page has no way to another page that keeps the session: the window is made a phone's there.
  test.use({ viewport: { width: 1440, height: 900 } })

  test('the drawer and the Memory page start below the row, nothing scrolls by its height, and a toast hangs under it', async ({ page }) => {
    test.setTimeout(120_000)
    // The drawer opened here stays on this page: the shared server's UI prefs never see it.
    await isolateUiPrefs(page)
    await openSession(page)
    await openVoice(page)
    await go(page, 'settings')
    await expectOn(page, 'Listening')
    await page.setViewportSize(PHONE)
    await expectOnRow(page, 'Listening')
    const row = await boxOf(card(page))
    // A finger tall, its keys' 44px targets inside it (they took a 28px tap).
    expect(row.h).toBeGreaterThanOrEqual(44)
    await expectFingerKeys(page)
    await page.screenshot({ path: `${SHOTS}/r3-phone-row-keys.png`, clip: { x: 0, y: 0, width: PHONE.width, height: 220 } })

    // The drawer, from its first frame.
    const HOME_ROW = '.app-shell-navigation .sidebar.open [data-testid="sidebar-core-app-home"]'
    const frames = await watchTop(page, HOME_ROW)
    await page.getByRole('button', { name: 'Menu', exact: true }).click()
    await expect(page.locator('.main-content[inert]')).toHaveCount(1)
    await framesDrawn(page, 40)
    const drawer = await frames.drawn()
    expectStill(drawer, 'the drawer\'s first row')
    expect(drawer[0]!.top).toBeGreaterThanOrEqual(row.y + row.h)
    expect(await boxOf(card(page))).toEqual(row)
    await expectPressable(page)
    await page.screenshot({ path: `${SHOTS}/r2-phone-drawer.png` })
    await page.keyboard.press('Escape')
    await expect(page.locator('.main-content[inert]')).toHaveCount(0)

    // The Memory page was sized by a fixed 48px for the bar: with the row up it scrolled by the row's height
    // (and by 12px whenever its list was longer than the window: 4px for a bottom padding of 16).
    await page.getByTestId('settings-nav-memory').click()
    await expect(page.locator('.memory-split-view')).toBeVisible({ timeout: 20_000 })
    await expectOnRow(page, 'Listening')
    expect(await boxOf(card(page))).toEqual(row)
    const scrollRoom = () => page.evaluate(() => [document.scrollingElement!, ...document.querySelectorAll('.main-content, .main-content-row, .app-content-area, .app-routed-page')]
      .map((el) => ({ box: el.className || el.tagName, over: el.scrollHeight - el.clientHeight }))
      .filter((scroller) => scroller.over > 1))
    expect(await scrollRoom(), 'nothing on the Memory page scrolls').toEqual([])
    const memory = await boxOf(page.locator('.memory-split-view'))
    expect(memory.y).toBeGreaterThanOrEqual(row.y + row.h)
    expect(memory.y + memory.h).toBeLessThanOrEqual(PHONE.height)

    // A passing toast hangs under the row, over the page; the row stays where it is.
    const toast = await raiseToast(page, 'phone row')
    expect((await boxOf(toast)).y).toBeGreaterThanOrEqual(row.y + row.h)
    expect(await boxOf(card(page))).toEqual(row)
    await expectWhole(page)
    await page.screenshot({ path: `${SHOTS}/r2-phone-row-toast-light.png` })
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
    await framesDrawn(page, 12)
    await expectWhole(page)
    await page.screenshot({ path: `${SHOTS}/r2-phone-row-toast-dark.png` })

    // Voice turned off and the row dismissed: the Memory page takes the row's room, and still nothing scrolls.
    await page.getByTestId('voice-elsewhere-off').click()
    await expectGreyedRow(page)
    await expectFingerKeys(page)
    await page.getByTestId('voice-elsewhere-dismiss').click()
    await expect(card(page)).toHaveCount(0)
    await framesDrawn(page, 12)
    expect(await scrollRoom(), 'nothing scrolls without the row').toEqual([])
    const after = await boxOf(page.locator('.memory-split-view'))
    expect(after.y).toBeLessThan(memory.y)
    expect(after.y + after.h).toBe(memory.y + memory.h)
  })
})
