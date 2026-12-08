/**
 * The Org page as a user meets it (web/src/pages/OrgPage.tsx): the sidebar's Org opens a page
 * of Main and the project leads, like a chat app's channels.
 *   - Main is pinned; a project whose work waits on the user's answer comes first, red, with
 *     the question as its line and a count
 *   - a lead shows its own chat, then All tasks by the user's status (Needs you / Working /
 *     Waiting / Not started, each task with its status line) and its Board; the
 *     composer under the Board sends to the lead and the chat shows the answer
 *   - a waiting question's task name opens that task's session beside the page
 *   - search, a pick that survives a reload, live state, the keyboard, and the org chart
 *   - the rows hold still while the pointer is over the list, and re-sort once it leaves
 *   - another page and back (or a reload of /org) shows the same place: the pick, its sections'
 *     folds, the task beside it, the list's scroll
 *   - the org's name (the title) and the user's role on the chart are renamed in place and kept;
 *     the main agent reads as the CEO and the leads as VPs
 * The fixture is shared, so this file makes its own projects and removes what it made.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { endRunningTurn, startRunningTurn } from './status-section-helpers'
import { openSection, openTasksBy, showTasks, taskRow, taskSection, expectChatShown } from './org-view-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
// Both browser projects load this file at about the same moment: the pid keeps them apart.
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
/** A row of the Org list draws only its avatar, its name and a red dot (2026-11-22); its line, its
 *  state and its counts are in its hover (`title`), one line each. */
const hoverLine = (line: string) => new RegExp(`(^|\\n)${line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|\\n)`)
const ALPHA = `Org page alpha ${STAMP}`
const BETA = `Org page beta ${STAMP}`
const BOARD_TEXT = `Alpha board ${STAMP}`
const made: string[] = []
const ids = { lead: '', leadSid: '', ask: '', askSid: '', build: '', beta: '' }
let cwd = ''

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`
const row = (page: Page, project: string) => page.locator(`[data-testid="org-channel"][data-key="${rowKey(project)}"]`)

async function post<T>(request: APIRequestContext, url: string, data: unknown): Promise<T> {
  const res = await request.post(url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

async function createTask(request: APIRequestContext, title: string, project: string): Promise<string> {
  const { task } = await post<{ task: { id: string } }>(request, '/api/tasks', { title, project, source: 'local' })
  made.push(task.id)
  return task.id
}

async function startSession(request: APIRequestContext, taskId: string, message: string, mode?: string): Promise<string> {
  const { sessionId } = await post<{ sessionId: string }>(request, '/api/sessions/quick-start', { cwd, message, taskId, ...(mode ? { mode } : {}) })
  return sessionId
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

async function openOrg(page: Page): Promise<void> {
  await isolateUiPrefs(page)
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page).toHaveURL(/\/org(\?|$)/)
  await expect(page.getByTestId('org-page')).toBeVisible()
}

test.beforeAll(async ({ request }) => {
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  cwd = `${fixtureRoot}/projects/walnut`
  ids.ask = await createTask(request, `Alpha ask ${STAMP}`, ALPHA)
  ids.build = await createTask(request, `Alpha build ${STAMP}`, ALPHA)
  ids.beta = await createTask(request, `Beta solo ${STAMP}`, BETA)
  // Two teams: Main talks to a lead, made on first contact.
  const contact = await post<{ task: { id: string } }>(request, '/api/v1/org/contact', { to: ALPHA })
  ids.lead = contact.task.id
  made.push(ids.lead)
  ids.leadSid = await startSession(request, ids.lead, `Alpha lead ready ${STAMP}`)
  // Its first turn hands it back to the user (NEED_ACTION, the one status counts the phase); here
  // the lead waits on its team instead, so only the question needs the user.
  await expect.poll(async () => ((await (await request.get(`/api/tasks/${ids.lead}`)).json()).task?.phase ?? ''), { timeout: 60_000 })
    .not.toMatch(/^(TODO|IN_PROGRESS)$/)
  const parked = await request.patch(`/api/tasks/${ids.lead}`, { data: { phase: 'WAITING' } })
  expect(parked.ok(), await parked.text()).toBe(true)
  ids.askSid = await startSession(request, ids.ask, 'status-permission-test:AskUserQuestion', 'default')
  await expect.poll(async () => ((await (await request.get(`/api/sessions/${ids.askSid}`)).json()).session?.pendingPermission?.toolName ?? ''),
    { timeout: 90_000 }).toBe('AskUserQuestion')
  const board = await request.put(`/api/v1/tasks/${ids.lead}/board`, { data: { html: `<h1>Alpha</h1><p>${BOARD_TEXT}</p>` } })
  expect(board.ok(), await board.text()).toBe(true)
})

const turns: string[] = []

// The org's names are the whole fixture's: a test that renamed them and failed part way must
// not leave them for its retry or the specs after it (2026-12-08, CI: a failed rename left
// "Walnut Labs ..." behind, and the retry read it where it expected "Org").
test.afterEach(async ({ request }) => {
  await request.put('/api/v1/org/settings', { data: { name: '', founderTitle: '' } })
})

test.afterAll(async ({ request }) => {
  for (const sid of turns.splice(0)) await endRunningTurn(request, sid)
  for (const id of made) await removeTask(request, id)
})

test('the sidebar opens Main and the leads; a lead\'s red is its threads, its tasks\' asks are in its Tasks', async ({ page }) => {
  await openOrg(page)
  await expect(page.getByTestId('org-channel-main')).toBeVisible()
  // The CEO's and a VP's own row: a red dot for its threads, never its tasks' asks, and no dot (no
  // grey "0") with none (2026-11-03, the user: "the little red should be thread instead of need u";
  // 2026-11-22: "the number of red change to simpel red dot").
  const alpha = row(page, ALPHA)
  await expect(alpha).toHaveAttribute('title', hoverLine(`Asks you: Alpha ask ${STAMP}`), { timeout: 30_000 })
  await expect(alpha.getByTestId('org-channel-dot')).toHaveCount(0)
  // The row draws its name and nothing else.
  await expect(alpha).toHaveText(ALPHA)
  await expect(alpha).not.toHaveAttribute('data-state', 'alert')

  await alpha.click()
  await expect(alpha).toHaveAttribute('aria-selected', 'true')
  const detail = page.getByTestId('org-detail')
  await expect(detail.getByTestId('org-detail-title')).toHaveText(`${ALPHA} VP`)
  // No "N open" pill (2026-11-03, the user: "remove xx open not needed").
  await expect(detail.getByTestId('org-detail-counts')).not.toContainText(' open')
  // Its threads first ("0 threads"), then the one user status's words (src/core/user-status.ts):
  // the task nobody started is out of Waiting (2026-11-09) and no header count; the question is in
  // its Tasks, never a Needs you of the node.
  const counts = detail.getByTestId('org-detail-counts')
  await expect(counts.locator('> *').first()).toHaveAttribute('data-testid', 'org-pill-threads')
  // In the user's short words (2026-11-23: "5 threads", "51 tasks working"), no "for you".
  await expect(counts.getByTestId('org-pill-threads')).toHaveText('0 threads')
  await expect(counts).not.toContainText(/needs? you/i)
  // Working and waiting only (2026-11-23, design 4): the task nobody started is in its Tasks.
  await expect(counts.getByTestId('org-pill-notstarted')).toHaveCount(0)
  await expect(counts).not.toContainText(/waiting/i)
  // A VP opens on its Threads (2026-11-04); its tasks' asks are in Tasks.
  await expect(detail.getByTestId('org-top')).toHaveAttribute('data-view', 'threads')
  await showTasks(detail)
  const askRow = detail.locator(`[data-testid="org-alert"][data-task-id="${ids.ask}"]`)
  await expect(askRow.getByTestId('org-alert-link')).toHaveText(`Alpha ask ${STAMP}`)
  await expect(askRow.getByTestId('org-ask-summary')).toHaveText('Asks you a question')
  // A node shows its chat, always; All tasks and Board are the ways the side bar's Tasks draws its
  // work (2026-11-12: Status and Team became one list), and Board joins once the lead's board is known.
  await expectChatShown(detail)
  await detail.getByTestId('org-top-task').click()
  await expect.poll(() => detail.getByTestId('org-task-modes').getByRole('radio').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid'))), { timeout: 30_000 })
    .toEqual(['org-task-mode-all', 'org-task-mode-board'])
  await openTasksBy(detail, 'board')
  await detail.getByTestId('board-view-custom').click()
  await expect(detail.frameLocator('iframe').first().getByText(BOARD_TEXT)).toBeVisible({ timeout: 30_000 })

  // All tasks: the ask is a card under Needs you, the build nobody started a row under Not started.
  await openTasksBy(detail, 'all')
  await expect(taskSection(detail, 'needs').locator(`[data-testid="org-alert"][data-task-id="${ids.ask}"]`)).toContainText(`Alpha ask ${STAMP}`)
  await openSection(detail, 'notstarted')
  await expect(taskSection(detail, 'notstarted').getByTestId('org-task-section-head')).toContainText('Not started')
  await expect(taskRow(detail, ids.build, 'notstarted')).toContainText(`Alpha build ${STAMP}`, { timeout: 30_000 })

  // Main's own page lists every VP's work, each ask named for the VP it is under.
  await page.getByTestId('org-channel-main').click()
  await expect(detail.getByTestId('org-detail-title')).toHaveText('CEO')
  await openTasksBy(detail, 'all')
  const mainAsk = taskSection(detail, 'needs').locator(`[data-testid="org-alert"][data-task-id="${ids.ask}"]`)
  // The VP it is under rides on the card, never as a label on it (2026-11-20: no source words).
  await expect(mainAsk).toHaveAttribute('data-vp', `${ALPHA} VP`, { timeout: 30_000 })
  // Back to the VP from its row.
  await alpha.click()
  await expect(alpha).toHaveAttribute('aria-selected', 'true')
})

test('a lead\'s chat is in the page beside its Board, and its composer sends to it', async ({ page }) => {
  await openOrg(page)
  await row(page, ALPHA).click()
  const detail = page.getByTestId('org-detail')
  await expectChatShown(detail)
  const chat = detail.locator(`[data-testid="org-chat"] .session-panel[data-session-id="${ids.leadSid}"]`)
  // The panel's code and its session load on first open: slower on a loaded machine.
  await expect(chat).toBeVisible({ timeout: 30_000 })
  await expect(chat.getByText(`I processed your message: Alpha lead ready ${STAMP}`).first()).toBeVisible({ timeout: 60_000 })

  // The Board opens in the side bar; the chat stays beside it and takes the message.
  await openTasksBy(detail, 'board')
  const composer = chat.locator('.chat-input-textarea')
  await composer.fill(`status please ${STAMP}`)
  await composer.press('Enter')
  await expect(detail.getByTestId('org-rail-board')).toBeVisible()
  await expect(chat.getByText(`I processed your message: status please ${STAMP}`).first()).toBeVisible({ timeout: 60_000 })
})

test('the name of a task waiting on a question opens its session beside the page', async ({ page }) => {
  await openOrg(page)
  await row(page, ALPHA).click()
  await expect(page.getByTestId('org-detail-title')).toHaveText(`${ALPHA} VP`)
  // A lead opens on its Threads (2026-11-04); its tasks' asks are in Tasks.
  await showTasks(page)
  const alert = page.locator(`[data-testid="org-alert"][data-task-id="${ids.ask}"]`)
  await expect(alert).toHaveAttribute('data-kind', 'question')
  await alert.getByTestId('org-alert-link').click()
  // The user stays on the Org page (org-side-panel.spec.ts covers the panel itself).
  await expect(page).toHaveURL(/\/org\?/)
  await expect(page.getByTestId('org-side')).toHaveAttribute('data-session-id', ids.askSid, { timeout: 30_000 })
})

test('search, a pick that survives a reload, live state, the keyboard, and the org chart', async ({ page, request }) => {
  await openOrg(page)
  const search = page.getByTestId('org-search')
  await search.fill(`zz-none-${STAMP}`)
  await expect(page.getByTestId('org-no-match')).toBeVisible()
  await expect(page.getByTestId('org-channel-main')).toBeVisible()
  await search.fill(STAMP)
  await expect(page.getByTestId('org-channel')).toHaveCount(2)
  await search.fill('')

  // One task and no lead: the row is the VP its first chat makes, never the task itself (2026-11-25).
  const beta = row(page, BETA)
  await beta.click()
  await expect(page.getByTestId('org-detail-title')).toHaveText(`${BETA} VP`)
  await expect(page.getByTestId('org-chat-start')).toHaveAttribute('data-state', 'no-vp')
  await expect(page.getByTestId('org-start-failed')).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp(`node=${encodeURIComponent(rowKey(BETA)).replace(/%20/g, '(%20|\\+)')}`))
  await page.reload()
  await expect(row(page, BETA)).toHaveAttribute('aria-selected', 'true', { timeout: 30_000 })
  await expect(page.getByTestId('org-detail-title')).toHaveText(`${BETA} VP`)

  // Live: work that starts moving recolors the row without a reload. Working is a turn running
  // now (a task only marked In progress, with no session, waits).
  await expect(row(page, BETA)).toHaveAttribute('data-state', 'quiet')
  turns.push(await startRunningTurn(request, ids.beta))
  await expect(row(page, BETA)).toHaveAttribute('data-state', 'working', { timeout: 30_000 })
  await expect(row(page, BETA)).toHaveAttribute('title', hoverLine(`Working on: Beta solo ${STAMP}`))

  // Up and Down move the pick. The list re-sorts live (the other browser project shares the
  // fixture), so the row under Main is read before the key, and the focused row must be the pick.
  await page.getByTestId('org-channel-main').click()
  // Main opens on its chat, whose session statuses arrive after the click and may re-sort the
  // rows: read the row under Main once the order has held for a second.
  let below: string | null = null
  await expect.poll(async () => {
    const now = await page.getByTestId('org-channel').first().getAttribute('data-key')
    const steady = now === below
    below = now
    return steady
  }, { timeout: 30_000, intervals: [1_000] }).toBe(true)
  // Work that comes in now joins the bottom: the pointer rests on the list, which has held its
  // order since the reload drew it under the pointer before its rows arrived (2026-11-03: in a
  // full CI shard another spec's new project took the top here and Down picked it).
  const late = `Org page late ${STAMP}`
  const lateId = await createTask(request, `Late ${STAMP}`, late)
  const lateAsks = await request.patch(`/api/tasks/${lateId}`, { data: { phase: 'NEED_ACTION' } })
  expect(lateAsks.ok(), await lateAsks.text()).toBe(true)
  await expect(row(page, late)).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('org-channel').first()).toHaveAttribute('data-key', below!)
  await page.getByTestId('org-channel-main').press('ArrowDown')
  await expect(page.locator(`[data-testid="org-channel"][data-key="${below}"]`)).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('[data-testid="org-channel"]:focus')).toHaveAttribute('aria-selected', 'true')

  // The org chart is one click away; a VP card opens on a click, and its Open chat selects its project here.
  await page.getByTestId('org-open-chart').click()
  const card = page.locator(`[data-testid="org-chart-vp"][data-project="${ALPHA}"]`)
  await card.scrollIntoViewIfNeeded()
  await card.getByTestId('org-chart-vp-toggle').click()
  await expect(page.getByTestId('org-chart')).toBeVisible()
  await card.getByTestId('org-chart-vp-open').click()
  await expect(page.getByTestId('org-chart')).toHaveCount(0)
  await expect(row(page, ALPHA)).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByTestId('org-detail-title')).toHaveText(`${ALPHA} VP`)
})

test('the rows hold still under the pointer, and take their new order once it leaves', async ({ page, request }) => {
  // Two quiet projects: inside one state the newest work sorts first, so touching the lower
  // one's task would move it up while the user aims at a row.
  const one = `Org page gamma ${STAMP}`
  const two = `Org page delta ${STAMP}`
  const oneId = await createTask(request, `Gamma solo ${STAMP}`, one)
  const twoId = await createTask(request, `Delta solo ${STAMP}`, two)
  await openOrg(page)
  await expect(row(page, one)).toBeVisible({ timeout: 30_000 })
  await expect(row(page, two)).toBeVisible()
  const order = () => page.getByTestId('org-channel').evaluateAll((els) => els.map((e) => e.getAttribute('data-key')))
  const keys = await order()
  const [upper, lower, lowerId] = keys.indexOf(rowKey(one)) < keys.indexOf(rowKey(two)) ? [one, two, twoId] : [two, one, oneId]

  await row(page, upper).hover()
  const touched = await request.patch(`/api/tasks/${lowerId}`, { data: { title: `Touched ${STAMP}` } })
  expect(touched.ok(), await touched.text()).toBe(true)
  // The page has the change (the row's line names the new title) and still keeps its order.
  await expect(row(page, lower)).toHaveAttribute('title', new RegExp(`Touched ${STAMP}`), { timeout: 30_000 })
  const during = await order()
  expect(during.indexOf(rowKey(lower))).toBeGreaterThan(during.indexOf(rowKey(upper)))

  // Off the list, the new order shows.
  const view = page.viewportSize()!
  await page.mouse.move(view.width - 40, view.height / 2)
  await expect.poll(async () => {
    const now = await order()
    return now.indexOf(rowKey(lower)) < now.indexOf(rowKey(upper))
  }, { timeout: 15_000 }).toBe(true)
})

test('a task whose Board asks the user to choose needs them: its row, its line, the ask, and its name opens the task', async ({ page, request }) => {
  // No prompt in any session: only the task's status says it needs the user (src/core/user-status.ts).
  const project = `Org page choice ${STAMP}`
  const id = await createTask(request, `Renewal ${STAMP}`, project)
  const put = await request.put(`/api/v1/tasks/${id}/board`, {
    data: { html: `<h1>Renewal</h1><walnut-choice id="renew" title="Pick the renewal date ${STAMP}" options="may:In May,june:In June"></walnut-choice>` },
  })
  expect(put.ok(), await put.text()).toBe(true)
  // The choice gives the words; the task's phase says it asks the user (src/core/user-status.ts).
  const asked = await request.patch(`/api/tasks/${id}`, { data: { phase: 'NEED_ACTION' } })
  expect(asked.ok(), await asked.text()).toBe(true)
  await expect.poll(async () => ((await (await request.get(`/api/tasks/${id}`)).json()).task?.user_status?.source ?? ''), { timeout: 30_000 })
    .toBe('choice')

  await openOrg(page)
  await page.getByTestId('org-search').fill(project)
  const r = row(page, project)
  await expect(r).toHaveAttribute('data-state', 'alert', { timeout: 30_000 })
  // One red dot, its count in its label (a project with no VP: what it asks).
  await expect(r.getByTestId('org-channel-dot')).toHaveAttribute('aria-label', '1 Needs you')
  // The hover says what the user is asked, the task it is about first.
  // Led by what to do with it (2026-11-03): a Board choice is a decision.
  await expect(r).toHaveAttribute('title', new RegExp(`\\nRenewal ${STAMP}: Decide: \\S`))
  await r.click()
  await expect(page.getByTestId('org-detail-counts').getByTestId('org-pill-needs')).toHaveText('1 Needs you')
  // Listed on its own chat too: the chat does not show a Board's choice.
  await expectChatShown(page)
  await showTasks(page)
  const alert = page.getByTestId('org-alert').filter({ hasText: `Renewal ${STAMP}` })
  await expect(alert).toHaveAttribute('data-kind', 'needs')
  await expect(alert.getByTestId('org-alert-link')).toHaveText(`Renewal ${STAMP}`)
  await expect(alert.getByTestId('org-ask-summary')).toHaveText(`Pick the renewal date ${STAMP}`)
  await expect(alert.getByTestId('org-ask-category')).toHaveCount(0)
  // The task's name leads to the task, beside the page: the project has no VP yet, so the row's
  // Board is not the task's (2026-11-25: its one task is never the row's own node).
  await alert.getByTestId('org-alert-link').click()
  await expect(page.getByTestId('org-side')).toHaveAttribute('data-target', new RegExp(id))
  await expect(page.getByTestId('org-chat-start')).toHaveAttribute('data-state', 'no-vp')
})

async function letterFrom(request: APIRequestContext, taskId: string, subject: string): Promise<void> {
  const sid = await startSession(request, taskId, `${subject} ready`)
  const sent = await request.post('/api/v1/human-inbox', {
    headers: { 'x-walnut-caller-sid': sid },
    data: { subject, type: 'action_required', user_kind: 'user_own', user_kind_why: 'The spec plays a decision only the user makes', markdown: 'Pick one. Both choices were tested and cost the same; the work waits on this pick.', actions: [{ id: 'yes', label: 'Yes', description: 'Go ahead as asked' }] },
  })
  expect(sent.status(), await sent.text()).toBe(201)
  await expect.poll(async () => ((await (await request.get(`/api/tasks/${taskId}`)).json()).task?.user_status?.source ?? ''), { timeout: 60_000 })
    .toBe('letter')
}

test('a task waiting on a decision letter needs the user: its name opens the letter beside the page', async ({ page, request }) => {
  // A row with no VP yet, of one task or several: its tasks are not the row's own node, so a letter
  // opens beside the page (2026-11-25: the one task is never the row's node).
  const project = `Org page letter ${STAMP}`
  const id = await createTask(request, `Lease ${STAMP}`, project)
  await letterFrom(request, id, `Sign the lease ${STAMP}`)
  const other = `Org page letters ${STAMP}`
  const deposit = await createTask(request, `Deposit ${STAMP}`, other)
  await createTask(request, `Movers ${STAMP}`, other)
  await letterFrom(request, deposit, `Send the deposit ${STAMP}`)

  for (const [name, title, subject] of [[project, `Lease ${STAMP}`, `Sign the lease ${STAMP}`], [other, `Deposit ${STAMP}`, `Send the deposit ${STAMP}`]] as const) {
    await openOrg(page)
    await page.getByTestId('org-search').fill(name)
    const r = row(page, name)
    await expect(r).toHaveAttribute('data-state', 'alert', { timeout: 30_000 })
    await expect(r).toHaveAttribute('title', new RegExp(`\\n${title}: Decide: \\S`))
    await r.click()
    await expect(page.getByTestId('org-chat-start')).toHaveAttribute('data-state', 'no-vp')
    await showTasks(page)
    const alert = page.getByTestId('org-alert').filter({ hasText: title })
    await expect(alert.getByTestId('org-ask-summary')).toHaveText(subject)
    await alert.getByTestId('org-alert-link').click()
    const side = page.getByTestId('org-side')
    await expect(side.locator('.session-inbox-pane')).toBeVisible({ timeout: 30_000 })
    await expect(side.locator('.session-inbox-pane')).toContainText(subject)
    await page.keyboard.press('Escape')
    await expect(side.locator('.session-inbox-pane')).toHaveCount(0)
  }
})

test('back on the Org page, it is where it was: the pick, its folds, the task beside it, the list scroll; a reload too', async ({ page }) => {
  await openOrg(page)
  await row(page, ALPHA).click()
  await expect(row(page, ALPHA)).toHaveAttribute('aria-selected', 'true')
  await openTasksBy(page, 'all')
  // Its folds are its own: Not started (folded by default) opened.
  await openSection(page, 'notstarted')
  // One of this team's own tasks, by id: the sections re-sort as the shared fixture's work moves.
  const taskId = ids.build
  await taskRow(page, taskId, 'notstarted').click()
  await expect(page.getByTestId('org-side')).toBeVisible()
  const list = page.locator('.org-list-scroll')
  const top = await list.evaluate((el) => { el.scrollTop = Math.min(80, el.scrollHeight - el.clientHeight); return el.scrollTop })
  // The scroll is saved a moment after it stops.
  await page.waitForTimeout(500)

  const expectSamePlace = async () => {
    await expect(row(page, ALPHA)).toHaveAttribute('aria-selected', 'true', { timeout: 30_000 })
    await expect(page.getByTestId('org-task-view')).toHaveAttribute('data-mode', 'all')
    await expect(taskSection(page, 'notstarted')).toHaveAttribute('data-open', '1')
    await expect(page.getByTestId('org-side')).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`open=[^&]*${taskId}`))
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(top)
  }
  // Another page, then the sidebar's Org: the same place, not the first lead.
  await page.getByTestId('sidebar-core-app-settings').click()
  await expect(page.getByTestId('org-page')).toHaveCount(0)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await expectSamePlace()
  // Across a reload too (the Mac app reopened): reload elsewhere, then the sidebar's Org.
  await page.getByTestId('sidebar-core-app-settings').click()
  await page.reload()
  await page.getByTestId('sidebar-org').click()
  await expectSamePlace()

  // Main picked: Main comes back.
  await page.getByTestId('org-channel-main').click()
  await expect(page.getByTestId('org-channel-main')).toHaveAttribute('aria-selected', 'true')
  await page.getByTestId('sidebar-core-app-settings').click()
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-channel-main')).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByTestId('org-side')).toHaveCount(0)
})

test('the org\'s name and the user\'s role are renamed in place, kept, and the CEO and VPs are named so', async ({ page, request }, testInfo) => {
  // The names are the whole fixture's: with both browsers running, only WebKit (the Mac app) renames.
  test.skip(testInfo.project.name === 'chromium' && !!process.env.PW_WEBKIT, 'the org names are global: one browser at a time')
  await openOrg(page)
  // The org's own names: Main reads as the CEO, the leads as VPs.
  await expect(page.getByTestId('org-channel-main').locator('.org-channel-name')).toHaveText('CEO')
  await expect(page.getByTestId('org-vps-head')).toHaveText(/^VPs · \d+$/)
  await expect(page.getByTestId('org-search')).toHaveAttribute('placeholder', 'Search VPs and routers…')

  // The title is the org's name: a click renames it, Enter keeps it, a reload still shows it.
  const name = page.getByTestId('org-name')
  await expect(name).toHaveText('Org')
  await name.click()
  const input = page.getByTestId('org-name-input')
  await input.fill(`Walnut Labs ${STAMP}`)
  await input.press('Enter')
  await expect(name).toHaveText(`Walnut Labs ${STAMP}`)
  await expect.poll(async () => (await (await request.get('/api/v1/org/settings')).json()).name).toBe(`Walnut Labs ${STAMP}`)
  // Escape keeps the old name.
  await name.click()
  await page.getByTestId('org-name-input').fill('Not this')
  await page.getByTestId('org-name-input').press('Escape')
  await expect(name).toHaveText(`Walnut Labs ${STAMP}`)
  await page.reload()
  await expect(page.getByTestId('org-name')).toHaveText(`Walnut Labs ${STAMP}`, { timeout: 30_000 })

  // The chart: the user on top, a person, with the role they give themselves; then the CEO.
  await page.getByTestId('org-open-chart').click()
  const founder = page.getByTestId('org-chart-founder')
  await expect(founder).toBeVisible()
  await expect(founder.locator('.oc-person svg')).toHaveCount(1)
  const role = page.getByTestId('org-chart-founder-title')
  await expect(role).toHaveText('Founder')
  const box = (await founder.boundingBox())!
  const ceo = (await page.getByTestId('org-chart-ceo').boundingBox())!
  expect(box.y + box.height).toBeLessThanOrEqual(ceo.y)
  await expect(page.getByTestId('org-chart-ceo')).toContainText('CEO')
  await role.click()
  await page.getByTestId('org-chart-founder-title-input').fill('Chair')
  // Escape in the field keeps the sheet open and the old role.
  await page.getByTestId('org-chart-founder-title-input').press('Escape')
  await expect(page.getByTestId('org-chart')).toBeVisible()
  await expect(role).toHaveText('Founder')
  await role.click()
  await page.getByTestId('org-chart-founder-title-input').fill('Chair')
  await page.getByTestId('org-chart-founder-title-input').press('Enter')
  await expect(role).toHaveText('Chair')
  await expect.poll(async () => (await (await request.get('/api/v1/org/settings')).json()).founderTitle).toBe('Chair')

  // A change that lands while the page is still reading the names is read again: here a read
  // answers with the names from before the reset, and only after the reset happened.
  let held = 0
  await page.route('**/api/v1/org/settings', async (route) => {
    if (route.request().method() !== 'GET' || held++ > 0) return route.fallback()
    const stale = await route.fetch()
    await new Promise((r) => setTimeout(r, 3_000))
    await route.fulfill({ response: stale })
  })
  // Any config change makes the page read the names (that read is the held one).
  expect((await request.put('/api/v1/org/settings', { data: { founderTitle: 'Chair' } })).ok()).toBe(true)
  await expect.poll(() => held, { timeout: 15_000 }).toBeGreaterThan(0)

  // Blank goes back to the defaults (and leaves the shared fixture as it was).
  const reset = await request.put('/api/v1/org/settings', { data: { name: '', founderTitle: '' } })
  expect(reset.ok()).toBe(true)
  // The page hears it live (config:changed): slower on a loaded machine.
  await expect(role).toHaveText('Founder', { timeout: 20_000 })
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('org-name')).toHaveText('Org', { timeout: 20_000 })
})

test('the Inbox is a VP like any project: its row offers its VP, and once contacted it is the Inbox VP', async ({ page, request }) => {
  // 2026-11-21, the user: the Inbox is a project now, so it is a VP like the others. Two Inbox
  // tasks (no project): two teams and no lead, so the row offers the VP its first chat makes.
  await createTask(request, `Inbox one ${STAMP}`, '')
  await createTask(request, `Inbox two ${STAMP}`, '')
  const tree = async () => (await (await request.get('/api/v1/org')).json()).tree as { projects: { project: string; lead?: { id: string }; needsLead: boolean }[] }
  const inboxNode = async () => (await tree()).projects.find((p) => p.project === '')
  expect(await inboxNode(), 'the shared fixture has no Inbox VP yet').toMatchObject({ needsLead: true })
  expect((await inboxNode())!.lead).toBeUndefined()

  await openOrg(page)
  const inbox = row(page, '')
  await expect(inbox).toHaveCount(1)
  await expect(inbox.locator('.org-channel-name')).toHaveText('Inbox')
  // Among the VPs: listed under the VPs heading, and counted in it and on the CEO's line alike
  // (vpCount counts every project row, the Inbox's too: tests/web/org-channels-model.test.ts).
  const head = page.getByTestId('org-vps-head')
  await expect(head).toHaveText(/^VPs · \d+$/)
  expect(await head.evaluate((h, el) => !!el && !!(h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING), await inbox.elementHandle())).toBe(true)
  const vps = Number((await head.innerText()).replace(/\D+/g, ''))
  await expect(page.getByTestId('org-channel-main')).toHaveAttribute('title', new RegExp(`\\b${vps} VPs\\b`))
  await inbox.click()
  await expect(inbox).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByTestId('org-detail-title')).toHaveText('Inbox VP')
  // The start a lead-less project offers (no Inbox-only note any more).
  await expect(page.getByTestId('org-chat-start')).toHaveAttribute('data-state', 'no-vp')
  await expect(page.getByTestId('org-start-chat')).toHaveText('Make a VP')
  await expect(page.getByTestId('org-no-contact')).toHaveCount(0)

  // Contacted (as Main's org_send would): its lead is made, filed in the Inbox, and the row is that VP's.
  const contact = await post<{ task: { id: string; title: string }; kind: string; project: string }>(request, '/api/v1/org/contact', { to: 'Inbox' })
  made.push(contact.task.id)
  expect(contact).toMatchObject({ kind: 'lead', project: '', task: { title: 'Inbox VP' } })
  await expect.poll(async () => (await inboxNode())?.lead?.id).toBe(contact.task.id)
  // The row now has its VP to talk to: no more Make a VP (its chat starts, or waits for a click).
  await expect(page.locator('[data-testid="org-chat-start"][data-state="no-vp"]')).toHaveCount(0, { timeout: 30_000 })
  await expect(page.getByTestId('org-detail-title')).toHaveText('Inbox VP')
  // A VP's own row: its threads in its hover (a dot only above 0), as every VP's.
  await expect(inbox).toHaveAttribute('title', /(^|\n|: )\d+ threads?\b/, { timeout: 30_000 })
  await expect(page.getByTestId('org-no-contact')).toHaveCount(0)
})
