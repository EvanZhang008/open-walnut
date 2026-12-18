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
 * error's code. It changes no response. Of the file only its name is written, the last part of
 * the address: any address that ends like a file is a static one here, and the parts before the
 * name can be a person's folders.
 *
 * At most LINES_PER_MINUTE lines a minute, with the count of the ones left out on the next:
 * a reload in the middle of a start drops a couple of hundred requests at once.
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
  /** Lines left out since the last one written. */
  suppressed?: number
}

const errors = new WeakMap<Response, unknown>()

/** A static root could not serve this request: kept for the line its response writes at its end. */
export function noteStaticError(res: Response, err: unknown): void {
  errors.set(res, err)
}

function writeLine(failure: StaticFailure): void {
  // A dropped connection is the client's doing more often than not (a reload, a closed tab).
  if (failure.aborted && failure.status < 400) log.web.info('a static file was not sent whole', { ...failure })
  else log.web.warn('a static file was not served', { ...failure })
}

export function staticFailureLog(write: (failure: StaticFailure) => void = writeLine, now: () => number = Date.now): RequestHandler {
  let windowStart = 0
  let written = 0
  let suppressed = 0
  return (req: Request, res: Response, next: NextFunction): void => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || req.path.startsWith('/api/') || !isStaticAssetPath(req.path)) { next(); return }
    const started = now()
    let done = false
    const end = (): void => {
      if (done) return
      done = true
      const err = errors.get(res) as { code?: unknown } | undefined
      const aborted = !res.writableFinished
      if (res.statusCode < 400 && !err && !aborted) return
      const at = now()
      if (at - windowStart >= 60_000) { windowStart = at; written = 0 }
      if (written >= LINES_PER_MINUTE) { suppressed++; return }
      written++
      write({
        file: req.path.slice(req.path.lastIndexOf('/') + 1).slice(0, 200),
        status: res.statusCode,
        code: typeof err?.code === 'string' ? err.code : null,
        aborted,
        ms: at - started,
        ...(suppressed ? { suppressed } : {}),
      })
      suppressed = 0
    }
    // `finish`: the answer was written whole. `close` alone: the connection went first.
    res.once('finish', end)
    res.once('close', end)
    next()
  }
}
