/**
 * Chunk frames ('frame-chunks-v1', src/providers/frame-chunks.ts) on the daemon booted for real
 * (daemon-standalone.ts under bun), and an answer going ahead of a big upload on the bulk channel's
 * own paced connection end to end (2026-12-10 19:57Z: a 1.15 MB picture manifest in one frame held
 * two new sessions' tool lists until their callers stopped waiting). Pins:
 *   - E1: it advertises the capability; a command in chunks runs once whole, and a command sent
 *     between two of its chunks is answered first; a binary write-part part in chunks lands;
 *   - E2: chunks that do not go back together are answered by their command id, nothing runs, and
 *     the socket goes on;
 *   - E3: DaemonConnection on a real paced forward to it: a big upload part goes as chunks, a relay
 *     answer sent while it goes up reaches the daemon first (its ack comes before the part's), and
 *     the file lands whole;
 *   - E4: a big relay answer goes as chunks too, and a tool list sent meanwhile is taken first
 *     (2026-12-24: one 1.1 MB answer in one frame held a dev host's link for 80 s).
 *
 * MACHINE SAFETY: the daemon is the JS twin with a temp HOME and daemon dir, its `claude` a temp
 * shim of a fake CLI nothing here starts; nothing makes a network call; it is stopped after the file.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-frame-chunks-twins'))

import { startDaemonTwin, type DaemonTwin } from '../helpers/daemon-twin.js'
import { testBun } from '../helpers/bun-runtime.js'
import { proxyForward } from '../helpers/proxy-forward.js'
import { waitFor } from '../helpers/poll-wait.js'
import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { _setBulkForwardForTesting } from '../../src/providers/stream-lane.js'
import { pacedForward } from '../../src/providers/paced-forward.js'
import { encodeFrameChunks, FRAME_CHUNKS_CAPABILITY } from '../../src/providers/frame-chunks.js'
import { encodeWritePartFrame } from '../../src/providers/write-part-frame.js'

const KB = 1024
const FAKE = path.resolve(__dirname, '../helpers/oneshot-fake-claude.cjs')
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-frame-chunks-')))
const home = path.join(tmp, 'home')
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex')
let twin: DaemonTwin
const sockets: WebSocket[] = []
let rpcId = 1000

beforeAll(async () => {
  if (!testBun()) return
  fs.mkdirSync(home, { recursive: true })
  twin = await startDaemonTwin({ home, mockCli: FAKE })
}, 60_000)

afterAll(async () => {
  for (const s of sockets.splice(0)) { try { s.terminate() } catch { /* closed */ } }
  await twin?.stop()
  fs.rmSync(tmp, { recursive: true, force: true })
}, 60_000)

async function open(): Promise<WebSocket> {
  const s = await new Promise<WebSocket>((resolve, reject) => {
    const w = new WebSocket(twin.url)
    w.on('open', () => resolve(w))
    w.on('error', reject)
  })
  sockets.push(s)
  return s
}

/** Every reply on `ws`, in the order they came. */
function replies(ws: WebSocket): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  ws.on('message', (data: Buffer) => { try { const m = JSON.parse(data.toString()); if (typeof m.id === 'number') out.push(m) } catch { /* an event */ } })
  return out
}

interface PacedInner {
  bulkQueuedUp(): number
  pacedGate: { waiting: number }
  sendGatewayResult(reply: Record<string, unknown>, relayId: number, kept?: { reply: Promise<Record<string, unknown>> }, about?: { answerBy?: number }): Promise<boolean>
}
/** Runs `run` on a DaemonConnection to the daemon over a real paced forward, once what it pushed at connect went up. */
async function onPacedLink(run: (conn: DaemonConnection, inner: PacedInner) => Promise<void>): Promise<void> {
  const forwards: Array<Awaited<ReturnType<typeof proxyForward>>> = []
  const pace = 32 * KB
  _setBulkForwardForTesting(async () => {
    const f = await proxyForward(twin.port)
    forwards.push(f)
    return pacedForward(f, { bytesPerSec: pace, burstBytes: 8 * KB })
  })
  const conn = new DaemonConnection('chunks-twin-host', { hostname: '127.0.0.1', user: undefined, port: undefined })
  try {
    await conn.connectDirect(twin.url)
    await waitFor(() => conn.bulkChannelActive, 10_000, 'bulk channel up')
    expect(conn.hasCapability(FRAME_CHUNKS_CAPABILITY)).toBe(true)
    // What the connection pushed on its own at connect has gone up first.
    const inner = conn as unknown as PacedInner
    await waitFor(() => inner.bulkQueuedUp() === 0, 30_000, 'the link quiet')
    await run(conn, inner)
    expect(forwards).toHaveLength(1)
  } finally {
    _setBulkForwardForTesting(null)
    try { conn.disconnect() } catch { /* best effort */ }
    for (const f of forwards) f.stop()
  }
}

describe.skipIf(!testBun())('frame chunks on the real daemon', () => {
  it('E1: a command in chunks runs once whole; one sent between its chunks is answered first; a binary part lands', async () => {
    const ws = await open()
    const got = replies(ws)
    ws.send(JSON.stringify({ id: rpcId, cmd: 'hello' }))
    await waitFor(() => got.some((r) => r.id === rpcId), 10_000, 'hello')
    expect(got.find((r) => r.id === rpcId)!.capabilities as string[]).toContain(FRAME_CHUNKS_CAPABILITY)

    // A text part of 300 KB as base64, in 16 KB chunks, with a ping between its chunks.
    const body = crypto.randomBytes(300 * KB)
    const target = path.join(home, 'chunked', 'text.bin')
    const id = ++rpcId
    const chunks = encodeFrameChunks(JSON.stringify({ id, cmd: 'fs.writePart', path: target, offset: 0, data: body.toString('base64'), final: true, size: body.length, sha256: sha(body) }), id, 16 * KB)
    expect(chunks.length).toBeGreaterThan(10)
    const pingId = ++rpcId
    chunks.forEach((c, i) => {
      ws.send(c)
      if (i === 3) ws.send(JSON.stringify({ id: pingId, cmd: 'ping' }))
    })
    await waitFor(() => got.some((r) => r.id === id), 20_000, 'the part answered')
    const order = got.map((r) => r.id)
    expect(order.indexOf(pingId)).toBeGreaterThanOrEqual(0)
    expect(order.indexOf(pingId)).toBeLessThan(order.indexOf(id))
    expect(got.find((r) => r.id === id)).toMatchObject({ ok: true, done: true, sha256: sha(body) })
    expect(fs.readFileSync(target).equals(body)).toBe(true)

    // A binary write-part frame in chunks.
    const raw = crypto.randomBytes(200 * KB)
    const target2 = path.join(home, 'chunked', 'raw.bin')
    const id2 = ++rpcId
    const frame = encodeWritePartFrame({ id: id2, cmd: 'fs.writePart', path: target2, offset: 0, final: true, size: raw.length, sha256: sha(raw) }, raw)
    for (const c of encodeFrameChunks(frame, id2, 32 * KB)) ws.send(c)
    await waitFor(() => got.some((r) => r.id === id2), 20_000, 'the binary part answered')
    expect(got.find((r) => r.id === id2)).toMatchObject({ ok: true, done: true })
    expect(fs.readFileSync(target2).equals(raw)).toBe(true)
  }, 60_000)

  it('E2: chunks that do not go back together are answered by their id, nothing runs, the socket goes on', async () => {
    const ws = await open()
    const got = replies(ws)
    const target = path.join(home, 'chunked', 'never.bin')
    const id = ++rpcId
    const chunks = encodeFrameChunks(JSON.stringify({ id, cmd: 'fs.writePart', path: target, offset: 0, data: Buffer.alloc(64 * KB).toString('base64'), final: true }), id, 16 * KB)
    ws.send(chunks[0]!)
    ws.send(chunks[2]!) // out of order
    for (const c of chunks.slice(3)) ws.send(c)
    const pingId = ++rpcId
    ws.send(JSON.stringify({ id: pingId, cmd: 'ping' }))
    await waitFor(() => got.some((r) => r.id === pingId), 10_000, 'the ping after')
    const refusals = got.filter((r) => r.id === id)
    expect(refusals.length).toBeGreaterThanOrEqual(1)
    expect(refusals[0]).toMatchObject({ ok: false, code: 'bad_request', error: expect.stringMatching(/^chunk refused: chunk 2 came where 1 was next/) })
    expect(refusals.every((r) => r.ok === false)).toBe(true)
    expect(fs.existsSync(target)).toBe(false)
    expect(fs.existsSync(target + '.walnut-part')).toBe(false)
  }, 30_000)

  it('E3: on a real paced forward, a relay answer sent while a big part goes up reaches the daemon first; the part lands whole', () => onPacedLink(async (conn, inner) => {
    // About 12 s of the pace as raw bytes: one frame without chunks.
    const body = crypto.randomBytes(380 * KB)
    const target = path.join(home, 'chunked', 'paced.bin')
    const order: string[] = []
    const part = conn.send('fs.writePart', { path: target, offset: 0, data: body.toString('base64'), final: true, size: body.length, sha256: sha(body) }, 60_000)
      .then((r) => { order.push('part'); return r })
    await waitFor(() => inner.bulkQueuedUp() > 0, 20_000, 'the part going up')
    await new Promise((r) => setTimeout(r, 1_000))
    const kept = { reply: Promise.resolve({}) as Promise<Record<string, unknown>> }
    // No relay of this id waits on the daemon: it acks the answer and drops it. Its caller would wait 10 s;
    // gzipped it stays over the 64 KB that send an answer down the bulk channel.
    const answer = { relayId: 424242, result: { blob: crypto.randomBytes(54 * KB).toString('base64') } }
    const sent = await inner.sendGatewayResult(answer, 424242, kept, { answerBy: Date.now() + 10_000 }).then((ok) => { order.push('answer'); return ok })
    expect(sent).toBe(true)
    // Its real result went, not the small error.
    expect(await kept.reply).toEqual({})
    expect(await part).toMatchObject({ ok: true, done: true, sha256: sha(body) })
    expect(order).toEqual(['answer', 'part'])
    expect(fs.readFileSync(target).equals(body)).toBe(true)
  }), 90_000)

  it('E4: a big relay answer goes as chunks to the real daemon, which takes a smaller answer between them and then the whole', () => onPacedLink(async (conn, inner) => {
    const order: string[] = []
    // About 400 KB gzipped: 12 s or more of the pace, as a task's whole Threads are at a dev host's.
    const big = { relayId: 525251, result: { blob: crypto.randomBytes(300 * KB).toString('base64') } }
    const bigKept = { reply: Promise.resolve({}) as Promise<Record<string, unknown>> }
    const first = inner.sendGatewayResult(big, big.relayId, bigKept, { answerBy: Date.now() + 80_000 }).then((ok) => { order.push('big'); return ok })
    // A few seconds of it are on the connection and its next chunk waits at the gate.
    await waitFor(() => inner.pacedGate.waiting > 0, 20_000, 'the big answer going up')
    const kept = { reply: Promise.resolve({}) as Promise<Record<string, unknown>> }
    const list = { relayId: 525252, result: { blob: crypto.randomBytes(54 * KB).toString('base64') } }
    expect(await inner.sendGatewayResult(list, list.relayId, kept, { answerBy: Date.now() + 10_000 }).then((ok) => { order.push('list'); return ok })).toBe(true)
    // Each acked by the daemon as a gateway-result it read, neither turned into the small error.
    expect(await first).toBe(true)
    expect(await kept.reply).toEqual({})
    expect(await bigKept.reply).toEqual({})
    expect(order).toEqual(['list', 'big'])
    expect(conn.bulkChannelActive).toBe(true)
  }), 90_000)
})
