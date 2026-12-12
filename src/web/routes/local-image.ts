/**
 * Serve image files referenced by absolute path.
 *
 * GET /api/local-image?path=/absolute/path/to/file.png[&host=clouddev]
 *
 * An explicit remote `host` selects that machine, even when the path exists locally. The one
 * exception is a file in this server's own picture store (IMAGES_DIR): a picture a person sent is
 * saved there, the chat of a session on another host asks for it WITH that host, and it is served
 * from this disk (2026-12-11: asked of the host, which never had it, it answered 404).
 * The bytes come from its daemon and are cached in the REMOTE_IMAGES_DIR
 * mirror (with a .src.json sidecar recording their origin). Mirror hits are
 * revalidated against the remote mtime/size before serving, so an image the
 * session regenerated on the remote host shows its NEW bytes — the old
 * download-once behavior served the first version forever. A mirror slot whose
 * download is still in flight is waited for, not answered with a 404.
 *
 * A row of a host session keeps the words its writer wrote (a history read never waits for a
 * host), and the chat draws its picture by asking here for the path as written, with the
 * session's host and `session=<its id>`. That request is answered from the slot the row's read
 * planned (planned-pictures.ts): the file there, the fetch on its way, or a fetch started now
 * with every host path the read guessed. 404 means no such file; 503 means the host has not
 * said yet, and the chat asks again when the server says it may (`pictures:may-load`).
 * A request for a host's path that no read planned (the server started since the row was read)
 * plans the picture itself, so it is answered and asked for again the same way.
 *
 * Freshness: responses carry `Cache-Control: no-cache` + a strong ETag. The
 * browser revalidates each render and gets a bodyless 304 unless the bytes
 * actually changed — the previous `max-age=3600` made the BROWSER pin stale
 * bytes for an hour even after the server had fresh ones.
 *
 * Security:
 * - Extension whitelist (png, jpg, jpeg, gif, webp) — no SVG (XSS risk)
 * - Must be absolute path
 * - No directory traversal (explicit .. rejection)
 * - File size limit (50 MB)
 * - Must be a regular file
 * - Localhost-only server
 */

import { Router, type Request, type Response, type NextFunction } from 'express'
import crypto from 'node:crypto'
import path from 'node:path'
import fsp from 'node:fs/promises'
import { REMOTE_IMAGES_DIR } from '../../constants.js'
import {
  isMirrorPath,
  revalidateMirror,
  downloadToMirror,
  readMirrorSidecar,
  awaitPendingMirror,
  hasPendingMirror,
  inOwnPictureStore,
  ownPictureOfSlot,
  resolveSessionMirrorPath,
  backfillMirrorSidecar,
} from '../../core/remote-image-mirror.js'
import { HOST_RECONNECTING } from '../../core/hosts/remote-read-bound.js'
import { planPicture, plannedPictureBytes, plannedPictureFor, plannedPictureInSlot, pictureUndecided, type PlannedPicture } from '../../core/planned-pictures.js'

export const localImageRouter = Router()

/** A session id as a request may name it: it becomes a folder name of the mirror. */
const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/

const EXT_TO_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
}

const ALLOWED_EXTENSIONS = new Set(Object.keys(EXT_TO_MIME))

const MAX_FILE_SIZE = 50 * 1024 * 1024 // 50 MB

async function resolveSessionHost(sessionId: string): Promise<string | null> {
  try {
    const { getSessionByClaudeId } = await import('../../core/session-tracker.js')
    const record = await getSessionByClaudeId(sessionId)
    return record?.host ?? null
  } catch { return null }
}

/** Mirror slot for an explicit host= fetch — hash-keyed by the FULL source path
 *  (same scheme as media-v1) so two dirs' chart.png can't collide. */
function hostCachePath(host: string, filePath: string): string {
  const hash = crypto.createHash('sha256').update(filePath).digest('hex').slice(0, 16)
  return path.join(REMOTE_IMAGES_DIR, host, `${hash}-${path.basename(filePath)}`)
}

/** Send the buffer with a strong ETag; answers If-None-Match with a 304. */
function sendImage(req: Request, res: Response, buffer: Buffer, mime: string): void {
  const etag = `"${crypto.createHash('sha1').update(buffer).digest('base64url')}"`
  res.setHeader('ETag', etag)
  // no-cache = cached but ALWAYS revalidated — the 304 path keeps it cheap.
  res.setHeader('Cache-Control', 'no-cache')
  if (req.headers['if-none-match'] === etag) {
    res.status(304).end()
    return
  }
  res.setHeader('Content-Type', mime)
  res.setHeader('Content-Length', buffer.length)
  res.send(buffer)
}

localImageRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const filePath = req.query.path
    const host = req.query.host
    const session = req.query.session
    if (!filePath || typeof filePath !== 'string') {
      res.status(400).json({ error: 'Missing or invalid path parameter' })
      return
    }

    // Must be absolute
    if (!path.isAbsolute(filePath)) {
      res.status(400).json({ error: 'Path must be absolute' })
      return
    }

    // Extension whitelist
    const ext = path.extname(filePath).slice(1).toLowerCase()
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      res.status(400).json({ error: 'File type not allowed' })
      return
    }

    // No directory traversal: reject paths containing '..' segments
    if (filePath.includes('..')) {
      res.status(400).json({ error: 'Invalid path' })
      return
    }

    const remote = typeof host === 'string' && !!host && host !== 'local' && host !== '__local__'
    let buffer: Buffer | null = null
    // Read from this disk: no host named, a mirror slot, or a file of this server's own picture
    // store (one that is not here falls through to the host below, whose store has the same path).
    if (!remote || isMirrorPath(filePath) || inOwnPictureStore(filePath)) try {
      const stat = await fsp.stat(filePath)
      if (stat.isFile() && stat.size <= MAX_FILE_SIZE) {
        // Mirror files carry a .src.json sidecar — check the remote source
        // before serving so a regenerated image doesn't stay stale forever.
        // Best-effort: any failure serves the cached bytes.
        if (isMirrorPath(filePath)) {
          buffer = await revalidateMirror(filePath)
        }
        if (!buffer) buffer = await fsp.readFile(filePath)
      }
    } catch {
      // File not found locally — try remote fallback
    }

    // A slot an older rewrite minted for a picture of this server's own store was never filled (no
    // host has that file): the picture itself is served (remote-image-mirror.ts ownPictureOfSlot).
    if (!buffer && isMirrorPath(filePath)) {
      const own = ownPictureOfSlot(filePath)
      if (own) buffer = await fsp.stat(own).then((s) => (s.isFile() && s.size <= MAX_FILE_SIZE ? fsp.readFile(own) : null)).catch(() => null)
    }

    // A mirror slot a rewrite just handed out may still be downloading: the
    // <img> routinely arrives before its bytes do. Wait for them instead of
    // answering a 404 the browser never retries (see remote-image-mirror.ts).
    // That download is the slot's one real source, so once it was waited on the
    // host fetches below (which ask the host for this LOCAL path) are skipped:
    // they cannot succeed and would double the time the <img> is held.
    const waitedOnPending = !buffer && isMirrorPath(filePath) && hasPendingMirror(filePath)
    if (waitedOnPending) buffer = await awaitPendingMirror(filePath)

    // A picture a row of a host session names. Asked for as written (the words a browser's row
    // keeps), it is found by the machine asked (none named: this one, where a fork shows the rows
    // of an ancestor on a host), the path, and for a bare name the session. Asked for by its slot
    // (a row an older build named by it) whose file is not here and
    // not on its way, it is found by the slot.
    let planned: PlannedPicture | null = null
    if (!buffer && !waitedOnPending) {
      planned = isMirrorPath(filePath)
        ? plannedPictureInSlot(filePath)
        : plannedPictureFor(remote ? host : '', filePath, typeof session === 'string' ? session : undefined)
    }

    // First what is on this disk already for exactly this path of the host: the host mirror
    // (revalidated). Not for a bare name's guess: its file may be at another path of the host
    // (where a tool wrote it), which only the plan knows.
    const cachePath = remote && !waitedOnPending ? hostCachePath(host, filePath) : null
    // No read planned it (the server started since the row was read, or the path is in no row):
    // the request plans it. A host that is away is then "not said yet" (503), never "no such
    // file", and the browser that asked is told when to ask again, as for a picture a row's read
    // planned. Its slot is the one a read of the session's row gives it (that read then finds
    // this plan and asks the host for nothing more); with no session named, the host mirror's
    // place for the path.
    if (!buffer && !planned && cachePath && !isMirrorPath(filePath)) {
      const sid = typeof session === 'string' && SESSION_ID.test(session) ? session : ''
      const slot = sid ? resolveSessionMirrorPath(sid, filePath) : cachePath
      planned = planPicture({ host: host as string, sessionId: sid, slot, candidates: [filePath], askedAs: filePath, bare: false })
      // (A copy left there with no record of where it came from is checked against the host before it is served.)
      if (await fsp.stat(slot).then((s) => s.isFile(), () => false)) backfillMirrorSidecar(slot, host as string, filePath)
    }
    if (!buffer && cachePath && (!planned || planned.candidates.every((c) => c === filePath))) {
      const hasCache = await fsp.stat(cachePath).then((s) => s.isFile()).catch(() => false)
      if (hasCache && (await readMirrorSidecar(cachePath))) {
        buffer = await revalidateMirror(cachePath)
        if (!buffer) buffer = await fsp.readFile(cachePath).catch(() => null)
      }
    }

    // The plan's slot: the file there, the fetch on its way, or a fetch started now with every
    // host path the read guessed.
    if (!buffer && planned) buffer = await plannedPictureBytes(planned)

    // A slot's own path asked of a host, with no plan for the slot: the host is asked for it as written.
    if (!buffer && !planned && cachePath) buffer = await downloadToMirror(host as string, filePath, cachePath)

    // Auto-detect remote session images: /tmp/open-walnut/images/remote/<sessionId>/file.png
    // The path is identical on the remote host (EKS MCP writes there directly).
    if (!buffer && !waitedOnPending && !planned && !remote && filePath.startsWith(REMOTE_IMAGES_DIR + '/')) {
      const relToRemote = filePath.slice(REMOTE_IMAGES_DIR.length + 1)
      const slashIdx = relToRemote.indexOf('/')
      if (slashIdx > 0) {
        const sessionId = relToRemote.slice(0, slashIdx)
        const remoteHost = await resolveSessionHost(sessionId)
        if (remoteHost) {
          buffer = await downloadToMirror(remoteHost, filePath, filePath)
        }
      }
    }

    if (!buffer) {
      // The host has not said whether it has the file (it was away, the fetch ran out of time):
      // not "no such file". The chat asks again for such a picture, and gives up on a 404.
      if (planned && pictureUndecided(planned)) res.status(503).json({ error: 'The host did not answer', code: HOST_RECONNECTING })
      else res.status(404).json({ error: 'File not found' })
      return
    }

    if (buffer.length > MAX_FILE_SIZE) {
      res.status(400).json({ error: 'File too large' })
      return
    }

    sendImage(req, res, buffer, EXT_TO_MIME[ext]!)
  } catch (err) {
    next(err)
  }
})
