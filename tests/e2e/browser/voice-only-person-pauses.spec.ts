/**
 * Only the person pauses voice mode. On 2026-12-28 the speech engine took 136 s over a sentence, the page gave up
 * at 130 s, and voice mode sat in Paused. What fails is said over the composer, the words are kept, and it listens
 * again (tests/web/voice/conversation-machine-pause.test.ts holds the machine to it from every state).
 */
import { expect, test, type Page } from '@playwright/test'
import { dropFakes } from './route-teardown'
import { openVoice, sends, setup, talkAndPause } from './voice-conversation-helpers'

test.skip(({ browserName }) => browserName !== 'chromium', 'the machine and the lines are the same in every engine')
test.afterEach(async ({ page }) => { await dropFakes(page) })

/** The deadline the page gives a short take (api/stt.ts finalPassTimeoutMs, for a clip under 1 MB), and how long it lasts here. */
const TAKE_DEADLINE_MS = 130_000
const DEADLINE_HERE_MS = 3_000

async function shortDeadline(page: Page, lasts = DEADLINE_HERE_MS) {
  await page.addInitScript(([real, here]) => {
    const set = window.setTimeout.bind(window)
    window.setTimeout = ((fn: TimerHandler, ms?: number, ...rest: unknown[]) => set(fn, ms === real ? here : ms, ...rest)) as typeof window.setTimeout
  }, [TAKE_DEADLINE_MS, lasts] as const)
}

/** Every phase the keys show from now on, in order. */
const watchPhases = (page: Page) => page.evaluate(() => {
  const bar = document.querySelector('[data-testid="voice-bar"]')!
  const seen = ((window as unknown as { __phases: string[] }).__phases = [bar.getAttribute('data-phase')!])
  new MutationObserver(() => { seen.push(bar.getAttribute('data-phase')!) }).observe(bar, { attributes: true, attributeFilter: ['data-phase'] })
})
const phases = (page: Page) => page.evaluate(() => (window as unknown as { __phases: string[] }).__phases)

test('the engine is later than the page waits: voice mode listens again, the words are kept with Try again, and the next sentence is heard and sent', async ({ page }) => {
  await shortDeadline(page)
  await setup(page, { serverVoice: true })
  // Nothing is heard ahead of a take's end, and only this browser has a recording until it is heard.
  await page.route('**/api/stt/draft', (route) => route.fulfill({ status: 500, json: { error: 'The speech model is still loading' } }))
  await page.route('**/api/stt/save', (route) => route.abort('connectionrefused'))
  let asked = 0
  await page.route('**/api/stt/transcribe**', async (route) => {
    asked++
    // The first take: no answer at all while the page waits for it.
    if (asked === 1) return
    await route.fulfill({ json: { text: asked === 2 ? 'What comes after that?' : 'What I said first', durationMs: 400, recordingId: `rec-${asked}` } })
  })
  const column = await openVoice(page)
  const bar = page.getByTestId('voice-bar')
  await watchPhases(page)
  await talkAndPause(page)
  await expect(bar).toHaveAttribute('data-phase', 'transcribing', { timeout: 20_000 })

  const line = page.getByTestId('voice-aside')
  await expect(line).toContainText('That was not transcribed, so it was not sent', { timeout: 20_000 })
  await expect(line).toContainText('the recording is kept')
  await expect(line).toContainText('Transcription timed out')
  await expect(bar).toHaveAttribute('data-phase', 'listening')
  await expect(page.getByTestId('voice-status')).toHaveText('Listening')
  await expect(line.getByRole('button', { name: 'Try again' })).toBeVisible()
  // Said once, not in the conversation's own line as well.
  await expect(page.getByTestId('voice-error')).toHaveCount(0)
  expect(await sends(page)).toHaveLength(0)
  await line.screenshot({ path: 'test-results/voice-not-transcribed-listens.png' })

  // It truly listens: what is said next, with no tap, goes out.
  await talkAndPause(page)
  await expect.poll(async () => (await sends(page)).map((m) => m.message), { timeout: 20_000 }).toEqual(['What comes after that?'])
  await expect(bar).toHaveAttribute('data-phase', 'waiting')
  const seen = await phases(page)
  console.log(`voice phases: ${seen.join(' > ')}; line: "${await line.locator('span').first().textContent()}"; keys: ${(await line.getByRole('button').allTextContents()).join(', ')}`)
  expect(seen).toEqual(['listening', 'transcribing', 'listening', 'transcribing', 'waiting'])

  // The first sentence is still there, heard on request, and goes in the box, never out on its own.
  await line.getByRole('button', { name: 'Try again' }).click()
  await expect(line).toContainText('Heard, not sent: "What I said first"', { timeout: 20_000 })
  await line.getByRole('button', { name: 'Add to draft' }).click()
  await expect(column.locator('textarea').first()).toHaveValue('What I said first')
  expect(await sends(page)).toHaveLength(1)
})

test('a message that is refused: voice mode listens again and says so, and the chat keeps the message with Retry', async ({ page }) => {
  await setup(page, { serverVoice: true })
  // Over the helper's own answer: this page's sends are refused.
  await page.addInitScript(() => {
    const send = WebSocket.prototype.send
    WebSocket.prototype.send = function (this: WebSocket, data: string | ArrayBufferLike | Blob | ArrayBufferView) {
      let id: unknown = null
      try { const m = JSON.parse(String(data)); if (m.type === 'req' && m.method === 'session:send') id = m.id } catch { /* not JSON */ }
      if (id === null) return send.call(this, data as never)
      setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'res', id, ok: false, error: 'The session does not take messages now' }) })), 20)
    }
  })
  await openVoice(page)
  await watchPhases(page)
  await talkAndPause(page)
  await expect(page.getByTestId('voice-error')).toContainText('The message did not go out. It is kept in the chat.', { timeout: 20_000 })
  await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening')
  await expect(page.getByTestId('send-retry').first()).toBeVisible()
  expect(await phases(page)).toEqual(['listening', 'transcribing', 'waiting', 'listening'])
})

test('they say it again while the engine hangs, and stop: what they said meanwhile is told as soon as the first take fails, and is not put in front of the next sentence', async ({ page }) => {
  await shortDeadline(page, 6_000)
  await setup(page, { serverVoice: true })
  // The pass that hears a take aside answers only once the first take is with the engine that hangs.
  let hears = false
  await page.route('**/api/stt/draft', (route) => (hears && route.request().postDataJSON().final
    ? route.fulfill({ json: { text: 'I say it once more', durationMs: 300, audioMs: 60_000 } })
    : route.fulfill({ status: 500, json: { error: 'The speech model is still loading' } })))
  await page.route('**/api/stt/save', (route) => route.fulfill({ json: { recordingId: 'rec-aside', debugAudioPath: '' } }))
  await page.route('**/api/stt/transcribe**', () => { /* no answer at all */ })
  await openVoice(page)
  const bar = page.getByTestId('voice-bar')
  await talkAndPause(page)
  await expect(bar).toHaveAttribute('data-phase', 'transcribing', { timeout: 20_000 })
  hears = true
  await talkAndPause(page)
  await expect(bar).toHaveAttribute('data-phase', 'listening', { timeout: 20_000 })
  // Seconds, not the minute after which a take that only waits is started afresh.
  await expect(page.getByTestId('voice-aside').filter({ hasText: 'Heard, not sent: "I say it once more"' })).toBeVisible({ timeout: 12_000 })
  await expect(page.getByTestId('voice-aside').filter({ hasText: 'That was not transcribed, so it was not sent' })).toBeVisible()
  await expect(bar).toHaveAttribute('data-phase', 'listening')
  expect(await sends(page)).toHaveLength(0)
  // The next sentence is a take of its own.
  await talkAndPause(page)
  await expect.poll(async () => (await sends(page)).length, { timeout: 20_000 }).toBe(1)
})
