/**
 * Main and the org, as a user meets them (web/src/components/chat/AskWalnutSlot.tsx,
 * web/src/pages/OrgPage.tsx, src/web/routes/org-v1.ts; the chart itself: org-chart-vp.spec.ts):
 *   - a new install opens the chat on Main's composer; the sidebar has the Ask Walnut
 *     toggle and the Org page
 *   - the drawer pins Main above the other chats and links the Org page
 *   - on the Org page, Make a VP on a project with two tasks makes its hidden lead, which starts
 *     by itself and opens its chat in place (src/core/org/org-autostart.ts); the Tasks page hides
 *     the leads too
 *   - a send from Main's composer makes Main, shows its session, and keeps it off the board
 *     and off the Tasks page
 *   - Main's quick actions (web/src/components/org/main-quick-plus-rows.ts, main-quick-menus.tsx):
 *     no bar of their own; Tidy projects / Put tasks in place / Triage sit under "Quick actions"
 *     in the "+" -> More flyout of Main's own composer, where a click sends Main the action (the draft in the
 *     box stays) and Main answers; a project's ⋮ on the Tasks page asks about that project, and a
 *     failed send says so; a Main waiting on the user's answer is not sent to
 *   - Main's ⋮ "Memory & instructions" (web/src/components/org/AgentMemoryPanel.tsx): its core
 *     instructions open on Walnut's default, save for its next message, and Restore brings the
 *     default back; its own MEMORY.md and Walnut's read folded, its size against the limit, and one
 *     line when a file an older Walnut let grow is over it
 *   - the org chart's CEO form (web/src/components/org/OrgNodeEditor.tsx) opens on the same
 *     default, and saving the default's own words writes nothing
 * The fixture is shared, so this file makes its own projects and removes what it made, Main
 * included. Main is one per install, so every test that needs it lives here, in order (a
 * second file would run beside this one's removal of Main). The mock CLI answers each message
 * with "I processed your message: <text>"; one Main serves both browser projects, so only
 * WebKit (the Mac app's engine) sends quick actions to it.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { loadHome, openAskWalnutDrawer } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { expectNotInTasksTable, revealInTasksTable } from './tasks-table-helpers'
import { DEFAULT_ORG_INSTRUCTIONS } from '../../../src/core/org/core-instructions'
import { expectChatShown } from './org-view-helpers'
import { moreMenu, moreRow } from './engine-settings-popover-helpers'
import { fixtureHome } from './engine-settings-helpers'
import fs from 'node:fs/promises'
import path from 'node:path'

// Both browser projects load this file in their own worker at about the same moment: the pid
// keeps their projects apart (a shared one let one worker's lead answer the other's chat).
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Org spec ${STAMP}`
const MAIN_PROMPT = `org spec hello ${STAMP}`
const QA_PROJECT = `Tidy scope ${STAMP}`
const SENDS = 'one Main serves both browser projects: only WebKit sends to it'
/** The one browser that writes Main's instructions: WebKit when it runs (PW_WEBKIT=1), else Chromium (CI). */
const writesMain = (browserName: string) => (process.env.PW_WEBKIT ? browserName === 'webkit' : browserName === 'chromium')
const made: string[] = []
/** Tasks a test made only to draw a board header; removed with the rest. */
const anchors: string[] = []

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)

interface OrgTree { main?: { id: string }; projects: { project: string; lead?: { id: string; title: string } }[] }
const orgTree = async (request: APIRequestContext): Promise<OrgTree> =>
  (await (await request.get('/api/v1/org')).json()).tree as OrgTree
const taskOf = async (request: APIRequestContext, id: string): Promise<{ parent_task_id?: string; session_id?: string; org_instructions?: { text: string; at?: string } } | undefined> =>
  (await (await request.get(`/api/tasks/${id}`)).json()).task

async function removeTask(request: APIRequestContext, id: string): Promise<void> {
  const task = await taskOf(request, id)
  if (task?.session_id) await request.post(`/api/v1/sessions/${task.session_id}/terminate`, { data: { force: true } })
  for (let i = 0; i < 10; i++) {
    const res = await request.delete(`/api/tasks/${id}?force=true`)
    if (res.ok() || res.status() === 404) return
    await new Promise((r) => setTimeout(r, 500))
  }
}

/** Main left behind by an earlier run would answer instead of the composer under test. */
async function removeMain(request: APIRequestContext): Promise<void> {
  const main = (await orgTree(request)).main
  if (main) await removeTask(request, main.id)
}

const sidebarOrg = (page: Page) => page.getByTestId('sidebar-org')
/** On the Org page: the project's node and its Make a VP button (no VP yet). */
async function startProjectChat(page: Page): Promise<void> {
  await sidebarOrg(page).click()
  // Search first: other work in the shared fixture keeps re-sorting the rows.
  await page.getByTestId('org-search').fill(PROJECT)
  const channel = page.locator(`[data-testid="org-channel"][data-key="project:${PROJECT.toLowerCase()}"]`)
  await channel.click()
  await expect(channel).toHaveAttribute('aria-selected', 'true')
  await expectChatShown(page)
  await page.getByTestId('org-start-chat').click()
}

test.beforeAll(async ({ request }) => {
  await removeMain(request)
  for (const title of ['Org spec ticket A', 'Org spec ticket B']) {
    const res = await request.post('/api/tasks', { data: { title, project: PROJECT } })
    expect(res.ok(), await res.text()).toBe(true)
    made.push(((await res.json()) as { task: { id: string } }).task.id)
  }
  const target = await request.post('/api/tasks', { data: { title: `Tidy target ${STAMP}`, project: QA_PROJECT, source: 'local' } })
  expect(target.ok(), await target.text()).toBe(true)
  made.push(((await target.json()) as { task: { id: string } }).task.id)
})

test.afterAll(async ({ request }) => {
  const lead = (await orgTree(request)).projects.find((p) => p.project === PROJECT)?.lead
  for (const id of [...made, ...anchors, ...(lead ? [lead.id] : [])]) await removeTask(request, id)
  await removeMain(request)
})

async function openOrgMain(page: Page): Promise<void> {
  await isolateUiPrefs(page)
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await page.getByTestId('org-channel-main').click()
  await expect(page.getByTestId('org-detail-title')).toHaveText('CEO')
}

/** Main's chat on the Org page, and the mock CLI's answers in it. */
const mainChat = (page: Page) => page.locator('[data-testid="org-chat"] .session-panel')
const replies = (chat: Locator) => chat.locator('.session-msg-assistant')

/** Main's composer "+" in its chat on the Org page, then its More flyout, open. The quick
 *  actions are caller rows, so they live in that flyout, which is portalled under <body>. */
async function openMainMore(page: Page): Promise<Locator> {
  const chat = mainChat(page)
  await expect(chat).toBeVisible({ timeout: 60_000 })
  await chat.locator('.session-panel-input .chat-plus-btn').click()
  const plus = chat.locator('.session-panel-input .chat-plus-menu')
  await expect(plus).toBeVisible()
  await expect(quickRows(plus)).toHaveCount(0)
  await moreRow(plus).click()
  const more = moreMenu(page)
  await expect(more).toBeVisible()
  return more
}
const quickRows = (menu: Locator) => menu.locator('[data-action-id^="main-qa-"]')

/** A project's ⋮ menu in the Tasks page rail, open. */
async function openRailProjectMenu(page: Page, project: string): Promise<Locator> {
  // Right-click opens the same menu as the hover ⋮ (rowSelector), and does not hang on a hover.
  await page.locator(`[data-rail-project="${project}"]`).click({ button: 'right' })
  const menu = page.locator('.task-kebab-menu')
  await expect(menu).toBeVisible()
  return menu
}

/** Click, then wait until Main's newest answer is a new one that says `expected`, and return
 *  it. Main's chat folds an earlier turn into "An update", so the number of answers on screen
 *  does not grow; the newest answer's text is read once the history has loaded instead, so an
 *  older answer never passes. */
async function clickForReply(page: Page, click: () => Promise<void>, expected: string): Promise<Locator> {
  const chat = mainChat(page)
  await expectChatShown(page)
  await chat.or(page.getByTestId('org-chat-start')).first().waitFor({ timeout: 30_000 })
  const newest = async () => ((await replies(chat).count()) ? (await replies(chat).last().textContent()) ?? '' : '')
  let before = ''
  if (await chat.count()) {
    let last: string | null = null
    await expect.poll(async () => {
      const now = await newest()
      const steady = now === last
      last = now
      return steady
    }, { timeout: 30_000, intervals: [1_000] }).toBe(true)
    before = last ?? ''
  }
  await click()
  await expectChatShown(page)
  await expect(chat).toBeVisible({ timeout: 60_000 })
  await expect.poll(async () => {
    const now = await newest()
    return now !== before && now.includes(expected)
  }, { timeout: 90_000 }).toBe(true)
  return replies(chat).last()
}

test('a new install opens the chat on Main, and the drawer pins Main and links the org chart', async ({ page }) => {
  await isolateUiPrefs(page, { newInstall: true })
  await loadHome(page)
  const mainDraft = page.getByTestId('ask-walnut-main-draft')
  await expect(mainDraft).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('ask-walnut-main-intro')).toContainText('The CEO sees all your work')
  await expect(mainDraft.locator('.chat-input-textarea')).toHaveAttribute('placeholder', /Ask CEO anything/)
  await expect(page.locator('.sidebar-panel-toggle', { hasText: 'Quick question' })).toBeVisible()
  await expect(sidebarOrg(page)).toBeVisible()

  const drawer = await openAskWalnutDrawer(page)
  const mainRow = drawer.getByTestId('ask-walnut-drawer-main')
  await expect(mainRow).toHaveAttribute('aria-current', 'true')
  await expect(drawer.locator('[data-testid="ask-walnut-drawer-item"][aria-current="true"]')).toHaveCount(0)
  await expect(drawer.getByTestId('ask-walnut-org')).toBeVisible()
  // Search narrows Main away like any other row.
  await drawer.getByTestId('ask-walnut-search').fill(`zz-no-such-${STAMP}`)
  await expect(mainRow).toHaveCount(0)
})

test('Make a VP on a project with two tasks makes its hidden lead, which starts by itself in place', async ({ page, request }) => {
  await isolateUiPrefs(page)
  await loadHome(page)
  await startProjectChat(page)
  // Nothing navigates (2026-11-03: the old button opened a draft on Home that still waited for a message).
  await expect(page).toHaveURL(/\/org/)

  await expect.poll(async () => (await orgTree(request)).projects.find((p) => p.project === PROJECT)?.lead?.title, { timeout: 15_000 })
    .toBe(`${PROJECT} VP`)
  const lead = (await orgTree(request)).projects.find((p) => p.project === PROJECT)!.lead!
  // Its session starts in the background, with Walnut's note, and its chat opens right here.
  const chat = page.locator('[data-testid="org-chat"] .session-panel')
  await expect(chat).toBeVisible({ timeout: 60_000 })
  await expect(chat.getByText(/I processed your message: .*Walnut started your session/).first()).toBeVisible({ timeout: 60_000 })
  await expect(page.getByTestId('org-start-chat')).toHaveCount(0)
  const after = (await (await request.get(`/api/tasks/${lead.id}`)).json()).task as { org_role?: string; walnut_agent?: boolean; org_start?: unknown }
  expect(after.org_role).toBe('lead')
  expect(after.walnut_agent).toBeFalsy()
  expect(after.org_start).toBeFalsy()

  // The lead stays off the board; the project's own tasks stay on it.
  await page.locator('.sidebar a[href="/"]').first().click()
  await expect(page.locator(`.todo-panel [data-task-id="${made[0]}"]`).first()).toBeVisible({ timeout: 15_000 })
  await expect(page.locator(`.todo-panel [data-task-id="${lead.id}"]`)).toHaveCount(0)
})

test('the Tasks page hides the leads, like the board', async ({ page, request }) => {
  // Main is a singleton both browser projects share, so it is checked where the next test
  // makes it; this one only needs the lead the previous test made.
  await isolateUiPrefs(page)
  await loadHome(page)
  const lead = (await orgTree(request)).projects.find((p) => p.project === PROJECT)?.lead
  expect(lead, 'the lead the previous test made').toBeTruthy()
  await page.locator('.sidebar a[href^="/tasks"]').first().click()
  // The table windows its rows (tasks-table-helpers.ts): scroll to the one, and look in
  // every window for the other.
  await revealInTasksTable(page, page.locator(`.tp-row[data-task-id="${made[0]}"]`), 30_000)
  await expect(page.locator(`.tp-row[data-task-id="${made[0]}"]`).first()).toBeVisible({ timeout: 30_000 })
  await expectNotInTasksTable(page, page.locator(`.tp-row[data-task-id="${lead!.id}"]`))
})

test('a send from Main\'s composer makes Main, shows its session, and keeps Main off the board', async ({ page, request }) => {
  await isolateUiPrefs(page, { newInstall: true })
  await loadHome(page)
  const composer = page.getByTestId('ask-walnut-main-draft').locator('.chat-input-textarea')
  await expect(composer).toBeVisible({ timeout: 30_000 })
  const launched = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/sessions/quick-start')
  await composer.fill(MAIN_PROMPT)
  await composer.press('Enter')
  const res = await launched
  expect(res.status(), await res.text()).toBe(200)
  const { taskId, sessionId } = (await res.json()) as { taskId: string; sessionId: string }

  const session = page.getByTestId('ask-walnut-session')
  await expect(session).toHaveAttribute('data-session-id', sessionId, { timeout: 60_000 })
  await expect(session.getByText(`I processed your message: ${MAIN_PROMPT}`).first()).toBeVisible({ timeout: 60_000 })
  expect((await orgTree(request)).main?.id).toBe(taskId)
  await expect(page.locator(`.todo-panel [data-task-id="${taskId}"]`)).toHaveCount(0)

  // New quick question composes an ordinary ask; the CEO row brings Main back.
  let drawer = await openAskWalnutDrawer(page)
  await drawer.getByTestId('ask-walnut-new').click()
  await expect(page.getByTestId('ask-walnut-draft').locator('.chat-input-textarea')).toHaveAttribute('placeholder', /Ask a quick question/)
  drawer = await openAskWalnutDrawer(page)
  await drawer.getByTestId('ask-walnut-drawer-main').click()
  await expect(session).toHaveAttribute('data-session-id', sessionId, { timeout: 30_000 })

  // The Tasks page leaves Main out too.
  await page.locator('.sidebar a[href^="/tasks"]').first().click()
  await revealInTasksTable(page, page.locator(`.tp-row[data-task-id="${made[0]}"]`), 30_000)
  await expect(page.locator(`.tp-row[data-task-id="${made[0]}"]`).first()).toBeVisible({ timeout: 30_000 })
  await expectNotInTasksTable(page, page.locator(`.tp-row[data-task-id="${taskId}"]`))
})

test('Main\'s quick actions sit in its composer\'s "+" -> More, not in a bar of their own', async ({ page }) => {
  await openOrgMain(page)
  await expect(page.getByTestId('main-quick-actions')).toHaveCount(0)
  await expect(page.getByTestId('org-detail').getByText('Ask the CEO to')).toHaveCount(0)
  await expectChatShown(page)
  const menu = await openMainMore(page)
  await expect(menu.locator('.wn-menu-heading').filter({ hasText: 'Quick actions' })).toBeVisible()
  await expect(quickRows(menu)).toHaveText(['Tidy projects', 'Put tasks in place', 'Triage'])
  await expect(quickRows(menu).first()).toHaveAttribute('title', /Nothing changes until you pick what to apply\./)
  await expect(quickRows(menu).first()).not.toHaveAttribute('aria-disabled', 'true')
  await mainChat(page).locator('.session-panel-input .chat-plus-btn').click()
  await expect(menu).toHaveCount(0)
  await expect(page.locator('.chat-plus-menu')).toHaveCount(0)
})

test('Main\'s ⋮ opens its memory and instructions: the words save for its next message, its own MEMORY.md and Walnut\'s read folded', async ({ page, request, browserName }) => {
  const main = (await orgTree(request)).main
  expect(main, 'Main is made by the send test above').toBeTruthy()
  // One Main serves both browser projects, which run this file side by side: only one writes.
  // Main writes its own MEMORY.md; a person may too, as this does to give the fold something to show.
  const writes = writesMain(browserName)
  const note = `Remember the garden plan. ${STAMP}`
  if (writes) expect((await request.put(`/api/v1/tasks/${main!.id}/agent-memory`, { data: { content: note, mode: 'replace' } })).ok()).toBe(true)
  await openOrgMain(page)
  await expectChatShown(page)
  const chat = mainChat(page)
  await expect(chat).toBeVisible({ timeout: 60_000 })
  await page.getByTestId('org-detail-chat-tools').locator('.task-kebab-btn').click()
  const menu = page.locator('.task-kebab-menu')
  await menu.getByTestId('kebab-memory-instructions').click()
  await expect(menu).toHaveCount(0)

  const panel = page.getByTestId('agent-memory-panel')
  await expect(panel).toBeVisible()
  const box = panel.getByTestId('am-instructions')
  await expect(box).toBeFocused()
  await expect(panel.getByTestId('am-save')).toBeDisabled()
  const source = panel.getByTestId('am-instructions-source')
  const restore = panel.getByTestId('am-restore-default')
  // 2026-10-27, the user: "inject the core instruction for each agent ... main, u don't do task
  // yourself". A Main with no words of the user's opens on what it reads: Walnut's default.
  if (writes) {
    await expect(box).toHaveValue(DEFAULT_ORG_INSTRUCTIONS.main)
    await expect(source).toHaveText('Walnut\'s default')
    await expect(restore).toHaveCount(0)
  }
  const own = panel.getByTestId('am-own-memory')
  // Its size against the limit (6,000: what a compaction reads back whole).
  await expect(own.locator('summary')).toHaveText(writes ? `Its own MEMORY.md · ${note.length} of 6k` : /^Its own MEMORY\.md · \S+ of 6k$/)
  await expect(own.getByTestId('am-own-memory-over')).toHaveCount(0)
  await expect(own.locator('.am-fold-body')).toBeHidden()
  await own.locator('summary').click()
  if (writes) await expect(own.getByTestId('am-own-memory-text')).toHaveText(note)
  await expect(own).toContainText('read-only here')
  await expect(own).not.toContainText('Edit')
  // Main also reads Walnut's memory, edited on the Memory page.
  const walnut = panel.getByTestId('am-walnut-memory')
  await walnut.locator('summary').click()
  await expect(walnut.getByTestId('am-edit-memory')).toBeVisible()
  await expect(walnut.getByTestId('am-edit-user')).toBeVisible()

  if (writes) {
    // An emptied box is the default too: nothing to save.
    await box.fill('')
    await expect(panel.getByTestId('am-default-hint')).toHaveText('Empty: Walnut\'s default applies.')
    await expect(panel.getByTestId('am-save')).toBeDisabled()
    const words = `Keep the weekly plan short. ${STAMP}`
    await box.fill(words)
    await expect(source).toHaveText('yours')
    // Unsaved words hold the panel: Escape keeps them, and the Memory page link waits for a save.
    await page.keyboard.press('Escape')
    await expect(panel).toBeVisible()
    await expect(box).toHaveValue(words)
    await expect(walnut.getByTestId('am-edit-memory')).toBeDisabled()
    await panel.getByTestId('am-save').click()
    await expect(panel.getByTestId('am-note')).toHaveText('Saved. It reads them with its next message.')
    await expect(panel.getByTestId('am-save')).toBeDisabled()
    const stored = (await (await request.get(`/api/tasks/${main!.id}`)).json()).task as { org_instructions?: { text: string } }
    expect(stored.org_instructions?.text).toBe(words)
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    // Opened again, it reads what was stored.
    await page.getByTestId('org-detail-chat-tools').locator('.task-kebab-btn').click()
    await page.locator('.task-kebab-menu').getByTestId('kebab-memory-instructions').click()
    await expect(panel.getByTestId('am-instructions')).toHaveValue(words)
    // Restore puts the default back in the box; saved, the user's words are cleared.
    await restore.click()
    await expect(box).toHaveValue(DEFAULT_ORG_INSTRUCTIONS.main)
    await expect(source).toHaveText('Walnut\'s default')
    await expect(restore).toHaveCount(0)
    await panel.getByTestId('am-save').click()
    await expect(panel.getByTestId('am-note')).toHaveText('Saved. It reads them with its next message.')
    expect((await taskOf(request, main!.id))?.org_instructions?.text).toBe('')
  }
  await panel.getByRole('button', { name: 'Close', exact: true }).first().click()
  await expect(panel).toHaveCount(0)

  // The other browser, or the only one: this writes nothing to Main.
  if (!writes || !process.env.PW_WEBKIT) {
    // Stored words it could not read are never offered for an edit: the box stays read-only
    // and Save off until a retry reads them.
    let failed = 0
    const url = new RegExp(`/api/tasks/${main!.id}$`)
    await page.route(url, (route) => { failed++; return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"down for the test"}' }) })
    await page.getByTestId('org-detail-chat-tools').locator('.task-kebab-btn').click()
    await page.locator('.task-kebab-menu').getByTestId('kebab-memory-instructions').click()
    await expect(panel.getByTestId('am-read-error')).toContainText('Could not read the stored instructions')
    expect(failed).toBeGreaterThan(0)
    await expect(box).toHaveAttribute('readonly', '')
    await expect(panel.getByTestId('am-save')).toBeDisabled()
    await page.unroute(url)
    await panel.getByTestId('am-read-error').getByRole('button', { name: 'Try again' }).click()
    await expect(panel.getByTestId('am-read-error')).toHaveCount(0)
    await expect(box).not.toHaveAttribute('readonly', '')
    await expect(box).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
  }
})

// 2026-12-11: a MEMORY.md an older Walnut let grow past today's limit reads, and says it is over in one line.
test('a MEMORY.md over the limit reads with its size against 6k and one line that it is over', async ({ page, request, browserName }) => {
  test.skip(!writesMain(browserName), 'one Main serves both browser projects: only one writes its memory')
  const main = (await orgTree(request)).main
  expect(main, 'Main is made by the send test above').toBeTruthy()
  const note = `Remember the garden plan. ${STAMP}`
  expect((await request.put(`/api/v1/tasks/${main!.id}/agent-memory`, { data: { content: note, mode: 'replace' } })).ok()).toBe(true)
  // No write through Walnut can pass the limit now, so the file is grown by hand, as an older Walnut left it.
  const file = await memoryFileOf(await fixtureHome(request), main!.id)
  const before = await fs.readFile(file, 'utf-8')
  const long = Array.from({ length: 160 }, (_, i) => `- part ${i} of the lagoon plan, owned by the acme team`).join('\n')
  await fs.writeFile(file, before.replace(note, `${note}\n${long}`))
  const chars = (await (await request.get(`/api/v1/tasks/${main!.id}/agent-memory`)).json()).chars as number
  expect(chars).toBeGreaterThan(6_000)
  try {
    await openOrgMain(page)
    await expectChatShown(page)
    await page.getByTestId('org-detail-chat-tools').locator('.task-kebab-btn').click()
    await page.locator('.task-kebab-menu').getByTestId('kebab-memory-instructions').click()
    const panel = page.getByTestId('agent-memory-panel')
    const own = panel.getByTestId('am-own-memory')
    await expect(own.locator('summary')).toHaveText(`Its own MEMORY.md · ${(chars / 1000).toFixed(1).replace(/\.0$/, '')}k of 6k`)
    await own.locator('summary').click()
    await expect(own.getByTestId('am-own-memory-over')).toHaveText('Over the limit: new entries are refused until it is rewritten shorter.')
    // Still read whole: nothing is cut on disk or in the view.
    await expect(own.getByTestId('am-own-memory-text')).toContainText('- part 159 of the lagoon plan')
    await own.screenshot({ path: test.info().outputPath('memory-over-limit.png') })
    await panel.getByRole('button', { name: 'Close', exact: true }).first().click()
    await expect(panel).toHaveCount(0)

    // Over only by the lines Walnut keeps (another writer's entries), its own text within its room: entries still
    // land, so the line says so, quietly, never that every entry is refused (agent-memory-room.ts overShort).
    const keptLong = Array.from({ length: 80 }, (_, i) => `- 2026-11-${String(1 + (i % 28)).padStart(2, '0')} (by the Garden VP): part ${i} of the lagoon plan is owned by acme`).join('\n')
    const ownShort = Array.from({ length: 20 }, (_, i) => `- part ${i}: owned by the acme team`).join('\n')
    await fs.writeFile(file, before.replace(note, `${note}\n${ownShort}\n${keptLong}`))
    const sized = await (await request.get(`/api/v1/tasks/${main!.id}/agent-memory`)).json() as { chars: number; own_chars: number; kept_chars: number }
    expect(sized.chars).toBeGreaterThan(6_000)
    expect(sized.own_chars).toBeLessThan(3_000)
    await page.getByTestId('org-detail-chat-tools').locator('.task-kebab-btn').click()
    await page.locator('.task-kebab-menu').getByTestId('kebab-memory-instructions').click()
    await own.locator('summary').click()
    const keptOver = own.getByTestId('am-own-memory-over')
    await expect(keptOver).toHaveText('Over the limit only by the lines Walnut keeps: new entries still land, and those it has no room for move to from-the-user.md.')
    await expect(keptOver).not.toHaveClass(/am-error/)
    await own.screenshot({ path: test.info().outputPath('memory-over-by-kept-lines.png') })
    await panel.getByRole('button', { name: 'Close', exact: true }).first().click()
    await expect(panel).toHaveCount(0)
  } finally {
    // A rewrite shorter than the file lands even while it is over (agent-memory.ts fitAgentMemory); confirm_drop lets
    // the kept lines go out of MEMORY.md (word for word to left-out.md), so none moves to from-the-user.md.
    expect((await request.put(`/api/v1/tasks/${main!.id}/agent-memory`, { data: { content: note, mode: 'replace', confirm_drop: true } })).ok()).toBe(true)
  }
})

/** Where the server keeps a task's MEMORY.md (artifacts/node-memory.ts): found under the data home, either layout. */
async function memoryFileOf(home: string, taskId: string): Promise<string> {
  const found = (await fs.readdir(path.join(home, 'artifacts'), { recursive: true }))
    .map((rel) => path.join(home, 'artifacts', String(rel)))
    .filter((p) => p.endsWith(`${path.sep}${taskId}${path.sep}MEMORY.md`))
  expect(found, `the MEMORY.md of ${taskId}`).toHaveLength(1)
  return found[0]!
}

test('the org chart\'s CEO form opens on Walnut\'s default core instructions; Restore brings them back, and the user\'s own words save', async ({ page, request, browserName }) => {
  test.skip(!writesMain(browserName), 'one Main serves both browser projects: only one writes its instructions')
  const main = (await orgTree(request)).main
  expect(main, 'Main is made by the send test above').toBeTruthy()
  // From the default: the CEO has no words of the user's (the test above restored it).
  expect((await request.put(`/api/v1/org/nodes/${main!.id}`, { data: { instructions: null } })).ok()).toBe(true)
  await isolateUiPrefs(page)
  await loadHome(page)
  await sidebarOrg(page).click()
  await page.getByTestId('org-open-chart').click()
  await expect(page.getByTestId('org-chart')).toBeVisible()
  const openForm = async () => {
    // The CEO's ⋯ shows on its card opened (closed, the card is its name alone).
    const ceo = page.getByTestId('org-chart-ceo')
    if ((await ceo.getAttribute('aria-expanded')) !== 'true') await ceo.click()
    await page.getByTestId('org-chart-ceo-menu').click()
    await page.getByTestId('org-chart-node-menu').getByText('Edit instructions…').click()
    const form = page.getByTestId('org-node-editor')
    await expect(form).toContainText('The CEO\'s instructions')
    await expect(form.getByTestId('org-node-name')).toHaveCount(0)
    return form
  }
  let form = await openForm()
  const area = form.getByTestId('org-node-instructions')
  await expect(area).toHaveValue(DEFAULT_ORG_INSTRUCTIONS.main)
  await expect(form.getByTestId('org-node-instructions-source')).toHaveText('Walnut\'s default')
  await expect(form.getByTestId('org-node-restore-default')).toHaveCount(0)
  await area.fill(`Delegate everything. ${STAMP}`)
  await expect(form.getByTestId('org-node-instructions-source')).toHaveText('yours')
  await form.getByTestId('org-node-restore-default').click()
  await expect(area).toHaveValue(DEFAULT_ORG_INSTRUCTIONS.main)
  await expect(form.getByTestId('org-node-restore-default')).toHaveCount(0)
  // An emptied box says what applies.
  await area.fill('')
  await expect(form.getByTestId('org-node-default-hint')).toHaveText('Empty: Walnut\'s default applies.')
  await expect(form.getByTestId('org-node-restore-default')).toHaveCount(0)
  // Saving the default's own words writes nothing.
  await area.fill(DEFAULT_ORG_INSTRUCTIONS.main)
  const at = (await taskOf(request, main!.id))?.org_instructions
  await form.getByTestId('org-node-save').click()
  await expect(form).toHaveCount(0)
  expect((await taskOf(request, main!.id))?.org_instructions).toEqual(at)
  // The user's own words save, and the CEO reads them with its next message.
  form = await openForm()
  const words = `Keep the weekly plan short. ${STAMP}`
  await form.getByTestId('org-node-instructions').fill(words)
  await form.getByTestId('org-node-save').click()
  await expect(page.getByTestId('org-chart-done')).toHaveText('Saved. The CEO reads the new instructions with its next message.')
  expect((await taskOf(request, main!.id))?.org_instructions?.text).toBe(words)
  expect((await request.put(`/api/v1/org/nodes/${main!.id}`, { data: { instructions: null } })).ok()).toBe(true)
})

test('a quick action from Main\'s "+" sends it, keeps the draft, and Main answers; a second one reaches it again', async ({ page, browserName }) => {
  test.skip(browserName !== 'webkit', SENDS)
  await openOrgMain(page)
  await expectChatShown(page)
  const box = mainChat(page).locator('.session-panel-input .chat-input-textarea')
  const draft = `half typed ${STAMP}`
  await box.fill(draft)
  const pick = (id: string) => async () => {
    const menu = await openMainMore(page)
    await menu.locator(`[data-action-id="main-qa-${id}"]`).click()
    await expect(menu).toHaveCount(0)
  }
  const first = await clickForReply(page, pick('projects'), 'Quick action: tidy my projects.')
  await expect(first).toContainText('I processed your message: Quick action: tidy my projects.')
  await expect(first).toContainText('read calls only')
  // The action went as its own message: what the user was typing is still in the box.
  await expect(box).toHaveValue(draft)
  const second = await clickForReply(page, pick('triage'), 'Quick action: triage my open tasks.')
  await expect(second).toContainText('I processed your message: Quick action: triage my open tasks.')
  await expect(box).toHaveValue(draft)
  await box.fill('')
})

test('the Tasks page asks Main about one project from that project\'s ⋮, and a failed send says so', async ({ page, browserName }) => {
  await isolateUiPrefs(page)
  await loadHome(page)
  await page.getByRole('link', { name: 'Tasks', exact: true }).click()
  await expect(page).toHaveURL(/\/tasks/)
  // Nothing of its own in the Projects heading.
  await expect(page.getByTestId('main-qa-trigger')).toHaveCount(0)
  await expect(page.locator('.tp-rail-title')).toHaveText('Projects')

  // One project: no merge.
  let menu = await openRailProjectMenu(page, QA_PROJECT)
  await expect(menu.locator('[data-menu-item="main-qa-projects"]')).toHaveCount(0)
  await expect(menu.locator('[data-menu-item^="main-qa-"]')).toHaveText(['Ask the CEO: Put tasks in place', 'Ask the CEO: Triage'])
  await expect(menu.locator('[data-menu-item="main-qa-place"]')).toHaveAttribute('title', /Nothing changes until you pick what to apply\./)

  await page.route('**/api/v1/org/main', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Main is down for a test' }) }))
  await menu.locator('[data-menu-item="main-qa-place"]').click()
  await expect(menu).toHaveCount(0)
  const error = page.locator('.tp-rail-title').getByTestId('main-qa-error')
  await expect(error).toHaveText('Not sent. Try again.')
  await expect(error).toHaveAttribute('title', /.+/)
  // Nothing went, so the page stays where it was.
  await expect(page).toHaveURL(/\/tasks/)
  await page.unroute('**/api/v1/org/main')
  if (browserName !== 'webkit') return // SENDS

  menu = await openRailProjectMenu(page, QA_PROJECT)
  await menu.locator('[data-menu-item="main-qa-place"]').click()
  await expect(page).toHaveURL(/\/org\?node=main/)
  await expect(page.getByTestId('org-detail-title')).toHaveText('CEO')
  const chat = mainChat(page)
  await expect(chat).toBeVisible({ timeout: 60_000 })
  await expect(replies(chat).filter({ hasText: `Only look at the project "${QA_PROJECT}".` })).toHaveCount(1, { timeout: 90_000 })
})

test('a Main waiting on the user\'s answer is not sent to: its chat opens on the question', async ({ page, request, browserName }) => {
  test.skip(browserName !== 'webkit', SENDS)
  const main = ((await (await request.post('/api/v1/org/main')).json()) as { task: { id: string; session_id?: string } }).task
  const sid = main.session_id
  expect(sid, 'an earlier test started Main').toBeTruthy()
  const ask = await request.post(`/api/v1/sessions/${sid}/messages`, { data: { text: 'status-permission-test:AskUserQuestion' } })
  expect(ask.ok(), await ask.text()).toBe(true)
  await expect.poll(async () => ((await (await request.get(`/api/sessions/${sid}`)).json()).session?.pendingPermission?.toolName ?? ''),
    { timeout: 90_000 }).toBe('AskUserQuestion')

  try {
    // In Main's chat the question is in view, and the "+" rows are off until it is answered.
    await openOrgMain(page)
    await expectChatShown(page)
    await expect(mainChat(page).getByText('Which validation target?').first()).toBeVisible({ timeout: 30_000 })
    const menu = await openMainMore(page)
    const triage = menu.locator('[data-action-id="main-qa-triage"]')
    await expect(triage).toHaveAttribute('aria-disabled', 'true', { timeout: 30_000 })
    await expect(triage).toHaveAttribute('title', /The CEO is waiting on your answer/)
    // An off row takes no click (Playwright waits on aria-disabled, so force it).
    await triage.click({ force: true })
    await expect(menu).toBeVisible()
    await mainChat(page).locator('.session-panel-input .chat-plus-btn').click()

    // From the Tasks page: nothing goes, and Main's chat opens on the question.
    await page.getByRole('link', { name: 'Tasks', exact: true }).click()
    await expect(page).toHaveURL(/\/tasks/)
    const rail = await openRailProjectMenu(page, QA_PROJECT)
    await rail.locator('[data-menu-item="main-qa-triage"]').click()
    await expect(page).toHaveURL(/\/org\?node=main/)
    await expect(mainChat(page).getByText('Which validation target?').first()).toBeVisible({ timeout: 30_000 })
    // The question still waits: neither click answered or refused it.
    expect(((await (await request.get(`/api/sessions/${sid}`)).json()).session?.pendingPermission?.toolName ?? '')).toBe('AskUserQuestion')
  } finally {
    // Leave Main free for the rest of the fixture: a person's message refuses the question.
    await request.post(`/api/v1/sessions/${sid}/messages`, { data: { text: `never mind ${STAMP}` } })
    await expect.poll(async () => ((await (await request.get(`/api/sessions/${sid}`)).json()).session?.pendingPermission?.toolName ?? ''),
      { timeout: 60_000 }).toBe('')
  }
})
