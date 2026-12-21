/**
 * A second that turns while Home > Org renders costs the switch nothing, on the heavy page with its
 * chats working, in WebKit (the Mac app's engine), in whichever project runs it: CI runs its Chromium
 * projects only, and launches WebKit for the `*.webkit.spec.ts` specs. What it holds and why:
 * tests/e2e/browser/page-switch-working-draws.ts.
 */
import { devices, expect, test } from '@playwright/test'
import { defineSwitchWorkingDrawsTest } from './page-switch-working-draws'

test.use({ browserName: 'webkit', userAgent: devices['Desktop Safari'].userAgent })

test('really runs in WebKit', async ({ browserName }) => {
  expect(browserName).toBe('webkit')
})

// Counts alone: the lab's WebKit has no switch without a second in it to compare times with.
defineSwitchWorkingDrawsTest({ times: false })
