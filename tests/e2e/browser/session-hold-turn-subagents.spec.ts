/**
 * Playwright browser test: a turn that launches a background subagent must stay
 * OPEN until the subagent finishes, and the followup summary must surface as
 * the turn's answer (port of upstream ACP fix #870 / issues #864-#866).
 *
 * The failure mode this pins:
 *   The CLI emits the user turn's terminal `result` — and its trailing idle —
 *   IMMEDIATELY, while the launched subagent is still running (real-CLI-verified
 *   cycle). Settling there marks the session idle/NEED_ACTION, so the
 *   subagent's later output and the model's promised followup summary land
 *   outside any turn and the "done" state lies.
 *
 * Driven through the real UI against the real server + mock CLI's
 * `hold-turn-test` scenario, which emits exactly that lifecycle INCLUDING the
 * early trailing idle and, deliberately, NO idle after the followup result —
 * so it also pins the followup-result settle lane (a lost trailing idle must
 * not wedge the hold). Reverting the #870 port in
 * src/providers/claude-code-session.ts makes the mid-hold status assertion fail
 * (session flips idle while the subagent is live).
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { WebSocket } from 'ws'
import { expect, test, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { REAL_PANEL, draftComposer, openDraftOnCwd } from './draft-helpers'
import { selectSection, showMoreUntil } from './todo-panel-helpers'
import { expectHandedBackToRead, isolateUiPrefsContext, presetPanelDesign } from './status-section-helpers'
import { sessionResultPhase } from '../../../src/core/phase'
import { expectPanelRunning } from './session-header-labels-helpers'
import { dropFakes } from './route-teardown'

// The unread dot; a row that needs the user carries an attention mark with the same base class.
const UNREAD_DOT = '.task-unread-dot:not(.task-attention-dot)'
const SCREENSHOT_DIR = process.env.PW_SCREENSHOT_DIR ?? '/tmp/session-hold-turn-subagents'
const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)

/** The followup summary the mock CLI streams AFTER the early result+idle. */
const FOLLOWUP_SUMMARY = 'The background agent finished its verification pass.'
const HOLD_PROMPT = `hold-turn-test:${FOLLOWUP_SUMMARY}`

let fixtureRoot = ''
const densityTaskIds: string[] = []
const densityProject = `Status checks ${Date.now()}`

// The tests share one set of tasks and one server; fullyParallel is forbidden because it would create the data twice and cross-edit it.
test.describe.configure({ mode: 'serial' })

// These checks follow a tier card's needs-action class as the task moves;
// By project keeps that card in its tier (Flat, the default, would move a task that
// needs you into the Needs you section above the tiers).
test.beforeEach(async ({ context }) => {
  await isolateUiPrefsContext(context)
  await presetPanelDesign(context, 'project')
})
test.use({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: 1 })

test.beforeAll(async ({ request }) => {
  test.setTimeout(120_000)
  ;({ fixtureRoot } = await discoverBrowserFixture(TEST_PORT))
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true })
  let index = 0
  for (const [tier, count] of [['focus', 21], ['satellite', 50], ['wait', 34]] as const) {
    for (let i = 0; i < count; i++, index++) {
      const response = await request.post('/api/tasks', {
        data: {
          title: `Status board ${index + 1}: verify background work and followup delivery`,
          project: densityProject, pinned: true, focus_tier: tier,
        },
      })
      expect(response.status()).toBe(201)
      const { task } = await response.json()
      densityTaskIds.push(task.id)
      const phase = index < 6 ? 'IN_PROGRESS' : index < 11 ? 'NEED_ACTION' : index < 25 ? 'COMPLETE' : 'TODO'
      if (phase !== 'TODO') {
        const updated = await request.patch(`/api/tasks/${task.id}`, { data: { phase } })
        expect(updated.ok()).toBe(true)
      }
    }
  }
  const response = await request.get(`/api/tasks?working_set=true&project=${encodeURIComponent(densityProject)}`)
  expect(response.ok()).toBe(true)
  const { tasks, truncated } = await response.json()
  expect(truncated).toBe(false)
  expect(tasks).toHaveLength(105)
  for (const [phase, count] of [['TODO', 80], ['NEED_ACTION', 5], ['COMPLETE', 14], ['IN_PROGRESS', 6]]) {
    expect(tasks.filter((task: { phase: string }) => task.phase === phase)).toHaveLength(count)
  }
})

test.afterEach(async ({ page }) => {
  await dropFakes(page, { wait: true })
})

test.afterAll(async ({ request }) => {
  test.setTimeout(120_000)
  for (const id of densityTaskIds) {
    const response = await request.delete(`/api/tasks/${id}?force=true`)
    expect(response.ok()).toBe(true)
  }
})

/**
 * Open a draft session column on a real fixture cwd (Claude engine).
 *
 * The launcher moved: "+" grows a draft column and its cwd pill hosts the same
 * folder picker. The draft morphs into the pending → real column in place, so
 * every session assertion below is untouched.
 */
async function openHome(page: Page): Promise<void> {
  await page.setContent(`<a href="http://localhost:${TEST_PORT}/">Open Walnut</a>`)
  await page.getByRole('link', { name: 'Open Walnut', exact: true }).click()
  await page.waitForLoadState('load') // the dev server holds load until the console's modules are in
  await expect(page.locator('.main-page')).toBeVisible({ timeout: 45_000 })
  if (process.env.PW_BUILT_SPA === '1') {
    await expect(page.locator('script[src^="/assets/"]')).toHaveCount(1)
    await expect(page.locator('script[src*="/@vite/client"]')).toHaveCount(0)
  }
}

async function openQuickStart(page: Page): Promise<void> {
  await openHome(page)
  // Claude Code on purpose: every case here drives the mock Claude CLI (its permission card says
  // Allow), and the shared folder otherwise starts on its last launch's engine (engine-matrix.spec.ts
  // leaves DeepSeek Harness, whose card says Allow once).
  await openDraftOnCwd(page, `${fixtureRoot}/projects/walnut`, { engine: 'Claude' })
}

/** Send a prompt through the draft's composer and return the created task id. */
async function sendQuickStart(page: Page, prompt: string): Promise<string> {
  const quickStartResponse = page.waitForResponse((response) =>
    response.request().method() === 'POST'
      && new URL(response.url()).pathname === '/api/sessions/quick-start')
  const input = draftComposer(page)
  await input.fill(prompt)
  await input.press('Enter')
  const quickStart = await quickStartResponse
  expect(quickStart.status()).toBe(200)
  const { taskId } = await quickStart.json() as { taskId: string }
  return taskId
}

async function sessionIdForTask(page: Page, taskId: string): Promise<string> {
  let sessions: Array<{ claudeSessionId: string }> = []
  await expect.poll(async () => {
    const response = await page.request.get(`/api/sessions/task/${taskId}`)
    sessions = ((await response.json()) as { sessions: typeof sessions }).sessions
    return sessions.length
  }, { timeout: 20_000 }).toBe(1)
  return sessions[0].claudeSessionId
}

async function processStatus(page: Page, sessionId: string): Promise<string> {
  const response = await page.request.get(`/api/sessions/${sessionId}`)
  expect(response.ok()).toBe(true)
  return ((await response.json()) as { session: { process_status: string } }).session.process_status
}

test('a spawned reservation joins snapshot tracking before its first turn ends', async ({ page }, testInfo) => {
  const errors: string[] = []
  const failedResponses: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('response', response => {
    if (response.status() >= 400) failedResponses.push(`${response.status()} ${response.url()}`)
  })
  await openQuickStart(page)
  const taskId = await sendQuickStart(page, 'slow:8000 snapshot-clean-turn:Reservation tracking verified')
  const sessionId = await sessionIdForTask(page, taskId)
  const panel = page.locator(`${REAL_PANEL}[data-session-id="${sessionId}"]`)
  await expect(panel).toBeVisible()
  const read = async () => {
    const response = await page.request.get(`/api/sessions/${sessionId}`)
    expect(response.ok()).toBe(true)
    return (await response.json()).session
  }
  await expect.poll(async () => (await read()).pid).toBeGreaterThan(1)
  const started = await read()
  expect(started.process_status).toBe('running')
  expect(started.status_reason).not.toBe('awaiting_spawn')
  const runningTask = await page.request.get(`/api/tasks/${taskId}`)
  expect(runningTask.ok()).toBe(true)
  const running = (await runningTask.json()).task
  expect(running.phase).toBe('IN_PROGRESS')
  await selectSection(page, running.focus_tier === 'focus' ? 'Focus' : 'Satellite')
  const card = page.locator(`.todo-pinned-section:not(.todo-pinned-section-recent) [data-task-id="${taskId}"]`)
  await expect(card).toBeVisible()
  await expect(card).not.toHaveClass(/needs-action/)
  await card.scrollIntoViewIfNeeded()
  await expect(card).toBeInViewport()
  // The header has no status badge (2026-11-02): a running panel offers Stop.
  await expectPanelRunning(panel, true)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/reservation-${testInfo.project.name}-started.png` })

  await expect.poll(async () => (await read()).process_status, { timeout: 20000 }).toBe('idle')
  const settled = await read()
  expect(settled.status_reason).not.toBe('awaiting_spawn')
  expect(settled.consumedOffset).toBeGreaterThan(0)
  await expect.poll(async () => {
    const response = await page.request.get(`/api/tasks/${taskId}`)
    expect(response.ok()).toBe(true)
    return (await response.json()).task.phase
  }).toBe(sessionResultPhase('IN_PROGRESS'))
  await expectHandedBackToRead(page, taskId, card)
  await expectPanelRunning(panel, false)
  await expect(panel.getByText('Reservation tracking verified', { exact: true }).first()).toBeVisible()
  await page.screenshot({ path: `${SCREENSHOT_DIR}/reservation-${testInfo.project.name}-settled.png` })

  const composer = panel.locator('.chat-input-textarea')
  await composer.fill('slow:300 snapshot-clean-turn:Followup stayed on the original process')
  await composer.press('Enter')
  await expect(panel.getByText('Followup stayed on the original process', { exact: true }).first()).toBeVisible()
  await expect.poll(async () => (await read()).process_status).toBe('idle')
  expect((await read()).pid).toBe(started.pid)
  await expectHandedBackToRead(page, taskId, card)
  await expect(panel.locator('.rich-app-building')).toHaveCount(0)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/reservation-${testInfo.project.name}-followup.png` })
  const evidence = JSON.stringify({ started, settled, final: await read(), failedResponses, errors,
    scripts: await page.locator('script[src]').evaluateAll(nodes => nodes.map(node => node.getAttribute('src'))),
  })
  await fs.writeFile(`${SCREENSHOT_DIR}/reservation-${testInfo.project.name}-state.json`, evidence)
  await testInfo.attach('reservation-state', { body: evidence, contentType: 'application/json' })
  expect(failedResponses).toEqual([])
  expect(errors).toEqual([])
})

test('a resumed background agent stays running until its new invocation ends', async ({ page }) => {
  await openQuickStart(page)
  const taskId = await sendQuickStart(page, 'resumed-background-agent-test')
  const sessionId = await sessionIdForTask(page, taskId)
  const panel = page.locator(`${REAL_PANEL}[data-session-id="${sessionId}"]`)
  await expect(panel.getByText('The same background agent is running its second verification pass.', { exact: false }).first()).toBeVisible()
  const backgroundWorking = panel.getByRole('button', { name: '1 subagent is working…' })
  await expect(backgroundWorking).toBeVisible()
  await expect(panel.getByText('Waiting for response…', { exact: true })).toHaveCount(0)
  await backgroundWorking.click()
  await expect(page.locator('.bg-task-row-running')).toContainText('Second verification pass')
  await page.keyboard.press('Escape')
  expect(await processStatus(page, sessionId)).toBe('running')
  const taskResponse = await page.request.get(`/api/tasks/${taskId}`)
  expect(taskResponse.ok()).toBe(true)
  expect((await taskResponse.json()).task.phase).toBe('IN_PROGRESS')
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    expect(await processStatus(page, sessionId)).toBe('running')
    await page.waitForTimeout(200)
  }
  await page.screenshot({ path: `${SCREENSHOT_DIR}/resumed-agent-running.png` })
  await expect(panel.getByText('The second verification pass is complete.', { exact: false }).first()).toBeVisible({ timeout: 20000 })
  await expect.poll(() => processStatus(page, sessionId)).toBe('idle')
  await expect.poll(async () => {
    const response = await page.request.get(`/api/tasks/${taskId}`)
    expect(response.ok()).toBe(true)
    return (await response.json()).task.phase
  }).toBe(sessionResultPhase('IN_PROGRESS'))
  await expectHandedBackToRead(page, taskId, page.locator(`[data-task-id="${taskId}"]`).first())
  await expect(page.getByText("A session's summary couldn't be parsed", { exact: true })).toHaveCount(0)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/resumed-agent-finished.png` })
})

test('turn stays open across the early result+idle and completes with the followup summary', async ({ page }) => {
  test.setTimeout(90_000)

  await openQuickStart(page)
  const taskId = await sendQuickStart(page, HOLD_PROMPT)
  const sessionId = await sessionIdForTask(page, taskId)

  // Phase 1 — the mock emitted the user result AND its trailing idle in the
  // first batch, with the subagent still live. THE ASSERTION THIS SPEC EXISTS
  // FOR: the session must NOT settle there. Pre-#870 the idle handler (or the
  // result handler) would flip process_status to idle here.
  // The launch text streams immediately; wait for it so we know the first
  // batch (assistant + result + idle) has been processed before judging.
  const panel = page.locator(`${REAL_PANEL}[data-session-id="${sessionId}"]`)
  await expect(panel).toBeVisible({ timeout: 20_000 })
  await expect(panel.getByText('Launching a background agent', { exact: false }).first())
    .toBeVisible({ timeout: 20_000 })
  expect(await processStatus(page, sessionId)).toBe('running')
  await expect(panel.getByRole('button', { name: '1 subagent is working…' })).toBeVisible()
  await page.screenshot({ path: `${SCREENSHOT_DIR}/held-open-mid-subagent.png`, fullPage: true })

  // Phase 2 — subagent terminal + followup summary + followup result (NO
  // trailing idle after it). The turn must complete WITH the summary visible.
  await expect(panel.getByText(FOLLOWUP_SUMMARY, { exact: false }).first())
    .toBeVisible({ timeout: 30_000 })
  await expect.poll(() => processStatus(page, sessionId), { timeout: 20_000 })
    .toMatch(/idle|stopped/)
  await expect.poll(async () => {
    const response = await page.request.get(`/api/tasks/${taskId}`)
    expect(response.ok()).toBe(true)
    return (await response.json()).task.phase
  }).toBe('NEED_ACTION')
  await page.screenshot({ path: `${SCREENSHOT_DIR}/completed-with-summary.png`, fullPage: true })
})

test('an error does not hand back a task with a live background command, and the next send still works', async ({ page }) => {
  test.setTimeout(90_000)
  const endedSessions = new Set<string>()
  page.on('websocket', (socket) => socket.on('framereceived', ({ payload }) => {
    try {
      const event = JSON.parse(String(payload))
      if (event.type === 'event' && event.name === 'session:ended') endedSessions.add(event.data.sessionId)
    } catch {}
  }))
  await openQuickStart(page)
  const taskId = await sendQuickStart(page, 'backgrounded-error-test')
  const sessionId = await sessionIdForTask(page, taskId)
  const panel = page.locator(`${REAL_PANEL}[data-session-id="${sessionId}"]`)
  await expect(panel.getByText('Started a detached background command', { exact: false }).first()).toBeVisible()

  await expect.poll(async () => {
    const response = await page.request.get(`/api/sessions/${sessionId}`)
    expect(response.ok()).toBe(true)
    return (await response.json()).session.consumedOffset ?? 0
  }).toBeGreaterThan(0)
  await expect.poll(() => endedSessions.has(sessionId)).toBe(true)
  await expect.poll(async () => {
    const response = await page.request.get('/api/notifications')
    expect(response.ok()).toBe(true)
    const { feed } = await response.json()
    return feed.some((item: { kind: string; severity: string; sessionId?: string; dedupKey: string }) =>
      item.kind === 'operation-error' && item.severity === 'error'
        && item.sessionId === sessionId && item.dedupKey === `error:session:${sessionId}:runtime`)
  }).toBe(true)
  await expect.poll(() => processStatus(page, sessionId)).toBe('running')
  const taskResponse = await page.request.get(`/api/tasks/${taskId}`)
  expect(taskResponse.ok()).toBe(true)
  const { task } = await taskResponse.json()
  expect(task.phase).toBe('IN_PROGRESS')
  expect(task.session_id).toBe(sessionId)
  // The header has no status badge any more (2026-11-02), and no turn streams here (only the
  // background command runs), so the panel shows no Stop: the card's live circle below is the
  // surface that says the process still runs.
  await selectSection(page, task.focus_tier === 'focus' ? 'Focus' : 'Satellite')
  const card = page.locator(`.todo-pinned-section:not(.todo-pinned-section-recent) [data-task-id="${taskId}"]`)
  await expect(card.locator('.task-circle-running')).toBeVisible()
  await expect(card).not.toHaveClass(/todo-pinned-card-needs-action/)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/error-with-live-background.png` })

  const composer = panel.locator('.chat-input-textarea')
  await composer.fill('check background status')
  await composer.press('Enter')
  await expect(panel.getByText('Status checked; background command is still running.', { exact: false }).first()).toBeVisible()
  await expect.poll(() => processStatus(page, sessionId)).toBe('running')
  const stillRunning = await page.request.get(`/api/tasks/${taskId}`)
  expect(stillRunning.ok()).toBe(true)
  expect((await stillRunning.json()).task.phase).toBe('IN_PROGRESS')
  await expect(card.locator('.task-circle-running')).toBeVisible()
  await expect(card).not.toHaveClass(/todo-pinned-card-needs-action/)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/background-across-next-turn.png` })
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  if (TEST_PORT === 3456 || !/^(dist-home-|walnut-pw-)/.test(path.basename(walnutHome))) {
    throw new Error('Live-adopt probe requires an isolated fixture')
  }
  // The daemon this session runs on: the fixture's MockDaemon, or the real local one when the
  // fixture runs without it (PW_NO_MOCK_DAEMON=1). Asking the other one starts a second CLI.
  const portFile = await fs.access(path.join(walnutHome, 'mock-daemon.port')).then(() => 'mock-daemon.port', () => 'daemon/daemon.port')
  const daemonPort = Number(await fs.readFile(path.join(walnutHome, portFile), 'utf8'))
  const beforeAdopt = await page.request.get(`/api/sessions/${sessionId}`)
  expect(beforeAdopt.ok()).toBe(true)
  const oldPid = (await beforeAdopt.json()).session.pid
  const ws = new WebSocket(`ws://127.0.0.1:${daemonPort}`)
  try {
    const adopted = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Live-adopt probe timed out')), 10_000)
      ws.once('error', (error) => { clearTimeout(timer); reject(error) })
      ws.on('message', (data) => {
        const event = JSON.parse(String(data))
        if (event.id !== 1) return
        clearTimeout(timer)
        resolve(event)
      })
      ws.once('open', () => ws.send(JSON.stringify({
        id: 1, cmd: 'start', sid: sessionId, args: [process.execPath, path.resolve(import.meta.dirname, '../../providers/mock-claude.mjs')],
        cwd: `${fixtureRoot}/projects/walnut`, resume: true, message: '', deferMessage: true,
      })))
    })
    expect(adopted).toMatchObject({ ok: true, adopted: true, pid: oldPid })
  } finally {
    ws.close()
  }
  await expect.poll(() => processStatus(page, sessionId)).toBe('running')
  await composer.fill('finish the background check')
  await composer.press('Enter')
  await expect(panel.getByText('Background check finished; followup received.', { exact: false }).first())
    .toBeVisible({ timeout: 30_000 })
  await expect.poll(() => processStatus(page, sessionId)).toBe('idle')
  await expect.poll(async () => {
    const response = await page.request.get(`/api/tasks/${taskId}`)
    expect(response.ok()).toBe(true)
    return (await response.json()).task.phase
  }).toBe('NEED_ACTION')
  await expect(card.locator('.task-circle-running')).toHaveCount(0)
  await expectHandedBackToRead(page, taskId, card)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/background-drained-followup.png` })
})

test('a late session hint cannot erase a red task row, but committed task changes can', async ({ page }) => {
  const taskId = densityTaskIds[6]
  const sessionId = 'phase-hint-fixture'
  let socket: import('@playwright/test').WebSocketRoute | undefined
  await page.routeWebSocket(/\/ws(?:\?|$)/, (route) => {
    socket = route
    route.connectToServer()
  })
  await page.route('**/api/tasks?**', async (route) => {
    const response = await route.fetch()
    expect(response.ok()).toBe(true)
    const body = await response.json()
    body.tasks = body.tasks.map((task: { id: string }) => task.id === taskId
      ? { ...task, session_id: sessionId } : task)
    await route.fulfill({ response, json: body })
  })
  await openHome(page)
  await selectSection(page, 'Focus')
  const card = page.locator(`.todo-pinned-section:not(.todo-pinned-section-recent) [data-task-id="${taskId}"]`)
  await expect(card).toBeVisible()
  await expect(card).toHaveClass(/todo-pinned-card-needs-action/)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/red-before-session-hint.png` })
  await expect.poll(() => Boolean(socket)).toBe(true)
  socket!.send(JSON.stringify({
    type: 'event', name: 'session:status-changed', seq: Date.now(),
    data: { sessionId, taskId, phase: 'IN_PROGRESS', process_status: 'idle' },
  }))
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/red-after-session-hint.png` })
  await expect(card).toHaveClass(/todo-pinned-card-needs-action/)
  // The class is the red row; Home's quiet navigation rail paints it with no fill by design
  // (home-navigation.css, 2026-09-22), so its colour is no signal here.
  const persisted = await page.request.get(`/api/tasks/${taskId}`)
  expect(persisted.ok()).toBe(true)
  expect((await persisted.json()).task.phase).toBe('NEED_ACTION')
  for (const phase of ['IN_PROGRESS', 'NEED_ACTION'] as const) {
    const updated = await page.request.patch(`/api/tasks/${taskId}`, { data: { phase } })
    expect(updated.ok()).toBe(true)
    if (phase === 'IN_PROGRESS') await expect(card).not.toHaveClass(/todo-pinned-card-needs-action/)
    else await expect(card).toHaveClass(/todo-pinned-card-needs-action/)
  }
  const read = await page.request.patch(`/api/tasks/${taskId}`, { data: { unread: false } })
  expect(read.ok()).toBe(true)
  await expect(card).toHaveClass(/todo-pinned-card-needs-action/)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/red-retained-after-read.png` })
  // Mark complete draws at once and writes after (useTasks setPhase): read the server once it took it.
  const closed = page.waitForResponse((r) => r.request().method() !== 'GET' && new URL(r.url()).pathname.startsWith(`/api/tasks/${taskId}`) && r.ok())
  await card.getByRole('button', { name: 'Mark complete', exact: true }).click()
  await expect(card).toHaveClass(/todo-pinned-card-done/)
  await closed
  const completed = await page.request.get(`/api/tasks/${taskId}`)
  expect(completed.ok()).toBe(true)
  socket!.send(JSON.stringify({
    type: 'event', name: 'task:updated', seq: Date.now(),
    data: { task: { ...(await completed.json()).task, session_id: sessionId } },
  }))
  socket!.send(JSON.stringify({
    type: 'event', name: 'session:status-changed', seq: Date.now(),
    data: { sessionId, taskId, phase: 'IN_PROGRESS', process_status: 'running' },
  }))
  await page.waitForTimeout(300)
  await expect(card).toHaveClass(/todo-pinned-card-done/)
  await expect(card).not.toHaveClass(/todo-pinned-card-needs-action/)
})

test('red task rows stay current across tiers, reading races, and reconnects', async ({ page }) => {
  test.setTimeout(60_000)
  const sockets: import('@playwright/test').WebSocketRoute[] = []
  await page.routeWebSocket(/\/ws(?:\?|$)/, (route) => {
    sockets.push(route)
    route.connectToServer()
  })
  await openHome(page)
  await expect.poll(() => sockets.length).toBe(1)
  // 71 and 94 are stored under the retired `wait` tier (an older client's value): they read as
  // Satellite, the tier they are drawn in now.
  for (const [tier, index] of [['Focus', 6], ['Satellite', 26], ['Satellite', 71], ['Satellite', 94]] as const) {
    const id = densityTaskIds[index]
    const update = await page.request.patch(`/api/tasks/${id}`, { data: { phase: 'NEED_ACTION', unread: true } })
    expect(update.ok()).toBe(true)
    await selectSection(page, tier)
    const section = page.locator('.todo-pinned-section:not(.todo-pinned-section-recent)')
    const card = section.locator(`[data-task-id="${id}"]`)
    // Satellite holds its 50 tasks and the 34 legacy ones: a long tier may draw in batches.
    await showMoreUntil(section, card)
    await expect(card).toHaveClass(/todo-pinned-card-needs-action/)
    await expect(card.locator(UNREAD_DOT)).toBeVisible()
    await card.locator('.todo-pinned-title').click()
    await expect(card.locator(UNREAD_DOT)).toHaveCount(0)
    await expect(card).toHaveClass(/todo-pinned-card-needs-action/)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/red-read-${tier.toLowerCase()}-${index}.png` })
  }

  const id = densityTaskIds[6]
  await selectSection(page, 'Focus')
  const card = page.locator(`.todo-pinned-section:not(.todo-pinned-section-recent) [data-task-id="${id}"]`)
  const reset = await page.request.patch(`/api/tasks/${id}`, { data: { phase: 'IN_PROGRESS', unread: true } })
  expect(reset.ok()).toBe(true)
  await expect(card).not.toHaveClass(/todo-pinned-card-needs-action/)
  await expect(card.locator(UNREAD_DOT)).toBeVisible()
  let releaseRead!: () => void
  const holdRead = new Promise<void>((resolve) => { releaseRead = resolve })
  let readStarted = false
  await page.route(`**/api/tasks/${id}`, async (route) => {
    if (route.request().method() !== 'PATCH' || route.request().postDataJSON()?.unread !== false) {
      await route.continue()
      return
    }
    readStarted = true
    await holdRead
    await route.continue()
  })
  try {
    await card.locator('.todo-pinned-title').click()
    await expect.poll(() => readStarted).toBe(true)
    const settled = await page.request.patch(`/api/tasks/${id}`, { data: { phase: 'NEED_ACTION', unread: true } })
    expect(settled.ok()).toBe(true)
    await expect(card).toHaveClass(/todo-pinned-card-needs-action/)
  } finally {
    releaseRead()
  }
  await expect(card.locator(UNREAD_DOT)).toHaveCount(0)
  await expect(card).toHaveClass(/todo-pinned-card-needs-action/)

  const firstSocket = sockets[0]
  await firstSocket.close({ code: 1012, reason: 'test reconnect' })
  const offlineUpdate = await page.request.patch(`/api/tasks/${id}`, { data: { phase: 'IN_PROGRESS' } })
  expect(offlineUpdate.ok()).toBe(true)
  await expect.poll(() => sockets.length, { timeout: 15_000 }).toBeGreaterThan(1)
  await expect(card).not.toHaveClass(/todo-pinned-card-needs-action/)
  const handback = await page.request.patch(`/api/tasks/${id}`, { data: { phase: 'NEED_ACTION' } })
  expect(handback.ok()).toBe(true)
  await expect(card).toHaveClass(/todo-pinned-card-needs-action/)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/red-after-reconnect.png` })
})

test('a plain turn with no subagents still completes instantly (no added latency)', async ({ page }) => {
  test.setTimeout(60_000)

  // Upstream's no-regression check: turns that spawned nothing settle at their
  // result — the hold must never tax a normal prompt.
  await openQuickStart(page)
  const taskId = await sendQuickStart(page, 'plain hold-port control message')
  const sessionId = await sessionIdForTask(page, taskId)

  const panel = page.locator(`${REAL_PANEL}[data-session-id="${sessionId}"]`)
  await expect(panel).toBeVisible({ timeout: 20_000 })
  await expect(panel.getByText('I processed your message', { exact: false }).first())
    .toBeVisible({ timeout: 25_000 })
  await expect.poll(() => processStatus(page, sessionId), { timeout: 20_000 })
    .toMatch(/idle|stopped/)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/plain-turn-control.png`, fullPage: true })
  await expect.poll(() => processStatus(page, sessionId), { timeout: 20_000 }).toBe('stopped')
  const composer = panel.locator('.chat-input-textarea')
  await composer.fill('resume confirmation check')
  await composer.press('Enter')
  await expect(panel.getByText('I processed your message: resume confirmation check', { exact: false }).first()).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => processStatus(page, sessionId), { timeout: 20_000 }).toBe('stopped')
  await expect.poll(async () => {
    const response = await page.request.get(`/api/tasks/${taskId}`)
    expect(response.ok()).toBe(true)
    return (await response.json()).task.phase
  }).toBe('NEED_ACTION')
  await page.screenshot({ path: `${SCREENSHOT_DIR}/cold-resume-completed.png` })
})

test('permission, question, and plan decisions stay red while waiting and settle after the real FIFO reply', async ({ page }) => {
  test.setTimeout(120_000)
  let spawnMode = 'default'
  const settledSessions: string[] = []
  await page.route('**/api/sessions/quick-start', (route) => route.continue({
    postData: JSON.stringify({ ...route.request().postDataJSON(), mode: spawnMode }),
  }))
  for (const [toolName, mode, decision] of [
    ['Bash', 'default', 'allow'], ['Bash', 'default', 'deny'],
    ['AskUserQuestion', 'bypass', 'Staging'], ['ExitPlanMode', 'plan', 'allow'],
  ]) {
    spawnMode = mode
    await openQuickStart(page)
    const taskId = await sendQuickStart(page, `status-permission-test:${toolName}`)
    const sessionId = await sessionIdForTask(page, taskId)
    const panel = page.locator(`${REAL_PANEL}[data-session-id="${sessionId}"]`)
    const taskResponse = await page.request.get(`/api/tasks/${taskId}`)
    expect(taskResponse.ok()).toBe(true)
    const { task } = await taskResponse.json()
    await selectSection(page, task.focus_tier === 'focus' ? 'Focus' : 'Satellite')
    const card = page.locator(`.todo-pinned-section:not(.todo-pinned-section-recent) [data-task-id="${taskId}"]`)
    const permission = panel.locator('.permission-request-card').filter({ has: page.getByRole('button', { name: toolName === 'AskUserQuestion' ? 'Submit' : 'Allow', exact: true }) })
    await expect(permission).toBeVisible({ timeout: 20_000 })
    for (const settledId of settledSessions) {
      await expect(page.locator(`${REAL_PANEL}[data-session-id="${settledId}"] .permission-request-actions button`)).toHaveCount(0)
    }
    await expect.poll(() => processStatus(page, sessionId)).toBe('running')
    // Waiting reads as the open permission card itself (the header has no status badge).
    await expect(permission).toBeVisible()
    await expect(card).toHaveClass(/todo-pinned-card-needs-action/)
    await page.screenshot({ path: `${SCREENSHOT_DIR}/waiting-${toolName}-${decision}.png` })
    if (toolName === 'AskUserQuestion') {
      await permission.getByRole('button', { name: /Staging/ }).click()
      await permission.getByRole('button', { name: 'Submit', exact: true }).click()
    } else {
      await permission.getByRole('button', { name: decision === 'allow' ? 'Allow' : 'Deny', exact: true }).click()
    }
    await expect(panel.getByText(`${toolName} decision received: ${decision}`, { exact: false }).first()).toBeVisible()
    await expect.poll(() => processStatus(page, sessionId)).toBe('idle')
    await expect(panel.locator('.permission-request-actions button')).toHaveCount(0)
    settledSessions.push(sessionId)
    // The decision answered, the turn ends and hands back: a result to read, not an ask.
    await expectHandedBackToRead(page, taskId, card)
  }
  await page.screenshot({ path: `${SCREENSHOT_DIR}/permission-decisions-settled.png` })
})

test('waiting follows the versioned status when session details arrive after permission events', async ({ page, context }) => {
  test.setTimeout(90_000)
  await page.route('**/api/sessions/quick-start', (route) => route.continue({
    postData: JSON.stringify({ ...route.request().postDataJSON(), mode: 'default' }),
  }))
  await openQuickStart(page)
  const taskId = await sendQuickStart(page, 'snapshot-clean-turn:Ready for permission checks.')
  const sessionId = await sessionIdForTask(page, taskId)
  const panel = page.locator(`${REAL_PANEL}[data-session-id="${sessionId}"]`)
  await expect.poll(() => processStatus(page, sessionId)).toBe('idle')
  const observer = await context.newPage()
  const observerPanel = observer.locator(`${REAL_PANEL}[data-session-id="${sessionId}"]`)
  const sessionUrl = `**/api/sessions/${sessionId}`
  let release = () => {}
  try {
    for (const stage of ['request', 'resolved'] as const) {
      const response = await page.request.get(`/api/sessions/${sessionId}`)
      expect(response.ok()).toBe(true)
      const snapshot = await response.json()
      expect(Boolean(snapshot.session.pendingPermission)).toBe(stage === 'resolved')
      await observer.route('**/api/sessions/status?*', (route) => route.fulfill({ json: { statuses: {} } }))
      const gate = new Promise<void>((resolve) => { release = resolve })
      let held = 0
      await observer.route(sessionUrl, async (route) => {
        held++
        await gate
        await route.fulfill({ json: snapshot })
      })
      if (stage === 'request') {
        await observer.setContent(`<a href="http://localhost:${TEST_PORT}/sessions?id=${sessionId}">Open session</a>`)
        await observer.getByRole('link', { name: 'Open session', exact: true }).click()
        await observer.waitForLoadState('load')
      } else {
        await observer.reload()
      }
      await expect(observerPanel.locator('.session-panel-badge', { hasText: 'Loading…' })).toBeVisible()
      await expect.poll(() => held).toBeGreaterThan(0)
      if (stage === 'request') {
        await panel.locator('.chat-input-textarea').fill('status-permission-test:Bash')
        await panel.locator('.chat-input-textarea').press('Enter')
        await expect(observerPanel.locator('.permission-request-card').getByRole('button', { name: 'Allow', exact: true })).toBeVisible()
      } else {
        await expect(observerPanel.locator('.permission-request-card').getByRole('button', { name: 'Allow', exact: true })).toBeVisible()
        await panel.locator('.permission-request-card').getByRole('button', { name: 'Allow', exact: true }).click()
        await expect(observerPanel.getByText('Bash decision received: allow', { exact: false }).first()).toBeVisible()
        await expect.poll(() => processStatus(page, sessionId)).toBe('idle')
      }
      release()
      await observer.unrouteAll({ behavior: 'wait' })
      await expect(observerPanel.locator('.session-panel-badge', { hasText: 'Loading…' })).toHaveCount(0)
      // The header has no status badge: Waiting is the open permission card, Idle a panel with no Stop.
      if (stage === 'request') await expect(observerPanel.locator('.permission-request-card').getByRole('button', { name: 'Allow', exact: true })).toBeVisible()
      else await expectPanelRunning(observerPanel, false)
      if (stage === 'resolved') {
        await expect(observerPanel.locator('.permission-request-card').getByRole('button', { name: 'Allow', exact: true })).toHaveCount(0)
      }
      const taskResponse = await page.request.get(`/api/tasks/${taskId}`)
      expect(taskResponse.ok()).toBe(true)
      const { task } = await taskResponse.json()
      expect(task.phase).toBe('NEED_ACTION')
      await selectSection(observer, task.focus_tier === 'focus' ? 'Focus' : 'Satellite')
      const observerCard = observer.locator(`.todo-pinned-section:not(.todo-pinned-section-recent) [data-task-id="${taskId}"]`)
      // The open permission is an ask (red); once answered, the turn hands back a result to read.
      if (stage === 'request') await expect(observerCard).toHaveClass(/todo-pinned-card-needs-action/)
      else await expectHandedBackToRead(observer, taskId, observerCard)
      await observer.screenshot({ path: `${SCREENSHOT_DIR}/permission-late-details-${stage}.png` })
    }
  } finally {
    release()
    await observer.unrouteAll({ behavior: 'wait' })
    await observer.close()
  }
})

// routeWebSocket opens the page-side connection first, so this checks that a late connection heals itself and does not assert a connection count.
test('a cold Home whose socket connects late still paints the hand-back red', async ({ page }) => {
  test.setTimeout(90_000)
  // Index 0: focus tier, seeded IN_PROGRESS (so not red, no dot) and untouched
  // by every other test in this file.
  const taskId = densityTaskIds[0]
  let allowServer = false
  let serverConnects = 0
  await page.routeWebSocket(/\/ws(?:\?|$)/, (route) => {
    if (!allowServer) {
      route.close()
      return
    }
    serverConnects++
    route.connectToServer()
  })
  await openHome(page)
  await selectSection(page, 'Focus')
  const card = page.locator(`.todo-pinned-section:not(.todo-pinned-section-recent) [data-task-id="${taskId}"]`)
  await expect(card).toBeVisible()
  await expect(card).not.toHaveClass(/todo-pinned-card-needs-action/)

  const handback = await page.request.patch(`/api/tasks/${taskId}`, { data: { phase: 'NEED_ACTION' } })
  expect(handback.ok()).toBe(true)
  const persisted = await page.request.get(`/api/tasks/${taskId}`)
  expect(persisted.ok()).toBe(true)
  const committed = (await persisted.json()).task
  expect(committed.phase).toBe('NEED_ACTION')
  expect(committed.unread).toBe(true)
  // Committed on the server, unreachable by this page: no socket carried it.
  await page.waitForTimeout(1_000)
  expect(serverConnects).toBe(0)
  await expect(card).not.toHaveClass(/todo-pinned-card-needs-action/)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/cold-open-stale-before-connect.png` })

  allowServer = true
  await expect.poll(() => serverConnects, { timeout: 45_000 }).toBeGreaterThan(0)
  await expect(card).toHaveClass(/todo-pinned-card-needs-action/, { timeout: 20_000 })
  await expect(card.locator(UNREAD_DOT)).toBeVisible()
  await page.screenshot({ path: `${SCREENSHOT_DIR}/cold-open-red-after-late-connect.png` })
})
