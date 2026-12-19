/**
 * The seeded walk over full screen on the heavy Home, in WebKit (the Mac app's engine, where the layer
 * release pass runs), in whichever project runs it. What it checks and why:
 * tests/e2e/browser/fullscreen-reading-place-walk.ts.
 */
import { devices, expect, test } from '@playwright/test'
import { defineReadingPlaceWalk } from './fullscreen-reading-place-walk'

test.use({ browserName: 'webkit', userAgent: devices['Desktop Safari'].userAgent })

test('really runs in WebKit', async ({ browserName }) => {
  expect(browserName).toBe('webkit')
})

defineReadingPlaceWalk()
