import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCertExpiryAlert, certLetterHandedOff } from '../../src/core/hosts/ssh-cert-expiry-alert.js'
import { readCertificateWarning, SIGN_IN_OK_FRESH_MS } from '../../src/core/sign-in-ask.js'
import { signInReminderAt, signInReminderCheckMs, watchCertificatePresence } from '../../src/core/hosts/cert-warning-time.js'
import { bus, EventNames } from '../../src/core/event-bus.js'

const HOUR = 3_600_000
const EXPIRES = Date.parse('2027-01-13T07:00:00Z')
let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cert-warning-')) })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

function kit(owner: Record<string, unknown> = {}) {
  let clock = EXPIRES - 2 * HOUR
  const letters = new Map<string, string>()
  const turns: string[] = []
  let sends = 0
  let fail = false
  const writeOwner = () => fs.writeFileSync(path.join(dir, 'sign-in-state.json'), JSON.stringify({
    ok: true, owns: true, checkedAt: new Date(clock).toISOString(), ...owner,
  }))
  writeOwner()
  const deps = {
    hosts: async () => [{ host: 'dev', label: 'Dev box' }, { host: 'build', label: 'Build box' }],
    certExpiry: async () => EXPIRES,
    freshSignIn: async () => ({ ok: false, error: 'Permission denied (publickey).' }),
    send: async (letter: { opKey: string }) => {
      if (fail) throw new Error('store busy')
      if (!letters.has(letter.opKey)) { sends++; letters.set(letter.opKey, `letter-${sends}`) }
      return letters.get(letter.opKey)!
    },
    addTurn: async (_id: string, text: string) => { turns.push(text) },
    archive: async () => {}, loginHint: async () => undefined,
    statePath: path.join(dir, 'cert.json'), now: () => clock,
    timeZone: () => 'America/Los_Angeles', online: () => true,
    handedOff: (phase: 'ahead' | 'expired') => certLetterHandedOff(undefined, clock, dir, phase, async id => id === 'owner-letter'),
    warningLetter: (expiry: number) => readCertificateWarning(expiry, clock, dir, async id => id === 'owner-letter'),
    setTimer: () => ({ unref: () => {} }), clearTimer: () => {},
  }
  return { deps, sends: () => sends, turns, fail: (v: boolean) => { fail = v }, clock: (v: number) => { clock = v }, writeOwner }
}

describe('a delivered letter, not an owner claim, covers the certificate warning', () => {
  const shapes = [
    {}, { ok: false }, { notificationId: 'push-only' },
    { certificateWarning: { expiresAt: EXPIRES - 12 * HOUR, letterId: 'owner-letter' } },
    { certificateWarning: { expiresAt: EXPIRES, letterId: 'archived-letter' } },
    { certificateWarning: { expiresAt: EXPIRES, letterId: '' } },
  ]
  it.each(shapes)('unproven owner %j: delivers one warning within the three-hour window', async owner => {
    const k = kit(owner)
    const alert = createCertExpiryAlert(k.deps)
    await Promise.all([alert.check(), alert.check(), alert.check()])
    expect(k.sends()).toBe(1)
    expect((await alert.episode())?.openedAt).toBe(EXPIRES - 2 * HOUR)
    await createCertExpiryAlert(k.deps).check()
    expect(k.sends()).toBe(1)
  })

  it.each([
    { checkedAt: new Date(EXPIRES - 2 * HOUR - SIGN_IN_OK_FRESH_MS - 1).toISOString() },
    { owns: false },
  ])('adopts an already delivered warning even if the checker stopped before first read: %j', async state => {
    const k = kit({ ...state, certificateWarning: { expiresAt: EXPIRES, letterId: 'owner-letter' } })
    await createCertExpiryAlert(k.deps).check()
    expect(k.sends()).toBe(0)
    expect(JSON.parse(fs.readFileSync(k.deps.statePath, 'utf8')).episode.letterId).toBe('owner-letter')
  })

  it('adopts the owner letter for this expiry and keeps it after the owner stops and the server restarts', async () => {
    const k = kit({ certificateWarning: { expiresAt: EXPIRES, letterId: 'owner-letter' } })
    await createCertExpiryAlert(k.deps).check()
    expect(k.sends()).toBe(0)
    expect(JSON.parse(fs.readFileSync(k.deps.statePath, 'utf8')).episode.letterId).toBe('owner-letter')
    fs.rmSync(path.join(dir, 'sign-in-state.json'))
    const again = createCertExpiryAlert(k.deps)
    await again.check()
    expect(await again.joinLetter(['build'])).toBe('owner-letter')
    k.clock(EXPIRES + 60_000)
    await again.check()
    await createCertExpiryAlert(k.deps).check()
    expect(k.sends()).toBe(0)
    expect(k.turns).toHaveLength(1)
  })

  it('an owner letter read failure retries before sending any fallback letter', async () => {
    const k = kit({ certificateWarning: { expiresAt: EXPIRES, letterId: 'owner-letter' } })
    let failRead = true
    const alert = createCertExpiryAlert({ ...k.deps, warningLetter: expiry => readCertificateWarning(
      expiry, EXPIRES - 2 * HOUR, dir, async () => {
        if (failRead) throw new Error('inbox temporarily unavailable')
        return true
      },
    ) })
    await alert.check()
    expect(k.sends()).toBe(0)
    expect((await alert.episode())?.letterId).toBeUndefined()
    failRead = false
    await alert.check()
    expect(k.sends()).toBe(0)
    expect((await alert.episode())?.letterId).toBe('owner-letter')
  })

  it('a send failure retries the same expiry after restart, then never repeats when ownership changes', async () => {
    const k = kit()
    k.fail(true)
    await createCertExpiryAlert(k.deps).check()
    k.fail(false)
    const alert = createCertExpiryAlert(k.deps)
    await alert.check()
    fs.rmSync(path.join(dir, 'sign-in-state.json'))
    await alert.check()
    k.clock(EXPIRES + 60_000)
    await alert.check()
    expect(k.sends()).toBe(1)
    expect(k.turns).toHaveLength(1)
  })
})

describe('when the user is asked: one rule, in the primary machine time zone', () => {
  const timeZone = 'America/Los_Angeles'
  const at = (expires: string, signed?: string) => new Date(signInReminderAt({
    expiresAt: Date.parse(expires), ...(signed ? { signedAt: Date.parse(signed) } : {}), timeZone,
  })).toISOString().replace('.000Z', 'Z')
  // Pacific standard time is UTC-8. Columns: what runs out, when it is asked.
  it.each([
    ['by day, 14:00: 90 minutes ahead', '2027-01-12T22:00:00Z', '2027-01-12T20:30:00Z'],
    ['08:00 is day', '2027-01-12T16:00:00Z', '2027-01-12T14:30:00Z'],
    ['21:59 is day', '2027-01-13T05:59:00Z', '2027-01-13T04:29:00Z'],
    ['22:00 is night: 20:00 the same evening', '2027-01-13T06:00:00Z', '2027-01-13T04:00:00Z'],
    ['01:30, signed in at 13:30: 20:00', '2027-01-13T09:30:00Z', '2027-01-13T04:00:00Z'],
    ['05:30, signed in at 17:30: 20:00', '2027-01-13T13:30:00Z', '2027-01-13T04:00:00Z'],
    ['06:15, signed in at 18:15: 20:45', '2027-01-13T14:15:00Z', '2027-01-13T04:45:00Z'],
    ['07:45, signed in at 19:45: 22:00 at the latest, not 22:15', '2027-01-13T15:45:00Z', '2027-01-13T06:00:00Z'],
  ])('%s', (_name, expires, asked) => { expect(at(expires)).toBe(asked) })
  it('a sign-in time that is known counts, and nothing is asked closer than 90 minutes', () => {
    // An 8 hour certificate signed at 19:00, out at 03:00: 21:30, not 20:00.
    expect(at('2027-01-13T11:00:00Z', '2027-01-13T03:00:00Z')).toBe('2027-01-13T05:30:00Z')
    // One signed the day before: 20:00.
    expect(at('2027-01-13T11:00:00Z', '2027-01-12T03:00:00Z')).toBe('2027-01-13T04:00:00Z')
    // A 3 hour one signed at 19:30, out at 22:30: 21:00.
    expect(at('2027-01-13T06:30:00Z', '2027-01-13T03:30:00Z')).toBe('2027-01-13T05:00:00Z')
  })
  it('a short certificate is never asked for the moment it is renewed', () => {
    // 8 hours, signed at 23:00, out at 07:00: that evening is over, so 05:30.
    expect(at('2027-01-13T15:00:00Z', '2027-01-13T07:00:00Z')).toBe('2027-01-13T13:30:00Z')
    // 1 hour, by day: halfway.
    expect(at('2027-01-12T21:00:00Z', '2027-01-12T20:00:00Z')).toBe('2027-01-12T20:30:00Z')
    // A signing time past the expiry says nothing.
    expect(at('2027-01-12T22:00:00Z', '2027-01-13T22:00:00Z')).toBe('2027-01-12T20:30:00Z')
  })
  it.each([
    ['2027-03-14T12:00:00Z', '2027-03-13T22:00:00Z', '2027-03-14T04:00:00Z'],
    ['2027-11-07T13:00:00Z', '2027-11-06T22:00:00Z', '2027-11-07T03:00:00Z'],
  ])('the night the clock changes, %s (signed %s) is asked at the evening\'s own 20:00, %s', (expires, signed, asked) => { expect(at(expires, signed)).toBe(asked) })
  it('the next check falls on that time exactly', () => {
    expect(signInReminderCheckMs(1_000_000, 970_000, 600_000)).toBe(30_000)
    expect(signInReminderCheckMs(9_000_000, 970_000, 600_000)).toBe(600_000)
    expect(signInReminderCheckMs(900_000, 970_000, 600_000)).toBe(600_000)
  })
  it('a sign-in just done opens no letter for the next one until its time', async () => {
    const k = kit({ ok: true, owns: false })
    // A 12 hour certificate that runs out at 07:00 local time, so its reminder falls in the evening before.
    const expiresAt = Date.parse('2027-01-13T15:00:00Z')
    const signed = expiresAt - 12 * HOUR
    const alert = createCertExpiryAlert({ ...k.deps, certExpiry: async () => expiresAt, signedAt: () => signed, timeZone: () => timeZone })
    for (const [now, letters] of [[signed + 60_000, 0], [signed + 2 * HOUR, 0], [Date.parse('2027-01-13T06:00:00Z'), 1]] as const) {
      k.clock(now)
      await alert.check()
      expect(k.sends()).toBe(letters)
    }
  })

  it('existing attention events wake the check at most once a minute, an idle or old one never', () => {
    let now = EXPIRES
    let wakes = 0
    const outside = (at: number, idleSecs?: number) => bus.emit(EventNames.TIME_OUTSIDE, { ts: new Date(at).toISOString(), durationMs: 1000, ...(idleSecs !== undefined ? { idleSecs } : {}) }, [])
    const presence = watchCertificatePresence(() => { wakes++ }, () => now)
    try {
      outside(now, 90)
      outside(now - 6 * 60_000)
      expect(wakes).toBe(0)
      bus.emit(EventNames.TIME_BANKED, { records: [{ ts: new Date(now).toISOString(), durationMs: 1000, kind: 'active' }] }, [])
      outside(now)
      expect(wakes).toBe(1)
      now += 60_000
      outside(now)
      expect(wakes).toBe(2)
      presence.stop()
      now += 60_000
      outside(now)
      expect(wakes).toBe(2)
    } finally { presence.stop() }
  })
})
