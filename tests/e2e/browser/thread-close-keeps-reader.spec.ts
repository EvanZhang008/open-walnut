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
 *  (e) two closes a second apart, the pointer resting below: the card under it ends where it began.
 * No two cards are drawn over each other in any frame, and no row over the grey box while it shows.
 * Invented garden data, written into each node's file before its first read.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { afterRest, framesDrawn, stopFrames, untilGone, watchFrames, type Rec } from './thread-close-motion-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'brief_off', 'threads_one_card', 'threads_fold_by_state', 'threads_leave_at_once', 'threads_close_motion', 'threads_card_full', 'threads_card_whole']
const RAIL = '[data-testid="org-rail"]'
const BOX = `${RAIL} .org-rail-body:has(> .org-threads)`
const cardSel = (id: string) => `${RAIL} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`

/** Each case's cards, top to bottom: a name and how many lines its answer has. */
type Layout = Array<[string, number]>
const fill = (p: string, n: number, lines = 3): Layout => Array.from({ length: n }, (_, i) => [`${p}${i}`, lines])
const CASES = {
  a: [...fill('up', 6), ['tall', 34], ['reader', 5], ...fill('down', 4)] as Layout,
  b: [...fill('up', 6), ['tall', 34], ['reader', 5], ...fill('down', 4)] as Layout,
  c: [...fill('up', 2), ['tall', 5], ['reader', 5], ...fill('down', 5)] as Layout,
  d: [['tall', 22], ['reader', 5], ...fill('down', 8)] as Layout,
  e: [...fill('up', 6), ['first', 9], ['second', 9], ['reader', 5], ...fill('down', 4)] as Layout,
} as const
type Key = keyof typeof CASES
const nodes = new Map<Key, { project: string; ids: Record<string, string>; order: string[] }>()
const made: string[] = []

test.describe.configure({ mode: 'default' })
test.setTimeout(240_000)
test.use({ viewport: { width: 1440, height: 900 } })

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  for (const [i, key] of (Object.keys(CASES) as Key[]).entries()) {
    const project = `Keeps reader ${key} ${STAMP}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Rows ${key} ${STAMP}`, project, source: 'local' })).task.id)
    const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(lead)
    const ids: Record<string, string> = {}
    const threads = CASES[key].map(([name, lines], k) => {
      const id = `th-00000${i}d${String(k).padStart(2, '0')}0`
      ids[name] = id
      const answer = Array.from({ length: lines }, (_, j) => `Row ${k}, note ${j + 1}: the bed is weeded.`).join('\n\n')
      const minAgo = 2 + k
      return {
        id, title: `Garden row ${name} ${STAMP}`, titled: true, state: 'answered', createdAt: at(minAgo + 30), updatedAt: at(minAgo),
        messages: [{ id: id.replace('th-', 'tm-'), at: at(minAgo + 10), text: `How is row ${name}?`, via: 'chat', answer: { text: answer, at: at(minAgo + 8) }, readsNothing: true }],
      }
    })
    fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
    fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify({ version: 1, taskId: lead, threads }))
    nodes.set(key, { project, ids, order: CASES[key].map(([n]) => n) })
  }
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

async function openRail(page: Page, project: string): Promise<void> {
  await isolateUiPrefs(page)
  await page.addInitScript(() => { try { localStorage.setItem('walnut.motion', 'full') } catch { /* storage blocked */ } })
  await pinPageFlags(page, FLAGS)
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  const key = `project:${project.trim().toLowerCase()}`
  await page.locator(`[data-testid="org-channel"][data-key="${key}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', key)
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  await expect(page.locator(RAIL).getByTestId('org-thread-groups')).toBeVisible({ timeout: 30_000 })
}

/** Every card of the case shown whole (a quiet card starts folded by its word: threads_fold_by_state). */
async function showAll(page: Page, ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    const card = page.locator(cardSel(id))
    if (!(await card.count())) {
      for (const fold of await page.locator(`${RAIL} [data-testid="org-thread-group-head"][aria-expanded="false"]`).all()) {
        await fold.click()
        if (await card.count()) break
      }
    }
    await expect(card).toHaveCount(1, { timeout: 30_000 })
    if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
    await expect(card.getByTestId('org-thread-folded')).toHaveCount(0)
  }
}

/** The box's scroll set so `id`'s top stands `above` px above the box's top (negative: below it). */
async function scrollTo(page: Page, id: string, above: number): Promise<void> {
  await page.evaluate(({ box, s, above }) => {
    const b = document.querySelector<HTMLElement>(box)!
    b.scrollTop += document.querySelector(s)!.getBoundingClientRect().top - b.getBoundingClientRect().top + above
  }, { box: BOX, s: cardSel(id), above })
  await framesDrawn(page, 4)
}

const boxOf = async (l: Locator) => (await l.boundingBox())!
/** The box's own top, its scroll and the room any keeper wrote on it or its list. */
const boxState = (page: Page) => page.evaluate((box) => {
  const b = document.querySelector<HTMLElement>(box)!
  const list = b.querySelector<HTMLElement>('.org-threads')!
  return { top: b.getBoundingClientRect().top, scrollTop: b.scrollTop, max: b.scrollHeight - b.clientHeight, room: [b.style.paddingTop, b.style.paddingBottom, list.style.paddingTop, list.style.paddingBottom].join('|') }
}, BOX)

/** His Acknowledge of `name`'s card: its key pressed, then the pointer where `rest` says, the frames read until the page rests. */
async function acknowledge(page: Page, card: Locator, rest: Locator | 'stay' | 'away'): Promise<void> {
  await card.getByTestId('org-thread-ack').click()
  if (rest === 'away') await page.mouse.move(4, 450, { steps: 4 })
  else if (rest !== 'stay') { const r = await boxOf(rest); await page.mouse.move(r.x + r.width / 2, r.y + Math.min(r.height / 2, 40), { steps: 4 }) }
}

/**
 * No two cards drawn over each other in any frame where he sees them (the box's view: a row that is
 * off it takes its new place at once, by design), their heights as they stood, and no card over the
 * grey box while it shows.
 */
function noOverlap(r: Rec, names: readonly string[], heights: Record<string, number>, view: { top: number; bottom: number }): void {
  // In the order they stood before his press (a glide keeps it).
  const first = r.frames[0]!.cards
  const order = names.filter((n) => typeof first[n] === 'number').sort((x, y) => first[x]! - first[y]!)
  const seen = (top: number, bottom: number) => ({ top: Math.max(top, view.top), bottom: Math.min(bottom, view.bottom) })
  const over = (a: { top: number; bottom: number }, b: { top: number; bottom: number }) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
  for (const f of r.frames) {
    const live = order.filter((n) => typeof f.cards[n] === 'number').map((n) => ({ n, ...seen(f.cards[n]!, f.cards[n]! + heights[n]!) })).filter((c) => c.bottom > c.top)
    for (let i = 1; i < live.length; i++) expect(over(live[i]!, live[i - 1]!), `${live[i]!.n} drawn over ${live[i - 1]!.n} at ${Math.round(f.at - r.t0)} ms`).toBeLessThanOrEqual(1)
    for (const g of f.ghosts) {
      if (g.opacity * (g.fill ?? 1) < 0.15) continue
      const gs = seen(g.top, g.bottom)
      for (const c of live) expect(over(c, gs), `${c.n} over the grey box at ${Math.round(f.at - r.t0)} ms`).toBeLessThanOrEqual(1)
    }
  }
}

/** The case's page, its cards shown, the box scrolled so `id` stands `above` px over its top: what each card's height is. */
async function setUp(page: Page, key: Key, id: string, above: number): Promise<{ n: NonNullable<ReturnType<typeof nodes.get>>; heights: Record<string, number>; tracks: Record<string, string>; view: { top: number; bottom: number } }> {
  const n = nodes.get(key)!
  await openRail(page, n.project)
  await showAll(page, n.order.map((x) => n.ids[x]!))
  // The cards drawn whole before anything is measured: a part of each card can come a moment later
  // (a Linux WebKit run measured every card 78 px shorter than it stood at his press).
  const sizes = () => page.evaluate((sels) => sels.map((s) => Math.round(document.querySelector(s)!.getBoundingClientRect().height)).join(','), n.order.map((x) => cardSel(n.ids[x]!)))
  let was = ''
  for (let i = 0, same = 0; i < 40 && same < 3; i++) { await framesDrawn(page, 15); const now = await sizes(); same = now === was ? same + 1 : 0; was = now }
  await scrollTo(page, n.ids[id]!, above)
  const heights: Record<string, number> = {}
  const tracks: Record<string, string> = {}
  for (const x of n.order) { heights[x] = (await boxOf(page.locator(cardSel(n.ids[x]!)))).height; tracks[x] = cardSel(n.ids[x]!) }
  const state = await boxState(page)
  console.log(`keeps reader ${key}`, JSON.stringify({ heights, ...state }))
  return { n, heights, tracks, view: { top: state.top, bottom: page.viewportSize()!.height } }
}

const topsOf = (r: Rec, name: string) => r.frames.map((f) => f.cards[name]).filter((x): x is number => typeof x === 'number')
const worst = (tops: number[], from: number) => tops.reduce((m, t) => (Math.abs(t - from) > Math.abs(m) ? t - from : m), 0)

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
  expect(Math.abs(worst(tops, y0)), 'the card under the pointer moved').toBeLessThan(1)
  // What stood above came down into its place by the gap the card left, from where it stood as the
  // scroll took the gap (his press may draw a row above it first: the keeper holds the reader then too).
  const last = r.frames.at(-1)!
  let took = 0
  r.frames.forEach((f, i) => { if (Math.abs(f.scrollTop - last.scrollTop) > 0.5) took = i })
  const fromUp = r.frames[took]!.cards.up5!
  console.log('keeps reader a above', JSON.stringify({ shift, scroll: [r.frames[0]!.scrollTop, r.frames[took]!.scrollTop, last.scrollTop], up5: [fromUp, last.cards.up5] }))
  expect(Math.abs(r.frames[took]!.scrollTop - last.scrollTop - shift), 'the scroll took the gap').toBeLessThan(1)
  expect(Math.abs(last.cards.up5! - fromUp - shift), 'the card above came down by the gap').toBeLessThan(1)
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
  expect(Math.abs(tops.at(-1)! - y0), 'the first card below ends where it was').toBeLessThan(1)
  expect(Math.abs(worst(tops, y0)), 'and never moved').toBeLessThan(1)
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
  await acknowledge(page, page.locator(cardSel(n.ids.first!)), reader)
  await framesDrawn(page, 60)
  await acknowledge(page, second, reader)
  await untilGone(page, 12_000)
  await afterRest(page)
  await framesDrawn(page, 60)
  const r = await stopFrames(page)
  const tops = topsOf(r, 'reader')
  // The rows above came down twice: no frame moves one of them by more than a glide's step.
  const up = topsOf(r, 'up5')
  const upSteps = up.slice(1).map((t, i) => Math.abs(t - up[i]!))
  console.log('keeps reader e', JSON.stringify({ frames: tops.length, worst: worst(tops, y0), end: tops.at(-1)! - y0, upBiggestStep: Math.max(0, ...upSteps) }))
  expect(Math.abs(tops.at(-1)! - y0), 'the card under the pointer ends where it began').toBeLessThan(1)
  expect(Math.abs(worst(tops, y0)), 'and never moved').toBeLessThan(1)
  expect(Math.max(0, ...upSteps), 'the rows above glide, never jump').toBeLessThan(heights.first! / 3)
  noOverlap(r, n.order, heights, view)
})
