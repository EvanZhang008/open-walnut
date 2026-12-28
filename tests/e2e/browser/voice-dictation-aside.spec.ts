/**
 * Voice mode stands aside while he dictates, in Chromium. Scenarios: voice-dictation-aside-scenarios.ts.
 */
import { test } from '@playwright/test'
import { registerDictationAsideScenarios } from './voice-dictation-aside-scenarios'

test.describe('voice mode stands aside while he dictates', () => {
  registerDictationAsideScenarios()
})
