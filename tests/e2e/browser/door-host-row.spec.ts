/**
 * A door row on Settings > Remote Hosts (the old leader's machine after a switch: `transport: door`,
 * hostname `<key>.walnut-door.invalid`, src/core/hosts/host-transports.ts) reads as a host that dials
 * in, never as an SSH host: its tag says "Dials in", its state one short line (doorStateLine: not dialed
 * in, and how it dials in, or that this Walnut's door is closed), or "Connected through its door" while it
 * is dialed in; it never reads "Needs a look" and has no Connect button (nothing here dials it), its Details
 * say the door sentence and what makes it dial in, and its placeholder hostname is not shown (2026-11-29
 * review: the row not dialed in showed two dots, "Needs a look" and a two-line sentence at once).
 *
 * Against the SERVER's host fixture (src/core/hosts/host-fixture.ts): real frames from the real
 * buildHostStatus; `dialedIn` is the fixture's stand-in for a linked door socket.
 *
 * Run: walnut-dev run bun x playwright test tests/e2e/browser/door-host-row.spec.ts --project chromium-host-fixture --retries=0
 * PW_SHOTS_DIR=<dir> keeps the pictures (1512x920).
 */
import fs from 'node:fs'
import { test, expect, type Page } from '@playwright/test'
import { fixtureFile, hostRow, isolatePrefs, loadApp, loadFixture, openHostDetails, openRemoteHosts, resetServerHostFixture } from './host-problems-fixture-helpers'

const SHOTS = process.env.PW_SHOTS_DIR ?? 'test-results/door-host-row-shots'
const FILE = fixtureFile({
  devbox: { label: 'Dev box', hostname: 'dev.example.com', phase: 'connected' },
  'old-mac': { label: 'Old Mac', hostname: 'old-mac.walnut-door.invalid', phase: 'idle', doorOpen: true },
  'old-studio': { label: 'Old Studio', hostname: 'old-studio.walnut-door.invalid', phase: 'idle', dialedIn: true, doorOpen: true },
  'old-box': { label: 'Old Box', hostname: 'old-box.walnut-door.invalid', phase: 'idle', doorOpen: false },
})

async function shot(page: Page, name: string, row?: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
  if (row) await hostRow(page, row).screenshot({ path: `${SHOTS}/${name}-row.png` })
}

test.describe('a door row on Remote Hosts', () => {
  test.beforeEach(async ({ page, request }) => {
    await page.setViewportSize({ width: 1512, height: 920 })
    await isolatePrefs(page)
    await loadFixture(request, FILE)
  })
  test.afterAll(async ({ request }) => { await resetServerHostFixture(request) })

  test('says it dials in, with no Connect, and connected through its door while it is dialed in', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await loadApp(page)
    await openRemoteHosts(page)

    const away = hostRow(page, 'old-mac')
    await expect(away).toBeVisible({ timeout: 20_000 })
    await away.scrollIntoViewIfNeeded()
    await page.waitForTimeout(300)
    await expect(away).toContainText('Dials in')
    // One status signal: the short line, no "Needs a look", no second line.
    await expect(away).toContainText('Not dialed in: it dials in while Walnut runs on Old Mac')
    await expect(away).not.toContainText('Needs a look')
    await expect(away).not.toContainText('reached only through its door')
    await expect(away).not.toContainText('SSH')
    await expect(away).not.toContainText('walnut-door.invalid')
    await expect(away.getByTestId('rh-row-connect')).toHaveCount(0)
    // The overview's Not connected list says the same line, with no Connect.
    const off = page.locator('[data-testid="hf-dash-offline"][data-host="old-mac"]')
    await expect(off).toContainText('Not dialed in: it dials in while Walnut runs on Old Mac')
    await expect(off.getByTestId('hf-dash-connect')).toHaveCount(0)
    await shot(page, '01-door-row-not-dialed-in', 'old-mac')
    // A door this Walnut keeps closed: nothing to do on the row, said in its line.
    const closed = hostRow(page, 'old-box')
    await expect(closed).toContainText('Not dialed in: this Walnut\'s door is closed')
    await expect(closed).not.toContainText('Needs a look')
    await closed.scrollIntoViewIfNeeded()
    await page.waitForTimeout(300)
    await shot(page, '03-door-row-door-closed', 'old-box')
    // The detail is in Details: how it is reached, and what makes it dial in.
    const details = await openHostDetails(page, 'old-mac')
    await expect(details.getByTestId('rh-door-detail')).toContainText('Old Mac is reached only through its door: it dials in to this Walnut, and Walnut has no link of its own to it.')
    await expect(details.getByTestId('rh-door-detail')).toContainText('It dials in by itself while Walnut runs on Old Mac: nothing here dials it.')
    // Said once: the facts below leave the connection out (the block says it).
    await expect(details).not.toContainText('It dials in to this Walnut: Not dialed in')
    await details.scrollIntoViewIfNeeded()
    await page.waitForTimeout(300)
    await shot(page, '04-door-row-details')
    await details.getByTestId('rh-details-hide').click()

    const linked = hostRow(page, 'old-studio')
    await linked.scrollIntoViewIfNeeded()
    await expect(linked).toContainText('Dials in')
    await expect(linked).toContainText('Connected through its door')
    await expect(linked.getByTestId('rh-row-connect')).toHaveCount(0)
    // Dialed in: nothing to look at (it has no daemon reading of this Walnut's), and the map never shows its placeholder name.
    await expect(linked).not.toContainText('Needs a look')
    await expect(page.locator('#remote-hosts')).not.toContainText('walnut-door.invalid')
    await shot(page, '02-door-row-dialed-in', 'old-studio')

    // An SSH host beside them is as it was.
    await expect(hostRow(page, 'devbox')).toContainText('SSH')
    expect(errors).toEqual([])
  })
})
