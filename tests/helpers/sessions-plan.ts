/**
 * Does a statement read every row of the sessions table? Judged by its plan (EXPLAIN QUERY PLAN) on
 * the store's own schema, never by a clock: the cost grows with the store. Used by the guards of the
 * loop thread's reads (tests/core/session-store-loop-scans.test.ts judges the SQL literals of the
 * store's readers; tests/core/session-store-loop-plans.test.ts the statements the store's own
 * connection prepares as it runs).
 */
import type { Database } from '../../src/lib/sqlite.js'

/** How many values `sql` binds (`?` and `?N`), string literals left out. */
export function placeholders(sql: string): number {
  const bare = sql.replace(/'(?:[^']|'')*'/g, "''")
  let n = 0
  let numbered = 0
  for (const m of bare.matchAll(/\?(\d+)?/g)) {
    if (m[1]) numbered = Math.max(numbered, Number(m[1]))
    else n++
  }
  return Math.max(n, numbered)
}

/** The plan's steps of `sql` on `db`, joined by ' | ' (every value bound as NULL). */
export function planOf(db: Database, sql: string): string {
  const rows = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...Array(placeholders(sql)).fill(null)) as Array<{ detail: string }>
  return rows.map((r) => r.detail).join(' | ')
}

/** A statement that names the sessions table: reads it (FROM, JOIN), changes it (UPDATE, DELETE FROM) or adds to it (INTO). */
export const NAMES_SESSIONS = /\b(?:FROM|JOIN|UPDATE|INTO)\s+(?:OR\s+\w+\s+)?(?:main\.)?"?sessions"?(?![\w"])/i

/** The names the plan gives the sessions table in `sql`: the table and each alias it is given. */
export function tableNames(sql: string): string[] {
  const names = new Set(['sessions'])
  const keywords = /^(WHERE|INDEXED|NOT|ORDER|GROUP|LIMIT|JOIN|LEFT|INNER|CROSS|ON|UNION|AS|HAVING|WINDOW|USING|SET)$/i
  for (const m of sql.matchAll(/\b(?:FROM|JOIN|UPDATE)\s+sessions(?:\s+AS)?\s+(\w+)/gi)) if (!keywords.test(m[1]!)) names.add(m[1]!)
  return [...names]
}

/** The first WHERE of `sql`, to its ORDER BY, GROUP BY, LIMIT or the end. */
function whereOf(sql: string): string {
  return /\bWHERE\b([\s\S]*?)(?:\bORDER\s+BY\b|\bGROUP\s+BY\b|\bLIMIT\b|\)\s*$|$)/i.exec(sql)?.[1] ?? ''
}

/**
 * The WHERE of `sql` with the terms the index search serves taken out (each comparison of one of
 * `columns` to a value): what is left filters the rows the search reads. Empty: the search's own
 * terms are the only test.
 */
function filterBeside(sql: string, columns: readonly string[]): string {
  let where = whereOf(sql)
  for (const c of columns) {
    where = where.replace(new RegExp(`\\b(?:\\w+\\.)?${c}\\s*(?:<=|>=|==|=|<|>)\\s*(?:\\?\\d*|'(?:[^']|'')*'|-?\\d+)`, 'gi'), ' ')
  }
  return where.replace(/\bAND\b|[()\s]/gi, '')
}

/** A SEARCH step's index terms, e.g. `(task_id=? AND last_active_at>?)`: the columns, and whether any is a range. */
function searchTerms(step: string): { columns: string[]; range: boolean; bothEnds: boolean } {
  // An expression index's key reads `<expr>`: its brackets are no comparison.
  const terms = (/\(([^()]*)\)\s*$/.exec(step)?.[1] ?? '').replaceAll('<expr>', 'expr')
  const columns = [...terms.matchAll(/(\w+)\s*(?:<=|>=|=|<|>)/g)].map((m) => m[1]!).filter((c) => c !== 'expr')
  return { columns, range: /[<>]/.test(terms), bothEnds: /</.test(terms) && />/.test(terms) }
}

/** The partial indexes of sessions on `db` (an index with a WHERE), each with its WHERE. */
export function partialIndexesOf(db: Database): Map<string, string> {
  const rows = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'sessions' AND sql IS NOT NULL").all() as Array<{ name: string; sql: string }>
  const out = new Map<string, string>()
  for (const r of rows) {
    const where = /\bWHERE\b([\s\S]*)$/i.exec(r.sql)?.[1]
    if (where) out.set(r.name, where)
  }
  return out
}

const bare = (sql: string) => sql.replace(/\s+/g, '').toLowerCase()

/**
 * A plan step that reads every row of sessions:
 * - a SCAN of the table or its alias, unless through a covering index, or an index read in order
 *   with no filter and no sort, bounded by LIMIT; a partial index (`partial`, partialIndexesOf) whose
 *   own WHERE the statement's WHERE repeats has no filter left (an existence check of its rows);
 * - a SEARCH of a range of rowids or of any index's keys (`rowid > ?`, `last_active_at > ?`) that a
 *   filter beside it thins, under a LIMIT: SQLite reads the range's rows one by one until the LIMIT
 *   fills, and when the filter matches few or none it reads every row after the cursor (the prompt
 *   strip's batch read every payload this way). The plan names it a SEARCH, never a SCAN. A range
 *   through a covering index reads no row of the table, so it is left out, as a covering SCAN is;
 * - a SEARCH of an open rowid range (one end, `rowid > ?`) with no LIMIT: from cursor 0 it is every
 *   row of the table.
 * What the plan cannot tell: how many rows a range holds. A range on an index's
 * keys with no LIMIT (`last_status_change >= ?`, with a filter or not) reads the rows its value lets
 * in, few or all, and is not counted; a rowid range bounded at both ends neither. An expression
 * index's key is never taken out of the WHERE, so a range on one under a LIMIT always counts.
 */
export function readsWholeTable(sql: string, plan: string, partial: ReadonlyMap<string, string> = new Map()): boolean {
  const names = tableNames(sql).join('|')
  const scan = new RegExp(`^SCAN (${names})\\b`)
  const search = new RegExp(`^SEARCH (${names}) USING (?:INTEGER PRIMARY KEY|INDEX \\w+) \\(`)
  const limited = /\bLIMIT\b/i.test(sql)
  return plan.split(' | ').some((step) => {
    if (search.test(step)) {
      const t = searchTerms(step)
      if (!t.range) return false
      if (limited) return filterBeside(sql, t.columns) !== ''
      return /USING INTEGER PRIMARY KEY/.test(step) && !t.bothEnds
    }
    if (!scan.test(step)) return false
    if (/USING COVERING INDEX/.test(step)) return false
    const index = /USING INDEX (\w+)/.exec(step)?.[1]
    // An index read in its order and stopped by a LIMIT reads as many rows as the limit, but only
    // with nothing to filter (a WHERE can skip any number of rows before the LIMIT fills) and
    // nothing to sort after the read (a temp b-tree reads every row first).
    const partialWhere = index ? partial.get(index) : undefined
    const filtered = /\bWHERE\b/i.test(sql) && !(partialWhere !== undefined && bare(whereOf(sql)) === bare(partialWhere))
    if (index && limited && !filtered && !/\bOFFSET\b/i.test(sql) && !/USE TEMP B-TREE FOR ORDER BY/.test(plan)) return false
    return true
  })
}
