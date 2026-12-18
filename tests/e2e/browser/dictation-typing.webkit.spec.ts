/**
 * A word typed while a take's words land stays whole, in WebKit, the Mac app's engine.
 * Scenarios: dictation-typing-helpers.ts.
 *
 * Every scenario records a take, and a recording needs the synthetic microphone's AudioContext,
 * which WebKit under automation gets only with the voice-test agent below, and a real
 * AudioContext opens a Mac's audio output. So this file is for Playwright's Linux WebKit, not
 * for a person's Mac. Linux WebKit has no MediaRecorder: the helpers put a stand-in one in the
 * page there (webkit-recorder.ts useStandInRecorder), and a scenario that needs a live draft
 * ends with no conclusion when the stand-in's take gives none.
 */
import { devices, expect, test } from '@playwright/test'
import { ENGINE_CHECK, VOICE_TEST_UA_MARK } from './webkit-recorder'
import { registerDictationTypingScenarios } from './dictation-typing-helpers'

test.use({ browserName: 'webkit', userAgent: devices['Desktop Safari'].userAgent + VOICE_TEST_UA_MARK })

test(ENGINE_CHECK, async ({ browserName }) => {
  expect(browserName).toBe('webkit')
})

registerDictationTypingScenarios()
