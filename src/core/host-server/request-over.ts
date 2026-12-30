/**
 * One HTTP request to the server on a host, over a byte stream its daemon relays
 * (HostServerHost.openStream), answered as a fetch Response: the copy target's
 * `/bridge/replica` (manager.ts), the session calls of a host that runs its own
 * sessions (session-channel/leader-links.ts), the leader switch's witness calls to
 * a host's `/host-api/witness/*` (leader/switch/witness-transport.ts), and the leader
 * relay's requests (leader/switch/leader-relay.ts).
 *
 * Its wait is bounded here, by its own timer: http.request's `timeout` option never fires on
 * a stream handed over already connected (`createConnection`), so a peer that takes the
 * stream and never answers would hold the caller for good. The bound is IDLE time, `timeoutMs`
 * with nothing moving: it restarts whenever the stream took another piece of the request body
 * (written in 64 KB pieces, each one's write callback: a runtime may report one big write as
 * pending until all of it is gone), the body is all written, or a part of the answer comes. A
 * long upload or answer that keeps moving is not cut by it; a stalled one is, its stream destroyed.
 * A second bound holds the whole call to TOTAL_FACTOR times `timeoutMs` (a peer that drips a byte
 * just inside the idle bound would otherwise hold it for good): ten minutes for the copy target's
 * 60 s, well past any batch it sends (256 KB at most); 100 s for the relay's 10 s job polls.
 * (tests/host-server/request-over.test.ts, whose guard keeps every such call on this bound.)
 */
import http from 'node:http'
import type { Duplex } from 'node:stream'
import { meterRemoteWait, streamHostOf } from '../remote-wait.js'

/** A request body's piece: the unit of movement the idle bound sees. */
const PIECE = 64 * 1024

/** The whole call's bound, as a multiple of its idle bound. */
export const TOTAL_FACTOR = 10

/** The errors that are this module's own bounds: the peer kept the stream and said nothing in time. */
const bounded = new WeakSet<object>()
/** Whether `err` is requestOver's own bound running out, not the stream ending under the request. */
export const endedByBound = (err: unknown): boolean => !!err && typeof err === 'object' && bounded.has(err)

/**
 * One HTTP request to the host server over a stream, answered as a fetch Response. `headers`: the
 * request's own (a plugin route forwarded as it was asked, core/plugins/backend-forward.ts); absent,
 * a body is JSON. Its whole time, the answer's body included, is a wait on that host (core/remote-wait.ts),
 * under the host its opener named (DaemonConnection.openStream).
 */
export function requestOver(stream: Duplex, method: string, route: string, body: Buffer | null, timeoutMs: number, headers?: Record<string, string>): Promise<Response> {
  return meterRemoteWait(streamHostOf(stream), () => requestOverNow(stream, method, route, body, timeoutMs, headers))
}

function requestOverNow(stream: Duplex, method: string, route: string, body: Buffer | null, timeoutMs: number, headers?: Record<string, string>): Promise<Response> {
  // Closed between its open and this call (the caller awaited something): http would hear no close
  // and wait its whole bound for an answer.
  if (stream.destroyed) return Promise.reject(stream.errored ?? new Error('the stream to the host server closed before the request was written'))
  return new Promise((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = (fn: () => void): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (whole) clearTimeout(whole)
      fn()
    }
    const say = (ms: number) => (ms < 1_000 ? `${ms} ms` : `${Math.round(ms / 1000)}s`)
    const cut = (why: string): void => {
      finish(() => {
        const err = new Error(why)
        bounded.add(err)
        req.destroy(err)
        stream.destroy()
        reject(err)
      })
    }
    const idle = (): void => cut(`the host server did not answer within ${say(timeoutMs)}`)
    const whole = Number.isFinite(timeoutMs)
      ? setTimeout(() => cut(`the host server did not finish its answer within ${say(timeoutMs * TOTAL_FACTOR)}`), Math.max(1, timeoutMs * TOTAL_FACTOR))
      : null
    whole?.unref?.()
    function moved(): void {
      if (settled || !Number.isFinite(timeoutMs)) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(idle, Math.max(1, timeoutMs))
      timer.unref?.()
    }
    const req = http.request({
      method, path: route,
      headers: { ...(headers ?? {}), host: 'host-server', ...(body ? { ...(headers ? {} : { 'content-type': 'application/json' }), 'content-length': body.length } : {}) },
      createConnection: () => stream,
    } as http.RequestOptions, (res) => {
      moved()
      const parts: Buffer[] = []
      res.on('data', (c: Buffer) => { parts.push(c); moved() })
      res.on('end', () => {
        const headers = new Headers()
        for (const [k, v] of Object.entries(res.headers)) if (typeof v === 'string') headers.set(k, v)
        finish(() => resolve(new Response(Buffer.concat(parts), { status: res.statusCode ?? 502, headers })))
      })
      res.on('error', (err) => finish(() => reject(err)))
    })
    req.on('finish', moved)
    req.on('error', (err) => finish(() => reject(err)))
    moved()
    if (!body || body.length <= PIECE) { req.end(body ?? undefined); return }
    // Piece by piece, the next once the stream took the last: each one taken is movement.
    let at = 0
    const next = (): void => {
      if (settled) return
      if (at >= body.length) { req.end(); return }
      const piece = body.subarray(at, at + PIECE)
      at += piece.length
      req.write(piece, (err) => { if (!err) { moved(); next() } })
    }
    next()
  })
}
