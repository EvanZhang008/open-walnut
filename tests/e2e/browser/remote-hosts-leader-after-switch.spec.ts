/**
 * After a leader switch, at the old leader's window (it reaches the new main Walnut through its console,
 * docs/reference/leader-switch-console.md), by real clicks at the Mac app's window size: the server's own row is named
 * by its host row (Alpha box, "Your main Walnut"), never "This computer"; the old leader's row (Beta box) promises no
 * copy while it is not connected, then says the copy once it is; this window acts (it turns the takeover off); Phones &
 * Cloud's "Your Walnut runs on" names Alpha box as main, a link to its row, and Beta box "copying" while the first copy
 * goes back to it; Alpha box's own host row (kept for a switch back) is no row of its own but a part of the main Walnut's
 * Details, its address edited there and saved; then the same facts as a phone reads them, with nothing to act on. The server's answers are
 * stand-ins routed in the page (GET /api/leader-hosts, the takeover's turn-off and the host servers list); who may act
 * through the console is the route tests' (this-machine-console.test.ts) and the console rehearsal's.
 * LEADER_AFTER_SHOTS=<dir> keeps a screenshot of each state.
 */
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { resetServerHostFixture } from './host-problems-fixture-helpers'
import { hostFixture } from './host-problems-helpers'
import { openFixturePane } from './remote-hosts-every-button-helpers'

test.setTimeout(180_000)
// LEADER_VIDEO_SLOWMO=<ms> slows each action, for a proof video a person can follow.
test.use({ viewport: { width: 1512, height: 920 }, video: 'on', launchOptions: { slowMo: Number(process.env.LEADER_VIDEO_SLOWMO) || 0 } })

const NO_NOTE = "none of the witnesses that answered has a check from downbox's watch (it may not be running there)"

class AfterSwitch {
  /** Beta box (downbox), the old leader, has dialed in and the copy goes back to it. */
  connected = false
  /** The window turned the takeover off (when); Beta box has not confirmed it (its watch is not running yet). */
  turnedOffAt = 0
  /** The same facts as a phone reads them (it acts on nothing). */
  phone = false
  /** The result of the switch that made Alpha box lead (core/leader/switch/switch-plan.ts `switched`). */
  switched = false
  facts() {
    const now = Date.now()
    return {
      on: true, canAct: !this.phone, at: now,
      section: { ok: true, relayCommit: false, takeover: this.turnedOffAt ? null : { afterS: 600, maxBehindS: 300 }, takeoverRefusal: 'one-way' },
      // This server (devbox's machine) leads; the person sits at the old leader, not here.
      here: { machine: 'm-b', name: 'ip-10-0-0-7', host: 'devbox', atCaller: false, leads: true, permit: { state: 'leading', mayAct: true, remainingMs: 55_000 } },
      // As the standby runner says it (core/standby/copy-state.ts): out of reach only after a batch ended so, with its
      // reason; the next batch, under way, sends nothing until the host answers, then its chunks.
      standby: this.connected
        ? { host: 'downbox', dir: '/a/standby', unreachable: true, lastFailure: { at: now - 40_000, reason: 'Error: downbox is not connected' }, underWay: { since: now - 30_000, stagedBytes: 7e9, sentBytes: 6.4 * 1024 ** 3 }, behindS: null }
        : { host: 'downbox', dir: '/a/standby', unreachable: true, lastFailure: { at: now - 40_000, reason: 'Error: downbox is not connected' }, underWay: { since: now - 20_000 }, behindS: null },
      witnesses: { answered: 3, of: 3, need: 2, naming: 3, unconfirmed: [], at: now },
      witnessPlaces: [{ id: 'w1', companion: true }, { id: 'w2', host: 'devbox' }, { id: 'w3', host: 'downbox' }],
      hosts: { downbox: { machine: 'm-a', role: 'standby', switchTarget: true }, devbox: { machine: 'm-b', role: null, switchTarget: false } },
      check: null, switch: null, switchOffer: null, switchResume: null, switchNeeds: null, standbyStop: null,
      takeoverOff: this.turnedOffAt ? { confirmed: false, host: 'downbox', at: this.turnedOffAt, code: 'no-note', why: NO_NOTE, turnedOff: true } : null,
      switched: this.switched ? {
        id: 's-after', from: 'm-a', fromHost: 'downbox', ledAt: new Date(now - 120_000).toISOString(), downtimeMs: 14_200,
        sessions: { moved: 4, ended: [{ title: 'Scratch', why: 'its folder is outside the data folder' }], hosts: ['downbox'] },
        agents: { moved: 2, of: 3, waiting: 1, stayed: [] },
        plugins: [{ id: 'mail', name: 'Mail', group: 'moves', host: null }, { id: 'notes', name: 'Notes', group: 'confirm', host: 'downbox', automatic: true }],
        copyBack: { host: 'downbox', state: 'waits', unreachable: true },
      } : null,
    }
  }
  async install(page: Page) {
    // The window's press: accepted (the console acts), turned off here, not confirmed by Beta box yet.
    await page.route(/\/api\/leader-hosts\/setup\/takeover-off$/, async (route) => {
      await new Promise((r) => setTimeout(r, 1_200))
      this.turnedOffAt = Date.now()
      return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ confirmed: false, host: 'downbox', at: this.turnedOffAt, code: 'takeover_unconfirmed', readBack: 'no-note', why: NO_NOTE, turnedOff: true, error: 'Turned off here, not confirmed by downbox yet.' }) })
    })
    await page.route(/\/api\/leader-hosts(\?.*)?$/, (route) => route.request().method() === 'GET'
      ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(this.facts()) })
      : route.continue())
    // Beta box runs a Walnut server for this Walnut too (its host replica): the strip lists it.
    await page.route(/\/api\/host-servers(\?.*)?$/, async (route) => {
      if (route.request().method() !== 'GET') return route.continue()
      const res = await route.fetch()
      const body = await res.json() as { hosts: Array<Record<string, unknown>> }
      if (!body.hosts.some((h) => h.hostKey === 'downbox')) {
        body.hosts.push({ hostKey: 'downbox', label: 'Beta box', settings: { enabled: true, expose: { enabled: false, provider: null, options: {} } }, view: { hostKey: 'downbox', enabled: true, phase: 'running', since: Date.now() - 60_000, server: { route: { kind: 'leader' } } } })
      }
      return route.fulfill({ response: res, json: body })
    })
  }
}

async function shot(page: Page, name: string, target?: ReturnType<Page['locator']>) {
  const dir = process.env.LEADER_AFTER_SHOTS
  if (!dir) return
  const box = target ? await target.boundingBox() : null
  await page.screenshot({ path: path.join(dir, `${name}.png`), ...(box ? { clip: box } : {}) })
}
const TAKEOVER_HERE = ['This window can change them now, except turning the takeover on. A phone only reads them.', 'Here'] as const
const CHECK_HERE = ['This window can check readiness; a ready check offers the switch.', 'Check here'] as const

/** More settings > Main Walnut's two rows of what this window may do, first in the group, drawn as its other rows are. */
async function expectWindowActs(page: Page, takeover: readonly [string, string], start: readonly [string, string]) {
  for (const [key, label, [help, value]] of [['takeover', 'Automatic takeover settings', takeover], ['switch', 'Start, resume or cancel a switch', start]] as const) {
    const row = page.getByTestId(`rh-main-acts-${key}`)
    await expect(row.locator('.settings-row-label')).toHaveText(label)
    await expect(page.getByTestId(`rh-main-acts-${key}-help`)).toHaveText(help)
    await expect(page.getByTestId(`rh-main-acts-${key}-value`)).toHaveText(value)
  }
  const rows = page.getByTestId('rh-main-walnut').locator('.settings-row')
  await expect(rows.nth(0)).toHaveAttribute('data-testid', 'rh-main-acts-takeover')
  await expect(rows.nth(1)).toHaveAttribute('data-testid', 'rh-main-acts-switch')
  await expect(rows.nth(2)).toHaveAttribute('data-testid', 'rh-main-witnesses')
  // Same row style as its neighbours: the label's font and the left edge of the Witnesses row.
  const look = (id: string) => page.getByTestId(id).locator('.settings-row-label').first().evaluate((e) => {
    const cs = getComputedStyle(e)
    return { font: `${cs.fontSize} ${cs.fontWeight}`, color: cs.color, left: Math.round(e.getBoundingClientRect().left) }
  })
  const witnesses = await look('rh-main-witnesses')
  expect(await look('rh-main-acts-takeover')).toEqual(witnesses)
  expect(await look('rh-main-acts-switch')).toEqual(witnesses)
}

/** The colour of Settings' text links (.settings-addons-link), read off a probe of that class. */
async function linkColour(page: Page): Promise<string> {
  return page.evaluate(() => {
    const probe = document.createElement('button')
    probe.className = 'settings-addons-link'
    document.querySelector('.settings-main, main, body')!.appendChild(probe)
    const c = getComputedStyle(probe).color
    probe.remove()
    return c
  })
}

/** "Your Walnut runs on": both machine names in the link colour, the focus ring there from the keyboard. */
async function expectStripLinks(page: Page) {
  const colour = await linkColour(page)
  const nameColour = (id: string) => page.getByTestId(id).locator('.pc-server-name').evaluate((e) => getComputedStyle(e).color)
  await expect.poll(() => nameColour('walnut-server-this-mac')).toBe(colour)
  expect(await nameColour('walnut-server-host:downbox')).toBe(colour)
  // The words beside a name keep their muted look.
  expect(await page.getByTestId('walnut-server-host:downbox').locator('.pc-server-short').evaluate((e) => getComputedStyle(e).color)).not.toBe(colour)
  const beta = page.getByTestId('walnut-server-host:downbox')
  await page.getByTestId('walnut-server-this-mac').focus()
  await page.keyboard.press('Tab')
  await expect(beta).toBeFocused()
  expect(await beta.evaluate((e) => e.matches(':focus-visible') && getComputedStyle(e).outlineStyle)).toBe('solid')
}

/** Closes the fixture's notification toasts (its hosts' warnings) by their own Dismiss, so a picture shows the page. */
async function closeToasts(page: Page) {
  const close = page.locator('[data-testid="notification-toast"] .notification-toast-close')
  while (await close.count()) await close.first().click()
}

async function hold(page: Page) {
  if (process.env.LEADER_VIDEO_SLOWMO) await page.waitForTimeout(2_500)
}

test.describe('Settings > Remote Hosts after a switch, at the old leader\'s window', () => {
  test.describe.configure({ mode: 'serial' })
  test.afterAll(async ({ request }) => { await resetServerHostFixture(request) })

  test('the main Walnut by its own name, the old leader with no copy promise, this window acts, the strip links to it', async ({ page, request }) => {
    const start = Date.now()
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    const stub = new AfterSwitch()
    await stub.install(page)
    // The server names its machine to this window, not on it (GET /api/config serverMachine: its own row's label after
    // a switch; tests/web/server-machine.test.ts and tests/e2e/replica-leader-name-e2e.test.ts prove the server's side).
    const routes = await openFixturePane(page, request, { folded: true, serverMachine: 'Alpha box' })
    const local = page.locator('[data-host-alias="__local__"]').first()
    // The server's own row: Alpha box, the main Walnut; never "This computer" for a machine the person is not at.
    await expect(local).toContainText('Alpha box')
    await expect(local).toContainText('Your main Walnut')
    await expect(local).not.toContainText('This computer')
    // The Overview's card of the same machine says the same.
    const overview = page.locator('[data-testid="hf-dash-card"][data-host="__local__"]')
    if (await overview.count()) {
      await expect(overview).toContainText('Alpha box')
      await expect(overview).not.toContainText('This Mac')
    }
    console.log(`video-mark ${Date.now() - start}`)
    // The old leader, not connected yet: no standby tag, no copy promised beyond that it waits for it.
    const beta = page.locator('[data-host-alias="downbox"]').first()
    await expect(beta.getByTestId('rh-row-leader-state')).toHaveText(', no copy goes there until it connects')
    await expect(beta).not.toContainText('Standby copy')
    await expect(page.getByTestId('rh-leader-hosts')).toContainText('Your main Walnut runs on Alpha box. No copy goes to Beta box until it connects.')
    await expect(page.getByTestId('rh-leader-hosts')).not.toContainText('Copy stopped')
    await shot(page, '01-not-connected')
    await beta.scrollIntoViewIfNeeded()
    await shot(page, '01b-beta-row', beta)
    await hold(page)

    // Alpha box's own host row (the one a switch back needs) is no row of its own: no row, no Overview card. The main
    // Walnut's Details say how other machines reach it, with an Edit and no Remove, and the Walnut that row runs.
    await expect(page.locator('[data-host-alias="devbox"]')).toHaveCount(0)
    await expect(page.locator('[data-testid="hf-dash-card"][data-host="devbox"]')).toHaveCount(0)
    const more = local.getByRole('button', { name: 'More for Alpha box' })
    await local.scrollIntoViewIfNeeded()
    await more.click()
    await page.getByRole('menuitem', { name: 'Details' }).click()
    // The Details open under the row, outside its own element.
    const reached = page.getByTestId('rh-details-part-reached')
    await expect(reached).toContainText('Reached from other machines')
    await expect(reached).toContainText('dev@alpha.example.com')
    if ((await reached.getAttribute('aria-expanded')) !== 'true') await reached.click()
    const own = page.getByTestId('own-host-row')
    await expect(own).toContainText('Kept for a switch: the next main Walnut reaches this machine by it.')
    await expect(own.getByTestId('own-host-row-address')).toHaveText('dev@alpha.example.com')
    await expect(own.getByRole('button', { name: /Remove|Turn off/ })).toHaveCount(0)
    await own.scrollIntoViewIfNeeded()
    await shot(page, '01c-own-row', own)
    await hold(page)
    await own.getByTestId('own-host-row-edit').click()
    await expect(own.getByTestId('own-host-row-edit')).toHaveText('Done')
    // A blank hostname holds every host save of the page: Done waits, the field says why, Cancel puts it back.
    const hostname = own.locator('#own-row-hostname')
    await hostname.fill('')
    await expect(own.getByTestId('own-host-row-edit')).toHaveAttribute('aria-disabled', 'true')
    await expect(own).toContainText('Type the hostname other machines reach this machine by.')
    await own.getByTestId('own-host-row-cancel').click()
    await expect(own.getByTestId('own-host-row-fields')).toHaveCount(0)
    await expect(own.getByTestId('own-host-row-address')).toHaveText('dev@alpha.example.com')
    const puts = routes.callsTo('PUT', '/api/config').length
    await own.getByTestId('own-host-row-edit').click()
    const port = own.locator('#own-row-port')
    await port.fill('2222')
    await port.press('Tab')
    // Saved as an SSH host is: the row stays in config.yaml, its port changed.
    const put = (await routes.nth('PUT', '/api/config', puts + 1)).body as { hosts: Record<string, Record<string, unknown>> }
    expect(put.hosts.devbox).toMatchObject({ hostname: 'alpha.example.com', port: 2222 })
    await own.getByTestId('own-host-row-edit').click()
    await expect(own.getByTestId('own-host-row-address')).toHaveText('dev@alpha.example.com:2222')
    await shot(page, '01d-own-row-edited', own)
    await hold(page)
    // The Walnut that row runs and its tunnel: a part of its own, under the address.
    await page.getByTestId('rh-details-part-reached-walnut').click()
    await expect(page.locator('[data-part="reached-walnut"]')).toContainText('Walnut on this host')
    await expect(page.locator('[data-part="reached-walnut"]')).toContainText('alpha-tunnel.example.dev')
    // Every folded part names the server's machine as the row does, never "This Mac" or "this computer".
    await expect(page.locator('[data-part="status"] [data-row="connection"]').first()).toContainText(/^ConnectionAlpha box/)
    await expect(page.locator('[data-part="reached-walnut"]')).toContainText('A browser there reaches Alpha box.')
    // The words the web makes; a sentence the server wrote (the host server's notice, core/host-server/manager.ts
    // olderNotice, here the fixture's stand-in) keeps the server's own words, unchanged by this (leader-switch-hosts.md).
    for (const part of ['status', 'this-host', 'reached', 'reached-walnut']) {
      const t = (await page.locator(`[data-part="${part}"]`).first().textContent() ?? '').replace('It runs an older build than this computer.', '')
      expect(t, part).not.toMatch(/\b(?:[Tt]his (?:Mac|computer)|[Yy]our Mac)\b/)
    }
    await page.locator('[data-part="status"]').first().scrollIntoViewIfNeeded()
    await shot(page, '01f-status-named', page.locator('[data-part="status"]').first())
    await page.locator('[data-part="reached-walnut"]').scrollIntoViewIfNeeded()
    await shot(page, '01g-walnut-named', page.locator('[data-part="reached-walnut"]'))
    await hold(page)
    await page.locator('[data-part="reached"]').scrollIntoViewIfNeeded()
    await shot(page, '01e-own-row-walnut', page.locator('[data-part="reached"]'))
    await hold(page)
    await more.click()
    await page.getByRole('menuitem', { name: /details/i }).click()
    await expect(own).toHaveCount(0)

    // This window acts at the main Walnut: the takeover's switch is there to turn off; the rules name Alpha box.
    const toggle = page.getByTestId('remote-hosts-more-toggle')
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
    await page.getByTestId('rh-main-takeover').scrollIntoViewIfNeeded()
    await expect(page.getByTestId('rh-main-takeover-help')).toHaveText('On: Beta box takes over 10 min after your main Walnut is gone. You can turn it off here, but not back on.')
    await expect(page.getByTestId('rh-main-takeover-switch')).toBeEnabled()
    await expect(page.getByTestId('rh-main-ends')).toContainText('shutting Alpha box down')
    // Above the witnesses, what this window may do: change the takeover here; check readiness (no fresh ready check yet).
    await expectWindowActs(page, TAKEOVER_HERE, CHECK_HERE)
    await shot(page, '02-main-walnut', page.getByTestId('rh-main-walnut'))
    await hold(page)
    // ... and turns it off: turned off here, Beta box has not confirmed (it holds no copy and runs no watch yet).
    await page.getByTestId('rh-main-takeover').getByRole('switch').click()
    await expect(page.getByTestId('rh-main-takeover-help')).toHaveText('Turning it off, then asking Beta box to confirm...')
    await expect(page.getByTestId('rh-main-takeover-word')).toHaveText('Still active')
    await expect(page.getByTestId('rh-main-takeover-help')).toHaveText("Turned off here. Beta box hasn't confirmed yet, so it may still take over.")
    await expect(page.getByTestId('rh-main-takeover-switch')).not.toBeChecked()
    // Off from here: no window turns it on again, so this window now only reads the takeover's settings.
    await expectWindowActs(page, ['This window reads them: it cannot turn the takeover on now.', 'Read only'], CHECK_HERE)
    await hold(page)
    // After the hold: the switch's own slide has ended.
    await shot(page, '02b-turned-off', page.getByTestId('rh-main-walnut'))

    // Beta box dialed in: the copy goes back to it, said in its row (the page reads its facts every 15 s). The
    // Overview's card of Beta box keeps its last read here: a test server cannot read the stand-in host.
    stub.connected = true
    await hostFixture(request, { action: 'set-status', host: 'downbox', phase: 'connected' })
    await expect(beta.getByTestId('rh-row-leader-state')).toHaveText(', sending the first copy', { timeout: 30_000 })
    await expect(beta).toContainText('Standby copy')
    await expect(page.getByTestId('rh-leader-hosts')).toContainText('Sending the first copy to Beta box: 6.4 GB sent so far.')
    await beta.scrollIntoViewIfNeeded()
    await shot(page, '03-copying-line', page.getByTestId('rh-leader-hosts'))
    await shot(page, '03-copying', beta)
    await hold(page)

    // Phones & Cloud: Alpha box is main, a link to its row; Beta box is copying.
    await page.getByTestId('settings-nav-devices').click()
    const main = page.getByTestId('walnut-server-this-mac')
    // Drawn first with the window's last answer: never "This Mac" while its own read is on its way.
    await main.waitFor({ state: 'attached' })
    expect(await main.textContent()).toContain('Alpha box')
    await expect(main).toContainText('Alpha box')
    await expect(main).toContainText('main')
    await expect(page.getByTestId('walnut-server-host:downbox')).toContainText('copying')
    await shot(page, '04-strip', page.getByTestId('walnut-servers'))
    await expectStripLinks(page)
    await hold(page)
    await main.click()
    await local.waitFor({ state: 'attached' })
    expect(await local.textContent()).not.toMatch(/This (?:computer|Mac)/)
    await expect(page.getByTestId('settings-nav-remote-hosts')).toHaveAttribute('aria-current', /page|true/)
    await expect(local).toBeInViewport()
    await hold(page)

    // A phone reads the same and acts on nothing: the help names where to move it, the takeover's switch is off.
    stub.phone = true
    await page.getByTestId('settings-nav-devices').click()
    await page.getByTestId('settings-nav-remote-hosts').click()
    await expect(page.getByTestId('rh-leader-hosts')).toContainText('To move it, open Remote Hosts in Walnut on Alpha box.', { timeout: 30_000 })
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
    await page.getByTestId('rh-main-takeover').scrollIntoViewIfNeeded()
    await expect(page.getByTestId('rh-main-takeover-switch')).toBeDisabled()
    // A phone reads, and says nothing of what a window may do (the design's phone frames have no such rows).
    await expect(page.getByTestId('rh-main-acts-takeover')).toHaveCount(0)
    await expect(page.getByTestId('rh-main-acts-switch')).toHaveCount(0)
    await shot(page, '05-phone', page.getByTestId('rh-main-walnut'))
    await hold(page)
    expect(errors).toEqual([])
  })

  test('at 390 wide: the two rows of what this window may do and the strip\'s links fit the window', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    const stub = new AfterSwitch()
    stub.connected = true
    await stub.install(page)
    await openFixturePane(page, request, { folded: true, serverMachine: 'Alpha box' })
    // The phone layout opens the list of panes first: open the pane wide, then narrow the window.
    await page.setViewportSize({ width: 390, height: 844 })
    const toggle = page.getByTestId('remote-hosts-more-toggle')
    await toggle.scrollIntoViewIfNeeded()
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
    const group = page.getByTestId('rh-main-walnut')
    await group.scrollIntoViewIfNeeded()
    await expectWindowActs(page, TAKEOVER_HERE, CHECK_HERE)
    // Inside the window: each row, its help and its value; nothing wider than the window.
    for (const key of ['takeover', 'switch']) {
      for (const id of [`rh-main-acts-${key}`, `rh-main-acts-${key}-help`, `rh-main-acts-${key}-value`]) {
        const b = (await page.getByTestId(id).boundingBox())!
        expect(b.x, id).toBeGreaterThanOrEqual(0)
        expect(b.x + b.width, id).toBeLessThanOrEqual(390)
      }
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    const dir = process.env.LEADER_AFTER_SHOTS
    // The window as the phone shows it, the group's head at its top (the group is taller than the window).
    await group.evaluate((e) => e.scrollIntoView({ block: 'start' }))
    await closeToasts(page)
    await expect(page.getByTestId('rh-main-acts-switch')).toBeInViewport()
    if (dir) await page.screenshot({ path: path.join(dir, '07-main-walnut-390.png') })

    // Phones & Cloud at the same width, as a phone goes there: back to the list of panes, then its item.
    await page.locator('.phone-topbar').getByRole('button', { name: 'Back' }).click()
    await page.getByTestId('settings-nav-devices').click()
    await expect(page.getByTestId('walnut-server-host:downbox')).toContainText('copying')
    const strip = page.getByTestId('walnut-servers')
    await strip.scrollIntoViewIfNeeded()
    await closeToasts(page)
    // The pane settles inside the window once the narrow layout has slid it in.
    await expect.poll(async () => (await strip.boundingBox())!.x).toBeGreaterThanOrEqual(0)
    const sb = (await strip.boundingBox())!
    expect(sb.x + sb.width).toBeLessThanOrEqual(390)
    if (dir) await page.screenshot({ path: path.join(dir, '08-strip-390.png'), clip: { x: 0, y: 0, width: 390, height: Math.min(844, sb.y + sb.height + 80) } })
    await expectStripLinks(page)
    expect(errors).toEqual([])
  })

  test('just after the switch: Switched under Hosts, what moved under the main row, until it is closed', async ({ page, request }) => {
    const start = Date.now()
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    const stub = new AfterSwitch()
    stub.switched = true
    await stub.install(page)
    await openFixturePane(page, request, { folded: true, serverMachine: 'Alpha box' })
    const line = page.getByTestId('rh-leader-hosts')
    await expect(line).toContainText('Switched')
    await expect(line).toContainText(new RegExp(String.raw`Your main Walnut runs on Alpha box since \d{1,2}:\d{2}\s?[AP]M\. Walnut was down 14 s\.`))
    const result = page.getByTestId('rh-switched-panel')
    await expect(page.getByTestId('rh-switched-title')).toHaveText(/^Switched to Alpha box at \d{1,2}:\d{2}\s?[AP]M$/)
    // It came by itself, no press opened it: the focus stays where the person had it.
    await page.waitForTimeout(300)
    expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="rh-switched-panel"]'))).toBe(false)
    console.log(`video-mark ${Date.now() - start}`)
    await expect(page.getByTestId('rh-switched-moves')).toContainText('The CEO and your routines (4 sessions in the data folder); the Mail plugin runs here now. Leads and VPs: 2 of 3 moved, 1 still moving.')
    await expect(page.getByTestId('rh-switched-moves')).toContainText('Moving')
    await expect(page.getByTestId('rh-switched-stays')).toContainText('Sessions on Beta box.')
    await expect(page.getByTestId('rh-switched-confirm')).toContainText('The Notes plugin is placed on Beta box by Automatic; it runs here until Beta box reports it running.')
    await expect(page.getByTestId('rh-switched-attention')).toContainText('Scratch ended: its folder is outside the data folder; its transcript stays on Beta box. Copying back starts when Beta box reconnects.')
    await expect(page.getByTestId('rh-switched-attention')).toContainText('2 items')
    await expect(page.getByTestId('rh-switched-agents')).toHaveAttribute('href', '/settings#cloud')
    await result.scrollIntoViewIfNeeded()
    await shot(page, '06-switched', result)
    await hold(page)
    // Close only hides it: the line says what is true now again, and the result stays closed.
    await page.getByTestId('rh-switched-close').click()
    await expect(result).toHaveCount(0)
    await expect(line).not.toContainText('Switched')
    await expect(line).toContainText('Your main Walnut runs on Alpha box.')
    await page.getByTestId('settings-nav-remote-hosts').click()
    await expect(page.getByTestId('rh-switched-panel')).toHaveCount(0)
    expect(errors).toEqual([])
  })
})
