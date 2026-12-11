/**
 * Notes that wait show in the session chat (experiment held_notes_visible). 2026-12-10: eight
 * Slack digest notes for a task that waited on the user sat held 11 to 22 hours and nobody saw
 * them, because a held note was in no chat. On a real session with real clicks:
 *  · wake=false notes from a script (the real POST /api/v1/messages) wait for the session: the
 *    chat's bottom shows one folded line "2 notes wait for this session's next message", and a
 *    third held while the chat is open makes it "3 notes ..." with no reload;
 *  · a click lists each title in full with its sender and time; a second click folds it;
 *  · a session with one note reads in the singular; once its next message carries it, the line
 *    goes away with no reload (nothing held, no line).
 * Screenshots go to HELD_NOTES_SHOTS (default test-results/held-notes-design).
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import fs from 'node:fs/promises'
import { sessionPanel } from './threads-helpers'
import { isolateUiPrefs, selectSection } from './todo-panel-helpers'

const SHOTS = process.env.HELD_NOTES_SHOTS ?? 'test-results/held-notes-design'
const SENDER = { 'x-walnut-caller-kind': 'automation', 'x-walnut-sender': 'CRON - Monitor Slack', 'x-walnut-caller-host': 'dev-desktop' }
// Generic by default (a public repo); a design run passes its own titles as a JSON list.
const NOTES: string[] = process.env.HELD_NOTES_TITLES ? JSON.parse(process.env.HELD_NOTES_TITLES) : [
  'Alex: tomorrow 9am Efficiency Offsite, first session on capacity',
  'Sam: the old alert topic is being turned off, the batch cluster next Mon-Tue',
  'Sam wrote the handover note in DOC-1234',
]
const TASK_TITLE = process.env.HELD_NOTES_TASK ?? 'Cut the build fleet use by 12/15'

async function taskWithSession(request: APIRequestContext, title: string, message: string): Promise<{ taskId: string; sessionId: string }> {
  const made = await request.post('/api/tasks', { data: { title, source: 'local', project: 'Garden' } })
  expect(made.ok()).toBe(true)
  const taskId = (await made.json()).task.id as string
  const launched = await request.post('/api/v1/sessions', { data: { cwd: '/tmp', message, taskId } })
  expect(launched.ok(), await launched.text()).toBe(true)
  const body = await launched.json()
  const sessionId = (body.sessionId ?? body.session_id ?? body.session?.claudeSessionId) as string
  expect(sessionId).toBeTruthy()
  // Its first turn ends (the mock CLI answers), so the session sits idle like the real one.
  await expect.poll(async () => {
    const r = await request.get(`/api/sessions/${sessionId}`)
    const s = (await r.json().catch(() => ({}))) as { session?: { process_status?: string; work_status?: string } }
    return s.session?.work_status ?? s.session?.process_status ?? ''
  }, { timeout: 60_000 }).not.toMatch(/^(|in_progress|starting|running)$/)
  return { taskId, sessionId }
}

const LONG_TITLE = 'Alex: the capacity review moved to Thursday 10am in the big room; bring the fleet numbers for the last two weeks and the plan for the 12/15 cut'
const LONG_SENDER = 'CRON - Monitor Slack channels for the weekly capacity digest and the on-call handover'

async function holdNote(request: APIRequestContext, taskId: string, title: string, sender = SENDER['x-walnut-sender']): Promise<void> {
  const r = await request.post('/api/v1/messages', {
    headers: { ...SENDER, 'x-walnut-sender': sender },
    data: { to: taskId, title, text: `${title}.\nFrom the team channel digest. No reply needed.`, wake: false, expect_reply: false },
  })
  expect(r.ok(), await r.text()).toBe(true)
}

async function openTask(page: Page, taskId: string, title: string, sessionId: string): Promise<Locator> {
  await selectSection(page, 'All')
  await page.locator('.todo-search-input').fill(title)
  const task = page.locator(`.todo-panel-item[data-task-id="${taskId}"]:visible`).first()
  await expect(task).toBeVisible({ timeout: 30_000 })
  await task.locator('.todo-item-title').click()
  const panel = sessionPanel(page, sessionId)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  return panel
}

/** The whole 1280 px window, or one pane. */
async function shot(where: Page | Locator, name: string): Promise<void> {
  await fs.mkdir(SHOTS, { recursive: true })
  await where.screenshot({ path: `${SHOTS}/${name}.png`, scale: 'css' })
}

/** The open list's titles start on the folded line's words' left edge. */
async function sharesLeftEdge(panel: Locator): Promise<void> {
  // Where the words themselves start (a box can be wider than its words, and its text aligned anywhere).
  const textLeft = (l: Locator) => l.evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getClientRects()[0]?.left ?? -99 })
  const label = await textLeft(panel.locator('[data-testid="held-notes-toggle"] .wn-disclosure-label'))
  const titles = panel.locator('.held-notes-title')
  for (let i = 0; i < await titles.count(); i++) {
    expect(Math.abs(await textLeft(titles.nth(i)) - label), 'a title starts on the line\'s left edge').toBeLessThanOrEqual(1)
  }
}

test.describe('held notes in the session chat', () => {
  test.describe.configure({ mode: 'serial' })
  test.setTimeout(240_000)
  test.afterEach(async ({ request }) => { await request.put('/api/config', { data: { experimental: { held_notes_visible: false } } }) })

  test('the folded line, opened and closed, singular for one note', async ({ page, request, baseURL }) => {
    await request.put('/api/config', { data: { experimental: { held_notes_visible: true } } })
    const mainTitle = TASK_TITLE
    const oneTitle = 'Capacity review notes'
    const main = await taskWithSession(request, mainTitle, 'Track the plan to cut the fleet use by 12/15 and keep the list of open items.')
    const one = await taskWithSession(request, oneTitle, 'Keep the capacity review notes up to date.')
    // Two wait before the chat opens; the third comes while it is open.
    for (const t of NOTES.slice(0, 2)) await holdNote(request, main.taskId, t)
    await holdNote(request, one.taskId, NOTES[2])

    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await isolateUiPrefs(page)
    await page.emulateMedia({ colorScheme: 'light' })
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.setContent(`<a href="${baseURL}/">Open Walnut</a>`)
    await page.getByRole('link', { name: 'Open Walnut' }).click()
    await page.waitForLoadState('load')
    await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 30_000 })

    const panel = await openTask(page, main.taskId, mainTitle, main.sessionId)
    const line = panel.getByTestId('held-notes-line')
    const toggle = panel.getByTestId('held-notes-toggle')
    await expect(toggle).toHaveText('2 notes wait for this session\'s next message', { timeout: 20_000 })
    // A note held while the chat is open shows with no reload (session:held-notes-changed).
    await holdNote(request, main.taskId, NOTES[2])
    await expect(toggle).toHaveText('3 notes wait for this session\'s next message', { timeout: 20_000 })
    expect((await (await request.get(`/api/sessions/${main.sessionId}/held-notes`)).json()).count).toBe(3)
    await expect(panel.getByTestId('held-notes-list')).toHaveCount(0)
    await line.scrollIntoViewIfNeeded()
    await page.mouse.move(0, 0)
    await shot(page, 'a-folded')

    await toggle.click()
    const items = panel.locator('.held-notes-item')
    await expect(items).toHaveCount(3)
    for (const [i, t] of NOTES.entries()) {
      await expect(items.nth(i).locator('.held-notes-title')).toHaveText(t)
      await expect(items.nth(i).locator('.held-notes-meta')).toContainText('CRON - Monitor Slack')
    }
    await sharesLeftEdge(panel)
    await line.scrollIntoViewIfNeeded()
    await page.mouse.move(0, 0)
    await shot(page, 'b-expanded')
    await toggle.click()
    await expect(panel.getByTestId('held-notes-list')).toHaveCount(0)

    const onePanel = await openTask(page, one.taskId, oneTitle, one.sessionId)
    await expect(onePanel.getByTestId('held-notes-toggle')).toHaveText('1 note waits for this session\'s next message', { timeout: 20_000 })
    await page.mouse.move(0, 0)
    await shot(page, 'c-one')
    await onePanel.getByTestId('held-notes-toggle').click()
    await expect(onePanel.locator('.held-notes-item')).toHaveCount(1)
    await expect(onePanel.locator('.held-notes-title')).toHaveText(NOTES[2])

    // A narrow pane: a long title wraps in full, a long sender cuts as metadata, the time stays.
    const paneWidth = (await onePanel.boundingBox())?.width ?? 0
    expect(paneWidth).toBeLessThan(520)
    await holdNote(request, one.taskId, LONG_TITLE, LONG_SENDER)
    await expect(onePanel.locator('.held-notes-item')).toHaveCount(2, { timeout: 20_000 })
    const long = onePanel.locator('.held-notes-item').nth(1)
    await expect(long.locator('.held-notes-title')).toHaveText(LONG_TITLE)
    expect(await long.locator('.held-notes-title').evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().height > 20)).toBe(true)
    await expect(long.locator('.held-notes-meta time')).toBeVisible()
    await sharesLeftEdge(onePanel)
    await page.mouse.move(0, 0)
    await shot(onePanel, 'd-narrow')

    // The next message carries the notes: the line goes, with no reload.
    const box = onePanel.locator('.session-panel-input textarea').first()
    await box.click()
    await box.fill('Thanks, noted.')
    await box.press('Enter')
    await expect(onePanel.getByTestId('held-notes-line')).toHaveCount(0, { timeout: 60_000 })
    expect((await (await request.get(`/api/sessions/${one.sessionId}/held-notes`)).json()).count).toBe(0)
    expect(errors).toEqual([])
  })
})
