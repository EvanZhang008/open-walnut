/**
 * One log line for each static file the server did not hand over.
 *
 * The request logger covers /api only, so a stylesheet or a chunk that came back 404, that the
 * disk refused (too many open files, a permission), or whose connection went away half sent
 * left nothing in the log. 2026-12-18: a page's start failed on one stylesheet, and whether the
 * server had answered it at all could not be read anywhere.
 *
 * Mounted before the static roots; each root passes the error it could not serve through
 * `noteStaticError` (static-root.ts), so the one line carries the file, the status and the
 * error's code. The line is about the answer that went out: a file handed over whole writes
 * none, whatever a root noted on the way to it (server.ts ends at a root's error today; a chain
 * that went on to a root that has the file must not write "not served" for a 200). It changes
 * no response. Of the file only its name is written, the last part of
 * the address: any address that ends like a file is a static one here, and the parts before the
 * name can be a person's folders.
 *
 * At most LINES_PER_MINUTE lines a minute of each kind (a file not served; a connection that
 * went away with a file half sent), with the count of the ones left out on the next of its
 * kind. A reload in the middle of a start drops every transfer in flight at once: counted apart,
 * those cannot use up the minute of the failure that caused the reload.
 */
import type { NextFunction, Request, RequestHandler, Response } from 'express'
import { log } from '../logging/index.js'
import { isStaticAssetPath } from './static-asset-path.js'

export const LINES_PER_MINUTE = 20

export interface StaticFailure {
  /** The file's name: the last part of the address, nothing before it. */
  file: string
  status: number
  /** The file system's error code (ENOENT is a plain 404 and carries none). */
  code: string | null
  /** The connection closed before the whole answer was written. */
  aborted: boolean
  ms: number
  /** Lines of its kind left out since the last one written. */
  suppressed?: number
}

const errors = new WeakMap<Response, unknown>()

/** A static root could not serve this request: kept for the line its response writes at its end. */
export function noteStaticError(res: Response, err: unknown): void {
  errors.set(res, err)
}

/** The connection went away while a file was being sent: the client's doing more often than not (a reload, a closed tab). */
const cutShort = (status: number, aborted: boolean): boolean => aborted && status < 400

function writeLine(failure: StaticFailure): void {
  if (cutShort(failure.status, failure.aborted)) log.web.info('a static file was not sent whole', { ...failure })
  else log.web.warn('a static file was not served', { ...failure })
}

interface Budget { windowStart: number; written: number; suppressed: number }

export function staticFailureLog(write: (failure: StaticFailure) => void = writeLine, now: () => number = Date.now): RequestHandler {
  const failed: Budget = { windowStart: 0, written: 0, suppressed: 0 }
  const cut: Budget = { windowStart: 0, written: 0, suppressed: 0 }
  return (req: Request, res: Response, next: NextFunction): void => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || req.path.startsWith('/api/') || !isStaticAssetPath(req.path)) { next(); return }
    const started = now()
    let done = false
    const end = (): void => {
      if (done) return
      done = true
      const aborted = !res.writableFinished
      // Handed over whole: not a failure, even where a root before the one that served it noted an error.
      if (res.statusCode < 400 && !aborted) return
      const err = errors.get(res) as { code?: unknown } | undefined
      const at = now()
      const budget = cutShort(res.statusCode, aborted) ? cut : failed
      if (at - budget.windowStart >= 60_000) { budget.windowStart = at; budget.written = 0 }
      if (budget.written >= LINES_PER_MINUTE) { budget.suppressed++; return }
      budget.written++
      write({
        file: req.path.slice(req.path.lastIndexOf('/') + 1).slice(0, 200),
        status: res.statusCode,
        code: typeof err?.code === 'string' ? err.code : null,
        aborted,
        ms: at - started,
        ...(budget.suppressed ? { suppressed: budget.suppressed } : {}),
      })
      budget.suppressed = 0
    }
    // `finish`: the answer was written whole. `close` alone: the connection went first.
    res.once('finish', end)
    res.once('close', end)
    next()
  }
}
