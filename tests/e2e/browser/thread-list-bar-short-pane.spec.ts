/**
 * The Threads list's bar row (ThreadListBar.tsx: the sweep's count and its older cards' line, List /
 * Tree, Clear all, Organize) in a short pane. A 2026-12-19 walk at 390 x 844 found the row, kept at
 * the top of the Org side bar stacked above the chat, taking 120 to 140 px of a 385 px pane: the
 * cards had about 60 % of it. The row is kept at the top only while it takes no more than its share
 * of the list's view (thread-list-bar-model.ts barKeptAtTop); else it is the list's first row and
 * scrolls away with the cards.
 *
 * At 1440 x 900 (the side bar beside the chat), then narrowed to 800 x 900 and to 390 x 844 (the
 * pane above the chat), each:
 *  1. at the list's top every part of the row is in his view: the count, the older cards' line,
 *     List / Tree, Organize;
 *  2. the row is kept at the top exactly when it takes no more than its share of the view; scrolled
 *     down, a row not kept is out of the view and the cards have all of it, a kept one stays at the top;
 *  3. at 390, an Acknowledge brings Clear all into the row and moves no card in his view, every frame
 *     for 3 s (the key widens the row's keys, so its count's lines may wrap and the row grow: the
 *     list's scroll takes that, above his view); the key lets the card go.
 * Made-up garden threads, seeded per run. Never production.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { PROD, cardSel, openLead, preparePage, type View } from './thread-leave-stay-helpers'
import { asked as m, cardBase, cardBefore, holdSweepMoment, threadsOf } from './thread-sweep-helpers'
import { SWEEP_ID } from '../../../src/core/org/thread-sweep'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Garden short pane ${STAMP}`
const OUT = process.env.BAR_SHORT_OUT ?? 'test-results/thread-list-bar-short-pane'
const WIDE: View = { width: 1440, height: 900, theme: 'light' }
const ON = [...PROD, SWEEP_ID, 'threads_cards_tree', 'threads_ack_clear', 'threads_organize']
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_pop_up: true, threads_feed_stable: true, threads_ack_stays: true, [SWEEP_ID]: true }
const PLAIN = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `th-00000000d7a${n}`)
const OLD = ['th-00000000d781', 'th-00000000d782']
const RAIL = '[data-testid="org-rail"]'
/** thread-list-bar-model.ts BAR_KEPT_SHARE (its module draws in the app's styles, which the test runner cannot load). */
const BAR_KEPT_SHARE = 0.25
/** For the before pictures of a build without the rule: its checks of the rule do not stop the walk. */
const check = process.env.BAR_SHORT_SHOTS_ONLY ? expect.soft : expect

const made: string[] = []
const lead = { task: '' }
let home = ''
let releaseServer: RestoreServerFlags | undefined
let releaseMoment: ((later: APIRequestContext) => Promise<void>) | undefined

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  home = (await discoverBrowserFixture(TEST_PORT)).walnutHome
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Garden rows ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  releaseServer = await holdServerFlags(request, home, SERVER_ON)
  releaseMoment = await holdSweepMoment(request, home)
  const threads = [
    ...PLAIN.map((id, i) => ({ ...cardBase(STAMP, id, `Seed tray ${i + 1}`, 'answered', 10 + i), messages: [m(`tm-${id.slice(3)}`, 13 + i, 'Is the tray sown?', { text: `Yes: seed tray ${i + 1} is sown, labelled and under glass on the south bench.`, minAgo: 10 + i })] })),
    // Unread from before the sweep's switch came on: the row's older cards' line.
    cardBefore(STAMP, OLD[0]!, 'The old water butt'),
    cardBefore(STAMP, OLD[1]!, 'The shed gutter'),
  ]
  fs.mkdirSync(`${home}/org/threads`, { recursive: true })
  fs.writeFileSync(`${home}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
  await expect.poll(async () => (await threadsOf(request, lead.task)).length, { timeout: 30_000 }).toBe(threads.length)
})

test.afterAll(async ({ request }) => {
  await releaseMoment?.(request)
  await releaseServer?.(request)
  if (home && lead.task) fs.rmSync(`${home}/org/threads/${lead.task}.json`, { force: true })
  for (const id of made) await removeTask(request, id)
})

interface Read {
  view: number
  row: number
  kept: boolean
  /** The row's top and bottom against the view's top (px). */
  rowTop: number
  rowBottom: number
  /** Each part of the row: whole in the view. */
  parts: Record<string, boolean>
}

const read = (page: Page): Promise<Read> => page.evaluate((rail) => {
  const body = document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!
  const row = body.querySelector<HTMLElement>('[data-testid="thread-list-bar"]')!
  const v = body.getBoundingClientRect(), r = row.getBoundingClientRect()
  const whole = (sel: string) => { const el = row.querySelector<HTMLElement>(sel); if (!el) return false; const b = el.getBoundingClientRect(); return b.height > 0 && b.top >= v.top - 0.5 && b.bottom <= v.bottom + 0.5 }
  return {
    view: body.clientHeight, row: Math.round(r.height), kept: row.hasAttribute('data-thread-list-bar'),
    rowTop: Math.round(r.top - v.top), rowBottom: Math.round(r.bottom - v.top),
    parts: { count: whole('[data-testid="thread-sweep-key"]'), older: whole('[data-testid="thread-sweep-older"]'), list: whole('[data-testid="org-threads-view-list"]'), tree: whole('[data-testid="org-threads-view-tree"]'), organize: whole('[data-testid="thread-organize-key"]') },
  }
}, RAIL)

const scrollTo = (page: Page, top: number) => page.evaluate(([rail, top]) => { document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!.scrollTop = top as number }, [RAIL, top] as const)
const frames = (page: Page, n: number) => page.evaluate((n) => new Promise<void>((done) => { let k = 0; const f = () => (++k >= n ? done() : requestAnimationFrame(f)); requestAnimationFrame(f) }), n)

async function shot(page: Page, name: string): Promise<void> {
  fs.mkdirSync(OUT, { recursive: true })
  await page.getByTestId('org-detail').screenshot({ path: `${OUT}/${name}.png` })
}

/** The row at this window size: whole at the list's top, kept at the top only within its share, and out of the way when not. */
async function rowHolds(page: Page, name: string): Promise<Read> {
  await expect(page.locator(cardSel(PLAIN[0]!))).toBeVisible({ timeout: 30_000 })
  await expect(page.locator(`${RAIL} [data-testid="thread-sweep-older"]`)).toBeVisible({ timeout: 30_000 })
  await scrollTo(page, 0)
  // The new size has reached the layout: two reads a few frames apart agree.
  await expect.poll(async () => { const a = await read(page); await frames(page, 3); const b = await read(page); return a.view === b.view && a.row === b.row && a.kept === b.kept ? 'rests' : 'moves' }, { timeout: 10_000 }).toBe('rests')
  const top = await read(page)
  await shot(page, `${name}-top`)
  await scrollTo(page, 320)
  await frames(page, 5)
  const down = await read(page)
  await shot(page, `${name}-scrolled`)
  console.log(`[thread-list-bar-short-pane] ${name}: at the top ${JSON.stringify(top)}; scrolled 320 px ${JSON.stringify(down)}`)
  for (const [part, whole] of Object.entries(top.parts)) expect(whole, `at the list's top the row's ${part} is whole in his view`).toBe(true)
  check(top.kept, `the row is kept at the top exactly when it takes at most ${BAR_KEPT_SHARE} of the view (row ${top.row} of ${top.view})`).toBe(top.row <= top.view * BAR_KEPT_SHARE)
  if (top.kept) check(Math.abs(down.rowTop), 'scrolled down, a kept row stays at the view\'s top (px from it)').toBeLessThanOrEqual(1)
  else check(down.rowBottom, 'scrolled down, a row not kept is out of his view: the cards have all of it').toBeLessThanOrEqual(0)
  await scrollTo(page, 0)
  return top
}

test('a short pane: the bar row scrolls away with the cards; beside the chat it is kept at the top; every part is there at the list\'s top', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await preparePage(page, WIDE, ON)
  const rail = await openLead(page, PROJECT, PLAIN[0]!)
  await expect(rail).toHaveAttribute('data-placement', 'side')
  const wide = await rowHolds(page, 'wide-1440')
  expect(wide.kept, 'beside the chat at 1440 the row is kept at the top, as before').toBe(true)

  await page.setViewportSize({ width: 800, height: 900 })
  await expect(rail).toHaveAttribute('data-placement', 'top')
  await rowHolds(page, 'narrowed-800')

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(rail).toHaveAttribute('data-placement', 'top')
  const phone = await rowHolds(page, 'narrowed-390')
  check(phone.kept, 'in the pane above the chat at 390 the row takes more than its share: it scrolls away').toBe(false)

  // An Acknowledge at 390 brings Clear all into the row: no card in his view moves, every frame for 3 s.
  const pressed = PLAIN[1]!
  const card = page.locator(cardSel(pressed))
  await card.evaluate((el) => el.scrollIntoView({ block: 'nearest' }))
  await frames(page, 10)
  const ack = card.locator('[data-testid="org-thread-ack-all"], [data-testid="org-thread-ack"], [data-testid="org-thread-entry-ack"]').filter({ visible: true }).first()
  const box = (await ack.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.waitForTimeout(300)
  await page.evaluate((rail) => {
    const body = document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!
    const v = body.getBoundingClientRect()
    const cards = () => Array.from(body.querySelectorAll<HTMLElement>('[data-testid="org-thread"]:not([data-copy])'))
    const tops = new Map(cards().filter((c) => { const r = c.getBoundingClientRect(); return r.height > 0 && r.bottom > v.top && r.top < v.bottom }).map((c) => [c.dataset.threadId!, c.getBoundingClientRect().top]))
    const w = window as unknown as { __mv: { moved: number; tracked: number; scroll: number[]; done: boolean } }
    w.__mv = { moved: 0, tracked: tops.size, scroll: [Math.round(body.scrollTop)], done: false }
    const until = performance.now() + 3000
    const tick = () => {
      for (const c of cards()) { const t = tops.get(c.dataset.threadId!); if (t !== undefined) w.__mv.moved = Math.max(w.__mv.moved, Math.round(Math.abs(c.getBoundingClientRect().top - t))) }
      const s = Math.round(body.scrollTop); if (w.__mv.scroll[w.__mv.scroll.length - 1] !== s) w.__mv.scroll.push(s)
      if (performance.now() < until) requestAnimationFrame(tick)
      else w.__mv.done = true
    }
    requestAnimationFrame(tick)
  }, RAIL)
  await page.mouse.down(); await page.mouse.up()
  // The watch above ends by itself after its 3 s of frames: wait for that end, not a fixed time.
  await page.waitForFunction(() => (window as unknown as { __mv?: { done?: boolean } }).__mv?.done === true)
  const mv = await page.evaluate(() => (window as unknown as { __mv: { moved: number; tracked: number; scroll: number[] } }).__mv)
  console.log(`[thread-list-bar-short-pane] 390: the Acknowledge, 3 s of frames: ${JSON.stringify(mv)}`)
  await expect(page.locator(`${RAIL} [data-testid="thread-list-clear"]`), 'Clear all comes into the row').toHaveCount(1, { timeout: 15_000 })
  expect(mv.tracked, 'cards in his view were read').toBeGreaterThan(0)
  expect(mv.moved, 'the cards in his view at the Acknowledge (px, every frame for 3 s)').toBeLessThanOrEqual(1)
  // The row at the list's top holds the key: one press lets the card go.
  await scrollTo(page, 0)
  await frames(page, 5)
  await shot(page, 'narrowed-390-key')
  await page.locator(`${RAIL} [data-testid="thread-list-clear"]`).click()
  await expect(card).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator(`${RAIL} [data-testid="thread-list-clear"]`)).toHaveCount(0)
  expect(errors).toEqual([])
})
