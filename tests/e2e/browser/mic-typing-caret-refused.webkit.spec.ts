/**
 * A microphone that is refused or fails to start leaves the box being typed in its caret, in
 * WebKit, the Mac app's engine, where the words typed after a refused microphone were lost
 * (2026-12-18). Scenarios: mic-typing-caret-helpers.ts.
 *
 * These takes end before a stream is open, so the page needs no AudioContext, and this file pins
 * Safari's plain user agent, without the voice-test mark: the page silencer then refuses every
 * AudioContext in WebKit (no-audio-context.ts). Each scenario ends on that count, and the first
 * test here shows the refusal itself. So this file opens no audio device and may run in WebKit
 * on a person's Mac; the takes that record are in mic-typing-caret.webkit.spec.ts and may not.
 */
import { devices, expect, test } from '@playwright/test'
import { registerRefusedTakeScenarios } from './mic-typing-caret-helpers'
import { registerSilencerRefusesAudioContext } from './no-audio-context'

test.use({ browserName: 'webkit', userAgent: devices['Desktop Safari'].userAgent })

test('really runs in WebKit', async ({ browserName }) => {
  expect(browserName).toBe('webkit')
})

registerSilencerRefusesAudioContext()
registerRefusedTakeScenarios()
