import fs from 'node:fs'
import { test, expect, type Page } from '@playwright/test'
import { isolatePrefs } from './host-problems-helpers'
import { loadApp } from './host-problems-fixture-helpers'
import { healthyGitSync } from './host-attention-helpers'
import { popoutFromKebab } from './session-kebab-helpers'
import { openSessionFromFinder } from './session-finder-helpers'

const SHOTS = '/tmp/mac-update-unified/shots'
test.use({ viewport: { width: 1280, height: 840 }, deviceScaleFactor: 1 })
test.describe.configure({ timeout: 90_000 })
test.beforeAll(() => { fs.mkdirSync(SHOTS, { recursive: true }) })

type Status = 'disabled' | 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'downloaded' | 'error'
interface State {
  enabled: boolean; status: Status; currentVersion: string; hostArch: string; appArch: string
  runningUnderArm64Translation: boolean; availableVersion: string | null; downloadedVersion: string | null
  downloadPercent: number | null; checkedAt: string | null; message: string | null
  errorContext: 'check' | 'download' | 'install' | 'change' | null; canRetry: boolean; disabledReason: string | null
  otherEdition?: { edition: string; available: boolean; version?: string; step?: string; minMacos?: string; didNotStart?: boolean } | null
}
const IDLE: State = {
  enabled: true, status: 'up-to-date', currentVersion: '0.6.8', hostArch: 'arm64', appArch: 'arm64',
  runningUnderArm64Translation: false, availableVersion: null, downloadedVersion: null, downloadPercent: null,
  checkedAt: '2026-10-11T00:00:00Z', message: null, errorContext: null, canRetry: false, disabledReason: null,
}
const AVAILABLE: State = { ...IDLE, status: 'available', availableVersion: '0.6.9' }
const at = (pct: number): State => ({ ...AVAILABLE, status: 'downloading', downloadPercent: pct })
const DOWNLOADED: State = { ...AVAILABLE, status: 'downloaded', downloadedVersion: '0.6.9', downloadPercent: 100, canRetry: true }

/** Each window gets its own shell stand-in; requests wait for the test's answer. */
async function installShell(page: Page, initial: State): Promise<void> {
  await page.context().addInitScript((first) => {
    const w = window as unknown as Record<string, unknown>
    let state = first as Record<string, unknown>
    const calls: string[] = []
    const bodies: Array<Record<string, unknown>> = []
    const waiting: Record<string, (v: unknown) => void> = {}
    const push = (s: Record<string, unknown>) => {
      state = s
      window.dispatchEvent(new CustomEvent('walnut:app-update', { detail: s }))
    }
    const handler = {
      postMessage(body: { op: string }) {
        calls.push(body.op)
        bodies.push(body)
        if (body.op === 'getState') return Promise.resolve({ state })
        if (body.op === 'check') return Promise.resolve({ checked: true, state })
        if (body.op === 'download' || body.op === 'confirmInstall' || body.op === 'install' || body.op === 'downloadEdition' || body.op === 'changeEdition') {
          return new Promise((resolve) => { waiting[body.op] = resolve })
        }
        if (body.op === 'openRelease') return Promise.resolve(true)
        // A shell from before the window check answers "unknown op" until a test sets windows.
        if (body.op === 'unsavedWindows' && w.__shellWindows) return Promise.resolve({ windows: w.__shellWindows })
        if (body.op === 'revealUnsaved') return Promise.resolve(true)
        return Promise.reject(new Error(`unknown op ${body.op}`))
      },
    }
    const wk = (w.webkit as { messageHandlers?: Record<string, unknown> } | undefined)
    if (wk && wk.messageHandlers) Object.defineProperty(wk.messageHandlers, 'walnutUpdate', { value: handler, configurable: true })
    else Object.defineProperty(window, 'webkit', { value: { messageHandlers: { walnutUpdate: handler } }, configurable: true })
    w.__shell = {
      calls,
      bodies,
      push,
      state: () => state,
      answer(op: string, value: unknown) { const r = waiting[op]; delete waiting[op]; r?.(value) },
      waitingFor: (op: string) => op in waiting,
    }
  }, initial)
}

const shell = {
  installBodies: (page: Page) => page.evaluate(() => (window as any).__shell.bodies.filter((b: { op: string }) => b.op === 'install')),
  windows: (page: Page, windows: unknown) => page.evaluate((w) => { (window as any).__shellWindows = w }, windows),
  push: (page: Page, s: State) => page.evaluate((st) => (window as any).__shell.push(st), s),
  calls: (page: Page) => page.evaluate(() => [...(window as any).__shell.calls] as string[]),
  waiting: (page: Page, op: string) => page.evaluate((o) => (window as any).__shell.waitingFor(o), op),
  answer: (page: Page, op: string, value: unknown) => page.evaluate(([o, v]) => (window as any).__shell.answer(o, v), [op, value] as const),
}
const pill = (page: Page) => page.locator('.stale-build-pill')
const action = (page: Page) => pill(page).locator('button.stale-build-pill-action')
const toast = (page: Page, title: string) => page.locator('.notification-toast', { hasText: title })

async function expectNoSidebarUpdates(page: Page): Promise<void> {
  await expect(page.getByTestId('sidebar-app-update')).toHaveCount(0)
  await expect(page.getByTestId('installed-app-update')).toHaveCount(0)
}

async function expectNotice(page: Page, status: Status, label: string): Promise<void> {
  await expect(pill(page)).toHaveCount(1)
  await expect(pill(page)).toBeVisible()
  await expect(page.locator('body > .stale-build-pill, .sidebar-update-dock > .stale-build-pill, .popout-update-dock > .stale-build-pill')).toHaveCount(1)
  await expect(pill(page)).toHaveAttribute('data-update-kind', 'release')
  await expect(action(page)).toHaveAttribute('data-status', status)
  await expect(action(page)).toHaveText(label)
  await expectNoSidebarUpdates(page)
}

/**
 * At the bottom, covering nothing: in the rail above the bell, or in a popout (no rail)
 * as a thin bar along the window's bottom edge, under the composer.
 */
async function expectAtBottom(page: Page): Promise<void> {
  const viewport = page.viewportSize()!
  const box = (await pill(page).boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width)
  expect(box.y).toBeGreaterThan(viewport.height / 2)
  if (await page.locator('#primary-sidebar').count()) {
    await expect(page.locator('#primary-sidebar .sidebar-update-dock > .stale-build-pill.is-docked')).toHaveCount(1)
    const rail = (await page.locator('#primary-sidebar').boundingBox())!
    const bell = (await page.locator('.sidebar-notification-btn').boundingBox())!
    expect(box.x + box.width).toBeLessThanOrEqual(rail.x + rail.width + 0.5)
    expect(box.y + box.height).toBeLessThanOrEqual(bell.y + 0.5)
    return
  }
  await expect(page.locator('.popout-update-dock > .stale-build-pill.is-docked')).toHaveCount(1)
  expect(Math.abs(viewport.height - box.y - box.height)).toBeLessThanOrEqual(1)
  const composer = (await page.locator('.session-panel-input').first().boundingBox())!
  expect(composer.y + composer.height).toBeLessThanOrEqual(box.y + 0.5)
}

async function openSessionPopout(page: Page): Promise<Page> {
  const panel = await openSessionFromFinder(page, 'Editor fixture session', 'pw-vscode-session')
  // Open in new tab is the ⋮ menu's Window row (2026-11-19): the header has no button for it.
  await expect(panel.locator('.session-panel-popout')).toHaveCount(0)
  const child = await popoutFromKebab(panel)
  await child.setViewportSize({ width: 1280, height: 840 })
  await expect(child.locator('.popout-session')).toBeVisible({ timeout: 30_000 })
  return child
}

test.beforeEach(async ({ page }) => {
  await isolatePrefs(page)
  await healthyGitSync(page)
  // These walk the person's own clicks: with `updates.auto` on (the fixture's default) the page
  // would download and restart by itself (app-auto-update.spec.ts covers that).
  await page.context().route('**/api/system/update', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    try {
      const response = await route.fetch()
      const json = await response.json() as { live?: Record<string, unknown> }
      if (json.live) json.live = { ...json.live, updatesAuto: false }
      await route.fulfill({ response, json })
    } catch (e) {
      if (!String(e).includes('has been closed')) throw e
    }
  })
  await page.context().route('**/api/system/desktop-update', (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    return route.fulfill({ json: { available: false, token: null, version: null } })
  })
})

test('UC-1: a browser tab has no app shell: no update notice, no Settings row', async ({ page }) => {
  await loadApp(page)
  await expect(page.locator('.sidebar-notification-btn')).toBeVisible()
  await expect(pill(page)).toHaveCount(0)
  await expectNoSidebarUpdates(page)
  await page.getByTestId('sidebar-core-app-settings').click()
  await expect(page.locator('#general')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('settings-app-update-row')).toHaveCount(0)
})

test('UC-2: up to date: no update notice; Settings shows the version and checks for updates', async ({ page, browserName }) => {
  await installShell(page, IDLE)
  await loadApp(page)
  await expect(page.locator('.sidebar-notification-btn')).toBeVisible()
  await expect(pill(page)).toHaveCount(0)
  await expectNoSidebarUpdates(page)
  await page.getByTestId('sidebar-core-app-settings').click()
  const row = page.getByTestId('settings-app-update-row')
  await expect(row).toContainText('Walnut app 0.6.8')
  await expect(row).toContainText('Current version of the app.')
  await expect(page.getByTestId('settings-app-update-btn')).toHaveText('Up to Date')
  await page.getByTestId('settings-app-update-btn').click()
  await expect.poll(() => shell.calls(page)).toContain('check')
  await row.screenshot({ path: `${SHOTS}/uc2-settings-row-${browserName}.png` })
})

test('UC-3: available, download progress, Read more, and Restart that installs at once', async ({ page, browserName }) => {
  await installShell(page, IDLE)
  await loadApp(page)
  await expect.poll(() => shell.calls(page)).toContain('getState')
  await expect(pill(page)).toHaveCount(0)

  await shell.push(page, AVAILABLE)
  await expectNotice(page, 'available', 'Download')
  await expect(action(page)).toHaveAttribute('title', 'Update 0.6.9 ready to download')
  await expectAtBottom(page)
  await pill(page).screenshot({ path: `${SHOTS}/uc3-available-${browserName}.png` })

  await action(page).click()
  await expect.poll(() => shell.waiting(page, 'download')).toBe(true)
  await shell.push(page, at(0))
  await expectNotice(page, 'downloading', 'Downloading 0%')
  await shell.push(page, at(42.7))
  await expectNotice(page, 'downloading', 'Downloading 42%')
  await expect(action(page)).toHaveAttribute('title', 'Downloading update (42%)')
  await expect(action(page)).toHaveAttribute('aria-disabled', 'true')
  await action(page).click({ force: true })
  expect((await shell.calls(page)).filter((c) => c === 'download')).toHaveLength(1)
  await pill(page).screenshot({ path: `${SHOTS}/uc3-downloading-${browserName}.png` })

  await shell.push(page, DOWNLOADED)
  await shell.answer(page, 'download', { accepted: true, completed: true, state: DOWNLOADED })
  await expect(toast(page, 'Update downloaded')).toBeVisible()
  await expect(toast(page, 'Update downloaded')).toContainText('Use Restart in the update notice to install it.')
  await expectNotice(page, 'downloaded', 'Restart')
  await expect(action(page)).toHaveAttribute('title', 'Update 0.6.9 downloaded. Click to restart and install.')
  await expect(action(page)).not.toHaveAttribute('aria-disabled', 'true')
  await page.screenshot({ path: `${SHOTS}/uc3-downloaded-${browserName}.png` })
  await toast(page, 'Update downloaded').getByRole('button', { name: 'Read more' }).click()
  await expect.poll(() => shell.calls(page)).toContain('openRelease')

  // Nothing would be lost: Restart installs at once, without a second question.
  await action(page).click()
  await expect.poll(() => shell.waiting(page, 'install')).toBe(true)
  expect(await shell.calls(page)).not.toContain('confirmInstall')
  await expectNotice(page, 'downloaded', 'Restarting…')
  await expect(action(page)).toHaveAttribute('aria-disabled', 'true')
  await action(page).click({ force: true })
  expect((await shell.calls(page)).filter((c) => c === 'install')).toHaveLength(1)
  expect(await shell.installBodies(page)).toEqual([{ op: 'install' }])
  await shell.answer(page, 'install', { accepted: true, completed: true, state: DOWNLOADED })
})

test('UC-4: download errors show a home toast or a popout dialog, and both allow retry', async ({ page, browserName }) => {
  await installShell(page, AVAILABLE)
  await loadApp(page)
  await expectNotice(page, 'available', 'Download')
  await action(page).click()
  await expect.poll(() => shell.waiting(page, 'download')).toBe(true)
  await shell.push(page, at(30))
  await expectNotice(page, 'downloading', 'Downloading 30%')
  const failed: State = { ...AVAILABLE, message: 'The download stopped: The network connection was lost.', errorContext: 'download', canRetry: true }
  await shell.push(page, failed)
  await shell.answer(page, 'download', { accepted: true, completed: false, state: failed })
  await expect(toast(page, 'Could not download update')).toBeVisible()
  await expect(toast(page, 'Could not download update')).toContainText('The network connection was lost.')
  await expect(page.getByRole('dialog', { name: 'Could not update Walnut', exact: true })).toHaveCount(0)
  await expectNotice(page, 'available', 'Download')
  await expect(action(page)).toHaveAttribute('title', 'Update 0.6.9 ready to download')
  await expect(action(page)).not.toHaveAttribute('aria-disabled', 'true')
  await action(page).click()
  await expect.poll(async () => (await shell.calls(page)).filter((c) => c === 'download').length).toBe(2)
  await shell.push(page, DOWNLOADED)
  await shell.answer(page, 'download', { accepted: true, completed: true, state: DOWNLOADED })
  await expectNotice(page, 'downloaded', 'Restart')
  await expect(toast(page, 'Update downloaded')).toBeVisible()

  const child = await openSessionPopout(page)
  try {
    await expectNotice(child, 'available', 'Download')
    await expectAtBottom(child)
    await action(child).click()
    await expect.poll(() => shell.waiting(child, 'download')).toBe(true)
    await shell.push(child, at(30))
    await expectNotice(child, 'downloading', 'Downloading 30%')
    await shell.push(child, failed)
    await shell.answer(child, 'download', { accepted: true, completed: false, state: failed })
    const dialog = child.getByRole('dialog', { name: 'Could not update Walnut', exact: true })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('The network connection was lost.')
    await expect(toast(child, 'Could not download update')).toHaveCount(0)
    await child.screenshot({ path: `${SHOTS}/uc4-popout-download-error-${browserName}.png` })
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expectNotice(child, 'available', 'Download')
    await expect(action(child)).not.toHaveAttribute('aria-disabled', 'true')
    await action(child).click()
    await expect.poll(async () => (await shell.calls(child)).filter((c) => c === 'download').length).toBe(2)
    await expect.poll(() => shell.waiting(child, 'download')).toBe(true)
    await shell.answer(child, 'download', { accepted: false, completed: false, state: AVAILABLE })
    await expect(action(child)).not.toHaveAttribute('aria-disabled', 'true')
    await expect(dialog).toHaveCount(0)
  } finally {
    await child.close()
  }
})

test('unsent work in this window and another one is listed with Go there; Restart Anyway installs with force', async ({ page }) => {
  await installShell(page, DOWNLOADED)
  await loadApp(page)
  await shell.windows(page, [
    { id: 'main', title: 'Walnut', isSource: true, items: [] },
    { id: 'pop-1', title: 'Fix the login', isSource: false, items: [{ what: 'An attached image that is not sent', where: 'session “Fix the login”' }] },
  ])
  await page.evaluate(() => {
    const draft = document.createElement('textarea')
    draft.id = 'late-update-draft'
    draft.setAttribute('aria-label', 'Reply to the thread')
    draft.value = 'Keep this text nobody saves'
    document.body.append(draft)
  })
  await action(page).click()
  const dialog = page.getByRole('dialog', { name: 'Restart Walnut anyway?' })
  await expect(dialog).toContainText('This window')
  await expect(dialog).toContainText('Unsent text in the “Reply to the thread” box')
  await expect(dialog).toContainText('Window “Fix the login”')
  await expect(dialog).toContainText('An attached image that is not sent in session “Fix the login”')
  expect(await shell.calls(page)).not.toContain('install')
  await page.screenshot({ path: `${SHOTS}/release-unsaved-dialog.png` })
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('#late-update-draft')).toHaveValue('Keep this text nobody saves')

  // Go there on another window asks the shell to bring that window and item forward.
  await action(page).click()
  await dialog.locator('.unsaved-work-item', { hasText: 'attached image' }).getByRole('button', { name: 'Go there' }).click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(async () => (await page.evaluate(() => (window as any).__shell.bodies)).filter((b: { op: string }) => b.op === 'revealUnsaved')).toEqual([{ op: 'revealUnsaved', window: 'pop-1', index: 0 }])
  // Go there in this window focuses the box.
  await action(page).click()
  await dialog.locator('.unsaved-work-item', { hasText: 'Unsent text' }).getByRole('button', { name: 'Go there' }).click()
  await expect(page.locator('#late-update-draft')).toBeFocused()

  await action(page).click()
  await dialog.getByRole('button', { name: 'Restart Anyway' }).click()
  await expect.poll(() => shell.waiting(page, 'install')).toBe(true)
  expect(await shell.installBodies(page)).toEqual([{ op: 'install', force: true }])
  expect(await shell.calls(page)).not.toContain('confirmInstall')
  await shell.answer(page, 'install', { accepted: true, completed: true, state: DOWNLOADED })
})

test('a shell that checked every window and found nothing installs at once, telling the shell it checked', async ({ page }) => {
  await installShell(page, DOWNLOADED)
  await loadApp(page)
  await shell.windows(page, [
    { id: 'main', title: 'Walnut', isSource: true, items: [{ what: 'Unsent text', where: 'counted by the page itself' }] },
    { id: 'pop-1', title: 'Fix the login', isSource: false, items: [] },
  ])
  await action(page).click()
  await expect.poll(() => shell.waiting(page, 'install')).toBe(true)
  await expect(page.getByRole('dialog', { name: 'Restart Walnut anyway?' })).toHaveCount(0)
  expect(await shell.installBodies(page)).toEqual([{ op: 'install', force: true }])
  await shell.answer(page, 'install', { accepted: true, completed: true, state: DOWNLOADED })
})

test('UC-5: install errors keep Restart available and a second click retries', async ({ page }) => {
  await installShell(page, DOWNLOADED)
  await loadApp(page)
  await expectNotice(page, 'downloaded', 'Restart')
  await action(page).click()
  await expect.poll(() => shell.waiting(page, 'install')).toBe(true)
  const failed: State = { ...DOWNLOADED, message: 'Walnut cannot replace itself in /Volumes/Walnut. Move Walnut to the Applications folder, or download it again from the release page.', errorContext: 'install' }
  await shell.push(page, failed)
  await shell.answer(page, 'install', { accepted: true, completed: false, failed: true, state: failed })
  await expect(toast(page, 'Could not install update')).toContainText('Move Walnut to the Applications folder')
  await expect(action(page)).toHaveAttribute('title', 'Update 0.6.9 downloaded. Click to restart and install.')
  await expectNotice(page, 'downloaded', 'Restart')
  await expect(action(page)).not.toHaveAttribute('aria-disabled', 'true')
  await action(page).click()
  await expect.poll(async () => (await shell.calls(page)).filter((c) => c === 'install').length).toBe(2)
  await expect.poll(() => shell.waiting(page, 'install')).toBe(true)
  await shell.answer(page, 'install', { accepted: true, completed: true, state: DOWNLOADED })
})

test('UC-6: one notice docked in the rail, collapsed or expanded; Settings drives the same flow', async ({ page, browserName }) => {
  await installShell(page, AVAILABLE)
  await loadApp(page)
  await expect(page.locator('#primary-sidebar')).toHaveClass(/collapsed/)
  await expectNotice(page, 'available', 'Download')
  await expectAtBottom(page)
  await page.screenshot({ path: `${SHOTS}/uc6-collapsed-available-${browserName}.png` })
  await shell.push(page, at(64))
  await expectNotice(page, 'downloading', 'Downloading 64%')
  await expectAtBottom(page)
  await pill(page).screenshot({ path: `${SHOTS}/uc6-collapsed-downloading-${browserName}.png` })
  await shell.push(page, AVAILABLE)
  await expectNotice(page, 'available', 'Download')

  await page.getByRole('button', { name: 'Expand sidebar' }).click()
  await expect(page.locator('#primary-sidebar')).not.toHaveClass(/collapsed/)
  await expectNotice(page, 'available', 'Download')
  await expectAtBottom(page)
  await expect(page.locator('.stale-build-pill-text')).toBeVisible()
  await page.screenshot({ path: `${SHOTS}/uc6-expanded-${browserName}.png` })

  await page.getByTestId('sidebar-core-app-settings').click()
  const settings = page.getByTestId('settings-app-update-btn')
  await expect(settings).toHaveText('Download')
  await expectNotice(page, 'available', 'Download')
  await expectAtBottom(page)
  await settings.click()
  await expect.poll(() => shell.waiting(page, 'download')).toBe(true)
  await shell.push(page, at(10))
  await expect(settings).toHaveText('Downloading...')
  await expect(settings).toBeDisabled()
  await expect(page.getByTestId('settings-app-update-row')).toContainText('Downloading update (10%).')
  await expectNotice(page, 'downloading', 'Downloading 10%')
  await expect(action(page)).toHaveAttribute('aria-disabled', 'true')
  await action(page).click({ force: true })
  expect((await shell.calls(page)).filter((c) => c === 'download')).toHaveLength(1)
  await page.getByTestId('settings-app-update-row').screenshot({ path: `${SHOTS}/uc6-settings-downloading-${browserName}.png` })
  await shell.push(page, DOWNLOADED)
  await shell.answer(page, 'download', { accepted: true, completed: true, state: DOWNLOADED })
  await expect(settings).toHaveText('Restart to Update')
  await expect(settings).toBeEnabled()
  await expectNotice(page, 'downloaded', 'Restart')
  await settings.click()
  await expect.poll(() => shell.waiting(page, 'confirmInstall')).toBe(true)
  await shell.answer(page, 'confirmInstall', false)
  await expect(settings).toBeEnabled()
  expect(await shell.calls(page)).not.toContain('install')
  await settings.click()
  await expect.poll(() => shell.waiting(page, 'confirmInstall')).toBe(true)
  await shell.answer(page, 'confirmInstall', true)
  await expect.poll(() => shell.waiting(page, 'install')).toBe(true)
  await shell.answer(page, 'install', { accepted: true, completed: true, state: DOWNLOADED })
})

test('UC-7: an app that cannot update itself explains why in Settings and offers no update notice', async ({ page }) => {
  await installShell(page, { ...IDLE, enabled: false, status: 'disabled', disabledReason: 'Move Walnut to the Applications folder to get updates.' })
  await loadApp(page)
  await expect(page.locator('.sidebar-notification-btn')).toBeVisible()
  await expect(pill(page)).toHaveCount(0)
  await expectNoSidebarUpdates(page)
  await page.getByTestId('sidebar-core-app-settings').click()
  await expect(page.getByTestId('settings-app-update-row')).toContainText('Move Walnut to the Applications folder to get updates.')
  await expect(page.getByTestId('settings-app-update-btn')).toHaveCount(0)
  await page.getByTestId('settings-app-update-row').screenshot({ path: `${SHOTS}/uc7-settings-updates-off.png` })
})

test('UC-7: the other Mac app: Download, then Restart to Switch, in Settings only and on a press only', async ({ page, browserName }) => {
  const other = { edition: 'chromium', available: true, version: '0.6.9' }
  await installShell(page, IDLE)
  await loadApp(page)
  await page.getByTestId('sidebar-core-app-settings').click()
  await expect(page.getByTestId('settings-app-update-row')).toBeVisible()
  const row = page.getByTestId('settings-mac-edition-row')
  const btn = page.getByTestId('settings-mac-edition-btn')
  // Not known yet, or not in the release: nothing is offered. For a newer macOS: that is said, with no button.
  await expect(row).toHaveCount(0)
  await shell.push(page, { ...IDLE, otherEdition: { ...other, available: false, minMacos: '15.0' } })
  await expect(row).toContainText('It needs macOS 15.0 or later.')
  await expect(btn).toHaveCount(0)
  await row.screenshot({ path: `${SHOTS}/uc7-old-macos-${browserName}.png` })
  await shell.push(page, { ...IDLE, otherEdition: { ...other, available: false } })
  await expect(row).toHaveCount(0)

  const offered: State = { ...IDLE, otherEdition: other }
  await shell.push(page, offered)
  await expect(row).toContainText('Use the new Mac app')
  await expect(row).toContainText('Same Walnut on the engine Chrome uses. You can switch back at any time.')
  await expect(btn).toHaveText('Download')
  await page.locator('#general').screenshot({ path: `${SHOTS}/uc7-offered-${browserName}.png` })
  await btn.click()
  await expect.poll(() => shell.waiting(page, 'downloadEdition')).toBe(true)
  const loading: State = { ...offered, status: 'downloading', downloadPercent: 40, otherEdition: { ...other, step: 'downloading' } }
  await shell.push(page, loading)
  await expect(row).toContainText('Downloading (40%).')
  await expect(btn).toBeDisabled()
  // It is not the update: that row and the notice say nothing of it.
  await expect(page.getByTestId('settings-app-update-row')).toContainText('Current version of the app.')
  await expect(pill(page)).toHaveCount(0)
  await row.screenshot({ path: `${SHOTS}/uc7-downloading-${browserName}.png` })

  // A failure stays readable on the row, and the next press tries again.
  const broken: State = { ...offered, message: 'The download stopped: offline', errorContext: 'change' }
  await shell.push(page, broken)
  await shell.answer(page, 'downloadEdition', { accepted: true, completed: false, state: broken })
  await expect(row).toContainText('The download stopped: offline')
  await expect(btn).toHaveText('Download')
  await btn.click()
  const ready: State = { ...offered, otherEdition: { ...other, step: 'downloaded' } }
  await expect.poll(() => shell.waiting(page, 'downloadEdition')).toBe(true)
  await shell.push(page, ready)
  await shell.answer(page, 'downloadEdition', { accepted: true, completed: true, state: ready })
  await expect(btn).toHaveText('Restart to Switch')
  await expect(pill(page)).toHaveCount(0)
  expect(await shell.calls(page)).not.toContain('changeEdition')

  // Refused, though nothing failed: the row still says why.
  await btn.click()
  await expect.poll(() => shell.waiting(page, 'changeEdition')).toBe(true)
  await shell.answer(page, 'changeEdition', { accepted: false, completed: false, failed: false, why: 'Walnut is downloading. Try again once that has ended.', state: ready })
  await expect(row).toContainText('Walnut is downloading. Try again once that has ended.')
  await expect(btn).toHaveText('Restart to Switch')

  // Another window holds unsent work: the same question as for an update.
  await page.evaluate(() => { (window as unknown as Record<string, unknown>).__shellWindows = [{ id: '2', title: 'Plan', isSource: false, items: [{ what: 'Unsent message', where: 'Plan' }] }] })
  await btn.click()
  await expect(page.getByTestId('unsaved-work')).toContainText('Unsent message in Plan')
  expect((await shell.calls(page)).filter((c) => c === 'changeEdition')).toHaveLength(1)
  await page.getByRole('button', { name: 'Restart Anyway' }).click()
  await expect.poll(() => shell.waiting(page, 'changeEdition')).toBe(true)
  await expect(btn).toHaveText('Restarting...')
  expect(await shell.calls(page)).not.toContain('install')

  // The way back, in that app.
  await shell.answer(page, 'changeEdition', { accepted: true, completed: false, failed: false, state: ready })
  await shell.push(page, { ...IDLE, otherEdition: { edition: 'swift', available: true, version: '0.6.8' } })
  await expect(row).toContainText('Go back to the previous Mac app')
  await expect(row).toContainText('Your drafts and settings stay.')
  await row.screenshot({ path: `${SHOTS}/uc7-back-${browserName}.png` })
})
