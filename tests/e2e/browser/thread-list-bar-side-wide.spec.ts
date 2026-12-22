/**
 * The Threads list's bar row (ThreadListBar.tsx) in a side bar a little wider than its default: its row
 * about 442 px, the count and a "2 decisions open" key at its left, List / Tree and Organize at its right.
 * A 2026-12-20 walk on a copy of real data, 1256 x 775, found the row changing height as a key came into
 * it and went, and the cards in his view moving with it. The row now holds no key that comes and goes
 * ("Clear all" stays on the greyed cards, stay-label.tsx), and its height depends on its width and its
 * lines alone (thread-list-bar.css; every wording at every width: thread-list-bar-one-height.spec.ts);
 * this walk holds the presses themselves.
 *
 * At 1440 x 775 with the side bar set to that width:
 *  1. the row is ONE line: its width inside its padding is at least the keys' threshold (KEYS_BESIDE,
 *     read from the style sheet), so the keys stand beside the count;
 *  2. an Acknowledge on a card in his view greys it: the row's height and every card in his view stay,
 *     every frame for 3 s, and no key comes into the row;
 *  3. that card's own Clear all, pressed with his pointer left resting on it, lets it go: the row's
 *     height stays, every frame for 3 s.
 * Made-up garden threads, seeded per run. Never production.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { PROD, cardSel, openLead, preparePage } from './thread-leave-stay-helpers'
import { asked as m, cardBase, cardBefore, holdSweepMoment, threadsOf } from './thread-sweep-helpers'
import { KEYS_BESIDE } from './thread-clear-all-top-helpers'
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

interface Held { moved: number; tracked: number; scroll: number[]; rowBefore: number; rowAfter: number; rowMost: number; rowLeast: number; changedAt: number | null; done: boolean }

/**
 * From now, for 3 s: how far the cards `ids` (all in his view when none) moved, the list's scroll, the
 * row's height through it, and when (ms from its start) `change` first stopped or started matching.
 */
const watch = (page: Page, change: string, ids: string[] = []) => page.evaluate(([rail, change, ids]) => {
  const body = document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!
  const v = body.getBoundingClientRect()
  const rowH = () => Math.round(body.querySelector<HTMLElement>('[data-testid="thread-list-bar"]')?.getBoundingClientRect().height ?? 0)
  const cards = () => Array.from(body.querySelectorAll<HTMLElement>('[data-testid="org-thread"]:not([data-copy])'))
  const picked = cards().filter((c) => ids.length ? ids.includes(c.dataset.threadId!) : (() => { const r = c.getBoundingClientRect(); return r.height > 0 && r.bottom > v.top && r.top < v.bottom })())
  const tops = new Map(picked.map((c) => [c.dataset.threadId!, c.getBoundingClientRect().top]))
  const w = window as unknown as { __mv: Held }
  w.__mv = { moved: 0, tracked: tops.size, scroll: [Math.round(body.scrollTop)], rowBefore: rowH(), rowAfter: rowH(), rowMost: rowH(), rowLeast: rowH(), changedAt: null, done: false }
  // When the change came inside the watch (ms from its start): the frames read cover it.
  const now = () => !!body.querySelector(change)
  const was = now()
  const t0 = performance.now()
  const until = t0 + 3000
  const tick = () => {
    if (w.__mv.changedAt === null && now() !== was) w.__mv.changedAt = Math.round(performance.now() - t0)
    for (const c of cards()) { const t = tops.get(c.dataset.threadId!); if (t !== undefined) w.__mv.moved = Math.max(w.__mv.moved, Math.round(Math.abs(c.getBoundingClientRect().top - t))) }
    const s = Math.round(body.scrollTop); if (w.__mv.scroll[w.__mv.scroll.length - 1] !== s) w.__mv.scroll.push(s)
    const h = rowH(); w.__mv.rowAfter = h; w.__mv.rowMost = Math.max(w.__mv.rowMost, h); w.__mv.rowLeast = Math.min(w.__mv.rowLeast, h)
    if (performance.now() < until) requestAnimationFrame(tick)
    else w.__mv.done = true
  }
  requestAnimationFrame(tick)
}, [RAIL, change, ids] as const)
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

test('a side bar a little wider than its default: one line, and the row and the cards in his view stay as a card greys and goes', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await preparePage(page, { width: 1440, height: 775, theme: 'light' }, ON)
  await page.addInitScript((pct) => { try { localStorage.setItem('open-walnut-org-rail-w-vp', pct) } catch { /* storage blocked */ } }, RAIL_PCT)
  const rail = await openLead(page, PROJECT, BIG)
  await expect(rail).toHaveAttribute('data-placement', 'side')
  const bar = page.locator(`${RAIL} [data-testid="thread-list-bar"]`)
  await expect(page.locator(`${RAIL} [data-testid="thread-sweep-decisions"]`), 'the row draws its decisions key').toBeVisible({ timeout: 30_000 })
  const keysLine = bar.getByTestId('thread-list-bar-keys')
  await expect(keysLine.getByTestId('org-threads-view-tree'), 'the row draws List / Tree').toBeVisible()
  const shape = await bar.evaluate((row) => { const cs = getComputedStyle(row); return { inner: Math.floor(row.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)), kept: row.hasAttribute('data-thread-list-bar'), h: Math.round(row.getBoundingClientRect().height) } })
  console.log(`[thread-list-bar-side-wide] the row: ${JSON.stringify({ ...shape, KEYS_BESIDE })}`)
  expect(shape.inner, 'the side bar\'s row is wider than its default, about 442 px (px inside)').toBeGreaterThanOrEqual(420)
  expect(shape.kept, 'the row is kept at the top of the list\'s view').toBe(true)
  fs.mkdirSync(OUT, { recursive: true })

  // 1. One line: a row this wide is at or above the keys' threshold, so the keys stand beside the count, sharing its line.
  expect(KEYS_BESIDE, 'the keys\' threshold is read from the style sheet').toBeGreaterThan(0)
  expect(shape.inner, `a row ${shape.inner} px wide inside is at least the keys' threshold (${KEYS_BESIDE} px)`).toBeGreaterThanOrEqual(KEYS_BESIDE)
  const count = (await bar.locator('[data-testid="thread-sweep-key"], [data-testid="thread-sweep-said"]').first().boundingBox())!
  const keys = (await keysLine.boundingBox())!
  const mid = count.y + count.height / 2
  expect(mid >= keys.y - 1 && mid <= keys.y + keys.height + 1, `the count (middle at ${mid}) stands beside the keys (${keys.y} to ${keys.y + keys.height}), on one line`).toBe(true)
  expect(keys.x >= count.x + count.width - 1, 'the keys stand at the count\'s right').toBe(true)

  // 2. A card in his view greyed by its Acknowledge: the row and the cards in his view stay, no key comes into the row.
  const id = PLAIN[0]!
  const card = page.locator(cardSel(id))
  const ack = card.locator('[data-testid="org-thread-entry-ack"], [data-testid="org-thread-ack-all"], [data-testid="org-thread-ack"]').filter({ visible: true }).first()
  await scrollToTop(page, `[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`, shape.h + 40)
  await frames(page, 10)
  await rail.screenshot({ path: `${OUT}/before-ack.png` })
  await watch(page, `[data-testid="org-thread"][data-thread-id="${id}"][data-ack-stay]:not([data-copy])`)
  await pressResting(page, ack)
  const greyedIn = await watched(page)
  console.log(`[thread-list-bar-side-wide] the Acknowledge, 3 s of frames: ${JSON.stringify(greyedIn)}`)
  await expect(card, 'the card is greyed in place').toHaveAttribute('data-ack-stay', '', { timeout: 15_000 })
  await rail.screenshot({ path: `${OUT}/greyed.png` })
  expect(greyedIn.changedAt, 'the card greyed while the frames were read (ms)').not.toBeNull()
  expect(greyedIn.tracked, 'cards in his view were read').toBeGreaterThan(0)
  check(greyedIn.moved, 'the cards in his view as the card greys (px, every frame for 3 s)').toBeLessThanOrEqual(1)
  check([greyedIn.rowLeast, greyedIn.rowMost], 'the row\'s height as the card greys (px, least and most)').toEqual([greyedIn.rowBefore, greyedIn.rowBefore])
  await expect(bar.locator('[data-testid="thread-list-clear"]'), 'no Clear all comes into the row').toHaveCount(0)

  // 3. The card's own Clear all lets it go (the cards after it glide up into its place): the row's height through it.
  const clear = card.getByTestId('thread-ack-stay-clear')
  await expect(clear, 'the greyed card offers its own Clear all').toBeVisible({ timeout: 15_000 })
  await clear.evaluate((el) => el.scrollIntoView({ block: 'nearest' }))
  await frames(page, 10)
  await watch(page, `[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
  await pressResting(page, clear)
  const gone = await watched(page)
  console.log(`[thread-list-bar-side-wide] the card's Clear all, 3 s of frames: ${JSON.stringify(gone)}`)
  await expect(page.locator(cardSel(id))).toHaveCount(0, { timeout: 15_000 })
  await rail.screenshot({ path: `${OUT}/gone.png` })
  expect(gone.changedAt, 'the card went while the frames were read (ms)').not.toBeNull()
  check([gone.rowLeast, gone.rowMost], 'the row\'s height as the card goes (px, least and most)').toEqual([gone.rowBefore, gone.rowBefore])
  // One height through the whole walk.
  check(gone.rowAfter, 'the row\'s height at the end, as at the start (px)').toBe(shape.h)
  expect(errors).toEqual([])
})
