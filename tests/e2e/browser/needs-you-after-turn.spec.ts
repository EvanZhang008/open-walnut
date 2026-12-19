/**
 * A task whose turn just ended reaches Needs you once the status sync stores its hand-back,
 * HANDBACK_SETTLE_MS (20 s) after the turn (src/core/user-status-sync.ts handBackSettlesAt): longer
 * than a row's own window in showSectionCard. The helper waits out that hold
 * (status-section-helpers.ts waitOutHandBackHold). This test looks for the row the moment the turn
 * has ended, the order engine-fallback.spec.ts lost about one run in three (2026-12-18), so it fails
 * every time the helper stops waiting on the store.
 */
import { test, expect, type APIRequestContext } from '@playwright/test'
import { isolateUiPrefs } from './todo-panel-helpers'
import { presetPanelDesign, setStatusSectionOpen, showSectionCard } from './status-section-helpers'

const litter: { tasks: string[]; sessions: string[] } = { tasks: [], sessions: [] }

test.afterEach(async ({ request }) => {
  for (const sid of litter.sessions.splice(0)) await request.post(`/api/sessions/${sid}/terminate`).catch(() => undefined)
  for (const id of litter.tasks.splice(0)) await request.delete(`/api/tasks/${id}?force=true`).catch(() => undefined)
})

async function stored(request: APIRequestContext, taskId: string): Promise<{ phase: string; state: string }> {
  const t = ((await (await request.get(`/api/tasks/${taskId}`)).json()) as { task: { phase?: string; user_status?: { state?: string } } }).task
  return { phase: t.phase ?? '', state: t.user_status?.state ?? '' }
}

test('a task whose turn just ended shows under Needs you once its hand-back is stored', async ({ page, request }) => {
  // A task the person marked Needs action reads Needs you at once (no hold), so the section is drawn
  // and open before the turn starts, also on a board with nothing else that needs the user.
  const marked = (await (await request.post('/api/tasks', { data: { title: `Needs you before the turn ${Date.now()}`, source: 'local' } })).json()) as { task: { id: string } }
  litter.tasks.push(marked.task.id)
  expect((await request.patch(`/api/tasks/${marked.task.id}`, { data: { phase: 'NEED_ACTION' } })).ok()).toBe(true)
  await expect.poll(async () => (await stored(request, marked.task.id)).state, { timeout: 30_000 }).toBe('needs')
  await isolateUiPrefs(page)
  await presetPanelDesign(page, 'status')
  await page.goto('/')
  await setStatusSectionOpen(page, 'needs', true)

  const dirs = (await (await request.get('/api/sessions/working-dirs')).json()) as { dirs: Array<{ cwd: string }> }
  const cwd = dirs.dirs.find((d) => /\/ps-fixture\/projects\/walnut$/.test(d.cwd))?.cwd
  expect(cwd, 'ps-fixture/projects/walnut seed').toBeTruthy()
  const res = await request.post('/api/sessions/quick-start', { data: { cwd, message: `Tidy the importer ${test.info().project.name} ${Date.now()}` } })
  expect(res.ok(), await res.text()).toBe(true)
  const { taskId, sessionId } = (await res.json()) as { taskId: string; sessionId?: string }
  litter.tasks.push(taskId)
  if (sessionId) litter.sessions.push(sessionId)

  // The turn ended: its phase moved at once, while its stored status is still held.
  let now = { phase: '', state: '' }
  await expect.poll(async () => (now = await stored(request, taskId)).phase, { timeout: 60_000 }).toBe('NEED_ACTION')
  expect(['working', 'waiting'], `the hand-back is still held when the turn ends (${JSON.stringify(now)})`).toContain(now.state)

  // Looked for right away: the row is drawn once the hand-back is stored, To read under Needs you.
  await showSectionCard(page, 'needs', taskId)
  expect((await stored(request, taskId)).state).toBe('read')
})
