/**
 * A host network machine keeps its bulk bytes off the session socket's stream (2026-12-09, the
 * network drill, scripts/net-sim/): its daemon is reached through one walnut-net port, and
 * walnut-net carries every connection to that port as a QUIC stream of its own. With the streams
 * (the follower's copies, a session's channel and calls) and the whole host copy on the session
 * socket, every command and pong waited behind them: host_exec took up to 7.6 s on public Wi-Fi
 * against a link floor of 1 s, and a 0.9 MB copy held a session's first answer 20 to 35 s on a
 * 256 kbit/s uplink.
 *
 *   - a host network machine whose host server wants a lane gets one on another connection to
 *     its walnut-net port, and a stream rides it; a ping on the session socket stays quick while a
 *     megabyte goes up that stream (the guard: on one connection the ping waits behind its bytes);
 *   - the whole host copy goes unbound on the bulk socket, a connection of its own there;
 *   - a daemon without 'stream-lane-v1' gets no lane, and its streams ride the session socket as before.
 *
 * The port is a model of walnut-net on a thin uplink (tests/helpers/net-forward-model.ts). What is
 * checked is the path: the bytes waiting ahead of a ping on its own connection, never milliseconds.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type { Duplex } from 'node:stream'
import { randomBytes } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { netForwardModel, type NetForwardModel } from '../helpers/net-forward-model.js'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/**
 * Until `cond` holds, with no time limit of its own: how long a connect or a dial takes is not what
 * these tests prove, and on a loaded machine it can take many seconds (a wait that never ends fails
 * on the test's own timeout).
 */
async function waitFor(cond: () => boolean): Promise<void> {
  while (!cond()) await sleep(20)
}

const NET_TARGET = { hostname: 'netbox.walnut-net.invalid', via: 'net' as const, endpoint: '60d53783dcf0c6e95fe6c2ff390fd3131d42a167eecee7eac15e57e69ed36f5b' }
/** The uplink of the model: 200 KB/s, so a megabyte is five seconds of it. */
const UPLINK = 200 * 1024
const MB = 1024 * 1024

type Priv = { _dialledDirect: boolean; _capabilities: string[]; sliceRidesOwnBulk(): boolean }

let daemon: MockDaemon
let model: NetForwardModel
let conn: DaemonConnection

afterEach(async () => {
  try { conn?.disconnect() } catch { /* best effort */ }
  await model?.close()
  await daemon?.stop()
})

/** A connection that reads as a host network machine's, dialled through the model's port. */
async function netHost(o: { omit?: string[] } = {}): Promise<DaemonConnection> {
  daemon = await createMockDaemon()
  daemon.acceptStreams = true
  if (o.omit) daemon.omitCapabilities(o.omit)
  model = await netForwardModel(daemon.port, { bytesPerSec: UPLINK })
  conn = new DaemonConnection('netbox', NET_TARGET)
  await conn.connectDirect(`ws://127.0.0.1:${model.port}`)
  // Dialled as a host network machine is (dialNetHost: its walnut-net port), not straight to a URL.
  ;(conn as unknown as Priv)._dialledDirect = false
  expect(conn.linkKind).toBe('net')
  await waitFor(() => conn.bulkChannelActive)
  // The connect's own copies (its host copy, its skills) go first: what is measured starts after them.
  await waitFor(() => !(conn as unknown as { hostSlicePushInFlight: boolean }).hostSlicePushInFlight)
  daemon.clearCommandHistory()
  return conn
}

/** The session socket: the first connection the model saw. */
const SESSION = 0
/** One piece of the model's uplink: less than this waiting is no bulk in line. */
const PIECE = 4 * 1024

/**
 * The path a ping on the session socket takes while `bulk` goes up connection `bulkConn` of the
 * model, not a number of milliseconds: once the bulk waits for the uplink there (`bulkConn` holds
 * more than a few pieces), the bytes waiting ahead of the ping on its own connection as it is sent,
 * and whether it came back before the bulk was all taken.
 */
async function pingPath(c: DaemonConnection, bulk: Promise<unknown>, bulkConn: number): Promise<{ ahead: number; beat: boolean }> {
  let bulkDone = false
  void bulk.then(() => { bulkDone = true }, () => { bulkDone = true })
  await waitFor(() => model.queued(bulkConn) >= 8 * PIECE || bulkDone)
  expect(bulkDone, 'the bulk was still going up when the ping was sent').toBe(false)
  const ahead = model.queued(SESSION)
  await c.send('ping', {}, 20_000)
  return { ahead, beat: !bulkDone }
}

/** Write `bytes` up a stream, resolving once all of it was written (taken by the far side's acks). */
function writeAll(stream: Duplex, bytes: number): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.on('error', reject)
    stream.write(Buffer.alloc(bytes, 0x61), (err) => (err ? reject(err) : resolve()))
  })
}

describe('a host network machine', () => {
  it('gets a lane on another connection to its walnut-net port, and a ping stays quick while a megabyte goes up a stream', async () => {
    const c = await netHost()
    const before = model.connections()
    c.keepStreamLane(true)
    await waitFor(() => c.streamLaneUp)
    expect(model.connections()).toBe(before + 1)
    const laneConn = before
    const lane = daemon.getCommandHistoryFor('stream.lane')
    expect(lane).toHaveLength(1)

    const stream = await c.openStream('follower', 'web')
    expect(daemon.getCommandHistoryFor('stream.open').map((x) => x.connIndex)).toEqual([lane[0].connIndex])
    const sent = writeAll(stream, MB)
    // The megabyte is five seconds of the uplink; the ping rides another connection, behind nothing.
    const path = await pingPath(c, sent, laneConn)
    expect(path.ahead).toBeLessThan(PIECE)
    expect(path.beat).toBe(true)
    await sent
    stream.destroy()
  }, 30_000)

  it('sends its whole host copy unbound on the bulk socket, a connection of its own', async () => {
    const c = await netHost()
    expect((c as unknown as Priv).sliceRidesOwnBulk()).toBe(true)
    // About a megabyte that gzip cannot shrink, as a copy's text.
    const sliceGz = gzipSync(Buffer.from(JSON.stringify({ v: 1, home: '/h', hash: 'h1', asOf: 1, host: 'netbox', sessions: [], tasks: [], requests: [], pad: randomBytes(700 * 1024).toString('base64') }))).toString('base64')
    const copy = c.send('host.slice', { sliceGz, bind: false }, 60_000)
    const path = await pingPath(c, copy, 1)
    expect(path.ahead).toBeLessThan(PIECE)
    expect(path.beat).toBe(true)
    await copy
    const sent = daemon.getCommandHistoryFor('host.slice').filter((x) => x.payload.bind === false)
    expect(sent.map((x) => x.connIndex)).toEqual([1])
  }, 30_000)

  it('keeps the copy bound on the session socket while its bulk socket is down', async () => {
    const c = await netHost()
    expect(daemon.killClient(1)).toBe(true)
    await waitFor(() => !c.bulkChannelActive)
    expect((c as unknown as Priv).sliceRidesOwnBulk()).toBe(false)
  }, 30_000)

  it('with a daemon that has no stream-lane-v1, gets no lane: its streams ride the session socket', async () => {
    const c = await netHost({ omit: ['stream-lane-v1'] })
    const before = model.connections()
    // A lane is made at once when it is (ensureLane): none now means none.
    c.keepStreamLane(true)
    expect((c as unknown as { lane: unknown }).lane).toBeNull()
    expect(c.streamLaneUp).toBe(false)
    expect(model.connections()).toBe(before)
    const stream = await c.openStream('follower', 'web')
    expect(daemon.getCommandHistoryFor('stream.open').map((x) => x.connIndex)).toEqual([0])
    // What the lane is for: on the one connection a ping waits behind the stream's bytes in flight
    // (a stream's window, link-window.ts), many pieces of the uplink.
    const sent = writeAll(stream, MB)
    const path = await pingPath(c, sent, SESSION)
    expect(path.ahead).toBeGreaterThanOrEqual(8 * PIECE)
    await sent
    stream.destroy()
  }, 30_000)
})

describe('a host dialled straight to a URL', () => {
  it('still gets no lane', async () => {
    daemon = await createMockDaemon()
    model = await netForwardModel(daemon.port, { bytesPerSec: UPLINK })
    conn = new DaemonConnection('direct-box', { hostname: '127.0.0.1', user: undefined, port: undefined })
    await conn.connectDirect(`ws://127.0.0.1:${model.port}`)
    await waitFor(() => conn.bulkChannelActive)
    conn.keepStreamLane(true)
    expect((conn as unknown as { lane: unknown }).lane).toBeNull()
    expect(conn.streamLaneUp).toBe(false)
    expect((conn as unknown as Priv).sliceRidesOwnBulk()).toBe(false)
  }, 30_000)
})
