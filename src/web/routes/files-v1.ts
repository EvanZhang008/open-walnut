/**
 * /api/v1 file browsing (additive, Wave 2) — session file-explorer listing,
 * path resolution for clickable transcript paths, and the FileViewer content
 * read. Semantics identical to the web routes (files.ts / file-content.ts)
 * because all three call the SAME shared functions — including, critically,
 * the SAME sandbox guards (traversal rejection, absolute-path requirement,
 * shell-metacharacter rejection, and in cloud mode the safe-root allowlist +
 * secret-path denylist for content reads).
 *
 *   GET /files/list?path=&host=&showHidden=1  → { path, selectedFile?, entries }
 *   GET /files/resolve-path?rel=&cwd=&host=   → { path, resolved }
 *   GET /files/locate?ref=&cwd=&host=&sessionId= → { path, host?, hostName?, found, elsewhere?, missing?, checked? }
 *   GET /file-content?path=&host=             → { content, size, truncated, binary, extension, error?, contentHash? }
 *   PUT /file-content { path, host?, content, expectedHash? } → { ok, size, contentHash }
 *   POST /files/record-dir { path, host? }    → { status } (Wave 3, A)
 *   GET /files/recent-dirs                    → { dirs }   (Wave 3, A)
 *
 * Cloud companion (REPLICA):
 * - list / resolve-path / locate relay to the PRIMARY via the box-level
 *   `server.files.list` / `server.files.resolve` / `server.files.locate` control actions (names-only
 *   metadata; no threat-model expansion beyond the existing session.launch
 *   relay). The primary serves them exactly like a local request — including
 *   `host=` targets over its SSH daemon channel.
 * - file-content READS relay via the narrow `fs.readBounded` bridge command
 *   (path sandbox enforced HOST-SIDE by the target daemon; text whole up to 2MB, raw bytes and
 *   downloads of any size in 1MB chunks, see file-content-bridge.ts). NOT fs.read: the bridge still never grants
 *   arbitrary/unbounded reads on exec hosts. Replica-local safe-root reads
 *   (stream mirrors) stay local; oversize → 413, bridge down → 503, an old
 *   daemon → 501 (self-heals on auto-deploy). WRITES still do not relay.
 *
 * Frozen-contract note: everything here is additive (docs/reference/api-v1.md).
 */

import { logRouteError } from './route-error-log.js'
import { Router, type Request, type Response, type NextFunction } from 'express'
import { CLOUD_MODE } from '../../constants.js'
import { log } from '../../logging/index.js'
import { relayControlAction, sendV1Error as sendError } from './v1-control-relay.js'
import { handsToAppErrorHandler } from '../middleware/link-failure-answer.js'
import { isCompanion } from '../../core/server-role.js'
import { fileOfPdfPage } from './pdf-page.js'

export const filesV1Router = Router()

/** Placeholder sessionId for the box-level `server.*` relay actions. */
const SERVER_RELAY_SID = '__server__'

// GET /api/v1/files/list?path=/abs/dir&host=&showHidden=1 — one directory
// level (lazy tree), dirs before files, capped.
filesV1Router.get('/files/list', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const host = typeof req.query.host === 'string' && req.query.host ? req.query.host : undefined
    const showHidden = req.query.showHidden === '1' || req.query.showHidden === 'true'
    // Optional self-healing context (additive): when the path can't be listed,
    // the layered resolver retries against the session's cwd/transcript so the
    // phone gets a usable listing instead of an errno. Old clients omit them.
    const cwd = typeof req.query.cwd === 'string' && req.query.cwd ? req.query.cwd : undefined
    const sessionId = typeof req.query.sessionId === 'string' && req.query.sessionId ? req.query.sessionId : undefined
    if (CLOUD_MODE) {
      await relayControlAction(res, 'server.files.list', SERVER_RELAY_SID, {
        path: req.query.path, ...(host ? { host } : {}), showHidden,
        ...(cwd ? { cwd } : {}), ...(sessionId ? { sessionId } : {}),
      }, 200)
      return
    }
    const { listSessionFiles, FilesOpError } = await import('./files.js')
    const { HOST_RECONNECTING, HostReconnectingError } = await import('../../core/hosts/remote-read-bound.js')
    try {
      res.json(await listSessionFiles(req.query.path, host, showHidden, { cwd, sessionId }))
    } catch (err) {
      if (err instanceof FilesOpError) {
        sendError(res, err.statusCode, 'bad_request', err.message)
        return
      }
      // The host is not answering now: the web route's answer (503, the host by
      // its name), so the phone keeps its tree and retries instead of an error.
      if (err instanceof HostReconnectingError) {
        const { markHandledFailure } = await import('../middleware/handled-failure.js')
        markHandledFailure(res)
        sendError(res, 503, HOST_RECONNECTING, err.message)
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// GET /api/v1/files/locate?ref=&cwd=&host=&sessionId=[&anywhere=1&taskId=] — where a tapped path
// lives: the session's host, else whichever of the user's other hosts has it
// (files-locate.ts). The phone opens it from `host`; `missing` names the hosts asked.
// `opensAnyFile=1`: the app shows any file; without it a PDF is named as a page (pdf-page.ts).
filesV1Router.get('/files/locate', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { locateClickedPath, locateRequestOf, locateBodyOf } = await import('./files-locate.js')
    const params = locateRequestOf({ ...req.query, pdfAsPage: req.query.opensAnyFile !== '1' })
    if (isCompanion()) {
      await relayControlAction(res, 'server.files.locate', SERVER_RELAY_SID, locateBodyOf(params), 200)
      return
    }
    const { FilesOpError } = await import('./files.js')
    try {
      res.json(await locateClickedPath(params))
    } catch (err) {
      if (err instanceof FilesOpError) {
        sendError(res, err.statusCode, 'bad_request', err.message)
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// GET /api/v1/files/resolve-path?rel=&cwd=&host= — resolve a (possibly
// package-relative) path a transcript mentioned against the session cwd.
// Unresolvable paths return { path: <cwd-joined fallback>, resolved: false }.
filesV1Router.get('/files/resolve-path', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const host = typeof req.query.host === 'string' && req.query.host ? req.query.host : undefined
    // sessionId is optional and unlocks the resolver's transcript layer, which is
    // both its cheapest and its most accurate signal. Additive: old clients omit it.
    const sessionId = typeof req.query.sessionId === 'string' && req.query.sessionId ? req.query.sessionId : undefined
    if (CLOUD_MODE) {
      await relayControlAction(res, 'server.files.resolve', SERVER_RELAY_SID, {
        rel: req.query.rel, cwd: req.query.cwd, ...(host ? { host } : {}),
        ...(sessionId ? { sessionId } : {}),
      }, 200)
      return
    }
    const { resolveSessionPath, FilesOpError } = await import('./files.js')
    const { HOST_RECONNECTING, HostReconnectingError } = await import('../../core/hosts/remote-read-bound.js')
    try {
      res.json(await resolveSessionPath(req.query.rel, req.query.cwd, host, sessionId))
    } catch (err) {
      if (err instanceof FilesOpError) {
        sendError(res, err.statusCode, 'bad_request', err.message)
        return
      }
      // The host is not answering now: the web route's answer (503, the host by
      // its name), so the phone keeps its tree and retries instead of an error.
      if (err instanceof HostReconnectingError) {
        const { markHandledFailure } = await import('../middleware/handled-failure.js')
        markHandledFailure(res)
        sendError(res, 503, HOST_RECONNECTING, err.message)
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// GET /api/v1/file-content?path=&host=[&raw=1] — the FileViewer JSON payload
// (text content, truncated at 512 KB, binary-detected). Missing files come
// back as 200 with `error` set (the viewer contract), not 404.
// `raw=1` (additive, 2026-08): serve the file's BYTES with a real
// Content-Type instead of the JSON envelope — the iOS app points a WKWebView
// at this URL for HTML previews (same mechanism as the web console's iframe
// on the internal route). Same sandbox as the JSON path (shared core).
filesV1Router.get('/file-content', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const host = typeof req.query.host === 'string' && req.query.host ? req.query.host : undefined
    // REPLICA: relay the read to the target host's daemon over the bridge via
    // the narrow fs.readBounded command (2MB cap + path sandbox, both
    // enforced HOST-SIDE — see file-content-bridge.ts). host='' / absent
    // targets the PRIMARY's daemon: the replica's own disk only holds stream
    // mirrors, and phones mean "the Mac" when they say no host. Old daemons
    // (no fs.readBounded) still answer 501 not_supported_cloud and self-heal
    // on the next auto-deploy.
    if (CLOUD_MODE) {
      const { serveCloudFileContent } = await import('./file-content-bridge.js')
      const raw = req.query.raw === '1' || req.query.raw === 'true'
      const download = req.query.download === '1' || req.query.download === 'true'
      await serveCloudFileContent(req, res, {
        path: raw ? fileOfPdfPage(req.query.path) : req.query.path, host: req.query.host, raw, download,
      })
      return
    }
    const {
      readFileContentPayload, serveRawFileContent, FileContentError, logFileRead,
    } = await import('./file-content.js')
    const startedAt = performance.now()
    try {
      if (req.query.raw === '1' || req.query.raw === 'true') {
        const download = req.query.download === '1' || req.query.download === 'true'
        await serveRawFileContent(req, res, fileOfPdfPage(req.query.path), host, download)
        return
      }
      const payload = await readFileContentPayload(req.query.path, host)
      // Logged like the console's read for the same reason its WRITE is: the phone
      // learns a lock token here, and a timeline that omits how it learned it can't
      // explain what it later wrote. This edge has no conditional GET, so status is
      // always 200.
      if (typeof req.query.path === 'string') {
        logFileRead({
          filePath: req.query.path, host, status: 200, hash: payload.contentHash,
          inm: undefined, track: undefined, startedAt,
          size: payload.content != null ? Buffer.byteLength(payload.content, 'utf-8') : undefined,
          truncated: payload.truncated, binary: payload.binary,
        })
      }
      res.json(payload)
    } catch (err) {
      if (err instanceof FileContentError) {
        sendError(res, err.statusCode, err.statusCode === 403 ? 'not_supported_cloud' : 'bad_request', err.message)
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// PUT /api/v1/file-content { path, host?, content, expectedHash? } — save an
// edit. Same shared core (and therefore the same sandbox + optimistic lock) as
// the console's PUT /api/file-content.
filesV1Router.put('/file-content', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { path: rawPath, host: rawHost, content, expectedHash } = req.body ?? {}
    const host = typeof rawHost === 'string' && rawHost ? rawHost : undefined
    // REPLICA: same reasoning as the read above — the bridge has no
    // arbitrary-WRITE channel to an exec host, and by design never will.
    if (CLOUD_MODE && host) {
      sendError(res, 501, 'not_supported_cloud', 'Remote file writes are not available through the cloud companion (the bridge has no arbitrary-write channel)')
      return
    }
    const {
      writeFileContentPayload, FileContentError, FileConflictError,
      logFileWrite, logFileWriteRefused, remoteSaveFailure,
    } = await import('./file-content.js')
    // Attributed exactly like the console's write edge. The phone is a REAL second
    // writer of the same files, so leaving it out of the log would make the "who
    // overwrote my file?" timeline quietly incomplete — the worst kind of gap,
    // because it reads as "nobody wrote it".
    const meta: import('./file-content.js').FileWriteMeta = {}
    try {
      const result = await writeFileContentPayload(rawPath, host, content, expectedHash, meta)
      logFileWrite({ path: rawPath, host, writer: 'user', origin: 'api-v1', expectedHash, meta, result })
      res.json(result)
    } catch (err) {
      if (err instanceof FileConflictError) {
        logFileWriteRefused({
          path: rawPath, host, writer: 'user', origin: 'api-v1', expectedHash, content, meta, err,
        })
        res.status(409).json({
          error: { code: 'conflict', message: err.message },
          currentHash: err.currentHash,
          reason: err.reason,
        })
        return
      }
      if (err instanceof FileContentError) {
        sendError(res, err.statusCode, err.code ?? (err.statusCode === 403 ? 'not_supported_cloud' : 'bad_request'), err.message)
        return
      }
      // The reads before a remote write got no answer in time: nothing was written.
      const { HOST_RECONNECTING, HostReconnectingError } = await import('../../core/hosts/remote-read-bound.js')
      if (err instanceof HostReconnectingError) {
        const { markHandledFailure } = await import('../middleware/handled-failure.js')
        markHandledFailure(res)
        sendError(res, 503, HOST_RECONNECTING, `Nothing was saved. ${err.message}`)
        return
      }
      // The write itself failed on the host or on its link: the same answer as
      // the console's save (remoteSaveFailure), never "Internal server error".
      const failure = await remoteSaveFailure(err, host)
      if (failure) {
        if (failure.code) {
          const { markHandledFailure } = await import('../middleware/handled-failure.js')
          markHandledFailure(res)
        }
        sendError(res, failure.status, failure.code ?? 'host_error', failure.message)
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// ── "@" picker recents (Wave 3) ──────────────────────────────────────────────
// Class A: both stores (frequent-directories.json + mention-directories.json)
// live in the git-synced data dir, so recents recorded on either box converge.

// POST /api/v1/files/record-dir { path, host? } — record a folder browsed in
// the "@" file picker (separate store from session working dirs on purpose —
// ad-hoc browsing must not pollute the /session path picker).
filesV1Router.post('/files/record-dir', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { path: dirPath, host } = (req.body ?? {}) as { path?: unknown; host?: unknown }
    const path = await import('node:path')
    if (!dirPath || typeof dirPath !== 'string' || !path.isAbsolute(dirPath)) {
      sendError(res, 400, 'bad_request', 'path must be an absolute string')
      return
    }
    // Reject traversal by SEGMENT, not substring (same rule as the web route).
    if (dirPath.length > 4096 || dirPath.split('/').some((seg) => seg === '..' || seg === '.')) {
      sendError(res, 400, 'bad_request', 'Invalid path')
      return
    }
    const { recordMentionDir } = await import('../../core/mention-dirs.js')
    await recordMentionDir(dirPath, typeof host === 'string' && host ? host : null)
    res.json({ status: 'ok' })
  } catch (err) {
    next(err)
  }
})

// GET /api/v1/files/recent-dirs — union of session working dirs + "@"-browsed
// folders, deduped by cwd+host, most-recent first. Frozen shape: unlike the web
// route it returns no usage count.
filesV1Router.get('/files/recent-dirs', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const { getFrequentDirs } = await import('../../core/frequent-dirs.js')
    const { getMentionDirs } = await import('../../core/mention-dirs.js')
    const [freq, mention] = await Promise.all([getFrequentDirs(), getMentionDirs()])
    // Dedup by cwd+host, keeping the MOST-RECENT lastUsed across both stores.
    const byKey = new Map<string, { cwd: string; host: string | null; lastUsed: string }>()
    for (const d of [...mention, ...freq]) {
      const key = `${d.cwd}::${d.host ?? '__local__'}`
      const existing = byKey.get(key)
      if (!existing || new Date(d.lastUsed).getTime() > new Date(existing.lastUsed).getTime()) {
        byKey.set(key, { cwd: d.cwd, host: d.host, lastUsed: d.lastUsed })
      }
    }
    const merged = [...byKey.values()]
    merged.sort((a, b) => new Date(b.lastUsed).getTime() - new Date(a.lastUsed).getTime())
    res.json({ dirs: merged.map(({ cwd, host }) => ({ cwd, host })) })
  } catch (err) {
    next(err)
  }
})

// GET /api/v1/file-raw/<host>/<path...> — the PATH-SHAPED twin of
// `file-content?raw=1` (additive, 2026-09). A previewed HTML file's relative
// <img>/<link>/<a> URLs resolve against the document URL's PATH and drop the
// query, so from the query-shaped URL every relative reference pointed at
// `/api/v1/<name>`. Point the WKWebView at this shape instead and
// `diagram.png` resolves to a sibling under the same route. `<host>` is
// `local` or a host alias; the remainder is the file's absolute (or `~/`,
// remote only) path, one percent-encoded segment per component. Same shared
// `serveRawFileContent`, therefore the same sandbox. REPLICA: the same
// bridge relay as the query-shaped read, served at this URL.
filesV1Router.get('/file-raw/:host/*rest', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { hostFromSegment, pathFromRemainder } = await import('./file-raw.js')
    const host = hostFromSegment(String(req.params.host ?? ''))
    const restParam = (req.params as Record<string, unknown>).rest
    const rest = Array.isArray(restParam) ? restParam.join('/') : String(restParam ?? '')
    const filePath = fileOfPdfPage(pathFromRemainder(rest))
    const download = req.query.download === '1' || req.query.download === 'true'
    if (CLOUD_MODE) {
      // Served in place by the bridge relay. A 302 to the query-shaped URL
      // would become the document's URL and break its relative references
      // (2026-10-31: a phone's HTML preview of a page of iframes).
      const { serveCloudFileContent } = await import('./file-content-bridge.js')
      await serveCloudFileContent(req, res, { path: filePath, host, raw: true, download })
      return
    }
    const { serveRawFileContent, FileContentError } = await import('./file-content.js')
    try {
      await serveRawFileContent(req, res, filePath, host, download)
    } catch (err) {
      if (err instanceof FileContentError) {
        sendError(res, err.statusCode, err.statusCode === 403 ? 'not_supported_cloud' : 'bad_request', err.message)
        return
      }
      throw err
    }
  } catch (err) {
    next(err)
  }
})

// Router-level error funnel — keeps unexpected failures in the frozen shape.
filesV1Router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  // A host replica's refusal of a store it only holds a copy of, or a host link that
  // failed: the app's error handler answers it 503 (needs_leader with its why, or
  // host_reconnecting), never a 500 card (middleware/link-failure-answer.ts).
  if (handsToAppErrorHandler(err) && !res.headersSent) { _next(err); return }
  logRouteError(err, 'api-v1 files route error', res)
  if (res.headersSent) {
    res.end()
    return
  }
  sendError(res, 500, 'internal', 'Internal server error')
})
