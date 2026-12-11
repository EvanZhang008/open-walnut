/**
 * What a reconnecting host says after this machine sleeps, or when its server only answered late.
 *
 * 2026-12-11, a Mac on a shuttle's Wi-Fi: the session page said "Reconnecting to New big clouddev /
 * Last attempt: The Walnut server on New big clouddev did not start" while that server ran all day.
 * Two causes, each a class:
 *  1. A dial through walnut-net that reached the machine but heard nothing back in time ("WebSocket
 *     connection timeout", walnut-net still linked) was filed as kind 'daemon', whose headline is
 *     "did not start". It says what is known now: it did not answer in time (kind 'timeout').
 *  2. A dial begun before a sleep (or in a dark wake) failed on waking; after the real wake that
 *     failure was shown as the last attempt. It now reads "This Mac just woke and is reconnecting".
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

const ID = 'd9aa9fe1e6e9e6b84289141d2bbf227ad5940060cf60a64e2e96ab43cb9703bf'
const label = 'New big clouddev'
const classifyNet = (m: string) => classifyHostConnectError(m, '', ['clouddev'], { net: true, label })

afterEach(() => { resetHostSignalForTest(); net.status = null })

describe('a host network dial that reached the machine but heard nothing back in time', () => {
  it('is a timeout ("did not answer in time"), never "did not start"', async () => {
    for (const socketWords of ['WebSocket connection timeout', 'Opening handshake has timed out', 'connect ETIMEDOUT 127.0.0.1:50077']) {
      const err = await explainNetDialFailure(new Error(socketWords), ID, 'clouddev', async () => true)
      expect(err.message).toBe('Host network: clouddev is reachable, but its Walnut server did not answer in time')
      const c = classifyNet(err.message)
      expect(c.kind).toBe('timeout')
      expect(hostFailureHeadline(c.kind, label)).toBe('Connecting to New big clouddev timed out')
      expect(c.hint).toContain('sent nothing back in time')
      expect(c.hint).not.toMatch(/did not start|is Walnut running/)
    }
  })

  it('the socket opened but no hello came back in time: a timeout too', () => {
    expect(classifyNet('Host network: the Walnut server on clouddev did not answer in time').kind).toBe('timeout')
  })

  it('a reset with the machine reached is still the server not listening there (the one "not running" case)', async () => {
    const reset = new Error('WebSocket connection failed: ECONNRESET (host=clouddev, url=ws://127.0.0.1:50077)')
    const err = await explainNetDialFailure(reset, ID, 'clouddev', async () => true)
    expect(classifyNet(err.message).kind).toBe('daemon')
  })
})

describe('netPeerConnection: which connection walnut-net holds to the machine', () => {
  const peers = (link?: Record<string, unknown>) => ({ node: { peers: [{ id: ID, ...(link ? { link } : {}) }] } })
  it('its id; none when it holds no live link; undefined when it cannot say', async () => {
    net.status = peers({ path: 'relay', conn: 41487617840 })
    expect(await netPeerConnection(ID)).toBe(41487617840)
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
  // 17:41:01Z a dial began in a dark wake; 17:45:20Z the real wake; 17:45:21Z that dial failed.
  const darkWakeDial = Date.parse('2026-12-11T17:41:08.953Z')
  const realWake = Date.parse('2026-12-11T17:45:20.646Z')
  const failedAt = Date.parse('2026-12-11T17:45:21.274Z')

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
    host: 'clouddev', connected: false, phase: 'reconnecting', phaseElapsedMs: 0, connectElapsedMs: 0,
    lastError: 'clouddev is not online on the host network: this machine could not reach it', lastKind: 'unreachable',
    reconnectSince: realWake - 60_000, ...extra,
  })

  it('reads "This Mac just woke and is reconnecting" on every surface, with no kind (no banner, no toast)', () => {
    const s = buildHostStatus('clouddev', devbox, reconnecting({ lastWokeAt: realWake }), undefined, failedAt)
    expect(s.lastWoke).toBe('This Mac just woke and is reconnecting')
    expect(s.lastKind).toBeUndefined()
    const p = hostProblemOf(s as HostStatusInput)
    expect(p).toMatchObject({ type: 'reconnecting', woke: true, headline: 'This Mac just woke and is reconnecting' })
    expect(p && 'kind' in p ? p.kind : undefined).toBeUndefined()
    expect(lastAttemptLine(p as { headline?: string; woke?: true })).toBe('This Mac just woke and is reconnecting')
  })

  it('a failure after the wake keeps its own words, after "Last attempt:"', () => {
    const s = buildHostStatus('clouddev', devbox, reconnecting({}), undefined, failedAt)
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
