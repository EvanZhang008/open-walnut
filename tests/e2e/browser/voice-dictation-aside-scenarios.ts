/**
 * Voice mode on, and the dictation mic of the same composer: what he dictates goes only into the box.
 *
 * 2026-12-28: with voice mode on, a sentence dictated into the box went to the session as a message of
 * its own, a pause after it was said, with the box cleared or not. The page has one microphone, so the
 * voice conversation's own stream heard the sentence the dictation recorded, took the pause after it for
 * the end of a take, and sent its own hearing of it. Now the conversation stands aside while a dictation
 * has the microphone (web/src/voice/conversation-machine.ts `dictating`) and listens again when it ends.
 *
 * An answer being read when a dictation begins is held, not cut, and goes on from the sentence it was
 * in when the dictation ends. Voice mode listens again only once the dictation's stream is closed.
 *
 * Run by voice-dictation-aside.spec.ts (Chromium) and voice-dictation-aside.webkit.spec.ts (the Mac
 * app's engine; on Linux with a stand-in recorder, whose clips hold no sound: the stand-in engine
 * below answers by whose request it is, so nothing here is judged on a clip's sound).
 *
 * One microphone is what these tests make: every stream the page opened carries the same sound
 * (`everyStream`), where the synthetic mic's own `__micGain` sets the newest stream only. The speech
 * engine is a stand-in whose words name the request they answer, so a message that goes out says
 * which recording it was: the dictation's, or the conversation's own.
 */
import { expect, test, type Page, type Route } from '@playwright/test'
import { dropFakes } from './route-teardown'
import { LONG_ANSWER, LOUD, QUIET, answer, lastReading, openVoice, restFromASentence, sends, setup, trackReading } from './voice-conversation-helpers'
import { composerMic, stubSttStatus } from './voice-selection-helpers'

/** The words the stand-in writes for a recording the conversation made, and for one the dictation made. */
export const VOICE = 'voice mode heard this'
export const DICTATED = 'dictated into the box'

/** What was asked of the speech engine, by whose recording it was; `sizes`: the length of each whole recording it was given. */
interface Engine {
  voice: string[]
  dictation: string[]
  sizes: { voice: number[]; dictation: number[] }
  /** While set, the conversation's own requests wait for it: its take stays with the engine. */
  wait: Promise<void> | null
}

/**
 * A speech engine that says whose recording it reads. The conversation's own requests are the ones
 * only it makes: a take heard in its pause (`final`), its live words (the recorder's own format,
 * where a dictation drafts WAV), and a whole take sent under its own surface.
 */
export async function namedEngine(page: Page): Promise<Engine> {
  const engine: Engine = { voice: [], dictation: [], sizes: { voice: [], dictation: [] }, wait: null }
  /** A recording's bytes: sent as it is, or as base64 inside JSON. */
  const size = (route: Route) => {
    const request = route.request()
    try {
      const audio = (request.postDataJSON() as { audio?: unknown } | null)?.audio
      if (typeof audio === 'string') return Math.round(audio.length * 0.75)
    } catch { /* the clip itself, not JSON */ }
    return request.postDataBuffer()?.length ?? 0
  }
  await stubSttStatus(page)
  await page.route('**/api/stt/warmup', (route) => route.fulfill({ json: { ok: true } }))
  await page.route('**/api/stt/save', (route) => route.fulfill({ json: { recordingId: 'rec-aside-saved', debugAudioPath: '' } }))
  await page.route('**/api/stt/transcribe**', async (route) => {
    const own = new URL(route.request().url()).searchParams.get('surface') === 'voice-conversation'
    engine[own ? 'voice' : 'dictation'].push('whole clip')
    engine.sizes[own ? 'voice' : 'dictation'].push(size(route))
    if (own && engine.wait) await engine.wait
    return route.fulfill({ json: { text: own ? VOICE : DICTATED, durationMs: 300, recordingId: own ? 'rec-aside-voice' : 'rec-aside-dictation' } })
  })
  await page.route('**/api/stt/draft', async (route) => {
    const body = route.request().postDataJSON() as { format?: string; final?: boolean }
    const own = !!body.final || body.format !== 'wav'
    engine[own ? 'voice' : 'dictation'].push(body.final ? 'take heard in its pause' : 'live words')
    if (body.final) engine.sizes.voice.push(size(route))
    if (own && engine.wait) await engine.wait
    return route.fulfill({ json: { text: own ? VOICE : DICTATED, durationMs: 100, ...(body.final ? { audioMs: 60_000 } : {}) } })
  })
  // The box's draft stays on this page: the session is the mock one every voice spec opens.
  await page.route((url) => url.pathname.startsWith('/api/drafts'), (route) => route.fulfill({ json: route.request().method() === 'GET' ? { drafts: {} } : { ok: true } }))
  return engine
}

type Mics = { __micGains?: GainNode[] }
const streams = (page: Page) => page.evaluate(() => (window as unknown as Mics).__micGains?.length ?? 0)
/** One microphone in the room: every stream the page opened of it carries the same sound. */
export const everyStream = (page: Page, level: number) => page.evaluate((v) => {
  for (const gain of (window as unknown as Mics).__micGains ?? []) gain.gain.setValueAtTime(v, gain.context.currentTime)
}, level)
/** The page's own clock runs `ms` on: voice mode hears by its timers, so a slow runner only waits longer. */
export async function pageRuns(page: Page, ms: number): Promise<void> {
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
export async function talkToVoice(page: Page) {
  await everyStream(page, LOUD)
  await expect(page.getByTestId('voice-status')).toHaveAttribute('title', 'Hearing you, pause to send', { timeout: 10_000 })
  await everyStream(page, QUIET)
  await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 20_000 })
}

export function registerDictationAsideScenarios(): void {
  // What the conversation did, step by step, for a run that fails: the page logs each change of phase with its event.
  const steps = new WeakMap<Page, string[]>()
  test.beforeEach(async ({ page }) => {
    const lines: string[] = []
    steps.set(page, lines)
    page.on('console', (message) => { if (message.text().includes('[voice]')) lines.push(message.text().slice(0, 300)) })
  })
  test.afterEach(async ({ page }, testInfo) => {
    if (testInfo.status !== testInfo.expectedStatus) process.stdout.write(`the conversation's steps:\n${(steps.get(page) ?? []).join('\n')}\n`)
    await dropFakes(page)
  })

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

  test('an answer that comes while he dictates is not read over him, and is read when the dictation ends; one being read when he begins is held and goes on from its sentence', async ({ page }) => {
    test.setTimeout(150_000)
    const captured = await setup(page, { serverVoice: true })
    await namedEngine(page)
    const column = await openVoice(page)
    const c = await composerMic(column)
    // He asks by voice, and dictates while the session works.
    await talkToVoice(page)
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

    // A long answer is being read (two pieces, three seconds) and he presses the mic in its first: the
    // reading stops at once, and the line says where.
    await trackReading(page)
    await answer(page, LONG_ANSWER)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await expect.poll(async () => (await page.getByTestId('voice-reading-said').textContent())?.length ?? 0, { timeout: 10_000 }).toBeGreaterThan(0)
    // (The badge of the dictation just made covers the key's middle for a few seconds: he presses beside it.)
    await c.mic.click({ position: { x: 5, y: 5 } })
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 3_000 })
    await expect(page.getByTestId('voice-status')).toHaveText('Dictating')
    await expect(c.mic).toHaveClass(/mic-recording/, { timeout: 15_000 })
    const askedBefore = captured.speaks.length
    const stoppedIn = await lastReading(page)
    expect(LONG_ANSWER).toContain(stoppedIn)
    await expect(page.getByTestId('voice-reading-stopped-said')).toBeVisible()
    // He dictates for longer than the rest of the answer would have taken: nothing is read meanwhile, nothing is dropped.
    await everyStream(page, LOUD)
    await pageRuns(page, 8_000)
    await everyStream(page, QUIET)
    expect(captured.speaks).toHaveLength(askedBefore)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening')
    // The dictation ends: the reading goes on by itself, from the start of the sentence it was in, to the answer's end.
    await c.mic.click()
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await expect.poll(() => captured.speaks[askedBefore] ?? '', { timeout: 10_000 }).not.toBe('')
    expect(restFromASentence(stoppedIn, captured.speaks[askedBefore]!)).toBe(true)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 30_000 })
    expect(restFromASentence(LONG_ANSWER, captured.speaks.slice(askedBefore).join(' '))).toBe(true)
    // Held, not cut: the session was told of no cut, and nothing new was sent.
    expect(captured.cuts).toEqual([])
    expect(await sends(page)).toHaveLength(1)
  })

  test('speech that runs on past the key that ends the dictation: voice mode takes only what was said after the dictation\'s stream closed', async ({ page }) => {
    test.setTimeout(120_000)
    await setup(page, { serverVoice: true })
    const engine = await namedEngine(page)
    const c = await voiceThenDictation(page)
    // He talks for five seconds, presses the key in the middle of a word, and talks on a little.
    await everyStream(page, LOUD)
    await pageRuns(page, 5_000)
    await c.mic.click()
    await expect(c.mic).not.toHaveClass(/mic-recording/, { timeout: 15_000 })
    await pageRuns(page, 1_500)
    await everyStream(page, QUIET)
    // What he said into the box is there, once; what he said after the key is voice mode's own take.
    await expect(c.textarea).toHaveValue(DICTATED, { timeout: 20_000 })
    await expect.poll(async () => (await sends(page)).map((m) => m.message), { timeout: 30_000 }).toEqual([VOICE])
    // The take holds the second and a half after the key and its own pause, nothing of the five seconds before:
    // a recorder whose clips are real is far under the dictation's. (The stand-in recorder's clips say nothing.)
    const real = await page.evaluate(() => !(window as unknown as { __standInRecorder?: boolean }).__standInRecorder)
    if (!real) return
    const dictated = Math.max(...engine.sizes.dictation)
    const taken = Math.max(...engine.sizes.voice)
    expect(dictated).toBeGreaterThan(0)
    expect(taken).toBeGreaterThan(0)
    expect(taken).toBeLessThan(dictated * 0.75)
  })

  test('paused while the session works, then a dictation, a tap on the voice key in it, and its end: voice mode has its microphone, and hears a talk-over of the answer', async ({ page }) => {
    test.setTimeout(120_000)
    await setup(page, { serverVoice: true })
    await namedEngine(page)
    const column = await openVoice(page)
    const c = await composerMic(column)
    await talkToVoice(page)
    // Two taps while it works: the first asks to say more, the second, with nothing said, pauses. The microphone closes.
    await column.getByTestId('voice-orb').click()
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening', { timeout: 10_000 })
    await column.getByTestId('voice-orb').click()
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'paused', { timeout: 10_000 })
    // He dictates, and taps the voice key while the dictation records: paused no more, and waiting its turn.
    await c.mic.click()
    await expect(c.mic).toHaveClass(/mic-recording/, { timeout: 15_000 })
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'paused')
    await column.getByTestId('voice-orb').click()
    await expect(page.getByTestId('voice-status')).toHaveText('Dictating', { timeout: 10_000 })
    await c.mic.click()
    await expect(c.mic).not.toHaveClass(/mic-recording/, { timeout: 15_000 })
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'waiting', { timeout: 10_000 })
    // The answer is read, and he talks over it: heard, so the reading stops where it was, before its end.
    // (With no microphone it would be read to its end, three seconds, and no line would say where it stopped.)
    await answer(page, LONG_ANSWER)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'speaking', { timeout: 20_000 })
    await expect.poll(async () => (await page.getByTestId('voice-reading-said').textContent())?.length ?? 0, { timeout: 10_000 }).toBeGreaterThan(0)
    await everyStream(page, LOUD)
    await expect(page.getByTestId('voice-reading-stopped-said')).toBeVisible({ timeout: 5_000 })
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'listening')
    await everyStream(page, QUIET)
  })

  test('a dictation begun and ended while the take before is still with the engine: what he says on to the voice is recorded', async ({ page }) => {
    test.setTimeout(120_000)
    await setup(page, { serverVoice: true })
    const engine = await namedEngine(page)
    const column = await openVoice(page)
    const c = await composerMic(column)
    // His take stays with the engine for now.
    let heard = () => {}
    engine.wait = new Promise<void>((resolve) => { heard = resolve })
    await everyStream(page, LOUD)
    await expect(page.getByTestId('voice-status')).toHaveAttribute('title', 'Hearing you, pause to send', { timeout: 10_000 })
    await everyStream(page, QUIET)
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'transcribing', { timeout: 20_000 })
    // A dictation, begun and ended at once.
    await c.mic.click()
    await expect(c.mic).toHaveClass(/mic-recording/, { timeout: 15_000 })
    await c.mic.click()
    await expect(c.mic).not.toHaveClass(/mic-recording/, { timeout: 15_000 })
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'transcribing')
    // He talks on to the voice: a recording stands by again, and the keys say it hears him.
    await everyStream(page, LOUD)
    await expect(page.getByTestId('voice-status')).toHaveText('Listening', { timeout: 10_000 })
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-phase', 'transcribing')
    await everyStream(page, QUIET)
    engine.wait = null
    heard()
    // The take before goes out, and what he said on after it is not lost: it was recorded, heard, and waits over the box as his to send.
    await expect.poll(async () => (await sends(page)).map((m) => m.message), { timeout: 40_000 }).toEqual([VOICE])
    await expect(page.getByTestId('voice-aside')).toContainText(VOICE, { timeout: 40_000 })
  })
}
