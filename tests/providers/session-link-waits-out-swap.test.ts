/**
 * A session's own link waits out a swap of its host's Walnut server, as its commands do in send
 * (daemon-drain-resend.ts), instead of failing on the gap.
 *
 * The class (2026-12-18): copyless-away-restart-e2e started a session 4 s after the host switched
 * to its one service without a copy, while the Mac's link to the old service was gone and the one
 * to the new service came up 0.3 s later. The start's link (core/hosts/link.ts) was taken in the
 * gap: it failed at once ("Connection to devbox failed 0s ago"), the session never ran, and the
 * file failed in its beforeAll on CI and on a loaded dev host (1 in 4 to 1 in 10 runs).
 *
 * Two halves. The pool keeps a link in its swap whoever asks: a caller that does not wait (the
 * start's cwd check came first, 0.3 s before the new link) neither replaced it with an ssh dial nor
 * cached a failure the start then read as "failed 0s ago"; it now gets a quick no-link answer and
 * the link stays. And waitOutHostSwap, which a start takes its link through (link()'s waitOutSwap),
 * waits while the pooled link's swapUnderway holds and ends the moment the link is up; it waits for
 * nothing when no swap is under way.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { daemonConnectWouldWait, getDaemonConnection, peekDaemonConnection, setPooledConnectionForTest, waitOutHostSwap, type DaemonConnection } from '../../src/providers/daemon-connection.js'
import { wakeHostLink } from '../../src/providers/daemon-drain-resend.js'

const HOST = 'swap-test-host'
/** A pooled link as waitOutHostSwap reads it: whether it is up, and whether a swap is under way. */
const pooled = (o: { connected: boolean; swapUnderway: boolean; redials?: boolean; sameTarget?: boolean }) => {
  // By default a link dialled straight to its URL (as the e2e cluster's is), redialling by itself.
  const link = {
    connected: o.connected, swapUnderway: o.swapUnderway, redials: o.redials ?? true,
    reconnectInFlight: null, reconnectNow: vi.fn(async () => {}),
    get reconnectPending() { return this.redials },
    get dialledStraight() { return !o.sameTarget },
    targetsSame: () => o.sameTarget === true,
    get comingBackFromSwap() { return !this.connected && this.swapUnderway && this.redials },
  }
  setPooledConnectionForTest(HOST, link as unknown as DaemonConnection)
  return link
}
const TARGET = { hostname: 'swap-test-host.invalid' }

afterEach(() => setPooledConnectionForTest(HOST, null))

describe('a session link waits out a swap of its host', () => {
  it('waits while the swap is under way and goes on the moment the link to the new server is up', async () => {
    const link = pooled({ connected: false, swapUnderway: true })
    let settled: boolean | null = null
    const waiting = waitOutHostSwap(HOST, 30_000).then((v) => { settled = v })
    // A turn of the loop: the wait is still on until the link is up (it settles only on the link's own news).
    await new Promise((r) => setImmediate(r))
    expect(settled).toBeNull()
    link.connected = true
    wakeHostLink(`daemon:${HOST}`)
    await waiting
    expect(settled).toBe(true)
  })

  it('waits for nothing when no swap is under way, or the link is up', async () => {
    pooled({ connected: false, swapUnderway: false })
    await expect(waitOutHostSwap(HOST, 30_000)).resolves.toBe(false)
    pooled({ connected: true, swapUnderway: true })
    await expect(waitOutHostSwap(HOST, 30_000)).resolves.toBe(true)
    setPooledConnectionForTest(HOST, null)
    await expect(waitOutHostSwap(HOST, 30_000)).resolves.toBe(false)
  })

  it('ends when the swap ends without a link (it failed): the caller meets the gap as before', async () => {
    const link = pooled({ connected: false, swapUnderway: true })
    const waiting = waitOutHostSwap(HOST, 30_000)
    link.swapUnderway = false
    await expect(waiting).resolves.toBe(false)
  })

  it('a caller that does not wait leaves the link in its swap: no ssh dial beside it, no failure the start then reads', async () => {
    const link = pooled({ connected: false, swapUnderway: true })
    // The cwd check's link, before the start's: a quick no-link answer, and the pooled link stays.
    expect(daemonConnectWouldWait(HOST)).toBe('fails-fast')
    await expect(getDaemonConnection(HOST, TARGET)).rejects.toThrow(/coming back: its Walnut server is being replaced/)
    expect(peekDaemonConnection(HOST)).toBe(link)
    // The start's link waits for the same link, and has it once it is up.
    const start = waitOutHostSwap(HOST, 30_000, TARGET).then(() => getDaemonConnection(HOST, TARGET))
    // A turn of the loop: the wait is still on until the link is up (it settles only on the link's own news).
    await new Promise((r) => setImmediate(r))
    link.connected = true
    wakeHostLink(`daemon:${HOST}`)
    await expect(start).resolves.toBe(link)
  })


  it('a link with no redial of its own is not held for the swap, and nobody waits for it', async () => {
    pooled({ connected: false, swapUnderway: true, redials: false })
    await expect(waitOutHostSwap(HOST, 30_000)).resolves.toBe(false)
  })

  it('an ssh link waiting out its backoff in the swap redials at once when a start waits for it', async () => {
    const link = pooled({ connected: false, swapUnderway: true, sameTarget: true })
    const waiting = waitOutHostSwap(HOST, 30_000, TARGET)
    expect(link.reconnectNow).toHaveBeenCalledOnce()
    link.connected = true
    wakeHostLink(`daemon:${HOST}`)
    await expect(waiting).resolves.toBe(true)
    // Another host's target: no redial of this link.
    const other = pooled({ connected: false, swapUnderway: true, sameTarget: false })
    void waitOutHostSwap(HOST, 50, TARGET)
    expect(other.reconnectNow).not.toHaveBeenCalled()
  })
})
