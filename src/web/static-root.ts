/**
 * One root of the static stack (server.ts mounts the build's folder, then each kept build).
 *
 * A file under `assets/` is cached for a year and everything else revalidates
 * (static-asset-path.ts). An answer that is not the file is one no cache may keep:
 *
 *  - send writes a file's headers once it has found the file and before it opens it. A read that
 *    then failed (too many open files, a permission, a disk error) went on to the error handler
 *    with the file's `Cache-Control: public, max-age=31536000, immutable`, its ETag,
 *    Last-Modified and Content-Type still on the response: a 500 that said "keep me for a year
 *    under this name", sent as the file's type.
 *  - a name no root holds is a 404 (the page is never sent in its place); server.ts marks that
 *    answer with `neverCached` too.
 *  - the page itself is sent by server.ts (index.html from the build's folder, then from the
 *    newest kept build): a page the first could not read left its ETag and Last-Modified on the
 *    second's answer, and one neither could read left the request with no answer at all.
 *
 * 2026-12-18: a window whose start failed on one file asks for it again, then reloads
 * (web/src/boot-guard-inline.ts). Both must reach the server; neither may be handed the error
 * a cache kept. Guard: tests/web/static-mirror-previous-build.test.ts.
 */
import path from 'node:path'
import express from 'express'
import { staticCacheControl } from './static-asset-path.js'
import { noteStaticError } from './static-failure-log.js'

/** What send wrote for the file it then could not hand over. */
const FILE_HEADERS = ['Accept-Ranges', 'Content-Length', 'Content-Range', 'Content-Type', 'ETag', 'Last-Modified'] as const

/** Takes off what send wrote for a file it then could not hand over, before something else answers in its place. */
export function forgetFile(res: express.Response): void {
  if (res.headersSent) return
  for (const name of FILE_HEADERS) res.removeHeader(name)
}

/** Marks an answer that is not the file asked for (a miss, a read error): no cache keeps it. */
export function neverCached(res: express.Response): void {
  if (res.headersSent) return
  forgetFile(res)
  res.setHeader('Cache-Control', 'no-store')
}

/**
 * Serves `root`. A file it found and could not hand over goes on to the error handler, noted
 * for the failure line, with nothing of the file left on the response.
 *
 * serve-static passes an error on for everything that goes wrong once send has found the file,
 * which is after send wrote the file's headers: a read that failed, a file gone between the
 * stat and the open (404), a precondition that does not hold (412), a range past the file's end
 * (416). A name the root does not hold goes on with no error, and with no header written.
 * Guard: tests/web/static-mirror-previous-build.test.ts reads each of these through the server.
 */
export function staticRoot(root: string): express.RequestHandler {
  const serve = express.static(root, {
    setHeaders: (res, filePath) => { res.setHeader('Cache-Control', staticCacheControl(path.relative(root, filePath))) },
  })
  return (req, res, next) => serve(req, res, (err?: unknown) => {
    if (err) {
      noteStaticError(res, err)
      neverCached(res)
      // A range the file cannot satisfy: the answer still says how long the file is, as send put it.
      const told = err as { status?: number; headers?: Record<string, unknown> }
      const length = told.status === 416 ? told.headers?.['Content-Range'] : undefined
      if (typeof length === 'string' && !res.headersSent) res.setHeader('Content-Range', length)
    }
    next(err)
  })
}
