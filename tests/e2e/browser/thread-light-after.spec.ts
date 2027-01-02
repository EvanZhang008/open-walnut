/**
 * The lighter card right after his act, and what the two ways of the page say of the same thread (threads_light_card, 2026-12-28), on
 * made-up threads, real server, real keys:
 *  1. He picks an option: the head says no status, before or after, and its words and keys stay where they are; after a reload the card is
 *     with those at work.
 *  2. By conversation a name keeps its one line, clear of its menu, and what waits for his decision has its red dot.
 *  3. A thread whose answer he put aside is under "Snoozed" in the List and By conversation.
 *  4. What he is through with, side by side, is one line, "Acknowledged", as at the card's top.
 *  5. A card of a long opening of the agent and two answers has as many pieces to acknowledge as its foot, the bar and the record say.
 *  6. He snoozes a card from its menu, on the lighter card and on today's: no key of it lies on words, nothing leaves the card or is cut,
 *     and it asks him nothing, from his press on and after a reload.
 */
import { expect, test, type Page } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { AWAY_HOME } from './shown-page-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { crowded, moved } from './thread-light-helpers'
import { firstTurnOver, removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`, PROJECT = `Light after ${STAMP}`
const FLAGS = { ...LIVE_THREADS_FLAGS, threads_request_response: true, threads_conversation_status: true, threads_time_view: true, threads_sweep: true, threads_light_card: true }
const NOW = Date.now(), at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const id = (kind: string, n: number) => `${kind}-0f7e${STAMP.slice(-4).replace(/[^0-9a-f]/g, '0')}${String(n).padStart(4, '0')}`
const N = { wide: 1, narrow: 2, shed: 3, aside: 4, long: 5, snooze: 6 } as const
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
/** A card with a question nobody answered, and an answer he has not read under it. */
const toSnooze = () => {
  const ask = 'Which spade do we take?', askId = id('ak', 6)
  return card('snooze', 'The card he snoozes', { state: 'needs', ask, askId, needsAt: at(56), user_kind: 'user_own', user_kind_why: 'only he knows', options: ['The long spade', 'The short spade'].map((label, i) => ({ id: `o${i + 1}`, label })),
    messages: [his(6, 1, 300, 'look at the spade', 'How is the spade?', [reply(601, 56, 'Two kinds would do for the spade.', { from: 'ask', kind: 'ask', ask, askId, options: ['The long spade', 'The short spade'] })]), his(6, 2, 90, 'is it sharp', 'Is the spade sharp?', [reply(602, 57, 'The spade was sharpened.')])] })
}
const threads = () => [
  gate('wide', NAME, true), gate('narrow', NAME), gate('shed', 'The shed'),
  card('aside', 'The pear tree', { messages: [his(4, 1, 160, 'Cut the pear.', 'Cut the pear', [reply(401, 150, 'It waits for frost.', PUT)])] }),
  toSnooze(),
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
async function start(page: Page, width: number, light = true): Promise<void> {
  await page.setViewportSize({ width, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, { ...FLAGS, threads_light_card: light })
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
  test(`${width}: By conversation, a name and its menu; what is put aside; what is handled`, async ({ page }) => {
    await start(page, width)
    await conversations(page, width)
    for (const which of ['shed', name] as const) {
      const from = items(page, which).first().getByTestId('thread-light-from')
      await from.scrollIntoViewIfNeeded()
      const [title, menu] = await Promise.all([from.getByTestId('thread-time-card').boundingBox(), from.getByTestId('org-thread-menu-btn').boundingBox()])
      expect(title!.height, `${which}: its name is one line`).toBeLessThan(26)
      expect(title!.x + title!.width, 'clear of its menu').toBeLessThanOrEqual(menu!.x + 1)
await expect(items(page, which).first().locator('.is-decision'), 'its decision has the dot').toHaveAttribute('data-needs-him', '')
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
    await expect(lines).toHaveText([/^Acknowledged/, /^Acknowledged/, /^Acknowledged/])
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
    await expect(it.getByTestId('org-answer-more'), 'each stands as its opening').toHaveCount(3)
  })

  test(`${width}: his pick changes no word of the head, and moves nothing`, async ({ page }) => {
    await start(page, width)
    const it = the(page, name), head = it.getByTestId('org-thread-head'), option = it.getByTestId('org-answer-option').first()
    const status = /Needs you|to decide|WIP|Done/
    await expect(head).not.toContainText(status)
    await expect(it.locator('.is-decision')).toHaveAttribute('data-needs-him', '')
    await it.scrollIntoViewIfNeeded()
    await framesDrawn(page, 10)
    await shot(page, `1-${width}-before`)
    const still = [head, head.locator('.org-thread-title'), head.getByTestId('org-thread-details-key'), head.getByTestId('org-thread-menu-btn'), option]
    expect(await moved(page, still, async () => { await option.click(); await expect(option).toHaveAttribute('data-chosen', 'true') })).toEqual([0, 0, 0, 0, 0])
    await expect(head).not.toContainText(status)
    await expect(it.locator('.is-decision')).not.toHaveAttribute('data-needs-him', /.*/)
    await shot(page, `1-${width}-picked`)
    // Once he left the page, as after a reload, what he answered is a line under its group's: at work. The page keeps the group as he left it.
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
      await expect(head).not.toContainText(status)
      await it.scrollIntoViewIfNeeded()
      await shot(page, `2-${width}-back`)
    }
    await page.reload()
    await expect(pane(page).getByTestId('org-thread').first()).toBeVisible({ timeout: 60_000 })
    await opens()
    await expect(head).not.toContainText(status)
    await it.scrollIntoViewIfNeeded()
    await shot(page, `1-${width}-reloaded`)
  })
}

for (const width of [1568, 390] as const) for (const look of ['lighter', 'today'] as const) {
  test(`${width}, ${look}: a card he snoozes asks him nothing, and no key of it lies on words`, async ({ page }) => {
    await start(page, width, look === 'lighter')
    const it = the(page, 'snooze'), red = it.locator('[data-testid="org-thread-boxes"] :is([data-needs], [data-needs-him], [data-status="read"], [data-status="decide"])').filter({ visible: true })
    await it.evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await expect(red.first()).toBeVisible()
    // Today's name stays pinned over the words that go under it: there the decision's own last row is what is measured.
    const part = look === 'lighter' ? it : it.locator('.is-decision > .org-thread-entry-meta').first()
    const before = await crowded(part)
    await shot(page, `7-${width}-${look}-0-before`)
    // The write on its way: what the page says till the server has answered.
    let go = () => {}
    const held = new Promise<void>((done) => { go = done })
    await page.route('**/threads/**', async (route) => { if (route.request().method() === 'PATCH') await held; await route.fallback() })
    if (look === 'lighter') {
      await it.getByTestId('org-thread-menu-btn').filter({ visible: true }).first().click()
      await page.getByTestId('org-thread-menu').getByRole('menuitem', { name: /^Snooze/ }).click()
    } else await it.getByTestId('org-thread-snooze').click()
    const still = [it, it.getByTestId('org-thread-head'), it.getByTestId('org-answer-option').first(), it.locator('.is-decision > .org-thread-entry-meta').first()]
    expect.soft(await moved(page, still, async () => {
      await page.getByTestId('org-thread-snooze-menu').getByRole('button', { name: '30m', exact: true }).click()
      await expect(it).toHaveAttribute('data-ack-stay', /.*/)
    }), 'nothing on it moves for his press').toEqual([0, 0, 0, 0])
    const read = async (when: string) => {
      await page.mouse.move(0, 0)
      await framesDrawn(page, 10)
      await it.getByTestId('org-thread-head').evaluate((el) => el.scrollIntoView({ block: 'center' }))
      await framesDrawn(page, 4)
      await shot(page, `7-${width}-${look}-${when}`)
      await it.locator('.is-decision > .org-thread-entry-meta').first().evaluate((el) => el.scrollIntoView({ block: 'center' }))
      await framesDrawn(page, 4)
      await shot(page, `7-${width}-${look}-${when}-row`)
      expect.soft(await crowded(part), `${when}: before his press ${JSON.stringify(before)}`).toEqual([])
      await expect.soft(red, `${when}: it asks him nothing`).toHaveCount(0)
      await expect.soft(it.getByTestId('org-thread-boxes').getByText('Needs you').filter({ visible: true }), when).toHaveCount(0)
    }
    await read('1-on-its-way')
    const filed = page.waitForResponse((res) => res.request().method() === 'PATCH' && res.url().includes('/threads/'))
    go()
    expect((await filed).status()).toBe(200)
    const undo = it.getByTestId('thread-ack-stay-undo').filter({ visible: true }).first()
    await expect(undo).toBeEnabled()
    await expect(it.getByText('Snoozed', { exact: true }).filter({ visible: true }).first()).toBeVisible()
    await read('2-snoozed')
    // Every width between: a wide window's narrower list, a small phone.
    for (const w of width === 390 ? [430, 360, 320] : [1280, 1000]) { await page.setViewportSize({ width: w, height: 900 }); await read(`3-at-${w}`) }
    await page.setViewportSize({ width, height: 900 })
    await undo.click()
    await expect(it).not.toHaveAttribute('data-ack-stay', /.*/)
    await expect(red.first(), 'taken back, it asks him again').toBeVisible()
    if (look === 'today') return
    // Put aside again, and read anew by the page: under its group, and still nothing in it asks him.
    await it.getByTestId('org-thread-menu-btn').filter({ visible: true }).first().click()
    await page.getByTestId('org-thread-menu').getByRole('menuitem', { name: /^Snooze/ }).click()
    const again = page.waitForResponse((res) => res.request().method() === 'PATCH' && res.url().includes('/threads/'))
    await page.getByTestId('org-thread-snooze-menu').getByRole('button', { name: '30m', exact: true }).click()
    expect((await again).status()).toBe(200)
    await page.reload()
    await expect(pane(page).getByTestId('org-thread').first()).toBeVisible({ timeout: 60_000 })
    await pane(page).locator('[data-testid="org-thread-group"][data-group="waiting"]').getByTestId('org-thread-group-head').click()
    await it.getByTestId('org-thread-show').click()
    await expect(it.getByTestId('org-answer-option').first()).toBeVisible()
    await read('4-reloaded')
    // As it was, for the next width.
    await it.getByTestId('org-thread-menu-btn').filter({ visible: true }).first().click()
    const back = page.waitForResponse((res) => res.request().method() === 'PATCH' && res.url().includes('/threads/'))
    await page.getByTestId('org-thread-menu').getByRole('menuitem', { name: 'Unsnooze' }).click()
    expect((await back).status()).toBe(200)
  })
}
