/**
 * Voice mode on, and the dictation mic of the same composer: what he dictates goes only into the box.
 *
 * 2026-12-28: with voice mode on, a sentence dictated into the box went to the session as a message of
 * its own, a pause after it was said, with the box cleared or not. The page has one microphone, so the
 * voice conversation's own stream heard the sentence the dictation recorded, took the pause after it for
 * the end of a take, and sent its own hearing of it. Now the conversation stands aside while a dictation
 * has the microphone (web/src/voice/conversation-machine.ts `dictating`) and listens again when it ends.
 *
 * One microphone is what these tests make: every stream the page opened carries the same sound
 * (`everyStream`), where the synthetic mic's own `__micGain` sets the newest stream only. The speech
 * engine is a stand-in whose words name the request they answer, so a message that goes out says
 * which recording it was: the dictation's, or the conversation's own.
 */
import { expect, test, type Page } from '@playwright/test'
import { dropFakes } from './route-teardown'
import { LONG_ANSWER, LOUD, QUIET, answer, openVoice, sends, setup } from './voice-conversation-helpers'
import { composerMic, stubSttStatus } from './voice-selection-helpers'

/** The words the stand-in writes for a recording the conversation made, and for one the dictation made. */
const VOICE = 'voice mode heard this'
const DICTATED = 'dictated into the box'

/** What was asked of the speech engine, by whose recording it was. */
interface Engine { voice: string[]; dictation: string[] }

/**
 * A speech engine that says whose recording it reads. The conversation's own requests are the ones
 * only it makes: a take heard in its pause (`final`), its live words (the recorder's own format,
 * where a dictation drafts WAV), and a whole take sent under its own surface.
 */
async function namedEngine(page: Page): Promise<Engine> {
  const engine: Engine = { voice: [], dictation: [] }
  await stubSttStatus(page)
  await page.route('**/api/stt/warmup', (route) => route.fulfill({ json: { ok: true } }))
  await page.route('**/api/stt/save', (route) => route.fulfill({ json: { recordingId: 'rec-aside-saved', debugAudioPath: '' } }))
  await page.route('**/api/stt/transcribe**', (route) => {
    const own = new URL(route.request().url()).searchParams.get('surface') === 'voice-conversation'
    engine[own ? 'voice' : 'dictation'].push('whole clip')
    return route.fulfill({ json: { text: own ? VOICE : DICTATED, durationMs: 300, recordingId: own ? 'rec-aside-voice' : 'rec-aside-dictation' } })
  })
  await page.route('**/api/stt/draft', (route) => {
    const body = route.request().postDataJSON() as { format?: string; final?: boolean }
    const own = !!body.final || body.format !== 'wav'
    engine[own ? 'voice' : 'dictation'].push(body.final ? 'take heard in its pause' : 'live words')
    return route.fulfill({ json: { text: own ? VOICE : DICTATED, durationMs: 100, ...(body.final ? { audioMs: 60_000 } : {}) } })
  })
  // The box's draft stays on this page: the session is the mock one every voice spec opens.
  await page.route((url) => url.pathname.startsWith('/api/drafts'), (route) => route.fulfill({ json: route.request().method() === 'GET' ? { drafts: {} } : { ok: true } }))
  return engine
}

type Mics = { __micGains?: GainNode[] }
const streams = (page: Page) => page.evaluate(() => (window as unknown as Mics).__micGains?.length ?? 0)
/** One microphone in the room: every stream the page opened of it carries the same sound. */
const everyStream = (page: Page, level: number) => page.evaluate((v) => {
  for (const gain of (window as unknown as Mics).__micGains ?? []) gain.gain.setValueAtTime(v, gain.context.currentTime)
}, level)
/** The page's own clock runs `ms` on: voice mode hears by its timers, so a slow runner only waits longer. */
async function pageRuns(page: Page, ms: number): Promise<void> {
  const from = await page.evaluate(() => performance.now())
  await page.waitForFunction(([since, wait]) => performance.now() - since >= wait, [from, ms] as const, { polling: 100 })
}

/** Voice mode open and listening, then the composer's dictation mic pressed and recording: two streams of the one microphone. */
async function voiceThenDictation(page: Page) {
  const column = await openVoice(page)
  const c = await composerMic(column)
  await c.mic.click()
  await expect(c.mic).toHaveClass(/mic-recording/, { timeout: 15_000 })
  await expect.poll(() => streams(page), { timeout: 15_000 }).toBe(2)
  return { column, ...c }
}

/** He says a sentence, long enough for the dictation's first live words, then stops for longer than voice mode's pause, the dictation still recording. */
async function sayAndWait(page: Page, box: { textarea: ReturnType<Page['locator']> }) {
  await everyStream(page, LOUD)
  await expect(box.textarea).toHaveValue(DICTATED, { timeout: 20_000 })
  await everyStream(page, QUIET)
  await pageRuns(page, 3_000)
}

/** He talks to voice mode: one take, sent after its pause. */
async function talkToVoice(page: Page) {
  await everyStream(page, LOUD)
  await expect(page.getByTestId('voice-status')).toHaveAttribute('title', 'Hearing you, pause to send', { timeout: 10_000 })
  await everyStream(page, QUIET)
  await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
}

test.describe('voice mode stands aside while he dictates', () => {
  test.afterEach(async ({ page }) => { await dropFakes(page) })

  test('a sentence dictated with voice mode on goes into the box and nowhere else: nothing is sent, the box cleared or not, and voice mode listens again when the dictation ends', async ({ page }, testInfo) => {
    test.setTimeout(120_000)
    await setup(page, { serverVoice: true })
    const engine = await namedEngine(page)
    const c = await voiceThenDictation(page)
    await sayAndWait(page, c)
    // The pause is long over, and the box is not cleared: nothing went out, and the conversation asked the engine for nothing.
    expect(await sends(page)).toEqual([])
    expect(engine.voice).toEqual([])
    // The keys say so: it is not listening to this.
    await expect(page.getByTestId('voice-status')).toHaveText('Dictating')
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening')
    await c.column.screenshot({ path: testInfo.outputPath('dictating.png') })

    // He ends the dictation: its words are in the box, alone, and voice mode listens again.
    await c.mic.click()
    await expect(c.mic).not.toHaveClass(/mic-recording/, { timeout: 15_000 })
    await expect(page.getByTestId('voice-status')).toHaveText('Listening', { timeout: 15_000 })
    await expect(c.textarea).toHaveValue(DICTATED, { timeout: 20_000 })
    expect(engine.dictation).toContain('whole clip')

    // He deletes what he dictated, and it is gone for good: the pause passes again and nothing goes out.
    await c.textarea.fill('')
    await pageRuns(page, 3_000)
    expect(await sends(page)).toEqual([])
    expect(engine.voice).toEqual([])
    await expect(c.textarea).toHaveValue('')
    await expect(page.getByTestId('voice-aside')).toHaveCount(0)

    // What he says now is said to voice mode: one message, its own take, with the voice hint.
    await talkToVoice(page)
    const sent = await sends(page)
    expect(sent.map((m) => m.message)).toEqual([VOICE])
    expect(JSON.stringify(sent[0])).toContain('voice-reply')
  })

  test('kept in the box and sent by him, the dictated sentence goes out once, as his own message', async ({ page }) => {
    test.setTimeout(120_000)
    await setup(page, { serverVoice: true })
    const engine = await namedEngine(page)
    const c = await voiceThenDictation(page)
    await sayAndWait(page, c)
    await c.mic.click()
    await expect(c.mic).not.toHaveClass(/mic-recording/, { timeout: 15_000 })
    await expect(c.textarea).toHaveValue(DICTATED, { timeout: 20_000 })
    await c.send.click()
    await expect.poll(async () => (await sends(page)).map((m) => m.message), { timeout: 15_000 }).toEqual([DICTATED])
    expect(JSON.stringify((await sends(page))[0])).not.toContain('voice-reply')
    expect(engine.voice).toEqual([])
    // The next thing he says aloud is voice mode's, and the only other message.
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening')
    await talkToVoice(page)
    expect((await sends(page)).map((m) => m.message)).toEqual([DICTATED, VOICE])
  })

  test('an answer that comes while he dictates is not read over him, and is read when the dictation ends; a dictation begun over an answer stops the reading', async ({ page }) => {
    test.setTimeout(120_000)
    const captured = await setup(page, { serverVoice: true })
    await namedEngine(page)
    const column = await openVoice(page)
    const c = await composerMic(column)
    // He asks by voice, and dictates while the session works.
    await everyStream(page, LOUD)
    await expect(page.getByTestId('voice-status')).toHaveAttribute('title', 'Hearing you, pause to send', { timeout: 10_000 })
    await everyStream(page, QUIET)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
    await c.mic.click()
    await expect(c.mic).toHaveClass(/mic-recording/, { timeout: 15_000 })
    await expect(page.getByTestId('voice-status')).toHaveText('Dictating')
    // The answer comes; he goes on dictating, until the dictation's own words are in the box.
    await answer(page, 'Two meetings today.')
    await everyStream(page, LOUD)
    await expect(c.textarea).toHaveValue(DICTATED, { timeout: 20_000 })
    await everyStream(page, QUIET)
    expect(captured.speaks).toEqual([])
    expect(await sends(page)).toHaveLength(1)
    // The dictation ends: now the answer is read.
    await c.mic.click()
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await expect.poll(() => captured.speaks, { timeout: 20_000 }).toEqual(['Two meetings today.'])

    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 20_000 })

    // A long answer is being read (four sentences, six seconds) and he presses the mic in its first: the
    // reading stops at once, as for a tap, and nothing new is sent.
    await answer(page, LONG_ANSWER)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await expect.poll(async () => (await page.getByTestId('voice-reading-said').textContent())?.length ?? 0, { timeout: 10_000 }).toBeGreaterThan(0)
    await c.mic.click()
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 3_000 })
    await expect(page.getByTestId('voice-status')).toHaveText('Dictating')
    await expect(c.mic).toHaveClass(/mic-recording/, { timeout: 15_000 })
    await c.mic.click()
    await expect(page.getByTestId('voice-status')).toHaveText('Listening', { timeout: 15_000 })
    expect(await sends(page)).toHaveLength(1)
  })
})
