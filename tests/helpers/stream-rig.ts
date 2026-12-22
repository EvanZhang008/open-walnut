/**
 * A leader's link to a host's daemon and that daemon's link to the host's server, in memory: the
 * daemon's real pair table (stream-relay-core.ts) between two real stream endpoints (link-stream.ts).
 * Frames wait in four queues (leader to daemon, daemon to leader, daemon to host server, host
 * server to daemon) and move only when the test says so: a test counts how often a link was
 * crossed, never how long it took.
 */
import type { Duplex } from 'node:stream'
import { createStreamRelay } from '../../src/providers/stream-relay-core.js'
import { createStreamEndpoint, type IncomingStreamInfo, type StreamEndpoint } from '../../src/lib/link-stream.js'
import { EARLY_DATA_STREAM_PURPOSES } from '../../src/providers/ssh-upload-budget.js'

type Frame = Record<string, unknown>
type Link = { name: 'leader' | 'server'; ep: StreamEndpoint | null }
type Queue = 'leader>daemon' | 'daemon>leader' | 'daemon>server' | 'server>daemon'

export function streamRig(opts: {
  /** The daemon holds early data (the capability the leader read in its hello). */
  early?: boolean
  accept?: (info: IncomingStreamInfo) => ((s: Duplex) => void) | null | Promise<((s: Duplex) => void) | null>
  openTimeoutMs?: number
} = {}) {
  const q: Record<Queue, Frame[]> = { 'leader>daemon': [], 'daemon>leader': [], 'daemon>server': [], 'server>daemon': [] }
  /** Every frame that crossed, by its queue: `leader>daemon stream.open`. */
  const crossed: string[] = []
  const leader: Link = { name: 'leader', ep: null }
  const server: Link = { name: 'server', ep: null }
  const relay = createStreamRelay<Link>({
    send: (link, ev, data) => { q[link === leader ? 'daemon>leader' : 'daemon>server'].push({ ev, ...data }) },
    log: () => {},
  })
  leader.ep = createStreamEndpoint({
    send: (frame) => { q['leader>daemon'].push(frame) },
    openTimeoutMs: opts.openTimeoutMs ?? 5_000,
    openWhileHearingMs: 0,
    ...(opts.early ? { earlyData: (purpose: string) => EARLY_DATA_STREAM_PURPOSES.has(purpose) } : {}),
  })
  server.ep = createStreamEndpoint({ send: (frame) => { q['server>daemon'].push(frame) }, accept: opts.accept ?? (() => null) })
  /** Everything waiting in `name` now is delivered; what that sets off waits in its own queue. */
  const deliver = (name: Queue): number => {
    const frames = q[name].splice(0)
    for (const frame of frames) {
      crossed.push(`${name} ${String(frame.cmd ?? frame.ev)}`)
      if (name === 'daemon>leader') leader.ep!.handle(frame)
      else if (name === 'daemon>server') server.ep!.handle(frame)
      else {
        const from = name === 'leader>daemon' ? leader : server
        const cmd = String(frame.cmd)
        if (cmd === 'stream.open') relay.open(from, frame.sid, from === leader ? server : null, { from: 'primary', ...(typeof frame.purpose === 'string' ? { purpose: frame.purpose } : {}) }, 'nobody there')
        else relay.frame(from, cmd.slice('stream.'.length), frame)
      }
    }
    return frames.length
  }
  /** Let streams and promises settle (a write's callback, an awaited open), without moving a frame. */
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise<void>((r) => setImmediate(r)) }
  /** Move frames until none waits anywhere. */
  const drain = async () => {
    for (let round = 0; round < 200; round++) {
      await settle()
      let moved = 0
      for (const name of Object.keys(q) as Queue[]) moved += deliver(name)
      if (moved === 0) return
    }
    throw new Error('frames never stopped moving')
  }
  /** Move frames until `work` ends (a request whose far end answers in its own time). */
  const run = async <T>(work: Promise<T>): Promise<T> => {
    let over = false
    work.then(() => { over = true }, () => { over = true })
    for (let round = 0; !over; round++) {
      if (round > 2_000) throw new Error('the work never ended')
      await settle()
      for (const name of Object.keys(q) as Queue[]) deliver(name)
    }
    return work
  }
  /** Where `line` first crossed, in the order of all crossings (-1: never). */
  const firstAt = (line: string, from = 0) => crossed.indexOf(line, from)
  return { q, crossed, relay, leader, server, deliver, settle, drain, run, firstAt }
}
