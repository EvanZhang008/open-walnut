/**
 * Clear all is offered wherever anything in the Threads list is greyed, a box of a card that stays live
 * included (web/src/components/org/stay-label.tsx useBoxStay). 2026-12-22, on real data: the only greyed
 * thing in the list was one box, and no Clear all stood anywhere on the page; he had to wait for the
 * timer. The key is in the greyed box's own label now, beside its Undo, as on every other stay.
 *
 * On a lead's invented garden threads, with real clicks, at every width the list is drawn in (the Org
 * page's side rail at its narrowest, phones at 359 and 390, the 442 px side pane, the wide pane above
 * the chat):
 *  1. one box of a card with two is acknowledged: nothing else in the list is greyed, and its label
 *     offers Clear all, named with the count; label and keys stand inside the card, over nothing, on one
 *     line (the foot keeps its height), and the box's time is drawn whole beside them;
 *  2. two boxes of a card with three: each greyed box offers it, both fit;
 *  3. a card greyed whole by its only box's Acknowledge: Undo and Clear all in that box's foot, none in
 *     its tools row;
 *  4. a foot line six times as long (a sender line nobody has written yet, put there by the test): the
 *     keys keep their size and their one line, nothing is covered and nothing leaves the card; the line
 *     itself wraps as it does on a live box (a card's words are never cut), and how tall the foot gets
 *     greyed and live is printed;
 *  5. his Clear all on the greyed box: everything greyed in the list is let go at once, the card of the
 *     box stays, and the focus goes to that card's head (ack-stay-focus.ts clearFocusOf).
 * Stills of each in test-results/box-clear. Never production.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { removeTask, send } from './thread-reply-card-helpers'
import { PROD, RAIL, cardSel, openCard, openLead, preparePage } from './thread-leave-stay-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { fit } from './stay-fit'
import { CLEAR_ALL_WORD, UNDO_WORD, clearAllName } from '../../../web/src/components/org/stay-words'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const NODE_DETAIL = fs.readFileSync('web/src/components/org/OrgNodeDetail.tsx', 'utf8')
const RAIL_MIN_PX = Number(/export const RAIL_MIN_PX = (\d+);/.exec(NODE_DETAIL)![1])
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const SHOTS = process.env.BOX_CLEAR_SHOTS ?? 'test-results/box-clear'
const DESK = { width: 1256, height: 775 }
interface Layout { name: string; view: { width: number; height: number }; narrowest?: boolean; side?: number; phone?: boolean }
const LAYOUTS: readonly Layout[] = [
  { name: 'rail-300', view: { width: 1280, height: 900 }, narrowest: true },
  { name: 'phone-359', view: { width: 359, height: 780 }, phone: true },
  { name: 'phone-390', view: { width: 390, height: 844 }, phone: true },
  { name: 'pane-442', view: DESK, side: 442 },
  { name: 'wide', view: { width: 1000, height: 900 } },
]
const leads = new Map<string, { project: string; lead: string; one: string; two: string; whole: string }>()
const made: string[] = []
let restore: RestoreServerFlags | null = null

test.describe.configure({ mode: 'default' })
test.setTimeout(300_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  // The server records each press for its Undo only while greyed cards stay.
  restore = await holdServerFlags(request, walnutHome, { threads_ack_stays: true })
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  for (const [i, l] of LAYOUTS.entries()) {
    const project = `Allotment box ${l.name} ${STAMP}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Bed work ${i} ${STAMP}`, project, source: 'local' })).task.id)
    const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(lead)
    const id = (k: number) => `th-${`0d${i}a${k}`.padStart(12, '0')}`
    const tm = (k: number, n: number) => `tm-${`0d${i}b${k}${n}`.padStart(12, '0')}`
    // Each question asked before any answer: an unread answer each, a box each with its own Acknowledge.
    const boxes = (k: number, topic: string, asks: Array<[string, string]>) => ({
      id: id(k), title: `The ${topic} ${STAMP}`, titled: true, state: 'answered', createdAt: at(90 + k), updatedAt: at(1 + k),
      messages: asks.map(([q, a], n) => ({ id: tm(k, n), at: at(60 - n), text: q, via: 'chat', readsNothing: true, answer: { text: a, at: at(40 - n * 12 + k) } })),
    })
    const threads = [
      boxes(0, 'rain barrel', [['How full is the rain barrel?', 'About half full after the night\'s rain.'], ['And is its lid tight?', 'Tight; the hinge was oiled.']]),
      boxes(1, 'bean rows', [['Are the bean rows staked?', 'All six rows are staked and tied.'], ['Any slugs on them?', 'A few; the beer traps are out.'], ['When is the first picking?', 'In about two weeks if it stays warm.']]),
      boxes(2, 'compost heap', [['How is the compost heap doing?', 'The compost heap is checked: all fine, nothing else is needed this week.']]),
    ]
    fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify({ version: 1, taskId: lead, threads }))
    leads.set(l.name, { project, lead, one: id(0), two: id(1), whole: id(2) })
  }
  fs.mkdirSync(SHOTS, { recursive: true })
})

test.afterAll(async ({ request }) => {
  await restore?.(request)
  for (const id of made) await removeTask(request, id)
})

const SLOT = '[data-testid="thread-ack-stay-slot"]'
const CLEAR = '[data-testid="thread-ack-stay-clear"]'
/** Everything greyed in the list: cards whole, and boxes of cards that stay live. */
const greyed = (page: Page) => page.evaluate((rail) => ({
  whole: document.querySelectorAll(`${rail} [data-testid="org-thread"][data-ack-stay]:not([data-copy])`).length,
  boxes: document.querySelectorAll(`${rail} [data-testid="org-thread"]:not([data-copy]) [data-ack-stay-box]`).length,
}), RAIL)

/** The list of this layout's lead, drawn at the layout's width. */
async function openAt(page: Page, l: Layout): Promise<Locator> {
  const lead = leads.get(l.name)!
  // A phone layout is opened wide (the side bar leads to the node), then narrowed.
  await preparePage(page, { ...(l.phone ? DESK : l.view), theme: 'light' }, [...PROD, 'threads_ack_clear'])
  if (l.narrowest) await page.addInitScript(() => { try { localStorage.setItem('open-walnut-org-rail-w-vp', '10') } catch { /* storage blocked */ } })
  // The side pane in a window this narrow: the Org page's own list drawn narrow (240 px), the node's rail near the width wanted.
  if (l.side) await page.addInitScript(([list, rail]) => { try { localStorage.setItem('open-walnut-org-list-w', list!); localStorage.setItem('open-walnut-org-rail-w-vp', rail!) } catch { /* storage blocked */ } }, [String((240 / l.view.width) * 100), String(((l.side + 24) / l.view.width) * 100)])
  const rail = await openLead(page, lead.project, lead.one)
  if (l.phone) await page.setViewportSize(l.view)
  const groups = rail.getByTestId('org-thread-groups')
  if (l.side) {
    await expect(rail, 'the rail stands beside the chat').toHaveAttribute('data-placement', 'side')
    const w = await groups.evaluate((el) => el.getBoundingClientRect().width)
    if (Math.round(w) !== l.side) await rail.evaluate((el, by) => { el.style.flex = 'none'; el.style.width = `${el.getBoundingClientRect().width + by}px` }, l.side - w)
    expect(Math.round(await groups.evaluate((el) => el.getBoundingClientRect().width)), 'the side pane\'s list (px)').toBe(l.side)
  }
  if (l.narrowest) expect(await rail.evaluate((el) => el.getBoundingClientRect().width), 'the side rail at its narrowest').toBeCloseTo(RAIL_MIN_PX, 0)
  await framesDrawn(page, 6)
  console.log('box clear', l.name, 'list width', await groups.evaluate((el) => el.getBoundingClientRect().width), 'phone', await page.locator('.is-phone-layer').count())
  return rail
}

/** His Acknowledge of the first box of `card` still live, once the server read it. */
async function ackBox(page: Page, card: Locator, id: string): Promise<void> {
  const wrote = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(id), { timeout: 30_000 })
  await card.locator('[data-testid="org-thread-entry"]:not([data-ack-stay-box])').first().getByTestId('org-thread-entry-ack').click()
  await wrote
  await page.mouse.move(0, 0)
  await framesDrawn(page, 6)
}

/** A greyed label's foot as drawn: its height, the box's time (whole or cut), the keys with their boxes, the word in sight or given way. */
function foot(slot: Locator): Promise<{ height: number; time: string; timeCut: boolean; timeWidth: number; keys: Array<{ name: string; x: number; w: number; h: number; target: number }>; word: boolean; said: string; slot: number; room: number }> {
  return slot.evaluate((el) => {
    const row = el.closest<HTMLElement>('.org-thread-entry-meta, .org-thread-entry-ackline')!
    const by = row.querySelector<HTMLElement>('.org-thread-entry-by')
    const said = el.querySelector<HTMLElement>('.thread-ack-stay-said')
    const status = el.querySelector<HTMLElement>('[role="status"]')
    return {
      height: row.getBoundingClientRect().height,
      time: (by?.textContent ?? '').trim(),
      timeCut: !!by && by.scrollWidth > by.clientWidth + 1,
      timeWidth: by?.getBoundingClientRect().width ?? 0,
      keys: Array.from(el.querySelectorAll('button')).map((b) => { const r = b.getBoundingClientRect(); return { name: (b.textContent ?? '').trim(), x: r.left, w: r.width, h: r.height, target: Math.max(r.height, parseFloat(getComputedStyle(b, '::before').height) || 0) } }),
      word: !!said && said.getBoundingClientRect().width > 2,
      said: (status?.textContent ?? '').trim(),
      slot: el.getBoundingClientRect().width,
      room: row.getBoundingClientRect().width,
    }
  })
}

/** One greyed label with Undo and Clear all: inside its card, over nothing, on one line of the height the foot had, its time whole. */
async function fits(slot: Locator, what: string, live: number, phone: boolean): Promise<Awaited<ReturnType<typeof foot>>> {
  await expect(slot, `${what}: its label is drawn with its keys`).toBeVisible({ timeout: 15_000 })
  await slot.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  const f = await fit(slot)
  const g = await foot(slot)
  expect(f.keys, `${what}: Clear all beside Undo`).toEqual([CLEAR_ALL_WORD, UNDO_WORD])
  expect(f.inside, `${what}: the label and its keys inside the card`).toBe(true)
  expect(f.overlaps, `${what}: the label overlaps nothing on the card`).toEqual([])
  expect(f.pushed, `${what}: nothing on the card pushed past its edge`).toEqual([])
  expect(g.height, `${what}: the foot keeps the height it had live (one line)`).toBe(live)
  expect(g.said, `${what}: the word is said, in sight or not`).not.toBe('')
  for (const k of g.keys) {
    expect(k.h, `${what}: ${k.name} is one small key tall`).toBe(28)
    if (phone) expect(k.target, `${what}: ${k.name} takes a finger (44 px)`).toBeGreaterThanOrEqual(44)
  }
  return g
}

for (const l of LAYOUTS) {
  test(`${l.name}: a greyed box offers Clear all, it fits, and it lets everything greyed go`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const lead = leads.get(l.name)!
    const rail = await openAt(page, l)
    const phone = !!l.phone
    const measured: Record<string, unknown> = {}
    // The card as the list shows it, its greyed label in the middle of the view (a short phone pane shows a part of a tall card).
    const shot = async (card: Locator, name: string) => { await card.locator(SLOT).first().evaluate((el) => el.scrollIntoView({ block: 'center' })); await page.mouse.move(0, 0); await framesDrawn(page, 4); await card.screenshot({ path: `${SHOTS}/${l.name}-${name}.png` }) }

    // 1. One box of a card with two: the only greyed thing in the list.
    const one = await openCard(page, lead.one)
    const live = await one.locator('[data-testid="org-thread-entry"] .org-thread-entry-meta').first().evaluate((el) => el.getBoundingClientRect().height)
    await ackBox(page, one, lead.one)
    await expect(one.locator('[data-ack-stay-box]')).toHaveCount(1, { timeout: 15_000 })
    expect(await greyed(page), 'the only greyed thing in the list is one box').toEqual({ whole: 0, boxes: 1 })
    const keys = rail.locator(`${CLEAR}:visible`)
    await expect(keys, 'a Clear all is offered with only a box greyed').toHaveCount(1)
    await expect(one.locator(`[data-ack-stay-box] ${CLEAR}`), 'in the greyed box\'s own label').toHaveCount(1)
    await expect(keys.first(), 'named with what it lets go').toHaveAttribute('aria-label', clearAllName(1))
    const g1 = await fits(one.locator(`[data-ack-stay-box] ${SLOT}`), 'one box', live, phone)
    expect(g1.timeCut, `one box: the box's time "${g1.time}" is drawn whole`).toBe(false)
    measured.one = g1
    await shot(one, 'one-box')

    // 2. Two boxes of a card with three: each offers it.
    const two = await openCard(page, lead.two)
    await ackBox(page, two, lead.two)
    await expect(two.locator('[data-ack-stay-box]')).toHaveCount(1, { timeout: 15_000 })
    await ackBox(page, two, lead.two)
    await expect(two.locator('[data-ack-stay-box]')).toHaveCount(2, { timeout: 15_000 })
    expect(await greyed(page)).toEqual({ whole: 0, boxes: 3 })
    await expect(two.locator(`[data-ack-stay-box] ${CLEAR}`)).toHaveCount(2)
    for (const n of [0, 1]) {
      const g = await fits(two.locator(`[data-ack-stay-box] ${SLOT}`).nth(n), `two boxes, box ${n + 1}`, live, phone)
      expect(g.timeCut, `two boxes, box ${n + 1}: its time is drawn whole`).toBe(false)
      measured[`two${n}`] = g
    }
    await expect(keys.first()).toHaveAttribute('aria-label', clearAllName(2))
    await shot(two, 'two-boxes')

    // 3. A card greyed whole by its only box's Acknowledge: its label in that box's foot, none in its tools row.
    const whole = await openCard(page, lead.whole)
    await ackBox(page, whole, lead.whole)
    await expect(page.locator(`${cardSel(lead.whole)}[data-ack-stay]`)).toHaveCount(1, { timeout: 15_000 })
    const g3 = await fits(whole.locator(`[data-ack-id] ${SLOT}`), 'whole card', live, phone)
    expect(g3.timeCut, 'whole card: its time is drawn whole').toBe(false)
    measured.whole = g3
    await expect(whole.locator(`.ask-card-tools ${CLEAR}`), 'no Clear all in the tools row').toHaveCount(0)
    await expect(whole.locator(CLEAR), 'one Clear all on the card greyed whole').toHaveCount(1)
    await expect(keys.first()).toHaveAttribute('aria-label', clearAllName(3))
    await shot(whole, 'whole-card')
    // The three side by side in the list, as he sees them.
    await rail.locator('.org-rail-body').evaluate((el) => { el.scrollTop = 0 })
    await framesDrawn(page, 4)
    const r = (await rail.boundingBox())!
    const vp = page.viewportSize()!
    await page.screenshot({ path: `${SHOTS}/${l.name}-list.png`, clip: { x: Math.max(0, r.x), y: Math.max(0, r.y), width: Math.min(r.width, 1280, vp.width - Math.max(0, r.x)), height: Math.min(r.height, vp.height - Math.max(0, r.y)) } })

    // 4. A foot line six times as long, put there by the test, on the greyed box and on the live one beside it:
    // the keys keep their size on one line, the line wraps as on the live box, nothing is covered.
    const slot = one.locator(`[data-ack-stay-box] ${SLOT}`)
    const lengthen = (el: Element) => { const by = el.closest('.org-thread-entry-meta')!.querySelector<HTMLElement>('.org-thread-entry-by')!; by.textContent = Array.from({ length: 6 }, () => by.textContent).join(' \u00b7 ') }
    await slot.evaluate(lengthen)
    const liveAck = one.locator('[data-testid="org-thread-entry"]:not([data-ack-stay-box])').getByTestId('org-thread-entry-ack').first()
    await liveAck.evaluate(lengthen)
    // In the middle of the view again (the list's picture left it at its top, the label under the card's sticky row on a phone).
    await slot.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await framesDrawn(page, 4)
    const liveLong = await liveAck.evaluate((el) => el.closest('.org-thread-entry-meta')!.getBoundingClientRect().height)
    const f = await fit(slot)
    const long = await foot(slot)
    expect(f.inside, 'a long foot line: the label and its keys inside the card').toBe(true)
    expect(f.overlaps, 'a long foot line: the label overlaps nothing').toEqual([])
    expect(f.pushed, 'a long foot line: nothing pushed past the card\'s edge').toEqual([])
    expect(long.keys.map((k) => [k.name, k.w, k.h]), 'a long foot line: the keys keep their size').toEqual(g1.keys.map((k) => [k.name, k.w, k.h]))
    expect(new Set(long.keys.map((k) => Math.round(k.x))).size, 'a long foot line: the keys stand side by side').toBe(long.keys.length)
    expect(long.timeCut, 'a long foot line: the line is not cut').toBe(false)
    measured.long = { ...long, liveFootHeight: liveLong }
    await shot(one, 'long-foot-line')

    // 5. His Clear all on the greyed box: everything greyed goes at once, its card stays, the focus goes to that card's head.
    await one.locator(`[data-ack-stay-box] ${CLEAR}`).click()
    await expect.poll(() => greyed(page), { timeout: 15_000, message: 'everything greyed is let go' }).toEqual({ whole: 0, boxes: 0 })
    await expect(rail.locator(CLEAR), 'no Clear all with nothing greyed').toHaveCount(0)
    await expect(page.locator(cardSel(lead.one)), 'the card of the box stays').toHaveCount(1)
    await expect(page.locator(cardSel(lead.whole)), 'the card greyed whole is gone from the list').toHaveCount(0, { timeout: 15_000 })
    const focus = await page.evaluate(() => { const a = document.activeElement; return { card: a?.closest('[data-testid="org-thread"]')?.getAttribute('data-thread-id') ?? null, greyed: !!a?.closest('[data-ack-stay], [data-ack-stay-box]'), what: a ? `${a.tagName.toLowerCase()}.${a.className}` : null } })
    measured.focus = focus
    expect(focus.card, `the focus goes to the card his Clear all was pressed in (${JSON.stringify(focus)})`).toBe(lead.one)
    expect(focus.greyed, 'never to a greyed thing').toBe(false)
    console.log('box clear', l.name, JSON.stringify(measured))
    expect(errors).toEqual([])
  })
}
