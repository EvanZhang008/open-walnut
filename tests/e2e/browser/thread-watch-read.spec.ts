/**
 * What a watched thread shows when it is opened, and when its red dot goes (experiment threads_watch_bar; ThreadWatchBar.tsx,
 * WatchedCard.tsx, land-on-decision.ts). A long thread opens at the new words, clear of what is pinned over and under them; an
 * action on the card in the list, or reading while it is open, puts the dot out; a merged thread leaves the bar.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { mockSession, open as openChat, waitForWs } from './mock-session-harness'
import { pinPageFlags } from './page-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { RAIL, openLead, preparePage } from './thread-leave-stay-helpers'
import { SHOTS, T, cleanLook, seedLook, type Look } from './thread-look-helpers'
import { nodeSays } from './thread-reply-card-helpers'
import { TIME_FLAGS, TIME_SERVER_ON } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const LONG = 'th-0f8100000000', ASKS = 'th-0f8200000000', SHORT = 'th-0f8300000000', GONE = 'th-0f8400000000', INTO = 'th-0f8500000000', BEANS = 'th-0f8600000000', GATE = 'th-0f8700000000', FENCE = 'th-0f8800000000', CANS = 'th-0f8900000000', TILES = 'th-0f8a00000000', LATE = 'th-0f8b00000000', FERNS = 'th-0f8e00000000', ROSES = ['th-0f8c00000000', 'th-0f8d00000000'] as const
const PARA = 'The bed by the wall dries first, so it takes the water before the others. '
let look: Look | undefined, release: RestoreServerFlags | undefined
test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  const watched = { watched: { at: new Date(Date.now() - 9e6).toISOString(), by: 'human' } }
  // One clock for the whole seed: read twice, a mark falls a millisecond after the message it names, which is then not new.
  const now = Date.now(), ago = (min: number) => new Date(now - min * 60_000).toISOString()
  look = await seedLook(request, 'Watch read', STAMP, ({ q, thread }) => [
    { ...thread(LONG, 'Water the beds', Array.from({ length: 6 }, (_, i) => q(90 - i * 10, `Which bed is number ${i + 1}?`, PARA.repeat(9))), 40), ...watched },
    { ...thread(ASKS, 'The old alarm', Array.from({ length: 4 }, (_, i) => q(80 - i * 10, `What did night ${i + 1} say?`, PARA.repeat(9))), 41), ...watched },
    { ...thread(SHORT, 'Order the bulbs', [q(50, 'How many?', 'Forty of them.')], 42), ...watched },
    { ...thread(GONE, 'Fix the hose', [q(51, 'Is it cut?', 'In one place.')], 43), ...watched },
    { ...thread(BEANS, 'Stake the beans', [q(53, 'How tall?', 'Two metres.')], 45), ...watched },
    { ...thread(GATE, 'Hang the gate', [q(54, 'How is the gate?', PARA.repeat(13))], 46), ...watched },
    { ...thread(FENCE, 'Paint the fence', [q(55, 'How is the fence?', 'One coat is on.')], 47), ...watched },
    { ...thread(CANS, 'Fill the cans', [q(56, 'How many cans?', 'Two of them.')], 48), ...watched },
    { ...thread(TILES, 'Lay the tiles', [q(57, 'Which tiles?', 'The grey ones.')], 49), ...watched },
    { ...thread(FERNS, 'Move the ferns', [q(59, 'Are they moved?', 'Half of them.', true)], 53), ...watched },
    ...ROSES.map((id, i) => ({ ...thread(id, `Dig the rose bed ${i + 1}`, [q(70, 'Is the water on?', PARA.repeat(5)), q(58, 'What does the soil say?', 'Not tested yet.')], 51 + i), ...watched })),
    // As a turn's end files its answer: said twelve seconds before it was filed (its marks: core/org/thread-watch-stamp.ts).
    { ...thread(LATE, 'Dig the pond', [...Array.from({ length: 5 }, (_, i) => q(90 - i * 10, `How deep is end ${i + 1}?`, PARA.repeat(9))), { ...q(3, 'Is it dug?', ''), answer: { text: 'The pond is dug.', at: ago(2), filedAt: ago(1.8), part: true } }], 50), watched: { at: ago(150), by: 'human', newsAt: ago(1.8), newsFrom: ago(2), seenAt: ago(5) } },
    { ...thread(INTO, 'Fix the pump', [q(52, 'Does it run?', 'It hums.')], 44) },
  ])
  release = await holdServerFlags(request, (await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))).walnutHome, TIME_SERVER_ON)
})
test.afterAll(async ({ request }) => { await release?.(request); await cleanLook(request, look) })

const at = (page: Page, id: string) => page.locator(`${RAIL} [data-testid="${id}"]`)
const card = (page: Page, id: string) => page.locator(`${RAIL} [data-testid="org-thread"][data-thread-id="${id}"]`).first()
const key = (page: Page, id: string) => page.locator(`${RAIL} [data-testid="thread-watch-open"][data-thread-id="${id}"]`)
const shot = async (page: Page, name: string) => { if (SHOTS) { await framesDrawn(page, 6); await page.screenshot({ path: `${SHOTS}/${name}.png` }) } }
const open = async (page: Page, width: number, ...more: string[]) => {
  await preparePage(page, { width, height: 950, theme: 'light' }, [...TIME_FLAGS, 'threads_time_view', 'threads_conversation_status', 'threads_request_response', 'threads_watch_bar', ...more])
  await openLead(page, look!.project, SHORT)
  await page.getByTestId('org-rail').getByRole('button', { name: 'Full screen', exact: true }).click()
}
/** A point of `words` is what he would press there: nothing pinned lies over it, at its first line's start. */
const clear = (words: Locator) => words.evaluate((el) => { const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.left + 6, r.top + Math.min(8, r.height / 2)); return !!hit && (el.contains(hit) || hit.contains(el)) })

/** A phone has one key for all of them: his card from its menu. */
const onPhone = async (page: Page, name: string) => {
  await page.setViewportSize({ width: 390, height: 844 })
  // Once the bar has found how many names fit: none beside the view keys, one where those have a line of their own.
  await framesDrawn(page, 12)
  const own = page.locator(`${RAIL} [data-testid="thread-watch-open"]:visible`).filter({ hasText: name })
  if (await own.count()) await own.click()
  else {
    await at(page, 'thread-watch-more').click()
    await page.getByTestId('thread-watch-menu').getByRole('menuitem').filter({ hasText: name }).click()
  }
  await expect(page.getByTestId('thread-watch-card')).toBeVisible()
  await framesDrawn(page, 20)
}

test('a long thread opens at the new words, and its close key stays as he scrolls', async ({ page, request }) => {
  await open(page, 2300)
  await nodeSays(request, look!.lead, LONG, { state: 'answered', reply: 'All six beds are wet now.' })
  await expect(key(page, LONG)).toHaveAttribute('data-news', '')
  await key(page, LONG).click()
  const float = page.getByTestId('thread-watch-card'), words = float.getByText('All six beds are wet now.').last()
  await expect(words).toBeInViewport({ ratio: 0.9 })
  await framesDrawn(page, 20)
  await shot(page, 'read-1-long')
  expect(await clear(words), 'nothing lies over it').toBe(true)
  await expect(key(page, LONG)).not.toHaveAttribute('data-news', '')
  expect(await float.getByTestId('thread-watch-close').evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) }), 'the close key in sight').toBe(true)
  await float.getByTestId('thread-watch-close').click()
  await expect(float).toHaveCount(0)
  // Nothing new: at the first he has not read, never past it.
  await key(page, LONG).click()
  await expect(float.getByText('Which bed is number 1?').last()).toBeInViewport()
})

// 2026-12-29: the room laid under its messages grew by itself for as long as the card was open, 570,000 px of nothing to scroll through.
for (const light of [false, true]) test(`an open card keeps its height, and ends at its last message${light ? ', lighter cards' : ''}`, async ({ page }) => {
  await open(page, 1568, ...(light ? ['threads_light_card'] : []))
  const float = page.getByTestId('thread-watch-card')
  for (const width of [1568, 390]) {
    // By its own key, or the eye's menu where the bar has no room for names (lighter cards beside the column of places).
    await openAt(page, width, LONG, 'Water the beds')
    await expect(float.getByText('Which bed is number 1?').last()).toBeInViewport()
    await framesDrawn(page, 30)
    const tall = await float.evaluate((el) => el.scrollHeight)
    await framesDrawn(page, 120)
    expect(await float.evaluate((el) => el.scrollHeight), `${width} px: it does not grow`).toBe(tall)
    await float.hover()
    await page.mouse.wheel(0, 100_000)
    await framesDrawn(page, 30)
    expect(await float.evaluate((el) => el.scrollHeight), `${width} px: nor as he scrolls`).toBeLessThanOrEqual(tall)
    await expect(float.locator('[data-request]').last(), `${width} px: its end is a message`).toBeInViewport()
    await shot(page, `read-9-end-${light ? 'light-' : ''}${width}`)
    await float.getByTestId('thread-watch-close').click()
    await expect(float).toHaveCount(0)
  }
})

test('a phone opens a long decision with its question in sight', async ({ page, request }) => {
  await open(page, 1256)
  await nodeSays(request, look!.lead, ASKS, { state: 'needs', reply: `Do we take the old alarm off? ${PARA.repeat(6)}`, ask: 'Do we take the old alarm off?', user_kind: 'user_own', user_kind_why: 'It is his alarm.', options: [{ label: 'Take it off', recommended: true }, { label: 'Leave it' }] })
  await page.setViewportSize({ width: 390, height: 844 })
  const all = at(page, 'thread-watch-more')
  await expect(all).toHaveAttribute('data-news', '')
  await all.click()
  await page.getByTestId('thread-watch-menu').getByRole('menuitem').filter({ hasText: 'The old alarm' }).click()
  const float = page.getByTestId('thread-watch-card')
  await expect(float.getByText('Take it off').first()).toBeInViewport({ ratio: 0.9 })
  await framesDrawn(page, 20)
  await shot(page, 'read-2-phone-decision')
  expect(await clear(float.locator('[data-kind="decision"]').first())).toBe(true)
})

test('what he does on the card, and what he sees while it is open, puts the dot out', async ({ page, request }) => {
  await open(page, 2300)
  await nodeSays(request, look!.lead, SHORT, { state: 'answered', reply: 'They come on Friday.' })
  await expect(key(page, SHORT)).toHaveAttribute('data-news', '')
  // A key for several reads those that were on the screen: the card is brought there first.
  await card(page, SHORT).scrollIntoViewIfNeeded()
  await card(page, SHORT).getByRole('button', { name: /^Acknowledge all/ }).last().click()
  await expect(key(page, SHORT), 'acknowledged in the list').not.toHaveAttribute('data-news', '')

  await key(page, SHORT).click()
  const float = page.getByTestId('thread-watch-card')
  await expect(float).toBeVisible()
  await nodeSays(request, look!.lead, SHORT, { state: 'answered', reply: 'The van is at the gate.' })
  await expect(float.getByText('The van is at the gate.').first()).toBeInViewport()
  await expect(key(page, SHORT)).toHaveAttribute('data-news', '')
  await page.keyboard.press('Escape')
  await expect(float).toHaveCount(0)
  await expect(key(page, SHORT), 'it came while he had it open').not.toHaveAttribute('data-news', '')
})

test('on a phone words under the pinned rows of their Request are not seen, and a half typed reply opens in sight', async ({ page, request }) => {
  await open(page, 1256)
  await onPhone(page, 'Hang the gate')
  const float = page.getByTestId('thread-watch-card'), words = float.getByText('The latch is on too.').last(), all = at(page, 'thread-watch-more'), close = async () => { await float.getByTestId('thread-watch-close').click(); await expect(float).toHaveCount(0) }
  await nodeSays(request, look!.lead, GATE, { state: 'answered', reply: 'The latch is on too.' })
  await expect(words).toBeAttached()
  await framesDrawn(page, 20)
  await shot(page, 'read-10-covered')
  expect(await clear(words), 'what is pinned under it lies over it').toBe(false)
  await close()
  await page.setViewportSize({ width: 2300, height: 950 })
  await expect(key(page, GATE), 'never seen').toHaveAttribute('data-news', '')
  // Opened again he sees it.
  await onPhone(page, 'Hang the gate')
  expect(await clear(words)).toBe(true)
  // What comes while it is open and he has in sight is seen, whichever way he goes: here to the next thread, from the same menu.
  await nodeSays(request, look!.lead, GATE, { state: 'answered', reply: 'The hinge is oiled.' })
  const oiled = float.getByText('The hinge is oiled.').last()
  await expect(oiled).toBeAttached()
  await framesDrawn(page, 10)
  expect(await clear(words), 'what he reads stays where it is').toBe(true)
  await float.hover()
  await page.mouse.wheel(0, 100_000)
  await framesDrawn(page, 10)
  expect(await clear(oiled)).toBe(true)
  await onPhone(page, 'Order the bulbs')
  await close()
  await page.setViewportSize({ width: 2300, height: 950 })
  await expect(key(page, GATE)).not.toHaveAttribute('data-news', '')
  // One message and what he began to answer it with: both in sight.
  await onPhone(page, 'Paint the fence')
  await float.getByTestId('org-thread-box-reply').first().click()
  await page.keyboard.type('Oil it')
  await close()
  await expect(all).toBeVisible()
  await onPhone(page, 'Paint the fence')
  const field = float.getByTestId('org-thread-box-follow').locator('textarea, [contenteditable="true"]').first()
  await expect(field).toHaveText('Oil it')
  await shot(page, 'read-11-half-typed')
  expect(await clear(field), 'his half typed words are not under the card\'s last rows').toBe(true)
  expect(await clear(float.getByText('One coat is on.').last()), 'nor is what they answer').toBe(true)
})

// Nothing new since: opened at the card's first message, what he had begun to write under its last one was far below, as if lost.
for (const light of [false, true]) for (const width of [1568, 390]) test(`a reply he half typed at the end of a long card is what it opens at again, ${width} px${light ? ', lighter cards' : ''}`, async ({ page }) => {
  await open(page, 1568, ...(light ? ['threads_light_card'] : []))
  const float = page.getByTestId('thread-watch-card'), said = `Oil it ${width}${light ? ' light' : ''}`
  await openAt(page, width, LONG, 'Water the beds')
  await float.getByTestId('org-thread-box-reply').last().click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type(said)
  await float.getByTestId('thread-watch-close').click()
  await expect(float).toHaveCount(0)
  await openAt(page, width, LONG, 'Water the beds')
  const field = float.getByTestId('org-thread-box-follow').locator('textarea').last()
  await expect(field).toHaveValue(said)
  await shot(page, `read-18-half-${light ? 'light-' : ''}${width}`)
  await expect(field).toBeInViewport({ ratio: 0.99 })
  expect(await clear(field), 'under nothing pinned').toBe(true)
  // Escape typed in it closes the pop-up alone: the full screen window under it took the same one.
  const full = page.locator('.open-walnut-fullscreen-backdrop'), was = await full.count()
  expect(was, 'the list is full screen').toBeGreaterThan(0)
  await field.click()
  await page.keyboard.press('Escape')
  await expect(float).toHaveCount(0)
  await framesDrawn(page, 20)
  await expect(full, 'the window stays').toHaveCount(was)
  await expect(page.locator(RAIL)).toBeVisible()
  await openAt(page, width, LONG, 'Water the beds')
  await expect(field, 'and his words are kept').toHaveValue(said)
})

test('a lighter card opened at new words says whose they are, once its own name is out of sight', async ({ page, request }) => {
  await open(page, 1256, 'threads_light_card')
  await nodeSays(request, look!.lead, LONG, { state: 'answered', reply: 'The third bed is dry again.' })
  await onPhone(page, 'Water the beds')
  const float = page.getByTestId('thread-watch-card'), name = float.getByTestId('thread-ref-name')
  await expect(float.getByText('The third bed is dry again.').last()).toBeInViewport()
  await expect(name).toHaveText('Water the beds')
  await expect(name).toBeInViewport({ ratio: 0.9 })
  await shot(page, 'read-12-name')
  await float.hover()
  await page.mouse.wheel(0, -100_000)
  await expect(name, 'the card says it itself').toHaveCount(0)
})

test('a choice and a reply of his in the list put the dot out', async ({ page, request }) => {
  await open(page, 2300)
  const own = card(page, BEANS), lit = async (patch: Record<string, unknown>) => { await nodeSays(request, look!.lead, BEANS, patch); await expect(key(page, BEANS)).toHaveAttribute('data-news', '') }
  await lit({ state: 'answered', reply: 'The bed is dug.' })
  await own.getByRole('button', { name: /^Acknowledge/ }).last().click()
  await expect(key(page, BEANS)).not.toHaveAttribute('data-news', '')
  await lit({ state: 'needs', reply: 'Do we order ten more?', ask: 'Do we order ten more?', user_kind: 'user_own', user_kind_why: 'It is his garden.', options: [{ label: 'Ten more', recommended: true }, { label: 'Enough' }] })
  await own.getByText('Enough').first().click()
  await expect(key(page, BEANS), 'his choice').not.toHaveAttribute('data-news', '')
  await lit({ state: 'answered', reply: 'Then forty it is.' })
  await own.locator('[data-testid="org-request-response"], [data-testid="org-thread-entry"]').filter({ hasText: 'Then forty it is.' }).last().locator('xpath=ancestor-or-self::li[1]').getByTestId('org-thread-box-reply').last().click()
  await page.keyboard.type('Good, thank you.')
  await page.keyboard.press('Enter')
  await expect(own.getByText('Good, thank you.').first()).toBeVisible()
  await expect(key(page, BEANS), 'his reply').not.toHaveAttribute('data-news', '')
})

test('its key pressed again brings up what came while it was open, and another key says nothing of it', async ({ page, request }) => {
  await open(page, 2300)
  await key(page, LONG).click()
  const float = page.getByTestId('thread-watch-card'), late = float.getByText('The hose is back in the shed.').last()
  await expect(float.getByText('Which bed is number 1?').last()).toBeInViewport()
  await nodeSays(request, look!.lead, LONG, { state: 'answered', reply: 'The hose is back in the shed.' })
  await expect(key(page, LONG)).toHaveAttribute('data-news', '')
  await expect(late).not.toBeInViewport()
  // Another thread's card in its place: the words under the first one's end were never in sight.
  await key(page, SHORT).click()
  await expect(float).toHaveAttribute('data-thread-id', SHORT)
  await expect(float.getByText('Order the bulbs').first()).toBeInViewport()
  await expect(key(page, LONG)).toHaveAttribute('data-news', '')
  await key(page, LONG).click()
  await expect(late).toBeInViewport({ ratio: 0.9 })
  await nodeSays(request, look!.lead, LONG, { state: 'answered', reply: `The tap is off. ${PARA.repeat(12)}` })
  await expect(key(page, LONG)).toHaveAttribute('data-news', '')
  await float.evaluate((el) => { el.scrollTop = 0 })
  await key(page, LONG).click()
  await expect(float.getByText('The tap is off.').last()).toBeInViewport()
  await expect(key(page, LONG)).not.toHaveAttribute('data-news', '')
})

test('over a lighter card what waits behind "1 new" keeps the dot, and its key brings it up', async ({ page, request }) => {
  await open(page, 2300, 'threads_light_card')
  await key(page, ASKS).click()
  const float = page.getByTestId('thread-watch-card')
  await expect(float).toBeVisible()
  await framesDrawn(page, 10)
  await nodeSays(request, look!.lead, ASKS, { state: 'answered', reply: 'The new alarm rang twice.' })
  await expect(key(page, ASKS)).toHaveAttribute('data-news', '')
  await expect(float.getByTestId('thread-light-news')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(float).toHaveCount(0)
  await framesDrawn(page, 6)
  await expect(key(page, ASKS), 'its words were never drawn').toHaveAttribute('data-news', '')
  await key(page, ASKS).click()
  await expect(float.getByText('The new alarm rang twice.').last()).toBeInViewport()
  await framesDrawn(page, 10)
  await nodeSays(request, look!.lead, ASKS, { state: 'answered', reply: 'And it is quiet again.' })
  await expect(float.getByTestId('thread-light-news')).toBeVisible()
  await key(page, ASKS).click()
  await expect(float.getByText('And it is quiet again.').last()).toBeInViewport()
})

for (const light of [false, true]) test(`an answer filed after it was said is what the card opens at, and a Reply there moves nothing${light ? ', lighter cards' : ''}`, async ({ page, request }) => {
  await open(page, 1568, ...(light ? ['threads_light_card'] : []))
  // What the other look reads as new is seen here already, whichever ran first: one more message is. (After the page is open: the lead's
  // session starts with it.)
  if (light) await request.patch(`/api/v1/tasks/${look!.lead}/threads/${LATE}`, { data: { watch_seen: true } })
  if (light) await nodeSays(request, look!.lead, LATE, { state: 'answered', reply: 'And it holds water.' })
  const float = page.getByTestId('thread-watch-card'), top = () => float.evaluate((el) => el.scrollTop)
  await expect.poll(() => lit(page, LATE)).toBe(true)
  await openAt(page, 1568, LATE, 'Dig the pond')
  const words = float.getByText(light ? 'And it holds water.' : 'The pond is dug.').last()
  await expect(words).toBeInViewport({ ratio: 0.99 })
  expect(await whole(words)).toBe(true)
  await expect.poll(() => lit(page, LATE)).toBe(false)
  await shot(page, `read-16-late${light ? '-light' : ''}`)
  const was = await top()
  expect(was, 'far down a long card').toBeGreaterThan(300)
  // The keys start at the new words: the first Tabs are on its own keys, and nothing moves (2026-12-30: the first went to the card's
  // head, the second took a lighter card to its top).
  for (const press of ['Tab', 'Tab', 'Shift+Tab']) {
    await page.keyboard.press(press)
    await framesDrawn(page, 10)
    expect(Math.abs(await top() - was), press).toBeLessThanOrEqual(1)
    expect(await whole(words), press).toBe(true)
    expect(await float.locator('[data-said-at], .org-thread-box').filter({ has: page.locator(':focus') }).last().textContent(), press).toContain(light ? 'And it holds water.' : 'The pond is dug.')
  }
  // Nor on the way round, over what is pinned under them and over them.
  if (!light) {
    const onEye = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid === 'org-thread-watch')
    const seen = () => page.evaluate(() => { const el = document.activeElement!, r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!hit && el.contains(hit) })
    let stood = await top()
    for (let i = 0; i < 25 && !(await onEye()); i++) {
      await page.keyboard.press('Tab')
      await framesDrawn(page, 4)
      expect(await seen(), `Tab ${i + 1} on the way round: the key is in sight`).toBe(true)
      // The key under the messages comes up over the last rows: a few lines, once.
      if (await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid === 'org-thread-attach')) { expect(await top() - was).toBeLessThan(160); stood = await top() }
      expect(Math.abs(await top() - stood), `Tab ${i + 1} on the way round`).toBeLessThanOrEqual(1)
    }
    expect(await onEye()).toBe(true)
    await expect(words, 'still what he reads').toBeInViewport()
  }
  await float.getByTestId('org-thread-box-reply').or(float.getByRole('button', { name: 'Reply', exact: true })).last().click()
  await framesDrawn(page, 20)
  await shot(page, `read-17-reply${light ? '-light' : ''}`)
  expect(await top() - was, 'its field opens where he is, never back at the top').toBeGreaterThan(-200)
  await expect(words).toBeInViewport()
})

// Its card stands at its top: nothing had to move for the new words, and the first Tab went to the card's close key.
test('a card that fits whole has its first Tab on the new words too', async ({ page, request }) => {
  await open(page, 1568)
  await nodeSays(request, look!.lead, FENCE, { state: 'answered', reply: 'The second coat is on.' })
  await expect.poll(() => lit(page, FENCE)).toBe(true)
  await openAt(page, 1568, FENCE, 'Paint the fence')
  const float = page.getByTestId('thread-watch-card')
  await expect(float.getByText('The second coat is on.').last()).toBeInViewport({ ratio: 0.99 })
  expect(await float.evaluate((el) => el.scrollTop), 'it fits').toBeLessThanOrEqual(1)
  await page.keyboard.press('Tab')
  await framesDrawn(page, 6)
  await expect(float.locator('[data-said-at], .org-thread-box').filter({ has: page.locator(':focus') }).last()).toContainText('The second coat is on.')
  expect(await float.evaluate((el) => el.scrollTop), 'and nothing moved').toBeLessThanOrEqual(1)
})

test('the folded Watching group has the dot when a key in the bar has it, never for what he has not read alone', async ({ page, request }) => {
  await open(page, 2300, 'threads_fold_by_state')
  const group = page.locator(`${RAIL} [data-testid="org-thread-group"][data-group="watching"]`), dot = group.getByTestId('org-thread-group-unread')
  await expect(group).toHaveAttribute('data-open', 'false')
  for (const id of [LONG, ASKS, SHORT, BEANS, LATE, FENCE]) await request.patch(`/api/v1/tasks/${look!.lead}/threads/${id}`, { data: { watch_seen: true } })
  await expect(page.locator(`${RAIL} [data-testid="thread-watch-open"][data-news]`)).toHaveCount(0)
  await expect(dot).toHaveCount(0)
  await nodeSays(request, look!.lead, ASKS, { latest: 'The new alarm is on the wall' })
  await expect(key(page, ASKS)).toHaveAttribute('data-news', '')
  await expect(dot).toHaveCount(1)
})

test('a thread merged into another leaves the bar', async ({ page, request }) => {
  await open(page, 2300)
  await expect(key(page, GONE)).toHaveCount(1)
  await nodeSays(request, look!.lead, GONE, { merge_into: INTO, left_open: 'none' })
  await expect(key(page, GONE)).toHaveCount(0)
  await shot(page, 'read-3-merged')
})

test('over the lighter cards a phone\'s eye can be pressed', async ({ page }) => {
  await open(page, 1256, 'threads_light_card')
  await shot(page, 'read-4-light')
  await page.setViewportSize({ width: 390, height: 844 })
  await framesDrawn(page, 8)
  await at(page, 'thread-watch-more').click({ timeout: 5000 })
  await expect(page.getByTestId('thread-watch-menu')).toBeVisible()
  await shot(page, 'read-5-light-phone')
})

test('with only the chat in view the Threads key has the dot, and says which thread it is', async ({ page, request }) => {
  // A plain task's own chat, as a leader's: only Main's and a VP's have no such key.
  const { fixtureRoot } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457)), task = look!.child, POSTS = T.posts
  expect((await request.post('/api/sessions/quick-start', { data: { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Fruit cage ready', taskId: task } })).ok()).toBe(true)
  await expect.poll(async () => (await (await request.get(`/api/tasks/${task}`)).json()).task?.session_id ?? '', { timeout: 90_000 }).not.toBe('')
  expect((await request.patch(`/api/v1/tasks/${task}/threads/${POSTS}`, { data: { watch: true } })).ok()).toBe(true)
  await page.setViewportSize({ width: 1440, height: 900 })
  await pinPageFlags(page, Object.fromEntries([...TIME_FLAGS, 'threads_request_response', 'threads_watch_bar', 'task_threads'].map((f) => [f, true])))
  await mockSession(page, [{ role: 'user', text: 'How are the bulbs?', timestamp: new Date(Date.now() - 6e5).toISOString(), msgId: 'watch-u1' }], 'idle', undefined, { taskId: task, project: look!.project })
  await openChat(page)
  await waitForWs(page)
  const chip = page.getByTestId('session-threads-chip').first(), dot = chip.getByTestId('session-threads-news'), seat = async () => { const b = (await chip.boundingBox())!; return [Math.round(b.x), Math.round(b.width)] }
  await expect(chip).toBeVisible()
  if (await chip.getAttribute('aria-pressed') === 'true') await chip.click()
  await expect(chip.getByTestId('session-threads-chip-count')).toBeVisible()
  await expect(dot).toHaveCount(0)
  const was = await seat()
  await shot(page, 'read-6-chat')
  await nodeSays(request, task, POSTS, { latest: 'The oak posts are cut' })
  await expect(dot).toBeVisible()
  await expect(chip).toHaveAttribute('title', 'New on a thread you watch: Which posts for the fruit cage')
  expect(await seat(), 'nothing beside it moves').toEqual(was)
  await shot(page, 'read-7-chat-news')
  await chip.click()
  const pane = page.getByTestId('session-threads-pane')
  await expect(pane.locator('[data-testid="thread-watch-open"][data-thread-id="' + POSTS + '"], [data-testid="thread-watch-more"]').first()).toHaveAttribute('data-news', '')
  await expect(dot, 'the list says it now').toHaveCount(0)
  await shot(page, 'read-8-chat-list')
})

/** Nothing pinned lies over the whole of its line, nor fades it. */
const whole = (words: Locator) => words.evaluate((el) => {
  const r = el.getBoundingClientRect(), x = r.left + 6
  const row = (y: number) => document.elementFromPoint(x, y)?.closest('.org-thread-entry-meta, .is-card-field, .ask-card-answer, .org-thread-actions')
  const hit = document.elementFromPoint(x, r.bottom - 2)
  return !!hit && (el.contains(hit) || hit.contains(el)) && !row(r.bottom - 2) && !row(r.bottom + 8)
})
const room = (float: Locator) => float.evaluate((el) => Math.max(0, ...[...el.querySelectorAll<HTMLElement>('*')].map((x) => parseFloat(x.style.getPropertyValue('--land-room')) || 0)))
const openAt = async (page: Page, width: number, id: string, name: string) => {
  if (width === 390) { await onPhone(page, name); return }
  await page.setViewportSize({ width, height: 950 })
  await framesDrawn(page, 12)
  const own = page.locator(`${RAIL} [data-testid="thread-watch-open"][data-thread-id="${id}"]:visible`)
  if (await own.count()) await own.click()
  else { await at(page, 'thread-watch-more').click(); await page.getByTestId('thread-watch-menu').getByRole('menuitem').filter({ hasText: name }).click() }
  await expect(page.getByTestId('thread-watch-card')).toBeVisible()
  await framesDrawn(page, 20)
}
/** What the server keeps of its dot: a phone's one eye stands for them all. */
const lit = async (page: Page, id: string) => {
  const r = await page.request.get(`/api/v1/tasks/${look!.lead}/threads`), list = (await r.json()).threads as Array<{ id: string; watched?: { newsAt?: string; seenAt?: string } }>
  const w = list.find((t) => t.id === id)!.watched!
  return !!w.newsAt && w.newsAt > (w.seenAt ?? '')
}

// A thread reopened soon after it was last open must land on the newest reply, not on words already read: otherwise the new reply sits below the card's end while its dot goes out unseen.
for (const light of [false, true]) test(`each new reply is in sight as he opens it, however soon after the last${light ? ', lighter cards' : ''}`, async ({ page, request }) => {
  await open(page, 1568, ...(light ? ['threads_light_card'] : []))
  const float = page.getByTestId('thread-watch-card')
  for (let n = 1; n <= 6; n++) {
    const said = `Can ${n} is full${light ? ' again' : ''}.`, width = n % 2 ? 1568 : 390
    await nodeSays(request, look!.lead, CANS, { state: 'answered', reply: said })
    await expect.poll(() => lit(page, CANS)).toBe(true)
    await openAt(page, width, CANS, 'Fill the cans')
    const words = float.getByText(said).last()
    await expect(words).toBeInViewport({ ratio: 0.99 })
    await shot(page, `read-13-${light ? 'light-' : ''}${width}-${n}`)
    expect(await whole(words), `${width} px, reply ${n}: whole, over what is pinned under it`).toBe(true)
    expect(await room(float), `${width} px, reply ${n}: no room is laid under it`).toBeLessThanOrEqual(12)
    await expect.poll(() => lit(page, CANS), { message: `${width} px, reply ${n}: its dot goes` }).toBe(false)
    await float.getByTestId('thread-watch-close').click()
    await expect(float).toHaveCount(0)
  }
})

/** What of the pop-up and of the bar over the list moved or changed its height since, in whole pixels, over every frame drawn until `stop`. */
const watchMoves = (page: Page) => page.evaluate(() => {
  const float = document.querySelector('[data-testid="thread-watch-card"]')!, all = [float, ...float.querySelectorAll('[data-request], [data-testid="org-request-response"], [data-decision-box], [data-testid="org-answer-option"], .org-thread-head'), ...document.querySelectorAll('[data-testid="thread-list-bar"]')]
  const was = all.map((el) => el.getBoundingClientRect()).map((r) => [r.top, r.height]), moved = new Set<string>(), w = window as unknown as { __moves?: () => string[] }
  let on = true
  const look = () => {
    all.forEach((el, i) => { const r = el.getBoundingClientRect(); if (was[i]![1]! > 0 && (!el.isConnected || Math.abs(r.top - was[i]![0]!) >= 1 || Math.abs(r.height - was[i]![1]!) >= 1)) moved.add(`${el.getAttribute('data-testid') ?? el.className}: ${Math.round(r.top - was[i]![0]!)} px, ${Math.round(r.height - was[i]![1]!)} px taller`) })
    if (on) requestAnimationFrame(look)
  }
  w.__moves = () => { on = false; return [...moved] }
  requestAnimationFrame(look)
})
const moves = (page: Page) => page.evaluate(() => (window as unknown as { __moves: () => string[] }).__moves())
// Drawn by its record alone, the Request he answered folded to one line under his pointer; and his press drew the card in the list, which took the bar and the pop-up with it.
for (const [i, width] of ([1568, 390] as const).entries()) test(`nothing moves as he acknowledges and chooses in the pop-up, ${width} px`, async ({ page, request }) => {
  await open(page, width === 390 ? 1256 : width)
  const float = page.getByTestId('thread-watch-card'), id = ROSES[i]!, filed = async () => JSON.stringify((await (await request.get(`/api/v1/tasks/${look!.lead}/threads?rows=whole&limit=100`)).json() as { threads: Array<{ id: string }> }).threads.find((t) => t.id === id))
  await nodeSays(request, look!.lead, id, { state: 'answered', reply: `The soil is dry.\n\n${Array.from({ length: 16 }, (_, n) => `Spot ${n + 1}: dry to the depth of a spade, with a little clay under it.`).join('\n\n')}` })
  await nodeSays(request, look!.lead, id, { state: 'needs', ask: 'May I dig out the old bed?', reply: 'It has not flowered for three years.', options: ['Dig it out', 'Leave it'], user_kind: 'user_own', user_kind_why: 'Only the gardener knows' })
  await expect.poll(() => lit(page, id)).toBe(true)
  await openAt(page, width, id, `Dig the rose bed ${i + 1}`)
  const press = async (key: Locator, done: string) => {
    // In the middle of the pop-up, with other rows of the card over it in view: one of those changing may take the scroll with it.
    await key.evaluate((el) => { const box = el.closest<HTMLElement>('[data-testid="thread-watch-card"]')!, b = box.getBoundingClientRect(), r = el.getBoundingClientRect(); box.scrollTop += r.top - (b.top + b.height / 2) })
    await key.hover()
    await framesDrawn(page, 30)
    await watchMoves(page)
    await key.click()
    await expect.poll(filed).toContain(done)
    await framesDrawn(page, 90)
    return moves(page)
  }
  await shot(page, `read-19-${width}-before`)
  // Which row the browser holds its scroll by is its own pick, by what stands where: never a row of keys, as his press changes what is in it.
  expect(await float.locator('.org-request-foot').evaluateAll((all) => [...new Set(all.map((el) => getComputedStyle(el).overflowAnchor))]), 'a row of keys holds no scroll').toEqual(['none'])
  expect(await press(float.getByTestId('org-request-response').filter({ hasText: 'The soil is dry.' }).getByRole('button', { name: /^Acknowledge/ }), '"how":"ack"'), 'Acknowledge').toEqual([])
  expect(await press(float.getByTestId('org-answer-option').filter({ hasText: 'Leave it' }), '"how":"choice"'), 'his choice').toEqual([])
  await expect(float.getByTestId('org-answer-option').filter({ hasText: 'Leave it' }), 'what he chose stays in sight').toBeInViewport()
  await shot(page, `read-20-${width}-chosen`)
})

test('a card that waits behind the dot of the list loses it once he has dealt with it in the pop-up, and gets it again with the next news', async ({ page, request }) => {
  await open(page, 1568)
  const float = page.getByTestId('thread-watch-card'), dot = page.locator(`${RAIL} [data-testid="thread-feed-dot"][data-ids*="${FERNS}"]`)
  await nodeSays(request, look!.lead, FERNS, { state: 'needs', ask: 'Shall I water them now?', reply: 'All of them are moved.', options: ['Water them', 'Wait'], user_kind: 'user_own', user_kind_why: 'Only the gardener knows' })
  await expect(dot, 'it waits').toHaveCount(1)
  await openAt(page, 1568, FERNS, 'Move the ferns')
  await float.getByTestId('org-answer-option').filter({ hasText: 'Wait' }).click()
  await expect(dot, 'nothing on it is for him').toHaveCount(0)
  await float.getByTestId('thread-watch-close').click()
  await expect(float).toHaveCount(0)
  await framesDrawn(page, 30)
  await expect(dot).toHaveCount(0)
  await expect(card(page, FERNS), 'the list drew nothing under him').toHaveCount(0)
  await shot(page, 'read-21-dealt-with')
  await nodeSays(request, look!.lead, FERNS, { state: 'answered', reply: 'One of them has a new leaf.' })
  await expect(dot.or(card(page, FERNS)), 'new again: its dot, or the card itself so soon after his press').toHaveCount(1)
})

test('more than the card has room for: the dot stays until the newest was in sight, and it opens where he left off', async ({ page, request }) => {
  await open(page, 1568)
  const float = page.getByTestId('thread-watch-card'), row = (n: number) => float.getByTestId('org-request-response').filter({ hasText: `Row ${n} is laid.` }).last()
  // Its first line stands in the card's head, so the message itself is the last one, not one with those words.
  const newest = float.getByTestId('org-request-response').last()
  for (let n = 1; n <= 9; n++) await nodeSays(request, look!.lead, TILES, { state: 'answered', reply: `Row ${n} is laid. ${PARA.repeat(6)}` })
  await expect.poll(() => lit(page, TILES)).toBe(true)
  await openAt(page, 1568, TILES, 'Lay the tiles')
  await expect(row(1), 'from the first of them').toBeInViewport()
  await expect(newest).not.toBeInViewport()
  await shot(page, 'read-14-more')
  await framesDrawn(page, 30)
  expect(await lit(page, TILES), 'the newest is not in sight yet').toBe(true)
  await page.keyboard.press('Escape')
  await expect(float).toHaveCount(0)
  await openAt(page, 1568, TILES, 'Lay the tiles')
  await expect(newest).not.toBeInViewport()
  await expect(row(1), 'he had that one').not.toBeInViewport()
  await shot(page, 'read-15-left-off')
  await float.hover()
  for (let i = 0; i < 40 && await lit(page, TILES); i++) { await page.mouse.wheel(0, 120); await framesDrawn(page, 6) }
  await expect(newest).toBeInViewport()
  await expect.poll(() => lit(page, TILES)).toBe(false)
  await expect(float, 'it stays open under his eyes').toBeVisible()
})

test('words that ask nothing of him put the dot out as he opens it', async ({ page, request }) => {
  await open(page, 1568)
  await nodeSays(request, look!.lead, CANS, { state: 'working', reply: 'Still at the well.' })
  await expect.poll(() => lit(page, CANS)).toBe(true)
  await openAt(page, 1568, CANS, 'Fill the cans')
  await expect.poll(() => lit(page, CANS)).toBe(false)
})
