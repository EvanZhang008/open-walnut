/**
 * The reader's place in a chat survives a round of full screen, on a Home as heavy as the user's:
 * from the end, the chat is at its end again after the exit click; from a place mid-history, the
 * line the reader reads (reading-line.ts: the character that starts the box's top line) stands where
 * it stood before the enter click, a few px at most. Mid-history the distance to the end is printed,
 * not judged: rows below the line that change height after the exit (a pass's rows coming back, a
 * row laid out again) move the end and not the reader (2026-12-20, WebKit: 2400 -> 2394 while the
 * line anchor's own line stood within 0.3 px).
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
 * changing, or some time after the last press), and presses exit in that same frame callback (a press
 * the page makes: not trusted, and past Playwright's checks that the button can be pressed; no
 * listener on this path asks). The spec asserts the pass's rows were still out at the exit's commit. A click sent from the spec once it heard of the rows out raced the page's
 * frames: on a loaded host they came seconds apart, and the press came 4 to 8 frames after the
 * pass's last rows out, on trunk too (2026-12-20). After the exit it waits until a pass the exit
 * started has taken rows out and the page is quiet, then reads the place. In Chromium no pass runs
 * (Mac desktop WebKit only): the plain round.
 *
 * Every wait is judged: a box that does not stand still in its time fails the round, never reads the
 * place anyway. From the end the chat is at its end before the enter and after the exit, by the
 * product's own rule (reading-line.ts AT_END: 2 px).
 */
import { test, expect, type Locator, type Page } from '@playwright/test'
import { REAL_PANEL } from './draft-helpers'
import { HEAVY_HOME_SESSIONS } from './heavy-page-fixture'
import { openHeavyHome } from './home-to-org-commit-reads'
import { AT_END, readingLine, type Again, type Place } from './reading-line'

/** px the reader's line may move over one round (a row laid out again a few px off). */
export const SLACK = 4
const ROUNDS = 3
/** The longest the spec waits for a pass to show rows out, or for the page to be quiet after one. */
export const PASS_WAIT_MS = 20_000
/**
 * Quiet: this long with no row out and no task over 50 ms. Longer than the wait before a width
 * change's pass starts (0.4 s after the width stops changing; 0.5 s after the last press, with
 * release-offscreen-layers.ts's coming wait for presses), so a pass still to come is not missed.
 */
export const QUIET_MS = 1_000

export const gapOf = (history: Locator) => history.evaluate((h) => Math.round(h.scrollHeight - h.clientHeight - h.scrollTop))

/** Frames in a row with the same scrollTop: a wheel's scroll has landed (WebKit runs one over many frames). */
const LANDED_FRAMES = 5
/**
 * Until the box's scrollTop stayed the same for LANDED_FRAMES frames in a row (PASS_WAIT_MS at most):
 * whether it did. A wheel's scroll in WebKit lands over frames, and idle() returns before the last of
 * them (2026-12-20: a -2400 wheel at 63 px when the place was read, at 2400 a second later).
 */
const wheelLanded = (history: Locator) => history.evaluate((h, [frames, waitMs]) => new Promise<boolean>((done) => {
  const until = performance.now() + waitMs
  let top = h.scrollTop
  let same = 0
  const tick = () => {
    same = h.scrollTop === top ? same + 1 : 0
    top = h.scrollTop
    if (same >= frames) { done(true); return }
    if (performance.now() > until) { done(false); return }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}), [LANDED_FRAMES, PASS_WAIT_MS] as const)

/** What the page saw of the passes around the exit's press (pressWhileRowsOut). */
interface Seen {
  /** The panel left full screen (its class went: the exit's commit). */
  exited: boolean
  /** Rows of the enter's pass were still out at that commit. */
  outAtExit: boolean
  /** Rows a pass took out since the press (a mark put on, never one taken off), and when the last
   *  mark of any kind came. */
  outAfter: number
  lastMarkAt: number
}

/**
 * In the page: watch, frame by frame, whether a layer release pass has rows of `history` out, and in
 * the frame callback that first sees rows out, press `button` (the panel's full screen toggle: the
 * exit) there and then; note whether rows were still out at the exit's commit (the panel's class going),
 * and from the press on each row a pass takes out. Resolves once rows are out and the press made (true), or
 * false after PASS_WAIT_MS with none.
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
  const panel = h.closest('.session-panel')
  let resolved = false
  const until = performance.now() + waitMs
  const tick = () => {
    if (h.querySelector('[data-layer-release]')) {
      resolved = true
      const seen: Seen = { exited: false, outAtExit: false, outAfter: 0, lastMarkAt: performance.now() }
      w.__readingPlace = seen
      new MutationObserver((records) => {
        for (const r of records) if (r.oldValue === null && (r.target as Element).hasAttribute('data-layer-release')) seen.outAfter++
        seen.lastMarkAt = performance.now()
      }).observe(h, { subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['data-layer-release'] })
      // The exit's commit: the mutation records come before any frame callback after it, so the rows
      // out then are the ones out at that commit's layout.
      const cls = new MutationObserver(() => {
        if (!panel || panel.classList.contains('open-walnut-fullscreen') || seen.exited) return
        seen.exited = true
        seen.outAtExit = !!h.querySelector('[data-layer-release]')
        cls.disconnect()
      })
      if (panel) cls.observe(panel, { attributes: true, attributeFilter: ['class'] })
      press()
      done(true)
      return
    }
    if (performance.now() > until) { resolved = true; done(false); return }
    if (!resolved) requestAnimationFrame(tick)
  }
  w.__readingPlace = null
  requestAnimationFrame(tick)
}), PASS_WAIT_MS)

/** Frames in a row the box must stand still (scrollTop and the content's height the same) to be settled. */
const STILL_FRAMES = 30
/** What stillPlace saw: whether the box stood still, its frames, and its last moves (ms from the start: what changed). */
export interface Still { still: boolean; frames: number; moves: string[] }
/**
 * Until the chat box stood still for STILL_FRAMES frames in a row (PASS_WAIT_MS at most). What a step
 * changes is the place: it is waited on, and judged; a box still moving is a failed step, never a place
 * read in the middle of it. Not the main thread's quiet: on the heavy Home in WebKit the layer release
 * passes keep it busy for seconds with the place standing.
 */
export const stillPlace = (history: Locator) => history.evaluate((h, [frames, waitMs]) => new Promise<Still>((done) => {
  const t0 = performance.now()
  const until = t0 + waitMs
  let top = h.scrollTop
  let height = h.scrollHeight
  let same = 0
  let seen = 0
  const moves: string[] = []
  const tick = () => {
    seen++
    if (h.scrollTop === top && h.scrollHeight === height) same++
    else {
      moves.push(`${Math.round(performance.now() - t0)}: top ${Math.round(top)}->${Math.round(h.scrollTop)} height ${height}->${h.scrollHeight}`)
      if (moves.length > 12) moves.shift()
      same = 0
    }
    top = h.scrollTop
    height = h.scrollHeight
    if (same >= frames) { done({ still: true, frames: seen, moves }); return }
    if (performance.now() > until) { done({ still: false, frames: seen, moves }); return }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}), [STILL_FRAMES, PASS_WAIT_MS] as const)

/** Assert the box stood still (stillPlace), its last moves in the message when it did not. */
export async function expectStill(history: Locator, what: string): Promise<void> {
  const s = await stillPlace(history)
  expect(s.still, `${what}: the box stood still (${s.frames} frames; last moves ${s.moves.join('; ') || 'none'})`).toBe(true)
}

const seenAtPress = (page: Page) => page.evaluate(() => (window as unknown as { __readingPlace?: Seen | null }).__readingPlace ?? null)

/**
 * Until a pass has taken rows out since the exit's press and QUIET_MS went by after the last mark with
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
    const ran = !!s && s.outAfter > 0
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
      if (start === 'mid') {
        await expectStill(history, 'after the wheel to the end')
        await page.mouse.wheel(0, -2_400)
      }
      expect(await wheelLanded(history), 'the reader\'s wheel landed').toBe(true)
      await expectStill(history, 'after the reader\'s wheel')
      for (let round = 1; round <= ROUNDS; round++) {
        const before = await gapOf(history)
        if (start === 'end') expect(before, `round ${round}: at the end before the enter`).toBeLessThanOrEqual(AT_END)
        const line = start === 'mid' ? await history.evaluate(readingLine, [true, AT_END] as const) as Place | null : null
        if (start === 'mid') expect(line && !line.end, `round ${round}: a line to keep was found at the top of the box, mid-history`).toBe(true)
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
          expect(press!.exited, `round ${round}: the exit committed`).toBe(true)
          expect(press!.outAtExit, `round ${round}: the enter's pass still had rows out at the exit's commit`).toBe(true)
          settle = await passThenQuiet(page)
          expect(settle.ran, `round ${round}: a pass took rows out after the exit`).toBe(true)
          expect(settle.quiet, `round ${round}: the page got quiet after the exit's pass`).toBe(true)
        }
        await expectStill(history, `round ${round}: after the exit`)
        const after = await gapOf(history)
        const cards = await cardsSeen(page)
        const again = line ? await history.evaluate(readingLine, [false, AT_END] as const) as Again | null : null
        const read = line && !line.end ? `, line "${line.text}" ${line.dy} -> ${again ? again.dy : 'gone'}` : ''
        console.log(`READING-PLACE ${browserName} ${start} round ${round}: ${before} -> ${after}${read}${press ? `, rows out at the exit's commit: ${press.outAtExit}` : ''}${settle ? `, rows a pass took out after it: ${settle.ran}` : ''}`)
        console.log(`READING-PLACE-CARDS ${browserName} ${start} round ${round}: ${cards ? `${cards.cards} cards, first ${cards.firstMs} ms (${cards.firstFrame} frames), last ${cards.lastMs} ms (${cards.lastFrame} frames) after the enter's press` : 'no card shown'}`)
        if (start === 'end') expect(after, `round ${round}: at the end after the exit (${before} -> ${after})`).toBeLessThanOrEqual(AT_END)
        else {
          expect(again, `round ${round}: the line noted before the enter is still drawn`).not.toBeNull()
          expect(Math.abs(again!.dy - (line as { dy: number }).dy), `round ${round}: px the line "${(line as { text: string }).text}" moved from the box's visible top`).toBeLessThanOrEqual(SLACK)
        }
      }
    })
  }
}
