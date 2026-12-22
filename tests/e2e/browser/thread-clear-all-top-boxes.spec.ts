/**
 * "Clear all" of the Threads list (experiment threads_ack_clear) on a long list of cards with several
 * unread boxes each, as a QA walk read a copy of real data on 2026-12-17: his Acknowledge on one box
 * (the card does not grey whole), then Clear all, each pressed by the mouse where the key stands, with
 * no scroll of the test's own between the presses but his wheel to the Clear all where the view is too
 * short to hold both keys (800 px). A greyed box offers no Clear all of its own and the
 * list's bar row holds none, so a card of one box he greyed whole first offers it (stay-label.tsx
 * CardStayTools), in his view beside the box. Read every frame for 4 s after each press: at the
 * Acknowledge the list's scroll stays where it was and no card in his view moves; at the Clear all the
 * box folds and the greyed card goes, and nothing moves by more than the room of what left: the scroll
 * and every card in his view stay within the box's and the greyed card's heights and gaps (the walk saw
 * the list jump 1,487 px after Clear all at 800 px, to the list's first card: the focus rule scrolled
 * to a card out of his view). Which side takes the room is the leave motion's rule (leave-motion-
 * parts.ts readsBelow). Invented garden data. Never production.
 */
import fs from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { PROD, openLead, preparePage } from './thread-leave-stay-helpers'
import { hx, noBarClear, scroller, threadsOf } from './thread-clear-all-top-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const WIDTHS = [1440, 800, 390] as const
/** One lead per width: each walk presses cards nobody pressed before. */
const PROJECT = (width: number) => `Garden weeding ${width} ${STAMP}`
const ON = [...PROD, 'threads_ack_clear']
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_pop_up: true, threads_one_card: true, threads_ack_stays: true }
const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
/**
 * Eighteen beds; two of every three with three unread replies (three boxes), the third with one. Each
 * answer runs to several lines, so a card of three boxes is taller than the list's view with its head
 * 60 px above it (633 px at 1440 x 775): with one reply field per card, at its end, three boxes of
 * two lines made a card of 659 px, 34 px short of that (2026-12-21).
 */
const IDS = Array.from({ length: 18 }, (_, i) => `th-${hx(0xd1a0 + i + 1)}`)
const bed = (id: string, i: number) => ({
  id, title: `Bed ${i + 1} ${STAMP}`, titled: true, state: 'answered', createdAt: at(200 - i), updatedAt: at(40 - i),
  messages: (i % 3 === 2 ? [0] : [0, 1, 2]).map((k) => ({ id: `tm-${hx(0xe000 + i * 4 + k)}`, at: at(60 - i - k * 3), text: `Is row ${k + 1} of bed ${i + 1} weeded?`, via: 'chat', readsNothing: true, answer: { text: `Yes: row ${k + 1} is weeded, the hoe run through twice and the weeds barrowed off. The path beside it is swept, the edging clipped back to the board and the stones picked out.`, at: at(59 - i - k * 3), part: true } })),
})

/** The card of one box he greys whole first, in the middle of the list: its Clear all is the one he presses. */
const ONE_BOX = IDS[8]!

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
  test(`${width} px, a long list scrolled part way: a box's Acknowledge, then a greyed card's Clear all: the Acknowledge moves nothing, the Clear all nothing past the room of what left`, async ({ page }) => {
    // At 390 px the page opens wide (its sidebar leads to the node), then narrows, as a phone's would.
    await preparePage(page, { width: width < 500 ? 1440 : width, height: 775, theme: 'light' }, ON, ['threads_sweep', 'threads_organize'])
    await openLead(page, PROJECT(width), IDS[0]!)
    if (width < 500) await page.setViewportSize({ width, height: 844 })
    await framesDrawn(page, 30)
    // First a card of one box, greyed whole by its Acknowledge: it offers Clear all.
    const oneCard = page.locator(`[data-testid="org-rail"] [data-testid="org-thread"][data-thread-id="${ONE_BOX}"]:not([data-copy])`)
    await oneCard.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await framesDrawn(page, 30)
    await oneCard.locator('[data-testid="org-thread-ack-all"], [data-testid="org-thread-ack"], [data-testid="org-thread-entry-ack"]').first().click()
    await expect(oneCard, 'the card of one box greys whole').toHaveAttribute('data-ack-stay', '', { timeout: 15_000 })
    const key = oneCard.getByTestId('thread-ack-stay-clear')
    await expect(key, 'the greyed card offers Clear all').toHaveCount(1, { timeout: 15_000 })
    // A box's own Acknowledge on a card with more boxes (only that box greys), its key whole in the
    // list's view below the bar row and not under a row drawn over it, with the greyed card's Clear all
    // whole in the view too, the list scrolled to find them, as he scrolls to them.
    // In a view too short to hold both (at 800 px the list's view is shorter than a box), the box's key
    // alone is found, and he turns the wheel to the greyed card's Clear all after his Acknowledge.
    let pick: { id: string; x: number; y: number; h: number; one: number } | null = null
    // Where the list stands with the greyed card in the middle of the view: a box found alone is the
    // nearest below it (the card after the greyed one), so both stand in his view once he wheels back.
    const centre = await scroller(page).evaluate((el) => Math.round(el.scrollTop))
    const from = Math.max(0, centre - 1_200)
    const steps = Array.from({ length: 40 }, (_, i) => from + i * 60)
    for (const both of [true, false]) for (const to of both ? steps : [...steps.filter((x) => x >= centre), ...steps.filter((x) => x < centre).reverse()]) {
      if (pick) break
      await scroller(page).evaluate((el, to) => { el.scrollTop = Math.min(to, el.scrollHeight - el.clientHeight) }, to)
      await framesDrawn(page, 20)
      pick = await page.evaluate(([grey, both]) => {
        const box = document.querySelector<HTMLElement>('[data-testid="org-rail"] .org-rail-body')!
        const v = box.getBoundingClientRect()
        const floor = box.querySelector<HTMLElement>('.thread-list-bar')?.getBoundingClientRect().bottom ?? v.top
        // Whole in the view below the bar row, and the pointer there lands on it (not on a sticky row drawn over it).
        const reach = (k: HTMLElement) => { const r = k.getBoundingClientRect(); return r.height > 0 && r.top > Math.max(v.top, floor) + 8 && r.bottom < v.bottom && k.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) }
        const greyCard = box.querySelector<HTMLElement>(`[data-testid="org-thread"][data-thread-id="${grey}"]:not([data-copy])`)
        const clear = greyCard?.querySelector<HTMLElement>('[data-testid="thread-ack-stay-clear"]')
        if (!greyCard || !clear || (both && !reach(clear))) return null
        for (const k of Array.from(box.querySelectorAll<HTMLElement>('[data-testid="org-thread-entry-ack"]'))) {
          const r = k.getBoundingClientRect()
          const card = k.closest<HTMLElement>('[data-testid="org-thread"]')!
          const b = (k.closest<HTMLElement>('[data-testid="org-thread-entry"]') ?? k).getBoundingClientRect()
          if (card !== greyCard && reach(k) && card.querySelectorAll('[data-testid="org-thread-entry-ack"]').length > 1) return { id: card.dataset.threadId!, x: r.left + r.width / 2, y: r.top + r.height / 2, h: Math.round(b.height), one: Math.round(greyCard.getBoundingClientRect().height) }
        }
        return null
      }, [ONE_BOX, both] as const)
    }
    expect(pick, 'a box\'s Acknowledge in his view (and the greyed card\'s Clear all, where the view holds both)').not.toBeNull()
    const card = page.locator(`[data-testid="org-rail"] [data-testid="org-thread"][data-thread-id="${pick!.id}"]:not([data-copy])`)
    await pressAt(page, pick!.x, pick!.y)
    const ack = await watched(page)
    console.log(`clear-all-top-boxes: ${width} px, a box's Acknowledge: ${JSON.stringify(ack)}`)
    await expect(card.locator('[data-ack-stay-box]'), 'the box greys').toHaveCount(1)
    await expect(card, 'the card does not grey whole').not.toHaveAttribute('data-ack-stay', '')
    // A greyed box offers Clear all in its own label, as every stay does (thread-box-clear.spec.ts), and the bar row holds none.
    await expect(card.locator('[data-ack-stay-box] [data-testid="thread-ack-stay-clear"]')).toHaveCount(1)
    await noBarClear(page)
    expect(ack.tracked, 'cards in his view were read').toBeGreaterThan(0)
    expect(ack.scrolls, 'the list\'s scroll at the Acknowledge, every change (px)').toHaveLength(1)
    expect(ack.moved, `the cards in his view at the Acknowledge (px, every frame for 4 s; worst: ${ack.who})`).toBeLessThanOrEqual(1)
    // The greyed card's Clear all, pressed where it stands in his view: out of it (a view too short for
    // both), he turns the wheel until the key is whole in the view below the bar row, nothing drawn over it.
    const inReach = () => key.evaluate((k) => {
      const box = k.closest<HTMLElement>('.org-rail-body')!
      const v = box.getBoundingClientRect(), r = k.getBoundingClientRect()
      const floor = Math.max(v.top, box.querySelector<HTMLElement>('.thread-list-bar')?.getBoundingClientRect().bottom ?? v.top)
      const whole = r.height > 0 && r.top > floor + 8 && r.bottom < v.bottom && k.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
      // The least turn of the wheel that brings it whole into the view: to just under the bar row, or to just above the view's bottom.
      return { whole, by: Math.round(r.top <= floor + 8 ? r.top - floor - 12 : r.bottom >= v.bottom ? r.bottom - v.bottom + 12 : 0) }
    })
    const view = (await scroller(page).boundingBox())!
    for (let i = 0, at = await inReach(); i < 12 && !at.whole && at.by !== 0; i++, at = await inReach()) {
      await page.mouse.move(view.x + view.width / 2, view.y + view.height / 2)
      await page.mouse.wheel(0, at.by)
      await framesDrawn(page, 20)
    }
    // The wheel has stopped: the list's scroll reads the same ten frames apart.
    const scrollNow = () => scroller(page).evaluate((el) => Math.round(el.scrollTop))
    await expect.poll(async () => { const was = await scrollNow(); await framesDrawn(page, 10); return (await scrollNow()) === was }, { timeout: 15_000, message: 'the list stands still before the press' }).toBe(true)
    expect((await inReach()).whole, 'the greyed card\'s Clear all is whole in his view, nothing drawn over it').toBe(true)
    // The card whose box he greyed is in his view at the press: its place is among those read as the box folds.
    expect(await card.evaluate((el) => { const v = el.closest<HTMLElement>('.org-rail-body')!.getBoundingClientRect(), r = el.getBoundingClientRect(); return r.bottom > v.top && r.top < v.bottom }), 'the card of the greyed box is in his view at the Clear all').toBe(true)
    const kb = (await key.boundingBox())!
    await pressAt(page, kb.x + kb.width / 2, kb.y + kb.height / 2)
    const clear = await watched(page)
    console.log(`clear-all-top-boxes: ${width} px, the greyed card's Clear all: ${JSON.stringify(clear)}`)
    await expect(card.locator('[data-ack-stay-box]'), 'the box lets go').toHaveCount(0, { timeout: 15_000 })
    await expect(oneCard, 'the greyed card lets go').toHaveCount(0, { timeout: 15_000 })
    // What left: the box and the greyed card, each with a gap.
    const room = pick!.h + pick!.one + 48
    expect(Math.max(...clear.scrolls.map((s) => Math.abs(s - clear.scrolls[0]!))), `the list's scroll at the Clear all, every change ${JSON.stringify(clear.scrolls)} (px; the box ${pick!.h} px, the greyed card ${pick!.one} px)`).toBeLessThanOrEqual(room)
    expect(clear.moved, `the cards in his view at the Clear all (px, every frame for 4 s; worst: ${clear.who}; the box ${pick!.h} px, the greyed card ${pick!.one} px)`).toBeLessThanOrEqual(room)
  })
}
