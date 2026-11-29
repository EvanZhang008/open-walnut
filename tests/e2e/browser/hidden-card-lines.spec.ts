/**
 * The card lines in a reply's "Hidden by Walnut" fold render as threads he can click, and each
 * thread card shows its id, both with the developer switch on (Settings > Advanced "Show lines
 * Walnut hides"; web/src/components/sessions/hidden-card-lines.tsx, web/src/components/org/ThreadIdMark.tsx;
 * 2026-11-29: the user keeps the switch on and asked for the lines rendered, each thread one click
 * away, and for each thread's id on its card).
 *
 * A lead with two threads of its own; a third was merged into the first (its id lives on in the
 * first's `was`). The lead's reply ends with two card lines (one with a title, a state and a
 * summary; one merge line) and one other hidden line: the history the page reads gets that reply
 * added (page.route), so nothing of it is applied on the shared fixture server.
 *  1. Off: no fold under the reply, no id on any card, no filed line under his message.
 *  2. On: the fold opens to the rows and the raw line (the turn's later message that was only a
 *     card line included); a click on the first row's title, with the side bar on Tasks, brings
 *     Threads back with that thread's card in view and focused. His message he only typed says
 *     where Walnut filed it ("New thread", its title and id), and that line opens it too.
 *  3. Each card in the Threads list shows its id; a click on it copies it and opens or folds nothing.
 *  4. At a 320 px Threads pane and at a phone's width nothing overlaps or is cut off.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { showTasks } from './org-view-helpers'
import { card, openLead, removeTask, send, startSession } from './lead-threads-helpers'
import { pinHiddenLines } from './hidden-lines-helpers'
import { expectNoTextOverlap } from './text-overlap-check'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Card lines ${STAMP}`
const PROOF = process.env.CARDLINK_PROOF ?? `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/proof/cardlink`
const BEDS = `Garden bed layout ${STAMP}`
const SHELF = `Shelf paint ${STAMP}`
const ANSWER = `CL_ANSWER both bed threads are settled ${STAMP}`
const ASK = `CL_ASK how are the bed threads? ${STAMP}`
const made: string[] = []
const ids = { lead: '', sid: '', beds: '', soil: '', shelf: '' }

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)
test.use({ video: 'on', viewport: { width: 1280, height: 800 } })

let topBefore: boolean | null = null

async function topThread(request: APIRequestContext, on: boolean): Promise<void> {
  const res = await request.put('/api/config', { data: { experimental: { top_thread: on } } })
  expect(res.ok(), await res.text()).toBe(true)
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(180_000)
  const cfg = await (await request.get('/api/config')).json() as { config?: { experimental?: Record<string, boolean> } }
  topBefore = !!cfg.config?.experimental?.top_thread
  // The chat as it is without the top thread (the shared fixture may have it on); put back after.
  await topThread(request, false)
  // A project with two tasks gets a lead of its own.
  for (const title of [`Beds ${STAMP}`, `Soil ${STAMP}`]) {
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: PROJECT, source: 'local' })).task.id)
  }
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  // His Threads as the store keeps them: the soil thread was merged into the beds one, so its id
  // lives on in the beds thread's `was` (core/org/threads-model.ts mergeThreads), and a third stays apart.
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const hex = () => crypto.randomBytes(6).toString('hex')
  ids.beds = `th-${hex()}`
  ids.soil = `th-${hex()}`
  ids.shelf = `th-${hex()}`
  const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
  const thread = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
    id, title, titled: true, state: 'answered', reply: `${title}: the summary`, createdAt: at(90), updatedAt: at(5),
    messages: [], opener: { text: `${title}.`, at: at(90), from: 'node', by: `task:${ids.lead}` }, ...extra,
  })
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.lead}.json`, JSON.stringify({ version: 1, taskId: ids.lead, threads: [
    thread(ids.beds, BEDS, { was: [ids.soil] }),
    thread(ids.shelf, SHELF),
  ] }))
  ids.sid = await startSession(request, ids.lead, fixtureRoot)
  const after = (await (await request.get(`/api/v1/tasks/${ids.lead}/threads`)).json()) as { threads: Array<{ id: string; was?: string[] }> }
  expect(after.threads.find((t) => t.id === ids.beds)?.was).toContain(ids.soil)
  expect(after.threads.some((t) => t.id === ids.soil)).toBe(false)
})

test.afterAll(async ({ request }) => {
  if (topBefore !== null) await topThread(request, topBefore)
  for (const id of made) await removeTask(request, id)
})

/** The lead's reply this page reads ends with two card lines and one more hidden line. */
async function withReply(page: Page): Promise<void> {
  const hidden = [
    `<walnut-card thread="${ids.beds}" state="answered" title="${BEDS}" summary="Rows along the fence, drawn in the plan"/>`,
    `<walnut-card thread="${ids.soil}" merge="${ids.beds}"/>`,
    'FOR_USER_STATE: answered',
    // A second message of the turn that was only a card line: the parse hands its line to this
    // reply's hidden lines, after a blank line (history-parse.ts, tests/lib/hidden-lines.test.ts).
    '',
    `<walnut-card thread="${ids.shelf}" state="done"/>`,
  ].join('\n')
  await page.route(`**/api/sessions/${ids.sid}/history**`, async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.has('since') || url.searchParams.has('before')) return route.fallback()
    const res = await route.fetch()
    const body = await res.json() as { messages: Array<Record<string, unknown>> }
    const at = new Date().toISOString()
    body.messages = [...body.messages,
      // Words he only typed: Walnut filed them as a new thread (the row's `threads` hint).
      { role: 'user', text: ASK, timestamp: at, hints: [{ kind: 'threads', text: `filed as new thread ${ids.shelf}.` }] },
      { role: 'assistant', text: ANSWER, hidden, timestamp: at, msgId: `cl-${STAMP}` },
    ]
    await route.fulfill({ response: res, json: body })
  })
}

const chat = (page: Page) => page.locator(`[data-testid="org-chat"] .session-panel[data-session-id="${ids.sid}"]`)
const filed = (page: Page) => chat(page).locator('.session-msg-user').filter({ hasText: ASK }).last().locator('xpath=following-sibling::*[1][@data-testid="msg-filed-thread"]')
const reply = (page: Page) => chat(page).locator('.session-msg').filter({ hasText: ANSWER }).last()
const listCards = (page: Page) => page.getByTestId('org-rail').locator('[data-testid="org-threads"] [data-testid="org-thread"]:not([data-user-folded])')

async function shot(page: Page, name: string, what = page.getByTestId('org-detail')): Promise<void> {
  fs.mkdirSync(PROOF, { recursive: true })
  await what.screenshot({ path: `${PROOF}/${name}.png` })
}

async function openPage(page: Page, on: boolean): Promise<string[]> {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await isolateUiPrefs(page)
  await page.addInitScript(() => { try { localStorage.removeItem('walnut:show-hidden-lines') } catch { /* none */ } })
  await pinHiddenLines(page, on)
  await withReply(page)
  await loadHome(page)
  await openLead(page, PROJECT)
  await expect(reply(page)).toBeVisible({ timeout: 60_000 })
  await expect(card(page, ids.beds)).toBeVisible({ timeout: 30_000 })
  return errors
}

test('off: no fold under the reply and no id on any card', async ({ page }) => {
  const errors = await openPage(page, false)
  await expect(reply(page)).toContainText(ANSWER)
  await page.waitForTimeout(800)
  await expect(reply(page).getByTestId('hidden-lines-fold')).toHaveCount(0)
  await expect(chat(page)).not.toContainText('walnut-card')
  await expect(page.getByTestId('org-thread-id')).toHaveCount(0)
  await expect(chat(page).getByTestId('msg-filed-thread')).toHaveCount(0)
  await shot(page, '0-off')
  expect(errors).toEqual([])
})

test('on: the fold opens to its thread rows and the raw line, his message says where it was filed, and a click brings a thread into view', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const errors = await openPage(page, true)
  const fold = reply(page).getByTestId('hidden-lines-fold')
  await expect(fold).toHaveAttribute('data-open', 'false')
  await fold.getByRole('button', { name: 'Hidden by Walnut' }).click()
  await expect(fold).toHaveAttribute('data-open', 'true')
  const body = fold.getByTestId('hidden-lines-text')
  const rows = body.getByTestId('hidden-card-line')
  await expect(rows).toHaveCount(3)
  await expect(body).toContainText('FOR_USER_STATE: answered')
  await expect(body).not.toContainText('<walnut-card')

  // The first row: its title as the link, its state in words, its id; the summary under it.
  const first = rows.nth(0)
  await expect(first).toHaveAttribute('data-kind', 'state')
  await expect(first).toHaveAttribute('data-card-thread', ids.beds)
  await expect(first.getByTestId('hidden-card-line-open')).toHaveText(BEDS)
  await expect(first.getByTestId('msg-reply-thread-arc')).toBeVisible()
  await expect(first.getByTestId('hidden-card-line-state')).toHaveText(/\u00b7 answered$/)
  await expect(first.getByTestId('org-thread-id')).toHaveText(ids.beds)
  await expect(first.getByTestId('hidden-card-line-extra')).toHaveText(['summary: Rows along the fence, drawn in the plan'])
  await expect(first).toHaveAttribute('title', /^<walnut-card thread=/)
  // The merge line: the merged id, then the thread it joined, which opens.
  const second = rows.nth(1)
  await expect(second).toHaveAttribute('data-kind', 'merge')
  await expect(second).toHaveText(`${ids.soil} merged into ${BEDS} \u00b7 ${ids.beds}`)
  await expect(second.getByTestId('hidden-card-line-open')).toBeEnabled()
  // The line of the turn's later message that was only that line, after the raw one.
  const third = rows.nth(2)
  await expect(third).toHaveAttribute('data-card-thread', ids.shelf)
  await expect(third).toHaveText(`${SHELF} \u00b7 done \u00b7 ${ids.shelf}`)
  // His message says where Walnut filed it: a new thread, by its title, with its id.
  await expect(filed(page)).toHaveAttribute('data-how', 'new')
  await expect(filed(page)).toHaveText(`New thread ${SHELF} \u00b7 ${ids.shelf}`)
  await expect(filed(page).getByTestId('msg-reply-thread-arc')).toBeVisible()
  await reply(page).scrollIntoViewIfNeeded()
  await shot(page, '1-fold-open', reply(page))
  await shot(page, '1-fold-open-page')

  // The side bar on Tasks; one click on the first row's title brings Threads back, on that card.
  await showTasks(page.getByTestId('org-detail'))
  await expect(page.getByTestId('org-top')).toHaveAttribute('data-view', 'task')
  await first.getByTestId('hidden-card-line-open').click()
  await expect(page.getByTestId('org-top')).toHaveAttribute('data-view', 'threads')
  await expect(card(page, ids.beds)).toHaveAttribute('data-focused', 'true')
  await expect(card(page, ids.beds)).toBeInViewport()
  await shot(page, '2-row-opened-thread')
  // The filed line under his message opens its thread the same way.
  await filed(page).getByTestId('msg-filed-thread-open').click()
  await expect(card(page, ids.shelf)).toHaveAttribute('data-focused', 'true')
  await expect(card(page, ids.shelf)).toBeInViewport()
  await shot(page, '2b-filed-line-opened-thread')

  // 3. Each card in the Threads list shows its id; a click copies it and opens or folds nothing.
  const cards = listCards(page)
  expect(await cards.count()).toBeGreaterThan(0)
  for (const c of await cards.all()) {
    const id = await c.getAttribute('data-thread-id')
    await expect(c.getByTestId('org-thread-id')).toHaveText(id!)
  }
  const beds = card(page, ids.beds)
  const head = beds.getByTestId('org-thread-head')
  const expanded = await head.getAttribute('aria-expanded')
  await beds.getByTestId('org-thread-id').locator('.copyable-id-value').click()
  await expect(beds.getByTestId('org-thread-id').locator('.copyable-id-status')).toHaveText('Copied')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(ids.beds)
  await expect(head).toHaveAttribute('aria-expanded', expanded!)
  await expect(beds.getByTestId('org-thread-messages')).toHaveCount(0)
  await shot(page, '3-threads-ids-1280x800')
  await shot(page, '3-threads-ids-copied', beds)
  await expectNoTextOverlap(page.getByTestId('org-rail'), 'Threads at 1280 x 800')

  // 4. A 320 px Threads pane: the card lines and the cards, nothing over anything, nothing cut off.
  await page.getByTestId('org-rail').evaluate((e) => { (e as HTMLElement).style.width = '320px' })
  await page.waitForTimeout(300)
  await expectIdWhole(page)
  await expectNoTextOverlap(page.getByTestId('org-rail'), 'Threads at a 320 px pane')
  await expectNoTextOverlap(body, 'the fold at a 320 px pane')
  await shot(page, '4-narrow-pane-320', page.getByTestId('org-rail'))
  await page.getByTestId('org-rail').evaluate((e) => { (e as HTMLElement).style.width = '' })

  // A phone's width: the fold under the reply and the Threads cards.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(500)
  await reply(page).scrollIntoViewIfNeeded().catch(() => {})
  if (await body.isVisible()) {
    await expectNoTextOverlap(body, 'the fold at 390 px')
    await expectRowsInside(body)
  }
  await page.screenshot({ path: `${PROOF}/5-phone-390.png` })
  if (await listCards(page).first().isVisible().catch(() => false)) {
    await expectIdWhole(page)
    await expectNoTextOverlap(page.getByTestId('org-rail'), 'Threads at 390 px')
  }
  expect(errors).toEqual([])
  // The video of the whole walk, next to the pictures.
  const video = page.video()
  await page.close()
  if (video) await video.saveAs(`${PROOF}/hidden-card-lines.webm`)
})

/** Every id shown on a card is whole: inside its card, not clipped by its line. */
async function expectIdWhole(page: Page): Promise<void> {
  const marks = await listCards(page).evaluateAll((cards) => cards.filter((c) => (c as HTMLElement).offsetParent).map((c) => {
    const mark = c.querySelector('[data-testid="org-thread-id"] .copyable-id-value')
    const line = mark?.closest('.org-thread-meta, .ask-card-title')
    const r = mark?.getBoundingClientRect()
    const l = line?.getBoundingClientRect()
    const box = c.getBoundingClientRect()
    return { id: c.getAttribute('data-thread-id'), text: mark?.textContent, inside: !!r && !!l && r.left >= l.left - 0.5 && r.right <= l.right + 0.5 && r.left >= box.left && r.right <= box.right, cut: mark ? (mark as HTMLElement).scrollWidth > (mark as HTMLElement).clientWidth + 1 : true }
  }))
  expect(marks.length).toBeGreaterThan(0)
  for (const m of marks) {
    expect(m.text, `${m.id}: its id`).toBe(m.id)
    expect(m.inside && !m.cut, `${m.id}: its id is whole and inside its line`).toBe(true)
  }
}

/** Every card row of the fold stays inside the fold: its words wrap, nothing runs past the edge. */
async function expectRowsInside(body: ReturnType<Page['locator']>): Promise<void> {
  const out = await body.evaluate((root) => {
    const r = root.getBoundingClientRect()
    return [...root.querySelectorAll('[data-testid="hidden-card-line"] *')].map((el) => el.getBoundingClientRect()).filter((b) => b.width > 0 && (b.right > r.right + 0.5 || b.left < r.left - 0.5)).length
  })
  expect(out, 'pieces of a card row past the fold\'s edge').toBe(0)
}
