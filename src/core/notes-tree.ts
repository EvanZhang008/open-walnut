/**
 * The notes vault tree (`GET /api/notes-v2`), built once and kept warm.
 *
 * The tree is a pure function of every directory's LISTING under the vault root (notesRoot()), so
 * two facts drive this module:
 *
 * 1. A directory's mtime changes exactly when an entry is added, removed or
 *    renamed in it, and never when a file's bytes change. Checking whether a
 *    cached tree is still current is therefore one `stat` per directory, all
 *    in parallel, instead of a full re-walk. Typing into a note never rebuilds.
 *
 * 2. The walk is parallel: every directory's `readdir` + `stat` is issued at
 *    once, so a build costs about `depth` event-loop rounds rather than one per
 *    directory. The old sequential walk paid one round trip through a busy event
 *    loop for each of ~300 directories, which turned a 50 ms scan into 4.5 s
 *    when the server was loaded (seen 2026-09-24: a note took 10 s to open).
 *
 * Mutating routes call `invalidateNotesTree()` so their own follow-up read is
 * never served from a snapshot taken before the write; the vault watcher does
 * the same for changes made by other programs (Obsidian, git-sync, agents). Each
 * invalidation also re-warms the cache shortly after, so the next click finds it
 * ready. `scheduleNotesTreeWarmup()` builds the first snapshot a little while
 * after boot, off the startup burst.
 */

import fsp from 'node:fs/promises'
import path from 'node:path'
import { notesRoot } from './notes/note-paths.js'
import { log } from '../logging/index.js'
import { createTurnClock } from '../lib/loop-turn.js'

export interface TreeNode {
  name: string
  path: string       // relative to the vault root, forward slashes
  type: 'file' | 'folder'
  // 'note' = markdown (default; open in editor). 'attachment' = image/pdf
  // (preview via /attachment, never markdown-load). Absent on folders.
  kind?: 'note' | 'attachment'
  children?: TreeNode[]
}

// Attachment file types surfaced in the tree (Obsidian _attachment folders hold
// these). `kind: 'attachment'` lets the FE preview them via /attachment instead of
// loading them as markdown. Match case-insensitively (real vaults have `.PDF`).
// Office docs are listed (not rendered): clicking opens them in the local app
// (Word/Excel) via /reveal, or downloads through /attachment as a fallback.
export const ATTACHMENT_EXTS = new Set([
  // heic/heif: what an iPhone camera actually writes. Excluding them meant
  // every photo imported straight off a phone answered 400 "File type not
  // allowed" and rendered as a broken embed.
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif', 'pdf',
  'tif', 'tiff', 'bmp', 'avif', 'svg',
  'docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt',
  // An editable drawing (a JSON scene, core/drawings/): Notes opens it in the drawing editor.
  'excalidraw',
])

export function isAttachmentFile(name: string): boolean {
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
  return name.includes('.') && ATTACHMENT_EXTS.has(ext)
}

export interface NotesTreeSnapshot {
  tree: TreeNode[]
  /** `JSON.stringify({ tree })`, serialized once per build. */
  json: string
  /** Every directory the walk visited (absolute path) → its mtime at scan time. */
  dirs: Map<string, number>
  builtAt: number
  buildMs: number
  /** When the walk began (ms): a directory changed this close to it is not trusted (RACY_MS). */
  startedAt: number
}

/**
 * A directory whose mtime is within this of the walk's start may have changed again in the same
 * clock step, so its mtime proves nothing and the next read rebuilds (git's "racily clean"). A
 * filesystem's timestamps advance in steps: 10 ms on a Linux host with a 100 Hz tick (measured
 * 2026-11-01: a note added 5 ms after a scan left the directory's mtime as it was, and the tree
 * missed it until the next change). A short window keeps a freshly changed vault rebuilding only
 * that long.
 */
export const RACY_MS = 100

/** How long after the last invalidation the cache re-warms itself. Coalesces bursts. */
export const REWARM_DEBOUNCE_MS = 500
/** Default delay for the boot-time warmup: after the startup burst, before the first click. */
export const WARMUP_DELAY_MS = 20_000

let snapshot: NotesTreeSnapshot | null = null
/**
 * The serialized shape open pages were last told about (set by the first build,
 * advanced by `refreshNotesTreeIfChanged`). Survives invalidation on purpose: a
 * burst of events is judged against what clients hold, not against a mid-burst
 * rebuild.
 */
let announcedJson: string | null = null
let buildInFlight: Promise<NotesTreeSnapshot> | null = null
let validateInFlight: Promise<NotesTreeSnapshot> | null = null
let rewarmTimer: ReturnType<typeof setTimeout> | null = null
let warmupTimer: ReturnType<typeof setTimeout> | null = null

/**
 * A build's share of one turn of the event loop, ms. Every directory's listing is sorted and turned
 * into nodes on the loop, and the listings of many directories arrive in one turn: unbounded, a
 * build of a 9,500-note vault held the loop 217 to 290 ms in one turn (2026-12-15, the re-warm
 * after a folder delete; all but a few ms of it String.localeCompare).
 */
export const TREE_TURN_MS = 6
/** A listing is sorted this many entries at a time, and the runs then merged. */
const SORT_RUN = 256
/** The merge and the node loop look at the turn's share every this many entries (a power of two). */
const LOOK_EVERY = 128
const turn = createTurnClock(TREE_TURN_MS)

// The order of a folder: folders first, then by name as people read it: without `.md` (so "Notes"
// comes before "Notes (2)"), and numbers in order ("Day 2" before "Day 10"). The two collators are
// what localeCompare(name, undefined, { numeric: true }) and localeCompare(name) make on every call.
const byStem = new Intl.Collator(undefined, { numeric: true })
const byName = new Intl.Collator()
interface Keyed { entry: import('fs').Dirent; dir: boolean; stem: string }
const treeOrder = (a: Keyed, b: Keyed): number =>
  a.dir !== b.dir ? (a.dir ? -1 : 1) : byStem.compare(a.stem, b.stem) || byName.compare(a.entry.name, b.entry.name)

/** Two sorted runs as one; of two that tie, the left run's comes first, as one sort of the whole listing puts them. */
async function mergeRuns(a: Keyed[], b: Keyed[]): Promise<Keyed[]> {
  const out = new Array<Keyed>(a.length + b.length)
  let i = 0
  let j = 0
  let n = 0
  while (i < a.length && j < b.length) {
    out[n++] = treeOrder(b[j], a[i]) < 0 ? b[j++] : a[i++]
    if ((n & (LOOK_EVERY - 1)) === 0 && turn.spent()) await turn.next()
  }
  while (i < a.length) out[n++] = a[i++]
  while (j < b.length) out[n++] = b[j++]
  return out
}

/** A directory's listing in the tree's order, sorted in runs so a long listing never takes a whole turn. */
async function inTreeOrder(entries: import('fs').Dirent[]): Promise<import('fs').Dirent[]> {
  const keyed = entries.map((entry): Keyed => ({ entry, dir: entry.isDirectory(), stem: entry.name.replace(/\.md$/i, '') }))
  let runs: Keyed[][] = []
  for (let at = 0; at < keyed.length; at += SORT_RUN) {
    if (turn.spent()) await turn.next()
    runs.push(keyed.slice(at, at + SORT_RUN).sort(treeOrder))
  }
  while (runs.length > 1) {
    const merged: Keyed[][] = []
    for (let i = 0; i < runs.length; i += 2) merged.push(i + 1 < runs.length ? await mergeRuns(runs[i], runs[i + 1]) : runs[i])
    runs = merged
  }
  return (runs[0] ?? []).map((k) => k.entry)
}

/**
 * Walk one directory: its listing and its mtime are read together, then every
 * child directory is walked concurrently. `dirs` collects the mtimes that
 * `isCurrent()` later re-checks.
 */
async function walk(dirPath: string, relBase: string, dirs: Map<string, number>): Promise<TreeNode[]> {
  let entries: import('fs').Dirent[]
  let mtimeMs: number
  try {
    const [list, stat] = await Promise.all([
      fsp.readdir(dirPath, { withFileTypes: true }),
      fsp.stat(dirPath),
    ])
    entries = list
    mtimeMs = stat.mtimeMs
  } catch (err: any) {
    if (err.code === 'ENOENT') return []
    throw err
  }
  dirs.set(dirPath, mtimeMs)

  // Asked first, so the turn's share counts from this listing's arrival, and one that arrives in a
  // turn other listings used up waits for the next.
  if (turn.spent()) await turn.next()
  const sorted = await inTreeOrder(entries)
  const nodes: Array<TreeNode | null> = new Array<TreeNode | null>(sorted.length).fill(null)
  // Child directories are walked concurrently; a walk that fails is thrown once all have ended, so
  // none is left to reject with nobody waiting while this loop gives up a turn.
  const folders: Promise<void>[] = []
  let failed: { error: unknown } | null = null
  for (let i = 0; i < sorted.length; i++) {
    if ((i & (LOOK_EVERY - 1)) === LOOK_EVERY - 1 && turn.spent()) await turn.next()
    const entry = sorted[i]
    if (entry.name.startsWith('.')) continue // skip hidden files
    if (entry.name.startsWith('~$')) continue // Office owner/lock temp files
    if (entry.name.endsWith('.lock')) continue // a writer's lock (withFileLock), in the one tree's memory folders
    const relPath = relBase ? `${relBase}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      folders.push(walk(path.join(dirPath, entry.name), relPath, dirs).then(
        (children) => { nodes[i] = { name: entry.name, path: relPath, type: 'folder', children } },
        (error: unknown) => { failed ??= { error } },
      ))
    } else if (entry.name.endsWith('.md')) {
      nodes[i] = { name: entry.name, path: relPath, type: 'file', kind: 'note' }
    } else if (isAttachmentFile(entry.name)) {
      // Attachments (images/pdf) — shown with their own icon; clicking previews.
      nodes[i] = { name: entry.name, path: relPath, type: 'file', kind: 'attachment' }
    }
  }
  await Promise.all(folders)
  if (failed) throw (failed as { error: unknown }).error
  return nodes.filter((n): n is TreeNode => n !== null)
}

function countNotes(nodes: TreeNode[]): number {
  let n = 0
  for (const node of nodes) {
    if (node.type === 'folder') n += countNotes(node.children ?? [])
    else if (node.kind !== 'attachment') n++
  }
  return n
}

/** Uncached parallel walk of an arbitrary directory (the raw scan, no snapshot). */
export async function scanTree(dirPath: string, relBase: string): Promise<TreeNode[]> {
  return walk(dirPath, relBase, new Map())
}

/**
 * True when no directory the snapshot saw has changed its listing since. One
 * parallel `stat` per directory; a vanished directory counts as changed, and so
 * does one changed within RACY_MS of the walk. A snapshot that saw no directory at
 * all (the vault root was missing) is never current: the root may exist now.
 */
async function isCurrent(snap: NotesTreeSnapshot): Promise<boolean> {
  if (snap.dirs.size === 0) return false
  const checks = await Promise.all([...snap.dirs].map(async ([dir, mtimeMs]) => {
    // Changed in the clock step the walk began in: a later change in that step keeps this mtime.
    if (mtimeMs > snap.startedAt - RACY_MS) return false
    try {
      return (await fsp.stat(dir)).mtimeMs === mtimeMs
    } catch {
      return false
    }
  }))
  return checks.every(Boolean)
}

function build(reason: string): Promise<NotesTreeSnapshot> {
  if (buildInFlight) return buildInFlight
  const startedAt = Date.now()
  buildInFlight = (async () => {
    const dirs = new Map<string, number>()
    const tree = await walk(notesRoot(), '', dirs)
    const snap: NotesTreeSnapshot = {
      tree,
      json: JSON.stringify({ tree }),
      dirs,
      builtAt: Date.now(),
      buildMs: Date.now() - startedAt,
      startedAt,
    }
    snapshot = snap
    if (announcedJson == null) announcedJson = snap.json
    // The boot warmup is logged at info (one line per start) so ops can see the
    // first click was served warm; the routine rebuilds stay at debug.
    const entry = { reason, dirs: dirs.size, notes: countNotes(tree), ms: snap.buildMs }
    if (reason === 'warmup') log.memory.info('notes-tree: warmed', entry)
    else log.memory.debug('notes-tree: built', entry)
    return snap
  })().finally(() => {
    buildInFlight = null
  })
  return buildInFlight
}

/**
 * The current vault tree. Served from the snapshot when every directory's mtime
 * still matches; rebuilt otherwise. Concurrent callers share one build and one
 * validation.
 */
export async function getNotesTree(): Promise<NotesTreeSnapshot> {
  if (buildInFlight) return buildInFlight
  const snap = snapshot
  if (!snap) return build('cold')
  if (!validateInFlight) {
    validateInFlight = (async () => {
      if (await isCurrent(snap) && snapshot === snap) return snap
      return build('stale')
    })().finally(() => {
      validateInFlight = null
    })
  }
  return validateInFlight
}

/** The snapshot as it stands, without touching the disk (null before the first build). */
export function peekNotesTree(): NotesTreeSnapshot | null {
  return snapshot
}

/**
 * After a vault file event: bring the snapshot up to date and say whether the
 * tree's SHAPE differs from what open pages were last told. The event type
 * cannot decide this: macOS FSEvents reports an in-place write as 'rename' too
 * (measured 2026-09-24: `fsp.writeFile` on an existing note → 'rename'), so a
 * watcher keyed on 'rename' announced a shape change on every save, and every
 * open Notes page refetched the tree and the 291 KB list and dropped its content
 * cache. Two cheap checks decide instead: the directory mtimes (a listing
 * changed) and then the serialized tree (something visible changed; a temp file
 * created and removed within the burst changes an mtime but not the tree).
 * Returns true once per real change.
 */
export async function refreshNotesTreeIfChanged(): Promise<boolean> {
  const snap = await getNotesTree()
  if (announcedJson == null || snap.json === announcedJson) {
    announcedJson = snap.json
    return false
  }
  announcedJson = snap.json
  return true
}

/**
 * Drop the snapshot after a change to the vault's shape (a note created, deleted
 * or moved, a folder made, an attachment saved) and re-warm it shortly after,
 * so a click that follows finds the tree ready. Bursts coalesce into one build.
 */
export function invalidateNotesTree(): void {
  snapshot = null
  if (rewarmTimer) clearTimeout(rewarmTimer)
  rewarmTimer = setTimeout(() => {
    rewarmTimer = null
    if (snapshot || buildInFlight) return
    void build('rewarm').catch((err) => {
      log.memory.debug('notes-tree: rewarm failed', { error: err instanceof Error ? err.message : String(err) })
    })
  }, REWARM_DEBOUNCE_MS)
  rewarmTimer.unref?.()
}

/**
 * Build the first snapshot `delayMs` after boot: late enough to stay out of the
 * startup burst, early enough that the first click on a note is served warm.
 * Returns a cancel function for shutdown.
 */
export function scheduleNotesTreeWarmup(delayMs: number = WARMUP_DELAY_MS): () => void {
  if (warmupTimer) clearTimeout(warmupTimer)
  const timer = setTimeout(() => {
    if (warmupTimer === timer) warmupTimer = null
    if (snapshot || buildInFlight) return
    void build('warmup').catch((err) => {
      log.memory.debug('notes-tree: warmup failed', { error: err instanceof Error ? err.message : String(err) })
    })
  }, delayMs)
  timer.unref?.()
  warmupTimer = timer
  return () => {
    clearTimeout(timer)
    if (warmupTimer === timer) warmupTimer = null
  }
}

/** Forget everything, including pending timers. Tests and server shutdown. */
export function resetNotesTreeCache(): void {
  snapshot = null
  announcedJson = null
  if (rewarmTimer) { clearTimeout(rewarmTimer); rewarmTimer = null }
  if (warmupTimer) { clearTimeout(warmupTimer); warmupTimer = null }
}
