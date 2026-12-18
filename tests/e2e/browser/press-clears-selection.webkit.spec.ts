/**
 * The same presses in WebKit, the Mac app's engine, where the caret of a place being typed in is
 * part of the page's selection (2026-12-18). Scenarios: press-clears-selection-helpers.ts.
 *
 * Safari's plain user agent, without the voice-test mark: the page silencer refuses every
 * AudioContext in WebKit (no-audio-context.ts), each scenario ends on that count, and the second
 * test here shows the refusal itself. So this file opens no audio device and may run in WebKit
 * on a person's Mac.
 */
import { devices, expect, test } from '@playwright/test'
import { registerPressClearsSelectionScenarios } from './press-clears-selection-helpers'
import { registerSilencerRefusesAudioContext } from './no-audio-context'

test.use({ browserName: 'webkit', userAgent: devices['Desktop Safari'].userAgent })

test('really runs in WebKit', async ({ browserName }) => {
  expect(browserName).toBe('webkit')
})

registerSilencerRefusesAudioContext()
registerPressClearsSelectionScenarios()
