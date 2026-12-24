/**
 * Words a send has taken never stay in (or come back into) a box (web/src/utils/drafts.ts shownDraft,
 * the composer's send news). With threads_leave_at_once on, a thread card leaves in the frame of a
 * Follow up and is drawn again a frame later wherever the thread still shows (here: the pane's open
 * "in progress" list, where the thread is working once his words went), so a new box mounts under the
 * same draft key while the send is on its way. Every send is held back 1.5 s over the socket.
 *  1. Sent: the box drawn again is empty during the send and after it was accepted; nothing is kept.
 *  2. Refused: the card is back with his words in the box, the "Not sent" line, and the words kept.
 *  3. Typed again during the send: the new words stay, the sent ones never come back; refused, both
 *     come back, the refused words first.
 *  4. Two boxes of one thread (its card and its open Watching copy): a send from one empties both.
 */
import { expect, test, type APIRequestContext, type Locator, type Page, type WebSocketRoute } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Sent draft ${STAMP}`
const DELAY_MS = 1_500
const FLAGS = ['threads_one_card', 'threads_leave_at_once']
const made: string[] = []
const ids = { task: '', sid: '' }

test.setTimeout(240_000)
test.use({ viewport: { width: 1280, height: 900 } })

async function call<T>(request: APIRequestContext, method: 'post' | 'patch', url: string, data: unknown, sid?: string): Promise<T> {
  const res = await request[method](url, { data, ...(sid ? { headers: { 'x-walnut-caller-sid': sid } } : {}) })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}
const threadsUrl = () => `/api/v1/tasks/${ids.task}/threads`

/** A thread from his message, answered (or left working) by its session with a short summary. */
async function thread(request: APIRequestContext, name: string, state: 'answered' | 'working' = 'answered'): Promise<string> {
  const { thread: t } = await call<{ thread: { id: string } }>(request, 'post', threadsUrl(), { text: `How is the ${name} doing ${STAMP}?` })
  await call(request, 'patch', `${threadsUrl()}/${t.id}`, { title: `The ${name} ${STAMP}`, reply: `The ${name}: checked, all fine.`, state }, ids.sid)
  return t.id
}
async function stateOf(request: APIRequestContext, id: string): Promise<string | undefined> {
  const file = await (await request.get(threadsUrl())).json() as { threads: Array<{ id: string; state: string }> }
  return file.threads.find((t) => t.id === id)?.state
}

/** The Follow up's session:send, held back or refused on demand. */
interface Sends { delay: number; fail: boolean; sockets: WebSocketRoute[] }
async function holdSends(page: Page): Promise<Sends> {
  const s: Sends = { delay: DELAY_MS, fail: false, sockets: [] }
  await page.routeWebSocket(/\/ws(\?.*)?$/, (ws) => {
    const server = ws.connectToServer()
    server.onMessage((m) => ws.send(m))
    ws.onMessage((m) => {
      const frame = typeof m === 'string' && m.includes('"session:send"') ? JSON.parse(m) as { id: string; method: string } : null
      if (!frame || frame.method !== 'session:send') { server.send(m); return }
      setTimeout(() => {
        if (s.fail) ws.send(JSON.stringify({ type: 'res', id: frame.id, ok: false, error: 'refused by the test' }))
        else server.send(m)
      }, s.delay)
    })
    s.sockets.push(ws)
  })
  return s
}

const paneOf = (page: Page) => page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.sid}"]`).getByTestId('session-threads-pane')
const cardOf = (page: Page, id: string) => paneOf(page).locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
const boxOf = (card: Locator) => card.getByTestId('org-thread-follow-input')
const keyOf = (id: string) => `draft:thread-follow:${id}`
const stored = (page: Page, id: string) => page.evaluate((k) => localStorage.getItem(k), keyOf(id))

async function openPane(page: Page): Promise<Sends> {
  await isolateUiPrefs(page)
  await pinPageFlags(page, FLAGS)
  const sends = await holdSends(page)
  await seedColumns(page, [ids.sid])
  await loadHome(page)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.sid}"]`)
  const chip = panel.getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click()
  await expect(paneOf(page)).toBeVisible()
  return sends
}

/** The pane's "N in progress" list open: a thread he followed up on is drawn there while it works. */
async function openInProgress(page: Page): Promise<void> {
  const toggle = paneOf(page).getByTestId('org-threads-hidden')
  await expect(toggle).toBeVisible({ timeout: 30_000 })
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  await expect(paneOf(page).getByTestId('org-thread-list-hidden')).toBeVisible()
}

/** Every value a box of the thread shows in a frame after the next Enter (the page's own record). */
async function watchBox(page: Page, id: string): Promise<void> {
  await page.evaluate((sel) => {
    const seen: string[] = []
    ;(window as unknown as { __shown: string[] }).__shown = seen
    let sent = false
    document.addEventListener('keydown', (e) => { if (e.key === 'Enter') sent = true }, { capture: true, once: true })
    const look = () => {
      if (!sent) return
      for (const el of document.querySelectorAll<HTMLTextAreaElement>(sel)) if (seen[seen.length - 1] !== el.value) seen.push(el.value)
    }
    const tick = () => { look(); requestAnimationFrame(tick) }
    requestAnimationFrame(tick)
  }, `.session-threads-pane [data-testid="org-thread"][data-thread-id="${id}"] [data-testid="org-thread-follow-input"]`)
}
const shown = (page: Page) => page.evaluate(() => (window as unknown as { __shown: string[] }).__shown)

async function followUp(page: Page, id: string, words: string): Promise<void> {
  const box = boxOf(cardOf(page, id))
  // The list may draw again as the new thread arrives: fill waits for a box that stays.
  await expect(box).toBeVisible({ timeout: 30_000 })
  await box.fill(words)
  // The debounced save is written (300 ms): the draft is in storage before the send, as when he types.
  await expect.poll(() => stored(page, id)).toBe(words)
  await watchBox(page, id)
  await box.press('Enter')
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  if (TEST_PORT === 3456) throw new Error('These checks write tasks and threads: run them on a test server, never production')
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const { task } = await call<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Orchard ${STAMP}`, project: PROJECT, source: 'local' })
  made.push(task.id)
  ids.task = task.id
  await call(request, 'patch', `/api/tasks/${task.id}`, { threads_on: true })
  await call(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: task.id })
  await expect.poll(async () => (ids.sid = (await (await request.get(`/api/tasks/${task.id}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  // One thread at work, so the pane has its "in progress" list from the start.
  await thread(request, 'compost heap', 'working')
})

test.afterAll(async ({ request }) => {
  for (const id of [...made].reverse()) {
    const t = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
    if (t?.session_id) await request.post(`/api/v1/sessions/${t.session_id}/terminate`, { data: { force: true } })
    await request.delete(`/api/tasks/${id}?force=true`)
  }
})

test('a Follow up from a card drawn again during the send: the box is empty during the send and after it', async ({ page, request }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await openPane(page)
  await openInProgress(page)
  const id = await thread(request, 'apple trees')
  await expect(cardOf(page, id)).toBeVisible({ timeout: 30_000 })
  const words = `Please prune them again ${STAMP}`
  await followUp(page, id, words)
  // The card leaves, then is drawn again in the in-progress list while the send is held.
  await expect(cardOf(page, id).locator('xpath=ancestor::*[@data-testid="org-thread-list-hidden"]')).toHaveCount(1, { timeout: 5_000 })
  await expect(boxOf(cardOf(page, id))).toHaveValue('')
  // Accepted: the thread is filed as working on the server.
  await expect.poll(() => stateOf(request, id), { timeout: 30_000 }).toBe('working')
  await page.waitForTimeout(500)
  await expect(boxOf(cardOf(page, id))).toHaveValue('')
  expect(await stored(page, id)).toBeNull()
  expect(await shown(page), 'no frame of the box drawn again showed the sent words').not.toContain(words)
  expect(errors).toEqual([])
})

// 2026-12-24: the caret in such a card's field took the card to the list above, its field drawn anew there with no caret,
// and the words typed next went nowhere (web/src/components/org/thread-reply-held.ts repliedIn).
test('a card in the "in progress" list keeps its place and its field from the caret on, also when its answer comes', async ({ page, request }) => {
  await openPane(page)
  await openInProgress(page)
  const id = await thread(request, 'quince trees', 'working')
  const card = cardOf(page, id)
  const place = card.locator('xpath=ancestor::*[starts-with(@data-testid, "org-thread-list")][1]')
  await expect(place).toHaveAttribute('data-testid', 'org-thread-list-hidden', { timeout: 30_000 })
  const box = boxOf(card)
  await box.evaluate((el) => { (el as HTMLTextAreaElement & { sameField?: boolean }).sameField = true })
  const same = () => box.evaluate((el) => (el as HTMLTextAreaElement & { sameField?: boolean }).sameField === true && document.activeElement === el)
  await box.click()
  await page.keyboard.type('Thin the')
  // The node answers while he types: the answer is drawn on the card in its place.
  await call(request, 'patch', `${threadsUrl()}/${id}`, { reply: `Thinned on Monday ${STAMP}.`, state: 'answered' }, ids.sid)
  await expect(card).toContainText('Thinned on Monday', { timeout: 15_000 })
  await page.keyboard.type(' fruit')
  await expect(box).toHaveValue('Thin the fruit')
  expect(await same(), 'the same field, the caret in it').toBe(true)
  await expect(place).toHaveAttribute('data-testid', 'org-thread-list-hidden')
  // Emptied and left: the card goes to the list its answer puts it in.
  await box.fill('')
  await box.blur()
  await expect(place).toHaveAttribute('data-testid', 'org-thread-list', { timeout: 15_000 })
})

test('a refused Follow up: the card is back with his words in the box, the Not sent line, and the words kept', async ({ page, request }) => {
  const sends = await openPane(page)
  await openInProgress(page)
  const id = await thread(request, 'pear trees')
  await expect(cardOf(page, id)).toBeVisible({ timeout: 30_000 })
  sends.fail = true
  const words = `Water them twice a week ${STAMP}`
  await followUp(page, id, words)
  // Refused after 1.5 s: the card is back in the open list with the words.
  await expect(cardOf(page, id).locator('xpath=ancestor::*[@data-testid="org-thread-list"]')).toHaveCount(1, { timeout: 15_000 })
  await expect(boxOf(cardOf(page, id))).toHaveValue(words, { timeout: 5_000 })
  await expect(cardOf(page, id).getByTestId('org-thread-follow-failed')).toBeVisible()
  expect(await stored(page, id)).toBe(words)
  sends.fail = false
})

test('a refused Follow up on a card in progress: it keeps its place, and he goes on typing in the same field', async ({ page, request }) => {
  const sends = await openPane(page)
  await openInProgress(page)
  const id = await thread(request, 'medlar trees', 'working')
  const card = cardOf(page, id)
  const place = card.locator('xpath=ancestor::*[starts-with(@data-testid, "org-thread-list")][1]')
  await expect(place).toHaveAttribute('data-testid', 'org-thread-list-hidden', { timeout: 30_000 })
  sends.fail = true
  const words = `Pick them after the frost ${STAMP}`
  await followUp(page, id, words)
  await expect(card.getByTestId('org-thread-follow-failed')).toBeVisible({ timeout: 15_000 })
  await expect(boxOf(card)).toHaveValue(words)
  // He leaves the field, comes back to it and adds to his words.
  await boxOf(card).blur()
  await boxOf(card).click()
  await page.keyboard.press('End')
  await page.keyboard.type(' please')
  await expect(boxOf(card)).toHaveValue(`${words} please`)
  await expect(place).toHaveAttribute('data-testid', 'org-thread-list-hidden')
  sends.fail = false
})

test('a refused Follow up with words typed during it: both come back, the refused ones first', async ({ page, request }) => {
  const sends = await openPane(page)
  await openInProgress(page)
  const id = await thread(request, 'cherry trees')
  await expect(cardOf(page, id)).toBeVisible({ timeout: 30_000 })
  sends.fail = true
  const words = `Stake the young ones ${STAMP}`
  await followUp(page, id, words)
  const again = cardOf(page, id)
  await expect(again.locator('xpath=ancestor::*[@data-testid="org-thread-list-hidden"]')).toHaveCount(1, { timeout: 5_000 })
  // He types the next message into the card drawn again while the first is on its way; it is refused.
  const next = `And mulch them ${STAMP}`
  await boxOf(again).click()
  await boxOf(again).pressSequentially(next)
  await expect(cardOf(page, id).locator('xpath=ancestor::*[@data-testid="org-thread-list"]')).toHaveCount(1, { timeout: 15_000 })
  await expect(boxOf(cardOf(page, id))).toHaveValue(`${words}\n\n${next}`, { timeout: 5_000 })
  await expect(cardOf(page, id).getByTestId('org-thread-follow-failed')).toBeVisible()
  await expect.poll(() => stored(page, id)).toBe(`${words}\n\n${next}`)
  sends.fail = false
})

test('words typed again during a slow send stay, and the sent ones never come back', async ({ page, request }) => {
  await openPane(page)
  await openInProgress(page)
  const id = await thread(request, 'plum trees')
  await expect(cardOf(page, id)).toBeVisible({ timeout: 30_000 })
  const words = `Net them before the birds come ${STAMP}`
  await followUp(page, id, words)
  const again = cardOf(page, id)
  await expect(again.locator('xpath=ancestor::*[@data-testid="org-thread-list-hidden"]')).toHaveCount(1, { timeout: 5_000 })
  // He types the next message into the card drawn again, while the first is on its way.
  const next = `And the cherries too ${STAMP}`
  await boxOf(again).click()
  await boxOf(again).pressSequentially(next)
  await expect.poll(() => stateOf(request, id), { timeout: 30_000 }).toBe('working')
  await page.waitForTimeout(800)
  await expect(boxOf(cardOf(page, id))).toHaveValue(next)
  expect(await stored(page, id)).toBe(next)
  // And the same words again, typed after the send, are his draft too.
  await boxOf(cardOf(page, id)).fill(words)
  await page.waitForTimeout(600)
  expect(await stored(page, id)).toBe(words)
  await boxOf(cardOf(page, id)).fill('')
})

test('two boxes of one thread (its card and its open Watching copy): a send from either empties both', async ({ page, request }) => {
  await openPane(page)
  await openInProgress(page)
  const id = await thread(request, 'walnut trees')
  await call(request, 'patch', `${threadsUrl()}/${id}`, { watch: true })
  await expect(cardOf(page, id)).toBeVisible({ timeout: 30_000 })
  const copy = paneOf(page).locator(`[data-testid="org-thread"][data-thread-id="${id}"][data-copy]`)
  await expect(copy).toBeVisible({ timeout: 30_000 })
  if ((await copy.getAttribute('data-folded')) === 'true') await copy.getByTestId('org-thread-head').click()
  await expect(boxOf(copy)).toBeVisible()
  for (const from of ['card', 'copy'] as const) {
    const words = `Collect the nuts from the ${from} ${STAMP}`
    const box = from === 'card' ? boxOf(cardOf(page, id)) : boxOf(copy)
    const other = from === 'card' ? boxOf(copy) : boxOf(cardOf(page, id))
    await box.fill(words)
    await expect.poll(() => stored(page, id)).toBe(words)
    await expect(other).toHaveValue(words)
    await box.press('Enter')
    await expect.poll(async () => (await (await request.get(threadsUrl())).json() as { threads: Array<{ id: string; messages: Array<{ text: string }> }> })
      .threads.find((t) => t.id === id)?.messages.some((m) => m.text.includes(words)), { timeout: 30_000 }).toBe(true)
    await page.waitForTimeout(800)
    // Every box of the thread on the page (its card drawn again, the copy if it stays open) is empty.
    const boxes = paneOf(page).locator(`[data-testid="org-thread"][data-thread-id="${id}"] [data-testid="org-thread-follow-input"]`)
    expect(await boxes.count()).toBeGreaterThan(0)
    expect(await boxes.evaluateAll((els) => els.map((e) => (e as HTMLTextAreaElement).value))).toEqual(Array(await boxes.count()).fill(''))
    expect(await stored(page, id)).toBeNull()
    // The answer brings the card back for the next round.
    await call(request, 'patch', `${threadsUrl()}/${id}`, { reply: `Collected (${from}) ${STAMP}.`, state: 'answered' }, ids.sid)
    await expect(cardOf(page, id)).toBeVisible({ timeout: 30_000 })
    if ((await copy.getAttribute('data-folded')) === 'true') await copy.getByTestId('org-thread-head').click()
  }
})
