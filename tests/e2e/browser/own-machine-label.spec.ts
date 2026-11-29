/**
 * The console names its server's own machine by the platform GET /api/config says
 * (src/core/own-machine.ts, web/src/utils/host-display-label.ts): "This Mac" on a Mac (the
 * fixture server stands for one), "This computer" on any other platform (a leader a leader
 * switch moved to Linux). The second case answers the config with `platform: 'linux'`; the rest
 * of the page is the fixture's. Real clicks through the new task draft's folder picker.
 */
import { test, expect, type Page } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { draftCwdPill, openDraft } from './draft-helpers'

test.describe.configure({ timeout: 60_000 })

let tmp = ''
test.beforeAll(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pw-own-machine-'))) })
test.afterAll(() => { if (tmp.includes('pw-own-machine-')) fs.rmSync(tmp, { recursive: true, force: true }) })

/** Pick `tmp` on the server's own machine through the picker; the local tab's name, or null with no tabs. */
async function pickLocal(page: Page): Promise<string | null> {
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  const panel = await openDraft(page)
  await draftCwdPill(panel).click()
  const picker = page.locator('.session-path-selector')
  await expect(picker.locator('.sps-path-item').first()).toBeVisible({ timeout: 20_000 })
  const tabs = picker.locator('.sps-host-tab')
  let localName: string | null = null
  if (await tabs.count()) {
    const local = tabs.filter({ hasText: /^This (Mac|computer)$/ })
    await expect(local).toHaveCount(1)
    localName = (await local.innerText()).trim()
    await local.click()
  }
  await picker.locator('.sps-search-input').fill(tmp)
  await picker.locator('.sps-search-input').press('Shift+Enter')
  await expect(picker).toBeHidden()
  return localName
}

test('a Mac server: the local host is "This Mac"', async ({ page }) => {
  const tab = await pickLocal(page)
  if (tab !== null) expect(tab).toBe('This Mac')
  await expect(page.locator('.draft-folder-pill').first()).toHaveAttribute('aria-label', `Folder and host: ${tmp} on This Mac. Change`)
})

test('a server that is no Mac: the local host is "This computer", never "This Mac"', async ({ page }) => {
  await page.route('**/api/config', async (route) => {
    const res = await route.fetch()
    await route.fulfill({ response: res, json: { ...(await res.json()), platform: 'linux' } })
  })
  const tab = await pickLocal(page)
  if (tab !== null) expect(tab).toBe('This computer')
  const pill = page.locator('.draft-folder-pill').first()
  await expect(pill).toHaveAttribute('aria-label', `Folder and host: ${tmp} on This computer. Change`)
  await expect(pill).toHaveAttribute('title', new RegExp(`Host: This computer`))
  await pill.click()
  const picker = page.locator('.session-path-selector')
  await expect(picker).toBeVisible()
  await expect(picker.locator('.sps-host-tab', { hasText: 'This Mac' })).toHaveCount(0)
  await page.screenshot({ path: path.join(process.env.WALNUT_TASK_DIR ?? os.tmpdir(), 'mac-words', 'linux-picker.png'), clip: { x: 0, y: 0, width: 1280, height: 800 } })
})
