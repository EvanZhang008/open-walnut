/**
 * The three Threads modes (experiment threads_modes; Task.threads_only, src/core/org/keeps-threads.ts;
 * web/src/components/chat/PlusMenuChoiceRow.tsx, web/src/components/sessions/ThreadsOnlyView.tsx).
 * 2026-11-30, the user: "put it in the input box's plus ... off is normal, no threads, even if it has
 * them ... on hybrid ... thread only mode ... talk straight to the thread", and of the layout he
 * picked on 2026-12-01: "用方案 1：一列线程，底部聊天" (one column of threads, the chat box under it).
 *
 *   1. The + menu's This task group has a Threads row saying Off; its flyout offers Off, On and
 *      Threads only, the current one picked (accent name, no mark), and a pick keeps it open.
 *   2. On: the Threads chip and view come, as today.
 *   3. Threads only: the page is the task's Threads view (OrgThreads), one column, no chat, no chip,
 *      no second pane; the box says "Filed by subject"; a message sent there flies into the card of
 *      its new thread, brought into view.
 *   4. The task writes it up as a decision: the card reads Needs you with the summary; a short "ok"
 *      in the bottom box is a plain message, filed by subject, naming no thread: only the card's own
 *      controls answer it (2026-11-20, the user: plain typing is never an answer to a thread).
 *   5. The ⋮ menu's Show chat opens the chat beside it, Hide chat closes it.
 *   6. Narrow: the same one column of cards, nothing cut.
 *   7. Off: the chat comes back, the task stores off and Threads only cleared.
 */
import fs from 'node:fs/promises'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { REAL_PANEL, draftComposer, openDraftOnCwd } from './draft-helpers'
import { isolateUiPrefs, presetPanelView } from './todo-panel-helpers'
import { closeSessionKebab, openSessionKebab } from './session-kebab-helpers'
import { openKebabGroup } from './kebab-group-helpers'
import { mainComposer } from './threads-helpers'
import { stretchTimersOver } from '../../helpers/wall-clock-cures'
import { pinPageFlags } from './page-flags'
import { choiceOptions } from '../../helpers/choice-card'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const API = `http://localhost:${TEST_PORT}`
const SHOT_DIR = `${process.env.WALNUT_TASK_DIR || '/tmp'}/shots/threads-modes`

let fixtureRoot = ''
const litter: string[] = []

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
// One worker for the file: each worker's afterAll turns the experiment off, which on a second worker
// pulled the + menu's Threads row out from under the test still running (2026-12-01).
test.describe.configure({ mode: 'serial' })

async function setModes(on: boolean): Promise<void> {
  const res = await fetch(`${API}/api/config`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ experimental: { threads_modes: on, threads_one_matter: on, threads_reply_tag: on } }) })
  if (!res.ok) throw new Error(`config ${res.status}`)
}

test.beforeAll(async () => {
  ;({ fixtureRoot } = await discoverBrowserFixture(TEST_PORT))
  await fs.mkdir(SHOT_DIR, { recursive: true })
  await setModes(true)
})

test.afterAll(async () => { await setModes(false) })

test.afterEach(async () => {
  for (const id of [...litter].reverse()) await fetch(`${API}/api/tasks/${id}?force=true`, { method: 'DELETE' }).catch(() => undefined)
  litter.length = 0
})

async function api<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${await res.text()}`)
  return (res.status === 204 ? undefined : await res.json()) as T
}

interface ThreadRow { id: string; title: string; state: string; messages: Array<{ text: string; via?: string }> }
const threadsOf = async (taskId: string): Promise<ThreadRow[]> => (await api<{ threads: ThreadRow[] }>('GET', `/api/v1/tasks/${taskId}/threads`)).threads
const taskOf = async (taskId: string) => (await api<{ task: { threads_on?: boolean; threads_only?: boolean } }>('GET', `/api/tasks/${taskId}`)).task

/**
 * Holds this page's `session:send` frames on its socket until the returned release sends them, and
 * says how many it holds: while held, nothing of the send has reached Walnut, so nothing Walnut does
 * with it (an answer, a filing) can be what the page shows.
 */
async function holdSends(page: Page): Promise<{ held: () => Promise<number>; release: () => Promise<void> }> {
  type Hold = { on: boolean; frames: Array<() => void> }
  await page.evaluate(() => {
    const w = window as unknown as { __sendHold?: Hold }
    if (!w.__sendHold) {
      const hold: Hold = { on: false, frames: [] }
      w.__sendHold = hold
      const send = WebSocket.prototype.send
      WebSocket.prototype.send = function (this: WebSocket, data: string | ArrayBufferLike | Blob | ArrayBufferView) {
        if (hold.on && typeof data === 'string' && data.includes('"method":"session:send"')) { hold.frames.push(() => send.call(this, data)); return }
        send.call(this, data)
      }
    }
    w.__sendHold.on = true
  })
  return {
    held: () => page.evaluate(() => (window as unknown as { __sendHold: Hold }).__sendHold.frames.length),
    release: () => page.evaluate(() => {
      const hold = (window as unknown as { __sendHold: Hold }).__sendHold
      hold.on = false
      for (const go of hold.frames.splice(0)) go()
    }),
  }
}

async function openHome(page: Page): Promise<void> {
  await page.setContent(`<a href="${API}/">Open Walnut</a>`)
  await page.getByRole('link', { name: 'Open Walnut', exact: true }).click()
  await page.waitForLoadState('load') // the dev server holds load until the console's modules are in
  await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 90_000 })
}

async function quickStart(page: Page, composer: Locator, prompt: string): Promise<{ taskId: string; sessionId: string }> {
  const response = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/sessions/quick-start')
  await composer.fill(prompt)
  await composer.press('Enter')
  const res = await response
  expect(res.status()).toBe(200)
  const out = (await res.json()) as { taskId: string; sessionId: string }
  litter.push(out.taskId)
  return out
}

/** The + menu's Threads flyout, opened (the + menu first). */
async function threadsFlyout(page: Page, panel: Locator): Promise<Locator> {
  const flyout = page.getByRole('menu', { name: 'Threads' })
  if (await flyout.isVisible().catch(() => false)) return flyout
  const menu = panel.locator('.session-panel-input .chat-plus-group > .chat-plus-menu')
  if (!(await menu.isVisible().catch(() => false))) await panel.locator('.session-panel-input .chat-plus-btn').first().click()
  await menu.getByTestId('plus-choice-threads').click()
  await expect(flyout).toBeVisible()
  return flyout
}

test('Threads off, on and threads only from the + menu', async ({ page }) => {
  test.setTimeout(480_000)
  const engine = test.info().project.name
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  const pageErrors: string[] = []
  page.on('pageerror', (e) => pageErrors.push(e.message))
  // Every frame the page sends over its sockets, as text (step 4 reads its "ok" send).
  const sent: string[] = []
  page.on('websocket', (ws) => ws.on('framesent', (f) => { if (typeof f.payload === 'string') sent.push(f.payload) }))
  await isolateUiPrefs(page)
  await presetPanelView(page, { section: 'all', project: '' })
  await openHome(page)

  await openDraftOnCwd(page, `${fixtureRoot}/projects/walnut`, { engine: 'Claude' })
  const { taskId, sessionId } = await quickStart(page, draftComposer(page), 'snapshot-clean-turn:Trip planner ready')
  const panel = page.locator(`${REAL_PANEL}[data-session-id="${sessionId}"]`)
  await expect(panel.getByText('Trip planner ready', { exact: true }).first()).toBeVisible({ timeout: 60_000 })
  await api('PATCH', `/api/tasks/${taskId}`, { title: `${engine}-trip ${stamp}`, threads_on: false })

  // ── 1. The row says Off; its flyout offers the three, Off picked ──
  await panel.locator('.session-panel-input .chat-plus-btn').first().click()
  const row = panel.getByTestId('plus-choice-threads')
  await expect(row).toBeVisible()
  await expect(row).toContainText('Threads')
  await expect(row.locator('.chat-plus-menu-control-value')).toHaveText('Off')
  let flyout = await threadsFlyout(page, panel)
  const option = (name: string) => flyout.getByRole('menuitemradio', { name: new RegExp(`^${name}`) })
  await expect(option('Off')).toHaveAttribute('aria-checked', 'true')
  await expect(option('On')).toHaveAttribute('aria-checked', 'false')
  await expect(option('Threads only')).toContainText('Experimental')
  // The picked one is the shared Picked row: no check mark.
  await expect(flyout.locator('svg')).toHaveCount(0)
  await page.screenshot({ path: `${SHOT_DIR}/${engine}-1-flyout.png` })
  // Every word of its lines shows: they wrap, never cut.
  const cut = await flyout.locator('.chat-plus-choice-text, .chat-plus-choice-text *').evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent))
  expect(cut, 'nothing cut in the flyout').toEqual([])

  // ── 2. On: the chip and the Threads view, the flyout still open ──
  await option('On').click()
  await expect.poll(async () => (await taskOf(taskId)).threads_on).toBe(true)
  await expect(panel.getByTestId('session-threads-chip')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByTestId('session-threads-pane')).toBeVisible()
  await expect(flyout).toBeVisible()
  await expect(option('On')).toHaveAttribute('aria-checked', 'true')

  // ── 3. Threads only: the page is its threads ──
  await option('Threads only').click()
  await expect.poll(async () => (await taskOf(taskId)).threads_only).toBe(true)
  const view = panel.getByTestId('threads-only-view')
  await expect(view).toBeVisible({ timeout: 15_000 })
  await expect(panel.getByTestId('session-threads-chip')).toHaveCount(0)
  await expect(page.getByTestId('session-threads-pane')).toHaveCount(0)
  await expect(panel.locator('.session-panel-body')).toBeHidden()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  const composer = mainComposer(panel)
  await expect(composer).toHaveAttribute('placeholder', 'Filed by subject')
  await expect(view.getByTestId('org-threads-empty')).toBeVisible()
  await page.screenshot({ path: `${SHOT_DIR}/${engine}-3-only-empty.png` })

  // His message is a card at once, first in Pending triage (2026-12-01, the user: "it shoud
  // immediately shwo up", "put it first in pending triage not in working"). The turn holds 8 s, so the
  // thread it opened waits there to be placed.
  await composer.fill('snapshot-long-turn:8000:Book a rental car with a child seat')
  // "At once" is the path, not a span of wall clock: the send is held on the page's socket, so
  // Walnut has not got his words, and every timer the page arms for over a second waits ten minutes,
  // so a card that waited on Walnut's answer, its filing, or a delay never shows, and the test fails
  // on its own timeout.
  const sends = await holdSends(page)
  const unstretch = await stretchTimersOver(page, 1_000)
  await composer.press('Enter')
  const triage = view.locator('[data-testid="org-thread-group"][data-group="triage"]')
  await expect(triage.getByTestId('threads-only-pending'), 'shown at once, before Walnut got it').toContainText('Book a rental car with a child seat', { timeout: 0 })
  expect(await sends.held(), 'his send was still on the page when the card showed').toBe(1)
  await page.screenshot({ path: `${SHOT_DIR}/${engine}-3a-pending.png` })
  await unstretch()
  await sends.release()
  await expect.poll(async () => (await threadsOf(taskId)).length, { timeout: 20_000 }).toBe(1)
  const [thread] = await threadsOf(taskId)
  // His message is chat until the agent tracks it (src/core/org/thread-chat-first.ts): a write of the
  // session's makes it a card, else the turn end, with no line naming it, removes it as chat.
  await api('PATCH', `/api/v1/tasks/${taskId}/threads/${thread.id}`, { description: 'He wants a rental car with a child seat for the trip.' }, { 'x-walnut-caller-sid': sessionId })
  const cardOf = (id: string) => view.locator(`.org-thread[data-thread-id="${id}"]:not([data-copy])`)
  // The Threads view itself, one column: no list of rows beside an open card.
  await expect(view.getByTestId('org-threads')).toBeVisible()
  await expect(view.locator('[data-thread-row]')).toHaveCount(0)
  // Filed: the thread goes into Pending triage, folded to one line with its count like In progress
  // (2026-12-02, the user: "this need ot auto collpes also"); nothing opens by itself.
  const triageHead = triage.getByTestId('org-thread-group-head')
  await expect(triageHead).toContainText('Pending triage', { timeout: 15_000 })
  await expect(triageHead).toHaveAttribute('aria-expanded', 'false')
  await expect(triage.getByTestId('org-thread-group-count')).toHaveText('1')
  await expect(triage.getByTestId('threads-only-pending')).toHaveCount(0)
  await expect(triage.locator('.org-thread[data-thread-id]')).toHaveCount(0)
  // Opened, its card reads that group's word.
  await triageHead.click()
  await expect(triageHead).toHaveAttribute('aria-expanded', 'true')
  await expect(triage.locator(`.org-thread[data-thread-id="${thread.id}"]`)).toBeVisible()
  await expect(cardOf(thread.id).getByTestId('org-thread-state')).toHaveText('Pending triage')
  await expect(page.locator('.threads-only-bubble')).toHaveCount(0, { timeout: 5_000 })
  // Under the see-through header, never behind it.
  const headBox = await panel.locator('.session-panel-header').first().boundingBox()
  expect((await cardOf(thread.id).boundingBox())!.y).toBeGreaterThanOrEqual((headBox?.y ?? 0) + (headBox?.height ?? 0) - 1)
  // Placed (the turn ended): it leaves Pending triage for its group, and In progress stays folded.
  await expect(triage).toHaveCount(0, { timeout: 20_000 })
  const fold = view.getByTestId('org-threads-hidden')
  await expect(fold).toHaveAttribute('aria-expanded', 'false')
  await page.screenshot({ path: `${SHOT_DIR}/${engine}-3b-placed.png` })

  // A second message the agent joins to the first: its record stays in Pending triage a minute,
  // saying where it went, and In progress stays folded (2026-12-01, the user: "show it in the triagte
  // place and show it for like 1 min, and show it has been merged to xxx without open the in progress").
  // His words open a thread of their own however soon they follow the first: only the agent joins them.
  await composer.fill('snapshot-long-turn:3000:Also a booster seat for the little one')
  await composer.press('Enter')
  await expect.poll(async () => (await threadsOf(taskId)).length, { timeout: 20_000 }).toBe(2)
  const second = (await threadsOf(taskId)).find((t) => t.id !== thread.id)!
  await expect(triage.locator(`.org-thread[data-thread-id="${second.id}"]`)).toBeVisible({ timeout: 15_000 })
  await api('PATCH', `/api/v1/tasks/${taskId}/threads/${second.id}`, { merge_into: thread.id }, { 'x-walnut-caller-sid': sessionId })
  const merged = triage.locator(`.org-thread[data-thread-id="${second.id}"]`)
  await expect(merged.getByTestId('org-thread-merged-into')).toHaveText(thread.title, { timeout: 15_000 })
  await expect(fold).toHaveAttribute('aria-expanded', 'false')
  await page.screenshot({ path: `${SHOT_DIR}/${engine}-3c-merged.png` })
  await expect(triage).toHaveCount(0, { timeout: 80_000 })

  // Each fold opens alone, and Threads only keeps it for this task across a reload (2026-12-01, the
  // user: "they should be independt, also the same status shoudl be remmebeded next time I open same layout").
  await fold.click()
  await expect(fold).toHaveAttribute('aria-expanded', 'true')
  const closedFold = view.getByTestId('org-threads-closed')
  await expect(closedFold).toHaveAttribute('aria-expanded', 'false')
  await openHome(page)
  await expect(view.getByTestId('org-threads-hidden')).toHaveAttribute('aria-expanded', 'true', { timeout: 30_000 })
  await expect(view.getByTestId('org-threads-closed')).toHaveAttribute('aria-expanded', 'false')
  // Closed opens on its own too, In progress as he left it; closing In progress leaves Closed open.
  await view.getByTestId('org-threads-closed').click()
  await expect(view.getByTestId('org-threads-closed')).toHaveAttribute('aria-expanded', 'true')
  await expect(view.getByTestId('org-threads-hidden')).toHaveAttribute('aria-expanded', 'true')
  await view.getByTestId('org-threads-hidden').click()
  await expect(view.getByTestId('org-threads-hidden')).toHaveAttribute('aria-expanded', 'false')
  await expect(view.getByTestId('org-threads-closed')).toHaveAttribute('aria-expanded', 'true')
  await openHome(page)
  await expect(view.getByTestId('org-threads-closed')).toHaveAttribute('aria-expanded', 'true', { timeout: 30_000 })
  await expect(view.getByTestId('org-threads-hidden')).toHaveAttribute('aria-expanded', 'false')
  await view.getByTestId('org-threads-closed').click()
  await expect(view.getByTestId('org-threads-closed')).toHaveAttribute('aria-expanded', 'false')

  // ── 4. The task writes it up as a decision: Needs you, the summary; "ok" in the box stays plain ──
  await api('PATCH', `/api/v1/tasks/${taskId}/threads/${thread.id}`,
    { title: 'Rental car', reply: 'Two cars with a child seat are free that week: a compact at 41 a day or an SUV at 58 a day.', state: 'needs', user_kind: 'user_own', user_kind_why: 'He picks the car he pays for' },
    { 'x-walnut-caller-sid': sessionId })
  const card = cardOf(thread.id)
  await expect(card).toHaveAttribute('data-state', 'needs', { timeout: 15_000 })
  await expect(card.getByTestId('org-thread-title')).toHaveText('Rental car')
  await expect(card).toContainText('compact at 41 a day')
  // Its card spans the column (one column, the panel's gutter).
  const viewBox0 = (await view.boundingBox())!
  expect((await card.boundingBox())!.width).toBeGreaterThan(viewBox0.width * 0.8)
  await page.screenshot({ path: `${SHOT_DIR}/${engine}-4-decision.png` })
  await composer.fill('ok')
  await composer.press('Enter')
  const okRow = async () => (await threadsOf(taskId)).flatMap((t) => t.messages).find((m) => m.text === 'ok')
  await expect.poll(async () => (await okRow())?.via, { timeout: 20_000 }).toBe('chat')
  const okSends = sent.filter((f) => f.includes('session:send') && f.includes('"message":"ok"'))
  expect(okSends.length, 'the "ok" went over the socket').toBeGreaterThan(0)
  for (const f of okSends) expect(f, 'the box named no thread').not.toContain('"threadId"')
  // His "ok" is chat, on no card, till the task takes it: it moves the thread on, as its own line does.
  await api('PATCH', `/api/v1/tasks/${taskId}/threads/${thread.id}`, { state: 'working', latest: 'Booking the compact' }, { 'x-walnut-caller-sid': sessionId })
  await expect(view.getByTestId('org-threads-hidden')).toBeVisible({ timeout: 15_000 })

  // ── 5. Show chat beside it, then hide it ──
  const showRow = await openKebabGroup(await openSessionKebab(panel), 'session-kebab-open')
  await showRow.getByTestId('session-menu-show-chat').click()
  await expect(panel.locator('.session-panel-body')).toBeVisible()
  await expect(view).toBeVisible()
  // The chat's record: after the reloads above it opens on its latest turn, his "ok".
  await expect(panel.locator('.session-panel-body').getByText('Hello! I processed your message: ok').first()).toBeVisible()
  // Side by side: the threads on the left, the chat's record on the right, the box under both.
  const viewBox = (await view.boundingBox())!
  const chatBox = (await panel.locator('.session-panel-body').boundingBox())!
  expect(chatBox.x).toBeGreaterThanOrEqual(viewBox.x + viewBox.width - 2)
  await page.screenshot({ path: `${SHOT_DIR}/${engine}-5-show-chat.png` })
  const hideRow = await openKebabGroup(await openSessionKebab(panel), 'session-kebab-open')
  await expect(hideRow.getByTestId('session-menu-show-chat')).toHaveText(/Hide chat/)
  await hideRow.getByTestId('session-menu-show-chat').click()
  await expect(panel.locator('.session-panel-body')).toBeHidden()
  await closeSessionKebab(panel).catch(() => undefined)

  // ── 6. Narrow: the same one column of cards, nothing wider than the column ──
  await page.setViewportSize({ width: 480, height: 900 })
  await expect(view).toHaveClass(/is-narrow/, { timeout: 10_000 })
  // The task took his "ok", so it is the agent's move again: In progress, folded as he left it.
  await expect(fold).toHaveAttribute('aria-expanded', 'false')
  await fold.click()
  await expect(cardOf(thread.id)).toBeVisible()
  // Still on its way: Follow up only, never Acknowledge (2026-12-01, the user: "it is already wip").
  await expect(cardOf(thread.id).getByTestId('org-thread-ack')).toHaveCount(0)
  await expect(view.locator('[data-thread-row]')).toHaveCount(0)
  const wide = await view.evaluate((el) => el.scrollWidth > el.clientWidth + 1)
  expect(wide, 'no sideways scroll in the narrow column').toBe(false)
  await page.screenshot({ path: `${SHOT_DIR}/${engine}-6-narrow.png` })
  await fold.click()
  await page.setViewportSize({ width: 1440, height: 900 })

  // ── 7. Off: the chat is back, Threads only cleared ──
  flyout = await threadsFlyout(page, panel)
  await option('Off').click()
  await expect.poll(async () => { const t = await taskOf(taskId); return [t.threads_on ?? null, t.threads_only ?? null] }).toEqual([false, null])
  await expect(view).toHaveCount(0, { timeout: 15_000 })
  await expect(panel.locator('.session-panel-body')).toBeVisible()
  await expect((await fetch(`${API}/api/v1/tasks/${taskId}/threads`)).status).toBe(409)
  await page.screenshot({ path: `${SHOT_DIR}/${engine}-7-off.png` })
  expect(pageErrors).toEqual([])
})

/*
 * Where Pending triage stands (2026-12-03, the user: "should be after the need before inprogress"):
 * under the cards that need him, above In progress, his just-sent message in view there.
 */
test('Threads only: Pending triage stands after Needs you and before In progress', async ({ page }) => {
  test.setTimeout(300_000)
  const engine = test.info().project.name
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  const pageErrors: string[] = []
  page.on('pageerror', (e) => pageErrors.push(e.message))
  await isolateUiPrefs(page)
  await presetPanelView(page, { section: 'all', project: '' })
  await openHome(page)
  await openDraftOnCwd(page, `${fixtureRoot}/projects/walnut`, { engine: 'Claude' })
  const { taskId, sessionId } = await quickStart(page, draftComposer(page), 'snapshot-clean-turn:Garden plan ready')
  const panel = page.locator(`${REAL_PANEL}[data-session-id="${sessionId}"]`)
  await expect(panel.getByText('Garden plan ready', { exact: true }).first()).toBeVisible({ timeout: 60_000 })
  await api('PATCH', `/api/tasks/${taskId}`, { title: `${engine}-garden ${stamp}`, threads_on: true, threads_only: true })
  // Its own threads: a decision for him, and one the agent is on.
  const sid = { 'x-walnut-caller-sid': sessionId }
  const why = { user_kind: 'user_own', user_kind_why: 'The spec plays a decision only the user makes.', separate_reason: 'Each card here is its own subject.' }
  const needs = (await api<{ thread: { id: string } }>('POST', `/api/v1/tasks/${taskId}/threads/open`, { title: `Plant the pears or the plums? ${stamp}`, text: 'Both fit the bed; the pears fruit a year later.', options: choiceOptions('Plant the pears', 'Plant the plums'), state: 'needs', from: 'node', ...why }, sid)).thread.id
  const working = (await api<{ thread: { id: string } }>('POST', `/api/v1/tasks/${taskId}/threads/open`, { title: `Order the netting ${stamp}`, text: 'Comparing two sellers now.', reply: 'Comparing two sellers now.', state: 'answered', from: 'node', separate_reason: why.separate_reason }, sid)).thread.id
  await api('PATCH', `/api/v1/tasks/${taskId}/threads/${working}`, { state: 'working' }, sid)
  const view = panel.getByTestId('threads-only-view')
  await expect(view).toBeVisible({ timeout: 15_000 })
  await expect(view.locator(`.org-thread[data-thread-id="${needs}"]`)).toBeVisible({ timeout: 15_000 })
  const hidden = view.getByTestId('org-threads-hidden')
  await expect(hidden).toBeVisible()
  // Top to bottom: the cards for him, Pending triage (his message), In progress.
  const order = async () => view.evaluate((root, ids) => {
    const top = (el: Element | null) => (el ? el.getBoundingClientRect().top : null)
    return {
      needs: top(root.querySelector(`.org-thread[data-thread-id="${ids.needs}"]:not([data-copy])`)),
      triage: top(root.querySelector('[data-testid="org-thread-group"][data-group="triage"]')),
      hidden: top(root.querySelector('[data-testid="org-threads-hidden"]')),
    }
  }, { needs })
  const composer = mainComposer(panel)
  await composer.fill('snapshot-long-turn:8000:Water the seedlings twice a day')
  await composer.press('Enter')
  const triage = view.locator('[data-testid="org-thread-group"][data-group="triage"]')
  const pendingCard = triage.getByTestId('threads-only-pending')
  await expect(pendingCard).toBeVisible({ timeout: 1_500 })
  await expect(pendingCard).toBeInViewport()
  let at = await order()
  expect(at.needs!, 'Needs you above Pending triage').toBeLessThan(at.triage!)
  expect(at.triage!, 'Pending triage above In progress').toBeLessThan(at.hidden!)
  await page.screenshot({ path: `${SHOT_DIR}/${engine}-8-order-pending.png` })
  // Filed: its folded line stands in the same place.
  await expect(triage.getByTestId('org-thread-group-head')).toContainText('Pending triage', { timeout: 15_000 })
  at = await order()
  expect(at.needs!).toBeLessThan(at.triage!)
  expect(at.triage!).toBeLessThan(at.hidden!)
  // The working thread stays in In progress, folded.
  await expect(hidden).toHaveAttribute('aria-expanded', 'false')
  await expect(view.locator(`.org-thread[data-thread-id="${working}"]`)).toHaveCount(0)
  await page.screenshot({ path: `${SHOT_DIR}/${engine}-8-order-filed.png` })
  expect(pageErrors).toEqual([])
})

/*
 * His words are always somewhere in Threads only until the turn that answers them ends (2026-12-23): on
 * the page's own card until Walnut has them, a view closed and opened again included, then on Walnut's
 * held thread in Pending triage (src/core/org/thread-chat-first.ts). A turn that ends with no thread
 * taking them leaves them chat: their card says so, and goes once its Show chat has shown him the answer.
 */
test('Threads only: his words stay in Pending triage until a thread takes them or their turn ends as chat; Show chat then has the answer', async ({ page }) => {
  test.setTimeout(300_000)
  const engine = test.info().project.name
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  const pageErrors: string[] = []
  page.on('pageerror', (e) => pageErrors.push(e.message))
  await isolateUiPrefs(page)
  await presetPanelView(page, { section: 'all', project: '' })
  await openHome(page)
  await openDraftOnCwd(page, `${fixtureRoot}/projects/walnut`, { engine: 'Claude' })
  const { taskId, sessionId } = await quickStart(page, draftComposer(page), 'snapshot-clean-turn:Greenhouse plan ready')
  const panel = page.locator(`${REAL_PANEL}[data-session-id="${sessionId}"]`)
  await expect(panel.getByText('Greenhouse plan ready', { exact: true }).first()).toBeVisible({ timeout: 60_000 })
  await api('PATCH', `/api/tasks/${taskId}`, { title: `${engine}-greenhouse ${stamp}`, threads_on: true, threads_only: true })
  const view = panel.getByTestId('threads-only-view')
  await expect(view).toBeVisible({ timeout: 15_000 })

  // Sent, but not at Walnut yet: the page's own card, still there after the view was closed and opened again.
  const ended = `${fixtureRoot}/threads-only-ended-${stamp}`
  const words = `Stake the tomatoes ${stamp}`
  const sends = await holdSends(page)
  const composer = mainComposer(panel)
  await composer.fill(`snapshot-long-turn:240000:${words} until:${ended}`)
  await composer.press('Enter')
  const triage = view.locator('[data-testid="org-thread-group"][data-group="triage"]')
  const pending = triage.getByTestId('threads-only-pending')
  await expect(pending).toContainText(words)
  expect(await sends.held(), 'Walnut has not got it').toBe(1)
  await api('PATCH', `/api/tasks/${taskId}`, { threads_only: false })
  await expect(view).toHaveCount(0, { timeout: 15_000 })
  await api('PATCH', `/api/tasks/${taskId}`, { threads_only: true })
  await expect(view).toBeVisible({ timeout: 15_000 })
  await expect(pending, 'one card of it, not two').toHaveCount(1)
  await expect(pending).toContainText(words)
  await page.screenshot({ path: `${SHOT_DIR}/${engine}-10-pending-reopened.png` })

  // Walnut has it: its held thread takes the card's place, for as long as the turn runs.
  await sends.release()
  await expect.poll(async () => (await threadsOf(taskId)).filter((t) => t.messages[0]?.text.includes(words)).length, { timeout: 30_000 }).toBe(1)
  await expect(pending).toHaveCount(0, { timeout: 15_000 })
  await expect(triage.getByTestId('org-thread-group-count')).toHaveText('1')
  const head = triage.getByTestId('org-thread-group-head')
  if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click()
  await expect(triage.locator('.org-thread[data-thread-id]')).toContainText(words)
  await page.screenshot({ path: `${SHOT_DIR}/${engine}-11-held.png` })

  // The turn ends with no line: chat. Its card says where the answer is, and its press shows the chat.
  await fs.writeFile(ended, '')
  await expect(pending).toContainText('Answered in the chat', { timeout: 60_000 })
  await expect(pending).toContainText(words)
  expect(await threadsOf(taskId)).toEqual([])
  await page.screenshot({ path: `${SHOT_DIR}/${engine}-12-ended-as-chat.png` })
  await pending.getByTestId('threads-only-pending-show-chat').click()
  const chat = panel.locator('.session-panel-body')
  await expect(chat.getByText(words).first()).toBeVisible({ timeout: 15_000 })
  await expect(chat.getByText(/Long turn \d+ ran to completion\./).last()).toBeVisible()
  await expect(pending, 'he has the chat before him').toHaveCount(0)
  await page.screenshot({ path: `${SHOT_DIR}/${engine}-13-show-chat.png` })
  expect(pageErrors).toEqual([])
})

/*
 * With every group folding (experiment threads_fold_by_state; web/src/components/org/thread-group-folds.ts):
 * the list is grouped by state as on the Org page (thread-list-place.ts), and Pending triage is the last group, folded. A message he sends opens it for this visit, his card in
 * view at once (his rule of 2026-12-01: what he types shows up immediately), and his kept choice of
 * the fold is not written: the next visit starts folded.
 */
test('Threads only with every group folding: Pending triage last, a send opens it for the visit', async ({ page }) => {
  test.setTimeout(300_000)
  const engine = test.info().project.name
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  const pageErrors: string[] = []
  page.on('pageerror', (e) => pageErrors.push(e.message))
  await isolateUiPrefs(page)
  await pinPageFlags(page, ['threads_fold_by_state'])
  await presetPanelView(page, { section: 'all', project: '' })
  await openHome(page)
  await openDraftOnCwd(page, `${fixtureRoot}/projects/walnut`, { engine: 'Claude' })
  const { taskId, sessionId } = await quickStart(page, draftComposer(page), 'snapshot-clean-turn:Herb plan ready')
  const panel = page.locator(`${REAL_PANEL}[data-session-id="${sessionId}"]`)
  await expect(panel.getByText('Herb plan ready', { exact: true }).first()).toBeVisible({ timeout: 60_000 })
  await api('PATCH', `/api/tasks/${taskId}`, { title: `${engine}-herbs ${stamp}`, threads_on: true, threads_only: true })
  const sid = { 'x-walnut-caller-sid': sessionId }
  const why = { user_kind: 'user_own', user_kind_why: 'The spec plays a decision only the user makes.', separate_reason: 'Each card here is its own subject.' }
  const needs = (await api<{ thread: { id: string } }>('POST', `/api/v1/tasks/${taskId}/threads/open`, { title: `Basil or mint by the door? ${stamp}`, text: 'Both like the sun there.', options: choiceOptions('Plant the basil', 'Plant the mint'), state: 'needs', from: 'node', ...why }, sid)).thread.id
  const working = (await api<{ thread: { id: string } }>('POST', `/api/v1/tasks/${taskId}/threads/open`, { title: `Order thyme plugs ${stamp}`, text: 'Comparing two nurseries.', reply: 'Comparing two nurseries.', state: 'answered', from: 'node', separate_reason: why.separate_reason }, sid)).thread.id
  await api('PATCH', `/api/v1/tasks/${taskId}/threads/${working}`, { state: 'working' }, sid)
  const view = panel.getByTestId('threads-only-view')
  await expect(view.locator(`.org-thread[data-thread-id="${needs}"]`)).toBeVisible({ timeout: 15_000 })
  // Grouped by state as on the Org page (thread-list-place.ts): the working thread in Working, folded.
  const workingGroup = view.locator('[data-testid="org-thread-group"][data-group="working"]')
  await expect(workingGroup).toHaveAttribute('data-open', 'false')
  const triage = view.locator('[data-testid="org-thread-group"][data-group="triage"]')
  await expect(triage).toHaveCount(0)
  const composer = mainComposer(panel)
  await composer.fill('snapshot-long-turn:8000:Pinch out the basil tips')
  await composer.press('Enter')
  // His message: in Pending triage, opened for this visit, in view at once.
  const pendingCard = triage.getByTestId('threads-only-pending')
  await expect(pendingCard).toBeVisible({ timeout: 1_500 })
  await expect(pendingCard).toBeInViewport()
  const head = triage.getByTestId('org-thread-group-head')
  await expect(head).toHaveAttribute('aria-expanded', 'true')
  await expect(triage.getByTestId('org-thread-group-count')).toHaveText('1')
  // Last: below his open cards and below Working.
  const tops = await view.evaluate((root, id) => {
    const top = (el: Element | null) => (el ? el.getBoundingClientRect().top : null)
    return { needs: top(root.querySelector(`.org-thread[data-thread-id="${id}"]:not([data-copy])`)), working: top(root.querySelector('[data-testid="org-thread-group"][data-group="working"]')), triage: top(root.querySelector('[data-testid="org-thread-group"][data-group="triage"]')) }
  }, needs)
  expect(tops.needs!).toBeLessThan(tops.working!)
  expect(tops.working!).toBeLessThan(tops.triage!)
  await page.screenshot({ path: `${SHOT_DIR}/${engine}-9-folds-on-pending.png` })
  // His message is chat until the task takes it: the thread it opens from the chat holds his words, and Pending triage is empty again.
  const filed = (await api<{ thread: { id: string } }>('POST', `/api/v1/tasks/${taskId}/threads/open`, { from: 'chat', title: `Pinching the basil ${stamp}`, tldr: 'Checking when to pinch.', description: 'When to pinch out the basil tips.', separate_reason: why.separate_reason }, sid)).thread.id
  expect((await threadsOf(taskId)).find((t) => t.id === filed)!.messages.some((m) => m.text.includes('Pinch out the basil tips'))).toBe(true)
  await expect(triage).toHaveCount(0, { timeout: 15_000 })
  await expect(workingGroup.getByTestId('org-thread-group-count')).toHaveText('2')
  await workingGroup.getByTestId('org-thread-group-head').click()
  await expect(workingGroup.getByText(`Pinching the basil ${stamp}`)).toBeVisible()
  // The visit opened it; his kept choice of the fold was not written.
  const keptFolds = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('open-walnut-view:threads-only.folds')).map((k) => localStorage.getItem(k) ?? ''))
  for (const v of keptFolds) expect(v).not.toContain('triage')
  await page.screenshot({ path: `${SHOT_DIR}/${engine}-9-folds-on-filed.png` })
  expect(pageErrors).toEqual([])
})

/*
 * A lead too (2026-11-30, the design he agreed: "leader 也能关"): its chat's + menu on the Org page
 * offers the same three. Threads only puts its threads in place of its chat and takes the Threads
 * tab out of the side bar; Off takes them away (the routes answer threads_off); On brings the tab back.
 */
test('a lead: Threads only and Off from its chat on the Org page', async ({ page }) => {
  test.setTimeout(300_000)
  const engine = test.info().project.name
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  const project = `Garden ${engine} ${stamp}`
  const pageErrors: string[] = []
  page.on('pageerror', (e) => pageErrors.push(e.message))
  // A project with two teams gets a lead (org_contact).
  for (const title of [`Dig the beds ${stamp}`, `Fix the hose ${stamp}`]) litter.push((await api<{ task: { id: string } }>('POST', '/api/tasks', { title, project, source: 'local' })).task.id)
  const leadId = (await api<{ task: { id: string } }>('POST', '/api/v1/org/contact', { to: project })).task.id
  litter.push(leadId)
  await api('POST', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: leadId })
  let leadSid = ''
  await expect.poll(async () => (leadSid = ((await api<{ task: { session_id?: string } }>('GET', `/api/tasks/${leadId}`)).task.session_id ?? '')), { timeout: 90_000 }).not.toBe('')
  const opened = await api<{ thread: { id: string } }>('POST', `/api/v1/tasks/${leadId}/threads/open`, { title: `Mulch order ${stamp}`, text: 'Two bags of bark mulch for the new beds.', reply: 'Two bags of bark mulch for the new beds.', from: 'node', state: 'answered' }, { 'x-walnut-caller-sid': leadSid })

  await api('PUT', '/api/config', { experimental: { threads_modes: true, top_thread: true } })
  await isolateUiPrefs(page)
  await openHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="project:${project.trim().toLowerCase()}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(page.getByTestId('org-top-threads')).toBeVisible({ timeout: 20_000 })
  const panel = detail.locator(`.session-panel[data-session-id="${leadSid}"]`)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  await panel.locator('.session-panel-input .chat-plus-btn').first().click()
  await expect(panel.getByTestId('plus-choice-threads').locator('.chat-plus-menu-control-value')).toHaveText('On')
  const flyout = await threadsFlyout(page, panel)
  const option = (name: string) => flyout.getByRole('menuitemradio', { name: new RegExp(`^${name}`) })

  // Threads only: its threads in place of its chat, no Threads tab beside them.
  await option('Threads only').click()
  await expect.poll(async () => (await taskOf(leadId)).threads_only).toBe(true)
  const view = panel.getByTestId('threads-only-view')
  await expect(view).toBeVisible({ timeout: 15_000 })
  await expect(view.locator(`.org-thread[data-thread-id="${opened.thread.id}"]`)).toBeVisible({ timeout: 15_000 })
  await expect(page.getByTestId('org-top-threads')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(mainComposer(panel)).toHaveAttribute('placeholder', 'Filed by subject')
  await page.screenshot({ path: `${SHOT_DIR}/${engine}-lead-only.png` })

  // Off: the chat, no Threads anywhere on its page, and its thread routes say so.
  await (await threadsFlyout(page, panel)).getByRole('menuitemradio', { name: /^Off/ }).click()
  await expect.poll(async () => (await taskOf(leadId)).threads_on ?? null).toBe(false)
  await expect(view).toHaveCount(0, { timeout: 15_000 })
  await expect(panel.locator('.session-panel-body')).toBeVisible()
  await expect(page.getByTestId('org-top-threads')).toHaveCount(0)
  // Nor above its chat (the top thread line, experiment top_thread).
  await expect(panel.getByTestId('session-top')).toHaveCount(0)
  const refused = await fetch(`${API}/api/v1/tasks/${leadId}/threads`)
  expect(refused.status).toBe(409)
  expect(await refused.text()).toContain('threads_off')
  await page.screenshot({ path: `${SHOT_DIR}/${engine}-lead-off.png` })

  // On: the Threads tab is back.
  await (await threadsFlyout(page, panel)).getByRole('menuitemradio', { name: /^On/ }).click()
  await expect.poll(async () => (await taskOf(leadId)).threads_on ?? null).toBe(true)
  await expect(page.getByTestId('org-top-threads')).toBeVisible({ timeout: 15_000 })
  // Its threads read again (not the refused read of while they were off).
  await page.getByTestId('org-top-threads').click()
  await expect(page.getByTestId('org-rail').getByText(`Mulch order ${stamp}`).first()).toBeVisible({ timeout: 15_000 })
  await expect(page.getByTestId('org-rail').getByText('Threads could not be read')).toHaveCount(0)
  const leadSession = (await api<{ task: { session_id?: string } }>('GET', `/api/tasks/${leadId}`)).task.session_id
  await api('PUT', '/api/config', { experimental: { threads_modes: true, top_thread: false } })
  if (leadSession) await fetch(`${API}/api/v1/sessions/${leadSession}/terminate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ force: true }) }).catch(() => undefined)
  expect(pageErrors).toEqual([])
})
