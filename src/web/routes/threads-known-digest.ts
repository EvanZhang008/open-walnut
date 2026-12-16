/**
 * `?known=<digest>` on GET /api/v1/tasks/:id/threads: the web's Threads poll sends the digest of the
 * answer it holds, and an answer whose bytes are the same comes back as `{ unchanged: true, digest }`
 * (2026-12-15: a busy node's list was 3.8 MB, read 70 times in ten minutes after a wake, each time
 * stringified, gzipped, sent and parsed whole by the page for nothing new).
 *
 * The digest (answerDigest) is over the answer's text exactly as it leaves this server: express's res.json
 * serializes the body (after every wrapper of res.json: shapeAnswer, a host replica's words) and
 * hands the text to res.send, and that call is the one wrapped here. So any change of any field
 * changes the digest, and a restart, or another server answering the same data, gives the same one.
 *
 * Opt-in only: a read without `known` (the phone, an agent, an older page) leaves res.send as it is,
 * so its bytes are what they always were. `known=` (empty) is a first read that wants a digest. The
 * full answer carries it as its first field (`"digest"`), the rest of the text unchanged after it.
 * An error, or an answer that is no JSON object, goes as it is.
 */
import { createHash } from 'node:crypto'
import type { Request, Response } from 'express'
import { log } from '../../logging/index.js'

export const KNOWN_PARAM = 'known'

type BunHash = { hash?: { xxHash3?: unknown } }

/**
 * The digest of one answer's text: its length and a 64-bit hash of it, `<length>.<hash>`. Under
 * Bun (every Walnut server) XXH3, about 0.6 ms for a 3.8 MB answer on a Mac, a fifth of the
 * JSON.stringify that made the text (SHA-256 measured 2 ms there and 18 to 27 ms on a loaded Linux
 * host, past the stringify); elsewhere SHA-256. Two servers on different runtimes only disagree,
 * and a disagreement is a whole answer, never a wrong one.
 */
export function answerDigest(text: string): string {
  const xxHash3 = (globalThis as { Bun?: BunHash }).Bun?.hash?.xxHash3
  const hash = typeof xxHash3 === 'function'
    ? (xxHash3 as (t: string) => bigint | number)(text).toString(36)
    : createHash('sha256').update(text, 'utf8').digest('base64url')
  return `${text.length}.${hash}`
}

/**
 * What a client holding `known` is sent for the answer `text` (a JSON object's text). An answer that
 * already has a key named `digest` anywhere (an unescaped `"digest":` is only ever a key) goes as it
 * is: the client reads it as an older server's, whole, never a digest that is not this one.
 */
export function knownAnswerText(text: string, known: string): string {
  if (text.includes('"digest":')) return text
  const digest = answerDigest(text)
  if (digest === known) return JSON.stringify({ unchanged: true, digest })
  const head = `{"digest":${JSON.stringify(digest)}`
  return /^\{\s*\}$/.test(text) ? `${head}}` : `${head},${text.slice(1)}`
}

/** Under `?known=`, the answer's text is sent as knownAnswerText says; without it nothing changes. */
export function answerUnchangedWhenKnown(req: Request, res: Response): void {
  const known = req.query[KNOWN_PARAM]
  if (typeof known !== 'string') return
  const send = res.send.bind(res)
  res.send = ((body?: unknown) => {
    const json = String(res.get('Content-Type') ?? '').includes('json')
    if (typeof body !== 'string' || res.statusCode !== 200 || !json || !body.startsWith('{')) return send(body)
    let text: string
    // Never an error of its own: the answer as it is (the client reads it whole, as an older server's).
    try { text = knownAnswerText(body, known) } catch (err) {
      log.web.warn('threads known digest failed: answered whole', { error: err instanceof Error ? err.message : String(err) })
      text = body
    }
    return send(text)
  }) as Response['send']
}
