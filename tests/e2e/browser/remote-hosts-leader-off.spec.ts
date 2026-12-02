/**
 * Settings > Remote Hosts with the experiment switchable_leader off (the default): the page is as it was before the
 * main Walnut joined it (components/settings/sections/leader/). No line under the Hosts heading, no Your main Walnut or
 * Standby copy tag, no leader words on a row, and no move in any row's menu; /api/leader-hosts says `{ on: false }`.
 * The every-button sweep (remote-hosts-every-button.spec.ts) runs on the same fixture and fails on any button it does
 * not know, so a leader button showing with the flag off fails there too. The fleet is the sweep's fixture.
 * WebKit: `PW_WEBKIT=1 ... --project=webkit`.
 */
import { expect, test } from '@playwright/test'
import { resetServerHostFixture } from './host-problems-fixture-helpers'
import { openFixturePane } from './remote-hosts-every-button-helpers'

test.setTimeout(120_000)

test.describe('Settings > Remote Hosts with switchable_leader off', () => {
  test.describe.configure({ mode: 'serial' })
  test.afterAll(async ({ request }) => { await resetServerHostFixture(request) })

  test('no main Walnut line, tags, row words or menu items', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await page.setViewportSize({ width: 1512, height: 920 })
    await openFixturePane(page, request)
    expect(await (await request.get('/api/leader-hosts')).json()).toEqual({ on: false })
    const list = page.getByTestId('remote-hosts-list')
    await expect(list).toBeVisible()
    await expect(page.locator('#rh-host-devbox')).toBeVisible()

    await expect(page.getByTestId('rh-leader-hosts')).toHaveCount(0)
    await expect(list.locator('> .settings-group-description')).toHaveCount(0)
    await expect(list.getByText('Your main Walnut', { exact: true })).toHaveCount(0)
    await expect(list.getByText('Standby copy', { exact: true })).toHaveCount(0)
    await expect(page.getByTestId('rh-row-leader-state')).toHaveCount(0)

    // Every row's menu, as the sweep opens them: no move offered on any.
    const mores = list.getByTestId('rh-row-more')
    const n = await mores.count()
    expect(n).toBeGreaterThan(0)
    for (let i = 0; i < n; i++) {
      await mores.nth(i).click()
      const menu = page.getByTestId('rh-row-menu')
      await expect(menu).toBeVisible()
      const items = await menu.getByRole('menuitem').allInnerTexts()
      expect(items.filter((t) => /main Walnut|standby copy/i.test(t)), `row ${i} menu: ${items.join(' | ')}`).toEqual([])
      await page.keyboard.press('Escape')
      await expect(menu).toHaveCount(0)
    }
    await expect(page.getByTestId('rh-leader-panel')).toHaveCount(0)
    expect(errors).toEqual([])
  })
})
