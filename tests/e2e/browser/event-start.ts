/**
 * When an input began, on the page's clock: the one way a browser spec reads an event's time, and
 * how a budget is judged when that time is not known.
 *
 * A spec that times what follows a click or a key (its first frame, its work settled) starts its
 * clock at the event's own `timeStamp`, which is on performance.now()'s clock in Chromium and in
 * WebKit on Linux. macOS WebKit under automation stamps the events it is sent on another clock, so
 * `performance.now() - e.timeStamp` is a huge negative number there: every time read from it is
 * negative and a budget held as "at most N ms" passes whatever the page did, and a wait for a time
 * of zero or more never ends (2026-12-22: page-switch-working-draws.webkit.spec.ts waited 30 s for
 * a click whose frames had long settled).
 *
 * So a stamp that is not a time on the page's clock so far (not finite, zero or less, or later
 * than now by more than STAMP_AHEAD_MS) is not used: the start falls back to performance.now() in
 * the listener, and says so (`from: 'listener'`). That start leaves out the wait between the input
 * and its handler (work an earlier input started), which is the input delay a budget is there to
 * catch, so a time read from it is a lower bound of the real one. It may fail a budget, never pass
 * it: a budget passes on an upper bound only, and a run whose lower bound holds and whose upper
 * bound does not ends with NO CONCLUSION (skipped with both readings, never passed; `unconcluded`,
 * `endWithoutConclusion`). With every start the event's own, the two bounds are the one reading
 * and a budget is judged as it always was.
 *
 * The upper bound: the page's performance.now() read just before the tool sends the input
 * (`anchorSend`), to the frame, on the same clock. It counts the round trip of that read and the
 * tool's dispatch on top of the real time, so a spec that judges by it sends the input the
 * cheapest way (`clickAt`: the target already in place, then page.mouse). Inputs sent in a row
 * (page.keyboard.type) have one read before the first; each later one is placed by its stamp's
 * distance from the first stamp, which is right on any clock that runs at the page's rate
 * (`anchoredUppers`, with its margin).
 *
 * Starts looked at and not taken (2026-12-22): Event Timing's `startTime` is the event's own stamp
 * by definition, so it is on the same other clock; a Date.now() taken in the test process before
 * the send, against the page's performance.timeOrigin + now(), mixes a wall clock with a monotonic
 * one, which move apart (NTP), so it can read below the real time.
 *
 * The specs' listeners run inside the page (an init script or page.evaluate), where nothing can be
 * imported: `installEventStart` puts `window.__walnutEventStart(e)` on the page, and the listener
 * calls it first thing. Ratchet: tests/core/browser-event-start-ratchet.test.ts (no other read of
 * an event's `.timeStamp` under tests/e2e), and browser-event-start-verdict-ratchet.test.ts beside it (no
 * time limit from an input judged on its lower bound alone). The same rule in the product:
 * web/src/utils/input-time.ts.
 *
 * Test-only trial switch: PW_EVENT_START_TRIAL (event-start-trial.ts), which proves the listener path
 * on Linux; a run with it set never ends as a success.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { runningTrial, trialOn, trialVerdict } from './event-start-trial'

/** Where a start was read: the event's own time stamp, or performance.now() in the listener. */
export type EventStartFrom = 'event' | 'listener'
export interface EventStart { t0: number; from: EventStartFrom }
/** What the page's listener gets: the start, and the event's stamp as it is (only the difference of two stamps of the same `from` means anything). */
export interface PageEventStart extends EventStart { stamp: number }
/** The page's side, for a listener's cast: `(window as unknown as EventStartPage).__walnutEventStart(e)`. */
export interface EventStartPage { __walnutEventStart: (e: Event) => PageEventStart }

/**
 * How far a stamp may be ahead of now and still be the event's own, ms. WebKit's performance.now()
 * steps by whole ms (linux-event-clock-probe in the task's evidence: every reading a whole ms), and
 * the stamp may be rounded on another grid: one step for each of the two roundings. A clock a whole
 * clock away is far past it.
 */
export const STAMP_AHEAD_MS = 2

/**
 * The start of an input stamped `stamp`, read at `now` (both on the page's clock, ms). The 2 in it
 * is STAMP_AHEAD_MS written out: the page gets this function's own source and nothing around it.
 */
export function eventStart(stamp: number, now: number): EventStart {
  return Number.isFinite(stamp) && stamp > 0 && stamp <= now + 2 ? { t0: Math.min(stamp, now), from: 'event' } : { t0: now, from: 'listener' }
}

/** What runs in the page: eventStart over the event's own stamp, read when the listener calls it (and the trial switch, `window.__walnutEventTrial`). */
export const EVENT_START_SCRIPT = `window.__walnutEventStart = (e) => {
  const now = performance.now();
  const trial = window.__walnutEventTrial || {};
  const stamp = e.timeStamp + (trial.shift || 0);
  const start = (${eventStart.toString()})(stamp, now);
  if (trial.stallAfter > 0) { const until = performance.now() + trial.stallAfter; while (performance.now() < until) {} }
  return { t0: start.t0, from: start.from, stamp };
};`

/** This run's trial (event-start-trial.ts): all zero in a real run. */
const trialHere = () => runningTrial(trialOn() ? test.info().config.globalTeardown : null)

const onEveryLoad = new WeakSet<Page>()

/**
 * `window.__walnutEventStart` on this page now and on every document it loads from here on. Call
 * it before the listener that uses it is put on the page (an init script registered after this
 * one runs after it).
 */
export async function installEventStart(page: Page): Promise<void> {
  const trial = trialHere()
  const script = `window.__walnutEventTrial = ${JSON.stringify(trial)};\n${EVENT_START_SCRIPT}`
  if (!onEveryLoad.has(page)) {
    onEveryLoad.add(page)
    await page.addInitScript(script)
  }
  await page.evaluate(script)
}

/**
 * The page's performance.now(), read just before the tool sends an input: the start of that input's
 * upper bound. Send the input at once after it.
 */
export async function anchorSend(page: Page): Promise<number> {
  return page.evaluate((stall) => {
    const at = performance.now()
    if (stall > 0) setTimeout(() => { const until = performance.now() + stall; while (performance.now() < until) { /* the trial's stall */ } }, 0)
    return at
  }, trialHere().stallBefore)
}

/**
 * A click on `target` sent the cheapest way, for an upper bound that counts as little of the tool
 * as can be: the target scrolled into view and visible first, then the anchor read, then
 * page.mouse.click on its middle (what locator.click clicks, without its waits after the anchor).
 * The pointer moves there after the anchor, as part of the click: work its hover starts delays the
 * press as it does under locator.click, and is in both bounds (review r2 S1). Returns the anchor.
 */
export async function clickAt(page: Page, target: Locator): Promise<number> {
  await target.scrollIntoViewIfNeeded()
  await target.waitFor({ state: 'visible' })
  const box = await target.boundingBox()
  if (!box) throw new Error('the target has no box to click')
  const at = await anchorSend(page)
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  return at
}

/**
 * The upper bound's margin over two readings of the page's performance.now(), ms: WebKit steps it
 * by whole ms (Chromium by a tenth), so the difference of two readings is short of the true one by
 * under 1 ms.
 */
export const COARSE_MS = 1

/** An input's time to `at` (the frame) as an upper bound, from the anchor read before it was sent. */
export function upperFromAnchor(at: number, anchor: number): number {
  return at - anchor + COARSE_MS
}

/**
 * How fast the clock behind the stamps may run against the page's, as a share: 500 ppm, ntpd's
 * limit on slewing a wall clock (the stamps may be a wall clock's). A faster slew or a step makes an
 * input's place come out after its listener ran, which `anchoredUppers` reads as no bound at all.
 */
export const STAMP_RATE_SHARE = 500e-6

/**
 * Upper bounds of inputs sent in a row after one anchor read (page.keyboard.type), each from its
 * frame `at`: the first input was sent after the anchor, so on the stamps' clock every input came at
 * least `stamp - first stamp` after the anchor. Margin: COARSE_MS for the two page readings, as much
 * again for the two stamps, and STAMP_RATE_SHARE of the distance. Infinity where there is no bound:
 * no anchor, stamps of both kinds in the row (not one clock), or an input placed after its own
 * listener ran.
 * An input with no frame (`at` < 0) reads -1.
 */
export function anchoredUppers(inputs: ReadonlyArray<{ t0: number; from: EventStartFrom; stamp: number; at: number }>, anchor: number): number[] {
  const first = inputs[0]
  if (!first) return []
  const oneClock = inputs.every((k) => k.from === first.from)
  return inputs.map((k) => {
    if (k.at < 0) return -1
    if (k.from === 'event') return k.at - k.t0
    if (!oneClock || !Number.isFinite(anchor)) return Number.POSITIVE_INFINITY
    const span = k.stamp - first.stamp
    const earliest = anchor + span
    if (earliest > k.t0 + 2 * COARSE_MS) return Number.POSITIVE_INFINITY
    return k.at - earliest + 2 * COARSE_MS + STAMP_RATE_SHARE * Math.abs(span)
  })
}

/**
 * A budget's rule at the two ends of its readings: `holdsAtEasyEnd`, at the end that passes it most
 * easily (asserted by the caller as it always was: failing there is a real red, and nothing is
 * added), and `holdsAtHardEnd`, at the other. Held at the easy end only: this adds why the run has
 * no conclusion, with the readings. Where every start was the event's own the two ends are the one
 * reading, and it never adds anything.
 */
export function unconcluded(reasons: string[], what: string, holdsAtEasyEnd: boolean, holdsAtHardEnd: boolean, readings: string): void {
  if (holdsAtEasyEnd && !holdsAtHardEnd) reasons.push(`${what}: holds at one end of the readings' bounds and not at the other (lower: the start read in the listener, the event's timeStamp being on another clock; upper: from a read just before the tool sent the input), so it is not known: ${readings}`)
}

/** A time from an input at both ends: the same number twice where the start was the event's own; `upper` NaN or Infinity where no bound is known. */
export interface Bounds { lower: number; upper: number }

/** The time from an input whose start was read as `start` to `at`, at both ends; `anchor`, the page's clock just before it was sent. */
export function boundsFrom(start: { t0: number; from?: EventStartFrom }, at: number, anchor: number | undefined): Bounds {
  const lower = at - start.t0
  return { lower, upper: start.from === 'listener' ? upperFromAnchor(at, anchor ?? Number.NaN) : lower }
}

/** How far from the input a time is, before it or after: the nearest and the farthest its bounds let it be. */
export function apart(read: Bounds): Bounds {
  return { lower: read.lower > 0 ? read.lower : read.upper < 0 ? -read.upper : 0, upper: Math.max(Math.abs(read.lower), Math.abs(read.upper)) }
}

/**
 * A time limit from an input, judged whole: red when `read.lower` is not under `limit`, passed when
 * `read.upper` is too, and otherwise a reason in `reasons` (end the test with endWithoutConclusion).
 * `unit`: what is counted, where it is not ms (frames).
 */
export function judgeUnder(reasons: string[], what: string, read: Bounds, limit: number, unit = 'ms'): void {
  const readings = `${Math.round(read.lower)} to ${Math.round(read.upper)} ${unit}, under ${Math.round(limit)} ${unit}`
  expect(read.lower, `${what} (${readings})`).toBeLessThan(limit)
  unconcluded(reasons, what, read.lower < limit, read.upper < limit, readings)
}

/**
 * Ends the test with NO CONCLUSION (skipped, with what was read) when a budget held only on lower
 * bounds; a test that failed already stays failed. Call after every assertion of the test.
 */
export function endWithoutConclusion(t: { info(): { errors: unknown[]; annotations: Array<{ type: string; description?: string }> }; skip(condition: boolean, description: string): void }, reasons: readonly string[]): void {
  if (reasons.length === 0) return
  const why = `NO CONCLUSION on the budget, read from the listener: ${reasons.join(' | ')}${trialOn() ? ` (${trialVerdict()})` : ''}`
  console.log(`EVENT-START ${why}`)
  t.info().annotations.push({ type: 'no-conclusion', description: why })
  if (t.info().errors.length === 0) t.skip(true, why)
}

/**
 * For a budget's printed line: empty when every start was the event's own; otherwise how many were
 * the listener's, and that those times are lower bounds.
 */
export function startNote(froms: ReadonlyArray<string | undefined>): string {
  return listenerNote(froms.filter((f) => f === 'listener').length, froms.length)
}

/** The same from counts: `listener` of `of` inputs timed from the listener. */
export function listenerNote(listener: number, of: number): string {
  if (listener <= 0) return ''
  return `; START: ${listener} of ${of} timed from the listener (the event's timeStamp was on another clock), so those times are lower bounds: the wait before the handler ran is not in them`
}

/**
 * For a recorder that judges frames from the input: prints, when its start was the listener's, that
 * its times from the input are lower bounds (nothing when the start was the event's own).
 */
export function sayStart(what: string, from: string | undefined): void {
  if (from === 'listener') console.log(`EVENT-START ${what}: timed from the listener (the event's timeStamp was on another clock), so its times from the input are lower bounds: the wait before the handler ran is not in them`)
}
