/**
 * ORG rules and memory in the UI (web/src/components/org/NodeOrgRules.tsx, experiment
 * `org_rules_panel`; 2026-12-11, the user: each level, the CEO, a VP or a Director, keeps at most 20
 * rules of 1 to 3 sentences, and a memory of what it learned):
 *   - off: the VP's Memory & instructions panel has no ORG rules section, and a Director's menu no row
 *   - on: the VP's panel shows Rules 0 / 20 and Memory 0 / 20; a fourth sentence turns the counter
 *     red and keeps Add off; a rule of two sentences is added, stamped "you", kept on the server, and
 *     still there after closing, reopening and a reload; Edit rewords it; a memory with its source is
 *     added; an edit of an item an agent changed meanwhile is refused and keeps the words as a new
 *     item; Delete takes the rule off
 *   - a Director's right-click "ORG rules & memory…" opens its own lists and takes the keyboard focus;
 *     words typed and not saved keep the dialog open on an outside click and Escape, and its X asks first
 *   - a full panel keeps whose it is in its pinned head, fades the rows on the side with more to scroll, and says
 *     why a full list's Add is off
 *   - a Director below a Director, which the Org page does not list, opens the same lists from its
 *     task menu, with only `org_rules_panel` on
 * The fixture is shared, so this file makes its own VP and tasks and removes them.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import fs from 'node:fs/promises'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs, selectSection } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { expectDialogTitleType } from './dialog-title'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const NAME = `Lagoon ${STAMP}`
const SHOTS = `${process.env.WALNUT_TASK_DIR || 'test-results'}/shots/org-rules`
const made: string[] = []
let vpId = ''
let directorId = ''
let subDirectorId = ''

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)
test.use({ viewport: { width: 1280, height: 800 } })

const rulesOf = async (request: APIRequestContext, node: string) =>
  (await (await request.get(`/api/v1/org/rules?node=${encodeURIComponent(node)}`)).json()) as { rules: Array<{ text: string; by?: string; rev: string }>; memory: Array<{ text: string; source?: string; rev: string }> }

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
  // A Director under a Director: the Org page lists only the first layer, its task menu reaches it.
  subDirectorId = await createTask(request, `Zone checks ${STAMP}`, directorId)
  await createTask(request, `One zone's balloon ${STAMP}`, subDirectorId)
})

test.afterAll(async ({ request }) => {
  // What each node's file keeps goes first (the folders outlive the tasks, and a deleted task is no node).
  for (const node of [vpId, directorId, subDirectorId]) {
    for (const kind of ['rule', 'memory']) {
      for (let n = 0; n < 25; n++) if (!(await request.delete(`/api/v1/org/rules/${node}/${kind}/1`)).ok()) break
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

/** A picture of a small floating thing (a menu) with a margin of the page around it. */
async function shotAround(page: Page, what: ReturnType<Page['locator']>, path: string) {
  const b = (await what.boundingBox())!
  const pad = 24
  const x = Math.max(0, b.x - pad)
  const y = Math.max(0, b.y - pad)
  await page.screenshot({ path, clip: { x, y, width: Math.min(1280 - x, b.width + 2 * pad), height: Math.min(800 - y, b.height + 2 * pad) } })
}

/** Scrolls the panel so `what` starts just under its pinned head: no row cut at the top of a picture. */
async function scrollUnderHead(panel: ReturnType<Page['locator']>, what: ReturnType<Page['locator']>) {
  const target = await what.elementHandle()
  await panel.evaluate((el, t) => {
    const head = el.querySelector('.am-head')!.getBoundingClientRect()
    el.scrollTop += (t as Element).getBoundingClientRect().top - head.bottom - 8
  }, target)
  await expect.poll(async () => panel.evaluate((el) => el.getAttribute('data-more-above') !== null)).toBe(true)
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
  // Its head has the node's name under the title: the close key stays level with the title.
  await expectDialogTitleType(panel.locator('.am-head .app-modal-title'), 'Memory & instructions')
  return panel
}

test('off: no ORG rules section in the VP\'s panel, and no row in a Director\'s menu', async ({ page }) => {
  await openOrg(page, false)
  const panel = await openPanel(page)
  await expect(panel.getByTestId('am-duties')).toBeVisible()
  await expect(panel.getByTestId('org-rules')).toHaveCount(0)
  await panel.screenshot({ path: `${SHOTS}/old-panel.png` })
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
  // The rules list alone: the whole of it fits the picture, its Add key and the memory's below it.
  await rules.getByTestId('or-list-rule').screenshot({ path: `${SHOTS}/refused.png` })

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
  // The panel's top, as the old one's picture: the new section sits under Core instructions, its title and words in view.
  await panel.evaluate((el) => { el.scrollTop = 0 })
  await expect(panel.getByTestId('org-rules').getByText('ORG rules & memory', { exact: true })).toBeInViewport()
  await expect(panel.getByTestId('or-who')).toBeInViewport()
  await panel.screenshot({ path: `${SHOTS}/vp-panel.png` })

  // Closed, opened again, reloaded: still there.
  await panel.getByRole('button', { name: 'Close' }).first().click()
  await expect(panel).toHaveCount(0)
  await page.reload()
  await expect(page.getByTestId('org-page')).toBeVisible()
  panel = await openPanel(page)
  await expect(panel.getByTestId('or-item-rule-1')).toContainText(rule)

  await panel.getByTestId('or-edit-rule-1').click()
  // The caret starts after the words: typing goes on from their end (a walk on the user's data typed at the start).
  await expect.poll(() => panel.getByTestId('or-input-rule').evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.value.length].join('/')))
    .toBe(`${rule.length}/${rule.length}`)
  await panel.screenshot({ path: `${SHOTS}/editing.png` })
  await panel.getByTestId('or-input-rule').fill('Verify every cause in the actual run before you report it.')
  await panel.getByTestId('or-save-rule').click()
  await expect(panel.getByTestId('or-item-rule-1')).toContainText('Verify every cause in the actual run before you report it.')
  await expect.poll(async () => (await rulesOf(request, vpId)).rules[0]?.text).toBe('Verify every cause in the actual run before you report it.')

  // An agent changes the rule while its Edit box is open: the save is refused, nothing is overwritten,
  // and the typed words stay, offered as a new rule.
  await panel.getByTestId('or-edit-rule-1').click()
  await panel.getByTestId('or-input-rule').fill('Words typed over an old version.')
  const meanwhile = await request.put(`/api/v1/org/rules/${vpId}/rule/1`, { data: { text: 'Changed by an agent meanwhile.', rev: (await rulesOf(request, vpId)).rules[0]!.rev } })
  expect(meanwhile.ok(), await meanwhile.text()).toBe(true)
  await panel.getByTestId('or-save-rule').click()
  await expect(panel.getByTestId('or-error')).toContainText('changed since you opened it')
  await expect(panel.getByTestId('or-item-rule-1')).toContainText('Changed by an agent meanwhile.')
  await expect(panel.getByTestId('or-input-rule')).toHaveValue('Words typed over an old version.')
  await expect(panel.getByTestId('or-save-rule')).toHaveText('Add rule')
  expect((await rulesOf(request, vpId)).rules.map((r) => r.text)).toEqual(['Changed by an agent meanwhile.'])
  await panel.getByTestId('or-draft-rule').getByRole('button', { name: 'Cancel' }).click()

  // Delete asks once more in the shared confirm; Keep leaves it.
  await panel.getByTestId('or-delete-rule-1').click()
  let ask = page.getByRole('dialog', { name: /Delete rule 1\?/ })
  await expect(ask).toBeVisible()
  // The keyboard starts on Keep: an extra Enter keeps the rule. The text is named as the rule's.
  await expect(ask.getByRole('button', { name: 'Keep' })).toBeFocused()
  // Opened by a click, it still shows where the keyboard is: a ring on Keep.
  expect(await ask.getByRole('button', { name: 'Keep' }).evaluate((b) => getComputedStyle(b).outlineStyle)).toBe('solid')
  await expect(ask).toContainText('The rule: \u201cChanged by an agent meanwhile.\u201d')
  await page.screenshot({ path: `${SHOTS}/delete-confirm.png` })
  await ask.getByRole('button', { name: 'Keep' }).click()
  await expect(ask).toHaveCount(0)
  await expect(panel).toBeVisible()
  await expect(panel.getByTestId('or-n-rule')).toHaveText('1 / 20')
  await panel.getByTestId('or-delete-rule-1').click()
  ask = page.getByRole('dialog', { name: /Delete rule 1\?/ })
  await ask.getByRole('button', { name: 'Delete' }).click()
  await expect(panel.getByTestId('or-n-rule')).toHaveText('0 / 20')
  await expect.poll(async () => (await rulesOf(request, vpId)).rules.length).toBe(0)
  expect((await rulesOf(request, vpId)).memory).toEqual([expect.objectContaining({ source: '/data/evidence/zone-skew.md' })])
})

test('a Director\'s right-click opens its own lists; unsaved words keep the dialog open', async ({ page, request }) => {
  await openOrg(page, true)
  const card = await openDirectorCard(page)
  await card.locator(`[data-testid="org-leader"][data-task-id="${directorId}"]`).click({ button: 'right' })
  await expect(page.getByTestId('org-director-menu').getByRole('menuitem', { name: 'ORG rules & memory…' })).toBeVisible()
  await shotAround(page, page.getByTestId('org-director-menu'), `${SHOTS}/director-right-click.png`)
  await page.getByTestId('org-director-menu').getByRole('menuitem', { name: 'ORG rules & memory…' }).click()
  const dialog = page.getByTestId('org-rules-dialog')
  await expect(dialog).toBeVisible()
  // The keyboard is in it, and Tab stays in it (the chart sheet under it keeps its own trap).
  const focusIn = () => page.evaluate(() => !!document.activeElement?.closest('[data-testid="org-rules-dialog"]'))
  await expect.poll(focusIn).toBe(true)
  for (let i = 0; i < 6; i++) await page.keyboard.press('Tab')
  expect(await focusIn()).toBe(true)
  await dialog.getByTestId('or-add-rule').click()
  await dialog.getByTestId('or-input-rule').fill('Name the run record you read in each cause.')
  await expect(dialog).toHaveAttribute('data-held', 'true')
  await page.mouse.click(10, 10)
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  // The X asks before it drops them; Keep leaves the words where they were.
  await dialog.getByRole('button', { name: 'Close' }).click()
  const discard = page.getByRole('dialog', { name: /Discard the unsaved words\?/ })
  await expect(discard).toBeVisible()
  await discard.getByRole('button', { name: 'Keep' }).click()
  await expect(dialog.getByTestId('or-input-rule')).toHaveValue('Name the run record you read in each cause.')
  await dialog.getByTestId('or-save-rule').click()
  await expect(dialog.getByTestId('or-item-rule-1')).toContainText('Name the run record you read in each cause.')
  await dialog.screenshot({ path: `${SHOTS}/director-dialog.png` })
  expect((await rulesOf(request, directorId)).rules[0]?.text).toBe('Name the run record you read in each cause.')
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(dialog).toHaveCount(0)
  // The chart it was opened from is still there.
  await expect(page.getByTestId('org-chart')).toBeVisible()
})

test('a Director below a Director opens its lists from its task menu, the Leaders view off', async ({ page, request }) => {
  await isolateUiPrefs(page)
  await pinPageFlags(page, { org_rules_panel: true, org_leaders: false })
  await loadHome(page)
  await page.locator('.todo-search-input').fill(`Zone checks ${STAMP}`)
  await selectSection(page, 'All')
  const row = page.locator(`.todo-panel [data-peek-row][data-task-id="${subDirectorId}"]`)
  await expect(row).toBeVisible({ timeout: 30_000 })
  await row.getByRole('button', { name: 'More actions' }).click()
  const menu = page.locator('.task-kebab-menu:visible')
  await expect(menu.getByTestId('kebab-org-rules')).toBeVisible()
  await shotAround(page, menu, `${SHOTS}/director-menu.png`)
  await menu.getByTestId('kebab-org-rules').click()
  const dialog = page.getByTestId('org-rules-dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByTestId('or-who')).toContainText('This Director\'s session and every session of the tasks below it')
  await dialog.getByTestId('or-add-rule').click()
  await dialog.getByTestId('or-input-rule').fill('Read the balloon pod history before you name a zone.')
  await dialog.getByTestId('or-save-rule').click()
  await expect(dialog.getByTestId('or-item-rule-1')).toContainText('Read the balloon pod history before you name a zone.')
  expect((await rulesOf(request, subDirectorId)).rules.map((r) => r.text)).toEqual(['Read the balloon pod history before you name a zone.'])
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(dialog).toHaveCount(0)
})

test('a full VP panel, 20 rules and 20 memories, keeps its head and its Save in view', async ({ page, request }) => {
  const had = await rulesOf(request, vpId)
  for (let i = had.rules.length + 1; i <= 20; i++) {
    const r = await request.post(`/api/v1/org/rules/${vpId}`, { data: { kind: 'rule', text: `Rule ${i}: read the run records of the change before you name its cause, and say which one you read.` } })
    expect(r.ok(), await r.text()).toBe(true)
  }
  for (let i = had.memory.length + 1; i <= 20; i++) {
    const m = await request.post(`/api/v1/org/rules/${vpId}`, { data: { kind: 'memory', text: `Learning ${i}: the cause read from source code was wrong; the run history showed the real one.`, source: `/data/evidence/case-${i}.md` } })
    expect(m.ok(), await m.text()).toBe(true)
  }
  await openOrg(page, true)
  const panel = await openPanel(page)
  await expect(panel.getByTestId('or-n-rule')).toHaveText('20 / 20')
  await expect(panel.getByTestId('or-n-memory')).toHaveText('20 / 20')
  await expect(panel.getByTestId('or-add-rule')).toBeDisabled()
  await expect(panel.getByTestId('or-full-rule')).toHaveText('20 is the most a list keeps: fold one into another or delete one to add.')
  // More below: the rows fade out above the pinned footer; nothing above yet.
  await expect(panel).toHaveAttribute('data-more-below', 'true')
  await expect(panel).not.toHaveAttribute('data-more-above', 'true')
  // The rules list's end: its last rows, Add a rule off with the words saying why, then Memory, 20 / 20.
  await scrollUnderHead(panel, panel.getByTestId('or-item-rule-18'))
  await expect(panel.getByTestId('or-add-rule')).toBeInViewport()
  await expect(panel.getByTestId('or-full-rule')).toBeInViewport()
  await expect(panel.getByTestId('or-n-memory')).toBeInViewport()
  await panel.screenshot({ path: `${SHOTS}/vp-panel-full-rules-end.png` })
  // The memory list from its heading: each row's keys beside their own words; the X above and Close
  // and Save below still on screen, and whose lists these are in the pinned head.
  await scrollUnderHead(panel, panel.getByTestId('or-list-memory'))
  await expect(panel.getByTestId('or-n-memory')).toBeInViewport()
  await expect(panel.getByTestId('or-item-memory-1')).toBeInViewport()
  await expect(panel.getByRole('button', { name: 'Close' }).first()).toBeInViewport()
  await expect(panel.getByTestId('am-save')).toBeInViewport()
  await expect(panel.getByTestId('am-head')).toContainText(NAME)
  await expect(panel.getByTestId('am-head')).toBeInViewport()
  await expect(panel).toHaveAttribute('data-more-above', 'true')
  await expect(panel).toHaveAttribute('data-more-below', 'true')
  await panel.screenshot({ path: `${SHOTS}/vp-panel-full-middle.png` })
  // The memory list's end: its last rows whole, its Add off and the words saying why.
  await scrollUnderHead(panel, panel.getByTestId('or-item-memory-18'))
  await expect(panel.getByTestId('or-add-memory')).toBeDisabled()
  await expect(panel.getByTestId('or-full-memory')).toBeInViewport()
  await panel.screenshot({ path: `${SHOTS}/vp-panel-full-memory-end.png` })
  await panel.getByRole('button', { name: 'Close' }).first().click()
})

test('a Director opened from the Org list reaches its lists from a key on its card', async ({ page }) => {
  await openOrg(page, true)
  // The list shows this VP alone, its Directors' fold open.
  await page.getByTestId('org-search').fill(STAMP)
  const toggle = page.getByTestId('org-leaders-toggle').first()
  await expect(toggle).toBeVisible({ timeout: 30_000 })
  if ((await toggle.getAttribute('data-open')) !== 'true') await toggle.click()
  const row = page.locator(`[data-testid="org-director-row"][data-task-id="${directorId}"]`).first()
  await expect(row).toBeVisible({ timeout: 30_000 })
  await row.click()
  // It has no chat yet, so no chat menu: its card beside the list has the key, reached by the keyboard too.
  const key = page.getByTestId('org-side').getByTestId('org-side-rules')
  await expect(key).toBeVisible()
  // The card's head and body, not the empty panel below them.
  const side = (await page.getByTestId('org-side').boundingBox())!
  const body = (await page.getByTestId('org-side').locator('.org-side-card-body').boundingBox())!
  await page.screenshot({ path: `${SHOTS}/director-card.png`, clip: { x: side.x, y: side.y, width: side.width, height: body.y + body.height + 16 - side.y } })
  await key.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByTestId('org-rules-dialog')
  await expect(dialog.getByTestId('or-item-rule-1')).toContainText('Name the run record you read in each cause.')
  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(dialog).toHaveCount(0)
})
