/**
 * The quick bar closed in the middle of a take, in WebKit (the Mac app's engine): nothing is sent
 * and nothing records out of sight. Scenarios: quick-bar-close-helpers.ts.
 */
import { devices, expect, test } from '@playwright/test'
import { ENGINE_CHECK, NO_RECORDER, VOICE_TEST_UA_MARK, hasMediaRecorder } from './webkit-recorder'
import { isolateUiPrefs } from './todo-panel-helpers'
import { useSyntheticMic } from './stt-failure-helpers'
import { registerQuickBarCloseScenarios } from './quick-bar-close-helpers'

test.use({ browserName: 'webkit', userAgent: devices['Desktop Safari'].userAgent + VOICE_TEST_UA_MARK })
test.describe.configure({ mode: 'serial' })

test(ENGINE_CHECK, async ({ browserName }) => {
  expect(browserName).toBe('webkit')
})

// Each scenario records the mic, which needs MediaRecorder.
test.beforeEach(async ({ page }, info) => {
  if (info.title === ENGINE_CHECK) return
  test.skip(!(await hasMediaRecorder(page)), NO_RECORDER)
  await isolateUiPrefs(page)
  await useSyntheticMic(page)
})

registerQuickBarCloseScenarios()
