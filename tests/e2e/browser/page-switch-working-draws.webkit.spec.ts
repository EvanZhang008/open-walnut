/**
 * A second that turns while Home > Org renders starts that render no second time, on the heavy page
 * with its chats working, in WebKit (the Mac app's engine), in whichever project runs it: CI runs its
 * Chromium projects only, and launches WebKit for the `*.webkit.spec.ts` specs. What it holds and
 * why: tests/e2e/browser/page-switch-working-draws.ts.
 *
 * Not known to be red on every run of the front end as it was (that file's header has the
 * numbers): it was in the two runs made on a loaded machine; on a quiet one, where a line's second
 * landed in few of WebKit's switches, it is not measured and may pass. The Chromium spec is the one
 * that goes red each time.
 */
import { devices, expect, test } from '@playwright/test'
import { defineSwitchWorkingDrawsTest } from './page-switch-working-draws'

test.use({ browserName: 'webkit', userAgent: devices['Desktop Safari'].userAgent })

test('really runs in WebKit', async ({ browserName }) => {
  expect(browserName).toBe('webkit')
})

// Eight: a switch takes WebKit three times as long as Chromium here.
defineSwitchWorkingDrawsTest({ switches: 8 })
