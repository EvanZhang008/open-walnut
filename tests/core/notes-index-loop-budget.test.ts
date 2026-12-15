/**
 * No synchronous SQLite call on the notes index (src/core/notes-index.ts) holds the server's loop
 * thread past the loop budget (src/core/sqlite-loop-budget.ts), through the start's work and the
 * notes routes that read its whole tables, on a vault of a real size, but the one-row deletes
 * BASELINE names.
 *
 * Why (the Mac, 2026-12-12 and after): about a minute after each start the attachment backfill's
 * list (`SELECT path, mtime, size, status FROM attachment_text`) held the loop 143 to 261 ms, and
 * the note list 60 to 94 ms. Status, mtime and size sit after each row's extracted text, so reading
 * them walks all of it: on this vault that one statement read 60 MB on the loop (133 ms of CPU,
 * 65 MB from storage with the file cold). A search's LIKE legs read 40 MB of notes and 60 MB of
 * attachment text, and with the file cold every whole-table read, the covered ones too (the drift
 * scan's list, the start's note count), fetched hundreds of KB from storage.
 *
 * The vault: 9,500 notes holding 34 MB of text (the Mac's index held 33 MB for 9.5k notes,
 * notes-index.ts), and 1,500 attachments whose extracted texts hold 60 MB (the attachments of
 * tests/core/loop-sqlite-budget.test.ts, each capped as the extractor caps it), every file on disk
 * as the index knows it, but for a few notes and attachments whose files went while the server was
 * down (long ones: the delete of one reads all its text, so its cost hangs on no page a cold file
 * happens to hold). The start runs through its real entry (ensureIndexBootstrap, then the drift scan
 * its timer runs) and the attachment backfill (its timer runs on macOS only), each step with the file
 * out of the OS cache. Then the routes that read the whole tables, each first with the file cold and
 * then warm: searches (a word no note holds, common words, a folder, CJK, a typo), the [[ list, the
 * mention picker's recent notes, the index status, a folder delete and the index update it starts,
 * and (warm) the divergent-id merge, which reads every note's body: its loop turns are held too.
 * Every call on the index's file is judged on the three test clocks (CPU, bytes read, bytes from
 * storage) whatever its caller (loopDriver's seenByFile), and counted, so a phase that judged no
 * call fails; calls on other files are reported only.
 *
 * Linux only: the clocks read /proc/thread-self/io, and the file is dropped from the OS cache with
 * posix_fadvise (tests/helpers/real-size-home.ts).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import express from 'express'
import fs from 'node:fs'
import path from 'node:path'
import request from 'supertest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-notes-index-loop-budget'))

import { _resetBlockingCallsForTesting, installBlockingCallTiming } from '../../src/core/blocking-calls.js'
import { _countLoopSqliteCallsForTesting, _loopSqliteCountedForTesting, _setLoopSqliteBudgetForTesting, _setLoopSqliteStorageClockForTesting } from '../../src/core/sqlite-loop-budget.js'
import { setWalCheckpointsOffLoop } from '../../src/lib/sqlite.js'
import { callsOnFile, capOf, longestLoopHold, loopDriver, loopVerdict, sameDbFile, type LoopBaseline } from '../helpers/loop-sqlite-verdict.js'
import { log } from '../../src/logging/index.js'
import { evictFromOsCache, rng, size, text } from '../helpers/real-size-home.js'
import type { NoteWrite } from '../../src/core/notes-index.js'

/**
 * Calls on the index's file still over the budget, each a delete of one row: its text read for the
 * full-text index's delete, and that index's pages, from a cold file. DO NOT raise a number or a cap,
 * or add a caller.
 */
const BASELINE: LoopBaseline = {
  // Each cap: the entry's heaviest call when the cap was set (2026-12-14), bytes read x2 and CPU
  // max(x3, 50 ms) (capOf); bytes from storage are reported, not capped. Every delete may reach half
  // the budget: the vanished files' rows (long texts, so their cost is the same on every run) and the
  // folder deletes' rows, with the file cold and warm.
  'deleteNoteByPath notes-index.ts': [3 + 2 * 5, 'one note\'s delete in its transaction (the drift scan\'s for a file gone, the index update after a folder delete): its body read for the full-text index\'s delete, and that index\'s pages', capOf({ cpuMs: 13, readKb: 655 })],
  'deleteAttachmentText notes-index.ts': [3 + 2 * 20, 'one attachment row\'s delete (the backfill\'s for a file gone, a folder delete\'s): its text read for the full-text index\'s delete, and that index\'s pages', capOf({ cpuMs: 8, readKb: 844 })],
}

/**
 * The merge route's loop CPU at once, at most (one turn of the loop): its read of the notes that may
 * be divergent copies runs on a worker (notes-index.ts DIVERGENT_COPY_CANDIDATES_SQL). Taking every
 * note's body on the loop held it 212 to 285 ms here (2026-12-14). As the task store's boot load is
 * held (tests/core/task-store-boot-load-budget.test.ts BOOT_LOAD_CPU_HOLD_MS).
 */
const MERGE_CPU_HOLD_MS = 40

const NOTES = 9_500
const ATTACHMENTS = 1_500
/** Notes and attachments the index still names whose files went while the server was down: the drift scan and the backfill delete their rows. */
const VANISHED_NOTES = 3
const VANISHED_ATTACHMENTS = 3
/** Their texts: long ones (a long note, a long PDF's text layer). */
const VANISHED_CHARS = 400_000
/** Folders the delete route removes, one with the file cold and one warm: notes and attachments under each. */
const DOOMED = { cold: 'Archive/scans', warm: 'Archive/receipts' }
const DOOMED_NOTES = 5
const DOOMED_ATTACHMENTS = 20
/** Test data: two CJK words, in the bodies of every 50th note. */
const CJK = '\u540c\u4e8b \u90ae\u4ef6'

const driver = loopDriver(/notes-index-loop-budget\.test/)
const { drive } = driver
let indexFile = ''
let bodyChars = 0
let attachmentChars = 0
const cjkNotes = new Set<string>()

beforeAll(async () => {
  if (process.platform !== 'linux') return
  const ni = await import('../../src/core/notes-index.js')
  const { notesRoot } = await import('../../src/core/notes/note-paths.js')
  const root = notesRoot()
  indexFile = ni.NOTES_INDEX_PATH
  ni.getNotesIndexDb()
  const r = rng(11)
  const tagNames = ['plan', 'review', 'host', 'project', 'health', 'travel', 'reading', 'build']
  const writes: NoteWrite[] = []
  const put = (rel: string, title: string, body: string, i: number, onDisk = true) => {
    const abs = path.join(root, rel)
    const frontmatter = `id: n${i}\ncreated: 2026-01-01`
    let modified = '2026-01-01T00:00:00.000Z'
    let bytes = body.length
    if (onDisk) {
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.writeFileSync(abs, `---\n${frontmatter}\n---\n# ${title}\n\n${body}`)
      const stat = fs.statSync(abs)
      modified = stat.mtime.toISOString()
      bytes = stat.size
    }
    const tags = Array.from({ length: Math.floor(r() * 3) }, () => ({ tag: tagNames[Math.floor(r() * tagNames.length)]! }))
    const links = i > 10 && r() < 0.5 ? [{ dstId: `n${Math.floor(r() * i)}`, dstName: `Note ${Math.floor(r() * i)}`, status: 'resolved' as const, context: text(r, 80) }] : []
    writes.push({
      note: { id: `n${i}`, path: rel, title, content_hash: `h${i}`, body, frontmatter, created: '2026-01-01', modified, size: bytes, headings: r() < 0.3 ? 'Plan\nPlan > Review' : '' },
      links, tags: [...new Map(tags.map((t) => [t.tag, t])).values()],
    })
    bodyChars += body.length
  }
  for (let i = 0; i < NOTES; i++) {
    const rel = `Areas/f${i % 40}/sub${i % 7}/note-${i}.md`
    const cjk = i % 50 === 0
    if (cjk) cjkNotes.add(rel)
    put(rel, `Note ${i} ${text(r, 24).trim()}`, `${cjk ? `${CJK} ` : ''}${text(r, size(r, 1_800))}`, i)
  }
  let n = NOTES
  for (const folder of Object.values(DOOMED)) for (let i = 0; i < DOOMED_NOTES; i++) put(`${folder}/note-${i}.md`, `Kept ${i}`, text(r, 2_000), n++)
  for (let i = 0; i < VANISHED_NOTES; i++) put(`Areas/gone/note-${i}.md`, `Gone ${i}`, text(r, VANISHED_CHARS), n++, false)
  // In batches, a turn of the loop between two: one transaction of the whole vault holds the
  // worker's loop past the runner's patience (tests/setup: the file time budget).
  const turn = () => new Promise((resolve) => setImmediate(resolve))
  for (let at = 0; at < writes.length; at += 500) {
    ni.upsertNotes(writes.slice(at, at + 500))
    await turn()
  }
  const d = ni.getNotesIndexDb()!
  const attachmentWrites: Array<() => void> = []
  const attach = (rel: string, i: number, chars: number, onDisk = true) => {
    const abs = path.join(root, rel)
    let mtime = '2026-01-01T00:00:00.000Z'
    let bytes = 1_000 + i
    if (onDisk) {
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.writeFileSync(abs, Buffer.alloc(bytes, 7))
      const stat = fs.statSync(abs)
      mtime = stat.mtime.toISOString()
      bytes = stat.size
    }
    const t = text(r, chars)
    attachmentChars += t.length
    ni.upsertAttachmentText({ path: rel, content_hash: `a${i}`, text: t, method: 'pdf', status: 'ok', mtime, size: bytes })
  }
  // The extractor keeps at most 500,000 characters of a file's text (attachment-text.ts).
  const chars = () => Math.min(500_000, size(r, 20_000))
  const kept = ATTACHMENTS - 2 * DOOMED_ATTACHMENTS - VANISHED_ATTACHMENTS
  for (let i = 0; i < kept; i++) attachmentWrites.push(() => attach(`Areas/f${i % 40}/files/doc-${i}.pdf`, i, chars()))
  let k = 10_000
  for (const folder of Object.values(DOOMED)) for (let i = 0; i < DOOMED_ATTACHMENTS; i++) { const at = k++; attachmentWrites.push(() => attach(`${folder}/scan-${at}.png`, at, chars())) }
  for (let i = 0; i < VANISHED_ATTACHMENTS; i++) attachmentWrites.push(() => attach(`Areas/gone/old-${i}.pdf`, 20_000 + i, VANISHED_CHARS, false))
  for (let at = 0; at < attachmentWrites.length; at += 100) {
    d.transaction(() => { for (const write of attachmentWrites.slice(at, at + 100)) write() })()
    await turn()
  }
  // The vault has its covering indexes (made at the open of the empty file, as a vault of any age has
  // them): the lists read them, and the mention picker's newest notes are a dozen index entries, not the table.
  expect((d.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'notes'`).all() as Array<{ name: string }>).map((r) => r.name))
    .toEqual(expect.arrayContaining(['idx_notes_sync', 'idx_notes_list', 'idx_notes_recent']))
  ni.closeNotesIndexDb()
  // As the server runs (src/core/sqlite-wal-checkpoint.ts): a commit never copies the WAL into the
  // file on this thread, so a call is judged by its own pages, never by a checkpoint it crossed.
  setWalCheckpointsOffLoop(true)
}, 600_000)

afterAll(async () => {
  const { settleIndexBootstrap } = await import('../../src/web/routes/notes-v2.js')
  await settleIndexBootstrap()
  _resetBlockingCallsForTesting()
  _setLoopSqliteStorageClockForTesting(null)
  setWalCheckpointsOffLoop(false)
}, 60_000)

/**
 * Run `fn` with the drift scan's start timer (notes-indexer.ts DRIFT_SCAN_DELAY_MS) taken from the
 * clock: its callbacks come back, for the drive to run them when it is its step.
 */
async function takingDriftTimer(delayMs: number, fn: () => Promise<void>): Promise<Array<() => void>> {
  const real = globalThis.setTimeout
  const taken: Array<() => void> = []
  globalThis.setTimeout = ((cb: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms === delayMs) {
      taken.push(cb)
      return real(() => {}, 0)
    }
    return real(cb, ms, ...rest)
  }) as typeof setTimeout
  try {
    await fn()
  } finally {
    globalThis.setTimeout = real
  }
  return taken
}

describe.skipIf(process.platform !== 'linux')('the notes index on the loop, on a vault of a real size', () => {
  // Run once, whatever --retry the run was given (main's CI runs the slow tier with --retry=2): a call over the budget one run in three is over it.
  it('no synchronous SQLite call on the index over the loop budget, through a start and the notes routes, but the one-row deletes BASELINE names', { timeout: 300_000, retry: 0 }, async () => {
    expect(bodyChars).toBeGreaterThan(30_000_000)
    expect(attachmentChars).toBeGreaterThan(50_000_000)
    const ni = await import('../../src/core/notes-index.js')
    const indexer = await import('../../src/core/notes-indexer.js')
    const attachments = await import('../../src/core/attachment-text.js')
    const routes = await import('../../src/web/routes/notes-v2.js')
    const mentions = await import('../../src/core/mention-sources/run.js')
    const app = express()
    app.use('/api/notes-v2', routes.notesV2Router)
    installBlockingCallTiming()
    _setLoopSqliteBudgetForTesting({ testClocks: true })
    const cold = async () => {
      expect(await evictFromOsCache([indexFile, `${indexFile}-wal`]), 'the OS cache could not be emptied on this filesystem (tmpfs?)').toBe(true)
      _setLoopSqliteStorageClockForTesting()
    }
    /** The calls a phase judged on the index's file: one that judged none proves nothing. */
    const judged: Record<string, ReturnType<typeof _loopSqliteCountedForTesting>> = {}
    const phase = async (name: string, run: () => Promise<void>) => {
      _countLoopSqliteCallsForTesting(indexFile)
      await run()
      judged[name] = _loopSqliteCountedForTesting()
      _countLoopSqliteCallsForTesting(null)
    }

    // The start, each step with the file as a start finds it: out of the OS cache.
    await phase('start', async () => {
      await cold()
      const drift = await drive('start: the bootstrap', () => takingDriftTimer(indexer.DRIFT_SCAN_DELAY_MS, async () => {
        routes.ensureIndexBootstrap()
        await routes._indexBootstrapWorkForTesting()
      }))
      expect(drift, 'the drift scan\'s timer the start arms').toHaveLength(1)
      await cold()
      const reconciled = vi.spyOn(log.memory, 'info')
      await drive('start: the drift scan', async () => {
        drift[0]!()
        await indexer.notesIndexerIdle()
      })
      // The vanished notes deleted, and no note reconciled as changed (every file is as indexed).
      expect(reconciled.mock.calls.filter((c) => String(c[0]).includes('drift scan reconciled offline changes')).map((c) => [(c[1] as { changed: number }).changed, (c[1] as { deleted: number }).deleted])).toEqual([[0, VANISHED_NOTES]])
      reconciled.mockRestore()
      await cold()
      expect(await drive('start: the attachment backfill', () => attachments.backfillAttachments())).toEqual({ queued: 0, total: ATTACHMENTS - VANISHED_ATTACHMENTS })
      _setLoopSqliteStorageClockForTesting(null)
    })
    // The drift scan and the backfill deleted the rows whose files went, and nothing else.
    for (let i = 0; i < VANISHED_NOTES; i++) expect(ni.getNoteIdByPath(`Areas/gone/note-${i}.md`)).toBeUndefined()
    expect(ni.getNoteIdByPath('Areas/f3/sub3/note-3.md')).toBe('n3')
    expect(await ni.listAttachmentMeta()).toHaveLength(ATTACHMENTS - VANISHED_ATTACHMENTS)

    // The notes routes that read the whole tables, each with the file cold, then warm.
    const routeDrives = async (when: 'cold' | 'warm') => {
      const step = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
        if (when === 'cold') await cold()
        try {
          return await drive(`route (${when}): ${name}`, fn)
        } finally {
          _setLoopSqliteStorageClockForTesting(null)
        }
      }
      const search = (q: string) => step(`search "${q}"`, () => routes.performNotesSearch({ q, mode: 'string' }))
      expect((await search('zzqx')).results).toEqual([])
      expect((await search('session')).results.length).toBeGreaterThan(0)
      expect((await search('review the build plan')).results.length).toBeGreaterThan(0)
      // A search that hits folder rows, each counted.
      const folders = (await search('f12')).folders ?? []
      expect(folders.find((f) => f.path === 'Areas/f12')?.noteCount).toBe(Math.ceil((NOTES - 12) / 40))
      // CJK: its body leg is the LIKE scan.
      const cjk = (await search(CJK)).results
      expect(cjk.length).toBeGreaterThan(0)
      expect(cjk.filter((h) => !cjkNotes.has(h.path)).map((h) => h.path)).toEqual([])
      expect((await search('sesion')).results.length).toBeGreaterThan(0)
      expect((await step('the [[ list', () => routes.listNotesFlat())).notes).toHaveLength(NOTES + 2 * DOOMED_NOTES - (when === 'warm' ? DOOMED_NOTES : 0))
      mentions.__resetMentionSourceCaches()
      const picked = await step('the mention picker\'s recent notes', () => mentions.searchMentionSource('notes', '', 12))
      // The whole answer on a failure: an empty list with error "timeout" is the source's deadline, not an empty index.
      expect(picked.items, JSON.stringify({ error: picked.error, message: picked.message, tookMs: picked.tookMs })).toHaveLength(12)
      const status = await step('the index status', () => request(app).get('/api/notes-v2/index/status'))
      expect(status.body.docCount).toBe(NOTES + 2 * DOOMED_NOTES - (when === 'warm' ? DOOMED_NOTES : 0))
      // A folder delete, and the index update it schedules (300 ms later): its notes' rows are gone.
      const folder = DOOMED[when]
      const deleted = await step('a folder delete', async () => {
        const done = await routes.deleteNotesFolder(folder, { person: true })
        await vi.waitFor(() => { for (let i = 0; i < DOOMED_NOTES; i++) expect(ni.getNoteIdByPath(`${folder}/note-${i}.md`)).toBeUndefined() }, { timeout: 30_000, interval: 50 })
        await indexer.notesIndexerIdle()
        return done
      })
      expect(deleted).toEqual({ ok: true, deletedNotes: DOOMED_NOTES })
      expect(((await ni.listAttachmentMeta()) ?? []).filter((row) => row.path.startsWith(`${folder}/`))).toEqual([])
      if (when === 'warm') {
        // The merge of divergent copies reads every note's body: its calls judged, and its loop
        // turns held to MERGE_CPU_HOLD_MS (the rows' decode, the grouping).
        const merge = await longestLoopHold(() => step('the divergent-id merge', () => request(app).post('/api/notes-v2/index/merge-ids')))
        expect(merge.result.body).toEqual({ ok: true, groups: 0, repointedIds: 0 })
        console.log(`[notes index] the merge: longest loop hold ${merge.holdMs} ms wall, ${merge.cpuHoldMs} ms of loop CPU (${JSON.stringify(merge.longest)})`)
        expect(merge.cpuHoldMs, 'the loop thread\'s CPU between two of its turns during the merge').toBeLessThan(MERGE_CPU_HOLD_MS)
      }
    }
    await phase('routes, cold', () => routeDrives('cold'))
    await phase('routes, warm', () => routeDrives('warm'))
    // What landed after the last drive returned.
    expect(driver.keep('after the routes'), 'calls a full tally dropped').toBe(0)

    // Each phase judged calls on the index's file.
    for (const [name, counted] of Object.entries(judged)) expect(counted.calls, `calls judged on the index's file in ${name}`).toBeGreaterThan(0)
    const { problems, report } = loopVerdict(callsOnFile(driver.seenByFile, indexFile), BASELINE)
    const rest = loopVerdict(new Map([...driver.seenByFile].filter(([, o]) => !o.file || !sameDbFile(o.file, indexFile))), {}).report
    console.log(`[notes index] judged ${JSON.stringify(judged)}\nevery call on the index's file, ${report}\nthe calls on other files (not judged here), ${rest}`)
    expect(problems, `${problems.join('\n')}\n\n${report}`).toEqual([])

    // The search's answers, held to the search as it ran on the loop (the old statements, one after another).
    for (const q of ['session', 'review the build plan', 'f12', CJK, 'sesion', 'zzqx', 'plan']) {
      expect(await ni.stringSearch(q, 60), q).toEqual(await ni._stringSearchOnLoopForTesting(q, 60))
    }
  })
})
