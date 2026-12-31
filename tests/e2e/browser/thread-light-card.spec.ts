/**
 * The lighter thread card (threads_light_card), at the list's desk width and on a phone: what stands where, and that a press
 * moves nothing.
 *
 *  1. The head names the thread and its latest line, which opens the rest; no status, no "updated". Its menu has what the foot had.
 *  2. A Request is its number, title and plain line; what he is through with opens in place from "1 handled"; his words say who
 *     and when in front of them, two lines of them, then "... More".
 *  3. Acknowledge turns to Undo in its own seat and back; on no frame does an answer, a key or the card under it move.
 *  4. A Reply is one answer's own: what he began there is there after a reload, and what he sent stands under that answer.
 *
 * Made-up threads only.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { answer, key, moved } from './thread-light-helpers'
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
const LONG = 'The gate at the back of the yard does not close again, it was fine on Sunday and now it hits the post every time, so please look at the hinges, the latch and the post, and tell me which one of them moved and what it takes to set it right for good.'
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
    await expect(page.getByTestId('org-thread-menu').getByRole('menuitem')).toHaveText(['Snooze\u2026', 'Keep in Watching', 'Rename', 'Copy link', 'Mark unread'])
    await page.keyboard.press('Escape')

    const request = card.locator('[data-request]').first(), title = request.locator('.org-request-title')
    await expect(title).toContainText(`Request 1 Find where the gate sticks ${ABOUT}`)
    await expect(request).not.toContainText(/No reply yet/i)
    await expect(answer(card, SAID[0])).toHaveCount(0)
    await title.getByTestId('org-request-earlier').click()
    await expect(answer(card, SAID[0])).toContainText('Acknowledged')
    await expect(key(answer(card, SAID[0]), 'Undo')).toBeVisible()
    await title.getByTestId('org-request-earlier').click()
    await expect(answer(card, SAID[0])).toHaveCount(0)

    const mine = request.locator('.org-request-mine'), bubble = mine.getByTestId('org-thread-bubble')
    await expect(mine.locator('.org-request-lead')).toContainText('You \u00b7')
    const tall = (await bubble.boundingBox())!.height
    expect(tall, 'two lines of his words at most').toBeLessThanOrEqual(53)
    if (width === 390) {
      await mine.getByTestId('org-request-more').click()
      expect((await bubble.boundingBox())!.height).toBeGreaterThan(100)
    }
    // One row under each answer: what it is at the left, his keys at the right, Acknowledge last.
    const row = answer(card, SAID[1]).locator('.org-request-foot'), edge = (l: Locator) => l.evaluate((e) => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, mid: (r.top + r.bottom) / 2 } })
    const [r, says, more, reply, ack] = await Promise.all([edge(row), edge(row.locator('.org-request-says')), edge(row.getByTestId('org-thread-box-more')), edge(key(row, 'Reply')), edge(key(row, 'Acknowledge'))])
    expect([says.right < more.left, more.right < reply.left, reply.right <= ack.left, Math.abs(ack.right - r.right) < 1]).toEqual([true, true, true, true])
    for (const x of [says, more, reply, ack]) expect(Math.abs(x.mid - (says.mid))).toBeLessThan(2)
    await shot(page, card, `light-card-${width}`)
  })

  test(`${width}: Acknowledge and Undo in one seat, nothing moves`, async ({ page }) => {
    const card = await open(page, width, 'press'), one = answer(card, SAID[1]), two = answer(card, SAID[2])
    const seat = (await key(one, 'Acknowledge').boundingBox())!
    const watched = [card.getByTestId('org-thread-head'), one, two, key(one, 'Reply'), key(two, 'Reply'), one.locator('.org-request-words'), card.locator('xpath=following-sibling::*[1]')]
    const still = watched.map(() => 0)
    expect(await moved(page, watched, async () => { await key(one, 'Acknowledge').click(); await expect(key(one, 'Undo')).toBeVisible(); await expect(one).toContainText('Acknowledged') })).toEqual(still)
    expect(await key(one, 'Undo').boundingBox()).toEqual(seat)
    await shot(page, card, `light-card-${width}-pressed`)
    expect(await moved(page, watched, async () => { await key(two, 'Acknowledge').click(); await expect(key(two, 'Undo')).toBeVisible() })).toEqual(still)
    // What it says when it is drawn anew. On a phone the name has the whole line: its grey says it.
    await expect(card.getByTestId('org-thread-state-word').filter({ visible: true })).toHaveText(['Done'])
    await expect(key(one, 'Undo'), 'each keeps its own Undo').toBeVisible()
    await shot(page, card, `light-card-${width}-handled`)
    expect(await moved(page, watched, async () => { await key(one, 'Undo').click(); await expect(key(one, 'Acknowledge')).toBeVisible() })).toEqual(still)
    await expect(one).toContainText('Needs you')
    await expect(two).toContainText('Acknowledged')
  })

  test(`${width}: a Reply is its answer's own`, async ({ page }) => {
    const card = await open(page, width, 'reply'), one = answer(card, SAID[1]), two = answer(card, SAID[2])
    await key(one, 'Reply').click()
    await expect(one.getByTestId('org-thread-box-reply-field')).toBeVisible()
    await page.keyboard.type('Does it hold in the wind?')
    await expect(two.getByTestId('org-thread-box-reply-field')).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => JSON.stringify(localStorage)), { message: 'his words are kept' }).toContain('Does it hold in the wind?')
    if (width > 500) await page.getByTestId('org-rail-fullscreen').click()
    const again = await open(page, width, 'reply'), here = answer(again, SAID[1])
    await expect(here.locator('textarea')).toHaveValue('Does it hold in the wind?')
    await here.locator('textarea').click()
    const rest = [answer(again, SAID[2]), again.locator('xpath=following-sibling::*[1]')]
    expect(await moved(page, rest, async () => { await page.keyboard.press('Enter'); await expect(here.getByTestId('org-thread-box-reply-sent')).toContainText(/You \u00b7 .*Does it hold in the wind\?/) })).toEqual([0, 0])
    await expect(here).toContainText('Replied', { timeout: 15_000 })
    expect((await again.innerText()).split('Does it hold in the wind?').length - 1, 'his words once').toBe(1)
    // His words stand under the answer he wrote to; they are about the whole Request, and read each answer of it he had before him (request-replied.ts).
    await expect(answer(again, SAID[2]), 'the other answer of the Request').toContainText('Replied')
    await expect(answer(again, SAID[2]).getByText('Does it hold in the wind?'), 'his words are not under it').toHaveCount(0)
    await expect(key(again.locator('xpath=following-sibling::*[1]'), 'Acknowledge').first(), 'another thread is his to read').toBeVisible()
    await shot(page, again, `light-card-${width}-replied`)
  })
}
