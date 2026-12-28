/**
 * Voice mode on, and a dictation whose microphone is not this page's: the Mac app's dictation key,
 * a mic key in another window of this machine (the quick bar panel is one).
 *
 * 2026-12-28: with voice mode on, a sentence dictated into a box went to the session as a message
 * of its own. For a mic key of the same page the page itself knows (voice-dictation-aside-scenarios.ts).
 * Every other dictation on the machine is in the same room, and the server knows it by its media
 * hold: it tells the windows which microphones are open for dictation (src/core/stt/open-mics.ts),
 * and a voice conversation stands aside for the ones that are not its page's own
 * (web/src/voice/machine-dictation.ts).
 *
 * The Mac's dictation key is stood in for by the request its helper sends
 * (desktop/GlobalDictation.swift postMediaHold), from this machine as it does. Nothing here opens a
 * real microphone or a real player: the fixture server is an isolated one.
 */
import { expect, test, type Page } from '@playwright/test'
import { dropFakes } from './route-teardown'
import { MOCK_SESSION_ID, open, waitForStream, waitForWs } from './mock-session-harness'
import { LOUD, QUIET, openVoice, sends, setup } from './voice-conversation-helpers'
import { composerMic } from './voice-selection-helpers'
import { DICTATED, VOICE, everyStream, namedEngine, pageRuns, talkToVoice } from './voice-dictation-aside-scenarios'

/** What the Mac app's dictation helper posts when its key goes down, every 15 s meanwhile, and when it is let go. */
async function macDictationKey(page: Page, id: string, action: 'hold' | 'release'): Promise<void> {
  const res = await page.request.post(new URL('/api/stt/media-hold', page.url()).href, { data: { id, action, source: 'mac-dictation' } })
  expect(res.ok(), `the server took the Mac helper's ${action}`).toBe(true)
  expect(await res.json(), 'the helper is on this machine').not.toHaveProperty('otherDevice')
}

/** He says a sentence in the room and stops for longer than voice mode's pause: the page's microphone hears all of it. */
async function saidInTheRoom(page: Page): Promise<void> {
  await everyStream(page, LOUD)
  await pageRuns(page, 2_500)
  await everyStream(page, QUIET)
  await pageRuns(page, 3_000)
}

test.describe('voice mode stands aside for a dictation elsewhere on this machine', () => {
  const pages: Page[] = []
  test.afterEach(async () => {
    for (const page of pages.splice(0)) await dropFakes(page)
  })

  test("the Mac's dictation key: what is said while it is down is not sent by voice mode, which listens again when it is let go", async ({ page }, testInfo) => {
    test.setTimeout(120_000)
    pages.push(page)
    await setup(page, { serverVoice: true })
    const engine = await namedEngine(page)
    const column = await openVoice(page)
    const id = `mac-dictation-${Date.now().toString(16)}0123456789abcdef`

    await macDictationKey(page, id, 'hold')
    try {
      await expect(page.getByTestId('voice-status')).toHaveText('Dictating', { timeout: 15_000 })
      await saidInTheRoom(page)
      // A renewal, as the helper sends them while the key is down, changes nothing.
      await macDictationKey(page, id, 'hold')
      expect(await sends(page)).toEqual([])
      expect(engine.voice).toEqual([])
      await expect(page.getByTestId('voice-status')).toHaveText('Dictating')
      await column.screenshot({ path: testInfo.outputPath('dictating-elsewhere.png') })
    } finally {
      await macDictationKey(page, id, 'release')
    }

    // The key is let go: voice mode listens again, and what he says now is its own take.
    await expect(page.getByTestId('voice-status')).toHaveText('Listening', { timeout: 15_000 })
    await pageRuns(page, 3_000)
    expect(await sends(page)).toEqual([])
    await talkToVoice(page)
    const sent = await sends(page)
    expect(sent.map((m) => m.message)).toEqual([VOICE])
    expect(JSON.stringify(sent[0])).toContain('voice-reply')
  })

  test('a mic key in another window: voice mode here stands aside while that one records, and sends nothing of it', async ({ page, context }) => {
    test.setTimeout(180_000)
    pages.push(page)
    await setup(page, { serverVoice: true })
    const engine = await namedEngine(page)
    await openVoice(page)

    // Another window of this machine, as the quick bar panel is: its own page, its own mic key.
    const other = await context.newPage()
    pages.push(other)
    await setup(other, { serverVoice: true })
    const otherEngine = await namedEngine(other)
    await open(other)
    await waitForWs(other)
    await waitForStream(other)
    const box = await composerMic(other.locator(`.session-panel[data-session-id="${MOCK_SESSION_ID}"]`))
    await box.mic.click()
    await expect(box.mic).toHaveClass(/mic-recording/, { timeout: 15_000 })

    await page.bringToFront()
    await expect(page.getByTestId('voice-status')).toHaveText('Dictating', { timeout: 15_000 })
    await everyStream(other, LOUD)
    await saidInTheRoom(page)
    expect(await sends(page)).toEqual([])
    expect(engine.voice).toEqual([])
    await expect(page.getByTestId('voice-status')).toHaveText('Dictating')

    // That window's dictation ends: its words are in its own box, and voice mode here listens again.
    await other.bringToFront()
    await everyStream(other, QUIET)
    await box.mic.click()
    await expect(box.mic).not.toHaveClass(/mic-recording/, { timeout: 15_000 })
    await expect(box.textarea).toHaveValue(DICTATED, { timeout: 20_000 })
    expect(otherEngine.voice).toEqual([])
    await page.bringToFront()
    await expect(page.getByTestId('voice-status')).toHaveText('Listening', { timeout: 15_000 })
    expect(await sends(page)).toEqual([])
    await talkToVoice(page)
    expect((await sends(page)).map((m) => m.message)).toEqual([VOICE])
    expect(await sends(other)).toEqual([])
  })
})
