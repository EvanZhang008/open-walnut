/**
 * typedPass (src/core/vault/sessions.ts): the passkey window adds a Touch ID key without the master
 * password only with the one pass of the extension's own unlock the person typed it for, for as long
 * as that unlock lasts (2026-11-29, the person: the same length as the unlock, 48 hours included).
 * A keychain unlock, a join of another unlock (the startup keychain one included), another device,
 * an ended or lapsed unlock, and a pass already spent never count. Fake times only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as S from '../../../src/core/vault/sessions.js'

const DEVICE = 'extension-a1b2c3'
const MIN = 60_000
const HOUR = 60 * MIN
const LONG = { idleMs: 48 * HOUR, maxMs: 48 * HOUR }

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-29T19:00:00Z'))
  S.resetSessionsForTest()
})
afterEach(() => {
  S.resetSessionsForTest()
  vi.useRealTimers()
})

const typedUnlock = (limits = LONG) => S.createSession('Walnut extension', limits, DEVICE, false, true).token

describe('the one pass of a typed device unlock', () => {
  it('lasts as long as the unlock: still there 47 hours on, gone once its 48 hours are over', () => {
    const t = typedUnlock()
    vi.advanceTimersByTime(47 * HOUR)
    expect(S.typedPass(t, DEVICE)).toBe(true)
    vi.advanceTimersByTime(HOUR + 1)
    expect(S.typedPass(t, DEVICE)).toBe(false)
  })

  it('is spent once taken: a read never spends it, a take does', () => {
    const t = typedUnlock()
    expect(S.typedPass(t, DEVICE)).toBe(true)
    expect(S.typedPass(t, DEVICE)).toBe(true)
    expect(S.typedPass(t, DEVICE, true)).toBe(true)
    expect(S.typedPass(t, DEVICE)).toBe(false)
    expect(S.typedPass(t, DEVICE, true)).toBe(false)
    // The unlock itself holds on.
    expect(S.useSession(t, false, DEVICE)).not.toBeNull()
  })

  it('a read renews no clock: an idle unlock lapses on time', () => {
    const t = typedUnlock({ idleMs: 30 * MIN, maxMs: 48 * HOUR })
    vi.advanceTimersByTime(20 * MIN)
    expect(S.typedPass(t, DEVICE)).toBe(true)
    vi.advanceTimersByTime(11 * MIN)
    expect(S.typedPass(t, DEVICE)).toBe(false)
  })

  it('never for an unlock the password was not typed for: a keychain unlock, or a join of one', () => {
    // The Mac's keychain unlock at startup: here, untyped.
    S.createSession('startup', LONG, undefined, true)
    const joined = S.joinSession(DEVICE, 'Walnut extension')!.token
    expect(S.typedPass(joined, DEVICE)).toBe(false)
    const untyped = S.createSession('Walnut extension', LONG, DEVICE).token
    expect(S.typedPass(untyped, DEVICE)).toBe(false)
  })

  it('never for a join of a typed window unlock either', () => {
    S.createSession('web', LONG, undefined, true, true)
    const joined = S.joinSession(DEVICE, 'Walnut extension')!.token
    expect(S.typedPass(joined, DEVICE)).toBe(false)
  })

  it('never for another device, no token, no device or an ended unlock', () => {
    const t = typedUnlock()
    expect(S.typedPass(t, 'extension-other')).toBe(false)
    expect(S.typedPass(undefined, DEVICE)).toBe(false)
    expect(S.typedPass(t, undefined)).toBe(false)
    S.endSession(t)
    expect(S.typedPass(t, DEVICE)).toBe(false)
  })
})
