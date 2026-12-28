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
 * The fakes are the voice card spec's own (voice-elsewhere-helpers.ts).
 */
import { expect, test } from '@playwright/test'
import { MOCK_SESSION_ID } from './mock-session-harness'
import { dropFakes } from './route-teardown'
import { framesDrawn } from './thread-close-motion-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import {
  bar, BESIDE, besideOf, boxOf, card, columnOf, expectInFront, expectOn, expectOnRow, expectOverCovers, expectPressable, expectWhole, go,
  openSession, openVoice, raiseToast, SHOTS, TITLE, waitingCards, watchCardAndKeys,
} from './voice-elsewhere-helpers'

test.skip(({ browserName }) => browserName !== 'chromium', 'the synthetic mic needs MediaRecorder')
test.use({ viewport: { width: 1440, height: 900 } })

/** The title the header of the fixture's second session shows (its task's). */
const BESIDE_TITLE = 'Change status fixture task'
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

test('under a dialog the voice card stands alone: a card that waits for an answer is not drawn over the mask', async ({ page }) => {
  test.setTimeout(90_000)
  const waiting = await waitingCards(page)
  await openSession(page)
  await openVoice(page)
  await waiting.show('apr-voice-mask')
  const stack = page.getByTestId('corner-stack')
  const waitingCard = stack.locator('[data-testid="approval-card"]')
  await expect(waitingCard).toBeVisible({ timeout: 15_000 })
  // In a wide window it lies clear of the keys: no voice card.
  await framesDrawn(page, 60)
  await expectInFront(page)
  await expect(card(page)).toHaveCount(0)

  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('?')
  const help = page.locator('.shortcuts-help')
  await expect(help).toBeVisible()
  await expectOnRow(page, 'Listening')
  await expectOverCovers(page)
  // The voice card's keys are the only ones of the corner a press can reach past the dialog.
  await expect(waitingCard).toBeHidden()
  const drawn = () => stack.getByRole('button').evaluateAll((keys) => keys.filter((key) => key.getClientRects().length > 0).map((key) => (key.textContent ?? '').trim()))
  expect(await drawn()).toEqual(['Back', 'Turn off'])
  await page.screenshot({ path: `${SHOTS}/r2-desktop-dialog-alone.png` })

  // The dialog closed: the voice card goes, and the waiting card is back where it stood.
  await page.keyboard.press('Escape')
  await expect(help).toHaveCount(0)
  await expect(card(page)).toHaveCount(0)
  await expect(waitingCard).toBeVisible()
  await waiting.clear('apr-voice-mask')
  await expect(waitingCard).toHaveCount(0, { timeout: 15_000 })
})

test('voice opened in a second session while one is open: both stay on, each shown by its own keys or its own card', async ({ page }) => {
  test.setTimeout(120_000)
  await openSession(page, { columns: [MOCK_SESSION_ID, BESIDE] })
  await openVoice(page)
  const second = besideOf(page)
  const secondBar = second.getByTestId('voice-bar')
  await second.getByTestId('voice-talk-entry').click()
  await expect(secondBar).toHaveAttribute('data-phase', 'listening', { timeout: 20_000 })
  // Nothing closes the first: two conversations are open, each with its keys in sight, so no card.
  await expect(bar(page)).toHaveAttribute('data-phase', 'listening')
  await framesDrawn(page, 60)
  await expect(card(page)).toHaveCount(0)
  await page.screenshot({ path: `${SHOTS}/r2-two-voices-keys.png` })

  // Away: one card for each, and each names its own session.
  await go(page, 'settings')
  const of = (sessionId: string) => page.locator(`[data-testid="voice-elsewhere"][data-session-id="${sessionId}"]`)
  await expect(card(page)).toHaveCount(2)
  await expect(of(MOCK_SESSION_ID)).toContainText(`Microphone on \u00b7 ${TITLE}`)
  await expect(of(BESIDE)).toContainText(`Microphone on \u00b7 ${BESIDE_TITLE}`)
  // Both drawn in full (their entrance over), one above the other.
  const [one, other] = [await boxOf(of(MOCK_SESSION_ID)), await boxOf(of(BESIDE))]
  expect(one.y + one.h <= other.y || other.y + other.h <= one.y, JSON.stringify([one, other])).toBe(true)
  await page.screenshot({ path: `${SHOTS}/r2-two-voices-cards.png` })

  // Under a dialog: two rows, and what tells them apart (each one's task) is whole.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('?')
  await expect(page.locator('.shortcuts-help')).toBeVisible()
  for (const [sessionId, task] of [[MOCK_SESSION_ID, TITLE], [BESIDE, BESIDE_TITLE]] as const) {
    await expect(of(sessionId)).toHaveClass(/(?:^|\s)is-row(?:\s|$)/)
    const line = of(sessionId).locator('.voice-elsewhere-line')
    await expect(line).toHaveText(task)
    expect(await line.evaluate((el) => {
      const width = Math.round(el.getBoundingClientRect().width)
      return width > 0 && el.scrollWidth <= el.clientWidth + 1 ? '' : `${el.className}: ${width}px wide, ${el.clientWidth} of ${el.scrollWidth} shown, ${getComputedStyle(el).display}`
    }), `${task} is whole`).toBe('')
    await of(sessionId).getByTestId('voice-elsewhere-off').click({ trial: true, timeout: 5_000 })
  }
  const rows = [await boxOf(of(MOCK_SESSION_ID)), await boxOf(of(BESIDE))]
  expect(rows[0]!.y + rows[0]!.h <= rows[1]!.y || rows[1]!.y + rows[1]!.h <= rows[0]!.y, JSON.stringify(rows)).toBe(true)
  await page.screenshot({ path: `${SHOTS}/r2-two-voices-rows.png` })
  await page.keyboard.press('Escape')
  await expect(page.locator('.shortcuts-help')).toHaveCount(0)
  await expect(of(MOCK_SESSION_ID)).not.toHaveClass(/(?:^|\s)is-row(?:\s|$)/)

  // Turn off on the first's card turns off the first, and the second is as it was.
  await of(MOCK_SESSION_ID).getByTestId('voice-elsewhere-off').click()
  await expect(of(MOCK_SESSION_ID)).toHaveAttribute('data-state', 'off')
  await expect(of(BESIDE)).toHaveAttribute('data-state', 'on')
  // Back on the second's card: Home, the second still listening, the first with Talk again, no card left.
  await of(BESIDE).getByTestId('voice-elsewhere-back').click()
  await expect(secondBar).toHaveAttribute('data-phase', 'listening')
  await expect(bar(page)).toHaveCount(0)
  await expect(columnOf(page).getByTestId('voice-talk-entry')).toBeVisible()
  await expect(card(page)).toHaveCount(0)
})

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
