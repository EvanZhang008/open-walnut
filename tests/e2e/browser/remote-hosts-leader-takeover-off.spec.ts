/**
 * Turning the automatic takeover off from Settings > Remote Hosts > More settings > Main Walnut, by real clicks at the
 * Mac app's window size (leader/MainWalnutGroup.tsx, useTakeoverOff.ts, main-walnut-model.ts takeoverRow): on in
 * config.yaml, the window at the main Walnut turns it off with its switch, which stays where it was until the answer
 * comes; while Alpha box (devbox), which keeps the standby copy, has not confirmed it the row says "Still active" with
 * why, and Check again only asks again (it never writes); once it has, "Off" with when it confirmed; a press with no
 * answer says so in the row's error line, and the focus stays on the switch. The host's Details say the same. The server's answers are stand-ins routed in the page (GET /api/leader-hosts, POST
 * /api/leader-hosts/setup/takeover-off); the turn-off itself (config.yaml, the read back of the watch's notes) is the
 * route test's and the rehearsal's. The fleet is the sweep's fixture. LEADER_TAKEOVER_SHOTS=<dir> keeps a screenshot
 * of each state.
 */
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { resetServerHostFixture } from './host-problems-fixture-helpers'
import { openFixturePane } from './remote-hosts-every-button-helpers'

test.setTimeout(180_000)
// LEADER_VIDEO_SLOWMO=<ms> slows each action, for a proof video a person can follow.
test.use({ viewport: { width: 1512, height: 920 }, video: 'on', launchOptions: { slowMo: Number(process.env.LEADER_VIDEO_SLOWMO) || 0 } })

type Json = Record<string, unknown>
const NOT_YET = "devbox's watch has not checked since the takeover was turned off; it does once the next copy lands"
const PAGE_NOT_YET = 'Alpha box has not checked since it was turned off; it checks when the next copy arrives'

class LeaderStub {
  /** on: config.yaml has it on; pending: turned off here, not confirmed; off: confirmed. */
  state: 'on' | 'pending' | 'off' = 'on'
  hosts: unknown[] = []
  /** Each press's `check` (Check again asks only). */
  checks: unknown[] = []
  /** How many presses answer 409 (not confirmed) before one confirms; `abort` drops the next press's answer. */
  unconfirmed = 1
  abort = false
  /** The read back's own verdict in a 409 (`readBack`, `step`): `active` + `started` is a takeover under way. */
  readBack = 'not-yet'
  step: string | undefined = undefined
  /** After a press, the page's reads of its facts fail (the server busy, the link down). */
  readsFailAfterPress = false
  pressed = false
  /** The next read of the facts is held (its facts taken when it came) until `release()`: a read that overlaps a press. */
  holdNext = false
  holding = false
  release: (() => void) | null = null
  readAt = 0
  checkedAt = 0
  /** The wait and the limit config.yaml has, what the standby's copy has, and how the next save's answer goes. */
  limits = { afterS: 600, maxBehindS: 300 }
  copyHas = { afterS: 600, maxBehindS: 300 }
  /** `saved`: the save lands, its answer is dropped; `lost`: dropped before it lands. */
  limitsAnswer: 'ok' | 'saved' | 'lost' = 'ok'
  limitsPosts: unknown[] = []
  facts(): Json {
    const now = Date.now()
    return {
      on: true, canAct: true, at: now,
      section: { ok: true, relayCommit: false, takeover: this.state === 'on' ? { ...this.limits } : null, takeoverRefusal: 'one-way', takeoverInUse: this.state === 'on' ? { standby: { ...this.copyHas }, savedAt: null } : null },
      here: { machine: 'm-a', name: 'home-mac', leads: true, permit: { state: 'leading', mayAct: true, remainingMs: 55_000 } },
      standby: { host: 'devbox', dir: '/srv/standby', held: { batch: 3, takenAt: new Date(now).toISOString() }, landedAt: now - 2_000, behindS: 12 },
      witnesses: { answered: 3, of: 3, need: 2, naming: 3, unconfirmed: [], at: now },
      witnessPlaces: [{ id: 'w1', companion: true }, { id: 'w2', host: 'devbox' }, { id: 'w3', host: 'downbox' }],
      hosts: { devbox: { machine: 'm-b', role: 'standby', switchTarget: true } },
      check: null, switch: null, switchOffer: null, switchResume: null, switchNeeds: null, standbyStop: null,
      takeoverOff: this.state === 'pending' ? { confirmed: false, host: 'devbox', at: this.checkedAt, code: this.readBack, ...(this.step ? { step: this.step } : {}), why: NOT_YET, turnedOff: true }
        : this.state === 'off' ? { confirmed: true, host: 'devbox', at: this.checkedAt, readBack: new Date(this.readAt).toISOString(), turnedOff: false }
        : null,
    }
  }
  async install(page: Page) {
    const json = (status: number, body: unknown) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })
    await page.route(/\/api\/leader-hosts(\/.*)?(\?.*)?$/, async (route) => {
      const req = route.request()
      const p = new URL(req.url()).pathname
      if (req.method() === 'GET' && p === '/api/leader-hosts') {
        if (this.readsFailAfterPress && this.pressed) return route.fulfill(json(503, { error: 'busy' }))
        if (this.holdNext) {
          this.holdNext = false
          const facts = this.facts()
          this.holding = true
          await new Promise<void>((r) => { this.release = r })
          return route.fulfill(json(200, facts))
        }
        return route.fulfill(json(200, this.facts()))
      }
      if (req.method() === 'POST' && p === '/api/leader-hosts/setup/takeover-limits') {
        const body = req.postDataJSON() as { afterS?: number; maxBehindS?: number }
        this.limitsPosts.push(body)
        await new Promise((r) => setTimeout(r, 600))
        const answer = this.limitsAnswer
        this.limitsAnswer = 'ok'
        if (answer === 'lost') return route.abort('failed')
        this.limits = { afterS: body.afterS ?? this.limits.afterS, maxBehindS: body.maxBehindS ?? this.limits.maxBehindS }
        if (answer === 'saved') return route.abort('failed')
        return route.fulfill(json(200, { saved: this.limits, savedAt: Date.now(), changed: true }))
      }
      if (req.method() === 'POST' && p === '/api/leader-hosts/setup/takeover-off') {
        const body = req.postDataJSON() as { host?: unknown; check?: unknown } | null
        this.hosts.push(body?.host)
        this.checks.push(body?.check ?? false)
        this.pressed = true
        // The read back takes a moment: the switch says so meanwhile.
        await new Promise((r) => setTimeout(r, 1_200))
        if (this.abort) { this.abort = false; return route.abort('failed') }
        // The server's clock moves on between the facts the page read and this answer (withTurnOff compares them).
        await new Promise((r) => setTimeout(r, 5))
        this.checkedAt = Date.now()
        if (this.unconfirmed-- > 0) {
          this.state = 'pending'
          return route.fulfill(json(409, { confirmed: false, host: 'devbox', at: this.checkedAt, code: 'takeover_unconfirmed', readBack: this.readBack, ...(this.step ? { step: this.step } : {}), why: NOT_YET, turnedOff: true, error: 'Turned off here, not confirmed by devbox yet.' }))
        }
        this.state = 'off'
        this.readAt = this.checkedAt - 20_000
        return route.fulfill(json(200, { confirmed: true, host: 'devbox', at: this.checkedAt, readBack: new Date(this.readAt).toISOString(), turnedOff: false }))
      }
      return route.continue()
    })
  }
}

async function shot(page: Page, name: string, target?: ReturnType<Page['locator']>) {
  const dir = process.env.LEADER_TAKEOVER_SHOTS
  if (!dir) return
  const box = target ? await target.boundingBox() : null
  await page.screenshot({ path: path.join(dir, `${name}.png`), ...(box ? { clip: box } : {}) })
}

async function openMore(page: Page) {
  const toggle = page.getByTestId('remote-hosts-more-toggle')
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await page.getByTestId('rh-main-takeover').scrollIntoViewIfNeeded()
}

const TIME = String.raw`\d{1,2}:\d{2}\s?[AP]M`
/** A proof video holds each outcome on screen (LEADER_VIDEO_SLOWMO set), so its last frames are not cut. */
async function hold(page: Page) {
  if (process.env.LEADER_VIDEO_SLOWMO) await page.waitForTimeout(2_500)
}

test.describe('Settings > Remote Hosts: turning the automatic takeover off', () => {
  test.describe.configure({ mode: 'serial' })
  test.afterAll(async ({ request }) => { await resetServerHostFixture(request) })

  test('on in config.yaml: off with its switch, still active until Alpha box reads it back, Check again, off', async ({ page, request }) => {
    const start = Date.now()
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    const stub = new LeaderStub()
    await stub.install(page)
    await openFixturePane(page, request)
    await openMore(page)
    const row = page.getByTestId('rh-main-takeover')
    const sw = page.getByTestId('rh-main-takeover-switch')
    const group = page.getByTestId('rh-main-walnut')
    await expect(page.getByTestId('rh-main-takeover-word')).toHaveText('On')
    await expect(page.getByTestId('rh-main-takeover-help')).toHaveText('On: Alpha box takes over 10 min after your main Walnut is gone. You can turn it off here, but not back on.')
    await expect(sw).toBeChecked()
    await expect(sw).toBeEnabled()
    await shot(page, '01-on', group)
    // Where a proof video starts (the page loaded, the row in sight), in ms from the test's start.
    console.log(`video-mark ${Date.now() - start}`)

    // Off: Walnut asks Alpha box; the switch stays where it was until the answer, and keeps the focus.
    await row.getByRole('switch').click()
    await expect(page.getByTestId('rh-main-takeover-word')).toHaveText('Asking')
    await expect(sw).toBeFocused()
    await expect(sw).toBeChecked()
    await expect(sw).toHaveAttribute('aria-busy', 'true')
    await expect(page.getByTestId('rh-main-takeover-help')).toHaveText('Turning it off, then asking Alpha box to confirm...')
    await shot(page, '02-asking', group)
    await expect(page.getByTestId('rh-main-takeover-word')).toHaveText('Still active')
    await expect(page.getByTestId('rh-main-takeover-help')).toHaveText("Turned off here. Alpha box hasn't confirmed yet, so it may still take over.")
    await expect(sw).not.toBeChecked()
    await expect(sw).toBeDisabled()
    // The switch went disabled: the focus is on what comes next, never the page.
    await expect(page.getByTestId('rh-main-takeover-check')).toBeFocused()
    const standby = page.getByTestId('rh-main-takeover-standby')
    await expect(standby).toContainText('On Alpha box')
    await expect(standby).toContainText('Not confirmed')
    await expect(page.getByTestId('rh-main-takeover-standby-help')).toHaveText(new RegExp(`^Last asked at ${TIME}: ${PAGE_NOT_YET.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.$`))
    // Not confirmed is the row's state, not an error: no red line.
    await expect(row.locator('xpath=following-sibling::*[1][@role="alert"]')).toHaveCount(0)
    await shot(page, '03-still-active', group)

    // The host's Details say the same, in their own takeover row.
    await page.locator('[data-host-alias="devbox"]').first().getByTestId('rh-row-more').click()
    await page.getByRole('menuitem', { name: /details$/i }).click()
    const details = page.locator('[data-testid="rh-details"][data-host="devbox"]')
    await details.getByRole('button', { name: /^This host/ }).click()
    await expect(page.getByTestId('rh-standby-takeover-devbox')).toContainText("Turned off here. Alpha box hasn't confirmed yet, so it may still take over.")
    await details.getByRole('button', { name: /^This host/ }).click()

    // Check again: it only asks; confirmed this time.
    await openMore(page)
    await page.getByTestId('rh-main-takeover-check').click()
    await expect(page.getByTestId('rh-main-takeover-check')).toHaveText('Asking...')
    // It is off already: the row above says what it said, not "Turning it off".
    await expect(page.getByTestId('rh-main-takeover-word')).toHaveText('Still active')
    await expect(page.getByTestId('rh-main-takeover-word')).toHaveText('Off')
    await expect(page.getByTestId('rh-main-takeover-help')).toHaveText(new RegExp(`^Off\\. Alpha box confirmed at ${TIME} that it won't take over automatically\\. Only config\\.yaml turns it on again\\.$`))
    await expect(standby).toHaveCount(0)
    await expect(sw).not.toBeChecked()
    await expect(sw).toBeDisabled()
    // Check again went with the line it was on: the focus lands on the row's word, ringed alone.
    await expect(page.getByTestId('rh-main-takeover-word')).toBeFocused()
    await shot(page, '04-off', group)
    await hold(page)
    expect(stub.hosts).toEqual(['devbox', 'devbox'])
    expect(stub.checks).toEqual([false, true])

    // A reload reads the same from the server.
    await page.reload()
    await page.getByTestId('settings-nav-remote-hosts').click().catch(() => {})
    await openMore(page)
    await expect(page.getByTestId('rh-main-takeover-word')).toHaveText('Off')
    expect(errors).toEqual([])
  })

  test('a press with no answer says so in the row\'s error line; the switch shows what the page reads now', async ({ page, request }) => {
    const start = Date.now()
    const stub = new LeaderStub()
    stub.abort = true
    await stub.install(page)
    await openFixturePane(page, request)
    await openMore(page)
    console.log(`video-mark ${Date.now() - start}`)
    await page.getByTestId('rh-main-takeover').getByRole('switch').click()
    const error = page.getByTestId('rh-main-takeover').locator('xpath=following-sibling::*[1][@role="alert"]')
    await expect(error).toHaveText("Couldn't confirm the save: Walnut did not answer. The switch shows what Walnut says now.")
    // The stand-in wrote nothing: the page reads it on, the switch never moved and keeps the focus, and tries again.
    await expect(page.getByTestId('rh-main-takeover-word')).toHaveText('On')
    await expect(page.getByTestId('rh-main-takeover-switch')).toBeChecked()
    await expect(page.getByTestId('rh-main-takeover-switch')).toBeFocused()
    await shot(page, '05-no-answer', page.getByTestId('rh-main-walnut'))
    await hold(page)
    await page.getByTestId('rh-main-takeover').getByRole('switch').click()
    await expect(page.getByTestId('rh-main-takeover-word')).toHaveText('Still active')
    await expect(error).toHaveCount(0)
    // Check again with no answer: it asked nothing of the setting, so its line says it could not confirm.
    stub.abort = true
    await page.getByTestId('rh-main-takeover-check').click()
    await expect(error).toHaveText("Couldn't confirm with Alpha box: Walnut did not answer. The row shows what Walnut says now.")
    await expect(page.getByTestId('rh-main-takeover-word')).toHaveText('Still active')
    await hold(page)
  })

  test('the page cannot read its facts again after the press: what the press answered stands in, through a press with no answer', async ({ page, request }) => {
    const start = Date.now()
    const stub = new LeaderStub()
    stub.readsFailAfterPress = true
    stub.unconfirmed = 2
    await stub.install(page)
    await openFixturePane(page, request)
    await openMore(page)
    console.log(`video-mark ${Date.now() - start}`)
    await page.getByTestId('rh-main-takeover').getByRole('switch').click()
    // The 409 said: off here, not confirmed. The read after it failed, so the row says what the press answered.
    await expect(page.getByTestId('rh-main-takeover-word')).toHaveText('Still active')
    await expect(page.getByTestId('rh-main-takeover-switch')).not.toBeChecked()
    await expect(page.getByTestId('rh-main-takeover-standby')).toContainText('Not confirmed')
    await hold(page)
    // Check again with no answer, the page still unable to read: the row keeps what the last answer said.
    stub.abort = true
    await page.getByTestId('rh-main-takeover-check').click()
    const error = page.getByTestId('rh-main-takeover').locator('xpath=following-sibling::*[1][@role="alert"]')
    await expect(error).toHaveText("Couldn't confirm with Alpha box: Walnut did not answer, and the page could not read it again.")
    await expect(page.getByTestId('rh-main-takeover-word')).toHaveText('Still active')
    await expect(page.getByTestId('rh-main-takeover-check')).toBeVisible()
    await hold(page)
    // Check again answered: a takeover already under way there, said apart from not confirmed.
    stub.readBack = 'active'
    stub.step = 'started'
    await page.getByTestId('rh-main-takeover-check').click()
    await expect(page.getByTestId('rh-main-takeover-word')).toHaveText('Takeover started')
    await expect(page.getByTestId('rh-main-takeover-standby')).toContainText('Taking over')
    await expect(error).toHaveCount(0)
    await hold(page)
  })

  test('a read the page began before the press and answered after it never draws over what the press answered', async ({ page, request }) => {
    const stub = new LeaderStub()
    await stub.install(page)
    await openFixturePane(page, request)
    await openMore(page)
    const word = page.getByTestId('rh-main-takeover-word')
    await expect(word).toHaveText('On')
    // The page's own timer read (every 15 s) is held, its facts taken while the takeover was on.
    stub.holdNext = true
    await expect.poll(() => stub.holding, { timeout: 30_000 }).toBe(true)
    await page.getByTestId('rh-main-takeover').getByRole('switch').click()
    await expect(word).toHaveText('Still active')
    stub.release?.()
    await page.waitForTimeout(1_000)
    await expect(word).toHaveText('Still active')
    await expect(page.getByTestId('rh-main-takeover-switch')).not.toBeChecked()
  })

  test('a person who moved on while it asked keeps the focus where they put it', async ({ page, request }) => {
    const stub = new LeaderStub()
    await stub.install(page)
    await openFixturePane(page, request)
    await openMore(page)
    await page.getByTestId('rh-main-takeover').getByRole('switch').click()
    await expect(page.getByTestId('rh-main-takeover-word')).toHaveText('Asking')
    // While it asks (1.2 s here), the person opens the witness details.
    const toggle = page.getByTestId('rh-main-witness-details-toggle')
    await toggle.focus()
    await expect(page.getByTestId('rh-main-takeover-word')).toHaveText('Still active')
    await page.waitForTimeout(300)
    await expect(toggle).toBeFocused()
  })

  test('while on: the wait and the limit change here; the standby uses the old value until its next copy; a save with no answer reads back first', async ({ page, request }) => {
    const start = Date.now()
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    const stub = new LeaderStub()
    await stub.install(page)
    await openFixturePane(page, request)
    await openMore(page)
    const wait = page.getByTestId('rh-main-limit-after')
    const behind = page.getByTestId('rh-main-limit-behind')
    await wait.scrollIntoViewIfNeeded()
    await expect(page.getByTestId('rh-main-limit-after-help')).toHaveText('Saved and in use on Alpha box: 10 min.')
    await expect(page.getByTestId('rh-main-limit-behind-help')).toHaveText('Saved and in use on Alpha box: 5 min.')
    await expect(page.getByTestId('rh-main-limit-after-600')).toHaveAttribute('aria-checked', 'true')
    await shot(page, '06-limits', page.getByTestId('rh-main-walnut'))
    console.log(`video-mark ${Date.now() - start}`)

    // 30 min: saved; the copy still has 10 min, said beside it.
    await page.getByTestId('rh-main-limit-after-1800').click()
    await expect(page.getByTestId('rh-main-limit-after-help')).toHaveText('Saved: 30 min. Alpha box still uses 10 min until its next verified copy.')
    await expect(page.getByTestId('rh-main-limit-after-1800')).toHaveAttribute('aria-checked', 'true')
    await expect(wait).toContainText('Uses 10 min')
    expect(stub.limitsPosts).toEqual([{ afterS: 1800 }])
    await shot(page, '07-limits-pending', page.getByTestId('rh-main-walnut'))
    await hold(page)
    // Its next copy carried it: in use there (read again on a reload).
    stub.copyHas = { ...stub.limits }
    await page.reload()
    await page.getByTestId('settings-nav-remote-hosts').click().catch(() => {})
    await openMore(page)
    await expect(page.getByTestId('rh-main-limit-after-help')).toHaveText('Saved and in use on Alpha box: 30 min.')
    await expect(wait).not.toContainText('Uses')

    // A save that landed but whose answer was lost: read back first, then said saved in the help, no error, no Retry.
    stub.limitsAnswer = 'saved'
    await page.getByTestId('rh-main-limit-behind-60').click()
    await expect(behind).toHaveAttribute('data-limit-value', '60')
    await expect(page.getByTestId('rh-main-limit-behind-help')).toHaveText('Walnut did not answer the save; reading it back shows it saved. Saved: 1 min. Alpha box still uses 5 min until its next verified copy.')
    await expect(page.getByTestId('rh-main-walnut').getByRole('alert')).toHaveCount(0)
    await expect(page.getByTestId('rh-main-limit-behind-retry')).toHaveCount(0)
    await hold(page)
    // One lost before it landed: "Couldn't confirm the save", the choice as read back, and Retry.
    stub.limitsAnswer = 'lost'
    await page.getByTestId('rh-main-limit-behind-900').click()
    await expect(page.getByTestId('rh-main-walnut').getByRole('alert')).toHaveText("Couldn't confirm the save: Walnut did not answer. The choice shows what Walnut has saved now.")
    await expect(page.getByTestId('rh-main-limit-behind-60')).toHaveAttribute('aria-checked', 'true')
    await shot(page, '08-limits-unconfirmed', page.getByTestId('rh-main-walnut'))
    await hold(page)
    await page.getByTestId('rh-main-limit-behind-retry').click()
    await expect(page.getByTestId('rh-main-limit-behind-900')).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByTestId('rh-main-walnut').getByRole('alert')).toHaveCount(0)
    // Retry went away as it saved: the focus is on the row's choice, not lost to the page.
    expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="rh-main-limit-behind"]'))).toBe(true)
    expect(stub.limitsPosts).toEqual([{ afterS: 1800 }, { maxBehindS: 60 }, { maxBehindS: 900 }, { maxBehindS: 900 }])
    // Lost again, then changed elsewhere before Retry: the page's next read drops the Retry and its error.
    stub.limitsAnswer = 'lost'
    await page.getByTestId('rh-main-limit-behind-60').click()
    await expect(page.getByTestId('rh-main-limit-behind-retry')).toBeVisible()
    stub.limits = { ...stub.limits, maxBehindS: 300 }
    await expect(page.getByTestId('rh-main-limit-behind-300')).toHaveAttribute('aria-checked', 'true', { timeout: 25_000 })
    await expect(page.getByTestId('rh-main-limit-behind-retry')).toHaveCount(0)
    await expect(page.getByTestId('rh-main-walnut').getByRole('alert')).toHaveCount(0)

    // Turned off: the rows go (turning it on, and its numbers, stay config.yaml's).
    await page.getByTestId('rh-main-takeover').getByRole('switch').click()
    await expect(page.getByTestId('rh-main-takeover-word')).toHaveText('Still active')
    await expect(wait).toHaveCount(0)
    expect(errors).toEqual([])
  })
})
