/**
 * "What it reads" on a task session, and a Director's Memory & instructions (experiment
 * session_context_layers; 2026-12-11, the user: "能不能ui上面也能显示要不我都不知道是啥"). Against the
 * fixture's real server, with sessions started for real (its mock CLI answers):
 *  1. flag on: the session menu's Info & tools has "What it reads"; the dialog lists the start
 *     prompt's layers with their sizes, a click shows a layer's words; the ORG rules the Director
 *     set are sent beside it; the compaction row lists what is sent again; screenshots;
 *  2. flag on: the Director's own session menu has Memory & instructions, which shows its MEMORY.md;
 *  3. flag off: neither row is in the menus.
 * The fixture is shared: this file makes its own project and tasks, and pins the flag on its page only.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { openKebabGroup } from './kebab-group-helpers'
import { removeTask, send, startSession } from './lead-threads-helpers'
import { pinPageFlags } from './page-flags'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Garden ${STAMP}`
const SHOTS = process.env.CONTEXT_LAYERS_SHOTS ?? `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/shots/context-inspector`
const RULE = `Water the seed trays before noon ${STAMP}.`
const MEMORY = `Seed library notes ${STAMP}: the tomato seeds are on shelf 2.`
const ids = { director: '', worker: '', directorSid: '', workerSid: '' }

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)
test.use({ viewport: { width: 1280, height: 900 } })

/** The flag only chooses what the page draws: pinned on the page, never set on the shared server (page-flags.ts). */
async function flag(page: Page, on: boolean): Promise<void> {
  await pinPageFlags(page, on ? ['session_context_layers'] : [], on ? [] : ['session_context_layers'])
}

/** Home with these sessions as its columns, and the panel of `sid`. */
async function openColumns(page: Page, sid: string): Promise<Locator> {
  await page.addInitScript((cols) => {
    try { sessionStorage.setItem('open-walnut-home-session-columns', JSON.stringify(cols.map((id) => ({ id, locked: false })))) } catch { /* ignore */ }
  }, [ids.workerSid, ids.directorSid])
  await page.goto('/')
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  return panel
}

async function openMenu(panel: Locator): Promise<Locator> {
  await panel.locator('.session-panel-header .task-kebab-btn').click()
  const menu = panel.page().locator('.task-kebab-menu')
  await expect(menu).toBeVisible()
  return menu
}

async function shot(target: Locator, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await target.screenshot({ path: `${SHOTS}/${name}.png` })
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(200_000)
  ids.director = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Seed library ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  ids.worker = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Sort the seed list ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: ids.director })).task.id
  // The Director's own ORG rule and memory reach the session of the task below it.
  await send(request, 'post', `/api/v1/org/rules/${ids.director}`, { kind: 'rule', text: RULE })
  await send(request, 'post', `/api/v1/org/rules/${ids.director}`, { kind: 'memory', text: 'The greenhouse door sticks in the cold.', source: 'notes/greenhouse.md' })
  const put = await request.put(`/api/v1/tasks/${ids.director}/agent-memory`, { data: { content: MEMORY, mode: 'replace' } })
  expect(put.ok(), await put.text()).toBe(true)
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  ids.workerSid = await startSession(request, ids.worker, fixtureRoot)
  ids.directorSid = await startSession(request, ids.director, fixtureRoot)
})

test.afterAll(async ({ request }) => {
  for (const id of [ids.worker, ids.director]) if (id) await removeTask(request, id)
})

test('flag on: What it reads lists each layer with its size and words', async ({ page, request }) => {
  // The spawn stored its prompt: the route splits it (what the dialog draws).
  await expect.poll(async () => ((await (await request.get(`/api/context/layers?sessionId=${ids.workerSid}`)).json()) as { stored?: boolean }).stored, { timeout: 60_000 }).toBe(true)
  await flag(page, true)
  const panel = await openColumns(page, ids.workerSid)
  const menu = await openMenu(panel)
  await openKebabGroup(menu, 'session-kebab-session')
  await menu.getByTestId('session-kebab-context-layers').click()
  const dialog = page.getByTestId('session-context-layers')
  await expect(dialog).toBeVisible()
  for (const id of ['opening', 'place', 'charter']) {
    await expect(dialog.getByTestId(`scl-layer-${id}`)).toBeVisible({ timeout: 20_000 })
    await expect(dialog.getByTestId(`scl-layer-${id}`)).toContainText(/\d[\d,]* characters/)
  }
  await expect(dialog.getByTestId('scl-layer-charter')).toContainText('How we work')
  await shot(dialog, '1-what-it-reads')

  // A click shows the layer's words.
  await dialog.getByTestId('scl-layer-charter').locator('.context-section-header').click()
  await expect(dialog.getByTestId('scl-layer-charter').getByTestId('scl-text')).toContainText('## How we work')
  await shot(dialog, '2-how-we-work-open')
  await dialog.getByTestId('scl-layer-charter').locator('.context-section-header').click()

  // The Director's ORG rules are sent beside it.
  const rules = dialog.getByTestId('scl-sent-org-rules')
  await expect(rules).toBeVisible()
  await rules.locator('.context-section-header').click()
  await expect(rules.getByTestId('scl-text')).toContainText(RULE)
  await shot(dialog, '3-org-rules-sent')
  await rules.locator('.context-section-header').click()

  // What a compaction sends again.
  const compaction = dialog.getByTestId('scl-compaction-row')
  await compaction.locator('.context-section-header').click()
  await expect(compaction).toContainText('ORG rules and memory')
  await expect(dialog.getByTestId('scl-not-walnut')).toContainText('Walnut')
  await shot(dialog, '4-after-compaction')

  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
})

test('flag on: a Director\'s Memory & instructions shows its own MEMORY.md', async ({ page }) => {
  await flag(page, true)
  const panel = await openColumns(page, ids.directorSid)
  const menu = await openMenu(panel)
  const row = menu.getByTestId('kebab-memory-instructions')
  await expect(row).toBeVisible({ timeout: 30_000 })
  await row.click()
  const dlg = page.getByTestId('agent-memory-panel')
  await expect(dlg).toHaveAttribute('data-director', 'true')
  await expect(dlg.getByTestId('am-own-memory-text')).toContainText(MEMORY)
  await shot(dlg, '5-director-memory')
  await dlg.getByRole('button', { name: 'Close' }).last().click()
  await expect(dlg).toHaveCount(0)
})

test('flag off: neither row is in the menus', async ({ page }) => {
  await flag(page, false)
  const worker = await openColumns(page, ids.workerSid)
  let menu = await openMenu(worker)
  await openKebabGroup(menu, 'session-kebab-session')
  await expect(menu.getByTestId('session-kebab-details')).toBeVisible()
  await expect(menu.getByTestId('session-kebab-context-layers')).toHaveCount(0)
  await shot(menu, '6-flag-off-menu')
  // The same button closes its menu.
  await worker.locator('.session-panel-header .task-kebab-btn').click()
  await expect(page.locator('.task-kebab-menu')).toHaveCount(0)
  const director = page.locator(`.main-page-session-column .session-panel[data-session-id="${ids.directorSid}"]`)
  menu = await openMenu(director)
  // The task half loads with the task: its Watch row says it is there.
  await expect(menu.getByTestId('task-kebab-watch').or(menu.getByTestId('kebab-group-dates')).first()).toBeVisible({ timeout: 30_000 })
  await expect(menu.getByTestId('kebab-memory-instructions')).toHaveCount(0)
})
