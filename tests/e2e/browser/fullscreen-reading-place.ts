/**
 * The reader's place in a chat survives a round of full screen, on a Home as heavy as the user's:
 * from the end, the chat is at its end before the enter click and again after the exit click; from a
 * place mid-history, the line the reader reads (reading-line.ts: the character that starts the box's
 * top line) stands where it stood before the enter click, a few px at most. Mid-history the distance
 * to the end is printed, not judged: rows below the line that change height after the exit move the
 * end and not the reader (2026-12-20, WebKit: 2400 -> 2394 while the line stood within 0.3 px).
 *
 * The case that lost the place (2026-12-19, WebKit, trunk, the heavy Home): the exit's change of the
 * column's width came while WebKit's layer release pass (release-offscreen-layers.ts) still ran. Its
 * hold of the reader's row came back inside the line anchor's chase of that change
 * (web/src/components/sessions/useLineAnchor.ts) and said what it scrolled through the anchor's door,
 * which moved the place read but not the chase's own. The chase's next frame took the hold's scroll
 * for another writer's and let go of the line, and of the line kept for the column's width: back in
 * the column, the chat stood 183368 px from its end, 908 before the round, and stayed there.
 *
 * Here that case is made on purpose in WebKit: in full screen the spec waits until the pass the
 * enter's width change started runs (the page's own word, release-offscreen-layers.ts
 * layerReleaseState through the TEST_HOOKS handle), then presses exit with a real mouse click: a
 * trusted press, served as the user's is (utils/press-served.ts counts only trusted presses, and the
 * pass waits for a press being served). The spec asserts a pass still ran at the exit's commit. In
 * Chromium no pass runs (Mac desktop WebKit only): the plain round.
 *
 * Every wait is judged, on what the step asserts and on the product's own state (settleOn): a place
 * that does not settle in its time fails the round, never is read anyway. From the end the chat is at
 * its end before the enter and after the exit, by the product's own rule (reading-line.ts AT_END: 2 px).
 */
import { test, expect, type Locator, type Page } from '@playwright/test'
import { REAL_PANEL } from './draft-helpers'
import { HEAVY_HOME_SESSIONS } from './heavy-page-fixture'
import { openHeavyHome } from './home-to-org-commit-reads'
import { AT_END, readingLine, type Again, type Place } from './reading-line'

/** px the reader's line may move over one round (a row laid out again a few px off). */
export const SLACK = 4
const ROUNDS = 3
/** The longest the spec waits on WebKit's passes: for one to run, or for the place after them. */
export const PASS_WAIT_MS = 20_000
/** The longest a settle waits in Chromium: the main thread's quiet it replaced (idle(), home-to-org-commit-reads.ts). */
export const IDLE_WAIT_MS = 10_000
/**
 * Frames in a row the watched quantity must stand the same: the line anchor's chase of a size change
 * (CHASE_FRAMES, 4, in useLineAnchor.ts) and the observer's frame before it, plus one, so the product
 * had the frames to move it.
 */
export const STILL_FRAMES = 6

export const gapOf = (history: Locator) => history.evaluate((h) => Math.round(h.scrollHeight - h.clientHeight - h.scrollTop))

/**
 * What a step asserts, so what its settle watches: the box's scroll (a wheel's, the reader's own), its
 * distance from the end (a step from the end), or the noted line's distance from the visible top
 * (a step from mid-history; reading-line.ts, noted first).
 */
export type Watched = 'top' | 'gap' | 'line'
/** What settleOn saw: whether the place settled, the frames and ms it took, why not, and the last moves. */
export interface Settled { ok: boolean; frames: number; ms: number; why: string; moves: string[] }

/**
 * Until the watched quantity stood the same STILL_FRAMES frames in a row and for at least the passes'
 * own delay (release-offscreen-layers.ts SETTLE_DELAY_MS, read from the page), with no layer release
 * pass running, planned or owed on the box (WebKit; none runs in Chromium). At most `waitMs`: by default
 * PASS_WAIT_MS in WebKit, IDLE_WAIT_MS in Chromium. A box still moving, or a pass still to come, is a
 * failed step, never a place read in the middle of it.
 */
export const settleOn = (history: Locator, watched: Watched, webkit: boolean, waitMs: number = webkit ? PASS_WAIT_MS : IDLE_WAIT_MS) => history.evaluate((h, [watched, webkit, frames, waitMs, lineSrc]) => new Promise<Settled>((done) => {
  type State = { running: boolean; due: boolean; owed: boolean }
  const hook = (window as unknown as { __walnutLayerRelease?: { settleMs: number; state: (box: HTMLElement) => State | null } }).__walnutLayerRelease
  const t0 = performance.now()
  if (!hook) { done({ ok: false, frames: 0, ms: 0, why: 'the build has no layer release handle (TEST_HOOKS)', moves: [] }); return }
  const line = watched === 'line' ? new Function(`return (${lineSrc})`)() as (box: Element, a: readonly [boolean, number]) => { dy: number } | null : null
  const read = (): number | null => watched === 'top' ? Math.round(h.scrollTop)
    : watched === 'gap' ? Math.round(h.scrollHeight - h.clientHeight - h.scrollTop)
    : line!(h, [false, 2])?.dy ?? null
  const until = t0 + waitMs
  let last = read()
  let since = t0
  let same = 0
  let seen = 0
  let why = ''
  const moves: string[] = []
  const end = (ok: boolean) => done({ ok, frames: seen, ms: Math.round(performance.now() - t0), why, moves })
  const tick = () => {
    seen++
    const now = performance.now()
    const q = read()
    const s = hook.state(h as HTMLElement)
    if (webkit && !s) { why = 'no pass state for this box in WebKit'; end(false); return }
    const busy = s && (s.running || s.due || s.owed) ? `a pass ${s.running ? 'running' : s.due ? 'planned' : 'owed'}` : ''
    if (q !== last) {
      moves.push(`${Math.round(now - t0)}: ${last}->${q}`)
      if (moves.length > 12) moves.shift()
    }
    if (q !== last || busy) { why = busy || 'moving'; last = q; since = now; same = 0 } else same++
    if (same >= frames && now - since >= hook.settleMs) { why = 'settled'; end(true); return }
    if (now > until) { if (why === 'settled' || !why) why = `only ${seen} frames`; end(false); return }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}), [watched, webkit, STILL_FRAMES, waitMs, readingLine.toString()] as const)

/** Assert settleOn, its frames, time, reason and last moves in the message. */
export async function expectSettled(history: Locator, watched: Watched, webkit: boolean, what: string, waitMs?: number): Promise<void> {
  const s = await settleOn(history, watched, webkit, waitMs)
  expect(s.ok, `${what}: the ${watched} stood ${STILL_FRAMES} frames and the passes' delay with no pass running, planned or owed (${s.frames} frames in ${s.ms} ms; ${s.why}; last moves ${s.moves.join('; ') || 'none'})`).toBe(true)
}

/** What the page saw of the exit's commit and the passes after it (watchExit). */
interface Seen {
  /** The panel left full screen (its class went: the exit's commit). */
  exited: boolean
  /** A pass ran at that commit (rows to take out still, or out). */
  runningAtExit: boolean
  /** Rows of it were out at that commit. */
  outAtExit: boolean
  /** Rows a pass took out after that commit (a mark put on, never one taken off). */
  outAfter: number
}

/**
 * In the page: note the exit's commit (the panel's full screen class going, seen by a MutationObserver
 * attached before the press: its records come before any frame after the commit) and what the box's
 * passes were doing then; from then on count each row a pass takes out. stopWatchingExit disconnects.
 */
const watchExit = (history: Locator) => history.evaluate((h) => {
  type State = { running: boolean }
  const hook = (window as unknown as { __walnutLayerRelease?: { state: (box: HTMLElement) => State | null } }).__walnutLayerRelease
  const w = window as unknown as { __readingPlace?: Seen; __readingPlaceStop?: () => void }
  const seen: Seen = { exited: false, runningAtExit: false, outAtExit: false, outAfter: 0 }
  w.__readingPlace = seen
  const panel = h.closest('.session-panel')
  const marks = new MutationObserver((records) => {
    if (!seen.exited) return
    for (const r of records) if (r.oldValue === null && (r.target as Element).hasAttribute('data-layer-release')) seen.outAfter++
  })
  marks.observe(h, { subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['data-layer-release'] })
  const cls = new MutationObserver(() => {
    if (!panel || panel.classList.contains('open-walnut-fullscreen') || seen.exited) return
    seen.exited = true
    seen.runningAtExit = hook?.state(h as HTMLElement)?.running === true
    seen.outAtExit = !!h.querySelector('[data-layer-release]')
    cls.disconnect()
  })
  if (panel) cls.observe(panel, { attributes: true, attributeFilter: ['class'] })
  w.__readingPlaceStop = () => { marks.disconnect(); cls.disconnect() }
})
const seenAtExit = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { __readingPlace?: Seen; __readingPlaceStop?: () => void }
  w.__readingPlaceStop?.()
  return w.__readingPlace ?? null
})

/** Until a layer release pass runs on the box (PASS_WAIT_MS at most): whether one did. */
const passRuns = (history: Locator) => history.evaluate((h, waitMs) => new Promise<boolean>((done) => {
  const hook = (window as unknown as { __walnutLayerRelease?: { state: (box: HTMLElement) => { running: boolean } | null } }).__walnutLayerRelease
  const until = performance.now() + waitMs
  const tick = () => {
    if (hook?.state(h as HTMLElement)?.running) { done(true); return }
    if (performance.now() > until) { done(false); return }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}), PASS_WAIT_MS)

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
        await expectSettled(history, 'top', webkit, 'after the wheel to the end')
        await page.mouse.wheel(0, -2_400)
      }
      await expectSettled(history, 'top', webkit, 'after the reader\'s wheel')
      for (let round = 1; round <= ROUNDS; round++) {
        const before = await gapOf(history)
        if (start === 'end') expect(before, `round ${round}: at the end before the enter`).toBeLessThanOrEqual(AT_END)
        const line = start === 'mid' ? await history.evaluate(readingLine, [true, AT_END] as const) as Place | null : null
        if (start === 'mid') expect(line && !line.end, `round ${round}: a line to keep was found at the top of the box, mid-history`).toBe(true)
        await watchCards(history)
        await expand.click()
        await expect(panel).toHaveClass(/open-walnut-fullscreen/)
        let press: Seen | null = null
        if (webkit) {
          // The exit, pressed while the pass of the enter's width change runs: a real click, at once
          // (no wait for the button to stand still, which takes frames the pass may end in).
          const at = await expand.boundingBox()
          expect(at, `round ${round}: the full screen button is drawn`).not.toBeNull()
          await watchExit(history)
          expect(await passRuns(history), `round ${round}: a pass ran after the enter's width change`).toBe(true)
          await page.mouse.click(at!.x + at!.width / 2, at!.y + at!.height / 2)
        } else await expand.click()
        await expect(panel).not.toHaveClass(/open-walnut-fullscreen/)
        await expectSettled(history, start === 'end' ? 'gap' : 'line', webkit, `round ${round}: after the exit`)
        if (webkit) {
          press = await seenAtExit(page)
          expect(press, `round ${round}: the exit's commit was watched`).not.toBeNull()
          expect(press!.exited, `round ${round}: the exit committed`).toBe(true)
          expect(press!.runningAtExit, `round ${round}: a pass still ran at the exit's commit`).toBe(true)
          expect(press!.outAfter, `round ${round}: a pass took rows out after the exit`).toBeGreaterThan(0)
        }
        const after = await gapOf(history)
        const cards = await cardsSeen(page)
        const again = line ? await history.evaluate(readingLine, [false, AT_END] as const) as Again | null : null
        const read = line && !line.end ? `, line "${line.text}" ${line.dy} -> ${again ? again.dy : 'gone'}` : ''
        console.log(`READING-PLACE ${browserName} ${start} round ${round}: ${before} -> ${after}${read}${press ? `, a pass ran at the exit's commit: ${press.runningAtExit} (rows out: ${press.outAtExit}), rows taken out after it: ${press.outAfter}` : ''}`)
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
