/**
 * A leader switch from Settings > Remote Hosts, every state its view can be in, by real clicks at the Mac app's window
 * size (components/settings/sections/leader/SwitchPanel.tsx, switch-model.ts). The server's answers are stand-ins
 * routed in the page (GET /api/leader-hosts and the switch's POSTs): the switch job itself, its timing and its env run
 * in the rehearsal (scripts/leader-switch/window-switch-rehearsal.ts), where the handover a cancel is offered in lasts
 * under a second. Here each state is held as long as a click needs:
 *
 *   the check ready, "Switch to Alpha box...", the confirm, the start; its steps (in their order), Request cancellation,
 *   Requested, Cancelled, Close; a stop before the commit (Recheck and resume where the way back was found, else only
 *   the command); a stop after it (Finish the switch); a record that says rolled back while the witnesses name the new
 *   leader (Not cancelled); reads that fail (No update, no cancel); a start the server refuses (shown as written); a
 *   phone (reads only). The fleet is the sweep's fixture (devbox, "Alpha box", keeps the standby copy here).
 * WebKit: `PW_WEBKIT=1 ... --project=webkit`.
 */
import { expect, test, type Page, type Route } from '@playwright/test'
import { resetServerHostFixture } from './host-problems-fixture-helpers'
import { openFixturePane } from './remote-hosts-every-button-helpers'

test.setTimeout(180_000)
// The Mac app's window size; the recording takes the viewport's (pw-video.ts).
test.use({ viewport: { width: 1512, height: 920 }, video: 'on' })

const ID = '20261202T094500-abc123'
type Json = Record<string, unknown>

class LeaderStub {
  facts: Json
  failing = false
  posts: string[] = []
  /** The answer of the next POST /api/leader-hosts/switch. */
  start: { status: number; body: Json } = { status: 202, body: { switchId: ID } }
  constructor() {
    const now = Date.now()
    this.facts = {
      on: true, canAct: true, at: now,
      section: { ok: true, relayCommit: false, takeover: null, takeoverRefusal: null },
      here: { machine: 'm-a', name: 'home-mac', leads: true, permit: { state: 'leading', mayAct: true, remainingMs: 55_000 } },
      standby: { host: 'devbox', dir: '/srv/standby', held: { batch: 3, takenAt: new Date(now).toISOString() }, landedAt: now - 2_000, behindS: 2 },
      witnesses: { answered: 3, of: 3, need: 2, naming: 3, unconfirmed: [], at: now },
      witnessPlaces: [{ id: 'w1', here: true }, { id: 'w2', host: 'devbox' }, { id: 'w3', companion: true }],
      hosts: { devbox: { machine: 'm-b', role: 'standby', switchTarget: true } },
      check: null, switch: null, switchOffer: null, switchResume: null,
    }
  }
  readyCheck(): Json {
    const now = Date.now()
    const rows = ['permit', 'copy', 'witnesses-here', 'witnesses-there', 'run', 'caught-up', 'sessions', 'way-back'].map((key) => ({ key, state: 'ready', facts: key === 'sessions' ? { moves: 1, ends: [] } : {} }))
    return { id: `c-${now}`, host: 'devbox', machine: 'm-b', startedAt: now - 3_000, finishedAt: now, rows, verdict: 'ready' }
  }
  sw(over: Json = {}): Json {
    return {
      id: ID, to: 'm-b', host: 'devbox', step: 'handover', running: true, cancellable: true, committed: false, cancelAsked: false,
      startedAt: new Date(Date.now() - 5_000).toISOString(), startedBy: { machine: 'm-a', via: 'window' }, rollbackWhy: null, refused: null,
      last: { step: 'handover', at: new Date().toISOString() }, ...over,
    }
  }
  set(over: Json) { this.facts = { ...this.facts, ...over, at: Date.now() } }
  async install(page: Page) {
    const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    await page.route(/\/api\/leader-hosts(\/.*)?(\?.*)?$/, async (route) => {
      const req = route.request()
      const p = new URL(req.url()).pathname
      if (req.method() === 'GET' && p === '/api/leader-hosts') return this.failing ? json(route, 409, { error: 'this machine is handing the leader to m-b', code: 'handed_over' }) : json(route, 200, { ...this.facts, at: Date.now() })
      if (req.method() === 'GET' && p === '/api/leader-hosts/check') return json(route, 200, { check: this.facts.check })
      if (req.method() !== 'POST') return route.continue()
      this.posts.push(p)
      if (p === '/api/leader-hosts/check') {
        const check = this.readyCheck()
        // The confirm's lists of the same check (core/leader/switch/switch-plan.ts): one plugin of each group.
        const switchPlan = {
          host: 'devbox', checkId: check.id, sessions: { hosts: ['devbox'], here: 2 },
          plugins: [
            { id: 'mail', name: 'Mail', group: 'moves', host: null },
            { id: 'browser', name: 'Browser', group: 'stays', host: 'devbox' },
            { id: 'notes', name: 'Notes', group: 'confirm', host: null, automatic: true },
          ],
        }
        this.set({ check, switchOffer: { host: 'devbox', refusal: null }, switchPlan })
        return json(route, 200, { check })
      }
      if (p === '/api/leader-hosts/switch') {
        if (this.start.status === 202) this.set({ switch: this.sw({ step: 'preflight', last: null, cancellable: false }), switchOffer: { host: 'devbox', refusal: { code: 'switch_under_way', why: 'a switch is under way' } } })
        return json(route, this.start.status, this.start.body)
      }
      if (p === '/api/leader-hosts/switch/cancel') { this.set({ switch: { ...(this.facts.switch as Json), cancelAsked: true } }); return json(route, 202, { restarted: false }) }
      if (p === '/api/leader-hosts/switch/resume') { this.set({ switch: { ...(this.facts.switch as Json), running: true } }); return json(route, 202, { restarted: true }) }
      return route.continue()
    })
  }
}

const panel = (page: Page) => page.getByTestId('rh-switch-panel')
const head = (page: Page) => page.getByTestId('rh-switch-head')
const line = (page: Page) => page.getByTestId('rh-leader-hosts')

async function openCheck(page: Page) {
  await page.locator('[data-host-alias="devbox"]').first().getByTestId('rh-row-more').click()
  await page.getByRole('menuitem', { name: 'Move main Walnut here...' }).click()
  await expect(page.getByTestId('rh-leader-head')).toContainText('Ready: Alpha box can take over', { timeout: 15_000 })
}

test.describe('Settings > Remote Hosts: a leader switch from the window', () => {
  test.describe.configure({ mode: 'serial' })
  test.afterAll(async ({ request }) => { await resetServerHostFixture(request) })

  test('start, its steps, Request cancellation, Requested, Cancelled, Close', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await page.setViewportSize({ width: 1512, height: 920 })
    const stub = new LeaderStub()
    await stub.install(page)
    await openFixturePane(page, request)
    await expect(line(page)).toContainText('Ready')
    await openCheck(page)
    await expect(page.getByTestId('rh-leader-cli')).toHaveCount(0)
    await page.getByTestId('rh-leader-switch').click()
    const dlg = page.getByRole('dialog')
    await expect(dlg).toContainText('Switch your main Walnut to Alpha box?')
    await expect(dlg).toContainText('down 7 to 29 s with a small Walnut, 19 to 42 s with 20 GB')
    // The design's four groups (section 4), from the check's plan.
    await expect(page.getByTestId('rh-switch-confirm-moves')).toHaveText('Moves The CEO and your routines (1 session in the data folder); the Mail plugin, which runs here. Leads and VPs follow one at a time.')
    await expect(page.getByTestId('rh-switch-confirm-stays')).toHaveText('Stays on its host Sessions on Alpha box; 2 sessions of other tasks on this Mac; the Browser plugin, which runs on Alpha box.')
    await expect(page.getByTestId('rh-switch-confirm-confirm')).toHaveText('To confirm The Notes plugin: Automatic would place it on this Mac after the switch. Where it runs shows once this Mac reports it.')
    await expect(page.getByTestId('rh-switch-confirm-attention')).toHaveText('Needs attention An agent that cannot move keeps working on this Mac.')
    await expect(page.getByTestId('rh-switch-confirm-after')).toContainText("This window shows Alpha box's Walnut. Copying back starts when this Mac reconnects")
    await expect(dlg).toContainText('Offered until Walnut stops here and rolls it back')
    await page.screenshot({ path: test.info().outputPath('01-confirm.png') })
    await dlg.getByRole('button', { name: 'Switch to Alpha box', exact: true }).click()
    await expect(dlg).toHaveCount(0)
    expect(stub.posts).toContain('/api/leader-hosts/switch')
    await expect(panel(page)).toHaveAttribute('data-switch-phase', 'starting')
    await expect(page.getByTestId('rh-leader-panel')).toHaveCount(0)
    await expect(line(page)).toContainText('Switching')
    await expect(page.getByTestId('rh-switch-cancel')).toHaveCount(0)

    stub.set({ switch: stub.sw() })
    await expect(head(page)).toHaveText('Moving your main Walnut to Alpha box: step 2 of 5.')
    await expect(page.getByTestId('rh-switch-title')).toHaveText('Moving your main Walnut to Alpha box')
    const steps = await page.locator('[data-testid^="rh-switch-step-"]').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-testid')!.slice('rh-switch-step-'.length)}=${e.getAttribute('data-step-state')}`))
    expect(steps).toEqual(['preflight=done', 'handover=now', 'stop-source=next', 'wait-target=next', 'hand-off=next'])
    // The menu offers no second start while it runs.
    await page.locator('[data-host-alias="devbox"]').first().getByTestId('rh-row-more').click()
    await expect(page.getByRole('menuitem', { name: 'Move main Walnut here...' })).toBeDisabled()
    await page.keyboard.press('Escape')
    await page.screenshot({ path: test.info().outputPath('02-running.png') })

    await page.getByTestId('rh-switch-cancel').click()
    expect(stub.posts).toContain('/api/leader-hosts/switch/cancel')
    await expect(panel(page).getByText('Requested', { exact: true })).toBeVisible()
    await expect(page.getByTestId('rh-switch-help')).toHaveText('Cancellation requested: the switch rolls back at its next step if it still can.')

    stub.set({ switch: stub.sw({ step: 'rolled-back', running: false, cancellable: false, cancelAsked: false, rollbackWhy: 'cancelled by hand', last: { step: 'rolled-back', at: new Date().toISOString(), note: 'cancelled by hand' } }), switchOffer: { host: 'devbox', refusal: null } })
    await expect(panel(page)).toHaveAttribute('data-switch-phase', 'cancelled')
    await expect(head(page)).toContainText('rolled back at')
    await expect(head(page)).toContainText('Your main Walnut runs on this Mac again.')
    await expect(line(page)).toContainText('Cancelled')
    await expect(page.getByTestId('rh-switch-title')).toHaveText('The switch to Alpha box')
    await page.screenshot({ path: test.info().outputPath('03-cancelled.png') })
    await page.getByTestId('rh-switch-close').click()
    await expect(panel(page)).toHaveCount(0)
    // Closed: the Hosts line no longer says it, here or while a new check runs.
    await expect(line(page)).not.toContainText('Cancelled')
    await openCheck(page)
    await expect(line(page)).not.toContainText('Cancelled')
    expect(errors).toEqual([])
  })

  test('stopped before the commit: Recheck and resume where the way back was found, else only the command', async ({ page, request }) => {
    await page.setViewportSize({ width: 1512, height: 920 })
    const stub = new LeaderStub()
    stub.set({ switch: stub.sw({ running: false }), switchResume: { host: 'devbox', refusal: null } })
    await stub.install(page)
    await openFixturePane(page, request)
    await expect(panel(page)).toHaveAttribute('data-switch-phase', 'stopped')
    await expect(line(page)).toContainText('Waits for you')
    await expect(head(page)).toHaveText('The switch to Alpha box stopped at step 2 of 5.')
    await expect(page.getByTestId('rh-switch-cancel')).toBeVisible()
    await page.getByTestId('rh-switch-resume').click()
    expect(stub.posts).toContain('/api/leader-hosts/switch/resume')
    await expect(panel(page)).toHaveAttribute('data-switch-phase', 'running')

    stub.set({ switch: stub.sw({ running: false }), switchResume: { host: 'devbox', refusal: { code: 'not_ready', why: 'your main Walnut could not move back here after this switch' } } })
    await expect(page.getByTestId('rh-switch-command')).toHaveText('On this Mac: walnut leader switch --resume')
    await expect(page.getByTestId('rh-switch-resume')).toHaveCount(0)
    await expect(page.getByTestId('rh-switch-help')).toHaveText('Resuming is not offered here: your main Walnut could not move back here after this switch.')
    await page.screenshot({ path: test.info().outputPath('04-stopped-gated.png') })
  })

  test('stopped after the commit: Finish the switch; a late cancel and a lost permit say Not cancelled', async ({ page, request }) => {
    await page.setViewportSize({ width: 1512, height: 920 })
    const stub = new LeaderStub()
    stub.set({ switch: stub.sw({ running: false, committed: true, cancellable: false, step: 'wait-target', cancelAsked: true }) })
    await stub.install(page)
    await openFixturePane(page, request)
    await expect(panel(page)).toHaveAttribute('data-switch-phase', 'stopped-committed')
    await expect(page.getByTestId('rh-switch-cancel')).toHaveCount(0)
    await expect(page.getByTestId('rh-switch-help')).toHaveText('Not cancelled: the witnesses had accepted Alpha box when the request came, so the switch only goes forward.')
    await page.getByTestId('rh-switch-finish').click()
    expect(stub.posts).toContain('/api/leader-hosts/switch/resume')

    stub.set({
      switch: stub.sw({ step: 'rolled-back', running: false, cancellable: false, rollbackWhy: 'cancelled by hand', last: { step: 'rolled-back', at: new Date().toISOString() } }),
      here: { machine: 'm-a', name: 'home-mac', leads: true, permit: { state: 'lost', mayAct: false, remainingMs: 0, lostTo: 'm-b' } },
    })
    await expect(panel(page)).toHaveAttribute('data-switch-phase', 'not-cancelled')
    await expect(head(page)).toHaveText('Alpha box took over before the cancellation could stop it: the witnesses name it, and this Mac no longer holds the write permission.')
    await expect(line(page)).toContainText('Not cancelled')
    await page.screenshot({ path: test.info().outputPath('05-not-cancelled.png') })
  })

  test('reads that fail while it runs: No update, no cancel, the status command; a refused start shown as written', async ({ page, request }) => {
    await page.setViewportSize({ width: 1512, height: 920 })
    const stub = new LeaderStub()
    stub.set({ switch: stub.sw() })
    await stub.install(page)
    await openFixturePane(page, request)
    await expect(page.getByTestId('rh-switch-cancel')).toBeVisible()
    stub.failing = true
    await expect(panel(page)).toHaveAttribute('data-switch-phase', 'no-update', { timeout: 10_000 })
    await expect(head(page)).toContainText('Reconnecting. Last update')
    await expect(head(page)).toContainText('This page shows what it last heard.')
    await expect(page.getByTestId('rh-switch-cancel')).toHaveCount(0)
    await expect(page.getByTestId('rh-switch-command')).toHaveText('On this Mac: walnut leader switch --status')
    await page.screenshot({ path: test.info().outputPath('06-no-update.png') })

    // Back: the switch rolled back by itself; a new start the server refuses is shown as it wrote it.
    stub.failing = false
    stub.set({ switch: null })
    await expect(panel(page)).toHaveCount(0, { timeout: 10_000 })
    stub.start = { status: 409, body: { error: 'check readiness of devbox first: a start goes only on a check finished in the last 10 minutes', code: 'check_first' } }
    await openCheck(page)
    await page.getByTestId('rh-leader-switch').click()
    await page.getByRole('dialog').getByRole('button', { name: 'Switch to Alpha box', exact: true }).click()
    await expect(page.getByTestId('rh-leader-switch-error')).toHaveText('check readiness of devbox first: a start goes only on a check finished in the last 10 minutes')
    await expect(panel(page)).toHaveCount(0)
  })

  test('a phone reads the switch and offers nothing', async ({ page, request }) => {
    await page.setViewportSize({ width: 1512, height: 920 })
    const stub = new LeaderStub()
    stub.set({ canAct: false, switch: stub.sw() })
    await stub.install(page)
    await openFixturePane(page, request)
    await expect(panel(page)).toHaveAttribute('data-switch-phase', 'running')
    await expect(page.getByTestId('rh-switch-cancel')).toHaveCount(0)
    await expect(page.getByTestId('rh-switch-read-only')).toHaveText('This window only reads: the switch is run from Walnut on home-mac.')
  })
})
