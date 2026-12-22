/**
 * The JSON answer of a host's session routes (host-routes.ts), gzipped for a caller that takes it.
 *
 * A read's answer is a transcript's text, often over the 256 KiB a stream sends before its far end
 * acknowledged (lib/link-window.ts): past that the answer waited for acknowledgements to cross the
 * link, one more round trip or two (2026-12-22: no answer of 200,000 characters or more crossed in
 * under 227 ms on a link whose small answers took 68). Packed, fewer bytes cross and fewer windows
 * are waited for. The packing runs on zlib's own threads, at its fastest level: its time is the
 * read's (it counts in the leader's `backMs`, host-history-delta.ts), the event loop's none of it.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { gzip } from 'node:zlib'
import { ZLIB_CHUNK } from '../../lib/gunzip-capped.js'

/** An answer of this many characters or more (16 KiB) goes gzipped to a caller that says it takes gzip. */
export const GZIP_ANSWER_MIN_CHARS = 16 * 1024

/** Did the request name gzip among the encodings it takes (`accept-encoding`; one with `q=0` did not)? */
export function takesGzip(req: IncomingMessage): boolean {
  return String(req.headers['accept-encoding'] ?? '').split(',').some((part) => {
    const [name, ...params] = part.split(';').map((s) => s.trim().toLowerCase())
    return name === 'gzip' && !params.some((p) => /^q=0(\.0*)?$/.test(p))
  })
}

/**
 * Answer `body` as JSON. `req`: the request answered, when its caller may be sent the answer
 * gzipped (leader-links.ts requestOverStream asks for it); null: always plain (an answer no leader
 * unpacks: the credential and door routes, a refusal before the request was read).
 */
export function sendJson(res: ServerResponse, status: number, body: unknown, req: IncomingMessage | null): void {
  const text = JSON.stringify(body)
  const head = { 'content-type': 'application/json', 'cache-control': 'no-store' }
  const plain = (): void => {
    res.writeHead(status, { ...head, 'content-length': Buffer.byteLength(text) })
    res.end(text)
  }
  if (!req || text.length < GZIP_ANSWER_MIN_CHARS || !takesGzip(req)) { plain(); return }
  gzip(text, { level: 1, chunkSize: ZLIB_CHUNK }, (err, packed) => {
    try {
      if (res.destroyed || res.headersSent) return
      if (err) { plain(); return }
      res.writeHead(status, { ...head, 'content-encoding': 'gzip', 'content-length': packed.length })
      res.end(packed)
    } catch { /* the caller went away */ }
  })
}
