/**
 * The cases of the card that says voice is on (VoiceElsewhereCard.tsx) that run in two engines:
 * each is registered by the Chromium spec it was written in, under the name it has there, and by
 * voice-elsewhere.webkit.spec.ts, the Mac app's engine, where layers, hit testing and layout can
 * differ. One body for both, so a case never says one thing in Chromium and another in WebKit.
 *
 * The fakes are the voice card spec's own (voice-elsewhere-helpers.ts).
 */
import { expect, test, type Page } from '@playwright/test'
import { MOCK_SESSION_ID } from './mock-session-harness'
import { framesDrawn } from './thread-close-motion-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { sends, talkAndPause } from './voice-conversation-helpers'
import {
  bar, beat, BESIDE, besideOf, boxOf, card, caughtByCard, columnOf, expectFingerKeys, expectGreyed, expectGreyedRow, expectInFront, expectOn, expectOnRow, expectOverCovers, expectPressable,
  expectStill, expectWhole, go, openSession, openVoice, overlapsCard, PHONE, sessionPage, SHOTS, TITLE, underCard, voiceClose, waitingCards, watchTop,
} from './voice-elsewhere-helpers'

const SAID = 'Does it work in the phone app too?'
/** The title the header of the fixture's second session shows (its task's). */
const BESIDE_TITLE = 'Change status fixture task'

/** The transcription waits until `release`: the take stays "Sending". */
async function holdTranscription(page: Page) {
  let release!: () => void
  const held = new Promise<void>((done) => { release = done })
  const seen = { asked: 0, answered: 0 }
  await page.route('**/api/stt/transcribe**', async (route) => {
    seen.asked++
    await held
    await route.fulfill({ json: { text: SAID, durationMs: 900, recordingId: 'rec-voice-held' } }).catch(() => {})
    seen.answered++
  })
  return { release, seen }
}

/**
 * Back, pressed from the keyboard: the key holds the focus, so the focus has somewhere to go when the
 * card leaves. The product moves it only from a key that had it (VoiceElsewhereCard.tsx), and a mouse
 * press gives a button no focus in the Mac app's engine (WebKit on macOS), so a step that reads where
 * the focus went presses this way in every engine. The other steps press with the pointer.
 */
async function backByKey(page: Page): Promise<void> {
  await page.getByTestId('voice-elsewhere-back').focus()
  await page.keyboard.press('Enter')
}

/** voice-elsewhere.spec.ts: voice left on and another page opened, the card's Back and Turn off, and what clears it. */
export function registerLeftOnScenario(): void {
  test('voice left on shows its card on the other pages: back, off, off while a take is sent, cleared by its key or by going back, and under another session full screen', async ({ page }) => {
    test.setTimeout(180_000)
    await openSession(page, { beside: true })

    // 1. On the session's page there is no card.
    await openVoice(page)
    await expect(card(page)).toHaveCount(0)
    await beat(page, 1_500)

    // 2. Away: the card.
    await go(page, 'calendar')
    await expectOn(page, 'Listening')
    const at = await boxOf(card(page))
    await beat(page, 2_000)
    await page.screenshot({ path: `${SHOTS}/card-on.png` })

    // 3. Back: the session, voice as it was, no card.
    await backByKey(page)
    await expect(columnOf(page)).toBeVisible()
    await expect(columnOf(page)).toHaveCount(1)
    await expect(bar(page)).toHaveAttribute('data-phase', 'listening')
    await expect(card(page)).toHaveCount(0)
    // The key pressed is gone: the focus is on the keys' own close key.
    await expect(voiceClose(page)).toBeFocused()
    await beat(page, 1_500)

    // 4. Away again, turned off from the card: greyed where it stands.
    await go(page, 'calendar')
    await expectOn(page, 'Listening')
    await beat(page)
    await page.getByTestId('voice-elsewhere-off').click()
    await expectGreyed(page)
    expect(await boxOf(card(page))).toEqual(at)
    await beat(page, 2_000)
    await page.screenshot({ path: `${SHOTS}/card-greyed.png` })
    await page.getByTestId('voice-elsewhere-back').click()
    await expect(columnOf(page)).toBeVisible()
    await expect(bar(page)).toHaveCount(0)
    await expect(columnOf(page).getByTestId('voice-talk-entry')).toBeVisible()
    await expect(card(page)).toHaveCount(0)
    await beat(page, 1_500)

    // 5. Turned off while a take is being sent.
    const held = await holdTranscription(page)
    await openVoice(page)
    await talkAndPause(page)
    await expect(bar(page)).toHaveAttribute('data-phase', 'transcribing', { timeout: 20_000 })
    // The bar says so before the request reaches the route: wait for it, as for its answer below.
    await expect.poll(() => held.seen.asked).toBeGreaterThan(0)
    await beat(page)
    await go(page, 'settings')
    await expectOn(page, 'Sending')
    await beat(page, 1_500)
    await page.getByTestId('voice-elsewhere-off').click()
    await expectGreyed(page)
    held.release()
    await expect.poll(() => held.seen.answered).toBeGreaterThan(0)
    await framesDrawn(page, 120)
    expect(await sends(page)).toEqual([])
    await expectGreyed(page)

    // 6a. Its close key clears it.
    await page.getByTestId('voice-elsewhere-dismiss').click()
    await expect(card(page)).toHaveCount(0)
    await beat(page)
    await go(page, 'home')
    await expect(bar(page)).toHaveCount(0)
    // The words heard after voice was off wait in the box, unsent.
    await expect(columnOf(page).locator('textarea').first()).toHaveValue(SAID)
    expect(await sends(page)).toEqual([])
    await beat(page, 2_000)

    // 6b. A greyed card goes by itself on the session's page, by the page's own link.
    await columnOf(page).locator('textarea').first().fill('')
    await openVoice(page)
    await go(page, 'settings')
    await expectOn(page, 'Listening')
    await beat(page)
    await page.getByTestId('voice-elsewhere-off').click()
    await expectGreyed(page)
    await beat(page, 1_500)
    await go(page, 'home')
    await expect(columnOf(page)).toBeVisible()
    await expect(card(page)).toHaveCount(0)
    await beat(page, 1_500)
    // It is gone for good: the next page has none.
    await go(page, 'settings')
    await expect(card(page)).toHaveCount(0)
    await go(page, 'home')

    // 7. The session beside, full screen over it: the page is the same, the keys are not in sight.
    await openVoice(page)
    await expect(card(page)).toHaveCount(0)
    await beat(page)
    await besideOf(page).getByRole('button', { name: 'Expand session to full screen' }).click()
    await expectOn(page, 'Listening')
    await expectWhole(page)
    await beat(page, 2_000)
    await page.screenshot({ path: `${SHOTS}/fullscreen-cover.png` })
    await backByKey(page)
    await expect(card(page)).toHaveCount(0)
    await expectInFront(page)
    await expect(bar(page)).toHaveAttribute('data-phase', 'listening')
    await expect(voiceClose(page)).toBeFocused()
    await beat(page, 1_500)
  })
}

/**
 * voice-elsewhere-covers.spec.ts: a dialog's mask does not dim the card, and its keys take a real press.
 * `title`: the session's, for an engine whose font is too wide for the fixture's own to stand beside the row's words.
 */
export function registerDialogScenario({ title = TITLE }: { title?: string } = {}): void {
  test('a dialog open over the session: the voice card is one row over its mask, Back closes the dialog, and Turn off takes the press', async ({ page }) => {
    test.setTimeout(90_000)
    await openSession(page, { title })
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
}

/** voice-elsewhere-covers.spec.ts: Back never takes a dialog that keeps itself open for unsaved words. */
export function registerUnsavedDialogScenario(): void {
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
}

/**
 * voice-elsewhere-covers.spec.ts: a viewer that covers the window does not paint over the card.
 * `inView`: press the picture's copy that stands in view at the chat's end, not its first, which the driver must scroll to.
 */
export function registerPictureScenario({ inView = false }: { inView?: boolean } = {}): void {
  test('a picture shown large over the session: the voice card stands over the viewer, and Back closes it', async ({ page }) => {
    test.setTimeout(90_000)
    await openSession(page, { picture: true })
    await openVoice(page)
    const pictures = columnOf(page).locator('img[data-lightbox-src]')
    const picture = inView ? pictures.last() : pictures.first()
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
}

/** voice-elsewhere-covers.spec.ts: in a 390px window the card is a row under the top bar, and the page starts below it. */
export function registerPhoneWindowScenario(): void {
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
}

/** voice-elsewhere-notices.spec.ts: no other notice of the corner is drawn over a dialog's mask. */
export function registerAloneUnderDialogScenario(): void {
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
}

/** voice-elsewhere-notices.spec.ts: two conversations at once, each with its own card. */
export function registerTwoVoicesScenario(): void {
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
}

/** voice-elsewhere-phone.spec.ts, on the phone (a 390 by 844 window): a tall dialog starts below the row, and the row's keys take a finger. */
export function registerPhoneTallDialogScenario(): void {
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
}
