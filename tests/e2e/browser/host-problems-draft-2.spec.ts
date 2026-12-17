/**
 * The draft and session surfaces against the SERVER's host fixture, part 2
 * (part 1: host-problems-draft.spec.ts):
 *
 *   fresh redial   Start on a failed host dials once more first: a renewed
 *                  credential starts at once (C46); a still-broken host is
 *                  refused with the NEW attempt's kind and words (C47)
 *   shell_setup    a check that runs the host's shell_setup sees the newer
 *                  Claude Code, so Start goes through (C52)
 *   pills, chips   the Folder/Host pill and a quick chip wear the tab's dot and
 *                  sentence (C69); off hosts: no chips, an off ring, host_off (C79)
 *   the gate bar   follows the host live and per 2.2 (C80); a removed host's
 *                  history row is refused host_removed (C73)
 *   no host row    the draft column carries the gate bar only, never a host
 *                  problem row (those are the notification panel's) (C66)
 *   session        the error bar names the host and the last cause (C70)
 *
 * Run with --workers=1 next to the host problem row specs (every describe loads its own
 * server fixture). page.goto only loads the app.
 *
 * Run: walnut-dev run bun x playwright test tests/e2e/browser/host-problems-draft-2.spec.ts --project chromium-host-fixture --retries=0
 */
import { test, expect, type Page } from '@playwright/test'
import { draftCwdPill, draftQuickChips, openDraft, draftSend } from './draft-helpers'
import {
  HEALTHY, countersAfterSpawns, fixtureCounters, fixtureFile, gateBar, hostFixture, hostTab, isolatePrefs, loadApp, loadFixture, openPicker,
  pickFolder, picker, resetServerHostFixture, start, startOnHost, wireHost,
} from './host-problems-fixture-helpers'
import { hostRowsOutsidePanel, openProblems, problemRow } from './host-attention-helpers'
import { dropFakes } from './route-teardown'
import { SERVER_MACHINE } from './machine-words'

const SHOTS = '/tmp/walnut-host-problems-slice/fix2'
const REMOTE_OFF = 'Remote hosts are off on this test server.'
const REMOVED = 'This host is no longer in Settings.'

test.beforeEach(async ({ page }) => { await isolatePrefs(page) })
test.afterAll(async ({ request }) => { await resetServerHostFixture(request) })

test.describe('Start on a failed host is a fresh redial', () => {
  test.beforeEach(async ({ request }) => { await loadFixture(request, 'host-problems') })

  test('Cert box renewed while its countdown still runs: Start dials once, clears the failure cache, spawns once (C46)', async ({ page, request }) => {
    const wire = await wireHost(request, 'certbox')
    expect(wire.kind).toBe('cert_expired')
    expect(wire.retryAt! - Date.now()).toBeGreaterThan(60_000)
    await loadApp(page)
    const panel = await openPicker(page)
    await pickFolder(page, panel, 'certbox', '~/work/api', { live: false })
    await hostFixture(request, { action: 'renew-credential', host: 'certbox' })
    const before = await fixtureCounters(request)

    const res = await start(page, panel, 'build it on the cert box')
    expect(res.status()).toBe(200)
    const sid = (await res.json() as { sessionId: string }).sessionId
    await expect(page.locator(`.session-panel[data-session-id="${sid}"]`)).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('[data-testid="host-gate-bar"]')).toHaveCount(0)
    // Read once the one spawn landed (it follows the Start's answer): the dial counts are then final too.
    const after = await countersAfterSpawns(request, before, 1)
    expect((after.connect.certbox ?? 0) - (before.connect.certbox ?? 0)).toBe(1)
    expect((after.failureCacheCleared.certbox ?? 0) - (before.failureCacheCleared.certbox ?? 0)).toBe(1)
    expect((await wireHost(request, 'certbox')).connected).toBe(true)
  })

  test('Key box still broken: 409 host_unreachable carries the NEW attempt (timeout), dialed by the Start itself (C47, C80 connect buttons)', async ({ page, request }) => {
    expect((await wireHost(request, 'keybox')).kind).toBe('auth')
    await loadApp(page)
    const panel = await openPicker(page)
    await pickFolder(page, panel, 'keybox', '~/work/api', { live: false })
    // Between the old frame and the Start's own attempt, the host's failure changes.
    await hostFixture(request, { action: 'set-next-connect', host: 'keybox', result: 'timeout' })
    const before = await fixtureCounters(request)
    const res = await start(page, panel, 'deploy from the key box')
    // The Start dialed once itself and answered with that attempt (its kind, below), not the old
    // frame. The fixture's dial answers at once, so a Start that waited on anything else hangs and
    // fails on this test's own timeout.
    const after = await fixtureCounters(request)
    expect((after.connect.keybox ?? 0) - (before.connect.keybox ?? 0)).toBe(1)
    expect(res.status()).toBe(409)
    const body = await res.json() as { code: string; kind: string; headline: string; hint: string; error: string }
    const fresh = await wireHost(request, 'keybox')
    expect(body.code).toBe('host_unreachable')
    expect(body.kind).toBe('timeout')
    expect(fresh.kind).toBe('timeout')
    expect(body.headline).toBe('Connecting to Key box timed out')
    expect(body.hint).toBe(fresh.hint)
    expect(body.error).toBe(`${body.headline}. ${body.hint}`)

    const bar = gateBar(panel)
    await expect(bar).toHaveAttribute('data-code', 'host_unreachable')
    await expect(bar.locator('.hft-headline')).toHaveText('Connecting to Key box timed out')
    await expect(bar.locator('.hft-hint')).toHaveText(body.hint.replace(/`/g, ''))
    // timeout is retryable: Retry, and no Open Settings (spec 2.2).
    await expect(bar.getByRole('button', { name: 'Retry' })).toBeVisible()
    await expect(bar.getByRole('button', { name: 'Open Settings' })).toHaveCount(0)
    await expect(bar.getByRole('button', { name: /Check again|Start anyway/ })).toHaveCount(0)
    await bar.screenshot({ path: `${SHOTS}/gate-bar-keybox-timeout.png` })
  })

  test('shell_setup puts a newer Claude Code on PATH: the check sees it, the dot turns green, Start goes through (C52)', async ({ page, request }) => {
    expect((await wireHost(request, 'buildbox')).readiness!.problems[0].kind).toBe('claude_outdated')
    await hostFixture(request, { action: 'set-shell-setup', host: 'buildbox', claudeVersion: '2.1.281' })
    await loadApp(page)
    const panel = await openPicker(page)
    await expect(hostTab(page, 'buildbox').locator('.sps-host-dot')).toHaveAttribute('data-kind', 'warn')
    await pickFolder(page, panel, 'buildbox', '~/work/api')
    const res = await start(page, panel, 'run the build with the newer CLI')
    expect(res.status()).toBe(200)
    const wire = await wireHost(request, 'buildbox')
    expect(wire.readiness!.problems).toEqual([])
    expect(wire.readiness!.claude!.version).toBe('2.1.281')
    expect(wire.readiness!.claude!.versionOk).toBe(true)
    // A new draft's picker: the Build box dot is no longer the warn square.
    await openPicker(page)
    await expect(hostTab(page, 'buildbox').locator('.sps-host-dot')).toHaveAttribute('data-kind', 'connected')
  })
})

test.describe('the gate bar lives with the host', () => {
  test.beforeEach(async ({ request }) => { await loadFixture(request, 'host-problems') })

  async function refuseOnBuildbox(page: Page) {
    await loadApp(page)
    const panel = await openPicker(page)
    await pickFolder(page, panel, 'buildbox', '~/work/api')
    const res = await start(page, panel, 'try the old build box')
    expect(res.status()).toBe(409)
    await expect(gateBar(panel)).toHaveAttribute('data-code', 'host_not_ready')
    return panel
  }

  test('cleared by the fixture: the bar goes on that frame and the ready sentence holds 3s; buttons per 2.2 (C80)', async ({ page, request }) => {
    const panel = await refuseOnBuildbox(page)
    const bar = gateBar(panel)
    // Readiness: Check again, Start anyway (allowOverride), Open Settings; never Retry.
    // (Trimmed: WebKit's innerText ends a button's stacked label with a newline.)
    expect((await bar.locator('.host-gate-actions button').allInnerTexts()).map((t) => t.trim())).toEqual(['Check again', 'Start anyway', 'Open Settings'])
    await hostFixture(request, { action: 'clear-problems', host: 'buildbox' })
    const ready = panel.locator('[data-testid="host-gate-ready"]')
    await expect(ready.locator('.hpb-ready-text')).toHaveText(/^✓ Build box is ready \(Claude Code 2\.1\.281\)$/)
    await expect(bar).toHaveCount(0)
    await expect(ready).toHaveCount(0, { timeout: 5_000 })
    await expect(draftSend(panel)).toBeEnabled()
  })

  test('another host on the draft clears the bar at once (C80)', async ({ page }) => {
    const panel = await refuseOnBuildbox(page)
    await draftCwdPill(panel).click()
    await expect(picker(page)).toBeVisible()
    await pickFolder(page, panel, 'devbox', '~/work/web')
    await expect(gateBar(panel)).toHaveCount(0, { timeout: 500 })
    await expect(panel.locator('[data-testid="host-gate-ready"]')).toHaveCount(0)
  })
})

test.describe('the Folder/Host pill and quick chips wear the tab\'s dot', () => {
  test.beforeAll(async ({ request }) => {
    await loadFixture(request, 'host-problems')
    await startOnHost(request, 'buildbox', '~/work/web', { overrideReadiness: true })
  })

  test('Build box as the draft host: pill and chip carry the warn dot and the tab\'s own title (C69)', async ({ page }) => {
    await loadApp(page)
    const panel = await openDraft(page)
    const chip = draftQuickChips(panel).filter({ has: page.locator('.draft-quick-chip-host', { hasText: 'Build box' }) }).first()
    await expect(chip).toBeVisible({ timeout: 20_000 })
    await expect(chip.locator('.draft-pill-dot')).toHaveAttribute('data-kind', 'warn')
    await draftCwdPill(panel).click()
    await expect(hostTab(page, 'buildbox')).toBeVisible({ timeout: 20_000 })
    const tabTitle = await hostTab(page, 'buildbox').getAttribute('title')
    expect(tabTitle).toMatch(/^Build box: Claude Code on Build box is 2\.1\.220/)
    expect(await chip.getAttribute('title')).toBe(tabTitle)
    await pickFolder(page, panel, 'buildbox', '~/work/api')
    const pill = draftCwdPill(panel)
    await expect(pill.locator('.draft-pill-dot')).toHaveAttribute('data-kind', 'warn')
    expect(await pill.getAttribute('title')).toBe(tabTitle)
    expect(await page.locator('body').innerText()).not.toContain('Last connect failed:')
    await panel.locator('.draft-launch-bar').screenshot({ path: `${SHOTS}/draft-pill-chip-warn.png` })
  })
})

test.describe('a host that left Settings, and hosts that are off', () => {
  test('a Removed hosts history row: Start is refused host_removed with the same sentence, no buttons (C73)', async ({ page, request }) => {
    await loadFixture(request, fixtureFile({
      oldbox: { label: 'Old box', hostname: 'old.example.com', phase: 'connected', claude: HEALTHY },
      devbox: { label: 'Dev box', hostname: 'dev.example.com', phase: 'connected', claude: HEALTHY },
    }))
    await startOnHost(request, 'oldbox', '~/work/api')
    await hostFixture(request, { action: 'remove-host', host: 'oldbox' })
    await loadApp(page)
    const panel = await openPicker(page)
    await picker(page).locator('.sps-host-tab[data-host="__removed__"]').click()
    await expect(picker(page).locator('.sps-host-note-removed')).toHaveText(REMOVED)
    // Removed hosts also holds disabled hosts' history: take the Old box row.
    await picker(page).locator('.sps-path-item').filter({ hasText: /Old box|oldbox/ }).first().click()
    await picker(page).locator('.sps-search-input').press('Shift+Enter')
    await expect(picker(page)).toBeHidden()
    const res = await start(page, panel, 'back to the old box')
    expect(res.status()).toBe(409)
    const body = await res.json() as { code: string; error: string; host: string }
    expect(body).toMatchObject({ code: 'host_removed', error: REMOVED, host: 'oldbox' })
    const bar = gateBar(panel)
    await expect(bar).toHaveAttribute('data-code', 'host_removed')
    await expect(bar.locator('.session-error-banner-text')).toHaveText(REMOVED)
    // Only its × (every notice closes): no action.
    await expect(bar.locator('button:not(.wn-notice-close)')).toHaveCount(0)
  })

  test('ephemeral fixture: no remote quick chip, an off ring on the pill, host_off on Start with no dial (C79)', async ({ page, request }) => {
    // History on a remote host first (a real, allowed Start), then the test server turns remotes off.
    await loadFixture(request, 'host-problems')
    await startOnHost(request, 'devbox', '~/work/api')
    const dirs = await (await request.get('/api/sessions/working-dirs')).json() as { dirs?: Array<{ host?: string | null }> }
    expect((dirs.dirs ?? []).some((d) => d.host === 'devbox'), 'a devbox history row exists').toBe(true)
    await loadFixture(request, 'host-problems-ephemeral')
    await loadApp(page)
    const panel = await openDraft(page)
    await expect(draftQuickChips(panel).first()).toBeVisible({ timeout: 20_000 })
    await expect(draftQuickChips(panel).locator('.draft-quick-chip-host')).toHaveCount(0)
    await draftCwdPill(panel).click()
    await expect(hostTab(page, 'devbox')).toBeVisible({ timeout: 20_000 })
    await pickFolder(page, panel, 'devbox', '~/work/api', { live: false })
    const pill = draftCwdPill(panel)
    const ring = pill.locator('.draft-pill-dot')
    await expect(ring).toHaveAttribute('data-kind', 'off')
    expect(await ring.evaluate((el) => getComputedStyle(el).backgroundColor)).toMatch(/rgba\(0, 0, 0, 0\)|transparent/)
    expect(await pill.getAttribute('title')).toBe('Dev box: Off on this test server')
    const before = await fixtureCounters(request)
    const res = await start(page, panel, 'try a remote on the test server')
    expect(res.status()).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'host_off', error: REMOTE_OFF, host: 'devbox' })
    const after = await fixtureCounters(request)
    expect(after.connect.devbox ?? 0).toBe(before.connect.devbox ?? 0)
    expect(after.spawns.length).toBe(before.spawns.length)
    const bar = gateBar(panel)
    await expect(bar.locator('.session-error-banner-text')).toHaveText(REMOTE_OFF)
    // Only its × (every notice closes): no action.
    await expect(bar.locator('button:not(.wn-notice-close)')).toHaveCount(0)
  })
})

test.describe('the draft column carries no host row', () => {
  test.beforeAll(async ({ request }) => { await loadFixture(request, 'host-problems') })

  test('a refused Start: the gate bar speaks for its host; no host problem row sits in the draft or anywhere outside the notification panel (C66)', async ({ page }) => {
    await loadApp(page)
    const panel = await openPicker(page)
    await expect(hostRowsOutsidePanel(page)).toHaveCount(0)
    await pickFolder(page, panel, 'signbox', '~/work/api')
    const res = await start(page, panel, 'try the signed-out box')
    expect(res.status()).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'host_not_ready', kind: 'claude_not_logged_in', host: 'signbox' })
    await expect(gateBar(panel)).toHaveAttribute('data-host', 'signbox')
    await expect(panel.locator('li.hpb-row')).toHaveCount(0)
    await expect(hostRowsOutsidePanel(page)).toHaveCount(0)
    // The other problem hosts are still in the notification panel's list.
    await openProblems(page)
    await expect(problemRow(page, 'keybox')).toBeVisible({ timeout: 20_000 })
  })
})

const SESSION_ID = 'pw-vscode-session'
const TASK_ID = 'pw-task-vscode'

/** The fixture session, as a devbox session that lost its connection (only its HTTP answers are shaped). */
async function devboxSessionInError(page: Page, errorMessage: string, activity?: string): Promise<void> {
  const shape = (s: Record<string, unknown>) => ({
    ...s, host: 'devbox', hostname: 'dev.example.com', process_status: 'error', errorMessage, ...(activity ? { activity } : {}),
  })
  await page.route(/\/api\/sessions\/pw-vscode-session(\?|$)/, async (route) => {
    const body = await (await route.fetch()).json() as { session?: Record<string, unknown> }
    await route.fulfill({ json: { ...body, session: shape(body.session ?? {}) } })
  })
  await page.route(/\/api\/sessions\/status\?/, async (route) => {
    const body = await (await route.fetch()).json() as { statuses?: Record<string, Record<string, unknown>> }
    const statuses = { ...(body.statuses ?? {}) }
    const cur = statuses[SESSION_ID]
    if (cur) statuses[SESSION_ID] = { ...shape(cur), statusRevision: Number(cur.statusRevision ?? 0) + 1000, statusUpdatedAt: new Date().toISOString() }
    await route.fulfill({ json: { ...body, statuses } })
  })
  await page.route(/\/api\/sessions\/pw-vscode-session\/recheck$/, (route) => route.fulfill({ json: {
    sessionId: SESSION_ID, checked: false, reachable: false, processStatus: 'error', infraClaim: true, reason: 'no_pooled_connection',
  } }))
}

test.describe('a session on a reconnecting host', () => {
  test.beforeAll(async ({ request }) => {
    await loadFixture(request, fixtureFile({ devbox: { label: 'Dev box', hostname: 'dev.example.com', phase: 'connected', claude: HEALTHY } }))
    await hostFixture(request, { action: 'start-reconnect', host: 'devbox' })
    await hostFixture(request, { action: 'inject-failure', host: 'devbox', kind: 'timeout' })
  })
  // The shaped session routes fetch the real answer: drop them before the page closes.
  test.afterEach(async ({ page }) => { await dropFakes(page) })

  async function openFixtureSession(page: Page) {
    await loadApp(page)
    await page.locator('.todo-search-input').fill(SESSION_ID)
    const task = page.locator(`.todo-panel-item[data-task-id="${TASK_ID}"]`)
    await expect(task).toBeVisible()
    await task.locator('.todo-item-title').click()
    const panel = page.locator(`.session-panel[data-session-id="${SESSION_ID}"]`)
    return { panel, banner: panel.locator('.session-error-banner').first() }
  }

  test('connection lost: the error bar names Dev box and the last attempt, never "remote host" (C70)', async ({ page }) => {
    await devboxSessionInError(page, 'Connection lost: unable to reach remote host', 'Reconnecting...')
    const { panel, banner } = await openFixtureSession(page)
    const bar = panel.locator('[data-testid="session-host-reconnecting"]')
    await expect(bar).toBeVisible({ timeout: 20_000 })
    await expect(bar.locator('.session-error-banner-text')).toHaveText('Reconnecting to Dev box')
    await expect(bar.locator('.hpb-last')).toHaveText('Last attempt: Connecting to Dev box timed out')
    await expect(banner).not.toContainText('Reconnecting to remote host')
    await banner.screenshot({ path: `${SHOTS}/session-error-reconnecting.png` })
  })

  // 2026-12-11: a dial begun in a dark wake failed right at the real wake, and the bar read "Last attempt:
  // The Walnut server on ... did not start" while that server ran all along.
  test('a failure of a dial begun before this machine woke: the bar says this machine just woke, not that attempt (wake words)', async ({ page, request }) => {
    await hostFixture(request, { action: 'inject-failure', host: 'devbox', kind: 'unreachable', beforeWake: true })
    await devboxSessionInError(page, 'Connection lost: unable to reach remote host', 'Reconnecting...')
    const { panel, banner } = await openFixtureSession(page)
    const bar = panel.locator('[data-testid="session-host-reconnecting"]')
    await expect(bar.locator('.session-error-banner-text')).toHaveText('Reconnecting to Dev box', { timeout: 20_000 })
    await expect(bar.locator('.hpb-last')).toHaveText(`${SERVER_MACHINE} just woke and is reconnecting`)
    await expect(bar).not.toContainText('Last attempt')
    await banner.screenshot({ path: `${SHOTS}/session-error-just-woke.png` })
    // The next failure, of a dial begun after the wake, says what it met again.
    await hostFixture(request, { action: 'inject-failure', host: 'devbox', kind: 'timeout' })
    await expect(bar.locator('.hpb-last')).toHaveText('Last attempt: Connecting to Dev box timed out', { timeout: 20_000 })
  })

  test('a remote exit on a host with a problem: the host line speaks, the generic suggestion stays quiet (C70)', async ({ page, request }) => {
    await devboxSessionInError(page, 'Remote session exited with code 255')
    const { panel, banner } = await openFixtureSession(page)
    const bar = panel.locator('[data-testid="session-host-reconnecting"]')
    await expect(bar.locator('.hpb-last')).toHaveText('Last attempt: Connecting to Dev box timed out', { timeout: 20_000 })
    await expect(banner).not.toContainText('Check remote host configuration.')
    // Control: once the host has nothing to say, the generic suggestion is back (the guard, not a missing rule).
    await hostFixture(request, { action: 'set-status', host: 'devbox', phase: 'connected' })
    await expect(banner).toContainText('Check remote host configuration.', { timeout: 10_000 })
    await expect(bar).toHaveCount(0)
  })
})

/**
 * One click from the session panel, never a trip to Settings (2026-11-12, the user: someone who
 * missed setup "点一下 OK，那重新去 connect"): a re-dial has Reconnect now, and a host added but
 * not connected (nothing dialling, nothing failed) says so with Connect.
 */
test.describe('a session reconnects its host in one click', () => {
  test.afterEach(async ({ page }) => { await dropFakes(page) })

  async function openSession(page: Page) {
    await loadApp(page)
    await page.locator('.todo-search-input').fill(SESSION_ID)
    const task = page.locator(`.todo-panel-item[data-task-id="${TASK_ID}"]`)
    await expect(task).toBeVisible()
    await task.locator('.todo-item-title').click()
    return page.locator(`.session-panel[data-session-id="${SESSION_ID}"]`)
  }

  test('a re-dial: Reconnect now dials once', async ({ page, request }) => {
    await loadFixture(request, fixtureFile({ devbox: { label: 'Dev box', hostname: 'dev.example.com', phase: 'connected', claude: HEALTHY } }))
    await hostFixture(request, { action: 'start-reconnect', host: 'devbox' })
    await hostFixture(request, { action: 'inject-failure', host: 'devbox', kind: 'timeout' })
    await devboxSessionInError(page, 'Connection lost: unable to reach remote host', 'Reconnecting...')
    const panel = await openSession(page)
    const bar = panel.locator('[data-testid="session-host-reconnecting"]')
    await expect(bar).toBeVisible({ timeout: 20_000 })
    const now = bar.getByTestId('session-host-reconnect')
    await expect(now).toHaveText('Reconnect now')
    await bar.screenshot({ path: `${SHOTS}/session-reconnect-now.png` })
    const before = (await fixtureCounters(request)).connect.devbox ?? 0
    await now.click()
    await expect.poll(async () => (await fixtureCounters(request)).connect.devbox ?? 0).toBe(before + 1)
    // The host connected: the bar no longer names a last attempt (the shaped session keeps its own error).
    await expect(bar.locator('.hpb-last')).toHaveCount(0, { timeout: 15_000 })
  })

  test('a host added but not connected: the panel says so after its grace, and Connect connects it', async ({ page, request }) => {
    await loadFixture(request, fixtureFile({ devbox: { label: 'Dev box', hostname: 'dev.example.com', phase: 'idle', claude: HEALTHY } }))
    const shape = (s: Record<string, unknown>) => ({ ...s, host: 'devbox', hostname: 'dev.example.com' })
    await page.route(/\/api\/sessions\/pw-vscode-session(\?|$)/, async (route) => {
      const body = await (await route.fetch()).json() as { session?: Record<string, unknown> }
      await route.fulfill({ json: { ...body, session: shape(body.session ?? {}) } })
    })
    const panel = await openSession(page)
    const idle = panel.getByTestId('session-host-idle')
    await expect(idle).toBeVisible({ timeout: 20_000 })
    await expect(idle.locator('.session-error-banner-text')).toHaveText(
      'Dev box is not connected right now. Connect reaches it; a message you send connects it too.')
    await panel.getByTestId('session-host-down').screenshot({ path: `${SHOTS}/session-host-idle.png` })
    const before = (await fixtureCounters(request)).connect.devbox ?? 0
    await idle.getByTestId('session-host-connect').click()
    await expect.poll(async () => (await fixtureCounters(request)).connect.devbox ?? 0).toBe(before + 1)
    await expect(panel.getByTestId('session-host-down')).toHaveCount(0, { timeout: 15_000 })
  })
})
