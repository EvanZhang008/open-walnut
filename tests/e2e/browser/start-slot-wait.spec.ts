import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { test, expect } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { isolateUiPrefs, selectSection } from './todo-panel-helpers'

for (const kind of ['task', 'routine'] as const) test(`${kind} slot wait is explicit and keeps its launch through Cancel and Start now`, async ({ page, request, baseURL }) => {
  const title = `${kind} slot wait ${Date.now()}`
  const made = await request.post('/api/tasks', { data: { title, source: 'local', project: 'Garden' } })
  expect(made.ok()).toBe(true)
  const id = (await made.json()).task.id as string
  const { walnutHome } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  const db = new DatabaseSync(`${walnutHome}/tasks/tasks.sqlite`)
  const row = db.prepare('SELECT payload FROM tasks WHERE id = ?').get(id) as { payload: string | null }
  const payload = JSON.parse(row.payload ?? '{}')
  const reason = 'all 7 slots taken'
  const at = new Date().toISOString()
  const launch = { message: 'Read the original routine batch.', cwd: '/tmp', source: 'routine', taskTitle: title }
  const record = { job_id: `browser-${id}`, job_name: 'Garden routine', run_at: at, attempt: 1, attempt_at: at, state: 'starting', waited_for_slot: true, launch }
  const entry = { at, parent_id: id, caller_sid: 'fixture-slot-wait', host: '__local__', reason, wait_for_slot: true, params: {},
    ...(kind === 'routine' ? { routine: launch } : {}) }
  db.prepare('UPDATE tasks SET payload = ? WHERE id = ?').run(JSON.stringify({ ...payload, ...(kind === 'routine' ? { routine_start: record } : {}), start_queue: entry, team_stop: { at: entry.at, by: 'human', when: 'now', members: [] }, user_status: { state: 'waiting', kind: 'machine', waitingOn: `Waiting for a free slot on this Mac (${reason}): Walnut starts it automatically when there is room` } }), id)
  db.close()
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  try {
    await isolateUiPrefs(page)
    await page.setViewportSize({ width: 1200, height: 800 })
    await page.setContent(`<a href="${baseURL}/">Open Walnut</a>`)
    await page.getByRole('link', { name: 'Open Walnut' }).click()
    await page.waitForLoadState('load') // the dev server holds load until the console's modules are in
    await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 30_000 })
    await selectSection(page, 'All')
    await page.locator('.todo-search-input').fill(title)
    const task = page.locator(`.todo-panel-item[data-task-id="${id}"]:visible`).first()
    await expect(task).toBeVisible()
    await task.getByRole('button', { name: 'More actions' }).click()
    await page.locator('.task-kebab-menu:visible').getByText('Task details', { exact: true }).click()
    const line = page.getByTestId('task-detail-start-queue')
    await expect(line).toContainText('Waiting for a free slot')
    await expect(line).toContainText('Walnut starts it automatically')
    await expect(page.getByTestId('task-detail-start-queue-now')).toBeVisible()
    const shots = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/shots`
    fs.mkdirSync(shots, { recursive: true })
    await page.locator('.task-detail-modal').screenshot({ path: `${shots}/${kind}-start-slot-wait.png`, scale: 'css' })
    await page.getByTestId('task-detail-start-queue-cancel').click()
    await expect(line).toHaveCount(0)
    const after = await request.get(`/api/tasks/${id}`)
    const body = await after.json()
    expect((body.task ?? body).start_queue).toBeFalsy()
    if (kind === 'routine') expect((body.task ?? body).routine_start?.state).toBe('failed')

    await page.getByRole('button', { name: 'Close detail panel' }).click()
    const again = new DatabaseSync(`${walnutHome}/tasks/tasks.sqlite`)
    const current = again.prepare('SELECT payload FROM tasks WHERE id = ?').get(id) as { payload: string }
    again.prepare('UPDATE tasks SET payload = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(current.payload),
      ...(kind === 'routine' ? { routine_start: record } : {}),
      start_queue: { ...entry, params: { expectReply: false, message: 'Read the garden release.' } } }), id)
    again.close()
    await page.setViewportSize({ width: 900, height: 700 })
    // Open a fresh page by a real link so the direct fixture write is read again.
    await page.setContent(`<a href="${baseURL}/">Open Walnut again</a>`)
    await page.getByRole('link', { name: 'Open Walnut again' }).click()
    await page.waitForLoadState('load')
    await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 30_000 })
    await selectSection(page, 'All')
    await page.locator('.todo-search-input').fill(title)
    await task.getByRole('button', { name: 'More actions' }).click()
    await page.locator('.task-kebab-menu:visible').getByText('Task details', { exact: true }).click()
    await expect(line).toContainText('Waiting for a free slot')
    const startedResponse = page.waitForResponse(r => r.url().endsWith(`/api/tasks/${id}/start-queue/start`) || r.url().endsWith(`/api/v1/tasks/${id}/start-queue/start`))
    await page.getByTestId('task-detail-start-queue-now').click()
    const started = await startedResponse
    expect(started.ok(), await started.text()).toBe(true)
    await expect(line).toHaveCount(0)
    await page.locator('.task-detail-modal').screenshot({ path: `${shots}/${kind}-start-slot-wait-started.png`, scale: 'css' })
    // Leave the final state in the recording, rather than cutting it at the response.
    await page.waitForTimeout(750)
    expect(errors).toEqual([])
  } finally { await request.delete(`/api/tasks/${id}?force=true`) }
})
