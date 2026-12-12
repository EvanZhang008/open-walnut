/**
 * DaemonConnection.recheckQuiet: a link that has been quiet is asked whether it still answers.
 * 2026-11-04: after a 6-minute sleep of the Mac, its link to a host network machine answered
 * nothing for 30 s before the ping loop dropped it, and a pinned run sent on it 11 s after the
 * wake was lost (the machine never created the job).
 *
 * Real pieces: DaemonConnection over a loopback WebSocket to a MockDaemon, through a proxy that
 * can go silent (a black hole: bytes in, nothing out), as a link that died out of sight does.
 *
 * MACHINE SAFETY: loopback sockets only; the mock daemon and the proxies are this test's own.
 */
import fs from 'node:fs'
import type net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-quiet-link'))

import { DaemonConnection, recheckQuietLinks, setPooledConnectionForTest } from '../../src/providers/daemon-connection.js'
import { noteHostSignal, resetHostSignalForTest } from '../../src/providers/daemon-reconnect-cause.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { log } from '../../src/logging/index.js'
import { startSilentLinkProxy, type SilentLinkProxy } from '../helpers/silent-link-proxy.js'
import { resetMetrics, snapshot } from '../../src/core/observability/metrics.js'
import { LINK_LOST_METRIC } from '../../src/providers/link-lost-metric.js'
import { claimDaemonUpdate, daemonUpdateUnderWay, noteUpdateRunnerAtWork, resetDaemonUpdateClaims } from '../../src/providers/daemon-update-claim.js'

let daemon: MockDaemon
beforeAll(async () => { daemon = await createMockDaemon() })
afterAll(async () => { await daemon.stop() })
afterEach(() => { resetHostSignalForTest(); vi.restoreAllMocks() })

/** A link to `host`: an SSH host's by default, a host network machine's with `net` (no SSH: the probe closes it). */
async function linked(host = 'devbox', net = false) {
  const conn = new DaemonConnection(host, net ? { hostname: '127.0.0.1', via: 'net' } as never : null)
  const proxy = await startSilentLinkProxy(daemon.port)
  await conn.connectDirect(`ws://127.0.0.1:${proxy.port}`)
  return { conn, proxy, done: async () => { conn.disconnect(); await proxy.close() } }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Until nothing has come on the link for `ms`: the replies to the pushes right after a connect
 * would otherwise cross a slowed path inside the check.
 */
async function wireQuiet(conn: DaemonConnection, ms = 600): Promise<void> {
  let last = conn.heardBytes
  let quietSince = Date.now()
  for (const until = Date.now() + 15_000; Date.now() < until;) {
    await sleep(50)
    if (conn.heardBytes !== last) { last = conn.heardBytes; quietSince = Date.now() } else if (Date.now() - quietSince >= ms) return
  }
  throw new Error('the link never went quiet')
}

/** Bytes `conn` has read on its sockets to `port` (the session socket, and a bulk socket on the same path). */
function bytesReadFrom(conn: DaemonConnection, port: number): number {
  type Raw = { _socket?: net.Socket } | null | undefined
  const c = conn as unknown as { ws: Raw; bulkWs: Raw }
  return [c.ws, c.bulkWs]
    .map((ws) => ws?._socket)
    .filter((s): s is net.Socket => !!s && !s.destroyed && s.remotePort === port)
    .reduce((n, s) => n + s.bytesRead, 0)
}

/**
 * Make the proxy a black hole and let what was already on its way land first: the daemon's pushes
 * right after a connect could otherwise arrive inside the probe and read as an answer (a test that
 * flaked under a loaded run). Landed means `conn` has read every byte the proxy handed toward it.
 */
async function blackhole(conn: DaemonConnection, proxy: SilentLinkProxy): Promise<void> {
  proxy.setMode('blackhole')
  await proxy.downFlushed()
  await vi.waitFor(() => expect(bytesReadFrom(conn, proxy.port)).toBe(proxy.deliveredDown()), { timeout: 5_000 })
}

describe('a quiet link, asked again', () => {
  it('one heard from within quietMs is not asked; one that answers is alive', async () => {
    const { conn, done } = await linked()
    try {
      expect(await conn.recheckQuiet({ quietMs: 60_000, deadlineMs: 500 })).toBe('heard')
      expect(await conn.recheckQuiet({ quietMs: 0, deadlineMs: 1_500 })).toBe('alive')
      expect(conn.connected).toBe(true)
    } finally { await done() }
  })

  it('a silent one with no SSH (a host network machine) is closed, and what waits on it fails now', async () => {
    const { conn, proxy, done } = await linked('pcbox', true)
    try {
      await blackhole(conn, proxy)
      // Its own timeout is ten minutes away, longer than the test may run: only the close ends it.
      const waiting = conn.send('fs.ls', { path: '/' }, 600_000).then(() => null, (e: Error) => e)
      // Written on the link before the check starts: on a busy machine the send's first steps can
      // still be running when the 300 ms check has already closed the link.
      const pending = (conn as unknown as { pendingCommands: Map<number, unknown> }).pendingCommands
      while (pending.size === 0) await sleep(10)
      expect(await conn.recheckQuiet({ quietMs: 0, deadlineMs: 300 })).toBe('dropped')
      expect(conn.connected).toBe(false)
      expect((await waiting)?.message).toBe('DaemonConnection not connected to pcbox: the link stopped answering')
    } finally { await done() }
  }, 20_000)

  // 2026-11-16 18:57Z: a 143 MB upload rode clouddev's host network link; its read probe got no pong
  // in 3 s (the ping waited behind the upload) and closed a link that was carrying it.
  it('a host network link this Mac is still sending on is busy, not dead: the read probe leaves it up; with nothing going up it is closed', async () => {
    const slowPath = { delayMs: 1_500, bytesPerSec: 256 * 1024, shared: true, queueBytes: 64 * 1024 }
    const { conn, proxy, done } = await linked('pcbox', true)
    try {
      await wireQuiet(conn)
      // A slow path, alive: every chunk waits 1.5 s, 256 KB/s each way, and it pushes back.
      proxy.setMode('slow', slowPath)
      void conn.send('fs.writePart', { path: '/tmp/q', offset: 0, data: 'A'.repeat(3 * 1024 * 1024) }, 60_000).catch(() => null)
      await sleep(300)
      expect(await conn.probeLiveness(600)).toBe(false)   // no pong in time: the caller hears so
      await sleep(200)
      expect(conn.connected).toBe(true)                  // and the link carrying the upload stays
    } finally { await done() }
    // The same slow path with nothing going up: the pong comes after the deadline, and the link is closed.
    const idle = await linked('pcbox-idle', true)
    try {
      await wireQuiet(idle.conn)
      idle.proxy.setMode('slow', slowPath)
      expect(await idle.conn.probeLiveness(600)).toBe(false)
      await vi.waitFor(() => expect(idle.conn.connected).toBe(false), { timeout: 5000 })
    } finally { await idle.done() }
  }, 40_000)

  // 2026-12-02: ten of clouddev's counted drops were a read probe closing a live link about 3 s
  // after the 10 s "sent lately" window passed, while what was sent before it still drained (walnut-net
  // takes megabytes at once); each link dialled again in about 5 s with no failed try.
  it('bytes sent before the window that no reply has confirmed still hold a host network link up; once confirmed, a silent link is closed', async () => {
    const lookback = DaemonConnection.PROBE_SENDING_LOOKBACK_MS
    DaemonConnection.PROBE_SENDING_LOOKBACK_MS = 300
    const { conn, proxy, done } = await linked('pcbox-drain', true)
    try {
      await wireQuiet(conn)
      // 1 MB up a 256 KB/s path that waits 1.5 s per chunk: about 5 s to drain, far past the window.
      proxy.setMode('slow', { delayMs: 1_500, bytesPerSec: 256 * 1024, shared: true, queueBytes: 64 * 1024 })
      const part = conn.send('fs.writePart', { path: '/tmp/q', offset: 0, data: 'A'.repeat(1024 * 1024) }, 60_000).then(() => 'answered', () => 'failed')
      // The window is over; the part is still on its way.
      await sleep(900)
      expect(await conn.probeLiveness(600)).toBe(false)   // no pong in time: the caller hears so
      await sleep(200)
      expect(conn.connected).toBe(true)                  // and the link that is draining stays
      expect(await part).toBe('answered')                // its reply confirms the backlog
      proxy.setMode('blackhole')                         // the path dies, and what it still held with it
      proxy.drain()
      await sleep(300)
      expect(await conn.probeLiveness(600)).toBe(false)
      await vi.waitFor(() => expect(conn.connected).toBe(false), { timeout: 25_000 })
    } finally {
      DaemonConnection.PROBE_SENDING_LOOKBACK_MS = lookback
      await done()
    }
  }, 40_000)

  it('an unconfirmed backlog holds a link up only while it heard lately: a silent one past CROSS_LINK_BUSY_MAX_MS is closed', async () => {
    const lookback = DaemonConnection.PROBE_SENDING_LOOKBACK_MS
    DaemonConnection.PROBE_SENDING_LOOKBACK_MS = 300
    const { conn, proxy, done } = await linked('pcbox-stale', true)
    try {
      await wireQuiet(conn)
      proxy.setMode('blackhole')                         // the 1 MB below never arrives: it stays unconfirmed
      void conn.send('fs.writePart', { path: '/tmp/q', offset: 0, data: 'A'.repeat(1024 * 1024) }, 60_000).catch(() => null)
      await sleep(900)
      vi.spyOn(conn, 'lastHeardAt').mockReturnValue(Date.now() - DaemonConnection.CROSS_LINK_BUSY_MAX_MS - 1_000)
      expect(await conn.probeLiveness(600)).toBe(false)
      await vi.waitFor(() => expect(conn.connected).toBe(false), { timeout: 5000 })
    } finally {
      DaemonConnection.PROBE_SENDING_LOOKBACK_MS = lookback
      await done()
    }
  }, 20_000)

  it('a quiet check with no wake or network change since (host_exec asks one) leaves a host network link this Mac is still sending on up (2026-11-23)', async () => {
    const { conn, proxy, done } = await linked('pcbox-check', true)
    try {
      await wireQuiet(conn)
      proxy.setMode('slow', { delayMs: 1_500, bytesPerSec: 256 * 1024, shared: true, queueBytes: 64 * 1024 })
      void conn.send('fs.writePart', { path: '/tmp/q', offset: 0, data: 'A'.repeat(3 * 1024 * 1024) }, 60_000).catch(() => null)
      await sleep(300)
      expect(await conn.recheckQuiet({ quietMs: 0, deadlineMs: 600 })).toBe('silent')
      await sleep(200)
      expect(conn.connected).toBe(true)
    } finally { await done() }
  }, 40_000)

  it('an upload on one host network link keeps another one\'s probe from closing it: on this Mac both leave through one walnut-net (2026-11-23)', async () => {
    const uploading = await linked('netbox-a', true)
    const quiet = await linked('netbox-b', true)
    setPooledConnectionForTest('netbox-a', uploading.conn)
    setPooledConnectionForTest('netbox-b', quiet.conn)
    try {
      await wireQuiet(quiet.conn)
      // B's pong comes late (its path is full); nothing goes up on B itself, A carries an upload.
      quiet.proxy.setMode('slow', { delayMs: 1_500, bytesPerSec: 256 * 1024, shared: true, queueBytes: 64 * 1024 })
      void uploading.conn.send('fs.writePart', { path: '/tmp/q', offset: 0, data: 'A'.repeat(3 * 1024 * 1024) }, 60_000).catch(() => null)
      await sleep(300)
      expect(await quiet.conn.probeLiveness(600)).toBe(false)
      await sleep(200)
      expect(quiet.conn.connected).toBe(true)
    } finally {
      for (const h of ['netbox-a', 'netbox-b']) setPooledConnectionForTest(h, null)
      await uploading.done(); await quiet.done()
    }
    // An SSH link's bytes are its own path's: they hold no host network link up.
    const ssh = await linked('sshbox')
    const lone = await linked('netbox-c', true)
    setPooledConnectionForTest('sshbox', ssh.conn)
    setPooledConnectionForTest('netbox-c', lone.conn)
    try {
      await wireQuiet(lone.conn)
      lone.proxy.setMode('slow', { delayMs: 1_500, bytesPerSec: 256 * 1024, shared: true, queueBytes: 64 * 1024 })
      void ssh.conn.send('fs.writePart', { path: '/tmp/q', offset: 0, data: 'A'.repeat(3 * 1024 * 1024) }, 60_000).catch(() => null)
      await sleep(300)
      expect(await lone.conn.probeLiveness(600)).toBe(false)
      await vi.waitFor(() => expect(lone.conn.connected).toBe(false), { timeout: 5000 })
    } finally {
      for (const h of ['sshbox', 'netbox-c']) setPooledConnectionForTest(h, null)
      await ssh.done(); await lone.done()
    }
    // Another link's bytes hold this one up only shortly after it last heard anything: a machine
    // that went away while another link uploads for minutes is still closed (2026-11-23 review).
    const busy = await linked('netbox-d', true)
    const gone = await linked('netbox-e', true)
    setPooledConnectionForTest('netbox-d', busy.conn)
    setPooledConnectionForTest('netbox-e', gone.conn)
    try {
      await wireQuiet(gone.conn)
      gone.proxy.setMode('slow', { delayMs: 1_500, bytesPerSec: 256 * 1024, shared: true, queueBytes: 64 * 1024 })
      vi.spyOn(gone.conn, 'lastHeardAt').mockReturnValue(Date.now() - DaemonConnection.CROSS_LINK_BUSY_MAX_MS - 1_000)
      void busy.conn.send('fs.writePart', { path: '/tmp/q', offset: 0, data: 'A'.repeat(3 * 1024 * 1024) }, 60_000).catch(() => null)
      await sleep(300)
      expect(await gone.conn.probeLiveness(600)).toBe(false)
      await vi.waitFor(() => expect(gone.conn.connected).toBe(false), { timeout: 5000 })
    } finally {
      for (const h of ['netbox-d', 'netbox-e']) setPooledConnectionForTest(h, null)
      await busy.done(); await gone.done()
    }
  }, 80_000)

  it('after a network change, a host network link that went dark is closed even while this Mac was sending on it (review)', async () => {
    const { conn, proxy, done } = await linked('pcbox-moved', true)
    try {
      await wireQuiet(conn)
      void conn.send('fs.writePart', { path: '/tmp/q', offset: 0, data: 'A'.repeat(1024 * 1024) }, 60_000).catch(() => null)
      await sleep(200)
      await blackhole(conn, proxy)
      noteHostSignal(Date.now())
      expect(await conn.recheckQuiet({ quietMs: 0, deadlineMs: 300 })).toBe('dropped')
      expect(conn.connected).toBe(false)
    } finally { await done() }
  }, 30_000)

  // 2026-12-09 network drill: with a host network machine's streams on its lane, its session socket
  // is quiet while the lane carries megabytes, and a check that read only that socket closed it.
  it('a host network link whose lane still hears is not closed for a quiet session socket, also after a wake; with a quiet lane it is', async () => {
    for (const wake of [false, true]) {
      const { conn, proxy, done } = await linked(wake ? 'pcbox-lane-woke' : 'pcbox-lane', true)
      const c = conn as unknown as { lane: unknown }
      try {
        await wireQuiet(conn)
        // The lane (another stream of the same walnut-net connection) hears its daemon all along.
        c.lane = { ready: true, get lastHeardAt() { return Date.now() }, stop() {} }
        await blackhole(conn, proxy)
        if (wake) noteHostSignal(Date.now())
        // Not an answer: the session socket said nothing, so the call is refused; the link stays.
        expect(await conn.recheckQuiet({ quietMs: 0, deadlineMs: 300 })).toBe('silent')
        expect(conn.connected).toBe(true)
        // A lane that heard nothing since: the link is closed as before.
        const heardAt = Date.now() - 60_000
        c.lane = { ready: true, lastHeardAt: heardAt, stop() {} }
        expect(await conn.recheckQuiet({ quietMs: 0, deadlineMs: 300 })).toBe('dropped')
        expect(conn.connected).toBe(false)
      } finally { c.lane = null; resetHostSignalForTest(); await done() }
    }
  }, 30_000)

  it('a read probe of a host network link takes its lane\'s bytes as an answer while its session socket is quiet; with a quiet lane it closes it', async () => {
    const { conn, proxy, done } = await linked('pcbox-lane-read', true)
    const c = conn as unknown as { lane: unknown }
    try {
      await wireQuiet(conn)
      c.lane = { ready: true, get lastHeardAt() { return Date.now() }, stop() {} }
      await blackhole(conn, proxy)
      expect(await conn.probeLiveness(600)).toBe(true)
      expect(conn.connected).toBe(true)
      // The probe that answered lets go of its place once its own settle ran (a later turn): only then is the next one new.
      await new Promise((r) => setImmediate(r))
      c.lane = { ready: true, lastHeardAt: Date.now() - 60_000, stop() {} }
      expect(await conn.probeLiveness(600)).toBe(false)
      await vi.waitFor(() => expect(conn.connected).toBe(false), { timeout: 5000 })
    } finally { c.lane = null; await done() }
  }, 30_000)

  it('a silent SSH host is only reported silent and left to its ping loop: a busy daemon can hold a pong there', async () => {
    const { conn, proxy, done } = await linked()
    try {
      await blackhole(conn, proxy)
      expect(await conn.recheckQuiet({ quietMs: 0, deadlineMs: 300 })).toBe('silent')
      expect(conn.connected).toBe(true)
    } finally { await done() }
  }, 20_000)

  it('a socket that took the probed one\'s place during the probe is alive, and stays (2026-11-05 review)', async () => {
    // The old socket closed while the probe ran and a caller's dial brought up a new one: the
    // recheck closed the new, healthy socket, and a run sent on it read "may have started".
    const p1 = await startSilentLinkProxy(daemon.port)
    const p2 = await startSilentLinkProxy(daemon.port)
    const conn = new DaemonConnection('devbox', null)
    await conn.connectDirect(`ws://127.0.0.1:${p1.port}`)
    try {
      p1.setMode('blackhole')
      const verdict = conn.recheckQuiet({ quietMs: 0, deadlineMs: 2_500 })
      await sleep(100)
      p1.setMode('drop-hold')
      for (let i = 0; i < 50 && conn.connected; i++) await sleep(20)
      expect(conn.connected).toBe(false)
      await conn.connectDirect(`ws://127.0.0.1:${p2.port}`)
      expect(await verdict).toBe('alive')
      expect(conn.connected).toBe(true)
      expect(await conn.send('fs.ls', { path: '/' }, 2_000).then(() => 'answered', (e: Error) => e.message)).toBe('answered')
    } finally {
      conn.disconnect()
      await p1.close()
      await p2.close()
    }
  }, 30_000)

  it('a recheck never counts as a missed pong: checks asked often leave an SSH link to its ping loop (2026-11-05 review)', async () => {
    const { conn, proxy, done } = await linked()
    try {
      await blackhole(conn, proxy)
      for (let i = 0; i < 3; i++) expect(await conn.recheckQuiet({ quietMs: 0, deadlineMs: 200 })).toBe('silent')
      expect((conn as unknown as { _missedPongs: number })._missedPongs).toBe(0)
      expect(conn.connected).toBe(true)
    } finally { await done() }
  }, 20_000)

  it('a link a probe just found silent is not "heard" from its last byte; it is asked again (2026-11-05 review)', async () => {
    const { conn, proxy, done } = await linked()
    try {
      await blackhole(conn, proxy)
      expect(await conn.recheckQuiet({ quietMs: 0, deadlineMs: 200 })).toBe('silent')
      // Its last byte came well within 60 s, but the verdict since says it has not answered.
      expect(await conn.recheckQuiet({ quietMs: 60_000, deadlineMs: 200 })).toBe('silent')
    } finally { await done() }
  }, 20_000)

  it('this loop held past the probe\'s deadline still reads the pong that came meanwhile: alive, never dropped (2026-11-05 review)', async () => {
    // A 3.5 s stall here dropped a host network link whose pong came back in 1 ms.
    // Here the daemon and the proxy share this process, so its pong cannot even be sent while the
    // loop is held: a timer that fired well past its time watches the wire one round more.
    const { conn, done } = await linked('pcbox', true)
    try {
      const verdict = conn.recheckQuiet({ quietMs: 0, deadlineMs: 300 })
      const until = Date.now() + 2_500
      while (Date.now() < until) { /* this loop is held past the probe's deadline */ }
      expect(await verdict).toBe('alive')
      expect(conn.connected).toBe(true)
    } finally { await done() }
  }, 20_000)

  it('a probe of a socket since replaced is never handed to a caller of the new one, a read\'s or a check\'s (review 3)', async () => {
    // The old probe ran on a socket that closed; a caller on the new, healthy socket joined it and
    // read 'silent' at its timer, though nobody had pinged the new socket.
    const p1 = await startSilentLinkProxy(daemon.port)
    const p2 = await startSilentLinkProxy(daemon.port)
    const conn = new DaemonConnection('devbox', null)
    await conn.connectDirect(`ws://127.0.0.1:${p1.port}`)
    try {
      p1.setMode('blackhole')
      const oldRead = conn.probeLiveness(3_000, { countMiss: false })
      const oldCheck = conn.recheckQuiet({ quietMs: 0, deadlineMs: 3_000 })
      await sleep(100)
      p1.setMode('drop-hold')
      for (let i = 0; i < 50 && conn.connected; i++) await sleep(20)
      await conn.connectDirect(`ws://127.0.0.1:${p2.port}`)
      // Each caller on the new socket gets a probe of its own, pinging the new socket: the old ones
      // are not handed out (they answer only at their own 3 s timers).
      const newCheck = conn.recheckQuiet({ quietMs: 0, deadlineMs: 1_500 })
      const newRead = conn.probeLiveness(1_500)
      expect(newRead).not.toBe(oldRead)
      const probes = conn as unknown as { ws: unknown; _checkProbe: { ws: unknown } | null; _livenessProbe: { ws: unknown } | null }
      expect(probes._checkProbe?.ws).toBe(probes.ws)
      expect(probes._livenessProbe?.ws).toBe(probes.ws)
      expect(await newCheck).toBe('alive')
      expect(await newRead).toBe(true)
      expect(await oldRead).toBe(false)
      expect(await oldCheck).toBe('alive') // its socket was replaced by one that answered
    } finally {
      conn.disconnect()
      await p1.close()
      await p2.close()
    }
  }, 30_000)

  it('bytes on the bulk socket never make a quiet main socket "heard"; they still count as heard bytes (review 3)', async () => {
    // A bulk socket redialled after a wake can sit on a live path while the main socket sits on a
    // dead one: its bytes said nothing of where the work would go.
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-quiet-bulk-')), 'read.txt')
    fs.writeFileSync(file, 'x'.repeat(4_096))
    // Its own daemon: another test's sockets on the shared one bring frames to every client.
    const own = await createMockDaemon()
    const conn = new DaemonConnection('devbox', null)
    await conn.connectDirect(`ws://127.0.0.1:${own.port}`)
    try {
      // No time limit on any wait here: none is what this test proves (which socket's bytes count),
      // and on a loaded machine the bulk dial, the read or the pong can each take seconds. A wait
      // that never ends fails on the test's own timeout.
      while (!conn.bulkChannelActive) await sleep(20)
      // What the daemon pushes right after a connect lands first: on a loaded machine a late push on
      // the main socket, after the stamps below, read as the main socket heard (2026-12-02, under load).
      await wireQuiet(conn)
      const old = Date.now() - 30_000
      Object.assign(conn as unknown as Record<string, number>, { lastPongAt: old, _lastFrameAt: old, _lastMainByteAt: old })
      const before = conn.heardBytes
      own.clearCommandHistory()
      expect((await conn.send('fs.read', { path: file }, 600_000)).ok).toBe(true)
      expect(own.getCommandHistoryFor('fs.read')[0].connIndex).toBeGreaterThan(0)
      expect(conn.heardBytes).toBeGreaterThan(before)
      // Asked (and answering), not taken as heard from 30 s ago.
      expect(await conn.recheckQuiet({ quietMs: 20_000, deadlineMs: 600_000 })).toBe('alive')
    } finally {
      conn.disconnect()
      await own.stop()
      fs.rmSync(path.dirname(file), { recursive: true, force: true })
    }
  }, 20_000)

  it('a link that closed by itself during the check is down: Walnut did not close it (review 3)', async () => {
    const { conn, proxy, done } = await linked('pcbox', true)
    try {
      await blackhole(conn, proxy)
      const verdict = conn.recheckQuiet({ quietMs: 0, deadlineMs: 2_000 })
      await sleep(100)
      proxy.setMode('drop-hold')
      expect(await verdict).toBe('down')
    } finally { await done() }
  }, 20_000)

  it('nothing connected is down', async () => {
    expect(await new DaemonConnection('devbox', null).recheckQuiet({ quietMs: 0, deadlineMs: 100 })).toBe('down')
  })
})

describe('after a wake or a network change', () => {
  it('every quiet link to another machine is asked at once; a host network one whose relay answers is closed', async () => {
    const net = await linked('pcbox', true)
    const ssh = await linked('devbox')
    const local = await linked('__local__')
    setPooledConnectionForTest('pcbox', net.conn)
    setPooledConnectionForTest('devbox', ssh.conn)
    setPooledConnectionForTest('__local__', local.conn)
    try {
      for (const l of [net, ssh]) l.proxy.setMode('blackhole')
      await sleep(300)
      expect(await recheckQuietLinks({ quietMs: 0, deadlineMs: 300 })).toEqual({ pcbox: 'dropped', devbox: 'silent' })
      expect(net.conn.connected).toBe(false)
      expect(ssh.conn.connected).toBe(true)
      expect(local.conn.connected).toBe(true)
    } finally {
      for (const h of ['pcbox', 'devbox', '__local__']) setPooledConnectionForTest(h, null)
      for (const l of [net, ssh, local]) await l.done()
    }
  }, 20_000)

  it('a host network link whose relay (this machine\'s own daemon) is not answering either reads silent and stays up (review 3)', async () => {
    // Its pong rides that daemon's forward: a starved local daemon is no proof the far side is gone.
    const net = await linked('pcbox', true)
    const local = await linked('__local__')
    setPooledConnectionForTest('pcbox', net.conn)
    setPooledConnectionForTest('__local__', local.conn)
    try {
      for (const l of [net, local]) l.proxy.setMode('blackhole')
      await sleep(300)
      expect(await recheckQuietLinks({ quietMs: 0, deadlineMs: 300 })).toEqual({ pcbox: 'silent' })
      expect(net.conn.connected).toBe(true)
      expect(local.conn.connected).toBe(true)
    } finally {
      for (const h of ['pcbox', '__local__']) setPooledConnectionForTest(h, null)
      for (const l of [net, local]) await l.done()
    }
  }, 20_000)

  it('a signal during a check voids what it heard: the check asks again within the caller\'s time, and answers on a pong to a ping sent since (review 5)', async () => {
    // The pong to the check's own ping, sent before the signal, answered it after the signal.
    const { conn, proxy, done } = await linked()
    try {
      await wireQuiet(conn)
      proxy.setMode('slow', { delayMs: 600, bytesPerSec: 50 * 1024 * 1024 })
      const t0 = Date.now()
      // Its probe's own deadline is 1.5 s; the caller has 6 s.
      const verdict = conn.recheckQuiet({ quietMs: 0, deadlineMs: 1_500, withinMs: 6_000 })
      await sleep(500)
      noteHostSignal(Date.now()) // a wake: its pong (due back at 1.2 s) proves nothing now
      expect(await verdict).toBe('alive')
      // Answered by the ping sent at 1.5 s (back at 2.7 s), not by the old one.
      expect(Date.now() - t0).toBeGreaterThan(2_200)
      expect(conn.connected).toBe(true)
    } finally { await done() }
  }, 20_000)

  it('a check\'s probe takes no answer from before the newest signal, also when the signal came after the probe began (review 5)', async () => {
    // Its acceptance was fixed when it began: a pong to its own ping, sent before the signal,
    // answered it after the signal.
    const { conn, proxy, done } = await linked()
    try {
      await wireQuiet(conn)
      proxy.setMode('slow', { delayMs: 600, bytesPerSec: 50 * 1024 * 1024 })
      const verdict = conn.recheckQuiet({ quietMs: 0, deadlineMs: 2_000 })
      const probe = (conn as unknown as { _checkProbe: { answered: () => boolean; promise: Promise<boolean> } })._checkProbe
      let settled: boolean | null = null
      void probe.promise.then((v) => { settled = v })
      let oldPongAt = 0
      ;(conn as unknown as { ws: { on: (e: 'pong', fn: () => void) => void } }).ws.on('pong', () => { if (!oldPongAt) oldPongAt = Date.now() })
      await sleep(500)
      const signalAt = Date.now()
      noteHostSignal(signalAt) // its pong is due back at 1.2 s
      for (let i = 0; i < 100 && !oldPongAt; i++) await sleep(20)
      expect(oldPongAt).toBeGreaterThan(signalAt)
      await sleep(50)
      expect(probe.answered()).toBe(false)
      expect(settled).toBe(null)
      // Nothing sent since the signal answered within the caller's time (the probe's own).
      expect(await verdict).toBe('silent')
      expect(settled).toBe(false)
      expect(conn.connected).toBe(true)
    } finally { await done() }
  }, 20_000)

  describe('a ping and a signal in the same millisecond (review 6)', () => {
    // Times cannot order them: a ping whose timestamp equalled the signal's read as sent after it.
    it('ping first, then the signal: its pong proves nothing, and on a path dead since the check reads silent', async () => {
      const { conn, proxy, done } = await linked()
      try {
        await wireQuiet(conn)
        proxy.setMode('slow', { delayMs: 600, bytesPerSec: 50 * 1024 * 1024 })
        let pongs = 0
        ;(conn as unknown as { ws: { on: (e: 'pong', fn: () => void) => void } }).ws.on('pong', () => { pongs++ })
        const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now())
        const verdict = conn.recheckQuiet({ quietMs: 0, deadlineMs: 3_000, withinMs: 3_000 }) // its ping, this millisecond
        const probe = (conn as unknown as { _checkProbe: { superseded: () => boolean } })._checkProbe
        noteHostSignal(Date.now()) // then a signal, the same millisecond
        clock.mockRestore()
        expect(probe.superseded()).toBe(true)
        await sleep(900)
        proxy.setMode('blackhole') // the old pong is on its way back (due at 1.2 s); nothing else crosses
        expect(await verdict).toBe('silent')
        expect(pongs).toBeGreaterThan(0) // the old pong did land during the check
      } finally { await done() }
    }, 20_000)

    it('the signal first, then the ping: its pong proves the path', async () => {
      const { conn, proxy, done } = await linked()
      try {
        await wireQuiet(conn)
        proxy.setMode('slow', { delayMs: 600, bytesPerSec: 50 * 1024 * 1024 })
        const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now())
        noteHostSignal(Date.now())
        const verdict = conn.recheckQuiet({ quietMs: 0, deadlineMs: 3_000, withinMs: 3_000 }) // its ping, the same millisecond
        clock.mockRestore()
        expect(await verdict).toBe('alive')
        expect(conn.connected).toBe(true)
      } finally { await done() }
    }, 20_000)
  })
})

// 2026-11-17: the Mac woke three times with its network still down; the wake's recheck found every
// link silent and wrote two warns per host each time (39 in an hour), and the log-spike alarm rang.
// A link that has not answered since the wake being silent is what the recheck looks for, not news.
describe('what a silent link writes to the log', () => {
  /** The warn and error lines written while `run` runs that name one of `hosts`. */
  async function warnsNaming(hosts: string[], run: () => Promise<unknown>): Promise<string[]> {
    const lines: string[] = []
    const take = (msg: unknown, meta?: unknown) => {
      const { host, error } = (meta ?? {}) as { host?: unknown; error?: unknown }
      if (typeof host === 'string' && hosts.includes(host)) lines.push(`${host}: ${String(msg)}${typeof error === 'string' ? ` (${error})` : ''}`)
    }
    vi.spyOn(log.session, 'warn').mockImplementation(take)
    vi.spyOn(log.session, 'error').mockImplementation(take)
    await run()
    return lines
  }

  it('after a wake, finding links silent writes no warn or error for any of them, SSH or host network', async () => {
    const net = await linked('pcbox', true)
    const ssh = await linked('devbox')
    const local = await linked('__local__')
    setPooledConnectionForTest('pcbox', net.conn)
    setPooledConnectionForTest('devbox', ssh.conn)
    setPooledConnectionForTest('__local__', local.conn)
    try {
      // The connect's own pushes answered first: one still in flight when a link closes fails, as
      // any command on a closed link does, and that is not the recheck's line.
      for (const l of [net, ssh]) await wireQuiet(l.conn)
      for (const l of [net, ssh]) await blackhole(l.conn, l.proxy)
      const info = vi.spyOn(log.session, 'info').mockImplementation(() => {})
      let seen: Record<string, string> = {}
      expect(await warnsNaming(['pcbox', 'devbox'], async () => { seen = await recheckQuietLinks({ quietMs: 0, deadlineMs: 300 }) })).toEqual([])
      expect(seen).toEqual({ pcbox: 'dropped', devbox: 'silent' })
      // Still in the log, at info: the probe's line for each host.
      const told = info.mock.calls.filter(([m]) => m === 'DaemonConnection: no answer to a liveness probe').map(([, meta]) => (meta as { host: string }).host)
      expect(new Set(told)).toEqual(new Set(['pcbox', 'devbox']))
    } finally {
      for (const h of ['pcbox', 'devbox', '__local__']) setPooledConnectionForTest(h, null)
      for (const l of [net, ssh, local]) await l.done()
    }
  }, 20_000)

  it('a link that answered since the last signal and then goes silent is still a warn', async () => {
    const { conn, proxy, done } = await linked()
    try {
      await wireQuiet(conn)
      await blackhole(conn, proxy)
      expect(await warnsNaming(['devbox'], () => conn.recheckQuiet({ quietMs: 0, deadlineMs: 300 })))
        .toEqual(['devbox: DaemonConnection: no answer to a liveness probe'])
    } finally { await done() }
  }, 20_000)
})

// The "Host link keeps dropping" alarm counts only losses nobody planned (link-lost-metric.ts).
// 2026-12-02: of clouddev's 27 counted losses, 7 were swaps of its daemon (most started by newdev,
// its SSH name) and 9 the Mac's sleeps and network losses.
describe('which link losses the alarm counts', () => {
  const lostFor = (host: string) => snapshot().series.find((x) => x.name === LINK_LOST_METRIC && x.labels?.host === host)?.count ?? 0
  afterEach(() => { resetMetrics(); resetDaemonUpdateClaims() })

  it('a host network link closed for silence with nothing planned counts once', async () => {
    const { conn, proxy, done } = await linked('lossbox', true)
    try {
      await wireQuiet(conn)
      await blackhole(conn, proxy)
      expect(await conn.recheckQuiet({ quietMs: 0, deadlineMs: 300 })).toBe('dropped')
      expect(lostFor('lossbox')).toBe(1)
    } finally { await done() }
  }, 20_000)

  // A claim covers the whole update try, its upload too: a link cut during the upload is a real
  // fault, and a refused try swaps nothing. So the loss waits for the link to come back.
  for (const swapped of [true, false]) {
    it(swapped
      ? 'a link lost while another name of its daemon updates it, back on a new daemon process, was the swap: not counted'
      : 'a link lost while another name of its daemon updates it, back on the same daemon process, counts once it is back', async () => {
      const net = await linked('lossbox-net', true)
      const ssh = await linked('lossbox-ssh')
      setPooledConnectionForTest('lossbox-net', net.conn)
      setPooledConnectionForTest('lossbox-ssh', ssh.conn)
      try {
        await wireQuiet(net.conn)
        // The SSH name claims the update of the one daemon both reach, then the link is lost.
        const claim = await claimDaemonUpdate('lossbox-ssh', async () => ['lossbox-ssh', 'lossbox-net'])
        expect('heldBy' in claim).toBe(false)
        const info = vi.spyOn(log.session, 'info')
        await blackhole(net.conn, net.proxy)
        expect(await net.conn.recheckQuiet({ quietMs: 0, deadlineMs: 300 })).toBe('dropped')
        expect(lostFor('lossbox-net')).toBe(0)
        const lost = info.mock.calls.find(([m, meta]) => m === 'DaemonConnection: connection lost, scheduling reconnect' && (meta as { host?: string })?.host === 'lossbox-net')?.[1]
        expect(lost).toMatchObject({ notCounted: 'held-for-update', updatedBy: 'lossbox-ssh' })
        if (swapped) daemon.newProcess()
        net.proxy.setMode('pass')
        await net.conn.connectDirect(`ws://127.0.0.1:${net.proxy.port}`)
        const judged = info.mock.calls.find(([m]) => m === 'DaemonConnection: a link loss during a daemon update, judged on reconnect')?.[1]
        expect(judged).toMatchObject({ host: 'lossbox-net', updatedBy: 'lossbox-ssh', replaced: swapped })
        expect(lostFor('lossbox-net')).toBe(swapped ? 0 : 1)
      } finally {
        for (const h of ['lossbox-net', 'lossbox-ssh']) setPooledConnectionForTest(h, null)
        await net.done(); await ssh.done()
      }
    }, 30_000)
  }

  // 2026-12-05 05:12Z: the name's last try was told an earlier try's runner was still at work on the
  // host, and released its claim; that runner switched builds a moment later.
  for (const swapped of [true, false]) {
    it(swapped
      ? 'a link lost just after its name met an update runner at work on the host, back on a new daemon process, was that swap: not counted'
      : 'a link lost just after its name met an update runner at work on the host, back on the same daemon process, counts once it is back', async () => {
      const net = await linked('lossbox-run', true)
      setPooledConnectionForTest('lossbox-run', net.conn)
      try {
        await wireQuiet(net.conn)
        noteUpdateRunnerAtWork('lossbox-run')
        const info = vi.spyOn(log.session, 'info')
        await blackhole(net.conn, net.proxy)
        expect(await net.conn.recheckQuiet({ quietMs: 0, deadlineMs: 300 })).toBe('dropped')
        expect(lostFor('lossbox-run')).toBe(0)
        const lost = info.mock.calls.find(([m, meta]) => m === 'DaemonConnection: connection lost, scheduling reconnect' && (meta as { host?: string })?.host === 'lossbox-run')?.[1]
        expect(lost).toMatchObject({ notCounted: 'held-for-update', updatedBy: 'lossbox-run' })
        if (swapped) daemon.newProcess()
        net.proxy.setMode('pass')
        await net.conn.connectDirect(`ws://127.0.0.1:${net.proxy.port}`)
        expect(lostFor('lossbox-run')).toBe(swapped ? 0 : 1)
        // The swap seen spends the note: a later restart of the new daemon counts.
        expect(daemonUpdateUnderWay(['lossbox-run'])).toBe(swapped ? null : 'lossbox-run')
      } finally {
        setPooledConnectionForTest('lossbox-run', null)
        await net.done()
      }
    }, 30_000)
  }

  it('a claim of a name on another daemon holds nothing: the loss counts at once', async () => {
    const net = await linked('lossbox-own', true)
    setPooledConnectionForTest('lossbox-own', net.conn)
    try {
      await wireQuiet(net.conn)
      const claim = await claimDaemonUpdate('lossbox-far', async () => ['lossbox-far'])
      expect('heldBy' in claim).toBe(false)
      await blackhole(net.conn, net.proxy)
      expect(await net.conn.recheckQuiet({ quietMs: 0, deadlineMs: 300 })).toBe('dropped')
      expect(lostFor('lossbox-own')).toBe(1)
    } finally {
      setPooledConnectionForTest('lossbox-own', null)
      await net.done()
    }
  }, 20_000)

  it('a link that had not answered since this Mac woke, closed by the recheck, is not counted', async () => {
    const net = await linked('lossbox-wake', true)
    const local = await linked('__local__')
    setPooledConnectionForTest('lossbox-wake', net.conn)
    setPooledConnectionForTest('__local__', local.conn)
    try {
      await wireQuiet(net.conn)
      await blackhole(net.conn, net.proxy)
      const info = vi.spyOn(log.session, 'info')
      noteHostSignal(Date.now())
      expect(await recheckQuietLinks({ quietMs: 0, deadlineMs: 300 })).toMatchObject({ 'lossbox-wake': 'dropped' })
      expect(lostFor('lossbox-wake')).toBe(0)
      const lost = info.mock.calls.find(([m, meta]) => m === 'DaemonConnection: connection lost, scheduling reconnect' && (meta as { host?: string })?.host === 'lossbox-wake')?.[1]
      expect(lost).toMatchObject({ notCounted: 'after-signal' })
    } finally {
      for (const h of ['lossbox-wake', '__local__']) setPooledConnectionForTest(h, null)
      await net.done(); await local.done()
    }
  }, 20_000)
})
