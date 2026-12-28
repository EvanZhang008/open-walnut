/**
 * The card that says voice is on in WebKit, the Mac app's engine, where layers, hit testing and
 * layout can differ from Chromium's. Its essential cases, each the Chromium spec's own body
 * (voice-elsewhere-scenarios.ts): on another page with Back and Turn off, over a dialog's mask and
 * a picture shown large, alone of the corner's notices over a mask, Back with unsaved words in a
 * dialog, two conversations at once, and the row in a phone's window.
 *
 * These judge what is drawn and what a press lands on, not a recording, so they run in Playwright's
 * Linux WebKit too: it has no MediaRecorder, and a stand-in one is put in the page there
 * (webkit-recorder.ts useStandInRecorder). A CI Mac runs them every night with the engine's own
 * recorder (scripts/test-desktop-voice.sh).
 */
import { devices, expect, test } from '@playwright/test'
import { dropFakes } from './route-teardown'
import { PHONE } from './voice-elsewhere-helpers'
import {
  registerAloneUnderDialogScenario, registerDialogScenario, registerLeftOnScenario, registerPhoneTallDialogScenario, registerPhoneWindowScenario, registerPictureScenario,
  registerTwoVoicesScenario, registerUnsavedDialogScenario,
} from './voice-elsewhere-scenarios'
import { ENGINE_CHECK, VOICE_TEST_UA_MARK, useStandInRecorder } from './webkit-recorder'

test.use({ browserName: 'webkit', userAgent: devices['Desktop Safari'].userAgent + VOICE_TEST_UA_MARK })

test(ENGINE_CHECK, async ({ browserName }) => {
  expect(browserName).toBe('webkit')
})

/**
 * A session title short enough to stand beside the row's words in any font. Playwright's Linux WebKit
 * draws the page in a fallback font about a seventh wider than Chromium's there: with the fixture's own
 * title the row's words are 450px, 10 more than the notice stack is wide, so the task goes under them
 * (a row of 46px), and the greyed row, which has no status word, is one line again (40px) 6px lower.
 */
const SHORT_TITLE = 'Fix the redirect'

test.beforeEach(async ({ page }) => { await useStandInRecorder(page) })
test.afterEach(async ({ page }) => { await dropFakes(page) })

test.describe('in a desktop window', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  registerLeftOnScenario()
  registerDialogScenario({ title: SHORT_TITLE })
  registerAloneUnderDialogScenario()
  registerUnsavedDialogScenario()
  // The answer's picture is drawn twice, and its first copy lies half above the chat's top. The chat pins
  // itself to its end again when a driver scrolls it: Chromium's press lands before that, WebKit's never does.
  registerPictureScenario({ inView: true })
  registerPhoneWindowScenario()
  registerTwoVoicesScenario()
})

test.describe('from the session\'s own page on the phone', () => {
  test.use({ viewport: PHONE })

  registerPhoneTallDialogScenario()
})
