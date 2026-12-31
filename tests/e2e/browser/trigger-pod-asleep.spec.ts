/**
 * A trigger whose check runs only in a pod that sleeps says so where its next check would stand: on its task's
 * trigger card, on the Routines page and in trigger_list. The state still reads armed, so without these words a
 * watch that checks nothing looks like one at work (core/routines/host-away.ts withHostAway).
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { test, expect } from './shortcut-test-fixture'
import type { Locator, Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { openRoutineRow } from './routines-page-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const API = `http://localhost:${PORT}`
const SHOTS = process.env.PW_SHOTS_DIR ?? `${process.env.WALNUT_TASK_DIR || '/tmp'}/shots/trigger-pod-asleep`
/** A pod by its name alone: its row goes with it, and no host of the fixture is one. */
const POD = `pod-${randomUUID()}`

test.describe.configure({ timeout: 180_000 })

async function shot(target: Page | Locator, name: string): Promise<void> {
  await fs.mkdir(SHOTS, { recursive: true })
  await target.screenshot({ path: `${SHOTS}/${name}-${test.info().project.name}.png`, animations: 'disabled', scale: 'css' })
}

async function post<T>(route: string, body: unknown): Promise<T> {
  const res = await fetch(`${API}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const text = await res.text()
  expect(res.ok, text).toBe(true)
  return JSON.parse(text) as T
}

const createTrigger = async (taskId: string, name: string): Promise<string> => (await post<{ job: { id: string } }>('/api/routines', {
  name, schedule: { kind: 'every', everyMs: 600_000 }, check: { run: `echo '{"fire": false}'`, host: '__local__' },
  executor: { type: 'session', config: { target: taskId, prompt: 'Look at the beds.' } },
})).job.id

const getJob = async (id: string): Promise<any> => ((await (await fetch(`${API}/api/routines/${id}`)).json()) as { job: any }).job

/** The stored check, on the pod: no pod is linked here, so no route would save it. */
async function putOnPod(id: string): Promise<void> {
  const { walnutHome } = await discoverBrowserFixture(PORT)
  if (PORT === 3456 || !/^walnut-pw-\d+$/.test(path.basename(walnutHome))) throw new Error(`not an isolated fixture: ${walnutHome}`)
  const file = path.join(walnutHome, 'cron-jobs.json')
  await expect.poll(async () => {
    const raw = JSON.parse(await fs.readFile(file, 'utf-8')) as { jobs: any[] }
    const job = raw.jobs.find((j) => j.id === id)
    if (job && job.check.host !== POD) {
      job.check.host = POD
      const tmp = `${file}.pw-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
      await fs.writeFile(tmp, JSON.stringify(raw, null, 2))
      await fs.rename(tmp, file)
    }
    return (await getJob(id))?.check?.host
  }, { timeout: 20_000 }).toBe(POD)
}

test('a trigger on a pod that sleeps reads as not checking, on its card, in Routines and in trigger_list', async ({ page }) => {
  const { isolateUiPrefs, presetPanelView, showEverything } = await import('./todo-panel-helpers')
  await isolateUiPrefs(page)
  await presetPanelView(page, { section: 'all', project: '' })
  const stamp = Date.now()
  const { task } = await post<{ task: { id: string; title: string } }>('/api/tasks', { title: `PW pod asleep ${stamp}`, source: 'local', project: 'Work' })
  const made: string[] = []
  try {
    const asleep = await createTrigger(task.id, `PW asleep ${stamp}`)
    const awake = await createTrigger(task.id, `PW awake ${stamp}`)
    made.push(asleep, awake)
    await expect.poll(async () => (await getJob(asleep))?.state?.lastCheck?.outcome ?? null, { timeout: 60_000 }).toBe('quiet')
    await putOnPod(asleep)
    expect((await getJob(asleep)).away).toMatchObject({ asleep: true })
    expect((await getJob(awake)).away).toBeUndefined()

    await page.goto('/')
    await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 90_000 })
    await showEverything(page)
    const pill = page.locator('.todo-panel-item, .todo-pinned-card, .todo-focus-card').filter({ hasText: task.title }).getByTestId('task-trigger-pill')
    await expect(pill).toHaveAttribute('data-trigger-count', '2', { timeout: 15_000 })
    await pill.click()
    const flyout = page.getByTestId('trigger-jobs-flyout')
    const row = (name: string) => flyout.locator('.trigger-jobs-row', { hasText: `${name} ${stamp}` })
    await expect(row('PW asleep').locator('.trigger-jobs-tally')).toContainText('not checking while its pod sleeps')
    await expect(row('PW awake')).toBeVisible()
    await expect(row('PW awake')).not.toContainText('not checking')
    await shot(flyout, 'card')
    await page.keyboard.press('Escape')
    await expect(flyout).toBeHidden()

    const inRoutines = async (name: string) => {
      await page.getByTestId('sidebar-core-app-routines').click()
      await expect(page.locator('.page-title')).toContainText('Routines')
      const card = page.locator('.routine-list .routine-card', { hasText: `${name} ${stamp}` }).first()
      return { card, detail: await openRoutineRow(card) }
    }
    const first = await inRoutines('PW asleep')
    await expect(first.detail).toContainText('Not checking while its pod sleeps')
    await shot(first.card, 'routines')
    await expect((await inRoutines('PW awake')).detail).not.toContainText('Not checking')

    // Away and back by the sidebar: it still says so.
    await page.getByTestId('sidebar-core-app-home').or(page.locator('.sidebar a[href="/"]')).first().click()
    await expect(page.locator('.todo-panel')).toBeVisible()
    await expect((await inRoutines('PW asleep')).detail).toContainText('Not checking while its pod sleeps')
  } finally {
    for (const id of made) await fetch(`${API}/api/routines/${id}`, { method: 'DELETE' }).catch(() => {})
    await fetch(`${API}/api/tasks/${task.id}`, { method: 'DELETE' }).catch(() => {})
  }
})
