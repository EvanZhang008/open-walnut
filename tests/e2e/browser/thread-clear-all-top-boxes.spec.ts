/**
 * "Clear all" at the top of the Threads list (experiment threads_ack_clear) on a long list of cards
 * with several unread boxes each, as a QA walk read a copy of real data on 2026-12-17: his Acknowledge
 * on one box (the card does not grey whole) and then the bar's Clear all, each pressed by the mouse
 * where the key stands, with no scroll of the test's own. Read every frame for 4 s after each press:
 * at the Acknowledge the list's scroll stays where it was and no card in his view moves; at the Clear
 * all the box folds and nothing moves by more than its room: the scroll and every card in his view
 * stay within the box's height and gap (the walk saw the list jump 1,487 px after Clear all at 800
 * px, to the list's first card, and 1,600 to 1,750 px on invented data: the focus rule scrolled to a
 * card out of his view). Which side takes the box's room is the leave motion's rule (leave-motion-
 * parts.ts readsBelow): a box whole in view, the rows below rise; a box cut by the view's top (at 800
 * px the list's view is shorter than a box), the scroll takes it and what stood above comes down.
 * Invented garden data. Never production.
 */
import fs from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { PROD, openLead, preparePage } from './thread-leave-stay-helpers'
import { hx, scroller, threadsOf, topKey } from './thread-clear-all-top-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const WIDTHS = [1440, 800, 390] as const
/** One lead per width: each walk presses cards nobody pressed before. */
const PROJECT = (width: number) => `Garden weeding ${width} ${STAMP}`
const ON = [...PROD, 'threads_ack_clear']
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_pop_up: true, threads_one_card: true, threads_ack_stays: true }
const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
/** Eighteen beds; two of every three with three unread replies (three boxes), the third with one. */
const IDS = Array.from({ length: 18 }, (_, i) => `th-${hx(0xd1a0 + i + 1)}`)
const bed = (id: string, i: number) => ({
  id, title: `Bed ${i + 1} ${STAMP}`, titled: true, state: 'answered', createdAt: at(200 - i), updatedAt: at(40 - i),
  messages: (i % 3 === 2 ? [0] : [0, 1, 2]).map((k) => ({ id: `tm-${hx(0xe000 + i * 4 + k)}`, at: at(60 - i - k * 3), text: `Is row ${k + 1} of bed ${i + 1} weeded?`, via: 'chat', readsNothing: true, answer: { text: `Yes: row ${k + 1} is weeded, the hoe run through twice and the weeds barrowed off.`, at: at(59 - i - k * 3), part: true } })),
})

/** A short list: a card he folds to one line and a card of one box he greys whole. */
const FOLD = `Garden folded ${STAMP}`
const FOLD_BEDS = [[IDS[0]!, 0], [IDS[2]!, 2]] as const

const made: string[] = []
let releaseServer: RestoreServerFlags | undefined
test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  for (const width of WIDTHS) {
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Weed the beds ${width} ${STAMP}`, project: PROJECT(width), source: 'local' })).task.id)
    const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT(width) })).task.id
    made.push(lead)
    fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify({ version: 1, taskId: lead, threads: IDS.map(bed) }))
    await expect.poll(async () => (await threadsOf(request, lead)).length, { timeout: 30_000 }).toBe(IDS.length)
  }
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Fold the beds ${STAMP}`, project: FOLD, source: 'local' })).task.id)
  const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: FOLD })).task.id
  made.push(lead)
  fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify({ version: 1, taskId: lead, threads: FOLD_BEDS.map(([id, i]) => bed(id, i)) }))
  await expect.poll(async () => (await threadsOf(request, lead)).length, { timeout: 30_000 }).toBe(FOLD_BEDS.length)
})
test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

/** From now, every frame: the list's scroll, and how far each card in his view at the start strayed from its place in the window (px). */
async function watch(page: Page): Promise<void> {
  await page.evaluate(() => {
    const box = document.querySelector<HTMLElement>('[data-testid="org-rail"] .org-rail-body')!
    const view = box.getBoundingClientRect()
    const cards = () => Array.from(box.querySelectorAll<HTMLElement>('[data-testid="org-thread"]:not([data-copy])'))
    const tops = new Map(cards().filter((c) => { const r = c.getBoundingClientRect(); return r.height > 0 && r.bottom > view.top && r.top < view.bottom }).map((c) => [c.dataset.threadId!, c.getBoundingClientRect().top]))
    const w = window as unknown as { __mv: { moved: number; who: string; each: Record<string, number>; scrolls: number[]; tracked: number; stop: boolean } }
    w.__mv = { moved: 0, who: '', each: {}, scrolls: [Math.round(box.scrollTop)], tracked: tops.size, stop: false }
    const tick = () => {
      if (w.__mv.stop) return
      for (const c of cards()) {
        const t = tops.get(c.dataset.threadId!)
        if (t === undefined) continue
        const d = Math.round(Math.abs(c.getBoundingClientRect().top - t))
        if (d > (w.__mv.each[c.dataset.threadId!] ?? 0)) w.__mv.each[c.dataset.threadId!] = d
        if (d > w.__mv.moved) { w.__mv.moved = d; w.__mv.who = c.dataset.threadId! }
      }
      const s = Math.round(box.scrollTop)
      if (w.__mv.scrolls[w.__mv.scrolls.length - 1] !== s) w.__mv.scrolls.push(s)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}
const watched = (page: Page) => page.evaluate(() => { const w = window as unknown as { __mv: { moved: number; who: string; each: Record<string, number>; scrolls: number[]; tracked: number; stop: boolean } }; w.__mv.stop = true; return { moved: w.__mv.moved, who: w.__mv.who, each: w.__mv.each, scrolls: w.__mv.scrolls, tracked: w.__mv.tracked } })

/** A press by the mouse where the element's centre is now: no scroll of the test's own (a Playwright click or hover scrolls a key out of sight into view). */
async function pressAt(page: Page, x: number, y: number): Promise<void> {
  await page.mouse.move(x, y)
  await page.waitForTimeout(300)
  await watch(page)
  await page.mouse.down()
  await page.mouse.up()
  await page.waitForTimeout(4_000)
}

for (const width of WIDTHS) {
  test(`${width} px, a long list scrolled part way: a box's Acknowledge, then the bar's Clear all: the Acknowledge moves nothing, the Clear all nothing past the box's room`, async ({ page }) => {
    // At 390 px the page opens wide (its sidebar leads to the node), then narrows, as a phone's would.
    await preparePage(page, { width: width < 500 ? 1440 : width, height: 775, theme: 'light' }, ON, ['threads_sweep', 'threads_organize'])
    await openLead(page, PROJECT(width), IDS[0]!)
    if (width < 500) await page.setViewportSize({ width, height: 844 })
    await framesDrawn(page, 30)
    // A box's own Acknowledge on a card with more boxes (only that box greys), its key whole in the
    // list's view below the bar row and not under a row drawn over it, the list scrolled part way to
    // find one, as he scrolls to it.
    let pick: { id: string; x: number; y: number; h: number } | null = null
    for (let to = 900; to < 4_000 && !pick; to += 90) {
      await scroller(page).evaluate((el, to) => { el.scrollTop = Math.min(to, el.scrollHeight - el.clientHeight - 200) }, to)
      await framesDrawn(page, 20)
      pick = await page.evaluate(() => {
        const box = document.querySelector<HTMLElement>('[data-testid="org-rail"] .org-rail-body')!
        const v = box.getBoundingClientRect()
        for (const k of Array.from(box.querySelectorAll<HTMLElement>('[data-testid="org-thread-entry-ack"]'))) {
          const r = k.getBoundingClientRect()
          const card = k.closest<HTMLElement>('[data-testid="org-thread"]')!
          const b = (k.closest<HTMLElement>('[data-testid="org-thread-entry"]') ?? k).getBoundingClientRect()
          const floor = box.querySelector<HTMLElement>('.thread-list-bar')?.getBoundingClientRect().bottom ?? v.top
          const x = r.left + r.width / 2, y = r.top + r.height / 2
          // Whole in the view below the bar row, and the pointer there lands on it (not on a sticky row drawn over it).
          if (r.height > 0 && r.top > Math.max(v.top, floor) + 8 && r.bottom < v.bottom && k.contains(document.elementFromPoint(x, y)) && card.querySelectorAll('[data-testid="org-thread-entry-ack"]').length > 1) return { id: card.dataset.threadId!, x, y, h: Math.round(b.height) }
        }
        return null
      })
    }
    expect(pick, 'a box\'s Acknowledge in his view').not.toBeNull()
    const card = page.locator(`[data-testid="org-rail"] [data-testid="org-thread"][data-thread-id="${pick!.id}"]:not([data-copy])`)
    await pressAt(page, pick!.x, pick!.y)
    const ack = await watched(page)
    console.log(`clear-all-top-boxes: ${width} px, a box's Acknowledge: ${JSON.stringify(ack)}`)
    await expect(card.locator('[data-ack-stay-box]'), 'the box greys').toHaveCount(1)
    await expect(card, 'the card does not grey whole').not.toHaveAttribute('data-ack-stay', '')
    const key = topKey(page)
    await expect(key).toBeVisible({ timeout: 30_000 })
    // Whether the bar row is kept at the top of his view (read while its key stands).
    const barKept = await key.evaluate((el) => !!el.closest('[data-thread-list-bar]'))
    expect(ack.tracked, 'cards in his view were read').toBeGreaterThan(0)
    expect(ack.scrolls, 'the list\'s scroll at the Acknowledge, every change (px)').toHaveLength(1)
    expect(ack.moved, `the cards in his view at the Acknowledge (px, every frame for 4 s; worst: ${ack.who})`).toBeLessThanOrEqual(1)
    // The bar's Clear all, pressed where it stands. With the sweep's lines in it (threads_sweep, on with
    // Threads since 2026-12-20) the row may take more than its share of a short view and scroll away with
    // the cards: he scrolls up to it first, as he would.
    await key.scrollIntoViewIfNeeded()
    await framesDrawn(page, 20)
    const kb = (await key.boundingBox())!
    await pressAt(page, kb.x + kb.width / 2, kb.y + kb.height / 2)
    const clear = await watched(page)
    console.log(`clear-all-top-boxes: ${width} px, the bar's Clear all: ${JSON.stringify(clear)}`)
    await expect(card.locator('[data-ack-stay-box]'), 'the box lets go').toHaveCount(0, { timeout: 15_000 })
    await expect(key).toHaveCount(0)
    const room = pick!.h + 24
    expect(Math.max(...clear.scrolls.map((s) => Math.abs(s - clear.scrolls[0]!))), `the list's scroll at the Clear all, every change ${JSON.stringify(clear.scrolls)} (px; the box ${pick!.h} px)`).toBeLessThanOrEqual(room)
    expect(clear.moved, `the cards in his view at the Clear all (px, every frame for 4 s; worst: ${clear.who}; the box ${pick!.h} px)`).toBeLessThanOrEqual(room)

    // He reads the middle of a tall card, its head above his view and no other head in it, while the
    // card he greyed stands out of his view below. The Clear all lets that card go and nothing in his
    // view moves: the list is never scrolled away to a head out of it (the old focus rule took the
    // list's first card, 1,600 px up, when no head was whole in view).
    // Only where the bar row is kept at the top of his view: with the sweep's lines in it (threads_sweep
    // graduated 2026-12-20) it takes more than its share of the 800 px view and scrolls away with the
    // cards, so no bar key is in his view while he reads the middle of the list.
    if (!barKept) {
      console.log(`clear-all-top-boxes: ${width} px, the bar row is not kept at the top: no Clear all in his view mid-list`)
      return
    }
    const one = IDS.find((id, i) => i % 3 === 2 && i > 12)!
    const tall = IDS[3]!
    const oneCard = page.locator(`[data-testid="org-rail"] [data-testid="org-thread"][data-thread-id="${one}"]:not([data-copy])`)
    await oneCard.evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await framesDrawn(page, 30)
    await oneCard.locator('[data-testid="org-thread-ack-all"], [data-testid="org-thread-ack"], [data-testid="org-thread-entry-ack"]').first().click()
    await expect(oneCard, 'the card of one box greys whole').toHaveAttribute('data-ack-stay', '', { timeout: 15_000 })
    const inside = await scroller(page).evaluate((el, tall) => {
      const card = el.querySelector<HTMLElement>(`[data-testid="org-thread"][data-thread-id="${tall}"]:not([data-copy])`)!
      el.scrollTop += card.getBoundingClientRect().top - el.getBoundingClientRect().top + 60
      const v = el.getBoundingClientRect(), r = card.getBoundingClientRect()
      return { inside: r.top < v.top && r.bottom > v.bottom, top: Math.round(el.scrollTop) }
    }, tall)
    await framesDrawn(page, 30)
    expect(inside.inside, 'the tall card fills his view, its head above it').toBe(true)
    const k2 = (await key.boundingBox())!
    await pressAt(page, k2.x + k2.width / 2, k2.y + k2.height / 2)
    const left = await watched(page)
    await expect(oneCard).toHaveCount(0, { timeout: 15_000 })
    const focus = await page.evaluate(() => { const a = document.activeElement as HTMLElement | null; const box = document.querySelector<HTMLElement>('[data-testid="org-rail"] .org-rail-body')!.getBoundingClientRect(); const r = (a?.closest<HTMLElement>('[data-testid="org-thread"]') ?? a)?.getBoundingClientRect(); return { on: a?.dataset.testid ?? a?.tagName ?? null, inView: !!r && a !== document.body && r.bottom > box.top && r.top < box.bottom } })
    console.log(`clear-all-top-boxes: ${width} px, Clear all of a card out of his view while he reads a tall card: ${JSON.stringify(left)}; the focus on ${focus.on}, in view ${focus.inView}`)
    expect(left.scrolls, `the list's scroll at the Clear all, every change (px)`).toHaveLength(1)
    expect(left.moved, `the card he reads (px, every frame for 4 s)`).toBeLessThanOrEqual(1)
    if (focus.on === 'org-thread-head') expect(focus.inView, 'a head that took the focus is of a card in his view (the card he reads: its head may stand above the view)').toBe(true)
  })
}

test('a short list whose card left after the Clear all is folded to one line: its Show key takes the focus, never the page', async ({ page }) => {
  await preparePage(page, { width: 1440, height: 775, theme: 'light' }, ON, ['threads_sweep', 'threads_organize'])
  await openLead(page, FOLD, IDS[0]!)
  await framesDrawn(page, 30)
  const card = (id: string) => page.locator(`[data-testid="org-rail"] [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
  const [folded, greyed] = [card(IDS[0]!), card(IDS[2]!)]
  await folded.getByTestId('org-thread-close').click()
  await expect(folded.getByTestId('org-thread-show'), 'the card folds to one line').toBeVisible()
  await greyed.locator('[data-testid="org-thread-ack-all"], [data-testid="org-thread-ack"], [data-testid="org-thread-entry-ack"]').first().click()
  await expect(greyed, 'the card of one box greys whole').toHaveAttribute('data-ack-stay', '', { timeout: 15_000 })
  const kb = (await topKey(page).boundingBox())!
  await pressAt(page, kb.x + kb.width / 2, kb.y + kb.height / 2)
  await watched(page)
  await expect(greyed).toHaveCount(0, { timeout: 15_000 })
  const on = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset?.testid ?? document.activeElement?.tagName ?? null)
  console.log(`clear-all-top-boxes: the focus after the Clear all in a short list left with a folded card: ${on}`)
  expect(on, 'the folded card\'s Show key has the focus').toBe('org-thread-show')
})
