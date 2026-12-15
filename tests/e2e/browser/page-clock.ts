import { expect, type Page, type Route } from '@playwright/test'

/**
 * Pause the page's installed clock a little ahead of where it is NOW, never at a time read elsewhere.
 *
 * `page.clock.pauseAt` can only move forward. The page's clock keeps running between the moment a
 * spec reads a time (the driver's `Date.now()`, a timestamp the page printed) and the moment the pause
 * reaches the page, and on a loaded CI runner that gap passed the second a spec added on top
 * (2026-11-01: both mail-sync-line specs, "Cannot fast-forward to the past", in most runs). So the
 * target is read from the page's own clock, at least `notBefore` when given, and a pause that still
 * arrives late is tried again from the page's new time. Returns the time the clock stopped at.
 */
export async function pausePageClock(page: Page, opts: { notBefore?: number; leadMs?: number } = {}): Promise<number> {
  const lead = opts.leadMs ?? 1_000
  for (let attempt = 1; ; attempt++) {
    const pageNow = await page.evaluate(() => Date.now())
    const target = Math.max(pageNow, opts.notBefore ?? 0) + lead
    try {
      await page.clock.pauseAt(target)
      return target
    } catch (error) {
      if (attempt >= 3 || !String(error).includes('Cannot fast-forward to the past')) throw error
    }
  }
}

/**
 * Reload a page whose clock the spec installed (page.clock.install before its first load), away
 * for exactly `awayMs` by the page's own clock, however long the reload takes on the runner.
 *
 * A running installed clock does NOT do this: Playwright replays its log into the new document and
 * adds the wall time since the last entry, so a reload that took 40 s on a loaded host is 40 s
 * away (2026-12-14, clouddev at load 80 to 110: the 30 s return rule of undo-persist.ts dropped
 * the Undo). So the clock is paused first, the new document's first script is held until the
 * clock has moved `awayMs` in it, and the clock stays paused after: the spec moves it from there
 * (runFor) or lets it run again (page.clock.resume). `holdWallMs` keeps that script back that much
 * longer in wall time, to prove a slow reload costs the page nothing. Returns the page's time when
 * it went (what the going page stamped) and when it came back.
 */
export async function reloadAwayFor(page: Page, awayMs: number, opts: { holdWallMs?: number } = {}): Promise<{ leftAt: number; backAt: number }> {
  // One installed only now would start performance.now() again from zero, under the page's stamps.
  expect(await page.evaluate(() => (Date as unknown as { isFake?: boolean }).isFake === true), 'page.clock.install() before the first load').toBe(true)
  // The page's own entry module: the new document runs nothing of the app before it.
  const entry = await page.evaluate(() => (document.querySelector('script[type="module"][src]') as HTMLScriptElement | null)?.src ?? null)
  expect(entry, 'the page loads its app from one entry module').toBeTruthy()
  const leftAt = await pausePageClock(page, { leadMs: 1 })
  let seen: () => void = () => {}
  const requested = new Promise<void>((r) => { seen = r })
  let release: () => void = () => {}
  const go = new Promise<void>((r) => { release = r })
  let taken = false
  const hold = async (route: Route) => {
    if (taken) return route.fallback()
    taken = true
    seen()
    await go
    return route.fallback()
  }
  await page.route(entry!, hold)
  const reloaded = page.reload()
  // Awaited below; a reload that fails while the race waits must not go unhandled.
  reloaded.catch(() => {})
  try {
    // A reload that ends (or fails) without asking for the entry module ends the wait at once.
    await Promise.race([requested, reloaded.then(() => { throw new Error(`the reload ended without asking for ${entry}`) })])
    if (opts.holdWallMs) await new Promise((r) => setTimeout(r, opts.holdWallMs))
    // The new document is up to its first script, with the clock's init scripts in it, paused at leftAt.
    await page.clock.runFor(awayMs)
    const backAt = await page.evaluate(() => Date.now())
    expect(backAt, 'the new page is away exactly awayMs by its own clock').toBe(leftAt + awayMs)
    release()
    await reloaded
    return { leftAt, backAt }
  } finally {
    release()
    await page.unroute(entry!, hold)
  }
}

/**
 * Turn the wheel and wait until the PAGE has seen the wheel event, before a spec moves its clock.
 *
 * `page.mouse.wheel` resolves when the browser took the input, not when the page ran its
 * listeners: with only passive wheel listeners Chromium scrolls on the compositor and hands the
 * event to the page later. A `clock.fastForward` issued in between runs first, and the page then
 * stamps the wheel at the forwarded time (2026-11-07 CI: section-auto-fold's "wheel 62 s ago" read
 * only 22 s, the fold still open). tests/web/wheel-before-clock-guard.test.ts keeps specs on this.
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
