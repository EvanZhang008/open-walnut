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
 *     included); a click on an id, with the side bar on Tasks, brings Threads back with that
 *     thread's card in view and focused, a merged id opens the thread it is under, and the keys
 *     reach the ids. His message he only typed says where Walnut filed it ("New thread", its title
 *     and id), and that line opens it too.
 *  3. Each card in the Threads list shows its id; a click on it copies it and opens or folds nothing.
 *  4. At a 320 px Threads pane and at a phone's width the lines wrap, the ids stay whole and tappable.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { withCssColor } from './css-color'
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
  await expect(body.locator('svg, [data-testid="org-thread-id"], [data-testid="hidden-card-line"]')).toHaveCount(0)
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

  // The side bar on Tasks; one click on the first thread id brings Threads back, on that card.
  await showTasks(page.getByTestId('org-detail'))
  await expect(page.getByTestId('org-top')).toHaveAttribute('data-view', 'task')
  await links.nth(0).click()
  await expect(page.getByTestId('org-top')).toHaveAttribute('data-view', 'threads')
  await expect(card(page, ids.beds)).toHaveAttribute('data-focused', 'true')
  await expect(card(page, ids.beds)).toBeInViewport()
  await shot(page, '2-id-opened-thread')
  // The id of a thread that was merged into another opens the thread it is under now.
  await showTasks(page.getByTestId('org-detail'))
  await expect(page.getByTestId('org-top')).toHaveAttribute('data-view', 'task')
  await links.nth(1).click()
  await expect(page.getByTestId('org-top')).toHaveAttribute('data-view', 'threads')
  await expect(card(page, ids.beds)).toHaveAttribute('data-focused', 'true')
  // From the keys: Tab reaches an id (the shared 2 px accent ring), Enter opens its thread.
  await showTasks(page.getByTestId('org-detail'))
  await expect(page.getByTestId('org-top')).toHaveAttribute('data-view', 'task')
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
  await expect(page.getByTestId('org-top')).toHaveAttribute('data-view', 'threads')
  await expect(card(page, ids.shelf)).toHaveAttribute('data-focused', 'true')
  await expect(card(page, ids.shelf)).toBeInViewport()
  await shot(page, '2b-key-opened-thread')
  // The filed line under his message opens its thread the same way.
  await filed(page).getByTestId('msg-filed-thread-open').click()
  await expect(card(page, ids.shelf)).toHaveAttribute('data-focused', 'true')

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
  const idValue = beds.getByTestId('org-thread-id').locator('.copyable-id-value')
  const status = beds.getByTestId('org-thread-id').locator('.copyable-id-status')
  // Copy and open are two controls side by side: the id is never inside the head's button.
  await expect(beds.locator('[data-testid="org-thread-head"] [data-testid="org-thread-id"]')).toHaveCount(0)
  const before = (await idValue.boundingBox())!
  await idValue.click()
  await expect(status).toHaveText('Copied')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(ids.beds)
  // The id stays where it was while it says Copied.
  const during = (await idValue.boundingBox())!
  expect(Math.abs(during.x - before.x), 'the id\'s left edge while it says Copied').toBeLessThan(0.5)
  await expect(head).toHaveAttribute('aria-expanded', expanded!)
  await expect(beds.getByTestId('org-thread-messages')).toHaveCount(0)
  await shot(page, '3-threads-ids-1280x800')
  await shot(page, '3-threads-ids-copied', beds)
  // The click selected the whole id (the shared copy control's feedback): its words read at 4.5:1
  // over the selection wash, in both themes.
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(ids.beds)
  for (const theme of ['light', 'dark'] as const) {
    const was = await page.evaluate((t) => {
      const root = document.documentElement
      const before = root.getAttribute('data-theme')
      root.setAttribute('data-theme', t)
      return before
    }, theme)
    const selected = await selectedContrast(idValue)
    if (theme === 'dark') await shot(page, '3-threads-id-selected-dark', beds)
    await page.evaluate((w) => { if (w === null) document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', w) }, was)
    expect(selected.styled, `${theme}: the selected id has a colour of its own`).toBe(true)
    expect(selected.ratio, `${theme}: the selected id's contrast`).toBeGreaterThanOrEqual(4.5)
  }
  await expectNoTextOverlap(page.getByTestId('org-rail'), 'Threads at 1280 x 800')
  // From the keys: Tab from the head reaches the id, Enter copies it and folds or opens nothing.
  await expect(status).toHaveText('', { timeout: 5_000 })
  await page.evaluate(() => navigator.clipboard.writeText('-'))
  await head.focus()
  await page.keyboard.press('Tab')
  await expect(idValue).toBeFocused()
  // The keys see where they are: the shared 2 px accent ring of a button.
  const ring = await idValue.evaluate((el) => {
    const st = getComputedStyle(el)
    return { style: st.outlineStyle, width: st.outlineWidth, color: st.outlineColor, accent: st.color }
  })
  expect(ring.style).toBe('solid')
  expect(ring.width).toBe('2px')
  expect(ring.color).toBe(ring.accent)
  await shot(page, '3-threads-id-focus', beds)
  await page.keyboard.press('Enter')
  await expect(status).toHaveText('Copied')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(ids.beds)
  await expect(head).toHaveAttribute('aria-expanded', expanded!)
  await expect(beds.getByTestId('org-thread-messages')).toHaveCount(0)

  // 4. A 320 px Threads pane: the card lines and the cards, nothing over anything, nothing cut off.
  await page.getByTestId('org-rail').evaluate((e) => { (e as HTMLElement).style.width = '320px' })
  await page.waitForTimeout(300)
  await expectIdWhole(page)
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

/**
 * The contrast of an element's selected words over the selection wash (composited over the
 * backgrounds under it), and whether its `::selection` gives the words a colour of their own.
 */
async function selectedContrast(el: Locator): Promise<{ ratio: number; styled: boolean }> {
  return el.evaluate(withCssColor((toRgba) => (node: Element) => {
    const parse = (c: string) => { const [r, g, b, a] = toRgba(c); return { r, g, b, a } }
    const sel = getComputedStyle(node, '::selection')
    const layers: Array<{ r: number; g: number; b: number; a: number }> = []
    const wash = parse(sel.backgroundColor)
    if (wash.a > 0) layers.push(wash)
    for (let n: Element | null = node; n && !(layers.length && layers[layers.length - 1].a >= 1); n = n.parentElement) {
      const bg = parse(getComputedStyle(n).backgroundColor)
      if (bg.a > 0) layers.push(bg)
    }
    let base = { r: 255, g: 255, b: 255 }
    if (layers.length && layers[layers.length - 1].a >= 1) { const l = layers.pop()!; base = { r: l.r, g: l.g, b: l.b } }
    for (const l of layers.reverse()) base = { r: base.r * (1 - l.a) + l.r * l.a, g: base.g * (1 - l.a) + l.g * l.a, b: base.b * (1 - l.a) + l.b * l.a }
    const fg = parse(sel.color)
    const lum = (c: { r: number; g: number; b: number }) => {
      const f = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }
      return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b)
    }
    const a = lum(fg), b = lum(base)
    return { ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), styled: sel.color !== getComputedStyle(node).color }
  }))
}
