/**
 * A door row on Settings > Remote Hosts (the old leader's machine after a switch: `transport: door`,
 * hostname `<key>.walnut-door.invalid`, src/core/hosts/host-transports.ts) reads as a host that dials
 * in, never as an SSH host: its tag says "Dials in", its state says it is reached only through its
 * door (and that it is not dialed in now), or "Connected through its door" while it is; it has no
 * Connect button (nothing here dials it) and its placeholder hostname is not shown.
 *
 * Against the SERVER's host fixture (src/core/hosts/host-fixture.ts): real frames from the real
 * buildHostStatus; `dialedIn` is the fixture's stand-in for a linked door socket.
 *
 * Run: walnut-dev run bun x playwright test tests/e2e/browser/door-host-row.spec.ts --project chromium-host-fixture --retries=0
 * PW_SHOTS_DIR=<dir> keeps the pictures (1512x920).
 */
import fs from 'node:fs'
import { test, expect, type Page } from '@playwright/test'
import { fixtureFile, hostRow, isolatePrefs, loadApp, loadFixture, openRemoteHosts, resetServerHostFixture } from './host-problems-fixture-helpers'

const SHOTS = process.env.PW_SHOTS_DIR ?? 'test-results/door-host-row-shots'
const FILE = fixtureFile({
  devbox: { label: 'Dev box', hostname: 'dev.example.com', phase: 'connected' },
  'old-mac': { label: 'Old Mac', hostname: 'old-mac.walnut-door.invalid', phase: 'idle' },
  'old-studio': { label: 'Old Studio', hostname: 'old-studio.walnut-door.invalid', phase: 'idle', dialedIn: true },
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
    await expect(away).toContainText('Old Mac is reached only through its door: it dials in to this Walnut, and Walnut has no link of its own to it; it is not dialed in now.')
    await expect(away).not.toContainText('SSH')
    await expect(away).not.toContainText('walnut-door.invalid')
    await expect(away.getByTestId('rh-row-connect')).toHaveCount(0)
    // The overview's Not connected list says the sentence too, with no Connect.
    const off = page.locator('[data-testid="hf-dash-offline"][data-host="old-mac"]')
    await expect(off).toContainText('Old Mac is reached only through its door')
    await expect(off.getByTestId('hf-dash-connect')).toHaveCount(0)
    await shot(page, '01-door-row-not-dialed-in', 'old-mac')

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
