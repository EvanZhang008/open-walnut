/**
 * The lighter thread card (threads_light_card), at the list's desk width and on a phone: what stands where, and that a press
 * moves nothing.
 *
 *  1. The head names the thread and its latest line, which opens the rest; no status, no "updated". Its menu has what the foot had.
 *  2. A Request is its title, with no number; what he is through with opens in place from "Acknowledged", its time alone under it. His
 *     words stand in a bubble at the right, one line of them over an answer he has not read, and a press shows them all.
 *  3. Acknowledge turns to Undo in its own seat and back; on no frame does an answer, a key or the card under it move.
 *  4. He writes in the one field of the Request: what he began is there after a reload, and what he sent stands in it as his words.
 *
 * Made-up threads only.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { answer, asksHim, expectInItsRow, key, moved, ownField } from './thread-light-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { startNode } from './thread-reply-card-helpers'
import { T, cleanLook, seedLook, shot, type Look } from './thread-look-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view', 'threads_light_card']
const WIDTHS = [1510, 390] as const
type Width = (typeof WIDTHS)[number]
/** A thread for each walk: one leaves nothing for another. */
const WALKS = { look: 1, press: 2, reply: 3 } as const
type Walk = keyof typeof WALKS
const code = (walk: Walk, w: Width) => `${WALKS[walk]}${w === 390 ? 2 : 1}`
const ID = (walk: Walk, w: Width) => `th-0f7${code(walk, w)}0000000`
const LONG = 'Example of a long message. Bed 1 holds peas, bed 2 holds beans, bed 3 holds leeks, bed 4 holds carrots, bed 5 holds beets, bed 6 holds onions, bed 7 holds kale and bed 8 holds chard. List every bed with its crop, its rows and its water day. End of the example.'
const LATEST = 'New hinges are on; look at it again when it rains', ABOUT = 'The cat gets out through the gap.'
const SAID = ['The hinges are worn.', 'New hinges are on, it closes.', 'The latch catches too.'] as const
let look: Look | undefined
let release: RestoreServerFlags | undefined
test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  const now = Date.now(), ago = (min: number) => new Date(now - min * 60_000).toISOString()
  look = await seedLook(request, 'Light card', STAMP, ({ thread }) => WIDTHS.flatMap((w) => (Object.keys(WALKS) as Walk[]).map((k) => {
    const c = code(k, w)
    const replies = SAID.map((text, i) => ({ id: `rp-0f7${c}00000${i}`, name: `A${i + 1}`, at: ago(30 - i), filedAt: ago(30 - i), kind: 'answer', text, from: 'answer', placed: true, ...(i ? {} : { acted: { how: 'ack', at: ago(28) } }) }))
    return { ...thread(ID(k, w), `Garden gate ${c} keeps hitting the post`, [{ id: `tm-0f7${c}0000a1`, at: ago(40), text: LONG, asks: 'Find where the gate sticks', asksAbout: ABOUT, via: 'chat', readsNothing: true, req: 1, round: 'A', replies }], 2), latest: LATEST, description: `The gate in the back yard ${c}.` }
  })) as never)
  release = await holdServerFlags(request, (await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))).walnutHome, { ...TIME_SERVER_ON, threads_request_response: true })
  await startNode(request, look.lead)
})
test.afterAll(async ({ request }) => { await release?.(request); await cleanLook(request, look) })

async function open(page: Page, width: Width, walk: Walk): Promise<Locator> {
  await preparePage(page, width < 500 ? { width: 1256, height: 775, theme: 'light' } : { width, height: 1000, theme: 'light' }, FLAGS)
  await openLead(page, look!.project, T.beds[38]!)
  if (width < 500) await page.setViewportSize({ width, height: 844 })
  // The desk's own look is a wide card's: the list over the whole page.
  else await page.getByTestId('org-rail-fullscreen').click()
  const card = at(page, 'org-thread').and(page.locator(`[data-thread-id="${ID(walk, width)}"]`)).first()
  await card.scrollIntoViewIfNeeded()
  await framesDrawn(page, 10)
  return card
}

for (const width of WIDTHS) {
  test(`${width}: what stands where, and what opens`, async ({ page }) => {
    const card = await open(page, width, 'look'), head = card.getByTestId('org-thread-head')
    await expect(head).toContainText(LATEST)
    await expect(head).not.toContainText(/Needs you|updated|You asked/)
    await expect(card.getByTestId('org-thread-details')).toHaveCount(0)
    await head.getByTestId('org-thread-details-key').click()
    const details = card.getByTestId('org-thread-details')
    await expect(details).toContainText(`The gate in the back yard ${code('look', width)}.`)
    await expect(details).toContainText(/You asked this task.*updated/)
    await expect(details.getByTestId('org-thread-attach')).toBeVisible()
    const [words, pencil] = await Promise.all([details.getByTestId('org-thread-description').boundingBox(), details.getByTestId('org-thread-description-pencil').boundingBox()])
    expect(pencil!.x, 'its pencil stands beside it').toBeGreaterThanOrEqual(words!.x + words!.width)
    await shot(page, card, `light-card-${width}-details`)
    await head.getByTestId('org-thread-details-key').click()
    await expect(details).toHaveCount(0)
    await head.getByTestId('org-thread-menu-btn').click()
    await expect(page.getByTestId('org-thread-menu').getByRole('menuitem')).toHaveText(['New request\u2026', 'Snooze\u2026', 'Keep in Watching', 'Rename', 'Copy link', 'Mark unread', 'Fold to one line'])
    await page.keyboard.press('Escape')

    const request = card.locator('[data-request]').first(), title = request.locator('.org-request-title')
    await expect(title).toHaveText('Find where the gate sticks')
    await expect(request).not.toContainText(/no reply/i)
    await expect(answer(card, SAID[0])).toHaveCount(0)
    await request.getByTestId('org-request-read').click()
    await expect(answer(card, SAID[0])).toBeVisible()
    await expect(answer(card, SAID[0]), 'its time alone').not.toContainText('Acknowledged')
    await expect(key(answer(card, SAID[0]), 'Undo')).toHaveCount(0)
    await request.getByTestId('org-request-read').click()
    await expect(answer(card, SAID[0])).toHaveCount(0)

    const mine = request.locator('.org-request-mine'), bubble = mine.getByTestId('org-thread-bubble')
    const edge = (l: Locator) => l.evaluate((e) => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, mid: (r.top + r.bottom) / 2 } })
    const box = (await request.boundingBox())!, said = (await bubble.boundingBox())!
    expect(said.height, 'one line of his words, and the time').toBeLessThanOrEqual(62)
    expect([said.x > box.x + 20, box.x + box.width - said.x - said.width < 24], 'at the right').toEqual([true, true])
    await mine.click()
    expect((await bubble.boundingBox())!.height, 'all of them').toBeGreaterThan(50)
    await expect(mine).toContainText('End of the example.')
    // One row under each answer: when at the left, Acknowledge at the right; its menu is there as he points at it.
    const row = answer(card, SAID[1]).locator('.org-request-foot')
    await answer(card, SAID[1]).hover()
    const [r, says, more, ack] = await Promise.all([edge(row), edge(row.locator('.org-request-when')), edge(row.getByTestId('org-thread-box-more')), edge(key(row, 'Acknowledge'))])
    expect([says.left - r.left < 1, says.right <= more.left, more.right < ack.left, Math.abs(ack.right - r.right) < 1]).toEqual([true, true, true, true])
    for (const x of [says, more, ack]) expect(Math.abs(x.mid - says.mid)).toBeLessThan(2)
    await expect(key(card, 'Reply'), 'no answer has one of its own').toHaveCount(0)
    await shot(page, card, `light-card-${width}`)

    // Put aside, its label stood over the time and its Undo past the card's edge.
    await head.getByTestId('org-thread-menu-btn').click()
    await page.getByTestId('org-thread-menu').getByRole('menuitem', { name: 'Snooze' }).click()
    await page.getByTestId('org-thread-snooze-menu').getByRole('button', { name: '30m', exact: true }).click()
    const label = head.getByTestId('thread-ack-stay-slot')
    await expect(label.getByRole('button', { name: 'Undo' })).toBeVisible()
    const [says2, menu, whole] = await Promise.all([edge(label), edge(head.getByTestId('org-thread-menu-btn')), edge(card)])
    // Before the menu, or at 390 on the line under it.
    expect([says2.left > whole.left, says2.right <= whole.right, width === 390 ? says2.mid > menu.mid + 10 : says2.right <= menu.left + 1]).toEqual([true, true, true])
    await shot(page, card, `light-card-${width}-snoozed`)
  })

  test(`${width}: Acknowledge and Undo in one seat, nothing moves`, async ({ page }) => {
    const card = await open(page, width, 'press'), one = answer(card, SAID[1]), two = answer(card, SAID[2])
    const seat = (await key(one, 'Acknowledge').boundingBox())!
    const watched = [card.getByTestId('org-thread-head'), one, two, ownField(card, SAID[1]), one.locator('.org-request-words'), card.locator('xpath=following-sibling::*[1]')]
    const still = watched.map(() => 0)
    expect(await moved(page, watched, async () => { await key(one, 'Acknowledge').click(); await expect(key(one, 'Undo')).toBeVisible(); await expect(one).toContainText('Acknowledged') })).toEqual(still)
    expectInItsRow(await key(one, 'Undo').boundingBox(), seat)
    await shot(page, card, `light-card-${width}-pressed`)
    expect(await moved(page, watched, async () => { await key(two, 'Acknowledge').click(); await expect(key(two, 'Undo')).toBeVisible() })).toEqual(still)
    await expect(card.getByTestId('org-thread-head'), 'the head says no status').not.toContainText(/Done|WIP|Needs you/)
    await expect(key(one, 'Undo'), 'each keeps its own Undo').toBeVisible()
    await shot(page, card, `light-card-${width}-handled`)
    expect(await moved(page, watched, async () => { await key(one, 'Undo').click(); await expect(key(one, 'Acknowledge')).toBeVisible() })).toEqual(still)
    await asksHim(card, SAID[1])
    await expect(two).toContainText('Acknowledged')
  })

  test(`${width}: he writes in the one field of the Request`, async ({ page }) => {
    const WORDS = 'Does it hold in the wind?', card = await open(page, width, 'reply'), field = ownField(card, SAID[1])
    await expect(card.getByTestId('org-thread-box-reply')).toHaveCount(1)
    await field.scrollIntoViewIfNeeded()
    await framesDrawn(page, 10)
    expect(await moved(page, [answer(card, SAID[1]), answer(card, SAID[2])], async () => { await field.click(); await page.keyboard.type(WORDS) }), 'his words move nothing').toEqual([0, 0])
    await expect.poll(() => page.evaluate(() => JSON.stringify(localStorage)), { message: 'his words are kept' }).toContain(WORDS)
    if (width > 500) await page.getByTestId('org-rail-fullscreen').click()
    const again = await open(page, width, 'reply'), here = again.locator('li.is-request')
    await expect(here.locator('textarea')).toHaveValue(WORDS)
    await here.locator('textarea').click()
    // His sentence comes in over the field he types in: that stays where it is, and the list goes up.
    // A message he has not read never goes off the screen for it: in a phone's short list the field comes down by what is missing (foot-sent.ts).
    const [down] = await moved(page, [here.locator('textarea')], async () => { await page.keyboard.press('Enter'); await expect(here.locator('.org-request-said').filter({ hasText: WORDS })).toHaveCount(1) })
    expect(down).toBeLessThanOrEqual(width > 500 ? 1 : (await here.locator('.org-request-said').filter({ hasText: WORDS }).boundingBox())!.height + 24)
    // They are about the whole Request, and read each answer of it he had before him (request-replied.ts).
    for (const words of SAID.slice(1)) await expect(answer(again, words)).toHaveAttribute('data-read', '', { timeout: 15_000 })
    expect((await again.innerText()).split(WORDS).length - 1, 'his words once').toBe(1)
    expect((await here.locator('.org-request-said').filter({ hasText: WORDS }).boundingBox())!.y, 'under what they answer').toBeGreaterThan((await answer(again, SAID[2]).boundingBox())!.y)
    await expect(key(again.locator('xpath=following-sibling::*[1]'), 'Acknowledge').first(), 'another thread is his to read').toBeVisible()
    await shot(page, again, `light-card-${width}-replied`)
  })
}
