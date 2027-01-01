/**
 * Notes v2 routes — multi-file notes with CRUD, hybrid search, backlinks, tags.
 * Storage: ~/.open-walnut/notes/ (flat markdown files in folder hierarchy).
 *
 * Structure (search / backlinks / list / tags) is served from a rebuildable
 * structural sidecar (notes-index.sqlite) instead of O(n) full-vault file scans.
 * The semantic leg of search comes from the hybrid search index (search/wiring.ts).
 * Files on disk stay the source of truth; the sidecar reconciles on change.
 */

import fsp from 'node:fs/promises'
import path from 'node:path'
import { execFile } from '../../lib/spawn-off-thread.js'
import { createHash } from 'node:crypto'
import { Router, type Request, type Response, type NextFunction } from 'express'
import { PARTIAL_SEARCH, replicaNotesReads } from '../../replica/notes-routes.js'
import { companionNoteWrites } from '../../replica/companion-note-writes.js'
import { noteRelOf, notesRoot, resolveNotePath } from '../../core/notes/note-paths.js'
import { noteMoves } from '../../core/notes/note-path-moves.js'
import type { MoveMap } from '../../core/artifacts/unify/map.js'
import { companionSearchReady } from '../../core/search/companion-ready.js'
import { isFollower } from '../../core/server-role.js'
import { computeContentHash } from '../../utils/file-ops.js'
import { withUserFileLock } from '../../utils/user-file-lock.js'
import { bus, EventNames } from '../../core/event-bus.js'
import { log } from '../../logging/index.js'
import { timed } from '../../core/observability/metrics.js'
import { followMovedDrawingCompanion, followMovedNote, pruneFavoriteNotes } from '../../core/note-moves.js'
import { sortedByName } from '../../lib/dir-order.js'
import { getConfig } from '../../core/config-manager.js'
import { NOTE_ATTACHMENT_DIR } from '../../core/notes/attachment-dir.js'
import {
  parseFrontmatter,
  readId,
  withNoteId,
} from '../../core/parse-frontmatter.js'
import { resolveAttachmentPath, invalidateAttachmentIndex } from './notes-attachment.js'
import { linkedFileMime } from '../../core/notes/linked-files.js'
import {
  getNotesTree,
  invalidateNotesTree,
  resetNotesTreeCache,
  scanTree,
  scheduleNotesTreeWarmup,
  isAttachmentFile,
  ATTACHMENT_EXTS,
  type TreeNode,
} from '../../core/notes-tree.js'
import {
  scheduleNotesIndexUpdate,
  reconcileNoteNow,
  normalizeTag,
  rebuildIndex,
  isRebuilding,
  notesIndexUnfinished,
  announceNotesIndexReady,
  firstScanNow,
  notesFirstScanDue,
  notesIndexBuildFailure,
  notesIndexBuilt,
  stopNotesIndexer,
  resetNotesIndexer,
  settleNotesIndexer,
} from '../../core/notes-indexer.js'
import {
  stringSearch,
  attachmentSearch,
  normalizeExcludeFolders,
  isPathExcluded,
  backlinksForId,
  ambiguousBacklinksForId,
  forwardLinksForId,
  listNotes,
  tagCounts,
  notesForTag,
  notePathsForTag,
  getNoteIdByPath,
  getNotePathById,
  findNoteIdsByName,
  countNotesUnderFolders,
  searchFolders,
  docCount,
  dbSizeBytes,
  getIndexMeta,
  NOTES_INDEX_SCHEMA_VERSION,
  contentTokens,
  closeNotesIndexDb,
  type LinkStatus,
} from '../../core/notes-index.js'
import { ANSWER_BY_HEADER, parseAnswerBy } from '../../lib/answer-by.js'
import { isNotesIndexBuilding, notesIndexFailedError } from '../../core/notes-index-errors.js'
import { nameAnswersHere } from '../middleware/answer-name.js'
import { LockedNoteError, assertNotLocked, hasHiddenMark, looksProtectedNoteText, noteForReader, noteProtection } from '../../core/notes/locked-note.js'
import { isPersonInOwnWindow } from './person-caller.js'
import { assertLockedNoteDelete, assertLockedNoteMove } from '../../core/notes/locked-note-moves.js'
import { walnutWritesNote } from '../../core/notes/vault-files.js'
import { appLaunchEnv } from '../../providers/session-env.js'
import { removeTree } from '../../utils/remove-tree.js'

export const MAX_NOTE_SIZE = 2_000_000 // 2 MB

export const notesV2Router = Router()
// A middleware below may answer before the route: real use names it as that route (answer-name.ts).
notesV2Router.use(nameAnswersHere())
// A host replica reads its notes from the daemon's copy (WP6); a pass-through on the Mac and the companion.
notesV2Router.use(replicaNotesReads('v2'))
// The companion's own note saves go into its journal once its notes copy is held (stage 4c).
notesV2Router.use(companionNoteWrites('v2'))

/**
 * Error with an HTTP status, thrown by the extracted note-op functions below
 * (attachment upload, move, folder create) so BOTH route layers — this
 * router's `{error: string}` shape and /api/v1's `{error:{code,message}}` —
 * can map it without duplicating the operation logic.
 */
export class NotesOpError extends Error {
  constructor(message: string, public statusCode: number, public code?: string) {
    super(message)
    this.name = 'NotesOpError'
  }
}


// ── One-time structural index bootstrap + in-process reconcile subscription ──
// Honors the DO-NOT-TOUCH on server.ts: we don't wire boot there. The index
// initializes off-loop on first router use; the in-process fast path reconciles
// via the existing NOTES_UPDATED bus event (the fs.watch catch-all lives in
// notes-watcher.ts). interest-filtered so we don't wake on unrelated events.
let indexBootstrapped = false
let bootstrapWork: Promise<void> | null = null
/** Why the index could not be started (its file cannot be opened), and when that was found. */
let bootstrapFailure: { error: Error; at: number } | null = null
/** An open can hold the event loop while the file is locked: a failed one is tried again at most this often. */
const BOOTSTRAP_RETRY_MS = 10_000

function startIndex(): void {
  const again = bootstrapFailure !== null
  bootstrapFailure = null
  bootstrapWork = import('../../core/notes-indexer.js')
    .then(({ initNotesIndex }) => initNotesIndex())
    // One that could not be opened and now is, whole as it was: no build says so.
    .then(() => { if (again && !notesIndexUnfinished()) announceNotesIndexReady() })
    .catch((err) => {
      const error = err instanceof Error ? err : new Error(String(err))
      bootstrapFailure = { error, at: Date.now() }
      log.memory.warn('notes-index bootstrap failed', { error: error.message })
    })
}

export function ensureIndexBootstrap(): void {
  if (indexBootstrapped) return
  indexBootstrapped = true
  resetNotesIndexer() // re-arm if a prior lifecycle stopped the reconciler
  startIndex()
  bus.subscribe(
    'notes-index-reconcile',
    (event) => {
      const data = event.data as { source?: string } | undefined
      const source = data?.source
      if (!source || !source.startsWith('notes/')) return
      // Source names are canonical `notes/{vault-path-without-.md}` from every
      // emitter (legacy /api/notes route + agent files tool included — both
      // translate their 'notes/global' alias to 'notes/global-notes' before
      // emitting). 'notes/instructions' is AGENTS.md — vault-resident but
      // deliberately not bus-reconciled (rebuild/fs.watch still index it).
      if (source === 'notes/instructions') return
      scheduleNotesIndexUpdate(source.slice('notes/'.length) + '.md')
    },
    { global: true, interest: [EventNames.NOTES_UPDATED] },
  )
}

/**
 * Everything that answers from the index asks here first: it returns once the index is open and holds
 * every note, and throws while it does not. Its first use after a start that found it empty starts the
 * build, and a rebuild clears it, so a read that did not ask gave "no notes" with a 200 (2026-12-25, the
 * "@" picker's Notes, which then kept that answer for a minute).
 *
 * A build is said at once (NotesIndexNotReadyError), and the page asks again: a read that held for it
 * kept one of the page's few requests for as long as the build took, and the next note's text waited
 * behind it. `waitUntil` (epoch ms) holds instead: for a caller that says how long it waits
 * (indexWaitOf), and for a write over every note, which takes Infinity. The open is waited for either way.
 * An index that could not be opened or built is an error too; a later read tries it again.
 */
export async function notesIndexReady(waitUntil?: number): Promise<void> {
  ensureIndexBootstrap()
  if (bootstrapFailure && Date.now() - bootstrapFailure.at >= BOOTSTRAP_RETRY_MS) startIndex()
  await bootstrapWork
  if (bootstrapFailure) throw notesIndexFailedError(bootstrapFailure.error)
  await notesIndexBuilt(waitUntil)
}

/** Left of a caller's wait for the answer to get back to it. */
const INDEX_WAIT_MARGIN_MS = 2_000

/**
 * Until when this request may hold for a build: a caller that says when it stops waiting (every op
 * call does, lib/answer-by.ts) is held almost that long, so an agent's search gets its rows. A page or
 * a phone says nothing and is answered at once.
 */
export function indexWaitOf(req: Pick<Request, 'headers'>): number | undefined {
  const by = parseAnswerBy(req.headers[ANSWER_BY_HEADER])
  return by === undefined ? undefined : by - INDEX_WAIT_MARGIN_MS
}

/** Tests: the index bootstrap's work (the open and the start's checks, initNotesIndex), once ensureIndexBootstrap started it. */
export function _indexBootstrapWorkForTesting(): Promise<void> | null {
  return bootstrapWork
}

/**
 * Stop the index bootstrap and wait for everything it started (the index open, a rebuild, a
 * drain) to finish and release its file locks, then close the index. A teardown that removes
 * the data dir awaits this first; a sleep is no substitute, the rebuild takes as long as it takes.
 */
export async function settleIndexBootstrap(): Promise<void> {
  const started = bootstrapWork
  resetIndexBootstrap()
  bootstrapWork = null
  await started
  await settleNotesIndexer()
  closeNotesIndexDb()
}

/**
 * Tear down the in-process index bootstrap: stop the reconciler's debounce timer
 * and unsubscribe the bus listener. Called by the ephemeral server on shutdown and
 * by tests between cases so a stray debounced reconcile can't re-create the sidecar
 * in a directory being removed. Idempotent.
 */
export function resetIndexBootstrap(): void {
  // The tree snapshot is per-vault state too: a test that swaps the vault out
  // from under the router must not be answered from the previous vault's tree.
  resetNotesTreeCache()
  if (!indexBootstrapped) return
  indexBootstrapped = false
  bus.unsubscribe('notes-index-reconcile')
  stopNotesIndexer()
}

/**
 * Warm the notes read path a little after boot, when the startup burst is over:
 * open the structural index (backlinks / tags / list) and build the tree
 * snapshot, so the first click on a note is served from memory instead of
 * paying a cold index open plus a vault walk on a busy event loop. Returns a
 * cancel function for shutdown.
 */
export function scheduleNotesWarmup(delayMs?: number): () => void {
  const cancelTree = scheduleNotesTreeWarmup(delayMs)
  const timer = setTimeout(() => {
    try { ensureIndexBootstrap() } catch { /* the first request bootstraps instead */ }
  }, delayMs ?? 20_000)
  timer.unref?.()
  return () => {
    cancelTree()
    clearTimeout(timer)
  }
}

/** Ensure notes dir exists */
export async function ensureNotesDir(): Promise<void> {
  await fsp.mkdir(notesRoot(), { recursive: true })
}

/** Extract wildcard path param — Express 5 returns arrays for *name params */
export function getWildcardPath(req: Request): string | null {
  const raw = (req.params as any).path
  if (typeof raw === 'string') return raw || null
  if (Array.isArray(raw)) return raw.join('/') || null
  return null
}

// ─── Tree ────────────────────────────────────────────────────────────────
// The walk, the attachment-kind rule and the cached snapshot live in
// core/notes-tree.ts. `scanDir` stays exported for callers that want an
// uncached walk of an arbitrary directory.

export { isAttachmentFile, type TreeNode }

export async function scanDir(dirPath: string, relBase: string): Promise<TreeNode[]> {
  return scanTree(dirPath, relBase)
}

// GET /api/notes-v2 — file tree
notesV2Router.get('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    ensureIndexBootstrap()
    await ensureNotesDir()
    // Pre-serialized snapshot: no walk and no stringify on the hot path. Express
    // still stamps its ETag on the string, so a client that revalidates gets 304.
    const snap = await getNotesTree()
    // Which build of the snapshot answered: reads served from one build carry the same stamp
    // (tests/e2e/browser/notes-open-network.spec.ts tells a snapshot read from a fresh walk by it).
    res.set('x-walnut-tree-built-at', String(snap.builtAt))
    res.type('application/json').send(snap.json)
  } catch (err) {
    next(err)
  }
})

// ─── Attachment streaming ──────────────────────────────────────────────────
// Single notes-owned endpoint that serves vault attachments (images + PDF) for
// the tree preview AND ![[embed]] rendering. Deliberately does NOT touch
// local-image.ts (owned elsewhere, no PDF). Local-only — the notes vault lives
// under notesRoot(); no remote/daemon fan-out needed. SVG only under a sandbox CSP.
const ATTACHMENT_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  // iPhone camera format. Safari/iOS decode it natively; other browsers
  // download it. Either way it must not 400 — these are ordinary user photos.
  heic: 'image/heic',
  heif: 'image/heif',
  // Scans and exports. WebKit (the Mac app, the phone) draws tiff and bmp; a
  // browser that cannot fails the <img> and the embed falls back to its card.
  tif: 'image/tiff',
  tiff: 'image/tiff',
  bmp: 'image/bmp',
  avif: 'image/avif',
  // An SVG can carry script. As an <img> it never runs, and opened on its own it is
  // served under a sandbox CSP (ATTACHMENT_HEADERS), so it runs nowhere.
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  // Office formats: served as downloads (Content-Disposition below switches to
  // `attachment` for these) — the browser can't render them inline.
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  doc: 'application/msword',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ppt: 'application/vnd.ms-powerpoint',
  // An editable drawing's scene (core/drawings/): JSON, read by the drawing editor, never run.
  excalidraw: 'application/json',
}

/** An editable drawing's scene file (core/drawings/): moved and deleted with its companion note. */
function isDrawingScene(p: string): boolean {
  return /\.excalidraw$/i.test(p)
}

/** A vault file the attachment route serves (by its extension): what the companion's copy carries. */
export function isServedAttachment(name: string): boolean {
  return !!ATTACHMENT_MIME[path.extname(name).slice(1).toLowerCase()]
}
export const MAX_SERVED_ATTACHMENT_BYTES = 50 * 1024 * 1024

// Extensions the browser can render inline; everything else downloads.
// heic/heif are inline for iOS (native decode) and for the iOS app, which hands
// the bytes to ImageIO — it decodes heic fine.
const INLINE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif', 'tif', 'tiff', 'bmp', 'avif', 'svg', 'pdf', 'excalidraw'])

/** Image extensions the attachment route serves inline: what every notes image surface must draw. */
export const INLINE_IMAGE_EXTS: readonly string[] = [...INLINE_EXTS].filter((e) => ATTACHMENT_MIME[e]?.startsWith('image/'))

/**
 * Headers every attachment response carries. nosniff keeps the browser to the
 * declared type; an SVG opened as its own page (the zoom's "open original", a
 * new tab) is a document that could run script on this origin, so it gets a
 * sandbox with no script, frame or connection allowed.
 */
export function attachmentHeaders(mime: string): Record<string, string> {
  const headers: Record<string, string> = { 'X-Content-Type-Options': 'nosniff' }
  if (mime === 'image/svg+xml') {
    headers['Content-Security-Policy'] = "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'"
  }
  return headers
}

// RFC 5987 ext-value: encodeURIComponent leaves ' * ( ) unescaped, but a bare
// ' collides with the UTF-8'' delimiter and breaks download filenames.
function rfc5987Encode(s: string): string {
  return encodeURIComponent(s).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
}

const MAX_ATTACHMENT_SIZE = MAX_SERVED_ATTACHMENT_BYTES // 50 MB (mirror local-image)

/** Where a note's attachment is: its bytes from a replica's copy, or a file on this disk. */
type FoundAttachment = { name: string; mime: string; inline: boolean; linked: boolean } & ({ bytes: Buffer } | { file: string })

/**
 * Find the file a note names. Every failure is a NotesOpError.
 *
 * Resolution (see resolveAttachmentPath) tries the exact vault-relative path,
 * then the same with a legacy `Notion/` root stripped, then the longest matching
 * PATH SUFFIX — so an embed that names its folder gets the copy in that folder
 * even when the same filename exists elsewhere in the vault. `notePath` (the
 * embedding note) only breaks remaining ties by proximity.
 *
 * resolveAttachmentPath enforces the same traversal/escape guard + vault
 * containment as resolveNotePath, and only returns an existing regular file.
 */
async function findNoteAttachment(raw: unknown, notePath?: unknown, exactParam?: unknown, decodeParam?: unknown): Promise<FoundAttachment> {
  if (!raw || typeof raw !== 'string') throw new NotesOpError('path required', 400)

  // Reject a disallowed extension up-front (before any fs touch).
  // An Obsidian size suffix (`![[x.png|300]]`) is part of the embed, not the
  // filename — strip it before reading the extension or every sized embed 400s.
  // A markdown image (exact) may hold a `|` in its file name; only an embed's starts a size.
  const exactRef = exactParam === '1' || exactParam === true || exactParam === 'note' || exactParam === 'vault'
  const asked = exactRef ? raw : raw.split('|')[0]
  const kind = (name: string): Omit<FoundAttachment, 'bytes' | 'file'> => {
    const ext = path.extname(name).slice(1).toLowerCase()
    const mime = Object.hasOwn(ATTACHMENT_MIME, ext) ? ATTACHMENT_MIME[ext] : undefined
    const type = mime ?? linkedFileMime(name)
    if (!type) throw new NotesOpError('File type not allowed', 400)
    return { name: path.basename(name), mime: type, inline: INLINE_EXTS.has(ext), linked: !mime }
  }
  const { linked } = kind(asked)

  // A replica reads its copy of the Mac's files once that copy is held: the cloud companion
  // its own, with the pictures pasted on it (core/companion-attachment-copy.ts), a host
  // replica its daemon's (replica/attachment-source.ts). The Mac reads its disk.
  const note = typeof notePath === 'string' ? notePath : undefined
  // `exact`: a markdown image, which names one file (ResolveOptions): `1` beside
  // the note then the vault path, `note` or `vault` only that one place.
  const only: 'note' | 'vault' | undefined = exactParam === 'note' || exactParam === 'vault' ? exactParam : undefined
  // `decode=0`: the path as given only, never its percent-decoded spelling.
  const opts = { exact: exactParam === '1' || exactParam === true || !!only, only, asWritten: decodeParam === '0' }
  const notKept = async (): Promise<never> => {
    const { NeedsLeaderError } = await import('../../core/replication/needs-leader.js')
    throw new NeedsLeaderError('not_kept_here', 'This picture or file is kept only on your Mac.')
  }
  const { companionAttachmentRead, companionAttachmentsExcluded } = await import('../../core/companion-attachment-copy.js')
  if (linked) return findLinkedFile()
  let copied = await companionAttachmentRead(raw, note, opts)
  if (copied === undefined) copied = await (await import('../../replica/attachment-source.js')).replicaAttachmentRead(raw, note, opts)
  // What the user keeps from this replica is the Mac's: never a 404 for it (core/replication/keep-rule.ts).
  if (copied === 'not_kept') return notKept()
  if (copied === null) throw new NotesOpError('Attachment not found', 404)
  if (copied) return { ...kind(copied.rel), bytes: copied.bytes }

  const file = await resolveAttachmentPath(raw, note, opts)
  if (!file) throw new NotesOpError('Attachment not found', 404)
  return { ...kind(file), file }

  /**
   * No replica's copy carries a linked file (core/notes/linked-files.ts), so the disk git sync
   * wrote is asked, and what the user keeps off this box is judged on the file that was FOUND:
   * a name can lead to a folder the note did not say.
   */
  async function findLinkedFile(): Promise<FoundAttachment> {
    const excluded = await companionAttachmentsExcluded()
    if (excluded === 'all') return notKept()
    const at = await resolveAttachmentPath(raw as string, note, opts)
    // Notes live under the vault root or, through links in it, under the artifacts tree.
    const { artifactsDir } = await import('../../core/artifacts/paths.js')
    const [real, ...roots] = await Promise.all([at ?? '', notesRoot(), artifactsDir()].map((p) => (p ? fsp.realpath(p).catch(() => null) : null)))
    if (!at || !real) {
      const { pictureMayBeLeftOut } = await import('../../core/replication/keep-rule.js')
      if (pictureMayBeLeftOut(raw as string, note, excluded)) return notKept()
      throw new NotesOpError('Attachment not found', 404)
    }
    const places = roots.flatMap((r) => (r && real.startsWith(r + path.sep) ? [real.slice(r.length + 1).split(path.sep).join('/')] : []))
    places.push(path.relative(notesRoot(), at).split(path.sep).join('/'))
    const { leftOut } = await import('../../core/replication/keep-rule.js')
    if (places.some((p) => leftOut(p, excluded))) return notKept()
    // Plain text and data can be a secret's file, by its own name or through a link out of the
    // vault; a hidden folder (a backup, a tool's own) is not notes.
    const { isSecretPath } = await import('./file-content.js')
    const hidden = places.some((p) => p.split('/').some((seg) => seg.startsWith('.')))
    if (places.length < 2 || hidden || isSecretPath(at) || isSecretPath(real)) throw new NotesOpError('Attachment not found', 404)
    // The file that was judged is the one sent, whatever a link in the path says by then.
    return { ...kind(at), file: real }
  }
}

const attachmentDisposition = (a: { name: string; inline: boolean }): string =>
  a.inline ? 'inline' : `attachment; filename*=UTF-8''${rfc5987Encode(a.name)}`

/** The bytes of a vault attachment, at most MAX_ATTACHMENT_SIZE: the routes send a file on disk as a stream instead. */
export async function readNoteAttachment(raw: unknown, notePath?: unknown, exactParam?: unknown, decodeParam?: unknown): Promise<{
  buffer: Buffer
  mime: string
  /** Browser-renderable → serve inline; Office docs → download. */
  contentDisposition: string
}> {
  const found = await findNoteAttachment(raw, notePath, exactParam, decodeParam)
  const size = 'bytes' in found ? found.bytes.length : (await fsp.stat(found.file)).size
  if (size > MAX_ATTACHMENT_SIZE) throw new NotesOpError('File too large', 400)
  const buffer = 'bytes' in found ? found.bytes : await fsp.readFile(found.file)
  return { buffer, mime: found.mime, contentDisposition: attachmentDisposition(found) }
}

/**
 * Answer a GET of a note's attachment: this router's and `GET /api/v1/notes/attachment`. A file on
 * disk is streamed, whatever its size (a video, a scanned book), and a range of it can be asked for.
 */
export async function sendNoteAttachment(req: Request, res: Response): Promise<void> {
  const found = await findNoteAttachment(req.query.path, req.query.note, req.query.exact, req.query.decode)
  res.setHeader('Content-Type', found.mime)
  // A linked text changes in place, so it is read again each time; never compressed on the way,
  // or a range of it would be a range of something else.
  res.setHeader('Cache-Control', found.linked ? 'private, no-cache, no-transform' : 'public, max-age=3600')
  // Inline so the browser renders PDF/images in-page; the rest downloads with its real filename.
  res.setHeader('Content-Disposition', attachmentDisposition(found))
  for (const [name, value] of Object.entries(attachmentHeaders(found.mime))) res.setHeader(name, value)
  if ('bytes' in found) {
    res.setHeader('Content-Length', found.bytes.length)
    res.send(found.bytes)
    return
  }
  const { file } = found
  await new Promise<void>((resolve, reject) => {
    // No Last-Modified: it counts whole seconds, and a file written twice in one would stay the old one.
    res.sendFile(file, { dotfiles: 'allow', cacheControl: false, lastModified: false }, (err?: NodeJS.ErrnoException & { status?: number }) => {
      if (!err) return resolve()
      if (res.headersSent) {
        // The reader left, or the disk failed mid-file: an ended connection says the file is not whole.
        res.destroy()
        return resolve()
      }
      for (const name of ['Content-Type', 'Cache-Control', 'Content-Disposition', 'Content-Security-Policy']) res.removeHeader(name)
      if (err.status === 404) reject(new NotesOpError('Attachment not found', 404))
      else if (err.status && err.status < 500) reject(new NotesOpError('That part of the file cannot be sent', err.status))
      else reject(err)
    })
  })
}

// GET /api/notes-v2/attachment?path=<vault-relative path in the vault>
//   &note=<vault path of the embedding note>  (optional; breaks duplicate-name ties)
//   &exact=1  (a markdown image: only beside the note or that exact vault path;
//              `note` / `vault`: only that one, so the editor knows which it drew)
notesV2Router.get('/attachment', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await sendNoteAttachment(req, res)
  } catch (err) {
    if (err instanceof NotesOpError) {
      res.status(err.statusCode).json({ error: err.message })
      return
    }
    next(err)
  }
})

// ─── Reveal / open on the local machine (tree context menu) ────────────────
// POST /api/notes-v2/reveal { path, mode: 'finder' | 'app' | 'vscode' | 'path' }
// Walnut's server runs on the SAME Mac as the browser (localhost console), so
// "Open in Finder / Word / VS Code" is a local `open` spawn. 'path' only
// resolves and returns the absolute path (for Copy path — clipboard lives in
// the browser). Path is vault-contained (resolveNotePath /
// resolveAttachmentPath) — never arbitrary.
// Local-only: rejected on any replica, where there's no desktop of the person's to open into.
notesV2Router.post('/reveal', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (isFollower()) { res.status(400).json({ error: 'Not available in cloud mode' }); return }
    const { path: notePath, mode } = req.body ?? {}
    if (typeof notePath !== 'string' || !['finder', 'app', 'vscode', 'path'].includes(mode)) {
      res.status(400).json({ error: 'path and mode (finder|app|vscode|path) are required' })
      return
    }
    // Folders resolve via resolveNotePath; files may also match by basename
    // (attachment fallback) — try the strict resolver first.
    let isDir = false
    let fullPath = resolveNotePath(notePath)
    if (fullPath) {
      try { isDir = (await fsp.stat(fullPath)).isDirectory() } catch { fullPath = null }
    }
    if (!fullPath) fullPath = await resolveAttachmentPath(notePath)
    if (!fullPath) { res.status(404).json({ error: 'Not found' }); return }

    if (mode !== 'path') {
      // FILE type allowlist for anything we hand to `open`: only notes +
      // known attachment types. The vault syncs from git / agent writes, so
      // an arbitrary dropped file (.command, .webloc, .html…) must never be
      // launchable through this endpoint. Folders are fine (Finder/VS Code).
      if (!isDir) {
        const ext = path.extname(fullPath).slice(1).toLowerCase()
        if (ext !== 'md' && !ATTACHMENT_EXTS.has(ext)) {
          res.status(400).json({ error: `File type not allowed: .${ext}` })
          return
        }
      }
      // `open` is macOS-only; -R reveals in Finder, -a targets an app. execFile
      // (not exec) — args are never shell-interpolated. Await the exit so a
      // failure (app not installed, `open` error) surfaces as a real error —
      // fire-and-forget made the context menu silently do nothing.
      const args =
        mode === 'finder' ? ['-R', fullPath]
        : mode === 'vscode' ? ['-a', 'Visual Studio Code', fullPath]
        : [fullPath] // 'app' — default application (Word/Excel/Preview…)
      try {
        await new Promise<void>((resolve, reject) => {
          execFile('open', args, { timeout: 5000, env: appLaunchEnv(process.env) }, (err) => (err ? reject(err) : resolve()))
        })
      } catch (err) {
        log.memory.warn('notes reveal failed', { path: notePath, mode, error: String(err) })
        res.status(500).json({ error: `open failed: ${err instanceof Error ? err.message : String(err)}` })
        return
      }
      log.memory.info('notes reveal', { path: notePath, mode })
    }
    res.json({ ok: true, fullPath })
  } catch (err) {
    next(err)
  }
})

// ─── Attachment upload (image paste) ───────────────────────────────────────
// POST /api/notes-v2/attachment — save a pasted image INTO THE VAULT beside the
// note being edited (Obsidian convention: an `_attachment/` folder next to the
// note), returning the vault-relative path used as the `![[...]]` embed target.
// Deliberately NOT /api/images/upload: that's the chat image store OUTSIDE the
// vault (~/.open-walnut/logs/images), so pasted note images stored there don't
// sync/export with the vault and serialize as non-portable `![](/api/images/…)`.
const PASTE_MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
}
const MAX_UPLOAD_BASE64 = 10_000_000 // ~7.5 MB decoded (mirror images.ts)

/**
 * A pasted image's checks and its place in the vault, without writing it. Shared by
 * saveNoteAttachment and the cloud companion's paste, which keeps the bytes in its
 * journal instead of its disk (core/companion-note-attachments.ts).
 */
export function planNoteAttachment(
  notePath: unknown, data: unknown, mediaType: unknown,
): { filePath: string; relPath: string; filename: string; buffer: Buffer } {
  if (typeof notePath !== 'string' || typeof data !== 'string' || typeof mediaType !== 'string') {
    throw new NotesOpError('notePath, data (base64) and mediaType are required', 400)
  }
  const ext = PASTE_MIME_TO_EXT[mediaType]
  if (!ext) throw new NotesOpError(`Unsupported media type: ${mediaType}`, 400)
  if (data.length > MAX_UPLOAD_BASE64) throw new NotesOpError('Image too large (max 10MB base64)', 413)

  const fullPath = resolveNotePath(notePath)
  if (!fullPath) throw new NotesOpError('invalid path', 400)
  const noteFile = fullPath.endsWith('.md') ? fullPath : fullPath + '.md'

  const buffer = Buffer.from(data, 'base64')
  if (buffer.length === 0) throw new NotesOpError('empty image data', 400)

  // Timestamped name plus a short content hash so two pastes in the same
  // second (or the same image twice) never collide/overwrite. NO SPACES —
  // spaces %20-encode in obsidian:// deep links and shell one-liners, which
  // breaks/uglifies them (user-reported).
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const ts =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  const hash = createHash('sha256').update(buffer).digest('hex').slice(0, 6)
  const filename = `pasted-image-${ts}-${hash}.${ext}`
  const filePath = path.join(path.dirname(noteFile), NOTE_ATTACHMENT_DIR, filename)
  return { filePath, relPath: noteRelOf(filePath), filename, buffer }
}

/**
 * Save a pasted-image attachment into the vault. Shared by this router's
 * POST /attachment and POST /api/v1/notes/attachment. It throws NotesOpError
 * for every validation failure so each edge maps its own error shape.
 */
export async function saveNoteAttachment(
  notePath: unknown, data: unknown, mediaType: unknown,
): Promise<{ ok: true; path: string; name: string }> {
  const { filePath, filename, buffer } = planNoteAttachment(notePath, data, mediaType)
  await fsp.mkdir(path.dirname(filePath), { recursive: true })
  await fsp.writeFile(filePath, buffer)

  const relPath = noteRelOf(filePath)
  // The resolver's vault index must see the new file immediately: the editor
  // inserts the embed and fetches it in the same breath.
  invalidateAttachmentIndex()
  invalidateNotesTree()
  log.memory.info('Note attachment saved', { notePath, path: relPath, bytes: buffer.length })
  // The tree only refetches on explicit create/delete/move or this event —
  // a new _attachment/ folder + file appeared outside that path, so without
  // this the sidebar file explorer never shows the pasted image until the
  // user manually does something that happens to trigger a refresh.
  bus.emit(EventNames.NOTES_TREE_CHANGED, { path: relPath }, ['web-ui'])
  return { ok: true, path: relPath, name: filename }
}

notesV2Router.post('/attachment', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { notePath, data, mediaType } = req.body ?? {}
    res.json(await saveNoteAttachment(notePath, data, mediaType))
  } catch (err) {
    if (err instanceof NotesOpError) {
      res.status(err.statusCode).json({ error: err.message })
      return
    }
    next(err)
  }
})

// ─── Content CRUD ────────────────────────────────────────────────────────

// GET /api/notes-v2/content/*path — read note (now also returns id when known)
notesV2Router.get('/content/*path', async (req: Request, res: Response, next: NextFunction) => {
  try {
    ensureIndexBootstrap()
    const notePath = getWildcardPath(req)
    if (!notePath) { res.status(400).json({ error: 'path required' }); return }

    const fullPath = resolveNotePath(notePath)
    if (!fullPath) { res.status(400).json({ error: 'invalid path' }); return }

    // Ensure .md extension
    const filePath = fullPath.endsWith('.md') ? fullPath : fullPath + '.md'

    let content = ''
    let updatedAt: string | null = null
    try {
      const snapshot = await withUserFileLock(filePath, async () => {
        const content = await fsp.readFile(filePath, 'utf-8')
        const stat = await fsp.stat(filePath)
        return { content, updatedAt: stat.mtime.toISOString() }
      })
      content = snapshot.content
      updatedAt = snapshot.updatedAt
    } catch (err: any) {
      if (err.code === 'ENOENT') {
        res.status(404).json({ error: 'Note not found' })
        return
      }
      throw err
    }

    const contentHash = computeContentHash(content)
    // id from frontmatter (authoritative), falling back to the index if known.
    const { data } = parseFrontmatter(content)
    const relPath = noteRelOf(filePath)
    const id = readId(data) ?? getNoteIdByPath(relPath)
    // A locked note answers its stub, never the ciphertext: its text is read only through
    // /api/v1/vault/notes/read (docs/reference/locked-notes.md). A hidden note answers its text to
    // the person in their own window only, its frontmatter and stub to anyone else. The hash is the file's.
    const kind = noteProtection(content)
    const shown = kind === 'hidden' && isPersonInOwnWindow(req) ? content : noteForReader(content).content
    res.json({ content: shown, updatedAt, contentHash, ...(id ? { id } : {}), ...(kind ? { [kind]: true } : {}) })
  } catch (err) {
    next(err)
  }
})

/**
 * Create or update one note: the body of PUT /content/*path, shared with the plugin notes
 * service (src/core/plugins/notes-service.ts) so a plugin's write stamps the id, takes the
 * file lock, honours `expectedHash` and announces the change exactly as the editor's does.
 * Throws NotesOpError (400 path, 413 size); a hash mismatch answers `{ conflict }`, and a hash
 * for a note that is no longer there `{ deleted }` (the PUT answers 410): it is never recreated.
 */
export async function writeNoteContent(
  notePath: string,
  content: unknown,
  expectedHash?: unknown,
  /**
   * `createOnly`: only make a new note, a note already at the path is left as it is (`exists`).
   * `person`: the person writes (isPersonInOwnWindow): only they write a hidden note.
   */
  options: { createOnly?: boolean; person?: boolean } = {},
): Promise<
  | { ok: true; path: string; updatedAt: string; contentHash: string; id: string; created: boolean }
  | { ok: false; conflict: string; exists?: true; deleted?: true }
> {
  ensureIndexBootstrap()
  if (typeof content !== 'string') throw new NotesOpError('content (string) is required', 400)
  if (content.length > MAX_NOTE_SIZE) throw new NotesOpError(`Content too large (max ${MAX_NOTE_SIZE} bytes)`, 413)
  const fullPath = resolveNotePath(notePath)
  if (!fullPath) throw new NotesOpError('invalid path', 400)
  const filePath = fullPath.endsWith('.md') ? fullPath : fullPath + '.md'
  const expected = typeof expectedHash === 'string' && expectedHash ? expectedHash : undefined

  // IDENTITY: stamp an id into frontmatter at create time (not lazily) so the
  // bytes written — and hence contentHash — reflect the stamped content. The
  // FE refreshes its expected hash from the response id+hash without a spurious
  // 409. Existing frontmatter is preserved byte-for-byte except the id: line.
  // A body sent without an id keeps the note's current one (withNoteId).
  let id = readId(parseFrontmatter(content).data)
  let finalContent = content

  // Optimistic locking: reject if file was modified externally.
  // Optional for backward compatibility — callers that don't send
  // expectedHash accept last-write-wins semantics.
  // check+write run under the file lock — the agent's writeFileChecked path
  // locks too, so an agent write can't slip between our check and write.
  let created = false
  let exists = false
  let deleted = false
  let hidNow = false
  // What the file held before this save: the team guidance lines the person deletes stay out (guidance-user-edit.ts).
  let before: string | null = null
  const conflict = await withUserFileLock(filePath, async () => {
    if (options.createOnly) {
      try {
        const current = await fsp.readFile(filePath, 'utf-8')
        exists = true
        return computeContentHash(current)
      } catch (err: any) {
        if (err.code !== 'ENOENT') throw err
      }
    }
    // A new file changes the tree; an overwrite only changes bytes. Only the
    // former drops the tree snapshot (typing must never trigger a re-walk).
    let currentContent: string | null = null
    try {
      currentContent = await fsp.readFile(filePath, 'utf-8')
    } catch (err: any) {
      if (err.code !== 'ENOENT') throw err
    }
    // A locked note is written only through its own route (core/notes/locked-note-store.ts), and a
    // hidden one only by the person, its new text keeping the mark (core/notes/locked-note.ts).
    try { assertNotLocked(currentContent, 'be changed here', content, { person: options.person === true }) } catch (err) {
      if (err instanceof LockedNoteError) throw new NotesOpError(err.message, err.status, err.code)
      throw err
    }
    if (hasHiddenMark(content)) {
      // Walnut's own writers replace such a note as theirs (vault-files.ts walnutWritesNote), as Hide refuses it.
      if (walnutWritesNote(noteRelOf(filePath))) throw new NotesOpError('Walnut writes this note itself, so it cannot be hidden', 400, 'not_lockable')
      hidNow = !hasHiddenMark(currentContent)
    }
    if (currentContent === null) {
      // A save that names the bytes it replaces (`expectedHash`) is an edit of a note that was
      // there: once that note is deleted, writing would bring it back with the edit, so it is
      // refused instead (2026-11-16, CI: a tab restored from a deleted note saved into it and
      // recreated it). Without a hash the write makes a new note, as before.
      if (expected) { deleted = true; return '' }
      created = true // file doesn't exist: no conflict possible
    }
    if (expected && currentContent !== null) {
      const currentHash = computeContentHash(currentContent)
      if (currentHash !== expected) return currentHash
    }
    if (!id) {
      const stamped = withNoteId(content, currentContent, noteRelOf(filePath))
      finalContent = stamped.content
      id = stamped.id
    }
    // Made only for a write: a refused save into a deleted folder must not bring the folder back.
    await fsp.mkdir(path.dirname(filePath), { recursive: true })
    await fsp.writeFile(filePath, finalContent, 'utf-8')
    before = currentContent
    return null
  })
  if (deleted) return { ok: false, conflict: '', deleted: true }
  if (conflict) return exists ? { ok: false, conflict, exists: true } : { ok: false, conflict }

  if (created) invalidateNotesTree()
  if (options.person && path.basename(filePath) === 'guidance.md') {
    await import('../../core/org/reflection/guidance-user-edit.js').then((m) => m.notePersonGuidanceEdit(filePath, before, finalContent))
      .catch((err) => log.memory.warn('guidance lines the person deleted were not recorded', { path: notePath, error: err instanceof Error ? err.message : String(err) }))
  }
  const stat = await fsp.stat(filePath)
  const contentHash = computeContentHash(finalContent)
  const normalizedPath = notePath.replace(/\.md$/, '')
  log.memory.info('Note updated', { path: notePath, size: finalContent.length })
  // source format `notes/{path}` is a shared contract with files-tools.ts and useNoteContent.ts
  bus.emit(EventNames.NOTES_UPDATED, { source: `notes/${normalizedPath}`, contentHash }, ['web-ui'])
  // The person hid it with this save: the indexes go to the stub at once, as Hide does.
  if (hidNow) void import('../../core/notes/locked-note-residue.js').then((m) => m.wipeLockedNoteResidue(noteRelOf(filePath), filePath, { wipe: false }))
  return { ok: true, path: noteRelOf(filePath), updatedAt: stat.mtime.toISOString(), contentHash, id: id as string, created }
}

// PUT /api/notes-v2/content/*path — create/update note. Stamps id at create time.
notesV2Router.put('/content/*path', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const notePath = getWildcardPath(req)
    if (!notePath) { res.status(400).json({ error: 'path required' }); return }
    const { content, expectedHash } = req.body
    const result = await writeNoteContent(notePath, content, expectedHash, { person: isPersonInOwnWindow(req) })
    if (!result.ok && result.deleted) {
      res.status(410).json({ error: 'The note was deleted', deleted: true })
      return
    }
    if (!result.ok) {
      res.status(409).json({ error: 'Content was modified externally', currentHash: result.conflict })
      return
    }
    res.json({ ok: true, updatedAt: result.updatedAt, contentHash: result.contentHash, id: result.id })
  } catch (err) {
    if (err instanceof NotesOpError) {
      res.status(err.statusCode).json({ error: err.message, ...(err.code ? { code: err.code } : {}) })
      return
    }
    next(err)
  }
})

// DELETE /api/notes-v2/content/*path — delete note (fires reconcile)
notesV2Router.delete('/content/*path', async (req: Request, res: Response, next: NextFunction) => {
  try {
    ensureIndexBootstrap()
    const notePath = getWildcardPath(req)
    if (!notePath) { res.status(400).json({ error: 'path required' }); return }

    const fullPath = resolveNotePath(notePath)
    if (!fullPath) { res.status(400).json({ error: 'invalid path' }); return }

    const filePath = fullPath.endsWith('.md') ? fullPath : fullPath + '.md'
    // A locked or hidden note is the person's to delete: an agent's delete is refused (deleting data).
    try { await assertLockedNoteDelete(filePath, { person: isPersonInOwnWindow(req) }) } catch (err) {
      if (!(err instanceof LockedNoteError)) throw err
      res.status(err.status).json({ error: err.message, code: err.code })
      return
    }
    if (!(await deleteNoteFile(filePath))) {
      res.status(404).json({ error: 'Note not found' })
      return
    }
    log.memory.info('Note deleted', { path: notePath })
    res.json({ ok: true })
  } catch (err) {
    next(err)
  }
})

/**
 * Delete a note file and everything that follows from it: empty parent folders, the
 * tree snapshot, the index row (inbound links become unresolved) and its bookmarks.
 * Shared by DELETE /content/*path and the Mac's drain of a note deleted while it was
 * away (core/offline-merge/notes.ts). False when the note was not there.
 */
export async function deleteNoteFile(filePath: string): Promise<boolean> {
  const relPath = noteRelOf(filePath)
  try {
    await fsp.unlink(filePath)
  } catch (err: any) {
    if (err.code === 'ENOENT') return false
    throw err
  }
  // Try to remove empty parent directories
  try {
    const root = notesRoot()
    let dir = path.dirname(filePath)
    while (dir !== root && dir.startsWith(root)) {
      const entries = await fsp.readdir(dir)
      if (entries.length > 0) break
      await fsp.rmdir(dir)
      dir = path.dirname(dir)
    }
  } catch { /* best-effort cleanup */ }
  invalidateNotesTree()
  // Reconcile the deletion (removes the row, marks inbound links unresolved).
  scheduleNotesIndexUpdate(relPath)
  // A bookmark for a note that no longer exists is a row that re-creates it.
  await pruneFavoriteNotes({ kind: 'delete', relPath })
  return true
}

/**
 * Delete a binary attachment (the note-delete path force-appends .md, so
 * attachments need their own op). Shared by this router's
 * DELETE /attachment/*path and DELETE /api/v1/notes/attachment/*path.
 */
export async function deleteNoteAttachment(relPath: unknown): Promise<{ ok: true }> {
  if (typeof relPath !== 'string' || !relPath) throw new NotesOpError('path required', 400)
  const fullPath = resolveNotePath(relPath)
  if (!fullPath || fullPath.endsWith('.md')) throw new NotesOpError('invalid path', 400)
  const drawing = isDrawingScene(fullPath)
  try {
    // A drawing is deleted under its note lock, so a save in flight cannot put it back.
    await (drawing ? withUserFileLock(fullPath, () => fsp.unlink(fullPath)) : fsp.unlink(fullPath))
  } catch (err: any) {
    if (err.code === 'ENOENT') throw new NotesOpError('Attachment not found', 404)
    throw err
  }
  // A drawing's companion note (only one Walnut made for it) goes with it.
  if (drawing) {
    const { deleteDrawingCompanion } = await import('../../core/drawings/companion-sync.js')
    await deleteDrawingCompanion(noteRelOf(fullPath), (abs) => deleteNoteFile(abs))
    const { deleteNarration } = await import('../../core/drawings/narration-store.js')
    await deleteNarration(noteRelOf(fullPath))
  }
  try {
    const { deleteAttachmentText, notesIndexWritable } = await import('../../core/notes-index.js')
    await notesIndexWritable()
    deleteAttachmentText(noteRelOf(fullPath))
  } catch { /* best-effort */ }
  // Drop the resolver's index so a deleted file can't keep answering requests
  // (it would then 404 at the stat, but only after picking it over a live copy).
  invalidateAttachmentIndex()
  invalidateNotesTree()
  log.memory.info('Attachment deleted', { path: relPath })
  return { ok: true }
}

// DELETE /api/notes-v2/attachment/*path — delete a binary attachment. The
// note-delete route force-appends .md, so attachments need their own route.
notesV2Router.delete('/attachment/*path', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await deleteNoteAttachment(getWildcardPath(req)))
  } catch (err) {
    if (err instanceof NotesOpError) {
      res.status(err.statusCode).json({ error: err.message })
      return
    }
    next(err)
  }
})

/**
 * Recursively delete a vault folder (notes, attachments, subfolders). Index
 * rows for every contained note reconcile away; extracted attachment text
 * rows drop. Shared by this router's DELETE /folder/*path and
 * DELETE /api/v1/notes/folder/*path. Destructive — both edges gate it behind
 * an explicit client confirm.
 */
export async function deleteNotesFolder(folderPath: unknown, opts: { person?: boolean } = {}): Promise<{ ok: true; deletedNotes: number }> {
  ensureIndexBootstrap()
  if (typeof folderPath !== 'string' || !folderPath) throw new NotesOpError('path required', 400)

  const fullPath = resolveNotePath(folderPath)
  // Root guard: never rm the vault itself (resolveNotePath already refuses it).
  if (!fullPath || path.resolve(fullPath) === path.resolve(notesRoot())) {
    throw new NotesOpError('invalid path', 400)
  }

  let stat
  try {
    stat = await fsp.stat(fullPath)
  } catch (err: any) {
    if (err.code === 'ENOENT') throw new NotesOpError('Folder not found', 404)
    throw err
  }
  if (!stat.isDirectory()) throw new NotesOpError('not a folder', 400)

  // Snapshot contained notes BEFORE rm so we can reconcile their index rows
  // (the post-delete reconcile hits the ENOENT branch per note).
  const relPrefix = noteRelOf(fullPath).replace(/\/+$/, '') + '/'
  const containedNotes: string[] = []
  const collect = async (dir: string): Promise<void> => {
    let entries
    try { entries = await fsp.readdir(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) await collect(full)
      else if (e.name.endsWith('.md')) containedNotes.push(noteRelOf(full))
    }
  }
  await collect(fullPath)
  // A locked or hidden note is the person's to delete: anyone else's delete of a folder holding one is refused.
  await asNotesOp(() => assertLockedNoteDelete(fullPath, { person: opts.person === true }))

  await removeTree(fullPath, { mustExist: true })
  invalidateNotesTree()

  for (const rel of containedNotes) scheduleNotesIndexUpdate(rel)
  // Drop extracted-text rows for attachments that lived under the folder.
  try {
    const { attachmentPathsUnder, deleteAttachmentText, notesIndexWritable } = await import('../../core/notes-index.js')
    await notesIndexWritable()
    for (const rel of attachmentPathsUnder(relPrefix)) deleteAttachmentText(rel)
  } catch { /* best-effort */ }

  await pruneFavoriteNotes({ kind: 'prefix', prefix: relPrefix })

  log.memory.info('Folder deleted', { path: folderPath, notes: containedNotes.length })
  return { ok: true, deletedNotes: containedNotes.length }
}

// DELETE /api/notes-v2/folder/*path — recursively delete a folder (notes,
// attachments, subfolders). Destructive: FE gates it behind a typed-confirm
// dialog.
notesV2Router.delete('/folder/*path', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await deleteNotesFolder(getWildcardPath(req), { person: isPersonInOwnWindow(req) }))
  } catch (err) {
    if (err instanceof NotesOpError) {
      res.status(err.statusCode).json({ error: err.message, ...(err.code ? { code: err.code } : {}) })
      return
    }
    next(err)
  }
})

// ─── Move / Rename ───────────────────────────────────────────────────────

/** Run a locked-note rule (core/notes/locked-note-moves.ts), its refusal as a NotesOpError. */
async function asNotesOp(check: () => Promise<void>): Promise<void> {
  try { await check() } catch (err) {
    if (err instanceof LockedNoteError) throw new NotesOpError(err.message, err.status, err.code)
    throw err
  }
}

// POST /api/notes-v2/move — rename/move only. updateWikiLinksInAll REMOVED:
// id-keyed links survive a rename because the edge keys on the target's
// frontmatter id, not the basename. Move = file rename + one-row path update
// in the index + one search-index ref remap (handled by reconcile of both paths).
/**
 * Move/rename a note or attachment. Shared by this router's POST /move and
 * POST /api/v1/notes/move — throws NotesOpError so each edge maps its shape.
 * A locked note moves only for the person (`person: true`, the caller's
 * isPersonInOwnWindow; left out, the caller is not the person), and never onto a note
 * Walnut writes itself (core/notes/locked-note-moves.ts).
 */
export async function moveNote(from: unknown, to: unknown, opts: { person?: boolean } = {}): Promise<{ ok: true }> {
  ensureIndexBootstrap()
  if (typeof from !== 'string' || typeof to !== 'string') {
    throw new NotesOpError('from and to (strings) are required', 400)
  }

  const fromFull = resolveNotePath(from)
  const toFull = resolveNotePath(to)
  if (!fromFull || !toFull) throw new NotesOpError('invalid path', 400)

  // Attachments (png/pdf/docx/…) move verbatim; only NOTE paths get the
  // legacy `.md` suffix convention. Without this branch, dragging an
  // attachment stat'ed `img.png.md` → always 404 (tree drag was a silent no-op).
  const isAttachment = isAttachmentFile(path.basename(fromFull))
  const fromFile = isAttachment || fromFull.endsWith('.md') ? fromFull : fromFull + '.md'
  const toFile = isAttachment || toFull.endsWith('.md') ? toFull : toFull + '.md'

  // Check source exists
  try {
    await fsp.stat(fromFile)
  } catch (err: any) {
    if (err.code === 'ENOENT') throw new NotesOpError('Source note not found', 404)
    throw err
  }

  // Check destination does not already exist — prevent silent overwrite
  try {
    await fsp.stat(toFile)
    throw new NotesOpError('Destination note already exists', 409)
  } catch (err: any) {
    if (err instanceof NotesOpError) throw err
    if (err.code !== 'ENOENT') throw err
    // ENOENT is expected — destination is free, proceed
  }
  // Move file, under its lock: a save, a drawing save or a Lock in flight cannot write the old path
  // again, and the locked-note rule reads the bytes that move. A drawing's companion note follows below.
  await withUserFileLock(fromFile, async () => {
    await asNotesOp(() => assertLockedNoteMove(fromFile, toFile, { person: opts.person === true }))
    await fsp.mkdir(path.dirname(toFile), { recursive: true })
    await fsp.rename(fromFile, toFile)
  })
  invalidateNotesTree()

  const fromRel = noteRelOf(fromFile)
  const toRel = noteRelOf(toFile)
  if (isDrawingScene(fromFile) && isDrawingScene(toFile)) await followMovedDrawingCompanion(fromRel, toRel)
  // Index bookkeeping is notes-only (attachments aren't in the structural index, and reconciling
  // a binary file would just churn); a bookmark follows its note either way.
  await followMovedNote(fromRel, toRel, { indexed: !isAttachment })

  log.memory.info('Note moved', { from, to })
  return { ok: true }
}

notesV2Router.post('/move', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { from, to } = req.body ?? {}
    res.json(await moveNote(from, to, { person: isPersonInOwnWindow(req) }))
  } catch (err) {
    if (err instanceof NotesOpError) {
      res.status(err.statusCode).json({ error: err.message, ...(err.code ? { code: err.code } : {}) })
      return
    }
    next(err)
  }
})

// ─── Search (hybrid) ───────────────────────────────────────────────────────

type MatchType = 'exact' | 'semantic' | 'both' | 'attachment'

interface SearchResultRow {
  id: string
  path: string
  title: string
  snippet: string
  matchType: MatchType
  score: number
  stringScore?: number
  semanticScore?: number
  matchedTags?: string[]
  /** Folder whose NAME matched the query (query "roses" → "Projects/Garden/Roses"). */
  folderMatch?: string
  /** Section heading that matched the query (query "rye" → "RYE"). */
  headingMatch?: string
}

/** A folder whose name matched, with how many of its notes are in this result set. */
interface FolderGroupRow {
  path: string
  name: string
  noteCount: number
}

/**
 * Strip markdown noise so snippets read as prose, not source. Embeds like
 * `![[folder/img.png]]` → `[img]`, wikilinks `[[A/B/Title]]` → `Title`,
 * md links `[text](url)` → `text`, headings/bullets/table pipes/emphasis
 * markers collapsed, whitespace squeezed. Applied BEFORE highlight so <mark>
 * offsets land on visible text.
 */
function cleanSnippetText(s: string): string {
  return s
    .replace(/!\[\[[^\]]*?\.(png|jpe?g|gif|webp|svg|pdf)\]\]/gi, '[img]')
    .replace(/!\[\[[^\]]*?\]\]/g, '[embed]')
    .replace(/\[\[([^\]]+?)\]\]/g, (_m, inner: string) => {
      // `[[target|alias]]` reads as its alias (`\|` inside a table), else the target's last part.
      const [target, alias] = inner.split(/\\?\|/)
      return alias?.trim() || (target.split('/').pop() ?? target)
    })
    // A window cut through a link: its tail (`…/Title|Title]]`) reads as the alias, its head goes.
    .replace(/^[^[\]]*?\\?\|([^[\]|]*)\]\]/, '$1')
    .replace(/^[^[\]]*\]\]/, '')
    .replace(/\[\[[^\]]*$/, '')
    .replace(/^[ \t]*(?:>[ \t]?)+/gm, '') // quote and callout markers
    .replace(/\[![a-z]+\][-+]?[ \t]*/gi, '') // callout kinds (`[!note]-`)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '[img]') // standard md image
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // standard md link → text
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '') // heading markers
    .replace(/^[ \t]*[-*+][ \t]+/gm, '') // bullet markers
    .replace(/^[ \t]*\|/gm, '') // leading table pipe
    .replace(/\|/g, ' ') // remaining table pipes
    .replace(/[*_`~]+/g, '') // emphasis / code ticks
    .replace(/\s+/g, ' ')
    .trim()
}

// ── Token-aware snippet + highlight ─────────────────────────────────────────
//
// A multi-word query ("garden spring seed list") almost never occurs in a note
// as a contiguous phrase, so a whole-query indexOf produced NO window and NO
// highlight for most real queries — rows fell back to the note's opening line
// (often its own title, which the FE then hides as an echo). The unit of
// matching is the TOKEN, same as the index legs: window on the densest token
// cluster, mark every token occurrence.

const SNIPPET_WINDOW = 240
/** Pre-anchor context. The result row renders ONE line with ellipsis (~40-50
 *  visible chars), so a long lead-in pushes the first <mark> out of view — the
 *  row then looks unhighlighted even though the marks exist. Keep the lead
 *  short enough that the match is always visible. */
const SNIPPET_LEAD = 28
const MAX_SNIPPET_MARKS = 12

function hasCjkText(s: string): boolean {
  return /[㐀-鿿豈-﫿぀-ヿ가-힯]/u.test(s)
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Occurrence regex for one query token. Latin tokens must START at a word
 *  boundary and the mark extends to the word's end ("resident" marks the whole
 *  "Residents") — mid-word hits ("sin" in "Business") are noise, exactly the
 *  rule the title bands learned. CJK has no word boundaries: substring IS the
 *  match unit. Capture-group form, not lookbehind — this logic is mirrored
 *  client-side where old WebKit throws on lookbehind at parse time. */
function tokenOccurrenceRe(tok: string): RegExp {
  return hasCjkText(tok)
    ? new RegExp(`()(${escapeRe(tok)})`, 'giu')
    : new RegExp(`(^|[^\\p{L}\\p{N}])(${escapeRe(tok)}[\\p{L}\\p{N}]*)`, 'giu')
}

/** Highlight tokens for a query: its content words plus the fuzzy-corrected
 *  spelling's (the corrected form is what the note actually contains). Falls
 *  back to every ≥2-char word when stopword-stripping leaves nothing ("how to
 *  do it"). Longest-first so a longer token can't be shadowed by a shorter
 *  prefix of itself. */
export function snippetTokens(q: string, corrected?: string): string[] {
  const toks = new Set<string>(contentTokens(q))
  if (corrected) for (const t of contentTokens(corrected)) toks.add(t)
  if (toks.size === 0) {
    for (const t of q.toLowerCase().trim().split(/\s+/)) if (t.length >= 2) toks.add(t)
  }
  return [...toks].sort((a, b) => b.length - a.length)
}

/** Wrap the whole query phrase (when present) and every token occurrence in
 *  <mark>…</mark>. Overlapping ranges collapse into the earlier/longer one. */
export function highlightTokens(text: string, tokens: string[], fullQuery?: string): string {
  if (!text) return text
  const ranges: Array<[number, number]> = []
  const overlaps = (s: number, e: number) => ranges.some(([rs, re]) => s < re && e > rs)
  const phrase = fullQuery?.trim().toLowerCase()
  if (phrase && phrase.length >= 2) {
    const idx = text.toLowerCase().indexOf(phrase)
    if (idx >= 0) ranges.push([idx, idx + phrase.length])
  }
  for (const tok of tokens) {
    const re = tokenOccurrenceRe(tok)
    let m: RegExpExecArray | null
    while (ranges.length < MAX_SNIPPET_MARKS && (m = re.exec(text))) {
      const s = m.index + m[1].length
      const e = s + m[2].length
      if (!overlaps(s, e)) ranges.push([s, e])
      if (re.lastIndex === m.index) re.lastIndex++ // zero-width safety
    }
  }
  if (ranges.length === 0) return text
  ranges.sort((a, b) => a[0] - b[0])
  let out = ''
  let cursor = 0
  for (const [s, e] of ranges) {
    out += text.slice(cursor, s) + '<mark>' + text.slice(s, e) + '</mark>'
    cursor = e
  }
  return out + text.slice(cursor)
}

/** First position of the window holding the most DISTINCT query tokens — the
 *  words of a multi-word query cluster around the topical paragraph even when
 *  the phrase never occurs verbatim. -1 when no token occurs at all. */
function densestTokenWindow(lower: string, tokens: string[]): number {
  const occs: Array<{ pos: number; tok: number }> = []
  tokens.forEach((tok, ti) => {
    const re = tokenOccurrenceRe(tok)
    let m: RegExpExecArray | null
    let n = 0
    while (n < 20 && (m = re.exec(lower))) {
      occs.push({ pos: m.index + m[1].length, tok: ti })
      n++
      if (re.lastIndex === m.index) re.lastIndex++
    }
  })
  if (occs.length === 0) return -1
  occs.sort((a, b) => a.pos - b.pos)
  let best = occs[0].pos
  let bestCount = 0
  for (let i = 0; i < occs.length; i++) {
    const seen = new Set<number>()
    for (let j = i; j < occs.length && occs[j].pos <= occs[i].pos + SNIPPET_WINDOW; j++) {
      seen.add(occs[j].tok)
    }
    if (seen.size > bestCount) {
      bestCount = seen.size
      best = occs[i].pos
    }
  }
  return best
}

/** Build a ±context snippet around the best match region, cleaned + highlighted.
 *  Window anchor priority: whole phrase > section heading (`anchor`) > densest
 *  token cluster > note opening (title/folder matches with no body evidence). */
export function makeSnippet(
  body: string,
  q: string,
  opts: { anchor?: string; corrected?: string } = {},
): string {
  const tokens = snippetTokens(q, opts.corrected)
  const lower = body.toLowerCase()
  const phrase = q.trim().toLowerCase()

  let anchorIdx = phrase.length >= 2 ? lower.indexOf(phrase) : -1
  if (anchorIdx < 0 && opts.anchor) anchorIdx = lower.indexOf(opts.anchor.toLowerCase())
  if (anchorIdx < 0) anchorIdx = densestTokenWindow(lower, tokens)
  if (anchorIdx < 0) {
    // No literal occurrence in the body (title/folder/fuzzy-only match) —
    // opening as context; token highlight may still catch a cleaned-form hit.
    return highlightTokens(cleanSnippetText(body.slice(0, 240)).slice(0, 160), tokens, q)
  }
  // Widen the raw window before cleaning, since cleaning removes characters.
  let start = Math.max(0, anchorIdx - SNIPPET_LEAD)
  if (start > 0) {
    // Snap to a word start so the lead-in doesn't open mid-word.
    const sp = body.indexOf(' ', start)
    if (sp >= 0 && sp < anchorIdx) start = sp + 1
  }
  const end = Math.min(body.length, anchorIdx + SNIPPET_WINDOW)
  const cleaned = cleanSnippetText(body.slice(start, end))
  const raw = (start > 0 ? '…' : '') + cleaned + (end < body.length ? '…' : '')
  return highlightTokens(raw, tokens, q)
}

/**
 * Convert an absolute note filepath → vault-relative → note id (case-insensitive).
 * BLOCKING correctness: the semantic leg returns an ABSOLUTE filepath; the index
 * stores vault-relative paths. Without this, every both-leg note double-lists.
 * Falls back to the relPath as the dedupe key only if the note is unindexed.
 */
function idFromAbsPath(filepath: string): string {
  let rel = noteRelOf(filepath)
  if (rel.startsWith('..')) rel = filepath.replace(/\\/g, '/') // not under vault
  const id = findNoteIdByRelPath(rel)
  return id ?? rel
}

function findNoteIdByRelPath(rel: string): string | undefined {
  return getNoteIdByPath(rel) ?? getNoteIdByPath(rel.replace(/\.md$/, '') + '.md')
}

const BIG = 1_000_000

/**
 * Semantic-only relevance floor + cap. The index happily returns low-score noise
 * ("Shelf labels", "Oven timer" for query "garden") which made search feel broken.
 * We keep semantic hits that either (a) ALSO matched as a string (matchType
 * 'both', no floor) or (b) clear the floor; and we cap how many semantic-ONLY
 * rows survive so the list isn't flooded with weak matches.
 */
const SEMANTIC_ONLY_CAP = 10

/**
 * How many notes matched ONLY by their containing folder's name may appear. The
 * folder row itself carries the full count and opens the folder, so these rows
 * are just a sample — uncapped, a 233-note folder would consume the whole list.
 */
const FOLDER_ONLY_CAP = 5

/**
 * How many attachment (OCR/PDF text) rows may appear. Attachments are real
 * string evidence but extraction noise makes them junk-prone: a vague query
 * once put SIX scanned-form PDFs above every authored note. Three keeps the
 * legit "find my scanned document" case working without the flooding.
 */
const ATTACHMENT_CAP = 3

/**
 * Same job for the hybrid-index leg, different scale: the v2
 * leg is banded on its COSINE component. qwen3 cosines for genuinely related
 * notes sit ≥0.5; loosely-topical neighbours ~0.4; below 0.35 is noise that
 * only crowds the page.
 */
const SEARCH_V2_NOTE_COS_FLOOR = 0.35

const WORD_SEARCH_FAILED = {
  why: 'word_search_failed',
  message: 'Word search is not available right now, so only notes with a related meaning are shown.',
} as const

export interface NotesSearchPayload {
  results: SearchResultRow[]
  folders?: FolderGroupRow[]
  /** The content-bearing query words the index matched on — the client uses
   *  them to highlight titles/folder names token-wise (the server only
   *  highlights snippets). One tokenization truth, not a client re-derivation. */
  queryTokens?: string[]
  degraded?: 'semantic-unavailable'
  /**
   * What these results leave out, in a sentence the page shows: on a replica whose copy leaves notes
   * out, those notes (replica/notes-routes.ts PARTIAL_SEARCH); in a hybrid search whose word search
   * failed, every match but the semantic ones.
   */
  partial?: { why: 'not_kept_here' | 'word_search_failed'; message: string }
}

/**
 * The hybrid notes search, req/res-free — shared by the internal
 * GET /api/notes-v2/search route below and GET /api/v1/notes/search
 * (search-memory-v1.ts). One implementation, two error shapes at the edges.
 */
export async function performNotesSearch(opts: {
  q: string
  limit?: number
  mode?: 'hybrid' | 'string' | 'semantic'
  includeAll?: boolean
  /** Hold for a running build until then (notesIndexReady); a search without it is told of one at once. */
  waitUntil?: number
}): Promise<NotesSearchPayload> {
  // Metric per mode: `string` must stay double-digit ms (keystroke path);
  // `hybrid` is the two-stage upgrade. A regression shows as a p90 split.
  return timed('search.notes', () => performNotesSearchInner(opts), { mode: opts.mode || 'hybrid' })
}

async function performNotesSearchInner(opts: {
  q: string
  limit?: number
  mode?: 'hybrid' | 'string' | 'semantic'
  includeAll?: boolean
  /** Hold for a running build until then (notesIndexReady); a search without it is told of one at once. */
  waitUntil?: number
}): Promise<NotesSearchPayload> {
  const q = opts.q.trim()
  if (!q) return { results: [] }
  ensureIndexBootstrap()

  const limit = Math.max(1, Math.min(100, opts.limit || 30))
  const mode = opts.mode || 'hybrid'

  await ensureNotesDir()

    // User-configured folder exclusion (settings → search.excluded_folders,
    // e.g. ['archive']). Query-time view filter — the index keeps everything,
    // so toggling the setting needs no reindex. `all=1` searches everything
    // (the UI's "include excluded folders" escape hatch).
    const includeAll = opts.includeAll === true
    let excludeFolders: string[] = []
    if (!includeAll) {
      try {
        const cfg = await getConfig()
        excludeFolders = normalizeExcludeFolders(cfg.search?.excluded_folders)
      } catch { /* config unreadable → no exclusion */ }
    }

    // Run both legs; allSettled so one failing never zeroes the other.
    // A follower (the cloud companion, a server on a host) has an index only
    // while it keeps its copy of the leader's
    // (core/replication/search-replica-store.ts); without it, the
    // string/FTS leg is its answer.
    const wantString = mode === 'hybrid' || mode === 'string'
    const wantSemantic = (!isFollower() || companionSearchReady())
      && process.env.WALNUT_DISABLE_SEARCH !== '1'
      && (mode === 'hybrid' || mode === 'semantic')

    // Maps index hits to the shape the merge loop consumes (filepath/score/
    // snippet/title).
    const v2SemanticLeg = async () => {
      const { searchV2Lane } = await import('../../core/search/wiring.js')
      const { extractSnippet } = await import('../../core/search.js')
      // 1s deadline (default 150ms): a query landing while the embed worker is
      // mid-passage (backfill / session re-embed) waits for that one inference
      // call (~0.5-0.7s measured). At 150ms EVERY such query silently degraded
      // to keyword order — junk rows labelled 'semantic'. The backfill yields
      // between passages, so only the first query of a burst ever waits.
      const hits = await searchV2Lane(q, { kinds: ['note'], limit: limit * 2, semanticDeadlineMs: 1000 })
      return hits.map((h) => ({
        filepath: h.ref,
        score: h.score,
        // The pure similarity component, only when the rescore really ran —
        // the additive `score` mixes bm25/coverage/recency, which the string
        // leg already banded; on a degraded leg the order is keyword, not
        // semantic, and must not be dressed up as a semantic opinion.
        cos: h.semantic === 'ok' ? h.components.cosine : undefined,
        snippet: extractSnippet(h.text, q),
        title: h.title,
      }))
    }

    // Only this leg answers from the notes index, so only it asks for the index and fails with it.
    // The semantic leg has an index of its own (search.sqlite); it looks a hit's id up in the notes
    // index and takes the hit's path while that does not know the note.
    const stringLeg = async () => {
      await notesIndexReady(opts.waitUntil)
      return stringSearch(q, limit * 2, { excludeFolders })
    }

    // The cloud companion's string leg is a keyword search of its copy of the Mac's notes
    // (stage 4d, core/companion-notes.ts): its own disk index is off. Null elsewhere; it
    // throws needs-the-Mac while the box keeps no copy.
    const { companionNotesSearch, companionNotesExcluded, companionNoteLeftOutByChoice, companionNotesOff } = await import('../../core/companion-notes.js')
    // Notes turned off for the box: a search of any mode needs the Mac, never an empty list (4f).
    if (isFollower() && companionNotesOff()) {
      const { NeedsLeaderError } = await import('../../core/replication/needs-leader.js')
      throw new NeedsLeaderError('not_kept_here', 'Your notes are kept only on your Mac.')
    }
    const companionLeg = wantString ? await companionNotesSearch(q, limit * 2) : null
    // The user left notes out of the companion's copy: no hit of one shows (its search copy
    // holds none, an older one may), and the answer says some notes are only on the Mac. A
    // note over the size cap is in the search copy: its semantic hit shows, no partial.
    const copyPartial = companionNotesExcluded()

    // A build is said before the semantic leg spends its seconds on an answer nobody gets.
    if (wantString && wantSemantic && !companionLeg) {
      await notesIndexReady(opts.waitUntil).catch((err) => { if (isNotesIndexBuilding(err)) throw err })
    }

    const [stringSettled, semanticSettled] = await Promise.allSettled([
      wantString && !companionLeg ? stringLeg() : Promise.resolve([]),
      wantSemantic ? v2SemanticLeg() : Promise.resolve([]),
    ])

    const byId = new Map<string, SearchResultRow>()
    // A semantic hit names its note by path when this server has no index of its own (the companion).
    const byPath = new Map<string, SearchResultRow>()

    for (const h of companionLeg?.rows ?? []) {
      if (isPathExcluded(h.path, excludeFolders)) continue
      const row: SearchResultRow = {
        id: h.id, path: h.path, title: h.title,
        snippet: highlightTokens(cleanSnippetText(h.snippet), snippetTokens(q), q),
        matchType: 'exact', score: 0, stringScore: h.stringScore,
      }
      byId.set(h.id, row)
      byPath.set(h.path, row)
    }

    if (stringSettled.status === 'fulfilled') {
      for (const h of stringSettled.value) {
        // Defense-in-depth: the SQL-level exclusion uses LIKE (ASCII-only case
        // folding), the JS mirror full-Unicode toLowerCase. Re-filter here so a
        // non-ASCII-cased folder name (Été/ vs été) can never leak through the
        // string leg while the semantic leg filters it — one view, one rule.
        if (isPathExcluded(h.path, excludeFolders)) continue
        byId.set(h.id, {
          id: h.id,
          path: h.path,
          title: h.title,
          // A heading hit anchors at the heading's own section (the first body
          // occurrence may be an unrelated word elsewhere); a fuzzy hit
          // highlights the CORRECTED spelling — that's what the body contains.
          snippet: makeSnippet(h.body, q, { anchor: h.headingMatch, corrected: h.correctedQuery }),
          matchType: 'exact',
          score: 0,
          stringScore: h.stringScore, // real banded relevance (title > folder > heading > tag > body > LIKE)
          ...(h.folderMatch ? { folderMatch: h.folderMatch } : {}),
          ...(h.headingMatch ? { headingMatch: h.headingMatch } : {}),
          ...(h.matchedTags ? { matchedTags: h.matchedTags } : {}),
        })
      }
    }

    let degraded: 'semantic-unavailable' | undefined
    if (semanticSettled.status === 'fulfilled') {
      // The v2 leg's raw scores are ADDITIVE components in ~[0, 1.3] — a scale
      // the string bands (≤1.0, title ≥0.90 > folder 0.875-0.89 > heading 0.87
      // > tag 0.86 > body 0.50-0.85) were never designed against. Fed raw into
      // the tier-1 max() below, dozens of body+semantic 'both' rows outscored a
      // PERFECT title match (query "goals" buried the note literally titled
      // "GOALS" at rank 20). Map v2 scores into the body band [0.55, 0.85]:
      // monotonic (semantic-only ordering and caps keep v2's own ranking), and
      // by construction never above any title/folder/heading/tag band — a
      // semantic opinion can lift a body hit to the top of the body band, but
      // can never outrank deliberate authored structure.
      const toSemanticBand = (raw: number): number =>
        0.55 + 0.35 * Math.max(0, Math.min(1, raw))
      for (const h of semanticSettled.value) {
        // Folder exclusion for the semantic leg: the index stores absolute
        // paths, so filter on the vault-relative form (JS mirror of the SQL filter).
        const relForFilter = noteRelOf(h.filepath)
        if (isPathExcluded(relForFilter, excludeFolders)) continue
        // v2 bands from COSINE, not the leg's additive score: the additive mix
        // re-counts keyword evidence the string leg already banded (a body-
        // noise doc containing all query words rode it to the 0.85 ceiling as
        // a fake 'both'), while a doc with no cosine at all carries no
        // semantic opinion worth merging.
        const sem = h.cos
        if (sem === undefined) continue
        if (copyPartial && companionNoteLeftOutByChoice(relForFilter)) continue
        const id = idFromAbsPath(h.filepath)
        const existing = byId.get(id) ?? byPath.get(relForFilter)
        if (existing) {
          // Already a string hit → promote to 'both' (no floor — string match
          // already proves relevance). Keep the highlighted string snippet.
          existing.matchType = 'both'
          existing.semanticScore = toSemanticBand(sem)
          if (!existing.snippet.includes('<mark>') && h.snippet) {
            existing.snippet = highlightTokens(cleanSnippetText(h.snippet), snippetTokens(q), q)
          }
        } else if (sem >= SEARCH_V2_NOTE_COS_FLOOR) {
          // Semantic-only: keep only above the relevance floor (drops noise).
          byId.set(id, {
            id,
            path: id.endsWith('.md') ? id : (getNotePathById(id) ?? id),
            title: h.title || path.basename(id, '.md'),
            // Semantic hits usually share SOME query words even when the match
            // is conceptual — mark them when present, plain context otherwise.
            snippet: highlightTokens(cleanSnippetText(h.snippet || ''), snippetTokens(q), q),
            matchType: 'semantic',
            score: 0,
            semanticScore: toSemanticBand(sem),
          })
        }
      }
    } else if (wantSemantic) {
      degraded = 'semantic-unavailable'
    }

    // A string leg that failed leaves what the semantic leg found, and is an error when that is nothing.
    // One that met a build is said as that: the whole answer comes when it ends.
    if (stringSettled.status === 'rejected') {
      if (byId.size === 0 || isNotesIndexBuilding(stringSettled.reason)) throw stringSettled.reason
      log.memory.warn('notes search: the word search failed; the answer holds the semantic hits only', {
        error: stringSettled.reason instanceof Error ? stringSettled.reason.message : String(stringSettled.reason),
      })
    }

    // Attachment leg: OCR/PDF-extracted text of binary files. Their paths never
    // collide with note ids (different namespace), so no dedupe against notes.
    // They rank in tier 1 (real string evidence) at their low 0.40–0.45 band —
    // above semantic guesses, below any authored-note text match.
    if (wantString) {
      try {
        for (const a of await attachmentSearch(q, Math.min(limit, 10), { excludeFolders })) {
          if (isPathExcluded(a.path, excludeFolders)) continue // see string-leg note
          const key = `attachment:${a.path}`
          byId.set(key, {
            id: key,
            path: a.path,
            title: path.basename(a.path),
            snippet: makeSnippet(a.text, q),
            matchType: 'attachment',
            score: 0,
            stringScore: a.stringScore,
          })
        }
      } catch { /* attachment leg is best-effort */ }
    }

    // FROZEN ranking: exact/both NEVER below purely-semantic.
    //   tier1 {exact,both} ordered by max(stringScore, semanticScore)
    //   tier2 semantic ordered by semanticScore
    const results = [...byId.values()]
    for (const r of results) {
      const tier = r.matchType === 'semantic' ? 0 : 1
      const base = Math.max(r.stringScore ?? 0, r.semanticScore ?? 0)
      r.score = tier * BIG + base
    }
    results.sort((a, b) => b.score - a.score)

    // Matching FOLDERS become their own rows above the notes, with a TRUE
    // recursive note count from the index (not a count of rows in this window).
    const matchedFolders = new Set<string>()
    for (const r of results) if (r.folderMatch) matchedFolders.add(r.folderMatch)
    // Direct folder-name scan: a folder holding only attachments (a PDF dossier
    // folder) has zero note rows, so no result can ever carry its folderMatch —
    // without this it is simply unfindable by name.
    if (wantString && !companionLeg && stringSettled.status === 'fulfilled') {
      try {
        for (const p of await searchFolders(q, 5, { excludeFolders })) matchedFolders.add(p)
      } catch { /* folder scan is best-effort */ }
    }
    const copiedCounts = new Map((companionLeg?.folders ?? []).filter((f) => !isPathExcluded(f.path, excludeFolders)).map((f) => [f.path, f.noteCount]))
    for (const p of copiedCounts.keys()) matchedFolders.add(p)
    const uncounted = [...matchedFolders].filter((p) => !copiedCounts.has(p))
    const counted = new Map((await countNotesUnderFolders(uncounted)).map((n, i) => [uncounted[i]!, n]))
    const folders: FolderGroupRow[] = [...matchedFolders]
      .map((p) => ({
        path: p,
        name: p.split('/').pop() ?? p,
        noteCount: copiedCounts.get(p) ?? counted.get(p) ?? 0,
      }))
      .sort((a, b) => b.noteCount - a.noteCount || a.path.localeCompare(b.path))

    // Cap semantic-only rows so weak matches don't flood the list, while never
    // touching exact/both hits (they're all kept, up to the overall limit).
    //
    // FOLDER-only rows get their own cap for the same reason: query "garden"
    // can match hundreds of notes under Projects/Garden/, and listing them all
    // buries every other kind of match. The folder ROW above already shows the
    // note count and opens the folder, so a handful of samples is enough. A note that
    // ALSO matched by title/body/semantics is not folder-only and is never capped.
    const capped: SearchResultRow[] = []
    let semanticOnly = 0
    let folderOnly = 0
    let attachments = 0
    // "Strong semantic" on the banded scale: after
    // toSemanticBand ≥0.70 (cosine ≥0.43). The band floor is ~0.67, so the old
    // 0.5 would exempt EVERY v2 semantic hit from the folder-only cap.
    const strongSemantic = 0.7
    for (const r of results) {
      if (r.matchType === 'semantic') {
        if (semanticOnly >= SEMANTIC_ONLY_CAP) continue
        semanticOnly++
      }
      // Attachments are OCR/PDF text — real string evidence but junk-prone
      // (stopwordy queries match boilerplate in scanned forms). A few rows is
      // signal; six PDF rows burying every authored note is flooding.
      if (r.matchType === 'attachment') {
        if (attachments >= ATTACHMENT_CAP) continue
        attachments++
      }
      // folderMatch + a stringScore still in the folder band (<0.90, i.e. no title
      // hit and no body-FTS hit outranked it) ⇒ the folder name is the only reason
      // this note is here. A strong semantic hit exempts it — that's a real
      // content match, not folder membership.
      const isFolderOnly =
        !!r.folderMatch && (r.stringScore ?? 0) < 0.9 && (r.semanticScore ?? 0) < strongSemantic
      if (isFolderOnly) {
        if (folderOnly >= FOLDER_ONLY_CAP) continue
        folderOnly++
      }
      capped.push(r)
      if (capped.length >= limit) break
    }

    const payload: NotesSearchPayload = { results: capped, queryTokens: snippetTokens(q) }
    if (folders.length > 0) payload.folders = folders
    if (degraded) payload.degraded = degraded
    if (copyPartial) payload.partial = { ...PARTIAL_SEARCH }
    else if (stringSettled.status === 'rejected') payload.partial = { ...WORD_SEARCH_FAILED }
    return payload
}

// GET /api/notes-v2/search?q&mode&limit — hybrid string+semantic, deduped, labeled
notesV2Router.get('/search', async (req: Request, res: Response, next: NextFunction) => {
  // The companion's copy leaves notes out (or notes are off for it): the Mac's search while it answers.
  const { companionNotesSearchIsPartial } = await import('../../core/companion-notes.js')
  if (companionNotesSearchIsPartial()) {
    const { forwardUnkept } = await import('../../core/companion-forward.js')
    forwardUnkept(req, res, () => { void notesSearchHere(req, res, next) })
    return
  }
  await notesSearchHere(req, res, next)
})

async function notesSearchHere(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const payload = await performNotesSearch({
      q: (req.query.q as string) || '',
      limit: Number(req.query.limit) || 30,
      mode: ((req.query.mode as string) || 'hybrid') as 'hybrid' | 'string' | 'semantic',
      includeAll: req.query.all === '1' || req.query.all === 'true',
      waitUntil: indexWaitOf(req),
    })
    res.json(payload)
  } catch (err) {
    next(err)
  }
}

// ─── Backlinks ───────────────────────────────────────────────────────────

interface BacklinkResult {
  id: string
  path: string
  title: string
  name: string
  snippet: string
  status: LinkStatus
  candidates?: string[]
}

/**
 * Index-backed backlinks for a note (id-keyed; includes ambiguous inbound
 * edges). Shared by this router's GET /backlinks/*path and
 * GET /api/v1/notes/backlinks/*path — throws NotesOpError for bad paths.
 */
export async function getNoteBacklinks(notePath: unknown, waitUntil?: number): Promise<{ backlinks: BacklinkResult[] }> {
  if (typeof notePath !== 'string' || !notePath) throw new NotesOpError('path required', 400)
  const fullPath = resolveNotePath(notePath)
  if (!fullPath) throw new NotesOpError('invalid path', 400)
  await notesIndexReady(waitUntil)
  const relPath = noteRelOf(fullPath.endsWith('.md') ? fullPath : fullPath + '.md')

  let dstId = getNoteIdByPath(relPath)
  if (!dstId) {
    // Not yet indexed — reconcile now so backlinks are correct on first view.
    await reconcileNoteNow(relPath).catch(() => {})
    dstId = getNoteIdByPath(relPath)
  }

  const backlinks: BacklinkResult[] = []
  if (dstId) {
    for (const r of backlinksForId(dstId)) {
      backlinks.push({
        id: r.id,
        path: r.path,
        title: r.title,
        name: path.basename(r.path, '.md'),
        snippet: r.context,
        status: r.status,
      })
    }
    // Ambiguous inbound edges that list this id among candidates.
    for (const r of ambiguousBacklinksForId(dstId)) {
      let candidates: string[] | undefined
      try { candidates = JSON.parse(r.candidates || '[]') } catch { candidates = undefined }
      backlinks.push({
        id: r.id,
        path: r.path,
        title: r.title,
        name: path.basename(r.path, '.md'),
        snippet: r.context,
        status: 'ambiguous',
        candidates,
      })
    }
  }
  return { backlinks }
}

/**
 * Forward links of a note. Shared by this router's GET /links/*path and
 * GET /api/v1/notes/links/*path — throws NotesOpError for bad paths.
 */
export async function getNoteForwardLinks(notePath: unknown, waitUntil?: number): Promise<{
  links: Array<{ dstId: string | null; dstName: string; status: LinkStatus; title?: string; path?: string }>
}> {
  if (typeof notePath !== 'string' || !notePath) throw new NotesOpError('path required', 400)
  const fullPath = resolveNotePath(notePath)
  if (!fullPath) throw new NotesOpError('invalid path', 400)
  await notesIndexReady(waitUntil)
  const relPath = noteRelOf(fullPath.endsWith('.md') ? fullPath : fullPath + '.md')

  const srcId = getNoteIdByPath(relPath)
  const links = srcId
    ? forwardLinksForId(srcId).map((l) => ({
        dstId: l.dst_id,
        dstName: l.dst_name,
        status: l.status,
        ...(l.title ? { title: l.title } : {}),
        ...(l.path ? { path: l.path } : {}),
      }))
    : []
  return { links }
}

// GET /api/notes-v2/backlinks/*path — index-backed, id-keyed, returns status
notesV2Router.get('/backlinks/*path', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await getNoteBacklinks(getWildcardPath(req), indexWaitOf(req)))
  } catch (err) {
    if (err instanceof NotesOpError) {
      res.status(err.statusCode).json({ error: err.message })
      return
    }
    next(err)
  }
})

// GET /api/notes-v2/links/*path — forward links of a note (optional)
notesV2Router.get('/links/*path', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await getNoteForwardLinks(getWildcardPath(req), indexWaitOf(req)))
  } catch (err) {
    if (err instanceof NotesOpError) {
      res.status(err.statusCode).json({ error: err.message })
      return
    }
    next(err)
  }
})

// ─── Folder CRUD ─────────────────────────────────────────────────────────

/**
 * Create a vault folder. Shared by this router's POST /folder and
 * POST /api/v1/notes/folder — throws NotesOpError for validation failures.
 */
export async function createNotesFolder(folderPath: unknown): Promise<{ ok: true }> {
  if (typeof folderPath !== 'string') throw new NotesOpError('path (string) is required', 400)
  const fullPath = resolveNotePath(folderPath)
  if (!fullPath) throw new NotesOpError('invalid path', 400)
  await fsp.mkdir(fullPath, { recursive: true })
  invalidateNotesTree()
  return { ok: true }
}

// POST /api/notes-v2/folder — create folder
notesV2Router.post('/folder', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await createNotesFolder((req.body ?? {}).path))
  } catch (err) {
    if (err instanceof NotesOpError) {
      res.status(err.statusCode).json({ error: err.message })
      return
    }
    next(err)
  }
})

// ─── List (for wiki-link autocomplete) ─────────────────────────────────────

export interface NotesFlatList {
  notes: Array<{ id: string; title: string; path: string; name: string; locked?: true; hidden?: true }>
  moves: MoveMap | null
  /**
   * A note this list does not have may still be there. `indexing`, `index_failed`: the list was made
   * from the files, for the index is being built or could not be, and a title here is a file's name.
   * `scanning`: it is the index's, but the start's scan for what changed while the server was down has
   * yet to end. Nothing may be drawn as missing, or made, for what such a list lacks
   * (`notes:index-ready` says when to ask again).
   */
  unfinished?: 'indexing' | 'index_failed' | 'scanning'
}

/**
 * Flat note list with ids (feeds [[ authoring / autocomplete). Shared by
 * GET /api/notes-v2/list and GET /api/v1/notes/list.
 */
export async function listNotesFlat({ scanned = false }: { scanned?: boolean } = {}): Promise<NotesFlatList> {
  // While a build runs, or after one failed, the index holds none of the notes, or some: every
  // note comes from the files. Asked as every read is, so a failed build is tried again.
  const why = await notesIndexReady().then(() => null, (err: unknown) => (isNotesIndexBuilding(err) ? 'indexing' as const : 'index_failed' as const))
  await ensureNotesDir()
  if (scanned && !why) await firstScanNow()
  // Asked before the rows are read: the scan may end while they are.
  const scanning = notesFirstScanDue()
  const rows = why ? [] : await listNotes()
  // The one tree's map: a client that resolves path-form links itself follows an old path with it.
  const moves = noteMoves()
  const unfinished = why ?? (notesIndexUnfinished() ? 'indexing' as const : null)
  if (rows.length > 0 && !unfinished) {
    return {
      moves,
      notes: rows.map((r) => ({
        id: r.id,
        title: r.title,
        path: r.path,
        name: path.basename(r.path, '.md'),
        // A locked or hidden note (core/notes/locked-note.ts): the tree marks it.
        ...(r.locked ? { locked: true as const } : {}),
        ...(r.hidden ? { hidden: true as const } : {}),
      })),
      ...(scanning ? { unfinished: 'scanning' as const } : {}),
    }
  }
  // Index still being built (or an empty vault): fall back to a file walk so
  // [[ autocomplete works immediately; titles and ids fill in once the index settles.
  const allFiles = await getAllMdFilesFallback(notesRoot())
  return {
    moves,
    notes: allFiles.map((f) => {
      const relPath = noteRelOf(f)
      const name = path.basename(relPath, '.md')
      return { id: '', title: name, path: relPath, name }
    }),
    ...(unfinished ?? (scanning ? 'scanning' as const : null) ? { unfinished: unfinished ?? 'scanning' as const } : {}),
  }
}

/**
 * Resolve one note REFERENCE to its vault path. A reference is any of the three
 * things a caller actually holds: a frontmatter id (`n_...`, the FIRST field of
 * every note_search hit), a vault-relative path (with or without `.md`), or a
 * bare title/basename. Shared by the internal route and GET /api/v1/notes/resolve.
 *
 * Throws NotesOpError 404 when nothing matches and 409 when a title is
 * ambiguous — a confident wrong answer here means the caller reads (or worse,
 * overwrites) a different note than the one they meant.
 */
export async function resolveNoteRef(
  ref: unknown,
  waitUntil?: number,
): Promise<{ id: string | null; path: string; title: string | null; matchedBy: 'id' | 'path' | 'name' }> {
  if (typeof ref !== 'string' || !ref.trim()) {
    throw new NotesOpError('ref (note id, path, or title) is required', 400)
  }
  await notesIndexReady(waitUntil)
  const raw = ref.trim()

  // 1. Frontmatter id — the only form that cannot also be a path.
  const byId = getNotePathById(raw)
  if (byId) return { id: raw, path: byId, title: null, matchedBy: 'id' }

  // 2. A real file at that path (index-independent, so it works cold too).
  const fullPath = resolveNotePath(raw)
  if (!fullPath) throw new NotesOpError('invalid path', 400)
  const filePath = fullPath.endsWith('.md') ? fullPath : fullPath + '.md'
  try {
    await fsp.stat(filePath)
    const relPath = noteRelOf(filePath)
    return { id: getNoteIdByPath(relPath) ?? null, path: relPath, title: null, matchedBy: 'path' }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }

  // 3. Title / basename, the way [[wikilinks]] resolve.
  const named = await findNoteIdsByName(raw)
  if (named.length === 1) {
    return { id: named[0].id, path: named[0].path, title: raw, matchedBy: 'name' }
  }
  if (named.length > 1) {
    throw new NotesOpError(
      `"${raw}" matches ${named.length} notes: ${named.slice(0, 5).map((n) => n.path).join(', ')}. Pass one exact path or id.`,
      409,
    )
  }
  if (raw.startsWith('n_')) {
    throw new NotesOpError(`No note with id ${raw} (the id index may be cold; try the path from note_search)`, 404)
  }
  throw new NotesOpError(`Note not found: ${raw}`, 404)
}

// GET /api/notes-v2/list — flat note list. Now returns id per note (feeds [[ authoring).
// `scanned=1`: someone pressed a link the page cannot find, so the start's scan is not waited for but run now.
notesV2Router.get('/list', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await listNotesFlat({ scanned: req.query.scanned === '1' }))
  } catch (err) {
    next(err)
  }
})

// ─── Tags ──────────────────────────────────────────────────────────────────

// GET /api/notes-v2/tags — all tags, frequency-ranked
notesV2Router.get('/tags', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await notesIndexReady(indexWaitOf(req))
    res.json({ tags: tagCounts() })
  } catch (err) {
    next(err)
  }
})

// GET /api/notes-v2/tags/:tag/notes — notes carrying a tag, newest first
notesV2Router.get('/tags/:tag/notes', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const tag = normalizeTag(String(req.params.tag || ''))
    if (!tag) { res.status(400).json({ error: 'tag required' }); return }
    await notesIndexReady(indexWaitOf(req))
    const notes = notesForTag(tag).map((r) => ({
      id: r.id,
      title: r.title,
      path: r.path,
      snippet: r.body.slice(0, 160).trim(),
      modified: r.modified,
    }))
    res.json({ notes })
  } catch (err) {
    next(err)
  }
})

/**
 * Rename a tag across every carrying note (frontmatter tags[] + inline #tag).
 * Shared by POST /api/notes-v2/tags/rename and POST /api/v1/notes/tags/rename.
 * Throws NotesOpError(400) on missing/invalid input.
 */
export async function renameNoteTag(rawFrom: unknown, rawTo: unknown): Promise<{ ok: true; updated: number }> {
  const from = normalizeTag(String(rawFrom || ''))
  const to = normalizeTag(String(rawTo || ''))
  if (!from || !to) throw new NotesOpError('from and to (strings) are required', 400)
  if (from === to) return { ok: true, updated: 0 }

  // Targeted by the tag index — NOT a vault scan. A build that has not reached a carrying note
  // yet would leave that note with the old tag and say it is done, so this one waits for its end.
  await notesIndexReady(Infinity)
  const paths = notePathsForTag(from)
  let updated = 0
  const { renameTagInContent } = await import('../../core/note-tag-rename.js')

  for (const relPath of paths) {
    const abs = resolveNotePath(relPath)
    if (!abs) continue
    const filePath = abs.endsWith('.md') ? abs : abs + '.md'
    const wrote = await withUserFileLock(filePath, async () => {
      let content: string
      try {
        content = await fsp.readFile(filePath, 'utf-8')
      } catch { return false }
      // A locked note's tags are inside its ciphertext, and a hidden note is written only by the person: never rewritten here.
      if (looksProtectedNoteText(content)) return false
      const next = renameTagInContent(content, from, to, normalizeTag)
      if (next === null) return false
      await fsp.writeFile(filePath, next, 'utf-8')
      return true
    })
    if (wrote) {
      updated++
      scheduleNotesIndexUpdate(relPath)
    }
  }

  return { ok: true, updated }
}

// POST /api/notes-v2/tags/rename — targeted rewrite (carrying notes only)
notesV2Router.post('/tags/rename', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await renameNoteTag(req.body?.from, req.body?.to))
  } catch (err) {
    if (err instanceof NotesOpError) {
      res.status(err.statusCode).json({ error: err.message })
      return
    }
    next(err)
  }
})

// ─── Index admin / observability ─────────────────────────────────────────

// GET /api/notes-v2/index/status — index health/observability + test hook
notesV2Router.get('/index/status', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    ensureIndexBootstrap()
    await bootstrapWork // a build it starts is then said (`rebuilding`), with the count so far
    // A start or a build that failed: the count below is then not the vault's.
    const failure = bootstrapFailure?.error ?? notesIndexBuildFailure()
    const lastRebuild = getIndexMeta('last_full_rebuild')
    let embedState: 'idle' | 'embedding' | 'unavailable' = 'idle'
    if (isFollower() || process.env.WALNUT_DISABLE_SEARCH === '1') {
      // No index of its own on a follower (its copy of the leader's is
      // filled by the leader, never embedded here), or indexing is off.
      embedState = isFollower() && companionSearchReady() ? 'idle' : 'unavailable'
    } else {
      // Read the wiring's in-memory backfill flag; never open SQLite from a
      // status request (that can synchronously wait on the writer lock and
      // freeze every HTTP request).
      const { searchIndexBackfillRunning } = await import('../../core/search/wiring.js')
      embedState = searchIndexBackfillRunning() ? 'embedding' : 'idle'
    }
    res.json({
      docCount: await docCount(),
      lastRebuild: lastRebuild ?? null,
      schemaVersion: NOTES_INDEX_SCHEMA_VERSION,
      embedState,
      dbSizeBytes: dbSizeBytes(),
      rebuilding: isRebuilding(),
      ...(failure ? { error: failure.message } : {}),
      ...(embedState === 'unavailable' ? { degraded: 'semantic-unavailable' as const } : {}),
    })
  } catch (err) {
    next(err)
  }
})

// POST /api/notes-v2/index/rebuild — drop + rebuild structural sidecar (off-loop)
notesV2Router.post('/index/rebuild', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    ensureIndexBootstrap()
    // Off-loop, bounded; respond immediately. Status endpoint reports progress.
    void rebuildIndex().catch((err) => {
      log.memory.warn('notes-index rebuild failed', {
        error: err instanceof Error ? err.message : String(err),
      })
    })
    res.json({ ok: true, rebuilding: true })
  } catch (err) {
    next(err)
  }
})

// POST /api/notes-v2/index/stamp-ids — "stamp all ids now" admin action (§12.3).
// Batches the id back-write across the whole vault so a user can reach full id
// coverage immediately (instead of file-by-file as each note is next touched).
// Awaits so the response carries the {scanned, stamped, skipped} summary.
notesV2Router.post('/index/stamp-ids', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    ensureIndexBootstrap()
    const { stampAllIds } = await import('../../core/notes-identity.js')
    const result = await stampAllIds()
    res.json({ ok: true, ...result })
  } catch (err) {
    next(err)
  }
})

// POST /api/notes-v2/index/merge-ids — earliest-created-wins merge (§8.3 layer 3).
// Resolves divergent ids for the same logical note (two machines stamped one
// id-less note, git merge left two copies): re-points inbound links to the
// earliest-created winner. Awaits so the response carries the merge summary.
notesV2Router.post('/index/merge-ids', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    await notesIndexReady(Infinity) // over every note, or it says it is done with some
    const { mergeDivergentIds } = await import('../../core/notes-identity.js')
    const result = await mergeDivergentIds()
    res.json({ ok: true, ...result })
  } catch (err) {
    next(err)
  }
})

// ─── Helpers ─────────────────────────────────────────────────────────────

/** Fallback file walk for /list before the index has built (cold start only). */
async function getAllMdFilesFallback(dir: string): Promise<string[]> {
  const results: string[] = []
  let entries: import('fs').Dirent[]
  try {
    entries = sortedByName(await fsp.readdir(dir, { withFileTypes: true }))
  } catch {
    return results
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...(await getAllMdFilesFallback(full)))
    } else if (entry.name.endsWith('.md')) {
      results.push(full)
    }
  }
  return results
}
