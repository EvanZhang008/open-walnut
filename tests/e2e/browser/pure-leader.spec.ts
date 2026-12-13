/**
 * The + menu's Pure leader row (experiment pure_leader; web/src/components/sessions/pure-leader-choice.ts,
 * src/core/org/pure-leader.ts; 2026-12-10, the user: "turn a button on, pure leader"; the design he
 * agreed: "Yes go, A is good,"). Real clicks on a real session panel:
 *   1. the row sits in This task under Threads, reads Auto · Off, and its flyout says what each value does;
 *   2. On saves pure_leader and the row reads On, the flyout staying open; Off stores false; Auto clears it;
 *   3. its value and the Threads row's sit in one column (the chevron follows a value at the row's gap);
 *   4. it reads On after a reload; with Threads modes off it is This task's only choice row;
 *   5. with the experiment off the row is gone;
 *   6. the New task draft offers it too (2026-12-12, the user: "create session create task的时候都应该能选择"):
 *      Auto by default, and On picked there is the new task's from its first message.
 */
import fs from 'node:fs/promises'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { REAL_PANEL, draftComposer, openDraftOnCwd } from './draft-helpers'
import { isolateUiPrefs, presetPanelView } from './todo-panel-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const API = `http://localhost:${TEST_PORT}`
const SHOT_DIR = `${process.env.WALNUT_TASK_DIR || '/tmp'}/shots/pure-leader`

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
test.describe.configure({ mode: 'serial' })

const litter: string[] = []

async function setFlags(flags: Record<string, boolean>): Promise<void> {
  const res = await fetch(`${API}/api/config`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ experimental: flags }) })
  if (!res.ok) throw new Error(`config ${res.status}`)
}

const taskOf = async (id: string) => ((await (await fetch(`${API}/api/tasks/${id}`)).json()) as { task: { pure_leader?: boolean } }).task

async function openHome(page: Page): Promise<void> {
  await page.setContent(`<a href="${API}/">Open Walnut</a>`)
  await page.getByRole('link', { name: 'Open Walnut', exact: true }).click()
  await page.waitForLoadState('load')
  await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 90_000 })
}

async function startTask(page: Page, fixtureRoot: string): Promise<{ taskId: string; panel: Locator }> {
  await openDraftOnCwd(page, `${fixtureRoot}/projects/walnut`, { engine: 'Claude' })
  const response = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/sessions/quick-start')
  await draftComposer(page).fill('snapshot-clean-turn:Fleet cost review ready')
  await draftComposer(page).press('Enter')
  const out = (await (await response).json()) as { taskId: string; sessionId: string }
  litter.push(out.taskId)
  const panel = page.locator(`${REAL_PANEL}[data-session-id="${out.sessionId}"]`)
  await expect(panel.getByText('Fleet cost review ready', { exact: true }).first()).toBeVisible({ timeout: 60_000 })
  return { taskId: out.taskId, panel }
}

test.afterAll(async () => {
  await setFlags({ pure_leader: false, threads_modes: false }).catch(() => undefined)
  for (const id of litter) await fetch(`${API}/api/tasks/${id}?force=true`, { method: 'DELETE' }).catch(() => undefined)
})

test('Pure leader on and off from the + menu', async ({ page }) => {
  test.setTimeout(480_000)
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  await fs.mkdir(SHOT_DIR, { recursive: true })
  await setFlags({ pure_leader: true, threads_modes: true })
  const pageErrors: string[] = []
  page.on('pageerror', (e) => pageErrors.push(e.message))
  await isolateUiPrefs(page)
  await presetPanelView(page, { section: 'all', project: '' })
  await openHome(page)
  const { taskId, panel } = await startTask(page, fixtureRoot)

  // ── 1. The row, Auto · Off (no subtasks), under Threads; its flyout says what each value does ──
  await panel.locator('.session-panel-input .chat-plus-btn').first().click()
  const row = panel.getByTestId('plus-choice-pure-leader')
  await expect(row).toBeVisible()
  await expect(row).toContainText('Pure leader')
  await expect(row.locator('.chat-plus-menu-control-value')).toHaveText('Auto · Off')
  const threadsRow = panel.getByTestId('plus-choice-threads')
  await expect(threadsRow).toBeVisible()
  expect((await row.boundingBox())!.y).toBeGreaterThan((await threadsRow.boundingBox())!.y)
  // ── 3. One column for the two values ──
  const xOf = async (r: Locator) => (await r.locator('.chat-plus-menu-control-value').boundingBox())!
  const [a, b] = [await xOf(threadsRow), await xOf(row)]
  expect(Math.abs((a.x + a.width) - (b.x + b.width)), 'the values end in one column').toBeLessThanOrEqual(1)
  await row.click()
  const flyout = page.getByRole('menu', { name: 'Pure leader' })
  await expect(flyout).toBeVisible()
  const option = (name: string) => flyout.getByRole('menuitemradio', { name: new RegExp(`^${name}`) })
  await expect(option('Auto')).toHaveAttribute('aria-checked', 'true')
  await expect(option('Auto')).toContainText('one still open (now off)')
  await expect(option('On')).toContainText('Walnut reminds it, never stops it.')
  const cut = await flyout.locator('.chat-plus-choice-text, .chat-plus-choice-text *').evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent))
  expect(cut, 'nothing cut in the flyout').toEqual([])
  await page.screenshot({ path: `${SHOT_DIR}/1-flyout-off.png`, clip: { x: 403, y: 380, width: 1037, height: 520 } })

  // ── 2. On saves it, the row reads On, the flyout stays; Off clears it ──
  await option('On').click()
  await expect.poll(async () => (await taskOf(taskId)).pure_leader).toBe(true)
  await expect(row.locator('.chat-plus-menu-control-value')).toHaveText('On')
  await expect(flyout).toBeVisible()
  await expect(option('On')).toHaveAttribute('aria-checked', 'true')
  await page.screenshot({ path: `${SHOT_DIR}/2-flyout-on.png`, clip: { x: 403, y: 380, width: 1037, height: 520 } })
  await option('Off').click()
  await expect.poll(async () => (await taskOf(taskId)).pure_leader).toBe(false)
  await expect(row.locator('.chat-plus-menu-control-value')).toHaveText('Off')
  await option('Auto').click()
  await expect.poll(async () => (await taskOf(taskId)).pure_leader).toBeUndefined()
  await expect(row.locator('.chat-plus-menu-control-value')).toHaveText('Auto · Off')
  // Three open subtasks: Auto reads On, live, with the menu open.
  for (const t of ['Count east', 'Count west', 'Count north']) {
    const res = await fetch(`${API}/api/tasks`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: t, parent_task_id: taskId }) })
    litter.push(((await res.json()) as { task: { id: string } }).task.id)
  }
  await expect(row.locator('.chat-plus-menu-control-value')).toHaveText('Auto · On', { timeout: 30_000 })
  await expect(option('Auto')).toContainText('one still open (now on)')
  // On again, then a reload: it reads On from the server.
  await option('On').click()
  await expect.poll(async () => (await taskOf(taskId)).pure_leader).toBe(true)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  const reopen = async () => {
    await page.reload()
    await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 90_000 })
    await expect(panel.locator('.session-panel-input .chat-plus-btn').first()).toBeVisible({ timeout: 60_000 })
    await panel.locator('.session-panel-input .chat-plus-btn').first().click()
  }
  await reopen()
  await expect(panel.getByTestId('plus-choice-pure-leader').locator('.chat-plus-menu-control-value')).toHaveText('On')
  // Threads modes off: the row alone under This task, and Off from there.
  await page.keyboard.press('Escape')
  await setFlags({ pure_leader: true, threads_modes: false })
  await reopen()
  await expect(panel.getByTestId('plus-choice-threads')).toHaveCount(0)
  await expect(panel.getByText('This task', { exact: true })).toBeVisible()
  await panel.getByTestId('plus-choice-pure-leader').click()
  await page.getByRole('menu', { name: 'Pure leader' }).getByRole('menuitemradio', { name: /^Auto/ }).click()
  await expect.poll(async () => (await taskOf(taskId)).pure_leader).toBeUndefined()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')

  // ── 4. The experiment off: no row ──
  // The config's experimental object is written whole: Threads modes stays on, so its row shows beside.
  await setFlags({ pure_leader: false, threads_modes: true })
  await reopen()
  await expect(panel.getByTestId('plus-choice-threads')).toBeVisible()
  await expect(panel.getByTestId('plus-choice-pure-leader')).toHaveCount(0)
  expect(pageErrors).toEqual([])
})

test('the New task draft offers Pure leader, and On rides the create', async ({ page }) => {
  test.setTimeout(300_000)
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  await setFlags({ pure_leader: true, threads_modes: true })
  await isolateUiPrefs(page)
  await presetPanelView(page, { section: 'all', project: '' })
  await openHome(page)
  const draft = await openDraftOnCwd(page, `${fixtureRoot}/projects/walnut`, { engine: 'Claude' })
  const modelBefore = await draft.locator('.draft-model-select').first().textContent()
  await draft.locator('.chat-plus-btn').first().click()
  const row = draft.getByTestId('plus-choice-pure-leader')
  await expect(row).toBeVisible()
  await expect(row.locator('.chat-plus-menu-control-value')).toHaveText('Auto')
  await row.click()
  const flyout = page.getByRole('menu', { name: 'Pure leader' })
  await expect(flyout.getByRole('menuitemradio', { name: /^Auto/ })).toHaveAttribute('aria-checked', 'true')
  await fs.mkdir(SHOT_DIR, { recursive: true })
  await flyout.getByRole('menuitemradio', { name: /^On/ }).click()
  await expect(row.locator('.chat-plus-menu-control-value')).toHaveText('On')
  await page.screenshot({ path: `${SHOT_DIR}/3-draft-on.png` })
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  // The pick is about the task: the draft's engine and model are as they were.
  await expect(draft.locator('.draft-model-select').first()).toHaveText(modelBefore ?? '')
  const response = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/sessions/quick-start')
  await draftComposer(page).fill('snapshot-clean-turn:Lead the audit ready')
  await draftComposer(page).press('Enter')
  const res = await response
  expect((res.request().postDataJSON() as { taskMeta?: { pure_leader?: boolean } }).taskMeta?.pure_leader).toBe(true)
  const out = (await res.json()) as { taskId: string }
  litter.push(out.taskId)
  await expect.poll(async () => (await taskOf(out.taskId)).pure_leader).toBe(true)
})
