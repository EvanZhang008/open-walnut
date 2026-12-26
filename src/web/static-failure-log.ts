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
 * A 404 is a fault only when a page asked: a window whose chunk is gone. A script that tries names
 * (a check that greps `X.js` out of a bundle and fetches each one) gets a 404 for every name that
 * never was a file, and as warnings those raised the log-spike alarm (2026-12-26: 40 in an hour, no
 * window missed a file). Those are info lines with their own message. A file the server has and
 * could not hand over is a warning whoever asked. Every line says who asked (`caller`, as on a
 * request's line), so a burst is traced from the log alone.
 *
 * At most LINES_PER_MINUTE lines a minute of each kind (a file not served; a name a script tried; a
 * connection that went away with a file half sent), with the count of the ones left out on the next
 * of its kind. A reload in the middle of a start drops every transfer in flight at once: counted
 * apart, those cannot use up the minute of the failure that caused the reload. Nor can a script's
 * names.
 */
import type { IncomingHttpHeaders } from 'node:http'
import type { NextFunction, Request, RequestHandler, Response } from 'express'
import { log } from '../logging/index.js'
import { callerLogFields } from './middleware/caller-log-fields.js'
import { isStaticAssetPath } from './static-asset-path.js'

export const LINES_PER_MINUTE = 20

export interface StaticFailure {
  /** The file's name: the last part of the address, nothing before it. */
  file: string
  status: number
  /** The file system's error code (a name that is no file is a plain 404 and carries none). */
  code: string | null
  /** The connection closed before the whole answer was written. */
  aborted: boolean
  ms: number
  /** A page asked (a browser, the Mac app's window), not a script. */
  page: boolean
  /** Who asked, and what traces them when they gave no name (middleware/caller-log-fields.ts). */
  caller?: string
  /** Lines of its kind left out since the last one written. */
  suppressed?: number
}

const errors = new WeakMap<Response, unknown>()

/** A static root could not serve this request: kept for the line its response writes at its end. */
export function noteStaticError(res: Response, err: unknown): void {
  errors.set(res, err)
}

/**
 * Whether a page sent this request. Every browser and web view starts its agent string with
 * `Mozilla/`; one whose agent string was replaced still sends fetch metadata, or the page's
 * address where the site is plain http on a LAN. curl and a runtime's own fetch send none of them.
 */
function askedByPage(h: IncomingHttpHeaders): boolean {
  return !!(h['user-agent']?.startsWith('Mozilla/') || h['sec-fetch-site'] || h.referer)
}

/**
 * `cut`: the connection went away while a file was being sent, the client's doing more often than
 * not (a reload, a closed tab). `tried`: a script asked for a name that is no file. `failed`: the rest, a
 * file that went between the root finding it and opening it included (a 404 that carries ENOENT).
 */
type Kind = 'failed' | 'tried' | 'cut'
function kindOf(f: Pick<StaticFailure, 'status' | 'code' | 'aborted' | 'page'>): Kind {
  if (f.aborted && f.status < 400) return 'cut'
  return f.status === 404 && f.code === null && !f.page ? 'tried' : 'failed'
}

function writeLine(failure: StaticFailure): void {
  const kind = kindOf(failure)
  if (kind === 'cut') log.web.info('a static file was not sent whole', { ...failure })
  else if (kind === 'tried') log.web.info('a script asked for a static file that does not exist', { ...failure })
  else log.web.warn('a static file was not served', { ...failure })
}

interface Budget { windowStart: number; written: number; suppressed: number }
const freshBudget = (): Budget => ({ windowStart: 0, written: 0, suppressed: 0 })

export function staticFailureLog(write: (failure: StaticFailure) => void = writeLine, now: () => number = Date.now): RequestHandler {
  const budgets: Record<Kind, Budget> = { failed: freshBudget(), tried: freshBudget(), cut: freshBudget() }
  return (req: Request, res: Response, next: NextFunction): void => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || req.path.startsWith('/api/') || !isStaticAssetPath(req.path)) { next(); return }
    const started = now()
    const page = askedByPage(req.headers)
    // Read now: a client that hangs up takes its address with it.
    const caller = callerLogFields(req)
    let done = false
    const end = (): void => {
      if (done) return
      done = true
      const aborted = !res.writableFinished
      // Handed over whole: not a failure, even where a root before the one that served it noted an error.
      if (res.statusCode < 400 && !aborted) return
      const err = errors.get(res) as { code?: unknown } | undefined
      const at = now()
      const code = typeof err?.code === 'string' ? err.code : null
      const budget = budgets[kindOf({ status: res.statusCode, code, aborted, page })]
      if (at - budget.windowStart >= 60_000) { budget.windowStart = at; budget.written = 0 }
      if (budget.written >= LINES_PER_MINUTE) { budget.suppressed++; return }
      budget.written++
      write({
        file: req.path.slice(req.path.lastIndexOf('/') + 1).slice(0, 200),
        status: res.statusCode,
        code,
        aborted,
        ms: at - started,
        page,
        ...caller,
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
