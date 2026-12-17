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
 */
export async function wheelSeenByPage(page: Page, deltaX: number, deltaY: number): Promise<void> {
  type Counted = Window & { __walnutWheelsSeen?: number }
  const before = await page.evaluate(() => {
    const w = window as Counted
    if (w.__walnutWheelsSeen === undefined) {
      w.__walnutWheelsSeen = 0
      document.addEventListener('wheel', () => { w.__walnutWheelsSeen = (w.__walnutWheelsSeen ?? 0) + 1 }, { capture: true, passive: true })
    }
    return w.__walnutWheelsSeen
  })
  await page.mouse.wheel(deltaX, deltaY)
  await expect.poll(() => page.evaluate(() => (window as Counted).__walnutWheelsSeen ?? 0), { message: 'the page saw the wheel' }).toBeGreaterThan(before)
}

/** How a turn of the wheel over a box went: it moved the box the wheel's way, the box had no room
 *  that way, or it had room and did not move in the time given. */
export type WheelLanding = 'moved' | 'no-room' | 'stuck'

/**
 * Turn the wheel by `dy` with the mouse where it is (over `box`), and wait until the box's scroll
 * for it reached the page and stopped.
 *
 * WebKit scrolls a box off the page's main thread and tells the page afterwards: on a busy host the
 * page heard the wheel up to 1.5 s after `page.mouse.wheel` resolved, and the box's new scrollTop
 * 1.5 to 2.3 s after the wheel (trace of session-reading-place.spec.ts, WebKit at load 120 to 180,
 * 2026-12-16). A spec that slept a fixed time, or only waited for the wheel event, and then waited
 * for the box to stand still, read the place BEFORE the scroll: the box stood still because the
 * scroll had not come yet. tests/web/wheel-before-place-read-guard.test.ts keeps the specs that
 * read a reader's place on this.
 */
export async function wheelLanded(page: Page, box: Locator, dy: number, timeoutMs = 15_000): Promise<WheelLanding> {
  const from = await box.evaluate((el, by) => ({
    top: el.scrollTop,
    room: by < 0 ? el.scrollTop : el.scrollHeight - el.clientHeight - el.scrollTop,
  }), dy)
  await wheelSeenByPage(page, 0, dy)
  // A box at its end the wheel's way takes no scroll from it, and says nothing.
  if (from.room <= 0.5) return 'no-room'
  const goes = Math.min(Math.abs(dy), from.room)
  const moved = await expect.poll(() => box.evaluate((el, [top, by]) => (el.scrollTop - top) * Math.sign(by), [from.top, dy] as const),
    { timeout: timeoutMs }).toBeGreaterThan(0).then(() => true, () => false)
  if (!moved) return 'stuck'
  // A wheel's scroll comes in a few parts (WebKit animates it), whose frames a busy page draws far
  // apart: done once it went the whole way and stopped there, or stood still for 400 ms short of
  // it (the page itself moved the box too: a hold, a window step).
  let last = NaN
  let still = 0
  await expect.poll(async () => {
    const now = await box.evaluate((el) => el.scrollTop)
    still = now === last ? still + 1 : 0
    last = now
    return (still >= 1 && Math.abs(now - from.top) >= goes - 1) || still >= 4
  }, { timeout: 15_000, intervals: [100], message: 'the wheel\'s scroll stopped' }).toBe(true)
  return 'moved'
}

/**
 * The reader's own wheel over `box`, in steps of at most `step` px, each landed (wheelLanded) before
 * the next and before the spec reads where the box went. A step the box has room for that never
 * moves it fails the spec.
 */
export async function wheelOver(page: Page, box: Locator, dy: number, step = 600): Promise<void> {
  const b = (await box.boundingBox())!
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
  for (let left = dy; Math.abs(left) > 0;) {
    const d = Math.max(-step, Math.min(step, left))
    expect(await wheelLanded(page, box, d), 'the wheel\'s scroll reached the page').not.toBe('stuck')
    left -= d
  }
}
