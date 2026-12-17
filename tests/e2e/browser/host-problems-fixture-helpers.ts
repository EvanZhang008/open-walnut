/**
 * Helpers for the host-problems specs that run against the SERVER's host
 * fixture (src/core/hosts/host-fixture.ts, POST /api/test/host-fixture): the
 * frames are the real buildHostStatus, Retry / Check again / Update and the
 * Start gate are the real routes, and fixture hosts list folders and spawn
 * sessions through the MockDaemon, so no ssh is ever dialed.
 * No tests in this file (Playwright refuses a test() call from an imported module).
 */
import { expect, type APIRequestContext, type Locator, type Page, type Response } from '@playwright/test'
import { draftComposer, draftCwdPill, openDraft, draftSend } from './draft-helpers'
import { hostFixture, isolatePrefs, resetServerHostFixture, waitForHome } from './host-problems-helpers'

export { hostFixture, isolatePrefs, resetServerHostFixture }

export interface WireHost {
  host: string; label: string; connected: boolean; phase: string; phaseLabel?: string
  kind?: string; hint?: string; error?: string; retryable?: boolean; retryAt?: number
  lastKind?: string; lastError?: string
  readiness?: {
    checkedAt: number
    problems: Array<{ kind: string; message: string; commands: string[] }>
    claude?: { version?: string; minVersion?: string; versionOk?: boolean }
  }
}

export interface FixtureCounters {
  connect: Record<string, number>; check: Record<string, number>; listDirs: Record<string, number>
  failureCacheCleared: Record<string, number>; readinessRpc: number; spawns: string[]
}

/** One host as GET /api/hosts/status reports it right now. */
export async function wireHost(request: APIRequestContext, host: string): Promise<WireHost> {
  const res = await request.get('/api/hosts/status')
  expect(res.ok()).toBe(true)
  const body = await res.json() as { hosts: WireHost[] }
  const found = body.hosts.find((h) => h.host === host)
  expect(found, `${host} in /api/hosts/status`).toBeTruthy()
  return found!
}

export async function fixtureCounters(request: APIRequestContext): Promise<FixtureCounters> {
  const res = await request.get('/api/test/host-fixture/counters')
  expect(res.ok()).toBe(true)
  return await res.json() as FixtureCounters
}

/**
 * The counters once a Start's spawns have landed, `spawns` of them exactly since `before`. A Start
 * answers once its session record exists and its panel shows; the MockDaemon spawns the session a
 * moment later (session:start runs after the answer), so counters read as the panel shows can come
 * before the spawn (2026-12-16: C46 read no spawn at load 90, and the spawn was logged 0.1 s after
 * that read). Waits for the spawns, never for longer than an expect does, then asserts the count
 * exactly, so a second spawn fails as before; the other counters are read at that same moment.
 * A spec never subtracts spawn counts itself: tests/scripts/browser-spec-spawn-counts.test.ts.
 */
export async function countersAfterSpawns(request: APIRequestContext, before: FixtureCounters, spawns: number): Promise<FixtureCounters> {
  let after = before
  await expect.poll(async () => {
    after = await fixtureCounters(request)
    return after.spawns.length - before.spawns.length
  }, { message: `${spawns} spawn(s) since the Start` }).toBeGreaterThanOrEqual(spawns)
  expect(after.spawns.length - before.spawns.length, 'spawns since the Start').toBe(spawns)
  return after
}

/** Reset, then load a named fixture or an inline file. */
export async function loadFixture(request: APIRequestContext, fixture: string | Record<string, unknown>): Promise<void> {
  await resetServerHostFixture(request)
  await hostFixture(request, typeof fixture === 'string' ? { action: 'load', fixture } : { action: 'load', file: fixture })
}

/** An inline fixture file: neutral user, the default floor, the default folder tree. */
export function fixtureFile(hosts: Record<string, Record<string, unknown>>, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    user: 'dev', floor: { minVersion: '2.1.280', model: 'Opus 5.5' },
    dirs: { '/home/dev': ['work'], '/home/dev/work': ['api', 'web'], '/home/dev/work/api': ['src'], '/home/dev/work/web': ['src'] },
    hosts, ...extra,
  }
}

export const HEALTHY = { version: '2.1.281', auth: 'ok', installMethod: 'native' }

/** Initial entry; all subsequent navigation uses the UI. */
export async function loadApp(page: Page, path: '/' | '/settings' = '/'): Promise<void> {
  await Promise.all([
    page.waitForURL(`http://localhost:${process.env.PW_TEST_PORT ?? 3457}${path}`, { waitUntil: 'domcontentloaded' }),
    page.evaluate((url) => window.location.assign(url), `http://localhost:${process.env.PW_TEST_PORT ?? 3457}${path}`),
  ])
  if (path === '/') await waitForHome(page)
  else await expect(page.getByTestId('settings-nav-remote-hosts')).toBeVisible({ timeout: 30_000 })
}

/** Rail Settings, then the Remote Hosts pane (real clicks). */
export async function openRemoteHosts(page: Page): Promise<void> {
  if (!new URL(page.url()).pathname.startsWith('/settings')) await page.getByTestId('sidebar-core-app-settings').click()
  await page.getByTestId('settings-nav-remote-hosts').click()
  await expect(page.locator('#remote-hosts')).toBeVisible({ timeout: 20_000 })
}

/** Remote Hosts' More settings (the relay and the secrets; a host's own settings are in its Details): closed by default. */
export async function openRemoteHostsMore(page: Page): Promise<void> {
  const toggle = page.getByTestId('remote-hosts-more-toggle')
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
}

export const hostRow = (page: Page, alias: string): Locator => page.locator(`#rh-host-${alias}`)
/** A host's Details, open under its row (HostDetails.tsx). */
export const hostDetails = (page: Page, alias: string): Locator => page.locator(`[data-testid="rh-details"][data-host="${alias}"]`)

/** Picks an item of a host row's More menu (Edit, Details, Not now, Show again..., Remove). */
export async function hostMenuPick(page: Page, alias: string, item: string | RegExp): Promise<void> {
  await hostRow(page, alias).getByTestId('rh-row-more').click()
  const menu = page.getByTestId('rh-row-menu')
  await expect(menu).toBeVisible()
  await menu.getByRole('menuitem', { name: item, exact: typeof item === 'string' }).click()
  await expect(menu).toHaveCount(0)
}

/** Opens a host's Details (closed by default), with every part of them open, and returns them. */
export async function openHostDetails(page: Page, alias: string): Promise<Locator> {
  const details = hostDetails(page, alias)
  if (!(await details.count())) await hostMenuPick(page, alias, 'Details')
  await expect(details).toBeVisible()
  await openHostParts(details)
  return details
}

/**
 * Opens the folded parts of a host's Details (HostDetails.tsx: Status is open; This host and
 * What Walnut knows are folded until opened). `parts`: only these (`this-host`, `knows`, `status`).
 */
export async function openHostParts(details: Locator, parts?: string[]): Promise<void> {
  const toggles = details.locator('[data-testid^="rh-details-part-"]')
  const n = await toggles.count()
  for (let i = 0; i < n; i++) {
    const t = toggles.nth(i)
    const part = (await t.getAttribute('data-testid'))!.replace('rh-details-part-', '')
    if (parts && !parts.includes(part)) continue
    if ((await t.getAttribute('aria-expanded')) !== 'true') await t.click()
    await expect(t).toHaveAttribute('aria-expanded', 'true')
  }
}

/**
 * Opens More settings and returns one of its groups. Relay and Secrets are plain groups there,
 * with no fold of their own (2026-11-05 review); a group that still has a toggle is opened.
 */
export async function openMoreGroup(page: Page, testId: string): Promise<Locator> {
  await openRemoteHostsMore(page)
  const group = page.getByTestId(testId)
  await expect(group).toBeVisible({ timeout: 20_000 })
  const toggle = page.getByTestId(`${testId}-toggle`)
  if (await toggle.count()) {
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  }
  return group
}
/** The rail's bell (the notification panel's opener and its dot). */
export const bell = (page: Page): Locator => page.locator('.sidebar-notification-btn')

/** Open the notification panel with a real click on the bell. */
export async function openBell(page: Page): Promise<Locator> {
  // A phone keeps the rail behind the menu button: a user opens it first, then taps the bell.
  if (!(await bell(page).isVisible())) await page.getByRole('button', { name: 'Menu', exact: true }).click()
  await bell(page).click()
  const panel = page.locator('.notification-panel')
  await expect(panel).toBeVisible({ timeout: 10_000 })
  return panel
}
export const picker = (page: Page): Locator => page.locator('.session-path-selector')
export const hostTab = (page: Page, host: string): Locator => picker(page).locator(`.sps-host-tab[data-host="${host}"]`)

/** Open a draft and its folder picker; returns the draft panel. */
export async function openPicker(page: Page, waitForHost = 'devbox'): Promise<Locator> {
  const panel = await openDraft(page)
  await draftCwdPill(panel).click()
  await expect(picker(page)).toBeVisible({ timeout: 10_000 })
  await expect(hostTab(page, waitForHost)).toBeVisible({ timeout: 20_000 })
  return panel
}

/**
 * In the open picker: the host's tab, then a typed folder confirmed with
 * Shift+Enter. `live` waits for the host's listing first (a failed or off host
 * has none; its typed path is confirmed as is).
 */
export async function pickFolder(page: Page, panel: Locator, host: string, dir: string, opts: { live?: boolean } = {}): Promise<void> {
  await hostTab(page, host).click()
  await expect(hostTab(page, host)).toHaveAttribute('aria-pressed', 'true')
  const input = picker(page).locator('.sps-search-input')
  await input.fill(dir)
  if (opts.live !== false) await expect(picker(page).locator('.sps-path-item').first()).toBeVisible({ timeout: 20_000 })
  await input.press('Shift+Enter')
  await expect(picker(page)).toBeHidden()
  await expect(draftCwdPill(panel)).toContainText(dir.split('/').filter(Boolean).pop()!)
}

/** Type a message and press Start; resolves with the quick-start response. */
export async function start(page: Page, panel: Locator, text: string): Promise<Response> {
  await draftComposer(page).fill(text)
  const res = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/sessions/quick-start')
  await draftSend(panel).click()
  return res
}

/** A session on `host` through the API (a history row and a quick chip for that host). */
export async function startOnHost(request: APIRequestContext, host: string, cwd: string, extra: Record<string, unknown> = {}): Promise<string> {
  const res = await request.post('/api/sessions/quick-start', {
    data: { message: `history on ${host}`, cwd, host, sessionId: `hp-${host}-${Date.now()}`, ...extra },
  })
  expect(res.status(), `quick-start on ${host}: ${await res.text()}`).toBe(200)
  return (await res.json() as { sessionId: string }).sessionId
}

/** The gate bar of the (restored) draft. */
export const gateBar = (panel: Locator): Locator => panel.locator('[data-testid="host-gate-bar"]')
