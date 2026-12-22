/**
 * A press on the mic draws its starting look before the microphone is asked for, in a real
 * engine. Shared by mic-press-first-frame.spec.ts (Chromium) and
 * mic-press-first-frame.webkit.spec.ts (the Mac app's engine).
 *
 * 2026-12-17, the Mac app: the first frame after a press on the mic came only once getUserMedia
 * had answered, past its 100 ms budget: WKWebView stops drawing the page while it opens the device.
 * The synthetic mic's `holdMs` imitates that (the page's thread is held while the device opens),
 * and the page measures a press the way the click budget does (web/src/utils/click-latency.ts):
 * from the click's own time to the task after the next frame.
 *
 * Two things are judged. The order, on any machine: what the first frame after the press holds,
 * and whether the microphone had been asked for when that frame was read as drawn (the task after
 * it, where the click budget takes its time); a loaded machine makes every time longer and leaves
 * the order as it is. And the budget itself, the app's own 100 ms from the click to its first
 * frame (CLIENT_BUDGETS.click), with a microphone that holds the page 100, 250 and 500 ms: on a
 * machine with a core to spare (cpu-reference.ts machineQuiet, as the other budget specs judge a
 * wall clock). On a machine without one the wall clock counts the wait for a core, so those
 * scenarios end with no conclusion (skipped, with what was read), never as passed.
 *
 * What stops a change from landing is the order, not the 100 ms. A skipped scenario leaves the run's
 * exit code at 0, and on a machine that is busy the whole run (a full suite beside other workers)
 * the budget may never be judged at all. So the budget scenarios are a reading taken when the
 * machine allows one, not a gate: a "passed" run of this spec says the order held, and says the
 * 100 ms held only where these scenarios are listed as passed, not as skipped.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { CLIENT_BUDGETS } from '../../../src/core/usage-watch/client-budgets'
import { machineQuiet } from './cpu-reference'
import { endWithoutConclusion, installEventStart, startNote, unconcluded, type EventStartFrom, type EventStartPage } from './event-start'
import { stubEngine, openComposer, type Dictation, type EngineLane } from './stt-failure-helpers'
import { useSyntheticMic, type SyntheticMicOptions } from './fake-mic'
import { useStandInRecorder } from './webkit-recorder'

/**
 * The opener asks for the device this long after the press at the latest, drawn or not
 * (GIVE_UP_MS in web/src/utils/capture-open.ts; tests/web/capture-open.test.ts holds this number
 * to it).
 */
export const OPENER_LIMIT_MS = 800

/** What the page saw of one trusted press on a mic button. */
export interface MicPress {
  /** The click to the task after the next frame, in ms: the click budget's own number. Null until then. */
  firstFrameMs: number | null
  /** The button's class and title in the first frame's callbacks: what that frame draws. */
  look: string
  title: string | null
  /** getUserMedia calls between the press and the first frame's callbacks. */
  askedInFirstFrame: number
  /** The same, up to the task after the first frame: when the click budget reads the frame as drawn. Null until then. */
  askedWhenDrawn: number | null
  /** The same, up to the start of the frame after the first. Null until then. */
  askedByNextFrame: number | null
  /** The press's first getUserMedia call, in ms from the click (null: none yet). */
  askedMs: number | null
  /** The click to the start of the frame after the first, in ms. */
  nextFrameMs: number
  /** Where the click's time was read: its event's own time stamp, or the page's listener (see watchMicPresses). */
  clickTimeFrom: EventStartFrom
}

interface PressRecord {
  t0: number
  t0From: EventStartFrom
  nextFrameAt: number
  firstFrameAt: number | null
  look: string
  title: string | null
  askedBefore: number
  askedInFirstFrame: number
  askedWhenDrawn: number | null
  askedByNextFrame: number | null
}

/**
 * Every trusted press on a `.mic-btn` is measured in the page (`__micPresses`). Call before the page
 * loads. The listener is on the document in the capture phase, so its frame callback is asked for
 * before any of the app's and runs first in the frame, and its task after that frame is posted
 * before any of the app's: what it reads is what the app had done before that frame, and before
 * the frame was read as drawn, at any load.
 *
 * The click's time is its event's own time stamp where that is on the page's clock, as the click
 * budget takes it. macOS WebKit under automation stamps events on another clock (event-start.ts,
 * the one reader of an event's time in these specs), which read every first frame as long before its
 * click: there the click's time is this listener's, the first to run for the click, so the wait
 * from the input to the listener is not in the number, and each reading says which of the two it is.
 */
export async function watchMicPresses(page: Page): Promise<void> {
  await installEventStart(page)
  await page.addInitScript(() => {
    const win = window as unknown as { __micPresses?: PressRecord[]; __micAsked?: number[] }
    win.__micPresses = []
    const tasks: Array<() => void> = []
    const channel = new MessageChannel()
    channel.port1.onmessage = () => { tasks.shift()?.() }
    document.addEventListener('click', (e) => {
      const mic = e.target instanceof Element ? e.target.closest('.mic-btn') : null
      if (!mic || !e.isTrusted) return
      const asked = () => (win.__micAsked?.length ?? 0) - press.askedBefore
      const { t0, from } = (window as unknown as EventStartPage).__walnutEventStart(e)
      const press: PressRecord = {
        t0, t0From: from,
        nextFrameAt: 0, firstFrameAt: null, look: '', title: null,
        askedBefore: win.__micAsked?.length ?? 0, askedInFirstFrame: 0, askedWhenDrawn: null, askedByNextFrame: null,
      }
      win.__micPresses!.push(press)
      requestAnimationFrame(() => {
        press.look = mic.className
        press.title = mic.getAttribute('title')
        press.askedInFirstFrame = asked()
        requestAnimationFrame(() => { press.askedByNextFrame = asked(); press.nextFrameAt = performance.now() })
        // A frame, then a task: the frame's callbacks run before its paint, a task posted from one after it.
        tasks.push(() => { press.askedWhenDrawn = asked(); press.firstFrameAt = performance.now() })
        channel.port2.postMessage(0)
      })
    }, true)
  })
}

/** The newest press, once its first frame is drawn and the frame after it has begun. */
export async function lastMicPress(page: Page): Promise<MicPress> {
  await expect.poll(() => page.evaluate(() => {
    const presses = (window as unknown as { __micPresses?: PressRecord[] }).__micPresses ?? []
    const last = presses[presses.length - 1]
    return !!last && last.firstFrameAt !== null && last.askedByNextFrame !== null
  }), { message: 'the frame after the press is drawn, and the next one has begun', timeout: 15_000 }).toBe(true)
  return page.evaluate(() => {
    const win = window as unknown as { __micPresses: PressRecord[]; __micAsked?: number[] }
    const press = win.__micPresses[win.__micPresses.length - 1]!
    const asked = (win.__micAsked ?? [])[press.askedBefore]
    return {
      firstFrameMs: press.firstFrameAt === null ? null : press.firstFrameAt - press.t0,
      look: press.look,
      title: press.title,
      askedInFirstFrame: press.askedInFirstFrame,
      askedWhenDrawn: press.askedWhenDrawn,
      askedByNextFrame: press.askedByNextFrame,
      askedMs: asked === undefined ? null : asked - press.t0,
      nextFrameMs: press.nextFrameAt - press.t0,
      clickTimeFrom: press.t0From,
    }
  })
}

/**
 * The order every scenario holds: the first frame after the press draws the starting look, and the
 * microphone is not asked for before that frame is drawn and read as drawn. The opener's one
 * exception is its limit: a page that has not drawn the frame OPENER_LIMIT_MS after the press is
 * asked then. So a microphone asked for before the frame was read as drawn must have been asked
 * for that late; on a machine that draws its frame in time the exception never applies.
 */
export function expectLookDrawnFirst(press: MicPress): void {
  expect(press.look, 'the starting ring is what the first frame draws').toMatch(/\bmic-starting\b/)
  expect(press.look, 'not yet the recording look').not.toMatch(/\bmic-recording\b/)
  if (press.askedWhenDrawn === 0) {
    expect(press.askedInFirstFrame, 'the microphone was not asked for before that frame').toBe(0)
    return
  }
  // 5 ms: the engines round the clock the page reads (WebKit to a whole millisecond).
  expect(press.askedMs, `the microphone was asked for before the press's frame was read as drawn (${Math.round(press.firstFrameMs ?? -1)} ms after the press): only the opener's limit may do that, ${OPENER_LIMIT_MS} ms after the press`)
    .toBeGreaterThanOrEqual(OPENER_LIMIT_MS - 5)
}

export const setMicOpen = (page: Page, open: SyntheticMicOptions) =>
  page.evaluate((o) => { (window as unknown as { __micOpen?: SyntheticMicOptions }).__micOpen = o }, open)

export const micAskedCount = (page: Page) =>
  page.evaluate(() => (window as unknown as { __micAsked?: number[] }).__micAsked?.length ?? 0)

/** Live tracks of every stream the synthetic mic handed out. */
export const liveMicTracks = (page: Page) =>
  page.evaluate(() => ((window as unknown as { __micStreams?: MediaStream[] }).__micStreams ?? [])
    .flatMap((s) => s.getTracks()).filter((t) => t.readyState === 'live').length)

/**
 * The composer with a synthetic mic and a canned engine that hears every take, in any engine. An
 * engine with no recorder of its own (Linux WebKit) gets the stand-in one and a mic with no sound:
 * the press and the start are what these scenarios are about.
 */
export async function openPressComposer(page: Page, open: SyntheticMicOptions = {}): Promise<Dictation & { lane: EngineLane }> {
  await useStandInRecorder(page)
  const standIn = page.context().browser()?.browserType().name() === 'webkit' && process.platform === 'linux'
  await useSyntheticMic(page, { ...open, ...(standIn ? { bare: true } : {}) })
  await watchMicPresses(page)
  const lane = await stubEngine(page)
  lane.phase = 'recovered'
  return { ...(await openComposer(page)), lane }
}

/** Press again to stop, and wait until the button is idle (the take's words, or its error, are in). */
export async function stopTake(mic: Locator): Promise<void> {
  await mic.click()
  await expect(mic).not.toHaveClass(/mic-recording|mic-transcribing/, { timeout: 20_000 })
}

export const STARTING_TITLE = 'Starting the microphone: speak when it turns red'

export function registerMicPressScenarios(): void {
  test('the first frame after the press shows the starting look, and the microphone is asked for only after it', async ({ page }) => {
    test.setTimeout(90_000)
    // The device holds the page for 400 ms while it opens, as the Mac app's does.
    const d = await openPressComposer(page, { holdMs: 400 })
    await expect(d.mic).toHaveAttribute('title', 'Voice input')

    await d.mic.click()
    const press = await lastMicPress(page)
    expectLookDrawnFirst(press)
    expect(press.title).toBe(STARTING_TITLE)

    // Then it is asked for, once, and the take starts.
    await expect.poll(() => micAskedCount(page), { timeout: 15_000 }).toBe(1)
    await expect(d.mic).toHaveClass(/mic-recording/, { timeout: 15_000 })
    expect(await micAskedCount(page)).toBe(1)

    await stopTake(d.mic)
    await expect.poll(() => liveMicTracks(page), { message: 'the microphone is closed after the take' }).toBe(0)
  })

  test('a slow microphone that leaves the page free: the same order, and the look stays until it opens', async ({ page }) => {
    test.setTimeout(90_000)
    const d = await openPressComposer(page, { openDelayMs: 1200 })

    await d.mic.click()
    const press = await lastMicPress(page)
    expectLookDrawnFirst(press)
    await expect.poll(() => micAskedCount(page), { timeout: 15_000 }).toBe(1)
    // Asked for and not open yet: still the starting look, not idle and not recording.
    await expect(d.mic).toHaveClass(/mic-starting/)
    await expect(d.mic).not.toHaveClass(/mic-recording/)
    await expect(d.mic).toHaveClass(/mic-recording/, { timeout: 15_000 })
    await stopTake(d.mic)
  })

  test('a press taken back before its frame is drawn never opens the microphone', async ({ page }) => {
    test.setTimeout(90_000)
    const d = await openPressComposer(page)
    await expect(d.mic).toHaveAttribute('title', 'Voice input')

    // Two presses in one task: on, then off, before any frame.
    await d.mic.evaluate((el: HTMLElement) => { el.click(); el.click() })
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 300)))))
    expect(await micAskedCount(page), 'the microphone was never asked for').toBe(0)
    await expect(d.mic).not.toHaveClass(/mic-starting|mic-recording/)
    await expect(d.mic).toHaveAttribute('title', 'Voice input')

    // The next press records as usual.
    await d.mic.click()
    await expect(d.mic).toHaveClass(/mic-recording/, { timeout: 15_000 })
    expect(await micAskedCount(page)).toBe(1)
    await stopTake(d.mic)
    await expect.poll(() => liveMicTracks(page)).toBe(0)
  })

  test('a refused microphone says so after the starting look, and the next press asks again', async ({ page }) => {
    test.setTimeout(90_000)
    const d = await openPressComposer(page, { refuse: 'NotAllowedError' })

    await d.mic.click()
    const press = await lastMicPress(page)
    expectLookDrawnFirst(press)
    await expect(d.bubble).toContainText('Microphone permission denied', { timeout: 15_000 })
    await expect(d.mic).not.toHaveClass(/mic-starting|mic-recording/)
    expect(await liveMicTracks(page)).toBe(0)

    // Allowed now: the next press asks again and records.
    await setMicOpen(page, {})
    await d.mic.click()
    await expect.poll(() => micAskedCount(page), { timeout: 15_000 }).toBe(2)
    await expect(d.mic).toHaveClass(/mic-recording/, { timeout: 15_000 })
    await stopTake(d.mic)
  })

  // The budget itself. The stub holds the page's thread while the device opens (inside the call, or
  // in a task just after it, which is the order the Mac app's log showed): before the fix the first
  // frame came after the hold, 130 ms and more past the click.
  const HOLDS: Array<[string, SyntheticMicOptions]> = [
    ['holds the page 100 ms while it opens', { holdMs: 100 }],
    ['holds the page 250 ms while it opens', { holdMs: 250 }],
    ['holds the page 500 ms while it opens', { holdMs: 500 }],
    ['answers the call and then holds the page 250 ms', { holdMs: 250, holdStartMs: 2 }],
  ]
  for (const [how, open] of HOLDS) {
    test(`a microphone that ${how}: every press draws its first frame inside the click budget`, async ({ page }) => {
      test.setTimeout(120_000)
      const d = await openPressComposer(page, open)
      await expect(d.mic).toHaveAttribute('title', 'Voice input')
      // From here to the verdict below: the machine's own use over these presses.
      machineQuiet()
      const presses: MicPress[] = []
      for (let n = 0; n < 3; n++) {
        await d.mic.click()
        presses.push(await lastMicPress(page))
        await expect(d.mic).toHaveClass(/mic-recording/, { timeout: 15_000 })
        await stopTake(d.mic)
        await d.textarea.fill('')
      }
      const quiet = machineQuiet()
      const firstFrames = presses.map((press) => Math.round(press.firstFrameMs ?? -1))
      const from = [...new Set(presses.map((press) => press.clickTimeFrom))].join(' and ')
      const read = `first frames ${JSON.stringify(firstFrames)} ms after the click (its time read from the ${from}), budget ${CLIENT_BUDGETS.click} ms, a core to spare: ${quiet}${startNote(presses.map((press) => press.clickTimeFrom))}`
      test.info().annotations.push({ type: 'mic-press-first-frame', description: read })
      // Said before anything is judged, so a run that fails on the order still carries its readings.
      console.log(`[mic-press] ${how}: ${read}`)
      for (const press of presses) expectLookDrawnFirst(press)
      test.skip(!quiet, `no conclusion: this machine has no core to spare, so the wall clock counts the wait for one (${read})`)
      expect(Math.max(...firstFrames), read).toBeLessThanOrEqual(CLIENT_BUDGETS.click)
      // A click timed from the listener is a lower bound, and this spec reads no upper one (its
      // press is locator.click): it may fail the budget above, never pass it (event-start.ts).
      const reasons: string[] = []
      unconcluded(reasons, `the click to its first frame within ${CLIENT_BUDGETS.click} ms`, Math.max(...firstFrames) <= CLIENT_BUDGETS.click, presses.every((press) => press.clickTimeFrom === 'event'), read)
      endWithoutConclusion(test, reasons)
    })
  }
}
