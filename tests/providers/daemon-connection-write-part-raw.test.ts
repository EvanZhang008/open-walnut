/**
 * How DaemonConnection sends an fs.writePart part given as bytes ('fs-write-part-raw-v1',
 * src/providers/write-part-frame.ts), against a mock daemon on a real socket:
 *   - R1: to a daemon that advertises it, one binary frame, its bytes raw (no base64);
 *   - R2: to one that does not (an older daemon), the base64 text frame, byte for byte the frame a
 *     caller that passed base64 itself gets: the text path is unchanged;
 *   - R3: a caller that passes base64 text gets the text frame it always got, whatever the daemon;
 *   - R4: a part built for one daemon instance and still waiting to go when another took its place
 *     (a redial, perhaps to an older one) is never sent: "nothing was sent" (no-link), and the next
 *     try goes as that daemon reads it (over the paced own bulk connection, where a binary part
 *     waits at the gate by its bytes like any upload);
 *   - R5: a private write goes as text whatever it was given (a binary frame carries none).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { _setBulkForwardForTesting } from '../../src/providers/stream-lane.js'
import { pacedForward } from '../../src/providers/paced-forward.js'
import { linkFailureKind } from '../../src/providers/link-failure.js'
import { WRITE_PART_RAW_CAPABILITY } from '../../src/providers/write-part-frame.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { proxyForward } from '../helpers/proxy-forward.js'
import { waitFor } from '../helpers/poll-wait.js'

const TARGET = { hostname: '127.0.0.1', user: undefined, port: undefined }
const KB = 1024
const MB = 1024 * KB
/** Pushes on connect that would ride the bulk channel too (see daemon-connection-paced-gate.test.ts). */
const QUIET_LINK = ['offline-host-v1', 'skill-sync-v2']
type Statics = { BULK_REDIAL_DELAY_MS: number }
const statics = DaemonConnection as unknown as Statics
interface Inner { _daemonInstanceId: string | null; _capabilities: string[] | null; pacedGate: { waiting: number } }

describe('DaemonConnection: an fs.writePart part given as bytes', () => {
  let daemon: MockDaemon
  let conn: DaemonConnection
  let forwards: Array<Awaited<ReturnType<typeof proxyForward>>>
  let savedRedial: number

  beforeEach(async () => {
    savedRedial = statics.BULK_REDIAL_DELAY_MS
    statics.BULK_REDIAL_DELAY_MS = 300
    daemon = await createMockDaemon()
    daemon.answerWith('fs.writePart', { ok: true })
    forwards = []
  })
  afterEach(async () => {
    statics.BULK_REDIAL_DELAY_MS = savedRedial
    _setBulkForwardForTesting(null)
    try { conn.disconnect() } catch { /* best effort */ }
    for (const f of forwards) f.stop()
    await daemon.stop()
  })

  async function connect(pace?: { bytesPerSec: number; burstBytes: number }): Promise<void> {
    _setBulkForwardForTesting(async () => {
      const f = await proxyForward(daemon.port)
      forwards.push(f)
      return pace ? pacedForward(f, pace) : f
    })
    conn = new DaemonConnection('write-part-raw-host', TARGET)
    await conn.connectDirect(`ws://127.0.0.1:${daemon.port}`)
    await waitFor(() => conn.bulkChannelActive, 5_000, 'bulk channel up')
  }
  const part = (data: Uint8Array | string, offset = 0) => ({ path: '/tmp/never-written/x', offset, data, final: true, size: 5, sha256: 'a'.repeat(64), traceId: 'trace-fixed' })
  /** A text frame's JSON with its per-send id taken out. */
  const sansId = (text: string) => { const { id: _id, ...rest } = JSON.parse(text) as Record<string, unknown>; return JSON.stringify(rest) }

  it('R1: to a daemon that reads it, one binary frame with the bytes raw', async () => {
    daemon.omitCapabilities(QUIET_LINK)
    await connect()
    expect(conn.hasCapability(WRITE_PART_RAW_CAPABILITY)).toBe(true)
    const data = crypto.randomBytes(MB)
    expect(await conn.send('fs.writePart', part(data))).toMatchObject({ ok: true })
    const frames = daemon.getFramesFor('fs.writePart')
    expect(frames.map((f) => f.kind)).toEqual(['binary'])
    // The part and a small header: a third less than its base64.
    expect(frames[0].bytes).toBeGreaterThan(MB)
    expect(frames[0].bytes).toBeLessThan(MB + 512)
    const got = daemon.getCommandHistoryFor('fs.writePart')
    expect(got).toHaveLength(1)
    expect(Buffer.from(String(got[0].payload.data), 'base64').equals(data)).toBe(true)
    expect(got[0].payload).toMatchObject({ path: '/tmp/never-written/x', offset: 0, final: true, size: 5, traceId: 'trace-fixed' })
  }, 30_000)

  it('R2: to an older daemon, the base64 text frame, the same bytes as a caller that passed base64', async () => {
    daemon.omitCapabilities([...QUIET_LINK, WRITE_PART_RAW_CAPABILITY])
    await connect()
    expect(conn.hasCapability(WRITE_PART_RAW_CAPABILITY)).toBe(false)
    const data = crypto.randomBytes(300 * KB)
    await conn.send('fs.writePart', part(data))
    await conn.send('fs.writePart', part(data.toString('base64')))
    // A view into a larger buffer: only its own bytes.
    const big = Buffer.concat([Buffer.from('zzzz'), data, Buffer.from('yy')])
    await conn.send('fs.writePart', part(new Uint8Array(big.buffer, big.byteOffset + 4, data.length)))
    const frames = daemon.getFramesFor('fs.writePart')
    expect(frames.map((f) => f.kind)).toEqual(['text', 'text', 'text'])
    const [fromBytes, fromText, fromView] = frames.map((f) => sansId(f.text!))
    expect(fromBytes).toBe(fromText)
    expect(fromView).toBe(fromText)
    // And exactly the frame this command always made: {id, cmd, ...params, traceId}.
    expect(fromText).toBe(JSON.stringify({ cmd: 'fs.writePart', ...part(data.toString('base64')) }))
  }, 30_000)

  it('R3: a caller that passes base64 text gets the text frame it always got, also from a daemon that reads binary', async () => {
    daemon.omitCapabilities(QUIET_LINK)
    await connect()
    const data = crypto.randomBytes(64 * KB)
    await conn.send('fs.writePart', part(data.toString('base64')))
    const frames = daemon.getFramesFor('fs.writePart')
    expect(frames.map((f) => f.kind)).toEqual(['text'])
    expect(sansId(frames[0].text!)).toBe(JSON.stringify({ cmd: 'fs.writePart', ...part(data.toString('base64')) }))
  }, 30_000)

  it('R4: a part waiting to go when another daemon took the place is not sent; the next try goes as that one reads it', async () => {
    daemon.omitCapabilities(QUIET_LINK)
    // 256 KB/s: one 1 MiB part ahead keeps the next one waiting at the gate (3 s of the pace).
    await connect({ bytesPerSec: 256 * KB, burstBytes: 16 * KB })
    const inner = conn as unknown as Inner
    const first = conn.send('fs.writePart', part(crypto.randomBytes(MB), 0), 60_000)
    await waitFor(() => daemon.getFramesFor('fs.writePart').length > 0 || (conn as unknown as { bulkQueuedUp(): number }).bulkQueuedUp() > 0, 5_000, 'the first part going up')
    const second = conn.send('fs.writePart', part(crypto.randomBytes(MB), MB), 60_000).then(() => null, (e: Error) => e)
    await waitFor(() => inner.pacedGate.waiting >= 1, 5_000, 'the second part waiting at the gate')
    // Another daemon, one without binary parts, in its place.
    inner._daemonInstanceId = 'another-daemon'
    inner._capabilities = (inner._capabilities ?? []).filter((c) => c !== WRITE_PART_RAW_CAPABILITY)
    const err = await second
    expect(err).toBeInstanceOf(Error)
    expect(linkFailureKind(err)).toBe('no-link')
    expect(err?.message).toMatch(/nothing was sent, try again/)
    await first
    await waitFor(() => daemon.getFramesFor('fs.writePart').length >= 1, 30_000, 'the first part landed')
    // Only the first went (binary); the second was never written.
    expect(daemon.getFramesFor('fs.writePart').map((f) => f.kind)).toEqual(['binary'])
    // The retry goes as text, to the daemon that reads only text.
    const again = crypto.randomBytes(16 * KB)
    await conn.send('fs.writePart', part(again, MB), 60_000)
    expect(daemon.getFramesFor('fs.writePart').map((f) => f.kind)).toEqual(['binary', 'text'])
  }, 90_000)

  it('R5: a private write given as bytes goes as base64 text (a binary frame carries none)', async () => {
    daemon.omitCapabilities(QUIET_LINK)
    await connect()
    const data = crypto.randomBytes(8 * KB)
    await conn.send('fs.writePart', { ...part(data), private: true, attempt: 'a'.repeat(32) })
    const frames = daemon.getFramesFor('fs.writePart')
    expect(frames.map((f) => f.kind)).toEqual(['text'])
    expect(JSON.parse(frames[0].text!)).toMatchObject({ private: true, data: data.toString('base64') })
  }, 30_000)
})
