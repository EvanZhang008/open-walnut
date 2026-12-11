/**
 * ORG rules and memory in the UI (web/src/components/org/NodeOrgRules.tsx, experiment
 * `org_rules_panel`; 2026-12-11, the user: each level, the CEO, a VP or a Director, keeps at most 20
 * rules of 1 to 3 sentences, and a memory of what it learned):
 *   - off: the VP's Memory & instructions panel has no ORG rules section, and a Director's menu no row
 *   - on: the VP's panel shows Rules 0 / 20 and Memory 0 / 20; a fourth sentence turns the counter
 *     red and keeps Add off; a rule of two sentences is added, stamped "you", kept on the server, and
 *     still there after closing, reopening and a reload; Edit rewords it; a memory with its source is
 *     added; Delete takes the rule off
 *   - a Director's right-click "ORG rules & memory…" opens its own lists; words typed and not saved
 *     keep the dialog open on an outside click
 * The fixture is shared, so this file makes its own VP and tasks and removes them.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import fs from 'node:fs/promises'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const NAME = `Lagoon ${STAMP}`
const SHOTS = `${process.env.WALNUT_TASK_DIR || 'test-results'}/shots/org-rules`
const made: string[] = []
let vpId = ''
let directorId = ''

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)
test.use({ viewport: { width: 1280, height: 800 } })

const rulesOf = async (request: APIRequestContext, node: string) =>
  (await (await request.get(`/api/v1/org/rules?node=${encodeURIComponent(node)}`)).json()) as { rules: Array<{ text: string; by?: string }>; memory: Array<{ text: string; source?: string }> }

async function createTask(request: APIRequestContext, title: string, parent?: string): Promise<string> {
  const res = await request.post('/api/tasks', { data: { title, project: NAME, source: 'local' } })
  expect(res.ok(), await res.text()).toBe(true)
  const id = ((await res.json()) as { task: { id: string } }).task.id
  made.push(id)
  if (parent) expect((await request.patch(`/api/tasks/${id}`, { data: { parent_task_id: parent } })).ok()).toBe(true)
  return id
}

test.beforeAll(async ({ request }) => {
  if (TEST_PORT === 3456) throw new Error('These checks write tasks and rules: run them on a test server, never production')
  const res = await request.post('/api/v1/org/vps', { data: { name: NAME } })
  expect(res.ok(), await res.text()).toBe(true)
  vpId = ((await res.json()) as { task: { id: string } }).task.id
  directorId = await createTask(request, `Fleet cost ${STAMP}`)
  await createTask(request, `Why one zone is busier ${STAMP}`, directorId)
})

test.afterAll(async ({ request }) => {
  // What each node's file keeps goes first (the folders outlive the tasks, and a deleted task is no node).
  for (const node of [vpId, directorId]) {
    for (const kind of ['rule', 'memory']) {
      for (let n = 0; n < 5; n++) if (!(await request.delete(`/api/v1/org/rules/${node}/${kind}/1`)).ok()) break
    }
  }
  for (const id of [...[...made].reverse(), vpId]) {
    for (let i = 0; i < 10; i++) {
      const res = await request.delete(`/api/tasks/${id}?force=true`)
      if (res.ok() || res.status() === 404) break
      await new Promise((r) => setTimeout(r, 500))
    }
  }
  await request.delete(`/api/v1/projects/${encodeURIComponent(NAME)}`).catch(() => undefined)
})

async function openOrg(page: Page, on: boolean) {
  await isolateUiPrefs(page)
  await pinPageFlags(page, { org_rules_panel: on, org_leaders: true })
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
}

/** The VP's card on the Org chart, its Directors' fold open. */
async function openDirectorCard(page: Page) {
  await page.getByTestId('org-open-chart').click()
  const card = page.locator(`[data-testid="org-chart-vp"][data-project="${NAME}"]`)
  await expect(card).toBeVisible()
  const toggle = card.getByTestId('org-leaders-toggle')
  if ((await toggle.getAttribute('data-open')) !== 'true') await toggle.click()
  await expect(toggle).toHaveAttribute('data-open', 'true')
  return card
}

async function openPanel(page: Page) {
  await page.getByTestId('org-search').fill(STAMP)
  const channel = page.getByTestId('org-channel').filter({ hasText: STAMP }).first()
  await channel.click()
  await expect(channel).toHaveAttribute('aria-selected', 'true')
  await page.getByTestId('org-detail-chat-tools').locator('.task-kebab-btn').click()
  await page.locator('.task-kebab-menu').getByTestId('kebab-memory-instructions').click()
  const panel = page.getByTestId('agent-memory-panel')
  await expect(panel).toBeVisible()
  return panel
}

test('off: no ORG rules section in the VP\'s panel, and no row in a Director\'s menu', async ({ page }) => {
  await openOrg(page, false)
  const panel = await openPanel(page)
  await expect(panel.getByTestId('am-duties')).toBeVisible()
  await expect(panel.getByTestId('org-rules')).toHaveCount(0)
  await panel.getByRole('button', { name: 'Close' }).first().click()
  const card = await openDirectorCard(page)
  await card.locator(`[data-testid="org-leader"][data-task-id="${directorId}"]`).click({ button: 'right' })
  await expect(page.getByTestId('org-director-menu').getByRole('menuitem')).toHaveText(['Open chat', 'Open task', 'Remove from Directors'])
  await page.keyboard.press('Escape')
})

test('on: a VP\'s rules are added, refused past 3 sentences, edited, kept, and deleted; a memory keeps its source', async ({ page, request }) => {
  await fs.mkdir(SHOTS, { recursive: true })
  await openOrg(page, true)
  let panel = await openPanel(page)
  const rules = panel.getByTestId('org-rules')
  await expect(rules).toBeVisible()
  await expect(rules.getByTestId('or-n-rule')).toHaveText('0 / 20')
  await expect(rules.getByTestId('or-n-memory')).toHaveText('0 / 20')

  await rules.getByTestId('or-add-rule').click()
  const box = rules.getByTestId('or-input-rule')
  await box.fill('Check the run. Then the logs. Then the code. Then report.')
  await expect(rules.getByTestId('or-count-rule')).toHaveText('4 sentences: at most 3.')
  await expect(rules.getByTestId('or-save-rule')).toBeDisabled()
  await rules.screenshot({ path: `${SHOTS}/refused.png` })

  const rule = 'Every investigation verifies its cause in the logs and the actual run where it can, not only in the code. Say which record you read.'
  await box.fill(rule)
  await expect(rules.getByTestId('or-count-rule')).toHaveText('2 of 3 sentences')
  await rules.getByTestId('or-save-rule').click()
  await expect(rules.getByTestId('or-item-rule-1')).toContainText(rule)
  await expect(rules.getByTestId('or-item-rule-1')).toContainText('you')
  await expect(rules.getByTestId('or-n-rule')).toHaveText('1 / 20')
  expect((await rulesOf(request, vpId)).rules).toEqual([expect.objectContaining({ text: rule, by: 'you' })])

  await rules.getByTestId('or-add-memory').click()
  await rules.getByTestId('or-input-memory').fill('Two causes read from source were wrong; the run history showed the real one.')
  await rules.getByTestId('or-source').fill('/data/evidence/zone-skew.md')
  await rules.getByTestId('or-save-memory').click()
  await expect(rules.getByTestId('or-item-memory-1')).toContainText('/data/evidence/zone-skew.md')
  await rules.getByTestId('or-item-rule-1').hover()
  await panel.screenshot({ path: `${SHOTS}/vp-panel.png` })

  // Closed, opened again, reloaded: still there.
  await panel.getByRole('button', { name: 'Close' }).first().click()
  await expect(panel).toHaveCount(0)
  await page.reload()
  await expect(page.getByTestId('org-page')).toBeVisible()
  panel = await openPanel(page)
  await expect(panel.getByTestId('or-item-rule-1')).toContainText(rule)

  await panel.getByTestId('or-item-rule-1').hover()
  await panel.getByTestId('or-edit-rule-1').click()
  await panel.getByTestId('or-input-rule').fill('Verify every cause in the actual run before you report it.')
  await panel.getByTestId('or-save-rule').click()
  await expect(panel.getByTestId('or-item-rule-1')).toContainText('Verify every cause in the actual run before you report it.')
  await expect.poll(async () => (await rulesOf(request, vpId)).rules[0]?.text).toBe('Verify every cause in the actual run before you report it.')

  // Delete asks once more; Keep leaves it.
  await panel.getByTestId('or-item-rule-1').hover()
  await panel.getByTestId('or-delete-rule-1').click()
  await panel.getByRole('button', { name: 'Keep rule 1' }).click()
  await expect(panel.getByTestId('or-n-rule')).toHaveText('1 / 20')
  await panel.getByTestId('or-item-rule-1').hover()
  await panel.getByTestId('or-delete-rule-1').click()
  await panel.getByTestId('or-delete-sure-rule-1').click()
  await expect(panel.getByTestId('or-n-rule')).toHaveText('0 / 20')
  await expect.poll(async () => (await rulesOf(request, vpId)).rules.length).toBe(0)
  expect((await rulesOf(request, vpId)).memory).toEqual([expect.objectContaining({ source: '/data/evidence/zone-skew.md' })])
})

test('a Director\'s right-click opens its own lists; unsaved words keep the dialog open', async ({ page, request }) => {
  await openOrg(page, true)
  const card = await openDirectorCard(page)
  await card.locator(`[data-testid="org-leader"][data-task-id="${directorId}"]`).click({ button: 'right' })
  await page.getByTestId('org-director-menu').getByRole('menuitem', { name: 'ORG rules & memory…' }).click()
  const dialog = page.getByTestId('org-rules-dialog')
  await expect(dialog).toBeVisible()
  await dialog.getByTestId('or-add-rule').click()
  await dialog.getByTestId('or-input-rule').fill('Name the run record you read in each cause.')
  await expect(dialog).toHaveAttribute('data-held', 'true')
  await page.mouse.click(10, 10)
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  await dialog.getByTestId('or-save-rule').click()
  await expect(dialog.getByTestId('or-item-rule-1')).toContainText('Name the run record you read in each cause.')
  await dialog.screenshot({ path: `${SHOTS}/director-dialog.png` })
  expect((await rulesOf(request, directorId)).rules[0]?.text).toBe('Name the run record you read in each cause.')
  await dialog.getByRole('button', { name: 'Close' }).last().click()
  await expect(dialog).toHaveCount(0)
  // The chart it was opened from is still there.
  await expect(page.getByTestId('org-chart')).toBeVisible()
})
