/**
 * The takes that record and still end without words, in WebKit, the Mac app's engine: no sound,
 * an empty transcription, a failed one. Scenarios: mic-typing-caret-helpers.ts.
 *
 * A recording needs the synthetic microphone's AudioContext, which WebKit under automation gets
 * only with the voice-test agent below, and a real AudioContext opens a Mac's audio output. So
 * this file is for Playwright's Linux WebKit, not for a person's Mac. Linux WebKit has no
 * MediaRecorder: the helpers put a stand-in one in the page there (webkit-recorder.ts
 * useStandInRecorder), and the take with no sound, which needs the page to hear a silent
 * microphone, skips itself.
 *
 * The takes that end before a stream is open (a refused microphone, one that fails to start) are
 * in mic-typing-caret-refused.webkit.spec.ts, under a plain agent that gets no AudioContext at
 * all: that file is the one that may run on a Mac.
 */
import { devices, expect, test } from '@playwright/test'
import { ENGINE_CHECK, VOICE_TEST_UA_MARK } from './webkit-recorder'
import { registerRecordedTakeScenarios } from './mic-typing-caret-helpers'

test.use({ browserName: 'webkit', userAgent: devices['Desktop Safari'].userAgent + VOICE_TEST_UA_MARK })

test(ENGINE_CHECK, async ({ browserName }) => {
  expect(browserName).toBe('webkit')
})

registerRecordedTakeScenarios()
