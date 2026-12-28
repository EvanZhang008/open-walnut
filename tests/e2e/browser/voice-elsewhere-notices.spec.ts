/**
 * The card that says voice is on beside the other notices of the corner, and with a second
 * conversation open (VoiceElsewhereCard.tsx, corner-stack.tsx):
 *
 *   1. a toast lying over the voice keys brings the voice card, which lifts the toast off the keys
 *      and must not go and come for that; the toast closed by its own key, both go;
 *   2. under a dialog's mask the voice card stands alone: a card that waits for an answer is never
 *      drawn over a dialog (2026-12-28: it could be pressed past a modal one);
 *   3. voice opened in a second session while one is open: both stay open, and each microphone is
 *      shown by its own keys or its own card, which turns off the one it names; two rows under a
 *      dialog each show their task whole;
 *   4. the window narrowed to a phone's, which mounts one session column: the other panel goes
 *      and its conversation ends with it, so one microphone is open and one row says so.
 *
 * The fakes are the voice card spec's own (voice-elsewhere-helpers.ts). The cases WebKit runs too
 * are in voice-elsewhere-scenarios.ts.
 */
import { expect, test } from '@playwright/test'
import { MOCK_SESSION_ID } from './mock-session-harness'
import { dropFakes } from './route-teardown'
import { framesDrawn } from './thread-close-motion-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import {
  bar, BESIDE, besideOf, card, columnOf, expectInFront, expectOn, expectOnRow, expectPressable, expectWhole, go,
  openSession, openVoice, raiseToast, SHOTS, TITLE, watchCardAndKeys,
} from './voice-elsewhere-helpers'
import { registerAloneUnderDialogScenario, registerTwoVoicesScenario } from './voice-elsewhere-scenarios'

test.skip(({ browserName }) => browserName !== 'chromium', 'the synthetic mic needs MediaRecorder')
test.use({ viewport: { width: 1440, height: 900 } })

/** A window's width at which a toast of the corner reaches over the voice keys of the first of two columns. */
const NARROW = 1100

test.afterEach(async ({ page }) => { await dropFakes(page) })

test('a toast over the voice keys brings the voice card, which stays still while the toast shows and goes when it is closed', async ({ page }) => {
  test.setTimeout(120_000)
  // The task panel hidden here stays on this page: the shared server's UI prefs never see it.
  await isolateUiPrefs(page)
  // The voice session in the first of two columns, the task panel away: its composer ends near the corner.
  await openSession(page, { columns: [MOCK_SESSION_ID, BESIDE] })
  await page.locator('.todo-panel-toolbar .todo-panel-hide').click()
  // A window narrow enough for a notice of the corner to lie over the middle of the voice keys.
  await page.setViewportSize({ width: NARROW, height: 900 })
  await openVoice(page)
  await expectInFront(page)
  await expect(card(page)).toHaveCount(0)

  // The toast leaves by itself 15 s after it came: everything it is watched for comes before that.
  const watch = await watchCardAndKeys(page)
  const toast = await raiseToast(page, 'voice keys')
  // Its session is in front, under the toast alone: no way back to draw.
  await expectOn(page, 'Listening', TITLE, { back: false })
  await expectWhole(page)
  await expectPressable(page)
  // The card took the corner and the toast rose: the keys show through, and the card must not go for that.
  await framesDrawn(page, 90)
  await page.screenshot({ path: `${SHOTS}/r2-toast-over-keys.png` })
  const seen = await watch.ended()
  expect(seen.some((now) => !now.card && !now.keys), `the toast lay over the voice keys: ${JSON.stringify(seen)}`).toBe(true)
  expect(seen.filter((now, i) => now.card && !seen[i - 1]?.card), JSON.stringify(seen)).toHaveLength(1)
  expect(seen.at(-1)!.card, JSON.stringify(seen)).toBe(true)

  // Closed by its own key, a press inside it: both go, and the keys are in front with voice as it was.
  await toast.locator('.notification-toast-close').click()
  await expect(toast).toHaveCount(0)
  await expect(card(page)).toHaveCount(0)
  await expectInFront(page)
  await expect(bar(page)).toHaveAttribute('data-phase', 'listening')
})

registerAloneUnderDialogScenario()

registerTwoVoicesScenario()

test('a window narrowed to a phone\'s keeps one session on screen: the other\'s conversation ends with its panel, and the one that goes on has its row', async ({ page }) => {
  test.setTimeout(120_000)
  await openSession(page, { columns: [MOCK_SESSION_ID, BESIDE] })
  await openVoice(page)
  await besideOf(page).getByTestId('voice-talk-entry').click()
  await expect(besideOf(page).getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 20_000 })
  await go(page, 'settings')
  await expect(card(page)).toHaveCount(2)

  // The phone draws one column, and only it is mounted: the other panel goes, and its conversation with it.
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(card(page)).toHaveCount(1)
  await expectOnRow(page, 'Listening')
  const kept = await card(page).getAttribute('data-session-id')
  await page.screenshot({ path: `${SHOTS}/r2-two-voices-phone.png` })

  // Wide again: still the one card, and back on Home the other session has Talk again, not an open microphone.
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(card(page)).toHaveCount(1)
  await expect(card(page)).toHaveAttribute('data-session-id', kept!)
  await page.getByTestId('voice-elsewhere-back').click()
  const [on, ended] = kept === MOCK_SESSION_ID ? [columnOf(page), besideOf(page)] : [besideOf(page), columnOf(page)]
  await expect(on.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening')
  await expect(ended.getByTestId('voice-talk-entry')).toBeVisible({ timeout: 20_000 })
  await expect(ended.getByTestId('voice-bar')).toHaveCount(0)
  await expect(card(page)).toHaveCount(0)
})
