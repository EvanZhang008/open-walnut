/**
 * A host network machine's reconnect dial that began before this machine's wake or network change is
 * cut at the signal and made again at once (src/providers/dial-cut.ts, daemon-connection.ts
 * cutDialsAfterSignal), inside the same attempt, so whoever joined the attempt waits for the new dial.
 *
 * 2026-12-14 18:27Z: a dial begun 0.6 s after a wake waited its whole 30 s upgrade timeout through two
 * network changes; the next dial came up 4 s later. At 17:33Z another waited 24 s.
 *
 * Real pieces: the reconnect loop, dialNetHost and connectWebSocket, against a loopback server that
 * takes the connection and never answers the upgrade (the hanging dial). walnut-net is a stand-in
 * (its forward port is that server).
 *
 * MACHINE SAFETY: loopback sockets only, this test's own; no walnut-net, ssh or process.
 */
import net from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'

const hang = vi.hoisted(() => ({ port: 0 }))
vi.mock('../../src/core/hosts/net-link.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/hosts/net-link.js')>()),
  netForwardPort: async () => hang.port,
  netPeerConnection: async () => undefined,
  netPeerLinked: async () => null,
  explainNetDialFailure: async (err: unknown) => (err instanceof Error ? err : new Error(String(err))),
}))

import { cutDialsAfterSignal, DaemonConnection, setPooledConnectionForTest } from '../../src/providers/daemon-connection.js'
import { clearReconnectCause, getReconnectCause } from '../../src/providers/daemon-reconnect-cause.js'
import { DIAL_CUT_MIN_AGE_MS, MAX_CUTS_PER_ATTEMPT } from '../../src/providers/dial-cut.js'

type Priv = Record<string, (...args: unknown[]) => unknown>
const HOST = 'devbox-hang'
const TARGET = { hostname: 'devbox-hang.walnut-net.invalid', via: 'net' as const, endpoint: '60d53783dcf0c6e95fe6c2ff390fd3131d42a167eecee7eac15e57e69ed36f5b' }

/** A server that takes each connection and never answers: every upgrade on it hangs. */
async function hangingServer(): Promise<{ accepted: () => number; closed: () => number; close: () => Promise<void> }> {
  const sockets = new Set<net.Socket>()
  let accepted = 0
  let closed = 0
  const srv = net.createServer((s) => {
    accepted += 1
    sockets.add(s)
    s.on('close', () => { closed += 1; sockets.delete(s) })
    s.on('error', () => {})
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  hang.port = (srv.address() as net.AddressInfo).port
  return {
    accepted: () => accepted,
    closed: () => closed,
    close: () => new Promise<void>((r) => { for (const s of sockets) s.destroy(); srv.close(() => r()) }),
  }
}

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
  clearReconnectCause(HOST)
})

async function reconnectingNetHost(): Promise<{ conn: DaemonConnection; attempt: Promise<void>; settled: () => boolean; upgrades: string[] }> {
  const conn = new DaemonConnection(HOST, TARGET)
  setPooledConnectionForTest(HOST, conn)
  vi.spyOn(conn, 'netEndpointNow').mockResolvedValue(TARGET.endpoint)
  // How each upgrade ended: the socket's own call, watched (bun's http client may keep a cut
  // socket open on the server side for a while, so the server's view says nothing).
  const upgrades: string[] = []
  const p = conn as unknown as Priv
  const real = p.connectWebSocket.bind(conn)
  vi.spyOn(p, 'connectWebSocket').mockImplementation((...a: unknown[]) => {
    const i = upgrades.push('pending') - 1
    const r = real(...a) as Promise<void>
    r.then(() => { upgrades[i] = 'open' }, (e: Error) => { upgrades[i] = e.name })
    return r
  })
  cleanups.push(() => { conn.disconnect(); setPooledConnectionForTest(HOST, null) })
  let settled = false
  const attempt = (conn as unknown as Priv).runReconnectAttempt(2_000) as Promise<void>
  attempt.then(() => { settled = true }, () => { settled = true })
  return { conn, attempt, settled: () => settled, upgrades }
}

describe('a reconnect dial in flight at a wake or network change', () => {
  it('is cut at once and dialled again inside the same attempt', async () => {
    const srv = await hangingServer()
    cleanups.push(() => srv.close())
    const { settled, upgrades } = await reconnectingNetHost()
    await vi.waitFor(() => expect(srv.accepted()).toBe(1), { timeout: 5_000 })
    // The signal comes DIAL_CUT_MIN_AGE_MS after the dial began (its time, not a wait here).
    expect(cutDialsAfterSignal(Date.now() + DIAL_CUT_MIN_AGE_MS)).toEqual([HOST])
    // The hanging upgrade is closed and a new dial is made. Uncut, the upgrade would wait its whole
    // 30 s timeout, past this wait.
    await vi.waitFor(() => { expect(upgrades).toEqual(['DialCutError', 'pending']); expect(srv.accepted()).toBe(2) }, { timeout: 10_000, interval: 20 })
    // The attempt goes on with the new dial: a caller that joined it is not told of a failure.
    expect(settled()).toBe(false)
  })

  it('a dial that began just before the signal is left alone; one not in a reconnect is never cut', async () => {
    const srv = await hangingServer()
    cleanups.push(() => srv.close())
    await reconnectingNetHost()
    await vi.waitFor(() => expect(srv.accepted()).toBe(1), { timeout: 5_000 })
    expect(cutDialsAfterSignal(Date.now())).toEqual([])
    // A connection with no reconnect attempt running has nothing to cut.
    const idle = new DaemonConnection('devbox-idle', { ...TARGET, hostname: 'devbox-idle.walnut-net.invalid' })
    setPooledConnectionForTest('devbox-idle', idle)
    cleanups.push(() => { idle.disconnect(); setPooledConnectionForTest('devbox-idle', null) })
    expect(idle.cutDialAfterSignal(Date.now() + 60_000)).toBe(false)
    expect(srv.accepted()).toBe(1)
  })

  it('a flapping network cuts one attempt at most MAX_CUTS_PER_ATTEMPT times; then the dial ends on its own and the failure is recorded', async () => {
    const srv = await hangingServer()
    const { settled } = await reconnectingNetHost()
    await vi.waitFor(() => expect(srv.accepted()).toBe(1), { timeout: 5_000 })
    for (let cut = 1; cut <= MAX_CUTS_PER_ATTEMPT; cut++) {
      expect(cutDialsAfterSignal(Date.now() + DIAL_CUT_MIN_AGE_MS)).toEqual([HOST])
      await vi.waitFor(() => expect(srv.accepted()).toBe(cut + 1), { timeout: 10_000, interval: 20 })
    }
    // One signal more: the dial is left to run.
    expect(cutDialsAfterSignal(Date.now() + DIAL_CUT_MIN_AGE_MS)).toEqual([])
    expect(settled()).toBe(false)
    // The machine's port goes away: the attempt fails as any other, and the cause is recorded.
    await srv.close()
    await vi.waitFor(() => expect(settled()).toBe(true), { timeout: 10_000, interval: 20 })
    expect(getReconnectCause(HOST)).toBeDefined()
    expect(srv.accepted()).toBe(MAX_CUTS_PER_ATTEMPT + 1)
  })
})
