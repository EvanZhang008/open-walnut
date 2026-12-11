/**
 * Which reconnect failures read "This Mac just woke and is reconnecting" (foldReconnectCause in
 * daemon-connection.ts, wokeSinceAttempt in daemon-reconnect-cause.ts).
 *
 * A failure of a dial begun before the wake says nothing of now, so it is worded as the wake. A
 * standing one (an expired certificate, a changed host key, a sign-in to do) keeps its kind: a
 * sleep causes none of those, and the sign-in letter, the banner and the down gauge read that kind.
 *
 * MACHINE SAFETY: no socket, no ssh; the connection is pooled by hand and never dialled.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-wake-cause-fold'))

import * as dc from '../../src/providers/daemon-connection.js'
import { clearReconnectCause, noteHostSignal, recordReconnectCause, resetHostSignalForTest } from '../../src/providers/daemon-reconnect-cause.js'

const HOST = 'wakebox'

afterEach(() => {
  dc.setPooledConnectionForTest(HOST, null)
  clearReconnectCause(HOST)
  resetHostSignalForTest()
})

/** A pooled link in its reconnect loop, whose last failure came from a dial begun before a wake. */
function reconnectingAfterWake(kind: string, standing: boolean) {
  const conn = new dc.DaemonConnection(HOST, { hostname: 'wakebox.example.com', user: 'alice' })
  dc.setPooledConnectionForTest(HOST, conn)
  const now = Date.now()
  ;(conn as unknown as { _disconnectedSince: number })._disconnectedSince = now - 300_000
  conn.setPhaseForTest('reconnecting')
  noteHostSignal(now - 2_000, 'wake')
  recordReconnectCause(HOST, { summary: `the ${kind} words`, kind, since: now - 300_000, at: now - 1_000, attemptStartedAt: now - 60_000, standing })
  return dc.getDaemonConnectState(HOST)
}

describe('a reconnect failure from a dial begun before this machine woke', () => {
  it('a transient one reads as the wake', () => {
    const st = reconnectingAfterWake('unreachable', false)
    expect(st.lastWokeAt).toBeGreaterThan(0)
  })

  it('a standing one keeps its kind and words (a sleep never expires a certificate)', () => {
    for (const kind of ['cert_expired', 'host_key', 'auth']) {
      const st = reconnectingAfterWake(kind, true)
      expect(st.lastWokeAt).toBeUndefined()
      expect(st.lastKind).toBe(kind)
      expect(st.lastError).toBe(`the ${kind} words`)
      dc.setPooledConnectionForTest(HOST, null)
    }
  })
})
