/**
 * The same takes in WebKit, the Mac app's engine, where the words typed after a refused
 * microphone were lost (2026-12-18). Scenarios: mic-typing-caret-helpers.ts.
 *
 * Playwright's Linux WebKit has no MediaRecorder: the helpers put a stand-in one in the page there
 * (webkit-recorder.ts useStandInRecorder), and the one scenario that needs the page to hear a
 * silent microphone skips itself; on a Mac it runs.
 */
import { devices, expect, test } from '@playwright/test'
import { ENGINE_CHECK, VOICE_TEST_UA_MARK } from './webkit-recorder'
import { registerMicTypingCaretScenarios } from './mic-typing-caret-helpers'

test.use({ browserName: 'webkit', userAgent: devices['Desktop Safari'].userAgent + VOICE_TEST_UA_MARK })

test(ENGINE_CHECK, async ({ browserName }) => {
  expect(browserName).toBe('webkit')
})

registerMicTypingCaretScenarios()
