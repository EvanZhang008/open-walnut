/**
 * A take that ends without words leaves the box being typed in its caret, in a real engine. Shared
 * by mic-typing-caret.spec.ts (Chromium) and the two files of the Mac app's engine,
 * mic-typing-caret-refused.webkit.spec.ts and mic-typing-caret.webkit.spec.ts.
 *
 * 2026-12-18, WebKit: with the caret in the composer, a press on the mic that was refused left the
 * composer focused and dead. Keys still reached it and nothing typed entered it until it was
 * clicked again, so the words typed next were lost. When a take ended without words the mic
 * removed the page's selection (to give back a passage it had kept), and in WebKit the caret of a
 * focused text box is part of that selection. A take ends without words in five ways, and each is
 * a scenario here: the microphone is refused, it fails to start, the take holds no sound, the
 * transcription comes back empty, the transcription fails.
 *
 * What is judged is the text in the box: typed before the take, typed after it without a click,
 * all of it there in the order typed. The class behind it (every place where script removes the
 * page's selection) is held from the source by tests/web/selection-release.test.ts.
 *
 * The third way needs a microphone the page can hear as silent, so it runs where the engine has a
 * recorder of its own (Chromium): Playwright's Linux WebKit records through a stand-in
 * (webkit-recorder.ts) whose take is not listened to and always goes to the engine. The other
 * four run in every engine.
 *
 * Two groups, because of what a recording needs. The takes that end before a stream is open (the
 * first two ways, the refusal while typing, the five presses) need no AudioContext: passed or
 * failed, each ends on the count of AudioContexts made on its page, which is none
 * (no-audio-context.ts), and their WebKit file pins a plain user agent, so it may run on a
 * person's Mac. The takes that record (the other three ways) need the synthetic microphone's
 * AudioContext, which in WebKit takes the voice-test agent and opens a Mac's audio output: their
 * WebKit file is for Linux only.
 *
 * Which engine these catch the defect in: WebKit. On the code before the fix (45d380e7e4, run on
 * Linux 2026-12-18) every scenario here passed in Chromium, which keeps a text box's caret apart
 * from the page's selection, and in WebKit the four ways that ran and the five presses failed. So
 * the Chromium file guards against a regression there, and the WebKit files are the ones that
 * are red on the defect.
 */
import { expect, test, type Page } from '@playwright/test'
import type { SyntheticMicOptions } from './fake-mic'
import type { Dictation, EngineLane } from './stt-failure-helpers'
import { micAskedCount, openPressComposer, stopTake } from './mic-press-first-frame-helpers'
import { expectNoAudioContext } from './no-audio-context'

const BEFORE = 'typed before '
const AFTER = 'typed after'

const recorderIsStandIn = (page: Page) =>
  page.evaluate(() => (window as unknown as { __standInRecorder?: boolean }).__standInRecorder === true)

/** Two frames: the page has drawn the idle button and run what follows that draw. */
const settled = (page: Page) =>
  page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))

/** The caret into the composer by a click, as a person puts it there, and the first words. */
async function typeBefore(page: Page, d: Dictation): Promise<void> {
  await d.textarea.click()
  await page.keyboard.type(BEFORE)
  await expect(d.textarea).toHaveValue(BEFORE)
}

/** The take is over and said why; then the person goes on typing, with no click in between. */
async function expectTypingGoesOn(page: Page, d: Dictation): Promise<void> {
  await expect(d.mic).not.toHaveClass(/mic-starting|mic-recording|mic-transcribing/, { timeout: 20_000 })
  await expect(d.bubble, 'the take ended without words and says why').toBeVisible({ timeout: 20_000 })
  await settled(page)
  await page.keyboard.type(AFTER)
  await expect(d.textarea, 'what is typed after a take that ended without words enters the box').toHaveValue(BEFORE + AFTER)
}

/** A take that starts, runs a moment and is stopped. */
async function recordAndStop(page: Page, d: Dictation): Promise<void> {
  await d.mic.click()
  await expect(d.mic).toHaveClass(/mic-recording/, { timeout: 15_000 })
  await page.waitForTimeout(700)
  await stopTake(d.mic)
}

type Way = {
  name: string
  mic: SyntheticMicOptions
  /** Needs the page to hear the microphone as silent: skipped where the recorder is a stand-in. */
  heardAsSilent?: boolean
  engine?: (page: Page, lane: EngineLane) => Promise<void>
  take: (page: Page, d: Dictation) => Promise<void>
}

const press = async (_page: Page, d: Dictation): Promise<void> => { await d.mic.click() }

/** The microphone never opens: no stream, so no recorder, no meter and no AudioContext. */
const REFUSED: Way[] = [
  { name: 'a refused microphone', mic: { refuse: 'NotAllowedError' }, take: press },
  { name: 'a microphone that fails to start', mic: { refuse: 'NotReadableError' }, take: press },
]

/** The microphone opens and the take is recorded: the synthetic microphone and the meter each make an AudioContext. */
const RECORDED: Way[] = [
  { name: 'a take with no sound in it', mic: { gain: 0 }, heardAsSilent: true, take: recordAndStop },
  {
    name: 'a transcription that comes back empty',
    mic: {},
    // Registered after the canned engine's routes, so these answer first: the engine hears nothing.
    engine: async (page) => {
      const nothing = { status: 200, contentType: 'application/json', body: JSON.stringify({ text: '', durationMs: 40 }) }
      await page.route('**/api/stt/draft', (route) => route.fulfill(nothing))
      await page.route('**/api/stt/transcribe**', (route) => route.fulfill(nothing))
    },
    take: recordAndStop,
  },
  {
    name: 'a transcription that fails',
    mic: {},
    engine: async (_page, lane) => { lane.phase = 'failing' },
    take: recordAndStop,
  },
]

/** One scenario for each way. */
function registerWays(ways: Way[]): void {
  for (const way of ways) {
    test(`${way.name}, with the caret in the composer: what is typed after it enters the box`, async ({ page }) => {
      test.setTimeout(90_000)
      const d = await openPressComposer(page, way.mic)
      test.skip(!!way.heardAsSilent && await recorderIsStandIn(page), 'the recorder here is a stand-in and its take is not listened to: this way runs where the engine records (Chromium)')
      await way.engine?.(page, d.lane)
      await typeBefore(page, d)
      await way.take(page, d)
      await expectTypingGoesOn(page, d)
    })
  }
}

/** The takes that record and still end without words: no sound, an empty transcription, a failed one. */
export function registerRecordedTakeScenarios(): void {
  registerWays(RECORDED)
}

/**
 * The takes that end before a stream is open: a refused microphone, one that fails to start, a
 * refusal that arrives while words are typed, five refusals in a row. Passed or failed, each ends
 * on the count of AudioContexts made on its page: none.
 */
export function registerRefusedTakeScenarios(): void {
  test.describe('a microphone that never opens', () => {
    test.afterEach(async ({ page }, info) => { await expectNoAudioContext(page, info.title) })
    refusedTakeScenarios()
  })
}

function refusedTakeScenarios(): void {
  registerWays(REFUSED)

  // The order the browser fuzz found it in (seed 1219): the press first, then the box and the
  // words at once, and the refusal arrives while the words are being typed. The microphone refuses
  // REFUSES_AFTER_MS after it is asked for (a refusal made at a prompt), and the words take longer
  // than that to type, even when the page asks for the microphone as late as it ever does.
  const REFUSES_AFTER_MS = 400
  test('a microphone refused while words are being typed: every word typed enters the box', async ({ page }) => {
    test.setTimeout(90_000)
    const d = await openPressComposer(page, { refuse: 'NotAllowedError', openDelayMs: REFUSES_AFTER_MS })
    const words = 'one two three four five six seven eight nine ten '
    await d.mic.click()
    await d.textarea.focus()
    await page.keyboard.type(words, { delay: 40 })
    const typedAt = await page.evaluate(() => performance.now())
    await expect(d.bubble).toBeVisible({ timeout: 20_000 })
    const askedAt = await page.evaluate(() => (window as unknown as { __micAsked?: number[] }).__micAsked?.[0] ?? null)
    expect(askedAt, 'the microphone was asked for').not.toBeNull()
    // Not judged when the refusal came after the last word (a page held that long): the order this
    // scenario is about did not happen in this run.
    test.skip(askedAt! + REFUSES_AFTER_MS >= typedAt, `no conclusion: the refusal came ${Math.round(askedAt! + REFUSES_AFTER_MS - typedAt)} ms after the last word was typed, not while the words were typed`)
    await settled(page)
    await page.keyboard.type('eleven')
    await expect(d.textarea).toHaveValue(`${words}eleven`)
  })

  // The same refusal again and again, the way the fuzz pressed: each one used to take the caret.
  test('a refused microphone pressed five times while typing: every word typed enters the box', async ({ page }) => {
    test.setTimeout(90_000)
    const d = await openPressComposer(page, { refuse: 'NotAllowedError' })
    await d.textarea.click()
    let typed = ''
    for (let n = 1; n <= 5; n++) {
      await d.mic.click()
      const word = `word${n} `
      await page.keyboard.type(word)
      typed += word
      // This press's own refusal, not the one before it: the microphone was asked for the nth
      // time (the synthetic mic refuses in that call), the starting look it put up is gone, and
      // the bubble says why. Then the page has run what follows that draw.
      await expect.poll(() => micAskedCount(page), { message: `press ${n} asked for the microphone`, timeout: 20_000 }).toBe(n)
      await expect(d.mic).not.toHaveClass(/mic-starting|mic-recording|mic-transcribing/, { timeout: 20_000 })
      await expect(d.bubble).toBeVisible({ timeout: 20_000 })
      await settled(page)
      await expect(d.textarea, `the word typed with press ${n} is in the box`).toHaveValue(typed)
    }
    // After the last refusal has landed: the box still takes typing.
    await page.keyboard.type('after')
    await expect(d.textarea).toHaveValue(`${typed}after`)
  })
}
