/**
 * `?known=<digest>&delta=1` on GET /api/v1/tasks/:id/threads: a list that changed since the answer the
 * page holds comes back as the threads that changed and the order of all of them, never whole
 * (2026-12-23: one node's list was 3.5 MB, and in twenty minutes 46 of its 165 reads sent all of it
 * for a thread or two that moved; the server made and the page parsed the rest for nothing).
 *
 *   { digest, base, order: [every thread's id], threads: [the changed ones, whole], ...the other fields }
 *
 * `base` is the digest the client sent. The server keeps, for the last BASES_MAX answers, each thread's
 * own digest (never its words). A client whose answer is not among them (this server just started), an
 * id listed twice, or a thread with no id: the whole answer, as without `delta`.
 *
 * The digest here is over the threads' digests, in order, and the other fields, so it is no digest of
 * the bytes sent (threads-known-digest.ts); one client reads one form, and a digest of the other form
 * is only one this server does not know: a whole answer, never a wrong one.
 */
import type { Request, Response } from 'express'
import { log } from '../../logging/index.js'
import { KNOWN_PARAM, answerDigest } from './threads-known-digest.js'

export const DELTA_PARAM = 'delta'
/**
 * Answers whose threads' digests are kept: about 40 KB for a list of 400, most lists a few threads. A page
 * holds up to 40 lists (web/src/api/org-threads.ts HELD_MAX) and reads them all again on one reconnect,
 * each read of a changed list keeping two, its base and the new one: fewer than 80 answered them whole.
 */
export const BASES_MAX = 128

const bases = new Map<string, ReadonlyMap<string, string>>()

/** The answer for a client that holds `known`: unchanged, what changed, or whole with its digest; null when the list cannot be told apart by id. */
export function deltaAnswer(body: Readonly<Record<string, unknown>>, known: string): Record<string, unknown> | null {
  const { threads, ...rest } = body
  if (!Array.isArray(threads) || 'digest' in body) return null
  const rows = new Map<string, string>()
  for (const t of threads as Array<{ id?: unknown } | null>) {
    if (typeof t?.id !== 'string' || rows.has(t.id)) return null
    rows.set(t.id, answerDigest(JSON.stringify(t)))
  }
  const digest = `d${answerDigest(JSON.stringify([rest, [...rows]]))}`
  const base = bases.get(known)
  bases.delete(digest)
  bases.set(digest, rows)
  if (digest === known) return { unchanged: true, digest }
  if (base) {
    // The client moves on to this answer; another page may still hold the one before.
    bases.delete(known); bases.set(known, base)
  }
  while (bases.size > BASES_MAX) bases.delete(bases.keys().next().value as string)
  if (!base) return { digest, ...body }
  return { digest, base: known, order: [...rows.keys()], ...rest, threads: threads.filter((t: { id: string }) => base.get(t.id) !== rows.get(t.id)) }
}

/** Under `known` and `delta=1`, a list's answer is sent as deltaAnswer says; every other answer is left as it is. */
export function answerDeltaWhenAsked(req: Request, res: Response): void {
  const known = req.query[KNOWN_PARAM]
  // A machine that reads its answers in its own terms (host-terms-at-exit.ts) rewrites them after this: whole.
  if (req.method !== 'GET' || typeof known !== 'string' || req.query[DELTA_PARAM] !== '1' || res.locals.hostTermsAtExit) return
  const json = res.json.bind(res)
  res.json = ((body?: unknown) => {
    if (res.statusCode !== 200 || !body || typeof body !== 'object' || Array.isArray(body)) return json(body)
    let answer: unknown = null
    // Never an error of its own: the answer as it is.
    try { answer = deltaAnswer(body as Record<string, unknown>, known) } catch (err) {
      log.web.warn('threads delta failed: answered whole', { error: err instanceof Error ? err.message : String(err) })
    }
    return json(answer ?? body)
  }) as Response['json']
}

export function _resetThreadsDeltaForTesting(): void { bases.clear() }
