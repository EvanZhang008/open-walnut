/**
 * The one exit of every answer to an agent for the threads a task keeps private (core/org/thread-kept-read.ts has the
 * rule): what the threads kept from the caller's task are is read before the route runs, so the JSON answer is cut
 * synchronously as it is written. He on his page reads everything and is never cut. Answers that do not go through
 * res.json (a stream, a file, res.send of text) are listed in tests/core/org/kept-exit-guard.test.ts with the reason
 * they carry no thread.
 *
 * The reader stays known to the work the request runs only until its response ends (keptNow): a timer or a promise
 * that outlives the call cuts nothing, as no answer goes out from there.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import type { NextFunction, Request, Response } from 'express'
import { keptIndexFor, keptOut, type KeptIndex } from '../../core/org/thread-kept-read.js'
import { readerOf } from '../routes/thread-kept-gate.js'

interface ReaderMark { live: boolean; ix: KeptIndex | null }
const store = new AsyncLocalStorage<ReaderMark>()

/**
 * `v` as the reader of the request running now may have it (keptOut): for a route that composes words of its own from
 * records (a row's one line from a task's status) before they reach res.json, which cuts only what it is handed.
 */
export function keptNow<T>(v: T): T {
  const m = store.getStore()
  return m?.live ? keptOut(v, m.ix) : v
}

export function keptExit(req: Request, res: Response, next: NextFunction): void {
  if (res.locals.keptExit) { next(); return }
  res.locals.keptExit = true
  void (async () => {
    const reader = await readerOf(req)
    if (reader === undefined) { next(); return }
    const ix = await keptIndexFor(reader)
    if (ix) {
      const json = res.json.bind(res)
      res.json = ((body?: unknown) => json(keptOut(body, ix))) as Response['json']
    }
    const mark: ReaderMark = { live: true, ix }
    const end = () => { mark.live = false }
    res.once('finish', end)
    res.once('close', end)
    store.run(mark, next)
  })().catch(() => {
    // What is kept could not be read: nothing is answered rather than a private thread.
    if (!res.headersSent) res.status(503).json({ error: 'Walnut could not check which threads are private; try again.', code: 'kept_unknown' })
  })
}
