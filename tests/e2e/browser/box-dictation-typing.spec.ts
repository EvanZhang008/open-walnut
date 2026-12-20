/**
 * A word typed in a plain one-line box while a take's words land stays whole, and the box's send
 * waits for words that wait (Chromium). Scenarios, and why nothing in them is left to chance:
 * box-dictation-typing-helpers.ts.
 */
import { test } from '@playwright/test'
import { TIER_BOX, registerBoxSendScenarios, registerBoxTypingScenarios } from './box-dictation-typing-helpers'

// Each scenario records a take, and the tiers the send scenarios add are the server's: one at a time.
test.describe.configure({ mode: 'default' })

registerBoxTypingScenarios(TIER_BOX)
registerBoxSendScenarios()
