import { test, expect } from '@playwright/test'
import { openDraftOnCwd, draftPanel } from './draft-helpers'
import { fixtureHome, lockUserSettingsFile, openSessionsSection } from './engine-settings-helpers'
import { dropFakes } from './route-teardown'
import { pickMode } from './permission-mode-helpers'

test.describe.configure({ mode: 'serial' })
test.use({ viewport: { width: 1200, height: 800 } })
let release: (() => Promise<void>) | undefined
let originalMode: unknown
test.beforeAll(async ({ request }) => {
  release = await lockUserSettingsFile(await fixtureHome(request))
  const view = await (await request.get('/api/engines/claude/settings')).json()
  const item = view.groups.flatMap((g: { items: Array<{ key: string; value: unknown; source: string }> }) => g.items).find((i: { key: string }) => i.key === 'permissions.defaultMode')
  originalMode = item.source === 'default' ? undefined : item.value
  // Start from the fixture's own value: a spec that ran before on this server may have changed it.
  await request.patch('/api/engines/claude/settings', { data: { set: { 'permissions.defaultMode': 'bypassPermissions' } } })
})
// The status poll keeps firing; a route handler still fetching when the page closes would fail the test.
test.afterEach(async ({ page }) => { await dropFakes(page) })
test.afterAll(async ({ request }) => {
  await request.patch('/api/engines/claude/settings', { data: originalMode === undefined ? { unset: ['permissions.defaultMode'] } : { set: { 'permissions.defaultMode': originalMode } } })
  await release?.()
})

// Real settings API/files on the isolated fixture, with its realistic dense settings.
test('Settings edits the engine default, preserves adjacent settings and can clear it', async ({ page, request }) => {
  const before = await (await request.get('/api/engines/claude/settings')).json()
  const find = (view: typeof before, key: string) => view.groups.flatMap((g: { items: Array<{ key: string; value: unknown }> }) => g.items).find((i: { key: string }) => i.key === key)
  await openSessionsSection(page)
  const picker = page.getByTestId('claude-default-mode')
  await expect(picker).toBeVisible()
  await expect(picker).toHaveValue('bypassPermissions')
  await picker.selectOption('auto')
  await expect(picker).toBeEnabled()
  await expect(picker).toHaveValue('auto')
  const saved = await (await request.get('/api/engines/claude/settings')).json()
  expect(find(saved, 'permissions.defaultMode').value).toBe('auto')
  expect(find(saved, 'outputStyle')).toEqual(find(before, 'outputStyle'))
  await page.reload()
  await expect(picker).toHaveValue('auto')
  await picker.selectOption('')
  await expect(picker).toBeEnabled()
  await expect(picker).toHaveValue('')
  await picker.selectOption('bypassPermissions')
  await expect(picker).toBeEnabled()
  await expect(picker).toHaveValue('bypassPermissions')
})

// While the engine's file is still being read the row says so, never "Not set" (2026-11-11:
// production showed "Not set" for about 3 s on a Mac whose settings name bypassPermissions).
test('the row reads Loading until the engine settings arrive, then the saved mode', async ({ page }) => {
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/engines/claude/settings**', async route => {
    if (route.request().method() !== 'GET') return route.fallback()
    await held
    await route.fallback()
  })
  const picker = page.getByTestId('claude-default-mode')
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  if ((await page.locator('.sidebar.collapsed').count()) > 0) await page.locator('.sidebar-collapse-btn').click()
  await page.locator('.sidebar-nav a[href^="/settings"]').click()
  await page.getByTestId('settings-nav-sessions').click()
  await expect(picker).toBeDisabled()
  await expect(picker.locator('option').first()).toHaveText('Loading...')
  release()
  await expect(picker).toBeEnabled()
  await expect(picker).toHaveValue('bypassPermissions')
  await expect(picker.locator('option').first()).toHaveText('Not set (Auto when supported)')
})

test('Auto denial remains after a failed switch, then one click switches to asking', async ({ page, request }) => {
  const sid = 'pw-mode-test-session'
  await page.route(`**/api/sessions/${sid}`, async route => {
    if (route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    const record = await response.json()
    await route.fulfill({ response, json: { ...record, session: { ...record.session, engine: 'claude', provider: 'cli', mode: 'auto', autoPermissionDenial: { tools: ['Bash', 'mcp__walnut__task_create'], at: new Date().toISOString() } } } })
  })
  // The status snapshot is authoritative for the mode.
  await page.route('**/api/sessions/status?**', async route => {
    const response = await route.fetch()
    const body = await response.json()
    if (body.statuses?.[sid]) { body.statuses[sid].mode = 'auto'; body.statuses[sid].engine = 'claude'; body.statuses[sid].provider = 'cli'; }
    await route.fulfill({ response, json: body })
  })
  await page.goto(`/sessions?id=${sid}`)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).last()
  await expect(panel.getByTestId('auto-permission-denial')).toBeVisible()
  let fail = true
  await page.route('**/api/engines/claude/recover-permission', async route => {
    if (route.request().method() === 'POST') {
      if (fail) return route.fulfill({ status: 409, json: { error: 'Engine refused mode change' } })
      const body = await (await request.get(`/api/sessions/${sid}`)).json()
      await route.fulfill({ status: 200, json: { session: { ...body.session, mode: 'default', statusRevision: (body.session.statusRevision ?? 0) + 100, statusUpdatedAt: new Date().toISOString() } } })
      return
    }
    const response = await route.fetch()
    const record = await response.json()
    await route.fulfill({ response, json: { ...record, session: { ...record.session, engine: 'claude', provider: 'cli', mode: 'auto', autoPermissionDenial: { tools: ['Bash'], at: new Date().toISOString() } } } })
  })
  await panel.getByRole('button', { name: 'Switch to asking' }).click()
  await expect(panel.getByRole('alert')).toContainText('Engine refused mode change')
  await expect(panel.getByTestId('auto-permission-denial')).toBeVisible()
  fail = false
  await panel.getByRole('button', { name: 'Switch to asking' }).click()
  await expect(panel.getByTestId('auto-permission-denial')).toBeHidden()
})

// A refusal because auto mode's check could not run (Claude Code 2.1.339+) says so, never "no reason".
test('an unchecked Auto refusal says the check could not run, with the same one-click switch', async ({ page }) => {
  const sid = 'pw-mode-test-session'
  for (const unchecked of [true, false]) {
    await page.unroute(`**/api/sessions/${sid}`)
    await page.route(`**/api/sessions/${sid}`, async route => {
      if (route.request().method() !== 'GET') return route.continue()
      const response = await route.fetch()
      const record = await response.json()
      await route.fulfill({ response, json: { ...record, session: { ...record.session, engine: 'claude', provider: 'cli', mode: 'auto', autoPermissionDenial: { tools: ['Bash'], at: new Date().toISOString(), ...(unchecked ? { unchecked: { tools: ['Bash'], reason: 'no_check_in_session' } } : {}) } } } })
    })
    await page.route('**/api/sessions/status?**', async route => {
      const response = await route.fetch()
      const body = await response.json()
      if (body.statuses?.[sid]) { body.statuses[sid].mode = 'auto'; body.statuses[sid].engine = 'claude'; body.statuses[sid].provider = 'cli'; }
      await route.fulfill({ response, json: body })
    })
    await page.goto(`/sessions?id=${sid}`)
    const notice = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).last().getByTestId('auto-permission-denial')
    await expect(notice).toBeVisible()
    if (unchecked) {
      await expect(notice).toContainText('Auto mode could not check these tool calls, so Claude Code refused them: Bash. Its safety check does not run in this session')
      await expect(notice).not.toContainText('did not provide a reason')
    } else {
      await expect(notice).toContainText('Tool calls were refused in Auto mode: Bash. Claude Code did not provide a reason.')
    }
    await expect(notice).toContainText('Switch to asking, then retry the action.')
    await expect(page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).last().getByRole('button', { name: 'Switch to asking' })).toBeVisible()
  }
})

// Preview follows the draft's host/folder, without turning it into a mode choice.
test('a draft previews the saved engine mode and still allows a session choice', async ({ page, request }) => {
  await request.patch('/api/engines/claude/settings', { data: { set: { 'permissions.defaultMode': 'plan' } } })
  test.setTimeout(60000)
  try {
    await page.goto('/')
    await openDraftOnCwd(page, '/tmp')
    const pill = draftPanel(page).locator('.draft-mode-pill')
    await expect(pill).toHaveAttribute('data-mode', 'plan')
    await pickMode(pill, 'auto')
    await expect(pill).toHaveAttribute('data-mode', 'auto')
    await draftPanel(page).locator('.chat-input-textarea').focus()
    await page.keyboard.press('Shift+Tab')
    await expect(pill).toHaveAttribute('data-mode', 'bypass')
  } finally {
    await request.patch('/api/engines/claude/settings', { data: originalMode === undefined ? { unset: ['permissions.defaultMode'] } : { set: { 'permissions.defaultMode': originalMode } } })
  }
})

// 2026-12-10: a Mac whose Claude Code settings say Bypass showed a new task's draft as "Default
// mode" while its busy page waited for the answer, and again on each refocus, which reads it again.
// Until the first answer the pill names no mode; after it, a re-read keeps the mode it has, and a
// new page knows the folder's mode before its read comes back.
test('a draft names no mode before Claude Code settings are read, and keeps it while they are read again', async ({ page, request }) => {
  test.setTimeout(120000)
  await request.patch('/api/engines/claude/settings', { data: { set: { 'permissions.defaultMode': 'bypassPermissions' } } })
  try {
    const gate = () => { let open!: () => void; const wait = new Promise<void>(resolve => { open = resolve }); return { open, wait } }
    let held = gate()
    const reads: string[] = []
    await page.route('**/api/engines/claude/launch-mode**', async route => {
      reads.push(route.request().url())
      const current = held
      await current.wait
      await route.fallback()
    })
    await page.goto('/')
    await page.evaluate(() => localStorage.removeItem('walnut:claude-launch-modes'))
    await page.reload()
    const panel = await openDraftOnCwd(page, '/tmp')
    const pill = panel.locator('.draft-mode-pill').first()
    await expect.poll(() => reads.some(url => url.includes('cwd=%2Ftmp'))).toBe(true)
    await expect(pill).toHaveAttribute('aria-busy', 'true')
    await expect(pill).toHaveText(/Mode…/)
    expect(await pill.getAttribute('data-mode')).toBeNull()
    held.open()
    await expect(pill).toHaveAttribute('data-mode', 'bypass')
    await expect(pill).toHaveText(/Bypass/)

    held = gate()
    reads.length = 0
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(() => reads.length).toBeGreaterThan(0)
    await expect(pill).toHaveAttribute('data-mode', 'bypass')
    held.open()

    held = gate()
    reads.length = 0
    await page.reload()
    const again = (await openDraftOnCwd(page, '/tmp')).locator('.draft-mode-pill').first()
    await expect.poll(() => reads.length).toBeGreaterThan(0)
    await expect(again).toHaveAttribute('data-mode', 'bypass')
    held.open()

    // A read that fails names no mode either, and stops saying it is reading.
    await page.unroute('**/api/engines/claude/launch-mode**')
    await page.route('**/api/engines/claude/launch-mode**', route => route.fulfill({ status: 500, json: { error: 'settings unreadable' } }))
    await page.evaluate(() => localStorage.removeItem('walnut:claude-launch-modes'))
    await page.reload()
    const failed = (await openDraftOnCwd(page, '/tmp')).locator('.draft-mode-pill').first()
    await expect(failed).toHaveAttribute('aria-busy', 'false', { timeout: 15000 })
    await expect(failed.locator('.mode-toggle-pill-label')).toHaveText('Mode')
    expect(await failed.getAttribute('data-mode')).toBeNull()
  } finally {
    await request.patch('/api/engines/claude/settings', { data: originalMode === undefined ? { unset: ['permissions.defaultMode'] } : { set: { 'permissions.defaultMode': originalMode } } })
  }
})

// From February 16, 2027 Claude Code's Auto check runs only on the server. The day itself cannot be
// set on the fixture's server, so its answers are given here; who gives them is unit tested
// (tests/core/sessions/auto-mode-check.test.ts).
test('Auto that cannot run here says why in the draft and in Settings', async ({ page, request }) => {
  test.setTimeout(90000)
  await request.patch('/api/engines/claude/settings', { data: { unset: ['permissions.defaultMode'] } })
  let limit: Record<string, unknown> = { reason: 'cli_too_old', version: '2.1.330', active: false }
  let mode = 'auto'
  const models: Array<string | null> = []
  await page.route('**/api/engines/claude/launch-mode**', route => {
    models.push(new URL(route.request().url()).searchParams.get('model'))
    return route.fulfill({ json: { mode, source: mode === 'auto' ? 'fallback' : 'engine', autoLimit: limit } })
  })
  await openSessionsSection(page)
  const row = page.locator('.settings-row', { has: page.getByTestId('claude-default-mode') })
  await expect(row).toContainText('From February 16, 2027, Auto mode needs Claude Code 2.1.345 or later. This machine has 2.1.330. New sessions will ask first until it is updated.')
  // An Auto the person sets stays, so the warning says what that means instead of going away.
  await page.getByTestId('claude-default-mode').selectOption('auto')
  await expect(row).toContainText('This machine has 2.1.330. Claude Code will refuse actions it cannot check until it is updated.')
  await page.getByTestId('claude-default-mode').selectOption('plan')
  await expect(row).toContainText("New sessions use Claude Code's mode on that machine")

  mode = 'default'; limit = { ...limit, active: true }
  await page.locator('.sidebar-nav a[href="/"]').first().click()
  const pill = (await openDraftOnCwd(page, '/tmp')).locator('.draft-mode-pill').first()
  await expect(pill).toHaveAttribute('data-mode', 'default')
  await pill.click()
  const menu = page.locator('.permission-mode-menu')
  await expect(menu.getByRole('note')).toHaveText('Auto mode needs Claude Code 2.1.345 or later. This machine has 2.1.330.')
  // The line wraps inside the menu instead of widening it.
  expect(await menu.getByRole('note').evaluate(el => {
    const words = document.createRange()
    words.selectNodeContents(el)
    return new Set([...words.getClientRects()].map(r => Math.round(r.top))).size
  })).toBeGreaterThan(1)
  await menu.locator('[data-mode="plan"]').click()
  await expect(pill).toHaveAttribute('data-mode', 'plan')
  // No model was picked, so none is named.
  expect(models.every(m => m === null)).toBe(true)
})

test('an Auto refusal after that day names the old Claude Code and offers asking instead', async ({ page }) => {
  const sid = 'pw-mode-test-session'
  await page.route(`**/api/sessions/${sid}`, async route => {
    if (route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    const record = await response.json()
    await route.fulfill({ response, json: { ...record, session: { ...record.session, engine: 'claude', provider: 'cli', mode: 'auto', autoPermissionDenial: { tools: [], at: new Date().toISOString(), unchecked: { tools: [], reason: 'cli_too_old', version: '2.1.330' } } } } })
  })
  await page.route('**/api/sessions/status?**', async route => {
    const response = await route.fetch()
    const body = await response.json()
    if (body.statuses?.[sid]) { body.statuses[sid].mode = 'auto'; body.statuses[sid].engine = 'claude'; body.statuses[sid].provider = 'cli'; }
    await route.fulfill({ response, json: body })
  })
  await page.goto(`/sessions?id=${sid}`)
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).last()
  await expect(panel.getByTestId('auto-permission-denial')).toContainText('Claude Code could not run this session in Auto mode. Its safety check needs Claude Code 2.1.345 or later, and this session runs 2.1.330.')
  await expect(panel.getByRole('button', { name: 'Switch to asking' })).toBeVisible()
})
