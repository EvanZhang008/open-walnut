/**
 * typedPass (src/core/vault/sessions.ts): the passkey window adds a Touch ID key without the master
 * password only with the one pass of the extension's own unlock the person typed it for, moments
 * ago (src/web/routes/vault-passkeys-v1.ts ENROLL_AFTER_UNLOCK_MS). A keychain unlock, a join of
 * another unlock (the startup keychain one included), another device, an old or ended unlock, a
 * use that only renewed the idle clock, and a pass already spent never count. Fake times only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as S from '../../../src/core/vault/sessions.js'

const DEVICE = 'extension-a1b2c3'
const MIN = 60_000
const LONG = { idleMs: 48 * 60 * MIN, maxMs: 48 * 60 * MIN }
const WINDOW = 15 * MIN

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-29T19:00:00Z'))
  S.resetSessionsForTest()
})
afterEach(() => {
  S.resetSessionsForTest()
  vi.useRealTimers()
})

const typedUnlock = () => S.createSession('Walnut extension', LONG, DEVICE, false, true).token

describe('the one pass of a typed device unlock', () => {
  it('holds for the device that typed it, within the window only', () => {
    const t = typedUnlock()
    expect(S.typedPass(t, DEVICE, WINDOW)).toBe(true)
    vi.advanceTimersByTime(WINDOW + 1)
    expect(S.typedPass(t, DEVICE, WINDOW)).toBe(false)
  })

  it('is spent once taken: a read never spends it, a take does', () => {
    const t = typedUnlock()
    expect(S.typedPass(t, DEVICE, WINDOW)).toBe(true)
    expect(S.typedPass(t, DEVICE, WINDOW)).toBe(true)
    expect(S.typedPass(t, DEVICE, WINDOW, true)).toBe(true)
    expect(S.typedPass(t, DEVICE, WINDOW)).toBe(false)
    expect(S.typedPass(t, DEVICE, WINDOW, true)).toBe(false)
    // The unlock itself holds on.
    expect(S.useSession(t, false, DEVICE)).not.toBeNull()
  })

  it('a use renews the idle clock, never the moment the password was typed', () => {
    const t = typedUnlock()
    vi.advanceTimersByTime(14 * MIN)
    expect(S.useSession(t, true, DEVICE)).not.toBeNull()
    vi.advanceTimersByTime(2 * MIN)
    expect(S.typedPass(t, DEVICE, WINDOW)).toBe(false)
  })

  it('never for an unlock the password was not typed for: a keychain unlock, or a join of one', () => {
    // The Mac's keychain unlock at startup: here, untyped.
    S.createSession('startup', LONG, undefined, true)
    const joined = S.joinSession(DEVICE, 'Walnut extension')!.token
    expect(S.typedPass(joined, DEVICE, WINDOW)).toBe(false)
    const untyped = S.createSession('Walnut extension', LONG, DEVICE).token
    expect(S.typedPass(untyped, DEVICE, WINDOW)).toBe(false)
  })

  it('never for a join of a typed window unlock either', () => {
    S.createSession('web', LONG, undefined, true, true)
    const joined = S.joinSession(DEVICE, 'Walnut extension')!.token
    expect(S.typedPass(joined, DEVICE, WINDOW)).toBe(false)
  })

  it('never for another device, no token, no device or an ended unlock', () => {
    const t = typedUnlock()
    expect(S.typedPass(t, 'extension-other', WINDOW)).toBe(false)
    expect(S.typedPass(undefined, DEVICE, WINDOW)).toBe(false)
    expect(S.typedPass(t, undefined, WINDOW)).toBe(false)
    S.endSession(t)
    expect(S.typedPass(t, DEVICE, WINDOW)).toBe(false)
  })

  it('never once its unlock lapsed, however recent the typing', () => {
    const t = S.createSession('Walnut extension', { idleMs: MIN, maxMs: 48 * 60 * MIN }, DEVICE, false, true).token
    vi.advanceTimersByTime(MIN + 1)
    expect(S.typedPass(t, DEVICE, WINDOW)).toBe(false)
  })
})
