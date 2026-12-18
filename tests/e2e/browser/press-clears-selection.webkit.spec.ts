/**
 * The same presses in WebKit, the Mac app's engine, where the caret of a place being typed in is
 * part of the page's selection (2026-12-18). Scenarios: press-clears-selection-helpers.ts.
 */
import { devices, expect, test } from '@playwright/test'
import { registerPressClearsSelectionScenarios } from './press-clears-selection-helpers'

test.use({ browserName: 'webkit', userAgent: devices['Desktop Safari'].userAgent })

test('really runs in WebKit', async ({ browserName }) => {
  expect(browserName).toBe('webkit')
})

registerPressClearsSelectionScenarios()
