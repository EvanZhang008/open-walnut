/**
 * A microphone the Mac app opens never outlives a sleep, a lock or a user switch, and never
 * types what it heard into the app in front unless the person pressed stop while awake.
 *
 * 2026-12-04: a take ran through a closed lid. Its 5 minute cap was a DispatchTime deadline,
 * whose clock stops in sleep, so the cap fired an hour later, after the wake, and the take
 * typed the room it woke up in. The rules live in desktop/DictationGuard.swift (tested by
 * tests/desktop/dictation-guard-tests.swift); this file finds every member of the class in
 * the source, so a NEW recorder that skips them fails here.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

/** Ways the app can open a microphone. */
const OPENS_MIC = /AVAudioRecorder\(|AVAudioEngine\(|AVCaptureSession\(|AVCaptureDeviceInput\(/

const recorders = fs.readdirSync(path.join(ROOT, 'desktop'))
  .filter((f) => f.endsWith('.swift') && f !== 'DictationGuard.swift')
  .map((f) => `desktop/${f}`)
  .filter((f) => OPENS_MIC.test(read(f)))

describe('every Mac app microphone ends its take on sleep, lock and user switch', () => {
  it('finds the known members (the scan itself works)', () => {
    expect(recorders).toContain('desktop/GlobalDictation.swift')
  })

  it.each(recorders)('%s observes every take ender and asks the guard what to deliver', (file) => {
    const text = read(file)
    expect(text, 'observe DictationGuard.takeEnders').toMatch(/DictationGuard\.takeEnders/)
    expect(text, 'check the clocks on each tick: DictationGuard.reasonToStop').toMatch(/DictationGuard\.reasonToStop\(/)
    expect(text, 'decide delivery with DictationGuard.outcome').toMatch(/DictationGuard\.outcome\(/)
    expect(text, 'catch a sleep whose notice never came on wake').toMatch(/didWakeNotification/)
  })

  it.each(recorders)('%s never times its cap on a clock that stops in sleep', (file) => {
    // DispatchQueue deadline: and DispatchTime count only awake time; wallDeadline does not stop.
    const text = read(file)
    expect(text, 'the cap is the guard\'s, on wallDeadline').toMatch(/asyncAfter\(wallDeadline:[^\n]*DictationGuard\.maxRecordingSeconds/)
    expect(text, 'no cap of its own beside the guard\'s').not.toMatch(/(let|var)\s+max\w*Seconds/)
    expect(text).not.toMatch(/asyncAfter\(deadline:[^\n]*maxRecordingSeconds/)
    expect(text).not.toMatch(/DispatchTime[^\n]*maxRecordingSeconds/)
  })

  it.each(recorders)('%s types or copies only past the delivery gate', (file) => {
    // The stop decides the outcome, but the words come back later: a sleep or lock in between
    // must still keep them out of the app in front (review of the 2026-12-04 fix).
    const text = read(file)
    const gate = text.indexOf('DictationGuard.mayDeliver(')
    expect(gate, 'deliver() checks DictationGuard.mayDeliver first').toBeGreaterThan(0)
    const outputs = [...text.matchAll(/typeText\(text\)|setString\(/g)].map((m) => m.index!)
    expect(outputs.length).toBeGreaterThan(0)
    for (const at of outputs) expect(at, 'a write to the app or clipboard before the gate').toBeGreaterThan(gate)
    const deliverStart = text.indexOf('private func deliver(')
    expect(gate).toBeGreaterThan(deliverStart)
    expect(text.indexOf('\n    }\n', deliverStart), 'the gate is inside deliver()').toBeGreaterThan(gate)
  })

  it('the take enders cover sleep, lock, user switch and power off', () => {
    const guard = read('desktop/DictationGuard.swift')
    const start = guard.indexOf('static let takeEnders')
    const block = guard.slice(start, guard.indexOf('\n    ]', start))
    expect(start).toBeGreaterThan(0)
    for (const reason of ['systemSleep', 'screenLocked', 'sessionInactive', 'poweringOff']) {
      expect(block).toContain(`reason: .${reason}`)
    }
  })

  it('the guard\'s native test runs (the build lists are checked by tests/scripts/desktop-app-sources.test.ts)', () => {
    expect(read('scripts/test-desktop.sh')).toContain('tests/desktop/dictation-guard-tests.swift')
  })
})
