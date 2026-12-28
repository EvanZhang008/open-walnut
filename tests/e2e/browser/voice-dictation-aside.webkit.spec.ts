/**
 * Voice mode stands aside while he dictates, in WebKit, the Mac app's engine: a second stream of the
 * microphone opens beside the conversation's own, and the conversation hears again once it is closed.
 * Scenarios: voice-dictation-aside-scenarios.ts. Playwright's Linux WebKit has no MediaRecorder: a
 * stand-in records there (webkit-recorder.ts), which is enough here, where the speech engine is a
 * stand-in too and no scenario judges a clip's sound.
 */
import { devices, expect, test } from '@playwright/test'
import { ENGINE_CHECK, VOICE_TEST_UA_MARK, useStandInRecorder } from './webkit-recorder'
import { registerDictationAsideScenarios } from './voice-dictation-aside-scenarios'

test.use({ browserName: 'webkit', userAgent: devices['Desktop Safari'].userAgent + VOICE_TEST_UA_MARK })

test(ENGINE_CHECK, async ({ browserName }) => {
  expect(browserName).toBe('webkit')
})

test.describe('voice mode stands aside while he dictates (WebKit)', () => {
  test.beforeEach(async ({ page }) => { await useStandInRecorder(page) })
  registerDictationAsideScenarios()
})
