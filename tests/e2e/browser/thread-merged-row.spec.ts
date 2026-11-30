/**
 * A merged thread as the user sees it in a lead's Threads (web/src/components/org/MergedThreadRow.tsx,
 * closed-reason.ts; 2026-11-29, the user, paraphrased: a merged thread is closed, archived with a
 * clear reason, and links to where it went), and the card's summary note with a reply as its
 * thread's reply (experiment threads_reply_tag):
 *
 *  1. two of his threads, one merged into the other: the merged one leaves the open list; in the
 *     closed ones it is one quiet line, its title then "Merged into" the other's title as a link, who
 *     and when, with no Acknowledge, reply box, Snooze or Reopen; the link opens the thread it went
 *     into, marked; a thread he acknowledged says so in words; the same after a reload; in a 320 px
 *     pane the line wraps inside the pane;
 *  2. a card whose summary is Walnut's stand-in says "has not written a summary yet" with the
 *     experiment off, and not with it on.
 * The fixture is shared, so this file makes its own project and removes what it made; the two
 * experiments only choose what the page draws, so they are pinned on the page (page-flags.ts), never
 * set on the server.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const LED = `Merged rows ${STAMP}`
const made: string[] = []
const ids = { lead: '', target: '', merged: '', acked: '', standIn: '' }
const SHOTS = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/shots`
/** What the page reads for the two experiments: the one card on, the reply tag as a test sets it. */
const pinned = { threads_one_card: true, threads_reply_tag: false }

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)
test.use({ video: 'on', viewport: { width: 1280, height: 800 } })

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`
const card = (page: Page, id: string) => page.locator(`[data-testid="org-thread"][data-thread-id="${id}"]`)

async function post<T>(request: APIRequestContext, url: string, data: unknown): Promise<T> {
  const res = await request.post(url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

async function patch(request: APIRequestContext, id: string, data: unknown): Promise<void> {
  const res = await request.patch(`/api/v1/tasks/${ids.lead}/threads/${id}`, { data })
  expect(res.ok(), await res.text()).toBe(true)
}

/** The page's config reads carry `pinned` (read at each read, so a reload takes a change). */
async function pinFlags(page: Page): Promise<void> {
  await page.route('**/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const res = await route.fetch()
    const body = await res.json() as { config?: { experimental?: Record<string, boolean> } }
    body.config = { ...body.config, experimental: { ...body.config?.experimental, ...pinned } }
    await route.fulfill({ response: res, json: body })
  })
}

async function removeTask(request: APIRequestContext, id: string): Promise<void> {
  for (let i = 0; i < 10; i++) {
    const res = await request.delete(`/api/tasks/${id}?force=true`)
    if (res.ok() || res.status() === 404) return
    await new Promise((r) => setTimeout(r, 500))
  }
}

/** His message on the lead's Threads, filed as its own thread (an hour apart, so no join by timing). */
async function his(request: APIRequestContext, text: string, minAgo: number): Promise<string> {
  const at = new Date(Date.now() - minAgo * 60_000).toISOString()
  return (await post<{ thread: { id: string } }>(request, `/api/v1/tasks/${ids.lead}/threads`, { text, at })).thread.id
}

async function openThreads(page: Page, railPct?: number): Promise<void> {
  await isolateUiPrefs(page)
  await pinFlags(page)
  await page.addInitScript((pct) => {
    // The ones in progress start open, so every card here is drawn.
    localStorage.setItem('open-walnut-view:org.threads.showInProgress', 'true')
    if (pct) localStorage.setItem('open-walnut-org-rail-w-vp', String(pct))
  }, railPct ?? 0)
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(LED)}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey(LED))
  await expect(detail.getByTestId('org-top')).toHaveAttribute('data-view', 'threads')
}

/** The closed ones of the week, unfolded (the fold is kept across a reload: view-memory.ts). */
async function showClosed(page: Page): Promise<void> {
  const toggle = page.getByTestId('org-threads-closed')
  await expect(toggle).toBeVisible()
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
}

async function shot(page: Page, name: string): Promise<string> {
  fs.mkdirSync(SHOTS, { recursive: true })
  const file = `${SHOTS}/thread-merged-row-${name}-${test.info().project.name}.png`
  await page.getByTestId('org-rail').screenshot({ path: file })
  return file
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(120_000)
  // A project with two or more teams gets a lead (org_contact).
  for (const title of [`Barn work ${STAMP}`, `Garden work ${STAMP}`]) {
    const { task } = await post<{ task: { id: string } }>(request, '/api/tasks', { title, project: LED, source: 'local' })
    made.push(task.id)
  }
  ids.lead = (await post<{ task: { id: string } }>(request, '/api/v1/org/contact', { to: LED })).task.id
  made.push(ids.lead)
  ids.target = await his(request, `Fix the barn roof before the rain ${STAMP}`, 300)
  ids.merged = await his(request, `The barn roof leaks over the hay too ${STAMP}`, 200)
  ids.acked = await his(request, `Order more hay ${STAMP}`, 150)
  ids.standIn = await his(request, `Plan the garden beds ${STAMP}`, 100)
  await patch(request, ids.target, { title: `Barn roof ${STAMP}`, reply: 'The roofer comes on Saturday; both leaks are on his list.', state: 'answered' })
  await patch(request, ids.acked, { reply: 'Ordered 20 bales.', state: 'answered' })
  await patch(request, ids.acked, { close: 'acked' })
  // A thread with only the gist of his ask: its card shows Walnut's stand-in summary.
  await patch(request, ids.standIn, { title: `Garden beds ${STAMP}`, ask: 'Where the three new beds go and what is planted in each', state: 'answered' })
  // He puts the second remark under the first (the write his client sends: thread_update merge_into).
  await patch(request, ids.merged, { merge_into: ids.target })
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

test('a merged thread is one quiet closed line that links to the thread it went into', async ({ page }) => {
  await openThreads(page)
  // Out of the open list: only the thread it went into is there, holding both remarks.
  await expect(card(page, ids.target)).toBeVisible()
  await expect(card(page, ids.merged)).toHaveCount(0)
  await showClosed(page)
  const row = card(page, ids.merged)
  await expect(row).toBeVisible()
  await expect(row).toHaveAttribute('data-merged-into', ids.target)
  await expect(row.getByTestId('org-thread-title')).toHaveText(`The barn roof leaks over the hay too ${STAMP}`)
  await expect(row.getByTestId('org-thread-closed')).toHaveText(new RegExp(`^Merged into Barn roof ${STAMP} by you \\u00b7 `))
  // Nothing to act on: its messages are in the thread it went into.
  for (const id of ['org-thread-ack', 'org-thread-reopen', 'org-thread-snooze', 'org-thread-follow-up']) await expect(row.getByTestId(id)).toHaveCount(0)
  await expect(row.locator('textarea')).toHaveCount(0)
  // Every closed row says why in words: the one he acknowledged too.
  await expect(card(page, ids.acked).getByTestId('org-thread-closed')).toHaveText(/^You acknowledged it \u00b7 /)
  await row.scrollIntoViewIfNeeded()
  await shot(page, '1-closed-1280')

  // The link opens the thread it went into, marked.
  await row.getByTestId('org-thread-merged-into').click()
  await expect(card(page, ids.target)).toHaveAttribute('data-focused', 'true')
  await expect(card(page, ids.target)).toBeInViewport()

  // A reload reads the same.
  await page.reload()
  await expect(page.getByTestId('org-detail')).toHaveAttribute('data-key', rowKey(LED))
  await showClosed(page)
  await expect(card(page, ids.merged).getByTestId('org-thread-closed')).toHaveText(new RegExp(`^Merged into Barn roof ${STAMP} by you`))
})

test('in a 320 px pane the merged line wraps inside the pane, its link whole', async ({ page }) => {
  // 25% of a 1280 px window: the narrowest the pane is dragged to at this size.
  await openThreads(page, 25)
  const rail = page.getByTestId('org-rail')
  const railBox = (await rail.boundingBox())!
  expect(Math.round(railBox.width)).toBeLessThanOrEqual(330)
  await showClosed(page)
  const row = card(page, ids.merged)
  await row.scrollIntoViewIfNeeded()
  const rowBox = (await row.boundingBox())!
  const link = (await row.getByTestId('org-thread-merged-into').boundingBox())!
  expect(rowBox.x + rowBox.width).toBeLessThanOrEqual(railBox.x + railBox.width + 1)
  expect(link.x + link.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 1)
  // No sideways scroll inside the row.
  expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await shot(page, '2-closed-320')
})

test('with a reply as its thread\'s reply, a stand-in summary has no "has not written a summary yet" line', async ({ page }) => {
  pinned.threads_reply_tag = false
  await openThreads(page)
  const c = card(page, ids.standIn)
  await expect(c.getByTestId('org-thread-reply')).toHaveAttribute('data-by', 'walnut')
  await expect(c.getByTestId('org-thread-stand-in')).toContainText('has not written a summary yet')
  await shot(page, '3-stand-in-tag-off')
  pinned.threads_reply_tag = true
  await page.reload()
  await expect(c.getByTestId('org-thread-reply')).toBeVisible()
  await expect(c.getByTestId('org-thread-stand-in')).toHaveCount(0)
  // The summary itself stays.
  await expect(c.getByTestId('org-thread-reply')).toContainText('three new beds')
  await shot(page, '4-stand-in-tag-on')
  pinned.threads_reply_tag = false
  await page.reload()
  await expect(c.getByTestId('org-thread-stand-in')).toContainText('has not written a summary yet')
})
