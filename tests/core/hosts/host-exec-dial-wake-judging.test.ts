/**
 * A host_exec right after a wake, on a host network link whose main socket died while a lane on
 * walnut-net's fresh connection still hears bytes: the check says 'judging' (not 'silent'), the dial
 * waits, the wake bound closes the link (net-wake-silence.ts), the loop redials, and the call goes
 * through within its 15 s.
 *
 * 2026-12-15 03:19Z: host_exec calls at 03:19:30 and 03:19:52 answered 503 while the link sat silent
 * for 30 s; the redial after it took 0.6 s.
 *
 * Real pieces: dial() and link() with a config naming the host, the pooled DaemonConnection, its
 * check, its close and its reconnect loop, a MockDaemon over loopback WebSockets through a proxy that
 * goes silent. Stand-ins: the lane's bytes (heard all along), and the redial (straight to the
 * MockDaemon, as walnut-net's fresh connection would carry it).
 *
 * MACHINE SAFETY: loopback sockets only; the mock daemon, the proxy and the config are this test's own.
 */
import fs from 'node:fs'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-dial-wake-judging'))

import { CONFIG_FILE } from '../../../src/constants.js'
import { dial, type HostExecError } from '../../../src/core/hosts/host-exec.js'
import { resetLinkTargetsForTest } from '../../../src/core/hosts/link.js'
import { DaemonConnection, recheckQuietLinks, setPooledConnectionForTest } from '../../../src/providers/daemon-connection.js'
import { clearReconnectCause, noteHostSignal, resetHostSignalForTest } from '../../../src/providers/daemon-reconnect-cause.js'
import { createMockDaemon, type MockDaemon } from '../../helpers/mock-daemon.js'
import { startSilentLinkProxy } from '../../helpers/silent-link-proxy.js'

const HOST = 'pcjudge'
let daemon: MockDaemon
const cleanups: Array<() => Promise<void> | void> = []

beforeAll(async () => {
  daemon = await createMockDaemon()
  fs.writeFileSync(CONFIG_FILE, `version: 1\nhosts:\n  ${HOST}:\n    transport: net\n    hostname: 127.0.0.1\n`)
  resetLinkTargetsForTest()
})
afterAll(async () => { await daemon.stop() })
afterEach(async () => {
  setPooledConnectionForTest(HOST, null)
  for (const c of cleanups.splice(0).reverse()) await c()
  clearReconnectCause(HOST)
  resetHostSignalForTest()
})

type Priv = Record<string, (...a: unknown[]) => unknown>
const outcome = (p: Promise<unknown>) => p.then(() => 'sent', (e: HostExecError) => `refused ${e.status} ${String(e.data?.quietLink)}`)

describe('a host_exec right after a wake, the link silent but its lane heard', () => {
  it('waits while the check judges it, and goes through on the redial', async () => {
    const conn = new DaemonConnection(HOST, { hostname: '127.0.0.1', via: 'net' } as never)
    const proxy = await startSilentLinkProxy(daemon.port)
    await conn.connectDirect(`ws://127.0.0.1:${proxy.port}`)
    ;(conn as unknown as { hasCapability: () => boolean }).hasCapability = () => true
    setPooledConnectionForTest(HOST, conn)
    cleanups.push(async () => { conn.disconnect(); await proxy.close() })
    const p = conn as unknown as Priv & { laneHeardAt: () => number }
    p.laneHeardAt = () => Date.now()
    let redials = 0
    vi.spyOn(p, 'reconnect').mockImplementation(async () => {
      redials += 1
      await p.dialDirect(`ws://127.0.0.1:${daemon.port}`)
    })
    proxy.setMode('blackhole')
    // This machine wakes: the signal is noted and its recheck runs, as host-wake-signal.ts does.
    noteHostSignal(Date.now(), 'wake')
    void recheckQuietLinks({ quietMs: 0, deadlineMs: 3_000, signalNoted: true })
    expect(await outcome(dial(HOST, 15_000))).toBe('sent')
    expect(redials).toBe(1)
    expect(conn.connected).toBe(true)
  }, 40_000)
})
