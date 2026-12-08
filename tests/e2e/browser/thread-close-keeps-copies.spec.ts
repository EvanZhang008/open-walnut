/**
 * Every grey copy keeps where it is drawn while what he reads keeps its place (experiment
 * threads_close_motion; web/src/components/org/leave-scroll.ts, leave-motion-run.ts closeUp, the scroll
 * keeper's release in web/src/hooks/useScrollAnchor.ts). On a lead's Threads (the Org page's rail),
 * through the built page, every frame read:
 *  (f) two Acknowledges, the second pressed the frame the first copy's own clock reads 150 ms, the
 *      pointer then resting on the card below: no copy moves over 1 px from one frame to the next, and
 *      the card under the pointer ends where it began (2026-12-06 review: the second close's scroll
 *      write dragged the first copy 479 px while it was 65 % visible);
 *  (f2) the same, the second pressed while the first copy is out of the flow, its fade held there (a
 *      gate on its phase, the same in every engine): no copy moves, the card below stays;
 *  (g) the same two the other way round, the lower one first and the upper one 100, 600 or 2000 ms
 *      on: no copy moves, and the card under the pointer ends where it began (the upper copy in its
 *      hold among the rows above: they wait where they are drawn until its cover, the scroll takes the
 *      gap at once);
 *  (h) ten kept closes in a row, the pointer resting on the card below, no scroll of his: each ends
 *      with that card within half a pixel, and all ten within one pixel (2026-12-06 review: 0.94 px a
 *      close, adding up);
 *  (i) at the list's top with his pointer on the Acknowledge key, a card above (folded by its ×) opens (the keeper
 *      scrolls to hold his row), he presses it and moves away: the copy fades where it stands (one
 *      fade, the grey hold retired 2026-12-07), the list goes back to the top only once it is gone (2026-12-06, thread-close-motion-folds: the
 *      keeper's release on his leave glided the copy 126 px in its hold, about 4 runs in 10).
 *  (j) a card above grows by 100 px while the copy holds (a live card above that streams words), his
 *      pointer resting on the card below: the copy stays with the rows around it.
 * Invented garden data, written into each node's file before its first read.
 */
import { expect, test, type Page } from '@playwright/test'
import { removeTask } from './thread-reply-card-helpers'
import { afterRest, expectFadesInPlace, framesDrawn, stopFrames, untilGone, watchFrames, type Rec } from './thread-close-motion-helpers'
import { BOX, acknowledge, boxOf, boxState, cardSel, copyJumps, fill, noOverlap, openRail, seedCases, setUp, showAll, topsOf, untilSized, worst, type CaseNode, type Layout } from './thread-close-keeps-reader-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const CASES = {
  f: [...fill('up', 6), ['first', 9], ['second', 9], ['reader', 5], ...fill('down', 4)] as Layout,
  f2: [...fill('up', 6), ['first', 9], ['second', 9], ['reader', 5], ...fill('down', 4)] as Layout,
  g100: [...fill('up', 6), ['first', 9], ['second', 9], ['reader', 5], ...fill('down', 4)] as Layout,
  g600: [...fill('up', 6), ['first', 9], ['second', 9], ['reader', 5], ...fill('down', 4)] as Layout,
  g2000: [...fill('up', 6), ['first', 9], ['second', 9], ['reader', 5], ...fill('down', 4)] as Layout,
  h: [...fill('up', 6), ...Array.from({ length: 10 }, (_, i): [string, number] => [`k${i}`, 3 + (i % 3)]), ['reader', 5], ...fill('down', 4)] as Layout,
  i: [['above', 8], ['target', 3], ...fill('down', 5)] as Layout,
  j: [...fill('up', 4), ['grow', 3], ['first', 3], ['reader', 3], ...fill('down', 4)] as Layout,
}
type Key = keyof typeof CASES
let nodes = new Map<Key, CaseNode>()
const made: string[] = []
const COPY = '[data-testid="thread-leaving"]'

test.describe.configure({ mode: 'default' })
test.setTimeout(300_000)
test.use({ viewport: { width: 1440, height: 900 } })

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  nodes = await seedCases(request, TEST_PORT, CASES, STAMP, 'e', made)
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

/** His two presses, the second at `at` ms on the first copy's clock, then the pointer on the reader; the frames until the page rests. */
async function twoPresses(page: Page, key: Key, one: string, two: string, at: number): Promise<{ r: Rec; n: CaseNode; heights: Record<string, number>; view: { top: number; bottom: number }; y0: number; apart: number }> {
  const n = nodes.get(key)!
  const { heights, tracks, view } = await setUp(page, n, key, 'first', 250)
  const reader = page.locator(cardSel(n.ids.reader!))
  await expect(page.locator(cardSel(n.ids[two]!)).getByTestId('org-thread-ack')).toBeInViewport()
  const y0 = (await boxOf(reader)).y
  await watchFrames(page, tracks, { box: BOX })
  await page.locator(cardSel(n.ids[one]!)).getByTestId('org-thread-ack').click()
  // The second key pressed in the page the frame the first copy's clock reads `at` (no wait of the
  // runner's own: its round trip took 400 ms and more in Linux WebKit).
  await page.locator(COPY).first().evaluate((copy, [sel, at]) => new Promise<void>((done, fail) => {
    const key = document.querySelector<HTMLElement>(sel)
    const tick = () => {
      const a = copy.getAnimations().find((x) => x.effect instanceof KeyframeEffect && x.effect.getKeyframes().length > 0)
      if (key && a && Number(a.currentTime ?? 0) >= at) { key.click(); done() }
      else if (!key || !copy.isConnected) fail(new Error('no second key, or the first copy went first'))
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }), [`${cardSel(n.ids[two]!)} [data-testid="org-thread-ack"]`, at] as const)
  const r0 = await boxOf(reader)
  await page.mouse.move(r0.x + r0.width / 2, r0.y + Math.min(r0.height / 2, 40), { steps: 4 })
  await untilGone(page, 12_000)
  await afterRest(page)
  await framesDrawn(page, 60)
  const r = await stopFrames(page)
  // How far apart their closes run: the two copies' own clocks in the first frame that draws both
  // (each is timed from its press; Linux WebKit draws the second copy a few hundred ms after it).
  const ids = [n.ids[one]!, n.ids[two]!]
  const clocks = (f: Rec['frames'][number]) => ids.map((id) => f.ghosts.find((g) => g.id === id)?.clock)
  const both = r.frames.map(clocks).find((c) => typeof c[0] === 'number' && typeof c[1] === 'number')
  const apart = both ? both[0]! - both[1]! : NaN
  return { r, n, heights, view, y0, apart }
}

test('(f) two Acknowledges 150 ms apart, the pointer then on the card below: no copy moves, and that card ends where it began', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', 'Linux WebKit here draws a second press\'s copy 400 ms and more after it: the two closes never run inside one window by the clock; (f2) holds the first copy there instead')
  const { r, n, heights, view, y0, apart } = await twoPresses(page, 'f', 'first', 'second', 150)
  const jump = copyJumps(r)
  const tops = topsOf(r, 'reader')
  console.log('keeps copies f', JSON.stringify({ apart, jump, worst: worst(tops, y0), end: tops.at(-1)! - y0 }))
  // Inside the window where the first copy is out of the flow as the second leaves it (its flip to its fade's end).
  expect(apart, 'the second close runs after the first by about its press').toBeGreaterThanOrEqual(150)
  expect(apart, 'and soon enough that both copies are out of the flow together').toBeLessThan(380)
  expect(jump.px, `a copy moved ${jump.px.toFixed(1)} px at ${jump.at} ms`).toBeLessThanOrEqual(1)
  expect(jump.drift, `a copy drifted ${jump.drift.toFixed(1)} px from where it was drawn`).toBeLessThanOrEqual(1)
  expect(Math.abs(tops.at(-1)! - y0), 'the card under the pointer ends where it began').toBeLessThanOrEqual(0.5)
  expect(Math.abs(worst(tops, y0)), 'and never moved').toBeLessThanOrEqual(0.5)
  noOverlap(r, n.order, heights, view)
})

test('(f2) the second Acknowledge while the first copy is out of the flow, its fade held there: no copy moves', async ({ page }) => {
  const n = nodes.get('f2')!
  const { heights, tracks, view } = await setUp(page, n, 'f2', 'first', 250)
  const reader = page.locator(cardSel(n.ids.reader!))
  const y0 = (await boxOf(reader)).y
  await watchFrames(page, tracks, { box: BOX })
  await page.locator(cardSel(n.ids.first!)).getByTestId('org-thread-ack').click()
  // The gate: the first copy placed out of the flow (its flip), then what it draws held there.
  await page.locator(COPY).first().evaluate((el) => new Promise<void>((done, fail) => {
    const until = performance.now() + 10_000
    const tick = () => {
      if (el.hasAttribute('data-copy-placed')) {
        for (const a of el.getAnimations({ subtree: true })) if (a.effect instanceof KeyframeEffect && a.effect.getKeyframes().length > 0) a.pause()
        done()
      } else if (!el.isConnected || performance.now() > until) fail(new Error('the first copy never left the flow'))
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }))
  await acknowledge(page, page.locator(cardSel(n.ids.second!)), reader)
  await expect(page.locator(COPY), 'the second close ran to its end').toHaveCount(1, { timeout: 12_000 })
  await afterRest(page)
  await page.evaluate(() => { for (const a of document.getAnimations()) if (a.playState === 'paused' && !(a instanceof CSSAnimation) && !(a instanceof CSSTransition)) a.play() })
  await untilGone(page, 12_000)
  await afterRest(page)
  await framesDrawn(page, 60)
  const r = await stopFrames(page)
  const jump = copyJumps(r)
  const tops = topsOf(r, 'reader')
  console.log('keeps copies f2', JSON.stringify({ jump, worst: worst(tops, y0), end: tops.at(-1)! - y0 }))
  expect(jump.px, `a copy moved ${jump.px.toFixed(1)} px at ${jump.at} ms`).toBeLessThanOrEqual(1)
  expect(jump.drift, `a copy drifted ${jump.drift.toFixed(1)} px from where it was drawn`).toBeLessThanOrEqual(1)
  expect(Math.abs(tops.at(-1)! - y0), 'the card under the pointer ends where it began').toBeLessThanOrEqual(0.5)
  expect(Math.abs(worst(tops, y0)), 'and never moved').toBeLessThanOrEqual(0.5)
  // The first copy's fade held by the gate: what comes down is drawn over it by design (z -1), so only the cards are checked.
  noOverlap(r, n.order, heights, view, false)
})

// The lower card first, the upper one 100, 600 and 2000 ms on (2026-12-06 review, round 2: the row he
// read glided up a whole card, -479.88 px, in every one).
for (const ms of [100, 600, 2000] as const) {
  test(`(g) the same two, the lower one first and the upper one ${ms} ms on: no copy moves, and the card below ends where it began`, async ({ page, browserName }) => {
    const { r, n, heights, view, y0, apart } = await twoPresses(page, `g${ms}`, 'second', 'first', ms)
    const jump = copyJumps(r)
    const tops = topsOf(r, 'reader')
    console.log(`keeps copies g${ms}`, JSON.stringify({ apart, jump, worst: worst(tops, y0), end: tops.at(-1)! - y0 }))
    // The upper copy still in its hold as the lower one leaves the flow (its flip, FLIP_AHEAD_MS before its cover).
    expect(apart).toBeGreaterThanOrEqual(ms)
    if (browserName === 'chromium') expect(apart).toBeLessThan(ms + 300)
    expect(jump.drift, `a copy drifted ${jump.drift.toFixed(1)} px from where it was drawn`).toBeLessThanOrEqual(1)
    expect(jump.px, `a copy moved ${jump.px.toFixed(1)} px at ${jump.at} ms`).toBeLessThanOrEqual(1)
    expect(Math.abs(tops.at(-1)! - y0), 'the card under the pointer ends where it began').toBeLessThanOrEqual(0.5)
    expect(Math.abs(worst(tops, y0)), 'and never moved').toBeLessThanOrEqual(0.5)
    noOverlap(r, n.order, heights, view)
  })
}

test('(h) ten kept closes in a row, no scroll of his: the card below ends each within half a pixel, all ten within one', async ({ page, browserName }) => {
  const n = nodes.get('h')!
  const { heights } = await setUp(page, n, 'h', 'reader', -450)
  const parts = Array.from({ length: 10 }, (_, i) => heights[`k${i}`]! % 1)
  console.log('keeps copies h parts', JSON.stringify(parts))
  // Chromium draws these cards with a part of a pixel; Linux WebKit in whole pixels (nothing to take back there).
  if (browserName === 'chromium') expect(parts.filter((p) => p > 0.05 && p < 0.95).length, 'cards of a height with a part of a pixel, as text draws them').toBeGreaterThan(4)
  const reader = page.locator(cardSel(n.ids.reader!))
  const y0 = (await boxOf(reader)).y
  const ends: number[] = []
  // Always the card right above the reader: once it went, the one above it came down into its place.
  for (let i = 9; i >= 0; i--) {
    const card = page.locator(cardSel(n.ids[`k${i}`]!))
    await expect(card.getByTestId('org-thread-ack')).toBeInViewport()
    await watchFrames(page, { reader: cardSel(n.ids.reader!) }, { box: BOX })
    await acknowledge(page, card, reader)
    await untilGone(page)
    await afterRest(page)
    const r = await stopFrames(page)
    const tops = topsOf(r, 'reader')
    ends.push(tops.at(-1)! - y0)
    expect(Math.abs(worst(tops, y0)), `close ${10 - i}: the card below in any frame`).toBeLessThanOrEqual(0.5)
  }
  console.log('keeps copies h', JSON.stringify({ ends, box: await boxState(page) }))
  expect(Math.max(...ends.map(Math.abs)), 'each close ends within half a pixel').toBeLessThanOrEqual(0.5)
  expect(Math.abs(ends.at(-1)!), 'all ten within one pixel').toBeLessThanOrEqual(1)
})

test('(i) at the top, a card above opens under his still pointer, he acknowledges and leaves: the copy fades in place, the list goes back to the top after it', async ({ page }) => {
  const n = nodes.get('i')!
  await openRail(page, n.project)
  await showAll(page, n.order.map((x) => n.ids[x]!))
  // The card above folded by its × (one line), to open again later with no pointer move.
  const above = page.locator(cardSel(n.ids.above!))
  await above.getByTestId('org-thread-close').click()
  await expect(above.getByTestId('org-thread-show')).toBeVisible()
  await untilSized(page, n.order.map((x) => cardSel(n.ids[x]!)))
  // Away from the list, then the list at its very top, then his pointer on the Acknowledge key: he
  // is at the list from its top.
  await page.mouse.move(4, 450, { steps: 2 })
  await page.evaluate((box) => { document.querySelector<HTMLElement>(box)!.scrollTop = 0 }, BOX)
  await framesDrawn(page, 4)
  const target = page.locator(cardSel(n.ids.target!))
  const ack = target.getByTestId('org-thread-ack')
  await ack.hover()
  await framesDrawn(page, 4)
  expect((await boxState(page)).scrollTop, 'at the top').toBe(0)
  const y0 = (await boxOf(target)).y
  // The gate: the card above opens with no pointer move (its own click, as a redraw would), so the
  // keeper scrolls by itself to hold the card he points at.
  await above.getByTestId('org-thread-show').evaluate((el) => (el as HTMLElement).click())
  await expect(above.getByTestId('org-thread-close')).toBeVisible()
  await untilSized(page, n.order.map((x) => cardSel(n.ids[x]!)))
  const held = await boxState(page)
  console.log('keeps copies i before', JSON.stringify({ held, moved: (await boxOf(target)).y - y0 }))
  expect(held.scrollTop, 'the keeper scrolled to hold his card').toBeGreaterThan(50)
  expect(Math.abs((await boxOf(target)).y - y0), 'which kept its place').toBeLessThanOrEqual(1)
  const tracks = Object.fromEntries(n.order.map((x) => [x, cardSel(n.ids[x]!)]))
  await watchFrames(page, tracks, { box: BOX })
  await ack.click()
  await page.locator(COPY).waitFor({ timeout: 5_000 })
  // Away by the card below, then off the list: a leave from a row that is drawn (Linux WebKit sends no
  // leave when the pointer goes straight off the copy, which takes no pointer).
  const below = await boxOf(page.locator(cardSel(n.ids.down0!)))
  await page.mouse.move(below.x + below.width / 2, below.y + 20, { steps: 2 })
  await page.mouse.move(4, 450, { steps: 4 })
  await untilGone(page, 10_000)
  await afterRest(page)
  await framesDrawn(page, 30)
  await afterRest(page)
  const r = await stopFrames(page)
  const kept = expectFadesInPlace(r)
  const last = r.frames.at(-1)!
  // The release that waited ran once the copy was gone: the scroll stood still while any copy showed.
  const withCopy = r.frames.filter((f) => f.ghosts.length > 0)
  const scrolled = withCopy.filter((f) => Math.abs(f.scrollTop - r.frames[0]!.scrollTop) > 0.5).length
  console.log('keeps copies i', JSON.stringify({ kept, scrolledWithCopy: scrolled, end: last.scrollTop }))
  expect(scrolled, 'frames where the list scrolled while a copy showed').toBe(0)
  expect(last.scrollTop, 'back at the top where he was, after the copy').toBeLessThan(1)
})

test('(j) a card above grows by 100 px while the copy holds, the pointer on the card below: the copy stays with the rows around it', async ({ page }) => {
  const n = nodes.get('j')!
  const { tracks } = await setUp(page, n, 'j', 'grow', -20)
  const reader = page.locator(cardSel(n.ids.reader!))
  const y0 = (await boxOf(reader)).y
  await watchFrames(page, tracks, { box: BOX })
  await acknowledge(page, page.locator(cardSel(n.ids.first!)), reader)
  // The gate: the card above grows the frame the copy's clock reads 1000 ms (its hold), by a block of its own.
  await page.locator(COPY).first().evaluate((copy, sel) => new Promise<void>((done, fail) => {
    const card = document.querySelector<HTMLElement>(sel)
    const tick = () => {
      const a = copy.getAnimations().find((x) => x.effect instanceof KeyframeEffect && x.effect.getKeyframes().length > 0)
      if (card && a && Number(a.currentTime ?? 0) >= 1000) {
        const more = document.createElement('div')
        more.style.height = '100px'
        card.appendChild(more)
        done()
      } else if (!card || !copy.isConnected) fail(new Error('no card above, or the copy went first'))
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }), cardSel(n.ids.grow!))
  await untilGone(page, 12_000)
  await afterRest(page)
  await framesDrawn(page, 30)
  const r = await stopFrames(page)
  const jump = copyJumps(r)
  const tops = topsOf(r, 'reader')
  const grew = topsOf(r, 'first')
  console.log('keeps copies j', JSON.stringify({ jump, worst: worst(tops, y0), end: tops.at(-1)! - y0, grow: [topsOf(r, 'grow')[0], topsOf(r, 'grow').at(-1)], first: grew.length }))
  expect(jump.px, `a copy moved ${jump.px.toFixed(1)} px at ${jump.at} ms`).toBeLessThanOrEqual(1)
  expect(jump.drift, `a copy drifted ${jump.drift.toFixed(1)} px from where it was drawn`).toBeLessThanOrEqual(1)
  expect(Math.abs(worst(tops, y0)), 'the card under the pointer never moved').toBeLessThanOrEqual(0.5)
})
