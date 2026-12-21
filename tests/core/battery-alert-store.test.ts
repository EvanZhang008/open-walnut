/**
 * The low battery letter wired the way the server wires it (startBatteryAlert): the real letter
 * store, the real config (its experiment switch and phone rows), the real letter push subscriber,
 * the real quiet gate with quiet ON, the episode file in WALNUT_HOME/local. Only pmset, the clock
 * and Apple's push service are stubbed: nothing leaves the process.
 *
 * What it proves end to end: while quiet holds every other push, the battery notification reaches
 * the phone once (time-sensitive, opening the letter), the letter lands in the inbox without a
 * second push of its own, a restart sends nothing twice, and the letter is archived on power.
 *
 * WALNUT_HOME is an isolated tmpdir (createMockConstants).
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

const sendApns = vi.hoisted(() => vi.fn(async (targets: unknown[]) => ({
  attempted: true, sent: targets.length, failed: 0, deadTokens: [] as string[],
})))

vi.mock('../../src/constants.js', () => createMockConstants('battery-alert-store'))
vi.mock('../../src/core/push/apns.js', () => ({ sendApns }))

import fs from 'node:fs'
import path from 'node:path'
import { WALNUT_HOME } from '../../src/constants.js'
import { listLetters } from '../../src/core/human-inbox/store.js'
import { initLetterPush, resetLetterPushForTests } from '../../src/core/push/letter-push.js'
import { setQuiet, stopQuiet } from '../../src/core/quiet/quiet-state.js'
import { heldPushes, resetQuietHold } from '../../src/core/push/quiet-hold.js'
import { bus } from '../../src/core/event-bus.js'
import { AC_CLOSE_MS, runningBatteryAlert, startBatteryAlert } from '../../src/core/battery-alert.js'
import type { BatteryReading } from '../../src/core/battery.js'

function writeConfig(experiment: boolean): void {
  fs.mkdirSync(WALNUT_HOME, { recursive: true })
  fs.writeFileSync(path.join(WALNUT_HOME, 'config.yaml'), [
    'version: 1',
    'experimental:',
    `  mac_battery_alert: ${experiment}`,
    'push_tokens:',
    `  - token: "${'b'.repeat(64)}"`,
    '    platform: ios',
    '    kind: apns',
    '    key_name: iphone',
    `    registered_at: "${new Date().toISOString()}"`,
    '    mode: always',
    '',
  ].join('\n'))
}

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 10)) }

describe('low battery letter, end to end through the store and the push path', () => {
  let stop: (() => void) | null = null
  let reading: BatteryReading
  let clock: number
  const deps = () => ({ read: async () => reading, now: () => clock })
  const mine = async () => (await listLetters()).letters.filter((l) => l.createdByOp?.startsWith('mac-battery-low:'))

  beforeEach(async () => {
    stopQuiet()
    resetQuietHold()
    fs.rmSync(path.join(WALNUT_HOME, 'local'), { recursive: true, force: true })
    fs.rmSync(path.join(WALNUT_HOME, 'quiet.json'), { force: true })
    sendApns.mockClear()
    bus.clear()
    resetLetterPushForTests()
    initLetterPush()
    clock = Date.UTC(2026, 11, 17, 5, 15)
  })
  afterEach(() => { stop?.(); stop = null; stopQuiet(); bus.clear() })

  it('under quiet: one push to the phone, one letter, none twice after a restart, archived on power', async () => {
    writeConfig(true)
    await setQuiet({ source: 'plugin:walnut-rhythm', reason: 'macOS Focus: Do Not Disturb' } as never)
    stop = await startBatteryAlert({ platform: 'darwin', isolated: false, deps: deps() })
    const alert = runningBatteryAlert()!
    expect(alert).not.toBeNull()

    reading = { pct: 14, onAc: false, remainingMin: 31, charging: false }
    expect(await alert.check()).toBe('low')
    await settle()
    const live = await mine()
    expect(live).toHaveLength(1)
    expect(live[0]!.subject).toBe('Your Mac\'s battery is at 14%: plug it in')
    expect(live[0]!.type).toBe('review')
    // Exactly one push: the alert's own, through quiet; the letter's own push is not sent.
    expect(sendApns).toHaveBeenCalledTimes(1)
    const [targets, payload, opts] = sendApns.mock.calls[0] as unknown as [unknown[], Record<string, unknown>, Record<string, unknown>]
    expect(targets).toHaveLength(1)
    expect((payload.aps as { alert: { title: string } }).alert.title).toBe('Mac battery at 14%: plug it in')
    expect((payload.aps as Record<string, unknown>)['interruption-level']).toBe('time-sensitive')
    expect(payload.letterId).toBe(live[0]!.id)
    expect(opts.priority).toBe(10)
    expect(heldPushes().count).toBe(0)

    // The server restarts while still low: nothing more.
    stop(); stop = null
    stop = await startBatteryAlert({ platform: 'darwin', isolated: false, deps: deps() })
    reading = { pct: 13, onAc: false, remainingMin: 28, charging: false }
    clock += 60_000
    await runningBatteryAlert()!.check()
    await settle()
    expect(await mine()).toHaveLength(1)
    expect(sendApns).toHaveBeenCalledTimes(1)

    // Near empty: the second notification, the same letter.
    reading = { pct: 5, onAc: false, remainingMin: 9, charging: false }
    clock += 60_000
    expect(await runningBatteryAlert()!.check()).toBe('critical')
    await settle()
    expect(sendApns).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(sendApns.mock.calls[1])).toContain('Mac battery at 5%: it stops in minutes')
    expect(await mine()).toHaveLength(1)

    // Plugged in: after AC_CLOSE_MS the letter leaves the live feed, the episode file goes.
    reading = { pct: 5, onAc: true, remainingMin: null, charging: true }
    await runningBatteryAlert()!.check()
    clock += AC_CLOSE_MS
    await runningBatteryAlert()!.check()
    expect(await mine()).toHaveLength(0)
    expect((await listLetters({ archived: true })).letters.filter((l) => l.createdByOp?.startsWith('mac-battery-low:'))).toHaveLength(1)
    expect(fs.existsSync(path.join(WALNUT_HOME, 'local', 'battery-alert.json'))).toBe(false)
  })

  it('with the experiment off nothing is read, written or pushed', async () => {
    writeConfig(false)
    let reads = 0
    stop = await startBatteryAlert({ platform: 'darwin', isolated: false, deps: { read: async () => { reads++; return { pct: 3, onAc: false, remainingMin: 5, charging: false } }, now: () => clock } })
    expect(await runningBatteryAlert()!.check()).toBe('off')
    expect(reads).toBe(0)
    expect(await mine()).toHaveLength(0)
    expect(sendApns).not.toHaveBeenCalled()
  })
})
