import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture, installBrowserAudit } from './codex-test-audit'
import { REAL_PANEL, draftComposer, openDraftOnCwd } from './draft-helpers'
import { revealInTasksTable } from './tasks-table-helpers'
import { expectPanelRunning } from './session-header-labels-helpers'
import { openAllTurnFolds } from './turn-fold-helpers'

const SCREENSHOT_DIR = '/tmp/codex-status-regression'
const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const BASE_PROMPT = 'codex status parity baseline'
const BASE_REPLY = `hello from mock-acp (you said: ${BASE_PROMPT})`
// The slow tool runs until this file exists (mock-acp-agent.mjs status-gate): the session is
// still running when the /tasks pill is read, however slow the machine. On a fixed 10 s hold a
// loaded run reached /tasks after the turn had ended, and the pill rightly read Idle.
const STATUS_GATE = path.join(os.tmpdir(), `codex-status-parity-gate-${process.pid}-${Date.now()}`)
const SLOW_PROMPT = `status-slow-tool active status parity status-gate ${STATUS_GATE}`
const FIRST_QUEUED = 'status parity queued first'
const SECOND_QUEUED = 'status parity queued second'
const FIRST_REPLY = `hello from mock-acp (you said: ${FIRST_QUEUED})`
const SECOND_REPLY = `hello from mock-acp (you said: ${SECOND_QUEUED})`
const TOOL_NAME = 'Status slow subprocess'

let fixtureRoot = ''
let walnutHome = ''

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  ;({ fixtureRoot, walnutHome } = await discoverBrowserFixture(TEST_PORT))
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true })
})

test.afterAll(async () => {
  await fs.rm(STATUS_GATE, { force: true })
})

/** Open a draft session column pointed at the fixture cwd with the Codex engine
 *  picked. "+ Session" no longer opens the picker directly — the draft column
 *  hosts it (same `.sps-*` controls), so only the route in changed. */
async function openCodexQuickStart(page: Page): Promise<Locator> {
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  return openDraftOnCwd(page, `${fixtureRoot}/projects/walnut`, { engine: 'Codex' })
}

/** Top-level app-sidebar link — the Tasks table is a daily surface, not a setting. */
async function navigateToTasks(page: Page): Promise<void> {
  await page.locator('.sidebar a[href^="/tasks"]').click()
  await expect(page).toHaveURL(/\/tasks$/)
  await expect(page.getByTestId('tasks-table')).toBeVisible()
}

/** Show every status on the /tasks table (Open on by default; turn Complete on too). */
async function showAllStatusesOnTasksPage(page: Page): Promise<void> {
  const doneChip = page.locator('.tp-chip', { hasText: 'Complete' })
  if (!/\bon\b/.test((await doneChip.getAttribute('class')) ?? '')) await doneChip.click()
}

async function processStatus(page: Page, sessionId: string): Promise<string> {
  const response = await page.request.get(`/api/sessions/${sessionId}`)
  return ((await response.json()) as {
    session: { process_status: string }
  }).session.process_status
}

/**
 * A message sent while the Codex turn runs shows as the user's bubble on its way.
 * The server steers it into the live turn and takes the row off its queue at once,
 * so the panel's next queue read (useQueueSync) shows it Delivered; before that read
 * it reads Queued. Either is the server's word; a bubble stuck Queued after its row
 * left the queue was the 2026-11-09 bug, so this does not insist on Queued.
 */
async function expectQueued(surface: Locator, message: string): Promise<void> {
  const bubble = surface.locator('.session-msg-received, .session-msg-delivered', { hasText: message })
  await expect(bubble.getByText(/^(Queued|Delivered)\s*$/)).toBeVisible()
}

test('broadcasts active Codex status across Home, task pill, and reload', async ({ page }) => {
  test.setTimeout(60_000)
  const audit = await installBrowserAudit(page, walnutHome)
  // The /tasks table's Session column is one the user turns on (tasks-table-columns.ts,
  // TP_DEFAULT_COLUMNS): this person has it on, so the row carries the task's session pill.
  await page.addInitScript(() => {
    try { localStorage.setItem('walnut-tasks-page-columns', JSON.stringify(['priority', 'session', 'updated'])) } catch { /* off */ }
  })

  await openCodexQuickStart(page)
  const quickStartResponse = page.waitForResponse((response) =>
    response.request().method() === 'POST'
      && new URL(response.url()).pathname === '/api/sessions/quick-start')
  // The launch now sends from the DRAFT column's composer, not the main chat's.
  const quickInput = draftComposer(page)
  await quickInput.fill(BASE_PROMPT)
  await quickInput.press('Enter')
  const quickStart = await quickStartResponse
  expect(quickStart.status()).toBe(200)
  const { taskId } = await quickStart.json() as { taskId: string }

  const homePanel = page.locator(REAL_PANEL)
  await expect(homePanel).toBeVisible({ timeout: 15_000 })
  await expect(homePanel.getByText(BASE_REPLY, { exact: true }))
    .toHaveCount(1, { timeout: 20_000 })
  // The header has no status badge (2026-11-02): an idle panel offers no Stop.
  await expectPanelRunning(homePanel, false)

  let sessionId = ''
  await expect.poll(async () => {
    const response = await page.request.get(`/api/sessions/task/${taskId}`)
    const sessions = ((await response.json()) as {
      sessions: Array<{ claudeSessionId: string; process_status: string }>
    }).sessions
    sessionId = sessions[0]?.claudeSessionId ?? ''
    return sessions[0]?.process_status
  }, { timeout: 15_000 }).toBe('idle')

  const panelInput = homePanel.locator('.chat-input-textarea')
  // A repeat in this worker reuses the gate's path: the tool holds until this run writes it.
  await fs.rm(STATUS_GATE, { force: true })
  await panelInput.fill(SLOW_PROMPT)
  await panelInput.press('Enter')
  await expect.poll(() => processStatus(page, sessionId), { timeout: 10_000 })
    .toBe('running')
  await expectPanelRunning(homePanel, true, 2_000)
  // The running call sits inside the closed run, which breathes while it runs
  // (2026-10-04); opened, the call is there and not done yet.
  const liveRun = homePanel.locator('.session-live-row .tool-run-row')
    .filter({ has: page.locator('.tool-run-live-dot') })
  await expect(liveRun).toHaveCount(1, { timeout: 10_000 })
  await liveRun.locator(':scope > .tool-run-toggle').click()
  const activeTool = homePanel.locator('.chat-tool-block').filter({ hasText: TOOL_NAME })
  await expect(activeTool).toBeVisible({ timeout: 10_000 })
  await expect(activeTool).not.toHaveClass(/chat-tool-block-done/)

  await panelInput.fill(FIRST_QUEUED)
  await panelInput.press('Enter')
  await panelInput.fill(SECOND_QUEUED)
  await panelInput.press('Enter')
  await expectQueued(homePanel, FIRST_QUEUED)
  await expectQueued(homePanel, SECOND_QUEUED)
  await expectPanelRunning(homePanel, true)
  await page.screenshot({
    path: `${SCREENSHOT_DIR}/home-running-tool-queued.png`,
    fullPage: true,
  })

  await navigateToTasks(page)
  await showAllStatusesOnTasksPage(page)
  const activeTaskRow = page.locator(`.tp-row[data-task-id="${taskId}"]`)
  // The table windows its rows (tasks-table-helpers.ts): scroll to this one.
  await revealInTasksTable(page, activeTaskRow)
  await expect(activeTaskRow).toBeVisible()
  await expect(activeTaskRow.locator('.task-session-pill')).toContainText('Running')
  await page.screenshot({
    path: `${SCREENSHOT_DIR}/tasks-running-pill.png`,
    fullPage: true,
  })
  // Every surface read it running: the tool may finish now.
  await fs.writeFile(STATUS_GATE, '')

  await page.getByRole('link', { name: 'Home', exact: true }).click()
  await expect(page).toHaveURL(/\/$/)
  await page.locator('.todo-search-input').fill(sessionId)
  const finalTaskRow = page.locator(`.todo-panel-item[data-task-id="${taskId}"]`).last()
  await expect(finalTaskRow).toBeVisible()
  await finalTaskRow.locator('.todo-item-title').click()
  const finalHomePanel = page.locator(REAL_PANEL)
  await expect(finalHomePanel).toBeVisible({ timeout: 15_000 })
  // Both queued messages were steered into the running turn, which answers each (Codex answers
  // steered input in the turn): its last answer shows, the earlier one is an update in its fold.
  await expect(finalHomePanel.getByText(SECOND_REPLY, { exact: true }))
    .toHaveCount(1, { timeout: 25_000 })
  await openAllTurnFolds(finalHomePanel)
  await expect(finalHomePanel.getByText(FIRST_REPLY, { exact: true }))
    .toHaveCount(1, { timeout: 25_000 })
  await expect.poll(() => processStatus(page, sessionId), { timeout: 15_000 })
    .toBe('idle')
  await expectPanelRunning(finalHomePanel, false)

  await page.reload()
  const reloadedPanel = page.locator(REAL_PANEL)
  await expect(reloadedPanel).toBeVisible({ timeout: 15_000 })
  await expectPanelRunning(reloadedPanel, false)
  await expect(reloadedPanel.getByText(SLOW_PROMPT, { exact: true })).toHaveCount(1)
  await expect(reloadedPanel.getByText(FIRST_QUEUED, { exact: true })).toHaveCount(1)
  await expect(reloadedPanel.getByText(SECOND_QUEUED, { exact: true })).toHaveCount(1)
  // After reload the completed tool renders collapsed into a muted run row —
  // expand it to reach the tool card and verify the done state persisted.
  await reloadedPanel.locator('.tool-run-toggle').first().click()
  await expect(reloadedPanel.locator('.chat-tool-block-done').filter({ hasText: TOOL_NAME }))
    .toHaveClass(/chat-tool-block-done/)
  await page.screenshot({
    path: `${SCREENSHOT_DIR}/reloaded-idle-parity.png`,
    fullPage: true,
  })

  await navigateToTasks(page)
  await showAllStatusesOnTasksPage(page)
  // Renamed from `finalTaskRow`: that name is already bound above (the Homepage
  // todo row) in this same function scope, so the duplicate `const` made the
  // whole FILE unparseable — every test in it was collected as a syntax error
  // rather than run. Pre-existing at HEAD (verified with esbuild on the HEAD
  // blob); fixed here because it otherwise hides the migrated spec's real result.
  const idleTaskRow = page.locator(`.tp-row[data-task-id="${taskId}"]`)
  // The table windows its rows (tasks-table-helpers.ts): scroll to this one.
  await revealInTasksTable(page, idleTaskRow)
  await expect(idleTaskRow).toBeVisible()
  await expect(idleTaskRow.locator('.task-session-pill')).toContainText('Idle')

  await audit.assertClean({
    requestFailure: (failure) => {
      const url = new URL(failure.url)
      return failure.method === 'PUT'
        && failure.errorText === 'net::ERR_ABORTED'
        && url.pathname === '/api/ui-prefs'
    },
  })
})
