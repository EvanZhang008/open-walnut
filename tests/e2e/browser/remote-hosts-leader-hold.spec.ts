/**
 * While a leader switch runs, Settings > Remote Hosts holds the keys of every host the switch needs (leader/row-locks.ts,
 * server core/leader/switch/switch-host-needs.ts): the host it goes to and each host keeping one of its witnesses keep
 * Edit, Turn off, Remove and "Walnut on this host" disabled, each with why under it; a host it does not need, and every
 * host once the switch ends, has them back. By real clicks at the Mac app's window size. The server's answer is a
 * stand-in routed in the page (GET /api/leader-hosts); the server's own refusal of those writes is the route test's
 * (tests/web/routes/switch-host-guard.test.ts) and the rehearsal's. The fleet is the sweep's fixture: devbox ("Alpha
 * box", the standby the switch goes to) and downbox ("Beta box", keeping witness 3). LEADER_HOLD_SHOTS=<dir> keeps a
 * screenshot of each state. WebKit: `PW_WEBKIT=1 ... --project=webkit`.
 */
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { resetServerHostFixture } from './host-problems-fixture-helpers'
import { openFixturePane } from './remote-hosts-every-button-helpers'

test.setTimeout(180_000)
// LEADER_VIDEO_SLOWMO=<ms> slows each action, for a proof video a person can follow.
test.use({ viewport: { width: 1512, height: 920 }, video: 'on', launchOptions: { slowMo: Number(process.env.LEADER_VIDEO_SLOWMO) || 0 } })

type Json = Record<string, unknown>

function facts(running: boolean): Json {
  const now = Date.now()
  return {
    on: true, canAct: true, at: now,
    section: { ok: true, relayCommit: false, takeover: null, takeoverRefusal: null },
    here: { machine: 'm-a', name: 'home-mac', leads: true, permit: { state: 'leading', mayAct: true, remainingMs: 55_000 } },
    standby: { host: 'devbox', dir: '/srv/standby', held: { batch: 3, takenAt: new Date(now).toISOString() }, landedAt: now - 2_000, behindS: 2 },
    witnesses: { answered: 3, of: 3, need: 2, naming: 3, unconfirmed: [], at: now },
    witnessPlaces: [{ id: 'w1', companion: true }, { id: 'w2', host: 'devbox' }, { id: 'w3', host: 'downbox' }],
    hosts: { devbox: { machine: 'm-b', role: 'standby', switchTarget: true }, downbox: { role: null, switchTarget: false } },
    check: null, switchOffer: null, switchResume: null,
    switch: running ? {
      id: '20261203T094500-abc123', to: 'm-b', host: 'devbox', step: 'handover', running: true, cancellable: true, committed: false, cancelAsked: false,
      startedAt: new Date(now - 5_000).toISOString(), startedBy: { machine: 'm-a', via: 'window' }, rollbackWhy: null, refused: null, last: { step: 'handover', at: new Date(now).toISOString() },
    } : null,
    switchNeeds: running ? { devbox: { target: true, witnesses: ['w2'] }, downbox: { witnesses: ['w3'] } } : null,
  }
}

class LeaderStub {
  running = true
  async install(page: Page) {
    await page.route(/\/api\/leader-hosts(\/.*)?(\?.*)?$/, async (route) => {
      const req = route.request()
      if (req.method() !== 'GET' || new URL(req.url()).pathname !== '/api/leader-hosts') return route.continue()
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(facts(this.running)) })
    })
  }
}

const row = (page: Page, alias: string) => page.locator(`[data-host-alias="${alias}"]`).first()
const item = (page: Page, name: string) => page.getByRole('menuitem', { name, exact: true })

async function shot(page: Page, name: string) {
  const dir = process.env.LEADER_HOLD_SHOTS
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`) })
}

async function openMenu(page: Page, alias: string) {
  await row(page, alias).getByTestId('rh-row-more').click()
  // "Details", or "Hide details" while they are open.
  await expect(page.getByRole('menuitem', { name: /details$/i })).toBeVisible()
}

test.describe('Settings > Remote Hosts: the hosts a running switch needs', () => {
  test.describe.configure({ mode: 'serial' })
  test.afterAll(async ({ request }) => { await resetServerHostFixture(request) })

  test('a witness host and the target hold Edit, Turn off, Remove and their Walnut, each with why; back once it ends', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    const stub = new LeaderStub()
    await stub.install(page)
    await openFixturePane(page, request)
    await expect(page.getByTestId('rh-leader-hosts-state')).toContainText('Switching', { timeout: 20_000 })

    // Beta box keeps witness 3: its keys wait, with why under each; Details stays.
    await openMenu(page, 'downbox')
    const reasons = page.getByTestId('wn-context-menu-reason')
    await expect(item(page, 'Edit')).toBeDisabled()
    await expect(item(page, 'Turn off')).toBeDisabled()
    await expect(item(page, 'Remove')).toBeDisabled()
    await expect(item(page, 'Details')).toBeEnabled()
    await expect(reasons.filter({ hasText: 'Its address and sign-in wait too: a change could cut the link to witness 3.' })).toBeVisible()
    await expect(reasons.filter({ hasText: 'Turn off and Remove wait for the switch to Alpha box to end: Beta box keeps witness 3, which the switch needs.' }).first()).toBeVisible()
    await shot(page, '01-witness-host-menu')
    // A press of a held key does nothing: no fields open, no confirm.
    await item(page, 'Edit').click({ force: true })
    await expect(row(page, 'downbox').locator('input')).toHaveCount(0)
    await page.keyboard.press('Escape')
    // Its Details: "Walnut on this host" stays on, with why.
    await openMenu(page, 'downbox')
    await item(page, 'Details').click()
    const details = page.locator('[data-testid="rh-details"][data-host="downbox"]')
    await details.getByRole('button', { name: /^This host/ }).click()
    const toggle = page.getByTestId('host-server-enabled-downbox')
    await expect(toggle).toBeVisible()
    if (await toggle.isChecked()) {
      await expect(toggle).toBeDisabled()
      await expect(page.getByTestId('host-server-held-downbox')).toHaveText('Turning it off waits for the switch to Alpha box to end: Beta box keeps witness 3, which the switch needs.')
      // Its update and tunnel wait too, said once, every such key held.
      await expect(page.getByTestId('host-server-held-downbox-parts')).toHaveText('Updating it and its tunnel wait too: a restart could cut the link to witness 3.')
      for (const id of ['host-server-retry-downbox', 'host-server-tunnel-retry-downbox', 'host-server-expose-downbox']) {
        const key = page.getByTestId(id)
        if (await key.count()) await expect(key).toBeDisabled()
      }
      await page.getByTestId('host-server-held-downbox').scrollIntoViewIfNeeded()
      await shot(page, '02-witness-host-walnut')
    }

    // Alpha box, where the switch goes: the same keys wait, for its own reason.
    await openMenu(page, 'devbox')
    await expect(item(page, 'Edit')).toBeDisabled()
    await expect(item(page, 'Remove')).toBeDisabled()
    await expect(reasons.filter({ hasText: 'Turn off and Remove wait for the switch to Alpha box to end: it is moving your main Walnut there, and Alpha box keeps witness 2.' }).first()).toBeVisible()
    await shot(page, '03-target-menu')
    await page.keyboard.press('Escape')

    // The switch ends: every key is back (nothing opens by itself).
    stub.running = false
    await expect(page.getByTestId('rh-leader-hosts-state')).not.toContainText('Switching', { timeout: 30_000 })
    await openMenu(page, 'downbox')
    await expect(item(page, 'Edit')).toBeEnabled()
    await expect(item(page, 'Remove')).toBeEnabled()
    // Only the menu's own reason stays (the standby copy is kept on Alpha box): none of the switch's.
    await expect(reasons.filter({ hasText: /switch/ })).toHaveCount(0)
    await page.keyboard.press('Escape')
    expect(errors).toEqual([])
  })
})
