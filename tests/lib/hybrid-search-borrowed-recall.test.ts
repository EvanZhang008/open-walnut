/**
 * A borrower's own recall by meaning (borrowed-embedder.ts) is cheap and bounded, so a thread search
 * never holds up the task search that runs in the same query worker:
 * - it reads ONE vector per doc (seq 0), never every passage;
 * - it stops at its time and answers what it has, saying it is partial;
 * - in the real worker it yields between statements, so a rescore of the main index that arrives
 *   while it reads is answered before it.
 * The file is a temp index of invented docs: 5,000 docs with three 1,024-byte passages each.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from '../../src/lib/sqlite.js'
import { readMaxCosines, readRecallCosines, IDS_PER_STATEMENT } from '../../src/lib/hybrid-search/doc-vec-cosine.js'
import { createEmbedder, type Embedder } from '../../src/lib/hybrid-search/embedder.js'

const REAL_WORKER = path.resolve(import.meta.dirname, '..', '..', 'src', 'lib', 'hybrid-search', 'embed-worker.ts')
const DIMS = 1024
const PASSAGES = 3

const dirs: string[] = []
let embedder: Embedder | null = null
afterEach(async () => {
  vi.restoreAllMocks()
  await embedder?.dispose()
  embedder = null
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

/** A vector pointing along axis `axis` (cosine 1 with the same axis, 0 with any other). */
function axisVec(axis: number): Uint8Array {
  const v = new Int8Array(DIMS)
  v[axis] = 127
  return new Uint8Array(v.buffer)
}

/** `docs` docs; seq 0 points along axis 1, every later passage along axis 0 (the query's). */
function vecFile(docs: number, passages = PASSAGES): { dbPath: string; ids: number[] } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hs-borrowed-recall-'))
  dirs.push(dir)
  const dbPath = path.join(dir, 'threads.sqlite')
  const db = new Database(dbPath)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('CREATE TABLE doc_vec (doc_id INTEGER NOT NULL, seq INTEGER NOT NULL, vec BLOB NOT NULL, PRIMARY KEY (doc_id, seq)) WITHOUT ROWID')
  const put = db.prepare('INSERT INTO doc_vec (doc_id, seq, vec) VALUES (?, ?, ?)')
  const first = axisVec(1)
  const later = axisVec(0)
  db.transaction(() => {
    for (let id = 1; id <= docs; id++) for (let seq = 0; seq < passages; seq++) put.run(id, seq, seq === 0 ? first : later)
  })()
  db.close()
  return { dbPath, ids: Array.from({ length: docs }, (_, i) => i + 1) }
}

const QUERY = new Int8Array(axisVec(0).buffer)

describe('a borrower\'s recall read', () => {
  it('reads each doc\'s first passage alone, every doc, and is not partial with time to spare', async () => {
    const { dbPath, ids } = vecFile(5_000)
    const db = new Database(dbPath, { readonly: true })
    try {
      const read = await readRecallCosines(db, QUERY, ids, Date.now() + 3_600_000)
      expect(read.partial).toBe(false)
      expect(read.best.size).toBe(5_000)
      // Seq 0 is orthogonal to the query, the later passages match it: a read of every passage
      // would score 1 (readMaxCosines, the rescore's read, still does).
      for (const cos of read.best.values()) expect(cos).toBe(0)
      expect(readMaxCosines(db, QUERY, ids.slice(0, 3)).get(1)).toBeCloseTo(1, 12)
    } finally {
      db.close()
    }
  })

  it('reads a third of the vectors of an every-passage read, counted on the same file', async () => {
    const { dbPath, ids } = vecFile(5_000)
    const db = new Database(dbPath, { readonly: true })
    try {
      // The vectors each read is handed, counted where its statements answer (the same on a busy
      // machine, where two reads timed one after the other are not): one per doc against every passage.
      let rows = 0
      const counted = {
        prepare: (sql: string) => {
          const stmt = db.prepare(sql)
          return { all: (...params: unknown[]) => { const out = stmt.all(...params) as unknown[]; rows += out.length; return out } }
        },
      }
      readMaxCosines(counted, QUERY, ids)
      const everyPassage = rows
      rows = 0
      const read = await readRecallCosines(counted, QUERY, ids, Date.now() + 3_600_000)
      expect(read.partial).toBe(false)
      expect({ everyPassage, firstPassage: rows }).toEqual({ everyPassage: 5_000 * PASSAGES, firstPassage: 5_000 })
    } finally {
      db.close()
    }
  })

  it('stops at its time between statements and answers what it has, partial', async () => {
    const { dbPath, ids } = vecFile(5_000)
    const db = new Database(dbPath, { readonly: true })
    const stopAt = 1_000_000
    // The clock reaches stopAt after the second statement (a driven clock, not a measured one).
    let statements = 0
    vi.spyOn(Date, 'now').mockImplementation(() => (statements >= 2 ? stopAt : stopAt - 1))
    try {
      const read = await readRecallCosines(db, QUERY, ids, stopAt, async () => { statements++ })
      expect(read.partial).toBe(true)
      expect(read.best.size).toBe(2 * IDS_PER_STATEMENT)
      const late = await readRecallCosines(db, QUERY, ids, stopAt - 1)
      expect(late).toEqual({ best: new Map(), partial: true })
    } finally {
      db.close()
    }
  })
})

describe('the real worker\'s recall job', () => {
  it('answers partial at its work budget, and rescores that arrive while it reads are answered first', async () => {
    // One passage per doc, many docs: a read that lasts well past the moment the rescore arrives.
    const { dbPath, ids } = vecFile(40_000, 2)
    embedder = createEmbedder({ modelId: 'none', dims: DIMS, workerPath: REAL_WORKER, dbPath }, () => {})
    // Warm the worker (process start, the readonly connection) so the order below is the job's own.
    expect((await embedder.rescore!(QUERY, ids.slice(0, 1), 30_000))?.get(1)).toBeCloseTo(1, 12)

    let recallSettled = false
    const recall = embedder.recallRead!(QUERY, ids, 30_000, 30_000, dbPath).finally(() => { recallSettled = true })
    // Searches of the main index, one after another, while the recall reads: each is answered between
    // two of its statements. Without the yield the second one (sent once the worker is reading) would
    // wait for the whole read, and the recall would answer first.
    for (let i = 0; i < 5; i++) {
      const best = await embedder.rescore!(QUERY, ids.slice(0, 2), 30_000)
      expect(best?.size).toBe(2)
    }
    expect(recallSettled).toBe(false)
    const read = await recall
    expect(read?.partial).toBe(false)
    expect(read?.best.size).toBe(40_000)

    // No work time left: the worker answers at once with what it has, and says so.
    const cut = await embedder.recallRead!(QUERY, ids, 30_000, 0, dbPath)
    expect(cut).toEqual({ best: new Map(), partial: true })
  }, 60_000)
})
