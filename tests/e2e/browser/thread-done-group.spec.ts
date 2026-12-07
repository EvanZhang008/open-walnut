/**
 * Two kinds of finished thread on a lead's Threads (src/core/org/thread-done-kind.ts, experiments
 * threads_close_settled and threads_done_group, web/src/components/org/OrgThreadsByState.tsx).
 *
 * The lead keeps one thread waiting on his answer, one answered (a result for him to look at), two
 * done (finished, nothing to look at), one in progress and two closed by Walnut: one answered in the
 * chat, one done a day after its answer.
 *  1. Both switches off: the list and its counts as today: the done threads sit in Done with the
 *     answered one, and count.
 *  2. Group switch on: the done threads leave it for their own Done group, folded and counted, above
 *     Closed; the answered one's group and tag read For your information; nothing done counts on the node.
 *  3. Opened, the group shows both, and it stays open across a reload.
 *  4. Closed rows name why Walnut closed them: answered in the chat, and done a day after.
 *  5. An opened done card asks nothing of him: its Acknowledge is the quiet (secondary) button.
 * Each step is pictured at 1280x800 and at a narrow width. The fixture is shared: this file makes its
 * own project and tasks, and puts the switches back.
 */
import fs from 'node:fs'
import { FOR_INFO_LABEL } from '../../../src/core/org/thread-group-label'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { serverFlags } from './server-flags'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Done kinds ${STAMP}`
const made: string[] = []
const ids = { lead: '' }
const SHOTS = process.env.THREAD_DONE_SHOTS ?? `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/proof/settle`
const flags = serverFlags()
const NARROW = { width: 900, height: 800 }
const WIDE = { width: 1280, height: 800 }

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)
test.use({ viewport: WIDE })

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`
const th = (n: number) => `th-e${String(n).padStart(9, '0')}`
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

/** One of his requests, asked `askedMin` ago and answered a minute later. */
function thread(n: number, title: string, askedMin: number, extra: Record<string, unknown> = {}) {
  return {
    id: th(n), title, titled: true, state: 'answered', reply: `${title}: handled.`, replyAt: ago(askedMin - 1), createdAt: ago(askedMin), updatedAt: ago(askedMin - 1),
    messages: [{ id: `tm-e0000000${n}`, at: ago(askedMin), text: `${title}?`, via: 'chat', answer: { at: ago(askedMin - 1), text: `${title}: handled.` } }],
    ...extra,
  }
}

function writeThreads(home: string): void {
  const dir = `${home}/org/threads`
  fs.mkdirSync(dir, { recursive: true })
  const read = (min: number) => ({ readAt: ago(min) })
  // Closed within the day, so under Closed and not yet Archived (thread-groups.ts ARCHIVE_AFTER_MS).
  const closedOne = (n: number, title: string, askedMin: number, closedMin: number, settled: 'chat' | 'day') => {
    const t = thread(n, title, askedMin, settled === 'day' ? { doneAt: ago(askedMin - 1) } : {})
    return { ...t, messages: t.messages.map((m) => ({ ...m, ...read(closedMin) })), known: { through: t.messages[0].id, at: ago(closedMin), by: 'agent' }, closed: { how: 'acked', at: ago(closedMin), by: 'agent', settled } }
  }
  fs.writeFileSync(`${dir}/${ids.lead}.json`, JSON.stringify({ version: 1, taskId: ids.lead, threads: [
    // A real decision: two choices as buttons, the recommended one first.
    thread(1, 'Which roses for the south bed', 40, {
      state: 'needs', needsAt: ago(39), ask: 'Climbing or shrub roses for the south bed?',
      reply: 'Pick the roses for the south bed. I recommend shrub roses: they need no tying, and the bed gets full sun.',
      options: [{ id: 'shrub', label: 'Shrub roses', recommended: true }, { id: 'climbing', label: 'Climbing roses' }],
    }),
    thread(2, 'Soil test results for the vegetable beds', 50, { reply: 'pH reads 6.4 in all four beds; the report is in the shed folder.' }),
    thread(3, 'Order the seed trays', 70, { reply: 'Ordered twelve trays; they arrive Friday.', doneAt: ago(68) }),
    thread(4, 'Book the hedge trimming', 90, { reply: 'Booked for Tuesday morning.', doneAt: ago(88) }),
    thread(5, 'Repair the greenhouse door', 30, { state: 'working', reply: 'Replacing the hinge now.' }),
    closedOne(6, 'When to prune the pear tree', 600, 590, 'chat'),
    closedOne(7, 'Clean the bird bath', 1600, 150, 'day'),
  ] }))
}

async function post<T>(request: APIRequestContext, url: string, data: unknown): Promise<T> {
  const res = await request.post(url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

async function removeTask(request: APIRequestContext, id: string): Promise<void> {
  for (let i = 0; i < 10; i++) {
    const res = await request.delete(`/api/tasks/${id}?force=true`)
    if (res.ok() || res.status() === 404) return
    await new Promise((r) => setTimeout(r, 500))
  }
}

const group = (page: Page, g: string) => page.locator(`[data-testid="org-thread-group"][data-group="${g}"]`)
const cardOf = (page: Page, n: number) => page.locator(`[data-testid="org-thread"][data-thread-id="${th(n)}"]`)

async function openLead(page: Page): Promise<void> {
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(PROJECT)}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey(PROJECT))
  await expect(detail.getByTestId('org-top')).toHaveAttribute('data-view', 'threads')
  await expect(page.getByTestId('org-thread-groups')).toBeVisible({ timeout: 30_000 })
}

/** Where a picture's Threads pane is scrolled to: a group or a card (by number), at its top or its bottom. */
type Spot = { at: string | number; block?: 'start' | 'end' }
/** The page at 1280x800, then at the narrow width (900), each with the Threads pane scrolled to its spot. */
async function shots(page: Page, name: string, wide: Spot, narrow: Spot = wide): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  for (const [size, vp, spot] of [['1280', WIDE, wide], ['narrow', NARROW, narrow]] as const) {
    await page.setViewportSize(vp)
    await page.waitForTimeout(400)
    const el = typeof spot.at === 'number' ? cardOf(page, spot.at) : group(page, spot.at)
    await el.evaluate((e, block) => e.scrollIntoView({ block }), spot.block ?? 'start')
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${SHOTS}/${name}-${size}.png` })
  }
  await page.setViewportSize(WIDE)
}
/** The same scroll for pictures 1 and 2: the list from its top (Needs you), and at 900 px the folded rows at the bottom. */
const LIST_WIDE: Spot = { at: 'needs' }
const LIST_NARROW: Spot = { at: 'done', block: 'end' }

test.beforeAll(async ({ request }) => {
  test.setTimeout(150_000)
  for (const title of [`Front beds ${STAMP}`, `Back lawn ${STAMP}`]) {
    made.push((await post<{ task: { id: string } }>(request, '/api/tasks', { title, project: PROJECT, source: 'local' })).task.id)
  }
  ids.lead = (await post<{ task: { id: string } }>(request, '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  writeThreads(walnutHome)
})

test.afterAll(async ({ request }) => {
  await flags.restore(request)
  for (const id of made.reverse()) await removeTask(request, id)
})

test('both switches off: done threads read Done with the answered one, and count, as today', async ({ page, request }) => {
  await flags.set(request, { brief_off: true, threads_one_card: true, threads_close_settled: false, threads_done_group: false })
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  await expect(group(page, 'needs').getByTestId('org-thread')).toHaveCount(1)
  const read = group(page, 'read')
  await expect(read.getByTestId('org-thread-group-head')).toContainText('Done')
  await expect(read.getByTestId('org-thread')).toHaveCount(3)
  await expect(group(page, 'finished')).toHaveCount(0)
  await expect(cardOf(page, 3).getByTestId('org-thread-state')).toHaveText('Done')
  await expect(group(page, 'working').getByTestId('org-thread-group-count')).toHaveText('1')
  await expect(group(page, 'done').getByTestId('org-thread-group-count')).toHaveText('2')
  // The Needs you card is a decision with its two choices.
  await expect(cardOf(page, 1).getByTestId('org-answer-option')).toHaveCount(2)
  // Today's counts: the done threads count with the rest.
  const route = await (await request.get(`/api/v1/tasks/${ids.lead}/threads`)).json() as { threads: Array<{ id: string; counted?: boolean }> }
  expect(route.threads.filter((t) => t.counted).map((t) => t.id).sort()).toEqual([th(1), th(2), th(3), th(4)])
  await expect(cardOf(page, 3).getByTestId('org-thread-ack')).toHaveClass(/btn-primary/)
  await shots(page, '1-today', LIST_WIDE, LIST_NARROW)
})

test('group switch on: done threads fold into their own group above Closed, For your information keeps the answered one; it stays open across a reload', async ({ page, request }) => {
  await flags.set(request, { brief_off: true, threads_one_card: true, threads_close_settled: true, threads_done_group: true })
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  const read = group(page, 'read')
  await expect(read.getByTestId('org-thread-group-head')).toContainText(FOR_INFO_LABEL, { timeout: 15_000 })
  await expect(read.getByTestId('org-thread')).toHaveCount(1)
  await expect(cardOf(page, 2).getByTestId('org-thread-state')).toHaveText(FOR_INFO_LABEL)
  const finished = group(page, 'finished')
  await expect(finished).toHaveAttribute('data-open', 'false')
  await expect(finished.getByTestId('org-thread-group-head')).toContainText('Done')
  await expect(finished.getByTestId('org-thread-group-count')).toHaveText('2')
  await expect(finished.getByTestId('org-thread')).toHaveCount(0)
  // Above Closed, below the open groups.
  const order = await page.getByTestId('org-thread-groups').evaluate((root) => [...root.querySelectorAll('[data-testid="org-thread-group"]')].map((g) => g.getAttribute('data-group')))
  expect(order.indexOf('finished')).toBeLessThan(order.indexOf('done'))
  expect(order.indexOf('read')).toBeLessThan(order.indexOf('finished'))
  // The node's count: only the needs card and the one to review wait for him.
  const route = await (await request.get(`/api/v1/tasks/${ids.lead}/threads`)).json() as { threads: Array<{ id: string; counted?: boolean }> }
  expect(route.threads.filter((t) => t.counted).map((t) => t.id).sort()).toEqual([th(1), th(2)])
  await shots(page, '2-group-folded', LIST_WIDE, LIST_NARROW)

  await finished.getByTestId('org-thread-group-head').click()
  await expect(finished).toHaveAttribute('data-open', 'true')
  await expect(finished.getByTestId('org-thread')).toHaveCount(2)
  await expect(cardOf(page, 3).getByTestId('org-thread-state')).toHaveText('Done')
  await shots(page, '3-group-open', { at: 'finished' })

  await page.reload()
  await openLead(page)
  await expect(group(page, 'finished')).toHaveAttribute('data-open', 'true')
  await expect(group(page, 'finished').getByTestId('org-thread')).toHaveCount(2)
})

test('closed rows say why Walnut closed them', async ({ page, request }) => {
  await flags.set(request, { brief_off: true, threads_one_card: true, threads_close_settled: true, threads_done_group: true })
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  const closed = group(page, 'done')
  await expect(closed.getByTestId('org-thread-group-head')).toContainText('Closed')
  if ((await closed.getAttribute('data-open')) !== 'true') await closed.getByTestId('org-thread-group-head').click()
  await expect(cardOf(page, 6).getByTestId('org-thread-closed')).toContainText('Answered in the chat')
  await expect(cardOf(page, 7).getByTestId('org-thread-closed')).toContainText('Done, a day passed')
  await shots(page, '4-closed-reasons', { at: 6 })
})

test('an opened done card asks nothing of him: its Acknowledge is the quiet button', async ({ page, request }) => {
  await flags.set(request, { brief_off: true, threads_one_card: true, threads_close_settled: true, threads_done_group: true })
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  const finished = group(page, 'finished')
  if ((await finished.getAttribute('data-open')) !== 'true') await finished.getByTestId('org-thread-group-head').click()
  const ack = cardOf(page, 3).getByTestId('org-thread-ack')
  await expect(ack).toBeVisible()
  await expect(ack).not.toHaveClass(/btn-primary/)
  await expect(ack).not.toHaveAttribute('data-primary', '')
  // The one to review keeps the primary one.
  await expect(cardOf(page, 2).getByTestId('org-thread-ack')).toHaveClass(/btn-primary/)
  await shots(page, '5-done-card', { at: 3 })
})
