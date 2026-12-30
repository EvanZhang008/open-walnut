/**
 * attachment-text.ts — extract searchable text from binary attachments
 * (PDF text layer / Vision OCR) into notes-index.sqlite's attachment_text.
 *
 * Design constraints (same bar as the drift scan):
 * - ALL heavy work happens in a spawned, niced CHILD process (swift helper
 *   using PDFKit + Vision) — the server event loop only awaits.
 * - Strictly serial: one extraction at a time, queued.
 * - Content-hash keyed: a file is never re-extracted unless its bytes change;
 *   failed extractions are recorded and not retried for the same bytes.
 * - Compiling, signing and caching the swift helper belong to
 *   src/core/helper-build.ts (system frameworks only, no third-party deps). No
 *   swiftc on the box and the feature quietly degrades to 'unavailable'.
 */
import { spawn } from '../lib/spawn-off-thread.js'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { noteAbs, noteRelOf, notesRoot } from './notes/note-paths.js'
import { ensureHelper, type HelperSpec } from './helper-build.js'
import { log } from '../logging/index.js'
import {
  getAttachmentMeta,
  setAttachmentStat,
  upsertAttachmentText,
  deleteAttachmentText,
  listAttachmentMeta,
  scanUntilRead,
  notesIndexWritable,
} from './notes-index.js'
import { isFollower } from './server-role.js'

const EXTRACTABLE = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.heic', '.tiff', '.gif'])
/** Attachments larger than this are skipped (huge scans stall the queue). */
const MAX_BYTES = 50 * 1024 * 1024
const EXTRACT_TIMEOUT_MS = 60_000
const HELPER_VERSION = 'v1'

export function isExtractableAttachment(relPath: string): boolean {
  if (relPath.split('/').some((p) => p.startsWith('.'))) return false
  return EXTRACTABLE.has(path.extname(relPath).toLowerCase())
}

// ── Lazy helper compilation ──────────────────────────────────────────────────

/** No infoPlist and no identifier-stability worry from TCC: PDFKit and Vision
 *  need no permission at all. The identifier is still pinned and version-free so
 *  every helper signs the same way (see src/core/helper-build.ts). */
const HELPER_SPEC: HelperSpec = {
  name: 'walnut-extract',
  version: HELPER_VERSION,
  identifier: 'dev.openwalnut.extract',
}

// ── Extraction (out-of-process, serial) ──────────────────────────────────────

function runExtractor(bin: string, absPath: string): Promise<{ ok: boolean; text: string }> {
  return new Promise((resolve) => {
    const child = spawn('nice', ['-n', '15', bin, absPath], {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const chunks: Buffer[] = []
    const timer = setTimeout(() => { child.kill('SIGKILL') }, EXTRACT_TIMEOUT_MS)
    child.stdout.on('data', (d: Buffer) => chunks.push(d))
    child.on('error', () => { clearTimeout(timer); resolve({ ok: false, text: '' }) })
    child.on('close', (code) => {
      clearTimeout(timer)
      const text = Buffer.concat(chunks).toString('utf-8').trim()
      resolve({ ok: code === 0, text })
    })
  })
}

/** Serial work queue — extraction is CPU-heavy in the child; never parallel. */
let queueTail: Promise<void> = Promise.resolve()
const queuedPaths = new Set<string>()

/**
 * Queue one attachment for extraction. Coalesces duplicates; resolves when
 * THIS path's extraction (or skip) completes.
 */
export function scheduleAttachmentExtract(relPath: string): Promise<void> {
  const norm = relPath.replace(/\\/g, '/')
  if (!isExtractableAttachment(norm)) return Promise.resolve()
  if (queuedPaths.has(norm)) return Promise.resolve()
  queuedPaths.add(norm)
  const run = queueTail.then(async () => {
    queuedPaths.delete(norm)
    try {
      await extractOne(norm)
    } catch (err) {
      log.memory.debug('attachment-text: extract failed', {
        path: norm,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  })
  queueTail = run
  return run
}

/**
 * The file's content hash, read in 1 MB pieces: the extractor reads the file itself, so the
 * server never needs it whole (a 50 MB scan read whole stayed as external memory until a
 * collection, and the boot backfill read hundreds of them back to back).
 */
async function hashFile(abs: string): Promise<string> {
  const h = createHash('sha256')
  for await (const chunk of fs.createReadStream(abs, { highWaterMark: 1 << 20 })) h.update(chunk as Buffer)
  return h.digest('hex').slice(0, 12)
}

/** The extraction queue has run everything scheduled so far (tests). */
export function attachmentQueueIdle(): Promise<void> {
  return queueTail
}

async function extractOne(relPath: string): Promise<void> {
  const abs = noteAbs(relPath)
  let stat: fs.Stats
  try {
    stat = await fsp.stat(abs)
  } catch {
    await notesIndexWritable()
    deleteAttachmentText(relPath) // gone → drop its text
    return
  }
  if (stat.size > MAX_BYTES) return

  const hash = await hashFile(abs)
  const existing = getAttachmentMeta(relPath)
  const mtime = stat.mtime.toISOString()
  // Same bytes → done ('ok'/'empty') or known-bad input ('failed'). 'unavailable'
  // means the EXTRACTOR was missing, not that the file is bad — retry those, so
  // rows written before the helper compiled (or on a machine without swiftc)
  // heal once it exists.
  if (existing && existing.content_hash === hash && existing.status !== 'unavailable') {
    // The row takes the file's stat, so the next backfill skips it on stat alone. Without this a
    // file touched with the same bytes (its mtime moved) was hashed again on every boot: 866 of
    // 3,659 files, 722 MB read on each of about 50 restarts a day (2026-12-03).
    if (existing.mtime !== mtime || existing.size !== stat.size) {
      await notesIndexWritable()
      setAttachmentStat(relPath, mtime, stat.size)
    }
    return
  }

  const bin = await ensureHelper(HELPER_SPEC, 'walnut-extract.swift')
  if (!bin) {
    await notesIndexWritable()
    upsertAttachmentText({
      path: relPath, content_hash: hash, text: '', method: 'none',
      status: 'unavailable', mtime, size: stat.size,
    })
    return
  }
  const started = Date.now()
  const { ok, text } = await runExtractor(bin, abs)
  const method = path.extname(relPath).toLowerCase() === '.pdf' ? 'pdf' : 'ocr'
  await notesIndexWritable()
  upsertAttachmentText({
    path: relPath,
    content_hash: hash,
    text: ok ? text.slice(0, 500_000) : '',
    method,
    status: ok ? (text ? 'ok' : 'empty') : 'failed',
    mtime,
    size: stat.size,
  })
  log.memory.debug('attachment-text: extracted', {
    path: relPath, ok, chars: text.length, ms: Date.now() - started,
  })
}

// ── Backfill (deferred, serial, resumable) ───────────────────────────────────

let backfillStarted = false

/** Recursively collect extractable attachment relpaths in the vault. */
async function collectAttachmentPaths(): Promise<string[]> {
  const out: string[] = []
  async function walk(dir: string): Promise<void> {
    let entries: fs.Dirent[]
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch { return }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) await walk(full)
      else {
        const rel = noteRelOf(full)
        if (isExtractableAttachment(rel)) out.push(rel)
      }
    }
  }
  await walk(notesRoot())
  return out
}

/**
 * Backfill every attachment that has no up-to-date extraction. Runs through the
 * same serial queue (one niced child at a time), so however large the backlog,
 * server impact stays "one background child process". Content-hash skip makes
 * it resumable/idempotent — restarting mid-backfill costs only stats+hashes.
 */
export async function backfillAttachments(): Promise<{ queued: number; total: number; skipped?: true }> {
  const all = await collectAttachmentPaths()
  const meta = await listAttachmentMeta()
  // Not read this round (notes-index.ts scanOffLoop, said there): nothing is queued or deleted for
  // an answer it did not get, and backfillAttachmentsUntilRead tries again.
  if (!meta) return { queued: 0, total: all.length, skipped: true }
  const known = new Map(meta.map((r) => [r.path, r]))
  let queued = 0
  for (const rel of all) {
    const row = known.get(rel)
    // Unchanged stat → skip, UNLESS the row is 'unavailable' (extractor was
    // missing when it was written — retry now that it may exist).
    if (row && row.status !== 'unavailable') {
      try {
        const stat = await fsp.stat(noteAbs(rel))
        if (stat.mtime.toISOString() === row.mtime && stat.size === row.size) continue
      } catch { continue }
    }
    void scheduleAttachmentExtract(rel)
    queued++
  }
  // Deletions: extracted rows whose file vanished.
  const onDisk = new Set(all)
  for (const rel of known.keys()) {
    if (onDisk.has(rel)) continue
    await notesIndexWritable()
    deleteAttachmentText(rel)
  }
  if (queued > 0) {
    log.memory.info('attachment-text: backfill queued', { queued, total: all.length })
  }
  return { queued, total: all.length }
}

/** The backfill, run again a few minutes later while its list could not be read (notes-index.ts scanUntilRead). */
export function backfillAttachmentsUntilRead(): Promise<{ queued: number; total: number; skipped?: true }> {
  return scanUntilRead('the attachment backfill', backfillAttachments)
}

/** Kick the backfill once per process, deferred off the boot path. */
export function startAttachmentBackfill(delayMs = 60_000): void {
  if (backfillStarted || isFollower() || process.platform !== 'darwin') return
  backfillStarted = true
  const timer = setTimeout(() => {
    void backfillAttachmentsUntilRead().catch((err) => {
      log.memory.warn('attachment-text: backfill failed', {
        error: err instanceof Error ? err.message : String(err),
      })
    })
  }, delayMs)
  timer.unref?.()
}
