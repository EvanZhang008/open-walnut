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
 * Hold the page's Date at `at`, the time the spec counted its fixture from, while the page's timers
 * keep running. A countdown or an age the page writes ("in 12h 40m", "Checked 5m ago") is then the
 * text for `at` however long the run takes to reach the check. Without it the page's clock moves on
 * while a loaded host is slow and the words tip over a minute (2026-12-17, clouddev: the cron card
 * read "in 12h 38m" for a job the spec put 12h 40m ahead when its module loaded).
 *
 * Pin before the first load when the words come from the page's minute clock
 * (web/src/utils/minute-clock.ts keeps its last reading); a label drawn on open reads Date.now()
 * then, so a pin just before that open is enough. `release()` lets the page's time run on from the
 * driver's clock, for a spec that later needs time to pass (an expiry, a tick).
 */
export async function pinPageDate(page: Page, at: number): Promise<{ at: number; release: () => Promise<void> }> {
  await page.clock.setFixedTime(at)
  return { at, release: () => page.clock.setSystemTime(Math.max(Date.now(), at)) }
}

// The wheel the page has seen before a spec moves its clock lives with the other seen wheels.
export { wheelSeenByPage } from './wheel-seen'
