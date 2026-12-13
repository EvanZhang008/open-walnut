/**
 * /open-ref keeps its reference when the user's prefs answer after the page drew.
 *
 * 2026-12-12, the nightly browser specs (agent-text-paths.spec.ts, three cases red): a browser's
 * first run entered /open-ref by a link. The page drew, took the reference off its address (the
 * token must not stay in the history), and a moment later the prefs answered: the app was mounted
 * a second time (web/src/utils/ui-prefs-remount.ts), read the bare address, and showed "This
 * reference is not valid" where the Open button had been.
 *
 * The prefs answer is HELD here until the page has drawn, then given: the order is the test's,
 * never a clock's (browser-spec-held-answer-guard.test.ts). The class (any page that takes a value
 * off its URL) is tests/web/url-taken-guard.test.ts; the first run's one render is
 * tests/web/console-boot-waits.test.ts.
 */
import { test, expect } from '@playwright/test'
import { press } from './real-press'

/** The one clock is the test's own: a wait for something to show asserts no time (boot-server-slow.spec.ts). */
const TEST_MS = 300_000
test.setTimeout(TEST_MS)
const PREF = 'open-walnut-home-chat-visible'
const FILE = '/tmp/open-ref-late-prefs.md'

test('a first run entering /open-ref: the reference and its Open button stay when the prefs answer after the page drew', async ({ page, baseURL }) => {
  let open!: () => void
  const opened = new Promise<void>((r) => { open = r })
  let asked = 0
  await page.route(/\/api\/ui-prefs(\?|$)/, async (route) => {
    if (route.request().method() !== 'GET') { await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); return }
    asked++
    await opened
    // A read the page gave up on meanwhile has nobody to answer.
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ prefs: { [PREF]: { v: 'false', ts: 1 } } }) }).catch(() => {})
  })

  await page.setContent(`<a href="${baseURL}/open-ref?kind=file&path=${encodeURIComponent(FILE)}">Open reference</a>`)
  await press(page, page.getByRole('link', { name: 'Open reference', exact: true }))
  const button = page.getByRole('button', { name: 'Open', exact: true })
  await expect(button).toBeVisible({ timeout: TEST_MS })
  await expect(page.getByText(FILE, { exact: true })).toBeVisible()
  // The address no longer carries the reference: only the page holds it.
  await expect(page).toHaveURL(`${baseURL}/open-ref`)
  // A second mount would draw a new button: this one is marked.
  await button.evaluate((el) => { (el as HTMLElement).dataset.firstMount = '1' })
  expect(asked, 'the page asked for the prefs, and has no answer yet').toBeGreaterThan(0)

  open()
  // The answer was applied: the server's value is in this browser's storage.
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), PREF), { timeout: TEST_MS }).toBe('false')
  // A second mount is asked for in the same turn as that write: a task after it, then two frames,
  // and it has committed if there was one.
  await page.evaluate(() => new Promise<void>((done) => {
    const after = new MessageChannel()
    after.port1.onmessage = () => requestAnimationFrame(() => requestAnimationFrame(() => done()))
    after.port2.postMessage(0)
  }))

  await expect(page.getByText('This reference is not valid.')).toHaveCount(0)
  await expect(page.getByText(FILE, { exact: true })).toBeVisible()
  await expect(button).toBeVisible()
  await expect(button).toHaveAttribute('data-first-mount', '1')
})
