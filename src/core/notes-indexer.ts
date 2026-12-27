/**
 * notes-indexer.ts — the reconciler that keeps notes-index.sqlite + the search
 * semantic store in sync with the markdown vault.
 *
 * Design (IMPL-CONTRACT §8, reuses in-repo patterns):
 * - Per-path COALESCING QUEUE + one better-sqlite3 transaction per drain
 *   (not a single global timer): a 500-file git pull becomes one transaction +
 *   one debounced semantic pass, never 500 interleaved reconciles.
 * - HASH-SKIP: skip a note whose file bytes are unchanged.
 * - SEMANTIC store driven PER-FILE via insertContent/insertDocument/updateDocument/
 *   deactivateDocument — NEVER store.update() on the save path (that synchronously
 *   re-globs + readFileSync's the whole vault → event-loop starvation).
 * - IDENTITY: id stamped at create-time by the route; this reconciler is the
 *   FALLBACK authority for files that arrive without one (git pull / AI write),
 *   with a guarded byte-preserving back-write (never clobbers an in-flight edit).
 * - withFileLock on every index write, withUserFileLock on every id back-write.
 *
 * Files stay the source of truth; the index is rebuildable (rebuildIndex()).
 */
import { looksProtectedNoteText, readableNoteText } from './notes/locked-note.js'
import fsp from 'node:fs/promises'
import fs from 'node:fs'
import path from 'node:path'
import { noteAbs, noteRelOf, notesRoot } from './notes/note-paths.js'
import { bootPolicy } from './boot-policy.js'
import { searchFirstPassPending } from './search/first-pass.js'
import { FileLockTimeoutError, withFileLock } from '../utils/file-lock.js'
import { notesIndexBuildingError, notesIndexFailedError } from './notes-index-errors.js'
import { ServerStoppingError } from './server-stopping.js'
import { withUserFileLock } from '../utils/user-file-lock.js'
import {
  NOTES_INDEX_PATH,
  upsertNote,
  upsertNotes,
  type NoteWrite,
  deleteNoteByPath,
  getNoteHash,
  resolveLinkTargets,
  reresolveAllEdges,
  setIndexMeta,
  openNotesIndexOrThrow,
  REBUILD_UNFINISHED_META,
  clearAll,
  listNoteSyncMeta,
  scanUntilRead,
  touchNoteStat,
  noteStatIs,
  type NoteRow,
  type LinkEdge,
  type TagEdge,
} from './notes-index.js'
import {
  parseFrontmatter,
  generateNoteId,
  readId,
  stampId,
} from './parse-frontmatter.js'
import { computeContentHash } from '../utils/file-ops.js'
import { trackInFlight } from '../utils/in-flight.js'
import { bus, EventNames } from './event-bus.js'
import { log } from '../logging/index.js'
import { sortedByName } from '../lib/dir-order.js'
import { noteIdFromPath, pathNoteId } from './notes/vault-files.js'

// Wiki-link: [[target]] or [[target|label]]. We resolve on `target` (the part
// before a real `|alias`), matching the on-disk Obsidian-native form (§2.2).
const WIKI_LINK_RE = /\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g
// The same link as the notes editor saved it before 2026-11-04: every `[`, `]` (and `_`, `*`, …)
// escaped (`\[\[folder/my\_note|Title\]\]`). Read as the bare link, a table's `\|` kept.
const ESCAPED_WIKI_LINK_RE = /\\\[\\\[((?:[^\]\n\\]|\\[^\n])+?)\\\]\\\]/g

// Inline #hashtag: `#` at start-of-string or after whitespace, immediately
// followed by a letter, then tag chars. Excludes `C#` (letter before `#`),
// `#123` (digit after `#`), `#frag` in a URL (a `/` or non-space before `#`).
// Matches the FE TagNode trigger contract (§3.2). The capturing group is the slug.
const INLINE_TAG_RE = /(^|[\s(])#([A-Za-z][A-Za-z0-9/_-]*)/g

// ── Tag + title helpers ─────────────────────────────────────────────────────

/** Normalize a tag slug: lowercase, strip leading '#', spaces→'-' (BE+FE must match). */
export function normalizeTag(raw: string): string {
  return raw
    .trim()
    .replace(/^#+/, '')
    .toLowerCase()
    .replace(/\s+/g, '-')
}

/** Tag sources = frontmatter.tags[] ∪ inline #hashtags. */
function extractTags(data: Record<string, unknown>, body: string): TagEdge[] {
  const set = new Set<string>()
  const fmTags = data.tags
  if (Array.isArray(fmTags)) {
    for (const t of fmTags) {
      if (typeof t === 'string') {
        const slug = normalizeTag(t)
        if (slug) set.add(slug)
      }
    }
  } else if (typeof fmTags === 'string') {
    for (const t of fmTags.split(/[,\s]+/)) {
      const slug = normalizeTag(t)
      if (slug) set.add(slug)
    }
  }
  // Strip fenced code blocks so a `#comment` inside code isn't a tag.
  const noCode = body.replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '')
  let m: RegExpExecArray | null
  INLINE_TAG_RE.lastIndex = 0
  while ((m = INLINE_TAG_RE.exec(noCode)) !== null) {
    const slug = normalizeTag(m[2])
    if (slug) set.add(slug)
  }
  return [...set].map((tag) => ({ tag }))
}

function firstH1(body: string): string | null {
  const m = body.match(/^#\s+(.+)$/m)
  return m ? m[1].trim() : null
}

/**
 * All section headings (## and deeper — the H1 is already the title), newline-
 * joined for the heading search leg. Author-written section labels are the only
 * findable handle for grab-bag notes ("Gov document" holding an `## SIN` section)
 * whose title/body would otherwise never surface them. Fenced code is stripped
 * so a `# comment` inside a code block isn't a heading.
 */
function sectionHeadings(body: string): string {
  const noCode = body.replace(/```[\s\S]*?```/g, '')
  const out: string[] = []
  // Each line = the heading's ancestor path, " > "-joined ("Eye > prescription"
  // for an `### prescription` under `## Eye`): a query naming the section the
  // way a human remembers it ("eye prescription") spans levels, and the leaf
  // alone is often a one-word label that matches nothing.
  const stack: Array<{ level: number; text: string }> = []
  for (const m of noCode.matchAll(/^(#{2,6})\s+(.+)$/gm)) {
    const level = m[1].length
    const h = m[2].replace(/[*_`~]+/g, '').trim()
    if (!h) continue
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop()
    stack.push({ level, text: h })
    out.push(stack.map((s) => s.text).join(' > '))
  }
  return out.join('\n')
}

/**
 * Extract + resolve outgoing wiki-link edges to target ids (Obsidian-native §2.2/§4.3). Every link's
 * target is looked up in one read off the loop (notes-index.ts resolveLinkTargets): each lookup
 * scans the note list's index.
 */
async function extractLinks(srcId: string, body: string): Promise<LinkEdge[]> {
  const found: Array<{ target: string; context: string }> = []
  let m: RegExpExecArray | null
  if (body.includes('\\[\\[')) body = body.replace(ESCAPED_WIKI_LINK_RE, (_w, inner: string) => `[[${inner.replace(/\\([^|])/g, '$1')}]]`)
  WIKI_LINK_RE.lastIndex = 0
  while ((m = WIKI_LINK_RE.exec(body)) !== null) {
    // Inside a table the alias pipe is written `\|` (the editor's own table cells, Obsidian's):
    // the target stops before that backslash.
    const target = m[1].replace(/\\$/, '').trim()
    if (!target) continue
    const start = Math.max(0, m.index - 30)
    const end = Math.min(body.length, m.index + m[0].length + 30)
    found.push({ target, context: body.slice(start, end) })
  }
  // Path form `[[folder/Title]]` → resolve by path (collision-free); name form `[[Title]]` → by title/basename.
  const resolved = await resolveLinkTargets(found.map((f) => f.target), { pathForm: 'auto' })
  return found.map(({ target, context }, i): LinkEdge => {
    let dstId: string | null = null
    let status: LinkEdge['status'] = 'unresolved'
    let candidates: string[] | undefined
    const hit = resolved[i]
    if (target.includes('/')) {
      if (typeof hit === 'string') { dstId = hit; status = 'resolved' }
    } else {
      const matches = (Array.isArray(hit) ? hit : []).filter((r) => r.id !== srcId)
      if (matches.length === 1) {
        dstId = matches[0].id
        status = 'resolved'
      } else if (matches.length > 1) {
        status = 'ambiguous'
        candidates = matches.map((r) => r.id)
      }
    }
    return { dstId, dstName: target, status, context, candidates }
  })
}

// ── Per-note reconcile ──────────────────────────────────────────────────────

/**
 * Skip hidden dirs. global-notes.md (vault root) is a first-class note: it
 * shows in the tree, indexes, and searches like any other file. The Global
 * Notes widget remains a second editing surface for the same bytes — the two
 * converge via NOTES_UPDATED events + contentHash optimistic locking.
 */
function isIndexableRelPath(relPath: string): boolean {
  if (!relPath.endsWith('.md')) return false
  const parts = relPath.split('/')
  if (parts.some((p) => p.startsWith('.'))) return false
  return true
}

/**
 * Upsert one note into the search index (dynamic import so consumers of this
 * module never drag better-sqlite3 in). upsertSearchV2File removes the doc
 * when the file is gone, so deletion rides the same call.
 */
async function reconcileSemantic(relPath: string): Promise<void> {
  if (!bootPolicy('notes-semantic')) return
  try {
    const { upsertSearchV2File } = await import('./search/wiring.js')
    await upsertSearchV2File('note', noteAbs(relPath))
  } catch (err) {
    log.memory.debug('notes-indexer: semantic reconcile failed', {
      path: relPath,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

async function removeSemantic(relPath: string): Promise<void> {
  await reconcileSemantic(relPath)
}

interface ReconcileNoteOptions {
  deferSemantic?: boolean
  /** Runs once the row is written or gone; what is left then is the search index's. */
  rowDone?: () => void
  /** Takes the note's row in place of writing it: the caller writes it with others (a rebuild's batch). */
  collect?: (note: RebuildNote) => void
}

/**
 * Reconcile a single note path: structural index (always) + semantic store (best-effort).
 * Returns the note id, or null on deletion / skip.
 */
async function reconcileNoteInternal(
  relPath: string,
  options?: ReconcileNoteOptions,
): Promise<string | null> {
  // A replica keeps no notes index (the companion since 4d), and must never stamp an id
  // into a note on its own disk: that disk is not the Mac's vault (a git pull's reconcile
  // event, or a route's reconcileNoteNow, reaches here on the companion too).
  if (!bootPolicy('notes-indexer')) return null
  if (!isIndexableRelPath(relPath)) return null
  const abs = noteAbs(relPath)

  let bytes: string
  let stat: fs.Stats
  try {
    const snapshot = await withUserFileLock(abs, async () => ({
      bytes: await fsp.readFile(abs, 'utf-8'),
      stat: await fsp.stat(abs),
    }))
    bytes = snapshot.bytes
    stat = snapshot.stat
  } catch (err: any) {
    if (err?.code === 'ENOENT') {
      // Deletion.
      await withFileLock(NOTES_INDEX_PATH, async () => { deleteNoteByPath(relPath) })
      options?.rowDone?.()
      if (!options?.deferSemantic) await removeSemantic(relPath)
      return null
    }
    throw err
  }

  const fileHash = computeContentHash(bytes)
  if (getNoteHash(relPath) === fileHash) {
    // Unchanged content — but refresh the stat columns so an mtime-only touch
    // doesn't keep re-flagging this note in every boot's drift scan.
    // A row that holds this stat already is left as it is, with no lock taken for it (2026-12-10:
    // 7,400 unchanged notes were reconciled three times in 25 minutes on the maintainer's Mac).
    const modified = stat.mtime.toISOString()
    if (noteStatIs(relPath, modified, stat.size)) return null
    await withFileLock(NOTES_INDEX_PATH, async () => {
      touchNoteStat(relPath, modified, stat.size)
    })
    return null
  }

  // A locked note is indexed as its stub: its ciphertext is no text (docs/reference/locked-notes.md).
  // A hidden note as its frontmatter and stub: its text is the person's alone. Its outer block is
  // the frontmatter column too (a BOM aside), so the list marks the lock or the hidden mark.
  let { data, body, raw } = parseFrontmatter(readableNoteText(bytes))
  let id = readId(data)

  // FALLBACK id assignment for id-less files (git pull / external/AI write).
  // Guarded back-write: only when the file's current hash still equals what we
  // read under lock — never clobber an in-flight edit (§8.3).
  // A file Walnut writes itself (a memory folder, a skill) or the global notes a live Scratchpad
  // saves (vault-files.ts noteIdFromPath): an id from its path, nothing written.
  if (!id && noteIdFromPath(relPath)) id = pathNoteId(relPath)
  // A locked note's file is written only by its lock, a hidden note's only by the person
  // (docs/reference/locked-notes.md): an id from its path.
  if (!id && looksProtectedNoteText(bytes)) id = pathNoteId(relPath)
  if (!id) {
    const assignedId = generateNoteId()
    const stamped = stampId(bytes, assignedId)
    try {
      let wrote = false
      await withUserFileLock(abs, async () => {
        const current = await fsp.readFile(abs, 'utf-8')
        if (computeContentHash(current) !== fileHash) return // changed → skip, retry next cycle
        await fsp.writeFile(abs, stamped, 'utf-8')
        wrote = true
      })
      if (!wrote) return null // no disk identity: do not index a stamp that never landed
      id = assignedId
      bytes = stamped
      const reparsed = parseFrontmatter(stamped)
      data = reparsed.data
      body = reparsed.body
      raw = reparsed.raw
      // Re-stat: the back-write changed mtime+size; storing the PRE-stamp stat
      // would make the boot drift scan flag this note forever.
      try { stat = await fsp.stat(abs) } catch { /* keep the pre-stamp stat */ }
      // The back-write changed the on-disk bytes (and hash) outside any editor
      // save path. Without an event, open editors keep a stale contentHash and
      // their NEXT save 409s for no visible reason — emit the same contract as
      // the write routes so they re-sync. (The reconcile subscriber sees this
      // too, but the follow-up reconcile hash-skips: no loop.)
      if (wrote) {
        bus.emit(
          EventNames.NOTES_UPDATED,
          { source: `notes/${relPath.replace(/\.md$/, '')}`, contentHash: computeContentHash(stamped) },
          ['web-ui'],
        )
      }
    } catch (err) {
      log.memory.debug('notes-indexer: id back-write skipped', {
        path: relPath,
        error: err instanceof Error ? err.message : String(err),
      })
      return null // leave the actual bytes and identity unchanged; a later pass retries
    }
  }

  const finalHash = computeContentHash(bytes)
  const title =
    (typeof data.title === 'string' && data.title.trim()) ||
    firstH1(body) ||
    path.basename(relPath, '.md')
  // js-yaml auto-parses an ISO date (`created: 2026-01-01T…`) into a Date object,
  // so accept both a string and a Date and normalize to an ISO string.
  const created =
    typeof data.created === 'string'
      ? data.created
      : data.created instanceof Date && !isNaN(data.created.getTime())
        ? data.created.toISOString()
        : null
  const tags = extractTags(data, body)
  const links = await extractLinks(id, body)

  const row: NoteRow = {
    id,
    path: relPath.replace(/\\/g, '/'),
    title,
    content_hash: finalHash,
    body,
    frontmatter: raw || null,
    created,
    modified: stat.mtime.toISOString(),
    size: stat.size,
    headings: sectionHeadings(body),
  }

  // A build of the whole index writes its notes in batches (performRebuild).
  if (options?.collect) {
    options.collect({ relPath, write: { note: row, links, tags } })
    return id
  }
  await withFileLock(NOTES_INDEX_PATH, async () => {
    upsertNote(row, links, tags)
  })
  options?.rowDone?.()
  if (!options?.deferSemantic) await reconcileSemantic(relPath)
  return id
}

export async function reconcileNote(relPath: string): Promise<string | null> {
  return reconcileNoteInternal(relPath)
}

// ── Coalescing queue (per-path, single drain) ───────────────────────────────

const dirtyPaths = new Set<string>()
let drainTimer: ReturnType<typeof setTimeout> | null = null
let draining = false
let stopped = false
let rebuilding = false
let rebuildPromise: Promise<void> | null = null
const DEBOUNCE_MS = 300
/** Background work running now (a drain, a rebuild, a drift scan), so a stop can wait for it. */
const inFlight = new Set<Promise<unknown>>()

function track<T>(work: Promise<T>): Promise<T> {
  inFlight.add(work)
  void work.finally(() => inFlight.delete(work)).catch(() => { /* the caller sees the error */ })
  return work
}

/**
 * Schedule a reconcile of one changed path. Coalesces bursts into a single drain.
 * Safe to call from both the in-process bus handler and the fs.watch catch-all.
 */
export function scheduleNotesIndexUpdate(relPath: string): void {
  if (stopped) return
  const norm = relPath.replace(/\\/g, '/')
  if (!isIndexableRelPath(norm)) return
  dirtyPaths.add(norm)
  if (drainTimer) clearTimeout(drainTimer)
  drainTimer = setTimeout(() => { void track(drainQueue()) }, DEBOUNCE_MS)
}

let queueHolds = 0
/** Files the queue or the drift scan has read and not yet written to the index. */
const taking = new Set<Promise<void>>()

function takeChanged(relPath: string): Promise<string | null> {
  let rowDone = () => {}
  const row = new Promise<void>((resolve) => { rowDone = resolve })
  trackInFlight(taking, row)
  return reconcileNoteInternal(relPath, { rowDone }).finally(rowDone)
}

/**
 * Run `work` with the changed files left in their queue, and take them after it. For the pass over
 * every link (settleAllLinks), which reads the rows in many steps: two files that share an id share one
 * row, which goes to the path taken last, so a file taken in the middle moved that row, and the links to
 * the other path that were still to come found no note. As when the pass was one long step, a changed
 * file is taken before it or after it. A save never waits here: it writes its file and queues the path.
 */
export async function withIndexQueueHeld<T>(work: () => Promise<T>): Promise<T> {
  queueHolds += 1
  try {
    await Promise.all(taking)
    return await work()
  } finally {
    queueHolds -= 1
  }
}

async function drainQueue(): Promise<void> {
  if (stopped) return
  if (draining || queueHolds > 0) {
    // Re-arm so we don't lose the latest burst while a drain is in flight, or the queue is held.
    if (drainTimer) clearTimeout(drainTimer)
    drainTimer = setTimeout(() => { void track(drainQueue()) }, DEBOUNCE_MS)
    return
  }
  draining = true
  drainTimer = null
  const batch = [...dirtyPaths]
  dirtyPaths.clear()
  try {
    for (const relPath of batch) {
      if (stopped) break
      if (queueHolds > 0) { scheduleNotesIndexUpdate(relPath); continue }
      try {
        await takeChanged(relPath)
      } catch (err) {
        log.memory.debug('notes-indexer: reconcile failed', {
          path: relPath,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
    if (scanLeftToQueue && dirtyPaths.size === 0 && !stopped) tellOfScan()
  } finally {
    draining = false
  }
}

/**
 * Stop the reconciler: cancel the pending debounce timer and drop queued paths.
 * Mirrors startNotesWatcher().stop(). Lets the ephemeral server (temp OPEN_WALNUT_HOME)
 * and tests tear down without a stray debounced reconcile re-creating the sidecar
 * in a directory being removed. Call resetNotesIndexer() to re-arm.
 */
export function stopNotesIndexer(): void {
  stopped = true
  if (drainTimer) { clearTimeout(drainTimer); drainTimer = null }
  dirtyPaths.clear()
}

/**
 * Stop the reconciler and wait until the work already running (a drain, a rebuild, a drift
 * scan) has ended, its index writes and the file locks they hold released. After this resolves
 * nothing of the indexer writes into the data dir, so a teardown can remove it.
 */
export async function settleNotesIndexer(): Promise<void> {
  stopNotesIndexer()
  await notesIndexerIdle()
}

/** Until the work running now (a drain, a rebuild, a drift scan) and any it starts has ended; the reconciler stays armed. */
export async function notesIndexerIdle(): Promise<void> {
  while (inFlight.size > 0) await Promise.allSettled([...inFlight])
}

/**
 * Re-arm the reconciler after a stop. One that runs is left as it is: the notes watcher and the first
 * notes request both call this at a start, in either order, and a build may run by then, or have failed.
 * A build the stop cut short is still not whole: the next read runs it again.
 */
export function resetNotesIndexer(): void {
  if (!stopped) return
  stopped = false
  if (buildFailure) buildFailure.at = 0
}

/** Reconcile a path immediately (and await it) — used by routes that need the
 * index fresh before responding (e.g. after a PUT that stamped an id). */
export async function reconcileNoteNow(relPath: string): Promise<string | null> {
  return reconcileNote(relPath.replace(/\\/g, '/'))
}

// ── Cold rebuild (off-loop, chunked) ─────────────────────────────────────────

export function isRebuilding(): boolean {
  return rebuilding
}

/**
 * The build that runs now, until it has written every note and link (its search pass may still
 * run: notes-index.sqlite is whole by then) or has ended without. Never rejects: a build that ended
 * without them is kept in buildFailure.
 */
let structureBuild: Promise<void> | null = null
let buildFailure: { error: Error; at: number } | null = null
/** Builds that failed one after the other, since the last whole one or one that was asked for. */
let failedBuilds = 0
/**
 * A failed build is tried again by a read, no sooner than this: each try clears the index and reads the
 * vault, and an open page keeps asking. So the pause doubles while the cause lasts (a full disk).
 */
const BUILD_RETRY_MS = 10_000
const BUILD_RETRY_MAX_MS = 10 * 60_000
const buildRetryPause = (): number => Math.min(BUILD_RETRY_MS * 2 ** Math.max(0, failedBuilds - 1), BUILD_RETRY_MAX_MS)

/**
 * Whether the index holds none of the notes, or some: a build runs that has yet to write every note
 * and link, or the last one ended without them.
 */
export function notesIndexUnfinished(): boolean {
  return structureBuild !== null || buildFailure !== null
}

/** Tell the open pages that the index is whole: what they read from it before may lack notes or links. */
export function announceNotesIndexReady(): void {
  bus.emit(EventNames.NOTES_INDEX_READY, {}, ['web-ui'])
}

/** Why the last build failed, or null (none did, or another runs since). */
export function notesIndexBuildFailure(): Error | null {
  return buildFailure?.error ?? null
}

/**
 * Returns when the index holds every note, else throws, so that no reader takes the empty or half
 * written tables a build leaves for the vault: that a build runs, once `waitUntil` (epoch ms) has
 * passed, or why the last one failed. Without `waitUntil` a running build is said at once; Infinity
 * waits for its end. Nothing a build itself calls may ask here.
 */
export async function notesIndexBuilt(waitUntil = 0): Promise<void> {
  if (buildFailure && !structureBuild && !stopped && Date.now() - buildFailure.at >= buildRetryPause()) {
    void rebuildIndex({ retry: true }).catch(() => { /* kept in buildFailure */ })
  }
  while (structureBuild) {
    if (waitUntil === Infinity) { await structureBuild; continue }
    const left = waitUntil - Date.now()
    if (left <= 0) throw notesIndexBuildingError()
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([structureBuild, new Promise<void>((resolve) => { timer = setTimeout(resolve, left) })])
    clearTimeout(timer)
  }
  if (!buildFailure) return
  if (buildFailure.error instanceof ServerStoppingError) throw buildFailure.error
  throw notesIndexFailedError(buildFailure.error)
}

export interface RebuildIndexOptions {
  /** A failed build's own next try: the pause before the one after it keeps growing. */
  retry?: boolean
  /** Recompute every note vector even when its content hash is unchanged. */
  forceSemantic?: boolean
  /** Surface semantic failures to callers that need a hard answer (strict rebuild). */
  strictSemantic?: boolean
  onProgress?: (progress: {
    chunksEmbedded: number
    totalChunks: number
    bytesProcessed: number
    totalBytes: number
  }) => void
}

/** Recursively collect indexable .md relpaths in the vault. Exported for the
 * id migration (notes-identity.ts) so it walks the exact same set as a rebuild. */
export async function collectIndexableNotePaths(): Promise<string[]> {
  const out: string[] = []
  async function walk(dir: string): Promise<void> {
    let entries: fs.Dirent[]
    try {
      entries = sortedByName(await fsp.readdir(dir, { withFileTypes: true }))
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(full)
      } else if (entry.name.endsWith('.md')) {
        const rel = noteRelOf(full)
        if (isIndexableRelPath(rel)) out.push(rel)
      }
    }
  }
  await walk(notesRoot())
  return out
}

/**
 * Full structural rebuild: clear + re-walk the vault, yielding to the event loop
 * every CHUNK files so a large vault never blocks. The only O(n) structural pass
 * (startup / explicit rebuild only — never per query).
 *
 * Two-pass: first index every note (so identity exists), then a second pass
 * re-resolves links now that all targets are present (the upsert's re-resolve
 * step handles most, but a clean rebuild benefits from a settle pass).
 */
async function rebuildSemanticIndex(
  _options: RebuildIndexOptions,
): Promise<void> {
  if (!bootPolicy('notes-semantic') || stopped) return

  // mtime-based sweep over the file kinds: re-upserts every changed note and
  // evicts stale docs. Vector re-embeds ride the index's own backfill loop
  // (the writer drops a changed doc's vectors on upsert), so there is no
  // separate "force" pass to run here.
  const { sweepSearchV2Files, isSearchV2Enabled } = await import('./search/wiring.js')
  if (!isSearchV2Enabled()) return
  // The search index's own first pass takes every file, and has not run yet (search/first-pass.ts).
  if (searchFirstPassPending()) return
  await sweepSearchV2Files()
  log.memory.info('notes-index: semantic rebuild complete')
}

/**
 * How many notes a rebuild writes in one transaction, and how much text at most: enough that the
 * full-text index gets few segments to merge, little enough that the one synchronous transaction
 * holds the event loop for tens of milliseconds (about 1.6 ms a note of 3 KB on a loaded host).
 * Measured on 1,500 notes of 3 KB (tests/core/notes-index-rebuild-writes.test.ts), as WAL bytes
 * over the size of the finished index: a note a transaction 18.9, 16 notes 5.3, 32 notes 4.0,
 * 64 notes 3.1.
 *
 * Why (2026-12-10): a rebuild committed each note on its own, and every commit is a full-text
 * segment of its own that the next few merge and write again. A server started on a copy of the
 * maintainer's data wrote a 327 MB WAL to index 7,443 notes holding 26 MB of text.
 */
const REBUILD_BATCH_NOTES = 32
const REBUILD_BATCH_CHARS = 256 * 1024

/** A note a rebuild read and has yet to write. */
interface RebuildNote { relPath: string; write: NoteWrite }

/**
 * Write a rebuild's batch in one transaction. A note whose file changed since the rebuild read it
 * (an editor's save, an agent's write: the watcher's reconcile may already hold the newer text)
 * is never written from the older read: it goes through the per-note path, which reads it again.
 */
async function writeRebuildBatch(batch: RebuildNote[]): Promise<void> {
  if (batch.length === 0 || stopped) return
  const unchanged = await Promise.all(batch.map(async ({ relPath, write }) => {
    try {
      const stat = await fsp.stat(noteAbs(relPath))
      return stat.mtime.toISOString() === write.note.modified && stat.size === write.note.size
    } catch { return false }
  }))
  if (stopped) return
  const writes = batch.filter((_, i) => unchanged[i]).map((n) => n.write)
  try {
    await withFileLock(NOTES_INDEX_PATH, async () => { upsertNotes(writes) })
  } catch {
    // A note the index refuses takes its whole transaction back: write the batch's notes each on
    // its own, so that the others are indexed as they were when every note had its own.
    for (const { note, links, tags } of writes) {
      if (stopped) return
      try {
        await withFileLock(NOTES_INDEX_PATH, async () => { upsertNote(note, links, tags) })
      } catch (err) {
        log.memory.debug('notes-indexer: rebuild reconcile failed', { path: note.path, error: err instanceof Error ? err.message : String(err) })
      }
    }
  }
  for (const { relPath } of batch.filter((_, i) => !unchanged[i])) {
    if (stopped) return
    try {
      await reconcileNoteInternal(relPath, { deferSemantic: true })
    } catch (err) {
      log.memory.debug('notes-indexer: rebuild reconcile failed', { path: relPath, error: err instanceof Error ? err.message : String(err) })
    }
  }
}

/**
 * Every link edge resolved again against the complete notes table, in steps that let the event loop go
 * (notes-index.ts reresolveAllEdges). The index's file lock is taken for a few steps at a time: a save's
 * reconcile waits for those, never for the whole pass (the lock gives up after 10 s).
 *
 * The pass takes the lock many times, and it is the last part of a build: a turn that waited in vain
 * asks again, so that one busy holder does not throw the whole build away. Changed files wait in their
 * queue until it is done (withIndexQueueHeld).
 */
export async function settleAllLinks(): Promise<void> {
  await withIndexQueueHeld(() => reresolveAllEdges(async (steps) => {
    for (let tries = 1; ; tries++) {
      try {
        return await withFileLock(NOTES_INDEX_PATH, steps)
      } catch (err) {
        if (!(err instanceof FileLockTimeoutError) || tries >= LINK_LOCK_TRIES) throw err
        if (stopped) return
        log.memory.warn('notes-index: the links wait for the index lock', { tries, error: err.message })
      }
    }
  }, () => stopped))
}

/** How often one turn of settleAllLinks asks for the lock, 10 s each time, before the build fails. */
const LINK_LOCK_TRIES = 6

async function performRebuild(options: RebuildIndexOptions): Promise<void> {
  // With no index every write below does nothing, and the build would end as if it had written the
  // notes. Asked before the build begins: an index that cannot be opened was not touched, so it is no
  // failed build, and is used as it is once it opens (notes-v2.ts notesIndexReady).
  if (!stopped && bootPolicy('notes-indexer')) openNotesIndexOrThrow()
  rebuilding = true
  const startedAt = Date.now()
  let endStructure = () => {}
  const structure = new Promise<void>((resolve) => { endStructure = resolve })
  structureBuild = structure
  buildFailure = null
  let whole = false
  const structureEnded = () => {
    if (structureBuild === structure) structureBuild = null
    endStructure()
  }
  try {
    if (stopped) return
    await withFileLock(NOTES_INDEX_PATH, async () => {
      setIndexMeta(REBUILD_UNFINISHED_META, '1')
      clearAll()
    })
    const relPaths = await collectIndexableNotePaths()
    const CHUNK = 50
    // The notes read so far and not yet written: one transaction a batch (writeRebuildBatch).
    let batch: RebuildNote[] = []
    let batchChars = 0
    const collect = (note: RebuildNote) => { batch.push(note); batchChars += note.write.note.body.length }
    for (let i = 0; i < relPaths.length; i++) {
      if (stopped) return // shutdown mid-rebuild — don't write to a torn-down dir (what waits in the batch is dropped)
      try {
        await reconcileNoteInternal(relPaths[i], { deferSemantic: true, collect })
      } catch (err) {
        log.memory.debug('notes-indexer: rebuild reconcile failed', {
          path: relPaths[i],
          error: err instanceof Error ? err.message : String(err),
        })
      }
      if (batch.length >= REBUILD_BATCH_NOTES || batchChars >= REBUILD_BATCH_CHARS) {
        const full = batch
        batch = []
        batchChars = 0
        await writeRebuildBatch(full)
        await new Promise((r) => setImmediate(r)) // a batch is one synchronous transaction
      } else if (i % CHUNK === CHUNK - 1) {
        await new Promise((r) => setImmediate(r)) // yield to event loop
      }
    }
    if (stopped) return
    await writeRebuildBatch(batch)
    // Settle pass: now that every note has identity, re-resolve all link edges
    // (resolved / ambiguous / unresolved) against the complete notes table.
    await settleAllLinks()
    if (stopped) return
    setIndexMeta('last_full_rebuild', new Date().toISOString())
    setIndexMeta(REBUILD_UNFINISHED_META, '0')
    whole = true
    failedBuilds = 0
    firstScanDue = scanLeftToQueue = false // the build read every file itself
    structureEnded()
    announceNotesIndexReady()
    try {
      await rebuildSemanticIndex(options)
    } catch (err) {
      log.memory.warn('notes-index: semantic rebuild failed', {
        error: err instanceof Error ? err.message : String(err),
      })
      if (options.strictSemantic) throw err
    }
    log.memory.info('notes-index: full rebuild complete', {
      notes: relPaths.length,
      ms: Date.now() - startedAt,
    })
  } catch (err) {
    // A failed search pass (strictSemantic) comes after the notes are written: the index is whole.
    if (!whole) {
      buildFailure = { error: err instanceof Error ? err : new Error(String(err)), at: Date.now() }
      failedBuilds += 1
    }
    throw err
  } finally {
    // Cut short by the stop: whoever waits is told so, never handed the notes written so far.
    if (!whole && !buildFailure) buildFailure = { error: new ServerStoppingError(), at: Date.now() }
    structureEnded()
    rebuilding = false
  }
}

export function rebuildIndex(options: RebuildIndexOptions = {}): Promise<void> {
  if (rebuildPromise) {
    const requiresOwnSemanticPass =
      options.forceSemantic || options.strictSemantic || options.onProgress
    return requiresOwnSemanticPass
      ? rebuildPromise.then(() => rebuildIndex(options))
      : rebuildPromise
  }
  if (stopped) return Promise.resolve()
  if (!options.retry) failedBuilds = 0

  rebuildPromise = track(performRebuild(options)).finally(() => {
    rebuildPromise = null
  })
  return rebuildPromise
}

/**
 * Drift scan: reconcile changes made while the server was NOT running.
 *
 * The fs.watch pipeline only sees changes while the process is alive — notes
 * edited by Obsidian/agents/git during downtime silently diverged from the
 * index until the next full rebuild. This scan closes that gap at boot:
 * stat-compare every vault file against the index's (mtime, size) columns and
 * reconcile only new/changed/deleted paths through the NORMAL per-note path
 * (hash-skip still guards against mtime-only touches). Cost is one stat per
 * note (~tens of ms per thousand files) — no file contents are read for
 * unchanged notes.
 */
/**
 * Max continuous event-loop occupancy per slice. The scan yields a full
 * macrotask whenever it has held the loop this long, so HTTP handlers, timers
 * and IO callbacks always run first — REGARDLESS of vault size or how busy the
 * process is when the scan happens to run. This bounds impact structurally
 * instead of hoping a start-delay lands in a quiet moment.
 */
const DRIFT_SLICE_MS = 5

/** How long after the index opens at a start the drift scan runs (initNotesIndex). */
export const DRIFT_SCAN_DELAY_MS = 30_000
let driftScanDelayMs = DRIFT_SCAN_DELAY_MS
/** For a test of what a page does before that scan, however slow the machine is. */
export function _setDriftScanDelayForTesting(ms: number): void { driftScanDelayMs = ms }

/** A drift scan's answer: `skipped` when the index's list could not be read this round (notes-index.ts scanOffLoop). */
export interface DriftScanResult { changed: number; deleted: number; skipped?: true }

let driftScan: Promise<DriftScanResult> | null = null
/**
 * The start's first scan has yet to end: a note written while the server was down is on disk and in no
 * row, so a note the index lacks may be there all the same.
 */
let firstScanDue = false
export const notesFirstScanDue = (): boolean => firstScanDue
/** The scan found changed files while the queue was held (withIndexQueueHeld): the queue takes them, and tells the pages. */
let scanLeftToQueue = false

/** One scan at a time: a second caller gets the one that runs. */
export function scanForDrift(): Promise<DriftScanResult> {
  driftScan ??= scanThenTell().finally(() => { driftScan = null })
  return driftScan
}

/** The start's first scan now, for someone who waits for it; nothing once it has ended. */
export async function firstScanNow(): Promise<void> {
  if (firstScanDue && !stopped) await track(scanForDrift())
}

/** The scan, and then word of it to the open pages: always after the first, else when it changed something. */
async function scanThenTell(): Promise<DriftScanResult> {
  const result = await scanFiles()
  // Not read, or cut short: by a stop, or by a rebuild, which tells the pages itself.
  if (result.skipped || stopped || rebuilding || scanLeftToQueue) return result
  if (firstScanDue || result.changed > 0 || result.deleted > 0) tellOfScan()
  return result
}

function tellOfScan(): void {
  firstScanDue = false
  scanLeftToQueue = false
  announceNotesIndexReady()
}

async function scanFiles(): Promise<DriftScanResult> {
  const startedAt = Date.now()
  const meta = await listNoteSyncMeta()
  // Not read this round (said there): nothing is reconciled or deleted for an answer it did not get.
  if (!meta) return { changed: 0, deleted: 0, skipped: true }
  const indexed = new Map(meta.map((r) => [r.path, r]))
  const onDisk = await collectIndexableNotePaths()
  const onDiskSet = new Set(onDisk)

  let changed = 0
  let deleted = 0
  let sliceStart = Date.now()
  const yieldIfSliceSpent = async () => {
    if (Date.now() - sliceStart < DRIFT_SLICE_MS) return
    await new Promise((r) => setImmediate(r))
    sliceStart = Date.now()
  }
  for (const relPath of onDisk) {
    if (stopped || rebuilding) return { changed, deleted } // a rebuild supersedes the scan
    await yieldIfSliceSpent()
    const row = indexed.get(relPath)
    if (row) {
      try {
        const stat = await fsp.stat(noteAbs(relPath))
        if (stat.mtime.toISOString() === row.modified && stat.size === row.size) continue
      } catch {
        continue // vanished mid-scan — the deletion branch below handles it next boot
      }
    }
    // New file or stat drift → normal reconcile. A hash-skip (mtime-only touch)
    // returns null and refreshes the stat columns — not counted as a change.
    if (queueHolds > 0) { scanLeftToQueue = true; scheduleNotesIndexUpdate(relPath); continue }
    try {
      const id = await takeChanged(relPath)
      if (id) changed++
    } catch (err) {
      log.memory.debug('notes-indexer: drift reconcile failed', {
        path: relPath,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }
  // Deletions: indexed under a path spelling that no longer exists on disk.
  // Remove the row DIRECTLY — never via reconcileNote: on a case-insensitive
  // filesystem (macOS APFS) a stale-cased path ("Archive/x.md" after the
  // folder became "archive/") still READS fine, so reconcile re-indexed the
  // old spelling instead of deleting it, and every scan flip-flopped 400+
  // rows between the two spellings forever (changed:418/deleted:415 loop).
  // The on-disk spelling's row is created/updated by the loop above; whether
  // the file truly died or merely changed case, this exact-path row is stale.
  for (const relPath of indexed.keys()) {
    if (onDiskSet.has(relPath)) continue
    if (stopped || rebuilding) break
    await yieldIfSliceSpent()
    try {
      await withFileLock(NOTES_INDEX_PATH, async () => { deleteNoteByPath(relPath) })
      await removeSemantic(relPath)
      deleted++
    } catch { /* logged inside */ }
  }
  if (changed > 0 || deleted > 0) {
    log.memory.info('notes-index: drift scan reconciled offline changes', {
      changed,
      deleted,
      ms: Date.now() - startedAt,
    })
  }
  return { changed, deleted }
}

/**
 * The start's drift scan, run again a few minutes later while its list could not be read
 * (notes-index.ts scanUntilRead). Each try is tracked work; the waits between tries are not.
 */
export function scanForDriftUntilRead(): Promise<DriftScanResult> {
  return scanUntilRead('the drift scan', () => track(scanForDrift()), () => stopped)
}

/**
 * Initialize the structural sidecar at server boot. If the DB is empty (fresh /
 * schema bump) or its last build was cut short, kick off a chunked off-loop rebuild WITHOUT blocking boot.
 * Otherwise run the drift scan so changes made while the server was down
 * (Obsidian edits, agent writes, git pulls) are picked up without a rebuild.
 */
export async function initNotesIndex(): Promise<void> {
  // A host replica keeps no notes index: its notes live in the daemon's copy (WP6).
  if (!bootPolicy('notes-indexer')) return
  log.memory.info('notes-index: started')
  const { openNotesIndexOrThrow, readSchemaVersion, NOTES_INDEX_SCHEMA_VERSION, hasNotes, getIndexMeta } =
    await import('./notes-index.js')
  if (stopped) return // stopped while loading: never open (and create) the index in a torn-down dir
  const persisted = readSchemaVersion()
  // Open (creates tables + records current schema_version). One that cannot be opened is a failed
  // start, which its readers are told (notesIndexReady), never an index with no notes.
  openNotesIndexOrThrow()
  const stale = persisted !== null && persisted < NOTES_INDEX_SCHEMA_VERSION
  // A build the last process did not finish left some of the notes: built again, not taken as whole.
  const unfinished = getIndexMeta(REBUILD_UNFINISHED_META) === '1'
  firstScanDue = scanLeftToQueue = false
  if (stale || unfinished || !hasNotes()) {
    // Off-loop: don't await — boot proceeds, the index builds in background, and
    // whoever reads it meanwhile is told so (notesIndexBuilt).
    void rebuildIndex().catch((err) => {
      log.memory.warn('notes-index: initial rebuild failed', {
        error: err instanceof Error ? err.message : String(err),
      })
    })
  } else {
    buildFailure = null // of an index this one took the place of
    firstScanDue = true
    // Deferred, off-loop drift scan. Boot never waits on it. The delay is a
    // COURTESY (skip the startup burst), not the safety mechanism — safety is
    // the time-budget yield inside the scan itself, which caps continuous loop
    // occupancy at DRIFT_SLICE_MS whenever it runs, busy or not.
    const timer = setTimeout(() => {
      // Also when someone asked for it before (firstScanNow): a file written after that scan and before the
      // notes watcher was up is seen by nobody else.
      if (stopped) return
      void scanForDriftUntilRead().catch((err) => {
        log.memory.warn('notes-index: drift scan failed', {
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }, driftScanDelayMs)
    timer.unref?.() // never keep the process alive for a maintenance scan
  }
  // Attachment OCR backfill: further deferred (60s), serial, hash-resumable.
  import('./attachment-text.js')
    .then(({ startAttachmentBackfill }) => startAttachmentBackfill())
    .catch(() => {})
}
