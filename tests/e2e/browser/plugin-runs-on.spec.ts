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
 * Also: a read of the row that fails or an older server with no such read (the old row stays), a
 * plugin held here because it runs on another machine (it stays on, with its accounts), the
 * calendar's every write resting while its machine is away (an Undo included), the phone width with
 * its drawer, and a long machine name.
 *
 * Screenshots of each state, at 1512x920 and at 1280x800, go to $WALNUT_TASK_DIR/runson/shots.
 */
import path from 'node:path'
import fs from 'node:fs'
import { test, expect, type Locator, type Page, type Route, type WebSocketRoute } from '@playwright/test'
import { openPluginDetail } from './apps-store-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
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
    placedOn: 'home-mac', automaticOn: 'home-mac', liveThere: true, reportStands: true, heldBy: null, runsHereNow: false,
    ...over,
  })
}

/** A machine for the long lists (a menu capped by the window's height). */
const macNamed = (i: number): RunsOnHost => ({ key: `mac-${i}`, label: `Studio Mac ${i}`, local: false, os: 'macos', tags: ['macos'], unknown: [], connected: i % 2 === 0 })

const LONG_LEFT = 'The Mac mini in the back office upstairs, left desk'
const LONG_RIGHT = 'The Mac mini in the back office upstairs, right desk'

const STATES = {
  /** 1b: Automatic, placed on Home Mac, where Walnut ran before it moved. */
  automatic: () => viewOf(),
  /** 1f: chosen. */
  chosen: () => viewOf({ chosen: 'home-mac' }),
  /** 1e: Automatic places nothing yet; Home Mac can run it. */
  choose: () => viewOf({ placedOn: null, automaticOn: null }),
  /** 1g: no machine has macOS. */
  none: () => viewOf({ hosts: [cloudBox, homePc], formerLeader: null, placedOn: null, automaticOn: null }),
  /** 2d: chosen, Home Mac does not answer, and nothing runs Calendar (held here from boot). */
  away: () => viewOf({ chosen: 'home-mac', liveThere: false, reportStands: false }),
  /** 2d as it is on a real Linux leader: it keeps Calendar running meanwhile, but reads no macOS
      calendar, so it is away all the same; Walnut's own settings (hiding) still save. */
  awayHere: () => viewOf({ chosen: 'home-mac', liveThere: false, reportStands: false, runsHereNow: true }),
  /** The hold of a plugin that needs macOS: it stays on Home Mac either way (no key, only why). */
  hold: () => viewOf({ chosen: 'home-mac', heldBy: 'home-mac' }),
  /** The hold of a plugin this machine can run: the key that uses this machine's own sign-in. */
  holdHere: () => viewOf({ plugin: { ...calendar, requires: [] }, chosen: 'home-mac', heldBy: 'home-mac', automaticOn: null }),
  /** After that key: the pick is cleared, and it runs here. */
  signedIn: () => viewOf({ plugin: { ...calendar, requires: [] }, placedOn: null, automaticOn: null }),
  /** A long list: Automatic and twelve Macs. */
  many: () => viewOf({ hosts: [cloudBox, homeMac, ...Array.from({ length: 12 }, (_, i) => macNamed(i + 1)), homePc] }),
  /** Two machines whose long names differ only at their end. */
  longName: () => viewOf({ chosen: 'home-mac', hosts: [cloudBox, { ...homeMac, label: LONG_LEFT }, { ...homeMac, key: 'office-mac', label: LONG_RIGHT }, homePc] }),
  /** 1d (phase 2): IMAP Mail picked on home-pc, a machine that never led: it signs in there alone. */
  imapOwn: () => viewOf({ plugin: { id: 'mail-imap', name: 'IMAP Mail', requires: [], hasBackend: true, hasJobs: false }, chosen: 'home-pc', placedOn: 'home-pc', automaticOn: null, placedOwn: true }),
  /** Calendar on Home Mac when Walnut did not run there before: Home Mac's calendars are read with a sign-in of its own. */
  calendarOwn: () => viewOf({ chosen: 'home-mac', formerLeader: null, placedOn: 'home-mac', automaticOn: null, placedOwn: true }),
  /** A plugin the server refuses to place (a credential that stays on the leader). */
  imap: () => viewOf({ plugin: { id: 'mail-imap', name: 'IMAP Mail', requires: [], hasBackend: true, hasJobs: false }, refusal: 'Its writes to your accounts cannot run on another machine yet', placedOn: null, automaticOn: null }),
} satisfies Record<string, () => RunsOnView>

/** The route's answer to that key (backend-placement.ts signedInHereWords). */
const SIGNED_IN = { backend: 'Calendar runs here again with this machine\'s own sign-in.', backendMore: 'That sign-in is older than the one on Home Mac; if it no longer works, Calendar asks you to sign in here. Nothing was copied.' }
/** A pick's receipt (backend-placement.ts placementReceipt), Home Mac away and this machine lacking macOS. */
const PICKED = { backend: 'Saved. Calendar waits for Home Mac, which is not answering.', backendMore: 'Its sign-in renews there as usual; if its sign-in changes there (another account, a new password, or signed out), the new one is only on Home Mac, and Calendar then runs only there until you sign it in here again.' }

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
  const state = {
    view: first, puts: [] as string[], signIns: 0, reads: 0,
    /** The next reads' answer instead of the view: a status (404: an older server, 503: the deadline). */
    fail: null as number | null,
    onPut: null as null | ((runOn: string) => { view: RunsOnView; backend?: string; backendMore?: string }),
  }
  await page.route(`**/api/plugin-runtime/${pluginId}/runs-on`, (route) => {
    state.reads += 1
    return state.fail ? json(route, { error: state.fail === 503 ? 'Walnut could not read where this plugin runs in time; it tries again' : 'Not Found' }, state.fail) : json(route, state.view)
  })
  await page.route(`**/api/plugin-runtime/${pluginId}/jobs/run-on`, async (route) => {
    const { runOn } = route.request().postDataJSON() as { runOn: string }
    state.puts.push(runOn)
    const next = state.onPut?.(runOn)
    if (next) state.view = next.view
    await json(route, { pluginId, runOn: runOn || '__local__', ...(next?.backend ? { backend: next.backend, backendMore: next.backendMore } : {}) })
  })
  await page.route(`**/api/plugin-runtime/${pluginId}/backend/sign-in-here`, async (route) => {
    state.signIns += 1
    state.view = STATES.signedIn()
    await json(route, { pluginId, runOn: '__local__', ...SIGNED_IN })
  })
  return state
}

/** Every element at `points` of `what` is `what` or inside it: nothing covers it there. */
async function uncovered(what: Locator, points: Array<[number, number]>): Promise<string[]> {
  return what.evaluate((el, pts) => {
    const r = el.getBoundingClientRect()
    return pts.map(([fx, fy]) => {
      const x = r.left + Math.min(r.width - 1, Math.max(1, fx < 1 ? r.width * fx : fx))
      const y = r.top + r.height * fy
      const hit = document.elementFromPoint(x, y)
      return hit && (hit === el || el.contains(hit)) ? 'ok' : `covered at ${Math.round(x)},${Math.round(y)} by ${hit?.tagName ?? 'nothing'}.${(hit as HTMLElement | null)?.className ?? ''}`
    })
  }, points)
}

/** Every running animation and transition of the page has ended. */
async function settled(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length), { timeout: 10_000 }).toBe(0)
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

/**
 * A picture of `what` with the hover tip `show` brings up, the tip whole inside it (review round 3:
 * the tips were cut by the picture's edge), at each width.
 */
async function shotWithTip(page: Page, what: Locator, name: string, show: () => Promise<void>, widths: readonly (1512 | 1280)[] = [1512, 1280]): Promise<void> {
  for (const width of widths) {
    const height = width === 1512 ? 920 : 800
    await page.setViewportSize({ width, height })
    await what.scrollIntoViewIfNeeded()
    await show()
    const tip = page.getByTestId('hover-tip')
    await expect(tip).toBeVisible()
    await page.waitForTimeout(200)
    const a = (await what.boundingBox())!
    const b = (await tip.boundingBox())!
    const x = Math.max(0, Math.min(a.x, b.x) - 8)
    const y = Math.max(0, Math.min(a.y, b.y) - 8)
    const right = Math.min(width, Math.max(a.x + a.width, b.x + b.width) + 8)
    const bottom = Math.min(height, Math.max(a.y + a.height, b.y + b.height) + 8)
    await page.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`), clip: { x, y, width: right - x, height: bottom - y } })
  }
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
  // The pick lands while Home Mac does not answer: the row and the receipt say the same.
  fake.onPut = (runOn) => runOn === 'home-mac' ? { view: STATES.awayHere(), ...PICKED } : { view: STATES.automatic() }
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
  // The key's caret has its own slot, 4px after the words (review, 12).
  const gap = await key.evaluate((el) => {
    const label = el.querySelector('.btn-label')!.getBoundingClientRect()
    const caret = el.querySelector('.btn-caret')!.getBoundingClientRect()
    return caret.left - label.right
  })
  expect(gap).toBeGreaterThanOrEqual(3.5)
  expect(gap).toBeLessThanOrEqual(6)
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
  // Walnut's own machine has no row: the menu says why, and how to keep Calendar off Home Mac.
  await expect(menu.locator('.machine-menu-note')).toHaveText('cloud-box is not listed: it lacks macOS. To keep Calendar off Home Mac, turn it off.')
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
  // The row and the receipt read the same facts: picked Home Mac, which does not answer, and this
  // machine reads no calendar meanwhile (review round 2, blocker 1).
  await expect(page.getByTestId('plugin-runs-on-help-calendar')).toHaveText('Home Mac is not answering.')
  // The receipt: one short line by where it stands now, read out, its detail on request (review, 2).
  const said = page.getByTestId('plugin-runs-on-said-calendar')
  await expect(said).toHaveText(PICKED.backend)
  await expect(page.locator('.settings-notice[role="status"]', { has: said })).toBeVisible()
  expect((await said.boundingBox())!.height).toBeLessThanOrEqual(24)
  await expect(page.getByTestId('plugin-runs-on-said-detail-calendar')).toHaveCount(0)
  await page.getByTestId('plugin-runs-on-said-more-calendar').click()
  await expect(page.getByTestId('plugin-runs-on-said-detail-calendar')).toHaveText(PICKED.backendMore)
  await page.getByTestId('plugin-runs-on-said-more-calendar').click()
  await expect(page.getByTestId('plugin-runs-on-said-detail-calendar')).toHaveCount(0)
  await shot(page, group, '1f-chosen-away')
  // Home Mac answers and runs it: the next read says so, and the receipt, now old news, goes.
  fake.view = STATES.chosen()
  await expect(page.getByTestId('plugin-runs-on-help-calendar')).toHaveText('Runs on Home Mac, as you chose. It stays there if Walnut moves.', { timeout: 20_000 })
  await expect(said).toHaveCount(0)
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
  // It taps Menu at 390 px: its prefs stay its own, so no later phone spec opens on the chat spot.
  await isolateUiPrefs(page)
  await experiment(page, true)
  // As on a real Linux leader: Calendar runs here meanwhile but reads nothing (review round 2, blocker 1).
  const fake = await fakeRunsOn(page, 'calendar', STATES.awayHere())
  const writes = calendarWrites(page)
  // Hiding is Walnut's own setting: it is sent by its id alone (an event's, a calendar's), and answered
  // here so the fixture's config stays as it is.
  const hides: string[] = []
  const calendarsHidden = new Map<string, boolean>()
  await page.route(/\/api\/calendar\/(events|calendars)\/[^/]+\/visibility$/, async (route) => {
    const parts = new URL(route.request().url()).pathname.split('/')
    const id = decodeURIComponent(parts.at(-2)!)
    const { hidden } = route.request().postDataJSON() as { hidden: boolean }
    hides.push(`${parts.at(-3) === 'calendars' ? 'calendar ' : ''}${id}:${hidden}`)
    if (parts.at(-3) === 'calendars') calendarsHidden.set(id, hidden)
    await json(route, { id, hidden, changed: true })
  })
  // The fixture's own reads, as a server that took those calendar hides answers them.
  await page.route(/\/api\/calendar\/(sources|events)(\?|$)/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const res = await route.fetch()
    const body = await res.json() as { calendars?: Array<{ id: string; hidden?: boolean }>; events?: Array<{ calendarId: string }> }
    if (body.calendars) body.calendars = body.calendars.map((c) => (calendarsHidden.has(c.id) ? { ...c, hidden: calendarsHidden.get(c.id) } : c))
    if (body.events) body.events = body.events.filter((e) => calendarsHidden.get(e.calendarId) !== true)
    await route.fulfill({ response: res, json: body })
  })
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
  // The default calendar keeps its value and rests, focusable, its reason read with it (review, 8).
  const select = page.getByTestId('calendar-default-select')
  await expect(select).toHaveAttribute('aria-disabled', 'true')
  // Not the native disabled (Playwright's toBeEnabled reads aria-disabled too): Tab still reaches it.
  expect(await select.evaluate((el) => (el as HTMLSelectElement).disabled)).toBe(false)
  const before = await select.inputValue()
  await select.focus()
  await expect(select).toBeFocused()
  await expect(page.getByTestId('hover-tip')).toHaveText('Needs Home Mac, which is not answering')
  await page.keyboard.press('ArrowDown')
  await expect(select).toHaveValue(before)
  const describedBy = await select.getAttribute('aria-describedby')
  expect(describedBy).toBeTruthy()
  await expect(page.locator(`[id="${describedBy}"]`)).toHaveText('Needs Home Mac, which is not answering')
  // Every key of the mail calendars rests too: adding or removing one, a sign-in (review, M4 a).
  const mailKeys = page.getByTestId('calendar-mail-accounts').locator('button.btn')
  for (const k of await mailKeys.all()) await expect(k).toHaveAttribute('aria-disabled', 'true')
  // The accounts row names the machine that reads them; the Machine row above says once that it is
  // away, and the accounts do not say it again (review round 3: one reason, once per page).
  await expect(page.getByTestId('calendar-enabled-row')).toContainText('on Home Mac.')
  await expect(page.getByTestId('calendar-enabled-row')).not.toContainText('not answering')
  await expect(page.getByTestId('calendar-enabled-row')).not.toContainText('this machine')
  await expect(page.getByTestId('plugin-detail').getByText('Home Mac is not answering.', { exact: true })).toHaveCount(1)
  await shotWithTip(page, page.getByTestId('plugin-core-sections-calendar'), '2d-away-accounts', async () => { await select.blur(); await select.focus() })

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
  // 900 to 390, settled: nothing covers the status (its first letter and its middle) or the first
  // toolbar key; then the drawer opens over it and, closed again, uncovers it (review, 4).
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByTestId('cal-away-status')).toBeVisible()
  await settled(page)
  const firstKey = page.locator('.cal-toolbar-left > *').first()
  const clear = async (when: string) => {
    expect(await uncovered(page.getByTestId('cal-away-status'), [[4, 0.5], [0.5, 0.5]]), `${when}: the status`).toEqual(['ok', 'ok'])
    expect(await uncovered(firstKey, [[0.5, 0.5]]), `${when}: the first toolbar key`).toEqual(['ok'])
  }
  await clear('900 to 390')
  await page.screenshot({ path: path.join(SHOTS, '2b-toolbar-390.png') })
  const menuKey = page.getByRole('button', { name: 'Menu', exact: true })
  await menuKey.click()
  await expect(page.locator('#primary-sidebar')).toHaveClass(/\bopen\b/)
  await settled(page)
  await page.screenshot({ path: path.join(SHOTS, '2b-toolbar-390-drawer-open.png') })
  await page.keyboard.press('Escape')
  await expect(page.locator('#primary-sidebar')).not.toHaveClass(/\bopen\b/)
  await settled(page)
  await clear('the drawer closed again')
  await page.screenshot({ path: path.join(SHOTS, '2b-toolbar-390-drawer-closed.png') })
  await page.setViewportSize({ width: 1512, height: 920 })
  await expect(line).toHaveCount(0)
  await status.hover()
  await expect(page.getByTestId('hover-tip')).toContainText('Adding, moving and deleting events wait until it answers.')

  // The event popover: what was read shows, Save and Delete rest and say why on hover and focus.
  const chip = page.locator('.cal-day-col .cal-chip[data-item-id="event:ev-e2e-brief"]').first()
  await chip.scrollIntoViewIfNeeded()
  await chip.click()
  const popover = page.getByTestId('cal-item-popover')
  await expect(popover).toBeVisible()
  await expect(popover.getByTestId('cal-item-away')).toHaveText('Home Mac is not answering.')
  const del = popover.getByTestId('cal-item-delete')
  await expect(del).toHaveAttribute('aria-disabled', 'true')
  // Hiding is Walnut's own setting, never the source's: it stays (review round 2, blocker 3).
  const hide = popover.getByTestId('cal-item-hide')
  await expect(hide).not.toHaveAttribute('aria-disabled', 'true')
  await del.hover()
  await expect(page.getByTestId('hover-tip')).toHaveText('Needs Home Mac, which is not answering')
  await del.click({ force: true })
  await expect(popover).toBeVisible()
  await shotWithTip(page, popover, '2b-popover', async () => { await del.hover() }, [1512])
  await page.keyboard.press('Escape')
  await expect(popover).toHaveCount(0)

  // The right-click menu is the shared one (review, 14), with its icons: Hide event and Hide calendar
  // work, Delete event is its unavailable row, grey (off wins over danger), with the one reason under it.
  await chip.click({ button: 'right' })
  const ctx = page.getByTestId('cal-ctx-menu')
  await expect(ctx).toBeVisible()
  for (const k of ['hide-event', 'hide-calendar']) await expect(ctx.locator(`[data-menu-key="${k}"]`)).toBeEnabled()
  const delRow = ctx.locator('[data-menu-key="delete-event"]')
  await expect(delRow).toBeDisabled()
  await expect(ctx.getByTestId('wn-context-menu-reason')).toHaveCount(1)
  await expect(ctx.getByTestId('wn-context-menu-reason')).toHaveText('Needs Home Mac, which is not answering')
  await expect(ctx.locator('.wn-context-menu-icon svg')).toHaveCount(3)
  const grey = await delRow.evaluate((el) => {
    const probe = document.createElement('span')
    probe.style.color = 'var(--btn-off-text)'
    document.body.append(probe)
    const muted = getComputedStyle(probe).color
    probe.remove()
    return getComputedStyle(el).color === muted
  })
  expect(grey, 'an unavailable Delete reads grey, never red').toBe(true)
  await ctx.screenshot({ path: path.join(SHOTS, '2b-context-menu-1512.png') })
  // A resize closes a menu opened at the pointer: open it again at 1280 for its picture, and back.
  await page.keyboard.press('Escape')
  for (const [width, height] of [[1280, 800], [1512, 920]] as const) {
    await page.setViewportSize({ width, height })
    await chip.scrollIntoViewIfNeeded()
    await chip.click({ button: 'right' })
    await expect(ctx).toBeVisible()
    if (width === 1280) { await ctx.screenshot({ path: path.join(SHOTS, '2b-context-menu-1280.png') }); await page.keyboard.press('Escape') }
  }
  // An event whose delete would tell its organizer: while Delete rests, its warning goes and what Hide
  // does stays (review round 3).
  await page.keyboard.press('Escape')
  await expect(ctx).toHaveCount(0)
  const invited = page.locator('.cal-day-col .cal-chip[data-item-id="event:ev-e2e-invited-series#1770000000"]').first()
  await invited.scrollIntoViewIfNeeded()
  await invited.click({ button: 'right' })
  await expect(ctx.getByText('Hide leaves the source unchanged.', { exact: true })).toBeVisible()
  await expect(ctx.getByText(/may notify the organizer/)).toHaveCount(0)
  await ctx.screenshot({ path: path.join(SHOTS, '2b-context-menu-invited-1512.png') })
  await page.keyboard.press('Escape')
  await chip.scrollIntoViewIfNeeded()
  await chip.click({ button: 'right' })
  await expect(ctx).toBeVisible()

  // Hide event: sent by its id, and the event leaves the grid.
  await ctx.locator('[data-menu-key="hide-event"]').click()
  await expect.poll(() => hides).toEqual(['ev-e2e-brief:true'])
  await expect(chip).toHaveCount(0)

  // Hide calendar, from another event's menu: that one calendar by its id, and its events go.
  const errand = page.locator('.cal-day-col .cal-chip[data-item-id="event:ev-e2e-errand"]').first()
  await errand.scrollIntoViewIfNeeded()
  await errand.click({ button: 'right' })
  await expect(ctx.locator('[data-menu-key="hide-calendar"]')).toBeEnabled()
  await ctx.locator('[data-menu-key="hide-calendar"]').click()
  await expect.poll(() => hides).toEqual(['ev-e2e-brief:true', 'calendar cal-personal:true'])
  await expect(errand).toHaveCount(0)
  // Shown again from the calendars list: that one id again, and its event is back.
  await page.getByTestId('cal-cals-btn').click()
  const personal = page.locator('.cal-cals-row', { hasText: 'Personal' })
  await expect(personal).toHaveAttribute('aria-checked', 'false')
  await expect(personal).not.toHaveAttribute('aria-disabled', 'true')
  await personal.click()
  await expect.poll(() => hides).toEqual(['ev-e2e-brief:true', 'calendar cal-personal:true', 'calendar cal-personal:false'])
  await page.keyboard.press('Escape')
  await expect(errand).toHaveCount(1)

  // Nothing runs Calendar (held here from boot, Home Mac away): hiding still works, at once, by its id;
  // it waits in the page until something runs Calendar, then goes (review round 3, blocker 2).
  const reads = () => page.waitForResponse((r) => r.url().includes('/api/plugin-runtime/calendar/runs-on'), { timeout: 30_000 })
  let read = reads()
  fake.view = STATES.away()
  await read
  const review = page.locator('.cal-day-col .cal-chip[data-item-id="event:ev-e2e-review"]').first()
  await review.scrollIntoViewIfNeeded()
  await review.click({ button: 'right' })
  await ctx.locator('[data-menu-key="hide-event"]').click()
  await expect(review).toHaveCount(0)
  await errand.click({ button: 'right' })
  await ctx.locator('[data-menu-key="hide-calendar"]').click()
  await expect(errand).toHaveCount(0)
  await page.waitForTimeout(500)
  expect(hides, 'nothing is sent while nothing runs Calendar').toHaveLength(3)
  // This server runs Calendar again (meanwhile): what waited goes, each by its id, once.
  read = reads()
  fake.view = STATES.awayHere()
  await read
  await expect.poll(() => hides.slice(3).sort()).toEqual(['calendar cal-personal:true', 'ev-e2e-review:true'])
  await expect(review).toHaveCount(0)
  await expect(errand).toHaveCount(0)

  // No other write reached the calendar: only the hides, answered here.
  expect(writes.filter((w) => !/\/visibility$/.test(w))).toEqual([])
  expect(hides).toHaveLength(5)
})

test('online, then Home Mac away with nothing read, then back: the events on the page stay, with their read time, and are read again (review round 3, blocker 1)', async ({ page }) => {
  await experiment(page, true)
  const fake = await fakeRunsOn(page, 'calendar', STATES.automatic())
  await openApps(page)
  await page.click('a[href="/calendar"]')
  const brief = page.locator('.cal-day-col .cal-chip[data-item-id="event:ev-e2e-brief"]').first()
  await expect(brief).toHaveCount(1, { timeout: 30_000 })
  await expect(page.getByTestId('cal-away-status')).toHaveCount(0)
  const shown = await page.locator('.cal-day-col .cal-chip').count()

  // Home Mac goes: this server runs Calendar meanwhile and reads nothing, as a real Linux leader
  // answers (routes.ts unread: an empty answer that read nothing).
  let unreadAnswers = 0
  await page.route(/\/api\/calendar\/events\?/, async (route) => {
    unreadAnswers += 1
    await json(route, { events: [], unread: true, sources: [{ id: 'eventkit', available: false, enabled: true, reason: 'unsupported-platform', message: 'needs macOS' }] })
  })
  let read = page.waitForResponse((r) => r.url().includes('/api/plugin-runtime/calendar/runs-on'), { timeout: 30_000 })
  fake.view = STATES.awayHere()
  await read
  await expect(page.getByTestId('cal-away-status')).toContainText(/^Home Mac is not answering\. Events as of .+\.$/)
  // The page reads this week again (past the store's 15 s), as it does on its own: the answer that
  // read nothing leaves every event where it was, and the read time with them.
  await page.getByRole('button', { name: 'Next', exact: true }).first().click()
  await expect(page.getByTestId('cal-away-nothing')).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(16_000)
  await page.getByRole('button', { name: 'Today', exact: true }).first().click()
  await expect.poll(() => unreadAnswers).toBeGreaterThanOrEqual(2)
  await expect(page.locator('.cal-day-col .cal-chip')).toHaveCount(shown)
  await expect(page.getByTestId('cal-away-status')).toContainText(/Events as of .+\.$/)
  await expect(page.getByTestId('cal-away-nothing')).toHaveCount(0)
  await page.locator('.cal-page').screenshot({ path: path.join(SHOTS, '2e-away-kept-1512.png') })

  // Home Mac back: the page reads again by itself, and the status goes.
  await page.unroute(/\/api\/calendar\/events\?/)
  const again = page.waitForResponse((r) => /\/api\/calendar\/events\?/.test(r.url()) && r.status() === 200, { timeout: 30_000 })
  read = page.waitForResponse((r) => r.url().includes('/api/plugin-runtime/calendar/runs-on'), { timeout: 30_000 })
  fake.view = STATES.automatic()
  await read
  await again
  await expect(page.getByTestId('cal-away-status')).toHaveCount(0)
  await expect(brief).toHaveCount(1)
  await page.locator('.cal-page').screenshot({ path: path.join(SHOTS, '2e-back-1512.png') })
})

test('the hold: the line says where it stays and until when, and the key is named by what it does', async ({ page }) => {
  await experiment(page, true)
  const fake = await fakeRunsOn(page, 'calendar', STATES.hold())
  await openApps(page)
  await openPluginDetail(page, 'calendar')
  const group = page.getByTestId('plugin-machine-calendar')
  const signIn = page.getByTestId('plugin-runs-on-sign-in-calendar')
  // Calendar needs macOS, which cloud-box lacks: it stays on Home Mac either way, so the line says
  // why and there is no key that would change nothing (review, 13).
  await expect(page.getByTestId('plugin-runs-on-help-calendar')).toHaveText('Its sign-in changed on Home Mac, and Calendar stays there: cloud-box lacks macOS.', { timeout: 30_000 })
  await expect(page.getByTestId('plugin-runs-on-calendar')).toHaveAttribute('data-state', 'warning')
  await expect(signIn).toHaveCount(0)
  // Automatic keeps it on Home Mac, so it stays offered.
  await page.getByTestId('plugin-runs-on-key-calendar').click()
  const automatic = page.getByTestId('plugin-runs-on-key-calendar-option-automatic')
  await expect(automatic).not.toHaveAttribute('aria-disabled', 'true')
  await expect(automatic).toContainText('Uses Home Mac, because cloud-box lacks macOS')
  await page.keyboard.press('Escape')
  await shot(page, group, '1h-hold')

  // A plugin this machine can run: before any click the line says it stays there until this
  // machine's own sign-in is used, and the key is named by that.
  fake.view = STATES.holdHere()
  await reopen(page, 'calendar')
  await expect(page.getByTestId('plugin-runs-on-help-calendar')).toHaveText('Its sign-in changed on Home Mac, so Calendar stays there until you use this machine\'s own sign-in.', { timeout: 30_000 })
  await expect(signIn).toHaveText('Use this machine\'s sign-in')
  await signIn.hover()
  await expect(page.getByTestId('hover-tip')).toHaveText(/^Runs Calendar on cloud-box again with this machine's own sign-in, older than the one on Home Mac\. Nothing is copied; .*\.$/)
  const why = await signIn.getAttribute('aria-describedby')
  await expect(page.locator(`[id="${why}"]`)).toHaveText(/^Runs Calendar on cloud-box again/)
  await shot(page, group, '1h-hold-here')
  // By keyboard: Tab reaches it first, Enter uses it; the receipt is one line, the rest on request.
  await group.getByText('Machine', { exact: true }).click()
  await page.keyboard.press('Tab')
  await expect(signIn).toBeFocused()
  await expect(page.getByTestId('hover-tip')).toHaveText(/Nothing is copied; /)
  await page.keyboard.press('Enter')
  await expect.poll(() => fake.signIns).toBe(1)
  await expect(page.getByTestId('plugin-runs-on-said-calendar')).toHaveText(SIGNED_IN.backend)
  await page.getByTestId('plugin-runs-on-said-more-calendar').click()
  await expect(page.getByTestId('plugin-runs-on-said-detail-calendar')).toHaveText(SIGNED_IN.backendMore)
  await expect(signIn).toHaveCount(0)
  await expect(page.getByTestId('plugin-runs-on-key-calendar')).toHaveText('cloud-box (automatic)')
  await shot(page, group, '1h-signed-in')
})

test('a plugin the server refuses to place: the other machines are greyed with that reason', async ({ page }) => {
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

test('Calendar on a machine that never led: the Runs on row and the Accounts row both say to sign in there', async ({ page }) => {
  await experiment(page, true)
  await fakeRunsOn(page, 'calendar', STATES.calendarOwn())
  await openApps(page)
  await openPluginDetail(page, 'calendar')
  await expect(page.getByTestId('plugin-runs-on-key-calendar')).toHaveText('Home Mac', { timeout: 30_000 })
  await expect(page.getByTestId('plugin-runs-on-help-calendar')).toContainText('Sign in on Home Mac')
  await expect(page.getByTestId('calendar-enabled-row')).toContainText('Sign in on Home Mac')
  await shot(page, page.getByTestId('plugin-machine-calendar'), '1c-own-row')
  await shot(page, page.getByTestId('plugin-core-sections-calendar'), '1c-own-accounts')
})

test('IMAP Mail picked on a machine that never led says to sign in there, and offers every fitting machine', async ({ page }) => {
  await experiment(page, true)
  await fakeRunsOn(page, 'mail-imap', STATES.imapOwn())
  await openApps(page)
  await openPluginDetail(page, 'mail')
  await page.getByTestId('plugin-part-open-mail-imap').click()
  await expect(page.getByTestId('plugin-detail')).toHaveAttribute('data-plugin-id', 'mail-imap', { timeout: 30_000 })
  const key = page.getByTestId('plugin-runs-on-key-mail-imap')
  await expect(key).toHaveText('home-pc', { timeout: 30_000 })
  await expect(page.getByTestId('plugin-runs-on-help-mail-imap')).toContainText('Sign in on home-pc')
  await key.click()
  for (const host of ['home-mac', 'home-pc']) await expect(page.getByTestId(`plugin-runs-on-key-mail-imap-option-${host}`)).not.toHaveAttribute('aria-disabled', 'true')
  await page.getByTestId('plugin-runs-on-key-mail-imap-menu').screenshot({ path: path.join(SHOTS, '1d-imap-own-menu-1512.png') })
  await page.keyboard.press('Escape')
  await shot(page, page.getByTestId('plugin-machine-mail-imap'), '1d-imap-own')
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
  // The calendar's right-click menu is the one of before, unchanged (review round 2, blocker 4).
  await page.click('a[href="/calendar"]')
  const chip = page.locator('.cal-day-col .cal-chip[data-item-id="event:ev-e2e-brief"]').first()
  await chip.scrollIntoViewIfNeeded()
  await chip.click({ button: 'right' })
  const ctx = page.getByTestId('cal-ctx-menu')
  await expect(ctx).toHaveClass(/\bcal-ctx-menu\b/)
  await expect(ctx.locator('button[role="menuitem"]', { hasText: 'Hide event' })).toBeVisible()
  await expect(ctx.locator('[data-menu-key], .wn-context-menu-icon')).toHaveCount(0)
  await ctx.screenshot({ path: path.join(SHOTS, 'off-context-menu-1512.png') })
  await page.keyboard.press('Escape')
  await expect(ctx).toHaveCount(0)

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

test('a save the server has words about: one sentence beside the save, read out, and only on the page of the plugin that saved', async ({ page }) => {
  await experiment(page, true)
  await fakeRunsOn(page, 'calendar', STATES.chosen())
  const words = 'Saved here. Home Mac still uses its own sign-in for Calendar.'
  // Answered here, so nothing is written to the fixture's config; `slow` holds the answer back.
  let slow = 0
  await page.route((url) => url.pathname === '/api/config', async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    if (slow) await new Promise((resolve) => setTimeout(resolve, slow))
    await json(route, { ok: true, notices: [words] })
  })
  await openApps(page)
  await openPluginDetail(page, 'calendar')
  const save = page.getByTestId('plugin-config-save-calendar')
  await save.scrollIntoViewIfNeeded()
  await save.click()
  const notice = page.getByTestId('plugin-save-notice')
  await expect(notice).toHaveText(words)
  // Beside the save, in the settings group, and announced (review, 11).
  await expect(page.getByTestId('plugin-settings-calendar').getByTestId('plugin-save-notice')).toHaveCount(1)
  await expect(page.locator('.settings-notice[role="status"]', { has: notice })).toBeVisible()
  await shot(page, page.locator('.settings-notice', { has: notice }), 'save-notice')
  await page.locator('.settings-notice', { has: notice }).getByRole('button', { name: 'Hide this notice' }).click()
  await expect(notice).toHaveCount(0)
  // A save whose answer comes after its page was left lands nowhere: not on another plugin's page,
  // and not on its own when it is opened again.
  slow = 2_500
  await save.click()
  await page.getByTestId('plugin-detail-back').click()
  await openPluginDetail(page, 'mail')
  await page.waitForTimeout(3_500)
  await expect(page.getByTestId('plugin-save-notice')).toHaveCount(0)
  await page.getByTestId('plugin-detail-back').click()
  await openPluginDetail(page, 'calendar')
  await expect(page.getByTestId('plugin-save-notice')).toHaveCount(0)
})

/** The jobs' own row of today: a plugin with a job, so the old control has something to show. */
async function jobsFixture(page: Page): Promise<void> {
  await page.route('**/api/plugin-runtime/calendar/jobs', (route) => json(route, {
    pluginId: 'calendar', declared: [{ name: 'sync', kind: 'long-running' }], runOn: '__local__', runOnLabel: 'cloud-box',
    placement: { state: 'pending', message: 'waiting for the host' }, jobs: [], live: true, elsewhere: [],
    hosts: [{ key: '__local__', label: 'cloud-box', connected: true, supported: true }, { key: 'home-mac', label: 'Home Mac', connected: true, supported: true }],
  }))
}

test('an older server with no such read: the old row stays, and nothing is asked again (review, 3)', async ({ page }) => {
  await jobsFixture(page)
  await experiment(page, true)
  const fake = await fakeRunsOn(page, 'calendar', STATES.automatic())
  fake.fail = 404
  await openApps(page)
  await openPluginDetail(page, 'calendar')
  await expect(page.getByTestId('plugin-jobs-run-on-calendar')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('plugin-machine-calendar')).toHaveCount(0)
  await expect(runsOnRows(page)).toHaveCount(1)
  await expect.poll(() => fake.reads).toBeGreaterThan(0)
  const reads = fake.reads
  // Past the 10 s refresh: no new read.
  await page.waitForTimeout(12_000)
  expect(fake.reads).toBe(reads)
  await expect(runsOnRows(page)).toHaveCount(1)
})

test('a first read past its deadline says so and tries again; a later failure keeps what was read, marked (review, 3)', async ({ page }) => {
  await jobsFixture(page)
  await experiment(page, true)
  const fake = await fakeRunsOn(page, 'calendar', STATES.automatic())
  fake.fail = 503
  await openApps(page)
  await openPluginDetail(page, 'calendar')
  const row = page.getByTestId('plugin-runs-on-calendar')
  await expect(row).toHaveAttribute('data-state-of', 'failed', { timeout: 30_000 })
  await expect(page.getByTestId('plugin-runs-on-help-calendar')).toHaveText('Walnut could not read where Calendar runs. It tries again.')
  // The one row: the jobs' row stepped aside for it, and it is the way to the machine.
  await expect(runsOnRows(page)).toHaveCount(1)
  await expect(page.getByTestId('plugin-jobs-run-on-calendar')).toHaveCount(0)
  await shot(page, page.getByTestId('plugin-machine-calendar'), 'read-failed')
  // Recovery: Try again reads at once.
  fake.fail = null
  const retry = page.getByTestId('plugin-runs-on-retry-calendar')
  await retry.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('plugin-runs-on-key-calendar')).toHaveText('Home Mac (automatic)')
  await expect(row).not.toHaveAttribute('data-stale', 'true')
  // A read that fails after one that answered: what was read stays, and says since when.
  fake.fail = 503
  await expect(row).toHaveAttribute('data-stale', 'true', { timeout: 20_000 })
  await expect(page.getByTestId('plugin-runs-on-help-calendar')).toContainText('Could not check just now; as of ')
  await expect(page.getByTestId('plugin-runs-on-key-calendar')).toHaveText('Home Mac (automatic)')
  await shot(page, page.getByTestId('plugin-machine-calendar'), 'read-stale')
  fake.fail = null
  await expect(row).not.toHaveAttribute('data-stale', 'true', { timeout: 20_000 })
})

test('a plugin held here because it runs on another machine stays on: its switch, its accounts, Open, and the Machine group (review, 1)', async ({ page }) => {
  await experiment(page, true)
  await fakeRunsOn(page, 'calendar', STATES.away())
  const heldWhy = 'Calendar does not run on this machine now: Placed on home-mac, the machine that led before the switch.'
  // The server reads a held plugin "disabled" with its hold as the reason (plugin-manager.ts).
  await page.route('**/api/plugin-runtime/registry', async (route) => {
    const response = await route.fetch()
    const body = await response.json() as unknown
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) { v.forEach(walk); return }
      if (!v || typeof v !== 'object') return
      const o = v as Record<string, unknown>
      if (o.id === 'calendar' && 'status' in o) { o.status = 'disabled'; o.state = 'disabled'; o.reason = heldWhy; o.heldElsewhere = true }
      Object.values(o).forEach(walk)
    }
    walk(body)
    await route.fulfill({ response, json: body })
  })
  // The runtime list says the same: held, its routes forwarded to the machine that runs it.
  await page.route((url) => url.pathname === '/api/plugin-runtime', async (route) => {
    const response = await route.fetch()
    const body = await response.json() as { plugins?: Array<Record<string, unknown>> }
    for (const p of body.plugins ?? []) if (p.id === 'calendar') { p.state = 'disabled'; p.heldElsewhere = true }
    await route.fulfill({ response, json: body })
  })
  await openApps(page)
  // Its card on the Apps page reads on, not dimmed, and opens its page; the sidebar keeps Calendar.
  const card = page.getByTestId('apps-builtin-calendar')
  await expect(card).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('apps-builtin-calendar-status')).not.toHaveText('Off')
  await expect(card).not.toHaveClass(/apps-card-dim/)
  await expect(page.getByTestId('apps-builtin-card-open-calendar')).toBeVisible()
  await expect(page.locator('a[href="/calendar"]').first()).toBeVisible()
  await shot(page, card, 'held-card')
  await openPluginDetail(page, 'calendar')
  const head = page.getByTestId('plugin-row-calendar')
  await expect(page.getByTestId('plugin-machine-calendar')).toBeVisible({ timeout: 30_000 })
  await expect(head).toHaveAttribute('data-plugin-status', 'disabled')
  // On, as the person left it: the switch, and no warning with the hold's words.
  await expect(head.locator('.apps-onoff > span').first()).toHaveText('On')
  await expect(page.locator('#plugin-toggle-calendar')).toBeChecked()
  await expect(page.getByText(heldWhy)).toHaveCount(0)
  // Its accounts and settings stay; only what reaches Home Mac rests.
  await expect(page.getByTestId('plugin-core-sections-calendar')).toBeVisible()
  await expect(page.getByTestId('calendar-refresh-now')).toHaveAttribute('aria-disabled', 'true')
  await expect(page.getByTestId('plugin-runs-on-help-calendar')).toHaveText('Home Mac is not answering.')
  await shot(page, page.getByTestId('plugin-detail'), 'held-page')
})

test('an Undo of a change made before Home Mac went away waits for it and says why (review, M4 c)', async ({ page }) => {
  await experiment(page, true)
  const fake = await fakeRunsOn(page, 'calendar', STATES.automatic())
  // The app's own socket, passed through, so the test can say a host's link changed as the server does.
  let socket: WebSocketRoute | null = null
  await page.routeWebSocket(/\/ws(?:\?|$)/, (route) => { socket = route; route.connectToServer() })
  // The change itself is answered here: nothing reaches the fixture's calendar.
  const patches: string[] = []
  await page.route('**/api/calendar/events/ev-e2e-brief', async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    const patch = route.request().postDataJSON() as { start: string; end: string; title?: string }
    patches.push(JSON.stringify(patch))
    await json(route, { event: {
      id: 'ev-e2e-brief', walnutCreated: true, hasAttendees: false, writeSafetyVersion: 1, source: 'eventkit', calendarId: 'cal-work',
      calendarName: 'Work', accountName: 'Google', title: patch.title ?? 'Morning brief', start: patch.start, end: patch.end, allDay: false, color: '#4285f4',
    } })
  })
  await openApps(page)
  await page.click('a[href="/calendar"]')
  await expect(page.locator('.cal-toolbar')).toBeVisible({ timeout: 30_000 })
  const chip = page.locator('.cal-day-col .cal-chip[data-item-id="event:ev-e2e-brief"]').first()
  await chip.scrollIntoViewIfNeeded()
  await chip.click()
  const popover = page.getByTestId('cal-item-popover')
  await popover.locator('input.cal-item-title').fill('Morning brief, earlier')
  await popover.getByTestId('cal-item-save').click()
  await expect.poll(() => patches.length).toBe(1)
  await expect(popover).toHaveCount(0)
  // Home Mac goes away within the Undo's 5 s: its link's change reaches the page (host:status), which
  // reads where Calendar runs again at once (usePluginRunsOn.ts). The payload names no host, so the
  // host list itself takes nothing from it (useHostStatus.ts upsert).
  fake.view = STATES.away()
  await expect.poll(() => socket !== null).toBe(true)
  socket!.send(JSON.stringify({ type: 'event', name: 'host:status', data: {}, seq: -1 }))
  await expect(page.getByTestId('cal-away-status')).toBeVisible({ timeout: 3_000 })
  await page.locator('.cal-toolbar').click({ position: { x: 4, y: 4 } })
  await page.keyboard.press('ControlOrMeta+z')
  // One line, which says why (TaskUndoContext notNow), never "it changed since".
  await expect(page.getByText('Not undone', { exact: true }).first()).toBeVisible()
  await expect(page.getByText(/Event changed\s+\u00b7\s+Needs Home Mac, which is not answering/).first()).toBeVisible()
  await expect(page.getByText('Not undone: it changed since')).toHaveCount(0)
  await page.waitForTimeout(1_000)
  expect(patches).toHaveLength(1)
  // The title edit stays as it was made: nothing was taken back.
  await expect(chip).toContainText('Morning brief, earlier')
})

test('a long list scrolls with the keyboard, fades while more is below, and a long name keeps its caret (review, 10 and 12)', async ({ page }) => {
  await experiment(page, true)
  const fake = await fakeRunsOn(page, 'calendar', STATES.many())
  await page.setViewportSize({ width: 1280, height: 560 })
  await openApps(page)
  await openPluginDetail(page, 'calendar')
  const key = page.getByTestId('plugin-runs-on-key-calendar')
  await expect(key).toHaveText('Home Mac (automatic)', { timeout: 30_000 })
  await tabToKey(page, key)
  await page.keyboard.press('Enter')
  const menu = page.getByTestId('plugin-runs-on-key-calendar-menu')
  await expect(menu).toBeVisible()
  // Capped by the window: it scrolls, and its foot fades while rows are below.
  expect(await menu.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  await expect(menu).toHaveAttribute('data-more', 'true')
  await settled(page)
  await page.screenshot({ path: path.join(SHOTS, 'many-menu-top-1280.png') })
  const inView = (row: Locator) => row.evaluate((el) => {
    const box = el.closest('.machine-picker-menu')!.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    return r.top >= box.top - 1 && r.bottom <= box.bottom + 1
  })
  await page.keyboard.press('End')
  const last = page.getByTestId('plugin-runs-on-key-calendar-option-home-pc')
  await expect(last).toBeFocused()
  expect(await inView(last)).toBe(true)
  await expect(menu).not.toHaveAttribute('data-more', 'true')
  // At the bottom: the last row and the note under it in view, no fade left.
  await expect(menu.locator('.machine-menu-note')).toBeInViewport()
  await page.screenshot({ path: path.join(SHOTS, 'many-menu-bottom-1280.png') })
  await page.keyboard.press('Home')
  const first = page.getByTestId('plugin-runs-on-key-calendar-option-automatic')
  await expect(first).toBeFocused()
  expect(await inView(first)).toBe(true)
  for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowDown')
  expect(await inView(page.locator(':focus'))).toBe(true)
  // A press on a row cut by the menu's foot does not scroll the menu (menu-press-focus.ts).
  await page.keyboard.press('Home')
  const top = await menu.evaluate((el) => el.scrollTop)
  const cut = await menu.evaluate((el) => {
    const box = el.getBoundingClientRect()
    const rows = [...el.querySelectorAll<HTMLElement>('[role="option"]')]
    const row = rows.find((r) => { const b = r.getBoundingClientRect(); return b.top < box.bottom - 4 && b.bottom > box.bottom })
    return row?.dataset.testid ?? null
  })
  if (cut) {
    const b = (await page.getByTestId(cut).boundingBox())!
    const menuBox = (await menu.boundingBox())!
    await page.mouse.move(b.x + 20, Math.min(b.y + 4, menuBox.y + menuBox.height - 3))
    await page.mouse.down()
    expect(await menu.evaluate((el) => el.scrollTop)).toBe(top)
    await page.keyboard.press('Escape')
    await page.mouse.up()
  } else {
    await page.keyboard.press('Escape')
  }

  // Two long machine names that differ only at their end: each shows whole (the key's words wrap, its
  // caret after them, inside the key), in the key and in the menu, at 1280 and at 390 (review round 3).
  fake.view = STATES.longName()
  await page.keyboard.press('Escape')
  await reopen(page, 'calendar')
  await expect(key).toHaveText(LONG_LEFT, { timeout: 30_000 })
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 })
    await key.scrollIntoViewIfNeeded()
    const fit = await key.evaluate((el) => {
      const k = el.getBoundingClientRect()
      const caret = el.querySelector('.btn-caret')!.getBoundingClientRect()
      const labelEl = el.querySelector('.btn-label') as HTMLElement
      const label = labelEl.getBoundingClientRect()
      return {
        inside: caret.right <= k.right + 0.5 && caret.left >= k.left, after: caret.left - label.right, onScreen: k.right <= window.innerWidth,
        whole: labelEl.scrollWidth <= labelEl.clientWidth + 0.5 && getComputedStyle(labelEl).textOverflow !== 'ellipsis',
      }
    })
    expect(fit.inside, `${width}: the caret is inside the key`).toBe(true)
    expect(fit.after, `${width}: the caret is after the words`).toBeGreaterThanOrEqual(3.5)
    expect(fit.onScreen, `${width}: the key is on the screen`).toBe(true)
    expect(fit.whole, `${width}: the whole name shows`).toBe(true)
    // The menu open: both names whole, the menu on the screen.
    await key.click()
    for (const [k, name] of [['home-mac', LONG_LEFT], ['office-mac', LONG_RIGHT]] as const) {
      const n = menu.getByTestId(`plugin-runs-on-key-calendar-option-${k}`).locator('.machine-pick-name')
      await expect(n).toHaveText(name)
      expect(await n.evaluate((el) => el.scrollWidth <= el.clientWidth + 0.5), `${width}: ${k}'s name is whole`).toBe(true)
    }
    const box = (await menu.boundingBox())!
    expect(box.x, `${width}: the menu's left edge`).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width, `${width}: the menu's right edge`).toBeLessThanOrEqual(width + 0.5)
    await settled(page)
    await page.screenshot({ path: path.join(SHOTS, `long-name-menu-${width}.png`) })
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    // The whole window once it settled (the phone's drawer slides): the group starts on the screen,
    // and nothing runs off it sideways (review round 2: the picture was cut on the left).
    await settled(page)
    const edges = await page.getByTestId('plugin-machine-calendar').evaluate((el) => ({
      left: el.getBoundingClientRect().left, right: el.getBoundingClientRect().right, page: document.documentElement.scrollWidth, width: window.innerWidth,
    }))
    expect(edges.left, `${width}: the group's left edge`).toBeGreaterThanOrEqual(0)
    expect(edges.right, `${width}: the group's right edge`).toBeLessThanOrEqual(edges.width + 0.5)
    expect(edges.page, `${width}: no sideways scroll`).toBeLessThanOrEqual(edges.width)
    await page.screenshot({ path: path.join(SHOTS, `long-name-${width}.png`) })
  }
})
