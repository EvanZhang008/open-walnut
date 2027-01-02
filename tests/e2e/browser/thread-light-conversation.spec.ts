/**
 * By conversation in the lighter cards (threads_light_card; thread-light-conversation.tsx), at 1510 and 390 px, made-up threads:
 *  1. Over a Request's title one quiet line: its thread and that thread's latest, and the thread's menu. No status,
 *     no red dot, no time of its own.
 *  2. A foot only where the Request holds more than one answer; its "Acknowledge all 2" reads those two and none of the thread's
 *     other Requests, moves nothing, and Undo stands in its seat.
 *  3. What he writes there reads nothing, and stands in the item once.
 *  5. His press there can be taken back wherever that answer is drawn: on its card in the List, and in the item once he is back.
 *  4. What is not for him is two lines at the end, "WIP" and "Done", each with its own under it; both are shut when he comes.
 *  6. A swipe of his finger over the list draws none of its conversations again.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { answer, asksHim, expectInItsRow, footKey, key, looksThrough, moved } from './thread-light-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { startNode } from './thread-reply-card-helpers'
import { T, cleanLook, scroller, seedLook, setScroll, shot, type Look } from './thread-look-helpers'
import { threadsOf } from './thread-sweep-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view', 'threads_light_card']
const WIDTHS = [1510, 390] as const
type Width = (typeof WIDTHS)[number]
const c = (w: Width) => (w === 390 ? 2 : 1)
const ID = (what: 'fence' | 'shed' | 'lamp', w: Width) => `th-0f9${{ fence: 1, shed: 2, lamp: 3 }[what]}${c(w)}0000000`
const TWO = ['The posts are in.', 'The rails come on Friday.'] as const, ONE = 'Two litres of stain are left.', LAMP = 'The lamp is on again.', LATEST = 'Posts are in, the rails come on Friday'
const OPTIONS = [{ id: 'o1', label: 'Green', detail: 'as the gate is', recommended: true }, { id: 'o2', label: 'Black' }]
let look: Look | undefined
let release: RestoreServerFlags | undefined
test.setTimeout(120_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  const now = Date.now(), ago = (min: number) => new Date(now - min * 60_000).toISOString()
  look = await seedLook(request, 'Light conversation', STAMP, ({ thread }) => WIDTHS.flatMap((w) => {
    let n = 0
    const say = (text: string, min: number, more: object = {}) => ({ id: `rp-0f9${c(w)}00000${(++n).toString(16)}`, name: `A${n}`, at: ago(min), filedAt: ago(min), kind: 'answer', text, from: 'answer', placed: true, ...more })
    const asked = (id: string, req: number, title: string, min: number, replies: object[], more: object = {}) => ({ id: `tm-0f9${c(w)}${id}`, at: ago(min), text: `Please ${title.toLowerCase()}.`, asks: title, via: 'chat', readsNothing: true, req, round: 'A', replies, ...more })
    return [
      { ...thread(ID('fence', w), `Back fence ${w}`, [
        asked('0000a1', 1, 'Buy the timber', 90, [say('The timber is here.', 80, { acted: { how: 'ack', at: ago(79) } })], { readAt: ago(79) }),
        asked('0000a2', 2, 'Put up the fence', 9, [say(TWO[0], 8), say(TWO[1], 7)]),
        asked('0000a3', 3, 'Count the stain', 6, [say(ONE, 5)]),
        asked('0000a4', 4, 'Ask about the gate post', 4, []),
      ], 4), latest: LATEST },
      { ...thread(ID('shed', w), `Shed door ${w}`, [asked('0000b1', 1, 'Paint the door', 3, [say('Both paints are on the shelf.', 2, { kind: 'ask', from: 'ask', ask: 'Which colour for the door?', askId: `ak-0f9${c(w)}`, options: ['Green', 'Black'] })])], 2),
        state: 'needs', ask: 'Which colour for the door?', askId: `ak-0f9${c(w)}`, needsAt: ago(2), options: OPTIONS },
      { ...thread(ID('lamp', w), `Porch lamp ${w}`, [asked('0000c1', 1, 'Mend the lamp', 12, [say(LAMP, 11)])], 11) },
    ]
  }) as never)
  release = await holdServerFlags(request, (await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))).walnutHome, { ...TIME_SERVER_ON, threads_request_response: true })
  await startNode(request, look.lead)
})
test.afterAll(async ({ request }) => { await release?.(request); await cleanLook(request, look) })

const items = (page: Page, w: Width, what: 'fence' | 'shed' | 'lamp' = 'fence') => at(page, 'thread-time-item').and(page.locator(`[data-thread-id="${ID(what, w)}"]`))
async function open(page: Page, width: Width): Promise<void> {
  const narrow = width < 500
  await preparePage(page, narrow ? { width: 1256, height: 775, theme: 'light' } : { width, height: 1000, theme: 'light' }, FLAGS)
  await openLead(page, look!.project, T.beds[38]!)
  if (narrow) await page.setViewportSize({ width, height: 844 })
  else await page.getByTestId('org-rail-fullscreen').click()
  await at(page, 'org-threads-view-time').click()
  if (narrow) { await at(page, 'thread-time-way').click(); await page.getByTestId('thread-time-way-menu').getByText('By conversation').click() } else await at(page, 'org-threads-time-conversation').click()
  await expect(items(page, width).first()).toBeVisible()
  await framesDrawn(page, 10)
}
const edge = (l: Locator) => l.evaluate((e) => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom } })

/** What takes his press on an answer back: its Undo where it stands, and in a line he opened a row of its menu. */
async function back(it: Locator): Promise<Locator> {
  const undo = it.getByTestId('thread-ack-stay-undo')
  if (await undo.isVisible()) return undo
  await it.hover()
  await it.getByTestId('org-thread-box-more').click()
  return it.page().getByRole('menuitem', { name: 'Mark unread' })
}

for (const width of WIDTHS) {
  test(`${width}: a quiet line over the Request, a foot where it holds two answers`, async ({ page }) => {
    await open(page, width)
    const two = items(page, width).filter({ hasText: 'Put up the fence' }), one = items(page, width).filter({ hasText: ONE }), door = items(page, width, 'shed')
    for (const item of [two, one, door]) { await expect(item).toHaveCount(1); await expect(item.getByTestId('thread-time-unread')).toHaveCount(0) }
    const from = two.getByTestId('thread-light-from')
    await expect(from).toHaveText(`Back fence ${width} \u00b7 ${LATEST}`)
    const [line, title, menu, name] = await Promise.all([edge(from), edge(two.locator('.org-request-title')), edge(from.getByTestId('org-thread-menu-btn')), edge(from.getByTestId('thread-time-card'))])
    expect([line.bottom <= title.top + 2, Math.abs(name.left - title.left) < 1.5, menu.left > name.right]).toEqual([true, true, true])
    await expect(door.locator('.is-decision'), 'what waits for his decision has its dot').toHaveAttribute('data-needs-him', '')
    await expect(one.getByTestId('org-thread-light-foot')).toBeHidden()
    await expect(door.getByTestId('org-thread-light-foot')).toBeHidden()
    const foot = two.getByTestId('org-thread-light-foot')
    await expect(foot.getByTestId('org-thread-handled'), 'its thread\'s other Requests are items of their own').toHaveCount(0)
    await two.scrollIntoViewIfNeeded()
    await shot(page, two, `light-conversation-${width}`)
    await door.scrollIntoViewIfNeeded()
    await shot(page, door, `light-conversation-${width}-door`)

    await looksThrough(two)
    await foot.scrollIntoViewIfNeeded()
    await framesDrawn(page, 8)
    const still = [from, answer(two, TWO[0]), answer(two, TWO[1]), foot, two.locator('xpath=following-sibling::*[1]')], none = still.map(() => 0)
    const seat = await key(foot, 'Acknowledge all 2').boundingBox()
    expect(await moved(page, still, async () => { await key(foot, 'Acknowledge all 2').click(); await expect(key(foot, 'Undo 2')).toBeVisible() })).toEqual(none)
    expectInItsRow(await key(foot, 'Undo 2').boundingBox(), seat)
    await asksHim(one, ONE)
    await shot(page, two, `light-conversation-${width}-acknowledged`)
    expect(await moved(page, still, async () => { await key(foot, 'Undo 2').click(); await expect(key(foot, 'Acknowledge all 2')).toBeVisible() })).toEqual(none)
    // One of the two read, then to the List and back: it is behind what is handled, can still be taken back, and the foot stands (2026-12-28: both had gone).
    await key(answer(two, TWO[0]), 'Acknowledge').click()
    await expect(key(answer(two, TWO[0]), 'Undo')).toBeVisible()
    const tall = (await foot.boundingBox())!.height
    await at(page, 'org-threads-view-list').click()
    await expect(at(page, 'thread-time-item')).toHaveCount(0)
    await at(page, 'org-threads-view-time').click()
    await items(page, width).filter({ hasText: TWO[1] }).locator('[data-testid="org-request-earlier"], [data-testid="org-request-read"]').first().click()
    await expect(answer(two, TWO[0])).toBeVisible()
    expect((await foot.boundingBox())!.height).toBe(tall)
    await expect(footKey(two)).toBeVisible()
    await back(answer(two, TWO[0])).then((l) => l.click())
    await asksHim(two, TWO[0])
    await expect(key(foot, 'Acknowledge all 2')).toBeVisible()
    await foot.scrollIntoViewIfNeeded()
    await framesDrawn(page, 8)

    // Room under the foot for the field: it opens in sight, and no key he types scrolls to it.
    await scroller(page).evaluate((el) => { el.scrollTop += 120 })
    await framesDrawn(page, 8)
    const words = 'Leave a gap for the cat.', over = still.slice(0, 3)
    expect(await moved(page, over, async () => { await footKey(two).click(); await expect(foot.locator('textarea')).toBeFocused(); await page.keyboard.type(words) })).toEqual([0, 0, 0])
    await expect(page.locator('.light-foot-field').filter({ visible: true }), 'the thread has one field').toHaveCount(1)
    // sweep-keys: the field's own Enter
    expect(await moved(page, over, async () => { await page.keyboard.press('Enter'); await expect.poll(async () => (await two.innerText()).split(words).length - 1).toBe(1) })).toEqual([0, 0, 0])
    await expect.poll(async () => JSON.stringify((await threadsOf(page.request, look!.lead)).find((t) => t.id === ID('fence', width))), { timeout: 15_000 }).toContain(words)
    await framesDrawn(page, 20)
    expect((await at(page, 'thread-time-list').innerText()).split(words).length - 1, 'once on the page').toBe(1)
    for (const x of TWO) await asksHim(two, x)
    await shot(page, two, `light-conversation-${width}-sent`)
  })

  test(`${width}: WIP and Done are two lines at the end`, async ({ page }) => {
    await open(page, width)
    await setScroll(page, 1e6)
    const wip = at(page, 'thread-time-rest-wip'), done = at(page, 'thread-time-rest-done')
    await expect(wip).toHaveText(/^WIP\u00b7\d+$/)
    await expect(done).toHaveText(/^Done\u00b7\d+$/)
    for (const line of [wip, done]) await expect(line).toHaveAttribute('aria-expanded', 'false')
    expect((await edge(wip)).bottom).toBeLessThanOrEqual((await edge(done)).top)
    await shot(page, done, `light-conversation-${width}-end`, 60)
    await wip.click()
    await expect(items(page, width).filter({ hasText: 'Ask about the gate post' })).toHaveCount(1)
    await expect(items(page, width).filter({ hasText: 'Buy the timber' })).toHaveCount(0)
    await done.click()
    const line = items(page, width).filter({ hasText: 'Buy the timber' }).getByTestId('thread-time-line')
    await expect(line).toContainText('Buy the timber')
    await expect(line).toContainText(`Back fence ${width}`)
    await line.click()
    await expect(items(page, width).filter({ hasText: 'The timber is here.' })).toHaveCount(1)
  })

  test(`${width}: his press can be taken back in the List and once he is back, till he does`, async ({ page }) => {
    await open(page, width)
    const undo = (l: Locator) => l.getByTestId('thread-ack-stay-undo'), rail = page.locator('[data-testid="org-rail"]'), lines = 'button[data-testid="org-thread-handled"][aria-expanded="false"], button[data-testid="org-thread-box-line"]'
    const pressed = [['lamp', LAMP, 'Mend the lamp'], ['fence', ONE, 'Count the stain']] as const
    for (const [what, words] of pressed) {
      const it = items(page, width, what).filter({ hasText: words })
      await key(answer(it, words), 'Acknowledge').click()
      await expect(undo(answer(it, words)), 'where he pressed it').toHaveText('Undo')
    }
    await at(page, 'org-threads-view-list').click()
    for (const [what, words] of pressed) {
      const card = rail.locator(`[data-testid="org-thread"][data-thread-id="${ID(what, width)}"]:not([data-copy])`)
      await expect(card).toBeVisible()
      for (let i = 0; i < 4 && !(await answer(card, words).isVisible()); i++) { await card.locator(lines).first().click(); await framesDrawn(page, 10) }
      await expect(await back(answer(card, words)), `${words} on its card, opened`).toBeVisible()
      await page.keyboard.press('Escape')
    }
    await at(page, 'org-threads-view-time').click()
    await framesDrawn(page, 20)
    const done = at(page, 'thread-time-rest-done')
    await expect(async () => { await setScroll(page, 1e6); await expect(done).toBeVisible({ timeout: 500 }) }).toPass()
    await done.click()
    for (const [what, words, title] of pressed) {
      const it = items(page, width, what).filter({ hasText: words }), line = items(page, width, what).filter({ hasText: title }).getByTestId('thread-time-line')
      await line.click()
      await expect(await back(answer(it, words)), `${words} back By conversation, opened`).toBeVisible()
      await page.keyboard.press('Escape')
    }
    await (await back(answer(items(page, width, 'lamp'), LAMP))).click()
    await asksHim(items(page, width, 'lamp'), LAMP)
    await expect(answer(items(page, width).filter({ hasText: ONE }), ONE), 'the other press stands').not.toHaveAttribute('data-needs-him', /.*/)
  })
}

test('390: a swipe over the list draws none of its conversations again', async ({ page }) => {
  await page.addInitScript(() => { (window as unknown as { __walnutRenderCounts: Record<string, number> }).__walnutRenderCounts = {} })
  await open(page, 390)
  const list = scroller(page), box = (await list.boundingBox())!, cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true })
  await setScroll(page, 0)
  await framesDrawn(page, 10)
  // A new minute draws the ages on the items: the swipes are over before one.
  await expect.poll(() => Date.now() % 60_000, { timeout: 20_000 }).toBeLessThan(50_000)
  await page.evaluate(() => { (window as unknown as { __walnutRenderCounts: Record<string, number> }).__walnutRenderCounts = {} })
  const x = box.x + box.width / 2, from = Math.min(box.y + box.height, 844) - 30
  for (let swipe = 0; swipe < 3; swipe++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: from }] })
    for (let y = from - 15; y >= box.y + 90; y -= 15) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] }); await framesDrawn(page, 1) }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await framesDrawn(page, 10)
  }
  expect(await list.evaluate((el) => el.scrollTop), 'the list went with his finger').toBeGreaterThan(100)
  const drawn = await page.evaluate(() => (window as unknown as { __walnutRenderCounts: Record<string, number> }).__walnutRenderCounts)
  expect(drawn.OrgThreads ?? 0, 'the list itself heard his finger come and go').toBeGreaterThanOrEqual(3)
  // The card of a task below (its item is named so) is the list's own card, asked of the list at each of its draws.
  expect(Object.entries(drawn).filter(([k]) => k.startsWith('TimeItem@') && !k.endsWith('/card'))).toEqual([])
})
