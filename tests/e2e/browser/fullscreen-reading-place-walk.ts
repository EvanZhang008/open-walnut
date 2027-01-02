/**
 * A seeded random walk over full screen on the heavy Home: the reader's line is where they left it
 * after every enter and every exit, or the chat is at its end when they were at it. The seed is fixed
 * (SEED) and printed with every step, so a red step is the same step on the next run.
 *
 * From the end or from 300 to 6000 px above it; then six clicks (enter, exit, and so on), each after a
 * random wheel where the chat is then (in the column or in full screen): up or down 100 to 1500 px, or
 * to the end. Then two fixed ones the seed's six do not take: an enter mid-history, and, after the
 * reader read on up the chat in full screen, the exit there (READ_ON). Before each click the page notes the character that starts the top line of the box and
 * its distance from the visible top (reading-line.ts: the first line more than half below the visible
 * top, by a hit test at that line, never inside a sticky or fixed box, as useLineAnchor.ts reads it);
 * after the click, once that line (or the distance to the end) stood still with no layer release pass
 * running, planned or owed (scroll-settled.ts settleOn), it measures the same character again.
 * Every wait is judged.
 *
 * Why (2026-12-19, both engines): the review column opens with full screen, in the commit that widens
 * the box, and its reach back read the box before the line anchor had put the line back; after one
 * round the chat stood 944 px from its end, from the end and from 2400 px above it alike
 * (fullscreen-reading-place.ts has that case fixed; this walks the places between).
 */
import { test, expect, type Locator } from '@playwright/test'
import { REAL_PANEL } from './draft-helpers'
import { HEAVY_HOME_SESSIONS } from './heavy-page-fixture'
import { openHeavyHome } from './home-to-org-commit-reads'
import { SLACK } from './fullscreen-reading-place'
import { IDLE_WAIT_MS, PASS_WAIT_MS, expectSettled, gapOf } from './scroll-settled'
import { AT_END, readingLine, type Again, type Place } from './reading-line'

export const SEED = 0x2026_1219
/** The seed's clicks, then the fixed ones (READ_ON). */
const RANDOM_CLICKS = 6
/** The wheels before the fixed clicks: up the chat, then enter; up again in full screen, then exit. */
const READ_ON = [-1500, -700] as const
const CLICKS = RANDOM_CLICKS + READ_ON.length
/**
 * The longest one settle of the walk waits: the main spec's waits for the same thing
 * (fullscreen-reading-place.ts), PASS_WAIT_MS (20 s) in WebKit, where WebKit's layer release passes
 * still run after a click, and IDLE_WAIT_MS (10 s) in Chromium, each counted from the last rows the
 * chat drew (settleOn). A settle that reaches it fails the walk at that step (expectSettled), so it
 * bounds how long one step may take to stand still, not the walk's 600 s. Chromium's worst case without
 * a red settle, once its rows are drawn: 18 settles (two at the start, two a step) 180 s,
 * openHeavyHome's two 60 s waits and its settled page (up to 125 s) 245 s, the button's 30 s, and a
 * 15 s class wait a step (CI's expect timeout) 120 s: 575 s. In WebKit, settles that each take close to
 * 20 s would reach the 600 s first, and that is a red too.
 */
const walkSettleMs = (webkit: boolean) => (webkit ? PASS_WAIT_MS : IDLE_WAIT_MS)

/** mulberry32: the same steps for the same seed. */
function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * The steps that may take the held-at-the-end branch (below) at most: a quarter of them. More, and the
 * branch is swallowing the walk, which then checks little.
 */
const HELD_AT_END_MOST = 1 / 4
/** In the page: note the reader's line, or measure the noted one again (reading-line.ts). */
const place = (history: Locator, note: boolean) => history.evaluate(readingLine, [note, AT_END] as const)
/**
 * The walk, defined in the spec file that calls this: fullscreen-reading-place-walk.spec.ts in the
 * engine of the project that runs it (CI's: Chromium), fullscreen-reading-place-walk.webkit.spec.ts in
 * WebKit (the Mac app's engine) wherever it runs.
 */
export function defineReadingPlaceWalk(): void {
  test.use({ viewport: { width: 1312, height: 790 } })
  test.setTimeout(600_000)

  test(`a seeded walk over full screen keeps the reader's line (seed ${SEED})`, async ({ page, browserName }) => {
    const webkit = browserName === 'webkit'
    const settleMs = walkSettleMs(webkit)
    const random = seeded(SEED)
    const between = (lo: number, hi: number) => Math.round(lo + random() * (hi - lo))
    await openHeavyHome(page)
    const panel = page.locator(`${REAL_PANEL}[data-session-id="${HEAVY_HOME_SESSIONS[0]}"]`)
    const expand = panel.locator('.session-panel-expand')
    await expect(expand).toBeVisible({ timeout: 30_000 })
    const history = panel.locator('.session-history')
    await history.hover()
    await page.mouse.wheel(0, 1e7)
    const start = random() < 0.3 ? 0 : between(300, 6000)
    if (start > 0) { await expectSettled(history, 'top', webkit, 'after the wheel to the end', settleMs); await page.mouse.wheel(0, -start) }
    await expectSettled(history, 'top', webkit, 'the start', settleMs)
    const say = (step: number, what: string) => console.log(`READING-PLACE-WALK ${browserName} seed ${SEED} step ${step}: ${what}`)
    say(0, `start ${start} px above the end, gap ${await gapOf(history)}`)
    let heldAtEndSteps = 0
    for (let step = 1; step <= CLICKS; step++) {
      const full = step % 2 === 0
      // The seed's steps draw a roll and a distance, in this order; the fixed ones draw nothing.
      let wheel: number
      if (step <= RANDOM_CLICKS) {
        const roll = random()
        const by = between(100, 1500)
        wheel = roll < 0.2 ? 1e7 : roll < 0.6 ? -by : by
      } else wheel = READ_ON[step - RANDOM_CLICKS - 1]!
      await history.hover()
      await page.mouse.wheel(0, wheel)
      await expectSettled(history, 'top', webkit, `step ${step}, the wheel`, settleMs)
      const before = await place(history, true) as Place | null
      expect(before, `step ${step}: a line to keep was found at the top of the box`).not.toBeNull()
      if (step > RANDOM_CLICKS) expect(before!.end, `step ${step}: a fixed step starts mid-history`).toBe(false)
      await expand.click()
      if (full) await expect(panel).not.toHaveClass(/open-walnut-fullscreen/)
      else await expect(panel).toHaveClass(/open-walnut-fullscreen/)
      await expectSettled(history, before!.end ? 'gap' : 'line', webkit, `step ${step}, the click`, settleMs)
      const gap = await gapOf(history)
      const what = full ? 'exit' : 'enter'
      if (before!.end) {
        say(step, `wheel ${wheel === 1e7 ? 'to the end' : wheel}, ${what}: at the end -> gap ${gap}`)
        expect(gap, `step ${step}: at the end before the ${what}, at the end after it`).toBeLessThanOrEqual(AT_END)
      } else {
        const after = await place(history, false) as Again | null
        say(step, `wheel ${wheel === 1e7 ? 'to the end' : wheel}, ${what}: ${JSON.stringify(before)} -> ${JSON.stringify(after)}, gap ${gap}`)
        expect(after, `step ${step}: the line noted before the ${what} is still drawn`).not.toBeNull()
        const moved = after!.dy - before!.dy
        // Wider rows are shorter: a line near the end may have no room to stand as high as it did, and
        // the box stops at its end with the line lower (useLineAnchor keeps it held for the exit, and
        // the walk's next wheel lets it go). Only then may it be lower: the box within 1 px of its end,
        // and the scroll that would bring the line back to its height past the box's furthest scroll.
        // Never higher, never elsewhere.
        const a = after!
        const atEnd = a.scrollHeight - (a.scrollTop + a.clientHeight) <= 1
        const furthest = a.scrollHeight - a.clientHeight
        const heldAtEnd = !full && moved > 0 && atEnd && a.scrollTop + moved > furthest && step <= RANDOM_CLICKS
        if (heldAtEnd) {
          heldAtEndSteps++
          say(step, `held at the end: the line is ${moved} px lower, it would need scrollTop ${Math.round(a.scrollTop + moved)} of at most ${Math.round(furthest)}`)
        } else {
          expect(Math.abs(moved), `step ${step}: px the line "${before!.text}" moved from the box's visible top (${before!.dy} -> ${a.dy})`).toBeLessThanOrEqual(SLACK)
        }
      }
    }
    // Only the seed's steps may take that branch: the bound counts them, not the fixed ones.
    console.log(`READING-PLACE-WALK ${browserName} seed ${SEED}: held at the end in ${heldAtEndSteps} of ${RANDOM_CLICKS} seeded steps`)
    expect(heldAtEndSteps, `steps that took the held-at-the-end branch, of the ${RANDOM_CLICKS} seeded steps`).toBeLessThanOrEqual(Math.floor(RANDOM_CLICKS * HELD_AT_END_MOST))
  })
}
