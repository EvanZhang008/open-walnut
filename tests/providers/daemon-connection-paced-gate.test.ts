/**
 * What DaemonConnection writes onto the bulk channel's own paced connection, and when
 * (src/providers/paced-send-gate.ts). 2026-11-25: a host's daemon closes a client it heard no whole
 * frame from for 120 to 135 s; the Mac's bulk channel to one dev host went up at 13.7 KB/s, the
 * whole notes manifest (about 1.7 MB, one frame) took longer than that, so the host cut the
 * channel every two minutes, all day, and every relay answer queued behind it was lost. Pins, each
 * on a real paced forward to a mock daemon:
 *   - P1: to a daemon without chunks, a frame that alone takes longer than UPLOAD_FRAME_MAX_SECS
 *     at the pace is refused at once, never written, and the channel and the next small upload are fine;
 *   - P2: a burst of background uploads all arrive in order, and what is written but not yet up
 *     never passes a few seconds of the pace plus one frame;
 *   - P3: a relay answer sent while uploads wait reaches the host before the ones still waiting,
 *     with its real result;
 *   - P4: a relay answer that cannot arrive in time at the pace is answered at once with a small
 *     error (tooSlow), to the host and to the caller;
 *   - P15: but a tool catalog that cannot arrive in time goes up all the same, never behind another:
 *     the host keeps it for its next sessions (2026-12-24: refused each time for an hour, it never
 *     reached the host, and sessions there began with no Walnut tools);
 *   - P5: with no pace nothing is gated, a big frame goes as before;
 *   - P6: a manifest goes with its lists gzipped to a daemon that reads them (and plain to one
 *     that does not);
 *   - P7: the class guard: no socket write that can reach the bulk socket exists outside
 *     sendOnce, after the gate (a source scan, with a sample that proves it catches a miss);
 *   - P8: the bulk socket closing while uploads wait fails them at once as "no link", unsent;
 *   - P11: a relay answer sent while a big upload is going up reaches the host before it, with its
 *     real result: the upload goes as chunks (frame-chunks-v1, paced-chunk-send.ts) and the answer
 *     goes between two (2026-12-10 19:57Z: a 1.15 MB picture manifest in one frame took 54 s, and
 *     the tool lists of two new sessions behind it were answered with an error);
 *   - P12: to a daemon without chunks the upload goes in one frame, as before, and an answer that
 *     cannot get past it in time is still answered at once with the small error;
 *   - P13: a manifest too slow for one frame at the pace (about 3 MB at 21 KB/s) goes in chunks and
 *     is delivered, never refused as too slow alone;
 *   - P14: a chunked upload's clock starts with its first chunk: one that cannot start fails alone
 *     at the gate (PacedGateWaitError), and the bulk channel and its uploads are not cut;
 *   - P16: a big answer goes in chunks, so a tool list asked for while it goes up arrives first, and
 *     the big one whole after it (2026-12-24: one 1.1 MB answer held a dev host's link for 80 s and
 *     every tool list behind it was late); P17: a second big one is judged behind the first, and one
 *     beside a chunked upload goes ahead of it;
 *   - P18: a big answer made late by what passed between its chunks is stopped and its caller told,
 *     a tool catalog never is; P19: one cut halfway by a drop comes whole when the host asks again.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { _setBulkForwardForTesting } from '../../src/providers/stream-lane.js'
import { pacedForward } from '../../src/providers/paced-forward.js'
import { linkFailureKind } from '../../src/providers/link-failure.js'
import { AHEAD_MAX_SECS, FRAME_ALONE_MAX_SECS, PacedFrameTooSlowError, PacedGateWaitError } from '../../src/providers/paced-send-gate.js'
import { UPLOAD_FRAME_MAX_SECS } from '../../src/providers/ssh-upload-budget.js'
import { REPLICA_SYNC_GZ_CAPABILITY } from '../../src/providers/replica-sync-gz.js'
import { FRAME_CHUNKS_CAPABILITY } from '../../src/providers/frame-chunks.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { proxyForward } from '../helpers/proxy-forward.js'
import { waitFor } from '../helpers/poll-wait.js'

const TARGET = { hostname: '127.0.0.1', user: undefined, port: undefined }
type Statics = { BULK_REDIAL_DELAY_MS: number }
const statics = DaemonConnection as unknown as Statics
/** The connection's private parts the tests read. */
interface Inner {
  bulkQueuedUp(): number
  pacedGate: { waiting: number }
  chunkTurns: { bytesLeft: number }
  answerTurns: { bytesLeft: number }
  bulkWs: { send: (m: unknown, ...rest: unknown[]) => void }
  sendGatewayResult(reply: Record<string, unknown>, relayId: number, kept?: { reply: Promise<Record<string, unknown>> }, about?: { answerBy?: number; instanceId?: string }): Promise<boolean>
}

const KB = 1024
/**
 * The host copy and the walnut skills (each several hundred KB, pushed on connect) ride the bulk
 * channel too; a daemon without these never gets them, so only the test's own frames use the paced link.
 */
const QUIET_LINK = ['offline-host-v1', 'skill-sync-v2']
const part = (offset: number, bytes: number) => ({ path: '/tmp/x', offset, data: 'A'.repeat(bytes) })

describe('DaemonConnection: the paced own bulk connection admits frames by the pace', () => {
  let daemon: MockDaemon
  let conn: DaemonConnection
  let forwards: Array<Awaited<ReturnType<typeof proxyForward>>>
  let savedRedial: number

  const inner = () => conn as unknown as Inner

  beforeEach(async () => {
    savedRedial = statics.BULK_REDIAL_DELAY_MS
    statics.BULK_REDIAL_DELAY_MS = 300
    daemon = await createMockDaemon()
    daemon.omitCapabilities(QUIET_LINK)
    for (const cmd of ['fs.writePart', 'gateway-result', 'replica.sync', 'attachments.sync']) daemon.answerWith(cmd, { ok: true })
    forwards = []
  })

  afterEach(async () => {
    statics.BULK_REDIAL_DELAY_MS = savedRedial
    _setBulkForwardForTesting(null)
    try { conn.disconnect() } catch { /* best effort */ }
    for (const f of forwards) f.stop()
    await daemon.stop()
  })

  async function connectWithForward(pace?: { bytesPerSec: number; burstBytes: number }): Promise<void> {
    _setBulkForwardForTesting(async () => {
      const f = await proxyForward(daemon.port)
      forwards.push(f)
      return pace ? pacedForward(f, pace) : f
    })
    conn = new DaemonConnection('paced-gate-host', TARGET)
    await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)
    await waitFor(() => conn.bulkChannelActive, 5_000, 'bulk channel up')
  }

  /** A relay answer whose gzipped result stays over the 64 KB that sends it down the bulk channel. */
  const bigAnswer = (relayId: number, randomBytes = 72 * KB) =>
    ({ relayId, result: { blob: crypto.randomBytes(randomBytes).toString('base64') } })

  it('P1: a frame that alone takes longer than the host waits is refused at once; the channel goes on', async () => {
    // A daemon without chunks gets every frame whole (with chunks the frame would go chunk by chunk: P13).
    daemon.omitCapabilities([FRAME_CHUNKS_CAPABILITY, ...QUIET_LINK])
    const pace = 8 * KB
    await connectWithForward({ bytesPerSec: pace, burstBytes: 8 * KB })
    const bytes = 900 * KB
    expect(bytes / pace).toBeGreaterThan(UPLOAD_FRAME_MAX_SECS)
    daemon.clearCommandHistory()
    // Sent, it would take over a minute and a half at this pace, past the test's own time: the
    // refusal (its class, its words, nothing in the host's history) is what names the path.
    const err = await conn.send('fs.writePart', part(0, bytes)).then(() => null, (e: Error) => e)
    expect(err).toBeInstanceOf(PacedFrameTooSlowError)
    expect(err?.message).toMatch(/takes about \d+ s to go up/)
    expect(err?.message).toMatch(/Nothing was sent/)
    expect(daemon.getCommandHistoryFor('fs.writePart')).toEqual([])
    // Nothing was cut: the same forward, the bulk channel up, and a small upload goes on it.
    expect(forwards).toHaveLength(1)
    expect(conn.bulkChannelActive).toBe(true)
    await conn.send('fs.writePart', part(1, 1 * KB))
    const sent = daemon.getCommandHistoryFor('fs.writePart')
    expect(sent).toHaveLength(1)
    expect(sent[0].connIndex).toBe(1)
    expect(forwards).toHaveLength(1)
  }, 30_000)

  it('P2: a burst of uploads arrives in order, and what is ahead stays a few seconds of the pace', async () => {
    const pace = 64 * KB
    const frame = 32 * KB
    const count = 8
    // More than the ahead budget plus one frame, so the gate has to hold some back.
    expect(count * frame).toBeGreaterThan(AHEAD_MAX_SECS * pace + frame)
    await connectWithForward({ bytesPerSec: pace, burstBytes: 8 * KB })
    daemon.clearCommandHistory()
    let maxAhead = 0
    let sawWaiting = false
    const sampler = setInterval(() => {
      maxAhead = Math.max(maxAhead, inner().bulkQueuedUp())
      if (inner().pacedGate.waiting > 0) sawWaiting = true
    }, 50)
    try {
      const sends = Array.from({ length: count }, (_, i) => conn.send('fs.writePart', part(i, frame)))
      await Promise.all(sends)
    } finally { clearInterval(sampler) }
    const offsets = daemon.getCommandHistoryFor('fs.writePart').map((c) => c.payload.offset)
    expect(offsets).toEqual(Array.from({ length: count }, (_, i) => i))
    expect(sawWaiting).toBe(true)
    // The frame's JSON is a little over its data.
    expect(maxAhead).toBeLessThanOrEqual(AHEAD_MAX_SECS * pace + frame + 2 * KB)
    expect(maxAhead).toBeGreaterThan(0)
  }, 30_000)

  it('P3: a relay answer sent while uploads wait reaches the host before them, with its real result', async () => {
    const pace = 64 * KB
    const frame = 32 * KB
    const count = 8
    await connectWithForward({ bytesPerSec: pace, burstBytes: 8 * KB })
    daemon.clearCommandHistory()
    const sends = Array.from({ length: count }, (_, i) => conn.send('fs.writePart', part(i, frame)))
    await waitFor(() => inner().pacedGate.waiting >= 2, 5_000, 'uploads waiting in the gate')
    const sent = await inner().sendGatewayResult(bigAnswer(7), 7, { reply: Promise.resolve({}) }, { answerBy: Date.now() + 20_000 })
    await Promise.all(sends)
    expect(sent).toBe(true)
    // Ahead of the parts still waiting (the order below), not behind them all: that is the path.
    const history = daemon.getCommandHistory()
    const answerAt = history.findIndex((c) => c.cmd === 'gateway-result')
    expect(answerAt).toBeGreaterThanOrEqual(0)
    const lastPartAt = history.map((c) => c.cmd).lastIndexOf('fs.writePart')
    expect(answerAt).toBeLessThan(lastPartAt)
    const answer = history[answerAt]
    expect(answer.connIndex).toBe(1)
    // Its real result (gzipped or not), not the small error.
    expect(answer.payload.detail).toBeUndefined()
    expect(answer.payload.error).toBeUndefined()
    expect(answer.payload.resultGz !== undefined || answer.payload.result !== undefined).toBe(true)
    // Every upload still arrived, in order.
    expect(daemon.getCommandHistoryFor('fs.writePart').map((c) => c.payload.offset)).toEqual(Array.from({ length: count }, (_, i) => i))
  }, 30_000)

  it('P4: a relay answer that cannot arrive in time is answered at once with a small error', async () => {
    await connectWithForward({ bytesPerSec: 32 * KB, burstBytes: 8 * KB })
    daemon.clearCommandHistory()
    const kept = { reply: Promise.resolve({}) as Promise<Record<string, unknown>> }
    // About 100 KB at 32 KB/s needs 3 s or more; its caller waits 1.5 s. Judged before anything
    // goes: the one answer the host got is the small error, never the real result sent first.
    await inner().sendGatewayResult(bigAnswer(9, 80 * KB), 9, kept, { answerBy: Date.now() + 1_500 })
    const answers = daemon.getCommandHistoryFor('gateway-result')
    expect(answers).toHaveLength(1)
    expect(answers[0].payload).toMatchObject({ relayId: 9, errorCode: 'bad_request', detail: { tooSlow: true } })
    expect(answers[0].payload.resultGz).toBeUndefined()
    expect(answers[0].payload.result).toBeUndefined()
    const small = await kept.reply
    expect(small).toMatchObject({ relayId: 9, errorCode: 'bad_request', detail: { tooSlow: true } })
    expect(conn.bulkChannelActive).toBe(true)
    expect(forwards).toHaveLength(1)
  }, 30_000)

  it('P15: a tool catalog that would be late goes up for the host to keep, one at a time whatever its role; the asks beside it get the small error', async () => {
    await connectWithForward({ bytesPerSec: 32 * KB, burstBytes: 8 * KB })
    daemon.clearCommandHistory()
    const ops = [{ name: 'task_get', description: crypto.randomBytes(80 * KB).toString('base64') }]
    const catalog = (relayId: number, catalogHash: string) => ({ relayId, result: { ops, catalogHash, listingKey: '1111111111111111' } })
    const kept = { reply: Promise.resolve({}) as Promise<Record<string, unknown>> }
    // About 100 KB at 32 KB/s, for callers that wait 1.5 s: a second session of the same
    // role and one of another ask meanwhile.
    const first = inner().sendGatewayResult(catalog(21, 'aaaa'), 21, kept, { answerBy: Date.now() + 1_500 })
    await waitFor(() => inner().bulkQueuedUp() > 0, 5_000, 'the catalog going up')
    await inner().sendGatewayResult(catalog(22, 'aaaa'), 22, undefined, { answerBy: Date.now() + 1_500 })
    await inner().sendGatewayResult(catalog(24, 'bbbb'), 24, undefined, { answerBy: Date.now() + 1_500 })
    expect(await first).toBe(true)
    const answers = daemon.getCommandHistoryFor('gateway-result').map((a) => a.payload)
    const whole = answers.filter((a) => a.resultGz !== undefined || a.result !== undefined)
    expect(whole.map((a) => a.relayId)).toEqual([21])
    for (const id of [22, 24]) expect(answers.filter((a) => a.relayId === id)).toMatchObject([{ errorCode: 'bad_request', detail: { tooSlow: true } }])
    // A resend of the first ask is answered with the catalog too, never an error.
    expect(await kept.reply).toEqual({})
    // Once it is up, the next one may go.
    await inner().sendGatewayResult(catalog(23, 'bbbb'), 23, undefined, { answerBy: Date.now() + 1_500 })
    const last = daemon.getCommandHistoryFor('gateway-result').map((a) => a.payload).filter((a) => a.relayId === 23)
    expect(last).toHaveLength(1)
    expect(last[0].errorCode).toBeUndefined()
  }, 30_000)

  it('P9: the host asking again while an answer still goes up shares that answer: one frame, never a small error past it', async () => {
    await connectWithForward({ bytesPerSec: 32 * KB, burstBytes: 8 * KB })
    daemon.clearCommandHistory()
    const kept = { reply: Promise.resolve({}) as Promise<Record<string, unknown>> }
    const about = { answerBy: Date.now() + 20_000, instanceId: 'd-run-1' }
    const first = inner().sendGatewayResult(bigAnswer(11), 11, kept, about)
    // The second ask comes while the first frame is still going up at 32 KB/s.
    await waitFor(() => inner().bulkQueuedUp() > 0, 5_000, 'the first answer written and going up')
    const again = inner().sendGatewayResult(bigAnswer(11), 11, kept, about)
    expect(await Promise.all([first, again])).toEqual([true, true])
    const answers = daemon.getCommandHistoryFor('gateway-result')
    expect(answers).toHaveLength(1)
    expect(answers[0].payload.detail).toBeUndefined()
    expect(answers[0].payload.resultGz ?? answers[0].payload.result).toBeDefined()
    // Once it went, a new ask sends again (a lost link's resend must still reach the host).
    await inner().sendGatewayResult(bigAnswer(11), 11, kept, about)
    expect(daemon.getCommandHistoryFor('gateway-result')).toHaveLength(2)
  }, 30_000)

  it('P10: what is ahead counts bytes, not characters: a Chinese note is three bytes a character', async () => {
    await connectWithForward({ bytesPerSec: 256 * KB, burstBytes: 8 * KB })
    daemon.clearCommandHistory()
    const written = () => (conn as unknown as { bulkOwnWritten: number }).bulkOwnWritten
    const before = written()
    const chars = 120 * KB
    await conn.send('fs.writePart', { path: '/tmp/x', offset: 0, data: '\u4f60'.repeat(chars) })
    expect(written() - before).toBeGreaterThanOrEqual(3 * chars)
  }, 30_000)

  it('P5: with no pace nothing is gated; a big frame goes as before', async () => {
    await connectWithForward()
    daemon.clearCommandHistory()
    // Over what the paced rules would refuse at any pace of a few KB/s.
    await conn.send('fs.writePart', part(0, 900 * KB))
    await inner().sendGatewayResult(bigAnswer(5), 5, { reply: Promise.resolve({}) }, { answerBy: Date.now() + 1_000 })
    const sent = daemon.getCommandHistoryFor('fs.writePart')
    expect(sent).toHaveLength(1)
    expect(sent[0].connIndex).toBe(1)
    expect(String(sent[0].payload.data).length).toBe(900 * KB)
    const answers = daemon.getCommandHistoryFor('gateway-result')
    expect(answers).toHaveLength(1)
    expect(answers[0].payload.detail).toBeUndefined()
    expect(inner().pacedGate.waiting).toBe(0)
  }, 30_000)

  describe('P6: a manifest goes gzipped to a daemon that reads it', () => {
    const entries = Array.from({ length: 600 }, (_, i) => ({ path: `notes/topic-${i}/note-${crypto.randomBytes(4).toString('hex')}.md`, title: `Note number ${i}`, mtime: 1_700_000_000_000 + i }))
    const manifest = { home: '/h', kind: 'notes', entries }

    /** What the bulk socket wrote, as text. */
    function tapBulkWire(): string[] {
      const wire: string[] = []
      const ws = inner().bulkWs
      const original = ws.send.bind(ws)
      ws.send = (m: unknown, ...rest: unknown[]) => { if (typeof m === 'string') wire.push(m); return original(m, ...rest) }
      return wire
    }

    it('with the capability: listsGz on the wire, plain lists in the host history', async () => {
      expect(JSON.stringify(entries).length).toBeGreaterThanOrEqual(16 * KB)
      await connectWithForward()
      const wire = tapBulkWire()
      daemon.clearCommandHistory()
      await conn.send('replica.sync', manifest)
      const frames = wire.filter((m) => m.includes('"replica.sync"'))
      expect(frames).toHaveLength(1)
      expect(frames[0]).toContain('"listsGz"')
      expect(frames[0]).not.toContain('"entries"')
      expect(frames[0].length).toBeLessThan(JSON.stringify(entries).length / 2)
      const got = daemon.getCommandHistoryFor('replica.sync')
      expect(got).toHaveLength(1)
      expect(got[0].payload.listsGz).toBeUndefined()
      expect(got[0].payload.entries).toEqual(entries)
    }, 30_000)

    it('without the capability: the lists go plain', async () => {
      daemon.omitCapabilities([REPLICA_SYNC_GZ_CAPABILITY, ...QUIET_LINK])
      await connectWithForward()
      const wire = tapBulkWire()
      daemon.clearCommandHistory()
      await conn.send('replica.sync', manifest)
      const frames = wire.filter((m) => m.includes('"replica.sync"'))
      expect(frames).toHaveLength(1)
      expect(frames[0]).not.toContain('"listsGz"')
      expect(frames[0]).toContain('"entries"')
      expect(daemon.getCommandHistoryFor('replica.sync')[0].payload.entries).toEqual(entries)
    }, 30_000)
  })

  it('P8: the bulk socket closing while uploads wait fails them at once as "no link", unsent', async () => {
    statics.BULK_REDIAL_DELAY_MS = 60_000 // no new socket for what failed to find
    const pace = 64 * KB
    const frame = 32 * KB
    const count = 8
    await connectWithForward({ bytesPerSec: pace, burstBytes: 8 * KB })
    daemon.clearCommandHistory()
    const settled = Array.from({ length: count }, (_, i) =>
      conn.send('fs.writePart', part(i, frame)).then(() => ({ i, err: null as Error | null }), (err: Error) => ({ i, err })))
    await waitFor(() => inner().pacedGate.waiting >= 2, 5_000, 'uploads waiting in the gate')
    // No new socket comes for a minute, past the test's own time: only failing at once as
    // "no link" (below) lets the waiting uploads settle.
    forwards[0].cut()
    const results = await Promise.all(settled)
    const noLink = results.filter((r) => r.err && linkFailureKind(r.err) === 'no-link')
    expect(noLink.length).toBeGreaterThanOrEqual(2)
    expect(noLink.every((r) => /nothing of them ran|nothing was sent/.test(r.err!.message))).toBe(true)
    // None of those reached the host, and the ones that did are all from before them.
    const arrived = daemon.getCommandHistoryFor('fs.writePart').map((c) => c.payload.offset as number)
    for (const r of noLink) expect(arrived).not.toContain(r.i)
    // Every upload ended one way or the other: the gate holds none.
    expect(results.every((r) => r.err !== null || arrived.includes(r.i))).toBe(true)
    expect(inner().pacedGate.waiting).toBe(0)
  }, 30_000)
})

describe('DaemonConnection: an answer goes ahead of a big upload already going up', () => {
  let daemon: MockDaemon
  let conn: DaemonConnection
  let forwards: Array<Awaited<ReturnType<typeof proxyForward>>>

  beforeEach(async () => {
    daemon = await createMockDaemon()
    daemon.omitCapabilities(QUIET_LINK)
    for (const cmd of ['gateway-result', 'attachments.sync']) daemon.answerWith(cmd, { ok: true })
    forwards = []
  })
  afterEach(async () => {
    _setBulkForwardForTesting(null)
    try { conn.disconnect() } catch { /* best effort */ }
    for (const f of forwards) f.stop()
    await daemon.stop()
  })

  const pace = 32 * KB
  /** A picture manifest of about 400 KB (the real one was 1.15 MB): about 13 s at the pace, in one frame. */
  const entries = Array.from({ length: 3300 }, (_, i) => ({ k: `pictures/2026/shot-${i}-${crypto.randomBytes(6).toString('hex')}.png`, h: crypto.randomBytes(32).toString('hex'), n: 100_000 + i }))
  /** The tool list a new session waits for: random, so gzipped it stays about 73 KB, over the 64 KB that send it down the bulk channel. */
  const answer = (relayId: number) => ({ relayId, result: { blob: crypto.randomBytes(54 * KB).toString('base64') } })

  async function race(): Promise<{ sent: boolean; small: Record<string, unknown> | null; manifest: Promise<unknown> }> {
    _setBulkForwardForTesting(async () => {
      const f = await proxyForward(daemon.port)
      forwards.push(f)
      return pacedForward(f, { bytesPerSec: pace, burstBytes: 8 * KB })
    })
    conn = new DaemonConnection('answer-first-host', TARGET)
    await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)
    await waitFor(() => conn.bulkChannelActive, 5_000, 'bulk channel up')
    daemon.clearCommandHistory()
    expect(JSON.stringify(entries).length).toBeGreaterThan(12 * pace)
    const manifest = conn.send('attachments.sync', { home: '/h', entries, asOf: Date.now() }, 60_000)
    // The manifest is going up when the session asks.
    await waitFor(() => (conn as unknown as Inner).bulkQueuedUp() > 0, 5_000, 'the manifest going up')
    await new Promise((r) => setTimeout(r, 1_000))
    const kept = { reply: Promise.resolve({}) as Promise<Record<string, unknown>> }
    // Its caller waits 10 s: behind the whole manifest the answer would need about 14 s.
    const sent = await (conn as unknown as Inner).sendGatewayResult(answer(21), 21, kept, { answerBy: Date.now() + 10_000 })
    const got = await kept.reply
    return { sent, small: Object.keys(got).length > 0 ? got : null, manifest }
  }

  it('P11: the answer reaches the host before the manifest, with its real result; the manifest comes whole after', async () => {
    const { sent, small, manifest } = await race()
    expect(sent).toBe(true)
    expect(small).toBeNull()
    const at = () => daemon.getCommandHistory().map((c) => c.cmd)
    // Arrived while the manifest still goes up: ahead of it, not behind it all.
    expect(at()).toContain('gateway-result')
    expect(at()).not.toContain('attachments.sync')
    const ans = daemon.getCommandHistoryFor('gateway-result')[0]!
    expect(ans.payload.detail).toBeUndefined()
    expect(ans.payload.resultGz !== undefined || ans.payload.result !== undefined).toBe(true)
    await manifest
    expect(at().indexOf('gateway-result')).toBeLessThan(at().indexOf('attachments.sync'))
    expect(daemon.getCommandHistoryFor('attachments.sync')[0]!.payload.entries).toEqual(entries)
    // It went as chunks, each a frame of its own on the same socket.
    expect(daemon.getFramesFor('attachments.sync')[0]!.chunks).toBeGreaterThan(5)
    expect(forwards).toHaveLength(1)
  }, 45_000)

  async function connectPaced(): Promise<Inner> {
    _setBulkForwardForTesting(async () => {
      const f = await proxyForward(daemon.port)
      forwards.push(f)
      return pacedForward(f, { bytesPerSec: pace, burstBytes: 8 * KB })
    })
    conn = new DaemonConnection('big-answer-host', TARGET)
    await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)
    await waitFor(() => conn.bulkChannelActive, 5_000, 'bulk channel up')
    daemon.clearCommandHistory()
    return conn as unknown as Inner
  }
  /** Random, so gzipped it stays about 400 KB: 12 s or more at the pace. */
  const big = (relayId: number) => ({ relayId, result: { blob: crypto.randomBytes(300 * KB).toString('base64') } })
  const small = (kept: Record<string, unknown>) => (Object.keys(kept).length > 0 ? kept : null)

  it('P16: a tool list asked for while a big answer goes up arrives first; the big answer comes whole after', async () => {
    const link = await connectPaced()
    const wanted = big(31)
    const first = link.sendGatewayResult(wanted, 31, undefined, { answerBy: Date.now() + 60_000 })
    // A few seconds of it are on the connection and its next chunk waits at the gate.
    await waitFor(() => link.pacedGate.waiting > 0, 5_000, 'the big answer going up')
    const kept = { reply: Promise.resolve({}) as Promise<Record<string, unknown>> }
    // Its caller waits 10 s: behind the whole big answer it would need about 14 s.
    expect(await link.sendGatewayResult(answer(32), 32, kept, { answerBy: Date.now() + 10_000 })).toBe(true)
    expect(small(await kept.reply)).toBeNull()
    expect(daemon.getCommandHistoryFor('gateway-result').map((c) => c.payload.relayId)).toEqual([32])
    expect(await first).toBe(true)
    const [, whole] = daemon.getCommandHistoryFor('gateway-result')
    expect(whole!.payload.relayId).toBe(31)
    expect(whole!.payload.errorCode).toBeUndefined()
    const got = whole!.payload.resultGz !== undefined
      ? JSON.parse(gunzipSync(Buffer.from(String(whole!.payload.resultGz), 'base64')).toString('utf8')) : whole!.payload.result
    expect(got).toEqual(wanted.result)
    expect(daemon.getFramesFor('gateway-result').map((f) => f.chunks !== undefined)).toEqual([false, true])
    expect(forwards).toHaveLength(1)
  }, 60_000)

  it('P17: a big answer is judged behind the big one before it, and goes ahead of an upload going up', async () => {
    const link = await connectPaced()
    const first = link.sendGatewayResult(big(41), 41, undefined, { answerBy: Date.now() + 60_000 })
    await waitFor(() => link.answerTurns.bytesLeft > 0, 5_000, 'the big answer going up')
    // Alone it needs about 13 s, behind the first about 26 s: its caller waits 18 s.
    const second = { reply: Promise.resolve({}) as Promise<Record<string, unknown>> }
    await link.sendGatewayResult(big(42), 42, second, { answerBy: Date.now() + 18_000 })
    expect(small(await second.reply)).toMatchObject({ relayId: 42, errorCode: 'bad_request', detail: { tooSlow: true } })
    expect(await first).toBe(true)
    expect(link.answerTurns.bytesLeft).toBe(0)
    const manifest = conn.send('attachments.sync', { home: '/h', entries, asOf: Date.now() }, 60_000)
    await waitFor(() => link.chunkTurns.bytesLeft > 0, 5_000, 'the manifest going up')
    // Behind all of the manifest, or sharing the pace with it, it would need over 25 s.
    const beside = { reply: Promise.resolve({}) as Promise<Record<string, unknown>> }
    expect(await link.sendGatewayResult(big(43), 43, beside, { answerBy: Date.now() + 24_000 })).toBe(true)
    expect(small(await beside.reply)).toBeNull()
    expect(daemon.getCommandHistoryFor('attachments.sync')).toHaveLength(0)
    await manifest
    expect(daemon.getCommandHistoryFor('attachments.sync')[0]!.payload.entries).toEqual(entries)
  }, 120_000)

  it('P18: a big answer that what came after made late is stopped, its caller told at once; a catalog goes on', async () => {
    const link = await connectPaced()
    // About 13 s at the pace, for a caller that waits 18 s: in time when it begins.
    const kept = { reply: Promise.resolve({}) as Promise<Record<string, unknown>> }
    const first = link.sendGatewayResult(big(51), 51, kept, { answerBy: Date.now() + 18_000 })
    await waitFor(() => link.answerTurns.bytesLeft > 0, 5_000, 'the big answer going up')
    // Four small answers of over 2 s each pass between its chunks.
    const passed = [52, 53, 54, 55].map((id) => link.sendGatewayResult(answer(id), id, undefined, { answerBy: Date.now() + 40_000 }))
    expect(await Promise.all(passed)).toEqual([true, true, true, true])
    expect(await first).toBe(true)
    expect(small(await kept.reply)).toMatchObject({ relayId: 51, errorCode: 'bad_request', detail: { tooSlow: true } })
    const of51 = daemon.getCommandHistoryFor('gateway-result').filter((c) => c.payload.relayId === 51)
    expect(of51).toHaveLength(1)
    expect(of51[0]!.payload.errorCode).toBe('bad_request')
    // Nothing of it is left to go, and the connection goes on: a big catalog, late as it is, comes whole.
    expect(link.answerTurns.bytesLeft).toBe(0)
    const ops = [{ name: 'task_get', description: crypto.randomBytes(300 * KB).toString('base64') }]
    expect(await link.sendGatewayResult({ relayId: 56, result: { ops, catalogHash: 'aaaa', listingKey: '1111111111111111' } }, 56, undefined, { answerBy: Date.now() + 1_500 })).toBe(true)
    const catalog = daemon.getCommandHistoryFor('gateway-result').filter((c) => c.payload.relayId === 56)
    expect(catalog.map((c) => c.payload.errorCode)).toEqual([undefined])
    expect(forwards).toHaveLength(1)
  }, 120_000)

  it('P19: the connection dropped halfway through a big answer; the host asks again and gets it whole, once', async () => {
    const saved = statics.BULK_REDIAL_DELAY_MS
    statics.BULK_REDIAL_DELAY_MS = 300
    try {
      const link = await connectPaced()
      const kept = { reply: Promise.resolve({}) as Promise<Record<string, unknown>> }
      const first = link.sendGatewayResult(big(61), 61, kept, { answerBy: Date.now() + 80_000 })
      // Past the few seconds written at once: chunks of it reached the host, and most are still to go.
      await waitFor(() => link.answerTurns.bytesLeft > 0 && link.answerTurns.bytesLeft < 250 * KB, 15_000, 'the big answer halfway up')
      forwards[0]!.cut()
      expect(await first).toBe(false)
      expect(small(await kept.reply)).toBeNull()
      expect(link.answerTurns.bytesLeft).toBe(0)
      await waitFor(() => forwards.length === 2 && conn.bulkChannelActive, 20_000, 'the channel back')
      expect(await link.sendGatewayResult(big(61), 61, kept, { answerBy: Date.now() + 80_000 })).toBe(true)
      const got = daemon.getCommandHistoryFor('gateway-result').filter((c) => c.payload.relayId === 61)
      expect(got.map((c) => c.payload.errorCode)).toEqual([undefined])
    } finally { statics.BULK_REDIAL_DELAY_MS = saved }
  }, 120_000)

  it('P12: to a daemon without chunks the manifest goes in one frame, and the answer is the small error at once', async () => {
    daemon.omitCapabilities([FRAME_CHUNKS_CAPABILITY, ...QUIET_LINK])
    const { sent, small, manifest } = await race()
    expect(sent).toBe(true)
    expect(small).toMatchObject({ relayId: 21, errorCode: 'bad_request', detail: { tooSlow: true } })
    await manifest
    expect(daemon.getFramesFor('attachments.sync')[0]!.chunks).toBeUndefined()
  }, 45_000)

  /**
   * A forward that says its pace is `reported` while it carries bytes as `real` lets the paced
   * rules be judged at a dev host's pace in a few seconds. `frozen`: it says nothing ever went up.
   */
  async function connectReporting(reported: number, o: { real?: number; frozen?: boolean } = {}): Promise<void> {
    _setBulkForwardForTesting(async () => {
      const f = await proxyForward(daemon.port)
      forwards.push(f)
      const paced = await pacedForward(f, { bytesPerSec: o.real ?? 1024 * KB, burstBytes: 64 * KB })
      return { ...paced, sentBytes: () => (o.frozen ? 0 : paced.sentBytes()), paceBytesPerSec: () => reported }
    })
    conn = new DaemonConnection('answer-first-host', TARGET)
    await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)
    await waitFor(() => conn.bulkChannelActive, 5_000, 'bulk channel up')
    daemon.clearCommandHistory()
  }

  it('P13: a manifest too slow to go up in one frame at the pace goes in chunks and is delivered', async () => {
    const pace = 21 * KB
    await connectReporting(pace)
    // About 3 MB: some 150 s at 21 KB/s, past the 110 s one frame may take, so one frame would be refused.
    const big = Array.from({ length: 3000 }, (_, i) => ({ k: `pictures/${'p'.repeat(980)}-${i}.png`, h: 'h', n: i }))
    const bytes = JSON.stringify(big).length
    expect(bytes / pace).toBeGreaterThan(FRAME_ALONE_MAX_SECS)
    const reply = await conn.send('attachments.sync', { home: '/h', entries: big, asOf: 1 }, 60_000)
    expect(reply.ok).toBe(true)
    const got = daemon.getCommandHistoryFor('attachments.sync')
    expect(got).toHaveLength(1)
    expect(got[0]!.payload.entries).toEqual(big)
    expect(daemon.getFramesFor('attachments.sync')[0]!.chunks).toBeGreaterThan(100)
    expect(forwards).toHaveLength(1)
  }, 60_000)

  it('P14: a chunked upload that cannot start fails alone at the gate; its clock never cut the channel', async () => {
    // Nothing the forward carries is ever counted as gone up: once a frame is written, the link looks stalled.
    await connectReporting(32 * KB, { frozen: true })
    const ws = (conn as unknown as { bulkWs: unknown }).bulkWs
    // Whole uploads, each under one chunk, while the few seconds of ahead allow: written, and then they sit "ahead" for good.
    for (let i = 0; i < 4; i++) await conn.send('fs.writePart', part(i, 30 * KB), 10_000)
    expect((conn as unknown as Inner).bulkQueuedUp()).toBeGreaterThan(AHEAD_MAX_SECS * 32 * KB)
    // A chunked one whose command times out in 1.5 s: its first chunk waits at the gate behind that.
    const entries = Array.from({ length: 1500 }, (_, i) => ({ k: `pictures/shot-${i}-${'x'.repeat(100)}.png`, h: 'h', n: i }))
    const err = await conn.send('attachments.sync', { home: '/h', entries, asOf: 1 }, 1_500).then(() => null, (e: Error) => e)
    // The gate's own refusal for this upload only (before, its timer ran out first and cut the channel).
    expect(err).toBeInstanceOf(PacedGateWaitError)
    expect(err?.message).not.toMatch(/daemon command timeout/)
    expect(daemon.getCommandHistoryFor('attachments.sync')).toEqual([])
    expect(daemon.chunkFrames).toBe(0)
    await new Promise((r) => setTimeout(r, 500))
    expect(conn.bulkChannelActive).toBe(true)
    expect((conn as unknown as { bulkWs: unknown }).bulkWs).toBe(ws)
    expect(forwards).toHaveLength(1)
  }, 30_000)
})

// ── P7: the class guard ──────────────────────────────────────────────────────

/**
 * Socket writes that can reach the bulk socket and are not behind the gate. A "bulk write" is a
 * `.send(` / `.sendFrame(` on a receiver named like the bulk socket (`bulkWs`, `bulkSocket`), or
 * on a local that was assigned from one in the same method (`sentOn = bulkSocket ?? this.ws`).
 * Each must sit in `sendOnce`, after its `pacedGate.admit(`.
 */
function ungatedBulkWrites(source: string): { writes: number; violations: string[] } {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|\s)\/\/.*$/gm, '$1')
  const header = /^(?: {2}(?:(?:private|public|protected|static|readonly|async|get|set)\s+)*[A-Za-z_$][\w$]*\s*(?:<[^>\n]*>)?\(|(?:export\s+)?(?:async\s+)?function\s+[\w$]+)/gm
  const starts: Array<{ at: number; name: string }> = []
  for (let m = header.exec(code); m; m = header.exec(code)) {
    starts.push({ at: m.index, name: /([A-Za-z_$][\w$]*)\s*(?:<[^>\n]*>)?\($/.exec(m[0])?.[1] ?? /function\s+([\w$]+)/.exec(m[0])?.[1] ?? '?' })
  }
  const violations: string[] = []
  let writes = 0
  starts.forEach((s, k) => {
    const body = code.slice(s.at, starts[k + 1]?.at ?? code.length)
    const names = new Set(['bulkWs', 'bulkSocket'])
    for (const m of body.matchAll(/(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*[^;\n]*\b(?:bulkWs|bulkSocket)\b/g)) names.add(m[1])
    for (const m of body.matchAll(/([A-Za-z_$][\w$.?!]*)\.send(?:Frame)?\(/g)) {
      const receiver = m[1].replace(/[?!]/g, '').split('.').pop()!
      if (!names.has(receiver) && !/bulk/i.test(receiver)) continue
      writes++
      const gated = s.name === 'sendOnce' && body.slice(0, m.index).includes('pacedGate.admit(')
      if (!gated) violations.push(`${s.name}: ${m[0]}`)
    }
  })
  return { writes, violations }
}

describe('P7: every write that can reach the bulk socket is in sendOnce, after the gate', () => {
  const source = fs.readFileSync(fileURLToPath(new URL('../../src/providers/daemon-connection.ts', import.meta.url)), 'utf8')

  it('daemon-connection.ts has no bulk write outside the gate', () => {
    const { writes, violations } = ungatedBulkWrites(source)
    // The scan must still see the writes sendOnce makes (a scan gone blind proves nothing).
    expect(writes).toBeGreaterThanOrEqual(2)
    expect(violations).toEqual([])
  })

  it('the scan catches a write that skips the gate', () => {
    const gated = `export class C {
  private async sendOnce(cmd: string) {
    const sentOn = bulkSocket ?? this.ws
    await this.pacedGate.admit(1)
    sentOn.send(message)
  }
}`
    expect(ungatedBulkWrites(gated)).toEqual({ writes: 1, violations: [] })
    const beforeGate = gated.replace('await this.pacedGate.admit(1)\n    sentOn.send(message)', 'sentOn.send(message)\n    await this.pacedGate.admit(1)')
    expect(ungatedBulkWrites(beforeGate).violations).toHaveLength(1)
    const otherMethod = `${gated.slice(0, -2)}
  private flush(message: string) {
    this.bulkWs.send(message)
  }
}`
    expect(ungatedBulkWrites(otherMethod).violations).toEqual(['flush: this.bulkWs.send('])
    const alias = `${gated.slice(0, -2)}
  private flush(message: string) {
    const out = this.bulkWs
    out.send(message)
  }
}`
    expect(ungatedBulkWrites(alias).violations).toEqual(['flush: out.send('])
    // A write on the session socket, or in a comment, is not one.
    const session = `${gated.slice(0, -2)}
  private ping() {
    // this.bulkWs.send(x)
    this.ws.send('ping')
  }
}`
    expect(ungatedBulkWrites(session).violations).toEqual([])
  })
})
