/**
 * Pictures of the "Runs on" row for an installed plugin and the states the code gap and the lease add
 * (experiment `plugin_backend_on_host`), for an image review: element crops at 1512 px and, where the
 * state shows on a phone, at 390 px; light theme. Written to $WALNUT_SHOTS_DIR (else test-results).
 *
 * Fake data only. A live second machine cannot run in a test, so each answer is a page.route fixture
 * written by the server's own functions (runs-on-view.ts, backend-placement.ts words) from the facts
 * of each state. The fixture plugin is IMAP Mail with the installed-plugin facts (`strict`): the test
 * server holds no installed plugin to open, so the page is the built-in one and the row is the
 * installed plugin's. Nothing is saved: picks are answered here.
 */
import path from 'node:path'
import fs from 'node:fs'
import { test, expect, type Locator, type Page } from '@playwright/test'
import { openPluginDetail } from './apps-store-helpers'
import { experiment, json, openApps } from './plugin-runs-on-helpers'
import { runsOnView, type RunsOnHost, type RunsOnInput, type RunsOnView } from '../../../src/core/plugins/runs-on-view'
import { codeMissingRefusal, placementReceipt } from '../../../src/core/plugins/backend-placement'

test.setTimeout(180_000)
test.use({ viewport: { width: 1512, height: 920 }, colorScheme: 'light' })

const SHOTS = process.env.WALNUT_SHOTS_DIR ?? path.join(process.env.WALNUT_TASK_DIR ?? 'test-results', 'runson', 'shots-r2')
fs.mkdirSync(SHOTS, { recursive: true })

const PHONE = { width: 390, height: 844 }
const DESKTOP = { width: 1512, height: 920 }

const cloudBox: RunsOnHost = { key: '__local__', label: 'cloud-box', local: true, os: 'linux', tags: ['linux', 'cloud'], unknown: [], connected: true }
const homeMac: RunsOnHost = { key: 'home-mac', label: 'Home Mac', local: false, os: 'macos', tags: ['macos'], unknown: [], connected: true }
const studioMac: RunsOnHost = { key: 'studio-mac', label: 'Studio Mac', local: false, os: 'macos', tags: ['macos'], unknown: [], connected: true }
// "H": a machine that never led, so a plugin signs in there on its own.
const homePc: RunsOnHost = { key: 'home-pc', label: 'home-pc', local: false, os: 'windows', tags: ['windows'], unknown: [], connected: true }
const imap = { id: 'mail-imap', name: 'IMAP Mail', requires: [], hasBackend: true, hasJobs: false }
const calendar = { id: 'calendar', name: 'Calendar', requires: ['macos'], hasBackend: true, hasJobs: false }

function viewOf(over: Partial<RunsOnInput> = {}): RunsOnView {
  return runsOnView({
    plugin: imap, chosen: null, hosts: [cloudBox, homeMac, homePc], formerLeader: 'home-mac',
    experimentOn: true, movesBackend: true, refusal: null, strict: true,
    placedOn: null, automaticOn: null, liveThere: false, reportStands: false, heldBy: null, runsHereNow: true,
    ...over,
  })
}

/** The states, each from the facts the server reads for it. */
const STATES = {
  /** 1: home-pc's replica said it does not hold the plugin's code: greyed with why. */
  codeMissing: () => viewOf({ codeMissing: ['home-pc'] }),
  /** 2: home-pc had not said yet, so the pick is offered and the server refuses it. */
  unknown: () => viewOf(),
  /** 3: picked on home-pc, which holds no code for it: it runs here, and says why. */
  fellBackCode: () => viewOf({ chosen: 'home-pc', placedOn: 'home-pc', formerLeader: null, placedOwn: true, reportStands: true, fellBack: { host: 'home-pc', why: 'Its code is not on home-pc' } }),
  /** 3: picked on home-pc, whose replica could not load it. */
  fellBackLoad: () => viewOf({ chosen: 'home-pc', placedOn: 'home-pc', formerLeader: null, placedOwn: true, reportStands: true, fellBack: { host: 'home-pc', why: 'home-pc could not load it: the manifest is not valid' } }),
  /** 3: picked on home-pc, which stopped answering for the lease. */
  fellBackLease: () => viewOf({ chosen: 'home-pc', placedOn: 'home-pc', formerLeader: null, placedOwn: true, reportStands: false, fellBack: { host: 'home-pc', why: 'home-pc did not answer for 2 minutes' } }),
  /** 4: picked on home-pc; it stops here first and starts there once that is confirmed. */
  waiting: () => viewOf({ chosen: 'home-pc', placedOn: 'home-pc', formerLeader: null, placedOwn: true, reportStands: true, runsHereNow: false }),
  /** 5: IMAP Mail picked on a machine that never led. */
  imapOwn: () => viewOf({ chosen: 'home-pc', placedOn: 'home-pc', formerLeader: null, placedOwn: true, reportStands: true, liveThere: true, runsHereNow: false }),
  /** 5: Calendar on a machine that never led. */
  calendarOwn: () => viewOf({ plugin: calendar, strict: false, hosts: [cloudBox, homeMac, homePc], chosen: 'home-mac', formerLeader: null, placedOn: 'home-mac', placedOwn: true, reportStands: true, liveThere: true, runsHereNow: false }),
  /** 6: a built-in plugin, three machines: one picked, one that fits, one greyed for a missing need. */
  threeMachines: () => viewOf({ plugin: calendar, strict: false, hosts: [cloudBox, homeMac, studioMac, homePc], chosen: 'home-mac', placedOn: 'home-mac', reportStands: true, liveThere: true, runsHereNow: false }),
} satisfies Record<string, () => RunsOnView>

/** Answers the row's read, and a pick with `onPut` (default: the pick is taken and the row keeps its view). */
async function fakeRunsOn(page: Page, pluginId: string, first: RunsOnView) {
  const state = {
    view: first, puts: [] as string[],
    onPut: null as null | ((runOn: string) => { status?: number; error?: string; view?: RunsOnView; backend?: string; backendMore?: string }),
  }
  await page.route(`**/api/plugin-runtime/${pluginId}/runs-on`, (route) => json(route, state.view))
  await page.route(`**/api/plugin-runtime/${pluginId}/jobs/run-on`, async (route) => {
    const { runOn } = route.request().postDataJSON() as { runOn: string }
    state.puts.push(runOn)
    const next = state.onPut?.(runOn)
    if (next?.status && next.status >= 400) return json(route, { error: next.error, code: 'backend_placement_refused' }, next.status)
    if (next?.view) state.view = next.view
    return json(route, { pluginId, runOn: runOn || '__local__', ...(next?.backend ? { backend: next.backend, backendMore: next.backendMore } : {}) })
  })
  return state
}

async function openImap(page: Page): Promise<void> {
  await openApps(page)
  await openPluginDetail(page, 'mail')
  await page.getByTestId('plugin-part-open-mail-imap').click()
  await expect(page.getByTestId('plugin-detail')).toHaveAttribute('data-plugin-id', 'mail-imap', { timeout: 30_000 })
  await expect(page.getByTestId('plugin-runs-on-key-mail-imap')).toBeVisible({ timeout: 30_000 })
}

async function size(page: Page, to: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(to)
  await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length), { timeout: 10_000 }).toBe(0)
}

/** The element at the desktop size and, when `phone`, at 390 px; the phone one is checked to fit the screen. */
async function shots(page: Page, what: () => Locator, name: string, phone = true): Promise<void> {
  for (const [suffix, to] of [['1512', DESKTOP], ...(phone ? [['390', PHONE] as const] : [])] as const) {
    await size(page, to)
    const el = what()
    await el.scrollIntoViewIfNeeded()
    await el.screenshot({ path: path.join(SHOTS, `${name}-${suffix}.png`) })
    if (suffix === '390') {
      const box = (await el.boundingBox())!
      expect(box.x + box.width, `${name}: fits the phone's width`).toBeLessThanOrEqual(PHONE.width + 0.5)
    }
  }
  await size(page, DESKTOP)
}

test('1 the menu of an installed plugin greys a machine whose code is not there', async ({ page }) => {
  await experiment(page, true)
  await fakeRunsOn(page, 'mail-imap', STATES.codeMissing())
  await openImap(page)
  const key = page.getByTestId('plugin-runs-on-key-mail-imap')
  const menu = page.getByTestId('plugin-runs-on-key-mail-imap-menu')
  for (const [suffix, to] of [['1512', DESKTOP], ['390', PHONE]] as const) {
    await size(page, to)
    await key.scrollIntoViewIfNeeded()
    await key.click()
    const option = page.getByTestId('plugin-runs-on-key-mail-imap-option-home-pc')
    await expect(option).toHaveAttribute('aria-disabled', 'true')
    await expect(option).toContainText('Its code is not on home-pc')
    await expect(page.getByTestId('plugin-runs-on-key-mail-imap-option-home-mac')).not.toHaveAttribute('aria-disabled', 'true')
    await menu.screenshot({ path: path.join(SHOTS, `1-menu-code-missing-${suffix}.png`) })
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
  }
  await size(page, DESKTOP)
})

test('2 a pick the server refuses because the code is not there: the receipt says so and nothing changes', async ({ page }) => {
  await experiment(page, true)
  const fake = await fakeRunsOn(page, 'mail-imap', STATES.unknown())
  const refusal = codeMissingRefusal('IMAP Mail', 'home-pc')
  fake.onPut = () => ({ status: 400, error: refusal })
  await openImap(page)
  const key = page.getByTestId('plugin-runs-on-key-mail-imap')
  await key.click()
  await page.getByTestId('plugin-runs-on-key-mail-imap-option-home-pc').click()
  await expect.poll(() => fake.puts).toEqual(['home-pc'])
  const group = page.getByTestId('plugin-machine-mail-imap')
  await expect(group).toContainText('Its code is not on home-pc')
  await expect(group).toContainText('Nothing was copied, and nothing was stopped.')
  // Nothing moved: the row still says where it runs.
  await expect(key).toHaveText('cloud-box (automatic)')
  await shots(page, () => group, '2-refused-pick-receipt')
})

test('3 it could not be run there, so it runs here, and the row says why', async ({ page }) => {
  await experiment(page, true)
  const fake = await fakeRunsOn(page, 'mail-imap', STATES.fellBackCode())
  // Picking it again tries that machine once more; the receipt is the server's for a pick whose machine has not answered yet.
  const again = placementReceipt('IMAP Mail', 'home-pc', { now: 'away', runsHere: false, own: true, strict: true })
  fake.onPut = () => ({ backend: again.words, backendMore: again.more })
  await openImap(page)
  const group = page.getByTestId('plugin-machine-mail-imap')
  const help = page.getByTestId('plugin-runs-on-help-mail-imap')
  await expect(help).toHaveText('Set to run on home-pc, but it runs here: Its code is not on home-pc. Pick it again to try home-pc once more.')
  await shots(page, () => group, '3-runs-here-code-missing')
  fake.view = STATES.fellBackLoad()
  await openImap(page)
  await expect(help).toContainText('home-pc could not load it: the manifest is not valid')
  await shots(page, () => group, '3-runs-here-could-not-load')
  fake.view = STATES.fellBackLease()
  await openImap(page)
  await expect(help).toContainText('home-pc did not answer for 2 minutes')
  await shots(page, () => group, '3-runs-here-lease', false)
  // The receipt of a pick of that machine once it is placed again (the row is as before the pick; a pick of the machine
  // already picked is no change, so this one comes from the unpicked row).
  fake.view = STATES.unknown()
  await openImap(page)
  await page.getByTestId('plugin-runs-on-key-mail-imap').click()
  await page.getByTestId('plugin-runs-on-key-mail-imap-option-home-pc').click()
  await expect(page.getByTestId('plugin-runs-on-said-mail-imap')).toHaveText(again.words)
  await shots(page, () => group, '3-picked-again-receipt')
})

test('4 the row while the plugin stops here first and waits for the other machine', async ({ page }) => {
  await experiment(page, true)
  await fakeRunsOn(page, 'mail-imap', STATES.waiting())
  await openImap(page)
  const help = page.getByTestId('plugin-runs-on-help-mail-imap')
  await expect(help).toHaveText('home-pc does not run it.')
  await shots(page, () => page.getByTestId('plugin-machine-mail-imap'), '4-row-waiting-for-the-machine')
})

test('5 on a machine that never led, the row and Accounts say to sign in there', async ({ page }) => {
  await experiment(page, true)
  await fakeRunsOn(page, 'calendar', STATES.calendarOwn())
  await fakeRunsOn(page, 'mail-imap', STATES.imapOwn())
  await openApps(page)
  await openPluginDetail(page, 'calendar')
  await expect(page.getByTestId('plugin-runs-on-help-calendar')).toContainText('Sign in on Home Mac')
  await expect(page.getByTestId('calendar-enabled-row')).toContainText('Sign in on Home Mac')
  await shots(page, () => page.getByTestId('plugin-machine-calendar'), '5-calendar-row-sign-in-on-the-machine')
  await shots(page, () => page.getByTestId('plugin-core-sections-calendar'), '5-calendar-accounts-sign-in-on-the-machine')
  await page.getByTestId('plugin-detail-back').click()
  await openPluginDetail(page, 'mail')
  await page.getByTestId('plugin-part-open-mail-imap').click()
  await expect(page.getByTestId('plugin-runs-on-help-mail-imap')).toContainText('Sign in on home-pc')
  await shots(page, () => page.getByTestId('plugin-machine-mail-imap'), '5-imap-row-sign-in-on-the-machine')
  await shots(page, () => page.getByTestId('plugin-detail'), '5-imap-page-sign-in-on-the-machine')
})

test('6 the menu of a built-in plugin with three machines: one picked, one that fits, one greyed for a missing need', async ({ page }) => {
  await experiment(page, true)
  await fakeRunsOn(page, 'calendar', STATES.threeMachines())
  await openApps(page)
  await openPluginDetail(page, 'calendar')
  const key = page.getByTestId('plugin-runs-on-key-calendar')
  const menu = page.getByTestId('plugin-runs-on-key-calendar-menu')
  for (const [suffix, to] of [['1512', DESKTOP], ['390', PHONE]] as const) {
    await size(page, to)
    await key.scrollIntoViewIfNeeded()
    await key.click()
    await expect(page.getByTestId('plugin-runs-on-key-calendar-option-home-mac')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('plugin-runs-on-key-calendar-option-studio-mac')).not.toHaveAttribute('aria-disabled', 'true')
    await expect(page.getByTestId('plugin-runs-on-key-calendar-option-home-pc')).toHaveAttribute('aria-disabled', 'true')
    await menu.screenshot({ path: path.join(SHOTS, `6-menu-three-machines-${suffix}.png`) })
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
  }
  await size(page, DESKTOP)
})

test('7 the experiment off: the same plugin page as today', async ({ page }) => {
  await experiment(page, false)
  await fakeRunsOn(page, 'calendar', STATES.threeMachines())
  await page.route('**/api/plugin-runtime/calendar/jobs', (route) => json(route, {
    pluginId: 'calendar', declared: [{ name: 'sync', kind: 'long-running' }], runOn: '__local__', runOnLabel: 'cloud-box',
    placement: { state: 'pending', message: 'waiting for the host' }, jobs: [], live: true, elsewhere: [],
    hosts: [{ key: '__local__', label: 'cloud-box', connected: true, supported: true }, { key: 'home-mac', label: 'Home Mac', connected: true, supported: true }],
  }))
  await openApps(page)
  await openPluginDetail(page, 'calendar')
  await expect(page.getByTestId('plugin-jobs-run-on-calendar')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('plugin-machine-calendar')).toHaveCount(0)
  await shots(page, () => page.getByTestId('plugin-detail'), '7-flag-off-calendar-page')
  await shots(page, () => page.getByTestId('plugin-jobs-calendar'), '7-flag-off-jobs-row')
})
