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

const SHOTS = process.env.WALNUT_SHOTS_DIR ?? path.join(process.env.WALNUT_TASK_DIR ?? 'test-results', 'runson', 'shots-r4')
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
  fellBackCode: () => viewOf({ chosen: 'home-pc', placedOn: 'home-pc', formerLeader: null, placedOwn: true, reportStands: true, fellBack: { host: 'home-pc', kind: 'code', why: 'Its code is not on home-pc' } }),
  /** 3: picked on home-pc, whose replica could not load it. */
  fellBackLoad: () => viewOf({ chosen: 'home-pc', placedOn: 'home-pc', formerLeader: null, placedOwn: true, reportStands: true, fellBack: { host: 'home-pc', kind: 'load', why: 'home-pc could not load it: the manifest is not valid', detail: 'the manifest is not valid' } }),
  /** 3: picked on home-pc, whose replica could not load it, and which is offline now: the key says when to try. */
  fellBackLoadOffline: () => viewOf({ hosts: [cloudBox, homeMac, { ...homePc, connected: false }], chosen: 'home-pc', placedOn: 'home-pc', formerLeader: null, placedOwn: true, reportStands: false, fellBack: { host: 'home-pc', kind: 'load', why: 'home-pc could not load it: the manifest is not valid', detail: 'the manifest is not valid' } }),
  /** 4: a try again was taken: the row says so until a state is confirmed. */
  tryingStopping: () => viewOf({ chosen: 'home-pc', placedOn: 'home-pc', formerLeader: null, placedOwn: true, reportStands: true, runsHereNow: false, tryingAgain: true, handover: { stage: 'stopping-here', waitingOn: [], silent: false } }),
  tryingStarting: () => viewOf({ chosen: 'home-pc', placedOn: 'home-pc', formerLeader: null, placedOwn: true, reportStands: true, runsHereNow: false, tryingAgain: true }),
  /** 4: the machine's Walnut is too old to run it: it stays stopped. */
  tooOld: () => viewOf({ chosen: 'home-pc', placedOn: 'home-pc', formerLeader: null, placedOwn: true, reportStands: true, runsHereNow: false, tooOld: true }),
  /** 3: picked on home-pc, which stopped answering for the lease. */
  fellBackLease: () => viewOf({ chosen: 'home-pc', placedOn: 'home-pc', formerLeader: null, placedOwn: true, reportStands: false, fellBack: { host: 'home-pc', kind: 'silent', why: 'home-pc did not answer for 2 minutes' } }),
  /** 4: picked on home-pc; it stops here first, then waits for the machine it ran on to confirm, then starts there. */
  stopping: () => viewOf({ chosen: 'home-pc', placedOn: 'home-pc', formerLeader: null, placedOwn: true, reportStands: true, runsHereNow: false, handover: { stage: 'stopping-here', waitingOn: [], silent: false } }),
  confirming: () => viewOf({ chosen: 'home-pc', placedOn: 'home-pc', formerLeader: null, placedOwn: true, reportStands: true, runsHereNow: false, handover: { stage: 'confirming', waitingOn: ['Home Mac'], silent: false } }),
  confirmingSilent: () => viewOf({ chosen: 'home-pc', placedOn: 'home-pc', formerLeader: null, placedOwn: true, reportStands: true, runsHereNow: false, handover: { stage: 'confirming', waitingOn: ['Home Mac'], silent: true } }),
  starting: () => viewOf({ chosen: 'home-pc', placedOn: 'home-pc', formerLeader: null, placedOwn: true, reportStands: true, runsHereNow: false }),
  /** 5: IMAP Mail picked on a machine that never led. */
  imapOwn: () => viewOf({ chosen: 'home-pc', placedOn: 'home-pc', formerLeader: null, placedOwn: true, reportStands: true, liveThere: true, runsHereNow: false }),
  /** 5: Calendar on a machine that never led. */
  calendarOwn: () => viewOf({ plugin: calendar, strict: false, hosts: [cloudBox, homeMac, homePc], chosen: 'home-mac', formerLeader: null, placedOn: 'home-mac', placedOwn: true, reportStands: true, liveThere: true, runsHereNow: false }),
  /** 9: Calendar on Home Mac and IMAP Mail here: IMAP-account calendars cannot be read meanwhile. */
  calendarApart: () => viewOf({ plugin: calendar, strict: false, hosts: [cloudBox, homeMac, homePc], chosen: 'home-mac', formerLeader: 'home-mac', placedOn: 'home-mac', reportStands: true, liveThere: true, runsHereNow: false, mailCalendarApart: true }),
  imapApart: () => viewOf({ strict: false, hosts: [cloudBox, homeMac, homePc], chosen: null, placedOn: null, runsHereNow: true, mailCalendarApart: true }),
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

test('3 it could not be run there, so it runs here: the row says what it does now, the key tries again, the reason is in Details', async ({ page }) => {
  await experiment(page, true)
  const fake = await fakeRunsOn(page, 'mail-imap', STATES.fellBackCode())
  // The key re-runs the handover; the receipt is the server's for a retry whose machine has not answered yet.
  const again = placementReceipt('IMAP Mail', 'home-pc', { now: 'away', runsHere: true, own: true, strict: true, again: true })
  fake.onPut = () => ({ backend: again.words, backendMore: again.more })
  await openImap(page)
  const group = page.getByTestId('plugin-machine-mail-imap')
  const help = page.getByTestId('plugin-runs-on-help-mail-imap')
  // Its code is not on that machine: no retry key (trying again cannot help), the way out is in the line.
  await expect(help).toHaveText('Runs here on cloud-box: its code is not on home-pc. Install it there, or choose another machine.')
  await expect(page.getByTestId('plugin-runs-on-more-mail-imap')).toHaveCount(0)
  await expect(page.getByTestId('plugin-runs-on-try-again-mail-imap')).toHaveCount(0)
  await shots(page, () => group, '3-runs-here-code-missing')
  // "Install it there" is a link to the steps for installing a plugin in Walnut on that machine.
  const install = page.getByTestId('plugin-runs-on-help-link')
  await expect(install).toHaveText('Install it there')
  await expect(install).toHaveAttribute('href', /plugin-on-another-machine\.md#install-it-on-that-machine$/)
  fake.view = STATES.fellBackLoadOffline()
  fake.onPut = () => ({ status: 400, error: "home-pc is offline. Try again when it's back." })
  await openImap(page)
  await expect(help).toHaveText('Runs here on cloud-box: home-pc could not load it.')
  await page.getByTestId('plugin-runs-on-try-again-mail-imap').click()
  await expect(group).toContainText("home-pc is offline. Try again when it's back.")
  await shots(page, () => group, '3-try-again-offline')
  fake.onPut = () => ({ backend: again.words, backendMore: again.more })
  fake.view = STATES.fellBackLoad()
  await openImap(page)
  await expect(help).toHaveText('Runs here on cloud-box: home-pc could not load it.')
  await expect(page.getByTestId('plugin-runs-on-try-again-mail-imap')).toHaveText('Try home-pc again')
  await page.getByTestId('plugin-runs-on-more-mail-imap').click()
  await expect(page.getByTestId('plugin-runs-on-details-mail-imap')).toContainText('home-pc said: the manifest is not valid.')
  await shots(page, () => group, '3-runs-here-could-not-load')
  fake.view = STATES.fellBackLease()
  await openImap(page)
  await expect(help).toHaveText('Runs here on cloud-box: home-pc did not answer for 2 minutes.')
  await shots(page, () => group, '3-runs-here-lease', false)
  // The receipt of the key, from the fallback state itself: the same pick again, said as a retry.
  await page.getByTestId('plugin-runs-on-try-again-mail-imap').click()
  // (the first was the offline try above)
  await expect.poll(() => fake.puts).toEqual(['home-pc', 'home-pc'])
  await expect(page.getByTestId('plugin-runs-on-said-mail-imap')).toHaveText(again.words)
  await expect(page.getByTestId('plugin-runs-on-said-mail-imap')).toContainText('Trying home-pc again.')
  await page.mouse.move(0, 0)
  await shots(page, () => group, '3-try-again-receipt')
})

test('4 the row says which stage the handover is at, and that nothing is asked of the person', async ({ page }) => {
  await experiment(page, true)
  const fake = await fakeRunsOn(page, 'mail-imap', STATES.stopping())
  await openImap(page)
  const help = page.getByTestId('plugin-runs-on-help-mail-imap')
  await expect(help).toHaveText('Stopping here first. It starts on home-pc next: nothing to do.')
  await shots(page, () => page.getByTestId('plugin-machine-mail-imap'), '4-row-stopping-here')
  fake.view = STATES.confirming()
  await openImap(page)
  await expect(help).toHaveText('Waiting for Home Mac to confirm it stopped. It starts on home-pc next: nothing to do.')
  await expect(help).not.toContainText('2 minutes')
  await shots(page, () => page.getByTestId('plugin-machine-mail-imap'), '4-row-waiting-for-the-machine')
  fake.view = STATES.confirmingSilent()
  await openImap(page)
  await expect(help).toContainText('If Home Mac stays silent for about 2 minutes, it counts as stopped.')
  await shots(page, () => page.getByTestId('plugin-machine-mail-imap'), '4-row-waiting-silent')
  fake.view = STATES.starting()
  await openImap(page)
  await expect(help).toHaveText('Starting on home-pc.')
  await shots(page, () => page.getByTestId('plugin-machine-mail-imap'), '4-row-starting')
  fake.view = STATES.tryingStopping()
  await openImap(page)
  await expect(help).toHaveText('Trying home-pc again. Stopping here first. It starts on home-pc next: nothing to do.')
  await shots(page, () => page.getByTestId('plugin-machine-mail-imap'), '4-row-trying-again')
  fake.view = STATES.tryingStarting()
  await openImap(page)
  await expect(help).toHaveText('Trying home-pc again. Starting on home-pc.')
  fake.view = STATES.tooOld()
  await openImap(page)
  await expect(help).toHaveText('Stopped: Walnut on home-pc is too old to run it. Update Walnut there, or choose another machine.')
  await expect(help).not.toContainText('Starting')
  await shots(page, () => page.getByTestId('plugin-machine-mail-imap'), '4-row-too-old')
})

test('5 on a machine that never led, the row says whose sign-in, and the Accounts area or the Mail app line says the step, once', async ({ page }) => {
  await experiment(page, true)
  await fakeRunsOn(page, 'calendar', STATES.calendarOwn())
  await fakeRunsOn(page, 'mail-imap', STATES.imapOwn())
  await openApps(page)
  await openPluginDetail(page, 'calendar')
  await expect(page.getByTestId('plugin-runs-on-help-calendar')).toContainText("Uses Home Mac's own sign-in.")
  await expect(page.getByTestId('plugin-runs-on-help-calendar')).not.toContainText('System Settings')
  await expect(page.getByTestId('calendar-enabled-row')).toContainText('On Home Mac, open System Settings > Internet Accounts, select or add your account, then turn on Calendars.')
  await shots(page, () => page.getByTestId('plugin-machine-calendar'), '5-calendar-row-own-sign-in')
  await shots(page, () => page.getByTestId('plugin-core-sections-calendar'), '5-calendar-accounts-the-step')
  await page.getByTestId('plugin-detail-back').click()
  await openPluginDetail(page, 'mail')
  await page.getByTestId('plugin-part-open-mail-imap').click()
  const help = page.getByTestId('plugin-runs-on-help-mail-imap')
  await expect(help).toContainText('In Walnut, open Mail and choose Add account. Walnut saves the sign-in only on home-pc.')
  // A built-in plugin never says it stops on one machine before it starts on the other.
  await expect(help).not.toContainText('before it starts')
  await shots(page, () => page.getByTestId('plugin-machine-mail-imap'), '5-imap-row-mail-app')
  await shots(page, () => page.getByTestId('plugin-detail'), '5-imap-page', false)
  // The phone page down to the Version section, not cut off: the viewport is as tall as the page.
  await size(page, { width: 390, height: 3200 })
  const detail = page.getByTestId('plugin-detail')
  const version = page.getByTestId('plugin-version-mail-imap')
  await version.scrollIntoViewIfNeeded()
  await expect(version).toBeVisible()
  const [d, v] = [(await detail.boundingBox())!, (await version.boundingBox())!]
  expect(v.y + v.height, 'the Version section is inside the shot').toBeLessThanOrEqual(d.y + d.height + 0.5)
  await detail.screenshot({ path: path.join(SHOTS, '5-imap-page-phone-full-390.png') })
  await size(page, DESKTOP)
})

test('5b on a phone the Details key is the shared 44 px touch key', async ({ page }) => {
  await experiment(page, true)
  await fakeRunsOn(page, 'mail-imap', STATES.fellBackLoad())
  await openImap(page)
  await size(page, PHONE)
  const more = page.getByTestId('plugin-runs-on-more-mail-imap')
  await more.scrollIntoViewIfNeeded()
  const box = (await more.boundingBox())!
  expect(box.height).toBeGreaterThanOrEqual(44)
  expect(box.width).toBeGreaterThanOrEqual(44)
  // It stands after the sentence, on its own line, on a phone.
  const sentence = (await page.getByTestId('plugin-runs-on-help-mail-imap').boundingBox())!
  expect(box.y).toBeGreaterThanOrEqual(sentence.y + sentence.height - 1)
  await more.click()
  await shots(page, () => page.getByTestId('plugin-machine-mail-imap'), '5b-details-open-phone', true)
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

test('9 Calendar and IMAP Mail on different machines: both rows say IMAP-account calendars cannot be read meanwhile', async ({ page }) => {
  await experiment(page, true)
  await fakeRunsOn(page, 'calendar', STATES.calendarApart())
  await fakeRunsOn(page, 'mail-imap', STATES.imapApart())
  const sentence = 'Calendar and IMAP Mail run on different machines, so calendars of IMAP accounts cannot be read meanwhile.'
  await openApps(page)
  await openPluginDetail(page, 'calendar')
  await expect(page.getByTestId('plugin-runs-on-help-calendar')).toContainText(sentence)
  await shots(page, () => page.getByTestId('plugin-machine-calendar'), '9-calendar-row-apart')
  await page.getByTestId('plugin-detail-back').click()
  await openPluginDetail(page, 'mail')
  await page.getByTestId('plugin-part-open-mail-imap').click()
  await expect(page.getByTestId('plugin-runs-on-help-mail-imap')).toContainText(sentence)
  await shots(page, () => page.getByTestId('plugin-machine-mail-imap'), '9-imap-row-apart')
})

test('10 before choosing a machine for Mail, its menu line says what stops there', async ({ page }) => {
  await experiment(page, true)
  await fakeRunsOn(page, 'mail-imap', viewOf({ strict: false }))
  await openImap(page)
  const key = page.getByTestId('plugin-runs-on-key-mail-imap')
  const menu = page.getByTestId('plugin-runs-on-key-mail-imap-menu')
  for (const [suffix, to] of [['1512', DESKTOP], ['390', PHONE]] as const) {
    await size(page, to)
    await key.scrollIntoViewIfNeeded()
    await key.click()
    await expect(page.getByTestId('plugin-runs-on-key-mail-imap-option-home-pc')).toContainText("Topics can't send or receive email through Mail while it runs there")
    await menu.screenshot({ path: path.join(SHOTS, `10-menu-mail-topics-${suffix}.png`) })
    await page.keyboard.press('Escape')
  }
  await size(page, DESKTOP)
})

// Review round 4 (M1): the gate a send really passes decides what the menu offers, and the words say what to do.
for (const [why, say, link] of [
  ['not-set-up', 'IMAP Mail can run on another machine once the leader switch is set up', true],
  ['waiting', 'Waiting for Walnut to reach the machines that confirm it can send, then try again.', false],
  ['trial', 'Finish moving Walnut, then try again.', false],
] as const) {
  test(`8 the send gate is shut (${why}): the machines are greyed with one short line and the note says what to do`, async ({ page }) => {
    await experiment(page, true)
    await fakeRunsOn(page, 'mail-imap', viewOf({ sendGate: why }))
    await openImap(page)
    const key = page.getByTestId('plugin-runs-on-key-mail-imap')
    const menu = page.getByTestId('plugin-runs-on-key-mail-imap-menu')
    for (const [suffix, to] of [['1512', DESKTOP], ['390', PHONE]] as const) {
      await size(page, to)
      await key.scrollIntoViewIfNeeded()
      await key.click()
      const option = page.getByTestId('plugin-runs-on-key-mail-imap-option-home-pc')
      await expect(option).toHaveAttribute('aria-disabled', 'true')
      await expect(option).toContainText("Walnut can't prevent duplicate sends")
      await expect(menu).toContainText(say)
      const anchor = menu.getByRole('link', { name: 'How to set up the leader switch' })
      await expect(anchor).toHaveCount(link ? 1 : 0)
      if (link) await expect(anchor).toHaveAttribute('href', /leader-switch\.md#setting-it-up$/)
      await menu.screenshot({ path: path.join(SHOTS, `8-menu-gate-${why}-${suffix}.png`) })
      await page.keyboard.press('Escape')
      await expect(menu).toHaveCount(0)
    }
    await shots(page, () => page.getByTestId('plugin-machine-mail-imap'), `8-row-gate-${why}`)
  })
}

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
  // The whole pages, flag off, are compared with main's in shots-r3/flag-off-* (a crop of the page cuts it off).
  await shots(page, () => page.getByTestId('plugin-jobs-calendar'), '7-flag-off-jobs-row')
})
