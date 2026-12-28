/**
 * Voice conversation never loses what the person said (2026-12-20, the user, of a take a tap
 * dropped: "my voice was lost too"). A take ends without becoming a message in several ways: an
 * answer begins while soft words were not called speech, a sound over an answer is taken for a
 * noise, a tap pauses, the person goes back to the keyboard, the page reloads. In each of them
 * the recording is dropped only when nothing in it was over the room. Otherwise it is heard
 * aside: its words wait over the composer (never sent on their own), or the line says the
 * recording is kept and can be tried again.
 *
 * Registered by voice-conversation.spec.ts (Chromium) and its .webkit twin, with the scenarios of
 * voice-conversation-helpers.ts. The mic is the synthetic one; its level is set by the test.
 */
import { expect, test, type Page } from '@playwright/test'
import { dropFakes } from './route-teardown'
import { ALL_OF_IT, answer, hasFfmpeg, LONG_ANSWER, LOUD, loudMs, micGain, openVoice, QUIET, sends, setup, talkAndPause, talkSoftly } from './voice-conversation-helpers'

/** A voice far under the level for speech, a few times over the quiet room: an engine still reads every word of it. */
const FAINT = 0.004

/** From now on a take heard aside (the route that keeps nothing) reads as `text`; each one asked is counted with its size. */
async function asideReadsAs(page: Page, text: string): Promise<number[]> {
  const asked: number[] = []
  await page.route('**/api/stt/draft', (route) => {
    const body = route.request().postDataJSON()
    if (!body.final) return route.fulfill({ json: { text: '', durationMs: 5 } })
    asked.push(String(body.audio).length)
    return route.fulfill({ json: { text, durationMs: 300, audioMs: ALL_OF_IT } })
  })
  await page.route('**/api/stt/save', (route) => route.fulfill({ json: { recordingId: 'rec-aside', debugAudioPath: '' } }))
  return asked
}

/** How many takes the browser's own storage holds. */
const keptInBrowser = (page: Page) => page.evaluate(() => new Promise<number>((resolve) => {
  const open = indexedDB.open('walnut-unheard-takes')
  open.onsuccess = () => {
    const db = open.result
    if (!db.objectStoreNames.contains('takes')) { db.close(); resolve(0); return }
    const count = db.transaction('takes').objectStore('takes').count()
    count.onsuccess = () => { db.close(); resolve(count.result) }
  }
  open.onerror = () => resolve(-1)
}))

/** The keys of the takes the browser's own storage holds. */
const keysInBrowser = (page: Page) => page.evaluate(() => new Promise<string[]>((resolve) => {
  const open = indexedDB.open('walnut-unheard-takes')
  open.onsuccess = () => {
    const db = open.result
    if (!db.objectStoreNames.contains('takes')) { db.close(); resolve([]); return }
    const keys = db.transaction('takes').objectStore('takes').getAllKeys()
    keys.onsuccess = () => { db.close(); resolve(keys.result.map(String)) }
  }
  open.onerror = () => resolve([])
}))

type HeardTake = { audio: string; format: string }

/** From the next page load on, every take sent to be heard is kept for the test to read (Playwright does not see a Blob body in WebKit). */
async function keepTakesHeard(page: Page): Promise<() => Promise<HeardTake[]>> {
  await page.addInitScript(() => {
    const w = window as unknown as { __takes?: Promise<{ audio: string; format: string }>[] }
    const send = window.fetch
    window.fetch = (input, init) => {
      const body = init?.body
      if (String(input).includes('/api/stt/transcribe') && body instanceof Blob) {
        (w.__takes ??= []).push(new Promise((resolve) => {
          const reader = new FileReader()
          reader.onload = () => resolve({ audio: String(reader.result).split(',')[1] ?? '', format: body.type.includes('mp4') ? 'mp4' : 'webm' })
          reader.readAsDataURL(body)
        }))
      }
      return send(input, init)
    }
  })
  return () => page.evaluate(() => Promise.all((window as unknown as { __takes?: Promise<{ audio: string; format: string }>[] }).__takes ?? []))
}

/**
 * The synthetic mic's level is set, and two clocks at that moment come back: the page's, and the mic's own.
 * What a take holds is compared with the mic's: on a busy machine the made-up mic falls behind the page
 * (2026-12-28, load 65: it gave 1.1 to 1.6 s of sound in 1.5 to 2.1 s, and a second recorder left running
 * beside voice mode held the same as the take, to 10 ms), and what it never played was not lost by voice mode.
 */
const setMicAt = (page: Page, level: number) => page.evaluate((g) => {
  const w = window as unknown as { __micGain: (g: number) => void; __syntheticMicGain: GainNode }
  w.__micGain(g)
  return { page: performance.now(), mic: w.__syntheticMicGain.context.currentTime * 1000 }
}, level)
/** A level set takes hold at the mic's next block, and a recorder writes 20 ms frames. */
const MIC_SLACK_MS = 120

/** The made-up voice (or the room, at QUIET) holds `level` for `ms`: how long something sounds, never a wait for the page to do its work. */
async function holdMic(page: Page, level: number, ms: number): Promise<void> {
  await micGain(page, level)
  await page.waitForTimeout(ms)
}

/** From now on the engine takes `ms` over each take; the first reads as `first`, the ones after as `then`. What is heard ahead of a take's end is refused, so every take waits for it. */
async function engineIsSlow(page: Page, ms: number, first: string, then: string): Promise<void> {
  let heard = 0
  await page.route('**/api/stt/transcribe**', async (route) => {
    const text = ++heard === 1 ? first : then
    await new Promise((done) => setTimeout(done, ms))
    await route.fulfill({ json: { text, durationMs: ms, recordingId: `rec-slow-${heard}` } }).catch(() => {})
  })
}

export function registerVoiceKeptWordsScenarios(): void {
  test.afterEach(async ({ page }) => { await dropFakes(page) })

  test('soft words said as an answer begins are heard aside: they wait over the box, unsent, and go in it on request', async ({ page }) => {
    const captured = await setup(page, { serverVoice: true })
    const asked = await asideReadsAs(page, 'And the second one?')
    const column = await openVoice(page)
    const box = column.locator('textarea').first()
    await box.fill('typed before')
    // Soft words, never called speech; then the session answers something of its own.
    await talkSoftly(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening')
    await answer(page, 'Two meetings and one review.')
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    const line = page.getByTestId('voice-aside')
    await expect(line).toContainText('Heard, not sent: "And the second one?"', { timeout: 20_000 })
    expect(asked).toHaveLength(1)
    expect(asked[0]!).toBeGreaterThan(1000)
    // Shown, not sent, and the answer was not cut for it.
    expect(await sends(page)).toHaveLength(0)
    expect(captured.cuts).toEqual([])
    await expect(box).toHaveValue('typed before')
    await line.screenshot({ path: 'test-results/voice-aside-words.png' })
    await line.getByRole('button', { name: 'Add to draft' }).click()
    await expect(box).toHaveValue('typed before And the second one?')
    await expect(line).toHaveCount(0)
    expect(await sends(page)).toHaveLength(0)
  })

  test('words waiting over the box stay there when a later take is heard aside, with or without words of its own', async ({ page }) => {
    await setup(page, { serverVoice: true })
    let reads = 'And the second one?'
    const asked: string[] = []
    await page.route('**/api/stt/draft', (route) => {
      if (!route.request().postDataJSON().final) return route.fulfill({ json: { text: '', durationMs: 5 } })
      asked.push(reads)
      return route.fulfill({ json: { text: reads, durationMs: 300, audioMs: ALL_OF_IT } })
    })
    await page.route('**/api/stt/save', (route) => route.fulfill({ json: { recordingId: 'rec-aside', debugAudioPath: '' } }))
    const column = await openVoice(page)
    const bar = page.getByTestId('voice-bar')
    const lines = page.getByTestId('voice-aside')
    const softWordsThenAnAnswer = async (text: string) => {
      await expect(bar).toHaveAttribute('data-phase', 'listening', { timeout: 30_000 })
      await talkSoftly(page)
      await answer(page, text)
    }
    await softWordsThenAnAnswer('Two meetings and one review.')
    await expect(lines).toHaveCount(1, { timeout: 20_000 })
    await expect(lines.first()).toContainText('Heard, not sent: "And the second one?"')
    // A cough: heard aside, no words. The words of the take before it are still there.
    reads = ''
    await softWordsThenAnAnswer('The review is at three.')
    await expect.poll(() => asked.length, { timeout: 20_000 }).toBe(2)
    await expect(bar).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await expect(lines).toHaveCount(1)
    await expect(lines.first()).toContainText('Heard, not sent: "And the second one?"')
    // More words: a line of their own, under the first.
    reads = 'Then the third.'
    await softWordsThenAnAnswer('Nothing after that.')
    await expect(lines).toHaveCount(2, { timeout: 20_000 })
    await expect(lines.first()).toContainText('Heard, not sent: "And the second one?"')
    await expect(lines.nth(1)).toContainText('Heard, not sent: "Then the third."')
    await column.screenshot({ path: 'test-results/voice-aside-two-lines.png' })
    await lines.first().getByRole('button', { name: 'Dismiss' }).click()
    await expect(lines).toHaveCount(1)
    await expect(lines.first()).toContainText('Heard, not sent: "Then the third."')
    expect(await sends(page)).toHaveLength(0)
  })

  test('an answer that begins in a silent room drops the take: nothing is heard aside', async ({ page }) => {
    await setup(page, { serverVoice: true })
    const asked = await asideReadsAs(page, 'A word nobody said')
    await openVoice(page)
    await answer(page, 'Two meetings and one review.')
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 20_000 })
    expect(asked).toEqual([])
    await expect(page.getByTestId('voice-aside')).toHaveCount(0)
  })

  test('a take heard aside that the engine cannot read says its recording is kept, and Try again reads it', async ({ page }) => {
    await setup(page, { serverVoice: true })
    await page.route('**/api/stt/draft', (route) => route.fulfill({ status: 500, json: { error: 'The speech model is still loading' } }))
    await page.route('**/api/stt/transcribe**', (route) => route.fulfill({ json: { text: 'And the second one?', durationMs: 400, recordingId: 'rec-aside' } }))
    // Only this browser has the recording until it is heard.
    await page.route('**/api/stt/save', (route) => route.abort('connectionrefused'))
    const column = await openVoice(page)
    const box = column.locator('textarea').first()
    await talkSoftly(page)
    await answer(page, 'Two meetings and one review.')
    const line = page.getByTestId('voice-aside')
    await expect(line).toContainText('This may have your words, not sent. Recording saved.', { timeout: 20_000 })
    await line.getByRole('button', { name: 'Try again' }).click()
    await expect(line).toContainText('Heard, not sent: "And the second one?"', { timeout: 20_000 })
    await line.getByRole('button', { name: 'Dismiss' }).click()
    await expect(line).toHaveCount(0)
    await expect(box).toHaveValue('')
    expect(await sends(page)).toHaveLength(0)
  })

  test('a tap on a voice far softer than speech still keeps its words in the box', async ({ page }) => {
    await setup(page, { serverVoice: true })
    const column = await openVoice(page)
    const box = column.locator('textarea').first()
    // (The room is heard for a moment first: a steady made-up voice from the take's first sample on would be taken for the room.)
    await holdMic(page, QUIET, 500)
    await talkSoftly(page, FAINT)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening')
    await column.getByTestId('voice-orb').click()
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'paused', { timeout: 20_000 })
    await expect(box).toHaveValue('What is on today?')
    expect(await sends(page)).toHaveLength(0)
  })

  test('speech the engine finds no words in says so, keeps listening, and Try again reads the kept recording', async ({ page }) => {
    await setup(page, { serverVoice: true })
    const again: string[] = []
    await page.route('**/api/stt/transcribe**', (route) => route.fulfill({ json: { text: '', durationMs: 400, recordingId: 'rec-empty' } }))
    await page.route('**/api/stt/recordings/*/transcribe', (route) => {
      again.push(new URL(route.request().url()).pathname)
      return route.fulfill({ json: { text: 'What I said first', durationMs: 400, recordingId: 'rec-empty' } })
    })
    const column = await openVoice(page)
    await talkAndPause(page)
    const line = page.getByTestId('voice-aside')
    await expect(line).toContainText('No words found in what you said. Recording saved.', { timeout: 20_000 })
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening')
    await line.getByRole('button', { name: 'Try again' }).click()
    await expect(line).toContainText('Heard, not sent: "What I said first"', { timeout: 20_000 })
    expect(again).toEqual(['/api/stt/recordings/rec-empty/transcribe'])
    await line.getByRole('button', { name: 'Add to draft' }).click()
    await expect(column.locator('textarea').first()).toHaveValue('What I said first')
    expect(await sends(page)).toHaveLength(0)
  })

  test('going back to the keyboard in the middle of a sentence keeps it: what was said goes in the box', async ({ page }) => {
    await setup(page, { serverVoice: true })
    const column = await openVoice(page)
    const box = column.locator('textarea').first()
    await box.fill('typed before')
    await micGain(page, LOUD)
    await expect(page.getByTestId('voice-status')).toHaveAttribute('title', 'Hearing you, pause to send', { timeout: 10_000 })
    await column.getByTestId('voice-close').click()
    await expect(page.getByTestId('voice-bar')).toHaveCount(0)
    await expect(column.locator('textarea').first()).toHaveValue('typed before What is on today?', { timeout: 20_000 })
    expect(await sends(page)).toHaveLength(0)
  })

  test('going back to the keyboard in the middle of a sentence the engine finds no words in keeps the recording and says so', async ({ page }) => {
    await setup(page, { serverVoice: true })
    // Speech was heard, so the take goes the way that keeps its recording, never the one that keeps nothing.
    // (Its size is read in the page: Playwright does not see a Blob body in WebKit.)
    const takesHeard = await keepTakesHeard(page)
    let kept = 0
    const aside = await asideReadsAs(page, '')
    await page.route('**/api/stt/transcribe**', (route) => {
      kept++
      return route.fulfill({ json: { text: '', durationMs: 400, recordingId: 'rec-closed' } })
    })
    const column = await openVoice(page)
    const box = column.locator('textarea').first()
    await box.fill('typed before')
    await micGain(page, LOUD)
    await expect(page.getByTestId('voice-status')).toHaveAttribute('title', 'Hearing you, pause to send', { timeout: 10_000 })
    await column.getByTestId('voice-close').click()
    await expect(page.getByTestId('voice-bar')).toHaveCount(0)
    await expect(page.getByTestId('voice-mic-error')).toHaveText('No words found in what you said. Recording saved.', { timeout: 20_000 })
    expect(kept).toBe(1)
    const takes = await takesHeard()
    expect(takes).toHaveLength(1)
    expect(takes[0]!.audio.length).toBeGreaterThan(1000)
    expect(aside).toEqual([])
    await expect(column.locator('textarea').first()).toHaveValue('typed before')
    expect(await sends(page)).toHaveLength(0)
  })

  test('going back to the keyboard while the answer is read tells the server what was heard of it', async ({ page }) => {
    const captured = await setup(page, { serverVoice: true })
    const column = await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    await answer(page, LONG_ANSWER)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await expect.poll(async () => (await page.getByTestId('voice-reading-said').textContent())?.length ?? 0, { timeout: 5_000 }).toBeGreaterThan(0)
    await column.getByTestId('voice-close').click()
    await expect.poll(() => captured.cuts.length, { timeout: 10_000 }).toBe(1)
    const heard = String(captured.cuts[0]!.heard)
    expect(heard.length).toBeGreaterThan(0)
    expect(LONG_ANSWER).toContain(heard)
    expect(heard.length).toBeLessThan(LONG_ANSWER.length)
  })

  test('words waiting over the box stay when voice mode closes back to the keyboard, and still go in the box', async ({ page }) => {
    await setup(page, { serverVoice: true })
    await asideReadsAs(page, 'And the second one?')
    const column = await openVoice(page)
    await talkSoftly(page)
    await answer(page, 'Two meetings and one review.')
    const line = page.getByTestId('voice-aside')
    await expect(line).toContainText('Heard, not sent: "And the second one?"', { timeout: 20_000 })
    await column.getByTestId('voice-close').click()
    await expect(page.getByTestId('voice-bar')).toHaveCount(0)
    await expect(line).toContainText('Heard, not sent: "And the second one?"')
    await line.getByRole('button', { name: 'Add to draft' }).click()
    await expect(column.locator('textarea').first()).toHaveValue('And the second one?')
    await expect(line).toHaveCount(0)
    expect(await sends(page)).toHaveLength(0)
  })

  test('a tap that pauses on a sound the engine finds no words in says so, and the line goes when they next speak', async ({ page }) => {
    await setup(page, { serverVoice: true })
    await page.route('**/api/stt/transcribe**', (route) => route.fulfill({ json: { text: '', durationMs: 400, recordingId: 'rec-sound' } }))
    const column = await openVoice(page)
    const bar = page.getByTestId('voice-bar')
    // (The room is heard for a moment first: a steady made-up voice from the take's first sample on would be taken for the room.)
    await holdMic(page, QUIET, 500)
    await talkSoftly(page, FAINT)
    await expect(bar).toHaveAttribute('data-phase', 'listening')
    await column.getByTestId('voice-orb').click()
    await expect(bar).toHaveAttribute('data-phase', 'paused', { timeout: 20_000 })
    const line = page.getByTestId('voice-aside')
    await expect(line).toContainText('No words found in what you said. Recording saved.', { timeout: 20_000 })
    await expect(line.getByRole('button', { name: 'Try again' })).toBeVisible()
    await expect(column.locator('textarea').first()).toHaveValue('')
    // They go on: the line was about a sound, and has done its work once they speak.
    await column.getByTestId('voice-orb').click()
    await expect(bar).toHaveAttribute('data-phase', 'listening', { timeout: 20_000 })
    await expect(line).toHaveCount(1)
    // (The mic opens again after the pause, and the level is set on the newest stream only: set until it is heard.)
    await expect(async () => {
      await micGain(page, LOUD)
      await expect(page.getByTestId('voice-status')).toHaveAttribute('title', 'Hearing you, pause to send', { timeout: 1_500 })
    }).toPass({ timeout: 20_000 })
    await expect(line).toHaveCount(0)
    await micGain(page, QUIET)
    expect(await sends(page)).toHaveLength(0)
  })

  // While the engine reads a take nothing used to be recorded: someone who paused and went on lost the words they
  // said in that second or two.
  test('someone who talks on while the engine reads what they just said is recorded from their first word', async ({ page }) => {
    test.skip(!hasFfmpeg(), 'the take is decoded with ffmpeg, which this machine has not')
    await setup(page, { serverVoice: true })
    const takesHeard = await keepTakesHeard(page)
    await page.route('**/api/stt/draft', (route) => (route.request().postDataJSON().final ? route.fulfill({ status: 500, json: { error: 'busy' } }) : route.fulfill({ json: { text: '', durationMs: 5 } })))
    await engineIsSlow(page, 1_500, 'What is on today?', 'And tomorrow?')
    await openVoice(page)
    const bar = page.getByTestId('voice-bar')
    await talkAndPause(page)
    await expect(bar).toHaveAttribute('data-phase', 'transcribing', { timeout: 20_000 })
    const from = await setMicAt(page, LOUD)
    // While the engine still reads the first words, the bar says it listens to what they go on to say (not "Sending").
    await expect.poll(() => page.evaluate(() => {
      const voiceBar = document.querySelector('[data-testid="voice-bar"]')
      return voiceBar?.getAttribute('data-phase') === 'transcribing' && voiceBar.querySelector('[data-testid="voice-status"]')?.textContent === 'Listening'
    }), { timeout: 1_400, intervals: [40] }).toBe(true)
    // The first words go out, and what they went on to say is the next take.
    await expect.poll(async () => (await sends(page)).length, { timeout: 20_000 }).toBe(1)
    await expect(page.getByTestId('voice-status')).toHaveAttribute('title', 'Hearing you, pause to send', { timeout: 10_000 })
    const to = await setMicAt(page, QUIET)
    await expect.poll(async () => (await sends(page)).length, { timeout: 20_000 }).toBe(2)
    const takes = await takesHeard()
    expect(takes).toHaveLength(2)
    const sound = loudMs(takes[1]!)
    const measured = `said for ${Math.round(to.page - from.page)} ms (${Math.round(to.mic - from.mic)} by the mic) from the middle of the engine's reading, the next take holds ${JSON.stringify(sound)}`
    console.log(`[talked on] ${measured}`)
    // (They still talk when the engine is done: the wait above ends on the next take. This is only that it was no short sound.)
    expect(to.page - from.page, measured).toBeGreaterThan(1_000)
    expect(sound.loud, measured).toBeGreaterThan(to.mic - from.mic - MIC_SLACK_MS)
  })

  test('a sentence that goes on across the moment the engine is done is one take, not split at a gap between two words', async ({ page }) => {
    test.skip(!hasFfmpeg(), 'the take is decoded with ffmpeg, which this machine has not')
    await setup(page, { serverVoice: true })
    const takesHeard = await keepTakesHeard(page)
    await page.route('**/api/stt/draft', (route) => (route.request().postDataJSON().final ? route.fulfill({ status: 500, json: { error: 'busy' } }) : route.fulfill({ json: { text: '', durationMs: 5 } })))
    await engineIsSlow(page, 1_500, 'What is on today?', 'And tomorrow, in the afternoon?')
    await openVoice(page)
    const bar = page.getByTestId('voice-bar')
    await talkAndPause(page)
    await expect(bar).toHaveAttribute('data-phase', 'transcribing', { timeout: 20_000 })
    // The first words of what they go on to say, then the gap between two words: the engine is done within it.
    await holdMic(page, LOUD, 600)
    await micGain(page, QUIET)
    await expect(bar).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    await holdMic(page, QUIET, 150)
    await micGain(page, LOUD)
    await expect(page.getByTestId('voice-status')).toHaveAttribute('title', 'Hearing you, pause to send', { timeout: 10_000 })
    await page.waitForTimeout(400)
    await micGain(page, QUIET)
    await expect.poll(async () => (await sends(page)).length, { timeout: 20_000 }).toBe(2)
    const takes = await takesHeard()
    expect(takes).toHaveLength(2)
    const sound = loudMs(takes[1]!)
    console.log(`[across the gap] the next take holds ${JSON.stringify(sound)}`)
    // Both halves are in it: the 600 ms before the gap and what came after.
    expect(sound.loud).toBeGreaterThan(600 + 400 - 200)
    // Nothing of it was left aside.
    await expect(page.getByTestId('voice-aside')).toHaveCount(0)
  })

  test('a few words said while the engine reads the take before, and nothing after, wait over the box', async ({ page }) => {
    await setup(page, { serverVoice: true })
    let aside = false
    await page.route('**/api/stt/draft', (route) => {
      if (!route.request().postDataJSON().final) return route.fulfill({ json: { text: '', durationMs: 5 } })
      return aside ? route.fulfill({ json: { text: 'And tomorrow?', durationMs: 300, audioMs: ALL_OF_IT } }) : route.fulfill({ status: 500, json: { error: 'busy' } })
    })
    await page.route('**/api/stt/save', (route) => route.fulfill({ json: { recordingId: 'rec-aside', debugAudioPath: '' } }))
    await engineIsSlow(page, 2_500, 'What is on today?', 'never asked')
    await openVoice(page)
    const bar = page.getByTestId('voice-bar')
    await talkAndPause(page)
    await expect(bar).toHaveAttribute('data-phase', 'transcribing', { timeout: 20_000 })
    aside = true
    // Too soft and short to be called speech, and over before the engine is done.
    await holdMic(page, FAINT, 700)
    await micGain(page, QUIET)
    await expect(bar).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    await expect(page.getByTestId('voice-aside')).toContainText('Heard, not sent: "And tomorrow?"', { timeout: 20_000 })
    expect(await sends(page)).toHaveLength(1)
  })

  test('a page that reloads in the middle of a sentence leaves what was said so far for the next page to hand over', async ({ page }) => {
    await setup(page, { serverVoice: true })
    const saved: number[] = []
    let handOver = false
    await page.route('**/api/stt/save', (route) => {
      if (!handOver) return route.abort('connectionrefused')
      saved.push(String(route.request().postDataJSON().audio).length)
      return route.fulfill({ json: { recordingId: 'rec-so-far', debugAudioPath: '' } })
    })
    const heardAgain: string[] = []
    await page.route('**/api/stt/recordings/*/transcribe', (route) => {
      heardAgain.push(new URL(route.request().url()).pathname)
      return route.fulfill({ json: { text: 'What is on', durationMs: 400, recordingId: 'rec-so-far' } })
    })
    await openVoice(page)
    await micGain(page, LOUD)
    await expect(page.getByTestId('voice-status')).toHaveAttribute('title', 'Hearing you, pause to send', { timeout: 10_000 })
    // Still talking: what was said so far is in the browser's own storage.
    await expect.poll(() => keptInBrowser(page), { timeout: 20_000 }).toBe(1)
    handOver = true
    page.on('dialog', (d) => void d.accept())
    await page.reload()
    await expect.poll(() => saved.length, { timeout: 20_000 }).toBe(1)
    expect(saved[0]!).toBeGreaterThan(1000)
    await expect.poll(() => keptInBrowser(page)).toBe(0)
    // And the page that took it up says what it held: the words wait over the box, voice mode closed.
    await expect(page.getByTestId('voice-aside')).toContainText('Heard, not sent: "What is on"', { timeout: 20_000 })
    expect(heardAgain).toEqual(['/api/stt/recordings/rec-so-far/transcribe'])
    expect(await sends(page)).toHaveLength(0)
  })

  // The engine still reads what they just said; they talk on, and the page goes away before the next take opens.
  // That recording only stands by (take-recorder.ts `standby`), and used to be nowhere but in the page.
  test('a page that reloads while the engine reads what was just said leaves what they went on to say for the next page to hand over', async ({ page }) => {
    test.skip(!hasFfmpeg(), 'the recordings are decoded with ffmpeg, which this machine has not')
    await setup(page, { serverVoice: true })
    const saved: HeardTake[] = []
    let handOver = false
    await page.route('**/api/stt/save', (route) => {
      if (!handOver) return route.abort('connectionrefused')
      const body = route.request().postDataJSON()
      saved.push({ audio: String(body.audio), format: String(body.format) })
      return route.fulfill({ json: { recordingId: `rec-left-${saved.length}`, debugAudioPath: '' } })
    })
    await page.route('**/api/stt/recordings/*/transcribe', (route) => route.fulfill({ json: { text: 'And tomorrow', durationMs: 400, recordingId: 'rec-left' } }))
    await page.route('**/api/stt/draft', (route) => (route.request().postDataJSON().final ? route.fulfill({ status: 500, json: { error: 'busy' } }) : route.fulfill({ json: { text: '', durationMs: 5 } })))
    await engineIsSlow(page, 25_000, 'What is on today?', 'And tomorrow?')
    await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'transcribing', { timeout: 20_000 })
    // The take the engine reads is in the browser's own storage until it is heard: that one key and no other
    // (what was kept of it so far while it was said is let go as it is kept whole), seen twice in a row.
    let before = ''
    await expect.poll(async () => {
      const now = (await keysInBrowser(page)).join(' ')
      const settled = now !== '' && !now.includes(' ') && now === before
      before = now
      return settled
    }, { timeout: 10_000 }).toBe(true)
    await micGain(page, LOUD)
    // They talk on: what the recording that stands by holds so far joins it there.
    await expect.poll(async () => (await keysInBrowser(page)).filter((key) => key !== before).length, { timeout: 15_000 }).toBe(1)
    handOver = true
    page.on('dialog', (d) => void d.accept())
    await page.reload()
    // The next page hands both over and says what each held; nothing was sent.
    await expect.poll(() => saved.length, { timeout: 20_000 }).toBe(2)
    // Each holds a voice: the take that was read, and what they went on to say.
    for (const clip of saved) expect(loudMs(clip).loud, JSON.stringify(saved.map((c) => loudMs(c)))).toBeGreaterThan(300)
    await expect.poll(() => keptInBrowser(page)).toBe(0)
    await expect(page.getByTestId('voice-aside')).toHaveCount(2, { timeout: 20_000 })
    await expect(page.getByTestId('voice-aside').first()).toContainText('Heard, not sent: "And tomorrow"')
    expect(await sends(page)).toHaveLength(0)
  })

  // The Mac app's mic: no browser cancels the answer from it, so talking over the answer cuts it at once. The take
  // of those words used to begin when the talk-over was reported, a third of a second and more into them.
  test('through a mic that hears the speaker, the take of someone who talks over the answer holds their first words', async ({ page }) => {
    test.skip(!hasFfmpeg(), 'the take is decoded with ffmpeg, which this machine has not')
    const captured = await setup(page, { serverVoice: true, hearsSpeaker: true })
    const takesHeard = await keepTakesHeard(page)
    await openVoice(page)
    await talkAndPause(page)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    await answer(page, 'This is a long answer. '.repeat(8))
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await expect.poll(async () => (await page.getByTestId('voice-reading-said').textContent())?.length ?? 0, { timeout: 5_000 }).toBeGreaterThan(0)
    const from = await setMicAt(page, LOUD)
    await expect(page.getByTestId('voice-status')).toHaveAttribute('title', 'Hearing you, pause to send', { timeout: 5_000 })
    const to = await setMicAt(page, QUIET)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    // That mic cuts the answer at once, and the words went out.
    expect(await sends(page)).toHaveLength(2)
    await expect.poll(() => captured.cuts.length).toBe(1)
    const takes = await takesHeard()
    const sound = loudMs(takes.at(-1)!)
    const measured = `said for ${Math.round(to.page - from.page)} ms (${Math.round(to.mic - from.mic)} by the mic), the take holds ${JSON.stringify(sound)}`
    console.log(`[first words] ${measured}`)
    // All of what was said but the moment the recorder takes to begin (at the second loud sample, 50 ms apart): not the third of a second the talk-over takes to be told.
    expect(sound.loud, measured).toBeGreaterThan(to.mic - from.mic - 250)
  })
}
