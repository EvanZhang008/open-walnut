/**
 * A word typed in a plain textarea while a take's words land stays whole (Chromium). Scenarios:
 * box-dictation-typing-helpers.ts.
 */
import { test } from '@playwright/test'
import { COMMAND_BOX, registerBoxTypingScenarios } from './box-dictation-typing-helpers'

// Each scenario records a take: one at a time.
test.describe.configure({ mode: 'default' })

registerBoxTypingScenarios(COMMAND_BOX)
