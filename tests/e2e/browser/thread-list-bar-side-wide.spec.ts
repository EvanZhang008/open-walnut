/**
 * The Threads list's bar row (ThreadListBar.tsx) in a side bar a little wider than its default: its row
 * about 442 px, wide enough for one line of keys with their words (no tight keys), the count and a
 * "2 decisions open" key at its left. A 2026-12-20 walk on a copy of real data, 1256 x 775, found the row
 * 72 px tall, 95 px once Clear all came (the decisions key went under the count, the keys' column grew),
 * 72 again once it went, and the first card moving 32 px up in one frame as Clear all let a greyed box of
 * it go, his pointer resting on the key.
 *
 * At 1440 x 775 with the side bar set to that width:
 *  1. an Acknowledge on a card in his view brings Clear all into the row: the row's height and every
 *     card in his view stay, every frame for 3 s;
 *  2. a tall first card with its head under the row and one of its boxes in his view: his Acknowledge of
 *     that box, then Clear all pressed with his pointer left resting on it: the row's height and the
 *     card's top stay, every frame for 3 s, as the greyed box goes.
 * Made-up garden threads, seeded per run. Never production.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { PROD, cardSel, openLead, preparePage } from './thread-leave-stay-helpers'
import { asked as m, cardBase, cardBefore, holdSweepMoment, threadsOf } from './thread-sweep-helpers'
import { SWEEP_ID } from '../../../src/core/org/thread-sweep'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Garden side bar ${STAMP}`
const OUT = process.env.BAR_SIDE_OUT ?? 'test-results/thread-list-bar-side-wide'
const ON = [...PROD, SWEEP_ID, 'threads_cards_tree', 'threads_ack_clear', 'threads_organize']
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_pop_up: true, threads_feed_stable: true, threads_ack_stays: true, [SWEEP_ID]: true }
const RAIL = '[data-testid="org-rail"]'
/** For an A/B on a build without the fix: the first part's checks do not stop the walk, so the second part is read too. */
const check = process.env.BAR_SIDE_AB ? expect.soft : expect
/** The side bar's width as a share of the window (OrgNodeDetail.tsx railWidthKey, useResizablePanel): about 450 px at 1440. */
const RAIL_PCT = '32.5'
const BIG = 'th-00000000e7b0'
const PLAIN = [1, 2, 3, 4, 5, 6].map((n) => `th-00000000e7a${n}`)
const NEED = ['th-00000000e7f1', 'th-00000000e7f2']
const OLD = ['th-00000000e781', 'th-00000000e782']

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
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Garden beds ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  releaseServer = await holdServerFlags(request, home, SERVER_ON)
  releaseMoment = await holdSweepMoment(request, home)
  const long = (k: number) => Array.from({ length: 4 }, (_, j) => `Part ${k}, line ${j + 1}: the soil is turned, the seedlings are in and the netting is pegged down along the south edge.`).join('\n\n')
  const threads = [
    // The newest card, first in the list: four answers he has not read, each a box of its own.
    { ...cardBase(STAMP, BIG, 'Big bed', 'answered', 5), messages: [1, 2, 3, 4].map((k) => m(`tm-00000000e7b${k}`, 40 - k * 5, `How is bed part ${k}?`, { text: long(k), minAgo: 38 - k * 5 })) },
    ...PLAIN.map((id, i) => ({ ...cardBase(STAMP, id, `Seed tray ${i + 1}`, 'answered', 10 + i), messages: [m(`tm-${id.slice(3)}`, 13 + i, 'Is the tray sown?', { text: `Yes: seed tray ${i + 1} is sown, labelled and under glass on the south bench.`, minAgo: 10 + i })] })),
    ...OLD.map((id, i) => cardBefore(STAMP, id, `Old bed ${i + 1}`)),
    ...NEED.map((id, i) => ({ ...cardBase(STAMP, id, `Bed plan ${i + 1}`, 'needs', 40 + i), reply: `Bed plan ${i + 1}: which crop goes in?`, replyAt: new Date(Date.now() - (42 + i) * 60_000).toISOString(), options: [{ id: 'o-rocket', label: 'Rocket, sown now', recommended: true }, { id: 'o-lettuce', label: 'Lettuce under glass' }], messages: [m(`tm-${id.slice(3)}`, 46 + i, 'Plan the bed.')] })),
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

const frames = (page: Page, n: number) => page.evaluate((n) => new Promise<void>((done) => { let k = 0; const f = () => (++k >= n ? done() : requestAnimationFrame(f)); requestAnimationFrame(f) }), n)

interface Held { moved: number; tracked: number; scroll: number[]; rowBefore: number; rowAfter: number; rowMost: number; rowLeast: number; keyAt: number | null; done: boolean }

/** From now, for 3 s: how far the cards `ids` (all in his view when none) moved, the list's scroll, and the row's height through it. */
const watch = (page: Page, ids: string[] = []) => page.evaluate(([rail, ids]) => {
  const body = document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!
  const v = body.getBoundingClientRect()
  const rowH = () => Math.round(body.querySelector<HTMLElement>('[data-testid="thread-list-bar"]')?.getBoundingClientRect().height ?? 0)
  const cards = () => Array.from(body.querySelectorAll<HTMLElement>('[data-testid="org-thread"]:not([data-copy])'))
  const picked = cards().filter((c) => ids.length ? ids.includes(c.dataset.threadId!) : (() => { const r = c.getBoundingClientRect(); return r.height > 0 && r.bottom > v.top && r.top < v.bottom })())
  const tops = new Map(picked.map((c) => [c.dataset.threadId!, c.getBoundingClientRect().top]))
  const w = window as unknown as { __mv: Held }
  w.__mv = { moved: 0, tracked: tops.size, scroll: [Math.round(body.scrollTop)], rowBefore: rowH(), rowAfter: rowH(), rowMost: rowH(), rowLeast: rowH(), keyAt: null, done: false }
  // When Clear all came or went inside the watch (ms from its start): the frames read cover that change.
  const keyNow = () => !!body.querySelector('[data-testid="thread-list-clear"]')
  const keyWas = keyNow()
  const t0 = performance.now()
  const until = t0 + 3000
  const tick = () => {
    if (w.__mv.keyAt === null && keyNow() !== keyWas) w.__mv.keyAt = Math.round(performance.now() - t0)
    for (const c of cards()) { const t = tops.get(c.dataset.threadId!); if (t !== undefined) w.__mv.moved = Math.max(w.__mv.moved, Math.round(Math.abs(c.getBoundingClientRect().top - t))) }
    const s = Math.round(body.scrollTop); if (w.__mv.scroll[w.__mv.scroll.length - 1] !== s) w.__mv.scroll.push(s)
    const h = rowH(); w.__mv.rowAfter = h; w.__mv.rowMost = Math.max(w.__mv.rowMost, h); w.__mv.rowLeast = Math.min(w.__mv.rowLeast, h)
    if (performance.now() < until) requestAnimationFrame(tick)
    else w.__mv.done = true
  }
  requestAnimationFrame(tick)
}, [RAIL, ids] as const)
const watched = async (page: Page): Promise<Held> => { await page.waitForFunction(() => (window as unknown as { __mv?: { done?: boolean } }).__mv?.done === true); return page.evaluate(() => (window as unknown as { __mv: Held }).__mv) }

/** Press `key` with the pointer moved onto it first and left resting there: nothing over it. */
async function pressResting(page: Page, key: ReturnType<Page['locator']>): Promise<void> {
  const b = (await key.boundingBox())!
  const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
  await page.mouse.move(at.x, at.y)
  expect(await key.evaluate((el, p) => { const hit = document.elementFromPoint(p.x, p.y); return hit === el || el.contains(hit) }, at), 'his pointer is on the key he presses').toBe(true)
  await page.mouse.down(); await page.mouse.up()
}

/** The list's own scroll set so `el`'s top is `px` below the view's top. */
const scrollToTop = (page: Page, sel: string, px: number) => page.evaluate(([rail, sel, px]) => { const body = document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!; const el = body.querySelector<HTMLElement>(sel as string)!; body.scrollTop += Math.round(el.getBoundingClientRect().top - body.getBoundingClientRect().top - (px as number)) }, [RAIL, sel, px] as const)

test('a side bar a little wider than its default: Clear all comes and goes, the row and the cards in his view stay', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await preparePage(page, { width: 1440, height: 775, theme: 'light' }, ON)
  await page.addInitScript((pct) => { try { localStorage.setItem('open-walnut-org-rail-w-vp', pct) } catch { /* storage blocked */ } }, RAIL_PCT)
  const rail = await openLead(page, PROJECT, BIG)
  await expect(rail).toHaveAttribute('data-placement', 'side')
  const bar = page.locator(`${RAIL} [data-testid="thread-list-bar"]`)
  await expect(page.locator(`${RAIL} [data-testid="thread-sweep-decisions"]`), 'the row draws its decisions key').toBeVisible({ timeout: 30_000 })
  const shape = await bar.evaluate((row) => { const cs = getComputedStyle(row); return { inner: Math.floor(row.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)), fit: row.getAttribute('data-fit'), kept: row.hasAttribute('data-thread-list-bar'), h: Math.round(row.getBoundingClientRect().height) } })
  console.log(`[thread-list-bar-side-wide] the row: ${JSON.stringify(shape)}`)
  expect(shape.fit, 'a row of about 442 px draws its keys with their words, on one line').toBeNull()
  expect(shape.inner, 'the row is wider than the tight keys\' limit (px)').toBeGreaterThanOrEqual(420)
  expect(shape.kept, 'the row is kept at the top of the list\'s view').toBe(true)
  fs.mkdirSync(OUT, { recursive: true })

  // 1. A card in his view greyed by its Acknowledge: Clear all comes into the row.
  const card = page.locator(cardSel(PLAIN[0]!))
  const ack = card.locator('[data-testid="org-thread-entry-ack"], [data-testid="org-thread-ack-all"], [data-testid="org-thread-ack"]').filter({ visible: true }).first()
  await scrollToTop(page, `[data-testid="org-thread"][data-thread-id="${PLAIN[0]}"]:not([data-copy])`, shape.h + 40)
  await frames(page, 10)
  await rail.screenshot({ path: `${OUT}/before-key.png` })
  await watch(page)
  await pressResting(page, ack)
  const keyIn = await watched(page)
  console.log(`[thread-list-bar-side-wide] the Acknowledge, 3 s of frames: ${JSON.stringify(keyIn)}`)
  await expect(page.locator(`${RAIL} [data-testid="thread-list-clear"]`), 'Clear all comes into the row').toHaveCount(1, { timeout: 15_000 })
  await rail.screenshot({ path: `${OUT}/with-key.png` })
  expect(keyIn.keyAt, 'Clear all came while the frames were read (ms)').not.toBeNull()
  expect(keyIn.tracked, 'cards in his view were read').toBeGreaterThan(0)
  check(keyIn.moved, 'the cards in his view as Clear all comes (px, every frame for 3 s)').toBeLessThanOrEqual(1)
  check([keyIn.rowLeast, keyIn.rowMost], 'the row\'s height through its coming (px, least and most)').toEqual([keyIn.rowBefore, keyIn.rowBefore])
  // Clear all lets the card go (the cards after it glide up into its place): the row's height through it.
  await watch(page)
  await pressResting(page, page.locator(`${RAIL} [data-testid="thread-list-clear"]`))
  const keyOut = await watched(page)
  console.log(`[thread-list-bar-side-wide] Clear all, 3 s of frames: ${JSON.stringify(keyOut)}`)
  await expect(page.locator(cardSel(PLAIN[0]!))).toHaveCount(0, { timeout: 15_000 })
  await expect(page.locator(`${RAIL} [data-testid="thread-list-clear"]`)).toHaveCount(0)
  expect(keyOut.keyAt, 'Clear all went while the frames were read (ms)').not.toBeNull()
  check([keyOut.rowLeast, keyOut.rowMost], 'the row\'s height through its going (px, least and most)').toEqual([keyOut.rowBefore, keyOut.rowBefore])

  // 2. The tall first card, its head under the row, its first box in his view: his Acknowledge of that box,
  // then Clear all with his pointer left on it. The card's top stays as its greyed box goes.
  await page.mouse.move(5, 5)
  const big = page.locator(cardSel(BIG))
  const boxAck = big.locator('[data-testid="org-thread-entry-ack"]').filter({ visible: true }).first()
  await scrollToTop(page, `[data-testid="org-thread"][data-thread-id="${BIG}"]:not([data-copy])`, -40)
  await frames(page, 10)
  const at = await boxAck.evaluate((el) => { const v = el.closest<HTMLElement>('.org-rail-body')!.getBoundingClientRect(), r = el.getBoundingClientRect(); return { top: Math.round(r.top - v.top), inView: r.top >= v.top && r.bottom <= v.bottom } })
  console.log(`[thread-list-bar-side-wide] the box's Acknowledge: ${JSON.stringify(at)}`)
  expect(at.inView, 'the box\'s Acknowledge he presses is in his view').toBe(true)
  await pressResting(page, boxAck)
  await expect(big.locator('[data-ack-stay-box]'), 'the box is greyed in place').toHaveCount(1, { timeout: 15_000 })
  const clear = page.locator(`${RAIL} [data-testid="thread-list-clear"]`)
  await expect(clear).toHaveCount(1, { timeout: 15_000 })
  await frames(page, 10)
  await rail.screenshot({ path: `${OUT}/box-with-key.png` })
  await watch(page, [BIG])
  await pressResting(page, clear)
  const boxOut = await watched(page)
  console.log(`[thread-list-bar-side-wide] Clear all on the box, his pointer resting, 3 s of frames: ${JSON.stringify(boxOut)}`)
  await expect(big.locator('[data-ack-stay-box]')).toHaveCount(0, { timeout: 15_000 })
  await rail.screenshot({ path: `${OUT}/box-gone.png` })
  expect(boxOut.keyAt, 'Clear all went while the frames were read (ms)').not.toBeNull()
  expect(boxOut.tracked, 'the tall card was read').toBe(1)
  expect(boxOut.moved, 'the tall card\'s top as its greyed box goes, his pointer on the bar (px, every frame for 3 s)').toBeLessThanOrEqual(1)
  expect([boxOut.rowLeast, boxOut.rowMost], 'the row\'s height through it (px, least and most)').toEqual([boxOut.rowBefore, boxOut.rowBefore])
  // One height through the whole walk: with Clear all's room kept, the decisions key keeps its line under
  // the count whether the key is there or not (the count's line holds both only in a wider row).
  check(boxOut.rowAfter, 'the row\'s height at the end, as at the start (px)').toBe(shape.h)
  expect(errors).toEqual([])
})
