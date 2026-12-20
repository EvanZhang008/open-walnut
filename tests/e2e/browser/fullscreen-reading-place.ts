/**
 * The reader's place in a chat survives a round of full screen: its distance to the end before the
 * enter click and after the exit click differ by a few px at most, from the end and from a place
 * mid-history, on a Home as heavy as the user's.
 *
 * The case that lost the place (2026-12-19, WebKit, trunk, the heavy Home): the exit's change of the
 * column's width came while WebKit's layer release pass (release-offscreen-layers.ts) still ran. Its
 * hold of the reader's row came back inside the line anchor's chase of that change
 * (web/src/components/sessions/useLineAnchor.ts) and said what it scrolled through the anchor's door,
 * which moved the place read but not the chase's own. The chase's next frame took the hold's scroll
 * for another writer's and let go of the line, and of the line kept for the column's width: back in
 * the column, the chat stood 183368 px from its end, 908 before the round, and stayed there.
 *
 * Here that case is made on purpose in WebKit: in full screen the page waits, frame by frame, until
 * the pass the enter's width change started has rows out (whenever it starts: after the width stops
 * changing, or some time after the last press), and presses exit in that same frame callback, and
 * the spec asserts the press came while that pass ran (rows out at the press or a few frames before
 * it). A click sent from the spec once it heard of the rows out raced the page's frames: on a loaded
 * host they came seconds apart, and the press came 4 to 8 frames after the pass's last rows out, on
 * trunk too (2026-12-20). After the exit it waits
 * until the passes it starts have run and the page is quiet, then reads the place. In Chromium no
 * pass runs (Mac desktop WebKit only): the plain round.
 */
import { test, expect, type Locator, type Page } from '@playwright/test'
import { REAL_PANEL } from './draft-helpers'
import { HEAVY_HOME_SESSIONS } from './heavy-page-fixture'
import { idle, openHeavyHome } from './home-to-org-commit-reads'

/** px the distance to the end may move over one round (a row laid out again a few px off). */
export const SLACK = 4
const ROUNDS = 3
/** The longest the spec waits for a pass to show rows out, or for the page to be quiet after one. */
export const PASS_WAIT_MS = 20_000
/**
 * Frames a running pass can go with no row out: a batch is out for two frames and the next goes out
 * in the frame after the one that brought it back, and the spec's frame callback runs before or
 * after the pass's in each frame.
 */
const PASS_GAP_FRAMES = 3
/**
 * Quiet: this long with no row out and no task over 50 ms. Longer than the wait before a width
 * change's pass starts (0.4 s after the width stops changing; 0.5 s after the last press, with
 * release-offscreen-layers.ts's coming wait for presses), so a pass still to come is not missed.
 */
export const QUIET_MS = 1_000

export const gapOf = (history: Locator) => history.evaluate((h) => Math.round(h.scrollHeight - h.clientHeight - h.scrollTop))

/** What the page saw of the passes around the exit's press (pressWhileRowsOut). */
interface Seen {
  /** Frames counted since the watch began, at the press. */
  frame: number
  /** The last of them with rows out before the press. */
  lastOut: number
  outAtPress: boolean
  /** Rows marked out or back since the press, and when the last was. */
  marksAfter: number
  lastMarkAt: number
}

/**
 * In the page: watch, frame by frame, whether a layer release pass has rows of `history` out, and in
 * the frame callback that first sees rows out, press `button` (the panel's full screen toggle: the
 * exit) there and then; note which frame the press came in, and from it on, each row a pass marks out
 * or back. Resolves once rows are out and the press made (true), or false after PASS_WAIT_MS with none.
 */
const pressWhileRowsOut = (history: Locator) => history.evaluate((h, waitMs) => new Promise<boolean>((done) => {
  const button = h.closest('.session-panel')?.querySelector<HTMLElement>('.session-panel-expand')
  const press = () => {
    if (!button) return
    const at = button.getBoundingClientRect()
    const where = { bubbles: true, cancelable: true, composed: true, clientX: at.left + at.width / 2, clientY: at.top + at.height / 2, button: 0 }
    button.dispatchEvent(new PointerEvent('pointerdown', { ...where, pointerId: 1, isPrimary: true }))
    button.dispatchEvent(new MouseEvent('mousedown', where))
    button.dispatchEvent(new PointerEvent('pointerup', { ...where, pointerId: 1, isPrimary: true }))
    button.dispatchEvent(new MouseEvent('mouseup', where))
    button.dispatchEvent(new MouseEvent('click', where))
  }
  const w = window as unknown as { __readingPlace?: Seen | null }
  let frame = 0
  let lastOut = -10
  let resolved = false
  let watching = true
  const until = performance.now() + waitMs
  const tick = () => {
    frame++
    if (h.querySelector('[data-layer-release]')) {
      lastOut = frame
      if (!resolved) { resolved = true; press(); done(true) }
    }
    if (!resolved && performance.now() > until) { resolved = true; watching = false; done(false); return }
    if (watching) requestAnimationFrame(tick)
  }
  w.__readingPlace = null
  document.addEventListener('pointerdown', () => {
    watching = false
    const seen: Seen = { frame, lastOut, outAtPress: !!h.querySelector('[data-layer-release]'), marksAfter: 0, lastMarkAt: performance.now() }
    w.__readingPlace = seen
    new MutationObserver((records) => {
      seen.marksAfter += records.length
      seen.lastMarkAt = performance.now()
    }).observe(h, { subtree: true, attributes: true, attributeFilter: ['data-layer-release'] })
  }, { capture: true, once: true })
  requestAnimationFrame(tick)
}), PASS_WAIT_MS)

const seenAtPress = (page: Page) => page.evaluate(() => (window as unknown as { __readingPlace?: Seen | null }).__readingPlace ?? null)

/**
 * Until a pass has marked rows since the exit's press and QUIET_MS went by after its last mark with
 * no task over 50 ms (PASS_WAIT_MS at most): whether one did, and whether the page got quiet.
 */
const passThenQuiet = (page: Page) => page.evaluate(([waitMs, quietMs]) => new Promise<{ ran: boolean; quiet: boolean }>((done) => {
  const seen = () => (window as unknown as { __readingPlace?: Seen | null }).__readingPlace
  const until = performance.now() + waitMs
  let long = performance.now()
  let last = performance.now()
  const tick = () => {
    const now = performance.now()
    if (now - last > 50) long = now
    last = now
    const s = seen()
    const ran = !!s && s.marksAfter > 0
    const quiet = ran && now - Math.max(long, s!.lastMarkAt) >= quietMs
    if (quiet || now > until) { done({ ran, quiet }); return }
    setTimeout(tick, 0)
  }
  setTimeout(tick, 0)
}), [PASS_WAIT_MS, QUIET_MS] as const)

/** When the review column's cards first showed after the enter's press: in ms and frames from it. */
export interface CardsSeen { cards: number; firstMs: number; firstFrame: number; lastMs: number; lastFrame: number }

/**
 * In the page: from the next press (the enter's) to the one after it (the exit's), the first time each
 * review card (ThreadReviewSidebar.tsx) is in `history`, in ms and frames from that press. The
 * reach back that draws the rows of the earlier questions runs once the line anchor is done with the
 * width (useLineAnchor `settled`): this is what that costs the cards, read beside trunk's.
 */
export const watchCards = (history: Locator) => history.evaluate((h) => {
  const w = window as unknown as { __readingPlaceCards?: Array<{ ms: number; frame: number }> }
  const seen: Array<{ ms: number; frame: number }> = []
  w.__readingPlaceCards = seen
  document.addEventListener('pointerdown', () => {
    const t0 = performance.now()
    const keys = new Set<string>()
    let frame = 0
    let on = true
    const look = () => {
      for (const card of h.querySelectorAll<HTMLElement>('.thread-review-card')) {
        const key = card.dataset.threadKey ?? ''
        if (keys.has(key)) continue
        keys.add(key)
        seen.push({ ms: Math.round(performance.now() - t0), frame })
      }
    }
    const tick = () => { frame++; look(); if (on && frame < 600) requestAnimationFrame(tick) }
    const cards = new MutationObserver(look)
    cards.observe(h, { subtree: true, childList: true })
    requestAnimationFrame(tick)
    document.addEventListener('pointerdown', () => { on = false; cards.disconnect() }, { capture: true, once: true })
  }, { capture: true, once: true })
})

export const cardsSeen = (page: Page) => page.evaluate((): CardsSeen | null => {
  const seen = (window as unknown as { __readingPlaceCards?: Array<{ ms: number; frame: number }> }).__readingPlaceCards ?? []
  if (seen.length === 0) return null
  const first = seen[0]!
  const last = seen[seen.length - 1]!
  return { cards: seen.length, firstMs: first.ms, firstFrame: first.frame, lastMs: last.ms, lastFrame: last.frame }
})

/**
 * The guard, defined in the spec file that calls this: fullscreen-reading-place.spec.ts in the engine
 * of the project that runs it (CI's: Chromium), fullscreen-reading-place.webkit.spec.ts in WebKit
 * (the Mac app's engine) wherever it runs.
 */
export function defineReadingPlaceTest(): void {
  test.use({ viewport: { width: 1312, height: 790 } })
  test.setTimeout(600_000)

  for (const start of ['end', 'mid'] as const) {
    test(`a round of full screen keeps the reader's place, from the ${start === 'end' ? 'end' : 'middle'} of the chat`, async ({ page, browserName }) => {
      const webkit = browserName === 'webkit'
      await openHeavyHome(page)
      const panel = page.locator(`${REAL_PANEL}[data-session-id="${HEAVY_HOME_SESSIONS[0]}"]`)
      const expand = panel.locator('.session-panel-expand')
      await expect(expand).toBeVisible({ timeout: 30_000 })
      const history = panel.locator('.session-history')
      // The reader's own scroll: a wheel, so the place is his (useLineAnchor lets a wheel's place stand).
      await history.hover()
      await page.mouse.wheel(0, 1e7)
      if (start === 'mid') { await idle(page); await page.mouse.wheel(0, -2_400) }
      await idle(page)
      for (let round = 1; round <= ROUNDS; round++) {
        const before = await gapOf(history)
        await watchCards(history)
        await expand.click()
        await expect(panel).toHaveClass(/open-walnut-fullscreen/)
        // WebKit: the exit is pressed by the page, in the frame that first has the enter's pass's rows out.
        if (webkit) expect(await pressWhileRowsOut(history), `round ${round}: the pass of the enter's width change had rows out`).toBe(true)
        else await expand.click()
        await expect(panel).not.toHaveClass(/open-walnut-fullscreen/)
        const press = webkit ? await seenAtPress(page) : null
        let settle: { ran: boolean; quiet: boolean } | null = null
        if (webkit) {
          expect(press, `round ${round}: the exit's press was seen`).not.toBeNull()
          expect(press!.frame - press!.lastOut, `round ${round}: the exit's press came while the enter's pass ran (rows out at it: ${press!.outAtPress})`).toBeLessThanOrEqual(PASS_GAP_FRAMES)
          settle = await passThenQuiet(page)
          expect(settle.ran, `round ${round}: a pass ran after the exit`).toBe(true)
        }
        await idle(page)
        const after = await gapOf(history)
        const cards = await cardsSeen(page)
        console.log(`READING-PLACE ${browserName} ${start} round ${round}: ${before} -> ${after}${press ? `, exit press ${press.frame - press.lastOut} frame(s) after rows out, out at it: ${press.outAtPress}` : ''}${settle ? `, quiet after: ${settle.quiet}` : ''}`)
        console.log(`READING-PLACE-CARDS ${browserName} ${start} round ${round}: ${cards ? `${cards.cards} cards, first ${cards.firstMs} ms (${cards.firstFrame} frames), last ${cards.lastMs} ms (${cards.lastFrame} frames) after the enter's press` : 'no card shown'}`)
        expect(Math.abs(after - before), `round ${round}: px the place moved from the end (${before} -> ${after})`).toBeLessThanOrEqual(SLACK)
      }
    })
  }
}
