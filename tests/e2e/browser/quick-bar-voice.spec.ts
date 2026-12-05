/**
 * The quick bar's mic is a switch that stays as it was left
 * (web/src/components/quickbar/quickbar-voice.ts), in Chromium. 2026-12-04, the user: "there
 * should be a hot key that makes it start recording by itself ... or simpler, follow whether I
 * had it on last time: on last time, on this time ... and when I turn it off it remembers. And
 * after I press Enter it should still transcribe all of the voice in the background."
 *   - Cmd-K opens silent until the mic is turned on once; Cmd-Shift-K turns it on in the bar, and
 *     from the page opens the bar listening; from then on Cmd-K opens listening;
 *   - Enter during the take closes the bar at once, the last words are written out after and sent
 *     once, and the mic stays on for the next Cmd-K;
 *   - turned off (Cmd-Shift-K, Esc during a take) it stays off, across a reload; turned off while
 *     the mic is still opening, the mic never opens;
 *   - the mic button turns it on; pressed during a take it means "done speaking" (the words count
 *     down and go) and, like any send, leaves the switch alone;
 *   - Control-Option-Command-Space always listens and leaves the switch alone;
 *   - with voice not set up the key says so and keeps nothing; in a search it goes back to the
 *     message and listens;
 *   - the bar opened again while the last take is still being written out: those words go first,
 *     alone and as said (no typing, no other person, no put-back joins them), and the mic's key
 *     there still turns the next take off.
 * The engine, the people list and the send are stubbed (quick-bar-helpers.ts); the rest is the real app.
 */
import { expect, test, type Page } from '@playwright/test'
import { isolateUiPrefs } from './todo-panel-helpers'
import { useSyntheticMic } from './stt-failure-helpers'
import { bar, box, DRAFT, FINAL, KEY, openApp, pinFlag, shot, stubAll, voiceOff } from './quick-bar-helpers'

test.describe.configure({ mode: 'serial' })

test.beforeEach(async ({ page }) => {
  await isolateUiPrefs(page)
  await useSyntheticMic(page)
})

const OPEN = 'Meta+k'
const MIC = 'Meta+Shift+k'
const SAID = 'ship the quick bar first'

const listening = (page: Page, on: boolean) => expect(bar(page)).toHaveAttribute('data-recording', on ? 'true' : 'false', { timeout: 10_000 })
const leftOn = (page: Page) => page.evaluate(() => localStorage.getItem('open-walnut-view:quickbar.voice'))

/** Opens the bar with Cmd-K, pressing again while the app has not yet taken the key (a busy host). */
async function cmdK(page: Page): Promise<void> {
  await expect(async () => {
    if (!(await bar(page).isVisible())) await page.keyboard.press(OPEN)
    await expect(bar(page)).toBeVisible({ timeout: 3_000 })
  }).toPass({ timeout: 45_000 })
}

/** The send was answered: a reload before that brings the words back to send again (useQuickReceipts.ts). */
async function replied(page: Page): Promise<void> {
  await expect(page.locator('.qb-receipt').first().locator('.qb-receipt-status')).toHaveText('Replied', { timeout: 15_000 })
}

/** A picture of the bar at rest: after the animation it opens with. */
async function still(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(450)
  await shot(page, name)
}

async function closeBar(page: Page): Promise<void> {
  await box(page).press('Escape')
  await expect(bar(page)).toBeHidden()
}

test('Cmd-K opens silent until the mic is turned on; Cmd-Shift-K turns it on, Enter sends from out of sight, and the next Cmd-K listens', async ({ page }) => {
  await pinFlag(page, true)
  const sends = await stubAll(page)
  let releaseFinal: () => void = () => {}
  let finalHeld = new Promise<void>((done) => { releaseFinal = done })
  await page.route('**/api/stt/transcribe**', async (r) => { await finalHeld; await r.fallback() })
  await openApp(page)

  // Nothing kept yet: the bar opens for typing, and the mic names its key.
  await cmdK(page)
  await listening(page, false)
  expect(await leftOn(page)).toBeNull()
  await expect(page.getByRole('button', { name: 'Start listening' })).toHaveAttribute('title', /^Speak \(.*K\)$/)
  await still(page, 'voice-01-cmd-k-silent')

  // The mic's key turns it on, with no click.
  await page.keyboard.press(MIC)
  await listening(page, true)
  await expect(box(page)).toHaveValue(DRAFT, { timeout: 15_000 })
  expect(await leftOn(page)).toBe('true')
  await shot(page, 'voice-02-mic-key-listening')

  // Enter: the bar leaves now, and the last words are written out and sent after it has gone.
  await box(page).press('Enter')
  await expect(bar(page)).toBeHidden()
  expect(sends.bodies).toHaveLength(0)
  releaseFinal()
  await expect.poll(() => sends.bodies.length, { timeout: 10_000 }).toBe(1)
  expect(sends.bodies[0]).toMatchObject({ to: 'pw-vp-walnut', text: SAID })
  // A send is not a turn-off.
  expect(await leftOn(page)).toBe('true')

  // The next Cmd-K listens by itself, and its words go the same way.
  finalHeld = Promise.resolve()
  await cmdK(page)
  await listening(page, true)
  await expect(box(page)).toHaveValue(DRAFT, { timeout: 15_000 })
  await still(page, 'voice-03-cmd-k-listens')
  await box(page).press('Enter')
  await expect(bar(page)).toBeHidden()
  await expect.poll(() => sends.bodies.length, { timeout: 10_000 }).toBe(2)
  expect(sends.bodies[1]).toMatchObject({ to: 'pw-vp-walnut', text: SAID })
  // Each take was written out once, and nothing goes a second time.
  await page.waitForTimeout(2_600)
  expect(sends.bodies).toHaveLength(2)
  expect(sends.takes).toBe(2)
})

test('turned off with the key it stays off: the words stay, nothing is sent, and a reload keeps it', async ({ page }) => {
  await pinFlag(page, true)
  const sends = await stubAll(page)
  await openApp(page)
  // From the page, the mic's key opens the bar listening.
  await page.keyboard.press(MIC)
  await listening(page, true)
  await expect(box(page)).toHaveValue(DRAFT, { timeout: 15_000 })
  expect(await leftOn(page)).toBe('true')

  // The same key turns it off, as Esc does: the words stay in the box and no count starts.
  await page.keyboard.press(MIC)
  await listening(page, false)
  await expect(box(page)).toHaveValue(SAID, { timeout: 10_000 })
  await expect(bar(page)).toBeVisible()
  await expect(page.locator('.qb-count')).toHaveCount(0)
  expect(await leftOn(page)).toBe('false')
  await page.waitForTimeout(2_400)
  expect(sends.bodies).toHaveLength(0)
  await shot(page, 'voice-04-mic-key-off')
  // The words sent by hand leave the box empty for what follows.
  await box(page).press('Enter')
  await expect(bar(page)).toBeHidden()
  await expect.poll(() => sends.bodies.length).toBe(1)

  await cmdK(page)
  await listening(page, false)
  await closeBar(page)
  await replied(page)

  await page.reload()
  await expect(page.locator('.qb-layer')).toBeAttached({ timeout: 90_000 })
  await cmdK(page)
  await page.waitForTimeout(600)
  await listening(page, false)
  expect(sends.takes).toBe(1)
})

test('left on, a reload keeps it; Esc during the take turns it off for the next Cmd-K', async ({ page }) => {
  await pinFlag(page, true)
  const sends = await stubAll(page)
  await openApp(page)
  await page.keyboard.press(MIC)
  await listening(page, true)
  await expect(box(page)).toHaveValue(DRAFT, { timeout: 15_000 })
  await box(page).press('Enter')
  await expect.poll(() => sends.bodies.length, { timeout: 10_000 }).toBe(1)
  await replied(page)

  await page.reload()
  await expect(page.locator('.qb-layer')).toBeAttached({ timeout: 90_000 })
  await cmdK(page)
  await listening(page, true)
  await expect(box(page)).toHaveValue(DRAFT, { timeout: 15_000 })

  // "esc stop listening": that is turning it off.
  await box(page).press('Escape')
  await listening(page, false)
  await expect(box(page)).toHaveValue(SAID, { timeout: 10_000 })
  expect(await leftOn(page)).toBe('false')
  await box(page).press('Enter')
  await expect.poll(() => sends.bodies.length).toBe(2)
  await cmdK(page)
  await page.waitForTimeout(600)
  await listening(page, false)
})

test('the mic button turns it on; pressed during a take it ends the take, counts down and sends, and leaves the switch on', async ({ page }) => {
  await pinFlag(page, true)
  const sends = await stubAll(page)
  await openApp(page)
  await cmdK(page)
  await listening(page, false)
  await page.getByRole('button', { name: 'Start listening' }).click()
  await listening(page, true)
  await expect(box(page)).toHaveValue(DRAFT, { timeout: 15_000 })
  expect(await leftOn(page)).toBe('true')
  // "Done speaking", as the button always meant: the words count down and go. A send is not a turn-off.
  await page.getByRole('button', { name: 'Stop listening' }).click()
  await listening(page, false)
  await expect(page.locator('.qb-count')).toBeVisible({ timeout: 10_000 })
  await expect.poll(() => sends.bodies.length, { timeout: 10_000 }).toBe(1)
  expect(sends.bodies[0]).toMatchObject({ to: 'pw-vp-walnut', text: SAID })
  expect(await leftOn(page)).toBe('true')
  await expect(bar(page)).toBeHidden()
  await cmdK(page)
  await listening(page, true)
})

test('turned off while the mic is still opening: it never opens, and the next Cmd-K is silent', async ({ page }) => {
  await pinFlag(page, true)
  const sends = await stubAll(page)
  // A microphone that takes a second to open (a permission prompt, a sleeping headset).
  await page.addInitScript(() => {
    const devices = navigator.mediaDevices
    const open = devices.getUserMedia.bind(devices)
    devices.getUserMedia = async (c) => { await new Promise((done) => setTimeout(done, 1_200)); return open(c) }
  })
  await openApp(page)
  await page.keyboard.press(MIC)
  await expect(page.locator('.qb-foot-live')).toContainText('Opening the microphone')
  expect(await leftOn(page)).toBe('true')
  await page.keyboard.press(MIC)
  await listening(page, false)
  expect(await leftOn(page)).toBe('false')
  // Past the moment the microphone would have opened: still not listening, nothing recorded.
  await page.waitForTimeout(2_000)
  await listening(page, false)
  await expect(page.locator('.qb-foot-live')).toHaveCount(0)
  await expect(box(page)).toHaveValue('')
  expect(sends.takes).toBe(0)
  await closeBar(page)
  await cmdK(page)
  await page.waitForTimeout(1_800)
  await listening(page, false)
  expect(sends.takes).toBe(0)
})

test('on, off, on again before a slow microphone opened: it opens and listens', async ({ page }) => {
  await pinFlag(page, true)
  await stubAll(page)
  await page.addInitScript(() => {
    const devices = navigator.mediaDevices
    const open = devices.getUserMedia.bind(devices)
    devices.getUserMedia = async (c) => { await new Promise((done) => setTimeout(done, 1_500)); return open(c) }
  })
  await openApp(page)
  await page.keyboard.press(MIC)
  await expect(page.locator('.qb-foot-live')).toContainText('Opening the microphone')
  await page.keyboard.press(MIC)
  await listening(page, false)
  await page.keyboard.press(MIC)
  await expect(page.locator('.qb-foot-live')).toContainText('Opening the microphone')
  expect(await leftOn(page)).toBe('true')
  // The one answer still on its way is taken: the mic opens, and the words come.
  await expect(page.locator('.qb-foot-live')).toContainText('Listening', { timeout: 10_000 })
  await expect(box(page)).toHaveValue(DRAFT, { timeout: 15_000 })
})

test('the mic turned on before the voice setup was read is kept only once voice is known to work', async ({ page }) => {
  await pinFlag(page, true)
  const sends = await stubAll(page)
  // The setup's answer is held; then it says no engine.
  let release: () => void = () => {}
  const held = new Promise<void>((done) => { release = done })
  await page.route('**/api/stt/status', async (r) => {
    await held
    await r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ engine: null, available: false }) })
  })
  await openApp(page)
  await page.keyboard.press(MIC)
  await expect(bar(page)).toBeVisible()
  await page.waitForTimeout(500)
  expect(await leftOn(page)).toBeNull()
  release()
  await expect(page.locator('.qb-foot-note')).toContainText('Voice input is not set up')
  await expect(page.locator('.qb-center .qb-mic')).not.toHaveClass(/qb-mic-on/)
  expect(await leftOn(page)).toBeNull()
  expect(sends.takes).toBe(0)
})

test('words put back under a take that is ending by itself: its count never sends them', async ({ page }) => {
  await pinFlag(page, true)
  const sends = await stubAll(page)
  let releaseFinal: () => void = () => {}
  const finalHeld = new Promise<void>((done) => { releaseFinal = done })
  await page.route('**/api/stt/transcribe**', async (r) => { await finalHeld; await r.fallback() })
  const TYPED = 'Move the review to Friday'
  const sent = (text: string) => sends.bodies.filter((b) => b.text === text).length
  await openApp(page)
  sends.fail = true
  await cmdK(page)
  await box(page).fill(TYPED)
  await box(page).press('Enter')
  const card = page.locator('.qb-receipt').filter({ hasText: TYPED })
  await expect(card.locator('.qb-receipt-status')).toHaveText('Not sent · Walnut is restarting')
  // A take ended with the mic button ("done speaking"): its words would count down and go.
  await cmdK(page)
  await page.getByRole('button', { name: 'Start listening' }).click()
  await listening(page, true)
  await expect(box(page)).toHaveValue(DRAFT, { timeout: 15_000 })
  await page.getByRole('button', { name: 'Stop listening' }).click()
  await listening(page, false)
  // The bar closed (its scrim covers the cards), then the card's words put back before the engine
  // answered: the box is theirs now.
  await closeBar(page)
  await card.locator('.qb-receipt-head').click()
  await card.getByRole('button', { name: 'Put it back' }).click()
  sends.fail = false
  await expect(box(page)).toHaveValue(TYPED)
  const typedSends = sent(TYPED)
  releaseFinal()
  await page.waitForTimeout(3_000)
  await expect(page.locator('.qb-count')).toHaveCount(0)
  expect(sent(TYPED)).toBe(typedSends)
  await expect(bar(page)).toBeVisible()
  await expect(box(page)).toHaveValue(TYPED)
})

test('Control-Option-Command-Space always listens and leaves the switch alone', async ({ page }) => {
  await pinFlag(page, true)
  const sends = await stubAll(page)
  await openApp(page)
  // Left off by hand.
  await page.keyboard.press(MIC)
  await listening(page, true)
  await expect(box(page)).toHaveValue(DRAFT, { timeout: 15_000 })
  await page.keyboard.press(MIC)
  await listening(page, false)
  await expect(box(page)).toHaveValue(SAID, { timeout: 10_000 })
  await box(page).press('Enter')
  await expect.poll(() => sends.bodies.length).toBe(1)
  expect(await leftOn(page)).toBe('false')

  await page.keyboard.press(KEY)
  await listening(page, true)
  await expect(box(page)).toHaveValue(DRAFT, { timeout: 15_000 })
  await box(page).press('Enter')
  await expect.poll(() => sends.bodies.length, { timeout: 10_000 }).toBe(2)
  expect(await leftOn(page)).toBe('false')
  await cmdK(page)
  await page.waitForTimeout(600)
  await listening(page, false)
})

test('voice not set up: the key opens the bar for typing, says so and keeps nothing', async ({ page }) => {
  await pinFlag(page, true)
  const sends = await stubAll(page)
  await voiceOff(page)
  await openApp(page)
  await page.keyboard.press(MIC)
  await expect(bar(page)).toBeVisible()
  await listening(page, false)
  await expect(page.locator('.qb-foot-note')).toContainText('Voice input is not set up')
  await expect(page.getByRole('button', { name: 'Start listening' })).toHaveAttribute('title', 'Voice input is not set up (Settings, Voice)')
  expect(await leftOn(page)).toBeNull()
  expect(sends.takes).toBe(0)
  // Typing still works.
  await box(page).pressSequentially('by hand')
  await box(page).press('Enter')
  await expect.poll(() => sends.bodies.length).toBe(1)
  expect(sends.bodies[0]).toMatchObject({ text: 'by hand' })
})

test('in a search the mic\'s key goes back to the message and listens', async ({ page }) => {
  await pinFlag(page, true)
  await stubAll(page, { final: FINAL })
  await page.route('**/api/v1/quick/tasks**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ tasks: [] }) }))
  await openApp(page)
  await cmdK(page)
  await page.locator('.qb-mode-pill[data-mode="tasks"]').click()
  await expect(bar(page)).toHaveAttribute('data-mode', 'tasks')
  await page.keyboard.press(MIC)
  await expect(bar(page)).toHaveAttribute('data-mode', 'send')
  await listening(page, true)
  await expect(box(page)).toHaveValue(DRAFT, { timeout: 15_000 })
})

test('Cmd-K again while the last take is still being written out: those words go first, alone; the bar stays and then listens for the next message', async ({ page }) => {
  await pinFlag(page, true)
  const sends = await stubAll(page)
  let releaseFinal: () => void = () => {}
  let finalHeld = new Promise<void>((done) => { releaseFinal = done })
  await page.route('**/api/stt/transcribe**', async (r) => { await finalHeld; await r.fallback() })
  await openApp(page)
  await page.keyboard.press(MIC)
  await listening(page, true)
  await expect(box(page)).toHaveValue(DRAFT, { timeout: 15_000 })
  await box(page).press('Enter')
  await expect(bar(page)).toBeHidden()

  // Opened again before the engine answered: the bar shows the words on their way, starts no
  // second take into them, and takes no typing into them.
  await cmdK(page)
  await expect(page.locator('.qb-foot-live')).toContainText('Finishing the last words')
  // The foot names only the key that works on words already sent.
  await expect(page.locator('.qb-keys')).toHaveText(/^\s*esc\s*close\s*$/)
  await listening(page, false)
  await expect(box(page)).toHaveValue(DRAFT)
  await page.keyboard.type('x')
  await expect(box(page)).toHaveValue(DRAFT)
  expect(sends.bodies).toHaveLength(0)
  await still(page, 'voice-05-finishing-the-last-words')

  // The words arrive: they go alone, the bar stays, and the take Cmd-K asked for starts in an empty box.
  finalHeld = Promise.resolve()
  releaseFinal()
  await expect.poll(() => sends.bodies.length, { timeout: 10_000 }).toBe(1)
  expect(sends.bodies[0]).toMatchObject({ to: 'pw-vp-walnut', text: SAID })
  await expect(bar(page)).toBeVisible()
  await listening(page, true)
  await expect(box(page)).toHaveValue(DRAFT, { timeout: 15_000 })
  await box(page).press('Enter')
  await expect(bar(page)).toBeHidden()
  await expect.poll(() => sends.bodies.length, { timeout: 10_000 }).toBe(2)
  expect(sends.bodies[1]).toMatchObject({ to: 'pw-vp-walnut', text: SAID })
  await page.waitForTimeout(2_600)
  expect(sends.bodies).toHaveLength(2)
  expect(sends.takes).toBe(2)
})

test('while the last take is being written out, the mic\'s key turns the next take off, and nobody else is picked for those words', async ({ page }) => {
  await pinFlag(page, true)
  const sends = await stubAll(page)
  let releaseFinal: () => void = () => {}
  const finalHeld = new Promise<void>((done) => { releaseFinal = done })
  await page.route('**/api/stt/transcribe**', async (r) => { await finalHeld; await r.fallback() })
  await openApp(page)
  await page.keyboard.press(MIC)
  await listening(page, true)
  await expect(box(page)).toHaveValue(DRAFT, { timeout: 15_000 })
  await box(page).press('Enter')
  await expect(bar(page)).toBeHidden()
  // Cmd-K asks for the next take (left on), and the mic shows it; the key takes that back.
  await cmdK(page)
  await expect(page.locator('.qb-foot-live')).toContainText('Finishing the last words')
  await expect(page.locator('.qb-center .qb-mic')).toHaveClass(/qb-mic-on/)
  await page.keyboard.press(MIC)
  await expect(page.locator('.qb-center .qb-mic')).not.toHaveClass(/qb-mic-on/)
  expect(await leftOn(page)).toBe('false')
  // Tab picks nobody else for words already sent, and the chip opens no list.
  await box(page).press('Tab')
  await expect(page.locator('.qb-to')).toHaveAttribute('aria-disabled', 'true')
  await page.locator('.qb-to').click({ force: true })
  await expect(page.locator('.qb-picker')).toHaveCount(0)
  await expect(page.getByTestId('qb-attach')).toHaveCount(0)
  releaseFinal()
  await expect.poll(() => sends.bodies.length, { timeout: 10_000 }).toBe(1)
  expect(sends.bodies[0]).toMatchObject({ to: 'pw-vp-walnut', text: SAID })
  // The bar stays, empty, and does not listen.
  await expect(bar(page)).toBeVisible()
  await expect(box(page)).toHaveValue('')
  await page.waitForTimeout(1_500)
  await listening(page, false)
  expect(sends.takes).toBe(1)
  await expect(page.getByTestId('qb-attach')).toBeVisible()
})

test('words put back while a take is still being written out: the take goes first, alone, then they come into the box for their own Enter', async ({ page }) => {
  await pinFlag(page, true)
  const sends = await stubAll(page)
  let releaseFinal: () => void = () => {}
  const finalHeld = new Promise<void>((done) => { releaseFinal = done })
  await page.route('**/api/stt/transcribe**', async (r) => { await finalHeld; await r.fallback() })
  const TYPED = 'Move the review to Friday'
  const sent = (text: string) => sends.bodies.filter((b) => b.text === text).length
  await openApp(page)
  // A typed message that never went out: its card offers to put the words back.
  sends.fail = true
  await cmdK(page)
  await box(page).fill(TYPED)
  await box(page).press('Enter')
  const card = page.locator('.qb-receipt').filter({ hasText: TYPED })
  await expect(card.locator('.qb-receipt-status')).toHaveText('Not sent · Walnut is restarting')
  // A spoken one, sent with Enter, its last words still on their way.
  await page.keyboard.press(MIC)
  await listening(page, true)
  await expect(box(page)).toHaveValue(DRAFT, { timeout: 15_000 })
  await box(page).press('Enter')
  await expect(bar(page)).toBeHidden()
  // Put back now: the bar shows, still on the spoken words, which nobody types into.
  await card.locator('.qb-receipt-head').click()
  await card.getByRole('button', { name: 'Put it back' }).click()
  // Walnut answers again from here on (until now the card could not go out by itself).
  sends.fail = false
  await expect(bar(page)).toBeVisible()
  await expect(box(page)).toHaveValue(DRAFT)
  await expect(box(page)).not.toBeEditable()
  const typedSends = sent(TYPED)
  expect(sent(SAID)).toBe(0)
  // The spoken words arrive: they go alone, and the words put back take the box, unsent.
  releaseFinal()
  await expect.poll(() => sent(SAID), { timeout: 10_000 }).toBe(1)
  await expect(box(page)).toHaveValue(TYPED, { timeout: 10_000 })
  await expect(box(page)).toBeEditable()
  await expect(bar(page)).toBeVisible()
  await page.waitForTimeout(2_600)
  expect(sent(TYPED)).toBe(typedSends)
  expect(sent(SAID)).toBe(1)
  await listening(page, false)
  await box(page).press('Enter')
  await expect.poll(() => sent(TYPED), { timeout: 10_000 }).toBe(typedSends + 1)
})

test('an input method\'s confirming Enter is never a send', async ({ page }) => {
  await pinFlag(page, true)
  const sends = await stubAll(page)
  await voiceOff(page)
  await openApp(page)
  await cmdK(page)
  await box(page).fill('ni hao')
  // What the browser sends while the candidates are open (\u4f60\u597d being composed).
  await box(page).dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true, bubbles: true, cancelable: true })
  await page.waitForTimeout(500)
  expect(sends.bodies).toHaveLength(0)
  await expect(bar(page)).toBeVisible()
  // Nor are the bar's own keys taken from it: Cmd-K does not close the bar, the mic's key starts nothing.
  await box(page).dispatchEvent('keydown', { key: 'k', code: 'KeyK', metaKey: true, isComposing: true, bubbles: true, cancelable: true })
  await box(page).dispatchEvent('keydown', { key: 'K', code: 'KeyK', metaKey: true, shiftKey: true, isComposing: true, bubbles: true, cancelable: true })
  await page.waitForTimeout(400)
  await expect(bar(page)).toBeVisible()
  expect(await leftOn(page)).toBeNull()
  await box(page).press('Enter')
  await expect.poll(() => sends.bodies.length).toBe(1)
})
