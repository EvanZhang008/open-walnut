/**
 * The card lines in a reply's "Hidden by Walnut" fold stay the raw text the session wrote, with only
 * their thread ids (thread="..." and merge="...") as links, and each thread card shows its id, both
 * with the developer switch on (Settings > Advanced "Show lines Walnut hides";
 * web/src/components/sessions/hidden-card-lines.tsx, web/src/components/org/ThreadIdMark.tsx;
 * 2026-11-29: the user keeps the switch on and wants to read the lines, each thread one click away,
 * and each thread's id on its card; 2026-11-30: the lines as written, only the id a link).
 *
 * A lead with two threads of its own; a third was merged into the first (its id lives on in the
 * first's `was`). The lead's reply ends with two card lines (one with a title, a state and a long
 * summary; one merge line) and one other hidden line: the history the page reads gets that reply
 * added (page.route), so nothing of it is applied on the shared fixture server.
 *  1. Off: no fold under the reply, no id on any card, no filed line under his message.
 *  2. On: the fold opens to the exact text (the turn's later message that was only a card line
 *     included); a click on an id, with the side bar on Tasks, steps the top of the chat to that
 *     thread, its card in view and marked (both threads wait on him, so the top shows them; the side
 *     bar stays on Tasks: one place shows the card), a merged id steps to the thread it is under, and
 *     the keys reach the ids. His message he only typed says where Walnut filed it ("New thread", its
 *     title and id), and that line steps to it too.
 *  3. Each card in the Threads list shows its id; a click on it jumps to that thread (copies nothing,
 *     folds nothing), from the keys too; the id on the filed line steps the top of the chat to it.
 *  4. At a 320 px Threads pane and at a phone's width the lines wrap, the ids stay whole and tappable.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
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
const PROOF = process.env.CARDLINK_PROOF ?? `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/proof/hidden-card-lines`
const BEDS = `Garden bed layout ${STAMP}`
const SHELF = `Shelf paint ${STAMP}`
const ANSWER = `CL_ANSWER both bed threads are settled ${STAMP}`
const ASK = `CL_ASK how are the bed threads? ${STAMP}`
const made: string[] = []
const ids = { lead: '', sid: '', beds: '', soil: '', shelf: '' }
const REPLY_ID = `cl-${STAMP}`
/** What the page's history reads were: full reads, whether the later message landed, revisions served. */
const reads = { full: 0, later: false, revised: 0 }
const SUFFIX = process.env.CARDLINK_SHOT_SUFFIX ?? ''

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)
test.use({ video: 'on', viewport: { width: 1280, height: 800 } })

test.beforeAll(async ({ request }) => {
  test.setTimeout(180_000)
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
  for (const id of made) await removeTask(request, id)
})

const SUMMARY = 'Rows along the fence, drawn in the plan, with the soil bed beside them; the second layout keeps blocks of four and leaves the path wide enough for the cart, so the choice is only about how much of the fence line is used.'

/** The lead's reply this page reads ends with two card lines and one more hidden line, and the later message adds a third card line. */
function hiddenText(): { hidden: string; later: string } {
  const hidden = [
    `<walnut-card thread="${ids.beds}" state="answered" title="${BEDS}" summary="${SUMMARY}"/>`,
    `<walnut-card thread="${ids.soil}" merge="${ids.beds}"/>`,
    'FOR_USER_STATE: answered',
  ].join('\n')
  // A later message of the turn that was only a card line: the parse hands its line to this reply's
  // hidden lines, after a blank line (history-parse.ts, tests/lib/hidden-lines.test.ts).
  return { hidden, later: `${hidden}\n\n<walnut-card thread="${ids.shelf}" state="done"/>` }
}

async function withReply(page: Page): Promise<void> {
  const { hidden, later } = hiddenText()
  const at = new Date().toISOString()
  // The newest turn's reply is served unsettled, as the parse serves it (history-parse.ts markTurnReply).
  const row = (h: string) => ({ role: 'assistant', text: ANSWER, hidden: h, timestamp: at, msgId: REPLY_ID, unsettled: true })
  reads.full = 0
  reads.later = false
  reads.revised = 0
  // The socket the page opens, so the spec can say a batch completed, as the server does at a turn's end.
  await page.addInitScript(() => {
    const Orig = window.WebSocket
    window.WebSocket = class extends Orig {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        if (new URL(String(url), window.location.href).pathname === '/ws') (window as unknown as { __cardWs?: WebSocket }).__cardWs = this
      }
    } as typeof WebSocket
  })
  await page.route(`**/api/sessions/${ids.sid}/history**`, async (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.has('before')) return route.fallback()
    const since = url.searchParams.get('since')
    if (since !== null) {
      // A delta: nothing new after the rows it holds, and a fresh copy of each row it names that
      // the server has (history-delta.ts collectRequestedRevisions), the reply once the later message landed.
      const asked = (url.searchParams.get('revise') ?? '').split(',')
      const revised = reads.later && asked.includes(REPLY_ID) ? [row(later)] : []
      reads.revised += revised.length
      await route.fulfill({ json: { messages: [], ...(revised.length ? { revisedMessages: revised } : {}), cursor: Number(since), total: Number(since), delta: true } })
      return
    }
    reads.full += 1
    const res = await route.fetch()
    const body = await res.json() as { messages: Array<Record<string, unknown>> }
    body.messages = [...body.messages,
      // Words he only typed: Walnut filed them as a new thread (the row's `threads` hint).
      // Its thread as the row carries it, for the older line under a message (experiment reply_thread_line).
      { role: 'user', text: ASK, timestamp: at, hints: [{ kind: 'threads', text: `filed as new thread ${ids.shelf}.` }], thread: { id: ids.shelf, title: SHELF } },
      row(reads.later ? later : hidden),
    ]
    await route.fulfill({ response: res, json: body })
  })
}

/** The session writes its later message of only a card line, and its turn ends (the server's batch-completed). */
async function landLaterMessage(page: Page): Promise<void> {
  reads.later = true
  await page.evaluate((sid) => {
    const ws = (window as unknown as { __cardWs?: WebSocket }).__cardWs
    if (!ws) throw new Error('no socket')
    ws.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'event', name: 'session:batch-completed', data: { sessionId: sid, count: 1, messageIds: [] }, seq: Date.now() }) }))
  }, ids.sid)
}

const chat = (page: Page) => page.locator(`[data-testid="org-chat"] .session-panel[data-session-id="${ids.sid}"]`)
const filed = (page: Page) => chat(page).locator('.session-msg-user').filter({ hasText: ASK }).last().locator('xpath=following-sibling::*[1][@data-testid="msg-filed-thread"]')
const reply = (page: Page) => chat(page).locator('.session-msg').filter({ hasText: ANSWER }).last()
const listCards = (page: Page) => page.getByTestId('org-rail').locator('[data-testid="org-threads"] [data-testid="org-thread"]:not([data-user-folded])')
/** The card of thread `id` the top of the chat shows (TopThread): a link in this chat to a thread it shows steps there. */
const topCard = (page: Page, id: string) => chat(page).locator(`[data-testid="top-thread"][data-thread-id="${id}"] [data-testid="org-thread"][data-thread-id="${id}"]`)

/** A link in the chat stepped the top to thread `id`: its card in view and marked, the side bar still on Tasks. */
async function topShows(page: Page, id: string): Promise<void> {
  await expect(topCard(page, id)).toHaveAttribute('data-focused', 'true')
  await expect(topCard(page, id)).toBeInViewport()
  await expect(page.getByTestId('org-top')).toHaveAttribute('data-view', 'task')
}

/** The mark of the last step is over (thread-focus.ts FOCUS_MARK_MS), so the next one is a mark of its own. */
async function markGone(page: Page, id: string): Promise<void> {
  await expect(topCard(page, id)).not.toHaveAttribute('data-focused', 'true', { timeout: 10_000 })
}

/**
 * The Threads list scrolled to its top before its lines are checked for drawing over each other: the list's
 * bar row (the sweep's count and lines) stays at the top of the list's scroller on its own ground
 * (thread-list-bar.css), so a line scrolled under it is covered, not drawn over, and the check
 * (text-overlap-check.ts) cannot tell the two apart.
 */
async function railAtTop(page: Page): Promise<void> {
  await page.getByTestId('org-rail').evaluate((rail) => {
    for (const bar of rail.querySelectorAll('[data-thread-list-bar]')) {
      for (let e = bar.parentElement; e; e = e.parentElement) {
        const o = getComputedStyle(e).overflowY
        if ((o === 'auto' || o === 'scroll') && e.scrollHeight > e.clientHeight) { e.scrollTop = 0; break }
        if (e === rail) break
      }
    }
  })
}

/** The side bar on Threads (the top of the chat gives its place to the list beside it). */
async function showThreads(page: Page): Promise<void> {
  await page.getByTestId('org-top-threads').click()
  await expect(page.getByTestId('org-top')).toHaveAttribute('data-view', 'threads')
}

async function shot(page: Page, name: string, what = page.getByTestId('org-detail')): Promise<void> {
  fs.mkdirSync(PROOF, { recursive: true })
  await what.screenshot({ path: `${PROOF}/${name}${SUFFIX}.png` })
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

test('off, at a phone\'s width: the older thread line under a message keeps the size it had', async ({ page, request }) => {
  const cfg = await (await request.get('/api/config')).json() as { config?: { experimental?: Record<string, boolean> } }
  const lineBefore = !!cfg.config?.experimental?.reply_thread_line
  const lineFlag = async (on: boolean) => {
    const res = await request.put('/api/config', { data: { experimental: { reply_thread_line: on } } })
    expect(res.ok(), await res.text()).toBe(true)
  }
  await lineFlag(true)
  try {
    const errors = await openPage(page, false)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(500)
    const line = chat(page).locator('[data-testid="msg-reply-thread"][data-side="user"]').last()
    await line.scrollIntoViewIfNeeded()
    await expect(line).toContainText(SHELF)
    const link = line.locator('.msg-reply-thread-link')
    // Its rule as it was before the fold's rows and the filed line took 44 px targets (a button set
    // `display: inline`, which Chromium computes as inline-block, in the line's own type): none of
    // the 44 px rule (inline-flex, a 44 px floor) reaches it.
    const box = await link.evaluate((el) => {
      const st = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      return { display: st.display, minHeight: st.minHeight, minWidth: st.minWidth, height: r.height }
    })
    expect(box.display).not.toBe('inline-flex')
    expect(box.minHeight).toMatch(/^(0px|auto)$/)
    expect(box.minWidth).toMatch(/^(0px|auto)$/)
    expect(box.height).toBeLessThan(30)
    await expect(chat(page).getByTestId('msg-filed-thread')).toHaveCount(0)
    await expect(reply(page).getByTestId('hidden-lines-fold')).toHaveCount(0)
    await page.screenshot({ path: `${PROOF}/0b-off-older-line-390${SUFFIX}.png` })
    expect(errors).toEqual([])
  } finally {
    await lineFlag(lineBefore)
  }
})

test('on: the fold shows the lines as written with only the thread ids linked, his message says where it was filed, and a click brings a thread into view', async ({ page, context, browserName }) => {
  // Chromium only: WebKit knows neither permission name and reads the clipboard only behind a paste gesture.
  if (browserName === 'chromium') await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const errors = await openPage(page, true)
  const fold = reply(page).getByTestId('hidden-lines-fold')
  await expect(fold).toHaveAttribute('data-open', 'false')
  await fold.getByRole('button', { name: 'Hidden by Walnut' }).click()
  await expect(fold).toHaveAttribute('data-open', 'true')
  const body = fold.getByTestId('hidden-lines-text')
  const links = body.getByTestId('hidden-card-id')
  await expect(links).toHaveCount(3)
  // The later message of only a card line lands while the chat is open: the reply it joins is
  // asked for again on the delta (it was served unsettled), and its fold shows the new line, no reload.
  const fullReads = reads.full
  await expect(body).toHaveText(hiddenText().hidden)
  await landLaterMessage(page)
  await expect(links).toHaveCount(4, { timeout: 15_000 })
  expect(reads.revised, 'the reply came back through the delta\'s revision').toBeGreaterThan(0)
  expect(reads.full, 'no full history read').toBe(fullReads)
  await expect(fold).toHaveAttribute('data-open', 'true')

  // The text is the session's own, character for character: the tags, the attributes in the order
  // written, the long summary whole, and nothing else added (no title, state word or id row).
  const { later } = hiddenText()
  expect(await body.evaluate((el) => el.textContent)).toBe(later)
  await expect(body).toContainText('<walnut-card thread="')
  await expect(body.locator('svg, [data-testid="org-thread-id"]')).toHaveCount(0)
  // Only the ids are links: the value of thread="..." and of merge="...", underlined, the pointer on them.
  await expect(links.evaluateAll((els) => els.map((e) => `${e.getAttribute('data-attr')}:${e.textContent}`)))
    .resolves.toEqual([`thread:${ids.beds}`, `thread:${ids.soil}`, `merge:${ids.beds}`, `thread:${ids.shelf}`])
  await expect(body.locator('button, a')).toHaveCount(4)
  const look = await links.first().evaluate((el) => {
    const st = getComputedStyle(el)
    return { cursor: st.cursor, line: st.textDecorationLine, color: st.color, accent: getComputedStyle(document.documentElement).getPropertyValue('--accent') }
  })
  expect(look.cursor).toBe('pointer')
  expect(look.line).toBe('underline')

  // His message says where Walnut filed it: a new thread, by its title, with its id.
  await expect(filed(page)).toHaveAttribute('data-how', 'new')
  await expect(filed(page)).toHaveText(`New thread ${SHELF} \u00b7 ${ids.shelf}`)
  await expect(filed(page).getByTestId('msg-reply-thread-arc')).toBeVisible()
  await reply(page).scrollIntoViewIfNeeded()
  await shot(page, '1-fold-open', reply(page))
  await shot(page, '1-fold-open-page')

  // The side bar on Tasks; one click on the first thread id steps the top of the chat to that thread's card
  // (both threads wait on him: the top shows them, so the side bar stays on Tasks).
  await showTasks(page.getByTestId('org-detail'))
  await expect(page.getByTestId('org-top')).toHaveAttribute('data-view', 'task')
  await expect(chat(page).getByTestId('top-thread')).toBeVisible({ timeout: 30_000 })
  await links.nth(0).click()
  await topShows(page, ids.beds)
  await shot(page, '2-id-opened-thread')
  // The id of a thread that was merged into another steps to the thread it is under now.
  await markGone(page, ids.beds)
  await links.nth(1).click()
  await topShows(page, ids.beds)
  // From the keys: Tab reaches an id (the shared 2 px accent ring), Enter steps to its thread.
  await links.nth(2).focus()
  await page.keyboard.press('Tab')
  await expect(links.nth(3)).toBeFocused()
  const idRing = await links.nth(3).evaluate((el) => {
    const st = getComputedStyle(el)
    return { style: st.outlineStyle, width: st.outlineWidth, color: st.outlineColor, accent: st.color }
  })
  expect(idRing.style).toBe('solid')
  expect(idRing.width).toBe('2px')
  expect(idRing.color).toBe(idRing.accent)
  await shot(page, '2c-id-focus', reply(page))
  await page.keyboard.press('Enter')
  await topShows(page, ids.shelf)
  await shot(page, '2b-key-opened-thread')
  // The filed line under his message steps to its thread the same way.
  await markGone(page, ids.shelf)
  await filed(page).getByTestId('msg-filed-thread-open').click()
  await topShows(page, ids.shelf)

  // 3. Each card in the Threads list shows its id; a click jumps to that thread, never copies it, and folds nothing.
  await showThreads(page)
  const cards = listCards(page)
  expect(await cards.count()).toBeGreaterThan(0)
  for (const c of await cards.all()) {
    const id = await c.getAttribute('data-thread-id')
    await expect(c.getByTestId('org-thread-id')).toHaveText(id!)
  }
  await page.evaluate(() => navigator.clipboard.writeText('-'))
  // From the chat: the id on the filed line, with the side bar on Tasks, steps the top of the chat to that thread.
  await showTasks(page.getByTestId('org-detail'))
  await expect(page.getByTestId('org-top')).toHaveAttribute('data-view', 'task')
  const filedId = filed(page).getByTestId('org-thread-id').locator('.copyable-id-value')
  await expect(filedId).toHaveAttribute('role', 'link')
  await expect(filedId).toHaveCSS('cursor', 'pointer')
  await expect(chat(page).getByTestId('top-thread')).toBeVisible()
  await filedId.click()
  await topShows(page, ids.shelf)
  await shot(page, '3a-filed-id-opened-thread')
  await showThreads(page)
  // On a card: its own id jumps to its thread (marked a moment), copies nothing, folds nothing.
  const beds = card(page, ids.beds)
  const head = beds.getByTestId('org-thread-head')
  const expanded = await head.getAttribute('aria-expanded')
  const idValue = beds.getByTestId('org-thread-id').locator('.copyable-id-value')
  // The jump and the open are two controls side by side: the id is never inside the head's button.
  await expect(beds.locator('[data-testid="org-thread-head"] [data-testid="org-thread-id"]')).toHaveCount(0)
  await expect(idValue).toHaveAttribute('role', 'link')
  await expect(beds.locator('.copyable-id-status')).toHaveCount(0)
  await idValue.click()
  await expect(beds).toHaveAttribute('data-focused', 'true')
  await expect(card(page, ids.shelf)).not.toHaveAttribute('data-focused', 'true')
  await expect(head).toHaveAttribute('aria-expanded', expanded!)
  await expect(beds.getByTestId('org-thread-messages')).toHaveCount(0)
  expect(await page.evaluate(() => navigator.clipboard.readText()), 'a click copies nothing').toBe('-')
  await shot(page, '3-threads-ids-1280x800')
  await shot(page, '3-threads-id-jumped', beds)
  await railAtTop(page)
  await expectNoTextOverlap(page.getByTestId('org-rail'), 'Threads at 1280 x 800')
  // From the keys: Tab from a card's head reaches its id, Enter jumps to it.
  await card(page, ids.shelf).getByTestId('org-thread-id').locator('.copyable-id-value').click()
  await expect(card(page, ids.shelf)).toHaveAttribute('data-focused', 'true')
  await head.focus()
  await page.keyboard.press('Tab')
  await expect(idValue).toBeFocused()
  // The keys see where they are: the shared 2 px accent ring of a button (its colour change is a 0.15 s transition).
  await expect.poll(async () => idValue.evaluate((el) => {
    const st = getComputedStyle(el)
    return `${st.outlineStyle} ${st.outlineWidth} ${st.outlineColor === st.color ? 'accent' : `${st.outlineColor} vs ${st.color}`}`
  })).toBe('solid 2px accent')
  await shot(page, '3-threads-id-focus', beds)
  await page.keyboard.press('Enter')
  await expect(beds).toHaveAttribute('data-focused', 'true')
  await expect(head).toHaveAttribute('aria-expanded', expanded!)
  await expect(beds.getByTestId('org-thread-messages')).toHaveCount(0)
  expect(await page.evaluate(() => navigator.clipboard.readText()), 'Enter copies nothing').toBe('-')

  // 4. A 320 px Threads pane: the card lines and the cards, nothing over anything, nothing cut off.
  await page.getByTestId('org-rail').evaluate((e) => { (e as HTMLElement).style.width = '320px' })
  await page.waitForTimeout(300)
  await expectIdWhole(page)
  await railAtTop(page)
  await expectNoTextOverlap(page.getByTestId('org-rail'), 'Threads at a 320 px pane')
  await expectNoTextOverlap(body, 'the fold at a 320 px pane')
  await shot(page, '4-narrow-pane-320', page.getByTestId('org-rail'))
  await page.getByTestId('org-rail').evaluate((e) => { (e as HTMLElement).style.width = '' })

  // A phone's width: the fold under the reply and the Threads cards, as they look with no key focus.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(500)
  // The chat on its own first (the side bar's toggle hides the Threads sheet that lies over it), then
  // the sheet back for the cards below.
  const rail = page.getByTestId('org-rail-toggle')
  const railWasOn = await rail.getAttribute('aria-pressed') === 'true'
  if (railWasOn) await rail.click()
  await reply(page).scrollIntoViewIfNeeded().catch(() => {})
  if (await body.isVisible()) {
    await expectNoTextOverlap(body, 'the fold at 390 px')
    await expectLinesWrap(body)
    await page.screenshot({ path: `${PROOF}/5-phone-390-chat${SUFFIX}.png` })
    await shot(page, '5-phone-390-reply', reply(page))
  }
  if (railWasOn) await rail.click()
  await page.screenshot({ path: `${PROOF}/5-phone-390${SUFFIX}.png` })
  if (await listCards(page).first().isVisible().catch(() => false)) {
    await expectIdWhole(page)
    await railAtTop(page)
    await expectNoTextOverlap(page.getByTestId('org-rail'), 'Threads at 390 px')
  }
  // A finger's target: every id link of the fold, the filed line's link and every id's copy
  // are 44 px tall boxes (a link as wide as its id), none over a neighbour of its own place (the
  // fold, the filed line, the cards: on a phone the Threads sheet lies over the chat, a layer of its own).
  await expectFingerTargets([
    [body.getByTestId('hidden-card-id')],
    [filed(page).getByTestId('msg-filed-thread-open'), filed(page).locator('[data-testid="org-thread-id"] .copyable-id-value')],
    [listCards(page).locator('[data-testid="org-thread-id"] .copyable-id-value')],
  ])
  expect(errors).toEqual([])
  // The video of the whole walk, next to the pictures.
  const video = page.video()
  await page.close()
  if (video) await video.saveAs(`${PROOF}/hidden-card-lines${SUFFIX}.webm`)
})

/** Every id shown on a card is whole: inside its card, not clipped. */
async function expectIdWhole(page: Page): Promise<void> {
  const marks = await listCards(page).evaluateAll((cards) => cards.filter((c) => (c as HTMLElement).offsetParent).map((c) => {
    const mark = c.querySelector('[data-testid="org-thread-id"] .copyable-id-value')
    const r = mark?.getBoundingClientRect()
    const box = c.getBoundingClientRect()
    return { id: c.getAttribute('data-thread-id'), text: mark?.textContent, inside: !!r && r.left >= box.left - 0.5 && r.right <= box.right + 0.5, cut: mark ? (mark as HTMLElement).scrollWidth > (mark as HTMLElement).clientWidth + 1 : true }
  }))
  expect(marks.length).toBeGreaterThan(0)
  for (const m of marks) {
    expect(m.text, `${m.id}: its id`).toBe(m.id)
    expect(m.inside && !m.cut, `${m.id}: its id is whole and inside its line`).toBe(true)
  }
}

/** The fold's lines wrap: no sideways scroll, and every id link stays whole inside the fold's edges. */
async function expectLinesWrap(body: ReturnType<Page['locator']>): Promise<void> {
  const out = await body.evaluate((root) => {
    const r = root.getBoundingClientRect()
    const ids = [...root.querySelectorAll('[data-testid="hidden-card-id"]')].map((el) => el.getBoundingClientRect())
    return { sideways: root.scrollWidth - root.clientWidth, out: ids.filter((b) => b.right > r.right + 0.5 || b.left < r.left - 0.5).length, ids: ids.length }
  })
  expect(out.ids, 'ids measured').toBeGreaterThan(0)
  expect(out.sideways, 'the fold scrolls sideways').toBeLessThanOrEqual(1)
  expect(out.out, 'id links past the fold\'s edge').toBe(0)
}

/** Each of these controls is at least 44 x 44 px, and no two of one place cover each other. */
async function expectFingerTargets(places: Array<Array<ReturnType<Page['locator']>>>): Promise<void> {
  let measured = 0
  for (const place of places) {
    const boxes: Array<{ what: string; x: number; y: number; width: number; height: number }> = []
    for (const g of place) {
      for (const el of await g.all()) {
        const b = await el.boundingBox()
        if (!b) continue
        boxes.push({ what: `${await el.getAttribute('data-testid') ?? 'id'} "${(await el.textContent())?.slice(0, 30)}"`, ...b })
      }
    }
    measured += boxes.length
    for (const b of boxes) {
      expect(b.width, `${b.what} is 44 px wide`).toBeGreaterThanOrEqual(43.5)
      expect(b.height, `${b.what} is 44 px tall`).toBeGreaterThanOrEqual(43.5)
    }
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!, b = boxes[j]!
        const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
        const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
        expect(w > 0.5 && h > 0.5, `${a.what} covers ${b.what}`).toBe(false)
      }
    }
  }
  // The fold's 4 ids, the filed line's link and id, and the cards' ids.
  expect(measured, 'controls measured').toBeGreaterThanOrEqual(8)
}
