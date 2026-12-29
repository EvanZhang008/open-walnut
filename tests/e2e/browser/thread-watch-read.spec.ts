/**
 * What he sees when he opens a watched thread, and when its red dot goes (experiment threads_watch_bar; ThreadWatchBar.tsx,
 * WatchedCard.tsx, land-on-decision.ts). A long thread opens at the new words, clear of what is pinned over and under them; what he
 * does on the card in the list, or reads while it is open, puts the dot out; a merged thread leaves the bar.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { RAIL, openLead, preparePage } from './thread-leave-stay-helpers'
import { SHOTS, cleanLook, seedLook, type Look } from './thread-look-helpers'
import { nodeSays } from './thread-reply-card-helpers'
import { TIME_FLAGS, TIME_SERVER_ON } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const LONG = 'th-0f8100000000', ASKS = 'th-0f8200000000', SHORT = 'th-0f8300000000', GONE = 'th-0f8400000000', INTO = 'th-0f8500000000'
const PARA = 'The bed by the wall dries first, so it takes the water before the others. '
let look: Look | undefined, release: RestoreServerFlags | undefined
test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  const watched = { watched: { at: new Date(Date.now() - 9e6).toISOString(), by: 'human' } }
  look = await seedLook(request, 'Watch read', STAMP, ({ q, thread }) => [
    { ...thread(LONG, 'Water the beds', Array.from({ length: 6 }, (_, i) => q(90 - i * 10, `Which bed is number ${i + 1}?`, PARA.repeat(9))), 40), ...watched },
    { ...thread(ASKS, 'The old alarm', Array.from({ length: 4 }, (_, i) => q(80 - i * 10, `What did night ${i + 1} say?`, PARA.repeat(9))), 41), ...watched },
    { ...thread(SHORT, 'Order the bulbs', [q(50, 'How many?', 'Forty of them.')], 42), ...watched },
    { ...thread(GONE, 'Fix the hose', [q(51, 'Is it cut?', 'In one place.')], 43), ...watched },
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

test('a phone opens a long decision with its question in sight', async ({ page, request }) => {
  await open(page, 1256)
  await nodeSays(request, look!.lead, ASKS, { state: 'needs', reply: `Do we take the old alarm off? ${PARA.repeat(6)}`, ask: 'Do we take the old alarm off?', user_kind: 'user_own', user_kind_why: 'It is his alarm.', options: [{ label: 'Take it off', recommended: true }, { label: 'Leave it' }] })
  await page.setViewportSize({ width: 390, height: 844 })
  const all = at(page, 'thread-watch-more')
  await expect(all).toHaveAttribute('data-news', '')
  await all.click()
  await page.getByTestId('thread-watch-menu').getByRole('menuitem', { name: 'The old alarm' }).click()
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
  await card(page, SHORT).locator('[data-testid="org-thread-ack-all"], [data-testid="org-response-ack"]').first().click()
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
