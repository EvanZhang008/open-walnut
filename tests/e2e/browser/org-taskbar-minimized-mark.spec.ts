/**
 * The minimized mark on the Org page (2026-12-15, the user: "a minized item can pop back to
 * minimized even if it was squeezed by anotehr task"; Home's half is
 * session-taskbar-minimized-mark.spec.ts). A chip opened from the bar on the Org page goes back
 * to the bar once the page stops showing it: another task opened in its free panel, another node
 * selected for a node's chat. × on its panel takes the mark away.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { kebabRow } from './session-kebab-helpers'
import { openSection } from './org-view-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const LED = `Mark led ${STAMP}`
const PLAIN = `Mark plain ${STAMP}`
const WORK = `Mark work ${STAMP}`
// A fixture task with a session that is no node of the Org page: it opens beside the page.
const SIDE_SID = 'pw-vscode-session'
const CHIPS_KEY = 'open-walnut-layout:home-minimized'
const made: string[] = []
const ids = { leadSid: '' }

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)
test.use({ viewport: { width: 1440, height: 900 } })

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`
const beat = (page: Page) => (process.env.PW_VIDEO ? page.waitForTimeout(1500) : Promise.resolve())
const chip = (page: Page, sid: string) => page.locator(`.session-taskbar-chip[data-session-id="${sid}"]`)
const side = (page: Page) => page.getByTestId('org-side')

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

async function lead(request: APIRequestContext, project: string, cwd: string): Promise<string> {
  const id = (await post<{ task: { id: string } }>(request, '/api/v1/org/contact', { to: project })).task.id
  made.push(id)
  await post(request, '/api/sessions/quick-start', { cwd, message: 'snapshot-clean-turn:Started.', taskId: id })
  await expect.poll(async () => (await (await request.get(`/api/tasks/${id}`)).json()).task?.session_id ?? '', { timeout: 90_000 }).not.toBe('')
  return (await (await request.get(`/api/tasks/${id}`)).json()).task.session_id
}

async function selectNode(page: Page, project: string): Promise<void> {
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(project)}"]`).click()
  await expect(page.getByTestId('org-detail')).toHaveAttribute('data-key', rowKey(project))
}

/** Org, with `sid` as the bar's one chip (seeded once, before the first load). */
async function orgWithChip(page: Page, sid: string): Promise<void> {
  await isolateUiPrefs(page)
  await page.addInitScript(({ k, v }) => {
    if (sessionStorage.getItem('pw-org-mark-seeded')) return
    sessionStorage.setItem('pw-org-mark-seeded', '1')
    localStorage.setItem(k, JSON.stringify({ v: 1, value: [v] }))
    localStorage.removeItem('walnut.org.minimized-marks')
  }, { k: CHIPS_KEY, v: sid })
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await selectNode(page, LED)
  await expect(chip(page, sid)).toBeVisible({ timeout: 20_000 })
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const cwd = `${fixtureRoot}/projects/walnut`
  await createTask(request, WORK, LED)
  ids.leadSid = await lead(request, LED, cwd)
  await createTask(request, `Mark plain work ${STAMP}`, PLAIN)
  await lead(request, PLAIN, cwd)
})

test.afterAll(async ({ request }) => {
  for (const id of made) {
    const task = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
    if (task?.session_id) await request.post(`/api/v1/sessions/${task.session_id}/terminate`, { data: { force: true } })
    await request.delete(`/api/tasks/${id}?force=true`)
  }
})

test('a chip opened beside the Org page goes back to the bar when another task takes its panel; × takes its mark away', async ({ page }) => {
  await orgWithChip(page, SIDE_SID)
  await beat(page)
  // Opened from the bar: beside the page, off the bar.
  await chip(page, SIDE_SID).locator('.session-taskbar-open').click()
  await expect(side(page).locator(`.session-panel[data-session-id="${SIDE_SID}"]`)).toBeVisible({ timeout: 30_000 })
  await expect(chip(page, SIDE_SID)).toHaveCount(0)
  await beat(page)
  // Another task opened beside the page takes the free panel: the session is a chip again.
  const detail = page.getByTestId('org-detail')
  await detail.getByTestId('org-top-task').click()
  await openSection(detail, 'notstarted')
  await detail.getByTestId('org-rail').locator('[data-testid="org-task-row"]', { hasText: WORK }).click()
  await expect(side(page).getByTestId('org-side-title')).toHaveText(WORK, { timeout: 20_000 })
  await expect(chip(page, SIDE_SID)).toBeVisible()
  await beat(page)
  // Opened again and closed with ×: off the bar, and it stays off when the page moves on.
  await chip(page, SIDE_SID).locator('.session-taskbar-open').click()
  const panel = side(page).locator(`.session-panel[data-session-id="${SIDE_SID}"]`)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  await beat(page)
  await side(page).locator('.session-panel-close, [data-testid="org-side-close"]').first().click()
  await expect(panel).toHaveCount(0)
  await selectNode(page, PLAIN)
  await expect(chip(page, SIDE_SID)).toHaveCount(0)
  await beat(page)
})

test("a node's chat minimized, opened from its chip, then another node selected: a chip again, also after a reload; back on its node: off the bar", async ({ page }) => {
  await orgWithChip(page, SIDE_SID)
  const detail = page.getByTestId('org-detail')
  const chat = detail.locator(`[data-testid="org-chat"] .session-panel[data-session-id="${ids.leadSid}"]`)
  await expect(chat).toBeVisible({ timeout: 30_000 })
  await (await kebabRow(detail.getByTestId('org-detail-chat-tools'), 'session-menu-minimize')).click()
  await expect(chip(page, ids.leadSid)).toBeVisible()
  await selectNode(page, PLAIN)
  await beat(page)
  // The chip selects its node and leaves the bar.
  await chip(page, ids.leadSid).locator('.session-taskbar-open').click()
  await expect(detail).toHaveAttribute('data-key', rowKey(LED))
  await expect(chat).toBeVisible({ timeout: 30_000 })
  await expect(chip(page, ids.leadSid)).toHaveCount(0)
  await beat(page)
  // A reload while it shows keeps the mark (saved), then another node: back on the bar.
  await expect.poll(() => page.evaluate(() => localStorage.getItem('walnut.org.minimized-marks'))).toContain(ids.leadSid)
  await page.reload()
  await expect(page.getByTestId('org-detail')).toHaveAttribute('data-key', rowKey(LED), { timeout: 30_000 })
  await expect(chip(page, ids.leadSid)).toHaveCount(0)
  await selectNode(page, PLAIN)
  await expect(chip(page, ids.leadSid)).toBeVisible()
  await beat(page)
  // Back on its node: its chat shows, and it is off the bar again (never shown twice).
  await selectNode(page, LED)
  await expect(chat).toBeVisible({ timeout: 30_000 })
  await expect(chip(page, ids.leadSid)).toHaveCount(0)
  await beat(page)
})
