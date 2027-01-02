/**
 * The bar over lighter cards says where he is (threads_light_card; ThreadLightWhere.tsx, light-where.ts), at 1510 and 390 px, in List,
 * By thread and By conversation, made-up threads with long names, scrolled with the wheel:
 *  1. once a card's head has left the top, the thread's name, and once a Request's title has left too, that Request; neither at the
 *     list's start, nor once the head is back;
 *  2. as it comes and goes no card of the list moves; it is one line, a line of its own under the bar at 390;
 *  3. a press opens the card's Requests that wait for him; one of them, "Top of this card" and the bar's own keys each bring their
 *     place under the bar and the room of that line.
 *  4. an answer that comes to that card while its head is out of sight is "1 new" there too, nothing moves, and a press goes to it.
 * With the switch off none of it is there.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { moved } from './thread-light-helpers'
import { nodeSays, startNode } from './thread-reply-card-helpers'
import { T, cleanLook, scroller, seedLook, setScroll, type Look } from './thread-look-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const OUT = process.env.LIGHT_WHERE_OUT ?? 'test-results/thread-light-where'
const FLAGS = [...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view', 'threads_light_card']
const WIDTHS = [1510, 390] as const, VIEWS = ['list', 'thread', 'conversation'] as const
type View = (typeof VIEWS)[number]
const NAME = 'The raised beds along the south wall: the boards, the soil and the netting, all of it ready before the frost'
const ASKS = ['Choose the boards', 'Order the soil and find out where the truck can stand while it is unloaded', 'Put the netting up'] as const
const ID = 'th-0f9500000000'
let look: Look | undefined, release: RestoreServerFlags | undefined
test.setTimeout(180_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  fs.mkdirSync(OUT, { recursive: true })
  const now = Date.now(), ago = (min: number) => new Date(now - min * 60_000).toISOString()
  look = await seedLook(request, 'Light where', STAMP, ({ thread }) => [
    thread(ID, NAME, ASKS.map((title, i) => ({
      id: `tm-0f950000000${i + 1}`, at: ago(40 - i * 10), text: `Please ${title.toLowerCase()}.`, asks: title, via: 'chat', readsNothing: true, req: i + 1, round: 'A',
      replies: Array.from({ length: 6 }, (_, k) => ({ id: `rp-0f950000${i + 1}0${k}`, name: `A${i * 6 + k + 1}`, at: ago(39 - i * 10 - k), filedAt: ago(39 - i * 10 - k), kind: 'answer', from: 'answer', placed: true, text: `Part ${i + 1}.${k + 1} is settled.\n\nIt was looked at twice.` })),
    })), 1),
  ] as never)
  release = await holdServerFlags(request, (await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))).walnutHome, { ...TIME_SERVER_ON, threads_request_response: true })
  await startNode(request, look.lead)
})
test.afterAll(async ({ request }) => { await release?.(request); await cleanLook(request, look) })

const where = (p: Page) => at(p, 'thread-light-where')
async function open(page: Page, width: number, view: View, flags = FLAGS, off: string[] = []): Promise<void> {
  const narrow = width < 500
  await preparePage(page, narrow ? { width: 1256, height: 775, theme: 'light' } : { width, height: 1000, theme: 'light' }, flags, off)
  await openLead(page, look!.project, T.beds[38]!)
  if (narrow) await page.setViewportSize({ width, height: 844 })
  else await page.getByTestId('org-rail-fullscreen').click()
  if (view !== 'list') {
    await at(page, 'org-threads-view-time').click()
    if (view === 'conversation') { if (narrow) { await at(page, 'thread-time-way').click(); await page.getByTestId('thread-time-way-menu').getByText('By conversation').click() } else await at(page, 'org-threads-time-conversation').click() }
  }
  await expect(part(page, 1, 1)).toBeVisible()
  await framesDrawn(page, 10)
}
/** One answer, by the words only it has. */
const part = (p: Page, request: number, k: number): Locator => p.locator('[data-testid="org-rail"] [data-testid="org-request-response"]').filter({ hasText: `Part ${request}.${k} is settled` }).first()
/** Turns the wheel over the list until the top of `el` stands `under` px below the bar. */
async function wheelTo(page: Page, el: Locator, under = 40): Promise<void> {
  const list = (await scroller(page).boundingBox())!
  await page.mouse.move(list.x + list.width / 2, list.y + list.height * 0.7)
  for (let i = 0; i < 60; i++) {
    const off = await el.evaluate((x) => x.getBoundingClientRect().top - document.querySelector('[data-testid="org-rail"] [data-thread-list-bar]')!.getBoundingClientRect().bottom) - under
    if (Math.abs(off) <= 2) break
    await page.mouse.wheel(0, Math.max(-260, Math.min(260, off)))
    await framesDrawn(page, 3)
  }
  await framesDrawn(page, 6)
}
/** From here on, the most any card's own place in the list was off on any frame. */
const watchPlaces = (page: Page) => page.evaluate(() => {
  const w = window as Window & { off?: number }, box = document.querySelector('[data-testid="org-rail"] .org-rail-body')!
  const cards = [...box.querySelectorAll('.org-thread, .thread-time-item')].slice(0, 12), read = () => cards.map((c) => c.getBoundingClientRect().top + box.scrollTop), was = read()
  w.off = 0
  const go = () => { read().forEach((y, i) => { if (cards[i]!.isConnected) w.off = Math.max(w.off!, Math.abs(y - was[i]!)) }); requestAnimationFrame(go) }
  go()
})
const off = (page: Page) => page.evaluate(() => Math.round((window as Window & { off?: number }).off! * 10) / 10)
/** Where the room for that line ends, under the bar; the line itself, and whether it is one line in it. */
const line = (page: Page) => where(page).evaluate((el) => {
  const bar = el.closest('[data-thread-list-bar]')!.getBoundingClientRect(), r = el.getBoundingClientRect(), box = el.parentElement!.getBoundingClientRect()
  return { top: r.top - bar.bottom, bottom: r.bottom - bar.bottom, height: r.height, inside: r.left >= box.left - 0.5 && r.right <= box.right + 0.5, tall: Math.max(...[...el.querySelectorAll('.thread-light-where-name, .thread-light-where-request')].map((s) => s.getBoundingClientRect().height)) }
})

for (const width of WIDTHS) for (const view of VIEWS) test(`${width} ${view}: the bar names the thread and the Request he reads, and nothing moves for it`, async ({ page }) => {
  await open(page, width, view)
  const narrow = width < 500
  await expect(where(page), 'the list\'s start').toBeHidden()
  await watchPlaces(page)
  // The name alone while the Request's title stands under it; By conversation, a Request is an item of its own.
  const title = page.locator('[data-testid="org-rail"] [data-testid="org-request-asks"]').filter({ hasText: ASKS[0] }).first()
  await wheelTo(page, title, (narrow ? 28 : 0) + (view === 'conversation' ? 4 : 20))
  await expect(where(page)).toBeVisible()
  await expect(where(page)).toContainText(NAME)
  await expect(where(page), 'its title is in sight').not.toContainText(ASKS[0]!)
  for (const [r, k] of [[1, 3], [2, 4], [3, 2]] as const) {
    await wheelTo(page, part(page, r, k))
    await expect(where(page)).toContainText(NAME)
    await expect(where(page)).toContainText(ASKS[r - 1]!)
    const key = where(page).getByRole('button')
    await expect(key).toHaveAttribute('title', `${NAME} \u00b7 ${ASKS[r - 1]}`)
    await expect(key).toHaveAccessibleName(new RegExp(`${NAME}.*${ASKS[r - 1]}`))
    const l = await line(page)
    expect(l.tall, 'one line').toBeLessThan(24)
    expect(l.inside).toBe(true)
    if (narrow) { expect(l.height).toBe(30); expect(Math.abs(l.top + 2)).toBeLessThanOrEqual(1) } else expect(l.bottom, 'in the bar itself').toBeLessThanOrEqual(0)
    expect(await where(page).evaluate((el) => [...el.querySelectorAll('.thread-light-where-name, .thread-light-where-request')].every((s) => s.getBoundingClientRect().width > 24)), 'each has room for some of it').toBe(true)
    // Its number and a word of it at least: "R..." named no Request.
    expect(await where(page).locator('.thread-light-where-request').evaluate((el) => el.getBoundingClientRect().width), 'the Request can be told').toBeGreaterThan(90)
    // Beside a long thread name a short Request showed one letter.
    // At 1510 By thread and By conversation the bar holds two keys more, and 15 px of it are not to be had: the name has given all of its own (2em) first.
    if (r === 1) {
      const [cut, name] = await where(page).evaluate((el) => { const q = el.querySelector('.thread-light-where-request')!, n = el.querySelector('.thread-light-where-name')!; return [q.scrollWidth - q.clientWidth, n.getBoundingClientRect().width - 2 * parseFloat(getComputedStyle(n).fontSize)] as const })
      if (view === 'list' || narrow || cut! <= 1) expect(cut, 'a short Request is whole').toBeLessThanOrEqual(1)
      else { expect(name, 'the name gave its room first').toBeLessThanOrEqual(1); expect(cut).toBeLessThanOrEqual(16) }
    }
    await page.screenshot({ path: `${OUT}/${width}-${view}-${r}.png` })
  }
  await wheelTo(page, part(page, 1, 1).locator('xpath=ancestor::*[contains(@class,"org-thread ") or contains(@class,"thread-time-item")][1]'), narrow ? 36 : 8)
  await expect(where(page), 'the head is back').toBeHidden()
  expect(await off(page), '0 px').toBe(0)

  // A press: the card's Requests that wait for him.
  await wheelTo(page, part(page, 2, 4))
  await where(page).getByRole('button').click()
  const menu = page.getByTestId('thread-light-where-menu'), rows = menu.getByRole('menuitem')
  await expect(rows).toHaveText(['Top of this card', ...(view === 'conversation' ? [ASKS[1]] : ASKS).map((x) => new RegExp(`^${x}\\s*6 to acknowledge`))])
  const key = (await where(page).getByRole('button').boundingBox())!, under = (await menu.boundingBox())!
  expect(under.x < key.x + key.width && under.x + under.width > key.x && under.y >= key.y + key.height - 1 && under.y < key.y + key.height + 12, 'right under the key').toBe(true)
  await expect(rows.nth(view === 'conversation' ? 1 : 2).locator('small'), 'a long title leaves the count its room').toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: `${OUT}/${width}-${view}-menu.png` })
  const last = view === 'conversation' ? 2 : 3
  await rows.last().click()
  await expect(menu).toHaveCount(0)
  /** `el`, brought there by a jump, under the bar and the room of its line, and near it: it, or what it is about over it (its Request, its card). */
  const landed = async (el: Locator, what: string) => {
    const room = await page.locator('[data-testid="org-rail"] [data-thread-list-bar]').evaluate((b) => Number(b.getAttribute('data-bar-line')) || 0)
    expect(room).toBe(narrow ? 28 : 0)
    // At the list's start, its card's name in sight, that line is not there and covers nothing: the card stands clear of the bar alone.
    await expect.poll(async () => { const need = (await where(page).isVisible()) ? room : 0, ys = await el.evaluate((x) => { const end = document.querySelector('[data-testid="org-rail"] [data-thread-list-bar]')!.getBoundingClientRect().bottom; return [x, x.closest('.is-request'), x.closest('.org-thread:not(.thread-decision-only), .thread-time-item')].map((e) => (e ? e.getBoundingClientRect().top - end : -1e4)) }); return ys[0]! >= need - 0.5 && ys.some((y) => y >= need - 0.5 && y <= room + 24) }, { message: what }).toBe(true)
  }
  const request = part(page, last, 1).locator('xpath=ancestor::*[contains(@class,"is-request")][1]'), card = part(page, last, 1).locator('xpath=ancestor::*[contains(@class,"org-thread ") or contains(@class,"thread-time-item")][1]')
  // In the short list a phone has over the chat the title, his words and the answer are more than fits: there the answer itself comes to the top, and the bar says the Request.
  await landed(narrow ? part(page, last, 1) : request, 'the Request it names')
  await wheelTo(page, part(page, last, 4))
  await where(page).getByRole('button').click()
  await rows.first().click()
  await landed(card, 'the top of the card')
  await expect(where(page)).toBeHidden()
  // The bar's own key, from the middle of the card.
  await wheelTo(page, part(page, last, 3))
  await at(page, 'thread-sweep-ack').click()
  await landed(page.locator('[data-testid="org-rail"] [data-light-here]'), 'the next to acknowledge')
})

test('with the switch off the bar has no such line', async ({ page }) => {
  await open(page, 390, 'list', FLAGS.filter((x) => x !== 'threads_light_card'), ['threads_light_card'])
  await setScroll(page, 900)
  await expect(where(page)).toHaveCount(0)
  await expect(page.locator('[data-bar-line]')).toHaveCount(0)
})

for (const width of [390, 1510] as const) test(`${width}: what comes while he reads the middle of a card is told in the bar, and a press goes to it`, async ({ page }) => {
  await open(page, width, 'list')
  await wheelTo(page, part(page, 2, 3))
  await expect(where(page)).toContainText(ASKS[1]!)
  const news = page.getByTestId('thread-light-new'), said = `The netting is up, seen at ${width}.`, he = where(page).locator('button').first(), start = (await he.boundingBox())!
  await expect(news).toBeHidden()
  const still = [part(page, 2, 3), part(page, 2, 4), page.locator('[data-testid="org-rail"] [data-thread-list-bar]')]
  expect(await moved(page, still, async () => { await nodeSays(page.request, look!.lead, ID, { state: 'answered', reply: said, latest: 'The netting is up' }); await expect(news).toBeVisible() })).toEqual([0, 0, 0])
  await expect(page.getByText(said)).toHaveCount(0)
  const name = (await he.boundingBox())!, key = (await news.boundingBox())!, bar = (await page.locator('[data-testid="org-rail"] .thread-light-keys-line').boundingBox())!
  expect([name.x, name.y, name.height], 'the name stands where it stood').toEqual([start.x, start.y, start.height])
  // A row with no room for both gives "New" the seat of the name, which waits; elsewhere it is beside it, and in a narrow one over the line that says it.
  if (await he.isVisible()) expect(key.x >= name.x + name.width - 0.5 || key.x + key.width <= name.x + 0.5 || key.y + key.height <= name.y + 0.5, 'beside it').toBe(true)
  expect(key.y >= bar.y - 0.5 && key.y + key.height <= bar.y + bar.height + 0.5, 'in the line of the counts, which stays').toBe(true)
  await news.click({ trial: true })
  await page.screenshot({ path: `${OUT}/${width}-news.png` })
  await news.click()
  await expect(page.locator('[data-testid="org-rail"] [data-testid="org-request-response"]').filter({ hasText: said })).toBeInViewport()
  await expect(news).toBeHidden()
  await page.screenshot({ path: `${OUT}/${width}-news-shown.png` })
})
