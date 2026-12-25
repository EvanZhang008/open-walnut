/**
 * The companion's forward on a stream ('bridge-stream-v1', replica plan WP13;
 * the Mac's half is stream-door.ts). While the Mac answers and its daemon says
 * it can, a phone's /api/v1 call goes to the Mac as bytes on a stream through
 * that daemon's bridge, instead of one `server.http` JSON frame: no size cap
 * either way, and the reply streams back as it comes.
 *
 * The request is written on the stream as an ordinary HTTP request (the
 * stream is its socket, as in src/host-server/proxy.ts), with only the headers
 * policy.ts lets cross: the phone's token and every Walnut caller header stay
 * here. The outcome is the same ladder proxy.ts reads for server.http: a stream
 * that never opened was never sent; a call the Mac's door refused ran nothing;
 * a request written with no answer in time may have been applied.
 */

import http from 'node:http'
import type { Duplex } from 'node:stream'
import type { Request, Response } from 'express'
import { acceptEncodingOf, contentEncodingOf, forwardRequestHeaders, forwardResponseHeaders } from './policy.js'
import { FORWARD_FAILED_HEADER, FORWARD_REFUSED_HEADER } from './stream-door.js'
import { SERVER_PLATFORM_HEADER } from '../../core/own-machine.js'
import { noteLeaderMachine } from '../../core/replication/needs-leader.js'
import { isPublicCall } from '../middleware/auth.js'

/**
 * Pass on the headers of an answer the leader wrote (`headers`: those policy.ts lets cross; `status`:
 * its code). Its platform header is the answer's, never this server's own, and this server's own
 * words follow it from now on (needs-leader.ts noteLeaderMachine). Only an answer that names one
 * moves them: a leader names its platform on every answer it accepted, a Mac too, so an answer that
 * names none comes from an older leader (or a refusal, 401 or 403) and says nothing new; the words
 * stay as last known (a Mac until told otherwise). Both ways an answer comes back (a server.http
 * frame, proxy.ts; a stream, below) pass theirs on here.
 */
export function passLeaderHeaders(req: Request, res: Response, headers: Record<string, unknown>, status: number): void {
  res.removeHeader(SERVER_PLATFORM_HEADER)
  const platform = headers[SERVER_PLATFORM_HEADER]
  // A call that needs no credential gets no platform from any server (auth.ts isPublicCall): its
  // answer says nothing of the leader's machine.
  const apiPath = req.originalUrl.split('?')[0].replace(/^\/api(?=\/)/, '')
  const named = typeof platform === 'string' && platform.trim() ? platform.trim() : null
  if (named && status !== 401 && status !== 403 && !isPublicCall(req.method, apiPath)) noteLeaderMachine({ platform: named })
  for (const [k, v] of Object.entries(headers)) {
    if (typeof v === 'string') res.setHeader(k, v)
  }
}

export type StreamOutcome =
  /** The Mac's answer was passed on (status, headers, body as it streams). */
  | { kind: 'answered'; status: number }
  /** No stream: nothing reached the Mac. `slow`: the daemon or the Mac did not answer the open in time. */
  | { kind: 'not-sent'; slow: boolean; message: string }
  /** The Mac's door refused it before any route ran. */
  | { kind: 'refused'; status: number }
  /** The request went out and no answer came in time (or the stream broke before one). */
  | { kind: 'unanswered'; message: string }
  /**
   * The phone left before the Mac answered (it cancelled the call, or its connection
   * dropped): the call was cut on this side, so it says nothing about the Mac.
   */
  | { kind: 'caller-gone' }

export interface StreamForwardInput {
  req: Request
  res: Response
  method: string
  /** The JSON body as it arrived, re-serialized (proxy.ts bodyOf), or null. */
  body: Buffer | null
  timeoutMs: number
  open: () => Promise<Duplex>
}

/** Forward one call; resolves once the answer started (or the call is known not answered). */
export function forwardOnStream(input: StreamForwardInput): Promise<StreamOutcome> {
  const { req, res, method, body, timeoutMs } = input
  const started = Date.now()
  return new Promise<StreamOutcome>((resolve) => {
    let settled = false
    let callerGone = false
    const done = (o: StreamOutcome) => { if (!settled) { settled = true; clearTimeout(timer); resolve(o) } }
    let stream: Duplex | null = null
    let up: http.ClientRequest | null = null
    const timer = setTimeout(() => {
      if (!up) {
        done({ kind: 'not-sent', slow: true, message: `no stream to the Mac within ${timeoutMs} ms` })
        stream?.destroy()
        return
      }
      done({ kind: 'unanswered', message: `no answer within ${timeoutMs} ms` })
      up.destroy()
    }, timeoutMs)
    timer.unref?.()

    // A phone that went away takes its call with it, from the first moment: one that leaves
    // while the stream still opens has already fired 'close' by the time the request exists.
    // That cut is this side's, never the Mac's silence (2026-11-08: the phone cancelled a
    // session's controls read, the cut read as "the Mac did not answer", and the Threads read
    // right after it was refused here with "could not get them from the primary").
    res.on('close', () => {
      if (res.writableFinished) return
      if (!settled) callerGone = true
      up?.destroy()
      if (!up) stream?.destroy()
      if (!settled) done({ kind: 'caller-gone' })
    })
    if (res.destroyed || res.closed) { done({ kind: 'caller-gone' }); return }
    input.open().then((s) => {
      stream = s
      if (settled) { s.destroy(); return }
      const headers: http.OutgoingHttpHeaders = { ...forwardRequestHeaders(req.headers), ...acceptEncodingOf(req.headers), host: 'primary' }
      if (body) headers['content-length'] = String(body.byteLength)
      up = http.request({ method, path: req.originalUrl, headers, createConnection: () => s } as http.RequestOptions)
      up.on('response', (answer) => {
        if (settled) { answer.resume(); s.destroy(); return }
        const code = answer.statusCode ?? 502
        if (answer.headers[FORWARD_REFUSED_HEADER] === '1') {
          answer.resume()
          answer.on('end', () => s.destroy())
          done({ kind: 'refused', status: code })
          return
        }
        if (answer.headers[FORWARD_FAILED_HEADER] === '1') {
          // The Mac's door could not reach its own route (its listener closing): the call
          // may have started there, so it is unanswered, as a server.http frame with no reply.
          answer.resume()
          answer.on('end', () => s.destroy())
          done({ kind: 'unanswered', message: 'the Mac could not reach its own route' })
          return
        }
        res.status(code)
        passLeaderHeaders(req, res, forwardResponseHeaders(answer.headers), code)
        for (const [k, v] of Object.entries(contentEncodingOf(answer.headers))) res.setHeader(k, v)
        const len = answer.headers['content-length']
        if (typeof len === 'string' && /^\d+$/.test(len)) res.setHeader('Content-Length', len)
        res.setHeader('X-Walnut-Answered-By', 'primary')
        done({ kind: 'answered', status: code })
        answer.pipe(res)
        answer.on('error', () => res.destroy())
        answer.on('end', () => s.destroy())
      })
      up.on('error', (err) => {
        if (settled) { if (!res.writableFinished) res.destroy(); return }
        done(callerGone ? { kind: 'caller-gone' } : { kind: 'unanswered', message: err.message })
      })
      if (body) up.end(body)
      else up.end()
    }, (err: Error) => {
      done({ kind: 'not-sent', slow: /^no answer from the /.test(err.message) || Date.now() - started >= timeoutMs, message: err.message })
    })
  })
}
