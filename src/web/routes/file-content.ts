/**
 * Serve local or remote file content for the FileViewer overlay.
 *
 * GET /api/file-content?path=/absolute/path/to/file.ts&host=optional-ssh-host
 * PUT /api/file-content  { path, host?, content, expectedHash? }  → save an edit
 *
 * Security:
 * - Must be absolute path
 * - No directory traversal (explicit .. rejection)
 * - File size limit (512 KB for text content)
 * - Binary detection (first 8KB NUL scan)
 * - Localhost-only server
 *
 * The WRITE path reuses the read path's guards verbatim (`assertPathAllowed`) —
 * one sandbox for both verbs, so a future denylist entry can't protect reads
 * while leaving writes open. On top of that it refuses to clobber anything the
 * viewer can't faithfully round-trip (binary, >512 KB) and takes an optional
 * `expectedHash` for optimistic locking (mirrors the notes save contract).
 */

import { noteProtection, readableNoteText } from '../../core/notes/locked-note.js'
import { asleepFile } from '../../core/pods/asleep-copy.js'
import { POD_ASLEEP_FILE } from '../../core/pods/asleep-words.js'
import { podSleeps } from '../../core/pods/resting.js'
import { isGonePod, savedFile } from '../../core/pods/saved.js'
import { fileProtection } from '../../core/notes/locked-note-moves.js'
import { Router, type Request, type Response, type NextFunction } from 'express'
import path from 'node:path'
import { sqliteBaseOf, sqliteFileId, sqliteHasOpen, sqliteHasOpenIds } from '../../lib/sqlite.js'
import os from 'node:os'
import fs, { type Stats } from 'node:fs'
import fsp from 'node:fs/promises'
import { createFileReader } from '../../core/session-file-reader.js'
import type { DaemonFileReader } from '../../core/daemon-file-reader.js'
import { WALNUT_HOME, MEMORY_DIR } from '../../constants.js'
import { notesRoot } from '../../core/notes/note-paths.js'
import { confinesLocalFiles } from '../../core/server-role.js'
import { bus, EventNames } from '../../core/event-bus.js'
import { computeContentHash } from '../../utils/file-ops.js'
import { withUserFileLock } from '../../utils/user-file-lock.js'
import { listSnapshots, recordSnapshot, type SnapshotWriter } from '../../core/file-history.js'
import {
  conditionalFileHit,
  parseIfNoneMatch,
  rememberFileValidator,
} from './file-content-validator.js'
import { log } from '../../logging/index.js'
import { isPersonInOwnWindow } from './person-caller.js'
import { HOST_RECONNECTING, HostReconnectingError, HostStillLoadingError, boundHostRead, boundSharedHostRead, forgetSharedHostRead, isRemoteHost } from '../../core/hosts/remote-read-bound.js'
import { hostAwayKind } from '../middleware/link-failure-answer.js'
import { hostDisplayNameFor, inHostTerms } from '../../core/hosts/host-display-name.js'
import { markHandledFailure } from '../middleware/handled-failure.js'
import { hostTermsAtExit } from '../middleware/host-terms-at-exit.js'
import { secretsRoot } from '../../providers/secrets-core.js'
import { masterRoot } from '../../core/secrets/fleet-secrets.js'
import { sandboxUntrustedDoc } from '../untrusted-doc.js'
import { takesPreviewBridge, withPreviewBridge } from '../preview-bridge.js'
import { readPreviewSeed } from './preview-storage.js'
import { sshDirs } from '../../lib/ssh-home.js'
import { refusedSecretPath } from './secret-paths.js'

/** A file of a pod that is gone (core/pods/saved.ts) or asleep (core/pods/asleep-copy.ts), where this machine has it; null: ask its host. */
async function podFileHere(host: string | undefined, filePath: string): Promise<string | null> {
  return await savedFile(host, filePath) ?? await asleepFile(host, filePath)
}

/** Why a remote read failed, as the viewer says it: in the host's own name, never its alias. */
async function remoteReadSentence(host: string, err: unknown): Promise<string> {
  if (err instanceof HostReconnectingError) return err.message
  if (await isGonePod(host)) return 'This file was not kept: its task is done and the pod it was on was deleted.'
  if (await podSleeps(host)) return POD_ASLEEP_FILE
  const name = await hostDisplayNameFor(host)
  return `Cannot reach ${name}: ${inHostTerms(err instanceof Error ? err.message : String(err), host, name)}`
}

/** A raw remote read that failed: 503 (designed, no incident card) while the host is not answering, else 502. */
async function sendRemoteReadFailure(res: Response, host: string, err: unknown): Promise<void> {
  const reconnecting = err instanceof HostReconnectingError
  if (reconnecting) markHandledFailure(res)
  res.status(reconnecting ? 503 : 502).type('text/plain').send(await remoteReadSentence(host, err))
}

/**
 * In CLOUD mode a LOCAL file read (no `host=`) is confined to a small root
 * allowlist. The public box holds git-synced provider secrets (config.yaml),
 * auth.json (token hashes) and AWS creds; the old `..`-only check let any
 * paired-device token read them by absolute path. Remote reads (`host=`) still
 * go through the daemon on the target host and are unaffected. On the Mac
 * (trusted LAN, owner's own machine) the FileViewer needs the whole FS, so this
 * confinement is cloud-only.
 */
export function cloudLocalReadAllowed(absPath: string): boolean {
  const resolved = path.resolve(absPath)
  const roots = [
    path.join(os.tmpdir(), 'open-walnut'),
    path.join(os.tmpdir(), 'open-walnut-streams'),
    '/tmp/open-walnut',
    '/tmp/open-walnut-streams',
    // The daemon dir when another user on this machine owns /tmp/open-walnut (src/lib/daemon-dir.ts).
    path.join(os.homedir(), '.cache', 'open-walnut'),
    path.join(os.homedir(), '.open-walnut', 'tmp'), // daemon stream files (2026-08 move)
  ]
  return roots.some((r) => resolved === r || resolved.startsWith(r + path.sep))
}

/** The env `walnut demo` gives its server (src/commands/demo-home.ts demoChildEnv). */
const demoServer = (): boolean => !!process.env.WALNUT_DEMO_ROOT && !!process.env.WALNUT_DEMO_GENERATION

/** Is the path (or what it links to) inside one of the person's `.ssh` dirs? */
function underSshDir(filePath: string): boolean {
  let real = path.resolve(filePath)
  try { real = fs.realpathSync(real) } catch { /* not there yet: its own path */ }
  const dirs = sshDirs().flatMap((d) => { try { return [d, fs.realpathSync(d)] } catch { return [d] } })
  return inSshDirs(filePath, real, dirs)
}

/** underSshDir, its realpaths on fs/promises. */
async function underSshDirAsync(filePath: string): Promise<boolean> {
  const real = await fsp.realpath(path.resolve(filePath)).catch(() => path.resolve(filePath))
  const dirs = (await Promise.all(sshDirs().map(async (d) => { try { return [d, await fsp.realpath(d)] } catch { return [d] } }))).flat()
  return inSshDirs(filePath, real, dirs)
}

function inSshDirs(filePath: string, real: string, dirs: readonly string[]): boolean {
  return [path.resolve(filePath), real].some((p) => dirs.some((d) => p === d || p.startsWith(d + path.sep)))
}

/** Absolute paths / dirs whose contents are secrets — never served locally (their backups and write temps too). */
export function isSecretPath(absPath: string): boolean {
  const home = os.homedir()
  return refusedSecretPath(path.resolve(absPath), {
    // Fleet secrets: this machine's copies and the Mac's master (core/secrets/fleet-secrets.ts).
    roots: [secretsRoot(process.env, home), masterRoot(process.env, home)],
    pattern: /(^|\/)open-walnut\/secrets(-master)?(\/|$)/,
  })
}

export const fileContentRouter = Router()
// Every sentence these routes answer names a remote host as a person knows it.
fileContentRouter.use(hostTermsAtExit)

const MAX_FILE_SIZE = 512 * 1024 // 512 KB
/** Remote files over this read only their first MAX_FILE_SIZE bytes (base64 costs 4/3). */
const RANGE_READ_ABOVE = Math.ceil((MAX_FILE_SIZE * 4) / 3)

/**
 * Extensions served as byte-exact raw streams with a real Content-Type. Media,
 * PDF and images are rendered by the BROWSER's own viewer (PDF.js, image
 * decoder, media player); office documents by client-side libraries
 * (OfficePreview.tsx) fed from this same endpoint. Text decoding would corrupt
 * every one of these, which is why they bypass the JSON payload path.
 *
 * Exported so the cloud bridge relay (file-content-bridge.ts) serves the SAME
 * set — it previously kept a hand-copied table that silently drifted.
 */
export const RAW_INLINE_MIME: Record<string, string> = {
  // Video / audio — <video>/<audio> issue Range requests to seek.
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  // Documents the browser renders natively.
  pdf: 'application/pdf',
  // Office documents — rendered client-side by lazy-loaded open-source libs
  // (docx-preview / SheetJS / pptx-preview in OfficePreview.tsx), which fetch
  // these bytes from this raw endpoint. Legacy binary formats (.doc/.ppt) have
  // no browser renderer; they stay on the binary-download path.
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12',
  xlsb: 'application/vnd.ms-excel.sheet.binary.macroEnabled.12',
  xls: 'application/vnd.ms-excel',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  // Raster images (svg stays on the text path — it IS text).
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif',
  heic: 'image/heic',
  tiff: 'image/tiff',
  tif: 'image/tiff',
  // Web fonts a previewed page links relatively; a text decode would mangle them.
  woff2: 'font/woff2',
  woff: 'font/woff',
  ttf: 'font/ttf',
  otf: 'font/otf',
}

/**
 * Content types for the TEXT a previewed HTML page links relatively. Anything else
 * is text/plain, and a browser drops a stylesheet served as text/plain (a module
 * script fails on it outright): a design page linking `shared/base.css` rendered as
 * bare HTML in the Files preview (2026-09-26). `.ts` is deliberately absent, since
 * here it is TypeScript, not an MPEG transport stream.
 */
const RAW_TEXT_MIME: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  svg: 'image/svg+xml',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  cjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  map: 'application/json; charset=utf-8',
}

/** Shared with the cloud bridge relay so both edges answer the same type. */
/** `attachment` header for any file name: Node refuses a header holding a
 *  non-Latin-1 character, so the plain `filename` is an ASCII stand-in and the
 *  real name rides `filename*` (RFC 6266 / 5987). */
export function attachmentDisposition(filePath: string): string {
  const name = path.basename(filePath)
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_')
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`
}

export function rawTextMime(ext: string): string {
  return Object.hasOwn(RAW_TEXT_MIME, ext) ? RAW_TEXT_MIME[ext]! : 'text/plain; charset=utf-8'
}

/**
 * A text file as the raw route answers it, every edge alike (local, remote host, the companion's
 * relay and its copy). An HTML or SVG document runs sandboxed in an origin of its own, never with
 * Walnut's (untrusted-doc.ts), and an HTML one carries the Files preview's bridge (preview-bridge.ts).
 */
export function sendRawText(res: Response, ext: string, content: string, req?: Request): void | Promise<void> {
  const ctype = rawTextMime(ext)
  sandboxUntrustedDoc(res, ctype)
  if (!takesPreviewBridge(ext)) { res.type(ctype).send(content); return }
  if (!req) { res.type(ctype).send(withPreviewBridge(content)); return }
  // The page gets back what it kept the way a browser keeps a site's storage
  // (routes/preview-storage.ts), named by the URL path the browser asked for.
  return readPreviewSeed(req.originalUrl.split('?')[0]!).then((seed) => { res.type(ctype).send(withPreviewBridge(content, seed)) })
}

/** Per-write chunk when streaming remote bytes (matches DaemonFileReader.CHUNK_SIZE —
 *  one WS frame per chunk keeps corp SSH proxies from killing the tunnel). */
const REMOTE_STREAM_CHUNK = 1024 * 1024

/**
 * Parse an HTTP Range header against a known file size.
 * Returns null when absent (serve 200 full), 'unsatisfiable' for a bad/out-of-range
 * spec (serve 416), or the inclusive byte window. Only single ranges are supported —
 * that's all <video>/<audio> ever send.
 */
export function parseRangeHeader(
  header: string | undefined,
  size: number,
): { start: number; end: number } | 'unsatisfiable' | null {
  if (!header) return null
  if (size === 0) return 'unsatisfiable'
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m) return 'unsatisfiable'
  const [, startStr, endStr] = m
  if (startStr === '' && endStr === '') return 'unsatisfiable'
  if (startStr === '') {
    // Suffix range: last N bytes
    const suffix = Number(endStr)
    if (!Number.isSafeInteger(suffix) || suffix === 0) return 'unsatisfiable'
    return { start: Math.max(0, size - suffix), end: size - 1 }
  }
  const start = Number(startStr)
  const requestedEnd = endStr === '' ? size - 1 : Number(endStr)
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(requestedEnd)) return 'unsatisfiable'
  const end = Math.min(requestedEnd, size - 1)
  if (start >= size || start > end) return 'unsatisfiable'
  return { start, end }
}

/**
 * Serve a file's raw bytes with Range support — the playback path for video/audio
 * (<video src> issues Range requests to seek) and the universal download fallback.
 * Local: fs stream. Remote: daemon fs.readRange in 1MB chunks (never one whole-file
 * frame — see DaemonFileReader.CHUNK_THRESHOLD). Aborts cleanly when the player
 * cancels mid-stream (seek) so a whale video doesn't keep transferring.
 */
export async function serveRawBytes(
  req: Request,
  res: Response,
  filePath: string,
  host: string | undefined,
  ctype: string,
  download: boolean,
): Promise<void> {
  const isRemote = typeof host === 'string' && host.length > 0
  sandboxUntrustedDoc(res, ctype)

  let size: number
  if (isRemote) {
    const reader = (await createFileReader(host)) as DaemonFileReader
    let st: { size: number } | null
    try {
      st = await boundHostRead(host, () => reader.stat(filePath))
    } catch (err) {
      await sendRemoteReadFailure(res, host, err)
      return
    }
    if (st === null) {
      res.status(404).type('text/plain').send('File not found')
      return
    }
    size = st.size

    const range = parseRangeHeader(req.headers.range, size)
    if (range === 'unsatisfiable') {
      res.status(416).set('Content-Range', `bytes */${size}`).end()
      return
    }
    const start = range ? range.start : 0
    const end = range ? range.end : size - 1
    res.status(range ? 206 : 200)
    res.set({
      'Content-Type': ctype,
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
      ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
      ...(download ? { 'Content-Disposition': attachmentDisposition(filePath) } : {}),
    })

    let offset = start
    while (offset <= end) {
      if (res.destroyed || res.writableEnded) return // player aborted (e.g. seek)
      const want = Math.min(REMOTE_STREAM_CHUNK, end - offset + 1)
      let chunk: { buf: Buffer; eof: boolean } | null
      try {
        chunk = await reader.readRangeBytes(filePath, offset, want)
      } catch {
        res.destroy() // headers already sent — can only cut the connection
        return
      }
      if (chunk === null || chunk.buf.length === 0) { res.end(); return }
      const ok = res.write(chunk.buf)
      offset += chunk.buf.length
      if (!ok) {
        // Race drain against close: a player abort mid-backpressure would
        // otherwise never emit 'drain' and leak this promise forever.
        await new Promise<void>((resolve) => {
          const done = () => { res.off('drain', done); res.off('close', done); resolve() }
          res.once('drain', done)
          res.once('close', done)
        })
      }
    }
    res.end()
    return
  }

  // Local file
  let stat
  try {
    stat = await fsp.stat(filePath)
  } catch {
    res.status(404).type('text/plain').send('File not found')
    return
  }
  if (!stat.isFile()) {
    res.status(404).type('text/plain').send('Not a regular file')
    return
  }
  size = stat.size

  const range = parseRangeHeader(req.headers.range, size)
  if (range === 'unsatisfiable') {
    res.status(416).set('Content-Range', `bytes */${size}`).end()
    return
  }
  const start = range ? range.start : 0
  const end = range ? range.end : size - 1
  res.status(range ? 206 : 200)
  res.set({
    'Content-Type': ctype,
    'Content-Length': String(end - start + 1),
    'Accept-Ranges': 'bytes',
    ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
    ...(download ? { 'Content-Disposition': attachmentDisposition(filePath) } : {}),
  })
  if (end < start) { res.end(); return } // empty file — headers already say Content-Length: 0
  const stream = fs.createReadStream(filePath, { start, end })
  stream.on('error', () => res.destroy())
  // pipe() only unpipes on a client abort (a player seeking): close the fd too.
  res.on('close', () => stream.destroy())
  stream.pipe(res)
}

/** Detect binary content by scanning for NUL bytes in the first 8KB */
function isBinaryContent(buffer: Buffer): boolean {
  const scanLen = Math.min(buffer.length, 8192)
  for (let i = 0; i < scanLen; i++) {
    if (buffer[i] === 0) return true
  }
  return false
}

/** Validation failure with an HTTP-ish status — each edge maps its own shape. */
export class FileContentError extends Error {
  constructor(message: string, public statusCode = 400, public code?: string) {
    super(message)
    this.name = 'FileContentError'
  }
}

export interface FileContentPayload {
  content: string | null
  size: number
  truncated: boolean
  binary: boolean
  extension: string
  error?: string
  /** The read is still arriving from this host and goes on: ask again to join it. */
  loading?: { from: string }
  /** `host_reconnecting`: the host is not answering now. The viewer asks again on its own. */
  code?: string
  /**
   * Hash of the bytes served, for the editor's optimistic lock on save. Present
   * only for a complete text read — a TRUNCATED payload deliberately has none,
   * because hashing the first 512 KB would let a save round-trip a partial file
   * back over the whole thing. No hash → the editor stays read-only.
   */
  contentHash?: string
  /** A hidden note (docs/reference/locked-notes.md): `content` is its frontmatter and stub. */
  hidden?: true
}

const DATABASE_FILE = /\.(?:sqlite3?|db)(?:-wal|-shm|-journal)?$/i

/** A database file (or side file) inside Walnut's home: its databases, which the server keeps open. */
function walnutDatabaseFile(filePath: string): boolean {
  if (!DATABASE_FILE.test(filePath)) return false
  const rel = path.relative(path.resolve(WALNUT_HOME), path.resolve(filePath))
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

/**
 * The path sandbox BOTH verbs share. Validates + normalizes a caller-supplied
 * path and reports whether it addresses a remote host.
 *
 * Extracted so read and write can never drift: every guard added here applies to
 * both. `intent` only widens the cloud-mode rule — see below.
 *
 * Throws FileContentError for anything invalid/forbidden; returns the local
 * absolute path (`~` expanded) or, for remote, the path untouched (the daemon
 * expands `~` against the remote HOME).
 *
 * It is assertPathShapeAllowed, then for a local path assertLocalFileAllowed, which stats it.
 */
export function assertPathAllowed(
  rawPath: unknown,
  host: string | undefined,
  intent: 'read' | 'write' = 'read',
): { filePath: string; isRemote: boolean } {
  const allowed = assertPathShapeAllowed(rawPath, host, intent)
  if (!allowed.isRemote) assertLocalFileAllowed(allowed.filePath)
  return allowed
}

/**
 * The checks of assertPathAllowed that read only the path and this server's role, never the disk.
 * Alone it is not the sandbox, so it is not exported: a local path must clear
 * assertLocalFileAllowed (or the async form in statPathAllowed) too before anything reads it, or a
 * plain open and close of a database this server has open drops SQLite's locks on it
 * (src/lib/sqlite.ts fileConnections).
 */
function assertPathShapeAllowed(
  rawPath: unknown,
  host: string | undefined,
  intent: 'read' | 'write' = 'read',
): { filePath: string; isRemote: boolean } {
  if (!rawPath || typeof rawPath !== 'string') {
    throw new FileContentError('Missing or invalid path parameter', 400)
  }
  // No directory traversal
  if (rawPath.includes('..')) {
    throw new FileContentError('Invalid path', 400)
  }

  // Expand `~`/`~/…` for local reads; remote keeps `~` (daemon expands it).
  let filePath = rawPath
  const isRemote = typeof host === 'string' && host.length > 0
  if (!isRemote && (filePath === '~' || filePath.startsWith('~/'))) {
    filePath = os.homedir() + filePath.slice(1)
  }
  if (!isRemote && !path.isAbsolute(filePath)) {
    throw new FileContentError('Path must be absolute', 400)
  }
  if (!isRemote && confinesLocalFiles()) {
    // A box that is not the user's own machine (confinesLocalFiles): confine local reads to safe roots and never serve secret files.
    if (isSecretPath(filePath) || !cloudLocalReadAllowed(filePath)) {
      throw new FileContentError('Path not permitted', 403)
    }
    // …and never WRITE a local file there at all. The cloud replica's only
    // readable roots ARE its live session state (the daemon's runtime dir, the
    // stream JSONLs) — handing a paired device an editor for those is a
    // corruption vector with no user-facing purpose. Remote (`host=`) writes are
    // unaffected: they execute on the trusted exec host's daemon.
    if (intent === 'write') {
      throw new FileContentError('Editing files is not available in cloud mode', 403)
    }
  }
  return { filePath, isRemote }
}

const OPEN_DATABASE = 'This database is open in Walnut and cannot be read as a file'

/** The checks of assertPathAllowed that ask the disk about a local path (after assertPathShapeAllowed). */
function assertLocalFileAllowed(filePath: string): void {
  if (!confinesLocalFiles() && demoServer() && underSshDir(filePath)) {
    // Walnut Demo: the person's own keys never leave through a Demo page or a Demo session,
    // whether "Use my SSH hosts" is on or not (2026-11-12 review).
    throw new FileContentError('Path not permitted', 403)
  }
  if (sqliteHasOpen(filePath) || walnutDatabaseFile(filePath)) {
    // A database this server may have open (or its -wal/-shm), on any thread: opening and closing
    // it here would drop SQLite's own locks on it, and another process could then truncate it
    // under the server. Walnut's own databases by name, since a worker's connections are not in
    // this thread's registry.
    throw new FileContentError(OPEN_DATABASE, 409)
  }
}

/** assertLocalFileAllowed with each disk read on fs/promises; `stat` is filePath's own (null: it could not be stat'd). */
async function assertLocalFileAllowedAsync(filePath: string, stat: Stats | null): Promise<void> {
  if (!confinesLocalFiles() && demoServer() && await underSshDirAsync(filePath)) throw new FileContentError('Path not permitted', 403)
  if (walnutDatabaseFile(filePath)) throw new FileContentError(OPEN_DATABASE, 409)
  const own = stat ? sqliteFileId(stat) : null
  const base = sqliteBaseOf(filePath)
  const baseId = base === filePath ? null : await fsp.stat(base).then(sqliteFileId, () => null)
  if (sqliteHasOpenIds(filePath, base === filePath ? [own] : [baseId, own])) throw new FileContentError(OPEN_DATABASE, 409)
}

/** What statPathAllowed answers: a remote path to stat on its host, or a local path's stat. */
export type AllowedPathStat =
  | { filePath: string; isRemote: true }
  | { filePath: string; isRemote: false; stat: Stats | null; code?: string }

/**
 * assertPathAllowed for a path a request lists among others (POST /api/files/exists, the task
 * detail's link pills), with no synchronous fs call: the same refusals and errors, its disk
 * checks on fs/promises. A local path is stat'd here, and its stat is the answer (null, with the
 * error's code, when it could not be stat'd): nothing is opened, so SQLite's locks on a database
 * this server has open stay as they are, and the open-database check reuses the stat's inode. A
 * remote path comes back as assertPathAllowed returns it, for its host to stat.
 */
export async function statPathAllowed(rawPath: unknown, host: string | undefined): Promise<AllowedPathStat> {
  const { filePath, isRemote } = assertPathShapeAllowed(rawPath, host, 'read')
  if (isRemote) return { filePath, isRemote: true }
  let stat: Stats | null = null
  let code: string | undefined
  try { stat = await fsp.stat(filePath) } catch (err) { code = (err as NodeJS.ErrnoException).code }
  await assertLocalFileAllowedAsync(filePath, stat)
  return { filePath, isRemote: false, stat, ...(code ? { code } : {}) }
}

/**
 * Out-parameter for a caller that wants the stat this read already took —
 * today the conditional-GET validator cache (file-content-validator.ts).
 *
 * Deliberately NOT a field on FileContentPayload: that JSON shape is a wire
 * contract the iOS app reads. Passing this object is also what OPTS IN to the
 * extra remote stat, so GET /api/v1/file-content (which passes nothing) costs
 * exactly what it cost before.
 */
export interface FileReadMeta {
  mtimeMs?: number
  size?: number
}

/** The shared-read key of a remote file's viewer payload (boundSharedHostRead). */
function remoteFileReadKey(filePath: string): string {
  return `file-content:${filePath}`
}

/**
 * A remote file as the viewer shows it, plus the stat its validator is built
 * from. Over RANGE_READ_ABOVE only the bytes the viewer shows cross the link
 * (one fs.readRange), as the local branch reads only them: a 24MB log at 1MB/s
 * took 88s whole, to show its first 512KB.
 */
async function readRemoteFile(host: string, filePath: string, ext: string): Promise<{ payload: FileContentPayload; stat?: { mtimeMs: number; size: number } }> {
  const notFound: FileContentPayload = { content: null, size: 0, truncated: false, binary: false, error: 'File not found', extension: ext }
  const reader = (await createFileReader(host)) as DaemonFileReader
  // Stat BEFORE the read, never after. Pairing a FRESH (mtimeMs, size) with a
  // hash taken from OLDER bytes is the one combination that could serve a wrong
  // 304; taken first, a change mid-read only costs a cache miss later. Failure
  // here (old daemon without fs.stat) just leaves no validator and no size, so
  // the whole read below runs. A glob path is never stat'ed (readFile finds it).
  let stat: { mtimeMs: number; size: number } | undefined
  if (!filePath.includes('*')) {
    try {
      const st = await reader.stat(filePath)
      if (st === null) return { payload: notFound }
      stat = { mtimeMs: st.mtimeMs, size: st.size }
    } catch { /* no validator for this read */ }
  }
  // A file the viewer shows only the head of: read only that head. It comes
  // base64 (4/3 of its size), so below RANGE_READ_ABOVE the whole file as text
  // is the smaller transfer and stays the read.
  if (stat && stat.size > RANGE_READ_ABOVE) {
    try {
      const part = await reader.readRangeBytes(filePath, 0, MAX_FILE_SIZE)
      if (part === null) return { payload: notFound }
      return {
        stat,
        // No hash: a truncated payload is never a save base (FileContentPayload.contentHash).
        payload: { content: part.buf.toString('utf-8'), size: part.fileSize || stat.size, truncated: true, binary: false, extension: ext },
      }
    } catch (err) {
      if (!/unknown command/i.test(err instanceof Error ? err.message : String(err))) throw err
      /* a daemon without fs.readRange: the whole read below, as before */
    }
  }
  const content = await reader.readFile(filePath)
  if (content === null) return { stat, payload: notFound }
  const truncated = content.length > MAX_FILE_SIZE
  return {
    stat,
    payload: {
      content: truncated ? content.slice(0, MAX_FILE_SIZE) : content,
      size: content.length,
      truncated,
      binary: false,
      extension: ext,
      // Only a WHOLE read gets a hash (see FileContentPayload.contentHash).
      ...(truncated ? {} : { contentHash: computeContentHash(content) }),
    },
  }
}

/**
 * Read a file's text content as the FileViewer JSON payload — the ONE
 * implementation shared by the internal route and GET /api/v1/file-content.
 * ALL the security guards live here so every edge gets the identical sandbox:
 * traversal rejection, absolute-path requirement, and (cloud mode) the
 * safe-root allowlist + secret-path denylist.
 *
 * Missing/unreadable files come back as a payload with `error` set (never a
 * throw) — the legacy viewer contract. Throws FileContentError only for
 * invalid/forbidden requests.
 */
export async function readFileContentPayload(
  rawPath: unknown,
  host: string | undefined,
  meta?: FileReadMeta,
): Promise<FileContentPayload> {
  const { filePath, isRemote } = assertPathAllowed(rawPath, host, 'read')

  const ext = path.extname(filePath).slice(1).toLowerCase()

  const kept = isRemote ? await podFileHere(host, filePath) : null
  if (kept) return readFileContentPayload(kept, undefined, meta)

  if (isRemote) {
    // Remote file via its host's daemon, within the host-read deadline
    // (core/hosts/remote-read-bound.ts): a host that is not answering is said at
    // once, or within seconds when a connected link went quiet; a link still
    // delivering keeps the read going. Shared: a request for a file whose read
    // is already running joins it, and one cut short by the deadline leaves its
    // result to the next request, so a retry on a slow link is not a restart.
    try {
      const read = await boundSharedHostRead(host, remoteFileReadKey(filePath), () => readRemoteFile(host as string, filePath, ext))
      if (meta && read.stat) { meta.mtimeMs = read.stat.mtimeMs; meta.size = read.stat.size }
      return { ...read.payload }
    } catch (err) {
      return {
        content: null,
        size: 0,
        truncated: false,
        binary: false,
        error: await remoteReadSentence(host as string, err),
        extension: ext,
        // Still arriving on a link that answers: the viewer asks again at once,
        // which joins the read (boundSharedHostRead), rather than showing this.
        // Not answering now: the viewer asks again on a clock until it is back.
        ...(err instanceof HostStillLoadingError ? { loading: { from: err.from } }
          : err instanceof HostReconnectingError ? { code: HOST_RECONNECTING } : {}),
      }
    }
  }

  // Local file
  let stat
  try {
    stat = await fsp.stat(filePath)
  } catch {
    return { content: null, size: 0, truncated: false, binary: false, error: 'File not found', extension: ext }
  }
  if (!stat.isFile()) {
    return { content: null, size: 0, truncated: false, binary: false, error: 'Not a regular file', extension: ext }
  }
  // Free for the local path: the read already stats, so the validator cache
  // costs no extra syscall (see FileReadMeta).
  if (meta) { meta.mtimeMs = stat.mtimeMs; meta.size = stat.size }

  // Binary detection
  const fd = await fsp.open(filePath, 'r')
  try {
    const probe = Buffer.alloc(Math.min(8192, stat.size))
    await fd.read(probe, 0, probe.length, 0)
    if (isBinaryContent(probe)) {
      return { content: null, size: stat.size, truncated: false, binary: true, extension: ext }
    }
  } finally {
    await fd.close()
  }

  const truncated = stat.size > MAX_FILE_SIZE
  const buffer = truncated
    ? await readPartial(filePath, MAX_FILE_SIZE)
    : await fsp.readFile(filePath)
  const content = buffer.toString('utf-8')
  // A hidden note's text is shown only on the Notes page (docs/reference/locked-notes.md): every
  // edge of this read (the Files panel, the phone, a session's `api` call) gets its frontmatter and
  // stub, and no hash, so the editor stays read-only.
  if (noteProtection(content) === 'hidden') {
    return { content: readableNoteText(content), size: stat.size, truncated: false, binary: false, extension: ext, hidden: true }
  }
  return {
    content,
    size: stat.size,
    truncated,
    binary: false,
    extension: ext,
    // Only a WHOLE read gets a hash — see FileContentPayload.contentHash.
    ...(truncated ? {} : { contentHash: computeContentHash(content) }),
  }
}

/** Result of a successful save. */
export interface FileWriteResult {
  ok: true
  size: number
  contentHash: string
}

/**
 * Out-parameter carrying what the file looked like BEFORE this write.
 *
 * Attribution, not contract: after the 2026-09-05 incident (the Files panel put a
 * stale copy back over a newer file four times) the logs could prove WHEN Walnut
 * wrote and WHAT SIZE, but not which bytes it replaced or which lock token it
 * presented — so the root cause took a day of log archaeology instead of one grep.
 * Kept off FileWriteResult on purpose: that JSON shape is a wire contract the iOS
 * app reads.
 */
export interface FileWriteMeta {
  /** Hash of the bytes this write replaced; null = the file did not exist. */
  previousHash?: string | null
  previousSize?: number
}

/**
 * Why a write was refused. Worth distinguishing in the log because the two mean
 * opposite things about who is at fault: `stale-lock` is the guard working as
 * designed (someone else edited the file first, and the editor will merge or ask),
 * while `unlocked-machine-write` is a CLIENT BUG reaching the server — an
 * automatic write that never presented a token at all.
 */
export type FileConflictReason = 'stale-lock' | 'unlocked-machine-write' | 'unverified-base'

/**
 * ONE line per write, and one per refusal, shared by BOTH write edges (the
 * console's PUT and /api/v1's, which the iOS app uses). Both edges log through
 * here on purpose: "who overwrote my file?" is unanswerable if one of the two
 * writers in the system is invisible.
 *
 * Never the content itself: hashes, sizes and who asked.
 */
export function logFileWrite(a: {
  path: unknown
  host: string | undefined
  writer: SnapshotWriter
  origin?: string
  expectedHash: unknown
  meta: FileWriteMeta
  result: FileWriteResult
}): void {
  log.web.info('file write', {
    path: typeof a.path === 'string' ? a.path : '(invalid)',
    host: a.host,
    writer: a.writer,
    origin: a.origin,
    hashBefore: a.meta.previousHash === null ? '(new file)' : a.meta.previousHash,
    hashAfter: a.result.contentHash,
    expectedHash: typeof a.expectedHash === 'string' ? a.expectedHash : '(none)',
    sizeBefore: a.meta.previousSize,
    sizeAfter: a.result.size,
    // The tell of the 2026-09-05 incident, and cheap to spot: a write whose token
    // matched the file it replaced but whose bytes are SMALLER than what was there
    // is a candidate stale-copy write-back.
    shrankBy: a.meta.previousSize != null && a.meta.previousSize > a.result.size
      ? a.meta.previousSize - a.result.size
      : undefined,
  })
}

/** Counterpart of logFileWrite for a 409. See FileConflictReason for why `reason` matters. */
export function logFileWriteRefused(a: {
  path: unknown
  host: string | undefined
  writer: SnapshotWriter
  origin?: string
  expectedHash: unknown
  content: unknown
  meta: FileWriteMeta
  err: FileConflictError
}): void {
  const attemptedSize = typeof a.content === 'string' ? Buffer.byteLength(a.content, 'utf-8') : undefined
  log.web.warn('file write refused', {
    path: typeof a.path === 'string' ? a.path : '(invalid)',
    host: a.host,
    writer: a.writer,
    origin: a.origin,
    reason: a.err.reason,
    expectedHash: typeof a.expectedHash === 'string' ? a.expectedHash : '(none)',
    currentHash: a.err.currentHash,
    hashBefore: a.meta.previousHash === null ? '(new file)' : a.meta.previousHash,
    sizeBefore: a.meta.previousSize,
    attemptedSize,
    // What the refusal saved. A large positive number is the incident this guard
    // exists for, caught instead of shipped.
    wouldHaveShrunkBy: a.meta.previousSize != null && attemptedSize != null
      && a.meta.previousSize > attemptedSize
      ? a.meta.previousSize - attemptedSize
      : undefined,
  })
}

/** A save rejected because the file changed under the editor (HTTP 409). */
export class FileConflictError extends Error {
  constructor(
    public currentHash: string,
    public reason: FileConflictReason = 'stale-lock',
  ) {
    super('File was modified externally')
    this.name = 'FileConflictError'
  }
}

/**
 * The reads a remote save makes before it writes: the size guard, the bytes it
 * replaces (null: a new file), and for a new file that its directory exists.
 * Run inside boundHostRead by the save, so they answer in time or not at all.
 */
async function remoteSaveChecks(host: string, filePath: string): Promise<{ reader: DaemonFileReader; current: string | null }> {
  const reader = (await createFileReader(host)) as DaemonFileReader
  // stat FIRST, for the same reason the local branch does: a file bigger than
  // the editor can load must be refused before we read it, not truncated by the
  // save. A daemon too old for fs.stat throws; treat that as "can't verify" and
  // fall through to the read (which is itself size-guarded by readFile).
  try {
    const st = await reader.stat(filePath)
    if (st && st.size > MAX_FILE_SIZE) {
      throw new FileContentError('File is larger than the editor can load: saving would truncate it', 409)
    }
  } catch (err) {
    if (err instanceof FileContentError) throw err
    /* stat unavailable: the read below is the fallback guard */
  }
  const current = await reader.readFile(filePath)
  if (current === null) {
    // Creating a remote file: the daemon's fs.write does `mkdir -p`, so refuse
    // here if the parent is missing. Matches the local branch: a save into a
    // directory that doesn't exist is a typo, and silently materializing a tree
    // on a remote host is worse than a clear error.
    //
    // fs.stat (not fs.ls) because it distinguishes absent from empty: listDir
    // returns [] for BOTH a failed call and an empty directory.
    let parentExists: boolean
    try {
      parentExists = (await reader.stat(path.dirname(filePath))) !== null
    } catch {
      parentExists = true // old daemon without fs.stat: don't block the save
    }
    if (!parentExists) {
      throw new FileContentError(`Directory does not exist on ${await hostDisplayNameFor(host)}: ${path.dirname(filePath)}`, 404)
    }
  }
  return { reader, current }
}

/** How a remote save that failed after its checks is answered (both edges, web and v1). */
export interface RemoteSaveFailure {
  status: 502 | 503
  /** HOST_RECONNECTING for a host not answering now; none for the host's own refusal. */
  code?: typeof HOST_RECONNECTING
  message: string
}

/**
 * A remote save's failure, told by the error's kind (providers/link-failure.ts),
 * never by its words, and said in the host's name. Null for a local save, whose
 * errors are the route's own.
 *  - no link when the write went out: nothing was written (503, reconnecting);
 *  - the link went away under the write, or nothing answered it: it may have
 *    landed (503, reconnecting; the next save is guarded by the lock, so a write
 *    that did land is asked about, never overwritten blindly);
 *  - anything else is the host's own answer (502, in its words).
 * A gate review (2026-10-05) saw a save during an ssh outage answer a raw 500,
 * "Command failed: ssh ...", which a message pattern here had missed.
 */
export async function remoteSaveFailure(err: unknown, host: string | null | undefined): Promise<RemoteSaveFailure | null> {
  if (!isRemoteHost(host)) return null
  const name = await hostDisplayNameFor(host)
  // A link failure, or an untagged error that says its host is away (a request that never left): hostAwayKind.
  const link = hostAwayKind(err)
  if (link === 'no-link') return { status: 503, code: HOST_RECONNECTING, message: `Nothing was saved. Can't reach ${name} right now.` }
  if (link) {
    return {
      status: 503, code: HOST_RECONNECTING,
      message: `${name} stopped answering during the save, so it may not have landed. Your text is still in the editor: press Try again. If it did land, you are asked before anything is overwritten.`,
    }
  }
  const msg = err instanceof Error ? err.message : String(err)
  return { status: 502, message: `Could not save on ${name}: ${inHostTerms(msg, host, name)}` }
}

/**
 * Write a file's text content — the editor's save path, shared by the internal
 * route and PUT /api/v1/file-content.
 *
 * Refuses everything the viewer can't faithfully round-trip, because for a save
 * "render it approximately" means "destroy the rest of the file":
 *   - a path outside the read sandbox        → 400/403 (assertPathAllowed)
 *   - content over MAX_FILE_SIZE             → 413
 *   - an existing file that reads as BINARY  → 415 (a text editor must not
 *     overwrite a binary; the viewer never showed its bytes to begin with)
 *   - an existing file over MAX_FILE_SIZE    → 409 truncated_source (the editor
 *     only ever held the first 512 KB, so saving would delete the tail)
 *   - a stale `expectedHash`                 → 409 (FileConflictError)
 *
 * Creating a NEW file is allowed (the tree's "new file" affordance) — a missing
 * target with no expectedHash is not a conflict. Parent dirs are NOT created:
 * an editor save into a non-existent directory is a typo, not an intent.
 */
export async function writeFileContentPayload(
  rawPath: unknown,
  host: string | undefined,
  content: unknown,
  expectedHash?: unknown,
  meta?: FileWriteMeta,
  writer?: SnapshotWriter,
  /**
   * `'content'` = the caller computed `expectedHash` FROM the bytes it is
   * replacing. Anything else (including absent) = it quoted a token it was
   * holding, which is the shape that produced five stale-copy write-backs, and an
   * automatic write claiming nothing is refused below.
   */
  baseFrom?: unknown,
): Promise<FileWriteResult> {
  const { filePath, isRemote } = assertPathAllowed(rawPath, host, 'write')
  if (typeof content !== 'string') {
    throw new FileContentError('content (string) is required', 400)
  }
  if (expectedHash != null && typeof expectedHash !== 'string') {
    throw new FileContentError('expectedHash must be a string', 400)
  }
  // A write NOBODY PRESSED must carry a lock. `expectedHash` is optional on this
  // route because creating a file has nothing to lock against, and that option is
  // exactly what makes an automatic write dangerous: with no token the checks
  // below are skipped and the bytes land unconditionally. A human save that loses
  // its token still gets its 409 dialog and a Save-again; an auto-write has no
  // human in the loop, so the server refuses it outright rather than trusting the
  // client to have kept its bookkeeping straight (2026-09-05: a stale copy of a
  // remote design doc replaced a newer file four times, and the only reason the
  // lock could be bypassed at all was that the client chose the token).
  const machineWrite = writer === 'live' || writer === 'merge'
  const unlockedMachineWrite = machineWrite && (typeof expectedHash !== 'string' || expectedHash.length === 0)
  // A machine write must also prove its token came from BYTES, not from a ref.
  //
  // The 2026-09-08 recurrence is why a lock alone is not enough: the editor sent a
  // token that genuinely matched the file on disk, together with text from a
  // three-day-old cached copy, because the token was read out of a ref that had
  // moved on while the buffer had not. The server cannot tell those apart — a
  // matching hash is a matching hash — so it demands the claim instead, and only a
  // client that derives the token from the base bytes can make it. That also means
  // a TAB STILL RUNNING AN OLD BUNDLE is fenced out here, with no reload needed.
  const unverifiedBase = machineWrite && baseFrom !== 'content'
  // Only Walnut's Lock writes a locked note's file (docs/reference/locked-notes.md): a copy written
  // here would read as locked and could never be edited again. A hidden note is written only on
  // the Notes page, so this editor never hides one either.
  const nextKind = noteProtection(content)
  if (nextKind === 'locked') {
    throw new FileContentError('This text is a locked note\'s file (its mark and envelope): only Walnut\'s Lock writes one.', 400, 'locked_note_text')
  }
  if (nextKind === 'hidden') {
    throw new FileContentError('This text hides a note (its frontmatter carries walnut_hidden: 1): a note is hidden only on the Notes page.', 400, 'hidden_note_text')
  }
  if (Buffer.byteLength(content, 'utf-8') > MAX_FILE_SIZE) {
    throw new FileContentError(
      `Content too large to save (max ${MAX_FILE_SIZE} bytes) — the editor only loads the first ${MAX_FILE_SIZE} bytes of a file`,
      413,
    )
  }
  const nextHash = computeContentHash(content)

  if (isRemote) {
    // Remote: read-compare-write over the daemon. There is no remote file lock,
    // so the hash check is the only guard — same best-effort contract the notes
    // save has, and the window is one WS round-trip.
    // Everything before the write is a read, bounded like every read
    // (remote-read-bound.ts): a host still connecting, or a link gone silent,
    // answers 503 within seconds and NOTHING is written (it took 30 to 60s, then
    // a 502 naming the alias). Only the write itself runs unbounded.
    const { reader, current } = await boundHostRead(host as string, () => remoteSaveChecks(host as string, filePath))
    if (current !== null) {
      assertOverwritable(current, filePath)
      // Fill `meta` BEFORE either refusal, so a refused write can still be logged
      // with the bytes it would have replaced. A guard nobody can see firing is
      // one nobody can tell has regressed.
      if (meta) {
        meta.previousHash = computeContentHash(current)
        meta.previousSize = Buffer.byteLength(current, 'utf-8')
      }
      if (unlockedMachineWrite) throw new FileConflictError(computeContentHash(current), 'unlocked-machine-write')
      if (unverifiedBase) throw new FileConflictError(computeContentHash(current), 'unverified-base')
      if (expectedHash && computeContentHash(current) !== expectedHash) {
        throw new FileConflictError(computeContentHash(current), 'stale-lock')
      }
    } else {
      if (meta) meta.previousHash = null
    }
    await reader.writeFile(filePath, content)
    // A read of the old bytes, running or kept for a retry, must not be served after this.
    forgetSharedHostRead(host as string, remoteFileReadKey(filePath))
    log.web.info('file saved (remote)', { path: filePath, host, size: Buffer.byteLength(content, 'utf-8') })
    return { ok: true, size: Buffer.byteLength(content, 'utf-8'), contentHash: nextHash }
  }

  // Parent dir must already exist, checked BEFORE taking the lock: for a path in
  // Walnut's own data the lock is `<file>.lock` and taking it makes the missing
  // directory, the opposite of this endpoint's contract.
  const parent = path.dirname(filePath)
  try {
    const pstat = await fsp.stat(parent)
    if (!pstat.isDirectory()) throw new FileContentError(`Not a directory: ${parent}`, 400)
  } catch (err) {
    if (err instanceof FileContentError) throw err
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new FileContentError(`Directory does not exist: ${parent}`, 404)
    }
    throw err
  }

  // Local: check + write under the file lock, so a concurrent agent write (which
  // takes the same lock via writeFileChecked) can't slip between them. A user
  // file's lock lives under WALNUT_HOME, never beside it (a Gemfile.lock is the
  // lock path of a Gemfile).
  const conflict = await withUserFileLock(filePath, async () => {
    let stat
    try {
      stat = await fsp.stat(filePath)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      stat = null // new file — nothing to conflict with
    }
    if (stat) {
      if (!stat.isFile()) throw new FileContentError('Not a regular file', 400)
      if (stat.size > MAX_FILE_SIZE) {
        throw new FileContentError(
          'File is larger than the editor can load: saving would truncate it',
          409,
        )
      }
      const current = await fsp.readFile(filePath, 'utf-8')
      assertOverwritable(current, filePath)
      // Fill `meta` BEFORE either refusal — see the remote branch.
      if (meta) {
        meta.previousHash = computeContentHash(current)
        meta.previousSize = stat.size
      }
      if (unlockedMachineWrite) {
        return { hash: computeContentHash(current), reason: 'unlocked-machine-write' as const }
      }
      if (unverifiedBase) {
        return { hash: computeContentHash(current), reason: 'unverified-base' as const }
      }
      if (expectedHash && computeContentHash(current) !== expectedHash) {
        return { hash: computeContentHash(current), reason: 'stale-lock' as const }
      }
    } else if (meta) {
      meta.previousHash = null
    }
    await fsp.writeFile(filePath, content, 'utf-8')
    return null
  })
  if (conflict) throw new FileConflictError(conflict.hash, conflict.reason)

  log.web.info('file saved', { path: filePath, size: Buffer.byteLength(content, 'utf-8') })
  return { ok: true, size: Buffer.byteLength(content, 'utf-8'), contentHash: nextHash }
}

/**
 * `dir`-relative path of `filePath`, or null when it isn't inside `dir`.
 * Segment-wise via path.relative, so a sibling directory whose name merely
 * starts with `dir` (`…/notes-backup/x.md` vs `…/notes/`) is not a match.
 */
/** The host alias that means "this machine, through its own daemon". */
const LOCAL_HOST_ALIAS = '__local__'

function relativeInside(dir: string, filePath: string): string | null {
  const rel = path.relative(dir, filePath)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null
  return rel.split(path.sep).join('/')
}

/**
 * A file this endpoint just wrote may be the SAME DOCUMENT another surface is
 * showing under a different name: a vault note open in the /notes editor, a
 * memory file open on /memory. Those surfaces listen for the document's own
 * event, so a plain file save has to announce itself in their language or they
 * keep showing pre-edit text until they happen to re-read (and their next save
 * then 409s on the user's own change).
 *
 * LOCAL paths only: a real `host=` write lands on another machine, where the same
 * absolute path is a different file and this server's vault is not involved.
 * `__local__` is this machine addressed through its own daemon, so it counts as
 * local here even though the write itself took the remote branch.
 * Never throws — an announcement must not turn a successful save into an error.
 */
export function announceSavedDoc(
  filePath: string,
  host: string | undefined,
  contentHash: string,
): void {
  try {
    if (host && host !== LOCAL_HOST_ALIAS) return
    const noteRel = relativeInside(notesRoot(), filePath)
    if (noteRel !== null) {
      if (!noteRel.endsWith('.md')) return // attachments aren't notes
      // Canonical `notes/{vault-path-without-.md}` — the ONE name every emitter
      // uses (notes-v2, the legacy global-notes route, the agent files tool).
      bus.emit(
        EventNames.NOTES_UPDATED,
        { source: `notes/${noteRel.replace(/\.md$/, '')}`, contentHash },
        ['web-ui'],
        { source: 'file-content' },
      )
      return
    }
    const memRel = relativeInside(MEMORY_DIR, filePath)
    if (memRel !== null) {
      bus.emit(
        'memory:updated',
        { path: memRel, contentHash },
        ['web-ui'],
        { source: 'file-content' },
      )
    }
  } catch (err) {
    log.web.warn('file-content: doc-updated announce skipped', {
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

/** Refuse to let a TEXT editor overwrite bytes it could never have displayed. */
function assertOverwritable(current: string, filePath: string): void {
  if (isBinaryContent(Buffer.from(current.slice(0, 8192), 'utf-8'))) {
    throw new FileContentError(`Refusing to overwrite a binary file: ${path.basename(filePath)}`, 415)
  }
  // A locked or hidden note (wherever its file is) is written only on the Notes page (docs/reference/locked-notes.md).
  const kind = noteProtection(current)
  if (kind) {
    throw new FileContentError(`${path.basename(filePath)} is a ${kind} note: open it in Notes and press Show to change it.`, 423, `note_${kind}`)
  }
}

/**
 * Serve a file's bytes directly with a real Content-Type so the client treats
 * it as a standalone document — the ONE raw-mode implementation shared by the
 * internal route (?raw=1, the web console's HTML preview iframe) and
 * GET /api/v1/file-content?raw=1 (the iOS app's WKWebView HTML preview).
 * Serving via `src`/URL gives the page its own document URL, so in-page
 * anchors and scripts resolve against the file itself instead of the SPA.
 *
 * Runs the SAME sandbox as the JSON payload path (assertPathAllowed): both
 * edges throw FileContentError for invalid/forbidden requests, which each
 * caller maps onto its own error envelope.
 */
export async function serveRawFileContent(
  req: Request,
  res: Response,
  rawPath: unknown,
  rawHost: string | undefined,
  download: boolean,
): Promise<void> {
  const { filePath, isRemote } = assertPathAllowed(rawPath, rawHost, 'read')
  const kept = isRemote ? await podFileHere(rawHost, filePath) : null
  if (kept) { await serveRawFileContent(req, res, kept, undefined, download); return }
  const ext = path.extname(filePath).slice(1).toLowerCase()

  // A hidden note's bytes never leave here, as a download either: its frontmatter and stub, as the JSON read gives.
  if (!isRemote && ext === 'md' && (await fileProtection(filePath)) === 'hidden') {
    let text: string
    try { text = await fsp.readFile(filePath, 'utf-8') } catch { res.status(404).type('text/plain').send('File not found'); return }
    await sendRawText(res, ext, readableNoteText(text), req)
    return
  }

  // Media/PDF/image playback + universal download: byte-exact streaming with
  // Range support. Text decoding would corrupt these, so they take their own path.
  // hasOwn guard: a file named e.g. "x.constructor" must not hit Object.prototype.
  const inlineType = Object.hasOwn(RAW_INLINE_MIME, ext) ? RAW_INLINE_MIME[ext] : undefined
  if (download || inlineType) {
    const ctype = inlineType ?? 'application/octet-stream'
    await serveRawBytes(req, res, filePath, isRemote ? rawHost : undefined, ctype, download)
    return
  }

  // Read may throw on a remote transport failure (DaemonFileReader.readFile
  // only returns null for ENOENT). Catch it so the viewer gets a clean
  // text/plain error instead of the outer error handler's JSON/stack body.
  let content: string | null = null
  try {
    if (isRemote) {
      content = await boundHostRead(rawHost as string, async () => (await createFileReader(rawHost as string)).readFile(filePath))
    } else {
      content = await fsp.readFile(filePath, 'utf-8')
    }
  } catch (err) {
    if (isRemote) await sendRemoteReadFailure(res, rawHost as string, err)
    else res.status(404).type('text/plain').send('File not found')
    return
  }
  if (content === null) {
    res.status(404).type('text/plain').send('File not found')
    return
  }
  // An HTML/SVG document never runs with the server's origin: its CSP sandbox gives it
  // an origin of its own (web: the preview iframe without allow-same-origin; iOS: the
  // WKWebView). An agent writes these files, and a script on Walnut's origin would read
  // the Passwords unlock and the device token. An HTML page gets back what it kept the way a
  // browser keeps a site's storage (routes/preview-storage.ts).
  await sendRawText(res, ext, content, req)
}

/**
 * A 304 may only stand in for a 200 when `?track=` recording would do exactly
 * what it does on a 200 — and with no bytes in hand, the only recording we can
 * prove identical is a NO-OP. recordSnapshot returns early when the hash it is
 * handed already sits at the head of the timeline, so "history's newest entry IS
 * this hash" means a 200 would have recorded nothing either.
 *
 * Anything else (a file with no history yet, someone else's newer version on
 * top) needs the content, so the caller falls back to a real 200 read, which
 * records it exactly as before. Either way the timeline after the request is the
 * same as it would have been — and the very next re-open then qualifies for 304,
 * so the steady state is still zero bytes.
 *
 * Cost: one small LOCAL index.json read (the history store lives on the walnut
 * host for remote files too), and only on a request that already matched the
 * validator cache.
 */
async function trackedRecordWouldBeNoop(
  host: string | undefined,
  filePath: string,
  hash: string,
): Promise<boolean> {
  const entries = await listSnapshots({ host, path: filePath })
  return entries.length > 0 && entries[entries.length - 1].hash === hash
}

/**
 * ONE line per viewer read, the counterpart of `file write`.
 *
 * Why it exists: after the 2026-09-05 stale-write-back incident the writes were
 * attributable but the READS were not, and the bug was precisely a mismatch
 * between what a read taught the client and what the client then wrote. The only
 * record of a read was the `?track=` history entry, which exists for opens and
 * nothing else — so a refocus/reconnect re-read (the one that moved the lock) was
 * invisible. Pair these by `path` + time with the browser's `file-editor` lines
 * and the write lines: read → lock advance → write, all in one grep.
 *
 * `hash` is what the client now holds as its lock token; `inm` is the token it
 * quoted. Never any content.
 */
export function logFileRead(a: {
  filePath: string
  host: string | undefined
  status: 200 | 304
  hash: string | null | undefined
  inm: string | string[] | undefined
  track: string | undefined
  startedAt: number
  size?: number
  truncated?: boolean
  binary?: boolean
}): void {
  log.web.info('file read', {
    path: a.filePath,
    host: a.host,
    status: a.status,
    hash: a.hash ?? undefined,
    inm: typeof a.inm === 'string' ? a.inm : a.inm ? a.inm.join(',') : '(none)',
    track: a.track,
    size: a.size,
    truncated: a.truncated || undefined,
    binary: a.binary || undefined,
    ms: Math.round(performance.now() - a.startedAt),
  })
}

fileContentRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  const startedAt = performance.now()
  try {
    const rawPath = req.query.path
    const host = typeof req.query.host === 'string' ? req.query.host : undefined

    // Raw mode — shared implementation (see serveRawFileContent above).
    const raw = req.query.raw === '1' || req.query.raw === 'true'
    const download = req.query.download === '1' || req.query.download === 'true'
    if (raw) {
      await serveRawFileContent(req, res, rawPath, host, download)
      return
    }

    // JSON viewer payload — the shared core (also serves /api/v1/file-content).
    // ONE sandbox for both modes and both verbs — see assertPathAllowed. Its
    // FileContentError throws are mapped to the same {error} bodies by this
    // handler's catch, so the wire contract is unchanged.
    // (Remote `host=` reads run on the target daemon and keep their own scope.
    // The Mac/trusted-LAN FileViewer is intentionally unconfined — it's the
    // owner's own machine.)
    //
    // Run the sandbox HERE, before the conditional branch below: a conditional
    // request must never be able to stat a path a plain read isn't allowed to
    // touch. readFileContentPayload re-runs it (pure, cheap) for the other edges.
    const { filePath, isRemote } = assertPathAllowed(rawPath, host, 'read')
    const validatorHost = isRemote ? (host as string) : undefined
    // History baseline: `?track=baseline` (the viewer opening a file) or
    // `?track=agent` (a re-read after an agent wrote it). Any other value is
    // ignored.
    const track = req.query.track === 'baseline' || req.query.track === 'agent'
      ? req.query.track
      : undefined

    // ── Conditional GET ────────────────────────────────────────────────────
    // `If-None-Match: "<contentHash>"` → answer "the bytes you have are current"
    // from a stat plus the validator cache, without reading (or tunnelling) a
    // single byte. Everything that isn't a provable match falls through to the
    // normal 200 below: a malformed header, an unknown file, a changed file, a
    // read that would have been truncated or binary (those never got an ETag to
    // quote back), or a `?track=` recording we can't prove is a no-op.
    // Kept for the log line: the block below DELETES this header on a fall-through
    // (see the note there), and "the client revalidated and we still had to send
    // bytes" is one of the more interesting things a read can say.
    const inmHeader = req.headers['if-none-match']
    if (req.headers['if-none-match'] !== undefined) {
      const cond = parseIfNoneMatch(req.headers['if-none-match'])
      if (cond) {
        const hit = await conditionalFileHit({ filePath, host: validatorHost, cond })
        if (hit && (!track || await trackedRecordWouldBeNoop(host, filePath, hit.hash))) {
          res.set({ ETag: `"${hit.hash}"`, 'Cache-Control': 'no-cache' })
          logFileRead({ filePath, host, status: 304, hash: hit.hash, inm: inmHeader, track, startedAt })
          res.status(304).end()
          return
        }
      }
      // Past this line the answer IS a 200. Take the conditional decision away
      // from Express: setting an ETag arms its own freshness check inside
      // res.send (`if (req.fresh) 304`), which would happily turn a deliberate
      // 200 into an empty-body 304 — a tracked read we had to perform, or a bare
      // `*` against a file this process never validated (the `fresh` module
      // treats `*` as fresh even with no ETag at all). The rules above are the
      // only thing allowed to answer 304 here: a 304 from this route must be
      // provable, per the API-caching incident recorded in server.ts.
      delete req.headers['if-none-match']
    }

    const meta: FileReadMeta = {}
    const payload = await readFileContentPayload(rawPath, host, meta)

    // History baseline records what the user is looking at, so "Opened" is the
    // floor of every timeline even on a file git has never seen. Only a WHOLE
    // text read qualifies — a truncated or binary payload isn't a version
    // anything could be restored from.
    //
    // Fire-and-forget on purpose: the read must not wait for (or fail with) the
    // store. recordSnapshot swallows its own errors.
    if (track && payload.content !== null && !payload.truncated && !payload.binary) {
      void recordSnapshot({ host, path: filePath, content: payload.content, writer: track })
    }

    // Publish the validator. `contentHash` is present for exactly one kind of
    // payload — a COMPLETE, non-binary text read — which is also the only kind a
    // later 304 could stand in for, so truncated/binary/error payloads
    // deliberately advertise no ETag at all.
    //
    // `no-cache` = "you may keep it, but always revalidate". Note this overrides
    // the blanket `Cache-Control: no-store` the /api middleware sets, so the
    // browser's own HTTP cache may now revalidate this route on its own; the
    // client must handle a 304 (see the etag/no-store notes in server.ts for the
    // incident that made blind API caching a hard no).
    if (payload.contentHash && !payload.truncated && !payload.binary) {
      res.set({ ETag: `"${payload.contentHash}"`, 'Cache-Control': 'no-cache' })
      if (meta.mtimeMs !== undefined && meta.size !== undefined) {
        rememberFileValidator(validatorHost, filePath, {
          mtimeMs: meta.mtimeMs, size: meta.size, hash: payload.contentHash,
        })
      }
    }
    logFileRead({
      filePath, host, status: 200, hash: payload.contentHash,
      inm: inmHeader, track, startedAt,
      size: payload.content != null ? Buffer.byteLength(payload.content, 'utf-8') : meta.size,
      truncated: payload.truncated, binary: payload.binary,
    })
    res.json(payload)
  } catch (err) {
    if (err instanceof FileContentError) {
      res.status(err.statusCode).json({ error: err.message })
      return
    }
    next(err)
  }
})

/**
 * PUT /api/file-content — save an edit made in the Files-panel editor.
 *
 * Body: { path, host?, content, expectedHash? }
 *   → 200 { ok, size, contentHash }
 *   → 409 { error, code:'conflict', currentHash }  file changed under the editor
 *   → 400/403/413/415  see writeFileContentPayload
 *
 * The path lives in the BODY (not the query) so a save never lands in an access
 * log or browser history alongside its bytes.
 */
fileContentRouter.put('/', async (req: Request, res: Response, next: NextFunction) => {
  // Read the body and the attribution fields OUTSIDE the try: the catch below logs
  // a refused write with the same detail as a successful one, which it can only do
  // if these are in its scope.
  const { path: rawPath, host, content, expectedHash, writer, origin, baseFrom } = req.body ?? {}
  const hostArg = typeof host === 'string' && host.length > 0 ? host : undefined
  const meta: FileWriteMeta = {}
  const writerArg: SnapshotWriter = writer === 'live' || writer === 'merge' ? writer : 'user'
  try {
    // A team guidance file the person edits here: the lines the save deletes are his and stay out (guidance-user-edit.ts).
    const guidancePath = !hostArg && typeof rawPath === 'string' && path.basename(rawPath) === 'guidance.md' && isPersonInOwnWindow(req)
      ? assertPathAllowed(rawPath, hostArg, 'write').filePath : null
    const guidanceBefore = guidancePath ? await fsp.readFile(guidancePath, 'utf-8').catch(() => null) : null
    const result = await writeFileContentPayload(rawPath, hostArg, content, expectedHash, meta, writerArg, baseFrom)
    if (guidancePath && typeof content === 'string') {
      await import('../../core/org/reflection/guidance-user-edit.js').then((m) => m.notePersonGuidanceEdit(guidancePath, guidanceBefore, content))
        .catch((err) => log.web.info('guidance lines the person deleted were not recorded', { error: err instanceof Error ? err.message : String(err) }))
    }
    // `writer` is the trigger (user save / live auto-write / merge) and `origin` the
    // view that fired it, so a write nobody remembers making can be traced to a
    // surface in one grep.
    logFileWrite({
      path: rawPath, host: hostArg, writer: writerArg,
      origin: typeof origin === 'string' ? origin : undefined,
      expectedHash, meta, result,
    })
    // History: record what was just saved. `writer` says WHO saved it so the
    // timeline can label it — an explicit allowlist, because an unknown value
    // would otherwise become a pill nobody can read. Anything else is a plain
    // user save.
    const w: SnapshotWriter = writerArg
    try {
      const { filePath } = assertPathAllowed(rawPath, hostArg, 'write')
      void recordSnapshot({ host: hostArg, path: filePath, content: content as string, writer: w })
      // Tell the surfaces that know this file as a NOTE or a MEMORY doc.
      announceSavedDoc(filePath, hostArg, result.contentHash)
    } catch (histErr) {
      // Must never turn a SUCCESSFUL save into an error response.
      log.web.warn('file-history: post-save record skipped', {
        error: histErr instanceof Error ? histErr.message : String(histErr),
      })
    }
    res.json(result)
  } catch (err) {
    if (err instanceof FileConflictError) {
      // A refusal is as worth logging as a write: `stale-lock` firing often is
      // healthy (two writers, and the editor merges), while `unlocked-machine-write`
      // firing AT ALL means a client bug reached the server, and its count is the
      // only signal that the client-side pairing rule has regressed.
      logFileWriteRefused({
        path: rawPath, host: hostArg, writer: writerArg,
        origin: typeof origin === 'string' ? origin : undefined,
        expectedHash, content, meta, err,
      })
      // `reason` is part of the answer, not just the log: a client that gets
      // `unverified-base` learns its own bundle is too old to write this file, which
      // is a different situation from `stale-lock` (merge and retry).
      res.status(409).json({
        error: err.message, code: 'conflict', currentHash: err.currentHash, reason: err.reason,
      })
      return
    }
    if (err instanceof FileContentError) {
      res.status(err.statusCode).json({ error: err.message, ...(err.code ? { code: err.code } : {}) })
      return
    }
    // The checks before a remote write could not reach the host in time
    // (remote-read-bound.ts): nothing was written, and the editor keeps the text.
    if (err instanceof HostReconnectingError) {
      log.web.warn('file save not made (host not answering)', { host: hostArg, error: err.message })
      markHandledFailure(res).status(503).json({ error: `Nothing was saved. ${err.message}`, code: HOST_RECONNECTING })
      return
    }
    // A remote save that failed after its checks: the host's answer, or its link's,
    // never a 500 stack (remoteSaveFailure tells which by kind).
    const failure = await remoteSaveFailure(err, hostArg)
    if (failure) {
      log.web.warn('file save failed (remote)', { host: hostArg, status: failure.status, error: err instanceof Error ? err.message : String(err) })
      if (failure.code) markHandledFailure(res)
      res.status(failure.status).json({ error: failure.message, ...(failure.code ? { code: failure.code } : {}) })
      return
    }
    next(err)
  }
})

/** Read first N bytes of a file */
async function readPartial(filePath: string, bytes: number): Promise<Buffer> {
  const fd = await fsp.open(filePath, 'r')
  try {
    const buf = Buffer.alloc(bytes)
    await fd.read(buf, 0, bytes, 0)
    return buf
  } finally {
    await fd.close()
  }
}
