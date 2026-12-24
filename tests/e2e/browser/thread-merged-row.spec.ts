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
 *     pane the line wraps inside the pane, a target title of about 110 characters too; at a 390 px
 *     phone width the link, underlined at rest, is at least 44 px tall;
 *  2. a card whose summary is Walnut's stand-in: from the node's latest answer, its note goes with
 *     the experiment on (the reply is the card's text); from his ask in the node's words, it keeps
 *     "What you asked, in <node>'s words" and drops only "has not written a summary yet"; so does
 *     one from the node's own post ("From <node>'s post"). Off: every note as before;
 *  3. the merged row's \u00d7 folds it to one line like every card's, and Show brings it back.
 * The fixture is shared, so this file makes its own project and removes what it made; the two
 * experiments only choose what the page draws, so they are pinned on the page (page-flags.ts), never
 * set on the server.
 */
import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { nodeSays, startNode } from './thread-reply-card-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const LED = `Merged rows ${STAMP}`
const made: string[] = []
const ids = { lead: '', target: '', merged: '', acked: '', standIn: '', answered: 'th-5e7a2d0c1b01', opened: 'th-5e7a2d0c1b02', longTarget: '', longMerged: '' }
/** A target title of 110 characters, about the longest a thread's title gets. */
const LONG_TITLE = `Replace every leaning post of the long north fence along the orchard road before the spring rains ${STAMP}`.padEnd(110, '.')
const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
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

/** One card or row alone, scrolled into view. */
async function shotOf(el: Locator, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await el.scrollIntoViewIfNeeded()
  await el.screenshot({ path: `${SHOTS}/thread-merged-row-${name}-${test.info().project.name}.png` })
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
  // One thread as the server keeps it once the lead answered him in chat and wrote no summary: its
  // card shows that answer as Walnut's stand-in. Written before anything reads the lead's threads.
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
  const file = path.join(walnutHome, 'org', 'threads', `${ids.lead}.json`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({
    version: 1, taskId: ids.lead, threads: [{
      id: ids.answered, title: `Compost bins ${STAMP}`, titled: true, state: 'answered', createdAt: at(400), updatedAt: at(390),
      messages: [{ id: 'tm-5e7a2d0c1b0101', at: at(400), via: 'chat', text: 'Where do the compost bins go?', answer: { at: at(390), text: 'Behind the shed, out of the wind; the two old bins are emptied first.' } }],
    }, {
      // One the lead opened itself, with no summary yet: its card shows the post as Walnut's stand-in.
      id: ids.opened, title: `Mail: the nursery asks ${STAMP}`, titled: true, state: 'answered', createdAt: at(380), updatedAt: at(380), messages: [],
      opener: { text: 'The nursery wrote: the apple saplings arrive on Thursday.', at: at(380), from: 'mail', by: `task:${ids.lead}` },
    }],
  }))
  // The lead's own session, whose words its summaries are; the file above was written first.
  await startNode(request, ids.lead)
  ids.target = await his(request, `Fix the barn roof before the rain ${STAMP}`, 300)
  ids.merged = await his(request, `The barn roof leaks over the hay too ${STAMP}`, 200)
  ids.acked = await his(request, `Order more hay ${STAMP}`, 150)
  ids.standIn = await his(request, `Plan the garden beds ${STAMP}`, 100)
  await nodeSays(request, ids.lead, ids.target, { title: `Barn roof ${STAMP}`, reply: 'The roofer comes on Saturday; both leaks are on his list.', state: 'answered' })
  await nodeSays(request, ids.lead, ids.acked, { reply: 'Ordered 20 bales.', state: 'answered' })
  await patch(request, ids.acked, { close: 'acked' })
  // A thread with only the gist of his ask: its card shows Walnut's stand-in summary.
  await patch(request, ids.standIn, { title: `Garden beds ${STAMP}`, ask: 'Where the three new beds go and what is planted in each', state: 'answered' })
  // He puts the second remark under the first (the write his client sends: thread_update merge_into).
  await patch(request, ids.merged, { merge_into: ids.target, left_open: 'none' })
  // A target with a title of about the longest kind, and a remark merged into it.
  ids.longTarget = await his(request, `Fix the north fence ${STAMP}`, 90)
  ids.longMerged = await his(request, `The fence by the orchard road leans as well ${STAMP}`, 80)
  await nodeSays(request, ids.lead, ids.longTarget, { title: LONG_TITLE, reply: 'The fencer comes next week.', state: 'answered' })
  await patch(request, ids.longMerged, { merge_into: ids.longTarget, left_open: 'none' })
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

  // Its \u00d7 folds it to one line, as every card's does; Show brings it back.
  await card(page, ids.merged).getByTestId('org-thread-close').click()
  await expect(card(page, ids.merged)).toHaveAttribute('data-user-folded', 'true')
  await expect(card(page, ids.merged).getByTestId('org-thread-title')).toHaveText(`The barn roof leaks over the hay too ${STAMP}`)
  await card(page, ids.merged).getByTestId('org-thread-show').click()
  await expect(card(page, ids.merged).getByTestId('org-thread-merged-into')).toBeVisible()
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

test('in a 320 px pane a target title of about 110 characters wraps whole inside the row', async ({ page }) => {
  await openThreads(page, 25)
  const railBox = (await page.getByTestId('org-rail').boundingBox())!
  expect(Math.round(railBox.width)).toBeLessThanOrEqual(330)
  await showClosed(page)
  const row = card(page, ids.longMerged)
  await row.scrollIntoViewIfNeeded()
  const link = row.getByTestId('org-thread-merged-into')
  await expect(link).toHaveText(LONG_TITLE)
  const rowBox = (await row.boundingBox())!
  const linkBox = (await link.boundingBox())!
  expect(linkBox.x + linkBox.width).toBeLessThanOrEqual(railBox.x + railBox.width + 1)
  expect(linkBox.x + linkBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 1)
  // Whole, on several lines: no ellipsis, no sideways scroll in the row or in the link.
  expect(linkBox.height).toBeGreaterThan(30)
  expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  expect(await link.evaluate((el) => ({ over: el.scrollWidth > el.clientWidth + 1, ellipsis: getComputedStyle(el).textOverflow }))).toEqual({ over: false, ellipsis: 'clip' })
  // Told apart from the words beside it by more than its colour.
  expect(await link.evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe('underline')
  await shot(page, '5-long-title-320')
})

test('at a 390 px phone width the link is underlined and at least 44 px tall to tap', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await isolateUiPrefs(page)
  await pinFlags(page)
  await page.addInitScript(() => { localStorage.setItem('open-walnut-view:org.threads.showInProgress', 'true') })
  await loadHome(page)
  // The phone's sidebar is a drawer behind the top bar's Menu.
  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  await page.getByTestId('sidebar-org').click()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(LED)}"]`).click()
  await expect(page.getByTestId('org-detail')).toHaveAttribute('data-key', rowKey(LED))
  await showClosed(page)
  const row = card(page, ids.merged)
  await row.scrollIntoViewIfNeeded()
  const link = row.getByTestId('org-thread-merged-into')
  const box = (await link.boundingBox())!
  expect(box.height).toBeGreaterThanOrEqual(44)
  expect(await link.evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe('underline')
  // Nothing drawn around it: it reads as a link, not a key.
  expect(await link.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgba(0, 0, 0, 0)')
  // Its sentence fits the row, and nothing scrolls sideways (the close key's 44 px tap area, as on
  // every card, may reach past the row's edge without drawing anything there).
  const rowBox = (await row.boundingBox())!
  const words = (await row.getByTestId('org-thread-closed').boundingBox())!
  expect(words.x + words.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 1)
  expect(await page.evaluate(() => document.scrollingElement!.scrollWidth <= window.innerWidth)).toBe(true)
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/thread-merged-row-6-phone-390-${test.info().project.name}.png` })
})

test('a stand-in from his latest answer has no note with the reply tag on; one from his ask keeps where its words come from', async ({ page }) => {
  const NOTE = 'has not written a summary yet'
  for (const on of [false, true]) {
    pinned.threads_reply_tag = on
    await openThreads(page)
    const answer = card(page, ids.answered)
    const ask = card(page, ids.standIn)
    const post = card(page, ids.opened)
    await expect(answer.getByTestId('org-thread-reply')).toHaveAttribute('data-by', 'walnut')
    await expect(answer.getByTestId('org-thread-reply')).toContainText('Behind the shed')
    await expect(ask.getByTestId('org-thread-reply')).toHaveAttribute('data-by', 'walnut')
    await expect(ask.getByTestId('org-thread-reply')).toContainText('three new beds')
    if (on) {
      // The reply is the card's text by design: no note.
      await expect(answer.getByTestId('org-thread-stand-in')).toHaveCount(0)
      // His ask in the node's words is no answer: where the words come from stays, the summary clause goes.
      await expect(ask.getByTestId('org-thread-stand-in')).toHaveText(/^What you asked, in .+'s words$/)
      // The node's own post is no answer to him either: it says it is a post.
      await expect(post.getByTestId('org-thread-stand-in')).toHaveText(/^From .+'s post$/)
    } else {
      await expect(answer.getByTestId('org-thread-stand-in')).toHaveText(new RegExp(`^From .+'s latest answer; .+ ${NOTE}$`))
      await expect(ask.getByTestId('org-thread-stand-in')).toHaveText(new RegExp(`^What you asked, in .+'s words; .+ ${NOTE}$`))
      await expect(post.getByTestId('org-thread-stand-in')).toHaveText(new RegExp(`^From .+'s post; .+ ${NOTE}$`))
    }
    await shotOf(answer, on ? '8-answer-tag-on' : '7-answer-tag-off')
    await shotOf(ask, on ? '10-ask-tag-on' : '9-ask-tag-off')
  }
  pinned.threads_reply_tag = false
})
