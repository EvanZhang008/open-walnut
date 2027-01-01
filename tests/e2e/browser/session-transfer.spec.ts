/**
 * Transfer a task to another engine or host, from the session panel's ⋮ menu
 * or the composer's "+" menu.
 *
 * The dialog's choices come from GET /api/v1/tasks/:id/transfer-options. A real
 * transfer needs real engines and hosts, so the POST is answered here and the
 * spec asserts the BODY the UI sent; the options are canned too, so the blocked
 * pair (an ACP engine on a remote host) is always there. One test reads the real
 * options route to prove the dialog renders the server's own answer.
 *
 * Covered: the blocked pair is disabled with its reason; "nothing would change"
 * disables Transfer with a hint; another host + instruction sends the right body (no
 * keep_source: a transfer keeps the task, 2026-12-18), the dialog closes, no toast (the task's
 * session opening is the result), and that session opens in the Home columns; a 409 shows the server's
 * words inline and keeps every choice; the Model pill starts on the source's model
 * and effort, the picker changes them, Permissions starts on the source's mode, and
 * only what changed goes into the request. Run under WebKit too:
 *   PW_WEBKIT=1 npx playwright test tests/e2e/browser/session-transfer.spec.ts --project webkit
 */
import { mkdirSync } from 'node:fs'
import { expect, test, type Locator, type Page, type Route } from '@playwright/test'
import { isolateUiPrefs } from './todo-panel-helpers'
import { openKebabGroup } from './kebab-group-helpers'
import { openMoreMenu } from './engine-settings-popover-helpers'
import { taskRowFromSearch } from './home-search-open'

const SESSION_ID = 'pw-vscode-session'
const TASK_ID = 'pw-task-vscode'
const TASK_TITLE = 'Editor fixture task'
// The session the canned move starts: a seeded session stands in for it.
const NEW_SESSION_ID = 'pw-tags-session'
const SHOTS = '/tmp/session-transfer'
const BLOCKED = 'Codex runs on this machine only for now'
/** A Transfer choice's whole row: its radio carries the test id, its words sit in the label around it. */
// `has` is queried inside each label, so the inner locator is page-rooted (a dialog-rooted one matches nothing).
const choiceRow = (dialog: Locator, testId: string) => dialog.locator('label', { has: dialog.page().getByTestId(testId) })

const OPTIONS = {
  taskId: TASK_ID,
  source: { sessionId: SESSION_ID, engine: 'claude', host: '__local__', cwd: '/work/editor-fixture', model: 'claude-opus-5-5[1m]', effort: 'high', permissionMode: 'accept' },
  engines: [{ id: 'claude', displayName: 'Claude Code' }, { id: 'codex', displayName: 'Codex' }],
  hosts: [
    { alias: '__local__', kind: 'laptop', probedAt: null },
    { alias: 'devbox', kind: 'dev-box', probedAt: null },
    { alias: '__cloudbox__', label: 'Cloud', kind: 'public-cloud-vm', probedAt: null },
  ],
  options: [
    { engine: 'claude', host: '__local__' },
    { engine: 'claude', host: 'devbox' },
    { engine: 'claude', host: '__cloudbox__' },
    { engine: 'codex', host: '__local__' },
    { engine: 'codex', host: 'devbox', blockedReason: BLOCKED },
    { engine: 'codex', host: '__cloudbox__', blockedReason: BLOCKED },
  ],
}

test.describe.configure({ timeout: 120_000 })
mkdirSync(SHOTS, { recursive: true })

const panelOf = (page: Page, sid: string) => page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)

async function cannedOptions(page: Page) {
  await page.route(`**/api/v1/tasks/${TASK_ID}/transfer-options`, (route) => route.fulfill({ json: OPTIONS }))
}

/** Boot, find the fixture task, open its session column by clicking the row's title. */
async function openSourcePanel(page: Page) {
  await isolateUiPrefs(page)
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.goto('/')
  const row = await taskRowFromSearch(page, SESSION_ID, TASK_ID)
  await row.locator('.todo-item-title').click()
  const panel = panelOf(page, SESSION_ID)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  return panel
}

async function openTransferFromPanel(page: Page) {
  await openSourcePanel(page)
  return openTransferRow(page)
}

async function openTransferRow(page: Page) {
  await panelOf(page, SESSION_ID).locator('.session-panel-title-meta .task-kebab-btn').click()
  // Transfer is a row of the session menu's Move & team group.
  await openKebabGroup(page.locator('.task-kebab-menu:visible'), 'kebab-group-move')
  const item = page.locator('.task-kebab-menu:visible [data-testid="task-kebab-transfer"]')
  await expect(item).toHaveText('Transfer harness/host…')
  await item.click()
  const dialog = page.getByTestId('transfer-dialog')
  await expect(dialog).toBeVisible()
  return dialog
}

/** Model, permissions and folder stand behind one line: open it. */
async function openRest(dialog: Locator) {
  const row = dialog.getByTestId('xfer-rest')
  await expect(row).toHaveAttribute('aria-expanded', 'false')
  await row.click()
  await expect(row).toHaveAttribute('aria-expanded', 'true')
}

test('the composer "+" -> More flyout opens the same Transfer dialog, right under Engine settings', async ({ page }) => {
  await cannedOptions(page)
  const panel = await openSourcePanel(page)
  // The task-bound rows join once the panel knows its task (the header kebab shows then).
  await expect(panel.locator('.session-panel-title-meta .task-kebab-btn')).toBeVisible()
  // A caller row: it lives in the portalled More flyout, never on the "+" menu itself.
  const more = await openMoreMenu(panel)
  const labels = (await more.locator('button.chat-plus-menu-item').allInnerTexts()).map((t) => t.trim())
  const at = labels.findIndex((t) => t.startsWith('Transfer harness/host…'))
  expect(at, labels.join(' | ')).toBeGreaterThan(0)
  expect(labels[at - 1]).toContain('Engine settings')
  await more.locator('button.chat-plus-menu-item', { hasText: 'Transfer harness/host…' }).click()
  await expect(page.locator('.chat-plus-menu[role=menu]')).toHaveCount(0)
  const dialog = page.getByTestId('transfer-dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('Now: Claude Code on This Mac')
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
})

test('transfer from the session menu: blocked pair, nothing-changes guard, submit and open the task\'s session', async ({ page }) => {
  await cannedOptions(page)
  let sent: Record<string, unknown> | null = null
  let release: () => void = () => {}
  const held = new Promise<void>((r) => { release = r })
  // The server runs a transfer as a job: POST answers 202 at once, the client
  // reads it back with short GETs until the job is done.
  let polls = 0
  await page.route(`**/api/v1/tasks/${TASK_ID}/transfer`, async (route: Route) => {
    sent = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ status: 202, json: { transferId: 'xf-test000000', state: 'running', sourceTaskId: TASK_ID } })
  })
  await page.route('**/api/v1/transfers/xf-test000000', async (route: Route) => {
    polls++
    if (polls < 2) { await route.fulfill({ status: 202, json: { transferId: 'xf-test000000', state: 'running' } }); return }
    await held
    await route.fulfill({
      json: {
        transferId: 'xf-test000000', state: 'done',
        // The same task: its id, and the session the move started (a seeded session stands in for it).
        taskId: TASK_ID, title: TASK_TITLE, sessionId: NEW_SESSION_ID, sourceTaskId: TASK_ID, sameTask: true,
        sourceCompleted: false, history: 'carried', target: { engine: 'claude', host: 'devbox', cwd: '/home/dev/editor-fixture' },
      },
    })
  })

  const dialog = await openTransferFromPanel(page)
  await expect(dialog).toContainText('Now: Claude Code on This Mac')
  await expect(dialog).toContainText('Same task: only where and how it runs changes')
  await expect(dialog).not.toContainText('new task')
  await expect(dialog.getByTestId('xfer-keep-source')).toHaveCount(0)
  // Pre-selected: the current engine and host.
  await expect(dialog.getByTestId('xfer-engine-claude')).toBeChecked()
  await expect(dialog.getByTestId('xfer-host-__local__')).toBeChecked()
  await expect(choiceRow(dialog, 'xfer-host-devbox')).toContainText('Dev box')
  // What kind of machine it is tells the others apart; the one Walnut runs on needs no telling.
  await expect(choiceRow(dialog, 'xfer-host-__local__')).not.toContainText('Laptop')
  // An internal alias shows the host's name, never the alias.
  await expect(choiceRow(dialog, 'xfer-host-__cloudbox__')).toContainText('Cloud')
  await expect(choiceRow(dialog, 'xfer-host-__cloudbox__')).not.toContainText('__cloudbox__')

  // Nothing would change: same engine, host and directory.
  const submit = dialog.getByTestId('xfer-submit')
  await expect(submit).toBeDisabled()
  await expect(dialog.getByTestId('xfer-hint')).toHaveText(/Nothing would change/)
  await expect(dialog.getByTestId('xfer-rest')).toHaveText('Model, permissions and folder: as now')
  await openRest(dialog)
  await expect(dialog.getByTestId('xfer-dir-same')).toBeChecked()
  await dialog.screenshot({ path: `${SHOTS}/1-nothing-changes.png` })

  // Another host: Codex cannot go there, and says why; the directory follows the host.
  await dialog.getByTestId('xfer-host-devbox').click()
  const codex = dialog.getByTestId('xfer-engine-codex')
  await expect(codex).toBeDisabled()
  await expect(choiceRow(dialog, 'xfer-engine-codex')).toContainText(BLOCKED)
  await expect(dialog.getByTestId('xfer-dir-auto')).toBeChecked()
  await expect(submit).toBeEnabled()
  await expect(dialog.getByTestId('xfer-hint')).toHaveCount(0)

  await dialog.getByTestId('xfer-message').fill('Run the tests first')
  await dialog.screenshot({ path: `${SHOTS}/2-ready.png` })
  await submit.click()
  // Walnut took it: the window goes, the page stays usable and the request goes on.
  await expect(dialog).toBeHidden()
  release()

  await expect.poll(() => sent).not.toBeNull()
  expect(sent).toEqual({ engine: 'claude', host: 'devbox', cwd: 'auto', message: 'Run the tests first', wait_ms: 3000 })

  const newPanel = panelOf(page, NEW_SESSION_ID)
  await expect(newPanel).toBeVisible({ timeout: 30_000 })
  expect(polls).toBeGreaterThanOrEqual(2)
  // The session opening is the result; no toast says so (the UI standard's toast rule).
  await expect(page.locator('.notification-toast', { hasText: /Moved|transfer/i })).toHaveCount(0)
  await page.screenshot({ path: `${SHOTS}/3-opened.png` })
})

test('the new session starts on the source model, effort and permissions, and the picker changes them', async ({ page }) => {
  await cannedOptions(page)
  let sent: Record<string, unknown> | null = null
  await page.route(`**/api/v1/tasks/${TASK_ID}/transfer`, (route) => {
    sent = route.request().postDataJSON() as Record<string, unknown>
    return route.fulfill({ status: 409, json: { error: 'stop here', code: 'engine_host_unsupported' } })
  })
  const dialog = await openTransferFromPanel(page)
  await openRest(dialog)
  const pill = dialog.getByTestId('xfer-model')
  await expect(pill).toContainText('Opus')
  await expect(pill).toContainText('High')
  await expect(pill).toContainText('Now')
  await expect(dialog.getByTestId('xfer-perm-accept')).toBeChecked()
  await expect(choiceRow(dialog, 'xfer-perm-accept')).toContainText('Now')
  await dialog.screenshot({ path: `${SHOTS}/6-launch-defaults.png` })

  // Escape closes the picker, not the dialog.
  await pill.click()
  const picker = page.locator('.model-picker')
  await expect(picker).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(picker).toBeHidden()
  await expect(dialog).toBeVisible()

  // Effort first (the picker stays open), then another model (it closes).
  await pill.click()
  await picker.locator('.model-picker-col-effort .model-picker-row', { hasText: /^.?Low$/ }).click()
  await expect(pill).toContainText('Low')
  const other = picker.locator('.model-picker-col-models .model-picker-row:not([aria-selected="true"]):not([disabled])')
    .filter({ hasNotText: 'Opus' }).first()
  const otherName = ((await other.locator('.model-picker-row-name').textContent()) ?? '').trim()
  await other.click()
  await expect(picker).toBeHidden()
  await expect(pill).not.toContainText('Now')
  await expect(pill).toContainText(otherName.split(' ')[0])
  await dialog.getByTestId('xfer-perm-plan').click()
  await expect(dialog.getByTestId('xfer-perm-plan')).toBeChecked()
  await dialog.screenshot({ path: `${SHOTS}/7-launch-picked.png` })

  // A model change alone in the same place is a transfer.
  await expect(dialog.getByTestId('xfer-submit')).toBeEnabled()
  await dialog.getByTestId('xfer-submit').click()
  await expect.poll(() => sent).not.toBeNull()
  expect(sent).toMatchObject({ engine: 'claude', host: '__local__', effort: 'low', permission_mode: 'plan' })
  expect(typeof sent!.model).toBe('string')
  expect(sent!.model).not.toBe('claude-opus-5-5[1m]')

  // Another engine starts on its own default model, and the permissions stay.
  await dialog.getByTestId('xfer-engine-codex').click()
  await expect(pill).toContainText('Auto')
  await expect(pill).not.toContainText('Low')
  await expect(dialog.getByTestId('xfer-perm-plan')).toBeChecked()
  // Back on Claude Code, the source's model and effort come back.
  await dialog.getByTestId('xfer-engine-claude').click()
  await expect(pill).toContainText('High')
  await expect(pill).toContainText('Now')
})

test('a source on the CLI default model reads "Auto (<the model it runs>)"', async ({ page }) => {
  const onDefault = { ...OPTIONS, source: { ...OPTIONS.source, model: 'default', runningModel: 'global.anthropic.claude-opus-5-5[1m]', effort: null } }
  await page.route(`**/api/v1/tasks/${TASK_ID}/transfer-options`, (route) => route.fulfill({ json: onDefault }))
  const dialog = await openTransferFromPanel(page)
  await openRest(dialog)
  const pill = dialog.getByTestId('xfer-model')
  await expect(pill).toContainText('Auto (Opus 5.5 1M)')
  await expect(pill).toContainText('Now')
  await dialog.getByTestId('xfer-engine-codex').click()
  await expect(pill.locator('.xfer-opt-name')).toHaveText('Auto')
})

test('where the summary is the default it is picked on open, and the whole conversation is one click away', async ({ page }) => {
  await page.route(`**/api/v1/tasks/${TASK_ID}/transfer-options`, (route) => route.fulfill({ json: { ...OPTIONS, defaultMode: 'brief' } }))
  let sent: Record<string, unknown> | null = null
  await page.route(`**/api/v1/tasks/${TASK_ID}/transfer`, async (route: Route) => {
    sent = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ status: 409, json: { error: 'Not now', code: 'switch_pending' } })
  })
  const dialog = await openTransferFromPanel(page)
  await expect(dialog.getByTestId('xfer-mode-brief')).toBeChecked()
  await expect(dialog.getByTestId('xfer-submit')).toBeDisabled()
  await dialog.getByTestId('xfer-host-devbox').click()
  await dialog.screenshot({ path: `${SHOTS}/5-summary-default.png` })
  await dialog.getByTestId('xfer-submit').click()
  await expect(dialog.getByTestId('xfer-error')).toHaveText('Not now')
  expect(sent).not.toHaveProperty('mode')
  // Clicked, the default is the person's own pick: a new start from a summary, in place.
  await dialog.getByTestId('xfer-host-__local__').click()
  await expect(dialog.getByTestId('xfer-submit')).toBeDisabled()
  await dialog.getByTestId('xfer-mode-brief').click()
  await expect(dialog.getByTestId('xfer-submit')).toBeEnabled()
  await dialog.getByTestId('xfer-host-devbox').click()
  await dialog.getByTestId('xfer-mode-carry').click()
  await dialog.getByTestId('xfer-submit').click()
  await expect.poll(() => sent?.mode).toBe('carry')
})

const LIMITS = {
  ...OPTIONS,
  hosts: [
    { alias: '__local__', kind: 'private-cloud-vm', probedAt: null },
    { alias: 'box-7', label: 'Build box', kind: 'private-cloud-vm', probedAt: null },
    { alias: 'attic', label: 'Attic', kind: 'unknown', probedAt: null, connected: false },
  ],
  options: ['claude', 'codex'].flatMap((engine) => [
    { engine, host: '__local__' },
    { engine, host: 'box-7', ...(engine === 'codex' ? { blockedReason: 'Codex is not installed on Build box' } : {}) },
    { engine, host: 'attic', blockedReason: 'Attic is not connected now' },
  ]),
}

test('what cannot work is said before the pick, what most people set is in view, and a closed window keeps its picks', async ({ page }, testInfo) => {
  await page.route(`**/api/v1/tasks/${TASK_ID}/transfer-options`, (route) => route.fulfill({ json: LIMITS }))
  let posts = 0
  await page.route(`**/api/v1/tasks/${TASK_ID}/transfer`, (route) => { posts++; return route.fulfill({ status: 409, json: { error: 'Attic cannot be reached now.', code: 'host_unreachable' } }) })
  await openSourcePanel(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  let dialog = await openTransferRow(page)
  const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`) })

  // A host that is not connected says so at once and cannot be picked.
  await expect(choiceRow(dialog, 'xfer-host-attic')).toContainText('Not connected now')
  await expect(dialog.getByTestId('xfer-host-attic')).toBeDisabled()
  // Its own machine: one line, no kind.
  await expect(choiceRow(dialog, 'xfer-host-__local__')).not.toContainText('Cloud VM')
  // Engine, host, the way the conversation goes, the instruction and the quiet line: all in view, nothing to scroll.
  const body = dialog.locator('.xfer-body')
  expect(await body.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0)
  for (const id of ['xfer-engine-claude', 'xfer-host-attic', 'xfer-mode-carry', 'xfer-message', 'xfer-rest']) await expect(dialog.getByTestId(id)).toBeInViewport()
  await shot('1-open')

  // An engine a host lacks: the host is locked with the reason while that engine is picked, and the other way round.
  await dialog.getByTestId('xfer-engine-codex').click()
  await expect(choiceRow(dialog, 'xfer-host-box-7')).toContainText('Codex is not installed on Build box')
  await expect(dialog.getByTestId('xfer-host-box-7')).toBeDisabled()
  await expect(dialog.getByTestId('xfer-rest')).toHaveText("Model, permissions and folder: Codex's own model, same permissions, same folder")
  await shot('2-codex')
  await dialog.getByTestId('xfer-engine-claude').click()
  await dialog.getByTestId('xfer-host-box-7').click()
  await expect(dialog.getByTestId('xfer-engine-codex')).toBeDisabled()
  await expect(choiceRow(dialog, 'xfer-engine-codex')).toContainText('Codex is not installed on Build box')

  // Closed and opened again: the picks and the words are there.
  await dialog.getByTestId('xfer-mode-brief').click()
  await openRest(dialog)
  await dialog.getByTestId('xfer-perm-plan').click()
  await shot('3-rest-open')
  await dialog.getByTestId('xfer-message').fill('Count the jars first.')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  dialog = await openTransferRow(page)
  await expect(dialog.getByTestId('xfer-host-box-7')).toBeChecked()
  await expect(dialog.getByTestId('xfer-mode-brief')).toBeChecked()
  await expect(dialog.getByTestId('xfer-message')).toHaveValue('Count the jars first.')
  await expect(dialog.getByTestId('xfer-rest')).toHaveText('Model, permissions and folder: same model, Plan, a folder Walnut picks')
  expect(posts).toBe(0)
  await shot('4-reopened')
})

test('a refused transfer shows the server error inline and keeps the choices', async ({ page }) => {
  await cannedOptions(page)
  const err = 'The workspace could not be packed: disk full on this Mac'
  await page.route(`**/api/v1/tasks/${TASK_ID}/transfer`, (route) => route.fulfill({
    status: 409, json: { error: err, code: 'engine_host_unsupported' },
  }))
  const dialog = await openTransferFromPanel(page)
  await dialog.getByTestId('xfer-engine-codex').click()
  await dialog.getByTestId('xfer-mode-brief').click()
  await dialog.getByTestId('xfer-submit').click()
  await expect(dialog.getByTestId('xfer-error')).toHaveText(err)
  await expect(dialog).toBeVisible()
  await expect(dialog.getByTestId('xfer-engine-codex')).toBeChecked()
  await expect(dialog.getByTestId('xfer-mode-brief')).toBeChecked()
  await expect(dialog.getByTestId('xfer-submit')).toBeEnabled()
  await dialog.screenshot({ path: `${SHOTS}/4-error.png` })
  // Changing a choice clears the stale error.
  await dialog.getByTestId('xfer-mode-carry').click()
  await expect(dialog.getByTestId('xfer-error')).toHaveCount(0)
})

test('the task kebab has Transfer for a task with a session, and the dialog reads the real options', async ({ page }) => {
  await isolateUiPrefs(page)
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.goto('/')
  const row = await taskRowFromSearch(page, SESSION_ID, TASK_ID)
  await row.hover()
  await row.locator('.task-kebab-btn').click()
  // Transfer is one of the task's moves, inside Move & transfer (TaskMenuRows.tsx).
  const move = await openKebabGroup(page.locator('.task-kebab-menu:visible'), 'kebab-group-move')
  await move.getByTestId('task-kebab-transfer').click()
  const dialog = page.getByTestId('transfer-dialog')
  await expect(dialog).toBeVisible()
  // The real route: Claude Code on This Mac is the source and both are listed.
  await expect(dialog.getByTestId('xfer-engine-claude')).toBeChecked({ timeout: 20_000 })
  await expect(choiceRow(dialog, 'xfer-host-__local__')).toContainText('This Mac')
  await expect(dialog.getByTestId('xfer-submit')).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
})

test('Settings > Remote Hosts: "What Walnut knows" shows the profile and edits kind, note and probe', async ({ page }) => {
  const HOST = 'fixture-remote'
  const profile = {
    host: HOST, kind: 'private-cloud-vm', kindReasons: ['cloud metadata answered', 'no public address'], kindSetByUser: false,
    probed: {
      os: { prettyName: 'Ubuntu 24.04 LTS' }, arch: 'arm64', cpus: 8, memBytes: 32 * 1024 ** 3, diskFreeBytes: 120 * 1024 ** 3,
      tools: { git: '2.43.0', node: '22.3.0', docker: null }, probedAt: new Date(Date.now() - 3_600_000).toISOString(),
    },
    observed: { repoPaths: { walnut: { path: '/home/dev/walnut', at: new Date().toISOString() } }, reaches: {} },
    learned: { summary: 'Runs the walnut repository builds and its test suites.', sessionCount: 4, at: new Date(Date.now() - 7_200_000).toISOString() },
    updatedAt: new Date().toISOString(),
  }
  const patches: unknown[] = []
  await page.route(`**/api/v1/hosts/${HOST}/profile`, async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { profile, summary: 'x' } })
    const body = route.request().postDataJSON() as { kind?: string | null; user_note?: string }
    patches.push(body)
    const next = { ...profile, ...(body.kind !== undefined ? { kind: body.kind ?? 'private-cloud-vm', kindSetByUser: body.kind !== null } : {}), ...(body.user_note !== undefined ? { userNote: body.user_note } : {}) }
    return route.fulfill({ json: { profile: next } })
  })
  await isolateUiPrefs(page)
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.goto('/')
  await page.getByTestId('sidebar-core-app-settings').click()
  await page.getByTestId('settings-nav-remote-hosts').click()
  // What Walnut knows sits in the host's Details (its More menu), closed by default.
  await page.locator(`#rh-host-${HOST}`).getByTestId('rh-row-more').click()
  await page.getByTestId('rh-row-menu').getByRole('menuitem', { name: 'Details', exact: true }).click()
  const details = page.locator(`[data-testid="rh-details"][data-host="${HOST}"]`)
  await expect(details.getByTestId(`host-profile-heading-${HOST}`)).toHaveText('What Walnut knows')
  // A folded part of Details until opened.
  const knows = details.getByTestId('rh-details-part-knows')
  if ((await knows.getAttribute('aria-expanded')) !== 'true') await knows.click()
  const box = page.getByTestId(`host-profile-${HOST}`)
  await expect(box).toContainText('Cloud VM (private) (automatic)')
  await expect(box).toContainText('cloud metadata answered; no public address')
  // The probe's system is the Details' one System line, not a second copy in the profile
  // (2026-11-04 review: the line showed twice, with two CPU counts).
  await expect(details.getByTestId('host-system-line')).toHaveText('Ubuntu 24.04 LTS, arm64, 8 CPUs, 32 GB memory, 120 GB free')
  await expect(details.getByTestId('host-system-line')).toHaveCount(1)
  // Under it, how old that reading is.
  await expect(details.getByTestId('host-probe-note')).toHaveText(/^Probed .+\.$/)
  await expect(box).toContainText('git 2.43.0, node 22.3.0')
  await expect(box).toContainText('Not found: docker')
  await expect(box).toContainText('/home/dev/walnut')
  await expect(box.getByTestId('host-profile-learned')).toHaveText('Runs the walnut repository builds and its test suites.')
  await expect(box).toContainText('From 4 sessions')
  await details.screenshot({ path: `${SHOTS}/5-host-profile.png` })

  // Probe again sits beside that System line, outside the profile box.
  const probe = details.getByTestId('host-probe')
  await expect(probe).toHaveText('Probe again')
  await probe.click()
  await expect.poll(() => patches.length).toBe(1)
  expect(patches[0]).toEqual({ refresh: true })

  await box.getByRole('button', { name: `Kind of Big remote host` }).click()
  await page.locator('.task-kebab-project-flyout [data-option="dev-box"]').click()
  await expect.poll(() => patches.length).toBe(2)
  expect(patches[1]).toEqual({ kind: 'dev-box' })
  await expect(box).toContainText('Dev box')
  await box.getByRole('button', { name: `Kind of Big remote host` }).click()
  await page.locator('.task-kebab-project-flyout [data-option="auto"]').click()
  await expect.poll(() => patches.length).toBe(3)
  expect(patches[2]).toEqual({ kind: null })

  await box.locator(`#host-note-${HOST}`).fill('Use the build cache in /data')
  await box.locator(`#host-note-${HOST}`).press('Enter')
  await expect.poll(() => patches.length).toBe(4)
  expect(patches[3]).toEqual({ user_note: 'Use the build cache in /data' })
})

test('a host that is being asked says so, and Transfer waits for its answer, a few seconds at most', async ({ page }) => {
  let answered = false
  const asking = { ...LIMITS, asking: true, hosts: LIMITS.hosts.map((h) => (h.alias === 'box-7' ? { ...h, asking: true } : h)) }
  await page.route(`**/api/v1/tasks/${TASK_ID}/transfer-options`, (route) => route.fulfill({ json: answered ? LIMITS : asking }))
  await openSourcePanel(page)
  let dialog = await openTransferRow(page)
  await dialog.getByTestId('xfer-host-box-7').click()
  await expect(choiceRow(dialog, 'xfer-host-box-7')).toContainText('Checking')
  await expect(dialog.getByTestId('xfer-submit')).toBeDisabled()
  await expect(dialog.getByTestId('xfer-hint')).toContainText('Checking Build box')
  await page.screenshot({ path: `${process.env.PW_SHOTS_DIR ?? SHOTS}/host-asked.png` })
  // No answer at all: it can be picked as before, and the transfer asks by itself.
  await expect(dialog.getByTestId('xfer-submit')).toBeEnabled({ timeout: 10_000 })
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  // Answered: its next read lets it go at once.
  dialog = await openTransferRow(page)
  await expect(dialog.getByTestId('xfer-submit')).toBeDisabled()
  answered = true
  await expect(dialog.getByTestId('xfer-submit')).toBeEnabled({ timeout: 4_500 })
  await expect(choiceRow(dialog, 'xfer-host-box-7')).not.toContainText('Checking')
})
