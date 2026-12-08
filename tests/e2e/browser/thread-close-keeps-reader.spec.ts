/**
 * His own Acknowledge with the close motion keeps what he reads where it is (experiment
 * threads_close_motion; web/src/components/org/leave-motion-run.ts closeUp). 2026-12-05, a recording
 * on the live code: he acknowledged a card 880 px tall whose top was 521 px above the list's view (as
 * it is when he reaches the Acknowledge key at its foot) and rested the pointer on the card below;
 * the hold kept it still, then the rows below glided up by the whole height and the card he read
 * left the view from under the pointer. A change the server wrote kept that row (the scroll keeper).
 *
 * On a lead's Threads (the Org page's rail), through the built page, every frame read:
 *  (a) tall card, its top above the view, the pointer on the card below: that card moves 0 px in the
 *      hold and after it (the scroll takes the gap, the rows above come down into its place);
 *  (b) the same with the pointer left where the Acknowledge key was: the first card below ends where it was;
 *  (c) a card whole in view, the pointer away: the rows below glide up as before;
 *  (d) at the list's top, where the scroll cannot take the gap: the glide as before, no room left after it;
 *  (e) two closes a second apart, pressed by the keyboard with the pointer resting below (a mouse press
 *      has the pointer on the key as the leave decides, a frame after it): the card under it ends where it began.
 * A kept close leaves what he reads within half a pixel (its part of a pixel goes back by the scroll).
 * Closes close together, ten in a row, and the keeper's release meanwhile: thread-close-keeps-copies.spec.ts.
 * No two cards are drawn over each other in any frame, and no row over the grey box while it shows.
 * Invented garden data, written into each node's file before its first read.
 */
import { expect, test } from '@playwright/test'
import { removeTask } from './thread-reply-card-helpers'
import { afterRest, framesDrawn, stopFrames, untilGone, watchFrames } from './thread-close-motion-helpers'
import { BOX, acknowledge, acknowledgeResting, boxOf, boxState, cardSel, fill, noOverlap, seedCases, setUp as setUpNode, topsOf, worst, type CaseNode, type Layout } from './thread-close-keeps-reader-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const CASES = {
  a: [...fill('up', 6), ['tall', 34], ['reader', 5], ...fill('down', 4)] as Layout,
  b: [...fill('up', 6), ['tall', 34], ['reader', 5], ...fill('down', 4)] as Layout,
  c: [...fill('up', 2), ['tall', 5], ['reader', 5], ...fill('down', 5)] as Layout,
  d: [['tall', 22], ['reader', 5], ...fill('down', 8)] as Layout,
  e: [...fill('up', 6), ['first', 9], ['second', 9], ['reader', 5], ...fill('down', 4)] as Layout,
}
type Key = keyof typeof CASES
let nodes = new Map<Key, CaseNode>()
const made: string[] = []

test.describe.configure({ mode: 'default' })
test.setTimeout(240_000)
test.use({ viewport: { width: 1440, height: 900 } })

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  nodes = await seedCases(request, TEST_PORT, CASES, STAMP, 'd', made)
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

async function setUp(page: Parameters<typeof setUpNode>[0], key: Key, id: string, above: number) {
  const n = nodes.get(key)!
  return { n, ...(await setUpNode(page, n, key, id, above)) }
}

test('(a) a tall card whose top is above the view, the pointer on the card below: that card moves 0 px in the hold and after it', async ({ page }) => {
  const { n, heights, tracks, view } = await setUp(page, 'a', 'tall', 500)
  expect(heights.tall, 'the card is tall').toBeGreaterThan(600)
  const reader = page.locator(cardSel(n.ids.reader!))
  const y0 = (await boxOf(reader)).y
  const shift = y0 - (await boxOf(page.locator(cardSel(n.ids.tall!)))).y
  await watchFrames(page, tracks, { box: BOX })
  await acknowledge(page, page.locator(cardSel(n.ids.tall!)), reader)
  await untilGone(page)
  await afterRest(page)
  await framesDrawn(page, 60)
  const r = await stopFrames(page)
  const tops = topsOf(r, 'reader')
  console.log('keeps reader a', JSON.stringify({ frames: tops.length, worst: worst(tops, y0), end: tops.at(-1)! - y0, box: await boxState(page) }))
  expect(tops.length).toBeGreaterThan(100)
  expect(Math.abs(worst(tops, y0)), 'the card under the pointer moved').toBeLessThanOrEqual(0.5)
  // What stood above came down into its place by the gap the card left, from where it stood as the
  // scroll took the gap (his press may draw a row above it first: the keeper holds the reader then
  // too), and by the part of a pixel the scroll took back at the end (takeFraction).
  const last = r.frames.at(-1)!
  let took = 1
  r.frames.forEach((f, i) => { if (i > 0 && r.frames[i - 1]!.scrollTop - f.scrollTop > shift / 2) took = i })
  const was = r.frames[took - 1]!
  const fromUp = was.cards.up5!
  console.log('keeps reader a above', JSON.stringify({ shift, scroll: [r.frames[0]!.scrollTop, was.scrollTop, r.frames[took]!.scrollTop, last.scrollTop], up5: [fromUp, last.cards.up5] }))
  expect(Math.abs(was.scrollTop - r.frames[took]!.scrollTop - shift), 'the scroll took the gap').toBeLessThan(1)
  expect(Math.abs(r.frames[took]!.scrollTop - last.scrollTop), 'and then at most a pixel').toBeLessThanOrEqual(1)
  expect(Math.abs(last.cards.up5! - fromUp - (was.scrollTop - last.scrollTop)), 'the card above came down by what the scroll took').toBeLessThan(1)
  noOverlap(r, n.order, heights, view)
})

test('(b) the same with the pointer left where the Acknowledge key was: the first card below ends where it was', async ({ page }) => {
  const { n, heights, tracks, view } = await setUp(page, 'b', 'tall', 500)
  const reader = page.locator(cardSel(n.ids.reader!))
  const y0 = (await boxOf(reader)).y
  await watchFrames(page, tracks, { box: BOX })
  await acknowledge(page, page.locator(cardSel(n.ids.tall!)), 'stay')
  await untilGone(page)
  await afterRest(page)
  await framesDrawn(page, 60)
  const r = await stopFrames(page)
  const tops = topsOf(r, 'reader')
  console.log('keeps reader b', JSON.stringify({ frames: tops.length, worst: worst(tops, y0), end: tops.at(-1)! - y0 }))
  expect(Math.abs(tops.at(-1)! - y0), 'the first card below ends where it was').toBeLessThanOrEqual(0.5)
  expect(Math.abs(worst(tops, y0)), 'and never moved').toBeLessThanOrEqual(0.5)
  noOverlap(r, n.order, heights, view)
})

test('(c) a card whole in view, the pointer away: the rows below glide up as before', async ({ page }) => {
  const { n, heights, tracks, view } = await setUp(page, 'c', 'tall', -120)
  const reader = page.locator(cardSel(n.ids.reader!))
  const y0 = (await boxOf(reader)).y
  const shift = y0 - (await boxOf(page.locator(cardSel(n.ids.tall!)))).y
  await watchFrames(page, tracks, { box: BOX })
  await acknowledge(page, page.locator(cardSel(n.ids.tall!)), 'away')
  await untilGone(page)
  await afterRest(page)
  const r = await stopFrames(page)
  const tops = topsOf(r, 'reader')
  const steps = tops.slice(1).map((t, i) => Math.abs(t - tops[i]!))
  console.log('keeps reader c', JSON.stringify({ shift, end: tops.at(-1)! - y0, biggestStep: Math.max(...steps), moving: steps.filter((s) => s > 0.5).length }))
  expect(Math.abs(tops.at(-1)! - (y0 - shift)), 'the card below took its place').toBeLessThan(1)
  expect(steps.filter((s) => s > 0.5).length, 'it glided over several frames').toBeGreaterThan(5)
  expect(Math.max(...steps), 'no jump').toBeLessThan(shift / 3)
  noOverlap(r, n.order, heights, view)
})

test('(d) at the list\'s top, where the scroll cannot take the gap: the glide as before, and no room left after it', async ({ page }) => {
  const { n, heights, tracks, view } = await setUp(page, 'd', 'tall', 120)
  const before = await boxState(page)
  expect(before.scrollTop, 'less scrolled than the card is tall').toBeLessThan(heights.tall!)
  const reader = page.locator(cardSel(n.ids.reader!))
  const y0 = (await boxOf(reader)).y
  const shift = y0 - (await boxOf(page.locator(cardSel(n.ids.tall!)))).y
  await watchFrames(page, tracks, { box: BOX })
  await acknowledge(page, page.locator(cardSel(n.ids.tall!)), reader)
  await untilGone(page)
  await afterRest(page)
  await page.mouse.move(4, 450, { steps: 4 })
  await framesDrawn(page, 60)
  const r = await stopFrames(page)
  const after = await boxState(page)
  const tops = topsOf(r, 'reader')
  const steps = tops.slice(1).map((t, i) => Math.abs(t - tops[i]!))
  console.log('keeps reader d', JSON.stringify({ shift, end: tops.at(-1)! - y0, biggestStep: Math.max(...steps), before, after }))
  expect(Math.abs(tops.at(-1)! - (y0 - shift)), 'the rows below glided up into its place').toBeLessThan(1)
  expect(Math.max(...steps), 'no jump').toBeLessThan(shift / 3)
  expect(after.room, 'no room left at the box or its list').toBe(before.room)
  expect(after.scrollTop, 'the scroll did not move').toBeCloseTo(before.scrollTop, 0)
  noOverlap(r, n.order, heights, view)
})

test('(e) two closes a second apart, the pointer resting below: the card under it ends where it began', async ({ page }) => {
  const { n, heights, tracks, view } = await setUp(page, 'e', 'first', 250)
  const reader = page.locator(cardSel(n.ids.reader!))
  const second = page.locator(cardSel(n.ids.second!))
  await expect(second.getByTestId('org-thread-ack')).toBeInViewport()
  const y0 = (await boxOf(reader)).y
  await watchFrames(page, tracks, { box: BOX })
  // By the keyboard with the pointer resting on the reader: a leave decides what he reads a frame after
  // the press, and a mouse press has the pointer on the key then (acknowledgeResting).
  await acknowledgeResting(page, page.locator(cardSel(n.ids.first!)), reader)
  await framesDrawn(page, 60)
  await acknowledgeResting(page, second, reader)
  await untilGone(page, 12_000)
  await afterRest(page)
  await framesDrawn(page, 60)
  const r = await stopFrames(page)
  const tops = topsOf(r, 'reader')
  // The rows above came down twice: no frame moves one of them by more than a glide's step.
  const up = topsOf(r, 'up5')
  const upSteps = up.slice(1).map((t, i) => Math.abs(t - up[i]!))
  console.log('keeps reader e', JSON.stringify({ frames: tops.length, worst: worst(tops, y0), end: tops.at(-1)! - y0, upBiggestStep: Math.max(0, ...upSteps) }))
  expect(Math.abs(tops.at(-1)! - y0), 'the card under the pointer ends where it began').toBeLessThanOrEqual(0.5)
  expect(Math.abs(worst(tops, y0)), 'and never moved').toBeLessThanOrEqual(0.5)
  expect(Math.max(0, ...upSteps), 'the rows above glide, never jump').toBeLessThan(heights.first! / 3)
  noOverlap(r, n.order, heights, view)
})
