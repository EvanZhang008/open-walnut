/**
 * DaemonConnection.pushHostSlice sends a host's copy as what changed ('host-slice-delta-v1',
 * host-slice-delta-core.ts) once the daemon took one, and the whole copy when the daemon cannot
 * make it (2026-12-09, the network drill: whole copies of about 0.9 MB for every new session were
 * half of what a busy Walnut sent its host). The daemon here is a fake `send` that keeps the copy
 * and makes the next one from a delta as the real daemon does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import zlib from 'node:zlib'
import { randomBytes } from 'node:crypto'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants())

const slices = vi.hoisted(() => ({ next: null as null | (() => Record<string, unknown>) }))
vi.mock('../../src/core/host-slice.js', () => ({
  ensureHostSliceSync: () => {},
  hostSliceJson: (slice: unknown) => JSON.stringify(slice),
  buildHostSlice: async () => slices.next!(),
  // The push round's build: every one here is a copy the test made (a changed one or not).
  buildChangedHostSlice: async () => slices.next!(),
}))
vi.mock('../../src/core/hosts/same-daemon-record.js', () => ({
  recordedSameDaemon: async () => [], rememberSameDaemon: async () => {}, forgetSameDaemon: async () => {},
  targetIdentityOf: async () => null, configuredIdentityOf: async () => null,
}))
vi.mock('../../src/core/offline-handover.js', () => ({ runOfflineHandover: async () => {} }))

import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { applyHostSliceDelta, sliceBodyHash, type SliceShape } from '../../src/providers/host-slice-delta-core.js'
import { HOST_SLICE_UPLOAD_BYTES_PER_SEC } from '../../src/providers/host-slice-pace.js'

/** A copy as buildHostSlice writes it (its hash its body's), with 200 tasks, one of them `edited`. */
function copyWith(edited: string, asOf: number): SliceShape {
  const body = {
    home: '/home', host: 'devbox',
    sessions: [{ sid: 'sid-a', taskId: 't-0' }],
    tasks: Array.from({ length: 200 }, (_, i) => ({ id: `t-${i}`, description: (i === 7 ? edited : `plan ${i} `).repeat(40) })),
    requests: [], boards: [{ taskId: 't-0', html: '<p>board</p>'.repeat(500) }], boardOf: {},
  }
  return { v: 1, ...body, hash: sliceBodyHash(JSON.stringify(body)), asOf } as SliceShape
}

interface FakeDaemon { held: SliceShape | null; sent: Array<Record<string, unknown>>; loseNextAnswer: boolean; loseNextWholeAnswer: boolean; refuseDeltas: string | null }

function connected(host: string, caps: string[]): { conn: DaemonConnection; d: FakeDaemon } {
  const conn = new DaemonConnection(host, { hostname: host })
  const c = conn as unknown as Record<string, unknown>
  c._capabilities = caps
  c._connected = true
  const d: FakeDaemon = { held: null, sent: [], loseNextAnswer: false, loseNextWholeAnswer: false, refuseDeltas: null }
  ;(conn as unknown as { send: unknown }).send = vi.fn(async (cmd: string, params: Record<string, unknown> = {}) => {
    if (cmd !== 'host.slice') return { ok: true }
    d.sent.push(params)
    const gunzip = (b64: unknown) => JSON.parse(zlib.gunzipSync(Buffer.from(String(b64), 'base64')).toString('utf8'))
    let answer: Record<string, unknown>
    if ((params.delta !== undefined || params.deltaGz !== undefined) && d.refuseDeltas) {
      answer = { ok: false, error: 'host.slice: refused', errorKind: d.refuseDeltas }
    } else if (params.delta !== undefined || params.deltaGz !== undefined) {
      const made = applyHostSliceDelta(d.held ?? undefined, params.deltaGz !== undefined ? gunzip(params.deltaGz) : params.delta)
      if ('refused' in made) answer = { ok: true, applied: false, why: made.refused }
      else { d.held = made.slice; answer = { ok: true, applied: true, changed: true } }
    } else if (params.slice !== undefined || params.sliceGz !== undefined) {
      d.held = (params.sliceGz !== undefined ? gunzip(params.sliceGz) : params.slice) as SliceShape
      answer = { ok: true, changed: true }
      if (d.loseNextWholeAnswer) { d.loseNextWholeAnswer = false; throw new Error('daemon command timeout: host.slice') }
    } else answer = { ok: true, have: d.held?.hash === params.hash }
    if (d.loseNextAnswer) { d.loseNextAnswer = false; throw new Error('daemon command timeout: host.slice') }
    return answer
  })
  return { conn, d }
}

/**
 * Until the push in flight ended: its gzip runs off the loop, so the fake clock alone never brings
 * it. No bound of its own (a megabyte's gzip on a loaded machine takes many turns): a push that
 * never ends fails on the test's timeout.
 */
async function settle(conn: DaemonConnection): Promise<void> {
  const inFlight = () => (conn as unknown as { hostSlicePushInFlight: boolean }).hostSlicePushInFlight
  while (inFlight()) await new Promise((r) => setImmediate(r))
}

/** Push `copy` and let it go, past the size pace of the copy before it (and any retry that was due). */
async function push(conn: DaemonConnection, copy: SliceShape): Promise<void> {
  slices.next = () => copy
  await vi.advanceTimersByTimeAsync(200_000)
  await settle(conn)
  conn.pushHostSlice()
  await settle(conn)
}

const kinds = (d: FakeDaemon) => d.sent.map((p) => (p.delta !== undefined || p.deltaGz !== undefined ? 'delta' : p.slice !== undefined || p.sliceGz !== undefined ? 'whole' : 'probe'))
const CAPS = ['offline-host-v1', 'host-slice-gz-v1', 'host-slice-delta-v1']

describe('a host copy after the first', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }) })
  afterEach(() => { vi.useRealTimers() })

  it('goes as what changed, a small part of the whole, and the daemon holds exactly the new copy', async () => {
    const { conn, d } = connected('devbox', CAPS)
    await push(conn, copyWith('first ', 1))
    const second = copyWith('second ', 2)
    await push(conn, second)
    expect(kinds(d)).toEqual(['whole', 'delta'])
    expect(String(d.sent[1].deltaGz).length).toBeLessThan(String(d.sent[0].sliceGz).length / 5)
    expect(d.held).toEqual(second)
    // Paced as the whole copy it stands for, not by its own few bytes: the next change is built no
    // sooner than after a whole copy (2026-12-10: paced by the delta, copies were built 2.7 times as often).
    const paced = (conn as unknown as { hostSliceSentBytes: number }).hostSliceSentBytes
    expect(paced).toBeGreaterThan(String(d.sent[1].deltaGz).length * 5)
    // The three copies are nearly the same size, so the delta counts about as the first whole one did.
    expect(paced).toBeGreaterThanOrEqual(Math.floor(String(d.sent[0].sliceGz).length * 0.9))
    // The next change (no new session) waits that pace, then goes.
    slices.next = () => copyWith('third ', 3)
    conn.pushHostSlice()
    await settle(conn)
    expect(kinds(d), 'held back by the pace').toEqual(['whole', 'delta'])
    await vi.advanceTimersByTimeAsync(Math.ceil((paced / HOST_SLICE_UPLOAD_BYTES_PER_SEC) * 1000) + 50)
    await settle(conn)
    expect(kinds(d)).toEqual(['whole', 'delta', 'delta'])
  })

  it('after a restart whose probe found the copy held, paces a delta at its own gzip ratio, not the copy\'s plain size', async () => {
    const { conn, d } = connected('devbox', [...CAPS, 'host-slice-probe-v1'])
    const first = copyWith('first ', 1)
    d.held = first
    await push(conn, first)
    expect(kinds(d)).toEqual(['probe'])
    await push(conn, copyWith('second ', 2))
    expect(kinds(d)).toEqual(['probe', 'delta'])
    const paced = (conn as unknown as { hostSliceSentBytes: number }).hostSliceSentBytes
    const wholeChars = JSON.stringify(copyWith('second ', 2)).length
    expect(paced).toBeGreaterThan(String(d.sent[1].deltaGz).length * 5)
    // A small delta gzips worse than its whole copy, but well under its plain size (the ratio of 1 it was).
    expect(paced, 'counted in gzip bytes, as a whole copy would be').toBeLessThan(wholeChars * 0.75)
  })

  it('goes whole, in the same push, when the daemon holds another copy', async () => {
    const { conn, d } = connected('devbox', CAPS)
    await push(conn, copyWith('first ', 1))
    d.held = copyWith('changed on the host ', 9)
    const next = copyWith('second ', 2)
    await push(conn, next)
    expect(kinds(d)).toEqual(['whole', 'delta', 'whole'])
    expect(d.held).toEqual(next)
  })

  it('whose answer was lost is the base the next delta tries: no whole copy for a lost answer', async () => {
    const { conn, d } = connected('devbox', CAPS)
    await push(conn, copyWith('first ', 1))
    d.loseNextAnswer = true
    await push(conn, copyWith('second ', 2))
    expect(kinds(d)).toEqual(['whole', 'delta'])
    // The daemon took the lost one: the next delta against the old copy is refused, then the one against it goes.
    const third = copyWith('third ', 3)
    await push(conn, third)
    expect(kinds(d)).toEqual(['whole', 'delta', 'delta', 'delta'])
    expect(d.held).toEqual(third)
  })

  it('after a whole copy whose answer was lost, goes as a delta against that copy, not whole again', async () => {
    const { conn, d } = connected('devbox', CAPS)
    await push(conn, copyWith('first ', 1))
    // The daemon holds another copy, so the next one goes whole; that whole copy's answer is lost.
    d.held = copyWith('changed on the host ', 9)
    d.loseNextWholeAnswer = true
    await push(conn, copyWith('second ', 2))
    expect(kinds(d)).toEqual(['whole', 'delta', 'whole'])
    const third = copyWith('third ', 3)
    await push(conn, third)
    // Against the first copy (refused: not held), then against the lost one (taken).
    expect(kinds(d)).toEqual(['whole', 'delta', 'whole', 'delta', 'delta'])
    expect(d.held).toEqual(third)
  })

  it('goes bound when small, and unbound on its own bulk socket when big, as the whole copy does', async () => {
    const { conn, d } = connected('devbox', CAPS)
    const c = conn as unknown as Record<string, unknown>
    c.sliceRidesOwnBulk = () => true
    c.configureLeaderOnce = async () => true
    // 3000 rows of text gzip cannot shrink much: a third of them changed is a delta of COPY_BULK_BYTES or more.
    const copyOf = (texts: string[], asOf: number): SliceShape => {
      const body = { home: '/home', host: 'devbox', sessions: [], tasks: texts.map((t, i) => ({ id: `t-${i}`, description: t })), requests: [], boards: [], boardOf: {} }
      return { v: 1, ...body, hash: sliceBodyHash(JSON.stringify(body)), asOf } as SliceShape
    }
    const rows = Array.from({ length: 3000 }, () => randomBytes(225).toString('base64'))
    await push(conn, copyOf(rows, 1))
    const small = rows.slice()
    small[5] = 'one edit'
    await push(conn, copyOf(small, 2))
    const big = small.map((t, i) => (i % 3 === 0 ? randomBytes(225).toString('base64') : t))
    await push(conn, copyOf(big, 3))
    expect(kinds(d)).toEqual(['whole', 'delta', 'delta'])
    expect(String(d.sent[2].deltaGz).length).toBeGreaterThanOrEqual(DaemonConnection.COPY_BULK_BYTES)
    expect(d.sent.map((p) => p.bind)).toEqual([false, undefined, false])
    expect(d.held).toEqual(copyOf(big, 3))
  }, 30_000)

  it('sends no whole copy after a delta refused because its Walnut moved; after any other refusal it does', async () => {
    for (const [errorKind, after] of [['walnut_home_busy', []], ['walnut_home_taken', []], ['not_owner', ['whole']]] as const) {
      const { conn, d } = connected('devbox', CAPS)
      await push(conn, copyWith('first ', 1))
      d.refuseDeltas = errorKind
      await push(conn, copyWith('second ', 2))
      expect(kinds(d), errorKind).toEqual(['whole', 'delta', ...after])
    }
  })

  it('goes whole on a daemon without host-slice-delta-v1, and on this machine\'s own daemon', async () => {
    for (const [host, caps] of [['devbox', ['offline-host-v1', 'host-slice-gz-v1']], ['__local__', CAPS]] as const) {
      const { conn, d } = connected(host, [...caps])
      await push(conn, copyWith('first ', 1))
      await push(conn, copyWith('second ', 2))
      expect(kinds(d)).toEqual(['whole', 'whole'])
    }
  })
})
