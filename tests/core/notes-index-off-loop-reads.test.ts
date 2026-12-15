/**
 * The notes index's reads off the loop thread (src/core/notes-index.ts readOffLoop, scanOffLoop):
 *  - a route's read the worker fails is read on the loop, the same rows, and said;
 *  - a slow route read waits for the worker's answer, and nothing of it is read on the loop;
 *  - a start's scan (the drift scan's list, the attachment backfill's list) the worker fails or
 *    answers late is never read on the loop: the round is skipped, and nothing is reconciled,
 *    queued or deleted for an answer it did not get; it runs again a few minutes later, and says
 *    at error level when it never could;
 *  - a read whose index closed while it waited, or while the worker read it, answers nothing,
 *    never from a closed connection;
 *  - a note written while the kept reader is alive is found by the next search;
 * and the rows a folder delete finds by its path range are the rows under that folder, no other.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-notes-off-loop-reads'))

/** What the next worker reads do: answer, fail, or answer only after the test lets them. */
const workers = vi.hoisted(() => ({
  fail: null as null | 'kept' | 'scan',
  /** The next this many scans fail, then they answer. */
  scanFailures: 0,
  hold: null as null | Promise<void>,
  /** The deadline of each kept read, as asked (undefined: the reader's own). */
  keptDeadlines: [] as Array<number | undefined>,
  /** The statements of each kept read handed to the worker. */
  keptSql: [] as string[][],
}))
vi.mock('../../src/lib/sqlite-read-worker.js', async (orig) => {
  const real = await orig<typeof import('../../src/lib/sqlite-read-worker.js')>()
  return {
    ...real,
    keptReader: (...a: Parameters<typeof real.keptReader>) => {
      const r = real.keptReader(...a)
      return {
        ...r,
        read: async (...q: Parameters<typeof r.read>) => {
          workers.keptDeadlines.push(q[1]?.deadlineMs)
          if (workers.fail === 'kept') throw new Error('the worker failed (test)')
          if (workers.hold) await workers.hold
          const read = r.read(...q)
          workers.keptSql.push(q[0].map((query) => query.sql))
          return read
        },
        close: () => r.close(),
        get state() { return r.state },
        ended: () => r.ended(),
      }
    },
    readOffThread: async (...a: Parameters<typeof real.readOffThread>) => {
      if (workers.fail === 'scan') throw new Error('the database read did not finish in 60000 ms (test)')
      if (workers.scanFailures > 0) {
        workers.scanFailures -= 1
        throw new Error('the database read worker exited with code 1 (test)')
      }
      if (workers.hold) await workers.hold
      return real.readOffThread(...a)
    },
  }
})

import { WALNUT_HOME } from '../../src/constants.js'
import * as ni from '../../src/core/notes-index.js'
import { log } from '../../src/logging/index.js'
import { READ_OFF_THREAD_DEADLINE_MS } from '../../src/lib/sqlite-read-worker.js'

/** Notes of the slow read's vault (its bodies 200,000 characters each). */
const SLOW_NOTES = 20

const note = (i: number, extra: Partial<ni.NoteRow> = {}): ni.NoteRow => ({
  id: `n${i}`, path: `a/note-${i}.md`, title: `Note ${i}`, content_hash: `h${i}`, body: `the garden plan number ${i}`,
  frontmatter: null, created: null, modified: '2026-12-01T00:00:00.000Z', size: 10, headings: '', ...extra,
})

/** The SQL texts this test's index handle prepares on the loop thread. */
function loopReads(): string[] {
  const seen: string[] = []
  const d = ni.getNotesIndexDb()!
  const prepare = d.prepare.bind(d)
  vi.spyOn(d, 'prepare').mockImplementation(((sql: string) => { seen.push(sql); return prepare(sql) }) as typeof d.prepare)
  return seen
}

async function wipe(): Promise<void> {
  workers.fail = null
  workers.scanFailures = 0
  workers.hold = null
  workers.keptDeadlines = []
  workers.keptSql = []
  vi.restoreAllMocks()
  ni._setScanRetryWaitsForTesting(null)
  ni.closeNotesIndexDb()
  ni.resetVaultVocabForTests()
  ni.resetFolderListForTests()
  ni._resetScanWarnForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
}
beforeEach(wipe)
afterEach(wipe)

describe('the notes index\'s reads off the loop thread', () => {
  it('a route\'s read the worker fails reads on the loop, the same rows, and says so', async () => {
    for (let i = 0; i < 3; i++) ni.upsertNote(note(i), [], [])
    const expected = (await ni.listNotes()).map((r) => r.id)
    const warn = vi.spyOn(log.memory, 'warn')
    const onLoop = loopReads()
    workers.fail = 'kept'
    expect((await ni.listNotes()).map((r) => r.id)).toEqual(expected)
    expect(onLoop.some((sql) => sql === ni.NOTES_LIST_SQL.list)).toBe(true)
    expect(warn.mock.calls.some((c) => String(c[0]).includes('a route\'s read could not run on a worker'))).toBe(true)
  })

  it('a start\'s scan the worker fails or answers late is never read on the loop, and the round is skipped', async () => {
    for (let i = 0; i < 3; i++) ni.upsertNote(note(i), [], [])
    ni.upsertAttachmentText({ path: 'a/scan.pdf', content_hash: 'x', text: 'garden', method: 'pdf', status: 'ok', mtime: 'm', size: 1 })
    const warn = vi.spyOn(log.memory, 'warn')
    const onLoop = loopReads()
    workers.fail = 'scan'
    expect(await ni.listNoteSyncMeta()).toBeNull()
    expect(await ni.listAttachmentMeta()).toBeNull()
    // No file of the vault is on disk: an answer taken for "no rows" would delete every row.
    const { scanForDrift } = await import('../../src/core/notes-indexer.js')
    const { backfillAttachments } = await import('../../src/core/attachment-text.js')
    expect(await scanForDrift()).toEqual({ changed: 0, deleted: 0, skipped: true })
    expect((await backfillAttachments()).queued).toBe(0)
    expect(onLoop.filter((sql) => /FROM (notes|attachment_text)$/.test(sql.trim()) && /^SELECT path/.test(sql.trim())), 'whole-table scans on the loop').toEqual([])
    expect(ni.getNoteIdByPath('a/note-0.md')).toBe('n0')
    expect(ni.getAttachmentMeta('a/scan.pdf')).toBeDefined()
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('a scan could not run on a worker'))).toHaveLength(1)
  })

  it('a start scan the worker fails twice runs again and does its work; one that always fails says so at error level, and never reads on the loop', async () => {
    const { scanForDriftUntilRead } = await import('../../src/core/notes-indexer.js')
    const { backfillAttachmentsUntilRead } = await import('../../src/core/attachment-text.js')
    ni._setScanRetryWaitsForTesting([0, 0, 0])
    const error = vi.spyOn(log.memory, 'error')
    // No file of the vault is on disk: a scan that reads deletes these rows.
    for (let i = 0; i < 3; i++) ni.upsertNote(note(i), [], [])
    ni.upsertAttachmentText({ path: 'a/scan.pdf', content_hash: 'x', text: 'garden', method: 'pdf', status: 'ok', mtime: 'm', size: 1 })
    workers.scanFailures = 2
    expect(await scanForDriftUntilRead()).toEqual({ changed: 0, deleted: 3 })
    expect(ni.getNoteIdByPath('a/note-0.md')).toBeUndefined()
    workers.scanFailures = 2
    expect(await backfillAttachmentsUntilRead()).toEqual({ queued: 0, total: 0 })
    expect(ni.getAttachmentMeta('a/scan.pdf')).toBeUndefined()
    expect(error).not.toHaveBeenCalled()

    ni.upsertNote(note(5), [], [])
    ni.upsertAttachmentText({ path: 'b/scan.pdf', content_hash: 'y', text: 'garden', method: 'pdf', status: 'ok', mtime: 'm', size: 1 })
    const onLoop = loopReads()
    workers.fail = 'scan'
    expect(await scanForDriftUntilRead()).toEqual({ changed: 0, deleted: 0, skipped: true })
    expect(await backfillAttachmentsUntilRead()).toEqual({ queued: 0, total: 0, skipped: true })
    expect(onLoop.filter((sql) => /FROM (notes|attachment_text)$/.test(sql.trim()) && /^SELECT path/.test(sql.trim())), 'whole-table scans on the loop').toEqual([])
    expect(ni.getNoteIdByPath('a/note-5.md')).toBe('n5')
    expect(ni.getAttachmentMeta('b/scan.pdf')).toBeDefined()
    const said = error.mock.calls.filter((c) => String(c[0]).includes('may be stale until a restart')).map((c) => c[1] as { what: string; tries: number; error: string })
    expect(said.map((c) => [c.what, c.tries])).toEqual([['the drift scan', 4], ['the attachment backfill', 4]])
    expect(said.map((c) => c.error)).toEqual([
      'the drift scan\'s list: the database read did not finish in 60000 ms (test)',
      'the attachment list: the database read did not finish in 60000 ms (test)',
    ])
  })

  it('a read whose index closed while it waited answers nothing, never from the closed connection', async () => {
    ni.upsertNote(note(1), [], [])
    let release = () => {}
    workers.hold = new Promise<void>((resolve) => { release = resolve })
    const list = ni.listNotes()
    const scan = ni.listNoteSyncMeta()
    ni.closeNotesIndexDb()
    release()
    expect(await list).toEqual([])
    expect(await scan).toBeNull()
  })

  it('a note written while the kept reader is alive is found by the next search', async () => {
    ni.upsertNote(note(1, { title: 'Garden plan' }), [], [])
    expect((await ni.stringSearch('greenhouse', 10)).map((h) => h.id)).toEqual([])
    ni.upsertNote(note(2, { title: 'Greenhouse', body: 'the greenhouse door' }), [], [])
    expect((await ni.stringSearch('greenhouse', 10)).map((h) => h.id)).toContain('n2')
    expect((await ni.listNotes()).map((r) => r.id).sort()).toEqual(['n1', 'n2'])
  })
})

describe('the merge\'s divergent copies, from the rows that may be ones', () => {
  it('the same groups as the grouping of every note', async () => {
    const body = 'the same body'
    const rows: Array<[string, string]> = [
      ['Plan', body], ['plan ', body], ['PLAN', `${body}!`], ['Other', body],
      // Test data: a title whose case only Unicode lowers, and two titles holding a NUL (the key's
      // separator) whose keys are equal with bodies that differ.
      ['\u00c9t\u00e9', 'summer'], ['\u00e9t\u00e9', 'summer'],
      ['a\u0000b', 'c'], ['a', 'b\u0000c'],
      ['Alone', 'nobody else'],
    ]
    rows.forEach(([title, b], i) => ni.upsertNote(note(i, { title, body: b, created: `2026-01-0${(i % 9) + 1}` }), [], []))
    // The grouping as it ran on every note (before the candidates' read).
    const all = ni.getNotesIndexDb()!.prepare('SELECT id, path, title, body, created FROM notes').all() as Array<{ id: string; path: string; title: string; body: string; created: string | null }>
    const groups = new Map<string, ni.CollisionEntry[]>()
    for (const r of all) {
      const key = `${r.title.trim().toLowerCase()}\u0000${r.body}`
      groups.set(key, [...(groups.get(key) ?? []), { id: r.id, path: r.path, created: r.created }])
    }
    const expected = [...groups.values()].filter((g) => g.length > 1)
    expect(expected.map((g) => g.map((e) => e.id))).toEqual([['n0', 'n1'], ['n4', 'n5'], ['n6', 'n7']])
    expect(await ni.divergentCopyGroups()).toEqual(expected)
  })
})

describe('a slow route read, on a real worker', () => {
  // Test data: bodies the LIKE leg walks slowly (a long run of one letter, the query that letter many
  // times and then another), so the worker reads for a while; one note ends with the query.
  const Q = `${'a'.repeat(300)}b`
  beforeEach(() => {
    for (let i = 0; i < SLOW_NOTES; i++) ni.upsertNote(note(i, { title: `Long ${i}`, body: 'a'.repeat(200_000) }), [], [])
    ni.upsertNote(note(SLOW_NOTES, { title: 'The one', body: `${'a'.repeat(1_000)}${Q}` }), [], [])
  })

  it('waits for the worker\'s answer, and nothing of it is read on the loop', async () => {
    const warn = vi.spyOn(log.memory, 'warn')
    const onLoop = loopReads()
    const cpu = process.threadCpuUsage()
    const startedAt = performance.now()
    const hits = await ni.stringSearch(Q, 10)
    const tookMs = performance.now() - startedAt
    const used = process.threadCpuUsage(cpu)
    const loopCpuMs = (used.user + used.system) / 1_000
    expect(hits.map((h) => h.id)).toEqual([`n${SLOW_NOTES}`])
    expect(onLoop.filter((sql) => /LIKE/.test(sql)), 'LIKE legs read on the loop').toEqual([])
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('could not run on a worker'))).toEqual([])
    // Each kept read keeps the reader's deadline from its call (READ_OFF_THREAD_DEADLINE_MS): a shorter
    // one would send a slow read to the loop while the worker still reads it.
    expect(workers.keptDeadlines.length).toBeGreaterThan(0)
    expect(workers.keptDeadlines.filter((ms) => ms !== undefined && ms < READ_OFF_THREAD_DEADLINE_MS)).toEqual([])
    console.log(`[slow route read] ${tookMs.toFixed(0)} ms in all, ${onLoop.length} statements on the loop, ${loopCpuMs.toFixed(0)} ms of loop CPU`)
  })

  it('a reader closed while the worker reads answers nothing, and the loop reads none of it', async () => {
    const onLoop = loopReads()
    const search = ni.stringSearch(Q, 10)
    // Once the read with the LIKE legs is the worker's, which reads it for seconds (the case above),
    // the close lands in its read.
    await vi.waitFor(() => expect(workers.keptSql.some((sqls) => sqls.some((sql) => /LIKE/.test(sql)))).toBe(true), { timeout: 30_000, interval: 5 })
    ni.closeNotesIndexDb()
    expect(await search).toEqual([])
    expect(onLoop.filter((sql) => /LIKE/.test(sql))).toEqual([])
  })
})

describe('a folder delete\'s attachment rows, by their path range', () => {
  /** The rows the delete took before: every row whose path starts with the prefix. */
  const reference = async (prefix: string) => ((await ni.listAttachmentMeta()) ?? []).map((r) => r.path).filter((p) => p.startsWith(prefix)).sort()
  const paths = [
    'Archive/scans/a.pdf', 'Archive/scans/deep/b.png', 'Archive/scans2/c.pdf', 'Archive/scans-old/d.pdf', 'Archive/scans.bak/e.pdf', 'Archive/scansx.pdf', 'Archive/Scans/f.pdf',
    'x%y_z/g.pdf', 'x%yaz/h.pdf', 'xay_z/i.pdf',
    // Test data: a non-ASCII folder name and one that starts with it.
    '\u65e5\u8a18/j.pdf', '\u65e5\u8a18\u5e33/k.pdf',
  ]
  beforeEach(() => {
    for (const p of paths) ni.upsertAttachmentText({ path: p, content_hash: p, text: 't', method: 'pdf', status: 'ok', mtime: 'm', size: 1 })
  })

  const prefixes: Array<[string, string]> = [
    ['Archive/scans/', 'a folder beside others whose names start with its name'], ['Archive/', 'a parent folder'],
    ['x%y_z/', 'a folder named with % and _'], ['x%y/', 'a prefix of such a name'], ['\u65e5\u8a18/', 'a non-ASCII folder'], ['none/', 'no such folder'],
  ]
  for (const [prefix, what] of prefixes) {
    it(`${what}: the same rows as a prefix match of every row`, async () => {
      expect(ni.attachmentPathsUnder(prefix).sort()).toEqual(await reference(prefix))
    })
  }

  it('the delete route removes the folder\'s rows and keeps the rows of a folder whose name starts with its name', async () => {
    const { notesRoot } = await import('../../src/core/notes/note-paths.js')
    for (const p of ['Archive/scans/a.pdf', 'Archive/scans2/c.pdf']) {
      fs.mkdirSync(path.dirname(path.join(notesRoot(), p)), { recursive: true })
      fs.writeFileSync(path.join(notesRoot(), p), 'x')
    }
    const routes = await import('../../src/web/routes/notes-v2.js')
    try {
      expect(await routes.deleteNotesFolder('Archive/scans', { person: true })).toEqual({ ok: true, deletedNotes: 0 })
      const left = ((await ni.listAttachmentMeta()) ?? []).map((r) => r.path)
      expect(left.filter((p) => p.startsWith('Archive/scans/'))).toEqual([])
      expect(left.sort()).toEqual(paths.filter((p) => !p.startsWith('Archive/scans/')).sort())
    } finally {
      await routes.settleIndexBootstrap()
    }
  })
})
