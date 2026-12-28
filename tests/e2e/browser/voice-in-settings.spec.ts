/**
 * Voice lives in Settings (2026-10-26, the user: "the voice can be part of
 * setting"): the sidebar has no Voice button and no Voice history slide-out;
 * Settings > Voice opens on its recent recordings, then Dictation.
 *  - a recording from today shows its time, an older one its day too;
 *  - a row with words copies them (no chat box on the Settings page);
 *  - a failed take re-transcribes from its stored audio, and the new words
 *    replace the failure once the list reloads;
 *  (Dictation itself is untouched; the mics are pinned by voice-mic-everywhere.spec.ts.)
 * The recordings and the redo are answered here, so nothing is transcribed.
 * Run both engines: PW_WEBKIT=1 ... --project webkit for the Mac app.
 */
import { devices, test, expect, type Page } from '@playwright/test'
import { dropFakes } from './route-teardown'

if (process.env.PW_WEBKIT) test.use({ browserName: 'webkit', userAgent: devices['Desktop Safari'].userAgent })
test.setTimeout(120_000)
test.afterEach(async ({ page }) => { await dropFakes(page) })

const today = new Date()
today.setHours(9, 5, 0, 0)
const older = new Date(Date.UTC(2026, 0, 14, 17, 30))

function recordings(redone: boolean) {
  return {
    recordings: [
      { id: 'rec-new', timestamp: today.toISOString(), result: { text: 'Spoken words from this morning' } },
      redone
        ? { id: 'rec-failed', timestamp: today.toISOString(), result: { text: 'Words recovered from the stored audio' } }
        : { id: 'rec-failed', timestamp: today.toISOString(), error: 'The engine timed out' },
      { id: 'rec-old', timestamp: older.toISOString(), result: { text: 'A take from January' } },
    ],
  }
}

async function routeRecordings(page: Page) {
  let redone = false
  const redo: string[] = []
  await page.route('**/api/stt/recordings?**', (route) => route.fulfill({ json: recordings(redone) }))
  await page.route('**/api/stt/recordings/*/transcribe', (route) => {
    redo.push(new URL(route.request().url()).pathname)
    redone = true
    return route.fulfill({ json: { text: 'Words recovered from the stored audio' } })
  })
  return redo
}

test('the sidebar has no Voice entry; Settings > Voice shows the recordings', async ({ page, context, browserName }) => {
  if (browserName === 'chromium') await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  const redo = await routeRecordings(page)
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/')
  await expect(page.locator('.sidebar-notification-btn')).toBeVisible({ timeout: 60_000 })

  // No rail button, no slide-out.
  await expect(page.getByRole('button', { name: 'Voice history' })).toHaveCount(0)
  await expect(page.locator('.voice-panel')).toHaveCount(0)

  await page.getByTestId('sidebar-core-app-settings').click()
  await expect(page.locator('.settings-nav')).toBeVisible({ timeout: 30_000 })
  const nav = page.getByTestId('settings-nav-stt')
  await nav.scrollIntoViewIfNeeded()
  await nav.click()
  await expect(nav).toHaveAttribute('aria-current', 'page')

  const group = page.getByTestId('stt-recordings')
  await expect(group).toBeVisible({ timeout: 20_000 })
  await expect(group).toContainText('Recent recordings')
  // The recordings come first, Dictation after them.
  const groupBox = await group.boundingBox()
  const dictationBox = await page.getByTestId('stt-dictation').boundingBox()
  expect(groupBox!.y).toBeLessThan(dictationBox!.y)

  const rows = group.locator('.voice-panel-item')
  await expect(rows).toHaveCount(3)
  await expect(rows.nth(0)).toContainText('Spoken words from this morning')
  await expect(rows.nth(0).locator('.voice-panel-time')).not.toContainText(',')
  await expect(rows.nth(2).locator('.voice-panel-time')).toContainText('Jan')
  await expect(rows.nth(1)).toContainText('The engine timed out')
  await expect(rows.nth(1).locator('.voice-panel-badge')).toHaveText('failed')

  // A row with words: no chat box on this page, so its words are copied.
  await rows.nth(0).click()
  await expect(rows.nth(0).locator('.voice-panel-flash')).toHaveText(/Copied/)
  if (browserName === 'chromium') {
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Spoken words from this morning')
  }

  // A failed take is re-transcribed from its stored audio.
  await rows.nth(1).click()
  await expect.poll(() => redo).toEqual(['/api/stt/recordings/rec-failed/transcribe'])
  await expect(rows.nth(1)).toContainText('Words recovered from the stored audio', { timeout: 15_000 })
  await expect(rows.nth(1).locator('.voice-panel-badge')).toHaveCount(0)

  await page.locator('.settings-pane').screenshot({ path: `test-results/voice-in-settings-${browserName}.png` })
  expect(errors).toEqual([])
})

test('Spoken answers: the ElevenLabs key is set in Settings > Voice once voice conversation is on', async ({ page }) => {
  // 2026-11-22: the voice that reads answers aloud had no field anywhere, only the config file.
  let flagOn = false
  // Told "read faster", the session saved a speed that is none of the picks.
  let speed = 1.4
  const puts: Record<string, unknown>[] = []
  await page.route((url) => url.pathname === '/api/config', async (route) => {
    const method = route.request().method()
    if (method === 'PUT') {
      const put = JSON.parse(route.request().postData() ?? '{}')
      puts.push(put)
      speed = put.tts?.speed ?? speed
      // Nothing reaches the shared fixture server's config: answer with what it holds.
      const res = await route.fetch({ method: 'GET', postData: undefined })
      return route.fulfill({ response: res })
    }
    if (method !== 'GET') return route.fallback()
    const res = await route.fetch()
    const json = await res.json()
    json.config.experimental = { ...(json.config.experimental ?? {}), voice_conversation: flagOn }
    json.config.tts = { ...(json.config.tts ?? {}), speed }
    return route.fulfill({ response: res, json })
  })
  await routeRecordings(page)
  await page.setViewportSize({ width: 1280, height: 900 })

  const openVoiceSettings = async () => {
    await page.goto('/')
    await expect(page.locator('.sidebar-notification-btn')).toBeVisible({ timeout: 60_000 })
    await page.getByTestId('sidebar-core-app-settings').click()
    const nav = page.getByTestId('settings-nav-stt')
    await nav.scrollIntoViewIfNeeded()
    await nav.click()
    await expect(page.getByTestId('stt-dictation')).toBeVisible({ timeout: 20_000 })
  }

  // The experiment off: no key field.
  await openVoiceSettings()
  await expect(page.getByTestId('voice-spoken-answers')).toHaveCount(0)

  flagOn = true
  await openVoiceSettings()
  const group = page.getByTestId('voice-spoken-answers')
  await expect(group).toBeVisible()
  // A saved key is no choice: the text read aloud goes to ElevenLabs only once it is picked here.
  const pick = group.getByTestId('tts-engine')
  await expect(pick.getByRole('radio', { name: 'Local' })).toBeChecked()
  await expect(group).toContainText('is not sent to a voice service')
  await group.screenshot({ path: 'test-results/voice-spoken-answers-local.png' })
  const speeds = group.getByTestId('tts-speed')
  await expect(speeds.getByRole('radio')).toHaveText(['0.8\u00d7', '1\u00d7', '1.25\u00d7', '1.4\u00d7', '1.5\u00d7'])
  await expect(group.getByTestId('tts-speed-1.4')).toBeChecked()
  await group.getByTestId('tts-speed-1.25').click()
  await expect.poll(() => puts.some((b) => (b.tts as { speed?: number } | undefined)?.speed === 1.25), { timeout: 15_000 }).toBe(true)
  await expect(group.getByTestId('tts-speed-1.25')).toBeChecked()
  await expect(speeds.getByRole('radio')).toHaveCount(4)
  await pick.getByText('ElevenLabs').click()
  await expect.poll(() => puts.some((b) => (b.tts as { engine?: string } | undefined)?.engine === 'elevenlabs'), { timeout: 15_000 }).toBe(true)
  await group.getByTestId('tts-elevenlabs-key').fill('sk_test_key_for_the_spec')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s')
  await expect.poll(() => puts.some((b) => JSON.stringify(b).includes('sk_test_key_for_the_spec')), { timeout: 15_000 }).toBe(true)
  const body = puts.find((b) => JSON.stringify(b).includes('sk_test_key_for_the_spec'))!
  expect((body.tts as { elevenlabs_api_key?: string }).elevenlabs_api_key).toBe('sk_test_key_for_the_spec')
  await group.screenshot({ path: `test-results/voice-spoken-answers.png` })
})
