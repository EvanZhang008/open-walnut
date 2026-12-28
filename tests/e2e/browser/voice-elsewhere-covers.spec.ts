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
 * The cases WebKit runs too are in voice-elsewhere-scenarios.ts.
 */
import { expect, test, type Page } from '@playwright/test'
import { folderRow, MailFixtureServer, PANE, showAllMail, warmMail } from './mail-review-helpers'
import { MOCK_SESSION_ID } from './mock-session-harness'
import { dropFakes } from './route-teardown'
import { framesDrawn } from './thread-close-motion-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import {
  BESIDE, card, columnOf, expectInFront, expectOn, expectOnRow, expectOverCovers, expectPressable, expectWhole, keysInFront,
  openSession, openVoice, SHOTS, TITLE, underCard, waitingCards, watchCardAndKeys,
} from './voice-elsewhere-helpers'
import { registerDialogScenario, registerPhoneWindowScenario, registerPictureScenario, registerUnsavedDialogScenario } from './voice-elsewhere-scenarios'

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

registerDialogScenario()

registerUnsavedDialogScenario()

registerPictureScenario()

registerPhoneWindowScenario()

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
