/**
 * A silent host network link is held while walnut-net keeps the very connection it rides
 * (src/providers/net-link-hold.ts), and closed as before once walnut-net holds another one or none.
 *
 * On an unstable network, a short probe can close a host link during an outage that walnut-net's
 * connection rides out on both machines. A redial rides that same connection, so closing the link
 * gains nothing and only makes it come back later than the network does.
 */
import { describe, expect, it } from 'vitest'
import { NET_HOLD_HEARD_MS, NET_HOLD_MAX_SILENT_MS, NET_HOLD_POLL_MS, NET_WAKE_SILENT_MAX_MS, holdEndCloses, holdSilentNetLink, type NetHoldDeps } from '../../src/providers/net-link-hold.js'

/** A fake clock: each sleep moves it, and `script` says what walnut-net answers on each look. */
function harness(script: Array<number | null | undefined>, o: { heardAt?: number; heardOnLook?: number; leftOnLook?: number; rejectOnLook?: number } = {}) {
  let t = 1_000_000
  let looks = 0
  let heard = false
  const deps: NetHoldDeps = {
    rodeConn: 7,
    peerConn: async () => {
      looks += 1
      if (o.heardOnLook === looks) heard = true
      if (o.rejectOnLook === looks) throw new Error('walnut-net status failed')
      return looks <= script.length ? script[looks - 1] : script[script.length - 1]
    },
    heard: () => heard,
    silentSince: o.heardAt ?? t - 3_000,
    stillOurs: () => o.leftOnLook === undefined || looks < o.leftOnLook,
    now: () => t,
    sleep: async (ms) => { t += ms },
  }
  return { deps, looks: () => looks, elapsed: () => t - 1_000_000 }
}

describe('holdSilentNetLink', () => {
  it('walnut-net keeps the same connection and the link hears again: held, not closed', async () => {
    const h = harness([7, 7, 7, 7], { heardOnLook: 4 })
    const end = await holdSilentNetLink(h.deps)
    expect(end).toBe('heard')
    expect(holdEndCloses(end)).toBe(false)
    // Looks at 0, 2, 4 and 6 s; the answer that came by the fourth ends the hold one quarter second on,
    // not at the next look.
    expect(h.elapsed()).toBe(3 * NET_HOLD_POLL_MS + NET_HOLD_HEARD_MS)
    expect(h.looks()).toBe(4)
  })

  it('walnut-net is looked at once per poll, however often the link is asked', async () => {
    const h = harness([7, 9])
    expect(await holdSilentNetLink(h.deps)).toBe('replaced')
    expect(h.looks()).toBe(2)
    expect(h.elapsed()).toBe(NET_HOLD_POLL_MS)
  })

  it('walnut-net status that throws rejects the hold; the caller closes the link as for unknown', async () => {
    await expect(holdSilentNetLink(harness([7, 7], { rejectOnLook: 2 }).deps)).rejects.toThrow('walnut-net status failed')
  })

  it('walnut-net dialled another connection (after a sleep): closed at the next look, so the redial rides the new one', async () => {
    const h = harness([7, 7, 9])
    const end = await holdSilentNetLink(h.deps)
    expect(end).toBe('replaced')
    expect(holdEndCloses(end)).toBe(true)
    expect(h.elapsed()).toBe(2 * NET_HOLD_POLL_MS)
  })

  it('walnut-net holds no connection to the machine: closed', async () => {
    expect(await holdSilentNetLink(harness([null]).deps)).toBe('gone')
  })

  it('walnut-net cannot say, or the link rode a connection nobody recorded: closed as before', async () => {
    expect(await holdSilentNetLink(harness([undefined]).deps)).toBe('unknown')
    const h = harness([7])
    expect(await holdSilentNetLink({ ...h.deps, rodeConn: null })).toBe('unknown')
    expect(h.looks()).toBe(0)
  })

  it('silent for NET_HOLD_MAX_SILENT_MS on a connection walnut-net still keeps: closed (the bound on a dead path)', async () => {
    const h = harness([7], { heardAt: 1_000_000 })
    const end = await holdSilentNetLink(h.deps)
    expect(end).toBe('cap')
    expect(h.elapsed()).toBeGreaterThanOrEqual(NET_HOLD_MAX_SILENT_MS)
    expect(h.elapsed()).toBeLessThan(NET_HOLD_MAX_SILENT_MS + NET_HOLD_POLL_MS) // wall-clock-ok: the harness clock, moved only by its own sleeps
  })

  // After a wake the link can stay silent on a connection walnut-net still names; walnut-net dials
  // every member fresh after a sleep, so that connection is the old one and the hold must be short.
  it('after a wake (capAt), a connection walnut-net still keeps is held only until the bound', async () => {
    const h = harness([7])
    const end = await holdSilentNetLink({ ...h.deps, capAt: 1_000_000 + NET_WAKE_SILENT_MAX_MS })
    expect(end).toBe('cap')
    expect(holdEndCloses(end)).toBe(true)
    expect(h.elapsed()).toBeGreaterThanOrEqual(NET_WAKE_SILENT_MAX_MS)
    expect(h.elapsed()).toBeLessThan(NET_WAKE_SILENT_MAX_MS + NET_HOLD_POLL_MS) // wall-clock-ok: the harness clock, moved only by its own sleeps
  })

  it('the link closed or answered by other means meanwhile: the hold ends and closes nothing', async () => {
    const end = await holdSilentNetLink(harness([7, 7, 7], { leftOnLook: 2 }).deps)
    expect(end).toBe('left')
    expect(holdEndCloses(end)).toBe(false)
  })
})
