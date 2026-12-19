/**
 * The reader's place over a round of full screen on the heavy Home, in WebKit (the Mac app's engine,
 * where the layer release pass runs), in whichever project runs it. What it checks and why:
 * tests/e2e/browser/fullscreen-reading-place.ts.
 */
import { devices, expect, test } from '@playwright/test'
import { defineReadingPlaceTest } from './fullscreen-reading-place'

test.use({ browserName: 'webkit', userAgent: devices['Desktop Safari'].userAgent })

test('really runs in WebKit', async ({ browserName }) => {
  expect(browserName).toBe('webkit')
})

defineReadingPlaceTest()
