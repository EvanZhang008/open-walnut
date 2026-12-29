/**
 * What he sees when he opens a watched thread, and when its red dot goes (experiment threads_watch_bar; ThreadWatchBar.tsx,
 * WatchedCard.tsx, land-on-decision.ts). A long thread opens at the new words, clear of what is pinned over and under them; what he
 * does on the card in the list, or reads while it is open, puts the dot out; a merged thread leaves the bar.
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
const LONG = 'th-0f8100000000', ASKS = 'th-0f8200000000', SHORT = 'th-0f8300000000', GONE = 'th-0f8400000000', INTO = 'th-0f8500000000', BEANS = 'th-0f8600000000'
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
    { ...thread(BEANS, 'Stake the beans', [q(53, 'How tall?', 'Two metres.')], 45), ...watched },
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
  await own.locator('[data-testid="org-request-response"], [data-testid="org-thread-entry"]').filter({ hasText: 'Then forty it is.' }).last().locator('xpath=ancestor-or-self::li[1]').getByRole('button', { name: 'Reply', exact: true }).last().click()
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

test('the folded Watching group has the dot when a key in the bar has it, never for what he has not read alone', async ({ page, request }) => {
  await open(page, 2300, 'threads_fold_by_state')
  const group = page.locator(`${RAIL} [data-testid="org-thread-group"][data-group="watching"]`), dot = group.getByTestId('org-thread-group-unread')
  await expect(group).toHaveAttribute('data-open', 'false')
  for (const id of [LONG, ASKS, SHORT, BEANS]) await request.patch(`/api/v1/tasks/${look!.lead}/threads/${id}`, { data: { watch_seen: true } })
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
