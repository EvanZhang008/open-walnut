/**
 * The lighter card right after his act, and what the two ways of the page say of the same thread (threads_light_card, 2026-12-28), on
 * made-up threads, real server, real keys:
 *  1. He picks an option: the head says at once what it says after a reload, "WIP"; nothing moves. The room "1 to decide" had stays
 *     while he looks, and is gone when he comes back to the page.
 *  2. By conversation on a phone "1 to decide" stands beside a short name and under a long one, which keeps its one line.
 *  3. A thread whose answer he put aside is under "Snoozed" in the List and By conversation.
 *  4. What he is through with, side by side, is "2 handled Requests", as on the card's foot.
 *  5. A card of a long opening of the agent and two answers has as many pieces to acknowledge as its foot, the bar and the record say.
 */
import { expect, test, type Page } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { AWAY_HOME } from './shown-page-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { moved } from './thread-light-helpers'
import { firstTurnOver, removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`, PROJECT = `Light after ${STAMP}`
const FLAGS = { ...LIVE_THREADS_FLAGS, threads_request_response: true, threads_conversation_status: true, threads_time_view: true, threads_sweep: true, threads_light_card: true }
const NOW = Date.now(), at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const id = (kind: string, n: number) => `${kind}-0f7e${STAMP.slice(-4).replace(/[^0-9a-f]/g, '0')}${String(n).padStart(4, '0')}`
const N = { wide: 1, narrow: 2, shed: 3, aside: 4, long: 5 } as const
type Name = keyof typeof N
const OPTIONS = ['The oak one', 'The iron one'], NAME = 'The gate of the yard behind the old greenhouse, and the post it hangs on'
const PARA = (name: string, n: number) => Array.from({ length: n }, (_, i) => `The ${name} part, ${i + 1}: the boards were sawn and stacked under the roof so that the rain of the week did not reach them.`).join('\n\n')

const reply = (n: number, min: number, text: string, more: object = {}) => ({ id: id('rp', n), name: `A${n % 10}`, from: 'answer', kind: 'answer', placed: true, text, at: at(min), filedAt: at(min), ...more })
const his = (n: number, req: number, min: number, text: string, asks: string, replies: object[]) => ({ id: id('tm', n * 10 + req), at: at(min), text, via: 'chat', readsNothing: true, req, round: 'A', asks, replies })
const card = (name: Name, title: string, more: object) => ({ id: id('th', N[name]), title, titled: true, by: 'agent', createdAt: at(1600), updatedAt: at(20), latest: 'Both are in the shed', state: 'answered', messages: [], ...more })
const READ = { acted: { how: 'ack', at: at(10) } }, PUT = { snoozed: { until: new Date(NOW + 86_400_000).toISOString(), at: at(10), by: 'human' } }
/** A card that asks him which gate; `more`: Requests he is through with. */
const gate = (name: 'wide' | 'narrow' | 'shed', title: string, watched = false) => {
  const n = N[name], ask = `Which one goes in first, ${n}?`, askId = id('ak', n)
  return card(name, title, { state: 'needs', ask, askId, needsAt: at(30 + n), user_kind: 'user_own', user_kind_why: 'only he knows', options: OPTIONS.map((label, i) => ({ id: `o${i + 1}`, label })), ...(watched ? { watched: { by: 'human', at: at(50) } } : {}),
    messages: [his(n, 1, 114 + 10 * n, 'Dig the hole for the post.', 'Dig the hole', [reply(n * 100 + 1, 104 + 10 * n, 'The hole is dug.', READ)]), his(n, 2, 111 + 10 * n, 'Mix the mortar.', 'Mix the mortar', [reply(n * 100 + 2, 101 + 10 * n, 'The mortar is mixed.', READ)]),
      his(n, 3, 40 + n, 'Put the gate in.', 'Put the gate in', [reply(n * 100 + 3, 30 + n, 'Both fit the post.', { from: 'ask', kind: 'ask', ask, askId, options: OPTIONS })])] })
}
const threads = () => [
  gate('wide', NAME, true), gate('narrow', NAME), gate('shed', 'The shed'),
  card('aside', 'The pear tree', { messages: [his(4, 1, 160, 'Cut the pear.', 'Cut the pear', [reply(401, 150, 'It waits for frost.', PUT)])] }),
  card('long', 'The raised bed', { reply: PARA('second', 23), replyAt: at(60), opener: { id: id('rp', 500), text: PARA('opening', 26), at: at(200), from: 'node', by: 'agent', req: 9, round: 'A', replies: [reply(501, 90, PARA('first', 8)), reply(502, 60, PARA('second', 23))] } }),
]

const made: string[] = []
let sid = '', release: RestoreServerFlags | undefined
test.describe.configure({ mode: 'default' })
test.setTimeout(180_000)
test.beforeAll(async ({ request: api }) => {
  test.setTimeout(300_000)
  const { walnutHome } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  release = await holdServerFlags(api, walnutHome, FLAGS)
  made.push((await send<{ task: { id: string } }>(api, 'post', '/api/tasks', { title: `Home ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  const lead = (await send<{ task: { id: string } }>(api, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead)
  sid = await firstTurnOver(api, walnutHome, lead)
  writeLeadThreads(walnutHome, lead, threads())
  await send(api, 'patch', `/api/tasks/${lead}`, { threads_only: true })
})
test.afterAll(async ({ request: api }) => { for (const x of [...made].reverse()) await removeTask(api, x).catch(() => {}); await release?.(api) })

const pane = (page: Page) => page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
const the = (page: Page, name: Name) => pane(page).locator(`[data-testid="org-thread"][data-thread-id="${id('th', N[name])}"]:not([data-copy])`).first()
const items = (page: Page, name: Name) => pane(page).locator(`[data-testid="thread-time-item"][data-thread-id="${id('th', N[name])}"]`)
async function start(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, FLAGS)
  await seedColumns(page, [sid])
  await loadHome(page)
  await expect(pane(page).getByTestId('org-thread').first()).toBeVisible({ timeout: 60_000 })
}
async function conversations(page: Page, width: number): Promise<void> {
  await pane(page).getByTestId('org-threads-view-time').first().click()
  if (width < 500) { await pane(page).getByTestId('thread-time-way').first().click(); await page.getByTestId('thread-time-way-menu').getByText('By conversation').click() } else await pane(page).getByTestId('org-threads-time-conversation').first().click()
  await expect(pane(page).getByTestId('thread-time-item').first()).toBeVisible()
  await framesDrawn(page, 10)
}
/** The column of threads, for the eye; only where a folder is named. */
const shot = async (page: Page, name: string) => {
  if (!process.env.MY_OUT) return
  const [box, size] = [await pane(page).boundingBox(), page.viewportSize()!], x = Math.max(0, box!.x)
  await page.screenshot({ path: `${process.env.MY_OUT}/${name}.png`, clip: { x, y: 0, width: Math.min(1280, box!.width, size.width - x), height: size.height } })
}

for (const width of [1510, 390] as const) {
  const name = width === 390 ? 'narrow' : 'wide'
  test(`${width}: By conversation, "1 to decide" and a name; what is put aside; what is handled`, async ({ page }) => {
    await start(page, width)
    await conversations(page, width)
    for (const [which, under] of [['shed', false], [name, width === 390]] as const) {
      const from = items(page, which).first().getByTestId('thread-light-from')
      await from.scrollIntoViewIfNeeded()
      const [title, wait, menu] = await Promise.all([from.getByTestId('thread-time-card').boundingBox(), from.getByTestId('org-thread-to-decide').boundingBox(), from.getByTestId('org-thread-menu-btn').boundingBox()])
      expect(title!.height, `${which}: its name is one line`).toBeLessThan(26)
      expect(title!.x + title!.width, 'clear of its menu').toBeLessThanOrEqual(menu!.x + 1)
      if (under) { expect(wait!.y).toBeGreaterThanOrEqual(title!.y + title!.height - 6); expect(Math.abs(wait!.x - title!.x)).toBeLessThan(2) } else { expect(Math.abs(wait!.y - title!.y)).toBeLessThan(6); expect(wait!.x).toBeGreaterThan(title!.x + title!.width) }
      await shot(page, `6-${width}-${which}`)
    }
    const wait = pane(page).getByTestId('thread-time-rest-wait')
    await wait.click()
    await expect(items(page, 'aside')).toHaveCount(1)
    await expect(items(page, 'aside')).toContainText('Cut the pear')
    await wait.scrollIntoViewIfNeeded()
    await shot(page, `4-${width}-conversation`)
    await pane(page).getByTestId('thread-time-rest-done').click()
    const lines = pane(page).getByTestId('thread-time-handled-key')
    await expect(lines).toHaveCount(3)
    // Three on the card whose question the first width answers below.
    await expect(lines).toHaveText([/^[23] handled Requests/, /^2 handled Requests/, /^2 handled Requests/])
    await lines.last().scrollIntoViewIfNeeded()
    await shot(page, `3-${width}-conversation`)
    await pane(page).getByTestId('org-threads-view-list').first().click()
    const waiting = pane(page).locator('[data-testid="org-thread-group"][data-group="waiting"]')
    await expect(waiting).toContainText('Snoozed')
    await waiting.getByTestId('org-thread-group-head').click()
    await expect(waiting).toContainText('The pear tree')
    await waiting.scrollIntoViewIfNeeded()
    await shot(page, `4-${width}-list`)
  })

  test(`${width}: a long opening and two answers are as many as the foot says`, async ({ page }) => {
    await start(page, width)
    const it = the(page, 'long')
    await it.scrollIntoViewIfNeeded()
    await framesDrawn(page, 10)
    await shot(page, `5-${width}`)
    await expect(it.locator('[data-testid="org-request-response"][data-each="read"]')).toHaveCount(3)
    expect(await it.locator('.light-opening-key').count(), 'each stands as its opening').toBe(3)
  })

  test(`${width}: his pick, and the head says at once what it says later`, async ({ page }) => {
    await start(page, width)
    const it = the(page, name), head = it.getByTestId('org-thread-head'), option = it.getByTestId('org-answer-option').first(), room = head.getByTestId('org-thread-to-decide')
    const state = head.getByTestId('org-thread-state-word').or(head.getByTestId('org-thread-just-word')).filter({ visible: true, hasText: /\S/ })
    await expect(state).toHaveCount(0)
    await expect(room).toHaveText(/^1 to decide/)
    await it.scrollIntoViewIfNeeded()
    await framesDrawn(page, 10)
    await shot(page, `1-${width}-before`)
    const still = [head.locator('.org-thread-title'), head.getByTestId('org-thread-details-key'), head.getByTestId('org-thread-menu-btn'), option]
    expect(await moved(page, still, async () => { await option.click(); await expect(option).toHaveAttribute('data-chosen', 'true') })).toEqual([0, 0, 0, 0])
    await expect(state).toHaveText(width === 390 ? 'WIP' : 'Watching \u00b7 WIP')
    await shot(page, `1-${width}-picked`)
    // Once he left the page, as after a reload, what he answered is a line under its group's: at work.
    const opens = async () => {
      const group = pane(page).locator('[data-testid="org-thread-group"][data-group="working"]')
      if (await group.getAttribute('data-open') !== 'true') await group.getByTestId('org-thread-group-head').click()
      await it.getByTestId('org-thread-show').click()
    }
    if (width === 1510) {
      // Another page of Walnut, and back.
      await page.getByTestId('sidebar-org').click()
      await expect(page.locator(AWAY_HOME)).toHaveCount(1)
      await page.locator('.sidebar-nav a[href="/"]').first().click()
      await expect(page.locator(AWAY_HOME)).toHaveCount(0)
      await opens()
      await expect(room, 'the room it had is gone').toHaveCount(0)
      const [title, latest] = await Promise.all([head.locator('.org-thread-title').boundingBox(), head.getByTestId('org-thread-details-key').boundingBox()])
      expect(latest!.x - title!.x - title!.width, 'its latest line right after its name').toBeLessThan(24)
      await it.scrollIntoViewIfNeeded()
      await shot(page, `2-${width}-back`)
      await page.setViewportSize({ width: 390, height: 900 })
      await framesDrawn(page, 10)
      await it.scrollIntoViewIfNeeded()
      await shot(page, '2-390-back')
      await page.setViewportSize({ width, height: 900 })
      // Wide again, the page takes its phone's step out of the history: a reload in that same moment is dropped by the browser.
      await framesDrawn(page, 30)
    }
    await page.reload()
    await expect(pane(page).getByTestId('org-thread').first()).toBeVisible({ timeout: 60_000 })
    await opens()
    await expect(state).toHaveText(width === 390 ? 'WIP' : 'Watching \u00b7 WIP')
    await it.scrollIntoViewIfNeeded()
    await shot(page, `1-${width}-reloaded`)
  })
}
