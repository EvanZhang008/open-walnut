/**
 * `?known=<digest>&delta=1` on GET /api/v1/tasks/:id/threads: a list that changed since the answer the
 * page holds comes back as the threads that changed and the order of all of them, never whole
 * (2026-12-23: one node's list was 3.5 MB, and in twenty minutes 46 of its 165 reads sent all of it
 * for a thread or two that moved; the server made and the page parsed the rest for nothing).
 *
 *   { digest, base, order: [every thread's id], threads: [the changed ones, whole], ...the other fields }
 *
 * `base` is the digest the client sent. The server keeps, for the last BASES_MAX answers, each thread's
 * own digest (never its words). A client whose answer is not among them (this server just started) and
 * whose threads are not the ones listed now, an id listed twice, or a thread with no id: the whole
 * answer, as without `delta`.
 *
 * `&each=1` beside it: a fact of the node that its own stored threads all carry (`cards_read`, the count of
 * its written turn ends) is sent once, as `each: { cards_read: ... }`, and changing it sends no thread
 * (2026-12-24: it moved at every turn end, and a list of 159 threads, 4.2 MB, went whole about once a
 * minute). The page puts it on each thread that has the field. A page that does not ask for `each`
 * reads the threads whole, as before.
 *
 * The digest here has two parts, the threads' digests in order and the other fields, so the same threads
 * are told from the client's own digest, with nothing kept (2026-12-28: a restart moved the count alone,
 * and each node's list, 4.9 MB, went whole for it). It is no digest of
 * the bytes sent (threads-known-digest.ts); one client reads one form, and a digest of the other form
 * is only one this server does not know: a whole answer, never a wrong one.
 */
import type { Request, Response } from 'express'
import { log } from '../../logging/index.js'
import { KNOWN_PARAM, answerDigest } from './threads-known-digest.js'

export const DELTA_PARAM = 'delta'
export const EACH_PARAM = 'each'
/**
 * Answers whose threads' digests are kept: about 40 KB for a list of 400, most lists a few threads. A page
 * holds up to 40 lists (web/src/api/org-threads.ts HELD_MAX) and reads them all again on one reconnect,
 * each read of a changed list keeping two, its base and the new one: fewer than 80 answered them whole.
 */
export const BASES_MAX = 128

const bases = new Map<string, ReadonlyMap<string, string>>()

/**
 * The fields that hold one object for all: every thread that has the field has the very same object
 * there (by reference, never only an equal one), and more than one thread has it.
 */
function fieldsOfEach(threads: ReadonlyArray<Readonly<Record<string, unknown>>>): Record<string, unknown> {
  const seen = new Map<string, { value: object; n: number } | null>()
  for (const t of threads) {
    for (const [key, value] of Object.entries(t)) {
      if (value === undefined) continue
      const at = seen.get(key)
      if (at === null) continue
      if (typeof value !== 'object' || value === null || (at && at.value !== value)) seen.set(key, null)
      else if (at) at.n += 1
      else seen.set(key, { value, n: 1 })
    }
  }
  return Object.fromEntries([...seen].flatMap(([key, at]) => (at && at.n > 1 ? [[key, at.value]] : [])))
}

/** The answer for a client that holds `known`: unchanged, what changed, or whole with its digest; null when the list cannot be told apart by id. */
export function deltaAnswer(body: Readonly<Record<string, unknown>>, known: string, opts: { each?: boolean } = {}): Record<string, unknown> | null {
  const { threads, ...rest } = body
  if (!Array.isArray(threads) || 'digest' in body) return null
  const each = opts.each ? fieldsOfEach(threads.filter((t) => !!t && typeof t === 'object')) : {}
  const shared = Object.keys(each)
  // A thread's own digest says which of those fields it has, not what they hold: that is `each`'s.
  const ownText = (t: Readonly<Record<string, unknown>>): string => {
    const has = shared.filter((k) => t[k] !== undefined)
    return JSON.stringify(has.length ? [has, { ...t, ...Object.fromEntries(has.map((k) => [k, undefined])) }] : t)
  }
  const rows = new Map<string, string>()
  for (const t of threads as Array<{ id?: unknown } | null>) {
    if (typeof t?.id !== 'string' || rows.has(t.id)) return null
    rows.set(t.id, answerDigest(ownText(t)))
  }
  const same = `d${answerDigest(JSON.stringify([...rows]))}~`
  const digest = `${same}${answerDigest(JSON.stringify(shared.length ? [rest, each] : [rest]))}`
  const base = bases.get(known) ?? (known.startsWith(same) ? rows : undefined)
  bases.delete(digest)
  bases.set(digest, rows)
  if (digest === known) return { unchanged: true, digest }
  if (base) {
    // The client moves on to this answer; another page may still hold the one before.
    bases.delete(known); bases.set(known, base)
  }
  while (bases.size > BASES_MAX) bases.delete(bases.keys().next().value as string)
  if (!base) return { digest, ...body }
  return { digest, base: known, order: [...rows.keys()], ...rest, ...(shared.length ? { each } : {}), threads: threads.filter((t: { id: string }) => base.get(t.id) !== rows.get(t.id)) }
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
    try { answer = deltaAnswer(body as Record<string, unknown>, known, { each: req.query[EACH_PARAM] === '1' }) } catch (err) {
      log.web.warn('threads delta failed: answered whole', { error: err instanceof Error ? err.message : String(err) })
    }
    return json(answer ?? body)
  }) as Response['json']
}

export function _resetThreadsDeltaForTesting(): void { bases.clear() }
