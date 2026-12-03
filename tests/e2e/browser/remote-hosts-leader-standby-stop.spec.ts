/**
 * The standby copy's own part in its host's Details, its Stop..., and the guarded Remove of that host, by real clicks at
 * the Mac app's window size (leader/StandbyCopyEntry.tsx, StandbyRemoveConfirm.tsx, row-locks.ts): while Alpha box
 * (devbox) keeps the copy, Turn off and its Walnut wait for a stop, and its Remove unlocks only after a read back; a read
 * back that cannot show it safe stops nothing, says why in red, and offers Read back again. The server's answers are
 * stand-ins routed in the page (GET /api/leader-hosts, POST /api/leader-hosts/setup/stop); the stop itself (the takeover
 * off, the read back of the watch's notes, `standby` removed) is the route test's and the rehearsal's. The fleet is the
 * sweep's fixture. LEADER_STOP_SHOTS=<dir> keeps a screenshot of each state. WebKit: `PW_WEBKIT=1 ... --project=webkit`.
 */
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { resetServerHostFixture } from './host-problems-fixture-helpers'
import { openFixturePane } from './remote-hosts-every-button-helpers'

test.setTimeout(180_000)
test.use({ viewport: { width: 1512, height: 920 }, video: 'on' })

type Json = Record<string, unknown>
/** The server's sentence names the host by its alias; the page says it by its code, in the row's name. */
const WHY = "no witness this server reaches holds a check of devbox's watch (none answered, or it left none)"
const PAGE_WHY = "no witness this server reaches holds a check of Alpha box's watch (none answered, or it left none)"

class LeaderStub {
  stopped = false
  stops = 0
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
        if (this.stops <= this.refuse) {
          return route.fulfill(json(409, { stopped: false, host: 'devbox', at: Date.now(), code: 'standby_unconfirmed', readBack: 'no-note', why: WHY, takeoverTurnedOff: false, error: `Can't confirm it is safe to stop the standby copy: ${WHY}. Nothing was stopped.` }))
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
async function shot(page: Page, name: string, target?: ReturnType<Page['locator']>) {
  const dir = process.env.LEADER_STOP_SHOTS
  if (!dir) return
  if (target) await target.screenshot({ path: path.join(dir, `${name}.png`) })
  else await page.screenshot({ path: path.join(dir, `${name}.png`) })
}
async function openMenu(page: Page) {
  await row(page).getByTestId('rh-row-more').click()
  await expect(page.getByRole('menuitem', { name: /details$/i })).toBeVisible()
}

test.describe('Settings > Remote Hosts: stopping the standby copy', () => {
  test.describe.configure({ mode: 'serial' })
  test.afterAll(async ({ request }) => { await resetServerHostFixture(request) })

  test('its Details: the copy\'s part, Stop..., a read back that cannot show it safe, Read back again, stopped', async ({ page, request }) => {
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
    await expect(page.getByTestId('rh-standby-takeover-devbox')).toContainText('It can take over by itself')
    await expect(page.getByTestId('rh-standby-stop-row-devbox')).toContainText('Turns off any takeover, then waits for a read back: none will start, run or wait. Then copies stop.')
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
    // The read back could not show it safe: red, why, nothing stopped, and Read back again.
    await expect(confirm).toContainText(`Can't confirm it is safe to stop the standby copy: ${PAGE_WHY}. Nothing was stopped.`)
    await expect(page.getByTestId('rh-standby-stop-confirm-devbox-remove')).toHaveText('Read back again')
    await shot(page, '02-stop-unconfirmed')
    await page.getByTestId('rh-standby-stop-confirm-devbox-remove').click()
    // It went through: the confirm closes, the entry says when, the part is gone, Turn off is back.
    await expect(confirm).toHaveCount(0)
    await expect(page.getByTestId('rh-standby-entry-devbox')).toContainText(/Stopped at \d{1,2}:\d{2}\s?[AP]M: no takeover will start from it\. The copy stays here until you delete it\./)
    await expect(page.getByTestId('rh-standby-stop-row-devbox')).toHaveCount(0)
    await shot(page, '03-stopped')
    await openMenu(page)
    await expect(item(page, 'Turn off')).toBeEnabled()
    await page.keyboard.press('Escape')
    expect(stub.stops).toBe(2)
    expect(errors).toEqual([])
  })

  test('Remove of the standby copy\'s host: locked until a read back stops the copy, then unlocked', async ({ page, request }) => {
    const stub = new LeaderStub()
    await stub.install(page)
    await openFixturePane(page, request)
    await openMenu(page)
    await item(page, 'Remove').click()
    const confirm = page.getByTestId('rh-standby-remove')
    await expect(confirm).toContainText('Remove Alpha box?')
    await expect(confirm).toContainText('It holds your standby copy and witness 2. Remove unlocks after a read back: no takeover will start, run or wait.')
    await expect(page.getByTestId('rh-standby-remove-witness')).toHaveText('Then 2 of 3 witnesses are left: losing one more can cost Walnut its permission to write.')
    await expect(page.getByTestId('rh-standby-remove-remove')).toBeDisabled()
    await page.getByTestId('rh-standby-remove-read-back').click()
    await expect(page.getByTestId('rh-standby-remove-refused')).toHaveText(`Can't confirm it is safe to remove Alpha box: ${PAGE_WHY}. Nothing was stopped.`)
    await expect(page.getByTestId('rh-standby-remove-read-back')).toHaveText('Read back again')
    await expect(page.getByTestId('rh-standby-remove-remove')).toBeDisabled()
    await shot(page, '04-remove-locked', confirm)
    await page.getByTestId('rh-standby-remove-read-back').click()
    // The copy stopped: Remove unlocks, the read back key goes, the witness line stays.
    await expect(page.getByTestId('rh-standby-remove-remove')).toBeEnabled()
    await expect(page.getByTestId('rh-standby-remove-read-back')).toHaveCount(0)
    await expect(confirm).toContainText('The standby copy stopped: no takeover will start from it.')
    await shot(page, '05-remove-unlocked', confirm)
    // Cancel: nothing removed (the fixture keeps its host).
    await page.getByTestId('rh-standby-remove-cancel').click()
    await expect(confirm).toHaveCount(0)
    await expect(row(page)).toBeVisible()
  })
})
