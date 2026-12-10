/**
 * A model of a walnut-net forward port on a thin uplink: every TCP connection to it is a stream of
 * its own (native/walnut-net node.rs `forward`: one QUIC bi-stream per connection), and all of them
 * share one uplink of `bytesPerSec`. Each connection's bytes go in order; the connections take
 * turns, a piece at a time, as QUIC schedules streams of one connection. Bytes coming back pass at
 * once (the downlink is not what is measured).
 *
 * So a frame behind a megabyte on the same connection waits for the megabyte, and a frame on
 * another connection does not: what the leader gains by giving a host network machine's bulk
 * bytes and streams connections of their own.
 */
import net from 'node:net'

export interface NetForwardModel {
  port: number
  /** Connections made to the port so far. */
  connections(): number
  /** Bytes the `n`th connection made (0 the first) has waiting for the uplink now; 0 once it closed. */
  queued(n: number): number
  close(): Promise<void>
}

export async function netForwardModel(targetPort: number, o: { bytesPerSec: number; pieceBytes?: number; tickMs?: number }): Promise<NetForwardModel> {
  const piece = o.pieceBytes ?? 4 * 1024
  const tickMs = o.tickMs ?? 10
  interface Lane { id: number; queue: Buffer[]; up: net.Socket; client: net.Socket }
  const lanes: Lane[] = []
  const sockets = new Set<net.Socket>()
  let made = 0
  let turn = 0
  let credit = 0

  const server = net.createServer((client) => {
    const up = net.connect(targetPort, '127.0.0.1')
    const lane: Lane = { id: made++, queue: [], up, client }
    lanes.push(lane)
    sockets.add(client); sockets.add(up)
    const end = () => {
      client.destroy(); up.destroy()
      sockets.delete(client); sockets.delete(up)
      const i = lanes.indexOf(lane)
      if (i >= 0) lanes.splice(i, 1)
    }
    client.on('error', end).on('close', end)
    up.on('error', end).on('close', end)
    up.pipe(client)
    client.on('data', (chunk: Buffer) => { lane.queue.push(chunk) })
  })

  // The uplink: each tick hands out its bytes a piece at a time, one connection after another.
  const timer = setInterval(() => {
    credit = Math.min(credit + (o.bytesPerSec * tickMs) / 1000, o.bytesPerSec)
    let idle = 0
    while (credit >= 1 && lanes.length > 0 && idle < lanes.length) {
      const lane = lanes[turn++ % lanes.length]
      if (lane.queue.length === 0) { idle++; continue }
      idle = 0
      let buf = lane.queue.shift()!
      const n = Math.min(buf.length, piece, Math.floor(credit))
      if (n <= 0) { lane.queue.unshift(buf); break }
      if (n < buf.length) { lane.queue.unshift(buf.subarray(n)); buf = buf.subarray(0, n) }
      credit -= n
      lane.up.write(buf)
    }
    if (lanes.every((l) => l.queue.length === 0)) credit = Math.min(credit, piece)
  }, tickMs)
  timer.unref?.()

  const port = await new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port)))
  return {
    port,
    connections: () => made,
    queued: (n: number) => lanes.find((l) => l.id === n)?.queue.reduce((sum, b) => sum + b.length, 0) ?? 0,
    close: () => new Promise<void>((resolve) => {
      clearInterval(timer)
      for (const s of sockets) s.destroy()
      server.close(() => resolve())
    }),
  }
}
