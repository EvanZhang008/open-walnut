/**
 * After a lock, the note's old text leaves the search databases too (docs/reference/locked-notes.md,
 * "What is on disk"). Re-indexing a locked note replaces its rows with the stub, but SQLite keeps
 * what it replaced: in free pages, in the unused part of pages still in use, in deleted full-text
 * entries until their segments merge, and in the write-ahead log until it is reset. An agent that reads
 * the files directly (`strings` over a database) could find it there. So once both indexes hold the
 * stub, each database:
 *
 *   1. merges its full-text segments (FTS5 'merge', all levels), which drops the deleted entries;
 *   2. is written anew in its own file and its log emptied, on a worker (lib/sqlite-vacuum.ts).
 *
 * Until 2026-12-30 step 2 zeroed the free pages in place, which left old words in the unused part of
 * used pages in 4 of 12 random databases. A file an older build wiped so is written anew once, at the first
 * start of a home where a note was ever locked (WIPED_BY).
 *
 * The merge is synchronous on the loop, so every step is small (about 64 pages of work), waits on no
 * other connection (busy_timeout 0 for that one call: a busy database answers at once and the step is
 * tried again after a real pause), and pauses between steps. While a file is written anew no write goes
 * into it (about 20 s per 800 MB): a note's row waits (notes-index.ts notesIndexWritable), a search
 * document is taken again when it ends (hybrid-search lateIndexBuild); searches read on. A lock, a rare
 * step, pays that once: wipes asked for while one waits run as one. A wipe that did not finish (a
 * restart, a full disk, a database busy the whole time) leaves a mark in the data folder; it is tried
 * again half an hour later, and at the next start. A hidden note pays none of this: its file is plain on
 * disk by design, so only its index rows go back to the stub (no wipe).
 *
 * Both databases also open with `secure_delete = FAST` (notes-index.ts, hybrid-search db.ts), which
 * zeroes what a later delete frees inside a page at no extra I/O.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Database as DatabaseType } from '../../lib/sqlite.js'
import { vacuumOffThread } from '../../lib/sqlite-vacuum.js'
import { WALNUT_HOME } from '../../constants.js'
import { noteDiskWrite } from '../observability/disk-writes.js'
import { isFollower } from '../server-role.js'
import { noteAbs } from './note-paths.js'
import { log } from '../../logging/index.js'

/** Pages of FTS5 merge work per step. */
const MERGE_PAGES = 64
const MAX_STEPS = 200_000
/** The real pause between two steps, so other work runs between them. */
const STEP_PAUSE_MS = 10
/** A step a busy database refused is tried again this often, this many times. */
const BUSY_PAUSE_MS = 500
const BUSY_TRIES = 240
/** The table the zeroing before 2026-12-30 filled; one a crash left behind goes. */
const OLD_WIPE_TABLE = 'walnut_wipe_free_pages'
/** From a wipe that did not finish to the next try. */
const RETRY_MS = 30 * 60_000
/** Each database's record that it was written anew since an older build last wiped it in place. */
const WIPED_BY_KEY = 'locked_note_wipe'
const WIPED_BY = 'vacuum'

const pause = (ms = 0) => new Promise<void>((resolve) => { const t = setTimeout(resolve, ms); t.unref?.() })

function totalChanges(db: DatabaseType): number {
  return (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n
}

const isBusy = (err: unknown) => /SQLITE_BUSY|SQLITE_LOCKED|database is locked/i.test(String((err as { code?: unknown })?.code ?? '') + String((err as Error)?.message ?? ''))

/**
 * Run one synchronous step without waiting on another connection inside SQLite (that wait would
 * hold the event loop): busy_timeout is 0 for this call only (nothing else runs on this thread
 * meanwhile), and a busy answer is tried again after a real pause. Undefined when it stayed busy.
 */
async function step<T>(db: DatabaseType, work: () => T): Promise<T | undefined> {
  for (let i = 0; i < BUSY_TRIES && db.open; i++) {
    const was = Number(db.pragma('busy_timeout', { simple: true }))
    db.pragma('busy_timeout = 0')
    try {
      return work()
    } catch (err) {
      if (!isBusy(err)) throw err
    } finally {
      if (db.open) db.pragma(`busy_timeout = ${was}`)
    }
    await pause(BUSY_PAUSE_MS)
  }
  return undefined
}

/** Step 1 on one open database; `fts` names its FTS5 tables. True when every deleted entry is merged away. */
export async function mergeDeletedText(db: DatabaseType, fts: readonly string[]): Promise<boolean> {
  for (const table of fts) {
    if (!db.open) return false
    const merge = db.prepare(`INSERT INTO ${table}(${table}, rank) VALUES('merge', ?)`)
    // A step that changes fewer than two rows did no merge work: the table is one segment now.
    let whole = false
    for (let i = 0; i < MAX_STEPS && !whole; i++) {
      if (!db.open) return false
      const moved = await step(db, () => { const before = totalChanges(db); merge.run(-MERGE_PAGES); return totalChanges(db) - before })
      if (moved === undefined) return false
      whole = moved < 2
      if (!whole) await pause(STEP_PAUSE_MS)
    }
    if (!whole) return false
  }
  return db.open && (await step(db, () => { db.exec(`DROP TABLE IF EXISTS ${OLD_WIPE_TABLE}`); return true })) === true
}

/** The two files a note's text was in. */
type IndexFile = 'notes index' | 'search index'
const BOTH: readonly IndexFile[] = ['notes index', 'search index']
/** What the wipe asked for has still to write anew. */
const left = new Set<IndexFile>()

interface OpenIndex {
  db: DatabaseType
  fts: readonly string[]
  rewrite: () => Promise<boolean | null>
  /** Whether this file was written anew since an older build last wiped it in place. */
  recorded: () => boolean
  record: () => Promise<void> | void
}

/** The index of `file`, open; null when this server has none, 'closed' when its file is there and not in use. */
async function indexOf(file: IndexFile): Promise<OpenIndex | null | 'closed'> {
  if (file === 'notes index') {
    const index = await import('../notes-index.js')
    const db = index.getNotesIndexDb()
    if (!db) return fs.existsSync(index.NOTES_INDEX_PATH) ? 'closed' : null
    return {
      db, fts: ['notes_fts', 'attachment_fts'], rewrite: () => index.rewriteNotesIndex(),
      recorded: () => index.getIndexMeta(WIPED_BY_KEY) === WIPED_BY,
      record: async () => { await index.notesIndexWritable(); index.setIndexMeta(WIPED_BY_KEY, WIPED_BY) },
    }
  }
  const search = await import('../search/wiring.js')
  // Off on this server: the file of a server that had it on keeps what it holds until it is on again.
  if (!search.isSearchV2Enabled()) return !isFollower() && fs.existsSync(search.searchV2IndexPath()) ? 'closed' : null
  const s = search.getSearchV2Index()
  return {
    db: s.db, fts: ['doc_fts'],
    rewrite: async () => { await s.lateIndexBuild(); return vacuumOffThread(search.searchV2IndexPath(), noteDiskWrite) },
    recorded: () => s.readHostMeta(WIPED_BY_KEY) === WIPED_BY,
    record: () => s.writeHostMeta(WIPED_BY_KEY, WIPED_BY),
  }
}

/** One file of `left`: it holds none of the text its rows let go of, or it stays in `left`. False when a later try may do it. */
async function wipeOne(file: IndexFile): Promise<boolean> {
  const started = Date.now()
  let why: string
  let closed = false
  // Off the list before the work: a lock that comes meanwhile puts it back, for a rewrite of its own.
  left.delete(file)
  try {
    const at = await indexOf(file)
    if (at === 'closed') {
      closed = true
      why = 'not in use on this server; written anew at the first start that uses it'
    } else {
      if (at && !(await mergeDeletedText(at.db, at.fts) && await at.rewrite() === true)) throw new Error('its readers or writers held it all along')
      if (at) { await at.record(); log.memory.info(`locked note: ${file} written anew`, { ms: Date.now() - started }) }
      return true
    }
  } catch (err) { why = err instanceof Error ? err.message : String(err) }
  left.add(file)
  log.memory.warn(`locked note: ${file} still holds old text`, { ms: Date.now() - started, error: why })
  return closed
}

/**
 * The data folder's mark of a wipe asked for and not finished: the next start runs it. It names the
 * notes whose stubs are not in both indexes yet, a path a line after the time (none in an older mark).
 */
export const wipePendingPath = () => path.join(WALNUT_HOME, 'locked-notes-wipe-pending')
function markPending(): void {
  try {
    fs.writeFileSync(wipePendingPath(), [new Date().toISOString(), ...waiting.keys(), ''].join('\n'), { mode: 0o600 })
  } catch { /* a mark that cannot be written: this run still wipes */ }
}
function readPending(): string[] | null {
  try {
    return fs.readFileSync(wipePendingPath(), 'utf8').split('\n').slice(1).filter(Boolean)
  } catch { return null }
}

/** Notes whose index rows go back to the stub before the next wipe. One that could not stays for the next try. */
const waiting = new Map<string, { file: string }>()
let asked = false
let running: Promise<void> | null = null

/** True when every waiting note's row is its stub in both indexes. */
async function stubsIn(): Promise<boolean> {
  const { reconcileNoteNow } = await import('../notes-indexer.js')
  const search = await import('../search/wiring.js')
  let all = true
  for (const [relPath, note] of [...waiting]) {
    try {
      await reconcileNoteNow(relPath)
      await search.upsertSearchV2File('note', note.file)
      // Asked for again meanwhile: it stays for the round that follows.
      if (waiting.get(relPath) === note) waiting.delete(relPath)
    } catch (err) {
      all = false
      log.memory.warn('locked note: its row could not take the stub; tried again later', { note: relPath, error: err instanceof Error ? err.message : String(err) })
    }
  }
  return all
}

async function runAll(): Promise<void> {
  while (asked) {
    asked = false
    // A file is written anew only once no row holds the text: written before, it would be clean of nothing.
    let settled = await stubsIn()
    for (const file of settled ? BOTH : []) {
      if (left.has(file) && !asked) settled = await wipeOne(file) && settled
    }
    if (asked) continue // a lock meanwhile: the round starts over, and the mark stays
    if (!settled) retryLater()
    else if (left.size === 0) fs.rmSync(wipePendingPath(), { force: true })
  }
}

let retry: ReturnType<typeof setTimeout> | null = null
/** What is left stays in memory and in the mark; the next try is half an hour away (a start tries sooner). */
function retryLater(): void {
  if (retry) return
  retry = setTimeout(() => { retry = null; void kick() }, RETRY_MS)
  retry.unref?.()
}

function kick(): Promise<void> {
  asked = true
  running ??= runAll()
    .catch((err) => { log.memory.warn('locked note: wiping the old text from the indexes failed', { error: err instanceof Error ? err.message : String(err) }); retryLater() })
    .finally(() => {
      running = null
      // Asked in the moment between the round's end and here.
      if (asked) void kick()
    })
  return running
}

/**
 * Bring both indexes to the stub of `relPath`, then (`wipe`, after a lock) wipe what they freed.
 * Asks that come while one runs join the next round, so many locks wipe once. A failure is logged,
 * never thrown (the lock itself is done).
 */
export function wipeLockedNoteResidue(relPath: string, absPath: string, opts: { wipe?: boolean } = {}): Promise<void> {
  waiting.set(relPath, { file: absPath })
  if (opts.wipe !== false) {
    for (const file of BOTH) left.add(file)
    markPending()
  }
  return kick()
}

/**
 * At start: a wipe that did not finish before (a restart, a database busy all along) runs again, after
 * a while; and so does one an older build finished in place, once for each file (WIPED_BY), when a note
 * was ever locked here (the first lock writes the key's backup).
 */
export function resumePendingWipe(delayMs = 120_000): void {
  const t = setTimeout(() => { void resume().catch((err) => log.memory.warn('locked note: the wipe left over could not be looked for', { error: err instanceof Error ? err.message : String(err) })) }, delayMs)
  t.unref?.()
}

async function resume(): Promise<void> {
  const pending = readPending()
  if (pending) {
    for (const relPath of pending) if (!waiting.has(relPath)) waiting.set(relPath, { file: noteAbs(relPath) })
    for (const file of BOTH) left.add(file)
  } else {
    const { keyBackupPath } = await import('../vault/locked-notes-key-backup.js')
    if (!fs.existsSync(keyBackupPath())) return
    for (const file of BOTH) {
      const at = await indexOf(file)
      if (at && at !== 'closed' && !at.recorded()) left.add(file)
    }
    if (!left.size) return
    markPending()
  }
  await kick()
}

/** Tests: wait for the wipes started so far. */
export async function settleLockedNoteResidue(): Promise<void> {
  while (running) await running
}
