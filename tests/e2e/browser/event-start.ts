/**
 * When an input began, on the page's clock: the one way a browser spec reads an event's time.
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
 * than now) is not used: the start falls back to performance.now() in the listener, and says so
 * (`from: 'listener'`). That start leaves out the wait between the input and its handler (work an
 * earlier input started), so a time read from it is a lower bound of the real one; a spec that
 * holds a budget prints it as such and writes it into the assertion's message (`startNote`).
 *
 * Better starts were looked at and not taken (2026-12-22). Event Timing's `startTime` is the
 * event's own time stamp by definition, so it is on the same other clock. A stamp the test process
 * takes before it sends the input (Date.now() against the page's performance.timeOrigin + now())
 * counts the tool's own dispatch, and for locator.click() its actionability waits too: an upper
 * bound, printed beside the lower one where a spec sends the click itself (page-switch-working-draws).
 *
 * The specs' listeners run inside the page (an init script or page.evaluate), where nothing can be
 * imported: `installEventStart` puts `window.__walnutEventStart(e)` on the page, and the listener
 * calls it first thing. Ratchet: tests/core/browser-event-start-ratchet.test.ts (no other read of
 * an event's `.timeStamp` under tests/e2e). The same rule in the product: web/src/utils/input-time.ts.
 */
import type { Page } from '@playwright/test'

/** Where a start was read: the event's own time stamp, or performance.now() in the listener. */
export type EventStartFrom = 'event' | 'listener'
export interface EventStart { t0: number; from: EventStartFrom }
/** The page's side, for a listener's cast: `(window as unknown as EventStartPage).__walnutEventStart(e)`. */
export interface EventStartPage { __walnutEventStart: (e: Event) => EventStart }

/** The start of an input stamped `stamp`, read at `now` (both on the page's clock, ms). */
export function eventStart(stamp: number, now: number): EventStart {
  return Number.isFinite(stamp) && stamp > 0 && stamp <= now ? { t0: stamp, from: 'event' } : { t0: now, from: 'listener' }
}

/** What runs in the page: eventStart over the event's own stamp, read when the listener calls it. */
export const EVENT_START_SCRIPT = `window.__walnutEventStart = (e) => (${eventStart.toString()})(e.timeStamp, performance.now());`

const onEveryLoad = new WeakSet<Page>()

/**
 * `window.__walnutEventStart` on this page now and on every document it loads from here on. Call
 * it before the listener that uses it is put on the page (an init script registered after this
 * one runs after it).
 */
export async function installEventStart(page: Page): Promise<void> {
  if (!onEveryLoad.has(page)) {
    onEveryLoad.add(page)
    await page.addInitScript(EVENT_START_SCRIPT)
  }
  await page.evaluate(EVENT_START_SCRIPT)
}

/**
 * For a budget's message: empty when every start was the event's own; otherwise how many were the
 * listener's, and that those times are lower bounds.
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
