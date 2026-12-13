/**
 * The Org page keeps the user on it (web/src/components/org/OrgSidePanel.tsx): a task clicked
 * on the page opens in a side panel, and the lead list and the detail stay where they are.
 *   - a row of All tasks, a Board chip, and a waiting question's task name open beside the page
 *   - a task with no session shows what it is and how to start one; × closes the panel
 *   - a reload keeps the opened task; Home opens it on home instead
 *   - a narrow window lays the panel over the detail; a phone shows it alone and Back returns
 *   - on a wide window Back closes what was opened beside the page and stays on Org (2026-12-13:
 *     it went to Home); over a kept panel it returns to that panel; × agrees with Back
 * The fixture is shared, so this file makes its own project and removes what it made.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { openBeside, openTaskFromRail, openTasksBy, showTasks } from './org-view-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
// Both browser projects load this file at about the same moment: the pid keeps them apart.
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Org side ${STAMP}`
const made: string[] = []
const ids = { lead: '', alpha: '', alphaSid: '', beta: '', ask: '', askSid: '' }
let cwd = ''

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)

const rowKey = `project:${PROJECT.toLowerCase()}`

async function post<T>(request: APIRequestContext, url: string, data: unknown): Promise<T> {
  const res = await request.post(url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

async function createTask(request: APIRequestContext, title: string): Promise<string> {
  const { task } = await post<{ task: { id: string } }>(request, '/api/tasks', { title, project: PROJECT, source: 'local' })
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

async function openLead(page: Page): Promise<void> {
  await isolateUiPrefs(page)
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey}"]`).click()
  await expect(page.getByTestId('org-detail-title')).toHaveText(`${PROJECT} VP`)
}

const side = (page: Page) => page.getByTestId('org-side')
/** Open a task from the side bar's All tasks (its section opened, wherever its state draws it); done
 *  once the panel beside the page shows it. */
const openAlpha = (page: Page) => openTaskFromRail(page, ids.alpha, () => expect(side(page)).toHaveAttribute('data-session-id', ids.alphaSid, { timeout: 5_000 }))

test.beforeAll(async ({ request }) => {
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  cwd = `${fixtureRoot}/projects/walnut`
  ids.alpha = await createTask(request, `Side alpha ${STAMP}`)
  ids.beta = await createTask(request, `Side beta ${STAMP}`)
  ids.ask = await createTask(request, `Side question ${STAMP}`)
  const contact = await post<{ task: { id: string } }>(request, '/api/v1/org/contact', { to: PROJECT })
  ids.lead = contact.task.id
  made.push(ids.lead)
  ids.alphaSid = await startSession(request, ids.alpha, `Side alpha ready ${STAMP}`)
  ids.askSid = await startSession(request, ids.ask, 'status-permission-test:AskUserQuestion', 'default')
  await expect.poll(async () => ((await (await request.get(`/api/sessions/${ids.askSid}`)).json()).session?.pendingPermission?.toolName ?? ''),
    { timeout: 90_000 }).toBe('AskUserQuestion')
  const board = await request.put(`/api/v1/tasks/${ids.lead}/board`, {
    data: { html: `<h1>Side</h1><p>Alpha: <walnut-task id="${ids.alpha}"></walnut-task></p><p>Beta: <walnut-task id="${ids.beta}"></walnut-task></p>` },
  })
  expect(board.ok(), await board.text()).toBe(true)
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

test('a task of All tasks opens beside the page; the list and the detail stay; × closes it', async ({ page }) => {
  await openLead(page)
  await openTasksBy(page, 'all')
  const list = page.locator('.org-list')
  const detail = page.locator('.org-detail-pane')
  const listBox = (await list.boundingBox())!
  const detailX = (await detail.boundingBox())!.x

  await openAlpha(page)
  await expect(side(page).getByText(`I processed your message: Side alpha ready ${STAMP}`).first()).toBeVisible({ timeout: 60_000 })
  await expect(page).toHaveURL(/\/org\?/)
  await expect(page).toHaveURL(new RegExp(`open=task(%3A|:)${ids.alpha}`))
  // The list and the detail's left edge stay put (a banner above may move y, never x).
  const listAfter = (await list.boundingBox())!
  expect(listAfter.x).toBeCloseTo(listBox.x, 0)
  expect(listAfter.width).toBeCloseTo(listBox.width, 0)
  expect((await detail.boundingBox())!.x).toBeCloseTo(detailX, 0)
  await expect(page.getByTestId('org-detail-title')).toHaveText(`${PROJECT} VP`)

  // Another task replaces it; one with no session says so.
  await openTaskFromRail(page, ids.beta, () => expect(side(page).getByTestId('org-side-title')).toHaveText(`Side beta ${STAMP}`, { timeout: 5_000 }))
  await expect(side(page)).toContainText('No session yet.')
  await expect(side(page).getByTestId('org-side-start')).toBeVisible()
  await side(page).getByTestId('org-side-close').click()
  await expect(side(page)).toHaveCount(0)
  await expect(page).not.toHaveURL(/open=/)
})

test('a Board chip opens its task beside the page', async ({ page }) => {
  await openLead(page)
  await openTasksBy(page, 'board')
  await page.getByTestId('board-view-custom').click()
  const chip = page.frameLocator('.task-board-frame').locator(`walnut-task[id="${ids.alpha}"] .wn-task`)
  await expect(chip).toBeVisible({ timeout: 30_000 })
  await chip.click()
  await expect(side(page)).toHaveAttribute('data-session-id', ids.alphaSid)
  await expect(page).toHaveURL(/\/org\?/)
})

test('the name of a task waiting on a question opens it beside the page, question and all', async ({ page }) => {
  await openLead(page)
  // A lead opens on its Threads (2026-11-04); its tasks' asks are in Tasks.
  await showTasks(page)
  const alert = page.locator(`[data-testid="org-alert"][data-task-id="${ids.ask}"]`)
  await expect(alert).toHaveAttribute('data-kind', 'question', { timeout: 30_000 })
  await alert.getByTestId('org-alert-link').click()
  await expect(side(page)).toHaveAttribute('data-session-id', ids.askSid)
  await expect(side(page).getByText('Which validation target?').first()).toBeVisible({ timeout: 30_000 })
  await expect(page).toHaveURL(/\/org\?/)
})

test('a reload keeps the opened task; Home opens it on home', async ({ page }) => {
  await openLead(page)
  await openAlpha(page)
  await page.reload()
  await expect(side(page)).toHaveAttribute('data-session-id', ids.alphaSid, { timeout: 30_000 })
  await side(page).getByTestId('org-side-home').click()
  await expect(page).toHaveURL(/\/(\?|$)/)
  await expect(page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.alphaSid}"]`)).toBeVisible({ timeout: 30_000 })
})

const openBeta = (page: Page) => openTaskFromRail(page, ids.beta, () => expect(side(page).getByTestId('org-side-title')).toHaveText(`Side beta ${STAMP}`, { timeout: 5_000 }))
/** Back on Home: the Org page is gone. */
const onHome = async (page: Page) => {
  await expect.poll(() => new URL(page.url()).pathname).toBe('/')
  await expect(page.getByTestId('org-page')).toHaveCount(0)
}
/** The lead with no panel beside it: a panel the node kept from an earlier test is closed first. */
async function openLeadBare(page: Page): Promise<void> {
  await openLead(page)
  await page.waitForTimeout(500)
  if (await side(page).count()) {
    await side(page).locator('.session-panel-close, [data-testid="org-side-close"]').first().click()
    await expect(side(page)).toHaveCount(0)
  }
}
const onLead = async (page: Page) => {
  await expect(page).toHaveURL(/\/org\?/)
  await expect(page.getByTestId('org-detail-title')).toHaveText(`${PROJECT} VP`)
}

test('Back closes the task opened beside the page and stays on Org; another opening is the same one step', async ({ page }) => {
  await openLeadBare(page)
  await openAlpha(page)
  await page.goBack()
  await expect(side(page)).toHaveCount(0)
  await onLead(page)
  await expect(page).not.toHaveURL(/open=/)
  // Opened again, then another task beside it: one Back still closes the panel.
  await openAlpha(page)
  await openBeta(page)
  await page.goBack()
  await expect(side(page)).toHaveCount(0)
  await onLead(page)
  // Forward brings the last one back; the next Back leaves Org for the page before it.
  await page.goForward()
  await expect(side(page).getByTestId('org-side-title')).toHaveText(`Side beta ${STAMP}`)
  await page.goBack()
  await expect(side(page)).toHaveCount(0)
  await page.goBack()
  await onHome(page)
})

test('× agrees with Back: after it, Back leaves Org, no empty step and no panel coming back', async ({ page }) => {
  await openLeadBare(page)
  await openAlpha(page)
  await side(page).locator('.session-panel-close, [data-testid="org-side-close"]').first().click()
  await expect(side(page)).toHaveCount(0)
  await onLead(page)
  await page.goBack()
  await onHome(page)
})

test('a task opened over the kept panel: Back returns to the kept one, still on Org', async ({ page }) => {
  await openLead(page)
  await openAlpha(page)
  // Off to Home and back: the node shows its kept panel again, as the user left it.
  await side(page).getByTestId('org-side-home').click()
  await onHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(side(page)).toHaveAttribute('data-session-id', ids.alphaSid, { timeout: 30_000 })
  await openBeta(page)
  await page.goBack()
  await expect(side(page)).toHaveAttribute('data-session-id', ids.alphaSid)
  await onLead(page)
  // Forward to the task opened over it, then its ×: no panel is left, and no step either.
  await page.goForward()
  await expect(side(page).getByTestId('org-side-title')).toHaveText(`Side beta ${STAMP}`)
  await side(page).getByTestId('org-side-close').click()
  await expect(side(page)).toHaveCount(0)
  await expect(page).not.toHaveURL(/open=/)
  await onLead(page)
  // Over the kept panel again, and from there the kept task itself: its × lands on an entry showing
  // the same task, closes it there, and the next × still works.
  await openAlpha(page)
  await side(page).getByTestId('org-side-home').click()
  await onHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(side(page)).toHaveAttribute('data-session-id', ids.alphaSid, { timeout: 30_000 })
  await openBeta(page)
  await openTaskFromRail(page, ids.alpha, () => expect(side(page)).toHaveAttribute('data-session-id', ids.alphaSid, { timeout: 5_000 }))
  await side(page).locator('.session-panel-close, [data-testid="org-side-close"]').first().click()
  await expect(side(page)).toHaveCount(0)
  await openBeta(page)
  await side(page).getByTestId('org-side-close').click()
  await expect(side(page)).toHaveCount(0)
  await onLead(page)
})

test('a phone opened on a link to a task, then another task, then ×: no panel and no step are left', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await isolateUiPrefs(page)
  await loadHome(page)
  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  await page.getByTestId('sidebar-org').click()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey}"]`).click()
  await expect(page.getByTestId('org-detail-title')).toHaveText(`${PROJECT} VP`)
  // A link names the task (an entry no opening pushed).
  await openBeside(page, `task:${ids.alpha}`)
  // A task named inside it opens over it, the way a pill in its chat does (openTaskHere).
  await page.evaluate((taskId) => {
    window.dispatchEvent(new CustomEvent('walnut:open-task-on-page', { detail: { taskId }, cancelable: true }))
  }, ids.beta)
  await expect(side(page).getByTestId('org-side-title')).toHaveText(`Side beta ${STAMP}`, { timeout: 30_000 })
  await side(page).getByTestId('org-side-close').click()
  await expect(side(page)).toHaveCount(0)
  await expect(page).not.toHaveURL(/open=/)
  await expect(page.getByTestId('org-detail-title')).toHaveText(`${PROJECT} VP`)
  // × went Back to the link's own entry and closed its panel there: the next Back finds no step
  // still showing the link's task (it used to bring alpha back).
  await page.goBack()
  // Held for a second: the old way brought alpha back only once the Back landed.
  await expect(async () => {
    await expect(side(page)).toHaveCount(0)
    await page.waitForTimeout(250)
    await expect(side(page)).toHaveCount(0)
  }).toPass({ timeout: 5_000 })
  await page.waitForTimeout(1_000)
  await expect(side(page)).toHaveCount(0)
})

test('a panel opened or closed beside the page moves the rail in the same frame, never one frame in the old place', async ({ page }) => {
  // 2026-12-13, his data at 1280 px: the rail beside the chat goes above it while a task stands
  // beside the page. Back drew one frame with the rail full width, and the Threads list's scroll
  // keeper held his card in that frame: the list moved 303 px.
  await page.setViewportSize({ width: 1280, height: 775 })
  await openLeadBare(page)
  await openTasksBy(page, 'all')
  // Every frame before paint: where the rail stands, and whether a panel stands beside the page.
  await page.evaluate(() => {
    const w = window as unknown as { __railFrames: string[] }
    w.__railFrames = []
    const tick = () => {
      const rail = document.querySelector('[data-testid="org-rail"]')
      w.__railFrames.push(`${rail?.getAttribute('data-placement') ?? '-'}|${document.querySelector('[data-testid="org-side"]') ? 'side' : 'none'}`)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  const frames = () => page.evaluate(() => (window as unknown as { __railFrames: string[] }).__railFrames)
  const steady = async () => { const f = await frames(); return f[f.length - 1] }
  await expect.poll(steady).toBe('side|none')
  await openAlpha(page)
  await expect.poll(steady).toBe('top|side')
  await page.goBack()
  await expect(side(page)).toHaveCount(0)
  await expect.poll(steady).toBe('side|none')
  // No frame drew the rail where the other state put it.
  const seen = [...new Set(await frames())]
  expect(seen.sort()).toEqual(['side|none', 'top|side'])
})

test('a narrow window lays the panel over the detail, which keeps its width', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 760 })
  await openLead(page)
  await openTasksBy(page, 'all')
  const detail = page.locator('.org-detail-pane')
  const before = await detail.boundingBox()
  await openAlpha(page)
  const after = await detail.boundingBox()
  const panel = await side(page).boundingBox()
  expect(after!.width).toBeCloseTo(before!.width, 0)
  expect(panel!.x).toBeLessThan(after!.x + after!.width)
  expect(panel!.x + panel!.width).toBeLessThanOrEqual(1000)
})

test('a phone shows the opened task alone, and Back returns to the lead', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await isolateUiPrefs(page)
  await loadHome(page)
  // The phone's sidebar is a drawer behind the top bar's Menu.
  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  await page.getByTestId('sidebar-org').click()
  await expect(page).toHaveURL(/\/org/)
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey}"]`).click()
  await openAlpha(page)
  await expect(page.locator('.org-detail-pane')).toHaveCount(0)
  await expect(page.locator('.org-list')).toHaveCount(0)
  await page.goBack()
  await expect(side(page)).toHaveCount(0)
  await expect(page.getByTestId('org-detail-title')).toHaveText(`${PROJECT} VP`)
})
