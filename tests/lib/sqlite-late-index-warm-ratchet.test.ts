/**
 * Ratchet: a late index's warm read (src/lib/sqlite-late-index.ts, LateIndex.warm) reads the table
 * itself, `FROM <table> NOT INDEXED`.
 *
 * The warm runs on the worker before CREATE INDEX to bring in the pages the build reads, so the
 * build holds the write lock only for a warm read. The build always reads the table. A warm left to
 * the planner reads whatever is cheapest: with idx_notes_sync(path, modified, size) in place,
 * idx_notes_recent's first warm, `SELECT max(modified) FROM notes`, was answered from that index and
 * never touched the table, so on every vault that already had rows the build would have read 33 MB
 * of note bodies cold inside its write lock, once, on the first start after the upgrade
 * (2026-12-15, caught in review before it landed). The same holds for any warm written while no
 * index covers it: the next index added to that table can.
 *
 * What is read: every object literal in src/ with the four properties of a LateIndex (name, table,
 * sql, warm), in the files that name sqlite-late-index. Its warm, up to the first `${`, must hold
 * `FROM <its table> NOT INDEXED`.
 * Not seen: a LateIndex built at run time from parts (none today; the count below fails if the
 * known ones stop being found). The wording alone does not prove the read: on a WITHOUT ROWID
 * table SQLite takes a partial index whose WHERE the read repeats, NOT INDEXED or not (doc_vec).
 * The plan does, read with the indexes built, for each store in
 * tests/core/sqlite-covering-reads.test.ts (expectWarmsReadTheTable).
 */
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { loadSources } from '../helpers/source-files.js'

const ROOT = path.resolve(import.meta.dirname, '../..')

interface FoundWarm { where: string; table: string; warm: string }

/** The text of a string or template literal up to its first `${`, or null for any other node. */
function literalHead(node: ts.Expression): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  if (ts.isTemplateExpression(node)) return node.head.text
  return null
}

/** Every LateIndex literal of `text`: its table and its warm read. */
function warmsOf(file: string, text: string): FoundWarm[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const out: FoundWarm[] = []
  const see = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) {
      const props = new Map<string, ts.Expression>()
      for (const p of node.properties) {
        if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) props.set(p.name.text, p.initializer)
        else if (ts.isShorthandPropertyAssignment(p)) props.set(p.name.text, p.name)
      }
      if (['name', 'table', 'sql', 'warm'].every((k) => props.has(k))) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
        out.push({ where: `${file}:${line}`, table: literalHead(props.get('table')!) ?? '?', warm: literalHead(props.get('warm')!) ?? '?' })
      }
    }
    ts.forEachChild(node, see)
  }
  see(sf)
  return out
}

const readsTheTable = (w: FoundWarm): boolean => new RegExp(`\\bFROM\\s+${w.table}\\s+NOT\\s+INDEXED\\b`, 'i').test(w.warm)

describe('a late index is warmed by a read of its table', () => {
  it('every warm in src names its table NOT INDEXED', async () => {
    const sources = await loadSources(ROOT, ['src'])
    const found = sources.filesWith(/sqlite-late-index/).flatMap((f) => warmsOf(f, sources.code(f)))
    // The ones of 2026-12-16: notes 3, sessions 5, host overviews 1, usage 1, search 5 (ident_doc_field).
    expect(found.length, 'the late indexes this scan finds').toBeGreaterThanOrEqual(15)
    expect(found.filter((w) => !readsTheTable(w)).map((w) => `${w.where}: ${w.warm}`)).toEqual([])
  })

  it('the scan sees a warm the planner may answer from an index', () => {
    const text = `
      const A = [{ name: 'ix_a', table: 'notes', sql: 'CREATE INDEX IF NOT EXISTS ix_a ON notes(modified)', warm: 'SELECT max(modified) FROM notes' }]
      const B = { name: 'ix_b', table: 'docs', sql: 'CREATE INDEX ix_b ON docs(kind)', warm: \`SELECT count(*) FROM docs NOT INDEXED WHERE \${ROW}\` }
      const C = { name: 'ix_c', table: 'docs', sql: 'CREATE INDEX ix_c ON docs(ref)', warm: 'SELECT max(ref) FROM other NOT INDEXED' }
      const D = names.map((name) => ({ name, table: 'docs', sql: 'CREATE INDEX ' + name + ' ON docs(x)', warm: 'SELECT max(x) FROM docs' }))
      const notOne = { name: 'x', warm: 'SELECT 1' }
    `
    const found = warmsOf('sample.ts', text)
    expect(found.map((w) => w.table)).toEqual(['notes', 'docs', 'docs', 'docs'])
    expect(found.map(readsTheTable)).toEqual([false, true, false, false])
  })
})
