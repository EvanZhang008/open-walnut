/**
 * GET /api/v1/media?path=/absolute/file.png[&session=<sid>] — image bytes for
 * mobile clients, additive to the frozen v1 contract.
 *
 * The ONE image URL that works from anywhere:
 * - Primary box: serve the local file; if absent and the session lives on a
 *   remote host, fetch via the trusted daemon channel (same as local-image).
 * - Cloud box: no disk copy — proxy over the daemon bridge using the narrow
 *   fs.readImage command (extension allowlist + size cap on the daemon side).
 *   Host = the session's host from the projection, else the primary box.
 *
 * A session's picture on another host is the one picture the browsers ask /api/local-image for:
 * on the primary it is answered from the same plan (planned-pictures.ts), so one fetch and one
 * copy serve both, and the session is told when a picture that did not load may load.
 *
 * A host that has not answered is not "no such file". The 404 then carries the header
 * `X-Walnut-Retry: host-away` (additive: the status and the body are as they were), and the
 * phones' feed says when to ask again (`pictures-may-load`, events-v1.ts). An app that knows
 * neither shows what it showed before.
 *
 * Security mirrors local-image.ts: absolute paths only, no '..', extension
 * allowlist (no SVG — XSS), 50MB cap. Auth inherited from /api middleware.
 */

import { Router, type Request, type Response, type NextFunction } from 'express'
import crypto from 'node:crypto'
import path from 'node:path'
import fsp from 'node:fs/promises'
import { CLOUD_MODE, REMOTE_IMAGES_DIR } from '../../constants.js'
import { isFollower } from '../../core/server-role.js'
import { log } from '../../logging/index.js'

export const mediaV1Router = Router()

const EXT_TO_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
}

const MAX_FILE_SIZE = 50 * 1024 * 1024 // 50 MB

const SID_RE = /^[A-Za-z0-9_-]+$/

/** Cache slot for a remote fetch — keyed by the FULL source path (hashed),
 *  not the basename: two different dirs on one host can both hold chart.png,
 *  and a basename key would serve the wrong bytes during a bridge outage. */
function cachePathFor(host: string, filePath: string): string {
  const hash = crypto.createHash('sha256').update(filePath).digest('hex').slice(0, 16)
  return path.join(REMOTE_IMAGES_DIR, host, `${hash}-${path.basename(filePath)}`)
}

/** Session's exec host: projection on cloud, tracker on the primary. */
async function hostForSession(sessionId: string): Promise<string | null> {
  if (CLOUD_MODE) {
    const { readSessionProjection } = await import('../../core/session-projection.js')
    const projection = await readSessionProjection()
    const s = projection?.sessions.find((p) => p.id === sessionId)
    if (!s) return null
    return s.host === '' ? '__local__' : s.host
  }
  const { getSessionByClaudeId } = await import('../../core/session-tracker.js')
  const record = await getSessionByClaudeId(sessionId)
  return record?.host ?? null
}

/** What a host said about a picture: its bytes, or nothing, and then whether it answered at all. */
interface HostPicture { bytes: Buffer | null; away: boolean }

/** The header a 404 carries when a host that may have the file has not answered: ask again later. */
export const MEDIA_RETRY_HEADER = 'X-Walnut-Retry'
export const MEDIA_RETRY_HOST_AWAY = 'host-away'

/**
 * Primary box: the session's picture on its host, from the plan the browsers' image route
 * answers from (a read of the row made it, or this request does). A mirror slot asked of the
 * host by its own path has no plan of its own unless a row was read by it.
 */
async function fetchPlanned(host: string, remotePath: string, session: string | undefined): Promise<HostPicture> {
  const { isMirrorPath, downloadToMirror } = await import('../../core/remote-image-mirror.js')
  const { plannedPictureInSlot, plannedPictureFor, planRequestedPicture, plannedPictureBytes, pictureUndecided } = await import('../../core/planned-pictures.js')
  const picture = isMirrorPath(remotePath)
    ? plannedPictureInSlot(remotePath)
    : plannedPictureFor(host, remotePath, session)
      ?? await planRequestedPicture(host, remotePath, session, cachePathFor(host, remotePath))
  if (!picture) return { bytes: await downloadToMirror(host, remotePath, cachePathFor(host, remotePath)), away: false }
  const bytes = await plannedPictureBytes(picture)
  return { bytes, away: !bytes && pictureUndecided(picture) }
}

/** A host's own "no" to an image read: its command's words, or a file error by its code. */
const HOST_SAID_NO = /^fs\.readImage|\((ENOENT|ENOTDIR|EISDIR|EACCES|ENOTIMAGE|EFBIG)\)/

/**
 * Cloud box: fetch over the bridge (fs.readImage is in BRIDGE_ALLOWED_COMMANDS). The host said
 * no only when the answer is its own (HOST_SAID_NO): no bridge, a request that ran out of time
 * or any other failure is a host that has not answered.
 */
async function fetchViaBridge(host: string, remotePath: string): Promise<HostPicture> {
  try {
    const { bridgeRequest, bridgeForHost } = await import('../ws/bridge-registry.js')
    if (!bridgeForHost(host).connected) return { bytes: null, away: true }
    const { readUnlessMacSleeps } = await import('../../core/leader/mac-heard.js')
    const res = await readUnlessMacSleeps(host, () => bridgeRequest(host, 'fs.readImage', { path: remotePath }, 20_000))
    if (res.ok === true && typeof res.data === 'string') return { bytes: Buffer.from(res.data, 'base64'), away: false }
    return { bytes: null, away: !(typeof res.error === 'string' && HOST_SAID_NO.test(res.error)) }
  } catch { return { bytes: null, away: true } }
}

mediaV1Router.get('/media', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const filePath = req.query.path
    const session = typeof req.query.session === 'string' && SID_RE.test(req.query.session)
      ? req.query.session : undefined
    if (!filePath || typeof filePath !== 'string' || !path.isAbsolute(filePath) || filePath.includes('..')) {
      res.status(400).json({ error: { code: 'bad_request', message: 'path must be an absolute file path' } })
      return
    }
    const ext = path.extname(filePath).slice(1).toLowerCase()
    const mime = EXT_TO_MIME[ext]
    if (!mime) {
      res.status(400).json({ error: { code: 'bad_request', message: 'file type not allowed' } })
      return
    }

    // 1. Local file (primary's own disk, or the cloud box's own IMAGES_DIR for
    //    images the phone itself attached to cloud-personal-ai chats).
    let buffer: Buffer | null = null
    try {
      const st = await fsp.stat(filePath)
      if (st.isFile() && st.size <= MAX_FILE_SIZE) buffer = await fsp.readFile(filePath)
    } catch { /* not local — try the session's host below */ }

    // 1b. Leader: a mirror slot the history rewrite just handed out may still be
    //     downloading. Wait for its bytes, same as local-image.ts, and then skip
    //     step 2: it would ask the host for this LOCAL path. A replica mirrors nothing.
    let waitedOnPending = false
    if (!buffer && !isFollower()) {
      const { isMirrorPath, ownPictureOfSlot } = await import('../../core/remote-image-mirror.js')
      // An unfilled slot that stands for a picture of this server's own store serves that
      // picture, as local-image.ts does: no host has it (remote-image-mirror.ts ownPictureOfSlot).
      const own = isMirrorPath(filePath) ? ownPictureOfSlot(filePath) : null
      if (own) buffer = await fsp.stat(own).then((st) => (st.isFile() && st.size <= MAX_FILE_SIZE ? fsp.readFile(own) : null)).catch(() => null)
    }
    if (!buffer && !isFollower()) {
      const { isMirrorPath, hasPendingMirror, awaitPendingMirror } = await import('../../core/remote-image-mirror.js')
      waitedOnPending = isMirrorPath(filePath) && hasPendingMirror(filePath)
      if (waitedOnPending) buffer = await awaitPendingMirror(filePath)
    }

    // 2. The session's exec host (the planned picture on the primary, the bridge on cloud);
    //    cloud also falls back to the primary box for personal-ai-chat images.
    let hostAway = false
    if (!buffer && !waitedOnPending) {
      const hosts: string[] = []
      if (session) {
        const h = await hostForSession(session)
        if (h) hosts.push(h)
      }
      if (CLOUD_MODE && !hosts.includes('__local__')) hosts.push('__local__')
      for (const host of hosts) {
        if (CLOUD_MODE) {
          const got = await fetchViaBridge(host, filePath)
          buffer = got.bytes
          // Only the first host counts (the session's own; the primary when it has none): the
          // primary asked second, for a file the session's host said it has not, decides nothing.
          if (got.away && host === hosts[0]) {
            hostAway = true
            // The phones are told when that host's bridge is back (events-v1.ts).
            if (session) (await import('./events-v1.js')).notePictureHostAway(host, session)
          }
          // Cache so scroll-backs don't re-ride the bridge.
          if (buffer) try {
            const cachePath = cachePathFor(host, filePath)
            await fsp.mkdir(path.dirname(cachePath), { recursive: true })
            await fsp.writeFile(cachePath, buffer)
          } catch { /* cache is best-effort */ }
        } else if (host !== '__local__') {
          const got = await fetchPlanned(host, filePath, session)
          buffer = got.bytes
          hostAway ||= got.away
        }
        if (buffer) break
      }
      // 3. Cache from a previous fetch (covers a bridge that has since dropped).
      if (!buffer) {
        for (const host of hosts) {
          try {
            const cached = cachePathFor(host, filePath)
            const st = await fsp.stat(cached)
            if (st.isFile() && st.size <= MAX_FILE_SIZE) { buffer = await fsp.readFile(cached); break }
          } catch { /* no cache */ }
        }
      }
      // 4. An image the primary owns, in its data dir: the cloud box holds a
      //    git-synced copy (on the primary itself this is the file step 1 tried).
      //    Only while the primary has no live bridge: its "not found" is final.
      if (!buffer && hosts.length > 0 && hosts.every((h) => h === '__local__')
        && !(await import('../ws/bridge-registry.js')).bridgeForHost('__local__').connected) {
        const { resolveReplicaCopy } = await import('./file-content-replica-copy.js')
        const copy = await resolveReplicaCopy(filePath)
        if (copy && copy.size <= MAX_FILE_SIZE) buffer = await fsp.readFile(copy.localPath)
      }
    }

    if (!buffer) {
      log.web.debug('v1 media not found', { filePath, session: session ?? '', cloud: CLOUD_MODE, hostAway })
      // A host that may have it has not answered: the answer is as it was, and says so beside it.
      if (hostAway) res.setHeader(MEDIA_RETRY_HEADER, MEDIA_RETRY_HOST_AWAY)
      res.status(404).json({ error: { code: 'not_found', message: 'Image not found' } })
      return
    }
    if (buffer.length > MAX_FILE_SIZE) {
      res.status(400).json({ error: { code: 'bad_request', message: 'File too large' } })
      return
    }
    res.setHeader('Content-Type', mime)
    res.setHeader('Cache-Control', 'private, max-age=3600')
    res.setHeader('Content-Length', buffer.length)
    res.send(buffer)
  } catch (err) {
    next(err)
  }
})
