/**
 * A task's thread pops up to its lead, and his reply there wakes the task (experiment
 * threads_pop_up, src/core/org/thread-popup.ts, thread-reply.ts, web/src/components/org/
 * PoppedThreadCard.tsx; 2026-11-20, the user: "if we reply I think it should go directly to that
 * thread, also send a buffer message to the main agent").
 *
 *  1. A subtask of a lead opens a thread that waits on him. On the lead's Threads (Org page) the
 *     same thread shows as the ask card, naming the subtask; the lead's own Threads hold no copy.
 *  2. He answers in the card's reply box: the card says the task has not read it yet, then the
 *     words reach the subtask's own chat (its session runs a turn on them), and the subtask's
 *     thread holds his message.
 *  3. Off (the flag's default), the lead lists only its own threads.
 *  4. A thread below asking him to pick carries its options: the card shows them as buttons (the
 *     recommended one first, marked), no Acknowledge; a click sends its label to the subtask's
 *     thread as his reply (2026-11-20, the user: "if you recommend this, why can I not just click it?").
 *  5. Threads by state: his reply takes a card below out of Needs you to Working; snoozed there with
 *     the keyboard, the focus never drops to the page; in Waiting it says until when, its box follows
 *     the task up, and its menu's Unsnooze brings it back to Working (2026-11-21, a review: no way back).
 * Two parts of Threads shape every step (once their own switches): every list groups by state
 * (threads_fold_by_state), so a card his reply moved out of Needs you is read in its folded group
 * (openInProgress); and his reply, choice or Snooze greys the card in place, saying so, until
 * the list's timer lets it go (threads_ack_stays; letGo runs the timer out), with no line left behind.
 * The fixture is shared: this file makes its own project and tasks, and puts the flag back.
 */
import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { restoreOneCard, setOneCard, type OneCardWas } from './one-card-helpers'
import { endTimer } from './thread-leave-stay-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Popup ${STAMP}`
const made: string[] = []
// Its cards are the one-card experiment's (threads_one_card): on for this spec, put back after it.
let oneCardWas: OneCardWas | null = null
const ids = { lead: '', owner: '', ownerSid: '', thread: '' }
const SHOTS = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/shots`
const ASK = `Turn the new thread store on in your own settings now, or wait a day? ${STAMP}`
const REPLY = `Turn it on now ${STAMP}`

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)
test.use({ video: 'on', viewport: { width: 1280, height: 800 } })

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`

async function post<T>(request: APIRequestContext, url: string, data: unknown, sid?: string): Promise<T> {
  const res = await request.post(url, { data, ...(sid ? { headers: { 'x-walnut-caller-sid': sid } } : {}) })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

async function flag(request: APIRequestContext, on: boolean): Promise<void> {
  const res = await request.put('/api/config', { data: { experimental: { threads_pop_up: on } } })
  expect(res.ok(), await res.text()).toBe(true)
}

async function removeTask(request: APIRequestContext, id: string): Promise<void> {
  const task = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
  if (task?.session_id) await request.post(`/api/v1/sessions/${task.session_id}/terminate`, { data: { force: true } })
  for (let i = 0; i < 10; i++) {
    const res = await request.delete(`/api/tasks/${id}?force=true`)
    if (res.ok() || res.status() === 404) return
    await new Promise((r) => setTimeout(r, 500))
  }
}

async function openLead(page: Page): Promise<void> {
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(PROJECT)}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey(PROJECT))
  await expect(detail.getByTestId('org-top')).toHaveAttribute('data-view', 'threads')
}

const card = (page: Page) => page.locator(`[data-testid="org-thread"][data-thread-id="${ids.thread}"]`)
/**
 * While his reply to a card from below is on its way the card is that task's move, never among the
 * cards for him (e417ddcc51, forHimInList): it leaves Needs you for Working (its task at work) or
 * Waiting, both folded at first (every Threads list groups by state: thread-group-folds.ts). The
 * group shows at once; open it to read the card.
 */
async function openInProgress(page: Page, timeout = 1_000): Promise<void> {
  const groups = ['working', 'waiting'].map((g) => page.locator(`[data-testid="org-thread-group"][data-group="${g}"]`))
  await expect.poll(async () => (await Promise.all(groups.map((g) => g.count()))).some((n) => n > 0), { timeout }).toBe(true)
  for (const g of groups) {
    if ((await g.count()) && (await g.getAttribute('data-open')) !== 'true') await g.getByTestId('org-thread-group-head').click()
  }
}

/**
 * A card in Working or Waiting starts folded to one row (thread-fold-default.ts CARD_STARTS, the
 * fold by state): his Show opens it, as he would to read his words on it.
 */
async function unfold(c: Locator, timeout = 15_000): Promise<void> {
  await expect(c).toBeVisible({ timeout })
  const row = c.getByTestId('org-thread-folded')
  if (await row.count()) await c.getByTestId('org-thread-show').click()
  await expect(row).toHaveCount(0)
}

/** What his press greyed in place leaves now: the list's timer run out (thread-leave-stay-helpers.ts endTimer). */
async function letGo(page: Page): Promise<void> {
  expect(await endTimer(page), 'something greyed waits for the timer').toBeGreaterThan(0)
}

/**
 * His reply holds the card greyed in place, saying it went: "Replied" (stay-words.ts), or on a decision
 * box his words where its field was with "Sent" (stay-said.tsx). The words his reply filed are drawn on
 * the card once the stay ends (ack-stay-draw.ts withoutHisWords).
 */
async function greyedWith(card: Locator, words: string, timeout = 1_000): Promise<void> {
  await expect(card).toHaveAttribute('data-ack-stay', '', { timeout })
  const said = card.getByTestId('thread-stay-said-words')
  if (await said.count()) await expect(said).toHaveText(words)
  await expect(card.getByRole('status').filter({ hasText: /Replied/ }).or(card.getByTestId('thread-stay-sent')).first()).toBeVisible({ timeout: 15_000 })
}

async function shot(page: Page, name: string, scope = page.getByTestId('org-rail')): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  const path = `${SHOTS}/threads-pop-up-${name}-${test.info().project.name}.png`
  // Proof only, never an assertion: a card that leaves while it is drawn (his reply got through, so
  // it is out of his sight) failed the test here on "not attached to the DOM", or waited for the
  // card until the test's own timeout. The page is shot instead.
  await scope.screenshot({ path, timeout: 5_000 }).catch(() => page.screenshot({ path }))
}

/** Ends of the long turns still held (busyUntilEnded); every test ends what it left. */
const heldTurns: Array<() => void> = []

/**
 * Keeps a session in a long turn until the test ends it, so his reply stays on its way while the
 * checks read the card. The turn used to run on a clock (25 to 45 s), and on a loaded machine it
 * ended first: the task read his words and the card left mid-check (CI run 45635409311; here at
 * load 65, every test of the file took twice as long). The returned end lets the task read; the
 * cap only frees the session when a test dies before afterEach ends it.
 */
async function busyUntilEnded(request: APIRequestContext, sid: string): Promise<() => void> {
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const gate = path.join(fs.mkdtempSync(path.join(fixtureRoot, 'turn-gate-')), 'end')
  const busy = await request.post(`/api/v1/sessions/${sid}/messages`, { data: { text: `snapshot-long-turn:300000 until:${gate}` } })
  expect(busy.ok(), await busy.text()).toBe(true)
  const end = () => { if (!fs.existsSync(gate)) fs.writeFileSync(gate, '') }
  heldTurns.push(end)
  return end
}

async function startSession(request: APIRequestContext, taskId: string, fixtureRoot: string): Promise<string> {
  await post(request, '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId })
  let sid = ''
  await expect.poll(async () => (sid = (await (await request.get(`/api/tasks/${taskId}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  return sid
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(150_000)
  oneCardWas = await setOneCard(request, true)
  // A project with two or more teams gets a lead (org_contact).
  for (const title of [`Side work ${STAMP}`, `More work ${STAMP}`]) {
    made.push((await post<{ task: { id: string } }>(request, '/api/tasks', { title, project: PROJECT, source: 'local' })).task.id)
  }
  ids.lead = (await post<{ task: { id: string } }>(request, '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  const { task } = await post<{ task: { id: string } }>(request, '/api/tasks', { title: `Task status foundation ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: ids.lead })
  ids.owner = task.id
  made.push(task.id)
  // Threads on for this task alone: the fixture's task_threads switch stays as it is.
  const on = await request.patch(`/api/tasks/${ids.owner}`, { data: { threads_on: true } })
  expect(on.ok(), await on.text()).toBe(true)
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  ids.ownerSid = await startSession(request, ids.owner, fixtureRoot)
  // The subtask opens a thread that waits on him, as its own session does with thread_create.
  const opened = await post<{ thread: { id: string } }>(request, `/api/v1/tasks/${ids.owner}/threads/open`, {
    title: `Thread store switch ${STAMP}`, text: ASK, state: 'needs', from: 'node',
    user_kind: 'user_own', user_kind_why: 'It changes his own settings and data store.',
  }, ids.ownerSid)
  ids.thread = opened.thread.id
  const asked = await request.patch(`/api/v1/tasks/${ids.owner}/threads/${ids.thread}`, { data: { reply: ASK, state: 'needs', user_kind: 'user_own', user_kind_why: 'It changes his own settings and data store.' }, headers: { 'x-walnut-caller-sid': ids.ownerSid } })
  expect(asked.ok(), await asked.text()).toBe(true)
})

test.afterEach(() => { for (const end of heldTurns.splice(0)) end() })

test.afterAll(async ({ request }) => {
  await restoreOneCard(request, oneCardWas)
  await flag(request, false)
  for (const id of made) await removeTask(request, id)
})

test('off: the lead lists only its own threads', async ({ page, request }) => {
  await flag(request, false)
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  await page.waitForTimeout(1_000)
  await expect(card(page)).toHaveCount(0)
})

test('on: the subtask\'s thread shows on its lead, and his reply there wakes the subtask', async ({ page, request }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  await flag(request, true)
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)

  // 1. The one record, listed on the lead, naming its owner; the lead holds no copy of it.
  const popped = card(page)
  await expect(popped).toBeVisible({ timeout: 20_000 })
  await expect(popped).toHaveAttribute('data-owner', ids.owner)
  await expect(popped.getByTestId('org-thread-owner')).toHaveText(`Task status foundation ${STAMP}`)
  await expect(popped.getByTestId('org-thread-popped')).toContainText(ASK)
  const own = await (await request.get(`/api/v1/tasks/${ids.lead}/threads`)).json() as { threads: Array<{ id: string; owner?: { task_id: string } }> }
  expect(own.threads.filter((t) => t.id === ids.thread).map((t) => t.owner?.task_id)).toEqual([ids.owner])
  await shot(page, '1-popped')

  // 2. He answers in the card, typing as a person does. A send the server refuses keeps his words
  //    in the box with the reason, and reads nothing as sent.
  const input = popped.getByTestId('org-thread-popped-input')
  await input.click()
  await page.keyboard.type(REPLY, { delay: 20 })
  const replies = `**/api/v1/tasks/${ids.lead}/threads`
  await page.route(replies, (route) => route.request().method() === 'POST'
    ? route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'test: refused once' }) })
    : route.fallback())
  await popped.getByTestId('org-thread-popped-send').click()
  await expect(popped.getByTestId('org-thread-popped-failed')).toBeVisible({ timeout: 5_000 })
  await expect(input).toHaveValue(REPLY)
  await expect(popped.getByTestId('org-thread-popped-sent')).toHaveCount(0)
  await expect(popped).not.toHaveAttribute('data-ack-stay', '')
  await page.unroute(replies)
  // Sent again: the card says at once (within a second of the click) that his words went: it greys in
  // place saying so (his words are drawn on it once the stay ends).
  await popped.getByTestId('org-thread-popped-send').click()
  await greyedWith(popped, REPLY)
  await expect(popped.getByTestId('org-thread-popped-failed')).toHaveCount(0)
  await shot(page, '2-sent')

  // The words land in the subtask's own thread and reach its session, which reads them.
  await expect.poll(async () => {
    const file = await (await request.get(`/api/v1/tasks/${ids.owner}/threads`)).json() as { threads: Array<{ id: string; messages: Array<{ text: string; delivery?: { state: string } }> }> }
    return file.threads.find((t) => t.id === ids.thread)?.messages.find((m) => m.text === REPLY)?.delivery?.state ?? 'none'
  }, { timeout: 60_000 }).toBe('delivered')

  // Once the subtask has his words, the card leaves the lead's list (at the timer, if news has not ended its grey first): nothing waits on him there.
  await endTimer(page)
  await expect(card(page)).toHaveCount(0, { timeout: 20_000 })
  // He opens the subtask from the lead's Tasks: his words are in its chat.
  // The side bar's views are tabs since the choice controls became one set (18510bbab3, 2026-11-22).
  const side = page.getByRole('tablist', { name: /^Threads(, Tasks or Brief| or Tasks)$/ })
  await side.getByRole('tab', { name: /^Tasks/ }).click()
  const row = page.getByRole('button', { name: new RegExp(`^Task status foundation ${STAMP}`) }).first()
  // Its turn on his words has ended, so it may sit in the folded Waiting group.
  if (!(await row.isVisible())) await page.getByRole('button', { name: /^Waiting\b/ }).last().click()
  await row.click()
  const chat = page.locator('.main-page-session-column, .session-panel').filter({ hasText: REPLY }).first()
  await expect(chat).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(1_500)
  await page.screenshot({ path: `${SHOTS}/threads-pop-up-3-woken-${test.info().project.name}.png` })
  expect(pageErrors).toEqual([])
})

test('on: a choice on a thread below is clicked on the lead, and goes to the subtask as his reply', async ({ page, request }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  const PICK = `Keep the old store ${STAMP}`
  const opened = await post<{ thread: { id: string } }>(request, `/api/v1/tasks/${ids.owner}/threads/open`, {
    title: `Store migration ${STAMP}`, text: `Move the thread store this week or keep the old one? ${STAMP}`, state: 'needs', from: 'node',
    user_kind: 'user_own', user_kind_why: 'It changes his own data store.',
    // The pick goes first (21b0c36f28: a decision whose recommended option is not first is refused).
    options: [{ id: 'keep', label: PICK, detail: 'Nothing to migrate now', recommended: true }, { id: 'move', label: `Move it this week ${STAMP}` }],
  }, ids.ownerSid)
  const choice = opened.thread.id
  await flag(request, true)
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  const popped = page.locator(`[data-testid="org-thread"][data-thread-id="${choice}"]`)
  await expect(popped).toBeVisible({ timeout: 20_000 })
  const buttons = popped.getByTestId('org-thread-options').getByTestId('org-answer-option')
  await expect(buttons).toHaveText([PICK, `Move it this week ${STAMP}`])
  await expect(buttons.first()).toHaveAttribute('data-recommended', 'true')
  await expect(popped.getByTestId('org-thread-popped-input')).toBeVisible()
  await expect(popped.getByTestId('org-thread-ack')).toHaveCount(0)
  await shot(page, '4-options')
  await buttons.first().click()
  // His choice greys the card in place until the timer.
  await expect(popped).toHaveAttribute('data-ack-stay', '')
  await expect.poll(async () => {
    const file = await (await request.get(`/api/v1/tasks/${ids.owner}/threads`)).json() as { threads: Array<{ id: string; messages: Array<{ text: string; delivery?: { state: string } }> }> }
    return file.threads.find((t) => t.id === choice)?.messages.find((m) => m.text === PICK)?.delivery?.state ?? 'none'
  }, { timeout: 60_000 }).toBe('delivered')
  await endTimer(page)
  await expect(popped).toHaveCount(0, { timeout: 20_000 })
  expect(pageErrors).toEqual([])
})

// 2026-11-20: his reply on a card of a thread below vanished after a redraw while the card stayed
// (the card echoed it from its own memory). His words are read from the thread's record: they stay
// on the card through leaving the page and coming back, until the task has read them.
test('on: his reply stays on the card through a redraw while the task has not read it', async ({ page, request }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  const WORDS = `Paint the fence green, just do it ${STAMP}`
  const opened = await post<{ thread: { id: string } }>(request, `/api/v1/tasks/${ids.owner}/threads/open`, {
    title: `Fence colour ${STAMP}`, text: `Green or white for the garden fence? ${STAMP}`, state: 'needs', from: 'node',
    user_kind: 'user_own', user_kind_why: 'It is his own garden.',
  }, ids.ownerSid)
  const id = opened.thread.id
  await flag(request, true)
  // The task is busy in a long turn: his reply waits for its end, so it stays on its way meanwhile.
  const endTurn = await busyUntilEnded(request, ids.ownerSid)
  await expect.poll(async () => (await (await request.get(`/api/tasks/${ids.owner}`)).json()).task?.phase, { timeout: 20_000 }).toBe('IN_PROGRESS')
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  const popped = page.locator(`[data-testid="org-thread"][data-thread-id="${id}"]`)
  await expect(popped).toBeVisible({ timeout: 20_000 })
  await popped.getByTestId('org-thread-popped-input').click()
  await page.keyboard.type(WORDS, { delay: 10 })
  await popped.getByTestId('org-thread-popped-send').click()
  await greyedWith(popped, WORDS, 2_000)
  const sent = popped.getByTestId('org-thread-popped-sent')
  // He leaves the Org page and comes back: the card is drawn anew (no longer greyed), his words are still on it.
  await page.locator('.sidebar-home-group a').first().click()
  await expect(page.getByTestId('org-page')).toHaveCount(0)
  await openLead(page)
  // A fresh page: the list loads first, then the fold.
  await openInProgress(page, 20_000)
  await unfold(popped, 20_000)
  await expect(sent.getByTestId('org-thread-popped-sent-words')).toHaveText(WORDS)
  await expect(sent.getByTestId('org-thread-unread-by-task')).toHaveText(`Sent: Task status foundation ${STAMP} has not read it yet.`)
  await shot(page, '5-redrawn')
  // The long turn ends, the task reads his words, and the card leaves.
  endTurn()
  await expect.poll(async () => {
    const file = await (await request.get(`/api/v1/tasks/${ids.owner}/threads`)).json() as { threads: Array<{ id: string; messages: Array<{ text: string; delivery?: { state: string } }> }> }
    return file.threads.find((t) => t.id === id)?.messages.find((m) => m.text === WORDS)?.delivery?.state ?? 'none'
  }, { timeout: 90_000 }).toBe('delivered')
  await expect(popped).toHaveCount(0, { timeout: 20_000 })
  expect(pageErrors).toEqual([])
})

// 2026-11-20, the user, on a card he had answered that stayed in Needs you: "why this even keep
// showing after I replied?". With his Threads by state (brief_off), his reply moves the card out of
// Needs you at once to Working (the task's move), his words on it, before the task reads them.
test('on, Threads by state: his reply moves the card out of Needs you to Working, his words on it', async ({ page, request }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  const WORDS = `Delete the two long notes, just do it ${STAMP}`
  const opened = await post<{ thread: { id: string } }>(request, `/api/v1/tasks/${ids.owner}/threads/open`, {
    title: `Long notes ${STAMP}`, text: `The first note is short now; delete the two long ones? ${STAMP}`, state: 'needs', from: 'node',
    user_kind: 'user_own', user_kind_why: 'They are his own notes.',
  }, ids.ownerSid)
  const id = opened.thread.id
  await flag(request, true)
  const briefOff = await request.put('/api/config', { data: { experimental: { brief_off: true } } })
  expect(briefOff.ok(), await briefOff.text()).toBe(true)
  try {
    // The task is busy in a long turn, so his reply is still on its way while the card is read.
    await busyUntilEnded(request, ids.ownerSid)
    await isolateUiPrefs(page)
    await loadHome(page)
    await openLead(page)
    const group = (g: string) => page.locator(`[data-testid="org-thread-group"][data-group="${g}"]`)
    const inGroup = (g: string) => group(g).locator(`[data-testid="org-thread"][data-thread-id="${id}"]`)
    await expect(inGroup('needs')).toBeVisible({ timeout: 20_000 })
    await expect(inGroup('needs').getByTestId('org-thread-state')).toHaveText('Needs you')
    // On his data a read of the lead's Threads takes seconds (2026-11-20, on a copy of it: 2 to 4 s,
    // and a read started before his reply could draw the card back): the reads are held 6 s from
    // here, so only the card's own answer can move it.
    await page.route(`**/api/v1/tasks/${ids.lead}/threads*`, async (route) => {
      if (route.request().method() !== 'GET') return route.continue()
      await new Promise((r) => setTimeout(r, 6_000))
      return route.continue().catch(() => {})
    })
    await inGroup('needs').getByTestId('org-thread-popped-input').click()
    await page.keyboard.type(WORDS, { delay: 10 })
    await inGroup('needs').getByTestId('org-thread-popped-send').click()
    // Out of his way at once: greyed in place saying he replied, the focus never dropped to the page.
    await greyedWith(inGroup('needs'), WORDS, 1_500)
    await expect.poll(() => page.evaluate(() => document.activeElement !== document.body && document.activeElement !== null)).toBe(true)
    // At the timer it leaves Needs you for Working, with his words and that the task has not read them;
    // his own stay let go leaves no line behind (OrgThreadsByState movesSaid).
    await letGo(page)
    await expect(inGroup('needs')).toHaveCount(0, { timeout: 15_000 })
    const working = group('working')
    await expect(working).toBeVisible()
    if ((await working.getAttribute('data-open')) !== 'true') await working.getByTestId('org-thread-group-head').click()
    const card = inGroup('working')
    await unfold(card)
    // It reads its group now: Working's green dot and its word, as the node's own cards (ThreadState,
    // 2026-11-21: it sat there with a grey dot and no word), and a box that follows the task up.
    await expect(card).toHaveAttribute('data-group', 'working')
    await expect(card.getByTestId('org-thread-popped-input')).toHaveAttribute('placeholder', `Follow up with Task status foundation ${STAMP}`)
    const state = card.getByTestId('org-thread-state')
    await expect(state).toHaveText('Working')
    const dot = await state.locator('i').evaluate((el) => getComputedStyle(el).backgroundColor)
    const workingDot = await page.evaluate(() => { const b = document.createElement('b'); b.style.color = 'var(--success, #34C759)'; document.body.append(b); const c = getComputedStyle(b).color; b.remove(); return c })
    expect(dot).toBe(workingDot)
    // Its question keeps no dot of its own beside the state's.
    expect(await card.locator('.ask-card-question').evaluate((el) => getComputedStyle(el, '::before').content)).toBe('none')
    await expect(page.locator(`[data-testid="org-thread-move-note"][data-moved-id="${id}"]`)).toHaveCount(0)
    await expect(card.getByTestId('org-thread-popped-sent-words')).toHaveText(WORDS)
    await expect(card.getByTestId('org-thread-unread-by-task')).toHaveText(`Sent: Task status foundation ${STAMP} has not read it yet.`)
    const file = await (await request.get(`/api/v1/tasks/${ids.owner}/threads`)).json() as { threads: Array<{ id: string; messages: Array<{ text: string; delivery?: { state: string } }> }> }
    expect(file.threads.find((t) => t.id === id)?.messages.find((m) => m.text === WORDS)?.delivery?.state).not.toBe('delivered')
    await shot(page, '6-left-needs')
    expect(pageErrors).toEqual([])
  } finally {
    await request.put('/api/config', { data: { experimental: { brief_off: false } } })
  }
})

// 2026-11-21, a review on his data: a snoozed card below said neither when it comes back nor how to
// bring it back, and a keyboard pick left the focus on the page. A card below stays on the lead
// while his reply on it is on its way (thread-popup.ts), so that is when it is snoozed there.
test('on, Threads by state: a card below snoozed says until when, and its Unsnooze brings it back', async ({ page, request }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  const WORDS = `Order it in January ${STAMP}`
  const opened = await post<{ thread: { id: string } }>(request, `/api/v1/tasks/${ids.owner}/threads/open`, {
    title: `Seed catalogue ${STAMP}`, text: `Order the spring seed catalogue now or in January? ${STAMP}`, state: 'needs', from: 'node',
    user_kind: 'user_own', user_kind_why: 'It is his own garden.',
  }, ids.ownerSid)
  const id = opened.thread.id
  await flag(request, true)
  const briefOff = await request.put('/api/config', { data: { experimental: { brief_off: true } } })
  expect(briefOff.ok(), await briefOff.text()).toBe(true)
  try {
    // The task is busy in a long turn, so his reply stays on its way while the card is snoozed.
    await busyUntilEnded(request, ids.ownerSid)
    await isolateUiPrefs(page)
    await loadHome(page)
    await openLead(page)
    const group = (g: string) => page.locator(`[data-testid="org-thread-group"][data-group="${g}"]`)
    const inGroup = (g: string) => page.locator(`[data-testid="org-thread-group"][data-group="${g}"] [data-testid="org-thread"][data-thread-id="${id}"]`)
    const line = page.locator(`[data-testid="org-thread-move-note"][data-moved-id="${id}"]`)
    const focused = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid ?? document.activeElement?.tagName ?? null)
    await expect(inGroup('needs')).toBeVisible({ timeout: 20_000 })
    await expect(inGroup('needs').getByTestId('org-thread-popped-input')).toHaveAttribute('placeholder', `Answer Task status foundation ${STAMP}`)
    await inGroup('needs').getByTestId('org-thread-popped-input').click()
    await page.keyboard.type(WORDS, { delay: 10 })
    await inGroup('needs').getByTestId('org-thread-popped-send').click()
    // Greyed in place, then at the timer in Working, with no line left behind (his own stay let go).
    await greyedWith(inGroup('needs'), WORDS)
    await letGo(page)
    await expect(inGroup('needs')).toHaveCount(0, { timeout: 15_000 })
    await expect(line).toHaveCount(0)
    const open = async (g: string) => {
      await expect(group(g)).toBeVisible({ timeout: 15_000 })
      if ((await group(g).getAttribute('data-open')) !== 'true') await group(g).getByTestId('org-thread-group-head').click()
      await expect(group(g)).toHaveAttribute('data-open', 'true')
    }
    await open('working')
    await unfold(inGroup('working'))
    // Snoozed with the keyboard: Enter on Snooze, then on 2h. It greys "Snoozed" in place, and the
    // focus his keys held never drops to the page.
    await inGroup('working').getByTestId('org-thread-snooze').focus()
    await page.keyboard.press('Enter')
    const menu = page.getByTestId('org-thread-snooze-menu')
    await menu.getByRole('button', { name: '2h', exact: true }).focus()
    await page.keyboard.press('Enter')
    await expect(inGroup('working')).toHaveAttribute('data-ack-stay', '')
    await expect.poll(focused).not.toBe('BODY')
    await shot(page, '7-snoozed-line')
    // At the timer it is in Waiting, the card saying until when, Snoozed and Unsnooze on it.
    await letGo(page)
    await expect(inGroup('working')).toHaveCount(0, { timeout: 15_000 })
    await open('waiting')
    const card = inGroup('waiting')
    await unfold(card)
    await expect(card).toHaveAttribute('data-group', 'waiting')
    await expect(card.getByTestId('org-thread-snoozed-until')).toHaveText(/^Snoozed until (today|tomorrow) /)
    await expect(card.getByTestId('org-thread-snooze')).toHaveText(/^Snoozed/)
    await expect(card.getByTestId('org-thread-unsnooze')).toBeVisible()
    await expect(card.getByTestId('org-thread-popped-input')).toHaveAttribute('placeholder', `Follow up with Task status foundation ${STAMP}`)
    await shot(page, '8-snoozed-card')
    await card.getByTestId('org-thread-snooze').click()
    await expect(menu.getByTestId('org-thread-snooze-current')).toHaveText(/^Snoozed until (today|tomorrow) /)
    await shot(page, '8-snoozed-menu')
    await menu.getByTestId('org-thread-snooze-clear').click()
    await expect.poll(async () => {
      const file = await (await request.get(`/api/v1/tasks/${ids.owner}/threads`)).json() as { threads: Array<{ id: string; snoozed?: unknown }> }
      return file.threads.find((t) => t.id === id)?.snoozed ?? null
    }, { timeout: 15_000 }).toBeNull()
    // Unsnoozed, it is back in Working (once any grey his press left on it is let go).
    await endTimer(page)
    await expect(card).toHaveCount(0, { timeout: 15_000 })
    await open('working')
    await expect(inGroup('working')).toBeVisible()
    expect(pageErrors).toEqual([])
  } finally {
    await request.put('/api/config', { data: { experimental: { brief_off: false } } })
  }
})

// 2026-11-21, the user, after answering a task's card in the top of his VP's chat ("2 / 4"): "i send
// it, but the thread don't go away ... I have to manually click next", and on the VP's row, a red
// "1 thread" with no such card in its Threads ("It show 1 but there isn't any"). His reply makes the
// card the task's move at once: it leaves the top (the next card takes its place, no click), the top's
// N, the header and the row's dot count drop by one, and the Threads view keeps it in Working with his words.
test('on, top of the chat: his reply on a card below leaves the top and every count at once, the next card in its place', async ({ page, request }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  const WORDS = `Put each code in the tab it belongs to ${STAMP}`
  // Two asks of one task at once: each says it is a decision of its own (thread-supersede.ts).
  const why = { user_kind: 'user_own', user_kind_why: 'It spends his own garden budget.', separate_reason: 'Each card here is a decision of its own.' }
  const open = async (title: string) => (await post<{ thread: { id: string } }>(request, `/api/v1/tasks/${ids.owner}/threads/open`, {
    title: `${title} ${STAMP}`, text: `${title}? Both choices were priced this week and differ by a few dollars. ${STAMP}`, state: 'needs', from: 'node', ...why,
  }, ids.ownerSid)).thread.id
  // Decisions in words: a question about where a button goes, with no picture, is refused by the
  // server's clarity gate (core/org/ask-clarity.ts), so the invented ones ask nothing about a screen.
  const first = await open('Which supplier gets the seed order')
  const second = await open('Should the shed paint wait until spring')
  await flag(request, true)
  const was = (await (await request.get('/api/config')).json() as { config?: { experimental?: Record<string, boolean> } }).config?.experimental ?? {}
  const put = await request.put('/api/config', { data: { experimental: { brief_off: true } } })
  expect(put.ok(), await put.text()).toBe(true)
  try {
    // The task is busy in a long turn, so his reply is still on its way while every count is read.
    await busyUntilEnded(request, ids.ownerSid)
    await isolateUiPrefs(page)
    await loadHome(page)
    await openLead(page)
    const top = page.getByTestId('org-chat').getByTestId('top-thread')
    const pill = page.getByTestId('org-pill-threads')
    // The row's red dot (OrgListRow): its label is the count ("2 threads"); n >= 2, so it stays.
    const badge = page.locator(`[data-testid="org-channel"][data-key="${rowKey(PROJECT)}"] [data-testid="org-channel-dot"]`)
    const threads = (k: number) => `${k} thread${k === 1 ? '' : 's'}`
    await expect(page.locator(`[data-testid="org-thread-group"][data-group="needs"] [data-thread-id="${second}"]`)).toBeVisible({ timeout: 20_000 })
    // The Threads beside the chat: the top draws none of them again (2026-11-23, the user: "两处都改").
    await expect(top).toHaveCount(0)
    // The side bar hidden, the top shows them.
    const toggle = page.getByTestId('org-detail').getByTestId('org-rail-toggle')
    await toggle.click()
    await expect(page.getByTestId('org-rail')).toHaveCount(0)
    // Step the top to the newer of the two (newest first): the one he answers.
    const pos = top.getByTestId('top-thread-pos')
    await expect(pos).toHaveText(/^\d+ \/ \d+$/, { timeout: 20_000 })
    const n = Number((await pos.textContent())!.split('/')[1])
    expect(n).toBeGreaterThanOrEqual(2)
    for (let i = 0; i < n && (await top.getAttribute('data-thread-id')) !== second; i++) await top.getByTestId('top-thread-next').click()
    await expect(top).toHaveAttribute('data-thread-id', second)
    const at = Number((await pos.textContent())!.split('/')[0])
    await expect(pill).toHaveAttribute('data-threads', String(n))
    await expect(badge).toHaveAttribute('aria-label', threads(n), { timeout: 20_000 })
    await shot(page, '7-top-before', page.getByTestId('org-detail'))
    const inTop = top.locator(`[data-testid="org-thread"][data-thread-id="${second}"]`)
    await inTop.getByTestId('org-thread-popped-input').click()
    await page.keyboard.type(WORDS, { delay: 10 })
    await inTop.getByTestId('org-thread-popped-send').click()
    // The card above a chat greys in place as on the list, saying he replied; at the timer, by itself, the
    // next card is on show at the same place, one fewer; the header and the row drop with it.
    await greyedWith(inTop, WORDS)
    await letGo(page)
    await expect(top).not.toHaveAttribute('data-thread-id', second, { timeout: 5_000 })
    await expect(pos).toHaveText(`${Math.min(at, n - 1)} / ${n - 1}`)
    await expect(pill).toHaveAttribute('data-threads', String(n - 1))
    await expect(badge).toHaveAttribute('aria-label', threads(n - 1), { timeout: 20_000 })
    // His reply is still on its way, and the Threads view keeps the card in Working with his words;
    // shown again, the side bar takes the top's place.
    await toggle.click()
    await expect(top).toHaveCount(0, { timeout: 10_000 })
    const file = await (await request.get(`/api/v1/tasks/${ids.owner}/threads`)).json() as { threads: Array<{ id: string; messages: Array<{ text: string; delivery?: { state: string } }> }> }
    expect(file.threads.find((t) => t.id === second)?.messages.find((m) => m.text === WORDS)?.delivery?.state).not.toBe('delivered')
    const working = page.locator('[data-testid="org-thread-group"][data-group="working"]')
    await expect(working).toBeVisible()
    if ((await working.getAttribute('data-open')) !== 'true') await working.getByTestId('org-thread-group-head').click()
    await unfold(working.locator(`[data-testid="org-thread"][data-thread-id="${second}"]`))
    await expect(working.locator(`[data-thread-id="${second}"]`).getByTestId('org-thread-popped-sent-words')).toHaveText(WORDS)
    await expect(page.locator(`[data-testid="org-thread-group"][data-group="needs"] [data-thread-id="${second}"]`)).toHaveCount(0)
    await expect(page.locator(`[data-testid="org-thread-group"][data-group="needs"] [data-thread-id="${first}"]`)).toBeVisible()
    await shot(page, '8-top-after')
    expect(pageErrors).toEqual([])
  } finally {
    await request.put('/api/config', { data: { experimental: { brief_off: was.brief_off === true } } })
  }
})

// 2026-11-29, his data in a 1280 x 800 window: a decision of a task below, at the top of the chat,
// showed its buttons and its reply box and no question. A short room keeps a card's title line, its
// choices and its box (lean, SessionActionStrip ROOM_LEVELS), and a card of a task below has no
// title of its own: its question is that line.
test('on, top of the chat in a short window: a decision of a task below keeps its question above its choices', async ({ page, request }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  const ASKS = `Which hedge goes along the north fence ${STAMP}`
  const summary = `Pick the hedge for the north fence; I recommend hornbeam. ${'Hornbeam keeps its leaves through winter and takes hard pruning; beech is slower and dearer; privet is the cheapest and needs cutting three times a year. '.repeat(8)}`
  const { thread } = await post<{ thread: { id: string } }>(request, `/api/v1/tasks/${ids.owner}/threads/open`, {
    title: ASKS, text: `${ASKS}?`, state: 'needs', from: 'node', reply: summary,
    options: [{ label: 'Hornbeam', detail: 'Keeps its leaves in winter', recommended: true }, { label: 'Beech', detail: 'Slower, dearer' }, { label: 'Privet', detail: 'Cheapest, three cuts a year' }],
    user_kind: 'user_own', user_kind_why: 'It spends his own garden budget.', separate_reason: 'Each card here is a decision of its own.',
  }, ids.ownerSid)
  await flag(request, true)
  const was = (await (await request.get('/api/config')).json() as { config?: { experimental?: Record<string, boolean> } }).config?.experimental ?? {}
  const put = await request.put('/api/config', { data: { experimental: { brief_off: true } } })
  expect(put.ok(), await put.text()).toBe(true)
  try {
    await isolateUiPrefs(page)
    await loadHome(page)
    await openLead(page)
    await page.getByTestId('org-detail').getByTestId('org-rail-toggle').click()
    await expect(page.getByTestId('org-rail')).toHaveCount(0)
    const top = page.getByTestId('org-chat').getByTestId('top-thread')
    const pos = top.getByTestId('top-thread-pos')
    await expect(pos).toHaveText(/^\d+ \/ \d+$/, { timeout: 20_000 })
    const n = Number((await pos.textContent())!.split('/')[1])
    for (let i = 0; i < n && (await top.getAttribute('data-thread-id')) !== thread.id; i++) await top.getByTestId('top-thread-next').click()
    await expect(top).toHaveAttribute('data-thread-id', thread.id)
    const card = top.locator(`[data-testid="org-thread"][data-thread-id="${thread.id}"]`)
    const question = card.getByTestId('org-thread-popped-ask')
    const room = page.getByTestId('org-chat').getByTestId('session-top')
    // Room for all of it: the question, its summary and the three choices.
    await page.setViewportSize({ width: 1280, height: 1400 })
    await expect(room).toHaveAttribute('data-room', 'full', { timeout: 10_000 })
    await expect(question).toBeVisible()
    await expect(card.getByTestId('org-thread-popped-summary')).toBeVisible()
    // A shorter window folds the card by steps (SessionActionStrip ROOM_LEVELS). At each folded
    // level the question stays, on one line above what is left of the card.
    const levelAt = async (want: 'lean' | 'min') => {
      for (const height of [1000, 900, 840, 800, 760, 720, 680, 640, 600, 560, 520]) {
        await page.setViewportSize({ width: 1280, height })
        await expect.poll(() => room.getAttribute('data-room'), { timeout: 5_000 }).toMatch(/^(full|snug|lean|min|box)$/)
        await page.waitForTimeout(250)
        // Settled, it holds its level for 2 s at every height: a part the level itself drops or
        // draws (Show more, useCutOff) flipped the top between lean and full every few frames at
        // 1280 x 800 (2026-12-15). Read once a frame, what is drawn: a fit tries the levels in turn
        // within one task, which no frame shows.
        const flips = await room.evaluate((el) => new Promise<string[]>((done) => {
          const seen: string[] = []
          let was = el.getAttribute('data-room')
          const end = performance.now() + 2_000
          const frame = () => {
            const now = el.getAttribute('data-room')
            if (now !== was) { seen.push(now ?? ''); was = now }
            if (performance.now() < end) requestAnimationFrame(frame)
            else done(seen)
          }
          requestAnimationFrame(frame)
        }))
        expect(flips, `the top of the chat changed its level at ${height} px`).toEqual([])
        if ((await room.getAttribute('data-room')) === want) return height
      }
      throw new Error(`the top of the chat never reached the ${want} room`)
    }
    // A window where half the chat holds the card's rows and a few lines of its summary, not all of
    // it: the summary is the part that gives way, never the part that goes. It keeps a few lines and
    // scrolls inside itself, above the three choices and the box, and the card stays inside the top
    // (2026-11-30, his data in a 1280 x 800 window: such a card showed its question and choices only).
    await page.setViewportSize({ width: 1280, height: 1000 })
    await expect.poll(() => room.getAttribute('data-room'), { timeout: 5_000 }).toMatch(/^(full|snug)$/)
    // It settles there: a level that came and went would show as a card flashing.
    for (let i = 0; i < 6; i++) { await page.waitForTimeout(150); expect(await room.getAttribute('data-room')).toMatch(/^(full|snug)$/) }
    await expect(card.getByTestId('org-thread-popped-summary')).toBeVisible()
    const words = (await card.locator('.ask-card-detail').boundingBox())!
    expect(words.height).toBeGreaterThanOrEqual(30)
    const choices = card.getByTestId('org-answer-option')
    await expect(choices).toHaveCount(3)
    expect(words.y + words.height).toBeLessThanOrEqual((await choices.first().boundingBox())!.y + 1)
    for (const choice of await choices.all()) await expect(choice).toBeInViewport()
    await expect(card.getByTestId('org-thread-popped-input')).toBeInViewport()
    const roomBox = (await room.boundingBox())!
    const askBox = (await card.locator('.ask-card').boundingBox())!
    expect(askBox.y + askBox.height).toBeLessThanOrEqual(roomBox.y + roomBox.height + 1)
    expect(await room.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1)
    // The rest of the summary is a click away.
    await expect(top.getByTestId('top-thread-whole')).toBeVisible()
    // lean: the summary gives way; the question, the three choices and the box stay.
    await levelAt('lean')
    await expect(question).toBeVisible()
    await expect(question).toContainText('Which hedge goes along the north fence')
    await expect(card.getByTestId('org-thread-popped-summary')).toBeHidden()
    const q = (await question.boundingBox())!
    const first = (await card.getByTestId('org-answer-option').first().boundingBox())!
    expect(q.height).toBeLessThan(32)
    expect(q.y + q.height).toBeLessThanOrEqual(first.y + 1)
    await expect(card.getByTestId('org-answer-option')).toHaveCount(3)
    // The words it holds and does not show are a click away.
    await expect(top.getByTestId('top-thread-whole')).toBeVisible()
    // min: the choices give way too; the question still stands above the box.
    await levelAt('min')
    await expect(question).toBeVisible()
    const q2 = (await question.boundingBox())!
    await expect(card.getByTestId('org-thread-popped-input')).toBeVisible()
    const box = (await card.getByTestId('org-thread-popped-input').boundingBox())!
    expect(q2.height).toBeLessThan(32)
    expect(q2.y + q2.height).toBeLessThanOrEqual(box.y + 1)
    await shot(page, '9-top-short-window', page.getByTestId('org-detail'))
    expect(pageErrors).toEqual([])
  } finally {
    await request.put('/api/config', { data: { experimental: { brief_off: was.brief_off === true } } })
  }
})

test('on: a picture pasted in the card below goes to the subtask with his words, and shows on the card', async ({ page, request }) => {
  // 2026-11-25, the user on a Needs you card from a task below: "why can't I send pictures for
  // this thread?" (the box took the picture, then refused it).
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  const WORDS = `It is already at 100, see the picture ${STAMP}`
  // A subtask of its own, with a fresh session: the tests before this one leave long turns queued
  // on the shared one, and what is read below must be his reply reaching the session.
  test.setTimeout(240_000)
  const own = (await post<{ task: { id: string } }>(request, '/api/tasks', { title: `Shed work ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: ids.lead })).task.id
  made.push(own)
  const on = await request.patch(`/api/tasks/${own}`, { data: { threads_on: true } })
  expect(on.ok(), await on.text()).toBe(true)
  const ownSid = await startSession(request, own, (await discoverBrowserFixture(TEST_PORT)).fixtureRoot)
  // Busy until the checks below read the card: idle, the session read his reply at once and the
  // card left while it was being looked at ("Element is not attached"). Its first turn answers
  // first, so the long turn is a turn of its own.
  await expect.poll(async () => ((await (await request.get(`/api/v1/sessions/${ownSid}/history?tail=40`)).json()) as { messages?: Array<{ text?: string }> }).messages?.some((m) => m.text === 'Started.') ?? false, { timeout: 60_000 }).toBe(true)
  const endTurn = await busyUntilEnded(request, ownSid)
  const opened = await post<{ thread: { id: string } }>(request, `/api/v1/tasks/${own}/threads/open`, {
    title: `Shed paint colour ${STAMP}`, text: `Which colour should the shed be painted? ${STAMP}`, state: 'needs', from: 'node',
    user_kind: 'user_own', user_kind_why: 'It is his own shed.', separate_reason: 'A decision of its own.',
  }, ownSid)
  const id = opened.thread.id
  await flag(request, true)
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  const popped = page.locator(`[data-testid="org-thread"][data-thread-id="${id}"]`)
  await expect(popped).toBeVisible({ timeout: 20_000 })
  const input = popped.getByTestId('org-thread-popped-input')
  await input.click()
  await page.keyboard.type(WORDS, { delay: 10 })
  // A real paste: a PNG File in the event's clipboardData, as a screenshot arrives.
  await input.evaluate(async (el) => {
    const canvas = document.createElement('canvas')
    canvas.width = 240; canvas.height = 120
    const g = canvas.getContext('2d')!
    g.fillStyle = '#1f6feb'; g.fillRect(0, 0, 240, 120)
    g.fillStyle = '#fff'; g.font = 'bold 20px sans-serif'; g.fillText('WEIGHT 100', 20, 66)
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), 'image/png'))
    const data = new DataTransfer()
    data.items.add(new File([blob], 'Screenshot.png', { type: 'image/png' }))
    const ev = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(ev, 'clipboardData', { value: data })
    el.dispatchEvent(ev)
  })
  await expect(popped.locator('img').first()).toBeVisible({ timeout: 5_000 })
  await page.waitForTimeout(800)
  await shot(page, '6-picture-before-send', popped)
  await popped.getByTestId('org-thread-popped-send').click()
  // Sent: no refusal; greyed in place saying so, then, at the timer, in its group with his words and the
  // picture drawn.
  await expect(popped.getByTestId('org-thread-popped-failed')).toHaveCount(0)
  await greyedWith(popped, WORDS, 5_000)
  await letGo(page)
  await openInProgress(page, 5_000)
  await unfold(popped, 5_000)
  const sent = popped.getByTestId('org-thread-popped-sent')
  await expect(sent.getByTestId('org-thread-popped-sent-words')).toHaveText(WORDS, { timeout: 5_000 })
  await expect(sent.getByTestId('org-thread-popped-sent-pictures').locator('img')).toHaveCount(1)
  await expect.poll(() => sent.getByTestId('org-thread-popped-sent-pictures').locator('img').evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  await page.waitForTimeout(800)
  await shot(page, '7-picture-sent', popped)
  // Now the session may read it.
  endTurn()
  // The subtask's thread holds the picture with his words, and its session reads both in one message.
  type File = { threads: Array<{ id: string; messages: Array<{ text: string; images?: string[]; delivery?: { state: string } }> }> }
  let images: string[] = []
  await expect.poll(async () => {
    const m = ((await (await request.get(`/api/v1/tasks/${own}/threads`)).json()) as File).threads.find((t) => t.id === id)?.messages.find((x) => x.text === WORDS)
    images = m?.images ?? []
    return m?.delivery?.state ?? 'none'
  }, { timeout: 60_000 }).toMatch(/^(claimed|delivered)$/)
  expect(images).toHaveLength(1)
  // What the session read: the picture's file and his words, in its own history.
  const name = images[0]!.split('/').pop()!
  await expect.poll(async () => {
    const history = await (await request.get(`/api/v1/sessions/${ownSid}/history?tail=40`)).text()
    return history.includes(name) && history.includes(WORDS)
  }, { timeout: 60_000 }).toBe(true)
  expect(pageErrors).toEqual([])
})
