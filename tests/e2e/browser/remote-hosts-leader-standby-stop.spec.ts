/**
 * The standby copy's own part in its host's Details, its Stop..., and the guarded Remove of that host, by real clicks at
 * the Mac app's window size (leader/StandbyCopyEntry.tsx, StandbyRemoveConfirm.tsx, row-locks.ts): while Alpha box
 * (devbox) keeps the copy, Turn off and its Walnut wait for a stop, and its Remove unlocks only once its "Stop the copy"
 * went through; one that does not stops no copy, says why in the row's error line and what still runs, and the same
 * key tries again. Every stop names the host it was confirmed for (`host`). The server's answers are
 * stand-ins routed in the page (GET /api/leader-hosts, POST /api/leader-hosts/setup/stop); the stop itself (the takeover
 * off, the read back of the watch's notes, `standby` removed) is the route test's and the rehearsal's. The fleet is the
 * sweep's fixture. LEADER_STOP_SHOTS=<dir> keeps a screenshot of each state. WebKit: `PW_WEBKIT=1 ... --project=webkit`.
 */
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { resetServerHostFixture } from './host-problems-fixture-helpers'
import { openFixturePane } from './remote-hosts-every-button-helpers'

test.setTimeout(180_000)
// LEADER_VIDEO_SLOWMO=<ms> slows each action, for a proof video a person can follow.
test.use({ viewport: { width: 1512, height: 920 }, video: 'on', launchOptions: { slowMo: Number(process.env.LEADER_VIDEO_SLOWMO) || 0 } })

type Json = Record<string, unknown>
/** The server's sentence names the host by its alias; the page says it by its code, in the row's name. */
const WHY = "none of the witnesses that answered has a check from devbox's watch (it may not be running there)"
const PAGE_WHY = "none of the witnesses that answered has a check from Alpha box's watch (it may not be running there)"
/** The red line of the refused stop: what did not happen, the read back's detail, what this server did, what still runs. */
const REFUSED = `Not stopped: Alpha box has not confirmed it won't take over (${PAGE_WHY}). Your main Walnut turned the automatic takeover off for it. The copy still runs.`

class LeaderStub {
  stopped = false
  stops = 0
  /** The host each stop named (the server refuses one kept elsewhere by now). */
  stopHosts: unknown[] = []
  /** How many stops answer 409 before one goes through. */
  refuse = 1
  facts(): Json {
    const now = Date.now()
    return {
      on: true, canAct: true, at: now,
      section: { ok: true, relayCommit: false, takeover: null, takeoverRefusal: 'one-way' },
      here: { machine: 'm-a', name: 'home-mac', leads: true, permit: { state: 'leading', mayAct: true, remainingMs: 55_000 } },
      standby: this.stopped ? null : { host: 'devbox', dir: '/srv/standby', held: { batch: 3, takenAt: new Date(now).toISOString() }, landedAt: now - 2_000, behindS: 12 },
      witnesses: { answered: 3, of: 3, need: 2, naming: 3, unconfirmed: [], at: now },
      witnessPlaces: [{ id: 'w1', companion: true }, { id: 'w2', host: 'devbox' }, { id: 'w3', host: 'downbox' }],
      hosts: { devbox: { machine: 'm-b', role: this.stopped ? null : 'standby', switchTarget: !this.stopped } },
      check: null, switch: null, switchOffer: null, switchResume: null, switchNeeds: null,
      standbyStop: this.stopped ? { stopped: true, host: 'devbox', at: now - 1_000, readBack: new Date(now - 30_000).toISOString() } : null,
      // A refused stop turned the takeover off here: the server keeps that read back as the takeover's last.
      takeoverOff: !this.stopped && this.stops > 0 ? { confirmed: false, host: 'devbox', at: now - 1_000, code: 'no-note', why: WHY, turnedOff: true } : null,
    }
  }
  async install(page: Page) {
    const json = (status: number, body: unknown) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })
    await page.route(/\/api\/leader-hosts(\/.*)?(\?.*)?$/, async (route) => {
      const req = route.request()
      const p = new URL(req.url()).pathname
      if (req.method() === 'GET' && p === '/api/leader-hosts') return route.fulfill(json(200, this.facts()))
      if (req.method() === 'POST' && p === '/api/leader-hosts/setup/stop') {
        this.stops++
        this.stopHosts.push((req.postDataJSON() as { host?: unknown } | null)?.host)
        if (this.stops <= this.refuse) {
          return route.fulfill(json(409, { stopped: false, host: 'devbox', at: Date.now(), code: 'standby_unconfirmed', readBack: 'no-note', why: WHY, takeoverTurnedOff: true, error: `Not stopped: devbox has not confirmed it won't take over (${WHY}). Your main Walnut turned the automatic takeover off for it. The copy still runs.` }))
        }
        this.stopped = true
        return route.fulfill(json(200, { stopped: true, host: 'devbox', at: Date.now(), readBack: new Date().toISOString() }))
      }
      return route.continue()
    })
  }
}

const row = (page: Page) => page.locator('[data-host-alias="devbox"]').first()
const item = (page: Page, name: string) => page.getByRole('menuitem', { name, exact: true })
/** The page, or the box around `targets` (a confirm row and the error line drawn under it). */
async function shot(page: Page, name: string, ...targets: Array<ReturnType<Page['locator']>>) {
  const dir = process.env.LEADER_STOP_SHOTS
  if (!dir) return
  const boxes = (await Promise.all(targets.map((t) => t.boundingBox()))).filter((b) => b !== null)
  if (!boxes.length) { await page.screenshot({ path: path.join(dir, `${name}.png`) }); return }
  const x = Math.min(...boxes.map((b) => b.x)); const y = Math.min(...boxes.map((b) => b.y))
  const clip = { x, y, width: Math.max(...boxes.map((b) => b.x + b.width)) - x, height: Math.max(...boxes.map((b) => b.y + b.height)) - y }
  await page.screenshot({ path: path.join(dir, `${name}.png`), clip })
}
async function openMenu(page: Page) {
  await row(page).getByTestId('rh-row-more').click()
  await expect(page.getByRole('menuitem', { name: /details$/i })).toBeVisible()
}

test.describe('Settings > Remote Hosts: stopping the standby copy', () => {
  test.describe.configure({ mode: 'serial' })
  test.afterAll(async ({ request }) => { await resetServerHostFixture(request) })

  test('its Details: the copy\'s part, Stop..., a stop that cannot show it safe, the same key again, stopped', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    const stub = new LeaderStub()
    await stub.install(page)
    await openFixturePane(page, request)
    // The menu: Turn off waits for a stop, with why; Edit stays.
    await openMenu(page)
    await expect(item(page, 'Turn off')).toBeDisabled()
    await expect(page.getByTestId('wn-context-menu-reason').filter({ hasText: 'Holds your standby copy: stop the copy first, in its Details (Stop...).' })).toBeVisible()
    await expect(item(page, 'Edit')).toBeEnabled()
    await item(page, 'Details').click()
    const details = page.locator('[data-testid="rh-details"][data-host="devbox"]')
    await details.getByRole('button', { name: /^This host/ }).click()
    await expect(page.getByTestId('rh-standby-entry-devbox')).toContainText('Kept here: 12 s behind, in /srv/standby.')
    // The takeover row says Off once, in its help: no word beside it.
    await expect(page.getByTestId('rh-standby-takeover-devbox')).toContainText('It can take over by itselfOff. Not available: Alpha box would take over for good')
    await expect(page.getByTestId('rh-standby-stop-row-devbox')).toContainText('Turns the automatic takeover off, checks that none will start from the copy, then stops copying.')
    await expect(page.getByTestId('rh-standby-loses-devbox')).toContainText('If you stop it')
    await expect(page.getByTestId('rh-standby-loses-devbox')).toContainText('No machine can take over and no switch is possible until a new first copy is whole.')
    const toggle = page.getByTestId('host-server-enabled-devbox')
    if (await toggle.isChecked()) {
      await expect(toggle).toBeDisabled()
      await expect(page.getByTestId('host-server-held-devbox')).toHaveText('Turning it off waits until the standby copy is stopped (Stop... below): it would end the copy too.')
    }
    await page.getByTestId('rh-standby-stop-row-devbox').scrollIntoViewIfNeeded()
    await shot(page, '01-standby-details')

    // Stop...: the question with what stopping loses.
    await page.getByTestId('rh-standby-stop-devbox').click()
    const confirm = page.getByTestId('rh-standby-stop-confirm-devbox')
    await expect(confirm).toContainText('Stop the standby copy on Alpha box?')
    await expect(confirm).toContainText('No machine can take over')
    await page.getByTestId('rh-standby-stop-confirm-devbox-remove').click()
    // The read back could not show it safe: the row's error line says why and what still runs; the same key tries again.
    // The row's shared error line, drawn under the confirm row (SettingsRow `error`, role alert).
    await expect(page.getByTestId('rh-standby-stop-confirm-devbox-error')).toHaveText(REFUSED)
    // The takeover row says the same: off here, not confirmed there.
    await expect(page.getByTestId('rh-standby-takeover-devbox')).toContainText('Turned off here. Still active until Alpha box reads back that it will not start a takeover.')
    await expect(page.getByTestId('rh-standby-stop-confirm-devbox-remove')).toHaveText('Stop the copy')
    // While the confirm asks, it says what stopping loses: the row below that says it too waits.
    await expect(page.getByTestId('rh-standby-loses-devbox')).toHaveCount(0)
    await shot(page, '02-stop-unconfirmed')
    await page.getByTestId('rh-standby-stop-confirm-devbox-remove').click()
    // It went through: the confirm closes, the entry says when, the part is gone, Turn off is back.
    await expect(confirm).toHaveCount(0)
    await expect(page.getByTestId('rh-standby-entry-devbox')).toContainText(/Stopped at \d{1,2}:\d{2}\s?[AP]M: no takeover will start from it\. The copy stays here until you delete it\. To keep a copy again, set standby in config\.yaml\./)
    await expect(page.getByTestId('rh-standby-stop-row-devbox')).toHaveCount(0)
    // The focus lands on what the stop did (its words, not the whole row), in sight.
    await expect(page.getByTestId('rh-standby-stopped-devbox')).toBeFocused()
    await expect(page.getByTestId('rh-standby-stopped-devbox')).toBeInViewport()
    await shot(page, '03-stopped')
    await openMenu(page)
    await expect(item(page, 'Turn off')).toBeEnabled()
    await page.keyboard.press('Escape')
    expect(stub.stopHosts).toEqual(['devbox', 'devbox'])
    expect(errors).toEqual([])
  })

  test('Remove of the standby copy\'s host: locked until its Stop the copy went through, then unlocked, then removed', async ({ page, request }) => {
    const stub = new LeaderStub()
    await stub.install(page)
    await openFixturePane(page, request)
    await openMenu(page)
    await item(page, 'Remove').click()
    const confirm = page.getByTestId('rh-standby-remove')
    await expect(confirm).toContainText('Remove Alpha box?')
    await expect(confirm).toContainText('It holds your standby copy and witness 2. Remove unlocks once the copy is stopped: Stop the copy turns the automatic takeover off, checks that none will start, then stops copying.')
    await expect(page.getByTestId('rh-standby-remove-witness')).toHaveText('Then 2 of 3 witnesses are left: losing one more can cost Walnut its permission to write.')
    await expect(page.getByTestId('rh-standby-remove-remove')).toBeDisabled()
    await expect(page.getByTestId('rh-standby-remove-stop')).toHaveText('Stop the copy')
    await page.getByTestId('rh-standby-remove-stop').click()
    await expect(page.getByTestId('rh-standby-remove-refused')).toHaveText(REFUSED)
    await expect(page.getByTestId('rh-standby-remove-stop')).toHaveText('Stop the copy')
    await expect(page.getByTestId('rh-standby-remove-remove')).toBeDisabled()
    await shot(page, '04-remove-locked', confirm, page.getByTestId('rh-standby-remove-refused'))
    await page.getByTestId('rh-standby-remove-stop').click()
    // The copy stopped: Remove unlocks, the stop key goes, the witness line stays.
    await expect(page.getByTestId('rh-standby-remove-remove')).toBeEnabled()
    await expect(page.getByTestId('rh-standby-remove-stop')).toHaveCount(0)
    // The focus lands on Cancel, never on the red Remove the stop unlocked.
    await expect(page.getByTestId('rh-standby-remove-cancel')).toBeFocused()
    expect(stub.stopHosts).toEqual(['devbox', 'devbox'])
    await expect(confirm).toContainText('The standby copy stopped: no takeover will start from it.')
    await shot(page, '05-remove-unlocked', confirm)
    // Cancel: nothing removed.
    await page.getByTestId('rh-standby-remove-cancel').click()
    await expect(confirm).toHaveCount(0)
    await expect(row(page)).toBeVisible()
    // Asked again once the copy stopped: any host's confirm (it holds no copy now), and Remove goes through (afterAll
    // puts the fixture's host back).
    await openMenu(page)
    await item(page, 'Remove').click()
    await expect(confirm).toHaveCount(0)
    const plain = page.getByTestId('rh-row-confirm')
    await expect(plain).toContainText('Remove Alpha box?')
    // The removal is the hosts section saved without it (the fixture's fleet still lists the machine, so its row stays).
    const saved = page.waitForResponse((r) => r.request().method() === 'PUT' && new URL(r.url()).pathname === '/api/config'
      && !Object.prototype.hasOwnProperty.call((r.request().postDataJSON() as { hosts?: Record<string, unknown> } | null)?.hosts ?? { devbox: 1 }, 'devbox'))
    await page.getByTestId('rh-row-confirm-remove').click()
    expect((await saved).status()).toBe(200)
    await expect(plain).toHaveCount(0)
    // The page reads its config again after the save: the fixture's routes end quietly with the page.
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    expect(stub.stopHosts).toEqual(['devbox', 'devbox'])
  })
})
