/**
 * What a reconnecting host says after this machine sleeps, or when its server only answered late.
 *
 * On a slow or interrupted network the session page must not say "Reconnecting to Garden box-one /
 * Last attempt: The Walnut server on Garden box-one did not start" while that server is running.
 * Two cases, each a class:
 *  1. A dial through walnut-net that reached the machine but heard nothing back in time ("WebSocket
 *     connection timeout", walnut-net still linked) is not kind 'daemon', whose headline is
 *     "did not start". It says what is known: it did not answer in time (kind 'timeout').
 *  2. A dial begun before a sleep (or in a dark wake) can fail on waking; after the real wake that
 *     failure is not the last attempt. It reads "This Mac just woke and is reconnecting".
 *
 * Every surface draws that line through lastAttemptLine (host-problem.ts): the guard at the end
 * fails for a surface that writes "Last attempt:" itself.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
vi.hoisted(() => { process.env.WALNUT_LEADER_PLATFORM = 'darwin' })

const net = vi.hoisted(() => ({ status: null as unknown }))
vi.mock('../../../src/core/hosts/link.js', () => ({
  link: async () => ({ send: async () => net.status }),
}))

import { explainNetDialFailure, netPeerConnection } from '../../../src/core/hosts/net-link.js'
import { classifyHostConnectError } from '../../../src/core/sessions/host-connect-hint.js'
import { hostFailureHeadline, hostProblemOf, lastAttemptLine, type HostStatusInput } from '../../../src/core/hosts/host-problem.js'
import { buildHostStatus, type HostDef } from '../../../src/core/hosts/host-status.js'
import { noteHostSignal, resetHostSignalForTest, WAKE_GRACE_MS, wokeSinceAttempt } from '../../../src/providers/daemon-reconnect-cause.js'
import type { DaemonConnectState } from '../../../src/providers/daemon-connection.js'

const ID = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
const label = 'Garden box-one'
const classifyNet = (m: string) => classifyHostConnectError(m, '', ['box-one'], { net: true, label })

afterEach(() => { resetHostSignalForTest(); net.status = null })

describe('a host network dial that reached the machine but heard nothing back in time', () => {
  it('is a timeout ("did not answer in time"), never "did not start"', async () => {
    for (const socketWords of ['WebSocket connection timeout', 'Opening handshake has timed out', 'connect ETIMEDOUT 127.0.0.1:50077']) {
      const err = await explainNetDialFailure(new Error(socketWords), ID, 'box-one', async () => true)
      expect(err.message).toBe('Host network: box-one is reachable, but its Walnut server did not answer in time')
      const c = classifyNet(err.message)
      expect(c.kind).toBe('timeout')
      expect(hostFailureHeadline(c.kind, label)).toBe('Connecting to Garden box-one timed out')
      expect(c.hint).toContain('sent nothing back in time')
      expect(c.hint).not.toMatch(/did not start|is Walnut running/)
    }
  })

  it('the socket opened but no hello came back in time: a timeout too', () => {
    expect(classifyNet('Host network: the Walnut server on box-one did not answer in time').kind).toBe('timeout')
  })

  it('a reset with the machine reached is still the server not listening there (the one "not running" case)', async () => {
    const reset = new Error('WebSocket connection failed: ECONNRESET (host=box-one, url=ws://127.0.0.1:50077)')
    const err = await explainNetDialFailure(reset, ID, 'box-one', async () => true)
    expect(classifyNet(err.message).kind).toBe('daemon')
  })
})

describe('netPeerConnection: which connection walnut-net holds to the machine', () => {
  const peers = (link?: Record<string, unknown>) => ({ node: { peers: [{ id: ID, ...(link ? { link } : {}) }] } })
  it('its id; none when it holds no live link; undefined when it cannot say', async () => {
    net.status = peers({ path: 'relay', conn: 40000000001 })
    expect(await netPeerConnection(ID)).toBe(40000000001)
    net.status = peers({ path: 'none', conn: 3 })
    expect(await netPeerConnection(ID)).toBeNull()
    net.status = peers()
    expect(await netPeerConnection(ID)).toBeNull()
    net.status = peers({ path: 'relay' }) // an older walnut-net with no connection id
    expect(await netPeerConnection(ID)).toBeUndefined()
    net.status = { node: null }
    expect(await netPeerConnection(ID)).toBeUndefined()
  })
})

describe('a failure of a dial begun before this machine woke', () => {
  // A dial begins in a dark wake; the real wake follows minutes later; that dial fails just after it.
  const darkWakeDial = Date.parse('2026-01-01T12:00:00.000Z')
  const realWake = Date.parse('2026-01-01T12:04:00.000Z')
  const failedAt = Date.parse('2026-01-01T12:04:01.000Z')

  it('is told apart by when its dial began, not when it failed; a network change is no wake', () => {
    noteHostSignal(realWake, 'network')
    expect(wokeSinceAttempt({ at: failedAt, attemptStartedAt: darkWakeDial }, failedAt)).toBeNull()
    noteHostSignal(realWake, 'wake')
    expect(wokeSinceAttempt({ at: failedAt, attemptStartedAt: darkWakeDial }, failedAt)).toBe(realWake)
    // A dial begun after the wake that failed says something true about now.
    expect(wokeSinceAttempt({ at: failedAt + 9_000, attemptStartedAt: failedAt + 600 }, failedAt + 9_000)).toBeNull()
    // "Just woke" holds only within WAKE_GRACE_MS of the wake; past it the failure is the last attempt again.
    expect(wokeSinceAttempt({ at: failedAt, attemptStartedAt: darkWakeDial }, realWake + WAKE_GRACE_MS - 1)).toBe(realWake)
    expect(wokeSinceAttempt({ at: failedAt, attemptStartedAt: darkWakeDial }, realWake + WAKE_GRACE_MS)).toBeNull()
  })

  const devbox: HostDef = { hostname: '127.0.0.1', label, transport: 'net' }
  const reconnecting = (extra: Partial<DaemonConnectState>): DaemonConnectState => ({
    host: 'box-one', connected: false, phase: 'reconnecting', phaseElapsedMs: 0, connectElapsedMs: 0,
    lastError: 'box-one is not online on the host network: this machine could not reach it', lastKind: 'unreachable',
    reconnectSince: realWake - 60_000, ...extra,
  })

  it('reads "This Mac just woke and is reconnecting" on every surface, with no kind (no banner, no toast)', () => {
    const s = buildHostStatus('box-one', devbox, reconnecting({ lastWokeAt: realWake }), undefined, failedAt)
    expect(s.lastWoke).toBe('This Mac just woke and is reconnecting')
    expect(s.lastKind).toBeUndefined()
    const p = hostProblemOf(s as HostStatusInput)
    expect(p).toMatchObject({ type: 'reconnecting', woke: true, headline: 'This Mac just woke and is reconnecting' })
    expect(p && 'kind' in p ? p.kind : undefined).toBeUndefined()
    expect(lastAttemptLine(p as { headline?: string; woke?: true })).toBe('This Mac just woke and is reconnecting')
  })

  it('a failure after the wake keeps its own words, after "Last attempt:"', () => {
    const s = buildHostStatus('box-one', devbox, reconnecting({}), undefined, failedAt)
    expect(s.lastWoke).toBeUndefined()
    const p = hostProblemOf(s as HostStatusInput)
    expect(p).toMatchObject({ type: 'reconnecting', kind: 'unreachable' })
    expect(lastAttemptLine(p as { headline?: string })).toBe(`Last attempt: ${hostFailureHeadline('unreachable', label)}`)
  })
})

describe('every surface draws the reconnect line through lastAttemptLine', () => {
  const WEB = path.resolve(__dirname, '../../../web/src')
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return files(p)
    return /\.(tsx?|jsx?)$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : []
  })

  it('no web file writes "Last attempt:" in its own markup (a sleep-time failure would read as an attempt there)', () => {
    const offenders = files(WEB).filter((f) => fs.readFileSync(f, 'utf8').split('\n')
      .some((line) => /Last attempt:/.test(line) && !/^\s*(\*|\/\/|\/\*)/.test(line)))
      .map((f) => path.relative(WEB, f))
    expect(offenders).toEqual([])
  })
})
