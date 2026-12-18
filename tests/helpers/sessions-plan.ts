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

/** The names the plan gives the sessions table in `sql`: the table and each alias it is given. */
export function tableNames(sql: string): string[] {
  const names = new Set(['sessions'])
  const keywords = /^(WHERE|INDEXED|NOT|ORDER|GROUP|LIMIT|JOIN|LEFT|INNER|CROSS|ON|UNION|AS|HAVING|WINDOW|USING)$/i
  for (const m of sql.matchAll(/\b(?:FROM|JOIN)\s+sessions(?:\s+AS)?\s+(\w+)/gi)) if (!keywords.test(m[1]!)) names.add(m[1]!)
  return [...names]
}

/**
 * The WHERE of `sql` with its comparisons of rowid to a value taken out: what is left filters the rows
 * a rowid range reads. Empty: the range is the only test.
 */
function filterBesideRowidRange(sql: string): string {
  const where = /\bWHERE\b([\s\S]*?)(?:\bORDER\s+BY\b|\bGROUP\s+BY\b|\bLIMIT\b|\)\s*$|$)/i.exec(sql)?.[1] ?? ''
  return where.replace(/\b(?:\w+\.)?rowid\s*(?:<=|>=|<|>)\s*\?\d*/gi, ' ').replace(/\bAND\b|[()\s]/gi, '')
}

/**
 * A plan step that reads every row of sessions:
 * - a SCAN of the table or its alias, unless through a covering index, or an index read in order
 *   with no filter and no sort, bounded by LIMIT;
 * - a SEARCH of an open rowid range (`rowid > ?`) that a filter beside it thins: SQLite reads the
 *   range's rows one by one until the LIMIT fills, and when the filter matches few or none it reads
 *   every row after the cursor (the prompt strip's batch read every payload this way). The plan
 *   names it a SEARCH, never a SCAN.
 */
export function readsWholeTable(sql: string, plan: string): boolean {
  const names = tableNames(sql).join('|')
  const scan = new RegExp(`^SCAN (${names})\\b`)
  const range = new RegExp(`^SEARCH (${names}) USING INTEGER PRIMARY KEY \\(rowid[<>]`)
  return plan.split(' | ').some((step) => {
    if (range.test(step)) return filterBesideRowidRange(sql) !== ''
    if (!scan.test(step)) return false
    if (/USING COVERING INDEX/.test(step)) return false
    // An index read in its order and stopped by a LIMIT reads as many rows as the limit, but only
    // with nothing to filter (a WHERE can skip any number of rows before the LIMIT fills) and
    // nothing to sort after the read (a temp b-tree reads every row first).
    if (/USING INDEX/.test(step) && /\bLIMIT\b/i.test(sql) && !/\b(OFFSET|WHERE)\b/i.test(sql) && !/USE TEMP B-TREE FOR ORDER BY/.test(plan)) return false
    return true
  })
}
