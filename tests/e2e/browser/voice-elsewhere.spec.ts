/**
 * The card that says voice is on while the composer's voice keys are not in front of the person
 * (VoiceElsewhereCard.tsx): voice conversation opened in a session on Home, then the other pages by
 * their own rail links, another session full screen over it, its own chat hidden beside Files.
 *
 * The fakes are the voice specs' own (voice-conversation-helpers.ts): the synthetic mic, the
 * mocked speech routes and the mock session, so nothing reaches a real speech engine. A PW_VIDEO
 * run holds each step for a moment, so the clip can be read; any other run does not wait.
 */
import { expect, test, type Page } from '@playwright/test'
import { leadForPage, openSessionBoard, openSubtaskRow } from './board-view-helpers'
import { MOCK_SESSION_ID, waitForWs } from './mock-session-harness'
import { dropFakes } from './route-teardown'
import { framesDrawn } from './thread-close-motion-helpers'
import { pinPageFlags } from './page-flags'
import { isolateUiPrefs } from './todo-panel-helpers'
import { answer, sends, setup, talkAndPause } from './voice-conversation-helpers'
import {
  bar, beat, BESIDE, besideOf, boxOf, card, caughtByCard, columnOf, expectGreyed, expectGreyedRow, expectInFront, expectOn, expectOnRow, expectPressable, expectWhole, go, keysInFront,
  openSession, openVoice, SHOTS, TITLE, voiceClose, watchCardAndKeys,
} from './voice-elsewhere-helpers'

test.skip(({ browserName }) => browserName !== 'chromium', 'the synthetic mic needs MediaRecorder')
test.use({ viewport: { width: 1440, height: 900 } })

const LONG_TITLE = 'Fix the login redirect after sign in on the phone and the Mac app, and keep the filters of the page it came from'
const SAID = 'Does it work in the phone app too?'
const menuKey = (page: Page) => page.getByRole('button', { name: 'Menu', exact: true })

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

test.afterEach(async ({ page }) => { await dropFakes(page) })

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
  await page.getByTestId('voice-elsewhere-back').click()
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
  expect(held.seen.asked).toBeGreaterThan(0)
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
  await page.getByTestId('voice-elsewhere-back').click()
  await expect(card(page)).toHaveCount(0)
  await expectInFront(page)
  await expect(bar(page)).toHaveAttribute('data-phase', 'listening')
  await expect(voiceClose(page)).toBeFocused()
  await beat(page, 1_500)
})

test('turned off while the session works on what was sent: that message stands, its answer is not read, nothing else goes', async ({ page }) => {
  test.setTimeout(90_000)
  const captured = await openSession(page)
  await openVoice(page)
  await talkAndPause(page)
  await expect(bar(page)).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
  expect(await sends(page)).toHaveLength(1)
  await go(page, 'settings')
  await expectOn(page, 'Working on it')
  await page.getByTestId('voice-elsewhere-off').click()
  await expectGreyed(page)
  await answer(page, 'Two meetings and one review.')
  await framesDrawn(page, 120)
  expect(captured.speaks).toEqual([])
  expect(await sends(page)).toHaveLength(1)
  await expectGreyed(page)
})

test('the card follows voice while away: an answer read aloud, then listening again', async ({ page }) => {
  test.setTimeout(90_000)
  const captured = await openSession(page)
  await openVoice(page)
  await talkAndPause(page)
  await expect(bar(page)).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
  await go(page, 'settings')
  await answer(page, 'Two meetings and one review. The first is at ten.')
  await expectOn(page, 'Speaking')
  await expect(card(page)).toContainText('Listening', { timeout: 20_000 })
  expect(captured.speaks.length).toBeGreaterThan(0)
})

test('paused voice says so; a narrow window, a long title and the dark theme keep the card whole', async ({ page }) => {
  test.setTimeout(120_000)
  await openSession(page, { title: LONG_TITLE })
  await openVoice(page)
  await columnOf(page).getByTestId('voice-orb').click()
  await expect(bar(page)).toHaveAttribute('data-phase', 'paused')
  await go(page, 'calendar')
  await expect(card(page)).toHaveAttribute('data-state', 'paused')
  await expect(card(page)).toContainText('Voice is paused')
  await expect(card(page)).toContainText(`Microphone off \u00b7 ${LONG_TITLE}`)
  await expect(card(page).getByRole('button')).toHaveCount(2)
  await expectWhole(page)
  await page.screenshot({ path: `${SHOTS}/paused-long.png` })
  await page.getByTestId('voice-elsewhere-back').click()
  await expect(bar(page)).toHaveAttribute('data-phase', 'paused')
  await columnOf(page).getByTestId('voice-orb').click()
  await expect(bar(page)).toHaveAttribute('data-phase', 'listening')
  await go(page, 'calendar')

  const theme = (t: string) => page.evaluate((v) => document.documentElement.setAttribute('data-theme', v), t)
  await expectOn(page, 'Listening', LONG_TITLE)
  await theme('dark')
  await expectWhole(page)
  await page.screenshot({ path: `${SHOTS}/dark-on.png` })
  await theme('light')
  await page.setViewportSize({ width: 390, height: 844 })
  // The phone: one row.
  await expectOnRow(page, 'Listening')
  await expectWhole(page)
  expect(await caughtByCard(page, '.phone-topbar button')).toEqual([])
  await page.screenshot({ path: `${SHOTS}/narrow-on.png` })
  const narrow = await boxOf(card(page))
  await page.getByTestId('voice-elsewhere-off').click()
  await expectGreyedRow(page)
  await expectWhole(page)
  const narrowOff = await boxOf(card(page))
  await page.screenshot({ path: `${SHOTS}/narrow-greyed.png` })
  await page.setViewportSize({ width: 1440, height: 900 })
  await theme('dark')
  await expectGreyed(page, LONG_TITLE)
  await expectWhole(page)
  await page.screenshot({ path: `${SHOTS}/dark-greyed.png` })
  expect(narrowOff).toEqual(narrow)
})

test('its own chat hidden beside Files or Changed: the card comes, and goes with the chat back', async ({ page }) => {
  test.setTimeout(120_000)
  await openSession(page)
  await openVoice(page)
  const panel = columnOf(page)
  // The Changed chip by its test id: its name carries a count once files changed.
  const views = [
    { name: 'files', key: panel.getByRole('button', { name: 'Files', exact: true }).first() },
    { name: 'changed', key: panel.getByTestId('session-changed-chip').first() },
  ]
  for (const view of views) {
    await view.key.click()
    const hide = panel.getByRole('button', { name: 'Hide chat', exact: true })
    const show = panel.getByRole('button', { name: 'Show chat', exact: true })
    await expect(hide.or(show).first()).toBeVisible({ timeout: 20_000 })
    // The view may open with the chat already hidden: shown first, then hidden by its key.
    if (await show.isVisible()) await show.click()
    await expectInFront(page)
    await expect(card(page)).toHaveCount(0)
    await hide.click()
    await expectOn(page, 'Listening')
    await expectPressable(page)
    await page.screenshot({ path: `${SHOTS}/chat-hidden-${view.name}.png` })
    await show.click()
    await expect(card(page)).toHaveCount(0)
    await expectInFront(page)
    // Hidden again, and back by the card's own key: the chat is in front, voice as it was.
    await hide.click()
    await expectOn(page, 'Listening')
    await page.getByTestId('voice-elsewhere-back').click()
    await expect(card(page)).toHaveCount(0)
    await expectInFront(page)
    await expect(bar(page)).toHaveAttribute('data-phase', 'listening')
    await expect(voiceClose(page)).toBeFocused()
  }
})

test('its chat behind the Board tab: the card comes with the task\'s own title, and goes with the chat back', async ({ page }) => {
  test.setTimeout(90_000)
  await leadForPage(page, 'pw-task-changes')
  await openSession(page, { taskId: 'pw-task-changes' })
  const title = 'Change status fixture task'
  await openVoice(page)
  await openSessionBoard(page, columnOf(page))
  const hide = columnOf(page).getByRole('button', { name: 'Hide chat', exact: true })
  const show = columnOf(page).getByRole('button', { name: 'Show chat', exact: true })
  await expect(hide.or(show).first()).toBeVisible({ timeout: 20_000 })
  if (await hide.isVisible()) await hide.click()
  await expectOn(page, 'Listening', title)
  await expectPressable(page)
  await page.screenshot({ path: `${SHOTS}/chat-hidden-board.png` })
  await show.click()
  await expect(card(page)).toHaveCount(0)
  await expectInFront(page)
})

test('the notification center open with no room beside it leaves the card', async ({ page }) => {
  test.setTimeout(90_000)
  await openSession(page)
  await openVoice(page)
  await go(page, 'settings')
  await expectOn(page, 'Listening')
  // The notification center with no room beside it.
  await page.setViewportSize({ width: 800, height: 844 })
  await page.locator('.sidebar-notification-btn').click()
  await expect(page.locator('.notification-panel')).toBeVisible()
  await expectWhole(page)
  await expectPressable(page)
  await page.screenshot({ path: `${SHOTS}/center-800.png` })
  await page.keyboard.press('Escape')
  await expect(page.locator('.notification-panel')).toBeHidden()
  // The phone's center takes the whole screen.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('.phone-topbar').getByRole('button', { name: /^Notifications/ }).click()
  await expect(page.locator('.notification-panel')).toBeVisible()
  await expectWhole(page)
  await expectPressable(page)
  await page.screenshot({ path: `${SHOTS}/center-390.png` })
})

test('a narrow window: the top bar stays in reach, and the drawer leaves the card', async ({ page }) => {
  test.setTimeout(90_000)
  await openSession(page)
  await openVoice(page)
  await go(page, 'settings')
  await expectOn(page, 'Listening')
  await page.setViewportSize({ width: 390, height: 844 })
  await expectWhole(page)
  expect(await caughtByCard(page, '.phone-topbar button')).toEqual([])
  await page.screenshot({ path: `${SHOTS}/narrow-settings.png` })
  // Menu takes a real press, and the drawer it opens leaves the card.
  await menuKey(page).click()
  await expect(page.locator('.main-content[inert]')).toHaveCount(1)
  await expectWhole(page)
  await expectPressable(page)
  await page.screenshot({ path: `${SHOTS}/drawer-390.png` })
  await page.getByTestId('voice-elsewhere-back').click()
  await expect(card(page)).toHaveCount(0)
  await expectInFront(page)
  await expect(bar(page)).toHaveAttribute('data-phase', 'listening')
})

test('the experiment switched off in Settings ends voice, and no card is left', async ({ page }) => {
  test.setTimeout(90_000)
  // The switch is this page's own: its save in Settings is answered here and told to this page alone
  // (page-flags.ts `set`, the page's socket). On the shared server it would turn voice off under every
  // other spec's page.
  const flags = await pinPageFlags(page, ['voice_conversation'])
  await openSession(page)
  let on = true
  await page.route((url) => url.pathname === '/api/config', async (route) => {
    if (route.request().method() === 'GET') {
      const response = await route.fetch()
      const json = await response.json()
      json.config.experimental = { ...(json.config.experimental ?? {}), voice_conversation: on }
      return route.fulfill({ response, json })
    }
    const said = (route.request().postDataJSON() as { experimental?: { voice_conversation?: boolean } } | null)?.experimental?.voice_conversation
    if (typeof said !== 'boolean') return route.fallback()
    on = said
    await route.fulfill({ json: { ok: true } })
    await flags.set({ voice_conversation: said })
  })
  await openVoice(page)
  await go(page, 'settings')
  await expectOn(page, 'Listening')
  await page.getByTestId('settings-nav-experimental').click()
  const toggle = page.locator('#experimental-voice_conversation')
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await expect(card(page)).toHaveCount(0)
  await page.screenshot({ path: `${SHOTS}/experiment-off.png` })
  await go(page, 'home')
  await expect(columnOf(page)).toBeVisible()
  await expect(bar(page)).toHaveCount(0)
  await expect(columnOf(page).getByTestId('voice-talk-entry')).toHaveCount(0)
  await expect(card(page)).toHaveCount(0)
  expect(await sends(page)).toEqual([])
})

test('pressed around: the card is there exactly while the keys are not, with no flicker', async ({ page }) => {
  test.setTimeout(180_000)
  await openSession(page, { beside: true })
  await openVoice(page)
  await expectInFront(page)
  const watch = await watchCardAndKeys(page)
  /** The card and the keys, a moment after a move: exactly one of them. */
  const settled = async (at: string) => {
    await framesDrawn(page, 72)
    expect({ at, card: await card(page).count(), keys: await keysInFront(page) }).toEqual(await keysInFront(page) ? { at, card: 0, keys: true } : { at, card: 1, keys: false })
  }
  let hidden = 0
  const expectHidden = async (at: string) => { await expect(card(page), at).toHaveCount(1); hidden++; await settled(at) }
  const expectShown = async (at: string) => { await expect(card(page), at).toHaveCount(0); await settled(at) }

  for (let i = 0; i < 2; i++) {
    await besideOf(page).getByRole('button', { name: 'Expand session to full screen' }).click()
    await expectHidden('the session beside full screen')
    await besideOf(page).getByRole('button', { name: 'Collapse session' }).click()
    await expectShown('the session beside back in its column')
  }
  await columnOf(page).getByRole('button', { name: 'Expand session to full screen' }).click()
  await expectShown('its own session full screen')
  await page.keyboard.press('Escape')
  await expectShown('its own session back in its column')
  for (let i = 0; i < 2; i++) {
    await go(page, 'settings')
    await expectHidden('Settings')
    await go(page, 'home')
    await expectShown('Home')
  }
  const log = await watch.ended()
  const gaps = log.slice(1).map((next, i) => ({ ...log[i]!, ms: next.t - log[i]!.t }))
  // Once for each time the keys left, never twice: a card that flickers comes more often.
  expect(gaps.filter((g, i) => g.card && !gaps[i - 1]?.card), JSON.stringify(gaps)).toHaveLength(hidden)
  // Both only while something moves; neither for as long as the keys must be missed to be told so.
  expect(gaps.filter((g) => g.card === g.keys && g.ms > (g.keys ? 1_000 : 2_000)), JSON.stringify(gaps)).toEqual([])

  // The window made narrow and wide again.
  for (const width of [1100, 900, 760, 390, 760, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await settled(`${width} wide`)
  }
  // The page zoomed in and out: fewer or more CSS pixels in the same window.
  const cdp = await page.context().newCDPSession(page)
  for (const zoom of [1.5, 2, 0.67, 1]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: Math.round(1440 / zoom), height: Math.round(900 / zoom), deviceScaleFactor: zoom, mobile: false })
    await settled(`zoom ${zoom}`)
  }
})

test('a file read full screen over the chat: the card stands over the sheet and both its keys work', async ({ page }) => {
  test.setTimeout(120_000)
  await openSession(page)
  await openVoice(page)
  const panel = columnOf(page)
  const full = page.locator('.file-content-view.fv-fullscreen')
  const readFull = async () => {
    await panel.getByRole('button', { name: 'Files', exact: true }).first().click()
    const explorer = panel.locator('.session-file-explorer')
    await expect(explorer).toBeVisible({ timeout: 20_000 })
    if ((await explorer.locator('.sfe-root-section').first().getAttribute('data-root-path')) !== process.cwd()) {
      await explorer.locator('.sfe-root-path').click()
      await explorer.locator('.sfe-root-path-input').fill(process.cwd())
      await explorer.locator('.sfe-root-path-input').press('Enter')
    }
    await explorer.locator('.session-file-explorer-node', { hasText: 'README.md' }).first().click()
    await expect(panel.locator('.file-content-view')).toBeVisible({ timeout: 20_000 })
    const show = panel.getByRole('button', { name: 'Show chat', exact: true })
    if (await show.isVisible()) await show.click()
    await expectInFront(page)
    await expect(card(page)).toHaveCount(0)
    await page.locator('.file-content-view .fv-doc-bar').getByRole('button', { name: 'More file actions' }).click()
    await page.getByTestId('fv-more-menu').getByRole('menuitem', { name: 'Fullscreen' }).click()
    await expect(full).toBeVisible()
    await expectOn(page, 'Listening')
    await expectWhole(page)
    await expectPressable(page)
  }
  await readFull()
  await page.screenshot({ path: `${SHOTS}/file-fullscreen.png` })
  // Back: the file's sheet leaves with the Files view, and the chat is in front with voice on.
  await page.getByTestId('voice-elsewhere-back').click()
  await expect(full).toHaveCount(0)
  await expectInFront(page)
  await expect(card(page)).toHaveCount(0)
  await expect(bar(page)).toHaveAttribute('data-phase', 'listening')
  await expect(voiceClose(page)).toBeFocused()
  await page.screenshot({ path: `${SHOTS}/file-fullscreen-back.png` })
  // Off: greyed over the sheet, and gone once the composer is in front again.
  await readFull()
  await page.getByTestId('voice-elsewhere-off').click()
  await expectGreyed(page)
  await expect(bar(page)).toHaveCount(0)
  await page.screenshot({ path: `${SHOTS}/file-fullscreen-off.png` })
  await full.locator('.fv-doc-bar').getByRole('button', { name: 'Exit fullscreen' }).click()
  await expect(full).toHaveCount(0)
  await expect(card(page)).toHaveCount(0)
})

test('another session full screen over it, a page and the browser\'s Back: the card is still there', async ({ page }) => {
  test.setTimeout(90_000)
  await openSession(page, { beside: true })
  await openVoice(page)
  await besideOf(page).getByRole('button', { name: 'Expand session to full screen' }).click()
  await expectOn(page, 'Listening')
  await go(page, 'settings')
  await expect(page.getByTestId('settings-nav-general')).toBeVisible()
  await expectOn(page, 'Listening')
  await page.goBack()
  await expect(besideOf(page).getByRole('button', { name: 'Collapse session' })).toBeVisible()
  // Not only on the way in: it stays for as long as the sheet covers the keys.
  await framesDrawn(page, 150)
  expect(await keysInFront(page)).toBe(false)
  await expectOn(page, 'Listening')
  await page.screenshot({ path: `${SHOTS}/browser-back.png` })
  await page.getByTestId('voice-elsewhere-back').click()
  await expectInFront(page)
  await expect(card(page)).toHaveCount(0)
  await expect(bar(page)).toHaveAttribute('data-phase', 'listening')
})

test('voice in a session opened inside a full-screen Board: a page and Back to session leave it on', async ({ page }) => {
  test.setTimeout(120_000)
  const lead = 'pw-task-changes'
  // The lead's one open subtask, for this page only, is the task the voice session works on.
  await page.route((url) => url.pathname === '/api/tasks' && !url.searchParams.has('ids'), async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const response = await route.fetch()
    const json = await response.json() as { tasks?: Record<string, unknown>[] }
    json.tasks?.push({ ...openSubtaskRow(lead, json.tasks.find((t) => t.id === lead)), title: TITLE, session_id: MOCK_SESSION_ID })
    await route.fulfill({ response, json })
  })
  await setup(page, { serverVoice: true })
  await page.goto(`/sessions?id=${BESIDE}`)
  await expect(besideOf(page)).toBeVisible({ timeout: 30_000 })
  await waitForWs(page)
  const pane = await openSessionBoard(page, besideOf(page))
  await pane.getByTestId('board-view-cards').click()
  // Beside the chat in a middling window the Board is narrow, where a card's session opens inside it.
  await page.setViewportSize({ width: 860, height: 900 })
  const show = besideOf(page).getByRole('button', { name: 'Show chat', exact: true })
  if (await show.isVisible()) await show.click()
  await expect(pane.getByTestId('board-kanban')).toHaveAttribute('data-mode', 'narrow')
  await pane.getByTestId('kanban-card-title').filter({ hasText: TITLE }).click()
  const inside = pane.locator(`[data-testid="kanban-card-detail"] .session-panel[data-session-id="${MOCK_SESSION_ID}"]`)
  await expect(inside).toBeVisible({ timeout: 20_000 })
  await openVoice(page)
  await expectInFront(page)
  await expect(card(page)).toHaveCount(0)
  await page.screenshot({ path: `${SHOTS}/board-session.png` })
  await go(page, 'settings')
  await expect(card(page)).toHaveAttribute('data-state', 'on')
  await page.getByTestId('voice-elsewhere-back').click()
  await framesDrawn(page, 90)
  await page.screenshot({ path: `${SHOTS}/board-session-back.png` })
  await expect(inside).toBeVisible()
  await expectInFront(page)
  await expect(bar(page)).toHaveAttribute('data-phase', 'listening')
  await expect(card(page)).toHaveCount(0)
})

test('a dialog and the Scratchpad full screen bring the card and take it with them; a menu beside the keys never does', async ({ page }) => {
  test.setTimeout(120_000)
  // The Scratchpad opened here stays on this page: the shared server's UI prefs never see it.
  await isolateUiPrefs(page)
  await openSession(page)
  await openVoice(page)
  await expectInFront(page)
  const watch = await watchCardAndKeys(page)
  // The composer's menus, each open for longer than the card takes to come.
  const composer = columnOf(page).locator('.chat-input-controls').first()
  for (const key of [composer.locator('.chat-plus-btn'), composer.getByRole('button', { name: /Bypass/ }), composer.getByRole('button', { name: /Auto/ })]) {
    await key.first().click()
    await expect(page.locator('[role="menu"], [role="listbox"], .wn-menu').first()).toBeVisible()
    await framesDrawn(page, 90)
    expect(await keysInFront(page)).toBe(true)
    await page.keyboard.press('Escape')
    await framesDrawn(page, 24)
  }
  const menus = await watch.ended()
  expect(menus.filter((m) => m.card), JSON.stringify(menus)).toEqual([])

  // A dialog, opened by its key from outside the box.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('?')
  const help = page.locator('.shortcuts-help')
  await expect(help).toBeVisible()
  await expect(card(page)).toHaveAttribute('data-state', 'on')
  await page.screenshot({ path: `${SHOTS}/dialog.png` })
  await framesDrawn(page, 90)
  await expect(card(page)).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(help).toHaveCount(0)
  await expect(card(page)).toHaveCount(0)
  await expectInFront(page)

  await page.getByTestId('sidebar-toggle-scratchpad').click()
  await page.getByTestId('home-companion-scratchpad').getByRole('button', { name: 'Full screen', exact: true }).click()
  const pad = page.locator('.notes-popup-sheet')
  await expect(pad).toBeVisible()
  // The Scratchpad's sheet is drawn as a dialog: over its mask the card is its one row.
  await expectOnRow(page, 'Listening')
  await expectPressable(page)
  await page.screenshot({ path: `${SHOTS}/scratchpad.png` })
  await pad.getByRole('button', { name: 'Exit full screen' }).click()
  await expect(pad).toHaveCount(0)
  await expect(card(page)).toHaveCount(0)
  await expectInFront(page)
})
