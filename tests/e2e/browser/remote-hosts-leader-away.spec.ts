/**
 * Settings > Remote Hosts where the page cannot ask the main Walnut (a phone on the companion while the leader is away,
 * web/src/components/settings/sections/leader/away-model.ts) and on the new leader after an automatic takeover (Taken
 * over), by real clicks. The server's answers are stand-ins routed in the page (GET /api/leader-hosts): the standby
 * watch, its notes and the companion's answer run in the rehearsal (scripts/leader-switch/remote-takeover.ts,
 * phone-away-browser.ts). The fleet is the sweep's fixture (devbox, "Alpha box"). Machine ids are 32 hex characters, as
 * a real machine id is, so the line names roles. LEADER_AWAY_SHOTS=<dir> keeps a screenshot of each state.
 * WebKit: `PW_WEBKIT=1 ... --project=webkit`.
 */
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { resetServerHostFixture } from './host-problems-fixture-helpers'
import { openFixturePane } from './remote-hosts-every-button-helpers'

test.setTimeout(180_000)
test.use({ video: 'on' })

type Json = Record<string, unknown>
const LEADER = 'a'.repeat(32)
const STANDBY = 'b'.repeat(32)

/** GET /api/leader-hosts as the companion answers it; `failing` answers as a server that cannot read anything. */
class LeaderStub {
  failing = false
  constructor(public facts: Json) {}
  async install(page: Page) {
    await page.route(/\/api\/leader-hosts(\/.*)?(\?.*)?$/, async (route) => {
      const req = route.request()
      if (req.method() !== 'GET' || new URL(req.url()).pathname !== '/api/leader-hosts') return route.continue()
      if (this.failing) return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'needs_leader', why: 'fleet_needs_mac', retryAfter: 5 } }) })
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...this.facts, at: Date.now() }) })
    })
  }
}

/** The companion's answer while the leader is away: what the standby watch's newest note said, `ageMs` ago. */
function away(watch: Json | null, ageMs = 60_000, more: Json = {}): Json {
  const now = Date.now()
  return {
    on: true, canAct: false, at: now,
    away: { readAt: now, keeps: true, stale: false, watch: watch && { machine: STANDBY, at: now - ageMs, leader: LEADER, answered: 3, of: 3, needed: 2, ...watch }, ...more },
  }
}

const line = (page: Page) => page.getByTestId('rh-leader-hosts')
const word = (page: Page) => page.getByTestId('rh-leader-hosts-state')
const again = (page: Page) => page.getByTestId('rh-leader-check-again')
const T = '\\d{1,2}:\\d{2}\\s?[AP]M'

async function shot(page: Page, name: string) {
  const dir = process.env.LEADER_AWAY_SHOTS
  if (!dir) return
  await line(page).scrollIntoViewIfNeeded()
  // A phone: the screen as the person sees it; the desktop window: the Remote Hosts pane.
  const file = path.join(dir, `${name}.png`)
  if ((page.viewportSize()?.width ?? 0) < 600) await page.screenshot({ path: file })
  else await page.locator('#remote-hosts').screenshot({ path: file })
}

/** Check again, as the person presses it, and wait for its read to end. */
async function checkAgain(page: Page) {
  await again(page).click()
  await expect(again(page)).toHaveText('Check again', { timeout: 15_000 })
}

test.describe('Settings > Remote Hosts with the main Walnut away, and after a takeover', () => {
  test.describe.configure({ mode: 'serial' })
  test.afterAll(async ({ request }) => { await resetServerHostFixture(request) })

  test('a phone reads what the standby watch read, read only, and Check again says what it found', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    const stub = new LeaderStub(away({ state: 'watching', gone: false }))
    await stub.install(page)
    // The fixture's way in is the desktop rail; the pane is then read at a phone's width (the rehearsal's phone walk
    // opens it by taps on a phone).
    await openFixturePane(page, request)
    await page.setViewportSize({ width: 390, height: 844 })

    // The watch still reads the leader: Not reached, with its source and time.
    await expect(word(page)).toContainText('Not reached', { timeout: 20_000 })
    await expect(line(page)).toContainText(new RegExp(`Your main Walnut still leads, as of ${T}, from the standby's watch\\. This page cannot read it directly right now\\.`))
    await shot(page, '01-not-reached')
    // Read only: no row key or actions column, no Overview key (Connect, Set up), no Add host.
    await expect(page.getByTestId('rh-row-more')).toHaveCount(0)
    await expect(page.locator('.rh-row-actions')).toHaveCount(0)
    await expect(page.getByTestId('hf-dash-connect')).toHaveCount(0)
    await expect(page.getByTestId('hf-dash-fix')).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Add host/ })).toHaveCount(0)
    await expect(page.getByTestId('hf-dash-offline').first()).toBeVisible()

    // The same reading comes back: it says so, with the reading's time.
    await checkAgain(page)
    await expect(page.getByTestId('rh-leader-check-same')).toHaveText(new RegExp(`^No newer reading yet: this is still the one from ${T}\\.$`))
    // The read fails: it says so, and the line stays on the last reading.
    stub.failing = true
    await checkAgain(page)
    await expect(page.getByTestId('rh-leader-check-same')).toHaveText(new RegExp(`^Could not read again: this is still the reading from ${T}\\.$`))
    await expect(word(page)).toContainText('Not reached')
    await shot(page, '02-could-not-read-again')
    stub.failing = false

    // A majority's reading that the leader's permission ran out: No leader, said as the watch's reading.
    stub.facts = away({ state: 'gone', gone: true, goneForMs: 90_000 }, 20_000)
    await checkAgain(page)
    await expect(word(page)).toContainText('No leader')
    await expect(line(page)).toContainText(new RegExp(`No leader confirmed as of ${T}, from the standby's watch: your main Walnut's permission ran out 2 min ago\\.`))
    await expect(page.getByTestId('rh-leader-check-same')).toHaveCount(0)
    await shot(page, '03-no-leader')

    // The takeover started.
    stub.facts = away({ state: 'started', gone: true }, 5_000)
    await checkAgain(page)
    await expect(word(page)).toContainText('Switching')
    await expect(line(page)).toContainText(new RegExp(`As of ${T}, the standby's watch says it is taking over from your main Walnut\\.`))
    await shot(page, '04-switching')

    // No newer reading for a long while: Can't verify the leader, with the time of the last one.
    stub.facts = away({ state: 'started', gone: true }, 20 * 60_000, { stale: true })
    await checkAgain(page)
    await expect(word(page)).toContainText("Can't verify the leader")
    await expect(line(page)).toContainText(new RegExp(`Last read ${T}, 20 min ago, from the standby's watch; no newer reading has reached this server\\.`))
    await shot(page, '05-cant-verify')
    await expect(page.getByTestId('rh-row-more')).toHaveCount(0)
    expect(errors).toEqual([])
  })

  test('the new leader says it took over and from when changes may be missing; the key opens Walnut Health', async ({ page, request }) => {
    await page.setViewportSize({ width: 1512, height: 920 })
    const now = Date.now()
    const stub = new LeaderStub({
      on: true, canAct: true, at: now,
      section: { ok: true, relayCommit: false, takeover: null, takeoverRefusal: null },
      here: { machine: STANDBY, name: 'devbox', leads: true, permit: { state: 'leading', mayAct: true, remainingMs: 55_000 } },
      standby: null,
      witnesses: { answered: 3, of: 3, need: 2, naming: 3, unconfirmed: [], at: now },
      witnessPlaces: [{ id: 'w1', here: true }, { id: 'w2', host: 'devbox' }, { id: 'w3', companion: true }],
      hosts: {}, check: null, switch: null, switchOffer: null, switchResume: null,
      takenOver: { id: 'takeover-1', from: LEADER, to: STANDBY, ledAt: new Date(now - 10 * 60_000).toISOString(), takenAt: new Date(now - 11 * 60_000).toISOString(), byHand: false },
    })
    await stub.install(page)
    await openFixturePane(page, request)
    await expect(word(page)).toContainText('Taken over', { timeout: 20_000 })
    // The leader's own page acts: its keys are there (the away page's are hidden for being away, not for the fixture).
    await expect(page.getByTestId('hf-dash-connect').first()).toBeVisible()
    await expect(page.getByTestId('rh-row-more').first()).toBeVisible()
    await expect(line(page)).toContainText(new RegExp(`took over from the old leader at ${T}\\. Changes after ${T} may be missing\\.`))
    await shot(page, '06-taken-over')
    await page.getByTestId('rh-leader-recovery').click()
    await expect(page).toHaveURL(/\/settings#walnut-health$/)
  })
})
