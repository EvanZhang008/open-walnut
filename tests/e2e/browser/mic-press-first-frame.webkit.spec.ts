/**
 * The same presses in WebKit, the Mac app's engine, where the 2026-12-17 report came from: its
 * page drew no frame while the microphone opened. Scenarios: mic-press-first-frame-helpers.ts.
 *
 * These judge the press and the start, not a recording, so they run in Playwright's Linux WebKit
 * too: it has no MediaRecorder, and the helpers put a stand-in one in the page there
 * (webkit-recorder.ts useStandInRecorder).
 */
import { devices, expect, test } from '@playwright/test'
import { ENGINE_CHECK, VOICE_TEST_UA_MARK } from './webkit-recorder'
import { registerMicPressScenarios } from './mic-press-first-frame-helpers'

test.use({ browserName: 'webkit', userAgent: devices['Desktop Safari'].userAgent + VOICE_TEST_UA_MARK })

test(ENGINE_CHECK, async ({ browserName }) => {
  expect(browserName).toBe('webkit')
})

registerMicPressScenarios()
