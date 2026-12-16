/**
 * The move re-points the search index's note docs (src/core/artifacts/unify/refs.ts rewriteSearch)
 * by one pass and the table's own key. 2026-11-20: an UPDATE ... WHERE ref=? per moved file had no
 * index to use (UNIQUE(kind, ref)), scanned the whole table each time, and held the server's thread
 * for 110 s on 13,000 notes. 20,000 docs and 10,000 moves must cost about as much as writing the docs, not a scan per move.
 *
 * The move opens the index itself (openSearchDb), and an open that did not name its tokenizer
 * version (a cast hid it) dropped the full-text table without re-tokenizing it: keyword search found
 * nothing until the index was rebuilt (2026-12-16). Now that open throws. An index with docs and not
 * one full-text row heals at its next open, and a heal cut short is finished by the open after; a
 * table with some rows is not detected (the Mac's index was read and misses none, 2026-12-17).
 */
import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { timeBase } from '../../helpers/wall-clock-cures.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-unify-refs-search'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { FTS_DDL, openSearchDb } from '../../../src/lib/hybrid-search/db.js'
import Database from '../../../src/lib/sqlite.js'
import { createSearchIndex } from '../../../src/lib/hybrid-search/index.js'
import { TOKENIZER_VERSION } from '../../../src/lib/hybrid-search/tokenizer.js'
import { searchV2IndexPath } from '../../../src/core/search/wiring.js'
import { rewriteNoteRefs } from '../../../src/core/artifacts/unify/refs.js'

describe('rewriteSearch', () => {
  it('moves only the docs of moved notes, fast on a big index', async () => {
    const notes = path.join(WALNUT_HOME, 'notes'); const tree = path.join(WALNUT_HOME, 'artifacts')
    const { db } = openSearchDb({ dbPath: searchV2IndexPath(), tokenizerVersion: TOKENIZER_VERSION }) as unknown as { db: { prepare(s: string): { run(...a: unknown[]): unknown; get(...a: unknown[]): { ref: string } | undefined }; transaction(f: () => void): () => void; close(): void } }
    const ins = db.prepare('INSERT INTO doc (kind, ref, title, summary, note, meta, updated_at, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    // Writing the 20,000 docs is the base: one pass over the table, timed on the same machine, so a
    // busy machine slows both alike. A scan per move (the 2026-11-20 fault) costs thousands of passes.
    const base = await timeBase(() => db.transaction(() => {
      for (let i = 0; i < 20_000; i++) ins.run('note', path.join(notes, `cove/n${i}.md`), `n${i}`, '', '', '', i, `h${i}`)
      ins.run('task', path.join(notes, 'cove/n1.md'), 'a task doc with the same ref', '', '', '', 1, 't')
      ins.run('note', path.join(WALNUT_HOME, 'elsewhere/x.md'), 'x', '', '', '', 1, 'x')
    })(), 1)
    db.close()
    const pairs: Array<[string, string]> = Array.from({ length: 10_000 }, (_, i) => [`cove/n${i}.md`, `projects/Cove/notes/n${i}.md`])
    const t0 = performance.now()
    const report = await rewriteNoteRefs({ pairs, fromRoot: notes, toRoot: tree, remap: (r) => r, config: (l) => l })
    const took = performance.now() - t0
    expect(report.search).toBe(10_001)
    expect(took).toBeLessThan(40 * base)
    const { db: after } = openSearchDb({ dbPath: searchV2IndexPath(), tokenizerVersion: TOKENIZER_VERSION }) as unknown as { db: { prepare(s: string): { get(...a: unknown[]): unknown }; close(): void } }
    const ref = (title: string) => (after.prepare('SELECT ref FROM doc WHERE title=?').get(title) as { ref: string }).ref
    expect(ref('n5')).toBe(path.join(tree, 'projects/Cove/notes/n5.md'))
    expect(ref('n15000')).toBe(path.join(notes, 'cove/n15000.md'))
    expect(ref('x')).toBe(path.join(WALNUT_HOME, 'elsewhere/x.md'))
    after.close()
  }, 60_000)

  it('leaves the index\'s full text as it was: the open names the version it is written in', async () => {
    const notes = path.join(WALNUT_HOME, 'notes'); const tree = path.join(WALNUT_HOME, 'artifacts')
    const file = searchV2IndexPath()
    for (const f of [file, `${file}-wal`, `${file}-shm`]) fs.rmSync(f, { force: true })
    const index = createSearchIndex({ dbPath: file, kinds: { note: { weight: 1 } } })
    index.upsert({ kind: 'note', ref: path.join(notes, 'cove/lantern.md'), title: 'Lantern rota', note: 'the marina lantern rota', updatedAt: 1 })
    index.upsert({ kind: 'task', ref: 'task-1', title: 'Paint the dock', note: 'the cedar dock', updatedAt: 1 })
    index.close()
    const report = await rewriteNoteRefs({ pairs: [['cove/lantern.md', 'projects/Cove/notes/lantern.md']], fromRoot: notes, toRoot: tree, remap: (r) => r, config: (l) => l })
    expect(report.search).toBe(1)
    // Read as the move left it, before an open of the index could heal it (the next case).
    const raw = new Database(file, { readonly: true })
    try {
      expect(raw.prepare('SELECT count(*) AS n FROM doc_fts').get()).toEqual({ n: 2 })
      expect(raw.prepare(`SELECT value FROM meta WHERE key = 'tokenizer_version'`).get()).toEqual({ value: String(TOKENIZER_VERSION) })
    } finally {
      raw.close()
    }
  })

  it('an open without the tokenizer version throws and leaves the index as it was (a cast once hid it from the types)', () => {
    const file = searchV2IndexPath()
    for (const f of [file, `${file}-wal`, `${file}-shm`]) fs.rmSync(f, { force: true })
    const index = createSearchIndex({ dbPath: file, kinds: { note: { weight: 1 } } })
    index.upsert({ kind: 'note', ref: 'n1', title: 'Lantern rota', note: 'the marina lantern rota', updatedAt: 1 })
    index.close()
    expect(() => openSearchDb({ dbPath: file } as Parameters<typeof openSearchDb>[0])).toThrow(/tokenizerVersion must be an integer/)
    const raw = new Database(file, { readonly: true })
    try {
      expect(raw.prepare('SELECT count(*) AS n FROM doc_fts').get()).toEqual({ n: 1 })
    } finally {
      raw.close()
    }
  })

  it('an index with docs and not one full-text row has its keyword search back after its next open', () => {
    const file = searchV2IndexPath()
    for (const f of [file, `${file}-wal`, `${file}-shm`]) fs.rmSync(f, { force: true })
    const index = createSearchIndex({ dbPath: file, kinds: { note: { weight: 1 }, task: { weight: 1 } } })
    index.upsert({ kind: 'note', ref: 'n1', title: 'Lantern rota', note: 'the marina lantern rota', updatedAt: 1 })
    index.upsert({ kind: 'task', ref: 'task-1', title: 'Paint the dock', note: 'the cedar dock', updatedAt: 1 })
    index.close()
    // What the move's open left: the full-text table dropped and made again empty, every stamp current.
    const raw = new Database(file)
    raw.exec('DROP TABLE doc_fts')
    raw.exec(FTS_DDL)
    expect(raw.prepare('SELECT rowid FROM doc_fts LIMIT 1').get()).toBeUndefined()
    raw.close()

    const said: string[] = []
    const logger = (_level: string, msg: string) => { said.push(msg) }
    const after = createSearchIndex({ dbPath: file, kinds: { note: { weight: 1 }, task: { weight: 1 } }, logger })
    try {
      expect(said).toContain('hybrid-search: re-tokenized FTS from stored docs')
      expect(after.search('lantern').map((h) => h.ref)).toEqual(['n1'])
      expect(after.search('cedar').map((h) => h.ref)).toEqual(['task-1'])
      expect(after.db.prepare('SELECT count(*) AS n FROM doc_fts').get()).toEqual({ n: 2 })
    } finally {
      after.close()
    }
    // Healed once: the next open finds the full text and re-tokenizes nothing.
    said.length = 0
    const again = createSearchIndex({ dbPath: file, kinds: { note: { weight: 1 }, task: { weight: 1 } }, logger })
    try {
      expect(said).not.toContain('hybrid-search: re-tokenized FTS from stored docs')
      expect(again.search('lantern').map((h) => h.ref)).toEqual(['n1'])
    } finally {
      again.close()
    }
  })

  it('a heal cut short (an open that never re-tokenizes, then a write of one full-text row) is finished by the next open', () => {
    const file = searchV2IndexPath()
    for (const f of [file, `${file}-wal`, `${file}-shm`]) fs.rmSync(f, { force: true })
    const kinds = { note: { weight: 1 }, task: { weight: 1 } }
    const index = createSearchIndex({ dbPath: file, kinds })
    index.upsert({ kind: 'note', ref: 'n1', title: 'Lantern rota', note: 'the marina lantern rota', updatedAt: 1 })
    index.upsert({ kind: 'task', ref: 'task-1', title: 'Paint the dock', note: 'the cedar dock', updatedAt: 1 })
    index.close()
    const raw = new Database(file)
    raw.exec('DROP TABLE doc_fts')
    raw.exec(FTS_DDL)
    raw.close()
    // Its heal starts and is never finished: openSearchDb alone does not re-tokenize.
    openSearchDb({ dbPath: file, tokenizerVersion: TOKENIZER_VERSION }).db.close()
    // Then one full-text row is written, as the server's next upsert of one doc does.
    const writer = new Database(file)
    const n1 = (writer.prepare(`SELECT id FROM doc WHERE ref = 'n1'`).get() as { id: number }).id
    writer.prepare(`INSERT INTO doc_fts (rowid, title, summary, note, meta, tsub, ssub, nsub, msub) VALUES (?, 'Lantern rota', '', 'the marina lantern rota', '', '', '', '', '')`).run(n1)
    writer.close()

    const after = createSearchIndex({ dbPath: file, kinds })
    try {
      expect(after.search('lantern').map((h) => h.ref)).toEqual(['n1'])
      expect(after.search('cedar').map((h) => h.ref)).toEqual(['task-1'])
    } finally {
      after.close()
    }
  })
})
