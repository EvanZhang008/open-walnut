/**
 * Every grey copy keeps where it is drawn while what he reads keeps its place (experiment
 * threads_close_motion; the scroll keeper's release in web/src/hooks/useScrollAnchor.ts, waiting while
 * a copy holds: web/src/components/org/leave-motion-parts.ts stayBox). On a lead's Threads (the Org
 * page's rail), through the built page, every frame read:
 *  (i) at the list's top with his pointer on the Acknowledge key, a card above (folded by its ×) opens (the keeper
 *      scrolls to hold his row), he presses it and moves away: the copy keeps its place in its hold,
 *      the list goes back to the top only once it is gone (2026-12-06, thread-close-motion-folds: the
 *      keeper's release on his leave glided the copy 126 px in its hold, about 4 runs in 10).
 * Invented garden data, written into each node's file before its first read.
 */
import { expect, test } from '@playwright/test'
import { removeTask } from './thread-reply-card-helpers'
import { afterRest, expectHeld, framesDrawn, stopFrames, untilGone, watchFrames } from './thread-close-motion-helpers'
import { BOX, boxOf, boxState, cardSel, fill, openRail, seedCases, showAll, untilSized, type CaseNode, type Layout } from './thread-close-keeps-reader-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const CASES = {
  i: [['above', 8], ['target', 3], ...fill('down', 5)] as Layout,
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

test('(i) at the top, a card above opens under his still pointer, he acknowledges and leaves: the copy holds, the list goes back to the top after it', async ({ page }) => {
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
  const kept = expectHeld(r, 2_500)
  const last = r.frames.at(-1)!
  // The release that waited ran once the copy was gone: the scroll stood still while any copy showed.
  const withCopy = r.frames.filter((f) => f.ghosts.length > 0)
  const scrolled = withCopy.filter((f) => Math.abs(f.scrollTop - r.frames[0]!.scrollTop) > 0.5).length
  console.log('keeps copies i', JSON.stringify({ kept, scrolledWithCopy: scrolled, end: last.scrollTop }))
  expect(scrolled, 'frames where the list scrolled while a copy showed').toBe(0)
  expect(last.scrollTop, 'back at the top where he was, after the copy').toBeLessThan(1)
})
