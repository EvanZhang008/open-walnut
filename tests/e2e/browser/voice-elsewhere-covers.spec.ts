/**
 * The card that says voice is on against what covers the page (VoiceElsewhereCard.tsx). A microphone
 * is open while it is up, so the person must always be able to read it and reach "Turn off voice":
 *
 *   1. a card that waits for an answer, lying over the voice keys, brings the voice card too (with
 *      no way back to draw: the session is in front);
 *   2. a dialog's mask does not dim it, and its keys take the press: Back closes the dialog, and
 *      a dialog that keeps itself open for unsaved words keeps them, with the page it stands on;
 *   3. the picture viewer and a mail attachment opened in Walnut do not paint over it;
 *   4. in a 390px window it is a row of its own under the top bar: the page and the notification
 *      center start below it.
 * Over a mask it is its one row (2026-12-28: the card lay over the lower left of a large dialog).
 *
 * 2026-12-27: each of the four was the other way. The phone's covers and layers are in
 * voice-elsewhere-phone.spec.ts, the other notices of the corner in voice-elsewhere-notices.spec.ts. The fakes are the voice card spec's own
 * (voice-elsewhere-helpers.ts); the mail attachment is read on the mail specs' own fixture server.
 */
import { expect, test, type Page } from '@playwright/test'
import { folderRow, MailFixtureServer, PANE, showAllMail, warmMail } from './mail-review-helpers'
import { MOCK_SESSION_ID } from './mock-session-harness'
import { dropFakes } from './route-teardown'
import { framesDrawn } from './thread-close-motion-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import {
  bar, BESIDE, boxOf, card, caughtByCard, columnOf, expectGreyedRow, expectInFront, expectOn, expectOnRow, expectOverCovers, expectPressable, expectWhole, go, keysInFront,
  openSession, openVoice, SHOTS, TITLE, underCard, waitingCards, watchCardAndKeys,
} from './voice-elsewhere-helpers'

test.skip(({ browserName }) => browserName !== 'chromium', 'the synthetic mic needs MediaRecorder')
test.use({ viewport: { width: 1440, height: 900 } })

test.afterEach(async ({ page }) => { await dropFakes(page) })

test('a card that waits for an answer over the voice keys brings the voice card, which stays still and goes with it', async ({ page }) => {
  test.setTimeout(120_000)
  // The task panel hidden here stays on this page: the shared server's UI prefs never see it.
  await isolateUiPrefs(page)
  const waiting = await waitingCards(page)
  // The voice session in the first of two columns, the task panel away: its composer ends near the corner.
  await openSession(page, { columns: [MOCK_SESSION_ID, BESIDE] })
  await page.locator('.todo-panel-toolbar .todo-panel-hide').click()
  await openVoice(page)
  await expectInFront(page)
  await expect(card(page)).toHaveCount(0)

  await waiting.show('apr-voice-keys')
  const waitingCard = page.getByTestId('corner-stack').locator('[data-testid="approval-card"]')
  await expect(waitingCard).toHaveCount(1, { timeout: 15_000 })
  // The window as narrow as it takes for that card to lie over the middle of the voice keys.
  for (const width of [1440, 1280, 1100, 1000, 900]) {
    await page.setViewportSize({ width, height: 900 })
    await framesDrawn(page, 12)
    if (!(await keysInFront(page))) break
  }
  expect(await keysInFront(page), 'the waiting card lies over the voice keys').toBe(false)

  const watch = await watchCardAndKeys(page)
  // Its session is in front, under that card alone: there is nowhere to go back to, so no such key.
  await expectOn(page, 'Listening', TITLE, { back: false })
  await expectWhole(page)
  await expectPressable(page)
  await expect(waitingCard).toBeVisible()
  // The voice card's coming moves and may shorten the other notices: it must not go and come for that.
  await framesDrawn(page, 180)
  await page.screenshot({ path: `${SHOTS}/cover-waiting-card.png` })
  const seen = await watch.ended()
  expect(seen.filter((now, i) => now.card && !seen[i - 1]?.card), JSON.stringify(seen)).toHaveLength(1)
  expect(seen.at(-1)!.card, JSON.stringify(seen)).toBe(true)

  // Answered: both cards go, and the keys are in front again with voice as it was.
  await waiting.clear('apr-voice-keys')
  await expect(waitingCard).toHaveCount(0, { timeout: 15_000 })
  await expect(card(page)).toHaveCount(0)
  await expectInFront(page)
  await expect(columnOf(page).getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening')
})

test('a dialog open over the session: the voice card is one row over its mask, Back closes the dialog, and Turn off takes the press', async ({ page }) => {
  test.setTimeout(90_000)
  await openSession(page)
  await openVoice(page)
  const help = page.locator('.shortcuts-help')
  const openHelp = async () => {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press('?')
    await expect(help).toBeVisible()
    await expectOnRow(page, 'Listening')
  }
  await openHelp()
  await expectWhole(page)
  await expectOverCovers(page)
  await expectPressable(page)
  // The dialog is still the dialog: over the page, and its own close key takes a press.
  await help.getByRole('button', { name: 'Close keyboard shortcuts' }).click({ trial: true, timeout: 5_000 })
  await page.screenshot({ path: `${SHOTS}/r2-desktop-dialog.png` })
  // One mark between the row's words, the same before the status's word and before the task
  // (it read "Listening Fix the login redirect").
  const marks = await card(page).evaluate((el) => ['.wn-notice-row-word', '.wn-notice-line'].map((part) => getComputedStyle(el.querySelector(part)!, '::before').content))
  expect(marks[0]).toMatch(/\u00b7/)
  expect(marks[1]).toBe(marks[0])
  await card(page).screenshot({ path: `${SHOTS}/r3-desktop-row-separator.png` })
  // Back, pressed for real: the dialog closes, and the session is in front with voice as it was.
  await page.getByTestId('voice-elsewhere-back').click()
  await expect(help).toHaveCount(0)
  await expect(card(page)).toHaveCount(0)
  await expectInFront(page)
  await expect(bar(page)).toHaveAttribute('data-phase', 'listening')

  // Turn off, pressed for real: the row greys where it stands, the dialog still open.
  await openHelp()
  const at = await boxOf(card(page))
  await page.getByTestId('voice-elsewhere-off').click()
  await expectGreyedRow(page)
  await expectOverCovers(page)
  const greyed = await boxOf(card(page))
  expect({ x: greyed.x, y: greyed.y, h: greyed.h }).toEqual({ x: at.x, y: at.y, h: at.h })
  await expect(help).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(help).toHaveCount(0)
  await expect(card(page)).toHaveCount(0)
})

test('Back with a dialog that keeps itself open for unsaved words: the words, the dialog and its page stay, and Back again once it is closed goes to the session', async ({ page, request }) => {
  // 2026-12-28: Back asked every dialog to close and then went to the session whatever they answered.
  // A node's Memory & instructions keeps itself open while its words are not saved: the app went
  // Home all the same, the Org page was taken down and the words with it, with no question.
  test.setTimeout(180_000)
  // The fixture is shared: an Org node of this test's own, removed at its end.
  const stamp = `${Date.now().toString(36)}${process.pid.toString(36)}`
  const name = `Heron ${stamp}`
  const made = await request.post('/api/v1/org/vps', { data: { name } })
  expect(made.ok(), await made.text()).toBe(true)
  const nodeId = ((await made.json()) as { task: { id: string } }).task.id
  try {
    // What the Org page keeps of its view stays on this page: the shared server's UI prefs never see it.
    await isolateUiPrefs(page)
    await openSession(page)
    await openVoice(page)
    await page.getByTestId('sidebar-org').click()
    await expect(page.getByTestId('org-page')).toBeVisible({ timeout: 30_000 })
    await expectOn(page, 'Listening')
    await page.getByTestId('org-search').fill(stamp)
    const channel = page.getByTestId('org-channel').filter({ hasText: stamp }).first()
    await channel.click()
    await expect(channel).toHaveAttribute('aria-selected', 'true')
    await page.getByTestId('org-detail-chat-tools').locator('.task-kebab-btn').click()
    await page.locator('.task-kebab-menu').getByTestId('kebab-memory-instructions').click()
    const panel = page.getByTestId('agent-memory-panel')
    await expect(panel).toBeVisible()
    // Read from the server before it is typed into.
    await expect(panel.getByTestId('am-instructions-source')).toBeVisible({ timeout: 30_000 })
    const WORDS = 'Water the herbs before nine, and say which bed was dry.'
    const box = panel.getByTestId('am-instructions')
    await box.fill(WORDS)
    await expect(panel.getByTestId('am-save')).toBeEnabled()
    await expectOnRow(page, 'Listening')
    await expectOverCovers(page)

    // Back, pressed for real: the dialog keeps itself open, so nothing goes anywhere.
    await page.getByTestId('voice-elsewhere-back').click()
    await framesDrawn(page, 90)
    await expect(panel).toBeVisible()
    await expect(box).toHaveValue(WORDS)
    await expect(page.getByTestId('org-page')).toBeVisible()
    await expectOnRow(page, 'Listening')
    await expectPressable(page)
    await page.screenshot({ path: `${SHOTS}/r3-back-keeps-dirty-dialog.png` })

    // The dialog's own Cancel drops the words, as it says. The Back pressed before does not go on
    // by itself: the page stays, and the card is the card again.
    await panel.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(panel).toHaveCount(0)
    await framesDrawn(page, 90)
    await expect(page.getByTestId('org-page')).toBeVisible()
    await expectOn(page, 'Listening')
    // Back again, nothing in its way: the session, voice as it was.
    await page.getByTestId('voice-elsewhere-back').click()
    await expect(card(page)).toHaveCount(0)
    await expectInFront(page)
    await expect(bar(page)).toHaveAttribute('data-phase', 'listening')
  } finally {
    for (let i = 0; i < 10; i++) {
      const gone = await request.delete(`/api/tasks/${nodeId}?force=true`)
      if (gone.ok() || gone.status() === 404) break
      await framesDrawn(page, 30).catch(() => undefined)
    }
    await request.delete(`/api/v1/projects/${encodeURIComponent(name)}`).catch(() => undefined)
  }
})

test('a picture shown large over the session: the voice card stands over the viewer, and Back closes it', async ({ page }) => {
  test.setTimeout(90_000)
  await openSession(page, { picture: true })
  await openVoice(page)
  const picture = columnOf(page).locator('img[data-lightbox-src]').first()
  await expect(picture).toBeVisible({ timeout: 20_000 })
  const viewer = page.locator('.lightbox-overlay')
  await picture.click()
  await expect(viewer).toBeVisible()
  await expectOnRow(page, 'Listening')
  await expectWhole(page)
  await expectOverCovers(page)
  await expectPressable(page)
  await page.screenshot({ path: `${SHOTS}/cover-picture.png` })
  // The viewer closes as before, and takes the card with it.
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)
  await expect(card(page)).toHaveCount(0)
  await expectInFront(page)
  // Open again, and Back pressed for real: the viewer closes and the session is in front.
  await picture.click()
  await expect(viewer).toBeVisible()
  await expectOnRow(page, 'Listening')
  await page.getByTestId('voice-elsewhere-back').click()
  await expect(viewer).toHaveCount(0)
  await expect(card(page)).toHaveCount(0)
  await expectInFront(page)
  await expect(bar(page)).toHaveAttribute('data-phase', 'listening')
})

test('a 390px window: the page and the notification center start below the card, and come back up when it goes', async ({ page }) => {
  test.setTimeout(90_000)
  await openSession(page)
  await openVoice(page)
  await go(page, 'settings')
  await expectOn(page, 'Listening')
  await page.setViewportSize({ width: 390, height: 844 })
  await expectWhole(page)
  // Nothing of the page is under the card, and the bar over it stays in reach.
  await expect.poll(() => underCard(page)).toEqual([])
  expect(await caughtByCard(page, '.phone-topbar button')).toEqual([])
  const row = await boxOf(card(page))
  const pageTop = () => page.locator('.app-shell-navigation .main-content').evaluate((el) => Math.round(parseFloat(getComputedStyle(el).paddingTop)))
  expect(await pageTop()).toBeGreaterThanOrEqual(row.y + row.h)
  await page.screenshot({ path: `${SHOTS}/phone-page.png` })

  // The notification center: its sections and its first rows are below the card too.
  await page.locator('.phone-topbar').getByRole('button', { name: /^Notifications/ }).click()
  const center = page.locator('.notification-panel')
  await expect(center).toBeVisible()
  await expectWhole(page)
  await expectPressable(page)
  expect(await boxOf(card(page))).toEqual(row)
  await expect.poll(() => underCard(page)).toEqual([])
  expect((await center.boundingBox())!.y).toBeGreaterThanOrEqual(row.y + row.h)
  await page.screenshot({ path: `${SHOTS}/phone-center.png` })
  await page.keyboard.press('Escape')
  await expect(center).toBeHidden()

  // Turned off, the card greys in the same row; cleared, its row goes and the page starts under the bar again.
  await page.getByTestId('voice-elsewhere-off').click()
  await expectGreyedRow(page)
  expect(await boxOf(card(page))).toEqual(row)
  await page.getByTestId('voice-elsewhere-dismiss').click()
  await expect(card(page)).toHaveCount(0)
  const barEnd = await page.locator('.phone-topbar').evaluate((el) => Math.round(el.getBoundingClientRect().bottom))
  await expect.poll(pageTop).toBe(barEnd)
})

test.describe('a mail attachment opened in Walnut', () => {
  const WRITER = 'fixture:ctx-writer@example.invalid'
  /** The fixture's mail with a picture attached (mail-attachments.spec.ts reads the same one). */
  const MAIL = 'INBOX:12:1'
  const PICTURE = '3'
  const server = new MailFixtureServer()
  let port = 0

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(300_000)
    port = (await server.start({ PW_MAIL_ATTACHMENTS: '1', PW_MAIL_DENSE: '' })).port
    await warmMail(browser, port)
  })
  test.afterAll(async () => { await server.stop() })

  const openPicture = async (page: Page) => {
    await expect(folderRow(page, WRITER, 'INBOX')).toHaveCount(1, { timeout: 90_000 })
    await folderRow(page, WRITER, 'INBOX').click()
    const mail = page.locator(`.mail-row[data-account-id="${WRITER}"][data-message-id="${MAIL}"]`)
    await expect(mail).toBeVisible({ timeout: 90_000 })
    await mail.click()
    await expect(page.getByTestId('mail-reader')).toHaveAttribute('data-message-id', MAIL, { timeout: 60_000 })
    await page.locator(`[data-testid="mail-attachment"][data-attachment-id="${PICTURE}"]`).click()
  }

  test('the voice card stands over the viewer', async ({ page }) => {
    test.setTimeout(240_000)
    // This mail is read on arrival and the Inbox opens Grouped (unread only): the flat list, per page.
    await showAllMail(page)
    await openSession(page, { origin: `http://127.0.0.1:${port}` })
    await openVoice(page)
    if (await page.locator('.sidebar.collapsed').count()) await page.locator('.sidebar-collapse-btn').click()
    await page.getByTestId('sidebar-core-app-mail').click()
    await expect(page.locator(PANE)).toBeVisible({ timeout: 90_000 })
    await expectOn(page, 'Listening')
    await openPicture(page)
    const viewer = page.getByTestId('mail-attachment-viewer')
    await expect(viewer).toBeVisible()
    await expect(viewer).toHaveAttribute('data-kind', 'image')
    await expect(viewer.locator('img').first()).toBeVisible({ timeout: 30_000 })
    await expectOnRow(page, 'Listening')
    await expectWhole(page)
    await expectOverCovers(page)
    await expectPressable(page)
    await page.screenshot({ path: `${SHOTS}/cover-mail.png` })
    // The viewer closes as before; the card stays, the session's page being away.
    await page.keyboard.press('Escape')
    await expect(viewer).toHaveCount(0)
    await expectOn(page, 'Listening')

    // Opened again, in a 390px window: the viewer's own bar and its close key start below the card's row.
    await page.locator(`[data-testid="mail-attachment"][data-attachment-id="${PICTURE}"]`).click()
    await expect(viewer.locator('img').first()).toBeVisible({ timeout: 30_000 })
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(viewer).toBeVisible()
    await expectOnRow(page, 'Listening')
    expect(await underCard(page), 'nothing of the viewer under the card').toEqual([])
    await expectPressable(page)
    await page.screenshot({ path: `${SHOTS}/r2-phone-mail-viewer.png` })
    // Its own close key takes the press; the row stays, the session's page being away.
    await viewer.getByTestId('mail-attachment-close').click()
    await expect(viewer).toHaveCount(0)
    await expectOnRow(page, 'Listening')
  })
})
