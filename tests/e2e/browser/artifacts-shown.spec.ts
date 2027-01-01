/**
 * What a thread and a task hold, on their surfaces (experiment `artifacts_shown`; web components/artifacts/):
 *  1. Off: the card, the session header and the search are as before.
 *  2. A thread's card lists up to three in its head with how far each got, the rest behind "+N"; a press
 *     on a review shows who made it and its thread; the last key opens the whole list.
 *  3. A link he adds in the list is on the thread at once and still there after a reload; one that
 *     reaches the thread while he looks changes the number alone, and nothing on the card moves.
 *  4. In a narrow pane the head is one count.
 *  5. The session header's list says who made each, the merged review included.
 *  6. A search for a review's number says who made it, apart from the tasks that only name it.
 *     The thread it names stands on a list that is not the maker's lead's.
 * Invented garden data on the fixture server.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { headerLabelsButton } from './session-header-labels-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { pinPageFlags } from './page-flags'
import { taskRowFromSearch } from './home-search-open'
import { isolateUiPrefs, presetPanelView } from './todo-panel-helpers'
import { searchField } from './'
import { DAILY_FLAGS } from './threads-scroll-page'
import { removeTask, send, sessionOf, shotTo, startNode, writeLeadThreads } from './thread-reply-card-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const MAKER = 'pw-task-changes'
const LEAD = `Garden lead ${STAMP}`
const THREAD = 'th-0000a27fac01'
const EMPTY = 'th-0000a27fac02'
const TICKET = 'https://tickets.acme.dev/browse/BED-118'
const shot = shotTo(`${process.env.WALNUT_TASK_DIR ?? 'test-results'}/shots-artifacts`)
const ids = { lead: '', other: '' }
const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
let restore: RestoreServerFlags | null = null

test.describe.configure({ mode: 'serial' })
test.setTimeout(150_000)
test.use({ viewport: { width: 1568, height: 960 } })

test.beforeAll(async ({ request }) => {
  test.setTimeout(150_000)
  if (PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(PORT)
  restore = await holdServerFlags(request, walnutHome, { ...DAILY_FLAGS, threads_sqlite: true, artifacts_shown: true })
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: LEAD, project: 'Walnut', source: 'local' })).task.id
  ids.other = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Weekly release list ${STAMP}`, project: 'Walnut', source: 'local', description: 'CR-1001 ships this week.' })).task.id
  await send(request, 'patch', `/api/tasks/${ids.lead}`, { threads_on: true })
  await startNode(request, ids.lead)
  await sessionOf(request, ids.lead)
  writeLeadThreads(walnutHome, ids.lead, [
    { titled: true, createdAt: at(60), by: 'agent', id: THREAD, title: 'The seed list prints twice', description: 'A double click prints the seed list twice.', state: 'answered', updatedAt: at(5), tasks: [MAKER],
      messages: [{ id: 'tm-0000a27fac01', at: at(30), text: 'Why are there two lists?', via: 'follow-up', readAt: at(29), answer: { at: at(5), text: 'The button started the print twice. The fix is on its way out.' } }] },
    { titled: true, createdAt: at(60), by: 'agent', id: EMPTY, title: 'Greenhouse opening hours', description: 'Hours on the front page.', state: 'answered', updatedAt: at(6), tasks: [],
      messages: [{ id: 'tm-0000a27fac02', at: at(31), text: 'Are the hours right?', via: 'follow-up', readAt: at(30), answer: { at: at(6), text: 'Yes, they match the door.' } }] },
  ])
})

test.afterAll(async ({ request }) => {
  for (const id of [ids.lead, ids.other]) if (id) await removeTask(request, id)
  await restore?.(request)
})

async function openHome(page: Page): Promise<void> {
  await isolateUiPrefs(page)
  await presetPanelView(page, { section: 'all', project: '' })
  await page.setContent(`<a href="${test.info().project.use.baseURL}/">Open Walnut</a>`)
  await page.getByRole('link', { name: 'Open Walnut' }).click()
  await page.waitForLoadState('load')
  await expect(page.locator('.main-page')).toBeVisible({ timeout: 60_000 })
}

async function openThreads(page: Page): Promise<Locator> {
  await openHome(page)
  const card = page.getByTestId('session-threads-pane').locator(`.org-thread[data-thread-id="${THREAD}"]`).first()
  const panel = page.locator('.session-panel').first()
  // A page opened before comes back with the chat and its Threads as he left them.
  if (!(await panel.isVisible())) {
    const row = await taskRowFromSearch(page, LEAD, ids.lead)
    await row.locator('.todo-item-title').click()
    await expect(panel).toBeVisible({ timeout: 30_000 })
  }
  const threads = panel.locator('.session-threads-key').first()
  await expect(threads).toBeVisible({ timeout: 30_000 })
  if (await threads.getAttribute('aria-pressed') !== 'true') await threads.click()
  await expect(card).toBeVisible({ timeout: 30_000 })
  return card
}

const top = (el: Locator) => el.evaluate((e) => Math.round(e.getBoundingClientRect().top))
const left = (el: Locator) => el.evaluate((e) => Math.round(e.getBoundingClientRect().left))
const addTo = (request: APIRequestContext, add: string) => send(request, 'post', '/api/v1/artifacts', { node: ids.lead, thread: THREAD, add })

test('a thread lists what its tasks made, says who, and takes a link he adds', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const card = await openThreads(page)
  const head = card.getByTestId('artifact-head')
  await expect(head).toHaveAttribute('data-count', '4')
  await expect(head.locator('.tag-chip-link-tag')).toHaveCount(3)
  await expect(head.getByTestId('artifact-key')).toHaveText(/\+1/)
  await expect(page.locator(`.org-thread[data-thread-id="${EMPTY}"]`).getByTestId('artifact-key')).toHaveText('Artifact')
  await shot(card, 'thread-head')

  await head.locator('.tag-chip-change').first().click()
  const status = page.getByTestId('change-card')
  await expect(status.getByTestId('artifact-by-task')).toHaveText('Change status fixture task')
  await expect(status.getByTestId('artifact-thread')).toHaveText('The seed list prints twice')
  await shot(status, 'review-card')
  await page.keyboard.press('Escape')
  await expect(status).toBeHidden()

  const key = head.getByTestId('artifact-key')
  await key.click()
  const list = page.getByTestId('artifact-list')
  await expect(list.getByTestId('artifact-item')).toHaveCount(4)
  await expect(list.locator('[data-target$="CR-0990"]')).toContainText(/Log every print click.*Deployed.*Made by Change status fixture task/s)
  await shot(list, 'thread-list')
  await list.getByTestId('artifact-add-input').fill('just words')
  await list.getByTestId('artifact-add').click()
  await expect(list.getByTestId('artifact-failed')).toContainText('Paste a link')

  // While it is open and he is typing, one more reaches the thread: the number alone changes.
  const before = [await top(card), await left(key), await top(list)]
  await list.getByTestId('artifact-add-input').fill('https://tickets.acme')
  await addTo(request, 'https://docs.acme.dev/guides/composting')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(list.getByTestId('artifact-add-input')).toHaveValue('https://tickets.acme')
  // Closed half way, the words are still there.
  await list.getByTestId('artifact-close').click()
  await key.click()
  await expect(list.getByTestId('artifact-add-input')).toHaveValue('https://tickets.acme')
  await list.getByTestId('artifact-add-input').fill(TICKET)
  await list.getByTestId('artifact-add').click()
  await expect(list.locator(`[data-target="${TICKET}"]`)).toBeVisible()
  await expect(list.getByTestId('artifact-add-input')).toHaveValue('')
  expect([await top(card), await left(key), await top(list)]).toEqual(before)
  await expect(key).toHaveText(/\+3/)
  await list.getByTestId('artifact-close').click()
  await expect(key).toBeFocused()

  const again = await openThreads(page)
  await expect(again.getByTestId('artifact-head')).toHaveAttribute('data-count', '6')
  await expect(again.getByTestId('artifact-head').locator('.tag-chip-link-tag', { hasText: 'BED-118' })).toBeVisible()
  expect(errors).toEqual([])
})

test('a narrow pane shows one count, and dark keeps every word readable', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.setViewportSize({ width: 1100, height: 844 })
  const card = await openThreads(page)
  const key = card.getByTestId('artifact-key')
  await shot(card, 'dark-narrow')
  await key.click()
  await expect(page.getByTestId('artifact-list')).toBeVisible()
  await shot(page.getByTestId('artifact-list'), 'dark-list')
})

test('at phone width the whole list fits the window, and a finger can press its keys', async ({ page }) => {
  const card = await openThreads(page)
  const key = card.getByTestId('artifact-key')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(key).toBeVisible()
  await key.click()
  const list = page.getByTestId('artifact-list')
  await expect(list).toHaveClass(/is-phone-layer/)
  await expect(list.getByTestId('artifact-item').first()).toBeVisible()
  const box = (await list.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(390)
  expect(await list.getByTestId('artifact-rows').evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
  await shot(list, 'phone-list')
  // A key's own size stays; the finger's ground around it is its ::before (buttons.css).
  for (const id of ['artifact-close', 'artifact-add']) expect(await list.getByTestId(id).evaluate((e) => parseFloat(getComputedStyle(e, '::before').height)), id).toBeGreaterThanOrEqual(40)
})

test('at phone width the count stays clear of the id past nine, and the Card view draws it', async ({ page, request }) => {
  const card = await openThreads(page)
  for (let n = 1; n <= 9; n++) await addTo(request, `https://docs.acme.dev/beds/plan-${n}`)
  await page.setViewportSize({ width: 390, height: 844 })
  const key = card.getByTestId('artifact-key')
  await expect(key).toContainText(/\d{2}/)
  const clear = (c: Locator) => c.evaluate((e) => {
    const k = e.querySelector('[data-testid="artifact-key"]')!.getBoundingClientRect()
    const id = e.querySelector('.org-thread-id')?.getBoundingClientRect()
    return !id || !id.width || k.right <= id.left || k.bottom <= id.top || k.top >= id.bottom
  })
  expect(await clear(card)).toBe(true)
  await shot(card, 'phone-many')
  // A finger's ground: 44 px tall around the small count.
  expect(await key.evaluate((e) => parseFloat(getComputedStyle(e, '::before').height))).toBeGreaterThanOrEqual(44)
  await page.getByTestId('org-threads-view-card').click()
  await page.getByTestId('org-threads-card-thread').click()
  const one = page.locator(`.one-card .org-thread[data-thread-id="${THREAD}"]`)
  for (let n = 0; n < 4 && !(await one.isVisible()); n++) await page.getByTestId('one-card-next').click()
  const count = one.getByTestId('artifact-key')
  await expect(count).toBeVisible()
  await shot(page.locator('.one-card'), 'phone-card-view')
  // Nothing lies over it: a press reaches it and opens the list.
  await count.click({ timeout: 5_000 })
  await expect(page.getByTestId('artifact-list')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByTestId('org-threads-view-list').click()
})

test('the session header lists what the task made, the merged review included', async ({ page, request }) => {
  await openHome(page)
  const row = await taskRowFromSearch(page, 'Change status fixture', MAKER)
  await row.locator('.todo-item-title').click()
  const panel = page.locator('.session-panel[data-session-id="pw-changes-session"]')
  await expect(panel).toBeVisible({ timeout: 30_000 })
  await expect(headerLabelsButton(panel)).toHaveText(/4 tags/)
  await headerLabelsButton(panel).click()
  const list = page.getByTestId('session-header-labels-flyout')
  await expect(list.getByTestId('artifact-item')).toHaveCount(4)
  await expect(list.locator('[data-target$="CR-0990"]')).toContainText('Deployed')
  await shot(list, 'session-list')
  // A link that reaches the task while the list is closed is there when it is opened again.
  const late = 'https://docs.acme.dev/runbooks/late'
  await page.keyboard.press('Escape')
  await send(request, 'post', '/api/v1/artifacts', { task: MAKER, add: late })
  await expect(headerLabelsButton(panel)).toHaveText(/5 tags/, { timeout: 30_000 })
  await headerLabelsButton(panel).click()
  await expect(list.locator(`[data-target="${late}"]`)).toBeVisible()
  await list.locator(`[data-target="${late}"]`).getByTestId('artifact-remove').click()
  await expect(list.getByTestId('artifact-item')).toHaveCount(4)
  await list.locator('[data-target$="CR-1001"]').getByTestId('artifact-name').click()
  await expect(page.getByTestId('change-card').getByTestId('artifact-made')).toContainText('Change status fixture task')
  await shot(page.getByTestId('change-card'), 'session-review-card')
})

test('a task that holds nothing takes its first from the menu, and the open list stays where it is', async ({ page, request }) => {
  await openHome(page)
  const panel = page.locator('.session-panel').first()
  if (!(await panel.isVisible())) {
    await (await taskRowFromSearch(page, LEAD, ids.lead)).locator('.todo-item-title').click()
    await expect(panel).toBeVisible({ timeout: 30_000 })
  }
  await expect(headerLabelsButton(panel)).toHaveCount(0)
  await panel.locator('.session-panel-header .task-kebab-btn').first().click()
  await expect(page.getByTestId('session-menu-artifacts')).toHaveText('Add artifact')
  await page.getByTestId('session-menu-artifacts').click()
  const list = page.getByTestId('session-header-labels-flyout').filter({ visible: true }), field = list.getByTestId('artifact-add-input')
  await expect(field).toBeFocused()
  const was = (await list.boundingBox())!
  await field.fill('https://docs.acme.dev/beds/first-plan')
  await field.press('Enter')
  await expect(list.getByTestId('artifact-item')).toHaveCount(1)
  await expect(headerLabelsButton(panel)).toContainText('1')
  const is = (await list.boundingBox())!
  expect([Math.round(is.x), Math.round(is.y)]).toEqual([Math.round(was.x), Math.round(was.y)])
  await shot(page.locator('body'), 'session-first')
  await page.keyboard.press('Escape')
  await expect(list).toHaveCount(0)
  // It has a control now: the menu offers no second way.
  await panel.locator('.session-panel-header .task-kebab-btn').first().click()
  await expect(page.getByTestId('session-kebab-open')).toBeVisible()
  await expect(page.getByTestId('session-menu-artifacts')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await send(request, 'post', '/api/v1/artifacts', { task: ids.lead, remove: 'https://docs.acme.dev/beds/first-plan' })
})

test('at phone width the menu opens the list of the task', async ({ page }) => {
  await openHome(page)
  await (await taskRowFromSearch(page, 'Change status fixture task', MAKER)).locator('.todo-item-title').click()
  await expect(headerLabelsButton(page.locator('.session-panel[data-session-id="pw-changes-session"]').first())).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('.task-kebab-btn:visible').first().click()
  await page.getByTestId('session-menu-artifacts').click()
  const list = page.getByTestId('session-header-labels-flyout').filter({ visible: true })
  await expect(list.getByTestId('artifact-item').first()).toBeVisible()
  const box = (await list.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(390)
  await shot(page.locator('body'), 'phone-task')
  await list.getByTestId('artifact-add-input').click()
  await expect(list).toBeVisible()
})

test('a search for a review says who made it, apart from who only names it', async ({ page }) => {
  // The fixture runs with its index off, and a thread on a list that is not the maker's lead's is found by it
  // (tests/web/routes/artifacts-v1.test.ts): the answer is the server's own, with that thread put in.
  await page.route((url) => url.pathname === '/api/search', async (route) => {
    const answer = await route.fetch()
    const json = await answer.json() as { links?: Array<{ made_by?: unknown; threads?: unknown }> }
    for (const l of json.links ?? []) if (l.made_by) l.threads = [{ id: THREAD, title: 'The seed list prints twice', node: ids.lead }]
    await route.fulfill({ response: answer, json })
  })
  await openHome(page)
  const field = page.locator('.todo-search-input')
  await field.fill('CR-1001')
  const answer = page.getByTestId('link-answer')
  await expect(answer.getByTestId('link-answer-made')).toContainText('Change status fixture task', { timeout: 30_000 })
  await expect(answer.getByTestId('link-answer-thread')).toHaveText('The seed list prints twice')
  await expect(answer.getByTestId('link-answer-mentions')).toContainText(`Weekly release list ${STAMP}`)
  await shot(page.locator('.todo-panel').first(), 'search-answer')
  await field.fill('CR-7777')
  await expect(page.getByTestId('link-answer-none')).toHaveText('No record of who made CR-7777', { timeout: 30_000 })
  // A word shaped like a number is a search as any other.
  await field.fill('gpt-5')
  await expect(page.getByTestId('link-answer')).toHaveCount(0)
  await field.fill(`release list ${STAMP}`)
  await expect(page.locator('.todo-panel').first()).toContainText(`Weekly release list ${STAMP}`, { timeout: 30_000 })
})

test('off, the card is as before', async ({ page }) => {
  await pinPageFlags(page, {}, ['artifacts_shown'])
  const card = await openThreads(page)
  await expect(card.getByTestId('artifact-head')).toHaveCount(0)
})

test('off, the session header and the search are as before', async ({ page }) => {
  await pinPageFlags(page, {}, ['artifacts_shown'])
  await openHome(page)
  const row = await taskRowFromSearch(page, 'Change status fixture', MAKER)
  await row.locator('.todo-item-title').click()
  const panel = page.locator('.session-panel[data-session-id="pw-changes-session"]')
  await headerLabelsButton(panel).click()
  await expect(page.getByTestId('session-header-labels-flyout').first()).toBeVisible()
  await expect(page.getByTestId('artifact-item')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.locator('.todo-search-input').fill('CR-1001')
  await expect(page.locator('.todo-panel').first()).toContainText(`Weekly release list ${STAMP}`, { timeout: 30_000 })
  await expect(page.getByTestId('link-answer')).toHaveCount(0)
})
