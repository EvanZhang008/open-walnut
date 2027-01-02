/**
 * The foot of the lighter thread card (threads_light_card), at 1510 and 390 px, made-up threads:
 *  1. At the card's top one line for every Request he is through with; at its foot the field for a new Request and, at the right, one
 *     Acknowledge for the card's answers, counted one by one. The line opens under itself, each Request whole; what is over it stands.
 *  2. "Acknowledge all 3" greys each answer where it stands, and Undo stands in the same seat; one of them comes back alone by its
 *     own Undo. The line takes the handled one in the next time the card is drawn, and Acknowledge all goes with the last two.
 *  3. The field for a new Request opens in the row; what he began is there after a reload; what he sends reads nothing.
 *  4. A card with one Request that asks for him has no foot: "New request..." is in its menu.
 *  5. On a phone with the foot at the very bottom of the screen, the keyboard up or not, the field opens in the key's own seat: his
 *     press and his words scroll nothing. A keyboard that comes up over it brings it into sight then, not at his first letter.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { looksThrough, answer, asksHim, expectInItsRow, footKey, key, moved, ownField, wheelToMiddle } from './thread-light-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { startNode } from './thread-reply-card-helpers'
import { T, cleanLook, seedLook, shot, type Look } from './thread-look-helpers'
import { threadsOf } from './thread-sweep-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view', 'threads_light_card']
const WIDTHS = [1510, 390] as const
type Width = (typeof WIDTHS)[number]
/** A thread for each walk: one leaves nothing for another. */
const WALKS = { look: 1, press: 2, reply: 3, one: 4, edge: 5 } as const
type Walk = keyof typeof WALKS
const code = (walk: Walk, w: Width) => `${WALKS[walk]}${w === 390 ? 2 : 1}`
const ID = (walk: Walk, w: Width) => `th-0f8${code(walk, w)}0000000`
const DONE = ['Mow the lawn', 'Rake the path'] as const, NEW = ['Cut the hedge back.', 'The ladder is in the shed.', 'The clippings are bagged.'] as const
let look: Look | undefined
let release: RestoreServerFlags | undefined
test.setTimeout(120_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  const now = Date.now(), ago = (min: number) => new Date(now - min * 60_000).toISOString()
  look = await seedLook(request, 'Light foot', STAMP, ({ thread }) => WIDTHS.flatMap((w) => (Object.keys(WALKS) as Walk[]).map((k) => {
    const c = code(k, w)
    let n = 0
    const asked = (req: number, title: string, min: number, answers: readonly string[], done: boolean) => ({
      id: `tm-0f8${c}00000${req}1`, at: ago(min), text: `Please ${title.toLowerCase()}.`, asks: title, via: 'chat', readsNothing: true, req, round: 'A', ...(done ? { readAt: ago(min - 3) } : {}),
      replies: answers.map((text, i) => ({ id: `rp-0f8${c}00000${++n}`, name: `A${i + 1}`, at: ago(min - 1 - i), filedAt: ago(min - 1 - i), kind: 'answer', text, from: 'answer', placed: true, ...(done ? { acted: { how: 'ack', at: ago(min - 3) } } : {}) })),
    })
    const rows = k === 'one' ? [asked(1, 'Trim the hedge', 40, [NEW[0]], false)]
      : [...DONE.map((title, i) => asked(i + 1, title, 90 - i * 10, [`${title}: done.`], true)), asked(3, 'Trim the hedge', 40, [NEW[0]], false), asked(4, 'Put it all away', 30, NEW.slice(1), false)]
    return thread(ID(k, w), `Garden day ${c}`, rows, 2)
  })) as never)
  release = await holdServerFlags(request, (await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))).walnutHome, { ...TIME_SERVER_ON, threads_request_response: true })
  await startNode(request, look.lead)
})
test.afterAll(async ({ request }) => { await release?.(request); await cleanLook(request, look) })

async function open(page: Page, width: Width, walk: Walk): Promise<Locator> {
  await preparePage(page, width < 500 ? { width: 1256, height: 775, theme: 'light' } : { width, height: 1000, theme: 'light' }, FLAGS)
  await openLead(page, look!.project, T.beds[38]!)
  if (width < 500) await page.setViewportSize({ width, height: 844 })
  else await page.getByTestId('org-rail-fullscreen').click()
  const card = at(page, 'org-thread').and(page.locator(`[data-thread-id="${ID(walk, width)}"]`)).first()
  // A card with one Request open has nothing at its foot.
  await expect(card.getByTestId('org-thread-head')).toBeVisible()
  const end = card.getByTestId('org-thread-light-foot')
  await ((await end.isVisible()) ? end : card.getByTestId('org-thread-head')).scrollIntoViewIfNeeded()
  await framesDrawn(page, 10)
  return card
}
const foot = (card: Locator) => card.getByTestId('org-thread-light-foot')
const edge = (l: Locator) => l.evaluate((e) => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, mid: (r.top + r.bottom) / 2 } })
/** What of the card the foot must not move: its head and every answer over it. */
const over = (card: Locator) => [card.getByTestId('org-thread-head'), ...NEW.map((words) => answer(card, words))]
/** Which of the new answers the server holds as acted on. */
const acted = async (page: Page, walk: Walk, w: Width) => {
  const t = (await threadsOf(page.request, look!.lead)).find((x) => x.id === ID(walk, w)) as unknown as { messages: Array<{ text: string; replies?: Array<{ text: string; acted?: unknown }> }> }
  return { read: t.messages.flatMap((m) => m.replies ?? []).filter((r) => r.acted && (NEW as readonly string[]).includes(r.text)).map((r) => r.text), said: t.messages.map((m) => m.text) }
}

for (const width of WIDTHS) {
  const narrow = width < 500
  test(`${width}: one row at the foot, and one line at the top for all he is through with`, async ({ page }) => {
    const card = await open(page, width, 'look'), row = foot(card), line = card.getByTestId('org-thread-handled'), list = card.getByTestId('org-thread-handled-list')
    await expect(row).toHaveCount(1)
    await expect(row.getByTestId('org-thread-handled')).toHaveCount(0)
    await expect(line).toHaveText('Acknowledged')
    await expect(line).toHaveAttribute('data-holds', '2')
    for (const title of DONE) await expect(card.getByText(title, { exact: true })).toHaveCount(0)
    await looksThrough(card)
    const field = footKey(card), ack = key(row, 'Acknowledge all 3')
    await expect(field).toHaveText('New request')
    await row.scrollIntoViewIfNeeded()
    await framesDrawn(page, 8)
    const [r, a, c] = await Promise.all([edge(row), edge(field), edge(ack)])
    expect([a.right <= c.left, c.right <= r.right, Math.abs(a.mid - c.mid) <= 1], 'the field, then the key, in one row').toEqual([true, true, true])
    expect(r.top, 'under every answer').toBeGreaterThanOrEqual((await edge(answer(card, NEW[2]))).bottom)
    await shot(page, card, `light-foot-${width}`)

    await wheelToMiddle(line)
    expect((await edge(line)).bottom, 'over every answer').toBeLessThanOrEqual((await edge(answer(card, NEW[0]))).top)
    expect(await moved(page, [card.getByTestId('org-thread-head'), line], async () => { await line.click(); await expect(list).toBeVisible() }), 'the line stays where he pressed it').toEqual([0, 0])
    expect((await edge(list)).top, 'it opens downwards').toBeGreaterThanOrEqual((await edge(line)).bottom - 1)
    expect((await edge(list)).bottom, 'over what is open').toBeLessThanOrEqual((await edge(answer(card, NEW[0]))).top)
    for (const title of DONE) { await expect(list, 'a line each').toContainText(title); await expect(list).not.toContainText(`${title}: done.`) }
    await card.getByTestId('org-request-all').click()
    for (const title of DONE) await expect(list).toContainText(`${title}: done.`)
    await expect(card.getByTestId('org-request-all'), 'there is nothing more to open').toHaveText('Collapse all')
    await shot(page, card, `light-foot-${width}-open`)
    await line.click()
    await expect(list).toHaveCount(0)
  })

  test(`${width}: Acknowledge all and its Undo in one seat, nothing moves`, async ({ page }) => {
    const card = await open(page, width, 'press'), row = foot(card)
    const still = [...over(card), row, card.getByTestId('org-thread-handled'), ownField(card, NEW[0]), card.locator('xpath=following-sibling::*[1]')], none = still.map(() => 0)
    await looksThrough(card)
    // The first answer's keys and the foot in one view: no press scrolls the list.
    await key(answer(card, NEW[0]), 'Acknowledge').scrollIntoViewIfNeeded()
    await framesDrawn(page, 8)
    // One by its own key first: the number follows it, in the room it had.
    expect(await moved(page, still, async () => { await key(answer(card, NEW[0]), 'Acknowledge').click(); await expect(key(row, 'Acknowledge all 2')).toBeVisible() })).toEqual(none)
    expect(await moved(page, still, async () => { await key(answer(card, NEW[0]), 'Undo').click(); await expect(key(row, 'Acknowledge all 3')).toBeVisible() })).toEqual(none)
    // By the wheel, as he does: the list keeps the place of his last press till he scrolls himself.
    await wheelToMiddle(row)
    await framesDrawn(page, 8)
    const seat = await key(row, 'Acknowledge all 3').boundingBox()
    expect(await moved(page, still, async () => { await key(row, 'Acknowledge all 3').click(); await expect(key(row, 'Undo 3')).toBeVisible() })).toEqual(none)
    expectInItsRow(await key(row, 'Undo 3').boundingBox(), seat)
    for (const words of NEW) await expect(answer(card, words)).toContainText('Acknowledged')
    await expect(card.getByTestId('org-thread-handled'), 'he is still looking').toHaveAttribute('data-holds', '2')
    await shot(page, card, `light-foot-${width}-acknowledged`)
    // The picture of the whole card scrolled the list.
    await wheelToMiddle(row)
    await framesDrawn(page, 8)
    expect(await moved(page, still, async () => { await key(row, 'Undo 3').click(); await expect(key(row, 'Acknowledge all 3')).toBeVisible() })).toEqual(none)
    for (const words of NEW) await asksHim(card, words)
    // All again, then one of them back by its own Undo: the others stay as they are.
    await key(row, 'Acknowledge all 3').click()
    await expect.poll(async () => (await acted(page, 'press', width)).read.length, { timeout: 15_000 }).toBe(3)
    await wheelToMiddle(answer(card, NEW[2]))
    expect(await moved(page, still, async () => { await key(answer(card, NEW[2]), 'Undo').click(); await asksHim(card, NEW[2]) })).toEqual(none)
    for (const words of NEW.slice(0, 2)) await expect(answer(card, words)).toContainText('Acknowledged')
    await expect.poll(async () => (await acted(page, 'press', width)).read, { timeout: 15_000 }).toEqual([NEW[0], NEW[1]])
    await shot(page, card, `light-foot-${width}-one-back`)
    if (!narrow) await page.getByTestId('org-rail-fullscreen').click()
    const again = await open(page, width, 'press')
    await expect(again.getByTestId('org-thread-handled'), 'when he comes back it is one of the line').toHaveAttribute('data-holds', '3')
    await expect(answer(again, NEW[0])).toHaveCount(0)
    await expect(foot(again).getByTestId('org-thread-ack-all'), 'one answer left has its own key').toHaveCount(0)
  })

  test(`${width}: a new Request keeps what he began and reads nothing`, async ({ page }) => {
    const card = await open(page, width, 'reply'), row = foot(card), words = 'Leave the pond for the spring.'
    const still = over(card)
    expect(await moved(page, still, async () => { await footKey(row).click(); await expect(row.locator('textarea')).toBeFocused() })).toEqual([0, 0, 0, 0])
    // sweep-keys: the field's own Escape and Enter
    await page.keyboard.press('Escape')
    await expect(footKey(row), 'an empty one shuts').toBeVisible()
    await footKey(row).click()
    expect(await moved(page, still, () => page.keyboard.type(words))).toEqual([0, 0, 0, 0])
    await shot(page, card, `light-foot-${width}-field`)
    await expect.poll(() => page.evaluate(() => JSON.stringify(localStorage)), { message: 'his words are kept' }).toContain(words)
    if (!narrow) await page.getByTestId('org-rail-fullscreen').click()
    const again = await open(page, width, 'reply'), field = foot(again).locator('textarea')
    await expect(field).toHaveValue(words)
    await field.click()
    expect(await moved(page, over(again), async () => { await page.keyboard.press('Enter'); await expect.poll(async () => (await again.innerText()).split(words).length - 1).toBe(1) })).toEqual([0, 0, 0, 0])
    await expect.poll(async () => (await acted(page, 'reply', width)).said, { timeout: 15_000 }).toContain(words)
    expect((await acted(page, 'reply', width)).read, 'nothing he has not read is read by it').toEqual([])
    for (const x of NEW) await asksHim(again, x)
    await framesDrawn(page, 20)
    expect((await again.innerText()).split(words).length - 1, 'his words once').toBe(1)
    await shot(page, again, `light-foot-${width}-sent`)
  })

  test(`${width}: a card of one Request that asks for him has no foot`, async ({ page }) => {
    const card = await open(page, width, 'one')
    await expect(card.getByTestId('org-thread-reply-key')).toHaveCount(0)
    await expect(card.getByTestId('org-thread-ack-all')).toHaveCount(0)
    await expect(foot(card)).toBeHidden()
    await card.getByTestId('org-thread-menu-btn').click()
    await page.getByTestId('org-thread-menu').getByRole('menuitem', { name: 'New request\u2026' }).click()
    await expect(foot(card).locator('textarea')).toBeFocused()
    await shot(page, card, `light-foot-${width}-one`)
  })
}

/** The height of a phone's keyboard, off the window. */
const KEYBOARD = 336
const PHONE = 844
/** How far `l` ends under what the list shows. */
const under = (l: Locator) => l.evaluate((el) => {
  let box = el.parentElement!
  while (!(/auto|scroll/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight)) box = box.parentElement!
  return Math.round(el.getBoundingClientRect().bottom - Math.min(box.getBoundingClientRect().bottom, innerHeight))
})
/** His own scroll, till the foot's row ends where the list does. */
async function footAtTheEdge(page: Page, card: Locator): Promise<void> {
  const off = () => under(footKey(card))
  await answer(card, NEW[2]).hover()
  await expect.poll(async () => { const by = await off(); if (by) await page.mouse.wheel(0, by); await framesDrawn(page, 10); return Math.abs(await off()) }, { timeout: 15_000 }).toBeLessThanOrEqual(1)
}

for (const tall of [PHONE, PHONE - KEYBOARD]) {
  test(`390 by ${tall}: the field for a new Request at the bottom edge of the screen scrolls nothing`, async ({ page }) => {
    const card = await open(page, 390, 'edge'), row = foot(card), field = row.locator('.light-foot-field'), still = over(card), none = still.map(() => 0)
    // Before a keyboard is up: under it the list is a strip that shows no answer.
    await looksThrough(card)
    await page.setViewportSize({ width: 390, height: tall })
    await framesDrawn(page, 10)
    await footAtTheEdge(page, card)
    const seat = await edge(footKey(row))
    await shot(page, page.locator('body'), `light-foot-390-${tall}-edge`)
    expect(await moved(page, still, async () => { await footKey(row).click(); await expect(row.locator('textarea')).toBeFocused() }), 'his press').toEqual(none)
    expect(await under(field), 'all of the field is in sight before he types').toBeLessThanOrEqual(1)
    expect(Math.abs((await edge(field)).bottom - seat.bottom), 'in the seat of the key').toBeLessThanOrEqual(1)
    expect(await moved(page, [...still, field], () => page.keyboard.type('Leave the pond for spring.')), 'his words').toEqual([...none, 0])
    await shot(page, page.locator('body'), `light-foot-390-${tall}-edge-typed`)
    await expect(key(row, 'Acknowledge all 3'), 'the other keys stand under it').toHaveCount(1)
  })
}

test('390: a keyboard that comes up over the field brings it into sight at once', async ({ page }) => {
  const card = await open(page, 390, 'edge'), row = foot(card), field = row.locator('.light-foot-field')
  await footAtTheEdge(page, card)
  await footKey(row).click()
  await expect(row.locator('textarea')).toBeFocused()
  await page.setViewportSize({ width: 390, height: PHONE - KEYBOARD })
  await expect.poll(() => under(field)).toBeLessThanOrEqual(1)
  await framesDrawn(page, 20)
  expect(await moved(page, [...over(card), field], () => page.keyboard.type('Leave the pond for spring.')), 'his words move nothing').toEqual([0, 0, 0, 0, 0])
  await shot(page, page.locator('body'), 'light-foot-390-keyboard-typed')
})
