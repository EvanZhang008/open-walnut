/**
 * "Clear all" on a card cut by the top edge of the Threads list (experiments threads_ack_stays,
 * threads_ack_clear and threads_sweep, on a formal card: threads_conversation_status). Invented garden
 * data: one long list whose first card is taller than the list's view and holds five unread replies.
 * First he acknowledges a card of one reply further down (BED: it greys whole and offers Clear all,
 * stay-label.tsx CardStayTools). He scrolls by the wheel until the tall card's first unread box starts
 * just under the bar row kept at the list's top, where that row stands in the page (its height
 * follows the pane's width: thread-list-bar.css), so the card's top is cut from his view by 40 px or
 * more: by the list's top edge, or by the bar row over it. He presses that box's Acknowledge (the box
 * greys where it is, the card stays), then Clear all. A greyed box offers no Clear all of its own and
 * the bar row holds none, so the key he presses is BED's, out of his view below: by the keys, the
 * focus put on it without a scroll and Enter. The greyed box goes behind the card's Earlier line, a
 * row drawn where the boxes start: the card gets shorter by the box in the commit of his press and
 * taller by that line in a second layout step of the same frame (the line is a child's own render).
 *
 * The message he reads past the cleared one stays where it was on every painted frame, and the list's
 * scroll takes the cleared one's room in one step (keep-past-clear.ts; 2026-12-23: a fold above him took
 * the message in his view 2200 px up). Till then the card's top stayed and that message rose. On a real list
 * at 1256 x 775 (2026-12-21) the scroll keeper read the second step as news and held another part:
 * what he read moved by the Earlier line's height (web/src/hooks/scroll-anchor-changes.ts watchHisAct,
 * useScrollAnchor.ts). Read on every frame for at least 3 s after the press, in the frame's own callback and
 * again in a task after it: a read in the callback sees the layout before that frame's resize
 * observers ran, the read after it what the frame painted. His Acknowledge by the mouse and by the
 * keys, at the Org rail's width (its list pane 442 px wide beside the chat) and at a phone's (its
 * Threads opened full screen), with the app's motion off (WALKS).
 */
import fs from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { PROD, RAIL, cardSel, openLead, preparePage } from './thread-leave-stay-helpers'
import { acknowledge, cardClear, hx, noBarClear, scroller, threadsOf } from './thread-clear-all-top-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const ON = [...PROD, 'threads_ack_clear', 'threads_sweep', 'threads_conversation_status']
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_pop_up: true, threads_one_card: true, threads_ack_stays: true, threads_sweep: true }
const SHAPES = [
  { name: 'the Org rail at 1256 x 775', width: 1256, height: 775 },
  { name: 'a phone at 390 x 844', width: 390, height: 844 },
] as const
const WAYS = ['mouse', 'keys'] as const
type Way = (typeof WAYS)[number]
/**
 * The app's motion (web/src/utils/motion.ts). `off`, as in every browser under automation and as the
 * real list was read: the cleared box goes in the commit of his press and the Earlier line comes in a
 * second step of that frame, the shape that moved the card. `full`, as a person's browser has it: the
 * box fades where it is and leaves the flow about 250 ms later, the Earlier line with it, in one step.
 */
const MOTIONS = ['off', 'full'] as const
type Motion = (typeof MOTIONS)[number]
/**
 * The walks: each width, his Acknowledge by the mouse and by the keys, with the motion off. Clear all
 * is pressed by the keys in every walk (its key stands out of his view).
 */
const WALKS = SHAPES.flatMap((shape) => WAYS.flatMap((way) => MOTIONS.filter((motion) => motion === 'off').map((motion) => ({ shape, way, motion }))))
/** One lead per walk: each presses a card nobody pressed before. */
const PROJECT = (width: number, way: Way, motion: Motion) => `Garden orchard ${width} ${way} ${motion} ${STAMP}`
const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()

/** How long the card's place is read after the press on Clear all, at least: 3 s, and FRAMES_READ painted frames. */
const WATCH_MS = 3_000
/**
 * The fewest painted frames the card's place is judged by. A count the page draws, never a rate: WebKit
 * on a loaded host drew 4 frames in 3 s while the box faded at 390 px (2026-12-21).
 */
const FRAMES_READ = 11
/**
 * Where the card stands at his presses (px): its first box `underBar` under the bar row as that row is
 * measured in the page (never a height written here: the row is taller in a narrower pane), which
 * leaves `least` or more of the card's top out of his view, above the bar row's bottom edge.
 */
const CUT = { least: 40, underBar: 4 } as const

/** The tall card: five unread replies, each a box of several lines. */
const TALL = `th-${hx(0xc0a0)}`
const ROWS = ['the plums', 'the pears', 'the quinces', 'the damsons', 'the medlars'] as const
const tall = () => ({
  id: TALL, title: `Orchard rounds before the first frost: the plums, the pears, the quinces, the damsons and the medlars along the north wall, by the old well and the bee hives ${STAMP}`, titled: true, state: 'answered', createdAt: at(300), updatedAt: at(1),
  messages: ROWS.map((row, k) => ({
    id: `tm-${hx(0xc100 + k)}`, at: at(40 - k * 5), text: `Are ${row} pruned and tied in?`, via: 'chat', readsNothing: true,
    answer: { text: `Yes: ${row} are pruned back to four buds, the crossing wood sawn out and stacked by the gate. The ties are let out a finger and the stakes knocked firm, and the grease bands are on.`, at: at(39 - k * 5), part: true },
  })),
})
/** Twelve more beds under it, a long list: two of every three with three unread replies, the third with one. */
const IDS = Array.from({ length: 12 }, (_, i) => `th-${hx(0xc200 + i + 1)}`)
/** The bed of one reply he acknowledges first: greyed whole, it offers the Clear all he presses. */
const BED = IDS[2]!
const bed = (id: string, i: number) => ({
  id, title: `Bed ${i + 1} ${STAMP}`, titled: true, state: 'answered', createdAt: at(290 - i), updatedAt: at(60 + i),
  messages: (i % 3 === 2 ? [0] : [0, 1, 2]).map((k) => ({ id: `tm-${hx(0xc400 + i * 4 + k)}`, at: at(120 + i + k * 3), text: `Is row ${k + 1} of bed ${i + 1} weeded?`, via: 'chat', readsNothing: true, answer: { text: `Yes: row ${k + 1} is weeded, the hoe run through twice and the weeds barrowed off.`, at: at(119 + i + k * 3), part: true } })),
})

const made: string[] = []
let releaseServer: RestoreServerFlags | undefined
// One worker, in order, each walk on its own lead: one that fails does not skip the rest.
test.describe.configure({ mode: 'default' })
test.setTimeout(300_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  for (const { shape: { width }, way, motion } of WALKS) {
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Prune the orchard ${width} ${way} ${motion} ${STAMP}`, project: PROJECT(width, way, motion), source: 'local' })).task.id)
    const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT(width, way, motion) })).task.id
    made.push(lead)
    fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify({ version: 1, taskId: lead, threads: [tall(), ...IDS.map(bed)] }))
    await expect.poll(async () => (await threadsOf(request, lead)).length, { timeout: 30_000 }).toBe(IDS.length + 1)
  }
})
test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

interface Shape {
  /** The list's view height and its scroll (px). */
  view: number; scroll: number
  /** The bar row's bottom, the card's top and bottom, from the list's top edge (px). */
  bar: number; top: number; bottom: number; first: boolean
  /** The card's live boxes in order: top and bottom from the list's top edge, the id its Acknowledge sends. */
  boxes: Array<{ top: number; bottom: number; ack: string | null }>
  /** The centre of the first live box's Acknowledge in the window, and whether the pointer there lands on it. */
  key: { x: number; y: number; hit: boolean } | null
  /** The Earlier line of the card: its top from the list's top edge and its height; null while it is not drawn. */
  earlier: { top: number; height: number } | null
}
/** The tall card's shape in the list as drawn now. */
const shapeOf = (page: Page) => page.evaluate(({ rail, sel }): Shape => {
  const box = document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!
  const v = box.getBoundingClientRect()
  const card = document.querySelector<HTMLElement>(sel)!
  const r = card.getBoundingClientRect()
  const px = (n: number) => Math.round((n - v.top) * 10) / 10
  const live = Array.from(card.querySelectorAll<HTMLElement>('[data-testid="org-thread-boxes"] > ol:not(.is-earlier) > [data-testid="org-thread-entry"]'))
  const k = live[0]?.querySelector<HTMLElement>('[data-testid="org-thread-entry-ack"]')?.getBoundingClientRect()
  const line = card.querySelector<HTMLElement>('[data-testid="org-thread-history"]')?.closest<HTMLElement>('.org-thread-boxes-earlier-row')?.getBoundingClientRect()
  const cards = Array.from(box.querySelectorAll<HTMLElement>('[data-testid="org-thread"]:not([data-copy])'))
  return {
    view: box.clientHeight, scroll: box.scrollTop,
    bar: px(box.querySelector<HTMLElement>('.thread-list-bar')?.getBoundingClientRect().bottom ?? v.top), top: px(r.top), bottom: px(r.bottom), first: cards[0] === card,
    boxes: live.map((b) => { const q = b.getBoundingClientRect(); return { top: px(q.top), bottom: px(q.bottom), ack: b.dataset.ackId ?? null } }),
    key: k ? { x: k.left + k.width / 2, y: k.top + k.height / 2, hit: !!live[0]!.querySelector('[data-testid="org-thread-entry-ack"]')!.contains(document.elementFromPoint(k.left + k.width / 2, k.top + k.height / 2)) } : null,
    earlier: line && line.height > 0 ? { top: px(line.top), height: Math.round(line.height * 10) / 10 } : null,
  }
}, { rail: RAIL, sel: cardSel(TALL) })

/** One read of the card after the press: ms since the watch began, its top from the list's top edge, its height, the top of the message he reads past the cleared one, the list's scroll. */
interface Read { at: number; top: number | null; height: number | null; next: number | null; scroll: number }
interface Watched {
  /** The card's top and height, the message he reads past the cleared one and the list's scroll as the watch began. */
  top: number; height: number; next: number; scroll: number
  /** Read in each frame's callback (before that frame's resize observers), and in a task after each frame (what it painted). */
  frames: Read[]; painted: Read[]
  /** Every write of the list's scroll by a script: what wrote it, the value, ms since the watch began. */
  writes: string[]
  /** Each step the card was laid out in: its height as its children changed and as a resize observer saw it ("ms: what: px"). */
  steps: string[]
}
type Rec = Watched & { stop: boolean; undo: () => void }

/**
 * From now: the card's top, its height and the list's scroll on every frame and in a task after each,
 * and every write of the list's scroll (scrollTop set, scrollTo, scrollBy, scroll, and a scrollIntoView
 * of anything inside the list).
 */
async function watch(page: Page, nextAck: string): Promise<void> {
  await page.evaluate(({ rail, sel, nextAck }) => {
    const box = document.querySelector<HTMLElement>(`${rail} .org-rail-body`)!
    const read = (): { top: number | null; height: number | null; next: number | null; scroll: number } => {
      const card = document.querySelector<HTMLElement>(sel), r = card?.getBoundingClientRect(), v = box.getBoundingClientRect().top
      const n = card?.querySelector<HTMLElement>(`[data-testid="org-thread-entry"][data-ack-id="${nextAck}"]`)?.getBoundingClientRect()
      return { top: r ? r.top - v : null, height: r ? r.height : null, next: n ? n.top - v : null, scroll: box.scrollTop }
    }
    const since = performance.now()
    const ms = () => Math.round(performance.now() - since)
    const first = read()
    const rec: Rec = { top: first.top!, height: first.height!, next: first.next!, scroll: first.scroll, frames: [], painted: [], writes: [], steps: [], stop: false, undo: () => undefined }
    ;(window as unknown as { __cut: Rec }).__cut = rec
    const own = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
    Object.defineProperty(box, 'scrollTop', { configurable: true, get() { return own.get!.call(this) }, set(v: number) { rec.writes.push(`scrollTop=${Math.round(v * 10) / 10} at ${ms()} ms`); own.set!.call(this, v) } })
    const calls = ['scrollTo', 'scrollBy', 'scroll'] as const
    for (const name of calls) {
      const real = Element.prototype[name] as (...a: unknown[]) => void
      ;(box as unknown as Record<string, unknown>)[name] = function (this: Element, ...a: unknown[]) { rec.writes.push(`${name}(${JSON.stringify(a)}) at ${ms()} ms`); real.apply(this, a) }
    }
    const into = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element, ...a: Parameters<Element['scrollIntoView']>) { if (box.contains(this)) rec.writes.push(`scrollIntoView of ${(this as HTMLElement).dataset?.testid ?? this.tagName} at ${ms()} ms`); into.apply(this, a) }
    const cardEl = document.querySelector<HTMLElement>(sel)!
    const named = (ns: NodeList) => Array.from(ns).flatMap((n) => (n instanceof HTMLElement ? [n.dataset.testid ?? n.className.split(' ')[0] ?? n.tagName] : []))
    const mo = new MutationObserver((ms_) => {
      const inn = ms_.flatMap((m) => named(m.addedNodes)), out = ms_.flatMap((m) => named(m.removedNodes))
      if (inn.length || out.length) rec.steps.push(`${ms()}: +[${inn.join(' ')}] -[${out.join(' ')}]: ${Math.round(cardEl.getBoundingClientRect().height * 10) / 10}, top ${Math.round((cardEl.getBoundingClientRect().top - box.getBoundingClientRect().top) * 10) / 10}`)
    })
    mo.observe(cardEl, { childList: true, subtree: true })
    const ro = new ResizeObserver(() => rec.steps.push(`${ms()}: resize: ${Math.round(cardEl.getBoundingClientRect().height * 10) / 10}, top ${Math.round((cardEl.getBoundingClientRect().top - box.getBoundingClientRect().top) * 10) / 10}`))
    ro.observe(cardEl)
    const undoWrites = () => { delete (box as unknown as Record<string, unknown>).scrollTop; for (const name of calls) delete (box as unknown as Record<string, unknown>)[name]; Element.prototype.scrollIntoView = into }
    rec.undo = () => { undoWrites(); mo.disconnect(); ro.disconnect() }
    const tick = () => {
      if (rec.stop) return
      rec.frames.push({ at: ms(), ...read() })
      setTimeout(() => { if (!rec.stop) rec.painted.push({ at: ms(), ...read() }) }, 0)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, { rail: RAIL, sel: cardSel(TALL), nextAck })
}
const watched = (page: Page) => page.evaluate((): Watched => {
  const rec = (window as unknown as { __cut: Rec }).__cut
  rec.stop = true
  rec.undo()
  return { top: rec.top, height: rec.height, next: rec.next, scroll: rec.scroll, frames: rec.frames, painted: rec.painted, writes: rec.writes, steps: rec.steps }
})
/** The most the message he reads strayed from where it stood (px), over the reads. */
const strayed = (w: Watched, reads: Read[]) => Math.max(0, ...reads.map((f) => (f.next === null ? Infinity : Math.abs(f.next - w.next))))
/** Each change of a value over the reads, as "ms: value". */
const changes = (reads: Read[], of: (f: Read) => number | null) => reads.flatMap((f, i) => (i === 0 || Math.round((of(f) ?? NaN) * 10) !== Math.round((of(reads[i - 1]!) ?? NaN) * 10) ? [`${f.at}: ${of(f) === null ? 'gone' : Math.round(of(f)! * 10) / 10}`] : [])).join(', ')

/** He turns the wheel over the list until the card's top stands `cut` px above the list's top edge. */
async function wheelTo(page: Page, cut: number): Promise<Shape> {
  const v = (await scroller(page).boundingBox())!
  await page.mouse.move(v.x + v.width / 2, v.y + v.height * 0.8)
  let s = await shapeOf(page)
  for (let i = 0; i < 12 && Math.abs(s.top + cut) > 2; i++) {
    await page.mouse.wheel(0, s.top + cut)
    await framesDrawn(page, 20)
    s = await shapeOf(page)
  }
  return s
}
/** The wheel again, to where the card's first box starts just under the bar row as it stands kept at the list's top. */
async function wheelUnderBar(page: Page): Promise<Shape> {
  // First far enough for the bar row to be kept at the list's top, then to where the box clears the row as measured there.
  const s = await wheelTo(page, CUT.least)
  return wheelTo(page, Math.round(s.boxes[0]!.top - s.top - Math.max(0, s.bar) - CUT.underBar))
}

/** His press on `sel`'s first match: by the mouse where it stands (no scroll of the test's own), or by Enter with the focus on it. */
async function pressOn(page: Page, way: Way, sel: string, before?: () => Promise<void>): Promise<void> {
  if (way === 'mouse') {
    const r = (await page.locator(sel).first().boundingBox())!
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2)
    await page.waitForTimeout(300)
    await before?.()
    await page.mouse.down()
    await page.mouse.up()
    return
  }
  await page.locator(sel).first().evaluate((el: HTMLElement) => el.focus({ preventScroll: true }))
  await expect(page.locator(sel).first(), 'the key has the focus').toBeFocused()
  await framesDrawn(page, 6)
  await before?.()
  await page.keyboard.press('Enter')
}

for (const { shape, way, motion } of WALKS) {
  test(`${shape.name}, his Acknowledge by the ${way}, motion ${motion}: Clear all on the first card, cut by the list's top with its cleared box under the bar row, leaves the message he reads past it where it was`, async ({ page }) => {
    // At 390 px the page opens wide (its sidebar leads to the node), then narrows, as a phone's would.
    await preparePage(page, { width: shape.width < 500 ? 1440 : shape.width, height: shape.height < 800 ? shape.height : 775, theme: 'light' }, ON, ['threads_organize'])
    await page.addInitScript((motion) => { try { localStorage.setItem('walnut.motion', motion) } catch { /* storage blocked */ } }, motion)
    // His own widths, as he dragged them: the Org list narrow enough that the node keeps its Threads beside its chat, the list pane 442 px wide.
    if (shape.width >= 500) await page.addInitScript(([list, pane]) => { try { localStorage.setItem('open-walnut-org-list-w', list!); localStorage.setItem('open-walnut-org-rail-w-vp', pane!) } catch { /* storage blocked */ } }, [String((300 / shape.width) * 100), String((442 / shape.width) * 100)])
    await openLead(page, PROJECT(shape.width, way, motion), TALL)
    if (shape.width < 500) {
      // A phone stacks the Threads above the chat, half a screen: he opens them full screen to read a tall card.
      await page.setViewportSize({ width: shape.width, height: shape.height })
      await framesDrawn(page, 30)
      await page.locator(`${RAIL} [data-testid="org-rail-fullscreen"]`).click()
      await expect(page.locator(RAIL)).toHaveAttribute('data-fullscreen', '1')
    }
    await framesDrawn(page, 30)
    const card = page.locator(cardSel(TALL))
    // First the bed of one reply, greyed whole: the Clear all he presses later is its own.
    await acknowledge(page, BED)
    const clearKey = cardClear(page, BED)
    await expect(clearKey, 'the greyed bed offers Clear all').toHaveCount(1, { timeout: 30_000 })
    // Back at the list's top, where his wheel starts (the Acknowledge brought the bed into view, far down the list).
    await scroller(page).evaluate((el) => { el.scrollTop = 0 })
    await framesDrawn(page, 30)

    const cut = await wheelUnderBar(page)
    const pane = await page.locator(RAIL).evaluate((el) => ({ placement: el.getAttribute('data-placement'), width: Math.round(el.getBoundingClientRect().width) }))
    console.log(`clear-all-cut-card: ${shape.width} px, ${way}, motion ${motion}, the pane ${JSON.stringify(pane)}, scrolled by the wheel: ${JSON.stringify(cut)}`)
    expect(cut.first, 'the tall card is the list\'s first').toBe(true)
    expect(cut.bottom - cut.top, 'the card is taller than the list\'s view').toBeGreaterThan(cut.view)
    expect(cut.boxes.length, 'the card\'s unread boxes').toBeGreaterThanOrEqual(4)
    expect(cut.bar - cut.top, 'the card\'s top is cut from his view: above the bottom of the bar row kept at the list\'s top (px)').toBeGreaterThanOrEqual(CUT.least)
    expect(cut.bar, 'the bar row is kept at the list\'s top').toBeGreaterThan(0)
    expect(cut.boxes[0]!.top - cut.bar, 'the first unread box starts just under the bar row (px)').toBeGreaterThanOrEqual(0)
    expect(cut.boxes[0]!.top - cut.bar, 'the first unread box starts just under the bar row (px)').toBeLessThanOrEqual(40)
    // The middle of what he sees of the card falls below the box he clears (on the next box, or the gap before it): the part the keeper held.
    const mid = Math.min(cut.view, cut.bottom) / 2
    expect(mid, 'the middle of what he sees of the card is below the box he clears (px from the list\'s top edge)').toBeGreaterThanOrEqual(cut.boxes[0]!.bottom)
    expect(cut.key?.hit, 'the first box\'s Acknowledge is in his view, nothing drawn over it').toBe(true)

    // His Acknowledge on the first box: it greys where it is, the card stays.
    const ackId = cut.boxes[0]!.ack
    const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(TALL), { timeout: 30_000 })
    await pressOn(page, way, `${cardSel(TALL)} [data-testid="org-thread-entry-ack"]`)
    expect((await answered).status()).toBe(200)
    await expect(card.locator('[data-ack-stay-box]'), 'the box greys').toHaveCount(1, { timeout: 15_000 })
    await expect(card, 'the card does not grey whole').not.toHaveAttribute('data-ack-stay', '')
    // The tall card's greyed box offers Clear all in its own label (thread-box-clear.spec.ts); the bar row holds none.
    // The key pressed below is the bed's, out of his view.
    await expect(card.getByTestId('thread-ack-stay-clear')).toHaveCount(1)
    await noBarClear(page)
    await framesDrawn(page, 30)
    const greyed = await shapeOf(page)
    console.log(`clear-all-cut-card: ${shape.width} px, ${way}, motion ${motion}, after the Acknowledge: ${JSON.stringify(greyed)}`)
    expect(Math.abs(greyed.top - cut.top), 'the Acknowledge leaves the card where it was (px)').toBeLessThanOrEqual(1)
    expect(greyed.earlier, 'no Earlier line while the greyed box stays').toBeNull()

    // His Clear all on the greyed bed, by the keys (it stands out of his view, below), the watch on from just before it.
    await pressOn(page, 'keys', `${cardSel(BED)} [data-testid="thread-ack-stay-clear"]`, () => watch(page, cut.boxes[1]!.ack!))
    // Read until the box has gone behind the Earlier line, frames were drawn after that, and WATCH_MS have passed.
    await expect(card.getByTestId('org-thread-history'), 'the Earlier line comes').toBeVisible({ timeout: 30_000 })
    await expect(card.locator('[data-ack-stay-box]'), 'the greyed box lets go').toHaveCount(0, { timeout: 30_000 })
    await framesDrawn(page, 6)
    await page.waitForFunction(([ms, least]) => { const r = (window as unknown as { __cut: { painted: Array<{ at: number }> } }).__cut; return r.painted.length >= least! && r.painted[r.painted.length - 1]!.at >= ms! }, [WATCH_MS, FRAMES_READ], { timeout: 60_000, polling: 100 })
    const w = await watched(page)
    const after = await shapeOf(page)
    console.log(`clear-all-cut-card: ${shape.width} px, ${way}, motion ${motion}, Clear all: the card's top ${Math.round(w.top * 10) / 10} px, height ${Math.round(w.height)} px, the scroll ${w.scroll} px; ${w.frames.length} frames, ${w.painted.length} painted reads`
      + `; the next message painted [${changes(w.painted, (f) => f.next)}]; top painted [${changes(w.painted, (f) => f.top)}]; top in the frame [${changes(w.frames, (f) => f.top)}]; height painted [${changes(w.painted, (f) => f.height)}]; scroll painted [${changes(w.painted, (f) => f.scroll)}]; writes ${JSON.stringify(w.writes)}; steps ${JSON.stringify(w.steps)}; after: ${JSON.stringify(after)}`)

    await expect(page.locator(cardSel(BED)), 'the greyed bed lets go').toHaveCount(0)
    expect(after.boxes.map((b) => b.ack), 'the cleared box is no live box of the card').not.toContain(ackId)
    expect(after.boxes.length, 'one live box fewer').toBe(cut.boxes.length - 1)
    expect(after.earlier, 'the Earlier line is drawn').not.toBeNull()
    expect(after.earlier!.top, 'the Earlier line stands above the boxes left').toBeLessThan(after.boxes[0]!.top)
    expect(w.painted.length, 'painted frames read').toBeGreaterThanOrEqual(FRAMES_READ)
    const line = Math.round(after.earlier!.height)
    expect(strayed(w, w.painted), `the message he reads on every painted frame for ${w.painted[w.painted.length - 1]!.at} ms (px; the Earlier line is ${line} px): [${changes(w.painted, (f) => f.next)}]`).toBeLessThanOrEqual(1)
    expect(Math.abs(after.boxes[0]!.top - w.next), `and at the end (px; the Earlier line is ${line} px)`).toBeLessThanOrEqual(1)
    // The list's scroll takes the cleared message's room, less the line drawn in it, in one painted step.
    expect(new Set(w.painted.map((f) => f.scroll).filter((s) => s !== w.scroll)).size, `the list's scroll on every painted frame, every change (ms: px): [${changes(w.painted, (f) => f.scroll)}]`).toBe(1)
    expect(Math.abs((w.scroll - after.scroll) - (after.top - w.top)), 'by as much as the card\'s top came down (px)').toBeLessThanOrEqual(1)
    expect(Math.abs(after.bottom - greyed.bottom), 'what stands below it in the card stays too (px)').toBeLessThanOrEqual(1)
  })
}
