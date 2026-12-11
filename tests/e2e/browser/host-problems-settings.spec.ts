/**
 * Settings › Remote Hosts against the SERVER's host fixture, plus the checks
 * that one failure reads the same on every surface:
 *
 *   one sentence   Key box (auth) renders the same HostFailureText in the
 *                  notification panel's problem row, the picker note and the Settings row, with
 *                  Show SSH output, Retry and a quieter Open Settings (C7, C8, C27);
 *                  the Settings row's own retry says Retry SSH (2026-11-04 review:
 *                  two buttons named Retry on one page meant two things)
 *   the row        label title, alias, row id; Open Settings flashes it every
 *                  time from the problem row (C68); the hint wraps whole in the host's Details, never
 *                  in the row's one state line (C78)
 *   reconnecting   the last cause and an enabled Connect now (C9)
 *   off            an ephemeral fixture: every row is off, nothing to press (C24)
 *   autofix        the row's Update holds 'Updating Claude Code on Fix box...'
 *                  until the re-check answers (C29); a slow one shows its time
 *                  and, after 3 minutes, Still updating + Check again (C95);
 *                  Details fold the command under "Update by hand", never a
 *                  second Update
 *   elsewhere      the System pane's host row, an outdated Build box included (C71);
 *                  the rail Settings dot and the bell dot on Home (C67), lit by the
 *                  problem rows' hosts (a signed-out host, not a version floor)
 *
 * Run with --workers=1 (the problem row specs route the same aliases client-side,
 * and every describe loads its own server fixture).
 * page.goto only loads the app; everything else is a real click or key.
 *
 * Run: walnut-dev run bun x playwright test tests/e2e/browser/host-problems-settings.spec.ts --project chromium-host-fixture --retries=0
 */
import { test, expect, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { firstSentence } from '../../../src/core/hosts/host-problem'
import {
  HEALTHY, bell, fixtureCounters, openBell, fixtureFile, hostFixture, hostRow, hostTab, isolatePrefs, loadApp, loadFixture,
  openHostDetails, openPicker, openRemoteHosts, picker, resetServerHostFixture, wireHost,
} from './host-problems-fixture-helpers'
import { closePanel, hostRowsOutsidePanel, openProblems, openRow, problemHosts, problemRow, seedFeed } from './host-attention-helpers'
import { SERVER_MACHINE } from './machine-words'

const SHOTS = '/tmp/walnut-host-problems-slice/fix2'
/** Key box refuses its key and takes no password: the Settings row leads with the walkthrough's headline (walkthroughOf). */
const KEYBOX_WALK_HEADLINE = 'Key box needs your SSH key'

test.beforeEach(async ({ page }) => { await isolatePrefs(page) })
test.afterAll(async ({ request }) => { await resetServerHostFixture(request) })

/**
 * The HostFailureText inside `scope`: its two sentences, and its SSH output once opened. A host's
 * Details have no headline (its row's state line says it): `headline` reads it from there.
 */
async function readFailure(scope: Locator, error: string, headlineFrom?: Locator): Promise<{ headline: string; hint: string }> {
  const hft = scope.locator('.hft').first()
  if (headlineFrom) await expect(hft.locator('.hft-headline')).toHaveCount(0)
  const headline = (await (headlineFrom ?? hft.locator('.hft-headline')).innerText()).trim()
  const hint = (await hft.locator('.hft-hint').innerText()).trim()
  const toggle = hft.getByRole('button', { name: 'Show SSH output' })
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await toggle.click()
  await expect(hft.getByRole('button', { name: 'Hide SSH output' })).toHaveAttribute('aria-expanded', 'true')
  await expect(hft.locator('pre.hft-summary')).toHaveText(error.trim())
  // No real schedule for an auth failure, so no countdown anywhere.
  await expect(hft.locator('.hft-when')).toHaveCount(0)
  expect(await scope.innerText()).not.toMatch(/tries again in|retries by itself/)
  return { headline, hint }
}

/** Button labels inside `scope`, in DOM order. */
const buttonOrder = (scope: Locator): Promise<string[]> =>
  scope.locator('button').evaluateAll((els) => els.map((e) => (e.textContent ?? '').trim()).filter(Boolean))

test.describe('one failure, one sentence: Key box on every surface', () => {
  test.beforeAll(async ({ request }) => { await loadFixture(request, 'host-problems') })

  test('problem row, picker note and Settings row render the same HostFailureText, SSH output and Retry (C7, C8, C27)', async ({ page, request }) => {
    const wire = await wireHost(request, 'keybox')
    expect(wire.kind).toBe('auth')
    expect(wire.retryable).toBe(false)
    expect(wire.retryAt).toBeUndefined()
    await loadApp(page)

    // 1. The notification panel's problem row (the first row: connect failures lead, in Settings order).
    await openProblems(page)
    const row = problemRow(page, 'keybox')
    await expect(row).toBeVisible({ timeout: 20_000 })
    // Rows start closed (dense); opened, the row reads the same words as the picker and Settings.
    await openRow(row)
    const inPanel = await readFailure(row, wire.error!)
    expect(await buttonOrder(row.locator('.hpb-actions'))).toEqual(['Retry', 'Open Settings'])
    await closePanel(page, 'escape')

    // 2. The picker note for the Key box tab.
    await openPicker(page)
    await hostTab(page, 'keybox').click()
    const note = picker(page).locator('.sps-host-note[data-host="keybox"]')
    await expect(note).toHaveAttribute('data-type', 'connect')
    const inPicker = await readFailure(note, wire.error!)
    expect(await buttonOrder(note.locator('.sps-host-note-actions'))).toEqual(['Retry', 'Open Settings'])
    await picker(page).screenshot({ path: `${SHOTS}/picker-keybox.png` })

    // 3. Settings, through the problem row's own Open Settings.
    // A click outside closes the picker (its outside-click path); no host row sits in the draft.
    await expect(hostRowsOutsidePanel(page)).toHaveCount(0)
    await page.locator('.todo-panel').click({ position: { x: 5, y: 5 } })
    await expect(picker(page)).toBeHidden()
    await openProblems(page)
    // The row keeps the details the user opened; Show details puts its Open Settings on screen if not.
    await openRow(row)
    await row.getByTestId('hpb-open-settings').click()
    await expect(page).toHaveURL(/\/settings#rh-host-keybox$/)
    const settingsRow = hostRow(page, 'keybox')
    await expect(settingsRow).toBeVisible({ timeout: 20_000 })
    // The row: its one state line and its one action; the whole failure is in its Details. The
    // row's retry names its way in (the problem row's stays Retry). Its state
    // line is the walkthrough's headline, what to do about it (2026-11-11, the user: Remote Hosts
    // walks a failed host through like first-run setup); the problem row and the picker keep the
    // shared sentence, and every surface reads the same hint.
    await expect(settingsRow.getByTestId('rh-row-state')).toHaveText(KEYBOX_WALK_HEADLINE)
    await expect(settingsRow.getByTestId('rh-row-connect')).toHaveText('Retry SSH')
    await expect(settingsRow.getByTestId('rh-row-connect')).toBeEnabled()
    await expect(settingsRow.locator('.hft')).toHaveCount(0)
    const details = await openHostDetails(page, 'keybox')
    // The same two sentences: the headline on the row (said once, not again in Details), the rest in Details.
    const inSettings = await readFailure(details.locator('.rh-failure'), wire.error!, settingsRow.getByTestId('rh-row-state'))

    expect(inPanel.headline).toBe('Could not connect to Key box')
    expect(inPicker).toEqual(inPanel)
    expect(inSettings).toEqual({ headline: KEYBOX_WALK_HEADLINE, hint: inPanel.hint })
    expect(inPanel.hint).toBe(wire.hint!.replace(/`/g, ''))
    await details.screenshot({ path: `${SHOTS}/settings-keybox-open.png` })
  })

  test('at 900px the Settings hint wraps whole in Details, never in the row (C78)', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 900 })
    await loadApp(page, '/settings')
    await openRemoteHosts(page)
    const r = hostRow(page, 'keybox')
    await r.scrollIntoViewIfNeeded()
    const details = await openHostDetails(page, 'keybox')
    const hint = details.locator('.rh-failure .hft-hint')
    await expect(hint).toBeVisible()
    const m = await hint.evaluate((el) => ({
      scrollW: el.scrollWidth, clientW: el.clientWidth, h: el.getBoundingClientRect().height,
      line: parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.4,
      inRow: !!el.closest('.rh-host-row'),
    }))
    expect(m.scrollW).toBeLessThanOrEqual(m.clientW)
    expect(m.h).toBeGreaterThan(m.line * 1.5)
    expect(m.inRow).toBe(false)
    // The row keeps one short state line: no hint, no SSH output.
    await expect(r.locator('.hft, .hft-hint')).toHaveCount(0)
    await expect(r.getByTestId('rh-row-state')).toHaveText(KEYBOX_WALK_HEADLINE)
    await details.screenshot({ path: `${SHOTS}/settings-900-keybox.png` })
  })
})

test.describe('the Settings row itself', () => {
  test.beforeAll(async ({ request }) => {
    await loadFixture(request, fixtureFile({
      devbox: { label: 'Dev box', hostname: 'dev.example.com', phase: 'connected', claude: HEALTHY },
      signbox: { label: 'Sign box', hostname: 'sign.example.com', phase: 'connected', claude: { version: '2.1.281', auth: 'not-logged-in', installMethod: 'native' } },
    }))
  })

  test('title is the label, then the alias; Open Settings from the problem row flashes the row every time (C68)', async ({ page }) => {
    await loadApp(page)
    const flashOnce = async () => {
      await openProblems(page)
      const r0 = problemRow(page, 'signbox')
      await expect(r0).toBeVisible({ timeout: 20_000 })
      await openRow(r0)
      await r0.getByTestId('hpb-open-settings').click()
      await expect(page).toHaveURL(/\/settings#rh-host-signbox$/)
      const r = hostRow(page, 'signbox')
      await expect(r).toHaveClass(/rh-row-flash/, { timeout: 5_000 })
      await expect(r).toBeInViewport()
      await expect(r).not.toHaveClass(/rh-row-flash/, { timeout: 5_000 })
      return r
    }
    const r = await flashOnce()
    expect(await r.getAttribute('id')).toBe('rh-host-signbox')
    await expect(r.locator('.rh-host-name')).toHaveText('Sign box')
    await expect(r.locator('.rh-host-alias')).toHaveText('signbox')
    // Back home and the same Open Settings again: the same hash, a second flash.
    await page.getByTestId('sidebar-core-app-home').click()
    await expect(page.locator('.main-page')).toBeVisible({ timeout: 20_000 })
    await flashOnce()
  })

  test('reconnecting with a timeout: Reconnecting to Dev box, the last attempt, and Connect now works (C9)', async ({ page, request }) => {
    await hostFixture(request, { action: 'start-reconnect', host: 'devbox' })
    await hostFixture(request, { action: 'inject-failure', host: 'devbox', kind: 'timeout' })
    const wire = await wireHost(request, 'devbox')
    expect(wire.phase).toBe('reconnecting')
    expect(wire.lastKind).toBe('timeout')
    await loadApp(page, '/settings')
    await openRemoteHosts(page)
    const r = hostRow(page, 'devbox')
    await expect(r.getByTestId('rh-row-state')).toHaveText('Reconnecting to Dev box')
    const details = await openHostDetails(page, 'devbox')
    await expect(details.locator('.rh-failure[data-type="reconnecting"] .hft-headline')).toHaveText('Last attempt: Connecting to Dev box timed out')
    const now = r.getByTestId('rh-row-connect')
    await expect(now).toHaveText('Connect now')
    await expect(now).toBeEnabled()
    await r.screenshot({ path: `${SHOTS}/settings-reconnecting.png` })
    const before = (await fixtureCounters(request)).connect.devbox ?? 0
    await now.click()
    await expect(r.getByTestId('rh-row-state')).toHaveText(/^Online/, { timeout: 10_000 })
    await expect(r.getByTestId('rh-row-connect')).toHaveCount(0)
    // The press held the focus: it moved to the row's More, never to the page.
    await expect(r.getByTestId('rh-row-more')).toBeFocused()
    expect((await fixtureCounters(request)).connect.devbox ?? 0).toBe(before + 1)
  })
})

test.describe('a reconnect whose last failed dial began before this machine woke', () => {
  test.beforeAll(async ({ request }) => {
    await loadFixture(request, fixtureFile({ devbox: { label: 'Dev box', hostname: 'dev.example.com', phase: 'connected', claude: HEALTHY } }))
  })

  test('Settings says this machine just woke, with no "Last attempt" and no kind (wake words)', async ({ page, request }) => {
    await hostFixture(request, { action: 'start-reconnect', host: 'devbox' })
    await hostFixture(request, { action: 'inject-failure', host: 'devbox', kind: 'unreachable', beforeWake: true })
    const wire = await wireHost(request, 'devbox')
    expect(wire).toMatchObject({ phase: 'reconnecting', lastWoke: `${SERVER_MACHINE} just woke and is reconnecting` })
    expect(wire.lastKind).toBeUndefined()
    await loadApp(page, '/settings')
    await openRemoteHosts(page)
    const r = hostRow(page, 'devbox')
    await expect(r.getByTestId('rh-row-state')).toHaveText('Reconnecting to Dev box')
    const details = await openHostDetails(page, 'devbox')
    await expect(details.locator('.rh-failure[data-type="reconnecting"] .hft-headline')).toHaveText(`${SERVER_MACHINE} just woke and is reconnecting`)
    await r.screenshot({ path: `${SHOTS}/settings-just-woke.png` })
  })
})

test.describe('an ephemeral fixture: Settings says off and offers nothing', () => {
  test.beforeAll(async ({ request }) => { await loadFixture(request, 'host-problems-ephemeral') })

  test('every row reads Off on this test server, no Connect now, no readiness lines, no host problem row (C24)', async ({ page, request }) => {
    await loadApp(page)
    await expect(hostRowsOutsidePanel(page)).toHaveCount(0)
    // The notification panel lists no host problem either: an off host has none.
    await openBell(page)
    await expect(problemHosts(page)).toHaveCount(0)
    await closePanel(page, 'escape')
    await openRemoteHosts(page)
    const hosts = ['devbox', 'buildbox', 'signbox', 'keybox', 'certbox', 'netbox', 'offhost']
    for (const host of hosts) {
      expect((await wireHost(request, host)).phase).toBe('off')
      const r = hostRow(page, host)
      await expect(r.getByTestId('rh-row-state')).toHaveText('Off on this test server')
      await expect(r.locator('.rh-row-primary button')).toHaveCount(0)
      await expect(r.locator('.rh-row-line')).toHaveCount(0)
    }
    // Its Details say nothing about a failure or what Claude Code needs.
    await expect((await openHostDetails(page, 'keybox')).locator('.rh-readiness, .rh-failure')).toHaveCount(0)
    for (const host of hosts) {
      await expect(hostRow(page, host).getByRole('button', { name: /^(Connect now|Retry|Retry SSH|Update|Install|Check again)$/ })).toHaveCount(0)
    }
    // Every OTHER row is a host switched off in Settings (the test server's own
    // `fixture-remote`): it reads Off and offers Turn on, never a connect (a Connect
    // now there only ever answered 409 host_disabled), and nothing below the state line.
    const aliases = await page.locator('#remote-hosts .rh-host-row[data-host-alias]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-host-alias')!))
    // This Mac is a row of the list too: the test server runs here, so it reads Online.
    await expect(hostRow(page, '__local__').getByTestId('rh-row-state')).toHaveText(/^Online/)
    const others = aliases.filter((a) => !hosts.includes(a) && a !== '__local__')
    expect(others).toContain('fixture-remote')
    for (const alias of others) {
      const r = hostRow(page, alias)
      await expect(r.getByTestId('rh-row-state')).toHaveText('Off: Walnut does not connect to it.')
      await expect(r.locator('.rh-row-primary button')).toHaveText(['Turn on'])
      await expect(r.getByRole('button', { name: /^(Connect now|Retry|Retry SSH|Update|Install|Check again)$/ })).toHaveCount(0)
      await expect(r.locator('.rh-row-line')).toHaveCount(0)
    }
    // The host rows' status lines: the fleet overview above them (2026-10-31) reads a host's
    // live state as its own Now line, "Not connected" for an off host, and offers nothing.
    for (const r of await page.locator('#remote-hosts .rh-host-row').all()) await expect(r).not.toContainText('Not connected')
    await page.locator('#remote-hosts').screenshot({ path: `${SHOTS}/settings-ephemeral.png` })
  })
})

/**
 * The text of the Fix box row and its Details together, sampled until `until` matches or 20s pass,
 * with how long the samples before the match covered (from the first to the last of them).
 */
async function sampleUntil(blocks: Locator[], until: RegExp, everyMs = 250, maxMs = 20_000): Promise<{ texts: string[]; spanMs: number }> {
  const out: string[] = []
  const at: number[] = []
  const deadline = Date.now() + maxMs
  while (Date.now() < deadline) {
    const t = (await Promise.all(blocks.map((b) => b.innerText().catch(() => '')))).join('\n')
    out.push(t)
    at.push(Date.now())
    if (until.test(t)) return { texts: out, spanMs: at.length > 1 ? at[at.length - 2] - at[0] : 0 }
    await new Promise((r) => setTimeout(r, everyMs))
  }
  throw new Error(`never matched ${until}: last ${JSON.stringify(out.slice(-3))}`)
}

test.describe('Update on a host the server can fix', () => {
  const FIX_FILE = fixtureFile({
    fixbox: { label: 'Fix box', hostname: 'fix.example.com', phase: 'connected', claude: { version: '2.1.220', auth: 'ok', installMethod: 'native' } },
  })
  test.beforeEach(async ({ request }) => { await loadFixture(request, FIX_FILE) })

  /**
   * The row (its warning and its one action, Update) with its Details open. The row's warning is
   * the server's message (read from the wire); Details fold the command under "Update by hand"
   * (2026-11-04 review: Details said the problem a second time, with a second fix beside the row's).
   */
  async function openFixRow(page: Page, request: APIRequestContext): Promise<{ row: Locator; details: Locator; message: string }> {
    const problems = (await wireHost(request, 'fixbox')).readiness?.problems ?? []
    const message = problems.find((p) => p.kind === 'claude_outdated')?.message ?? ''
    expect(message, 'the fixture names the outdated Claude Code').not.toBe('')
    await loadApp(page, '/settings')
    await openRemoteHosts(page)
    const row = hostRow(page, 'fixbox')
    await expect(row.getByTestId('rh-readiness-fix-claude_outdated')).toHaveText('Update')
    await expect(row.getByTestId('rh-row-warning')).toHaveText(firstSentence(message))
    const details = await openHostDetails(page, 'fixbox')
    // Details never say it again, nor repeat the row's one action: the command by hand, folded,
    // with its Check again.
    await expect(details).not.toContainText(firstSentence(message))
    await expect(details.getByRole('button', { name: /^(Update|Install|Try again)$/ })).toHaveCount(0)
    const byHand = details.locator('.rh-by-hand[data-problem="claude_outdated"]')
    const toggle = byHand.getByTestId('rh-by-hand')
    await expect(toggle).toHaveText('Update by hand')
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(byHand.locator('.rh-by-hand-body')).toBeHidden()
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(byHand.locator('.rh-by-hand-body').getByRole('button', { name: 'Check again' })).toBeVisible()
    await toggle.click()
    await expect(byHand.locator('.rh-by-hand-body')).toBeHidden()
    return { row, details, message }
  }

  test('from Update until the re-check answers, the line only ever reads Updating Claude Code on Fix box... (C29)', async ({ page, request }) => {
    const { row, details, message } = await openFixRow(page, request)
    expect(message).toContain('Claude Code on Fix box is 2.1.220')
    await row.getByTestId('rh-readiness-fix-claude_outdated').click()
    // The row says what the fix did, once (its Details do not repeat it).
    const samples = await sampleUntil([row, details], /Updated Claude Code to 2\.1\.281\./)
    const during = samples.texts.slice(0, -1)
    // The fixture's fix runs 2 s after a 0.3 s start: the samples saw most of it. A count of them
    // was a clock in disguise (a loaded machine reads each one slower, and fewer fit).
    expect(during.length).toBeGreaterThan(3)
    expect(samples.spanMs).toBeGreaterThan(1_500)
    for (const t of during) {
      expect(t).toContain('Updating Claude Code on Fix box...')
      expect(t).not.toContain(firstSentence(message))
    }
    await expect(row.getByTestId('rh-row-fix-note')).toHaveText('Updated Claude Code to 2.1.281.')
    await expect(details).not.toContainText('Updated Claude Code')
    await expect(details.locator('.rh-readiness-ready')).toHaveCount(0)
    // The fix is done before the re-check answers: in that gap the old problem never comes back.
    // Until the re-check answers: one that never does fails on the test's own timeout.
    for (;;) {
      expect(await row.innerText(), 'the old problem, before the re-check').not.toContain(firstSentence(message))
      if (!(await wireHost(request, 'fixbox')).readiness?.problems?.length) break
      await page.waitForTimeout(150)
    }
    await expect(row.getByTestId('rh-row-warning')).toHaveCount(0)
    // The fixture really went through the gap: fixing dropped before the re-check landed.
    expect((await fixtureCounters(request)).connect.fixbox).toBe(1)
  })

  test('a slow fix shows its time, then Still updating and Check again after 3 minutes (C95)', async ({ page, request }) => {
    await hostFixture(request, { action: 'autofix-slow', host: 'fixbox', ms: 200_000 })
    const { row, details } = await openFixRow(page, request)
    await row.getByTestId('rh-readiness-fix-claude_outdated').click()
    await expect(row.getByTestId('rh-readiness-fix-claude_outdated')).toHaveText('Updating...')
    await expect(row.getByTestId('rh-readiness-fix-claude_outdated')).toBeDisabled()
    // The progress is the row's line (the row offers the fix, so the row says how it goes).
    const running = row.getByTestId('rh-row-fixing')
    await expect(running).toHaveText(/^Updating Claude Code on Fix box\.\.\.$/)
    await page.waitForTimeout(6_000)
    await expect(running).toHaveText(/^Updating Claude Code on Fix box\.\.\. \d+s$/)
    await hostFixture(request, { action: 'advance-clock', ms: 180_000 })
    await expect(running).toHaveText(/^Still updating Claude Code on Fix box\.\.\. 3m \d+s$/, { timeout: 5_000 })
    // After 3 minutes Details offer Check again.
    await expect(details.getByRole('button', { name: 'Check again' })).toBeVisible()
    await details.screenshot({ path: `${SHOTS}/settings-still-updating.png` })
  })
})

test.describe('where else a host problem shows', () => {
  test('the System pane names the host, its phase and the first sentence of its problem (C71)', async ({ page, request }) => {
    await loadFixture(request, 'host-problems')
    const message = (await wireHost(request, 'buildbox')).readiness!.problems[0].message
    await loadApp(page)
    await page.getByRole('button', { name: 'Notifications' }).click()
    const panel = page.locator('.notification-panel')
    await panel.locator('.nfc-rail-btn', { hasText: 'System' }).click()
    const value = panel.locator('.notification-detail-row[data-host="buildbox"] .notification-detail-value')
    await expect(value).toHaveText(`Connected. ${firstSentence(message)}`, { timeout: 15_000 })
    await expect(panel.locator('.notification-detail-row[data-host="buildbox"] .hsd')).toHaveAttribute('data-kind', 'warn')
    // A healthy host still reads a bare Connected.
    await expect(panel.locator('.notification-detail-row[data-host="devbox"] .notification-detail-value')).toHaveText('Connected')
  })

  test('on Home the rail Settings entry and the bell wear the warn dot until nothing needs attention; Settings > Remote hosts turns both off (C67)', async ({ page, request }) => {
    await loadFixture(request, fixtureFile({
      keybox: { label: 'Key box', hostname: 'key.example.com', phase: 'failed', error: 'Permission denied (publickey).' },
      signbox: { label: 'Sign box', hostname: 'sign.example.com', phase: 'connected', claude: { version: '2.1.281', auth: 'not-logged-in', installMethod: 'native' } },
    }))
    // The default Home layout: no card on the page ever covers a dot (host-attention.ts).
    await seedFeed(page, [])
    await loadApp(page)
    await expect(hostRowsOutsidePanel(page)).toHaveCount(0)
    const entry = page.getByTestId('sidebar-core-app-settings')
    const dot = entry.locator('.sidebar-host-dot')
    // The link carries the one accessible name; the dot inside it is decorative.
    await expect(entry).toHaveAttribute('aria-label', 'Settings: remote hosts need attention', { timeout: 20_000 })
    await expect(dot).toHaveAttribute('aria-hidden', 'true')
    await expect(dot).toHaveAttribute('data-kind', 'warn')
    // The bell too: a dot, no number, the reason in its name.
    await expect(bell(page)).toHaveAttribute('aria-label', 'Notifications: remote hosts need attention')
    await expect(bell(page).locator('.notification-badge-dot')).toHaveCount(1)
    await expect(bell(page).locator('.notification-badge-count')).toHaveCount(0)
    await entry.screenshot({ path: `${SHOTS}/rail-settings-dot.png` })
    await entry.click()
    await expect(page).toHaveURL(/\/settings#remote-hosts$/)
    await expect(page.locator('#remote-hosts')).toBeVisible()
    // On the Remote hosts pane the rows are in view: neither dot speaks for them.
    await expect(dot).toHaveCount(0)
    await expect(bell(page)).toHaveAttribute('aria-label', 'Notifications')
    await page.getByTestId('settings-nav-sessions').click()
    await expect(dot).toHaveAttribute('data-kind', 'warn')
    // The fixture clears both problems: the dot stays while one is left, and goes with the last.
    await hostFixture(request, { action: 'set-status', host: 'keybox', phase: 'connected' })
    await expect.poll(async () => (await wireHost(request, 'keybox')).connected, { timeout: 10_000 }).toBe(true)
    await page.waitForTimeout(500)
    await expect(dot).toHaveAttribute('data-kind', 'warn')
    await hostFixture(request, { action: 'clear-problems', host: 'signbox' })
    await expect(dot).toHaveCount(0, { timeout: 5_000 })
    await expect(bell(page)).toHaveAttribute('aria-label', 'Notifications', { timeout: 5_000 })
  })
})
