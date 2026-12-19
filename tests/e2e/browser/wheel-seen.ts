import { expect, type Locator, type Page } from '@playwright/test'

/**
 * Turn the wheel and wait until the PAGE has seen the wheel event, before a spec moves its clock.
 *
 * `page.mouse.wheel` resolves when the browser took the input, not when the page ran its
 * listeners: with only passive wheel listeners Chromium scrolls on the compositor and hands the
 * event to the page later. A `clock.fastForward` issued in between runs first, and the page then
 * stamps the wheel at the forwarded time (2026-11-07 CI: section-auto-fold's "wheel 62 s ago" read
 * only 22 s, the fold still open). tests/web/wheel-before-clock-guard.test.ts keeps specs on this.
 *
 * A place read after the wheel waits for the same thing: see wheelOver.
 *
 * So does held data let go after the wheel (a route a spec holds until `release()`): its rows can land
 * before the page heard the wheel, and the chat follows them to the end (first-open-wheel-before-rows,
 * main CI 2026-12-19). tests/web/wheel-before-release-guard.test.ts keeps specs on this.
 */
export async function wheelSeenByPage(page: Page, deltaX: number, deltaY: number): Promise<void> {
  const before = await wheelsSeen(page)
  await page.mouse.wheel(deltaX, deltaY)
  await expect.poll(() => wheelsSeen(page), { message: 'the page saw the wheel' }).toBeGreaterThan(before)
}

/** How many wheel events the page has heard since this was first asked (it counts from then on). */
function wheelsSeen(page: Page): Promise<number> {
  type Counted = Window & { __walnutWheelsSeen?: number }
  return page.evaluate(() => {
    const w = window as Counted
    if (w.__walnutWheelsSeen === undefined) {
      w.__walnutWheelsSeen = 0
      document.addEventListener('wheel', () => { w.__walnutWheelsSeen = (w.__walnutWheelsSeen ?? 0) + 1 }, { capture: true, passive: true })
    }
    return w.__walnutWheelsSeen
  })
}

/** How long a box short of the whole way must stand still before the rest is taken as not coming. */
const WHEEL_LATE_MS = 5_000

/** How a turn of the wheel over a box went: it moved the box the wheel's way, the box had no room
 *  that way, or it had room and did not move in the time given. */
export type WheelLanding = 'moved' | 'no-room' | 'stuck'

/**
 * Turn the wheel by `dy` with the mouse where it is (over `box`), in turns of at most `step` px, and
 * wait until the page heard it and the box's scroll for it reached the page and stopped.
 *
 * WebKit scrolls a box off the page's main thread and tells the page afterwards: on a busy host the
 * page heard the wheel up to 1.5 s after `page.mouse.wheel` resolved, and the box's new scrollTop
 * 1.5 to 2.3 s after the wheel (trace of session-reading-place.spec.ts, WebKit at load 120 to 180,
 * 2026-12-16). A spec that slept a fixed time, or only waited for the wheel event, and then waited
 * for the box to stand still, read the place BEFORE the scroll: the box stood still because the
 * scroll had not come yet. tests/web/wheel-before-place-read-guard.test.ts keeps the specs that
 * read a reader's place on this.
 *
 * Done once the box went the whole way the wheel asked (or to its end), or stood still for
 * WHEEL_LATE_MS short of it (the page moved the box too: a hold, a window step). 'stuck' when it
 * never moved the wheel's way, or moved and was put back.
 */
export async function wheelLanded(page: Page, box: Locator, dy: number, opts: { step?: number; timeoutMs?: number } = {}): Promise<WheelLanding> {
  const step = opts.step ?? 600
  if (!(step > 0)) throw new Error(`wheelLanded: a step of ${step} px never ends`)
  if (!dy) return 'no-room'
  const from = await box.evaluate((el, by) => ({
    top: el.scrollTop,
    room: by < 0 ? el.scrollTop : el.scrollHeight - el.clientHeight - el.scrollTop,
  }), dy)
  const heard = await wheelsSeen(page)
  for (let left = dy; Math.abs(left) > 0;) {
    const d = Math.max(-step, Math.min(step, left))
    await page.mouse.wheel(0, d)
    left -= d
  }
  // WebKit can fold wheels that wait into one event: one heard is the page hearing them.
  await expect.poll(() => wheelsSeen(page), { message: 'the page saw the wheel' }).toBeGreaterThan(heard)
  // A box at its end the wheel's way takes no scroll from it, and says nothing.
  if (from.room <= 0.5) return 'no-room'
  const goes = Math.min(Math.abs(dy), from.room)
  const moved = () => box.evaluate((el, [top, by]) => (el.scrollTop - top) * Math.sign(by), [from.top, dy] as const)
  if (!await expect.poll(moved, { timeout: opts.timeoutMs ?? 15_000 }).toBeGreaterThan(0).then(() => true, () => false)) return 'stuck'
  // The scroll comes in parts, one per step and WebKit animates each, and a step's part can come
  // seconds after the one before it (1.7 s after its wheel event while the box stood still for 1.2 s,
  // 2026-12-17 trace on trunk): a still box says nothing until the whole way came. Short of it, only
  // a box still for WHEEL_LATE_MS (the time the reading place still counts a wheel's late scroll as
  // his, reader-scroll-judge.ts WHEEL_OWED_MS) is one the page itself stopped (a hold, a window step).
  let last = NaN
  let since = Date.now()
  await expect.poll(async () => {
    const now = await moved()
    if (now !== last) { last = now; since = Date.now(); return false }
    return now >= goes - 1 || Date.now() - since >= WHEEL_LATE_MS
  }, { timeout: 60_000, intervals: [100], message: 'the wheel\'s scroll stopped' }).toBe(true)
  // Moved, then put back (a jump to the end that chased past his scroll): his scroll did not hold.
  return (await moved()) > 0 ? 'moved' : 'stuck'
}

/**
 * The reader's own wheel over `box` (its middle), landed before the spec reads where the box went
 * (wheelLanded). A wheel the box has room for that never moves it fails the spec.
 */
export async function wheelOver(page: Page, box: Locator, dy: number, step = 600): Promise<void> {
  const b = (await box.boundingBox())!
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
  expect(await wheelLanded(page, box, dy, { step }), 'the wheel\'s scroll reached the page').not.toBe('stuck')
}
