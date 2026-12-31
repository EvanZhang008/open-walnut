import fs from 'node:fs/promises'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { REAL_PANEL, draftComposer, openDraftOnCwd } from './draft-helpers'
import { VIEW_MODE_DEFAULT_KEY, selectPassage, switchView } from './threads-helpers'
import { dropFakes } from './route-teardown'
import { watchServerFaults } from './server-faults'

const SCREENSHOT_DIR = process.env.PW_SCREENSHOT_DIR ?? '/tmp/composer-stop-keeps-process'
const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)

/** The partial answer the mock streams before it is cut short. */
const PARTIAL_TEXT = 'Starting a long answer that will be cut short'
const LONG_TURN = 'snapshot-long-turn:60000:text'
const browserErrors = new WeakMap<Page, string[]>()
const judged = new WeakMap<Page, () => Promise<void>>()

test.beforeEach(async ({ page }) => {
  const errors: string[] = []
  browserErrors.set(page, errors)
  page.on('pageerror', (error) => errors.push(error.message))
  // The fixture's daemon has no budget evidence, so the cost block's budget read
  // answers 503 there (200 on a real host); every other 5xx still fails.
  judged.set(page, watchServerFaults(page, errors, (status, p) => status === 503 && /^\/api\/usage\/sessions\/[^/]+$/.test(p)))
})

let fixtureRoot = ''

test.describe.configure({ mode: 'serial' })
test.use({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: 1 })

test.beforeAll(async () => {
  ;({ fixtureRoot } = await discoverBrowserFixture(TEST_PORT))
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true })
})

test.afterEach(async ({ page }) => {
  await dropFakes(page, { wait: true })
  await judged.get(page)!()
  expect(browserErrors.get(page)).toEqual([])
})

async function openHome(page: Page): Promise<void> {
  await page.setContent(`<a href="http://localhost:${TEST_PORT}/">Open Walnut</a>`)
  await page.getByRole('link', { name: 'Open Walnut', exact: true }).click()
  await page.waitForLoadState('load') // the dev server holds load until the console's modules are in
  // WebKit's first load of the dev-mode SPA compiles on demand; give it room under load.
  await expect(page.locator('.main-page')).toBeVisible({ timeout: 30_000 })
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
    expect(response.ok()).toBe(true)
    sessions = ((await response.json()) as { sessions: typeof sessions }).sessions
    return sessions.length
  }, { timeout: 20_000 }).toBe(1)
  return sessions[0].claudeSessionId
}

interface SessionRecord {
  process_status: string
  status_reason?: string
  errorMessage?: string
  pid?: number
}

async function sessionRecord(page: Page, sessionId: string): Promise<SessionRecord> {
  const response = await page.request.get(`/api/sessions/${sessionId}`)
  expect(response.ok()).toBe(true)
  return ((await response.json()) as { session: SessionRecord }).session
}

/**
 * Watch the whole document for the "Resuming session..." indicator. A polling
 * locator can miss a one-frame render; the observer records the first sighting
 * and keeps it until read.
 */
async function armResumingWatch(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __resumingSeen?: number }
    w.__resumingSeen = 0
    const check = () => {
      if (document.body.innerText.includes('Resuming session')) w.__resumingSeen = (w.__resumingSeen ?? 0) + 1
    }
    const observer = new MutationObserver(check)
    observer.observe(document.body, { childList: true, subtree: true, characterData: true })
    check()
  })
}

async function resumingSightings(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { __resumingSeen?: number }).__resumingSeen ?? 0)
}

function stopButton(panel: Locator): Locator {
  return panel.getByRole('button', { name: 'Stop the running turn', exact: true })
}

/** Start a long turn from the draft column and wait until its partial answer is on screen. */
async function startLongTurnFromDraft(page: Page): Promise<{ sessionId: string; taskId: string; panel: Locator }> {
  await openHome(page)
  await openDraftOnCwd(page, `${fixtureRoot}/projects/walnut`, { engine: 'Claude' })
  const taskId = await sendQuickStart(page, LONG_TURN)
  const sessionId = await sessionIdForTask(page, taskId)
  const panel = page.locator(`${REAL_PANEL}[data-session-id="${sessionId}"]`)
  await expect(panel).toBeVisible({ timeout: 20_000 })
  await expect(panel.getByText(PARTIAL_TEXT, { exact: false }).first()).toBeVisible({ timeout: 20_000 })
  await expect(stopButton(panel)).toBeVisible()
  return { sessionId, taskId, panel }
}

/** Start another long turn on an existing panel and wait for its partial answer. */
async function startLongTurnFromPanel(panel: Locator, before: number): Promise<void> {
  const composer = panel.locator('.chat-input-textarea')
  await composer.fill(LONG_TURN)
  await composer.press('Enter')
  await expect(panel.getByText(PARTIAL_TEXT, { exact: false })).toHaveCount(before + 1, { timeout: 20_000 })
  await expect(stopButton(panel)).toBeVisible()
}

test('Tree Mode sends UUID messages into the FIFO before the running turn ends', async ({ page }) => {
  test.setTimeout(150_000)
  const sent: Array<{ sessionId: string; message: string; userUuid?: string }> = []
  page.on('websocket', (socket) => socket.on('framesent', (frame) => {
    if (typeof frame.payload !== 'string') return
    const row = JSON.parse(frame.payload)
    if (row.method === 'session:send') sent.push(row.payload)
  }))
  // Tree Mode starts once the session holds a question: answer once, ask about a
  // passage of that answer and start the long turn from the question's card (a
  // session with no question reads as Conversation Mode, where Ask here opens a
  // card, and its first question brings the mode pill), then take the pill to
  // Tree Mode, onto the question page.
  await page.addInitScript(([key]) => localStorage.setItem(key, 'stack'), [VIEW_MODE_DEFAULT_KEY])
  await openHome(page)
  await openDraftOnCwd(page, `${fixtureRoot}/projects/walnut`, { engine: 'Claude' })
  const passage = 'the release target decides the runtime'
  const taskId = await sendQuickStart(page, `snapshot-clean-turn:In short, ${passage}.`)
  const sessionId = await sessionIdForTask(page, taskId)
  const panel = page.locator(`${REAL_PANEL}[data-session-id="${sessionId}"]`)
  // The answer's row: the user's own line carries the same words once the CLI files it.
  const answerRow = '[data-message-id][data-msg-role="assistant"]'
  await expect(panel.locator(`.session-history ${answerRow} .session-msg-content`, { hasText: passage }))
    .toBeVisible({ timeout: 30_000 })
  await expect.poll(() => sessionRecord(page, sessionId).then((r) => r.process_status), { timeout: 20_000 }).toBe('idle')
  await selectPassage(page, panel, passage, answerRow)
  await page.locator('[data-testid="quote-pin-pill"] [data-testid="quote-ask-btn"]').click()
  const cardInput = panel.locator('.thread-card .thread-card-input')
  await expect(cardInput).toBeFocused()
  const asked = sent.length
  await cardInput.fill(LONG_TURN)
  await cardInput.press('Enter')
  await expect.poll(() => sent.length).toBe(asked + 1)
  expect(sent.at(-1)!.userUuid).toMatch(/^[0-9a-f-]{36}$/)
  await switchView(panel, 'stack')
  // Tree Mode shows the page before the current one too (two pages from 600px): the
  // question's page is the depth-1 one, beside Main's.
  await expect(panel.locator('.thread-stack[data-thread-depth="1"]')).toBeVisible({ timeout: 15_000 })
  await expect(panel.getByText(PARTIAL_TEXT, { exact: false }).first()).toBeVisible({ timeout: 20_000 })
  await expect(stopButton(panel)).toBeVisible()
  const pid = (await sessionRecord(page, sessionId)).pid
  const tmpBase = fixtureRoot.replace(/\/ps-fixture$/, '')
  // The CLI's stdout capture: the daemon's streams dir (either fixture layout).
  const streamPaths = [`${tmpBase}/daemon/streams/${sessionId}.jsonl`, `${tmpBase}/daemon-streams/${sessionId}.jsonl`]
  const composer = panel.locator('.chat-input-textarea').first()
  // A short send, then a long one with Unicode test data (e-acute, CJK "hello").
  const texts = ['Answer me first', `Follow-up: caf\u00e9 \u4f60\u597d ${'Keep the same runtime. '.repeat(60)}`]
  const queuedInCli = async (uuid: string) => {
    const stream = (await Promise.all(streamPaths.map((p) => fs.readFile(p, 'utf8').catch(() => '')))).join('\n')
    return stream.split('\n').filter(Boolean).some((line) => {
      try {
        const row = JSON.parse(line)
        return row.type === 'command_lifecycle' && row.command_uuid === uuid && row.state === 'queued'
      } catch { return false }
    })
  }
  for (const text of texts) {
    const count = sent.length
    await composer.fill(`snapshot-clean-turn:${text}`)
    await composer.press('Enter')
    await expect.poll(() => sent.length).toBe(count + 1)
    const payload = sent.at(-1)!
    expect(payload.sessionId).toBe(sessionId)
    // Tree Mode names every send with a uuid; that alone must not hold it back.
    expect(payload.userUuid).toMatch(/^[0-9a-f-]{36}$/)
    // The CLI itself reports the line queued behind the running turn.
    await expect.poll(() => queuedInCli(payload.userUuid!), { timeout: 10_000 }).toBe(true)
    const rec = await sessionRecord(page, sessionId)
    expect(rec.process_status).toBe('running')
    expect(rec.pid).toBe(pid)
  }
  await expect(panel.locator('.session-msg-received-badge')).toHaveCount(0, { timeout: 10_000 })
  await page.screenshot({ path: `${SCREENSHOT_DIR}/10-tree-mid-turn-delivered.png` })

  // A reload while the turn still runs does not bring a Queued badge back.
  await page.reload()
  await expect(panel).toBeVisible({ timeout: 30_000 })
  await expect(stopButton(panel)).toBeVisible({ timeout: 20_000 })
  await expect(panel.locator('.session-msg-received-badge')).toHaveCount(0)
  expect((await sessionRecord(page, sessionId)).pid).toBe(pid)

  // Stop ends the turn on the same process; the next message is answered there.
  await stopButton(panel).click()
  await expect.poll(() => sessionRecord(page, sessionId).then((r) => r.process_status), { timeout: 15_000 }).toBe('idle')
  await composer.fill('snapshot-clean-turn:after the tree stop')
  await composer.press('Enter')
  // Read from the session's history, not the question page: the mock files no
  // user line, and the page places a reply by the user line it follows, so once
  // the live block is gone the answer is on no page (2026-10-25, measured).
  await expect.poll(async () => {
    const res = await page.request.get(`/api/sessions/${sessionId}/history`)
    const body = (await res.json()) as { messages?: Array<{ role: string; text?: string }> }
    return (body.messages ?? []).some((m) => m.role === 'assistant' && m.text === 'after the tree stop')
  }, { timeout: 30_000 }).toBe(true)
  expect((await sessionRecord(page, sessionId)).pid).toBe(pid)
  await expect(panel.locator('.session-error-banner')).toHaveCount(0)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/11-tree-after-stop.png` })
})

test('Stop mid-stream keeps the process: no error banner, follow-up streams with no "Resuming session"', async ({ page }) => {
  test.setTimeout(90_000)
  const { sessionId, taskId, panel } = await startLongTurnFromDraft(page)
  await armResumingWatch(page)
  const running = await sessionRecord(page, sessionId)
  expect(running.process_status).toBe('running')
  const pidBefore = running.pid
  expect(pidBefore).toBeTruthy()
  await page.screenshot({ path: `${SCREENSHOT_DIR}/01-streaming-before-stop.png` })

  await stopButton(panel).click()

  // The turn settles as a USER STOP: idle, `turn_interrupted`, no error, same pid. The turn alone
  // runs 60 s and would end as a finished turn, never `turn_interrupted`: the reason names the stop.
  await expect.poll(() => sessionRecord(page, sessionId).then((r) => r.status_reason), { timeout: 10_000 })
    .toBe('turn_interrupted')
  const stopped = await sessionRecord(page, sessionId)
  expect(stopped.process_status).toBe('idle')
  expect(stopped.errorMessage).toBeUndefined()
  expect(stopped.pid).toBe(pidBefore)
  await expect(panel.locator('.session-error-banner')).toHaveCount(0)
  await expect(stopButton(panel)).toHaveCount(0)
  // The partial answer stays in the transcript; the user stopped it, nothing was lost.
  await expect(panel.getByText(PARTIAL_TEXT, { exact: false }).first()).toBeVisible()
  // The task is still the user's to continue, not handed back as failed.
  const afterStop = await page.request.get(`/api/tasks/${taskId}`)
  expect(afterStop.ok()).toBe(true)
  expect((await afterStop.json()).task.phase).not.toBe('ERROR')
  await page.screenshot({ path: `${SCREENSHOT_DIR}/02-after-stop-idle-no-banner.png` })

  // Follow-up on the same process: the answer streams, no "Resuming session...".
  const composer = panel.locator('.chat-input-textarea')
  await composer.fill('snapshot-clean-turn:after the stop')
  await composer.press('Enter')
  // Exact text: the answer, not the user bubble that carries the mode prefix.
  await expect(panel.getByText('after the stop', { exact: true })).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => sessionRecord(page, sessionId).then((r) => r.status_reason), { timeout: 10_000 }).toBe('turn_completed')
  const afterFollowUp = await sessionRecord(page, sessionId)
  expect(afterFollowUp.pid).toBe(pidBefore)
  expect(afterFollowUp.errorMessage).toBeUndefined()
  expect(await resumingSightings(page)).toBe(0)
  await expect(panel.locator('.session-error-banner')).toHaveCount(0)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/03-follow-up-answered-same-process.png` })
})

test('three Stop rounds in a row on one process', async ({ page }) => {
  test.setTimeout(120_000)
  const { sessionId, panel } = await startLongTurnFromDraft(page)
  await armResumingWatch(page)
  const pidBefore = (await sessionRecord(page, sessionId)).pid
  expect(pidBefore).toBeTruthy()

  for (let round = 1; round <= 3; round++) {
    await stopButton(panel).click()
    await expect.poll(() => sessionRecord(page, sessionId).then((r) => r.process_status), { timeout: 10_000 }).toBe('idle')
    const rec = await sessionRecord(page, sessionId)
    expect(rec.status_reason).toBe('turn_interrupted')
    expect(rec.pid).toBe(pidBefore)
    await expect(panel.locator('.session-error-banner')).toHaveCount(0)
    if (round < 3) await startLongTurnFromPanel(panel, round)
  }
  const composer = panel.locator('.chat-input-textarea')
  await composer.fill('snapshot-clean-turn:round three done')
  await composer.press('Enter')
  await expect(panel.getByText('round three done', { exact: true })).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => sessionRecord(page, sessionId).then((r) => r.status_reason), { timeout: 10_000 }).toBe('turn_completed')
  expect((await sessionRecord(page, sessionId)).pid).toBe(pidBefore)
  expect(await resumingSightings(page)).toBe(0)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/04-three-rounds-same-process.png` })
})

test('Stop preserves a dense partial answer and a Unicode follow-up', async ({ page }) => {
  test.setTimeout(90000)
  await openHome(page)
  await openDraftOnCwd(page, `${fixtureRoot}/projects/walnut`, { engine: 'Claude' })
  const taskId = await sendQuickStart(page, 'snapshot-long-turn:60000:dense')
  const sessionId = await sessionIdForTask(page, taskId)
  const panel = page.locator(`${REAL_PANEL}[data-session-id="${sessionId}"]`)
  await expect(panel.getByText('Section 80:', { exact: false })).toBeVisible({ timeout: 20000 })
  const pid = (await sessionRecord(page, sessionId)).pid
  await stopButton(panel).click()
  await expect.poll(() => sessionRecord(page, sessionId).then((r) => r.status_reason)).toBe('turn_interrupted')
  await expect(panel.getByText('Section 80:', { exact: false })).toBeVisible()
  const followUp = 'Unicode follow-up: café \u4f60\u597d' // CJK "hello"
  await panel.locator('.chat-input-textarea').fill(`snapshot-clean-turn:${followUp}`)
  await panel.locator('.chat-input-textarea').press('Enter')
  await expect(panel.getByText(followUp, { exact: true }).last()).toBeVisible({ timeout: 20000 })
  expect((await sessionRecord(page, sessionId)).pid).toBe(pid)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/07-dense-partial-preserved.png` })
})

test('Stop also cancels a message sent while the turn was running and hands its text back', async ({ page }) => {
  test.setTimeout(90_000)
  const { sessionId, panel } = await startLongTurnFromDraft(page)
  await armResumingWatch(page)
  const pidBefore = (await sessionRecord(page, sessionId)).pid
  expect(pidBefore).toBeTruthy()

  // Sent mid-turn, the message waits in the CLI's queue behind the running turn.
  const composer = panel.locator('.chat-input-textarea')
  await composer.fill('snapshot-clean-turn:sent while running')
  await composer.press('Enter')
  await expect(panel.getByText('sent while running', { exact: false }).first()).toBeVisible({ timeout: 10_000 })
  await expect(stopButton(panel)).toBeVisible()
  await stopButton(panel).click()

  await expect.poll(() => sessionRecord(page, sessionId).then((r) => r.status_reason), { timeout: 10_000 })
    .toBe('turn_interrupted')
  // The Stop covered the queued message too: it never gets an answer. Like Esc in
  // Claude Code, its text is back in the input and its "Delivered" bubble is gone.
  await expect(composer).toHaveValue('snapshot-clean-turn:sent while running', { timeout: 5_000 })
  await expect(panel.locator('.session-msg-delivered-badge')).toHaveCount(0)
  // Scoped to the conversation: the fixture's auto-title can also carry the text.
  await expect(panel.locator('.session-history').getByText('sent while running', { exact: false })).toHaveCount(0)
  await page.waitForTimeout(1500)
  expect((await sessionRecord(page, sessionId)).process_status).toBe('idle')
  await expect(panel.locator('.session-error-banner')).toHaveCount(0)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/08-queued-message-cancelled.png` })

  await composer.fill('snapshot-clean-turn:after the cancelled message')
  await composer.press('Enter')
  await expect(panel.getByText('after the cancelled message', { exact: true })).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => sessionRecord(page, sessionId).then((r) => r.status_reason), { timeout: 10_000 }).toBe('turn_completed')
  const rec = await sessionRecord(page, sessionId)
  expect(rec.pid).toBe(pidBefore)
  expect(await resumingSightings(page)).toBe(0)
  // Stored history agrees with the screen: the follow-up got an answer, the cancelled
  // message did not.
  const history = await page.request.get(`/api/sessions/${sessionId}/history`)
  expect(history.ok()).toBe(true)
  const answers = ((await history.json()) as { messages: Array<{ role: string; text?: string; content?: unknown }> }).messages
    .filter((m) => m.role === 'assistant').map((m) => JSON.stringify(m))
  expect(answers.some((a) => a.includes('after the cancelled message'))).toBe(true)
  expect(answers.some((a) => a.includes('sent while running'))).toBe(false)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/09-follow-up-after-cancelled-message.png` })
})

/** A small PNG with a colour of its own. */
const PICTURE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNk+M/AwMDAxAADCBYDAwAfDwEDZqHPmwAAAABJRU5ErkJggg==', 'base64')

test('Stop hands back exactly what he typed, with his picture: no notice of Walnut\'s that rode the message, no tag of his own lost', async ({ page }) => {
  test.setTimeout(120_000)
  const { sessionId, taskId, panel } = await startLongTurnFromDraft(page)
  // The task moves while its turn runs: the next message carries Walnut's place notice after his words.
  const moved = await page.request.patch(`/api/tasks/${taskId}`, { data: { project: 'Greenhouse plans' } })
  expect(moved.ok(), await moved.text()).toBe(true)

  // His own words end with a pasted tag of the same shape as Walnut's notice.
  const typed = 'snapshot-clean-turn:why does this render twice?\n\n<walnut-message kind="notification" from="Walnut" outcome="status">\npasted sample\n</walnut-message>'
  const composer = panel.locator('.chat-input-textarea')
  await composer.fill(typed)
  await panel.getByTestId('composer-file-input').setInputFiles({ name: 'seedlings.png', mimeType: 'image/png', buffer: PICTURE })
  await expect(panel.locator('.chat-image-preview')).toHaveCount(1)
  await composer.press('Enter')
  await expect(composer).toHaveValue('')
  const queued = async () => ((await (await page.request.get(`/api/v1/sessions/${sessionId}/queue`)).json()) as { messages?: Array<{ message: string }> }).messages ?? []
  await expect.poll(async () => (await queued()).map((m) => m.message).join('\n'), { timeout: 15_000 }).toContain('outcome="moved"')
  await page.screenshot({ path: `${SCREENSHOT_DIR}/10-queued-with-a-notice.png` })
  await stopButton(panel).click()

  await expect(composer).not.toHaveValue('', { timeout: 15_000 })
  await page.screenshot({ path: `${SCREENSHOT_DIR}/11-handed-back.png` })
  await expect(composer).toHaveValue(typed)
  await expect(panel.locator('.chat-attachments .chat-image-preview')).toHaveCount(1)
})

test('"Interrupt & send" from the split menu replaces the turn on the same process', async ({ page }) => {
  test.setTimeout(90_000)
  const { sessionId, panel } = await startLongTurnFromDraft(page)
  await armResumingWatch(page)
  const pidBefore = (await sessionRecord(page, sessionId)).pid
  expect(pidBefore).toBeTruthy()

  // Typing mid-turn flips the primary back to Send and grows the "▾" split menu.
  const composer = panel.locator('.chat-input-textarea')
  await composer.fill('snapshot-clean-turn:replacement question')
  await expect(stopButton(panel)).toHaveCount(0)
  await panel.getByRole('button', { name: 'More send options', exact: true }).click()
  await page.screenshot({ path: `${SCREENSHOT_DIR}/05-split-menu-open.png` })
  await page.getByRole('menuitem', { name: 'Interrupt & send' }).click()

  await expect(panel.getByText('replacement question', { exact: true })).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => sessionRecord(page, sessionId).then((r) => r.process_status), { timeout: 10_000 }).toBe('idle')
  const rec = await sessionRecord(page, sessionId)
  expect(rec.pid).toBe(pidBefore)
  expect(rec.errorMessage).toBeUndefined()
  // The clean turn's completion is the last word, not the interrupted one.
  expect(rec.status_reason).toBe('turn_completed')
  await expect(panel.locator('.session-error-banner')).toHaveCount(0)
  expect(await resumingSightings(page)).toBe(0)
  await page.screenshot({ path: `${SCREENSHOT_DIR}/06-interrupt-and-send-same-process.png` })
})
