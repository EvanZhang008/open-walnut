/**
 * A plugin's one "Runs on" row (experiment plugin_backend_on_host; the design the user picked on
 * 2026-11-29, option A), walked in Chromium as a person uses it: the mouse and the keyboard (Tab to
 * the key, Enter, the arrows, Escape), every state of the row, the calendar while its machine is
 * away, and the page with the experiment off.
 *
 * Fake data only. The machines are the design page's: this machine (named cloud-box here), "Home
 * Mac" (macOS, where Walnut ran before it moved) and home-pc (Windows). A live macOS daemon on
 * another machine cannot run in a test, so the row's answer is a page.route fixture, written by the
 * server's own function (src/core/plugins/runs-on-view.ts) from the facts of each state; the real
 * route and its "the menu offers only what the server takes" check are tests/e2e/plugin-runs-on-route.test.ts.
 * Nothing is saved: the picks and the sign-in are answered here too, and the calendar's own
 * events are only read (any write to them fails the test).
 *
 * Screenshots of each state, at 1512x920 and at 1280x800, go to $WALNUT_TASK_DIR/runson/shots.
 */
import path from 'node:path'
import fs from 'node:fs'
import { test, expect, type Locator, type Page, type Route } from '@playwright/test'
import { openPluginDetail } from './apps-store-helpers'
import { runsOnView, type RunsOnHost, type RunsOnInput, type RunsOnView } from '../../../src/core/plugins/runs-on-view'

test.setTimeout(180_000)
test.use({ viewport: { width: 1512, height: 920 } })

const SHOTS = path.join(process.env.WALNUT_TASK_DIR ?? 'test-results', 'runson', 'shots')
fs.mkdirSync(SHOTS, { recursive: true })

const cloudBox: RunsOnHost = { key: '__local__', label: 'cloud-box', local: true, os: 'linux', tags: ['linux', 'cloud'], unknown: [], connected: true }
const homeMac: RunsOnHost = { key: 'home-mac', label: 'Home Mac', local: false, os: 'macos', tags: ['macos'], unknown: [], connected: true }
const homePc: RunsOnHost = { key: 'home-pc', label: 'home-pc', local: false, os: 'windows', tags: ['windows'], unknown: [], connected: true }
const calendar = { id: 'calendar', name: 'Calendar', requires: ['macos'], hasBackend: true, hasJobs: false }

function viewOf(over: Partial<RunsOnInput> = {}): RunsOnView {
  return runsOnView({
    plugin: calendar, chosen: null, hosts: [cloudBox, homeMac, homePc], formerLeader: 'home-mac',
    experimentOn: true, movesBackend: true, refusal: null,
    placedOn: 'home-mac', automaticOn: 'home-mac', liveThere: true, reportStands: true, heldBy: null,
    ...over,
  })
}

const STATES = {
  /** 1b: Automatic, placed on Home Mac, where Walnut ran before it moved. */
  automatic: () => viewOf(),
  /** 1f: chosen. */
  chosen: () => viewOf({ chosen: 'home-mac' }),
  /** 1e: Automatic places nothing yet; Home Mac can run it. */
  choose: () => viewOf({ placedOn: null, automaticOn: null }),
  /** 1g: no machine has macOS. */
  none: () => viewOf({ hosts: [cloudBox, homePc], formerLeader: null, placedOn: null, automaticOn: null }),
  /** 2d: chosen, and Home Mac does not answer. */
  away: () => viewOf({ chosen: 'home-mac', liveThere: false, reportStands: false }),
  /** The hold: its sign-in changed on Home Mac, where it was picked. */
  hold: () => viewOf({ chosen: 'home-mac', heldBy: 'home-mac' }),
  /** After "Sign in here": the pick is cleared, and Automatic keeps it on Home Mac (it needs macOS). */
  signedIn: () => viewOf(),
  /** 1d: IMAP Mail, which cannot be placed in this version. */
  imap: () => viewOf({ plugin: { id: 'mail-imap', name: 'IMAP Mail', requires: [], hasBackend: true, hasJobs: false }, refusal: 'Its writes to your accounts cannot run on another machine yet', placedOn: null, automaticOn: null }),
} satisfies Record<string, () => RunsOnView>

/** The route's answer for Calendar (backend-placement.ts signedInHereWords with `stays`). */
const SIGNED_IN_WORDS = 'Calendar may run here again with this machine\'s own sign-in, but it needs what this machine lacks, so it keeps running on Home Mac (automatic) and runs here only while Home Mac does not. Nothing was copied.'

const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

/** Only this window reads the experiment as given; the server's own switch is never written. */
async function experiment(page: Page, on: boolean): Promise<void> {
  await page.route((url) => url.pathname === '/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    const body = await response.json() as { config?: { experimental?: Record<string, boolean> } }
    body.config = { ...body.config, experimental: { ...(body.config?.experimental ?? {}), plugin_backend_on_host: on } }
    await route.fulfill({ response, json: body })
  })
}

/** The row's answers for one plugin: `state.view` is what the next read gets; picks are recorded. */
async function fakeRunsOn(page: Page, pluginId: string, first: RunsOnView) {
  const state = { view: first, puts: [] as string[], signIns: 0, onPut: null as null | ((runOn: string) => { view: RunsOnView; backend?: string }) }
  await page.route(`**/api/plugin-runtime/${pluginId}/runs-on`, (route) => json(route, state.view))
  await page.route(`**/api/plugin-runtime/${pluginId}/jobs/run-on`, async (route) => {
    const { runOn } = route.request().postDataJSON() as { runOn: string }
    state.puts.push(runOn)
    const next = state.onPut?.(runOn)
    if (next) state.view = next.view
    await json(route, { pluginId, runOn: runOn || '__local__', ...(next?.backend ? { backend: next.backend } : {}) })
  })
  await page.route(`**/api/plugin-runtime/${pluginId}/backend/sign-in-here`, async (route) => {
    state.signIns += 1
    state.view = STATES.signedIn()
    await json(route, { pluginId, runOn: '__local__', backend: SIGNED_IN_WORDS })
  })
  return state
}

/** Every write to the calendar's events: none may leave while its machine is away. */
function calendarWrites(page: Page): string[] {
  const writes: string[] = []
  page.on('request', (r) => { if (r.method() !== 'GET' && /\/api\/calendar\/events/.test(r.url())) writes.push(`${r.method()} ${r.url()}`) })
  return writes
}

async function openApps(page: Page): Promise<void> {
  await page.goto('/')
  await expect(page.getByTestId('sidebar-core-app-apps')).toBeVisible({ timeout: 60_000 })
  await page.waitForLoadState('networkidle')
  // A click while the app still mounts can be lost: click again until the page is there.
  await expect(async () => {
    await page.getByTestId('sidebar-core-app-apps').click()
    await expect(page.getByTestId('apps-page')).toBeVisible({ timeout: 10_000 })
  }).toPass({ timeout: 60_000 })
}

/** Back to Apps and into the plugin's page again: a fresh read of its row. */
async function reopen(page: Page, pluginId: string): Promise<void> {
  await page.getByTestId('plugin-detail-back').click()
  await expect(page.getByTestId('apps-page')).toBeVisible()
  await openPluginDetail(page, pluginId)
}

/** The "Runs on" rows on the plugin's page (the menu's heading lives in a portal, outside it). */
const runsOnRows = (page: Page) => page.getByTestId('plugin-detail').locator('.settings-row-label', { hasText: /^Runs on$/ })

/** One picture at the design's size and one at 1280, cropped to `what`. */
async function shot(page: Page, what: Locator, name: string): Promise<void> {
  await what.scrollIntoViewIfNeeded()
  await what.screenshot({ path: path.join(SHOTS, `${name}-1512.png`) })
  await page.setViewportSize({ width: 1280, height: 800 })
  await what.scrollIntoViewIfNeeded()
  await what.screenshot({ path: path.join(SHOTS, `${name}-1280.png`) })
  await page.setViewportSize({ width: 1512, height: 920 })
}

/** Tab from the Machine group's heading to the key, as a person does. */
async function tabToKey(page: Page, key: Locator): Promise<void> {
  await page.getByTestId('plugin-machine-calendar').getByText('Machine', { exact: true }).click()
  for (let i = 0; i < 4 && !(await key.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab')
  await expect(key).toBeFocused()
}

test('the Runs on row: Automatic, the menu by keyboard, a pick, and every state it can be in', async ({ page }) => {
  await experiment(page, true)
  const fake = await fakeRunsOn(page, 'calendar', STATES.automatic())
  fake.onPut = (runOn) => runOn === 'home-mac'
    ? { view: STATES.chosen(), backend: 'Calendar moves to Home Mac once that machine says it runs it. Its sign-in renews there as usual.' }
    : { view: STATES.automatic() }
  await openApps(page)
  await openPluginDetail(page, 'calendar')

  // 1b: one row, in a group named Machine, naming the machine and why.
  const group = page.getByTestId('plugin-machine-calendar')
  const row = page.getByTestId('plugin-runs-on-calendar')
  const key = page.getByTestId('plugin-runs-on-key-calendar')
  await expect(group).toBeVisible({ timeout: 30_000 })
  await expect(runsOnRows(page)).toHaveCount(1)
  await expect(key).toHaveText('Home Mac (automatic)')
  await expect(page.getByTestId('plugin-runs-on-help-calendar')).toHaveText('Needs macOS, which cloud-box lacks. Runs on Home Mac, where Walnut ran before it moved.')
  await expect(row).toHaveAttribute('data-state-of', 'automatic')
  await expect(row).not.toHaveAttribute('data-state', 'warning')
  await shot(page, group, '1b-automatic')

  // 1c: Tab to the key, Enter opens the menu on the current choice.
  await tabToKey(page, key)
  await page.keyboard.press('Enter')
  const menu = page.getByTestId('plugin-runs-on-key-calendar-menu')
  await expect(menu).toBeVisible()
  await expect(key).toHaveAttribute('aria-expanded', 'true')
  const automatic = page.getByTestId('plugin-runs-on-key-calendar-option-automatic')
  const mac = page.getByTestId('plugin-runs-on-key-calendar-option-home-mac')
  const pc = page.getByTestId('plugin-runs-on-key-calendar-option-home-pc')
  await expect(automatic).toBeFocused()
  await expect(automatic).toHaveAttribute('aria-selected', 'true')
  await expect(automatic).toContainText('In use: Home Mac, because cloud-box lacks macOS')
  await expect(mac).toContainText('macOS. Keeps Calendar here if Walnut moves')
  await expect(pc).toHaveAttribute('aria-disabled', 'true')
  await expect(pc).toContainText('Windows: needs macOS')
  // No check marks: the picked row is told by its name's colour and weight alone.
  await expect(menu.locator('svg.check, [data-check], .wn-check')).toHaveCount(0)
  await expect(pc.locator('.host-status-dot, [class*="status-dot"]')).toHaveCount(0)
  await shot(page, page.locator('body'), '1c-menu-page')
  await menu.screenshot({ path: path.join(SHOTS, '1c-menu-1512.png') })

  // The arrows reach the greyed row so its reason is read; Enter there does nothing.
  await page.keyboard.press('ArrowDown')
  await expect(mac).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(pc).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(menu).toBeVisible()
  expect(fake.puts).toEqual([])
  await page.keyboard.press('ArrowDown')
  await expect(automatic).toBeFocused()
  await page.keyboard.press('End')
  await expect(pc).toBeFocused()
  await page.keyboard.press('Home')
  await expect(automatic).toBeFocused()
  // Escape closes it and gives the focus back to the key.
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(key).toBeFocused()
  await expect(key).toHaveAttribute('aria-expanded', 'false')

  // 1f: Enter, Down, Enter picks Home Mac; the row says so and shows what the server said.
  await page.keyboard.press('Enter')
  await expect(automatic).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(menu).toHaveCount(0)
  await expect.poll(() => fake.puts).toEqual(['home-mac'])
  await expect(key).toHaveText('Home Mac')
  await expect(page.getByTestId('plugin-runs-on-help-calendar')).toHaveText('Runs on Home Mac, as you chose. It stays there if Walnut moves.')
  await expect(page.getByTestId('plugin-runs-on-said-calendar')).toContainText('Calendar moves to Home Mac once that machine says it runs it.')
  await shot(page, group, '1f-chosen')

  // The mouse: open, back to Automatic.
  await key.click()
  await expect(mac).toHaveAttribute('aria-selected', 'true')
  await expect(automatic).toContainText('Uses Home Mac, because cloud-box lacks macOS')
  await automatic.click()
  await expect.poll(() => fake.puts).toEqual(['home-mac', ''])
  await expect(key).toHaveText('Home Mac (automatic)')

  // 1e: nothing places it yet: the warning tone, and the key asks for a choice.
  fake.view = STATES.choose()
  await reopen(page, 'calendar')
  await expect(key).toHaveText('Choose a machine')
  await expect(row).toHaveAttribute('data-state', 'warning')
  await expect(page.getByTestId('plugin-runs-on-help-calendar')).toHaveText('Needs macOS, which cloud-box lacks. Only Home Mac has it: choose it to run there.')
  await expect(runsOnRows(page)).toHaveCount(1)
  await shot(page, group, '1e-choose')

  // 1g: no machine has macOS: the key rests, and neither a click nor Enter opens it.
  fake.view = STATES.none()
  await reopen(page, 'calendar')
  await expect(key).toHaveText('Choose a machine')
  await expect(key).toHaveAttribute('aria-disabled', 'true')
  await expect(page.getByTestId('plugin-runs-on-help-calendar')).toHaveText('Needs macOS, and no machine Walnut knows has it. Add a Mac in Settings > Remote Hosts.')
  // A resting key: a click (the pointer's, so no wait for it to be enabled) opens nothing.
  await key.click({ force: true })
  await expect(menu).toHaveCount(0)
  await tabToKey(page, key)
  await page.keyboard.press('Enter')
  await expect(menu).toHaveCount(0)
  await shot(page, group, '1g-none')
})

test('Home Mac away: the row says so once, and the Calendar page rests what needs it and says why', async ({ page }) => {
  await experiment(page, true)
  await fakeRunsOn(page, 'calendar', STATES.away())
  const writes = calendarWrites(page)
  await openApps(page)
  await openPluginDetail(page, 'calendar')

  // 2d: the plugin's page.
  const group = page.getByTestId('plugin-machine-calendar')
  await expect(page.getByTestId('plugin-runs-on-help-calendar')).toHaveText('Home Mac is not answering.', { timeout: 30_000 })
  await expect(page.getByTestId('plugin-runs-on-calendar')).toHaveAttribute('data-away', 'true')
  await shot(page, group, '2d-away-row')
  // Refresh now needs Home Mac: it rests, Tab reaches it, and its reason shows on focus.
  const refresh = page.getByTestId('calendar-refresh-now')
  await refresh.scrollIntoViewIfNeeded()
  await expect(refresh).toHaveAttribute('aria-disabled', 'true')
  await refresh.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(refresh).toBeFocused()
  await expect(page.getByTestId('hover-tip')).toHaveText('Needs Home Mac, which is not answering')
  await refresh.click({ force: true })
  await shot(page, page.getByTestId('plugin-core-sections-calendar'), '2d-away-accounts')

  // 2b: the Calendar page: the status on the toolbar, one sentence with a dot.
  await page.click('a[href="/calendar"]')
  await expect(page.locator('.cal-toolbar')).toBeVisible({ timeout: 30_000 })
  const status = page.getByTestId('cal-away-status')
  await expect(status).toContainText(/^Home Mac is not answering\. Events as of .+\.$/)
  await shot(page, page.locator('.cal-toolbar'), '2b-toolbar')
  // Narrower, the toolbar has no room beside the title: the status takes its own line under it,
  // whole, and comes back beside the title when the room is back (design 2b at 900 and 390 px).
  await page.setViewportSize({ width: 900, height: 800 })
  const line = page.getByTestId('cal-toolbar-status-line')
  await expect(line.getByTestId('cal-away-status')).toBeVisible()
  await expect(line).toContainText('Home Mac is not answering.')
  await page.locator('.cal-page').screenshot({ path: path.join(SHOTS, '2b-toolbar-900.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByTestId('cal-away-status')).toBeVisible()
  const box = (await page.getByTestId('cal-away-status').boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(390)
  await page.screenshot({ path: path.join(SHOTS, '2b-toolbar-390.png') })
  await page.setViewportSize({ width: 1512, height: 920 })
  await expect(line).toHaveCount(0)
  await status.hover()
  await expect(page.getByTestId('hover-tip')).toContainText('Adding, moving and deleting events wait until it answers; hiding events still works.')

  // The event popover: what was read shows, Save and Delete rest and say why on hover and focus.
  const chip = page.locator('.cal-day-col .cal-chip[data-item-id="event:ev-e2e-brief"]').first()
  await chip.scrollIntoViewIfNeeded()
  await chip.click()
  const popover = page.getByTestId('cal-item-popover')
  await expect(popover).toBeVisible()
  await expect(popover.getByTestId('cal-item-away')).toHaveText('Home Mac is not answering.')
  const del = popover.getByTestId('cal-item-delete')
  await expect(del).toHaveAttribute('aria-disabled', 'true')
  await del.hover()
  await expect(page.getByTestId('hover-tip')).toHaveText('Needs Home Mac, which is not answering')
  await del.click({ force: true })
  await expect(popover).toBeVisible()
  await popover.screenshot({ path: path.join(SHOTS, '2b-popover-1512.png') })
  await page.keyboard.press('Escape')
  await expect(popover).toHaveCount(0)

  // The right-click menu: Delete event and New event rest; Hide still works.
  await chip.click({ button: 'right' })
  const ctx = page.getByTestId('cal-ctx-menu')
  await expect(ctx).toBeVisible()
  await expect(ctx.getByTestId('cal-ctx-delete-event')).toHaveAttribute('aria-disabled', 'true')
  await expect(ctx.getByRole('menuitem', { name: /^Hide/ }).first()).not.toHaveAttribute('aria-disabled', 'true')
  await ctx.getByTestId('cal-ctx-delete-event').click({ force: true })
  await expect(ctx).toBeVisible()
  await ctx.screenshot({ path: path.join(SHOTS, '2b-context-menu-1512.png') })
  await page.keyboard.press('Escape')

  // No write reached the calendar.
  expect(writes).toEqual([])
})

test('the hold: Sign in here, its hover and focus say what happens, and the answer shows as the page notices do', async ({ page }) => {
  await experiment(page, true)
  const fake = await fakeRunsOn(page, 'calendar', STATES.hold())
  await openApps(page)
  await openPluginDetail(page, 'calendar')
  const group = page.getByTestId('plugin-machine-calendar')
  const signIn = page.getByTestId('plugin-runs-on-sign-in-calendar')
  await expect(signIn).toHaveText('Sign in here', { timeout: 30_000 })
  // Calendar needs macOS, which cloud-box lacks: signed in here again it still runs on Home Mac, and
  // the line and the key's hover say so (a plugin that would come back here: runs-on-view.test.ts).
  await expect(page.getByTestId('plugin-runs-on-help-calendar')).toHaveText('Its sign-in changed on Home Mac, so it runs only there.')
  await expect(page.getByTestId('plugin-runs-on-calendar')).toHaveAttribute('data-state', 'warning')
  await signIn.hover()
  await expect(page.getByTestId('hover-tip')).toHaveText(/^Lets Calendar use this machine's own sign-in, .* it keeps running on Home Mac, which has macOS, .* Nothing is copied\.$/)
  // Automatic keeps it on Home Mac, so it stays offered.
  await page.getByTestId('plugin-runs-on-key-calendar').click()
  const automatic = page.getByTestId('plugin-runs-on-key-calendar-option-automatic')
  await expect(automatic).not.toHaveAttribute('aria-disabled', 'true')
  await expect(automatic).toContainText('Uses Home Mac, because cloud-box lacks macOS')
  await page.keyboard.press('Escape')
  await shot(page, group, '1h-hold')
  // By keyboard: Tab reaches it first, Enter signs in.
  await group.getByText('Machine', { exact: true }).click()
  await page.keyboard.press('Tab')
  await expect(signIn).toBeFocused()
  await expect(page.getByTestId('hover-tip')).toHaveText(/Nothing is copied\.$/)
  await page.keyboard.press('Enter')
  await expect.poll(() => fake.signIns).toBe(1)
  await expect(page.getByTestId('plugin-runs-on-said-calendar')).toHaveText(SIGNED_IN_WORDS)
  await expect(signIn).toHaveCount(0)
  await expect(page.getByTestId('plugin-runs-on-key-calendar')).toHaveText('Home Mac (automatic)')
  await shot(page, group, '1h-signed-in')
})

test('IMAP Mail cannot be placed: the other machines are greyed with that reason', async ({ page }) => {
  await experiment(page, true)
  await fakeRunsOn(page, 'mail-imap', STATES.imap())
  await openApps(page)
  await openPluginDetail(page, 'mail')
  await page.getByTestId('plugin-part-open-mail-imap').click()
  await expect(page.getByTestId('plugin-detail')).toHaveAttribute('data-plugin-id', 'mail-imap', { timeout: 30_000 })
  const key = page.getByTestId('plugin-runs-on-key-mail-imap')
  await expect(key).toHaveText('cloud-box (automatic)', { timeout: 30_000 })
  await expect(page.getByTestId('plugin-runs-on-help-mail-imap')).toHaveText('Runs where Walnut runs, now cloud-box, and moves with it.')
  await key.click()
  for (const host of ['home-mac', 'home-pc']) {
    const option = page.getByTestId(`plugin-runs-on-key-mail-imap-option-${host}`)
    await expect(option).toHaveAttribute('aria-disabled', 'true')
    await expect(option).toContainText('IMAP Mail runs only where Walnut runs in this version')
  }
  await page.getByTestId('plugin-runs-on-key-mail-imap-menu').screenshot({ path: path.join(SHOTS, '1d-imap-menu-1512.png') })
  await page.keyboard.press('Escape')
  await shot(page, page.getByTestId('plugin-machine-mail-imap'), '1d-imap')
})

test('with the experiment off the page is as today: the jobs keep their own row, and on it is the one row', async ({ page }) => {
  // A plugin with a job: the jobs' row of today shows its machine select.
  await page.route('**/api/plugin-runtime/calendar/jobs', (route) => json(route, {
    pluginId: 'calendar', declared: [{ name: 'sync', kind: 'long-running' }], runOn: '__local__', runOnLabel: 'cloud-box',
    placement: { state: 'pending', message: 'waiting for the host' }, jobs: [], live: true, elsewhere: [],
    hosts: [{ key: '__local__', label: 'cloud-box', connected: true, supported: true }, { key: 'home-mac', label: 'Home Mac', connected: true, supported: true }],
  }))
  await fakeRunsOn(page, 'calendar', STATES.automatic())
  await experiment(page, false)
  await openApps(page)
  await openPluginDetail(page, 'calendar')
  await expect(page.getByTestId('plugin-jobs-run-on-calendar')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('plugin-machine-calendar')).toHaveCount(0)
  await expect(runsOnRows(page)).toHaveCount(1)
  await shot(page, page.getByTestId('plugin-jobs-calendar'), 'off-jobs-row')

  // On: the Machine group's row is the one, and the jobs' row steps aside (its line joins it).
  await page.unroute((url) => url.pathname === '/api/config')
  await experiment(page, true)
  await openApps(page)
  await openPluginDetail(page, 'calendar')
  await expect(page.getByTestId('plugin-machine-calendar')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('plugin-jobs-run-on-calendar')).toHaveCount(0)
  await expect(page.getByTestId('plugin-jobs-calendar')).toBeVisible()
  await expect(runsOnRows(page)).toHaveCount(1)
})

test('a save the server has words about: they show on the plugin page as its notices do, close, and stay on that page', async ({ page }) => {
  await experiment(page, true)
  await fakeRunsOn(page, 'calendar', STATES.chosen())
  const words = 'Calendar runs on Home Mac now, which keeps using the credential it has there: the one you saved here does not reach that machine.'
  // Answered here, so nothing is written to the fixture's config.
  await page.route((url) => url.pathname === '/api/config', async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    await json(route, { ok: true, notices: [words] })
  })
  await openApps(page)
  await openPluginDetail(page, 'calendar')
  const save = page.getByTestId('plugin-config-save-calendar')
  await save.scrollIntoViewIfNeeded()
  await save.click()
  const notice = page.getByTestId('plugin-save-notice')
  await expect(notice).toHaveText(words)
  await shot(page, page.locator('.settings-notice', { has: notice }), 'save-notice')
  await page.locator('.settings-notice', { has: notice }).getByRole('button', { name: 'Hide this notice' }).click()
  await expect(notice).toHaveCount(0)
  // Saved again, then another plugin's page: the words were about Calendar and stay with it.
  await save.click()
  await expect(notice).toHaveText(words)
  await page.getByTestId('plugin-detail-back').click()
  await openPluginDetail(page, 'mail')
  await expect(page.getByTestId('plugin-save-notice')).toHaveCount(0)
})
