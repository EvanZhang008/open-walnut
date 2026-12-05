/**
 * Settings > Voice > Dictate in any app: the Mac app's dictation key can be changed there
 * (2026-12-04, the user: "this should have in voice recognition for me to set the shortcut").
 * The app owns the key (desktop/DictationBridge.swift); here a stand-in answers the page's
 * `walnutDictation` requests with the app's own answers, so the test sees what the page asks
 * for and what it shows for each answer. The app's rules themselves are tested natively
 * (tests/desktop/dictation-shortcut-tests.swift).
 *
 *  - a browser has no such row;
 *  - the row shows the key as key caps; Change listens, Esc keeps the old key;
 *  - a new key press is sent as its chord and its physical key, and shown once the app took it;
 *  - a key Walnut itself answers to (a command, a fixed key, a menu key) is refused by the page,
 *    with who has it, and never reaches the app;
 *  - a key the app refuses says why under the row and the old key stays;
 *  - Reset puts the default back; a key macOS did not register says so;
 *  - Settings > Keyboard shortcuts refuses a command the key dictation has now, not the old one.
 * Screenshots only when DICTATION_KEY_SHOTS names a directory for them.
 */
import { test, expect, type Page } from '@playwright/test'
import fs from 'node:fs/promises'

test.setTimeout(120_000)
const SHOTS = process.env.DICTATION_KEY_SHOTS

interface FakeApp { chord: string; registered: boolean; requests: Array<Record<string, string>> }

/** The page runs as the Mac app does: its message handlers, with a dictation key to ask for. */
async function asMacApp(page: Page, start: { chord?: string; registered?: boolean } = {}) {
  await page.addInitScript((initial) => {
    // A Mac, as the app is: the key caps and the commands' keys are the Mac app's.
    Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel', configurable: true })
    if ('userAgentData' in Navigator.prototype) {
      Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => ({ platform: 'macOS', mobile: false, brands: [] }), configurable: true })
    }
    const DEFAULT = 'Cmd+Ctrl+Alt+D'
    const app = { chord: initial.chord ?? DEFAULT, registered: initial.registered ?? true, requests: [] as Array<Record<string, string>> }
    const answer = (error?: string) => ({
      chord: app.chord, defaultChord: DEFAULT, isDefault: app.chord === DEFAULT, registered: app.registered, ...(error ? { error } : {}),
    })
    const walnutDictation = {
      postMessage: async (m: Record<string, string>) => {
        app.requests.push(m)
        if (m.op === 'get') return answer()
        if (m.op === 'reset') { app.chord = DEFAULT; app.registered = true; return answer() }
        if (m.op === 'set') {
          // The app's own words for each refusal (desktop/DictationShortcut.swift).
          if (m.chord === 'Alt+D') return answer('⌥D types or runs a command in other apps. Hold two of ⌘ ⌃ ⌥ with it, or use a function key.')
          if (m.chord === 'Cmd+Ctrl+Shift+4') return answer('⌘⌃⇧4 is a macOS shortcut (System Settings, Keyboard, Keyboard Shortcuts).')
          app.chord = m.chord
          app.registered = true
          return answer()
        }
        throw new Error('unknown dictation request')
      },
    }
    const handlers = { walnutChrome: { postMessage: () => {} }, walnutDictation }
    Object.defineProperty(window, 'webkit', { value: { messageHandlers: handlers }, configurable: true })
    ;(window as unknown as { __fakeDictationApp: typeof app }).__fakeDictationApp = app
    try { localStorage.removeItem('walnut:dictation-key') } catch { /* off */ }
  }, start)
}

const fakeApp = (page: Page) => page.evaluate(() => (window as unknown as { __fakeDictationApp: FakeApp }).__fakeDictationApp)

async function openVoice(page: Page) {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/settings')
  await expect(page.locator('.settings-nav')).toBeVisible({ timeout: 30_000 })
  const item = page.getByTestId('settings-nav-stt')
  await item.scrollIntoViewIfNeeded()
  await item.click()
  await expect(item).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('stt-while-dictating')).toBeVisible({ timeout: 30_000 })
}

async function shot(page: Page, name: string) {
  if (!SHOTS) return
  await fs.mkdir(SHOTS, { recursive: true })
  await page.getByTestId('stt-dictation-key').screenshot({ path: `${SHOTS}/${name}.png`, scale: 'css' })
}

test('a browser has no dictation key to set', async ({ page }) => {
  await openVoice(page)
  await expect(page.getByTestId('stt-dictation-key')).toHaveCount(0)
})

test('the Mac app shows the dictation key, changes it, says why a key is refused, and resets it', async ({ page }) => {
  await asMacApp(page)
  await openVoice(page)
  const group = page.getByTestId('stt-dictation-key')
  const caps = group.locator('kbd')
  const alert = (text: string) => group.getByRole('alert').filter({ hasText: text })
  const sets = async () => (await fakeApp(page)).requests.filter((r) => r.op !== 'get')
  await expect(group).toBeVisible()
  await expect(group).toContainText('Dictate in any app')
  await expect(group).toContainText('Press it to start dictating, and again to stop.')
  await expect(group.getByRole('button', { name: 'Change the dictation shortcut' })).toBeVisible()
  await expect(caps).toHaveText(['⌘', '⌃', '⌥', 'D'])
  // The default key has nothing to reset.
  await expect(page.getByTestId('dictation-key-reset')).toHaveCount(0)
  await shot(page, '1-default')

  // Change listens; Esc keeps the old key and asks the app for nothing.
  await page.getByTestId('dictation-key-change').click()
  await expect(group.locator('[data-listening="true"]')).toBeVisible()
  await expect(group).toContainText('Press the new keys. Esc keeps the old ones.')
  // The key that reads Cancel is named Cancel.
  await expect(group.getByRole('button', { name: 'Cancel changing the dictation shortcut' })).toBeVisible()
  await shot(page, '2-listening')
  await page.keyboard.press('Escape')
  await expect(group.locator('[data-listening="true"]')).toHaveCount(0)
  await expect(caps).toHaveText(['⌘', '⌃', '⌥', 'D'])
  expect(await sets()).toEqual([])

  // A new key: the app gets the chord and the physical key, and the row shows what the app took.
  const change = page.getByTestId('dictation-key-change')
  // Across the row only: the page above may still be loading and move the row down.
  const place = async () => { const box = (await change.boundingBox())!; return { x: box.x, width: box.width } }
  const atRest = await place()
  await change.click()
  await page.keyboard.press('Control+Alt+J')
  await expect(caps).toHaveText(['⌃', '⌥', 'J'])
  expect((await sets()).at(-1)).toEqual({ op: 'set', chord: 'Ctrl+Alt+J', code: 'KeyJ' })
  await expect(group).toContainText('Default: ⌘⌃⌥D')
  const reset = page.getByTestId('dictation-key-reset')
  await expect(reset).toBeVisible()
  // Reset came in before Change, which did not move: the pointer that pressed Change is still
  // over Change, never over Reset (one more click there used to put the default back).
  expect(await place()).toEqual(atRest)
  const resetBox = (await reset.boundingBox())!
  expect(resetBox.x + resetBox.width).toBeLessThanOrEqual(atRest.x)
  await shot(page, '3-changed')

  // The keys stay put while the row listens: Change reads Cancel in the same place and at the
  // same width, and Reset keeps its room unseen, so nothing slides out from under the pointer.
  await change.click()
  await expect(change).toHaveText('Cancel')
  expect(await place()).toEqual(atRest)
  await expect(page.getByTestId('dictation-key-reset')).toBeHidden()
  await expect(page.getByTestId('dictation-key-reset')).toBeDisabled()
  await change.click()
  await expect(change).toHaveText('Change')
  expect(await place()).toEqual(atRest)
  await expect(page.getByTestId('dictation-key-reset')).toBeVisible()

  // A key Walnut's own page answers to: refused here with who has it, never sent to the app
  // (a global key is taken before the page sees it, so that command would stop working).
  const before = (await sets()).length
  for (const [press, who] of [
    ['Meta+K', '⌘K is already "Search tasks".'],
    ['Meta+Shift+O', '⌘⇧O is already "Find a session".'],
    ['Meta+Shift+E', 'which cannot change'],
    ['Meta+Shift+W', "⌘⇧W belongs to the Mac app's menus."],
  ] as const) {
    await page.getByTestId('dictation-key-change').click()
    await expect(group.getByRole('alert')).toHaveCount(0)
    await page.keyboard.press(press)
    await expect(alert(who), press).toBeVisible()
    await expect(caps).toHaveText(['⌃', '⌥', 'J'])
  }
  expect((await sets()).length, 'none of them reached the app').toBe(before)
  // And the page ran none of them while the row listened.
  await expect(page.getByTestId('settings-nav-stt')).toHaveAttribute('aria-current', 'page')
  await shot(page, '4-walnut-own-key')

  // A key the app refuses: its reason sits under the row, and the key that works stays.
  await page.getByTestId('dictation-key-change').click()
  await page.keyboard.press('Alt+D')
  await expect(alert('⌥D types or runs a command in other apps.')).toBeVisible()
  await expect(caps).toHaveText(['⌃', '⌥', 'J'])
  expect((await sets()).at(-1)).toEqual({ op: 'set', chord: 'Alt+D', code: 'KeyD' })
  await shot(page, '5-refused-by-the-app')
  // A key macOS itself uses.
  await page.getByTestId('dictation-key-change').click()
  await expect(alert('types or runs a command')).toHaveCount(0)
  await page.keyboard.press('Meta+Control+Shift+4')
  await expect(alert('⌘⌃⇧4 is a macOS shortcut')).toBeVisible()
  await expect(caps).toHaveText(['⌃', '⌥', 'J'])
  // A key no chord ends in never reaches the app.
  const asked = (await sets()).length
  await page.getByTestId('dictation-key-change').click()
  await page.keyboard.press('Control+Alt+CapsLock')
  await expect(alert('That key cannot be the shortcut')).toBeVisible()
  // The key it already has changes nothing and asks nothing.
  await page.getByTestId('dictation-key-change').click()
  await page.keyboard.press('Control+Alt+J')
  await expect(group.locator('[data-listening="true"]')).toHaveCount(0)
  await expect(group.getByRole('alert')).toHaveCount(0)
  expect((await sets()).length).toBe(asked)

  // A function key alone is a key.
  await page.getByTestId('dictation-key-change').click()
  await page.keyboard.press('F6')
  await expect(caps).toHaveText(['F6'])
  expect((await sets()).at(-1)).toEqual({ op: 'set', chord: 'F6', code: 'F6' })

  // Reset puts the default back.
  await page.getByTestId('dictation-key-reset').click()
  await expect(caps).toHaveText(['⌘', '⌃', '⌥', 'D'])
  await expect(page.getByTestId('dictation-key-reset')).toHaveCount(0)
  await expect(group.getByRole('alert')).toHaveCount(0)
  expect((await sets()).at(-1)).toEqual({ op: 'reset' })
})

test('a key macOS did not register says so, and choosing another clears it', async ({ page }) => {
  await asMacApp(page, { chord: 'Ctrl+Alt+J', registered: false })
  await openVoice(page)
  const group = page.getByTestId('stt-dictation-key')
  await expect(group.locator('kbd')).toHaveText(['⌃', '⌥', 'J'])
  await expect(group.getByRole('alert')).toContainText('macOS did not give Walnut this shortcut, so it does not start dictation. Choose another.')
  await shot(page, '6-not-registered')
  // Choosing one the app can register clears it.
  await page.getByTestId('dictation-key-change').click()
  await page.keyboard.press('Control+Alt+V')
  await expect(group.locator('kbd')).toHaveText(['⌃', '⌥', 'V'])
  await expect(group.getByRole('alert')).toHaveCount(0)
})

test('Keyboard shortcuts refuses a command the key dictation has now', async ({ page }) => {
  await asMacApp(page, { chord: 'Ctrl+Alt+J' })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/settings#shortcuts')
  const row = page.locator('[data-shortcut="task.new"]')
  await expect(row).toBeVisible({ timeout: 30_000 })
  await expect(row.locator('kbd')).toHaveText(['⌘', 'N'])
  // The page asked the app which key dictation has.
  await expect.poll(async () => (await fakeApp(page)).requests.map((r) => r.op)).toContain('get')
  await page.getByTestId('shortcut-change-task.new').click()
  await expect(row).toHaveAttribute('data-listening', 'true')
  await page.keyboard.press('Control+Alt+J')
  await expect(page.getByRole('alert').filter({ hasText: '⌃⌥J starts dictation in any app (Settings, Voice).' })).toBeVisible()
  await expect(row.locator('kbd')).toHaveText(['⌘', 'N'])
  // Nothing was saved for the command.
  const res = await page.request.get('/api/config')
  expect(((await res.json()) as { config: { ui?: { shortcuts?: Record<string, Record<string, string>> } } }).config.ui?.shortcuts?.['mac-app']?.['task.new']).toBeUndefined()
})
